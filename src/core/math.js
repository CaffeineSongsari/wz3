// WZ-3 shared math helpers. Stable contract — see docs/ARCHITECTURE.md §3.

export const TAU = Math.PI * 2;
export const PI = Math.PI;
export const HALF_PI = Math.PI / 2;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function invLerp(a, b, v) {
  return a === b ? 0 : clamp((v - a) / (b - a), 0, 1);
}

/** Frame-rate independent exponential smoothing. */
export function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist2(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function dist(ax, ay, bx, by) {
  return Math.sqrt(dist2(ax, ay, bx, by));
}

export function len(x, y) {
  return Math.sqrt(x * x + y * y);
}

/** Returns [nx, ny]; zero vector stays zero. */
export function norm(x, y) {
  const l = Math.sqrt(x * x + y * y);
  if (l < 1e-9) return [0, 0];
  return [x / l, y / l];
}

export function angleOf(x, y) {
  return Math.atan2(y, x);
}

/** Shortest signed difference a - b in [-PI, PI]. */
export function angleDiff(a, b) {
  let d = (a - b) % TAU;
  if (d > PI) d -= TAU;
  if (d < -PI) d += TAU;
  return d;
}

/** Interpolate angles along the shortest arc. */
export function angleLerp(a, b, t) {
  return a + angleDiff(b, a) * t;
}

/** Move angle cur toward target by at most maxStep radians. */
export function approachAngle(cur, target, maxStep) {
  const d = angleDiff(target, cur);
  if (Math.abs(d) <= maxStep) return target;
  return cur + Math.sign(d) * maxStep;
}

/**
 * Closest approach between segment (x0,y0)-(x1,y1) and circle (cx,cy,r).
 * Returns { t, x, y, dist } with t clamped to [0,1]. Hit if dist <= r.
 */
export function segCircle(x0, y0, x1, y1, cx, cy, r) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  let t = 0;
  if (l2 > 1e-9) {
    t = clamp(((cx - x0) * dx + (cy - y0) * dy) / l2, 0, 1);
  }
  const x = x0 + dx * t;
  const y = y0 + dy * t;
  return { t, x, y, dist: Math.hypot(cx - x, cy - y), r };
}

/** Two-circle overlap test. */
export function circleHit(ax, ay, ar, bx, by, br) {
  const rr = ar + br;
  return dist2(ax, ay, bx, by) <= rr * rr;
}

/** mm:ss (or m:ss) formatting for clocks. */
export function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}
