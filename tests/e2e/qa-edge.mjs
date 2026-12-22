// Edge-case browser QA: start-from-howto, rapid restart clicks, window blur clearing input,
// live viewport resize, double-Esc, pause during reload, etc.
// Usage: node tests/e2e/qa-edge.mjs
import path from 'node:path';
import fs from 'node:fs';
import {
  TMP, ensureDirs, startServer, launchBrowser, diagnostics, createChecks, waitFor, waitPhase, waitReady, layoutAudit, sleep,
} from './lib.mjs';

ensureDirs();
const server = await startServer(Number(process.env.WZ3_QA_PORT || 4185));
const browser = await launchBrowser();
const { check, summary } = createChecks('edge: ');
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const diag = diagnostics(page);
await page.goto(server.url, { waitUntil: 'load' });
await waitReady(page);
await sleep(300);

// 1) Start from inside the How-to modal.
await page.locator('#btn-howto').click();
await waitFor(page, () => !document.getElementById('screen-howto').hidden, null, 2000, 'howto open');
await page.locator('#btn-howto-start').click();
await waitPhase(page, 'playing');
await sleep(300);
check('start from how-to modal enters playing and closes modal', (await page.locator('#screen-howto').isHidden()) && (await page.evaluate(() => window.__WZ3.game.phase)) === 'playing');
check('start from how-to modal does not fire (ammo 30, time near 0)', await page.evaluate(() => window.__WZ3.game.player.weapons[0].ammo === 30 && window.__WZ3.game.time < 1.2));

// 2) Rapid pause/restart clicks: pause → double-click restart → playing, no errors, no stuck pause.
await page.keyboard.press('Escape');
await waitPhase(page, 'paused');
await sleep(200);
await page.locator('#btn-restart').dblclick({ delay: 20 }).catch(() => {});
await sleep(400);
const afterDouble = await page.evaluate(() => ({ phase: window.__WZ3.game.phase, time: window.__WZ3.game.time, wave: window.__WZ3.game.waveIndex }));
check('double-click restart from pause ends in playing with fresh run', afterDouble.phase === 'playing' && afterDouble.wave === 0 && afterDouble.time < 1.5, afterDouble);

// 3) Window blur while holding move + fire clears held state (no stuck keys / firing).
await page.mouse.move(720, 360);
await page.mouse.down();
await page.keyboard.down('KeyD');
await sleep(250);
const moving = await page.evaluate(() => ({ x: window.__WZ3.game.player.x, firing: window.__WZ3.input.firing, ammo: window.__WZ3.game.player.weapons[0].ammo }));
await page.evaluate(() => window.dispatchEvent(new Event('blur')));
await sleep(120);
const afterBlur = await page.evaluate(() => ({ firing: window.__WZ3.input.firing, pressed: window.__WZ3.input.pressed.size }));
const x1 = await page.evaluate(() => window.__WZ3.game.player.x);
await sleep(350);
const x2 = await page.evaluate(() => window.__WZ3.game.player.x);
const ammo1 = await page.evaluate(() => window.__WZ3.game.player.weapons[0].ammo);
await sleep(300);
const ammo2 = await page.evaluate(() => window.__WZ3.game.player.weapons[0].ammo);
await page.mouse.up(); await page.keyboard.up('KeyD');
check('blur clears firing flag and held keys', afterBlur.firing === false && afterBlur.pressed === 0, { moving, afterBlur });
check('blur stops movement (player stops sliding)', Math.abs(x2 - x1) < 0.01, { x1, x2 });
check('blur stops firing (ammo unchanged after blur)', ammo1 === ammo2, { ammo1, ammo2 });
// Game still accepts new input after blur (mouse released first).
await sleep(150);
const x3 = await page.evaluate(() => window.__WZ3.game.player.x);
await page.keyboard.down('KeyA'); await sleep(300); await page.keyboard.up('KeyA');
const x4 = await page.evaluate(() => window.__WZ3.game.player.x);
check('input resumes after blur + fresh keydown', x4 < x3 - 30, { x3, x4 });

// 4) Double Escape: pause then resume without sticking.
await page.keyboard.press('Escape');
await sleep(120);
await page.keyboard.press('Escape');
await sleep(250);
const afterDoubleEsc = await page.evaluate(() => ({ phase: window.__WZ3.game.phase, pauseScreenHidden: document.getElementById('screen-pause').hidden }));
check('double Esc returns to playing with pause screen hidden', afterDoubleEsc.phase === 'playing' && afterDoubleEsc.pauseScreenHidden, afterDoubleEsc);

// 5) Pause during reload: reload timer frozen; resume completes reload.
await page.mouse.move(720, 300);
await page.mouse.down(); await sleep(400); await page.mouse.up();
await page.keyboard.press('KeyR');
await sleep(150);
await page.keyboard.press('Escape');
await waitPhase(page, 'paused');
await sleep(200);
const rt1 = await page.evaluate(() => window.__WZ3.game.player.reloadTimer);
await sleep(700);
const rt2 = await page.evaluate(() => window.__WZ3.game.player.reloadTimer);
check('reload timer frozen while paused', rt1 === rt2 && rt1 > 0, { rt1, rt2 });
await page.keyboard.press('Escape');
await waitPhase(page, 'playing');
await waitFor(page, () => window.__WZ3.game.player.reloading === false, null, 3000, 'reload completes after resume');
check('reload completes after resume', (await page.evaluate(() => window.__WZ3.game.player.weapons[0].ammo)) === 30);

// 6) Live viewport resize 1440×900 → 1024×640 → 1920×1080 during play: no errors, no scrollbars, aim mapping stays consistent.
for (const [W, H] of [[1024, 640], [1920, 1080], [1280, 720]]) {
  await page.setViewportSize({ width: W, height: H });
  await sleep(450);
  const info = await page.evaluate(([W, H]) => {
    const z = window.__WZ3; const c = document.getElementById('game-canvas'); const r = c.getBoundingClientRect();
    const s2w = z.renderer.camera.screenToWorld(W / 2, H / 2);
    const w2s = z.renderer.camera.worldToScreen(s2w.x, s2w.y);
    return { canvasCss: [Math.round(r.width), Math.round(r.height)], canvasPx: [c.width, c.height], dpr: devicePixelRatio, scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], vp: [innerWidth, innerHeight], roundTrip: Math.hypot(w2s.x - W / 2, w2s.y - H / 2), phase: z.game.phase };
  }, [W, H]);
  check(`resize→${W}×${H}: canvas fills viewport, no scrollbars, camera round-trip exact`, info.canvasCss[0] === W && info.canvasCss[1] === H && info.scroll[0] <= W + 1 && info.scroll[1] <= H + 1 && info.roundTrip < 0.01 && info.phase === 'playing', info);
  const hud = await layoutAudit(page, ['.hud-wave', '.hud-telemetry', '#hud-mute', '.hud-wall', '.hud-vitals', '.hud-weapon', '.hud-abilities', '.hud-right'], { overlap: true });
  check(`resize→${W}×${H}: HUD panels inside viewport, no overlap`, hud.outOfView.length === 0 && hud.overlaps.length === 0, { out: hud.outOfView, overlaps: hud.overlaps });
}
// Aim after resize: cursor at center should map to camera center world point.
await page.mouse.move(640, 360);
await sleep(700);
const aimAfter = await page.evaluate(() => {
  const z = window.__WZ3; const cam = z.renderer.camera; const w = cam.screenToWorld(640, 360);
  return { err: Math.hypot(z.game.aimX - w.x, z.game.aimY - w.y), aim: [z.game.aimX, z.game.aimY], w };
});
check('aim re-validates after live resize (≤ 4px at 1280×720)', aimAfter.err <= 4, aimAfter);

// 7) Result screen buttons via keyboard (Enter on focused retry) — focus lands on retry.
await page.evaluate(() => { const { game } = window.__WZ3; game.player.invuln = 0; game.damageSurvivor(game.player, 999, null); });
await waitPhase(page, 'defeat');
await sleep(350);
check('defeat: focus lands on retry button', await page.evaluate(() => document.activeElement && document.activeElement.id === 'btn-result-retry'));
await page.keyboard.press('Enter');
await waitPhase(page, 'playing');
await sleep(200);
check('defeat: Enter on focused retry restarts run', await page.evaluate(() => window.__WZ3.game.phase === 'playing' && window.__WZ3.game.time < 1));

// 8) Clicking pause-screen backdrop / non-button UI does not resume or fire.
await page.keyboard.press('Escape');
await waitPhase(page, 'paused');
await sleep(250);
await page.mouse.click(60, 60);
await sleep(200);
check('pause: clicking backdrop keeps game paused and does not fire', (await page.evaluate(() => window.__WZ3.game.phase)) === 'paused' && (await page.evaluate(() => window.__WZ3.game.player.weapons[0].ammo)) === 30);
await page.locator('#btn-resume').click();
await waitPhase(page, 'playing');

// 9) Repeated start/retry cycles (10×) — no errors, listeners stable, state clean.
const counts = await page.evaluate(() => {
  const bus = window.__WZ3.game.events.listeners; let n = 0; for (const s of bus.values()) n += s.size; return n;
});
for (let i = 0; i < 10; i++) {
  await page.evaluate(() => window.__WZ3.game.resetToMenu());
  await sleep(60);
  await page.evaluate(() => window.__WZ3.game.startRun());
  await sleep(60);
}
await sleep(200);
const after10 = await page.evaluate(() => {
  const z = window.__WZ3; const bus = z.game.events.listeners; let n = 0; for (const s of bus.values()) n += s.size;
  return { listeners: n, phase: z.game.phase, wave: z.game.waveIndex, time: z.game.time, infected: z.game.infected.length, bodyPhase: document.body.dataset.phase };
});
check('10× resetToMenu/startRun: listener count unchanged, phase playing, fresh wave 1', after10.listeners === counts && after10.phase === 'playing' && after10.wave === 0 && after10.bodyPhase === 'playing', { counts, after10 });

check('edge: zero console errors/warnings/page errors/failed requests', diag.clean(), diag.summary());
await context.close();
await browser.close();
await server.stop();
const s = summary();
fs.writeFileSync(path.join(TMP, 'edge-summary.json'), JSON.stringify(s, null, 2));
console.log(`\n=== EDGE SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) { for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra).slice(0, 300) : ''); process.exitCode = 1; }
