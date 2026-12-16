// Tests for the stage 3 indicators: market structure, gaps, order blocks, supply/demand,
// liquidity, premium/discount, period levels, pivots, auto S/R, auto Fibonacci, anchored VWAP,
// candlestick patterns and the volume profile.
// Run from the repo root with:  node --test backend/tests/js/*.test.mjs
//
// Expected values are worked out by hand from small candle sequences written here, never taken
// from the code under test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { getIndicator, defaultParams, allIndicators, checkDefinition, defaultStyle, sanitizeStyle } from "../../src/soba/static/indicators/catalog.js";
import { createPivotFinder, createStructure, swingLabel } from "../../src/soba/static/indicators/swings.js";
import { findGap, mitigates, orderBlockCandle, findBaseDeparture } from "../../src/soba/static/indicators/structure.js";
import { createPeriodTracker, pivotLevels, clusterLevels, fibLevels, anchoredVwap } from "../../src/soba/static/indicators/levels.js";
import { PATTERNS, detectPatterns, shape } from "../../src/soba/static/indicators/patterns.js";
import { rebin, buildProfiles } from "../../src/soba/static/indicators/profile.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} != ${b}`);
// A candle from high, low, close (open = previous close unless given). Times are minutes.
const hlc = (i, high, low, close, open = null, volume = 10) => ({ time: 60 * (i + 1), open: open ?? close, high, low, close, volume });
function seq(rows) {
  let prev = null;
  return rows.map(([h, l, c, o], i) => { const b = hlc(i, h, l, c, o ?? prev ?? c); prev = c; return b; });
}
const make = (id, params = {}) => { const d = getIndicator(id); return d.create({ ...defaultParams(d), ...params }, { barSeconds: 60 }); };

function walk(n, seed = 5) {
  let s = seed, p = 100;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = p; p = Math.max(1, p + (rnd() - 0.5) * 2);
    out.push({ time: 60 * (i + 1), open: o, close: p, high: Math.max(o, p) + rnd(), low: Math.min(o, p) - rnd(), volume: 1 + Math.floor(rnd() * 100) });
  }
  return out;
}

// ---- swings ---------------------------------------------------------------------------------------
test("a swing high is confirmed only after its right-hand candles close, and equal highs count once", () => {
  const f = createPivotFinder(2, 2);
  const highs = [1, 2, 5, 3, 2, 1];
  const got = highs.map((h, i) => f.push({ time: i, high: h, low: 0 + i * 0.01 }).filter((s) => s.kind === "high"));
  assert.deepEqual(got.map((x) => x.length), [0, 0, 0, 0, 1, 0]);  // known at candle 4, not 2
  assert.equal(got[4][0].index, 2);
  assert.equal(got[4][0].time, 2);
  assert.equal(got[4][0].confirmTime, 4);
  assert.equal(got[4][0].price, 5);

  const g = createPivotFinder(1, 1);
  const eq = [1, 5, 5, 1].map((h, i) => g.push({ time: i, high: h, low: 10 }).filter((s) => s.kind === "high"));
  assert.deepEqual(eq.flat().map((s) => s.index), [1]);           // the first of the two equal highs
});

test("peeking a swing gives what pushing the same candle gives, and changes nothing", () => {
  const bars = walk(200);
  const a = createPivotFinder(3, 2), b = createPivotFinder(3, 2);
  for (const bar of bars) {
    const p = a.peek(bar);
    assert.deepEqual(a.peek(bar), p);
    assert.deepEqual(a.push(bar), p);
    b.push(bar);
  }
});

test("swing labels compare with the previous swing of the same kind", () => {
  assert.equal(swingLabel("high", 10, null), "H");
  assert.equal(swingLabel("high", 11, 10), "HH");
  assert.equal(swingLabel("high", 9, 10), "LH");
  assert.equal(swingLabel("low", 9, 10), "LL");
  assert.equal(swingLabel("low", 11, 10), "HL");
  assert.equal(swingLabel("low", 10, 10), "EQL");
});

// Swing high 12 at candle 1 (known at 2), swing low 7 at candle 2 (known at 3), close 12.5 breaks
// the high at candle 4 (first break: BOS up). Swing high 13 at candle 4 (known at 5). Candle 7
// closes at 6.5 below the swing low 7: against the up trend, so a CHoCH down.
const STRUCT = seq([[10, 8, 9], [12, 9, 11], [11, 7, 8], [11.5, 8, 11], [13, 10, 12.5], [12.6, 11, 11.5], [12, 10.5, 11], [11, 6, 6.5]]);

test("market structure: first break is a BOS, a break against the trend is a CHoCH", () => {
  const s = createStructure({ left: 1, right: 1, breakBy: "close" });
  const ev = STRUCT.map((b) => s.push(b));
  assert.deepEqual(ev[2].map((e) => [e.type, e.swing?.kind, e.swing?.price]), [["swing", "high", 12]]);
  assert.deepEqual(ev[3].map((e) => [e.type, e.swing?.kind, e.swing?.price]), [["swing", "low", 7]]);
  assert.deepEqual(ev[4].map((e) => [e.type, e.kind, e.dir, e.level.price]), [["break", "BOS", 1, 12]]);
  assert.deepEqual(ev[5].map((e) => [e.type, e.label]), [["swing", "HH"]]);
  assert.deepEqual(ev[7].filter((e) => e.type === "break").map((e) => [e.kind, e.dir, e.level.price]), [["CHoCH", -1, 7]]);
  assert.equal(s.trend, -1);
});

test("market structure: wick mode breaks on the high, close mode waits for a close", () => {
  const rows = [[10, 8, 9], [12, 9, 11], [11, 7, 8], [11.5, 8, 11], [12.4, 10, 11.8]];
  const close = createStructure({ left: 1, right: 1, breakBy: "close" });
  const wick = createStructure({ left: 1, right: 1, breakBy: "wick" });
  const bars = seq(rows);
  const c = bars.map((b) => close.push(b)).flat().filter((e) => e.type === "break");
  const w = bars.map((b) => wick.push(b)).flat().filter((e) => e.type === "break");
  assert.equal(c.length, 0);
  assert.deepEqual(w.map((e) => [e.kind, e.time]), [["BOS", bars[4].time]]);
});

test("market structure indicator: break lines run from the swing to the breaking candle; forming breaks are provisional", () => {
  const ms = make("market_structure", { left: 1, right: 1 });
  STRUCT.slice(0, 4).forEach((b) => ms.push(b));
  const forming = STRUCT[4];
  const prov = ms.objects(forming).filter((o) => o.type === "seg");
  assert.deepEqual(prov.map((o) => [o.text, o.t0, o.t1, o.p0, o.provisional]), [["BOS", STRUCT[1].time, forming.time, 12, true]]);
  assert.match(ms.summary(forming), /forming/);
  ms.push(forming);
  const done = ms.objects(null).filter((o) => o.type === "seg");
  assert.deepEqual(done.map((o) => [o.text, o.provisional]), [["BOS", false]]);
  const labels = ms.objects(null).filter((o) => o.type === "label").map((o) => [o.text, o.at]);
  assert.deepEqual(labels, [["H", "above"], ["L", "below"]]);
});

// ---- fair value gaps -----------------------------------------------------------------------------------
test("fair value gap: three-candle rule and the three mitigation modes", () => {
  const a = hlc(0, 10, 8, 9), b = hlc(1, 14, 9, 13), c = hlc(2, 16, 11, 15);
  const g = findGap(a, b, c);
  assert.deepEqual({ dir: g.dir, top: g.top, bottom: g.bottom, t0: g.t0 }, { dir: 1, top: 11, bottom: 10, t0: a.time });
  assert.equal(findGap(a, b, hlc(2, 16, 10, 15)), null);                     // low 10 = high 10: no gap
  assert.equal(findGap(a, b, c, 1.5), null);                                  // smaller than the minimum
  const bear = findGap(hlc(0, 20, 18, 19), hlc(1, 19, 14, 15), hlc(2, 16, 12, 13));
  assert.deepEqual([bear.dir, bear.top, bear.bottom], [-1, 18, 16]);
  assert.equal(mitigates(g, { high: 20, low: 10.9 }, "touch"), true);
  assert.equal(mitigates(g, { high: 20, low: 10.9 }, "half"), false);
  assert.equal(mitigates(g, { high: 20, low: 10.5 }, "half"), true);
  assert.equal(mitigates(g, { high: 20, low: 10.1 }, "full"), false);
  assert.equal(mitigates(g, { high: 20, low: 10 }, "full"), true);
});

test("FVG indicator: open gaps extend to now, mitigated ones end (or hide), forming gaps are provisional", () => {
  const bars = [hlc(0, 10, 8, 9), hlc(1, 14, 9, 13), hlc(2, 16, 11, 15), hlc(3, 17, 12, 16), hlc(4, 16, 10.8, 11)];
  const f = make("fvg");
  f.push(bars[0]); f.push(bars[1]);
  assert.deepEqual(f.objects(bars[2]).map((o) => [o.top, o.bottom, o.provisional]), [[11, 10, true]]);
  f.push(bars[2]); f.push(bars[3]);
  assert.deepEqual(f.objects(null).map((o) => [o.t0, o.t1, o.top, o.bottom]), [[bars[0].time, null, 11, 10]]);
  f.push(bars[4]);                                       // low 10.8 touches the gap
  assert.deepEqual(f.objects(null), []);
  const keep = make("fvg", { showMitigated: true });
  bars.forEach((b) => keep.push(b));
  assert.deepEqual(keep.objects(null).map((o) => [o.t1, o.ended]), [[bars[4].time, true]]);
});

// ---- order blocks, supply and demand -------------------------------------------------------------
test("order block: the last down candle at or before the lowest point of the breaking move", () => {
  const bars = [
    { open: 10, close: 11, high: 11.5, low: 9.5 },   // up
    { open: 11, close: 10, high: 11.2, low: 9.8 },   // down
    { open: 10, close: 9, high: 10.2, low: 8.5 },    // down  <- lowest low of the move: the block
    { open: 9, close: 10, high: 10.5, low: 8.8 },    // up
    { open: 10, close: 13, high: 13.2, low: 9.9 },   // up, breaks
  ];
  assert.equal(orderBlockCandle(bars, 1), bars[2]);
  assert.equal(orderBlockCandle(bars.map((b) => ({ ...b, close: b.open + 1 })), 1), null);   // no down candle
});

test("supply/demand: a tight base then a strong departure candle", () => {
  const opts = { baseMax: 0.6, departMin: 1.5, maxBase: 3 };
  const base = [
    { time: 1, open: 10, close: 10.2, high: 10.3, low: 9.9 },
    { time: 2, open: 10.2, close: 10.1, high: 10.4, low: 10.0 },
  ];
  const up = { time: 3, open: 10.1, close: 11.8, high: 11.9, low: 10.0 };
  assert.deepEqual(findBaseDeparture([...base, up], 1, opts), { dir: 1, top: 10.2, bottom: 9.9, t0: 1 });
  const down = { time: 3, open: 10.1, close: 8.4, high: 10.2, low: 8.3 };
  assert.deepEqual(findBaseDeparture([...base, down], 1, opts), { dir: -1, top: 10.4, bottom: 10, t0: 1 });
  assert.equal(findBaseDeparture([...base, { ...up, close: 10.5 }], 1, opts), null);           // body too small
  assert.equal(findBaseDeparture([{ ...base[0], high: 11 }, up], 1, opts), null);               // base too wide
});

// ---- liquidity -------------------------------------------------------------------------------------
test("liquidity: a wick through a swing high that closes back below is a sweep; equal highs are joined", () => {
  const l = make("liquidity", { left: 1, right: 1 });
  // swing high 12 at candle 1 (known at 2); candle 3 has the same high 12 (not through it) and is
  // confirmed at 4 as an equal high; candle 5 trades to 12.5 and closes at 11.5: a sweep of both
  // levels, shown as one label.
  const bars = seq([[10, 9, 9.5], [12, 9.5, 11], [11, 10, 10.5], [12, 10.2, 11], [11, 10.1, 10.6], [12.5, 10.5, 11.5]]);
  bars.slice(0, 5).forEach((b) => l.push(b));
  const eq = l.objects(null).filter((o) => o.type === "seg");
  assert.deepEqual(eq.map((o) => [o.text, o.t0, o.t1, o.p0, o.p1]), [["EQH", bars[1].time, bars[3].time, 12, 12]]);
  assert.deepEqual(l.objects(bars[5]).filter((o) => o.type === "label").map((o) => [o.text, o.provisional]), [["Sweep?", true]]);
  l.push(bars[5]);
  const objs = l.objects(null);
  assert.deepEqual(objs.filter((o) => o.type === "label").map((o) => [o.text, o.t, o.price]), [["Sweep", bars[5].time, 12.5]]);
  assert.equal(objs.filter((o) => o.type === "hline" && o.style === "bsl").length, 0);   // both levels were taken
});

test("liquidity: closing beyond the level takes it without a sweep label", () => {
  const l = make("liquidity", { left: 1, right: 1 });
  seq([[10, 9, 9.5], [12, 9.5, 11], [11, 10, 10.5], [12.6, 10.5, 12.4]]).forEach((b) => l.push(b));
  assert.equal(l.objects(null).filter((o) => o.type === "label").length, 0);
});

// ---- premium / discount -------------------------------------------------------------------------------
test("premium/discount: range from the latest confirmed swings, middle line, widened by new extremes", () => {
  const pd = make("premium_discount", { left: 1, right: 1 });
  const out = STRUCT.map((b) => pd.push(b));
  assert.deepEqual(out[2], { top: null, eq: null, bottom: null });       // no swing low yet
  assert.deepEqual(out[3], { top: 12, eq: 9.5, bottom: 7 });              // swings 12 and 7
  assert.deepEqual(out[4], { top: 13, eq: 10, bottom: 7 });               // new high 13 widens it
  assert.deepEqual(out[7], { top: 13, eq: 9.5, bottom: 6 });              // swing high 13 known at 5, then low 6
});

// ---- periods and pivots -------------------------------------------------------------------------------
test("previous period levels skip the first, cut-off period", () => {
  const t = createPeriodTracker("1h");
  const at = (h, m, high, low, close) => ({ time: h * 3600 + m * 60, open: close, high, low, close });
  assert.equal(t.push(at(0, 30, 5, 4, 4.5)).prev, null);           // starts mid-hour: partial
  assert.equal(t.push(at(1, 0, 8, 6, 7)).prev, null);              // the partial hour isn't "previous"
  t.push(at(1, 30, 9, 5, 6));
  const r = t.push(at(2, 0, 7, 6, 6.5));
  assert.deepEqual([r.prev.high, r.prev.low, r.prev.open, r.prev.close], [9, 5, 7, 6]);
  assert.deepEqual(t.peek(at(2, 30, 10, 6, 9)).cur.high, 10);
  assert.equal(t.push(at(2, 30, 7.5, 6, 7)).cur.high, 7.5);       // the peek changed nothing
});

test("pivot point formulas", () => {
  const prev = { open: 95, high: 110, low: 90, close: 100 };
  assert.deepEqual(pivotLevels("classic", prev), { p: 100, r1: 110, r2: 120, r3: 130, s1: 90, s2: 80, s3: 70 });
  const f = pivotLevels("fibonacci", prev);
  near(f.r1, 107.64); near(f.s2, 87.64); near(f.r3, 120);
  const w = pivotLevels("woodie", prev);
  assert.equal(w.p, 100); assert.equal(w.r1, 110);
  const c = pivotLevels("camarilla", prev);
  near(c.r1, 100 + 22 / 12); near(c.s3, 100 - 22 / 4);
  assert.deepEqual(pivotLevels("demark", prev), { p: 102.5, r1: 115, s1: 95, r2: null, r3: null, s2: null, s3: null });
});

// ---- auto S/R, auto Fibonacci, anchored VWAP ---------------------------------------------------------
test("auto S/R groups nearby swings and ranks by how many there are", () => {
  const pts = [10, 10.2, 15, 10.1, 15.1, 20].map((price, i) => ({ price, time: i }));
  const c = clusterLevels(pts, 0.3);
  assert.deepEqual(c.map((x) => x.touches), [3, 2, 1]);
  near(c[0].price, 10.1); near(c[1].price, 15.05);
  assert.deepEqual([c[0].first, c[0].last], [0, 3]);
});

test("Fibonacci levels run from the end of the move (0) back to its start (1)", () => {
  assert.deepEqual(fibLevels(100, 200, [0, 0.5, 1]).map((l) => l.price), [200, 150, 100]);
  assert.deepEqual(fibLevels(200, 100, [0, 0.25, 1]).map((l) => l.price), [100, 125, 200]);
  const fib = make("auto_fib", { left: 1 });
  STRUCT.slice(0, 4).forEach((b) => fib.push(b));
  // latest swings: high 12 (candle 1), low 7 (candle 2): a down move, levels measured up from 7
  const lv = fib.objects(null).filter((o) => o.type === "hline");
  assert.deepEqual(lv.map((o) => [o.text, o.price]).filter(([t]) => ["0", "0.5", "1"].includes(t)), [["0", 7], ["0.5", 9.5], ["1", 12]]);
});

test("anchored VWAP is the running volume-weighted price from the anchor", () => {
  const bars = [
    { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 5 },
    { time: 2, open: 2, high: 2, low: 2, close: 2, volume: 1 },
    { time: 3, open: 4, high: 4, low: 4, close: 4, volume: 3 },
  ];
  assert.deepEqual(anchoredVwap(bars, 1, "close").map((x) => x.vwap), [2, (2 + 12) / 4]);
  const av = make("anchored_vwap", { anchor: "bars", length: 1, source: "close" });
  bars.forEach((b) => av.push(b));
  const path = av.objects(null).find((o) => o.type === "path");
  assert.deepEqual(path.points, [[2, 2], [3, 3.5]]);
});

// ---- candlestick patterns ---------------------------------------------------------------------------
test("there are 21 patterns with unique keys and a written rule each", () => {
  assert.equal(PATTERNS.length, 21);
  assert.equal(new Set(PATTERNS.map((p) => p.key)).size, 21);
  for (const p of PATTERNS) assert.ok(p.rule.length > 20, p.key);
});

test("pattern rules on hand-made candles", () => {
  const all = () => true, o = { doji: 0.1, context: true };
  const h = (bar, trend = null) => ({ bar, trend });
  const down = h({ open: 12, close: 11, high: 12, low: 11 }, -1);
  const up = h({ open: 11, close: 12, high: 12, low: 11 }, 1);
  const hammer = { open: 10, close: 10.3, high: 10.35, low: 9 };
  const names = (hist, opts = o) => detectPatterns(hist, all, opts).map((p) => p.key);
  assert.deepEqual(names([down, h(hammer)]), ["hammer"]);
  assert.deepEqual(names([up, h(hammer)]), ["hanging_man"]);
  assert.deepEqual(names([h(hammer)]), []);                                      // no trend known
  // bullish engulfing after a fall
  const red = { open: 10.5, close: 10, high: 10.6, low: 9.9 }, green = { open: 10, close: 10.7, high: 10.8, low: 9.9 };
  assert.ok(names([down, h(red), h(green)]).includes("bull_engulfing"));
  assert.ok(!names([up, h(red), h(green)]).includes("bull_engulfing"));
  assert.ok(names([up, h(red), h(green)], { ...o, context: false }).includes("bull_engulfing"));
  // doji family
  assert.deepEqual(names([h({ open: 10, close: 10.02, high: 10.5, low: 9.5 })]), ["doji"]);
  assert.deepEqual(names([h({ open: 10, close: 10.01, high: 10.02, low: 9 })]), ["dragonfly"]);
  // three white soldiers
  const s1 = { open: 10, close: 11, high: 11.1, low: 9.9 }, s2 = { open: 10.5, close: 11.8, high: 11.9, low: 10.4 }, s3 = { open: 11.5, close: 12.6, high: 12.7, low: 11.4 };
  assert.ok(names([h(s1), h(s2), h(s3)]).includes("three_soldiers"));
  assert.ok(!detectPatterns([h(s1), h(s2), h(s3)], (k) => k !== "three_soldiers", o).some((p) => p.key === "three_soldiers"));
  assert.deepEqual(shape(hammer).lower.toFixed(2), "1.00");
});

test("pattern indicator marks bullish patterns below and bearish ones above; forming ones get a '?'", () => {
  const pat = make("candle_patterns", { trendLength: 2 });
  const bars = [hlc(0, 13, 12, 12.5, 13), hlc(1, 12.5, 11.5, 11.8, 12.5), hlc(2, 12, 11, 11.2, 11.8), hlc(3, 11.3, 10.8, 10.9, 11.2)];
  bars.forEach((b) => pat.push(b));
  const forming = { time: 300, open: 10.9, close: 11.4, high: 11.45, low: 10.85 };     // engulfs the last candle
  const marks = pat.objects(forming).filter((x) => x.t === 300);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].at, "below");
  assert.equal(marks[0].provisional, true);
  assert.match(marks[0].text, /BE\?$/);
});

// ---- volume profile ----------------------------------------------------------------------------------
test("volume profile re-bins order-flow rows and finds POC and value area", () => {
  const rows = [100, 101, 102, 103].map((price, i) => ({ price, buy: [1, 5, 2, 1][i], sell: [1, 3, 2, 0][i] }));
  const r = rebin(rows, 1, 2);
  assert.equal(r.rowSize, 2);
  assert.deepEqual(r.rows.map((x) => [x.price, x.volume]), [[100, 10], [102, 5]]);
  const fps = [
    { time: 3600, complete: true, rows: [{ price: 100, buy: 1, sell: 1, n: 1 }, { price: 101, buy: 5, sell: 3, n: 1 }] },
    { time: 3660, complete: true, rows: [{ price: 101, buy: 1, sell: 0, n: 1 }, { price: 102, buy: 1, sell: 1, n: 1 }] },
    { time: 7200 + 1800, complete: false, rows: [{ price: 105, buy: 1, sell: 0, n: 1 }] },
  ];
  const profiles = buildProfiles(fps, 1, { period: "1h", rows: 24, valueArea: 70 });
  assert.equal(profiles.length, 2);
  const [first, second] = profiles;
  assert.equal(first.partial, false);
  assert.deepEqual(first.rows.map((x) => [x.price, x.volume]), [[100, 2], [101, 9], [102, 2]]);
  assert.equal(first.poc, 101.5);              // middle of the 101 row
  // 9 of 13 = 69% < 70%: add one more row (a tie, so the one above). VAH is that row's top.
  assert.deepEqual([first.val, first.vah], [101, 103]);
  assert.equal(second.partial, false);
  assert.equal(second.complete, false);       // still forming
  // When the stored order flow starts inside the oldest hour, that hour is cut off.
  assert.equal(buildProfiles(fps.slice(1), 1, { period: "1h", rows: 24, valueArea: 70 })[0].partial, true);
});

test("volume profile needs order flow and says so when it isn't connected", () => {
  const vp = make("volume_profile");
  vp.push(hlc(0, 1, 1, 1));
  assert.deepEqual(vp.objects(null, {}), []);
  assert.match(vp.summary(null, {}), /not connected/);
});

// ---- the whole stage --------------------------------------------------------------------------------
test("stage 3 indicators are in the library in the right sections", () => {
  const want = {
    structure: ["market_structure", "fvg", "order_blocks", "supply_demand", "liquidity", "premium_discount", "candle_patterns"],
    levels: ["prev_levels", "pivots", "auto_sr", "auto_fib", "anchored_vwap"],
    volume: ["volume_profile"],
  };
  for (const [cat, ids] of Object.entries(want)) for (const id of ids) assert.equal(getIndicator(id)?.category, cat, id);
  assert.equal(allIndicators().length, 62);
});

test("definitions: object outputs need mtf off and the price chart; repainting must be explained", () => {
  const base = { ...getIndicator("fvg") };
  assert.deepEqual(checkDefinition(base), []);
  assert.ok(checkDefinition({ ...base, mtf: undefined }).some((p) => p.includes("mtf")));
  assert.ok(checkDefinition({ ...base, plot: "pane" }).some((p) => p.includes("price chart")));
  assert.ok(checkDefinition({ ...base, repaint: "delayed" }).some((p) => p.includes("repaintNote")));
  assert.ok(checkDefinition({ ...base, repaint: "sometimes" }).some((p) => p.includes("repaint")));
  // object styles carry a fill opacity, cleaned like everything else
  assert.equal(defaultStyle(base).bull.opacity, 18);
  assert.equal(sanitizeStyle(base, { bull: { opacity: 300 } }).bull.opacity, 18);
  assert.equal(sanitizeStyle(base, { bull: { opacity: 40 } }).bull.opacity, 40);
});

const SHAPE_IDS = allIndicators().filter((d) => d.outputs.some((o) => o.type === "object")).map((d) => d.id);

test("shapes never point at a candle that hadn't closed, unless marked provisional", () => {
  const bars = walk(600);
  for (const id of SHAPE_IDS) {
    const calc = make(id);
    for (let i = 0; i < bars.length; i++) {
      if (i % 25 === 24) {
        const lastClosed = bars[i - 1].time;
        for (const o of calc.objects(bars[i], {})) {
          const times = [o.t0, o.t1, o.t, ...(o.points ?? []).map(([t]) => t)].filter((t) => t !== undefined && t !== null);
          if (!o.provisional) for (const t of times) assert.ok(t <= lastClosed, `${id} ${o.type} at ${t} > ${lastClosed}`);
        }
      }
      calc.push(bars[i]);
    }
  }
});

test("asking for shapes with a forming candle changes nothing", () => {
  const bars = walk(400);
  for (const id of SHAPE_IDS) {
    const calc = make(id);
    for (const b of bars.slice(0, -1)) calc.push(b);
    const before = JSON.stringify(calc.objects(null, {}));
    calc.objects(bars[bars.length - 1], {});
    calc.summary?.(bars[bars.length - 1], {});
    assert.equal(JSON.stringify(calc.objects(null, {})), before, id);
  }
});

test("stage 3 calculators keep their memory bounded on long histories", () => {
  const bars = walk(6000);
  for (const id of SHAPE_IDS) {
    const calc = make(id);
    for (const b of bars) calc.push(b);
    assert.ok(calc.objects(null, {}).length < 1000, id);
  }
});
