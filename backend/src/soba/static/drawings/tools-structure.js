// Market structure: labels you place yourself (HH, HL, BOS, CHoCH...) and zones you mark
// yourself (fair value gap, order block, supply, demand, liquidity).
//
// These are YOUR annotations of what you see. They are separate from (and never fed into) any
// indicator that detects structure automatically, and every zone says "manual" on the chart so the
// two can't be confused. A label or zone says nothing about what price will do next.

import { registerTool, labelBox, withAlpha, stroke, line } from "./registry.js";
import { nearRect, distToSegment } from "./geometry.js";

const UP = "#26a69a", DOWN = "#ef5350", NEUTRAL = "#ff7a1a", LIQ = "#a78bfa";

// kind: "point" = one click, a badge above (highs) or below (lows) the price
//       "level" = two clicks, a horizontal line at the first click's price, ending at the second click's time
//       "ray"   = one click, a horizontal line from there to the right edge
export const STRUCTURE_LABELS = [
  { id: "HH", name: "Higher high", text: "HH", kind: "point", high: true, color: UP, help: "A swing high above the previous swing high." },
  { id: "HL", name: "Higher low", text: "HL", kind: "point", high: false, color: UP, help: "A swing low above the previous swing low." },
  { id: "LH", name: "Lower high", text: "LH", kind: "point", high: true, color: DOWN, help: "A swing high below the previous swing high." },
  { id: "LL", name: "Lower low", text: "LL", kind: "point", high: false, color: DOWN, help: "A swing low below the previous swing low." },
  { id: "SH", name: "Swing high", text: "SH", kind: "point", high: true, color: NEUTRAL, help: "A high with lower highs on both sides." },
  { id: "SL", name: "Swing low", text: "SL", kind: "point", high: false, color: NEUTRAL, help: "A low with higher lows on both sides." },
  { id: "BOS", name: "Break of structure", text: "BOS", kind: "level", color: NEUTRAL, help: "Price closes beyond the last swing in the trend's direction. Click the swing, then the breaking candle." },
  { id: "CHoCH", name: "Change of character", text: "CHoCH", kind: "level", color: "#f5b942", help: "The first break AGAINST the current trend. Click the swing, then the breaking candle." },
  { id: "MSS", name: "Market structure shift", text: "MSS", kind: "level", color: "#6ea8ff", help: "A decisive break that flips the structure. Click the swing, then the breaking candle." },
  { id: "EQH", name: "Equal highs", text: "EQH", kind: "level", color: DOWN, help: "Two highs at about the same price. Click the first high, then the second." },
  { id: "EQL", name: "Equal lows", text: "EQL", kind: "level", color: UP, help: "Two lows at about the same price. Click the first low, then the second." },
  { id: "BSL", name: "Buy-side liquidity", text: "BSL", kind: "ray", color: LIQ, help: "Where buy stops may sit: above obvious highs." },
  { id: "SSL", name: "Sell-side liquidity", text: "SSL", kind: "ray", color: LIQ, help: "Where sell stops may sit: below obvious lows." },
];

function badge(ctx, text, x, y, color, above) {
  ctx.save();
  ctx.font = "700 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  const w = ctx.measureText(text).width + 10, h = 17;
  const top = above ? y - h - 8 : y + 8;
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, top, w, h, 4) : ctx.rect(x - w / 2, top, w, h); ctx.fill();
  // A small tick pointing at the exact price.
  ctx.beginPath();
  ctx.moveTo(x - 4, above ? top + h : top); ctx.lineTo(x + 4, above ? top + h : top); ctx.lineTo(x, y); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.textAlign = "center";
  ctx.fillText(text, x, top + h / 2 + 0.5);
  ctx.restore();
  return { x: x - w / 2, y: Math.min(top, y), w, h: h + 8 };
}

for (const L of STRUCTURE_LABELS) {
  const icon = `<rect x="3" y="8" width="22" height="12" rx="3"/><text x="14" y="17.5" font-size="${L.text.length > 3 ? 6.5 : 8}" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none" font-family="system-ui,sans-serif">${L.text}</text>`;
  registerTool({
    id: `ms.${L.id}`, name: L.name, group: "structure", section: "Structure labels", icon, help: L.help,
    anchors: L.kind === "level" ? 2 : 1,
    caps: { text: false },
    style: { color: L.color, width: 1, dash: L.kind === "level" ? "dashed" : "solid" },
    settings: { label: L.text, above: L.high ?? true },
    timeLabels: L.kind !== "point",
    bounded: () => L.kind !== "ray",
    draw(ctx, d, g, api) {
      const [a, b] = g.pts;
      if (!a) return;
      if (L.kind === "point") { api.boxes.set(d.id, badge(ctx, d.settings.label, a.x, a.y, d.style.color, d.settings.above)); return; }
      const x2 = L.kind === "ray" ? g.box.width : b?.x;
      if (x2 === undefined) return;
      stroke(ctx, d.style);
      line(ctx, a, { x: x2, y: a.y });
      const mid = L.kind === "ray" ? a.x + 30 : (a.x + x2) / 2;
      ctx.save();
      ctx.font = "700 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
      ctx.fillStyle = d.style.color; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.fillText(d.settings.label, mid, a.y - 3);
      ctx.restore();
    },
    hit(d, g, x, y, tol, api) {
      const [a, b] = g.pts;
      if (!a) return false;
      if (L.kind === "point") { const bx = api.boxes.get(d.id); return !!bx && x >= bx.x - tol && x <= bx.x + bx.w + tol && y >= bx.y - tol && y <= bx.y + bx.h + tol; }
      const x2 = L.kind === "ray" ? g.box.width : b?.x;
      return x2 !== undefined && distToSegment(x, y, a, { x: x2, y: a.y }) <= tol;
    },
    // Level labels stay horizontal: the second click only sets where the line ends.
    handles(d, g) {
      const [a, b] = g.pts;
      if (!a) return [];
      if (L.kind !== "level" || !b) return [{ ...a, set: { t: 0, p: 0 } }];
      return [{ ...a, set: { t: 0, p: 0 } }, { x: b.x, y: a.y, set: { t: 1, p: null } }];
    },
    axis: (d, api) => (L.kind === "point" ? {} : { price: [{ p: d.anchors[0].p, text: api.fmtPrice(d.anchors[0].p), color: d.style.color }] }),
    priceLabels: false,
  });
}

// ---- zones ----------------------------------------------------------------------------------------

/**
 * The three-candle fair value gap around candle i, or null.
 *   bullish: candle i+1's low is above candle i-1's high -> the gap is (high[i-1], low[i+1])
 *   bearish: candle i+1's high is below candle i-1's low -> the gap is (high[i+1], low[i-1])
 * Uses only candles i-1, i and i+1, and only once i+1 has CLOSED (so never a forming candle).
 */
export function fairValueGap(candles, i, closedCount = candles.length) {
  if (i < 1 || i + 1 >= closedCount) return null;
  const a = candles[i - 1], c = candles[i + 1];
  if (c.low > a.high) return { side: "bullish", low: a.high, high: c.low, start: a.time };
  if (c.high < a.low) return { side: "bearish", low: c.high, high: a.low, start: a.time };
  return null;
}

function zone({ id, name, color, label, extendRight = true, assist = null, help, guide, sides = null, shortcut }) {
  registerTool({
    id, name, group: "structure", section: "Zones (manual)", anchors: 2, help, guide, shortcut,
    icon: `<rect x="4" y="8" width="20" height="12" rx="1" fill="currentColor" fill-opacity=".25"/><path d="M4 8h20M4 20h20"/>`,
    caps: { fill: true, text: true, extend: true },
    style: { color, width: 1, fill: true, fillOpacity: 0.18 },
    settings: { extendRight, text: label, side: sides ? sides[0] : null },
    bounded: (d) => !d.settings.extendRight,
    assist,
    fields: sides ? () => [
      { key: "settings.side", type: "select", label: "Type", options: sides.map((s) => [s, s[0].toUpperCase() + s.slice(1)]) },
      { key: "settings.text", type: "text", label: "Label" },
      { key: "settings.extendRight", type: "checkbox", label: "Extend into the future" },
    ] : null,
    draw(ctx, d, g) {
      const [a, b0] = g.pts;
      if (!a || !b0) return;
      const col = d.settings.side === "bearish" ? DOWN : d.settings.side === "bullish" ? UP : d.style.color;
      const b = d.settings.extendRight ? { x: Math.max(g.box.width, a.x, b0.x), y: b0.y } : b0;
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      if (d.style.fill) { ctx.fillStyle = withAlpha(col, d.style.fillOpacity ?? 0.18); ctx.fillRect(x, y, w, h); }
      stroke(ctx, { ...d.style, color: col });
      ctx.strokeRect(x, y, w, h);
      const side = d.settings.side ? `${d.settings.side[0].toUpperCase()}${d.settings.side.slice(1)} ` : "";
      const text = `${side}${d.settings.text || name} (manual)`;
      labelBox(ctx, [text], Math.max(x, 0) + 4, y + 3, { color: "#fff", bg: withAlpha(col, 0.85), size: 10.5, weight: 600, pad: 3 });
    },
    hit(d, g, x, y, tol) {
      const [a, b0] = g.pts;
      if (!a || !b0) return false;
      const b = d.settings.extendRight ? { x: Math.max(g.box.width, a.x, b0.x), y: b0.y } : b0;
      return nearRect(x, y, a, b, tol);
    },
    handles(d, g) {
      const [a, b] = g.pts;
      if (!a || !b) return g.pts.filter(Boolean).map((p, i) => ({ ...p, set: { t: i, p: i } }));
      return [{ ...a, set: { t: 0, p: 0 } }, { ...b, set: { t: 1, p: 1 } }, { x: a.x, y: b.y, set: { t: 0, p: 1 } }, { x: b.x, y: a.y, set: { t: 1, p: 0 } }];
    },
  });
}

zone({
  id: "fvg", name: "Fair value gap", color: NEUTRAL, label: "FVG", sides: ["bullish", "bearish"], shortcut: { code: "KeyG", alt: true },
  help: "Click the middle candle of a three-candle gap and the zone fills itself in, or draw the box yourself with two clicks.",
  // Assist: a first click on the middle candle of a closed three-candle gap completes the zone.
  assist(anchor, ctx) {
    const i = ctx.barIndex(anchor.t);
    const gap = i === null ? null : fairValueGap(ctx.candles, i, ctx.closedCount);
    if (!gap) return null;
    return { anchors: [{ t: gap.start, p: gap.high }, { t: ctx.shiftBars(gap.start, 12), p: gap.low }], settings: { side: gap.side } };
  },
  guide: {
    what: "A price area that a fast move skipped: between the first and third candle of three, nothing traded.",
    why: "Some traders watch whether price comes back to fill such gaps.",
    how: "Click the big middle candle of the move. If the first and third candles don't overlap, the gap is marked for you.",
    mistake: "Marking every tiny gap. Most are noise; a gap is only interesting in context.",
  },
});
zone({ id: "orderBlock", name: "Order block", color: NEUTRAL, label: "Order block", sides: ["bullish", "bearish"],
  help: "Your mark of the last opposite candle before a strong move. It is your reading, not proof of institutional orders." });
zone({ id: "supplyZone", name: "Supply zone", color: DOWN, label: "Supply", help: "An area where selling took over before. Extends into the future." });
zone({ id: "demandZone", name: "Demand zone", color: UP, label: "Demand", help: "An area where buying took over before. Extends into the future." });
zone({ id: "liquidityZone", name: "Liquidity zone", color: LIQ, label: "Liquidity", help: "Where you think many stop orders may be resting." });
