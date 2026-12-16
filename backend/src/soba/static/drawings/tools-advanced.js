// Advanced tools: Fibonacci channel, Fibonacci time zones, regression trend, Gann box and Gann fan.
//
// Gann tools depend on a "price per bar" scale. On most charts that scale is whatever the screen
// happens to show, so the fan's angles change every time you zoom, which makes them meaningless.
// Here the scale is fixed by your two clicks (the second click is the 1x1 line: so much price per
// so many bars), stored in time and price like every other drawing, so zooming never changes it.

import { registerTool, stroke, line, labelBox, withAlpha } from "./registry.js";
import { distToSegment, extendSegment, nearRect, distToRectEdge } from "./geometry.js";
import { RETRACEMENT_LEVELS, makeLevels, levelLabel, FIB_PRESETS } from "./fib.js";
import { floorIndex } from "./coords.js";

const STORE = new Map();   // drawing id -> last drawn segments, for hit tests (never saved)

// ---- Fibonacci channel ------------------------------------------------------------------------------
// Like a parallel channel: points 1 and 2 set the base line, point 3 the width. Then one parallel
// line at each level (0 = base line, 1 = the line through point 3).

/** How far point c is from line a-b, as a straight vertical shift in pixels (horizontal for a vertical line). */
export function channelOffset(a, b, c) {
  if (b.x === a.x) return { dx: c.x - a.x, dy: 0 };
  const yOnLine = a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x);
  return { dx: 0, dy: c.y - yOnLine };
}

registerTool({
  id: "fibChannel", name: "Fib channel", group: "fib", section: "Fibonacci", anchors: 3,
  icon: '<path d="M3 20 21 8M3 24 25 11M3 16 17 6" /><circle cx="3" cy="20" r="1.6"/><circle cx="21" cy="8" r="1.6"/>',
  style: { width: 1, fillOpacity: 0.06 },
  settings: { levels: makeLevels(RETRACEMENT_LEVELS), extendRight: false, background: true, showLabels: true },
  caps: { noColor: true, extend: true },
  presets: FIB_PRESETS.retracement,
  help: "Click two points for the base trend line, then a third point to set the channel width. Parallel lines appear at Fibonacci fractions of it.",
  fields: () => [
    { key: "settings.levels", type: "levels", label: "Levels", presets: "retracement" },
    { key: "settings.showLabels", type: "checkbox", label: "Show level labels" },
    { key: "settings.background", type: "checkbox", label: "Background shading" },
    { key: "settings.extendRight", type: "checkbox", label: "Extend lines right" },
  ],
  bounded: (d) => !d.settings.extendRight && !d.settings.extendLeft,
  draw(ctx, d, g) {
    const [a, b, c] = g.pts;
    if (!a || !b) return;
    if (!c) { stroke(ctx, d.style); line(ctx, a, b); return; }
    const off = channelOffset(a, b, c), s = d.settings;
    const lv = (s.levels ?? []).filter((l) => l.on).sort((x, y) => x.v - y.v);
    const segs = lv.map((l) => {
      const p = { x: a.x + off.dx * l.v, y: a.y + off.dy * l.v }, q = { x: b.x + off.dx * l.v, y: b.y + off.dy * l.v };
      return { l, seg: extendSegment(p, q, !!s.extendLeft, !!s.extendRight, g.box) };
    }).filter((x) => x.seg);
    if (s.background) {
      for (let i = 0; i + 1 < segs.length; i++) {
        const [p1, q1] = segs[i].seg, [p2, q2] = segs[i + 1].seg;
        ctx.fillStyle = withAlpha(segs[i + 1].l.color, d.style.fillOpacity ?? 0.06);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(q1.x, q1.y); ctx.lineTo(q2.x, q2.y); ctx.lineTo(p2.x, p2.y); ctx.closePath(); ctx.fill();
      }
    }
    for (const { l, seg } of segs) {
      stroke(ctx, { ...d.style, color: l.color });
      line(ctx, seg[0], seg[1]);
      if (s.showLabels) labelBox(ctx, [levelLabel(l.v)], seg[0].x + 2, seg[0].y - 16, { color: l.color, bg: "rgba(0,0,0,0)", size: 10, pad: 1 });
    }
    STORE.set(d.id, segs.map((x) => x.seg));
  },
  hit(d, g, x, y, tol) {
    const [a, b] = g.pts;
    if (a && b && distToSegment(x, y, a, b) <= tol) return true;
    return (STORE.get(d.id) ?? []).some((s) => distToSegment(x, y, s[0], s[1]) <= tol);
  },
  guide: {
    what: "A parallel channel with extra lines at Fibonacci fractions of its width.",
    why: "Shows where inside a sloping channel price paused before.",
    how: "Click two swing points for the base line, then a point on the other side of the channel.",
    mistake: "Expecting price to respect every line. Most of them won't matter.",
  },
});

// ---- Fibonacci time zones -----------------------------------------------------------------------------
export const FIB_TIME = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];

registerTool({
  id: "fibTimeZones", name: "Fib time zones", group: "fib", section: "Fibonacci", anchors: 2,
  icon: '<path d="M4 4v20M7 4v20M10 4v20M14 4v20M20 4v20" /><path d="M4 22h18" opacity=".5"/>',
  style: { width: 1, color: "#6ea8ff" },
  help: "Click a start candle, then a candle one 'unit' later. Vertical lines follow at 1, 2, 3, 5, 8, 13... units.",
  bounded: () => false,
  timeLabels: true, priceLabels: false,
  // Bars are evenly spaced on screen, so "n units" is simply n times the pixel gap.
  draw(ctx, d, g) {
    const [a, b] = g.pts;
    if (!a || !b) { if (a) { stroke(ctx, d.style); line(ctx, { x: a.x, y: 0 }, { x: a.x, y: g.box.height }); } return; }
    const unit = b.x - a.x;
    if (Math.abs(unit) < 0.5) return;
    ctx.save();
    ctx.font = "500 10px system-ui, sans-serif"; ctx.fillStyle = d.style.color;
    for (const n of FIB_TIME) {
      const x = a.x + unit * n;
      if (x < -2 || x > g.box.width + 2) continue;
      stroke(ctx, { ...d.style, dash: n === 0 ? "solid" : d.style.dash });
      line(ctx, { x, y: 0 }, { x, y: g.box.height });
      ctx.fillText(String(n), x + 3, 12);
    }
    ctx.restore();
  },
  hit(d, g, x, y, tol) {
    const [a, b] = g.pts;
    if (!a || !b) return false;
    const unit = b.x - a.x;
    return FIB_TIME.some((n) => Math.abs(x - (a.x + unit * n)) <= tol);
  },
  handles: (d, g) => g.pts.filter(Boolean).map((p, i) => ({ x: p.x, y: 40 + i * 20, set: { t: i, p: null } })),
  guide: {
    what: "Vertical lines at Fibonacci counts of a time unit you choose.",
    why: "Some traders look for turns around these times.",
    how: "Click a meaningful turn, then the next one; the gap between them is one unit.",
    mistake: "Reading every line as a turning point. Time zones are a curiosity to test, not a timing system.",
  },
});

// ---- regression trend -----------------------------------------------------------------------------------

/** Least squares line through ys (x = 0, 1, 2...): { slope, intercept, sd, r2 } or null. */
export function linearRegression(ys) {
  const n = ys.length;
  if (n < 2) return null;
  const mx = (n - 1) / 2, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (i - mx) * (ys[i] - my); sxx += (i - mx) ** 2; syy += (ys[i] - my) ** 2; }
  const slope = sxy / sxx, intercept = my - slope * mx;
  let res = 0;
  for (let i = 0; i < n; i++) res += (ys[i] - (intercept + slope * i)) ** 2;
  return { slope, intercept, sd: Math.sqrt(res / n), r2: syy ? 1 - res / syy : 1 };
}

/**
 * The regression of closes between two times, using CLOSED candles only (the forming candle is
 * left out, so the line doesn't wobble with every tick or peek at an unfinished bar).
 * Returns { i0, i1, fit } or null.
 */
export function regressionFor(bars, t0, t1, closedCount = bars.length - 1) {
  const times = bars.map((c) => c.time);
  let i0 = floorIndex(times, Math.min(t0, t1)), i1 = floorIndex(times, Math.max(t0, t1));
  i0 = Math.max(0, i0); i1 = Math.min(i1, closedCount - 1);
  if (i1 - i0 < 1) return null;
  const fit = linearRegression(bars.slice(i0, i1 + 1).map((c) => c.close));
  return fit && { i0, i1, fit };
}

registerTool({
  id: "regressionTrend", name: "Regression trend", group: "lines", anchors: 2,
  icon: '<path d="M3 20 25 8" /><path d="M3 15 25 3M3 25 25 13" stroke-dasharray="2 2"/>',
  style: { width: 1, color: "#6ea8ff", fill: true, fillOpacity: 0.08 },
  settings: { deviations: 2, extendRight: false, showStats: true },
  caps: { fill: true, extend: true },
  help: "Click the first and last candle. A best-fit line through their closes, with a band 2 standard deviations wide.",
  fields: () => [
    { key: "settings.deviations", type: "number", label: "Band width (standard deviations)", min: 0, max: 5, step: 0.5 },
    { key: "settings.showStats", type: "checkbox", label: "Show slope and fit (R²)" },
    { key: "settings.extendRight", type: "checkbox", label: "Extend right" },
    { type: "info", text: "Calculated from closed candles only. Extending it to the right draws the same line forward; it is not a forecast." },
  ],
  bounded: (d) => !d.settings.extendRight,
  draw(ctx, d, g, api) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    const bars = api.candles?.bars ?? [];
    const r = regressionFor(bars, d.anchors[0].t, d.anchors[1].t);
    if (!r) { stroke(ctx, { ...d.style, dash: "dotted" }); line(ctx, a, b); STORE.delete(d.id); return; }
    const { i0, i1, fit } = r, k = d.settings.deviations ?? 2;
    const at = (i, off) => api.toPx({ t: bars[i].time, p: fit.intercept + fit.slope * (i - i0) + off * fit.sd });
    const lines = [0, k, -k].map((off) => {
      const p = at(i0, off), q = at(i1, off);
      if (!p || !q) return null;
      return d.settings.extendRight ? extendSegment(p, q, false, true, g.box) ?? [p, q] : [p, q];
    });
    if (lines.some((l) => !l)) return;
    if (d.style.fill && k > 0) {
      const [u, l] = [lines[1], lines[2]];
      ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.08);
      ctx.beginPath(); ctx.moveTo(u[0].x, u[0].y); ctx.lineTo(u[1].x, u[1].y); ctx.lineTo(l[1].x, l[1].y); ctx.lineTo(l[0].x, l[0].y); ctx.closePath(); ctx.fill();
    }
    stroke(ctx, d.style); line(ctx, lines[0][0], lines[0][1]);
    if (k > 0) { stroke(ctx, { ...d.style, dash: "dashed" }); line(ctx, ...lines[1]); line(ctx, ...lines[2]); }
    if (d.settings.showStats) {
      labelBox(ctx, [`Slope ${api.fmtPrice(fit.slope)} per bar · R² ${fit.r2.toFixed(2)} · ${i1 - i0 + 1} bars`], lines[2][1].x, lines[2][1].y + 4,
        { align: "right", size: 10.5, color: d.style.color, clampWidth: g.box.width });
    }
    STORE.set(d.id, lines);
  },
  hit(d, g, x, y, tol) {
    const segs = STORE.get(d.id);
    if (!segs) { const [a, b] = g.pts; return !!a && !!b && distToSegment(x, y, a, b) <= tol; }
    return segs.some((s) => distToSegment(x, y, s[0], s[1]) <= tol);
  },
  // Handles sit on the middle line at each end; dragging changes which candles are included.
  handles(d, g) {
    const segs = STORE.get(d.id), [a, b] = g.pts;
    if (!segs || !a || !b) return g.pts.filter(Boolean).map((p, i) => ({ ...p, set: { t: i, p: null } }));
    return [{ x: a.x, y: segs[0][0].y, set: { t: 0, p: null } }, { x: b.x, y: segs[0][1].y, set: { t: 1, p: null } }];
  },
  priceLabels: false,
  guide: {
    what: "The straight line that fits the closes between two candles best, with a band around it.",
    why: "Shows the average slope of a move and how far price usually strays from it.",
    how: "Click where the move starts, then where it ends.",
    mistake: "Reading R² as reliability. A good fit describes the past stretch; it says nothing about the next one.",
  },
});

// ---- Gann box and fan -------------------------------------------------------------------------------------
export const GANN_LEVELS = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
export const GANN_FAN = [[1, 8], [1, 4], [1, 3], [1, 2], [1, 1], [2, 1], [3, 1], [4, 1], [8, 1]];   // [price, time] units

registerTool({
  id: "gannBox", name: "Gann box", group: "fib", section: "Gann", anchors: 2,
  icon: '<rect x="4" y="5" width="20" height="18"/><path d="M4 23 24 5M4 5l20 18M4 14h20M14 5v18" opacity=".6"/>',
  style: { width: 1, color: "#26a69a", fill: true, fillOpacity: 0.05 },
  settings: { diagonals: true },
  caps: { fill: true },
  help: "Click two opposite corners. Lines divide price and time at 25%, 38.2%, 50%, 61.8% and 75%.",
  fields: () => [{ key: "settings.diagonals", type: "checkbox", label: "Show diagonals" }],
  bounded: () => true,
  draw(ctx, d, g) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    if (d.style.fill) { ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.05); ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)); }
    ctx.save(); ctx.font = "500 9.5px system-ui, sans-serif"; ctx.fillStyle = d.style.color;
    for (const f of GANN_LEVELS) {
      const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      stroke(ctx, { ...d.style, dash: f === 0 || f === 1 ? "solid" : "dotted" });
      line(ctx, { x, y: a.y }, { x, y: b.y });
      line(ctx, { x: a.x, y }, { x: b.x, y });
      if (f !== 0 && f !== 1) { ctx.fillText(String(f), x + 2, Math.min(a.y, b.y) - 3); ctx.fillText(String(f), Math.max(a.x, b.x) + 3, y + 3); }
    }
    ctx.restore();
    if (d.settings.diagonals) { stroke(ctx, { ...d.style, dash: "solid" }); line(ctx, a, b); line(ctx, { x: a.x, y: b.y }, { x: b.x, y: a.y }); }
  },
  hit(d, g, x, y, tol) {
    const [a, b] = g.pts;
    if (!a || !b) return false;
    return d.style.fill ? nearRect(x, y, a, b, tol) : distToRectEdge(x, y, a, b) <= tol;
  },
  guide: {
    what: "A box between two points, divided at fixed fractions of its price and time.",
    why: "Some traders compare where inside a move's range and duration price turns.",
    how: "Click the start of a move, then its end.",
    mistake: "Expecting the grid lines to be magic. They are fractions of the box you chose.",
  },
});

/** Pixel end points of each fan line from a, given the 1x1 point b (bars right, price up/down). */
export function fanLines(a, b, box) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx) return [];
  return GANN_FAN.map(([pu, tu]) => {
    const q = { x: a.x + dx, y: a.y + (dy * pu) / tu };
    return { ratio: `${pu}x${tu}`, seg: extendSegment(a, q, false, true, box) };
  }).filter((l) => l.seg);
}

registerTool({
  id: "gannFan", name: "Gann fan", group: "fib", section: "Gann", anchors: 2,
  icon: '<path d="M4 24 25 4M4 24 25 12M4 24 25 19M4 24 15 4M4 24 9 4"/>',
  style: { width: 1, color: "#f5b942" },
  help: "Click the fan's origin, then the end of its 1x1 line. That second point fixes the price-per-bar scale, so zooming never changes the angles.",
  fields: (d) => [{ type: "info", text: d.anchors.length > 1 ? `The 1x1 line moves ${Math.abs(d.anchors[1].p - d.anchors[0].p).toPrecision(6)} in price between its two points. Drag the 1x1 handle to change the scale.` : "" }],
  bounded: () => false,
  draw(ctx, d, g) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    const ls = fanLines(a, b, g.box);
    ctx.save(); ctx.font = "500 10px system-ui, sans-serif"; ctx.fillStyle = d.style.color;
    for (const l of ls) {
      stroke(ctx, { ...d.style, width: l.ratio === "1x1" ? (d.style.width ?? 1) + 1 : d.style.width });
      line(ctx, l.seg[0], l.seg[1]);
      const end = l.seg[1];
      ctx.fillText(l.ratio, Math.min(end.x - 26, g.box.width - 28), Math.max(10, Math.min(end.y, g.box.height - 4)));
    }
    ctx.restore();
    STORE.set(d.id, ls.map((l) => l.seg));
  },
  hit(d, g, x, y, tol) { return (STORE.get(d.id) ?? []).some((s) => distToSegment(x, y, s[0], s[1]) <= tol); },
  guide: {
    what: "Lines fanning out from a turn at fixed angles (1x1, 1x2, 2x1...): units of price per unit of time.",
    why: "Some traders use the angles as moving support and resistance.",
    how: "Click a major turn, then the point that should be the 1x1 angle. That pair fixes the scale.",
    mistake: "Angles that depend on zoom. Here the scale is fixed by your points, but choosing it is still your judgement.",
  },
});
