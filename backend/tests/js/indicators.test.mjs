// Tests for the indicator library in static/indicators/.
// Run from the repo root with:  node --test backend/tests/js/
//
// Expected numbers come from two places, never from the code being tested:
//   * tiny series worked out by hand (the arithmetic is in the comments), and
//   * a second, deliberately naive implementation below that recomputes every value from scratch
//     with the textbook formula (no rolling sums, no push/peek), compared over a long random series.

import { test } from "node:test";
import assert from "node:assert/strict";
import { Sma, Ema, Rma, Wma, RollingStd, Window, source } from "../../src/soba/static/indicators/math.js";
import {
  getIndicator, allIndicators, checkDefinition, validateParams, sanitizeStyle, defaultParams, searchIndicators, blocker,
  defineIndicator,
} from "../../src/soba/static/indicators/catalog.js";
import { createIndicatorEngine } from "../../src/soba/static/indicators/engine.js";
import { createIndicatorState, loadState, STORAGE_KEY, PALETTE } from "../../src/soba/static/indicators/state.js";

const close = (xs) => xs.map((c, i) => ({ time: i + 1, open: c, high: c, low: c, close: c, volume: 1 }));
const near = (a, b, eps = 1e-9) => {
  if (a === null || b === null) return assert.equal(a, b);
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} != ${b}`);
};
const pushAll = (block, xs) => xs.map((x) => block.push(x));
const run = (id, params, bars) => {
  const def = getIndicator(id);
  const calc = def.create({ ...defaultParams(def), ...params });
  return bars.map((b) => calc.push(b));
};

// Deterministic random walk with real-looking OHLC (seeded, so failures are reproducible).
function walk(n, seed = 7) {
  let s = seed, p = 100;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = p; p = Math.max(1, p + (rnd() - 0.5) * 2);
    const h = Math.max(o, p) + rnd(), l = Math.min(o, p) - rnd();
    out.push({ time: (i + 1) * 60, open: o, high: h, low: l, close: p, volume: Math.floor(rnd() * 100) });
  }
  return out;
}

// ---- naive reference implementations ---------------------------------------------------------
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const refSma = (xs, n) => xs.map((_, i) => (i + 1 < n ? null : mean(xs.slice(i + 1 - n, i + 1))));
function refEma(xs, n, alpha = 2 / (n + 1)) {
  const out = []; let v = null;
  xs.forEach((x, i) => {
    if (x === null) { out.push(null); return; }
    const seen = xs.slice(0, i + 1).filter((y) => y !== null);
    if (seen.length < n) out.push(null);
    else if (seen.length === n) out.push((v = mean(seen)));
    else out.push((v = alpha * x + (1 - alpha) * v));
  });
  return out;
}
const refWma = (xs, n) => xs.map((_, i) => {
  if (i + 1 < n) return null;
  let s = 0; for (let k = 0; k < n; k++) s += (k + 1) * xs[i + 1 - n + k];
  return s / (n * (n + 1) / 2);
});
const refStd = (xs, n) => xs.map((_, i) => {
  if (i + 1 < n) return null;
  const w = xs.slice(i + 1 - n, i + 1), m = mean(w);
  return Math.sqrt(mean(w.map((x) => (x - m) ** 2)));
});
function refRsi(xs, n) {
  const up = [null], dn = [null];
  for (let i = 1; i < xs.length; i++) { const c = xs[i] - xs[i - 1]; up.push(Math.max(c, 0)); dn.push(Math.max(-c, 0)); }
  const au = refEma(up, n, 1 / n), ad = refEma(dn, n, 1 / n);
  return xs.map((_, i) => {
    if (au[i] === null) return null;
    if (ad[i] === 0) return au[i] === 0 ? 50 : 100;
    return 100 - 100 / (1 + au[i] / ad[i]);
  });
}

// ---- math blocks: hand-worked examples ---------------------------------------------------------
test("SMA of 1..5 with length 3 is null, null, 2, 3, 4", () => {
  assert.deepEqual(pushAll(new Sma(3), [1, 2, 3, 4, 5]), [null, null, 2, 3, 4]);
});

test("EMA length 3 starts at the SMA of the first 3 values, then alpha = 0.5", () => {
  // seed (1+2+3)/3 = 2; then 0.5*4 + 0.5*2 = 3; then 0.5*5 + 0.5*3 = 4
  assert.deepEqual(pushAll(new Ema(3), [1, 2, 3, 4, 5]), [null, null, 2, 3, 4]);
});

test("Wilder RMA length 2 uses alpha 1/2 after an SMA seed", () => {
  // seed (4+2)/2 = 3; then 0.5*8 + 0.5*3 = 5.5
  assert.deepEqual(pushAll(new Rma(2), [4, 2, 8]), [null, 3, 5.5]);
});

test("WMA length 3 weights the newest value 3, then 2, then 1", () => {
  // (1*1 + 2*2 + 3*3)/6 = 14/6 ; (1*2 + 2*3 + 3*4)/6 = 20/6
  const v = pushAll(new Wma(3), [1, 2, 3, 4]);
  assert.equal(v[1], null); near(v[2], 14 / 6); near(v[3], 20 / 6);
});

test("rolling standard deviation is the population one (divides by n)", () => {
  // window [1,2,3]: mean 2, squared deviations 1+0+1 = 2, /3, sqrt
  near(pushAll(new RollingStd(3), [1, 2, 3])[2], Math.sqrt(2 / 3));
  assert.equal(new RollingStd(3).value(), null);
});

test("window keeps the last n values in order", () => {
  const w = new Window(3);
  [1, 2, 3, 4].forEach((x) => w.push(x));
  assert.deepEqual([w.at(0), w.at(1), w.at(2)], [2, 3, 4]);
  assert.equal(w.last(), 4);
});

test("price sources", () => {
  const b = { open: 1, high: 4, low: 0, close: 3 };
  assert.deepEqual(["open", "high", "low", "close", "hl2", "hlc3", "ohlc4"].map((s) => source(b, s)), [1, 4, 0, 3, 2, 7 / 3, 2]);
});

// ---- math blocks: against the naive references on 600 random values ------------------------------
const xs = walk(600).map((b) => b.close);
for (const n of [1, 2, 14, 50]) {
  test(`SMA/EMA/WMA/stdev length ${n} match the textbook formulas`, () => {
    const pairs = [[new Sma(n), refSma(xs, n)], [new Ema(n), refEma(xs, n)], [new Wma(n), refWma(xs, n)], [new RollingStd(n), refStd(xs, n)]];
    for (const [block, ref] of pairs) pushAll(block, xs).forEach((v, i) => near(v, ref[i], 1e-8));
  });
}

test("peek(x) equals what push(x) would return, and changes nothing", () => {
  for (const make of [() => new Sma(5), () => new Ema(5), () => new Rma(5), () => new Wma(5), () => new RollingStd(5)]) {
    const a = make(), b = make();
    xs.slice(0, 40).forEach((x) => {
      const p1 = a.peek(x + 0.3), p2 = a.peek(x + 0.3);   // peeking twice must not change anything
      assert.equal(p1, p2);
      near(p1, b.peek(x + 0.3));
      a.push(x); b.push(x);
    });
  }
});

// ---- indicators -------------------------------------------------------------------------------
test("RSI on a hand-worked series (length 2)", () => {
  // changes +1 +1 -1 +1 +1. Seed: avg up 1, avg down 0 -> 100. Then up .5, down .5 -> 50;
  // up .75, down .25 -> 100 - 100/4 = 75; up .875, down .125 -> 100 - 100/8 = 87.5
  const v = run("rsi", { length: 2 }, close([1, 2, 3, 2, 3, 4])).map((o) => o.rsi);
  assert.deepEqual(v, [null, null, 100, 50, 75, 87.5]);
});

test("RSI matches the textbook Wilder formula on a long series, and a flat market reads 50", () => {
  const ref = refRsi(xs, 14);
  run("rsi", { length: 14 }, close(xs)).forEach((o, i) => near(o.rsi, ref[i], 1e-8));
  assert.deepEqual(run("rsi", { length: 3 }, close([5, 5, 5, 5, 5])).map((o) => o.rsi), [null, null, null, 50, 50]);
});

test("MACD = EMA fast - EMA slow, signal = EMA of MACD, histogram = difference", () => {
  const f = refEma(xs, 12), s = refEma(xs, 26);
  const macd = xs.map((_, i) => (f[i] === null || s[i] === null ? null : f[i] - s[i]));
  const sig = refEma(macd, 9);
  const out = run("macd", {}, close(xs));
  out.forEach((o, i) => {
    near(o.macd, macd[i], 1e-8); near(o.signal, sig[i], 1e-8);
    near(o.hist, sig[i] === null ? null : macd[i] - sig[i], 1e-8);
  });
  assert.equal(out[24].macd, null); assert.notEqual(out[25].macd, null);       // slow EMA needs 26
  assert.equal(out[32].signal, null); assert.notEqual(out[33].signal, null);   // + 9 - 1 more
  assert.equal(getIndicator("macd").warmup({ slow: 26, signal: 9 }), 34);
});

test("Bollinger Bands: SMA basis +/- 2 population standard deviations", () => {
  const out = run("bb", { length: 3 }, close([1, 2, 3]));
  const sd = Math.sqrt(2 / 3);
  near(out[2].basis, 2); near(out[2].upper, 2 + 2 * sd); near(out[2].lower, 2 - 2 * sd);
  assert.deepEqual(out[1], { basis: null, upper: null, lower: null });
  // constant prices: bands collapse onto the basis
  assert.deepEqual(run("bb", { length: 3 }, close([4, 4, 4]))[2], { basis: 4, upper: 4, lower: 4 });
});

test("every indicator: forming-candle value equals the value once that candle closes", () => {
  const bars = walk(300);
  for (const def of allIndicators()) {
    const a = def.create(defaultParams(def), { barSeconds: 60 }), b = def.create(defaultParams(def), { barSeconds: 60 });
    for (const bar of bars) {
      const provisional = a.peek(bar);
      assert.deepEqual(provisional, a.peek(bar), def.id);      // peeking is side-effect free
      const final = a.push(bar);
      for (const k of Object.keys(final)) near(provisional[k], final[k], 1e-12);
      b.push(bar);
    }
  }
});

test("every indicator survives empty input, a single candle and huge price jumps", () => {
  for (const def of allIndicators()) {
    const calc = def.create(defaultParams(def));
    const one = calc.push({ time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 });
    for (const v of Object.values(one)) assert.ok(v === null || Number.isFinite(v), def.id);
    for (let i = 2; i < 80; i++) {
      const p = i % 2 ? 1e9 : 1e-3;
      const out = calc.push({ time: i, open: p, high: p, low: p, close: p, volume: 0 });
      for (const v of Object.values(out)) assert.ok(v === null || Number.isFinite(v), `${def.id} gave ${v}`);
    }
  }
});

// ---- registry -----------------------------------------------------------------------------------
test("every definition is complete and has the fields the library needs", () => {
  assert.ok(allIndicators().length >= 6);
  for (const def of allIndicators()) {
    assert.deepEqual(checkDefinition(def), [], def.id);
    assert.ok(def.warmup(defaultParams(def)) >= 1);
    assert.equal(blocker(def), null);
  }
});

test("broken or duplicate definitions are refused", () => {
  assert.throws(() => defineIndicator({ id: "Bad Id" }));
  assert.throws(() => defineIndicator({ ...getIndicator("sma") }), /duplicate/);
});

test("an indicator needing data the market doesn't send is reported with its reason", () => {
  assert.equal(blocker({ needs: ["ohlc", "buyVolume"] }), null);                 // candles carry buy volume now
  assert.match(blocker({ needs: ["ohlc", "bookDepth"] }), /bookDepth/);
});

test("settings are validated: types, ranges, choices and cross-field rules", () => {
  const macd = getIndicator("macd");
  assert.deepEqual(validateParams(macd, {}).errors, {});
  assert.equal(validateParams(macd, { fast: "abc" }).errors.fast, "Enter a number");
  assert.equal(validateParams(macd, { fast: 2.5 }).errors.fast, "Enter a whole number");
  assert.equal(validateParams(macd, { fast: 0 }).errors.fast, "At least 1");
  assert.equal(validateParams(macd, { source: "volume" }).errors.source, "Unknown source");
  assert.match(validateParams(macd, { fast: 30, slow: 26 }).errors._, /shorter/);
  assert.equal(validateParams(macd, { fast: "8" }).params.fast, 8);
  assert.equal(validateParams(getIndicator("bb"), { mult: 2.5 }).params.mult, 2.5);
});

test("saved styles are cleaned: bad colors, widths and styles fall back to defaults", () => {
  const st = sanitizeStyle(getIndicator("sma"), { ma: { color: "red; x", lineWidth: 9, lineStyle: 2, visible: false }, junk: {} });
  assert.deepEqual(st, { ma: { color: "#ff7a1a", negColor: "#ff7a1a", lineWidth: 2, lineStyle: 2, visible: false } });
});

test("search ranks the exact abbreviation first and finds words anywhere", () => {
  assert.equal(searchIndicators("rsi")[0].id, "rsi");
  assert.equal(searchIndicators("ema")[0].id, "ema");
  const ma = searchIndicators("moving average").map((d) => d.id);
  for (const id of ["sma", "ema", "wma", "dema", "tema", "hma", "smma", "vwma", "macd"]) assert.ok(ma.includes(id), id);
  assert.deepEqual(searchIndicators("zzzz"), []);
  assert.equal(searchIndicators("").length, allIndicators().length);
  assert.ok(searchIndicators("volatility").some((d) => d.id === "bb"));
});

// ---- engine: history vs live, duplicates, order ---------------------------------------------------
const raw = (b) => ({ t: b.time * 1000, o: String(b.open), h: String(b.high), l: String(b.low), c: String(b.close), v: b.volume });

test("live updates give exactly the values a fresh load computes from the same candles", () => {
  const bars = walk(400);
  const ema = getIndicator("ema"), macd = getIndicator("macd");
  const live = createIndicatorEngine();
  live.setSnapshot(bars.slice(0, 100).map(raw), null);
  const r1 = live.acquire(ema, defaultParams(ema)), r2 = live.acquire(macd, defaultParams(macd));
  for (const b of bars.slice(100)) {
    live.onCandle(raw({ ...b, close: b.open }), false);   // a tick while forming
    live.onCandle(raw(b), true);                          // the close
  }
  const fresh = createIndicatorEngine();
  fresh.setSnapshot(bars.map(raw), null);
  const f1 = fresh.acquire(ema, defaultParams(ema)), f2 = fresh.acquire(macd, defaultParams(macd));
  assert.deepEqual(r1.values, f1.values);
  assert.deepEqual(r2.values, f2.values);
});

test("the forming candle gets a provisional value; closed values don't move", () => {
  const e = createIndicatorEngine();
  e.setSnapshot(close([1, 2, 3]).map(raw), null);
  const r = e.acquire(getIndicator("sma"), { length: 3, source: "close" });
  assert.deepEqual(r.values.map((v) => v.ma), [null, null, 2]);
  e.onCandle(raw({ time: 4, open: 6, high: 6, low: 6, close: 6, volume: 1 }), false);
  assert.equal(r.forming.ma, (2 + 3 + 6) / 3);
  e.onCandle(raw({ time: 4, open: 6, high: 9, low: 6, close: 9, volume: 1 }), false);
  assert.equal(r.forming.ma, (2 + 3 + 9) / 3);
  assert.equal(r.values.length, 3);
  e.onCandle(raw({ time: 4, open: 6, high: 9, low: 6, close: 4, volume: 1 }), true);
  assert.equal(r.forming, null);
  assert.equal(r.values[3].ma, 3);
});

test("duplicate, stale and out-of-order candles are ignored; a missed close is recovered", () => {
  const e = createIndicatorEngine();
  e.setSnapshot([...close([1, 2, 3]), ...close([1, 2, 3])].map(raw), null);   // duplicate times
  assert.equal(e.candles.length, 3);
  const r = e.acquire(getIndicator("sma"), { length: 2, source: "close" });
  assert.equal(e.onCandle(raw({ time: 2, open: 9, high: 9, low: 9, close: 9, volume: 1 }), true), false);
  e.onCandle(raw({ time: 5, open: 5, high: 5, low: 5, close: 5, volume: 1 }), false);
  assert.equal(e.onCandle(raw({ time: 4, open: 4, high: 4, low: 4, close: 4, volume: 1 }), false), false);
  // the time-5 candle never got its "final" message, but time 6 arrives: 5 is closed now
  e.onCandle(raw({ time: 6, open: 6, high: 6, low: 6, close: 6, volume: 1 }), false);
  assert.deepEqual(e.candles.map((c) => c.time), [1, 2, 3, 5]);
  assert.equal(r.values[3].ma, 4);
  assert.equal(r.forming.ma, 5.5);
});

test("an empty snapshot and a resubscribe (new snapshot) reset everything cleanly", () => {
  const e = createIndicatorEngine();
  e.setSnapshot([], null);
  const r = e.acquire(getIndicator("rsi"), defaultParams(getIndicator("rsi")));
  assert.deepEqual(r.values, []);
  assert.equal(r.forming, null);
  e.setSnapshot(close([1, 2, 3]).map(raw), raw({ time: 4, open: 1, high: 1, low: 1, close: 1, volume: 0 }));
  assert.equal(r.values.length, 3);
  assert.ok(r.forming);
});

test("identical settings share one computation; release frees it", () => {
  const e = createIndicatorEngine();
  const def = getIndicator("ema");
  const a = e.acquire(def, { length: 20, source: "close" }), b = e.acquire(def, { length: 20, source: "close" });
  const c = e.acquire(def, { length: 50, source: "close" });
  assert.equal(a, b); assert.notEqual(a, c); assert.equal(e.runCount, 2);
  e.release(a); assert.equal(e.runCount, 2);
  e.release(b); assert.equal(e.runCount, 1);
});

// ---- state ----------------------------------------------------------------------------------------
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };

test("many instances of one indicator are independent, each with its own id, color and settings", () => {
  const st = createIndicatorState(memoryStorage());
  const ids = [9, 20, 50, 200].map((n) => { const i = st.add("ema"); st.update(i.uid, { params: { length: n } }); return i.uid; });
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(st.instances.map((i) => i.params.length), [9, 20, 50, 200]);
  assert.deepEqual(st.instances.map((i) => i.style.ma.color), PALETTE.slice(0, 4));
  st.remove(ids[1]);
  assert.deepEqual(st.instances.map((i) => i.params.length), [9, 50, 200]);
});

test("pane indicators get their own pane; empty panes disappear; panes reorder", () => {
  const st = createIndicatorState(memoryStorage());
  const rsi = st.add("rsi"), macd = st.add("macd"), sma = st.add("sma");
  assert.equal(sma.pane, "main");
  assert.deepEqual(st.panes.map((p) => p.id), [rsi.pane, macd.pane]);
  assert.ok(st.movePane(macd.pane, -1));
  assert.deepEqual(st.panes.map((p) => p.id), [macd.pane, rsi.pane]);
  st.remove(rsi.uid);
  assert.deepEqual(st.panes.map((p) => p.id), [macd.pane]);
});

test("instances only move to panes with the same kind of scale", () => {
  const st = createIndicatorState(memoryStorage());
  const r1 = st.add("rsi"), r2 = st.add("rsi"), macd = st.add("macd"), sma = st.add("sma");
  assert.deepEqual(st.moveTargets(r2.uid), [r1.pane]);           // same 0..100 scale; already alone so no "new"
  assert.ok(st.moveToPane(r2.uid, r1.pane));
  assert.equal(st.panes.length, 2);                                // r2's old pane went away
  assert.ok(!st.moveToPane(macd.uid, r1.pane));                    // MACD can't share RSI's 0..100 scale
  assert.ok(!st.moveToPane(macd.uid, "main"));
  assert.deepEqual(st.moveTargets(r1.uid), ["new"]);
  assert.ok(st.moveToPane(sma.uid, "new"));                        // an overlay may get its own pane...
  assert.ok(st.moveToPane(sma.uid, "main"));                       // ...and come back
});

test("invalid settings are refused and nothing changes", () => {
  const st = createIndicatorState(memoryStorage());
  const m = st.add("macd");
  const r = st.update(m.uid, { params: { fast: 40, slow: 26 } });
  assert.equal(r.ok, false);
  assert.equal(st.instance(m.uid).params.fast, 12);
});

test("everything is saved and comes back after a reload; favorites and recents too", () => {
  const storage = memoryStorage();
  const st = createIndicatorState(storage);
  const e = st.add("ema"); st.update(e.uid, { params: { length: 9 }, timeframes: ["5m"] });
  st.add("rsi"); st.toggleFavorite("rsi"); st.setVisible(e.uid, false);
  const again = createIndicatorState(storage);
  assert.deepEqual(again.instances, st.instances);
  assert.deepEqual(again.panes, st.panes);
  assert.deepEqual(again.favorites, ["rsi"]);
  assert.deepEqual(again.recents, ["rsi", "ema"]);
  assert.ok(again.showsOn(again.instances[0], "5m"));
  assert.ok(!again.showsOn(again.instances[0], "1m"));
  // a new instance after reload never reuses an old id
  assert.ok(!again.instances.some((i) => i.uid === again.add("sma").uid && i !== again.instances.at(-1)));
});

test("broken saved data is repaired instead of breaking the page", () => {
  assert.deepEqual(loadState("not json").instances, []);
  assert.deepEqual(loadState(JSON.stringify({ version: 99 })).instances, []);
  const s = loadState(JSON.stringify({
    version: 1,
    favorites: ["rsi", "nope", "rsi"],
    panes: [{ id: "p1", factor: -3 }],
    instances: [
      { uid: "i1", id: "ema", params: { length: -5 }, pane: "main" },
      { uid: "i2", id: "unknown" },
      { uid: "i3", id: "rsi", pane: "p9" },        // its pane doesn't exist: gets a new one
      { uid: "i4", id: "rsi", pane: "p1" },
      { uid: "i5", id: "macd", pane: "p1" },       // can't share p1 with RSI: split out
      { uid: "i1", id: "sma" },                    // duplicate uid
    ],
  }));
  assert.deepEqual(s.favorites, ["rsi"]);
  assert.deepEqual(s.instances.map((i) => i.uid), ["i1", "i3", "i4", "i5"]);
  assert.equal(s.instances[0].params.length, 20);
  assert.equal(s.panes.find((p) => p.id === "p1").factor, 1);
  const paneOf = (uid) => s.instances.find((i) => i.uid === uid).pane;
  assert.notEqual(paneOf("i3"), "p9");
  assert.notEqual(paneOf("i5"), paneOf("i4"));
  assert.equal(new Set(s.panes.map((p) => p.id)).size, s.panes.length);
});

test("templates save the layout and re-apply it with fresh instance ids", () => {
  const st = createIndicatorState(memoryStorage());
  st.add("ema"); st.add("rsi");
  assert.ok(st.saveTemplate("Momentum setup"));
  assert.ok(!st.saveTemplate(""));
  st.remove(st.instances[0].uid); st.remove(st.instances[0].uid);
  assert.equal(st.instances.length, 0);
  assert.ok(st.applyTemplate("Momentum setup"));
  assert.deepEqual(st.instances.map((i) => i.id), ["ema", "rsi"]);
  assert.equal(st.panes.length, 1);
  assert.equal(new Set(st.instances.map((i) => i.uid)).size, 2);
  assert.ok(st.instances.every((i) => Number(i.uid.slice(1)) >= 3));
});

test("storage that throws (private mode, full) doesn't break anything", () => {
  const bad = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } };
  const st = createIndicatorState(bad);
  assert.ok(st.add("sma"));
  assert.equal(STORAGE_KEY, "soba.indicators.v1");
});
