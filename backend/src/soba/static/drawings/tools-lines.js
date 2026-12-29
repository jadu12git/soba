// Line tools: trend line, ray, extended line, arrow line, horizontal line and ray, vertical line,
// cross line and parallel channel. See registry.js for what each field means.

import { C } from "../theme.js";
import { registerTool, stroke, line, arrowHead, labelBox, hitLine, withAlpha } from "./registry.js";
import { extendSegment, measure, formatDuration, signed, parallelChannel } from "./geometry.js";

const ICON = {
  trendLine: '<path d="M5 22 23 6"/><circle cx="5" cy="22" r="2"/><circle cx="23" cy="6" r="2"/>',
  ray: '<path d="M5 22 25 4"/><circle cx="5" cy="22" r="2"/><circle cx="13" cy="15" r="2"/>',
  extendedLine: '<path d="M2 25 26 3"/><circle cx="10" cy="18" r="2"/><circle cx="18" cy="11" r="2"/>',
  arrowLine: '<path d="M5 22 21 8"/><path d="M14 8h7v7"/>',
  horizontalLine: '<path d="M2 14h24"/><circle cx="14" cy="14" r="2"/>',
  horizontalRay: '<path d="M8 14h18"/><circle cx="8" cy="14" r="2"/>',
  verticalLine: '<path d="M14 2v24"/><circle cx="14" cy="14" r="2"/>',
  crossLine: '<path d="M2 14h24M14 2v24"/><circle cx="14" cy="14" r="2"/>',
  channel: '<path d="M3 19 19 5M9 25 25 11"/><path d="M6 22 22 8" stroke-dasharray="2 2.5" opacity=".6"/>',
};

/** "+12.5 (+0.26%), 125 ticks / 14 bars, 3h 20m": the trend line's stats label. */
export function lineStats(a, b, api) {
  const m = measure(a, b, api.tick, api.candles);
  const first = `${signed(m.change, api.precision)} (${signed(m.percent, 2)}%), ${signed(m.ticks, 0)} ticks`;
  const second = `${m.bars ?? "?"} bars, ${formatDuration(m.seconds)}`;
  return [first, second];
}

// Two-anchor lines differ only in how far they extend and whether they end in an arrow.
function straight(id, name, extra) {
  registerTool({
    id, name, group: "lines", icon: ICON[id], anchors: 2,
    caps: { extend: true, stats: true, arrow: true },
    bounded: (d) => !d.settings.extendLeft && !d.settings.extendRight,
    ...extra,
    settings: { extendLeft: false, extendRight: false, showStats: false, arrowEnd: false, ...(extra.settings ?? {}) },
    draw(ctx, d, g, api) {
      const [a, b] = g.pts;
      if (!a || !b) return;
      const s = d.settings;
      const seg = extendSegment(a, b, s.extendLeft, s.extendRight, g.box);
      if (!seg) return;
      stroke(ctx, d.style);
      line(ctx, seg[0], seg[1]);
      if (s.arrowEnd) arrowHead(ctx, a, b, 8 + (d.style.width ?? 2) * 2);
      if ((s.showStats || api.preview) && d.anchors.length >= 2) {
        const below = b.y >= a.y;
        labelBox(ctx, lineStats(d.anchors[0], d.anchors[1], api), b.x + 8, below ? b.y + 6 : b.y - 40, { size: 11 });
      }
    },
    hit(d, g, x, y, tol) {
      return hitLine(g.pts[0], g.pts[1], x, y, tol, d.settings.extendLeft, d.settings.extendRight, g.box);
    },
  });
}

straight("trendLine", "Trend line", {
  shortcut: { code: "KeyT", alt: true },
  guide: {
    what: "A straight line between two points you choose on the chart.",
    why: "Traders connect swing lows (in a rise) or swing highs (in a fall) to see a trend's slope and where price may react.",
    how: "Click a significant swing point, then a second one of the same kind.",
    mistake: "Forcing the line through unrelated wicks so it looks neat. Two clean, meaningful touches beat many forced ones.",
  },
});
straight("ray", "Ray", { settings: { extendRight: true } });
straight("extendedLine", "Extended line", { settings: { extendLeft: true, extendRight: true } });
straight("arrowLine", "Arrow", { settings: { arrowEnd: true } });

function axisPrice(d, api) { return { price: [{ p: d.anchors[0].p, color: d.style.color, text: api.fmtPrice(d.anchors[0].p) }] }; }
function axisTime(d, api) { return { time: [{ t: d.anchors[0].t, color: d.style.color, text: api.fmtTime(d.anchors[0].t) }] }; }

function textOnLine(ctx, d, x, y) {
  const txt = d.settings.text;
  if (!txt) return;
  labelBox(ctx, [txt], x, y - 22, { color: d.style.color, bg: withAlpha(C.chartBg, 0.75), size: 12 });
}

registerTool({
  id: "horizontalLine", name: "Horizontal line", group: "lines", icon: ICON.horizontalLine, anchors: 1, timeLabels: false,
  shortcut: { code: "KeyH", alt: true },
  caps: { text: true },
  settings: { text: "" },
  draw(ctx, d, g) {
    const p = g.pts[0];
    if (!p) return;
    stroke(ctx, d.style);
    line(ctx, { x: 0, y: p.y }, { x: g.box.width, y: p.y });
    textOnLine(ctx, d, 8, p.y);
  },
  hit: (d, g, x, y, tol) => !!g.pts[0] && Math.abs(y - g.pts[0].y) <= tol,
  axis: axisPrice,
  guide: {
    what: "A level across the whole chart at one price.",
    why: "Marks support, resistance, a liquidity level, or a planned entry or exit.",
    how: "Click once at the price you want to mark.",
    mistake: "Marking every small wick. Keep the levels where price clearly turned or paused more than once.",
  },
});

registerTool({
  id: "horizontalRay", name: "Horizontal ray", group: "lines", icon: ICON.horizontalRay, anchors: 1,
  caps: { text: true },
  settings: { text: "" },
  draw(ctx, d, g) {
    const p = g.pts[0];
    if (!p) return;
    stroke(ctx, d.style);
    line(ctx, p, { x: g.box.width, y: p.y });
    textOnLine(ctx, d, Math.max(4, p.x + 6), p.y);
  },
  hit: (d, g, x, y, tol) => !!g.pts[0] && x >= g.pts[0].x - tol && Math.abs(y - g.pts[0].y) <= tol,
  axis: axisPrice,
});

registerTool({
  id: "verticalLine", name: "Vertical line", group: "lines", icon: ICON.verticalLine, anchors: 1, priceLabels: false,
  shortcut: { code: "KeyV", alt: true },
  caps: {},
  draw(ctx, d, g) {
    const p = g.pts[0];
    if (!p) return;
    stroke(ctx, d.style);
    line(ctx, { x: p.x, y: 0 }, { x: p.x, y: g.box.height });
  },
  hit: (d, g, x, y, tol) => !!g.pts[0] && Math.abs(x - g.pts[0].x) <= tol,
  axis: axisTime,
});

registerTool({
  id: "crossLine", name: "Cross line", group: "lines", icon: ICON.crossLine, anchors: 1,
  shortcut: { code: "KeyC", alt: true, shift: true },
  caps: {},
  draw(ctx, d, g) {
    const p = g.pts[0];
    if (!p) return;
    stroke(ctx, d.style);
    line(ctx, { x: 0, y: p.y }, { x: g.box.width, y: p.y });
    line(ctx, { x: p.x, y: 0 }, { x: p.x, y: g.box.height });
  },
  hit: (d, g, x, y, tol) => !!g.pts[0] && (Math.abs(x - g.pts[0].x) <= tol || Math.abs(y - g.pts[0].y) <= tol),
  axis: (d, api) => ({ ...axisPrice(d, api), ...axisTime(d, api) }),
});

// ---- parallel channel ----------------------------------------------------------------------------
// Anchor 1 and 2 draw the first boundary; anchor 3 sets how far away (in price) the second one is.
// After placing, dragging anchor 3 changes only the width; dragging 1 or 2 tilts both lines.
registerTool({
  id: "parallelChannel", name: "Parallel channel", group: "lines", icon: ICON.channel, anchors: 3,
  shortcut: { code: "KeyP", alt: true, shift: true },
  caps: { fill: true, extend: true },
  style: { fill: true, fillOpacity: 0.12 },
  settings: { extendLeft: false, extendRight: false, showMiddle: true },
  /** Pixel points of the two boundaries and the middle line, or null while only 1 anchor exists. */
  geometry(d, g, api) {
    const [a, b] = g.pts;
    if (!a || !b) return null;
    if (d.anchors.length < 3) return { top: [a, b] };
    const ch = parallelChannel(d.anchors[0], d.anchors[1], d.anchors[2]);
    const conv = (q) => api.toPx(q);
    return { top: [a, b], bottom: [conv(ch.a2), conv(ch.b2)], mid: ch.mid.map(conv) };
  },
  draw(ctx, d, g, api) {
    const geo = this.geometry(d, g, api);
    if (!geo) return;
    const s = d.settings;
    const ext = (seg) => (seg[0] && seg[1] ? extendSegment(seg[0], seg[1], s.extendLeft, s.extendRight, g.box) : null);
    const top = ext(geo.top), bottom = geo.bottom ? ext(geo.bottom) : null;
    if (top && bottom && d.style.fill) {
      ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.12);
      ctx.beginPath();
      ctx.moveTo(top[0].x, top[0].y); ctx.lineTo(top[1].x, top[1].y);
      ctx.lineTo(bottom[1].x, bottom[1].y); ctx.lineTo(bottom[0].x, bottom[0].y);
      ctx.closePath(); ctx.fill();
    }
    stroke(ctx, d.style);
    if (top) line(ctx, top[0], top[1]);
    if (bottom) line(ctx, bottom[0], bottom[1]);
    if (geo.mid && s.showMiddle) {
      const mid = ext(geo.mid);
      if (mid) { stroke(ctx, { ...d.style, width: 1, dash: "dashed" }); line(ctx, mid[0], mid[1]); }
    }
  },
  hit(d, g, x, y, tol, api) {
    const geo = this.geometry(d, g, api);
    if (!geo) return false;
    const s = d.settings;
    const on = (seg) => seg[0] && seg[1] && hitLine(seg[0], seg[1], x, y, tol, s.extendLeft, s.extendRight, g.box);
    if (on(geo.top) || (geo.bottom && on(geo.bottom))) return true;
    if (!geo.bottom || !d.style.fill) return false;
    // Inside the filled band: between the two lines, within the anchors' x range.
    const [a, b] = geo.top, [a2] = geo.bottom;
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    if (!s.extendLeft && x < lo) return false;
    if (!s.extendRight && x > hi) return false;
    const yTop = a.y + ((b.y - a.y) * (x - a.x)) / ((b.x - a.x) || 1);
    const yBot = yTop + (a2.y - a.y);
    return y >= Math.min(yTop, yBot) && y <= Math.max(yTop, yBot);
  },
  handles(d, g, api) {
    // Anchor 3's handle sits in the middle of the second line, where it's easy to grab.
    const geo = this.geometry(d, g, api);
    const pts = g.pts.slice(0, 2).map((p, i) => ({ ...p, set: { t: i, p: i } }));
    if (geo?.bottom) pts.push({ x: (geo.bottom[0].x + geo.bottom[1].x) / 2, y: (geo.bottom[0].y + geo.bottom[1].y) / 2, set: { t: 2, p: 2 } });
    return pts;
  },
  guide: {
    what: "Two parallel lines around a price move, with an optional middle line.",
    why: "Shows a trend's slope and the range price has been moving in, inside that trend.",
    how: "Click two swing points for the first boundary, then click where the opposite boundary should go.",
    mistake: "Drawing a channel on just a few bars. A channel needs several touches on both sides to mean anything.",
  },
});

