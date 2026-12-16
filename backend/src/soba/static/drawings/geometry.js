// Geometry: the maths the drawing tools share. Pure functions, no DOM, tested in
// backend/tests/js/drawings.test.mjs.
//
// Two coordinate worlds appear here:
//   * chart coordinates  { t, p }   simulated time (seconds) and price. Measurements (price change,
//                                   percent, bars, duration) are ALWAYS done here, never in pixels,
//                                   so they don't change when you zoom.
//   * screen coordinates { x, y }   CSS pixels inside the chart's price pane. Only used to draw and
//                                   to decide what the pointer is touching ("hit testing").

// ---- screen space ----------------------------------------------------------------------------

/** Distance in pixels from point (px, py) to the segment a-b. */
export function distToSegment(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let k = len2 ? ((px - a.x) * dx + (py - a.y) * dy) / len2 : 0;
  k = Math.max(0, Math.min(1, k));
  return Math.hypot(px - (a.x + k * dx), py - (a.y + k * dy));
}

/**
 * The part of the line through a and b that should be drawn, as a segment [from, to].
 * extendLeft / extendRight continue it past a / b to the edges of a box ({ width, height }),
 * which is how rays and extended lines are drawn. Returns null if nothing is inside the box.
 */
export function extendSegment(a, b, extendLeft, extendRight, box) {
  if (!extendLeft && !extendRight) return [a, b];
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy) return [a, b];
  // Parametric line a + k * (b - a): find the k range inside the box (Liang-Barsky clipping).
  let lo = extendLeft ? -Infinity : 0, hi = extendRight ? Infinity : 1;
  const clip = (p, q) => {           // p * k <= q
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) lo = Math.max(lo, r); else hi = Math.min(hi, r);
    return true;
  };
  const M = 2;  // a little past the edges so line caps don't show
  if (!clip(-dx, a.x + M) || !clip(dx, box.width + M - a.x) || !clip(-dy, a.y + M) || !clip(dy, box.height + M - a.y)) return null;
  if (lo > hi) return null;
  return [{ x: a.x + lo * dx, y: a.y + lo * dy }, { x: a.x + hi * dx, y: a.y + hi * dy }];
}

/** Does (x, y) lie within `pad` pixels of the rectangle spanned by a and b? */
export function nearRect(x, y, a, b, pad = 0) {
  return x >= Math.min(a.x, b.x) - pad && x <= Math.max(a.x, b.x) + pad && y >= Math.min(a.y, b.y) - pad && y <= Math.max(a.y, b.y) + pad;
}

/** Distance from (x, y) to the border of the rectangle spanned by a and b. */
export function distToRectEdge(x, y, a, b) {
  const c = { x: a.x, y: b.y }, d = { x: b.x, y: a.y };
  return Math.min(distToSegment(x, y, a, c), distToSegment(x, y, c, b), distToSegment(x, y, b, d), distToSegment(x, y, d, a));
}

// ---- chart space -----------------------------------------------------------------------------

/** Price on the straight line through anchors a and b at time t (linear in time). */
export function priceOnLine(a, b, t) {
  if (b.t === a.t) return a.p;
  return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);
}

/**
 * Parallel channel from three anchors: a-b is the first boundary; the second boundary is the same
 * line moved up or down so it passes through c. The shift is a price distance, so the channel
 * keeps its exact shape on every zoom level and timeframe.
 * Returns { offset, a2, b2, mid: [m1, m2] } in chart coordinates.
 */
export function parallelChannel(a, b, c) {
  const offset = c.p - priceOnLine(a, b, c.t);
  return {
    offset,
    a2: { t: a.t, p: a.p + offset },
    b2: { t: b.t, p: b.p + offset },
    mid: [{ t: a.t, p: a.p + offset / 2 }, { t: b.t, p: b.p + offset / 2 }],
  };
}

/**
 * Measure from anchor a to anchor b.
 *   tick      the instrument's tick size (for "ticks")
 *   candles   optional { times, volumes, tfSec } of the chart, for bar count and volume
 * Returns { change, percent, ticks, seconds, bars, volume }.
 *   change   price b - price a
 *   percent  change as a percentage of price a
 *   ticks    change in ticks (rounded)
 *   seconds  simulated time from a to b (negative if b is earlier)
 *   bars     candles from a to b on this chart's timeframe
 *   volume   simulated volume traded in the candles between a and b (inclusive), when known
 */
export function measure(a, b, tick, candles = null) {
  const change = b.p - a.p;
  const out = {
    change,
    percent: a.p ? (change / a.p) * 100 : 0,
    ticks: tick > 0 ? Math.round(change / tick) : 0,
    seconds: b.t - a.t,
    bars: null,
    volume: null,
  };
  if (candles && candles.tfSec) {
    out.bars = Math.round((b.t - a.t) / candles.tfSec);
    if (candles.volumes && candles.times.length) {
      const lo = Math.min(a.t, b.t), hi = Math.max(a.t, b.t);
      let v = 0, any = false;
      for (let i = 0; i < candles.times.length; i++) {
        if (candles.times[i] >= lo && candles.times[i] <= hi) { v += candles.volumes[i]; any = true; }
      }
      out.volume = any ? v : null;
    }
  }
  return out;
}

/** "1d 4h", "3h 20m", "45m", "30s": a short, readable duration. */
export function formatDuration(seconds) {
  const s = Math.abs(Math.round(seconds));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  const sign = seconds < 0 ? "-" : "";
  if (d) return `${sign}${d}d${h ? ` ${h}h` : ""}`;
  if (h) return `${sign}${h}h${m ? ` ${m}m` : ""}`;
  if (m) return `${sign}${m}m`;
  return `${sign}${s}s`;
}

/** A signed number with a fixed number of decimals: +12.50 / -0.30. */
export function signed(x, decimals) {
  return (x > 0 ? "+" : x < 0 ? "-" : "") + Math.abs(x).toFixed(decimals);
}

// ---- snapping ("magnet") --------------------------------------------------------------------

/**
 * Snap a price to the nearest open/high/low/close of a candle.
 *   y, toY      pointer y and a price -> y converter, so the threshold is in screen pixels
 *   mode        "off" | "weak" | "strong"
 *   weakPx      weak magnet only snaps when the pointer is this close to a price
 * Returns { price, snapped: "open" | "high" | "low" | "close" | null }.
 * Strong always snaps to the nearest of the four; weak snaps only when close enough.
 */
export function magnetPrice(candle, price, y, toY, mode, weakPx = 14) {
  if (!candle || mode === "off") return { price, snapped: null };
  let best = null, bestD = Infinity;
  for (const k of ["open", "high", "low", "close"]) {
    const cy = toY(candle[k]);
    if (cy === null || cy === undefined) continue;
    const d = Math.abs(cy - y);
    if (d < bestD) { bestD = d; best = k; }
  }
  if (!best || (mode === "weak" && bestD > weakPx)) return { price, snapped: null };
  return { price: candle[best], snapped: best };
}

// ---- stage 4: freehand paths and curved shapes ---------------------------------------------------

/**
 * Ramer–Douglas–Peucker: the indexes of the points to keep so the path stays within `eps` pixels
 * of the original. A brush stroke of 400 pointer samples usually keeps 20 to 60 of them.
 */
export function simplifyPath(pts, eps = 1.5) {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let best = -1, far = 0;
    for (let i = s + 1; i < e; i++) {
      const dd = distToSegment(pts[i].x, pts[i].y, pts[s], pts[e]);
      if (dd > far) { far = dd; best = i; }
    }
    if (best > 0 && far > eps) { keep[best] = 1; stack.push([s, best], [best, e]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Points along a smooth curve through `pts` (midpoint quadratic smoothing), for drawing and hit tests. */
export function smoothPoints(pts, steps = 6) {
  if (pts.length < 3) return pts.slice();
  const out = [pts[0]];
  let from = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const c = pts[i], to = i === pts.length - 2 ? pts[i + 1] : { x: (c.x + pts[i + 1].x) / 2, y: (c.y + pts[i + 1].y) / 2 };
    for (let k = 1; k <= steps; k++) out.push(quad(from, c, to, k / steps));
    from = to;
  }
  return out;
}

const quad = (a, c, b, t) => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t * t * b.y });

/** The control point that makes a quadratic curve from a to b pass through m at its middle. */
export function curveControl(a, m, b) {
  return { x: 2 * m.x - (a.x + b.x) / 2, y: 2 * m.y - (a.y + b.y) / 2 };
}

/** Sample a quadratic curve a -> b with control c. */
export function curvePoints(a, c, b, steps = 32) {
  const out = [];
  for (let k = 0; k <= steps; k++) out.push(quad(a, c, b, k / steps));
  return out;
}

/** Circle through three points: { x, y, r } or null when they are on one line. */
export function circleThrough(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}

/** Points along the arc from a to c that passes through b (a straight line if they're collinear). */
export function arcPoints(a, b, c, steps = 48) {
  const o = circleThrough(a, b, c);
  if (!o) return [a, c];
  const ang = (p) => Math.atan2(p.y - o.y, p.x - o.x);
  const t0 = ang(a), t1 = ang(b), t2 = ang(c);
  const norm = (x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // Go the way round that passes b.
  let sweep = norm(t2 - t0);
  if (norm(t1 - t0) > sweep) sweep -= 2 * Math.PI;
  const out = [];
  for (let k = 0; k <= steps; k++) { const t = t0 + (sweep * k) / steps; out.push({ x: o.x + o.r * Math.cos(t), y: o.y + o.r * Math.sin(t) }); }
  return out;
}

/** Distance from (x, y) to a polyline. */
export function distToPolyline(pts, x, y, closed = false) {
  let best = Infinity;
  const n = pts.length;
  for (let i = 0; i + 1 < n; i++) best = Math.min(best, distToSegment(x, y, pts[i], pts[i + 1]));
  if (closed && n > 2) best = Math.min(best, distToSegment(x, y, pts[n - 1], pts[0]));
  if (n === 1) best = Math.hypot(x - pts[0].x, y - pts[0].y);
  return best;
}

/** Is (x, y) inside the polygon (even-odd rule)? */
export function insidePolygon(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The four corners of a rotated rectangle: a -> b is one side, and c sets how far the opposite
 * side is (measured at a right angle to a -> b, on c's side).
 */
export function rotatedRect(a, b, c) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const h = (c.x - a.x) * nx + (c.y - a.y) * ny;
  return [a, b, { x: b.x + nx * h, y: b.y + ny * h }, { x: a.x + nx * h, y: a.y + ny * h }];
}
