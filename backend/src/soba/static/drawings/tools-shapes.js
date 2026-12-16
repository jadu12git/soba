// More shapes: rotated rectangle, circle, ellipse, triangle, polygon, polyline, path, arc, curve,
// and the two freehand tools, brush and highlighter.
//
// Like every drawing, their points are stored as time + price, so they stay on the same candles
// when you zoom, scroll or change timeframe. Circles are the one exception to "everything scales
// with the chart": a circle's radius is measured in pixels from its centre to its edge point, so
// it stays round instead of stretching into an ellipse when you zoom one axis.

import { registerTool, stroke, withAlpha, arrowHead } from "./registry.js";
import {
  distToPolyline, insidePolygon, rotatedRect,
  smoothPoints, curveControl, curvePoints, arcPoints,
} from "./geometry.js";

const ok = (pts) => pts.filter(Boolean);

function polyPath(ctx, pts, closed) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
  if (closed) ctx.closePath();
}

/** Stroke (and fill, if the style says so) a list of pixel points. */
function paintPoly(ctx, d, pts, closed) {
  if (pts.length < 2) return;
  if (closed && d.style.fill && pts.length > 2) {
    polyPath(ctx, pts, true);
    ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.15);
    ctx.fill();
  }
  stroke(ctx, d.style);
  polyPath(ctx, pts, closed);
  ctx.stroke();
}

function hitPoly(d, pts, x, y, tol, closed) {
  if (!pts.length) return false;
  if (closed && d.style.fill && pts.length > 2 && insidePolygon(pts, x, y)) return true;
  return distToPolyline(pts, x, y, closed) <= tol;
}

const SHAPE = { caps: { fill: true }, style: { width: 2, fill: true, fillOpacity: 0.15 }, bounded: () => true, section: "Shapes" };

registerTool({
  ...SHAPE, id: "rotatedRectangle", name: "Rotated rectangle", group: "shapes", anchors: 3,
  icon: '<path d="M5 17 15 5l8 7-10 12z"/>',
  help: "Click two corners for one side, then a third point to set the width.",
  draw(ctx, d, g) {
    const [a, b, c] = g.pts;
    if (!a || !b) return;
    paintPoly(ctx, d, c ? rotatedRect(a, b, c) : [a, b], !!c);
  },
  hit(d, g, x, y, tol) {
    const [a, b, c] = g.pts;
    return !!(a && b && c) && hitPoly(d, rotatedRect(a, b, c), x, y, tol, true);
  },
  handles(d, g) {
    const [a, b, c] = g.pts;
    if (!a || !b || !c) return ok(g.pts).map((p, i) => ({ ...p, set: { t: i, p: i } }));
    const r = rotatedRect(a, b, c);
    // The third handle sits in the middle of the far side: drag it to make the rectangle wider.
    return [{ ...a, set: { t: 0, p: 0 } }, { ...b, set: { t: 1, p: 1 } }, { x: (r[2].x + r[3].x) / 2, y: (r[2].y + r[3].y) / 2, set: { t: 2, p: 2 } }];
  },
});

registerTool({
  ...SHAPE, id: "circle", name: "Circle", group: "shapes", anchors: 2,
  icon: '<circle cx="14" cy="14" r="9"/><circle cx="14" cy="14" r="1.2" fill="currentColor"/>',
  help: "Click the centre, then a point on the edge.",
  draw(ctx, d, g) {
    const [c, e] = g.pts;
    if (!c || !e) return;
    const r = Math.hypot(e.x - c.x, e.y - c.y);
    ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    if (d.style.fill) { ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.15); ctx.fill(); }
    stroke(ctx, d.style); ctx.stroke();
  },
  hit(d, g, x, y, tol) {
    const [c, e] = g.pts;
    if (!c || !e) return false;
    const r = Math.hypot(e.x - c.x, e.y - c.y), dist = Math.hypot(x - c.x, y - c.y);
    return d.style.fill ? dist <= r + tol : Math.abs(dist - r) <= tol;
  },
});

registerTool({
  ...SHAPE, id: "ellipse", name: "Ellipse", group: "shapes", anchors: 2,
  icon: '<ellipse cx="14" cy="14" rx="10" ry="6.5"/>',
  help: "Click two opposite corners of the box the ellipse fits in.",
  draw(ctx, d, g) {
    const [a, b] = g.pts;
    if (!a || !b) return;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
    ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(rx, 0.5), Math.max(ry, 0.5), 0, 0, Math.PI * 2);
    if (d.style.fill) { ctx.fillStyle = withAlpha(d.style.color, d.style.fillOpacity ?? 0.15); ctx.fill(); }
    stroke(ctx, d.style); ctx.stroke();
  },
  hit(d, g, x, y, tol) {
    const [a, b] = g.pts;
    if (!a || !b) return false;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2 || 0.5, ry = Math.abs(b.y - a.y) / 2 || 0.5;
    // Normalised radius: 1 on the edge. Tolerance is converted to that scale with the smaller radius.
    const k = Math.hypot((x - cx) / rx, (y - cy) / ry), t = tol / Math.min(rx, ry);
    return d.style.fill ? k <= 1 + t : Math.abs(k - 1) <= t;
  },
  handles(d, g) {
    const [a, b] = g.pts;
    if (!a || !b) return ok(g.pts).map((p, i) => ({ ...p, set: { t: i, p: i } }));
    return [{ ...a, set: { t: 0, p: 0 } }, { ...b, set: { t: 1, p: 1 } }, { x: a.x, y: b.y, set: { t: 0, p: 1 } }, { x: b.x, y: a.y, set: { t: 1, p: 0 } }];
  },
});

registerTool({
  ...SHAPE, id: "triangle", name: "Triangle", group: "shapes", anchors: 3,
  icon: '<path d="M14 5 24 22H4z"/>',
  help: "Click its three corners.",
  draw(ctx, d, g) { paintPoly(ctx, d, ok(g.pts), g.pts.length === 3 && ok(g.pts).length === 3); },
  hit(d, g, x, y, tol) { return ok(g.pts).length === 3 && hitPoly(d, g.pts, x, y, tol, true); },
});

// ---- any number of points: click each one, then Enter or double-click to finish -----------------

registerTool({
  ...SHAPE, id: "polygon", name: "Polygon", group: "shapes", anchors: 0, minAnchors: 3, maxAnchors: 50,
  icon: '<path d="M6 9 14 4l9 6-3 12H8z"/>',
  help: "Click each corner. Enter or a double-click closes it.",
  draw(ctx, d, g) { const pts = ok(g.pts); paintPoly(ctx, d, pts, pts.length > 2); },
  hit(d, g, x, y, tol) { return hitPoly(d, ok(g.pts), x, y, tol, true); },
});

registerTool({
  id: "polyline", name: "Polyline", group: "shapes", section: "Shapes", anchors: 0, minAnchors: 2, maxAnchors: 50,
  icon: '<path d="M4 20 10 9l6 8 8-11"/><circle cx="4" cy="20" r="1.5"/><circle cx="24" cy="6" r="1.5"/>',
  help: "Click each point of a connected line. Enter or a double-click finishes it.",
  bounded: () => true,
  draw(ctx, d, g) { paintPoly(ctx, d, ok(g.pts), false); },
  hit(d, g, x, y, tol) { return hitPoly(d, ok(g.pts), x, y, tol, false); },
});

registerTool({
  id: "path", name: "Path", group: "shapes", section: "Shapes", anchors: 0, minAnchors: 2, maxAnchors: 50,
  icon: '<path d="M4 21 10 11l6 6 8-12"/><path d="M19 5h5v5"/>',
  help: "A route with an arrow at the end, for sketching how you think price could move. Enter or a double-click finishes it.",
  bounded: () => true,
  draw(ctx, d, g) {
    const pts = ok(g.pts);
    paintPoly(ctx, d, pts, false);
    if (pts.length >= 2) arrowHead(ctx, pts[pts.length - 2], pts[pts.length - 1], 9 + (d.style.width ?? 2) * 1.5);
  },
  hit(d, g, x, y, tol) { return hitPoly(d, ok(g.pts), x, y, tol, false); },
  guide: {
    what: "A sketch of a route price might take.",
    why: "Writing down a scenario before it plays out lets you check it honestly afterwards.",
    how: "Click from where price is now, through each turn you expect. Enter finishes it.",
    mistake: "Treating your own sketch as a forecast. It is one scenario; price can do anything.",
  },
});

// ---- curves ----------------------------------------------------------------------------------------

function curvedTool({ id, name, icon, help, points }) {
  registerTool({
    id, name, group: "shapes", section: "Curves", anchors: 3, icon, help, bounded: () => true,
    // Click order: start, end, then a point the line should bend through.
    draw(ctx, d, g) {
      const [a, b, c] = g.pts;
      if (!a || !b) return;
      stroke(ctx, d.style);
      const pts = c ? points(a, c, b) : [a, b];
      polyPath(ctx, pts, false); ctx.stroke();
    },
    hit(d, g, x, y, tol) {
      const [a, b, c] = g.pts;
      return !!(a && b && c) && distToPolyline(points(a, c, b), x, y) <= tol;
    },
  });
}
curvedTool({ id: "arc", name: "Arc", icon: '<path d="M4 21a11 11 0 0 1 20 0"/>', points: (a, m, b) => arcPoints(a, m, b),
  help: "Part of a circle: click where it starts, where it ends, then a point it passes through." });
curvedTool({ id: "curve", name: "Curve", icon: '<path d="M4 21C8 3 18 3 24 15"/>', points: (a, m, b) => curvePoints(a, curveControl(a, m, b), b),
  help: "A smooth bend: click where it starts, where it ends, then a point it bends through." });

// ---- freehand ----------------------------------------------------------------------------------------

function freehand({ id, name, icon, style, help, shortcut, widths }) {
  registerTool({
    id, name, group: "shapes", section: "Freehand", anchors: 0, freehand: true, icon, help, shortcut, style,
    caps: { noDash: true, widths },
    bounded: () => true,
    draw(ctx, d, g, api) {
      const pts = ok(g.pts);
      if (!pts.length) return;
      ctx.save();
      if (d.style.opacity !== undefined) ctx.globalAlpha = d.style.opacity;
      stroke(ctx, { ...d.style, dash: "solid" });
      if (pts.length === 1) { ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, (d.style.width ?? 2) / 2, 0, Math.PI * 2); ctx.fillStyle = d.style.color; ctx.fill(); }
      else { polyPath(ctx, smoothPoints(pts), false); ctx.stroke(); }
      ctx.restore();
      // A box around the stroke: the selection outline, and a quick first test before hit().
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), pad = (d.style.width ?? 2) / 2;
      api.boxes?.set(d.id, { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 });
    },
    hit(d, g, x, y, tol, api) {
      const b = api.boxes.get(d.id);
      if (b && (x < b.x - tol || x > b.x + b.w + tol || y < b.y - tol || y > b.y + b.h + tol)) return false;
      const pts = ok(g.pts);
      return distToPolyline(pts.length > 2 ? smoothPoints(pts, 3) : pts, x, y) <= tol + (d.style.width ?? 2) / 2;
    },
    handles: () => [],   // hundreds of points: moved as a whole, not point by point
  });
}
freehand({ id: "brush", name: "Brush", icon: '<path d="M4 22c3 0 4-2 4-4s2-3 3-2-1 5 3 5M12 15 22 5l2 2-10 10"/>',
  style: { color: "#ff7a1a", width: 2 }, widths: [1, 2, 3, 5, 8], help: "Press and drag to draw freely." });
freehand({ id: "highlighter", name: "Highlighter", icon: '<path d="M6 22h8M9 19l-2-2 10-10 4 4-10 10z"/><path d="M15 9l4 4"/>',
  style: { color: "#f5b942", width: 14, opacity: 0.35 }, widths: [8, 14, 20, 28], help: "Press and drag to highlight a stretch of price, like a marker pen." });

