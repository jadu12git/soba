// Chart series: draws the market on the chart in whichever chart type is selected, and keeps it
// up to date as candles stream in.
//
// The page creates the chart ONCE. When you switch chart type, this file swaps only the price
// series on that chart (the chart itself, its crosshair, zoom, price scale and the bid/ask lines
// stay). It keeps its own copy of the raw candles the server sent, so a switch never needs a new
// subscription and never asks the server for anything: the market keeps running untouched.
//
//   import { createChartSeries } from "/static/chart-series.js";
//   const view = createChartSeries(chart, LightweightCharts, { type: "candles" });
//   view.setSnapshot(candlesFromServer, formingCandle);   // after a (re)subscribe
//   view.onCandle(candle, isFinal);                       // every live candle message
//   view.setType("renko", { brickMethod: "atr", ... });   // from the chart type menu
//
// Pieces:
//   * the raw candle store (closed candles + the one still forming), with protection against
//     duplicate, stale and out-of-order messages;
//   * per chart type, how to turn candles into points (from chart-types.js) and which
//     Lightweight Charts series draws them;
//   * a custom series for the types Lightweight Charts doesn't have built in (columns, high-low,
//     HLC area, volume candles);
//   * incremental updates: closed candles are converted once and cached; each live tick only
//     recomputes the forming candle's point(s).

import { C, alpha } from "./theme.js";
import { look } from "./chart-look.js";
import { chartTime, chartTick } from "./format.js";
import {
  getChartType, DEFAULT_TYPE, UP, DOWN, normalizeCandle, ohlcPoint, closePoint, hollowPoint, customPoint,
  heikinAshiPoint, renkoBrickSize, createRenko, createLineBreak, bricksToPoints, decimalsOf, defaultOptions,
} from "./chart-types.js";
import { OrderFlowView } from "./order-flow-series.js";
import { createFootprintStore, tfMs, largerTf, autoTpoSession, autoTpoPeriod, SESSION_CHOICES, PERIOD_CHOICES } from "./order-flow.js";

const MAX_CANDLES = 6000;   // keep at most this many closed candles in memory, then trim to KEEP_CANDLES
const KEEP_CANDLES = 5000;

// ---- Custom series: columns, high-low, HLC area, volume candles ---------------------------
// Lightweight Charts lets a page draw its own series on the chart's canvas. The chart tells us
// where each bar's x is and gives a price -> y converter; we draw. All drawing is in "bitmap"
// pixels (real screen pixels), so it stays sharp on Retina screens.
class SobaCustomView {
  constructor(mode, baseOptions) { this._mode = mode; this._base = baseOptions; this._data = null; }
  renderer() { return { draw: (target, toY) => this._draw(target, toY) }; }
  update(data) { this._data = data; }
  // The prices the chart uses to fit the price scale; the last one is the "current" price label.
  priceValueBuilder(p) { return this._mode === "columns" ? [p.close] : [p.low, p.high, p.close]; }
  isWhitespace(p) { return p.close === undefined; }
  defaultOptions() { return { ...this._base }; }

  _draw(target, toY) {
    const d = this._data, mode = this._mode;
    if (!d || !d.visibleRange || !d.bars.length) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const { from, to } = d.visibleRange;
      const bars = d.bars.slice(from, to).filter((b) => b.originalData.close !== undefined);
      const spacing = d.barSpacing * (d.conflationFactor || 1) * hr;
      const y = (price) => Math.round(toY(price) * vr);
      const X = (b) => Math.round(b.x * hr);
      if (mode === "hlcArea") return drawHlcArea(ctx, bars, X, y, hr);
      let maxVol = 1;
      if (mode === "volumeCandles") for (const b of bars) maxVol = Math.max(maxVol, b.originalData.volume || 0);
      for (const b of bars) {
        const p = b.originalData, x = X(b);
        const color = mode === "volumeCandles" ? (p.close >= p.open ? UP : DOWN) : (p.up ? UP : DOWN);
        ctx.fillStyle = color;
        if (mode === "columns") {
          const w = Math.max(1, Math.floor(spacing * 0.7));
          const top = y(p.close);
          ctx.globalAlpha = 0.85;
          ctx.fillRect(x - (w >> 1), top, w, bitmapSize.height - top);
          ctx.globalAlpha = 1;
        } else if (mode === "highLow") {
          const w = Math.max(1, Math.floor(spacing * 0.6)), top = y(p.high), bottom = y(p.low);
          ctx.globalAlpha = 0.35;
          ctx.fillRect(x - (w >> 1), top, w, Math.max(1, bottom - top));
          ctx.globalAlpha = 1;
          ctx.fillRect(x - (w >> 1), top, w, Math.max(1, Math.round(vr)));             // high edge
          ctx.fillRect(x - (w >> 1), bottom, w, Math.max(1, Math.round(vr)));          // low edge
        } else if (mode === "volumeCandles") {
          // Body width shows this candle's simulated volume compared with the biggest volume on screen.
          const w = Math.max(1, Math.floor(spacing * 0.9 * (p.volume || 0) / maxVol));
          const wick = Math.max(1, Math.floor(hr));
          ctx.fillRect(x - (wick >> 1), y(p.high), wick, Math.max(1, y(p.low) - y(p.high)));
          const top = y(Math.max(p.open, p.close)), bottom = y(Math.min(p.open, p.close));
          ctx.fillRect(x - (w >> 1), top, w, Math.max(1, bottom - top));
        }
      }
    });
  }
}

function drawHlcArea(ctx, bars, X, y, hr) {
  if (!bars.length) return;
  // Shaded band between each candle's high and low.
  ctx.beginPath();
  bars.forEach((b, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(b), y(b.originalData.high)));
  for (let i = bars.length - 1; i >= 0; i--) ctx.lineTo(X(bars[i]), y(bars[i].originalData.low));
  ctx.closePath();
  ctx.fillStyle = alpha(C.accent, 0.16);
  ctx.fill();
  const line = (key, color, width) => {
    ctx.beginPath();
    bars.forEach((b, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(b), y(b.originalData[key])));
    ctx.strokeStyle = color; ctx.lineWidth = width * hr; ctx.stroke();
  };
  line("high", alpha(UP, 0.7), 1);
  line("low", alpha(DOWN, 0.7), 1);
  line("close", C.accent, 2);
}

// ---- Which series draws each chart type ----------------------------------------------------
/** Colors and lines of the series, from the theme and your chart settings (chart-look.js). */
function styleFor(type) {
  const common = { priceScaleId: look.side, priceLineVisible: look.lastLine, lastValueVisible: look.lastLabel };
  const edge = look.borders ? C.chartText : null;
  const candle = {
    ...common, upColor: UP, downColor: look.hollowDown ? C.chartBg : DOWN, wickUpColor: UP, wickDownColor: DOWN,
    borderUpColor: edge ?? UP, borderDownColor: edge ?? DOWN,
  };
  switch (type) {
    case "bars": return { ...common, upColor: UP, downColor: DOWN };
    case "candles": case "heikinAshi": return { ...candle, borderVisible: look.borders || look.hollowDown, wickVisible: look.wicks };
    case "renko": case "lineBreak": return { ...candle, borderVisible: true, wickVisible: false };
    case "hollow": return { ...candle, borderVisible: true, wickVisible: look.wicks };
    case "area": return { ...common, lineColor: C.accent, topColor: alpha(C.accent, 0.35), bottomColor: alpha(C.accent, 0.02) };
    case "baseline": return { ...common, topLineColor: UP, topFillColor1: alpha(UP, 0.28), topFillColor2: alpha(UP, 0.04), bottomLineColor: DOWN, bottomFillColor1: alpha(DOWN, 0.04), bottomFillColor2: alpha(DOWN, 0.28) };
    default: return { ...common, color: C.accent };
  }
}

function seriesFor(chart, LC, type, opts, ctx) {
  const style = styleFor(type.id);
  switch (type.id) {
    case "bars": return chart.addSeries(LC.BarSeries, { ...style, openVisible: true, thinBars: false });
    case "candles": case "heikinAshi": case "renko": case "lineBreak": case "hollow": return chart.addSeries(LC.CandlestickSeries, style);
    case "line": return chart.addSeries(LC.LineSeries, { ...style, lineWidth: 2 });
    case "lineMarkers": return chart.addSeries(LC.LineSeries, { ...style, lineWidth: 2, pointMarkersVisible: true, pointMarkersRadius: 3 });
    case "stepLine": return chart.addSeries(LC.LineSeries, { ...style, lineWidth: 2, lineType: LC.LineType.WithSteps });
    case "area": return chart.addSeries(LC.AreaSeries, { ...style, lineWidth: 2 });
    case "baseline": return chart.addSeries(LC.BaselineSeries, { ...style, baseValue: { type: "price", price: ctx.baselinePrice }, lineWidth: 2 });
    case "columns": case "highLow": case "hlcArea": case "volumeCandles": {
      return chart.addCustomSeries(new SobaCustomView(type.id, LC.customSeriesDefaultOptions), style);
    }
    case "footprint": case "tpo": case "sessionVolumeProfile":
      return chart.addCustomSeries(new OrderFlowView(type.id, ctx.orderFlowState, LC.customSeriesDefaultOptions), style);
    default: throw new Error(`no series for chart type ${type.id}`);
  }
}

// One function per time type: (candle, previous raw candle, previous output point) -> point.
const TIME_POINT = {
  bars: ohlcPoint, candles: ohlcPoint, hollow: hollowPoint,
  line: closePoint, lineMarkers: closePoint, stepLine: closePoint, area: closePoint, baseline: closePoint,
  columns: customPoint, highLow: customPoint, hlcArea: customPoint, volumeCandles: customPoint,
  footprint: customPoint, tpo: customPoint, sessionVolumeProfile: customPoint,
  heikinAshi: (c, _prev, prevOut) => heikinAshiPoint(c, prevOut),
};

const samePoint = (a, b) => {
  if (!a || !b) return false;
  for (const k in a) if (a[k] !== b[k]) return false;
  for (const k in b) if (!(k in a)) return false;
  return true;
};

const ORDER_FLOW_TYPES = new Set(["footprint", "tpo", "sessionVolumeProfile"]);
const choiceLabel = (choices, v) => (choices.find(([k]) => k === v) ?? [v, v])[1].toLowerCase();

// Price types (Renko, Line Break) are drawn on evenly spaced fake times 1, 2, 3...
// The time axis and crosshair then show the real simulated time each brick formed.
const brickX = (i) => i + 1;

/**
 * Create the chart-type-aware series manager.
 * @param chart  the chart from LightweightCharts.createChart()
 * @param LC     the LightweightCharts module
 * @param init   { type, options, precision, tickSize }
 */
export function createChartSeries(chart, LC, init = {}) {
  const volume = chart.addSeries(LC.HistogramSeries, { priceScaleId: "", priceFormat: { type: "volume" }, color: C.bg7 ?? C.bg6, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale("").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

  // Raw market data, exactly as the server sent it (numbers instead of strings).
  let closed = [];
  let forming = null;

  let type = getChartType(init.type) ?? getChartType(DEFAULT_TYPE);
  let options = { ...defaultOptions(type), ...(init.options ?? {}) };
  let precision = init.precision ?? 2, tickSize = init.tickSize ?? 0.01;
  let series = null;
  let quote = null;

  // Cache of converted closed candles for the current type (rebuilt on type/option/snapshot change).
  let committed = [];      // points for closed candles (time types) or bricks so far (price types)
  let builder = null;      // Renko / Line Break builder
  let brickTimes = [];     // real formation time of each shown brick, for the axis labels
  let shownBase = 0;       // committed.length at the last draw: everything before it is on screen and final
  let shownSuffix = [];    // what is on screen after shownBase
  let brickInfo = "";

  // Order flow (footprint / TPO / session volume profile). The page owns the WebSocket: it asks
  // `orderFlowRequest` what to subscribe to and passes the server's messages back in.
  let chartTf = init.tf ?? "1m";
  const flow = { store: createFootprintStore(), rowSize: 0, key: "" };
  let repaintFrame = 0;

  // ---- converting candles to points -----------------------------------------------------
  function rebuild() {
    committed = []; builder = null; brickInfo = orderFlowInfo();
    if (type.kind === "time") {
      const fn = TIME_POINT[type.id];
      let prev = null, prevOut = null;
      for (const c of closed) { prevOut = fn(c, prev, prevOut); committed.push(prevOut); prev = c; }
    } else {
      if (type.id === "renko") {
        const size = renkoBrickSize(closed, options, tickSize);
        builder = createRenko(size, tickSize);
        brickInfo = `Brick size ${size.toFixed(precision)} (${options.brickMethod === "fixed" && options.brickSize ? "fixed" : `ATR ${options.atrLength}, measured when the chart loaded`})`;
      } else {
        builder = createLineBreak(options.lineCount, tickSize);
        brickInfo = `${options.lineCount}-line break`;
      }
      for (const c of closed) builder.feed(c.time, c.close);
      committed = bricksToPoints(builder.bricks, tickSize, precision, brickX);
    }
  }

  function commit(c) {
    if (type.kind === "time") {
      const fn = TIME_POINT[type.id];
      const prev = closed.length > 1 ? closed[closed.length - 2] : null;
      committed.push(fn(c, prev, committed[committed.length - 1] ?? null));
    } else {
      const before = builder.bricks.length;
      builder.feed(c.time, c.close);
      const added = builder.bricks.slice(before);
      committed.push(...bricksToPoints(added, tickSize, precision, (i) => brickX(before + i)));
    }
  }

  // Points for the forming candle. For price types: the bricks it WOULD add if it closed now
  // (shown live, like TradingView; they can disappear again if price comes back).
  function tail() {
    if (!forming) return [];
    if (type.kind === "time") {
      const prev = closed[closed.length - 1] ?? null;
      return [TIME_POINT[type.id](forming, prev, committed[committed.length - 1] ?? null)];
    }
    const snap = builder.snapshot();
    builder.feed(forming.time, forming.close);
    const added = builder.bricks.slice(snap.n);
    builder.restore(snap);
    return bricksToPoints(added, tickSize, precision, (i) => brickX(snap.n + i));
  }

  // ---- drawing ------------------------------------------------------------------------------
  function drawAll() {
    const t = tail();
    const all = committed.concat(t);
    brickTimes = all.map((p) => p.formedAt ?? p.time);
    series.setData(all);
    shownBase = committed.length; shownSuffix = t;
  }

  // Only send the chart what changed. series.update() can change the LAST point or add new ones;
  // anything else (e.g. a provisional Renko brick that vanished) needs a full setData.
  function drawChanges() {
    const t = tail();
    const next = committed.slice(shownBase).concat(t);
    let i = 0;
    while (i < next.length && i < shownSuffix.length && samePoint(next[i], shownSuffix[i])) i++;
    if (next.length < shownSuffix.length || i < shownSuffix.length - 1) { drawAll(); return; }
    for (let j = i; j < next.length; j++) {
      series.update(next[j]);
      brickTimes[shownBase + j] = next[j].formedAt ?? next[j].time;
    }
    brickTimes.length = shownBase + next.length;
    shownBase = committed.length; shownSuffix = t;
  }

  const showVolume = () => type.kind === "time" && type.id !== "footprint" && type.id !== "tpo";
  function vbar(c) { return { time: c.time, value: c.volume, color: alpha(c.close >= c.open ? UP : DOWN, 0.36) }; }
  function drawVolume() {
    // Volume bars sit on the real time axis, so they only make sense for time-based types.
    // The footprint already shows each candle's volume row by row, and TPO is about time, not
    // volume, so both hide them.
    volume.setData(showVolume() ? closed.concat(forming ? [forming] : []).map(vbar) : []);
  }

  // Baseline: a fixed price if the user typed one; otherwise the middle of the prices on screen,
  // updated as you scroll and zoom (so there is always something above and below it).
  function baselinePrice() {
    if (options.baselinePrice) return options.baselinePrice;
    const all = closed.concat(forming ? [forming] : []);
    const r = chart.timeScale().getVisibleLogicalRange();
    const from = Math.max(0, Math.floor(r?.from ?? 0)), to = Math.min(all.length - 1, Math.ceil(r?.to ?? all.length - 1));
    let lo = Infinity, hi = -Infinity;
    for (let i = from; i <= to; i++) { lo = Math.min(lo, all[i].low); hi = Math.max(hi, all[i].high); }
    return Number.isFinite(lo) ? +((lo + hi) / 2).toFixed(precision) : 0;
  }
  let baselineFrame = 0;
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
    if (type.id !== "baseline" || options.baselinePrice || baselineFrame) return;
    baselineFrame = requestAnimationFrame(() => {
      baselineFrame = 0;
      if (type.id === "baseline" && series) series.applyOptions({ baseValue: { type: "price", price: baselinePrice() } });
    });
  });

  function applyAxisLabels() {
    // Time types: the normal time axis. Price types: show when each brick formed.
    const real = (t) => (type.kind === "price" ? brickTimes[t - 1] : t);
    chart.applyOptions({
      localization: { timeFormatter: (t) => (real(t) === undefined ? "" : chartTime(real(t) * 1000, "full")) },
      timeScale: { tickMarkFormatter: (t, kind) => (type.kind === "price" ? (real(t) === undefined ? "" : chartTime(real(t) * 1000, "clock")) : chartTick(t * 1000, kind)) },
    });
  }

  function priceFormat() { return { priceFormat: { type: "price", precision, minMove: tickSize } }; }

  // ---- order flow ---------------------------------------------------------------------------
  // What the order-flow chart types need from the server's "orderflow" channel, or null.
  //   footprint: one footprint per candle of the chart's timeframe.
  //   session volume profile: one footprint per session (it IS the session's profile).
  //   TPO: one footprint per letter period; sessions are grouped here in the browser.
  // A session can't be shorter than one candle, so it grows to the chart's timeframe if needed.
  function orderFlowRequest() {
    if (!ORDER_FLOW_TYPES.has(type.id)) return null;
    const span = 1000 * tfMs(chartTf);                         // time covered by the candle history
    if (type.id === "footprint") return { tf: chartTf, row: options.rowTicks ?? 0, rows: 12, history: 1000 };
    const session = currentSession();
    if (type.id === "sessionVolumeProfile") {
      return { tf: session, row: 0, rows: options.rows, history: Math.min(1000, Math.ceil(span / tfMs(session)) + 1) };
    }
    const period = tpoPeriod(session);
    const sessions = Math.ceil(span / tfMs(session)) + 1;
    // About 4 price rows per letter period: fine-grained, yet tall enough to fit a letter.
    return { tf: period, row: options.rowTicks ?? 0, rows: 4, history: Math.min(1000, sessions * (tfMs(session) / tfMs(period))) };
  }

  // The session in use: the chosen one (or TPO's automatic one), never shorter than a candle.
  function currentSession() {
    const chosen = type.id === "tpo" ? options.sessionLength : options.session;
    return largerTf(!chosen || chosen === "auto" ? autoTpoSession(chartTf) : chosen, chartTf);
  }
  function tpoPeriod(session) {
    const p = !options.letterPeriod || options.letterPeriod === "auto" ? autoTpoPeriod(session) : options.letterPeriod;
    return tfMs(p) > tfMs(session) ? session : p;
  }

  function sessionMs() { return tfMs(currentSession()); }
  const orderFlowState = () => ({ store: flow.store, rowSize: flow.rowSize, options, sessionMs: sessionMs() });

  function orderFlowInfo() {
    if (!ORDER_FLOW_TYPES.has(type.id)) return "";
    const rows = flow.rowSize ? `Rows of ${flow.rowSize.toFixed(precision)}. ` : "Loading order flow… ";
    if (type.id === "footprint") return `${rows}Sell | buy volume per row (simulated). Zoom in to see the numbers.`;
    const sess = `Sessions of ${choiceLabel(SESSION_CHOICES, currentSession())} of simulated UTC time`;
    if (type.id === "tpo") return `${rows}${sess}, a letter every ${choiceLabel(PERIOD_CHOICES, orderFlowRequest().tf)}.`;
    return `${rows}${sess}, value area ${options.valueArea}% (simulated volume).`;
  }

  // When what we'd subscribe to changes, the footprints we hold belong to the old request: drop them.
  function syncFlowKey() {
    const key = JSON.stringify(orderFlowRequest());
    if (key !== flow.key) { flow.key = key; flow.store.reset(); flow.rowSize = 0; }
    brickInfo = type.kind === "time" ? orderFlowInfo() : brickInfo;
  }

  function repaint() {
    if (repaintFrame) return;
    repaintFrame = requestAnimationFrame(() => { repaintFrame = 0; if (series && ORDER_FLOW_TYPES.has(type.id)) series.applyOptions({}); });
  }

  // Swap the price series for the current type, keeping the user's view where possible.
  function mountSeries(prevKind) {
    const ts = chart.timeScale();
    const keepView = prevKind === "time" && type.kind === "time" && series;
    const range = keepView ? ts.getVisibleLogicalRange() : null;
    const old = series;
    // Different kinds use different time axes, so the old series must go first.
    if (old && !keepView) chart.removeSeries(old);
    rebuild();
    syncFlowKey();
    series = seriesFor(chart, LC, type, options, { baselinePrice: baselinePrice(), orderFlowState });
    series.applyOptions(priceFormat());
    applyAxisLabels();
    drawAll();
    drawVolume();
    if (old && keepView) chart.removeSeries(old);
    if (range) ts.setVisibleLogicalRange(range);
    else if (type.kind === "price" && committed.length < 150) ts.fitContent(); // few bricks: show them all
    else ts.scrollToRealTime();
    if (type.id === "baseline") series.applyOptions({ baseValue: { type: "price", price: baselinePrice() } });
  }

  mountSeries(null);

  return {
    /** The clock, date or time zone of the settings changed: write the axis again. */
    refreshTimes: () => applyAxisLabels(),

    /** The series drawing prices now (changes when the chart type changes). */
    get series() { return series; },
    get type() { return type.id; },
    /** A sentence about the current brick settings (Renko / Line Break), or "". */
    get info() { return brickInfo; },

    /** Switch chart type (and/or its options). The market data is reused as-is. */
    setType(id, opts) {
      const next = getChartType(id) ?? getChartType(DEFAULT_TYPE);
      const prevKind = series ? type.kind : null;
      type = next;
      options = { ...defaultOptions(type), ...(opts ?? {}) };
      mountSeries(prevKind);
    },

    /** The theme or a chart setting changed: new colors on the same candles. The market data, the
     *  zoom and the position stay, and nothing is asked from the server. */
    restyle() {
      const ts = chart.timeScale(), range = ts.getVisibleLogicalRange();
      series.applyOptions(styleFor(type.id));
      if (type.id === "hollow") { rebuild(); drawAll(); }   // hollow candles carry their color
      drawVolume();
      if (range) ts.setVisibleLogicalRange(range);
    },

    /** Full history after (re)subscribing: candles = closed candles, formingCandle may be null. */
    setSnapshot(candles, formingCandle) {
      const seen = new Map();
      for (const c of candles.map(normalizeCandle)) seen.set(c.time, c);   // drop duplicate times
      closed = [...seen.values()].sort((a, b) => a.time - b.time);
      forming = formingCandle ? normalizeCandle(formingCandle) : null;
      if (forming && closed.length && forming.time <= closed[closed.length - 1].time) forming = null;
      if (type.id === "baseline" || type.kind === "price") mountSeries(null); // brick size / baseline depend on history
      else { rebuild(); drawAll(); drawVolume(); chart.timeScale().scrollToRealTime(); }
    },

    /** One live candle message. Stale, duplicate and out-of-order messages are ignored. */
    onCandle(raw, final) {
      const c = normalizeCandle(raw);
      const lastClosed = closed[closed.length - 1];
      if (lastClosed && c.time <= lastClosed.time) return;           // old news
      if (forming && c.time < forming.time) return;                   // arrived out of order
      if (forming && c.time > forming.time) {                         // missed the close message
        closed.push(forming); commit(forming);
        if (showVolume()) volume.update(vbar(forming));
      }
      if (final) { closed.push(c); forming = null; commit(c); }
      else forming = c;
      if (closed.length > MAX_CANDLES) { closed = closed.slice(-KEEP_CANDLES); mountSeries(null); return; }
      drawChanges();
      if (showVolume()) volume.update(vbar(c));
    },

    /** The chart's timeframe (the page calls this before it subscribes to a new timeframe). */
    setTimeframe(tf) { chartTf = tf; syncFlowKey(); },

    /** What to subscribe to on the "orderflow" channel for the current chart type, or null. */
    get orderFlowRequest() { return orderFlowRequest(); },

    /** The "orderflow" channel's snapshot for the current request. */
    setOrderFlow(snapshot) {
      flow.store.load(snapshot.footprints.concat(snapshot.forming ? [snapshot.forming] : []));
      flow.rowSize = +snapshot.row_size;
      brickInfo = orderFlowInfo();
      repaint();
    },

    /** One live "orderflow" message's footprint. */
    onOrderFlow(footprint) {
      flow.store.put(footprint);
      if (flow.store.size > 1200) flow.store.trimBefore(flow.store.all()[flow.store.size - 1000].time);
      repaint();
    },

    /** New instrument: its price precision and tick size. */
    setPrecision(p, tick) {
      precision = p; tickSize = tick;
      flow.store.reset(); flow.rowSize = 0; flow.key = "";
      series.applyOptions(priceFormat());
      quote = null;
    },

    /** Latest bid/ask (numbers). Kept for callers but not drawn: the chart shows the mid price
     *  only, and the bid/ask are in the header and the order ticket (less clutter on the axis). */
    setQuote(bid, ask) {
      quote = { bid, ask };
    },
    get quote() { return quote; },
  };
}
