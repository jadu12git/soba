// Market structure indicators (Stage 3): swings and BOS/CHoCH, fair value gaps, order blocks,
// supply and demand zones, liquidity (pools, sweeps, equal highs/lows) and premium/discount.
//
// These ideas come from discretionary trading and have no single official definition. Each one
// here follows ONE explicit rule, written in its `doc` and in docs/indicators/STRUCTURE.md, so a
// learner can check every box and label by hand. None of them looks at a candle that hadn't
// closed yet when the shape appears; anything drawn from the forming candle is provisional
// (dashed and faded) until that candle closes.
//
// They draw shapes (boxes, lines, labels) through objects() instead of one value per candle; see
// objects-layer.js for how shapes are described.

import { defineIndicator } from "./registry.js";
import { createStructure, createPivotFinder, createAtr, pushCapped } from "./swings.js";

const BULL = "#22ab94", BEAR = "#f23645", GREY = "#8b93a1";
const swingInputs = (l = 5, r = 5) => [
  { key: "left", label: "Swing: candles to the left", type: "int", default: l, min: 1, max: 50 },
  { key: "right", label: "Swing: candles to the right (confirmation delay)", type: "int", default: r, min: 1, max: 50 },
];
const breakInput = { key: "breakBy", label: "A level breaks on", type: "select", default: "close", choices: [["close", "Candle close beyond it"], ["wick", "Any trade beyond it (wick)"]] };
const maxInput = (d = 20, label = "Show at most") => ({ key: "maxShown", label, type: "int", default: d, min: 1, max: 200 });
const SWING_DELAY = "Swing points are only known after the 'right' candles have closed, so their labels appear that many candles after the candle they mark. Nothing that was drawn is ever changed afterwards.";

// ---- Market structure ----------------------------------------------------------------------------
defineIndicator({
  id: "market_structure", name: "Market Structure (BOS / CHoCH)", shortName: "MS", category: "structure",
  keywords: ["bos", "choch", "mss", "break of structure", "change of character", "swing", "hh", "hl", "lh", "ll", "smc", "pivot"],
  description: "Swing highs and lows labelled HH/HL/LH/LL, with breaks of structure and changes of character.",
  doc: "Swing high: a candle whose high is above the highs of the N candles before it and not below the highs of the M candles after it (swing low: the same with lows). Each new swing is labelled against the previous one of its kind: HH higher high, LH lower high, HL higher low, LL lower low, EQH/EQL equal. A level breaks when a candle closes beyond the latest swing high or low (or trades beyond it, if you choose wicks). The first break sets the trend; a break in the trend's direction is a BOS (break of structure), a break against it is a CHoCH (change of character) and flips the trend. With the MSS setting above 0, a CHoCH made by a candle whose body is at least that many ATRs is labelled MSS (market structure shift, a change of character with displacement). The dashed line runs from the swing to the candle that broke it.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [...swingInputs(), breakInput,
    { key: "mss", label: "MSS: CHoCH body at least x ATR (0 = off)", type: "float", default: 0, min: 0, max: 5, step: 0.25 },
    { key: "zigzag", label: "Join swings with lines", type: "bool", default: false },
    maxInput(30, "Show the latest N swings and breaks")],
  outputs: [
    { key: "bull", title: "Bullish break", type: "object", color: BULL, lineWidth: 1, lineStyle: 2 },
    { key: "bear", title: "Bearish break", type: "object", color: BEAR, lineWidth: 1, lineStyle: 2 },
    { key: "swings", title: "Swing labels", type: "object", color: GREY, lineWidth: 1 },
  ],
  warmup: (p) => p.left + p.right + 1,
  repaint: "delayed", repaintNote: SWING_DELAY,
  label: (p) => `MS ${p.left}/${p.right} ${p.breakBy}`,
  create(p) {
    const s = createStructure(p);
    const swings = [], breaks = [];
    return {
      push(bar) {
        for (const e of s.push(bar)) {
          if (e.type === "swing") pushCapped(swings, e, p.maxShown);
          else pushCapped(breaks, e, p.maxShown);
        }
        return {};
      },
      peek() { return {}; },
      objects(forming) {
        const out = [];
        if (p.zigzag) {
          for (let i = 1; i < swings.length; i++) {
            const a = swings[i - 1].swing, b = swings[i].swing;
            out.push({ type: "seg", t0: a.time, p0: a.price, t1: b.time, p1: b.price, style: "swings" });
          }
        }
        for (const e of swings) {
          out.push({ type: "label", t: e.swing.time, price: e.swing.price, text: e.label, at: e.swing.kind === "high" ? "above" : "below", style: "swings" });
        }
        const brk = (e, provisional) => ({
          type: "seg", t0: e.level.time, p0: e.level.price, t1: e.time, p1: e.level.price, text: e.kind,
          style: e.dir > 0 ? "bull" : "bear", provisional,
        });
        for (const e of breaks) out.push(brk(e, false));
        if (forming) for (const e of s.peekBreaks(forming)) out.push(brk(e, true));
        return out;
      },
      summary(forming) {
        const f = forming ? s.peekBreaks(forming) : [];
        const t = f.length ? f[f.length - 1].dir : s.trend;
        const last = f.length ? f[f.length - 1] : breaks[breaks.length - 1];
        return `${t > 0 ? "Trend up" : t < 0 ? "Trend down" : "No trend yet"}${last ? ` · last ${last.kind} ${last.dir > 0 ? "up" : "down"}${f.length ? " (forming)" : ""}` : ""}`;
      },
    };
  },
});

// ---- Fair value gaps -------------------------------------------------------------------------------
const MITIGATION = [["touch", "Price touches the gap"], ["half", "Price fills half of it"], ["full", "Price fills all of it"]];

/** Is this candle the one that mitigates the gap (bullish gaps sit below price, bearish above)? */
export function mitigates(gap, bar, mode) {
  const level = mode === "touch" ? (gap.dir > 0 ? gap.top : gap.bottom)
    : mode === "half" ? (gap.top + gap.bottom) / 2 : (gap.dir > 0 ? gap.bottom : gap.top);
  return gap.dir > 0 ? bar.low <= level : bar.high >= level;
}

/** A fair value gap made by three candles a, b, c (c the newest), or null. */
export function findGap(a, b, c, minSize = 0) {
  if (!a || !b || !c) return null;
  if (c.low > a.high && c.low - a.high >= minSize) return { dir: 1, top: c.low, bottom: a.high, t0: a.time, time: c.time };
  if (c.high < a.low && a.low - c.high >= minSize) return { dir: -1, top: a.low, bottom: c.high, t0: a.time, time: c.time };
  return null;
}

defineIndicator({
  id: "fvg", name: "Fair Value Gaps", shortName: "FVG", category: "structure",
  keywords: ["fvg", "fair value gap", "imbalance", "gap", "smc", "ict"],
  description: "Three-candle price gaps, drawn as boxes until price comes back to fill them.",
  doc: "A bullish fair value gap is left when a candle's low is above the high of the candle two before it: the middle candle moved so fast that no trading happened in between. A bearish gap is the same downwards (a candle's high below the low two candles before). The box spans the gap and starts at the first of the three candles. It is only known when the third candle closes. Optionally, gaps smaller than a fraction of ATR(14) are ignored. A gap is mitigated when a later candle trades into it (touch), through its middle (half) or all the way through it (full), as you choose; the box then stops at that candle and is faded, or hidden.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [
    { key: "minAtr", label: "Minimum size, x ATR(14) (0 = any)", type: "float", default: 0, min: 0, max: 5, step: 0.05 },
    { key: "mitigation", label: "Mitigated when", type: "select", default: "touch", choices: MITIGATION },
    { key: "showMitigated", label: "Keep mitigated gaps (faded)", type: "bool", default: false },
    maxInput(20, "Show the latest N gaps"),
  ],
  outputs: [
    { key: "bull", title: "Bullish gap", type: "object", color: BULL, lineWidth: 1, opacity: 18 },
    { key: "bear", title: "Bearish gap", type: "object", color: BEAR, lineWidth: 1, opacity: 18 },
  ],
  warmup: () => 3,
  repaint: "none",
  label: (p) => `FVG ${p.mitigation}${p.minAtr ? ` ${p.minAtr}ATR` : ""}`,
  create(p) {
    const atr = createAtr(14);
    let a = null, b = null;
    const gaps = [];
    const minFor = (atrValue) => (p.minAtr > 0 ? (atrValue === null ? Infinity : p.minAtr * atrValue) : 0);
    return {
      push(bar) {
        for (const g of gaps) if (g.end === null && mitigates(g, bar, p.mitigation)) g.end = bar.time;
        const atrNow = atr.push(bar);
        const g = findGap(a, b, bar, minFor(atrNow));
        if (g) { g.end = null; gaps.push(g); }
        // Forget what can't be shown any more.
        const keep = gaps.filter((x) => x.end === null || p.showMitigated);
        if (keep.length > p.maxShown) gaps.splice(0, gaps.length, ...keep.slice(-p.maxShown));
        else if (keep.length !== gaps.length && gaps.length > 4 * p.maxShown) gaps.splice(0, gaps.length, ...keep);
        a = b; b = bar;
        return {};
      },
      peek() { return {}; },
      objects(forming) {
        const shown = gaps.filter((g) => g.end === null || p.showMitigated).slice(-p.maxShown);
        const out = shown.map((g) => ({ type: "box", t0: g.t0, t1: g.end, top: g.top, bottom: g.bottom, style: g.dir > 0 ? "bull" : "bear", ended: g.end !== null }));
        if (forming) {
          const g = findGap(a, b, forming, minFor(atr.peek(forming)));
          if (g) out.push({ type: "box", t0: g.t0, t1: null, top: g.top, bottom: g.bottom, style: g.dir > 0 ? "bull" : "bear", provisional: true });
        }
        return out;
      },
      summary() {
        const open = gaps.filter((g) => g.end === null);
        return `${open.filter((g) => g.dir > 0).length} bullish, ${open.filter((g) => g.dir < 0).length} bearish open`;
      },
    };
  },
});

// ---- Order blocks ------------------------------------------------------------------------------------
/**
 * The order block for a break, from the candles since the broken swing (oldest first, the break
 * candle last). Bullish: find the lowest candle of the move, then the last down-close candle at
 * or before it. Returns that candle or null.
 */
export function orderBlockCandle(bars, dir) {
  if (!bars.length) return null;
  let ext = 0;
  for (let i = 1; i < bars.length; i++) {
    if (dir > 0 ? bars[i].low < bars[ext].low : bars[i].high > bars[ext].high) ext = i;
  }
  for (let i = ext; i >= 0; i--) {
    const c = bars[i];
    if (dir > 0 ? c.close < c.open : c.close > c.open) return c;
  }
  return null;
}

defineIndicator({
  id: "order_blocks", name: "Order Blocks", shortName: "OB", category: "structure",
  keywords: ["order block", "ob", "smc", "ict", "breaker", "institutional"],
  description: "The last opposite candle before a move that broke structure, drawn as a zone.",
  doc: "Uses the same swings and break rule as Market Structure. When a candle closes above the latest swing high (a bullish break), Soba looks at the candles from that swing high to the break, finds the lowest one, and takes the last down-close candle at or before it: that candle's range (or body, if you choose) is the bullish order block. A bearish order block is the mirror image after a bearish break. It is known when the breaking candle closes. A zone is 'tested' (faded border) once price trades back into it, and it ends when a candle closes beyond its far side (below a bullish block, above a bearish one).",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [...swingInputs(), { key: "zone", label: "Zone", type: "select", default: "range", choices: [["range", "Whole candle (high to low)"], ["body", "Candle body (open to close)"]] },
    { key: "showBroken", label: "Keep broken blocks (faded)", type: "bool", default: false }, maxInput(10, "Show the latest N blocks")],
  outputs: [
    { key: "bull", title: "Bullish order block", type: "object", color: BULL, lineWidth: 1, opacity: 16 },
    { key: "bear", title: "Bearish order block", type: "object", color: BEAR, lineWidth: 1, opacity: 16 },
  ],
  warmup: (p) => p.left + p.right + 2,
  repaint: "none",
  label: (p) => `OB ${p.left}/${p.right} ${p.zone}`,
  create(p) {
    const s = createStructure({ left: p.left, right: p.right, breakBy: "close" });
    const recent = [];             // closed candles since the oldest swing we may need
    const blocks = [];
    let index = -1;
    return {
      push(bar) {
        index++;
        for (const b of blocks) {
          if (b.end !== null) continue;
          if (b.dir > 0 ? bar.close < b.bottom : bar.close > b.top) b.end = bar.time;
          else if (b.dir > 0 ? bar.low <= b.top : bar.high >= b.bottom) b.tested = true;
        }
        recent.push({ ...bar, index });
        for (const e of s.push(bar)) {
          if (e.type !== "break") continue;
          const since = recent.filter((c) => c.index >= e.level.index);
          const c = orderBlockCandle(since, e.dir);
          if (!c) continue;
          const top = p.zone === "body" ? Math.max(c.open, c.close) : c.high;
          const bottom = p.zone === "body" ? Math.min(c.open, c.close) : c.low;
          blocks.push({ dir: e.dir, top, bottom, t0: c.time, end: null, tested: false });
        }
        if (recent.length > 2000) recent.splice(0, recent.length - 1000);
        const alive = blocks.filter((b) => b.end === null || p.showBroken);
        if (blocks.length > 4 * p.maxShown) blocks.splice(0, blocks.length, ...alive.slice(-p.maxShown));
        return {};
      },
      peek() { return {}; },
      objects() {
        return blocks.filter((b) => b.end === null || p.showBroken).slice(-p.maxShown).map((b) => ({
          type: "box", t0: b.t0, t1: b.end, top: b.top, bottom: b.bottom, style: b.dir > 0 ? "bull" : "bear",
          ended: b.end !== null, text: b.end !== null ? "broken" : b.tested ? "tested" : "",
        }));
      },
      summary() {
        const open = blocks.filter((b) => b.end === null);
        return `${open.filter((b) => b.dir > 0).length} bullish, ${open.filter((b) => b.dir < 0).length} bearish active`;
      },
    };
  },
});

// ---- Supply and demand zones -----------------------------------------------------------------------
/**
 * Base-and-departure rule. `bars` are the latest closed candles (newest last = the departure
 * candidate), atr the ATR before it. Returns { dir, top, bottom, t0 } or null.
 */
export function findBaseDeparture(bars, atr, { baseMax, departMin, maxBase }) {
  const d = bars[bars.length - 1];
  if (!d || atr === null || atr <= 0) return null;
  const range = d.high - d.low, body = Math.abs(d.close - d.open);
  if (range < departMin * atr || body < 0.5 * range) return null;
  const base = [];
  for (let i = bars.length - 2; i >= 0 && base.length < maxBase; i--) {
    if (bars[i].high - bars[i].low > baseMax * atr) break;
    base.unshift(bars[i]);
  }
  if (!base.length) return null;
  const dir = d.close > d.open ? 1 : -1;
  const bodyTop = Math.max(...base.map((c) => Math.max(c.open, c.close)));
  const bodyBottom = Math.min(...base.map((c) => Math.min(c.open, c.close)));
  // Demand: from the base's lowest low up to its highest body. Supply: from its highest high down to its lowest body.
  if (dir > 0) return { dir, top: bodyTop, bottom: Math.min(...base.map((c) => c.low)), t0: base[0].time };
  return { dir, top: Math.max(...base.map((c) => c.high)), bottom: bodyBottom, t0: base[0].time };
}

defineIndicator({
  id: "supply_demand", name: "Supply & Demand Zones", shortName: "S&D", category: "structure",
  keywords: ["supply", "demand", "zone", "base", "rally", "drop", "rbr", "dbd"],
  description: "Zones where price paused in a tight base and then left with a strong candle.",
  doc: "A departure candle has a range of at least the departure size x ATR(14) and a body that is at least half its range. The base is the run of up to N candles right before it whose ranges are each at most the base size x ATR. A departure up makes a DEMAND zone, from the base's lowest low to the top of its highest body; a departure down makes a SUPPLY zone, from the base's highest high to the bottom of its lowest body. The zone is known when the departure candle closes. Price coming back into it counts a test (the label shows how many). The zone ends when a candle closes beyond its far edge.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [
    { key: "baseMax", label: "Base candle at most x ATR", type: "float", default: 0.6, min: 0.1, max: 3, step: 0.1 },
    { key: "departMin", label: "Departure candle at least x ATR", type: "float", default: 1.5, min: 0.5, max: 6, step: 0.1 },
    { key: "maxBase", label: "Base: at most N candles", type: "int", default: 3, min: 1, max: 10 },
    { key: "showBroken", label: "Keep broken zones (faded)", type: "bool", default: false },
    maxInput(10, "Show the latest N zones"),
  ],
  outputs: [
    { key: "demand", title: "Demand zone", type: "object", color: BULL, lineWidth: 1, opacity: 14 },
    { key: "supply", title: "Supply zone", type: "object", color: BEAR, lineWidth: 1, opacity: 14 },
  ],
  warmup: () => 16,
  repaint: "none",
  label: (p) => `S&D ${p.baseMax}/${p.departMin}`,
  check: (p) => (p.departMin <= p.baseMax ? "The departure size must be bigger than the base size" : null),
  create(p) {
    const atr = createAtr(14);
    const last = [], zones = [];
    return {
      push(bar) {
        for (const z of zones) {
          if (z.end !== null) continue;
          if (z.dir > 0 ? bar.close < z.bottom : bar.close > z.top) { z.end = bar.time; continue; }
          const inside = z.dir > 0 ? bar.low <= z.top : bar.high >= z.bottom;
          if (inside && !z.inside) z.tests++;
          z.inside = inside;
        }
        last.push(bar);
        if (last.length > p.maxBase + 1) last.shift();
        const z = findBaseDeparture(last, atr.value, p);
        if (z) zones.push({ ...z, end: null, tests: 0, inside: true });
        atr.push(bar);
        if (zones.length > 4 * p.maxShown) zones.splice(0, zones.length, ...zones.filter((x) => x.end === null || p.showBroken).slice(-p.maxShown));
        return {};
      },
      peek() { return {}; },
      objects(forming) {
        const out = zones.filter((z) => z.end === null || p.showBroken).slice(-p.maxShown).map((z) => ({
          type: "box", t0: z.t0, t1: z.end, top: z.top, bottom: z.bottom, style: z.dir > 0 ? "demand" : "supply",
          ended: z.end !== null, text: `${z.dir > 0 ? "Demand" : "Supply"}${z.tests ? ` · ${z.tests} test${z.tests > 1 ? "s" : ""}` : ""}`,
        }));
        if (forming) {
          const z = findBaseDeparture([...last.slice(-p.maxBase), forming], atr.value, p);
          if (z) out.push({ type: "box", t0: z.t0, t1: null, top: z.top, bottom: z.bottom, style: z.dir > 0 ? "demand" : "supply", provisional: true, text: z.dir > 0 ? "Demand?" : "Supply?" });
        }
        return out;
      },
      summary() {
        const open = zones.filter((z) => z.end === null);
        return `${open.filter((z) => z.dir > 0).length} demand, ${open.filter((z) => z.dir < 0).length} supply`;
      },
    };
  },
});

// ---- Liquidity -------------------------------------------------------------------------------------
defineIndicator({
  id: "liquidity", name: "Liquidity: Pools, Sweeps & Equal Highs/Lows", shortName: "LIQ", category: "structure",
  keywords: ["liquidity", "sweep", "stop hunt", "equal highs", "equal lows", "eqh", "eql", "bsl", "ssl", "buy side", "sell side", "pool", "smc"],
  description: "Untaken swing highs (buy-side) and lows (sell-side), sweeps of them, and equal highs/lows.",
  doc: "Every confirmed swing high is a buy-side liquidity level (BSL: resting buy stops of people short above it), every swing low a sell-side level (SSL). A level is drawn until price trades through it. If the candle that trades through it CLOSES back on the other side, it is a sweep (a stop run), marked with a label; if it closes beyond, the level was simply taken. When a new swing high is within the tolerance (x ATR(14)) of an earlier untaken swing high, the two are joined as equal highs (EQH): a place where many stops tend to sit. Equal lows (EQL) are the same below.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [...swingInputs(3, 3),
    { key: "tolerance", label: "Equal if within x ATR", type: "float", default: 0.1, min: 0, max: 2, step: 0.05 },
    { key: "maxShown", label: "Untaken levels shown per side", type: "int", default: 6, min: 1, max: 50 },
    { key: "showSweeps", label: "Show sweep labels", type: "bool", default: true }],
  outputs: [
    { key: "bsl", title: "Buy-side liquidity", type: "object", color: "#5b9cf6", lineWidth: 1, lineStyle: 1 },
    { key: "ssl", title: "Sell-side liquidity", type: "object", color: "#ff7a1a", lineWidth: 1, lineStyle: 1 },
    { key: "sweep", title: "Sweeps", type: "object", color: "#c06cf0", lineWidth: 1 },
    { key: "equal", title: "Equal highs/lows", type: "object", color: "#e0b000", lineWidth: 1 },
  ],
  warmup: (p) => p.left + p.right + 1,
  repaint: "delayed", repaintNote: SWING_DELAY,
  label: (p) => `LIQ ${p.left}/${p.right}`,
  create(p) {
    const pivots = createPivotFinder(p.left, p.right);
    const atr = createAtr(14);
    const levels = [], sweeps = [], equals = [];
    const run = (bar, list) => {
      const events = [];
      for (const lv of list) {
        if (lv.end !== null) continue;
        const through = lv.side > 0 ? bar.high > lv.price : bar.low < lv.price;
        if (!through) continue;
        const back = lv.side > 0 ? bar.close <= lv.price : bar.close >= lv.price;
        events.push({ lv, time: bar.time, swept: back, price: lv.side > 0 ? bar.high : bar.low });
      }
      return events;
    };
    return {
      push(bar) {
        for (const e of run(bar, levels)) {
          e.lv.end = e.time;
          // One label per candle and side, even when it swept several levels at once.
          const last = sweeps[sweeps.length - 1];
          if (e.swept && !(last && last.time === e.time && last.lv.side === e.lv.side)) pushCapped(sweeps, e, 50);
        }
        const a = atr.push(bar);
        for (const sw of pivots.push(bar)) {
          const side = sw.kind === "high" ? 1 : -1;
          const tol = (a ?? 0) * p.tolerance;
          const eq = [...levels].reverse().find((l) => l.side === side && l.end === null && Math.abs(l.price - sw.price) <= tol);
          if (eq) pushCapped(equals, { side, t0: eq.time, p0: eq.price, t1: sw.time, p1: sw.price }, 30);
          levels.push({ side, price: sw.price, time: sw.time, end: null });
        }
        // Keep the untaken ones that can still be shown, and a few taken ones.
        const open = (s) => levels.filter((l) => l.side === s && l.end === null);
        if (levels.length > 8 * p.maxShown + 50) {
          const keep = new Set([...open(1).slice(-p.maxShown), ...open(-1).slice(-p.maxShown)]);
          levels.splice(0, levels.length, ...levels.filter((l) => keep.has(l)));
        }
        return {};
      },
      peek() { return {}; },
      objects(forming) {
        const out = [];
        for (const side of [1, -1]) {
          for (const l of levels.filter((x) => x.side === side && x.end === null).slice(-p.maxShown)) {
            out.push({ type: "hline", t0: l.time, t1: null, price: l.price, style: side > 0 ? "bsl" : "ssl", text: side > 0 ? "BSL" : "SSL" });
          }
        }
        for (const e of equals) out.push({ type: "seg", t0: e.t0, p0: e.p0, t1: e.t1, p1: e.p1, style: "equal", text: e.side > 0 ? "EQH" : "EQL" });
        if (p.showSweeps) {
          for (const s of sweeps) out.push({ type: "label", t: s.time, price: s.price, text: "Sweep", at: s.lv.side > 0 ? "above" : "below", style: "sweep" });
          if (forming) {
            const sides = new Set();
            for (const e of run(forming, levels)) {
              if (e.swept && !sides.has(e.lv.side) && sides.add(e.lv.side)) out.push({ type: "label", t: e.time, price: e.price, text: "Sweep?", at: e.lv.side > 0 ? "above" : "below", style: "sweep", provisional: true });
            }
          }
        }
        return out;
      },
      summary() {
        const n = (s) => levels.filter((l) => l.side === s && l.end === null).length;
        return `${n(1)} buy-side, ${n(-1)} sell-side untaken`;
      },
    };
  },
});

// ---- Premium / discount ------------------------------------------------------------------------------
defineIndicator({
  id: "premium_discount", name: "Premium & Discount Zones", shortName: "P/D", category: "structure",
  keywords: ["premium", "discount", "equilibrium", "dealing range", "smc", "ict", "50%"],
  description: "The current swing range split at its middle: premium above, discount below.",
  doc: "The dealing range runs from the latest confirmed swing low to the latest confirmed swing high (same swing rule as Market Structure). If price has since gone beyond either end, that end follows the new extreme. Equilibrium is the middle. Above it is the premium half (relatively expensive), below it the discount half (relatively cheap). Every candle uses only swings confirmed by its own close, so the zones step to new values as new swings are confirmed.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: swingInputs(),
  outputs: [
    { key: "top", title: "Range high", type: "line", color: BEAR, lineWidth: 1, step: true },
    { key: "eq", title: "Equilibrium", type: "line", color: GREY, lineWidth: 1, lineStyle: 2, step: true },
    { key: "bottom", title: "Range low", type: "line", color: BULL, lineWidth: 1, step: true },
  ],
  fills: [
    { between: ["top", "eq"], color: BEAR, opacity: 7, title: "Premium" },
    { between: ["eq", "bottom"], color: BULL, opacity: 7, title: "Discount" },
  ],
  warmup: (p) => p.left + p.right + 1,
  repaint: "none",
  label: (p) => `P/D ${p.left}/${p.right}`,
  create(p) {
    const pivots = createPivotFinder(p.left, p.right);
    let hi = null, lo = null;      // latest swing high / low, widened by any later extreme
    const step = (bar, swings) => {
      let h = hi === null ? null : Math.max(hi, bar.high), l = lo === null ? null : Math.min(lo, bar.low);
      // A new swing can sit inside the old extremes: the range restarts from the latest swings.
      for (const sw of swings) { if (sw.kind === "high") h = sw.price; else l = sw.price; }
      return [h, l];
    };
    const values = ([h, l]) => (h === null || l === null ? { top: null, eq: null, bottom: null } : { top: h, eq: (h + l) / 2, bottom: l });
    return {
      push(bar) { [hi, lo] = step(bar, pivots.push(bar)); return values([hi, lo]); },
      peek(bar) { return values(step(bar, pivots.peek(bar))); },
    };
  },
});
