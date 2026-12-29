// Trading on the chart: lines for open positions, stop losses, take profits and pending orders,
// markers for actual fills, and dragging a line to move a stop, a target or a pending order.
//
// A drag only shows a PREVIEW. When you let go, the change goes to the server; the line keeps its
// new place only if the server accepts it. If it says no, the line jumps back and the reason is
// shown. Drawings are a separate system: deleting a drawing can never touch an order.
//
// Chart orders: while the order ticket is open, its entry, stop loss and take profit are drawn as
// dotted "draft" lines. Dragging one changes the ticket (nothing is sent); the SL line shows the
// money you'd lose and the TP line the money you'd make, as estimated by the server's preview.

import { C } from "../theme.js";
import { look } from "../chart-look.js";
import { tradingLines, draftLines, lineAt, dragRequest, fillMarkers, snapPrice, fmtPrice, keepSide } from "./model.js";
import { createOrderPills } from "./order-pills.js";

// Read again on every render, so the lines follow the theme.
const COLORS = {
  position: { get profit() { return C.up; }, get loss() { return C.down; }, get flat() { return C.chartText; } },
  get stop_loss() { return C.down; },
  get take_profit() { return C.up; },
  get pending() { return C.accent; },   // your working orders
  get draft_entry() { return C.accent; },
  get draft_sl() { return C.down; },
  get draft_tp() { return C.up; },
};

export function createChartLayer(chart, LC, ctx) {
  let series = null, lines = [], handles = new Map(), markersApi = null, executions = [];
  let drag = null;

  function attach() {
    const s = ctx.getSeries();
    if (s === series) return;
    // The price series is replaced on chart type changes: move our lines and markers over.
    for (const h of handles.values()) { try { series?.removePriceLine(h.line); } catch { /* old series gone */ } }
    handles.clear();
    try { markersApi?.detach?.(); } catch { /* ignore */ }
    markersApi = null;
    series = s;
  }

  function lineStyle(l) {
    if (l.kind === "position") return { color: COLORS.position[l.tone] ?? COLORS.position.flat, lineStyle: LC.LineStyle.Solid, lineWidth: 2 };
    if (l.kind.startsWith("draft_")) return { color: COLORS[l.kind], lineStyle: LC.LineStyle.SparseDotted, lineWidth: 2 };
    return { color: COLORS[l.kind], lineStyle: l.kind === "pending" ? LC.LineStyle.Dashed : LC.LineStyle.LargeDashed, lineWidth: l.draggable ? 2 : 1 };
  }

  function render() {
    attach();
    if (!series) return;
    const onTime = ctx.getChartKind() === "time";
    const want = [
      ...(ctx.prefs().showLines && onTime ? tradingLines(ctx.state(), ctx.symbol()) : []),
      ...(onTime ? draftLines(ctx.draft?.(), ctx.draftPreview?.()) : []),
    ];
    lines = want;
    const keep = new Set();
    for (const l of want) {
      keep.add(l.key);
      if (drag?.line.key === l.key) {
        // don't fight the user's drag; a draft line still gets its new $ amount (on its pill)
        if (l.kind.startsWith("draft_")) drag.line = l;
        continue;
      }
      // The words go on the pill (order-pills.js); the line keeps only its price on the axis.
      const opts = { price: l.price, title: l.pill ? "" : l.label, axisLabelVisible: true, ...lineStyle(l) };
      const h = handles.get(l.key);
      if (h) h.line.applyOptions(opts);
      else handles.set(l.key, { line: series.createPriceLine(opts) });
    }
    for (const [k, h] of handles) if (!keep.has(k) && drag?.line.key !== k) { series.removePriceLine(h.line); handles.delete(k); }
    pills.render();
    renderMarkers();
  }

  function renderMarkers() {
    if (!series || typeof LC.createSeriesMarkers !== "function") return;
    const list = ctx.prefs().showMarkers && ctx.getChartKind() === "time" ? fillMarkers(executions, ctx.symbol(), ctx.getTimeframe(), { buy: C.up, sell: C.down }) : [];
    if (!markersApi) markersApi = LC.createSeriesMarkers(series, list);
    else markersApi.setMarkers(list);
  }

  // ---- dragging -------------------------------------------------------------------------------
  const chartEl = ctx.chartEl;
  const yOf = (e) => e.clientY - chartEl.getBoundingClientRect().top;
  const priceToY = (p) => series?.priceToCoordinate(p) ?? null;

  function onDown(e) {
    if (!series || e.button > 0 || !lines.length) return;
    if (e.target?.closest?.(".trd-pill")) return;   // the pill handles its own presses
    const rect = chartEl.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    const hit = lineAt(lines.filter((l) => l.draggable), yOf(e), priceToY, e.pointerType === "touch" ? 12 : 6);
    if (!hit) return;
    e.preventDefault(); e.stopPropagation();
    startDrag(hit);
  }
  function startDrag(hit) {
    drag = { line: hit, start: hit.price, price: hit.price, note: null };
    chartEl.style.cursor = "ns-resize";
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  }
  function onMove(e) {
    if (!drag) return;
    e.preventDefault(); e.stopPropagation();
    const p = series.coordinateToPrice(yOf(e));
    const inst = ctx.instrument();
    let snapped = snapPrice(p, +inst.tick_size, inst.precision);
    if (snapped === null) return;
    // A buy's stop stays below its entry and its target above (a sell: the other way round).
    const b = drag.line.kind === "draft_sl" || drag.line.kind === "draft_tp" ? ctx.draftBounds?.() : null;
    if (b && b.entry !== null && b.entry !== undefined && b.entry !== "") {
      snapped = fmtPrice(keepSide(drag.line.field, b.side, b.entry, +snapped, +inst.tick_size), inst.precision);
    }
    drag.price = +snapped;
    if (drag.line.kind.startsWith("draft_")) {
      // Live: the ticket gets the price and asks the server again; the $ on the pill follows.
      handles.get(drag.line.key)?.line.applyOptions({ price: drag.price });
      if (snapped !== drag.sent) { drag.sent = snapped; ctx.onDraftDrag?.(drag.line.field, snapped); }
      pills.render();
      return;
    }
    drag.note = `→ ${snapped} · release to send`;
    handles.get(drag.line.key)?.line.applyOptions({ price: drag.price });
    pills.render();
  }
  async function onUp(e) {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    chartEl.style.cursor = "";
    if (!drag) return;
    e.preventDefault(); e.stopPropagation();
    const d = drag;
    const inst = ctx.instrument();
    if (d.price === d.start) { drag = null; render(); return; }
    const req = dragRequest(d.line, fmtPrice(d.price, inst.precision));
    if (req?.kind === "draft") { ctx.onDraftDrag?.(req.field, req.price); drag = null; render(); return; }
    d.note = `→ ${fmtPrice(d.price, inst.precision)} · sending…`;
    pills.render();
    try {
      await ctx.onDragRequest(req);
      ctx.say(`Moved to ${fmtPrice(d.price, inst.precision)}.`);
    } catch (err) {
      ctx.say(`Not moved: ${err.message}`, "warn");
    } finally {
      drag = null;
      render();   // shows whatever the server's state says now
    }
  }
  // Capture on the element AROUND the chart wrap, so this runs before the chart pans and before
  // the drawing tools look at the press. It only takes presses that land on a draggable line.
  const host = ctx.wrap.parentElement ?? ctx.wrap;
  host.addEventListener("pointerdown", onDown, true);

  const pills = createOrderPills(ctx.wrap, {
    chartEl,
    priceToY: (p) => priceToY(p),
    axisWidth: () => { try { return chart.priceScale(look.side).width(); } catch { return 60; } },
    lines: () => lines,
    dragging: () => (drag ? { key: drag.line.key, price: drag.price, note: drag.note } : null),
    onGrab: (line) => startDrag(line),
    onCancel: (line) => ctx.onPillCancel?.(line),
    onAction: (line, action) => ctx.onPillAction?.(line, action),
    obstacles: () => ctx.pillObstacles?.() ?? [],
  });

  // Show a resize cursor when hovering a draggable line.
  chartEl.addEventListener("pointermove", (e) => {
    if (drag || !series || e.target?.closest?.(".trd-pill")) return;
    const hit = lineAt(lines.filter((l) => l.draggable), yOf(e), priceToY);
    chartEl.style.cursor = hit ? "ns-resize" : "";
    chartEl.title = hit ? `Drag to move: ${hit.label}` : "";
  });

  return {
    render,
    setExecutions(list) { executions = list; renderMarkers(); },
    addExecution(e) { if (!executions.some((x) => x.id === e.id)) { executions = [...executions, e]; renderMarkers(); } },
    get dragging() { return !!drag; },
  };
}
