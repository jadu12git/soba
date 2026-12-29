// Cursor modes and temporary tools. These are in the registry so the toolbar can show them, but
// they never create saved drawings:
//   kind "cursor"     how the pointer behaves (crosshair, dot, arrow, eraser)
//   kind "transient"  a temporary measurement or zoom box that disappears again

import { num } from "../format.js";
import { registerTool, labelBox, withAlpha } from "./registry.js";
import { measure, formatDuration, signed } from "./geometry.js";

const none = () => false;

registerTool({
  id: "cursor.cross", name: "Crosshair", group: "cursors", kind: "cursor", anchors: 0,
  icon: '<path d="M14 3v8M14 17v8M3 14h8M17 14h8"/>', shortcut: { code: "KeyK", alt: true },
  draw() {}, hit: none,
  help: "Lines follow the pointer and show the time, the price and the candle's open, high, low and close.",
});
registerTool({
  id: "cursor.dot", name: "Dot", group: "cursors", kind: "cursor", anchors: 0,
  icon: '<circle cx="14" cy="14" r="3" fill="currentColor"/>',
  draw() {}, hit: none,
  help: "A small dot instead of crosshair lines: less clutter, same readout.",
});
registerTool({
  id: "cursor.arrow", name: "Arrow", group: "cursors", kind: "cursor", anchors: 0,
  icon: '<path d="M8 4v18l5-5 3.5 7 3-1.5-3.5-7H23z" fill="currentColor" stroke-linejoin="round"/>',
  draw() {}, hit: none,
  help: "A normal pointer with no crosshair lines.",
});
registerTool({
  id: "cursor.eraser", name: "Eraser", group: "cursors", kind: "cursor", anchors: 0,
  icon: '<path d="M5 18 15 8l7 7-7 7H9z"/><path d="M10 13l7 7M12 22h12"/>',
  draw() {}, hit: none,
  help: "Click a drawing to delete it. Only your drawings: indicators and the market are never touched.",
});

// ---- ruler ---------------------------------------------------------------------------------------
/** The lines of text the ruler shows between anchors a and b. */
export function rulerText(a, b, api) {
  const m = measure(a, b, api.tick, api.candles);
  const lines = [
    `${signed(m.change, api.precision)} (${signed(m.percent, 2)}%), ${signed(m.ticks, 0)} ticks`,
    `${m.bars ?? "?"} bars, ${formatDuration(m.seconds)} simulated`,
  ];
  if (m.volume !== null) lines.push(`Volume ${num(Math.round(m.volume))} (simulated)`);
  return lines;
}

registerTool({
  id: "ruler", name: "Ruler", group: "measure", kind: "transient", anchors: 2,
  icon: '<path d="M3 19 19 3l6 6L9 25z"/><path d="M8 14l2 2M11 11l3 3M14 8l2 2M17 5l3 3"/>',
  shortcut: { code: "KeyM", alt: true },
  help: "Click a start and an end point to measure. It disappears on your next click or Esc. Shift+click on the chart also starts a ruler.",
  draw(ctx, d, g, api) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    const up = d.anchors[1].p >= d.anchors[0].p;
    const color = up ? "#3b82f6" : "#ef5350";
    ctx.fillStyle = withAlpha(color, 0.18);
    ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([]);
    // Arrows along the middle, horizontally and vertically, like a tape measure.
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    ctx.beginPath(); ctx.moveTo(a.x, my); ctx.lineTo(b.x, my); ctx.moveTo(mx, a.y); ctx.lineTo(mx, b.y); ctx.stroke();
    const lines = rulerText(d.anchors[0], d.anchors[1], api);
    const below = b.y >= a.y;
    labelBox(ctx, lines, mx, below ? Math.max(a.y, b.y) + 8 : Math.min(a.y, b.y) - 12 - lines.length * 15, { bg: color, color: "#fff", align: "center", size: 11.5, weight: 600, clampWidth: g.box.width });
  },
  hit: none,
});

registerTool({
  id: "zoomIn", name: "Zoom in on an area", group: "zoom", kind: "transient", anchors: 2,
  icon: '<circle cx="12" cy="12" r="7"/><path d="M17 17l7 7M9 12h6M12 9v6"/>',
  help: "Drag (or click twice) across the candles you want to fill the screen. Reset view (Alt+R) zooms back out.",
  draw(ctx, d, g) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    ctx.fillStyle = "rgba(255,122,26,.12)";
    ctx.fillRect(Math.min(a.x, b.x), 0, Math.abs(b.x - a.x), g.box.height);
    ctx.strokeStyle = "rgba(255,122,26,.7)"; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.strokeRect(Math.min(a.x, b.x), 0, Math.abs(b.x - a.x), g.box.height);
  },
  hit: none,
});
