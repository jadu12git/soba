// Notes and labels: note, callout, comment, price label, price note, flag, arrow marker and a note
// pinned to the screen. Double-click any of them (or use "Edit text" on the bar above it) to type.
//
// All but the pinned note are tied to a time and price, so they move with the chart. The pinned
// note stays at the same spot on screen whatever you scroll to: useful for a reminder like
// "Only trade with the trend today".

import { C } from "../theme.js";
import { registerTool, stroke, line, labelBox, withAlpha, arrowHead } from "./registry.js";
import { distToSegment } from "./geometry.js";

const FONT = (size, weight) => `${weight} ${size}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
const lines = (d, fallback = " ") => String(d.settings.text || fallback).split("\n");
const inBox = (b, x, y, tol) => !!b && x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
const hitBox = (d, g, x, y, tol, api) => inBox(api.boxes.get(d.id), x, y, tol);

const TEXT_CAPS = { text: true, fontSize: true, noLine: true };
const base = { group: "text", section: "Notes and labels", editable: true, bounded: () => true, caps: TEXT_CAPS };

/** A text box drawn with the drawing's colors; returns its box. */
function textBox(ctx, d, x, y, opts = {}) {
  const size = d.style.fontSize ?? 13;
  return labelBox(ctx, lines(d, opts.fallback), x, y, {
    color: opts.color ?? C.tx0, bg: opts.bg ?? withAlpha(C.bg2, 0.94), border: opts.border ?? d.style.color,
    size, weight: d.style.bold ? 700 : 500, pad: 6, align: opts.align ?? "left", clampWidth: opts.clampWidth ?? 0,
  });
}

function rounded(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

registerTool({
  ...base, id: "note", name: "Note", anchors: 1,
  icon: '<path d="M6 4h12l4 4v16H6z"/><path d="M18 4v4h4M9 12h10M9 16h10M9 20h6"/>',
  style: { color: "#ff7a1a", fontSize: 13 }, settings: { text: "Note" },
  help: "A note pinned to a candle: a marker on the price, with your text beside it.",
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    ctx.save(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fillStyle = d.style.color; ctx.fill();
    stroke(ctx, { color: d.style.color, width: 1, dash: "solid" }); line(ctx, p, { x: p.x + 12, y: p.y - 12 });
    ctx.restore();
    api.boxes.set(d.id, textBox(ctx, d, p.x + 12, p.y - 12 - (d.style.fontSize ?? 13) - 12, { clampWidth: g.box.width }));
  },
  hit(d, g, x, y, tol, api) { const p = g.pts[0]; return hitBox(d, g, x, y, tol, api) || (!!p && Math.hypot(x - p.x, y - p.y) <= 6 + tol); },
  handles: () => [],
});

registerTool({
  ...base, id: "callout", name: "Callout", anchors: 2,
  icon: '<rect x="10" y="4" width="15" height="11" rx="2"/><path d="M13 15 4 24"/>',
  style: { color: "#ff7a1a", fontSize: 13 }, settings: { text: "Callout" },
  help: "Click the price you're pointing at, then where the text box goes.",
  draw(ctx, d, g, api) {
    const [a, b] = g.pts;
    if (!a) return;
    if (!b) { ctx.beginPath(); ctx.arc(a.x, a.y, 3, 0, Math.PI * 2); ctx.fillStyle = d.style.color; ctx.fill(); return; }
    ctx.font = FONT(d.style.fontSize ?? 13, d.style.bold ? 700 : 500);
    const box = textBox(ctx, d, b.x, b.y, { bg: withAlpha(d.style.color, 0.18), border: d.style.color });
    // A pointer from the nearest point of the box to the price.
    const cx = Math.max(box.x, Math.min(a.x, box.x + box.w)), cy = Math.max(box.y, Math.min(a.y, box.y + box.h));
    stroke(ctx, { color: d.style.color, width: 1.5, dash: "solid" });
    line(ctx, { x: cx, y: cy }, a);
    arrowHead(ctx, { x: cx, y: cy }, a, 8);
    api.boxes.set(d.id, box);
  },
  hit(d, g, x, y, tol, api) {
    const [a] = g.pts, b = api.boxes.get(d.id);
    if (inBox(b, x, y, tol)) return true;
    if (!a || !b) return false;
    const c = { x: Math.max(b.x, Math.min(a.x, b.x + b.w)), y: Math.max(b.y, Math.min(a.y, b.y + b.h)) };
    return distToSegment(x, y, c, a) <= tol;
  },
  handles: (d, g) => (g.pts[0] ? [{ ...g.pts[0], set: { t: 0, p: 0 } }] : []),
});

registerTool({
  ...base, id: "comment", name: "Comment", anchors: 1,
  icon: '<path d="M5 6h18v12H12l-5 4v-4H5z"/>',
  style: { color: "#6ea8ff", fontSize: 13 }, settings: { text: "Comment" },
  help: "A speech bubble pointing at a candle.",
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    const size = d.style.fontSize ?? 13;
    ctx.font = FONT(size, d.style.bold ? 700 : 500);
    const ls = lines(d), lh = Math.round(size * 1.35), pad = 7;
    const w = Math.max(...ls.map((s) => ctx.measureText(s).width)) + pad * 2, h = ls.length * lh + pad * 2 - (lh - size) / 2;
    const left = Math.max(2, Math.min(g.box.width - w - 2, p.x - 14)), top = p.y - h - 12;
    ctx.save(); ctx.setLineDash([]);
    rounded(ctx, left, top, w, h, 8);
    ctx.fillStyle = withAlpha(d.style.color, 0.22); ctx.fill();
    ctx.strokeStyle = d.style.color; ctx.lineWidth = 1.2; ctx.stroke();
    // The tail.
    ctx.beginPath(); ctx.moveTo(p.x - 5, top + h); ctx.lineTo(p.x, p.y); ctx.lineTo(p.x + 5, top + h);
    ctx.fillStyle = d.style.color; ctx.fill();
    ctx.fillStyle = C.tx0; ctx.textBaseline = "top";
    ls.forEach((s, i) => ctx.fillText(s, left + pad, top + pad + i * lh));
    ctx.restore();
    api.boxes.set(d.id, { x: left, y: top, w, h });
  },
  hit: hitBox,
  handles: () => [],
});

registerTool({
  id: "priceLabel", name: "Price label", group: "text", section: "Notes and labels", anchors: 1, bounded: () => true,
  icon: '<path d="M4 14l5-6h15v12H9z"/><path d="M12 14h8"/>',
  caps: { noLine: true }, style: { color: "#ff7a1a" },
  help: "Shows the exact price where you click, and keeps it there.",
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    const text = api.fmtPrice(d.anchors[0].p);
    ctx.save(); ctx.setLineDash([]);
    ctx.font = FONT(12, 600);
    const w = ctx.measureText(text).width + 14, h = 20, x = p.x + 8;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(x, p.y - h / 2); ctx.lineTo(x + w, p.y - h / 2); ctx.lineTo(x + w, p.y + h / 2); ctx.lineTo(x, p.y + h / 2); ctx.closePath();
    ctx.fillStyle = d.style.color; ctx.fill();
    ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(text, x + 7, p.y + 0.5);
    ctx.restore();
    api.boxes.set(d.id, { x: p.x, y: p.y - h / 2, w: w + 8, h });
  },
  hit: hitBox,
  handles: () => [],
  timeLabels: false,
});

registerTool({
  ...base, id: "priceNote", name: "Price note", anchors: 2,
  icon: '<circle cx="5" cy="21" r="2"/><path d="M6.5 19.5 13 13"/><rect x="12" y="5" width="13" height="8" rx="2"/>',
  style: { color: "#ff7a1a", fontSize: 12 }, settings: { text: "" },
  help: "Click a price, then where the note goes: it shows that price, plus your text.",
  draw(ctx, d, g, api) {
    const [a, b] = g.pts;
    if (!a) return;
    ctx.save(); ctx.setLineDash([]); ctx.beginPath(); ctx.arc(a.x, a.y, 3.5, 0, Math.PI * 2); ctx.fillStyle = d.style.color; ctx.fill(); ctx.restore();
    if (!b) return;
    stroke(ctx, { color: d.style.color, width: 1, dash: "dashed" });
    line(ctx, a, b);
    const price = api.fmtPrice(d.anchors[0].p);
    const text = d.settings.text ? `${price}\n${d.settings.text}` : price;
    api.boxes.set(d.id, textBox(ctx, { ...d, settings: { text } }, b.x, b.y - 10, { bg: withAlpha(d.style.color, 0.9), color: "#fff", border: null }));
  },
  hit(d, g, x, y, tol, api) {
    const [a, b] = g.pts;
    return hitBox(d, g, x, y, tol, api) || (!!a && !!b && distToSegment(x, y, a, b) <= tol);
  },
  handles: (d, g) => g.pts.filter(Boolean).map((p, i) => ({ ...p, set: { t: i, p: i } })),
});

registerTool({
  ...base, id: "flagMark", name: "Flag", anchors: 1,
  icon: '<path d="M7 25V4M7 5h14l-3 4.5 3 4.5H7"/>',
  style: { color: "#ff7a1a", fontSize: 12 }, settings: { text: "" },
  help: "A flag planted on a candle, with an optional label.",
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    const h = 22, top = p.y - 34;
    ctx.save(); ctx.setLineDash([]);
    stroke(ctx, { color: d.style.color, width: 1.5, dash: "solid" }); line(ctx, p, { x: p.x, y: top });
    ctx.beginPath(); ctx.moveTo(p.x, top); ctx.lineTo(p.x + 18, top); ctx.lineTo(p.x + 14, top + h / 4); ctx.lineTo(p.x + 18, top + h / 2); ctx.lineTo(p.x, top + h / 2); ctx.closePath();
    ctx.fillStyle = d.style.color; ctx.fill();
    ctx.restore();
    let box = { x: p.x - 2, y: top, w: 22, h: p.y - top };
    if (d.settings.text) {
      const t = textBox(ctx, d, p.x + 22, top - 2, { border: null, bg: withAlpha(C.bg2, 0.85), color: d.style.color });
      box = { x: box.x, y: Math.min(box.y, t.y), w: t.x + t.w - box.x, h: Math.max(box.h, t.h) };
    }
    api.boxes.set(d.id, box);
  },
  hit: hitBox,
  handles: () => [],
});

registerTool({
  ...base, id: "arrowMarker", name: "Arrow marker", anchors: 1,
  icon: '<path d="M14 24V8M8 14l6-6 6 6"/>',
  caps: { text: true, noLine: true }, style: { color: "#26a69a", fontSize: 12 }, settings: { text: "", dir: "up" },
  help: "An arrow pointing at a price from below (up) or above (down), with an optional label.",
  fields: () => [
    { key: "settings.dir", type: "select", label: "Direction", options: [["up", "Up (points up at the price)"], ["down", "Down (points down at the price)"]] },
    { key: "settings.text", type: "text", label: "Label" },
  ],
  draw(ctx, d, g, api) {
    const p = g.pts[0];
    if (!p) return;
    const up = d.settings.dir !== "down", len = 30, tail = { x: p.x, y: p.y + (up ? len : -len) };
    stroke(ctx, { color: d.style.color, width: 2.5, dash: "solid" });
    line(ctx, tail, { x: p.x, y: p.y + (up ? 6 : -6) });
    arrowHead(ctx, tail, p, 11);
    let box = { x: p.x - 7, y: Math.min(p.y, tail.y), w: 14, h: len };
    if (d.settings.text) {
      ctx.font = FONT(d.style.fontSize ?? 12, 600);
      const t = textBox(ctx, d, p.x, up ? tail.y + 3 : tail.y - (d.style.fontSize ?? 12) - 15, { align: "center", border: null, bg: "rgba(0,0,0,0)", color: d.style.color });
      box = { x: Math.min(box.x, t.x), y: Math.min(box.y, t.y), w: Math.max(box.x + box.w, t.x + t.w) - Math.min(box.x, t.x), h: Math.max(box.y + box.h, t.y + t.h) - Math.min(box.y, t.y) };
    }
    api.boxes.set(d.id, box);
  },
  hit: hitBox,
  handles: () => [],
});

// ---- a note fixed to the screen -------------------------------------------------------------------
// Its position is a fraction of the chart's width and height (settings.sx, settings.sy), so it
// stays put while you scroll and zoom. Its anchor (where you clicked) is kept but not used to draw.

const clamp01 = (v) => Math.max(0, Math.min(0.98, v));

registerTool({
  ...base, id: "screenNote", name: "Pinned note (fixed to screen)", anchors: 1,
  icon: '<rect x="5" y="5" width="18" height="18" rx="2"/><path d="M9 11h10M9 15h7"/><circle cx="20" cy="8" r="2.2" fill="currentColor"/>',
  style: { color: "#f5b942", fontSize: 13 }, settings: { text: "Pinned note", sx: 0.05, sy: 0.08 },
  help: "A note that stays at the same spot on screen while you scroll and zoom. Drag it to move it.",
  priceLabels: false, timeLabels: false,
  init(d, prefs, ctx) {
    const q = ctx?.toPx(d.anchors[0]), b = ctx?.box;
    if (!q || !b?.width) return d;
    return { ...d, settings: { ...d.settings, sx: clamp01(q.x / b.width), sy: clamp01(q.y / b.height) } };
  },
  moveBy(d, dx, dy, box) {
    if (!box?.width) return d;
    return { ...d, settings: { ...d.settings, sx: clamp01(d.settings.sx + dx / box.width), sy: clamp01(d.settings.sy + dy / box.height) } };
  },
  draw(ctx, d, g, api) {
    const x = (d.settings.sx ?? 0.05) * g.box.width, y = (d.settings.sy ?? 0.08) * g.box.height;
    const b = textBox(ctx, d, x, y, { bg: withAlpha(d.style.color, 0.16), border: d.style.color, clampWidth: g.box.width });
    // A pin in the corner says "this one doesn't move with the chart".
    ctx.save(); ctx.setLineDash([]); ctx.beginPath(); ctx.arc(b.x + b.w, b.y, 3.5, 0, Math.PI * 2); ctx.fillStyle = d.style.color; ctx.fill(); ctx.restore();
    api.boxes.set(d.id, b);
  },
  hit: hitBox,
  handles: () => [],
});
