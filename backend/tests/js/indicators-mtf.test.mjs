// Tests for multi-timeframe indicators (static/indicators/mtf.js) and the order-flow indicators
// that read the simulated buy volume on candles (Volume Delta, CVD).
// Run from the repo root with:  node --test backend/tests/js/*.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { getIndicator, defaultParams } from "../../src/soba/static/indicators/catalog.js";
import { alignHigher, effectiveTimeframe, higherTimeframes, createMtfRun } from "../../src/soba/static/indicators/mtf.js";
import { createIndicatorEngine } from "../../src/soba/static/indicators/engine.js";
import { createIndicatorState } from "../../src/soba/static/indicators/state.js";

// 1-minute candles, and 5-minute candles folded from them exactly like the server does.
function minutes(n, seed = 3) {
  let s = seed, p = 100;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  return Array.from({ length: n }, (_, i) => {
    const o = p; p += rnd() - 0.5;
    const v = 1 + Math.floor(rnd() * 50);
    return { time: i * 60, open: o, high: Math.max(o, p) + 0.1, low: Math.min(o, p) - 0.1, close: p, volume: v, buyVolume: Math.floor(v * rnd()) };
  });
}
function fold(bars, sec) {
  const out = [];
  for (const b of bars) {
    const t = b.time - (b.time % sec), last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close;
      last.volume += b.volume; last.buyVolume += b.buyVolume;
    } else out.push({ ...b, time: t });
  }
  return out;
}
const raw = (b) => ({ t: b.time * 1000, o: String(b.open), h: String(b.high), l: String(b.low), c: String(b.close), v: b.volume, bv: b.buyVolume });

test("only strictly higher timeframes that divide evenly can be chosen", () => {
  assert.deepEqual(higherTimeframes("15m"), ["30m", "1h", "4h", "1d"]);
  assert.deepEqual(higherTimeframes("1d"), []);
  assert.equal(effectiveTimeframe("1h", "5m"), "1h");
  assert.equal(effectiveTimeframe("1m", "5m"), "5m");       // lower than the chart: use the chart's
  assert.equal(effectiveTimeframe(null, "5m"), "5m");
});

test("a chart candle only ever sees higher-timeframe values that had closed by its own close", () => {
  // 1m chart, 5m indicator. Candle 4 (04:00-05:00) closes exactly when the first 5m candle does.
  const chart = { candles: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => ({ time: m * 60 })), forming: { time: 660 }, seconds: 60 };
  const higher = { candles: [{ time: 0 }, { time: 300 }], values: ["A", "B"], forming: "C", formingTime: 600, seconds: 300 };
  const r = alignHigher(chart, higher);
  assert.deepEqual(r.values, [null, null, null, null, "A", "A", "A", "A", "A", "B", "B"]);
  assert.equal(r.forming, "B");
  assert.equal(r.formingProvisional, false);
  const p = alignHigher(chart, higher, true);
  assert.equal(p.forming, "C");                           // live 5m value, only on the forming candle
  assert.equal(p.formingProvisional, true);
  assert.deepEqual(p.values, r.values);                   // history is identical either way
});

test("a 5m EMA on a 1m chart equals the EMA of the folded candles, shown with no look-ahead", () => {
  const ones = minutes(600), fives = fold(ones, 300);
  const def = getIndicator("ema"), p = defaultParams(def);
  const chart = createIndicatorEngine(), higher = createIndicatorEngine();
  chart.setSnapshot(ones.map(raw), null, { barSeconds: 60 });
  higher.setSnapshot(fives.map(raw), null, { barSeconds: 300 });   // all 600 minutes closed, so all 120 fives too
  const hrun = higher.acquire(def, p);
  const run = createMtfRun(chart, higher, hrun, 60, 300, false);
  // reference: EMA over the 5m closes, computed directly
  const calc = def.create(p), ref = fives.map((b) => calc.push(b).ma);
  ones.forEach((b, i) => {
    const closedFives = fives.filter((f) => f.time + 300 <= b.time + 60).length;   // closed by this candle's close
    assert.equal(run.values[i]?.ma ?? null, closedFives ? ref[closedFives - 1] : null, `minute ${i}`);
  });
});

test("live: a new higher-timeframe value appears on the chart only after that candle closes", () => {
  const ones = minutes(40), fives = fold(ones, 300);
  const def = getIndicator("sma"), p = { length: 2, source: "close" };
  const chart = createIndicatorEngine(), higher = createIndicatorEngine();
  chart.setSnapshot(ones.slice(0, 20).map(raw), null, { barSeconds: 60 });
  higher.setSnapshot(fives.slice(0, 4).map(raw), null, { barSeconds: 300 });
  const run = createMtfRun(chart, higher, higher.acquire(def, p), 60, 300, false);
  const before = run.values.at(-1)?.ma;
  // minute 20 forms; the 5m candle 20-25 forms too: nothing new is confirmed
  chart.onCandle(raw(ones[20]), false);
  higher.onCandle(raw({ ...ones[20], time: 1200 }), false);
  assert.equal(run.forming?.ma, before);
  // minutes 20..24 close, and the 5m candle closes with them
  for (let i = 20; i < 25; i++) chart.onCandle(raw(ones[i]), true);
  higher.onCandle(raw(fives[4]), true);
  assert.notEqual(run.values.at(-1).ma, before);
  assert.equal(run.values.at(-1).ma, (fives[3].close + fives[4].close) / 2);
});

test("multi-timeframe settings are saved, and refused for indicators that can't use them", () => {
  const m = new Map(), storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  const st = createIndicatorState(storage);
  const e = st.add("ema"), v = st.add("vwap");
  st.update(e.uid, { calcTf: "1h", mtfProvisional: true });
  st.update(v.uid, { calcTf: "1h" });
  const again = createIndicatorState(storage);
  assert.equal(again.instance(e.uid).calcTf, "1h");
  assert.equal(again.instance(e.uid).mtfProvisional, true);
  assert.equal(again.instance(v.uid).calcTf, null);           // VWAP sessions don't work on another timeframe
  st.update(e.uid, { calcTf: "2h" });
  assert.equal(st.instance(e.uid).calcTf, null);
});

// ---- order flow on candles -----------------------------------------------------------------------
const bar = (time, volume, buyVolume) => ({ time, open: 1, high: 1, low: 1, close: 1, volume, buyVolume });
const run = (id, params, bars) => {
  const def = getIndicator(id), calc = def.create({ ...defaultParams(def), ...params });
  return bars.map((b) => calc.push(b));
};

test("Volume Delta = buy volume - sell volume, missing when the server sent no split", () => {
  // 10 traded, 7 bought -> 7 - 3 = 4 ; 10 traded, 2 bought -> 2 - 8 = -6
  assert.deepEqual(run("vol_delta", {}, [bar(60, 10, 7), bar(120, 10, 2), bar(180, 5, null)]).map((o) => o.delta), [4, -6, null]);
});

test("CVD adds the deltas up, restarting each session when asked", () => {
  const day = 86400;
  const bars = [bar(day - 60, 10, 7), bar(day, 10, 2), bar(day + 60, 4, 4)];
  assert.deepEqual(run("cvd", {}, bars).map((o) => o.cvd), [4, -2, 2]);
  assert.deepEqual(run("cvd", { anchor: "1d" }, bars).map((o) => o.cvd), [4, -6, -2]);
  const def = getIndicator("cvd"), c = def.create(defaultParams(def));
  c.push(bars[0]);
  assert.equal(c.peek(bars[1]).cvd, -2);
  assert.equal(c.peek(bars[1]).cvd, -2);   // peeking twice changes nothing
});
