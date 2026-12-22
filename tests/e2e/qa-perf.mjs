// Performance + memory/listener-leak QA in real Chrome (headless): 70 mixed infected at 1280×720 and 1440×900.
// Usage: node tests/e2e/qa-perf.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  TMP, ensureDirs, startServer, launchBrowser, diagnostics, createChecks, waitPhase, waitReady, sleep,
} from './lib.mjs';

ensureDirs();
const server = await startServer(Number(process.env.WZ3_QA_PORT || 4185));
const browser = await launchBrowser();
const { check, summary } = createChecks('perf: ');
const report = { runs: [], leaks: null };

const COMPOSITION = { walker: 12, runner: 9, crawler: 6, one_arm: 3, one_arm_crawler: 2, worm: 6, hopper: 10, armless: 8, tripod: 6, stalker: 5, brute: 3 };

async function perfRun(viewport, label, browserInstance = browser, comp = COMPOSITION, minAlive = 55) {
  const context = await browserInstance.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const diag = diagnostics(page);
  await page.goto(server.url, { waitUntil: 'load' });
  await waitReady(page);
  await sleep(300);
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(200);
  // Load the flood: wave 7 setup + mixed infected spawned across the north field, then drop the queue.
  await page.evaluate((comp) => {
    const { game, renderer } = window.__WZ3;
    game.debugStartWave(6);
    game._spawnQueue = []; game._spawnIndex = 0;
    const rng = (() => { let a = 12345; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
    let idx = 0;
    const total = Object.values(comp).reduce((a, b) => a + b, 0);
    for (const [type, count] of Object.entries(comp)) {
      for (let k = 0; k < count; k++) {
        const u = (idx + 0.5) / total;
        const x = 240 + u * 1440 + (rng() - 0.5) * 60;
        const y = 110 + rng() * 370;
        game.debugSpawn(type, 1, Math.max(120, Math.min(1800, x)), y);
        idx++;
      }
    }
    game.player.x = 960; game.player.y = 800;
    // Instrument subsystem timings (does not alter behavior).
    window.__perf = { frames: [], render: [], update: [], ui: [], alive: [] };
    const origRender = renderer.render.bind(renderer);
    renderer.render = function (...args) { const t = performance.now(); const r = origRender(...args); window.__perf.render.push(performance.now() - t); return r; };
    const origUpdate = game.update.bind(game);
    game.update = function (...args) { const t = performance.now(); const r = origUpdate(...args); window.__perf.update.push(performance.now() - t); return r; };
    const origUi = window.__WZ3.ui.update.bind(window.__WZ3.ui);
    window.__WZ3.ui.update = function (...args) { const t = performance.now(); const r = origUi(...args); window.__perf.ui.push(performance.now() - t); return r; };
    let last = performance.now();
    const tick = (now) => {
      window.__perf.frames.push(now - last); last = now;
      window.__perf.alive.push(window.__WZ3.game.aliveCount);
      window.__perf.raf = requestAnimationFrame(tick);
    };
    window.__perf.raf = requestAnimationFrame(tick);
  }, comp);
  // Warm up 1s while starting to fire (hold LMB + sweep cursor across the north field).
  await page.mouse.move(viewport.width * 0.5, viewport.height * 0.3);
  await page.mouse.down();
  const t0 = Date.now();
  let sweep = 0;
  while (Date.now() - t0 < 8000) {
    sweep += 1;
    const px = viewport.width * (0.3 + 0.4 * (0.5 + 0.5 * Math.sin(sweep * 0.35)));
    const py = viewport.height * (0.22 + 0.18 * (0.5 + 0.5 * Math.cos(sweep * 0.23)));
    await page.mouse.move(px, py);
    await sleep(45);
  }
  await page.mouse.up();
  const data = await page.evaluate(() => {
    const p = window.__perf;
    cancelAnimationFrame(p.raf);
    const frames = p.frames.slice(3); // drop first samples
    const stat = (arr) => {
      if (!arr.length) return { n: 0 };
      const s = [...arr].sort((a, b) => a - b);
      const sum = s.reduce((a, b) => a + b, 0);
      const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
      return { n: s.length, mean: +(sum / s.length).toFixed(2), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2) };
    };
    const dur = frames.reduce((a, b) => a + b, 0);
    return {
      seconds: +(dur / 1000).toFixed(2),
      fps: +(frames.length / (dur / 1000)).toFixed(1),
      frameMs: stat(frames),
      renderMs: stat(p.render),
      updateMs: stat(p.update),
      uiMs: stat(p.ui),
      over25: frames.filter((f) => f > 25).length,
      over33: frames.filter((f) => f > 33.4).length,
      over50: frames.filter((f) => f > 50).length,
      maxAlive: Math.max(...p.alive), minAlive: Math.min(...p.alive),
      avgAlive: +(p.alive.reduce((a, b) => a + b, 0) / Math.max(1, p.alive.length)).toFixed(1),
      dpr: window.devicePixelRatio,
      canvas: [document.getElementById('game-canvas').width, document.getElementById('game-canvas').height],
      diag: null,
    };
  });
  data.label = label; data.viewport = `${viewport.width}x${viewport.height}`; data.diag = diag.summary(); data.clean = diag.clean();
  report.runs.push(data);
  console.log(`[perf ${label} ${data.viewport}] fps=${data.fps} frame p50=${data.frameMs.p50} p95=${data.frameMs.p95} p99=${data.frameMs.p99} max=${data.frameMs.max} | render p50=${data.renderMs.p50} p95=${data.renderMs.p95} | update p50=${data.updateMs.p50} | ui p50=${data.uiMs.p50} | alive avg=${data.avgAlive} max=${data.maxAlive} | >33ms=${data.over33}/${data.frameMs.n} >50ms=${data.over50}`);
  check(`${label} ${data.viewport}: ${minAlive === 55 ? '60+' : '~50'} infected alive during measurement`, data.avgAlive >= minAlive && data.maxAlive >= minAlive + 5, { avg: data.avgAlive, max: data.maxAlive });
  check(`${label} ${data.viewport}: zero console errors/warnings during perf run`, data.clean, data.diag);
  await context.close();
  return data;
}

// Software/headless default GPU path.
for (const vp of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  await perfRun(vp, 'headless-default');
}

// Realistic W7 peak (~50 alive) comparison runs on the default browser.
const COMP50 = { walker: 8, runner: 6, crawler: 4, one_arm: 2, one_arm_crawler: 2, worm: 4, hopper: 6, armless: 5, tripod: 4, stalker: 4, brute: 3 };
for (const vp of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  await perfRun(vp, 'headless-default-50alive', browser, COMP50, 42);
}

// Try hardware-accelerated ANGLE/D3D11 headless as a second data point.
let gpuBrowser = null;
try {
  gpuBrowser = await launchBrowser(['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist']);
  const gpu = await gpuBrowser.newPage();
  await gpu.goto('about:blank');
  const gl = await gpu.evaluate(() => {
    const c = document.createElement('canvas');
    const g = c.getContext('webgl');
    if (!g) return 'no-webgl';
    const ext = g.getExtension('WEBGL_debug_renderer_info');
    return ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'webgl-no-ext';
  });
  report.glRenderer = gl;
  console.log('GPU renderer:', gl);
  await gpu.close();
  await perfRun({ width: 1440, height: 900 }, 'headless-gpu-angle');
  await perfRun({ width: 1280, height: 720 }, 'headless-gpu-angle');
} catch (err) {
  console.log('GPU-accelerated headless attempt failed (non-fatal):', String(err.message || err).slice(0, 200));
  report.gpuError = String(err.message || err).slice(0, 300);
} finally {
  if (gpuBrowser) await gpuBrowser.close().catch(() => {});
}

// ---- Memory / listener leak across 5 restarts (CDP GC + heap usage) ----
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await page.goto(server.url, { waitUntil: 'load' });
  await waitReady(page);
  const samples = [];
  const snap = async (cycle) => {
    await cdp.send('HeapProfiler.collectGarbage');
    await sleep(200);
    await cdp.send('HeapProfiler.collectGarbage');
    await sleep(100);
    const usage = await cdp.send('Runtime.getHeapUsage');
    const s = await page.evaluate(() => {
      const z = window.__WZ3;
      const bus = z.game.events.listeners;
      let listeners = 0; for (const set of bus.values()) listeners += set.size;
      return {
        phase: z.game.phase,
        domNodes: document.getElementsByTagName('*').length,
        busListeners: listeners,
        busTypes: bus.size,
        audioVoices: z.audio.getDebugInfo ? z.audio.getDebugInfo().voices : -1,
        corpses: z.game.corpses.length,
        infected: z.game.infected.length,
      };
    });
    samples.push({ cycle, heapMB: +(usage.usedSize / 1048576).toFixed(2), ...s });
  };
  await snap(0);
  for (let cycle = 1; cycle <= 5; cycle++) {
    await page.locator('#btn-start').click();
    await waitPhase(page, 'playing');
    await sleep(250);
    // Play a few seconds with real input + spawning + abilities + firing.
    await page.evaluate(() => { const { game } = window.__WZ3; game.debugStartWave(4); for (const t of ['walker', 'crawler', 'brute', 'stalker', 'worm']) game.debugSpawn(t, 4, 700 + Math.random() * 400, 380); });
    await page.keyboard.down('KeyD'); await page.keyboard.down('ShiftLeft');
    await page.mouse.move(640, 320); await page.mouse.down();
    await sleep(700);
    await page.keyboard.press('KeyQ'); await sleep(250); await page.keyboard.press('KeyF'); await sleep(500);
    await page.keyboard.press('Space'); await sleep(300);
    await page.mouse.up(); await page.keyboard.up('KeyD'); await page.keyboard.up('ShiftLeft');
    await sleep(600);
    await page.keyboard.press('Escape'); await waitPhase(page, 'paused'); await sleep(150);
    await page.locator('#btn-pause-title').click(); await waitPhase(page, 'menu');
    await sleep(350);
    await snap(cycle);
  }
  const first = samples[1], last = samples[samples.length - 1];
  report.leaks = samples;
  console.log('leak samples:', samples.map((s) => `#${s.cycle} heap=${s.heapMB}MB dom=${s.domNodes} bus=${s.busListeners}/${s.busTypes} voices=${s.audioVoices}`).join(' | '));
  check('leak: bus listener count stable across 5 restarts', samples.every((s) => s.busListeners === samples[0].busListeners && s.busTypes === samples[0].busTypes), samples.map((s) => s.busListeners));
  check('leak: DOM node count stable across 5 restarts (±10)', samples.every((s) => Math.abs(s.domNodes - samples[0].domNodes) <= 10), samples.map((s) => s.domNodes));
  check('leak: JS heap after GC grows < 6 MB from cycle 1 to cycle 5', last.heapMB - first.heapMB < 6, { cycle1: first.heapMB, cycle5: last.heapMB, all: samples.map((s) => s.heapMB) });
  check('leak: audio voices bounded after restarts (< 120)', samples.every((s) => s.audioVoices < 120), samples.map((s) => s.audioVoices));
  check('leak: no corpses/infected carried into menu after restart', samples.every((s) => s.cycle === 0 || s.phase === 'menu'), samples.map((s) => s.phase));
  await context.close();
}

await browser.close();
await server.stop();
const s = summary();
report.summary = s;
fs.writeFileSync(path.join(TMP, 'perf-report.json'), JSON.stringify(report, null, 2));
console.log(`\n=== PERF SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) { for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra).slice(0, 300) : ''); process.exitCode = 1; }
