// Fibonacci maths. Pure functions, no DOM, tested in backend/tests/js/drawings-stage3.test.mjs.
//
// Retracement (2 anchors: the start A and the end B of a swing):
//   level 0 sits at B (where the swing ended) and level 1 at A (where it started), so 0.618 is
//   "price has given back 61.8% of the swing".   price(level) = B + (A - B) x level
// Trend-based extension (3 anchors: swing A -> B, then the pullback C):
//   level 1 is C plus the full A -> B move.     price(level) = C + (B - A) x level
//
// "Log" mode does the same in log-price space (percentages instead of points), which matters for
// big moves: from 100 to 200, the arithmetic 0.5 level is 150 but the log 0.5 level is ~141.42.

export const RETRACEMENT_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const EXTENSION_LEVELS = [0, 0.618, 1, 1.272, 1.618, 2, 2.618];

const COLORS = { 0: "#8b93a1", 0.236: "#ef5350", 0.382: "#f5b942", 0.5: "#26a69a", 0.618: "#ff7a1a", 0.786: "#3b82f6", 1: "#8b93a1",
  1.272: "#a78bfa", 1.618: "#ff7a1a", 2: "#3fe0b0", 2.618: "#ef5350", 3.618: "#6ea8ff", 4.236: "#ffb067" };
export const levelColor = (v) => COLORS[v] ?? "#c9ced6";

/** [0.5, 0.618] -> [{ v: 0.5, on: true, color }, ...] */
export const makeLevels = (values) => values.map((v) => ({ v, on: true, color: levelColor(v) }));

export const FIB_PRESETS = {
  retracement: {
    Standard: RETRACEMENT_LEVELS,
    "Golden zone": [0, 0.5, 0.618, 0.65, 1],
    "With extensions": [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618],
  },
  extension: {
    Standard: EXTENSION_LEVELS,
    "Common targets": [1, 1.272, 1.618, 2.618],
    Full: [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618, 3.618, 4.236],
  },
};

export function retracementPrice(a, b, level, log = false) {
  if (log && a > 0 && b > 0) return Math.exp(Math.log(b) + (Math.log(a) - Math.log(b)) * level);
  return b + (a - b) * level;
}

export function extensionPrice(a, b, c, level, log = false) {
  if (log && a > 0 && b > 0 && c > 0) return Math.exp(Math.log(c) + (Math.log(b) - Math.log(a)) * level);
  return c + (b - a) * level;
}

/** Clean a user-edited level list: finite numbers in a sane range, no duplicates, sorted. */
export function sanitizeLevels(levels) {
  const out = [];
  for (const l of Array.isArray(levels) ? levels : []) {
    const v = typeof l === "number" ? l : l?.v;
    if (typeof v !== "number" || !Number.isFinite(v) || v < -10 || v > 10) continue;
    const r = +v.toFixed(4);
    if (out.some((x) => x.v === r)) continue;
    out.push({ v: r, on: l?.on !== false, color: /^#[0-9a-f]{6}$/i.test(l?.color ?? "") ? l.color : levelColor(r) });
  }
  return out.sort((x, y) => x.v - y.v).slice(0, 24);
}

/** "0.618" or "61.8%" */
export function levelLabel(v, percent) {
  return percent ? `${+(v * 100).toFixed(1)}%` : String(+v.toFixed(4));
}
