// QA difficulty profiler (Node, headless simulation): runs several player-skill profiles across seeds.
// Usage: node tools/qa-difficulty.mjs [--json]
// Read-only: does not modify game/config. Used for tuning evidence in docs/QA_REPORT.md.
import { Game } from '../src/game/game.js';
import { ARCHETYPES, WAVES, PLAYER } from '../src/game/config.js';

const DT = 0.05;

function frame(p = {}) {
  return { moveX: 0, moveY: 0, aimX: NaN, aimY: NaN, firing: false, sprint: false, interact: false, shove: false, reload: false, lure: false, strike: false, weaponSlot: null, ...p };
}

function angleTo(p, x, y) { return Math.atan2(y - p.y, x - p.x); }
function angDiff(a, b) { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }

/** Profiles: aimErr = max aim offset (rad), reaction = retarget interval (s), abilities/shotgun/revive toggles. */
export const PROFILES = {
  accurate: { aimErr: 0, reaction: 0, shotgun: true, abilities: true, shove: true, revive: true, repair: true, weaponSwitch: true, label: 'Perfect aim + all tools + revive/repair' },
  good: { aimErr: 0.045, reaction: 0.25, shotgun: true, abilities: true, shove: true, revive: false, repair: false, weaponSwitch: true, label: 'Good human: small aim error, 0.25s reaction, abilities' },
  average: { aimErr: 0.09, reaction: 0.45, shotgun: false, abilities: true, shove: false, revive: false, repair: false, weaponSwitch: false, label: 'Average: carbine only, noticeable aim error, slow reactions' },
  casual: { aimErr: 0.14, reaction: 0.65, shotgun: false, abilities: false, shove: false, revive: false, repair: false, weaponSwitch: false, label: 'Casual: carbine hold-fire, no abilities, sloppy aim' },
  late: { aimErr: 0.12, reaction: 0.5, shotgun: false, abilities: false, shove: false, revive: false, repair: false, weaponSwitch: false, onlySouth: true, label: 'Lazy: only shoots infected that already crossed the wall, sloppy aim' },
  idle: { aimErr: 0, reaction: 999, shotgun: false, abilities: false, shove: false, revive: false, repair: false, weaponSwitch: false, idle: true, label: 'No player input (squad only)' },
};

const UPGRADE_PRIORITY = ['carbine', 'plating', 'medical', 'repair', 'orbital', 'lure', 'fortify', 'shove', 'medic_squad', 'supply', 'shotgun', 'stalker_breaker'];

export function runProfile(profileName, seed = undefined, opts = {}) {
  const prof = { ...PROFILES[profileName], ...(opts.override || {}) };
  const game = seed === undefined ? new Game() : new Game(seed);
  const log = [];
  const live = { downs: 0, deads: 0, revives: 0, breaks: 0, wallHits: 0, hurt: 0 };
  for (const t of ['wave_start', 'wave_clear', 'upgrade_offer', 'upgrade_chosen', 'squad_down', 'squad_dead', 'squad_revived', 'wall_break', 'wall_hit', 'wall_repaired', 'kill', 'victory', 'defeat', 'player_hurt', 'shot', 'flare', 'strike_boom', 'shove']) {
    game.events.on(t, (payload) => {
      log.push({ t, payload, at: game.time });
      if (t === 'squad_down') live.downs++;
      else if (t === 'squad_dead') live.deads++;
      else if (t === 'squad_revived') live.revives++;
      else if (t === 'wall_break') live.breaks++;
      else if (t === 'wall_hit') live.wallHits++;
      else if (t === 'player_hurt') live.hurt++;
    });
  }
  const wallSnap = () => ({
    wallIntegrity: +(game.wall.reduce((a, s) => a + s.hp, 0) / Math.max(1, game.wall.reduce((a, s) => a + s.maxHp, 0))).toFixed(3),
    wall: game.wall.map((s) => Math.round(s.hp)),
    wallMax: game.wall.map((s) => Math.round(s.maxHp)),
    breachedSegs: game.wall.filter((s) => s.breached).length,
  });
  const waveRow = (extra = {}) => ({
    ...cur, ...extra, ...wallSnap(),
    downs: live.downs, deads: live.deads, revives: live.revives, wallBreaks: live.breaks, wallHits: live.wallHits, hurt: live.hurt,
    minSegPct: +(cur.minSegPct ?? 1).toFixed(3),
    clearTime: +(game.time - cur.start).toFixed(1), at: +game.time.toFixed(1),
  });
  game.startRun();
  let target = null, targetPickedAt = -999, aimJitter = 0, aimJitterAt = -999;
  let waves = [];
  let cur = { wave: 1, start: 0, maxAlive: 0, minPlayerHp: game.player.hp, maxBreached: 0, minSegPct: 1 };
  let guard = 0;
  const maxSeconds = opts.maxSeconds || 1200;
  const rand = (() => { let a = (seed ?? 12345) >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();

  while (game.phase !== 'victory' && game.phase !== 'defeat' && guard * DT < maxSeconds) {
    if (game.phase === 'upgrade') {
      waves.push(waveRow({ choices: game.upgradeChoices.map((u) => u.id) }));
      const ids = game.upgradeChoices.map((u) => u.id);
      let pick = ids[0];
      if (profileName !== 'casual') pick = UPGRADE_PRIORITY.find((id) => ids.includes(id)) || ids[0];
      game.chooseUpgrade(pick);
      live.downs = 0; live.deads = 0; live.revives = 0; live.breaks = 0; live.wallHits = 0; live.hurt = 0;
      cur = { wave: game.waveIndex + 2, start: game.time, maxAlive: 0, minPlayerHp: game.player.hp, maxBreached: 0, minSegPct: 1 };
      guard++;
      continue;
    }
    const p = game.player;
    const inp = frame();
    if (!prof.idle) {
      // Target selection with reaction delay.
      if (game.time - targetPickedAt >= prof.reaction || !target || target.dead || target.hp <= 0 || !game.infected.includes(target)) {
        let best = null, bs = Infinity;
        for (const inf of game.infected) {
          if (!inf || inf.dead || inf.hp <= 0) continue;
          if (prof.onlySouth && inf.side !== 'south') continue;
          const d = Math.hypot(inf.x - p.x, inf.y - p.y);
          const score = d - (inf.side === 'south' ? 260 : 0) - (inf.isBrute ? 120 : 0) - (inf.state === 'climb' || inf.state === 'smash' ? 80 : 0);
          if (score < bs) { bs = score; best = inf; }
        }
        target = best; targetPickedAt = game.time;
      }
      if (target) {
        // Aim error: stable offset for 0.35s (models human tracking wobble).
        if (game.time - aimJitterAt >= 0.35) {
          aimJitter = prof.aimErr > 0 ? (rand() * 2 - 1) * prof.aimErr : 0;
          aimJitterAt = game.time;
        }
        const d = Math.hypot(target.x - p.x, target.y - p.y);
        const a = angleTo(p, target.x, target.y) + aimJitter;
        inp.aimX = p.x + Math.cos(a) * d;
        inp.aimY = p.y + Math.sin(a) * d;
        // Weapon choice.
        if (prof.weaponSwitch) {
          const wantShotgun = prof.shotgun && d < 290 && target.hp > 42 && target.state !== 'climb' && target.state !== 'smash';
          if (wantShotgun && p.weaponId !== 'shotgun') inp.weaponSlot = 2;
          else if (!wantShotgun && p.weaponId !== 'carbine') inp.weaponSlot = 1;
        }
        // Fire when aligned (accurate/good) or whenever target exists (casual spray).
        if (prof.reaction < 0.3) {
          if (Math.abs(angDiff(p.angle, a)) < 0.13) inp.firing = true;
        } else inp.firing = true;
        // Reload micro (accurate/good).
        if (profileName !== 'casual' && p.weapons[p.weaponIndex].ammo === 0 && !p.reloading) inp.reload = true;
      }
      // Abilities.
      if (prof.abilities && target) {
        const near = game.infected.filter((i) => i && !i.dead && i.side === 'south');
        if (prof.shove && near.some((i) => Math.hypot(i.x - p.x, i.y - p.y) < 68)) inp.shove = true;
        if (game.flare == null && p.lureCharges > 0 && p.lureCooldown <= 0) {
          let bx = 0, by = 0, bn = 0;
          for (const inf of game.infected) { if (inf && !inf.dead && inf.side === 'north' && inf.y > 230 && inf.y < 490) { bx += inf.x; by += inf.y; bn++; } }
          if (bn >= 4) { inp.lure = true; inp.aimX = bx / bn; inp.aimY = by / bn; inp.firing = false; }
        }
        if (game.strike == null && p.strikeCooldown <= 0) {
          let bestC = null, bestN = 0;
          for (const inf of game.infected) {
            if (!inf || inf.dead) continue;
            let n = 0;
            for (const o of game.infected) { if (o && !o.dead && Math.hypot(o.x - inf.x, o.y - inf.y) <= 140) n += o.isBrute ? 3 : 1; }
            if (n > bestN) { bestN = n; bestC = inf; }
          }
          if (bestC && bestN >= 5) { inp.strike = true; inp.aimX = bestC.x; inp.aimY = bestC.y; inp.firing = false; }
        }
      }
      // Movement: revive downed squadmate when safe (accurate only), else dodge close south threats.
      if (prof.revive) {
        const downed = game.squad.find((s) => s.state === 'downed' && s.downedTimer > 1.5);
        if (downed) {
          const threat = game.infected.some((i) => i && !i.dead && Math.hypot(i.x - p.x, i.y - p.y) < 170);
          const dx = downed.x - p.x, dy = downed.y - p.y;
          const dd = Math.hypot(dx, dy);
          if (!threat) {
            if (dd > 58) {
              if (Math.abs(dx) > 18) inp.moveX = Math.sign(dx);
              if (Math.abs(dy) > 18) inp.moveY = Math.sign(dy);
              if (Math.abs(dx) > 18 && Math.abs(dy) > 18) { inp.moveX *= 0.707; inp.moveY *= 0.707; }
              inp.sprint = true;
              inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
            } else {
              inp.interact = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
            }
          }
        } else if (prof.repair) {
          const damaged = game.wall.filter((s) => s.hp < s.maxHp * 0.55).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
          if (damaged) {
            const cx = (damaged.x0 + damaged.x1) / 2, ty = 598;
            const dx = cx - p.x, dy = ty - p.y, dd = Math.hypot(dx, dy);
            const threat = game.infected.some((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 190);
            if (!threat && !(target && Math.hypot(target.x - p.x, target.y - p.y) < 260)) {
              if (dd > 26) {
                if (Math.abs(dx) > 14) inp.moveX = Math.sign(dx);
                if (Math.abs(dy) > 14) inp.moveY = Math.sign(dy);
                inp.sprint = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false;
              } else { inp.interact = true; inp.firing = false; inp.shove = false; inp.lure = false; inp.strike = false; }
            }
          }
        }
      }
      if (!inp.interact && prof.reaction < 0.3) {
        const close = game.infected.find((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 110);
        if (close) {
          const dx = p.x - close.x, dy = p.y - close.y;
          inp.moveX = Math.abs(dx) > 10 ? Math.sign(dx) : (p.x < 960 ? 1 : -1);
          inp.moveY = p.y < 760 ? 0.6 : (Math.abs(dy) > 10 ? Math.sign(dy) : 0.2);
          if (p.x < 260) inp.moveX = 1; if (p.x > 1660) inp.moveX = -1;
          inp.sprint = true;
        }
      }
    }
    game.update(DT, inp);
    cur.maxAlive = Math.max(cur.maxAlive, game.aliveCount);
    cur.minPlayerHp = Math.min(cur.minPlayerHp, game.player.hp);
    cur.maxBreached = Math.max(cur.maxBreached, game.wall.filter((s) => s.breached).length);
    for (const s of game.wall) { const pct = s.hp / Math.max(1, s.maxHp); if (pct < cur.minSegPct) cur.minSegPct = pct; }
    guard++;
  }
  if (game.phase === 'victory' || game.phase === 'defeat') {
    waves.push(waveRow({ end: game.phase, reason: game.result?.reason || null }));
  }
  const stats = game.result ? game.result.stats : null;
  const counts = {};
  for (const e of log) counts[e.t] = (counts[e.t] || 0) + 1;
  const killsBy = {};
  for (const e of log) if (e.t === 'kill') killsBy[e.payload.killedBy] = (killsBy[e.payload.killedBy] || 0) + 1;
  return {
    profile: profileName, seed: seed ?? 'default', outcome: game.phase, reason: game.result?.reason || null,
    time: +game.time.toFixed(1), waveReached: game.waveIndex + 1, wavesCleared: game.wavesCleared, kills: game.kills, score: game.score,
    rank: stats?.rank || null, rankIndex: stats?.rankIndex ?? null, wallIntegrity: +(stats?.wallIntegrity ?? game.wallIntegrity).toFixed(3),
    squadAlive: game.squad.filter((s) => s.state === 'active').length, squadDead: game.squad.filter((s) => s.state === 'dead').length,
    playerHp: Math.round(game.player.hp), playerMaxHp: game.player.maxHp,
    wallBreaks: counts.wall_break || 0, wallHits: counts.wall_hit || 0, squadDowns: counts.squad_down || 0, squadDeaths: counts.squad_dead || 0, squadRevives: counts.squad_revived || 0,
    playerHurtEvents: counts.player_hurt || 0, killsBy, upgrades: game.upgradePicks.slice(), waves,
    wall: game.wall.map((s) => ({ hp: Math.round(s.hp), maxHp: Math.round(s.maxHp), breached: s.breached, hits: s.hits })),
    label: prof.label,
  };
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('tools/qa-difficulty.mjs');
if (isMain) {
  const seeds = [undefined, 1, 2, 3, 4];
  const out = {};
  for (const prof of ['accurate', 'good', 'average', 'casual', 'late', 'idle']) {
    out[prof] = [];
    for (const seed of seeds) {
      const r = runProfile(prof, seed);
      out[prof].push(r);
    }
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    for (const [prof, rows] of Object.entries(out)) {
      const wins = rows.filter((r) => r.outcome === 'victory').length;
      const avg = (k) => (rows.reduce((a, r) => a + (r[k] ?? 0), 0) / rows.length).toFixed(1);
      console.log(`\n== ${prof} (${rows[0].label}) — wins ${wins}/${rows.length}, avg time ${avg('time')}s, avg rankIndex ${avg('rankIndex')}, avg wallBreaks ${avg('wallBreaks')}, avg wallHits ${avg('wallHits')}, avg squadDowns ${avg('squadDowns')}, avg playerHurt ${avg('playerHurtEvents')}`);
      for (const r of rows) {
        console.log(`  seed=${String(r.seed).padEnd(7)} ${r.outcome.padEnd(7)} ${String(r.reason || '').padEnd(11)} wave=${r.waveReached} t=${r.time}s kills=${r.kills} rank=${r.rank || '-'} idx=${r.rankIndex} wall=${Math.round(r.wallIntegrity * 100)}% hp=${r.playerHp}/${r.playerMaxHp} sq=${r.squadAlive}a/${r.squadDead}d downs=${r.squadDowns} revives=${r.squadRevives} breaks=${r.wallBreaks} wallHits=${r.wallHits} hurt=${r.playerHurtEvents} killsBy=${JSON.stringify(r.killsBy)} picks=${r.upgrades.join(',')}`);
      }
    }
  }
}
