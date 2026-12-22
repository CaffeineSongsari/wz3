// WZ-3 independent browser E2E QA — real Chrome (Playwright), real page, real input events.
// Usage: node tests/e2e/qa-e2e.mjs   (starts its own static server on port 4185 unless WZ3_URL is set)
import path from 'node:path';
import fs from 'node:fs';
import {
  ROOT, TMP, ensureDirs, startServer, launchBrowser, diagnostics, createChecks,
  waitFor, waitPhase, waitReady, gameState, elementInfo, sleep, shot,
} from './lib.mjs';

ensureDirs();
const SHOTS = path.join(TMP, 'shots');
const PORT = Number(process.env.WZ3_QA_PORT || 4185);
const server = await startServer(PORT);
const browser = await launchBrowser();
const { check, eq, summary } = createChecks();

const EXTERNAL_RE = /^https?:\/\//i;

async function newPage(viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const diag = diagnostics(page);
  return { context, page, diag };
}

async function loadTitle(page) {
  await page.goto(server.url, { waitUntil: 'load' });
  await waitReady(page);
  await sleep(250);
}

async function worldToClient(page, wx, wy) {
  return page.evaluate(([x, y]) => {
    const c = window.__WZ3.renderer.camera;
    const p = c.worldToClient ? c.worldToClient(x, y) : c.worldToScreen(x, y);
    return { x: p.x, y: p.y };
  }, [wx, wy]);
}

/** Aim the real mouse at a live world-space target each tick while holding LMB. */
async function mouseFireAt(page, getTarget, durationMs, { click = true } = {}) {
  const t0 = Date.now();
  let down = false;
  while (Date.now() - t0 < durationMs) {
    const target = await page.evaluate(getTarget);
    if (!target) break;
    const c = await worldToClient(page, target.x, target.y);
    const x = Math.max(2, Math.min(1437, c.x));
    const y = Math.max(2, Math.min(897, c.y));
    await page.mouse.move(x, y);
    if (!down) { await page.mouse.down(); down = true; }
    await sleep(55);
  }
  if (down) await page.mouse.up();
}

// ============================================================================
// 1) Boot, zero-network, title, fonts, diorama
// ============================================================================
{
  const { context, page, diag } = await newPage({ width: 1440, height: 900 });
  await loadTitle(page);

  check('boot: __WZ3 exposes game/renderer/input/audio/ui and ready=true', await page.evaluate(() => {
    const z = window.__WZ3;
    return !!(z && z.ready && z.game && z.renderer && z.input && z.audio && z.ui);
  }));
  check('boot: no console errors/warnings/page errors/failed requests (initial load)', diag.clean(), diag.summary());

  const reqInfo = await page.evaluate(() => ({
    resources: performance.getEntriesByType('resource').map((r) => r.name),
    fonts: [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, status: f.status })),
    fontsStatus: document.fonts.status,
    barlow: document.fonts.check('700 40px "Barlow Condensed"'),
    plex: document.fonts.check('400 14px "IBM Plex Mono"'),
    origin: location.origin,
  }));
  check('network: all resource requests same-origin', reqInfo.resources.every((u) => u.startsWith(reqInfo.origin) || u.startsWith('data:') || u.startsWith('blob:')), reqInfo.resources.filter((u) => !u.startsWith(reqInfo.origin)));
  check('network: zero external requests captured by Playwright', diag.external.length === 0, diag.external);
  check('network: no failed or 4xx/5xx requests', diag.failed.length === 0 && diag.httpErrors.length === 0, { failed: diag.failed, http: diag.httpErrors });
  check('fonts: document.fonts loaded', reqInfo.fontsStatus === 'loaded');
  check('fonts: Barlow Condensed 700 + IBM Plex Mono 400 available', reqInfo.barlow && reqInfo.plex, reqInfo.fonts);
  check('network: WOFF2 font files actually fetched (Barlow + Plex Mono)', diag.requests.filter((u) => u.endsWith('.woff2')).length >= 2, diag.requests.filter((u) => u.endsWith('.woff2')));
  check('network: no fetch/XHR/WebSocket runtime calls', await page.evaluate(async () => {
    // Inspect resource timing for fetch/xhr types (resource entries have initiatorType).
    const bad = performance.getEntriesByType('resource').filter((r) => ['fetch', 'xmlhttprequest', 'websocket', 'eventsource'].includes(r.initiatorType));
    return bad.length === 0;
  }));

  // Title content.
  const titleText = await page.locator('#screen-title').innerText();
  check('title: Korean logo 잔열 present', titleText.includes('잔열'));
  check('title: RESIDUAL HEAT present', titleText.includes('RESIDUAL HEAT'));
  check('title: WZ-3 present', titleText.includes('WZ-3'));
  check('title: tagline present', titleText.includes('벽 너머는, 그들 것이다.'));
  check('title: lore lines present', titleText.includes('마지막 방벽') && titleText.includes('네 명의 열'));
  check('title: start button visible & labeled 방어 시작', await page.locator('#btn-start').isVisible() && (await page.locator('#btn-start').innerText()).includes('방어 시작'));
  check('title: how-to button visible', await page.locator('#btn-howto').isVisible());
  const st0 = await gameState(page);
  check('title: game in menu phase with 26 demo infected north of wall', st0.phase === 'menu' && st0.infected.length === 26 && st0.infected.every((i) => i.side === 'north' && i.y < 540), st0.infected.length);
  // Live diorama: menuTime advances and the rendered frame changes over time (compare clipped screenshots).
  const clip = { x: 760, y: 200, width: 520, height: 420 };
  const dioramaA = await page.screenshot({ clip });
  const t1 = await page.evaluate(() => window.__WZ3.game.menuTime);
  await sleep(700);
  const dioramaB = await page.screenshot({ clip });
  const t2 = await page.evaluate(() => window.__WZ3.game.menuTime);
  let diffBytes = 0;
  for (let i = 0; i < Math.min(dioramaA.length, dioramaB.length); i += 7) if (dioramaA[i] !== dioramaB[i]) diffBytes++;
  check('title: diorama clock advances', t2 > t1 + 0.3, { t1, t2 });
  check('title: diorama canvas animates live (frame changes over 0.7s)', diffBytes > 20, { diffBytes });
  await shot(page, path.join(SHOTS, 'e2e-01-title-1440.png'));

  // ==========================================================================
  // 2) How-to modal: open/close button + Esc, game not started, clicking UI does not fire
  // ==========================================================================
  await page.locator('#btn-howto').click();
  await waitFor(page, () => !document.getElementById('screen-howto').hidden, null, 2000, 'howto open');
  check('howto: opens via button', await page.locator('#screen-howto').isVisible());
  const howtoText = await page.locator('#screen-howto').innerText();
  check('howto: objective + controls copy present', howtoText.includes('7번의 파동') && howtoText.includes('WASD') && howtoText.includes('궤도'), howtoText.slice(0, 80));
  check('howto: 12 control rows rendered', (await page.locator('#howto-controls-body tr').count()) === 12, await page.locator('#howto-controls-body tr').count());
  check('howto: opening does not start the game', (await gameState(page)).phase === 'menu');
  // Click inside how-to content (non-button) — must not fire/start.
  await page.mouse.click(720, 300);
  check('howto: clicking modal body does not fire or change phase', (await gameState(page)).phase === 'menu');
  await page.locator('#btn-howto-close').click();
  await waitFor(page, () => document.getElementById('screen-howto').hidden, null, 2000, 'howto closed');
  check('howto: closes via X button', await page.locator('#screen-howto').isHidden());
  check('howto: focus returns to #btn-howto', await page.evaluate(() => document.activeElement && document.activeElement.id === 'btn-howto'));
  await page.locator('#btn-howto').click();
  await waitFor(page, () => !document.getElementById('screen-howto').hidden, null, 2000, 'howto open 2');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.getElementById('screen-howto').hidden, null, 2000, 'howto closed via Esc');
  check('howto: closes via Esc', await page.locator('#screen-howto').isHidden());
  check('howto: Esc close leaves game in menu (not paused)', (await gameState(page)).phase === 'menu');
  // Clicking on the title overlay backdrop (over canvas) must not arm firing.
  await page.mouse.move(1100, 700);
  await page.mouse.down(); await sleep(120); await page.mouse.up();
  const stClick = await gameState(page);
  check('title: clicking on title overlay does not start or fire', stClick.phase === 'menu' && stClick.player.ammo === 30);

  // ==========================================================================
  // 3) Start via real button → playing; audio unlock after gesture
  // ==========================================================================
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  check('start: clicking 방어 시작 enters playing', (await gameState(page)).phase === 'playing');
  check('start: title hidden, HUD visible', await page.locator('#screen-title').isHidden() && await page.locator('#hud').isVisible());
  await sleep(300);
  let st = await gameState(page);
  check('start: fresh run state (wave 1, time near 0, full HP/ammo, no shot from click)', st.waveIndex === 0 && st.time < 1 && st.player.hp === 100 && st.player.ammo === 30 && st.kills === 0, { time: st.time, ammo: st.player.ammo });
  check('audio: AudioContext created and running after first gesture', st.audio.info && st.audio.info.ready && st.audio.info.state === 'running', st.audio.info);
  check('audio: ctx exists and is running', await page.evaluate(() => !!(window.__WZ3.audio.ctx && window.__WZ3.audio.ctx.state === 'running')));
  const hudText = await page.locator('#hud').innerText();
  check('HUD: wave 1 / 7 label shown', /WAVE 01 \/ 07/.test(hudText), hudText.slice(0, 120));
  check('HUD: enemies remaining starts at 18 (Round 2 wave 1)', (await page.locator('#hud-enemies').innerText()).trim() === '18', await page.locator('#hud-enemies').innerText());
  check('HUD: 3 squad cards + 3 ability items + weapon card present', (await page.locator('#hud-squad-list .squad-card').count()) === 3 && (await page.locator('[data-ability]').count()) === 3 && await page.locator('#hud-weapon').isVisible());
  await sleep(350);
  check('HUD: wave brief subtitle appears at wave start', await page.locator('#hud-subtitle').isVisible(), await page.locator('#hud-subtitle').innerText());
  await shot(page, path.join(SHOTS, 'e2e-02-wave1-start-1440.png'));

  // ==========================================================================
  // 4) Real keyboard movement: WASD, arrows, sprint, bounds
  // ==========================================================================
  const p0 = (await gameState(page)).player;
  await page.keyboard.down('KeyD'); await sleep(420); await page.keyboard.up('KeyD');
  const p1 = (await gameState(page)).player;
  check('move: D key moves player right', p1.x > p0.x + 50, { from: p0.x, to: p1.x });
  await page.keyboard.down('KeyW'); await sleep(350); await page.keyboard.up('KeyW');
  const p2 = (await gameState(page)).player;
  check('move: W key moves player up (north)', p2.y < p1.y - 40, { from: p1.y, to: p2.y });
  await page.keyboard.down('KeyA'); await sleep(300); await page.keyboard.up('KeyA');
  const p3 = (await gameState(page)).player;
  check('move: A key moves player left', p3.x < p2.x - 30);
  await page.keyboard.down('ArrowDown'); await sleep(300); await page.keyboard.up('ArrowDown');
  const p4 = (await gameState(page)).player;
  check('move: arrow key moves player', p4.y > p3.y + 30);
  await page.keyboard.down('ShiftLeft'); await page.keyboard.down('KeyD'); await sleep(400);
  const p5 = (await gameState(page)).player;
  await page.keyboard.up('KeyD'); await page.keyboard.up('ShiftLeft');
  check('move: Shift+move sprints faster (>= 90px in 0.4s)', p5.x - p4.x > 85, p5.x - p4.x);
  // Wall is never crossed: hold W for 2.5s.
  await page.keyboard.down('KeyW'); await sleep(2500); await page.keyboard.up('KeyW');
  const p6 = (await gameState(page)).player;
  check('move: player cannot cross the wall (y >= 600)', p6.y >= 599 && p6.y <= 615, p6.y);

  // ==========================================================================
  // 5) Aim alignment with reticle/camera, real mouse firing kills a spawned infected
  // ==========================================================================
  await page.mouse.move(1000, 400);
  await sleep(900);
  const aim = await page.evaluate(() => {
    const z = window.__WZ3;
    const c = z.renderer.camera;
    const back = c.worldToScreen(z.game.aimX, z.game.aimY);
    const s2w = c.screenToWorld(1000, 400);
    return { aimX: z.game.aimX, aimY: z.game.aimY, back, s2w, cam: { x: c.x, y: c.y } };
  });
  check('aim: game.aim matches camera.screenToWorld(cursor) after settle (≤ 3px)', Math.hypot(aim.aimX - aim.s2w.x, aim.aimY - aim.s2w.y) <= 3, { aim, s2w: aim.s2w });
  check('aim: worldToScreen(aim) maps back to the cursor (≤ 3px)', Math.hypot(aim.back.x - 1000, aim.back.y - 400) <= 3, aim.back);
  const aimAngle = await page.evaluate(() => {
    const { game } = window.__WZ3;
    const want = Math.atan2(game.aimY - game.player.y, game.aimX - game.player.x);
    let d = want - game.player.angle; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    return d;
  });
  check('aim: player facing tracks cursor direction (≤ 0.12 rad)', Math.abs(aimAngle) < 0.12, aimAngle);

  // Spawn a walker directly in front (north, south side of wall) and kill it with real mouse fire.
  const spawned = await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.player.x = 960; game.player.y = 800;
    const arr = game.debugSpawn('walker', 1, 960, 640);
    window.__qaTargetId = arr[0].id;
    return { id: arr[0].id, x: arr[0].x, y: arr[0].y, hp: arr[0].hp };
  });
  await page.evaluate(() => window.__WZ3.game.events.emit('__qa_marker', {}));
  const ammoBefore = (await gameState(page)).player.ammo;
  // Attach lightweight instrumentation for shot/hit/kill events.
  await page.evaluate(() => {
    window.__qaEv = [];
    const ev = window.__WZ3.game.events;
    for (const t of ['shot', 'hit', 'kill', 'shove', 'flare', 'strike_warn', 'strike_boom', 'reload_start', 'reload_end', 'weapon_switch', 'squad_revived', 'wall_repaired', 'wall_break', 'squad_down', 'defeat', 'victory', 'upgrade_chosen']) {
      ev.on(t, (p) => window.__qaEv.push({ t, p, at: window.__WZ3.game.time }));
    }
  });
  await mouseFireAt(page, () => {
    const { game } = window.__WZ3;
    const t = game.infected.find((i) => i.id === window.__qaTargetId);
    return t ? { x: t.x, y: t.y } : null;
  }, 1600);
  await sleep(150);
  const afterKill = await page.evaluate(() => {
    const ev = window.__qaEv;
    return {
      shots: ev.filter((e) => e.t === 'shot' && e.p.from === 'player').length,
      hitsOnTarget: ev.filter((e) => e.t === 'hit' && e.p.infectedId === window.__qaTargetId).length,
      kill: ev.find((e) => e.t === 'kill' && e.p.id === window.__qaTargetId) || null,
      kills: window.__WZ3.game.kills,
    };
  });
  check('fire: real LMB hold fires carbine shots', afterKill.shots >= 2, afterKill.shots);
  check('fire: spawned infected took carbine hits', afterKill.hitsOnTarget >= 1, afterKill.hitsOnTarget);
  check('fire: spawned infected killed', !!afterKill.kill, afterKill);
  check('fire: kill counted in game.kills', afterKill.kills >= 1, afterKill.kills);
  const ammoAfter = (await gameState(page)).player.ammo;
  check('fire: ammo consumed by real mouse fire', ammoAfter < ammoBefore, { before: ammoBefore, after: ammoAfter });
  await sleep(120);
  check('fire: mouseup stops firing (no shots after release)', await (async () => {
    const n0 = await page.evaluate(() => window.__qaEv.filter((e) => e.t === 'shot' && e.p.from === 'player').length);
    await sleep(450);
    const n1 = await page.evaluate(() => window.__qaEv.filter((e) => e.t === 'shot' && e.p.from === 'player').length);
    return n0 === n1;
  })());

  // ==========================================================================
  // 6) Reload (R), weapon switch (1/2), HUD reflects
  // ==========================================================================
  await page.keyboard.press('KeyR');
  await sleep(120);
  st = await gameState(page);
  check('reload: R starts reloading', st.player.reloading === true, st.player.reloading);
  check('HUD: reload state shown', (await page.locator('#hud-weapon').getAttribute('class')).includes('is-reloading'), await page.locator('#hud-weapon').getAttribute('class'));
  await waitFor(page, () => window.__WZ3.game.player.reloading === false, null, 3000, 'reload done');
  st = await gameState(page);
  check('reload: mag refilled to 30 after 1.45s', st.player.ammo === 30, st.player.ammo);
  await page.keyboard.press('Digit2');
  await sleep(150);
  st = await gameState(page);
  check('weapon: key 2 switches to shotgun', st.player.weaponIndex === 1 && st.player.weapon === 'shotgun', st.player.weapon);
  check('HUD: weapon card shows BR-12 브리처 and 6 ammo', (await page.locator('#hud-weapon-name').innerText()).includes('BR-12') && (await page.locator('#hud-ammo').innerText()).trim() === '6', { name: await page.locator('#hud-weapon-name').innerText(), ammo: await page.locator('#hud-ammo').innerText() });
  await page.keyboard.press('Digit1');
  await sleep(150);
  st = await gameState(page);
  check('weapon: key 1 switches back to carbine', st.player.weaponIndex === 0 && st.player.weapon === 'carbine');

  // ==========================================================================
  // 7) Shove (Space), Lure (Q), Strike (F) via real keys
  // ==========================================================================
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.player.x = 960; game.player.y = 800;
    game.debugSpawn('walker', 1, 960, 742); // 58px north of player
  });
  // Face north by moving the mouse to the top-center.
  const northClient = await worldToClient(page, 960, 300);
  await page.mouse.move(northClient.x, northClient.y);
  await sleep(500);
  const beforeShove = await page.evaluate(() => window.__WZ3.game.infected.filter((i) => i.side === 'south').map((i) => ({ id: i.id, hp: i.hp })));
  await page.keyboard.press('Space');
  await sleep(180);
  const afterShove = await page.evaluate(() => ({
    shoves: window.__qaEv.filter((e) => e.t === 'shove').length,
    south: window.__WZ3.game.infected.filter((i) => i.side === 'south').map((i) => ({ id: i.id, hp: i.hp, knock: Math.hypot(i.knockVx, i.knockVy), stagger: i.staggerTimer })),
    cd: window.__WZ3.game.player.shoveCooldown,
  }));
  check('shove: Space emits shove event', afterShove.shoves >= 1, afterShove.shoves);
  check('shove: pushes/damages the infected in front (hp dropped 18 or knocked)', afterShove.south.some((s) => s.hp === 37 || s.stagger > 0 || s.knock > 0) || beforeShove.length === 0, afterShove.south);
  check('shove: shove cooldown engaged', afterShove.cd > 0, afterShove.cd);

  // Lure: aim ~200px north of player.
  const lureClient = await worldToClient(page, 960, 560);
  await page.mouse.move(lureClient.x, lureClient.y);
  await sleep(450);
  await page.keyboard.press('KeyQ');
  await sleep(200);
  st = await gameState(page);
  check('lure: Q throws thermal lure (flare active, radius 340, ~6s)', !!st.flare && Math.abs(st.flare.radius - 340) < 0.01 && st.flare.timeLeft > 4.5, st.flare);
  check('lure: HUD ability enters cooldown', (await page.locator('[data-ability="lure"]').getAttribute('class') || '').includes('is-cooling'), await page.locator('[data-ability="lure"]').getAttribute('class'));
  await shot(page, path.join(SHOTS, 'e2e-03-lure-1440.png'));

  // Strike: spawn cluster north, aim at it, press F.
  const clusterCenter = await page.evaluate(() => {
    const { game } = window.__WZ3;
    for (const [x, y] of [[900, 330], [960, 300], [1020, 340], [930, 290], [990, 310]]) {
      const [inf] = game.debugSpawn('walker', 1, x, y);
      inf.staggerTimer = 3;
    }
    return { x: 960, y: 310 };
  });
  const strikeClient = await worldToClient(page, clusterCenter.x, clusterCenter.y);
  await page.mouse.move(strikeClient.x, strikeClient.y);
  await sleep(600);
  await page.keyboard.press('KeyF');
  await sleep(250);
  st = await gameState(page);
  check('strike: F marks orbital strike (warn active, delay ~1.25, radius 150)', !!st.strike && st.strike.active && st.strike.radius === 150 && st.strike.timer > 0.5, st.strike);
  await shot(page, path.join(SHOTS, 'e2e-04-strike-warn-1440.png'));
  await sleep(1100);
  const boom = await page.evaluate(() => ({ boom: window.__qaEv.filter((e) => e.t === 'strike_boom').length, strike: window.__WZ3.game.strike, kills: window.__WZ3.game.kills }));
  check('strike: detonates after delay (strike_boom emitted, strike cleared)', boom.boom >= 1 && boom.strike === null, boom);
  await shot(page, path.join(SHOTS, 'e2e-05-strike-boom-1440.png'));

  // ==========================================================================
  // 8) HUD mute button click must not fire; M toggles mute; persists across reload
  // ==========================================================================
  const ammoBeforeMute = (await gameState(page)).player.ammo;
  await page.locator('#hud-mute').click();
  await sleep(250);
  st = await gameState(page);
  check('mute: HUD mute button toggles audio mute', st.audio.muted === true, st.audio);
  check('mute: clicking HUD button does not fire weapon', st.player.ammo === ammoBeforeMute, { before: ammoBeforeMute, after: st.player.ammo });
  check('mute: HUD mute reflects aria-pressed=true', (await page.locator('#hud-mute').getAttribute('aria-pressed')) === 'true');
  await page.keyboard.press('KeyM');
  await sleep(250);
  st = await gameState(page);
  check('mute: M key unmutes', st.audio.muted === false, st.audio.muted);
  await page.keyboard.press('KeyM');
  await sleep(250);
  check('mute: M key mutes again', (await gameState(page)).audio.muted === true);
  const storedAudio = await page.evaluate(() => localStorage.getItem('wz3.audio'));
  check('mute: persisted to localStorage wz3.audio', !!storedAudio && /muted/.test(storedAudio), storedAudio);

  // ==========================================================================
  // 9) Pause (Esc / P): frozen sim, overlay content, resume; volume slider
  // ==========================================================================
  await page.keyboard.press('Escape');
  await waitPhase(page, 'paused');
  check('pause: Esc pauses', await page.locator('#screen-pause').isVisible());
  const tPause = (await gameState(page)).time;
  const infPause = await page.evaluate(() => window.__WZ3.game.infected.map((i) => [i.x, i.y]));
  await sleep(650);
  const tPause2 = (await gameState(page)).time;
  const infPause2 = await page.evaluate(() => window.__WZ3.game.infected.map((i) => [i.x, i.y]));
  check('pause: simulation clock frozen while paused', tPause2 === tPause, { tPause, tPause2 });
  check('pause: infected positions frozen while paused', JSON.stringify(infPause) === JSON.stringify(infPause2));
  const pauseText = await page.locator('#screen-pause').innerText();
  check('pause: overlay has resume/restart/title controls + controls list', pauseText.includes('계속하기') && pauseText.includes('다시 시작') && pauseText.includes('타이틀로') && (await page.locator('#pause-controls-list li').count()) >= 8, pauseText.slice(0, 100));
  await shot(page, path.join(SHOTS, 'e2e-06-pause-1440.png'));
  // Volume slider in pause screen.
  const slider = page.locator('#screen-pause input[type="range"]').first();
  check('pause: volume slider present', await slider.count() === 1);
  await slider.evaluate((el) => { el.value = '35'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(250);
  const vol = await page.evaluate(() => window.__WZ3.audio.getVolume());
  check('audio: volume slider updates master volume (~0.35)', Math.abs(vol - 0.35) < 0.03, vol);
  await page.keyboard.press('Escape');
  await waitPhase(page, 'playing');
  check('pause: Esc resumes', await page.locator('#screen-pause').isHidden());
  await sleep(250);
  check('pause: time advances again after resume', (await gameState(page)).time > tPause2);
  // P pauses; on-screen button resumes.
  await page.keyboard.press('KeyP');
  await waitPhase(page, 'paused');
  check('pause: P pauses', true);
  await page.locator('#btn-resume').click();
  await waitPhase(page, 'playing');
  check('pause: clicking 계속하기 resumes', true);
  // Pause → restart button resets run.
  await page.keyboard.press('KeyP');
  await waitPhase(page, 'paused');
  await page.locator('#btn-restart').click();
  await waitPhase(page, 'playing');
  await sleep(150);
  st = await gameState(page);
  check('pause: 다시 시작 restarts fresh run (time ~0, kills 0)', st.time < 1 && st.kills === 0 && st.waveIndex === 0, { time: st.time, kills: st.kills });
  // Pause → title button returns to menu.
  await page.keyboard.press('KeyP');
  await waitPhase(page, 'paused');
  await page.locator('#btn-pause-title').click();
  await waitPhase(page, 'menu');
  check('pause: 타이틀로 returns to title screen', await page.locator('#screen-title').isVisible());

  // ==========================================================================
  // 10) Mute/volume persistence across reload
  // ==========================================================================
  await page.reload({ waitUntil: 'load' });
  await waitReady(page);
  const persisted = await page.evaluate(() => ({ muted: window.__WZ3.audio.isMuted(), volume: window.__WZ3.audio.getVolume(), info: window.__WZ3.audio.getDebugInfo() }));
  check('persist: mute state survives reload', persisted.muted === true, persisted);
  check('persist: volume survives reload (~0.35)', Math.abs(persisted.volume - 0.35) < 0.03, persisted.volume);
  check('audio: AudioContext NOT created before any user gesture (autoplay policy)', persisted.info.state === 'none' && !(await page.evaluate(() => !!window.__WZ3.audio.ctx)), persisted.info);
  // Title-screen mute control unmutes and persists.
  const titleMute = page.locator('#screen-title [data-audio-mute]').first();
  if (await titleMute.count()) {
    await titleMute.click();
    await sleep(150);
    check('persist: title mute button unmutes', (await page.evaluate(() => window.__WZ3.audio.isMuted())) === false);
  } else check('persist: title mute button exists', false);

  // ==========================================================================
  // 11) visibilitychange → pause while playing; then squad down/revive flow
  // ==========================================================================
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(300);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitPhase(page, 'paused');
  check('visibility: hidden tab pauses a playing run', (await gameState(page)).phase === 'paused');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(150);
  check('visibility: returning to tab does not auto-resume', (await gameState(page)).phase === 'paused');
  await page.keyboard.press('Escape');
  await waitPhase(page, 'playing');

  // Squad down + real keyboard E revive.
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.player.x = 700; game.player.y = 700;
    game.damageSurvivor(game.squad[0], 999, null);
    game.player.x = game.squad[0].x + 18; game.player.y = game.squad[0].y + 28;
  });
  await sleep(250);
  const downState = await gameState(page);
  check('squad: forced down → state downed, HUD card reflects downed', downState.squad[0].state === 'downed' && (await page.locator('.squad-card[data-squad-id="han"]').getAttribute('data-state')) === 'downed', { state: downState.squad[0].state, cls: await page.locator('.squad-card[data-squad-id="han"]').getAttribute('class') });
  await page.keyboard.down('KeyE');
  await sleep(900);
  const midRev = await gameState(page);
  check('revive: holding E shows revive interaction progress', midRev.player.interact && midRev.player.interact.type === 'revive' && midRev.player.interact.progress > 0.2, midRev.player.interact);
  check('revive: HUD prompt visible during revive', await page.locator('#hud-prompt').isVisible(), await page.locator('#hud-prompt').innerText());
  await shot(page, path.join(SHOTS, 'e2e-07-revive-1440.png'));
  await sleep(1900);
  await page.keyboard.up('KeyE');
  await sleep(150);
  const revState = await gameState(page);
  check('revive: holding E for ~2.2s revives squadmate (active, 45% HP)', revState.squad[0].state === 'active' && Math.abs(revState.squad[0].hp - revState.squad[0].maxHp * 0.45) < 1.5, revState.squad[0]);
  check('revive: HUD card returns to active', (await page.locator('.squad-card[data-squad-id="han"]').getAttribute('data-state')) === 'active');

  // ==========================================================================
  // 12) Wall breach + hold-E repair/reseal flow
  // ==========================================================================
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.infected = []; // clear wave-1 spawns so the repair beat is not interrupted
    game._spawnQueue = []; game._spawnIndex = 0;
    // Keep one inert demo infected north so the wave does not "clear" into the upgrade screen.
    const [anchor] = game.debugSpawn('walker', 1, 60, 60);
    anchor.demo = true;
    game.squad.forEach((s, i) => { s.x = 220 + i * 40; s.y = 1080; s.state = 'active'; s.hp = s.maxHp; s.downedTimer = 0; });
    const seg = game.wall[2];
    game.damageWall(seg, 999, null);
    game.player.x = (seg.x0 + seg.x1) / 2; game.player.y = 600;
  });
  await sleep(300);
  const br = await gameState(page);
  check('wall: segment 2 breached via damageWall', br.wall[2].breached === true && br.wall[2].hp === 0, br.wall[2]);
  check('HUD: wall alert visible on breach', await page.locator('#hud-wall-alert').isVisible() && (await page.locator('#hud-wall-alert').innerText()).length > 0, await page.locator('#hud-wall-alert').innerText());
  check('HUD: breached segment marked breach', (await page.locator('.wall-seg[data-seg="2"]').getAttribute('data-level')) === 'breach', await page.locator('.wall-seg[data-seg="2"]').getAttribute('data-level'));
  await page.keyboard.down('KeyE');
  await sleep(700);
  const rep1 = await gameState(page);
  check('repair: holding E repairs breached segment below reseal threshold', rep1.wall[2].hp > 10 && rep1.wall[2].hp < 40 && rep1.wall[2].breached === true && rep1.player.interact && rep1.player.interact.type === 'repair', { hp: rep1.wall[2].hp, interact: rep1.player.interact });
  check('repair: HUD prompt visible with repair text', await page.locator('#hud-prompt').isVisible() && (await page.locator('#hud-prompt').innerText()).includes('방벽 수리'), await page.locator('#hud-prompt').innerText());
  await shot(page, path.join(SHOTS, 'e2e-08-breach-repair-1440.png'));
  await sleep(1300);
  const rep2 = await gameState(page);
  check('repair: segment reseals once hp reaches 25% (breached=false)', rep2.wall[2].breached === false && rep2.wall[2].hp >= 55, rep2.wall[2]);
  await page.keyboard.up('KeyE');
  await sleep(100);
  const rep3 = await gameState(page);
  check('repair: release E stops repair', rep3.wall[2].hp === rep2.wall[2].hp || Math.abs(rep3.wall[2].hp - rep2.wall[2].hp) < 6, { before: rep2.wall[2].hp, after: rep3.wall[2].hp });

  // ==========================================================================
  // 13) Defeat: player_down → result screen → retry
  // ==========================================================================
  await page.evaluate(() => { const { game } = window.__WZ3; game.player.invuln = 0; game.damageSurvivor(game.player, 999, null); });
  await waitPhase(page, 'defeat');
  await sleep(350);
  check('defeat(player_down): result screen shown with .is-defeat', await page.locator('#screen-result').isVisible() && (await page.locator('#screen-result').getAttribute('class')).includes('is-defeat'));
  const defText = await page.locator('#screen-result').innerText();
  check('defeat(player_down): shows OPERATOR DOWN / 신호 소실 copy', defText.includes('OPERATOR DOWN') && defText.includes('신호 소실'), defText.slice(0, 160));
  check('defeat(player_down): rank F shown', (await page.locator('#result-emblem-letter').innerText()).trim() === 'F', await page.locator('#result-emblem-letter').innerText());
  check('defeat(player_down): stats grid populated (time/kills/waves/wall/squad/score/weapon)', await page.evaluate(() => {
    const need = ['time', 'kills', 'waves', 'wall', 'squad', 'score', 'weapon'];
    return need.every((k) => { const el = document.querySelector(`[data-stat-value="${k}"]`); return el && el.textContent.trim().length > 0; });
  }));
  check('defeat(player_down): retry + title buttons visible', await page.locator('#btn-result-retry').isVisible() && await page.locator('#btn-result-title').isVisible());
  await shot(page, path.join(SHOTS, 'e2e-09-defeat-player-1440.png'));
  await page.locator('#btn-result-retry').click();
  await waitPhase(page, 'playing');
  await sleep(150);
  st = await gameState(page);
  check('defeat: retry button restarts fresh run', st.player.hp === 100 && st.player.alive === true && st.kills === 0 && st.time < 1, { hp: st.player.hp, time: st.time });

  // ==========================================================================
  // 14) Defeat: squad_lost → result copy → title
  // ==========================================================================
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    for (const s of game.squad) { game.damageSurvivor(s, 999, null); s.downedTimer = 0.25; }
  });
  await waitPhase(page, 'defeat', 4000);
  await sleep(350);
  const sqText = await page.locator('#screen-result').innerText();
  check('defeat(squad_lost): reason copy SQUAD LOST / 분대 전멸', sqText.includes('SQUAD LOST') && sqText.includes('분대 전멸'), sqText.slice(0, 160));
  check('defeat(squad_lost): result outcome data + rank F', (await page.locator('#screen-result').getAttribute('data-outcome')) === 'defeat' && (await page.locator('#result-emblem-letter').innerText()).trim() === 'F');
  await shot(page, path.join(SHOTS, 'e2e-10-defeat-squad-1440.png'));
  await page.locator('#btn-result-title').click();
  await waitPhase(page, 'menu');
  check('defeat: 타이틀로 returns to menu', await page.locator('#screen-title').isVisible());

  // ==========================================================================
  // 15) Upgrade screen: card click + keyboard 1/2/3, effects applied, no weapon switch leak
  // ==========================================================================
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(150);
  // Clear wave 1 via debug hook → upgrade phase.
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'upgrade');
  await sleep(350);
  check('upgrade: screen visible with 3 cards', await page.locator('#screen-upgrade').isVisible() && (await page.locator('#upgrade-grid .upgrade-card').count()) === 3, await page.locator('#upgrade-grid .upgrade-card').count());
  const upHead = await page.locator('#upgrade-title').innerText();
  check('upgrade: header shows 재정비 // WAVE 01 클리어', upHead.includes('재정비') && upHead.includes('WAVE 01 클리어'), upHead);
  const cards = await page.locator('#upgrade-grid .upgrade-card').evaluateAll((els) => els.map((e) => ({ id: e.dataset.upgradeId, text: e.innerText.slice(0, 60), disabled: e.disabled })));
  check('upgrade: cards expose upgrade ids/names/desc', cards.length === 3 && cards.every((c) => c.id && c.text.length > 10), cards);
  await shot(page, path.join(SHOTS, 'e2e-11-upgrade-1440.png'));
  const clickId = cards[1].id;
  const ammoBeforePick = await page.evaluate(() => { const p = window.__WZ3.game.player; return p.weapons.map((w) => w.ammo); });
  await page.locator('#upgrade-grid .upgrade-card').nth(1).click();
  await waitPhase(page, 'playing');
  await sleep(200);
  st = await gameState(page);
  check('upgrade: clicking card 2 picks that upgrade', st.upgradePicks.length === 1 && st.upgradePicks[0] === clickId, { picks: st.upgradePicks, clickId });
  const ammoAfterPick = await page.evaluate(() => { const p = window.__WZ3.game.player; return p.weapons.map((w) => w.ammo); });
  if (clickId === 'supply') check('upgrade: supply pick refills both magazines', ammoAfterPick[0] === 30 && ammoAfterPick[1] === 6, { ammoBeforePick, ammoAfterPick });
  else check('upgrade: non-supply pick leaves magazines untouched (Round 2)', ammoAfterPick[0] === ammoBeforePick[0] && ammoAfterPick[1] === ammoBeforePick[1], { clickId, ammoBeforePick, ammoAfterPick });
  check('upgrade: screen hidden after pick', await page.locator('#screen-upgrade').isHidden());
  const clearWaveToUpgrade = async () => {
    // debugClearWave only clears an ACTIVE wave (during the 1.6s lull after a pick, wave is null).
    await waitFor(page, () => { const g = window.__WZ3.game; return g.phase === 'playing' && g.wave !== null; }, null, 5000, 'next wave active');
    await page.evaluate(() => window.__WZ3.game.debugClearWave());
    await waitPhase(page, 'upgrade');
    await sleep(300);
  };
  // Keyboard pick: wave 2 is now active; clear → press 1.
  await clearWaveToUpgrade();
  const choices2 = await page.locator('#upgrade-grid .upgrade-card').evaluateAll((els) => els.map((e) => e.dataset.upgradeId));
  await page.keyboard.press('Digit1');
  await waitPhase(page, 'playing');
  await sleep(200);
  st = await gameState(page);
  check('upgrade: keyboard 1 picks first card', st.upgradePicks.length === 2 && st.upgradePicks[1] === choices2[0], { picks: st.upgradePicks, choices2 });
  check('upgrade: Digit1 during upgrade does not switch weapon (still carbine)', st.player.weaponIndex === 0, st.player.weaponIndex);
  // Press 3 on the next upgrade.
  await clearWaveToUpgrade();
  const choices3 = await page.locator('#upgrade-grid .upgrade-card').evaluateAll((els) => els.map((e) => e.dataset.upgradeId));
  await page.keyboard.press('Digit3');
  await waitPhase(page, 'playing');
  await sleep(200);
  st = await gameState(page);
  check('upgrade: keyboard 3 picks third card', st.upgradePicks.length === 3 && st.upgradePicks[2] === choices3[2], { picks: st.upgradePicks, choices3 });
  // Card 2 via keyboard 2 on the next wave.
  await clearWaveToUpgrade();
  const choices4 = await page.locator('#upgrade-grid .upgrade-card').evaluateAll((els) => els.map((e) => e.dataset.upgradeId));
  await page.keyboard.press('Digit2');
  await waitPhase(page, 'playing');
  await sleep(150);
  st = await gameState(page);
  check('upgrade: keyboard 2 picks second card', st.upgradePicks.length === 4 && st.upgradePicks[3] === choices4[1], { picks: st.upgradePicks, choices4 });

  // ==========================================================================
  // 16) Victory via debugStartWave(6) + debugClearWave → result screen → retry / title
  // ==========================================================================
  await page.evaluate(() => window.__WZ3.game.debugStartWave(6));
  await sleep(300);
  st = await gameState(page);
  check('victory setup: debugStartWave(6) jumps to wave 7', st.phase === 'playing' && st.waveIndex === 6 && st.enemiesRemaining === 106, { waveIndex: st.waveIndex, rem: st.enemiesRemaining });
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'victory');
  await sleep(400);
  check('victory: result screen visible with .is-victory', await page.locator('#screen-result').isVisible() && (await page.locator('#screen-result').getAttribute('class')).includes('is-victory'));
  const vicText = await page.locator('#screen-result').innerText();
  check('victory: shows 생존 / EXTRACTION COMPLETE copy', vicText.includes('생존') && vicText.includes('EXTRACTION COMPLETE'), vicText.slice(0, 160));
  const rankLetter = (await page.locator('#result-emblem-letter').innerText()).trim();
  check('victory: rank letter S/A/B/C', ['S', 'A', 'B', 'C'].includes(rankLetter), rankLetter);
  check('victory: 8 stat cells populated', await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#screen-result [data-stat-value]')];
    return cells.length >= 8 && cells.every((c) => c.textContent.trim().length > 0);
  }), await page.locator('#screen-result [data-stat-value]').count());
  await shot(page, path.join(SHOTS, 'e2e-12-victory-1440.png'));
  await page.locator('#btn-result-retry').click();
  await waitPhase(page, 'playing');
  await sleep(150);
  st = await gameState(page);
  check('victory: retry starts fresh run', st.waveIndex === 0 && st.time < 1 && st.upgradePicks.length === 0, { wave: st.waveIndex, time: st.time });
  await page.evaluate(() => { window.__WZ3.game.debugStartWave(6); });
  await sleep(150);
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'victory');
  await sleep(300);
  await page.locator('#btn-result-title').click();
  await waitPhase(page, 'menu');
  check('victory: 타이틀로 returns to menu', await page.locator('#screen-title').isVisible());

  check('E2E(1440): zero console errors/warnings/page errors/failed requests across entire session', diag.clean(), diag.summary());
  await context.close();
}

// ============================================================================
// 17) 1280×720 second resolution: boot, title, start, input/aim/fire, pause, upgrade, results
// ============================================================================
{
  const { context, page, diag } = await newPage({ width: 1280, height: 720 });
  await loadTitle(page);
  check('1280: title loads, no errors', (await page.locator('#screen-title').isVisible()) && diag.clean(), diag.summary());
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(400);
  // Move + aim + fire at a spawned target with real input.
  await page.keyboard.down('KeyD'); await sleep(250); await page.keyboard.up('KeyD');
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.player.x = 900; game.player.y = 780;
    const [inf] = game.debugSpawn('walker', 1, 900, 620);
    inf.staggerTimer = 4;
    window.__qaTargetId = inf.id;
  });
  // Let the camera settle on the player (eases toward player + cursor lookahead), then place the
  // real cursor on the target's settled screen position and wait for the camera to settle again.
  const waitCamSettled = async (maxMs = 3500) => {
    const t0 = Date.now();
    let prev = null;
    while (Date.now() - t0 < maxMs) {
      const c = await page.evaluate(() => { const cam = window.__WZ3.renderer.camera; return { x: cam.x, y: cam.y, z: cam.zoom }; });
      if (prev && Math.abs(c.x - prev.x) < 0.05 && Math.abs(c.y - prev.y) < 0.05 && Math.abs(c.z - prev.z) < 1e-5) return true;
      prev = c;
      await sleep(120);
    }
    return false;
  };
  await waitCamSettled();
  // Fixed point: the camera lookahead shifts while the cursor moves, so re-place the cursor on the
  // target's settled screen position until cursor == worldToClient(target) is stable.
  let targetClient = await worldToClient(page, 900, 620);
  let stable = false;
  for (let i = 0; i < 6 && !stable; i++) {
    await page.mouse.move(targetClient.x, targetClient.y);
    await waitCamSettled();
    const next = await worldToClient(page, 900, 620);
    stable = Math.hypot(next.x - targetClient.x, next.y - targetClient.y) < 0.8;
    targetClient = next;
  }
  if (!stable) await page.mouse.move(targetClient.x, targetClient.y);
  await sleep(120);
  const aim1280 = await page.evaluate(([cx, cy]) => {
    const { game, renderer } = window.__WZ3;
    const back = renderer.camera.worldToScreen(game.aimX, game.aimY);
    const s2w = renderer.camera.screenToWorld(cx, cy);
    return { dx: back.x - cx, dy: back.y - cy, s2wErr: Math.hypot(game.aimX - s2w.x, game.aimY - s2w.y), aim: [game.aimX, game.aimY], s2w };
  }, [targetClient.x, targetClient.y]);
  check('1280: reticle/aim sits on the cursor at 1280×720 (≤ 4px)', Math.abs(aim1280.dx) < 4 && Math.abs(aim1280.dy) < 4, aim1280);
  // Contract: game.aim is the world point under the cursor at input-poll time. While the drone camera
  // is still easing (zoom 1.12 + lookahead), one frame of camera motion can leave a few px of lag.
  check('1280: game.aim tracks the world point under the cursor (≤ 6px, incl. one frame of camera easing)', aim1280.s2wErr < 6, aim1280);
  await page.mouse.down();
  for (let i = 0; i < 16; i++) {
    const t = await page.evaluate(() => { const { game } = window.__WZ3; const inf = game.infected.find((x) => x.id === window.__qaTargetId); return inf ? { x: inf.x, y: inf.y } : null; });
    if (!t) break;
    const c = await worldToClient(page, t.x, t.y);
    await page.mouse.move(c.x, c.y);
    await sleep(55);
  }
  await page.mouse.up();
  const k1280 = await page.evaluate(() => ({ kills: window.__WZ3.game.kills, dead: !window.__WZ3.game.infected.some((i) => i.id === window.__qaTargetId) }));
  check('1280: real mouse fire kills the spawned infected', k1280.kills >= 1 && k1280.dead, k1280);
  await shot(page, path.join(SHOTS, 'e2e-13-play-1280.png'));
  await page.keyboard.press('KeyP');
  await waitPhase(page, 'paused');
  await shot(page, path.join(SHOTS, 'e2e-14-pause-1280.png'));
  await page.locator('#btn-resume').click();
  await waitPhase(page, 'playing');
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'upgrade');
  await sleep(300);
  await shot(page, path.join(SHOTS, 'e2e-15-upgrade-1280.png'));
  await page.keyboard.press('Digit1');
  await waitPhase(page, 'playing');
  await page.evaluate(() => window.__WZ3.game.debugStartWave(6));
  await sleep(150);
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'victory');
  await sleep(300);
  await shot(page, path.join(SHOTS, 'e2e-16-victory-1280.png'));
  await page.locator('#btn-result-title').click();
  await waitPhase(page, 'menu');
  await sleep(250);
  await shot(page, path.join(SHOTS, 'e2e-17-title-1280.png'));
  check('1280: zero console errors/warnings/page errors/failed requests', diag.clean(), diag.summary());
  await context.close();
}

// ============================================================================
// 18) Audio smoke: all events/phases through real gameplay, no exceptions, no clipping
// ============================================================================
{
  const { context, page, diag } = await newPage({ width: 1440, height: 900 });
  await loadTitle(page);
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(300);
  const audioInit = await page.evaluate(() => window.__WZ3.audio.getDebugInfo());
  check('audio smoke: context ready/running after gesture', audioInit.ready && audioInit.state === 'running', audioInit);
  // Drive a dense set of gameplay events through the real game (player + squad + abilities + phase changes).
  await page.evaluate(() => {
    const { game, audio } = window.__WZ3;
    window.__qaAudio = { peaks: [], errors: [] };
    window.addEventListener('error', (e) => window.__qaAudio.errors.push(String(e.message)));
    window.addEventListener('unhandledrejection', (e) => window.__qaAudio.errors.push(String(e.reason)));
    game.debugStartWave(6);
    for (const type of ['walker', 'runner', 'crawler', 'one_arm_crawler', 'worm', 'hopper', 'armless', 'one_arm', 'tripod', 'stalker', 'brute']) {
      for (let i = 0; i < 3; i++) { const [inf] = game.debugSpawn(type, 1, 500 + i * 120, 220 + (i % 2) * 60); inf.staggerTimer = 1.5; }
    }
    game.player.x = 960; game.player.y = 800;
    // Manual ability & weapon events.
    game.update(0.016, { aimX: 960, aimY: 300, lure: true, weaponSlot: 2 });
    game.update(0.016, { aimX: 960, aimY: 300, firing: true, shove: true });
  });
  // Real mouse firing for 2.5s + keyboard abilities through the browser loop.
  await page.mouse.move(700, 380);
  await page.mouse.down();
  for (let i = 0; i < 30; i++) {
    await page.mouse.move(600 + (i % 5) * 60, 300 + (i % 3) * 40);
    if (i === 8) await page.keyboard.press('KeyF');
    if (i === 14) await page.keyboard.press('Digit1');
    if (i === 18) await page.keyboard.press('KeyR');
    await sleep(80);
  }
  await page.mouse.up();
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugClearWave();
  });
  // Wave 7 clear → straight to victory (also exercises the victory audio sting).
  await waitPhase(page, 'victory', 3000);
  await sleep(500);
  await page.locator('#btn-result-retry').click();
  await waitPhase(page, 'playing');
  await sleep(300);
  await page.evaluate(() => { const { game } = window.__WZ3; game.player.invuln = 0; game.damageSurvivor(game.player, 999, null); });
  await waitPhase(page, 'defeat');
  await sleep(600);
  await page.locator('#btn-result-title').click();
  await waitPhase(page, 'menu');
  await sleep(500);
  // Sample post-master level for 2.5s while firing in a fresh run to catch clipping (peak <= 1.0).
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await page.evaluate(() => { const { game } = window.__WZ3; game.debugStartWave(6); game.player.x = 960; game.player.y = 800; });
  await page.mouse.move(720, 300);
  await page.mouse.down();
  const levels = [];
  for (let i = 0; i < 45; i++) {
    levels.push(await page.evaluate(() => window.__WZ3.audio.getLevel()));
    await sleep(55);
  }
  await page.mouse.up();
  const info = await page.evaluate(() => ({ info: window.__WZ3.audio.getDebugInfo(), errs: window.__qaAudio.errors }));
  const maxPeak = Math.max(...levels.map((l) => l.peak));
  const maxRms = Math.max(...levels.map((l) => l.rms));
  check('audio smoke: no exceptions across shots/hits/kills/abilities/wall/upgrade/defeat/menu', info.errs.length === 0 && diag.errors.length === 0 && diag.pageErrors.length === 0, { errs: info.errs, diag: diag.summary() });
  check('audio smoke: master output active (peak > 0.01 during combat)', maxPeak > 0.01, { maxPeak, maxRms });
  check('audio smoke: no clipping (post-master peak <= 1.0, limiter working)', maxPeak <= 1.0001, { maxPeak, maxRms, compReduction: info.info.compReduction });
  check('audio smoke: voices bounded (no unbounded node growth)', info.info.voices < 200, info.info.voices);
  console.log(`audio levels: maxPeak=${maxPeak.toFixed(3)} maxRms=${maxRms.toFixed(3)} compReduction=${Number(info.info.compReduction).toFixed(2)} voices=${info.info.voices}`);
  check('audio smoke: zero console errors/warnings during audio session', diag.clean(), diag.summary());
  await context.close();
}

await browser.close();
await server.stop();
const s = summary();
console.log(`\n=== QA E2E SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) {
  for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra) : '');
  process.exitCode = 1;
}
fs.writeFileSync(path.join(TMP, 'e2e-summary.json'), JSON.stringify(s, null, 2));
