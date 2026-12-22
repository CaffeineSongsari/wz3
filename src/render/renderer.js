// WZ-3: 잔열 (RESIDUAL HEAT) — Canvas 2D thermal renderer.
//
// Pipeline per frame (docs/ARCHITECTURE.md §10, docs/ART_DIRECTION.md §4):
//   1. cached world background (ground + wall layers) + dynamic breaches/damage
//   2. dark scorch decals
//   3. hot layer (corpses, flare heat pool, infected, survivors) -> sharp composite + bloom
//   4. cosmetic FX (dust/debris + additive tracers/particles/rings)
//   5. diegetic world markers (reticle, brackets, IFF tags, wall bars, interact ring, strike designator, edge chevrons)
//   6. post-processing (scanlines, grain, roll bar, vignette, sweeps, low-HP edge, flash, glitch tears)
//
// Renderer never mutates game state. Owned by Visual Lead.

import { TAU, PI, clamp, lerp, damp, smoothstep } from '../core/math.js';
import * as rig from '../game/rig.js';
import { createWorldBackground, drawWorldBackground, getWallSegments } from './background.js';
import { FX } from './fx.js';

const VIEW_W = 1280;
const VIEW_H = 720;
const WORLD_W = 1920;
const WORLD_H = 1160;
const WALL_Y = 540;
const MAX_HOT_PIXELS = 2.3e6;
const MENU_CAM_X = 960;
const MENU_CAM_Y = 468;
const MENU_ZOOM = 1.13;
// Round 2 zoom/framing (QA-R1-03/04):
// 1440×900 fit 1.125 → zoom 1.26; 1280×720 fit 1.0 → zoom 1.12. Crowds / strike ease out to ≥0.94.
const ZOOM_PLAY_BASE = 1.12;
const ZOOM_PLAY_MIN = 0.94;
const ZOOM_PLAY_MAX = 1.15;
// Bias the camera north so wall + player + north approach band (spawnY≈270–360) stay in frame
// while the player sits at ~65–67% screen height, clear of the bottom HUD.
const NORTH_BIAS = 28;
// Wave-start establishing bias: extra north offset that eases out over ~4.4s so the approach band
// (y≈270–360) and first spawns are inside the frame immediately. Short viewports (16:9 at the
// same zoom) get a little extra so the band still fits vertically.
const ESTABLISH_BIAS = 58;
const ESTABLISH_SHORT_VIEW = 26;
const ESTABLISH_IN = 0.12;
const ESTABLISH_HOLD = 2.8;
const ESTABLISH_OUT = 4.4;
const FONT_MONO = 'ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, "Malgun Gothic", "Apple SD Gothic Neo", monospace';

function num(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function setFont(ctx, px, weight = 600) {
  ctx.font = `${weight} ${px}px ${FONT_MONO}`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function bracketPath(ctx, cx, cy, half, len) {
  ctx.beginPath();
  ctx.moveTo(cx - half, cy - half + len); ctx.lineTo(cx - half, cy - half); ctx.lineTo(cx - half + len, cy - half);
  ctx.moveTo(cx + half - len, cy - half); ctx.lineTo(cx + half, cy - half); ctx.lineTo(cx + half, cy - half + len);
  ctx.moveTo(cx + half, cy + half - len); ctx.lineTo(cx + half, cy + half); ctx.lineTo(cx + half - len, cy + half);
  ctx.moveTo(cx - half + len, cy + half); ctx.lineTo(cx - half, cy + half); ctx.lineTo(cx - half, cy + half - len);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function supportsFilter() {
  try {
    const c = makeCanvas(4, 4);
    const x = c.getContext('2d');
    if (!('filter' in x)) return false;
    x.filter = 'blur(2px)';
    return String(x.filter).indexOf('blur') === 0;
  } catch {
    return false;
  }
}

/**
 * 4 CSS px period CRT raster tile. `rows` = alpha of the dark rows 0..3 (top to bottom).
 * Round 2 (QA-R1-02): the strong raster is composited on the cold/background layers BEFORE
 * the hot silhouette layer + bloom; only a very faint pass (≤ ~5% luminance ripple) goes on top.
 */
function makeScanTile(rows) {
  const c = makeCanvas(4, 4);
  const x = c.getContext('2d');
  x.clearRect(0, 0, 4, 4);
  for (let i = 0; i < rows.length && i < 4; i++) {
    const a = rows[i];
    if (a > 0) {
      x.fillStyle = `rgba(0,0,0,${a})`;
      x.fillRect(0, i, 4, 1);
    }
  }
  return c;
}

// Strong raster on background/cold layers (bodies never receive this pass).
const SCAN_BG_ROWS = [0.24, 0.08, 0.02, 0];
// Barely perceptible cohesion pass on top of everything: row0 0.15 × alpha 0.30 (play) / 0.36 (menu)
// ≈ 4.5% / 5.4% peak luminance ripple across white-hot bodies (target ≤ 5–8%).
const SCAN_TOP_ROWS = [0.15, 0.045, 0.01, 0];
const SCAN_TOP_ALPHA_PLAY = 0.30;
const SCAN_TOP_ALPHA_MENU = 0.32;

function makeGrainOverlayTile(seed) {
  const size = 192;
  const c = makeCanvas(size, size);
  const x = c.getContext('2d');
  const img = x.createImageData(size, size);
  const d = img.data;
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < size * size; i++) {
    const v = (rnd() + rnd() + rnd()) / 3;
    const g = clamp(128 + (v - 0.5) * 330, 0, 255) | 0;
    const o = i * 4;
    d[o] = g; d[o + 1] = g; d[o + 2] = g; d[o + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}

function makeGrainAddTile(seed) {
  const size = 192;
  const c = makeCanvas(size, size);
  const x = c.getContext('2d');
  const img = x.createImageData(size, size);
  const d = img.data;
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < size * size; i++) {
    const v = rnd();
    const g = (v * v * 120) | 0;
    const o = i * 4;
    d[o] = g; d[o + 1] = g; d[o + 2] = Math.min(255, g + 4); d[o + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}

export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} [events] game.events EventBus
   */
  constructor(canvas, events) {
    if (!canvas) throw new Error('[Renderer] canvas is required');
    this.canvas = canvas;
    this.events = events || null;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.fx = new FX();
    this._unsubs = [];
    this._ro = null;

    // Cached background layers (procedural, deterministic).
    this.bg = null;
    try {
      this.bg = createWorldBackground('wz3-world-v1');
    } catch (err) {
      console.error('[Renderer] world background bake failed:', err);
      this.bg = null;
    }

    // Camera (public contract §10). `x,y,zoom` always describe the frame currently on screen.
    const cam = {
      x: MENU_CAM_X, y: MENU_CAM_Y, zoom: 1, zoomScale: 1, fitZoom: 1,
      viewW: VIEW_W, viewH: VIEW_H, cssW: VIEW_W, cssH: VIEW_H, dpr: 1,
      trauma: 0, reduced: false,
      shake(power) {
        const k = this.reduced ? 0.25 : 1;
        this.trauma = Math.min(1, this.trauma + Math.max(0, num(power, 0)) * k);
      },
      screenToWorld(clientX, clientY) {
        const rect = this._canvas.getBoundingClientRect ? this._canvas.getBoundingClientRect() : { left: 0, top: 0 };
        const sx = num(clientX, 0) - rect.left;
        const sy = num(clientY, 0) - rect.top;
        return {
          x: this.x + (sx - this.cssW * 0.5) / this.zoom,
          y: this.y + (sy - this.cssH * 0.5) / this.zoom,
        };
      },
      worldToScreen(x, y) {
        return {
          x: (num(x, 0) - this.x) * this.zoom + this.cssW * 0.5,
          y: (num(y, 0) - this.y) * this.zoom + this.cssH * 0.5,
        };
      },
      worldToClient(x, y) {
        const rect = this._canvas.getBoundingClientRect ? this._canvas.getBoundingClientRect() : { left: 0, top: 0 };
        return {
          x: rect.left + (num(x, 0) - this.x) * this.zoom + this.cssW * 0.5,
          y: rect.top + (num(y, 0) - this.y) * this.zoom + this.cssH * 0.5,
        };
      },
      _canvas: canvas,
    };
    this.camera = cam;
    this.screenToWorld = (cx, cy) => cam.screenToWorld(cx, cy);
    this.worldToScreen = (wx, wy) => cam.worldToScreen(wx, wy);

    // Camera smoothing state
    this._baseX = MENU_CAM_X;
    this._baseY = MENU_CAM_Y;
    this._baseZoomScale = 1;
    this._snapCamera = true;
    this._lastPhase = null;
    this._phaseT = 0;
    this._shakeX = 0;
    this._shakeY = 0;

    // Post/FX transient timers
    this._hurtFlash = 0;
    this._flash = 0;
    this._glitch = 0;
    this._sweep = -1;
    this._coolSweep = -1;
    this._lowHpSmooth = 0;
    this._menuGlitchT = 5;
    this._frame = 0;
    this._rand = 0x1a2b3c4d;
    this._reduced = false;
    this._gameRef = null;
    this._establishT = -1;

    // Buffers (allocated in resize)
    this._hot = null;
    this._glowWide = null;
    this._glowTight = null;
    this._bloomMode = 'filter';
    this._filterOk = supportsFilter();
    if (!this._filterOk) this._bloomMode = 'soft';
    this._bloomMs = 0;
    this._slowBloomCount = 0;
    this._gradVignette = null;
    this._gradRedEdge = null;
    this._scanBgPattern = null;
    this._scanTopPattern = null;
    this._grainOverlayPatterns = null;
    this._grainAddPatterns = null;

    // Stats (for QA / perf introspection)
    this.stats = {
      fps: 0, renderMs: 0, bloomMs: 0, bloomMode: this._bloomMode, hotDpr: 1,
      frames: 0, width: 0, height: 0, dpr: 1, markers: false,
    };
    this._fpsAcc = 0;
    this._fpsFrames = 0;
    this._lastPnow = 0;
    this._renderMsEma = 0;

    // Events: FX + camera/post effects
    if (events && typeof events.on === 'function') {
      const offFx = this.fx.attach(events);
      if (typeof offFx === 'function') this._unsubs.push(offFx);
      this._wireEvents(events);
    }

    // Reduced motion preference
    this._mq = null;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        this._mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        this._onMq = () => { this._reduced = this._isReduced(); this.camera.reduced = this._reduced; };
        if (this._mq.addEventListener) this._mq.addEventListener('change', this._onMq);
        else if (this._mq.addListener) this._mq.addListener(this._onMq);
      } catch { this._mq = null; }
    }

    // Resize handling
    this._onResize = () => this.resize();
    if (typeof window !== 'undefined') window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      try {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(canvas);
      } catch { this._ro = null; }
    }

    // Post resources
    this._buildPostTiles();
    this.resize();
  }

  // =========================================================================
  // Setup helpers
  // =========================================================================

  _wireEvents(events) {
    const add = (type, fn) => {
      const off = events.on(type, fn);
      if (typeof off === 'function') this._unsubs.push(off);
    };
    const cam = this.camera;

    add('run_start', () => {
      this.fx.reset();
      this._resetTransients();
      this._lowHpSmooth = 0;
      this._snapCamera = true;
      cam.trauma = 0;
      this._lastPhase = 'playing';
      this._phaseT = 0;
      this._establishT = -1;
    });
    add('shot', (p) => {
      if (!p) return;
      const w = p.weapon || 'carbine';
      const base = w === 'shotgun' ? 0.13 : w === 'rifle' ? 0.035 : 0.03;
      cam.shake(p.from === 'player' ? base : base * 0.45);
    });
    add('hit', (p) => { if (p && p.heavy) cam.shake(0.045); });
    add('player_hurt', () => {
      cam.shake(0.24);
      this._hurtFlash = 1;
      this._glitch = Math.max(this._glitch, 0.42);
    });
    add('shove', () => cam.shake(0.07));
    add('wall_hit', (p) => {
      if (p && p.heavy) { cam.shake(0.26); this._glitch = Math.max(this._glitch, 0.16); }
      else cam.shake(0.055);
    });
    add('wall_break', () => {
      cam.shake(0.55);
      this._glitch = Math.max(this._glitch, 0.62);
      this._hurtFlash = Math.max(this._hurtFlash, 0.32);
    });
    add('squad_down', () => { cam.shake(0.2); this._glitch = Math.max(this._glitch, 0.26); });
    add('squad_dead', () => { cam.shake(0.18); this._glitch = Math.max(this._glitch, 0.36); });
    add('squad_revived', () => { this._flash = Math.max(this._flash, 0.12); });
    add('strike_warn', () => { this._glitch = Math.max(this._glitch, 0.14); });
    add('strike_boom', () => {
      cam.shake(0.95);
      this._flash = Math.max(this._flash, 0.68);
      this._glitch = Math.max(this._glitch, 0.9);
    });
    add('wave_start', () => {
      this._sweep = 0;
      this._glitch = Math.max(this._glitch, 0.42);
      this._establishT = 0;
    });
    add('wave_clear', () => {
      this._coolSweep = 0;
      this._glitch = Math.max(this._glitch, 0.1);
    });
    add('dryfire', () => {
      const g = this._gameRef, pl = g && g.player;
      if (!pl || !Number.isFinite(pl.x) || !Number.isFinite(pl.y)) return;
      this.fx.dryfireAt(pl.x, pl.y, num(pl.angle, -PI / 2));
    });
    add('upgrade_chosen', () => {
      this._flash = Math.max(this._flash, 0.1);
      const g = this._gameRef, pl = g && g.player;
      if (pl && Number.isFinite(pl.x) && Number.isFinite(pl.y)) this.fx.pulseAt(pl.x, pl.y, 3);
    });
    add('pause', () => { this._glitch = Math.max(this._glitch, 0.16); });
    add('resume', () => { this._glitch = Math.max(this._glitch, 0.12); });
    add('victory', () => { this._coolSweep = 0; this._flash = Math.max(this._flash, 0.32); });
    add('defeat', () => { this._glitch = Math.max(this._glitch, 0.8); cam.shake(0.4); });
  }

  _buildPostTiles() {
    try {
      const c = this.ctx;
      this._scanBgPattern = c.createPattern(makeScanTile(SCAN_BG_ROWS), 'repeat');
      this._scanTopPattern = c.createPattern(makeScanTile(SCAN_TOP_ROWS), 'repeat');
      this._grainOverlayTiles = [makeGrainOverlayTile(0x1234abcd), makeGrainOverlayTile(0x9e3779b9)];
      this._grainAddTiles = [makeGrainAddTile(0x51ed270b), makeGrainAddTile(0xa5a5a5a5), makeGrainAddTile(0x0badf00d), makeGrainAddTile(0x13579bdf)];
      this._grainOverlayPatterns = this._grainOverlayTiles.map((t) => c.createPattern(t, 'repeat'));
      this._grainAddPatterns = this._grainAddTiles.map((t) => c.createPattern(t, 'repeat'));
    } catch (err) {
      console.error('[Renderer] post tile setup failed:', err);
      this._scanBgPattern = null;
      this._scanTopPattern = null;
      this._grainOverlayPatterns = null;
      this._grainAddPatterns = null;
    }
  }

  _isReduced() {
    if (this._mq && this._mq.matches) return true;
    try {
      return !!(document.documentElement && document.documentElement.classList.contains('reduced-motion'));
    } catch { return false; }
  }

  _nextRand() {
    this._rand = (Math.imul(this._rand, 1664525) + 1013904223) >>> 0;
    return this._rand / 4294967296;
  }

  _resetTransients() {
    this._hurtFlash = 0;
    this._flash = 0;
    this._glitch = 0;
    this._sweep = -1;
    this._coolSweep = -1;
    this._lowHpSmooth = 0;
  }

  // =========================================================================
  // Resize / buffers
  // =========================================================================

  resize() {
    const canvas = this.canvas;
    if (!canvas) return;
    const win = typeof window !== 'undefined' ? window : null;
    let cssW = 0, cssH = 0;
    try {
      const rect = canvas.getBoundingClientRect();
      cssW = rect.width; cssH = rect.height;
    } catch { /* fall through */ }
    if (!(cssW > 0 && cssH > 0)) {
      cssW = num(win && win.innerWidth, VIEW_W);
      cssH = num(win && win.innerHeight, VIEW_H);
    }
    cssW = Math.max(240, Math.round(cssW));
    cssH = Math.max(180, Math.round(cssH));
    const dpr = clamp(num(win && win.devicePixelRatio, 1), 1, 2);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;

    const cam = this.camera;
    cam.cssW = cssW; cam.cssH = cssH; cam.dpr = dpr;
    cam.fitZoom = Math.min(cssW / VIEW_W, cssH / VIEW_H);
    this._reduced = this._isReduced();
    cam.reduced = this._reduced;

    // Hot layer (CSS res × DPR-hot, area-capped)
    const hotDpr = clamp(Math.min(dpr, 1.5, Math.sqrt(MAX_HOT_PIXELS / (cssW * cssH))), 0.75, 1.5);
    this._hot = this._makeBuffer(Math.ceil(cssW * hotDpr), Math.ceil(cssH * hotDpr), hotDpr);
    // Bloom buffers
    this._glowWide = this._makeBuffer(Math.ceil(cssW / 3.2), Math.ceil(cssH / 3.2), 1);
    this._glowTight = this._makeBuffer(Math.ceil(cssW / 1.7), Math.ceil(cssH / 1.7), 1);

    // Screen-space gradients (CSS px coordinates)
    const ctx = this.ctx;
    try {
      const cx = cssW * 0.5, cy = cssH * 0.5;
      const corner = Math.hypot(cx, cy);
      const vg = ctx.createRadialGradient(cx, cy * 0.96, 0, cx, cy * 0.96, corner);
      vg.addColorStop(0, 'rgba(2,4,8,0)');
      vg.addColorStop(0.56, 'rgba(2,4,8,0)');
      vg.addColorStop(0.8, 'rgba(2,4,8,0.32)');
      vg.addColorStop(1, 'rgba(1,2,4,0.74)');
      this._gradVignette = vg;

      const rg = ctx.createRadialGradient(cx, cy, Math.min(cssW, cssH) * 0.22, cx, cy, corner * 1.02);
      rg.addColorStop(0, 'rgba(196,30,30,0)');
      rg.addColorStop(0.55, 'rgba(196,30,30,0)');
      rg.addColorStop(0.8, 'rgba(206,34,28,0.55)');
      rg.addColorStop(1, 'rgba(255,64,48,0.92)');
      this._gradRedEdge = rg;
    } catch {
      this._gradVignette = null;
      this._gradRedEdge = null;
    }

    this.stats.width = cssW; this.stats.height = cssH; this.stats.dpr = dpr;
    this.stats.hotDpr = hotDpr;
    this.stats.bloomMode = this._bloomMode;

    // Re-apply camera frame so viewW/viewH stay consistent immediately after resize
    this._applyCameraFrame(0, 0);
  }

  _makeBuffer(w, h, scale) {
    const canvas = makeCanvas(w, h);
    const ctx = canvas.getContext('2d');
    return { canvas, ctx, w: canvas.width, h: canvas.height, dpr: scale };
  }

  // =========================================================================
  // Camera
  // =========================================================================

  _applyCameraFrame(shakePxX, shakePxY) {
    const cam = this.camera;
    cam.zoomScale = clamp(this._baseZoomScale, 0.88, 1.2);
    cam.zoom = Math.max(0.05, cam.fitZoom * cam.zoomScale);
    cam.viewW = cam.cssW / cam.zoom;
    cam.viewH = cam.cssH / cam.zoom;

    let bx = this._baseX, by = this._baseY;
    if (cam.viewW >= WORLD_W) bx = WORLD_W * 0.5;
    else bx = clamp(bx, cam.viewW * 0.5, WORLD_W - cam.viewW * 0.5);
    if (cam.viewH >= WORLD_H) by = WORLD_H * 0.5;
    else by = clamp(by, cam.viewH * 0.5, WORLD_H - cam.viewH * 0.5);
    this._baseX = bx;
    this._baseY = by;

    // Shake in world units (camera translation only → aim stays consistent via screenToWorld)
    this._shakeX = shakePxX / cam.zoom;
    this._shakeY = shakePxY / cam.zoom;
    let rx = bx + this._shakeX;
    let ry = by + this._shakeY;
    if (cam.viewW >= WORLD_W) rx = WORLD_W * 0.5;
    else rx = clamp(rx, cam.viewW * 0.5, WORLD_W - cam.viewW * 0.5);
    if (cam.viewH >= WORLD_H) ry = WORLD_H * 0.5;
    else ry = clamp(ry, cam.viewH * 0.5, WORLD_H - cam.viewH * 0.5);
    cam.x = rx;
    cam.y = ry;
  }

  _updateCamera(game, dt, now, phase) {
    const cam = this.camera;
    const reduced = this._reduced;
    const g = game || {};
    let tx, ty, tz = 1, lambda = 5.2;

    if (phase === 'menu' || phase === 'title') {
      const drift = reduced ? 0 : 1;
      tx = MENU_CAM_X + (Math.sin(now * 0.07) * 48 + Math.sin(now * 0.023 + 1.3) * 16) * drift;
      ty = MENU_CAM_Y + Math.sin(now * 0.11 + 0.6) * 5 * drift;
      tz = MENU_ZOOM + Math.sin(now * 0.05) * 0.01 * drift;
      lambda = 2.4;
    } else {
      const p = g.player || {};
      const px = num(p.x, 960), py = num(p.y, 720);
      let wx = px, wy = py;

      // Aim lookahead (weighted, capped at ~150 world px)
      let ax = num(g.aimX, NaN), ay = num(g.aimY, NaN);
      if (!Number.isFinite(ax) || !Number.isFinite(ay)) {
        const pa = num(p.angle, -PI / 2);
        ax = px + Math.cos(pa) * 190;
        ay = py + Math.sin(pa) * 190;
      }
      let dx = ax - px, dy = ay - py;
      const dl = Math.hypot(dx, dy);
      const maxLook = 150;
      if (dl > maxLook) { dx *= maxLook / dl; dy *= maxLook / dl; }
      wx += dx * 0.5;
      wy += dy * 0.5;

      // North bias: keep the wall + approach band framed above the player (QA-R1-04).
      wy -= NORTH_BIAS;
      if (phase === 'playing' && this._establishT >= 0) {
        const et = this._establishT;
        const env = smoothstep(0, ESTABLISH_IN, et) * (1 - smoothstep(ESTABLISH_HOLD, ESTABLISH_OUT, et));
        const shortBoost = clamp((720 - cam.viewH) * 0.45, 0, ESTABLISH_SHORT_VIEW);
        wy -= (ESTABLISH_BIAS + shortBoost) * env;
        if (et < ESTABLISH_HOLD) lambda = 8.5; // reach the establishing framing quickly
      }

      // Threat drift: south-side infected within 420px of player
      const infs = g.infected;
      if (Array.isArray(infs)) {
        let sx = 0, sy = 0, cnt = 0;
        for (let i = 0; i < infs.length; i++) {
          const inf = infs[i];
          if (!inf || inf.dead) continue;
          const iy = num(inf.y, 0);
          if (iy < WALL_Y + 26) continue;
          const ix = num(inf.x, 0);
          const ddx = ix - px, ddy = iy - py;
          if (ddx * ddx + ddy * ddy < 420 * 420) {
            sx += ix; sy += iy; cnt++;
            if (cnt >= 5) break;
          }
        }
        if (cnt > 0) {
          wx += (sx / cnt - px) * 0.17;
          wy += (sy / cnt - py) * 0.12;
        }
      }

      // Frame flare / strike slightly
      const fl = g.flare;
      if (fl && num(fl.timeLeft, 0) > 0) {
        wx += clamp(num(fl.x, px) - px, -170, 170) * 0.12;
        wy += clamp(num(fl.y, py) - py, -110, 110) * 0.1;
      }
      const st = g.strike;
      const strikeOn = !!(st && st.active !== false);
      if (strikeOn) {
        wx += clamp(num(st.x, px) - px, -200, 200) * 0.24;
        wy += clamp(num(st.y, py) - py, -140, 140) * 0.2;
      }

      // Dynamic zoom-out when the screen fills with bodies / strike / result
      let alive = num(g.aliveCount, NaN);
      if (!Number.isFinite(alive) && Array.isArray(infs)) alive = infs.length;
      if (!Number.isFinite(alive)) alive = 0;
      const many = smoothstep(28, 64, alive);
      tz = ZOOM_PLAY_BASE - many * 0.055;
      if (strikeOn) tz -= 0.03;
      if (phase === 'victory' || phase === 'defeat') {
        wx = lerp(wx, 960, 0.3);
        wy = lerp(wy, 548, 0.3);
        tz -= 0.04;
        lambda = 1.4;
      }
      tz = clamp(tz, ZOOM_PLAY_MIN, ZOOM_PLAY_MAX);
      tx = wx;
      ty = wy;
    }

    if (this._snapCamera) {
      this._baseX = tx; this._baseY = ty; this._baseZoomScale = tz;
      this._snapCamera = false;
    } else {
      this._baseX = damp(this._baseX, tx, lambda, dt);
      this._baseY = damp(this._baseY, ty, lambda, dt);
      this._baseZoomScale = damp(this._baseZoomScale, tz, 1.8, dt);
    }

    // Trauma decay + shake offsets (CSS px → converted to world in _applyCameraFrame)
    cam.trauma = Math.max(0, cam.trauma - dt * 1.5);
    const tr = cam.trauma * cam.trauma;
    const ampPx = 21;
    const tt = now * 33;
    const shX = (Math.sin(tt * 1.0 + Math.sin(tt * 0.37) * 2.1) + Math.sin(tt * 2.13 + 1.7) * 0.55 + Math.sin(tt * 0.61 + 0.3) * 0.45) * 0.62 * ampPx * tr;
    const shY = (Math.sin(tt * 1.21 + 2.1) + Math.sin(tt * 2.71 + 0.4) * 0.55 + Math.sin(tt * 0.53 + 1.1) * 0.45) * 0.62 * ampPx * tr;
    this._applyCameraFrame(shX, shY);
  }

  // =========================================================================
  // Main render
  // =========================================================================

  /**
   * Draw a frame for any phase. Tolerates partial/missing game fields.
   * @param {object} game
   * @param {number} dt seconds
   * @param {number} nowSec seconds (monotonic clock)
   */
  render(game, dt, nowSec) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const canvas = this.canvas, ctx = this.ctx, cam = this.camera;
    if (!canvas || !ctx) return;
    if (!this._hot || canvas.width < 2 || canvas.height < 2) this.resize();

    const g = game && typeof game === 'object' ? game : {};
    this._gameRef = g;
    const now = Number.isFinite(nowSec) ? nowSec : t0 / 1000;
    const step = clamp(num(dt, 0.016), 0, 0.05);
    const phase = typeof g.phase === 'string' ? g.phase : 'playing';

    // FPS (real wall-clock, independent of clamped sim dt)
    if (this._lastPnow > 0) {
      const realDt = (t0 - this._lastPnow) / 1000;
      if (realDt > 0 && realDt < 0.5) {
        this._fpsAcc += realDt;
        this._fpsFrames++;
        if (this._fpsAcc >= 0.5) {
          this.stats.fps = this._fpsFrames / this._fpsAcc;
          this._fpsAcc = 0; this._fpsFrames = 0;
        }
      }
    }
    this._lastPnow = t0;
    this.stats.frames++;
    this.stats.bloomMode = this._bloomMode;

    // Reduced motion
    const reduced = this._isReduced() || (this._mq && this._mq.matches);
    this._reduced = !!reduced;
    cam.reduced = this._reduced;

    // Phase transitions
    if (phase !== this._lastPhase) {
      this._onPhaseChange(this._lastPhase, phase, g);
      this._lastPhase = phase;
      this._phaseT = 0;
    }
    this._phaseT += step;

    // Camera + timers + FX
    this._updateCamera(g, step, now, phase);
    this._decayPost(step, phase);
    const fxDt = phase === 'paused' ? 0 : step;
    if (fxDt > 0) this.fx.update(fxDt, g, now, cam);

    // ---- Transform constants ----
    const dpr = cam.dpr, zoom = cam.zoom;
    const ox = cam.cssW * 0.5 - cam.x * zoom;
    const oy = cam.cssH * 0.5 - cam.y * zoom;
    const ws = dpr * zoom;
    const wtx = dpr * ox, wty = dpr * oy;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // ---- Pass A: background + dynamic wall ----
    ctx.setTransform(ws, 0, 0, ws, wtx, wty);
    ctx.imageSmoothingEnabled = true;
    if (this.bg) {
      drawWorldBackground(ctx, cam, g, now, this.bg);
    } else {
      ctx.fillStyle = '#0b0f14';
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    // ---- Pass A.5: dark decals (scorch) under entities ----
    this.fx.drawDecals(ctx);

    // ---- Pass A.6: CRT raster on the cold background layers ONLY (QA-R1-02) ----
    // Silhouettes are composited afterwards, so bodies stay solid white-hot; only the
    // background/wall/decals carry the strong scanline texture.
    if (this._scanBgPattern) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = this._scanBgPattern;
      ctx.fillRect(0, 0, cam.cssW, cam.cssH);
    }

    // ---- Pass B: hot layer (entities only) ----
    const hot = this._hot;
    const hctx = hot.ctx;
    hctx.setTransform(1, 0, 0, 1, 0, 0);
    hctx.globalCompositeOperation = 'source-over';
    hctx.globalAlpha = 1;
    hctx.clearRect(0, 0, hot.w, hot.h);
    const hs = hot.dpr * zoom;
    hctx.setTransform(hs, 0, 0, hs, hot.dpr * ox, hot.dpr * oy);
    this._drawHotEntities(hctx, g, now, cam);

    // Sharp composite + bloom (screen CSS px space)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(hot.canvas, 0, 0, hot.w, hot.h, 0, 0, cam.cssW, cam.cssH);
    this._drawBloom(ctx, cam);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // ---- Pass C: world FX (additive) + dust/debris ----
    ctx.setTransform(ws, 0, 0, ws, wtx, wty);
    this.fx.drawDebris(ctx);
    this.fx.drawAdditive(ctx, g, now);

    // ---- Pass D: diegetic markers (crisp CSS px hairlines) ----
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const markersOn = (phase === 'playing' || phase === 'paused') && !!g.player;
    this.stats.markers = markersOn;
    if (markersOn) this._drawMarkers(ctx, g, now, cam, phase);

    // ---- Pass E: post-processing ----
    this._drawPost(ctx, g, step, now, phase, cam);

    // Reset state
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // Stats
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this._renderMsEma = this._renderMsEma > 0 ? this._renderMsEma * 0.9 + elapsed * 0.1 : elapsed;
    this.stats.renderMs = this._renderMsEma;
    this.stats.bloomMs = this._bloomMs;
  }

  _onPhaseChange(prev, next, g) {
    if (next === 'menu') {
      this.fx.clear();
      this._resetTransients();
      this._glitch = 0.28;
      this._lowHpSmooth = 0;
      this._snapCamera = true;
      this.camera.trauma = 0;
      this._establishT = -1;
    } else if (next === 'playing' && (prev === 'menu' || prev == null)) {
      this.fx.reset();
      this._resetTransients();
      this._snapCamera = true;
      this.camera.trauma = 0;
    }
  }

  _decayPost(step, phase) {
    if (phase === 'playing' && this._establishT >= 0) {
      this._establishT += step;
      if (this._establishT > ESTABLISH_OUT + 0.05) this._establishT = -1;
    }
    this._hurtFlash = Math.max(0, this._hurtFlash - step * 2.6);
    this._flash = Math.max(0, this._flash - step * 4.2);
    this._glitch = Math.max(0, this._glitch - step * 2.4);
    if (this._sweep >= 0) {
      this._sweep += step / 0.62;
      if (this._sweep >= 1) this._sweep = -1;
    }
    if (this._coolSweep >= 0) {
      this._coolSweep += step / 1.4;
      if (this._coolSweep >= 1) this._coolSweep = -1;
    }
    if (phase === 'menu') {
      this._menuGlitchT -= step;
      if (this._menuGlitchT <= 0) {
        this._menuGlitchT = 7 + this._nextRand() * 6;
        this._glitch = Math.max(this._glitch, this._reduced ? 0.08 : 0.24);
      }
    } else {
      this._menuGlitchT = 5 + this._nextRand() * 3;
    }
  }

  // =========================================================================
  // Hot layer
  // =========================================================================

  _drawHotEntities(hctx, g, now, cam) {
    const viewL = cam.x - cam.viewW * 0.5, viewR = cam.x + cam.viewW * 0.5;
    const viewT = cam.y - cam.viewH * 0.5, viewB = cam.y + cam.viewH * 0.5;
    const vis = (x, y, m) => x >= viewL - m && x <= viewR + m && y >= viewT - m && y <= viewB + m;

    const drawCorpseFn = typeof rig.drawCorpse === 'function' ? rig.drawCorpse : null;
    const drawInfFn = typeof rig.drawInfected === 'function' ? rig.drawInfected : null;
    const drawSurvFn = typeof rig.drawSurvivor === 'function' ? rig.drawSurvivor : null;

    // 1) corpses (cool thermal residue) — drawn first, then dimmed in the hot buffer so
    // living bodies stay clearly hotter than fresh kills.
    const corpses = g.corpses;
    let drewCorpse = false;
    if (Array.isArray(corpses) && corpses.length) {
      for (let i = 0; i < corpses.length; i++) {
        const c = corpses[i];
        if (!c) continue;
        const x = num(c.x, NaN), y = num(c.y, NaN);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!vis(x, y, 70)) continue;
        if (drawCorpseFn) drawCorpseFn(hctx, c, now);
        else this._fallbackCorpse(hctx, c);
        drewCorpse = true;
      }
    }
    if (drewCorpse) {
      hctx.save();
      hctx.globalCompositeOperation = 'destination-out';
      hctx.fillStyle = 'rgba(0,0,0,0.34)';
      hctx.fillRect(viewL - 90, viewT - 90, (viewR - viewL) + 180, (viewB - viewT) + 180);
      hctx.restore();
    }

    // 2) flare heat pool
    const fl = g.flare;
    if (fl && Number.isFinite(fl.x) && Number.isFinite(fl.y) && !(num(fl.timeLeft, 1) <= 0)) {
      const R = Math.max(40, num(fl.radius, 240));
      const frac = clamp(num(fl.timeLeft, 1) / Math.max(0.001, num(fl.maxTime, 6)), 0, 1);
      const fadeK = smoothstep(0, 0.16, frac) * (0.45 + 0.55 * frac) + 0.3;
      const flick = 0.88 + 0.12 * Math.sin(now * 17.3) + 0.05 * Math.sin(now * 41.7);
      if (vis(fl.x, fl.y, R + 30)) {
        const grad = hctx.createRadialGradient(fl.x, fl.y, 0, fl.x, fl.y, R);
        grad.addColorStop(0, `rgba(255,196,120,${0.34 * fadeK * flick})`);
        grad.addColorStop(0.2, `rgba(255,164,84,${0.17 * fadeK})`);
        grad.addColorStop(0.55, `rgba(255,140,60,${0.06 * fadeK})`);
        grad.addColorStop(1, 'rgba(255,120,40,0)');
        hctx.fillStyle = grad;
        hctx.beginPath(); hctx.arc(fl.x, fl.y, R, 0, TAU); hctx.fill();

        const coreR = (34 + 5 * Math.sin(now * 13.1)) * 2.1;
        const cg = hctx.createRadialGradient(fl.x, fl.y, 0, fl.x, fl.y, coreR);
        cg.addColorStop(0, `rgba(255,250,235,${0.95 * flick})`);
        cg.addColorStop(0.28, `rgba(255,214,150,${0.78 * flick})`);
        cg.addColorStop(0.62, 'rgba(255,160,80,0.28)');
        cg.addColorStop(1, 'rgba(255,120,50,0)');
        hctx.fillStyle = cg;
        hctx.beginPath(); hctx.arc(fl.x, fl.y, coreR, 0, TAU); hctx.fill();
      }
    }

    // 3) infected
    const infs = g.infected;
    if (Array.isArray(infs) && infs.length) {
      hctx.lineCap = 'round';
      hctx.lineJoin = 'round';
      for (let i = 0; i < infs.length; i++) {
        const inf = infs[i];
        if (!inf || inf.dead) continue;
        const x = num(inf.x, NaN), y = num(inf.y, NaN);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const sc = num(inf.scale, 1);
        if (!vis(x, y, 72 * sc + 26)) continue;
        if (drawInfFn) {
          // Slightly hotter draw for brutes/elites: rig already uses hotter palette; boost alpha for additive merge.
          drawInfFn(hctx, inf, now);
        } else {
          this._fallbackInfected(hctx, inf);
        }
      }
    }

    // 4) squad, then player (player on top)
    const squad = g.squad;
    if (Array.isArray(squad)) {
      for (let i = 0; i < squad.length; i++) {
        const sq = squad[i];
        if (!sq) continue;
        const st = sq.state || 'active';
        const x = num(sq.x, NaN), y = num(sq.y, NaN);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!vis(x, y, 64)) continue;
        this._drawSurvivor(hctx, sq, now, false, st, drawSurvFn);
      }
    }
    const p = g.player;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && vis(p.x, p.y, 84)) {
      const st = p.alive === false ? 'downed' : (p.state === 'downed' ? 'downed' : 'active');
      this._drawSurvivor(hctx, p, now, true, st, drawSurvFn);
    }
  }

  _drawSurvivor(hctx, s, now, isPlayer, state, drawSurvFn) {
    let wid = 'carbine';
    let wobj = null;
    if (isPlayer) {
      const ws = Array.isArray(s.weapons) ? s.weapons : null;
      if (ws && ws.length) {
        const idx = clamp(num(s.weaponIndex, 0) | 0, 0, ws.length - 1);
        wobj = ws[idx] || ws[0];
        wid = (wobj && wobj.id) || s.weaponId || 'carbine';
      } else if (s.weapon && typeof s.weapon === 'object') {
        wobj = s.weapon;
        wid = wobj.id || s.weaponId || 'carbine';
      } else {
        wid = s.weaponId || (typeof s.weapon === 'string' ? s.weapon : 'carbine');
      }
    } else {
      wobj = s.weapon && typeof s.weapon === 'object' ? s.weapon : null;
      wid = s.weaponId || (wobj && wobj.id) || (typeof s.weapon === 'string' ? s.weapon : 'carbine');
    }
    const opts = {
      now,
      isPlayer,
      weaponId: wid,
      weapon: wobj ? (wobj.id || wobj) : wid,
      state,
      vx: num(s.vx, 0),
      vy: num(s.vy, 0),
      role: s.role || '',
      flash: num(s.muzzleFlash, 0) > 0,
    };
    if (drawSurvFn) drawSurvFn(hctx, s, opts);
    else this._fallbackSurvivor(hctx, s, opts);
  }

  // Minimal fallbacks in case rig.js functions are unavailable (partial module / early boot).
  _fallbackInfected(ctx, inf) {
    const x = num(inf.x, 0), y = num(inf.y, 0), a = num(inf.angle, 0), sc = num(inf.scale, 1);
    const r = num(inf.radius, 14) * sc;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = inf.isBrute ? '#fffdf4' : '#f2f0e6';
    ctx.strokeStyle = '#c9c7bd';
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.5;
    ctx.beginPath(); ctx.moveTo(-r * 1.2, -r * 0.5); ctx.lineTo(r * 0.5, -r * 0.55); ctx.moveTo(-r * 1.2, r * 0.5); ctx.lineTo(r * 0.5, r * 0.55); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, 0, r * 1.15, r * 0.82, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(r * 1.25, 0, r * 0.5, 0, TAU); ctx.fill();
    ctx.restore();
  }

  _fallbackSurvivor(ctx, s, opts) {
    const x = num(s.x, 0), y = num(s.y, 0), a = num(s.angle, 0);
    const r = num(s.radius, opts && opts.isPlayer ? 15 : 14);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = '#f7f4ea';
    ctx.beginPath(); ctx.arc(0, 0, r * 0.95, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#fffdf4';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(r * 0.6, r * 0.25); ctx.lineTo(r * 2.2, r * 0.25); ctx.stroke();
    ctx.restore();
  }

  _fallbackCorpse(ctx, c) {
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#5d6363';
    ctx.beginPath(); ctx.ellipse(num(c.x, 0), num(c.y, 0), 14, 9, num(c.angle, 0), 0, TAU); ctx.fill();
    ctx.restore();
  }

  // =========================================================================
  // Bloom
  // =========================================================================

  _drawBloom(ctx, cam) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const hot = this._hot, gw = this._glowWide, gt = this._glowTight;
    if (!hot || !gw || !gt) return;
    const useFilter = this._bloomMode === 'filter' && this._filterOk;
    const W = cam.cssW, H = cam.cssH;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;

    // Wide halo
    const gctx = gw.ctx;
    gctx.setTransform(1, 0, 0, 1, 0, 0);
    gctx.globalCompositeOperation = 'source-over';
    gctx.globalAlpha = 1;
    gctx.clearRect(0, 0, gw.w, gw.h);
    if (useFilter) {
      gctx.filter = 'blur(3.8px)';
      gctx.drawImage(hot.canvas, 0, 0, hot.w, hot.h, 0, 0, gw.w, gw.h);
      gctx.filter = 'none';
    } else {
      gctx.drawImage(hot.canvas, 0, 0, hot.w, hot.h, 0, 0, gw.w, gw.h);
    }
    ctx.globalAlpha = useFilter ? 0.94 : 0.68;
    ctx.drawImage(gw.canvas, 0, 0, gw.w, gw.h, 0, 0, W, H);
    if (!useFilter) {
      // Soft fallback (no canvas filter): several slightly offset upscales fake a wider halo.
      ctx.globalAlpha = 0.26;
      const dx = W * 0.0055, dy = H * 0.0045;
      ctx.drawImage(gw.canvas, 0, 0, gw.w, gw.h, -dx, 0, W + dx * 2, H);
      ctx.drawImage(gw.canvas, 0, 0, gw.w, gw.h, dx, 0, W + dx * 2, H);
      ctx.drawImage(gw.canvas, 0, 0, gw.w, gw.h, 0, -dy, W, H + dy * 2);
      ctx.drawImage(gw.canvas, 0, 0, gw.w, gw.h, 0, dy, W, H + dy * 2);
    }

    // Tight hot halo
    const tctx = gt.ctx;
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.globalCompositeOperation = 'source-over';
    tctx.globalAlpha = 1;
    tctx.clearRect(0, 0, gt.w, gt.h);
    if (useFilter) {
      tctx.filter = 'blur(2px)';
      tctx.drawImage(hot.canvas, 0, 0, hot.w, hot.h, 0, 0, gt.w, gt.h);
      tctx.filter = 'none';
    } else {
      tctx.drawImage(hot.canvas, 0, 0, hot.w, hot.h, 0, 0, gt.w, gt.h);
    }
    ctx.globalAlpha = useFilter ? 0.42 : 0.28;
    ctx.drawImage(gt.canvas, 0, 0, gt.w, gt.h, 0, 0, W, H);
    ctx.restore();

    // Adaptive quality: drop canvas filter if it gets expensive.
    if (t0) {
      const ms = performance.now() - t0;
      this._bloomMs = this._bloomMs > 0 ? this._bloomMs * 0.9 + ms * 0.1 : ms;
      if (useFilter) {
        if (ms > 8) this._slowBloomCount++; else this._slowBloomCount = Math.max(0, this._slowBloomCount - 2);
        if (this._slowBloomCount > 40) {
          this._bloomMode = 'soft';
          this._slowBloomCount = 0;
          this.stats.bloomMode = 'soft';
        }
      }
    }
  }

  // =========================================================================
  // World-anchored markers
  // =========================================================================

  _text(ctx, text, x, y, fill, align = 'center') {
    ctx.textAlign = align;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(3,5,8,0.80)';
    ctx.lineWidth = 2.8;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }

  _drawMarkers(ctx, g, now, cam, phase) {
    const W = cam.cssW, H = cam.cssH, zoom = cam.zoom;
    const ox = W * 0.5 - cam.x * zoom;
    const oy = H * 0.5 - cam.y * zoom;
    const toX = (wx) => wx * zoom + ox;
    const toY = (wy) => wy * zoom + oy;
    const p = g.player || null;
    const infs = Array.isArray(g.infected) ? g.infected : null;
    const gameClock = num(g.time, now);
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'miter';

    // ---- Aim point + hovered target ----
    let aimX = num(g.aimX, NaN), aimY = num(g.aimY, NaN);
    if (!Number.isFinite(aimX) || !Number.isFinite(aimY)) {
      const px0 = num(p && p.x, 960), py0 = num(p && p.y, 720), pa = num(p && p.angle, -PI / 2);
      aimX = px0 + Math.cos(pa) * 190;
      aimY = py0 + Math.sin(pa) * 190;
    }
    let aimed = null;
    if (infs) {
      let bestD = Infinity;
      for (let i = 0; i < infs.length; i++) {
        const inf = infs[i];
        if (!inf || inf.dead) continue;
        const sc = num(inf.scale, 1);
        const rad = num(inf.radius, 14) * sc * 1.25 + 7;
        const dx = aimX - num(inf.x, 0), dy = aimY - num(inf.y, 0);
        const d2 = dx * dx + dy * dy;
        if (d2 <= rad * rad && d2 < bestD) { bestD = d2; aimed = inf; }
      }
    }

    // ---- 1) Flare radius ring ----
    const fl = g.flare;
    if (fl && Number.isFinite(fl.x) && Number.isFinite(fl.y) && num(fl.timeLeft, 0) > 0) {
      const fx = toX(fl.x), fy = toY(fl.y);
      const fr = Math.max(10, num(fl.radius, 240) * zoom);
      if (fx > -fr - 40 && fx < W + fr + 40 && fy > -fr - 40 && fy < H + fr + 40) {
        const frac = clamp(num(fl.timeLeft, 1) / Math.max(0.001, num(fl.maxTime, 6)), 0, 1);
        ctx.save();
        ctx.strokeStyle = `rgba(255,176,84,${0.24 + 0.12 * Math.sin(now * 2.6)})`;
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 9]);
        ctx.lineDashOffset = -now * 16;
        ctx.beginPath(); ctx.arc(fx, fy, fr, 0, TAU); ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(255,190,110,0.55)';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(fx, fy, fr - 5, -PI / 2, -PI / 2 + TAU * frac); ctx.stroke();
        ctx.restore();
      }
    }

    // ---- 2) Orbital strike designator ----
    const st = g.strike;
    if (st && st.active !== false && Number.isFinite(st.x) && Number.isFinite(st.y)) {
      const cx = toX(st.x), cy = toY(st.y);
      const R = Math.max(24, num(st.radius, 155) * zoom);
      const delay = Math.max(0.05, num(st.delay, 1.25));
      const timer = clamp(num(st.timer, delay), 0, delay);
      const prog = clamp(1 - timer / delay, 0, 1);
      const pulse = 0.65 + 0.35 * Math.sin(now * 16);
      if (cx > -R - 60 && cx < W + R + 60 && cy > -R - 60 && cy < H + R + 60) {
        ctx.save();
        // soft danger wash
        ctx.globalCompositeOperation = 'lighter';
        const gr = ctx.createRadialGradient(cx, cy, R * 0.12, cx, cy, R);
        gr.addColorStop(0, `rgba(255,110,60,${0.03 + 0.08 * prog})`);
        gr.addColorStop(0.8, `rgba(255,80,50,${0.05 + 0.07 * prog})`);
        gr.addColorStop(1, 'rgba(255,60,40,0)');
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';

        // outer ring + rotating dashed tracker
        ctx.strokeStyle = `rgba(255,86,66,${0.62 + 0.25 * pulse})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
        ctx.save();
        ctx.strokeStyle = 'rgba(255,120,90,0.52)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 9]);
        ctx.lineDashOffset = -now * 46;
        ctx.beginPath(); ctx.arc(cx, cy, R + 7, 0, TAU); ctx.stroke();
        ctx.restore();

        // radar scan sector (additive)
        const scanA = now * 3.2;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const seg = 0.55;
        for (let k = 0; k < 3; k++) {
          const a0 = scanA - k * seg * 0.36;
          ctx.fillStyle = `rgba(255,150,90,${0.11 - k * 0.028})`;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, Math.max(2, R - 2), a0 - seg, a0);
          ctx.closePath();
          ctx.fill();
        }
        ctx.strokeStyle = 'rgba(255,196,150,0.75)';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(scanA) * R, cy + Math.sin(scanA) * R); ctx.stroke();
        ctx.restore();

        // shrinking timer ring
        const tr = Math.max(3, R * (1 - prog * 0.86));
        ctx.strokeStyle = prog > 0.75 ? `rgba(255,240,220,${0.55 + 0.45 * pulse})` : 'rgba(255,176,84,0.88)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, tr, 0, TAU); ctx.stroke();

        // diagonal corner ticks
        ctx.strokeStyle = 'rgba(255,120,90,0.9)';
        ctx.lineWidth = 1.6;
        for (let i = 0; i < 4; i++) {
          const a = i * PI / 2 + PI / 4;
          const c = Math.cos(a), s2 = Math.sin(a);
          ctx.beginPath();
          ctx.moveTo(cx + c * (R + 2), cy + s2 * (R + 2));
          ctx.lineTo(cx + c * (R + 13), cy + s2 * (R + 13));
          ctx.stroke();
        }
        // center cross
        ctx.strokeStyle = 'rgba(255,214,170,0.85)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx - 7, cy); ctx.lineTo(cx + 7, cy);
        ctx.moveTo(cx, cy - 7); ctx.lineTo(cx, cy + 7);
        ctx.stroke();

        // label
        const ly = clamp(cy - R - 20, 14, H - 12);
        setFont(ctx, 10, 700);
        this._text(ctx, `ORBITAL LANCE  T-${timer.toFixed(1)}`, clamp(cx, 84, W - 84), ly, `rgba(255,158,128,${0.82 + 0.18 * pulse})`);

        // incoming lance streak just before impact
        if (timer < 0.5) {
          const k = clamp(1 - timer / 0.5, 0, 1);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const topY = cy - H * 0.58 * (1 - k * 0.74) - 30;
          const lg = ctx.createLinearGradient(cx, topY, cx, cy);
          lg.addColorStop(0, 'rgba(255,200,140,0)');
          lg.addColorStop(0.7, `rgba(255,222,182,${0.5 * k})`);
          lg.addColorStop(1, `rgba(255,250,235,${0.95 * k})`);
          ctx.strokeStyle = lg;
          ctx.lineWidth = 3 + 6 * k;
          ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(cx, topY); ctx.lineTo(cx, cy); ctx.stroke();
          ctx.strokeStyle = `rgba(255,252,240,${0.88 * k})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.moveTo(cx, topY); ctx.lineTo(cx, cy); ctx.stroke();
          // tip glow
          ctx.fillStyle = `rgba(255,250,235,${0.75 * k})`;
          ctx.beginPath(); ctx.arc(cx, topY, 3 + 5 * k, 0, TAU); ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    }

    // ---- 3) Wall segment integrity bars ----
    const segs = getWallSegments(g);
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const x0 = toX(seg.x0), x1 = toX(seg.x1);
      const wy = toY(num(seg.y, WALL_Y) + 34);
      if (x1 < -30 || x0 > W + 30 || wy < 22 || wy > H - 10) continue;
      const cx = (x0 + x1) * 0.5;
      const bw = clamp((x1 - x0) * 0.44, 46, 130);
      const bx = cx - bw / 2;
      const maxHp = num(seg.maxHp, 100) > 0 ? num(seg.maxHp, 100) : 100;
      const hp = clamp(num(seg.hp, maxHp), 0, maxHp);
      const frac = hp / maxHp;
      const breached = !!seg.breached;
      let hitFlash = 0;
      if (Number.isFinite(seg.lastHitAt)) {
        const age = gameClock - seg.lastHitAt;
        if (age >= 0 && age < 0.3) hitFlash = 1 - age / 0.3;
      }
      let rep = 0;
      if (Number.isFinite(seg.repairFlash)) {
        if (seg.repairFlash > 1) {
          const age = gameClock - seg.repairFlash;
          if (age >= 0 && age < 0.6) rep = 1 - age / 0.6;
        } else rep = clamp(seg.repairFlash, 0, 1);
      }
      const rc = breached || frac < 0.25 ? [255, 72, 58] : frac < 0.6 ? [255, 176, 84] : [242, 240, 232];
      const cstr = (a) => `rgba(${rc[0]},${rc[1]},${rc[2]},${a})`;

      // backing strip for legibility over bright bodies
      ctx.fillStyle = `rgba(4,7,10,${clamp(0.40 + hitFlash * 0.25, 0, 0.8)})`;
      ctx.fillRect(bx - 5, wy - 12, bw + 10, 19);
      ctx.fillStyle = cstr(0.22);
      ctx.fillRect(bx - 5, wy - 12, bw + 10, 1);

      // gauge track + fill
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(bx, wy + 2, bw, 2.5);
      ctx.fillStyle = cstr(0.86 + 0.14 * hitFlash);
      ctx.fillRect(bx, wy + 2, Math.max(0, bw * frac), 2.5);

      if (breached) {
        const pul = 0.5 + 0.5 * Math.sin(now * 7.4);
        ctx.strokeStyle = `rgba(255,72,58,${0.55 + 0.42 * pul})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(bx - 1, wy + 1, bw + 2, 4.6);
        ctx.setLineDash([]);
      } else {
        // 25% reseal threshold tick
        ctx.fillStyle = 'rgba(255,255,255,0.34)';
        ctx.fillRect(bx + bw * 0.25, wy + 0.6, 1, 5.4);
        if (hitFlash > 0.02) {
          ctx.fillStyle = `rgba(255,240,220,${hitFlash * 0.5})`;
          ctx.fillRect(bx - 3, wy - 1, bw + 6, 8);
        }
        if (rep > 0.02) {
          ctx.fillStyle = `rgba(170,224,244,${0.42 * rep})`;
          ctx.fillRect(bx, wy + 2, bw, 2.5);
        }
      }

      // labels
      setFont(ctx, 9, 600);
      this._text(ctx, `S${i + 1}`, bx - 1, wy - 5.5, 'rgba(190,206,216,0.78)', 'left');
      if (breached) {
        const pul = 0.55 + 0.45 * Math.sin(now * 7.4);
        setFont(ctx, 10.5, 800);
        this._text(ctx, `봉쇄 ${Math.round(frac * 100)}%`, bx + bw + 1, wy - 5.5, `rgba(255,96,80,${0.72 + 0.28 * pul})`, 'right');
      } else {
        setFont(ctx, 9, 600);
        this._text(ctx, `${Math.round(frac * 100)}%`, bx + bw + 1, wy - 5.5, cstr(0.85), 'right');
      }
    }

    // ---- 4) IFF tags (squad + player) ----
    const drawIff = (s, isPlayer, idx) => {
      const x = num(s.x, NaN), y = num(s.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const px = toX(x), py = toY(y);
      if (px < -50 || px > W + 50 || py < -30 || py > H + 70) return;
      const rawState = s.state || (s.alive === false ? 'downed' : 'active');
      const downed = rawState === 'downed' || (s.alive === false && isPlayer);
      const rad = num(s.radius, 14);
      const topY = py - (rad * 1.55 + 17) * zoom - 4;
      const cs = (typeof s.callsign === 'string' && s.callsign) || (isPlayer ? 'K-00' : `K-0${idx + 1}`);
      const col = downed ? [255, 96, 80] : isPlayer ? [198, 234, 246] : [169, 214, 226];
      const alpha = downed ? 0.92 : isPlayer ? 0.88 : 0.70;
      const cstr = (a) => `rgba(${col[0]},${col[1]},${col[2]},${a})`;

      ctx.save();
      // chevron (with dark halo)
      const chev = (offY) => {
        ctx.beginPath();
        ctx.moveTo(px - 5, topY + 5 + offY); ctx.lineTo(px, topY + 10 + offY); ctx.lineTo(px + 5, topY + 5 + offY);
        ctx.strokeStyle = 'rgba(2,4,7,0.65)'; ctx.lineWidth = 3.4; ctx.stroke();
        ctx.strokeStyle = cstr(alpha); ctx.lineWidth = 1.4; ctx.stroke();
      };
      if (isPlayer) chev(-4);
      chev(0);

      // callsign
      setFont(ctx, 9, 700);
      let label = cs;
      if (downed) {
        label = `${cs} // DOWN`;
        if (Number.isFinite(s.downedTimer) && s.downedTimer > 0) label = `${cs} // DOWN ${Math.ceil(s.downedTimer)}`;
      }
      this._text(ctx, label, px, topY - 3, cstr(alpha));

      // micro HP bar for squad
      if (!downed && !isPlayer) {
        const hpFrac = clamp(num(s.hp, 0) / Math.max(1, num(s.maxHp, 100)), 0, 1);
        const bw2 = 26;
        ctx.fillStyle = 'rgba(4,8,12,0.62)';
        ctx.fillRect(px - bw2 / 2, topY + 13, bw2, 2);
        ctx.fillStyle = hpFrac < 0.3 ? 'rgba(255,84,70,0.92)' : cstr(0.72);
        ctx.fillRect(px - bw2 / 2, topY + 13, bw2 * hpFrac, 2);
      }
      ctx.restore();
    };
    if (Array.isArray(g.squad)) {
      for (let i = 0; i < g.squad.length; i++) {
        const sq = g.squad[i];
        if (!sq || sq.state === 'dead') continue;
        drawIff(sq, false, i);
      }
    }
    if (p) drawIff(p, true, 0);

    // ---- 5) Enemy markers: brackets, climb/smash chevrons, aimed tick ----
    if (infs) {
      for (let i = 0; i < infs.length; i++) {
        const inf = infs[i];
        if (!inf || inf.dead) continue;
        const ix = num(inf.x, NaN), iy = num(inf.y, NaN);
        if (!Number.isFinite(ix) || !Number.isFinite(iy)) continue;
        const px = toX(ix), py = toY(iy);
        const sc = num(inf.scale, 1);
        const radPx = Math.max(9, num(inf.radius, 14) * sc * zoom);
        const pad = radPx * 2 + 40;
        if (px < -pad || px > W + pad || py < -pad || py > H + pad) continue;

        const isBrute = !!inf.isBrute || inf.type === 'brute';
        const isElite = !!inf.isElite && !isBrute;
        const state = typeof inf.state === 'string' ? inf.state : '';
        const animMode = inf.anim && typeof inf.anim.mode === 'string' ? inf.anim.mode : '';

        // climb / cross / smash chevron
        const climbing = state === 'climb' || state === 'cross' || animMode === 'climb';
        const smashing = state === 'smash' || animMode === 'smash';
        if (climbing || smashing) {
          const a = 0.5 + 0.34 * Math.sin(now * 6.4 + ix * 0.03 + iy * 0.01);
          const cy2 = py - radPx * 1.9 - 9;
          ctx.strokeStyle = `rgba(255,72,58,${a})`;
          ctx.lineWidth = 1.8;
          ctx.lineJoin = 'miter';
          const s2 = 4.5;
          ctx.beginPath(); ctx.moveTo(px - s2, cy2 + s2); ctx.lineTo(px, cy2); ctx.lineTo(px + s2, cy2 + s2); ctx.stroke();
          if (smashing) {
            ctx.beginPath(); ctx.moveTo(px - s2, cy2 + s2 + 4.5); ctx.lineTo(px, cy2 + 4.5); ctx.lineTo(px + s2, cy2 + s2 + 4.5); ctx.stroke();
          }
        }

        // elite / brute brackets
        if (isBrute || isElite) {
          const half = clamp(radPx * 1.32 + 8, 17, 58);
          const len = clamp(half * 0.36, 5, 12);
          const pulse = isBrute ? 0.78 + 0.22 * Math.sin(now * 4.2 + ix * 0.01) : 0.62 + 0.2 * Math.sin(now * 3.1 + ix * 0.02);
          ctx.save();
          bracketPath(ctx, px, py, half, len);
          ctx.strokeStyle = 'rgba(2,4,7,0.55)';
          ctx.lineWidth = isBrute ? 4 : 3.2;
          ctx.stroke();
          bracketPath(ctx, px, py, half, len);
          ctx.strokeStyle = `rgba(255,66,52,${pulse})`;
          ctx.lineWidth = isBrute ? 1.9 : 1.4;
          ctx.stroke();
          setFont(ctx, isBrute ? 10 : 9, 800);
          const lx = Math.min(px + half + 5, W - 52);
          this._text(ctx, isBrute ? 'BRUTE' : 'ELITE', lx, py - half + 2, `rgba(255,88,72,${0.86 + 0.14 * pulse})`, 'left');
          const mx = num(inf.maxHp, NaN), hp = num(inf.hp, NaN);
          if (mx > 0 && Number.isFinite(hp)) {
            const f = clamp(hp / mx, 0, 1);
            const bw3 = clamp(half * 1.4, 24, 58);
            ctx.fillStyle = 'rgba(6,8,11,0.66)';
            ctx.fillRect(lx, py - half + 10, bw3, 2.6);
            ctx.fillStyle = 'rgba(255,76,60,0.92)';
            ctx.fillRect(lx, py - half + 10, bw3 * f, 2.6);
          }
          ctx.restore();
        }

        // aimed target ring ticks
        if (inf === aimed) {
          const tr = clamp(radPx * 1.18 + 5, 14, 54);
          ctx.save();
          ctx.strokeStyle = 'rgba(255,70,56,0.9)';
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.arc(px, py, tr, 0, TAU); ctx.stroke();
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          for (let k = 0; k < 4; k++) {
            const a = k * PI / 2 + PI / 4 + now * 0.6;
            const c = Math.cos(a), s2 = Math.sin(a);
            ctx.moveTo(px + c * (tr - 4), py + s2 * (tr - 4));
            ctx.lineTo(px + c * (tr + 5), py + s2 * (tr + 5));
          }
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // ---- 6) Player reticle at aim point ----
    {
      const rx = toX(aimX), ry = toY(aimY);
      if (rx > -30 && rx < W + 30 && ry > -30 && ry < H + 30) {
        const hover = !!aimed;
        const cr = hover ? 255 : 214, cg = hover ? 70 : 234, cb = hover ? 56 : 242;
        const aR = hover ? 0.95 : 0.8;
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.lineCap = 'butt';
        // halo + ring
        ctx.strokeStyle = 'rgba(2,4,7,0.55)';
        ctx.lineWidth = 3.6;
        ctx.beginPath(); ctx.arc(rx, ry, 12, 0, TAU); ctx.stroke();
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${aR})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(rx, ry, 12, 0, TAU); ctx.stroke();
        // ticks
        ctx.strokeStyle = 'rgba(2,4,7,0.5)';
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(rx, ry - 21); ctx.lineTo(rx, ry - 14);
        ctx.moveTo(rx, ry + 14); ctx.lineTo(rx, ry + 21);
        ctx.moveTo(rx - 21, ry); ctx.lineTo(rx - 14, ry);
        ctx.moveTo(rx + 14, ry); ctx.lineTo(rx + 21, ry);
        ctx.stroke();
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${aR})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(rx, ry - 21); ctx.lineTo(rx, ry - 14);
        ctx.moveTo(rx, ry + 14); ctx.lineTo(rx, ry + 21);
        ctx.moveTo(rx - 21, ry); ctx.lineTo(rx - 14, ry);
        ctx.moveTo(rx + 14, ry); ctx.lineTo(rx + 21, ry);
        ctx.stroke();
        // center dot
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${aR})`;
        ctx.beginPath(); ctx.arc(rx, ry, 1.7, 0, TAU); ctx.fill();

        if (hover) {
          ctx.strokeStyle = 'rgba(255,80,64,0.9)';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 5]);
          ctx.lineDashOffset = -now * 24;
          ctx.beginPath(); ctx.arc(rx, ry, 17.5, 0, TAU); ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          for (let k = 0; k < 4; k++) {
            const a = k * PI / 2 + PI / 4;
            ctx.moveTo(rx + Math.cos(a) * 18.5, ry + Math.sin(a) * 18.5);
            ctx.lineTo(rx + Math.cos(a) * 25, ry + Math.sin(a) * 25);
          }
          ctx.stroke();
          setFont(ctx, 8.5, 700);
          this._text(ctx, 'TGT', Math.min(rx + 22, W - 28), Math.min(ry + 20, H - 10), 'rgba(255,96,80,0.88)', 'left');
        }
        ctx.restore();
      }
    }

    // ---- 7) Interact ring (revive / repair) ----
    const it = p && p.interact;
    if (it && Number.isFinite(it.x) && Number.isFinite(it.y)) {
      const ix = toX(it.x), iy = toY(it.y);
      if (ix > -44 && ix < W + 44 && iy > -44 && iy < H + 44) {
        const prog = clamp(num(it.progress, 0), 0, 1);
        const isRepair = it.type === 'repair';
        const cr = isRepair ? 255 : 190, cg = isRepair ? 176 : 230, cb = isRepair ? 84 : 246;
        const cstr = (a) => `rgba(${cr},${cg},${cb},${a})`;
        const rr = 25;
        ctx.save();
        // ring bg
        ctx.lineWidth = 4.4;
        ctx.strokeStyle = 'rgba(4,7,10,0.6)';
        ctx.beginPath(); ctx.arc(ix, iy, rr, 0, TAU); ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = cstr(0.26);
        ctx.beginPath(); ctx.arc(ix, iy, rr, 0, TAU); ctx.stroke();
        // progress arc
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.strokeStyle = cstr(0.94);
        ctx.beginPath(); ctx.arc(ix, iy, rr, -PI / 2, -PI / 2 + TAU * Math.max(0.001, prog)); ctx.stroke();
        // key cap
        ctx.lineCap = 'butt';
        roundRectPath(ctx, ix - 7.5, iy - 7.5, 15, 15, 3);
        ctx.fillStyle = 'rgba(5,8,11,0.78)';
        ctx.fill();
        ctx.strokeStyle = cstr(0.85);
        ctx.lineWidth = 1.1;
        ctx.stroke();
        setFont(ctx, 9, 800);
        ctx.textAlign = 'center';
        ctx.fillStyle = cstr(0.96);
        ctx.fillText('E', ix, iy + 0.6);
        setFont(ctx, 9, 700);
        this._text(ctx, `${isRepair ? 'REPAIR' : 'REVIVE'} ${Math.round(prog * 100)}%`, clamp(ix, 54, W - 54), iy + rr + 14, cstr(0.92));
        ctx.restore();
      }
    }

    // ---- 8) Edge-of-screen threat chevrons (south-side infected beyond view) ----
    if (infs) {
      const margin = 26;
      const ppx = num(p && p.x, cam.x), ppy = num(p && p.y, cam.y);
      const sel = [];
      let total = 0;
      for (let i = 0; i < infs.length; i++) {
        const inf = infs[i];
        if (!inf || inf.dead) continue;
        const ix = num(inf.x, NaN), iy = num(inf.y, NaN);
        if (!Number.isFinite(ix) || !Number.isFinite(iy)) continue;
        if (!(inf.side === 'south' || iy > WALL_Y + 12)) continue;
        const px = toX(ix), py = toY(iy);
        if (px >= -6 && px <= W + 6 && py >= -6 && py <= H + 6) continue;
        total++;
        const d2 = (ix - ppx) * (ix - ppx) + (iy - ppy) * (iy - ppy);
        if (sel.length < 5) {
          sel.push({ x: px, y: py, d2 });
          sel.sort((a, b) => a.d2 - b.d2);
        } else if (d2 < sel[4].d2) {
          sel[4] = { x: px, y: py, d2 };
          sel.sort((a, b) => a.d2 - b.d2);
        }
      }
      for (let i = 0; i < sel.length; i++) {
        const t = sel[i];
        const bx = clamp(t.x, margin, W - margin), by = clamp(t.y, margin, H - margin);
        const ang = Math.atan2(t.y - H * 0.5, t.x - W * 0.5);
        const pulse = 0.55 + 0.35 * Math.sin(now * 6 + i * 1.3);
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(ang);
        ctx.lineJoin = 'miter';
        ctx.strokeStyle = 'rgba(2,4,7,0.65)';
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(-3, -8); ctx.lineTo(7, 0); ctx.lineTo(-3, 8); ctx.stroke();
        ctx.strokeStyle = `rgba(255,72,58,${Math.min(1, pulse + 0.08)})`;
        ctx.lineWidth = 2.3;
        ctx.beginPath(); ctx.moveTo(-3, -8); ctx.lineTo(7, 0); ctx.lineTo(-3, 8); ctx.stroke();
        ctx.restore();
      }
      if (total > sel.length && sel.length) {
        const t = sel[0];
        const bx = clamp(t.x, margin, W - margin), by = clamp(t.y, margin, H - margin);
        setFont(ctx, 9, 700);
        this._text(ctx, `+${total - sel.length}`, clamp(bx, 20, W - 20), clamp(by + (by < H * 0.5 ? 18 : -18), 14, H - 12), 'rgba(255,104,88,0.88)');
      }
    }

    ctx.restore();
  }

  // =========================================================================
  // Post-processing
  // =========================================================================

  _drawPost(ctx, g, step, now, phase, cam) {
    const W = cam.cssW, H = cam.cssH;
    const reduced = this._reduced;
    const menu = phase === 'menu';
    ctx.save();
    ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // 1) Wave-start interference sweep (vertical band sweeping left → right)
    if (this._sweep >= 0) {
      const p = clamp(this._sweep, 0, 1);
      const e = 1 - Math.pow(1 - p, 2.2);
      const bx = lerp(-0.15, 1.15, e) * W;
      const bw = Math.max(120, W * 0.15);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g2 = ctx.createLinearGradient(bx - bw, 0, bx + bw, 0);
      g2.addColorStop(0, 'rgba(170,220,245,0)');
      g2.addColorStop(0.4, `rgba(170,220,245,${0.06 * (1 - p)})`);
      g2.addColorStop(0.5, `rgba(225,245,255,${0.2 * (1 - p * 0.55)})`);
      g2.addColorStop(0.6, `rgba(170,220,245,${0.06 * (1 - p)})`);
      g2.addColorStop(1, 'rgba(170,220,245,0)');
      ctx.fillStyle = g2;
      ctx.fillRect(bx - bw, 0, bw * 2, H);
      ctx.fillStyle = `rgba(236,248,255,${0.34 * (1 - p)})`;
      ctx.fillRect(bx - 1, 0, 2, H);
      ctx.restore();
    }

    // 2) Wave-clear cool sweep (horizontal band sweeping top → bottom)
    if (this._coolSweep >= 0) {
      const p = clamp(this._coolSweep, 0, 1);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      const by = lerp(-0.12, 1.12, e) * H;
      const fade = Math.sin(clamp(p, 0, 1) * PI);
      const bh = Math.max(90, H * 0.2);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g3 = ctx.createLinearGradient(0, by - bh, 0, by + bh);
      g3.addColorStop(0, 'rgba(130,190,220,0)');
      g3.addColorStop(0.5, `rgba(150,206,232,${0.13 * fade})`);
      g3.addColorStop(1, 'rgba(130,190,220,0)');
      ctx.fillStyle = g3;
      ctx.fillRect(0, by - bh, W, bh * 2);
      ctx.fillStyle = `rgba(130,180,205,${0.05 * fade})`;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = `rgba(205,235,248,${0.22 * fade})`;
      ctx.fillRect(0, by - 1, W, 2);
      ctx.restore();
    }

    // 3) Slow CRT roll bar
    {
      const y = (((now * 0.06 + 0.17) % 1.3) - 0.15) * H;
      const bh = Math.max(60, H * 0.11);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g4 = ctx.createLinearGradient(0, y - bh, 0, y + bh);
      g4.addColorStop(0, 'rgba(190,220,235,0)');
      g4.addColorStop(0.5, 'rgba(190,220,235,0.032)');
      g4.addColorStop(1, 'rgba(190,220,235,0)');
      ctx.fillStyle = g4;
      ctx.fillRect(0, y - bh, W, bh * 2);
      ctx.restore();
    }

    // 4) Faint CRT raster cohesion pass (QA-R1-02): the strong raster already ran on the cold
    // background before the hot layer; here only a ~4–5% ripple touches the bodies.
    if (this._scanTopPattern) {
      ctx.save();
      ctx.globalAlpha = menu ? SCAN_TOP_ALPHA_MENU : SCAN_TOP_ALPHA_PLAY;
      ctx.fillStyle = this._scanTopPattern;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 5) Animated grain (overlay noise + sparse additive speckle)
    {
      const frame = this._frame = (this._frame + 1) | 0;
      const ga = (menu ? 1.14 : 0.92) * (reduced ? 0.7 : 1);
      if (this._grainOverlayPatterns) {
        const op = this._grainOverlayPatterns[frame & 1];
        const ox = (this._nextRand() * 192) | 0, oy = (this._nextRand() * 192) | 0;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = clamp(0.42 * ga, 0, 1);
        ctx.translate(-ox, -oy);
        ctx.fillStyle = op;
        ctx.fillRect(ox, oy, W, H);
        ctx.restore();
      }
      if (this._grainAddPatterns) {
        const ap = this._grainAddPatterns[frame & 3];
        const ox = (this._nextRand() * 192) | 0, oy = (this._nextRand() * 192) | 0;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp(0.072 * ga, 0, 1);
        ctx.translate(-ox, -oy);
        ctx.fillStyle = ap;
        ctx.fillRect(ox, oy, W, H);
        ctx.restore();
      }
    }

    // 6) Vignette
    if (this._gradVignette) {
      ctx.save();
      ctx.globalAlpha = menu ? 1.0 : 0.9;
      ctx.fillStyle = this._gradVignette;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 7) Low-HP red edge pulse + hurt flash + defeat stain
    {
      const pl = g.player;
      const hpFrac = pl ? clamp(num(pl.hp, 100) / Math.max(1, num(pl.maxHp, 100)), 0, 1) : 1;
      const lowTarget = (phase === 'playing' || phase === 'paused') && hpFrac < 0.42 ? clamp(1 - hpFrac / 0.42, 0, 1) : 0;
      this._lowHpSmooth = damp(this._lowHpSmooth, lowTarget, 4.5, step);
      const beat = 0.5 + 0.5 * Math.sin(now * (4.4 + this._lowHpSmooth * 3.2));
      let redA = this._lowHpSmooth * (0.16 + 0.24 * beat) + this._hurtFlash * 0.42;
      if (phase === 'defeat') redA = Math.max(redA, clamp(this._phaseT / 1.0, 0, 1) * 0.36);
      if (redA > 0.004 && this._gradRedEdge) {
        ctx.save();
        ctx.globalAlpha = clamp(redA, 0, 1);
        ctx.fillStyle = this._gradRedEdge;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
    }

    // 8) Victory cool wash / defeat darkening
    if (phase === 'victory') {
      const k = clamp(this._phaseT / 1.6, 0, 1);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(110,165,195,${0.06 * k})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    } else if (phase === 'defeat') {
      const k = clamp(this._phaseT / 1.4, 0, 1);
      ctx.save();
      ctx.fillStyle = `rgba(3,2,4,${0.28 * k})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 9) Impact flash (strike boom, revive, victory)
    if (this._flash > 0.004) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255,248,236,${clamp(this._flash * 0.55, 0, 0.8)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 10) Glitch / horizontal tearing slices (whole frame, including post)
    const gl = this._glitch * (reduced ? 0.3 : 1);
    if (gl > 0.025) {
      const cw = ctx.canvas.width, ch = ctx.canvas.height;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const n = 2 + Math.floor(gl * 4);
      for (let i = 0; i < n; i++) {
        const sy = Math.floor(this._nextRand() * (ch - 4));
        const sh = Math.max(1, Math.floor((2 + this._nextRand() * 9) * cam.dpr * (0.4 + gl)));
        const dx = Math.round((this._nextRand() * 2 - 1) * 34 * gl * cam.dpr);
        if (sy + sh < ch && dx !== 0) {
          ctx.drawImage(ctx.canvas, 0, sy, cw, sh, dx, sy, cw, sh);
        }
      }
      ctx.globalCompositeOperation = 'lighter';
      const lines = 2 + Math.floor(gl * 4);
      for (let i = 0; i < lines; i++) {
        const ly = Math.floor(this._nextRand() * ch);
        const lx = Math.floor(this._nextRand() * cw * 0.8);
        const lw = Math.floor((0.1 + this._nextRand() * 0.45) * cw);
        const lh = Math.max(1, Math.round(cam.dpr * (0.6 + this._nextRand() * 1.2)));
        ctx.fillStyle = this._nextRand() < 0.3 ? `rgba(255,80,64,${0.28 * gl})` : `rgba(220,240,250,${0.2 * gl})`;
        ctx.fillRect(lx, ly, lw, lh);
      }
      ctx.restore();
    }

    ctx.restore();
  }

  // =========================================================================
  // Public helpers
  // =========================================================================

  /** Force a camera snap to the current phase target (useful for QA / hard cuts). */
  snapCamera() {
    this._snapCamera = true;
  }

  /** Tear down listeners (optional). */
  destroy() {
    for (const off of this._unsubs) {
      try { off(); } catch { /* ignore */ }
    }
    this._unsubs.length = 0;
    try { this.fx.detach(); } catch { /* ignore */ }
    if (typeof window !== 'undefined') window.removeEventListener('resize', this._onResize);
    if (this._ro) { try { this._ro.disconnect(); } catch { /* ignore */ } this._ro = null; }
    if (this._mq) {
      try {
        if (this._mq.removeEventListener) this._mq.removeEventListener('change', this._onMq);
        else if (this._mq.removeListener) this._mq.removeListener(this._onMq);
      } catch { /* ignore */ }
      this._mq = null;
    }
  }
}

export default Renderer;

// re-export for convenience / tests
export { VIEW_W as LOGICAL_VIEW_W, VIEW_H as LOGICAL_VIEW_H };
