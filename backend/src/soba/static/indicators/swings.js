// Swing points and market structure: the building blocks of the Stage 3 "market structure",
// "liquidity", "order block", "auto Fibonacci" and "auto support/resistance" indicators.
// No page or chart code (the Node tests run it).
//
// SWING (pivot) RULE, used everywhere in Soba:
//   A candle is a swing HIGH when its high is strictly above the highs of the `left` candles
//   before it and at least as high as the highs of the `right` candles after it. A swing LOW is
//   the same with lows. (Equal highs are common with whole-tick prices; this way only the FIRST
//   of two equal highs counts, never both.)
//
//   A swing is only KNOWN once the `right` candles after it have closed. So every swing carries
//   two times: `time` (the candle it is drawn on) and `confirmTime` (the candle whose close
//   confirmed it). Nothing in Soba acts on a swing before its confirmTime, so there is no
//   look-ahead: the label simply appears `right` candles after the candle it points at.

import { Rma, trueRange } from "./math.js";

/** Finds swing highs and lows as closed candles arrive. */
export function createPivotFinder(left, right) {
  const span = left + right + 1;
  const buf = [];
  let index = -1;
  // The swings confirmed when `bar` closes, given the candles before it in `buf`.
  function check(win, bar, idx) {
    if (win.length < span) return [];
    const c = win[left];
    let isHigh = true, isLow = true;
    for (let j = 0; j < span; j++) {
      if (j === left) continue;
      const b = win[j];
      if (j < left ? b.high >= c.high : b.high > c.high) isHigh = false;
      if (j < left ? b.low <= c.low : b.low < c.low) isLow = false;
    }
    const base = { index: idx - right, time: c.time, confirmIndex: idx, confirmTime: bar.time };
    const out = [];
    if (isHigh) out.push({ kind: "high", price: c.high, ...base });
    if (isLow) out.push({ kind: "low", price: c.low, ...base });
    return out;
  }
  return {
    /** Add a closed candle. Returns the swings it confirms (0, 1 or 2 of them). */
    push(bar) {
      index++;
      buf.push(bar);
      if (buf.length > span) buf.shift();
      return check(buf, bar, index);
    },
    /** The swings `bar` would confirm if it closed now (nothing changes). */
    peek(bar) {
      const win = [...buf, bar];
      if (win.length > span) win.shift();
      return check(win, bar, index + 1);
    },
  };
}

/** Wilder ATR as candles close; peek() is the value if the forming candle closed now. */
export function createAtr(n = 14) {
  const rma = new Rma(n);
  let prev = null, value = null;
  return {
    push(bar) { value = rma.push(trueRange(bar, prev)); prev = bar.close; return value; },
    peek(bar) { return rma.peek(trueRange(bar, prev)); },
    get value() { return value; },
  };
}

/** Label for a new swing against the previous swing of the same kind. */
export function swingLabel(kind, price, prevPrice) {
  if (prevPrice === null || prevPrice === undefined) return kind === "high" ? "H" : "L";
  if (price === prevPrice) return kind === "high" ? "EQH" : "EQL";
  if (kind === "high") return price > prevPrice ? "HH" : "LH";
  return price > prevPrice ? "HL" : "LL";
}

/**
 * Market structure tracker.
 *
 * BREAK RULE: price breaks a confirmed swing high when the candle's CLOSE (or its HIGH, if
 * breakBy is "wick") goes above it; a swing can only be broken once. The first break sets the
 * trend. A break in the trend's direction is a BOS (break of structure, the trend continues);
 * a break against it is a CHoCH (change of character, the trend flips). If `mss` > 0, a CHoCH
 * made by a candle whose body is at least `mss` x ATR(14) is labelled MSS (market structure
 * shift: a change of character with displacement).
 *
 *   const s = createStructure({ left: 5, right: 5, breakBy: "close", mss: 0 });
 *   const events = s.push(closedBar);   // [{ type: "swing", swing, label } | { type: "break", ... }]
 *   s.peekBreaks(formingBar)            // breaks the forming candle would make (nothing changes)
 */
export function createStructure({ left = 5, right = 5, breakBy = "close", mss = 0 } = {}) {
  const pivots = createPivotFinder(left, right);
  const atr = createAtr(14);
  let index = -1;
  let trend = 0;                       // 1 up, -1 down, 0 not known yet
  let high = null, low = null;         // latest confirmed swings (with .broken)
  let prevHigh = null, prevLow = null; // the ones before them (for HH/LH/HL/LL)

  function breaks(bar, atrNow, idx) {
    const out = [];
    const up = breakBy === "wick" ? bar.high : bar.close;
    const down = breakBy === "wick" ? bar.low : bar.close;
    const checks = [];
    if (high && !high.broken && up > high.price) checks.push([1, high]);
    if (low && !low.broken && down < low.price) checks.push([-1, low]);
    // An outside candle can break both with wicks: take the side it closed away from last.
    if (checks.length === 2 && bar.close >= bar.open) checks.reverse();
    let t = trend;
    for (const [dir, level] of checks) {
      let kind = t === -dir ? "CHoCH" : "BOS";
      if (kind === "CHoCH" && mss > 0 && atrNow !== null && Math.abs(bar.close - bar.open) >= mss * atrNow) kind = "MSS";
      out.push({ type: "break", dir, kind, level, time: bar.time, index: idx });
      t = dir;
    }
    return out;
  }

  return {
    get trend() { return trend; },
    get lastHigh() { return high; },
    get lastLow() { return low; },
    get atr() { return atr.value; },
    push(bar) {
      index++;
      const atrNow = atr.push(bar);
      const events = breaks(bar, atrNow, index);
      for (const e of events) { e.level.broken = true; trend = e.dir; }
      for (const sw of pivots.push(bar)) {
        if (sw.kind === "high") {
          const label = swingLabel("high", sw.price, high?.price);
          prevHigh = high; high = { ...sw, broken: false, label };
          events.push({ type: "swing", swing: high, label });
        } else {
          const label = swingLabel("low", sw.price, low?.price);
          prevLow = low; low = { ...sw, broken: false, label };
          events.push({ type: "swing", swing: low, label });
        }
      }
      return events;
    },
    peekBreaks(bar) { return breaks(bar, atr.peek(bar), index + 1); },
    get previousHigh() { return prevHigh; },
    get previousLow() { return prevLow; },
  };
}

/** Add an item, keeping at most n (drops the oldest). */
export function pushCapped(list, item, n) {
  list.push(item);
  if (list.length > n) list.splice(0, list.length - n);
}
