// Indicator renderer: draws the applied indicators on the page's existing chart, and the legend
// (name, settings, value and buttons) for each one.
//
// Overlays (moving averages, Bollinger Bands...) go on the price pane. Other indicators (RSI,
// MACD...) go in extra PANES OF THE SAME CHART under the price pane. Because they are panes of one
// chart, not separate charts, they share one time axis: scrolling, zooming and the crosshair are
// always in sync, and pane heights can be dragged with the separator between panes.
//
// This file only draws. The numbers come from engine.js, the list of indicators and their
// settings from state.js.

import { onChart } from "../theme.js";
import { look } from "../chart-look.js";
import { getIndicator } from "./registry.js";
import { scaleGroup } from "./state.js";
import { TIMEFRAME_SECONDS, effectiveTimeframe, createMtfRun } from "./mtf.js";
import { ObjectLayer } from "./objects-layer.js";

const MAIN_FACTOR = 3;          // the price pane is 3x as tall as a default indicator pane
const COLLAPSED_PX = 26;        // a collapsed pane keeps just enough room for its legend
const LEVEL_COLOR = "rgba(139,147,161,.55)";

const CSS = `
  .ind-legend { position:absolute; left:8px; z-index:4; display:flex; flex-direction:column; gap:2px;
    max-width:calc(100% - 90px); overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; pointer-events:none; font:calc(12px*var(--fs,1))/1.3 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  .ind-row { display:flex; align-items:center; gap:calc(6px*var(--d,1)); min-height:22px; padding:1px calc(4px*var(--d,1)); border-radius:6px; pointer-events:auto;
    color:var(--tx1); white-space:nowrap; width:max-content; max-width:100%; }
  .ind-row:hover, .ind-row:focus-within { background:color-mix(in srgb, var(--bg2) 85%, transparent); }
  .ind-row.is-hidden .ind-name, .ind-row.is-hidden .ind-vals { opacity:.45; }
  .ind-name { color:var(--tx0); overflow:hidden; text-overflow:ellipsis; }
  .ind-name b { font-weight:600; }
  .ind-vals { display:flex; gap:calc(6px*var(--d,1)); font-variant-numeric:tabular-nums; }
  .ind-vals .prov { font-style:italic; opacity:.8; }
  .ind-note { color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
  .ind-btns { display:flex; gap:1px; opacity:0; transition:opacity .12s; }
  .ind-row:hover .ind-btns, .ind-row:focus-within .ind-btns, .ind-pane-btns { opacity:1; }
  .ind-btn { width:22px; height:22px; display:grid; place-items:center; border:none; border-radius:5px; padding:0;
    background:transparent; color:var(--tx2); cursor:pointer; }
  .ind-btn:hover { background:color-mix(in srgb, var(--accent) 18%, transparent); color:var(--accent-fg); }
  .ind-btn:focus-visible { outline:2px solid var(--accent); outline-offset:-1px; opacity:1; }
  .ind-btn svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
  .ind-pane-btns { position:absolute; right:70px; z-index:4; display:flex; gap:1px; padding:1px; border-radius:6px;
    background:color-mix(in srgb, var(--bg2) 70%, transparent); }
  .ind-menu { color-scheme:light; position:fixed; z-index:40; min-width:190px; background:#fff; color:#1d1f24; border-radius:10px; padding:calc(5px*var(--d,1));
    box-shadow:0 12px 32px rgba(0,0,0,.45); border-top:3px solid var(--accent); font:calc(13px*var(--fs,1)) system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  .ind-menu button { display:block; width:100%; text-align:left; padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); border:none; border-radius:7px; background:transparent;
    color:inherit; font:inherit; cursor:pointer; }
  .ind-menu button:hover, .ind-menu button:focus-visible { background:var(--accent-wash); outline:none; }
  .ind-menu h4 { margin:4px 10px; font-size:calc(11px*var(--fs,1)); color:#8a8f99; text-transform:uppercase; letter-spacing:.04em; font-weight:600; }
`;

const ICONS = {
  eye: '<path d="M1.5 9s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5S1.5 9 1.5 9z"/><circle cx="9" cy="9" r="2.2"/>',
  eyeOff: '<path d="M1.5 9s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5S1.5 9 1.5 9z"/><path d="M3 15L15 3"/>',
  gear: '<circle cx="9" cy="9" r="2.4"/><path d="M9 1.8v2M9 14.2v2M1.8 9h2M14.2 9h2M3.9 3.9l1.4 1.4M12.7 12.7l1.4 1.4M3.9 14.1l1.4-1.4M12.7 5.3l1.4-1.4"/>',
  x: '<path d="M4.5 4.5l9 9M13.5 4.5l-9 9"/>',
  more: '<circle cx="4" cy="9" r=".9" fill="currentColor"/><circle cx="9" cy="9" r=".9" fill="currentColor"/><circle cx="14" cy="9" r=".9" fill="currentColor"/>',
  up: '<path d="M4.5 11l4.5-4.5 4.5 4.5"/>',
  down: '<path d="M4.5 7l4.5 4.5 4.5-4.5"/>',
  collapse: '<path d="M4 9h10"/>',
  expand: '<rect x="4" y="4" width="10" height="10" rx="1.5"/>',
};
const svg = (name) => `<svg viewBox="0 0 18 18" aria-hidden="true">${ICONS[name]}</svg>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

function addStylesOnce() {
  if (document.getElementById("indicators-renderer-css")) return;
  const el = document.createElement("style");
  el.id = "indicators-renderer-css"; el.textContent = CSS;
  document.head.appendChild(el);
}

/**
 * @param chart  the page's Lightweight Charts chart
 * @param LC     the LightweightCharts module
 * @param opts   { engine, state, wrap, getTimeframe(), getChartKind(), onSettings(uid), onDocs(id),
 *                 feeds, flows }  feeds.acquire(tf) / feeds.release(tf): candle engines for higher timeframes;
 *                 flows.acquire(tf) / flows.release(tf): order-flow stores ({ store, rowSize }) for
 *                 indicators that need volume at each price
 */
export function createIndicatorRenderer(chart, LC, opts) {
  addStylesOnce();
  const { engine, state, wrap } = opts;
  const mounted = new Map();   // uid -> { inst, def, run, series: {key: api}, lines: [] , shown }
  let legends = [];            // DOM boxes, rebuilt with the layout
  let precision = 2;
  let hovered = null;          // crosshair time, or null = latest values
  let frame = 0, dirty = "";
  let menu = null;

  const kindIsTime = () => opts.getChartKind() === "time";
  const paneIndexOf = (paneId) => (paneId === "main" ? 0 : state.panes.findIndex((p) => p.id === paneId) + 1);
  const shown = (inst) => inst.visible && kindIsTime() && state.showsOn(inst, opts.getTimeframe())
    && !(inst.pane !== "main" && state.panes.find((p) => p.id === inst.pane)?.collapsed);

  // ---- series ----------------------------------------------------------------------------------
  function seriesOptions(def, out, st, on, params) {
    const vis = on && st.visible && (!out.when || out.when(params));
    const common = { priceScaleId: look.side, priceLineVisible: false, lastValueVisible: vis && look.indicatorLabels, visible: vis, title: "" };
    if (def.plot === "overlay") common.priceFormat = { type: "price", precision, minMove: 10 ** -precision };
    else common.priceFormat = { type: "price", precision: 2, minMove: 0.01 };
    if (def.range) common.autoscaleInfoProvider = () => ({ priceRange: { minValue: def.range.min, maxValue: def.range.max } });
    const color = onChart(st.color);
    if (out.type === "histogram") return { ...common, color };
    if (out.type === "dots") {
      return { ...common, color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: st.lineWidth, crosshairMarkerVisible: false };
    }
    return { ...common, color, lineWidth: st.lineWidth, lineStyle: st.lineStyle, crosshairMarkerVisible: on, lineType: out.step ? 1 : 0 };
  }
  // Outputs drawn as series (the "object" ones are drawn by the ObjectLayer instead).
  const seriesOutputs = (def) => def.outputs.filter((o) => o.type !== "object");

  // The timeframe this instance is calculated on (the chart's, or a higher one it asked for).
  const calcTfOf = (inst, def) => effectiveTimeframe(def.mtf === false ? null : inst.calcTf, opts.getTimeframe());

  function mount(inst) {
    const def = getIndicator(inst.id);
    const tf = calcTfOf(inst, def);
    let run, mtf = null;
    if (tf !== opts.getTimeframe() && opts.feeds) {
      // Calculated on a higher timeframe's candles, then lined up with the chart (see mtf.js).
      const feed = opts.feeds.acquire(tf);
      const hrun = feed.engine.acquire(def, inst.params);
      mtf = { tf, feed, hrun };
      run = createMtfRun(engine, feed.engine, hrun, TIMEFRAME_SECONDS[opts.getTimeframe()], TIMEFRAME_SECONDS[tf], inst.mtfProvisional);
    } else run = engine.acquire(def, inst.params);
    const m = { inst, def, run, mtf, series: {}, lines: [], fills: [], carrier: null, layer: null, flow: null, objCache: null };
    const pane = paneIndexOf(inst.pane), on = shown(inst);
    for (const out of seriesOutputs(def)) {
      const Type = out.type === "histogram" ? LC.HistogramSeries : LC.LineSeries;
      m.series[out.key] = chart.addSeries(Type, seriesOptions(def, out, inst.style[out.key], on, inst.params), pane);
      if (def.range) m.series[out.key].priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.06 } });
    }
    if (def.outputs.some((o) => o.type === "object")) mountObjects(m);
    const first = m.series[seriesOutputs(def)[0]?.key];
    for (const lv of first ? def.levels ?? [] : []) {
      m.lines.push(first.createPriceLine({ price: lv.value, color: LEVEL_COLOR, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: false, title: "" }));
    }
    (def.fills ?? []).forEach((fill, k) => {
      const prim = new BandFill(chart, m, fill, k, { valueAt, timeAt, shiftOf, shown });
      m.series[fill.between[0]].attachPrimitive(prim);
      m.fills.push(prim);
    });
    mounted.set(inst.uid, m);
    setData(m);
  }

  // Shapes (boxes, levels, labels) are drawn by an ObjectLayer attached to an invisible "carrier"
  // series on the price pane: it holds each candle's close so the layer can turn prices into
  // pixels, and it never changes the price scale.
  function mountObjects(m) {
    if (m.def.needs.includes("volumeAtPrice") && opts.flows) { m.flowTf = opts.getTimeframe(); m.flow = opts.flows.acquire(m.flowTf); }
    m.carrier = chart.addSeries(LC.LineSeries, {
      priceScaleId: look.side, color: "rgba(0,0,0,0)", lineVisible: false, pointMarkersVisible: false, lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false, autoscaleInfoProvider: () => null, title: "",
    }, 0);
    m.layer = new ObjectLayer(chart, {
      objects: () => objectsOf(m),
      style: (key) => { const s = m.inst.style[key]; return s ? { ...s, color: onChart(s.color) } : { visible: false }; },
      shown: () => shown(m.inst),
      precision: () => precision,
    });
    m.carrier.attachPrimitive(m.layer);
  }
  const envOf = (m) => ({ flow: m.flow?.store ?? null, rowSize: m.flow?.rowSize ?? null, precision });
  function objectsOf(m) {
    const key = `${engine.version}|${m.flow?.store.rev ?? ""}|${m.flow?.rowSize ?? ""}`;
    if (m.objCache?.key !== key) {
      let objs = [];
      try { objs = m.run.calc.objects?.(engine.forming, envOf(m)) ?? []; } catch (err) { console.error(`indicator ${m.def.id}:`, err); }
      m.objCache = { key, objs };
    }
    return m.objCache.objs;
  }
  function carrierData() {
    const data = engine.candles.map((c) => ({ time: c.time, value: c.close }));
    if (engine.forming) data.push({ time: engine.forming.time, value: engine.forming.close });
    return data;
  }

  function unmountAll() {
    for (const m of mounted.values()) {
      for (const s of Object.values(m.series)) chart.removeSeries(s);
      if (m.carrier) chart.removeSeries(m.carrier);
      if (m.flow) opts.flows.release(m.flowTf);
      if (m.mtf) { m.mtf.feed.engine.release(m.mtf.hrun); opts.feeds.release(m.mtf.tf); }
      else engine.release(m.run);
    }
    mounted.clear();
  }

  // Candle i's results (i = candles.length is the forming candle), or undefined.
  const valueAt = (m, i) => (i < engine.candles.length ? m.run.values[i] : i === engine.candles.length ? m.run.forming : undefined);
  const barAt = (i) => (i < engine.candles.length ? engine.candles[i] : engine.forming);

  // Chart time for position j. Positions after the last candle (Ichimoku's cloud is drawn ahead)
  // continue the candle spacing into the future; they are only places to draw, not candles.
  function timeAt(j) {
    const candles = engine.candles, f = engine.forming;
    if (j < candles.length) return candles[j].time;
    const lastIdx = candles.length - (f ? 0 : 1);
    const last = f ?? candles[candles.length - 1];
    if (!last) return null;
    if (j === lastIdx) return last.time;
    const step = engine.barSeconds || (candles.length > 1 ? candles[candles.length - 1].time - candles[candles.length - 2].time : 60);
    return last.time + (j - lastIdx) * step;
  }

  function point(m, out, i, time) {
    const v = valueAt(m, i), x = v?.[out.key];
    if (x === null || x === undefined) return { time };
    if (out.type !== "histogram") return { time, value: x };
    const st = m.inst.style[out.key];
    let up = x >= 0;
    if (out.colorBy === "change") { const p = valueAt(m, i - 1)?.[out.key]; up = p === null || p === undefined || x >= p; }
    else if (out.colorBy === "candle") { const b = barAt(i); up = !b || b.close >= b.open; }
    return { time, value: x, color: onChart(up ? st.color : st.negColor) };
  }

  const shiftOf = (m, out) => (out.shift ? out.shift(m.inst.params) : 0);

  function outputData(m, out) {
    const n = engine.candles.length + (engine.forming ? 1 : 0), s = shiftOf(m, out), data = [];
    for (let i = Math.max(0, -s); i < n; i++) {
      const t = timeAt(i + s);
      if (t !== null) data.push(point(m, out, i, t));
    }
    // Lightweight Charts draws a line straight across missing values. For outputs that switch on
    // and off (Supertrend's up/down lines) make the segment leading into a gap invisible: a
    // segment takes the colour of the point it starts from.
    if (out.gaps) {
      for (let k = 0; k < data.length - 1; k++) {
        if (data[k].value !== undefined && data[k + 1].value === undefined) data[k] = { ...data[k], color: "rgba(0,0,0,0)" };
      }
    }
    return data;
  }
  const redrawWhole = (m, out) => !!(shiftOf(m, out) || out.gaps);

  function setData(m) {
    const on = shown(m.inst);
    for (const out of seriesOutputs(m.def)) m.series[out.key].setData(on ? outputData(m, out) : []);
    m.carrier?.setData(on ? carrierData() : []);
    m.layer?.update();
    m.shownClosed = engine.candles.length;
    for (const f of m.fills) f.update();
  }

  function updateTail(m) {
    if (!shown(m.inst)) return;
    const candles = engine.candles, f = engine.forming;
    if (m.carrier) {
      for (let i = m.shownClosed; i < candles.length; i++) m.carrier.update({ time: candles[i].time, value: candles[i].close });
      if (f) m.carrier.update({ time: f.time, value: f.close });
      m.layer.update();
    }
    for (const out of seriesOutputs(m.def)) {
      const s = m.series[out.key];
      // Shifted outputs move points that aren't the last one: redraw them whole (still cheap).
      if (m.mtf || redrawWhole(m, out)) { s.setData(outputData(m, out)); continue; }
      // Only candles that closed since the last draw: older points can't change (and Lightweight
      // Charts only accepts updates to the last point or newer ones).
      for (let i = m.shownClosed; i < candles.length; i++) s.update(point(m, out, i, candles[i].time));
      if (f) s.update(point(m, out, candles.length, f.time));
    }
    m.shownClosed = candles.length;
    for (const fl of m.fills) fl.update();
  }

  // ---- layout: (re)create every indicator series in pane order -----------------------------------
  function layout() {
    closeMenu();
    unmountAll();
    // Overlays first, then pane indicators pane by pane, so pane i is created before pane i+1.
    const order = [...state.instances].sort((a, b) => paneIndexOf(a.pane) - paneIndexOf(b.pane));
    for (const inst of order) mount(inst);
    // Remove panes left over from a previous layout (Lightweight Charts keeps empty ones only if asked).
    while (chart.panes().length > state.panes.length + 1) chart.removePane(chart.panes().length - 1);
    applyPaneSizes();
    renderLegends();
  }

  function applyPaneSizes() {
    const panes = chart.panes();
    const visible = kindIsTime();
    panes[0]?.setStretchFactor(MAIN_FACTOR);
    state.panes.forEach((p, k) => {
      const pane = panes[k + 1];
      if (!pane) return;
      pane.setVisible?.(visible);
      pane.setStretchFactor(p.collapsed ? 0.01 : p.factor);
    });
    // Collapsed panes: a fixed small height (after the factors above have shared out the rest).
    requestAnimationFrame(() => {
      state.panes.forEach((p, k) => { if (p.collapsed && visible) panes[k + 1]?.setHeight(COLLAPSED_PX); });
      positionLegends();
      // The chart lays out its panes on its own next frame; place the legends again after that.
      setTimeout(positionLegends, 50);
    });
  }

  // After the user drags a pane separator, remember the new heights.
  function rememberPaneSizes() {
    const panes = chart.panes();
    const main = panes[0]?.getHeight();
    if (!main) return;
    const factors = {};
    state.panes.forEach((p, k) => {
      const h = panes[k + 1]?.getHeight();
      if (h && !p.collapsed) factors[p.id] = Math.min(10, Math.max(0.05, (MAIN_FACTOR * h) / main));
    });
    state.setFactors(factors);
    positionLegends();
  }

  // ---- legends -------------------------------------------------------------------------------------
  function renderLegends() {
    for (const el of legends) el.remove();
    legends = [];
    const groups = [{ id: "main", insts: state.instances.filter((i) => i.pane === "main") }];
    for (const p of state.panes) groups.push({ id: p.id, pane: p, insts: state.instances.filter((i) => i.pane === p.id) });
    for (const g of groups) {
      const box = document.createElement("div");
      box.className = "ind-legend";
      box.dataset.pane = g.id;
      if (g.id === "main" && !kindIsTime() && state.instances.length) {
        box.innerHTML = `<div class="ind-row ind-note">Indicators are hidden on this chart type: its bricks aren't on a time axis. They come back on any time-based chart type, settings unchanged.</div>`;
      } else if (kindIsTime()) {
        for (const inst of g.insts) box.appendChild(legendRow(inst));
      }
      wrap.appendChild(box);
      legends.push(box);
      if (g.pane && kindIsTime()) {
        const btns = document.createElement("div");
        btns.className = "ind-pane-btns";
        btns.dataset.pane = g.id;
        const k = state.panes.indexOf(g.pane);
        btns.innerHTML =
          (k > 0 ? `<button class="ind-btn" data-act="up" title="Move pane up" aria-label="Move pane up">${svg("up")}</button>` : "") +
          (k < state.panes.length - 1 ? `<button class="ind-btn" data-act="down" title="Move pane down" aria-label="Move pane down">${svg("down")}</button>` : "") +
          `<button class="ind-btn" data-act="collapse" title="${g.pane.collapsed ? "Expand" : "Collapse"} pane" aria-label="${g.pane.collapsed ? "Expand" : "Collapse"} pane" aria-expanded="${!g.pane.collapsed}">${svg(g.pane.collapsed ? "expand" : "collapse")}</button>` +
          `<button class="ind-btn" data-act="close" title="Remove pane and its indicators" aria-label="Remove pane and its indicators">${svg("x")}</button>`;
        btns.onclick = (e) => {
          const act = e.target.closest("button")?.dataset.act;
          if (act === "up" || act === "down") state.movePane(g.id, act === "up" ? -1 : 1);
          else if (act === "collapse") state.setCollapsed(g.id, !g.pane.collapsed);
          else if (act === "close") for (const i of g.insts.slice()) state.remove(i.uid);
        };
        wrap.appendChild(btns);
        legends.push(btns);
      }
    }
    positionLegends();
    updateValues();
  }

  function legendRow(inst) {
    const def = getIndicator(inst.id);
    const row = document.createElement("div");
    const tfHidden = !state.showsOn(inst, opts.getTimeframe());
    row.className = "ind-row" + (shown(inst) ? "" : " is-hidden");
    row.dataset.uid = inst.uid;
    const tf = calcTfOf(inst, def);
    const label = def.label(inst.params) + (tf !== opts.getTimeframe() ? ` · ${tf}` : "");
    const [short, ...rest] = label.split(" ");
    row.innerHTML =
      `<span class="ind-name"><b>${esc(short)}</b> ${esc(rest.join(" "))}</span>` +
      `<span class="ind-vals"></span>` +
      (tfHidden ? `<span class="ind-note">not shown on ${esc(opts.getTimeframe())}</span>` : "") +
      `<span class="ind-btns">` +
      `<button class="ind-btn" data-act="eye" title="${inst.visible ? "Hide" : "Show"}" aria-label="${inst.visible ? "Hide" : "Show"} ${esc(label)}" aria-pressed="${!inst.visible}">${svg(inst.visible ? "eye" : "eyeOff")}</button>` +
      `<button class="ind-btn" data-act="settings" title="Settings" aria-label="Settings for ${esc(label)}">${svg("gear")}</button>` +
      `<button class="ind-btn" data-act="remove" title="Remove" aria-label="Remove ${esc(label)}">${svg("x")}</button>` +
      `<button class="ind-btn" data-act="more" title="More" aria-label="More options for ${esc(label)}" aria-haspopup="menu">${svg("more")}</button>` +
      `</span>`;
    row.onclick = (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "eye") state.setVisible(inst.uid, !inst.visible);
      else if (act === "settings") opts.onSettings(inst.uid);
      else if (act === "remove") state.remove(inst.uid);
      else if (act === "more") openMenu(btn, inst);
    };
    row.ondblclick = (e) => { if (!e.target.closest("button")) opts.onSettings(inst.uid); };
    return row;
  }

  function positionLegends() {
    const base = wrap.getBoundingClientRect();
    const panes = chart.panes();
    for (const el of legends) {
      const paneId = el.dataset.pane;
      const idx = paneIndexOf(paneId);
      const host = panes[idx]?.getHTMLElement?.();
      const top = host ? host.getBoundingClientRect().top - base.top : 0;
      el.style.top = `${Math.round(top + (el.classList.contains("ind-pane-btns") ? 3 : 4))}px`;
      el.hidden = idx < 0 || (idx > 0 && !kindIsTime());
      // A short pane scrolls its legend instead of spilling over the pane below.
      if (!el.classList.contains("ind-pane-btns") && host) el.style.maxHeight = `${Math.max(24, host.getBoundingClientRect().height - 8)}px`;
    }
  }

  // Values in the legend: at the crosshair, or the latest (the forming candle's is provisional).
  function updateValues() {
    const candles = engine.candles, f = engine.forming;
    // Position under the crosshair (or the newest candle). For a shifted output (Ichimoku) the value
    // DRAWN there belongs to an earlier or later candle, so look that one up.
    let base = f ? candles.length : candles.length - 1;
    if (hovered !== null) {
      const idx = findTime(candles, hovered);
      if (idx >= 0) base = idx;
    }
    for (const el of legends) {
      for (const row of el.querySelectorAll(".ind-row[data-uid]")) {
        const m = mounted.get(row.dataset.uid);
        if (!m) continue;
        const digits = m.def.plot === "overlay" ? precision : 2;
        let summary = "";
        if (m.run.calc?.summary) {
          try { summary = m.run.calc.summary(engine.forming, envOf(m)) ?? ""; } catch { summary = ""; }
        }
        row.querySelector(".ind-vals").innerHTML = (summary ? `<span class="ind-note" title="Current state (latest candle)">${esc(summary)}</span>` : "") + seriesOutputs(m.def)
          .filter((o) => m.inst.style[o.key].visible && (!o.when || o.when(m.inst.params)))
          .map((o) => {
            const i = base - shiftOf(m, o);
            const provisional = i === candles.length && !!f && (!m.mtf || m.run.formingProvisional);
            const pt = i >= 0 ? point(m, o, i, 0) : {};
            const color = pt.color ?? onChart(m.inst.style[o.key].color);
            const text = pt.value === undefined ? "n/a" : pt.value.toFixed(digits);
            return `<span style="color:${color}" class="${provisional ? "prov" : ""}" title="${esc(o.title)}${provisional ? " (forming candle, can still change)" : ""}">${text}</span>`;
          }).join("");
      }
    }
  }

  // ---- "more" menu ------------------------------------------------------------------------------
  function openMenu(anchor, inst) {
    closeMenu();
    const def = getIndicator(inst.id);
    menu = document.createElement("div");
    menu.className = "ind-menu";
    menu.setAttribute("role", "menu");
    const targets = state.moveTargets(inst.uid);
    const paneName = (t) => (t === "main" ? "Price chart" : t === "new" ? "New pane" : `Pane with ${state.instances.filter((i) => i.pane === t).map((i) => getIndicator(i.id).shortName).join(", ")}`);
    menu.innerHTML =
      (targets.length ? `<h4>Move to</h4>` + targets.map((t) => `<button role="menuitem" data-move="${esc(t)}">${esc(paneName(t))}</button>`).join("") : "") +
      `<h4>${esc(def.shortName)}</h4><button role="menuitem" data-act="docs">How it's calculated</button>` +
      `<button role="menuitem" data-act="settings">Settings…</button>`;
    menu.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      closeMenu();
      if (b.dataset.move) state.moveToPane(inst.uid, b.dataset.move);
      else if (b.dataset.act === "docs") opts.onDocs(inst.id);
      else if (b.dataset.act === "settings") opts.onSettings(inst.uid);
    };
    menu.onkeydown = (e) => {
      const items = [...menu.querySelectorAll("button")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "Escape") { closeMenu(); anchor.focus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    };
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${Math.min(r.left, innerWidth - menu.offsetWidth - 8)}px`;
    menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
    menu.querySelector("button")?.focus();
    setTimeout(() => document.addEventListener("pointerdown", outside), 0);
  }
  function outside(e) { if (menu && !menu.contains(e.target)) closeMenu(); }
  function closeMenu() {
    document.removeEventListener("pointerdown", outside);
    menu?.remove(); menu = null;
  }

  // ---- wiring ----------------------------------------------------------------------------------
  // Live candles: batch all changes into one chart update per animation frame.
  engine.subscribe((what) => schedule(what));
  function schedule(what) {
    dirty = what === "reset" || dirty === "reset" ? "reset" : "tail";
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const full = dirty === "reset"; dirty = "";
      for (const m of mounted.values()) (full ? setData : updateTail)(m);
      updateValues();
    });
  }

  state.onChange((what) => {
    if (what === "favorites" || what === "templates") return;
    if (what === "factors") return;
    if (what === "panes") { for (const m of mounted.values()) applyVisibility(m); applyPaneSizes(); renderLegends(); return; }
    if (what === "style") {
      for (const m of mounted.values()) applyVisibility(m);
      renderLegends();
      return;
    }
    layout();   // "layout" and "params": rebuild (cheap: a handful of series)
  });

  function applyVisibility(m) {
    m.inst = state.instance(m.inst.uid) ?? m.inst;
    const on = shown(m.inst);
    for (const out of seriesOutputs(m.def)) m.series[out.key].applyOptions(seriesOptions(m.def, out, m.inst.style[out.key], on, m.inst.params));
    setData(m);
  }

  chart.subscribeCrosshairMove((param) => {
    const t = param?.time ?? null;
    if (t === hovered) return;
    hovered = t;
    updateValues();
  });

  new ResizeObserver(() => positionLegends()).observe(wrap);
  wrap.addEventListener("pointerup", () => requestAnimationFrame(rememberPaneSizes));

  layout();

  return {
    /** Chart type or timeframe changed: show/hide what applies. Never deletes settings. */
    refresh() { layout(); },
    /** The theme or a chart setting changed: the same series with other colors. */
    restyle() { for (const m of mounted.values()) applyVisibility(m); updateValues(); requestAnimationFrame(positionLegends); },
    /** A higher-timeframe feed changed: redraw the instances that use it (batched). */
    higherChanged() { if ([...mounted.values()].some((m) => m.mtf)) schedule("tail"); },
    /** New order flow arrived: repaint the indicators that draw it (volume profile). */
    flowChanged() {
      let any = false;
      for (const m of mounted.values()) if (m.flow) { m.layer?.update(); any = true; }
      if (any) updateValues();
    },
    setPrecision(p) { precision = p; for (const m of mounted.values()) applyVisibility(m); updateValues(); },
    /** For tests and the page: which pane group each instance is in, and the scale families. */
    describe: () => state.instances.map((i) => ({ uid: i.uid, pane: paneIndexOf(i.pane), group: scaleGroup(getIndicator(i.id)) })),
  };
}

// ---- Shaded area between two outputs (Bollinger background, Ichimoku cloud) -------------------
// A "series primitive": Lightweight Charts calls draw() whenever it paints, and we paint polygons
// between the two lines, behind the series, using the chart's own time and price coordinates.
class BandFill {
  constructor(chart, m, fill, index, helpers) {
    Object.assign(this, { chart, m, fill, index, h: helpers, series: null, requestUpdate: null });
    this.view = { zOrder: () => "bottom", renderer: () => ({ draw: () => {}, drawBackground: (target) => this.draw(target) }) };
  }
  attached({ series, requestUpdate }) { this.series = series; this.requestUpdate = requestUpdate; }
  detached() { this.series = null; }
  paneViews() { return [this.view]; }
  updateAllViews() {}
  update() { this.requestUpdate?.(); }

  draw(target) {
    const { m, fill, h, series } = this;
    const st = m.inst.style.fills?.[this.index];
    if (!series || !st?.visible || !h.shown(m.inst)) return;
    const [ka, kb] = fill.between;
    const out = m.def.outputs.find((o) => o.key === ka);
    const shift = h.shiftOf(m, out);
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const n = (m.run.values.length) + (m.run.forming ? 1 : 0);
    const pts = [];
    for (let i = Math.max(0, -shift); i < n; i++) {
      const v = h.valueAt(m, i), a = v?.[ka], b = v?.[kb];
      const t = h.timeAt(i + shift);
      if (a === null || a === undefined || b === null || b === undefined || t === null) { pts.push(null); continue; }
      const x = ts.timeToCoordinate(t);
      if (x === null) { pts.push(null); continue; }
      pts.push({ x, ya: series.priceToCoordinate(a), yb: series.priceToCoordinate(b), up: a >= b });
    }
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const pos = hexToRgba(st.color, st.opacity), neg = hexToRgba(st.negColor, st.opacity);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i];
        if (!p || !q || p.ya === null || q.ya === null || p.yb === null || q.yb === null) continue;
        if (Math.max(p.x, q.x) * hr < 0 || Math.min(p.x, q.x) * hr > bitmapSize.width) continue;
        ctx.fillStyle = p.up ? pos : neg;
        ctx.beginPath();
        ctx.moveTo(p.x * hr, p.ya * vr); ctx.lineTo(q.x * hr, q.ya * vr);
        ctx.lineTo(q.x * hr, q.yb * vr); ctx.lineTo(p.x * hr, p.yb * vr);
        ctx.closePath(); ctx.fill();
      }
    });
  }
}

function hexToRgba(hex, opacity) {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${(opacity ?? 10) / 100})`;
}

function findTime(candles, t) {
  let lo = 0, hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, x = candles[mid].time;
    if (x === t) return mid;
    if (x < t) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}
