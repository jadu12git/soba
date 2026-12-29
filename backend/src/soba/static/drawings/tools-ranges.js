// Price range, date range and date-and-price range: measurements you keep on the chart.

import { num } from "../format.js";
import { registerTool, labelBox, withAlpha, arrowHead } from "./registry.js";
import { nearRect } from "./geometry.js";
import { rulerText } from "./tools-modes.js";
import { measure, formatDuration, signed } from "./geometry.js";

const BLUE = "#3b82f6";
const ICON = {
  priceRange: '<path d="M6 5h16M6 23h16"/><path d="M14 7v14M11 10l3-3 3 3M11 18l3 3 3-3"/>',
  dateRange: '<path d="M5 6v16M23 6v16"/><path d="M7 14h14M10 11l-3 3 3 3M18 11l3 3-3 3"/>',
  datePriceRange: '<rect x="5" y="5" width="18" height="18" rx="1" fill="currentColor" fill-opacity=".2"/><path d="M14 7v14M7 14h14"/>',
};

function rangeLines(kind, d, api) {
  const [a, b] = d.anchors;
  const m = measure(a, b, api.tick, api.candles);
  if (kind === "price") return [`${signed(m.change, api.precision)} (${signed(m.percent, 2)}%)`, `${signed(m.ticks, 0)} ticks`];
  if (kind === "date") {
    const out = [`${m.bars ?? "?"} bars, ${formatDuration(m.seconds)} simulated`, `${api.fmtTime(Math.min(a.t, b.t))} to ${api.fmtTime(Math.max(a.t, b.t))}`];
    if (m.volume !== null) out.push(`Volume ${num(Math.round(m.volume))} (simulated)`);
    return out;
  }
  return rulerText(a, b, api);
}

function range(id, name, kind, shortcut) {
  registerTool({
    id, name, group: "positions", icon: ICON[id], anchors: 2, shortcut,
    caps: { fill: true },
    style: { color: BLUE, width: 1, fill: true, fillOpacity: 0.15 },
    bounded: () => true,
    draw(ctx, d, g, api) {
      const [a, b] = g.pts;
      if (!a || !b) return;
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
      const up = d.anchors[1].p >= d.anchors[0].p;
      const color = kind === "date" ? d.style.color : up ? d.style.color : "#ef5350";
      if (d.style.fill) { ctx.fillStyle = withAlpha(color, d.style.fillOpacity ?? 0.15); ctx.fillRect(x1, y1, x2 - x1, y2 - y1); }
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([]);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      if (kind !== "date") { ctx.beginPath(); ctx.moveTo(mx, a.y); ctx.lineTo(mx, b.y); ctx.stroke(); arrowHead(ctx, { x: mx, y: a.y }, { x: mx, y: b.y }, 8); }
      if (kind !== "price") { ctx.beginPath(); ctx.moveTo(a.x, my); ctx.lineTo(b.x, my); ctx.stroke(); arrowHead(ctx, { x: a.x, y: my }, { x: b.x, y: my }, 8); }
      const lines = rangeLines(kind, d, api);
      const below = b.y >= a.y;
      labelBox(ctx, lines, mx, below ? y2 + 6 : y1 - 10 - lines.length * 15, { bg: color, color: "#fff", align: "center", size: 11.5, weight: 600, clampWidth: g.box.width });
    },
    hit(d, g, x, y, tol) {
      const [a, b] = g.pts;
      return !!a && !!b && nearRect(x, y, a, b, tol);
    },
  });
}

range("priceRange", "Price range", "price");
range("dateRange", "Date range", "date");
range("datePriceRange", "Date and price range", "both", { code: "KeyD", alt: true, shift: true });
