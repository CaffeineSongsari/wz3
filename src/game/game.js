// WZ-3: 잔열 (RESIDUAL HEAT) — Game simulation core.
// Pure logic (no DOM / window / renderer references) so it runs in Node for tests.
// Contract: docs/ARCHITECTURE.md §7 (events), §8 (Game), §9a (infected AI services).

import { EventBus } from '../core/events.js';
import { mulberry32, range, pick, shuffle } from '../core/rng.js';
import {
  TAU, clamp, lerp, dist, dist2, angleDiff, approachAngle, segCircle,
} from '../core/math.js';
import {
  WORLD, PLAYER, WEAPONS, SQUAD, ARCHETYPES, WAVES, UPGRADES, STRINGS,
} from './config.js';
import { createInfected, updateInfected, spawnDemoSwarm } from './infected.js';

// ---------------------------------------------------------------------------
// Game-side constants (fallbacks / tuning that is not design data)
// ---------------------------------------------------------------------------
const MAX_DT = 0.05;
const DEFAULT_SEED = 0x57334a5; // "W3J"
// Per-segment wall HP (Gameplay-owned; GDD §10 assumes 200–240 so one brute needs ~4 hits).
const WALL_BASE_HP = 220;
const DOWNED_TIME = 22; // seconds before a downed squadmate dies
const REVIVE_RANGE = 76; // px, player -> downed squadmate
const UPGRADE_LULL = 1.6; // seconds between chooseUpgrade and next wave_start
const REVIVE_HOLD_FRACTION = 0.45; // downed squad bleeding when fed on
const DOWNED_MIN_TIMER = 0.4;
const SUBTITLE_DURATION = 4;
const AIM_TURN_RATE = 5; // rad/s smoothing toward cursor (~286°/s; responsive but adds real target-switch time)
const WEAPON_SWITCH_LOCKOUT = 0.2; // seconds before the newly drawn weapon can fire (ARCHITECTURE §8: ~0.2s optional)
const MUZZLE_PLAYER = 18;
const MUZZLE_SQUAD = 16;
const CORPSE_TTL = 18;
const CORPSE_CAP = 36;
const COMBO_WINDOW = 3.0;
const STRIKE_MARGIN = 40;
const STRIKE_FALLOFF_MIN = 0.6; // 60% damage at blast edge
const STRIKE_KNOCKBACK = 720;
const LURE_WORLD_MARGIN = 24;
// Spawn band fallbacks (Round 2): infected spawn at y = spawnY + rng * spawnJitter north of the wall.
const SPAWN_BAND_Y = 270;
const SPAWN_BAND_JITTER = 90;
const SPAWN_BAND_MIN = 70; // never closer than this to the top edge
const SPAWN_WALL_CLEARANCE = 110; // always north of wallY - 110
const WALL_SEGMENTS = 5;
const PLAYER_START = { x: 960, y: 790 };
const MENU_PLAYER = { x: 960, y: 720 };
const DRYFIRE_INTERVAL = 0.5;

// Squad tuning (Round 2 carry nerf, ROUND2_FIX_PLAN §B.2). Squads are support, not a carry:
// overall damage ×0.62, ×0.45 more vs brutes, shorter range, larger aim error, slow bursts/reloads.
const SQUAD_RANGE = { carbine: 505, shotgun: 330, rifle: 745 };
const SQUAD_RELOAD = { carbine: 3.0, shotgun: 3.2, rifle: 3.4 };
const SQUAD_AIM_ERROR = { carbine: 0.10, shotgun: 0.085, rifle: 0.06 };
const SQUAD_BURST = 2;
// Cadence (seconds): carbine fires a 2-round burst then pauses; shotgun/rifle are single deliberate shots.
const SQUAD_CADENCE = {
  carbine: { burstGap: 0.18, pauseMin: 2.4, pauseMax: 3.2 },
  shotgun: { delayMin: 2.9, jitter: 0.8 },
  rifle: { delayMin: 3.7, jitter: 1.0 },
};
const SQUAD_KNOCK_MULT = 0.6;
const SQUAD_DAMAGE_MULT = 0.42; // per-shot squad damage scale (down from 0.62; cadence/reloads/ranges also nerfed)
// Squadmates react urgently when an infected is right on top of (or already attacking) a survivor: cadence
// is temporarily faster for that target only. Keeps overall squad DPS low while giving the squad a fighting
// chance to rescue a swarmed operator (idle profile survives wave 1 into wave 2–3 instead of dying at once).
const SQUAD_URGENT_RADIUS = 75;
const SQUAD_URGENT_CADENCE = 0.45;
const SQUAD_BRUTE_DAMAGE_MULT = 0.45; // additional squad damage penalty vs brutes (armor)
const SQUAD_BRUTE_KNOCK_MULT = 0.15; // minimal squad knockback vs a brute that is smashing
const SQUAD_STAGGER_CARBINE = 0.16;
const SQUAD_STAGGER_SHOTGUN = 0.3;
// Brute smash hyper-armor (ROUND2_FIX_PLAN §B.3): light hits (gunfire) barely move a planted brute.
const PLANTED_BRUTE_KNOCK_MULT = 0.12;
// Shove reach for large bodies: effective range = shoveRange + radius * scale * SHOVE_BODY_REACH.
// Planted brute (radius 28 × scale 1.75 = 49) center is ~y 502–508; player min y 600 → ~92–98 px gap.
const SHOVE_BODY_REACH = 0.75;
const RIFLE_FALLBACK = {
  id: 'rifle', slot: 0, name: 'K-14 DMR', short: 'DMR', class: 'MARKSMAN RIFLE',
  mag: 5, damage: 62, fireRate: 0.8, reload: 2.8, spread: 0.014, pellets: 1,
  knockback: 150, range: 900, falloffStart: 760, falloffMin: 0.7, heavy: false,
  desc: '지정사수가 운용하는 장거리 반자동 소총.',
};
const CARBINE_FALLBACK = {
  id: 'carbine', slot: 1, name: 'TR-9 카빈', short: 'TR-9', class: 'ASSAULT RIFLE',
  mag: 30, damage: 24, fireRate: 9, reload: 1.45, spread: 0.035, pellets: 1,
  knockback: 90, range: 950, falloffStart: 650, falloffMin: 0.65, heavy: false, desc: '',
};
const SHOTGUN_FALLBACK = {
  id: 'shotgun', slot: 2, name: 'BR-12 브리처', short: 'BR-12', class: 'BREACHER',
  mag: 6, damage: 13, fireRate: 1.5, reload: 1.95, spread: 0.22, pellets: 7,
  knockback: 150, range: 430, falloffStart: 300, falloffMin: 0.4, heavy: true, desc: '',
};

// Lane x-ranges north of the wall. `edge` is biased toward the outer thirds (west/east flanks).
const LANE_RANGES = {
  west: [60, 420],
  east: [1500, 1860],
  north: [60, 1860],
  edge: [60, 1860],
  scatter: [60, 1860],
};

// Scoring (GDD §8): tier base × elite 1.5 × combo (1 + 0.02 × min(combo, 20)).
const TIER_SCORE = { 1: 10, 2: 18, 3: 35 };
const ELITE_SCORE_MULT = 1.5;
const COMBO_BONUS_PER_KILL = 0.02;
const COMBO_BONUS_CAP = 20;

// Elite modifiers (GDD §10 risk 2; infected.js only tags isElite, Game applies the stats).
const ELITE_HP_MULT = 1.6;
const ELITE_SCALE_MULT = 1.15;
const ELITE_DAMAGE_MULT = 1.25;

// Player / world fallbacks (used only if config omits a field).
const P = {
  maxHp: 100, speed: 215, sprintMult: 1.45, radius: 15, invulnTime: 0.25,
  shoveCooldown: 1.15, shoveRange: 82, shoveArc: 1.35, shoveDamage: 18, shoveKnock: 360,
  repairRate: 32, repairRange: 95, reviveTime: 2.2, reviveHp: 0.45,
  lureCooldownMax: 14, lureCooldownStart: 0, lureCharges: 1, lureRange: 430,
  lureDuration: 6, lureRadius: 340,
  strikeCooldownMax: 40, strikeCooldownStart: 0, strikeRadius: 150, strikeDelay: 1.25,
  strikeDamage: 190, startWeapon: 0,
};
const W = {
  w: 1920, h: 1160, wallY: 540, wallX0: 170, wallX1: 1750, wallH: 36, segmentCount: 5,
  playerMinX: 210, playerMaxX: 1710, playerMinY: 600, playerMaxY: 1090, spawnY: 270, spawnJitter: 90,
};

/** Merge config numbers with Game fallbacks (never mutates config). */
function num(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

const EMPTY_INPUT = Object.freeze({
  moveX: 0, moveY: 0, aimX: NaN, aimY: NaN, firing: false, sprint: false,
  interact: false, shove: false, reload: false, lure: false, strike: false,
  weaponSlot: null,
});

/** Deep-ish clone of a weapon config into a runtime weapon object. */
function cloneWeapon(spec) {
  const s = spec || {};
  const mag = Math.max(1, Math.round(num(s.mag, 12)));
  const rangeLen = Math.max(1, num(s.range, 600));
  return {
    ...s,
    id: s.id || 'weapon',
    slot: num(s.slot, 1),
    mag,
    ammo: mag,
    damage: Math.max(0, num(s.damage, 10)),
    pellets: Math.max(1, Math.round(num(s.pellets, 1))),
    knockback: Math.max(0, num(s.knockback, 0)),
    reload: Math.max(0.05, num(s.reload, 1.5)),
    spread: Math.max(0, num(s.spread, 0.02)),
    fireRate: Math.max(0.05, num(s.fireRate, 2)),
    range: rangeLen,
    falloffStart: clamp(num(s.falloffStart, rangeLen), 0, rangeLen),
    falloffMin: clamp(num(s.falloffMin, 1), 0, 1),
    heavy: !!s.heavy,
  };
}

export class Game {
  /**
   * @param {number|{seed?:number}} [seedOrOpts] fixed seed (defaults to a constant).
   */
  constructor(seedOrOpts) {
    let seed = DEFAULT_SEED;
    if (typeof seedOrOpts === 'number' && Number.isFinite(seedOrOpts)) seed = seedOrOpts >>> 0;
    else if (seedOrOpts && typeof seedOrOpts === 'object' && Number.isFinite(seedOrOpts.seed)) seed = seedOrOpts.seed >>> 0;
    this.seed = seed;
    this.events = new EventBus();
    this.rng = mulberry32(this.seed);
    this._flavorRng = mulberry32((this.seed ^ 0x5bf03635) >>> 0);

    // Stable public state (always defined, also in menu).
    this.phase = 'menu';
    this.time = 0;
    this.waveIndex = -1;
    this.wave = null;
    this.waveTime = 0;
    this.waveElapsed = 0;
    this.enemiesRemaining = 0;
    this.aliveCount = 0;
    this.player = null;
    this.squad = [];
    this.wall = [];
    this.infected = [];
    this.corpses = [];
    this.flare = null;
    this.strike = null;
    this.wallIntegrity = 1;
    this.kills = 0;
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.wavesCleared = 0;
    this.upgradeChoices = [];
    this.upgradePicks = [];
    this.subtitle = null;
    this.result = null;
    this.aimX = MENU_PLAYER.x;
    this.aimY = MENU_PLAYER.y - 160;

    this._initRunFields();
    this._buildMenu();
  }

  /** True while the simulation is paused (convenience getter). */
  get paused() {
    return this.phase === 'paused';
  }

  // =========================================================================
  // Run lifecycle
  // =========================================================================

  /** Reset all per-run state, then start wave 0 with intro + radio subtitle. */
  startRun() {
    this._resetRunState();
    this.phase = 'playing';
    this.events.emit('run_start', {});
    this._beginWave(0);
  }

  /** Rebuild the ambient title-screen diorama. */
  resetToMenu() {
    this._buildMenu();
  }

  /** Pause only from 'playing'. */
  pause() {
    if (this.phase !== 'playing') return false;
    this.phase = 'paused';
    this.events.emit('pause', {});
    return true;
  }

  /** Resume only from 'paused'. */
  resume() {
    if (this.phase !== 'paused') return false;
    this.phase = 'playing';
    this.events.emit('resume', {});
    return true;
  }

  /** Reset hook-owned timers/flags/multipliers (called on fresh run and menu). */
  _initRunFields() {
    this.rng = mulberry32(this.seed);
    this._flavorRng = mulberry32((this.seed ^ 0x5bf03635) >>> 0);

    this.time = 0;
    this.waveIndex = -1;
    this.wave = null;
    this.waveTime = 0;
    this.waveElapsed = 0;
    this.enemiesRemaining = 0;
    this.aliveCount = 0;
    this.kills = 0;
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.wavesCleared = 0;
    this.upgradeChoices = [];
    this.upgradePicks = [];
    this.subtitle = null;
    this.result = null;
    this.flare = null;
    this.strike = null;
    this.infected = [];
    this.corpses = [];
    this.menuTime = 0;

    this._ended = false;
    this._spawnQueue = [];
    this._spawnIndex = 0;
    this._waveTotal = 0;
    this._waveCleared = false;
    this._lullTimer = 0;
    this._pendingWaveIndex = -1;
    this._dryfireAt = new Map();
    this._bruteWarned = false;
    this._stalkerWarned = false;
    this._eliteWarned = false;
    this._wallCritWarned = false;
    this._lowHpFlags = { warn35: false, warn20: false };
    this._killsByWeapon = { carbine: 0, shotgun: 0 };

    // Upgrade-derived runtime modifiers.
    this.reviveTimeMult = 1;
    this.repairRateMult = 1;
    this.shoveArc = num(PLAYER?.shoveArc, P.shoveArc);
    this.shoveKnockMult = 1;
    this.lureDuration = num(PLAYER?.lureDuration, P.lureDuration);
    this.lureRadius = num(PLAYER?.lureRadius, P.lureRadius);
    this.strikeRadius = num(PLAYER?.strikeRadius, P.strikeRadius);
    this.squadFireMult = 1;
    this.stalkerBreaker = false;
    this.stalkerBreakerMult = 1;

    this.player = this._createPlayer();
    this.squad = this._createSquad();
    this.wall = this._createWall();
    this.wallIntegrity = 1;
  }

  _resetRunState() {
    this._initRunFields();
    this.aimX = this.player.x + Math.cos(this.player.angle) * 160;
    this.aimY = this.player.y + Math.sin(this.player.angle) * 160;
  }

  _buildMenu() {
    this._initRunFields();
    this.phase = 'menu';
    this.player.x = MENU_PLAYER.x;
    this.player.y = MENU_PLAYER.y;
    this.player.angle = -Math.PI / 2;
    this.player.vx = 0;
    this.player.vy = 0;
    this.aimX = MENU_PLAYER.x;
    this.aimY = MENU_PLAYER.y - 160;
    this._buildDemoSwarm();
    this._recomputeCounts();
  }

  _buildDemoSwarm() {
    const count = 26;
    let arr = null;
    if (typeof spawnDemoSwarm === 'function') {
      arr = spawnDemoSwarm(this, count);
    }
    if (Array.isArray(arr) && arr.length) {
      this.infected = arr.slice();
    } else if (!this.infected.length) {
      // Fallback diorama swarm if helper returned nothing.
      const wanted = ['walker', 'crawler', 'one_arm_crawler', 'runner', 'worm', 'armless', 'one_arm', 'hopper', 'tripod', 'stalker', 'brute'];
      const usable = wanted.filter((t) => ARCHETYPES && ARCHETYPES[t]);
      if (!usable.length) usable.push('walker');
      const wallY = num(WORLD?.wallY, W.wallY);
      for (let i = 0; i < count; i++) {
        const type = usable[i % usable.length];
        const x = range(this.rng, 240, 1680);
        const y = range(this.rng, 310, Math.max(330, wallY - 34));
        const inf = createInfected(type, x, y, this.rng, { demo: true });
        if (inf) {
          inf.demo = true;
          this.infected.push(inf);
        }
      }
    }
    for (const inf of this.infected) {
      if (inf) inf.demo = true;
    }
  }

  // =========================================================================
  // Factory helpers
  // =========================================================================

  _createPlayer() {
    const startIdx = clamp(Math.round(num(PLAYER?.startWeapon, P.startWeapon)), 0, 1);
    const carbineSpec = (WEAPONS && WEAPONS.carbine) || CARBINE_FALLBACK;
    const shotgunSpec = (WEAPONS && WEAPONS.shotgun) || SHOTGUN_FALLBACK;
    const weapons = [cloneWeapon(carbineSpec), cloneWeapon(shotgunSpec)];
    const maxHp = Math.max(1, num(PLAYER?.maxHp, P.maxHp));
    const lureMax = Math.max(1, Math.round(num(PLAYER?.lureCharges, P.lureCharges)));
    const lureCdMax = Math.max(0.1, num(PLAYER?.lureCooldownMax, P.lureCooldownMax));
    const lureCdStart = clamp(num(PLAYER?.lureCooldownStart, P.lureCooldownStart), 0, lureCdMax);
    const strikeCdMax = Math.max(0.1, num(PLAYER?.strikeCooldownMax, P.strikeCooldownMax));
    const strikeCdStart = clamp(num(PLAYER?.strikeCooldownStart, P.strikeCooldownStart), 0, strikeCdMax);
    const p = {
      id: 'player',
      isPlayer: true,
      name: '생존자',
      seed: 1337,
      walkPhase: 0,
      x: PLAYER_START.x,
      y: PLAYER_START.y,
      angle: -Math.PI / 2,
      radius: num(PLAYER?.radius, P.radius),
      hp: maxHp,
      maxHp,
      alive: true,
      state: 'active',
      vx: 0,
      vy: 0,
      weaponIndex: startIdx,
      weapons,
      cooldown: 0,
      reloadTimer: 0,
      reloadDuration: 0,
      reloading: false,
      shoveCooldown: 0,
      shoveCooldownMax: Math.max(0.1, num(PLAYER?.shoveCooldown, P.shoveCooldown)),
      lureCooldown: lureCdStart,
      lureCooldownMax: lureCdMax,
      lureCharges: lureMax,
      lureMaxCharges: lureMax,
      strikeCooldown: strikeCdStart,
      strikeCooldownMax: strikeCdMax,
      interact: null,
      hurtFlash: 0,
      invuln: 0,
      muzzleFlash: 0,
      sprinting: false,
      moving: false,
    };
    p.weaponId = weapons[p.weaponIndex].id;
    return p;
  }

  _getSquadWeaponSpec(role) {
    if (WEAPONS && WEAPONS[role]) return WEAPONS[role];
    if (role === 'rifle') return RIFLE_FALLBACK;
    if (role === 'shotgun') return (WEAPONS && WEAPONS.shotgun) || SHOTGUN_FALLBACK;
    return (WEAPONS && WEAPONS.carbine) || CARBINE_FALLBACK;
  }

  _createSquad() {
    const entries = Array.isArray(SQUAD) ? SQUAD : [];
    const wallY = num(WORLD?.wallY, W.wallY);
    return entries.map((entry, i) => {
      const e = entry || {};
      const ax = num(e.x, 640 + i * 340);
      const ay = clamp(num(e.y, 632), wallY + 80, wallY + 105);
      const maxHp = Math.max(1, num(e.maxHp, 100));
      const spec = cloneWeapon(this._getSquadWeaponSpec(e.weapon));
      const reload = SQUAD_RELOAD[spec.id] ?? (spec.id === 'rifle' ? 2.8 : 2.6);
      spec.reload = reload;
      return {
        id: e.id || `squad${i + 1}`,
        callsign: e.callsign || `K-0${i + 1}`,
        name: e.name || `대원 ${i + 1}`,
        role: e.role || '대원',
        color: e.color || null,
        x: ax,
        y: ay,
        anchorX: ax,
        anchorY: ay,
        angle: -Math.PI / 2,
        radius: 14,
        hp: maxHp,
        maxHp,
        state: 'active',
        downedTimer: 0,
        downedMax: DOWNED_TIME,
        reviveProgress: 0,
        cooldown: 0.35 + i * 0.22,
        reloadTimer: 0,
        reloadDuration: 0,
        reloading: false,
        muzzleFlash: 0,
        hitFlash: 0,
        weapon: spec,
        weaponId: spec.id,
        seed: Math.floor(this.rng() * 0x7fffffff),
        isPlayer: false,
        walkPhase: 0,
        vx: 0,
        vy: 0,
        moving: false,
        targetId: null,
        burstLeft: 0,
        sprinting: false,
      };
    });
  }

  _createWall() {
    const x0 = num(WORLD?.wallX0, W.wallX0);
    const x1 = num(WORLD?.wallX1, W.wallX1);
    const y = num(WORLD?.wallY, W.wallY);
    const count = WALL_SEGMENTS;
    const segW = (x1 - x0) / count;
    const wall = [];
    for (let i = 0; i < count; i++) {
      const hp = WALL_BASE_HP;
      wall.push({
        index: i,
        x0: x0 + segW * i,
        x1: i === count - 1 ? x1 : x0 + segW * (i + 1),
        y,
        hp,
        maxHp: hp,
        breached: false,
        hits: 0,
        lastHitAt: -999,
        repairFlash: 0,
      });
    }
    return wall;
  }

  // =========================================================================
  // Main update
  // =========================================================================

  /**
   * @param {number} dt seconds (clamped to 0.05)
   * @param {object} [input] Input.poll() frame; partial/missing fields are neutral.
   */
  update(dt, input) {
    const step = Number.isFinite(dt) ? clamp(dt, 0, MAX_DT) : 0;
    const inp = this._readInput(input);
    if (this.phase === 'menu') {
      this._updateMenu(step, inp);
      return;
    }
    if (this.phase !== 'playing') return;

    this.time += step;
    this._updateAim(inp);

    if (this.subtitle && this.time >= this.subtitle.until) this.subtitle = null;

    // --- Player: movement, aim, weapons, abilities, interaction ---
    this._updatePlayer(step, inp);
    if (this.phase !== 'playing') { this._recomputeCounts(); return; }

    // --- Wave scheduling / lull between upgrade and next wave ---
    if (this._lullTimer > 0) {
      this._lullTimer -= step;
      if (this._lullTimer <= 0) {
        this._lullTimer = 0;
        const next = this._pendingWaveIndex;
        this._pendingWaveIndex = -1;
        if (next > this.waveIndex && next < WAVES.length) this._beginWave(next);
      }
    } else if (this.wave) {
      this.waveTime += step;
      this.waveElapsed += step;
      this._processSpawns();
    }

    // --- Flare lifetime ---
    if (this.flare) {
      this.flare.timeLeft -= step;
      if (this.flare.timeLeft <= 0) {
        this.flare.timeLeft = 0;
        this.flare = null;
      }
    }

    // --- Orbital strike countdown ---
    if (this.strike && this.strike.active) {
      this.strike.timer -= step;
      if (this.strike.timer <= 0) this._detonateStrike();
    }

    // --- Squad AI + downed timers ---
    this._updateSquad(step);
    if (this.phase !== 'playing') { this._recomputeCounts(); return; }

    // --- Infected AI (may call damageSurvivor / damageWall / chooseTarget) ---
    this._updateInfected(step);
    if (this.phase !== 'playing') { this._recomputeCounts(); return; }

    // --- Soft collision / separation, corpses, combo timer, flashes ---
    this._separate();
    this._updateMisc(step);

    // --- Wave clear? ---
    if (this.phase === 'playing') this._checkWaveClear();
    this._recomputeCounts();
  }

  _readInput(input) {
    if (!input || typeof input !== 'object') {
      return {
        moveX: 0, moveY: 0, hasAim: false, aimX: 0, aimY: 0, firing: false, sprint: false,
        interact: false, shove: false, reload: false, lure: false, strike: false, weaponSlot: null,
      };
    }
    let mx = Number.isFinite(input.moveX) ? input.moveX : 0;
    let my = Number.isFinite(input.moveY) ? input.moveY : 0;
    mx = clamp(mx, -1, 1);
    my = clamp(my, -1, 1);
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }
    const hasAim = Number.isFinite(input.aimX) && Number.isFinite(input.aimY);
    const slot = input.weaponSlot === 1 || input.weaponSlot === 2 ? input.weaponSlot : null;
    return {
      moveX: mx,
      moveY: my,
      hasAim,
      aimX: hasAim ? input.aimX : 0,
      aimY: hasAim ? input.aimY : 0,
      firing: !!input.firing,
      sprint: !!input.sprint,
      interact: !!input.interact,
      shove: !!input.shove,
      reload: !!input.reload,
      lure: !!input.lure,
      strike: !!input.strike,
      weaponSlot: slot,
    };
  }

  _updateAim(inp) {
    const p = this.player;
    if (inp.hasAim) {
      this.aimX = clamp(inp.aimX, 0, num(WORLD?.w, W.w));
      this.aimY = clamp(inp.aimY, 0, num(WORLD?.h, W.h));
    } else if (p) {
      this.aimX = p.x + Math.cos(p.angle || 0) * 160;
      this.aimY = p.y + Math.sin(p.angle || 0) * 160;
    }
  }

  _updateMenu(dt, inp) {
    this.menuTime = (this.menuTime || 0) + dt;
    this._updateAim(inp);
    const list = this.infected;
    for (let i = 0; i < list.length; i++) {
      const inf = list[i];
      if (!inf) continue;
      if (inf.dead) continue;
      if (inf.demo !== true) inf.demo = true;
      updateInfected(inf, dt, this);
    }
    // Drop anything the AI marked dead while in menu (no events, no scoring).
    for (let i = list.length - 1; i >= 0; i--) {
      const inf = list[i];
      if (!inf || inf.dead) list.splice(i, 1);
    }
    this._updateCorpses(dt);
    this._recomputeCounts();
  }

  // =========================================================================
  // Player
  // =========================================================================

  _updatePlayer(dt, inp) {
    const p = this.player;
    const w = num(WORLD?.w, W.w);
    const h = num(WORLD?.h, W.h);
    const wallY = num(WORLD?.wallY, W.wallY);
    const wallH = num(WORLD?.wallH, W.wallH);
    const minX = num(WORLD?.playerMinX, W.playerMinX);
    const maxX = num(WORLD?.playerMaxX, W.playerMaxX);
    const minY = Math.max(num(WORLD?.playerMinY, W.playerMinY), wallY + wallH / 2 + p.radius + 8);
    const maxY = num(WORLD?.playerMaxY, W.playerMaxY);

    // Timers / flashes.
    p.cooldown = Math.max(0, p.cooldown - dt);
    p.shoveCooldown = Math.max(0, p.shoveCooldown - dt);
    p.invuln = Math.max(0, p.invuln - dt);
    p.hurtFlash = Math.max(0, p.hurtFlash - dt * 2.6);
    p.muzzleFlash = Math.max(0, p.muzzleFlash - dt);
    if (p.strikeCooldown > 0) {
      p.strikeCooldown = Math.max(0, p.strikeCooldown - dt);
    }
    // Lure cooldown / charge recharge.
    if (p.lureCooldown > 0) {
      p.lureCooldown = Math.max(0, p.lureCooldown - dt);
      if (p.lureCooldown <= 0) {
        const maxC = Math.max(1, p.lureMaxCharges || 1);
        if (p.lureCharges < maxC) {
          p.lureCharges += 1;
          if (p.lureCharges < maxC) p.lureCooldown = p.lureCooldownMax;
        }
      }
    }

    if (!p.alive) {
      p.moving = false;
      p.sprinting = false;
      p.vx = 0;
      p.vy = 0;
      p.interact = null;
      return;
    }

    // --- Movement (WASD + Shift sprint) ---
    const speed = num(PLAYER?.speed, P.speed);
    const sprintMult = Math.max(1, num(PLAYER?.sprintMult, P.sprintMult));
    p.sprinting = !!inp.sprint && (inp.moveX !== 0 || inp.moveY !== 0);
    const v = speed * (p.sprinting ? sprintMult : 1);
    const oldX = p.x;
    const oldY = p.y;
    p.x += inp.moveX * v * dt;
    p.y += inp.moveY * v * dt;
    p.x = clamp(p.x, minX, maxX);
    p.y = clamp(p.y, minY, maxY);
    p.vx = dt > 0 ? (p.x - oldX) / dt : 0;
    p.vy = dt > 0 ? (p.y - oldY) / dt : 0;
    p.moving = Math.abs(p.vx) + Math.abs(p.vy) > 1;
    if (p.moving) p.walkPhase = ((p.walkPhase || 0) + dt * (p.sprinting ? 2.1 : 1.55)) % 1000;

    // --- Aim angle smoothing toward cursor world position ---
    const adx = this.aimX - p.x;
    const ady = this.aimY - p.y;
    if (Math.abs(adx) + Math.abs(ady) > 1e-4) {
      const targetAngle = Math.atan2(ady, adx);
      p.angle = approachAngle(p.angle, targetAngle, AIM_TURN_RATE * dt);
    }

    // --- Weapon switch (1/2) ---
    if (inp.weaponSlot !== null) {
      const idx = p.weapons.findIndex((wp) => wp && wp.slot === inp.weaponSlot);
      const nextIdx = idx >= 0 ? idx : inp.weaponSlot - 1;
      if (nextIdx >= 0 && nextIdx < p.weapons.length && nextIdx !== p.weaponIndex) {
        if (p.reloading) this._cancelPlayerReload();
        p.weaponIndex = nextIdx;
        p.weaponId = p.weapons[p.weaponIndex].id;
        // Drawing a weapon takes a beat: no instant swap-and-fire for at least WEAPON_SWITCH_LOCKOUT.
        if (p.cooldown < WEAPON_SWITCH_LOCKOUT) p.cooldown = WEAPON_SWITCH_LOCKOUT;
        this.events.emit('weapon_switch', { weapon: p.weaponId });
      }
    }

    // --- Reload timer ---
    if (p.reloading) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) this._finishPlayerReload();
    }

    // --- Manual reload ---
    const weapon = p.weapons[p.weaponIndex];
    if (inp.reload && weapon && !p.reloading && weapon.ammo < weapon.mag) {
      this._startPlayerReload();
    }

    // --- Firing (held) ---
    if (inp.firing) this._tryFirePlayer();

    // --- Abilities ---
    if (inp.shove) this._tryShove();
    if (inp.lure) this._tryLure();
    if (inp.strike) this._tryStrike();

    // --- Hold E: revive > repair ---
    this._updateInteract(dt, inp);
  }

  _startPlayerReload() {
    const p = this.player;
    const w = p.weapons[p.weaponIndex];
    if (!w || p.reloading || w.ammo >= w.mag) return false;
    p.reloading = true;
    p.reloadDuration = Math.max(0.05, w.reload || 1);
    p.reloadTimer = p.reloadDuration;
    this.events.emit('reload_start', { from: 'player', weapon: w.id });
    return true;
  }

  _finishPlayerReload() {
    const p = this.player;
    const w = p.weapons[p.weaponIndex];
    p.reloading = false;
    p.reloadTimer = 0;
    p.reloadDuration = 0;
    if (w) w.ammo = w.mag;
    this.events.emit('reload_end', { from: 'player', weapon: w ? w.id : p.weaponId });
  }

  _cancelPlayerReload() {
    const p = this.player;
    if (!p.reloading) return;
    const w = p.weapons[p.weaponIndex];
    p.reloading = false;
    p.reloadTimer = 0;
    p.reloadDuration = 0;
    this.events.emit('reload_end', { from: 'player', weapon: w ? w.id : p.weaponId, cancelled: true });
  }

  _dryfire(from) {
    const key = from === 'squad' ? 'squad' : 'player';
    const last = this._dryfireAt.get(key);
    if (last !== undefined && this.time - last < DRYFIRE_INTERVAL) return;
    this._dryfireAt.set(key, this.time);
    this.events.emit('dryfire', { from: key });
  }

  _tryFirePlayer() {
    const p = this.player;
    if (!p.alive) return false;
    if (p.reloading) {
      this._dryfire('player');
      return false;
    }
    if (p.cooldown > 0) return false;
    const w = p.weapons[p.weaponIndex];
    if (!w) return false;
    if (w.ammo <= 0) {
      this._dryfire('player');
      this._startPlayerReload();
      return false;
    }
    p.cooldown = 1 / Math.max(0.05, w.fireRate || 1);
    w.ammo = Math.max(0, w.ammo - 1);
    p.muzzleFlash = 0.055;
    this._fireHitscan(p, w, { from: 'player', angle: p.angle });
    return true;
  }

  // =========================================================================
  // Hitscan & damage
  // =========================================================================

  _hitRadius(inf) {
    return Math.max(4, (inf.radius || 12) * (inf.scale || 1) * 1.1);
  }

  _falloff(w, d) {
    const rangeLen = Math.max(1, w.range || 1);
    const fs = clamp(num(w.falloffStart, rangeLen), 0, rangeLen);
    const fmin = clamp(num(w.falloffMin, 1), 0, 1);
    if (d <= fs) return 1;
    const t = clamp((d - fs) / Math.max(1e-6, rangeLen - fs), 0, 1);
    return lerp(1, fmin, t);
  }

  _isStalkerOrBrute(inf) {
    return !!(inf && (inf.type === 'stalker' || inf.type === 'brute' || inf.isBrute || inf.spec?.ai === 'stalker' || inf.spec?.ai === 'brute'));
  }

  /** True for wall smashers (brute archetype / any spec with wallDamage > 0). */
  _isBruteLike(inf) {
    return !!(inf && (inf.isBrute === true || inf.type === 'brute' || inf.spec?.ai === 'brute' || num(inf.spec?.wallDamage, 0) > 0));
  }

  /**
   * Shared hitscan for player + squad.
   * Emits `shot` (with all pellet rays), then `hit` / `kill` events in pellet order.
   */
  _fireHitscan(shooter, weapon, opts = {}) {
    const from = opts.from || (shooter.isPlayer ? 'player' : 'squad');
    const angle0 = Number.isFinite(opts.angle) ? opts.angle : (shooter.angle || 0);
    const muzzleDist = from === 'player' ? MUZZLE_PLAYER : MUZZLE_SQUAD;
    const mx = shooter.x + Math.cos(angle0) * muzzleDist;
    const my = shooter.y + Math.sin(angle0) * muzzleDist;
    const pellets = Math.max(1, Math.round(num(weapon.pellets, 1)));
    const rangeLen = Math.max(1, num(weapon.range, 600));
    const spread = Math.max(0, num(weapon.spread, 0));
    const aimError = Math.max(0, num(opts.aimError, 0));
    const aimOffset = aimError > 0 ? (this.rng() * 2 - 1) * aimError : 0;
    const knockMult = num(opts.knockMult, 1);
    const staggerBase = num(opts.stagger, weapon.heavy ? 0.34 : 0.12);
    const rays = [];
    const pending = [];
    let primaryApplied = false;

    for (let i = 0; i < pellets; i++) {
      const a = angle0 + aimOffset + (spread > 0 ? (this.rng() * 2 - 1) * spread : 0);
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      const ex = mx + dx * rangeLen;
      const ey = my + dy * rangeLen;
      let best = null;
      let bestT = Infinity;
      let hitX = 0;
      let hitY = 0;
      if (this.infected.length) {
        for (let k = 0; k < this.infected.length; k++) {
          const inf = this.infected[k];
          if (!inf || inf.dead || inf.hp <= 0) continue;
          const hr = this._hitRadius(inf);
          const res = segCircle(mx, my, ex, ey, inf.x, inf.y, hr);
          if (res.dist <= hr && res.t < bestT) {
            bestT = res.t;
            best = inf;
            hitX = res.x;
            hitY = res.y;
          }
        }
      }
      if (best) {
        rays.push({ x0: mx, y0: my, x1: hitX, y1: hitY });
        const d = bestT * rangeLen;
        const fall = this._falloff(weapon, d);
        const dmg = Math.max(0, num(weapon.damage, 0)) * fall;
        const kb = Math.max(0, num(weapon.knockback, 0)) * knockMult * (primaryApplied ? 0.25 : 1);
        primaryApplied = true;
        this._applyHit(best, dmg, {
          from,
          killedBy: from,
          heavy: !!weapon.heavy || !!best.isBrute,
          knockX: dx * kb,
          knockY: dy * kb,
          knockDirX: dx,
          knockDirY: dy,
          stagger: staggerBase,
          hitX,
          hitY,
          killAngle: a,
          weapon: weapon.id,
        }, pending);
      } else {
        rays.push({ x0: mx, y0: my, x1: ex, y1: ey });
      }
    }

    this.events.emit('shot', {
      from,
      x: mx,
      y: my,
      angle: angle0,
      weapon: weapon.id,
      rays,
      pellets,
    });
    this._emitQueued(pending);
  }

  _emitQueued(queue) {
    for (const ev of queue) this.events.emit(ev.type, ev.payload);
  }

  /**
   * Apply one damage instance (hitscan pellet, shove, strike).
   * Returns { killed }. Hit/kill events are pushed onto `queue` when given, else emitted.
   */
  _applyHit(inf, dmg, opts = {}, queue = null) {
    if (!inf || inf.dead || inf._deadHandled || inf.hp <= 0) return { killed: false };
    let amount = Number.isFinite(dmg) ? dmg : 0;
    if (amount <= 0) return { killed: false };

    const from = opts.from || opts.killedBy || 'player';
    const spec = inf.spec || {};
    const bruteLike = this._isBruteLike(inf);
    // Round 2 squad carry nerf: overall squad damage ×0.62, plus ×0.45 armor vs brutes.
    if (from === 'squad') {
      amount *= SQUAD_DAMAGE_MULT;
      if (bruteLike) amount *= SQUAD_BRUTE_DAMAGE_MULT;
    }
    // stalker_breaker: each stack multiplies player damage vs stalkers/brutes by 1.25.
    if (from === 'player' && this.stalkerBreaker && this._isStalkerOrBrute(inf)) {
      amount *= this.stalkerBreakerMult || 1.25;
    }

    // ---- Round 2 brute smash hyper-armor (ROUND2_FIX_PLAN §B.3) ----
    // `heavyStagger` is a one-shot flag for heavy player tools ONLY (shove / orbital strike); infected.js
    // consumes/clears it. Gunfire (`heavy:true` is FX only) never sets it.
    const isHeavyHit = opts.heavyStagger === true;
    const smashing = bruteLike && (inf.state === 'smash' || inf.smashWinding === true);
    const plantedArmor = smashing && !isHeavyHit;
    if (isHeavyHit) inf.heavyStagger = true;

    const kbMult = clamp(num(spec.knockbackMult, bruteLike ? 0.18 : 1), 0, 3);
    let kx = num(opts.knockX, 0);
    let ky = num(opts.knockY, 0);
    if (plantedArmor) {
      // Light hits on a wall-planted smasher: zero horizontal push, ~12% vertical, no stagger.
      kx = 0;
      ky *= PLANTED_BRUTE_KNOCK_MULT;
    }
    if (from === 'squad' && smashing) {
      // Squad fire adds essentially no knock to an armored smasher.
      kx = 0;
      ky *= SQUAD_BRUTE_KNOCK_MULT;
    }
    if (kx !== 0 || ky !== 0) {
      inf.knockVx = num(inf.knockVx, 0) + kx * kbMult;
      inf.knockVy = num(inf.knockVy, 0) + ky * kbMult;
    }
    if (opts.stagger > 0 && !plantedArmor) {
      const resist = clamp(num(spec.staggerResist, bruteLike ? 0.9 : 0), 0, 0.95);
      const st = opts.stagger * (1 - resist);
      if (st > num(inf.staggerTimer, 0)) inf.staggerTimer = st;
    }

    inf.hp -= amount;
    inf.hitFlash = Math.max(num(inf.hitFlash, 0), 0.12);
    inf.lastHitBy = from;

    const killed = inf.hp <= 0;
    if (killed) inf.hp = 0;
    const hitEv = {
      type: 'hit',
      payload: {
        x: num(opts.hitX, inf.x),
        y: num(opts.hitY, inf.y),
        infectedId: inf.id,
        type: inf.type,
        damage: amount,
        killed,
        heavy: !!opts.heavy,
      },
    };
    if (queue) queue.push(hitEv);
    else this.events.emit('hit', hitEv.payload);

    if (killed) {
      const killAngle = Number.isFinite(opts.killAngle)
        ? opts.killAngle
        : (Number.isFinite(opts.knockDirX) && Number.isFinite(opts.knockDirY)
          ? Math.atan2(opts.knockDirY, opts.knockDirX)
          : num(inf.angle, 0));
      const kEv = this._killInfected(inf, opts.killedBy || from, killAngle, opts.weapon);
      if (kEv) {
        if (queue) queue.push(kEv);
        else this.events.emit(kEv.type, kEv.payload);
      }
    }
    return { killed };
  }

  /** GDD §8 kill score: tier base × elite 1.5 × combo (1 + 0.02 × min(combo, 20)). */
  _scoreFor(inf) {
    const tier = Math.round(num(inf.tier ?? inf.spec?.tier, 1));
    const base = TIER_SCORE[tier] ?? TIER_SCORE[1];
    const elite = inf.isElite ? ELITE_SCORE_MULT : 1;
    const comboMult = 1 + COMBO_BONUS_PER_KILL * Math.min(Math.max(0, this.combo), COMBO_BONUS_CAP);
    return Math.round(base * elite * comboMult);
  }

  /**
   * Move a killed infected to corpses, score it and return a kill-event descriptor.
   * `weaponId` (optional) credits the player's weapon kill tally used for stats.weapon.
   */
  _killInfected(inf, killedBy, killAngle, weaponId) {
    if (!inf || inf._deadHandled) return null;
    inf._deadHandled = true;
    inf.dead = true;
    if (inf.hp > 0) inf.hp = 0;
    inf.killedBy = killedBy;
    const idx = this.infected.indexOf(inf);
    if (idx >= 0) this.infected.splice(idx, 1);

    if (this.phase === 'menu') return null;

    this.kills += 1;
    this.combo += 1;
    this.comboTimer = COMBO_WINDOW;
    this.score += this._scoreFor(inf);
    if (killedBy === 'player' && weaponId && this._killsByWeapon && weaponId in this._killsByWeapon) {
      this._killsByWeapon[weaponId] += 1;
    }

    const angle = Number.isFinite(killAngle) ? killAngle : num(inf.angle, 0);
    this._pushCorpse(inf, angle);

    const tier = inf.tier ?? inf.spec?.tier ?? 1;
    return {
      type: 'kill',
      payload: {
        x: inf.x,
        y: inf.y,
        id: inf.id,
        type: inf.type,
        tier,
        angle,
        killedBy,
      },
    };
  }

  _pushCorpse(inf, angle) {
    const corpse = {
      x: inf.x,
      y: inf.y,
      angle,
      type: inf.type,
      rig: inf.rig || null,
      body: inf.body || null,
      scale: num(inf.scale, 1),
      seed: inf.seed,
      t: 0,
      ttl: CORPSE_TTL,
      id: inf.id,
      isElite: !!inf.isElite,
      isBrute: !!inf.isBrute,
      tier: inf.tier ?? inf.spec?.tier ?? 1,
      killedBy: inf.killedBy || 'player',
    };
    this.corpses.push(corpse);
    while (this.corpses.length > CORPSE_CAP) this.corpses.shift();
  }

  _updateCorpses(dt) {
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      c.t = num(c.t, 0) + dt;
      if (c.t >= num(c.ttl, CORPSE_TTL)) this.corpses.splice(i, 1);
    }
  }

  // =========================================================================
  // Abilities
  // =========================================================================

  _tryShove() {
    const p = this.player;
    if (!p.alive || p.shoveCooldown > 0) return false;
    p.shoveCooldown = p.shoveCooldownMax;
    this.events.emit('shove', { x: p.x, y: p.y, angle: p.angle });

    const shoveRange = num(PLAYER?.shoveRange, P.shoveRange);
    const halfArc = Math.max(0.05, this.shoveArc) * 0.5;
    const dmgBase = Math.max(0, num(PLAYER?.shoveDamage, P.shoveDamage));
    const knockBase = Math.max(0, num(PLAYER?.shoveKnock, P.shoveKnock)) * this.shoveKnockMult;
    const pending = [];
    const targets = this.infected.slice();
    for (const inf of targets) {
      if (!inf || inf.dead || inf.hp <= 0) continue;
      const dx = inf.x - p.x;
      const dy = inf.y - p.y;
      const d = Math.hypot(dx, dy);
      // Large bodies (e.g. a wall-planted brute whose center is ~92–98 px from the wall line) can still
      // be reached from the south side: effective reach grows with the target's body radius.
      const reach = shoveRange + Math.max(0, num(inf.radius, 14) * num(inf.scale, 1)) * SHOVE_BODY_REACH;
      if (d > reach) continue;
      const ang = d > 1e-6 ? Math.atan2(dy, dx) : p.angle;
      if (Math.abs(angleDiff(ang, p.angle)) > halfArc) continue;
      let nx;
      let ny;
      if (d > 1e-6) { nx = dx / d; ny = dy / d; } else { nx = Math.cos(p.angle); ny = Math.sin(p.angle); }
      this._applyHit(inf, dmgBase, {
        from: 'player',
        killedBy: 'player',
        heavy: true,
        heavyStagger: true, // shove is a heavy tool: cancels a brute's wall smash (ROUND2_FIX_PLAN §B.3)
        knockX: nx * knockBase,
        knockY: ny * knockBase,
        knockDirX: nx,
        knockDirY: ny,
        stagger: 0.6,
        hitX: inf.x,
        hitY: inf.y,
        killAngle: Math.atan2(ny, nx),
      }, pending);
    }
    this._emitQueued(pending);
    return true;
  }

  _tryLure() {
    const p = this.player;
    if (!p.alive) return false;
    if (p.lureCharges <= 0 || p.lureCooldown > 0) return false;
    const w = num(WORLD?.w, W.w);
    const h = num(WORLD?.h, W.h);
    const maxR = Math.max(10, num(PLAYER?.lureRange, P.lureRange));
    let tx = Number.isFinite(this.aimX) ? this.aimX : p.x + Math.cos(p.angle) * 160;
    let ty = Number.isFinite(this.aimY) ? this.aimY : p.y + Math.sin(p.angle) * 160;
    let dx = tx - p.x;
    let dy = ty - p.y;
    let d = Math.hypot(dx, dy);
    if (d > maxR) {
      tx = p.x + (dx / d) * maxR;
      ty = p.y + (dy / d) * maxR;
    } else if (d < 1e-6) {
      tx = p.x + Math.cos(p.angle) * Math.min(maxR, 160);
      ty = p.y + Math.sin(p.angle) * Math.min(maxR, 160);
    }
    tx = clamp(tx, LURE_WORLD_MARGIN, w - LURE_WORLD_MARGIN);
    ty = clamp(ty, LURE_WORLD_MARGIN, h - LURE_WORLD_MARGIN);

    const duration = Math.max(0.1, this.lureDuration);
    this.flare = {
      x: tx,
      y: ty,
      radius: Math.max(1, this.lureRadius),
      timeLeft: duration,
      maxTime: duration,
    };
    p.lureCharges = Math.max(0, p.lureCharges - 1);
    p.lureCooldown = p.lureCooldownMax;
    this.events.emit('flare', { x: tx, y: ty });
    this._say(['radio.flare', 'radio.lure', 'subtitle.flare'], '열 미끼 투척! 저쪽으로 모여.',
      { tone: 'radio', duration: 2.4 }, {});
    return true;
  }

  _tryStrike() {
    const p = this.player;
    if (!p.alive) return false;
    if (this.strike && this.strike.active) return false;
    if (p.strikeCooldown > 0) return false;
    const w = num(WORLD?.w, W.w);
    const h = num(WORLD?.h, W.h);
    const x = clamp(Number.isFinite(this.aimX) ? this.aimX : p.x, STRIKE_MARGIN, w - STRIKE_MARGIN);
    const y = clamp(Number.isFinite(this.aimY) ? this.aimY : p.y, STRIKE_MARGIN, h - STRIKE_MARGIN);
    const delay = Math.max(0.05, num(PLAYER?.strikeDelay, P.strikeDelay));
    const radius = Math.max(10, this.strikeRadius);
    this.strike = { x, y, radius, timer: delay, delay, active: true };
    p.strikeCooldown = p.strikeCooldownMax;
    this.events.emit('strike_warn', { x, y, radius, delay });
    this._say(['radio.orbital', 'radio.strike', 'subtitle.orbital'], '궤도 타격 요청! 그 자리에서 빠져!',
      { tone: 'radio', duration: 2.2 }, {});
    return true;
  }

  _detonateStrike() {
    const s = this.strike;
    if (!s) return;
    const { x, y, radius } = s;
    this.strike = null;
    const dmgBase = Math.max(0, num(PLAYER?.strikeDamage, P.strikeDamage));
    const pending = [];
    const targets = this.infected.slice();
    for (const inf of targets) {
      if (!inf || inf.dead || inf.hp <= 0) continue;
      const dx = inf.x - x;
      const dy = inf.y - y;
      const d = Math.hypot(dx, dy);
      if (d > radius) continue;
      const t = clamp(d / Math.max(1, radius), 0, 1);
      const fall = lerp(1, STRIKE_FALLOFF_MIN, t);
      let nx;
      let ny;
      if (d > 1e-6) { nx = dx / d; ny = dy / d; } else { nx = Math.cos(num(inf.angle, 0)); ny = Math.sin(num(inf.angle, 0)); }
      const kb = STRIKE_KNOCKBACK * fall;
      this._applyHit(inf, dmgBase * fall, {
        from: 'player',
        killedBy: 'strike',
        heavy: true,
        heavyStagger: true, // orbital strike is heavy: cancels a brute's wall smash
        knockX: nx * kb,
        knockY: ny * kb,
        knockDirX: nx,
        knockDirY: ny,
        stagger: 0.95,
        hitX: inf.x,
        hitY: inf.y,
        killAngle: Math.atan2(ny, nx),
      }, pending);
    }
    this.events.emit('strike_boom', { x, y, radius });
    this._emitQueued(pending);
    this._say(['radio.orbitalBoom', 'radio.strikeBoom', 'subtitle.orbitalBoom'], '명중. 뼈까지 익었겠지.',
      { tone: 'radio', duration: 2.6 }, {});
  }

  // =========================================================================
  // Interaction (hold E): revive > wall repair
  // =========================================================================

  _updateInteract(dt, inp) {
    const p = this.player;
    if (!p.alive) {
      p.interact = null;
      this._clearReviveProgress(null);
      return;
    }
    if (!inp.interact) {
      p.interact = null;
      this._clearReviveProgress(null);
      return;
    }

    // 1) Nearest downed squadmate within REVIVE_RANGE.
    let reviveTarget = null;
    let bestD = REVIVE_RANGE;
    for (const s of this.squad) {
      if (!s || s.state !== 'downed') continue;
      const d = dist(p.x, p.y, s.x, s.y);
      if (d <= bestD) {
        bestD = d;
        reviveTarget = s;
      }
    }
    if (reviveTarget) {
      this._clearReviveProgress(reviveTarget);
      const reviveTime = Math.max(0.1, num(PLAYER?.reviveTime, P.reviveTime) * this.reviveTimeMult);
      reviveTarget.reviveProgress = clamp(num(reviveTarget.reviveProgress, 0) + dt / reviveTime, 0, 1);
      if (reviveTarget.reviveProgress >= 1) {
        this._reviveSquad(reviveTarget);
        p.interact = null;
        return;
      }
      p.interact = {
        type: 'revive',
        target: reviveTarget,
        progress: reviveTarget.reviveProgress,
        x: reviveTarget.x,
        y: reviveTarget.y,
      };
      return;
    }
    this._clearReviveProgress(null);

    // 2) Nearest damaged wall segment in reach on the south side.
    const seg = this._findRepairSegment(p);
    if (seg) {
      const rate = Math.max(0, num(PLAYER?.repairRate, P.repairRate) * this.repairRateMult);
      this._healWallSegment(seg, rate * dt, { emitFull: true, emitReseal: true });
      seg.repairFlash = 1;
      if (seg.hp >= seg.maxHp - 1e-6) {
        seg.hp = seg.maxHp;
        p.interact = null;
        this._recomputeWallIntegrity();
        return;
      }
      // Progress: fraction toward the next meaningful threshold.
      // Breached & below 25% -> fills toward the reseal threshold; otherwise raw hp fraction.
      const progress = seg.breached
        ? clamp(seg.hp / (seg.maxHp * 0.25), 0, 1)
        : clamp(seg.hp / seg.maxHp, 0, 1);
      const wallY = num(WORLD?.wallY, W.wallY);
      p.interact = {
        type: 'repair',
        target: seg,
        progress,
        x: clamp(p.x, seg.x0, seg.x1),
        y: wallY + 20,
      };
      return;
    }
    p.interact = null;
  }

  _clearReviveProgress(except) {
    for (const s of this.squad) {
      if (!s || s === except) continue;
      if (s.reviveProgress) s.reviveProgress = 0;
    }
  }

  _findRepairSegment(p) {
    const wallY = num(WORLD?.wallY, W.wallY);
    const wallH = num(WORLD?.wallH, W.wallH);
    const southFace = wallY + wallH / 2;
    const range = Math.max(1, num(PLAYER?.repairRange, P.repairRange));
    if (p.y < southFace) return null;
    let best = null;
    let bestScore = Infinity;
    for (const seg of this.wall) {
      if (!seg || seg.hp >= seg.maxHp - 1e-4) continue;
      const dx = p.x < seg.x0 ? seg.x0 - p.x : (p.x > seg.x1 ? p.x - seg.x1 : 0);
      if (dx > 20) continue;
      const dy = Math.max(0, p.y - southFace);
      const d = Math.hypot(dx, dy);
      if (d > range) continue;
      const center = (seg.x0 + seg.x1) / 2;
      const score = d + Math.abs(p.x - center) * 0.01;
      if (score < bestScore) {
        bestScore = score;
        best = seg;
      }
    }
    return best;
  }

  _healWallSegment(seg, amount, opts = {}) {
    if (!seg || !(amount > 0)) return { healed: 0, resealed: false, filled: false };
    const emitFull = opts.emitFull !== false;
    const emitReseal = opts.emitReseal !== false;
    const before = seg.hp;
    seg.hp = clamp(seg.hp + amount, 0, seg.maxHp);
    let resealed = false;
    let filled = false;
    const threshold = seg.maxHp * 0.25;
    if (seg.breached && seg.hp >= threshold) {
      seg.breached = false;
      resealed = true;
      if (emitReseal) this.events.emit('wall_repaired', { segment: seg.index });
    }
    if (before < seg.maxHp - 1e-6 && seg.hp >= seg.maxHp - 1e-6) {
      filled = true;
      if (emitFull) this.events.emit('wall_repaired', { segment: seg.index });
    }
    this._recomputeWallIntegrity();
    return { healed: seg.hp - before, resealed, filled };
  }

  _reviveSquad(s) {
    const reviveHp = clamp(num(PLAYER?.reviveHp, P.reviveHp), 0.05, 1);
    s.state = 'active';
    s.hp = Math.max(1, s.maxHp * reviveHp);
    s.downedTimer = 0;
    s.reviveProgress = 0;
    s.reloadTimer = 0;
    s.reloading = false;
    s.reloadDuration = 0;
    s.cooldown = 0.4;
    s.burstLeft = 0;
    s.targetId = null;
    s.muzzleFlash = 0;
    s.hitFlash = 0;
    s.angle = -Math.PI / 2;
    this.events.emit('squad_revived', { id: s.id, name: s.name, x: s.x, y: s.y });
    this._say(['radio.squadRevived', 'radio.squad_revived', 'radio.revive', 'squadRevived', 'subtitle.squadRevived'],
      `${s.name} 복귀 완료. 방어선 유지.`, { tone: 'radio', duration: 3 }, { name: s.name });
  }

  // =========================================================================
  // Squad AI
  // =========================================================================

  _startSquadReload(s) {
    if (!s || s.reloading || s.state !== 'active') return;
    const w = s.weapon;
    if (!w) return;
    s.reloading = true;
    s.reloadDuration = Math.max(0.2, w.reload || 2.6);
    s.reloadTimer = s.reloadDuration;
    s.burstLeft = 0;
    this.events.emit('reload_start', { from: 'squad', id: s.id, weapon: w.id });
  }

  _finishSquadReload(s) {
    s.reloading = false;
    s.reloadTimer = 0;
    s.reloadDuration = 0;
    if (s.weapon) s.weapon.ammo = s.weapon.mag;
    this.events.emit('reload_end', { from: 'squad', id: s.id, weapon: s.weapon ? s.weapon.id : s.weaponId });
  }

  _cancelSquadReload(s, emit = true) {
    if (!s || !s.reloading) return;
    s.reloading = false;
    s.reloadTimer = 0;
    s.reloadDuration = 0;
    if (emit) this.events.emit('reload_end', { from: 'squad', id: s.id, weapon: s.weapon ? s.weapon.id : s.weaponId, cancelled: true });
  }

  _updateSquad(dt) {
    const wallY = num(WORLD?.wallY, W.wallY);
    for (const s of this.squad) {
      if (!s) continue;
      s.muzzleFlash = Math.max(0, num(s.muzzleFlash, 0) - dt);
      s.hitFlash = Math.max(0, num(s.hitFlash, 0) - dt);
      s.cooldown = Math.max(0, num(s.cooldown, 0) - dt);

      if (s.state === 'dead') {
        s.moving = false;
        s.vx = 0;
        s.vy = 0;
        s.targetId = null;
        continue;
      }
      if (s.state === 'downed') {
        s.moving = false;
        s.vx = 0;
        s.vy = 0;
        s.targetId = null;
        s.burstLeft = 0;
        if (s.reloading) this._cancelSquadReload(s, true);
        s.downedTimer = Math.max(0, num(s.downedTimer, 0) - dt);
        if (s.downedTimer <= 0) {
          s.downedTimer = 0;
          s.reviveProgress = 0;
          s.state = 'dead';
          if (s.hp > 0) s.hp = 0;
          this.events.emit('squad_dead', { id: s.id, name: s.name, x: s.x, y: s.y });
          this._say(['radio.squadDead', 'radio.squad_dead', 'radio.dead', 'squadDead', 'subtitle.squadDead'],
            `${s.name} 사망.`, { tone: 'alert', duration: 3 }, { name: s.name });
          if (this.squad.every((m) => m && m.state === 'dead')) {
            this._finish('defeat', 'squad_lost');
            return;
          }
        }
        continue;
      }

      // --- Active squadmate ---
      if (s.reloading) {
        s.reloadTimer -= dt;
        if (s.reloadTimer <= 0) this._finishSquadReload(s);
      }

      // Positioning: hold anchor, fall back along wall from threats/breaches.
      this._moveSquad(s, dt, wallY);

      // Target acquisition.
      const target = this._pickSquadTarget(s);
      if (target) {
        if (s.targetId !== target.id) {
          s.targetId = target.id;
          s.burstLeft = 0;
        }
        const desired = Math.atan2(target.y - s.y, target.x - s.x);
        s.angle = approachAngle(s.angle, desired, 9 * dt);
        s.targetX = target.x;
        s.targetY = target.y;

        if (!s.reloading && s.weapon) {
          if (s.weapon.ammo <= 0) {
            this._startSquadReload(s);
          } else if (s.cooldown <= 0 && Math.abs(angleDiff(s.angle, desired)) <= 0.12) {
            this._squadFire(s, target);
          }
        }
      } else {
        s.targetId = null;
        s.burstLeft = 0;
        s.angle = approachAngle(s.angle, -Math.PI / 2, 4 * dt);
      }
    }
  }

  _segmentAt(x) {
    if (!this.wall.length) return null;
    for (const seg of this.wall) {
      if (x >= seg.x0 && x <= seg.x1) return seg;
    }
    return x < this.wall[0].x0 ? this.wall[0] : this.wall[this.wall.length - 1];
  }

  _moveSquad(s, dt, wallY) {
    const minX = num(WORLD?.playerMinX, W.playerMinX) + 20;
    const maxX = num(WORLD?.playerMaxX, W.playerMaxX) - 20;
    const minY = Math.max(wallY + 62, 604);
    let desiredX = s.anchorX;
    let desiredY = s.anchorY;

    // Nearest south-side infected threatening this squadmate or its anchor.
    // Measured against the anchor too so a threat sitting on the anchor doesn't cause
    // the squad to oscillate between "flee" and "return home".
    let threat = null;
    let threatD = Infinity;
    for (const inf of this.infected) {
      if (!inf || inf.dead) continue;
      if (inf.side !== 'south' && inf.y <= wallY) continue;
      const dSelf = Math.hypot(inf.x - s.x, inf.y - s.y);
      const dHome = Math.hypot(inf.x - s.anchorX, inf.y - s.anchorY);
      const d = Math.min(dSelf, dHome);
      if (d < threatD) {
        threatD = d;
        threat = inf;
      }
    }
    const threatened = !!threat && threatD < 140;
    const homeSeg = this._segmentAt(s.anchorX);
    const homeBreached = !!(homeSeg && homeSeg.breached);

    if (threatened) {
      // Latch a stable fallback spot 150px along the wall, away from the threat relative to home.
      let dir;
      if (threat.x < s.anchorX - 1) dir = 1;
      else if (threat.x > s.anchorX + 1) dir = -1;
      else dir = s.anchorX < (minX + maxX) / 2 ? 1 : -1;
      desiredX = clamp(s.anchorX + dir * 150, minX, maxX);
      desiredY = clamp(s.anchorY + 40, minY, 700);
    } else if (homeBreached) {
      let target = null;
      let bd = Infinity;
      for (const seg of this.wall) {
        if (!seg || seg.breached) continue;
        const cx = (seg.x0 + seg.x1) / 2;
        const d = Math.abs(cx - s.anchorX);
        if (d < bd) { bd = d; target = seg; }
      }
      if (target) {
        desiredX = (target.x0 + target.x1) / 2;
        desiredY = clamp(s.anchorY + 16, minY, 675);
      } else {
        desiredX = s.anchorX;
        desiredY = clamp(s.anchorY + 80, 690, 750);
      }
    }
    desiredX = clamp(desiredX, minX, maxX);
    desiredY = clamp(desiredY, minY, 780);

    const dx = desiredX - s.x;
    const dy = desiredY - s.y;
    const d = Math.hypot(dx, dy);
    if (d > 2) {
      const speed = 115;
      const step = Math.min(d, speed * dt);
      s.x += (dx / d) * step;
      s.y += (dy / d) * step;
      s.vx = (dx / d) * speed;
      s.vy = (dy / d) * speed;
      s.moving = true;
      s.walkPhase = ((s.walkPhase || 0) + dt * 1.55) % 1000;
    } else {
      s.vx = 0;
      s.vy = 0;
      s.moving = false;
    }
    s.x = clamp(s.x, 190, num(WORLD?.w, W.w) - 190);
    s.y = clamp(s.y, minY, 790);
  }

  _pickSquadTarget(s) {
    const w = s.weapon;
    if (!w) return null;
    const rangeLen = SQUAD_RANGE[w.id] ?? Math.min(520, w.range || 500);
    let best = null;
    let bestScore = -Infinity;
    const survivors = this.survivorsForThreat();
    for (const inf of this.infected) {
      if (!inf || inf.dead || inf.hp <= 0) continue;
      const dx = inf.x - s.x;
      const dy = inf.y - s.y;
      const d = Math.hypot(dx, dy);
      if (d > rangeLen + this._hitRadius(inf) * 0.5) continue;
      let score = 600 - d * 0.55;
      if (inf.state === 'climb' || inf.state === 'cross') score += 420;
      if (inf.state === 'smash') score += 560;
      if (inf.state === 'attack') score += 320;
      if (inf.isBrute || inf.type === 'brute') score += 240;
      if (inf.isElite) score += 60;
      if (inf.side === 'south') score += 180;
      let minSurv = Infinity;
      for (const sv of survivors) {
        const dd = Math.hypot(inf.x - sv.x, inf.y - sv.y);
        if (dd < minSurv) minSurv = dd;
      }
      if (minSurv < 170) score += (170 - minSurv) * 1.6;
      for (const sq of this.squad) {
        if (sq && sq.state === 'downed' && Math.hypot(inf.x - sq.x, inf.y - sq.y) < 150) {
          score += 220;
          break;
        }
      }
      if (inf.hp <= 28) score += 70;
      if (s.targetId === inf.id) score += 45;
      if (score > bestScore) {
        bestScore = score;
        best = inf;
      }
    }
    return best;
  }

  _squadFire(s, target) {
    const w = s.weapon;
    if (!w) return;
    if (w.ammo <= 0) {
      this._startSquadReload(s);
      return;
    }
    // Urgent rescue fire: target is already in melee with (or right on top of) ANY living survivor.
    let urgent = false;
    if (target && SQUAD_URGENT_RADIUS > 0) {
      if (target.state === 'attack') urgent = true;
      else {
        const r2 = SQUAD_URGENT_RADIUS * SQUAD_URGENT_RADIUS;
        for (const sv of this.getSurvivors()) {
          if (!sv || sv.state === 'dead') continue;
          if (dist2(target.x, target.y, sv.x, sv.y) <= r2) { urgent = true; break; }
        }
      }
    }
    const role = w.id;
    const fireRate = Math.max(0.05, num(w.fireRate, 2));
    const minInterval = 1 / fireRate; // never faster than config fire rate
    const mult = Math.max(0.2, this.squadFireMult || 1);
    let delay;
    if (role === 'carbine') {
      const cad = SQUAD_CADENCE.carbine;
      if (s.burstLeft <= 0) s.burstLeft = SQUAD_BURST;
      s.burstLeft -= 1;
      if (s.burstLeft > 0) {
        delay = Math.max(cad.burstGap, minInterval) / mult;
      } else {
        delay = (cad.pauseMin + this.rng() * (cad.pauseMax - cad.pauseMin)) / mult;
      }
    } else if (role === 'shotgun') {
      const cad = SQUAD_CADENCE.shotgun;
      delay = (Math.max(cad.delayMin, minInterval) + this.rng() * cad.jitter) / mult;
    } else {
      const cad = SQUAD_CADENCE.rifle;
      delay = (Math.max(cad.delayMin, minInterval) + this.rng() * cad.jitter) / mult;
    }
    if (urgent) delay *= SQUAD_URGENT_CADENCE;
    s.cooldown = delay;
    w.ammo = Math.max(0, w.ammo - 1);
    s.muzzleFlash = 0.055;
    const err = SQUAD_AIM_ERROR[role] ?? 0.08;
    this._fireHitscan(s, w, {
      from: 'squad',
      angle: s.angle,
      aimError: err,
      knockMult: SQUAD_KNOCK_MULT,
      stagger: role === 'shotgun' ? SQUAD_STAGGER_SHOTGUN : SQUAD_STAGGER_CARBINE,
    });
    if (w.ammo <= 0) this._startSquadReload(s);
  }

  // =========================================================================
  // Infected AI integration + services for infected.js (§9a)
  // =========================================================================

  _updateInfected(dt) {
    const list = this.infected;
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const inf = list[i];
      if (!inf) continue;
      if (inf.dead) continue;
      if (inf.demo) continue;
      updateInfected(inf, dt, this);
      if (this.phase !== 'playing') break;
    }
    // Defensive: remove anything the AI marked dead without going through _killInfected.
    if (this.phase === 'playing') {
      for (let i = list.length - 1; i >= 0; i--) {
        const inf = list[i];
        if (!inf) { list.splice(i, 1); continue; }
        if (!inf._deadHandled && (inf.dead || inf.hp <= 0)) {
          const ev = this._killInfected(inf, inf.killedBy || 'player', num(inf.angle, 0));
          if (ev) this.events.emit(ev.type, ev.payload);
        }
      }
    }
  }

  /** All survivors (player first). Safe to call anytime; always returns array. */
  getSurvivors() {
    const out = [];
    if (this.player) out.push(this.player);
    for (const s of this.squad) if (s) out.push(s);
    return out;
  }

  /** Internal: active survivors only (for squad threat scoring). */
  survivorsForThreat() {
    const out = [];
    if (this.player && this.player.state === 'active') out.push(this.player);
    for (const s of this.squad) if (s && s.state === 'active') out.push(s);
    return out;
  }

  /**
   * Infected target selection. Never returns null.
   * @returns {{kind:'survivor'|'downed'|'flare', ref:object}}
   */
  chooseTarget(inf) {
    const p = this.player;
    const flare = this.flare;
    const flareActive = !!(flare && flare.timeLeft > 0);
    const bruteLike = !!(inf && (inf.isBrute || inf.type === 'brute' || inf.spec?.ai === 'brute'));
    if (inf && flareActive && !bruteLike) {
      const r = Math.max(0, num(flare.radius, 0));
      if (dist2(inf.x, inf.y, flare.x, flare.y) <= r * r) {
        return { kind: 'flare', ref: flare };
      }
    }

    const playerActive = !!(p && p.state !== 'dead' && p.alive !== false && num(p.hp, 1) > 0);
    const ai = inf?.spec?.ai || (inf?.type === 'brute' ? 'brute' : inf?.type === 'stalker' ? 'stalker' : 'direct');
    const prefer = inf?.spec?.prefer || (ai === 'stalker' ? 'downed' : 'nearest');

    if (inf && (ai === 'stalker' || prefer === 'downed')) {
      let best = null;
      let bestD = 400;
      for (const s of this.squad) {
        if (!s || s.state !== 'downed') continue;
        const d = dist(inf.x, inf.y, s.x, s.y);
        if (d <= bestD) { bestD = d; best = s; }
      }
      if (best) return { kind: 'downed', ref: best };
      if (playerActive) return { kind: 'survivor', ref: p };
    } else if (inf && prefer === 'player' && playerActive) {
      return { kind: 'survivor', ref: p };
    }

    // Nearest active survivor (player + active squad).
    let best = null;
    let bestD = Infinity;
    if (playerActive) {
      best = p;
      bestD = inf ? dist2(inf.x, inf.y, p.x, p.y) : 0;
    }
    for (const s of this.squad) {
      if (!s || s.state !== 'active') continue;
      if (!inf) {
        if (!best) best = s;
        continue;
      }
      const d = dist2(inf.x, inf.y, s.x, s.y);
      if (d < bestD) { bestD = d; best = s; }
    }
    if (best) return { kind: 'survivor', ref: best };
    return { kind: 'survivor', ref: p };
  }

  /**
   * Apply damage to the player or a squad member.
   * Called by infected AI. Safe if target is already downed/dead or phase isn't 'playing'.
   * @returns {boolean} whether damage was applied
   */
  damageSurvivor(survivor, amount, inf) {
    if (this.phase !== 'playing') return false;
    if (!survivor) return false;
    let dmg = Number.isFinite(amount) && amount > 0 ? amount : 0;
    if (dmg <= 0) return false;
    if (inf && inf.isElite) dmg *= ELITE_DAMAGE_MULT;

    if (survivor === this.player || survivor.isPlayer) {
      const p = this.player;
      if (!p.alive || p.state === 'dead') return false;
      if (p.invuln > 0) return false;
      p.hp = Math.max(0, p.hp - dmg);
      p.invuln = Math.max(0, num(PLAYER?.invulnTime, P.invulnTime));
      p.hurtFlash = 1;
      this.events.emit('player_hurt', { hp: p.hp, x: p.x, y: p.y });
      this._checkLowHp();
      if (p.hp <= 0) {
        p.hp = 0;
        p.alive = false;
        p.state = 'dead';
        p.interact = null;
        p.reloading = false;
        p.reloadTimer = 0;
        this._finish('defeat', 'player_down');
      }
      return true;
    }

    const s = survivor;
    if (s.state === 'dead') return false;
    if (s.state === 'active') {
      s.hp = Math.max(0, num(s.hp, 0) - dmg);
      s.hitFlash = 1;
      if (s.hp <= 0) {
        s.hp = 0;
        s.state = 'downed';
        s.downedMax = Math.max(1, num(s.downedMax, DOWNED_TIME));
        s.downedTimer = s.downedMax;
        s.reviveProgress = 0;
        s.targetId = null;
        s.burstLeft = 0;
        s.moving = false;
        s.vx = 0;
        s.vy = 0;
        if (s.reloading) this._cancelSquadReload(s, true);
        this.events.emit('squad_down', { id: s.id, name: s.name, x: s.x, y: s.y });
        this._say(['radio.squadDown', 'radio.squad_down', 'radio.downed', 'squadDown', 'subtitle.squadDown'],
          `${s.name} 다운! 22초 안에 E로 일으켜라.`, { tone: 'alert', duration: 3.5 }, { name: s.name, s: Math.round(s.downedMax) });
      }
      return true;
    }
    if (s.state === 'downed') {
      // Bleeding out faster while being fed on; never instantly below a small floor.
      const t = num(s.downedTimer, s.downedMax);
      s.downedTimer = Math.max(DOWNED_MIN_TIMER, t - dmg * REVIVE_HOLD_FRACTION);
      s.hitFlash = 1;
      return true;
    }
    return false;
  }

  /**
   * Damage a wall segment (brute smashes). Safe if already breached (no-op).
   * @returns {number} actual damage applied
   */
  damageWall(segment, amount, inf) {
    if (this.phase !== 'playing') return 0;
    if (!segment || segment.breached) return 0;
    const dmg = Number.isFinite(amount) && amount > 0 ? amount : 0;
    if (dmg <= 0) return 0;
    const actual = Math.min(segment.hp, dmg);
    segment.hp = Math.max(0, segment.hp - dmg);
    segment.hits = num(segment.hits, 0) + 1;
    segment.lastHitAt = this.time;
    const heavy = !!(inf && (inf.isBrute || inf.type === 'brute')) || actual >= 40;
    const hx = clamp(num(inf?.x, (segment.x0 + segment.x1) / 2), segment.x0, segment.x1);
    const hy = num(segment.y, num(WORLD?.wallY, W.wallY));
    this.events.emit('wall_hit', { x: hx, y: hy, segment: segment.index, heavy });
    if (segment.hp <= 0) {
      segment.hp = 0;
      if (!segment.breached) {
        segment.breached = true;
        this.events.emit('wall_break', { segment: segment.index, x: hx, y: hy });
        this._say(['radio.wallBreach', 'radio.wall_breach', 'radio.wallBreak', 'wallBreach', 'subtitle.wallBreach'],
          `방벽 ${segment.index + 1}번 구획 파괴! 즉시 재봉쇄하라.`, { tone: 'alert', duration: 4 }, { segment: segment.index + 1, n: segment.index + 1 });
      }
    }
    this._recomputeWallIntegrity();
    return actual;
  }

  /** Optional hook: infected AI may call this when a melee windup lands. */
  onInfectedAttack(inf, target) {
    if (!inf) return;
    this.events.emit('infected_attack', { x: inf.x, y: inf.y, type: inf.type });
  }

  /** Optional hook: cluster of infected begins climbing. */
  onClimbStart(inf) {
    if (!inf) return;
    this.events.emit('climb_start', { x: inf.x, y: inf.y, type: inf.type });
  }

  // =========================================================================
  // Waves / upgrades / scoring
  // =========================================================================

  _beginWave(index) {
    const waves = Array.isArray(WAVES) ? WAVES : [];
    if (!waves.length) return;
    const idx = clamp(Math.floor(index), 0, waves.length - 1);
    const wave = waves[idx];
    this.waveIndex = idx;
    this.wave = wave;
    this.waveTime = 0;
    this.waveElapsed = 0;
    this._waveCleared = false;
    this._lullTimer = 0;
    this._pendingWaveIndex = -1;
    this._bruteWarned = false;
    this._stalkerWarned = false;
    this._eliteWarned = false;

    const intro = Math.max(0, num(wave.introDelay, 0));
    const spawns = Array.isArray(wave.spawns) ? wave.spawns : [];
    const queue = [];
    let seq = 0;
    for (let gi = 0; gi < spawns.length; gi++) {
      const g = spawns[gi];
      if (!g) continue;
      const count = Math.max(0, Math.floor(num(g.count, 0)));
      const gap = Math.max(0, num(g.gap, 0));
      const t0 = Math.max(0, num(g.t, 0));
      for (let i = 0; i < count; i++) {
        queue.push({
          time: intro + t0 + i * gap,
          seq: seq++,
          group: gi,
          order: i,
          type: g.type || 'walker',
          lane: g.lane || 'north',
          elite: !!g.elite,
        });
      }
    }
    queue.sort((a, b) => (a.time - b.time) || (a.seq - b.seq));
    this._spawnQueue = queue;
    this._spawnIndex = 0;
    this._waveTotal = queue.length;
    this.enemiesRemaining = queue.length + this.infected.length;
    this.aliveCount = this.infected.length;

    this.events.emit('wave_start', {
      wave: wave.id ?? idx + 1,
      index: idx,
      name: wave.name || '',
      code: wave.code || '',
    });
    const line = wave.brief || wave.quote || wave.name || `WAVE ${idx + 1}`;
    this.setSubtitle(line, { speaker: 'WZ-3', tone: 'radio', duration: 4.2 });
  }

  _spawnInfected(type, opts = {}) {
    const archetypes = ARCHETYPES || {};
    const keys = Object.keys(archetypes);
    const arche = archetypes[type] ? type : (keys[0] || 'walker');
    const w = num(WORLD?.w, W.w);
    const wallY = num(WORLD?.wallY, W.wallY);
    let lane = LANE_RANGES[opts.lane] || LANE_RANGES.north;
    // `edge` sweeps the outer thirds (west/east flanks) per GDD lane semantics.
    if (opts.lane === 'edge') lane = this.rng() < 0.5 ? LANE_RANGES.west : LANE_RANGES.east;
    const h = num(WORLD?.h, W.h);
    const spec = archetypes[arche] || {};
    const smasher = arche === 'brute' || spec.ai === 'brute' || num(spec.wallDamage, 0) > 0;
    let x;
    if (Number.isFinite(opts.x)) {
      x = clamp(opts.x, 20, w - 20);
    } else if (smasher && opts.lane === 'north') {
      // Round 2b smasher spawn focus: wall-smashers are slow (35 px/s) and path to a wall point near their
      // nearest survivor, so a uniform lane-x spawn can leave them 500+ px of horizontal walking. Spawn
      // north-lane smashers in the frontal center corridor (aligned with the squad anchors) and flank
      // smashers near the inner edge of their flank lane — they still emerge north of the wall & on-lane.
      x = clamp(range(this.rng, 960, 1000), 40, w - 40);
    } else if (smasher && opts.lane === 'west') {
      x = clamp(range(this.rng, 330, 420), 40, w - 40);
    } else if (smasher && opts.lane === 'east') {
      x = clamp(range(this.rng, 1500, 1590), 40, w - 40);
    } else {
      x = clamp(range(this.rng, lane[0], lane[1]), 40, w - 40);
    }
    let y;
    if (Number.isFinite(opts.y)) {
      y = clamp(opts.y, 20, h - 20);
    } else {
      // Round 2 spawn band (ROUND2_FIX_PLAN §B.1): y = spawnY + rng * spawnJitter (default 270 + 0..90),
      // always kept north of wallY − 110 so the opening field is populated & visible in the camera.
      const spawnY = num(WORLD?.spawnY, num(W.spawnY, SPAWN_BAND_Y));
      const spawnJitter = Math.max(0, num(WORLD?.spawnJitter, num(W.spawnJitter, SPAWN_BAND_JITTER)));
      y = spawnY + this.rng() * spawnJitter;
      const lo = Math.min(SPAWN_BAND_MIN, Math.max(20, wallY - SPAWN_WALL_CLEARANCE));
      y = clamp(y, lo, wallY - SPAWN_WALL_CLEARANCE);
      if (smasher && opts.lane === 'north') {
        // Spawn-ahead: north-lane smashers emerge just north of the wall (y ≈ wallY − 70..−62 → 470–478,
        // body edge still clear of the wall face) so they reach the barricade before perfect aim deletes them.
        y = clamp(wallY - 70 + this.rng() * 8, lo, wallY - 58);
      }
    }

    const demo = this.phase === 'menu';
    // Only explicit debug coordinates can land south of the wall; tag them so AI treats them as south-side.
    const side = y > wallY + 4 ? 'south' : 'north';
    const inf = createInfected(arche, x, y, this.rng, { elite: !!opts.elite, demo, side });
    if (!inf) return null;
    inf.x = x;
    inf.y = y;
    if (inf.side !== side) inf.side = side;
    if (opts.elite) {
      inf.isElite = true;
      // Idempotent: if createInfected ever starts pre-scaling elites itself, don't double-apply.
      const specHp = num(archetypes[arche]?.hp, 0);
      const alreadyScaledHp = specHp > 0 && num(inf.maxHp, 0) >= specHp * (1 + (ELITE_HP_MULT - 1) * 0.7);
      if (!alreadyScaledHp) {
        inf.maxHp = Math.max(1, num(inf.maxHp, 1) * ELITE_HP_MULT);
        inf.hp = inf.maxHp;
      } else {
        inf.hp = inf.maxHp;
      }
      const specScale = num(archetypes[arche]?.scale, 1);
      const alreadyScaledVisual = num(inf.scale, 1) >= specScale * (1 + (ELITE_SCALE_MULT - 1) * 0.7);
      if (!alreadyScaledVisual) {
        inf.scale = clamp(num(inf.scale, 1) * ELITE_SCALE_MULT, 0.2, 4);
      }
    }
    if (demo) inf.demo = true;
    this.infected.push(inf);

    const bruteLike = !!(inf.isBrute || inf.type === 'brute' || archetypes[arche]?.ai === 'brute' || arche === 'brute');
    if (bruteLike && !this._bruteWarned && this.phase === 'playing') {
      this._bruteWarned = true;
      this._say(['radio.brute', 'radio.bruteArrival', 'radio.brute_arrival', 'bruteArrival', 'subtitle.brute'],
        '대형 열원 접근! 파쇄자다, 벽을 노린다!', { tone: 'alert', duration: 3.6 }, {});
    }
    const stalkerLike = !bruteLike && !!(inf.type === 'stalker' || archetypes[arche]?.ai === 'stalker' || inf.spec?.ai === 'stalker');
    if (stalkerLike && !this._stalkerWarned && this.phase === 'playing') {
      this._stalkerWarned = true;
      this._say(['radio.stalker', 'radio.stalkerArrival', 'subtitle.stalker'],
        '빠른 열원! 추적자다 — 너를 본다.', { tone: 'alert', duration: 3.2 }, {});
    }
    if (inf.isElite && !this._eliteWarned && this.phase === 'playing') {
      this._eliteWarned = true;
      this._say(['radio.elite', 'radio.eliteArrival', 'subtitle.elite'],
        '저 놈들 열이 다르다. 먼저 잡아.', { tone: 'alert', duration: 3.0 }, {});
    }
    return inf;
  }

  _processSpawns() {
    const queue = this._spawnQueue;
    if (!queue || !queue.length) return;
    let n = this._spawnIndex;
    while (n < queue.length && this.waveElapsed + 1e-9 >= queue[n].time) {
      const s = queue[n++];
      this._spawnInfected(s.type, { lane: s.lane, elite: s.elite });
      if (this.phase !== 'playing') break;
    }
    this._spawnIndex = n;
    this.enemiesRemaining = Math.max(0, queue.length - n) + this.infected.length;
  }

  pendingSpawns() {
    if (!this._spawnQueue) return 0;
    return Math.max(0, this._spawnQueue.length - this._spawnIndex);
  }

  _checkWaveClear() {
    if (this.phase !== 'playing' || !this.wave || this._waveCleared) return;
    if (this._lullTimer > 0) return;
    if (this._spawnIndex < this._spawnQueue.length) return;
    if (this.infected.length > 0) return;

    this._waveCleared = true;
    const idx = this.waveIndex;
    const wave = this.wave;
    const bonus = Math.max(0, num(wave?.clearBonus, 0));
    this.wavesCleared = Math.max(this.wavesCleared, idx + 1);
    this.score += bonus;
    this.flare = null;
    this.strike = null;
    this.player.interact = null;
    this._clearReviveProgress(null);

    this.events.emit('wave_clear', { wave: wave?.id ?? idx + 1, index: idx, bonus });

    if (idx >= WAVES.length - 1) {
      this._finish('victory', 'extraction');
      return;
    }

    this._say(['radio.waveClear'], '파동 소탕. 아직 끝이 아니다.', { tone: 'radio', duration: 3.0 }, {});
    this.phase = 'upgrade';
    this._offerUpgrades();
  }

  /**
   * Effective max stacks for an upgrade. Round 2b caps `carbine` at 2 stacks in Game as well as config
   * (belt-and-braces so offers/validation stay at 2 even if config.js hasn't been updated yet).
   */
  _maxStacksFor(up) {
    if (!up) return 1;
    const cfg = Math.max(1, Math.floor(num(up.maxStacks, 1)));
    if (up.id === 'carbine') return Math.min(cfg, 2);
    return cfg;
  }

  _offerUpgrades() {
    const list = (Array.isArray(UPGRADES) ? UPGRADES : []).filter((u) => u && u.id);
    const eligible = [];
    const maxed = [];
    for (const u of list) {
      if (this._pickCount(u.id) < this._maxStacksFor(u)) eligible.push(u);
      else maxed.push(u);
    }
    let choices = shuffle(this.rng, eligible).slice(0, 3);
    if (choices.length < 3) {
      const pad = shuffle(this.rng, maxed.filter((u) => !choices.includes(u)));
      choices = choices.concat(pad.slice(0, 3 - choices.length));
    }
    this.upgradeChoices = choices;
    this.events.emit('upgrade_offer', { choices: this.upgradeChoices });
  }

  _pickCount(id) {
    let n = 0;
    for (const p of this.upgradePicks) if (p === id) n++;
    return n;
  }

  /**
   * Pick one of the three offered upgrades (phase 'upgrade' only).
   * @returns {boolean} true if accepted
   */
  chooseUpgrade(id) {
    if (this.phase !== 'upgrade') return false;
    const up = this.upgradeChoices.find((u) => u && u.id === id);
    if (!up) return false; // not one of the currently offered upgrades
    if (this._pickCount(up.id) >= this._maxStacksFor(up)) return false; // already at maxStacks (no state change)

    this.upgradePicks.push(id);
    this._applyUpgrade(up);
    // Round 2 ammo rule (QA-R1-08 / GDD §7): ONLY `supply` refills both magazines on pick.
    // Every other upgrade leaves current ammo untouched (auto/manual reload still works as usual).
    if (up.id === 'supply') this._refillPlayerWeapons();
    this.upgradeChoices = [];
    this.phase = 'playing';
    this._lullTimer = UPGRADE_LULL;
    this._pendingWaveIndex = this.waveIndex + 1;
    this.wave = null;
    this.waveElapsed = 0;
    this.waveTime = 0;
    this.player.interact = null;
    this.events.emit('upgrade_chosen', { upgrade: up });
    this._say(['radio.lull', 'radio.redeploy'], '재정비 끝. 다음 파동이 온다.',
      { tone: 'radio', duration: UPGRADE_LULL }, { n: (this._pendingWaveIndex + 1) || 0 });
    return true;
  }

  /** Refill both player magazines immediately (used ONLY by the `supply` upgrade pick). */
  _refillPlayerWeapons() {
    const p = this.player;
    for (const w of p.weapons) {
      if (!w) continue;
      w.mag = Math.max(1, Math.round(w.mag));
      w.ammo = w.mag;
    }
    if (p.reloading) {
      p.reloading = false;
      p.reloadTimer = 0;
      p.reloadDuration = 0;
      const w = p.weapons[p.weaponIndex];
      this.events.emit('reload_end', { from: 'player', weapon: w ? w.id : p.weaponId, cancelled: true });
    }
  }

  _playerWeaponById(id) {
    return this.player.weapons.find((w) => w && w.id === id) || null;
  }

  _applyUpgrade(up) {
    const p = this.player;
    switch (up.id) {
      case 'fortify': {
        for (const seg of this.wall) {
          seg.maxHp *= 1.3;
          seg.hp = Math.min(seg.maxHp, seg.hp + seg.maxHp * 0.3);
          if (seg.breached && seg.hp >= seg.maxHp * 0.25) {
            seg.breached = false;
            this.events.emit('wall_repaired', { segment: seg.index });
          }
        }
        this._recomputeWallIntegrity();
        break;
      }
      case 'carbine': {
        // Round 2b trim: damage ×1.16, mag +4, reload ×0.92 per stack (max 2 stacks; was 1.22/+6/×0.9 ×3).
        const w = this._playerWeaponById('carbine');
        if (w) {
          w.damage *= 1.16;
          w.mag += 4;
          w.reload *= 0.92;
        }
        break;
      }
      case 'shotgun': {
        const w = this._playerWeaponById('shotgun');
        if (w) {
          w.pellets += 2;
          w.knockback *= 1.3;
        }
        break;
      }
      case 'medical': {
        if (p.alive) p.hp = Math.min(p.maxHp, p.hp + 40);
        this._resetLowHpFlagsIfSafe();
        for (const s of this.squad) {
          if (s && s.state === 'active') s.hp = Math.min(s.maxHp, s.hp + 40);
        }
        this.reviveTimeMult *= 0.8;
        break;
      }
      case 'lure': {
        p.lureCooldownMax *= 0.7;
        p.lureCooldown = Math.min(p.lureCooldown, p.lureCooldownMax);
        this.lureDuration += 1.5;
        this.lureRadius *= 1.15;
        break;
      }
      case 'orbital': {
        // Round 2 trims (QA-R1-01 / GDD §7): cooldown ×0.80, radius ×1.15 per stack.
        p.strikeCooldownMax *= 0.8;
        p.strikeCooldown = Math.min(p.strikeCooldown, p.strikeCooldownMax);
        this.strikeRadius *= 1.15;
        break;
      }
      case 'plating': {
        // Round 2 trim: +20 max HP / heal 20 per stack.
        p.maxHp += 20;
        p.hp = Math.min(p.maxHp, p.hp + 20);
        break;
      }
      case 'repair': {
        this.repairRateMult *= 1.55;
        break;
      }
      case 'shove': {
        p.shoveCooldownMax *= 0.75;
        p.shoveCooldown = Math.min(p.shoveCooldown, p.shoveCooldownMax);
        this.shoveArc *= 1.25;
        this.shoveKnockMult *= 1.25;
        break;
      }
      case 'supply': {
        for (const w of p.weapons) {
          if (w) w.reload *= 0.82;
        }
        break;
      }
      case 'medic_squad': {
        for (const s of this.squad) {
          if (!s) continue;
          s.maxHp += 25;
          if (s.state === 'active') s.hp = Math.min(s.maxHp, s.hp + 25);
        }
        this.squadFireMult *= 1.12;
        break;
      }
      case 'stalker_breaker': {
        this.stalkerBreaker = true;
        this.stalkerBreakerMult = (this.stalkerBreakerMult || 1) * 1.25;
        break;
      }
      default: {
        // Future/extra upgrade ids: still counts as a pick; use generic hook if config supplies one.
        if (up && typeof up.effect === 'function') {
          try { up.effect(this); } catch (err) { /* keep run alive */ }
        }
        break;
      }
    }
  }

  _checkLowHp() {
    const p = this.player;
    const frac = p.maxHp > 0 ? p.hp / p.maxHp : 0;
    if (frac > 0.45) {
      this._lowHpFlags.warn35 = false;
      this._lowHpFlags.warn20 = false;
      return;
    }
    if (frac <= 0.35 && !this._lowHpFlags.warn35) {
      this._lowHpFlags.warn35 = true;
      this._say(['radio.lowHp', 'radio.low_hp', 'radio.lowHealth', 'lowHp', 'subtitle.lowHp'],
        '체력 위험! 뒤로 물러나!', { tone: 'alert', duration: 3.2 }, {});
    }
    if (frac <= 0.2 && !this._lowHpFlags.warn20) {
      this._lowHpFlags.warn20 = true;
      this._say(['radio.critical', 'radio.criticalHp', 'radio.lowHpCritical', 'criticalHp', 'subtitle.critical'],
        '생존자 체력 한계! 즉시 엄폐하라.', { tone: 'alert', duration: 3.2 }, {});
    }
  }

  _resetLowHpFlagsIfSafe() {
    const p = this.player;
    if (p.maxHp > 0 && p.hp / p.maxHp > 0.45) {
      this._lowHpFlags.warn35 = false;
      this._lowHpFlags.warn20 = false;
    }
  }

  // =========================================================================
  // Separation, misc, counts
  // =========================================================================

  _separate() {
    const w = num(WORLD?.w, W.w);
    const minX = num(WORLD?.playerMinX, W.playerMinX);
    const maxX = num(WORLD?.playerMaxX, W.playerMaxX);
    const minY = num(WORLD?.playerMinY, W.playerMinY);
    const maxY = num(WORLD?.playerMaxY, W.playerMaxY);
    const clampSurvivor = (sv) => {
      if (sv.isPlayer) {
        sv.x = clamp(sv.x, minX, maxX);
        sv.y = clamp(sv.y, minY, maxY);
      } else {
        sv.x = clamp(sv.x, minX + 10, maxX - 10);
        sv.y = clamp(sv.y, Math.max(minY + 4, 602), maxY - 4);
      }
    };
    const survs = [];
    if (this.player && this.player.alive) survs.push(this.player);
    for (const s of this.squad) if (s && s.state === 'active') survs.push(s);

    // Survivor vs survivor soft separation.
    for (let i = 0; i < survs.length; i++) {
      for (let j = i + 1; j < survs.length; j++) {
        const a = survs[i];
        const b = survs[j];
        const minD = num(a.radius, 15) + num(b.radius, 14) + 2;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= minD) continue;
        if (d < 1e-4) { dx = 1; dy = 0; d = 1; }
        const ux = dx / d;
        const uy = dy / d;
        const push = (minD - d) * 0.5;
        a.x -= ux * push;
        a.y -= uy * push;
        b.x += ux * push;
        b.y += uy * push;
        clampSurvivor(a);
        clampSurvivor(b);
      }
    }

    // Survivors vs infected: push the survivor out (allow melee range overlap).
    if (this.infected.length) {
      for (const sv of survs) {
        for (const inf of this.infected) {
          if (!inf || inf.dead) continue;
          const ir = num(inf.radius, 12) * num(inf.scale, 1);
          const minD = (num(sv.radius, 15) + ir) * 0.85;
          if (minD <= 0) continue;
          let dx = sv.x - inf.x;
          let dy = sv.y - inf.y;
          let d = Math.hypot(dx, dy);
          if (d >= minD) continue;
          if (d < 1e-4) { dx = 0; dy = 1; d = 1; }
          const push = minD - d;
          sv.x += (dx / d) * push;
          sv.y += (dy / d) * push;
        }
        clampSurvivor(sv);
      }
    }
  }

  _updateMisc(dt) {
    // Combo decay.
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.comboTimer = 0;
        this.combo = 0;
      }
    }
    // Wall repair flash decay + integrity refresh.
    for (const seg of this.wall) {
      if (seg && seg.repairFlash > 0) seg.repairFlash = Math.max(0, seg.repairFlash - dt * 2.5);
    }
    this._recomputeWallIntegrity();
    this._updateCorpses(dt);
  }

  _recomputeWallIntegrity() {
    let hp = 0;
    let maxHp = 0;
    for (const seg of this.wall) {
      if (!seg) continue;
      hp += Math.max(0, num(seg.hp, 0));
      maxHp += Math.max(0, num(seg.maxHp, 0));
    }
    this.wallIntegrity = maxHp > 0 ? clamp(hp / maxHp, 0, 1) : 0;
    if (this.phase === 'playing') {
      if (!this._wallCritWarned && this.wallIntegrity < 0.35) {
        this._wallCritWarned = true;
        this._say(['radio.wallCritical', 'radio.wall_critical', 'subtitle.wallCritical'],
          '방벽 절반 이하! 버티지 못해!', { tone: 'alert', duration: 3.4 }, {});
      } else if (this._wallCritWarned && this.wallIntegrity > 0.45) {
        this._wallCritWarned = false;
      }
    }
  }

  _recomputeCounts() {
    let alive = 0;
    for (const inf of this.infected) {
      if (inf && !inf.dead) alive++;
    }
    this.aliveCount = alive;
    const pending = this.phase === 'menu' ? 0 : this.pendingSpawns();
    this.enemiesRemaining = alive + pending;
    return this.enemiesRemaining;
  }

  // =========================================================================
  // Subtitles / copy helpers
  // =========================================================================

  /**
   * Set the current radio subtitle and emit 'subtitle'.
   * @param {string} text
   * @param {{speaker?:string, tone?:'radio'|'alert'|'system', duration?:number}} [opts]
   */
  setSubtitle(text, opts = {}) {
    if (text === null || text === undefined) return;
    const str = String(text).trim();
    if (!str) return;
    const o = opts && typeof opts === 'object' ? opts : {};
    const speaker = typeof o.speaker === 'string' && o.speaker ? o.speaker : 'WZ-3';
    const tone = o.tone === 'alert' || o.tone === 'system' || o.tone === 'radio' ? o.tone : 'radio';
    const duration = Number.isFinite(o.duration) && o.duration > 0 ? o.duration : SUBTITLE_DURATION;
    this.subtitle = { text: str, speaker, tone, until: this.time + duration, duration };
    this.events.emit('subtitle', { text: str, speaker, tone, duration });
  }

  /** Resolve the first non-empty string from STRINGS candidate paths. */
  _str(paths, fallback, ctx) {
    for (const path of paths) {
      let v = STRINGS;
      const parts = String(path).split('.');
      for (const k of parts) {
        if (v && typeof v === 'object' && k in v) v = v[k];
        else { v = undefined; break; }
      }
      if (Array.isArray(v)) {
        v = v.length ? v[Math.floor(this._flavorRng() * v.length)] : undefined;
      }
      if (typeof v === 'function') {
        try { v = v(ctx || {}); } catch (err) { v = undefined; }
      }
      if (typeof v === 'string' && v.trim()) {
        let out = v.trim();
        if (ctx) {
          out = out.replace(/\{(\w+)\}/g, (m, key) => (ctx[key] !== undefined ? String(ctx[key]) : m));
        }
        return out;
      }
    }
    return fallback;
  }

  /**
   * Radio helper: resolves copy from STRINGS, then sets a subtitle.
   * Lower-priority (non-alert) chatter never overwrites an active alert line; pass
   * `opts.force = true` (used for wave-start briefs) to override anyway.
   */
  _say(paths, fallback, opts, ctx) {
    const o = opts || {};
    if (!o.force && o.tone !== 'alert' && this.subtitle && this.subtitle.tone === 'alert' && this.subtitle.until > this.time) {
      return;
    }
    const text = this._str(paths, fallback, ctx);
    this.setSubtitle(text, o);
  }

  // =========================================================================
  // Victory / defeat / stats / rank
  // =========================================================================

  _rankInfo(rank) {
    const desc = this._str([`ranks.${rank}.desc`, `ranks.${rank}.text`, `rank.${rank}.desc`], '', null);
    const label = this._str([`ranks.${rank}.name`, `ranks.${rank}.label`, `rank.${rank}.label`], rank, null);
    const en = this._str([`ranks.${rank}.en`, `ranks.${rank}.english`], '', null);
    return { label: label || rank, en: en || '', desc: typeof desc === 'string' ? desc : '' };
  }

  /** Weapon with the most player kills → display name (GDD §8: stats.weapon is a display name). */
  _primaryWeaponStat() {
    const p = this.player;
    const weapons = p && Array.isArray(p.weapons) ? p.weapons : [];
    const cur = weapons[p?.weaponIndex] || weapons[0] || null;
    let best = cur;
    let bestKills = cur ? num(this._killsByWeapon?.[cur.id], 0) : 0;
    for (const w of weapons) {
      if (!w) continue;
      const k = num(this._killsByWeapon?.[w.id], 0);
      if (k > bestKills) { bestKills = k; best = w; }
    }
    if (!best) return { weapon: '', weaponId: '' };
    return { weapon: best.name || best.short || best.id || '', weaponId: best.id || '' };
  }

  _computeStats(outcome) {
    const activeSquad = this.squad.filter((s) => s && s.state === 'active').length;
    const livingSquad = this.squad.filter((s) => s && s.state !== 'dead').length;
    const playerAlive = this.player && this.player.alive ? 1 : 0;
    const wpn = this._primaryWeaponStat();

    const stats = {
      time: Math.round(this.time * 10) / 10,
      kills: this.kills,
      wavesCleared: this.wavesCleared,
      wallIntegrity: Math.round(this.wallIntegrity * 1000) / 1000,
      squadAlive: activeSquad,
      squadTotal: this.squad.length,
      squadLiving: livingSquad,
      squadDeaths: Math.max(0, this.squad.length - livingSquad),
      survivorsAlive: playerAlive + activeSquad,
      score: this.score,
      rank: 'C',
      rankIndex: 0,
      weapon: wpn.weapon,
      weaponId: wpn.weaponId,
      victoryBonus: 0,
    };

    // Victory survival bonus (GDD §8): wall 200 + squad 100 each + own HP 100; 0 on defeat.
    if (outcome === 'victory') {
      const hpFrac = this.player && this.player.maxHp > 0 ? clamp(this.player.hp / this.player.maxHp, 0, 1) : 0;
      const bonus = Math.round(200 * clamp(stats.wallIntegrity, 0, 1)) + 100 * activeSquad + Math.round(100 * hpFrac);
      stats.victoryBonus = bonus;
      this.score += bonus;
      stats.score = this.score;
    }

    stats.rankIndex = this._rankIndex(outcome, stats);
    // Round 2 S gate (QA-R1-01 / GDD §8): index >= 90 AND wallIntegrity >= 0.90 AND no squad deaths.
    const total = Math.max(1, stats.squadTotal || this.squad.length || 3);
    const gateIndexOk = stats.rankIndex >= 90;
    const gateWallOk = stats.wallIntegrity >= 0.9;
    const gateSquadOk = stats.squadLiving === total;
    stats.rankGate = { indexOk: gateIndexOk, wallOk: gateWallOk, squadOk: gateSquadOk, passed: gateIndexOk && gateWallOk && gateSquadOk };
    stats.sEligible = outcome === 'victory' && stats.rankGate.passed;
    stats.rank = this._computeRank(outcome, stats);
    const info = this._rankInfo(stats.rank);
    stats.rankLabel = info.label;
    stats.rankEn = info.en;
    stats.rankDesc = info.desc;
    return stats;
  }

  /**
   * 0–100 performance index (GDD §8, Round 2):
   *   waves (wavesCleared / 7) × 45
   *   wall  clamp(wallIntegrity) × 25
   *   squad (squadLiving / 3) × 20   — living = active + downed; dead counts against you
   *   speed clamp((480 − time) / 160) × 10  — full 10 at ≤ 320 s, 0 at ≥ 480 s, linear between
   */
  _rankIndex(outcome, stats) {
    const waveCount = Math.max(1, Array.isArray(WAVES) ? WAVES.length : 7);
    const total = Math.max(1, num(stats.squadTotal, this.squad?.length || 3));
    const waves = clamp(num(stats.wavesCleared, 0) / waveCount, 0, 1) * 45;
    const wall = clamp(num(stats.wallIntegrity, 0), 0, 1) * 25;
    const living = num(stats.squadLiving, stats.squadDeaths != null ? total - num(stats.squadDeaths, 0) : num(stats.squadAlive, 0));
    const squad = clamp(living / total, 0, 1) * 20;
    const speed = clamp((480 - num(stats.time, 480)) / 160, 0, 1) * 10;
    return Math.round((waves + wall + squad + speed) * 100) / 100;
  }

  _computeRank(outcome, stats) {
    if (outcome !== 'victory') return 'F';
    const index = num(stats.rankIndex, this._rankIndex(outcome, stats));
    const total = Math.max(1, num(stats.squadTotal, this.squad?.length || 3));
    const living = num(stats.squadLiving, num(stats.squadAlive, 0));
    const sGate = num(stats.wallIntegrity, 0) >= 0.9 && living === total;
    if (index >= 90 && sGate) return 'S';
    if (index >= 72) return 'A';
    if (index >= 55) return 'B';
    return 'C';
  }

  _resultTitle(outcome, reason) {
    if (outcome === 'victory') {
      return this._str(
        ['result.victory.title', 'result.victoryTitle', 'victory.title', 'victoryTitle'],
        '철수 완료', null,
      );
    }
    if (reason === 'squad_lost') {
      return this._str(
        ['result.defeat.reasons.squad_lost.title', 'result.defeat.squadLost.title', 'result.defeat.title'],
        '분대 전멸', null,
      );
    }
    return this._str(
      ['result.defeat.reasons.player_down.title', 'result.defeat.playerDown.title', 'result.defeat.title'],
      '신호 소실', null,
    );
  }

  _resultCode(outcome, reason) {
    if (outcome === 'victory') {
      return this._str(['result.victory.code'], 'EXTRACTION COMPLETE // WZ-3', null);
    }
    if (reason === 'squad_lost') {
      return this._str(['result.defeat.reasons.squad_lost.code', 'result.defeat.code'], 'SQUAD LOST', null);
    }
    return this._str(['result.defeat.reasons.player_down.code', 'result.defeat.code'], 'OPERATOR DOWN', null);
  }

  _resultFlavor(outcome, reason) {
    if (outcome === 'victory') {
      return this._str(['result.victory.flavor', 'result.victory.subtitle', 'result.victory.text', 'victory.flavor'], '', null);
    }
    if (reason === 'squad_lost') {
      return this._str(['result.defeat.reasons.squad_lost.line', 'result.defeat.flavor', 'defeat.squadLost'], '', null);
    }
    return this._str(['result.defeat.reasons.player_down.line', 'result.defeat.flavor', 'defeat.flavor'], '', null);
  }

  _finish(outcome, reason) {
    if (this._ended || this.phase === 'victory' || this.phase === 'defeat') return;
    this._ended = true;
    const stats = this._computeStats(outcome);
    const title = this._resultTitle(outcome, reason);
    const code = this._resultCode(outcome, reason);
    const flavor = this._resultFlavor(outcome, reason);
    this.result = {
      outcome,
      reason,
      title,
      code,
      flavor,
      subtitle: flavor,
      stats,
    };
    this.phase = outcome; // 'victory' | 'defeat'
    this.subtitle = null;
    this.flare = null;
    this.strike = null;
    this._lullTimer = 0;
    if (this.player) {
      this.player.interact = null;
      this.player.moving = false;
      this.player.sprinting = false;
      this.player.vx = 0;
      this.player.vy = 0;
      if (this.player.reloading) this._cancelPlayerReload();
    }
    for (const s of this.squad) {
      if (s) { s.moving = false; s.vx = 0; s.vy = 0; }
    }
    if (outcome === 'victory') this.events.emit('victory', { stats });
    else this.events.emit('defeat', { reason, stats });
  }

  // =========================================================================
  // Debug / QA hooks
  // =========================================================================

  /**
   * Spawn living infected for QA. Defaults north of the wall; optional x/y.
   * @returns {object[]} spawned infected
   */
  debugSpawn(type, count = 1, x, y) {
    const n = Math.max(0, Math.floor(num(count, 1)));
    const out = [];
    for (let i = 0; i < n; i++) {
      const opts = {};
      if (Number.isFinite(x)) opts.x = x;
      if (Number.isFinite(y)) opts.y = y;
      const inf = this._spawnInfected(type || 'walker', opts);
      if (!inf) continue;
      if (this.phase === 'menu') inf.demo = true;
      out.push(inf);
    }
    this._recomputeCounts();
    return out;
  }

  /** Kill all living infected and flush remaining spawns; wave clears on next update. */
  debugClearWave() {
    if (this.phase === 'menu') return;
    if (this._spawnQueue) this._spawnIndex = this._spawnQueue.length;
    const list = this.infected.slice();
    for (const inf of list) {
      if (!inf) continue;
      const ev = this._killInfected(inf, 'player', num(inf.angle, 0));
      if (ev) this.events.emit(ev.type, ev.payload);
    }
    this.infected = [];
    this._recomputeCounts();
  }

  /**
   * Jump directly to a 0-based wave index. Starts a fresh run state if not currently in one.
   */
  debugStartWave(index) {
    const waves = Array.isArray(WAVES) ? WAVES : [];
    if (!waves.length) return;
    const idx = clamp(Math.floor(num(index, 0)), 0, waves.length - 1);
    const inRun = this.phase === 'playing' || this.phase === 'paused' || this.phase === 'upgrade';
    if (!inRun) {
      this._resetRunState();
      this.phase = 'playing';
      this.events.emit('run_start', {});
    } else {
      const wasPaused = this.phase === 'paused';
      this.phase = 'playing';
      if (wasPaused) this.events.emit('resume', {});
    }
    // Clear transient wave state but keep the run (player, wall, squad, upgrades, score).
    this.infected = [];
    this._spawnQueue = [];
    this._spawnIndex = 0;
    this._waveTotal = 0;
    this._lullTimer = 0;
    this._pendingWaveIndex = -1;
    this.upgradeChoices = [];
    this.flare = null;
    this.strike = null;
    this.corpses = [];
    this.player.interact = null;
    this._clearReviveProgress(null);
    if (this.player) {
      if (!this.player.alive) {
        this.player.alive = true;
        this.player.state = 'active';
        this.player.hp = this.player.maxHp;
      }
      this.player.reloading = false;
      this.player.reloadTimer = 0;
      this.player.invuln = 0;
      this.player.hurtFlash = 0;
    }
    this._beginWave(idx);
  }
}
