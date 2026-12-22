// Infected creation + AI tests (real config/infected/rig modules under Node, no browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCHETYPES, WORLD, PLAYER } from '../../src/game/config.js';
import { createInfected, updateInfected, spawnDemoSwarm } from '../../src/game/infected.js';
import { mulberry32 } from '../../src/core/rng.js';

const DT = 0.05;

function makeWall() {
  const wall = [];
  const x0 = WORLD.wallX0;
  const x1 = WORLD.wallX1;
  const n = WORLD.segmentCount;
  const span = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    wall.push({
      index: i, x0: x0 + span * i, x1: i === n - 1 ? x1 : x0 + span * (i + 1),
      y: WORLD.wallY, hp: 220, maxHp: 220, breached: false, hits: 0, lastHitAt: -999,
    });
  }
  return wall;
}

/** Minimal stub implementing the Game services updateInfected may call. */
function stubGame(overrides = {}) {
  const events = [];
  const g = {
    emitted: events,
    phase: 'playing',
    time: 0,
    wall: makeWall(),
    player: { id: 'player', isPlayer: true, x: 960, y: 790, radius: PLAYER.radius, hp: 100, maxHp: 100, state: 'active', alive: true },
    squad: [],
    infected: [],
    flare: null,
    events: { emit: (type, payload) => events.push({ type, payload }) },
    hits: [],
    wallHits: [],
    chooseTarget(inf) {
      const p = this.player;
      if (this.flare && this.flare.timeLeft > 0 && !inf.isBrute) {
        const dx = inf.x - this.flare.x, dy = inf.y - this.flare.y;
        if (dx * dx + dy * dy <= this.flare.radius * this.flare.radius) return { kind: 'flare', ref: this.flare };
      }
      return { kind: 'survivor', ref: p };
    },
    damageSurvivor(s, amount, inf) {
      this.hits.push({ amount, type: inf && inf.type, t: this.time, hpBefore: s.hp });
      s.hp = Math.max(0, s.hp - amount);
      return true;
    },
    damageWall(seg, amount, inf) {
      if (!seg || seg.breached) return 0;
      const actual = Math.min(seg.hp, amount);
      seg.hp = Math.max(0, seg.hp - amount);
      seg.hits += 1;
      this.wallHits.push({ segment: seg.index, amount, t: this.time, type: inf && inf.type });
      if (seg.hp <= 0) { seg.hp = 0; seg.breached = true; }
      return actual;
    },
    ...overrides,
  };
  return g;
}

test('createInfected: every archetype exposes the contract fields and resolved body', () => {
  for (const [type, spec] of Object.entries(ARCHETYPES)) {
    const rng = mulberry32(12345);
    const inf = createInfected(type, 500, 120, rng);
    assert.equal(inf.type, type);
    assert.equal(inf.spec, spec);
    for (const f of ['id', 'x', 'y', 'vx', 'vy', 'angle', 'radius', 'scale', 'hp', 'maxHp', 'state', 'side', 'rig', 'body', 'tier', 'isElite', 'isBrute', 'seed', 'anim']) {
      assert.ok(inf[f] !== undefined, `${type}.${f} missing`);
    }
    assert.equal(inf.side, 'north');
    assert.equal(inf.state, 'approach');
    assert.equal(inf.dead, false);
    assert.equal(inf.demo, false);
    assert.equal(inf.isElite, false);
    assert.equal(inf.isBrute, type === 'brute');
    assert.equal(inf.tier, spec.tier);
    assert.equal(inf.hp, spec.hp);
    assert.equal(inf.maxHp, spec.hp);
    assert.equal(inf.radius, spec.radius);
    assert.equal(inf.scale, spec.scale);
    assert.ok(inf.rig && typeof inf.rig === 'object', `${type} rig initialized`);
    assert.ok(inf.anim && typeof inf.anim.mode === 'string', `${type} anim hints`);
    // Body: configured-zero limbs stay missing; present limbs resolve to a positive length.
    for (const limb of ['leftArm', 'rightArm', 'leftLeg', 'rightLeg']) {
      if (spec.body[limb] === 0) assert.equal(inf.body[limb], 0, `${type}.body.${limb} must stay missing`);
      else assert.ok(inf.body[limb] > 0, `${type}.body.${limb} present (${inf.body[limb]})`);
    }
    assert.ok(inf.body.torso > 0 && inf.body.bulk > 0 && inf.body.head > 0);
  }
});

test('createInfected: missing-limb masks survive body resolution (signature stumps stay zero)', () => {
  const expectZero = {
    walker: [], runner: [], stalker: [], brute: [],
    crawler: ['leftLeg', 'rightLeg'],
    one_arm_crawler: ['rightArm', 'leftLeg', 'rightLeg'],
    one_arm: ['leftArm'],
    worm: ['leftArm', 'rightArm', 'leftLeg', 'rightLeg'],
    hopper: ['rightArm', 'rightLeg'],
    armless: ['leftArm', 'rightArm'],
    tripod: ['rightLeg'],
  };
  for (const [type, zeros] of Object.entries(expectZero)) {
    for (let k = 0; k < 5; k++) {
      const inf = createInfected(type, 600, 100, mulberry32(k * 977 + 1));
      for (const limb of ['leftArm', 'rightArm', 'leftLeg', 'rightLeg']) {
        if (zeros.includes(limb)) assert.equal(inf.body[limb], 0, `${type} seed#${k}: ${limb} should be missing`);
        else assert.ok(inf.body[limb] > 0, `${type} seed#${k}: ${limb} should be present`);
      }
    }
  }
});

test('createInfected: deterministic for the same seed, tolerant of unknown types and bad coords', () => {
  const a = createInfected('one_arm_crawler', 400, 100, mulberry32(42));
  const b = createInfected('one_arm_crawler', 400, 100, mulberry32(42));
  assert.deepEqual({ ...a, id: 0 }, { ...b, id: 0 });
  const fallback = createInfected('not_a_real_type', -50, 99999, mulberry32(1));
  assert.equal(fallback.spec, ARCHETYPES.walker, 'unknown type falls back to walker spec');
  assert.ok(fallback.x >= 12 && fallback.x <= WORLD.w - 12);
  assert.ok(fallback.y >= 10 && fallback.y <= WORLD.h - 10);
  const elite = createInfected('walker', 100, 100, mulberry32(7), { elite: true, side: 'south' });
  assert.equal(elite.isElite, true);
  assert.equal(elite.side, 'south');
});

test('AI: every climber archetype approaches, climbs, crosses south and damages the survivor', () => {
  for (const type of Object.keys(ARCHETYPES)) {
    if (type === 'brute') continue;
    const g = stubGame();
    const inf = createInfected(type, 960, 100, mulberry32(99));
    g.infected = [inf];
    const seen = new Set();
    let crossedAt = -1;
    let firstHitAt = -1;
    for (let i = 0; i < 1600 && firstHitAt < 0; i++) {
      g.time += DT;
      updateInfected(inf, DT, g);
      seen.add(inf.state);
      if (inf.side === 'south' && crossedAt < 0) crossedAt = g.time;
      if (g.hits.length && firstHitAt < 0) firstHitAt = g.time;
      assert.ok(Number.isFinite(inf.x) && Number.isFinite(inf.y), `${type} position finite`);
    }
    assert.ok(seen.has('climb'), `${type} climbs the wall (states: ${[...seen].join(',')})`);
    assert.ok(seen.has('cross'), `${type} crosses the wall (states: ${[...seen].join(',')})`);
    assert.ok(crossedAt > 0, `${type} ends up south`);
    assert.ok(firstHitAt > 0, `${type} attacks the survivor within 80s (hits=${g.hits.length})`);
    assert.ok(g.wallHits.length === 0, `${type} must not smash the wall`);
    const dmg = g.hits[0].amount;
    assert.equal(dmg, ARCHETYPES[type].damage, `${type} deals its spec damage`);
    // Crossed the wall inside the wall corridor (never teleported around it).
    assert.ok(inf.x > WORLD.wallX0 - 60 && inf.x < WORLD.wallX1 + 60, `${type} stayed within wall span`);
  }
});

test('AI: brutes walk to the wall, smash the segment (64 dmg / 1.4s), breach it and never climb', () => {
  const g = stubGame();
  const brute = createInfected('brute', 960, 100, mulberry32(5));
  g.infected = [brute];
  const seen = new Set();
  let breachAt = -1;
  for (let i = 0; i < 1200; i++) {
    g.time += DT;
    updateInfected(brute, DT, g);
    seen.add(brute.state);
    if (g.wall[2].breached && breachAt < 0) breachAt = g.time;
    if (breachAt > 0 && g.hits.length) break;
    assert.notEqual(brute.state, 'climb', 'brute never climbs');
    // 'cross' is only legal through a breach gap after the wall broke (never over the top).
    if (brute.state === 'cross') {
      assert.ok(brute.crossViaGap === true, 'brute only crosses through a breach gap');
      assert.ok(g.wall[2].breached || g.wall.some((w) => w.breached), 'gap exists before brute crosses');
    }
  }
  assert.ok(seen.has('smash'), 'brute enters smash state');
  assert.ok(breachAt > 0, 'brute breaches the wall');
  const seg = g.wall[2];
  assert.equal(seg.breached, true);
  assert.equal(seg.hp, 0);
  assert.equal(seg.hits, 4, '220 hp / 64 dmg = 4 hits');
  assert.deepEqual(g.wallHits.map((h) => h.amount), [64, 64, 64, 64]);
  // Spacing between smashes respects wallAttackRate (~1.4s) within a frame.
  const gaps = g.wallHits.slice(1).map((h, i) => h.t - g.wallHits[i].t);
  for (const gap of gaps) assert.ok(gap > 1.25 && gap < 1.6, `smash cadence ${gap.toFixed(2)}s`);
  // Once breached, the brute walks through the gap and attacks the survivor.
  assert.ok(g.hits.length > 0, 'brute reaches and hits the survivor after breaching');
  assert.equal(g.hits[0].amount, 26);
  assert.equal(brute.side, 'south');
});

test('AI hyper-armor: light stagger + knock under fire do not cancel a planted brute smash; heavyStagger does', () => {
  // ---- Light hits (gunfire): 0.1s stagger + small knock every 0.2s must not disturb the 1.4s cadence ----
  const g = stubGame();
  const brute = createInfected('brute', 960, 486, mulberry32(5));
  g.infected = [brute];
  let firstSmashAt = -1;
  for (let i = 0; i < 400 && firstSmashAt < 0; i++) {
    g.time += DT;
    updateInfected(brute, DT, g);
    if (brute.state === 'smash') firstSmashAt = g.time;
  }
  assert.ok(firstSmashAt > 0, 'brute plants at the wall');
  const anchorX0 = brute.x;
  for (let i = 0; i < 160 && g.wallHits.length < 4; i++) {
    g.time += DT;
    if (i % 4 === 0) {
      // Simulate light gunfire: tiny stagger + knock, no heavyStagger flag.
      brute.staggerTimer = 0.1;
      brute.knockVx = 40;
      brute.knockVy = -50;
    }
    updateInfected(brute, DT, g);
  }
  assert.equal(g.wallHits.length, 4, 'planted brute still lands all 4 hits under light fire');
  const gaps = g.wallHits.slice(1).map((h, i) => h.t - g.wallHits[i].t);
  for (const gap of gaps) assert.ok(Math.abs(gap - 1.4) < 0.12, `cadence holds under light fire (${gap.toFixed(2)}s ≈ 1.4s)`);
  assert.ok(Math.abs(brute.x - anchorX0) < 8, `planted brute is not pushed off its anchor (x=${brute.x.toFixed(1)} vs ${anchorX0.toFixed(1)})`);

  // ---- Heavy hit (shove / orbital): heavyStagger cancels the swing and resets the cadence ----
  const g2 = stubGame();
  const brute2 = createInfected('brute', 960, 486, mulberry32(6));
  g2.infected = [brute2];
  for (let i = 0; i < 200 && g2.wallHits.length < 1; i++) { g2.time += DT; updateInfected(brute2, DT, g2); }
  assert.equal(g2.wallHits.length, 1, 'first impact lands');
  // Let the next cycle run ~0.8s, then apply a heavy hit.
  for (let i = 0; i < 16; i++) { g2.time += DT; updateInfected(brute2, DT, g2); }
  brute2.heavyStagger = true;
  brute2.staggerTimer = 0.5;
  brute2.knockVx = 120; brute2.knockVy = -260;
  g2.time += DT;
  updateInfected(brute2, DT, g2);
  assert.equal(brute2.heavyStagger, false, 'heavyStagger flag is consumed by the AI');
  assert.equal(brute2.smashWinding, false, 'heavy hit cancels the wind-up');
  assert.ok(brute2.staggerTimer > 0, 'heavy hit staggers the brute');
  // No impact for at least ~1.5s after the heavy hit (cadence reset + re-plant).
  const hitsAt = g2.wallHits.length;
  const tHeavy = g2.time;
  for (let i = 0; i < 28; i++) { g2.time += DT; updateInfected(brute2, DT, g2); }
  assert.equal(g2.wallHits.length, hitsAt, `no wall impact within 1.4s of a heavy hit (t=${(g2.time - tHeavy).toFixed(2)}s)`);
  // Eventually it re-plants and resumes smashing.
  for (let i = 0; i < 200 && g2.wallHits.length === hitsAt; i++) { g2.time += DT; updateInfected(brute2, DT, g2); }
  assert.ok(g2.wallHits.length > hitsAt, 'brute recovers from the heavy hit and resumes smashing');
});

test('AI: intact wall blocks climbing infected; a breach lets them walk straight through without climbing', () => {
  const g = stubGame();
  // Segment 2 spans x 802..1118; breach it.
  g.wall[2].hp = 0;
  g.wall[2].breached = true;
  const inf = createInfected('walker', 960, 200, mulberry32(3));
  g.infected = [inf];
  const seen = new Set();
  let sawGapCross = false;
  for (let i = 0; i < 700; i++) {
    g.time += DT;
    updateInfected(inf, DT, g);
    seen.add(inf.state);
    if (inf.state === 'cross' && inf.crossViaGap) sawGapCross = true;
    if (g.hits.length) break;
  }
  assert.ok(sawGapCross, 'walker crosses via the breach gap');
  assert.ok(!seen.has('climb'), 'no climb when a gap is available right ahead');
  assert.ok(g.hits.length > 0, 'walker reaches the survivor through the breach');
});

test('AI: intact wall physically blocks north-side infected (no side flip without climb/cross)', () => {
  const g = stubGame();
  const inf = createInfected('walker', 960, 200, mulberry32(3));
  g.infected = [inf];
  let flippedIllegally = false;
  let wasCross = false;
  for (let i = 0; i < 900; i++) {
    g.time += DT;
    updateInfected(inf, DT, g);
    if (inf.state === 'cross') wasCross = true;
    if (inf.side === 'south' && !wasCross) flippedIllegally = true;
    // While north and not crossing, never below the wall centerline.
    if (inf.side === 'north' && inf.state !== 'cross' && inf.state !== 'stagger' && inf.y > WORLD.wallY - 2) {
      flippedIllegally = true;
    }
  }
  assert.equal(flippedIllegally, false);
  assert.equal(inf.side, 'south');
});

test('AI: flare lures nearby infected (they swarm it, not the wall); brutes ignore it', () => {
  const g = stubGame();
  g.flare = { x: 600, y: 260, radius: 340, timeLeft: 5, maxTime: 6 };
  const walker = createInfected('walker', 700, 200, mulberry32(11));
  const brute = createInfected('brute', 960, 430, mulberry32(12));
  g.infected = [walker, brute];
  let walkerSawFlare = false;
  for (let i = 0; i < 160; i++) {
    g.time += DT;
    updateInfected(walker, DT, g);
    updateInfected(brute, DT, g);
    if (walker.state === 'flare' || walker.targetKind === 'flare') walkerSawFlare = true;
  }
  assert.ok(walkerSawFlare, 'walker targets the flare');
  assert.ok(Math.hypot(walker.x - 600, walker.y - 260) < 60, 'walker reaches the flare');
  assert.equal(walker.side, 'north', 'lured walker stays north while flare burns');
  assert.equal(g.hits.length, 0, 'walker does not attack the survivor while lured');
  assert.ok(brute.state === 'smash' || brute.targetKind !== 'flare', 'brute ignores the lure');
  assert.ok(g.wallHits.length > 0, 'brute keeps smashing the wall');
  // Flare expires → walker resumes the assault.
  g.flare = null;
  let resumed = false;
  for (let i = 0; i < 1000 && !g.hits.length; i++) {
    g.time += DT;
    updateInfected(walker, DT, g);
    if (walker.state === 'climb' || walker.state === 'cross' || walker.side === 'south') resumed = true;
  }
  assert.ok(resumed, 'walker resumes toward survivors after flare expires');
});

test('AI: stagger + knockback interrupts action, moves the body, then recovers', () => {
  const g = stubGame();
  const inf = createInfected('walker', 960, 500, mulberry32(21));
  g.infected = [inf];
  // Let it approach the wall first.
  for (let i = 0; i < 40; i++) { g.time += DT; updateInfected(inf, DT, g); }
  const x0 = inf.x, y0 = inf.y;
  inf.knockVx = 0; inf.knockVy = -420; inf.staggerTimer = 0.6;
  updateInfected(inf, DT, g);
  assert.equal(inf.state, 'stagger');
  for (let i = 0; i < 8; i++) { g.time += DT; updateInfected(inf, DT, g); }
  assert.ok(inf.y < y0 - 10, 'knockback pushes the body away from the wall');
  assert.equal(g.hits.length, 0, 'no attacks while staggered');
  assert.equal(g.wallHits.length, 0);
  for (let i = 0; i < 20; i++) { g.time += DT; updateInfected(inf, DT, g); }
  assert.notEqual(inf.state, 'stagger', 'recovers after stagger');
});

test('AI: crowd separation keeps stacked bodies from occupying the same point', () => {
  const g = stubGame();
  const a = createInfected('walker', 800, 300, mulberry32(31));
  const b = createInfected('walker', 800, 300, mulberry32(32));
  g.infected = [a, b];
  for (let i = 0; i < 40; i++) {
    g.time += DT;
    updateInfected(a, DT, g);
    updateInfected(b, DT, g);
  }
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  assert.ok(d > 12, `stacked infected separate (distance ${d.toFixed(1)})`);
});

test('demo mode: ambient swarm never crosses the wall, never damages anything, and stays alive', () => {
  const g = stubGame({ phase: 'menu' });
  const swarm = spawnDemoSwarm({ rng: mulberry32(777), phase: 'menu', wall: g.wall, infected: [], events: g.events }, 26);
  assert.equal(swarm.length, 26);
  assert.ok(swarm.every((i) => i.demo === true));
  const types = new Set(swarm.map((i) => i.type));
  assert.ok(types.size >= 8, `diorama shows varied archetypes (${types.size})`);
  assert.ok(types.has('brute'), 'diorama includes the brute silhouette');
  g.infected = swarm;
  for (let i = 0; i < 600; i++) {
    g.time += DT;
    for (const inf of swarm) updateInfected(inf, DT, g);
  }
  for (const inf of swarm) {
    assert.equal(inf.dead, false, `${inf.type} stays alive in diorama`);
    assert.equal(inf.side, 'north', `${inf.type} never crosses in diorama`);
    assert.ok(inf.y <= WORLD.wallY - inf.radius * 0.5, `${inf.type} stays north of wall face (y=${inf.y.toFixed(1)})`);
    assert.ok(Number.isFinite(inf.x) && Number.isFinite(inf.y));
  }
  assert.equal(g.hits.length, 0, 'diorama deals no damage');
  assert.equal(g.wallHits.length, 0, 'diorama does not break the wall');
  assert.equal(g.emitted.length, 0, 'diorama emits no combat events');
});

test('robustness: updateInfected tolerates bad dt and missing game without NaN', () => {
  const inf = createInfected('crawler', 500, 300, mulberry32(1));
  for (const dt of [0, -1, NaN, 0.016, 5, 0.05]) {
    updateInfected(inf, dt, {});
    assert.ok(Number.isFinite(inf.x) && Number.isFinite(inf.y), `finite after dt=${dt}`);
    assert.ok(Number.isFinite(inf.vx) && Number.isFinite(inf.vy));
  }
  assert.doesNotThrow(() => updateInfected(null, 0.05, {}));
  assert.doesNotThrow(() => updateInfected({}, 0.05, null));
});
