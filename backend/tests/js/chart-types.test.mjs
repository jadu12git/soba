// Tests for the chart type math in static/chart-types.js.
// Run from the repo root with:  node --test backend/tests/js/
// They use small hand-made candles so every expected number can be checked on paper.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHART_TYPES, DEFAULT_TYPE, getChartType, isAvailable, sanitizeOptions, loadPreference, normalizeCandle,
  hollowPoint, heikinAshi, heikinAshiPoint, averageTrueRange, renkoBrickSize, createRenko, createLineBreak,
  bricksToPoints, decimalsOf, customPoint, UP, DOWN,
} from "../../src/soba/static/chart-types.js";

const C = (time, open, high, low, close, volume = 10) => ({ time, open, high, low, close, volume });
const feedAll = (builder, closes) => closes.forEach((p, i) => builder.feed(i + 1, p));
const bodies = (b) => b.bricks.map((x) => [x.o, x.c]);

// ---- registry ----------------------------------------------------------------------------------
test("every chart type has a unique id, a name, a group, an icon and a kind", () => {
  const ids = new Set();
  for (const t of CHART_TYPES) {
    assert.ok(!ids.has(t.id), `duplicate id ${t.id}`);
    ids.add(t.id);
    assert.ok(t.name && t.group && t.icon && ["time", "price"].includes(t.kind), t.id);
  }
  assert.equal(getChartType(DEFAULT_TYPE).id, "candles");
});

test("every chart type now has the data it needs; a type needing unknown data would be unavailable", () => {
  for (const t of CHART_TYPES) assert.ok(isAvailable(t), t.id);
  // The order-flow types read the simulated buy/sell volume per price from the server.
  for (const id of ["footprint", "tpo", "sessionVolumeProfile"]) assert.ok(getChartType(id).needs.includes("volumeAtPrice"), id);
  assert.equal(isAvailable({ id: "x", needs: ["ohlc", "level2OrderBook"] }), false);
  assert.equal(isAvailable(null), false);
});

test("saved preferences: unknown or unavailable types fall back to candles, bad options to defaults", () => {
  assert.equal(loadPreference(null).type, "candles");
  assert.equal(loadPreference("{not json").type, "candles");
  assert.equal(loadPreference({ type: "nope" }).type, "candles");
  assert.equal(loadPreference({ type: "footprint" }).type, "footprint");
  const tpo = loadPreference({ type: "tpo", options: { tpo: { sessionLength: "2d", letterPeriod: "15m", valueArea: 40 } } });
  assert.deepEqual(tpo.options.tpo, { sessionLength: "auto", letterPeriod: "15m", rowTicks: 0, valueArea: 70 });
  // Settings saved before "auto" existed (old key names) are dropped, so TPO starts on auto.
  const old = loadPreference({ type: "tpo", options: { tpo: { session: "1d", period: "30m" } } });
  assert.deepEqual([old.options.tpo.sessionLength, old.options.tpo.letterPeriod], ["auto", "auto"]);
  const p = loadPreference(JSON.stringify({ type: "renko", options: { renko: { brickMethod: "weird", atrLength: 9999, brickSize: -1, extra: 1 } } }));
  assert.equal(p.type, "renko");
  assert.deepEqual(p.options.renko, { brickMethod: "atr", atrLength: 14, brickSize: null });
  assert.deepEqual(sanitizeOptions(getChartType("lineBreak"), { lineCount: 4 }), { lineCount: 4 });
});

test("normalizeCandle turns the server's strings into numbers and ms into seconds", () => {
  assert.deepEqual(normalizeCandle({ t: 60000, o: "1.5", h: "2", l: "1", c: "1.75", v: 7, n: 3, bv: 4 }),
    { time: 60, open: 1.5, high: 2, low: 1, close: 1.75, volume: 7, buyVolume: 4 });
  assert.equal(normalizeCandle({ t: 0, o: "1", h: "1", l: "1", c: "1" }).volume, 0); // missing volume
  assert.equal(normalizeCandle({ t: 0, o: "1", h: "1", l: "1", c: "1", v: 3 }).buyVolume, null); // older server: unknown, not 0
});

// ---- hollow candles ------------------------------------------------------------------------------
test("hollow candles: hollow body when close > open, color from the previous close", () => {
  const prev = C(1, 10, 12, 9, 11);
  const upHollow = hollowPoint(C(2, 11, 13, 10, 12), prev);         // rose in-candle, above prev close
  assert.equal(upHollow.color, "rgba(0,0,0,0)"); assert.equal(upHollow.borderColor, UP);
  const downFilled = hollowPoint(C(2, 12, 12, 9, 10), prev);        // fell in-candle, below prev close
  assert.equal(downFilled.color, DOWN); assert.equal(downFilled.borderColor, DOWN);
  const gapUpRedBody = hollowPoint(C(2, 14, 14, 12, 13), prev);    // fell in-candle but still above prev close
  assert.equal(gapUpRedBody.color, UP);                             // filled, green
  const gapDownHollow = hollowPoint(C(2, 8, 10, 8, 9), prev);       // rose in-candle but below prev close
  assert.equal(gapDownHollow.color, "rgba(0,0,0,0)"); assert.equal(gapDownHollow.borderColor, DOWN);
  assert.equal(hollowPoint(C(1, 10, 10, 10, 10), null).borderColor, UP); // flat first candle
});

test("columns / high-low points are colored by close versus the previous close", () => {
  assert.equal(customPoint(C(2, 0, 0, 0, 5), C(1, 0, 0, 0, 4)).up, true);
  assert.equal(customPoint(C(2, 0, 0, 0, 3), C(1, 0, 0, 0, 4)).up, false);
});

// ---- Heikin Ashi -----------------------------------------------------------------------------------
test("Heikin Ashi follows the standard formulas, including the first candle", () => {
  const candles = [C(1, 10, 14, 8, 12), C(2, 12, 15, 11, 14)];
  const [a, b] = heikinAshi(candles);
  assert.deepEqual(a, { time: 1, open: 11, high: 14, low: 8, close: 11 });       // open = (10+12)/2, close = 44/4
  assert.deepEqual(b, { time: 2, open: 11, high: 15, low: 11, close: 13 });      // open = (11+11)/2, close = 52/4
  // Live updates use the same function, so a candle computed alone matches the batch result.
  assert.deepEqual(heikinAshiPoint(candles[1], a), b);
  assert.deepEqual(heikinAshi([]), []);
});

// ---- ATR and brick size ----------------------------------------------------------------------------
test("average true range and brick size", () => {
  const candles = [C(1, 10, 11, 9, 10), C(2, 10, 14, 10, 13), C(3, 13, 13, 12, 12)];
  // TRs: 2, max(4, |14-10|, |10-10|)=4, max(1, 0, 1)=1
  assert.equal(averageTrueRange(candles, 3), 7 / 3);
  assert.equal(averageTrueRange(candles, 2), 2.5);
  assert.equal(averageTrueRange([], 14), 0);
  assert.equal(renkoBrickSize(candles, { brickMethod: "atr", atrLength: 2 }, 0.5), 2.5);
  assert.equal(renkoBrickSize(candles, { brickMethod: "fixed", brickSize: 1.26, atrLength: 14 }, 0.25), 1.25);
  assert.equal(renkoBrickSize([], { brickMethod: "atr", atrLength: 14 }, 0.1), 0.1); // never 0
});

// ---- Renko ----------------------------------------------------------------------------------------
test("Renko: no bricks until price moves a full brick", () => {
  const r = createRenko(1, 1);
  feedAll(r, [100, 100.4, 99.6, 100]);
  assert.equal(r.bricks.length, 0);
});

test("Renko: a big move adds several bricks at once", () => {
  const r = createRenko(1, 1);
  feedAll(r, [100, 103.2]);
  assert.deepEqual(bodies(r), [[100, 101], [101, 102], [102, 103]]);
  assert.ok(r.bricks.every((b) => b.time === 2), "all formed in the same candle");
});

test("Renko: reversal needs two bricks of movement and starts at the last brick's open", () => {
  const r = createRenko(1, 1);
  feedAll(r, [100, 102]);                 // up bricks 100-101, 101-102
  r.feed(3, 101);                         // only one brick back: nothing
  assert.equal(r.bricks.length, 2);
  r.feed(4, 100);                         // two back from 102 = one below the last open (101)
  assert.deepEqual(bodies(r).slice(2), [[101, 100]]);
  r.feed(5, 98);                          // continues down
  assert.deepEqual(bodies(r).slice(3), [[100, 99], [99, 98]]);
});

test("Renko: down start, flat market, and tick-size rounding", () => {
  const r = createRenko(0.5, 0.25);
  feedAll(r, [10, 10, 10, 8.9]);         // flat, then down 1.1 = two bricks of 0.5 (in ticks of 0.25)
  assert.deepEqual(bodies(r), [[40, 38], [38, 36]]);
  const pts = bricksToPoints(r.bricks, 0.25, 2, (i) => i + 1);
  assert.deepEqual(pts.map((p) => [p.time, p.open, p.close, p.high, p.low]), [[1, 10, 9.5, 10, 9.5], [2, 9.5, 9, 9.5, 9]]);
});

test("Renko: snapshot/restore lets the forming candle show provisional bricks without keeping them", () => {
  const r = createRenko(1, 1);
  feedAll(r, [100, 101]);
  const snap = r.snapshot();
  r.feed(3, 104);
  assert.equal(r.bricks.length, 4);
  r.restore(snap);
  assert.equal(r.bricks.length, 1);
  r.feed(3, 102);
  assert.deepEqual(bodies(r), [[100, 101], [101, 102]]);
});

// ---- Line break -------------------------------------------------------------------------------------
test("Line break: new lines need a new high (or low) close", () => {
  const lb = createLineBreak(3, 1);
  feedAll(lb, [10, 11, 12, 11.5, 13]);    // 10 start; up to 11; up to 12; 11.5 ignored; up to 13
  assert.deepEqual(bodies(lb), [[10, 11], [11, 12], [12, 13]]);
});

test("Line break (3): reversal only below the lowest of the last three lines, from the last line's start", () => {
  const lb = createLineBreak(3, 1);
  feedAll(lb, [10, 11, 12, 13]);          // lines 10-11, 11-12, 12-13
  lb.feed(5, 11);                         // above the 3-line low (10): no reversal
  assert.equal(lb.bricks.length, 3);
  lb.feed(6, 9);                          // below 10: reversal line from 12 (last line's start) to 9
  assert.deepEqual(bodies(lb).at(-1), [12, 9]);
  lb.feed(7, 8);                          // continues down
  assert.deepEqual(bodies(lb).at(-1), [9, 8]);
});

test("Line break (1): any close beyond the last line's start reverses", () => {
  const lb = createLineBreak(1, 1);
  feedAll(lb, [10, 12, 11]);              // 10-12, then 11 is not below 10
  assert.equal(lb.bricks.length, 1);
  lb.feed(4, 9);
  assert.deepEqual(bodies(lb).at(-1), [10, 9]);
});

test("Line break: flat market and single price give no lines", () => {
  const lb = createLineBreak(3, 1);
  feedAll(lb, [10, 10, 10]);
  assert.equal(lb.bricks.length, 0);
});

test("decimalsOf", () => {
  assert.equal(decimalsOf(0.01), 2);
  assert.equal(decimalsOf(0.25), 2);
  assert.equal(decimalsOf(1), 0);
  assert.equal(decimalsOf(1e-7), 7);
});
