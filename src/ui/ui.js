// WZ-3 : 잔열 (RESIDUAL HEAT) — DOM UI controller (HUD, screens, audio controls).
// Owner: UI Lead. Contract: docs/ARCHITECTURE.md §12.
//
// update(game, nowMs) runs every frame from main.js. DOM writes are diffed against the
// current nodes/values, so idle frames are cheap. All dynamic text uses textContent.
// Escape pause/resume and the M mute key are owned by main.js + Input; this module never
// handles them (except Escape while the how-to modal is open, which is menu-only).

import * as CONFIG from '../game/config.js';

const PHASES = new Set(['menu', 'playing', 'upgrade', 'paused', 'victory', 'defeat']);
const REVIVE_RANGE = Math.max(1, num((CONFIG.PLAYER && CONFIG.PLAYER.reviveRange), 76));

const CFG_TITLE = isObj(CONFIG.TITLE) ? CONFIG.TITLE : {};
const CFG_STRINGS = isObj(CONFIG.STRINGS) ? CONFIG.STRINGS : {};
const CFG_WAVES = Array.isArray(CONFIG.WAVES) ? CONFIG.WAVES.filter(isObj) : [];
const CFG_SQUAD = Array.isArray(CONFIG.SQUAD) ? CONFIG.SQUAD.filter(isObj) : [];
const CFG_WEAPONS = isObj(CONFIG.WEAPONS) ? CONFIG.WEAPONS : {};

const FALLBACK_WEAPONS = {
  carbine: { id: 'carbine', slot: 1, name: 'TR-9 카빈', short: 'TR-9', class: 'ASSAULT RIFLE', mag: 30, reload: 1.45 },
  shotgun: { id: 'shotgun', slot: 2, name: 'BR-12 브리처', short: 'BR-12', class: 'BREACHER', mag: 6, reload: 1.95 },
};
// Narrower HUD weapon cards (viewports < 1200px, e.g. 1024×640) use a compact class label
// so `SLOT 01 // ASSAULT RIFLE` never truncates to `ASSAULT R…` (QA-R1-06).
const COMPACT_WEAPON_CLASS_BELOW = 1200;
const COMPACT_WEAPON_CLASS_LABELS = {
  'ASSAULT RIFLE': 'ASSAULT',
};
const FALLBACK_SQUAD = [
  { id: 'han', callsign: 'K-01', name: '하나', role: '소총수', maxHp: 100 },
  { id: 'doyun', callsign: 'K-02', name: '도윤', role: '브리처', maxHp: 110 },
  { id: 'mir', callsign: 'K-03', name: '미르', role: '지정사수', maxHp: 90 },
];
const FALLBACK_STAT_LABELS = {
  time: '생존 시간',
  kills: '사살',
  waves: '돌파 파동',
  wall: '방벽 잔존율',
  squad: '생존 분대원',
  score: '점수',
  rank: '등급',
  weapon: '주력 무기',
};

// ---------------------------------------------------------------------------
// Small safe helpers
// ---------------------------------------------------------------------------
function isObj(v) {
  return v !== null && typeof v === 'object';
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function num(v, fallback = 0) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function clamp01(v) {
  return clamp(v, 0, 1);
}

function pad2(n) {
  return String(Math.max(0, Math.floor(Math.abs(num(n, 0))))).padStart(2, '0');
}

function formatClock(seconds) {
  let total = Math.max(0, Math.floor(num(seconds, 0)));
  const h = Math.floor(total / 3600);
  total -= h * 3600;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

function formatInt(n) {
  const v = Math.round(num(n, 0));
  try {
    return v.toLocaleString('en-US');
  } catch {
    return String(v);
  }
}

function pickStr(...values) {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function getPath(obj, path) {
  let cur = obj;
  for (const part of String(path).split('.')) {
    if (!isObj(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function strAt(path, fallback = '') {
  const v = getPath(CFG_STRINGS, path);
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

function tmpl(template, vars) {
  return String(template == null ? '' : template).replace(/\{(\w+)\}/g, (match, key) => (
    vars && Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
  ));
}

function spanEl(className) {
  const el = document.createElement('span');
  if (className) el.className = className;
  return el;
}

function formatWeaponClassLabel(fullLabel, viewportWidth) {
  const label = typeof fullLabel === 'string' ? fullLabel.trim() : '';
  if (!label) return 'WEAPON';
  if (!(Number(viewportWidth) > 0) || Number(viewportWidth) >= COMPACT_WEAPON_CLASS_BELOW) return label;
  const mapped = COMPACT_WEAPON_CLASS_LABELS[label.toUpperCase()];
  if (mapped) return mapped;
  const words = label.split(/\s+/).filter(Boolean);
  return words.length > 1 ? words[0] : label;
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------
export class UI {
  /**
   * @param {{ game?: object, audio?: object }} [deps]
   */
  constructor({ game, audio } = {}) {
    this.game = isObj(game) ? game : {};
    this.audio = audio || null;

    this._phase = null;
    this._initial = true;
    this._destroyed = false;
    this._timers = new Set();
    this._unsubs = [];
    this._flashSeq = 0;

    // Modal state
    this._howtoOpen = false;
    this._howtoReturnFocus = null;

    // Per-screen signatures / caches
    this._lastUpgradeSig = '';
    this._lastResultSig = '';
    this._lastSquadSig = '';
    this._squadCards = [];
    this._upgradeButtons = [];
    this._clearedWave = 0;
    this._lastWaveStartIndex = -1;
    this._choosingUpgrade = false;
    this._subtitleKey = '';
    this._subtitleSince = 0;
    this._announceSeq = 0;

    // Audio UI mirror (audio engine is the source of truth once initialized)
    this._audio = {
      muted: false,
      volume: 0.7,
      holdUntil: 0,
      lastSync: -Infinity,
    };

    this._dom();

    this._bindEvents();
    this._applyStaticCopy();
    this._syncAudio();
    this._bindHowtoFocus();

    const phase = this._readPhase(this.game);
    this._phase = phase;
    this._enterPhase(phase, this.game, true);
    this._initial = false;
  }

  // =========================================================================
  // DOM lookup
  // =========================================================================
  _dom() {
    const byId = (id) => document.getElementById(id);
    const all = (sel) => Array.from(document.querySelectorAll(sel));

    this.el = {
      // Shell / global
      app: byId('app'),
      canvas: byId('game-canvas'),
      liveRegion: byId('live-region'),
      hudLayer: byId('hud'),
      titleScreen: byId('screen-title'),
      upgradeScreen: byId('screen-upgrade'),
      pauseScreen: byId('screen-pause'),
      resultScreen: byId('screen-result'),
      howtoScreen: byId('screen-howto'),

      // Title
      titleLogoKo: byId('title-logo-ko'),
      titleLogoEn: byId('title-logo-en'),
      titleTagline: byId('title-tagline'),
      titleSub: byId('title-sub'),
      titleLore: byId('title-lore'),
      titleCodes: all('[data-title-code]'),
      titleFooterText: byId('title-footer-text'),
      titleTelemetry: byId('title-telemetry'),
      btnStart: byId('btn-start'),
      btnStartLabel: byId('btn-start-label'),
      btnHowto: byId('btn-howto'),
      btnHowtoLabel: byId('btn-howto-label'),

      // How-to modal
      howtoTitle: byId('howto-title'),
      howtoSubtitle: byId('howto-subtitle'),
      howtoGoalTitle: byId('howto-goal-title'),
      howtoGoalDetail: byId('howto-goal-detail'),
      howtoTipBodies: all('#howto-tips .tip-copy p'),
      howtoControlsBody: byId('howto-controls-body'),
      howtoExtraTip: byId('howto-extra-tip'),
      btnHowtoClose: byId('btn-howto-close'),
      btnHowtoCloseFoot: byId('btn-howto-close-foot'),
      btnHowtoStart: byId('btn-howto-start'),
      btnHowtoStartLabel: byId('btn-howto-start-label'),

      // HUD — top
      hudWaveText: byId('hud-wave-text'),
      hudTime: byId('hud-time'),
      hudWaveName: byId('hud-wave-name'),
      hudWaveCode: byId('hud-wave-code'),
      hudEnemies: byId('hud-enemies'),
      hudKills: byId('hud-kills'),
      hudScore: byId('hud-score'),
      hudDroneLine: byId('hud-drone-line'),
      hudDroneAlt: byId('hud-drone-alt'),
      hudDroneLink: byId('hud-drone-link'),
      hudDroneFeed: byId('hud-drone-feed'),
      hudMute: byId('hud-mute'),
      hudWall: byId('hud-wall'),
      hudWallPct: byId('hud-wall-pct'),
      hudWallLabel: byId('hud-wall-label'),
      hudWallAlert: byId('hud-wall-alert'),
      hudWallState: byId('hud-wall-state'),
      wallSegs: all('#hud-wall-segs .wall-seg'),

      // HUD — bottom left
      hudVitals: byId('hud-vitals'),
      hudVitalsLabel: byId('hud-vitals-label'),
      hudHpNum: byId('hud-hp-num'),
      hudHpMax: byId('hud-hp-max'),
      hudHpFill: byId('hud-hp-fill'),
      hudHpState: byId('hud-hp-state'),
      hudWeapon: byId('hud-weapon'),
      hudWeaponSlot: byId('hud-weapon-slot'),
      hudWeaponClass: byId('hud-weapon-class'),
      hudWeaponName: byId('hud-weapon-name'),
      hudAmmo: byId('hud-ammo'),
      hudMag: byId('hud-mag'),
      hudReloadLabel: byId('hud-reload-label'),
      hudReloadFill: byId('hud-reload-fill'),
      weaponSlots: all('.weapon-slot'),
      abilityRows: {
        lure: document.querySelector('[data-ability="lure"]'),
        strike: document.querySelector('[data-ability="strike"]'),
        shove: document.querySelector('[data-ability="shove"]'),
      },

      // HUD — bottom centre
      hudPrompt: byId('hud-prompt'),
      hudPromptText: byId('hud-prompt-text'),
      hudPromptPct: byId('hud-prompt-pct'),
      hudPromptFill: byId('hud-prompt-fill'),
      hudPromptSub: byId('hud-prompt-sub'),
      hudSubtitle: byId('hud-subtitle'),
      hudSubtitleSpeaker: byId('hud-subtitle-speaker'),
      hudSubtitleText: byId('hud-subtitle-text'),

      // HUD — bottom right
      hudSquadList: byId('hud-squad-list'),
      hudSquadCount: byId('hud-squad-count'),

      // Upgrade
      upgradeTitleMain: byId('upgrade-title-main'),
      upgradeTitleWave: byId('upgrade-title-wave'),
      upgradeTitleSlash: document.querySelector('#upgrade-title .upgrade-title-slash'),
      upgradePrompt: byId('upgrade-prompt'),
      upgradeSubtitle: byId('upgrade-subtitle'),
      upgradeGrid: byId('upgrade-grid'),

      // Pause
      pauseCode: byId('pause-code'),
      pauseTitle: byId('pause-title'),
      pauseSubtitle: byId('pause-subtitle'),
      pauseMeta: byId('pause-meta'),
      pauseHint: byId('pause-hint'),
      pauseControlsLabel: byId('pause-controls-label'),
      pauseControlsList: byId('pause-controls-list'),
      pauseTip: byId('pause-tip'),
      btnResume: byId('btn-resume'),
      btnResumeLabel: byId('btn-resume-label'),
      btnRestart: byId('btn-restart'),
      btnRestartLabel: byId('btn-restart-label'),
      btnPauseTitle: byId('btn-pause-title'),
      btnPauseTitleLabel: byId('btn-pause-title-label'),

      // Result
      resultCode: byId('result-code'),
      resultTitle: byId('result-title'),
      resultEn: byId('result-en'),
      resultReason: byId('result-reason'),
      resultFlavor: byId('result-flavor'),
      resultEmblemLetter: byId('result-emblem-letter'),
      resultRankLabel: byId('result-rank-label'),
      resultRankCode: byId('result-rank-code'),
      resultRankName: byId('result-rank-name'),
      resultRankEn: byId('result-rank-en'),
      resultRankDesc: byId('result-rank-desc'),
      resultStatLabels: all('[data-stat-label]'),
      resultStatValues: all('[data-stat-value]'),
      resultStatNoteSquad: document.querySelector('[data-stat-note="squad"]'),
      btnResultRetry: byId('btn-result-retry'),
      btnResultRetryLabel: byId('btn-result-retry-label'),
      btnResultTitle: byId('btn-result-title'),
      btnResultTitleLabel: byId('btn-result-title-label'),
    };

    this._muteButtons = all('[data-audio-mute]');
    this._volumeSliders = all('[data-audio-volume]');
    this._volumeValues = all('[data-audio-value]');
  }

  // =========================================================================
  // Event wiring
  // =========================================================================
  _bindEvents() {
    const on = (el, type, handler) => {
      if (el && typeof el.addEventListener === 'function') el.addEventListener(type, handler);
    };

    on(this.el.btnStart, 'click', () => this._startRun());
    on(this.el.btnHowto, 'click', () => this._openHowto());
    on(this.el.btnHowtoClose, 'click', () => this._closeHowto());
    on(this.el.btnHowtoCloseFoot, 'click', () => this._closeHowto());
    on(this.el.btnHowtoStart, 'click', () => this._startRun());
    on(this.el.howtoScreen, 'click', (e) => {
      if (e.target === this.el.howtoScreen) this._closeHowto();
    });

    on(this.el.btnResume, 'click', () => this._resume());
    on(this.el.btnRestart, 'click', () => this._startRun());
    on(this.el.btnPauseTitle, 'click', () => this._goToTitle());

    on(this.el.btnResultRetry, 'click', () => this._startRun());
    on(this.el.btnResultTitle, 'click', () => this._goToTitle());

    for (const btn of this._muteButtons) {
      on(btn, 'click', () => this._toggleMute());
    }
    for (const slider of this._volumeSliders) {
      on(slider, 'input', (e) => this._onVolumeInput(e));
      on(slider, 'change', (e) => this._onVolumeInput(e));
    }

    this._onKeyDown = (e) => this._handleKeyDown(e);
    window.addEventListener('keydown', this._onKeyDown, true);

    this._bindGameEvents();
  }

  _bindGameEvents() {
    const events = this.game && this.game.events;
    if (!events || typeof events.on !== 'function') return;

    const on = (type, fn) => {
      try {
        const off = events.on(type, fn);
        if (typeof off === 'function') this._unsubs.push(off);
      } catch {
        /* optional event bus */
      }
    };

    on('run_start', () => {
      this._clearedWave = 0;
      this._lastWaveStartIndex = -1;
      this._lastResultSig = '';
      this._lastUpgradeSig = '';
      this._lastSquadSig = '';
      this._subtitleKey = '';
      this._choosingUpgrade = false;
    });

    on('wave_clear', (payload) => {
      const p = isObj(payload) ? payload : {};
      const waveNo = Number(p.wave);
      const index = Number(p.index);
      if (Number.isFinite(waveNo) && waveNo > 0) this._clearedWave = Math.floor(waveNo);
      else if (Number.isFinite(index) && index >= 0) this._clearedWave = Math.floor(index) + 1;
      else {
        const wi = num(this.game.waveIndex, -1);
        if (wi >= 0) this._clearedWave = wi + 1;
      }
    });

    on('wave_start', (payload) => {
      const index = Number(isObj(payload) ? payload.index : NaN);
      if (Number.isFinite(index) && index >= 0) this._lastWaveStartIndex = Math.floor(index);
    });

    on('upgrade_offer', () => {
      // Next update() rebuilds the cards from game.upgradeChoices when the phase changes.
      this._lastUpgradeSig = '';
    });

    on('upgrade_chosen', (payload) => {
      const name = pickStr(isObj(payload) && isObj(payload.upgrade) ? payload.upgrade.name : '');
      if (name) {
        this._announce(tmpl(strAt('upgrade.chosen', '{name} 확보'), { name }));
      }
    });

    on('wall_break', (payload) => {
      this._flash(this.el.hudWall, 'is-hit-flash', 420);
      if (this._phase === 'playing') {
        const seg = Number(isObj(payload) ? payload.segment : NaN);
        const segText = Number.isFinite(seg) ? ` S-${pad2(seg + 1)}` : '';
        this._announce(`${strAt('hud.alerts.wallBreach', '방벽 파손')}${segText}`);
      }
    });

    on('wall_hit', (payload) => {
      if (isObj(payload) && payload.heavy) this._flash(this.el.hudWall, 'is-hit-flash', 170);
    });
  }

  _bindHowtoFocus() {
    // Focus trap while the menu how-to modal is open.
    this._onTrapKeyDown = (e) => {
      if (!this._howtoOpen || e.key !== 'Tab') return;
      const root = this.el.howtoScreen;
      if (!root) return;
      const items = this._focusable(root);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault();
          this._focusNow(last);
        }
      } else if (active === last || !root.contains(active)) {
        e.preventDefault();
        this._focusNow(first);
      }
    };
    window.addEventListener('keydown', this._onTrapKeyDown, true);
  }

  // =========================================================================
  // Public frame update
  // =========================================================================
  /**
   * Called every animation frame by main.js.
   * @param {object} game
   * @param {number} [nowMs]
   */
  update(game, nowMs) {
    if (this._destroyed) return;
    const g = isObj(game) ? game : (this.game || {});
    const now = Number.isFinite(nowMs) ? nowMs : (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const phase = this._readPhase(g);

    if (this._howtoOpen && phase !== 'menu') this._closeHowto({ restoreFocus: false });

    if (phase !== this._phase) {
      this._phase = phase;
      this._enterPhase(phase, g, false);
    }

    if (phase === 'playing' || phase === 'paused') {
      this._updateHud(g);
    }
    if (phase === 'paused') {
      this._updatePauseMeta(g);
    }
    if (phase === 'upgrade') {
      this._updateUpgrade(g);
    }
    if (phase === 'victory' || phase === 'defeat') {
      this._updateResult(g, phase);
    }

    // Reflect audio state changed outside UI (M key / storage defaults).
    const a = this._audio;
    if (now >= a.holdUntil && now - a.lastSync >= 140) {
      a.lastSync = now;
      this._syncAudio();
    }
  }

  /** Optional cleanup (QA hot-reload / teardown). */
  destroy() {
    this._destroyed = true;
    for (const id of this._timers) clearTimeout(id);
    this._timers.clear();
    for (const off of this._unsubs) {
      try { off(); } catch { /* ignore */ }
    }
    this._unsubs = [];
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown, true);
    if (this._onTrapKeyDown) window.removeEventListener('keydown', this._onTrapKeyDown, true);
  }

  // =========================================================================
  // Phase transitions / focus
  // =========================================================================
  _readPhase(g) {
    const p = g && typeof g.phase === 'string' ? g.phase : 'menu';
    return PHASES.has(p) ? p : 'menu';
  }

  _setScreenVisible(el, visible) {
    if (!el) return;
    el.hidden = !visible;
    el.setAttribute('aria-hidden', String(!visible));
    if (visible) el.removeAttribute('inert');
    else el.setAttribute('inert', '');
    el.classList.toggle('is-active', visible);
  }

  _enterPhase(phase, g, initial) {
    document.body.dataset.phase = phase;

    this._setScreenVisible(this.el.titleScreen, phase === 'menu');
    this._setScreenVisible(this.el.upgradeScreen, phase === 'upgrade');
    this._setScreenVisible(this.el.pauseScreen, phase === 'paused');
    this._setScreenVisible(this.el.resultScreen, phase === 'victory' || phase === 'defeat');

    const hud = this.el.hudLayer;
    const hudVisible = phase === 'playing' || phase === 'paused';
    if (hud) {
      hud.classList.toggle('is-hidden', !hudVisible);
      hud.classList.toggle('is-dimmed', phase === 'paused');
      hud.setAttribute('aria-hidden', String(phase !== 'playing'));
      if (phase === 'playing') hud.removeAttribute('inert');
      else hud.setAttribute('inert', '');
      if (!hudVisible || phase === 'playing') {
        hud.classList.remove('hud--low-hp', 'hud--wall-critical');
      }
    }

    if (phase === 'playing') {
      this._choosingUpgrade = false;
      if (!initial) this._blurHiddenFocus();
      return;
    }

    if (phase === 'menu') {
      this._lastUpgradeSig = '';
      this._lastResultSig = '';
      this._clearedWave = 0;
      this._lastWaveStartIndex = -1;
      this._hideDynamicHud();
      if (!initial) this._focusNow(this.el.btnStart);
      return;
    }

    if (phase === 'upgrade') {
      this._lastUpgradeSig = '';
      this._choosingUpgrade = false;
      this._updateUpgrade(g);
      if (!initial) {
        const first = this._upgradeButtons.find((b) => !b.disabled) || null;
        this._focusNow(first);
        const prompt = pickStr(this.el.upgradePrompt && this.el.upgradePrompt.textContent);
        const sub = pickStr(this.el.upgradeSubtitle && this.el.upgradeSubtitle.textContent);
        this._announce([prompt, sub].filter(Boolean).join(' '));
      }
      return;
    }

    if (phase === 'paused') {
      this._updatePauseMeta(g);
      if (!initial) {
        this._focusNow(this.el.btnResume);
        this._announce(pickStr(this.el.pauseTitle && this.el.pauseTitle.textContent, strAt('pause.title', '일시 정지')));
      }
      return;
    }

    // victory | defeat
    this._lastResultSig = '';
    this._updateResult(g, phase);
    if (!initial) {
      this._focusNow(this.el.btnResultRetry);
      const title = pickStr(this.el.resultTitle && this.el.resultTitle.textContent);
      const reason = pickStr(this.el.resultReason && this.el.resultReason.textContent);
      this._announce([title, reason].filter(Boolean).join('. '));
    }
  }

  _hideDynamicHud() {
    if (this.el.hudPrompt) this.el.hudPrompt.hidden = true;
    if (this.el.hudSubtitle) {
      this.el.hudSubtitle.hidden = true;
      this.el.hudSubtitle.style.opacity = '0';
    }
    this._subtitleKey = '';
  }

  _focusNow(el) {
    if (!el || typeof el.focus !== 'function') return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      try { el.focus(); } catch { /* ignore */ }
    }
  }

  _blurHiddenFocus() {
    const ae = document.activeElement;
    if (!ae || ae === document.body || typeof ae.blur !== 'function') return;
    let hidden = false;
    try {
      hidden = !!(ae.closest && ae.closest('[hidden], [inert], [aria-hidden="true"]'));
    } catch {
      hidden = false;
    }
    if (hidden) {
      try { ae.blur(); } catch { /* ignore */ }
    }
  }

  _focusable(root) {
    if (!root) return [];
    const nodes = root.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    return Array.from(nodes).filter((el) => {
      if (el.hidden) return false;
      if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      return true;
    });
  }

  _announce(text) {
    const region = this.el.liveRegion;
    const msg = typeof text === 'string' ? text.trim() : '';
    if (!region || !msg) return;
    const seq = ++this._announceSeq;
    region.textContent = '';
    this._later(() => {
      if (seq === this._announceSeq) region.textContent = msg;
    }, 40);
  }

  _later(fn, ms) {
    const id = setTimeout(() => {
      this._timers.delete(id);
      if (!this._destroyed) {
        try { fn(); } catch { /* ignore */ }
      }
    }, ms);
    this._timers.add(id);
    return id;
  }

  _flash(el, className, duration) {
    if (!el) return;
    el.classList.add(className);
    const token = ++this._flashSeq;
    if (el._wzFlashToken === undefined) el._wzFlashToken = 0;
    el._wzFlashToken = token;
    this._later(() => {
      if (el._wzFlashToken === token) el.classList.remove(className);
    }, duration);
  }

  // =========================================================================
  // Static / config copy
  // =========================================================================
  _applyStaticCopy() {
    const title = CFG_TITLE;
    const code = pickStr(title.code, 'WZ-3');
    const ko = pickStr(title.ko, '잔열');
    const en = pickStr(title.en, 'RESIDUAL HEAT');

    const introArr = arr(title.intro).filter((line) => typeof line === 'string' && line.trim());
    const loreArr = introArr.length ? introArr : arr(title.lore).filter((line) => typeof line === 'string' && line.trim());
    let loreText = loreArr.length ? loreArr.join('\n') : '';
    if (!loreText && typeof title.intro === 'string' && title.intro.trim()) loreText = title.intro.trim();
    if (!loreText) loreText = 'WZ-3. 마지막 방벽이 서 있는 곳.\n북쪽에서 온 것들은 열을 좇는다. 식어 가는 것도, 아직 타오르는 것도.\n남은 건 다섯 구획의 벽과, 네 명의 열뿐이다.';

    const tagline = pickStr(title.tagline, strAt('title.tagline'), '벽 너머는, 그들 것이다.');
    const sub = pickStr(title.sub, strAt('title.sub'), '아직, 열은 남아 있다.');
    const startLabel = pickStr(title.start, strAt('title.start'), '방어 시작');
    const howtoLabel = pickStr(title.howto, strAt('title.howto'), '조작법');

    this._text(this.el.titleLogoKo, ko);
    this._text(this.el.titleLogoEn, en);
    for (const el of this.el.titleCodes || []) this._text(el, code);
    this._text(this.el.titleTagline, tagline);
    this._text(this.el.titleSub, sub);
    this._text(this.el.titleLore, loreText);
    this._text(this.el.btnStartLabel, startLabel);
    this._text(this.el.btnHowtoLabel, howtoLabel);
    this._text(this.el.howtoTitle, pickStr(strAt('howto.title'), howtoLabel, '조작법'));
    this._text(this.el.titleFooterText, pickStr(strAt('title.footer'), 'WZ-3 // THERMAL OPTIC // NORTH SECTOR'));

    if (this.el.btnStart) this.el.btnStart.title = pickStr(strAt('title.startHint'), '클릭 한 번으로 방어 개시');
    if (this.el.btnHowto) this.el.btnHowto.title = `${howtoLabel} 보기`;

    const totalWaves = Math.max(1, CFG_WAVES.length || 7);
    const survivors = Math.max(1, (CFG_SQUAD.length || 3) + 1);
    this._text(this.el.titleTelemetry, `${totalWaves} WAVES // ${survivors} SURVIVORS // 1 WALL // STATIC BUILD`);
    document.title = `${code} : ${ko} — ${en}`;

    // How-to copy
    const howto = isObj(CFG_STRINGS.howto) ? CFG_STRINGS.howto : {};
    this._text(this.el.howtoSubtitle, pickStr(howto.subtitle, '벽을 등지고, 네 명이 버틴다.'));
    this._text(this.el.howtoGoalTitle, pickStr(howto.objective, '7번의 파동을 버티고 철수하라.'));
    this._text(this.el.howtoGoalDetail, pickStr(howto.objectiveDetail, '감염체는 벽을 타고 넘거나 벽을 부순다. 플레이어가 쓰러지거나 분대 세 명이 모두 죽으면 방어선은 끝이다.'));
    this._text(this.el.howtoExtraTip, pickStr(howto.tip, '벽이 뚫려도 끝은 아니다. 구획 하나는 되돌릴 수 있다.'));

    const closeLabel = pickStr(howto.close, strAt('common.close'), '닫기');
    this._text(this.el.btnHowtoStartLabel, pickStr(howto.start, startLabel, '방어 시작'));
    const footCloseSpan = this.el.btnHowtoCloseFoot && this.el.btnHowtoCloseFoot.querySelector('span');
    this._text(footCloseSpan, closeLabel);
    if (this.el.btnHowtoClose) this.el.btnHowtoClose.setAttribute('aria-label', `${pickStr(howto.title, howtoLabel, '조작법')} ${closeLabel}`);

    // Three required short field tips: titles stay fixed; copy borrows matching howto steps when provided.
    const steps = arr(howto.steps);
    const tipSourceIdx = [0, 2, 3];
    for (let i = 0; i < this.el.howtoTipBodies.length && i < tipSourceIdx.length; i++) {
      const step = steps[tipSourceIdx[i]];
      const text = isObj(step) ? pickStr(step.text) : '';
      if (text) this._text(this.el.howtoTipBodies[i], text);
    }

    // Controls table + pause reminder share config controls when present.
    const controls = arr(howto.controls).filter((c) => isObj(c) && (pickStr(c.keys) || pickStr(c.action)));
    if (controls.length) {
      this._renderControlsTable(controls);
      this._renderPauseControls(controls);
    }

    // Pause copy
    this._text(this.el.pauseCode, pickStr(strAt('pause.code'), 'PAUSED // THERMAL OPTIC HELD'));
    this._text(this.el.pauseTitle, pickStr(strAt('pause.title'), '일시 정지'));
    this._text(this.el.pauseSubtitle, pickStr(strAt('pause.subtitle'), '숨을 고르는 동안에도, 저들은 오고 있다.'));
    this._text(this.el.pauseHint, pickStr(strAt('pause.hint'), 'Esc / P — 계속하기'));
    this._text(this.el.btnResumeLabel, pickStr(strAt('pause.resume'), '계속하기'));
    this._text(this.el.btnRestartLabel, pickStr(strAt('pause.restart'), '다시 시작'));
    this._text(this.el.btnPauseTitleLabel, pickStr(strAt('pause.toTitle'), '타이틀로'));
    const pauseControlsName = pickStr(strAt('pause.controls'), '조작법');
    this._text(this.el.pauseControlsLabel, `${pauseControlsName} // CONTROLS`);
    this._text(this.el.pauseTip, pickStr(howto.tip, '벽이 뚫려도 끝은 아니다. 구획 하나는 되돌릴 수 있다.'));

    // Result buttons (labels also re-applied in _renderResult defensively)
    this._text(this.el.btnResultRetryLabel, pickStr(strAt('result.retry'), '다시 방어'));
    this._text(this.el.btnResultTitleLabel, pickStr(strAt('result.toTitle'), '타이틀로'));
    this._text(this.el.resultRankLabel, pickStr(strAt('result.rankLabel'), 'RANK'));

    // HUD static-copy hooks
    this._text(this.el.hudVitalsLabel, pickStr(strAt('hud.vitals'), '체력'));
    if (this.el.hudTime) this.el.hudTime.setAttribute('aria-label', `${pickStr(strAt('hud.time'), '경과')} 시간`);
    this._text(this.el.hudWallLabel, pickStr(strAt('hud.wall'), '방벽'));
    this._text(this.el.hudDroneLine, pickStr(strAt('hud.drone.line'), 'WZ-3 // THERMAL OPTIC // LIVE'));
    this._text(this.el.hudDroneAlt, pickStr(strAt('hud.drone.alt'), 'ALT 412M'));
    this._text(this.el.hudDroneLink, pickStr(strAt('hud.drone.link'), 'LINK 96%'));
    this._text(this.el.hudDroneFeed, pickStr(strAt('hud.drone.feed'), 'FLIR-3 // 60Hz'));

    // Upgrade labels (cards themselves are rebuilt per offer)
    this._text(this.el.upgradePrompt, pickStr(strAt('upgrade.prompt'), '하나를 선택하세요'));
    this._text(this.el.upgradeSubtitle, pickStr(strAt('upgrade.subtitle'), '한 가지를 챙긴다. 나머지는 버린다.'));
  }

  _renderControlsTable(controls) {
    const body = this.el.howtoControlsBody;
    if (!body) return;
    const frag = document.createDocumentFragment();
    for (const c of controls) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      const kbd = document.createElement('kbd');
      kbd.textContent = pickStr(c.keys, '—');
      th.append(kbd);
      const td = document.createElement('td');
      td.textContent = pickStr(c.action, '—');
      tr.append(th, td);
      frag.append(tr);
    }
    body.replaceChildren(frag);
  }

  _renderPauseControls(controls) {
    const list = this.el.pauseControlsList;
    if (!list) return;
    const frag = document.createDocumentFragment();
    for (const c of controls) {
      const li = document.createElement('li');
      const kbd = document.createElement('kbd');
      kbd.textContent = pickStr(c.keys, '—');
      const label = document.createElement('span');
      label.textContent = pickStr(c.action, '—');
      li.append(kbd, label);
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  // =========================================================================
  // Modal: how-to
  // =========================================================================
  _openHowto() {
    if (this._howtoOpen || this._readPhase(this.game) !== 'menu') return;
    const root = this.el.howtoScreen;
    const title = this.el.titleScreen;
    if (!root) return;

    this._ensureAudio();
    this._uiClick();

    this._howtoOpen = true;
    this._howtoReturnFocus = (document.activeElement && typeof document.activeElement.focus === 'function')
      ? document.activeElement
      : this.el.btnHowto;

    root.hidden = false;
    root.removeAttribute('inert');
    root.setAttribute('aria-hidden', 'false');
    if (title) {
      title.setAttribute('inert', '');
      title.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.add('howto-open');

    const items = this._focusable(root);
    this._focusNow(this.el.btnHowtoClose || items[0] || null);
  }

  _closeHowto({ restoreFocus = true } = {}) {
    if (!this._howtoOpen) return;
    this._howtoOpen = false;

    const root = this.el.howtoScreen;
    if (root) {
      root.hidden = true;
      root.setAttribute('inert', '');
      root.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('howto-open');

    const stillMenu = this._readPhase(this.game) === 'menu';
    if (stillMenu && this.el.titleScreen) {
      this.el.titleScreen.removeAttribute('inert');
      this.el.titleScreen.removeAttribute('aria-hidden');
    }

    const back = this._howtoReturnFocus;
    this._howtoReturnFocus = null;
    if (restoreFocus && stillMenu) {
      const target = (back && document.contains(back) && typeof back.focus === 'function') ? back : this.el.btnHowto;
      this._focusNow(target);
    }
  }

  // =========================================================================
  // Global keyboard (how-to Esc/trap + upgrade 1/2/3)
  // =========================================================================
  _handleKeyDown(e) {
    if (!e || e.isComposing) return;

    if (this._howtoOpen) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        this._closeHowto();
      }
      // Tab is trapped by _onTrapKeyDown; every other key belongs to the modal (menu phase).
      return;
    }

    const g = this.game || {};
    if (g.phase !== 'upgrade') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const target = e.target;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(String(target.tagName || '')))) return;

    let idx = -1;
    if (e.key === '1' || e.code === 'Digit1' || e.code === 'Numpad1') idx = 0;
    else if (e.key === '2' || e.code === 'Digit2' || e.code === 'Numpad2') idx = 1;
    else if (e.key === '3' || e.code === 'Digit3' || e.code === 'Numpad3') idx = 2;
    if (idx < 0) return;

    const choices = Array.isArray(g.upgradeChoices) ? g.upgradeChoices : [];
    const choice = choices[idx];
    if (!isObj(choice) || choice.id === undefined || choice.id === null) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    if (e.repeat) return;

    const btn = this._upgradeButtons[idx];
    if (btn && btn.disabled) return;
    this._chooseUpgrade(String(choice.id));
  }

  // =========================================================================
  // Actions
  // =========================================================================
  _ensureAudio() {
    const a = this.audio;
    if (!a || typeof a.init !== 'function') return;
    try {
      const p = a.init();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* audio must never block UI */
    }
  }

  _uiClick() {
    const a = this.audio;
    if (a && typeof a.uiClick === 'function') {
      try { a.uiClick(); } catch { /* optional */ }
    }
  }

  _startRun() {
    if (this._howtoOpen) this._closeHowto({ restoreFocus: false });
    this._ensureAudio();
    this._uiClick();
    const g = this.game;
    if (g && typeof g.startRun === 'function') g.startRun();
  }

  _resume() {
    const g = this.game;
    if (!g || g.phase !== 'paused' || typeof g.resume !== 'function') return;
    this._ensureAudio();
    this._uiClick();
    g.resume();
  }

  _goToTitle() {
    this._ensureAudio();
    this._uiClick();
    const g = this.game;
    if (g && typeof g.resetToMenu === 'function') g.resetToMenu();
  }

  _chooseUpgrade(id) {
    const g = this.game;
    if (!g || g.phase !== 'upgrade' || typeof g.chooseUpgrade !== 'function') return;
    if (this._choosingUpgrade) return;
    this._choosingUpgrade = true;

    this._ensureAudio();
    this._uiClick();
    try {
      g.chooseUpgrade(id);
    } finally {
      Promise.resolve().then(() => {
        if (this._destroyed) return;
        if (this.game.phase !== 'upgrade') this._choosingUpgrade = false;
        else this._later(() => { this._choosingUpgrade = false; }, 240);
      });
    }
  }

  // =========================================================================
  // Audio controls
  // =========================================================================
  _toggleMute() {
    const a = this.audio;
    const next = !this._audio.muted;
    this._audio.muted = next;
    this._audio.holdUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 220;

    this._ensureAudio();
    this._uiClick();
    try {
      if (a && typeof a.setMuted === 'function') {
        const p = a.setMuted(next);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {
      /* keep local mirror if audio is unavailable */
    }
    this._renderAudioState();
  }

  _onVolumeInput(e) {
    const target = e && e.target ? e.target : null;
    if (!target) return;
    const pct = clamp(Math.round(num(target.value, 0)), 0, 100);
    const v = pct / 100;
    this._audio.volume = v;
    this._audio.holdUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 180;

    this._ensureAudio();
    try {
      if (this.audio && typeof this.audio.setVolume === 'function') {
        const p = this.audio.setVolume(v);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {
      /* ignore */
    }
    this._renderAudioState();
  }

  _syncAudio() {
    const a = this.audio;
    let muted = this._audio.muted;
    let volume = this._audio.volume;

    if (a) {
      try {
        if (typeof a.isMuted === 'function') {
          const m = a.isMuted();
          if (typeof m === 'boolean') muted = m;
        } else if (typeof a.muted === 'boolean') {
          muted = a.muted;
        }
      } catch { /* ignore */ }
      try {
        if (typeof a.getVolume === 'function') {
          const v = Number(a.getVolume());
          if (Number.isFinite(v)) volume = clamp01(v);
        } else if (typeof a.volume === 'number' && Number.isFinite(a.volume)) {
          volume = clamp01(a.volume);
        }
      } catch { /* ignore */ }
    }

    this._audio.muted = muted;
    this._audio.volume = volume;
    this._renderAudioState();
  }

  _renderAudioState() {
    const muted = !!this._audio.muted;
    const pct = clamp(Math.round(this._audio.volume * 100), 0, 100);
    const muteLabel = pickStr(strAt('common.mute'), '음소거');
    const unmuteLabel = pickStr(strAt('common.unmute'), '소리 켜기');
    const action = muted ? unmuteLabel : muteLabel;
    const title = `${action} (M)`;

    for (const btn of this._muteButtons) {
      if (!btn) continue;
      btn.classList.toggle('is-muted', muted);
      btn.setAttribute('aria-pressed', String(muted));
      if (btn.getAttribute('aria-label') !== title) btn.setAttribute('aria-label', title);
      if (btn.title !== title) btn.title = title;
    }

    for (const slider of this._volumeSliders) {
      if (!slider) continue;
      if (slider.value !== String(pct)) slider.value = String(pct);
      slider.style.setProperty('--val', `${pct}%`);
      slider.setAttribute('aria-valuetext', `${pct}%`);
    }

    for (const el of this._volumeValues) {
      this._text(el, `${pct}%`);
    }
  }

  // =========================================================================
  // HUD
  // =========================================================================
  _updateHud(g) {
    const player = isObj(g.player) ? g.player : {};
    this._updateWaveHud(g);
    this._updateWallHud(g);
    this._updateVitalsHud(player);
    this._updateWeaponHud(player);
    this._updateAbilitiesHud(player);
    this._updatePromptHud(player);
    this._updateSubtitleHud(g);
    this._updateSquadHud(g, player);
  }

  _updateWaveHud(g) {
    const total = Math.max(1, CFG_WAVES.length || 7);
    const wiRaw = num(g.waveIndex, 0);
    const wi = Math.max(0, Math.floor(wiRaw));
    const displayNo = wi + 1;
    const waveCfg = (isObj(g.wave) ? g.wave : null) || CFG_WAVES[clamp(wi, 0, CFG_WAVES.length - 1)] || null;

    const waveFormat = strAt('hud.waveFormat', 'WAVE {n} / {total}');
    this._text(this.el.hudWaveText, tmpl(waveFormat, { n: pad2(displayNo), total: pad2(total) }));
    this._text(this.el.hudTime, formatClock(num(g.time, 0)));
    this._text(this.el.hudWaveName, pickStr(isObj(waveCfg) && waveCfg.name, '—'));
    this._text(this.el.hudWaveCode, pickStr(isObj(waveCfg) && waveCfg.code, 'STANDBY').toUpperCase());

    const remaining = Math.max(0, Math.ceil(num(g.enemiesRemaining, 0)));
    const kills = Math.max(0, Math.floor(num(g.kills, 0)));
    const score = Math.max(0, Math.round(num(g.score, 0)));
    this._text(this.el.hudEnemies, remaining < 100 ? pad2(remaining) : formatInt(remaining));
    this._text(this.el.hudKills, kills < 100 ? pad2(kills) : formatInt(kills));
    this._text(this.el.hudScore, formatInt(score));
  }

  _updateWallHud(g) {
    const wall = Array.isArray(g.wall) ? g.wall : [];
    let integrity = (g.wallIntegrity !== null && g.wallIntegrity !== undefined) ? Number(g.wallIntegrity) : NaN;
    if (Number.isFinite(integrity) && integrity > 1) integrity /= 100;
    if (!Number.isFinite(integrity)) {
      let sum = 0;
      let count = 0;
      for (const seg of wall) {
        if (!isObj(seg)) continue;
        const maxHp = num(seg.maxHp, 0);
        if (maxHp > 0) {
          sum += clamp01(num(seg.hp, maxHp) / maxHp);
          count++;
        }
      }
      integrity = count ? sum / count : 1;
    }
    integrity = clamp01(integrity);
    const pct = Math.round(integrity * 100);
    this._text(this.el.hudWallPct, String(pct));

    const breachedSegs = [];
    for (let i = 0; i < this.el.wallSegs.length; i++) {
      const segEl = this.el.wallSegs[i];
      if (!segEl) continue;
      const seg = isObj(wall[i]) ? wall[i] : null;
      let segPct = integrity;
      let breached = false;
      if (seg) {
        const maxHp = num(seg.maxHp, 0);
        const hp = num(seg.hp, NaN);
        if (maxHp > 0 && Number.isFinite(hp)) segPct = clamp01(hp / maxHp);
        else if (Number.isFinite(hp)) segPct = clamp01(hp > 1 ? hp / 100 : hp);
        breached = !!seg.breached || (maxHp > 0 && Number.isFinite(hp) && hp <= 0);
      }
      const level = breached ? 'breach' : (segPct < 0.25 ? 'danger' : (segPct < 0.6 ? 'warn' : 'ok'));
      this._attr(segEl, 'data-level', level);
      this._scale(segEl.firstElementChild, level === 'breach' ? 0 : segPct);
      if (breached) breachedSegs.push(i + 1);
    }

    const wallLevel = (breachedSegs.length > 0 || pct < 25) ? 'danger' : (pct < 60 ? 'warn' : 'ok');
    this._attr(this.el.hudWall, 'data-level', wallLevel);
    this._class(this.el.hudLayer, 'hud--wall-critical', breachedSegs.length > 0 || pct < 30);

    let alertText = '';
    if (breachedSegs.length > 0) {
      const label = pickStr(strAt('hud.wallBreached'), '파손');
      alertText = `${label} · ${breachedSegs.map((n) => `S-${pad2(n)}`).join(' · ')}`;
    } else if (pct < 30) {
      alertText = pickStr(strAt('hud.wallCritical'), '위험');
    }

    const alertEl = this.el.hudWallAlert;
    if (alertEl) {
      if (alertText) {
        this._text(alertEl, alertText);
        if (alertEl.hidden) alertEl.hidden = false;
      } else {
        if (!alertEl.hidden) alertEl.hidden = true;
        this._text(alertEl, '');
      }
    }

    let state;
    if (breachedSegs.length > 0) state = `BREACH // 구획 ${breachedSegs.map((n) => pad2(n)).join('·')} 붕괴`;
    else if (pct >= 99) state = 'SEALED // 봉쇄 유지';
    else if (pct < 30) state = 'CRITICAL // 즉시 수리';
    else if (pct < 60) state = 'STRAINED // 수리 필요';
    else state = 'HOLDING // 방어 중';
    this._text(this.el.hudWallState, state);
  }

  _updateVitalsHud(player) {
    const maxHp = Math.max(1, num(player.maxHp, 100));
    const rawHp = num(player.hp, maxHp);
    const hp = clamp(rawHp, 0, maxHp);
    const pct = hp / maxHp;
    const alive = player.alive !== false;
    const low = pct < 0.3 && alive;
    const warn = !low && pct < 0.6 && alive;

    this._text(this.el.hudHpNum, String(Math.ceil(hp)));
    this._text(this.el.hudHpMax, String(Math.round(maxHp)));
    this._scale(this.el.hudHpFill, pct);
    this._class(this.el.hudVitals, 'is-low', low);
    this._class(this.el.hudVitals, 'is-warn', warn);
    this._class(this.el.hudLayer, 'hud--low-hp', low);

    let state;
    if (!alive || pct <= 0) state = '신호 소실 // LOST';
    else if (pct < 0.3) state = '위험 // CRITICAL';
    else if (pct < 0.6) state = '주의 // STRAINED';
    else state = '안정 // STABLE';
    this._text(this.el.hudHpState, state);
  }

  _updateWeaponHud(player) {
    const weapons = Array.isArray(player.weapons) ? player.weapons : [];
    const wIndexRaw = num(player.weaponIndex, 0);
    const wIndex = clamp(Math.floor(wIndexRaw), 0, Math.max(0, weapons.length - 1));
    const w = isObj(weapons[wIndex]) ? weapons[wIndex] : null;
    const fallbackKey = wIndex === 1 ? 'shotgun' : 'carbine';
    const fb = isObj(CFG_WEAPONS[fallbackKey]) ? CFG_WEAPONS[fallbackKey] : FALLBACK_WEAPONS[fallbackKey];

    const wName = pickStr(w && w.name, fb && fb.name, '무기');
    const wClass = pickStr(w && w.class, fb && fb.class, 'WEAPON');
    const slotNo = w && w.slot !== null && w.slot !== undefined && Number.isFinite(Number(w.slot)) ? Number(w.slot) : num(fb && fb.slot, wIndex + 1);
    const magCap = Math.max(1, Math.round(num(w && w.mag, num(fb && fb.mag, 30))));
    const ammoRaw = w && w.ammo !== null && w.ammo !== undefined ? Number(w.ammo) : NaN;
    const ammo = clamp(Math.round(Number.isFinite(ammoRaw) ? ammoRaw : magCap), 0, magCap);

    this._text(this.el.hudWeaponSlot, pad2(slotNo));
    const viewW = (typeof window !== 'undefined' && Number.isFinite(window.innerWidth)) ? window.innerWidth : 0;
    this._text(this.el.hudWeaponClass, formatWeaponClassLabel(wClass, viewW));
    this._text(this.el.hudWeaponName, wName);
    this._text(this.el.hudAmmo, String(ammo));
    this._text(this.el.hudMag, String(magCap));

    const reloading = player.reloading === true;
    const reloadDurRaw = num(player.reloadDuration, 0);
    const reloadDur = reloadDurRaw > 0 ? reloadDurRaw : Math.max(0.1, num(w && w.reload, num(fb && fb.reload, 1.5)));
    let reloadP = 1;
    if (reloading) {
      const timer = num(player.reloadTimer, reloadDur);
      reloadP = clamp01(1 - timer / reloadDur);
      if (reloadP > 0.995) reloadP = 0.995;
    }
    this._scale(this.el.hudReloadFill, reloadP);

    const lowAmmo = ammo <= Math.max(1, Math.floor(magCap * 0.25));
    const empty = ammo <= 0;
    this._class(this.el.hudWeapon, 'is-reloading', reloading);
    this._class(this.el.hudWeapon, 'is-low-ammo', lowAmmo && !reloading);
    this._class(this.el.hudWeapon, 'is-empty', empty && !reloading);

    let reloadLabel;
    if (reloading) reloadLabel = tmpl(strAt('hud.reloadFormat', '재장전 {pct}%'), { pct: Math.round(reloadP * 100) });
    else if (empty) reloadLabel = `${strAt('hud.reload', '재장전')} 필요 // EMPTY`;
    else reloadLabel = 'READY // 준비 완료';
    this._text(this.el.hudReloadLabel, reloadLabel);

    // Weapon slots [1] / [2]
    for (let i = 0; i < this.el.weaponSlots.length; i++) {
      const slotEl = this.el.weaponSlots[i];
      if (!slotEl) continue;
      const key = i === 1 ? 'shotgun' : 'carbine';
      const sfb = isObj(CFG_WEAPONS[key]) ? CFG_WEAPONS[key] : FALLBACK_WEAPONS[key];
      const sw = isObj(weapons[i]) ? weapons[i] : null;
      const shortName = pickStr(sw && sw.short, sw && sw.name, sfb && sfb.short, sfb && sfb.name, `SLOT ${i + 1}`);
      this._text(slotEl.querySelector('.ws-name'), shortName);
      this._class(slotEl, 'is-active', i === wIndex);
    }
  }

  _updateAbilitiesHud(player) {
    const coolingTpl = strAt('hud.cooldown.cooling', '{s}초');
    const readyTpl = strAt('hud.cooldown.ready', 'READY');
    const emptyTpl = strAt('hud.cooldown.empty', '없음');
    const chargeTpl = strAt('hud.cooldown.charges', '×{n}');

    const lureCharges = Math.max(0, Math.floor(num(player.lureCharges, 1)));
    const strikeHasCharges = player.strikeCharges !== undefined && player.strikeCharges !== null && Number.isFinite(Number(player.strikeCharges));
    const rows = [
      {
        key: 'lure',
        cooldown: Math.max(0, num(player.lureCooldown, 0)),
        max: Math.max(0.05, num(player.lureCooldownMax, 14)),
        charge: lureCharges,
      },
      {
        key: 'strike',
        cooldown: Math.max(0, num(player.strikeCooldown, 0)),
        max: Math.max(0.05, num(player.strikeCooldownMax, 34)),
        charge: strikeHasCharges ? Math.max(0, Math.floor(num(player.strikeCharges, 1))) : null,
      },
      {
        key: 'shove',
        cooldown: Math.max(0, num(player.shoveCooldown, 0)),
        max: Math.max(0.05, num(player.shoveCooldownMax, 1.15)),
        charge: null,
      },
    ];

    for (const row of rows) {
      const el = this.el.abilityRows[row.key];
      if (!el) continue;
      const outOfCharges = row.charge !== null && row.charge <= 0;
      const ready = row.cooldown <= 0.001 && !outOfCharges;
      const empty = outOfCharges && row.cooldown <= 0.001;
      const ratio = ready ? 1 : clamp01(1 - row.cooldown / row.max);

      this._class(el, 'is-ready', ready);
      this._class(el, 'is-cooling', !ready);
      this._class(el, 'is-empty', empty);
      this._scale(el.querySelector('[data-ab-fill]'), ratio);

      let stateText;
      if (row.cooldown > 0.001) {
        const s = row.cooldown >= 10 ? Math.ceil(row.cooldown).toFixed(0) : row.cooldown.toFixed(1);
        stateText = tmpl(coolingTpl, { s });
      } else if (outOfCharges) {
        stateText = emptyTpl;
      } else {
        stateText = readyTpl;
      }
      this._text(el.querySelector('[data-ab-state]'), stateText);

      const chargeEl = el.querySelector('[data-ab-charge]');
      if (chargeEl) {
        const chargeText = row.charge === null ? '' : tmpl(chargeTpl, { n: row.charge });
        this._text(chargeEl, chargeText);
      }
    }
  }

  _updatePromptHud(player) {
    const prompt = this.el.hudPrompt;
    if (!prompt) return;
    const interact = isObj(player.interact) ? player.interact : null;
    if (!interact) {
      if (!prompt.hidden) prompt.hidden = true;
      return;
    }

    const type = interact.type === 'revive' ? 'revive' : 'repair';
    if (prompt.hidden) prompt.hidden = false;
    if (prompt.dataset.type !== type) prompt.dataset.type = type;

    let text;
    if (type === 'revive') {
      const target = isObj(interact.target) ? interact.target : null;
      const targetId = target && target.id !== undefined ? String(target.id) : '';
      let name = pickStr(target && target.name);
      if (!name && targetId) {
        const squad = Array.isArray(this.game.squad) ? this.game.squad : [];
        const match = squad.find((m) => isObj(m) && String(m.id) === targetId);
        name = pickStr(match && match.name);
      }
      text = tmpl(strAt('hud.prompt.revive', '[E] {name} 일으키기'), { name: name || '동료' });
    } else {
      text = strAt('hud.prompt.repair', '[E] 방벽 수리');
    }
    // Keycap already renders [E]; strip a leading "[E] " from the template.
    text = text.replace(/^\[E\]\s*/i, '');

    let progress = num(interact.progress, 0);
    if (progress > 1.0001) progress /= 100;
    progress = clamp01(progress);

    this._text(this.el.hudPromptText, text);
    this._text(this.el.hudPromptPct, `${Math.round(progress * 100)}%`);
    this._scale(this.el.hudPromptFill, progress);
    this._text(this.el.hudPromptSub, pickStr(strAt('hud.prompt.hold'), '길게 누르기'));
  }

  _updateSubtitleHud(g) {
    const box = this.el.hudSubtitle;
    if (!box) return;
    const sub = isObj(g.subtitle) ? g.subtitle : null;
    const text = sub && sub.text !== undefined && sub.text !== null ? String(sub.text).trim() : '';

    if (!sub || !text) {
      if (!box.hidden) box.hidden = true;
      this._subtitleKey = '';
      return;
    }

    const tone = sub.tone === 'alert' ? 'alert' : (sub.tone === 'system' ? 'system' : 'radio');
    const fallbackSpeaker = tone === 'alert' ? '경보' : (tone === 'system' ? '시스템' : '무전');
    const speaker = pickStr(sub.speaker, fallbackSpeaker);
    const key = `${tone}\u001f${speaker}\u001f${text}`;
    const gameTime = num(g.time, 0);

    if (key !== this._subtitleKey) {
      this._subtitleKey = key;
      this._subtitleSince = gameTime;
      if (box.dataset.tone !== tone) box.dataset.tone = tone;
      this._text(this.el.hudSubtitleSpeaker, speaker);
      this._text(this.el.hudSubtitleText, text);
    }

    const untilRaw = (sub.until !== null && sub.until !== undefined) ? Number(sub.until) : NaN;
    const hasUntil = Number.isFinite(untilRaw);
    const remaining = hasUntil ? untilRaw - gameTime : Infinity;
    if (remaining <= 0) {
      if (!box.hidden) box.hidden = true;
      box.style.opacity = '0';
      return;
    }

    if (box.hidden) box.hidden = false;
    const fadeOut = hasUntil ? clamp01(remaining / 0.55) : 1;
    const since = Math.max(0, gameTime - this._subtitleSince);
    const fadeIn = clamp01(0.25 + since / 0.2);
    const opacity = clamp01(fadeOut * fadeIn).toFixed(2);
    if (box.style.opacity !== opacity) box.style.opacity = opacity;
  }

  _updateSquadHud(g, player) {
    const squad = (Array.isArray(g.squad) && g.squad.length) ? g.squad : FALLBACK_SQUAD;
    this._ensureSquadCards(squad);

    const px = num(player.x, NaN);
    const py = num(player.y, NaN);
    const interact = isObj(player.interact) ? player.interact : null;
    const reviveTarget = interact && interact.type === 'revive' ? interact.target : null;
    const targetId = reviveTarget
      ? String(isObj(reviveTarget) ? (reviveTarget.id !== undefined ? reviveTarget.id : '') : reviveTarget)
      : '';

    const activeLabel = strAt('hud.squadStates.active', '활성');
    const downedLabel = strAt('hud.squadStates.downed', '다운');
    const deadLabel = strAt('hud.squadStates.dead', '사망');
    const revivingLabel = strAt('hud.squadStates.reviving', '복귀 중');
    const downedTimerTpl = strAt('hud.prompt.downedTimer', '{s}초 후 사망');

    let activeCount = 0;
    let downedCount = 0;
    let deadCount = 0;

    for (let i = 0; i < squad.length; i++) {
      const m = isObj(squad[i]) ? squad[i] : {};
      const ref = this._squadCards[i];
      if (!ref) continue;

      const state = m.state === 'dead' ? 'dead' : (m.state === 'downed' ? 'downed' : 'active');
      if (state === 'active') activeCount++;
      else if (state === 'downed') downedCount++;
      else deadCount++;

      const id = String(m.id !== undefined ? m.id : ref.id);
      const maxHp = Math.max(1, num(m.maxHp, 100));
      const hp = state === 'active' ? clamp(num(m.hp, maxHp), 0, maxHp) : 0;
      const pct = state === 'active' ? hp / maxHp : 0;
      const callsign = pickStr(m.callsign, `K-0${i + 1}`);
      const name = pickStr(m.name, `대원 ${i + 1}`);
      const role = pickStr(m.role, '대원');
      const timer = Math.max(0, num(m.downedTimer, 0));

      let dist = NaN;
      if (Number.isFinite(px) && Number.isFinite(py)) {
        const dx = num(m.x, NaN) - px;
        const dy = num(m.y, NaN) - py;
        if (Number.isFinite(dx) && Number.isFinite(dy)) dist = Math.hypot(dx, dy);
      }

      const interacting = state === 'downed' && (
        (targetId !== '' && targetId === id) ||
        (isObj(reviveTarget) && reviveTarget === m)
      );
      const inRange = state === 'downed' && Number.isFinite(dist) && dist <= REVIVE_RANGE;
      const revivable = state === 'downed' && !interacting && inRange;

      let badge;
      let note;
      if (state === 'active') {
        badge = activeLabel;
        note = m.reloading ? '재장전 중' : '교전 중';
      } else if (state === 'downed') {
        if (interacting) {
          badge = revivingLabel;
          const prog = clamp01(num(interact && interact.progress, num(m.reviveProgress, 0)));
          note = `${Math.round(prog * 100)}%`;
        } else {
          badge = downedLabel;
          if (revivable) note = '[E] 부활 가능';
          else if (timer <= 0) note = '신호 소실';
          else note = tmpl(downedTimerTpl, { s: Math.max(0, Math.ceil(timer)) });
        }
      } else {
        badge = deadLabel;
        note = '신호 소실';
      }

      const hpNumText = state === 'active'
        ? `HP ${Math.ceil(hp)}`
        : (state === 'downed' ? formatClock(timer) : '—');

      if (ref.card.dataset.state !== state) ref.card.dataset.state = state;
      this._class(ref.card, 'is-interacting', interacting);
      this._class(ref.card, 'is-revivable', revivable);
      this._class(ref.card, 'is-hurt', state === 'active' && pct < 0.45);
      this._class(ref.card, 'is-critical', state === 'active' && pct < 0.25);

      this._text(ref.callsign, callsign);
      this._text(ref.badge, badge);
      this._text(ref.name, name);
      this._text(ref.role, role);
      this._text(ref.hpNum, hpNumText);
      this._text(ref.note, note);
      this._scale(ref.hpFill, pct);

      let aria;
      if (state === 'active') aria = `${callsign} ${name}, ${role}, ${badge}, 체력 ${Math.ceil(hp)} / ${Math.round(maxHp)}`;
      else if (state === 'downed') aria = `${callsign} ${name}, ${role}, ${badge}, ${note}`;
      else aria = `${callsign} ${name}, ${role}, ${badge}`;
      this._attr(ref.card, 'aria-label', aria);
    }

    const total = squad.length;
    let countText = `${activeCount} / ${total} ACTIVE`;
    if (downedCount > 0) countText = `${activeCount} / ${total} ACTIVE · ${downedCount} DOWN`;
    else if (deadCount > 0) countText = `${activeCount} / ${total} ACTIVE · ${deadCount} DEAD`;
    this._text(this.el.hudSquadCount, countText);
    this._class(this.el.hudSquadCount, 'has-down', downedCount > 0 && deadCount === 0);
    this._class(this.el.hudSquadCount, 'has-dead', deadCount > 0);
  }

  _ensureSquadCards(squad) {
    const list = this.el.hudSquadList;
    if (!list) return;
    const sig = squad.map((m, i) => String(isObj(m) && m.id !== undefined ? m.id : i)).join('|');
    if (sig === this._lastSquadSig && this._squadCards.length === squad.length) return;
    this._lastSquadSig = sig;

    const frag = document.createDocumentFragment();
    const cards = [];
    squad.forEach((m, i) => {
      const id = String(isObj(m) && m.id !== undefined ? m.id : i);
      const card = document.createElement('article');
      card.className = 'squad-card';
      card.dataset.squadId = id;
      card.dataset.state = 'active';

      const row1 = document.createElement('div');
      row1.className = 'squad-row';
      const callsign = spanEl('squad-callsign');
      const badge = spanEl('squad-badge');
      row1.append(callsign, badge);

      const row2 = document.createElement('div');
      row2.className = 'squad-row squad-row--name';
      const name = spanEl('squad-name');
      const role = spanEl('squad-role');
      row2.append(name, role);

      const hp = document.createElement('div');
      hp.className = 'squad-hp';
      const hpFill = document.createElement('i');
      hp.append(hpFill);

      const row3 = document.createElement('div');
      row3.className = 'squad-row squad-row--foot';
      const hpNum = spanEl('squad-hp-num');
      const note = spanEl('squad-note');
      row3.append(hpNum, note);

      card.append(row1, row2, hp, row3);
      frag.append(card);
      cards.push({ id, card, callsign, badge, name, role, hpFill, hpNum, note });
    });
    list.replaceChildren(frag);
    this._squadCards = cards;
  }

  // =========================================================================
  // Upgrade screen
  // =========================================================================
  _clearedWaveFor(g) {
    if (this._clearedWave > 0) return this._clearedWave;
    const wi = num(g.waveIndex, -1);
    if (wi >= 0) return Math.floor(wi) + 1;
    if (this._lastWaveStartIndex >= 0) return this._lastWaveStartIndex + 1;
    const wc = num(g.wavesCleared, 0);
    if (wc > 0) return Math.floor(wc);
    return 1;
  }

  _updateUpgrade(g) {
    const choices = Array.isArray(g.upgradeChoices)
      ? g.upgradeChoices.filter((c) => isObj(c) && c.id !== undefined && c.id !== null)
      : [];
    const picks = g.upgradePicks;
    const cleared = this._clearedWaveFor(g);
    const sig = `${choices.map((c) => String(c.id)).join('\u001f')}|${this._picksSignature(picks)}|${cleared}|${choices.length}`;
    if (sig === this._lastUpgradeSig) return;
    this._lastUpgradeSig = sig;

    this._renderUpgradeHead(cleared);
    this._renderUpgradeCards(choices, picks);
  }

  _renderUpgradeHead(clearedWave) {
    const headerTpl = strAt('upgrade.header', '재정비 // WAVE {n} 클리어');
    const header = tmpl(headerTpl, { n: pad2(clearedWave) });
    const parts = header.split('//');

    let mainText;
    let waveText;
    if (parts.length >= 2) {
      mainText = parts[0].trim();
      waveText = parts.slice(1).join('//').trim();
    } else {
      mainText = header;
      waveText = '';
    }

    this._text(this.el.upgradeTitleMain, mainText);
    this._text(this.el.upgradeTitleWave, waveText);
    if (this.el.upgradeTitleSlash) this.el.upgradeTitleSlash.hidden = !waveText;
    this._text(this.el.upgradePrompt, pickStr(strAt('upgrade.prompt'), '하나를 선택하세요'));
    this._text(this.el.upgradeSubtitle, pickStr(strAt('upgrade.subtitle'), '한 가지를 챙긴다. 나머지는 버린다.'));
  }

  _renderUpgradeCards(choices, picks) {
    const grid = this.el.upgradeGrid;
    if (!grid) return;

    const frag = document.createDocumentFragment();
    const buttons = [];
    this._upgradeButtons = [];

    if (!choices.length) {
      const empty = document.createElement('p');
      empty.className = 'upgrade-empty';
      empty.textContent = pickStr(strAt('common.loading'), '열영상 연결 중…');
      frag.append(empty);
      grid.replaceChildren(frag);
      return;
    }

    // Red stays reserved for danger; cards use hot white / amber / cold gray accents.
    const accents = ['var(--wz-hot-soft)', 'var(--wz-amber)', 'var(--wz-mid)'];
    const stackWord = strAt('upgrade.stackLabel', '중첩');
    const stackTpl = strAt('upgrade.stackFormat', '{n} / {max}');
    const maxedWord = strAt('upgrade.maxed', '최대');
    const tagFallback = strAt('upgrade.tagFallback', '보급');
    const maxCards = Math.min(choices.length, 3);

    for (let i = 0; i < maxCards; i++) {
      const up = choices[i];
      const id = String(up.id);
      const name = pickStr(up.name, `업그레이드 ${i + 1}`);
      const tag = pickStr(up.tag, tagFallback);
      const iconGlyph = Array.from(pickStr(up.icon, '◆'))[0] || '◆';
      const desc = pickStr(up.desc, '');
      const flavor = pickStr(up.flavor, '');
      const maxStacks = clamp(Math.floor(num(up.maxStacks, 1)), 1, 9);
      const picked = this._pickCount(picks, id);
      const maxed = picked >= maxStacks;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `upgrade-card${maxed ? ' is-maxed' : ''}`;
      btn.dataset.upgradeId = id;
      btn.style.setProperty('--card-i', String(i));
      btn.style.setProperty('--card-accent', accents[i % accents.length]);
      if (maxed) btn.disabled = true;
      btn.setAttribute('aria-label', `${i + 1}번 ${name}, ${tag}. ${desc}${flavor ? ` ${flavor}` : ''}${maxed ? ` ${maxedWord}` : ''}`);

      const top = spanEl('upgrade-top');
      const key = spanEl('upgrade-key');
      key.textContent = String(i + 1);
      key.setAttribute('aria-hidden', 'true');
      const tagEl = spanEl('upgrade-tag');
      tagEl.textContent = tag;
      const indexEl = spanEl('upgrade-uindex');
      indexEl.textContent = `REFIT ${pad2(i + 1)}`;
      top.append(key, tagEl, indexEl);

      const icon = spanEl('upgrade-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = iconGlyph;

      const body = spanEl('upgrade-body');
      const nameEl = spanEl('upgrade-name');
      nameEl.textContent = name;
      const descEl = spanEl('upgrade-desc');
      descEl.textContent = desc;
      const flavorEl = spanEl('upgrade-flavor');
      flavorEl.textContent = flavor;
      if (!flavor) flavorEl.hidden = true;
      body.append(nameEl, descEl, flavorEl);

      const stack = spanEl('upgrade-stack');
      const meter = spanEl('stack-meter');
      const stackLabel = spanEl('stack-label');
      stackLabel.textContent = `${stackWord} ${tmpl(stackTpl, { n: Math.min(picked, maxStacks), max: maxStacks })}`;
      const pips = spanEl('stack-pips');
      for (let j = 0; j < maxStacks; j++) {
        pips.append(spanEl(`stack-pip${j < picked ? ' is-filled' : ''}`));
      }
      meter.append(stackLabel, pips);
      const cta = spanEl('upgrade-cta');
      cta.textContent = maxed ? `${maxedWord} // MAX` : '선택 // SELECT';
      stack.append(meter, cta);

      btn.append(top, icon, body, stack);
      btn.addEventListener('click', () => {
        if (!btn.disabled) this._chooseUpgrade(id);
      });
      buttons.push(btn);
      frag.append(btn);
    }

    grid.replaceChildren(frag);
    this._upgradeButtons = buttons;
  }

  _pickCount(picks, id) {
    if (!picks) return 0;
    if (Array.isArray(picks)) {
      let n = 0;
      for (const p of picks) {
        if (p === id) n++;
        else if (isObj(p) && String(p.id !== undefined ? p.id : '') === id) {
          n += Math.max(1, Math.floor(num(p.count, 1)));
        }
      }
      return n;
    }
    if (isObj(picks)) {
      let v;
      if (typeof picks.get === 'function') v = picks.get(id);
      else if (Object.prototype.hasOwnProperty.call(picks, id)) v = picks[id];
      if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.floor(v));
      if (v === true) return 1;
      if (isObj(v)) return Math.max(0, Math.floor(num(v.count, 0)));
    }
    return 0;
  }

  _picksSignature(picks) {
    try {
      if (Array.isArray(picks)) {
        return picks.map((p) => {
          if (isObj(p)) return `${p.id !== undefined ? p.id : ''}:${p.count !== undefined ? p.count : 1}`;
          return String(p);
        }).join(',');
      }
      if (isObj(picks)) {
        if (typeof picks.entries === 'function' && typeof picks.get === 'function') {
          return Array.from(picks.entries()).map(([k, v]) => `${k}:${isObj(v) ? (v.count !== undefined ? v.count : 1) : v}`).join(',');
        }
        return Object.keys(picks).map((k) => `${k}:${picks[k]}`).join(',');
      }
    } catch {
      /* ignore */
    }
    return '';
  }

  // =========================================================================
  // Pause screen
  // =========================================================================
  _updatePauseMeta(g) {
    const total = Math.max(1, CFG_WAVES.length || 7);
    const wi = Math.max(0, Math.floor(num(g.waveIndex, 0)));
    const meta = `WAVE ${pad2(wi + 1)} / ${pad2(total)} // ${formatClock(num(g.time, 0))}`;
    this._text(this.el.pauseMeta, meta);
  }

  // =========================================================================
  // Result screen
  // =========================================================================
  _updateResult(g, phase) {
    const result = isObj(g.result) ? g.result : {};
    const stats = isObj(result.stats) ? result.stats : result;
    const reasonCode = typeof result.reason === 'string' ? result.reason.trim() : '';
    const sig = [
      phase,
      num(stats.time, -1), num(stats.kills, -1), num(stats.wavesCleared, -1),
      num(stats.wallIntegrity, -1), num(stats.squadAlive, -1), num(stats.survivorsAlive, -1),
      num(stats.score, -1), String(stats.rank !== undefined ? stats.rank : ''),
      String(stats.weapon !== undefined ? stats.weapon : ''), reasonCode,
      String(result.flavor || ''), String(result.title || ''),
    ].join('|');
    if (sig === this._lastResultSig) return;
    this._lastResultSig = sig;
    this._renderResult(g, phase, result, stats, reasonCode);
  }

  _renderResult(g, phase, result, stats, reasonCode) {
    const screen = this.el.resultScreen;
    if (!screen) return;
    const isVictory = phase === 'victory';
    screen.classList.toggle('is-victory', isVictory);
    screen.classList.toggle('is-defeat', !isVictory);
    screen.dataset.outcome = isVictory ? 'victory' : 'defeat';

    // Fixed, unambiguous outcome headline (large Korean type) + English display line.
    this._text(this.el.resultTitle, isVictory ? '생존' : '전선 붕괴');
    this._text(this.el.resultEn, isVictory ? 'SURVIVED // EXTRACTION COMPLETE' : 'LINE BREACHED // SIGNAL LOST');

    let kicker;
    let reasonText;
    let flavorText;

    if (isVictory) {
      kicker = pickStr(strAt('result.victory.code'), result.code, result.title, 'EXTRACTION COMPLETE // WZ-3');
      const cfgTitle = pickStr(strAt('result.victory.title'));
      const cfgSub = pickStr(strAt('result.victory.subtitle'));
      if (cfgTitle && cfgSub) reasonText = `${cfgTitle} — ${cfgSub}`;
      else if (cfgSub) reasonText = cfgSub;
      else if (cfgTitle) reasonText = cfgTitle;
      else reasonText = pickStr(result.subtitle, '추출 완료 — 최종 파동 방어 성공.');

      const flavorArr = arr(getPath(CFG_STRINGS, 'result.victory.flavor'));
      flavorText = pickStr(result.flavor, flavorArr[0], '헬기 소리가 북쪽의 소음을 덮는다. 아직, 우리 쪽에 열이 남아 있다.');
    } else {
      const reasonCfg = reasonCode ? getPath(CFG_STRINGS, `result.defeat.reasons.${reasonCode}`) : null;
      if (isObj(reasonCfg)) {
        const cfgCode = pickStr(reasonCfg.code);
        const cfgTitle = pickStr(reasonCfg.title);
        kicker = [cfgCode, cfgTitle].filter(Boolean).join(' // ');
        reasonText = pickStr(reasonCfg.line);
      }
      if (!kicker) kicker = pickStr(strAt('result.defeat.code'), result.code, result.title, 'SIGNAL LOST // THERMAL OPTIC OFFLINE');
      if (!reasonText) {
        const reasons = {
          player_down: '플레이어의 생체 신호가 소실됐다.',
          squad_lost: '분대 전원의 신호가 끊겼다.',
        };
        const humanReason = reasonCode && !isObj(reasonCfg) && !/^[a-z0-9_]+$/i.test(reasonCode) ? reasonCode : '';
        reasonText = pickStr(humanReason, reasons[reasonCode], strAt('result.defeat.subtitle'), '방어선이 무너졌다.');
      }
      const flavorArr = arr(getPath(CFG_STRINGS, 'result.defeat.flavor'));
      flavorText = pickStr(result.flavor, flavorArr[0], '열은 남았고, 신호는 끊겼다.');
      // Gameplay may reuse the reason-specific line as result.flavor; prefer the config's
      // generic rout flavor so the reason and flavor lines never duplicate verbatim.
      if (flavorText === reasonText) flavorText = pickStr(flavorArr[0]);
      if (flavorText === reasonText) flavorText = '';
    }

    this._text(this.el.resultCode, kicker);
    this._text(this.el.resultReason, reasonText);
    this._text(this.el.resultFlavor, flavorText);
    if (this.el.resultFlavor) this.el.resultFlavor.hidden = !flavorText;

    // --- Stats -------------------------------------------------------------
    const totalWaves = Math.max(1, CFG_WAVES.length || 7);
    const liveSquad = Array.isArray(g.squad) ? g.squad : [];
    const activeSquad = liveSquad.filter((s) => isObj(s) && s.state === 'active').length;
    const totalSquad = Math.max(1, Math.floor(num(stats.squadTotal, liveSquad.length || CFG_SQUAD.length || 3)));

    const timeVal = num(stats.time, num(g.time, 0));
    const killsVal = Math.max(0, Math.round(num(stats.kills, num(g.kills, 0))));

    let wavesVal = Number(stats.wavesCleared);
    if (!Number.isFinite(wavesVal)) {
      wavesVal = num(g.wavesCleared, num(g.waveIndex, -1) + (isVictory ? 1 : 0));
    }
    wavesVal = clamp(Math.round(wavesVal), 0, totalWaves);
    const wavesTpl = strAt('result.wavesFormat', '{n} / 7');
    const wavesText = wavesTpl.includes('{total}')
      ? tmpl(wavesTpl, { n: wavesVal, total: totalWaves })
      : tmpl(wavesTpl, { n: wavesVal });

    let wallRaw = (stats.wallIntegrity !== null && stats.wallIntegrity !== undefined) ? Number(stats.wallIntegrity) : NaN;
    if (!Number.isFinite(wallRaw)) wallRaw = num(g.wallIntegrity, 0);
    const wallPct = clamp(Math.round(wallRaw > 1 ? wallRaw : wallRaw * 100), 0, 100);

    let squadVal;
    let squadDenom = totalSquad;
    let squadNote = '';
    const hasSquadAlive = stats.squadAlive !== undefined && stats.squadAlive !== null && Number.isFinite(Number(stats.squadAlive));
    const hasSurvivors = stats.survivorsAlive !== undefined && stats.survivorsAlive !== null && Number.isFinite(Number(stats.survivorsAlive));
    if (hasSquadAlive) {
      squadVal = clamp(Math.round(Number(stats.squadAlive)), 0, totalSquad);
      if (hasSurvivors) {
        const totalPeople = totalSquad + 1;
        const totalAlive = clamp(Math.round(Number(stats.survivorsAlive)), 0, totalPeople);
        squadNote = `총 ${totalAlive} / ${totalPeople}`;
      }
    } else if (hasSurvivors) {
      squadDenom = totalSquad + 1;
      squadVal = clamp(Math.round(Number(stats.survivorsAlive)), 0, squadDenom);
    } else {
      squadVal = activeSquad;
    }
    const squadTpl = strAt('result.squadFormat', '{n} / 3');
    const squadText = squadTpl.includes('{total}')
      ? tmpl(squadTpl, { n: squadVal, total: squadDenom })
      : tmpl(squadTpl, { n: squadVal });

    const scoreVal = Math.max(0, Math.round(num(stats.score, num(g.score, 0))));

    // Rank
    const rankRaw = stats.rank !== undefined && stats.rank !== null ? stats.rank : (result.rank !== undefined ? result.rank : '—');
    let rankGrade = '';
    let rankName = '';
    let rankEn = '';
    let rankDesc = '';
    if (isObj(rankRaw)) {
      rankGrade = pickStr(String(rankRaw.grade !== undefined ? rankRaw.grade : ''), String(rankRaw.id !== undefined ? rankRaw.id : ''), String(rankRaw.rank !== undefined ? rankRaw.rank : ''), String(rankRaw.name !== undefined ? rankRaw.name : ''));
      rankName = pickStr(rankRaw.label, rankRaw.title, rankRaw.name);
      rankDesc = pickStr(rankRaw.desc, rankRaw.description, rankRaw.text);
    } else {
      rankGrade = pickStr(String(rankRaw), '');
    }
    if (!rankGrade) rankGrade = '—';
    const rankLookup = rankGrade.toUpperCase();
    let cfgRank = getPath(CFG_STRINGS, `ranks.${rankLookup}`);
    if (!isObj(cfgRank) && !pickStr(cfgRank) && isObj(CFG_STRINGS.ranks)) {
      const key = Object.keys(CFG_STRINGS.ranks).find((k) => k.toUpperCase() === rankLookup);
      if (key) cfgRank = CFG_STRINGS.ranks[key];
    }
    if (!rankName) rankName = pickStr(isObj(cfgRank) ? cfgRank.name : cfgRank, stats.rankLabel, '');
    if (!rankEn) rankEn = pickStr(stats.rankEn, isObj(cfgRank) ? cfgRank.en : '');
    if (!rankDesc) rankDesc = pickStr(stats.rankDesc, isObj(cfgRank) ? cfgRank.desc : '');
    const gradeDisplay = (rankGrade === '—' ? '—' : rankGrade.slice(0, 4).toUpperCase());

    // Weapon
    let weaponText = '';
    const weaponRaw = stats.weapon;
    if (isObj(weaponRaw)) {
      weaponText = pickStr(weaponRaw.name, weaponRaw.short);
    } else if (weaponRaw !== undefined && weaponRaw !== null && String(weaponRaw).trim()) {
      const wid = String(weaponRaw).trim();
      const wcfg = CFG_WEAPONS[wid];
      weaponText = pickStr(isObj(wcfg) && wcfg.name, isObj(wcfg) && wcfg.short, wid.toUpperCase());
    }
    if (!weaponText) {
      const p = isObj(g.player) ? g.player : {};
      const pw = arr(p.weapons)[clamp(Math.floor(num(p.weaponIndex, 0)), 0, 1)];
      weaponText = pickStr(pw && pw.name, pw && pw.short, FALLBACK_WEAPONS.carbine.name);
    }

    const statValues = {
      time: formatClock(timeVal),
      kills: formatInt(killsVal),
      waves: wavesText,
      wall: `${wallPct}%`,
      squad: squadText,
      score: formatInt(scoreVal),
      rank: gradeDisplay,
      weapon: weaponText,
    };
    for (const el of this.el.resultStatValues || []) {
      const key = el.dataset.statValue;
      if (key && Object.prototype.hasOwnProperty.call(statValues, key)) this._text(el, statValues[key]);
    }
    for (const el of this.el.resultStatLabels || []) {
      const key = el.dataset.statLabel;
      if (!key) continue;
      const label = strAt(`result.stats.${key}`, FALLBACK_STAT_LABELS[key] || key);
      this._text(el, label);
    }
    this._text(this.el.resultStatNoteSquad, squadNote);

    // Rank block
    const rankLabel = strAt('result.rankLabel', 'RANK');
    this._text(this.el.resultEmblemLetter, gradeDisplay);
    this._class(this.el.resultEmblemLetter, 'is-long', gradeDisplay.length > 1);
    this._text(this.el.resultRankLabel, rankLabel);
    this._text(this.el.resultRankCode, `GRADE ${gradeDisplay}`);
    this._text(this.el.resultRankName, rankName || '—');
    this._text(this.el.resultRankEn, rankEn);
    if (this.el.resultRankEn) this.el.resultRankEn.hidden = !rankEn;
    this._text(this.el.resultRankDesc, rankDesc);
    if (this.el.resultRankDesc) this.el.resultRankDesc.hidden = !rankDesc;

    // Buttons (re-applied so labels survive even if config was hot-swapped)
    this._text(this.el.btnResultRetryLabel, pickStr(strAt('result.retry'), '다시 방어'));
    this._text(this.el.btnResultTitleLabel, pickStr(strAt('result.toTitle'), '타이틀로'));
  }

  // =========================================================================
  // Tiny DOM diff helpers
  // =========================================================================
  _text(el, value) {
    if (!el) return;
    const s = value === null || value === undefined ? '' : String(value);
    if (el.textContent !== s) el.textContent = s;
  }

  _attr(el, name, value) {
    if (!el) return;
    const s = String(value);
    if (el.getAttribute(name) !== s) el.setAttribute(name, s);
  }

  _class(el, name, on) {
    if (!el) return;
    if (el.classList.contains(name) !== !!on) el.classList.toggle(name, !!on);
  }

  _scale(el, value) {
    if (!el) return;
    const v = Math.round(clamp01(value) * 1000) / 1000;
    if (el._wzScale !== v) {
      el._wzScale = v;
      el.style.transform = `scaleX(${v})`;
    }
  }
}

export default UI;
