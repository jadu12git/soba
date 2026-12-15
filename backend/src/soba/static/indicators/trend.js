// Trend indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Sma, Ema, Wma, Rma, RollingSum, Extreme, LinReg, movingAverage, trueRange, ratio } from "./math.js";
import { calculator, lengthInput, sourceInput, source } from "./common.js";

const ORANGE = "#ff7a1a";

// The three plain moving averages differ only in their math block, so one helper defines each.
function defineMa({ id, shortName, name, Block, defaultLength, description, doc, keywords }) {
  return defineIndicator({
    id, name, shortName, category: "trend", description, doc, keywords,
    plot: "overlay",
    needs: ["ohlc"],
    inputs: [lengthInput(defaultLength), sourceInput()],
    outputs: [{ key: "ma", title: shortName, type: "line", color: ORANGE }],
    warmup: (p) => p.length,
    repaint: "none",
    label: (p) => `${shortName} ${p.length} ${p.source}`,
    create(p) {
      const ma = new Block(p.length);
      return calculator((bar, v) => ({ ma: v(ma, source(bar, p.source)) }));
    },
  });
}

defineMa({
  id: "sma", shortName: "SMA", name: "Simple Moving Average", Block: Sma, defaultLength: 20,
  keywords: ["moving average", "ma"],
  description: "Average price over the last N candles. Smooths out noise to show the direction.",
  doc: "SMA = (sum of the source over the last N closed candles) / N. The first value appears on the N-th candle. On the forming candle it uses the current price in place of that candle's close, so the last point moves until the candle closes.",
});

defineMa({
  id: "ema", shortName: "EMA", name: "Exponential Moving Average", Block: Ema, defaultLength: 20,
  keywords: ["moving average", "ma", "exponential"],
  description: "Moving average that gives recent prices more weight, so it reacts faster than an SMA.",
  doc: "alpha = 2 / (N + 1). EMA = alpha * source + (1 - alpha) * previous EMA. The first value (on the N-th candle) is the simple average of the first N values; recursion starts from there. Older candles never stop counting completely, so values depend a little on how much history is loaded (about 1000 candles here).",
});

defineMa({
  id: "wma", shortName: "WMA", name: "Weighted Moving Average", Block: Wma, defaultLength: 20,
  keywords: ["moving average", "ma", "linear weighted"],
  description: "Moving average where the newest candle counts N times, the one before N-1 times, and so on.",
  doc: "WMA = (N * x[0] + (N-1) * x[1] + ... + 1 * x[N-1]) / (N * (N+1) / 2), where x[0] is the newest value.",
});

// ---- More moving averages ----------------------------------------------------------------------

defineMa({
  id: "smma", shortName: "SMMA", name: "Smoothed Moving Average", Block: Rma, defaultLength: 7,
  keywords: ["moving average", "rma", "wilder", "smoothed"],
  description: "Very smooth moving average (Wilder's smoothing), the one RSI and ATR use inside.",
  doc: "SMMA = (previous SMMA x (N - 1) + source) / N, which is an EMA with alpha = 1/N. The first value is the simple average of the first N values.",
});

/** An EMA of an EMA... built from blocks, with an output formula. */
function multiEma({ id, shortName, name, depth, combine, description, doc }) {
  return defineIndicator({
    id, name, shortName, category: "trend", description, doc, keywords: ["moving average", "ma", "lag"],
    plot: "overlay", needs: ["ohlc"],
    inputs: [lengthInput(9), sourceInput()],
    outputs: [{ key: "ma", title: shortName, type: "line", color: ORANGE }],
    warmup: (p) => depth * (p.length - 1) + 1,
    repaint: "none",
    label: (p) => `${shortName} ${p.length} ${p.source}`,
    create(p) {
      const emas = Array.from({ length: depth }, () => new Ema(p.length));
      return calculator((bar, v) => {
        const e = [];
        let x = source(bar, p.source);
        for (const block of emas) { x = x === null ? null : v(block, x); e.push(x); }
        return { ma: e.includes(null) ? null : combine(e) };
      });
    },
  });
}

multiEma({
  id: "dema", shortName: "DEMA", name: "Double Exponential Moving Average", depth: 2, combine: ([a, b]) => 2 * a - b,
  description: "EMA with much of its lag removed: 2 x EMA - EMA of the EMA.",
  doc: "E1 = EMA(source, N), E2 = EMA(E1, N). DEMA = 2 x E1 - E2. E2 only starts once E1 exists, so the first value comes after 2N - 1 candles.",
});

multiEma({
  id: "tema", shortName: "TEMA", name: "Triple Exponential Moving Average", depth: 3, combine: ([a, b, c]) => 3 * a - 3 * b + c,
  description: "Even less lag than DEMA: 3 x EMA - 3 x EMA(EMA) + EMA(EMA(EMA)).",
  doc: "E1 = EMA(source, N), E2 = EMA(E1, N), E3 = EMA(E2, N). TEMA = 3 x E1 - 3 x E2 + E3. First value after 3N - 2 candles.",
});

defineIndicator({
  id: "hma", name: "Hull Moving Average", shortName: "HMA", category: "trend",
  keywords: ["moving average", "hull", "fast"],
  description: "Fast, smooth moving average built from weighted moving averages.",
  doc: "HMA = WMA(2 x WMA(source, N/2) - WMA(source, N), sqrt(N)), with N/2 rounded down and sqrt(N) rounded to the nearest whole number.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [{ ...lengthInput(9), min: 2 }, sourceInput()],
  outputs: [{ key: "ma", title: "HMA", type: "line", color: ORANGE }],
  warmup: (p) => p.length + Math.round(Math.sqrt(p.length)) - 1,
  repaint: "none",
  label: (p) => `HMA ${p.length} ${p.source}`,
  create(p) {
    const half = new Wma(Math.floor(p.length / 2)), full = new Wma(p.length), out = new Wma(Math.round(Math.sqrt(p.length)));
    return calculator((bar, v) => {
      const x = source(bar, p.source), a = v(half, x), b = v(full, x);
      return { ma: a === null || b === null ? null : v(out, 2 * a - b) };
    });
  },
});

defineIndicator({
  id: "vwma", name: "Volume Weighted Moving Average", shortName: "VWMA", category: "trend",
  keywords: ["moving average", "volume"],
  description: "Moving average where candles with more simulated volume count more.",
  doc: "VWMA = sum(source x volume) / sum(volume) over the last N candles. Volume is the simulated traded volume of each candle from Soba's engine. If those N candles had no volume at all it shows nothing.",
  plot: "overlay", needs: ["ohlc", "volume"],
  inputs: [lengthInput(20), sourceInput()],
  outputs: [{ key: "ma", title: "VWMA", type: "line", color: ORANGE }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `VWMA ${p.length} ${p.source}`,
  create(p) {
    const pv = new RollingSum(p.length), vol = new RollingSum(p.length);
    return calculator((bar, v) => ({ ma: ratio(v(pv, source(bar, p.source) * bar.volume), v(vol, bar.volume)) }));
  },
});

defineIndicator({
  id: "ma_ribbon", name: "Moving Average Ribbon", shortName: "MA Ribbon", category: "trend",
  keywords: ["moving average", "ribbon", "multiple"],
  description: "Four moving averages at once. When they fan out in order the trend is strong.",
  doc: "Four moving averages of the same type and source, with lengths you choose (20, 50, 100, 200 by default). Each one is calculated exactly like the single moving average of that type.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [
    { key: "maType", label: "MA type", type: "select", default: "ema", choices: [["sma", "SMA"], ["ema", "EMA"], ["wma", "WMA"], ["rma", "SMMA"]] },
    sourceInput(),
    lengthInput(20, "Length 1", "l1"), lengthInput(50, "Length 2", "l2"), lengthInput(100, "Length 3", "l3"), lengthInput(200, "Length 4", "l4"),
  ],
  outputs: [
    { key: "m1", title: "MA 1", type: "line", color: "#ffb26b", lineWidth: 1 },
    { key: "m2", title: "MA 2", type: "line", color: "#ff7a1a", lineWidth: 1 },
    { key: "m3", title: "MA 3", type: "line", color: "#e5620a", lineWidth: 1 },
    { key: "m4", title: "MA 4", type: "line", color: "#a84300", lineWidth: 1 },
  ],
  warmup: (p) => Math.min(p.l1, p.l2, p.l3, p.l4),
  repaint: "none",
  label: (p) => `MA Ribbon ${p.maType.toUpperCase()} ${p.l1} ${p.l2} ${p.l3} ${p.l4}`,
  create(p) {
    const mas = [p.l1, p.l2, p.l3, p.l4].map((n) => movingAverage(p.maType, n));
    return calculator((bar, v) => {
      const x = source(bar, p.source);
      const [m1, m2, m3, m4] = mas.map((m) => v(m, x));
      return { m1, m2, m3, m4 };
    });
  },
});

// ---- Trend-following stops ---------------------------------------------------------------------



defineIndicator({
  id: "supertrend", name: "Supertrend", shortName: "Supertrend", category: "trend",
  keywords: ["atr", "trailing", "stop", "trend"],
  description: "A stop line under price in up trends and above it in down trends, set by ATR.",
  doc: "ATR = Wilder average of the true range over the ATR length. Lower band = HL2 - factor x ATR, upper band = HL2 + factor x ATR. While the previous close stayed above the previous lower band, the lower band can only rise; likewise the upper band can only fall. The trend turns up when a close goes above the previous upper band and down when a close goes below the previous lower band. It starts in an up trend. Only the active band is drawn. Direction changes are confirmed when the candle closes; on the forming candle the line is provisional.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [lengthInput(10, "ATR length", "atrLength"), { key: "factor", label: "Factor", type: "float", default: 3, min: 0.1, max: 20, step: 0.1 }],
  outputs: [
    { key: "up", title: "Up trend", type: "line", color: "#26a69a", gaps: true },
    { key: "down", title: "Down trend", type: "line", color: "#ef5350", gaps: true },
  ],
  warmup: (p) => p.atrLength + 1,
  repaint: "none",
  label: (p) => `Supertrend ${p.atrLength} ${p.factor}`,
  create(p) {
    const atr = new Rma(p.atrLength);
    let prevClose = null, prevUp = null, prevDn = null, dir = 1;
    return calculator((bar, v, commit) => {
      const a = v(atr, trueRange(bar, prevClose));
      let out = { up: null, down: null };
      let up = prevUp, dn = prevDn, d = dir;
      if (a !== null) {
        const mid = (bar.high + bar.low) / 2;
        up = mid - p.factor * a; dn = mid + p.factor * a;
        if (prevUp !== null && prevClose > prevUp) up = Math.max(up, prevUp);
        if (prevDn !== null && prevClose < prevDn) dn = Math.min(dn, prevDn);
        if (prevUp !== null) {
          if (dir === -1 && bar.close > prevDn) d = 1;
          else if (dir === 1 && bar.close < prevUp) d = -1;
        }
        out = d === 1 ? { up, down: null } : { up: null, down: dn };
      }
      if (commit) { prevClose = bar.close; if (a !== null) { prevUp = up; prevDn = dn; dir = d; } }
      return out;
    });
  },
});

defineIndicator({
  id: "psar", name: "Parabolic SAR", shortName: "SAR", category: "trend",
  keywords: ["stop and reverse", "parabolic", "wilder"],
  description: "Dots that trail price and speed up as a trend continues; price crossing them flips the trend.",
  doc: "Wilder's Parabolic Stop And Reverse. The trend starts in the direction of the second close versus the first. Each candle the stop moves toward the extreme price of the trend (EP) by AF x (EP - stop); AF starts at the start value and grows by the increment each time a new extreme is made, up to the maximum. In an up trend the stop may not rise above the two previous lows (below the two previous highs in a down trend). The dot drawn on a candle is the stop that was in force DURING that candle, calculated only from earlier candles. If the candle crosses it, the trend flips and the next stop is the old extreme.",
  plot: "overlay", needs: ["ohlc"],
  inputs: [
    { key: "start", label: "Start", type: "float", default: 0.02, min: 0.001, max: 1, step: 0.01 },
    { key: "inc", label: "Increment", type: "float", default: 0.02, min: 0.001, max: 1, step: 0.01 },
    { key: "max", label: "Maximum", type: "float", default: 0.2, min: 0.01, max: 1, step: 0.01 },
  ],
  check: (p) => (p.start > p.max ? "Start can't be larger than the maximum" : null),
  outputs: [{ key: "sar", title: "SAR", type: "dots", color: "#5b9cf6" }],
  warmup: () => 3,
  repaint: "none",
  label: (p) => `SAR ${p.start} ${p.inc} ${p.max}`,
  create(p) {
    let bars = 0, b1 = null;                       // how many candles so far, and the previous one
    let long = true, sar = null, ep = null, af = p.start;
    return calculator((bar, _v, commit) => {
      const out = { sar: bars >= 2 ? sar : null };
      if (!commit) return out;
      if (bars === 1) {
        long = bar.close >= b1.close;
        ep = long ? Math.max(b1.high, bar.high) : Math.min(b1.low, bar.low);
        sar = long ? Math.min(b1.low, bar.low) : Math.max(b1.high, bar.high);
      } else if (bars >= 2) {
        if (long && bar.low <= sar) {
          long = false; sar = Math.max(ep, bar.high, b1.high); ep = bar.low; af = p.start;
        } else if (!long && bar.high >= sar) {
          long = true; sar = Math.min(ep, bar.low, b1.low); ep = bar.high; af = p.start;
        } else {
          if (long && bar.high > ep) { ep = bar.high; af = Math.min(af + p.inc, p.max); }
          if (!long && bar.low < ep) { ep = bar.low; af = Math.min(af + p.inc, p.max); }
          sar = sar + af * (ep - sar);
          sar = long ? Math.min(sar, bar.low, b1.low) : Math.max(sar, bar.high, b1.high);
        }
      }
      b1 = bar; bars++;
      return out;
    });
  },
});

// ---- Ichimoku ---------------------------------------------------------------------------------
defineIndicator({
  id: "ichimoku", name: "Ichimoku Cloud", shortName: "Ichimoku", category: "trend",
  keywords: ["cloud", "kumo", "tenkan", "kijun", "senkou", "chikou"],
  description: "Conversion and base lines, a cloud projected forward, and a lagging close line.",
  doc: "Conversion (Tenkan) = middle of the highest high and lowest low of the last 9 candles. Base (Kijun) = the same over 26. Leading span A = (conversion + base) / 2 and leading span B = middle of the last 52 candles' range, both drawn 26 candles AHEAD (the cloud). Lagging span (Chikou) = the close drawn 26 candles BACK. Nothing here uses future prices: the cloud is today's value displayed in the future, and the lagging line is today's close displayed in the past. Because of that, a strategy must never read the lagging line at a past candle: on that candle the value did not exist yet.",
  mtf: false,   // its spans are shifted by a number of candles of the chart
  plot: "overlay", needs: ["ohlc"],
  inputs: [
    lengthInput(9, "Conversion length", "conv"), lengthInput(26, "Base length", "base"),
    lengthInput(52, "Leading span B length", "spanB"), lengthInput(26, "Displacement", "disp", 200),
  ],
  outputs: [
    { key: "conv", title: "Conversion", type: "line", color: "#5b9cf6", lineWidth: 1 },
    { key: "base", title: "Base", type: "line", color: "#ef5350", lineWidth: 1 },
    { key: "lag", title: "Lagging span", type: "line", color: "#9ccc65", lineWidth: 1, shift: (p) => -(p.disp - 1) },
    { key: "a", title: "Leading span A", type: "line", color: "#26a69a", lineWidth: 1, shift: (p) => p.disp - 1 },
    { key: "b", title: "Leading span B", type: "line", color: "#ef5350", lineWidth: 1, shift: (p) => p.disp - 1 },
  ],
  fills: [{ between: ["a", "b"], color: "#26a69a", negColor: "#ef5350", opacity: 18, title: "Cloud" }],
  warmup: (p) => Math.max(p.conv, p.base, p.spanB),
  repaint: "none",
  label: (p) => `Ichimoku ${p.conv} ${p.base} ${p.spanB} ${p.disp}`,
  create(p) {
    const mid = (n) => ({ hi: new Extreme(n, "max"), lo: new Extreme(n, "min") });
    const c = mid(p.conv), b = mid(p.base), s = mid(p.spanB);
    const middle = (m, bar, v) => {
      const h = v(m.hi, bar.high), l = v(m.lo, bar.low);
      return h === null || l === null ? null : (h.value + l.value) / 2;
    };
    return calculator((bar, v) => {
      const conv = middle(c, bar, v), base = middle(b, bar, v), spanB = middle(s, bar, v);
      return { conv, base, lag: bar.close, a: conv === null || base === null ? null : (conv + base) / 2, b: spanB };
    });
  },
});

// ---- Directional movement ----------------------------------------------------------------------
// +DM = today's high - yesterday's high when that is bigger than the drop in lows (else 0), -DM the
// other way round. Smoothed with Wilder's average and divided by the smoothed true range.
export function dmiCalculator(p) {
  const tr = new Rma(p.length), pdm = new Rma(p.length), mdm = new Rma(p.length), adx = new Rma(p.adxSmoothing);
  let prev = null;
  return calculator((bar, v, commit) => {
    let out = { plus: null, minus: null, adx: null };
    if (prev !== null) {
      const upMove = bar.high - prev.high, downMove = prev.low - bar.low;
      const t = v(tr, trueRange(bar, prev.close));
      const pd = v(pdm, upMove > downMove && upMove > 0 ? upMove : 0);
      const md = v(mdm, downMove > upMove && downMove > 0 ? downMove : 0);
      if (t !== null) {
        const plus = t === 0 ? 0 : (100 * pd) / t, minus = t === 0 ? 0 : (100 * md) / t;
        const dx = plus + minus === 0 ? 0 : (100 * Math.abs(plus - minus)) / (plus + minus);
        out = { plus, minus, adx: v(adx, dx) };
      }
    }
    if (commit) prev = bar;
    return out;
  });
}

const DMI_DOC = "Up move = high - previous high, down move = previous low - low. +DM is the up move when it is positive and bigger than the down move (else 0); -DM the same the other way. +DI = 100 x Wilder average(+DM) / Wilder average(true range), -DI likewise. DX = 100 x |+DI - -DI| / (+DI + -DI). ADX = Wilder average of DX over the ADX smoothing length. Flat candles (zero range) give 0.";

defineIndicator({
  id: "adx", name: "Average Directional Index", shortName: "ADX", category: "trend",
  keywords: ["trend strength", "directional", "wilder"],
  description: "How strong the trend is (not its direction), from 0 to 100.",
  doc: DMI_DOC + " Readings above about 25 are commonly read as a trending market; that is a convention, not a rule.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14, "DI length"), lengthInput(14, "ADX smoothing", "adxSmoothing")],
  outputs: [{ key: "adx", title: "ADX", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 25, label: "25" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + p.adxSmoothing,
  repaint: "none",
  label: (p) => `ADX ${p.length} ${p.adxSmoothing}`,
  create: dmiCalculator,
});

defineIndicator({
  id: "dmi", name: "Directional Movement Index", shortName: "DMI", category: "trend",
  keywords: ["directional", "+di", "-di", "adx", "wilder"],
  description: "+DI and -DI show whether up or down moves dominate; ADX shows how strongly.",
  doc: DMI_DOC,
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14, "DI length"), lengthInput(14, "ADX smoothing", "adxSmoothing")],
  outputs: [
    { key: "plus", title: "+DI", type: "line", color: "#26a69a" },
    { key: "minus", title: "-DI", type: "line", color: "#ef5350" },
    { key: "adx", title: "ADX", type: "line", color: "#ff7a1a" },
  ],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + p.adxSmoothing,
  repaint: "none",
  label: (p) => `DMI ${p.length} ${p.adxSmoothing}`,
  create: dmiCalculator,
});

defineIndicator({
  id: "aroon", name: "Aroon", shortName: "Aroon", category: "trend",
  keywords: ["aroon up", "aroon down", "new high", "new low"],
  description: "How recently the highest high and lowest low happened, from 0 to 100.",
  doc: "Looks at the last N + 1 candles (this one included). Aroon Up = 100 x (N - candles since the highest high) / N, Aroon Down = 100 x (N - candles since the lowest low) / N. If the extreme happened more than once, the most recent counts. 100 means the extreme is on this candle.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14)],
  outputs: [{ key: "up", title: "Aroon Up", type: "line", color: "#26a69a" }, { key: "down", title: "Aroon Down", type: "line", color: "#ef5350" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `Aroon ${p.length}`,
  create(p) {
    const hi = new Extreme(p.length + 1, "max"), lo = new Extreme(p.length + 1, "min");
    return calculator((bar, v) => {
      const h = v(hi, bar.high), l = v(lo, bar.low);
      if (h === null) return { up: null, down: null };
      return { up: (100 * (p.length - h.ago)) / p.length, down: (100 * (p.length - l.ago)) / p.length };
    });
  },
});

defineIndicator({
  id: "linreg", name: "Linear Regression Channel", shortName: "LinReg", category: "trend",
  keywords: ["regression", "channel", "least squares", "lsma"],
  description: "Best straight-line fit of the last N candles, with bands a few deviations away.",
  doc: "For each candle, fits a least-squares straight line through the last N values of the source and draws where that line ends (the middle). The bands are the middle +/- the deviation multiplier x the standard deviation of the prices around the line. This is a ROLLING channel: every candle has its own fit from data up to that candle only, so it never redraws the past. (A one-off channel drawn over the last N candles, as some platforms show, would redraw as new candles arrive.)",
  plot: "overlay", needs: ["ohlc"],
  inputs: [{ ...lengthInput(100), min: 2 }, sourceInput(), { key: "dev", label: "Deviation", type: "float", default: 2, min: 0, max: 10, step: 0.1 }],
  outputs: [
    { key: "mid", title: "Middle", type: "line", color: ORANGE, lineWidth: 1 },
    { key: "upper", title: "Upper", type: "line", color: "#5b9cf6", lineWidth: 1 },
    { key: "lower", title: "Lower", type: "line", color: "#5b9cf6", lineWidth: 1 },
  ],
  fills: [{ between: ["upper", "lower"], color: "#5b9cf6", opacity: 8, title: "Channel" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `LinReg ${p.length} ${p.dev} ${p.source}`,
  create(p) {
    const lr = new LinReg(p.length);
    return calculator((bar, v) => {
      const r = v(lr, source(bar, p.source));
      if (r === null) return { mid: null, upper: null, lower: null };
      return { mid: r.end, upper: r.end + p.dev * r.std, lower: r.end - p.dev * r.std };
    });
  },
});
