// Round 2 screenshot capture (PNG candidates for QA visual review; 1440×900 + 1280×720).
// Usage: WZ3_QA_PORT=4187 node tests/e2e/qa-shots.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  TMP, ensureDirs, startServer, launchBrowser, diagnostics, waitFor, waitPhase, waitReady, sleep,
} from './lib.mjs';

ensureDirs();
const OUT = path.join(TMP, 'final-png-r2');
fs.mkdirSync(OUT, { recursive: true });
const server = await startServer(Number(process.env.WZ3_QA_PORT || 4187));
const browser = await launchBrowser();
const allDiag = [];

async function open(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const diag = diagnostics(page);
  allDiag.push(diag);
  await page.goto(server.url, { waitUntil: 'load' });
  await waitReady(page);
  await sleep(600);
  return { context, page, diag };
}
const snap = async (page, name) => {
  const p = path.join(OUT, name + '.png');
  await page.screenshot({ path: p });
  console.log('shot', name);
  return p;
};
const aimWorld = async (page, wx, wy) => {
  const c = await page.evaluate(([x, y]) => { const cam = window.__WZ3.renderer.camera; const p = cam.worldToClient ? cam.worldToClient(x, y) : cam.worldToScreen(x, y); return { x: Math.max(2, Math.min(innerWidth - 2, p.x)), y: Math.max(2, Math.min(innerHeight - 2, p.y)) }; }, [wx, wy]);
  await page.mouse.move(c.x, c.y);
  return c;
};
const holdFire = async (page, ms, worldFn) => {
  await page.mouse.down();
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (worldFn) { const w = await page.evaluate(worldFn); if (w) await aimWorld(page, w.x, w.y); }
    await sleep(60);
  }
  await page.mouse.up();
};

// ---------------------------------------------------------------------------
// A) Title (1440, 1280), howto (1280)
// ---------------------------------------------------------------------------
{
  const { context, page } = await open({ width: 1440, height: 900 });
  await snap(page, '01-title-1440');
  await context.close();
}
{
  const { context, page } = await open({ width: 1280, height: 720 });
  await snap(page, '02-title-1280');
  await page.locator('#btn-howto').click();
  await sleep(450);
  await snap(page, '16-howto-1280');
  await context.close();
}

// ---------------------------------------------------------------------------
// B) 1440×900 gameplay scenes
// ---------------------------------------------------------------------------
{
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  // --- Real wave-1 opening: no staging. Wait for first contact (~3.8s) and fire a short burst. ---
  await sleep(3900);
  await holdFire(page, 320, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead) continue; const d = Math.hypot(i.x - p.x, i.y - p.y); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(50);
  await snap(page, '03-wave1-opening-real-1440');

  // --- Wave 4 mid-fight: mixed archetypes + brutes at the wall ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(3);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.player.x = 840; game.player.y = 700;
    const place = [
      ['brute', 760, 486], ['brute', 1260, 486],
      ['crawler', 560, 505], ['crawler', 1110, 500], ['one_arm_crawler', 905, 512], ['worm', 1420, 506],
      ['armless', 640, 440], ['tripod', 1030, 445], ['one_arm', 460, 400], ['walker', 1330, 390],
      ['runner', 840, 330], ['hopper', 1180, 310], ['stalker', 980, 290],
      ['crawler', 700, 330], ['walker', 1500, 450], ['one_arm_crawler', 320, 470],
    ];
    for (const [type, x, y] of place) game.debugSpawn(type, 1, x, y);
  });
  await sleep(1500);
  await holdFire(page, 520, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead) continue; const d = Math.hypot(i.x - p.x, i.y - p.y) - (i.isBrute ? 120 : 0); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(40);
  await snap(page, '04-midfight-mixed-brutes-1440');

  // --- Wave 3: brute reaches the wall and lands a hit while under fire ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(2);
    game._spawnQueue = []; game._spawnIndex = 0;
    const [anchor] = game.debugSpawn('walker', 1, 60, 60); anchor.demo = true;
    game.player.x = 840; game.player.y = 690;
    game.damageWall(game.wall[2], 64, null); // one hit already landed (156/220)
    const [brute] = game.debugSpawn('brute', 1, 960, 486);
    window.__qaBruteId = brute.id;
    const cast = [['crawler', 560, 500], ['crawler', 1350, 495], ['hopper', 430, 420], ['hopper', 1500, 430], ['tripod', 1160, 470], ['armless', 760, 450], ['worm', 1020, 500], ['one_arm', 640, 380], ['one_arm_crawler', 860, 505], ['walker', 1260, 380], ['runner', 1120, 330], ['walker', 300, 450]];
    for (const [type, x, y] of cast) game.debugSpawn(type, 1, x, y);
    window.__qaHits = 0;
    game.events.on('wall_hit', () => { window.__qaHits++; });
  });
  // Fire continuously at the brute; wait until it lands its first (fresh) hit, then snap during the next wind-up.
  await page.mouse.move(720, 330);
  await page.mouse.down();
  const tBrute = Date.now();
  while (Date.now() - tBrute < 6000) {
    const w = await page.evaluate(() => { const g = window.__WZ3.game; const b = g.infected.find((i) => i.id === window.__qaBruteId); return b ? { x: b.x, y: b.y, hits: window.__qaHits } : { hits: window.__qaHits }; });
    if (w.x) await aimWorld(page, w.x, w.y);
    if (w.hits >= 1) break;
    await sleep(50);
  }
  await sleep(420);
  await snap(page, '05a-wave3-brute-wall-hit-1440');
  await sleep(500);
  await snap(page, '05b-wave3-brute-second-hit-1440');
  await page.mouse.up();

  // --- Wave 7 horde: 60+ mixed silhouettes incl. 3 brutes at the wall ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(6);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.player.x = 840; game.player.y = 700;
    const comp = { walker: 10, runner: 8, crawler: 5, one_arm: 3, one_arm_crawler: 2, worm: 5, hopper: 8, armless: 6, tripod: 5, stalker: 4, brute: 3 };
    let idx = 0; const total = Object.values(comp).reduce((a, b) => a + b, 0);
    let a = 777; const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
    for (const [type, count] of Object.entries(comp)) {
      for (let k = 0; k < count; k++) {
        const u = (idx + 0.5) / total; idx++;
        const x = 260 + u * 1400 + (rnd() - 0.5) * 70;
        const y = 250 + rnd() * 260;
        game.debugSpawn(type, 1, Math.max(140, Math.min(1780, x)), y);
      }
    }
    let bi = 0;
    for (const inf of game.infected) { if (inf.isBrute) { inf.x = [640, 980, 1330][bi++ % 3]; inf.y = 486; } }
  });
  await sleep(1200);
  await holdFire(page, 620, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead) continue; const d = Math.hypot(i.x - p.x, i.y - p.y) - (i.isBrute ? 160 : 0); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(40);
  await snap(page, '06-horde-wave7-1440');

  // --- Lure + orbital strike FX (non-final wave + inert anchor so the wave does not clear) ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(2);
    game._spawnQueue = []; game._spawnIndex = 0;
    const [anchor] = game.debugSpawn('walker', 1, 60, 60); anchor.demo = true;
    game.player.x = 840; game.player.y = 720;
    const pos = [[900, 360], [960, 330], [1020, 370], [870, 410], [1050, 420], [960, 450], [820, 330], [1100, 350], [960, 280], [930, 490], [1000, 480]];
    const types = ['walker', 'crawler', 'one_arm_crawler', 'armless', 'tripod', 'worm', 'walker', 'hopper', 'stalker', 'crawler', 'runner'];
    pos.forEach(([x, y], i) => { const [inf] = game.debugSpawn(types[i], 1, x, y); inf.staggerTimer = 4; });
    const [brute] = game.debugSpawn('brute', 1, 960, 410); brute.staggerTimer = 4;
    for (const [type, x, y] of [['walker', 420, 400], ['walker', 1500, 430], ['crawler', 1340, 470], ['one_arm', 600, 340]]) { const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 4; }
    game.player.lureCharges = 1; game.player.lureCooldown = 0; game.player.strikeCooldown = 0;
  });
  await sleep(700);
  await aimWorld(page, 960, 420);
  await sleep(300);
  await page.keyboard.press('KeyQ');
  await sleep(400);
  await aimWorld(page, 960, 400);
  await sleep(300);
  await page.keyboard.press('KeyF');
  await sleep(620);
  await snap(page, '08a-lure-strike-warn-1440');
  await sleep(950);
  await snap(page, '08b-lure-strike-boom-1440');

  // --- Brute breach + repair prompt (hold E) ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(5);
    game._spawnQueue = []; game._spawnIndex = 0;
    const [anchor] = game.debugSpawn('walker', 1, 60, 60); anchor.demo = true;
    for (const s of game.squad) { s.state = 'active'; s.hp = s.maxHp; s.x = s.anchorX; s.y = s.anchorY; }
    game.damageSurvivor(game.squad[0], 999, null); game.squad[0].downedTimer = 15.2;
    const seg = game.wall[2];
    game.damageWall(seg, 999, null);
    game.damageWall(game.wall[4], 150, null);
    game.player.x = (seg.x0 + seg.x1) / 2; game.player.y = 600;
    game.player.hp = 62;
    const [brute] = game.debugSpawn('brute', 1, 960, 486); brute.staggerTimer = 3;
    for (const [type, x, y] of [['crawler', 700, 500], ['one_arm_crawler', 760, 512], ['armless', 1160, 480], ['tripod', 1290, 470], ['worm', 850, 440], ['stalker', 1420, 360], ['walker', 600, 400]]) { const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 3; }
  });
  await sleep(350);
  await page.keyboard.down('KeyE');
  await sleep(700);
  await snap(page, '07-brute-breach-repair-1440');
  await page.keyboard.up('KeyE');
  await sleep(200);

  // --- Squad down + revive prompt (hold E near downed ally) ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(4);
    game._spawnQueue = []; game._spawnIndex = 0;
    const [anchor] = game.debugSpawn('walker', 1, 60, 60); anchor.demo = true;
    for (const s of game.squad) { s.state = 'active'; s.hp = s.maxHp; s.x = s.anchorX; s.y = s.anchorY; s.downedTimer = 0; }
    game.wall.forEach((s) => { s.hp = s.maxHp; s.breached = false; });
    game.player.hp = 48;
    const s0 = game.squad[0];
    game.damageSurvivor(s0, 999, null); s0.downedTimer = 16.4;
    game.player.x = s0.x + 26; game.player.y = s0.y + 34;
    for (const [type, x, y] of [['stalker', 520, 400], ['crawler', 720, 480], ['brute', 1240, 486], ['tripod', 980, 470], ['one_arm', 1450, 440], ['armless', 300, 450]]) { const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 2.5; }
  });
  await sleep(350);
  await page.keyboard.down('KeyE');
  await sleep(1050);
  await snap(page, '09-squad-down-revive-1440');
  await page.keyboard.up('KeyE');
  await sleep(150);

  // --- Low HP desperate close combat ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(6);
    game._spawnQueue = []; game._spawnIndex = 0;
    const [anchor] = game.debugSpawn('walker', 1, 60, 60); anchor.demo = true;
    for (const s of game.squad) { s.state = 'active'; s.hp = s.maxHp; s.x = s.anchorX; s.y = s.anchorY; s.downedTimer = 0; }
    game.player.x = 840; game.player.y = 740; game.player.hp = 17; game.player.invuln = 2;
    for (const [type, x, y] of [['walker', 760, 660], ['crawler', 910, 670], ['runner', 870, 630], ['one_arm_crawler', 730, 620], ['tripod', 960, 700], ['brute', 640, 580], ['stalker', 1060, 600], ['hopper', 780, 580]]) { const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 2; }
  });
  await sleep(500);
  await holdFire(page, 350, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead || i.demo) continue; const d = Math.hypot(i.x - p.x, i.y - p.y); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(80);
  await snap(page, '10-lowhp-desperate-1440');

  // --- Upgrade screen ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(3);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.upgradePicks = ['carbine'];
    game.debugClearWave();
  });
  await waitPhase(page, 'upgrade');
  await sleep(650);
  await snap(page, '11-upgrade-cards-1440');
  await page.keyboard.press('Digit1');
  await waitPhase(page, 'playing');
  await sleep(250);

  // --- Pause screen ---
  await page.keyboard.press('Escape');
  await waitPhase(page, 'paused');
  await sleep(450);
  await snap(page, '12-pause-1440');
  await page.locator('#btn-resume').click();
  await waitPhase(page, 'playing');
  await sleep(200);

  // --- Victory screen (rank A: wall 71% blocks S despite high index) ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(6);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.kills = 376; game.score = 7420; game.wavesCleared = 7; game.upgradePicks = ['carbine', 'plating', 'repair', 'orbital', 'carbine', 'medical'];
    game.player.hp = 108; game.player.maxHp = 140;
    game.wall[1].hp = 186; game.wall[3].hp = 92; game.wall[4].hp = 205; game.wall[2].hp = 120; game._recomputeWallIntegrity();
    game.squad[0].hp = 96; game.squad[1].hp = 135; game.squad[2].hp = 0; game.squad[2].state = 'downed'; game.squad[2].downedTimer = 9;
    game.time = 344.2;
    game.debugClearWave();
  });
  await waitPhase(page, 'victory');
  await sleep(600);
  await snap(page, '13-victory-result-1440');
  await page.locator('#btn-result-retry').click();
  await waitPhase(page, 'playing');
  await sleep(2200);

  // --- Defeat: player_down ---
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(3);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.kills = 118; game.score = 1940; game.wavesCleared = 3; game.upgradePicks = ['carbine', 'plating', 'repair'];
    game.time = 214.7;
    game.wall[2].hp = 0; game.wall[2].breached = true; game.wall[1].hp = 64; game._recomputeWallIntegrity();
    game.squad[0].hp = 72; game.squad[1].hp = 0; game.squad[1].state = 'downed'; game.squad[1].downedTimer = 9.2; game.squad[2].hp = 41;
    game.player.invuln = 0; game.damageSurvivor(game.player, 999, null);
  });
  await waitPhase(page, 'defeat');
  await sleep(600);
  await snap(page, '14-defeat-player-down-1440');
  await context.close();
}

// ---------------------------------------------------------------------------
// C) 1280×720 scenes: real wave-1 opening + horde + title already captured
// ---------------------------------------------------------------------------
{
  const { context, page } = await open({ width: 1280, height: 720 });
  await page.locator('#btn-start').click();
  await waitPhase(page, 'playing');
  await sleep(4000);
  await holdFire(page, 300, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead) continue; const d = Math.hypot(i.x - p.x, i.y - p.y); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(40);
  await snap(page, '15a-wave1-opening-real-1280');
  await page.evaluate(() => {
    const { game } = window.__WZ3;
    game.debugStartWave(5);
    game._spawnQueue = []; game._spawnIndex = 0;
    game.player.x = 960; game.player.y = 700;
    for (const [type, x, y] of [['brute', 760, 486], ['brute', 1200, 486], ['crawler', 600, 505], ['one_arm_crawler', 880, 510], ['worm', 1020, 500], ['armless', 1100, 450], ['tripod', 520, 430], ['stalker', 960, 400], ['walker', 1320, 380], ['runner', 700, 330], ['hopper', 1150, 300], ['crawler', 420, 480], ['one_arm', 1400, 440], ['tripod', 1260, 380]]) { const [inf] = game.debugSpawn(type, 1, x, y); inf.staggerTimer = 1.2; }
  });
  await sleep(1200);
  await holdFire(page, 500, () => {
    const g = window.__WZ3.game; const p = g.player; let best = null, bd = 1e9;
    for (const i of g.infected) { if (i.dead) continue; const d = Math.hypot(i.x - p.x, i.y - p.y) - (i.isBrute ? 150 : 0); if (d < bd) { bd = d; best = i; } }
    return best ? { x: best.x, y: best.y } : null;
  });
  await sleep(40);
  await snap(page, '15b-horde-1280');
  await context.close();
}

await browser.close();
await server.stop();
const bad = allDiag.filter((d) => !d.clean());
console.log(`\nshots done. console-clean pages: ${allDiag.length - bad.length}/${allDiag.length}`);
for (const d of bad) console.log('DIAG:', JSON.stringify(d.summary()));
fs.writeFileSync(path.join(TMP, 'shots-diag-r2.json'), JSON.stringify(allDiag.map((d) => ({ clean: d.clean(), ...d.summary() })), null, 2));
