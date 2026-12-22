// ============================================================================
// WZ-3 : 잔열 (RESIDUAL HEAT) — AudioEngine
// ----------------------------------------------------------------------------
// 100% synthesized Web Audio API. No samples, no network, no libraries.
//
// Master chain (all sound flows left -> right):
//   music / ambience / sfx / voice buses -> masterSum -> duck -> glue comp
//   ui bus -----------------------------------------------------> glue comp -> limiter -> masterGain -> out (+ analyser)
//   Reverb: one-shots/some layers tap a shared procedural IR convolver that
//   returns into masterSum (post-bus, pre-compressor).
//
// Gain staging: layer `gain` numbers are linear peaks at the bus input. One
// loud event (shot / wall break / strike) is tuned to peak roughly 0.7-1.2 at
// the bus; the glue compressor (-16 dB, 3.5:1) tames piles, the limiter
// (-2.5 dB, 20:1) guarantees headroom, and masterGain maps user volume 0..1
// through a perceptual curve (volume^1.5 * 0.95).
//
// Sound plan (condensed, from the `webgame-gun-audio-reference` workflow):
//   Carbine TR-9  : 1.5 ms BP crack 3.1k->950 Hz + HP bite + LP mid blast +
//                   presence push + 132->54 Hz thump + 88->42 Hz sub + action
//                   click @+36 ms + stereo-ish room tail + quiet brass casing
//                   bounces. Throttle 45 ms; ~1.3 s voice slot.
//   Shotgun BR-12 : HP crack + presence punch + 1.45k->140 Hz low blast + mid
//                   punch + 86->32 Hz boom + 58->27 Hz sub + two wide tails +
//                   slow two-clack pump (152/118 Hz bodies, short ~2.9 kHz
//                   rings @+0.24/+0.43 s) + heavy hull clatter. Throttle 120 ms.
//   Squad rifle   : band-limited mid crack 1.9k->600 Hz + bite, lower body,
//                   long dark tail; gain 0.72, slightly rolled-off top.
//   Squad carbine / shotgun: same recipes at ~0.5 / ~0.34 gain, darker,
//   throttled separately.
//   Each shot randomizes pitch/filter/gain (+-4-8 %) and is throttled per
//   weapon/owner; concurrent logical voices are capped at 46 (no limiter
//   pumping during automatic fire).
//
// Robustness: nothing touches window/AudioContext/localStorage at module load.
// Every public method is a safe no-op before init() / when muted / after
// dispose() / if Web Audio is missing. All one-shot nodes disconnect on
// `ended`; persistent layer nodes live only in the scene graph.
// ============================================================================

const STORAGE_KEY = 'wz3.audio';
const DEFAULT_VOLUME = 0.8;
const MASTER_CURVE = 0.95; // full-volume ceiling before the limiter
const MAX_VOICE_SLOTS = 46; // simultaneous logical sounds (not nodes)

// ------------------------------- tiny helpers ------------------------------

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampNum = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const randRange = (a, b) => a + Math.random() * (b - a);
const randJitter = (r) => (r() - 0.5) * 2; // -1..1

// ============================================================================
export class AudioEngine {
  /**
   * Options are optional and exist for QA/offline rendering:
   *   { context }        existing AudioContext/OfflineAudioContext to adopt
   *   { contextFactory } () => AudioContext/OfflineAudioContext
   * Normal game code calls `new AudioEngine()`.
   */
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this._options = opts;

    this.ctx = null;
    this.buses = null;
    this.reverbIn = null;

    this._built = false;
    this._unavailable = false;
    this._closed = false;
    this._isOffline = false;
    this._warned = false;

    // graph refs
    this._masterSum = null;
    this._duck = null;
    this._glue = null;
    this._limiter = null;
    this._masterGain = null;
    this._analyser = null;
    this._meterBuf = null;
    this._reverbOut = null;
    this._layer = {};
    this._buf = null;
    this._sceneSources = [];
    this._sceneNodes = [];

    // events / state
    this._events = null;
    this._unsubs = [];
    this._game = null;
    this._phase = 'menu';
    this._listen = { x: 960, y: 820 };
    this._threat = 0;
    this._prox = 0;
    this._duckTarget = 1;

    // lightweight scheduling state
    this._voiceEnds = [];
    this._throttleAt = new Map();
    this._paramCache = new Map();
    this._timers = { heart: 0, amb: 1.2, flareCrackle: 0.05, prox: 0 };

    // persisted user settings (safe in Node/SSR: localStorage guarded)
    const prefs = this._loadPrefs();
    this._volume = prefs.volume;
    this._muted = prefs.muted;
  }

  // ==========================================================================
  // Persistence
  // ==========================================================================

  _loadPrefs() {
    const def = { volume: DEFAULT_VOLUME, muted: false };
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return def;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const o = JSON.parse(raw);
      if (typeof o === 'number' && Number.isFinite(o)) {
        return { volume: clamp01(o), muted: false };
      }
      if (o && typeof o === 'object') {
        return {
          volume: typeof o.volume === 'number' && Number.isFinite(o.volume) ? clamp01(o.volume) : def.volume,
          muted: typeof o.muted === 'boolean' ? o.muted : def.muted,
        };
      }
    } catch {
      /* private mode / quota / bad JSON -> defaults */
    }
    return def;
  }

  _savePrefs() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return;
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ volume: Math.round(this._volume * 1000) / 1000, muted: !!this._muted }),
      );
    } catch {
      /* ignore storage failures */
    }
  }

  _warnOnce(err) {
    if (this._warned) return;
    this._warned = true;
    try {
      const msg = err && err.message ? err.message : String(err || 'unknown');
      // eslint-disable-next-line no-console
      console.warn('[AudioEngine]', msg);
    } catch {
      /* ignore */
    }
  }

  // ==========================================================================
  // Public lifecycle
  // ==========================================================================

  /**
   * Create/resume the AudioContext and build the synth graph. Idempotent.
   * Never throws. Returns true when the engine is usable.
   */
  async init() {
    if (this._unavailable) return false;
    if (!this.ctx || this._closed) {
      this._closed = false;
      try {
        this._createContext();
        this._buildGraph();
        this._buildScene();
        this._built = true;
      } catch (err) {
        this._built = false;
        this._unavailable = true;
        this.ctx = null;
        this.buses = null;
        this.reverbIn = null;
        this._layer = {};
        this._warnOnce(err);
        return false;
      }
    }
    if (!this._built) return false;

    // Autoplay policy: resume in response to the caller's user gesture.
    if (!this._isOffline && this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      try {
        const resumePromise = Promise.resolve(this.ctx.resume()).catch(() => {});
        const timeout = new Promise((resolve) => {
          try {
            const id = setTimeout(resolve, 350);
            if (id && typeof id.unref === 'function') id.unref();
          } catch {
            resolve();
          }
        });
        await Promise.race([resumePromise, timeout]);
      } catch {
        /* resume may reject without a gesture; a later gesture retries */
      }
    }
    return true;
  }

  /** Subscribe to the Game EventBus. Safe before init; replaces previous bus. */
  attach(events) {
    if (!events || typeof events.on !== 'function') return;
    if (this._events === events && this._unsubs.length > 0) return; // guard double attach
    this._detach();
    this._events = events;

    const table = {
      run_start: () => {
        this._duckTarget = 1;
        this._prox = 0;
        this._timers.heart = 0.4;
        this._timers.amb = Math.min(this._timers.amb, 0.5);
        this._throttleAt.clear();
        this._sfxRunStart();
      },
      wave_start: (p) => this._sfxWaveStart(p),
      wave_clear: () => this._sfxWaveClear(),
      upgrade_offer: () => this._sfxUpgradeOffer(),
      upgrade_chosen: () => this._sfxUpgradeChosen(),
      shot: (p) => this._sfxShot(p),
      dryfire: (p) => this._sfxDryfire(p),
      reload_start: (p) => this._sfxReloadStart(p),
      reload_end: (p) => this._sfxReloadEnd(p),
      weapon_switch: (p) => this._sfxWeaponSwitch(p),
      hit: (p) => this._sfxHit(p),
      kill: (p) => this._sfxKill(p),
      infected_attack: (p) => this._sfxInfectedAttack(p),
      player_hurt: (p) => this._sfxPlayerHurt(p),
      shove: (p) => this._sfxShove(p),
      climb_start: (p) => this._sfxClimbStart(p),
      wall_hit: (p) => this._sfxWallHit(p),
      wall_break: (p) => this._sfxWallBreak(p),
      wall_repaired: (p) => this._sfxWallRepaired(p),
      squad_down: (p) => this._sfxSquadDown(p),
      squad_revived: (p) => this._sfxSquadRevived(p),
      squad_dead: (p) => this._sfxSquadDead(p),
      flare: (p) => this._sfxFlare(p),
      strike_warn: (p) => this._sfxStrikeWarn(p),
      strike_boom: (p) => {
        // Cut the continuous charge whine immediately; boom takes over.
        this._silenceStrike();
        this._sfxStrikeBoom(p);
      },
      subtitle: (p) => this._sfxSubtitle(p),
      pause: () => {
        this._duckTarget = 0.3;
        this._sfxPause();
      },
      resume: () => {
        this._duckTarget = 1;
        this._sfxResume();
      },
      victory: () => {
        this._duckTarget = 0.82;
        this._sfxVictory();
      },
      defeat: () => {
        this._duckTarget = 0.8;
        this._sfxDefeat();
      },
    };

    for (const type of Object.keys(table)) {
      const fn = (payload) => {
        try {
          table[type](payload && typeof payload === 'object' ? payload : {});
        } catch (err) {
          this._warnOnce(err);
        }
      };
      try {
        const off = events.on(type, fn);
        if (typeof off === 'function') this._unsubs.push(off);
      } catch (err) {
        this._warnOnce(err);
      }
    }
  }

  _detach() {
    for (const off of this._unsubs) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    this._unsubs = [];
    this._events = null;
  }

  /**
   * Adaptive per-frame update. Never creates/tears down nodes except sparse
   * scheduled accents (heartbeat, ambient moan/creak/knock, flare crackle).
   * Safe if called with missing/partial game objects.
   */
  update(game, dt) {
    if (!this.ctx || !this._built || this._unavailable || this._closed) return;
    const g = game && typeof game === 'object' ? game : null;
    const step = typeof dt === 'number' && Number.isFinite(dt) ? clampNum(dt, 0, 0.1) : 0.016;
    const phase = g && typeof g.phase === 'string' ? g.phase : 'menu';

    this._game = g;
    if (phase !== this._phase) {
      const prev = this._phase;
      this._phase = phase;
      this._onPhaseChange(prev, phase);
    }

    const pl = g && g.player && typeof g.player === 'object' ? g.player : null;
    if (pl && Number.isFinite(pl.x) && Number.isFinite(pl.y)) {
      this._listen.x = pl.x;
      this._listen.y = pl.y;
    }

    const playing = phase === 'playing';
    const L = this._layer;
    if (!L || !L.wind) return;

    // ---- derived intensity signals --------------------------------------
    let aliveCount = 0;
    let waveT = 0;
    let aliveT = 0;
    let critWall = 0;
    let lowHp = 0;
    if (g && playing) {
      const wi = Number.isFinite(g.waveIndex)
        ? g.waveIndex
        : g.wave && typeof g.wave === 'object' && Number.isFinite(g.wave.id)
          ? g.wave.id - 1
          : 0;
      waveT = clamp01(wi / 6);
      aliveCount = Number.isFinite(g.aliveCount)
        ? Math.max(0, g.aliveCount)
        : Array.isArray(g.infected)
          ? g.infected.length
          : 0;
      aliveT = clamp01(aliveCount / 48);
      const integ = Number.isFinite(g.wallIntegrity) ? clamp01(g.wallIntegrity) : 1;
      critWall = integ < 0.55 ? clamp01((0.55 - integ) / 0.55) : 0;

      // Proximity (south-side infected near the player), sampled at ~5 Hz.
      this._timers.prox -= step;
      if (this._timers.prox <= 0) {
        this._timers.prox = 0.2;
        let near = 0;
        const arr = Array.isArray(g.infected) ? g.infected : null;
        if (arr && pl && Number.isFinite(pl.x) && Number.isFinite(pl.y)) {
          let best = Infinity;
          const n = Math.min(arr.length, 96);
          for (let i = 0; i < n; i++) {
            const inf = arr[i];
            if (!inf || inf.demo || inf.dead || inf.side !== 'south') continue;
            const dx = finiteOr(inf.x, 0) - pl.x;
            const dy = finiteOr(inf.y, 0) - pl.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < best) best = d;
          }
          if (best < Infinity) near = clamp01(1 - (best - 150) / 700);
        }
        this._prox = near;
      }

      if (pl && Number.isFinite(pl.hp) && Number.isFinite(pl.maxHp) && pl.maxHp > 0) {
        lowHp = clamp01(1 - pl.hp / pl.maxHp);
      }
    } else {
      this._timers.prox = 0;
    }

    const threat = playing
      ? clamp01(0.1 + 0.34 * waveT + 0.26 * aliveT + 0.2 * this._prox + 0.24 * critWall)
      : 0;
    this._threat = threat;

    const strikeOn = !!(playing && g && g.strike && typeof g.strike === 'object' && g.strike.active);
    const flareOn = !!(
      playing &&
      g &&
      g.flare &&
      typeof g.flare === 'object' &&
      (g.flare.timeLeft == null || finiteOr(g.flare.timeLeft, 1) > 0)
    );

    // ---- continuous layer targets (AudioParam automation only) -----------
    let mMenu = 0.9;
    let mWind = 0.55;
    let mGen = 0.42;
    let mDrone = 0.68;
    let tTension = 0;
    let tTensionNoise = 0;
    let tc = 0.45;
    if (phase === 'playing') {
      mMenu = 0;
      mWind = 0.36;
      mGen = 0.82;
      mDrone = 0.78;
      tTension = threat * 0.4;
      tTensionNoise = threat * threat * 0.06;
      tc = 0.35;
    } else if (phase === 'upgrade') {
      mMenu = 0.3;
      mWind = 0.24;
      mGen = 0.2;
      mDrone = 0.34;
      tTension = 0.025;
      tc = 0.3;
    } else if (phase === 'paused') {
      mMenu = 0.04;
      mWind = 0.05;
      mGen = 0.03;
      mDrone = 0.05;
      tc = 0.12;
    } else if (phase === 'victory') {
      mMenu = 0.26;
      mWind = 0.3;
      mGen = 0.14;
      mDrone = 0.38;
      tc = 0.6;
    } else if (phase === 'defeat') {
      mMenu = 0.1;
      mWind = 0.26;
      mGen = 0.08;
      mDrone = 0.24;
      tc = 0.6;
    }

    this._auto('gMenu', L.menu.gain, mMenu, tc, 0.004);
    this._auto('gWind', L.wind.gain, mWind, tc, 0.004);
    this._auto('gGen', L.gen.gain, mGen, tc, 0.004);
    this._auto('gDrone', L.drone.gain, mDrone, tc, 0.004);
    this._auto('gTension', L.tension.gain, tTension, 0.45, 0.003);
    this._auto('gTensionNoise', L.tensionNoise.gain, tTensionNoise, 0.45, 0.002);
    this._auto('tensionLP', L.tensionLP.frequency, 230 + (playing ? threat : 0) * 1000, 0.6, 6);
    const pm = 1 + (playing ? threat : 0) * 0.03;
    if (L.tensionOsc) {
      this._auto('tF0', L.tensionOsc[0].frequency, 92.5 * pm, 0.9, 0.06);
      this._auto('tF1', L.tensionOsc[1].frequency, 93.15 * pm, 0.9, 0.06);
      this._auto('tF2', L.tensionOsc[2].frequency, 138.6 * pm, 0.9, 0.09);
      this._auto('tF3', L.tensionOsc[3].frequency, 185.1 * pm, 0.9, 0.12);
    }
    this._auto('gFlare', L.flare.gain, flareOn ? 0.05 : 0, flareOn ? 0.25 : 0.4, 0.002);
    if (L.flarePan) {
      const fx = flareOn ? finiteOr(g.flare.x, this._listen.x) : this._listen.x;
      this._auto('flarePan', L.flarePan.pan, clampNum((fx - this._listen.x) / 520, -0.75, 0.75), 0.15, 0.01);
    }

    // Orbital charge whine: pitch + brightness + level rise as timer -> 0.
    if (L.strike) {
      let prog = 0;
      if (strikeOn) {
        const delay = finiteOr(g.strike.delay, 1.25) > 0 ? finiteOr(g.strike.delay, 1.25) : 1.25;
        const timer = finiteOr(g.strike.timer, delay);
        prog = clamp01(1 - timer / delay);
      }
      const swGain = strikeOn ? 0.012 + Math.pow(prog, 1.5) * 0.075 : 0;
      this._auto('strikeGain', L.strike.gain, swGain, strikeOn ? 0.05 : 0.08, 0.002);
      const sf = 180 + Math.pow(prog, 1.3) * 880;
      this._auto('strikeF0', L.strikeOsc[0].frequency, strikeOn ? sf : 180, 0.06, 5);
      this._auto('strikeF1', L.strikeOsc[1].frequency, strikeOn ? sf * 2.005 : 360, 0.06, 10);
      this._auto('strikeBP', L.strikeBP.frequency, strikeOn ? 640 + prog * 1500 : 780, 0.08, 20);
    }

    // Pause / phase ducking on the shared "duck" gain.
    this._auto('duck', this._duck.gain, this._duckTarget, this._duckTarget < 0.5 ? 0.07 : 0.13, 0.003);

    // ---- sparse scheduled accents ----------------------------------------
    const T = this._timers;
    const audible = this._ok();

    // Low-HP heartbeat: starts under 50 % HP; interval 1.05 s -> 0.42 s.
    if (playing && lowHp > 0.5 && audible) {
      const k = clamp01((lowHp - 0.5) / 0.5);
      T.heart -= step;
      if (T.heart <= 0) {
        this._heartbeatPulse(k);
        T.heart = 1.05 - 0.63 * k;
      }
    } else {
      T.heart = T.heart > 0.14 ? 0.14 : Math.max(0, T.heart);
    }

    // Ambient one-shots: menu moans/creaks/static, playing moans tied to threat.
    if (audible && (phase === 'menu' || playing || phase === 'upgrade')) {
      T.amb -= step;
      if (T.amb <= 0) this._ambientTick(phase, threat);
    }

    // Flare sizzle pops while a lure is burning.
    if (flareOn && audible) {
      T.flareCrackle -= step;
      if (T.flareCrackle <= 0) {
        const fl = this._spatial(g.flare.x, g.flare.y);
        this._flarePop(clampNum(fl.pan * 0.8, -0.75, 0.75));
        T.flareCrackle = randRange(0.045, 0.17);
      }
    } else {
      T.flareCrackle = 0.04;
    }
  }

  _onPhaseChange(_prev, next) {
    if (next === 'paused') this._duckTarget = 0.3;
    else if (next === 'upgrade') this._duckTarget = 0.86;
    else if (next === 'victory') this._duckTarget = 0.82;
    else if (next === 'defeat') this._duckTarget = 0.8;
    else this._duckTarget = 1;
    if (next !== 'playing') this._timers.heart = 0;
    if (next === 'menu') this._timers.amb = Math.min(this._timers.amb, 0.8);
    if (next === 'playing') this._timers.amb = Math.min(this._timers.amb, 0.9);
  }

  // ==========================================================================
  // Public volume / transport / UI API
  // ==========================================================================

  setMuted(v) {
    this._muted = !!v;
    this._applyMasterGain(0.03);
    this._savePrefs();
    return this._muted;
  }

  isMuted() {
    return !!this._muted;
  }

  setVolume(v) {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return this._volume;
    this._volume = clamp01(n);
    this._applyMasterGain(0.04);
    this._savePrefs();
    return this._volume;
  }

  getVolume() {
    return this._volume;
  }

  async suspend() {
    if (!this.ctx || this._isOffline) return false;
    if (this.ctx.state === 'running' && typeof this.ctx.suspend === 'function') {
      try {
        await this.ctx.suspend();
        return true;
      } catch {
        return false;
      }
    }
    return this.ctx.state === 'suspended';
  }

  async resume() {
    if (!this.ctx) return false;
    if (this._isOffline) return true;
    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      try {
        await this.ctx.resume();
        return this.ctx.state === 'running';
      } catch {
        return false;
      }
    }
    return this.ctx.state === 'running';
  }

  /** Soft UI click. Safe no-op before init / when muted. */
  uiClick() {
    if (!this._ok() || !this._throttle('uiClick', 0.03)) return;
    const t = this._now() + 0.003;
    this._noise(t, { dur: 0.028, gain: 0.13, attack: 0.001, type: 'bandpass', f0: 2300, f1: 1500, q: 1.6, tau: 0.012, pan: 0, bus: 'ui', send: 0.06 });
    this._tone(t, { type: 'triangle', f0: 680, f1: 520, dur: 0.075, gain: 0.11, attack: 0.003, cut: 2200, cutType: 'lowpass', tau: 0.022, pan: 0, bus: 'ui', send: 0.06 });
  }

  /** Barely-there hover tick. */
  uiHover() {
    if (!this._ok() || !this._throttle('uiHover', 0.045)) return;
    const t = this._now() + 0.003;
    this._tone(t, { type: 'sine', f0: 1240, f1: 1180, dur: 0.04, gain: 0.045, attack: 0.004, tau: 0.012, pan: 0, bus: 'ui' });
    this._noise(t, { dur: 0.02, gain: 0.028, attack: 0.002, type: 'bandpass', f0: 3200, q: 2.0, tau: 0.008, pan: 0, bus: 'ui' });
  }

  /** Confirm / scan two-tone for upgrades, start, selections. */
  uiSelect() {
    if (!this._ok() || !this._throttle('uiSelect', 0.06)) return;
    const t = this._now() + 0.003;
    this._tone(t, { type: 'triangle', f0: 660, dur: 0.09, gain: 0.2, attack: 0.005, cut: 2400, cutType: 'lowpass', tau: 0.035, pan: -0.08, bus: 'ui', send: 0.12 });
    this._tone(t + 0.07, { type: 'triangle', f0: 990, dur: 0.17, gain: 0.18, attack: 0.006, cut: 2600, cutType: 'lowpass', tau: 0.06, pan: 0.08, bus: 'ui', send: 0.18 });
    this._noise(t, { dur: 0.12, gain: 0.09, attack: 0.01, type: 'bandpass', f0: 2000, f1: 3600, q: 2.0, tau: 0.04, pan: 0, bus: 'ui' });
  }

  /** Post-master output meter for QA/debug (peak and RMS, 0..1). */
  getLevel() {
    if (!this._analyser) return { peak: 0, rms: 0 };
    try {
      if (!this._meterBuf || this._meterBuf.length !== this._analyser.fftSize) {
        this._meterBuf = new Float32Array(this._analyser.fftSize);
      }
      this._analyser.getFloatTimeDomainData(this._meterBuf);
      let peak = 0;
      let sum = 0;
      const d = this._meterBuf;
      for (let i = 0; i < d.length; i++) {
        const a = Math.abs(d[i]);
        if (a > peak) peak = a;
        sum += d[i] * d[i];
      }
      return { peak, rms: Math.sqrt(sum / d.length) };
    } catch {
      return { peak: 0, rms: 0 };
    }
  }

  /** Lightweight state snapshot for QA. */
  getDebugInfo() {
    return {
      ready: !!(this.ctx && this._built && !this._unavailable && !this._closed),
      state: this.ctx ? this.ctx.state : 'none',
      sampleRate: this.ctx ? this.ctx.sampleRate : 0,
      muted: !!this._muted,
      volume: this._volume,
      phase: this._phase,
      threat: Math.round(this._threat * 1000) / 1000,
      voices: this._voiceEnds.length,
      compReduction: this._limiter ? finiteOr(this._limiter.reduction, 0) : 0,
    };
  }

  /** Stop everything and close the context. The engine is inert afterwards. */
  async dispose() {
    this._detach();
    this._built = false;
    this._closed = true;
    for (const s of this._sceneSources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    for (const n of this._sceneNodes) {
      try {
        n.disconnect();
      } catch {
        /* ignore */
      }
    }
    this._sceneSources = [];
    this._sceneNodes = [];
    this._layer = {};
    this._buf = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.buses = null;
    this.reverbIn = null;
    this._analyser = null;
    this._voiceEnds = [];
    try {
      if (ctx && typeof ctx.close === 'function' && !this._isOffline) await ctx.close();
    } catch {
      /* ignore */
    }
  }

  // ==========================================================================
  // Context / graph construction
  // ==========================================================================

  _createContext() {
    let ctx = null;
    if (this._options && this._options.context) {
      ctx = this._options.context;
    } else if (this._options && typeof this._options.contextFactory === 'function') {
      ctx = this._options.contextFactory();
    } else {
      const AC =
        typeof globalThis !== 'undefined' ? globalThis.AudioContext || globalThis.webkitAudioContext : null;
      if (typeof AC !== 'function') throw new Error('Web Audio API unavailable');
      try {
        ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        ctx = new AC();
      }
    }
    if (!ctx || typeof ctx.createGain !== 'function' || typeof ctx.createOscillator !== 'function' || !ctx.destination) {
      throw new Error('AudioContext unavailable');
    }
    this.ctx = ctx;
    this._isOffline = typeof ctx.startRendering === 'function';
  }

  _buildGraph() {
    const c = this.ctx;
    const gainNode = (v) => {
      const g = c.createGain();
      g.gain.value = v;
      return g;
    };

    // Buses. UI bypasses the pause duck so menu buttons stay crisp.
    const busGains = { music: 0.75, ambience: 0.8, sfx: 0.9, voice: 0.8, ui: 0.7 };
    this.buses = {};
    for (const name of Object.keys(busGains)) this.buses[name] = gainNode(busGains[name]);

    this._masterSum = gainNode(1);
    this._duck = gainNode(1);
    for (const name of ['music', 'ambience', 'sfx', 'voice']) this.buses[name].connect(this._masterSum);
    this._masterSum.connect(this._duck);

    // Glue compressor: musical levelling for automatic fire and piles of hits.
    const glue = c.createDynamicsCompressor();
    try {
      glue.threshold.value = -16;
      glue.knee.value = 14;
      glue.ratio.value = 3.5;
      glue.attack.value = 0.004;
      glue.release.value = 0.17;
    } catch {
      /* defaults */
    }
    // Brick-wall-ish limiter: catches strike booms / wall breaks.
    const limiter = c.createDynamicsCompressor();
    try {
      limiter.threshold.value = -2.5;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.08;
    } catch {
      /* defaults */
    }
    const masterGain = gainNode(1);

    this._duck.connect(glue);
    glue.connect(limiter);
    limiter.connect(masterGain);
    masterGain.connect(c.destination);

    // UI bus joins after the duck, before the compressors.
    this.buses.ui.connect(glue);

    // Output meter (post-fader).
    try {
      const an = c.createAnalyser();
      an.fftSize = 1024;
      an.smoothingTimeConstant = 0.2;
      masterGain.connect(an);
      this._analyser = an;
    } catch {
      this._analyser = null;
    }

    this._glue = glue;
    this._limiter = limiter;
    this._masterGain = masterGain;

    // Shared procedural reverb: dark, short, industrial-yard tail.
    try {
      const conv = c.createConvolver();
      conv.buffer = this._makeIR(1.5, 3.1);
      const rin = gainNode(1);
      const rout = gainNode(0.85);
      rin.connect(conv);
      conv.connect(rout);
      rout.connect(this._masterSum);
      this.reverbIn = rin;
      this._reverbOut = rout;
    } catch {
      this.reverbIn = null;
    }

    // Apply persisted volume/mute immediately (no ramp on first build).
    this._applyMasterGain(0);
  }

  _applyMasterGain(tc = 0.04) {
    if (!this._masterGain) return;
    const target = this._muted ? 0 : Math.pow(clamp01(this._volume), 1.5) * MASTER_CURVE;
    const p = this._masterGain.gain;
    const t = this._now();
    try {
      if (this._isOffline) {
        p.cancelScheduledValues(t);
        p.value = target;
        return;
      }
      p.cancelScheduledValues(t);
      let cur = target;
      try {
        cur = p.value;
      } catch {
        cur = target;
      }
      p.setValueAtTime(Number.isFinite(cur) ? cur : target, t);
      p.linearRampToValueAtTime(target, t + Math.max(0.005, tc));
    } catch {
      try {
        p.value = target;
      } catch {
        /* ignore */
      }
    }
  }

  // --------------------------------- buffers --------------------------------

  _makeNoise(kind, seconds = 2) {
    const c = this.ctx;
    const len = Math.max(1, Math.floor(c.sampleRate * seconds));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    if (kind === 'pink') {
      // Paul Kellet-style 3-pole pink filter, scaled so RMS is near white-ish.
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + w * 0.099046;
        b1 = 0.963 * b1 + w * 0.2965164;
        b2 = 0.57 * b2 + w * 1.0526913;
        let v = (b0 + b1 + b2 + w * 0.1848) * 0.5;
        if (v > 1) v = 1;
        else if (v < -1) v = -1;
        d[i] = v;
      }
    } else if (kind === 'brown') {
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        let v = last * 4.6;
        if (v > 1) v = 1;
        else if (v < -1) v = -1;
        d[i] = v;
      }
    } else {
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _makeIR(seconds = 1.5, decay = 3.1) {
    const c = this.ctx;
    const len = Math.max(64, Math.floor(c.sampleRate * seconds));
    const ir = c.createBuffer(2, len, c.sampleRate);
    const sr = c.sampleRate;
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const w = Math.random() * 2 - 1;
        // One-pole darkening keeps the tail rumble-ish instead of bright hiss.
        lp += 0.32 * (w - lp);
        let v = lp * Math.pow(1 - t, decay) * 2.1;
        // Sparse early reflections (concrete yard / wall slap).
        const ms = (i / sr) * 1000;
        if (ms > 9 && ms < 85) {
          const slot = Math.floor(ms / 17);
          const local = ms - slot * 17;
          if (local < 0.9) v += (Math.random() * 2 - 1) * 0.5 * Math.pow(1 - t, 2);
        }
        // Fade-in over ~6 ms and hard fade at the end to avoid clicks.
        v *= Math.min(1, i / (sr * 0.006));
        if (i > len - 64) v *= (len - i) / 64;
        if (v > 0.95) v = 0.95;
        else if (v < -0.95) v = -0.95;
        d[i] = v;
      }
    }
    return ir;
  }

  // ==========================================================================
  // Persistent scene graph (ambience, tension, heartbeat bed, flare, strike)
  // All layers start silent (gain 0) and are faded by update().
  // ==========================================================================

  _buildScene() {
    const c = this.ctx;
    if (!this.buses) return;
    this._buf = {
      white: this._makeNoise('white', 2),
      pink: this._makeNoise('pink', 2.2),
      brown: this._makeNoise('brown', 2.4),
    };

    const t0 = c.currentTime;
    const G = (v) => {
      const g = c.createGain();
      g.gain.value = v;
      this._sceneNodes.push(g);
      return g;
    };
    const F = (type, freq, q = 0.7) => {
      const f = c.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      this._sceneNodes.push(f);
      return f;
    };
    const osc = (type, freq) => {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      this._sceneNodes.push(o);
      return o;
    };
    const noise = (bufName) => {
      const s = c.createBufferSource();
      s.buffer = this._buf[bufName] || this._buf.white;
      s.loop = true;
      this._sceneNodes.push(s);
      return s;
    };
    const startSrc = (src) => {
      try {
        src.start(t0);
      } catch {
        try {
          src.start();
        } catch {
          /* ignore */
        }
      }
      this._sceneSources.push(src);
    };
    const lfo = (freq, depth, param) => {
      const o = osc('sine', freq);
      const g = G(depth);
      o.connect(g);
      g.connect(param);
      startSrc(o);
    };

    // ---- 1) Wind: pink noise -> wandering bandpass -> lowpass ---------------
    const windSrc = noise('pink');
    const windBP = F('bandpass', 430, 0.55);
    const windLP = F('lowpass', 1150, 0.5);
    const windMod = G(0.06);
    const gWind = G(0);
    windSrc.connect(windBP);
    windBP.connect(windLP);
    windLP.connect(windMod);
    windMod.connect(gWind);
    gWind.connect(this.buses.ambience);
    lfo(0.061, 130, windBP.frequency);
    lfo(0.093, 0.2, windMod.gain);
    startSrc(windSrc);

    // ---- 2) Menu bed: slow detuned low drone --------------------------------
    const menuMix = G(0.06);
    const m1 = osc('sawtooth', 43.65);
    const m2 = osc('sawtooth', 44.12);
    const m3 = osc('sine', 87.3);
    const m4 = osc('triangle', 65.4);
    m1.connect(G(0.5)).connect(menuMix);
    m2.connect(G(0.5)).connect(menuMix);
    m3.connect(G(0.24)).connect(menuMix);
    m4.connect(G(0.18)).connect(menuMix);
    const menuLP = F('lowpass', 185, 0.9);
    const gMenu = G(0);
    menuMix.connect(menuLP);
    menuLP.connect(gMenu);
    gMenu.connect(this.buses.music);
    lfo(0.047, 45, menuLP.frequency);
    lfo(0.13, 0.045, menuMix.gain);
    startSrc(m1);
    startSrc(m2);
    startSrc(m3);
    startSrc(m4);

    // ---- 3) Generator hum: 58 Hz saw + 116 Hz triangle + brown rumble -------
    const genMix = G(0.05);
    const go1 = osc('sawtooth', 58);
    const go2 = osc('triangle', 116);
    const go3 = osc('sine', 29);
    go1.connect(G(0.42)).connect(genMix);
    go2.connect(G(0.16)).connect(genMix);
    go3.connect(G(0.25)).connect(genMix);
    const gn = noise('brown');
    gn.connect(F('lowpass', 260, 0.6)).connect(G(0.5)).connect(genMix);
    const gGen = G(0);
    genMix.connect(F('lowpass', 240, 0.8)).connect(gGen);
    gGen.connect(this.buses.ambience);
    lfo(0.29, 0.013, genMix.gain);
    startSrc(go1);
    startSrc(go2);
    startSrc(go3);
    startSrc(gn);

    // ---- 4) Overhead FLIR drone hum: beating triangles + buzzy prop ---------
    const droneMix = G(0.045);
    const d1 = osc('triangle', 103.8);
    const d2 = osc('triangle', 108.7);
    const d3 = osc('sawtooth', 217.6);
    d1.connect(G(0.5)).connect(droneMix);
    d2.connect(G(0.5)).connect(droneMix);
    const d3g = G(0.1);
    d3.connect(d3g).connect(droneMix);
    const gDrone = G(0);
    droneMix.connect(F('lowpass', 640, 0.7)).connect(gDrone);
    gDrone.connect(this.buses.ambience);
    lfo(0.31, 0.011, droneMix.gain);
    lfo(33, 0.05, d3g.gain); // rotor chop
    startSrc(d1);
    startSrc(d2);
    startSrc(d3);

    // ---- 5) Tension layer: detuned low cluster + filtered swarm hiss ------
    const tMix = G(0.2);
    const t1 = osc('sawtooth', 92.5);
    const t2 = osc('sawtooth', 93.15);
    const t3 = osc('triangle', 138.6);
    const t4 = osc('sawtooth', 185.1);
    t1.connect(G(0.34)).connect(tMix);
    t2.connect(G(0.34)).connect(tMix);
    t3.connect(G(0.3)).connect(tMix);
    t4.connect(G(0.12)).connect(tMix);
    const tensionLP = F('lowpass', 230, 0.8);
    const gTension = G(0);
    tMix.connect(tensionLP).connect(gTension);
    gTension.connect(this.buses.music);
    const tn = noise('white');
    const gTensionNoise = G(0);
    tn.connect(F('bandpass', 1250, 1.5)).connect(F('highpass', 420, 0.5)).connect(gTensionNoise);
    gTensionNoise.connect(this.buses.music);
    lfo(0.23, 0.075, tMix.gain);
    startSrc(t1);
    startSrc(t2);
    startSrc(t3);
    startSrc(t4);
    startSrc(tn);

    // ---- 6) Flare hiss: flickering band-passed noise, panned to the lure ----
    const fh = noise('white');
    const flareFlick = G(0.72);
    const gFlare = G(0);
    fh.connect(F('highpass', 1400, 0.6)).connect(F('bandpass', 3700, 0.7)).connect(flareFlick);
    let flarePan = null;
    if (typeof c.createStereoPanner === 'function') {
      try {
        flarePan = c.createStereoPanner();
        flarePan.pan.value = 0;
        this._sceneNodes.push(flarePan);
        flareFlick.connect(flarePan).connect(gFlare);
      } catch {
        flarePan = null;
      }
    }
    if (!flarePan) flareFlick.connect(gFlare);
    gFlare.connect(this.buses.sfx);
    lfo(8.3, 0.22, flareFlick.gain);
    lfo(13.7, 0.09, flareFlick.gain);
    startSrc(fh);

    // ---- 7) Orbital charge whine: saw + octave through moving bandpass ------
    const sw = osc('sawtooth', 190);
    const sw2 = osc('triangle', 380);
    const sw2g = G(0.3);
    const strikeBP = F('bandpass', 780, 1.1);
    const gStrike = G(0);
    sw.connect(strikeBP);
    sw2.connect(sw2g).connect(strikeBP);
    strikeBP.connect(gStrike);
    gStrike.connect(this.buses.sfx);
    lfo(13.5, 11, sw.frequency);
    lfo(13.5, 22, sw2.frequency);
    startSrc(sw);
    startSrc(sw2);

    this._layer = {
      wind: gWind,
      menu: gMenu,
      gen: gGen,
      drone: gDrone,
      tension: gTension,
      tensionLP,
      tensionNoise: gTensionNoise,
      tensionOsc: [t1, t2, t3, t4],
      flare: gFlare,
      flarePan,
      strike: gStrike,
      strikeOsc: [sw, sw2],
      strikeBP,
    };
  }

  // ==========================================================================
  // Low-level synthesis primitives
  // ==========================================================================

  _now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  _ok() {
    if (!this.ctx || !this._built || this._unavailable || this._closed || this._muted) return false;
    if (this._isOffline) return true;
    return this.ctx.state === 'running';
  }

  _throttle(key, minGap) {
    const now = this._now();
    const last = this._throttleAt.get(key);
    if (last !== undefined && now >= last && now - last < minGap) return false;
    this._throttleAt.set(key, now);
    return true;
  }

  /** Reserve one logical voice slot for `dur` seconds (audio-clock based). */
  _reserve(dur) {
    const now = this._now();
    const ends = this._voiceEnds;
    let w = 0;
    for (let i = 0; i < ends.length; i++) if (ends[i] > now) ends[w++] = ends[i];
    ends.length = w;
    if (w >= MAX_VOICE_SLOTS) return false;
    ends.push(now + Math.max(0.05, dur));
    return true;
  }

  /** Listener-relative pan + gentle distance attenuation. */
  _spatial(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { pan: 0, gain: 1, dist: 0 };
    const dx = x - this._listen.x;
    const dy = y - this._listen.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const pan = clampNum(dx / 520, -0.75, 0.75);
    const gain = clampNum(1.08 - dist / 1500, 0.42, 1);
    return { pan, gain, dist };
  }

  /** Cached setTargetAtTime; skips redundant scheduling each frame. */
  _auto(key, param, value, tc = 0.35, eps = 0.003) {
    if (!param || !Number.isFinite(value)) return;
    const prev = this._paramCache.get(key);
    if (prev !== undefined && Math.abs(prev - value) <= eps) return;
    this._paramCache.set(key, value);
    const t = this._now();
    try {
      param.setTargetAtTime(value, t, Math.max(0.005, tc));
    } catch {
      try {
        param.value = value;
      } catch {
        /* ignore */
      }
    }
  }

  _disconnectAll(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      try {
        nodes[i].disconnect();
      } catch {
        /* ignore */
      }
    }
  }

  _route(tail, o, nodes) {
    const c = this.ctx;
    if (!c || !tail) return;
    let out = tail;
    const p = clampNum(finiteOr(o.pan, 0), -1, 1);
    if (Math.abs(p) > 0.004 && typeof c.createStereoPanner === 'function') {
      try {
        const sp = c.createStereoPanner();
        sp.pan.value = p;
        out.connect(sp);
        out = sp;
        nodes.push(sp);
      } catch {
        /* ignore */
      }
    }
    const dest = o.dest || (this.buses && (this.buses[o.bus] || this.buses.sfx));
    if (!dest) return;
    try {
      out.connect(dest);
    } catch {
      return;
    }
    const send = finiteOr(o.send, 0);
    if (send > 0 && this.reverbIn) {
      try {
        const sg = c.createGain();
        sg.gain.value = Math.min(1, send);
        out.connect(sg);
        sg.connect(this.reverbIn);
        nodes.push(sg);
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Oscillator voice. Default envelope: silent -> peak at `attack` -> exponential
   * tail with time constant `tau` (default 0.18 * dur; audible for ~7.5*tau).
   * Optional `hold` sustains the peak; `swell: true` fades in to `peak` at
   * dur*peakAt then releases (risers). Frequency may glide f0 -> mid (@midAt)
   * -> f1 over `dur`; optional biquad filter (`cut`, `cut1`, `cutType`, `q`).
   */
  _tone(when, o = {}) {
    const c = this.ctx;
    if (!c) return;
    const t = Math.max(when, c.currentTime);
    const dur = Math.max(0.025, finiteOr(o.dur, 0.2));
    const peak = Math.max(0.0002, finiteOr(o.gain, 0.1));
    const f0 = Math.max(8, finiteOr(o.f0, 220));
    const f1 = Math.max(8, finiteOr(o.f1, f0));

    const osc = c.createOscillator();
    osc.type = o.type || 'sine';
    try {
      osc.frequency.setValueAtTime(f0, t);
      if (o.mid != null) {
        const fm = Math.max(8, finiteOr(o.mid, f0));
        const midAt = clampNum(finiteOr(o.midAt, 0.35), 0.02, 0.95);
        osc.frequency.exponentialRampToValueAtTime(fm, t + dur * midAt);
        if (f1 !== fm) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
      } else if (f1 !== f0) {
        if (o.curve === 'lin') osc.frequency.linearRampToValueAtTime(f1, t + dur);
        else osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
      }
      if (o.detune) osc.detune.setValueAtTime(o.detune, t);
    } catch {
      /* keep the voice usable even if automation fails */
    }

    const g = c.createGain();
    let endT;
    if (o.swell) {
      // Riser: fade in to `peak` at dur*peakAt, then quick release.
      const pk = clampNum(finiteOr(o.peakAt, 0.88), 0.05, 0.98);
      g.gain.setValueAtTime(0.0001, t);
      endT = t + dur;
      g.gain.exponentialRampToValueAtTime(peak, t + Math.max(0.012, dur * pk));
      g.gain.exponentialRampToValueAtTime(0.0001, endT);
    } else {
      // Percussive: linear-ish exponential attack, optional hold, then an
      // exponential tail with time constant `tau` (default 0.18 * dur).
      const attack = Math.max(0.0005, Math.min(finiteOr(o.attack, 0.004), dur * 0.9));
      const hold = Math.max(0, finiteOr(o.hold, 0));
      const tau = Math.max(0.008, finiteOr(o.tau, dur * 0.18));
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      if (hold > 0) g.gain.setValueAtTime(peak, t + attack + hold);
      const decayAt = t + attack + hold;
      g.gain.setTargetAtTime(0.000001, decayAt, tau);
      endT = decayAt + tau * 7.5 + 0.02; // ~ -65 dB below peak
    }

    const nodes = [osc, g];
    osc.connect(g);
    let tail = g;
    if (o.cut != null) {
      const f = c.createBiquadFilter();
      f.type = o.cutType || 'lowpass';
      const c0 = Math.max(20, finiteOr(o.cut, 1000));
      try {
        f.frequency.setValueAtTime(c0, t);
        if (o.cut1 != null) {
          const c1 = Math.max(20, finiteOr(o.cut1, c0));
          if (c1 !== c0) f.frequency.exponentialRampToValueAtTime(c1, endT);
        }
      } catch {
        /* ignore */
      }
      f.Q.value = finiteOr(o.q, f.type === 'bandpass' ? 1 : 0.7);
      tail.connect(f);
      tail = f;
      nodes.push(f);
    }
    this._route(tail, o, nodes);

    osc.onended = () => this._disconnectAll(nodes);
    try {
      osc.start(t);
      osc.stop(endT + 0.05);
    } catch {
      this._disconnectAll(nodes);
    }
  }

  /**
   * Noise voice from a cached buffer (white / pink / brown). Filter sweep
   * f0 -> f1 over `dur`, optional extra highpass `hp`, same envelope options
   * as `_tone` (attack, hold, tau, swell/peakAt). Starts at a random buffer
   * offset so repeated bursts never phase-lock.
   */
  _noise(when, o = {}) {
    const c = this.ctx;
    if (!c || !this._buf) return;
    const buf = this._buf[o.buf || 'white'] || this._buf.white;
    if (!buf) return;
    const t = Math.max(when, c.currentTime);
    const dur = Math.max(0.02, finiteOr(o.dur, 0.2));
    const peak = Math.max(0.0002, finiteOr(o.gain, 0.2));
    const f0 = Math.max(20, finiteOr(o.f0, 1000));
    const f1 = Math.max(20, finiteOr(o.f1, f0));

    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    if (o.rate) {
      try {
        src.playbackRate.value = Math.max(0.25, Math.min(4, o.rate));
      } catch {
        /* ignore */
      }
    }

    const filt = c.createBiquadFilter();
    filt.type = o.type || 'bandpass';
    try {
      filt.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) {
        if (o.curve === 'lin') filt.frequency.linearRampToValueAtTime(f1, t + dur);
        else filt.frequency.exponentialRampToValueAtTime(f1, t + dur);
      }
    } catch {
      /* ignore */
    }
    filt.Q.value = finiteOr(o.q, filt.type === 'bandpass' ? 1 : 0.7);

    const g = c.createGain();
    let endT;
    if (o.swell) {
      const pk = clampNum(finiteOr(o.peakAt, 0.88), 0.05, 0.98);
      g.gain.setValueAtTime(0.0001, t);
      endT = t + dur;
      g.gain.exponentialRampToValueAtTime(peak, t + Math.max(0.012, dur * pk));
      g.gain.exponentialRampToValueAtTime(0.0001, endT);
    } else {
      const attack = Math.max(0.0005, Math.min(finiteOr(o.attack, 0.003), dur * 0.92));
      const hold = Math.max(0, finiteOr(o.hold, 0));
      const tau = Math.max(0.008, finiteOr(o.tau, dur * 0.18));
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      if (hold > 0) g.gain.setValueAtTime(peak, t + attack + hold);
      const decayAt = t + attack + hold;
      g.gain.setTargetAtTime(0.000001, decayAt, tau);
      endT = decayAt + tau * 7.5 + 0.02;
    }

    const nodes = [src, filt, g];
    src.connect(filt);
    filt.connect(g);
    let tail = g;
    if (o.hp) {
      const h = c.createBiquadFilter();
      h.type = 'highpass';
      h.frequency.value = Math.max(20, finiteOr(o.hp, 100));
      h.Q.value = 0.6;
      tail.connect(h);
      tail = h;
      nodes.push(h);
    }
    this._route(tail, o, nodes);

    src.onended = () => this._disconnectAll(nodes);
    try {
      const offset = Math.random() * Math.max(0.01, buf.duration - 0.1);
      src.start(t, offset);
      src.stop(endT + 0.05);
    } catch {
      this._disconnectAll(nodes);
    }
  }

  /** Mechanical clack: contact tick + band-limited burst + thunk + short ring. */
  _clack(when, o = {}) {
    const gain = Math.max(0.001, finiteOr(o.gain, 0.1));
    const f = finiteOr(o.f, 150);
    const ring = finiteOr(o.ring, 2900);
    const bright = finiteOr(o.bright, 2100);
    const pan = finiteOr(o.pan, 0);
    const bus = o.bus || 'sfx';
    const send = finiteOr(o.send, 0.05);
    this._noise(when, { dur: 0.018, gain: gain * 0.55, attack: 0.0008, type: 'highpass', f0: bright, f1: bright * 0.8, q: 0.7, tau: 0.004, pan, bus, send });
    this._noise(when, { dur: 0.03, gain: gain * 0.5, attack: 0.001, type: 'bandpass', f0: bright * 1.15, f1: bright * 0.7, q: 1.7, tau: 0.007, pan, bus });
    this._tone(when, { type: 'sine', f0: f, f1: f * 0.7, dur: 0.08, gain: gain * 0.95, attack: 0.002, tau: 0.026, pan, bus });
    // Short ~3 kHz ring (< 50 ms) adds metal without a tin-can resonance.
    this._tone(when + 0.004, { type: 'triangle', f0: ring, f1: ring * 0.955, dur: 0.045, gain: gain * 0.2, attack: 0.002, tau: 0.013, pan, bus, send });
  }

  /** Falling brass: 3 strictly decreasing quiet bounces, 6-10 kHz modes. */
  _casing(when, pan, gain, heavy = false) {
    const gaps = heavy ? [0, 0.115, 0.205] : [0, 0.088, 0.15];
    const lv = [1, 0.46, 0.2];
    const r = Math.random;
    for (let i = 0; i < gaps.length; i++) {
      const t = when + gaps[i] + (r() - 0.5) * 0.012;
      const f = 6900 * (0.93 + r() * 0.14);
      const g = gain * lv[i];
      this._noise(t, { dur: 0.012, gain: g, attack: 0.0008, type: 'bandpass', f0: f, f1: f * 0.94, q: 1.5, tau: 0.004, pan, bus: 'sfx' });
      this._tone(t, { type: 'triangle', f0: f * 1.02, f1: f * 0.965, dur: 0.032, gain: g * 0.42, attack: 0.001, tau: 0.009, pan, bus: 'sfx' });
      if (i === 0) {
        this._tone(t + 0.002, { type: 'triangle', f0: 9850, f1: 9600, dur: 0.02, gain: g * 0.2, attack: 0.001, tau: 0.006, pan, bus: 'sfx' });
        this._tone(t, { type: 'sine', f0: 185, f1: 140, dur: 0.04, gain: g * 1.4, attack: 0.002, tau: 0.012, pan, bus: 'sfx' });
      }
    }
  }

  // ==========================================================================
  // Weapons
  // ==========================================================================

  _sfxShot(p) {
    if (!this._ok()) return;
    const from = p.from === 'squad' ? 'squad' : 'player';
    const rawW = typeof p.weapon === 'string' ? p.weapon : 'carbine';
    const weapon = rawW === 'shotgun' ? 'shotgun' : rawW === 'rifle' ? 'rifle' : 'carbine';
    const sp = this._spatial(p.x, p.y);
    // Player shots are listener-centred: keep pan tiny so the mix stays focused.
    const pan = from === 'player' ? clampNum(sp.pan, -0.18, 0.18) : sp.pan;
    const t = this._now() + 0.006;

    if (weapon === 'shotgun') {
      const ok = this._throttle(from === 'player' ? 'shot:shotgun:player' : 'shot:shotgun:squad', from === 'player' ? 0.12 : 0.15);
      if (!ok || !this._reserve(2.4)) return;
      this._shotgun(t, pan, sp.gain, from === 'player');
      return;
    }
    if (weapon === 'rifle') {
      // Squad designated marksman (rifle only exists on squad in config).
      const ok = this._throttle('shot:rifle', 0.06);
      if (!ok || !this._reserve(1.7)) return;
      this._rifleShot(t, from === 'player' ? pan : sp.pan, sp.gain, from === 'player' ? 0.85 : 0.72);
      return;
    }
    const key = from === 'player' ? 'shot:carbine:player' : 'shot:carbine:squad';
    const ok = this._throttle(key, from === 'player' ? 0.045 : 0.065);
    if (!ok || !this._reserve(1.3)) return;
    if (from === 'player') this._carbineShot(t, pan);
    else this._carbineSquad(t, pan, sp.gain);
  }

  /**
   * Player carbine TR-9. Layer hierarchy (loudest first):
   *   crack (BP 3.1k->950 Hz, 1.5 ms attack) > chest thump 132->54 Hz >
   *   mid blast (LP 3.6k->480 Hz) > bright bite > action click @+36 ms >
   *   sub support 88->42 Hz > stereo room tail > brass casing tinkle.
   * Target at vol 1.0: peak ~0.7, ~50 % energy below 150 Hz, audible crack.
   */
  _carbineShot(t, pan) {
    const r = Math.random;
    const v = 0.94 + r() * 0.12;
    const pitch = 0.95 + r() * 0.1;
    const jp = pan + (r() - 0.5) * 0.07;
    // 1) Supersonic crack — fast transient (1.5 ms attack), filter falls fast.
    this._noise(t, { dur: 0.07, gain: 0.5 * v, attack: 0.0015, type: 'bandpass', f0: 3100 * pitch, f1: 950, q: 0.75, tau: 0.018, pan: jp, send: 0.1 });
    // 2) Bright bite (top-end snap).
    this._noise(t, { dur: 0.05, gain: 0.3 * v, attack: 0.001, type: 'highpass', f0: 4200, f1: 1600, q: 0.7, tau: 0.012, pan: jp });
    // 3) Mid blast body.
    this._noise(t, { dur: 0.14, gain: 0.4 * v, attack: 0.002, type: 'lowpass', f0: 3600 * pitch, f1: 600, q: 0.8, tau: 0.03, pan: jp, send: 0.16 });
    // 4) Mid presence push (gives the shot a "crack" on small speakers).
    this._noise(t, { dur: 0.085, gain: 0.22 * v, attack: 0.0015, type: 'bandpass', f0: 1600 * pitch, f1: 900, q: 1.1, tau: 0.022, pan: jp, send: 0.1 });
    // 5) Chest thump + low-end support (sine 132->54 Hz and 88->42 Hz).
    this._tone(t, { type: 'sine', f0: 132 * pitch, f1: 54, dur: 0.16, gain: 0.24 * v, attack: 0.003, tau: 0.045 });
    this._tone(t, { type: 'sine', f0: 88, f1: 42, dur: 0.2, gain: 0.08 * v, attack: 0.004, tau: 0.06 });
    // 6) Action/smoke click at +36 ms.
    this._noise(t + 0.036, { dur: 0.03, gain: 0.07, attack: 0.001, type: 'bandpass', f0: 2300, f1: 1500, q: 1.6, tau: 0.012, pan: clampNum(jp + 0.05, -1, 1) });
    this._tone(t + 0.036, { type: 'triangle', f0: 210, f1: 150, dur: 0.035, gain: 0.045, attack: 0.002, cut: 900, cutType: 'lowpass', tau: 0.015, pan: jp });
    // 7) Short decaying room tail, slightly wide.
    this._noise(t + 0.01, { dur: 0.46, gain: 0.09 * v, attack: 0.015, type: 'lowpass', f0: 1400, f1: 200, q: 0.6, tau: 0.15, pan: clampNum(jp - 0.15, -1, 1), send: 0.22 });
    this._noise(t + 0.02, { dur: 0.4, gain: 0.055 * v, attack: 0.02, type: 'bandpass', f0: 800, f1: 240, q: 0.7, tau: 0.13, pan: clampNum(jp + 0.2, -1, 1), send: 0.12 });
    // 8) Brass casing tinkle, delayed to land after the blast.
    this._casing(t + 0.3 + r() * 0.05, clampNum(0.25 + r() * 0.2, -1, 1), 0.032, false);
  }

  /** Squad carbine: same DNA, ~0.5 gain, darker, cheaper. */
  _carbineSquad(t, pan, atten) {
    const r = Math.random;
    const g = 0.5 * atten * (0.92 + r() * 0.14);
    const pitch = 0.94 + r() * 0.12;
    this._noise(t, { dur: 0.07, gain: 0.5 * g, attack: 0.0015, type: 'bandpass', f0: 2600 * pitch, f1: 850, q: 0.8, tau: 0.018, pan, send: 0.08 });
    this._noise(t, { dur: 0.13, gain: 0.38 * g, attack: 0.002, type: 'lowpass', f0: 2600 * pitch, f1: 420, q: 0.8, tau: 0.03, pan, send: 0.12 });
    this._noise(t, { dur: 0.08, gain: 0.17 * g, attack: 0.002, type: 'bandpass', f0: 1300 * pitch, f1: 650, q: 1.1, tau: 0.02, pan });
    this._tone(t, { type: 'sine', f0: 122 * pitch, f1: 52, dur: 0.15, gain: 0.22 * g, attack: 0.003, tau: 0.04, pan: pan * 0.5 });
    this._noise(t + 0.01, { dur: 0.42, gain: 0.085 * g, attack: 0.02, type: 'lowpass', f0: 1000, f1: 180, q: 0.6, tau: 0.14, pan, send: 0.18 });
    this._noise(t + 0.036, { dur: 0.028, gain: 0.07 * g, attack: 0.001, type: 'bandpass', f0: 2100, f1: 1400, q: 1.5, tau: 0.01, pan });
    this._casing(t + 0.3 + r() * 0.05, clampNum(pan + 0.15, -1, 1), 0.02 * atten, false);
  }

  /**
   * Shotgun BR-12. Bigger, slower, wider than the carbine:
   *   low blast 1.4k->140 Hz + 86->32 Hz boom + sub 58->27 Hz + mid punch +
   *   presence crack + two stereo-ish tail layers + slow pump (152/118 Hz
   *   bodies with short ~2.9 kHz rings) + heavy brass hull clatter.
   * Squad version runs at ~0.34 gain with a darker filter.
   */
  _shotgun(t, pan, atten, isPlayer) {
    const r = Math.random;
    const g = (isPlayer ? 1 : 0.34 * atten) * (0.94 + r() * 0.1);
    const pitch = 0.94 + r() * 0.1;
    const jp = pan + (r() - 0.5) * 0.05;
    const lpMax = isPlayer ? 1450 : 1000;
    // 1) Muzzle crack + presence punch.
    this._noise(t, { dur: 0.075, gain: 0.24 * g, attack: 0.0015, type: 'highpass', f0: isPlayer ? 2600 : 2000, f1: 700, q: 0.7, tau: 0.02, pan: jp, send: 0.14 });
    this._noise(t, { dur: 0.09, gain: 0.15 * g, attack: 0.0015, type: 'bandpass', f0: 1700 * pitch, f1: 480, q: 0.9, tau: 0.022, pan: jp, send: 0.1 });
    // 2) Low blast — wide, falling from ~1.4 kHz to 140 Hz.
    this._noise(t, { dur: 0.34, gain: 0.46 * g, attack: 0.003, type: 'lowpass', f0: lpMax * pitch, f1: 140, q: 0.9, tau: 0.07, pan: jp, send: 0.2 });
    // 3) Mid punch.
    this._noise(t, { dur: 0.26, gain: 0.24 * g, attack: 0.003, type: 'bandpass', f0: 760 * pitch, f1: 190, q: 0.7, tau: 0.055, pan: jp });
    // 4) Big boom + sub.
    this._tone(t, { type: 'sine', f0: 86 * pitch, f1: 32, dur: 0.32, gain: 0.5 * g, attack: 0.004, tau: 0.075 });
    this._tone(t, { type: 'sine', f0: 58, f1: 27, dur: 0.42, gain: 0.22 * g, attack: 0.006, tau: 0.1 });
    // 5) Wide decaying tail (two layers pushed left/right + reverb).
    this._noise(t + 0.012, { dur: 0.9, gain: 0.11 * g, attack: 0.02, type: 'lowpass', f0: 780, f1: 110, q: 0.6, tau: 0.27, pan: clampNum(jp - 0.25, -1, 1), send: 0.3 });
    this._noise(t + 0.02, { dur: 0.8, gain: 0.075 * g, attack: 0.025, type: 'bandpass', f0: 500, f1: 140, q: 0.6, tau: 0.24, pan: clampNum(jp + 0.28, -1, 1), send: 0.25 });
    // 6) Slow, deliberate pump action: rearward rack then heavier lockup.
    const pumpG = isPlayer ? 1 : 0.5;
    const pPan = clampNum(jp + 0.06, -1, 1);
    this._clack(t + 0.24, { gain: 0.11 * pumpG, f: 152, ring: 2850, pan: pPan, bright: 2100 });
    this._noise(t + 0.24, { dur: 0.09, gain: 0.035 * pumpG, attack: 0.02, type: 'bandpass', f0: 1200, f1: 1900, q: 1.2, tau: 0.04, pan: pPan });
    this._clack(t + 0.43, { gain: 0.15 * pumpG, f: 118, ring: 3050, pan: pPan, bright: 2350 });
    // 7) Heavy brass hull clatter.
    this._casing(t + 0.62 + r() * 0.06, clampNum(jp + 0.3, -1, 1), (isPlayer ? 0.045 : 0.025) * atten, true);
  }

  /**
   * Squad designated marksman rifle: punchy mid-range crack (slightly lower
   * gain, less top-end than the player's carbine), dark long arena tail.
   */
  _rifleShot(t, pan, atten, base) {
    const r = Math.random;
    const g = base * atten * (0.92 + r() * 0.14);
    const pitch = 0.95 + r() * 0.09;
    const jp = pan + (r() - 0.5) * 0.05;
    // Mid-range crack (band-limited, less high-end than the player's carbine).
    this._noise(t, { dur: 0.09, gain: 0.52 * g, attack: 0.0015, type: 'bandpass', f0: 1900 * pitch, f1: 600, q: 0.9, tau: 0.022, pan: jp, send: 0.12 });
    this._noise(t, { dur: 0.06, gain: 0.24 * g, attack: 0.001, type: 'highpass', f0: 3000, f1: 1100, q: 0.7, tau: 0.014, pan: jp });
    this._noise(t, { dur: 0.16, gain: 0.34 * g, attack: 0.002, type: 'lowpass', f0: 2800 * pitch, f1: 360, q: 0.8, tau: 0.035, pan: jp, send: 0.16 });
    this._tone(t, { type: 'sine', f0: 112 * pitch, f1: 48, dur: 0.18, gain: 0.18 * g, attack: 0.003, tau: 0.05 });
    this._tone(t, { type: 'sine', f0: 80, f1: 40, dur: 0.2, gain: 0.05 * g, attack: 0.005, tau: 0.065 });
    // Long dark arena tail.
    this._noise(t + 0.014, { dur: 0.62, gain: 0.085 * g, attack: 0.022, type: 'lowpass', f0: 950, f1: 200, q: 0.6, tau: 0.2, pan: clampNum(jp - 0.15, -1, 1), send: 0.25 });
    this._noise(t + 0.04, { dur: 0.028, gain: 0.05 * g, attack: 0.001, type: 'bandpass', f0: 2000, f1: 1300, q: 1.5, tau: 0.01, pan: jp });
  }

  _sfxDryfire(p) {
    if (!this._ok() || !this._throttle('dryfire', 0.12)) return;
    if (!this._reserve(0.12)) return;
    const sp = this._spatial(p.x, p.y);
    const g = (p.from === 'squad' ? 0.4 : 1) * sp.gain;
    const t = this._now() + 0.004;
    this._noise(t, { dur: 0.02, gain: 0.14 * g, attack: 0.001, type: 'bandpass', f0: 2100, f1: 1500, q: 2.2, tau: 0.008, pan: sp.pan });
    this._tone(t, { type: 'triangle', f0: 230, f1: 150, dur: 0.035, gain: 0.08 * g, attack: 0.002, cut: 900, cutType: 'lowpass', tau: 0.016, pan: sp.pan });
  }

  _sfxReloadStart(p) {
    if (!this._ok()) return;
    const from = p.from === 'squad' ? 'squad' : 'player';
    if (!this._throttle(`reload_start:${from}`, 0.12) || !this._reserve(0.75)) return;
    const sp = this._spatial(p.x, p.y);
    const g = (from === 'squad' ? 0.45 : 1) * sp.gain;
    const pan = from === 'squad' ? sp.pan : 0;
    const t = this._now() + 0.005;
    // Magazine release click.
    this._clack(t, { gain: 0.085 * g, f: 165, ring: 2650, pan, bright: 1900 });
    if (p.weapon === 'shotgun') {
      // Shell-by-shell loading starts: slide + low tubular clunk.
      this._noise(t + 0.03, { dur: 0.17, gain: 0.05 * g, attack: 0.025, type: 'bandpass', f0: 900, f1: 1500, q: 1.4, tau: 0.045, pan });
      this._clack(t + 0.2, { gain: 0.08 * g, f: 130, ring: 2500, pan, bright: 1700 });
    } else {
      // Mag drop + slide-out scrape.
      this._noise(t + 0.045, { dur: 0.12, gain: 0.045 * g, attack: 0.02, type: 'bandpass', f0: 1500, f1: 2300, q: 1.3, tau: 0.035, pan });
      this._tone(t + 0.09, { type: 'sine', f0: 190, f1: 120, dur: 0.065, gain: 0.06 * g, attack: 0.002, tau: 0.022, pan });
    }
  }

  _sfxReloadEnd(p) {
    if (!this._ok()) return;
    const from = p.from === 'squad' ? 'squad' : 'player';
    if (!this._throttle(`reload_end:${from}`, 0.12) || !this._reserve(0.45)) return;
    const sp = this._spatial(p.x, p.y);
    const g = (from === 'squad' ? 0.45 : 1) * sp.gain;
    const pan = from === 'squad' ? sp.pan : 0;
    const heavy = p.weapon === 'shotgun';
    const t = this._now() + 0.005;
    // Magazine / bolt lock-in (heavier for the breacher).
    this._clack(t, { gain: (heavy ? 0.14 : 0.12) * g, f: heavy ? 115 : 140, ring: 3000, pan, bright: 2400 });
    this._tone(t + 0.02, { type: 'triangle', f0: 3100, f1: 2850, dur: 0.06, gain: 0.03 * g, attack: 0.004, tau: 0.02, pan });
    if (heavy) this._clack(t + 0.09, { gain: 0.075 * g, f: 150, ring: 2700, pan, bright: 1900 }); // pump lock
    else this._noise(t + 0.045, { dur: 0.05, gain: 0.05 * g, attack: 0.002, type: 'bandpass', f0: 1900, f1: 1100, q: 1.6, tau: 0.015, pan });
  }

  _sfxWeaponSwitch(p) {
    if (!this._ok() || !this._throttle('weapon_switch', 0.08) || !this._reserve(0.3)) return;
    const t = this._now() + 0.005;
    const heavy = p.weapon === 'shotgun';
    // Slung-weapon cloth/strap brush.
    this._noise(t, { dur: 0.09, gain: 0.06, attack: 0.02, type: 'lowpass', f0: 800, f1: 420, q: 0.7, tau: 0.03, pan: 0 });
    this._clack(t + 0.045, { gain: heavy ? 0.09 : 0.07, f: heavy ? 120 : 155, ring: heavy ? 2500 : 2850, pan: 0, bright: 1900 });
    if (heavy) this._tone(t + 0.05, { type: 'sine', f0: 90, f1: 55, dur: 0.11, gain: 0.14, attack: 0.004, tau: 0.04 });
  }

  // ==========================================================================
  // Impacts / wall / squad / player
  // ==========================================================================

  _sfxHit(p) {
    if (!this._ok() || !this._throttle('hit', 0.028) || !this._reserve(0.22)) return;
    const sp = this._spatial(p.x, p.y);
    const heavy = !!p.heavy;
    const v = 0.85 + Math.random() * 0.3;
    const pitch = 0.88 + Math.random() * 0.24;
    const g = sp.gain * v * (p.killed ? 0.85 : 1);
    const pan = p.x == null ? (Math.random() - 0.5) * 0.3 : sp.pan;
    const t = this._now() + 0.004;
    // Wet thud.
    this._tone(t, { type: 'sine', f0: (heavy ? 112 : 150) * pitch, f1: heavy ? 44 : 58, dur: heavy ? 0.16 : 0.1, gain: (heavy ? 0.42 : 0.3) * g, attack: 0.003, tau: heavy ? 0.045 : 0.03, pan });
    // Fleshy body noise.
    this._noise(t, { dur: heavy ? 0.12 : 0.08, gain: (heavy ? 0.3 : 0.22) * g, attack: 0.002, type: 'bandpass', f0: 950 * pitch, f1: 280, q: 0.8, tau: heavy ? 0.035 : 0.025, pan });
    // Crunch (bone / cloth / carapace).
    this._noise(t + 0.004, { dur: 0.035, gain: 0.1 * g, attack: 0.001, type: 'bandpass', f0: 2500 * pitch, f1: 850, q: 1.3, tau: 0.012, pan });
  }

  _sfxKill(p) {
    if (!this._ok()) return;
    const byStrike = p.killedBy === 'strike';
    if (!this._throttle('kill', byStrike ? 0.09 : 0.055) || !this._reserve(0.38)) return;
    const sp = this._spatial(p.x, p.y);
    const g = sp.gain * (0.8 + Math.random() * 0.35) * (byStrike ? 0.55 : 1) * (p.killedBy === 'squad' ? 0.8 : 1);
    const pitch = 0.82 + Math.random() * 0.4;
    const pan = p.x == null ? (Math.random() - 0.5) * 0.3 : sp.pan;
    const t = this._now() + 0.005;
    // Collapse thump + wet rip.
    this._tone(t, { type: 'sine', f0: 105 * pitch, f1: 48, dur: 0.11, gain: 0.3 * g, attack: 0.003, tau: 0.035, pan });
    this._noise(t, { dur: 0.09, gain: 0.21 * g, attack: 0.002, type: 'bandpass', f0: 1300 * pitch, f1: 380, q: 0.9, tau: 0.028, pan });
    // Dying gurgle: sawtooth throat + resonant breath, slightly swelling.
    this._tone(t + 0.025, { type: 'sawtooth', f0: 168 * pitch, mid: 150 * pitch, midAt: 0.3, f1: 82 * pitch, dur: 0.22, gain: 0.115 * g, attack: 0.02, cut: 620, cutType: 'lowpass', q: 2.2, tau: 0.085, pan, bus: 'voice', send: 0.12 });
    this._noise(t + 0.03, { dur: 0.2, gain: 0.13 * g, attack: 0.018, type: 'bandpass', f0: 520 * pitch, f1: 230 * pitch, q: 2.4, tau: 0.075, pan, bus: 'voice', send: 0.1 });
    this._noise(t + 0.1, { dur: 0.14, gain: 0.095 * g, attack: 0.02, type: 'bandpass', f0: 380 * pitch, f1: 260, q: 2.6, tau: 0.055, pan, bus: 'voice' });
    // Wet squelch tail.
    this._noise(t + 0.06, { dur: 0.06, gain: 0.095 * g, attack: 0.004, type: 'bandpass', f0: 2400, f1: 600, q: 1.4, tau: 0.02, pan });
  }

  _sfxInfectedAttack(p) {
    if (!this._ok() || !this._throttle('infected_attack', 0.07) || !this._reserve(0.5)) return;
    const sp = this._spatial(p.x, p.y);
    const g = sp.gain * (0.75 + Math.random() * 0.35);
    const pitch = 0.82 + Math.random() * 0.42;
    const pan = clampNum(sp.pan + (Math.random() - 0.5) * 0.2, -1, 1);
    const t = this._now() + 0.006;
    // Snarl: saw through band-limited lowpass with a falling "throat" pitch.
    this._tone(t, { type: 'sawtooth', f0: 128 * pitch, mid: 112 * pitch, midAt: 0.25, f1: 74 * pitch, dur: 0.24, gain: 0.145 * g, attack: 0.022, cut: 560, cutType: 'lowpass', q: 2.6, tau: 0.07, pan, bus: 'voice', send: 0.12 });
    // Breath / wet rasp.
    this._noise(t, { dur: 0.22, gain: 0.12 * g, attack: 0.02, type: 'bandpass', f0: 420 * pitch, f1: 240 * pitch, q: 1.8, tau: 0.065, pan, bus: 'voice', send: 0.1 });
    // Teeth clicks / rattle.
    const base = t + 0.01;
    for (let i = 0; i < 3; i++) {
      this._noise(base + i * randRange(0.024, 0.036), { dur: 0.016, gain: 0.06 * g, attack: 0.001, type: 'bandpass', f0: 2500 + Math.random() * 1500, q: 2.4, tau: 0.006, pan, bus: 'voice' });
    }
  }

  _sfxClimbStart(p) {
    if (!this._ok() || !this._throttle('climb_start', 0.09) || !this._reserve(0.45)) return;
    const sp = this._spatial(p.x, p.y);
    const g = sp.gain * (0.7 + Math.random() * 0.35);
    const pitch = 0.85 + Math.random() * 0.3;
    const pan = clampNum(sp.pan + (Math.random() - 0.5) * 0.25, -1, 1);
    const t = this._now() + 0.006;
    // Nails / claws dragging up the barricade: two upward scrapes.
    this._noise(t, { dur: 0.17, gain: 0.135 * g, attack: 0.03, type: 'bandpass', f0: 1500 * pitch, f1: 2700 * pitch, q: 1.4, tau: 0.05, pan, hold: 0.02, bus: 'voice', send: 0.14 });
    this._noise(t + 0.13, { dur: 0.14, gain: 0.108 * g, attack: 0.025, type: 'bandpass', f0: 1900 * pitch, f1: 3100 * pitch, q: 1.5, tau: 0.045, pan, bus: 'voice', send: 0.12 });
    // Low effort grunt.
    this._tone(t + 0.02, { type: 'sawtooth', f0: 104 * pitch, f1: 78 * pitch, dur: 0.26, gain: 0.1 * g, attack: 0.04, cut: 420, cutType: 'lowpass', q: 2, tau: 0.08, pan, bus: 'voice', send: 0.15 });
    // Knuckle / bone rattle on the wall.
    for (let i = 0; i < 3; i++) {
      this._noise(t + 0.03 + i * 0.035, { dur: 0.014, gain: 0.06 * g, attack: 0.001, type: 'bandpass', f0: 2800 * pitch, q: 2.2, tau: 0.006, pan, bus: 'voice' });
    }
  }

  _sfxPlayerHurt(p) {
    if (!this._ok() || !this._throttle('player_hurt', 0.08) || !this._reserve(1.4)) return;
    const t = this._now() + 0.005;
    // Dull impact in the chest.
    this._tone(t, { type: 'sine', f0: 118, f1: 42, dur: 0.24, gain: 0.34, attack: 0.004, tau: 0.06 });
    this._noise(t, { dur: 0.14, gain: 0.17, attack: 0.003, type: 'lowpass', f0: 800, f1: 160, q: 0.8, tau: 0.04, pan: 0 });
    // Tearing cloth / skin.
    this._noise(t + 0.01, { dur: 0.06, gain: 0.07, attack: 0.002, type: 'bandpass', f0: 1900, f1: 700, q: 1.2, tau: 0.02, pan: 0.05 });
    // Mid sting.
    this._tone(t, { type: 'triangle', f0: 310, f1: 180, dur: 0.16, gain: 0.05, attack: 0.004, tau: 0.045, pan: 0 });
    // Tinnitus ping (quiet, long, slow beating between two partials).
    this._tone(t + 0.03, { type: 'sine', f0: 3900, f1: 3720, dur: 1.25, gain: 0.038, attack: 0.05, tau: 0.3, pan: 0.1, send: 0.2 });
    this._tone(t + 0.03, { type: 'sine', f0: 5880, f1: 5500, dur: 0.9, gain: 0.014, attack: 0.06, tau: 0.22, pan: -0.1 });
  }

  _sfxShove(p) {
    if (!this._ok() || !this._throttle('shove', 0.15) || !this._reserve(0.4)) return;
    const ang = finiteOr(p.angle, 0);
    const pan = clampNum(Math.sin(ang) * 0.3, -0.35, 0.35);
    const t = this._now() + 0.005;
    // Arm whoosh (rising then falling bandpass).
    this._noise(t, { dur: 0.2, gain: 0.17, attack: 0.035, type: 'bandpass', f0: 380, f1: 1500, q: 1.1, tau: 0.055, pan, send: 0.08 });
    this._noise(t + 0.05, { dur: 0.16, gain: 0.1, attack: 0.02, type: 'bandpass', f0: 1300, f1: 520, q: 1.2, tau: 0.045, pan });
    // Uniform cloth.
    this._noise(t, { dur: 0.12, gain: 0.1, attack: 0.02, type: 'lowpass', f0: 700, f1: 300, q: 0.7, tau: 0.035, pan });
    // Body impact thump.
    this._tone(t + 0.07, { type: 'sine', f0: 96, f1: 44, dur: 0.16, gain: 0.34, attack: 0.004, tau: 0.05, pan });
    this._noise(t + 0.07, { dur: 0.09, gain: 0.16, attack: 0.003, type: 'lowpass', f0: 520, f1: 140, q: 0.8, tau: 0.03, pan });
  }

  _sfxWallHit(p) {
    if (!this._ok() || !this._throttle('wall_hit', 0.045) || !this._reserve(0.65)) return;
    const sp = this._spatial(p.x, p.y);
    const heavy = !!p.heavy;
    const g = sp.gain * (0.85 + Math.random() * 0.25) * (heavy ? 1.22 : 1);
    const pitch = 0.92 + Math.random() * 0.16;
    const pan = sp.pan;
    const t = this._now() + 0.005;
    // Heavy thud.
    this._tone(t, { type: 'sine', f0: (heavy ? 96 : 108) * pitch, f1: 40, dur: heavy ? 0.3 : 0.2, gain: 0.38 * g, attack: 0.004, tau: heavy ? 0.085 : 0.065, pan: pan * 0.5 });
    // Concrete crunch.
    this._noise(t, { dur: heavy ? 0.2 : 0.13, gain: 0.24 * g, attack: 0.002, type: 'bandpass', f0: 780 * pitch, f1: 240, q: 0.7, tau: heavy ? 0.055 : 0.04, pan, send: 0.12 });
    // Inharmonic short clang partials (low-mid metal, not a bell).
    this._tone(t, { type: 'triangle', f0: 196 * pitch, f1: 188 * pitch, dur: 0.34, gain: 0.085 * g, attack: 0.002, tau: 0.11, pan: clampNum(pan - 0.1, -1, 1), send: 0.2 });
    this._tone(t + 0.002, { type: 'triangle', f0: 287 * pitch, f1: 273 * pitch, dur: 0.26, gain: 0.06 * g, attack: 0.002, tau: 0.085, pan: clampNum(pan + 0.1, -1, 1), send: 0.18 });
    this._tone(t + 0.004, { type: 'sine', f0: 431 * pitch, f1: 408 * pitch, dur: 0.2, gain: 0.045 * g, attack: 0.002, tau: 0.06, pan, send: 0.15 });
    // Sharp impact crack.
    this._noise(t, { dur: 0.045, gain: 0.12 * g, attack: 0.001, type: 'highpass', f0: 2400, f1: 900, q: 0.7, tau: 0.015, pan });
  }

  /** Two-tone industrial klaxon motif (hi -> lo minor third), band-limited. */
  _klaxon(when, cycles = 2) {
    const hi = 415;
    const lo = 311;
    for (let i = 0; i < cycles; i++) {
      const base = when + i * 0.58;
      const last = i === cycles - 1;
      const dLo = last ? 0.34 : 0.25;
      for (const [freq, pan] of [[hi, -0.15], [lo, 0.15]]) {
        const isLo = freq === lo;
        const at = isLo ? base + 0.27 : base;
        const dur = isLo ? dLo : 0.3;
        const hold = isLo ? (last ? 0.11 : 0.14) : 0.17;
        this._tone(at, { type: 'sawtooth', f0: freq, f1: freq * (last && isLo ? 0.9 : 0.995), dur, gain: isLo ? 0.09 : 0.08, attack: 0.012, hold, cut: 1150, cutType: 'lowpass', q: 1.4, tau: 0.07, pan, send: 0.25 });
        this._tone(at, { type: 'triangle', f0: freq * 2, f1: freq * 2 * 0.992, dur, gain: 0.028, attack: 0.012, hold, cut: 2100, cutType: 'lowpass', q: 1, tau: 0.06, pan: -pan, send: 0.2 });
      }
    }
  }

  _sfxWallBreak(p) {
    if (!this._ok() || !this._throttle('wall_break', 0.7) || !this._reserve(2.4)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = sp.pan * 0.8;
    const t = this._now() + 0.005;
    // 1) Massive low boom + sub drop.
    this._tone(t, { type: 'sine', f0: 74, f1: 26, dur: 0.6, gain: 0.66, attack: 0.004, tau: 0.15 });
    this._tone(t, { type: 'sine', f0: 54, f1: 22, dur: 0.85, gain: 0.28, attack: 0.006, tau: 0.24 });
    // 2) Crash blast (wide low + mid).
    this._noise(t, { dur: 0.75, gain: 0.52, attack: 0.003, type: 'lowpass', f0: 2000, f1: 110, q: 0.8, tau: 0.17, pan, send: 0.3 });
    this._noise(t, { dur: 0.5, gain: 0.24, attack: 0.002, type: 'bandpass', f0: 900, f1: 180, q: 0.6, tau: 0.12, pan, send: 0.24 });
    // 3) Sharp concrete crack.
    this._noise(t, { dur: 0.07, gain: 0.3, attack: 0.001, type: 'highpass', f0: 2600, f1: 800, q: 0.7, tau: 0.025, pan });
    // 4) Twisted rebar / plate partials.
    this._tone(t + 0.01, { type: 'triangle', f0: 172, f1: 160, dur: 0.6, gain: 0.09, attack: 0.003, tau: 0.2, pan: clampNum(pan - 0.2, -1, 1), send: 0.3 });
    this._tone(t + 0.012, { type: 'triangle', f0: 261, f1: 243, dur: 0.45, gain: 0.065, attack: 0.003, tau: 0.15, pan: clampNum(pan + 0.2, -1, 1), send: 0.28 });
    this._tone(t + 0.014, { type: 'sine', f0: 388, f1: 359, dur: 0.35, gain: 0.045, attack: 0.003, tau: 0.12, pan, send: 0.25 });
    // 5) Rubble scatter.
    for (let i = 0; i < 5; i++) {
      const dt = 0.18 + i * 0.11 + Math.random() * 0.08;
      const side = (i % 2 ? 1 : -1) * (0.1 + Math.random() * 0.25);
      this._noise(t + dt, { dur: 0.09 + Math.random() * 0.08, gain: 0.09 + Math.random() * 0.06, attack: 0.004, type: 'bandpass', f0: 1400 + Math.random() * 1600, f1: 500, q: 1.1, tau: 0.035, pan: clampNum(pan + side, -1, 1), send: 0.2 });
    }
    // 6) Short klaxon motif: breach alarm (2 falling cycles, low-passed).
    this._klaxon(t + 0.16, 2);
  }

  _sfxWallRepaired(p) {
    if (!this._ok() || !this._throttle('wall_repaired', 0.15) || !this._reserve(0.8)) return;
    const seg = clampNum(finiteOr(p.segment, 2), 0, 4);
    // Approximate segment centre on the wall so the confirm pans sensibly.
    const sp = this._spatial(170 + (seg + 0.5) * 316, 540);
    const g = sp.gain;
    const pan = sp.pan;
    const t = this._now() + 0.005;
    // Ratchet clicks.
    this._clack(t, { gain: 0.12 * g, f: 150, ring: 2750, pan, bright: 2100 });
    this._clack(t + 0.11, { gain: 0.155 * g, f: 122, ring: 3000, pan, bright: 2400 });
    // Soft warm confirm (fifth) — "segment secured".
    this._tone(t + 0.16, { type: 'triangle', f0: 392, dur: 0.34, gain: 0.07 * g, attack: 0.02, cut: 1200, cutType: 'lowpass', tau: 0.15, pan, send: 0.2 });
    this._tone(t + 0.22, { type: 'triangle', f0: 587.3, dur: 0.42, gain: 0.063 * g, attack: 0.025, cut: 1500, cutType: 'lowpass', tau: 0.18, pan, send: 0.22 });
    this._tone(t + 0.3, { type: 'sine', f0: 147, f1: 110, dur: 0.2, gain: 0.17 * g, attack: 0.005, tau: 0.045, pan });
  }

  _sfxSquadDown(p) {
    if (!this._ok() || !this._throttle('squad_down', 0.25) || !this._reserve(1.0)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = p.x == null ? 0 : sp.pan;
    const t = this._now() + 0.005;
    // Sub drop = stomach-drop.
    this._tone(t, { type: 'sine', f0: 86, f1: 38, dur: 0.42, gain: 0.28, attack: 0.005, tau: 0.09 });
    this._noise(t, { dur: 0.2, gain: 0.13, attack: 0.004, type: 'lowpass', f0: 700, f1: 140, q: 0.8, tau: 0.045, pan, send: 0.15 });
    // Urgent falling two-tone radio alarm (low-passed saw, not shrill).
    this._tone(t + 0.04, { type: 'sawtooth', f0: 760, f1: 752, dur: 0.34, gain: 0.1, attack: 0.01, hold: 0.16, cut: 1500, cutType: 'lowpass', q: 1.2, tau: 0.09, pan: clampNum(pan - 0.12, -1, 1), send: 0.18 });
    this._tone(t + 0.22, { type: 'sawtooth', f0: 566, f1: 540, dur: 0.46, gain: 0.11, attack: 0.01, hold: 0.16, cut: 1300, cutType: 'lowpass', q: 1.2, tau: 0.1, pan: clampNum(pan + 0.12, -1, 1), send: 0.18 });
    // Radio squelch under it.
    this._noise(t + 0.02, { dur: 0.34, gain: 0.055, attack: 0.02, type: 'bandpass', f0: 1700, f1: 1100, q: 1.2, tau: 0.07, pan, hold: 0.1 });
  }

  _sfxSquadRevived(p) {
    if (!this._ok() || !this._throttle('squad_revived', 0.2) || !this._reserve(1.3)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = p.x == null ? 0 : sp.pan;
    const g = sp.gain;
    const t = this._now() + 0.005;
    // Warm rising pad chord (Aadd9), slow attack.
    const notes = [220, 277.2, 329.6, 440];
    for (let i = 0; i < notes.length; i++) {
      this._tone(t + i * 0.03, { type: i === 0 ? 'triangle' : 'sine', f0: notes[i], dur: 1.05, gain: 0.075 * g, attack: 0.16, cut: 1400, cutType: 'lowpass', tau: 0.32, pan: clampNum(pan + (i - 1.5) * 0.12, -1, 1), send: 0.3 });
    }
    this._tone(t, { type: 'triangle', f0: 110, dur: 0.9, gain: 0.068 * g, attack: 0.1, cut: 600, cutType: 'lowpass', tau: 0.28, pan, send: 0.15 });
    // Inhale / exhale breaths.
    this._noise(t + 0.02, { dur: 0.42, gain: 0.1 * g, attack: 0.14, type: 'bandpass', f0: 520, f1: 900, q: 1.4, tau: 0.13, pan, send: 0.15, hold: 0.02 });
    this._noise(t + 0.42, { dur: 0.5, gain: 0.08 * g, attack: 0.06, type: 'bandpass', f0: 860, f1: 420, q: 1.4, tau: 0.16, pan });
    // Soft life-pulse thump.
    this._tone(t, { type: 'sine', f0: 92, f1: 62, dur: 0.3, gain: 0.2 * g, attack: 0.03, tau: 0.075, pan });
  }

  _sfxSquadDead(p) {
    if (!this._ok() || !this._throttle('squad_dead', 0.2) || !this._reserve(1.6)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = p.x == null ? 0 : sp.pan;
    const t = this._now() + 0.005;
    // Flat, slowly sagging tone (the line goes quiet).
    this._tone(t, { type: 'sine', f0: 466, f1: 430, dur: 1.2, gain: 0.05, attack: 0.02, hold: 0.2, tau: 0.3, pan, send: 0.25 });
    this._tone(t, { type: 'sine', f0: 233, f1: 215, dur: 1.2, gain: 0.045, attack: 0.03, hold: 0.2, tau: 0.3, pan, send: 0.2 });
    // Low tomb hit.
    this._tone(t, { type: 'sine', f0: 68, f1: 33, dur: 0.7, gain: 0.34, attack: 0.006, tau: 0.12 });
    this._noise(t, { dur: 0.45, gain: 0.16, attack: 0.005, type: 'lowpass', f0: 520, f1: 110, q: 0.8, tau: 0.08, pan, send: 0.2 });
    // Fading radio static.
    this._noise(t + 0.1, { dur: 1.1, gain: 0.05, attack: 0.03, type: 'bandpass', f0: 1600, f1: 600, q: 1.0, tau: 0.3, pan, send: 0.15 });
  }

  // ==========================================================================
  // Lure (flare) & orbital strike
  // ==========================================================================

  _sfxFlare(p) {
    if (!this._ok() || !this._throttle('flare', 0.3) || !this._reserve(1.2)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = sp.pan;
    const t = this._now() + 0.005;
    // Ignition pop + compression thump.
    this._noise(t, { dur: 0.07, gain: 0.22, attack: 0.002, type: 'bandpass', f0: 900, f1: 500, q: 0.8, tau: 0.022, pan, send: 0.1 });
    this._tone(t, { type: 'sine', f0: 250, f1: 130, dur: 0.12, gain: 0.18, attack: 0.004, tau: 0.04, pan });
    // Flame whoosh + bright hiss bloom.
    this._noise(t + 0.01, { dur: 0.55, gain: 0.2, attack: 0.025, type: 'highpass', f0: 1500, f1: 3200, q: 0.7, tau: 0.16, pan, send: 0.15, hold: 0.06 });
    this._noise(t + 0.01, { dur: 0.45, gain: 0.11, attack: 0.03, type: 'bandpass', f0: 520, f1: 1700, q: 0.9, tau: 0.13, pan });
    // Ignition crackle sparks.
    for (let i = 0; i < 6; i++) {
      const dt = 0.08 + i * 0.075 + Math.random() * 0.05;
      this._noise(t + dt, { dur: 0.018 + Math.random() * 0.02, gain: 0.045 + Math.random() * 0.05, attack: 0.001, type: 'bandpass', f0: 2600 + Math.random() * 2400, q: 2.0, tau: 0.008, pan: clampNum(pan + (Math.random() - 0.5) * 0.2, -1, 1) });
    }
  }

  _sfxStrikeWarn(p) {
    if (!this._ok() || !this._throttle('strike_warn', 0.4)) return;
    const delay = clampNum(finiteOr(p.delay, 1.25), 0.4, 3.0);
    if (!this._reserve(delay + 0.7)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = sp.pan * 0.6;
    const t = this._now() + 0.006;
    // Targeting chirps (radio "lock" acknowledgement).
    const chirps = [1320, 1560, 1860];
    for (let i = 0; i < chirps.length; i++) {
      this._tone(t + i * 0.07, { type: 'triangle', f0: chirps[i], dur: 0.07, gain: 0.05, attack: 0.004, cut: 2600, cutType: 'lowpass', tau: 0.025, pan: clampNum(pan + 0.25, -1, 1), send: 0.1 });
    }
    // Rising charge siren (level + pitch + filter all climb together).
    this._tone(t + 0.08, { type: 'sawtooth', f0: 170, f1: 880, dur: delay, gain: 0.19, swell: true, peakAt: 0.9, cut: 1400, cut1: 2600, cutType: 'lowpass', q: 1.6, pan: clampNum(pan - 0.15, -1, 1), send: 0.15 });
    this._tone(t + 0.08, { type: 'triangle', f0: 255, f1: 1320, dur: delay, gain: 0.09, swell: true, peakAt: 0.9, pan: clampNum(pan + 0.15, -1, 1), send: 0.15 });
    this._noise(t + 0.08, { dur: delay, gain: 0.14, swell: true, peakAt: 0.9, type: 'bandpass', f0: 320, f1: 3200, q: 1.1, pan, send: 0.12 });
  }

  _silenceStrike() {
    if (!this.ctx || !this._built || !this._layer || !this._layer.strike) return;
    this._auto('strikeGain', this._layer.strike.gain, 0, 0.03, 0.002);
  }

  _sfxStrikeBoom(p) {
    if (!this._ok() || !this._throttle('strike_boom', 0.3) || !this._reserve(3.0)) return;
    const sp = this._spatial(p.x, p.y);
    const pan = sp.pan * 0.7;
    const t = this._now() + 0.005;
    // 1) Huge sub drop + lingering sub rumble.
    this._tone(t, { type: 'sine', f0: 98, f1: 24, dur: 0.95, gain: 0.72, attack: 0.005, tau: 0.2 });
    this._tone(t + 0.02, { type: 'sine', f0: 62, f1: 20, dur: 1.5, gain: 0.36, attack: 0.01, tau: 0.34 });
    // 2) Explosion crack + wide blast + mid body.
    this._noise(t, { dur: 0.09, gain: 0.42, attack: 0.001, type: 'highpass', f0: 2400, f1: 600, q: 0.7, tau: 0.03, pan, send: 0.2 });
    this._noise(t, { dur: 1.0, gain: 0.6, attack: 0.002, type: 'lowpass', f0: 4200, f1: 90, q: 0.8, tau: 0.24, pan, send: 0.34 });
    this._noise(t + 0.01, { dur: 0.55, gain: 0.3, attack: 0.004, type: 'bandpass', f0: 720, f1: 120, q: 0.6, tau: 0.13, pan, send: 0.25 });
    // 3) Secondary rumbles rolling left/right.
    this._noise(t + 0.14, { dur: 1.2, gain: 0.22, attack: 0.08, type: 'lowpass', f0: 420, f1: 70, q: 0.7, tau: 0.32, pan: clampNum(pan - 0.2, -1, 1), send: 0.3 });
    this._noise(t + 0.22, { dur: 1.1, gain: 0.17, attack: 0.1, type: 'lowpass', f0: 360, f1: 60, q: 0.7, tau: 0.3, pan: clampNum(pan + 0.2, -1, 1), send: 0.25 });
    // 4) Debris / ember pops.
    for (let i = 0; i < 6; i++) {
      const dt = 0.22 + i * 0.14 + Math.random() * 0.1;
      this._noise(t + dt, { dur: 0.05 + Math.random() * 0.05, gain: 0.07 + Math.random() * 0.06, attack: 0.002, type: 'bandpass', f0: 900 + Math.random() * 1800, f1: 400, q: 1.2, tau: 0.02, pan: clampNum(pan + (Math.random() - 0.5) * 0.7, -1, 1), send: 0.2 });
    }
    // 5) Ringing tail (quiet tinnitus + narrow resonant hiss).
    this._tone(t + 0.04, { type: 'sine', f0: 4200, f1: 3860, dur: 2.4, gain: 0.032, attack: 0.06, tau: 0.65, pan: 0.12, send: 0.3 });
    this._tone(t + 0.04, { type: 'sine', f0: 6280, f1: 5800, dur: 1.8, gain: 0.016, attack: 0.08, tau: 0.5, pan: -0.12, send: 0.25 });
    this._noise(t + 0.05, { dur: 2.0, gain: 0.03, attack: 0.12, type: 'bandpass', f0: 3300, q: 6, tau: 0.6, pan, send: 0.3 });
  }

  // ==========================================================================
  // Flow / UI stings
  // ==========================================================================

  _sfxRunStart() {
    if (!this._ok() || !this._throttle('run_start', 0.5) || !this._reserve(1.2)) return;
    const t = this._now() + 0.006;
    // Boot-up thump.
    this._tone(t, { type: 'sine', f0: 64, f1: 40, dur: 0.7, gain: 0.3, attack: 0.01, tau: 0.16 });
    // Radio opens.
    this._noise(t, { dur: 0.28, gain: 0.06, attack: 0.02, type: 'bandpass', f0: 1800, f1: 1400, q: 1.3, tau: 0.07, pan: -0.1, hold: 0.06 });
    // Confirm tones (A4 -> E5).
    this._tone(t + 0.16, { type: 'triangle', f0: 440, dur: 0.16, gain: 0.055, attack: 0.01, cut: 1800, cutType: 'lowpass', tau: 0.09, pan: -0.15, send: 0.2 });
    this._tone(t + 0.27, { type: 'triangle', f0: 659.3, dur: 0.3, gain: 0.06, attack: 0.012, cut: 2000, cutType: 'lowpass', tau: 0.16, pan: 0.1, send: 0.25 });
    // Air swell.
    this._noise(t + 0.05, { dur: 0.9, gain: 0.07, attack: 0.3, type: 'bandpass', f0: 500, f1: 1500, q: 0.9, tau: 0.28, pan: 0, send: 0.2 });
  }

  _sfxWaveStart(p) {
    if (!this._ok() || !this._throttle('wave_start', 0.6) || !this._reserve(2.2)) return;
    let n = 0;
    if (Number.isFinite(p.index)) n = p.index;
    else if (typeof p.wave === 'number' && Number.isFinite(p.wave)) n = p.wave - 1;
    else if (p.wave && typeof p.wave === 'object' && Number.isFinite(p.wave.id)) n = p.wave.id - 1;
    const lvl = clamp01(n / 6);
    const t = this._now() + 0.006;
    // Low brass cluster swell (detuned saws) rising with wave number.
    const voices = [
      [55, 0.11, -0.2],
      [55.35, 0.095, 0.2],
      [82.5, 0.085, -0.1],
      [110, 0.065, 0.15],
      [110.4, 0.055, -0.15],
    ];
    for (let i = 0; i < voices.length; i++) {
      const [f, g, pan] = voices[i];
      this._tone(t, { type: 'sawtooth', f0: f, f1: f * 1.015, dur: 1.4, gain: g * (0.8 + lvl * 0.4), swell: true, peakAt: 0.82, cut: 180, cut1: 420 + lvl * 700, cutType: 'lowpass', q: 1.3, pan, send: 0.25 });
    }
    // Air riser.
    this._noise(t, { dur: 1.35, gain: 0.1, swell: true, peakAt: 0.85, type: 'bandpass', f0: 220, f1: 1900, q: 1.0, pan: 0, send: 0.25 });
    // Downbeat accent.
    const ta = t + 1.02;
    const acc = 0.72 + lvl * 0.42;
    this._tone(ta, { type: 'sine', f0: 82, f1: 38, dur: 0.7, gain: 0.5 * acc, attack: 0.005, tau: 0.16 });
    this._noise(ta, { dur: 0.5, gain: 0.3 * acc, attack: 0.003, type: 'lowpass', f0: 1600, f1: 150, q: 0.8, tau: 0.12, send: 0.3 });
    this._noise(ta, { dur: 0.06, gain: 0.16 * acc, attack: 0.001, type: 'highpass', f0: 2200, f1: 700, q: 0.7, tau: 0.02 });
    this._tone(ta, { type: 'triangle', f0: 220, f1: 218, dur: 0.8, gain: 0.05, attack: 0.01, cut: 900, cutType: 'lowpass', tau: 0.25, send: 0.3, pan: 0.2 });
  }

  _sfxWaveClear() {
    if (!this._ok() || !this._throttle('wave_clear', 0.5) || !this._reserve(2.5)) return;
    const t = this._now() + 0.006;
    // Dadd9 relief chord, slow attack, warm.
    const chord = [
      [146.83, 0.07, 0.0, 'sine'],
      [220.0, 0.065, 0.05, 'sine'],
      [329.63, 0.055, 0.1, 'triangle'],
      [440.0, 0.045, 0.16, 'triangle'],
      [587.33, 0.028, 0.22, 'sine'],
    ];
    for (let i = 0; i < chord.length; i++) {
      const [f, g, dt, type] = chord[i];
      this._tone(t + dt, { type, f0: f, dur: 2.1, gain: g, attack: 0.16, cut: 1500, cutType: 'lowpass', tau: 0.42, pan: -0.25 + i * 0.12, send: 0.35 });
    }
    // Airy breath swell.
    this._noise(t, { dur: 1.8, gain: 0.07, attack: 0.35, type: 'bandpass', f0: 480, f1: 900, q: 0.8, tau: 0.4, pan: 0, send: 0.3 });
    // Soft release thump + confirmation tick.
    this._tone(t, { type: 'sine', f0: 86, f1: 56, dur: 0.46, gain: 0.22, attack: 0.02, tau: 0.11 });
    this._tone(t + 0.02, { type: 'triangle', f0: 880, dur: 0.12, gain: 0.03, attack: 0.005, tau: 0.05, pan: 0.2, send: 0.25 });
  }

  _sfxUpgradeOffer() {
    if (!this._ok() || !this._throttle('upgrade_offer', 0.3) || !this._reserve(1.1)) return;
    const t = this._now() + 0.006;
    // Scanner sweep.
    this._noise(t, { dur: 0.4, gain: 0.07, attack: 0.06, type: 'bandpass', f0: 1600, f1: 3600, q: 2.2, tau: 0.13, pan: 0, send: 0.15 });
    // Clean rising glass chimes.
    const notes = [[880, 0], [1174.7, 0.085], [1568, 0.17], [1760, 0.26]];
    for (let i = 0; i < notes.length; i++) {
      const [f, dt] = notes[i];
      const pan = -0.25 + i * 0.16;
      this._tone(t + 0.03 + dt, { type: 'sine', f0: f, dur: 0.5, gain: 0.085, attack: 0.006, tau: 0.17, pan, send: 0.3 });
      this._tone(t + 0.03 + dt, { type: 'triangle', f0: f * 2, dur: 0.16, gain: 0.026, attack: 0.004, tau: 0.055, pan, send: 0.2 });
    }
    // Soft data bed.
    this._tone(t, { type: 'sine', f0: 220, dur: 0.5, gain: 0.11, attack: 0.05, tau: 0.17, send: 0.1 });
  }

  _sfxUpgradeChosen() {
    if (!this._ok() || !this._throttle('upgrade_chosen', 0.15) || !this._reserve(0.8)) return;
    const t = this._now() + 0.006;
    // Rising confirm sweep + sparkle + grounding thump.
    this._tone(t, { type: 'triangle', f0: 587.3, f1: 880, dur: 0.26, gain: 0.065, attack: 0.01, cut: 2200, cutType: 'lowpass', tau: 0.09, send: 0.25, pan: -0.1 });
    this._tone(t + 0.08, { type: 'sine', f0: 1318.5, dur: 0.5, gain: 0.04, attack: 0.01, tau: 0.16, send: 0.3, pan: 0.1 });
    this._tone(t, { type: 'sine', f0: 94, f1: 58, dur: 0.24, gain: 0.2, attack: 0.006, tau: 0.06 });
    this._noise(t, { dur: 0.1, gain: 0.045, attack: 0.004, type: 'bandpass', f0: 2400, f1: 3200, q: 1.8, tau: 0.035, pan: 0.1 });
  }

  _sfxSubtitle(p) {
    if (!this._ok() || p.tone !== 'radio') return;
    if (!this._throttle('subtitle:radio', 0.18) || !this._reserve(0.8)) return;
    const t = this._now() + 0.005;
    const pan = -0.2;
    // Squelch open: brief static burst + band-limited beep.
    this._noise(t, { dur: 0.07, gain: 0.088, attack: 0.003, type: 'bandpass', f0: 1900, f1: 1500, q: 1.8, tau: 0.03, pan, hold: 0.02 });
    this._tone(t, { type: 'sine', f0: 1080, f1: 980, dur: 0.055, gain: 0.055, attack: 0.003, cut: 2200, cutType: 'lowpass', tau: 0.02, pan });
    this._noise(t, { dur: 0.03, gain: 0.048, attack: 0.001, type: 'highpass', f0: 3000, tau: 0.008, pan });
    // Squelch close at end of line (clamped so it stays a blip, not a timer).
    const d = clampNum(finiteOr(p.duration, 1.2), 0.5, 2.6);
    this._noise(t + d, { dur: 0.05, gain: 0.055, attack: 0.003, type: 'bandpass', f0: 1700, f1: 1200, q: 1.6, tau: 0.022, pan });
    this._tone(t + d, { type: 'sine', f0: 920, f1: 860, dur: 0.05, gain: 0.04, attack: 0.003, cut: 2000, cutType: 'lowpass', tau: 0.02, pan });
  }

  _sfxPause() {
    if (!this._ok() || !this._throttle('pause', 0.1)) return;
    const t = this._now() + 0.004;
    // Soft falling two-note (stays audible through the duck via the ui bus).
    this._tone(t, { type: 'sine', f0: 520, f1: 390, dur: 0.14, gain: 0.08, attack: 0.006, cut: 1400, cutType: 'lowpass', tau: 0.05, pan: 0, bus: 'ui' });
    this._tone(t + 0.05, { type: 'sine', f0: 390, f1: 294, dur: 0.18, gain: 0.065, attack: 0.008, cut: 1200, cutType: 'lowpass', tau: 0.07, pan: 0, bus: 'ui' });
  }

  _sfxResume() {
    if (!this._ok() || !this._throttle('resume', 0.1)) return;
    const t = this._now() + 0.004;
    // Rising two-note.
    this._tone(t, { type: 'sine', f0: 330, f1: 440, dur: 0.14, gain: 0.075, attack: 0.006, cut: 1400, cutType: 'lowpass', tau: 0.05, pan: 0, bus: 'ui' });
    this._tone(t + 0.05, { type: 'sine', f0: 440, f1: 587.3, dur: 0.18, gain: 0.065, attack: 0.008, cut: 1600, cutType: 'lowpass', tau: 0.07, pan: 0, bus: 'ui' });
  }

  _sfxVictory() {
    if (!this._ok() || !this._throttle('victory', 1.0) || !this._reserve(7.4)) return;
    const t = this._now() + 0.01;
    // Somber-warm progression (Dm -> Bb -> C -> F), slow attacks, long release.
    const chords = [
      [0.0, 2.9, [146.83, 220.0, 349.23, 440.0]],
      [1.3, 2.8, [116.54, 174.61, 293.66, 349.23]],
      [2.6, 2.8, [130.81, 196.0, 329.63, 392.0]],
      [3.9, 3.2, [174.61, 261.63, 440.0, 523.25]],
    ];
    for (let ci = 0; ci < chords.length; ci++) {
      const [at, dur, freqs] = chords[ci];
      for (let i = 0; i < freqs.length; i++) {
        const f = freqs[i];
        const g = (i === 0 ? 0.09 : 0.058) * (i === 3 ? 0.7 : 1);
        this._tone(t + at, { type: i % 2 ? 'triangle' : 'sine', f0: f, dur, gain: g, attack: 0.42, cut: 1300, cutType: 'lowpass', tau: 0.75, pan: -0.3 + i * 0.2, send: 0.42 });
        if (i === 0) {
          this._tone(t + at, { type: 'sine', f0: f * 0.5, dur, gain: g * 0.8, attack: 0.5, tau: 0.8, pan: 0, cut: 500, cutType: 'lowpass', send: 0.2 });
        }
      }
    }
    // Distant sparse bell motif (A5 - F5 - E5 - A5), very soft and slow.
    const bells = [[0.5, 880, 0.035], [2.0, 698.46, 0.03], [3.3, 659.25, 0.028], [4.6, 880, 0.032]];
    for (let i = 0; i < bells.length; i++) {
      const [at, f, g] = bells[i];
      const pan = -0.25 + i * 0.16;
      this._tone(t + at, { type: 'sine', f0: f, dur: 2.6, gain: g, attack: 0.02, tau: 0.75, pan, send: 0.5 });
      this._tone(t + at, { type: 'sine', f0: f * 2.01, dur: 1.1, gain: g * 0.3, attack: 0.015, tau: 0.35, pan, send: 0.4 });
    }
    // Airy relief swell + low root.
    this._noise(t + 0.2, { dur: 6.2, gain: 0.075, attack: 1.6, type: 'bandpass', f0: 420, f1: 900, q: 0.8, tau: 1.2, pan: 0, send: 0.4 });
    this._tone(t, { type: 'sine', f0: 73.42, dur: 3.4, gain: 0.2, attack: 0.6, tau: 0.85, send: 0.15 });
  }

  _sfxDefeat() {
    if (!this._ok() || !this._throttle('defeat', 1.0) || !this._reserve(3.9)) return;
    const t = this._now() + 0.01;
    // Opening blow.
    this._tone(t, { type: 'sine', f0: 76, f1: 36, dur: 0.7, gain: 0.4, attack: 0.008, tau: 0.16 });
    this._noise(t, { dur: 0.45, gain: 0.22, attack: 0.004, type: 'lowpass', f0: 800, f1: 120, q: 0.8, tau: 0.1, pan: 0, send: 0.25 });
    // Descending sub + sagging minor cluster.
    this._tone(t + 0.1, { type: 'sine', f0: 86, f1: 28, dur: 2.6, gain: 0.4, attack: 0.05, tau: 0.7, send: 0.15 });
    this._tone(t + 0.1, { type: 'sawtooth', f0: 196, f1: 65.4, dur: 2.8, gain: 0.075, attack: 0.15, cut: 620, cut1: 180, cutType: 'lowpass', q: 1.6, tau: 0.8, pan: -0.15, send: 0.35 });
    this._tone(t + 0.2, { type: 'triangle', f0: 233, f1: 77.8, dur: 2.6, gain: 0.05, attack: 0.2, cut: 700, cut1: 200, cutType: 'lowpass', q: 1.2, tau: 0.75, pan: 0.15, send: 0.35 });
    // Static wash drifting in.
    this._noise(t + 0.4, { dur: 2.6, gain: 0.065, attack: 0.6, type: 'bandpass', f0: 1400, f1: 500, q: 1.0, tau: 0.7, pan: 0, send: 0.3 });
    // Fading flatline beep.
    this._tone(t + 1.9, { type: 'sine', f0: 440, f1: 436, dur: 1.5, gain: 0.03, attack: 0.02, hold: 0.6, tau: 0.28, pan: 0.1, send: 0.25 });
  }

  // ==========================================================================
  // Sparse ambient / body accents (called from update only)
  // ==========================================================================

  _heartbeatPulse(strength) {
    if (!this._ok()) return;
    const s = clamp01(strength);
    const g = 0.55 + 0.45 * s;
    const t = this._now() + 0.005;
    // Lub.
    this._tone(t, { type: 'sine', f0: 64, f1: 42, dur: 0.13, gain: 0.28 * g, attack: 0.008, cut: 140, cutType: 'lowpass', q: 0.9, tau: 0.045, pan: 0, send: 0.05 });
    this._noise(t, { dur: 0.09, gain: 0.07 * g, attack: 0.006, type: 'lowpass', f0: 180, f1: 80, q: 0.7, tau: 0.03, pan: 0 });
    // Dub.
    this._tone(t + 0.15, { type: 'sine', f0: 56, f1: 38, dur: 0.12, gain: 0.19 * g, attack: 0.008, cut: 130, cutType: 'lowpass', q: 0.9, tau: 0.04, pan: 0, send: 0.04 });
  }

  _ambientTick(phase, threat) {
    const r = Math.random;
    if (phase === 'menu') {
      const roll = r();
      if (roll < 0.56) this._moan(0.07 + r() * 0.03, 560 + r() * 180);
      else if (roll < 0.72) this._creak();
      else if (roll < 0.84) this._knock();
      else this._staticBlip();
      this._timers.amb = 2.0 + r() * 2.8;
    } else if (phase === 'playing') {
      const roll = r();
      if (roll < 0.62) this._moan(0.032 + threat * 0.04 + r() * 0.015, 620 + threat * 520 + r() * 160);
      else if (roll < 0.72) this._creak();
      else if (roll < 0.8) this._knock();
      else this._staticBlip();
      this._timers.amb = (3.6 - threat * 2.3) * (0.7 + r() * 0.7);
    } else if (phase === 'upgrade') {
      if (r() < 0.5) this._staticBlip();
      this._timers.amb = 4.5 + r() * 3;
    } else {
      this._timers.amb = 2.5;
    }
  }

  /** Distant / mid-distance infected moan: saw throat + octave + breath. */
  _moan(gain = 0.06, bright = 620) {
    if (!this._ok()) return;
    const r = Math.random;
    const pan = clampNum((r() * 2 - 1) * 0.8, -0.85, 0.85);
    const dur = 1.0 + r() * 1.1;
    const base = 72 + r() * 52;
    const cut = bright * (0.8 + r() * 0.4);
    const t = this._now() + 0.03 + r() * 0.25;
    this._tone(t, { type: 'sawtooth', f0: base, mid: base * 1.1, midAt: 0.3, f1: base * 0.72, dur, gain, attack: dur * 0.35, hold: dur * 0.12, cut, cutType: 'lowpass', q: 2.6, tau: 0.3, pan, bus: 'voice', send: 0.35 });
    this._tone(t + 0.06, { type: 'triangle', f0: base * 0.5, mid: base * 0.56, midAt: 0.3, f1: base * 0.38, dur: dur * 0.9, gain: gain * 0.6, attack: dur * 0.32, cut: cut * 0.6, cutType: 'lowpass', q: 1.2, tau: 0.28, pan: pan * 0.7, bus: 'voice', send: 0.25 });
    this._noise(t, { dur: dur * 0.8, gain: gain * 0.45, attack: dur * 0.3, type: 'bandpass', f0: cut * 0.9, f1: cut * 0.5, q: 2.2, tau: 0.25, pan, hold: dur * 0.05, bus: 'voice', send: 0.3 });
  }

  /** Sparse metallic creak (far-off barricade / crane flexing). */
  _creak() {
    if (!this._ok()) return;
    const r = Math.random;
    const f = 240 + r() * 180;
    const pan = clampNum((r() * 2 - 1) * 0.8, -0.85, 0.85);
    const t = this._now() + 0.03 + r() * 0.15;
    this._tone(t, { type: 'sawtooth', f0: f, mid: f * 1.18, midAt: 0.45, f1: f * 0.9, dur: 0.42, gain: 0.2, attack: 0.09, cut: f * 3.2, cutType: 'bandpass', q: 7, tau: 0.12, pan, bus: 'ambience', send: 0.4 });
    if (r() < 0.5) this._tone(t + 0.2, { type: 'triangle', f0: f * 0.75, f1: f * 0.6, dur: 0.3, gain: 0.14, attack: 0.05, cut: f * 2.4, cutType: 'bandpass', q: 6, tau: 0.1, pan: -pan * 0.5, bus: 'ambience', send: 0.35 });
  }

  /** Distant double knock against something hollow. */
  _knock() {
    if (!this._ok()) return;
    const r = Math.random;
    const pan = clampNum((r() * 2 - 1) * 0.8, -0.85, 0.85);
    const f = 150 + r() * 50;
    const t = this._now() + 0.03 + r() * 0.12;
    this._tone(t, { type: 'sine', f0: f, f1: f * 0.62, dur: 0.11, gain: 0.075, attack: 0.004, cut: 500, cutType: 'lowpass', q: 0.9, tau: 0.04, pan, bus: 'ambience', send: 0.45 });
    this._noise(t, { dur: 0.035, gain: 0.04, attack: 0.002, type: 'bandpass', f0: 620, f1: 380, q: 1.6, tau: 0.015, pan, bus: 'ambience', send: 0.3 });
    const t2 = t + 0.12 + r() * 0.05;
    this._tone(t2, { type: 'sine', f0: f * 0.94, f1: f * 0.6, dur: 0.1, gain: 0.05, attack: 0.004, cut: 460, cutType: 'lowpass', q: 0.9, tau: 0.04, pan: clampNum(pan + 0.08, -1, 1), bus: 'ambience', send: 0.4 });
  }

  /** Short distant radio static + data chirp. */
  _staticBlip() {
    if (!this._ok()) return;
    const r = Math.random;
    const pan = clampNum((r() * 2 - 1) * 0.5, -0.5, 0.5);
    const t = this._now() + 0.02 + r() * 0.1;
    const dur = 0.12 + r() * 0.18;
    this._noise(t, { dur, gain: 0.055, attack: 0.025, type: 'bandpass', f0: 2100, f1: 1500, q: 2.0, tau: 0.05, pan, bus: 'ambience', send: 0.15 });
    this._tone(t + dur * 0.5, { type: 'triangle', f0: r() < 0.5 ? 1175 : 1397, dur: 0.045, gain: 0.035, attack: 0.003, cut: 2200, cutType: 'lowpass', tau: 0.02, pan, bus: 'ambience', send: 0.15 });
  }

  /** Tiny flare spark pop (update-driven, while a lure is burning). */
  _flarePop(pan) {
    const r = Math.random;
    const t = this._now() + 0.004;
    this._noise(t, { dur: 0.016 + r() * 0.022, gain: 0.05 + r() * 0.06, attack: 0.001, type: 'bandpass', f0: 2400 + r() * 2600, q: 2.4, tau: 0.008, pan: clampNum(pan + (r() - 0.5) * 0.25, -1, 1), send: 0.08 });
    if (r() < 0.3) {
      this._noise(t, { dur: 0.05, gain: 0.04, attack: 0.002, type: 'highpass', f0: 3500 + r() * 1500, tau: 0.015, pan, send: 0.06 });
    }
  }
}

export default AudioEngine;
