// Momentum indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Rma, movingAverage, MA_KINDS } from "./math.js";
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


