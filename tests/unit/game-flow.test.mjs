// Game flow tests: menu, waves, upgrades, victory/defeat, pause, debug hooks, determinism, retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/game/game.js';
import { ARCHETYPES, WAVES, UPGRADES, WORLD, PLAYER } from '../../src/game/config.js';
import {
  DT, frame, step, stepUntil, newRun, recordEvents, findNonFinite, snapshot, botInput, runBot,
} from './_helpers.mjs';

test('menu diorama: ambient swarm of 26 north-side silhouettes, no combat, clean reset', () => {
  const game = new Game();
  assert.equal(game.phase, 'menu');
  assert.equal(game.infected.length, 26);
  assert.ok(game.infected.every((i) => i.demo === true && i.side === 'north'));
  assert.ok(game.infected.every((i) => i.y < WORLD.wallY), 'demo swarm stays north of the wall');
  assert.equal(new Set(game.infected.map((i) => i.type)).size >= 8, true, 'diorama shows varied archetypes');
  assert.equal(game.squad.length, 3);
  assert.equal(game.wall.length, 5);
  assert.ok(game.wall.every((s) => s.hp === s.maxHp && !s.breached));
  assert.equal(game.player.hp, game.player.maxHp);
  assert.equal(game.player.x, 960);
  assert.equal(game.player.y, 720);

  const ev = recordEvents(game, ['shot', 'kill', 'hit', 'wall_hit', 'wall_break', 'defeat', 'victory', 'squad_down']);
  for (let i = 0; i < 600; i++) game.update(DT, frame());
  assert.equal(game.phase, 'menu');
  assert.equal(game.infected.length, 26, 'demo swarm persists');
  assert.ok(game.infected.every((i) => i.side === 'north' && i.y < WORLD.wallY && !i.dead));
  assert.ok(game.wall.every((s) => s.hp === s.maxHp));
  assert.equal(game.kills, 0);
  assert.equal(game.score, 0);
  assert.equal(ev.log.length, 0, 'no combat events in menu');
  assert.equal(game.time, 0, 'run clock does not advance in menu');
  assert.ok(game.menuTime > 0, 'menu ambient clock advances');
  ev.stop();

  // Dirty a run, then resetToMenu() rebuilds the diorama cleanly.
  game.startRun();
  step(game, 4, frame());
  game.kills = 9; game.score = 123; game.upgradePicks = ['repair'];
  game.resetToMenu();
  assert.equal(game.phase, 'menu');
  assert.equal(game.infected.length, 26);
  assert.equal(game.kills, 0);
  assert.equal(game.score, 0);
  assert.deepEqual(game.upgradePicks, []);
  assert.equal(game.wave, null);
  assert.equal(game.player.hp, game.player.maxHp);
  assert.ok(game.wall.every((s) => s.hp === s.maxHp && !s.breached));
  assert.equal(findNonFinite(game).length, 0);
});

test('startRun: fresh run state, run_start + wave_start events, retry resets everything', () => {
  const game = new Game();
  const ev = recordEvents(game, ['run_start', 'wave_start']);
  game.startRun();
  assert.equal(game.phase, 'playing');
  assert.equal(game.waveIndex, 0);
  assert.equal(game.wave.id, 1);
  assert.equal(game.enemiesRemaining, 18);
  assert.equal(game.infected.length, 0);
  assert.equal(game.time, 0);
  assert.equal(game.kills, 0);
  assert.equal(game.score, 0);
  assert.deepEqual(ev.log.map((e) => e.type), ['run_start', 'wave_start']);
  assert.equal(ev.log[1].payload.wave, 1);
  assert.equal(ev.log[1].payload.index, 0);
  assert.equal(game.player.weapons.length, 2);
  assert.deepEqual(game.player.weapons.map((w) => w.id), ['carbine', 'shotgun']);
  assert.equal(game.player.weapons[0].ammo, 30);
  assert.equal(game.player.weapons[1].ammo, 6);
  assert.equal(game.player.weaponIndex, 0);

  // Mutate, then retry via startRun().
  game.player.hp = 12;
  game.player.weapons[0].ammo = 0;
  game.kills = 5;
  game.score = 77;
  game.upgradePicks = ['plating', 'carbine'];
  game.wall[0].hp = 10;
  game.corpses.push({ t: 0, ttl: 18 });
  game.flare = { x: 1, y: 1, radius: 10, timeLeft: 1, maxTime: 2 };
  game.strike = { x: 1, y: 1, radius: 10, timer: 1, delay: 1, active: true };
  game.squad[1].hp = 1;
  game.startRun();
  assert.equal(game.phase, 'playing');
  assert.equal(game.waveIndex, 0);
  assert.equal(game.time, 0);
  assert.equal(game.kills, 0);
  assert.equal(game.score, 0);
  assert.deepEqual(game.upgradePicks, []);
  assert.equal(game.player.hp, game.player.maxHp);
  assert.equal(game.player.weapons[0].ammo, 30);
  assert.ok(game.wall.every((s) => s.hp === s.maxHp && !s.breached));
  assert.equal(game.corpses.length, 0);
  assert.equal(game.flare, null);
  assert.equal(game.strike, null);
  assert.equal(game.squad[1].hp, game.squad[1].maxHp);
  assert.equal(game.infected.length, 0);
  ev.stop();
});

test('pause/resume: only playing<->paused, simulation frozen while paused, dt clamped', () => {
  const game = new Game();
  const ev = recordEvents(game, ['pause', 'resume']);
  assert.equal(game.pause(), false, 'cannot pause in menu');
  game.startRun();
  step(game, 3.2, frame());
  const t = game.time;
  const infPos = game.infected.map((i) => [i.x, i.y]);
  assert.equal(game.pause(), true);
  assert.equal(game.phase, 'paused');
  assert.equal(game.pause(), false, 'pause is not re-entrant');
  for (let i = 0; i < 100; i++) game.update(DT, frame({ firing: true, moveX: 1, shove: true }));
  assert.equal(game.time, t, 'run clock frozen while paused');
  assert.deepEqual(game.infected.map((i) => [i.x, i.y]), infPos, 'infected frozen while paused');
  assert.equal(game.player.weapons[0].ammo, 30, 'no firing while paused');
  assert.equal(game.resume(), true);
  assert.equal(game.phase, 'playing');
  assert.equal(game.resume(), false);
  assert.deepEqual(ev.log.map((e) => e.type), ['pause', 'resume']);
  game.update(DT, frame());
  assert.ok(game.time > t);
  // dt clamp: a huge/negative/NaN dt can never fast-forward or rewind the sim.
  const before = game.time;
  game.update(10, frame());
  assert.ok(game.time - before <= 0.05 + 1e-9, 'dt clamped to 0.05');
  game.update(-5, frame());
  game.update(NaN, frame());
  assert.equal(game.time, before + 0.05);
  // pause() rejected in upgrade/victory/defeat.
  game.phase = 'upgrade';
  assert.equal(game.pause(), false);
  game.phase = 'victory';
  assert.equal(game.pause(), false);
  game.phase = 'defeat';
  assert.equal(game.pause(), false);
  ev.stop();
});

test('wave 1 schedule: intro delay, exact spawn order/timing, lane bounds, elite flags', () => {
  const game = newRun();
  const wave = WAVES[0];
  const expected = [];
  wave.spawns.forEach((g, gi) => {
    for (let k = 0; k < g.count; k++) expected.push({ time: wave.introDelay + g.t + k * g.gap, type: g.type, lane: g.lane, elite: !!g.elite, gi, k });
  });
  expected.sort((a, b) => a.time - b.time || a.gi - b.gi || a.k - b.k);
  const seenIds = new Set();
  const spawned = [];
  const lanes = { west: [60, 420], east: [1500, 1860], north: [60, 1860], scatter: [60, 1860], edge: [60, 1860] };
  for (let i = 0; i < 400 && spawned.length < expected.length; i++) {
    game.update(DT, frame());
    for (const inf of game.infected) {
      if (seenIds.has(inf.id)) continue;
      seenIds.add(inf.id);
      spawned.push({ inf, at: game.waveElapsed, x: inf.x, y: inf.y, side: inf.side, isElite: !!inf.isElite, type: inf.type });
    }
  }
  assert.equal(spawned.length, 18, 'all 18 wave-1 infected spawned');
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    const s = spawned[i];
    assert.equal(s.type, e.type, `spawn #${i} type`);
    assert.ok(s.at >= e.time - 1e-6 && s.at < e.time + DT + 1e-6, `spawn #${i} (${e.type}) at ${s.at.toFixed(2)} vs expected ${e.time.toFixed(2)}`);
    const [lo, hi] = lanes[e.lane];
    // Allow a few px for the single movement frame that runs after spawning within the same update.
    assert.ok(s.x >= lo - 6 && s.x <= hi + 6, `${e.type} ${e.lane} spawn x=${s.x.toFixed(0)} in [${lo},${hi}]`);
    // Round 2 spawn band: y = WORLD.spawnY (270) + rng * spawnJitter (90) → 270..360 (+ one movement frame).
    assert.ok(s.y >= WORLD.spawnY - 12 && s.y <= WORLD.spawnY + WORLD.spawnJitter + 12, `${e.type} spawn y=${s.y.toFixed(1)} inside Round 2 band 270..360`);
    assert.ok(s.y < WORLD.wallY - 110 + 12, 'spawned at least ~110px north of the wall');
    assert.equal(s.side, 'north');
    assert.equal(s.isElite, e.elite);
  }
  assert.ok(expected[0].time <= 1.5, 'first wave contact begins quickly (introDelay 1.2s)');
  assert.equal(spawned[0].at >= wave.introDelay - 1e-6, true, 'first spawn waits for introDelay');
  assert.equal(game.pendingSpawns(), 0, 'all spawns emitted');
  assert.equal(game.enemiesRemaining, game.aliveCount, 'enemiesRemaining = pending + alive after final spawn');
});

test('wave clear (idle squad): wave 1 ends in upgrade phase with 3 distinct offers and clear bonus', () => {
  const game = newRun();
  const ev = recordEvents(game, ['wave_clear', 'upgrade_offer', 'subtitle']);
  const t = stepUntil(game, (g) => g.phase === 'upgrade', 90, frame());
  assert.ok(t > 0, 'wave 1 clears with the squad alone (player idle)');
  assert.ok(t < 75, `wave 1 clear time sane (${t.toFixed(1)}s)`);
  assert.equal(game.phase, 'upgrade');
  assert.equal(game.wavesCleared, 1);
  assert.equal(game.kills, 18);
  assert.equal(game.enemiesRemaining, 0);
  assert.equal(game.aliveCount, 0);
  assert.equal(game.infected.length, 0);
  const clear = ev.log.find((e) => e.type === 'wave_clear');
  assert.deepEqual({ wave: clear.payload.wave, index: clear.payload.index, bonus: clear.payload.bonus }, { wave: 1, index: 0, bonus: 40 });
  const offer = ev.log.find((e) => e.type === 'upgrade_offer');
  assert.ok(offer, 'upgrade_offer emitted');
  assert.equal(game.upgradeChoices.length, 3);
  assert.equal(new Set(game.upgradeChoices.map((u) => u.id)).size, 3, 'offers are distinct');
  for (const u of game.upgradeChoices) assert.ok(UPGRADES.some((x) => x.id === u.id), `offer ${u.id} is a real upgrade`);
  // Score = kill scores + 40 clear bonus; kills at least 18*10.
  assert.ok(game.score >= 180 + 40, `score includes clear bonus (${game.score})`);
  // Frozen while in upgrade phase.
  const timeAtOffer = game.time;
  for (let i = 0; i < 40; i++) game.update(DT, frame({ firing: true }));
  assert.equal(game.time, timeAtOffer, 'clock frozen on upgrade screen');
  assert.equal(game.phase, 'upgrade');
  ev.stop();
});

test('Round 2 squad nerf: a completely idle player is defeated in wave 2 (squad no longer carries)', () => {
  const game = newRun();
  // Wave 1 still clearable with the squad alone (onboarding), then pick an upgrade and stay idle.
  const t1 = stepUntil(game, (g) => g.phase === 'upgrade', 90, frame());
  assert.ok(t1 > 0, 'idle reaches the first upgrade screen');
  game.chooseUpgrade(game.upgradeChoices[0].id);
  const t2 = stepUntil(game, (g) => g.phase === 'defeat', 140, frame());
  assert.ok(t2 > 0, 'idle player is defeated soon after wave 1');
  assert.equal(game.phase, 'defeat');
  assert.ok(game.waveIndex <= 2, `defeat happens by wave 2–3 (waveIndex=${game.waveIndex})`);
  assert.ok(game.waveIndex === 1, `defeat in wave 2 for the default seed (waveIndex=${game.waveIndex})`);
  assert.ok(['player_down', 'squad_lost'].includes(game.result.reason));
  assert.ok(game.time < 140, `idle run ends early (${game.time.toFixed(1)}s total)`);
  assert.ok(game.kills <= 45, `squad-only kills stay low (${game.kills} of 46 scheduled by wave 2)`);
  assert.ok(game.result.stats.rank === 'F');
});

test('Round 2 smasher spawn focus: north-lane brutes emerge just north of the wall (x≈960–1000, y≈470–478); flank brutes near inner lane edge', () => {
  const game = newRun();
  game.debugStartWave(2); // wave 3: first brute, lane west (per config)
  // Inspect the real scheduler: run wave 3 with the bot so the brute spawns, and record its spawn coordinates.
  const seen = new Map();
  for (let i = 0; i < 900 && game.waveIndex === 2 && game.phase === 'playing'; i++) {
    game.update(DT, botInput(game));
    for (const inf of game.infected) {
      if (inf.type === 'brute' && !seen.has(inf.id)) seen.set(inf.id, { x: inf.x, y: inf.y, side: inf.side, state: inf.state });
    }
  }
  assert.ok(seen.size >= 1, 'wave 3 spawned its brute');
  for (const b of seen.values()) {
    assert.equal(b.side, 'north');
    assert.ok(b.y >= 255 && b.y <= 500, `wave 3 brute emerges north of the wall (y=${b.y.toFixed(1)})`);
    assert.ok(b.x >= 300 && b.x <= 1620, `brute spawn x within lane corridor (x=${b.x.toFixed(1)})`);
  }
  // Direct probe of spawn lanes: north-lane smashers → center corridor + y 470–478; west/east → inner edges.
  const g2 = newRun();
  g2.debugStartWave(3);
  g2._spawnQueue = []; g2._spawnIndex = 0;
  const north = [];
  for (let i = 0; i < 12; i++) north.push(g2._spawnInfected('brute', { lane: 'north' }));
  for (const b of north) {
    assert.ok(b.x >= 959 && b.x <= 1001, `north-lane brute x=${b.x.toFixed(1)} in 960..1000`);
    assert.ok(b.y >= 469 && b.y <= 479, `north-lane brute y=${b.y.toFixed(1)} in 470..478 (spawn-ahead)`);
    assert.equal(b.side, 'north');
  }
  const west = g2._spawnInfected('brute', { lane: 'west' });
  const east = g2._spawnInfected('brute', { lane: 'east' });
  assert.ok(west.x >= 330 && west.x <= 420, `west-lane brute x=${west.x.toFixed(1)} in inner west corridor`);
  assert.ok(east.x >= 1500 && east.x <= 1590, `east-lane brute x=${east.x.toFixed(1)} in inner east corridor`);
  assert.ok(west.y >= 270 && west.y <= 360 && east.y >= 270 && east.y <= 360, 'flank brutes use the standard north spawn band (270..360) with an inner-lane x bias');
  // Non-smashers in the north lane keep the standard spawn band.
  const walkers = [];
  for (let i = 0; i < 8; i++) walkers.push(g2._spawnInfected('walker', { lane: 'north' }));
  for (const w of walkers) assert.ok(w.y >= 270 && w.y <= 360, `walker y=${w.y.toFixed(1)} in 270..360 band`);
});

test('upgrade choice: rejects invalid, applies, only supply refills, lulls 1.6s, starts next wave', () => {
  const game = newRun();
  stepUntil(game, (g) => g.phase === 'upgrade', 90, frame());
  const ev = recordEvents(game, ['upgrade_chosen', 'wave_start']);
  const offered = game.upgradeChoices.map((u) => u.id);
  assert.equal(game.chooseUpgrade('not_an_upgrade'), false);
  assert.equal(game.phase, 'upgrade');
  // Round 2 ammo rule: non-supply picks leave current magazines untouched.
  game.player.weapons[0].ammo = 5;
  game.player.weapons[1].ammo = 2;
  assert.equal(game.chooseUpgrade(offered[0]), true);
  assert.equal(game.phase, 'playing');
  assert.deepEqual(game.upgradePicks, [offered[0]]);
  assert.deepEqual(game.upgradeChoices, []);
  if (offered[0] !== 'supply') {
    assert.equal(game.player.weapons[0].ammo, 5, 'non-supply upgrade does not refill carbine');
    assert.equal(game.player.weapons[1].ammo, 2, 'non-supply upgrade does not refill shotgun');
  }
  assert.equal(game.wave, null, 'old wave cleared during lull');
  assert.equal(game.chooseUpgrade(offered[1]), false, 'cannot pick twice');
  assert.equal(ev.log.filter((e) => e.type === 'upgrade_chosen').length, 1);
  // Lull: no wave_start before ~1.6s, wave 2 begins right after.
  for (let i = 0; i < 31; i++) game.update(DT, frame());
  assert.equal(game.waveIndex, 0, 'still in lull before 1.6s');
  assert.equal(ev.log.filter((e) => e.type === 'wave_start').length, 0);
  for (let i = 0; i < 3; i++) game.update(DT, frame());
  assert.equal(game.waveIndex, 1, 'wave 2 starts after lull');
  assert.equal(game.wave.id, 2);
  assert.equal(game.enemiesRemaining, 28, 'Round 2 wave 2 total = 28');
  assert.equal(ev.log.filter((e) => e.type === 'wave_start').length, 1);
  // Next wave's first spawn respects its own introDelay (1.4s from wave_start).
  step(game, 1.25, frame());
  assert.ok(game.waveElapsed >= 1.2 && game.waveElapsed < 1.4, `wave 2 intro in progress (${game.waveElapsed.toFixed(2)}s)`);
  assert.equal(game.infected.length, 0, 'wave 2 waits for introDelay');
  stepUntil(game, (g) => g.infected.length > 0, 1.0, frame());
  assert.ok(game.waveElapsed >= 1.4 && game.waveElapsed < 1.55, `first wave-2 spawn right after introDelay (${game.waveElapsed.toFixed(2)}s)`);
  ev.stop();
});

test('upgrade validation: chooseUpgrade rejects unoffered ids, maxed upgrades, wrong phase; only supply refills mags', () => {
  const game = newRun();
  const byId = (id) => UPGRADES.find((u) => u.id === id);
  // Wrong phase.
  game.phase = 'playing';
  game.upgradeChoices = [byId('supply')];
  assert.equal(game.chooseUpgrade('supply'), false, 'rejected outside upgrade phase');
  // Unoffered id.
  game.phase = 'upgrade';
  game.upgradeChoices = [byId('supply'), byId('carbine'), byId('plating')];
  assert.equal(game.chooseUpgrade('fortify'), false, 'rejected when not offered');
  assert.equal(game.upgradePicks.length, 0);
  // Supply refills both mags and reduces reload.
  game.player.weapons[0].ammo = 4; game.player.weapons[1].ammo = 1;
  const reload0 = game.player.weapons[0].reload;
  assert.equal(game.chooseUpgrade('supply'), true);
  assert.equal(game.player.weapons[0].ammo, 30, 'supply refills carbine');
  assert.equal(game.player.weapons[1].ammo, 6, 'supply refills shotgun');
  assert.ok(Math.abs(game.player.weapons[0].reload - reload0 * 0.82) < 1e-9);
  // Maxed upgrade is rejected even if forced into upgradeChoices (no state change).
  game.phase = 'upgrade';
  game.upgradePicks = ['fortify', 'fortify'];
  game.upgradeChoices = [byId('fortify'), byId('carbine'), byId('plating')];
  const hp0 = game.player.maxHp;
  assert.equal(game.chooseUpgrade('fortify'), false, 'maxed upgrade rejected');
  assert.equal(game.phase, 'upgrade', 'phase unchanged after rejection');
  assert.equal(game.player.maxHp, hp0, 'no effect applied after rejection');
  assert.deepEqual(game.upgradePicks, ['fortify', 'fortify'], 'pick count unchanged');
  // Carbine maxStacks is 2 (Round 2): third pick rejected.
  game.upgradePicks = ['carbine', 'carbine'];
  game.upgradeChoices = [byId('carbine'), byId('plating'), byId('supply')];
  assert.equal(game.chooseUpgrade('carbine'), false, 'carbine capped at 2 stacks');
  // Non-supply pick (plating) leaves ammo untouched.
  game.upgradePicks = [];
  game.upgradeChoices = [byId('plating')];
  game.player.weapons[0].ammo = 7; game.player.weapons[1].ammo = 3;
  assert.equal(game.chooseUpgrade('plating'), true);
  assert.equal(game.player.weapons[0].ammo, 7, 'plating does not refill');
  assert.equal(game.player.weapons[1].ammo, 3, 'plating does not refill');
});

test('upgrade offers exclude maxed stacks while 3+ upgrades remain eligible', () => {
  const game = newRun();
  game.phase = 'upgrade';
  // Max 5 upgrades (fortify, carbine, plating, medical at 2 stacks; shotgun at 3).
  game.upgradePicks = ['fortify', 'fortify', 'carbine', 'carbine', 'plating', 'plating', 'medical', 'medical', 'shotgun', 'shotgun', 'shotgun'];
  const maxedIds = new Set(['fortify', 'carbine', 'plating', 'medical', 'shotgun']);
  for (let i = 0; i < 40; i++) {
    game._offerUpgrades();
    assert.equal(game.upgradeChoices.length, 3);
    assert.equal(new Set(game.upgradeChoices.map((u) => u.id)).size, 3);
    for (const u of game.upgradeChoices) assert.ok(!maxedIds.has(u.id), `maxed upgrade ${u.id} must not be offered`);
  }
  // 7 eligible left; over many rolls all 7 appear and none of the maxed ones do.
  const seen = new Set();
  for (let i = 0; i < 200; i++) { game._offerUpgrades(); for (const u of game.upgradeChoices) seen.add(u.id); }
  assert.equal(seen.size, 7, 'all 7 non-maxed upgrades can be offered');
  for (const id of maxedIds) assert.ok(!seen.has(id));
});

test('defeat player_down: lethal damage ends the run, emits defeat, rank F, freezes, retry revives', () => {
  const game = newRun();
  step(game, 1.3, frame()); // wave 1 introDelay is 1.2s in Round 2
  const ev = recordEvents(game, ['defeat', 'player_hurt']);
  // Invulnerability window (Round 2: 0.25s): first hit lands, an immediate second hit is ignored.
  game.damageSurvivor(game.player, 10, null);
  assert.equal(game.player.hp, 90);
  game.damageSurvivor(game.player, 10, null);
  assert.equal(game.player.hp, 90, 'invulnerability window respected');
  step(game, 0.15, frame());
  game.damageSurvivor(game.player, 10, null);
  assert.equal(game.player.hp, 90, 'still invulnerable at 0.15s (< 0.25s)');
  step(game, 0.15, frame());
  game.damageSurvivor(game.player, 10, null);
  assert.equal(game.player.hp, 80, 'hittable again after invulnTime 0.25s');
  step(game, 0.3, frame());
  game.damageSurvivor(game.player, 999, null);
  assert.equal(game.phase, 'defeat');
  assert.equal(game.player.hp, 0);
  assert.equal(game.player.alive, false);
  assert.equal(game.result.outcome, 'defeat');
  assert.equal(game.result.reason, 'player_down');
  assert.equal(game.result.stats.rank, 'F');
  assert.ok(game.result.title && game.result.code && game.result.flavor, 'defeat copy populated');
  const def = ev.log.find((e) => e.type === 'defeat');
  assert.ok(def, 'defeat event emitted');
  assert.equal(def.payload.reason, 'player_down');
  assert.equal(def.payload.stats.rank, 'F');
  assert.equal(ev.log.filter((e) => e.type === 'defeat').length, 1);
  // Frozen after defeat.
  const t = game.time;
  const s = game.score;
  for (let i = 0; i < 40; i++) game.update(DT, frame({ firing: true, moveX: 1 }));
  assert.equal(game.time, t);
  assert.equal(game.score, s);
  assert.equal(game.phase, 'defeat');
  assert.equal(game.resume(), false);
  // Retry.
  game.startRun();
  assert.equal(game.phase, 'playing');
  assert.equal(game.player.alive, true);
  assert.equal(game.player.hp, game.player.maxHp);
  assert.equal(game.result, null);
  ev.stop();
});

test('defeat squad_lost: downed squadmates die after 22s; all dead ends the run even if player lives', () => {
  const game = newRun();
  // Isolate the player from damage so squad_lost (not player_down) is the only possible defeat.
  game.player.maxHp = 1e6;
  game.player.hp = 1e6;
  // Move player far from the squad anchors (wave 1 spawns chase nearest = player).
  game.player.x = 210; game.player.y = 1090;
  const ev = recordEvents(game, ['squad_down', 'squad_dead', 'defeat']);
  for (const s of game.squad) {
    game.damageSurvivor(s, 999, null);
    assert.equal(s.state, 'downed');
    assert.equal(s.hp, 0);
    assert.equal(s.downedTimer, s.downedMax);
    assert.equal(s.downedMax, 22);
  }
  assert.equal(game.phase, 'playing', 'all downed (not dead) is not defeat');
  assert.equal(ev.log.filter((e) => e.type === 'squad_down').length, 3);
  let t = stepUntil(game, (g) => g.phase === 'defeat', 23.5, frame());
  assert.ok(t > 0, 'defeat triggers');
  assert.equal(game.phase, 'defeat');
  assert.equal(game.result.reason, 'squad_lost');
  assert.equal(game.result.stats.rank, 'F');
  assert.equal(game.result.stats.squadAlive, 0);
  assert.ok(game.squad.every((s) => s.state === 'dead' && s.hp === 0));
  assert.equal(ev.log.filter((e) => e.type === 'squad_dead').length, 3);
  assert.equal(ev.log.filter((e) => e.type === 'defeat').length, 1);
  assert.equal(ev.log.find((e) => e.type === 'defeat').payload.reason, 'squad_lost');
  // 22s timer: first death should not happen before 22s (minus nothing; no stalkers in wave 1).
  const firstDead = ev.log.find((e) => e.type === 'squad_dead');
  assert.ok(firstDead.at >= 21.9, `downed timer ~22s (died at ${firstDead.at.toFixed(2)}s)`);
  ev.stop();
});

test('debugStartWave(6) + debugClearWave: final wave clears straight to victory (no upgrade offer)', () => {
  const game = new Game();
  const ev = recordEvents(game, ['run_start', 'wave_start', 'wave_clear', 'upgrade_offer', 'victory']);
  game.debugStartWave(6);
  assert.equal(game.phase, 'playing');
  assert.equal(game.waveIndex, 6);
  assert.equal(game.wave.id, 7);
  assert.equal(game.enemiesRemaining, 106, 'Round 2 wave 7 total = 106');
  assert.equal(ev.log.filter((e) => e.type === 'run_start').length, 1, 'fresh run started from menu');
  game.debugClearWave();
  assert.equal(game.infected.length, 0);
  assert.equal(game.enemiesRemaining, 0);
  game.update(DT, frame());
  assert.equal(game.phase, 'victory');
  assert.equal(game.result.outcome, 'victory');
  assert.equal(game.result.stats.wavesCleared, 7);
  assert.equal(game.wavesCleared, 7);
  assert.equal(ev.log.filter((e) => e.type === 'upgrade_offer').length, 0, 'no upgrade after wave 7');
  assert.equal(ev.log.filter((e) => e.type === 'wave_clear').length, 1);
  assert.equal(ev.log.filter((e) => e.type === 'victory').length, 1);
  assert.ok(['S', 'A', 'B', 'C'].includes(game.result.stats.rank));
  assert.equal(game.phase, 'victory');
  // Extra updates never duplicate victory or mutate stats.
  const score = game.score;
  for (let i = 0; i < 20; i++) game.update(DT, frame());
  assert.equal(game.phase, 'victory');
  assert.equal(game.score, score);
  assert.equal(ev.log.filter((e) => e.type === 'victory').length, 1);
  ev.stop();
});

test('debugStartWave: jumping from a paused run resumes; jumping mid-wave replaces infected; debugSpawn contract', () => {
  const game = newRun();
  step(game, 4, frame());
  game.pause();
  game.debugStartWave(2);
  assert.equal(game.phase, 'playing');
  assert.equal(game.waveIndex, 2);
  assert.equal(game.wave.id, 3);
  assert.equal(game.enemiesRemaining, 38, 'Round 2 wave 3 total = 38');
  assert.equal(game.infected.length, 0, 'old wave infected cleared');
  // debugSpawn
  const none = game.debugSpawn('walker', 0);
  assert.deepEqual(none, []);
  const arr = game.debugSpawn('walker', 3);
  assert.equal(arr.length, 3);
  assert.ok(arr.every((i) => i.type === 'walker' && i.side === 'north' && i.y < WORLD.wallY && !i.dead && !i.demo));
  assert.ok(arr.every((i) => i.y >= WORLD.spawnY - 8 && i.y <= WORLD.spawnY + WORLD.spawnJitter + 8), `debugSpawn uses Round 2 north band (${arr.map((i) => i.y.toFixed(0))})`);
  assert.equal(game.aliveCount, 3);
  const south = game.debugSpawn('stalker', 1, 500, 800);
  assert.equal(south.length, 1);
  assert.equal(south[0].side, 'south', 'explicit south coordinates tag side');
  // debugClearWave in menu is a no-op.
  const menu = new Game();
  assert.doesNotThrow(() => menu.debugClearWave());
  assert.equal(menu.phase, 'menu');
  // debugStartWave from victory starts a new run.
  const g2 = newRun();
  g2.debugStartWave(6);
  g2.debugClearWave();
  g2.update(DT, frame());
  assert.equal(g2.phase, 'victory');
  g2.debugStartWave(0);
  assert.equal(g2.phase, 'playing');
  assert.equal(g2.waveIndex, 0);
  assert.equal(g2.time, 0, 'fresh run state after debugStartWave from victory');
});

test('full 7-wave bot run: victory, 388 kills, 6 upgrades, valid stats/rank/score, wall pressure happens', () => {
  const run = runBot(undefined, { maxSeconds: 700 });
  assert.equal(run.phase, 'victory', `bot should win (ended ${run.phase} at ${run.time.toFixed(1)}s)`);
  const stats = run.result.stats;
  assert.equal(stats.wavesCleared, 7);
  assert.equal(stats.kills, 388, 'all scheduled infected killed');
  assert.equal(run.kills, 388);
  assert.equal(run.upgradePicks.length, 6, 'one upgrade per cleared wave 1-6');
  assert.equal(run.waveStats.length, 7, '7 wave rows recorded');
  assert.equal(run.waveStats.filter((w) => w.end === undefined).length, 6, '6 upgrade stops before final wave');
  assert.equal(run.waveStats[6].end, 'victory');
  for (const id of run.upgradePicks) assert.ok(UPGRADES.some((u) => u.id === id));
  assert.ok(stats.time >= 300 && stats.time <= 520, `run length in the Round 2 window (~5–8.7 min; ${stats.time}s)`);
  assert.ok(stats.score >= 6500, `score includes 388 kills + bonuses + victory bonus (${stats.score})`);
  assert.ok(stats.wallIntegrity > 0 && stats.wallIntegrity <= 1);
  assert.ok(stats.squadAlive >= 0 && stats.squadAlive <= 3);
  assert.ok(['S', 'A', 'B', 'C'].includes(stats.rank));
  assert.ok(stats.weapon && stats.weapon.length > 0, 'primary weapon recorded');
  // Round 2 rank formula + S gate computed from the reported stats.
  const living = stats.squadLiving ?? (3 - (stats.squadDeaths || 0));
  const idx = (stats.wavesCleared / 7) * 45 + stats.wallIntegrity * 25 + (living / 3) * 20 + Math.min(1, Math.max(0, (480 - stats.time) / 160)) * 10;
  const sGate = stats.wallIntegrity >= 0.9 && living === 3;
  const expectedRank = idx >= 90 && sGate ? 'S' : idx >= 72 ? 'A' : idx >= 55 ? 'B' : 'C';
  assert.equal(stats.rank, expectedRank, `rank matches index ${idx.toFixed(2)} / S gate ${sGate}`);
  assert.ok(Math.abs(stats.rankIndex - idx) <= 0.11, 'rankIndex reported');
  assert.equal(stats.rankGate.passed, idx >= 90 && sGate, 'rankGate reported');
  assert.equal(stats.sEligible, stats.rank === 'S');
  // Event contract.
  const types = run.log.map((e) => e.type);
  assert.equal(types.filter((t) => t === 'wave_clear').length, 7);
  assert.equal(types.filter((t) => t === 'upgrade_offer').length, 6);
  assert.equal(types.filter((t) => t === 'upgrade_chosen').length, 6);
  assert.equal(types.filter((t) => t === 'victory').length, 1);
  assert.equal(types.filter((t) => t === 'defeat').length, 0);
  assert.ok(types.includes('shot') && types.includes('hit') && types.includes('kill'));
  // Every wave's clear bonus was awarded.
  const clearSum = run.log.filter((e) => e.type === 'wave_clear').reduce((a, e) => a + e.payload.bonus, 0);
  assert.equal(clearSum, 800);
  // Squad is support only: its share of kills stays well under a third.
  const killsBy = {};
  for (const e of run.log) if (e.type === 'kill') killsBy[e.payload.killedBy] = (killsBy[e.payload.killedBy] || 0) + 1;
  const squadShare = (killsBy.squad || 0) / 388;
  assert.ok(squadShare <= 0.25, `squad kill share ≤ 25% (got ${(squadShare * 100).toFixed(1)}%)`);
  assert.ok((killsBy.player || 0) + (killsBy.strike || 0) >= 290, `player + strike do the heavy lifting (${JSON.stringify(killsBy)})`);
  // Round 2 wall pressure: wave 3 brute hits the wall; later waves get hit/breached.
  const w3 = run.waveStats[2];
  const totalHits = run.waveStats.reduce((a, w) => a + w.wallHits, 0);
  const totalBreaks = run.waveStats.reduce((a, w) => a + w.breaks, 0);
  assert.ok(w3.wallHits >= 1, `wave 3 brute lands at least one wall hit (hits=${w3.wallHits})`);
  assert.ok(totalHits >= 4, `wall is under real pressure across the run (hits=${totalHits})`);
  assert.ok(totalBreaks >= 1, `at least one segment is breached (breaks=${totalBreaks})`);
  // End state: no living infected, no NaN anywhere.
  assert.equal(run.game.infected.length, 0);
  assert.equal(findNonFinite(run.game).length, 0);
  // Per-wave clear times are finite and each wave clears in under 2.5 minutes.
  for (const w of run.waveStats) assert.ok(w.clearTime > 5 && w.clearTime < 150, `wave ${w.wave} clear ${w.clearTime.toFixed(1)}s`);
});

test('Round 2 rank formula + S gate: weights 45/25/20/10, speed full ≤320s → 0 ≥480s, S needs index≥90 + wall≥0.90 + no squad deaths', () => {
  const finishWith = ({ time, wall, squadStates }) => {
    const game = newGameVictorySetup();
    game.time = time;
    // Wall integrity: set every segment hp to wall * maxHp.
    for (const s of game.wall) s.hp = s.maxHp * wall;
    game._recomputeWallIntegrity();
    // Squad states: array of 3 states ('active' | 'downed' | 'dead').
    game.squad.forEach((s, i) => {
      s.state = squadStates[i];
      s.hp = s.state === 'dead' ? 0 : s.state === 'downed' ? 0 : s.maxHp;
      s.downedTimer = s.state === 'downed' ? 22 : 0;
    });
    game.debugClearWave();
    game.update(DT, frame());
    assert.equal(game.phase, 'victory');
    return game.result.stats;
  };
  const newGameVictorySetup = () => {
    const game = new Game(424242);
    game.debugStartWave(6);
    game._spawnQueue = []; game._spawnIndex = 0;
    // Keep squad from firing/dying: put them far south-east out of the fight (still 'active').
    game.squad.forEach((s, i) => { s.x = 300 + i * 30; s.y = 1080; });
    return game;
  };
  // S: index 98.75, wall 0.95, all 3 living (one downed still counts living) → S.
  let s = finishWith({ time: 300, wall: 0.95, squadStates: ['active', 'active', 'downed'] });
  assert.ok(Math.abs(s.rankIndex - (45 + 0.95 * 25 + 20 + 10)) < 0.05, `index ${s.rankIndex}`);
  assert.equal(s.rank, 'S');
  assert.equal(s.sEligible, true);
  assert.equal(s.squadLiving, 3, 'downed counts as living');
  assert.equal(s.squadDeaths, 0);
  // Wall gate: index ≥ 90 but wall 0.85 → A (not S).
  s = finishWith({ time: 300, wall: 0.85, squadStates: ['active', 'active', 'active'] });
  assert.ok(s.rankIndex >= 90, `index still ≥ 90 (${s.rankIndex})`);
  assert.equal(s.rankGate.wallOk, false);
  assert.equal(s.rank, 'A');
  assert.equal(s.sEligible, false);
  // Squad gate: index ≥ 90, wall 0.95, but one squadmate dead → A.
  s = finishWith({ time: 300, wall: 0.95, squadStates: ['active', 'active', 'dead'] });
  assert.ok(s.rankIndex >= 90, `index still ≥ 90 (${s.rankIndex})`);
  assert.equal(s.squadLiving, 2);
  assert.equal(s.rankGate.squadOk, false);
  assert.equal(s.rank, 'A');
  // Index gate: wall 0.95, all living, but slow (time 430 → speed 3.125) → index 91.875? no: 45+23.75+20+3.125=91.875 → still S.
  // Use time 470 (speed 0.625) → index 89.375 < 90 → A despite wall+squad gates passing.
  s = finishWith({ time: 470, wall: 0.95, squadStates: ['active', 'active', 'active'] });
  assert.ok(s.rankIndex < 90 && s.rankIndex > 88.5, `index just below 90 (${s.rankIndex})`);
  assert.equal(s.rankGate.indexOk, false);
  assert.equal(s.rankGate.wallOk, true);
  assert.equal(s.rankGate.squadOk, true);
  assert.equal(s.rank, 'A');
  // Speed scoring: full 10 at ≤ 320s, 0 at ≥ 480s, linear between (400 → 5).
  const speedAt = (t) => finishWith({ time: t, wall: 0.8, squadStates: ['active', 'active', 'active'] }).rankIndex - (45 + 0.8 * 25 + 20);
  assert.ok(Math.abs(speedAt(320) - 10) < 0.02, `speed at 320s = 10 (${speedAt(320)})`);
  assert.ok(Math.abs(speedAt(300) - 10) < 0.02, 'speed capped at 10 below 320s');
  assert.ok(Math.abs(speedAt(400) - 5) < 0.02, `speed at 400s = 5 (${speedAt(400)})`);
  assert.ok(Math.abs(speedAt(480) - 0) < 0.02, `speed at 480s = 0 (${speedAt(480)})`);
  assert.ok(Math.abs(speedAt(500) - 0) < 0.02, 'speed floored at 0 above 480s');
  // A/B/C thresholds with the new weights.
  // B: 45 + 0.3*25 + 1/3*20 + 0.5*10 = 45+7.5+6.667+5 = 64.17 → B.
  s = finishWith({ time: 400, wall: 0.3, squadStates: ['active', 'dead', 'dead'] });
  assert.ok(Math.abs(s.rankIndex - 64.17) < 0.05, `B index ${s.rankIndex}`);
  assert.equal(s.rank, 'B');
  // C: 45 + 0.02*25 + 1/3*20 + 0 = 52.17 → C.
  s = finishWith({ time: 500, wall: 0.02, squadStates: ['active', 'dead', 'dead'] });
  assert.ok(s.rankIndex < 55 && s.rankIndex > 51, `C index ${s.rankIndex}`);
  assert.equal(s.rank, 'C');
  // A boundary: 45 + 0.6*25 + 20 + 0 = 80 → A.
  s = finishWith({ time: 480, wall: 0.6, squadStates: ['active', 'active', 'active'] });
  assert.ok(Math.abs(s.rankIndex - 80) < 0.05 && s.rank === 'A', `A boundary ${s.rankIndex} ${s.rank}`);
  // B boundary: 45 + 0.4*25 + 0 + 0? all living required for 20... use 2 living (13.333) + wall 0 → 58.33; for < 55 use 1 living (6.667) + wall 0 → 51.67 C; 55 boundary: 45 + 0.1*25 + 1 living 6.667 + 0 = 54.17 C; 45 + 0.2*25 + 6.667 = 56.67 B.
  s = finishWith({ time: 480, wall: 0.1, squadStates: ['active', 'dead', 'dead'] });
  assert.ok(s.rankIndex < 55 && s.rank === 'C', `below B boundary ${s.rankIndex} ${s.rank}`);
  s = finishWith({ time: 480, wall: 0.2, squadStates: ['active', 'dead', 'dead'] });
  assert.ok(s.rankIndex >= 55 && s.rank === 'B', `above B boundary ${s.rankIndex} ${s.rank}`);
});

test('determinism: same seed + same inputs → identical simulation; retry is reproducible', () => {
  const a = new Game(20261222);
  const b = new Game(20261222);
  a.startRun(); b.startRun();
  for (let i = 0; i < 500; i++) {
    const inpA = botInput(a);
    const inpB = botInput(b);
    a.update(DT, inpA);
    b.update(DT, inpB);
    if (i === 100 || i === 300 || i === 499) assert.deepEqual(snapshot(a), snapshot(b), `snapshots differ at step ${i}`);
  }
  // Different seed → different spawn positions (sanity: seed is actually used).
  const c = new Game(999);
  c.startRun();
  for (let i = 0; i < 100; i++) c.update(DT, frame());
  const a2 = new Game(20261222);
  a2.startRun();
  for (let i = 0; i < 100; i++) a2.update(DT, frame());
  assert.notDeepEqual(snapshot(a2), snapshot(c));
  // Retry in the same Game instance reproduces the first run exactly.
  a.startRun();
  for (let i = 0; i < 100; i++) a.update(DT, botInput(a));
  const ctrl = new Game(20261222);
  ctrl.startRun();
  for (let i = 0; i < 100; i++) ctrl.update(DT, botInput(ctrl));
  assert.deepEqual(snapshot(a), snapshot(ctrl), 'retry after startRun is deterministic');
});

test('retry / leak hygiene: 3 restart cycles leave no stale state, bounded arrays, stable listeners, no NaN', () => {
  const game = new Game();
  const listenerCounts = () => Array.from(game.events.listeners.entries()).map(([k, v]) => `${k}:${v.size}`).sort().join(',');
  // Install a permanent external listener to ensure startRun does not wipe subscriptions.
  let starts = 0;
  game.events.on('run_start', () => starts++);
  const baseline = listenerCounts();
  for (let cycle = 0; cycle < 3; cycle++) {
    game.startRun();
    // Play a chunk of wave 1 with the bot, using abilities.
    for (let i = 0; i < 400 && game.phase === 'playing'; i++) game.update(DT, botInput(game));
    // Jump to the flood, spam debug spawns, fire everything, then clear.
    game.debugStartWave(6);
    game.debugSpawn('walker', 40, 960, 300);
    for (let i = 0; i < 60 && game.phase === 'playing'; i++) {
      const inp = botInput(game);
      if (i === 5) { inp.strike = true; inp.aimX = 960; inp.aimY = 300; }
      if (i === 10) { inp.lure = true; inp.aimX = 960; inp.aimY = 420; }
      game.update(DT, inp);
    }
    assert.equal(findNonFinite(game).length, 0, `cycle ${cycle}: no NaN after heavy play`);
    assert.ok(game.corpses.length <= 36, 'corpse cap holds');
    game.debugClearWave();
    game.update(DT, frame());
    assert.ok(game.corpses.length <= 36, 'corpse cap holds after mass kill');
    assert.ok(game.infected.length === 0);
    game.resetToMenu();
    game.update(DT, frame());
    assert.equal(game.phase, 'menu');
    assert.equal(game.infected.length, 26);
    assert.equal(game.kills, 0);
    assert.equal(game.corpses.length, 0);
    assert.equal(game.flare, null);
    assert.equal(game.strike, null);
    assert.equal(game.upgradePicks.length, 0);
    assert.ok(game.wall.every((s) => s.hp === s.maxHp && !s.breached));
    assert.ok(game.squad.every((s) => s.state === 'active' && s.hp === s.maxHp));
    assert.equal(game.player.weapons[0].ammo, 30);
    assert.equal(game.player.weapons[1].ammo, 6);
    assert.equal(listenerCounts(), baseline, 'event listeners do not accumulate across restarts');
  }
  assert.equal(starts, 3, 'external listener survives all restarts');
});
