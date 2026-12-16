// Support & resistance indicators (Stage 3): previous period highs/lows, pivot points, automatic
// support/resistance, automatic Fibonacci retracements and anchored VWAP.
//
// Periods ("previous day" and so on) are fixed slices of SIMULATED UTC time: Soba's markets trade
// 24/7, so there is no exchange session; a day runs 00:00 to 24:00 simulated UTC and a week starts
// on Monday, exactly like the VWAP anchors and the TPO sessions.

import { defineIndicator } from "./registry.js";
import { source, ratio } from "./math.js";
import { sourceInput } from "./common.js";
import { anchorStart, VWAP_ANCHORS } from "./volume.js";
import { createPivotFinder, createAtr } from "./swings.js";

const R = "#f23645", S = "#22ab94", P = "#ff7a1a", GREY = "#8b93a1";
export const PERIOD_CHOICES = [["auto", "Auto (fits the chart timeframe)"], ...VWAP_ANCHORS];
const periodInput = (d = "auto", label = "Period") => ({ key: "period", label, type: "select", default: d, choices: PERIOD_CHOICES });

/**
 * "auto" picks a period that has several complete periods in a normal history of about 1000
 * candles: 1m chart 1 hour, 5m-15m 4 hours, 30m-1h 1 day, longer 1 week.
 */
export function resolvePeriod(period, barSeconds) {
  if (period !== "auto") return period;
  const s = barSeconds ?? 60;
  return s <= 60 ? "1h" : s <= 900 ? "4h" : s <= 3600 ? "1d" : "1w";
}
const PERIOD_NOTE = "Auto picks 1 hour on a 1m chart, 4 hours on 5m and 15m, 1 day on 30m and 1h, and 1 week above. Periods are fixed slices of simulated UTC time (markets run 24/7); a week starts on Monday. The very first period on the chart is usually cut off by the start of the history, so it is not used as a 'previous' period: its high and low would be wrong. Use a period longer than the chart's timeframe.";

/**
 * Tracks the current and previous period's open/high/low/close.
 * Returns { prev, cur } after each candle; prev is null until one COMPLETE period has passed.
 */
export function createPeriodTracker(period) {
  let cur = null, prev = null, first = true;
  const step = (bar, commit) => {
    const start = anchorStart(bar.time, period);
    let c = cur, pv = prev;
    if (!c || start !== c.start) {
      if (c) pv = c.partial ? null : c;
      c = { start, open: bar.open, high: bar.high, low: bar.low, close: bar.close, partial: first && bar.time > start };
      if (commit) first = false;
    } else c = { ...c, high: Math.max(c.high, bar.high), low: Math.min(c.low, bar.low), close: bar.close };
    if (commit) { cur = c; prev = pv; }
    return { prev: pv, cur: c };
  };
  return { push: (bar) => step(bar, true), peek: (bar) => step(bar, false) };
}

// ---- Previous period high / low ----------------------------------------------------------------------
defineIndicator({
  id: "prev_levels", name: "Previous Period High & Low", shortName: "PHL", category: "levels",
  keywords: ["previous day high", "pdh", "pdl", "previous week", "pwh", "pwl", "session high", "session low", "prior", "yesterday"],
  description: "Last hour, 4 hours, day or week's high, low and close, plus the current one's range so far.",
  doc: `For every candle, the high, low and close of the previous complete period (previous day high PDH, previous day low PDL, and so on), and optionally the high and low of the current period so far. ${PERIOD_NOTE}`,
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [periodInput(), { key: "showClose", label: "Show previous close", type: "bool", default: false },
    { key: "showCurrent", label: "Show current period's high and low so far", type: "bool", default: false }],
  outputs: [
    { key: "prevHigh", title: "Previous high", type: "line", color: R, lineWidth: 1, step: true },
    { key: "prevLow", title: "Previous low", type: "line", color: S, lineWidth: 1, step: true },
    { key: "prevClose", title: "Previous close", type: "line", color: GREY, lineWidth: 1, lineStyle: 2, step: true, when: (p) => p.showClose },
    { key: "curHigh", title: "Current high", type: "line", color: R, lineWidth: 1, lineStyle: 1, step: true, when: (p) => p.showCurrent },
    { key: "curLow", title: "Current low", type: "line", color: S, lineWidth: 1, lineStyle: 1, step: true, when: (p) => p.showCurrent },
  ],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `PHL ${p.period}`,
  create(p, ctx) {
    const t = createPeriodTracker(resolvePeriod(p.period, ctx?.barSeconds));
    const vals = ({ prev, cur }) => ({
      prevHigh: prev?.high ?? null, prevLow: prev?.low ?? null, prevClose: p.showClose ? prev?.close ?? null : null,
      curHigh: p.showCurrent ? cur.high : null, curLow: p.showCurrent ? cur.low : null,
    });
    return { push: (bar) => vals(t.push(bar)), peek: (bar) => vals(t.peek(bar)) };
  },
});

// ---- Pivot points -------------------------------------------------------------------------------------
export const PIVOT_TYPES = [["classic", "Classic"], ["fibonacci", "Fibonacci"], ["woodie", "Woodie"], ["camarilla", "Camarilla"], ["demark", "DeMark"]];

/** Pivot levels from the previous period's open, high, low and close. */
export function pivotLevels(type, { open, high: H, low: L, close: C }) {
  const r = H - L;
  const none = { r2: null, r3: null, s2: null, s3: null };
  switch (type) {
    case "fibonacci": {
      const pp = (H + L + C) / 3;
      return { p: pp, r1: pp + 0.382 * r, r2: pp + 0.618 * r, r3: pp + r, s1: pp - 0.382 * r, s2: pp - 0.618 * r, s3: pp - r };
    }
    case "woodie": {
      const pp = (H + L + 2 * C) / 4;
      return { p: pp, r1: 2 * pp - L, r2: pp + r, r3: H + 2 * (pp - L), s1: 2 * pp - H, s2: pp - r, s3: L - 2 * (H - pp) };
    }
    case "camarilla": {
      const pp = (H + L + C) / 3, k = 1.1 * r;
      return { p: pp, r1: C + k / 12, r2: C + k / 6, r3: C + k / 4, s1: C - k / 12, s2: C - k / 6, s3: C - k / 4 };
    }
    case "demark": {
      const x = C < open ? H + 2 * L + C : C > open ? 2 * H + L + C : H + L + 2 * C;
      return { p: x / 4, r1: x / 2 - L, s1: x / 2 - H, ...none };
    }
    default: {
      const pp = (H + L + C) / 3;
      return { p: pp, r1: 2 * pp - L, r2: pp + r, r3: H + 2 * (pp - L), s1: 2 * pp - H, s2: pp - r, s3: L - 2 * (H - pp) };
    }
  }
}

const level = (key, title, color, extra = {}) => ({ key, title, type: "line", color, lineWidth: 1, step: true, ...extra });
defineIndicator({
  id: "pivots", name: "Pivot Points", shortName: "Pivots", category: "levels",
  keywords: ["pivot", "pivot points", "classic", "fibonacci", "woodie", "camarilla", "demark", "r1", "s1", "floor"],
  description: "Classic, Fibonacci, Woodie, Camarilla or DeMark pivot levels from the previous period.",
  doc: `From the previous period's high H, low L, close C (and open O for DeMark). Classic: P = (H+L+C)/3, R1 = 2P-L, S1 = 2P-H, R2 = P+(H-L), S2 = P-(H-L), R3 = H+2(P-L), S3 = L-2(H-P). Fibonacci: P as classic, R/S = P ± 0.382, 0.618, 1.000 x (H-L). Woodie: P = (H+L+2C)/4, then as classic. Camarilla: R/S = C ± (H-L) x 1.1/12, 1.1/6, 1.1/4. DeMark: X = H+2L+C if C<O, 2H+L+C if C>O, else H+L+2C; P = X/4, R1 = X/2-L, S1 = X/2-H (no R2/R3). ${PERIOD_NOTE}`,
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [{ key: "type", label: "Type", type: "select", default: "classic", choices: PIVOT_TYPES }, periodInput()],
  outputs: [
    level("p", "P", P), level("r1", "R1", R), level("r2", "R2", R, { lineStyle: 2 }), level("r3", "R3", R, { lineStyle: 1 }),
    level("s1", "S1", S), level("s2", "S2", S, { lineStyle: 2 }), level("s3", "S3", S, { lineStyle: 1 }),
  ],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `Pivots ${p.type} ${p.period}`,
  create(p, ctx) {
    const t = createPeriodTracker(resolvePeriod(p.period, ctx?.barSeconds));
    const empty = { p: null, r1: null, r2: null, r3: null, s1: null, s2: null, s3: null };
    const vals = ({ prev }) => (prev ? pivotLevels(p.type, prev) : empty);
    return { push: (bar) => vals(t.push(bar)), peek: (bar) => vals(t.peek(bar)) };
  },
});

// ---- Auto support / resistance ------------------------------------------------------------------------
/**
 * Group swing prices that lie within `tol` of their neighbour. Returns clusters
 * [{ price (average), touches, first (earliest time), last }] strongest first.
 */
export function clusterLevels(points, tol) {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const out = [];
  let cur = null;
  for (const pt of sorted) {
    if (cur && pt.price - cur.top <= tol) {
      cur.sum += pt.price; cur.touches++; cur.top = pt.price;
      cur.first = Math.min(cur.first, pt.time); cur.last = Math.max(cur.last, pt.time);
    } else {
      cur = { sum: pt.price, touches: 1, top: pt.price, first: pt.time, last: pt.time };
      out.push(cur);
    }
  }
  return out.map((c) => ({ price: c.sum / c.touches, touches: c.touches, first: c.first, last: c.last }))
    .sort((a, b) => b.touches - a.touches || b.last - a.last);
}

defineIndicator({
  id: "auto_sr", name: "Auto Support & Resistance", shortName: "Auto S/R", category: "levels",
  keywords: ["support", "resistance", "s/r", "sr", "levels", "zones", "horizontal", "automatic"],
  description: "Horizontal levels where several swing highs and lows lined up.",
  doc: "Takes the latest N confirmed swing highs and lows (Market Structure's swing rule) and groups prices that are within the tolerance (x ATR(14)) of each other. A group with at least the minimum number of swings is a level, drawn at the group's average price from its first swing to now. The strongest levels (most swings, then most recent) are shown. A level below the last close is support (green), above it resistance (red), so the colour flips when price crosses it.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [
    { key: "left", label: "Swing: candles each side", type: "int", default: 5, min: 1, max: 50 },
    { key: "lookback", label: "Use the latest N swings", type: "int", default: 40, min: 4, max: 300 },
    { key: "tolerance", label: "Group within x ATR", type: "float", default: 0.5, min: 0.05, max: 5, step: 0.05 },
    { key: "minTouches", label: "At least N swings per level", type: "int", default: 2, min: 1, max: 10 },
    { key: "maxLevels", label: "Show at most N levels", type: "int", default: 6, min: 1, max: 30 },
  ],
  outputs: [
    { key: "support", title: "Support", type: "object", color: S, lineWidth: 2 },
    { key: "resistance", title: "Resistance", type: "object", color: R, lineWidth: 2 },
  ],
  warmup: (p) => 2 * p.left + 1,
  repaint: "redraws",
  repaintNote: "The levels are rebuilt from the latest swings each time a new swing is confirmed, so a level can move, appear or disappear. Swings are only used after their confirmation candle closed.",
  label: (p) => `Auto S/R ${p.left} ${p.tolerance}ATR`,
  create(p) {
    const pivots = createPivotFinder(p.left, p.left);
    const atr = createAtr(14);
    const swings = [];
    let levels = [], last = null;
    return {
      push(bar) {
        const a = atr.push(bar);
        const found = pivots.push(bar);
        if (found.length) {
          swings.push(...found);
          if (swings.length > p.lookback) swings.splice(0, swings.length - p.lookback);
          levels = a === null ? [] : clusterLevels(swings, p.tolerance * a).filter((c) => c.touches >= p.minTouches).slice(0, p.maxLevels);
        }
        last = bar.close;
        return {};
      },
      peek() { return {}; },
      objects() {
        return levels.map((l) => {
          const res = last !== null && l.price > last;
          return { type: "hline", t0: l.first, t1: null, price: l.price, style: res ? "resistance" : "support", text: `${res ? "R" : "S"} ×${l.touches}`, showPrice: true };
        });
      },
      summary() { return `${levels.length} level${levels.length === 1 ? "" : "s"}`; },
    };
  },
});

// ---- Auto Fibonacci -----------------------------------------------------------------------------------
export const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_EXTENSIONS = [1.272, 1.618];

/** Retracement prices for a leg from `from` to `to` (the move being retraced). */
export function fibLevels(from, to, ratios) {
  return ratios.map((r) => ({ ratio: r, price: to - r * (to - from) }));
}

defineIndicator({
  id: "auto_fib", name: "Auto Fibonacci Retracement", shortName: "Auto Fib", category: "levels",
  keywords: ["fibonacci", "fib", "retracement", "golden", "0.618", "extension", "automatic"],
  description: "Fibonacci retracement levels on the latest swing move, drawn automatically.",
  doc: "Uses the latest confirmed swing high and swing low (Market Structure's swing rule). If the high came after the low, the move was up and the levels measure a pullback down from the high: level r sits at high - r x (high - low). If the low came last, the move was down and the levels measure a bounce up from the low. 0 is the end of the move, 1 its start. Extensions (1.272, 1.618) are optional and lie beyond the start.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [
    { key: "left", label: "Swing: candles each side", type: "int", default: 10, min: 2, max: 100 },
    { key: "extensions", label: "Show extensions 1.272 and 1.618", type: "bool", default: false },
    { key: "showLeg", label: "Show the swing move", type: "bool", default: true },
  ],
  outputs: [
    { key: "levels", title: "Levels", type: "object", color: P, lineWidth: 1 },
    { key: "key", title: "0.5 and 0.618", type: "object", color: "#5b9cf6", lineWidth: 2 },
    { key: "leg", title: "Swing move", type: "object", color: GREY, lineWidth: 1, lineStyle: 2 },
  ],
  warmup: (p) => 2 * p.left + 1,
  repaint: "redraws",
  repaintNote: "The levels move to the newest swing move each time a new swing is confirmed. Swings are only used after their confirmation candle closed.",
  label: (p) => `Auto Fib ${p.left}`,
  create(p) {
    const pivots = createPivotFinder(p.left, p.left);
    let hi = null, lo = null;
    return {
      push(bar) {
        for (const sw of pivots.push(bar)) { if (sw.kind === "high") hi = sw; else lo = sw; }
        return {};
      },
      peek() { return {}; },
      objects() {
        if (!hi || !lo) return [];
        const up = hi.index > lo.index;
        const [from, to] = up ? [lo, hi] : [hi, lo];
        const ratios = p.extensions ? [...FIB_RATIOS, ...FIB_EXTENSIONS] : FIB_RATIOS;
        const out = fibLevels(from.price, to.price, ratios).map((l) => ({
          type: "hline", t0: from.time, t1: null, price: l.price, style: l.ratio === 0.5 || l.ratio === 0.618 ? "key" : "levels",
          text: String(l.ratio), showPrice: true,
        }));
        if (p.showLeg) out.push({ type: "seg", t0: from.time, p0: from.price, t1: to.time, p1: to.price, style: "leg" });
        return out;
      },
      summary() {
        if (!hi || !lo) return "Waiting for two swings";
        return hi.index > lo.index ? "Retracing an up move" : "Retracing a down move";
      },
    };
  },
});

// ---- Anchored VWAP --------------------------------------------------------------------------------------
const AVWAP_ANCHORS = [
  ["swing_low", "Latest swing low"], ["swing_high", "Latest swing high"],
  ["lowest", "Lowest low of the last N candles"], ["highest", "Highest high of the last N candles"],
  ["bars", "N candles ago"],
];

/** VWAP path from bars[from] to the end: [{ time, vwap, sd }]. */
export function anchoredVwap(bars, from, src) {
  const out = [];
  let pv = 0, v2 = 0, vol = 0;
  for (let i = Math.max(0, from); i < bars.length; i++) {
    const b = bars[i], x = source(b, src);
    pv += x * b.volume; v2 += x * x * b.volume; vol += b.volume;
    const w = ratio(pv, vol);
    out.push({ time: b.time, vwap: w, sd: w === null ? null : Math.sqrt(Math.max(0, v2 / vol - w * w)) });
  }
  return out;
}

defineIndicator({
  id: "anchored_vwap", name: "Anchored VWAP", shortName: "AVWAP", category: "levels",
  keywords: ["anchored vwap", "avwap", "vwap", "anchor", "volume weighted"],
  description: "Volume-weighted average price from a chosen starting candle, such as the latest swing low.",
  doc: "Starting at the anchor candle, the running sum of price x volume divided by the running sum of volume (price = the source you choose, typical price by default). Bands are that many volume-weighted standard deviations away. Anchors: the latest confirmed swing low or high (Market Structure's swing rule with the swing size you choose), the lowest low or highest high of the last N closed candles, or the candle N candles ago. Each point of the line only uses candles up to itself; only the anchor is picked with today's information.",
  plot: "overlay", needs: ["ohlc", "volume"], mtf: false,
  inputs: [
    { key: "anchor", label: "Anchor", type: "select", default: "swing_low", choices: AVWAP_ANCHORS },
    { key: "length", label: "N (candles; for swings the swing size, up to 50)", type: "int", default: 10, min: 1, max: 2000 },
    sourceInput("hlc3"),
    { key: "bands", label: "Band multiplier (0 = none)", type: "float", default: 0, min: 0, max: 5, step: 0.5 },
  ],
  outputs: [
    { key: "vwap", title: "Anchored VWAP", type: "object", color: "#e0b000", lineWidth: 2 },
    { key: "bands", title: "Bands", type: "object", color: "#5b9cf6", lineWidth: 1 },
  ],
  warmup: () => 1,
  repaint: "redraws",
  repaintNote: "When the anchor changes (a new swing is confirmed, or the window of N candles moves) the line is redrawn from the new anchor. Every point still uses only candles up to itself.",
  label: (p) => `AVWAP ${p.anchor} ${p.anchor.startsWith("swing") ? Math.min(p.length, 50) : p.length}`,
  create(p) {
    const swing = Math.min(p.length, 50);
    const pivots = p.anchor.startsWith("swing") ? createPivotFinder(swing, swing) : null;
    const bars = [];
    let anchorTime = null;
    let cache = null;
    return {
      push(bar) {
        bars.push(bar);
        if (bars.length > 3000) bars.splice(0, 1000);
        for (const sw of pivots?.push(bar) ?? []) {
          if ((p.anchor === "swing_low" && sw.kind === "low") || (p.anchor === "swing_high" && sw.kind === "high")) anchorTime = sw.time;
        }
        cache = null;
        return {};
      },
      peek() { return {}; },
      anchorIndex() {
        const n = bars.length;
        if (!n) return -1;
        if (p.anchor === "bars") return Math.max(0, n - 1 - p.length);
        if (p.anchor === "lowest" || p.anchor === "highest") {
          let best = Math.max(0, n - p.length);
          for (let i = best + 1; i < n; i++) {
            if (p.anchor === "lowest" ? bars[i].low <= bars[best].low : bars[i].high >= bars[best].high) best = i;
          }
          return best;
        }
        if (anchorTime === null) return -1;
        return bars.findIndex((b) => b.time === anchorTime);
      },
      objects(forming) {
        if (!cache) {
          const from = this.anchorIndex();
          cache = from < 0 ? [] : anchoredVwap(bars, from, p.source);
        }
        if (!cache.length) return [];
        const pts = cache.map((x) => [x.time, x.vwap]);
        const out = [{ type: "path", points: pts, style: "vwap" }];
        if (p.bands > 0) {
          out.push({ type: "path", points: cache.map((x) => [x.time, x.vwap + p.bands * x.sd]), style: "bands" });
          out.push({ type: "path", points: cache.map((x) => [x.time, x.vwap - p.bands * x.sd]), style: "bands" });
        }
        if (forming) {
          // The forming candle's point: provisional, it moves until the candle closes.
          const from = this.anchorIndex();
          const all = anchoredVwap([...bars, forming], from, p.source);
          const tail = all[all.length - 1], prev = cache[cache.length - 1];
          if (tail?.vwap != null && prev?.vwap != null) out.push({ type: "seg", t0: prev.time, p0: prev.vwap, t1: forming.time, p1: tail.vwap, style: "vwap", provisional: true });
        }
        return out;
      },
      summary() {
        const i = this.anchorIndex();
        return i < 0 ? "Waiting for an anchor" : `Anchored ${bars.length - 1 - i} candles ago`;
      },
    };
  },
});
