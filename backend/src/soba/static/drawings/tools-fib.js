// Fibonacci retracement and trend-based Fibonacci extension.

import { registerTool, stroke, line, labelBox, withAlpha, hitLine } from "./registry.js";
import { RETRACEMENT_LEVELS, EXTENSION_LEVELS, makeLevels, retracementPrice, extensionPrice, levelLabel, FIB_PRESETS } from "./fib.js";

const ICON = {
  retr: '<path d="M3 5h22M3 11h22M3 16h22M3 23h22" opacity=".55"/><path d="M5 23 23 5"/><circle cx="5" cy="23" r="2"/><circle cx="23" cy="5" r="2"/>',
  ext: '<path d="M3 4h22M3 9h22M3 14h22" opacity=".55"/><path d="M4 24 11 16l4 5"/><circle cx="4" cy="24" r="1.8"/><circle cx="11" cy="16" r="1.8"/><circle cx="15" cy="21" r="1.8"/>',
};

/**
 * Shared by both tools: one horizontal line per visible level from x1 to x2 (or to the right
 * edge), optional shading between levels, and "0.618 (4785.3)" labels.
 * levelsPx: [{ v, color, y }] sorted by v.
 */
function drawLevels(ctx, d, levelsPx, x1, x2, g, api) {
  const s = d.settings;
  const left = s.extendLeft ? 0 : Math.min(x1, x2), right = s.extendRight ? g.box.width : Math.max(x1, x2);
  if (s.background) {
    for (let i = 0; i + 1 < levelsPx.length; i++) {
      const a = levelsPx[i], b = levelsPx[i + 1];
      ctx.fillStyle = withAlpha(b.color, d.style.fillOpacity ?? 0.08);
      ctx.fillRect(left, Math.min(a.y, b.y), right - left, Math.abs(b.y - a.y));
    }
  }
  for (const l of levelsPx) {
    stroke(ctx, { ...d.style, color: l.color, width: d.style.width ?? 1 });
    line(ctx, { x: left, y: l.y }, { x: right, y: l.y });
    if (s.showLabels !== false || s.showPrices) {
      const parts = [];
      if (s.showLabels !== false) parts.push(levelLabel(l.v, s.percentLabels));
      if (s.showPrices) parts.push(`(${api.fmtPrice(l.p)})`);
      ctx.save();
      ctx.font = "500 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
      ctx.fillStyle = l.color; ctx.textBaseline = "bottom";
      const text = parts.join(" ");
      const tx = s.labelsRight ? right - ctx.measureText(text).width - 4 : left + 4;
      ctx.fillText(text, tx, l.y - 2);
      ctx.restore();
    }
  }
}

function visibleLevels(d) {
  return (d.settings.levels ?? []).filter((l) => l.on);
}

const FIB_SETTINGS = (levels) => ({
  levels: makeLevels(levels), reverse: false, log: false, background: true, showLabels: true, percentLabels: false, showPrices: true,
  labelsRight: false, extendLeft: false, extendRight: false,
});

const commonFields = (kind) => [
  { key: "settings.levels", type: "levels", label: "Levels", presets: kind },
  { key: "settings.reverse", type: "checkbox", label: "Reverse (swap the 0 and 1 ends)", only: "retracement" },
  { key: "settings.showLabels", type: "checkbox", label: "Level labels" },
  { key: "settings.percentLabels", type: "checkbox", label: "Show levels as percentages (61.8%)" },
  { key: "settings.showPrices", type: "checkbox", label: "Price labels" },
  { key: "settings.labelsRight", type: "checkbox", label: "Labels on the right" },
  { key: "settings.background", type: "checkbox", label: "Background shading" },
  { key: "settings.extendLeft", type: "checkbox", label: "Extend lines left" },
  { key: "settings.extendRight", type: "checkbox", label: "Extend lines right" },
  { key: "settings.log", type: "checkbox", label: "Log calculation (percent moves instead of points)" },
].filter((f) => !f.only || f.only === kind);

registerTool({
  id: "fibRetracement", name: "Fib retracement", group: "fib", section: "Fibonacci", icon: ICON.retr, anchors: 2,
  shortcut: { code: "KeyF", alt: true },
  style: { width: 1, fillOpacity: 0.08 },
  settings: FIB_SETTINGS(RETRACEMENT_LEVELS),
  caps: { noColor: true },   // each level has its own color (Settings)
  fields: () => commonFields("retracement"),
  presets: FIB_PRESETS.retracement,
  /** Price of each visible level (in chart coordinates; pixels come later). */
  levelPrices(d) {
    const [A, B] = d.anchors;
    if (!A || !B) return [];
    const [a, b] = d.settings.reverse ? [B.p, A.p] : [A.p, B.p];
    return visibleLevels(d).map((l) => ({ ...l, p: retracementPrice(a, b, l.v, d.settings.log) }));
  },
  draw(ctx, d, g, api) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    const lv = this.levelPrices(d).map((l) => ({ ...l, y: api.toPx({ t: d.anchors[0].t, p: l.p })?.y })).filter((l) => l.y !== undefined);
    drawLevels(ctx, d, lv, a.x, b.x, g, api);
    stroke(ctx, { color: "#8b93a1", width: 1, dash: "dashed" });
    line(ctx, a, b);
  },
  hit(d, g, x, y, tol, api) {
    const [a, b] = g.pts;
    if (!a || !b) return false;
    if (hitLine(a, b, x, y, tol)) return true;
    const s = d.settings;
    const lo = s.extendLeft ? -Infinity : Math.min(a.x, b.x), hi = s.extendRight ? Infinity : Math.max(a.x, b.x);
    if (x < lo - tol || x > hi + tol) return false;
    return this.levelPrices(d).some((l) => { const q = api.toPx({ t: d.anchors[0].t, p: l.p }); return q && Math.abs(q.y - y) <= tol; });
  },
  guide: {
    what: "Horizontal levels at fixed fractions (23.6%, 38.2%, 50%, 61.8%, 78.6%) of a price swing.",
    why: "Traders watch how deep a pullback goes compared with the move before it.",
    how: "Click the start of a meaningful swing, then its end. Level 0 sits at the end, level 1 at the start.",
    mistake: "Treating the levels as guaranteed turning points. They're areas to watch, not predictions.",
  },
});

registerTool({
  id: "fibExtension", name: "Trend-based Fib extension", group: "fib", section: "Fibonacci", icon: ICON.ext, anchors: 3,
  shortcut: { code: "KeyE", alt: true },
  style: { width: 1, fillOpacity: 0.08 },
  settings: { ...FIB_SETTINGS(EXTENSION_LEVELS), extendRight: false },
  caps: { noColor: true },   // each level has its own color (Settings)
  fields: () => commonFields("extension"),
  presets: FIB_PRESETS.extension,
  levelPrices(d) {
    const [A, B, C] = d.anchors;
    if (!A || !B || !C) return [];
    return visibleLevels(d).map((l) => ({ ...l, p: extensionPrice(A.p, B.p, C.p, l.v, d.settings.log) }));
  },
  /** Levels start at C and are as wide as the A -> B swing (at least 60 px). */
  span(g) {
    const [a, b, c] = g.pts;
    return [c.x, c.x + Math.max(60, Math.abs(b.x - a.x))];
  },
  draw(ctx, d, g, api) {
    const [a, b, c] = g.pts;
    if (!a || !b) return;
    stroke(ctx, { color: "#8b93a1", width: 1, dash: "dashed" });
    line(ctx, a, b);
    if (!c) return;
    line(ctx, b, c);
    const [x1, x2] = this.span(g);
    const lv = this.levelPrices(d).map((l) => ({ ...l, y: api.toPx({ t: d.anchors[2].t, p: l.p })?.y })).filter((l) => l.y !== undefined);
    drawLevels(ctx, d, lv, x1, x2, g, api);
  },
  hit(d, g, x, y, tol, api) {
    const [a, b, c] = g.pts;
    if (!a || !b || !c) return false;
    if (hitLine(a, b, x, y, tol) || hitLine(b, c, x, y, tol)) return true;
    const [x1, x2] = this.span(g);
    const s = d.settings;
    if ((!s.extendLeft && x < x1 - tol) || (!s.extendRight && x > x2 + tol)) return false;
    return this.levelPrices(d).some((l) => { const q = api.toPx({ t: d.anchors[2].t, p: l.p }); return q && Math.abs(q.y - y) <= tol; });
  },
  guide: {
    what: "Projects possible targets for the next move: the size of an earlier swing, added from the end of its pullback.",
    why: "If a trend continues, traders look for where the next leg might reach compared with the last one.",
    how: "Click the start of a swing, its end, then the low (or high) of the pullback after it.",
    mistake: "Picking a pullback that hasn't finished yet. Point C should be a clear turn, not a guess.",
  },
});
