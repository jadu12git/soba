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
