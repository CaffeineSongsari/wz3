// WZ-3: RESIDUAL HEAT — cosmetic FX manager (particles, tracers, rings, decals).
// Purely visual: never mutates game state, never affects simulation.
// Driven by EventBus events + a little frame-state ambience (flare, strike, breaches, repairs).

import { TAU, PI, clamp, lerp } from '../core/math.js';
import { mulberry32 } from '../core/rng.js';
import { NORTH_VENTS } from './background.js';

const MAX_PARTICLES = 900;
const MAX_TRACERS = 64;
const MAX_RINGS = 72;
const MAX_DECALS = 12;

// Particle kinds
const K_GLOW = 0;
const K_SPARK = 1;
const K_DROP = 2;
const K_EMBER = 3;
const K_CHIP = 4;
const K_DUST = 5;
const K_CASING = 6;

// Color indices
const C_WHITE = 0;
const C_AMBER = 1;
const C_RED = 2;
const C_COLD = 3;
const C_GRAY = 4;
const C_HOT = 5;

const COLOR_RGB = [
  [255, 250, 236], // white
  [255, 176, 84],  // amber
  [255, 70, 56],   // red
  [170, 224, 244], // cold
  [176, 184, 188], // gray
  [255, 218, 158], // hot
];

function num(v, d = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function makeGlowSprite(rgb, hard = 0.12) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},1)`);
  g.addColorStop(hard, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.72)`);
  g.addColorStop(0.45, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.22)`);
  g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return c;
}

function makeDustSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const x = c.getContext('2d');
  const r = mulberry32(0x51F0A);
  for (let i = 0; i < 6; i++) {
    const ox = 48 + (r() - 0.5) * 26, oy = 48 + (r() - 0.5) * 22;
    const rr = 22 + r() * 20;
    const g = x.createRadialGradient(ox, oy, 0, ox, oy, rr);
    g.addColorStop(0, 'rgba(150,166,180,0.34)');
    g.addColorStop(0.6, 'rgba(130,146,160,0.14)');
    g.addColorStop(1, 'rgba(120,136,150,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 96, 96);
  }
  return c;
}

function makeScorchSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  const r = mulberry32(0x5C02C4);
  const g = x.createRadialGradient(128, 128, 4, 128, 128, 126);
  g.addColorStop(0, 'rgba(1,2,3,0.9)');
  g.addColorStop(0.45, 'rgba(2,3,5,0.72)');
  g.addColorStop(0.8, 'rgba(3,5,8,0.3)');
  g.addColorStop(1, 'rgba(3,5,8,0)');
  x.fillStyle = g;
  x.beginPath(); x.arc(128, 128, 126, 0, TAU); x.fill();
  // radial soot streaks
  x.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    const a = r() * TAU, r0 = 34 + r() * 34, r1 = 70 + r() * 52;
    x.strokeStyle = `rgba(1,2,3,${0.12 + r() * 0.24})`;
    x.lineWidth = 1.5 + r() * 5;
    x.beginPath();
    x.moveTo(128 + Math.cos(a) * r0, 128 + Math.sin(a) * r0);
    x.lineTo(128 + Math.cos(a) * r1, 128 + Math.sin(a) * r1);
    x.stroke();
  }
  return c;
}

export class FX {
  constructor() {
    this.rng = mulberry32(0xC0FFEE);
    this.time = 0;
    this.quality = 1; // 1 = full, <1 scales particle counts / ambient density

    // Sprites
    this.glow = COLOR_RGB.map((rgb) => makeGlowSprite(rgb, 0.12));
    this.dustSprite = makeDustSprite();
    this.scorchSprite = makeScorchSprite();

    // Pools
    this.particles = new Array(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles[i] = {
        active: false, kind: 0, x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1,
        s0: 0, s1: 0, drag: 0, grav: 0, color: 0, alpha: 1, rot: 0, vr: 0, seed: 0, stretch: 0.03,
      };
    }
    this.pCursor = 0;
    this.pActive = 0;

    this.tracers = new Array(MAX_TRACERS);
    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracers[i] = { active: false, x0: 0, y0: 0, x1: 0, y1: 0, life: 0, maxLife: 0.1, width: 2, color: 0 };
    }
    this.tCursor = 0;

    this.rings = new Array(MAX_RINGS);
    for (let i = 0; i < MAX_RINGS; i++) {
      this.rings[i] = {
        active: false, x: 0, y: 0, r0: 0, r1: 0, life: 0, maxLife: 0.3, width: 2,
        color: 0, alpha: 1, kind: 0, angle: 0, spread: 1, dash: 12,
      };
    }
    this.rCursor = 0;

    this.decals = new Array(MAX_DECALS);
    for (let i = 0; i < MAX_DECALS; i++) {
      this.decals[i] = { active: false, x: 0, y: 0, r: 60, life: 0, maxLife: 1 };
    }
    this.dCursor = 0;

    // Ambient timers
    this._ambientAcc = 0;
    this._flareAcc = 0;
    this._flareRingT = 0;
    this._strikeAcc = 0;
    this._moteAcc = 0;
    this._breachAcc = 0;
    this._ventTimer = 0;
    this._unsubs = [];
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  attach(events) {
    if (!events || typeof events.on !== 'function') return () => {};
    const on = (type, fn) => {
      const off = events.on(type, fn);
      if (typeof off === 'function') this._unsubs.push(off);
    };
    on('run_start', () => this.reset());
    on('shot', (p) => this._onShot(p));
    on('dryfire', (p) => this._onDryfire(p));
    on('hit', (p) => this._onHit(p));
    on('kill', (p) => this._onKill(p));
    on('player_hurt', (p) => this._onPlayerHurt(p));
    on('shove', (p) => this._onShove(p));
    on('wall_hit', (p) => this._onWallHit(p));
    on('wall_break', (p) => this._onWallBreak(p));
    on('wall_repaired', (p) => this._onWallRepaired(p));
    on('squad_down', (p) => this._onSquadDown(p));
    on('squad_revived', (p) => this._onSquadRevived(p));
    on('squad_dead', (p) => this._onSquadDead(p));
    on('flare', (p) => this._onFlare(p));
    on('strike_warn', (p) => this._onStrikeWarn(p));
    on('strike_boom', (p) => this._onStrikeBoom(p));
    on('upgrade_chosen', (p) => this._onUpgradeChosen(p));
    on('climb_start', (p) => this._onClimbStart(p));
    on('infected_attack', (p) => this._onInfectedAttack(p));
    on('wave_clear', () => { /* settled by renderer cool sweep */ });
    return () => this.detach();
  }

  detach() {
    for (const off of this._unsubs) {
      try { off(); } catch { /* ignore */ }
    }
    this._unsubs.length = 0;
  }

  reset() {
    for (let i = 0; i < MAX_PARTICLES; i++) this.particles[i].active = false;
    for (let i = 0; i < MAX_TRACERS; i++) this.tracers[i].active = false;
    for (let i = 0; i < MAX_RINGS; i++) this.rings[i].active = false;
    for (let i = 0; i < MAX_DECALS; i++) this.decals[i].active = false;
    this.pCursor = 0; this.tCursor = 0; this.rCursor = 0; this.dCursor = 0;
    this.rng = mulberry32(0xC0FFEE);
    this.time = 0;
    this._ambientAcc = 0; this._flareAcc = 0; this._flareRingT = 0; this._strikeAcc = 0;
    this._moteAcc = 0; this._breachAcc = 0; this._ventTimer = 0;
  }

  /** Clear transient particles (e.g. entering menu) but keep nothing behind. */
  clear() {
    this.reset();
  }

  // -------------------------------------------------------------------------
  // Pool helpers
  // -------------------------------------------------------------------------

  _r() { return this.rng(); }
  _rr(a, b) { return a + (b - a) * this.rng(); }
  _ri(a, b) { return (a + (b - a + 1) * this.rng()) | 0; }

  _p(kind, x, y, vx, vy, life, s0, s1, color, alpha = 1, opts = null) {
    const p = this.particles[this.pCursor];
    this.pCursor = (this.pCursor + 1) % MAX_PARTICLES;
    p.active = true;
    p.kind = kind;
    p.x = x; p.y = y; p.vx = vx; p.vy = vy;
    p.life = life; p.maxLife = life;
    p.s0 = s0; p.s1 = s1;
    p.drag = opts && opts.drag != null ? opts.drag : 2.2;
    p.grav = opts && opts.grav != null ? opts.grav : 0;
    p.color = color;
    p.alpha = alpha;
    p.rot = opts && opts.rot != null ? opts.rot : 0;
    p.vr = opts && opts.vr != null ? opts.vr : 0;
    p.seed = this.rng();
    p.stretch = opts && opts.stretch != null ? opts.stretch : 0.03;
    return p;
  }

  _glow(x, y, vx, vy, life, s0, s1, color, alpha = 1, drag = 0) {
    return this._p(K_GLOW, x, y, vx, vy, life, s0, s1, color, alpha, { drag });
  }

  _spark(x, y, ang, speed, life, color = C_WHITE, width = 1.8, drag = 3.2, grav = 0) {
    return this._p(K_SPARK, x, y, Math.cos(ang) * speed, Math.sin(ang) * speed, life, width, width, color, 1, { drag, grav, stretch: 0.035 });
  }

  _drop(x, y, ang, speed, life, size, color = C_GRAY, alpha = 0.9, grav = 40) {
    return this._p(K_DROP, x, y, Math.cos(ang) * speed, Math.sin(ang) * speed, life, size, size * 0.45, color, alpha, { drag: 3.4, grav });
  }

  _ember(x, y, vx, vy, life, size, color = C_AMBER, alpha = 0.95, grav = -16) {
    return this._p(K_EMBER, x, y, vx, vy, life, size, size * 0.4, color, alpha, { drag: 0.9, grav });
  }

  _chip(x, y, ang, speed, life, size, dark = true) {
    return this._p(K_CHIP, x, y, Math.cos(ang) * speed, Math.sin(ang) * speed, life, size, size * 0.7, dark ? 0 : 1, 1, {
      drag: 2.6, grav: 60, rot: this._r() * TAU, vr: (this._r() - 0.5) * 18,
    });
  }

  _dust(x, y, vx, vy, life, s0, s1, alpha = 0.5) {
    return this._p(K_DUST, x, y, vx, vy, life, s0, s1, C_GRAY, alpha, { drag: 1.6, rot: this._r() * TAU, vr: (this._r() - 0.5) * 0.8 });
  }

  _casing(x, y, ang, speed) {
    return this._p(K_CASING, x, y, Math.cos(ang) * speed, Math.sin(ang) * speed, 0.9, 2.4, 1.6, C_HOT, 0.95, { drag: 4.2, grav: 30, rot: this._r() * TAU, vr: (this._r() - 0.5) * 30 });
  }

  _tracer(x0, y0, x1, y1, width, color, life) {
    const t = this.tracers[this.tCursor];
    this.tCursor = (this.tCursor + 1) % MAX_TRACERS;
    t.active = true;
    t.x0 = x0; t.y0 = y0; t.x1 = x1; t.y1 = y1;
    t.width = width; t.color = color;
    t.life = life; t.maxLife = life;
    return t;
  }

  _ring(x, y, r0, r1, life, width, color, alpha = 1, kind = 0, extra = null) {
    const r = this.rings[this.rCursor];
    this.rCursor = (this.rCursor + 1) % MAX_RINGS;
    r.active = true;
    r.x = x; r.y = y; r.r0 = r0; r.r1 = r1;
    r.life = life; r.maxLife = life;
    r.width = width; r.color = color; r.alpha = alpha; r.kind = kind;
    r.angle = extra && extra.angle != null ? extra.angle : 0;
    r.spread = extra && extra.spread != null ? extra.spread : 1;
    r.dash = extra && extra.dash != null ? extra.dash : 12;
    return r;
  }

  _decal(x, y, r) {
    // reuse existing nearby decal slot if any, otherwise round-robin
    for (let i = 0; i < MAX_DECALS; i++) {
      const d = this.decals[i];
      if (d.active && Math.hypot(d.x - x, d.y - y) < r * 0.6) {
        d.x = x; d.y = y; d.r = r; d.life = 26; d.maxLife = 26;
        return d;
      }
    }
    const d = this.decals[this.dCursor];
    this.dCursor = (this.dCursor + 1) % MAX_DECALS;
    d.active = true; d.x = x; d.y = y; d.r = r; d.life = 26; d.maxLife = 26;
    return d;
  }

  // -------------------------------------------------------------------------
  // Event handlers
  // -------------------------------------------------------------------------

  _onShot(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y), ang = num(p.angle);
    const weapon = p.weapon || 'carbine';
    const isSquad = p.from === 'squad';
    const isShotgun = weapon === 'shotgun';
    const col = isSquad ? C_COLD : C_WHITE;
    const rays = Array.isArray(p.rays) ? p.rays : [];
    const baseW = isShotgun ? 1.5 : weapon === 'rifle' ? 2.8 : 2.1;
    const life = weapon === 'rifle' ? 0.15 : 0.115;

    let added = 0;
    for (let i = 0; i < rays.length && i < 10; i++) {
      const r = rays[i];
      if (!r) continue;
      const x0 = num(r.x0, x), y0 = num(r.y0, y), x1 = num(r.x1, x + Math.cos(ang) * 600), y1 = num(r.y1, y + Math.sin(ang) * 600);
      this._tracer(x0, y0, x1, y1, baseW, col, life);
      added++;
      // single aggregated shotgun ray -> add a pellet fan for visual read
      if (isShotgun && rays.length === 1) {
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.hypot(dx, dy) || 1;
        const base = Math.atan2(dy, dx);
        for (let k = 0; k < 6; k++) {
          const a = base + this._rr(-0.22, 0.22);
          const l = len * this._rr(0.55, 1.0);
          this._tracer(x0, y0, x0 + Math.cos(a) * l, y0 + Math.sin(a) * l, 1.15, col, life * this._rr(0.7, 1.0));
        }
      }
    }
    if (!added) {
      const range = isShotgun ? 380 : weapon === 'rifle' ? 880 : 720;
      this._tracer(x, y, x + Math.cos(ang) * range, y + Math.sin(ang) * range, baseW, col, life);
    }

    // muzzle flash
    const mf = isShotgun ? 1.7 : weapon === 'rifle' ? 1.25 : 1.0;
    const dim = isSquad ? 0.65 : 1;
    this._glow(x, y, Math.cos(ang) * 40, Math.sin(ang) * 40, 0.075, 20 * mf, 42 * mf, C_HOT, 0.95 * dim, 6);
    this._glow(x, y, 0, 0, 0.05, 10, 20, C_WHITE, 0.9 * dim, 0);
    const nSparks = (isShotgun ? 7 : 3) * (this.quality >= 1 ? 1 : 0.6);
    for (let i = 0; i < nSparks; i++) {
      const a = ang + this._rr(-0.32, 0.32);
      this._spark(x + Math.cos(ang) * 6, y + Math.sin(ang) * 6, a, this._rr(120, 330) * mf, this._rr(0.06, 0.15), isSquad ? C_COLD : C_HOT, 1.5);
    }
    // smoke wisp
    if (!isSquad || this._r() < 0.5) {
      this._dust(x + Math.cos(ang) * 14, y + Math.sin(ang) * 14, Math.cos(ang) * 24, Math.sin(ang) * 24, this._rr(0.35, 0.6), 10, 34 * mf, 0.22 * dim);
    }
    // shell casing (player only)
    if (!isSquad) {
      const side = this._r() < 0.5 ? 1 : -1;
      const ea = ang + side * PI * 0.55 + this._rr(-0.2, 0.2);
      this._casing(x, y, ea, this._rr(70, 130));
    }
    // small ground glint
    this._glow(x, y, 0, 0, 0.12, 8, 30, C_HOT, 0.35 * dim, 0);
  }

  _onDryfire(p) {
    if (!p) return;
    // no position in payload: renderer does not know muzzle here; use player. Handled via ambient? Keep tiny visual only when payload has x/y.
    const x = p.x, y = p.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this._spark(x, y, this._rr(0, TAU), 60, 0.08, C_GRAY, 1.2);
  }

  _onHit(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    const heavy = !!p.heavy;
    const killed = !!p.killed;
    const k = heavy ? 1.9 : 1;
    this._glow(x, y, 0, 0, heavy ? 0.2 : 0.14, 12 * k, 44 * k, C_WHITE, 0.9, 0);
    this._glow(x, y, 0, 0, 0.1, 8, 24 * k, C_HOT, 0.8, 0);
    const n = Math.round(this._rr(4, 7) * k * this.quality);
    for (let i = 0; i < n; i++) {
      const a = this._rr(0, TAU);
      this._drop(x, y, a, this._rr(40, 190) * Math.sqrt(k), this._rr(0.22, 0.5), this._rr(3, 6.5), this._r() < 0.45 ? C_WHITE : C_GRAY, 0.85, 30);
    }
    const ns = Math.round(this._rr(2, 4) * k * this.quality);
    for (let i = 0; i < ns; i++) {
      const a = this._rr(0, TAU);
      this._spark(x, y, a, this._rr(150, 380) * Math.sqrt(k), this._rr(0.07, 0.18), C_WHITE, 1.6);
    }
    if (heavy || killed) {
      this._ring(x, y, 6, 40 * k, 0.24, 1.8, C_WHITE, 0.6, 0);
    }
  }

  _onKill(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    const byStrike = p.killedBy === 'strike';
    const ang = num(p.angle, 0);
    this._glow(x, y, 0, 0, 0.3, 24, 84, C_WHITE, 0.95, 0);
    this._glow(x, y, 0, 0, 0.22, 14, 44, C_HOT, 0.8, 0);
    const nd = Math.round(this._rr(8, 13) * this.quality);
    for (let i = 0; i < nd; i++) {
      const a = ang + this._rr(-1.35, 1.35);
      const sp = byStrike ? this._rr(160, 420) : this._rr(60, 260);
      this._drop(x, y, a, sp, this._rr(0.3, 0.65), this._rr(3.5, 8), this._r() < 0.4 ? C_WHITE : C_GRAY, 0.85, 20);
    }
    const ns = Math.round(this._rr(4, 7) * this.quality);
    for (let i = 0; i < ns; i++) {
      this._spark(x, y, this._rr(0, TAU), this._rr(160, 420), this._rr(0.1, 0.24), this._r() < 0.5 ? C_WHITE : C_AMBER, 1.6);
    }
    this._ring(x, y, 8, 58, 0.32, 1.8, C_AMBER, 0.5, 0);
    if (byStrike || this._r() < 0.4) {
      for (let i = 0; i < 4; i++) this._ember(x, y, this._rr(-40, 40), this._rr(-60, -20), this._rr(0.5, 1.1), this._rr(3, 5), C_AMBER, 0.8);
    }
  }

  _onPlayerHurt(p) {
    if (!p) return;
    const x = p.x, y = p.y;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      this._glow(x, y, 0, 0, 0.24, 18, 70, C_RED, 0.8, 0);
      this._ring(x, y, 12, 58, 0.38, 2.4, C_RED, 0.75, 0);
      for (let i = 0; i < 7; i++) {
        const a = this._rr(0, TAU);
        this._drop(x, y, a, this._rr(70, 240), this._rr(0.25, 0.5), this._rr(3, 6), this._r() < 0.5 ? C_RED : C_WHITE, 0.85, 30);
      }
      for (let i = 0; i < 4; i++) this._spark(x, y, this._rr(0, TAU), this._rr(140, 300), 0.14, C_RED, 1.6);
    }
  }

  _onShove(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y), ang = num(p.angle, 0);
    this._ring(x, y, 20, 92, 0.3, 3.2, C_COLD, 0.7, 2, { angle: ang, spread: 1.35 });
    this._ring(x, y, 12, 62, 0.2, 1.4, C_WHITE, 0.45, 2, { angle: ang, spread: 1.2 });
    for (let i = 0; i < 6; i++) {
      const a = ang + this._rr(-0.6, 0.6);
      const d = this._rr(28, 70);
      this._dust(x + Math.cos(a) * d, y + Math.sin(a) * d, Math.cos(a) * 90, Math.sin(a) * 90, this._rr(0.35, 0.6), 10, 34, 0.35);
      if (i < 4) this._spark(x + Math.cos(a) * 20, y + Math.sin(a) * 20, a, this._rr(160, 330), 0.16, C_COLD, 1.5);
    }
  }

  _onWallHit(p) {
    if (!p) return;
    const x = num(p.x, 960), y = num(p.y, 540);
    const heavy = !!p.heavy;
    const k = heavy ? 1.8 : 1;
    this._glow(x, y, 0, 0, 0.16, 12 * k, 40 * k, C_WHITE, 0.75, 0);
    this._ring(x, y, 4, 30 * k, 0.22, 2, C_WHITE, 0.5, 0);
    const nc = Math.round(this._rr(3, 6) * k * this.quality);
    for (let i = 0; i < nc; i++) {
      const a = this._rr(0.2, PI - 0.2); // mostly toward south (survivor side)
      this._chip(x, y + 4, a, this._rr(50, 200) * Math.sqrt(k), this._rr(0.4, 0.85), this._rr(2.5, 6), this._r() < 0.6);
    }
    for (let i = 0; i < 2 + (heavy ? 2 : 0); i++) {
      this._dust(x + this._rr(-10, 10), y + this._rr(-4, 8), this._rr(-30, 30), this._rr(20, 70), this._rr(0.5, 0.95), 14, 46 * k, 0.3);
    }
    for (let i = 0; i < Math.round(3 * k); i++) {
      this._spark(x, y, this._rr(0.1, PI - 0.1), this._rr(90, 280), this._rr(0.1, 0.22), C_HOT, 1.5);
    }
  }

  _onWallBreak(p) {
    if (!p) return;
    const x = num(p.x, 960), y = num(p.y, 540);
    this._glow(x, y, 0, 0, 0.42, 50, 190, C_HOT, 0.8, 0);
    this._glow(x, y, 0, 0, 0.3, 30, 110, C_WHITE, 0.9, 0);
    this._ring(x, y, 26, 190, 0.55, 4.5, C_WHITE, 0.75, 0);
    this._ring(x, y, 14, 130, 0.75, 2.2, C_RED, 0.7, 1, { dash: 14 });
    const nCh = Math.round(18 * this.quality);
    for (let i = 0; i < nCh; i++) {
      const a = this._rr(0, TAU);
      const sp = this._rr(80, 340);
      this._chip(x + this._rr(-70, 70), y + this._rr(-8, 8), a, sp, this._rr(0.6, 1.25), this._rr(3.5, 9), this._r() < 0.75);
    }
    const nD = Math.round(11 * this.quality);
    for (let i = 0; i < nD; i++) {
      const a = this._rr(0, TAU), d = this._rr(0, 60);
      this._dust(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.5, Math.cos(a) * this._rr(20, 90), Math.sin(a) * this._rr(20, 70) + 12, this._rr(0.8, 1.7), 20, this._rr(70, 110), 0.42);
    }
    for (let i = 0; i < Math.round(14 * this.quality); i++) {
      const a = this._rr(0, TAU);
      this._spark(x, y, a, this._rr(150, 520), this._rr(0.14, 0.35), this._r() < 0.6 ? C_HOT : C_RED, 1.8);
    }
    for (let i = 0; i < 8; i++) {
      this._ember(x + this._rr(-40, 40), y + this._rr(-6, 10), this._rr(-50, 50), this._rr(-70, -20), this._rr(0.6, 1.4), this._rr(3, 5.5), C_RED, 0.85);
    }
  }

  _onWallRepaired(p) {
    if (!p) return;
    const seg = p.segment;
    let x = 960, y = 540;
    if (seg && typeof seg === 'object') {
      if (Number.isFinite(seg.cx)) x = seg.cx;
      else if (Number.isFinite(seg.x0) && Number.isFinite(seg.x1)) x = (seg.x0 + seg.x1) / 2;
      if (Number.isFinite(seg.y)) y = seg.y;
    } else if (Number.isInteger(seg) && seg >= 0 && seg < 5) {
      x = 170 + (seg + 0.5) * 316;
    }
    this._ring(x, y, 10, 70, 0.45, 2.4, C_COLD, 0.7, 0);
    this._glow(x, y, 0, 0, 0.3, 20, 74, C_COLD, 0.55, 0);
    for (let i = 0; i < 8; i++) {
      this._spark(x + this._rr(-40, 40), y + this._rr(-8, 8), -PI / 2 + this._rr(-0.8, 0.8), this._rr(70, 200), this._rr(0.2, 0.45), C_COLD, 1.4);
    }
  }

  _onSquadDown(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    this._ring(x, y, 12, 66, 0.5, 2.4, C_RED, 0.8, 0);
    this._glow(x, y, 0, 0, 0.3, 16, 56, C_RED, 0.6, 0);
    for (let i = 0; i < 9; i++) {
      const a = this._rr(0, TAU);
      this._spark(x, y, a, this._rr(100, 280), this._rr(0.15, 0.32), C_RED, 1.6);
    }
  }

  _onSquadDead(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    this._ring(x, y, 8, 52, 0.7, 1.6, C_RED, 0.5, 1, { dash: 8 });
    for (let i = 0; i < 5; i++) this._dust(x + this._rr(-8, 8), y + this._rr(-8, 8), this._rr(-14, 14), this._rr(-30, -8), this._rr(0.8, 1.4), 14, 44, 0.3);
  }

  _onSquadRevived(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    this._ring(x, y, 8, 78, 0.55, 3, C_WHITE, 0.8, 0);
    this._ring(x, y, 4, 52, 0.7, 2, C_COLD, 0.65, 1, { dash: 10 });
    this._glow(x, y, 0, 0, 0.4, 26, 96, C_COLD, 0.6, 0);
    for (let i = 0; i < 16; i++) {
      const a = this._rr(0, TAU), d = this._rr(4, 26);
      this._ember(x + Math.cos(a) * d, y + Math.sin(a) * d, this._rr(-14, 14), this._rr(-70, -24), this._rr(0.6, 1.3), this._rr(2.5, 5), this._r() < 0.4 ? C_COLD : C_WHITE, 0.85, -24);
    }
  }

  _onFlare(p) {
    if (!p) return;
    const x = num(p.x), y = num(p.y);
    this._glow(x, y, 0, 0, 0.4, 30, 130, C_AMBER, 0.9, 0);
    this._glow(x, y, 0, 0, 0.25, 16, 60, C_HOT, 0.95, 0);
    this._ring(x, y, 12, 96, 0.5, 3, C_AMBER, 0.8, 0);
    for (let i = 0; i < 18; i++) {
      const a = this._rr(0, TAU);
      this._spark(x, y, a, this._rr(120, 380), this._rr(0.16, 0.42), C_AMBER, 1.6);
    }
    for (let i = 0; i < 10; i++) {
      this._ember(x + this._rr(-6, 6), y + this._rr(-6, 6), this._rr(-30, 30), this._rr(-80, -30), this._rr(0.6, 1.3), this._rr(3, 5.5), C_HOT, 0.9);
    }
  }

  _onStrikeWarn(p) {
    if (!p) return;
    const x = num(p.x, 960), y = num(p.y, 540);
    const radius = num(p.radius, 155);
    const delay = Math.max(0.2, num(p.delay, 1.25));
    this._ring(x, y, radius * 1.45, radius, Math.min(0.7, delay * 0.7), 2.4, C_RED, 0.7, 3, { dash: 10 });
    this._glow(x, y, 0, 0, delay, radius * 0.25, radius * 0.9, C_HOT, 0.22, 0);
    for (let i = 0; i < 10; i++) {
      const a = this._rr(0, TAU), d = radius * this._rr(0.8, 1.3);
      const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
      this._spark(px, py, a + PI, this._rr(120, 260), this._rr(0.25, 0.5), C_AMBER, 1.4, 1.5);
    }
  }

  _onStrikeBoom(p) {
    if (!p) return;
    const x = num(p.x, 960), y = num(p.y, 540);
    const R = clamp(num(p.radius, 155), 40, 420);
    this._decal(x, y, R * 0.95);
    this._glow(x, y, 0, 0, 0.5, R * 0.7, R * 1.7, C_HOT, 0.78, 0);
    this._glow(x, y, 0, 0, 0.34, R * 0.4, R * 1.1, C_WHITE, 0.82, 0);
    this._ring(x, y, R * 0.15, R * 1.42, 0.5, 6, C_WHITE, 0.95, 0);
    this._ring(x, y, R * 0.3, R * 1.72, 0.9, 3.2, C_AMBER, 0.7, 0);
    this._ring(x, y, R * 0.75, R * 1.28, 0.72, 2.2, C_RED, 0.65, 1, { dash: 16 });
    const q = this.quality;
    for (let i = 0; i < Math.round(48 * q); i++) {
      const a = this._rr(0, TAU), d = Math.sqrt(this._r()) * R * 0.9;
      this._ember(x + Math.cos(a) * d, y + Math.sin(a) * d, Math.cos(a) * this._rr(30, 170), Math.sin(a) * this._rr(30, 170) - this._rr(10, 60), this._rr(0.7, 2.0), this._rr(3.5, 8), this._r() < 0.55 ? C_HOT : C_AMBER, 0.95, -22);
    }
    for (let i = 0; i < Math.round(30 * q); i++) {
      const a = this._rr(0, TAU);
      this._spark(x + Math.cos(a) * R * 0.25, y + Math.sin(a) * R * 0.25, a, this._rr(260, 780), this._rr(0.2, 0.55), this._r() < 0.5 ? C_WHITE : C_HOT, 2.1, 2.8);
    }
    for (let i = 0; i < Math.round(22 * q); i++) {
      const a = this._rr(0, TAU), d = this._rr(R * 0.1, R * 0.8);
      this._chip(x + Math.cos(a) * d, y + Math.sin(a) * d, a, this._rr(120, 480), this._rr(0.6, 1.3), this._rr(3, 8), this._r() < 0.7);
    }
    for (let i = 0; i < Math.round(12 * q); i++) {
      const a = this._rr(0, TAU), d = this._rr(0, R * 0.8);
      this._dust(x + Math.cos(a) * d, y + Math.sin(a) * d, Math.cos(a) * this._rr(20, 110), Math.sin(a) * this._rr(20, 110) - 10, this._rr(1.1, 2.4), 26, this._rr(90, 150), 0.42);
    }
  }

  /** Tiny empty-click tick at the muzzle (dry fire). */
  dryfireAt(x, y, angle = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const mx = x + Math.cos(angle) * 16, my = y + Math.sin(angle) * 16;
    this._spark(mx, my, angle + this._rr(-0.7, 0.7), 55, 0.09, C_GRAY, 1.3);
    this._ring(mx, my, 2, 12, 0.16, 1.2, C_GRAY, 0.5, 0);
  }

  /** Cool pulse ring (upgrade chosen / heal-like confirmation). */
  pulseAt(x, y, color = C_COLD) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this._ring(x, y, 14, 84, 0.55, 2.6, color, 0.75, 0);
    this._ring(x, y, 8, 56, 0.7, 1.8, C_COLD, 0.6, 1, { dash: 10 });
    for (let i = 0; i < 12; i++) {
      const a = this._rr(0, TAU), d = this._rr(6, 26);
      this._ember(x + Math.cos(a) * d, y + Math.sin(a) * d, this._rr(-12, 12), this._rr(-64, -22), this._rr(0.5, 1.1), this._rr(2.5, 4.5), this._r() < 0.4 ? C_COLD : C_WHITE, 0.85, -22);
    }
  }

  _onUpgradeChosen(p) {
    // Reticle-only event; renderer pops a cool pulse around the player (see renderer _wireEvents).
  }

  _onClimbStart(p) {
    if (!p) return;
    const x = num(p.x, 960), y = num(p.y, 520);
    this._dust(x + this._rr(-8, 8), y, this._rr(-12, 12), this._rr(10, 40), this._rr(0.4, 0.8), 10, 34, 0.24);
    for (let i = 0; i < 2; i++) this._chip(x, y, this._rr(0.3, PI - 0.3), this._rr(30, 90), this._rr(0.3, 0.6), this._rr(2, 3.5), true);
  }

  _onInfectedAttack(p) {
    if (!p) return;
    const x = p.x, y = p.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // restrained red claw slash + tiny glow so squad hits read without stealing focus
    for (let i = 0; i < 2; i++) {
      const a = this._rr(0, TAU), r0 = this._rr(7, 12), len = this._rr(14, 24);
      this._spark(x + Math.cos(a) * r0, y + Math.sin(a) * r0, a + this._rr(-0.3, 0.3), len / 0.13, 0.13, C_RED, 1.5, 3.5);
    }
    this._glow(x, y, 0, 0, 0.16, 8, 26, C_RED, 0.45, 0);
  }

  // -------------------------------------------------------------------------
  // Per-frame update (called with sim dt; cosmetic only)
  // -------------------------------------------------------------------------

  update(dt, game, now, camera = null) {
    const step = clamp(dt, 0, 0.05);
    if (step <= 0) return;
    this.time += step;
    const reduced = typeof document !== 'undefined' && document.documentElement && document.documentElement.classList.contains('reduced-motion');
    const density = (reduced ? 0.5 : 1) * this.quality;

    // Particles
    const ps = this.particles;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = ps[i];
      if (!p.active) continue;
      p.life -= step;
      if (p.life <= 0) { p.active = false; continue; }
      const dr = p.drag > 0 ? Math.exp(-p.drag * step) : 1;
      p.vx *= dr;
      p.vy = p.vy * dr + p.grav * step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.rot += p.vr * step;
    }
    // Tracers
    for (let i = 0; i < MAX_TRACERS; i++) {
      const t = this.tracers[i];
      if (!t.active) continue;
      t.life -= step;
      if (t.life <= 0) t.active = false;
    }
    // Rings
    for (let i = 0; i < MAX_RINGS; i++) {
      const r = this.rings[i];
      if (!r.active) continue;
      r.life -= step;
      if (r.life <= 0) r.active = false;
    }
    // Decals
    for (let i = 0; i < MAX_DECALS; i++) {
      const d = this.decals[i];
      if (!d.active) continue;
      d.life -= step;
      if (d.life <= 0) d.active = false;
    }

    const g = game || {};

    // Ambient dust motes drifting in camera view (subtle depth)
    if (camera && now != null) {
      this._moteAcc += step * 7 * density;
      const vw = (camera.viewW || 1280) + 80, vh = (camera.viewH || 720) + 80;
      while (this._moteAcc >= 1) {
        this._moteAcc -= 1;
        const x = camera.x + this._rr(-vw / 2, vw / 2);
        const y = camera.y + this._rr(-vh / 2, vh / 2);
        const p = this._p(K_EMBER, x, y, this._rr(-10, 10), this._rr(-16, -4), this._rr(2.2, 4.6), this._rr(2.2, 4.4), 1.2, C_GRAY, this._rr(0.10, 0.22), { drag: 0.2, grav: 0 });
        p.stretch = 0;
      }
    }

    // North-field vents: faint live steam puffs + warm motes (scenic ambience, QA-R1-04)
    if (camera && now != null) {
      this._ventTimer -= step;
      if (this._ventTimer <= 0) {
        this._ventTimer = 0.12;
        const halfW = (camera.viewW || 1280) * 0.5 + 70, halfH = (camera.viewH || 720) * 0.5 + 70;
        for (let i = 0; i < NORTH_VENTS.length; i++) {
          const v = NORTH_VENTS[i];
          if (Math.abs(v.x - camera.x) > halfW || Math.abs(v.y - camera.y) > halfH) continue;
          if (this._r() < 0.5 * density) {
            this._dust(v.x + this._rr(-4, 4), v.y - 2, this._rr(-13, -3), this._rr(-18, -7), this._rr(1.3, 2.6), v.r * 0.9, v.r * 3.4, 0.09);
          }
          if (this._r() < 0.3 * density) {
            this._ember(v.x + this._rr(-v.r * 0.5, v.r * 0.5), v.y + this._rr(-3, 3), this._rr(-8, 8), this._rr(-30, -12), this._rr(0.6, 1.5), this._rr(2, 3.6), this._r() < 0.5 ? C_HOT : C_AMBER, 0.55, -10);
          }
        }
      }
    }

    // Flare ambience: rising embers + heat sparks + periodic heat rings
    const fl = g.flare;
    if (fl && Number.isFinite(fl.x) && Number.isFinite(fl.y) && !(fl.timeLeft <= 0)) {
      const maxT = Math.max(0.001, num(fl.maxTime, 6));
      const frac = clamp(num(fl.timeLeft, maxT) / maxT, 0, 1);
      const R = Math.max(40, num(fl.radius, 240));
      this._flareAcc += step * (18 + 22 * frac) * density;
      while (this._flareAcc >= 1) {
        this._flareAcc -= 1;
        const a = this._rr(0, TAU), d = Math.sqrt(this._r()) * R * 0.75;
        const px = fl.x + Math.cos(a) * d, py = fl.y + Math.sin(a) * d;
        this._ember(px, py, this._rr(-14, 14), this._rr(-52, -18), this._rr(0.5, 1.4), this._rr(2.5, 5.5), this._r() < 0.5 ? C_HOT : C_AMBER, 0.85 * (0.5 + 0.5 * frac), -18);
      }
      this._flareRingT -= step;
      if (this._flareRingT <= 0) {
        this._flareRingT = 0.7;
        this._ring(fl.x, fl.y, 14, 60 + R * 0.06, 1.3, 1.4, C_AMBER, 0.35 + 0.25 * frac, 1, { dash: 10 });
      }
    }

    // Orbital strike warning: converging motes toward the designator
    const st = g.strike;
    if (st && st.active !== false && Number.isFinite(st.x) && Number.isFinite(st.y)) {
      const R = Math.max(40, num(st.radius, 155));
      this._strikeAcc += step * 38 * density;
      while (this._strikeAcc >= 1) {
        this._strikeAcc -= 1;
        const a = this._rr(0, TAU), d = R * this._rr(0.7, 1.25);
        const px = st.x + Math.cos(a) * d, py = st.y + Math.sin(a) * d;
        const sp = d / 0.45;
        // moving inward: velocity points to center with drag
        this._p(K_SPARK, px, py, -Math.cos(a) * sp, -Math.sin(a) * sp, 0.42, 1.5, 1.5, this._r() < 0.5 ? C_AMBER : C_RED, 0.8, { drag: 1.4, stretch: 0.02 });
      }
    }

    // Breached wall gaps: occasional red/amber embers
    const wall = g.wall;
    if (Array.isArray(wall)) {
      for (let i = 0; i < wall.length; i++) {
        const s = wall[i];
        if (!s || !s.breached) continue;
        const x0 = Number.isFinite(s.x0) ? s.x0 : 170 + i * 316;
        const x1 = Number.isFinite(s.x1) ? s.x1 : x0 + 316;
        const y = Number.isFinite(s.y) ? s.y : 540;
        if (this._r() < step * 11 * density) {
          this._ember(this._rr(x0 + 16, x1 - 16), y + this._rr(-8, 14), this._rr(-16, 16), this._rr(-46, -14), this._rr(0.7, 1.8), this._rr(2.5, 5), this._r() < 0.6 ? C_RED : C_AMBER, 0.8, -14);
        }
        if (this._r() < step * 2.2 * density) {
          const cx = (x0 + x1) / 2 + this._rr(-40, 40);
          this._dust(cx, y + this._rr(0, 10), this._rr(-14, 14), this._rr(-26, -8), this._rr(1.2, 2.4), 18, 64, 0.2);
        }
      }
    }

    // Active interact (revive / repair) frame-state sparkles
    const pl = g.player;
    const it = pl && pl.interact;
    if (it && Number.isFinite(it.x) && Number.isFinite(it.y) && num(it.progress, 0) > 0) {
      if (this._r() < step * (it.type === 'repair' ? 26 : 14) * density) {
        const col = it.type === 'repair' ? C_HOT : C_COLD;
        this._spark(it.x + this._rr(-12, 12), it.y + this._rr(-10, 10), -PI / 2 + this._rr(-0.9, 0.9), this._rr(40, 130), this._rr(0.2, 0.45), col, 1.3);
      }
      if (this._r() < step * (it.type === 'repair' ? 14 : 10) * density) {
        this._glow(it.x + this._rr(-10, 10), it.y + this._rr(-10, 10), 0, -20, 0.35, 6, 2, it.type === 'repair' ? C_HOT : C_COLD, 0.55, 0);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  /** Dark scorch decals under entities (source-over). */
  drawDecals(ctx) {
    let any = false;
    const ds = this.decals;
    for (let i = 0; i < MAX_DECALS; i++) if (ds[i].active) { any = true; break; }
    if (!any) return;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < MAX_DECALS; i++) {
      const d = ds[i];
      if (!d.active) continue;
      const t = clamp(d.life / d.maxLife, 0, 1);
      const fadeIn = clamp((1 - t) * 12, 0, 1); // quick appear
      const fadeOut = clamp(t * 2.2, 0, 1);    // slow cool/fade
      ctx.globalAlpha = Math.min(fadeIn, fadeOut);
      const r = d.r * 1.2;
      ctx.drawImage(this.scorchSprite, d.x - r, d.y - r, r * 2, r * 2);
    }
    ctx.restore();
  }

  /** Non-additive smoke, dust and debris chunks (source-over). Called after hot layer. */
  drawDebris(ctx) {
    const ps = this.particles;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    // Dust first (behind chips)
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = ps[i];
      if (!p.active || p.kind !== K_DUST) continue;
      const t = 1 - p.life / p.maxLife;
      const size = lerp(p.s0, p.s1, 1 - (1 - t) * (1 - t));
      const f = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82;
      ctx.globalAlpha = clamp(p.alpha * f, 0, 1);
      ctx.drawImage(this.dustSprite, p.x - size, p.y - size, size * 2, size * 2);
    }
    // Chips
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = ps[i];
      if (!p.active || p.kind !== K_CHIP) continue;
      const t = p.life / p.maxLife;
      const s = lerp(p.s1, p.s0, t);
      ctx.globalAlpha = clamp(t * 2.2, 0, 1) * 0.95;
      ctx.fillStyle = p.color === 0 ? '#0c1116' : '#2c3742';
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillRect(-s / 2, -s * 0.35, s, s * 0.7);
      if (p.color !== 0) {
        ctx.fillStyle = 'rgba(170,196,214,0.5)';
        ctx.fillRect(-s / 2, -s * 0.35, s, 1);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** Additive heat effects: glows, sparks, droplets, embers, casings, tracers, rings. */
  drawAdditive(ctx, game, now) {
    const ps = this.particles;
    const time = this.time;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // --- GLOW / DROPLET / EMBER / CASING sprites ---
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = ps[i];
      if (!p.active) continue;
      const k = p.kind;
      if (k === K_SPARK || k === K_CHIP || k === K_DUST) continue;
      const t = p.life / p.maxLife; // 1 → 0
      let a = p.alpha;
      if (k === K_GLOW) {
        const grow = 1 - t;
        const size = lerp(p.s0, p.s1, 1 - (1 - grow) * (1 - grow));
        a *= t < 0.6 ? Math.pow(t / 0.6, 0.8) : 1;
        if (a <= 0.004) continue;
        ctx.globalAlpha = clamp(a, 0, 1);
        ctx.drawImage(this.glow[p.color], p.x - size, p.y - size, size * 2, size * 2);
      } else if (k === K_DROP) {
        const size = lerp(p.s1, p.s0, t) * 2.6;
        a *= Math.pow(t, 0.7);
        if (a <= 0.004) continue;
        ctx.globalAlpha = clamp(a, 0, 1);
        ctx.drawImage(this.glow[p.color], p.x - size, p.y - size, size * 2, size * 2);
      } else if (k === K_EMBER) {
        const flick = 0.62 + 0.38 * Math.sin(p.seed * 43 + time * 17);
        a *= Math.pow(t, 0.9) * flick;
        const size = lerp(p.s1, p.s0, t) * 2.2;
        if (a <= 0.01) continue;
        ctx.globalAlpha = clamp(a, 0, 1);
        ctx.drawImage(this.glow[p.color], p.x - size, p.y - size, size * 2, size * 2);
      } else if (k === K_CASING) {
        a *= Math.pow(t, 0.6);
        const s = 3.4;
        ctx.globalAlpha = clamp(a, 0, 1);
        ctx.drawImage(this.glow[C_HOT], p.x - s, p.y - s, s * 2, s * 2);
      }
    }

    // --- SPARKS (motion-stretched lines) ---
    ctx.lineCap = 'round';
    for (let c = 0; c < COLOR_RGB.length; c++) {
      let started = false;
      const rgb = COLOR_RGB[c];
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = ps[i];
        if (!p.active || p.kind !== K_SPARK || p.color !== c) continue;
        const t = p.life / p.maxLife;
        if (!started) { ctx.beginPath(); started = true; }
        const tx = p.x - p.vx * p.stretch;
        const ty = p.y - p.vy * p.stretch;
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y);
      }
      if (started) {
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.95)`;
        ctx.lineWidth = 1.7;
        ctx.stroke();
      }
    }

    // --- TRACERS ---
    const ts = this.tracers;
    for (let i = 0; i < MAX_TRACERS; i++) {
      const tr = ts[i];
      if (!tr.active) continue;
      const p = 1 - tr.life / tr.maxLife; // 0→1
      const head = clamp(p / 0.42, 0, 1);
      const tail = clamp((p - 0.3) / 0.7, 0, 1);
      const fade = 1 - clamp((p - 0.45) / 0.55, 0, 1);
      if (head <= tail) continue;
      const x0 = lerp(tr.x0, tr.x1, tail), y0 = lerp(tr.y0, tr.y1, tail);
      const x1 = lerp(tr.x0, tr.x1, head), y1 = lerp(tr.y0, tr.y1, head);
      const rgb = COLOR_RGB[tr.color] || COLOR_RGB[0];
      // outer glow
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.22 * fade})`;
      ctx.lineWidth = tr.width * 3.6;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      // core
      ctx.strokeStyle = `rgba(${Math.min(255, rgb[0] + 10)},${Math.min(255, rgb[1] + 10)},${Math.min(255, rgb[2] + 6)},${0.95 * fade})`;
      ctx.lineWidth = tr.width;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      // hot tip
      const tipS = tr.width * 4.5 * (0.6 + 0.4 * fade);
      ctx.globalAlpha = clamp(fade, 0, 1);
      ctx.drawImage(this.glow[C_WHITE], x1 - tipS, y1 - tipS, tipS * 2, tipS * 2);
      ctx.globalAlpha = 1;
    }

    // --- RINGS ---
    const rs = this.rings;
    for (let i = 0; i < MAX_RINGS; i++) {
      const rg = rs[i];
      if (!rg.active) continue;
      const t = 1 - rg.life / rg.maxLife;
      const ease = 1 - (1 - t) * (1 - t);
      const rad = lerp(rg.r0, rg.r1, ease);
      const a = rg.alpha * Math.pow(1 - t, 1.35) * clamp(t * 9, 0, 1);
      if (a <= 0.008 || rad <= 0.5) continue;
      const rgb = COLOR_RGB[rg.color];
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
      ctx.lineWidth = Math.max(0.6, rg.width * (0.45 + 0.55 * (1 - t)));
      ctx.beginPath();
      if (rg.kind === 2) {
        ctx.arc(rg.x, rg.y, rad, rg.angle - rg.spread / 2, rg.angle + rg.spread / 2);
      } else if (rg.kind === 1) {
        const n = Math.max(6, Math.round((TAU * rad) / (rg.dash * 2.2)));
        const seg = TAU / n;
        for (let k = 0; k < n; k++) {
          ctx.moveTo(rg.x + Math.cos(k * seg) * rad, rg.y + Math.sin(k * seg) * rad);
          ctx.arc(rg.x, rg.y, rad, k * seg, k * seg + seg * 0.55);
        }
      } else if (rg.kind === 3) {
        // scan ring: two opposing arcs
        const rot = time * 2.2;
        ctx.arc(rg.x, rg.y, rad, rot, rot + PI * 0.72);
        ctx.moveTo(rg.x + Math.cos(rot + PI) * rad, rg.y + Math.sin(rot + PI) * rad);
        ctx.arc(rg.x, rg.y, rad, rot + PI, rot + PI * 1.72);
      } else {
        ctx.arc(rg.x, rg.y, rad, 0, TAU);
      }
      ctx.stroke();
      // soft halo stroke for big rings
      if (rg.width >= 2.6 && rg.kind === 0) {
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a * 0.22})`;
        ctx.lineWidth = rg.width * 4;
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // Debug / test introspection
  debugCounts() {
    let active = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) if (this.particles[i].active) active++;
    let tracers = 0;
    for (let i = 0; i < MAX_TRACERS; i++) if (this.tracers[i].active) tracers++;
    let rings = 0;
    for (let i = 0; i < MAX_RINGS; i++) if (this.rings[i].active) rings++;
    let decals = 0;
    for (let i = 0; i < MAX_DECALS; i++) if (this.decals[i].active) decals++;
    return { active, tracers, rings, decals, caps: { particles: MAX_PARTICLES, tracers: MAX_TRACERS, rings: MAX_RINGS, decals: MAX_DECALS } };
  }
}

export default FX;
