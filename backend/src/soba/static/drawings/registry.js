// Drawing tool registry: the list of tools, the groups the left toolbar shows them in, and the
// shared drawing helpers every tool uses.
//
// A tool is a plain object. The interaction code (controller.js) and the renderer (layer.js) only
// ever talk to tools through these fields, so a new tool is one new object, nothing else changes:
//
//   id          "trendLine"                      saved in each drawing as its `type`
//   name        "Trend line"                     shown in menus and tooltips
//   group       "lines"                          which toolbar group it lives in (GROUPS below)
//   icon        '<path d="…"/>'                  SVG markup inside a 28x28 viewBox
//   anchors     2                                how many clicks place it (1 = single click)
//   shortcut    { code: "KeyT", alt: true }      optional keyboard shortcut (e.code, see shortcuts in index.js)
//   style       { color, width, dash, … }        default look (the user can change it per drawing)
//   settings    { extendRight: false, … }        default tool options
//   caps        { fill, text, extend, stats }    which controls the context toolbar offers
//   chartKinds  ["time"]                         chart kinds it can be shown on (see coords.js)
//   draw(ctx, d, g, api)                         paint it; g.pts are the anchors in pixels
//   hit(d, g, x, y, tol, api)                    is the pointer on it? -> true / false
//   axis(d, api)                                 optional { price: [...], time: [...] } axis labels
//   guide       { what, why, how, mistake }      optional beginner guidance (Learning Assist, later stage)
//   section     "Reversal"                       optional heading the tool sits under in its group's menu
//   anchors     0 + minAnchors: n                any number of clicks; Enter or a double-click finishes
//   freehand    true                             press and drag to draw (brush, highlighter)
//   assist(a, ctx)                               optional: the first click may complete the drawing
//   moveBy(d, dx, dy, box)                       optional: how a drag moves it (screen-anchored notes)
//
// No DOM here except the canvas context handed to draw(), so geometry stays testable.

import { C, onChart } from "../theme.js";
import { distToSegment, extendSegment } from "./geometry.js";

export const ORANGE = "#ff7a1a";

// Toolbar groups, top to bottom. Only groups that have working tools appear: later stages add
// fib, patterns, positions, brushes... to this list as they are built (no empty placeholders).
export const GROUPS = [
  { id: "cursors", name: "Cursors" },
  { id: "lines", name: "Lines" },
  { id: "fib", name: "Fibonacci and Gann" },
  { id: "structure", name: "Market structure" },
  { id: "patterns", name: "Patterns" },
  { id: "positions", name: "Positions and ranges" },
  { id: "shapes", name: "Shapes" },
  { id: "text", name: "Text and notes" },
  { id: "symbols", name: "Symbols and markers" },
  { id: "measure", name: "Measure" },
  { id: "zoom", name: "Zoom" },
];

const TOOLS = new Map();

export function registerTool(tool) {
  const missing = ["id", "name", "group", "icon", "draw", "hit"].filter((k) => tool[k] === undefined);
  if (missing.length) throw new Error(`drawing tool ${tool.id ?? "?"} is missing ${missing.join(", ")}`);
  if (TOOLS.has(tool.id)) throw new Error(`drawing tool ${tool.id} registered twice`);
  if (!GROUPS.some((g) => g.id === tool.group)) throw new Error(`drawing tool ${tool.id}: unknown group ${tool.group}`);
  TOOLS.set(tool.id, {
    anchors: 2, style: {}, settings: {}, caps: {}, chartKinds: ["time"], ...tool,
    style: { color: ORANGE, width: 2, dash: "solid", ...(tool.style ?? {}) },
  });
  return TOOLS.get(tool.id);
}

export const getTool = (id) => TOOLS.get(id) ?? null;
export const allTools = () => [...TOOLS.values()];
export const toolsInGroup = (group) => allTools().filter((t) => t.group === group);

// ---- shared drawing helpers --------------------------------------------------------------------

export const DASHES = { solid: [], dashed: [6, 4], dotted: [1.5, 3] };

/** Set stroke color, width and dash pattern from a drawing's style. */
export function stroke(ctx, style, widthBoost = 0) {
  ctx.strokeStyle = onChart(style.color);
  ctx.lineWidth = (style.width ?? 2) + widthBoost;
  ctx.setLineDash(DASHES[style.dash] ?? []);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
}

/** "#ff7a1a" + 0.2 -> "rgba(255,122,26,0.2)" */
export function withAlpha(hex, alpha) {
  const h = /^#([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!h) return hex;
  const n = parseInt(h[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function line(ctx, a, b) {
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
}

/** An arrowhead at `tip`, pointing away from `from`. */
export function arrowHead(ctx, from, tip, size) {
  const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(tip.x - size * Math.cos(ang - 0.45), tip.y - size * Math.sin(ang - 0.45));
  ctx.lineTo(tip.x - size * Math.cos(ang + 0.45), tip.y - size * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fillStyle = ctx.strokeStyle;
  ctx.fill();
  ctx.restore();
}

/**
 * A small rounded label box with one or more lines of text. Returns its box { x, y, w, h } so
 * tools can hit-test it. align: "left" | "center" | "right" relative to x.
 */
export function labelBox(ctx, lines, x, y, { color = C.tx0, bg = withAlpha(C.bg2, 0.92), border = null, size = 11, align = "left", weight = 500, pad = 5, clampWidth = 0 } = {}) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = `${weight} ${size}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
  const lh = Math.round(size * 1.35);
  const w = Math.max(...lines.map((s) => ctx.measureText(s).width)) + pad * 2;
  const h = lines.length * lh + pad * 2 - (lh - size) / 2;
  let left = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  // clampWidth: keep the whole label inside the pane (so the price scale never cuts it off).
  if (clampWidth) left = Math.max(2, Math.min(clampWidth - w - 2, left));
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(left, y, w, h, 4) : ctx.rect(left, y, w, h);
  ctx.fill();
  if (border) { ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke(); }
  ctx.fillStyle = color;
  ctx.textBaseline = "top";
  lines.forEach((s, i) => ctx.fillText(s, left + pad, y + pad + i * lh));
  ctx.restore();
  return { x: left, y, w, h };
}

/** Hit test for a (possibly extended) straight line between two pixel points. */
export function hitLine(a, b, x, y, tol, extendLeft = false, extendRight = false, box = null) {
  if (!a || !b) return false;
  const seg = extendLeft || extendRight ? extendSegment(a, b, extendLeft, extendRight, box) : [a, b];
  return !!seg && distToSegment(x, y, seg[0], seg[1]) <= tol;
}
