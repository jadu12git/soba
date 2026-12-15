// Tests for static/order-flow.js: footprint totals, imbalance, value area, session volume profile
// and TPO. Every input here is a small hand-made footprint, so each expected number can be checked
// by hand.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeFootprint, footprintStats, imbalance, mergeRows, valueArea, groupBySession,
  sessionVolumeProfile, tpoProfile, tpoLetter, compactVolume, createFootprintStore, tfMs, largerTf, autoTpoSession, autoTpoPeriod,
} from "../../src/soba/static/order-flow.js";

// A footprint like the server sends: rows are [price, buy, sell, seconds].
const raw = (t, rows, complete = true) => ({ t, complete, rows: rows.map(([p, b, s, n = 1]) => [String(p), b, s, n]) });
const fp = (t, rows, complete) => normalizeFootprint(raw(t, rows, complete));

test("normalizeFootprint turns strings into numbers and ms into seconds", () => {
  assert.deepEqual(fp(60000, [[100.5, 3, 4, 2]]), { time: 60, complete: true, rows: [{ price: 100.5, buy: 3, sell: 4, n: 2 }] });
  assert.equal(normalizeFootprint({ t: 0, rows: [] }).complete, true); // missing flag = complete
});

test("footprint totals, delta and point of control", () => {
  const s = footprintStats(fp(0, [[10, 5, 1], [11, 2, 9], [12, 0, 0]]));
  assert.deepEqual(s, { buy: 7, sell: 10, delta: -3, volume: 17, poc: 11, maxSide: 9 });
  assert.deepEqual(footprintStats(fp(0, [])), { buy: 0, sell: 0, delta: 0, volume: 0, poc: null, maxSide: 0 });
});

test("imbalance compares the two sides of a row", () => {
  assert.equal(imbalance({ buy: 9, sell: 3 }, 3), "buy");
  assert.equal(imbalance({ buy: 8, sell: 3 }, 3), null);
  assert.equal(imbalance({ buy: 1, sell: 6 }, 3), "sell");
  assert.equal(imbalance({ buy: 4, sell: 0 }, 3), "buy");       // nothing on the other side
  assert.equal(imbalance({ buy: 1, sell: 0 }, 3, 2), null);     // too little volume to matter
  assert.equal(imbalance({ buy: 0, sell: 0 }, 3), null);        // flat / empty row
});

test("mergeRows adds footprints price by price", () => {
  const rows = mergeRows([fp(0, [[10, 1, 2, 3], [11, 1, 1]]), fp(60, [[11, 4, 0, 2], [9, 0, 5]])]);
  assert.deepEqual(rows, [
    { price: 9, buy: 0, sell: 5, n: 1 }, { price: 10, buy: 1, sell: 2, n: 3 }, { price: 11, buy: 5, sell: 1, n: 3 },
  ]);
  assert.deepEqual(mergeRows([]), []);
});

test("value area grows from the POC towards the bigger neighbour", () => {
  // volumes by price 1..6: 5, 10, 40, 20, 15, 10 (total 100). POC = 3.
  const rows = [5, 10, 40, 20, 15, 10].map((v, i) => ({ price: i + 1, v }));
  const va = valueArea(rows, 70, (r) => r.v, 1);
  // 40 -> +20 (up, 60) -> +15 (up, 75) >= 70
  assert.deepEqual(va, { poc: 3, vah: 6, val: 3, lo: 2, hi: 4, pocIndex: 2 });
  assert.equal(valueArea([], 70, (r) => r.v, 1), null);
  const one = valueArea([{ price: 7, v: 3 }], 70, (r) => r.v, 0.5);
  assert.deepEqual([one.poc, one.val, one.vah], [7, 7, 7.5]);
});

test("value area: ties go up, POC ties go to the middle, 100% covers everything", () => {
  const rows = [10, 10, 10, 10, 10].map((v, i) => ({ price: i, v }));
  const va = valueArea(rows, 60, (r) => r.v, 1);
  assert.equal(va.poc, 2);                       // middle of equal rows
  assert.deepEqual([va.lo, va.hi], [2, 4]);      // 10, then up wins two ties: 30 of 50 = 60%
  const all = valueArea(rows, 100, (r) => r.v, 1);
  assert.deepEqual([all.lo, all.hi], [0, 4]);
});

test("sessions are fixed slices of simulated UTC time", () => {
  const h = 3600;
  const groups = groupBySession([fp(0, []), fp(1800e3, []), fp(3600e3, []), fp(5400e3, [])], 3_600_000);
  assert.deepEqual([...groups.keys()], [0, h]);
  assert.deepEqual(groups.get(h).map((f) => f.time), [h, 1.5 * h]);
});

test("session volume profile: merged rows, POC, value area, completeness", () => {
  const p = sessionVolumeProfile([fp(0, [[1, 2, 3], [2, 10, 10]]), fp(60, [[2, 5, 5], [3, 1, 0]])], 70, 1);
  assert.deepEqual(p.rows.map((r) => r.volume), [5, 30, 1]);
  assert.equal(p.poc, 2); assert.equal(p.maxVolume, 30);
  assert.deepEqual([p.val, p.vah], [2, 3]);       // 30 of 36 = 83% >= 70
  assert.equal(p.complete, true);
  assert.equal(sessionVolumeProfile([fp(0, [[1, 1, 1]], false)], 70, 1).complete, false);
  const empty = sessionVolumeProfile([], 70, 1);
  assert.deepEqual([empty.rows.length, empty.poc, empty.maxVolume], [0, null, 0]);
});

test("TPO: one letter per period that traded at the price, POC by time", () => {
  // Period A trades 10-11, B trades 11-12, C trades 11. Row 13 has volume but 0 seconds: no letter.
  const periods = [fp(1800, [[11, 1, 1, 4], [12, 1, 0, 2]]), fp(0, [[10, 1, 1, 5], [11, 1, 1, 5]]), fp(3600, [[11, 2, 2, 9], [13, 1, 0, 0]])];
  const p = tpoProfile(periods, 70, 1);
  assert.deepEqual(p.rows.map((r) => [r.price, r.letters.map(tpoLetter).join("")]), [[10, "A"], [11, "ABC"], [12, "B"]]);
  assert.equal(p.poc, 11); assert.equal(p.maxCount, 3); assert.equal(p.periodCount, 3);
  // 3 of 5 letters = 60% < 70, so one neighbour joins (tie between 10 and 12: up wins).
  assert.deepEqual([p.val, p.vah], [11, 13]);
});

test("TPO letters run A-Z, a-z, then wrap", () => {
  assert.equal(tpoLetter(0), "A"); assert.equal(tpoLetter(25), "Z"); assert.equal(tpoLetter(26), "a"); assert.equal(tpoLetter(52), "A");
});

test("flat market: one row holds everything", () => {
  const p = tpoProfile([fp(0, [[5, 3, 3, 60]]), fp(60, [[5, 1, 1, 60]])], 70, 1);
  assert.deepEqual([p.rows.length, p.poc, p.val, p.vah, p.maxCount], [1, 5, 5, 6, 2]);
});

test("footprint store: snapshot, live updates replace by time, trimming", () => {
  const s = createFootprintStore();
  const r0 = s.rev;
  s.load([raw(0, [[1, 1, 1]]), raw(60000, [[1, 1, 1]])]);
  assert.equal(s.size, 2); assert.ok(s.rev > r0);
  s.put(raw(60000, [[1, 5, 5]]));                      // the forming candle grew
  assert.equal(s.get(60).rows[0].buy, 5); assert.equal(s.size, 2);
  s.put(raw(120000, [[2, 1, 0]]));
  assert.deepEqual(s.all().map((f) => f.time), [0, 60, 120]);
  s.trimBefore(60);
  assert.deepEqual(s.all().map((f) => f.time), [60, 120]);
  s.reset();
  assert.equal(s.size, 0); assert.equal(s.get(60), null);
});

test("timeframe helpers and compact volume labels", () => {
  assert.equal(tfMs("30m"), 1_800_000); assert.equal(tfMs("nope"), 0);
  assert.equal(largerTf("1h", "4h"), "4h"); assert.equal(largerTf("1d", "5m"), "1d");
  assert.deepEqual([0, 950, 1200, 1000, 34567, 1_500_000, -2500].map(compactVolume), ["0", "950", "1.2K", "1K", "35K", "1.5M", "-2.5K"]);
});

test("automatic TPO sessions fit the chart, with about a dozen letters each", () => {
  assert.deepEqual(["1m", "5m", "15m", "1h", "1d"].map(autoTpoSession), ["1h", "4h", "1d", "1d", "1d"]);
  assert.deepEqual(["1h", "4h", "1d"].map(autoTpoPeriod), ["5m", "15m", "1h"]);
});
