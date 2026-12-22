// WZ-3: RESIDUAL HEAT — procedural world background (zero external images).
// Bakes the 1920x1160 checkpoint to offscreen canvas layers once, then draws
// cached ground + wall + dynamic breaches/damage each frame.
//
// Exports:
//   createWorldBackground(seed) -> { ground, wall, scale, w, h, bandTop, bandH, ...caches }
//   drawWorldBackground(ctx, camera, game, timeSec, bg)   // ctx must be in WORLD coordinates
//   getWallSegments(game) -> normalized 5 wall segments
//   getDefaultWallSegments()

import { TAU, PI, clamp, smoothstep } from '../core/math.js';
import { hashSeed, mulberry32, range } from '../core/rng.js';

export const WORLD_DEFAULTS = Object.freeze({
  w: 1920, h: 1160, wallY: 540, wallX0: 170, wallX1: 1750, wallH: 36, segmentCount: 5,
});
export const BG_SCALE = 1.5;
export const WALL_BAND_TOP = 484;
export const WALL_BAND_BOT = 612;
export const WALL_BAND_H = WALL_BAND_BOT - WALL_BAND_TOP;

/**
 * Ground vents in the north dead zone (scenic, non-colliding). Baked into the background
 * (grate + heat residue) and read by fx.js for faint live steam/ember wisps.
 */
export const NORTH_VENTS = Object.freeze([
  { x: 628, y: 300, r: 13 },
  { x: 1418, y: 318, r: 12 },
  { x: 1046, y: 492, r: 11 },
  { x: 256, y: 446, r: 12 },
  { x: 1738, y: 372, r: 11 },
]);

const W = 1920;
const H = 1160;
const WALL_Y = 540;
const WALL_TOP = 522;
const WALL_BOT = 558;
const WALL_X0 = 170;
const WALL_X1 = 1750;
const SEG_COUNT = 5;
const SEG_W = (WALL_X1 - WALL_X0) / SEG_COUNT;

// ---------------------------------------------------------------------------
// Small canvas helpers
// ---------------------------------------------------------------------------

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Soft elliptical radial gradient blob. */
function blob(ctx, x, y, r, inner, outer, sx = 1, sy = 1, rot = 0) {
  ctx.save();
  ctx.translate(x, y);
  if (rot) ctx.rotate(rot);
  ctx.scale(sx, sy);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Tileable grain: mode 'overlay' (neutral gray noise) or 'speck' (sparse light dots). */
function makeGrainTile(size, seed, mode) {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const r = mulberry32(seed);
  const n = size * size;
  if (mode === 'overlay') {
    for (let i = 0; i < n; i++) {
      const v = (r() + r() + r()) / 3; // centered 0.5
      const g = clamp(128 + (v - 0.5) * 270, 0, 255) | 0;
      const o = i * 4;
      d[o] = g; d[o + 1] = g; d[o + 2] = g; d[o + 3] = 255;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const v = r();
      const o = i * 4;
      if (v > 0.994) {
        const a = (0.25 + r() * 0.75) * 255;
        const g = 150 + r() * 105;
        d[o] = g; d[o + 1] = g; d[o + 2] = g * 0.96; d[o + 3] = a;
      } else {
        d[o + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Fill whole canvas (device pixels) with a tiled canvas pattern. */
function fillTiledDevice(ctx, canvas, tile, op, alpha, transform = null) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (transform) ctx.translate(transform.x, transform.y);
  ctx.globalCompositeOperation = op;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ctx.createPattern(tile, 'repeat');
  ctx.fillRect(-256, -256, canvas.width + 512, canvas.height + 512);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Ground detail helpers
// ---------------------------------------------------------------------------

function drawCrack(ctx, rng, x, y, ang, len, width, alpha = 0.7) {
  let px = x, py = y, a = ang;
  const pts = [[px, py]];
  const steps = Math.max(3, Math.round(len / 16));
  const step = len / steps;
  for (let i = 0; i < steps; i++) {
    a += (rng() - 0.5) * 0.95;
    px += Math.cos(a) * step * range(rng, 0.7, 1.3);
    py += Math.sin(a) * step * range(rng, 0.7, 1.3);
    pts.push([px, py]);
  }
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // cold highlight offset (tiny bevel)
  ctx.strokeStyle = `rgba(92,112,130,${alpha * 0.2})`;
  ctx.lineWidth = Math.max(0.6, width * 0.5);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const [cx, cy] = pts[i];
    if (i === 0) ctx.moveTo(cx + 1, cy + 1); else ctx.lineTo(cx + 1, cy + 1);
  }
  ctx.stroke();
  // dark fissure
  ctx.strokeStyle = `rgba(2,4,7,${alpha})`;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const [cx, cy] = pts[i];
    if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
  }
  ctx.stroke();
  // occasional branch
  if (pts.length > 4 && rng() < 0.55) {
    const bi = 2 + ((rng() * (pts.length - 3)) | 0);
    const [bx, by] = pts[bi];
    const ba = a + (rng() < 0.5 ? 1 : -1) * range(rng, 0.5, 1.1);
    ctx.strokeStyle = `rgba(2,4,7,${alpha * 0.85})`;
    ctx.lineWidth = width * 0.6;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    let x2 = bx, y2 = by, a2 = ba;
    const s2 = Math.max(2, (steps / 2) | 0);
    for (let j = 0; j < s2; j++) {
      a2 += (rng() - 0.5) * 0.7;
      x2 += Math.cos(a2) * step * 0.8;
      y2 += Math.sin(a2) * step * 0.8;
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawScorch(ctx, rng, x, y, r, embers = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rng() * TAU);
  const sx = range(rng, 0.8, 1.25);
  // outer soot halo
  blob(ctx, 0, 0, r * 1.5, 'rgba(2,3,5,0.48)', 'rgba(2,3,5,0)', sx, 0.78);
  // core char
  blob(ctx, 0, 0, r * 0.72, 'rgba(1,2,3,0.88)', 'rgba(1,2,3,0.1)', sx, 0.82);
  // radial streaks
  ctx.strokeStyle = 'rgba(2,3,4,0.35)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * TAU + rng() * 0.4;
    const r0 = r * 0.35, r1 = r * range(rng, 0.8, 1.35);
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0 * sx, Math.sin(a) * r0 * 0.8);
    ctx.lineTo(Math.cos(a) * r1 * sx, Math.sin(a) * r1 * 0.8);
    ctx.stroke();
  }
  // ash flecks
  for (let i = 0; i < 22; i++) {
    const a = rng() * TAU, rr = Math.sqrt(rng()) * r * 1.15;
    ctx.fillStyle = `rgba(150,158,160,${0.06 + rng() * 0.1})`;
    ctx.fillRect(Math.cos(a) * rr * sx, Math.sin(a) * rr * 0.8, 1.4, 1.4);
  }
  // residual embers
  for (let i = 0; i < embers; i++) {
    const a = rng() * TAU, rr = Math.sqrt(rng()) * r * 0.6;
    const ex = Math.cos(a) * rr * sx, ey = Math.sin(a) * rr * 0.8;
    blob(ctx, ex, ey, 4.5, 'rgba(190,70,35,0.34)', 'rgba(190,70,35,0)');
  }
  ctx.restore();
}

function drawOilStain(ctx, rng, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rng() * TAU);
  const sx = range(rng, 0.9, 1.5);
  blob(ctx, 0, 0, r, 'rgba(3,5,8,0.62)', 'rgba(3,5,8,0)', sx, 0.7);
  blob(ctx, 0, 0, r * 0.55, 'rgba(2,3,5,0.55)', 'rgba(2,3,5,0)', sx, 0.62);
  // glossy sheen
  ctx.strokeStyle = 'rgba(72,98,124,0.14)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(0, -r * 0.08, r * 0.44 * sx, r * 0.26, 0.2, PI * 1.05, PI * 1.75);
  ctx.stroke();
  ctx.restore();
}

function drawPuddle(ctx, rng, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rng() * TAU);
  const sx = range(rng, 1.15, 1.75);
  blob(ctx, 0, 0, r * 1.12, 'rgba(2,4,6,0.95)', 'rgba(2,4,6,0)', sx, 0.74);
  // cold water surface (reflective)
  const g = ctx.createRadialGradient(-r * 0.2, -r * 0.12, 0, 0, 0, r);
  g.addColorStop(0, 'rgba(56,82,104,0.46)');
  g.addColorStop(0.5, 'rgba(26,42,58,0.44)');
  g.addColorStop(0.86, 'rgba(11,18,28,0.46)');
  g.addColorStop(1, 'rgba(6,10,15,0.05)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.94 * sx, r * 0.62, 0, 0, TAU);
  ctx.fill();
  // bright rim glint
  ctx.strokeStyle = 'rgba(170,206,230,0.36)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.9 * sx, r * 0.58, 0, PI * 1.06, PI * 1.84);
  ctx.stroke();
  // secondary glint on water
  ctx.strokeStyle = 'rgba(196,226,244,0.26)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-r * 0.42, -r * 0.1);
  ctx.quadraticCurveTo(-r * 0.1, -r * 0.22, r * 0.22, -r * 0.14);
  ctx.stroke();
  ctx.restore();
}

function drawCrater(ctx, rng, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rng() * TAU);
  blob(ctx, 0, 0, r * 1.8, 'rgba(2,3,5,0.5)', 'rgba(2,3,5,0)');
  // ejecta lip highlight (north-west)
  ctx.strokeStyle = 'rgba(128,156,178,0.44)';
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.06, r * 0.92, 0, PI * 0.95, PI * 1.9);
  ctx.stroke();
  // bowl
  const g = ctx.createRadialGradient(-r * 0.2, -r * 0.2, r * 0.1, 0, 0, r);
  g.addColorStop(0, 'rgba(1,2,3,0.96)');
  g.addColorStop(0.62, 'rgba(5,8,12,0.9)');
  g.addColorStop(0.9, 'rgba(38,50,64,0.72)');
  g.addColorStop(1, 'rgba(10,14,18,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  // chunk specks
  for (let i = 0; i < 14; i++) {
    const a = rng() * TAU, rr = r * range(rng, 1.05, 1.5);
    ctx.fillStyle = `rgba(20,26,33,${0.5 + rng() * 0.3})`;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * rr, Math.sin(a) * rr, 1 + rng() * 2.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Painted markings
// ---------------------------------------------------------------------------

function drawRoadPaint(ctx, rng) {
  ctx.save();
  // road edges
  ctx.strokeStyle = 'rgba(196,206,200,0.30)';
  ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.moveTo(0, 801); ctx.lineTo(W, 801); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, 926); ctx.lineTo(W, 926); ctx.stroke();
  // worn dashed center line
  ctx.strokeStyle = 'rgba(204,186,128,0.34)';
  ctx.lineWidth = 5;
  ctx.setLineDash([42, 34]);
  ctx.lineDashOffset = 12;
  ctx.beginPath(); ctx.moveTo(0, 864); ctx.lineTo(W, 864); ctx.stroke();
  ctx.setLineDash([]);
  // wear: dark scuffs over the lines
  for (let i = 0; i < 110; i++) {
    const x = rng() * W;
    const y = pick3(rng, 801, 864, 926) + range(rng, -6, 6);
    blob(ctx, x, y, range(rng, 10, 34), 'rgba(10,14,19,0.62)', 'rgba(10,14,19,0)', range(rng, 1.2, 2.4), 0.4);
  }
  // painted direction text + arrow toward LZ-3
  ctx.save();
  ctx.translate(1112, 862);
  ctx.fillStyle = 'rgba(210,212,198,0.40)';
  ctx.font = '700 26px "Arial Narrow", "Arial", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('EXTRACTION', -8, -19);
  ctx.font = '700 14px ui-monospace, Consolas, monospace';
  ctx.fillStyle = 'rgba(210,212,198,0.36)';
  ctx.fillText('LZ-3  ▶', 36, 19);
  ctx.restore();
  // arrow head
  ctx.strokeStyle = 'rgba(210,212,198,0.40)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(1290, 842); ctx.lineTo(1318, 862); ctx.lineTo(1290, 882);
  ctx.stroke();
  // crosswalk-ish keep-clear hatch near LZ entrance (x 1360..1430, y 802..926)
  ctx.strokeStyle = 'rgba(204,152,84,0.22)';
  ctx.lineWidth = 6;
  for (let i = 0; i < 8; i++) {
    const x = 1352 + i * 12;
    ctx.beginPath(); ctx.moveTo(x, 808); ctx.lineTo(x + 52, 920); ctx.stroke();
  }
  // scuff painted hatch
  for (let i = 0; i < 30; i++) {
    blob(ctx, range(rng, 1350, 1450), range(rng, 802, 928), range(rng, 8, 24), 'rgba(10,14,19,0.55)', 'rgba(10,14,19,0)', 1.4, 0.5);
  }
  ctx.restore();
}

function pick3(rng, a, b, c) {
  const r = rng();
  return r < 0.33 ? a : r < 0.66 ? b : c;
}

function drawExtractionPad(ctx, rng) {
  const cx = 1504, cy = 1010, R = 106;
  ctx.save();
  // pad slab
  const slab = ctx.createRadialGradient(cx - 20, cy - 24, 10, cx, cy, R + 22);
  slab.addColorStop(0, 'rgba(54,68,82,0.85)');
  slab.addColorStop(0.8, 'rgba(34,45,56,0.8)');
  slab.addColorStop(1, 'rgba(18,24,31,0)');
  ctx.fillStyle = slab;
  ctx.beginPath(); ctx.arc(cx, cy, R + 22, 0, TAU); ctx.fill();

  // hazard arc on lower half
  ctx.save();
  ctx.strokeStyle = 'rgba(210,152,78,0.46)';
  ctx.lineWidth = 9;
  ctx.setLineDash([16, 13]);
  ctx.beginPath(); ctx.arc(cx, cy, R + 11, PI * 0.12, PI * 0.88); ctx.stroke();
  ctx.restore();

  // outer ring
  ctx.strokeStyle = 'rgba(222,224,208,0.52)';
  ctx.lineWidth = 7;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
  // inner ring
  ctx.strokeStyle = 'rgba(222,224,208,0.30)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, R - 25, 0, TAU); ctx.stroke();
  // ticks
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    const major = i % 3 === 0;
    const r0 = R - (major ? 17 : 9);
    ctx.strokeStyle = `rgba(222,224,208,${major ? 0.46 : 0.28})`;
    ctx.lineWidth = major ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * (R - 4), cy + Math.sin(a) * (R - 4));
    ctx.stroke();
  }
  // cross ticks outside
  ctx.strokeStyle = 'rgba(222,224,208,0.38)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    const a = i * PI / 2 + PI / 4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (R + 2), cy + Math.sin(a) * (R + 2));
    ctx.lineTo(cx + Math.cos(a) * (R + 15), cy + Math.sin(a) * (R + 15));
    ctx.stroke();
  }
  // LZ-3 lettering
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 46px "Arial Black", Impact, "Arial", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(232,232,216,0.60)';
  ctx.fillText('LZ-3', cx, cy - 2);
  // under-bar
  ctx.fillStyle = 'rgba(222,222,206,0.40)';
  ctx.fillRect(cx - 46, cy + 26, 92, 2);
  ctx.font = '600 9px ui-monospace, Consolas, monospace';
  ctx.fillStyle = 'rgba(212,218,208,0.58)';
  ctx.fillText('E X T R A C T I O N   P A D', cx, cy + 40);
  ctx.font = '600 10px ui-monospace, Consolas, monospace';
  ctx.fillStyle = 'rgba(220,160,86,0.64)';
  ctx.fillText('추출 지점', cx, cy + 56);

  // wear: ground-colored chips + scratches over paint
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R + 6, 0, TAU); ctx.clip();
  for (let i = 0; i < 170; i++) {
    const a = rng() * TAU, rr = Math.sqrt(rng()) * (R + 4);
    ctx.fillStyle = `rgba(14,20,26,${0.3 + rng() * 0.4})`;
    const w = range(rng, 1, 6), h = range(rng, 1, 3);
    ctx.save();
    ctx.translate(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    ctx.rotate(rng() * PI);
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
  }
  // long scuff marks
  ctx.strokeStyle = 'rgba(13,18,24,0.55)';
  for (let i = 0; i < 9; i++) {
    const a = rng() * TAU, rr = Math.sqrt(rng()) * R * 0.9;
    ctx.lineWidth = range(rng, 2, 6);
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, range(rng, 8, 22), rng() * TAU, rng() * TAU + 1.1);
    ctx.stroke();
  }
  ctx.restore();

  // pad edge markers (cold dots)
  for (let i = 0; i < 8; i++) {
    const a = i * TAU / 8 + 0.39;
    blob(ctx, cx + Math.cos(a) * (R + 15), cy + Math.sin(a) * (R + 15), 6, 'rgba(150,205,225,0.35)', 'rgba(150,205,225,0)', 1, 1);
    ctx.fillStyle = 'rgba(205,228,238,0.55)';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * (R + 15), cy + Math.sin(a) * (R + 15), 1.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawPathChevrons(ctx) {
  // Faint painted guide chevrons leading from yard center to LZ-3.
  const pts = [
    [700, 762, 0.35], [800, 786, 0.4], [902, 812, 0.42], [1004, 842, 0.44],
    [1104, 884, 0.52], [1196, 932, 0.6], [1284, 978, 0.45],
  ];
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [x, y, rot] of pts) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.strokeStyle = 'rgba(206,210,196,0.26)';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(-9, -11); ctx.lineTo(5, 0); ctx.lineTo(-9, 11);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// North zone scenery
// ---------------------------------------------------------------------------

function drawTree(ctx, rng, x, y, scale) {
  ctx.save();
  ctx.translate(x, y);
  blob(ctx, 5, 7, 52 * scale, 'rgba(1,2,4,0.55)', 'rgba(1,2,4,0)', 1, 1);
  const limbs = 5 + ((rng() * 3) | 0);
  const baseAng = rng() * TAU;
  const branch = (bx, by, ang, len, w, depth) => {
    const bend = (rng() - 0.5) * 0.7;
    const mx = bx + Math.cos(ang + bend) * len * 0.55;
    const my = by + Math.sin(ang + bend) * len * 0.55;
    const ex = bx + Math.cos(ang) * len;
    const ey = by + Math.sin(ang) * len;
    ctx.lineCap = 'round';
    // cold rim (stronger so dead branches read on dark ground)
    ctx.strokeStyle = 'rgba(124,154,178,0.44)';
    ctx.lineWidth = Math.max(0.8, w * 0.95);
    ctx.beginPath(); ctx.moveTo(bx - 1.4, by - 1.4); ctx.quadraticCurveTo(mx - 1.4, my - 1.4, ex - 1.4, ey - 1.4); ctx.stroke();
    // dark wood
    ctx.strokeStyle = 'rgba(4,7,10,0.97)';
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(bx, by); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke();
    if (depth > 0) {
      const n = depth >= 2 ? 2 : 1 + (rng() < 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const na = ang + (i === 0 ? -1 : 1) * range(rng, 0.35, 0.8) + (rng() - 0.5) * 0.25;
        const nl = len * range(rng, 0.5, 0.72);
        branch(ex, ey, na, nl, Math.max(0.9, w * 0.62), depth - 1);
      }
    }
  };
  // trunk knot
  blob(ctx, 0, 0, 12 * scale, 'rgba(3,5,8,0.95)', 'rgba(3,5,8,0)');
  // faint cold ring at base
  ctx.strokeStyle = 'rgba(110,140,162,0.3)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(0, 0, 6.5 * scale, 0, TAU); ctx.stroke();
  for (let i = 0; i < limbs; i++) {
    const a = baseAng + (i / limbs) * TAU + range(rng, -0.25, 0.25);
    branch(0, 0, a, range(rng, 26, 44) * scale, 5.2 * scale, 2);
  }
  ctx.restore();
}

function drawPole(ctx, rng, x, y, tilt, len, broken = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  // long shadow (top-left light → shadow offset south-east)
  ctx.fillStyle = 'rgba(1,2,4,0.4)';
  ctx.save();
  ctx.translate(6, 8);
  roundRect(ctx, -3, -len / 2, 6, len, 3);
  ctx.fill();
  ctx.restore();
  // pole body
  roundRect(ctx, -3.4, -len / 2, 6.8, len, 3.4);
  ctx.fillStyle = '#1b242e';
  ctx.fill();
  ctx.strokeStyle = 'rgba(146,178,200,0.55)';
  ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.moveTo(-1.7, -len / 2 + 4); ctx.lineTo(-1.7, len / 2 - 4); ctx.stroke();
  // cross arm near base (top-down: pole leans, arm near top of pole)
  ctx.fillStyle = '#202b35';
  roundRect(ctx, -len * 0.28, -len / 2 + 12, len * 0.56, 5, 2.2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(146,178,200,0.4)';
  ctx.lineWidth = 1;
  ctx.stroke();
  // insulators
  ctx.fillStyle = 'rgba(130,160,180,0.4)';
  for (const ix of [-len * 0.24, 0, len * 0.24]) {
    ctx.beginPath(); ctx.arc(ix, -len / 2 + 11, 1.8, 0, TAU); ctx.fill();
  }
  if (broken) {
    // snapped fragment
    ctx.save();
    ctx.translate(range(rng, 30, 55), range(rng, -12, 18));
    ctx.rotate(range(rng, 0.6, 1.5));
    roundRect(ctx, -2.6, -26, 5.2, 52, 2.6);
    ctx.fillStyle = '#0e141a';
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawCable(ctx, rng, x0, y0, x1, y1, sag, alpha = 0.75) {
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const dx = x1 - x0, dy = y1 - y0;
  const dl = Math.hypot(dx, dy) || 1;
  const nx = -dy / dl, ny = dx / dl;
  const cx = mx + nx * sag, cy = my + ny * sag;
  ctx.save();
  ctx.lineCap = 'round';
  for (let s = 0; s < 2; s++) {
    const off = (s - 0.5) * 3.2;
    // subtle shadow lower
    ctx.strokeStyle = 'rgba(1,2,4,0.45)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(x0 + off + 2, y0 + off + 3);
    ctx.quadraticCurveTo(cx + off + 2, cy + off + 3, x1 + off + 2, y1 + off + 3);
    ctx.stroke();
    // cable
    ctx.strokeStyle = `rgba(9,14,19,${alpha})`;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(x0 + off, y0 + off);
    ctx.quadraticCurveTo(cx + off, cy + off, x1 + off, y1 + off);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(136,166,188,0.34)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(x0 + off, y0 + off - 1);
    ctx.quadraticCurveTo(cx + off, cy + off - 1, x1 + off, y1 + off - 1);
    ctx.stroke();
  }
  ctx.restore();
}

function drawWreck(ctx, rng, x, y, rot, scale = 1, burnt = true) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  // shadow + burn
  blob(ctx, 6, 8, 98, 'rgba(1,2,4,0.55)', 'rgba(1,2,4,0)', 1.15, 0.8);
  if (burnt) blob(ctx, 0, 0, 90, 'rgba(0,0,0,0.45)', 'rgba(0,0,0,0)', 1.2, 0.82);
  // wheels
  ctx.fillStyle = '#05080b';
  for (const wx of [-40, 38]) {
    for (const wy of [-31, 31]) {
      roundRect(ctx, wx - 12, wy - 5.5, 24, 11, 4);
      ctx.fill();
    }
  }
  // lower body
  roundRect(ctx, -62, -29, 124, 58, 15);
  ctx.fillStyle = '#1a232d';
  ctx.fill();
  ctx.strokeStyle = 'rgba(142,172,194,0.52)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // hood / trunk creases
  ctx.strokeStyle = 'rgba(128,158,180,0.38)';
  ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.moveTo(-46, -24); ctx.lineTo(-46, 24); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(44, -24); ctx.lineTo(44, 24); ctx.stroke();
  // cabin roof
  roundRect(ctx, -26, -23, 56, 46, 11);
  ctx.fillStyle = '#25313c';
  ctx.fill();
  ctx.strokeStyle = 'rgba(160,190,212,0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // windshield glints (cold)
  ctx.fillStyle = 'rgba(122,166,196,0.42)';
  ctx.beginPath();
  ctx.moveTo(20, -20); ctx.lineTo(30, -14); ctx.lineTo(30, 14); ctx.lineTo(20, 20); ctx.closePath();
  ctx.fill();
  // broken rear window
  ctx.strokeStyle = 'rgba(176,208,228,0.44)';
  ctx.lineWidth = 1.1;
  ctx.beginPath(); ctx.moveTo(-24, -16); ctx.lineTo(-12, -4); ctx.lineTo(-22, 6); ctx.lineTo(-10, 16); ctx.stroke();
  // mirror / door gap
  ctx.fillStyle = '#080c10';
  ctx.fillRect(-24, -32, 16, 4);
  ctx.fillRect(-24, 28, 16, 4);
  // scorch patches on hood
  blob(ctx, -44, 2, 16, 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0)', 0.8, 1.2);
  blob(ctx, 10, -6, 22, 'rgba(0,0,0,0.4)', 'rgba(0,0,0,0)', 1.2, 0.8);
  // faint warm ash specks
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = `rgba(170,150,130,${0.06 + rng() * 0.08})`;
    ctx.fillRect(range(rng, -50, 50), range(rng, -24, 24), 1.5, 1.5);
  }
  ctx.restore();
}

function drawBarrier(ctx, x, y, w, h, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  // shadow
  ctx.fillStyle = 'rgba(1,2,4,0.45)';
  roundRect(ctx, -w / 2 + 4, -h / 2 + 5, w, h, h / 2.4);
  ctx.fill();
  // body
  roundRect(ctx, -w / 2, -h / 2, w, h, h / 2.4);
  ctx.fillStyle = '#26313c';
  ctx.fill();
  ctx.strokeStyle = 'rgba(146,176,198,0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // grip notch
  ctx.fillStyle = 'rgba(5,8,11,0.8)';
  ctx.fillRect(-w * 0.28, -h / 2, w * 0.56, 4);
  // faded hazard stripe on one end
  ctx.save();
  roundRect(ctx, -w / 2, -h / 2, w, h, h / 2.4);
  ctx.clip();
  ctx.strokeStyle = 'rgba(214,152,80,0.42)';
  ctx.lineWidth = 5;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(w / 2 - 26 + i * 9, -h);
    ctx.lineTo(w / 2 - 4 + i * 9, h);
    ctx.stroke();
  }
  ctx.restore();
  ctx.restore();
}

/** Faded quarantine line + flow chevrons painted across the north approach (storytelling). */
function drawQuarantineLine(ctx, rng) {
  ctx.save();
  const y = 430;
  // main dashed line
  ctx.strokeStyle = 'rgba(204,206,190,0.20)';
  ctx.lineWidth = 5;
  ctx.setLineDash([34, 24]);
  ctx.beginPath(); ctx.moveTo(196, y); ctx.lineTo(1724, y); ctx.stroke();
  ctx.setLineDash([]);
  // thin companion line
  ctx.strokeStyle = 'rgba(204,206,190,0.10)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(196, y + 9); ctx.lineTo(1724, y + 9); ctx.stroke();
  // worn-away patches
  for (let i = 0; i < 70; i++) {
    blob(ctx, range(rng, 190, 1730), y + range(rng, -6, 11), range(rng, 10, 36), 'rgba(7,10,14,0.62)', 'rgba(7,10,14,0)', range(rng, 1.2, 2.6), 0.5);
  }
  // stenciled warnings (worn, low contrast)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 15px ui-monospace, Consolas, "Malgun Gothic", monospace';
  ctx.fillStyle = 'rgba(204,206,190,0.26)';
  ctx.fillText('Q U A R A N T I N E   L I N E', 640, y - 17);
  ctx.font = '700 12px ui-monospace, Consolas, "Malgun Gothic", monospace';
  ctx.fillStyle = 'rgba(206,158,86,0.28)';
  ctx.fillText('통행 금지 // NO CROSSING', 1300, y - 16);
  // faint worn dabs over the text
  for (let i = 0; i < 26; i++) {
    const tx = rng() < 0.5 ? range(rng, 480, 800) : range(rng, 1150, 1450);
    blob(ctx, tx, y - 16 + range(rng, -8, 8), range(rng, 4, 14), 'rgba(7,10,14,0.55)', 'rgba(7,10,14,0)', 1.5, 0.5);
  }
  // south-pointing chevrons (flow toward the wall)
  for (const cx of [748, 960, 1172]) {
    ctx.save();
    ctx.translate(cx, y + 26);
    ctx.strokeStyle = 'rgba(204,206,190,0.22)';
    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < 2; k++) {
      ctx.beginPath();
      ctx.moveTo(-12, -8 + k * 11);
      ctx.lineTo(0, 3 + k * 11);
      ctx.lineTo(12, -8 + k * 11);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

/** Recessed ground vent: steel grate, cold rim glint, baked warm residue and a faint steam smudge. */
function drawVent(ctx, rng, x, y, r) {
  ctx.save();
  blob(ctx, x, y, r * 2.7, 'rgba(1,2,4,0.55)', 'rgba(1,2,4,0)', 1, 1);
  // recessed shaft
  ctx.fillStyle = '#0a0f15';
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  // outer rim
  ctx.strokeStyle = 'rgba(140,168,190,0.52)';
  ctx.lineWidth = 2.3;
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
  ctx.strokeStyle = 'rgba(5,8,11,0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(x, y, r - 3, 0, TAU); ctx.stroke();
  // slats
  ctx.strokeStyle = 'rgba(4,7,10,0.92)';
  ctx.lineWidth = 2.1;
  for (let k = -2; k <= 2; k++) {
    const yy = y + k * (r * 0.31);
    const half = Math.sqrt(Math.max(0, r * r - (yy - y) * (yy - y))) - 2.6;
    if (half > 1) { ctx.beginPath(); ctx.moveTo(x - half, yy); ctx.lineTo(x + half, yy); ctx.stroke(); }
  }
  // cold glint on the rim
  ctx.strokeStyle = 'rgba(196,222,242,0.42)';
  ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.arc(x, y, r - 1, PI * 1.05, PI * 1.55); ctx.stroke();
  // faint warm heat residue rising out of the shaft
  blob(ctx, x, y - 3, r * 2.2, 'rgba(255,168,96,0.11)', 'rgba(255,150,80,0)', 1, 1.2);
  blob(ctx, x - 5, y - r * 1.7, r * 1.7, 'rgba(164,180,194,0.11)', 'rgba(164,180,194,0)', 1.3, 1.0);
  blob(ctx, x + 4, y - r * 2.5, r * 1.4, 'rgba(150,168,184,0.08)', 'rgba(150,168,184,0)', 1.2, 1.0);
  // ember specks deep in the grate
  for (let i = 0; i < 4; i++) {
    const a = rng() * TAU, d = Math.sqrt(rng()) * r * 0.55;
    blob(ctx, x + Math.cos(a) * d, y + Math.sin(a) * d, 2.6, 'rgba(255,150,70,0.42)', 'rgba(255,150,70,0)');
  }
  ctx.restore();
}

/** Small scatter of rubble around a point (reads as blast debris). */
function drawDebrisCluster(ctx, rng, x, y, radius, count) {
  ctx.save();
  for (let i = 0; i < count; i++) {
    const a = rng() * TAU, d = Math.sqrt(rng()) * radius;
    const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
    const w = range(rng, 3, 9), h = range(rng, 2, 6);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rng() * TAU);
    ctx.fillStyle = `rgba(22,30,38,${0.55 + rng() * 0.3})`;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    if (rng() < 0.45) {
      ctx.fillStyle = 'rgba(146,176,198,0.28)';
      ctx.fillRect(-w / 2, -h / 2, w, 1.1);
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawNorthScenery(ctx, rng) {
  // --- faded quarantine line painted across the approach (under everything else) ---
  drawQuarantineLine(ctx, rng);

  // --- fence along the far north edge ---
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 6, W, 34);
  ctx.clip();
  ctx.strokeStyle = 'rgba(108,138,162,0.22)';
  ctx.lineWidth = 1.1;
  for (let x = -60; x < W + 60; x += 13) {
    ctx.beginPath(); ctx.moveTo(x, 4); ctx.lineTo(x + 34, 42); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 34, 4); ctx.lineTo(x, 42); ctx.stroke();
  }
  ctx.restore();
  // fence rails & posts
  ctx.strokeStyle = 'rgba(64,84,104,0.85)';
  ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.moveTo(0, 12); ctx.lineTo(W, 12); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, 36); ctx.lineTo(W, 36); ctx.stroke();
  ctx.fillStyle = '#26313c';
  for (let x = 14; x < W; x += 96) {
    ctx.fillRect(x - 2.5, 7, 5, 33);
    ctx.fillStyle = 'rgba(140,170,192,0.45)';
    ctx.fillRect(x - 2.5, 7, 1.3, 33);
    ctx.fillStyle = '#26313c';
  }

  // --- craters & scorches (north field + approach band storytelling) ---
  drawCrater(ctx, rng, 356, 168, 30);
  drawCrater(ctx, rng, 1085, 286, 36);
  drawCrater(ctx, rng, 1690, 420, 26);
  drawCrater(ctx, rng, 742, 436, 22);
  drawCrater(ctx, rng, 1238, 366, 24);
  drawCrater(ctx, rng, 232, 334, 20);
  drawScorch(ctx, rng, 600, 210, 34, 2);
  drawScorch(ctx, rng, 1380, 150, 42, 1);
  drawScorch(ctx, rng, 940, 110, 28, 1);
  drawScorch(ctx, rng, 150, 360, 30, 0);
  drawScorch(ctx, rng, 1220, 470, 26, 2);
  drawScorch(ctx, rng, 1810, 90, 32, 0);
  drawScorch(ctx, rng, 930, 374, 38, 3);
  drawScorch(ctx, rng, 1186, 468, 30, 2);
  drawScorch(ctx, rng, 330, 386, 34, 2);
  drawScorch(ctx, rng, 1548, 388, 30, 3);
  drawScorch(ctx, rng, 706, 352, 26, 1);
  drawScorch(ctx, rng, 1722, 462, 24, 2);

  // --- wrecked vehicles (incl. one in the visible approach band + one deep north) ---
  drawWreck(ctx, rng, 468, 312, -0.24, 1.0, true);
  drawWreck(ctx, rng, 1652, 148, 0.38, 0.78, true);
  drawWreck(ctx, rng, 1296, 398, 0.52, 0.82, true);
  drawWreck(ctx, rng, 1168, 176, -0.18, 1.04, true);

  // --- toppled jersey barriers north ---
  drawBarrier(ctx, 568, 470, 74, 18, 0.12);
  drawBarrier(ctx, 706, 494, 68, 18, -0.25);
  drawBarrier(ctx, 884, 462, 74, 18, 0.06);
  drawBarrier(ctx, 1236, 486, 70, 18, 0.32);
  drawBarrier(ctx, 1420, 452, 76, 18, -0.1);
  drawBarrier(ctx, 1568, 476, 62, 18, 0.55);
  drawBarrier(ctx, 1116, 398, 72, 18, 1.02);
  drawBarrier(ctx, 380, 352, 70, 18, -0.42);
  drawBarrier(ctx, 1524, 392, 68, 18, 0.26);
  drawBarrier(ctx, 812, 318, 66, 18, -0.12);
  drawBarrier(ctx, 1286, 490, 62, 18, 0.12);

  // --- dropped supplies / crates north of the wall ---
  drawCrate(ctx, 596, 372, 32, 26, 0.3, 'MED');
  drawCrate(ctx, 1478, 436, 36, 28, -0.2, 'AMMO');
  drawCrate(ctx, 846, 454, 28, 24, 0.12, '');
  drawCrate(ctx, 172, 320, 34, 28, -0.1, 'WZ-3');

  // --- heat vents (grate + baked residue; fx.js adds faint live steam/embers) ---
  for (const v of NORTH_VENTS) drawVent(ctx, rng, v.x, v.y, v.r);

  // --- dead trees ---
  drawTree(ctx, rng, 92, 148, 1.26);
  drawTree(ctx, rng, 224, 62, 0.96);
  drawTree(ctx, rng, 420, 122, 0.9);
  drawTree(ctx, rng, 636, 86, 1.05);
  drawTree(ctx, rng, 862, 168, 1.2);
  drawTree(ctx, rng, 1188, 72, 1.0);
  drawTree(ctx, rng, 1346, 120, 1.12);
  drawTree(ctx, rng, 1520, 288, 1.3);
  drawTree(ctx, rng, 1856, 224, 1.1);
  drawTree(ctx, rng, 1764, 112, 0.86);
  drawTree(ctx, rng, 158, 436, 0.94);
  drawTree(ctx, rng, 1150, 420, 0.9);

  // --- utility poles + sagging cables ---
  const poles = [
    [206, 256, 0.22, 96, false],
    [790, 206, -0.14, 104, false],
    [1372, 244, 0.1, 100, false],
    [1780, 262, -0.2, 92, false],
    [1016, 452, 1.18, 88, true],
  ];
  for (const [px, py, tilt, len, broken] of poles) drawPole(ctx, rng, px, py, tilt, len, broken);
  // cables sag across the map (catmull-ish via chained quadratics)
  const cablePts = [
    [-40, 190], [206, 208], [500, 250], [790, 158], [1080, 222], [1372, 196], [1580, 236], [1780, 214], [1960, 250],
  ];
  for (let pass = 0; pass < 2; pass++) {
    const off = pass === 0 ? 0 : 4;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < cablePts.length - 1; i++) {
      const [ax, ay] = cablePts[i];
      const [bx, by] = cablePts[i + 1];
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const sag = 26 + ((i * 17 + pass * 9) % 22);
      for (let s = 0; s < 2; s++) {
        const o = (s - 0.5) * 3 + off * 0.3;
        ctx.strokeStyle = 'rgba(1,2,4,0.42)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(ax + o + 3, ay + o + 4);
        ctx.quadraticCurveTo(mx + o + 3, my + sag + o + 4, bx + o + 3, by + o + 4);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(9,14,19,0.9)';
        ctx.lineWidth = 2.1;
        ctx.beginPath();
        ctx.moveTo(ax + o, ay + o);
        ctx.quadraticCurveTo(mx + o, my + sag + o, bx + o, by + o);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(134,164,186,0.32)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(ax + o, ay + o - 1.2);
        ctx.quadraticCurveTo(mx + o, my + sag + o - 1.2, bx + o, by + o - 1.2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  // snapped cable draping from broken pole to wall
  drawCable(ctx, rng, 1016, 452, 1108, 512, 30, 0.8);
  drawCable(ctx, rng, 1016, 452, 930, 506, -22, 0.7);

  // --- debris scatter & rebar ---
  drawDebrisCluster(ctx, rng, 930, 376, 54, 10);
  drawDebrisCluster(ctx, rng, 1238, 368, 46, 9);
  drawDebrisCluster(ctx, rng, 330, 388, 44, 8);
  drawDebrisCluster(ctx, rng, 1548, 390, 44, 8);
  drawDebrisCluster(ctx, rng, 1296, 404, 62, 10);
  drawDebrisCluster(ctx, rng, 1168, 182, 58, 10);
  drawDebrisCluster(ctx, rng, 468, 318, 62, 10);
  drawDebrisCluster(ctx, rng, 1116, 402, 40, 6);
  drawDebrisCluster(ctx, rng, 706, 354, 34, 6);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < 250; i++) {
    const x = rng() * W, y = range(rng, 44, 506);
    const k = rng();
    if (k < 0.5) {
      ctx.strokeStyle = `rgba(4,7,10,${0.45 + rng() * 0.35})`;
      ctx.lineWidth = range(rng, 1, 2.2);
      const a = rng() * PI;
      const l = range(rng, 3, 13);
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    } else if (k < 0.82) {
      ctx.fillStyle = `rgba(18,25,32,${0.55 + rng() * 0.3})`;
      ctx.beginPath();
      ctx.arc(x, y, range(rng, 1.5, 4.5), 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(98,118,136,0.14)';
      ctx.fillRect(x - 1.5, y - 2, 2, 1);
    } else {
      // twisted rebar
      ctx.strokeStyle = 'rgba(12,17,22,0.8)';
      ctx.lineWidth = 1.6;
      const a = rng() * TAU;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + Math.cos(a + 0.8) * 9, y + Math.sin(a + 0.8) * 9, x + Math.cos(a) * 17, y + Math.sin(a) * 17);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(92,114,132,0.2)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// South yard scenery
// ---------------------------------------------------------------------------

function drawGenerator(ctx, x, y) {
  // x,y = top-left of unit; 126x70
  const w = 126, h = 70;
  ctx.save();
  // concrete plinth + shadow
  ctx.fillStyle = 'rgba(6,9,12,0.65)';
  roundRect(ctx, x - 8 + 6, y - 8 + 7, w + 16, h + 16, 6);
  ctx.fill();
  ctx.fillStyle = '#1b232c';
  roundRect(ctx, x - 8, y - 8, w + 16, h + 16, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(132,162,184,0.42)';
  ctx.lineWidth = 1.3;
  ctx.stroke();
  // body
  roundRect(ctx, x, y, w, h, 5);
  ctx.fillStyle = '#2a3642';
  ctx.fill();
  ctx.strokeStyle = 'rgba(156,188,210,0.6)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // top highlight
  ctx.strokeStyle = 'rgba(196,222,240,0.48)';
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(x + 5, y + 2); ctx.lineTo(x + w - 5, y + 2); ctx.stroke();
  // vent grille (left)
  ctx.fillStyle = 'rgba(5,8,11,0.9)';
  roundRect(ctx, x + 10, y + 10, 46, 50, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(132,162,184,0.46)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 8; i++) {
    const yy = y + 14 + i * 6;
    ctx.beginPath(); ctx.moveTo(x + 13, yy); ctx.lineTo(x + 53, yy); ctx.stroke();
  }
  // exhaust stack + muffler
  ctx.fillStyle = '#3a4756';
  roundRect(ctx, x + 64, y + 10, 22, 16, 3);
  ctx.fill();
  ctx.fillStyle = '#0b1015';
  ctx.beginPath(); ctx.arc(x + 75, y + 18, 5, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(196,222,240,0.5)';
  ctx.lineWidth = 1.1;
  ctx.beginPath(); ctx.arc(x + 75, y + 18, 5, 0, TAU); ctx.stroke();
  // control panel
  ctx.fillStyle = '#161e26';
  roundRect(ctx, x + 92, y + 12, 26, 44, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(140,170,192,0.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
  // indicator lights
  ctx.fillStyle = 'rgba(186,236,250,0.95)';
  ctx.beginPath(); ctx.arc(x + 100, y + 20, 2.2, 0, TAU); ctx.fill();
  ctx.fillStyle = 'rgba(255,186,96,0.95)';
  ctx.beginPath(); ctx.arc(x + 108, y + 20, 2.2, 0, TAU); ctx.fill();
  ctx.fillStyle = 'rgba(146,170,188,0.7)';
  ctx.fillRect(x + 96, y + 30, 18, 3);
  ctx.fillRect(x + 96, y + 37, 18, 3);
  ctx.fillRect(x + 96, y + 44, 12, 3);
  // fuel cap & bolts
  ctx.fillStyle = '#3d4a59';
  ctx.beginPath(); ctx.arc(x + 68, y + h - 14, 4.5, 0, TAU); ctx.fill();
  // stencil label
  ctx.save();
  ctx.translate(x + 58, y + 56);
  ctx.fillStyle = 'rgba(212,226,234,0.62)';
  ctx.font = '700 9px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('GEN-2', 20, 0);
  ctx.restore();
  // heat glow from exhaust/coils
  blob(ctx, x + 40, y + 34, 78, 'rgba(255,164,90,0.14)', 'rgba(200,150,95,0)');
  blob(ctx, x + 75, y + 18, 36, 'rgba(255,178,100,0.26)', 'rgba(255,170,95,0)');
  ctx.restore();
}

function drawCableRun(ctx, pts, width = 3.2) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // shadow
  ctx.strokeStyle = 'rgba(1,2,4,0.5)';
  ctx.lineWidth = width + 1.6;
  ctx.beginPath();
  ctx.moveTo(pts[0][0] + 3, pts[0][1] + 3);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    if (i === 1) ctx.quadraticCurveTo(pts[i][0] + 3, pts[i][1] + 3, mx + 3, my + 3);
    else ctx.quadraticCurveTo(pts[i][0] + 3, pts[i][1] + 3, mx + 3, my + 3);
  }
  const lx = pts[pts.length - 1][0], ly = pts[pts.length - 1][1];
  ctx.lineTo(lx + 3, ly + 3);
  ctx.stroke();
  // dark cable
  ctx.strokeStyle = '#0d1319';
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  ctx.quadraticCurveTo(pts[pts.length - 2][0], pts[pts.length - 2][1], lx, ly);
  ctx.stroke();
  // highlight dashes
  ctx.strokeStyle = 'rgba(146,178,200,0.42)';
  ctx.lineWidth = 1.1;
  ctx.setLineDash([6, 10]);
  ctx.stroke();
  ctx.restore();
}

function drawCrate(ctx, x, y, w, h, rot, label) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  // shadow
  ctx.fillStyle = 'rgba(1,2,4,0.5)';
  roundRect(ctx, -w / 2 + 4, -h / 2 + 5, w, h, 3);
  ctx.fill();
  // body
  roundRect(ctx, -w / 2, -h / 2, w, h, 3);
  ctx.fillStyle = '#222c36';
  ctx.fill();
  ctx.strokeStyle = 'rgba(156,188,210,0.44)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // inner panel
  ctx.strokeStyle = 'rgba(6,10,14,0.8)';
  ctx.lineWidth = 2;
  ctx.strokeRect(-w / 2 + 6, -h / 2 + 6, w - 12, h - 12);
  // plank lines
  ctx.strokeStyle = 'rgba(136,166,188,0.36)';
  ctx.lineWidth = 1;
  if (w >= h) {
    ctx.beginPath(); ctx.moveTo(-w / 2 + 4, 0); ctx.lineTo(w / 2 - 4, 0); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.moveTo(0, -h / 2 + 4); ctx.lineTo(0, h / 2 - 4); ctx.stroke();
  }
  // corner brackets
  ctx.fillStyle = 'rgba(176,204,224,0.55)';
  const cs = 5;
  for (const [cx, cy] of [[-w / 2, -h / 2], [w / 2 - cs, -h / 2], [-w / 2, h / 2 - cs], [w / 2 - cs, h / 2 - cs]]) {
    ctx.fillRect(cx, cy, cs, cs);
  }
  // top highlight
  ctx.strokeStyle = 'rgba(204,228,244,0.46)';
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(-w / 2 + 4, -h / 2 + 1.5); ctx.lineTo(w / 2 - 4, -h / 2 + 1.5); ctx.stroke();
  if (label) {
    ctx.fillStyle = 'rgba(212,224,228,0.6)';
    ctx.font = '700 7px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, h * 0.18);
  }
  ctx.restore();
}

function drawDrum(ctx, x, y, r, tint = 0) {
  ctx.save();
  // shadow
  ctx.fillStyle = 'rgba(1,2,4,0.55)';
  ctx.beginPath(); ctx.arc(x + 4, y + 5, r, 0, TAU); ctx.fill();
  // body
  ctx.fillStyle = '#202a34';
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  if (tint) {
    ctx.fillStyle = `rgba(190,120,60,${tint})`;
    ctx.beginPath(); ctx.arc(x, y, r - 2, 0, TAU); ctx.fill();
  }
  // rim
  ctx.strokeStyle = 'rgba(164,194,214,0.62)';
  ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.arc(x, y, r - 1, 0, TAU); ctx.stroke();
  ctx.strokeStyle = 'rgba(6,10,14,0.85)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(x, y, r - 4.4, 0, TAU); ctx.stroke();
  // bung
  ctx.fillStyle = 'rgba(186,212,230,0.62)';
  ctx.beginPath(); ctx.arc(x + r * 0.38, y - r * 0.25, 1.8, 0, TAU); ctx.fill();
  // glint arc
  ctx.strokeStyle = 'rgba(204,230,246,0.52)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(x, y, r - 3.4, PI * 1.05, PI * 1.6); ctx.stroke();
  ctx.restore();
}

function drawFloodlight(ctx, x, y, rng) {
  ctx.save();
  ctx.translate(x, y);
  // tripod legs (top-down)
  ctx.strokeStyle = 'rgba(142,172,194,0.62)';
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 3; i++) {
    const a = -PI / 2 + (i - 1) * 1.15 + 0.3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * 15, Math.sin(a) * 12 + 6);
    ctx.stroke();
  }
  // head
  ctx.fillStyle = '#3a4856';
  roundRect(ctx, -10, -12, 20, 12, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,218,236,0.62)';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  // lamp face
  ctx.fillStyle = 'rgba(224,244,255,0.96)';
  ctx.fillRect(-7, -11, 14, 3.4);
  blob(ctx, 0, -10, 30, 'rgba(180,222,244,0.42)', 'rgba(170,215,238,0)');
  ctx.restore();
}

function drawTruck(ctx, x, y, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  // shadow
  ctx.fillStyle = 'rgba(1,2,4,0.55)';
  roundRect(ctx, -86 + 7, -33 + 8, 176, 72, 9);
  ctx.fill();
  // wheels
  ctx.fillStyle = '#05080b';
  for (const wx of [-56, -44, 34, 48]) {
    for (const wy of [-37, 33]) {
      roundRect(ctx, wx, wy, 21, 9, 4);
      ctx.fill();
    }
  }
  // bed (canvas cover) + cab
  roundRect(ctx, -88, -33, 118, 66, 5);
  ctx.fillStyle = '#1d2731';
  ctx.fill();
  ctx.strokeStyle = 'rgba(146,178,200,0.52)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // canvas ribs
  ctx.strokeStyle = 'rgba(5,8,11,0.82)';
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 5; i++) {
    const rx = -82 + i * 23;
    ctx.beginPath(); ctx.moveTo(rx, -30); ctx.lineTo(rx, 30); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(170,200,220,0.36)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 5; i++) {
    const rx = -80 + i * 23;
    ctx.beginPath(); ctx.moveTo(rx, -28); ctx.lineTo(rx, 28); ctx.stroke();
  }
  // cab
  roundRect(ctx, 30, -31, 58, 62, 10);
  ctx.fillStyle = '#28343f';
  ctx.fill();
  ctx.strokeStyle = 'rgba(160,192,214,0.6)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // windshield
  ctx.fillStyle = 'rgba(116,160,192,0.42)';
  roundRect(ctx, 60, -24, 18, 48, 5);
  ctx.fill();
  // hood vents
  ctx.strokeStyle = 'rgba(6,10,14,0.82)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(44, -20); ctx.lineTo(44, 20); ctx.stroke();
  // stencil
  ctx.save();
  ctx.translate(-30, 2);
  ctx.rotate(PI / 2);
  ctx.fillStyle = 'rgba(214,224,222,0.5)';
  ctx.font = '700 10px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('WZ-3 // 07', 0, 0);
  ctx.restore();
  // warm headlight dust
  blob(ctx, 92, 0, 28, 'rgba(190,214,226,0.16)', 'rgba(190,210,220,0)');
  ctx.restore();
}

function drawTarp(ctx, x, y, rot, w = 120, h = 78) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = 'rgba(1,2,4,0.5)';
  roundRect(ctx, -w / 2 + 6, -h / 2 + 7, w, h, 10);
  ctx.fill();
  roundRect(ctx, -w / 2, -h / 2, w, h, 10);
  ctx.fillStyle = '#222d38';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,182,204,0.5)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // folds
  ctx.strokeStyle = 'rgba(5,8,12,0.72)';
  ctx.lineWidth = 1.7;
  for (let i = -2; i <= 2; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 22 - 6, -h / 2 + 6);
    ctx.quadraticCurveTo(i * 22 + 6, 0, i * 22 - 4, h / 2 - 6);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(176,204,224,0.34)';
  ctx.lineWidth = 1.1;
  for (let i = -2; i <= 2; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 22 - 9, -h / 2 + 8);
    ctx.quadraticCurveTo(i * 22 + 3, 0, i * 22 - 7, h / 2 - 8);
    ctx.stroke();
  }
  // pole caps
  ctx.fillStyle = 'rgba(150,176,192,0.42)';
  for (const [px, py] of [[-w / 2 + 8, -h / 2 + 8], [w / 2 - 8, -h / 2 + 8], [-w / 2 + 8, h / 2 - 8], [w / 2 - 8, h / 2 - 8]]) {
    ctx.beginPath(); ctx.arc(px, py, 2.6, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

function drawCone(ctx, x, y) {
  ctx.save();
  ctx.fillStyle = 'rgba(1,2,4,0.5)';
  ctx.beginPath(); ctx.arc(x + 2.5, y + 3, 7.5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#2a3540';
  ctx.beginPath(); ctx.arc(x, y, 7.4, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(224,160,86,0.7)';
  ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.arc(x, y, 4.9, 0, TAU); ctx.stroke();
  ctx.fillStyle = 'rgba(230,176,104,0.82)';
  ctx.beginPath(); ctx.arc(x, y, 2.3, 0, TAU); ctx.fill();
  ctx.restore();
}

function drawMast(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  // base + guy wires
  ctx.strokeStyle = 'rgba(136,168,190,0.5)';
  ctx.lineWidth = 1.3;
  for (let i = 0; i < 3; i++) {
    const a = i * TAU / 3 + 0.4;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * 38, Math.sin(a) * 38); ctx.stroke();
  }
  blob(ctx, 2, 3, 12, 'rgba(1,2,4,0.6)', 'rgba(1,2,4,0)');
  ctx.fillStyle = '#1c2630';
  ctx.beginPath(); ctx.arc(0, 0, 5.4, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(180,208,228,0.62)';
  ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.arc(0, 0, 5.4, 0, TAU); ctx.stroke();
  // dish / antenna bar
  ctx.fillStyle = '#33404e';
  ctx.save();
  ctx.rotate(-0.5);
  roundRect(ctx, -18, -3, 36, 6, 3);
  ctx.fill();
  ctx.restore();
  // blink light
  blob(ctx, 0, 0, 16, 'rgba(255,70,58,0.5)', 'rgba(255,70,58,0)');
  ctx.fillStyle = 'rgba(255,136,120,0.95)';
  ctx.beginPath(); ctx.arc(0, 0, 2.4, 0, TAU); ctx.fill();
  ctx.restore();
}

function drawSouthScenery(ctx, rng) {
  // ---- floodlight cool pools baked on the pad (under props) ----
  const lights = [332, 760, 1184, 1596];
  for (const lx of lights) {
    blob(ctx, lx, 630, 190, 'rgba(126,164,196,0.14)', 'rgba(118,150,178,0)', 1, 0.72);
  }
  // generator light + tarp light
  blob(ctx, 262, 704, 124, 'rgba(160,196,220,0.09)', 'rgba(160,196,220,0)', 1.1, 0.8);
  blob(ctx, 1734, 1010, 114, 'rgba(160,196,220,0.085)', 'rgba(160,196,220,0)', 1.1, 0.8);
  // extraction pad staging glow
  blob(ctx, 1504, 1010, 150, 'rgba(140,176,204,0.07)', 'rgba(140,176,204,0)', 1.1, 0.9);

  // ---- generator, cables, drums (west) ----
  drawGenerator(ctx, 196, 664);
  drawCableRun(ctx, [[322, 692], [368, 680], [412, 632], [438, 578], [452, 562]], 3.4);
  drawCableRun(ctx, [[238, 734], [250, 790], [360, 842], [560, 866]], 2.8);
  drawCableRun(ctx, [[320, 716], [352, 760], [370, 860], [430, 960], [560, 1000]], 2.2);
  drawDrum(ctx, 350, 640, 15, 0);
  drawDrum(ctx, 378, 654, 14, 0.1);
  drawDrum(ctx, 338, 668, 14, 0);
  drawDrum(ctx, 86, 772, 15, 0.12);
  drawDrum(ctx, 112, 786, 14, 0);
  drawDrum(ctx, 74, 798, 13, 0);

  // ---- ammo belts & small crates near the wall ----
  drawCrate(ctx, 1668, 696, 46, 36, 0.1, 'AMMO');
  drawCrate(ctx, 1714, 662, 40, 40, -0.06, '');
  drawCrate(ctx, 1622, 656, 34, 34, 0.3, '');
  drawCrate(ctx, 716, 692, 50, 38, -0.08, 'WZ-3');
  drawCrate(ctx, 762, 726, 34, 34, 0.2, '');
  drawCrate(ctx, 106, 1004, 54, 42, 0.1, 'RATIONS');
  drawCrate(ctx, 160, 1046, 38, 38, -0.2, '');
  drawCrate(ctx, 980, 1032, 46, 38, 0.15, 'AMMO');
  drawCrate(ctx, 1028, 1064, 34, 30, -0.1, '');
  drawCrate(ctx, 1834, 862, 44, 46, 0.2, '');
  drawCrate(ctx, 1862, 916, 30, 30, 0, '');
  drawCrate(ctx, 812, 1012, 40, 32, -0.12, 'MED');

  // ---- drums (east / south) ----
  drawDrum(ctx, 1592, 986, 15, 0);
  drawDrum(ctx, 1620, 1002, 14, 0.14);
  drawDrum(ctx, 1586, 1016, 14, 0);
  drawDrum(ctx, 1612, 1032, 13, 0.08);
  drawDrum(ctx, 892, 952, 14, 0);
  drawDrum(ctx, 916, 966, 13, 0.1);

  // ---- truck parked south-west ----
  drawTruck(ctx, 420, 1022, -0.07);

  // ---- extraction staging: tarp + mast + pad ----
  drawTarp(ctx, 1738, 1006, 0.08, 122, 80);
  drawMast(ctx, 1836, 714);
  drawCableRun(ctx, [[1836, 714], [1824, 780], [1792, 860], [1760, 950]], 2.2);
  drawExtractionPad(ctx, rng);

  // ---- cones ----
  drawCone(ctx, 632, 796);
  drawCone(ctx, 874, 798);
  drawCone(ctx, 1286, 790);
  drawCone(ctx, 56, 932);
  drawCone(ctx, 1252, 942);
  drawCone(ctx, 1560, 772);

  // ---- yard debris & shells ----
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < 190; i++) {
    const x = rng() * W, y = range(rng, 566, 1150);
    // keep the LZ-3 lettering readable
    if (Math.hypot(x - 1504, y - 1010) < 60) continue;
    const k = rng();
    if (k < 0.45) {
      ctx.fillStyle = `rgba(18,24,31,${0.5 + rng() * 0.3})`;
      ctx.beginPath(); ctx.arc(x, y, range(rng, 1, 3.4), 0, TAU); ctx.fill();
    } else if (k < 0.72) {
      // spent brass glint
      ctx.fillStyle = `rgba(190,160,96,${0.18 + rng() * 0.2})`;
      ctx.fillRect(x, y, 2.4, 1.1);
    } else {
      ctx.strokeStyle = `rgba(92,114,132,${0.10 + rng() * 0.12})`;
      ctx.lineWidth = 1;
      const a = rng() * PI;
      const l = range(rng, 3, 11);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Ground layer build
// ---------------------------------------------------------------------------

function buildGround(seed) {
  const rng = mulberry32(hashSeed(seed + ':ground'));
  const S = BG_SCALE;
  const canvas = makeCanvas(W * S, H * S);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(S, 0, 0, S, 0, 0);

  // 1. base asphalt (north dead zone = coldest, darkest ground)
  ctx.fillStyle = '#070a0f';
  ctx.fillRect(0, 0, W, H);

  // 1b. south yard ground is slightly lighter than the dead zone
  const yardBg = ctx.createLinearGradient(0, 558, 0, H);
  yardBg.addColorStop(0, '#0e1319');
  yardBg.addColorStop(0.55, '#0c1117');
  yardBg.addColorStop(1, '#090d12');
  ctx.fillStyle = yardBg;
  ctx.fillRect(0, 558, W, H - 558);

  // 2. large tonal mottling (asphalt repairs / cold patches)
  for (let i = 0; i < 170; i++) {
    const x = range(rng, -40, W + 40), y = range(rng, -40, H + 40);
    const r = range(rng, 50, 260);
    const north = y < 520;
    const light = rng() < 0.46;
    const sx = range(rng, 0.8, 2.0), sy = range(rng, 0.45, 1.15);
    if (light) {
      const a = north ? range(rng, 0.04, 0.1) : range(rng, 0.06, 0.14);
      blob(ctx, x, y, r, `rgba(${north ? 38 : 48},${north ? 56 : 64},${north ? 78 : 78},${a})`, 'rgba(40,58,78,0)', sx, sy, rng() * TAU);
    } else {
      blob(ctx, x, y, r, `rgba(2,4,7,${range(rng, 0.14, 0.34)})`, 'rgba(2,4,7,0)', sx, sy, rng() * TAU);
    }
  }

  // 2b. coarse asphalt texture: many tiny dark/light aggregate dabs (reads as worn tarmac, not static)
  for (let i = 0; i < 1500; i++) {
    const x = rng() * W, y = rng() * H;
    const r = range(rng, 2, 9);
    const light = rng() < 0.42;
    ctx.fillStyle = light ? `rgba(74,92,110,${range(rng, 0.03, 0.09)})` : `rgba(1,2,4,${range(rng, 0.08, 0.2)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * range(rng, 0.35, 0.8), rng() * PI, 0, TAU);
    ctx.fill();
  }

  // 3. north dead zone: cold wash + faint fog banks
  const northGrad = ctx.createLinearGradient(0, 0, 0, 470);
  northGrad.addColorStop(0, 'rgba(3,6,11,0.74)');
  northGrad.addColorStop(0.6, 'rgba(4,8,13,0.36)');
  northGrad.addColorStop(1, 'rgba(5,9,15,0)');
  ctx.fillStyle = northGrad;
  ctx.fillRect(0, 0, W, 470);
  for (let i = 0; i < 8; i++) {
    const x = range(rng, 0, W), y = range(rng, 40, 430);
    blob(ctx, x, y, range(rng, 170, 380), 'rgba(54,84,112,0.10)', 'rgba(54,84,112,0)', range(rng, 1.4, 2.2), 0.55, range(rng, -0.3, 0.3));
  }

  // 4. south concrete pad (against the wall) — lighter, structured slabs
  {
    const padX0 = 28, padX1 = 1892, padY0 = 558, padY1 = 742;
    // slab boundaries with slight jitter
    const joints = [padX0];
    for (let x = padX0 + 118; x < padX1 - 60; x += 142) joints.push(x + (rng() - 0.5) * 8);
    joints.push(padX1);
    // base + per-slab tone variation
    ctx.fillStyle = '#1b232c';
    ctx.fillRect(padX0, padY0, padX1 - padX0, padY1 - padY0);
    for (let i = 0; i < joints.length - 1; i++) {
      const sx0 = joints[i], sx1 = joints[i + 1];
      const tone = pick3(rng, 0, 1, 2);
      const fill = tone === 0 ? 'rgba(52,66,80,0.34)' : tone === 1 ? 'rgba(8,11,15,0.28)' : 'rgba(34,46,58,0.24)';
      ctx.fillStyle = fill;
      ctx.fillRect(sx0, padY0, sx1 - sx0, 84);
      ctx.fillRect(sx0, padY0 + 84, sx1 - sx0, 52);
      ctx.fillRect(sx0, padY0 + 136, sx1 - sx0, padY1 - padY0 - 136);
    }
    const pg = ctx.createLinearGradient(0, padY0, 0, padY1);
    pg.addColorStop(0, 'rgba(2,4,7,0.42)');
    pg.addColorStop(0.16, 'rgba(2,4,7,0.06)');
    pg.addColorStop(0.8, 'rgba(2,4,7,0.12)');
    pg.addColorStop(1, 'rgba(2,4,7,0.42)');
    ctx.fillStyle = pg;
    ctx.fillRect(padX0, padY0, padX1 - padX0, padY1 - padY0);
    // top light lip (cold wall lamps wash the slab edge)
    ctx.fillStyle = 'rgba(132,168,196,0.16)';
    ctx.fillRect(padX0, padY0 + 3, padX1 - padX0, 2);
    // edge shading / lip
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(padX0, padY1, padX1 - padX0, 8);
    ctx.fillStyle = 'rgba(2,4,7,0.85)';
    ctx.fillRect(padX0, padY0 - 2, padX1 - padX0, 5);
    // concrete slab stains & tonal variation
    for (let i = 0; i < 64; i++) {
      const x = range(rng, padX0, padX1), y = range(rng, padY0, padY1);
      const light = rng() < 0.46;
      blob(ctx, x, y, range(rng, 24, 96), light ? 'rgba(92,112,130,0.12)' : 'rgba(3,5,8,0.28)', light ? 'rgba(92,112,130,0)' : 'rgba(3,5,8,0)', range(rng, 1, 2.2), 0.55);
    }
    // expansion joints
    for (let i = 1; i < joints.length - 1; i++) {
      const jx = joints[i];
      ctx.strokeStyle = 'rgba(1,3,5,0.82)';
      ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.moveTo(jx, padY0); ctx.lineTo(jx + (rng() - 0.5) * 5, padY1); ctx.stroke();
      ctx.strokeStyle = 'rgba(128,154,176,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(jx + 2.2, padY0 + 4); ctx.lineTo(jx + 2.2, padY1 - 2); ctx.stroke();
    }
    for (const jy of [padY0 + 84, padY0 + 136]) {
      ctx.strokeStyle = 'rgba(1,3,5,0.72)';
      ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(padX0, jy); ctx.lineTo(padX1, jy); ctx.stroke();
      ctx.strokeStyle = 'rgba(128,154,176,0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padX0, jy + 2.2); ctx.lineTo(padX1, jy + 2.2); ctx.stroke();
    }
    // worn hazard strip on pad's south lip (y 743..755)
    ctx.save();
    ctx.beginPath(); ctx.rect(padX0, padY1 + 2, padX1 - padX0, 12); ctx.clip();
    ctx.fillStyle = 'rgba(8,11,14,0.85)';
    ctx.fillRect(padX0, padY1 + 2, padX1 - padX0, 12);
    ctx.strokeStyle = 'rgba(216,154,80,0.52)';
    ctx.lineWidth = 9;
    for (let x = padX0 - 24; x < padX1 + 24; x += 34) {
      ctx.beginPath(); ctx.moveTo(x, padY1 + 17); ctx.lineTo(x + 16, padY1 - 2); ctx.stroke();
    }
    // wear over hazard strip
    for (let i = 0; i < 150; i++) {
      blob(ctx, range(rng, padX0, padX1), padY1 + 8, range(rng, 5, 20), 'rgba(10,14,19,0.8)', 'rgba(10,14,19,0)', range(rng, 1.1, 2.8), 0.5);
    }
    ctx.restore();
    // drill/bolt marks near wall
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = 'rgba(1,3,5,0.7)';
      ctx.beginPath(); ctx.arc(range(rng, padX0 + 40, padX1 - 40), range(rng, 574, 592), 2.2, 0, TAU); ctx.fill();
    }
  }

  // 5. service road (darker tarmac band, clearly readable markings)
  {
    const rg = ctx.createLinearGradient(0, 790, 0, 936);
    rg.addColorStop(0, 'rgba(6,9,13,0.95)');
    rg.addColorStop(0.5, '#0a0e13');
    rg.addColorStop(1, 'rgba(6,9,13,0.95)');
    ctx.fillStyle = '#0a0e13';
    ctx.fillRect(0, 790, W, 146);
    ctx.fillStyle = rg;
    ctx.fillRect(0, 790, W, 146);
    // top edge cold lip + bottom edge
    ctx.fillStyle = 'rgba(110,140,164,0.24)';
    ctx.fillRect(0, 790, W, 2);
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, 934, W, 4);
    // lighter worn wheel paths
    for (const wy of [828, 898]) {
      const wg = ctx.createLinearGradient(0, wy - 20, 0, wy + 20);
      wg.addColorStop(0, 'rgba(46,58,72,0)');
      wg.addColorStop(0.5, 'rgba(46,58,72,0.14)');
      wg.addColorStop(1, 'rgba(46,58,72,0)');
      ctx.fillStyle = wg;
      ctx.fillRect(0, wy - 20, W, 40);
    }
    // tyre streaks
    for (let i = 0; i < 6; i++) {
      const y = range(rng, 812, 916);
      const x0 = range(rng, 0, W - 500);
      const len = range(rng, 260, 620);
      ctx.strokeStyle = `rgba(1,3,5,${range(rng, 0.28, 0.48)})`;
      ctx.lineWidth = range(rng, 6, 12);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.bezierCurveTo(x0 + len * 0.3, y + range(rng, -8, 8), x0 + len * 0.7, y + range(rng, -10, 10), x0 + len, y + range(rng, -14, 14));
      ctx.stroke();
    }
    // asphalt patches on the road
    for (let i = 0; i < 22; i++) {
      blob(ctx, range(rng, 0, W), range(rng, 796, 932), range(rng, 30, 100), rng() < 0.4 ? 'rgba(52,66,82,0.14)' : 'rgba(1,3,5,0.36)', 'rgba(0,0,0,0)', range(rng, 1, 2.4), 0.45);
    }
    drawRoadPaint(ctx, rng);
  }

  // 6. cracks across the world
  for (let i = 0; i < 44; i++) {
    const x = range(rng, 20, W - 20);
    const y = range(rng, 30, H - 30);
    // fewer random cracks inside core pad
    if (y > 560 && y < 740 && rng() < 0.55) continue;
    drawCrack(ctx, rng, x, y, rng() * TAU, range(rng, 46, 180), range(rng, 1.5, 3), range(rng, 0.68, 0.92));
  }
  // long road cracks
  for (let i = 0; i < 7; i++) {
    const x = range(rng, 40, W - 260);
    drawCrack(ctx, rng, x, range(rng, 800, 924), range(rng, -0.3, 0.3), range(rng, 120, 300), range(rng, 1.8, 3.4), 0.88);
  }

  // 7. stains and puddles
  for (let i = 0; i < 18; i++) drawOilStain(ctx, rng, range(rng, 20, W - 20), range(rng, 40, H - 40), range(rng, 18, 54));
  drawPuddle(ctx, rng, 590, 428, 34);
  drawPuddle(ctx, rng, 1180, 360, 28);
  drawPuddle(ctx, rng, 1460, 466, 30);
  drawPuddle(ctx, rng, 300, 190, 26);
  drawPuddle(ctx, rng, 612, 760, 28);
  drawPuddle(ctx, rng, 1096, 978, 32);
  drawPuddle(ctx, rng, 1768, 548, 20);

  // 8. path chevrons
  drawPathChevrons(ctx);

  // 9. scenery
  drawNorthScenery(ctx, rng);
  drawSouthScenery(ctx, rng);

  // 10. baked thermal/light variation over ground
  //     faint residual heat pockets (very low saturation, dead-cold world with traces of warmth)
  blob(ctx, 610, 214, 90, 'rgba(204,142,86,0.075)', 'rgba(190,140,90,0)', 1.2, 0.8);
  blob(ctx, 1388, 154, 90, 'rgba(204,142,86,0.07)', 'rgba(190,140,90,0)', 1.2, 0.8);
  blob(ctx, 930, 114, 70, 'rgba(204,142,86,0.06)', 'rgba(190,140,90,0)', 1.2, 0.8);
  blob(ctx, 430, 1010, 120, 'rgba(190,156,112,0.055)', 'rgba(180,150,110,0)', 1.4, 0.8);
  blob(ctx, 262, 700, 130, 'rgba(255,168,92,0.14)', 'rgba(200,150,95,0)', 1.2, 0.9);
  blob(ctx, 258, 696, 56, 'rgba(255,176,96,0.14)', 'rgba(255,160,80,0)', 1.1, 0.8);
  //     cold light wash on the pad top edge near wall lamps
  for (const lx of [332, 760, 1184, 1596]) {
    blob(ctx, lx, 588, 130, 'rgba(150,196,224,0.10)', 'rgba(150,190,215,0)', 1.5, 0.6);
  }
  //     cold ground mist pockets in the dead zone
  blob(ctx, 260, 420, 190, 'rgba(90,128,158,0.08)', 'rgba(90,128,158,0)', 1.8, 0.5, 0.2);
  blob(ctx, 1080, 200, 210, 'rgba(90,128,158,0.07)', 'rgba(90,128,158,0)', 1.9, 0.5, -0.15);
  blob(ctx, 1660, 380, 170, 'rgba(90,128,158,0.075)', 'rgba(90,128,158,0)', 1.7, 0.5, 0.3);
  blob(ctx, 690, 392, 180, 'rgba(96,134,164,0.07)', 'rgba(96,134,164,0)', 1.7, 0.45, -0.1);
  blob(ctx, 1460, 344, 170, 'rgba(96,134,164,0.065)', 'rgba(96,134,164,0)', 1.7, 0.45, 0.15);
  //     faint residual warmth rising off the north vents / fresh scorches
  for (const v of NORTH_VENTS) {
    blob(ctx, v.x, v.y - 6, 58, 'rgba(255,164,92,0.07)', 'rgba(255,150,80,0)', 1.0, 1.25);
  }
  //     world-edge cooling vignette
  const vg = ctx.createRadialGradient(W * 0.5, 560, 420, W * 0.5, 560, 1240);
  vg.addColorStop(0, 'rgba(2,4,8,0)');
  vg.addColorStop(0.72, 'rgba(2,4,8,0.22)');
  vg.addColorStop(1, 'rgba(2,4,8,0.55)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);

  // 11. device-resolution grain (subtle overlay noise + sparse light specks)
  const overlayTile = makeGrainTile(256, hashSeed(seed + ':grain'), 'overlay');
  fillTiledDevice(ctx, canvas, overlayTile, 'overlay', 0.30);
  const speckTile = makeGrainTile(220, hashSeed(seed + ':speck'), 'speck');
  fillTiledDevice(ctx, canvas, speckTile, 'lighter', 0.26);

  return canvas;
}

// ---------------------------------------------------------------------------
// Wall layer build (band only, transparent above/below)
// ---------------------------------------------------------------------------

function wallPlate(ctx, rng, x0, x1, y0, y1, fill, hiAlpha = 0.3) {
  ctx.fillStyle = fill;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  // bevels
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(x0, y1 - 1.5, x1 - x0, 1.5);
  ctx.fillRect(x1 - 1.5, y0, 1.5, y1 - y0);
  ctx.fillStyle = `rgba(160,186,204,${hiAlpha})`;
  ctx.fillRect(x0, y0, x1 - x0, 1.4);
  // rivets
  ctx.fillStyle = 'rgba(212,234,248,0.62)';
  const step = 13;
  for (let x = x0 + 5; x < x1 - 3; x += step) {
    ctx.beginPath(); ctx.arc(x, y0 + 5, 1.1, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(x, y1 - 5, 1.1, 0, TAU); ctx.fill();
  }
}

function drawSandbag(ctx, x, y, len, thick, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = 'rgba(1,2,4,0.5)';
  roundRect(ctx, -len / 2 + 2, -thick / 2 + 3, len, thick, thick / 2);
  ctx.fill();
  roundRect(ctx, -len / 2, -thick / 2, len, thick, thick / 2);
  ctx.fillStyle = '#2c3742';
  ctx.fill();
  ctx.strokeStyle = 'rgba(160,186,206,0.5)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // top highlight
  ctx.strokeStyle = 'rgba(206,226,240,0.42)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-len / 2 + 6, -thick * 0.22);
  ctx.lineTo(len / 2 - 6, -thick * 0.22);
  ctx.stroke();
  // seam
  ctx.strokeStyle = 'rgba(6,9,12,0.6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, -thick / 2 + 1.5); ctx.lineTo(0, thick / 2 - 1.5);
  ctx.stroke();
  ctx.restore();
}

function buildWall(seed) {
  const rng = mulberry32(hashSeed(seed + ':wall'));
  const S = BG_SCALE;
  const canvas = makeCanvas(W * S, WALL_BAND_H * S);
  const ctx = canvas.getContext('2d');
  // world coordinate transform: y=WALL_BAND_TOP maps to canvas y=0
  ctx.setTransform(S, 0, 0, S, 0, -WALL_BAND_TOP * S);

  // 1. cast shadow south of the wall
  const sg = ctx.createLinearGradient(0, WALL_BOT, 0, 608);
  sg.addColorStop(0, 'rgba(0,0,0,0.72)');
  sg.addColorStop(0.35, 'rgba(0,0,0,0.4)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sg;
  ctx.fillRect(WALL_X0 - 14, WALL_BOT, (WALL_X1 - WALL_X0) + 28, 52);
  // wall ends: soft drop shadows
  for (const ex of [WALL_X0, WALL_X1]) {
    const eg = ctx.createLinearGradient(ex - 18, 0, ex + 18, 0);
    eg.addColorStop(0, 'rgba(0,0,0,0)');
    eg.addColorStop(0.5, 'rgba(0,0,0,0.5)');
    eg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = eg;
    ctx.fillRect(ex - 18, WALL_TOP, 36, WALL_BOT - WALL_TOP + 16);
  }
  // ambient north-side contact shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(WALL_X0 - 6, WALL_TOP - 3, WALL_X1 - WALL_X0 + 12, 5);

  // 2. concrete base band + footing
  ctx.fillStyle = '#0e1318';
  ctx.fillRect(WALL_X0 - 4, WALL_TOP + 4, WALL_X1 - WALL_X0 + 8, WALL_BOT - WALL_TOP - 4);
  ctx.fillStyle = '#1a2129';
  ctx.fillRect(WALL_X0, WALL_TOP + 2, WALL_X1 - WALL_X0, WALL_BOT - WALL_TOP - 2);

  // 3. scrap plates (random widths along the wall)
  let px = WALL_X0;
  const plateFills = ['#28323c', '#2d3844', '#242d36', '#323e4a', '#2a3540', '#36302a', '#26303a'];
  let idx = 0;
  while (px < WALL_X1 - 6) {
    let pw = range(rng, 44, 94);
    if (px + pw > WALL_X1 - 30) pw = WALL_X1 - px;
    const top = WALL_TOP + range(rng, 3, 6);
    const bot = WALL_BOT - range(rng, 3, 6);
    wallPlate(ctx, rng, px + 1, px + pw - 1, top, bot, plateFills[idx % plateFills.length], range(rng, 0.3, 0.48));
    // occasional diagonal weld / brace
    if (rng() < 0.42 && pw > 40) {
      ctx.strokeStyle = 'rgba(6,10,14,0.85)';
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      if (rng() < 0.5) { ctx.moveTo(px + 4, top + 3); ctx.lineTo(px + pw - 4, bot - 3); }
      else { ctx.moveTo(px + pw - 4, top + 3); ctx.lineTo(px + 4, bot - 3); }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(184,212,232,0.34)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    // weld seam between plates
    ctx.fillStyle = 'rgba(2,4,7,0.9)';
    ctx.fillRect(px + pw - 1.5, WALL_TOP + 3, 3, WALL_BOT - WALL_TOP - 6);
    ctx.fillStyle = 'rgba(170,198,218,0.32)';
    ctx.fillRect(px + pw + 1.5, WALL_TOP + 4, 1.2, WALL_BOT - WALL_TOP - 8);
    px += pw;
    idx++;
  }

  // 4. heavy top & bottom rails
  ctx.fillStyle = '#36424f';
  ctx.fillRect(WALL_X0 - 2, WALL_TOP, WALL_X1 - WALL_X0 + 4, 6);
  ctx.fillStyle = 'rgba(206,230,246,0.6)';
  ctx.fillRect(WALL_X0 - 2, WALL_TOP, WALL_X1 - WALL_X0 + 4, 1.8);
  ctx.fillStyle = '#2a343f';
  ctx.fillRect(WALL_X0 - 2, WALL_BOT - 6, WALL_X1 - WALL_X0 + 4, 6);
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(WALL_X0 - 2, WALL_BOT, WALL_X1 - WALL_X0 + 4, 2.4);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(WALL_X0 - 2, WALL_TOP - 1.6, WALL_X1 - WALL_X0 + 4, 1.6);

  // 5. hazard chevron strip on south face (segments between ribs)
  ctx.save();
  ctx.beginPath();
  ctx.rect(WALL_X0 + 6, WALL_BOT - 12, WALL_X1 - WALL_X0 - 12, 6.5);
  ctx.clip();
  ctx.fillStyle = 'rgba(6,8,10,0.92)';
  ctx.fillRect(WALL_X0, WALL_BOT - 12, WALL_X1 - WALL_X0, 7);
  ctx.strokeStyle = 'rgba(228,160,80,0.70)';
  ctx.lineWidth = 6.5;
  for (let x = WALL_X0 - 12; x < WALL_X1 + 12; x += 19) {
    ctx.beginPath(); ctx.moveTo(x, WALL_BOT - 4); ctx.lineTo(x + 12, WALL_BOT - 13); ctx.stroke();
  }
  // grime over hazard strip
  for (let i = 0; i < 34; i++) {
    blob(ctx, range(rng, WALL_X0, WALL_X1), WALL_BOT - 8, range(rng, 5, 14), 'rgba(6,9,12,0.8)', 'rgba(8,11,14,0)', range(rng, 0.8, 1.8), 0.45);
  }
  ctx.restore();

  // 6. heavy vertical ribs at segment joints + mid ribs
  const ribXs = [];
  for (let i = 0; i <= SEG_COUNT; i++) ribXs.push(WALL_X0 + i * SEG_W);
  for (let i = 0; i < SEG_COUNT; i++) ribXs.push(WALL_X0 + (i + 0.5) * SEG_W);
  for (const rx of ribXs) {
    const isJoint = Math.abs(((rx - WALL_X0) / SEG_W) - Math.round((rx - WALL_X0) / SEG_W)) < 0.01;
    const rw = isJoint ? 13 : 8;
    // shadow east
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(rx - rw / 2 + 3, WALL_TOP - 4, rw, WALL_BOT - WALL_TOP + 12);
    // post body (overhangs wall top/bottom for a chunky barricade feel)
    ctx.fillStyle = isJoint ? '#3c4957' : '#34404d';
    roundRect(ctx, rx - rw / 2, WALL_TOP - 6, rw, WALL_BOT - WALL_TOP + 12, 2.5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(196,222,240,0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(rx - rw / 2 + 1.8, WALL_TOP - 4); ctx.lineTo(rx - rw / 2 + 1.8, WALL_BOT + 4); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.moveTo(rx + rw / 2 - 1.8, WALL_TOP - 4); ctx.lineTo(rx + rw / 2 - 1.8, WALL_BOT + 4); ctx.stroke();
    // bolts
    ctx.fillStyle = 'rgba(214,234,246,0.72)';
    for (const by of [WALL_TOP + 2, WALL_BOT - 4]) {
      ctx.beginPath(); ctx.arc(rx, by, 1.8, 0, TAU); ctx.fill();
    }
    // end caps
    ctx.fillStyle = '#0e141a';
    ctx.fillRect(rx - rw / 2 - 1, WALL_TOP - 7, rw + 2, 2.6);
    ctx.fillRect(rx - rw / 2 - 1, WALL_BOT + 4.5, rw + 2, 2.6);
    // joint weld plates
    if (isJoint) {
      ctx.fillStyle = 'rgba(196,220,238,0.26)';
      ctx.fillRect(rx - rw / 2 - 7, WALL_TOP + 8, 5, WALL_BOT - WALL_TOP - 16);
      ctx.fillRect(rx + rw / 2 + 2, WALL_TOP + 8, 5, WALL_BOT - WALL_TOP - 16);
    }
  }

  // 7. X-brace cables across a couple of spans
  ctx.strokeStyle = 'rgba(6,9,12,0.85)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  for (const sx of [WALL_X0 + SEG_W * 1.1, WALL_X0 + SEG_W * 2.1, WALL_X0 + SEG_W * 3.05, WALL_X0 + SEG_W * 4.15]) {
    const wSpan = 52;
    const yy0 = WALL_TOP + 6, yy1 = WALL_BOT - 13;
    ctx.beginPath(); ctx.moveTo(sx, yy0); ctx.lineTo(sx + wSpan, yy1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sx + wSpan, yy0); ctx.lineTo(sx, yy1); ctx.stroke();
    ctx.strokeStyle = 'rgba(140,166,184,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(sx, yy0 - 1); ctx.lineTo(sx + wSpan, yy1 - 1); ctx.stroke();
    ctx.strokeStyle = 'rgba(6,9,12,0.85)';
    ctx.lineWidth = 3;
  }

  // 8. stencil markings on plates
  ctx.save();
  ctx.font = '700 7px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(218,228,236,0.42)';
  const marks = ['B-01', 'WZ-3', 'NO ENTRY', 'B-02', 'HOLD', 'B-03', 'B-04', 'B-05'];
  for (let i = 0; i < marks.length; i++) {
    const mx = WALL_X0 + 40 + i * 200 + range(rng, -24, 24);
    ctx.fillText(marks[i], mx, WALL_TOP + 14.5);
  }
  ctx.restore();

  // 9. south-face sandbag emplacements
  for (const [cx, count] of [[600, 4], [940, 4], [1264, 4], [1548, 3], [286, 3], [1716, 2]]) {
    for (let i = 0; i < count; i++) {
      const sx = cx + (i - (count - 1) / 2) * 29 + range(rng, -3, 3);
      drawSandbag(ctx, sx, WALL_BOT + 4.5 + (i % 2) * 3, 29, 10.5, range(rng, -0.1, 0.1));
    }
    // second row
    for (let i = 0; i < count - 1; i++) {
      const sx = cx + (i - (count - 2) / 2) * 28 + range(rng, -3, 3);
      drawSandbag(ctx, sx, WALL_BOT + 13 + (i % 2) * 2, 27, 10, range(rng, -0.12, 0.12));
    }
  }
  // north-face sandbag piles (sparser)
  for (const [cx, count] of [[470, 3], [1108, 3], [1660, 2]]) {
    for (let i = 0; i < count; i++) {
      const sx = cx + (i - (count - 1) / 2) * 28;
      drawSandbag(ctx, sx, WALL_TOP - 4.5 - (i % 2) * 2.5, 27, 10, range(rng, -0.14, 0.14));
    }
  }

  // 10. barbed wire coil along the north edge
  ctx.save();
  ctx.strokeStyle = 'rgba(164,190,210,0.52)';
  ctx.lineWidth = 1.2;
  for (let x = WALL_X0 + 12; x < WALL_X1 - 12; x += 17) {
    ctx.beginPath();
    ctx.arc(x, WALL_TOP - 4, 7.5, PI * 0.1, PI * 0.95);
    ctx.stroke();
    // barbs
    ctx.beginPath(); ctx.moveTo(x + 2, WALL_TOP - 10); ctx.lineTo(x - 2, WALL_TOP - 13); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 2, WALL_TOP - 9); ctx.lineTo(x + 3, WALL_TOP - 13); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(8,12,16,0.7)';
  ctx.lineWidth = 0.7;
  ctx.beginPath(); ctx.moveTo(WALL_X0 + 6, WALL_TOP - 4); ctx.lineTo(WALL_X1 - 6, WALL_TOP - 4); ctx.stroke();
  ctx.restore();

  // 11. floodlights mounted on south face
  for (const lx of [332, 760, 1184, 1596]) {
    // bracket
    ctx.fillStyle = '#080b0f';
    ctx.fillRect(lx - 3, WALL_BOT - 17, 6, 12);
    ctx.fillStyle = '#43525f';
    roundRect(ctx, lx - 13, WALL_BOT - 12, 26, 8, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(204,230,246,0.68)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    // glow + lamp line
    blob(ctx, lx, WALL_BOT - 3, 42, 'rgba(176,222,246,0.5)', 'rgba(168,214,238,0)', 1, 0.8);
    ctx.fillStyle = 'rgba(238,250,255,0.98)';
    ctx.fillRect(lx - 9, WALL_BOT - 6.5, 18, 2.8);
    // lamp housing glint
    ctx.fillStyle = 'rgba(214,238,252,0.75)';
    ctx.beginPath(); ctx.arc(lx, WALL_BOT - 8, 2.2, 0, TAU); ctx.fill();
  }

  // 12. top rim cold light line (moon/drone IR bounce) & subtle reserve glow
  ctx.fillStyle = 'rgba(186,220,242,0.3)';
  ctx.fillRect(WALL_X0, WALL_TOP - 0.5, WALL_X1 - WALL_X0, 1.4);

  return canvas;
}

// ---------------------------------------------------------------------------
// Dynamic wall helpers (breaches, damage, flashes)
// ---------------------------------------------------------------------------

function segKey(x0, x1) {
  return `${Math.round(x0)}_${Math.round(x1)}`;
}

function makeBreachShape(x0, x1, index) {
  const rng = mulberry32(hashSeed(`breach:${index}:${segKey(x0, x1)}`));
  const xa = x0 + 5, xb = x1 - 5;
  const n = 9;
  const top = [], bot = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = xa + (xb - xa) * t + (i > 0 && i < n ? range(rng, -4, 4) : 0);
    // ragged edges bulge slightly outward into north / south (stay within the wall body)
    const edge = Math.sin(t * PI);
    top.push([x, WALL_TOP - 2 - edge * range(rng, 1, 8) - (i % 2) * 2.4]);
    bot.push([x, WALL_BOT + 1 + edge * range(rng, 3, 15) + (i % 2) * 3]);
  }
  // shard teeth at both ends pointing inward
  const shards = [];
  for (const side of [0, 1]) {
    const baseX = side === 0 ? xa : xb;
    const dir = side === 0 ? 1 : -1;
    const k = 3 + ((rng() * 2) | 0);
    for (let i = 0; i < k; i++) {
      const y = WALL_TOP + 2 + (i / k) * (WALL_BOT - WALL_TOP - 4) + range(rng, 0, 4);
      const len = range(rng, 14, 32);
      const thick = range(rng, 5, 10);
      shards.push({
        ax: baseX, ay: y,
        bx: baseX + dir * len, by: y + range(rng, -6, 6),
        cx: baseX, cy: y + thick * dir * (side === 0 ? 1 : -1),
        baseX, baseY: y, dir, len, y: y + thick * 0.4,
      });
    }
  }
  // rubble chunks
  const rubble = [];
  for (let i = 0; i < 22; i++) {
    const south = rng() < 0.68;
    const rx = range(rng, xa - 4, xb + 4);
    const ry = south ? range(rng, WALL_BOT + 4, WALL_BOT + 38) : range(rng, WALL_TOP - 24, WALL_TOP - 2);
    rubble.push({
      x: rx, y: ry, w: range(rng, 4, 13), h: range(rng, 3, 8),
      rot: rng() * TAU, tone: rng(), hi: rng() < 0.4,
    });
  }
  // crack spurs on intact stubs
  const spurs = [];
  for (let i = 0; i < 6; i++) {
    const side = rng() < 0.5 ? 0 : 1;
    const sx = side === 0 ? xa - range(rng, 6, 30) : xb + range(rng, 6, 30);
    const sy = range(rng, WALL_TOP + 4, WALL_BOT - 4);
    const a = (side === 0 ? -1 : 1) * range(rng, 0.2, 0.9);
    spurs.push({ x: sx, y: sy, dx: Math.cos(a) * range(rng, 10, 22), dy: Math.sin(a) * range(rng, 8, 16) });
  }
  return { top, bot, shards, rubble, spurs, xa, xb, cx: (x0 + x1) / 2 };
}

function getBreachShape(bg, seg, index) {
  const x0 = Number.isFinite(seg.x0) ? seg.x0 : WALL_X0 + index * SEG_W;
  const x1 = Number.isFinite(seg.x1) ? seg.x1 : x0 + SEG_W;
  const key = segKey(x0, x1);
  let shape = bg.breachCache.get(key);
  if (!shape) {
    shape = makeBreachShape(x0, x1, index);
    bg.breachCache.set(key, shape);
  }
  return shape;
}

function pathPoly(ctx, pts) {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]); else ctx.lineTo(pts[i][0], pts[i][1]);
  }
}

function drawBreach(ctx, bg, seg, index, time) {
  const sh = getBreachShape(bg, seg, index);
  const { top, bot, xa, xb, cx } = sh;

  // 1. ragged dark hole punched through the wall (jagged top edge + jagged bottom edge)
  const hole = top.slice();
  for (let i = bot.length - 1; i >= 0; i--) hole.push(bot[i]);
  ctx.save();
  // soft cast shadow bleeding south of the gap
  const sg = ctx.createLinearGradient(0, WALL_BOT - 2, 0, WALL_BOT + 40);
  sg.addColorStop(0, 'rgba(0,0,0,0.62)');
  sg.addColorStop(0.4, 'rgba(0,0,0,0.32)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sg;
  ctx.fillRect(xa + 2, WALL_BOT - 2, (xb - xa) - 4, 42);
  // hole fill: cold black with faint blue depth at the top
  const dg = ctx.createLinearGradient(0, WALL_TOP - 12, 0, WALL_BOT + 18);
  dg.addColorStop(0, '#070b11');
  dg.addColorStop(0.4, '#030507');
  dg.addColorStop(0.85, '#020304');
  dg.addColorStop(1, '#06090d');
  ctx.fillStyle = dg;
  pathPoly(ctx, hole);
  ctx.closePath();
  ctx.fill();
  // interior depth shading near top and bottom lips
  ctx.save();
  pathPoly(ctx, hole);
  ctx.closePath();
  ctx.clip();
  const ig = ctx.createLinearGradient(0, WALL_TOP - 8, 0, WALL_BOT + 10);
  ig.addColorStop(0, 'rgba(0,0,0,0.75)');
  ig.addColorStop(0.3, 'rgba(0,0,0,0)');
  ig.addColorStop(0.75, 'rgba(0,0,0,0)');
  ig.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = ig;
  ctx.fillRect(xa, WALL_TOP - 16, xb - xa, WALL_BOT - WALL_TOP + 36);
  // a couple of faint exposed inner edges (cold glints deep in the gap)
  ctx.strokeStyle = 'rgba(110,140,164,0.22)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(xa + 12, WALL_TOP + 6); ctx.lineTo(xa + 24, WALL_BOT - 4);
  ctx.moveTo(xb - 14, WALL_TOP + 4); ctx.lineTo(xb - 26, WALL_BOT - 6);
  ctx.stroke();
  ctx.restore();

  // 2. torn concrete / steel lips along the ragged top & bottom edges
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  pathPoly(ctx, top);
  ctx.strokeStyle = 'rgba(3,5,8,0.95)';
  ctx.lineWidth = 7;
  ctx.stroke();
  pathPoly(ctx, top);
  ctx.strokeStyle = 'rgba(150,180,202,0.62)';
  ctx.lineWidth = 2.2;
  ctx.stroke();
  pathPoly(ctx, bot);
  ctx.strokeStyle = 'rgba(3,5,8,0.95)';
  ctx.lineWidth = 8;
  ctx.stroke();
  pathPoly(ctx, bot);
  ctx.strokeStyle = 'rgba(140,170,194,0.52)';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.restore();

  // 3. torn stubs / shard teeth on both ends
  ctx.save();
  for (const s of sh.shards) {
    const dir = s.dir;
    ctx.beginPath();
    ctx.moveTo(s.baseX, s.ay);
    ctx.lineTo(s.baseX + dir * s.len, s.by);
    ctx.lineTo(s.baseX + dir * (s.len * 0.46), s.by + dir * 3.5);
    ctx.lineTo(s.baseX, s.ay + 9);
    ctx.closePath();
    ctx.fillStyle = s.hi ? '#2a343f' : '#1c242d';
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,178,198,0.34)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(s.baseX, s.ay);
    ctx.lineTo(s.baseX + dir * s.len, s.by);
    ctx.stroke();
  }
  // stub cracks
  ctx.strokeStyle = 'rgba(2,4,6,0.85)';
  ctx.lineWidth = 1.6;
  for (const sp of sh.spurs) {
    ctx.beginPath();
    ctx.moveTo(sp.x, sp.y);
    ctx.lineTo(sp.x + sp.dx * 0.5 + 2, sp.y + sp.dy * 0.5 - 2);
    ctx.lineTo(sp.x + sp.dx, sp.y + sp.dy);
    ctx.stroke();
  }
  // 3. rubble chunks
  for (const rb of sh.rubble) {
    ctx.save();
    ctx.translate(rb.x, rb.y);
    ctx.rotate(rb.rot);
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(-rb.w / 2 + 1.5, -rb.h / 2 + 2, rb.w, rb.h);
    ctx.fillStyle = rb.tone < 0.35 ? '#242e38' : rb.tone < 0.7 ? '#1a222a' : '#2d3742';
    ctx.fillRect(-rb.w / 2, -rb.h / 2, rb.w, rb.h);
    if (rb.hi) {
      ctx.fillStyle = 'rgba(160,188,208,0.34)';
      ctx.fillRect(-rb.w / 2, -rb.h / 2, rb.w, 1.2);
    }
    ctx.restore();
  }
  ctx.restore();

  // 4. pulsing red breach beacon (additive)
  const pulse = 0.55 + 0.45 * Math.sin(time * 5.2 + index * 1.7);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  blob(ctx, cx, WALL_BOT + 4, 78, `rgba(255,58,46,${0.14 + 0.2 * pulse})`, 'rgba(255,58,46,0)', 1.15, 0.62);
  blob(ctx, cx, WALL_TOP - 2, 56, `rgba(255,58,46,${0.08 + 0.12 * pulse})`, 'rgba(255,58,46,0)', 1.1, 0.5);
  // beacon bar / lamps on the gap edges
  ctx.fillStyle = `rgba(255,96,80,${0.55 + 0.45 * pulse})`;
  ctx.fillRect(xa - 2, WALL_TOP + 3, 3, WALL_BOT - WALL_TOP - 6);
  ctx.fillRect(xb - 1, WALL_TOP + 3, 3, WALL_BOT - WALL_TOP - 6);
  blob(ctx, cx, WALL_BOT + 6, 13, `rgba(255,120,100,${0.5 + 0.45 * pulse})`, 'rgba(255,60,48,0)');
  ctx.fillStyle = `rgba(255,190,176,${0.5 + 0.5 * pulse})`;
  ctx.beginPath(); ctx.arc(cx, WALL_BOT + 6, 2.4, 0, TAU); ctx.fill();
  ctx.restore();
}

function getWallCracks(bg, seg, index) {
  const x0 = Number.isFinite(seg.x0) ? seg.x0 : WALL_X0 + index * SEG_W;
  const x1 = Number.isFinite(seg.x1) ? seg.x1 : x0 + SEG_W;
  const key = 'c_' + segKey(x0, x1);
  let cracks = bg.crackCache.get(key);
  if (!cracks) {
    const rng = mulberry32(hashSeed(`wcrack:${index}:${key}`));
    cracks = [];
    const count = 5;
    for (let i = 0; i < count; i++) {
      const fromTop = i % 2 === 0;
      let x = range(rng, x0 + 18, x1 - 18);
      let y = fromTop ? WALL_TOP + 4 : WALL_BOT - 10;
      const pts = [[x, y]];
      const dirY = fromTop ? 1 : -1;
      const steps = 3 + ((rng() * 3) | 0);
      for (let s = 0; s < steps; s++) {
        x += range(rng, -15, 15);
        y += dirY * range(rng, 7, 14);
        pts.push([clamp(x, x0 + 8, x1 - 8), clamp(y, WALL_TOP + 3, WALL_BOT - 3)]);
      }
      cracks.push({ pts, thresh: 0.15 + i * 0.13 });
    }
    bg.crackCache.set(key, cracks);
  }
  return cracks;
}

function drawWallDamage(ctx, bg, seg, index, time, gameClock) {
  const x0 = Number.isFinite(seg.x0) ? seg.x0 : WALL_X0 + index * SEG_W;
  const x1 = Number.isFinite(seg.x1) ? seg.x1 : x0 + SEG_W;
  const maxHp = Number.isFinite(seg.maxHp) && seg.maxHp > 0 ? seg.maxHp : 100;
  const hp = Number.isFinite(seg.hp) ? clamp(seg.hp, 0, maxHp) : maxHp;
  const dmg = 1 - hp / maxHp;

  // progressive cracks
  if (dmg > 0.14) {
    const cracks = getWallCracks(bg, seg, index);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 2, WALL_TOP + 2, x1 - x0 - 4, WALL_BOT - WALL_TOP - 4);
    ctx.clip();
    ctx.lineCap = 'round';
    for (const c of cracks) {
      const a = smoothstep(c.thresh, c.thresh + 0.22, dmg);
      if (a <= 0.01) continue;
      ctx.strokeStyle = `rgba(1,2,4,${0.9 * a})`;
      ctx.lineWidth = 2.4;
      pathPoly(ctx, c.pts);
      ctx.stroke();
      ctx.strokeStyle = `rgba(168,196,214,${0.28 * a})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < c.pts.length; i++) {
        const [px, py] = c.pts[i];
        if (i === 0) ctx.moveTo(px + 1, py + 1); else ctx.lineTo(px + 1, py + 1);
      }
      ctx.stroke();
    }
    // exposed hot inner layer on heavily damaged segments
    const hot = smoothstep(0.6, 0.9, dmg);
    if (hot > 0.01) {
      ctx.globalCompositeOperation = 'lighter';
      const hg = ctx.createLinearGradient(0, WALL_TOP, 0, WALL_BOT);
      hg.addColorStop(0, `rgba(255,120,60,0)`);
      hg.addColorStop(0.5, `rgba(255,120,60,${0.16 * hot})`);
      hg.addColorStop(1, `rgba(255,120,60,0)`);
      ctx.fillStyle = hg;
      ctx.fillRect(x0 + 12, WALL_TOP + 5, x1 - x0 - 24, WALL_BOT - WALL_TOP - 10);
      ctx.strokeStyle = `rgba(255,150,84,${0.4 * hot})`;
      ctx.lineWidth = 1.2;
      for (let i = 0; i < cracks.length; i += 2) {
        pathPoly(ctx, cracks[i].pts);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // hit flash
  if (gameClock != null && Number.isFinite(seg.lastHitAt)) {
    const age = gameClock - seg.lastHitAt;
    if (age >= 0 && age < 0.32) {
      const k = 1 - age / 0.32;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createLinearGradient(0, WALL_TOP, 0, WALL_BOT);
      g.addColorStop(0, `rgba(255,236,214,${0.5 * k})`);
      g.addColorStop(0.5, `rgba(255,190,140,${0.16 * k})`);
      g.addColorStop(1, `rgba(255,120,80,${0.32 * k})`);
      ctx.fillStyle = g;
      ctx.fillRect(x0 + 4, WALL_TOP, x1 - x0 - 8, WALL_BOT - WALL_TOP);
      ctx.restore();
    }
  }

  // repair pulse (cool-white sweep along top edge)
  let rep = 0;
  if (Number.isFinite(seg.repairFlash)) {
    if (seg.repairFlash > 1 && gameClock != null) {
      const age = gameClock - seg.repairFlash;
      if (age >= 0 && age < 0.7) rep = 1 - age / 0.7;
    } else {
      rep = clamp(seg.repairFlash, 0, 1);
    }
  }
  if (rep > 0.01) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(180,222,240,${0.22 * rep})`;
    ctx.fillRect(x0 + 3, WALL_TOP, x1 - x0 - 6, WALL_BOT - WALL_TOP);
    ctx.fillStyle = `rgba(214,240,250,${0.55 * rep})`;
    ctx.fillRect(x0 + 3, WALL_TOP - 1, x1 - x0 - 6, 2.4);
    // scanning bright head
    const head = x0 + 8 + ((time * 0.9) % 1) * (x1 - x0 - 30);
    blob(ctx, head, WALL_TOP + 18, 34, `rgba(190,230,248,${0.34 * rep})`, 'rgba(190,230,248,0)', 0.6, 1.6);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getDefaultWallSegments() {
  const out = [];
  for (let i = 0; i < SEG_COUNT; i++) {
    const x0 = WALL_X0 + i * SEG_W;
    out.push({
      index: i, x0, x1: x0 + SEG_W, y: WALL_Y, hp: 100, maxHp: 100,
      breached: false, lastHitAt: -1e9, repairFlash: 0,
    });
  }
  return out;
}

/** Normalize game.wall into 5 segment descriptors without mutating game state. */
export function getWallSegments(game) {
  const src = game && Array.isArray(game.wall) && game.wall.length ? game.wall : null;
  if (!src) return getDefaultWallSegments();
  const n = Math.max(src.length, 1);
  const fallbackW = (WALL_X1 - WALL_X0) / n;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = src[i] || {};
    const x0 = Number.isFinite(s.x0) ? s.x0 : WALL_X0 + i * fallbackW;
    const x1 = Number.isFinite(s.x1) ? s.x1 : x0 + fallbackW;
    out[i] = {
      index: Number.isFinite(s.index) ? s.index : i,
      x0, x1,
      y: Number.isFinite(s.y) ? s.y : WALL_Y,
      hp: s.hp, maxHp: s.maxHp,
      breached: !!s.breached,
      lastHitAt: s.lastHitAt,
      repairFlash: s.repairFlash,
    };
  }
  return out;
}

export function getWallSegmentBounds(index, count = SEG_COUNT) {
  const w = (WALL_X1 - WALL_X0) / count;
  return { x0: WALL_X0 + index * w, x1: WALL_X0 + (index + 1) * w, cx: WALL_X0 + (index + 0.5) * w, y: WALL_Y };
}

/**
 * Build all cached background layers. Deterministic for a given seed.
 * @param {string} seed
 */
export function createWorldBackground(seed = 'wz3-world-v1') {
  const ground = buildGround(seed);
  const wall = buildWall(seed);
  return {
    seed,
    w: W,
    h: H,
    scale: BG_SCALE,
    bandTop: WALL_BAND_TOP,
    bandBottom: WALL_BAND_BOT,
    bandH: WALL_BAND_H,
    ground,
    wall,
    breachCache: new Map(),
    crackCache: new Map(),
  };
}

/**
 * Draw the cached world (ground + wall + dynamic breaches/damage).
 * `ctx` must already be transformed into WORLD coordinates.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} camera
 * @param {object} game
 * @param {number} timeSec  wall-clock animation seconds (pulse phase)
 * @param {object} bg       result of createWorldBackground
 */
export function drawWorldBackground(ctx, camera, game, timeSec, bg) {
  if (!bg) return;
  const time = Number.isFinite(timeSec) ? timeSec : 0;
  ctx.drawImage(bg.ground, 0, 0, W, H);
  // baked wall layer (band)
  ctx.drawImage(bg.wall, 0, WALL_BAND_TOP, W, WALL_BAND_H);
  const segs = getWallSegments(game);
  const gameClock = game && Number.isFinite(game.time) ? game.time : null;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.breached) drawBreach(ctx, bg, seg, i, time);
    else drawWallDamage(ctx, bg, seg, i, time, gameClock);
  }
}

export const BACKGROUND_DIMENSIONS = Object.freeze({ W, H, WALL_Y, WALL_TOP, WALL_BOT, WALL_X0, WALL_X1, SEG_W });
