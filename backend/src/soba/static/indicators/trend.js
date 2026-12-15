// Trend indicators. See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Sma, Ema, Wma } from "./math.js";
import { calculator, lengthInput, sourceInput, source } from "./common.js";

const ORANGE = "#ff7a1a";

// The three plain moving averages differ only in their math block, so one helper defines each.
function movingAverage({ id, shortName, name, Block, defaultLength, description, doc, keywords }) {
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

movingAverage({
  id: "sma", shortName: "SMA", name: "Simple Moving Average", Block: Sma, defaultLength: 20,
  keywords: ["moving average", "ma"],
  description: "Average price over the last N candles. Smooths out noise to show the direction.",
  doc: "SMA = (sum of the source over the last N closed candles) / N. The first value appears on the N-th candle. On the forming candle it uses the current price in place of that candle's close, so the last point moves until the candle closes.",
});

movingAverage({
  id: "ema", shortName: "EMA", name: "Exponential Moving Average", Block: Ema, defaultLength: 20,
  keywords: ["moving average", "ma", "exponential"],
  description: "Moving average that gives recent prices more weight, so it reacts faster than an SMA.",
  doc: "alpha = 2 / (N + 1). EMA = alpha * source + (1 - alpha) * previous EMA. The first value (on the N-th candle) is the simple average of the first N values; recursion starts from there. Older candles never stop counting completely, so values depend a little on how much history is loaded (about 1000 candles here).",
});

movingAverage({
  id: "wma", shortName: "WMA", name: "Weighted Moving Average", Block: Wma, defaultLength: 20,
  keywords: ["moving average", "ma", "linear weighted"],
  description: "Moving average where the newest candle counts N times, the one before N-1 times, and so on.",
  doc: "WMA = (N * x[0] + (N-1) * x[1] + ... + 1 * x[N-1]) / (N * (N+1) / 2), where x[0] is the newest value.",
});
