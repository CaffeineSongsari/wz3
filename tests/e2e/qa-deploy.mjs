// Deploy-readiness QA: static audit for relative URLs + real browser run under a /wz3/ subpath.
// Usage: node tests/e2e/qa-deploy.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, TMP, ensureDirs, launchBrowser, diagnostics, createChecks, waitFor, waitPhase, waitReady, sleep,
} from './lib.mjs';

ensureDirs();
const { check, summary } = createChecks('deploy: ');
const port = Number(process.env.WZ3_SUBPATH_PORT || 4186);
const prefix = '/wz3/';

// ---- Static audit ----
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const refs = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
const nonData = refs.filter((u) => !u.startsWith('data:') && !u.startsWith('#'));
check('index.html: all src/href references are relative (no leading slash, no scheme)', nonData.every((u) => !/^(https?:)?\/\//i.test(u) && !u.startsWith('/')), nonData);
check('index.html: references ./styles and ./src/main.js', nonData.some((u) => u.startsWith('./styles/')) && nonData.includes('./src/main.js'), nonData);
check('index.html: no external http(s) references outside data: URIs', !/(src|href)\s*=\s*["']https?:/i.test(html));
check('index.html: no inline <script> code (all JS in modules)', !/<script(?![^>]*type="module"[^>]*src=)[^>]*>[\s\S]*?<\/script>/i.test(html.replace(/<script[^>]*src=[^>]*><\/script>/gi, '')));
const cssFiles = fs.readdirSync(path.join(ROOT, 'styles')).filter((f) => f.endsWith('.css'));
let cssBad = [];
for (const f of cssFiles) {
  const txt = fs.readFileSync(path.join(ROOT, 'styles', f), 'utf8');
  const urls = [...txt.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map((m) => m[1]).filter((u) => !u.startsWith('data:'));
  for (const u of urls) if (/^(https?:)?\/\//i.test(u) || u.startsWith('/')) cssBad.push(`${f}: ${u}`);
}
check('styles/*.css: no absolute/external url() references', cssBad.length === 0, cssBad);
const jsFiles = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) jsFiles.push(p); } };
walk(path.join(ROOT, 'src'));
let jsBad = [];
for (const f of jsFiles) {
  const txt = fs.readFileSync(f, 'utf8');
  if (/https?:\/\//i.test(txt)) jsBad.push(`${path.relative(ROOT, f)}: http(s) URL literal`);
  if (/\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource\s*\(/.test(txt)) jsBad.push(`${path.relative(ROOT, f)}: network API usage`);
}
check('src/**: no http(s) URL literals and no fetch/XHR/WebSocket/EventSource usage', jsBad.length === 0, jsBad);
check('repo: .nojekyll present (GitHub Pages serves files starting with _)', fs.existsSync(path.join(ROOT, '.nojekyll')));
check('fonts: local WOFF2 files present with OFL licenses', fs.existsSync(path.join(ROOT, 'assets/fonts/barlow-condensed-700.woff2')) && fs.existsSync(path.join(ROOT, 'assets/fonts/OFL-BarlowCondensed.txt')) && fs.existsSync(path.join(ROOT, 'assets/fonts/OFL-IBMPlexMono.txt')));

// ---- Subpath browser run ----
const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve-subpath.mjs'), String(port), prefix], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`${base}${prefix}`); if (r.ok) break; } catch { /* retry */ }
  await sleep(100);
}
// Root should 404 (proves the test would catch absolute-path regressions).
const rootStatus = (await fetch(`${base}/`)).status;
check('subpath server: root / returns 404 (absolute paths would fail loudly)', rootStatus === 404, rootStatus);

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();
const diag = diagnostics(page);
const bad404 = [];
page.on('response', (r) => { if (r.status() >= 400) bad404.push(`${r.status()} ${r.url()}`); });
await page.goto(`${base}${prefix}`, { waitUntil: 'load' });
await waitReady(page);
await sleep(500);
check('subpath: page boots under /wz3/ with __WZ3.ready', await page.evaluate(() => window.__WZ3?.ready === true));
const reqs = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
const expectedOrigin = `${base}${prefix}`;
check('subpath: every resource request is under /wz3/ (no root-absolute URLs)', reqs.length > 0 && reqs.every((u) => u.startsWith(expectedOrigin)), reqs.filter((u) => !u.startsWith(expectedOrigin)));
check('subpath: fonts load under subpath', await page.evaluate(() => document.fonts.status === 'loaded' && document.fonts.check('700 40px "Barlow Condensed"') && document.fonts.check('400 14px "IBM Plex Mono"')));
check('subpath: title visible, no errors', await page.locator('#screen-title').isVisible() && diag.clean(), { diag: diag.summary(), bad404 });
// Start a run + play a bit under the subpath.
await page.locator('#btn-start').click();
await waitPhase(page, 'playing');
await sleep(400);
await page.keyboard.down('KeyD'); await sleep(250); await page.keyboard.up('KeyD');
await page.mouse.move(640, 300);
await page.mouse.down(); await sleep(350); await page.mouse.up();
await sleep(200);
const st = await page.evaluate(() => ({ phase: window.__WZ3.game.phase, time: window.__WZ3.game.time, audio: window.__WZ3.audio.getDebugInfo().state, shots: window.__WZ3.game.player.weapons[0].ammo }));
check('subpath: run starts and accepts input/audio under /wz3/', st.phase === 'playing' && st.time > 0.4 && st.audio === 'running' && st.shots < 30, st);
check('subpath: zero console errors/warnings/page errors/failed requests', diag.clean() && bad404.length === 0, { diag: diag.summary(), bad404 });
await context.close();
await browser.close();
child.kill();

const s = summary();
fs.writeFileSync(path.join(TMP, 'deploy-summary.json'), JSON.stringify(s, null, 2));
console.log(`\n=== DEPLOY SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) { for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra) : ''); process.exitCode = 1; }
