// All 12 upgrades: every effect applied twice (three times for maxStacks 3) + runtime behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UPGRADES, WORLD, PLAYER } from '../../src/game/config.js';
import {
  DT, frame, step, stepUntil, newRun, recordEvents, findNonFinite,
} from './_helpers.mjs';

const byId = (id) => UPGRADES.find((u) => u.id === id);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

/** Force-offer one specific upgrade through the public chooseUpgrade() path. */
function pickUpgrade(game, id) {
  const up = byId(id);
  assert.ok(up, `unknown upgrade ${id}`);
  game.phase = 'upgrade';
  game.upgradeChoices = [up];
  const ok = game.chooseUpgrade(id);
  assert.equal(ok, true, `chooseUpgrade(${id}) accepted`);
  // Neutralize the 1.6s lull so no new wave starts underneath the assertions.
  game._pendingWaveIndex = -1;
  return up;
}

/** Fire a single player shot at a close, held-still target and return the hit event. */
function singleCloseShot(game, target, opts = {}) {
  const p = game.player;
  p.angle = Math.atan2(target.y - p.y, target.x - p.x);
  p.cooldown = 0;
  game.aimX = target.x; game.aimY = target.y;
  target.staggerTimer = 5;
  const ev = recordEvents(game, ['hit', 'shot']);
  game.update(DT, frame({ aimX: target.x, aimY: target.y, firing: true }));
  ev.stop();
  return ev.log;
}

test('upgrade table: every upgrade is exercised in this suite (12/12)', () => {
  assert.equal(UPGRADES.length, 12);
  const expected = ['fortify', 'carbine', 'shotgun', 'medical', 'lure', 'orbital', 'plating', 'repair', 'shove', 'supply', 'medic_squad', 'stalker_breaker'];
  assert.deepEqual(UPGRADES.map((u) => u.id).sort(), expected.slice().sort());
});

test('fortify ×2: +30% wall maxHp per stack, heals 30% of new max, reseals breached segments, recomputes integrity', () => {
  const game = newRun();
  const ev = recordEvents(game, ['wall_repaired']);
  game.wall[0].hp = 50;
  game.wall[1].hp = 0; game.wall[1].breached = true; // breached before fortify
  pickUpgrade(game, 'fortify');
  assert.ok(near(game.wall[0].maxHp, 220 * 1.3), 'maxHp ×1.3');
  assert.ok(near(game.wall[0].hp, 50 + 286 * 0.3), 'heals 30% of new max');
  assert.ok(near(game.wall[2].hp, 286), 'full segment capped at new max');
  assert.equal(game.wall[1].breached, false, 'breached segment resealed by fortify heal (>25%)');
  assert.equal(game.wall[1].hp, 0 + 286 * 0.3);
  assert.ok(ev.log.some((e) => e.type === 'wall_repaired' && e.payload.segment === 1));
  pickUpgrade(game, 'fortify');
  for (const s of game.wall) assert.ok(near(s.maxHp, 220 * 1.69), '2 stacks → maxHp ×1.69');
  assert.ok(near(game.wall[0].hp, 50 + 286 * 0.3 + 371.8 * 0.3), 'second stack heals again');
  const totalHp = game.wall.reduce((a, s) => a + s.hp, 0);
  const totalMax = game.wall.reduce((a, s) => a + s.maxHp, 0);
  assert.ok(near(game.wallIntegrity, totalHp / totalMax), 'integrity recomputed');
  assert.equal(findNonFinite(game).length, 0);
});

test('carbine ×2 (maxStacks 2, Round 2): damage ×1.16, mag +4, reload ×0.92 per stack; 3rd stack rejected; runtime hit/reload use new stats', () => {
  const game = newRun();
  const w = game.player.weapons[0];
  let dmg = 24, mag = 30, reload = 1.45;
  w.ammo = 10; // non-supply picks must NOT refill
  for (let i = 1; i <= 2; i++) {
    pickUpgrade(game, 'carbine');
    dmg *= 1.16; mag += 4; reload *= 0.92;
    assert.ok(near(w.damage, dmg), `stack ${i} damage ${w.damage} ≈ ${dmg}`);
    assert.ok(near(w.mag, mag), `stack ${i} mag ${w.mag} ≈ ${mag}`);
    assert.ok(near(w.reload, reload), `stack ${i} reload ${w.reload} ≈ ${reload}`);
    assert.equal(w.ammo, 10, 'carbine pick does not refill ammo (only supply does)');
  }
  assert.ok(near(w.damage, 24 * 1.16 * 1.16), '2 stacks damage ×1.3456');
  assert.equal(w.mag, 38);
  assert.ok(near(w.reload, 1.45 * 0.92 * 0.92));
  // Runtime: a single close shot deals the upgraded damage.
  const [target] = game.debugSpawn('walker', 1, game.player.x, game.player.y - 120);
  target.hp = 500; target.maxHp = 500;
  const log = singleCloseShot(game, target);
  const hit = log.find((e) => e.type === 'hit');
  const upgraded = 24 * 1.16 * 1.16;
  assert.ok(hit && near(hit.payload.damage, upgraded, 1e-4), `runtime carbine hit ${hit?.payload.damage} = upgraded damage`);
  // Runtime: manual reload takes the upgraded 1.227s.
  game.update(DT, frame({ reload: true }));
  assert.ok(near(game.player.reloadDuration, 1.45 * 0.92 * 0.92));
  // 3rd pick of a maxStacks-2 upgrade is rejected and never offered.
  game.phase = 'upgrade';
  game.upgradeChoices = [byId('carbine')];
  const dmgBefore = w.damage;
  assert.equal(game.chooseUpgrade('carbine'), false, '3rd carbine stack rejected');
  assert.equal(w.damage, dmgBefore, 'no effect applied on rejected pick');
  game.upgradePicks = ['carbine', 'carbine'];
  for (let i = 0; i < 30; i++) {
    game._offerUpgrades();
    assert.ok(!game.upgradeChoices.some((u) => u.id === 'carbine'), 'maxed carbine not offered');
  }
});

test('shotgun ×3 (maxStacks 3): pellets +2 and knockback ×1.3 per stack; runtime fires 13 pellets', () => {
  const game = newRun();
  const w = game.player.weapons[1];
  let pellets = 7, kb = 150;
  for (let i = 1; i <= 3; i++) {
    pickUpgrade(game, 'shotgun');
    pellets += 2; kb *= 1.3;
    assert.equal(w.pellets, pellets, `stack ${i} pellets`);
    assert.ok(near(w.knockback, kb), `stack ${i} knockback`);
  }
  assert.equal(w.pellets, 13);
  assert.ok(near(w.knockback, 150 * 2.197));
  // Runtime: switch to shotgun, fire at a tanky target, count pellets & knockback.
  game.update(DT, frame({ weaponSlot: 2 }));
  const [target] = game.debugSpawn('walker', 1, game.player.x, game.player.y - 110);
  target.hp = 5000; target.maxHp = 5000;
  const log = singleCloseShot(game, target);
  const shot = log.find((e) => e.type === 'shot' && e.payload.from === 'player');
  assert.equal(shot.payload.pellets, 13);
  assert.equal(shot.payload.rays.length, 13);
  const hits = log.filter((e) => e.type === 'hit' && e.payload.infectedId === target.id);
  assert.ok(hits.length >= 10, `most pellets hit a close target (${hits.length})`);
  // Pellet knockback accumulates: first pellet full (150 × 1.3³ = 329.55), extras ×0.25;
  // the value observed after the update has decayed by one frame of knockDrag (6.2/s).
  const expectedKb = 329.55 * (1 + 0.25 * (hits.length - 1)) * Math.exp(-6.2 * DT);
  assert.ok(near(Math.abs(target.knockVy), expectedKb, 1e-2), `upgraded shotgun knockback ${Math.abs(target.knockVy).toFixed(2)} ≈ ${expectedKb.toFixed(2)} (${hits.length} pellets)`);
});

test('medical ×2: heals player + active squad +40, skips downed, revive time ×0.8 per stack (runtime 1.41s)', () => {
  const game = newRun();
  const p = game.player;
  p.hp = 30;
  game.squad[0].hp = 10; // active
  game.squad[1].hp = 0; game.squad[1].state = 'downed'; // downed → must not be healed
  game.squad[2].hp = 80; // active, max 90 → caps at 90
  pickUpgrade(game, 'medical');
  assert.equal(p.hp, 70);
  assert.equal(game.squad[0].hp, 50);
  assert.equal(game.squad[1].hp, 0);
  assert.equal(game.squad[1].state, 'downed');
  assert.equal(game.squad[2].hp, 90);
  assert.ok(near(game.reviveTimeMult, 0.8));
  pickUpgrade(game, 'medical');
  assert.equal(p.hp, 100, 'capped at maxHp 100');
  assert.equal(game.squad[0].hp, 90);
  assert.equal(game.squad[2].hp, 90);
  assert.ok(near(game.reviveTimeMult, 0.64));
  // Runtime: revive takes 2.2 × 0.64 = 1.408s.
  const s = game.squad[0];
  s.state = 'downed'; s.hp = 0; s.reviveProgress = 0; s.downedTimer = 22;
  p.x = s.x + 15; p.y = s.y + 25;
  const t = stepUntil(game, () => s.state === 'active', 2.5, frame({ interact: true }));
  assert.ok(t > 0 && Math.abs(t - 1.408) < 0.08, `upgraded revive time ${t.toFixed(2)}s ≈ 1.41s`);
  assert.ok(Math.abs(s.hp - s.maxHp * 0.45) < 0.01, 'revived at 45% max HP');
});

test('lure ×2: cooldown ×0.7, duration +1.5s, radius ×1.15 per stack; runtime flare uses upgraded values', () => {
  const game = newRun();
  const p = game.player;
  pickUpgrade(game, 'lure');
  assert.ok(near(p.lureCooldownMax, 14 * 0.7));
  assert.ok(near(game.lureDuration, 7.5));
  assert.ok(near(game.lureRadius, 340 * 1.15));
  pickUpgrade(game, 'lure');
  assert.ok(near(p.lureCooldownMax, 14 * 0.49));
  assert.ok(near(game.lureDuration, 9));
  assert.ok(near(game.lureRadius, 340 * 1.15 * 1.15));
  // Runtime throw.
  p.lureCharges = 1; p.lureCooldown = 0;
  game.update(DT, frame({ aimX: p.x, aimY: p.y - 200, lure: true }));
  assert.ok(game.flare, 'flare thrown');
  assert.ok(near(game.flare.radius, 449.65), `flare radius ${game.flare.radius}`);
  assert.ok(near(game.flare.maxTime, 9), `flare duration ${game.flare.maxTime}`);
  assert.ok(near(p.lureCooldown, 6.86), `flare cooldown ${p.lureCooldown}`);
  // Cooldown clamp: an in-flight cooldown above the new max is clamped by the next stack.
  const g2 = newRun();
  g2.player.lureCooldown = 14;
  pickUpgrade(g2, 'lure');
  assert.equal(g2.player.lureCooldown, g2.player.lureCooldownMax, 'cooldown clamped to new max');
});

test('orbital ×2 (Round 2): cooldown ×0.80 and radius ×1.15 per stack; runtime blast reaches 198px', () => {
  const game = newRun();
  const p = game.player;
  assert.equal(p.strikeCooldownMax, 40);
  assert.equal(game.strikeRadius, 150);
  pickUpgrade(game, 'orbital');
  assert.ok(near(p.strikeCooldownMax, 40 * 0.8));
  assert.ok(near(game.strikeRadius, 150 * 1.15));
  pickUpgrade(game, 'orbital');
  assert.ok(near(p.strikeCooldownMax, 40 * 0.8 * 0.8));
  assert.ok(near(game.strikeRadius, 150 * 1.15 * 1.15));
  // Runtime: a walker 180px from the blast center is hit only with the upgraded 198.375px radius.
  // Down the squad for this 1.5s check so their knockback does not move the target.
  for (const s of game.squad) game.damageSurvivor(s, 999, null);
  const [outsideBase] = game.debugSpawn('walker', 1, 960, 300 + 180);
  outsideBase.hp = 500; outsideBase.maxHp = 500; outsideBase.staggerTimer = 6;
  p.strikeCooldown = 0;
  game.update(DT, frame({ aimX: 960, aimY: 300, strike: true }));
  assert.ok(near(game.strike.radius, 150 * 1.15 * 1.15), `strike radius ${game.strike.radius}`);
  assert.ok(near(p.strikeCooldown, 40 * 0.8 * 0.8), `strike cooldown ${p.strikeCooldown}`);
  const ev = recordEvents(game, ['hit', 'strike_boom']);
  let walkerAtBoom = null;
  const off = game.events.on('strike_boom', () => { walkerAtBoom = { x: outsideBase.x, y: outsideBase.y }; });
  stepUntil(game, (g) => g.strike === null, 2, frame());
  off();
  const hit = ev.log.find((e) => e.type === 'hit' && e.payload.infectedId === outsideBase.id && e.payload.damage > 100);
  assert.ok(hit, 'walker at ~180px is inside the upgraded 198px blast');
  const bd = Math.hypot(walkerAtBoom.x - 960, walkerAtBoom.y - 300);
  assert.ok(bd > 150 && bd < 150 * 1.15 * 1.15, `walker still outside the base 150px radius at detonation (d=${bd.toFixed(1)})`);
  const expected = 190 * (1 - 0.4 * (bd / (150 * 1.15 * 1.15)));
  assert.ok(Math.abs(hit.payload.damage - expected) < 0.6, `falloff over upgraded radius (${hit.payload.damage.toFixed(1)} ≈ ${expected.toFixed(1)} at ${bd.toFixed(1)}px)`);
  ev.stop();
  // Control: with base stats the same 180px walker is outside the 150px blast.
  const g0 = newRun();
  for (const s of g0.squad) g0.damageSurvivor(s, 999, null);
  const [w0] = g0.debugSpawn('walker', 1, 960, 300 + 180);
  w0.hp = 500; w0.maxHp = 500; w0.staggerTimer = 6;
  const ev0 = recordEvents(g0, ['hit']);
  g0.update(DT, frame({ aimX: 960, aimY: 300, strike: true }));
  assert.equal(g0.strike.radius, 150);
  stepUntil(g0, (g) => g.strike === null, 2, frame());
  assert.ok(!ev0.log.some((e) => e.type === 'hit' && e.payload.infectedId === w0.id && e.payload.damage > 100), 'base 150px blast does not reach 180px');
  ev0.stop();
});

test('plating ×2 (maxStacks 2, Round 2): +20 max HP and +20 heal per stack; 3rd stack rejected', () => {
  const game = newRun();
  const p = game.player;
  p.hp = 10;
  for (let i = 1; i <= 2; i++) {
    pickUpgrade(game, 'plating');
    assert.equal(p.maxHp, 100 + 20 * i, `stack ${i} maxHp`);
    assert.equal(p.hp, 10 + 20 * i, `stack ${i} hp healed`);
  }
  assert.equal(p.maxHp, 140);
  assert.equal(p.hp, 50);
  // 3rd pick rejected, 2 stacks max in offers.
  game.phase = 'upgrade';
  game.upgradeChoices = [byId('plating')];
  assert.equal(game.chooseUpgrade('plating'), false, '3rd plating stack rejected');
  assert.equal(p.maxHp, 140);
  game.upgradePicks = ['plating', 'plating'];
  for (let i = 0; i < 20; i++) {
    game._offerUpgrades();
    assert.ok(!game.upgradeChoices.some((u) => u.id === 'plating'));
  }
});

test('only supply refills both magazines; the other 11 upgrades leave current ammo untouched', () => {
  for (const up of UPGRADES) {
    const game = newRun();
    game.player.weapons[0].ammo = 3;
    game.player.weapons[1].ammo = 2;
    pickUpgrade(game, up.id);
    if (up.id === 'supply') {
      assert.equal(game.player.weapons[0].ammo, 30, 'supply refills carbine');
      assert.equal(game.player.weapons[1].ammo, 6, 'supply refills shotgun');
    } else {
      assert.equal(game.player.weapons[0].ammo, 3, `${up.id} must not refill carbine`);
      assert.equal(game.player.weapons[1].ammo, 2, `${up.id} must not refill shotgun`);
    }
  }
});

test('repair ×2: repair rate ×1.55 per stack; runtime repairs 76.9 hp/s', () => {
  const game = newRun();
  pickUpgrade(game, 'repair');
  assert.ok(near(game.repairRateMult, 1.55));
  pickUpgrade(game, 'repair');
  assert.ok(near(game.repairRateMult, 1.55 * 1.55));
  const seg = game.wall[2];
  game.damageWall(seg, 200, null); // hp 20
  const p = game.player;
  p.x = (seg.x0 + seg.x1) / 2; p.y = WORLD.wallY + 60;
  step(game, 1.0, frame({ interact: true }));
  const healed = seg.hp - 20;
  assert.ok(Math.abs(healed - 32 * 1.55 * 1.55) < 0.6, `upgraded repair rate ${healed.toFixed(2)} hp/s ≈ 76.88`);
});

test('shove ×2: cooldown ×0.75, arc ×1.25, knockback ×1.25 per stack; runtime wider arc & stronger knock', () => {
  const game = newRun();
  const p = game.player;
  pickUpgrade(game, 'shove');
  assert.ok(near(p.shoveCooldownMax, 1.15 * 0.75));
  assert.ok(near(game.shoveArc, 1.35 * 1.25));
  assert.ok(near(game.shoveKnockMult, 1.25));
  pickUpgrade(game, 'shove');
  assert.ok(near(p.shoveCooldownMax, 1.15 * 0.75 * 0.75));
  assert.ok(near(game.shoveArc, 1.35 * 1.25 * 1.25));
  assert.ok(near(game.shoveKnockMult, 1.25 * 1.25));
  // Runtime: a target ~60° off-axis is outside the base 77° cone (±38.7°) but inside the upgraded ±60.4° cone.
  p.angle = -Math.PI / 2; // facing north
  const off = 60 * Math.PI / 180;
  const dist = 60;
  const [target] = game.debugSpawn('walker', 1, p.x + Math.sin(off) * dist, p.y - Math.cos(off) * dist);
  target.hp = 500; target.maxHp = 500;
  p.shoveCooldown = 0;
  game.update(DT, frame({ aimX: p.x, aimY: p.y - 100, shove: true }));
  assert.equal(target.hp, 500 - 18, 'target at 60° off-axis is shoved by the upgraded arc');
  assert.ok(near(p.shoveCooldown, 1.15 * 0.75 * 0.75), 'cooldown uses upgraded max');
  // Knockback magnitude 360 × 1.25² = 562.5 (walker knockbackMult 1.0), minus one frame of knockDrag decay.
  const kv = Math.hypot(target.knockVx, target.knockVy);
  const expectedKv = 360 * 1.5625 * Math.exp(-6.2 * DT);
  assert.ok(near(kv, expectedKv, 1e-3), `upgraded shove knockback ${kv.toFixed(2)} ≈ ${expectedKv.toFixed(2)} (562.5 before drag)`);
});

test('supply ×2: reload ×0.82 for both weapons, refills mags immediately', () => {
  const game = newRun();
  const p = game.player;
  const [c, s] = p.weapons;
  c.ammo = 2; s.ammo = 0;
  pickUpgrade(game, 'supply');
  assert.ok(near(c.reload, 1.45 * 0.82));
  assert.ok(near(s.reload, 1.95 * 0.82));
  assert.equal(c.ammo, 30, 'carbine refilled');
  assert.equal(s.ammo, 6, 'shotgun refilled');
  c.ammo = 1; s.ammo = 1;
  pickUpgrade(game, 'supply');
  assert.ok(near(c.reload, 1.45 * 0.82 * 0.82));
  assert.ok(near(s.reload, 1.95 * 0.82 * 0.82));
  assert.equal(c.ammo, 30);
  assert.equal(s.ammo, 6);
  // Runtime reload duration (spend a round first so reload can start).
  c.ammo = 20;
  game.update(DT, frame({ reload: true }));
  assert.ok(near(p.reloadDuration, 1.45 * 0.82 * 0.82));
});

test('medic_squad ×2: squad maxHp +25 and active heal +25 per stack, fire rate ×1.12 per stack', () => {
  const game = newRun();
  const base = [100, 110, 90];
  game.squad[0].hp = 10; // active
  game.squad[1].hp = 0; game.squad[1].state = 'downed'; game.squad[1].downedTimer = 22; // not healed while downed
  game.squad[2].hp = 85; // caps at new max
  pickUpgrade(game, 'medic_squad');
  game.squad.forEach((s, i) => assert.equal(s.maxHp, base[i] + 25, `stack 1 squad[${i}] maxHp`));
  assert.equal(game.squad[0].hp, 35);
  assert.equal(game.squad[1].hp, 0);
  assert.equal(game.squad[1].state, 'downed');
  assert.equal(game.squad[2].hp, 110);
  assert.ok(near(game.squadFireMult, 1.12));
  pickUpgrade(game, 'medic_squad');
  game.squad.forEach((s, i) => assert.equal(s.maxHp, base[i] + 50, `stack 2 squad[${i}] maxHp`));
  assert.equal(game.squad[0].hp, 60);
  assert.equal(game.squad[2].hp, 135, '110 + 25 = 135, capped at 140');
  assert.ok(near(game.squadFireMult, 1.12 * 1.12));
  assert.equal(game.squad[1].maxHp, 160, 'downed squad still gains maxHp');
});

test('stalker_breaker ×2: +25% player damage vs stalkers & brutes per stack (×1.5625 at 2), not vs fodder', () => {
  const game = newRun();
  pickUpgrade(game, 'stalker_breaker');
  assert.equal(game.stalkerBreaker, true);
  assert.ok(near(game.stalkerBreakerMult, 1.25));
  pickUpgrade(game, 'stalker_breaker');
  assert.ok(near(game.stalkerBreakerMult, 1.5625));
  const p = game.player;
  for (const [type, expected] of [['stalker', 24 * 1.5625], ['brute', 24 * 1.5625], ['walker', 24]]) {
    const [t] = game.debugSpawn(type, 1, p.x, p.y - 120);
    t.hp = 5000; t.maxHp = 5000;
    const log = singleCloseShot(game, t);
    const hit = log.find((e) => e.type === 'hit' && e.payload.infectedId === t.id);
    assert.ok(hit, `${type} hit`);
    assert.ok(near(hit.payload.damage, expected, 1e-4), `${type} damage ${hit.payload.damage.toFixed(2)} ≈ ${expected.toFixed(2)}`);
    t.dead = true; game.infected = game.infected.filter((i) => i !== t); // clean up without kill events
  }
});
