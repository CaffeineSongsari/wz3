// WZ-3: 잔열 (RESIDUAL HEAT) — procedural thermal silhouettes (rig.js)
// Owner: Procedural Rig / Silhouette Animation Dev.
//
// Public API (docs/ARCHITECTURE.md §9b):
//   initRig(inf)                      -> lazily / idempotently initialise inf.rig pose state
//   updateRig(inf, dt, mode)          -> advance soft-body pose simulation (writes inf.rig)
//   drawInfected(ctx, inf, now)       -> white-hot infected silhouette (world coords, local transform only)
//   drawSurvivor(ctx, s, opts)        -> white-hot survivor silhouette + weapon (active / downed)
//   drawCorpse(ctx, corpse, now)      -> cooling dark corpse silhouette
//
// Design notes:
//  - All poses are computed in body-local coordinates (+X = heading, +Y = right/near side) and stored on
//    inf.rig as plain numbers/Float64Arrays, so drawing is allocation-free and cheap.
//  - Left side (-Y) is the "far" side and is drawn first / dimmer. Torso + head are drawn last / brightest
//    so limb roots always merge into one clean silhouette.
//  - Deterministic: per-creature asymmetry comes from mulberry32(hashSeed(seed)); twitches use an LCG
//    stored on the rig. No Math.random(), no ctx.filter / shadowBlur, no unbounded arrays.

import { clamp, lerp, damp, smoothstep, angleDiff, TAU, PI } from '../core/math.js';
import { hashSeed, mulberry32 } from '../core/rng.js';

const RIG_VERSION = 3;
const HALF_PI = PI * 0.5;

// ---------------------------------------------------------------------------
// Palette (near-white thermal; renderer adds bloom / tint / brackets)
// ---------------------------------------------------------------------------
const C_BODY = '#f4f1e6';
const C_NEAR = '#e5e2d7';
const C_FAR = '#b9b8ae';
const C_FING_NEAR = '#cfccc0';
const C_FING_FAR = '#a3a298';
const C_HOT_BODY = '#fffdf3';
const C_HOT_NEAR = '#f2efe3';
const C_HOT_FAR = '#c9c6ba';
const C_HOT_FING_NEAR = '#ddd9cc';
const C_HOT_FING_FAR = '#b3b0a4';
// Cauterized / recessed stump tissue: cooler charcoal (emits almost no heat, reads as "gone" even under bloom).
const C_CHAR = '#4b514e';
const C_CHAR_DEEP = '#2b302e';
const C_CHAR_HOT = '#555b57';
const C_COOL_NEAR = '#c9c6ba';
const C_COOL_FAR = '#9b9a90';
const C_COOL_NEAR_HOT = '#d6d2c4';
const C_COOL_FAR_HOT = '#a8a598';

// ---------------------------------------------------------------------------
// Archetype proportion modifiers (stacked on top of inf.body resolved limb values)
// ---------------------------------------------------------------------------
const TYPE_DEF = {
  size: 1.0, armLen: 1.0, armThick: 1.0, legLen: 1.0, legThick: 1.0,
  torso: 1.0, shoulder: 1.0, head: 1.0, jaw: 1.0, claw: 1.0,
};

// `size` nudges visual presence of the small / broken-body archetypes at 1x (≤ +12 %, hitbox unchanged).
const TYPE_MOD = {
  walker: TYPE_DEF,
  runner: { size: 1.06, armLen: 1.04, armThick: 0.84, legLen: 1.10, legThick: 0.84, torso: 0.96, shoulder: 0.90, head: 0.94, jaw: 1.0, claw: 1.05 },
  crawler: { size: 1.10, armLen: 1.10, armThick: 0.96, legLen: 0.96, legThick: 0.95, torso: 1.06, shoulder: 1.0, head: 1.0, jaw: 1.08, claw: 1.12 },
  one_arm_crawler: { size: 1.12, armLen: 1.14, armThick: 1.0, legLen: 0.96, legThick: 0.95, torso: 1.06, shoulder: 1.02, head: 1.0, jaw: 1.08, claw: 1.15 },
  worm: { size: 1.08, armLen: 1.0, armThick: 1.0, legLen: 1.0, legThick: 1.0, torso: 1.18, shoulder: 1.10, head: 1.12, jaw: 1.28, claw: 1.0 },
  hopper: { size: 1.08, armLen: 1.0, armThick: 0.94, legLen: 1.04, legThick: 1.26, torso: 1.0, shoulder: 1.0, head: 1.0, jaw: 1.06, claw: 1.0 },
  armless: { size: 1.05, armLen: 1.0, armThick: 1.0, legLen: 1.0, legThick: 1.02, torso: 1.03, shoulder: 1.08, head: 1.02, jaw: 1.10, claw: 1.0 },
  one_arm: { size: 1.04, armLen: 1.04, armThick: 1.02, legLen: 1.0, legThick: 1.0, torso: 1.0, shoulder: 1.0, head: 1.0, jaw: 1.04, claw: 1.06 },
  tripod: { size: 1.05, armLen: 1.22, armThick: 1.10, legLen: 1.0, legThick: 1.06, torso: 1.08, shoulder: 1.08, head: 1.02, jaw: 1.10, claw: 1.12 },
  stalker: { size: 1.02, armLen: 1.36, armThick: 0.80, legLen: 1.02, legThick: 0.80, torso: 1.08, shoulder: 0.86, head: 0.94, jaw: 1.32, claw: 1.38 },
  brute: { size: 0.80, armLen: 1.10, armThick: 1.24, legLen: 0.84, legThick: 1.32, torso: 0.86, shoulder: 1.24, head: 0.94, jaw: 1.16, claw: 1.16 },
};

const TORSO_PROFILE = [0.86, 0.78, 0.96, 1.06, 0.72];
const VALID_MODES = {
  idle: 1, walk: 1, run: 1, crawl: 1, hop: 1, climb: 1, attack: 1, stagger: 1, smash: 1, flare: 1, dead: 1,
};

// ---------------------------------------------------------------------------
// Small helpers / module scratch (single-threaded canvas; reused every call)
// ---------------------------------------------------------------------------
const IK_OUT = new Float64Array(4);
const POLY = new Float64Array(24);
const SP_SURV = new Float64Array(10);
const SW_SURV = new Float64Array(5);
const FING_M = new Float64Array(8);
const FING_T = new Float64Array(8);

function num(v, d) {
  return typeof v === 'number' && isFinite(v) ? v : d;
}

function frac(x) {
  return x - Math.floor(x);
}

function seedOf(inf) {
  const s = inf.seed != null ? inf.seed : (inf.id != null ? inf.id : 1);
  if (typeof s === 'number' && isFinite(s)) {
    const n = Math.floor(Math.abs(s)) >>> 0;
    return n || 1;
  }
  return hashSeed(String(s)) || 1;
}

/** mulberry32-style LCG step stored on rig (deterministic twitch scheduler). */
function rigRand(rig) {
  rig.rs = (Math.imul(rig.rs, 1664525) + 1013904223) >>> 0;
  return rig.rs / 4294967296;
}

function makeLimb() {
  return {
    present: true, lenMul: 1, jit: 1,
    sx: 0, sy: 0, ex: 0, ey: 0, hx: 0, hy: 0,
    dx: 1, dy: 0, ang: 0, spread: 0.4,
    w1: 5, w2: 4, stubX: 0, stubY: -1, stubLen: 4,
    tx: 0, ty: 0, txInit: false,
  };
}

/**
 * Two-bone IK. Writes [elbowX, elbowY, handX, handY] into IK_OUT.
 * bend = +1 / -1 selects which side the joint bows toward (perpendicular of root->target).
 */
function solveIK(sx, sy, tx, ty, l1, l2, bend) {
  let dx = tx - sx;
  let dy = ty - sy;
  let d = Math.sqrt(dx * dx + dy * dy);
  const maxD = (l1 + l2) * 0.995;
  const minD = Math.abs(l1 - l2) + 0.4;
  if (d > maxD) {
    const k = maxD / d;
    dx *= k;
    dy *= k;
    d = maxD;
  } else if (d < minD) {
    if (d < 1e-4) {
      dx = minD;
      dy = 0;
      d = minD;
    } else {
      const k = minD / d;
      dx *= k;
      dy *= k;
      d = minD;
    }
  }
  const ux = dx / d;
  const uy = dy / d;
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  let h2 = l1 * l1 - a * a;
  if (h2 < 0) h2 = 0;
  const h = Math.sqrt(h2);
  IK_OUT[0] = sx + ux * a - uy * h * bend;
  IK_OUT[1] = sy + uy * a + ux * h * bend;
  IK_OUT[2] = sx + dx;
  IK_OUT[3] = sy + dy;
}

/**
 * Leg IK helper: the knee always bows OUTWARD (toward `side` in +Y) whether the foot is
 * ahead of or behind the hip, so leading & trailing legs never look knock-kneed.
 * side: -1 = left/far leg, +1 = right/near leg.
 */
function solveLeg(sx, sy, tx, ty, l1, l2, side) {
  // knee y-offset = (tx - sx) * h * bend, so bend = side * sign(ux) bows the knee toward `side`
  const bend = (tx - sx) >= 0 ? side : -side;
  solveIK(sx, sy, tx, ty, l1, l2, bend);
}

/** Smooth closed polygon fill from [x0,y0,x1,y1,...] (quadratic through edge midpoints). */
function fillSmoothClosed(ctx, pts, n) {
  ctx.beginPath();
  const lx = pts[(n - 1) * 2];
  const ly = pts[(n - 1) * 2 + 1];
  ctx.moveTo((lx + pts[0]) * 0.5, (ly + pts[1]) * 0.5);
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    const j = (i + 1) % n;
    const nx = pts[j * 2];
    const ny = pts[j * 2 + 1];
    ctx.quadraticCurveTo(x, y, (x + nx) * 0.5, (y + ny) * 0.5);
  }
  ctx.closePath();
  ctx.fill();
}

/** Rounded rectangle path helper. */
function rrPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Rig initialisation
// ---------------------------------------------------------------------------

function createRig(inf) {
  const seed = seedOf(inf);
  const rng = mulberry32(seed);
  const rig = {
    __rig: RIG_VERSION,
    poseReady: false,
    seed,
    rs: (seed ^ 0x9e3779b9) >>> 0 || 1,
    t: 0,
    mode: '',
    modeT: 0,
    phase: rng() * TAU,
    speed: 0,
    sway: 0,
    swayV: 0,
    lean: 0,
    turnLag: 0,
    lastAngle: 0,
    lookOff: 0,
    jaw: 0.15,
    twitchT: 0.25 + rng() * 1.1,
    twitchEnv: 0,
    twitchKind: 0,
    twitchSign: 1,
    // sizes (refreshed every update)
    R: 14, L: 22, torsoW: 12, sw: new Float64Array(5), swL: new Float64Array(5), swR: new Float64Array(5),
    shoulderHalf: 9, bulkF: 1,
    torsoMul: 1, headR: 6, jawScale: 1, clawMul: 1, fingerW: 1.2, clawN: 3, fJit: new Float64Array(4),
    armW1: 5, armW2: 4, legW1: 5.6, legW2: 4.3, hot: 0,
    kind: '',
    // limb-loss asymmetry (refreshed every update; 0 = intact side, 1 = missing arm, 0.7 = missing leg)
    missL: 0, missR: 0, missingLean: 0, dropArmL: 0, dropArmR: 0, dropLegL: 0, dropLegR: 0,
    // pose
    sp: new Float64Array(10),
    shLx: 0, shLy: 0, shRx: 0, shRy: 0,
    hipLx: 0, hipLy: 0, hipRx: 0, hipRy: 0,
    armL: makeLimb(), armR: makeLimb(), legL: makeLimb(), legR: makeLimb(),
    headX: 0, headY: 0, headAng: 0, jawOpen: 0.15,
    presentArmL: true, presentArmR: true, presentLegL: true, presentLegR: true,
    asym: {
      weakLeg: rng() < 0.5 ? 0 : 1,      // 0 = left, 1 = right
      domArm: rng() < 0.5 ? 0 : 1,       // 0 = left, 1 = right
      attackSide: 0,
      lArmJit: 0.88 + rng() * 0.24,
      rArmJit: 0.88 + rng() * 0.24,
      lLegJit: 0.88 + rng() * 0.24,
      rLegJit: 0.88 + rng() * 0.24,
      shoulderTilt: (rng() * 2 - 1) * 0.16,
      jawBase: 0.08 + rng() * 0.20,
      twitchRate: 0.55 + rng() * 0.95,
      f1: rng(),
      f2: rng(),
      f3: rng(),
    },
  };
  rig.asym.attackSide = rig.asym.domArm === 1 ? 1 : -1;
  for (let i = 0; i < 4; i++) rig.fJit[i] = 0.80 + rng() * 0.40;
  return rig;
}

/**
 * Lazily / seed initialise `inf.rig`. Idempotent; tolerates missing or partial fields.
 * @param {object} inf
 */
export function initRig(inf) {
  if (!inf || typeof inf !== 'object') return;
  const existing = inf.rig;
  if (existing && existing.__rig === RIG_VERSION) return;
  inf.rig = createRig(inf);
  // Compute an initial pose immediately so drawInfected works even before updateRig is called.
  updateRig(inf, 0, null);
}

// ---------------------------------------------------------------------------
// Mode resolution
// ---------------------------------------------------------------------------

function resolveMode(inf, mode, legs, arms, anim) {
  let m = mode;
  if (!m && anim) m = anim.mode;
  if (typeof m !== 'string' || !VALID_MODES[m]) m = null;
  if (!m) {
    const st = inf.state;
    if (st === 'climb' || st === 'cross') m = 'climb';
    else if (st === 'attack') m = 'attack';
    else if (st === 'stagger') m = 'stagger';
    else if (st === 'smash') m = 'smash';
    else if (st === 'flare') m = 'flare';
    else if (st === 'dead' || inf.dead) m = 'dead';
    else {
      let spd = 0;
      let moving = false;
      if (anim) {
        spd = num(anim.speed, 0);
        moving = typeof anim.moving === 'boolean' ? anim.moving : spd > 0.04;
      } else {
        const v = Math.hypot(num(inf.vx, 0), num(inf.vy, 0));
        moving = v > 4;
        spd = clamp(v / 80, 0, 1);
      }
      if (legs === 0) m = 'crawl';
      else if (legs === 1) m = 'hop';
      else if (moving && spd > 0.55) m = 'run';
      else if (moving) m = 'walk';
      else m = 'idle';
    }
  }
  if (m === 'dead') return m;
  // Physical consistency: no legs => crawl (worm-style), one leg + walk/run => hop.
  if (m === 'walk' || m === 'run') {
    if (legs === 0) m = 'crawl';
    else if (legs === 1) m = 'hop';
  } else if (m === 'hop' && legs === 0) {
    m = 'crawl';
  } else if (m === 'crawl' && legs >= 2 && arms === 0) {
    // armless biped that happens to be tagged crawl: keep crawling on knees/shoulders? If moving, walk reads better.
    // Respect the explicit hint unless it is clearly a legless body; leave as-is.
  }
  return m;
}

// ---------------------------------------------------------------------------
// updateRig — soft-body pose simulation
// ---------------------------------------------------------------------------

/**
 * Advance the procedural pose of an infected and write `inf.rig`.
 * @param {object} inf
 * @param {number} dt seconds (clamped internally; NaN/negative => 0)
 * @param {string|null} [mode] optional mode override
 */
export function updateRig(inf, dt, mode) {
  if (!inf || typeof inf !== 'object') return;
  let rig = inf.rig;
  if (!rig || rig.__rig !== RIG_VERSION) {
    initRig(inf);
    rig = inf.rig;
    if (!rig) return;
  }
  let dtc = num(dt, 0);
  if (dtc < 0) dtc = 0;
  if (dtc > 0.05) dtc = 0.05; // long-frame safety (sub-stepping is unnecessary at game dt <= 0.05)

  const b = inf.body && typeof inf.body === 'object' ? inf.body : null;
  const type = String(inf.type || (inf.spec && inf.spec.id) || '').toLowerCase();
  const tm = TYPE_MOD[type] || TYPE_DEF;

  // ---- body resolution ----
  const laV = b && b.leftArm !== undefined ? num(b.leftArm, 1) : 1;
  const raV = b && b.rightArm !== undefined ? num(b.rightArm, 1) : 1;
  const llV = b && b.leftLeg !== undefined ? num(b.leftLeg, 1) : 1;
  const rlV = b && b.rightLeg !== undefined ? num(b.rightLeg, 1) : 1;
  const lenAL = laV > 0.02 ? clamp(laV, 0.25, 2.2) : 0;
  const lenAR = raV > 0.02 ? clamp(raV, 0.25, 2.2) : 0;
  const lenLL = llV > 0.02 ? clamp(llV, 0.25, 2.2) : 0;
  const lenLR = rlV > 0.02 ? clamp(rlV, 0.25, 2.2) : 0;
  const armCount = (lenAL > 0 ? 1 : 0) + (lenAR > 0 ? 1 : 0);
  const legCount = (lenLL > 0 ? 1 : 0) + (lenLR > 0 ? 1 : 0);
  rig.presentArmL = lenAL > 0;
  rig.presentArmR = lenAR > 0;
  rig.presentLegL = lenLL > 0;
  rig.presentLegR = lenLR > 0;
  rig.armL.present = lenAL > 0;
  rig.armR.present = lenAR > 0;
  rig.legL.present = lenLL > 0;
  rig.legR.present = lenLR > 0;

  const radius = num(inf.radius, 14) > 1 ? num(inf.radius, 14) : 14;
  const scale = clamp(num(inf.scale, 1), 0.55, 2.4);
  const R = radius * (tm.size || 1) * (0.88 + 0.12 * scale);
  const bulk = clamp(b ? num(b.bulk, 1) : 1, 0.4, 2.6);
  const bulkF = 0.74 + 0.26 * bulk;
  const torsoMul = clamp(b ? num(b.torso, 1) : 1, 0.45, 2.2) * tm.torso;
  const L = 1.80 * R * torsoMul;
  const limbThick = clamp(b ? num(b.limbThickness, 1) : 1, 0.3, 3);
  const spineFlex = clamp((b ? num(b.spine, 0.12) : 0.12) / 0.12, 0.5, 2.8);
  rig.spineFlex = spineFlex;
  rig.R = R;
  rig.L = L;
  rig.bulkF = bulkF;
  rig.torsoMul = torsoMul;
  rig.torsoW = 0.64 * R * bulkF * (0.9 + 0.1 * Math.min(limbThick, 2));
  rig.shoulderHalf = 0.72 * R * bulkF * tm.shoulder;
  rig.armW1 = 0.36 * R * bulkF * tm.armThick * limbThick;
  rig.armW2 = 0.28 * R * bulkF * tm.armThick * limbThick;
  rig.legW1 = 0.42 * R * bulkF * tm.legThick * limbThick;
  rig.legW2 = 0.32 * R * bulkF * tm.legThick * limbThick;
  rig.headR = 0.42 * R * tm.head * clamp(b ? num(b.head, 1) : 1, 0.4, 2.2);
  rig.jawScale = tm.jaw * clamp(b ? num(b.jaw, 1) : 1, 0.3, 2.2);
  rig.clawMul = tm.claw * clamp(b ? num(b.claw, 1) : 1, 0.3, 2.2);
  const specTint = inf.spec && inf.spec.tint;
  rig.hot = (inf.isBrute || type === 'brute' || inf.isElite || specTint === 'brute' || specTint === 'elite' || (inf.tier | 0) >= 3) ? 1 : 0;
  rig.kind = type;
  rig.clawN = (rig.clawMul >= 1.18 || type === 'brute' || type === 'stalker') ? 4 : 3;
  rig.fingerW = clamp(R * 0.085 * Math.sqrt(rig.clawMul), 1.15, 3.4);

  // limb length jitter (asymmetric ±10–15%) + resolved body limb multipliers
  const a = rig.asym;
  rig.armL.lenMul = lenAL; rig.armR.lenMul = lenAR;
  rig.legL.lenMul = lenLL; rig.legR.lenMul = lenLR;
  rig.armL.jit = a.lArmJit; rig.armR.jit = a.rArmJit;
  rig.legL.jit = a.lLegJit; rig.legR.jit = a.rLegJit;

  // ---- animation hints ----
  const anim = inf.anim && typeof inf.anim === 'object' ? inf.anim : null;
  const angle = num(inf.angle, 0);
  let spd = 0;
  if (anim) spd = clamp(num(anim.speed, 0), 0, 1.3);
  const m = resolveMode(inf, mode, legCount, armCount, anim);
  if (m !== rig.mode) {
    rig.mode = m;
    rig.modeT = 0;
  } else {
    rig.modeT += dtc;
  }
  if (m === 'walk' || m === 'run' || m === 'crawl' || m === 'hop') {
    if (spd <= 0) {
      if (anim && anim.moving) spd = 0.5;
      else spd = 0.45;
    }
  }
  rig.speed = damp(rig.speed, spd, 8, dtc);
  const spdS = rig.speed;

  // ---- clocks ----
  const t = (rig.t += dtc);
  let freq = 0;
  switch (m) {
    case 'walk': freq = 1.12 + 0.52 * spdS; break;
    case 'run': freq = 2.05 + 0.55 * spdS; break;
    case 'crawl': freq = 0.70 + 0.42 * spdS; break;
    case 'hop': freq = 1.25 + 0.50 * spdS; break;
    case 'climb': freq = 1.65; break;
    case 'idle': freq = 0.27; break;
    case 'flare': freq = 0.55; break;
    case 'stagger': freq = 2.0; break;
    case 'smash': freq = 1 / 1.45; break;
    case 'attack': freq = 1.1; break;
    default: freq = 0;
  }
  // archetype cadence flavour: ponderous brutes, twitchy runners/stalkers
  if (type === 'brute') freq *= 0.58;
  else if (type === 'runner' || type === 'stalker') freq *= 1.12;
  rig.phase += TAU * freq * dtc;
  if (rig.phase > 4096) rig.phase -= TAU * Math.floor(rig.phase / TAU);
  const ph = rig.phase;

  // ---- turning lag ----
  if (dtc > 0) {
    const dA = angleDiff(angle, rig.lastAngle);
    const tr = clamp(dA / dtc, -9, 9);
    rig.turnLag = damp(rig.turnLag, tr, 11, dtc);
  }
  rig.lastAngle = angle;

  // ---- twitch scheduler ----
  const rateMul = (m === 'attack' || m === 'smash' || m === 'stagger') ? 0.35
    : (m === 'idle' ? 1.25 : m === 'dead' ? 0 : 0.85);
  if (t >= rig.twitchT && rateMul > 0) {
    rig.twitchKind = Math.floor(rigRand(rig) * 5) % 5;
    rig.twitchSign = rigRand(rig) < 0.5 ? -1 : 1;
    rig.twitchEnv = 1;
    rig.twitchT = t + (0.55 + rigRand(rig) * 2.0) / (a.twitchRate * rateMul);
  }
  rig.twitchEnv = damp(rig.twitchEnv, 0, 8.5, dtc);
  const twEnv = rig.twitchEnv;
  const twKind = rig.twitchKind;
  const twSign = rig.twitchSign;

  // ---- mode parameters ----
  const animAtk = anim ? anim.attack : undefined;
  const hasAtk = typeof animAtk === 'number' && isFinite(animAtk);
  const atk = hasAtk ? clamp(animAtk, 0, 1) : 0;
  const f1 = a.f1 * TAU;
  const f2 = a.f2 * TAU;

  let swayT = 0;
  let waveAmp = 0;
  let wavePhase = 0;
  let waveK = 3.2;
  let waveFull = 0;         // 1 = full-body wave (worms), 0 = head-weighted
  let lunge = 0;
  let crouch = 0;
  let arch = 0;
  let stretch = 1;
  let leanT = 0;
  let shoulderSwing = 0;
  let jawT = 0.15;
  let baseShiver = 0.15;
  let headBob = 0;
  let coil = 0;
  let strike = 0;
  let wind = 0;
  let slam = 0;

  switch (m) {
    case 'idle': {
      const legless = legCount === 0;
      const slow = Math.sin(ph + f1);
      swayT = R * (legless ? 0.12 : 0.07) * slow + R * 0.025 * Math.sin(ph * 2.3 + f2);
      waveAmp = legless ? R * 0.20 : R * 0.025;
      wavePhase = ph;
      waveK = 4.0;
      waveFull = legless ? 1 : 0;
      lunge = R * 0.04;
      crouch = legless ? 0.10 : 0.06;
      arch = -R * 0.035 + R * 0.02 * slow;
      leanT = 0.12;
      shoulderSwing = 0.03 * slow;
      jawT = a.jawBase + 0.10 + 0.09 * Math.sin(ph * 1.6 + f2) + (legless ? 0.10 : 0);
      baseShiver = 0.28;
      break;
    }
    case 'walk': {
      swayT = R * 0.19 * Math.sin(ph + f1 * 0.4) + R * 0.05 * Math.sin(ph * 2.1 + f2);
      waveAmp = R * 0.03;
      wavePhase = ph * 2.0;
      waveK = 3.0;
      lunge = R * 0.05;
      crouch = 0.12;
      arch = R * 0.045 * Math.sin(ph * 2 + 0.5);
      leanT = 0.34 + 0.28 * spdS;
      shoulderSwing = 0.20 * Math.sin(ph + 0.7);
      jawT = a.jawBase + 0.14 + 0.10 * Math.sin(ph + 1.1);
      baseShiver = 0.12;
      break;
    }
    case 'run': {
      swayT = R * 0.10 * Math.sin(ph + f1 * 0.3);
      waveAmp = R * 0.045;
      wavePhase = ph * 2.0;
      waveK = 2.6;
      lunge = R * 0.13;
      crouch = 0.20;
      arch = R * 0.05;
      leanT = 0.88 + 0.25 * spdS;
      shoulderSwing = 0.16 * Math.sin(ph + 0.4);
      jawT = 0.32 + 0.15 * Math.sin(ph * 2 + 0.3);
      baseShiver = 0.10;
      break;
    }
    case 'crawl': {
      if (armCount === 0 && legCount === 0) {
        // Worm / torso-only: strong S-wave + peristaltic surge.
        waveAmp = R * (0.40 + 0.12 * spdS);
        wavePhase = ph;
        waveK = 4.3;
        waveFull = 1;
        swayT = 0;
        lunge = R * (0.08 + 0.15 * Math.sin(ph * 2 + 0.4));
        stretch = 1.0 + 0.10 * Math.sin(ph * 2 + 1.2);
        crouch = 0.08;
        arch = 0;
        leanT = 0.28;
        shoulderSwing = 0.22 * Math.sin(ph + 0.8);
        jawT = 0.34 + 0.30 * (0.5 + 0.5 * Math.sin(ph * 2 + 0.9));
        baseShiver = 0.25;
        headBob = R * 0.16 * Math.max(0, Math.sin(ph * 2 + 0.2));
      } else if (armCount === 0) {
        // Armless torso dragging itself on two paddling legs: hitched, lurching crawl.
        swayT = R * 0.20 * Math.sin(ph + 0.6 + f1 * 0.4);
        waveAmp = R * 0.12;
        wavePhase = ph;
        waveK = 3.8;
        waveFull = 1;
        lunge = R * (0.08 + 0.12 * Math.sin(ph * 2 + 0.5));
        stretch = 1.04;
        crouch = 0.18;
        arch = R * 0.05 * Math.sin(ph + 0.3);
        leanT = 0.36;
        shoulderSwing = 0.28 * Math.sin(ph + 0.5);
        jawT = 0.26 + 0.17 * Math.sin(ph * 2 + 0.4);
        baseShiver = 0.18;
        headBob = R * 0.08 * Math.max(0, Math.sin(ph * 2 + 0.5));
      } else {
        const single = armCount === 1;
        const ws = rig.presentArmL ? -1 : 1;
        swayT = single ? R * 0.25 * Math.sin(ph + ws * 0.7) : R * 0.12 * Math.sin(ph + 0.5);
        waveAmp = R * (single ? 0.10 : 0.065);
        wavePhase = ph;
        waveK = 3.4;
        waveFull = 1;
        lunge = R * (0.10 + 0.07 * Math.sin(ph * 2 + 0.6));
        stretch = 1.05;
        crouch = 0.16;
        arch = single ? R * 0.08 * Math.sin(ph + 0.4) : -R * 0.03;
        leanT = 0.30;
        shoulderSwing = single ? 0.26 * Math.sin(ph + ws * 0.5) : 0.22 * Math.sin(ph + 0.6);
        jawT = 0.22 + 0.15 * Math.sin(ph * 2 + 0.6) + (single ? 0.06 : 0);
        baseShiver = 0.16;
        headBob = R * 0.10 * Math.max(0, Math.sin(ph * 2 + 0.5));
      }
      break;
    }
    case 'hop': {
      const tripod = armCount >= 2 && type !== 'hopper';
      const hs = Math.sin(ph);
      lunge = R * (0.10 + 0.18 * hs);
      swayT = R * (tripod ? 0.14 : 0.32) * Math.sin(ph * 0.5 + f1);
      waveAmp = R * 0.035;
      wavePhase = ph * 2;
      waveK = 3.0;
      crouch = 0.16 + 0.10 * (0.5 - 0.5 * Math.cos(ph));
      arch = R * 0.06 * hs;
      leanT = (tripod ? 0.55 : 0.32) + 0.15 * hs;
      shoulderSwing = (tripod ? 0.26 : 0.12) * Math.sin(ph + (tripod ? 0 : 0.9));
      jawT = 0.22 + 0.12 * Math.sin(ph * 2 + 0.7) + (armCount === 0 ? 0.10 : 0);
      baseShiver = 0.15;
      break;
    }
    case 'climb': {
      swayT = R * 0.20 * Math.sin(ph + 0.5 + f1 * 0.3);
      waveAmp = R * 0.04;
      wavePhase = ph * 2;
      waveK = 3.2;
      lunge = R * (0.22 + 0.08 * Math.sin(ph + 0.4));
      crouch = 0.05;
      arch = -R * 0.05 + R * 0.04 * Math.sin(ph * 2);
      stretch = 1.02;
      leanT = 0.68;
      shoulderSwing = 0.26 * Math.sin(ph + 0.3);
      jawT = 0.40 + 0.16 * Math.sin(ph * 2 + 0.6);
      baseShiver = 0.22;
      headBob = R * 0.08 * Math.max(0, Math.sin(ph + 0.2));
      break;
    }
    case 'flare': {
      swayT = R * 0.07 * Math.sin(t * 5.2 + f1);
      waveAmp = R * 0.025;
      wavePhase = t * 5.2;
      waveK = 3.0;
      lunge = R * 0.20 + R * 0.035 * Math.sin(t * 9.1 + f2);
      crouch = 0.12;
      arch = -R * 0.05;
      leanT = 0.55;
      shoulderSwing = 0.10 * Math.sin(t * 8.3 + f1);
      jawT = 0.30 + 0.16 * Math.sin(t * 6.3 + f1);
      baseShiver = 0.6;
      break;
    }
    case 'attack': {
      const ap = hasAtk ? atk : clamp(0.55 + 0.3 * Math.sin(rig.modeT * 6.5), 0, 1);
      coil = smoothstep(0, 0.42, ap) * (1 - smoothstep(0.42, 0.60, ap));
      strike = smoothstep(0.42, 0.64, ap) * (1 - 0.22 * smoothstep(0.84, 1, ap));
      lunge = R * (-0.30 * coil + 0.46 * strike);
      leanT = -0.45 * coil + 0.95 * strike;
      const atkSide = a.attackSide;
      swayT = R * (0.07 * Math.sin(ph) + 0.12 * coil * atkSide + 0.10 * strike * atkSide);
      crouch = 0.24 * coil + 0.04 * strike;
      arch = -R * 0.11 * coil + R * 0.07 * strike;
      shoulderSwing = 0.30 * coil * atkSide - 0.34 * strike * atkSide;
      jawT = clamp(0.22 + 0.48 * coil + 0.34 * strike, 0, 1.05);
      baseShiver = 0.12;
      break;
    }
    case 'stagger': {
      const k = Math.exp(-rig.modeT * 2.3);
      const fl = rig.modeT * 13.0;
      lunge = R * (-0.34 * k + 0.06 * Math.sin(fl * 0.6) * k);
      leanT = -1.0 * k;
      swayT = R * 0.42 * k * Math.sin(fl + f1);
      waveAmp = R * 0.06 * k;
      wavePhase = fl;
      waveK = 3.0;
      crouch = 0.18 * k + 0.06;
      arch = R * 0.10 * k;
      shoulderSwing = 0.25 * k * Math.sin(fl + 0.7);
      jawT = 0.28 + 0.34 * k;
      baseShiver = 0.2 + 0.5 * k;
      break;
    }
    case 'smash': {
      // Infected AI reports wind-up progress 0..1; the wall impact lands AT 1.0, then
      // smashImpactPulse counts down 0.2 -> 0 during the follow-through.
      const ap2 = hasAtk ? atk : (((rig.modeT / 1.45) % 1) + 1) % 1;
      const pulse = clamp(num(inf.smashImpactPulse, 0) / 0.2, 0, 1);
      wind = smoothstep(0, 0.55, ap2) * (1 - smoothstep(0.62, 0.90, ap2));
      let slamV = smoothstep(0.62, 1.0, ap2);
      if (pulse > 0 && ap2 < 0.05) slamV = Math.max(slamV, smoothstep(0.0, 0.30, pulse));
      slam = slamV;
      lunge = R * (-0.26 * wind + 0.50 * slam);
      leanT = -0.55 * wind + 0.95 * slam;
      swayT = R * 0.10 * Math.sin(ph + 0.6);
      waveAmp = R * 0.02;
      wavePhase = ph * 2;
      waveK = 2.5;
      crouch = 0.10 * wind + 0.14 * slam;
      arch = -R * 0.10 * wind + R * 0.08 * slam;
      stretch = 1.0 + 0.04 * wind - 0.05 * slam;
      shoulderSwing = 0.08 * Math.sin(ph + 0.5);
      jawT = clamp(0.22 + 0.55 * wind + 0.20 * slam, 0, 1.05);
      baseShiver = 0.12;
      break;
    }
    case 'dead': {
      lunge = R * 0.04;
      crouch = 0.25;
      arch = R * 0.06;
      stretch = 0.95;
      swayT = R * 0.16 * (a.f1 - 0.5);
      leanT = 0;
      jawT = 0.30;
      baseShiver = 0;
      break;
    }
    default: break;
  }
  if (m !== 'dead' && m !== 'idle') {
    // look target nudges head / upper body
    if (anim && typeof anim.lookAngle === 'number' && isFinite(anim.lookAngle)) {
      const lo = clamp(angleDiff(anim.lookAngle, angle), -0.9, 0.9);
      rig.lookOff = damp(rig.lookOff, lo, 9, dtc);
    } else {
      rig.lookOff = damp(rig.lookOff, 0, 9, dtc);
    }
    swayT += -rig.lookOff * R * 0.10;
  } else {
    rig.lookOff = damp(rig.lookOff, 0, 8, dtc);
  }
  swayT += -rig.turnLag * R * 0.055;

  // ---- springs ----
  if (dtc > 0) {
    rig.swayV += ((swayT - rig.sway) * 105 - rig.swayV * 13) * dtc;
    rig.sway += rig.swayV * dtc;
  }
  rig.lean = damp(rig.lean, leanT, 9, dtc);
  rig.jaw = damp(rig.jaw, clamp(jawT + (twKind === 2 ? twSign * twEnv * 0.35 : 0), 0, 1.15), 15, dtc);

  // ---- limb-loss asymmetry: dropped shoulder/hip, caved torso side, lean toward missing side ----
  const dropArmL = lenAL > 0 ? 0 : 1;
  const dropArmR = lenAR > 0 ? 0 : 1;
  const dropLegL = lenLL > 0 ? 0 : 1;
  const dropLegR = lenLR > 0 ? 0 : 1;
  const armlessBal = dropArmL && dropArmR ? 0.62 : 1; // armless torsos hunch evenly instead of leaning to one side
  rig.dropArmL = dropArmL; rig.dropArmR = dropArmR;
  rig.dropLegL = dropLegL; rig.dropLegR = dropLegR;
  const missL = dropArmL * armlessBal + dropLegL * 0.72;
  const missR = dropArmR * armlessBal + dropLegR * 0.72;
  rig.missL = missL; rig.missR = missR;
  const missingLean = missR - missL; // + => right side damaged => lean toward +Y (right)
  rig.missingLean = missingLean;

  // ---- spine (5 nodes, hip -> neck) ----
  const shiverTotal = baseShiver + (twKind === 3 ? twEnv * 1.5 : 0);
  const headJerk = (twKind === 0 ? twSign * twEnv * R * 0.34 : 0)
    + shiverTotal * R * 0.028 * Math.sin(t * 49.3 + f1);
  const spineLen = L * stretch * (1 - 0.10 * crouch);
  const leanPx = lunge + rig.lean * R * 0.30 * stretch;
  const sp = rig.sp;
  const tw = rig.torsoW;
  const sw = rig.sw;
  const swL = rig.swL, swR = rig.swR;
  const flex = rig.spineFlex || 1;
  const waveAmpF = waveAmp * (0.55 + 0.45 * flex);
  const archF = arch * (0.72 + 0.28 * flex);
  for (let k = 0; k < 5; k++) {
    const u = k * 0.25;
    const env = waveFull ? 1 : (0.15 + 0.85 * u);
    const y = rig.sway * (0.35 + 0.65 * u)
      + waveAmpF * Math.sin(wavePhase - u * waveK) * env
      + archF * Math.sin(PI * u)
      + missingLean * R * (0.085 * u + 0.05 * Math.sin(PI * u))
      + headJerk * u * u
      + shiverTotal * R * 0.022 * Math.sin(t * 55.1 + f1 + k * 1.31);
    const x = (u - 0.5) * spineLen + leanPx * (0.30 + 0.70 * u);
    sp[2 * k] = x;
    sp[2 * k + 1] = y;
    const baseW = tw * TORSO_PROFILE[k] * (1 + 0.10 * crouch * (k === 3 ? 1 : 0.4));
    sw[k] = baseW;
    // caved side on missing limbs: shoulder/chest pinch on the missing-arm side, hip pinch on missing-leg side
    const armZone = k >= 2 ? (k === 2 ? 0.62 : 1) : 0.16;
    const legZone = k <= 1 ? 1 : 0.14;
    swL[k] = baseW * (1 - 0.22 * dropArmL * armZone - 0.15 * dropLegL * legZone);
    swR[k] = baseW * (1 - 0.22 * dropArmR * armZone - 0.15 * dropLegR * legZone);
  }

  // ---- anchors from spine ----
  const n3x = sp[6], n3y = sp[7], n4x = sp[8], n4y = sp[9], n2x = sp[4], n2y = sp[5];
  let stx = n4x - n2x, sty = n4y - n2y;
  let stl = Math.sqrt(stx * stx + sty * sty) || 1;
  stx /= stl; sty /= stl;
  const snx = -sty, sny = stx; // toward +Y (right/near)
  const shTilt = a.shoulderTilt + shoulderSwing + (twKind === 1 ? twSign * twEnv * 0.22 : 0);
  const shFwd = shTilt * R * 0.55;
  const shHalf = rig.shoulderHalf * (1 - 0.04 * crouch);
  // missing-arm side: shoulder pulled inward + rotated back (reads as a dropped shoulder)
  const shHalfR = shHalf * (1 - 0.38 * dropArmR);
  const shHalfL = shHalf * (1 - 0.38 * dropArmL);
  const shBackR = dropArmR * R * 0.26;
  const shBackL = dropArmL * R * 0.26;
  rig.shRx = n3x + snx * shHalfR + stx * (shFwd - shBackR);
  rig.shRy = n3y + sny * shHalfR + sty * (shFwd - shBackR);
  rig.shLx = n3x - snx * shHalfL - stx * (shFwd + shBackL);
  rig.shLy = n3y - sny * shHalfL - sty * (shFwd + shBackL);
  // pelvis: blend of hip + waist nodes
  const pcx = sp[0] * 0.58 + sp[2] * 0.42;
  const pcy = sp[1] * 0.58 + sp[3] * 0.42;
  let htx0 = sp[2] - sp[0], hty0 = sp[3] - sp[1];
  let htl = Math.sqrt(htx0 * htx0 + hty0 * hty0) || 1;
  htx0 /= htl; hty0 /= htl;
  const hnx = -hty0, hny = htx0;
  const hipBase = R * 0.36 * bulkF * (legCount === 0 ? 0.80 : 1);
  const hipHalfR = hipBase * (1 - 0.32 * dropLegR);
  const hipHalfL = hipBase * (1 - 0.32 * dropLegL);
  const hipFwd = -shTilt * R * 0.45;
  const hipBackR = dropLegR * R * 0.17;
  const hipBackL = dropLegL * R * 0.17;
  rig.hipRx = pcx + hnx * hipHalfR + htx0 * (hipFwd - hipBackR);
  rig.hipRy = pcy + hny * hipHalfR + hty0 * (hipFwd - hipBackR);
  rig.hipLx = pcx - hnx * hipHalfL - htx0 * (hipFwd + hipBackL);
  rig.hipLy = pcy - hny * hipHalfL - hty0 * (hipFwd + hipBackL);

  // ---- limbs ----
  for (let si = 0; si < 2; si++) {
    const side = si === 0 ? -1 : 1;
    const arm = si === 0 ? rig.armL : rig.armR;
    const leg = si === 0 ? rig.legL : rig.legR;
    const isDom = a.domArm === si;
    const isWeak = a.weakLeg === si;
    const shX = si === 0 ? rig.shLx : rig.shRx;
    const shY = si === 0 ? rig.shLy : rig.shRy;
    const hiX = si === 0 ? rig.hipLx : rig.hipRx;
    const hiY = si === 0 ? rig.hipLy : rig.hipRy;
    const lenA = arm.lenMul, lenL = leg.lenMul;

    // defaults: lazy reach + planted stance
    let handTx = shX + R * 1.00;
    let handTy = shY * 0.8 + side * R * 0.18;
    let handSpread = 0.35;
    let footTx = hiX - R * (0.58 + 0.12 * lenL);
    let footTy = hiY + side * R * (0.34 + 0.12 * lenL + (isWeak ? 0.08 : 0));
    const lp = ph + (si === 1 ? PI : 0);

    switch (m) {
      case 'idle': {
        if (legCount === 0) {
          const wob = 0.5 + 0.5 * Math.sin(ph + side * 0.7);
          handTx = shX + R * (1.08 + 0.08 * Math.sin(ph * 2 + side));
          handTy = shY * 0.45 + side * R * (0.30 + 0.06 * wob);
          handSpread = 0.42 + 0.15 * Math.sin(ph * 1.3 + side * 2);
        } else {
          if (legCount === 1) {
            footTx = hiX - R * 0.20;
            footTy = hiY + side * R * 0.28;
          }
          handTx = shX + R * ((isDom ? 1.02 : 0.84) + 0.04 * Math.sin(ph + side));
          handTy = shY * 0.82 + side * R * (isDom ? 0.30 : 0.42);
          handSpread = (isDom ? 0.45 : 0.28) + 0.08 * Math.sin(ph * 1.7 + side);
        }
        break;
      }
      case 'walk': {
        const cs = Math.cos(lp);
        const lift = Math.sin(lp) < 0 ? -Math.sin(lp) : 0;
        const stride = R * (0.58 + 0.26 * spdS) * (isWeak ? 0.52 : 1);
        footTx = hiX - R * (0.40 + 0.12 * lenL + (isWeak ? 0.16 : 0)) + stride * cs + lift * R * 0.10;
        footTy = hiY + side * R * (0.30 + 0.10 * lenL + 0.24 * (1 - lift * 0.7) + (isWeak ? 0.07 : 0));
        if (isDom) {
          handTx = shX + R * (1.36 + 0.10 * Math.sin(ph * 0.5 + f1));
          handTy = shY * 0.42 + side * R * (0.28 + 0.05 * Math.sin(lp));
          handSpread = 0.66 + 0.12 * Math.sin(ph);
        } else {
          handTx = shX + R * (1.12 + 0.14 * cs);
          handTy = shY * 0.92 + side * R * (0.28 + 0.06 * Math.sin(lp));
          handSpread = 0.32 + 0.12 * cs;
        }
        break;
      }
      case 'run': {
        const cs = Math.cos(lp);
        const lift = Math.sin(lp) < 0 ? -Math.sin(lp) : 0;
        const stride = R * (0.86 + 0.22 * spdS) * (isWeak ? 0.72 : 1);
        footTx = hiX - R * (0.26 + 0.10 * lenL + (isWeak ? 0.08 : 0)) + stride * cs + lift * R * 0.08;
        footTy = hiY + side * R * (0.22 + 0.08 * lenL + 0.22 * (1 - lift * 0.75));
        const pump = 0.10 * Math.cos(ph + (si === 1 ? 0 : PI));
        handTx = shX + R * ((isDom ? 1.42 : 1.26) + pump);
        handTy = shY * 0.42 + side * R * (isDom ? 0.26 : 0.36);
        handSpread = 0.82 + 0.12 * Math.sin(ph * 2 + side);
        break;
      }
      case 'crawl': {
        if (armCount > 0) {
          const clp = armCount >= 2 ? lp : ph;
          const r = 0.5 + 0.5 * Math.cos(clp);
          const lift = Math.sin(clp) < 0 ? -Math.sin(clp) : 0;
          handTx = shX + R * (0.60 + 0.78 * r + 0.06 * lift) + (armCount === 1 ? -R * 0.10 * Math.sin(clp) : 0);
          handTy = shY * 0.42 + side * R * (0.24 + 0.46 * (1 - r) + 0.12 * lift);
          handSpread = 0.30 + 0.60 * r + 0.10 * lift;
        }
        if (legCount > 0) {
          if (armCount === 0) {
            // armless: legs do the pulling — big alternating frog-kick stride
            const cs = Math.cos(lp);
            const lift = Math.sin(lp) < 0 ? -Math.sin(lp) : 0;
            footTx = hiX - R * (0.34 + 0.10 * lenL) + R * (0.62 + 0.12 * spdS) * cs * (isWeak ? 0.62 : 1) + lift * R * 0.10;
            footTy = hiY + side * R * (0.30 + 0.10 * lenL + 0.24 * (1 - lift * 0.65));
          } else {
            const lp2 = lp + 0.6;
            footTx = hiX - R * (0.66 + 0.12 * lenL) + R * 0.15 * Math.cos(lp2) * (isWeak ? 0.4 : 1);
            footTy = hiY + side * R * (0.32 + 0.10 * lenL + 0.07 * Math.sin(lp2));
          }
        }
        break;
      }
      case 'hop': {
        const hs = Math.sin(ph);
        if (legCount >= 2) {
          const cs = Math.cos(lp);
          footTx = hiX - R * (0.28 + 0.10 * lenL) + R * (0.50 + 0.2 * spdS) * cs;
          footTy = hiY + side * R * (0.24 + 0.10 * lenL);
        } else if (legCount === 1) {
          footTx = hiX - R * (0.34 + 0.16 * Math.max(0, hs)) + R * 0.30 * Math.max(0, -hs) + R * 0.06;
          footTy = hiY + side * R * 0.10;
        }
        if (armCount >= 2 && type === 'hopper') {
          // one-legged hopper: arms flung wide for balance, pawing the air
          handTx = shX + R * (0.86 + 0.16 * Math.sin(lp));
          handTy = shY * 1.10 + side * R * (0.72 + 0.20 * Math.sin(lp * 2 + 0.6));
          handSpread = 0.60 + 0.25 * Math.sin(lp + 1.1);
        } else if (armCount >= 2) {
          // tripod: knuckle-walking crutches, arms planted alternately
          const r = 0.5 + 0.5 * Math.cos(lp);
          handTx = shX + R * (0.98 + 0.42 * r);
          handTy = shY * 0.34 + side * R * (0.34 + 0.14 * (1 - r));
          handSpread = 0.20 + 0.12 * r;
        } else if (armCount === 1) {
          const r = 0.5 + 0.5 * Math.cos(ph + 0.5);
          handTx = shX + R * (0.96 + 0.42 * r);
          handTy = shY * 0.45 + side * R * (0.28 + 0.10 * (1 - r));
          handSpread = 0.22 + 0.12 * r;
        }
        break;
      }
      case 'climb': {
        const r = 0.5 + 0.5 * Math.cos(lp);
        handTx = shX + R * (1.00 + 0.36 * r);
        handTy = shY * 0.40 + side * R * (0.20 + 0.16 * (1 - r));
        handSpread = 0.72 + 0.18 * r;
        const kp = lp + 1.0;
        const ks = Math.sin(kp);
        footTx = hiX - R * (0.40 + 0.26 * Math.max(0, ks)) - R * 0.20 * Math.max(0, -ks);
        footTy = hiY + side * R * (0.26 + 0.12 * Math.cos(kp));
        break;
      }
      case 'flare': {
        const trem = Math.sin(t * 10.7 + side * 1.9 + f1);
        handTx = shX + R * (1.24 + 0.08 * Math.sin(t * 8.3 + side * 2.2 + f2));
        handTy = shY * 0.42 + side * R * (0.26 + 0.07 * Math.sin(t * 7.1 + side));
        handSpread = 0.80 + 0.15 * trem;
        footTx = hiX - R * (0.58 + 0.10 * lenL) + R * 0.06 * Math.sin(t * 6.1 + (si === 1 ? PI : 0));
        footTy = hiY + side * R * (0.36 + 0.10 * lenL + (isWeak ? 0.08 : 0));
        break;
      }
      case 'attack': {
        const prim = isDom;
        if (prim) {
          handTx = shX + R * (0.74 - 0.10 * coil + 0.80 * strike);
          handTy = lerp(shY, 0, 0.5) + side * R * (0.62 + 0.30 * coil) - side * R * 1.22 * strike;
          handSpread = 0.35 + 0.66 * Math.max(coil, strike);
        } else {
          handTx = shX + R * (0.68 - 0.10 * coil + 0.72 * strike);
          handTy = lerp(shY, 0, 0.5) + side * R * (0.50 + 0.28 * coil - 0.06 * strike);
          handSpread = 0.30 + 0.62 * Math.max(coil, strike);
        }
        footTx = hiX - R * (0.55 + 0.12 * lenL + 0.25 * strike + (isWeak ? 0.12 : 0) + 0.12 * coil);
        footTy = hiY + side * R * (0.34 + 0.10 * lenL + 0.08 * strike + (isWeak ? 0.06 : 0));
        break;
      }
      case 'stagger': {
        const k = Math.exp(-rig.modeT * 2.3);
        const fl = rig.modeT * 13.0;
        const wob = 0.55 + 0.45 * k;
        handTx = shX + R * (0.30 + 0.22 * Math.sin(fl + side * 1.7 + f1) * wob + 0.15 * k);
        handTy = shY * 0.84 + side * R * (0.40 + 0.30 * k + 0.16 * Math.cos(fl * 0.83 + side * 0.9 + f1));
        handSpread = clamp(0.55 + 0.3 * Math.sin(fl * 1.2 + side + f1), 0.1, 1);
        footTx = hiX - R * (0.46 + 0.10 * lenL) + R * 0.24 * Math.sin(fl * 0.9 + (si === 1 ? PI : 0)) * k;
        footTy = hiY + side * R * (0.38 + 0.10 * lenL + 0.14 * k + 0.08 * Math.cos(fl + (si === 1 ? PI : 0)) * k);
        break;
      }
      case 'smash': {
        handTx = shX + R * (0.95 + 0.36 * wind + 0.62 * slam);
        handTy = lerp(shY, 0, 0.32) + side * R * (0.14 + 0.14 * wind + 0.56 * slam);
        handSpread = 0.28 + 0.46 * wind + 0.26 * slam;
        footTx = hiX - R * (0.52 + 0.12 * lenL + 0.16 * wind - 0.10 * slam);
        footTy = hiY + side * R * (0.36 + 0.12 * lenL + 0.12 * wind + 0.06 * slam);
        break;
      }
      case 'dead': {
        handTx = shX + R * (0.22 + 0.28 * a.f2);
        handTy = shY * 0.9 + side * R * (0.50 + 0.20 * a.f1);
        handSpread = 0.55;
        footTx = hiX - R * (0.42 + 0.20 * a.f1) + (si === 1 ? R * 0.3 : -R * 0.2);
        footTy = hiY + side * R * (0.42 + 0.18 * a.f2);
        break;
      }
      default: break;
    }

    // shiver + twitch jitter on targets
    const jit = shiverTotal * R * 0.05 * Math.sin(t * 61.7 + si * 2.3 + f1);
    handTx += jit;
    handTy += jit * 0.7 * side;
    footTx += jit * 0.35;
    if (twKind === 1 && twEnv > 0.01) {
      handTx += twSign * twEnv * R * 0.18 * (isDom ? 1 : 0.5);
      handTy += twSign * twEnv * R * 0.13 * side;
    }

    // soft target follow: hands/feet lag body & mode changes slightly (springy, less "snappy")
    if (!arm.txInit) {
      arm.tx = handTx; arm.ty = handTy; arm.txInit = true;
      leg.tx = footTx; leg.ty = footTy; leg.txInit = true;
    } else if (dtc > 0) {
      arm.tx = damp(arm.tx, handTx, 24, dtc);
      arm.ty = damp(arm.ty, handTy, 24, dtc);
      leg.tx = damp(leg.tx, footTx, 26, dtc);
      leg.ty = damp(leg.ty, footTy, 26, dtc);
    }
    handTx = arm.tx; handTy = arm.ty;
    footTx = leg.tx; footTy = leg.ty;

    // ---- arm solve / stump ----
    arm.sx = shX;
    arm.sy = shY;
    arm.w1 = rig.armW1 * (0.82 + 0.18 * lenA * arm.jit);
    arm.w2 = rig.armW2 * (0.82 + 0.18 * lenA * arm.jit);
    if (arm.present) {
      const l1 = 0.76 * R * tm.armLen * lenA * arm.jit;
      const l2 = 0.80 * R * tm.armLen * lenA * arm.jit;
      solveIK(shX, shY, handTx, handTy, l1, l2, side);
      arm.ex = IK_OUT[0]; arm.ey = IK_OUT[1];
      arm.hx = IK_OUT[2]; arm.hy = IK_OUT[3];
      const ddx = arm.hx - arm.ex, ddy = arm.hy - arm.ey;
      const dl = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
      arm.dx = ddx / dl; arm.dy = ddy / dl;
      arm.ang = Math.atan2(arm.dy, arm.dx);
      arm.spread = clamp(handSpread, 0, 1.2);
    } else {
      // ragged stump points forward-outward
      const ux = 0.56, uy = side * 0.83;
      const ul = Math.sqrt(ux * ux + uy * uy) || 1;
      arm.stubX = ux / ul; arm.stubY = uy / ul;
      arm.stubLen = R * 0.56 * bulkF * arm.jit;
    }

    // ---- leg solve / stump ----
    leg.sx = hiX;
    leg.sy = hiY;
    leg.w1 = rig.legW1 * (0.84 + 0.16 * leg.jit) * (legCount === 1 ? 1.14 : 1);
    leg.w2 = rig.legW2 * (0.84 + 0.16 * leg.jit) * (legCount === 1 ? 1.14 : 1);
    if (leg.present) {
      let l1 = 0.80 * R * tm.legLen * lenL * leg.jit;
      let l2 = 0.80 * R * tm.legLen * lenL * leg.jit;
      if (legCount === 1) { l1 *= 1.04; l2 *= 1.04; }
      solveLeg(hiX, hiY, footTx, footTy, l1, l2, side);
      leg.ex = IK_OUT[0]; leg.ey = IK_OUT[1];
      leg.hx = IK_OUT[2]; leg.hy = IK_OUT[3];
      const ddx = leg.hx - leg.ex, ddy = leg.hy - leg.ey;
      const dl = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
      leg.dx = ddx / dl; leg.dy = ddy / dl;
      leg.ang = Math.atan2(leg.dy, leg.dx);
    } else {
      // ragged stump trails backward-outward
      const ux = -0.73, uy = side * 0.68;
      const ul = Math.sqrt(ux * ux + uy * uy) || 1;
      leg.stubX = ux / ul; leg.stubY = uy / ul;
      leg.stubLen = R * 0.54 * bulkF * leg.jit;
    }
  }

  // ---- head / jaw ----
  const hfx = stx, hfy = sty;
  const hpx = -hfy, hpy = hfx;
  const lookOff = clamp(rig.lookOff, -0.85, 0.85);
  const lat = Math.sin(lookOff) * R * 0.30
    + (twKind === 0 ? twSign * twEnv * R * 0.24 : 0);
  const gap = rig.headR * (0.86 + 0.10 * crouch) * (1 - 0.18 * crouch);
  rig.headX = n4x + hfx * (gap + headBob) + hpx * lat;
  rig.headY = n4y + hfy * (gap + headBob) + hpy * lat;
  rig.headAng = lookOff * 0.72 + (twKind === 0 ? twSign * twEnv * 0.5 : 0)
    + (m === 'idle' ? 0.06 * Math.sin(t * 1.3 + f1) : 0);
  rig.jawOpen = rig.jaw + (twKind === 2 ? twSign * twEnv * 0.15 : 0) + 0.025 * Math.sin(t * 21.3 + f2);

  rig.poseReady = true;
}

// ---------------------------------------------------------------------------
// Infected silhouette drawing
// ---------------------------------------------------------------------------

/**
 * Draws a ragged, cauterized stump at a missing limb joint. Reads at 1x and under bloom:
 * white-hot sleeve with a white rim → dark charred core filling the last half of the stump
 * (opaque cool charcoal, not a cut-out) + deep split → dim "cold tissue" torn flaps & twitching nubs.
 */
function drawStump(ctx, rig, limb, col, coolCol, isArm, hot) {
  const sx = limb.sx, sy = limb.sy, sl = limb.stubLen;
  const dx = limb.stubX, dy = limb.stubY;
  const ang = Math.atan2(dy, dx);
  const ex = sx + dx * sl, ey = sy + dy * sl;
  const w = Math.max(limb.w1, rig.R * 0.26); // guaranteed visual presence
  const t = rig.t;
  const conv = (rig.twitchKind === 4 ? rig.twitchEnv : 0)
    + (rig.mode === 'stagger' ? Math.exp(-rig.modeT * 2.0) : 0) + 0.22;
  const sd = rig.asym.f1 * TAU + (isArm ? 1.3 : 0.4);
  const amp = 0.26 + 0.58 * clamp(conv, 0, 1.4);

  // 1) white-hot stump sleeve (flared, ends slightly before the cut so its rim rings the char)
  ctx.strokeStyle = col;
  ctx.lineWidth = w * 1.20;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(sx + dx * sl * 0.88, sy + dy * sl * 0.88);
  ctx.stroke();

  // 2) dim torn flaps fanning past the cut (cooled tissue, less bloom than live limb)
  const flapLen = w * 0.62;
  ctx.strokeStyle = coolCol;
  ctx.lineWidth = Math.max(1.4, w * 0.36);
  ctx.beginPath();
  for (let j = 0; j < 3; j++) {
    const off = j - 1; // -1..1 across the stump axis
    const bx = ex - dx * w * 0.26 - dy * w * 0.60 * off;
    const by = ey - dy * w * 0.26 + dx * w * 0.60 * off;
    const fanA = ang + off * 0.42 + Math.sin(t * (7.3 + j * 2.1) + sd + j * 1.9) * (0.08 + 0.22 * conv);
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(fanA) * flapLen, by + Math.sin(fanA) * flapLen);
  }
  ctx.stroke();

  // 3) two twitchy torn nubs sprouting from the rim (cool tissue)
  ctx.lineWidth = Math.max(1.5, w * 0.42);
  ctx.beginPath();
  for (let j = 0; j < 2; j++) {
    const side = j === 0 ? 1 : -1;
    const wob = Math.sin(t * (8.5 + j * 3.7) + sd + j * 2.4) * amp + side * 0.56;
    const na = ang + wob;
    const bx = ex - dy * side * w * 0.34, by = ey + dx * side * w * 0.34;
    const nl = w * (1.10 + 0.26 * Math.sin(t * 6.3 + j * 1.9 + sd));
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(na) * nl, by + Math.sin(na) * nl);
  }
  ctx.stroke();

  // 4) cauterized craters: opaque dark core filling the last ~half of the stump (white rim survives around it)
  ctx.strokeStyle = hot ? C_CHAR_HOT : C_CHAR;
  ctx.lineWidth = w * 0.82;
  ctx.beginPath();
  ctx.moveTo(sx + dx * sl * 0.46, sy + dy * sl * 0.46);
  ctx.lineTo(sx + dx * sl * 0.99, sy + dy * sl * 0.99);
  ctx.stroke();
  ctx.fillStyle = hot ? C_CHAR_HOT : C_CHAR;
  ctx.beginPath();
  ctx.ellipse(ex + dx * w * 0.04, ey + dy * w * 0.04, w * 0.44, w * 0.36, ang, 0, TAU);
  ctx.fill();
  // deep split down the middle of the char
  ctx.strokeStyle = C_CHAR_DEEP;
  ctx.lineWidth = Math.max(1.6, w * 0.32);
  ctx.beginPath();
  ctx.moveTo(sx + dx * sl * 0.42, sy + dy * sl * 0.42);
  ctx.lineTo(ex + dx * w * 0.10, ey + dy * w * 0.10);
  ctx.stroke();
}

/** Draws 3–4 thin spidery fingers with brighter hooked tips. */
function drawHandFingers(ctx, rig, limb, stemCol, tipCol) {
  const n = rig.clawN;
  const spread = limb.spread;
  const len = rig.R * rig.clawMul * (0.26 + 0.34 * spread) * limb.jit;
  const fan = 0.26 + 0.78 * spread;
  const base = limb.ang;
  const px = limb.hx + limb.dx * limb.w2 * 0.30;
  const py = limb.hy + limb.dy * limb.w2 * 0.30;
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
    const ang = base + f * fan + (rig.asym.f2 - 0.5) * 0.14;
    const fl = len * rig.fJit[i] * (1 - 0.14 * Math.abs(f));
    const mx = px + Math.cos(ang) * fl * 0.62;
    const my = py + Math.sin(ang) * fl * 0.62;
    const ta = ang - f * (0.52 - 0.24 * spread);
    FING_M[i * 2] = mx; FING_M[i * 2 + 1] = my;
    FING_T[i * 2] = mx + Math.cos(ta) * fl * 0.46;
    FING_T[i * 2 + 1] = my + Math.sin(ta) * fl * 0.46;
  }
  ctx.strokeStyle = stemCol;
  ctx.lineWidth = rig.fingerW;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    ctx.moveTo(px, py);
    ctx.lineTo(FING_M[i * 2], FING_M[i * 2 + 1]);
    ctx.lineTo(FING_T[i * 2], FING_T[i * 2 + 1]);
  }
  ctx.stroke();
  ctx.strokeStyle = tipCol;
  ctx.lineWidth = rig.fingerW * 0.82;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const mx = FING_M[i * 2], my = FING_M[i * 2 + 1];
    const tx = FING_T[i * 2], ty = FING_T[i * 2 + 1];
    ctx.moveTo(mx + (tx - mx) * 0.32, my + (ty - my) * 0.32);
    ctx.lineTo(tx, ty);
  }
  ctx.stroke();
}

function drawLimbShape(ctx, rig, limb, isArm, col, stemCol, tipCol, hot, coolCol) {
  if (!limb.present) {
    drawStump(ctx, rig, limb, col, coolCol, isArm, hot);
    return;
  }
  ctx.strokeStyle = col;
  ctx.lineWidth = limb.w1;
  ctx.beginPath();
  ctx.moveTo(limb.sx, limb.sy);
  ctx.lineTo(limb.ex, limb.ey);
  ctx.stroke();
  ctx.lineWidth = limb.w2;
  ctx.beginPath();
  ctx.moveTo(limb.ex, limb.ey);
  ctx.lineTo(limb.hx, limb.hy);
  ctx.stroke();
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.arc(limb.hx, limb.hy, limb.w2 * 0.60, 0, TAU);
  ctx.fill();
  if (isArm) drawHandFingers(ctx, rig, limb, stemCol, tipCol);
}

/** Gaping split-maw jaw wedge + fangs, drawn over the head. */
function drawJaw(ctx, rig, col) {
  const hx = rig.headX, hy = rig.headY, hr = rig.headR;
  const j = clamp(rig.jawOpen, 0, 1.15);
  const js = clamp(rig.jawScale, 0.4, 2.2);
  const ca = Math.cos(rig.headAng), sa = Math.sin(rig.headAng);
  const openA = 0.07 + 0.64 * j;
  const jawLen = hr * (0.90 + 0.80 * j) * (0.80 + 0.42 * js);
  const hingeF = hr * 0.26, hingeS = hr * 0.40;
  const fangLen = hr * (0.24 + 0.34 * j) * js;
  const fw = Math.max(1, hr * 0.11);
  ctx.fillStyle = col;
  ctx.strokeStyle = col;
  ctx.lineWidth = fw;
  for (let s = -1; s <= 1; s += 2) {
    const ang = s * openA;
    const cb = Math.cos(ang), sb = Math.sin(ang);
    const dx = ca * cb - sa * sb;
    const dy = sa * cb + ca * sb;
    const hx0 = hx + ca * hingeF - sa * (s * hingeS);
    const hy0 = hy + sa * hingeF + ca * (s * hingeS);
    const tipX = hx0 + dx * jawLen, tipY = hy0 + dy * jawLen;
    const bw = hr * 0.36, tw2 = hr * 0.07;
    const pxn = -dy, pyn = dx;
    ctx.beginPath();
    ctx.moveTo(hx0 + pxn * bw, hy0 + pyn * bw);
    ctx.lineTo(tipX + pxn * tw2, tipY + pyn * tw2);
    ctx.lineTo(tipX - pxn * tw2, tipY - pyn * tw2);
    ctx.lineTo(hx0 - pxn * bw, hy0 - pyn * bw);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tipX, tipY, tw2 * 1.25, 0, TAU);
    ctx.fill();
    // fangs hook inward
    const fangRot = -s * (0.60 + 0.24 * (1 - j));
    const cf = Math.cos(fangRot), sf = Math.sin(fangRot);
    const fdx = dx * cf - dy * sf;
    const fdy = dx * sf + dy * cf;
    ctx.beginPath();
    for (let fi = 0; fi < 2; fi++) {
      const k = fi === 0 ? 0.40 : 0.68;
      const cx = hx0 + dx * jawLen * k - pxn * (s * hr * 0.18);
      const cy = hy0 + dy * jawLen * k - pyn * (s * hr * 0.18);
      const fl = fangLen * (fi === 0 ? 1 : 0.82);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + fdx * fl, cy + fdy * fl);
    }
    ctx.stroke();
  }
}

/**
 * Draw a white-hot infected silhouette in world coordinates.
 * The renderer has already applied the camera transform; we only translate/rotate into body-local space.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} inf
 * @param {number} [now] seconds (unused for pose; pose lives on inf.rig)
 */
export function drawInfected(ctx, inf, now) {
  if (!ctx || !inf) return;
  let rig = inf.rig;
  if (!rig || rig.__rig !== RIG_VERSION) {
    initRig(inf);
    rig = inf.rig;
    if (!rig) return;
  }
  if (!rig.poseReady) updateRig(inf, 0, null);

  const hot = rig.hot === 1;
  const bodyCol = hot ? C_HOT_BODY : C_BODY;
  const nearCol = hot ? C_HOT_NEAR : C_NEAR;
  const farCol = hot ? C_HOT_FAR : C_FAR;
  const stemNear = hot ? C_HOT_FING_NEAR : C_FING_NEAR;
  const stemFar = hot ? C_HOT_FING_FAR : C_FING_FAR;
  const tipFar = hot ? '#d9d6ca' : '#cbc8bd';

  ctx.save();
  ctx.translate(num(inf.x, 0), num(inf.y, 0));
  ctx.rotate(num(inf.angle, 0));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const coolNear = hot ? C_COOL_NEAR_HOT : C_COOL_NEAR;
  const coolFar = hot ? C_COOL_FAR_HOT : C_COOL_FAR;
  // 1) far (left) limbs
  drawLimbShape(ctx, rig, rig.legL, false, farCol, stemFar, tipFar, hot, coolFar);
  drawLimbShape(ctx, rig, rig.armL, true, farCol, stemFar, tipFar, hot, coolFar);
  // 2) near (right) limbs
  drawLimbShape(ctx, rig, rig.legR, false, nearCol, stemNear, bodyCol, hot, coolNear);
  drawLimbShape(ctx, rig, rig.armR, true, nearCol, stemNear, bodyCol, hot, coolNear);

  // 3) torso polygon through the 5 spine nodes (asymmetric edges: missing-limb side is caved in)
  const sp = rig.sp, sw = rig.sw, swL = rig.swL, swR = rig.swR;
  const pts = POLY;
  let n = 0;
  let k, k0, k1, tx, ty, tl;
  // rear cap
  tx = sp[2] - sp[0]; ty = sp[3] - sp[1]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  const wRear = (swL[0] + swR[0]) * 0.5;
  pts[0] = sp[0] - (tx / tl) * wRear * 0.72;
  pts[1] = sp[1] - (ty / tl) * wRear * 0.72;
  n = 1;
  // left edge (node + (ty,-tx)*w)
  for (k = 0; k < 5; k++) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] + (ty / tl) * swL[k];
    pts[n * 2 + 1] = sp[2 * k + 1] - (tx / tl) * swL[k];
    n++;
  }
  // front cap (kept tight so the head reads as a distinct mass beyond the neck)
  tx = sp[8] - sp[6]; ty = sp[9] - sp[7]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  const wFront = (swL[4] + swR[4]) * 0.5;
  pts[n * 2] = sp[8] + (tx / tl) * wFront * 0.30;
  pts[n * 2 + 1] = sp[9] + (ty / tl) * wFront * 0.30;
  n++;
  // right edge (node - (ty,-tx)*w), reversed
  for (k = 4; k >= 0; k--) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] - (ty / tl) * swR[k];
    pts[n * 2 + 1] = sp[2 * k + 1] + (tx / tl) * swR[k];
    n++;
  }
  ctx.fillStyle = bodyCol;
  fillSmoothClosed(ctx, pts, n); // n = 12

  // 4) shoulder yoke + neck + head (merge masses)
  ctx.strokeStyle = bodyCol;
  ctx.lineWidth = rig.armW1 * 1.10;
  ctx.beginPath();
  ctx.moveTo(rig.shLx, rig.shLy);
  ctx.lineTo(rig.shRx, rig.shRy);
  ctx.stroke();
  ctx.lineWidth = sw[4] * 1.05;
  ctx.beginPath();
  ctx.moveTo(sp[8], sp[9]);
  ctx.lineTo(rig.headX - (rig.headX - sp[8]) * 0.25, rig.headY - (rig.headY - sp[9]) * 0.25);
  ctx.stroke();
  ctx.fillStyle = bodyCol;
  ctx.beginPath();
  ctx.ellipse(rig.headX, rig.headY, rig.headR * 1.08, rig.headR * 0.94, rig.headAng, 0, TAU);
  ctx.fill();

  // 5) gaping jaw
  drawJaw(ctx, rig, bodyCol);

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Survivor silhouettes
// ---------------------------------------------------------------------------

function survivorWeaponKind(s, opts) {
  const w = (opts && opts.weapon) || s.weapon;
  let id = (opts && opts.weaponId) || s.weaponId || (w && (w.id || w.short || w.name)) || '';
  id = String(id).toLowerCase();
  if (id.indexOf('shot') >= 0 || id.indexOf('br-') >= 0 || id.indexOf('br12') >= 0 || id.indexOf('breech') >= 0 || id.indexOf('breach') >= 0) return 1;
  if (id.indexOf('rifle') >= 0 || id.indexOf('sniper') >= 0 || id.indexOf('long') >= 0 || id.indexOf('dmr') >= 0) return 2;
  return 0;
}

/** Firearms drawn in local coords pointing +X, riding the near (right) side so the helmet stays clear. */
function drawWeapon(ctx, kind, R, gy, col) {
  const yc = R * 0.52 + gy;
  ctx.fillStyle = col;
  if (kind === 1) {
    // shotgun: chunky stock, wide barrel + tube, fat pump fore-end
    rrPath(ctx, R * 0.30, yc - R * 0.29, R * 0.64, R * 0.58, R * 0.12); ctx.fill();
    ctx.fillRect(R * 0.90, yc - R * 0.31, R * 0.68, R * 0.62);
    ctx.fillRect(R * 1.54, yc - R * 0.24, R * 1.76, R * 0.24);
    ctx.fillRect(R * 1.54, yc + R * 0.04, R * 1.62, R * 0.21);
    rrPath(ctx, R * 1.76, yc - R * 0.22, R * 0.78, R * 0.56, R * 0.13); ctx.fill();
    ctx.fillRect(R * 3.18, yc - R * 0.30, R * 0.18, R * 0.60);
  } else if (kind === 2) {
    // rifle: long thin barrel + scope tube with objective lens
    rrPath(ctx, R * 0.28, yc - R * 0.22, R * 0.64, R * 0.44, R * 0.10); ctx.fill();
    ctx.fillRect(R * 0.88, yc - R * 0.25, R * 0.76, R * 0.50);
    ctx.fillRect(R * 1.60, yc - R * 0.10, R * 2.12, R * 0.20);
    ctx.fillRect(R * 3.64, yc - R * 0.18, R * 0.19, R * 0.36);
    rrPath(ctx, R * 0.98, yc - R * 0.57, R * 1.10, R * 0.32, R * 0.15); ctx.fill();
    ctx.beginPath(); ctx.arc(R * 2.10, yc - R * 0.41, R * 0.19, 0, TAU); ctx.fill();
    ctx.fillRect(R * 1.24, yc + R * 0.22, R * 0.24, R * 0.36);
  } else {
    // carbine: compact receiver, short handguard, stubby barrel, magazine, top sight
    rrPath(ctx, R * 0.34, yc - R * 0.24, R * 0.56, R * 0.48, R * 0.10); ctx.fill();
    ctx.fillRect(R * 0.88, yc - R * 0.28, R * 0.74, R * 0.56);
    ctx.fillRect(R * 1.62, yc - R * 0.17, R * 0.62, R * 0.34);
    ctx.fillRect(R * 2.22, yc - R * 0.11, R * 1.00, R * 0.22);
    ctx.fillRect(R * 3.16, yc - R * 0.19, R * 0.18, R * 0.38);
    ctx.fillRect(R * 1.14, yc + R * 0.27, R * 0.24, R * 0.36);
    ctx.fillRect(R * 1.34, yc - R * 0.37, R * 0.26, R * 0.11);
  }
}

/** Small generic fingers for survivor hands. */
function drawSurvivorFingers(ctx, hx, hy, ang, R, spread, col, tipCol, phase) {
  const n = 3;
  const len = R * (0.20 + 0.18 * spread);
  const fan = 0.20 + 0.42 * spread;
  ctx.strokeStyle = col;
  ctx.lineWidth = Math.max(1.2, R * 0.085);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const f = (i - 1) * 1.0;
    const a = ang + f * fan + 0.05 * Math.sin(phase + i * 1.7);
    const fl = len * (1 - 0.12 * Math.abs(f));
    const mx = hx + Math.cos(a) * fl * 0.6, my = hy + Math.sin(a) * fl * 0.6;
    const ta = a - f * 0.25;
    ctx.moveTo(hx, hy);
    ctx.lineTo(mx, my);
    ctx.lineTo(mx + Math.cos(ta) * fl * 0.42, my + Math.sin(ta) * fl * 0.42);
  }
  ctx.stroke();
}

function drawLimb2(ctx, sx, sy, ex, ey, hx, hy, w1, w2, col) {
  ctx.strokeStyle = col;
  ctx.lineWidth = w1;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  ctx.lineWidth = w2;
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.arc(hx, hy, w2 * 0.66, 0, TAU);
  ctx.fill();
}

/** Builds a 5-node torso in SP_SURV + widths in SW_SURV. */
function buildSurvivorSpine(L, R, leanPx, swayPx, breath, wide) {
  const sp = SP_SURV, sw = SW_SURV;
  const tw = R * 0.68 * wide;
  const prof = [0.88, 0.76, 0.94, 1.04, 0.64];
  for (let k = 0; k < 5; k++) {
    const u = k * 0.25;
    sp[2 * k] = (u - 0.5) * L + leanPx * (0.3 + 0.7 * u);
    sp[2 * k + 1] = swayPx * u + Math.sin(u * PI) * R * 0.015;
    sw[k] = tw * prof[k] * (1 + 0.035 * breath * (k === 2 || k === 3 ? 1 : 0.3));
  }
}

/** Fills tapered smooth torso polygon from SP_SURV/SW_SURV (front cap tight so the head reads). */
function fillTorsoFromSpine(ctx, sp, sw) {
  const pts = POLY;
  let n = 0, k, k0, k1, tx, ty, tl;
  tx = sp[2] - sp[0]; ty = sp[3] - sp[1]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  pts[0] = sp[0] - (tx / tl) * sw[0] * 0.72; pts[1] = sp[1] - (ty / tl) * sw[0] * 0.72; n = 1;
  for (k = 0; k < 5; k++) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] + (ty / tl) * sw[k]; pts[n * 2 + 1] = sp[2 * k + 1] - (tx / tl) * sw[k]; n++;
  }
  tx = sp[8] - sp[6]; ty = sp[9] - sp[7]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  pts[n * 2] = sp[8] + (tx / tl) * sw[4] * 0.32; pts[n * 2 + 1] = sp[9] + (ty / tl) * sw[4] * 0.32; n++;
  for (k = 4; k >= 0; k--) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] - (ty / tl) * sw[k]; pts[n * 2 + 1] = sp[2 * k + 1] + (tx / tl) * sw[k]; n++;
  }
  fillSmoothClosed(ctx, pts, n);
}

function drawSurvivorActive(ctx, s, opts, now, R, seedN, kind, isPlayer, speed) {
  const bodyCol = isPlayer ? '#fffef6' : '#f2efe4';
  const nearCol = isPlayer ? '#f2efe3' : '#e3e0d5';
  const farCol = isPlayer ? '#c6c3b8' : '#b5b4aa';
  const gCol = isPlayer ? '#fffef8' : '#faf7ec';
  const stemNear = isPlayer ? '#d9d6c9' : '#cbc8bc';
  const stemFar = isPlayer ? '#a9a79c' : '#9c9b91';
  const wide = isPlayer ? 1.06 : 1.0;
  const sp0 = ((seedN % 6283) / 1000);
  const L = R * 1.76;
  const sp = SP_SURV, sw = SW_SURV;

  // gait / stance phase
  let ph, amp;
  const wp = s.walkPhase;
  if (typeof wp === 'number' && isFinite(wp)) {
    ph = wp * TAU;
    amp = typeof s.moving === 'boolean' ? (s.moving ? 1 : 0.0) : clamp(speed / 180, 0.25, 1);
  } else if (speed > 6) {
    ph = now * TAU * 1.5 + sp0;
    amp = clamp(speed / 210, 0.35, 1.15);
  } else {
    ph = now * 0.9 + sp0;
    amp = 0;
  }
  const movingK = clamp(amp * 1.25, 0, 1);
  const breath = Math.sin(now * 1.8 + sp0);
  const leanPx = R * (0.03 + 0.14 * amp);
  const swayPx = Math.sin(ph) * R * 0.07 * amp;
  buildSurvivorSpine(L, R, leanPx, swayPx, breath, wide);
  const n3x = sp[6], n3y = sp[7], n2x = sp[4], n2y = sp[5], n4x = sp[8], n4y = sp[9];
  let stx = n4x - n2x, sty = n4y - n2y;
  let stl = Math.sqrt(stx * stx + sty * sty) || 1;
  stx /= stl; sty /= stl;
  const snx = -sty, sny = stx;

  // anchors — broad shoulders, clear hips
  const shHalf = R * 0.94 * wide;
  const rSx = n3x + snx * shHalf, rSy = n3y + sny * shHalf;
  const lSx = n3x - snx * shHalf, lSy = n3y - sny * shHalf;
  const pcx = sp[0] * 0.58 + sp[2] * 0.42, pcy = sp[1] * 0.58 + sp[3] * 0.42;
  const hipHalf = R * 0.46 * wide;
  const rHx = pcx + snx * hipHalf, rHy = pcy + sny * hipHalf;
  const lHx = pcx - snx * hipHalf, lHy = pcy - sny * hipHalf;

  // legs (wide staggered combat stance; blend to stride when moving) — both clearly outside the torso
  const legL1 = R * 0.72, legL2 = R * 0.74;
  const legW1 = R * 0.46, legW2 = R * 0.36;
  let lFx = lHx + R * 0.78, lFy = lHy - R * 0.52;
  let rFx = rHx - R * 0.84, rFy = rHy + R * 0.60;
  if (movingK > 0.02) {
    const stride = R * (0.56 + 0.42 * amp);
    let lpL = ph + PI, lpR = ph;
    let cs = Math.cos(lpL), lift = Math.sin(lpL) < 0 ? -Math.sin(lpL) : 0;
    let tx = lHx - R * 0.10 + stride * cs + lift * R * 0.10;
    let ty = lHy - R * (0.32 + 0.16 * (1 - lift));
    lFx = lerp(lFx, tx, movingK); lFy = lerp(lFy, ty, movingK);
    cs = Math.cos(lpR); lift = Math.sin(lpR) < 0 ? -Math.sin(lpR) : 0;
    tx = rHx - R * 0.10 + stride * cs + lift * R * 0.10;
    ty = rHy + R * (0.32 + 0.16 * (1 - lift));
    rFx = lerp(rFx, tx, movingK); rFy = lerp(rFy, ty, movingK);
  }
  solveIK(lHx, lHy, lFx, lFy, legL1, legL2, 1);
  const lLex = IK_OUT[0], lLey = IK_OUT[1], lLhx = IK_OUT[2], lLhy = IK_OUT[3];
  solveIK(rHx, rHy, rFx, rFy, legL1, legL2, -1);
  const rLex = IK_OUT[0], rLey = IK_OUT[1], rLhx = IK_OUT[2], rLhy = IK_OUT[3];
  drawLimb2(ctx, lHx, lHy, lLex, lLey, lLhx, lLhy, legW1, legW2, farCol);
  ctx.fillStyle = farCol; ctx.beginPath(); ctx.ellipse(lLhx, lLhy, legW2 * 1.20, legW2 * 0.86, 0.35, 0, TAU); ctx.fill();
  drawLimb2(ctx, rHx, rHy, rLex, rLey, rLhx, rLhy, legW1, legW2, nearCol);
  ctx.fillStyle = nearCol; ctx.beginPath(); ctx.ellipse(rLhx, rLhy, legW2 * 1.20, legW2 * 0.86, -0.35, 0, TAU); ctx.fill();

  // hands / weapon (gentle breathing bob)
  const gy = R * 0.028 * Math.sin(now * 1.9 + sp0) + R * 0.022 * amp * Math.sin(ph * 2);
  const foreX = kind === 1 ? 1.98 : kind === 2 ? 1.88 : 1.80;
  const rHandX = R * 1.06, rHandY = R * 0.72 + gy;
  const lHandX = R * foreX, lHandY = R * 0.44 + gy;
  const armW1 = R * 0.40, armW2 = R * 0.32;
  // support (far/left) arm: long reach across to the handguard
  solveIK(lSx, lSy, lHandX, lHandY, R * 0.86, R * 0.94, -1);
  const lAex = IK_OUT[0], lAey = IK_OUT[1], lAhx = IK_OUT[2], lAhy = IK_OUT[3];
  // trigger (near/right) arm: shorter, elbow bowed out wide
  solveIK(rSx, rSy, rHandX, rHandY, R * 0.62, R * 0.70, 1);
  const rAex = IK_OUT[0], rAey = IK_OUT[1], rAhx = IK_OUT[2], rAhy = IK_OUT[3];
  const rAng = Math.atan2(rAhy - rAey, rAhx - rAex);
  const lAng = Math.atan2(lAhy - lAey, lAhx - lAex);

  // 1) pack behind torso (player: large rucksack block; squad: small pouch)
  const rearX = sp[0] - sw[0] * 0.72;
  if (isPlayer) {
    ctx.fillStyle = bodyCol;
    rrPath(ctx, rearX - R * 0.50, -R * 0.42, R * 0.60, R * 0.84, R * 0.17); ctx.fill();
    ctx.strokeStyle = nearCol;
    ctx.lineWidth = Math.max(1.4, R * 0.10);
    ctx.beginPath();
    ctx.moveTo(rearX - R * 0.36, -R * 0.30);
    ctx.lineTo(rearX - R * 0.36, R * 0.30);
    ctx.stroke();
  } else {
    ctx.fillStyle = nearCol;
    rrPath(ctx, rearX - R * 0.24, -R * 0.26, R * 0.30, R * 0.52, R * 0.10); ctx.fill();
  }

  // 2) torso
  ctx.fillStyle = bodyCol;
  fillTorsoFromSpine(ctx, sp, sw);

  // 3) shoulders, neck (helmet is drawn LAST so the head sits above the rifle line)
  ctx.strokeStyle = bodyCol;
  ctx.lineWidth = armW1 * 1.08;
  ctx.beginPath(); ctx.moveTo(lSx, lSy); ctx.lineTo(rSx, rSy); ctx.stroke();
  const hr = R * 0.46;
  const gap = hr * (0.94 + 0.06 * breath);
  const headX = n4x + stx * gap, headY = n4y + sty * gap;
  ctx.lineWidth = sw[4] * 1.18;
  ctx.beginPath(); ctx.moveTo(n4x, n4y); ctx.lineTo(n4x + stx * gap * 0.75, n4y + sty * gap * 0.75); ctx.stroke();
  if (isPlayer) {
    // armored collar bar behind the helmet
    ctx.strokeStyle = nearCol;
    ctx.lineWidth = Math.max(1.6, R * 0.20);
    ctx.beginPath();
    ctx.moveTo(n4x - snx * R * 0.46, n4y - sny * R * 0.46);
    ctx.lineTo(n4x + snx * R * 0.46, n4y + sny * R * 0.46);
    ctx.stroke();
  }

  // 4) far support arm laid along the chest to the handguard (dim tone separates it from the body)
  drawLimb2(ctx, lSx, lSy, lAex, lAey, lAhx, lAhy, armW1 * 1.04, armW2 * 1.04, farCol);

  // 5) weapon (rides the near side, in front of the chest)
  drawWeapon(ctx, kind, R, gy, gCol);

  // 6) trigger arm over the weapon + both hands
  drawLimb2(ctx, rSx, rSy, rAex, rAey, rAhx, rAhy, armW1, armW2, nearCol);
  drawSurvivorFingers(ctx, rAhx + Math.cos(rAng) * R * 0.12, rAhy + Math.sin(rAng) * R * 0.12, rAng - 0.25, R * 0.9, 0.26, nearCol, bodyCol, now * 0.7 + sp0);
  // support hand gripping the handguard (palm + two short knuckle strokes over the gun)
  ctx.fillStyle = nearCol;
  ctx.beginPath(); ctx.arc(lAhx, lAhy, armW2 * 0.80, 0, TAU); ctx.fill();
  ctx.strokeStyle = stemNear;
  ctx.lineWidth = Math.max(1.4, R * 0.10);
  ctx.beginPath();
  const fdx = Math.cos(lAng), fdy = Math.sin(lAng);
  for (let q = -1; q <= 1; q += 2) {
    ctx.moveTo(lAhx + fdx * R * 0.10 + fdy * q * R * 0.12, lAhy + fdy * R * 0.10 - fdx * q * R * 0.12);
    ctx.lineTo(lAhx + fdx * R * 0.36 + fdy * q * R * 0.20, lAhy + fdy * R * 0.36 - fdx * q * R * 0.20);
  }
  ctx.stroke();

  // 7) helmet / head on top (reads clearly above the rifle)
  ctx.fillStyle = bodyCol;
  ctx.beginPath(); ctx.ellipse(headX, headY, hr * 1.06, hr * 0.96, 0, 0, TAU); ctx.fill();
  // helmet brim / visor
  ctx.strokeStyle = farCol;
  ctx.lineWidth = Math.max(1.4, R * 0.15);
  ctx.beginPath();
  ctx.moveTo(headX + stx * hr * 0.42 - snx * hr * 0.54, headY + sty * hr * 0.42 - sny * hr * 0.54);
  ctx.lineTo(headX + stx * hr * 0.42 + snx * hr * 0.54, headY + sty * hr * 0.42 + sny * hr * 0.54);
  ctx.stroke();
  if (isPlayer) {
    // helmet crest ridge (identifiable from above)
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.4, R * 0.11);
    ctx.beginPath();
    ctx.moveTo(headX - stx * hr * 0.62, headY - sty * hr * 0.62);
    ctx.lineTo(headX + stx * hr * 0.66, headY + sty * hr * 0.66);
    ctx.stroke();
  }

  // 8) player-only gear: tall whip antenna off the rucksack + shoulder radio stub
  if (isPlayer) {
    ctx.strokeStyle = bodyCol;
    ctx.lineWidth = Math.max(1.8, R * 0.14);
    ctx.beginPath();
    ctx.moveTo(rearX - R * 0.36, -R * 0.36);
    ctx.quadraticCurveTo(rearX - R * 0.86, -R * 0.78, rearX - R * 0.70, -R * 1.52);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(rearX - R * 0.70, -R * 1.52, R * 0.14, 0, TAU); ctx.fill();
    ctx.strokeStyle = bodyCol;
    ctx.lineWidth = Math.max(1.5, R * 0.12);
    ctx.beginPath();
    ctx.moveTo(lSx - R * 0.06, lSy - R * 0.08);
    ctx.lineTo(lSx - R * 0.22, lSy - R * 0.66);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(lSx - R * 0.22, lSy - R * 0.66, R * 0.11, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(lSx - R * 0.02, lSy - R * 0.04, R * 0.20, 0, TAU); ctx.fill();
  }
}

function drawSurvivorDowned(ctx, s, opts, now, R, seedN, kind, isPlayer, dead) {
  const bodyCol = dead ? '#888c86' : (isPlayer ? '#e4e1d6' : '#d8d5ca');
  const nearCol = dead ? '#797d78' : (isPlayer ? '#cfccbf' : '#c2c0b5');
  const farCol = dead ? '#666b67' : (isPlayer ? '#a4a399' : '#98978d');
  const gCol = dead ? '#7e827d' : '#dcd9ce';
  const sp0 = ((seedN % 6283) / 1000);
  const L = R * 1.76;
  const twitch = dead ? 0 : Math.pow(Math.max(0, Math.sin(now * 1.95 + sp0 * 1.7)), 12);
  const breath = dead ? 0 : Math.sin(now * 1.15 + sp0);
  const sp = SP_SURV, sw = SW_SURV;
  const tw = R * 0.68 * (isPlayer ? 1.05 : 1);
  const prof = [0.88, 0.76, 0.94, 1.04, 0.64];

  // crumpled, slightly curled spine (lies across the facing axis)
  for (let k = 0; k < 5; k++) {
    const u = k * 0.25;
    sp[2 * k] = (u - 0.5) * L * 0.84 - R * 0.04 + (u - 0.5) * (u - 0.5) * R * 0.14;
    sp[2 * k + 1] = R * (0.34 - 0.68 * u) + Math.sin(u * PI) * R * 0.16
      + u * R * 0.06 * twitch + breath * R * 0.014 * (k > 1 ? 1 : 0.3);
    sw[k] = tw * prof[k] * (1 + 0.03 * breath);
  }
  const n3x = sp[6], n3y = sp[7], n4x = sp[8], n4y = sp[9];
  let stx = n4x - sp[4], sty = n4y - sp[5];
  let stl = Math.sqrt(stx * stx + sty * sty) || 1; stx /= stl; sty /= stl;
  const snx = -sty, sny = stx;
  const shHalf = R * 0.90, hipHalf = R * 0.45;
  const rSx = n3x + snx * shHalf, rSy = n3y + sny * shHalf;
  const lSx = n3x - snx * shHalf, lSy = n3y - sny * shHalf;
  const pcx = sp[0] * 0.58 + sp[2] * 0.42, pcy = sp[1] * 0.58 + sp[3] * 0.42;
  const rHx = pcx + snx * hipHalf, rHy = pcy + sny * hipHalf;
  const lHx = pcx - snx * hipHalf, lHy = pcy - sny * hipHalf;

  const legL1 = R * 0.72, legL2 = R * 0.74, legW1 = R * 0.46, legW2 = R * 0.36;
  const armW1 = R * 0.40, armW2 = R * 0.32;

  // dropped weapon lying beside the body
  ctx.save();
  ctx.translate(R * 0.86, R * 1.36);
  ctx.rotate(0.72 + 0.05 * Math.sin(now * 0.6 + sp0));
  drawWeapon(ctx, kind, R * 0.86, -R * 0.32, gCol);
  ctx.restore();

  // far leg: knee bent up/out; near leg: dragged back, splayed
  solveIK(lHx, lHy, lHx + R * (0.16 + 0.10 * twitch), lHy - R * 1.02, legL1, legL2, 1);
  const lLex = IK_OUT[0], lLey = IK_OUT[1], lLhx = IK_OUT[2], lLhy = IK_OUT[3];
  solveIK(rHx, rHy, rHx - R * 1.02, rHy + R * 0.48, legL1, legL2, -1);
  const rLex = IK_OUT[0], rLey = IK_OUT[1], rLhx = IK_OUT[2], rLhy = IK_OUT[3];
  drawLimb2(ctx, lHx, lHy, lLex, lLey, lLhx, lLhy, legW1, legW2, farCol);
  ctx.fillStyle = farCol; ctx.beginPath(); ctx.ellipse(lLhx, lLhy, legW2 * 1.20, legW2 * 0.86, 0.5, 0, TAU); ctx.fill();
  drawLimb2(ctx, rHx, rHy, rLex, rLey, rLhx, rLhy, legW1, legW2, nearCol);
  ctx.fillStyle = nearCol; ctx.beginPath(); ctx.ellipse(rLhx, rLhy, legW2 * 1.20, legW2 * 0.86, 0, 0, TAU); ctx.fill();

  // far arm flung up-left, twitching weakly
  const lHandX = lSx + R * (0.28 + 0.10 * twitch);
  const lHandY = lSy - R * (0.62 + 0.14 * twitch);
  solveIK(lSx, lSy, lHandX, lHandY, R * 0.72, R * 0.80, -1);
  const lAex = IK_OUT[0], lAey = IK_OUT[1], lAhx = IK_OUT[2], lAhy = IK_OUT[3];
  drawLimb2(ctx, lSx, lSy, lAex, lAey, lAhx, lAhy, armW1, armW2, farCol);
  drawSurvivorFingers(ctx, lAhx, lAhy, Math.atan2(lAhy - lAey, lAhx - lAex) + 0.2 * twitch, R * 0.9, 0.55 + 0.25 * twitch, farCol, farCol, now + sp0);

  // torso
  ctx.fillStyle = bodyCol;
  fillTorsoFromSpine(ctx, sp, sw);

  // shoulder yoke + neck + helmet
  ctx.strokeStyle = bodyCol;
  ctx.lineWidth = armW1 * 1.08;
  ctx.beginPath(); ctx.moveTo(lSx, lSy); ctx.lineTo(rSx, rSy); ctx.stroke();
  const hr = R * 0.46;
  const headX = n4x + stx * hr * 0.92 - R * 0.04 * twitch;
  const headY = n4y + sty * hr * 0.92 - R * 0.05 * twitch;
  ctx.lineWidth = sw[4] * 1.14;
  ctx.beginPath(); ctx.moveTo(n4x, n4y); ctx.lineTo(n4x + stx * hr * 0.5, n4y + sty * hr * 0.5); ctx.stroke();
  ctx.fillStyle = bodyCol;
  ctx.beginPath(); ctx.ellipse(headX, headY, hr * 1.05, hr * 0.96, 0.4 + 0.12 * twitch, 0, TAU); ctx.fill();
  ctx.strokeStyle = farCol; ctx.lineWidth = Math.max(1.4, R * 0.15);
  ctx.beginPath();
  ctx.moveTo(headX + R * 0.20, headY + hr * 0.28);
  ctx.lineTo(headX - R * 0.14, headY + hr * 0.58);
  ctx.stroke();

  // near arm bent on the ground, weak twitch
  const rHandX = rSx + R * (0.40 + 0.10 * twitch);
  const rHandY = rSy + R * (0.52 + 0.16 * twitch);
  solveIK(rSx, rSy, rHandX, rHandY, R * 0.62, R * 0.70, 1);
  const rAex = IK_OUT[0], rAey = IK_OUT[1], rAhx = IK_OUT[2], rAhy = IK_OUT[3];
  drawLimb2(ctx, rSx, rSy, rAex, rAey, rAhx, rAhy, armW1, armW2, nearCol);
  drawSurvivorFingers(ctx, rAhx, rAhy, Math.atan2(rAhy - rAey, rAhx - rAex) - 0.15, R * 0.9, 0.4 + 0.35 * twitch, nearCol, bodyCol, now + sp0 + 1);
}

/**
 * Draw a white-hot survivor silhouette (player or squad), active or downed.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} s  { x, y, angle, isPlayer, weapon/weaponId, state, radius, seed, walkPhase?, vx?, vy? }
 * @param {object} [opts] { now, isPlayer, weaponId, weapon, state, vx, vy }
 */
export function drawSurvivor(ctx, s, opts = {}) {
  if (!ctx || !s) return;
  opts = opts || {};
  let now = num(opts.now, num(s.now, 0));
  if (now > 1e5) now *= 0.001; // tolerate millisecond timestamps
  const isPlayer = opts.isPlayer != null ? !!opts.isPlayer : !!s.isPlayer;
  const state = opts.state || s.state || 'active';
  const x = num(s.x, 0), y = num(s.y, 0), ang = num(s.angle, 0);
  // visual presence: survivors read as armed humans at 1x; player slightly larger & hotter
  const baseR = clamp(num(s.radius, 14) > 1 ? num(s.radius, 14) : 14, 8, 26);
  const R = baseR * (isPlayer ? 1.18 : 1.12);
  const seedN = (typeof s.seed === 'string' ? hashSeed(s.seed) : ((s.seed >>> 0) || 7)) || 7;
  const vx = num(opts.vx, num(s.vx, 0)), vy = num(opts.vy, num(s.vy, 0));
  const speed = Math.sqrt(vx * vx + vy * vy);
  const kind = survivorWeaponKind(s, opts);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (state === 'downed') drawSurvivorDowned(ctx, s, opts, now, R, seedN, kind, isPlayer, false);
  else if (state === 'dead') drawSurvivorDowned(ctx, s, opts, now, R, seedN, kind, isPlayer, true);
  else drawSurvivorActive(ctx, s, opts, now, R, seedN, kind, isPlayer, speed);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Cooling corpses
// ---------------------------------------------------------------------------

function corpseHash(seed, i) {
  return frac(Math.sin(seed * 0.000137 + i * 12.9898 + 4.1414) * 43758.5453);
}

/**
 * Draw a collapsed, cooling corpse silhouette (dark gray, fading over t / ttl).
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} corpse { x, y, angle, body, rig?, scale, seed, type, t, ttl }
 * @param {number} [now]
 */
export function drawCorpse(ctx, corpse, now) {
  if (!ctx || !corpse) return;
  const age = Math.max(0, num(corpse.t, 0));
  const ttl = Math.max(0.5, num(corpse.ttl, 18));
  const p = clamp(age / ttl, 0, 1);
  const fade = p > 0.86 ? (1 - p) / 0.14 : 1;
  if (fade <= 0.01) return;

  const type = String(corpse.type || '').toLowerCase();
  const tm = TYPE_MOD[type] || TYPE_DEF;
  const baseRad = type === 'brute' ? 27 : type === 'stalker' ? 13 : 14;
  const sc = clamp(num(corpse.scale, 1), 0.55, 2.4);
  const R = num(corpse.radius, baseRad) * (0.88 + 0.12 * sc);
  const b = corpse.body && typeof corpse.body === 'object' ? corpse.body : null;
  const bulk = clamp(b ? num(b.bulk, 1) : (type === 'brute' ? 1.7 : 1), 0.4, 2.6);
  const bulkF = 0.74 + 0.26 * bulk;
  const L = 1.55 * R * clamp(b ? num(b.torso, 1) : 1, 0.45, 2.2) * tm.torso;
  const torsoW = 0.84 * R * bulkF;
  const shoulderHalf = 0.64 * R * bulkF * tm.shoulder;
  const headR = 0.44 * R * tm.head * clamp(b ? num(b.head, 1) : 1, 0.4, 2.2);
  const jawScale = tm.jaw * clamp(b ? num(b.jaw, 1) : 1, 0.3, 2.2);
  const seed = (typeof corpse.seed === 'string' ? hashSeed(corpse.seed) : ((corpse.seed >>> 0) || 29)) || 29;
  const j1 = corpseHash(seed, 1), j2 = corpseHash(seed, 2), j3 = corpseHash(seed, 3);
  const j4 = corpseHash(seed, 4), j5 = corpseHash(seed, 5), j6 = corpseHash(seed, 6);

  const la = b && b.leftArm !== undefined ? num(b.leftArm, 1) : 1;
  const ra = b && b.rightArm !== undefined ? num(b.rightArm, 1) : 1;
  const ll = b && b.leftLeg !== undefined ? num(b.leftLeg, 1) : 1;
  const rl = b && b.rightLeg !== undefined ? num(b.rightLeg, 1) : 1;

  // colour ramp: fresh #6c7473 -> old #30383a; cools + dims with progress
  const hotMix = 1 - p;
  const cr = Math.round(48 + 60 * hotMix);
  const cg = Math.round(56 + 60 * hotMix);
  const cb = Math.round(58 + 57 * hotMix);
  const col = 'rgb(' + cr + ',' + cg + ',' + cb + ')';
  const colFar = 'rgb(' + Math.round(cr * 0.76) + ',' + Math.round(cg * 0.76) + ',' + Math.round(cb * 0.78) + ')';
  const colCore = 'rgb(' + Math.min(255, cr + 26) + ',' + Math.min(255, cg + 25) + ',' + Math.min(255, cb + 22) + ')';
  const alphaBase = (0.40 + 0.40 * hotMix) * fade;

  ctx.save();
  ctx.translate(num(corpse.x, 0), num(corpse.y, 0));
  ctx.rotate(num(corpse.angle, 0));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = alphaBase;

  // twisted, collapsed spine
  const sp = SP_SURV, sw = SW_SURV;
  const prof = [0.88, 0.82, 0.95, 1.0, 0.62];
  for (let k = 0; k < 5; k++) {
    const u = k * 0.25;
    sp[2 * k] = (u - 0.5) * L * 0.90;
    sp[2 * k + 1] = R * ((u - 0.5) * 1.05 + Math.sin(u * PI) * (0.32 + 0.25 * j1));
    sw[k] = torsoW * prof[k] * (1 + 0.08 * Math.sin(u * 4 + j2 * 6));
  }
  const n3x = sp[6], n3y = sp[7], n4x = sp[8], n4y = sp[9];
  let stx = n4x - sp[4], sty = n4y - sp[5];
  let stl = Math.sqrt(stx * stx + sty * sty) || 1; stx /= stl; sty /= stl;
  const snx = -sty, sny = stx;
  const rSx = n3x + snx * shoulderHalf, rSy = n3y + sny * shoulderHalf;
  const lSx = n3x - snx * shoulderHalf, lSy = n3y - sny * shoulderHalf;
  const pcx = sp[0] * 0.58 + sp[2] * 0.42, pcy = sp[1] * 0.58 + sp[3] * 0.42;
  let htx0 = sp[2] - sp[0], hty0 = sp[3] - sp[1];
  let htl = Math.sqrt(htx0 * htx0 + hty0 * hty0) || 1; htx0 /= htl; hty0 /= htl;
  const hipHalf = R * 0.34 * bulkF;
  const rHx = pcx - hty0 * hipHalf, rHy = pcy + htx0 * hipHalf;
  const lHx = pcx + hty0 * hipHalf, lHy = pcy - htx0 * hipHalf;

  const armW1 = 0.33 * R * bulkF * tm.armThick, armW2 = 0.26 * R * bulkF * tm.armThick;
  const legW1 = 0.39 * R * bulkF * tm.legThick, legW2 = 0.30 * R * bulkF * tm.legThick;

  // far (left) limbs
  if (ll > 0.02) {
    const k = clamp(ll, 0.25, 2.2);
    solveIK(lHx, lHy, lHx - R * (0.20 + 0.50 * j2) * k, lHy - R * (0.55 + 0.45 * j3) * k,
      0.76 * R * tm.legLen * k, 0.76 * R * tm.legLen * k, 1);
    drawLimb2(ctx, lHx, lHy, IK_OUT[0], IK_OUT[1], IK_OUT[2], IK_OUT[3], legW1, legW2, colFar);
  } else {
    ctx.strokeStyle = colFar; ctx.lineWidth = legW1 * 1.05;
    ctx.beginPath(); ctx.moveTo(lHx, lHy); ctx.lineTo(lHx - R * 0.3, lHy - R * 0.28); ctx.stroke();
  }
  if (la > 0.02) {
    const k = clamp(la, 0.25, 2.2);
    solveIK(lSx, lSy, lSx + R * (0.10 + 0.55 * j3) * k, lSy - R * (0.55 + 0.50 * j4) * k,
      0.68 * R * tm.armLen * k, 0.74 * R * tm.armLen * k, -1);
    drawLimb2(ctx, lSx, lSy, IK_OUT[0], IK_OUT[1], IK_OUT[2], IK_OUT[3], armW1, armW2, colFar);
  } else {
    ctx.strokeStyle = colFar; ctx.lineWidth = armW1 * 1.05;
    ctx.beginPath(); ctx.moveTo(lSx, lSy); ctx.lineTo(lSx + R * 0.22, lSy - R * 0.26); ctx.stroke();
  }

  // near (right) limbs
  if (rl > 0.02) {
    const k = clamp(rl, 0.25, 2.2);
    solveIK(rHx, rHy, rHx - R * (0.30 + 0.55 * j4) * k, rHy + R * (0.50 + 0.55 * j5) * k,
      0.76 * R * tm.legLen * k, 0.76 * R * tm.legLen * k, -1);
    drawLimb2(ctx, rHx, rHy, IK_OUT[0], IK_OUT[1], IK_OUT[2], IK_OUT[3], legW1, legW2, col);
  } else {
    ctx.strokeStyle = col; ctx.lineWidth = legW1 * 1.05;
    ctx.beginPath(); ctx.moveTo(rHx, rHy); ctx.lineTo(rHx - R * 0.3, rHy + R * 0.28); ctx.stroke();
  }
  if (ra > 0.02) {
    const k = clamp(ra, 0.25, 2.2);
    solveIK(rSx, rSy, rSx + R * (0.15 + 0.65 * j5) * k, rSy + R * (0.45 + 0.55 * j6) * k,
      0.68 * R * tm.armLen * k, 0.74 * R * tm.armLen * k, 1);
    drawLimb2(ctx, rSx, rSy, IK_OUT[0], IK_OUT[1], IK_OUT[2], IK_OUT[3], armW1, armW2, col);
  } else {
    ctx.strokeStyle = col; ctx.lineWidth = armW1 * 1.05;
    ctx.beginPath(); ctx.moveTo(rSx, rSy); ctx.lineTo(rSx + R * 0.22, rSy + R * 0.26); ctx.stroke();
  }

  // torso
  const pts = POLY;
  let n = 0, k, k0, k1, tx, ty, tl;
  tx = sp[2] - sp[0]; ty = sp[3] - sp[1]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  pts[0] = sp[0] - (tx / tl) * sw[0] * 0.72; pts[1] = sp[1] - (ty / tl) * sw[0] * 0.72; n = 1;
  for (k = 0; k < 5; k++) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] + (ty / tl) * sw[k]; pts[n * 2 + 1] = sp[2 * k + 1] - (tx / tl) * sw[k]; n++;
  }
  tx = sp[8] - sp[6]; ty = sp[9] - sp[7]; tl = Math.sqrt(tx * tx + ty * ty) || 1;
  pts[n * 2] = sp[8] + (tx / tl) * sw[4] * 0.80; pts[n * 2 + 1] = sp[9] + (ty / tl) * sw[4] * 0.80; n++;
  for (k = 4; k >= 0; k--) {
    k0 = k > 0 ? k - 1 : 0; k1 = k < 4 ? k + 1 : 4;
    tx = sp[2 * k1] - sp[2 * k0]; ty = sp[2 * k1 + 1] - sp[2 * k0 + 1];
    tl = Math.sqrt(tx * tx + ty * ty) || 1;
    pts[n * 2] = sp[2 * k] - (ty / tl) * sw[k]; pts[n * 2 + 1] = sp[2 * k + 1] + (tx / tl) * sw[k]; n++;
  }
  ctx.fillStyle = col;
  fillSmoothClosed(ctx, pts, n);

  // shoulder yoke + neck + head
  ctx.strokeStyle = col;
  ctx.lineWidth = armW1 * 1.08;
  ctx.beginPath(); ctx.moveTo(lSx, lSy); ctx.lineTo(rSx, rSy); ctx.stroke();
  const hx = n4x + stx * headR * 0.55 - snx * R * 0.22 * (j2 - 0.3);
  const hy = n4y + sty * headR * 0.55 - sny * R * 0.22 * (j2 - 0.3);
  ctx.lineWidth = sw[4] * 1.30;
  ctx.beginPath(); ctx.moveTo(n4x, n4y); ctx.lineTo(hx, hy); ctx.stroke();
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.ellipse(hx, hy, headR * 1.08, headR * 0.94, 0.4 + (j3 - 0.5) * 0.9, 0, TAU);
  ctx.fill();
  // slack jaw wedges (cooled, no bright fangs)
  const ha = 0.4 + (j3 - 0.5) * 0.9;
  const hca = Math.cos(ha), hsa = Math.sin(ha);
  const openA = 0.10 + 0.30 * j4;
  for (let s = -1; s <= 1; s += 2) {
    const ang = s * openA;
    const cb = Math.cos(ang), sb = Math.sin(ang);
    const dx = hca * cb - hsa * sb, dy = hsa * cb + hca * sb;
    const x0 = hx + hca * headR * 0.25 - hsa * (s * headR * 0.38);
    const y0 = hy + hsa * headR * 0.25 + hca * (s * headR * 0.38);
    const jl = headR * (0.85 + 0.45 * j4) * (0.8 + 0.4 * jawScale);
    const bw = headR * 0.33;
    const pxn = -dy, pyn = dx;
    ctx.beginPath();
    ctx.moveTo(x0 + pxn * bw, y0 + pyn * bw);
    ctx.lineTo(x0 + dx * jl, y0 + dy * jl);
    ctx.lineTo(x0 - pxn * bw, y0 - pyn * bw);
    ctx.closePath();
    ctx.fill();
  }

  // residual heat: dim core + a couple of dying embers
  if (hotMix > 0.02) {
    ctx.globalAlpha = alphaBase * 0.55 * hotMix;
    ctx.fillStyle = colCore;
    ctx.beginPath();
    ctx.ellipse(sp[4], sp[5], torsoW * 0.50 * (0.7 + 0.3 * hotMix), torsoW * 0.34 * (0.7 + 0.3 * hotMix), 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alphaBase * 0.85 * hotMix * hotMix;
    ctx.fillStyle = '#9aa09a';
    ctx.beginPath(); ctx.arc(sp[4] + R * 0.10, sp[5] - R * 0.06, R * 0.10 + 0.6, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(hx, hy, headR * 0.26, 0, TAU); ctx.fill();
  }

  ctx.restore();
}
