// Full 7-wave run in real Chrome driven by an in-page auto-bot that fires REAL DOM input events
// (mousemove/mousedown/keydown) through Input → Game → Renderer → Audio → UI (no game.update shortcuts).
// Usage: node tests/e2e/qa-fullrun.mjs [--max-seconds=N] [--profile=accurate|casual]
import fs from 'node:fs';
import path from 'node:path';
import {
  TMP, ensureDirs, startServer, launchBrowser, diagnostics, createChecks, waitReady, waitPhase, sleep, shot,
} from './lib.mjs';

ensureDirs();
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2] || true] : [a, true]; }));
const maxSeconds = Number(args['max-seconds'] || 620);
const profile = String(args.profile || 'accurate');
const server = await startServer(Number(process.env.WZ3_QA_PORT || 4185));
const browser = await launchBrowser();
const { check, summary } = createChecks('fullrun: ');

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const diag = diagnostics(page);
const cdp = await context.newCDPSession(page);
await cdp.send('HeapProfiler.enable');
await page.goto(server.url, { waitUntil: 'load' });
await waitReady(page);
await sleep(400);
// Real button click to start (user gesture → audio unlock).
await page.locator('#btn-start').click();
await waitPhase(page, 'playing');
await sleep(250);

// ---------------------------------------------------------------------------
// In-page bot (real DOM events only)
// ---------------------------------------------------------------------------
function installBot(opts) {
  const Z = window.__WZ3;
  const game = Z.game;
  const canvas = document.getElementById('game-canvas');
  const cam = Z.renderer.camera;
  const VW = window.innerWidth, VH = window.innerHeight;
  const PRIORITY = ['carbine', 'plating', 'medical', 'repair', 'orbital', 'lure', 'fortify', 'shove', 'medic_squad', 'supply', 'shotgun', 'stalker_breaker'];
  const PROFILES = {
    accurate: { aimErr: 0, reaction: 0, shotgun: true, abilities: true, shove: true, revive: true, repair: true, weaponSwitch: true, fireArc: 0.09, priority: PRIORITY },
    casual: { aimErr: 0.12, reaction: 0.6, shotgun: false, abilities: false, shove: false, revive: false, repair: false, weaponSwitch: false, fireArc: 0.09, priority: null },
  };
  const prof = PROFILES[opts.profile] || PROFILES.accurate;
  const keyFor = (code) => ({ KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyE: 'e', KeyQ: 'q', KeyR: 'r', KeyF: 'f', Space: ' ', ShiftLeft: 'Shift', Digit1: '1', Digit2: '2', Digit3: '3' }[code] || code);
  const keysDown = new Set();
  const taps = new Map();
  function setKey(code, down) {
    if (down && !keysDown.has(code)) {
      keysDown.add(code);
      window.dispatchEvent(new KeyboardEvent('keydown', { code, key: keyFor(code), bubbles: true, cancelable: true }));
    } else if (!down && keysDown.has(code)) {
      keysDown.delete(code);
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key: keyFor(code), bubbles: true, cancelable: true }));
    }
  }
  function tap(code) {
    const now = performance.now();
    if (now - (taps.get(code) || -1e9) < 160) return;
    taps.set(code, now);
    setKey(code, true);
    setTimeout(() => setKey(code, false), 35);
  }
  let mouseDown = false;
  let lastCx = 720, lastCy = 400;
  function moveMouse(cx, cy) {
    lastCx = Math.max(1, Math.min(VW - 1, cx)); lastCy = Math.max(1, Math.min(VH - 1, cy));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: lastCx, clientY: lastCy, bubbles: true }));
  }
  function setFire(down) {
    if (down === mouseDown) return;
    mouseDown = down;
    if (down) canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: lastCx, clientY: lastCy, bubbles: true, cancelable: true }));
    else window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: lastCx, clientY: lastCy, bubbles: true }));
  }
  function toClient(wx, wy) {
    const c = cam.worldToClient ? cam.worldToClient(wx, wy) : cam.worldToScreen(wx, wy);
    return { x: c.x, y: c.y };
  }
  const bot = {
    running: true, done: false, startedAt: performance.now(), profile: opts.profile,
    events: {}, waves: [], killsBy: {}, stats: { maxAlive: 0, maxBreached: 0, minHp: game.player.hp, maxCorpses: 0, ticks: 0, abilityTaps: { lure: 0, strike: 0, shove: 0, reload: 0, weapon: 0 }, playerShots: 0, playerHits: 0 },
    cur: { wave: 1, waveStart: 0, downs: 0, deads: 0, revives: 0, breaks: 0, wallHits: 0, maxAlive: 0, minHp: game.player.hp, hurt: 0 },
    result: null, timeline: [],
  };
  window.__botRun = bot;
  const on = (t, fn) => game.events.on(t, (p) => { bot.events[t] = (bot.events[t] || 0) + 1; fn && fn(p); });
  on('wave_start', (p) => { bot.cur.wave = p.wave; bot.cur.waveStart = game.time; bot.cur.downs = 0; bot.cur.deads = 0; bot.cur.revives = 0; bot.cur.breaks = 0; bot.cur.wallHits = 0; bot.cur.hurt = 0; bot.cur.maxAlive = 0; bot.cur.minHp = game.player.hp; bot.timeline.push({ t: +game.time.toFixed(1), ev: 'wave_start', wave: p.wave }); });
  on('wave_clear', (p) => {
    bot.waves.push({
      wave: p.wave, clearTime: +(game.time - bot.cur.waveStart).toFixed(1), at: +game.time.toFixed(1), bonus: p.bonus,
      downs: bot.cur.downs, deads: bot.cur.deads, revives: bot.cur.revives, wallBreaks: bot.cur.breaks, wallHits: bot.cur.wallHits, hurt: bot.cur.hurt, maxAlive: bot.cur.maxAlive, minPlayerHp: Math.round(bot.cur.minHp),
      wallIntegrity: +(game.wall.reduce((a, s) => a + s.hp, 0) / game.wall.reduce((a, s) => a + s.maxHp, 0)).toFixed(3),
      wall: game.wall.map((s) => Math.round(s.hp)), wallMax: game.wall.map((s) => Math.round(s.maxHp)),
      squad: game.squad.map((s) => s.state + ':' + Math.round(s.hp)), kills: game.kills, score: game.score, upgrades: game.upgradePicks.slice(),
    });
    bot.timeline.push({ t: +game.time.toFixed(1), ev: 'wave_clear', wave: p.wave });
  });
  on('upgrade_offer', (p) => bot.timeline.push({ t: +game.time.toFixed(1), ev: 'upgrade_offer', choices: (p.choices || []).map((c) => c.id) }));
  on('upgrade_chosen', (p) => bot.timeline.push({ t: +game.time.toFixed(1), ev: 'upgrade_chosen', id: p.upgrade && p.upgrade.id }));
  on('squad_down', () => { bot.cur.downs++; });
  on('squad_dead', () => { bot.cur.deads++; });
  on('squad_revived', () => { bot.cur.revives++; });
  on('wall_break', (p) => { bot.cur.breaks++; bot.timeline.push({ t: +game.time.toFixed(1), ev: 'wall_break', seg: p.segment }); });
  on('wall_hit', () => { bot.cur.wallHits++; });
  on('player_hurt', () => { bot.cur.hurt++; });
  on('shot', (p) => { if (p.from === 'player') bot.stats.playerShots++; });
  on('hit', (p) => { bot.stats.playerHits++; });
  on('kill', (p) => { bot.killsBy[p.killedBy] = (bot.killsBy[p.killedBy] || 0) + 1; });
  on('victory', () => { bot.timeline.push({ t: +game.time.toFixed(1), ev: 'victory' }); });
  on('defeat', (p) => { bot.timeline.push({ t: +game.time.toFixed(1), ev: 'defeat', reason: p.reason }); });

  let target = null, targetPickedAt = -999, aimJitter = 0, aimJitterAt = -999;
  let lastChoices = null, pickAt = 0;
  const rnd = (() => { let a = 987654321; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
  const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };

  function releaseAll() {
    for (const k of [...keysDown]) setKey(k, false);
    setFire(false);
  }

  function finish() {
    if (bot.done) return;
    bot.done = true; bot.running = false;
    releaseAll();
    clearInterval(timer);
    const st = game.result ? game.result.stats : null;
    bot.result = {
      outcome: game.phase, reason: game.result?.reason || null, stats: st || null,
      time: +game.time.toFixed(1), kills: game.kills, score: game.score, killsBy: bot.killsBy,
      wall: game.wall.map((s) => ({ hp: Math.round(s.hp), maxHp: Math.round(s.maxHp), breached: s.breached, hits: s.hits })),
      wallIntegrity: +game.wallIntegrity.toFixed(3), squad: game.squad.map((s) => ({ id: s.id, state: s.state, hp: Math.round(s.hp), maxHp: s.maxHp })),
      player: { hp: Math.round(game.player.hp), maxHp: game.player.maxHp, weapons: game.player.weapons.map((w) => ({ id: w.id, mag: w.mag, damage: +w.damage.toFixed(2), pellets: w.pellets, reload: +w.reload.toFixed(3) })) },
      upgrades: game.upgradePicks.slice(), wallBreaks: bot.events.wall_break || 0, wallHits: bot.events.wall_hit || 0, squadDowns: bot.events.squad_down || 0, squadDeaths: bot.events.squad_dead || 0, squadRevives: bot.events.squad_revived || 0,
      playerHurt: bot.events.player_hurt || 0, infectedAttack: bot.events.infected_attack || 0,
      realSeconds: +((performance.now() - bot.startedAt) / 1000).toFixed(1),
    };
    bot.timeline.push({ t: +game.time.toFixed(1), ev: 'bot_done', outcome: game.phase });
  }

  function tick() {
    if (!bot.running) return;
    bot.stats.ticks++;
    const ph = game.phase;
    if (ph === 'victory' || ph === 'defeat') { finish(); return; }
    if (ph === 'upgrade') {
      releaseAll();
      const ids = game.upgradeChoices.map((u) => u.id);
      if (ids.length && (lastChoices !== ids || performance.now() - pickAt > 1200)) {
        lastChoices = ids; pickAt = performance.now();
        let idx = 0;
        if (prof.priority) { const want = prof.priority.find((id) => ids.includes(id)); idx = want ? ids.indexOf(want) : 0; }
        tap('Digit' + (idx + 1));
      }
      return;
    }
    if (ph !== 'playing') return;
    const p = game.player;
    bot.stats.maxAlive = Math.max(bot.stats.maxAlive, game.aliveCount);
    bot.cur.maxAlive = Math.max(bot.cur.maxAlive, game.aliveCount);
    bot.stats.minHp = Math.min(bot.stats.minHp, p.hp);
    bot.cur.minHp = Math.min(bot.cur.minHp, p.hp);
    bot.stats.maxBreached = Math.max(bot.stats.maxBreached, game.wall.filter((s) => s.breached).length);
    bot.stats.maxCorpses = Math.max(bot.stats.maxCorpses, game.corpses.length);

    // ---- target selection: nearest/urgent living infected ----
    if (game.time - targetPickedAt >= prof.reaction || !target || target.dead || target.hp <= 0 || !game.infected.includes(target)) {
      let best = null, bs = Infinity;
      for (const inf of game.infected) {
        if (!inf || inf.dead || inf.hp <= 0) continue;
        const d = Math.hypot(inf.x - p.x, inf.y - p.y);
        const score = d - (inf.side === 'south' ? 260 : 0) - (inf.isBrute ? 120 : 0) - (inf.state === 'climb' || inf.state === 'smash' ? 80 : 0);
        if (score < bs) { bs = score; best = inf; }
      }
      target = best; targetPickedAt = game.time;
    }
    const wantKeys = new Set();
    let wantFire = false;
    let cursorWorld = null;
    let targetOnScreen = false;
    if (target) {
      if (game.time - aimJitterAt >= 0.35) { aimJitter = prof.aimErr > 0 ? (rnd() * 2 - 1) * prof.aimErr : 0; aimJitterAt = game.time; }
      const dx = target.x - p.x, dy = target.y - p.y;
      const dist = Math.hypot(dx, dy) || 1;
      const a = Math.atan2(dy, dx) + aimJitter;
      cursorWorld = { x: p.x + Math.cos(a) * dist, y: p.y + Math.sin(a) * dist };
      const tc = toClient(cursorWorld.x, cursorWorld.y);
      targetOnScreen = tc.x > 6 && tc.x < VW - 6 && tc.y > 6 && tc.y < VH - 6;
      if (prof.weaponSwitch) {
        const wantShotgun = prof.shotgun && dist < 290 && target.hp > 42 && target.state !== 'climb' && target.state !== 'smash';
        if (wantShotgun && p.weaponId !== 'shotgun') { tap('Digit2'); bot.stats.abilityTaps.weapon++; }
        else if (!wantShotgun && p.weaponId !== 'carbine') { tap('Digit1'); bot.stats.abilityTaps.weapon++; }
      }
      if (prof.reaction < 0.3) wantFire = targetOnScreen && Math.abs(angDiff(p.angle, a)) < prof.fireArc;
      else wantFire = targetOnScreen;
      const w = p.weapons[p.weaponIndex];
      if (opts.profile !== 'casual' && w.ammo === 0 && !p.reloading) { tap('KeyR'); bot.stats.abilityTaps.reload++; }
    }
    // ---- abilities ----
    if (prof.abilities && target) {
      if (prof.shove && game.infected.some((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 68)) { tap('Space'); bot.stats.abilityTaps.shove++; }
      if (game.flare == null && p.lureCharges > 0 && p.lureCooldown <= 0) {
        let bx = 0, by = 0, bn = 0;
        for (const inf of game.infected) { if (inf && !inf.dead && inf.side === 'north' && inf.y > 230 && inf.y < 490) { bx += inf.x; by += inf.y; bn++; } }
        if (bn >= 4) { cursorWorld = { x: bx / bn, y: by / bn }; wantFire = false; tap('KeyQ'); bot.stats.abilityTaps.lure++; }
      }
      if (game.strike == null && p.strikeCooldown <= 0) {
        let bestC = null, bestN = 0;
        for (const inf of game.infected) {
          if (!inf || inf.dead) continue;
          let n = 0;
          for (const o of game.infected) { if (o && !o.dead && Math.hypot(o.x - inf.x, o.y - inf.y) <= 140) n += o.isBrute ? 3 : 1; }
          if (n > bestN) { bestN = n; bestC = inf; }
        }
        if (bestC && bestN >= 5) { cursorWorld = { x: bestC.x, y: bestC.y }; wantFire = false; tap('KeyF'); bot.stats.abilityTaps.strike++; }
      }
    }
    // ---- movement: revive > repair > dodge > staging near the wall ----
    let moving = false;
    if (prof.revive) {
      const downed = game.squad.find((s) => s.state === 'downed' && s.downedTimer > 1.5);
      if (downed) {
        const threat = game.infected.some((i) => i && !i.dead && Math.hypot(i.x - p.x, i.y - p.y) < 170);
        const dx = downed.x - p.x, dy = downed.y - p.y, dd = Math.hypot(dx, dy);
        if (!threat) {
          if (dd > 58) {
            if (Math.abs(dx) > 18) wantKeys.add(dx > 0 ? 'KeyD' : 'KeyA');
            if (Math.abs(dy) > 18) wantKeys.add(dy > 0 ? 'KeyS' : 'KeyW');
            wantKeys.add('ShiftLeft'); wantFire = false; moving = true;
          } else { wantKeys.add('KeyE'); wantFire = false; moving = true; }
        }
      } else if (prof.repair) {
        const damaged = game.wall.filter((s) => s.hp < s.maxHp * 0.55).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
        if (damaged) {
          const cx = (damaged.x0 + damaged.x1) / 2, ty = 600;
          const dx = cx - p.x, dy = ty - p.y, dd = Math.hypot(dx, dy);
          const threat = game.infected.some((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 190);
          if (!threat && !(target && Math.hypot(target.x - p.x, target.y - p.y) < 260)) {
            if (dd > 26) {
              if (Math.abs(dx) > 14) wantKeys.add(dx > 0 ? 'KeyD' : 'KeyA');
              if (Math.abs(dy) > 14) wantKeys.add(dy > 0 ? 'KeyS' : 'KeyW');
              wantKeys.add('ShiftLeft'); wantFire = false; moving = true;
            } else { wantKeys.add('KeyE'); wantFire = false; moving = true; }
          }
        }
      }
    }
    if (!moving) {
      const close = game.infected.find((i) => i && !i.dead && i.side === 'south' && Math.hypot(i.x - p.x, i.y - p.y) < 112);
      if (close) {
        const dx = p.x - close.x, dy = p.y - close.y;
        if (Math.abs(dx) > 10) wantKeys.add(dx > 0 ? 'KeyD' : 'KeyA'); else wantKeys.add(p.x < 960 ? 'KeyD' : 'KeyA');
        if (p.y < 760) wantKeys.add('KeyS'); else if (Math.abs(dy) > 10) wantKeys.add(dy > 0 ? 'KeyS' : 'KeyW');
        if (p.x < 280) { wantKeys.delete('KeyA'); wantKeys.add('KeyD'); }
        if (p.x > 1640) { wantKeys.delete('KeyD'); wantKeys.add('KeyA'); }
        wantKeys.add('ShiftLeft'); moving = true;
      }
    }
    if (!moving) {
      // Staging: hold the line just behind the wall, shifting toward the thickest cluster of infected.
      let sx = 0, sy = 0, sn = 0;
      for (const inf of game.infected) { if (inf && !inf.dead && inf.side === 'north' && inf.y > 150) { sx += inf.x; sy += inf.y; sn++; } }
      let stageX = 960;
      if (sn > 0) stageX = Math.max(380, Math.min(1540, sx / sn));
      // If someone is climbing/crossing right above the staging spot, slide away.
      const climber = game.infected.find((i) => i && !i.dead && i.side === 'north' && (i.state === 'climb' || i.state === 'cross') && Math.abs(i.x - stageX) < 90);
      if (climber) stageX = climber.x < stageX ? stageX + 230 : stageX - 230;
      stageX = Math.max(300, Math.min(1620, stageX));
      const stageY = 622;
      const dx = stageX - p.x, dy = stageY - p.y;
      if (Math.abs(dx) > 26) wantKeys.add(dx > 0 ? 'KeyD' : 'KeyA');
      if (Math.abs(dy) > 16) wantKeys.add(dy > 0 ? 'KeyS' : 'KeyW');
      if (wantKeys.size) wantKeys.add('ShiftLeft');
    }
    // Apply movement keys (W/A/S/D/Shift/E only — never disturb tap keys).
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'KeyE']) setKey(code, wantKeys.has(code));
    // Cursor + fire. If the target is off-screen, push the cursor toward it so the camera lookahead pans.
    if (cursorWorld) { const c = toClient(cursorWorld.x, cursorWorld.y); moveMouse(c.x, c.y); }
    else moveMouse(VW * 0.5, VH * 0.28);
    setFire(wantFire);
  }
  const timer = setInterval(tick, 16);
  tick();
}

await page.evaluate(installBot, { profile });

// Poll until done or timeout (real time).
const t0 = Date.now();
let lastLog = 0;
while (Date.now() - t0 < maxSeconds * 1000) {
  const st = await page.evaluate(() => {
    const b = window.__botRun; const g = window.__WZ3.game;
    return { done: b.done, phase: g.phase, time: +g.time.toFixed(1), wave: g.waveIndex + 1, alive: g.aliveCount, kills: g.kills, wall: Math.round(g.wallIntegrity * 100), hp: Math.round(g.player.hp), px: Math.round(g.player.x), py: Math.round(g.player.y), sq: g.squad.map((s) => s.state[0]).join(''), waves: b.waves.length, shots: b.stats.playerShots, killsBy: b.killsBy };
  });
  if (Date.now() - lastLog > 20000) { lastLog = Date.now(); console.log(`[bot ${((Date.now() - t0) / 1000).toFixed(0)}s real]`, JSON.stringify(st)); }
  if (st.done) break;
  if (st.phase === 'victory' || st.phase === 'defeat') { await sleep(300); break; }
  await sleep(500);
}

const bot = await page.evaluate(() => ({ done: window.__botRun.done, result: window.__botRun.result, waves: window.__botRun.waves, stats: window.__botRun.stats, events: window.__botRun.events, timeline: window.__botRun.timeline, killsBy: window.__botRun.killsBy }));
await sleep(400);
await shot(page, path.join(TMP, 'shots', `fullrun-${profile}-result.png`));
let heap = null;
try { await cdp.send('HeapProfiler.collectGarbage'); heap = await cdp.send('Runtime.getHeapUsage'); } catch { /* ignore */ }

check(`fullrun(${profile}): bot reached a terminal phase (victory/defeat)`, !!bot.result, { phase: bot.done, waves: bot.waves.length });
if (bot.result) {
  const r = bot.result;
  const kb = r.killsBy || {};
  const squadShare = (kb.squad || 0) / Math.max(1, r.kills);
  check(`fullrun(${profile}): result is victory`, r.outcome === 'victory', { outcome: r.outcome, reason: r.reason });
  check(`fullrun(${profile}): all 7 waves cleared, 6 upgrades, 388 kills (Round 2)`, (r.stats?.wavesCleared === 7) && r.upgrades.length === 6 && r.kills === 388, { waves: r.stats?.wavesCleared, picks: r.upgrades, kills: r.kills });
  check(`fullrun(${profile}): run length within Round 2 target 330–430 s`, r.time >= 330 && r.time <= 430, r.time);
  check(`fullrun(${profile}): rank recorded (S/A/B/C) & stats complete`, ['S', 'A', 'B', 'C'].includes(r.stats?.rank) && typeof r.stats?.score === 'number' && typeof r.stats?.wallIntegrity === 'number', r.stats);
  check(`fullrun(${profile}): S gate respected (S only if index≥90, wall≥0.90, no squad deaths)`, r.stats?.rank !== 'S' || (r.stats.rankIndex >= 90 && r.stats.wallIntegrity >= 0.9 && (r.stats.squadLiving ?? 3) === 3), { rank: r.stats?.rank, idx: r.stats?.rankIndex, wall: r.stats?.wallIntegrity, living: r.stats?.squadLiving });
  check(`fullrun(${profile}): player actually fired through real DOM events`, bot.stats.playerShots > 100 && (kb.player || 0) + (kb.strike || 0) > 0, { shots: bot.stats.playerShots, killsBy: kb });
  check(`fullrun(${profile}): squad is support, not carry (kill share ≤ 25%)`, squadShare <= 0.25, { squadShare: +(squadShare * 100).toFixed(1), killsBy: kb });
  check(`fullrun(${profile}): wall pressure — wave 3 brute lands ≥1 wall hit; ≥1 segment breached across the run`, (bot.waves[2]?.wallHits || 0) >= 1 && r.wallBreaks >= 1, { w3: bot.waves[2] && { hits: bot.waves[2].wallHits, breaks: bot.waves[2].wallBreaks }, totalHits: r.wallHits, totalBreaks: r.wallBreaks });
  check(`fullrun(${profile}): zero console errors/warnings/page errors during full run`, diag.clean(), diag.summary());
  check(`fullrun(${profile}): no NaN in final state`, await page.evaluate(() => {
    const g = window.__WZ3.game; const nums = [g.time, g.wallIntegrity, g.player.hp, g.player.x, g.player.y, ...g.wall.map((s) => s.hp), ...g.squad.map((s) => s.hp)];
    return nums.every((n) => Number.isFinite(n));
  }));
}

const out = { profile, bot, diag: diag.summary(), clean: diag.clean(), heapMB: heap ? +(heap.usedSize / 1048576).toFixed(2) : null, realSeconds: +((Date.now() - t0) / 1000).toFixed(1) };
fs.writeFileSync(path.join(TMP, `fullrun-${profile}.json`), JSON.stringify(out, null, 2));
console.log('\n=== FULLRUN RESULT ===');
if (bot.result) {
  const r = bot.result;
  console.log(`outcome=${r.outcome} reason=${r.reason} time=${r.time}s real=${r.realSeconds}s kills=${r.kills} (${JSON.stringify(r.killsBy)}) shots=${bot.stats.playerShots} score=${r.score} rank=${r.stats?.rank} idx=${r.stats?.rankIndex} wall=${Math.round(r.wallIntegrity * 100)}% breaks=${r.wallBreaks} wallHits=${r.wallHits} downs=${r.squadDowns} deaths=${r.squadDeaths} revives=${r.squadRevives} hurt=${r.playerHurt} picks=${r.upgrades.join(',')} heap=${out.heapMB}MB`);
  for (const w of bot.waves) console.log(`  W${w.wave} clear=${w.clearTime}s at=${w.at}s maxAlive=${w.maxAlive} downs=${w.downs} revives=${w.revives} breaks=${w.wallBreaks} wallHits=${w.wallHits} hurt=${w.hurt} minHp=${w.minPlayerHp} wall=${Math.round(w.wallIntegrity * 100)}% [${w.wall.join('/')}] squad=${w.squad.join(' ')}`);
}
const s = summary();
console.log(`\n=== FULLRUN SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) { for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra).slice(0, 300) : ''); process.exitCode = 1; }
await context.close();
await browser.close();
await server.stop();
