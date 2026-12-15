// Volatility indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Sma, Ema, Window, RollingStd, RollingSum, Extreme, movingAverage, trueRange, ratio } from "./math.js";
import { calculator, lengthInput, sourceInput, source } from "./common.js";

defineIndicator({
  id: "bb", name: "Bollinger Bands", shortName: "BB", category: "volatility",
  keywords: ["bands", "standard deviation", "envelope"],
  description: "A moving average with bands a set number of standard deviations above and below it.",
  doc: "Basis = MA(source, N) (SMA by default). Deviation = population standard deviation of the last N values (divides by N). Upper = basis + multiplier x deviation, lower = basis - multiplier x deviation. Wide bands mean the simulated market has been moving a lot; narrow bands mean it has been quiet.",
  plot: "overlay",
  needs: ["ohlc"],
  inputs: [
    lengthInput(20), sourceInput(),
    { key: "mult", label: "StdDev multiplier", type: "float", default: 2, min: 0.1, max: 10, step: 0.1 },
    { key: "maType", label: "Basis MA type", type: "select", default: "sma", choices: [["sma", "SMA"], ["ema", "EMA"], ["wma", "WMA"]] },
  ],
  outputs: [
    { key: "basis", title: "Basis", type: "line", color: "#ff7a1a", lineWidth: 1 },
    { key: "upper", title: "Upper", type: "line", color: "#5b9cf6", lineWidth: 1 },
    { key: "lower", title: "Lower", type: "line", color: "#5b9cf6", lineWidth: 1 },
  ],
  fills: [{ between: ["upper", "lower"], color: "#5b9cf6", opacity: 7, title: "Background" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `BB ${p.length} ${p.mult} ${p.source}`,
  create(p) {
    const basis = movingAverage(p.maType, p.length), sd = new RollingStd(p.length);
    return calculator((bar, v) => {
      const x = source(bar, p.source);
      const b = v(basis, x), d = v(sd, x);
      if (b === null || d === null) return { basis: b, upper: null, lower: null };
      return { basis: b, upper: b + p.mult * d, lower: b - p.mult * d };
    });
  },
});

// ---- ATR family -----------------------------------------------------------------------------------
const ATR_KINDS = [["rma", "RMA (Wilder)"], ["sma", "SMA"], ["ema", "EMA"], ["wma", "WMA"]];

/** Average true range block: call with each bar; keeps the previous close itself. */
function atrOf(n, kind = "rma") {
  const ma = movingAverage(kind, n);
  let prevClose = null;
  return (bar, v, commit) => {
    const a = v(ma, trueRange(bar, prevClose));
    if (commit) prevClose = bar.close;
    return a;
  };
}

defineIndicator({
  id: "atr", name: "Average True Range", shortName: "ATR", category: "volatility",
  keywords: ["true range", "wilder", "volatility"],
  description: "Average size of a candle's full range, including gaps from the previous close.",
  doc: "True range = max(high, previous close) - min(low, previous close); the first candle uses high - low. ATR = moving average of the true range over N candles, Wilder's smoothing (RMA) by default. It is in price units, so it is bigger on higher-priced instruments.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14), { key: "smoothing", label: "Smoothing", type: "select", default: "rma", choices: ATR_KINDS }],
  outputs: [{ key: "atr", title: "ATR", type: "line", color: "#ff7a1a" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `ATR ${p.length} ${p.smoothing.toUpperCase()}`,
  create(p) {
    const atr = atrOf(p.length, p.smoothing);
    return calculator((bar, v, commit) => ({ atr: atr(bar, v, commit) }));
  },
});

defineIndicator({
  id: "keltner", name: "Keltner Channels", shortName: "KC", category: "volatility",
  keywords: ["keltner", "channel", "atr", "envelope"],
  description: "An EMA with bands a multiple of ATR above and below it.",
  doc: "Middle = EMA(source, N). Upper = middle + multiplier x ATR(ATR length), lower = middle - multiplier x ATR. ATR uses Wilder's smoothing.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [lengthInput(20), sourceInput(), { key: "mult", label: "Multiplier", type: "float", default: 2, min: 0.1, max: 10, step: 0.1 }, lengthInput(10, "ATR length", "atrLength")],
  outputs: [
    { key: "mid", title: "Middle", type: "line", color: "#ff7a1a", lineWidth: 1 },
    { key: "upper", title: "Upper", type: "line", color: "#5b9cf6", lineWidth: 1 },
    { key: "lower", title: "Lower", type: "line", color: "#5b9cf6", lineWidth: 1 },
  ],
  fills: [{ between: ["upper", "lower"], color: "#5b9cf6", opacity: 7, title: "Background" }],
  warmup: (p) => Math.max(p.length, p.atrLength),
  repaint: "none",
  label: (p) => `KC ${p.length} ${p.mult} ${p.atrLength}`,
  create(p) {
    const ema = new Ema(p.length), atr = atrOf(p.atrLength);
    return calculator((bar, v, commit) => {
      const m = v(ema, source(bar, p.source)), a = atr(bar, v, commit);
      if (m === null || a === null) return { mid: m, upper: null, lower: null };
      return { mid: m, upper: m + p.mult * a, lower: m - p.mult * a };
    });
  },
});

defineIndicator({
  id: "donchian", name: "Donchian Channels", shortName: "DC", category: "volatility",
  keywords: ["donchian", "channel", "breakout", "highest high", "lowest low"],
  description: "Highest high and lowest low of the last N candles, and their midpoint.",
  doc: "Upper = highest high of the last N candles (this one included), lower = lowest low, basis = their average. A strategy testing a breakout must compare with the PREVIOUS candle's channel, because the current one always contains the current candle.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [lengthInput(20)],
  outputs: [
    { key: "upper", title: "Upper", type: "line", color: "#5b9cf6", lineWidth: 1 },
    { key: "basis", title: "Basis", type: "line", color: "#ff7a1a", lineWidth: 1 },
    { key: "lower", title: "Lower", type: "line", color: "#5b9cf6", lineWidth: 1 },
  ],
  fills: [{ between: ["upper", "lower"], color: "#5b9cf6", opacity: 7, title: "Background" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `DC ${p.length}`,
  create(p) {
    const hi = new Extreme(p.length, "max"), lo = new Extreme(p.length, "min");
    return calculator((bar, v) => {
      const h = v(hi, bar.high), l = v(lo, bar.low);
      if (h === null) return { upper: null, basis: null, lower: null };
      return { upper: h.value, basis: (h.value + l.value) / 2, lower: l.value };
    });
  },
});

defineIndicator({
  id: "stdev", name: "Standard Deviation", shortName: "StdDev", category: "volatility",
  keywords: ["standard deviation", "dispersion"],
  description: "How spread out the last N values are, in price units.",
  doc: "Population standard deviation of the source over the last N candles: the square root of the average squared distance from their mean (divides by N).",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(20), sourceInput()],
  outputs: [{ key: "sd", title: "StdDev", type: "line", color: "#ff7a1a" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `StdDev ${p.length} ${p.source}`,
  create(p) {
    const sd = new RollingStd(p.length);
    return calculator((bar, v) => ({ sd: v(sd, source(bar, p.source)) }));
  },
});

/** Bollinger basis and deviation, shared by %B and Band Width. */
function bollinger(p) {
  const basis = new Sma(p.length), sd = new RollingStd(p.length);
  return (bar, v) => {
    const x = source(bar, p.source), b = v(basis, x), d = v(sd, x);
    return b === null || d === null ? null : { x, basis: b, upper: b + p.mult * d, lower: b - p.mult * d };
  };
}
const bbInputs = () => [lengthInput(20), sourceInput(), { key: "mult", label: "StdDev multiplier", type: "float", default: 2, min: 0.1, max: 10, step: 0.1 }];

defineIndicator({
  id: "bbw", name: "Bollinger Band Width", shortName: "BBW", category: "volatility",
  keywords: ["bollinger", "width", "squeeze"],
  description: "Distance between the Bollinger Bands relative to the middle band. Low = quiet market.",
  doc: "BBW = (upper band - lower band) / basis, with the bands calculated as in Bollinger Bands (SMA basis, population standard deviation). Shown as a fraction (0.01 = 1%). Undefined (nothing shown) if the basis is 0.",
  plot: "pane", needs: ["ohlc"],
  inputs: bbInputs(),
  outputs: [{ key: "bbw", title: "BBW", type: "line", color: "#ff7a1a" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `BBW ${p.length} ${p.mult} ${p.source}`,
  create(p) {
    const bb = bollinger(p);
    return calculator((bar, v) => { const r = bb(bar, v); return { bbw: r && ratio(r.upper - r.lower, r.basis) }; });
  },
});

defineIndicator({
  id: "bbpb", name: "Bollinger Bands %B", shortName: "%B", category: "volatility",
  keywords: ["bollinger", "percent b"],
  description: "Where price is between the Bollinger Bands: 0 = lower band, 1 = upper band.",
  doc: "%B = (source - lower band) / (upper band - lower band). Above 1 means above the upper band. If the bands have zero width (all values equal) %B is undefined and nothing is shown.",
  plot: "pane", needs: ["ohlc"],
  inputs: bbInputs(),
  outputs: [{ key: "pb", title: "%B", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 1, label: "1" }, { value: 0.5, label: "0.5" }, { value: 0, label: "0" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `%B ${p.length} ${p.mult} ${p.source}`,
  create(p) {
    const bb = bollinger(p);
    return calculator((bar, v) => { const r = bb(bar, v); return { pb: r && ratio(r.x - r.lower, r.upper - r.lower) }; });
  },
});

// One simulated year: Soba's markets run around the clock, every day, in SIMULATED time.
export const SIM_YEAR_SECONDS = 365 * 24 * 3600;

defineIndicator({
  id: "hv", name: "Historical Volatility", shortName: "HV", category: "volatility",
  keywords: ["historical volatility", "realized", "annualized", "log returns"],
  description: "Annualised standard deviation of log returns, in percent, in simulated time.",
  doc: "r = ln(close / previous close). HV = 100 x sample standard deviation of the last N values of r (divides by N - 1) x sqrt(candles per simulated year). A simulated year is 365 days x 24 hours of SIMULATED time, because Soba's markets never close, so on a 1h chart there are 8,760 candles per year. This is simulated time, not how long you actually watched: at 60x speed a simulated year passes in about 6 real days.",
  plot: "pane", needs: ["ohlc"],
  inputs: [{ ...lengthInput(20), min: 2 }],
  outputs: [{ key: "hv", title: "HV %", type: "line", color: "#ff7a1a" }],
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `HV ${p.length}`,
  create(p, ctx = {}) {
    const w = new Window(p.length);
    const perYear = ctx.barSeconds ? SIM_YEAR_SECONDS / ctx.barSeconds : null;
    let prev = null;
    const sampleStd = (vals) => {
      const m = vals.reduce((s, x) => s + x, 0) / vals.length;
      return Math.sqrt(vals.reduce((s, x) => s + (x - m) ** 2, 0) / (vals.length - 1));
    };
    return calculator((bar, _v, commit) => {
      let hv = null;
      if (prev !== null && prev > 0 && bar.close > 0) {
        const r = Math.log(bar.close / prev);
        const vals = [];
        for (let i = commit || !w.full ? 0 : 1; i < w.size; i++) vals.push(w.at(i));
        vals.push(r);
        if (commit) w.push(r);
        if (vals.length >= p.length && perYear) hv = 100 * sampleStd(vals.slice(-p.length)) * Math.sqrt(perYear);
      }
      if (commit) prev = bar.close;
      return { hv };
    });
  },
});

defineIndicator({
  id: "chop", name: "Choppiness Index", shortName: "CHOP", category: "volatility",
  keywords: ["choppiness", "trendiness", "range"],
  description: "100 = sideways and choppy, near 0 = moving strongly in one direction.",
  doc: "CHOP = 100 x log10(sum of the true ranges of the last N candles / (highest high - lowest low over N)) / log10(N). The 61.8 / 38.2 lines are conventions. Undefined (nothing shown) when the N-candle range is zero.",
  plot: "pane", needs: ["ohlc"],
  inputs: [{ ...lengthInput(14), min: 2 }],
  outputs: [{ key: "chop", title: "CHOP", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 61.8, label: "61.8" }, { value: 38.2, label: "38.2" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `CHOP ${p.length}`,
  create(p) {
    const trs = new RollingSum(p.length), hi = new Extreme(p.length, "max"), lo = new Extreme(p.length, "min");
    let prevClose = null;
    return calculator((bar, v, commit) => {
      const s = v(trs, trueRange(bar, prevClose)), h = v(hi, bar.high), l = v(lo, bar.low);
      if (commit) prevClose = bar.close;
      const r = h === null ? null : ratio(s, h.value - l.value);
      return { chop: r === null || r <= 0 ? null : (100 * Math.log10(r)) / Math.log10(p.length) };
    });
  },
});

defineIndicator({
  id: "atr_stop", name: "ATR Trailing Stop", shortName: "ATR Stop", category: "volatility",
  keywords: ["trailing stop", "atr", "chandelier", "volatility stop"],
  description: "A stop that trails price by a multiple of ATR and flips side when price crosses it.",
  doc: "ATR = Wilder average of the true range. While price stays above the stop, stop = max(previous stop, close - multiplier x ATR), so it only moves up. While price stays below, stop = min(previous stop, close + multiplier x ATR). When the close crosses the stop it flips to the other side of price. Uses closes only, so a flip is confirmed when the candle closes; on the forming candle the stop is provisional.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [lengthInput(14, "ATR length", "atrLength"), { key: "mult", label: "ATR multiplier", type: "float", default: 3, min: 0.1, max: 20, step: 0.1 }],
  outputs: [
    { key: "long", title: "Stop below price", type: "line", color: "#26a69a", gaps: true },
    { key: "short", title: "Stop above price", type: "line", color: "#ef5350", gaps: true },
  ],
  warmup: (p) => p.atrLength,
  repaint: "none",
  label: (p) => `ATR Stop ${p.atrLength} ${p.mult}`,
  create(p) {
    const atr = atrOf(p.atrLength);
    let stop = null, prevClose = null;
    return calculator((bar, v, commit) => {
      const a = atr(bar, v, commit), c = bar.close;
      let s = null;
      if (a !== null) {
        const loss = p.mult * a;
        if (stop === null) s = c - loss;
        else if (c > stop && prevClose > stop) s = Math.max(stop, c - loss);
        else if (c < stop && prevClose < stop) s = Math.min(stop, c + loss);
        else s = c > stop ? c - loss : c + loss;
      }
      if (commit) { if (a !== null) stop = s; prevClose = c; }
      return s === null ? { long: null, short: null } : s < c ? { long: s, short: null } : { long: null, short: s };
    });
  },
});
