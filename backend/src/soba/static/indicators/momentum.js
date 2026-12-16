// Momentum indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Sma, Ema, Rma, Window, RollingSum, Extreme, Lag, movingAverage, ratio, MA_KINDS } from "./math.js";
import { calculator, lengthInput, sourceInput, source, diff } from "./common.js";

defineIndicator({
  id: "rsi", name: "Relative Strength Index", shortName: "RSI", category: "momentum",
  keywords: ["oscillator", "overbought", "oversold", "wilder"],
  description: "Compares recent gains with recent losses on a 0 to 100 scale.",
  doc: "change = source - previous source. Average gain and average loss use Wilder's smoothing (alpha = 1/N, seeded with the simple average of the first N changes). RSI = 100 - 100 / (1 + average gain / average loss). If there were no losses RSI is 100, no gains 0, and if price did not move at all it is 50. Needs N+1 candles. The 70 and 30 lines are common conventions, not signals.",
  plot: "pane",
  needs: ["ohlc"],
  inputs: [
    lengthInput(14), sourceInput(),
    { key: "maType", label: "Smoothing line", type: "select", default: "none", choices: [["none", "None"], ...MA_KINDS] },
    lengthInput(14, "Smoothing length", "maLength"),
  ],
  outputs: [
    { key: "rsi", title: "RSI", type: "line", color: "#ff7a1a" },
    { key: "ma", title: "RSI MA", type: "line", color: "#f5c542", lineWidth: 1, when: (p) => p.maType !== "none" },
  ],
  levels: [{ value: 70, label: "70" }, { value: 50, label: "50" }, { value: 30, label: "30" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `RSI ${p.length} ${p.source}`,
  create(p) {
    const up = new Rma(p.length), down = new Rma(p.length);
    const ma = p.maType === "none" ? null : movingAverage(p.maType, p.maLength);
    let prev = null;
    return calculator((bar, v, commit) => {
      const x = source(bar, p.source);
      let rsi = null;
      if (prev !== null) {
        const ch = x - prev;
        rsi = rsiFrom(v(up, Math.max(ch, 0)), v(down, Math.max(-ch, 0)));
      }
      if (commit) prev = x;
      return { rsi, ma: ma && rsi !== null ? v(ma, rsi) : null };
    });
  },
});

export function rsiFrom(avgUp, avgDown) {
  if (avgUp === null || avgDown === null) return null;
  if (avgDown === 0) return avgUp === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgUp / avgDown);
}

defineIndicator({
  id: "macd", name: "Moving Average Convergence Divergence", shortName: "MACD", category: "momentum",
  keywords: ["oscillator", "signal line", "histogram"],
  description: "Distance between a fast and a slow moving average, with a signal line and histogram.",
  doc: "MACD line = MA(source, fast) - MA(source, slow). Signal = MA(MACD line, signal length), starting once the MACD line exists. Histogram = MACD - Signal. EMAs are seeded with a simple average (see EMA). First full value after slow + signal - 1 candles.",
  plot: "pane",
  needs: ["ohlc"],
  inputs: [
    lengthInput(12, "Fast length", "fast"), lengthInput(26, "Slow length", "slow"), sourceInput(),
    lengthInput(9, "Signal smoothing", "signal", 50),
    { key: "oscMa", label: "Oscillator MA type", type: "select", default: "ema", choices: [["ema", "EMA"], ["sma", "SMA"]] },
    { key: "sigMa", label: "Signal MA type", type: "select", default: "ema", choices: [["ema", "EMA"], ["sma", "SMA"]] },
  ],
  check: (p) => (p.fast >= p.slow ? "Fast length must be shorter than slow length" : null),
  outputs: [
    { key: "hist", title: "Histogram", type: "histogram", color: "#26a69a", negColor: "#ef5350" },
    { key: "macd", title: "MACD", type: "line", color: "#ff7a1a" },
    { key: "signal", title: "Signal", type: "line", color: "#5b9cf6" },
  ],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.slow + p.signal - 1,
  repaint: "none",
  label: (p) => `MACD ${p.fast} ${p.slow} ${p.signal} ${p.source}`,
  create(p) {
    const fast = movingAverage(p.oscMa, p.fast), slow = movingAverage(p.oscMa, p.slow);
    const sig = movingAverage(p.sigMa, p.signal);
    return calculator((bar, v) => {
      const x = source(bar, p.source);
      const macd = diff(v(fast, x), v(slow, x));
      const signal = macd === null ? null : v(sig, macd);
      return { macd, signal, hist: diff(macd, signal) };
    });
  },
});



// ---- Stochastic family ----------------------------------------------------------------------
// Where the value sits inside its recent range: 0 = at the lowest low, 100 = at the highest high.
// A range of zero (flat market) reads 50.
const stochPct = (x, hi, lo) => (hi === lo ? 50 : (100 * (x - lo)) / (hi - lo));

defineIndicator({
  id: "stoch", name: "Stochastic Oscillator", shortName: "Stoch", category: "momentum",
  keywords: ["stochastic", "%k", "%d", "oscillator", "overbought", "oversold"],
  description: "Where the close sits inside the recent high-low range, 0 to 100.",
  doc: "Raw %K = 100 x (close - lowest low of N) / (highest high of N - lowest low of N); 50 if the range is zero. %K = SMA(raw %K, K smoothing), %D = SMA(%K, D smoothing). The 80 / 20 lines are conventions, not signals.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14, "%K length"), lengthInput(1, "%K smoothing", "smoothK", 50), lengthInput(3, "%D smoothing", "smoothD", 50)],
  outputs: [{ key: "k", title: "%K", type: "line", color: "#ff7a1a" }, { key: "d", title: "%D", type: "line", color: "#5b9cf6" }],
  levels: [{ value: 80, label: "80" }, { value: 50, label: "50" }, { value: 20, label: "20" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + p.smoothK + p.smoothD - 2,
  repaint: "none",
  label: (p) => `Stoch ${p.length} ${p.smoothK} ${p.smoothD}`,
  create(p) {
    const hi = new Extreme(p.length, "max"), lo = new Extreme(p.length, "min");
    const sk = new Sma(p.smoothK), sd = new Sma(p.smoothD);
    return calculator((bar, v) => {
      const h = v(hi, bar.high), l = v(lo, bar.low);
      const k = h === null ? null : v(sk, stochPct(bar.close, h.value, l.value));
      return { k, d: k === null ? null : v(sd, k) };
    });
  },
});

defineIndicator({
  id: "stoch_rsi", name: "Stochastic RSI", shortName: "Stoch RSI", category: "momentum",
  keywords: ["stochastic", "rsi", "oscillator"],
  description: "The Stochastic formula applied to RSI instead of price: very fast, 0 to 100.",
  doc: "RSI is calculated as in the RSI indicator. Raw = 100 x (RSI - lowest RSI of the stochastic length) / (highest - lowest RSI); 50 if they are equal. %K = SMA(raw, K), %D = SMA(%K, D).",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14, "RSI length", "rsiLength"), lengthInput(14, "Stochastic length", "length"), sourceInput(),
    lengthInput(3, "%K smoothing", "smoothK", 50), lengthInput(3, "%D smoothing", "smoothD", 50)],
  outputs: [{ key: "k", title: "%K", type: "line", color: "#ff7a1a" }, { key: "d", title: "%D", type: "line", color: "#5b9cf6" }],
  levels: [{ value: 80, label: "80" }, { value: 20, label: "20" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.rsiLength + p.length + p.smoothK + p.smoothD - 2,
  repaint: "none",
  label: (p) => `Stoch RSI ${p.smoothK} ${p.smoothD} ${p.rsiLength} ${p.length} ${p.source}`,
  create(p) {
    const up = new Rma(p.rsiLength), down = new Rma(p.rsiLength);
    const hi = new Extreme(p.length, "max"), lo = new Extreme(p.length, "min");
    const sk = new Sma(p.smoothK), sd = new Sma(p.smoothD);
    let prev = null;
    return calculator((bar, v, commit) => {
      const x = source(bar, p.source);
      let k = null;
      if (prev !== null) {
        const ch = x - prev;
        const rsi = rsiFrom(v(up, Math.max(ch, 0)), v(down, Math.max(-ch, 0)));
        if (rsi !== null) {
          const h = v(hi, rsi), l = v(lo, rsi);
          if (h !== null) k = v(sk, stochPct(rsi, h.value, l.value));
        }
      }
      if (commit) prev = x;
      return { k, d: k === null ? null : v(sd, k) };
    });
  },
});

defineIndicator({
  id: "cci", name: "Commodity Channel Index", shortName: "CCI", category: "momentum",
  keywords: ["commodity channel", "oscillator", "lambert"],
  description: "How far price is from its average, measured in mean deviations.",
  doc: "CCI = (source - SMA(source, N)) / (0.015 x mean absolute deviation of the source from that SMA over N). The source is HLC3 (typical price) by default. If all N values are equal the deviation is zero and CCI is shown as 0.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(20), sourceInput("hlc3")],
  outputs: [{ key: "cci", title: "CCI", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 100, label: "100" }, { value: 0, label: "0" }, { value: -100, label: "-100" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `CCI ${p.length} ${p.source}`,
  create(p) {
    const w = new Window(p.length);
    const calc = (vals) => {
      const m = vals.reduce((s, x) => s + x, 0) / vals.length;
      const md = vals.reduce((s, x) => s + Math.abs(x - m), 0) / vals.length;
      const x = vals[vals.length - 1];
      return md === 0 ? 0 : (x - m) / (0.015 * md);
    };
    return calculator((bar, _v, commit) => {
      const x = source(bar, p.source);
      const vals = [];
      for (let i = commit || !w.full ? 0 : 1; i < w.size; i++) vals.push(w.at(i));
      vals.push(x);
      if (commit) w.push(x);
      return { cci: vals.length < p.length ? null : calc(vals.slice(-p.length)) };
    });
  },
});

defineIndicator({
  id: "willr", name: "Williams %R", shortName: "%R", category: "momentum",
  keywords: ["williams", "percent r", "oscillator"],
  description: "Like the Stochastic, upside down: 0 at the recent high, -100 at the recent low.",
  doc: "%R = -100 x (highest high of N - close) / (highest high of N - lowest low of N). A zero range reads -50.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(14)],
  outputs: [{ key: "r", title: "%R", type: "line", color: "#ff7a1a" }],
  levels: [{ value: -20, label: "-20" }, { value: -50, label: "-50" }, { value: -80, label: "-80" }],
  range: { min: -100, max: 0 },
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `%R ${p.length}`,
  create(p) {
    const hi = new Extreme(p.length, "max"), lo = new Extreme(p.length, "min");
    return calculator((bar, v) => {
      const h = v(hi, bar.high), l = v(lo, bar.low);
      return { r: h === null ? null : stochPct(bar.close, h.value, l.value) - 100 };
    });
  },
});

defineIndicator({
  id: "roc", name: "Rate of Change", shortName: "ROC", category: "momentum",
  keywords: ["rate of change", "percent change"],
  description: "Percentage change of the source compared with N candles ago.",
  doc: "ROC = 100 x (source - source N candles ago) / source N candles ago. Shown as nothing if the old value is 0.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(9), sourceInput()],
  outputs: [{ key: "roc", title: "ROC", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `ROC ${p.length} ${p.source}`,
  create(p) {
    const lag = new Lag(p.length);
    return calculator((bar, v) => {
      const x = source(bar, p.source), old = v(lag, x);
      const r = ratio(old === null ? null : x - old, old);
      return { roc: r === null ? null : 100 * r };
    });
  },
});

defineIndicator({
  id: "mom", name: "Momentum", shortName: "Mom", category: "momentum",
  keywords: ["momentum", "change"],
  description: "Price now minus price N candles ago.",
  doc: "Momentum = source - source N candles ago, in price units.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(10), sourceInput()],
  outputs: [{ key: "mom", title: "Momentum", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `Mom ${p.length} ${p.source}`,
  create(p) {
    const lag = new Lag(p.length);
    return calculator((bar, v) => {
      const x = source(bar, p.source), old = v(lag, x);
      return { mom: old === null ? null : x - old };
    });
  },
});

defineIndicator({
  id: "ao", name: "Awesome Oscillator", shortName: "AO", category: "momentum",
  keywords: ["awesome", "bill williams", "histogram"],
  description: "Fast minus slow simple average of the candle midpoints, as a histogram.",
  doc: "AO = SMA(HL2, 5) - SMA(HL2, 34). A bar is green when it is higher than the bar before it and red when it is lower (that is the usual colouring, not a signal).",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(5, "Fast length", "fast"), lengthInput(34, "Slow length", "slow")],
  check: (p) => (p.fast >= p.slow ? "Fast length must be shorter than slow length" : null),
  outputs: [{ key: "ao", title: "AO", type: "histogram", color: "#26a69a", negColor: "#ef5350", colorBy: "change" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.slow,
  repaint: "none",
  label: (p) => `AO ${p.fast} ${p.slow}`,
  create(p) {
    const f = new Sma(p.fast), s = new Sma(p.slow);
    return calculator((bar, v) => {
      const x = (bar.high + bar.low) / 2;
      return { ao: diff(v(f, x), v(s, x)) };
    });
  },
});

defineIndicator({
  id: "tsi", name: "True Strength Index", shortName: "TSI", category: "momentum",
  keywords: ["true strength", "double smoothed"],
  description: "Double-smoothed price change, scaled from -100 to 100, with a signal line.",
  doc: "change = source - previous source. TSI = 100 x EMA(EMA(change, long), short) / EMA(EMA(|change|, long), short). Signal = EMA(TSI, signal length). If price did not move at all the ratio is undefined and nothing is shown.",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(25, "Long length", "long"), lengthInput(13, "Short length", "short"), lengthInput(13, "Signal length", "signal"), sourceInput()],
  outputs: [{ key: "tsi", title: "TSI", type: "line", color: "#ff7a1a" }, { key: "signal", title: "Signal", type: "line", color: "#5b9cf6" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.long + p.short + p.signal - 1,
  repaint: "none",
  label: (p) => `TSI ${p.long} ${p.short} ${p.signal}`,
  create(p) {
    const n1 = new Ema(p.long), n2 = new Ema(p.short), d1 = new Ema(p.long), d2 = new Ema(p.short), sig = new Ema(p.signal);
    let prev = null;
    return calculator((bar, v, commit) => {
      const x = source(bar, p.source);
      let tsi = null;
      if (prev !== null) {
        const ch = x - prev;
        const a = v(n1, ch), b = v(d1, Math.abs(ch));
        const num = a === null ? null : v(n2, a), den = b === null ? null : v(d2, b);
        const r = ratio(num, den);
        tsi = r === null ? null : 100 * r;
      }
      if (commit) prev = x;
      return { tsi, signal: tsi === null ? null : v(sig, tsi) };
    });
  },
});

defineIndicator({
  id: "uo", name: "Ultimate Oscillator", shortName: "UO", category: "momentum",
  keywords: ["ultimate", "williams", "buying pressure"],
  description: "Buying pressure averaged over three lengths at once, 0 to 100.",
  doc: "Buying pressure BP = close - min(low, previous close). True range TR = max(high, previous close) - min(low, previous close). For each length, average = sum(BP) / sum(TR). UO = 100 x (4 x fast average + 2 x middle average + slow average) / 7. A length whose true range sums to zero makes UO undefined (nothing shown).",
  plot: "pane", needs: ["ohlc"],
  inputs: [lengthInput(7, "Fast length", "fast"), lengthInput(14, "Middle length", "mid"), lengthInput(28, "Slow length", "slow")],
  outputs: [{ key: "uo", title: "UO", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 70, label: "70" }, { value: 30, label: "30" }],
  range: { min: 0, max: 100 },
  warmup: (p) => Math.max(p.fast, p.mid, p.slow) + 1,
  repaint: "none",
  label: (p) => `UO ${p.fast} ${p.mid} ${p.slow}`,
  create(p) {
    const sums = [p.fast, p.mid, p.slow].map((n) => ({ bp: new RollingSum(n), tr: new RollingSum(n) }));
    let prevClose = null;
    return calculator((bar, v, commit) => {
      let uo = null;
      if (prevClose !== null) {
        const lo = Math.min(bar.low, prevClose), hi = Math.max(bar.high, prevClose);
        const avgs = sums.map((s) => ratio(v(s.bp, bar.close - lo), v(s.tr, hi - lo)));
        if (!avgs.includes(null)) uo = (100 * (4 * avgs[0] + 2 * avgs[1] + avgs[2])) / 7;
      }
      if (commit) prevClose = bar.close;
      return { uo };
    });
  },
});

defineIndicator({
  id: "mfi", name: "Money Flow Index", shortName: "MFI", category: "momentum",
  keywords: ["money flow", "volume", "rsi"],
  description: "An RSI that also weighs each candle by its simulated volume, 0 to 100.",
  doc: "Typical price TP = (high + low + close) / 3. Money flow = TP x volume (simulated volume from Soba's engine). It counts as positive when TP rose versus the previous candle and negative when it fell (unchanged counts as neither). MFI = 100 - 100 / (1 + sum of positive flow / sum of negative flow) over N candles. No negative flow gives 100, neither gives 50.",
  plot: "pane", needs: ["ohlc", "volume"],
  inputs: [lengthInput(14)],
  outputs: [{ key: "mfi", title: "MFI", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 80, label: "80" }, { value: 20, label: "20" }],
  range: { min: 0, max: 100 },
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `MFI ${p.length}`,
  create(p) {
    const pos = new RollingSum(p.length), neg = new RollingSum(p.length);
    let prevTp = null;
    return calculator((bar, v, commit) => {
      const tp = (bar.high + bar.low + bar.close) / 3;
      let mfi = null;
      if (prevTp !== null) {
        const flow = tp * bar.volume;
        mfi = rsiFrom(v(pos, tp > prevTp ? flow : 0), v(neg, tp < prevTp ? flow : 0));
      }
      if (commit) prevTp = tp;
      return { mfi };
    });
  },
});
