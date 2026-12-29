// A frozen chart that somebody shared: its own small chart, never the live one. The candles are the
// ones SOBA saved when it was shared, the indicators are calculated again from those candles with
// the author's settings, and the drawings are painted by the normal drawing code without its tools.
// You can zoom, move, read values and hide layers. Nothing here can be changed or traded.

import { createChartSeries } from "../chart-series.js";
import { getChartType } from "../chart-types.js";
import { createCoords } from "../drawings/coords.js";
import { createDrawingLayer } from "../drawings/layer.js";
import { TF_SECONDS } from "../drawings/index.js";
import { getTool } from "../drawings/registry.js";
import { tradingSpec } from "../drawings/risk.js";
import { createIndicatorEngine } from "../indicators/engine.js";
import { createIndicatorRenderer } from "../indicators/renderer.js";
import { createIndicatorState } from "../indicators/state.js";
import { getIndicator } from "../indicators/registry.js";
import { fmtSim } from "../journal/model.js";
import { chartWindow, esc, plural } from "./model.js";

const NEEDS_FLOW = "Market profile"; // these types need volume at each price, which isn't shared

export function mountFrozenChart(el, { LC, data, wheel = true }) {
  const d = data, { all, first, shown } = chartWindow(d);
  if (!LC || !all.length) { el.innerHTML = '<p class="cm-cap" style="padding:12px">This chart can\'t be drawn here.</p>'; return { destroy() {} }; }
  const wanted = getChartType(d.chart_type), type = !wanted || wanted.group === NEEDS_FLOW ? "candles" : d.chart_type;
  const precision = (String(d.tick_size).split(".")[1] ?? "").length, inds = d.indicators ?? [], draws = d.drawings ?? [], notes = d.annotations ?? [];
  const names = inds.map((i) => { const def = getIndicator(i.id); return def ? { label: def.label(i.params ?? {}), params: i.params ?? {} } : { label: i.id, params: i.params ?? {} }; });
  el.innerHTML = `<div class="cm-ohlc"></div><div class="cm-chart" role="group" tabindex="0" aria-label="${esc(`Frozen ${d.symbol} chart, ${d.tf} candles, as it was at ${fmtSim(d.observed)}. ${plural(shown, "candle")}, last close ${all.at(-1).c}. Use the arrow keys to move and plus and minus to zoom.`)}"><div class="host"></div></div>
    <div class="cm-ctools" role="group" aria-label="Chart view"><button type="button" class="jr-ibtn" data-z="in" aria-label="Zoom in">+</button><button type="button" class="jr-ibtn" data-z="out" aria-label="Zoom out">−</button><button type="button" class="jr-ibtn" data-z="fit">Reset view</button>
      ${draws.length ? '<button type="button" class="jr-ibtn" data-t="draw" aria-pressed="true">Drawings</button>' : ""}${inds.length ? '<button type="button" class="jr-ibtn" data-t="ind" aria-pressed="true">Indicators</button>' : ""}${notes.length ? '<button type="button" class="jr-ibtn" data-t="note" aria-pressed="true">Labels</button>' : ""}
      ${inds.length || draws.length ? `<details><summary>What is on it</summary><ul style="margin:4px 0;padding-left:18px">${names.map((n) => `<li>${esc(n.label)}${Object.keys(n.params).length ? `: ${esc(Object.entries(n.params).map(([k, v]) => `${k} ${v}`).join(", "))}` : ""}</li>`).join("")}${draws.length ? `<li>${plural(draws.length, "drawing")}: ${esc([...new Set(draws.map((x) => getTool(x.type)?.name ?? x.type))].join(", "))}</li>` : ""}</ul></details>` : ""}</div>
    ${notes.length ? `<ol class="cm-cap" style="margin:0;padding:0 11px 9px 30px">${notes.map((n) => `<li>${esc(n.text)} <span>(${esc(fmtSim(n.t))})</span></li>`).join("")}</ol>` : ""}`;
  const box = el.querySelector(".cm-chart"), host = box.querySelector(".host"), ohlc = el.querySelector(".cm-ohlc");
  const chart = LC.createChart(host, {
    layout: { background: { color: "#0f1115" }, textColor: "#c9ced6" }, grid: { vertLines: { color: "#1c202a" }, horzLines: { color: "#1c202a" } },
    timeScale: { timeVisible: true, secondsVisible: false }, crosshair: { mode: LC.CrosshairMode.Normal }, autoSize: true,
    handleScroll: { mouseWheel: wheel, vertTouchDrag: false }, handleScale: { mouseWheel: wheel },
  });
  const view = createChartSeries(chart, LC, { type, options: type === d.chart_type ? d.chart_options : {}, precision, tickSize: +d.tick_size, tf: d.tf });
  const tfSec = TF_SECONDS[d.tf] ?? 60, closed = d.last_open ? all.slice(0, -1) : all, forming = d.last_open ? all.at(-1) : null;
  view.setSnapshot(closed, forming);
  view.setPrecision?.(precision, +d.tick_size);

  // indicators: the same engine as the live chart, on these candles only
  let state = null;
  if (inds.length) {
    const engine = createIndicatorEngine();
    const text = JSON.stringify({ version: 1, nextId: 1000, instances: inds, panes: d.panes ?? [], favorites: [], recents: [], templates: {} });
    state = createIndicatorState({ getItem: () => text, setItem() {}, removeItem() {} });
    const idle = { acquire: () => ({ engine: createIndicatorEngine(), store: { all: () => [], size: 0 }, refs: 1 }), release() {} };
    const r = createIndicatorRenderer(chart, LC, { engine, state, wrap: box, feeds: idle, flows: idle, getTimeframe: () => d.tf, getChartKind: () => getChartType(type).kind, onSettings: () => { const x = el.querySelector("details"); if (x) x.open = true; }, onDocs() {} });
    r.setPrecision(precision);
    engine.setSnapshot(closed, forming, { barSeconds: tfSec });
  }

  // drawings: painted from a list that can't change
  const bars = all.map((c) => ({ time: c.t / 1000, open: +c.o, high: +c.h, low: +c.l, close: +c.c, volume: +(c.v ?? 0) }));
  const times = bars.map((b) => b.time), volumes = bars.map((b) => b.volume);
  const model = { enabled: true, hidden: false, drawings: draws.map((x) => ({ ...x, visible: x.visible !== false, settings: { ...(getTool(x.type)?.settings ?? {}), ...(x.settings ?? {}) }, style: { ...(getTool(x.type)?.style ?? {}), ...(x.style ?? {}) } })).filter((x) => getTool(x.type)), preview: null, transient: null, selected: new Set(), snap: null, dot: null };
  let layer = null;
  if (model.drawings.length && getChartType(type).kind === "time") {
    const coords = createCoords({ chart, series: () => view.series, bars: () => ({ times, tfSec, candles: bars }) });
    const api = { tick: +d.tick_size, precision, candles: { times, volumes, tfSec, bars }, fmtPrice: (p) => (+p).toFixed(precision), fmtTime: (t) => fmtSim(t * 1000), trading: tradingSpec({}), spread: 0 };
    layer = createDrawingLayer({ coords, getModel: () => model, getApi: () => api });
    layer.attach(view.series);
  }
  let marks = null;
  const setMarks = (on) => {
    const list = on ? notes.map((n, i) => ({ time: (times.findLast((t) => t * 1000 <= n.t) ?? times[0]), position: "aboveBar", shape: "circle", color: "#ff7a1a", text: String(i + 1) })).sort((a, b) => a.time - b.time) : [];
    try { marks ? marks.setMarkers(list) : (marks = LC.createSeriesMarkers(view.series, list)); } catch { /* this chart type has no markers; the list below has them */ }
  };
  if (notes.length) setMarks(true);
  if (d.markers?.length) { // a shared trade: where it was opened and closed
    const list = d.markers.map((m) => ({ time: times.findLast((t) => t * 1000 <= m.sim_t) ?? times[0], position: m.side === "buy" ? "belowBar" : "aboveBar", shape: m.side === "buy" ? "arrowUp" : "arrowDown", color: m.side === "buy" ? "#26a69a" : "#ef5350", text: `${m.kind === "entry" ? "Entry" : m.kind === "exit" ? "Exit" : m.kind}${m.price ? ` ${m.price}` : ""}` })).sort((a, b) => a.time - b.time);
    try { LC.createSeriesMarkers(view.series, list); } catch { /* the figures are in the list next to it */ }
  }
  for (const [price, title, color] of [[d.stop, "Stop at entry", "#ef6b67"], [d.target, "Target at entry", "#4caf8f"]]) if (price) view.series.createPriceLine({ price: +price, title, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true });

  const byTime = new Map(bars.map((b) => [b.time, b]));
  const say = (b) => { ohlc.textContent = `${fmtSim(b.time * 1000)}  O ${b.open.toFixed(precision)}  H ${b.high.toFixed(precision)}  L ${b.low.toFixed(precision)}  C ${b.close.toFixed(precision)}`; };
  say(bars.at(-1));
  chart.subscribeCrosshairMove((p) => say(byTime.get(p.time) ?? bars.at(-1)));
  const ts = chart.timeScale();
  const fit = () => ts.setVisibleLogicalRange({ from: first - 1, to: all.length + 2 });
  fit(); requestAnimationFrame(fit);
  const zoom = (f) => { const r = ts.getVisibleLogicalRange(); if (r) { const m = (r.from + r.to) / 2, h = Math.max(4, ((r.to - r.from) / 2) * f); ts.setVisibleLogicalRange({ from: m - h, to: m + h }); } };
  const pan = (n) => { const r = ts.getVisibleLogicalRange(); if (r) ts.setVisibleLogicalRange({ from: r.from + n, to: r.to + n }); };
  el.querySelectorAll("[data-z]").forEach((b) => (b.onclick = () => ({ in: () => zoom(0.7), out: () => zoom(1.4), fit })[b.dataset.z]()));
  el.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => {
    const on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(on));
    if (b.dataset.t === "draw") { model.hidden = !on; layer?.update(); }
    else if (b.dataset.t === "note") setMarks(on);
    else for (const i of [...state.instances]) state.setVisible(i.uid, on);
  }));
  box.onkeydown = (e) => {
    const f = { ArrowLeft: () => pan(-5), ArrowRight: () => pan(5), "+": () => zoom(0.7), "=": () => zoom(0.7), "-": () => zoom(1.4), 0: fit }[e.key];
    if (f) { e.preventDefault(); f(); }
  };
  return { chart, view, model, state, destroy() { try { layer?.detach?.(); chart.remove(); } catch { /* already gone */ } el.replaceChildren(); } };
}

/** Draws a shared chart when it scrolls into view and frees it when it is far away. */
export function lazyChart(el, ctx, id, { wheel = false } = {}) {
  let live = null, on = false, data = null, dead = false;
  const io = new IntersectionObserver(async ([e]) => {
    if (e.isIntersecting === on || dead) return;
    on = e.isIntersecting;
    if (!on) { const h = el.offsetHeight; live?.destroy(); live = null; el.style.minHeight = `${h}px`; return; }
    try {
      if (!data) { const a = await ctx.api.attachment(id); data = a.kind === "trade" ? a.data.chart : a.data; }
      if (on && !dead && !live && el.isConnected) { live = mountFrozenChart(el, { LC: ctx.LC, data, wheel }); el.style.minHeight = ""; }
    } catch (x) { if (!dead) el.innerHTML = `<p class="cm-cap" style="padding:12px">${esc(x.message)}</p>`; }
  }, { rootMargin: "300px" });
  io.observe(el);
  return { destroy() { dead = true; io.disconnect(); live?.destroy(); live = null; } };
}
