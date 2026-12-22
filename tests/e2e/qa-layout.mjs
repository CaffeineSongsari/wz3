// Responsive / overflow / overlap audit at 1024×640, 1280×720, 1440×900, 1920×1080.
// Usage: node tests/e2e/qa-layout.mjs
import path from 'node:path';
import fs from 'node:fs';
import {
  TMP, ensureDirs, startServer, launchBrowser, diagnostics, createChecks,
  waitFor, waitPhase, waitReady, layoutAudit, sleep, shot,
} from './lib.mjs';

ensureDirs();
const SHOTS = path.join(TMP, 'layout');
fs.mkdirSync(SHOTS, { recursive: true });
const server = await startServer(Number(process.env.WZ3_QA_PORT || 4185));
const browser = await launchBrowser();
const { check, summary } = createChecks('layout: ');
const VIEWPORTS = [[1024, 640], [1280, 720], [1440, 900], [1920, 1080]];
const report = {};

const noScroll = (a) => a.scrollW <= a.vw + 1 && a.scrollH <= a.vh + 1 && a.bodyScrollW <= a.vw + 1 && a.bodyScrollH <= a.vh + 1;

async function fontSizes(page, selectors) {
  return page.evaluate((sels) => {
    const out = {};
    for (const s of sels) {
      const el = document.querySelector(s);
      out[s] = el ? { size: parseFloat(getComputedStyle(el).fontSize), text: (el.innerText || '').slice(0, 24) } : null;
    }
    return out;
  }, selectors);
}

for (const [W, H] of VIEWPORTS) {
  const tag = `${W}x${H}`;
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const diag = diagnostics(page);
  await page.goto(server.url, { waitUntil: 'load' });
  await waitReady(page);
  await sleep(400);
  const rep = { viewports: {} };
  report[tag] = rep;

  // ---- TITLE ----
  const titleSel = ['#btn-start', '#btn-howto', '.audio-console--title', '.title-hero', '.title-logo', '.title-lore', '.title-tagline', '.title-chrome--top', '.title-chrome--bottom'];
  const tAudit = await layoutAudit(page, titleSel, { overlap: false });
  rep.title = tAudit;
  check(`${tag} title: no page scrollbars`, noScroll(tAudit), { scroll: [tAudit.scrollW, tAudit.scrollH], vp: [W, H] });
  check(`${tag} title: all key elements inside viewport`, tAudit.outOfView.length === 0 && !tAudit.items.some((i) => i.missing || !i.visible), { out: tAudit.outOfView, items: tAudit.items.filter((i) => !i.visible || i.missing) });
  const tOverlap = await layoutAudit(page, ['#btn-start', '#btn-howto', '.audio-console--title', '.title-lore', '.title-tagline', '.title-chrome--bottom'], { overlap: true });
  check(`${tag} title: no overlapping hero blocks/buttons/audio console`, tOverlap.overlaps.length === 0, tOverlap.overlaps);
  const tFonts = await fontSizes(page, ['.title-lore', '.tagline-main', '.title-logo .logo-ko', '#btn-start .btn-primary-label']);
  rep.titleFonts = tFonts;
  check(`${tag} title: Korean body copy readable (>= 13px)`, tFonts['.title-lore'].size >= 13, tFonts['.title-lore']);
  check(`${tag} title: logo large (>= 56px)`, tFonts['.title-logo .logo-ko'].size >= 56, tFonts['.title-logo .logo-ko']);
  await shot(page, path.join(SHOTS, `title-${tag}.png`));

  // ---- HOWTO ----
  await page.locator('#btn-howto').click();
  await waitFor(page, () => !document.getElementById('screen-howto').hidden, null, 2000, 'howto');
  await sleep(300);
  const hAudit = await layoutAudit(page, ['#screen-howto .howto-panel', '.howto-head', '.howto-grid', '.howto-foot', '#btn-howto-close', '#btn-howto-close-foot', '#btn-howto-start', '#howto-controls-body', '#howto-tips'], { overlap: false });
  rep.howto = hAudit;
  const howtoFit = await page.evaluate(() => {
    const p = document.querySelector('#screen-howto .howto-panel');
    const g = document.querySelector('.howto-grid');
    const f = document.querySelector('.howto-foot');
    const pr = p.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    return {
      panelScroll: [p.scrollWidth, p.scrollHeight, p.clientWidth, p.clientHeight],
      gridScroll: [g.scrollWidth, g.scrollHeight, g.clientWidth, g.clientHeight],
      footBottom: Math.round(fr.bottom), panelBottom: Math.round(pr.bottom), panelTop: Math.round(pr.top),
      vh: innerHeight, vw: innerWidth,
    };
  });
  rep.howtoFit = howtoFit;
  check(`${tag} howto: no page scrollbars`, noScroll(hAudit), { scroll: [hAudit.scrollW, hAudit.scrollH] });
  check(`${tag} howto: panel fits inside viewport (no clipping)`, howtoFit.panelTop >= 0 && howtoFit.footBottom <= H + 1 && howtoFit.footBottom <= howtoFit.panelBottom + 1, howtoFit);
  check(`${tag} howto: panel needs no internal scrolling (content fits)`, howtoFit.panelScroll[1] <= howtoFit.panelScroll[3] + 1 && howtoFit.gridScroll[1] <= howtoFit.gridScroll[3] + 1, howtoFit);
  check(`${tag} howto: all controls/close/start buttons inside viewport`, hAudit.outOfView.length === 0 && !hAudit.items.some((i) => i.missing || !i.visible), { out: hAudit.outOfView, missing: hAudit.items.filter((i) => !i.visible || i.missing) });
  const hFonts = await fontSizes(page, ['#howto-goal-detail', '.howto-tips p', '#howto-controls-body td', '.howto-title']);
  rep.howtoFonts = hFonts;
  check(`${tag} howto: body copy readable (>= 13px)`, hFonts['#howto-goal-detail'].size >= 13 && hFonts['.howto-tips p'].size >= 13 && hFonts['#howto-controls-body td'].size >= 13, hFonts);
  await shot(page, path.join(SHOTS, `howto-${tag}.png`));
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.getElementById('screen-howto').hidden, null, 2000, 'howto closed');
  await sleep(200);

  // ---- PLAYING HUD (worst-case alerts: low HP, breach, warn segment, revive prompt, subtitle) ----
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(350);
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(5); // wave 6: mixed archetypes + brutes
    const seg = game.wall;
    game.damageWall(seg[1], 140, null); // warn
    game.damageWall(seg[3], 999, null); // breach
    game.player.hp = 22; // low HP
    game.damageSurvivor(game.squad[0], 999, null); // downed card
    game.squad[0].downedTimer = 17.4;
    // Player near the downed squadmate (anchor 640, 632) → revive prompt while holding E.
    game.player.x = 655; game.player.y = 660;
    for (const [type, x, y] of [['brute', 520, 470], ['brute', 1400, 465], ['stalker', 900, 470], ['crawler', 760, 480], ['one_arm_crawler', 1150, 485], ['worm', 1000, 500], ['tripod', 300, 480], ['armless', 1600, 490]]) {
      const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 2.5;
    }
    game.setSubtitle('파쇄자가 둘이다. 벽이 버티기 어렵다. 구획을 골라 버텨라.', { speaker: 'WZ-3', tone: 'radio', duration: 6 });
  });
  await page.keyboard.down('KeyE');
  await sleep(450);
  const hudSel = ['.hud-wave', '.hud-telemetry', '#hud-mute', '.hud-wall', '.hud-vitals', '.hud-weapon', '.hud-abilities', '.hud-right', '.hud-prompt', '.hud-subtitle'];
  const hudAudit = await layoutAudit(page, hudSel, { overlap: true });
  rep.hud = hudAudit;
  check(`${tag} HUD: no page scrollbars during play`, noScroll(hudAudit), { scroll: [hudAudit.scrollW, hudAudit.scrollH] });
  check(`${tag} HUD: all panels inside viewport`, hudAudit.outOfView.length === 0, hudAudit.outOfView);
  check(`${tag} HUD: no overlapping panels (incl. prompt + subtitle + alert wall + squad)`, hudAudit.overlaps.length === 0, hudAudit.overlaps);
  const hudFonts = await fontSizes(page, ['#hud-hp-num', '#hud-ammo', '#hud-wave-name', '#hud-prompt-text', '#hud-subtitle-text', '.squad-name', '.squad-role', '.ability-name']);
  rep.hudFonts = hudFonts;
  check(`${tag} HUD: key Korean labels readable (>= 12px)`, hudFonts['#hud-wave-name'].size >= 16 && hudFonts['#hud-prompt-text'].size >= 13 && hudFonts['.squad-name'].size >= 13 && hudFonts['.ability-name'].size >= 11, hudFonts);
  // QA-R1-06: weapon class micro-label must not truncate (e.g. "SLOT 01 // ASSAULT R…").
  const wc = await page.evaluate(() => {
    const el = document.getElementById('hud-weapon-class');
    if (!el) return null;
    const wrap = el.closest('.micro') || el;
    const cs = getComputedStyle(el);
    return { text: el.textContent.trim(), scrollW: el.scrollWidth, clientW: el.clientWidth, wrapScroll: wrap.scrollWidth, wrapClient: wrap.clientWidth, overflow: cs.textOverflow, ws: cs.whiteSpace };
  });
  check(`${tag} HUD: weapon class label not truncated`, !!wc && wc.text.length > 0 && wc.scrollW <= wc.clientW + 1 && wc.wrapScroll <= wc.wrapClient + 1, wc);
  check(`${tag} HUD: low HP + breach alert states active`, await page.evaluate(() => document.getElementById('hud').classList.contains('hud--low-hp') && document.getElementById('hud').classList.contains('hud--wall-critical')));
  await shot(page, path.join(SHOTS, `hud-${tag}.png`));
  await page.keyboard.up('KeyE');

  // ---- PAUSE ----
  await page.keyboard.press('Escape');
  await waitPhase(page, 'paused');
  await sleep(350);
  const pauseSel = ['#screen-pause .pause-panel', '#pause-title', '#btn-resume', '#btn-restart', '#btn-pause-title', '#pause-controls-list', '#pause-tip', '#screen-pause [data-audio-console]'];
  const pAudit = await layoutAudit(page, pauseSel, { overlap: false });
  rep.pause = pAudit;
  const pauseFit = await page.evaluate(() => {
    const p = document.querySelector('#screen-pause .pause-panel');
    const r = p.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), scrollH: p.scrollHeight, clientH: p.clientHeight, scrollW: p.scrollWidth, clientW: p.clientWidth, vh: innerHeight, vw: innerWidth };
  });
  rep.pauseFit = pauseFit;
  check(`${tag} pause: no page scrollbars`, noScroll(pAudit), { scroll: [pAudit.scrollW, pAudit.scrollH] });
  check(`${tag} pause: panel inside viewport, no clipping`, pauseFit.top >= 0 && pauseFit.bottom <= H + 1 && pauseFit.left >= 0 && pauseFit.right <= W + 1, pauseFit);
  check(`${tag} pause: panel needs no internal scrolling`, pauseFit.scrollH <= pauseFit.clientH + 1, pauseFit);
  check(`${tag} pause: buttons/controls inside viewport`, pAudit.outOfView.length === 0 && !pAudit.items.some((i) => i.missing || !i.visible), { out: pAudit.outOfView, missing: pAudit.items.filter((i) => !i.visible || i.missing) });
  const pOverlap = await layoutAudit(page, ['#btn-resume', '#btn-restart', '#btn-pause-title', '#screen-pause [data-audio-console]', '#pause-controls-list'], { overlap: true });
  check(`${tag} pause: no overlapping controls`, pOverlap.overlaps.length === 0, pOverlap.overlaps);
  await shot(page, path.join(SHOTS, `pause-${tag}.png`));
  await page.locator('#btn-resume').click();
  await waitPhase(page, 'playing');

  // ---- UPGRADE ----
  await page.evaluate(() => window.__WZ3.game.debugClearWave());
  await waitPhase(page, 'upgrade');
  await sleep(500);
  const upSel = ['#upgrade-title', '#upgrade-prompt', '#upgrade-grid .upgrade-card:nth-child(1)', '#upgrade-grid .upgrade-card:nth-child(2)', '#upgrade-grid .upgrade-card:nth-child(3)', '#upgrade-hint'];
  const uAudit = await layoutAudit(page, upSel, { overlap: true });
  rep.upgrade = uAudit;
  const upFit = await page.evaluate(() => {
    const g = document.querySelector('#upgrade-grid');
    const cards = [...document.querySelectorAll('#upgrade-grid .upgrade-card')].map((c) => { const r = c.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), scrollH: c.scrollHeight, clientH: c.clientHeight, text: c.innerText.length }; });
    const r = g.getBoundingClientRect();
    return { grid: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), scrollH: g.scrollHeight, clientH: g.clientHeight }, cards, vw: innerWidth, vh: innerHeight };
  });
  rep.upgradeFit = upFit;
  check(`${tag} upgrade: no page scrollbars`, noScroll(uAudit), { scroll: [uAudit.scrollW, uAudit.scrollH] });
  check(`${tag} upgrade: 3 cards + header inside viewport, no overlap`, uAudit.outOfView.length === 0 && uAudit.overlaps.length === 0 && upFit.cards.length === 3 && upFit.cards.every((c) => c.top >= 0 && c.bottom <= H + 1 && c.left >= 0 && c.right <= W + 1), { out: uAudit.outOfView, overlaps: uAudit.overlaps, cards: upFit.cards });
  check(`${tag} upgrade: cards need no internal clipping (scrollH <= clientH)`, upFit.cards.every((c) => c.scrollH <= c.clientH + 1), upFit.cards);
  const uFonts = await fontSizes(page, ['.upgrade-card .upgrade-desc', '.upgrade-card .upgrade-name', '.upgrade-card .upgrade-flavor']);
  rep.upgradeFonts = uFonts;
  check(`${tag} upgrade: card copy readable (desc >= 12px)`, uFonts['.upgrade-card .upgrade-desc'].size >= 12, uFonts);
  await shot(page, path.join(SHOTS, `upgrade-${tag}.png`));
  await page.keyboard.press('Digit1');
  await waitPhase(page, 'playing');

  // ---- VICTORY ----
  await page.evaluate(() => { const { game } = window.__WZ3; game.debugStartWave(6); game.debugClearWave(); });
  await waitPhase(page, 'victory');
  await sleep(500);
  const resSel = ['#result-title', '#result-reason', '#result-flavor', '#result-emblem-letter', '#btn-result-retry', '#btn-result-title', '[data-stat-value="time"]', '[data-stat-value="kills"]', '[data-stat-value="score"]', '[data-stat-value="weapon"]'];
  const vAudit = await layoutAudit(page, resSel, { overlap: false });
  rep.victory = vAudit;
  const vFit = await page.evaluate(() => {
    const panel = document.querySelector('#screen-result .result-panel') || document.querySelector('#screen-result .screen-result-panel') || document.querySelector('#screen-result > *');
    const r = panel.getBoundingClientRect();
    return { cls: panel.className, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), scrollH: panel.scrollHeight, clientH: panel.clientHeight, vw: innerWidth, vh: innerHeight };
  });
  rep.victoryFit = vFit;
  check(`${tag} victory: no page scrollbars`, noScroll(vAudit), { scroll: [vAudit.scrollW, vAudit.scrollH] });
  check(`${tag} victory: all key content inside viewport`, vAudit.outOfView.length === 0 && !vAudit.items.some((i) => i.missing || !i.visible), { out: vAudit.outOfView, missing: vAudit.items.filter((i) => !i.visible || i.missing) });
  check(`${tag} victory: result panel fits viewport without clipping`, vFit.top >= 0 && vFit.bottom <= H + 1 && vFit.left >= 0 && vFit.right <= W + 1, vFit);
  const vFonts = await fontSizes(page, ['#result-title', '#result-reason', '.result-stat .stat-label', '.rank-desc']);
  rep.victoryFonts = vFonts;
  await shot(page, path.join(SHOTS, `victory-${tag}.png`));

  // ---- DEFEAT (player_down) ----
  await page.locator('#btn-result-retry').click();
  await waitPhase(page, 'playing');
  await sleep(200);
  await page.evaluate(() => { const { game } = window.__WZ3; game.player.invuln = 0; game.damageSurvivor(game.player, 999, null); });
  await waitPhase(page, 'defeat');
  await sleep(500);
  const dAudit = await layoutAudit(page, resSel, { overlap: false });
  rep.defeat = dAudit;
  check(`${tag} defeat: no page scrollbars`, noScroll(dAudit), { scroll: [dAudit.scrollW, dAudit.scrollH] });
  check(`${tag} defeat: all key content inside viewport`, dAudit.outOfView.length === 0 && !dAudit.items.some((i) => i.missing || !i.visible), { out: dAudit.outOfView, missing: dAudit.items.filter((i) => !i.visible || i.missing) });
  await shot(page, path.join(SHOTS, `defeat-${tag}.png`));

  check(`${tag}: zero console errors/warnings/page errors across all screens`, diag.clean(), diag.summary());
  await context.close();
}

await browser.close();
await server.stop();
const s = summary();
fs.writeFileSync(path.join(TMP, 'layout-summary.json'), JSON.stringify({ summary: s, report }, null, 2));
console.log(`\n=== LAYOUT SUMMARY: ${s.passed}/${s.total} passed, ${s.failed} failed ===`);
if (s.failed) {
  for (const f of s.failures) console.log('  FAILED:', f.name, f.extra !== undefined ? JSON.stringify(f.extra).slice(0, 500) : '');
  process.exitCode = 1;
}
