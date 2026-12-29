// Drawing layer: paints every drawing on the chart, and answers "what is under the pointer?".
//
// It plugs into Lightweight Charts as a "series primitive": a small object the chart asks to draw
// itself each time the chart repaints (zoom, scroll, resize, new candle, price scale change...).
// So drawings repaint exactly when the candles do, in the same frame, on the same canvas, with no
// second chart and no timer. The chart also hands us a canvas already scaled for the screen
// (Retina included), so lines stay sharp.
//
// The primitive is attached to the main price series. That series is replaced when you switch
// chart type, so index.js calls `layer.attach(series)` again whenever it changes.
//
// This file only DRAWS. It never changes a drawing: all changes go through controller.js.

import { C } from "../theme.js";
import { getTool } from "./registry.js";

// Bigger handles on touch screens, where a fingertip is far less precise than a mouse.
const COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const HANDLE_R = COARSE ? 9 : 5;

export function createDrawingLayer({ coords, getModel, getApi }) {
  let series = null;
  let requestUpdate = null;
  let lastBox = { width: 0, height: 0 };
  let priceViews = [], timeViews = [];
  const boxes = new Map();   // drawing id -> last drawn text box (text and symbol hit testing)

  const toPx = (q) => {
    if (!q) return null;
    const x = coords.timeToX(q.t), y = coords.priceToY(q.p);
    return x === null || y === null || x === undefined || y === undefined ? null : { x, y };
  };

  function geometry(d, box) {
    return { pts: d.anchors.map(toPx), box };
  }

  function fullApi(box, extra = {}) {
    return { ...getApi(), box, toPx, boxes, ...extra };
  }

  // Skip drawings that are entirely off screen (only for tools whose extent is their anchors).
  function culled(tool, d, g) {
    if (!tool.bounded || !tool.bounded(d)) return false;
    const xs = g.pts.filter(Boolean).map((p) => p.x), ys = g.pts.filter(Boolean).map((p) => p.y);
    if (!xs.length) return true;
    const M = 300;
    return Math.max(...xs) < -M || Math.min(...xs) > g.box.width + M || Math.max(...ys) < -M || Math.min(...ys) > g.box.height + M;
  }

  function handlesOf(tool, d, g, api) {
    if (tool.handles) return tool.handles(d, g, api);
    return g.pts.map((p, i) => (p ? { ...p, set: { t: i, p: i } } : null)).filter(Boolean);
  }

  function paint(ctx, box) {
    lastBox = box;
    const m = getModel();
    if (!m.enabled) return;
    const api = fullApi(box);
    if (!m.hidden) {
      for (const d of m.drawings) {
        const tool = getTool(d.type);
        if (!tool || !d.visible) continue;              // unknown type (from a newer Soba): kept, not drawn
        const g = geometry(d, box);
        if (culled(tool, d, g)) continue;
        ctx.save();
        try { tool.draw(ctx, d, g, api); } catch (e) { console.warn("drawing", d.type, e); }
        ctx.restore();
      }
    }
    // The drawing being placed, and temporary ones (ruler, zoom box).
    for (const d of [m.preview, m.transient].filter(Boolean)) {
      const tool = getTool(d.type);
      if (!tool) continue;
      const g = geometry(d, box);
      ctx.save();
      tool.draw(ctx, d, g, fullApi(box, { preview: d === m.preview && tool.kind !== "transient" }));
      ctx.restore();
      for (const p of g.pts) if (p) dot(ctx, p, C.accent);
    }
    // Handles on selected drawings.
    if (!m.hidden) {
      for (const d of m.drawings) {
        if (!m.selected.has(d.id) || !d.visible) continue;
        const tool = getTool(d.type);
        if (!tool) continue;
        const hs = handlesOf(tool, d, geometry(d, box), api);
        for (const h of hs) handle(ctx, h, d.locked);
        const b = boxes.get(d.id);
        if (b && (!hs.length || d.type === "text")) outline(ctx, b);
      }
    }
    if (m.snap) snapMark(ctx, m.snap);
    if (m.dot) dot(ctx, m.dot, C.accent, 3);
  }

  function handle(ctx, p, locked) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, HANDLE_R, 0, Math.PI * 2);
    ctx.fillStyle = C.chartBg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = locked ? C.tx3 : C.accent;
    ctx.stroke();
    ctx.restore();
  }
  // Text and symbols have no handles: a dashed box shows they're selected.
  function outline(ctx, b) {
    ctx.save();
    ctx.setLineDash([4, 3]); ctx.strokeStyle = C.accent; ctx.lineWidth = 1;
    ctx.strokeRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6);
    ctx.restore();
  }
  function dot(ctx, p, color, r = 4) {
    ctx.save(); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); ctx.restore();
  }
  // Snap feedback: a small orange ring and the name of the price it snapped to ("high", "close"...).
  function snapMark(ctx, s) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.font = "600 10px system-ui, sans-serif"; ctx.fillStyle = C.accent; ctx.textBaseline = "bottom";
    ctx.fillText(s.label, s.x + 9, s.y - 6);
    ctx.restore();
  }

  // Price and time axis labels (horizontal line prices, vertical line times, selected anchors).
  function updateAxisViews() {
    const m = getModel();
    priceViews = []; timeViews = [];
    if (!m.enabled || m.hidden) return;
    const api = getApi();
    for (const d of m.drawings.concat(m.preview ? [m.preview] : [])) {
      const tool = getTool(d.type);
      if (!tool || !d.visible) continue;
      const labels = tool.axis ? tool.axis(d, api) : {};
      const price = [...(labels.price ?? [])], time = [...(labels.time ?? [])];
      if (m.selected.has(d.id) || d === m.preview) {
        // Selected drawings show every anchor's price and time, like TradingView.
        for (const a of d.anchors) {
          if (!price.some((l) => l.p === a.p) && tool.priceLabels !== false) price.push({ p: a.p, text: api.fmtPrice(a.p), color: C.accent });
          if (!time.some((l) => l.t === a.t) && tool.timeLabels !== false) time.push({ t: a.t, text: api.fmtTime(a.t), color: C.accent });
        }
      }
      for (const l of price) priceViews.push(axisView(() => coords.priceToY(l.p), l.text, l.color));
      for (const l of time) timeViews.push(axisView(() => coords.timeToX(l.t), l.text, l.color));
    }
  }
  function axisView(coord, text, color) {
    return {
      coordinate: () => coord() ?? -100,
      text: () => text,
      textColor: () => "#ffffff",
      backColor: () => color,
      visible: () => coord() !== null,
      tickVisible: () => true,
    };
  }

  const renderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => paint(context, { width: mediaSize.width, height: mediaSize.height }));
    },
  };
  const paneView = { zOrder: () => "top", renderer: () => renderer };
  const primitive = {
    attached(p) { requestUpdate = p.requestUpdate; },
    detached() { requestUpdate = null; },
    updateAllViews() { updateAxisViews(); },
    paneViews: () => [paneView],
    priceAxisViews: () => priceViews,
    timeAxisViews: () => timeViews,
  };

  return {
    /** Attach to (or move to) the chart's current price series. */
    attach(s) {
      if (s === series) return;
      if (series) { try { series.detachPrimitive(primitive); } catch { /* series already removed */ } }
      series = s;
      if (series) series.attachPrimitive(primitive);
    },
    get series() { return series; },
    /** Ask the chart to repaint (after a drawing changed). */
    update() { requestUpdate?.(); },
    get box() { return lastBox; },
    toPx,
    /**
     * What is under (x, y)? Selected drawings' handles first, then drawings top-most first.
     * Returns { d, handle } (handle null = the body) or null.
     */
    hitTest(x, y, tol = 6) {
      const m = getModel();
      if (!m.enabled || m.hidden) return null;
      const api = fullApi(lastBox);
      const list = [...m.drawings].reverse().filter((d) => d.visible && getTool(d.type));
      for (const d of list) {
        if (!m.selected.has(d.id)) continue;
        const tool = getTool(d.type);
        for (const h of handlesOf(tool, d, geometry(d, lastBox), api)) {
          if (Math.hypot(h.x - x, h.y - y) <= HANDLE_R + tol / 2) return { d, handle: h };
        }
      }
      for (const d of list) {
        const tool = getTool(d.type);
        if (tool.hit(d, geometry(d, lastBox), x, y, tol, api)) return { d, handle: null };
      }
      return null;
    },
    boxes,
  };
}
