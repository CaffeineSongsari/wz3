// Shared helpers for WZ-3 QA unit tests (Node built-in test runner; no browser deps).
import { Game } from '../../src/game/game.js';
import { angleDiff } from '../../src/core/math.js';

export const DT = 0.05; // 20 Hz fixed step (<= MAX_DT 0.05)

/** Build an input frame; edge flags default false. */
export function frame(partial = {}) {
  return {
    moveX: 0, moveY: 0, aimX: NaN, aimY: NaN, firing: false, sprint: false,
    interact: false, shove: false, reload: false, lure: false, strike: false,
    weaponSlot: null,
    ...partial,
  };
}

/** Aim world position from player toward a world point. */
export function aimAt(game, x, y) {
  return { aimX: x, aimY: y };
}

/** Advance the game by `seconds` with a constant input (or a function of step index). */
export function step(game, seconds, input = {}, dt = DT) {
  const n = Math.max(1, Math.round(seconds / dt));
  let last;
  for (let i = 0; i < n; i++) {
    const inp = typeof input === 'function' ? input(i, game) : input;
    game.update(dt, inp);
    last = inp;
    if (game.phase !== 'playing' && game.phase !== 'menu') break;
  }
  return last;
}

/** Advance until predicate(game) is true or timeout seconds elapse. Returns elapsed seconds or -1. */
export function stepUntil(game, predicate, maxSeconds, input = {}, dt = DT) {
  const n = Math.ceil(maxSeconds / dt);
  for (let i = 0; i < n; i++) {
    const inp = typeof input === 'function' ? input(i, game) : input;
    game.update(dt, inp);
    if (predicate(game)) return (i + 1) * dt;
    if (game.phase !== 'playing') return predicate(game) ? (i + 1) * dt : -1;
  }
  return -1;
}

/** New Game started into wave 1 (index 0). */
export function newRun(seed) {
  const game = new Game(seed);
  game.startRun();
  return game;
}

/** Record all events emitted on the bus. */
export function recordEvents(game, types = null) {
  const log = [];
  const offs = [];
  const list = types || [
    'run_start', 'wave_start', 'wave_clear', 'upgrade_offer', 'upgrade_chosen',
    'shot', 'dryfire', 'reload_start', 'reload_end', 'weapon_switch', 'hit', 'kill',
    'infected_attack', 'player_hurt', 'shove', 'climb_start', 'wall_hit', 'wall_break',
    'wall_repaired', 'squad_down', 'squad_revived', 'squad_dead', 'flare', 'strike_warn',
    'strike_boom', 'subtitle', 'pause', 'resume', 'victory', 'defeat',
  ];
  for (const t of list) {
    offs.push(game.events.on(t, (payload) => log.push({ type: t, payload, at: game.time, phase: game.phase })));
  }
  return { log, stop: () => offs.forEach((off) => off()) };
}

/** Recursively assert all numeric fields in an object graph are finite. */
export function findNonFinite(root, maxDepth = 4) {
  const bad = [];
  const seen = new Set();
  const walk = (v, path, depth) => {
    if (bad.length > 20 || depth > maxDepth) return;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) bad.push(`${path}=${v}`);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) walk(v[i], `${path}[${i}]`, depth + 1);
    } else {
      for (const k of Object.keys(v)) {
        if (k === 'spec' || k === 'rig' || k === 'body' || k === 'events' || k === 'weapon') continue;
        walk(v[k], `${path}.${k}`, depth + 1);
      }
    }
  };
  walk(root, 'game', 0);
  return bad;
}

/** Snapshot core simulation state into a plain JSON-serializable object (excludes ids). */
export function snapshot(game) {
  const r = (n) => Math.round(n * 1e4) / 1e4;
  return {
    phase: game.phase,
    time: r(game.time),
    waveIndex: game.waveIndex,
    waveElapsed: r(game.waveElapsed),
    kills: game.kills,
    score: game.score,
    wallIntegrity: r(game.wallIntegrity),
    enemiesRemaining: game.enemiesRemaining,
    aliveCount: game.aliveCount,
    player: { x: r(game.player.x), y: r(game.player.y), hp: r(game.player.hp), angle: r(game.player.angle), weapon: game.player.weaponIndex },
    squad: game.squad.map((s) => ({ x: r(s.x), y: r(s.y), hp: r(s.hp), state: s.state })),
    wall: game.wall.map((s) => ({ hp: r(s.hp), maxHp: r(s.maxHp), breached: s.breached })),
    infected: game.infected.map((i) => ({ type: i.type, x: r(i.x), y: r(i.y), hp: r(i.hp), state: i.state, side: i.side })),
  };
}

const UPGRADE_PRIORITY = ['carbine', 'plating', 'medical', 'repair', 'orbital', 'lure', 'fortify', 'shove', 'medic_squad', 'supply', 'shotgun', 'stalker_breaker'];
const botState = new WeakMap();

/**
 * Deterministic auto-aiming player bot used by logic tests and full-run simulations.
 * Mirrors the "accurate" profile of tools/qa-difficulty.mjs (perfect aim, shotgun up close,
 * lure/strike/shove, revive/repair when safe, dodge when crowded). Works with the Round 2
 * 5 rad/s aim turn rate + 0.2 s weapon-switch lockout because it only fires when aligned.
 */
export function botInput(game, opts = {}) {
  const p = game.player;
  const useLure = opts.lure !== false;
  const useStrike = opts.strike !== false;
  const useShove = opts.shove !== false;
  const useShotgun = opts.shotgun !== false;
  let st = botState.get(game);
  if (!st) { st = { target: null, pickedAt: -999 }; botState.set(game, st); }
  // Choose nearest live infected that is a threat; prefer south-side, brutes, climbers/smashers.
  if (!st.target || st.target.dead || st.target.hp <= 0 || !game.infected.includes(st.target) || game.time - st.pickedAt > 1.5) {
    let best = null, bs = Infinity;
    for (const inf of game.infected) {
      if (!inf || inf.dead || inf.hp <= 0) continue;
      const d = Math.hypot(inf.x - p.x, inf.y - p.y);
      const priority = d - (inf.side === 'south' ? 260 : 0) - (inf.isBrute ? 120 : 0) - (inf.state === 'climb' || inf.state === 'smash' ? 80 : 0);
      if (priority < bs) { bs = priority; best = inf; }
    }
    st.target = best; st.pickedAt = game.time;
  }
  const target = st.target;
  const inp = frame({ aimX: p.x + Math.cos(p.angle) * 160, aimY: p.y + Math.sin(p.angle) * 160 });
  if (!target) return inp;

  const dx = target.x - p.x, dy = target.y - p.y;
  const d = Math.hypot(dx, dy) || 1;
  const a = Math.atan2(dy, dx);
  inp.aimX = p.x + Math.cos(a) * d;
  inp.aimY = p.y + Math.sin(a) * d;

  // Weapon choice (switch lockout is handled by Game; only fire when aligned).
  if (useShotgun) {
    const wantShotgun = d < 290 && target.hp > 42 && target.state !== 'climb' && target.state !== 'smash';
    if (wantShotgun && p.weaponId !== 'shotgun') inp.weaponSlot = 2;
    else if (!wantShotgun && p.weaponId !== 'carbine') inp.weaponSlot = 1;
  }
  // Fire only when the (slowly turning) body is aligned with the target.
  if (Math.abs(angleDiff(p.angle, a)) < 0.13) inp.firing = true;

  const w = p.weapons[p.weaponIndex];
  if (w.ammo === 0 && !p.reloading) inp.reload = true;

  // Abilities.
  const near = game.infected.filter((i) => i && !i.dead && i.side === 'south');
  if (useShove && near.some((i) => Math.hypot(i.x - p.x, i.y - p.y) < 68)) inp.shove = true;
  if (useLure && game.flare == null && p.lureCharges > 0 && p.lureCooldown <= 0) {
    let bx = 0, by = 0, bn = 0;
    for (const inf of game.infected) {
      if (inf && !inf.dead && inf.side === 'north' && inf.y > 230 && inf.y < 490) { bx += inf.x; by += inf.y; bn++; }
    }
    if (bn >= 4) { inp.lure = true; inp.aimX = bx / bn; inp.aimY = by / bn; inp.firing = false; }
  }
  if (useStrike && game.strike == null && p.strikeCooldown <= 0) {
    let bestC = null, bestN = 0;
    for (const inf of game.infected) {
      if (!inf || inf.dead) continue;
      let n = 0;
      for (const o of game.infected) { if (o && !o.dead && Math.hypot(o.x - inf.x, o.y - inf.y) <= 140) n += o.isBrute ? 3 : 1; }
      if (n > bestN) { bestN = n; bestC = inf; }
    }
    if (bestC && bestN >= 5) { inp.strike = true; inp.aimX = bestC.x; inp.aimY = bestC.y; inp.firing = false; }
  }

  // Movement: revive a downed squadmate when safe, else repair a damaged wall, else dodge close south threats.
  if (opts.revive !== false) {
    const downed = game.squad.find((s) => s.state === 'downed' && s.downedTimer > 1.5);
    if (downed) {
      const threat = game.infected.some((i) => i && !i.dead && Math.hypot(i.x - p.x, i.y - p.y) < 170);
      const ddx = downed.x - p.x, ddy = downed.y - p.y, dd = Math.hypot(ddx, ddy);
      if (!threat) {
        if (dd > 58) {
          if (Math.abs(ddx) > 18) inp.moveX = Math.sign(ddx);
          if (Math.abs(ddy) > 18) inp.moveY = Math.sign(ddy);
          if (Math.abs(ddx) > 18 && Math.abs(ddy) > 18) { inp.moveX *= 0.707; inp.moveY *= 0.707; }
          inp.sprint = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
        } else {
          inp.interact = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
        }
      }
    } else if (opts.repair !== false) {
      const damaged = game.wall.filter((s) => s.hp < s.maxHp * 0.55).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
      if (damaged) {
        const cx = (damaged.x0 + damaged.x1) / 2, ty = 598;
        const ddx = cx - p.x, ddy = ty - p.y, dd = Math.hypot(ddx, ddy);
        const threat = game.infected.some((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 190);
        if (!threat && !(target && Math.hypot(target.x - p.x, target.y - p.y) < 260)) {
          if (dd > 26) {
            if (Math.abs(ddx) > 14) inp.moveX = Math.sign(ddx);
            if (Math.abs(ddy) > 14) inp.moveY = Math.sign(ddy);
            inp.sprint = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
          } else { inp.interact = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false; }
        }
      }
    }
  }
  if (!inp.interact) {
    const close = game.infected.find((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 110);
    if (close) {
      const ddx = p.x - close.x, ddy = p.y - close.y;
      inp.moveX = Math.abs(ddx) > 10 ? Math.sign(ddx) : (p.x < 960 ? 1 : -1);
      inp.moveY = p.y < 760 ? 0.6 : (Math.abs(ddy) > 10 ? Math.sign(ddy) : 0.2);
      if (p.x < 260) inp.moveX = 1; if (p.x > 1660) inp.moveX = -1;
      inp.sprint = true;
    }
  }
  return inp;
}

/** Drive a full run with the bot: picks upgrades by priority (or opts.picks). Returns summary. */
export function runBot(seed = undefined, opts = {}) {
  const game = seed === undefined ? new Game() : new Game(seed);
  const events = recordEvents(game);
  game.startRun();
  const waveStats = [];
  let cur = { wave: 1, start: 0, killsStart: 0, downs: 0, breaks: 0, wallHits: 0, maxAlive: 0, minPlayerHp: game.player.hp };
  const onDown = game.events.on('squad_down', () => { cur.downs++; });
  const onBreak = game.events.on('wall_break', () => { cur.breaks++; });
  const onWallHit = game.events.on('wall_hit', () => { cur.wallHits++; });
  const pickOrder = opts.picks || null;
  let guard = 0;
  const maxSeconds = opts.maxSeconds || 1500;
  const dt = opts.dt || DT;
  while (game.phase !== 'victory' && game.phase !== 'defeat' && guard * dt < maxSeconds) {
    if (game.phase === 'upgrade') {
      waveStats.push({ ...cur, clearTime: game.time - cur.start, time: game.time });
      const choices = game.upgradeChoices.map((u) => u.id);
      const want = pickOrder ? (pickOrder.find((id) => choices.includes(id)) || choices[0]) : (UPGRADE_PRIORITY.find((id) => choices.includes(id)) || choices[0]);
      game.chooseUpgrade(want);
      cur = { wave: game.waveIndex + 2, start: game.time, killsStart: game.kills, downs: 0, breaks: 0, wallHits: 0, maxAlive: 0, minPlayerHp: game.player.hp };
      guard++;
      continue;
    }
    const inp = botInput(game, opts);
    game.update(dt, inp);
    cur.maxAlive = Math.max(cur.maxAlive, game.aliveCount);
    cur.minPlayerHp = Math.min(cur.minPlayerHp, game.player.hp);
    guard++;
  }
  if (game.phase === 'victory' || game.phase === 'defeat') {
    waveStats.push({ ...cur, clearTime: game.time - cur.start, time: game.time, end: game.phase });
  }
  onDown(); onBreak(); onWallHit(); events.stop();
  return {
    game, result: game.result, phase: game.phase, time: game.time, kills: game.kills, score: game.score,
    wallIntegrity: game.wallIntegrity, wall: game.wall.map((s) => ({ hp: s.hp, maxHp: s.maxHp, breached: s.breached, hits: s.hits })),
    squad: game.squad.map((s) => ({ state: s.state, hp: s.hp, maxHp: s.maxHp })),
    player: { hp: game.player.hp, maxHp: game.player.maxHp, weapons: game.player.weapons.map((w) => ({ id: w.id, mag: w.mag, damage: w.damage, pellets: w.pellets })) },
    upgradePicks: game.upgradePicks.slice(), waveStats, log: events.log, upgrades: game.upgradePicks.slice(),
  };
}
