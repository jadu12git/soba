// Shapes, text and symbols: rectangle, text note and chart symbols.

import { C, onChart } from "../theme.js";
import { registerTool, stroke, withAlpha, labelBox } from "./registry.js";
import { nearRect, distToRectEdge } from "./geometry.js";
import { getSymbol } from "./symbols.js";

registerTool({
  id: "rectangle", name: "Rectangle", group: "shapes", section: "Shapes", anchors: 2,
  icon: '<rect x="4" y="7" width="20" height="14" rx="1"/><circle cx="4" cy="7" r="2"/><circle cx="24" cy="21" r="2"/>',
  shortcut: { code: "KeyB", alt: true },
  caps: { fill: true, text: true, extend: true },
  style: { width: 1, fill: true, fillOpacity: 0.15 },
  settings: { extendRight: false, text: "" },
  bounded: (d) => !d.settings.extendRight,
  draw(ctx, d, g) {
    const [a, b0] = g.pts;
    if (!a || !b0) return;
    const b = d.settings.extendRight ? { x: Math.max(g.box.width, a.x, b0.x), y: b0.y } : b0;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (d.style.fill) { ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.15); ctx.fillRect(x, y, w, h); }
    stroke(ctx, d.style);
    ctx.strokeRect(x, y, w, h);
    if (d.settings.text) labelBox(ctx, [d.settings.text], x + 4, y + 4, { color: d.style.color, bg: withAlpha(C.chartBg, 0.6), size: 12 });
  },
  hit(d, g, x, y, tol) {
    const [a, b0] = g.pts;
    if (!a || !b0) return false;
    const b = d.settings.extendRight ? { x: Math.max(g.box.width, a.x, b0.x), y: b0.y } : b0;
    if (d.style.fill) return nearRect(x, y, a, b, tol);
    return distToRectEdge(x, y, a, b) <= tol;
  },
  handles(d, g) {
    // The two corners you placed, plus the other two corners. `set` says which anchor's time (t)
    // and which anchor's price (p) a handle moves: the corner at (anchor 0's time, anchor 1's
    // price) moves anchor 0's time and anchor 1's price.
    const [a, b] = g.pts;
    if (!a || !b) return g.pts.map((p, i) => ({ ...p, set: { t: i, p: i } }));
    return [
      { ...a, set: { t: 0, p: 0 } }, { ...b, set: { t: 1, p: 1 } },
      { x: a.x, y: b.y, set: { t: 0, p: 1 } }, { x: b.x, y: a.y, set: { t: 1, p: 0 } },
    ];
  },
  guide: {
    what: "A box between two corners: a price range over a stretch of time.",
    why: "Marks consolidation, support or resistance zones, supply and demand, or gaps.",
    how: "Click one corner, then the opposite corner. Turn on 'Extend right' to project the zone forward.",
    mistake: "Making zones so tall they cover everything. A useful zone is tight around where price actually reacted.",
  },
});

// A trade plan badge ("BUY", "STOP"...): hollow and dashed, so it can never be mistaken for a
// filled trade marker.
function planBadge(ctx, sym, p, size, color) {
  ctx.save();
  const fs = Math.round(size * 0.46);
  ctx.font = `700 ${fs}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
  const w = ctx.measureText(sym.label).width + fs * 1.2, h = fs * 1.75;
  const x = p.x - w / 2, y = p.y - h / 2;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, 4) : ctx.rect(x, y, w, h);
  ctx.fillStyle = withAlpha(color, 0.12); ctx.fill();
  ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = color; ctx.stroke();
  ctx.fillStyle = color; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(sym.label, p.x, p.y + 0.5);
  ctx.restore();
  return { x, y, w, h };
}

const FONT = (size, weight) => `${weight} ${size}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;

registerTool({
  id: "text", name: "Text", group: "text", section: "Text", anchors: 1,
  icon: '<path d="M6 7V5h16v2M14 5v18M10 23h8"/>',
  shortcut: { code: "KeyN", alt: true },
  caps: { text: true, background: true, fontSize: true },
  style: { color: "#e6e8eb", fontSize: 14, bold: false, background: "", border: "" },
  settings: { text: "Text" },
  bounded: () => true,
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    const lines = String(d.settings.text || " ").split("\n");
    const size = d.style.fontSize ?? 14, weight = d.style.bold ? 700 : 500;
    ctx.font = FONT(size, weight);
    const box = labelBox(ctx, lines, p.x, p.y, {
      color: d.style.background ? d.style.color : onChart(d.style.color), bg: d.style.background || "rgba(0,0,0,0)", border: d.style.border || null, size, weight, pad: 4,
    });
    api.boxes.set(d.id, box);
  },
  hit(d, g, x, y, tol, api) {
    const b = api.boxes.get(d.id);
    return !!b && x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
  },
  editable: true,
});

registerTool({
  id: "symbol", name: "Symbol", group: "symbols", anchors: 1,
  icon: '<path d="M14 3l3 6.6 7.2.8-5.4 4.9 1.5 7.1L14 18.8l-6.3 3.6 1.5-7.1-5.4-4.9 7.2-.8z"/>',
  caps: { text: true, size: true },
  style: { size: 24 },
  settings: { symbol: "arrowUp", text: "" },
  bounded: () => true,
  // New symbols take the symbol's own color (green up arrow, red stop...) unless you saved a default.
  init(d, prefs) {
    const sym = getSymbol(d.settings.symbol);
    return sym && !prefs?.styles?.symbol?.color ? { ...d, style: { ...d.style, color: sym.color } } : d;
  },
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    const sym = getSymbol(d.settings.symbol);
    if (!p || !sym) return;
    const size = d.style.size ?? 24, k = size / 24;
    if (sym.label) { api.boxes.set(d.id, planBadge(ctx, sym, p, size, d.style.color)); if (d.settings.text) labelBox(ctx, [d.settings.text], p.x, p.y + size / 2 + 3, { color: C.tx0, size: 11, align: "center" }); return; }
    ctx.save();
    ctx.translate(p.x - size / 2, p.y - size / 2);
    ctx.scale(k, k);
    const path = new Path2D(sym.path);
    ctx.setLineDash([]);
    if (sym.filled) { ctx.fillStyle = d.style.color; ctx.fill(path, "evenodd"); }
    else { ctx.strokeStyle = d.style.color; ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(path); }
    ctx.restore();
    api.boxes.set(d.id, { x: p.x - size / 2, y: p.y - size / 2, w: size, h: size });
    if (d.settings.text) labelBox(ctx, [d.settings.text], p.x, p.y + size / 2 + 3, { color: C.tx0, size: 11, align: "center" });
  },
  hit(d, g, x, y, tol, api) {
    const b = api.boxes.get(d.id);
    return !!b && x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
  },
  handles: () => [],   // a symbol is moved by dragging it, not by a handle
});
