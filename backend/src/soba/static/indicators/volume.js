// Volume indicators. They read each candle's volume: the simulated traded volume that Soba's
// market engine produces with every tick and adds up per candle. Nothing here makes up volume.
// See registry.js for what each field means.

import { defineIndicator } from "./registry.js";
import { Sma, Ema, RollingSum, movingAverage, ratio, MA_KINDS } from "./math.js";
import { calculator, lengthInput, sourceInput, source } from "./common.js";

const UP = "#26a69a", DOWN = "#ef5350";

defineIndicator({
  id: "volume", name: "Volume", shortName: "Vol", category: "volume",
  keywords: ["volume", "traded"],
  description: "Simulated traded volume of each candle in its own pane, with an optional average.",
  doc: "Each bar is the candle's total simulated volume from Soba's engine (green when the candle closed at or above its open, red otherwise). The line is a moving average of volume. The forming candle's volume keeps growing until it closes.",
  plot: "pane", needs: ["volume"],
  inputs: [
    { key: "maType", label: "Average", type: "select", default: "sma", choices: [["none", "None"], ...MA_KINDS] },
    lengthInput(20, "Average length", "maLength"),
  ],
  outputs: [
    { key: "vol", title: "Volume", type: "histogram", color: UP, negColor: DOWN, colorBy: "candle" },
    { key: "ma", title: "Volume MA", type: "line", color: "#ff7a1a", lineWidth: 1, when: (p) => p.maType !== "none" },
  ],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `Vol${p.maType === "none" ? "" : ` ${p.maType.toUpperCase()} ${p.maLength}`}`,
  create(p) {
    const ma = p.maType === "none" ? null : movingAverage(p.maType, p.maLength);
    return calculator((bar, v) => ({ vol: bar.volume, ma: ma ? v(ma, bar.volume) : null }));
  },
});

defineIndicator({
  id: "vol_ma", name: "Volume Moving Average", shortName: "Vol MA", category: "volume",
  keywords: ["volume", "average"],
  description: "Moving average of simulated volume as a line.",
  doc: "Moving average (SMA by default) of each candle's simulated volume over N candles.",
  plot: "pane", needs: ["volume"],
  inputs: [lengthInput(20), { key: "maType", label: "MA type", type: "select", default: "sma", choices: MA_KINDS }],
  outputs: [{ key: "ma", title: "Vol MA", type: "line", color: "#ff7a1a" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `Vol MA ${p.length} ${p.maType.toUpperCase()}`,
  create(p) {
    const ma = movingAverage(p.maType, p.length);
    return calculator((bar, v) => ({ ma: v(ma, bar.volume) }));
  },
});

// Session boundaries in simulated UTC: VWAP restarts at each one.
export const VWAP_ANCHORS = [["1h", "1 hour"], ["4h", "4 hours"], ["1d", "1 day"], ["1w", "1 week (from Monday)"]];
const ANCHOR_SEC = { "1h": 3600, "4h": 14400, "1d": 86400 };
export function anchorStart(timeSec, anchor) {
  if (anchor === "1w") {
    const day = Math.floor(timeSec / 86400);
    const weekday = (day + 3) % 7;            // 1970-01-01 was a Thursday; 0 = Monday
    return (day - weekday) * 86400;
  }
  const s = ANCHOR_SEC[anchor];
  return timeSec - (timeSec % s);
}

defineIndicator({
  id: "vwap", name: "Volume Weighted Average Price", shortName: "VWAP", category: "volume",
  keywords: ["vwap", "session", "average price", "volume weighted"],
  description: "Average price of the session so far, weighted by simulated volume. Restarts each session.",
  doc: "From the first candle of each session: VWAP = sum(source x volume) / sum(volume), with HLC3 as source by default. Sessions are fixed slices of simulated UTC time (a day by default), because simulated markets trade around the clock. Bands = VWAP +/- multiplier x the volume-weighted standard deviation sqrt(sum(volume x source^2) / sum(volume) - VWAP^2). Until the session has traded some volume nothing is shown. The first session on the chart starts when the loaded history starts, so it can be partial.",
  mtf: false,   // sessions are fixed slices of time; a higher timeframe would blur them
  plot: "overlay", needs: ["ohlc", "volume"],
  inputs: [
    { key: "anchor", label: "Session", type: "select", default: "1d", choices: VWAP_ANCHORS },
    sourceInput("hlc3"),
    { key: "bands", label: "Band multiplier (0 = none)", type: "float", default: 1, min: 0, max: 5, step: 0.5 },
  ],
  outputs: [
    { key: "vwap", title: "VWAP", type: "line", color: "#ff7a1a" },
    { key: "upper", title: "Upper band", type: "line", color: "#5b9cf6", lineWidth: 1, when: (p) => p.bands > 0 },
    { key: "lower", title: "Lower band", type: "line", color: "#5b9cf6", lineWidth: 1, when: (p) => p.bands > 0 },
  ],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `VWAP ${p.anchor} ${p.source}`,
  create(p) {
    let session = null, pv = 0, v2 = 0, vol = 0;
    return (() => {
      const step = (bar, commit) => {
        const start = anchorStart(bar.time, p.anchor);
        let a = pv, b = v2, c = vol;
        if (start !== session) { a = 0; b = 0; c = 0; }
        const x = source(bar, p.source);
        a += x * bar.volume; b += x * x * bar.volume; c += bar.volume;
        if (commit) { session = start; pv = a; v2 = b; vol = c; }
        const w = ratio(a, c);
        if (w === null) return { vwap: null, upper: null, lower: null };
        const sd = Math.sqrt(Math.max(0, b / c - w * w));
        return { vwap: w, upper: p.bands > 0 ? w + p.bands * sd : null, lower: p.bands > 0 ? w - p.bands * sd : null };
      };
      return { push: (bar) => step(bar, true), peek: (bar) => step(bar, false) };
    })();
  },
});

/** Cumulative line: each candle adds f(bar, previous bar) to a running total that starts at 0. */
function cumulative({ id, name, shortName, description, doc, keywords, add }) {
  return defineIndicator({
    id, name, shortName, category: "volume", description, keywords,
    doc: doc + " The running total starts at 0 on the first loaded candle, so its level depends on how much history is loaded; read its direction and shape, not its value.",
    plot: "pane", needs: ["ohlc", "volume"],
    inputs: [],
    outputs: [{ key: "v", title: shortName, type: "line", color: "#ff7a1a" }],
    warmup: () => 1,
    repaint: "none",
    label: () => shortName,
    create() {
      let total = 0, prev = null;
      return {
        push(bar) { total += add(bar, prev); prev = bar; return { v: total }; },
        peek(bar) { return { v: total + add(bar, prev) }; },
      };
    },
  });
}

cumulative({
  id: "obv", name: "On-Balance Volume", shortName: "OBV", keywords: ["on balance", "cumulative volume"],
  description: "Running total of volume: added on up closes, subtracted on down closes.",
  doc: "If the close is above the previous close, the candle's volume is added; below, it is subtracted; equal, nothing changes.",
  add: (bar, prev) => (prev === null || bar.close === prev.close ? 0 : bar.close > prev.close ? bar.volume : -bar.volume),
});

cumulative({
  id: "ad", name: "Accumulation/Distribution Line", shortName: "A/D", keywords: ["accumulation", "distribution", "chaikin"],
  description: "Running total of volume weighted by where each candle closed within its range.",
  doc: "Money flow multiplier = ((close - low) - (high - close)) / (high - low), between -1 (closed at the low) and +1 (at the high); 0 for a candle with no range. Each candle adds multiplier x volume.",
  add: (bar) => (bar.high === bar.low ? 0 : (((bar.close - bar.low) - (bar.high - bar.close)) / (bar.high - bar.low)) * bar.volume),
});

cumulative({
  id: "pvt", name: "Price Volume Trend", shortName: "PVT", keywords: ["price volume trend"],
  description: "Running total of volume scaled by each candle's percentage change.",
  doc: "Each candle adds volume x (close - previous close) / previous close.",
  add: (bar, prev) => (prev === null || prev.close === 0 ? 0 : (bar.volume * (bar.close - prev.close)) / prev.close),
});

defineIndicator({
  id: "cmf", name: "Chaikin Money Flow", shortName: "CMF", category: "volume",
  keywords: ["chaikin", "money flow"],
  description: "Average of where candles closed within their range, weighted by volume, -1 to 1.",
  doc: "CMF = sum(money flow multiplier x volume) / sum(volume) over N candles, where the multiplier is ((close - low) - (high - close)) / (high - low) (0 for a candle with no range). Undefined (nothing shown) if the N candles had no volume.",
  plot: "pane", needs: ["ohlc", "volume"],
  inputs: [lengthInput(20)],
  outputs: [{ key: "cmf", title: "CMF", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.length,
  repaint: "none",
  label: (p) => `CMF ${p.length}`,
  create(p) {
    const mf = new RollingSum(p.length), vol = new RollingSum(p.length);
    return calculator((bar, v) => {
      const m = bar.high === bar.low ? 0 : ((bar.close - bar.low) - (bar.high - bar.close)) / (bar.high - bar.low);
      return { cmf: ratio(v(mf, m * bar.volume), v(vol, bar.volume)) };
    });
  },
});

defineIndicator({
  id: "vosc", name: "Volume Oscillator", shortName: "VO", category: "volume",
  keywords: ["volume oscillator"],
  description: "Percentage difference between a fast and a slow average of volume.",
  doc: "VO = 100 x (EMA(volume, fast) - EMA(volume, slow)) / EMA(volume, slow). Undefined if the slow average is 0.",
  plot: "pane", needs: ["volume"],
  inputs: [lengthInput(5, "Fast length", "fast"), lengthInput(10, "Slow length", "slow")],
  check: (p) => (p.fast >= p.slow ? "Fast length must be shorter than slow length" : null),
  outputs: [{ key: "vo", title: "VO %", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 0, label: "0" }],
  warmup: (p) => p.slow,
  repaint: "none",
  label: (p) => `VO ${p.fast} ${p.slow}`,
  create(p) {
    const f = new Ema(p.fast), s = new Ema(p.slow);
    return calculator((bar, v) => {
      const a = v(f, bar.volume), b = v(s, bar.volume);
      const r = a === null ? null : ratio(a - b, b);
      return { vo: r === null ? null : 100 * r };
    });
  },
});

defineIndicator({
  id: "rvol", name: "Relative Volume", shortName: "RVOL", category: "volume",
  keywords: ["relative volume", "rvol", "unusual volume"],
  description: "This candle's volume divided by the average of the N candles before it.",
  doc: "RVOL = volume / SMA(volume of the previous N candles). 1 means normal, 2 means twice the usual. The current candle is not part of its own average. On the forming candle volume is still growing, so RVOL there starts low and rises until the candle closes. Undefined if the previous N candles had no volume.",
  plot: "pane", needs: ["volume"],
  inputs: [lengthInput(20)],
  outputs: [{ key: "rvol", title: "RVOL", type: "histogram", color: "#ff7a1a", negColor: "#ff7a1a" }],
  levels: [{ value: 1, label: "1" }],
  warmup: (p) => p.length + 1,
  repaint: "none",
  label: (p) => `RVOL ${p.length}`,
  create(p) {
    const avg = new Sma(p.length);
    return {
      push(bar) { const r = ratio(bar.volume, avg.value()); avg.push(bar.volume); return { rvol: r }; },
      peek(bar) { return { rvol: ratio(bar.volume, avg.value()) }; },
    };
  },
});

// ---- Order flow on candles: buy volume vs sell volume ------------------------------------------
// Every simulated tick's volume is split by the engine into buyer-initiated (traded at the ask) and
// seller-initiated (at the bid). Candles add that up as "bv". Delta = buy volume - sell volume.
const deltaOf = (bar) => (bar.buyVolume === null || bar.buyVolume === undefined ? null : 2 * bar.buyVolume - bar.volume);

defineIndicator({
  id: "vol_delta", name: "Volume Delta", shortName: "Delta", category: "volume",
  keywords: ["delta", "order flow", "buy volume", "sell volume", "aggressor"],
  description: "Simulated buy volume minus sell volume for each candle.",
  doc: "Soba's engine splits every simulated tick's volume into buyer-initiated volume (traded at the ask) and seller-initiated volume (at the bid); a candle adds them up. Delta = buy volume - sell volume = 2 x buy volume - total volume. Green above zero (buyers were more aggressive), red below. The forming candle's delta keeps changing until it closes. Simulated order flow, not real exchange data.",
  plot: "pane", needs: ["volume", "buyVolume"],
  inputs: [],
  outputs: [{ key: "delta", title: "Delta", type: "histogram", color: "#26a69a", negColor: "#ef5350" }],
  levels: [{ value: 0, label: "0" }],
  warmup: () => 1,
  repaint: "none",
  label: () => "Delta",
  create() {
    return { push: (bar) => ({ delta: deltaOf(bar) }), peek: (bar) => ({ delta: deltaOf(bar) }) };
  },
});

defineIndicator({
  id: "cvd", name: "Cumulative Volume Delta", shortName: "CVD", category: "volume",
  keywords: ["cumulative delta", "cvd", "order flow", "buy volume", "sell volume"],
  description: "Running total of simulated buy minus sell volume, optionally restarting each session.",
  doc: "Adds each candle's volume delta (simulated buy volume - sell volume) to a running total. With a session chosen, the total restarts at 0 at the start of each session (fixed slices of simulated UTC time); with 'whole chart' it starts at 0 on the first loaded candle, so read its direction rather than its level. A candle without buy/sell data (from an older server) adds nothing and is reported as missing.",
  plot: "pane", needs: ["volume", "buyVolume"],
  inputs: [{ key: "anchor", label: "Restart every", type: "select", default: "none", choices: [["none", "Never (whole chart)"], ...VWAP_ANCHORS] }],
  outputs: [{ key: "cvd", title: "CVD", type: "line", color: "#ff7a1a" }],
  levels: [{ value: 0, label: "0" }],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `CVD${p.anchor === "none" ? "" : ` ${p.anchor}`}`,
  create(p) {
    let total = 0, session = null;
    const step = (bar, commit) => {
      const d = deltaOf(bar);
      const start = p.anchor === "none" ? 0 : anchorStart(bar.time, p.anchor);
      const base = start === session ? total : 0;
      if (commit) { session = start; total = base + (d ?? 0); }
      return { cvd: d === null ? null : base + d };
    };
    return { push: (bar) => step(bar, true), peek: (bar) => step(bar, false) };
  },
});
