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

import { tradingLines, draftLines, lineAt, dragRequest, fillMarkers, snapPrice, fmtPrice } from "./model.js";

const COLORS = {
  position: { profit: "#26a69a", loss: "#ef5350", flat: "#c9ced6" },
  stop_loss: "#ef5350",
  take_profit: "#26a69a",
  pending: "#ff7a1a",   // Soba orange: your working orders
  draft_entry: "#ff7a1a",
  draft_sl: "#ef5350",
  draft_tp: "#26a69a",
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
        // don't fight the user's drag; a draft line still gets its new $ amount while you drag
        if (l.kind.startsWith("draft_")) handles.get(l.key)?.line.applyOptions({ title: l.label });
        continue;
      }
      const opts = { price: l.price, title: l.label, axisLabelVisible: true, ...lineStyle(l) };
      const h = handles.get(l.key);
      if (h) h.line.applyOptions(opts);
      else handles.set(l.key, { line: series.createPriceLine(opts) });
    }
    for (const [k, h] of handles) if (!keep.has(k) && drag?.line.key !== k) { series.removePriceLine(h.line); handles.delete(k); }
    renderMarkers();
  }

  function renderMarkers() {
    if (!series || typeof LC.createSeriesMarkers !== "function") return;
    const list = ctx.prefs().showMarkers && ctx.getChartKind() === "time" ? fillMarkers(executions, ctx.symbol(), ctx.getTimeframe()) : [];
    if (!markersApi) markersApi = LC.createSeriesMarkers(series, list);
    else markersApi.setMarkers(list);
  }

  // ---- dragging -------------------------------------------------------------------------------
  const chartEl = ctx.chartEl;
  const yOf = (e) => e.clientY - chartEl.getBoundingClientRect().top;
  const priceToY = (p) => series?.priceToCoordinate(p) ?? null;

  function onDown(e) {
    if (!series || e.button > 0 || !lines.length) return;
    const rect = chartEl.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    const hit = lineAt(lines.filter((l) => l.draggable), yOf(e), priceToY, e.pointerType === "touch" ? 12 : 6);
    if (!hit) return;
    e.preventDefault(); e.stopPropagation();
    drag = { line: hit, start: hit.price, price: hit.price };
    chartEl.style.cursor = "ns-resize";
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  }
  function onMove(e) {
    if (!drag) return;
    e.preventDefault(); e.stopPropagation();
    const p = series.coordinateToPrice(yOf(e));
    const inst = ctx.instrument();
    const snapped = snapPrice(p, +inst.tick_size, inst.precision);
    if (snapped === null) return;
    drag.price = +snapped;
    if (drag.line.kind.startsWith("draft_")) {
      // Live: the ticket gets the price and asks the server again; the $ label follows.
      handles.get(drag.line.key)?.line.applyOptions({ price: drag.price });
      if (snapped !== drag.sent) { drag.sent = snapped; ctx.onDraftDrag?.(drag.line.field, snapped); }
      return;
    }
    handles.get(drag.line.key)?.line.applyOptions({ price: drag.price, title: `${drag.line.label} → ${snapped} (release to send)` });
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
    handles.get(d.line.key)?.line.applyOptions({ title: `${d.line.label} → ${fmtPrice(d.price, inst.precision)} (waiting for the server)` });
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

  // Show a resize cursor when hovering a draggable line.
  chartEl.addEventListener("pointermove", (e) => {
    if (drag || !series) return;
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
