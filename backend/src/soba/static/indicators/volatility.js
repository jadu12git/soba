// Volatility indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { RollingStd, movingAverage } from "./math.js";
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
