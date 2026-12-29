// Chart patterns you draw point by point: head and shoulders, double / triple tops and bottoms,
// triangles, wedges, flags and ABCD. They help you SHOW your reading of price action; completing
// a pattern guarantees nothing about what price does next.
//
// Each pattern is a list of named points joined by a line, plus a few extra lines that define it
// (a neckline, the two converging trendlines, a flag's channel).

import { C as T } from "../theme.js";
import { registerTool, stroke, line, labelBox, withAlpha } from "./registry.js";
import { distToSegment, extendSegment } from "./geometry.js";

const C = "#ff7a1a";
const SEGS = new Map();   // drawing id -> the extra lines last drawn (necklines...), for hit tests

/** Point labels at each anchor: above highs, below lows (decided by the neighbours). */
function pointLabels(ctx, pts, names, color) {
  ctx.save();
  ctx.font = "600 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = "center";
  pts.forEach((p, i) => {
    if (!p || !names[i]) return;
    const prev = pts[i - 1] ?? pts[i + 1], next = pts[i + 1] ?? pts[i - 1];
    const isHigh = !prev || !next ? true : p.y <= Math.min(prev.y, next.y) || (p.y < prev.y && p.y < next.y);
    ctx.fillStyle = color;
    ctx.textBaseline = isHigh ? "bottom" : "top";
    ctx.fillText(names[i], p.x, p.y + (isHigh ? -5 : 5));
  });
  ctx.restore();
}

function polyline(ctx, pts) {
  const ok = pts.filter(Boolean);
  if (ok.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(ok[0].x, ok[0].y);
  for (const p of ok.slice(1)) ctx.lineTo(p.x, p.y);
  ctx.stroke();
}

function hitPolyline(pts, x, y, tol) {
  for (let i = 0; i + 1 < pts.length; i++) if (pts[i] && pts[i + 1] && distToSegment(x, y, pts[i], pts[i + 1]) <= tol) return true;
  return false;
}

/** A line through p and q, extended to the right edge (necklines, triangle sides). */
function guideLine(ctx, p, q, box, dash = "dashed", color = C) {
  if (!p || !q) return null;
  const seg = extendSegment(p, q, false, true, box);
  if (!seg) return null;
  stroke(ctx, { color, width: 1, dash });
  line(ctx, seg[0], seg[1]);
  return seg;
}

function pattern({ id, name, points, extras = () => [], fill = null, help, section }) {
  registerTool({
    id, name, group: "patterns", section, anchors: points.length, help,
    icon: ICONS[id] ?? ICONS.default,
    caps: { fill: !!fill },
    style: { color: C, width: 2, fill: !!fill, fillOpacity: 0.12 },
    settings: { showName: true },
    bounded: () => false,
    draw(ctx, d, g) {
      const pts = g.pts;
      if (d.style.fill && fill) for (const tri of fill) {
        const q = tri.map((i) => pts[i]);
        if (q.some((p) => !p)) continue;
        ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.12);
        ctx.beginPath(); ctx.moveTo(q[0].x, q[0].y); for (const p of q.slice(1)) ctx.lineTo(p.x, p.y); ctx.closePath(); ctx.fill();
      }
      stroke(ctx, d.style);
      polyline(ctx, pts);
      const segs = extras(ctx, pts, g.box, d) ?? [];
      SEGS.set(d.id, segs);   // kept beside the drawing, never on it (so it isn't saved)
      pointLabels(ctx, pts, points, d.style.color);
      const ok = pts.filter(Boolean);
      if (d.settings.showName && ok.length === points.length) {
        const top = Math.min(...ok.map((p) => p.y)), mid = (Math.min(...ok.map((p) => p.x)) + Math.max(...ok.map((p) => p.x))) / 2;
        labelBox(ctx, [name], mid, top - 44, { align: "center", size: 11, color: d.style.color, clampWidth: g.box.width });
      }
    },
    hit(d, g, x, y, tol) {
      if (hitPolyline(g.pts, x, y, tol)) return true;
      return (SEGS.get(d.id) ?? []).some((s) => s && distToSegment(x, y, s[0], s[1]) <= tol);
    },
    guide: { what: help, why: "Patterns are a shared vocabulary for describing price action.", how: `Click the ${points.length} points in order: ${points.filter(Boolean).join(", ")}.`, mistake: "Seeing the pattern before it has formed, or treating it as a promise. A pattern is a description, not a prediction." },
  });
}

const ICONS = {
  default: '<path d="M3 21 8 12l4 5 5-12 4 9 4-4"/>',
  headShoulders: '<path d="M2 22 7 13l3 5 4-13 4 13 3-5 5 9"/><path d="M5 18h19" stroke-dasharray="2 2"/>',
  inverseHeadShoulders: '<path d="M2 6 7 15l3-5 4 13 4-13 3 5 5-9"/><path d="M5 10h19" stroke-dasharray="2 2"/>',
  doubleTop: '<path d="M3 22 9 6l5 9 5-9 6 16"/><path d="M5 15h19" stroke-dasharray="2 2"/>',
  doubleBottom: '<path d="M3 6 9 22l5-9 5 9 6-16"/><path d="M5 13h19" stroke-dasharray="2 2"/>',
  triangle: '<path d="M3 5 25 13M3 22 25 14"/><path d="M3 5 8 20l5-12 5 9 4-6"/>',
  wedge: '<path d="M3 20 25 6M3 25 25 12"/>',
  bullFlag: '<path d="M5 24 11 6M11 6l12 4M11 12l12 4"/>',
  abcd: '<path d="M3 22 10 8l6 8 8-12"/>',
};

const neck = (i, j) => (ctx, pts, box) => [guideLine(ctx, pts[i], pts[j], box)];
const sides = (ctx, pts, box) => [guideLine(ctx, pts[0], pts[2], box, "solid"), guideLine(ctx, pts[1], pts[3], box, "solid")];

pattern({ id: "headShoulders", name: "Head and shoulders", section: "Reversal", points: ["", "LS", "", "Head", "", "RS", ""], extras: neck(2, 4), fill: [[0, 1, 2], [2, 3, 4], [4, 5, 6]],
  help: "Three highs, the middle one highest, with a neckline under the two lows between them." });
pattern({ id: "inverseHeadShoulders", name: "Inverse head and shoulders", section: "Reversal", points: ["", "LS", "", "Head", "", "RS", ""], extras: neck(2, 4), fill: [[0, 1, 2], [2, 3, 4], [4, 5, 6]],
  help: "Three lows, the middle one lowest, with a neckline over the two highs between them." });
pattern({ id: "doubleTop", name: "Double top", section: "Reversal", points: ["", "Top 1", "", "Top 2", ""],
  extras: (ctx, pts, box) => [pts[2] ? guideLine(ctx, pts[2], { x: pts[2].x + 10, y: pts[2].y }, box) : null],
  help: "Two highs at about the same price with a dip between them." });
pattern({ id: "doubleBottom", name: "Double bottom", section: "Reversal", points: ["", "Bottom 1", "", "Bottom 2", ""],
  extras: (ctx, pts, box) => [pts[2] ? guideLine(ctx, pts[2], { x: pts[2].x + 10, y: pts[2].y }, box) : null],
  help: "Two lows at about the same price with a bounce between them." });
pattern({ id: "tripleTop", name: "Triple top", section: "Reversal", points: ["", "1", "", "2", "", "3", ""], extras: neck(2, 4),
  help: "Three highs at about the same price." });
pattern({ id: "tripleBottom", name: "Triple bottom", section: "Reversal", points: ["", "1", "", "2", "", "3", ""], extras: neck(2, 4),
  help: "Three lows at about the same price." });
pattern({ id: "trianglePattern", name: "Triangle", section: "Continuation", points: ["A", "B", "C", "D"], extras: sides,
  help: "Highs and lows squeezing together: click alternating high, low, high, low." });
pattern({ id: "ascendingTriangle", name: "Ascending triangle", section: "Continuation", points: ["A", "B", "C", "D"], extras: sides,
  help: "Flat highs and rising lows: click high, low, high, low." });
pattern({ id: "descendingTriangle", name: "Descending triangle", section: "Continuation", points: ["A", "B", "C", "D"], extras: sides,
  help: "Falling highs and flat lows: click high, low, high, low." });
pattern({ id: "risingWedge", name: "Rising wedge", section: "Continuation", points: ["A", "B", "C", "D"], extras: sides,
  help: "Both highs and lows rising, but converging." });
pattern({ id: "fallingWedge", name: "Falling wedge", section: "Continuation", points: ["A", "B", "C", "D"], extras: sides,
  help: "Both highs and lows falling, but converging." });

// Flags: A -> B is the pole; B -> C is one edge of the flag; the other edge runs through D,
// parallel to B -> C.
function flagExtras(ctx, pts, box, d) {
  const [, b, c, dd] = pts;
  if (!b || !c || !dd) return [];
  const slope = (c.y - b.y) / ((c.x - b.x) || 1);
  const e = { x: c.x, y: dd.y + slope * (c.x - dd.x) };
  stroke(ctx, { color: d.style.color, width: 1, dash: "solid" });
  line(ctx, dd, e);
  return [[dd, e]];
}
pattern({ id: "bullFlag", name: "Bull flag", section: "Continuation", points: ["Pole", "", "", ""], extras: flagExtras,
  help: "A strong rise (the pole) then a small downward-sloping channel: click the pole's start, its top, the end of the flag's top edge, then a point on its bottom edge." });
pattern({ id: "bearFlag", name: "Bear flag", section: "Continuation", points: ["Pole", "", "", ""], extras: flagExtras,
  help: "A strong fall (the pole) then a small upward-sloping channel." });

/** BC as a fraction of AB, and CD as a fraction of BC: how ABCD patterns are described. */
export function abcdRatios(a, b, c, d) {
  const ab = Math.abs(b.p - a.p), bc = Math.abs(c.p - b.p), cd = Math.abs(d.p - c.p);
  return { bcOfAb: ab ? bc / ab : null, cdOfBc: bc ? cd / bc : null };
}
pattern({ id: "abcd", name: "ABCD pattern", section: "Harmonic", points: ["A", "B", "C", "D"],
  extras: (ctx, pts, box, d) => {
    if (d.anchors.length < 4 || pts.some((p) => !p)) return [];
    const r = abcdRatios(...d.anchors);
    ctx.save(); ctx.font = "500 10.5px system-ui, sans-serif"; ctx.fillStyle = T.tx1; ctx.textAlign = "center";
    const m1 = { x: (pts[0].x + pts[2].x) / 2, y: (pts[0].y + pts[2].y) / 2 }, m2 = { x: (pts[1].x + pts[3].x) / 2, y: (pts[1].y + pts[3].y) / 2 };
    stroke(ctx, { color: "#8b93a1", width: 1, dash: "dotted" }); line(ctx, pts[0], pts[2]); line(ctx, pts[1], pts[3]);
    if (r.bcOfAb !== null) ctx.fillText(r.bcOfAb.toFixed(3), m1.x, m1.y);
    if (r.cdOfBc !== null) ctx.fillText(r.cdOfBc.toFixed(3), m2.x, m2.y);
    ctx.restore();
    return [];
  },
  help: "Two similar legs (AB and CD) with a pullback (BC) between. The ratios show how they compare." });
