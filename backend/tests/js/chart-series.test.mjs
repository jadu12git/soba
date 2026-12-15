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
  for (const id of ["bars", "hollow", "line", "lineMarkers", "stepLine", "area", "baseline", "hlcArea", "columns", "highLow", "volumeCandles", "heikinAshi", "candles"]) {
    view.setType(id);
    assert.equal(chart.series.length, 2, id);
    assert.equal(priceSeries(chart).data.length, 21, id);           // 20 closed + forming
    assert.equal(volumeSeries(chart).data.length, 21, id);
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

test("bid/ask lines move to the new series when the chart type changes", () => {
  const chart = fakeChart();
  const view = createChartSeries(chart, LC, { type: "candles" });
  view.setSnapshot(history(5), null);
  view.setQuote(104, 105);
  view.setType("line");
  view.setQuote(104.5, 105.5);
  const lines = priceSeries(chart).lines;
  assert.deepEqual(lines.map((l) => [l.title, l.price]), [["bid", 104.5], ["ask", 105.5]]);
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
