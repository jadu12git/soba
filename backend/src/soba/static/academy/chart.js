// The Academy's educational chart: Lightweight Charts (the same library as the trading chart) in
// its own small instance, so lessons never touch the live chart, its drawings or its indicators.
//
// It shows scenario candles from the server (only the candles a learner may see), switches chart
// type (candles, bars, line, Heikin Ashi), and in an exercise turns clicks into candle + price
// coordinates: mark points, draw a zone (two clicks) or a line (two clicks). Grading happens on the
// server in candle/price coordinates, so zoom level and screen size never change a result.
// A table of every candle (and keyboard inputs for points) is the accessible alternative.

import { heikinAshi, UP, DOWN } from "../chart-types.js";
import { esc, snapPoint, togglePoint, zoneFrom, roundPrice, nearestCandle, aggregate, tfSeconds } from "./model.js";

const TYPES = [
  ["candles", "Candles"],
  ["bars", "Bars"],
  ["line", "Line"],
  ["heikin_ashi", "Heikin Ashi"],
];
const MODE_TEXT = {
  view: "",
  point: "Click candles to mark points (click again to remove)",
  zone: "Click twice: the zone's bottom and top",
  line: "Click twice: the line's two points",
};

const num = (c) => ({ time: c.time, open: +c.open, high: +c.high, low: +c.low, close: +c.close });
const fmtT = (s) => new Date(s * 1000).toISOString().slice(11, 16);

/**
 * opts: { mode: view|point|zone|line, side (high|low for snapping), allowTypes, annotations,
 *         markers [{label, price}], highlight (time), onChange(state), tall, label }
 * Returns { state, reveal(candles), setOverlay(o), lock(), destroy() }.
 */
export function createEduChart(box, LC, data, opts = {}) {
  const base = data.candles ?? [];
  let candles = base;
  const tick = data.tick_size ?? "0.01";
  const precision = data.precision ?? 2;
  const types = TYPES.filter(([id]) => !opts.allowTypes || opts.allowTypes.includes(id));
  let type = "candles", locked = false;
  const state = { points: [], p1: null, p2: null, low: null, high: null, clicks: [] };
  const id = `acx${Math.random().toString(36).slice(2, 8)}`;

  box.innerHTML = `
    <div class="ac-chart-tools" role="toolbar" aria-label="Chart type">
      ${types.map(([t, l]) => `<button type="button" data-t="${t}" aria-pressed="${t === type}">${l}</button>`).join("")}
      ${opts.timeframes ? `<span class="jr-small jr-muted" style="margin-left:6px">Timeframe</span>${opts.timeframes.map((f) => `<button type="button" data-tf="${f}" aria-pressed="${f === data.timeframe}">${f}</button>`).join("")}` : ""}
      <span class="grow"></span>
      ${opts.mode && opts.mode !== "view" ? '<button type="button" class="clear">Clear marks</button>' : ""}
      <button type="button" class="fit">Fit</button>
    </div>
    <div class="ac-chart${opts.tall ? " tall" : ""}">
      <div class="host" role="img" aria-label="${esc(opts.label ?? `Chart of ${candles.length} simulated candles`)}"></div>
      ${MODE_TEXT[opts.mode ?? "view"] ? `<span class="mode" aria-hidden="true">${MODE_TEXT[opts.mode]}</span>` : ""}
      <span class="sim">Simulated</span>
    </div>
    <p class="ac-ht jr-small jr-muted" aria-live="polite"></p>
    <details class="ac-alt"><summary>Candle table and keyboard input (accessible alternative)</summary>
      ${opts.mode && opts.mode !== "view" ? `<div class="ac-row" style="margin:6px 0">
        <label>Candle <select class="kc">${candles.map((c, i) => `<option value="${i}">#${i + 1} ${fmtT(c.time)}</option>`).join("")}</select></label>
        <label>Price <input class="kp" type="text" inputmode="decimal" size="9" aria-describedby="${id}-h"></label>
        <button type="button" class="jr-ibtn kadd">Add point</button>
        <span id="${id}-h" class="jr-small jr-muted">Choose a candle, type a price (e.g. its high), then Add.</span>
      </div>` : ""}
      <div style="max-height:220px;overflow:auto"><table><thead><tr><th>#</th><th>Time (sim, UTC)</th><th>Open</th><th>High</th><th>Low</th><th>Close</th></tr></thead>
      <tbody>${candles.map((c, i) => `<tr><td>${i + 1}</td><td>${fmtT(c.time)}</td><td>${c.open}</td><td>${c.high}</td><td>${c.low}</td><td>${c.close}</td></tr>`).join("")}</tbody></table></div>
    </details>`;
  const host = box.querySelector(".host");
  const chart = LC.createChart(host, {
    autoSize: true,
    layout: { background: { color: "#12151b" }, textColor: "#c9ced6", attributionLogo: false },
    grid: { vertLines: { color: "#1b1f27" }, horzLines: { color: "#1b1f27" } },
    timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#2a303c" },
    rightPriceScale: { borderColor: "#2a303c" },
    crosshair: { mode: LC.CrosshairMode?.Normal ?? 0 },
    localization: { priceFormatter: (p) => (+p).toFixed(precision) },
  });
  let series = null, markersApi = null, revealSeries = null, line = null;
  let priceLines = [];
  let bars = candles.map(num);
  let revealed = [];

  function makeSeries() {
    if (series) chart.removeSeries(series);
    if (type === "line") series = chart.addSeries(LC.LineSeries, { color: "#ffb27a", lineWidth: 2 });
    else if (type === "bars") series = chart.addSeries(LC.BarSeries, { upColor: UP, downColor: DOWN });
    else series = chart.addSeries(LC.CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
    const src = type === "heikin_ashi" ? heikinAshi(bars) : bars;
    series.setData(type === "line" ? src.map((b) => ({ time: b.time, value: b.close })) : src);
    markersApi = LC.createSeriesMarkers ? LC.createSeriesMarkers(series, []) : null;
    priceLines = [];
    drawOverlay();
    box.querySelector(".ac-ht").textContent = type === "heikin_ashi"
      ? "Heikin Ashi averages candles: its open and close are calculated, not prices you could trade at. Exercises are graded on the real candles."
      : "";
  }

  function drawOverlay() {
    for (const l of priceLines) series.removePriceLine(l);
    priceLines = [];
    const mk = [];
    if (opts.highlight) mk.push({ time: opts.highlight, position: "aboveBar", color: "#ff7a1a", shape: "arrowDown", text: "this candle" });
    for (const m of opts.markers ?? []) {
      priceLines.push(series.createPriceLine({ price: +m.price, color: "#7fb3ff", lineStyle: 2, lineWidth: 1, title: m.label, axisLabelVisible: true }));
    }
    const ann = opts.annotations ?? {};
    for (const z of ann.zones ?? []) {
      priceLines.push(series.createPriceLine({ price: +z.low, color: "#ffc65c", lineStyle: 1, lineWidth: 1, title: z.label ?? "" }));
      priceLines.push(series.createPriceLine({ price: +z.high, color: "#ffc65c", lineStyle: 1, lineWidth: 1, title: "" }));
    }
    for (const s of ann.swings ?? []) mk.push({ time: s.time, position: s.side === "high" ? "aboveBar" : "belowBar", color: s.side === "high" ? "#ffb4b0" : "#8fd3b6", shape: "circle", text: s.label ?? (s.side === "high" ? "SH" : "SL") });
    for (const p of state.points) mk.push({ time: p.time, position: opts.side === "low" ? "belowBar" : "aboveBar", color: "#ff7a1a", shape: opts.side === "low" ? "arrowUp" : "arrowDown", text: p.price });
    if (state.low != null) priceLines.push(series.createPriceLine({ price: +state.low, color: "#ff7a1a", lineWidth: 2, title: "zone low" }));
    if (state.high != null) priceLines.push(series.createPriceLine({ price: +state.high, color: "#ff7a1a", lineWidth: 2, title: "zone high" }));
    if (state.clicks.length === 1 && opts.mode === "zone") priceLines.push(series.createPriceLine({ price: +state.clicks[0], color: "#ff7a1a", lineStyle: 2, lineWidth: 1, title: "first click" }));
    mk.sort((a, b) => a.time - b.time);
    markersApi?.setMarkers(mk);
    if (line) { chart.removeSeries(line); line = null; }
    const pts = [state.p1, state.p2].filter(Boolean).sort((a, b) => a.time - b.time);
    if (pts.length) {
      line = chart.addSeries(LC.LineSeries, { color: "#ff7a1a", lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
      if (pts.length === 2) {
        // extend the line across the chart in candle coordinates
        const i1 = nearestCandle(candles, pts[0].time), i2 = nearestCandle(candles, pts[1].time);
        const slope = (+pts[1].price - +pts[0].price) / Math.max(1, i2 - i1);
        const all = [...candles, ...revealed];
        line.setData(all.slice(i1).map((c, k) => ({ time: c.time, value: +pts[0].price + slope * k })));
      } else line.setData([{ time: pts[0].time, value: +pts[0].price }]);
    }
  }

  function changed() { drawOverlay(); opts.onChange?.({ ...state }); }

  function pick(time, price) {
    if (locked || !opts.mode || opts.mode === "view" || time == null || price == null) return;
    if (opts.mode === "point") {
      const p = snapPoint(candles, time, price, { tick, precision, side: opts.side });
      if (p) state.points = togglePoint(state.points, p);
    } else if (opts.mode === "zone") {
      const pr = roundPrice(price, tick, precision);
      state.clicks.push(pr);
      if (state.clicks.length === 2) {
        Object.assign(state, zoneFrom(state.clicks[0], state.clicks[1], precision));
        state.clicks = [];
      } else { state.low = state.high = null; }
    } else if (opts.mode === "line") {
      const p = snapPoint(candles, time, price, { tick, precision, side: opts.side, snapFrac: 0.25 });
      if (!p) return;
      if (!state.p1 || state.p2) { state.p1 = p; state.p2 = null; } else state.p2 = p;
    }
    changed();
  }

  chart.subscribeClick((param) => {
    if (!param.point) return;
    const time = param.time ?? chart.timeScale().coordinateToTime(param.point.x);
    const price = series.coordinateToPrice(param.point.y);
    pick(typeof time === "number" ? time : null, price);
  });

  box.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => {
    type = b.dataset.t;
    box.querySelectorAll("[data-t]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    makeSeries();
    if (revealed.length) showReveal();
  }));
  box.querySelectorAll("[data-tf]").forEach((b) => (b.onclick = () => {
    const f = b.dataset.tf;
    candles = f === data.timeframe ? base : aggregate(base, tfSeconds(f), precision);
    bars = candles.map(num);
    box.querySelectorAll("[data-tf]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    makeSeries();
    chart.timeScale().fitContent();
    box.querySelector(".ac-ht").textContent = `${candles.length} candles of ${f}: the same simulated prices, regrouped.`;
  }));
  box.querySelector(".fit").onclick = () => chart.timeScale().fitContent();
  const clear = box.querySelector(".clear");
  if (clear) clear.onclick = () => {
    if (locked) return;
    Object.assign(state, { points: [], p1: null, p2: null, low: null, high: null, clicks: [] });
    changed();
  };
  const kadd = box.querySelector(".kadd");
  if (kadd) kadd.onclick = () => {
    const c = candles[+box.querySelector(".kc").value];
    const p = box.querySelector(".kp").value.trim();
    if (!c || !p || Number.isNaN(+p)) { box.querySelector(".ac-ht").textContent = "Type a price as a number."; return; }
    pick(c.time, +p);
    box.querySelector(".ac-ht").textContent = `Added: candle at ${fmtT(c.time)}, price ${p}.`;
  };

  function showReveal() {
    if (revealSeries) chart.removeSeries(revealSeries);
    revealSeries = chart.addSeries(LC.CandlestickSeries, { upColor: "rgba(38,166,154,.45)", downColor: "rgba(239,83,80,.45)", borderVisible: false, wickUpColor: "rgba(38,166,154,.45)", wickDownColor: "rgba(239,83,80,.45)", lastValueVisible: false, priceLineVisible: false });
    revealSeries.setData(revealed.map(num));
    drawOverlay();
    chart.timeScale().fitContent();
  }

  makeSeries();
  chart.timeScale().fitContent();
  return {
    state,
    /** Candles after the visible ones, shown faded once an answer was submitted. */
    reveal(more) { revealed = more ?? []; if (revealed.length) showReveal(); },
    lock() { locked = true; },
    destroy() { chart.remove(); },
  };
}
