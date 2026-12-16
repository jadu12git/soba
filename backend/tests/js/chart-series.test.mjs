// Tests for static/chart-series.js with a fake chart (no browser needed).
// The fake records what the code asks the chart to do, so we can check: switching type reuses the
// same candles, stale/duplicate messages are ignored, and live updates are incremental.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createChartSeries } from "../../src/soba/static/chart-series.js";

function fakeSeries(kind) {
  const s = {
    kind, data: [], setDataCalls: 0, updateCalls: 0, lines: [], options: {},
    setData(d) { s.data = d.slice(); s.setDataCalls++; },
    update(p) {
      s.updateCalls++;
      const last = s.data[s.data.length - 1];
      if (last && p.time < last.time) throw new Error("update older than last point");
      if (last && p.time === last.time) s.data[s.data.length - 1] = p; else s.data.push(p);
    },
    applyOptions(o) { Object.assign(s.options, o); },
    createPriceLine(o) { const l = { ...o, applyOptions(x) { Object.assign(l, x); } }; s.lines.push(l); return l; },
    removePriceLine(l) { s.lines = s.lines.filter((x) => x !== l); },
  };
  return s;
}

function fakeChart() {
  const range = { from: 0, to: 50 };
  const chart = {
    series: [], removed: [],
    addSeries(def, opts) { const s = fakeSeries(def); s.options = { ...opts }; chart.series.push(s); return s; },
    addCustomSeries(view, opts) { const s = fakeSeries("custom"); s.view = view; s.options = { ...opts }; chart.series.push(s); return s; },
    removeSeries(s) { chart.series = chart.series.filter((x) => x !== s); chart.removed.push(s); },
    applyOptions() {},
    priceScale() { return { applyOptions() {} }; },
    timeScale() {
      return {
        getVisibleLogicalRange: () => ({ ...range }), setVisibleLogicalRange(r) { Object.assign(range, r); },
        scrollToRealTime() {}, fitContent() {}, subscribeVisibleLogicalRangeChange() {},
      };
    },
  };
  return chart;
}

const LC = {
  CandlestickSeries: "candles", BarSeries: "bars", LineSeries: "line", AreaSeries: "area", BaselineSeries: "baseline",
  HistogramSeries: "histogram", LineType: { WithSteps: 1 }, LineStyle: { Dotted: 1 }, customSeriesDefaultOptions: {},
};
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);

// Server-style candles: t in ms, prices as strings.
const raw = (i, o, h, l, c, v = 5) => ({ t: i * 60000, o: String(o), h: String(h), l: String(l), c: String(c), v, n: 1 });
const history = (n, start = 100) => Array.from({ length: n }, (_, i) => raw(i + 1, start + i, start + i + 1, start + i - 1, start + i + 0.5));
const priceSeries = (chart) => chart.series.find((s) => s.kind !== "histogram");
const volumeSeries = (chart) => chart.series.find((s) => s.kind === "histogram");

test("starts with one price series and one volume series", () => {
  const chart = fakeChart();
  createChartSeries(chart, LC, { type: "candles" });
  assert.equal(chart.series.length, 2);
});

test("switching chart type swaps only the price series and reuses the same candles", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "candles" });
  view.setSnapshot(history(20), raw(21, 120, 121, 119, 120.5));
  for (const id of ["bars", "hollow", "line", "lineMarkers", "stepLine", "area", "baseline", "hlcArea", "columns", "highLow", "volumeCandles", "heikinAshi", "footprint", "tpo", "sessionVolumeProfile", "candles"]) {
    view.setType(id);
    assert.equal(chart.series.length, 2, id);
    assert.equal(priceSeries(chart).data.length, 21, id);           // 20 closed + forming
    assert.equal(volumeSeries(chart).data.length, ["footprint", "tpo"].includes(id) ? 0 : 21, id);  // footprint and TPO hide volume bars
  }
  assert.equal(view.type, "candles");
});

test("unknown chart type falls back to candles", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "doesNotExist" });
  assert.equal(view.type, "candles");
  view.setType("footprintTypo");
  assert.equal(view.type, "candles");
});

test("live updates are incremental and ignore stale, duplicate and out-of-order messages", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "candles" });
  view.setSnapshot(history(10), raw(11, 110, 111, 109, 110));
  const s = priceSeries(chart);
  const fullDraws = s.setDataCalls;
  view.onCandle(raw(11, 110, 112, 109, 111), false);               // forming candle changes
  view.onCandle(raw(11, 110, 112, 109, 111.5), true);              // closes
  view.onCandle(raw(11, 110, 112, 109, 99), true);                 // duplicate close: ignored
  view.onCandle(raw(5, 1, 1, 1, 1), false);                        // stale: ignored
  view.onCandle(raw(12, 111.5, 112, 111, 111.7), false);           // next candle forming
  assert.equal(s.setDataCalls, fullDraws, "no full redraws for normal ticks");
  assert.equal(s.data.length, 12);
  assert.equal(s.data[10].close, 111.5);
  assert.equal(s.data[11].close, 111.7);
});

test("a missed close message still commits the old forming candle", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "line" });
  view.setSnapshot(history(3), raw(4, 103, 104, 102, 103));
  view.onCandle(raw(5, 104, 105, 103, 104), false);                // candle 4 never got final=true
  assert.deepEqual(priceSeries(chart).data.map((p) => p.time), [60, 120, 180, 240, 300]);
});

test("Heikin Ashi live points match the batch result once candles close", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "heikinAshi" });
  const all = history(12);
  view.setSnapshot(all.slice(0, 8), null);
  for (const c of all.slice(8)) { view.onCandle(c, false); view.onCandle(c, true); }
  const live = priceSeries(chart).data;
  view.setSnapshot(all, null);                                     // rebuild from scratch
  assert.deepEqual(priceSeries(chart).data, live);
});

test("Renko bricks use evenly spaced positions, and provisional bricks can disappear", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "renko", options: { brickMethod: "fixed", brickSize: 1, atrLength: 14 }, tickSize: 0.5, precision: 1 });
  view.setSnapshot([raw(1, 100, 100, 100, 100), raw(2, 100, 102, 100, 102)], null);
  const s = priceSeries(chart);
  assert.deepEqual(s.data.map((p) => [p.time, p.open, p.close]), [[1, 100, 101], [2, 101, 102]]);
  assert.equal(volumeSeries(chart).data.length, 0, "no time-based volume bars under bricks");
  view.onCandle(raw(3, 102, 104, 102, 104), false);                // forming: two provisional bricks
  assert.equal(s.data.length, 4);
  view.onCandle(raw(3, 102, 104, 102, 102.5), false);              // price came back: they vanish
  assert.equal(s.data.length, 2);
  view.onCandle(raw(3, 102, 104, 102, 103), true);                 // closes with one brick
  assert.deepEqual(s.data.map((p) => [p.time, p.open, p.close]), [[1, 100, 101], [2, 101, 102], [3, 102, 103]]);
});

test("no bid/ask lines on the chart (the price axis stays clean), but the quote is kept", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "candles" });
  view.setSnapshot(history(5), null);
  view.setQuote(104, 105);
  view.setType("line");
  view.setQuote(104.5, 105.5);
  const lines = priceSeries(chart).lines;
  assert.deepEqual(lines, []);
  assert.deepEqual(view.quote, { bid: 104.5, ask: 105.5 });
});

test("empty and single-candle data", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "renko" });
  view.setSnapshot([], null);
  assert.equal(priceSeries(chart).data.length, 0);
  for (const id of ["lineBreak", "heikinAshi", "baseline", "hollow"]) {
    view.setType(id);
    view.setSnapshot([raw(1, 5, 6, 4, 5.5)], null);
    assert.ok(priceSeries(chart).data.length <= 1, id);
  }
});

// ---- Order flow chart types (footprint, TPO, session volume profile) ----------------------------
const flowRaw = (i, rows) => ({ t: i * 60000, complete: true, rows: rows.map(([p, b, s, n = 1]) => [String(p), b, s, n]) });
const paint = (chart) => {
  // Runs the custom series' painter against a recording canvas and returns the calls it made.
  const s = priceSeries(chart), calls = [];
  const ctx = new Proxy({ canvas: { height: 400 } }, {
    get: (o, k) => (k in o ? o[k] : (...a) => calls.push([k, ...a])),
    set: (o, k, v) => { o[k] = v; return true; },
  });
  // Like Lightweight Charts, hand the renderer each point WITHOUT its time.
  const bars = s.data.map(({ time, ...p }, i) => ({ x: 10 + i * 80, time: i, originalData: p }));
  s.view.update({ bars, barSpacing: 80, visibleRange: { from: 0, to: bars.length }, conflationFactor: 1 });
  s.view.renderer().draw({ useBitmapCoordinateSpace: (fn) => fn({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1, bitmapSize: { width: 800, height: 400 } }) }, (p) => 400 - (p - 95) * 30);   // 30 px per price unit
  return calls;
};

test("order-flow types say what to subscribe to; other types ask for nothing", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "candles", tf: "5m" });
  assert.equal(view.orderFlowRequest, null);
  view.setType("footprint", { rowTicks: 4 });
  assert.deepEqual(view.orderFlowRequest, { tf: "5m", row: 4, rows: 12, history: 1000 });
  view.setType("sessionVolumeProfile", { session: "4h", rows: 30, valueArea: 70 });
  assert.deepEqual(view.orderFlowRequest, { tf: "4h", row: 0, rows: 30, history: 22 });  // 1000 x 5m = 83h -> 21 sessions + 1
  view.setType("tpo", { sessionLength: "1d", letterPeriod: "30m", rowTicks: 0, valueArea: 70 });
  assert.deepEqual(view.orderFlowRequest, { tf: "30m", row: 0, rows: 4, history: 240 });  // 5 days of 30m letters
  view.setType("tpo", {});                                // auto: 5m chart -> 4h sessions, 15m letters
  assert.deepEqual(view.orderFlowRequest, { tf: "15m", row: 0, rows: 4, history: 352 });  // 22 sessions x 16
  view.setTimeframe("1d");                     // a session can't be shorter than a candle
  view.setType("sessionVolumeProfile", { session: "1h", rows: 40, valueArea: 70 });
  assert.equal(view.orderFlowRequest.tf, "1d");
  view.setType("line");
  assert.equal(view.orderFlowRequest, null);
});

test("footprint: candles stay the same data; order flow is drawn only where it exists", async () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "footprint", tf: "1m" });
  view.setSnapshot(history(3), raw(4, 103, 104, 102, 103.5));
  assert.equal(priceSeries(chart).data.length, 4);
  view.setOrderFlow({ row_size: "1", footprints: [flowRaw(2, [[100, 5, 1], [101, 2, 9]])], forming: flowRaw(4, [[103, 1, 1]]) });
  assert.match(view.info, /Rows of 1\.00/);
  const calls = paint(chart);
  const texts = calls.filter((c) => c[0] === "fillText").map((c) => c[1]);
  assert.ok(texts.includes("5") && texts.includes("9"), texts.join(","));   // candle 2's sell | buy numbers
  assert.ok(texts.includes("-3"));                                           // its delta: 7 - 10
  // A live update replaces the forming candle's footprint.
  view.onOrderFlow(flowRaw(4, [[103, 7, 1]]));
  assert.ok(paint(chart).some((c) => c[0] === "fillText" && c[1] === "7"));
});

test("switching timeframe drops footprints of the old timeframe", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "footprint", tf: "1m" });
  view.setSnapshot(history(3), null);
  view.setOrderFlow({ row_size: "1", footprints: [flowRaw(1, [[100, 5, 1]])], forming: null });
  view.setTimeframe("5m");
  assert.ok(!paint(chart).some((c) => c[0] === "fillText"));                  // nothing left to draw
  assert.match(view.info, /Loading order flow/);
});

test("session volume profile draws POC and value area lines only for complete sessions", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "sessionVolumeProfile", tf: "1m", options: { session: "1h", rows: 40, valueArea: 70 } });
  view.setSnapshot(history(3), null);
  view.setOrderFlow({ row_size: "1", footprints: [flowRaw(0, [[100, 10, 10], [101, 1, 1]])], forming: null });
  const labels = paint(chart).filter((c) => c[0] === "fillText").map((c) => c[1]);
  assert.deepEqual(labels.sort(), ["POC", "VAH", "VAL"]);
  view.setOrderFlow({ row_size: "1", footprints: [{ ...flowRaw(0, [[100, 10, 10]]), complete: false }], forming: null });
  assert.equal(paint(chart).filter((c) => c[0] === "fillText").length, 0);
});

test("TPO: one profile per session on its own time span, no candles underneath", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "tpo", tf: "1m", options: {} });   // auto: 1h sessions, 5m letters
  view.setSnapshot(Array.from({ length: 130 }, (_, i) => raw(i, 100, 101, 99, 100.5)), null);
  // Two sessions (0:00 and 1:00), each with two 5-minute letter periods.
  const p = (min, rows) => ({ t: min * 60000, complete: true, rows: rows.map((r) => [String(r), 1, 1, 30]) });
  view.setOrderFlow({ row_size: "0.5", footprints: [p(0, [100, 100.5]), p(5, [100]), p(60, [99.5, 100]), p(65, [100])], forming: null });
  const calls = paint(chart);
  assert.equal(calls.filter((c) => c[0] === "clip").length, 2);                   // each session clipped to itself
  const letters = calls.filter((c) => c[0] === "fillText" && /^[A-Za-z]$/.test(c[1]));
  assert.equal(letters.map((c) => c[1]).sort().join(""), "AAAABB");                 // A, A, B per session
  // Session 2's letters start at its own first candle (index 60), not at the left of the screen.
  const xs = letters.map((c) => c[2]);
  assert.ok(Math.min(...xs) < 80 && Math.max(...xs) > 60 * 80 - 40, xs.join(","));
  assert.equal(calls.filter((c) => c[0] === "fillText" && c[1] === "POC").length, 2);
});
