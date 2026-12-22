// Shared helpers for WZ-3 independent browser QA (Playwright + system Chrome).
// Runtime game stays dependency-free; Playwright is a devDependency only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TMP = process.env.WZ3_QA_TMP || path.join(process.env.TEMP || process.env.TMP || '/tmp', 'opencode', 'wz3-qa');
export const FINAL_SHOTS = path.join(ROOT, 'docs', 'screenshots', 'final');
export const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

/** Load Playwright from local node_modules, the npm npx cache, or PLAYWRIGHT_MODULE. */
export async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
    path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx', 'e41f203b7505f1fb', 'node_modules', 'playwright', 'index.mjs'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const spec = c === 'playwright' || c.startsWith('file:') ? c : pathToFileURL(c).href;
      const mod = await import(spec);
      if (mod && (mod.chromium || mod.default?.chromium)) return mod.chromium ? mod : mod.default;
    } catch { /* try next */ }
  }
  throw new Error('Playwright not found. Run: npm install --save-dev playwright (then use system Chrome via CHROME_PATH).');
}

export function chromePath() {
  for (const c of CHROME_CANDIDATES) if (c && fs.existsSync(c)) return c;
  return undefined; // let Playwright pick its bundled browser
}

export async function launchBrowser(extraArgs = []) {
  const { chromium } = await loadPlaywright();
  return chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', ...extraArgs],
  });
}

/** Start tools/serve.mjs on a port (returns {url, stop}). Uses WZ3_URL if already set. */
export async function startServer(port = 4185, prefix = '/') {
  if (process.env.WZ3_URL) return { url: process.env.WZ3_URL, stop: async () => {} };
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.mjs'), String(port)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    try {
      const r = await fetch(`${base}/`);
      if (r.ok) break;
    } catch { /* retry */ }
    await sleep(100);
  }
  return { url: `${base}${prefix}`, base, port, stop: async () => { try { child.kill(); } catch { /* ignore */ } } };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Attach console/pageerror/request diagnostics to a page. */
export function diagnostics(page, { allowExternal = false } = {}) {
  const d = { console: [], errors: [], warnings: [], pageErrors: [], failed: [], httpErrors: [], requests: [], external: [], dialogs: [] };
  page.on('console', (m) => {
    const rec = { type: m.type(), text: m.text(), loc: m.location() };
    d.console.push(rec);
    if (m.type() === 'error') d.errors.push(rec.text);
    if (m.type() === 'warning') d.warnings.push(rec.text);
  });
  page.on('pageerror', (e) => d.pageErrors.push(String(e?.stack || e)));
  page.on('requestfailed', (r) => d.failed.push(`${r.method()} ${r.url()} :: ${r.failure()?.errorText || 'failed'}`));
  page.on('response', (r) => {
    if (r.status() >= 400) d.httpErrors.push(`${r.status()} ${r.url()}`);
  });
  const isLocalHost = (host) => host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  page.on('request', (r) => {
    const u = r.url();
    d.requests.push(u);
    if (!u.startsWith('data:') && !u.startsWith('blob:')) {
      try {
        const parsed = new URL(u);
        const pageOrigin = d.origin || (page.url().startsWith('http') ? new URL(page.url()).origin : null);
        if (!isLocalHost(parsed.hostname) && parsed.origin !== pageOrigin) d.external.push(u);
      } catch { /* ignore */ }
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      try { d.origin = new URL(frame.url()).origin; } catch { /* ignore */ }
    }
  });
  page.on('dialog', async (dlg) => { d.dialogs.push(`${dlg.type()}: ${dlg.message()}`); await dlg.dismiss().catch(() => {}); });
  d.clean = () => d.errors.length === 0 && d.warnings.length === 0 && d.pageErrors.length === 0 && d.failed.length === 0 && d.httpErrors.length === 0 && (allowExternal || d.external.length === 0);
  d.summary = () => ({ errors: d.errors.slice(0, 5), warnings: d.warnings.slice(0, 5), pageErrors: d.pageErrors.slice(0, 3), failed: d.failed.slice(0, 5), httpErrors: d.httpErrors.slice(0, 5), external: d.external.slice(0, 5) });
  return d;
}

/** Tiny assertion recorder shared by QA scripts. */
export function createChecks(prefix = '') {
  const results = [];
  const check = (name, cond, extra) => {
    const pass = !!cond;
    results.push({ name, pass, extra: pass ? undefined : extra });
    const line = `${pass ? 'PASS' : 'FAIL'} ${prefix}${name}${pass || extra === undefined ? '' : ' :: ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))}`;
    console.log(line);
    return pass;
  };
  const eq = (name, actual, expected) => check(name, Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
  const summary = () => {
    const passed = results.filter((r) => r.pass).length;
    const failed = results.length - passed;
    return { total: results.length, passed, failed, failures: results.filter((r) => !r.pass) };
  };
  return { check, eq, results, summary };
}

/** Wait until fn() is truthy in the page (fn is evaluated in browser context). */
export async function waitFor(page, fn, arg, timeout = 8000, label = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await page.evaluate(fn, arg);
      if (v) return v;
    } catch { /* context may be navigating */ }
    await sleep(50);
  }
  throw new Error(`waitFor timeout (${label}) after ${timeout}ms`);
}

/** Wait for game phase AND the UI reflecting it (body[data-phase]). */
export async function waitPhase(page, phase, timeout = 8000) {
  return waitFor(page, (ph) => {
    const z = window.__WZ3;
    return !!(z && z.game && z.game.phase === ph && document.body.dataset.phase === ph);
  }, phase, timeout, `phase=${phase}`);
}

/** Wait for __WZ3.ready. */
export async function waitReady(page, timeout = 15000) {
  await page.waitForFunction(() => window.__WZ3 && window.__WZ3.ready === true, null, { timeout });
}

/** Read the full game state snapshot relevant for QA from the page. */
export async function gameState(page) {
  return page.evaluate(() => {
    const { game, renderer, audio } = window.__WZ3;
    const p = game.player;
    return {
      phase: game.phase, time: game.time, waveIndex: game.waveIndex, waveElapsed: game.waveElapsed,
      enemiesRemaining: game.enemiesRemaining, aliveCount: game.aliveCount, kills: game.kills, score: game.score,
      wallIntegrity: game.wallIntegrity, upgradePicks: game.upgradePicks.slice(),
      player: { x: p.x, y: p.y, hp: p.hp, maxHp: p.maxHp, angle: p.angle, weaponIndex: p.weaponIndex, reloading: p.reloading, reloadTimer: p.reloadTimer, ammo: p.weapons[p.weaponIndex].ammo, mag: p.weapons[p.weaponIndex].mag, weapon: p.weapons[p.weaponIndex].id, interact: p.interact ? { type: p.interact.type, progress: p.interact.progress } : null, alive: p.alive },
      squad: game.squad.map((s) => ({ id: s.id, state: s.state, hp: s.hp, maxHp: s.maxHp, downedTimer: s.downedTimer, reviveProgress: s.reviveProgress, x: s.x, y: s.y })),
      wall: game.wall.map((s) => ({ hp: s.hp, maxHp: s.maxHp, breached: s.breached })),
      infected: game.infected.map((i) => ({ id: i.id, type: i.type, x: i.x, y: i.y, hp: i.hp, state: i.state, side: i.side, targetKind: i.targetKind })),
      flare: game.flare ? { x: game.flare.x, y: game.flare.y, radius: game.flare.radius, timeLeft: game.flare.timeLeft } : null,
      strike: game.strike ? { x: game.strike.x, y: game.strike.y, radius: game.strike.radius, timer: game.strike.timer, active: game.strike.active } : null,
      aim: { x: game.aimX, y: game.aimY },
      result: game.result ? { outcome: game.result.outcome, reason: game.result.reason, stats: game.result.stats } : null,
      audio: audio ? { muted: audio.isMuted(), volume: audio.getVolume(), info: typeof audio.getDebugInfo === 'function' ? audio.getDebugInfo() : null, level: typeof audio.getLevel === 'function' ? audio.getLevel() : null } : null,
      cam: renderer ? { x: renderer.camera.x, y: renderer.camera.y } : null,
    };
  });
}

/** Viewport-space center of an element, or null if hidden/zero-size. */
export async function elementInfo(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const hidden = el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || r.width < 1 || r.height < 1;
    return { hidden, x: r.x, y: r.y, w: r.width, h: r.height, text: (el.innerText || el.textContent || '').trim().slice(0, 200), ariaHidden: el.getAttribute('aria-hidden'), inert: el.hasAttribute('inert'), opacity: +cs.opacity };
  }, selector);
}

/** Check that a set of selectors' visible rects lie inside the viewport and do not overlap each other. */
export async function layoutAudit(page, selectors, { overlap = true, margin = 1 } = {}) {
  return page.evaluate(({ sels, doOverlap, m }) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const out = { vw, vh, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, bodyScrollW: document.body.scrollWidth, bodyScrollH: document.body.scrollHeight, items: [], overlaps: [], outOfView: [] };
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) { out.items.push({ sel, missing: true }); continue; }
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const visible = !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.01 && r.width > 0 && r.height > 0;
      const item = { sel, visible, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
      out.items.push(item);
      if (visible && (r.left < -m || r.top < -m || r.right > vw + m || r.bottom > vh + m)) out.outOfView.push(item);
    }
    if (doOverlap) {
      const vis = out.items.filter((i) => i.visible && !i.missing);
      for (let a = 0; a < vis.length; a++) for (let b = a + 1; b < vis.length; b++) {
        const A = vis[a], B = vis[b];
        const ox = Math.min(A.right, B.right) - Math.max(A.x, B.x);
        const oy = Math.min(A.bottom, B.bottom) - Math.max(A.y, B.y);
        if (ox > 3 && oy > 3) out.overlaps.push({ a: A.sel, b: B.sel, ox: Math.round(ox), oy: Math.round(oy) });
      }
    }
    return out;
  }, { sels: selectors, doOverlap: overlap, m: margin });
}

export function ensureDirs() {
  for (const d of [TMP, FINAL_SHOTS, path.join(TMP, 'shots')]) fs.mkdirSync(d, { recursive: true });
}

export async function shot(page, filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await page.screenshot({ path: filePath });
  return filePath;
}
