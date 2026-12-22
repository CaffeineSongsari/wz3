// Config integrity tests — design data must match docs/ARCHITECTURE.md §4–5 and docs/GDD.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TITLE, WORLD, PLAYER, WEAPONS, SQUAD, ARCHETYPES, WAVES, UPGRADES, STRINGS,
} from '../../src/game/config.js';

test('TITLE carries the locked identity and Korean lore', () => {
  assert.equal(TITLE.code, 'WZ-3');
  assert.equal(TITLE.ko, '잔열');
  assert.equal(TITLE.en, 'RESIDUAL HEAT');
  assert.ok(TITLE.tagline && TITLE.tagline.length >= 4);
  assert.ok(Array.isArray(TITLE.intro) && TITLE.intro.length === 3);
  for (const line of TITLE.intro) assert.ok(typeof line === 'string' && line.trim().length > 0);
});

test('WORLD matches the coordinate contract (Round 2 spawn band)', () => {
  assert.deepEqual(
    { w: WORLD.w, h: WORLD.h, wallY: WORLD.wallY, wallX0: WORLD.wallX0, wallX1: WORLD.wallX1, wallH: WORLD.wallH, segmentCount: WORLD.segmentCount },
    { w: 1920, h: 1160, wallY: 540, wallX0: 170, wallX1: 1750, wallH: 36, segmentCount: 5 },
  );
  assert.equal(WORLD.playerMinX, 210);
  assert.equal(WORLD.playerMaxX, 1710);
  assert.equal(WORLD.playerMinY, 600);
  assert.equal(WORLD.playerMaxY, 1090);
  assert.equal(WORLD.spawnY, 270, 'Round 2: spawn band moved to y=270 so infected enter the opening camera view');
  assert.equal(WORLD.spawnJitter, 90);
  // Player yard is south of the wall; spawn line is north of the wall and inside the play camera.
  assert.ok(WORLD.playerMinY > WORLD.wallY + WORLD.wallH / 2);
  assert.ok(WORLD.spawnY + WORLD.spawnJitter < WORLD.wallY - 110, 'spawn band (270..360) stays north of wallY-110');
  // 5 segments span the full wall width.
  assert.equal((WORLD.wallX1 - WORLD.wallX0) / WORLD.segmentCount, 316);
});

test('PLAYER tuning matches contract (Round 2 trims applied, no silent nerfs/buffs)', () => {
  const expected = {
    maxHp: 100, speed: 215, sprintMult: 1.45, radius: 15, invulnTime: 0.25,
    shoveCooldown: 1.15, shoveRange: 82, shoveArc: 1.35, shoveDamage: 18, shoveKnock: 360,
    repairRate: 32, repairRange: 95, reviveTime: 2.2, reviveHp: 0.45,
    lureCooldownMax: 14, lureCooldownStart: 0, lureCharges: 1, lureRange: 430, lureDuration: 6, lureRadius: 340,
    strikeCooldownMax: 40, strikeCooldownStart: 0, strikeRadius: 150, strikeDelay: 1.25, strikeDamage: 190,
    startWeapon: 0,
  };
  for (const [k, v] of Object.entries(expected)) assert.equal(PLAYER[k], v, `PLAYER.${k}`);
});

test('WEAPONS: carbine and shotgun match the contract numbers', () => {
  assert.deepEqual(Object.keys(WEAPONS).sort(), ['carbine', 'shotgun']);
  const c = WEAPONS.carbine;
  assert.equal(c.id, 'carbine');
  assert.equal(c.slot, 1);
  assert.equal(c.mag, 30);
  assert.equal(c.damage, 24);
  assert.equal(c.fireRate, 7.5, 'Round 2: carbine fire rate trimmed to 7.5/s');
  assert.equal(c.reload, 1.45);
  assert.equal(c.spread, 0.035);
  assert.equal(c.pellets, 1);
  assert.equal(c.knockback, 90);
  assert.equal(c.range, 950);
  assert.equal(c.falloffStart, 650);
  assert.equal(c.falloffMin, 0.65);
  assert.equal(c.heavy, false);
  const s = WEAPONS.shotgun;
  assert.equal(s.id, 'shotgun');
  assert.equal(s.slot, 2);
  assert.equal(s.mag, 6);
  assert.equal(s.damage, 13);
  assert.equal(s.fireRate, 1.5);
  assert.equal(s.reload, 1.95);
  assert.equal(s.spread, 0.22);
  assert.equal(s.pellets, 7);
  assert.equal(s.knockback, 150);
  assert.equal(s.range, 430);
  assert.equal(s.falloffStart, 300);
  assert.equal(s.falloffMin, 0.4);
  assert.equal(s.heavy, true);
  for (const w of Object.values(WEAPONS)) {
    assert.ok(w.name && w.short && w.class && w.desc, 'copy fields present');
  }
});

test('SQUAD: exactly 3 survivors in HUD order with contract anchors/roles/weapons', () => {
  assert.equal(SQUAD.length, 3);
  assert.deepEqual(SQUAD.map((s) => s.id), ['han', 'doyun', 'mir']);
  assert.deepEqual(SQUAD.map((s) => s.callsign), ['K-01', 'K-02', 'K-03']);
  assert.deepEqual(SQUAD.map((s) => s.name), ['하나', '도윤', '미르']);
  assert.deepEqual(SQUAD.map((s) => s.weapon), ['carbine', 'shotgun', 'rifle']);
  assert.deepEqual(SQUAD.map((s) => s.maxHp), [100, 110, 90]);
  assert.deepEqual(SQUAD.map((s) => [s.x, s.y]), [[640, 632], [980, 640], [1320, 632]]);
  for (const s of SQUAD) {
    assert.ok(s.role && s.role.length > 0);
    assert.ok(s.y > WORLD.wallY, 'squad anchors south of the wall');
  }
});

const REQUIRED_ARCHETYPES = ['walker', 'runner', 'crawler', 'one_arm_crawler', 'worm', 'hopper', 'armless', 'one_arm', 'tripod', 'stalker', 'brute'];

test('ARCHETYPES: all 11 required archetypes exist with complete, sane specs', () => {
  const keys = Object.keys(ARCHETYPES);
  assert.equal(keys.length, 11, 'exactly the 11 archetypes');
  for (const k of REQUIRED_ARCHETYPES) assert.ok(ARCHETYPES[k], `missing archetype ${k}`);
  for (const [key, a] of Object.entries(ARCHETYPES)) {
    assert.equal(a.id, key, `${key}.id`);
    assert.ok(a.name && a.en, `${key} names`);
    assert.ok(a.desc && a.desc.length > 4, `${key} desc`);
    assert.ok([1, 2, 3].includes(a.tier), `${key}.tier`);
    assert.ok(a.weight > 0, `${key}.weight`);
    assert.ok(a.hp > 0, `${key}.hp`);
    assert.ok(a.damage > 0, `${key}.damage`);
    assert.ok(a.attackRate > 0, `${key}.attackRate`);
    assert.ok(a.attackRange > 0, `${key}.attackRange`);
    assert.ok(a.radius > 0, `${key}.radius`);
    assert.ok(a.scale > 0, `${key}.scale`);
    assert.ok(a.wallDamage >= 0 && a.wallAttackRate >= 0, `${key} wall fields`);
    assert.ok(['white', 'elite', 'brute'].includes(a.tint), `${key}.tint`);
    assert.ok(a.body && typeof a.body === 'object', `${key}.body`);
    for (const limb of ['leftArm', 'rightArm', 'leftLeg', 'rightLeg', 'torso', 'bulk', 'head', 'jaw', 'claw', 'spine']) {
      assert.ok(Number.isFinite(a.body[limb]) && a.body[limb] >= 0, `${key}.body.${limb}`);
    }
    for (const limb of ['torso', 'bulk', 'head', 'jaw']) assert.ok(a.body[limb] > 0, `${key}.body.${limb} must be > 0`);
    // Locomotion speed: number or burst {min,max}.
    if (typeof a.speed === 'number') assert.ok(a.speed > 0, `${key}.speed`);
    else {
      assert.ok(a.speed && a.speed.min > 0 && a.speed.max >= a.speed.min, `${key}.speed range`);
    }
  }
});

test('ARCHETYPES: every limb-loss mask is covered (arms/legs missing combos)', () => {
  const mask = (id) => {
    const b = ARCHETYPES[id].body;
    return { la: b.leftArm > 0, ra: b.rightArm > 0, ll: b.leftLeg > 0, rl: b.rightLeg > 0 };
  };
  // Missing both legs (two arms): crawler
  assert.deepEqual(mask('crawler'), { la: true, ra: true, ll: false, rl: false });
  // Missing one arm + both legs: one_arm_crawler
  assert.deepEqual(mask('one_arm_crawler'), { la: true, ra: false, ll: false, rl: false });
  // Missing one arm (two legs): one_arm
  assert.deepEqual(mask('one_arm'), { la: false, ra: true, ll: true, rl: true });
  // No limbs at all: worm
  assert.deepEqual(mask('worm'), { la: false, ra: false, ll: false, rl: false });
  // One arm + one leg: hopper
  assert.deepEqual(mask('hopper'), { la: true, ra: false, ll: true, rl: false });
  // Missing both arms (two legs): armless
  assert.deepEqual(mask('armless'), { la: false, ra: false, ll: true, rl: true });
  // Missing one leg (two arms): tripod
  assert.deepEqual(mask('tripod'), { la: true, ra: true, ll: true, rl: false });
  // Full bodies: walker, runner, stalker, brute
  for (const id of ['walker', 'runner', 'stalker', 'brute']) {
    assert.deepEqual(mask(id), { la: true, ra: true, ll: true, rl: true }, `${id} full body`);
  }
  // Across the roster every single-limb and multi-limb loss combination required by the brief exists.
  const signatures = new Set(Object.keys(ARCHETYPES).map((id) => {
    const m = mask(id);
    return `${+m.la}${+m.ra}${+m.ll}${+m.rl}`;
  }));
  for (const sig of ['0000', '1000', '0111', '1010', '0011', '1110', '1100', '1111']) {
    assert.ok(signatures.has(sig), `limb signature ${sig} (LA RA LL RL) missing from roster`);
  }
  // Hopper is the "one arm + one leg" mask; tripod is "two arms + one leg"; armless keeps both legs.
  assert.equal(ARCHETYPES.hopper.body.leftArm > 0 && ARCHETYPES.hopper.body.rightArm === 0, true);
  assert.equal(ARCHETYPES.tripod.body.leftLeg > 0 && ARCHETYPES.tripod.body.rightLeg === 0, true);
  assert.equal(ARCHETYPES.armless.body.leftLeg > 0 && ARCHETYPES.armless.body.rightLeg > 0, true);
});

test('ARCHETYPES: brute is a huge, slow wall-smasher; nobody else smashes (Round 2 values)', () => {
  const b = ARCHETYPES.brute;
  assert.equal(b.hp, 800, 'Round 2: brute hp 800');
  assert.equal(b.speed, 35, 'Round 2: brute speed 35');
  assert.equal(b.radius, 28);
  assert.equal(b.scale, 1.75);
  assert.equal(b.body.bulk, 1.75);
  assert.equal(b.wallDamage, 64);
  assert.equal(b.wallAttackRate, 1.4);
  assert.equal(b.climbTime, 0, 'brute never climbs');
  assert.equal(b.canClimb, false);
  assert.equal(b.staggerResist, 0.9);
  assert.equal(b.knockbackMult, 0.18);
  assert.equal(b.tint, 'brute');
  assert.equal(b.ai, 'brute');
  for (const [id, a] of Object.entries(ARCHETYPES)) {
    if (id === 'brute') continue;
    assert.equal(a.wallDamage, 0, `${id} must not smash the wall`);
    assert.ok(a.climbTime > 0, `${id} must have a climbTime`);
    const spd = typeof a.speed === 'number' ? a.speed : a.speed.min;
    assert.ok(spd >= 20 && spd <= 112, `${id} speed sane`);
  }
  // Round 2 pressure speeds (locked by boss decisions after QA Round 1).
  const speeds = { walker: 44, runner: 94, crawler: 34, one_arm_crawler: 30, one_arm: 41, worm: 26, armless: 38, tripod: 46, stalker: 86, brute: 35 };
  for (const [id, spd] of Object.entries(speeds)) assert.equal(ARCHETYPES[id].speed, spd, `${id} speed`);
  assert.equal(ARCHETYPES.stalker.damage, 17, 'stalker damage 17');
  // Broken bodies climb slower than intact agile ones.
  assert.ok(ARCHETYPES.worm.climbTime > ARCHETYPES.crawler.climbTime);
  assert.ok(ARCHETYPES.crawler.climbTime > ARCHETYPES.walker.climbTime);
  assert.ok(ARCHETYPES.stalker.climbTime < ARCHETYPES.runner.climbTime);
  // Stalker is the fast hunter.
  assert.equal(ARCHETYPES.stalker.ai, 'stalker');
  assert.equal(ARCHETYPES.stalker.prefer, 'player');
  assert.ok(ARCHETYPES.stalker.speed > ARCHETYPES.walker.speed);
  // Hopper burst speed range.
  assert.deepEqual(ARCHETYPES.hopper.speed, { min: 30, max: 112 });
});

const WAVE_TOTALS = [18, 28, 38, 50, 62, 86, 106];
const WAVE_COMPOSITION = {
  walker: [8, 8, 9, 11, 10, 13, 12],
  runner: [2, 5, 5, 8, 10, 12, 12],
  crawler: [5, 5, 5, 5, 6, 8, 10],
  one_arm: [2, 3, 3, 3, 3, 4, 4],
  one_arm_crawler: [1, 1, 1, 2, 2, 2, 3],
  worm: [0, 3, 3, 3, 5, 6, 8],
  hopper: [0, 0, 5, 7, 9, 12, 14],
  armless: [0, 3, 3, 4, 6, 12, 15],
  tripod: [0, 0, 3, 4, 6, 9, 17],
  stalker: [0, 0, 0, 2, 3, 6, 8],
  brute: [0, 0, 1, 1, 2, 2, 3],
};

function waveCounts(w) {
  const out = {};
  for (const g of w.spawns) out[g.type] = (out[g.type] || 0) + g.count;
  return out;
}

test('WAVES: 7 waves with the GDD totals, composition matrix and bonuses', () => {
  assert.equal(WAVES.length, 7);
  let grand = 0;
  WAVES.forEach((w, i) => {
    assert.equal(w.id, i + 1, `wave id ${i}`);
    assert.ok(w.name && w.code && w.brief && w.quote, `wave ${w.id} copy`);
    const total = w.spawns.reduce((a, g) => a + g.count, 0);
    assert.equal(total, WAVE_TOTALS[i], `wave ${w.id} total`);
    grand += total;
    const counts = waveCounts(w);
    for (const [type, arr] of Object.entries(WAVE_COMPOSITION)) {
      assert.equal(counts[type] || 0, arr[i], `wave ${w.id} ${type} count`);
    }
    for (const type of Object.keys(counts)) assert.ok(ARCHETYPES[type], `wave ${w.id} unknown type ${type}`);
  });
  assert.equal(grand, 388, 'Round 2: 388 infected in a full run');
  assert.deepEqual(WAVES.map((w) => w.clearBonus), [40, 60, 80, 100, 120, 150, 250]);
  assert.equal(WAVES.reduce((a, w) => a + w.clearBonus, 0), 800);
});

test('WAVES: schedules, lanes, elites, pacing rules and signature silhouettes', () => {
  const validLanes = new Set(['north', 'west', 'east', 'scatter', 'edge']);
  const allLanes = new Set();
  WAVES.forEach((w, i) => {
    assert.ok(w.introDelay >= 1.0 && w.introDelay <= 3.0, `wave ${w.id} introDelay sane`);
    if (i === 0) assert.ok(w.introDelay <= 1.5, 'wave 1 first contact within ~4–5 s (introDelay ≤ 1.5)');
    // Expand schedule.
    const starts = [];
    for (const g of w.spawns) {
      assert.ok(validLanes.has(g.lane), `wave ${w.id} lane ${g.lane}`);
      assert.ok(g.count >= 1 && Number.isInteger(g.count), `wave ${w.id} count`);
      assert.ok(g.t >= 0, `wave ${w.id} t >= 0`);
      if (g.count > 1) assert.ok(g.gap > 0 && g.gap <= 3, `wave ${w.id} gap`);
      for (let k = 0; k < g.count; k++) starts.push({ time: w.introDelay + g.t + k * g.gap, type: g.type, lane: g.lane, elite: !!g.elite });
    }
    starts.sort((a, b) => a.time - b.time);
    // Round 2 pockets: no 1.0s window contains more than 8 spawns, and waves 2–7 do form pockets (≥ 4).
    let maxPocket = 0;
    for (let a = 0; a < starts.length; a++) {
      let n = 0;
      for (let b = a; b < starts.length; b++) if (starts[b].time - starts[a].time < 1.0 - 1e-9) n++;
      maxPocket = Math.max(maxPocket, n);
      assert.ok(n <= 8, `wave ${w.id}: ${n} spawns within 1s at t=${starts[a].time} (max pocket 8)`);
    }
    if (i >= 1) assert.ok(maxPocket >= 4, `wave ${w.id} forms multi-body pockets (max ${maxPocket})`);
    // First group is small (2–3 bodies, never a big t=0 dump).
    const firstGroup = w.spawns.find((g) => g.t === 0);
    assert.ok(firstGroup, `wave ${w.id} has a t=0 group`);
    assert.ok(firstGroup.count >= 2 && firstGroup.count <= 3, `wave ${w.id} opening group size ${firstGroup.count}`);
    assert.ok(starts.filter((s) => s.time <= w.introDelay + 1e-9).length <= 2, `wave ${w.id} t=0 dump`);
    // Signature broken-body silhouettes appear in every wave.
    const counts = waveCounts(w);
    const broken = (counts.crawler || 0) + (counts.one_arm_crawler || 0) + (counts.armless || 0) + (counts.worm || 0);
    assert.ok(broken >= 6, `wave ${w.id} has signature broken bodies (${broken})`);
    assert.ok((counts.crawler || 0) >= 5, `wave ${w.id} has crawlers`);
    // Elites.
    const elites = starts.filter((s) => s.elite).length;
    const expectedElites = [0, 0, 0, 5, 7, 9, 9][i];
    assert.equal(elites, expectedElites, `wave ${w.id} elite count`);
    for (const g of w.spawns) {
      if (g.elite) assert.ok(i >= 3, `wave ${w.id} elites only from wave 4`);
      if (g.lane === 'edge') assert.ok(i >= 2, 'edge lane introduced by wave 3');
      if (g.type === 'brute') assert.ok(i >= 2, 'brutes only from wave 3');
      if (g.type === 'stalker') assert.ok(i >= 3, 'stalkers only from wave 4');
      if (g.type === 'hopper' || g.type === 'tripod') assert.ok(i >= 2, 'hoppers/tripods from wave 3');
      if (g.type === 'worm' || g.type === 'armless') assert.ok(i >= 1, 'worms/armless from wave 2');
    }
    for (const g of w.spawns) allLanes.add(g.lane);
    // Spawn window: no dead-air tails; wave 7 ends in the 45–65s window.
    const lastStart = Math.max(...w.spawns.map((g) => g.t + (g.count - 1) * g.gap));
    if (i === 6) {
      assert.ok(lastStart >= 45 && lastStart <= 65, `wave 7 last spawn offset ${lastStart}`);
      const lastType = starts[starts.length - 1].type;
      assert.ok(['stalker', 'runner', 'hopper'].includes(lastType), 'wave 7 ends on a fast closer, not a worm');
    } else {
      assert.ok(lastStart <= 46, `wave ${w.id} spawn window ${lastStart}`);
    }
    // Fast closers: the final 3 spawns of waves 3–7 are not slow crawlers/worms.
    if (i >= 2) {
      for (const s of starts.slice(-2)) assert.ok(!['worm', 'crawler', 'one_arm_crawler', 'brute'].includes(s.type), `wave ${w.id} tail is a fast closer (${s.type})`);
    }
  });
  assert.equal(allLanes.size, 5, 'all five lanes appear by wave 3');
  // Total brutes = 9 (0/0/1/1/2/2/3) per Round 2 GDD.
  assert.equal(WAVES.reduce((a, w) => a + (waveCounts(w).brute || 0), 0), 9);
  // Round 2 last-spawn offsets (seconds from wave start, incl. introDelay).
  const lastOffsets = WAVES.map((w) => Math.max(...w.spawns.map((g) => g.t + (g.count - 1) * g.gap)));
  assert.deepEqual(lastOffsets.map((n) => Math.round(n * 10) / 10), [13.2, 17.8, 26.0, 31.2, 36.5, 45.2, 54.0]);
  // Elites total 30 (5+7+9+9), brutes total 11.
  assert.equal(WAVES.reduce((a, w) => a + w.spawns.filter((g) => g.elite).reduce((x, g) => x + g.count, 0), 0), 30);
});

const FIXED_UPGRADES = {
  fortify: 2, carbine: 2, shotgun: 3, medical: 2, lure: 2, orbital: 2,
  plating: 2, repair: 2, shove: 2, supply: 2, medic_squad: 2, stalker_breaker: 2,
};

test('UPGRADES: exactly the 12 fixed ids with copy, icons and maxStacks', () => {
  assert.equal(UPGRADES.length, 12);
  const ids = UPGRADES.map((u) => u.id);
  assert.equal(new Set(ids).size, 12, 'no duplicate ids');
  assert.deepEqual(ids.slice().sort(), Object.keys(FIXED_UPGRADES).sort());
  for (const u of UPGRADES) {
    assert.equal(u.maxStacks, FIXED_UPGRADES[u.id], `${u.id}.maxStacks`);
    for (const f of ['name', 'tag', 'icon', 'desc', 'flavor']) {
      assert.ok(typeof u[f] === 'string' && u[f].trim().length > 0, `${u.id}.${f}`);
    }
    assert.equal([...u.icon].length, 1, `${u.id}.icon is a single glyph`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(u.icon), `${u.id}.icon is geometric, not emoji`);
    assert.ok(!u.desc.includes('{') && !u.name.includes('{'), `${u.id} copy has no unresolved placeholders`);
  }
  // Round 2 copy/effect alignment.
  const byId = Object.fromEntries(UPGRADES.map((u) => [u.id, u]));
  assert.ok(/유일/.test(byId.supply.desc) && /탄창/.test(byId.supply.desc), 'supply desc states it is the only magazine refill');
  assert.ok(byId.orbital.desc.includes('20%') && byId.orbital.desc.includes('15%'), 'orbital desc matches ×0.80 cd / ×1.15 radius');
  assert.ok(byId.plating.desc.includes('20'), 'plating desc matches +20');
  assert.ok(byId.carbine.desc.includes('16%') && byId.carbine.desc.includes('4발') && byId.carbine.desc.includes('8%'), 'carbine desc matches ×1.16 / +4 / ×0.92');
});

test('STRINGS: complete copy surface used by UI/Game, Korean primary, no external URLs', () => {
  const need = {
    common: ['mute', 'unmute', 'volume', 'close', 'back'],
    title: ['tagline', 'sub', 'lore', 'start', 'howto'],
    howto: ['title', 'subtitle', 'objective', 'objectiveDetail', 'steps', 'controls', 'close', 'start', 'tip'],
    hud: ['waveFormat', 'waveLabel', 'remaining', 'time', 'wall', 'wallFormat', 'vitals', 'ammo', 'weaponSlot', 'abilities', 'abilityHints', 'cooldown', 'squadStates', 'prompt', 'alerts', 'drone', 'combo', 'lowHp', 'lowAmmo'],
    upgrade: ['header', 'title', 'subtitle', 'prompt', 'hint', 'stackLabel', 'stackFormat', 'maxed', 'chosen'],
    pause: ['title', 'subtitle', 'resume', 'restart', 'controls', 'toTitle', 'volume', 'mute', 'unmute', 'hint'],
    result: ['victory', 'defeat', 'stats', 'wavesFormat', 'squadFormat', 'rankLabel', 'retry', 'toTitle'],
    ranks: ['S', 'A', 'B', 'C', 'F'],
    radio: ['speakers', 'waveClear', 'wallBreach', 'squadDown', 'squadRevived', 'squadDead', 'lowHp', 'flare', 'orbital', 'orbitalBoom'],
    tips: [],
  };
  for (const [section, keys] of Object.entries(need)) {
    assert.ok(STRINGS[section], `STRINGS.${section} missing`);
    for (const k of keys) assert.ok(STRINGS[section][k] !== undefined, `STRINGS.${section}.${k} missing`);
  }
  assert.equal(STRINGS.howto.steps.length, 5);
  assert.equal(STRINGS.howto.controls.length, 12);
  assert.ok(STRINGS.tips.length >= 6);
  assert.equal(STRINGS.title.lore.length, 3);
  assert.equal(STRINGS.ranks.S.name, '불굴');
  assert.equal(STRINGS.ranks.S.en, 'UNBROKEN');
  assert.equal(STRINGS.ranks.A.en, 'HARDENED');
  assert.equal(STRINGS.ranks.B.en, 'SURVIVOR');
  assert.equal(STRINGS.ranks.C.en, 'RESIDUAL');
  assert.equal(STRINGS.ranks.F.en, 'LOST');
  assert.ok(STRINGS.hud.drone.feed.includes('FLIR-3'), `QA-R1-07: HUD drone feed harmonized to FLIR-3 (${STRINGS.hud.drone.feed})`);
  assert.ok(!/FLIR-B/.test(JSON.stringify(STRINGS)), 'no stale FLIR-B designation in copy');
  for (const [k, v] of Object.entries(STRINGS.result.defeat.reasons)) {
    assert.ok(v.code && v.title && v.line, `defeat reason ${k} copy`);
  }
  // Korean primary copy is actually Korean (Hangul present in key UI strings).
  const hangul = /[\uAC00-\uD7A3]/;
  for (const s of [STRINGS.title.tagline, STRINGS.title.start, STRINGS.pause.title, STRINGS.result.retry, STRINGS.result.victory.title, STRINGS.result.defeat.title]) {
    assert.ok(hangul.test(s), `Korean copy expected: ${s}`);
  }
  // How-to controls mention every gameplay key from the brief.
  const controlsText = STRINGS.howto.controls.map((c) => `${c.keys} ${c.action}`).join(' | ');
  for (const key of ['WASD', 'Shift', 'Space', 'R', 'E', 'Q', 'F', 'Esc']) {
    assert.ok(controlsText.includes(key), `how-to controls mention ${key}`);
  }
  // No external URLs or absolute asset paths anywhere in design data (zero-network / Pages subpath).
  const json = JSON.stringify({ TITLE, PLAYER, WEAPONS, SQUAD, ARCHETYPES, WAVES, UPGRADES, STRINGS });
  assert.ok(!/https?:\/\//i.test(json), 'no external URLs in config');
  assert.ok(!/["'(]\/assets\//.test(json), 'no absolute /assets paths in config');
});
