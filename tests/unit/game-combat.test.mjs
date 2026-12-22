// Game combat & interaction tests: movement, weapons, abilities, revive/repair, squad AI, wall breach.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/game/game.js';
import { ARCHETYPES, WAVES, WORLD, PLAYER, WEAPONS } from '../../src/game/config.js';
import { angleDiff } from '../../src/core/math.js';
import {
  DT, frame, step, stepUntil, newRun, recordEvents, findNonFinite, botInput,
} from './_helpers.mjs';

function recordShot(ev, game) {
  const s = ev.log.find((e) => e.type === 'shot' && e.payload.from === 'player');
  assert.ok(s, 'player shot event recorded');
  return s.payload;
}

/** Advance frames firing at a world point (re-aimed each frame toward a dynamic target if fn given). */
function fire(game, aim, seconds, extra = {}) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const a = typeof aim === 'function' ? aim(game) : aim;
    game.update(DT, frame({ aimX: a.x, aimY: a.y, firing: true, ...(typeof extra === 'function' ? extra(game, i) : extra) }));
  }
}

test('movement: WASD, diagonal normalization, sprint, bounds, wall is never crossed', () => {
  const game = newRun();
  const p = game.player;
  const x0 = p.x, y0 = p.y;
  step(game, 0.5, frame({ moveX: 1, moveY: 0 }));
  assert.ok(Math.abs(p.x - (x0 + 215 * 0.5)) < 1.5, `east speed 215 px/s (moved ${(p.x - x0).toFixed(1)})`);
  assert.ok(Math.abs(p.y - y0) < 1e-6);
  // Diagonal is normalized (not 1.41x faster).
  p.x = 960; p.y = 900;
  step(game, 0.5, frame({ moveX: 1, moveY: -1 }));
  const d = Math.hypot(p.x - 960, p.y - 900);
  assert.ok(Math.abs(d - 215 * 0.5) < 2, `diagonal normalized (${d.toFixed(1)}px in 0.5s)`);
  // Sprint 1.45x.
  p.x = 960; p.y = 900;
  step(game, 0.5, frame({ moveX: -1, moveY: 0, sprint: true }));
  assert.ok(Math.abs((960 - p.x) - 215 * 1.45 * 0.5) < 2, `sprint speed (moved ${(960 - p.x).toFixed(1)})`);
  assert.equal(p.sprinting, true);
  // Bounds: cannot leave the yard or cross the wall.
  step(game, 10, frame({ moveX: -1, moveY: -1, sprint: true }));
  assert.equal(p.x, WORLD.playerMinX);
  assert.ok(p.y >= WORLD.playerMinY && p.y > WORLD.wallY + WORLD.wallH / 2, 'player stays south of the wall');
  step(game, 10, frame({ moveX: 1, moveY: 1, sprint: true }));
  assert.equal(p.x, WORLD.playerMaxX);
  assert.equal(p.y, WORLD.playerMaxY);
  // Aim updates game.aimX/aimY and player.angle turns toward cursor.
  game.update(DT, frame({ aimX: 300, aimY: 1090 }));
  assert.equal(game.aimX, 300);
  assert.equal(game.aimY, 1090);
  step(game, 0.4, frame({ aimX: 300, aimY: 1090 }));
  const want = Math.atan2(1090 - p.y, 300 - p.x);
  assert.ok(Math.abs(p.angle - want) < 0.05, 'player aims at cursor');
});

test('carbine: hitscan hits/kills a spawned infected, consumes ammo, respects cooldown & spread', () => {
  const game = newRun();
  const ev = recordEvents(game, ['shot', 'hit', 'kill', 'dryfire']);
  const [walker] = game.debugSpawn('walker', 1, 960, 640); // 150px directly north of the player
  assert.equal(walker.hp, 55);
  // First trigger pull: 3 hits (24 dmg each) kill a 55hp walker.
  fire(game, (g) => ({ x: g.infected[0]?.x ?? 960, y: g.infected[0]?.y ?? 640 }), 0.6);
  const shots = ev.log.filter((e) => e.type === 'shot' && e.payload.from === 'player');
  const hits = ev.log.filter((e) => e.type === 'hit');
  assert.ok(shots.length >= 3, `fired at least 3 shots (${shots.length})`);
  assert.equal(shots[0].payload.weapon, 'carbine');
  assert.equal(shots[0].payload.pellets, 1);
  assert.equal(shots[0].payload.rays.length, 1);
  assert.equal(hits[0].payload.damage, 24, 'point-blank carbine damage 24');
  assert.equal(hits[0].payload.type, 'walker');
  assert.equal(hits[0].payload.infectedId, walker.id);
  const kills = ev.log.filter((e) => e.type === 'kill');
  assert.equal(kills.length, 1);
  assert.equal(kills[0].payload.type, 'walker');
  assert.equal(kills[0].payload.killedBy, 'player');
  assert.equal(game.infected.length, 0, 'dead infected removed from living list');
  assert.equal(game.kills, 1);
  assert.equal(game.corpses.length, 1, 'corpse pushed');
  assert.equal(game.score, 10, 'tier-1 kill = 10 points');
  assert.equal(game.player.weapons[0].ammo, 30 - shots.length);
  // Fire rate: intervals never shorter than 1/fireRate.
  for (let i = 1; i < shots.length; i++) {
    assert.ok(shots[i].at - shots[i - 1].at >= 1 / 7.5 - 1e-6, 'carbine cooldown respected (Round 2: 7.5 shots/s)');
  }
  ev.stop();
});

test('carbine falloff: damage drops with distance (650→950px ramp to 65%)', () => {
  const game = newRun();
  const p = game.player;
  p.x = 260; p.y = 800;
  const ev = recordEvents(game, ['hit', 'shot']);
  const [target] = game.debugSpawn('walker', 1, 1010, 800); // 750px east
  target.hp = 500; target.maxHp = 500; // survive the hit
  target.staggerTimer = 5; // hold the target still so distance is exact
  // Let the aim settle before firing the first shot (Round 2 aim turn rate is 5 rad/s → ~0.32s for 90°).
  for (let i = 0; i < 16 && Math.abs(angleDiff(p.angle, Math.atan2(target.y - p.y, target.x - p.x))) > 0.01; i++) {
    target.staggerTimer = 5;
    game.update(DT, frame({ aimX: target.x, aimY: target.y }));
  }
  assert.ok(Math.abs(angleDiff(p.angle, Math.atan2(target.y - p.y, target.x - p.x))) <= 0.01, 'aim settled on target');
  target.staggerTimer = 5;
  const tx = target.x, ty = target.y; // position at the moment the shot is resolved (before knockback)
  game.update(DT, frame({ aimX: target.x, aimY: target.y, firing: true }));
  const hit = ev.log.find((e) => e.type === 'hit');
  assert.ok(hit, 'long-range shot connected');
  // Falloff distance is measured from the muzzle (shot.x/shot.y = 18px in front of the player).
  const shot = recordShot(ev, game);
  const dist = Math.hypot(tx - shot.x, ty - shot.y);
  const expected = 24 * (1 - (1 - 0.65) * Math.min(1, Math.max(0, (dist - 650) / (950 - 650))));
  assert.ok(dist > 650 && dist < 950, `test distance inside falloff band (${dist.toFixed(0)}px)`);
  assert.ok(Math.abs(hit.payload.damage - expected) < 0.1, `falloff damage ${hit.payload.damage.toFixed(2)} ≈ ${expected.toFixed(2)} at ${dist.toFixed(0)}px from muzzle`);
  assert.ok(hit.payload.damage < 24 && hit.payload.damage > 15.6);
  ev.stop();
});

test('reload: manual R, auto-reload on empty, cannot fire mid-reload, weapon switch cancels', () => {
  const game = newRun();
  const ev = recordEvents(game, ['shot', 'dryfire', 'reload_start', 'reload_end', 'weapon_switch']);
  const w = game.player.weapons[0];
  // Fire one shot.
  game.update(DT, frame({ aimX: 960, aimY: 500, firing: true }));
  assert.equal(w.ammo, 29);
  // Manual reload.
  game.update(DT, frame({ reload: true }));
  assert.equal(game.player.reloading, true);
  assert.ok(Math.abs(game.player.reloadDuration - 1.45) < 1e-9);
  // Trigger pulled during reload: no shot, dryfire throttled.
  game.update(DT, frame({ firing: true }));
  assert.equal(w.ammo, 29);
  assert.equal(ev.log.filter((e) => e.type === 'shot').length, 1);
  step(game, 1.3, frame());
  assert.equal(game.player.reloading, true, 'still reloading at 1.35s');
  assert.equal(w.ammo, 29, 'ammo not refilled before reload completes');
  stepUntil(game, (g) => !g.player.reloading, 0.3, frame());
  const endEv = ev.log.find((e) => e.type === 'reload_end' && !e.payload.cancelled);
  const startEv = ev.log.find((e) => e.type === 'reload_start');
  assert.ok(endEv && startEv, 'reload start/end emitted');
  assert.ok(Math.abs((endEv.at - startEv.at) - 1.45) < 0.06, `reload duration ≈ 1.45s (${(endEv.at - startEv.at).toFixed(2)}s)`);
  assert.equal(w.ammo, 30);
  assert.equal(ev.log.filter((e) => e.type === 'reload_start').length, 1);
  assert.equal(ev.log.filter((e) => e.type === 'reload_end' && !e.payload.cancelled).length, 1);
  // Auto reload when the mag runs dry: set ammo to 1 and hold the trigger.
  w.ammo = 1;
  game.update(DT, frame({ aimX: 960, aimY: 500, firing: true }));
  assert.equal(w.ammo, 0);
  step(game, 0.3, frame({ aimX: 960, aimY: 500, firing: true }));
  assert.equal(game.player.reloading, true, 'empty mag triggers auto reload while trigger is held');
  assert.ok(ev.log.some((e) => e.type === 'dryfire' && e.payload.from === 'player'), 'dryfire click on empty mag');
  // Switching weapons cancels reload without refilling.
  game.update(DT, frame({ weaponSlot: 2 }));
  assert.equal(game.player.weaponIndex, 1);
  assert.equal(game.player.reloading, false);
  assert.equal(w.ammo, 0, 'cancelled reload does not refill');
  assert.ok(ev.log.some((e) => e.type === 'reload_end' && e.payload.cancelled));
  // Switch back with 1.
  game.update(DT, frame({ weaponSlot: 1 }));
  assert.equal(game.player.weaponIndex, 0);
  assert.equal(ev.log.filter((e) => e.type === 'weapon_switch').length, 2);
  ev.stop();
});

test('shotgun: 7 pellets, heavy close-range burst kills a walker in one shell, 6-round mag', () => {
  const game = newRun();
  const ev = recordEvents(game, ['shot', 'hit', 'kill', 'weapon_switch']);
  game.update(DT, frame({ weaponSlot: 2 }));
  assert.equal(game.player.weaponIndex, 1);
  assert.equal(game.player.weapons[1].id, 'shotgun');
  step(game, 0.25, frame()); // Round 2: 0.2s weapon-switch lockout
  const [walker] = game.debugSpawn('walker', 1, 960, 670); // 120px north
  fire(game, { x: 960, y: 670 }, 0.1);
  const shot = ev.log.find((e) => e.type === 'shot' && e.payload.from === 'player');
  assert.equal(shot.payload.weapon, 'shotgun');
  assert.equal(shot.payload.pellets, 7);
  assert.equal(shot.payload.rays.length, 7);
  const hits = ev.log.filter((e) => e.type === 'hit');
  assert.ok(hits.length >= 5, `multiple pellets hit (${hits.length})`);
  assert.ok(hits.every((h) => h.payload.damage <= 13 && h.payload.damage > 0));
  assert.equal(ev.log.filter((e) => e.type === 'kill').length, 1, 'one shell kills a walker at 120px');
  assert.equal(game.player.weapons[1].ammo, 5);
  // Cooldown 1/1.5s: holding fire for 0.5s does not fire a second shell.
  fire(game, { x: 960, y: 600 }, 0.5);
  assert.equal(ev.log.filter((e) => e.type === 'shot' && e.payload.from === 'player').length, 1);
  fire(game, { x: 960, y: 600 }, 0.3);
  assert.equal(ev.log.filter((e) => e.type === 'shot' && e.payload.from === 'player').length, 2, 'second shell after cooldown');
  // Shotgun reload 1.95s.
  game.update(DT, frame({ reload: true }));
  assert.ok(Math.abs(game.player.reloadDuration - 1.95) < 1e-9);
  step(game, 2.0, frame());
  assert.equal(game.player.weapons[1].ammo, 6);
  ev.stop();
});

test('shotgun: knockback is heavy (staggers and shoves an infected backwards)', () => {
  const game = newRun();
  game.update(DT, frame({ weaponSlot: 2 }));
  step(game, 0.25, frame()); // Round 2: 0.2s weapon-switch lockout before the new weapon can fire
  const [inf] = game.debugSpawn('walker', 1, 960, 680);
  inf.hp = 400; inf.maxHp = 400;
  game.update(DT, frame({ aimX: 960, aimY: 680 }));
  game.update(DT, frame({ aimX: 960, aimY: 680, firing: true }));
  assert.ok(inf.knockVy < -40, `shotgun applies strong northward knockback (knockVy=${inf.knockVy.toFixed(1)})`);
  assert.ok(inf.staggerTimer > 0, 'hit staggers');
  const yBefore = inf.y;
  step(game, 0.25, frame({ aimX: 960, aimY: 400 }));
  assert.ok(inf.y < yBefore - 4, 'target is pushed away from the player');
});

test('shove: cone knockback + 18 damage, cooldown, arc/range limits, can finish a weak infected', () => {
  const game = newRun();
  const ev = recordEvents(game, ['shove', 'hit', 'kill']);
  const p = game.player;
  // Face north.
  p.angle = -Math.PI / 2;
  const [front] = game.debugSpawn('walker', 1, 960, 730); // 60px north
  const [behind] = game.debugSpawn('walker', 1, 960, 850); // 60px south (outside the arc)
  const [far] = game.debugSpawn('walker', 1, 960, 650); // 140px north (outside range)
  game.update(DT, frame({ aimX: 960, aimY: 400, shove: true }));
  assert.equal(ev.log.filter((e) => e.type === 'shove').length, 1);
  assert.equal(front.hp, 55 - 18, 'front target takes 18 damage');
  assert.equal(behind.hp, 55, 'target behind is not hit');
  assert.equal(far.hp, 55, 'target out of range is not hit');
  assert.ok(front.knockVy < -100, 'front target knocked back');
  assert.ok(front.staggerTimer > 0.2, 'front target staggered');
  const y0 = front.y;
  step(game, 0.2, frame({ aimX: 960, aimY: 400 }));
  assert.ok(front.y < y0 - 8, 'knocked target physically displaced');
  // Cooldown blocks immediate re-shove.
  game.update(DT, frame({ aimX: 960, aimY: 400, shove: true }));
  assert.equal(ev.log.filter((e) => e.type === 'shove').length, 1, 'shove cooldown respected');
  step(game, 1.2, frame({ aimX: 960, aimY: 400 }));
  // Finish a weak target with the next shove.
  front.hp = 10;
  front.x = 960; front.y = p.y - 55;
  game.update(DT, frame({ aimX: 960, aimY: 400, shove: true }));
  assert.equal(ev.log.filter((e) => e.type === 'shove').length, 2);
  const kill = ev.log.find((e) => e.type === 'kill');
  assert.ok(kill && kill.payload.type === 'walker', 'shove can kill');
});

test('lure: clamps to range, draws nearby infected to the flare, expires after 6s, cooldown 14s', () => {
  const game = newRun();
  const ev = recordEvents(game, ['flare']);
  const p = game.player;
  // Aim far north beyond lureRange (430px): flare is clamped.
  p.angle = -Math.PI / 2;
  const [near] = game.debugSpawn('walker', 1, 900, 470); // north, within 340 of the clamped flare
  near.hp = 5000; near.maxHp = 5000; // keep it alive through squad fire to observe the lure
  game.update(DT, frame({ aimX: 960, aimY: 100, lure: true }));
  assert.equal(ev.log.filter((e) => e.type === 'flare').length, 1);
  assert.ok(game.flare, 'flare exists');
  const fl = game.flare;
  const distFromPlayer = Math.hypot(fl.x - p.x, fl.y - p.y);
  assert.ok(Math.abs(distFromPlayer - 430) < 1e-6, `flare clamped to lureRange (${distFromPlayer.toFixed(1)})`);
  assert.ok(Math.abs(fl.y - (p.y - 430)) < 1e-6);
  assert.equal(fl.radius, 340);
  assert.equal(fl.maxTime, 6);
  assert.ok(fl.timeLeft > 5.9 && fl.timeLeft <= 6, `fresh flare timeLeft ~6 (${fl.timeLeft})`);
  assert.equal(p.lureCharges, 0);
  assert.equal(p.lureCooldown, 14);
  // Cooldown blocks a second lure.
  game.update(DT, frame({ aimX: 960, aimY: 500, lure: true }));
  assert.equal(ev.log.filter((e) => e.type === 'flare').length, 1);
  // The nearby walker prefers the flare over the survivors.
  const tgt = game.chooseTarget(near);
  assert.equal(tgt.kind, 'flare');
  assert.equal(tgt.ref, game.flare);
  let sawFlareState = false;
  for (let i = 0; i < 100; i++) {
    game.update(DT, frame());
    if (near.state === 'flare' || near.state === 'hunt') sawFlareState = near.targetKind === 'flare' || sawFlareState;
  }
  assert.ok(sawFlareState, 'walker targets the flare');
  assert.equal(near.side, 'north', 'lured walker stays at the lure north of the wall');
  assert.ok(Math.hypot(near.x - fl.x, near.y - fl.y) < 80, 'walker converges on the flare');
  // Flare expires after 6s total.
  step(game, 4.2, frame());
  assert.equal(game.flare, null, 'flare expires after 6s');
  assert.equal(game.player.lureCharges, 0, 'charge not yet recharged');
  // Cooldown 14s from throw → charge returns.
  step(game, 14 - 5.2 + 0.2, frame());
  assert.equal(game.player.lureCharges, 1, 'lure charge recharged after cooldown');
  assert.equal(game.player.lureCooldown, 0);
  ev.stop();
});

test('orbital strike: warn → 1.25s delay → radial 190 dmg blast, kills fodder, wounds brute, respects radius & cooldown', () => {
  const game = newRun();
  const ev = recordEvents(game, ['strike_warn', 'strike_boom', 'hit', 'kill']);
  const p = game.player;
  p.angle = -Math.PI / 2;
  // Cluster at (960, 300): 4 walkers + 1 brute; plus one far walker outside radius.
  // (Squadmates stay active so no squad_lost timer runs during the 40s cooldown check; the
  //  blast's own damage is read from the hit event, which is > any squad hit.)
  const cluster = [];
  for (const [x, y] of [[930, 290], [990, 300], [960, 330], [940, 320]]) cluster.push(...game.debugSpawn('walker', 1, x, y));
  const [brute] = game.debugSpawn('brute', 1, 960, 300);
  const [far] = game.debugSpawn('walker', 1, 300, 200);
  // Inert far-north anchor (outside every squad range) keeps the wave from clearing
  // (and freezing time) during the 40s cooldown check.
  const anchor = game.debugSpawn('walker', 1, 60, 60)[0];
  anchor.demo = true;
  game.update(DT, frame({ aimX: 960, aimY: 300, strike: true }));
  assert.equal(ev.log.filter((e) => e.type === 'strike_warn').length, 1);
  assert.ok(game.strike && game.strike.active);
  assert.equal(game.strike.x, 960);
  assert.equal(game.strike.y, 300);
  assert.equal(game.strike.radius, 150, 'Round 2 strike radius 150');
  assert.equal(game.strike.delay, 1.25);
  assert.equal(p.strikeCooldown, 40, 'Round 2 strike cooldown 40s');
  // Second press while active does nothing.
  game.update(DT, frame({ aimX: 600, aimY: 300, strike: true }));
  assert.equal(ev.log.filter((e) => e.type === 'strike_warn').length, 1);
  // Record the brute's position at detonation (it keeps walking during the 1.25s delay → radial falloff).
  let bruteAtBoom = null;
  const offBoom = game.events.on('strike_boom', () => { bruteAtBoom = { x: brute.x, y: brute.y, dead: brute.dead }; });
  // Countdown: not yet detonated at 1.0s after warn; boom lands ~1.25s after warn.
  step(game, 1.0, frame());
  assert.equal(ev.log.filter((e) => e.type === 'strike_boom').length, 0, 'strike does not detonate early');
  stepUntil(game, (g) => g.strike === null, 0.4, frame());
  offBoom();
  const warn = ev.log.find((e) => e.type === 'strike_warn');
  const boom = ev.log.find((e) => e.type === 'strike_boom');
  assert.ok(boom, 'strike detonated');
  assert.ok(Math.abs((boom.at - warn.at) - 1.25) < 0.06, `strike delay ≈ 1.25s (${(boom.at - warn.at).toFixed(2)}s)`);
  assert.equal(boom.payload.radius, 150);
  // Fodder in radius is dead; brute took radial-falloff blast damage (114..190); far walker untouched.
  for (const w of cluster) assert.equal(w.dead, true, 'walkers inside blast radius die (190 dmg > 55 hp)');
  assert.ok(bruteAtBoom && !bruteAtBoom.dead, 'brute survived the blast');
  const bd = Math.hypot(bruteAtBoom.x - 960, bruteAtBoom.y - 300);
  assert.ok(bd < 150, `brute was inside the blast radius at detonation (d=${bd.toFixed(1)})`);
  const expectedDmg = 190 * (1 - 0.4 * (bd / 150));
  const bruteHits = ev.log.filter((e) => e.type === 'hit' && e.payload.infectedId === brute.id);
  const blastHit = bruteHits.find((h) => h.payload.damage > 100);
  assert.ok(blastHit, `brute took a blast hit (hits: ${bruteHits.map((h) => h.payload.damage.toFixed(1)).join(', ')})`);
  assert.ok(Math.abs(blastHit.payload.damage - expectedDmg) < 0.6, `brute blast damage ${blastHit.payload.damage.toFixed(1)} ≈ ${expectedDmg.toFixed(1)} (falloff at ${bd.toFixed(1)}px)`);
  assert.ok(blastHit.payload.heavy === true);
  assert.ok(brute.hp > 550, `brute (800 hp) wounded, not killed, by one strike (hp=${brute.hp.toFixed(1)})`);
  assert.equal(far.dead, false, 'target outside radius is untouched');
  assert.equal(far.hp, 55, 'far walker took no damage');
  const strikeKills = ev.log.filter((e) => e.type === 'kill' && e.payload.killedBy === 'strike');
  assert.ok(strikeKills.length >= 1 && strikeKills.every((k) => k.payload.type === 'walker'), 'blast kills are credited to the strike');
  assert.ok(brute.knockVy !== 0 || brute.knockVx !== 0, 'blast applies heavy knockback');
  // Cooldown blocks the next strike.
  game.update(DT, frame({ aimX: 960, aimY: 300, strike: true }));
  assert.equal(ev.log.filter((e) => e.type === 'strike_warn').length, 1, 'strike cooldown respected');
  // Isolate the 40s cooldown wait from combat damage so the run cannot end in defeat while time ticks.
  for (const s of [game.player, ...game.squad]) { s.hp = 1e6; s.maxHp = 1e6; }
  step(game, 40.2, frame());
  assert.equal(p.strikeCooldown, 0, 'strike recharged after 40s');
  ev.stop();
});

test('all 11 archetypes spawn via debugSpawn and can be killed through real player fire', () => {
  for (const type of Object.keys(ARCHETYPES)) {
    const game = newRun();
    const ev = recordEvents(game, ['hit', 'kill']);
    // Isolate the weapon-vs-archetype check from incoming damage (brute 800hp takes ~7s to burn down).
    game.player.hp = 1e6; game.player.maxHp = 1e6;
    const [inf] = game.debugSpawn(type, 1, 960, 660); // 130px north (south side)
    assert.equal(inf.type, type);
    assert.equal(inf.side, 'south');
    assert.equal(inf.maxHp, ARCHETYPES[type].hp);
    for (let i = 0; i < 320 && !inf.dead; i++) {
      const t = game.infected.find((x) => x.id === inf.id) || inf;
      game.update(DT, frame({ aimX: t.x, aimY: t.y, firing: true }));
    }
    const kills = ev.log.filter((e) => e.type === 'kill' && e.payload.id === inf.id);
    assert.equal(kills.length, 1, `${type} dies to sustained carbine fire (hp=${inf.hp})`);
    assert.equal(kills[0].payload.type, type);
    assert.ok(ev.log.some((e) => e.type === 'hit' && e.payload.infectedId === inf.id), `${type} took hits`);
    assert.ok(game.kills >= 1);
    assert.ok(game.corpses.some((c) => c.id === inf.id));
    assert.equal(findNonFinite(game).length, 0, `${type}: no NaN after kill`);
    ev.stop();
  }
});

test('wave 7 real scheduler spawns all 11 archetypes and 9 elites with GDD stat scaling', () => {
  const game = new Game();
  game.debugStartWave(6);
  // Survival harness: this test verifies the wave-7 spawn schedule, not balance (bot is un-upgraded).
  game.player.hp = 1e6; game.player.maxHp = 1e6;
  for (const s of game.squad) { s.hp = 1e6; s.maxHp = 1e6; }
  const seen = new Map();
  const eliteSamples = [];
  let guard = 0;
  while (game.pendingSpawns() > 0 && guard < 1800 && game.phase === 'playing') {
    game.update(DT, botInput(game));
    guard++;
    for (const inf of game.infected) {
      if (!seen.has(inf.id)) {
        seen.set(inf.id, { type: inf.type, elite: inf.isElite, hp: inf.maxHp, scale: inf.scale, specHp: ARCHETYPES[inf.type].hp, specScale: ARCHETYPES[inf.type].scale });
        if (inf.isElite) eliteSamples.push(inf.type);
      }
    }
  }
  assert.equal(game.pendingSpawns(), 0, 'all wave-7 spawns emitted');
  const total = seen.size;
  assert.ok(total >= 103, `scheduled 106 spawned (saw ${total})`);
  const types = new Set([...seen.values()].map((s) => s.type));
  for (const t of Object.keys(ARCHETYPES)) assert.ok(types.has(t), `wave 7 spawned ${t}`);
  const elites = [...seen.values()].filter((s) => s.elite);
  assert.equal(elites.length, 9, 'wave 7 has 9 elites');
  for (const e of elites) {
    assert.ok(Math.abs(e.hp - e.specHp * 1.6) < 0.01, `elite ${e.type} hp ×1.6 (${e.hp} vs ${e.specHp * 1.6})`);
    assert.ok(Math.abs(e.scale - e.specScale * 1.15) < 1e-6, `elite ${e.type} scale ×1.15`);
  }
  const brutes = [...seen.values()].filter((s) => s.type === 'brute');
  assert.equal(brutes.length, 3, 'wave 7 spawns 3 brutes');
  // No NaN in the middle of the flood.
  assert.equal(findNonFinite(game).length, 0);
});

test('wall: brute smashes a segment to breach; breach opens a gap for climbers; repair reseals at 25%', () => {
  const game = newRun();
  const ev = recordEvents(game, ['wall_hit', 'wall_break', 'wall_repaired', 'climb_start']);
  // Down the squad so the brute is not shot dead before it can demonstrate a breach.
  for (const s of game.squad) game.damageSurvivor(s, 999, null);
  // Stand far south but in line with segment 2 so the brute anchors on that segment.
  const seg = game.wall[2];
  const segCx = (seg.x0 + seg.x1) / 2;
  game.player.x = segCx; game.player.y = 1080;
  const [brute] = game.debugSpawn('brute', 1, segCx, 500);
  assert.equal(brute.side, 'north');
  const tBreak = stepUntil(game, (g) => seg.breached, 12, frame());
  assert.ok(tBreak > 0, `brute breaches segment 2 within 12s (t=${tBreak.toFixed(1)} hp=${seg.hp})`);
  assert.equal(seg.hp, 0);
  assert.equal(seg.breached, true);
  const hits = ev.log.filter((e) => e.type === 'wall_hit' && e.payload.segment === 2);
  assert.equal(hits.length, 4, '4 brute hits × 64 dmg break a 220hp segment');
  assert.ok(hits.every((h) => h.payload.heavy === true));
  assert.equal(ev.log.filter((e) => e.type === 'wall_break' && e.payload.segment === 2).length, 1);
  assert.ok(game.wallIntegrity < 1, 'wall integrity drops');
  // A climber near the breach walks straight through the gap (no climb_start).
  const [walker] = game.debugSpawn('walker', 1, (seg.x0 + seg.x1) / 2, 420);
  let walkerClimbed = false;
  let walkerCrossed = false;
  for (let i = 0; i < 80; i++) {
    game.update(DT, frame());
    if (walker.state === 'climb') walkerClimbed = true;
    if (walker.state === 'cross' && walker.crossViaGap) walkerCrossed = true;
    if (walker.side === 'south') break;
  }
  assert.equal(walkerClimbed, false, 'walker does not climb through the gap');
  assert.equal(walkerCrossed, true, 'walker crosses via the breach gap');
  assert.equal(walker.side, 'south', 'walker reaches the survivor side through the breach');
  // Player goes to the breached segment and repairs it: stays breached below 25%, reseals at 25%.
  const p = game.player;
  // Keep one inert (demo) infected far north so the wave does not "clear" into the upgrade screen,
  // and remove the pursuers that reached the yard.
  const anchor = game.debugSpawn('walker', 1, 300, 120)[0];
  anchor.demo = true;
  game.infected = [anchor];
  game._spawnQueue = []; game._spawnIndex = 0;
  // Move the downed squadmates away from the wall segment: a downed ally within 76px would
  // (correctly) take priority over wall repair.
  game.squad.forEach((s, i) => { s.x = 220 + i * 40; s.y = 1080; });
  p.x = (seg.x0 + seg.x1) / 2;
  p.y = WORLD.wallY + WORLD.wallH / 2 + 20;
  const evR = recordEvents(game, ['wall_repaired']);
  step(game, 1.0, frame({ interact: true })); // 32 hp/s → ~32hp
  assert.ok(seg.hp > 25 && seg.hp < 40, `repair rate 32 hp/s (hp=${seg.hp.toFixed(1)})`);
  assert.equal(seg.breached, true, 'still breached below 25% (55hp)');
  assert.equal(p.interact?.type, 'repair');
  assert.equal(evR.log.filter((e) => e.type === 'wall_repaired').length, 0);
  step(game, 0.8, frame({ interact: true })); // reaches 55 → reseals
  assert.equal(seg.breached, false, 'resealed once hp >= 25% maxHp');
  assert.equal(evR.log.filter((e) => e.type === 'wall_repaired').length, 1, 'wall_repaired emitted on reseal');
  // Keep holding E to full repair.
  stepUntil(game, () => seg.hp >= seg.maxHp - 1e-6, 8, frame({ interact: true }));
  assert.equal(seg.hp, seg.maxHp);
  assert.ok(evR.log.filter((e) => e.type === 'wall_repaired').length >= 2, 'wall_repaired emitted at full repair');
  ev.stop();
});

test('repair: hold E near a damaged segment, cancels on release/out-of-range, uses 32 hp/s', () => {
  const game = newRun();
  const ev = recordEvents(game, ['wall_repaired']);
  const seg = game.wall[0];
  game.damageWall(seg, 100, null);
  assert.equal(seg.hp, 120);
  assert.ok(game.wallIntegrity < 1);
  // Out of range: no repair.
  game.player.x = 900; game.player.y = 700;
  step(game, 0.5, frame({ interact: true }));
  assert.equal(seg.hp, 120);
  assert.equal(game.player.interact, null);
  // In range, south side.
  game.player.x = (seg.x0 + seg.x1) / 2;
  game.player.y = WORLD.wallY + 60;
  step(game, 1.0, frame({ interact: true }));
  assert.ok(Math.abs(seg.hp - 152) < 0.5, `repair 32 hp in 1s (hp=${seg.hp.toFixed(2)})`);
  assert.equal(game.player.interact.type, 'repair');
  assert.equal(game.player.interact.target, seg);
  assert.ok(game.player.interact.progress > 0.5 && game.player.interact.progress <= 1);
  // Release cancels.
  game.update(DT, frame({ interact: false }));
  assert.equal(game.player.interact, null);
  const hpAfter = seg.hp;
  step(game, 0.5, frame());
  assert.equal(seg.hp, hpAfter, 'no repair while E is not held');
  // Move out of range cancels.
  step(game, 0.5, frame({ interact: true }));
  game.player.x = seg.x1 + 300;
  game.update(DT, frame({ interact: true }));
  assert.equal(game.player.interact, null);
  // Full repair emits wall_repaired and recomputes integrity.
  game.player.x = (seg.x0 + seg.x1) / 2;
  stepUntil(game, () => seg.hp >= seg.maxHp - 1e-6, 8, frame({ interact: true }));
  assert.equal(seg.hp, seg.maxHp);
  assert.equal(ev.log.filter((e) => e.type === 'wall_repaired').length, 1);
  assert.equal(game.wallIntegrity, 1);
  ev.stop();
});

test('revive: hold E near a downed squadmate for 2.2s → active at 45% HP; release/move cancels; revive beats repair', () => {
  const game = newRun();
  const ev = recordEvents(game, ['squad_down', 'squad_revived', 'wall_repaired']);
  const p = game.player;
  const s = game.squad[0];
  game.damageSurvivor(s, 999, null);
  assert.equal(s.state, 'downed');
  // Teleport next to the downed squadmate (within 76px revive range).
  p.x = s.x + 20; p.y = s.y + 30;
  // Also damage the wall nearby to prove revive has priority over repair.
  const seg = game.wall[1];
  game.damageWall(seg, 80, null);
  step(game, 1.0, frame({ interact: true }));
  assert.equal(p.interact?.type, 'revive');
  assert.equal(p.interact.target, s);
  assert.ok(Math.abs(s.reviveProgress - 1.0 / 2.2) < 0.03, `revive progress ≈ 45% after 1s (${s.reviveProgress.toFixed(2)})`);
  assert.equal(s.state, 'downed');
  assert.equal(seg.hp, 140, 'wall not repaired while a revive is in progress');
  // Release E: revive progress resets.
  game.update(DT, frame({ interact: false }));
  assert.equal(s.reviveProgress, 0);
  assert.equal(p.interact, null);
  // Move away mid-revive: cancels.
  step(game, 0.8, frame({ interact: true }));
  assert.ok(s.reviveProgress > 0.3);
  p.x = s.x + 300;
  game.update(DT, frame({ interact: true }));
  assert.equal(s.reviveProgress, 0, 'moving away cancels revive');
  // Complete the revive.
  p.x = s.x + 20; p.y = s.y + 30;
  const t = stepUntil(game, (g) => s.state === 'active', 3, frame({ interact: true }));
  assert.ok(t > 0 && Math.abs(t - 2.2) < 0.12, `revive takes 2.2s (took ${t.toFixed(2)}s)`);
  assert.equal(ev.log.filter((e) => e.type === 'squad_revived').length, 1);
  assert.ok(Math.abs(s.hp - s.maxHp * 0.45) < 0.01, `revived at 45% HP (${s.hp})`);
  assert.equal(s.state, 'active');
  // Still holding E → now repairs the damaged wall (revive takes priority only while someone is downed).
  // Move into repair reach of the damaged segment (squad anchor is 100px from the wall, outside repairRange).
  p.x = (seg.x0 + seg.x1) / 2; p.y = WORLD.wallY + 60;
  step(game, 0.5, frame({ interact: true }));
  assert.equal(p.interact?.type, 'repair');
  assert.ok(seg.hp > 140, 'wall repair begins once no one is downed');
  ev.stop();
});

test('squad AI: fires at threats, runs dry and reloads, stops firing when downed, resumes after revive', () => {
  const game = newRun();
  const ev = recordEvents(game, ['shot', 'kill']);
  const han = game.squad[0]; // carbine, anchor 640
  // Spawn a tanky walker within Han's range but far from the player.
  const [inf] = game.debugSpawn('walker', 1, 640, 320);
  inf.hp = 600; inf.maxHp = 600;
  step(game, 4, frame());
  const squadShots = ev.log.filter((e) => e.type === 'shot' && e.payload.from === 'squad');
  assert.ok(squadShots.length > 0, 'squad fires at an in-range threat');
  assert.ok(inf.hp < 600, 'squad shots damage the target');
  assert.ok(han.weapon.ammo < han.weapon.mag, 'squad ammo is consumed');
  // Down Han: no more ammo use from Han while downed.
  game.damageSurvivor(han, 999, null);
  const ammoAtDown = han.weapon.ammo;
  const hanReloading = han.reloading;
  step(game, 3, frame());
  assert.equal(han.weapon.ammo, ammoAtDown, 'downed squadmate does not fire');
  assert.equal(han.state, 'downed');
  // Revive Han → can fire again.
  game.player.x = han.x + 15; game.player.y = han.y + 25;
  stepUntil(game, () => han.state === 'active', 3, frame({ interact: true }));
  assert.equal(han.state, 'active');
  assert.equal(han.reloading, false);
  step(game, 3.5, frame());
  assert.ok(han.weapon.ammo !== ammoAtDown || han.reloading || hanReloading, 'revived squadmate resumes combat duties');
  ev.stop();
});

test('Round 2 brute hyper-armor (real Game): light gunfire keeps 1.4s smash cadence; shove (heavy) cancels it; shove reach scales with body size', () => {
  // ---- Light fire while planted: cadence 1.4s, brute stays on anchor ----
  const game = newRun();
  const ev = recordEvents(game, ['wall_hit', 'wall_break']);
  for (const s of game.squad) game.damageSurvivor(s, 999, null); // isolate from squad fire
  game.squad.forEach((s, i) => { s.x = 220 + i * 30; s.y = 1080; });
  const p = game.player;
  p.x = 960; p.y = 600; p.angle = -Math.PI / 2;
  const [brute] = game.debugSpawn('brute', 1, 960, 486);
  const t1 = stepUntil(game, () => ev.log.some((e) => e.type === 'wall_hit'), 6, frame());
  assert.ok(t1 > 0, 'brute plants and lands its first hit');
  const anchorX = brute.x, anchorY = brute.y;
  const hp0 = brute.hp;
  // ~3.2s of steady light "carbine" hits (every 0.15s, with stagger + knockback, no heavyStagger flag).
  for (let i = 0; i < 64; i++) {
    if (i % 3 === 0) game._applyHit(brute, 24, { from: 'player', knockX: 0, knockY: -90, stagger: 0.12, heavy: false, hitX: brute.x, hitY: brute.y });
    game.update(DT, frame());
  }
  const hits = ev.log.filter((e) => e.type === 'wall_hit');
  assert.ok(hits.length >= 3, `planted brute keeps smashing under light fire (${hits.length} hits in ~3.2s)`);
  for (let i = 1; i < hits.length; i++) {
    const gap = hits[i].at - hits[i - 1].at;
    assert.ok(Math.abs(gap - 1.4) < 0.08, `smash cadence holds under light fire (${gap.toFixed(2)}s ≈ 1.4s)`);
  }
  assert.ok(Math.abs(brute.x - anchorX) < 6, `planted brute holds its anchor x under light fire (${(brute.x - anchorX).toFixed(2)}px)`);
  assert.ok(brute.hp < hp0, 'light fire still damages the brute normally');

  // ---- Heavy tool (shove): cancels the swing, and reach = shoveRange + radius*scale*0.75 reaches the planted brute ----
  const g2 = newRun();
  const ev2 = recordEvents(g2, ['wall_hit', 'shove', 'hit']);
  for (const s of g2.squad) g2.damageSurvivor(s, 999, null);
  g2.squad.forEach((s, i) => { s.x = 220 + i * 30; s.y = 1080; });
  const p2 = g2.player;
  p2.x = 960; p2.y = 600; p2.angle = -Math.PI / 2;
  const [b2] = g2.debugSpawn('brute', 1, 960, 486);
  stepUntil(g2, () => ev2.log.some((e) => e.type === 'wall_hit'), 6, frame());
  const dist = Math.hypot(b2.x - p2.x, b2.y - p2.y);
  assert.ok(dist > PLAYER.shoveRange && dist < PLAYER.shoveRange + 28 * 1.75 * 0.75, `planted brute center is beyond base shoveRange but inside body-scaled reach (d=${dist.toFixed(1)})`);
  const hitsBefore = ev2.log.filter((e) => e.type === 'wall_hit').length;
  const hpBefore = b2.hp;
  g2.update(DT, frame({ shove: true, aimX: 960, aimY: 300 }));
  assert.equal(ev2.log.filter((e) => e.type === 'shove').length, 1);
  assert.ok(Math.abs((hpBefore - b2.hp) - PLAYER.shoveDamage) < 1e-6, 'shove damages the planted brute (18)');
  assert.equal(b2.state, 'stagger', 'heavy shove cancels the smash (stagger state)');
  assert.equal(b2.heavyStagger, false, 'heavyStagger flag consumed');
  step(g2, 1.2, frame());
  assert.equal(ev2.log.filter((e) => e.type === 'wall_hit').length, hitsBefore, 'no wall impact for 1.2s after the heavy shove (cadence reset)');
  stepUntil(g2, () => ev2.log.filter((e) => e.type === 'wall_hit').length > hitsBefore, 3, frame());
  assert.ok(ev2.log.filter((e) => e.type === 'wall_hit').length > hitsBefore, 'brute re-plants and resumes smashing after the shove');

  // ---- Small bodies at the same distance are not reached ----
  const g3 = newRun();
  for (const s of g3.squad) g3.damageSurvivor(s, 999, null);
  const p3 = g3.player;
  p3.x = 960; p3.y = 600; p3.angle = -Math.PI / 2;
  const [w3] = g3.debugSpawn('walker', 1, 960, 496); // 104px away
  w3.staggerTimer = 5;
  g3.update(DT, frame({ shove: true, aimX: 960, aimY: 300 }));
  assert.equal(w3.hp, 55, 'walker at 104px (reach 92.5px) is outside shove reach');
});

test('Round 2 squad nerf: squad damage ×0.42 overall and ×0.45 more vs brutes; squad cadence is slow', () => {
  const game = newRun();
  const [w] = game.debugSpawn('walker', 1, 700, 300);
  const [b] = game.debugSpawn('brute', 1, 760, 300);
  w.hp = 500; w.maxHp = 500; b.hp = 500; b.maxHp = 500;
  game._applyHit(w, 100, { from: 'squad', hitX: w.x, hitY: w.y });
  assert.ok(Math.abs(w.hp - (500 - 42)) < 1e-6, `squad damage vs walker = 100 × 0.42 (hp=${w.hp})`);
  game._applyHit(b, 100, { from: 'squad', hitX: b.x, hitY: b.y });
  assert.ok(Math.abs(b.hp - (500 - 18.9)) < 1e-6, `squad damage vs brute = 100 × 0.42 × 0.45 (hp=${b.hp})`);
  // Player damage is not scaled.
  game._applyHit(w, 100, { from: 'player', hitX: w.x, hitY: w.y });
  assert.ok(Math.abs(w.hp - (500 - 42 - 100)) < 1e-6, 'player damage unscaled');
});

test('targeting: stalkers hunt the player and prefer downed squadmates; brutes ignore lures; others follow lures', () => {
  const game = newRun();
  const stalker = game.debugSpawn('stalker', 1, 960, 400)[0];
  assert.equal(game.chooseTarget(stalker).kind, 'survivor');
  assert.equal(game.chooseTarget(stalker).ref, game.player);
  // Down a squadmate within 400px of the stalker → stalker prefers the downed body.
  const s = game.squad[1];
  s.x = 960; s.y = 620;
  game.damageSurvivor(s, 999, null);
  const t = game.chooseTarget(stalker);
  assert.equal(t.kind, 'downed');
  assert.equal(t.ref, s);
  // Flare: brute ignores, walker obeys.
  game.flare = { x: 960, y: 300, radius: 340, timeLeft: 5, maxTime: 6 };
  const brute = game.debugSpawn('brute', 1, 960, 320)[0];
  const walker = game.debugSpawn('walker', 1, 960, 320)[0];
  assert.notEqual(game.chooseTarget(brute).kind, 'flare', 'brute ignores lure');
  assert.equal(game.chooseTarget(walker).kind, 'flare', 'walker follows lure');
  // Flare expires → back to survivors.
  game.flare.timeLeft = 0;
  assert.notEqual(game.chooseTarget(walker).kind, 'flare');
  // Squadmates are never hit by the player's hitscan: firing at a squadmate hits nothing.
  const g2 = newRun();
  const ev = recordEvents(g2, ['hit', 'kill']);
  const sq = g2.squad[0];
  g2.player.x = sq.x; g2.player.y = sq.y + 120;
  for (let i = 0; i < 12; i++) g2.update(DT, frame({ aimX: sq.x, aimY: sq.y, firing: true }));
  assert.equal(ev.log.filter((e) => e.type === 'hit').length, 0, 'player bullets do not hit squadmates');
  assert.equal(sq.hp, sq.maxHp);
  ev.stop();
});

test('elite damage: elite infected deal ×1.25 damage (via wave-scheduled elites)', () => {
  const game = new Game();
  game.debugStartWave(3); // wave 4 introduces elites
  let elite = null;
  for (let i = 0; i < 500 && !elite; i++) {
    game.update(DT, botInput(game));
    elite = game.infected.find((inf) => inf.isElite && !inf.dead);
  }
  assert.ok(elite, 'an elite spawned in wave 4');
  // Isolate: clear other infected and freeze the elite in place next to the player.
  game.infected = [elite];
  game._spawnQueue = []; game._spawnIndex = 0;
  game.player.x = 960; game.player.y = 900; game.player.invuln = 0;
  // Place the elite on the south side next to the player in a clean hunt state.
  elite.x = 960; elite.y = 870; elite.hp = 9999; elite.maxHp = 9999;
  elite.side = 'south'; elite.state = 'hunt'; elite.staggerTimer = 0; elite.attackCd = 0; elite.windup = 0;
  elite.crossing = false; elite.crossViaGap = false; elite.crossInterrupted = false; elite.climbInterrupted = false;
  elite.climbStarted = false; elite.climbTimer = 0; elite.pressTimer = 0; elite.knockVx = 0; elite.knockVy = 0;
  const hp0 = game.player.hp;
  const ev = recordEvents(game, ['player_hurt', 'infected_attack']);
  stepUntil(game, () => ev.log.some((e) => e.type === 'player_hurt'), 6, frame());
  const hurt = ev.log.find((e) => e.type === 'player_hurt');
  assert.ok(hurt, 'elite landed a hit');
  const baseDmg = ARCHETYPES[elite.type].damage;
  assert.ok(Math.abs((hp0 - hurt.payload.hp) - baseDmg * 1.25) < 0.01, `elite damage ${(hp0 - hurt.payload.hp).toFixed(2)} = ${baseDmg} × 1.25`);
  ev.stop();
});
