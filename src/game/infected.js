// WZ-3: 잔열 (RESIDUAL HEAT) — infected creature AI, movement & state machine.
// Pure JS (no DOM). Consumed by Game (src/game/game.js) and rendered via rig.js.
// Contract: docs/ARCHITECTURE.md §5a, §8, §9a. Notes: docs/CREATURE_AI_NOTES.md.
//
// Exports: createInfected(type, x, y, rng, opts), updateInfected(inf, dt, game),
//          spawnDemoSwarm(game, count).
//
// ── Game integration (fields Game reads / writes) ─────────────────────────────
//   Writes by Game (tolerated every frame, sanitized):
//     inf.knockVx / inf.knockVy  additive knockback velocity (px/s); friction is applied here.
//     inf.staggerTimer           seconds of stagger remaining; cancels melee & smash wind-ups and
//                                stops all acting while it lasts. A brief flinch mid-climb / mid-cross
//                                only pauses progress and resumes if we are still on the wall when it
//                                ends (a big shove/knockback throws us off and cancels the traversal).
//     inf.heavyStagger           ONE-SHOT flag Gameplay sets (true) for heavy hits only: shove and
//                                orbital strike. Consumed (cleared) on the next updateInfected.
//                                Brute smash hyper-armor (ROUND2_FIX_PLAN §C): while an smasher
//                                (isBrute / spec.wallDamage > 0) is planted in 'smash', light staggers
//                                (gunfire: staggerTimer > 0 without heavyStagger) do NOT cancel the
//                                wind-up, reset smashCycle or move it off its anchor — they decay
//                                harmlessly and impacts stay on the wallAttackRate cadence. Only a
//                                heavy hit (heavyStagger === true) cancels the swing and resets the
//                                cycle. Non-brutes and brutes outside 'smash' stagger normally.
//                                Hit application also writes inf.hp / inf.dead / inf.knock*.
//   Animation handoff: inf.anim is updated in place every update (mode, moving, speed 0..1,
//     attack 0..1, lookAngle) and updateRig(inf, dt, inf.anim.mode) is called once at the end.
//   Timers exposed:
//     inf.windup        seconds remaining in the current melee wind-up (0 = not winding up).
//     inf.attackTimer   total duration of the current wind-up (0 when none); windupDuration aliases it.
//     inf.attackCd      seconds until the next melee wind-up may start.
//     inf.climbTimer    seconds remaining in the current wall climb (climbDuration = total).
//     inf.smashCycle    seconds until the next wall impact while in state 'smash'.
//     inf.targetKind    'survivor' | 'downed' | 'flare' | null (inf.targetType mirrors it).
//     inf.targetId      ref.id, 'player', or 'flare'.
//   Game services used (all guarded, optional): chooseTarget(inf), damageSurvivor(ref, dmg, inf),
//     damageWall(segment, dmg, inf), events.emit('climb_start' | 'infected_attack', payload),
//     wall[], infected[], player, squad, flare, phase.
//   Events emitted here: 'climb_start' {x,y,type}, 'infected_attack' {x,y,type}.
//     (wall_hit / wall_break are emitted by Game.damageWall; never emitted here.)
//
// ── States ────────────────────────────────────────────────────────────────────
//   approach  heading to a wall point / breach / flare / target
//   climb     clinging to & climbing the north face of the wall (climbTimer counting down)
//   cross     hauling over the wall or squeezing through a breached gap
//   hunt      closing on an accessible target (or pacing at the wall if it is unreachable)
//   attack    melee wind-up (anim.attack 0..1)
//   stagger   knocked back / reeling; no actions
//   smash     smasher (wallDamage > 0) planted at the wall, pounding its segment
//   flare     circling & clawing at the thermal lure (no damage dealt)
//   dead      pass-through (Game removes corpses)
//
// ── Determinism ───────────────────────────────────────────────────────────────
//   All variation is drawn from the rng passed to createInfected, or from hash01(seed, salt).
//   updateInfected never calls Math.random or game.rng.

import { ARCHETYPES, WORLD } from './config.js';
import { initRig, updateRig } from './rig.js';
import { clamp, approachAngle } from '../core/math.js';
import { mulberry32, hashSeed, shuffle } from '../core/rng.js';

// ─────────────────────────────────────────────────────────────────────────────
// Constants & fallbacks
// ─────────────────────────────────────────────────────────────────────────────

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

const FALLBACK_WORLD = {
  w: 1920, h: 1160, wallY: 540, wallX0: 170, wallX1: 1750, wallH: 36, segmentCount: 5,
};

const FALLBACK_SPEC = {
  id: 'walker', name: '보행자', en: 'SHAMBLER', tier: 1, weight: 1,
  hp: 55, speed: 38, damage: 8, attackRate: 1.15, attackRange: 28, radius: 14, scale: 1,
  climbTime: 2.6, wallDamage: 0, wallAttackRate: 0,
  body: { leftArm: 1, rightArm: 1, leftLeg: 1, rightLeg: 1, torso: 1, bulk: 1, head: 1, jaw: 1, claw: 1, spine: 0.12 },
  tint: 'white', ai: 'direct', prefer: 'nearest', knockbackMult: 1, staggerResist: 0,
};

/** World constants snapshotted from config (guarded against partial config). */
const W = (() => {
  const src = WORLD && typeof WORLD === 'object' ? WORLD : {};
  const w = Math.max(320, num(src.w, FALLBACK_WORLD.w));
  const h = Math.max(320, num(src.h, FALLBACK_WORLD.h));
  const wallY = num(src.wallY, FALLBACK_WORLD.wallY);
  let wallX0 = num(src.wallX0, FALLBACK_WORLD.wallX0);
  let wallX1 = num(src.wallX1, FALLBACK_WORLD.wallX1);
  if (wallX1 < wallX0 + 80) wallX1 = wallX0 + 80;
  wallX0 = Math.max(0, wallX0);
  wallX1 = Math.min(w, wallX1);
  return Object.freeze({
    w, h, wallY, wallX0, wallX1,
    wallH: num(src.wallH, FALLBACK_WORLD.wallH),
    segmentCount: Math.max(1, Math.floor(num(src.segmentCount, FALLBACK_WORLD.segmentCount))),
  });
})();

// Body defaults & seeded asymmetry amplitudes (0 always stays 0 = missing).
const BODY_DEFAULTS = {
  leftArm: 1, rightArm: 1, leftLeg: 1, rightLeg: 1, torso: 1, bulk: 1, head: 1, jaw: 1, claw: 1, spine: 0.12,
};
const BODY_ASYM = {
  leftArm: 0.12, rightArm: 0.12, leftLeg: 0.14, rightLeg: 0.14, torso: 0.07,
  bulk: 0.06, head: 0.07, jaw: 0.09, claw: 0.1, spine: 0.16,
};

const CRAWLER_TYPES = new Set(['crawler', 'one_arm_crawler', 'worm', 'armless']);
const HOPPER_TYPES = new Set(['hopper']);

// Spatial hash for cheap crowd separation (rebuilt once per frame per infected array).
const CELL = 96;
/** @type {WeakMap<object[], any>} */
const gridCache = new WeakMap();

let _nextId = 1;

// Reusable scratch objects (updateInfected is synchronous, never re-entrant).
const _a = {
  desVx: 0, desVy: 0, accel: 0, faceAngle: NaN, attack: 0, lookAngle: NaN, modeOverride: null,
  planted: false, // true while a brute is planted in 'smash' with hyper-armor (ignores light knock)
};
const _plan = { mode: 'climb', x: 0, y: 0, seg: null };
const _tgt = { kind: null, ref: null, id: null };
const EMPTY_GAME = Object.freeze({});

// ─────────────────────────────────────────────────────────────────────────────
// Tiny utilities
// ─────────────────────────────────────────────────────────────────────────────

function num(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

/** Deterministic uint32 → [0,1) hash for per-creature flavour. */
function hash01(seed, salt) {
  let h = ((seed | 0) ^ Math.imul((salt | 0) + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function wrapAngle(a) {
  if (a > Math.PI || a < -Math.PI) return Math.atan2(Math.sin(a), Math.cos(a));
  return a;
}

function emitEv(g, type, payload) {
  const ev = g && g.events;
  if (ev && typeof ev.emit === 'function') {
    try {
      ev.emit(type, payload);
    } catch (err) {
      // Partial/custom event buses must never break the simulation.
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Archetype helpers: body, classification, speed bursts, collision radius
// ─────────────────────────────────────────────────────────────────────────────

/** Resolve spec.body with seeded ±asymmetry. Missing parts (<= 0) stay exactly 0. */
function resolveBody(specBody, rng) {
  const sb = specBody && typeof specBody === 'object' ? specBody : {};
  const out = {};
  for (const k of Object.keys(BODY_DEFAULTS)) {
    const raw = sb[k];
    const base = num(raw, BODY_DEFAULTS[k]);
    if (base <= 0) {
      out[k] = 0;
      continue;
    }
    const amp = BODY_ASYM[k] != null ? BODY_ASYM[k] : 0.08;
    const jitter = 1 + (rng() * 2 - 1) * amp;
    out[k] = Math.round(base * jitter * 1000) / 1000;
  }
  // Any extra numeric fields Design adds are carried through with mild asymmetry.
  for (const k of Object.keys(sb)) {
    if (k in out) continue;
    const raw = sb[k];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      out[k] = raw <= 0 ? 0 : Math.round(raw * (1 + (rng() * 2 - 1) * 0.08) * 1000) / 1000;
    } else {
      out[k] = raw;
    }
  }
  return out;
}

/** Decide locomotion family from archetype hints and the resolved body. */
function classify(type, spec, body) {
  const typeId = String(type || '');
  const specId = String(spec.id || '');
  const aiHint = String(spec.ai || '');
  const legs = (body.leftLeg > 0.05 ? 1 : 0) + (body.rightLeg > 0.05 ? 1 : 0);
  const arms = (body.leftArm > 0.05 ? 1 : 0) + (body.rightArm > 0.05 ? 1 : 0);
  const hintMode = String(spec.locomotion || spec.locomotionMode || '');

  const isHopper = hintMode === 'hop' || aiHint === 'hopper' || HOPPER_TYPES.has(typeId) || HOPPER_TYPES.has(specId);
  let isCrawler =
    hintMode === 'crawl' ||
    CRAWLER_TYPES.has(typeId) ||
    CRAWLER_TYPES.has(specId) ||
    legs === 0 ||
    (legs < 2 && arms === 0);
  if (isHopper) isCrawler = false;
  const locomotion = hintMode || (isHopper ? 'hop' : isCrawler ? 'crawl' : 'walk');

  const isStalker = aiHint === 'stalker' || typeId === 'stalker' || specId === 'stalker' || spec.lunge === true;
  const isRunner = hintMode === 'run' || aiHint === 'runner' || typeId === 'runner' || specId === 'runner';
  return { isCrawler, isHopper, isStalker, isRunner, locomotion, legs, arms };
}

function bodyRadius(inf) {
  const r = num(inf.radius, 14) * Math.max(0.6, num(inf.scale, 1)) * 0.9;
  return r > 4 ? r : 4;
}

/**
 * Burst envelope for {min,max} speed archetypes: one lurch, a near-pause, a short
 * recovery shuffle, then the coil before the next lurch. p in [0,1).
 */
function burstEnvelope(p) {
  if (p < 0.34) return 1;
  if (p < 0.46) return 1 + (0.04 - 1) * smooth01((p - 0.34) / 0.12);
  if (p < 0.7) return 0.04 + (0.3 - 0.04) * smooth01((p - 0.46) / 0.24);
  return 0.3 + (1 - 0.3) * smooth01((p - 0.7) / 0.3);
}

/** Current target speed cap (px/s), including burst cycle and limp surge. */
function speedCap(inf) {
  let s;
  if (inf.bursts && inf.burstPeriod > 0) {
    let p = inf.burstPhase / inf.burstPeriod;
    p -= Math.floor(p);
    s = inf.speedMin + (inf.speedMax - inf.speedMin) * burstEnvelope(p);
  } else {
    s = inf.speedBase;
  }
  if (inf.limpFlag) s *= 0.88 + 0.12 * Math.sin(inf.gaitPhase);
  return s > 0 ? s : 0;
}

function windupFor(inf) {
  const spec = inf.spec || FALLBACK_SPEC;
  const custom = num(spec.windup, num(spec.attackWindup, NaN));
  if (Number.isFinite(custom)) return clamp(custom, 0.25, 1.2);
  if (inf.isBrute) return 0.45;
  if (inf.isStalker) return 0.35;
  if (inf.isCrawler) return 0.42;
  if (inf.isHopper) return 0.38;
  if (inf.isRunner) return 0.36;
  return 0.4;
}

// ─────────────────────────────────────────────────────────────────────────────
// Wall helpers (all tolerate missing/partial game.wall)
// ─────────────────────────────────────────────────────────────────────────────

let _fallbackWall = null;
let _fallbackWallSig = '';

/** Returns game.wall if usable, otherwise a synthetic 5-segment wall from WORLD. */
function wallList(g, world) {
  const wall = g && g.wall;
  if (Array.isArray(wall) && wall.length) return wall;
  const sig = world.wallX0 + ':' + world.wallX1 + ':' + world.wallY + ':' + world.segmentCount;
  if (!_fallbackWall || _fallbackWallSig !== sig) {
    const out = [];
    const n = world.segmentCount;
    const span = (world.wallX1 - world.wallX0) / n;
    for (let i = 0; i < n; i++) {
      out.push({
        index: i, x0: world.wallX0 + span * i, x1: world.wallX0 + span * (i + 1),
        y: world.wallY, hp: 1, maxHp: 1, breached: false, hits: 0,
      });
    }
    _fallbackWall = out;
    _fallbackWallSig = sig;
  }
  return _fallbackWall;
}

function segmentAtX(g, x, world) {
  const wall = wallList(g, world);
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < wall.length; i++) {
    const seg = wall[i];
    if (!seg) continue;
    const x0 = num(seg.x0, 0);
    const x1 = num(seg.x1, 0);
    const lo = x0 < x1 ? x0 : x1;
    const hi = x0 < x1 ? x1 : x0;
    if (x >= lo && x <= hi) return seg;
    const d = Math.abs(x - (lo + hi) * 0.5);
    if (d < bestD) {
      bestD = d;
      best = seg;
    }
  }
  return best;
}

function breachAtX(g, x, world) {
  const wall = wallList(g, world);
  for (let i = 0; i < wall.length; i++) {
    const seg = wall[i];
    if (!seg || !seg.breached) continue;
    const x0 = num(seg.x0, 0);
    const x1 = num(seg.x1, 0);
    const lo = x0 < x1 ? x0 : x1;
    const hi = x0 < x1 ? x1 : x0;
    if (x >= lo && x <= hi) return seg;
  }
  return null;
}

/** Clamp x inside a breached segment with a wall-end margin. */
function gapClampX(seg, x, world) {
  const a = num(seg.x0, world.wallX0);
  const b = num(seg.x1, world.wallX1);
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const m = Math.min(12, Math.max(2, (hi - lo) * 0.06));
  return { lo: lo + m, hi: hi - m, x: clamp(x, lo + m, hi - m) };
}

/**
 * Plan a north-side creature's route to a south-side target.
 * Chooses the nearest breached gap when it is on the way / cheaper than climbing
 * (or, for smashers, cheaper than pounding a fresh segment). Fills `_plan`.
 * mode: 'gap' (walk to gap entry, then cross viaGap) | 'climb' | 'smash'.
 */
function planWallRoute(inf, g, world, tx, ty) {
  const wallY = world.wallY;
  const r = inf.radius;
  const xMin = world.wallX0 + r + 8;
  const xMax = Math.max(xMin, world.wallX1 - r - 8);
  const anchorX = clamp(tx + inf.wallBias, xMin, xMax);
  const entryY = wallY - r - 6;
  const exitY = wallY + r + 46;
  const crossDist = exitY - entryY;
  const cap = Math.max(14, inf.speedNom);

  // Pixel-equivalent cost of going over / smashing at our anchor.
  const overCost = inf.isBrute ? 250 : inf.climbDuration * cap * 1.1;
  const climbCost =
    Math.hypot(anchorX - inf.x, entryY - inf.y) + overCost + Math.hypot(tx - anchorX, ty - exitY) * 0.4;

  // Best breached gap (cheapest total route). Each creature enters the breach at its own
  // lane, so a crowd fans out across the whole opening instead of funneling to one point.
  let gapSeg = null;
  let gapX = 0;
  let gapCost = Infinity;
  const wall = wallList(g, world);
  for (let i = 0; i < wall.length; i++) {
    const seg = wall[i];
    if (!seg || !seg.breached) continue;
    const x0 = num(seg.x0, world.wallX0);
    const x1 = num(seg.x1, world.wallX1);
    if (x1 - x0 <= 1) continue;
    const gc = gapClampX(seg, 0, world);
    const gx = clamp(inf.x + inf.gapBias, gc.lo, gc.hi);
    const c = Math.hypot(gx - inf.x, entryY - inf.y) + crossDist + Math.hypot(tx - gx, ty - exitY) * 0.4 + 12;
    if (c < gapCost) {
      gapCost = c;
      gapSeg = seg;
      gapX = gx;
    }
  }

  if (gapSeg && gapCost <= climbCost) {
    _plan.mode = 'gap';
    _plan.x = gapX;
    _plan.y = entryY;
    _plan.seg = gapSeg;
    return _plan;
  }

  _plan.mode = inf.isBrute ? 'smash' : 'climb';
  _plan.x = anchorX;
  _plan.y = entryY;
  _plan.seg = segmentAtX(g, anchorX, world);
  return _plan;
}

// ─────────────────────────────────────────────────────────────────────────────
// Target acquisition (validates Game.chooseTarget; falls back defensively)
// ─────────────────────────────────────────────────────────────────────────────

function activeFlare(f) {
  if (!f || typeof f !== 'object') return null;
  if (!Number.isFinite(f.x) || !Number.isFinite(f.y)) return null;
  if (typeof f.timeLeft === 'number' && !(f.timeLeft > 0.0001)) return null;
  return f;
}

/** Survivor-like ref validity. Downed refs are valid only when allowDowned. */
function validRef(ref, allowDowned) {
  if (!ref || typeof ref !== 'object') return false;
  if (!Number.isFinite(ref.x) || !Number.isFinite(ref.y)) return false;
  const st = ref.state;
  if (st === 'dead' || ref.alive === false) return false;
  if (st === 'downed') return allowDowned === true;
  if (typeof ref.hp === 'number') return ref.hp > 0;
  if (ref.isPlayer) return st === undefined || st === 'active';
  return st === 'active';
}

function refId(ref, kind) {
  if (kind === 'flare') return 'flare';
  if (ref && ref.id != null) return ref.id;
  if (ref && ref.isPlayer) return 'player';
  return 'survivor';
}

function fallbackTarget(inf, g) {
  _tgt.kind = null;
  _tgt.ref = null;
  _tgt.id = null;
  const fl = activeFlare(g.flare);
  if (fl && !inf.isBrute) {
    const fr = Math.max(0, num(fl.radius, 0));
    const dx = fl.x - inf.x;
    const dy = fl.y - inf.y;
    if (dx * dx + dy * dy <= fr * fr) {
      _tgt.kind = 'flare';
      _tgt.ref = fl;
      _tgt.id = 'flare';
      return _tgt;
    }
  }
  let best = null;
  let bestD = Infinity;
  const consider = (ref) => {
    if (!validRef(ref, true)) return;
    const dx = ref.x - inf.x;
    const dy = ref.y - inf.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD) {
      bestD = d2;
      best = ref;
    }
  };
  consider(g.player);
  if (Array.isArray(g.squad)) {
    for (let i = 0; i < g.squad.length; i++) consider(g.squad[i]);
  }
  if (best) {
    const kind = best.state === 'downed' ? 'downed' : 'survivor';
    _tgt.kind = kind;
    _tgt.ref = best;
    _tgt.id = refId(best, kind);
    return _tgt;
  }
  if (fl) {
    _tgt.kind = 'flare';
    _tgt.ref = fl;
    _tgt.id = 'flare';
  }
  return _tgt;
}

/** Reads game.chooseTarget(inf) per contract, validates the ref, falls back if needed. */
function pickTarget(inf, g) {
  _tgt.kind = null;
  _tgt.ref = null;
  _tgt.id = null;
  let res = null;
  if (typeof g.chooseTarget === 'function') {
    try {
      res = g.chooseTarget(inf);
    } catch (err) {
      res = null;
    }
  }
  if (res && typeof res === 'object' && res.ref) {
    const k = res.kind;
    if (k === 'flare') {
      const fl = activeFlare(g.flare) || activeFlare(res.ref);
      if (fl) {
        _tgt.kind = 'flare';
        _tgt.ref = fl;
        _tgt.id = 'flare';
        return _tgt;
      }
    } else if (k === 'survivor' || k === 'downed') {
      const ref = res.ref;
      if (validRef(ref, true)) {
        const kind = k === 'downed' || ref.state === 'downed' ? 'downed' : 'survivor';
        _tgt.kind = kind;
        _tgt.ref = ref;
        _tgt.id = refId(ref, kind);
        return _tgt;
      }
    } else {
      // Unknown kind: accept only objects that clearly look like survivors.
      const ref = res.ref;
      const looksAlive =
        typeof ref.hp === 'number' || typeof ref.state === 'string' || ref.isPlayer === true;
      if (looksAlive && validRef(ref, true)) {
        const kind = ref.state === 'downed' ? 'downed' : 'survivor';
        _tgt.kind = kind;
        _tgt.ref = ref;
        _tgt.id = refId(ref, kind);
        return _tgt;
      }
    }
  }
  return fallbackTarget(inf, g);
}

// ─────────────────────────────────────────────────────────────────────────────
// Creation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fill derived AI fields. Called once from createInfected (and lazily by
 * updateInfected for hand-built objects). Consumes `rng` deterministically.
 */
function initDerived(inf, rng) {
  const spec = inf.spec || FALLBACK_SPEC;
  const typeId = String(inf.type || spec.id || 'walker');
  const body = inf.body || (inf.body = resolveBody(spec.body, rng));
  const cls = classify(typeId, spec, body);

  inf.locomotion = cls.locomotion;
  inf.isCrawler = cls.isCrawler;
  inf.isHopper = cls.isHopper;
  inf.isStalker = cls.isStalker;
  inf.isRunner = cls.isRunner;
  inf.legCount = cls.legs;
  inf.armCount = cls.arms;
  inf.isBrute = num(spec.wallDamage, 0) > 0;

  // Speed: number or {min,max} burst cycle; seeded ±8% individual variation.
  const sp = spec.speed;
  let sMin;
  let sMax;
  let bursts = false;
  if (sp && typeof sp === 'object') {
    sMin = Math.max(0, num(sp.min, num(sp.max, 30)));
    sMax = Math.max(0, num(sp.max, sMin));
    if (sMax < sMin) {
      const t = sMin;
      sMin = sMax;
      sMax = t;
    }
    bursts = true;
  } else {
    const v = Math.max(2, num(sp, 36));
    sMin = v;
    sMax = v;
  }
  const speedVar = 0.92 + rng() * 0.16;
  sMin *= speedVar;
  sMax *= speedVar;
  inf.speedMin = sMin;
  inf.speedMax = sMax;
  inf.speedBase = (sMin + sMax) * 0.5;
  inf.speedVar = speedVar;
  inf.speedNom = Math.max(2, sMax);
  inf.speedRef = Math.max(8, sMax);
  inf.bursts = bursts;
  inf.burstPeriod = bursts ? (cls.isHopper ? 1.5 : 2.2) * (0.88 + rng() * 0.24) : 0;
  inf.burstPhase = bursts ? rng() * inf.burstPeriod : 0;

  inf.bodyR = bodyRadius(inf);
  inf.accel = Math.max(
    40,
    num(spec.accel, cls.isBrute ? 120 : cls.isCrawler ? 280 : cls.isHopper ? 560 : cls.isStalker ? 680 : 460),
  );
  inf.turnRate = Math.max(
    1,
    num(spec.turnRate, cls.isBrute ? 2.6 : cls.isStalker ? 10 : cls.isRunner ? 9 : cls.isCrawler ? 4.2 : 6.5),
  );
  inf.knockDrag = Math.max(1, num(spec.knockDrag, 6.2));

  // Limping surge for one-legged walkers & visibly uneven-leg gaits (not crawlers/hoppers/brutes).
  const legAsym = Math.abs(num(body.leftLeg, 1) - num(body.rightLeg, 1));
  inf.limpFlag =
    !cls.isCrawler && !cls.isHopper && !cls.isBrute && (cls.legs === 1 || (cls.legs === 2 && legAsym > 0.16));

  // Seeded per-creature flavour.
  inf.wallBias = (rng() * 2 - 1) * (cls.isBrute ? 46 : 68);
  inf.gapBias = inf.wallBias * 0.4; // lateral lane inside a breached segment
  inf.flareDir = rng() < 0.5 ? -1 : 1;
  inf.flareOrbitR = 22 + rng() * 10;
  inf.flareClaw = rng() * TAU;
  inf.seedPhase = rng() * TAU;
  inf.strafeDir = rng() < 0.5 ? -1 : 1;

  // State & timers.
  if (inf.state == null) inf.state = 'approach';
  if (inf.side !== 'south') inf.side = 'north';
  if (inf.demo == null) inf.demo = false;
  if (!Number.isFinite(inf.vx)) inf.vx = 0;
  if (!Number.isFinite(inf.vy)) inf.vy = 0;
  if (inf.targetKind === undefined) inf.targetKind = null;
  if (inf.targetId === undefined) inf.targetId = null;
  inf.targetType = inf.targetKind != null ? inf.targetKind : null;

  inf.climbDuration = clamp(num(spec.climbTime, cls.isCrawler ? 2.8 : 2.2), 0.3, 9);
  inf.climbTimer = 0;
  inf.climbX = 0;
  inf.climbStarted = false;
  inf.climbInterrupted = false;
  inf.crossing = false;
  inf.crossInterrupted = false;
  inf.crossViaGap = false;
  inf.crossX = 0;
  inf.crossYTarget = 0;
  inf.crossSeg = null;

  inf.windup = 0;
  inf.windupDuration = 0;
  inf.attackTimer = 0;
  inf.attackCd = 0;
  inf._atkRef = null;
  inf._atkKind = null;

  inf.staggerTimer = 0;
  inf.heavyStagger = false; // one-shot flag set by Gameplay for shove / orbital hits only
  inf.knockVx = 0;
  inf.knockVy = 0;
  inf.dead = !!inf.dead;
  inf.deadTimer = 0;
  inf.killedBy = inf.killedBy != null ? inf.killedBy : null;
  inf.hitFlash = 0;
  inf.lastHitBy = null;

  inf.pressTimer = 0;
  inf.smashCycle = 0;
  inf.smashWinding = false;
  inf.smashTimer = 0;
  inf.smashSeg = null;
  inf.smashImpactPulse = 0;
  inf.lungeTimer = 0;
  inf.lungeCd = 0;

  inf.clock = 0;
  inf.gaitPhase = rng() * TAU;
  inf._millX = num(inf.x, W.w * 0.5);
  inf._millY = num(inf.y, 120);
  inf._millTimer = 0;
  inf._millCycle = 0;

  // Ambient demo state (§8: mute silhouettes pressing / climbing on the north side).
  const dLo = W.wallX0 + 40;
  const dHi = Math.max(dLo, W.wallX1 - 40);
  inf._demoSub = 'press';
  inf._demoTimer = 2.2 + rng() * 4.5;
  inf._demoAnchorX = clamp(num(inf.x, W.w * 0.5), dLo, dHi);
  inf._demoMillX = num(inf.x, inf._demoAnchorX);
  inf._demoMillY = Math.min(num(inf.y, 180), W.wallY - inf.radius - 30);
  inf._demoClock = rng() * 10;
  inf._demoCycle = 0;

  if (!inf.anim || typeof inf.anim !== 'object') {
    const ang = num(inf.angle, HALF_PI);
    inf.anim = { mode: 'idle', moving: false, speed: 0, attack: 0, lookAngle: ang };
  } else {
    if (inf.anim.mode == null) inf.anim.mode = 'idle';
    if (inf.anim.moving == null) inf.anim.moving = false;
    if (!Number.isFinite(inf.anim.speed)) inf.anim.speed = 0;
    if (!Number.isFinite(inf.anim.attack)) inf.anim.attack = 0;
    if (!Number.isFinite(inf.anim.lookAngle)) inf.anim.lookAngle = num(inf.angle, HALF_PI);
  }
  inf._ready = true;
}

/** Lazy completion for infected objects not built by createInfected. */
function ensureInfFields(inf) {
  const arche = ARCHETYPES && typeof ARCHETYPES === 'object' ? ARCHETYPES : null;
  if (!inf.spec || typeof inf.spec !== 'object') {
    inf.spec = (arche && arche[inf.type]) || (arche && arche.walker) || FALLBACK_SPEC;
  }
  if (inf.id == null) inf.id = _nextId++;
  if (inf.type == null) inf.type = inf.spec.id || 'walker';
  if (!Number.isFinite(inf.seed)) inf.seed = (hashSeed(String(inf.type) + ':' + inf.id) >>> 0) || 1;
  if (!Number.isFinite(inf.angle)) inf.angle = HALF_PI;
  const rng = mulberry32((inf.seed ^ 0x9e3779b9) >>> 0);
  if (!inf.body || typeof inf.body !== 'object') inf.body = resolveBody(inf.spec.body, rng);
  if (!Number.isFinite(inf.radius) || inf.radius <= 0) inf.radius = Math.max(3, num(inf.spec.radius, 14));
  if (!Number.isFinite(inf.scale) || inf.scale <= 0) inf.scale = clamp(num(inf.spec.scale, 1), 0.2, 4);
  if (!Number.isFinite(inf.tier)) inf.tier = num(inf.spec.tier, 1);
  if (!Number.isFinite(inf.maxHp)) inf.maxHp = Math.max(1, num(inf.spec.hp, 50));
  if (!Number.isFinite(inf.hp)) inf.hp = inf.maxHp;
  if (!Number.isFinite(inf.x)) inf.x = W.w * 0.5;
  if (!Number.isFinite(inf.y)) inf.y = 120;
  if (inf.isElite == null) inf.isElite = false;
  if (inf.isBrute == null) inf.isBrute = num(inf.spec.wallDamage, 0) > 0;
  if (inf.demo == null) inf.demo = false;
  if (inf.side !== 'north' && inf.side !== 'south') inf.side = 'north';
  initDerived(inf, rng);
  if (inf.rig == null && typeof initRig === 'function') initRig(inf);
}

/**
 * Create one infected creature from ARCHETYPES[type] (§9a).
 * @param {string} type archetype key
 * @param {number} x
 * @param {number} y
 * @param {() => number} [rng] seeded rng (mulberry32); falls back to a hash-seeded one
 * @param {{id?:any, elite?:boolean, demo?:boolean, side?:'north'|'south', angle?:number}} [opts]
 */
export function createInfected(type, x, y, rng, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const arche = ARCHETYPES && typeof ARCHETYPES === 'object' ? ARCHETYPES : null;
  const reqType = typeof type === 'string' && type ? type : 'walker';

  let spec = arche && arche[reqType] ? arche[reqType] : null;
  if (!spec && arche && arche.walker) spec = arche.walker;
  if (!spec && arche) {
    for (const k in arche) {
      if (arche[k] && typeof arche[k] === 'object') {
        spec = arche[k];
        break;
      }
    }
  }
  if (!spec || typeof spec !== 'object') spec = FALLBACK_SPEC;

  const id = o.id != null ? o.id : _nextId++;
  const px = clamp(num(x, W.w * 0.5), 12, W.w - 12);
  const py = clamp(num(y, 90), 10, W.h - 10);
  const r =
    typeof rng === 'function'
      ? rng
      : mulberry32(hashSeed(reqType + ':' + id + ':' + Math.round(px) + ':' + Math.round(py)) | 0);
  const seed = (Math.floor(r() * 0xffffffff) >>> 0) || 1;
  const angle = num(o.angle, HALF_PI);
  const radius = Math.max(3, num(spec.radius, 14));
  const scale = clamp(num(spec.scale, 1), 0.2, 4);
  const maxHp = Math.max(1, num(spec.hp, 50));

  const inf = {
    id,
    type: reqType,
    spec,
    x: px,
    y: py,
    vx: 0,
    vy: 0,
    angle,
    radius,
    scale,
    hp: maxHp,
    maxHp,
    tier: num(spec.tier, 1),
    isElite: !!(o.elite || o.isElite),
    isBrute: num(spec.wallDamage, 0) > 0,
    seed,
    state: 'approach',
    side: o.side === 'south' ? 'south' : 'north',
    demo: !!o.demo,
    targetKind: null,
    targetId: null,
    targetType: null,
    climbTimer: 0,
    climbDuration: clamp(num(spec.climbTime, 2.2), 0.3, 9),
    attackTimer: 0,
    windup: 0,
    windupDuration: 0,
    attackCd: 0,
    staggerTimer: 0,
    heavyStagger: false,
    knockVx: 0,
    knockVy: 0,
    burstPhase: 0,
    dead: false,
    deadTimer: 0,
    killedBy: null,
    hitFlash: 0,
    lastHitBy: null,
    body: resolveBody(spec.body, r),
    anim: { mode: 'walk', moving: false, speed: 0, attack: 0, lookAngle: angle },
  };

  initDerived(inf, r);
  if (typeof initRig === 'function') initRig(inf);
  return inf;
}

// ─────────────────────────────────────────────────────────────────────────────
// Spatial-hash crowd separation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns the spatial grid for `arr`, rebuilding it once per frame.
 * Rebuild triggers: length change, first element being updated again, or a full
 * cycle of calls elapsed (so any iteration order works).
 */
function acquireGrid(arr, inf) {
  const cols = Math.max(1, Math.ceil(W.w / CELL));
  const rows = Math.max(1, Math.ceil(W.h / CELL));
  const len = arr.length;
  let grid = gridCache.get(arr);
  if (!grid || grid.cols !== cols || grid.rows !== rows) {
    grid = { cols, rows, cells: new Array(cols * rows), used: [], len: -1, calls: 0 };
    gridCache.set(arr, grid);
  }
  const rebuild = grid.len !== len || grid.calls >= 1 && (inf === arr[0] || grid.calls >= len);
  if (rebuild) {
    for (let i = 0; i < grid.used.length; i++) {
      const b = grid.cells[grid.used[i]];
      if (b) b.length = 0;
    }
    grid.used.length = 0;
    grid.calls = 0;
    grid.len = len;
    const inv = 1 / CELL;
    const gcols = grid.cols;
    const grows = grid.rows;
    for (let i = 0; i < len; i++) {
      const o = arr[i];
      if (!o || o.dead) continue;
      const ox = o.x;
      const oy = o.y;
      if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;
      let cx = Math.floor(ox * inv);
      let cy = Math.floor(oy * inv);
      if (cx < 0) cx = 0;
      else if (cx >= gcols) cx = gcols - 1;
      if (cy < 0) cy = 0;
      else if (cy >= grows) cy = grows - 1;
      const idx = cy * gcols + cx;
      let bucket = grid.cells[idx];
      if (!bucket) {
        bucket = [];
        grid.cells[idx] = bucket;
      }
      if (bucket.length === 0) grid.used.push(idx);
      bucket.push(o);
    }
  }
  grid.calls++;
  return grid;
}

/** Soft local separation from nearby infected. Never pushes across the wall plane. */
function separate(inf, g) {
  const arr = g && Array.isArray(g.infected) ? g.infected : null;
  if (!arr || arr.length < 2) return;
  const grid = acquireGrid(arr, inf);
  const cols = grid.cols;
  const rows = grid.rows;
  const cells = grid.cells;
  const inv = 1 / CELL;
  let cx = Math.floor(inf.x * inv);
  let cy = Math.floor(inf.y * inv);
  if (cx < 0) cx = 0;
  else if (cx >= cols) cx = cols - 1;
  if (cy < 0) cy = 0;
  else if (cy >= rows) cy = rows - 1;
  const ri = inf.bodyR > 0 ? inf.bodyR : bodyRadius(inf);
  const ri2 = ri * ri;
  const isCrossing = inf.state === 'cross' || inf.state === 'climb';
  let px = 0;
  let py = 0;
  const y0 = cy > 0 ? cy - 1 : 0;
  const y1 = cy < rows - 1 ? cy + 1 : rows - 1;
  const x0 = cx > 0 ? cx - 1 : 0;
  const x1 = cx < cols - 1 ? cx + 1 : cols - 1;
  for (let yy = y0; yy <= y1; yy++) {
    const row = yy * cols;
    for (let xx = x0; xx <= x1; xx++) {
      const bucket = cells[row + xx];
      if (!bucket || bucket.length === 0) continue;
      for (let k = 0; k < bucket.length; k++) {
        const o = bucket[k];
        if (o === inf || !o || o.dead) continue;
        // Don't shove creatures through the wall from the opposite side.
        if (o.side !== inf.side && !isCrossing && o.state !== 'cross' && o.state !== 'climb') continue;
        const ro = o.bodyR > 0 ? o.bodyR : bodyRadius(o);
        const minD = (ri + ro) * 0.92;
        const dx = inf.x - o.x;
        const dy = inf.y - o.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) continue;
        let nx;
        let ny;
        let d;
        if (d2 < 1e-6) {
          nx = (inf.id & 1) ? 0.7071 : -0.7071;
          ny = (inf.id & 2) ? 0.7071 : -0.7071;
          d = 0;
        } else {
          d = Math.sqrt(d2);
          nx = dx / d;
          ny = dy / d;
        }
        const overlap = minD - d;
        // Heavier bodies shove lighter ones aside (mass ~ radius²).
        const w = (ro * ro) / (ri2 + ro * ro);
        // Creatures already on the wall (climbing / crossing) are committed: the mob may
        // slide them sideways along the wall, but never pushes them back off it.
        if (isCrossing) {
          px += nx * overlap * w * 0.3;
        } else {
          const pushK = o.state === 'cross' || o.state === 'climb' ? 0.32 : 0.8;
          px += nx * overlap * w * pushK;
          py += ny * overlap * w * pushK;
        }
      }
    }
  }
  // A planted smasher braces against the mob: crowd pressure may not slide it off its wall anchor.
  if (inf.isBrute === true && inf.state === 'smash') {
    px *= 0.12;
    py *= 0.12;
  }
  inf.x += px;
  inf.y += py;
}

// ─────────────────────────────────────────────────────────────────────────────
// State helpers (live behaviour)
// ─────────────────────────────────────────────────────────────────────────────

function cancelAttack(inf) {
  inf.windup = 0;
  inf.attackTimer = 0;
  inf.windupDuration = 0;
  inf._atkRef = null;
  inf._atkKind = null;
}

/**
 * Drop wall-smash transient state (wind-up, cadence, impact pulse) when leaving 'smash'.
 * NOTE: `pressTimer` is shared with the approach/climb queue and is reset by its own callers.
 */
function clearSmash(inf) {
  inf.smashWinding = false;
  inf.smashTimer = 0;
  inf.smashCycle = 0;
  inf.smashImpactPulse = 0;
}

function resetA(inf) {
  const A = _a;
  A.desVx = 0;
  A.desVy = 0;
  A.accel = inf.accel;
  A.faceAngle = NaN;
  A.attack = 0;
  A.lookAngle = NaN;
  A.modeOverride = null;
  A.planted = false;
  return A;
}

/** Steer toward a point with ease-in near arrival. Returns distance. */
function steerTo(inf, A, px, py, maxSpeed, mult) {
  const dx = px - inf.x;
  const dy = py - inf.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-4) return 0;
  const cap = maxSpeed * (mult == null ? 1 : mult);
  const sp = Math.min(cap, d * 6);
  A.desVx = (dx / d) * sp;
  A.desVy = (dy / d) * sp;
  return d;
}

/** Enter 'climb' on the north face: emit climb_start once, count climbTime. */
function startClimb(inf, g, x) {
  const r = inf.radius;
  const m = Math.min(10, r * 0.5);
  const cx = clamp(x, W.wallX0 + m, Math.max(W.wallX0 + m, W.wallX1 - m));
  cancelAttack(inf);
  clearSmash(inf);
  inf.state = 'climb';
  inf.pressTimer = 0;
  inf.climbX = cx;
  inf.climbStarted = true;
  inf.climbInterrupted = false;
  inf.crossInterrupted = false;
  inf.climbTimer = Math.max(0.3, inf.climbDuration);
  inf.crossing = false;
  inf.crossViaGap = false;
  inf.crossSeg = null;
  emitEv(g, 'climb_start', { x: inf.x, y: inf.y, type: inf.type });
}

/** Begin crossing the wall: either hauling over the top or squeezing through a breach. */
function beginCross(inf, x, viaGap, seg) {
  const r = inf.radius;
  inf.state = 'cross';
  inf.crossing = true;
  inf.climbStarted = false;
  inf.climbInterrupted = false;
  inf.crossInterrupted = false;
  inf.climbTimer = 0;
  inf.crossViaGap = !!viaGap;
  inf.crossSeg = viaGap ? seg || null : null;
  if (viaGap && seg) {
    inf.crossX = gapClampX(seg, x, W).x;
  } else {
    inf.crossX = clamp(x, W.wallX0 + 6, Math.max(W.wallX0 + 6, W.wallX1 - 6));
  }
  inf.crossYTarget = W.wallY + r + 44;
  cancelAttack(inf);
  clearSmash(inf);
  inf.pressTimer = 0;
  inf.vx = 0;
  inf.vy = 0;
}

/** Clinging to the north face, writhing upward; drops into a gap if the wall breaks. */
function stepClimb(inf, dt, g, A) {
  const wallY = W.wallY;
  const r = inf.radius;
  const bseg = breachAtX(g, inf.climbX, W);
  if (bseg && inf.climbTimer > 0.2) {
    beginCross(inf, inf.climbX, true, bseg);
    stepCross(inf, dt, A);
    return;
  }
  inf.state = 'climb';
  inf.climbTimer -= dt;
  const phase = inf.seedPhase;
  const press = 0.5 + 0.5 * Math.sin(inf.clock * 3.1 + phase);
  const targetX = inf.climbX;
  const targetY = wallY - r - 5.5 + press * Math.min(3.2, r * 0.26);
  const dx = targetX - inf.x;
  const dy = targetY - inf.y;
  A.desVx = dx * 9;
  A.desVy = dy * 9;
  const lim = Math.max(46, inf.speedNom * 1.3);
  const dl = Math.sqrt(A.desVx * A.desVx + A.desVy * A.desVy);
  if (dl > lim) {
    const s = lim / dl;
    A.desVx *= s;
    A.desVy *= s;
  }
  A.accel = Math.max(600, inf.accel * 1.4);
  A.faceAngle = HALF_PI + Math.sin(inf.clock * 2.3 + phase) * 0.22;
  A.attack = 0;
  if (inf.climbTimer <= 0) {
    inf.climbTimer = 0;
    inf.climbStarted = false;
    beginCross(inf, inf.climbX, false, null);
    // 'cross' steering starts next frame.
  }
}

/** Hauling over the wall top (side flips on completion) or squeezing through a gap. */
function stepCross(inf, dt, A) {
  inf.state = 'cross';
  const cs = inf.crossViaGap
    ? clamp(Math.max(42, inf.speedNom * 1.3), 42, 110)
    : clamp(Math.max(34, inf.speedNom * 1.2), 34, 100);
  const below = inf.y < inf.crossYTarget;
  A.desVy = below ? cs : 0;
  A.desVx = clamp((inf.crossX - inf.x) * 7.5, -90, 90);
  A.accel = Math.max(900, inf.accel * 2);
  A.faceAngle = HALF_PI;
  A.attack = 0;
}

/** No target: slow aimless milling around the last known spot. */
function stepMill(inf, dt, g, A) {
  cancelAttack(inf);
  clearSmash(inf);
  inf.state = 'hunt';
  inf._millTimer -= dt;
  if (inf._millTimer <= 0) {
    inf._millCycle++;
    inf._millTimer = 2.5 + hash01(inf.seed, 61 + inf._millCycle) * 3.5;
    const ang = hash01(inf.seed, 67 + inf._millCycle) * TAU;
    const rad = 24 + hash01(inf.seed, 71 + inf._millCycle) * 48;
    inf._millX = clamp(inf.x + Math.cos(ang) * rad, 30, W.w - 30);
    const yMax = inf.side === 'north' ? W.wallY - inf.radius - 30 : W.h - 30;
    const yMin = inf.side === 'north' ? 40 : W.wallY + inf.radius + 30;
    inf._millY = clamp(inf.y + Math.sin(ang) * rad, yMin, Math.max(yMin, yMax));
  }
  const cap = Math.max(8, speedCap(inf) * 0.4);
  const d = steerTo(inf, A, inf._millX, inf._millY, cap, 1);
  if (d < 6) {
    A.desVx = 0;
    A.desVy = 0;
  }
  A.accel = Math.max(120, inf.accel * 0.6);
}

/** Near a flare/north-side target: circle slowly and claw at it. No damage, no events. */
function stepFlare(inf, dt, A, tx, ty) {
  const r = inf.radius;
  cancelAttack(inf);
  clearSmash(inf);
  const dx = tx - inf.x;
  const dy = ty - inf.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1e-4;
  const ring = inf.flareOrbitR;
  const arrive = Math.max(28, ring + r * 0.5);
  const cap = speedCap(inf);
  if (d > arrive + 7) {
    inf.state = 'hunt';
    steerTo(inf, A, tx, ty, cap, 1);
    A.faceAngle = Math.atan2(dy, dx);
    return;
  }
  inf.state = 'flare';
  // Creep around the lure on a breathing ring: steady tangential crawl + radial correction.
  const ang = Math.atan2(inf.y - ty, inf.x - tx);
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const rr = ring + Math.sin(inf.clock * 1.9 + inf.seedPhase) * 2.5;
  const sp = Math.max(10, cap * 0.55);
  const radial = clamp((rr - d) * 4.5, -sp * 0.7, sp * 0.7);
  // tangent = perpendicular to the outward radial, flipped by orbit direction
  A.desVx = -sa * inf.flareDir * sp + ca * radial;
  A.desVy = ca * inf.flareDir * sp + sa * radial;
  A.accel = Math.max(260, inf.accel * 0.7);
  A.faceAngle = Math.atan2(dy, dx);
  inf.flareClaw += dt * 7.5;
  A.attack = 0.5 + 0.5 * Math.sin(inf.flareClaw);
}

/** Accessible survivor / downed target: chase, wind up, land the blow, recover. */
function stepCombat(inf, dt, g, A, ref, kind, tx, ty) {
  const spec = inf.spec || FALLBACK_SPEC;
  const wallY = W.wallY;
  clearSmash(inf);

  const targetR = num(ref.radius, 14);
  // Match Game's survivor-vs-infected collision so heavy creatures can actually reach.
  const contact = (inf.radius * num(inf.scale, 1) + targetR) * 0.85;
  const range = Math.max(num(spec.attackRange, 26), contact + 2.5);
  const dx = tx - inf.x;
  const dy = ty - inf.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1e-4;
  const ux = dx / d;
  const uy = dy / d;
  A.faceAngle = Math.atan2(dy, dx);

  // ---- wind-up in progress ----
  if (inf.windup > 0) {
    inf.state = 'attack';
    inf.windup -= dt;
    const dur = inf.attackTimer > 0 ? inf.attackTimer : Math.max(0.05, inf.windup + dt);
    A.attack = clamp(1 - inf.windup / dur, 0, 1);
    if (inf.lungeTimer > 0 && d > range * 0.62) {
      // Stalker pounce carries through the wind-up.
      const cap = speedCap(inf);
      A.desVx = ux * cap * 1.15;
      A.desVy = uy * cap * 1.15;
      A.accel = Math.max(1400, inf.accel * 2.2);
    } else if (inf.isBrute) {
      // Heavy telegraph: coil back a hair, then slam forward.
      const pull = Math.sin(A.attack * Math.PI) * 5;
      A.desVx = -ux * pull * 4;
      A.desVy = -uy * pull * 4;
      A.accel = Math.max(200, inf.accel * 1.5);
    }
    if (inf.windup <= 0) {
      // Resolve the blow against the ref captured at wind-up start.
      const atk = inf._atkRef;
      const atkKind = inf._atkKind || kind;
      let hit = false;
      if (atk && validRef(atk, true)) {
        const ax = num(atk.x, NaN);
        const ay = num(atk.y, NaN);
        if (Number.isFinite(ax) && Number.isFinite(ay)) {
          const adx = ax - inf.x;
          const ady = ay - inf.y;
          const ad = Math.sqrt(adx * adx + ady * ady);
          const sameSide = inf.side === 'south' ? ay > wallY : ay <= wallY;
          if (sameSide && ad <= range * 1.35) hit = true;
        }
      }
      if (hit) {
        if (typeof g.damageSurvivor === 'function') {
          try {
            g.damageSurvivor(atk, num(spec.damage, 8), inf);
          } catch (err) {
            // keep the swarm alive even if Game data is partial
          }
        }
        emitEv(g, 'infected_attack', { x: inf.x, y: inf.y, type: inf.type });
      }
      const rate = Math.max(0.15, num(spec.attackRate, 1));
      inf.attackCd = 1 / rate;
      cancelAttack(inf);
      inf.state = 'hunt';
      A.attack = 0;
    }
    return;
  }

  // ---- closing / holding ----
  inf.state = 'hunt';
  const cap = speedCap(inf);
  const stopD = Math.min(range * 0.97, Math.max(contact + 0.75, range * 0.82));

  // Stalkers coil just outside reach then pounce (burst multiplier below).
  if (
    inf.isStalker &&
    inf.lungeTimer <= 0 &&
    inf.lungeCd <= 0 &&
    inf.attackCd <= 0 &&
    d <= Math.max(range + 78, 112) &&
    d > range * 0.98
  ) {
    inf.lungeTimer = 0.32;
    inf.lungeCd = 1.15;
  }

  if (inf.lungeTimer > 0) {
    if (d > range * 0.6) {
      A.desVx = ux * cap * 2.35;
      A.desVy = uy * cap * 2.35;
      A.accel = Math.max(2000, inf.accel * 2.5);
    }
  } else if (d > stopD) {
    const ease = d < range * 2.4 ? 0.72 : 1;
    steerTo(inf, A, tx, ty, cap * ease, 1);
    if (d < stopD + 6) A.accel = Math.max(120, inf.accel * 0.8);
  } else {
    // Inside kill range while the cooldown ticks: predatory sway, slight outward pressure.
    const sway = Math.sin(inf.clock * 1.7 + inf.seedPhase) * 0.45 + 0.12;
    const tang = inf.strafeDir;
    const radial = d < stopD ? -0.35 : 0.08;
    A.desVx = (-uy * tang * sway + ux * radial) * cap * 0.32;
    A.desVy = (ux * tang * sway + uy * radial) * cap * 0.32;
    A.accel = Math.max(160, inf.accel * 0.65);
  }

  // Begin a wind-up as soon as the target is in reach and the cooldown is ready.
  if (d <= range && inf.attackCd <= 0) {
    const w = windupFor(inf);
    inf.state = 'attack';
    inf.windup = w;
    inf.attackTimer = w;
    inf.windupDuration = w;
    inf._atkRef = ref;
    inf._atkKind = kind;
    A.attack = 0;
    A.desVx *= 0.25;
    A.desVy *= 0.25;
    A.faceAngle = Math.atan2(dy, dx);
  }
}

/** Smasher planted at the wall: hold/press, telegraph ~0.35s, then damageWall. */
function stepSmash(inf, dt, g, A, anchorX) {
  const wallY = W.wallY;
  const r = inf.radius;
  const spec = inf.spec || FALLBACK_SPEC;
  const rate = Math.max(0.25, num(spec.wallAttackRate, 1.4));
  cancelAttack(inf);
  inf.state = 'smash';

  if (inf.smashCycle <= 0) inf.smashCycle = rate;
  inf.smashCycle -= dt;

  const wind = Math.min(0.38, rate * 0.42);
  if (inf.smashCycle <= wind) inf.smashWinding = true;
  let progress = 0;

  if (inf.smashWinding) {
    inf.smashTimer = Math.max(0, inf.smashCycle);
    progress = clamp(1 - inf.smashCycle / wind, 0, 1);
    if (inf.smashCycle <= 0) {
      // IMPACT
      inf.smashWinding = false;
      inf.smashTimer = 0;
      const seg = segmentAtX(g, inf.x, W);
      inf.smashSeg = seg;
      const dmg = num(spec.wallDamage, 0);
      if (dmg > 0 && seg && !seg.breached && typeof g.damageWall === 'function') {
        try {
          g.damageWall(seg, dmg, inf);
        } catch (err) {
          // partial Game data: keep swinging
        }
      }
      inf.smashImpactPulse = 0.2;
      inf.smashCycle = Math.max(0.05, inf.smashCycle + rate);
      progress = 0;
    }
  }

  // Hold the anchor pressed against the wall face; pull back mid-wind-up for a readable telegraph.
  const pull = inf.smashWinding ? Math.sin(progress * Math.PI) * 8 : 0;
  const targetY = wallY - r - 5 - pull;
  const dx = anchorX - inf.x;
  const lim = Math.max(8, inf.speedNom);
  A.desVx = clamp(dx * 7, -lim, lim);
  A.desVy = (targetY - inf.y) * 8;
  A.accel = Math.max(600, inf.accel * 3);
  A.faceAngle = HALF_PI;
  A.attack = inf.smashWinding ? progress : 0;
}

/** Main live (non-demo) behaviour. Fills the per-frame steering scratch `_a`. */
function stepLive(inf, dt, g) {
  const wallY = W.wallY;
  const r = inf.radius;
  const A = resetA(inf);

  // ---- brute smash hyper-armor (ROUND2_FIX_PLAN §C) ----
  // Gameplay marks heavy hits (shove / orbital strike) with the one-shot `inf.heavyStagger = true`
  // flag. While a smasher is planted in 'smash', light staggers (gunfire) decay harmlessly: the
  // wind-up, smash cadence and wall anchor stay intact. A heavy flag cancels the swing, resets the
  // cycle (so the brute re-plants and starts over) and is consumed here.
  const heavyHit = inf.heavyStagger === true;
  if (heavyHit) inf.heavyStagger = false;
  const bruteLike = inf.isBrute === true || num(inf.spec && inf.spec.wallDamage, 0) > 0;
  const inSmash = inf.state === 'smash' || inf.smashWinding === true;
  const bruteArmor = bruteLike && !heavyHit && inSmash;
  A.planted = bruteArmor; // physics + separation let a planted smasher ignore light knock/crowd shove
  if (heavyHit && bruteLike) {
    clearSmash(inf);
    inf.pressTimer = 0; // after a heavy hit the smasher must re-plant (or press its way back in)
  }

  // ---- staggered: reeling, no actions ----
  // A flinch mid-climb / mid-cross keeps its progress: if we are still on the wall when
  // the stagger ends, the traversal resumes; big knockback carries us off and cancels it.
  // (bruteArmor: planted smashers shrug off light staggers and keep smashing.)
  if (inf.staggerTimer > 0 && !bruteArmor) {
    cancelAttack(inf);
    inf.smashWinding = false;
    inf.smashTimer = 0;
    if (inf.state === 'climb') {
      inf.climbStarted = false;
      inf.climbInterrupted = true;
    } else if (inf.state === 'cross') {
      inf.crossInterrupted = true; // `crossing` stays true; see resolveClamp
    }
    inf.state = 'stagger';
    A.accel = Math.max(180, inf.accel * 0.8);
    return;
  }

  // South-side creatures never remain in wall states.
  if (
    inf.side === 'south' &&
    (inf.state === 'climb' || inf.state === 'cross' || inf.crossing || inf.climbInterrupted || inf.crossInterrupted)
  ) {
    if (inf.state === 'climb' || inf.state === 'cross') inf.state = 'hunt';
    inf.climbStarted = false;
    inf.climbTimer = 0;
    inf.climbInterrupted = false;
    inf.crossing = false;
    inf.crossInterrupted = false;
    inf.crossViaGap = false;
    inf.crossSeg = null;
  }

  // ---- target selection (per contract) ----
  const T = pickTarget(inf, g);
  const kind = T.kind;
  const ref = T.ref;
  inf.targetKind = kind;
  inf.targetId = T.id;
  inf.targetType = kind;
  if (ref) A.lookAngle = Math.atan2(num(ref.y, inf.y) - inf.y, num(ref.x, inf.x) - inf.x);

  // ---- resume a flinched climb / crossing if we are still clinging to the wall ----
  if (inf.climbInterrupted) {
    inf.climbInterrupted = false;
    if (
      inf.side === 'north' &&
      inf.climbTimer > 0 &&
      inf.y >= wallY - r - 36 &&
      Math.abs(inf.x - inf.climbX) <= 56
    ) {
      inf.state = 'climb';
      stepClimb(inf, dt, g, A);
      return;
    }
    inf.climbTimer = 0;
    inf.climbStarted = false;
  }
  if (inf.crossInterrupted) {
    inf.crossInterrupted = false;
    if (
      inf.side === 'north' &&
      inf.crossing &&
      inf.y >= wallY - r - 36 &&
      Math.abs(inf.x - inf.crossX) <= 60
    ) {
      inf.state = 'cross';
      stepCross(inf, dt, A);
      return;
    }
    inf.crossing = false;
    inf.crossViaGap = false;
    inf.crossSeg = null;
  }

  // ---- keep crossing if already on the wall, even if the target vanished ----
  if (inf.side === 'north' && inf.state === 'climb') {
    if (ref) A.lookAngle = Math.atan2(num(ref.y, wallY) - inf.y, num(ref.x, inf.x) - inf.x);
    stepClimb(inf, dt, g, A);
    return;
  }
  if (inf.side === 'north' && inf.state === 'cross') {
    stepCross(inf, dt, A);
    return;
  }

  if (!kind || !ref) {
    stepMill(inf, dt, g, A);
    return;
  }

  const tx = num(ref.x, inf.x);
  const ty = num(ref.y, inf.y);
  A.lookAngle = Math.atan2(ty - inf.y, tx - inf.x);
  const isFlare = kind === 'flare';
  const targetSouth = ty > wallY;
  const infSouth = inf.side === 'south';

  // ════ NORTH → SOUTH: wall interaction ═════════════════════════════════════
  if (!infSouth && targetSouth) {
    cancelAttack(inf);
    const wasWinding = inf.smashWinding === true;
    inf.smashWinding = false;
    inf.smashTimer = 0;
    const plan = planWallRoute(inf, g, W, tx, ty);
    const pm = plan.mode;
    const px = plan.x;
    const py = plan.y;
    const pseg = plan.seg;

    // Leaving smash mode for a gap / climb drops the smash cadence so it can't leak stale state.
    if (pm !== 'smash') {
      clearSmash(inf);
      A.planted = false;
    }

    // ── breach gap: walk in and straight through (no climb) ──
    if (pm === 'gap') {
      const gc = gapClampX(pseg, inf.x, W);
      const inGapX = inf.x >= gc.lo - 2 && inf.x <= gc.hi + 2;
      const nearFace = inf.y >= py - 30;
      if (inGapX && nearFace) {
        beginCross(inf, clamp(inf.x, gc.lo, gc.hi), true, pseg);
        stepCross(inf, dt, A);
        return;
      }
      inf.state = 'approach';
      steerTo(inf, A, px, py, speedCap(inf), 1);
      if (inf.y > wallY - r - 76) A.faceAngle = Math.atan2(ty - inf.y, tx - inf.x);
      return;
    }

    // ── smasher: plant at the wall and break the segment under us ──
    if (pm === 'smash') {
      const dx = px - inf.x;
      const pressed = inf.y >= wallY - r - 8.5;
      // 'engaged' = mid wind-up (coiling back from the wall) / just impacted / planted and
      // shrugging off a light stagger. The "at wall" box is deeper while engaged.
      const engaged =
        wasWinding || inf.smashWinding || inf.smashImpactPulse > 0 || (bruteArmor && inf.staggerTimer > 0);
      const yTol = engaged ? r + 22 : r + 13;
      const xTol = Math.max(engaged ? 30 : 12, r * (engaged ? 0.9 : 0.5));
      const atWall = inf.y >= wallY - yTol && Math.abs(dx) <= xTol;
      if (!atWall) {
        // Still planted at the wall face (coiled back, slid sideways, or braced under fire):
        // keep the cadence and finish the swing while steering back toward the anchor.
        const nearWallY = inf.y >= wallY - yTol;
        const keepCadence = nearWallY && (wasWinding || inf.smashWinding || inf.smashCycle > 0);
        if (keepCadence) {
          stepSmash(inf, dt, g, A, px);
          return;
        }
        inf.smashWinding = false;
        inf.smashTimer = 0;
        if (!pressed) inf.smashCycle = 0;
        if (pressed) inf.pressTimer += dt;
        else inf.pressTimer = Math.max(0, inf.pressTimer - dt * 2);
        const squeezed = pressed && inf.pressTimer >= 0.45 && Math.abs(dx) <= Math.max(26, r * 0.95);
        if (!squeezed) {
          inf.state = 'approach';
          steerTo(inf, A, px, py, speedCap(inf), 1);
          if (inf.y > wallY - r - 70) A.faceAngle = Math.atan2(ty - inf.y, tx - inf.x);
          return;
        }
        stepSmash(inf, dt, g, A, inf.x);
        return;
      }
      stepSmash(inf, dt, g, A, px);
      return;
    }

    // ── climber: walk to the wall point, then climb ──
    const dx = px - inf.x;
    const arrive = Math.abs(dx) <= Math.max(5, r * 0.4) && inf.y >= py - 14;
    if (arrive) {
      startClimb(inf, g, px);
      stepClimb(inf, dt, g, A);
      return;
    }
    const pressed = inf.y >= wallY - r - 6.5;
    if (pressed) inf.pressTimer += dt;
    else inf.pressTimer = Math.max(0, inf.pressTimer - dt * 2);
    if (pressed && inf.pressTimer >= 0.32 + hash01(inf.seed, 23) * 0.35) {
      // Wedged against the wall by the crowd: start clawing up right here.
      startClimb(inf, g, inf.x);
      stepClimb(inf, dt, g, A);
      return;
    }
    inf.state = 'approach';
    steerTo(inf, A, px, py, speedCap(inf), 1);
    if (inf.y > wallY - r - 70) A.faceAngle = Math.atan2(ty - inf.y, tx - inf.x);
    return;
  }

  // ════ SOUTH creature, target north of the wall: claw at the wall, unreachable ════
  if (infSouth && !targetSouth) {
    cancelAttack(inf);
    clearSmash(inf);
    inf.state = 'hunt';
    const lo = W.wallX0 + r + 8;
    const hi = Math.max(lo, W.wallX1 - r - 8);
    const wx = clamp(tx + Math.sin(inf.clock * 0.5 + inf.seedPhase) * 26, lo, hi);
    const wy = wallY + r + 7;
    const d = Math.hypot(wx - inf.x, wy - inf.y);
    if (d > 10) {
      steerTo(inf, A, wx, wy, speedCap(inf) * 0.85, 1);
    } else {
      // pace along the wall face, clawing uselessly
      A.desVx = Math.cos(inf.clock * 1.3 + inf.seedPhase) * inf.speedNom * 0.4;
      A.desVy = 0;
    }
    A.faceAngle = Math.atan2(ty - inf.y, tx - inf.x);
    return;
  }

  // ════ ACCESSIBLE: same side as target ════
  inf.pressTimer = 0;
  if (isFlare) {
    stepFlare(inf, dt, A, tx, ty);
    return;
  }
  stepCombat(inf, dt, g, A, ref, kind, tx, ty);
}

// ─────────────────────────────────────────────────────────────────────────────
// Demo (menu diorama) behaviour: ambient, silent, never south, never damaging
// ─────────────────────────────────────────────────────────────────────────────

function beginDemoMill(inf, wallY) {
  const r = inf.radius;
  inf._demoSub = 'mill';
  inf._demoCycle++;
  inf._demoTimer = 2.2 + hash01(inf.seed, 37 + inf._demoCycle) * 3.4;
  const dir = hash01(inf.seed, 41 + inf._demoCycle) < 0.5 ? -1 : 1;
  const lo = W.wallX0 + 34;
  const hi = Math.max(lo, W.wallX1 - 34);
  inf._demoMillX = clamp(inf._demoAnchorX + dir * (26 + hash01(inf.seed, 43 + inf._demoCycle) * 58), lo, hi);
  const pressY = wallY - r - 6.5;
  inf._demoMillY = clamp(
    pressY - 14 - hash01(inf.seed, 47 + inf._demoCycle) * (26 + r * 0.9),
    110,
    Math.max(110, pressY - 8),
  );
}

function beginDemoPress(inf) {
  inf._demoSub = 'press';
  inf._demoCycle++;
  const lo = W.wallX0 + 40;
  const hi = Math.max(lo, W.wallX1 - 40);
  inf._demoAnchorX = clamp(
    inf.x + (hash01(inf.seed, 53 + inf._demoCycle) * 2 - 1) * 52,
    lo,
    hi,
  );
  inf._demoTimer = 5.5 + hash01(inf.seed, 59 + inf._demoCycle) * 4.5;
}

/** Ambient drift toward the wall, alternating climb-in-place and milling. Never crosses. */
function stepDemo(inf, dt) {
  const wallY = W.wallY;
  const r = inf.radius;
  const pressY = wallY - r - 6.5;
  const A = resetA(inf);

  inf.side = 'north';
  inf.targetKind = null;
  inf.targetId = null;
  inf.targetType = null;
  inf.staggerTimer = 0;
  inf.heavyStagger = false;
  cancelAttack(inf);
  clearSmash(inf);
  inf.climbStarted = false;
  inf.climbInterrupted = false;
  inf.climbTimer = 0;
  inf.crossing = false;
  inf.crossInterrupted = false;
  inf.crossViaGap = false;
  inf.crossSeg = null;
  inf.pressTimer = 0;
  // Demo creatures never lunge/pounce.
  inf.lungeTimer = 0;

  if (inf._demoSub === 'climb' && inf.isBrute) inf._demoSub = 'press';

  inf._demoClock += dt;
  inf._demoTimer -= dt;

  // ── phase transitions ──
  if (inf._demoSub === 'climb') {
    if (inf._demoTimer <= 0) beginDemoMill(inf, wallY);
  } else if (inf._demoSub === 'mill') {
    if (Math.hypot(inf._demoMillX - inf.x, inf._demoMillY - inf.y) < 10 || inf._demoTimer <= 0) beginDemoPress(inf);
  } else {
    // 'press'
    const dArr = Math.hypot(inf._demoAnchorX - inf.x, pressY - inf.y);
    if (dArr < 5.5) {
      if (inf._demoTimer <= 0) {
        if (inf.isBrute) {
          // smashers just linger and lean on the wall
          inf._demoTimer = 3 + hash01(inf.seed, 31 + (++inf._demoCycle)) * 3;
        } else {
          inf._demoSub = 'climb';
          inf._demoTimer = 2.4 + hash01(inf.seed, 31 + (++inf._demoCycle)) * 2.8;
        }
      }
    } else if (inf._demoTimer <= 0) {
      beginDemoMill(inf, wallY);
    }
  }

  // ── steering target for the current sub-state ──
  let targetX;
  let targetY;
  let ambientClimb = false;
  if (inf._demoSub === 'climb') {
    inf.state = 'climb';
    ambientClimb = true;
    targetX = inf._demoAnchorX + Math.sin(inf._demoClock * 0.6 + inf.seedPhase * 1.7) * 5;
    targetY = pressY - 1.5 + Math.sin(inf._demoClock * 2.1 + inf.seedPhase) * Math.min(2.6, r * 0.2);
  } else if (inf._demoSub === 'mill') {
    inf.state = 'approach';
    targetX = inf._demoMillX;
    targetY = inf._demoMillY;
  } else {
    inf.state = 'approach';
    targetX = inf._demoAnchorX;
    targetY = pressY;
  }

  const cap = Math.max(10, speedCap(inf) * (inf._demoSub === 'mill' ? 0.42 : 0.5));
  const d = Math.hypot(targetX - inf.x, targetY - inf.y);
  if (d > 0.5) {
    const sp = Math.min(cap, d * 3.2);
    A.desVx = ((targetX - inf.x) / d) * sp;
    A.desVy = ((targetY - inf.y) / d) * sp;
  }
  A.accel = Math.max(180, inf.accel * 0.75);

  if (ambientClimb) {
    A.faceAngle = HALF_PI + Math.sin(inf._demoClock * 2.1 + inf.seedPhase) * 0.2;
    A.lookAngle = HALF_PI + Math.sin(inf._demoClock * 1.3 + inf.seedPhase) * 0.35;
    A.attack = 0.45 + 0.45 * Math.sin(inf._demoClock * 3.4 + inf.seedPhase);
  } else if (d > 6) {
    A.faceAngle = Math.atan2(targetY - inf.y, targetX - inf.x);
    A.lookAngle = A.faceAngle;
  } else {
    A.faceAngle = HALF_PI;
    A.lookAngle = HALF_PI + Math.sin(inf._demoClock * 0.9 + inf.seedPhase) * 0.3;
  }

  // Heavies pulse against the wall purely as a visual beat (no damage, no events, state stays 'approach').
  if (inf.isBrute && inf._demoSub === 'press') {
    const dArr = Math.hypot(inf._demoAnchorX - inf.x, pressY - inf.y);
    if (dArr < 14) {
      const cyc = inf._demoClock % 3.8;
      if (cyc > 2.95 && cyc < 3.55) {
        A.modeOverride = 'smash';
        A.attack = clamp((cyc - 2.95) / 0.6, 0, 1);
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Physics, constraints, animation handoff
// ─────────────────────────────────────────────────────────────────────────────

function sanitizeInf(inf) {
  if (!Number.isFinite(inf.x)) inf.x = W.w * 0.5;
  if (!Number.isFinite(inf.y)) inf.y = 100;
  if (!Number.isFinite(inf.vx)) inf.vx = 0;
  if (!Number.isFinite(inf.vy)) inf.vy = 0;
  if (!Number.isFinite(inf.knockVx)) inf.knockVx = 0;
  if (!Number.isFinite(inf.knockVy)) inf.knockVy = 0;
  if (!Number.isFinite(inf.angle)) inf.angle = HALF_PI;
  if (!Number.isFinite(inf.radius) || inf.radius <= 0) inf.radius = Math.max(3, num(inf.spec && inf.spec.radius, 14));
  if (!Number.isFinite(inf.staggerTimer) || inf.staggerTimer < 0) inf.staggerTimer = 0;
  if (!Number.isFinite(inf.attackCd) || inf.attackCd < 0) inf.attackCd = 0;
  if (!Number.isFinite(inf.windup) || inf.windup < 0) inf.windup = 0;
  if (!Number.isFinite(inf.attackTimer) || inf.attackTimer < 0) inf.attackTimer = 0;
  if (!Number.isFinite(inf.climbTimer) || inf.climbTimer < 0) inf.climbTimer = 0;
  if (!Number.isFinite(inf.climbDuration) || inf.climbDuration <= 0) {
    inf.climbDuration = clamp(num(inf.spec && inf.spec.climbTime, 2.2), 0.3, 9);
  }
  if (!Number.isFinite(inf.burstPhase)) inf.burstPhase = 0;
  if (!Number.isFinite(inf.lungeTimer) || inf.lungeTimer < 0) inf.lungeTimer = 0;
  if (!Number.isFinite(inf.lungeCd) || inf.lungeCd < 0) inf.lungeCd = 0;
  if (!Number.isFinite(inf.smashCycle)) inf.smashCycle = 0;
  if (inf.heavyStagger == null) inf.heavyStagger = false;
  if (inf.limpFlag == null) inf.limpFlag = false;
  if (!Number.isFinite(inf.clock)) inf.clock = 0;
  if (!Number.isFinite(inf.gaitPhase)) inf.gaitPhase = 0;
  if (inf.side !== 'south') inf.side = 'north';
  if (!inf.anim || typeof inf.anim !== 'object') {
    inf.anim = { mode: 'idle', moving: false, speed: 0, attack: 0, lookAngle: inf.angle };
  }
}

/** World bounds + wall rules + state transitions that depend on final position. */
function resolveClamp(inf, demo, r) {
  const wallY = W.wallY;
  const st = inf.state;

  // world x
  const xm = 10 + Math.min(18, r * 0.5);
  if (inf.x < xm) {
    inf.x = xm;
    if (inf.vx < 0) inf.vx = 0;
    if (inf.knockVx < 0) inf.knockVx = 0;
  } else if (inf.x > W.w - xm) {
    inf.x = W.w - xm;
    if (inf.vx > 0) inf.vx = 0;
    if (inf.knockVx > 0) inf.knockVx = 0;
  }

  // ── demo: always north, pressed against the north face at most ──
  if (demo) {
    inf.side = 'north';
    const yMax = wallY - r - 6;
    if (inf.y > yMax) {
      inf.y = yMax;
      if (inf.vy > 0) inf.vy = 0;
      if (inf.knockVy > 0) inf.knockVy = 0;
    }
    if (inf.y < 14) {
      inf.y = 14;
      if (inf.vy < 0) inf.vy = 0;
    }
    return;
  }

  // ── crossing (over the wall top or through a breach) ──
  if (st === 'cross') {
    if (inf.crossViaGap && inf.crossSeg) {
      const gc = gapClampX(inf.crossSeg, inf.x, W);
      if (inf.x < gc.lo) {
        inf.x = gc.lo;
        if (inf.vx < 0) inf.vx = 0;
        if (inf.knockVx < 0) inf.knockVx = 0;
      } else if (inf.x > gc.hi) {
        inf.x = gc.hi;
        if (inf.vx > 0) inf.vx = 0;
        if (inf.knockVx > 0) inf.knockVx = 0;
      }
    }
    // don't get knocked back off the north face while hauling up
    if (inf.y < wallY - r - 4) {
      if (inf.vy < 0) inf.vy = 0;
      if (inf.knockVy < 0) inf.knockVy = 0;
    }
    if (inf.y >= inf.crossYTarget - 2.5) {
      // made it over
      inf.side = 'south';
      inf.state = 'hunt';
      inf.climbStarted = false;
      inf.crossing = false;
      inf.crossViaGap = false;
      inf.crossSeg = null;
      inf.pressTimer = 0;
    }
    if (inf.side === 'south') {
      const lim = wallY + r + 4;
      if (inf.y < lim) inf.y = lim;
      const yMax = W.h - 10;
      if (inf.y > yMax) inf.y = yMax;
    } else if (inf.y < 12) {
      inf.y = 12;
      if (inf.vy < 0) inf.vy = 0;
    }
    return;
  }

  // ── climbing the north face: pinned north, never through ──
  if (st === 'climb') {
    const yMax = wallY - Math.max(6, r * 0.4);
    if (inf.y > yMax) {
      inf.y = yMax;
      if (inf.vy > 0) inf.vy = 0;
      if (inf.knockVy > 0) inf.knockVy = 0;
    }
    if (inf.y < 12) {
      inf.y = 12;
      if (inf.vy < 0) inf.vy = 0;
    }
    if (inf.x < W.wallX0) inf.x = W.wallX0;
    else if (inf.x > W.wallX1) inf.x = W.wallX1;
    return;
  }

  // ── normal wall constraint ──
  if (inf.side === 'north') {
    if (inf.crossing && inf.y > wallY) {
      // staggered while on top of the wall: tumble to the south side
      inf.side = 'south';
      inf.crossing = false;
      inf.crossInterrupted = false;
      inf.crossViaGap = false;
      inf.crossSeg = null;
      inf.pressTimer = 0;
    } else {
      // keep `crossing` alive while a flinched crossing waits to resume
      if (!inf.crossInterrupted) inf.crossing = false;
      const lim = wallY - r - 4;
      if (inf.y > lim) {
        inf.y = lim;
        if (inf.vy > 0) inf.vy = 0;
        if (inf.knockVy > 0) inf.knockVy = 0;
      }
      if (inf.y < 10) {
        inf.y = 10;
        if (inf.vy < 0) inf.vy = 0;
      }
    }
  }
  if (inf.side === 'south') {
    const lim = wallY + r + 4;
    if (inf.y < lim) {
      inf.y = lim;
      if (inf.vy < 0) inf.vy = 0;
      if (inf.knockVy < 0) inf.knockVy = 0;
    }
    const yMax = W.h - 10;
    if (inf.y > yMax) {
      inf.y = yMax;
      if (inf.vy > 0) inf.vy = 0;
      if (inf.knockVy > 0) inf.knockVy = 0;
    }
  }
}

function locoMode(inf, spd, speedNorm) {
  const moving = spd > 2.5 && speedNorm > 0.04;
  if (!moving) return 'idle';
  if (inf.isHopper) return 'hop';
  if (inf.isCrawler) return 'crawl';
  const fast = !inf.isBrute && (inf.isRunner || inf.isStalker || spd > 62);
  if (fast && speedNorm > 0.3) return 'run';
  return 'walk';
}

/** Write inf.anim (in place) and call updateRig(inf, dt, mode). */
function finishAnim(inf, dt, A) {
  const a = inf.anim;
  const st = inf.state;
  const steerSpeed = Math.hypot(inf.vx, inf.vy);

  // Facing
  let want = A.faceAngle;
  if (!Number.isFinite(want)) {
    if (steerSpeed > 4 && st !== 'stagger') want = Math.atan2(inf.vy, inf.vx);
    else want = inf.angle;
  }
  if (st !== 'stagger' && dt > 0) {
    inf.angle = wrapAngle(approachAngle(inf.angle, want, inf.turnRate * dt));
  }

  const speedNorm = clamp(steerSpeed / inf.speedRef, 0, 1);
  let mode;
  if (st === 'stagger') mode = 'stagger';
  else if (st === 'climb') mode = 'climb';
  else if (st === 'cross') mode = inf.crossViaGap ? locoMode(inf, steerSpeed, speedNorm) : 'climb';
  else if (st === 'attack') mode = 'attack';
  else if (st === 'smash') {
    mode = inf.smashWinding || inf.smashImpactPulse > 0 ? 'smash' : steerSpeed > 5 ? 'walk' : 'idle';
  } else if (st === 'flare') mode = 'flare';
  else mode = locoMode(inf, steerSpeed, speedNorm);
  if (A.modeOverride) mode = A.modeOverride;

  a.mode = mode;
  a.speed = speedNorm;
  a.attack = clamp(A.attack, 0, 1);
  const special = st === 'climb' || (st === 'cross' && !inf.crossViaGap) || st === 'attack' || st === 'smash' || st === 'flare';
  a.moving = st === 'stagger' ? false : special ? true : steerSpeed > 3;

  const lookTarget = Number.isFinite(A.lookAngle) ? A.lookAngle : inf.angle;
  const curLook = Number.isFinite(a.lookAngle) ? a.lookAngle : inf.angle;
  a.lookAngle = dt > 0 ? wrapAngle(approachAngle(curLook, lookTarget, Math.max(4, inf.turnRate * 1.3) * dt)) : lookTarget;

  if (typeof updateRig === 'function') updateRig(inf, dt, mode);
}

// ─────────────────────────────────────────────────────────────────────────────
// Public: updateInfected
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Advance one infected creature: AI, movement, collision, wall rules, animation hints
 * and rig pose. Calls Game services (chooseTarget / damageSurvivor / damageWall) and
 * emits climb_start / infected_attack per docs/ARCHITECTURE.md §9a.
 * @param {object} inf
 * @param {number} dt seconds (clamped to 0.1)
 * @param {object} game Game instance (or partial fake)
 */
export function updateInfected(inf, dt, game) {
  if (!inf || typeof inf !== 'object') return;
  if (!inf._ready) ensureInfFields(inf);
  sanitizeInf(inf);

  let step = Number.isFinite(dt) ? dt : 0;
  if (step < 0) step = 0;
  else if (step > 0.1) step = 0.1;

  const g = game && typeof game === 'object' ? game : EMPTY_GAME;
  const wallY = W.wallY;

  // Dead objects are Game's to remove; keep fields/rig coherent if still called.
  if (inf.dead) {
    inf.state = 'dead';
    inf.vx = 0;
    inf.vy = 0;
    inf.knockVx = 0;
    inf.knockVy = 0;
    const a = inf.anim;
    a.mode = 'dead';
    a.moving = false;
    a.speed = 0;
    a.attack = 0;
    if (typeof updateRig === 'function') updateRig(inf, step, 'dead');
    return;
  }

  // ── timers ──
  if (inf.staggerTimer > 0) {
    inf.staggerTimer -= step;
    if (inf.staggerTimer < 0) inf.staggerTimer = 0;
  }
  if (inf.attackCd > 0) {
    inf.attackCd -= step;
    if (inf.attackCd < 0) inf.attackCd = 0;
  }
  if (inf.lungeTimer > 0) {
    inf.lungeTimer -= step;
    if (inf.lungeTimer < 0) inf.lungeTimer = 0;
  }
  if (inf.lungeCd > 0) {
    inf.lungeCd -= step;
    if (inf.lungeCd < 0) inf.lungeCd = 0;
  }
  if (inf.smashImpactPulse > 0) {
    inf.smashImpactPulse -= step;
    if (inf.smashImpactPulse < 0) inf.smashImpactPulse = 0;
  }
  inf.clock += step;
  inf.gaitPhase += step * (1.8 + inf.speedNom * 0.05);
  if (inf.bursts && inf.burstPeriod > 0) {
    inf.burstPhase += step;
    if (inf.burstPhase >= inf.burstPeriod) {
      inf.burstPhase -= inf.burstPeriod * Math.floor(inf.burstPhase / inf.burstPeriod);
    }
  }

  // ── choose behaviour: demo diorama vs. live hunt ──
  const demo = !!inf.demo || g.phase === 'menu';
  if (demo) {
    stepDemo(inf, step);
  } else {
    stepLive(inf, step, g);
  }
  const A = _a;

  // ── steering: accelerate current velocity toward desired velocity ──
  if (step > 0) {
    const dvx = A.desVx - inf.vx;
    const dvy = A.desVy - inf.vy;
    const maxDv = Math.max(20, A.accel) * step;
    const dl = Math.sqrt(dvx * dvx + dvy * dvy);
    if (dl > 1e-9) {
      const k = dl > maxDv ? maxDv / dl : 1;
      inf.vx += dvx * k;
      inf.vy += dvy * k;
    }
    // Knockback velocity is integrated separately and bleeds off with friction.
    // A planted smasher (hyper-armor, no heavyStagger) braces against light hits entirely:
    // knock does not move it and is shed quickly. Heavy hits arrive unbraced with a stagger.
    const planted = A.planted === true;
    inf.x += (inf.vx + (planted ? 0 : inf.knockVx)) * step;
    inf.y += (inf.vy + (planted ? 0 : inf.knockVy)) * step;
    const kf = Math.exp(-(planted ? Math.max(inf.knockDrag, 24) : inf.knockDrag) * step);
    inf.knockVx *= kf;
    inf.knockVy *= kf;
    if (Math.abs(inf.knockVx) < 1.5) inf.knockVx = 0;
    if (Math.abs(inf.knockVy) < 1.5) inf.knockVy = 0;
    // soft crowd separation (spatial hash, local 3×3 cells)
    separate(inf, g);
  }

  // ── bounds, wall rules, crossing completion ──
  resolveClamp(inf, demo, inf.radius);

  // Final safety net: never let NaN escape into the simulation.
  if (!Number.isFinite(inf.x) || !Number.isFinite(inf.y)) {
    sanitizeInf(inf);
    inf.vx = 0;
    inf.vy = 0;
    inf.knockVx = 0;
    inf.knockVy = 0;
    inf.x = clamp(inf.x, 20, W.w - 20);
    inf.y = inf.side === 'south' ? Math.max(wallY + inf.radius + 8, 600) : Math.min(wallY - inf.radius - 8, 120);
  }

  // ── animation handoff + rig pose ──
  finishAnim(inf, step, A);
}

// ─────────────────────────────────────────────────────────────────────────────
// Public: spawnDemoSwarm
// ─────────────────────────────────────────────────────────────────────────────

function weightedKey(rng, keys, arche) {
  const spOf = (k) => (arche && arche[k] ? arche[k] : null);
  let total = 0;
  for (let i = 0; i < keys.length; i++) {
    const sp = spOf(keys[i]);
    total += Math.max(0, num(sp && sp.weight, 1));
  }
  if (total <= 0) return keys[Math.floor(rng() * keys.length) % keys.length];
  let roll = rng() * total;
  for (let i = 0; i < keys.length; i++) {
    const sp = spOf(keys[i]);
    roll -= Math.max(0, num(sp && sp.weight, 1));
    if (roll <= 0) return keys[i];
  }
  return keys[keys.length - 1];
}

/**
 * Build the menu diorama swarm: mixed archetypes spread across the north width,
 * near the wall / pressing / milling, with varied ambient timers. All demo:true.
 * Game assigns the returned array to game.infected. Uses game.rng when present,
 * otherwise a fixed-seed fallback so the diorama is deterministic.
 * @param {object} game
 * @param {number} [count=26]
 * @returns {object[]}
 */
export function spawnDemoSwarm(game, count = 26) {
  const g = game && typeof game === 'object' ? game : EMPTY_GAME;
  const rng = typeof g.rng === 'function' ? g.rng : mulberry32(hashSeed('wz3-demo-swarm-v1'));
  let n = Number.isFinite(count) ? Math.floor(count) : 26;
  if (n < 0) n = 0;
  if (n > 80) n = 80;

  const arche = ARCHETYPES && typeof ARCHETYPES === 'object' ? ARCHETYPES : null;
  const normal = [];
  const heavies = [];
  if (arche) {
    for (const k of Object.keys(arche)) {
      const sp = arche[k];
      if (!sp || typeof sp !== 'object') continue;
      if (num(sp.wallDamage, 0) > 0) heavies.push(k);
      else normal.push(k);
    }
  }
  if (!normal.length && !heavies.length) normal.push('walker');

  const order = shuffle(rng, normal.slice());
  const wallY = W.wallY;
  const spanLo = W.wallX0 + 50;
  const spanHi = Math.max(spanLo + 10, W.wallX1 - 50);
  const bruteAt = heavies.length && n >= 9 ? Math.floor(n * 0.64) : -1;
  const out = [];

  for (let i = 0; i < n; i++) {
    let type;
    if (i === bruteAt) {
      type = heavies[Math.floor(rng() * heavies.length) % heavies.length];
    } else if (i < order.length) {
      type = order[i];
    } else if (normal.length) {
      type = weightedKey(rng, normal, arche);
    } else {
      type = heavies[Math.floor(rng() * heavies.length) % heavies.length];
    }

    const spec = (arche && arche[type]) || FALLBACK_SPEC;
    const isHeavy = num(spec.wallDamage, 0) > 0;
    const rad = Math.max(3, num(spec.radius, 14));
    // Stratified across the wall width with jitter.
    const u = (i + 0.5 + (rng() - 0.5) * 0.7) / Math.max(1, n);
    const x = clamp(spanLo + u * (spanHi - spanLo) + (rng() - 0.5) * 26, W.wallX0 + 30, W.wallX1 - 30);

    const pressY = wallY - rad - 8;
    const depth = rng();
    let y;
    if (isHeavy) y = clamp(wallY - rad - 22 - rng() * 44, 150, pressY);
    else if (depth < 0.5) y = clamp(wallY - rad - 12 - rng() * 42, 150, pressY); // hugging the wall
    else if (depth < 0.82) y = clamp(wallY - 90 - rng() * 150, 130, pressY); // mid field
    else y = clamp(110 + rng() * 150, 90, pressY); // rear

    const inf = createInfected(type, x, y, rng, {
      demo: true,
      side: 'north',
      angle: HALF_PI + (rng() - 0.5) * 0.5,
    });

    // Varied ambient phases so the diorama is already alive on the first frame.
    const nearWall = y >= wallY - rad - 42;
    const phaseRoll = rng();
    if (!isHeavy && nearWall && phaseRoll < 0.42) {
      inf._demoSub = 'climb';
      inf.state = 'climb';
      inf._demoAnchorX = x;
      inf._demoTimer = 1.2 + rng() * 3.2;
      inf.y = Math.min(y, wallY - rad - 7 - rng() * 3);
    } else if (phaseRoll < 0.28) {
      inf._demoSub = 'mill';
      inf.state = 'approach';
      inf._demoTimer = 2 + rng() * 3;
      const dir = rng() < 0.5 ? -1 : 1;
      inf._demoMillX = clamp(x + dir * (30 + rng() * 50), W.wallX0 + 34, W.wallX1 - 34);
      inf._demoMillY = clamp(y - 10 - rng() * 34, 120, Math.max(120, pressY - 8));
      inf._demoAnchorX = x;
    } else {
      inf._demoSub = 'press';
      inf.state = 'approach';
      inf._demoTimer = 1.5 + rng() * 3.8;
      inf._demoAnchorX = x;
    }
    out.push(inf);
  }
  return out;
}
