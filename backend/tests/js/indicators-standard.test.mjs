// Tests for the stage 2 indicators (trend, momentum, volatility, volume).
// Run from the repo root with:  node --test backend/tests/js/*.test.mjs
//
// As in indicators.test.mjs, expected values come from hand-worked examples or from naive
// reference formulas written here from the textbook definitions (whole-window recomputation, no
// rolling state), never from the code under test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { getIndicator, defaultParams, allIndicators, CATEGORIES } from "../../src/soba/static/indicators/catalog.js";
import { Extreme, Lag, RollingSum, LinReg, linreg, trueRange } from "../../src/soba/static/indicators/math.js";
import { anchorStart } from "../../src/soba/static/indicators/volume.js";

const near = (a, b, eps = 1e-8, msg = "") => {
  if (a === null || b === null || a === undefined || b === undefined) return assert.equal(a ?? null, b ?? null, msg);
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${msg} ${a} != ${b}`);
};
const run = (id, params, bars, ctx = { barSeconds: 60 }) => {
  const def = getIndicator(id);
  const calc = def.create({ ...defaultParams(def), ...params }, ctx);
  return bars.map((b) => calc.push(b));
};
const col = (rows, k) => rows.map((r) => r[k]);
const bar = (time, open, high, low, close, volume = 10) => ({ time, open, high, low, close, volume });

function walk(n, seed = 11) {
  let s = seed, p = 100;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = p; p = Math.max(1, p + (rnd() - 0.5) * 2);
    out.push(bar((i + 1) * 60, o, Math.max(o, p) + rnd(), Math.min(o, p) - rnd(), p, Math.floor(rnd() * 100)));
  }
  return out;
}
const B = walk(400);

// ---- naive references ------------------------------------------------------------------------
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const win = (arr, i, n) => (i + 1 < n ? null : arr.slice(i + 1 - n, i + 1));
function ema(xs, n, alpha = 2 / (n + 1)) {
  const out = []; let v = null, seen = [];
  for (const x of xs) {
    if (x === null) { out.push(null); continue; }
    seen.push(x);
    if (seen.length < n) out.push(null);
    else if (seen.length === n) out.push((v = mean(seen)));
    else out.push((v = alpha * x + (1 - alpha) * v));
  }
  return out;
}
const sma = (xs, n) => xs.map((_, i) => { const w = win(xs, i, n); return w && !w.includes(null) ? mean(w) : null; });
const wma = (xs, n) => xs.map((_, i) => { const w = win(xs, i, n); return w && !w.includes(null) ? w.reduce((s, x, k) => s + (k + 1) * x, 0) / (n * (n + 1) / 2) : null; });
const tr = (bars) => bars.map((b, i) => (i ? Math.max(b.high, bars[i - 1].close) - Math.min(b.low, bars[i - 1].close) : b.high - b.low));
const hh = (bars, i, n) => (i + 1 < n ? null : Math.max(...bars.slice(i + 1 - n, i + 1).map((b) => b.high)));
const ll = (bars, i, n) => (i + 1 < n ? null : Math.min(...bars.slice(i + 1 - n, i + 1).map((b) => b.low)));
const closes = B.map((b) => b.close);

// ---- math blocks ---------------------------------------------------------------------------------
test("Extreme finds the highest value and how long ago it was (latest wins ties)", () => {
  const e = new Extreme(3, "max");
  assert.deepEqual([1, 5, 2, 5].map((x) => e.push(x)), [null, null, { value: 5, ago: 1 }, { value: 5, ago: 0 }]);
  assert.deepEqual(e.peek(1), { value: 5, ago: 1 });
  assert.deepEqual(new Extreme(2, "min").push(4), null);
});

test("Lag returns the value n candles ago; RollingSum adds the last n", () => {
  const l = new Lag(2);
  assert.deepEqual([1, 2, 3, 4].map((x) => l.push(x)), [null, null, 1, 2]);
  const s = new RollingSum(3);
  assert.deepEqual([1, 2, 3, 4].map((x) => s.push(x)), [null, null, 6, 9]);
});

test("linear regression: a perfect line is fitted exactly; noise gives residual deviation", () => {
  const r = linreg([1, 3, 5, 7]);                         // y = 2x + 1
  near(r.end, 7); near(r.slope, 2); near(r.std, 0);
  // y = [0, 2, 0, 2]: slope 0.4, intercept 0.4, fitted [0.4, 0.8, 1.2, 1.6]; residuals -.4 1.2 -1.2 .4
  const q = linreg([0, 2, 0, 2]);
  near(q.end, 1.6); near(q.std, Math.sqrt((0.16 + 1.44 + 1.44 + 0.16) / 4));
  assert.deepEqual(new LinReg(3).push(1), null);
});

test("true range includes gaps from the previous close", () => {
  assert.equal(trueRange(bar(1, 10, 12, 9, 11), null), 3);
  assert.equal(trueRange(bar(1, 15, 16, 14, 15), 10), 6);       // gap up: 16 - 10
  assert.equal(trueRange(bar(1, 5, 6, 4, 5), 10), 6);           // gap down: 10 - 4
});

// ---- trend ---------------------------------------------------------------------------------------
test("DEMA, TEMA, HMA and SMMA match their textbook formulas", () => {
  const e1 = ema(closes, 9), e2 = ema(e1, 9), e3 = ema(e2, 9);
  run("dema", {}, B).forEach((o, i) => near(o.ma, e2[i] === null ? null : 2 * e1[i] - e2[i], 1e-8, `dema ${i}`));
  run("tema", {}, B).forEach((o, i) => near(o.ma, e3[i] === null ? null : 3 * e1[i] - 3 * e2[i] + e3[i], 1e-8, `tema ${i}`));
  const half = wma(closes, 4), full = wma(closes, 9);
  const raw = closes.map((_, i) => (full[i] === null ? null : 2 * half[i] - full[i]));
  const hma = wma(raw, 3);
  run("hma", {}, B).forEach((o, i) => near(o.ma, hma[i], 1e-8, `hma ${i}`));
  const smma = ema(closes, 7, 1 / 7);
  run("smma", {}, B).forEach((o, i) => near(o.ma, smma[i], 1e-8, `smma ${i}`));
});

test("VWMA weights by volume and is undefined when there was no volume", () => {
  const bars = [bar(1, 1, 1, 1, 10, 1), bar(2, 1, 1, 1, 20, 3)];
  assert.equal(run("vwma", { length: 2 }, bars)[1].ma, (10 * 1 + 20 * 3) / 4);
  assert.equal(run("vwma", { length: 2 }, bars.map((b) => ({ ...b, volume: 0 })))[1].ma, null);
});

test("Supertrend: follows below price in an up move and flips when a close breaks the band", () => {
  // Range 2 every candle so ATR(1) = true range. Up move, then a crash.
  const bars = [bar(1, 10, 11, 9, 10), bar(2, 10, 12, 10, 11), bar(3, 11, 13, 11, 12), bar(4, 12, 14, 12, 13), bar(5, 13, 13, 5, 6)];
  const out = run("supertrend", { atrLength: 1, factor: 1 }, bars);
  // lower band = HL2 - ATR: candle 1: 10 - 2 = 8; candle 2: 11 - 2 = 9; candle 3: 10; candle 4: 11
  assert.deepEqual(col(out, "up").slice(0, 4), [8, 9, 10, 11]);
  // candle 5 closes at 6 < previous lower band 11: trend turns down. Its upper band would be
  // HL2 9 + TR 8 = 17, but the upper band can only fall while closes stay under it: candle 4's
  // upper band was 13 + 2 = 15 and its close 13 was below it, so the band stays at 15.
  assert.deepEqual(out[4], { up: null, down: 15 });
});

test("Parabolic SAR: hand-worked up trend with acceleration, then a reversal", () => {
  const bars = [bar(1, 10, 11, 9, 10), bar(2, 10, 12, 10, 11), bar(3, 11, 13, 11, 12), bar(4, 12, 14, 12, 13), bar(5, 13, 13, 8, 9)];
  const out = col(run("psar", {}, bars), "sar");
  // after candle 2: up trend (11 >= 10), SAR = min(9, 10) = 9, EP = 12, AF .02
  // candle 3 shows 9. New high 13 -> EP 13, AF .04; SAR = 9 + .04 x 4 = 9.16, capped by lows 11, 10 -> 9.16
  // candle 4 shows 9.16. New high 14 -> AF .06; SAR = 9.16 + .06 x (14 - 9.16) = 9.4504
  // candle 5 shows 9.4504; its low 8 is below: reversal (the next SAR is the old EP 14)
  assert.equal(out[0], null); assert.equal(out[1], null);
  near(out[2], 9); near(out[3], 9.16); near(out[4], 9.4504);
  // the dot for a candle never depends on that candle: peek with any prices gives the same value
  const def = getIndicator("psar"), c = def.create(defaultParams(def));
  bars.slice(0, 4).forEach((b) => c.push(b));
  near(c.peek(bar(5, 1, 100, 1, 50)).sar, 9.4504);
});

test("Ichimoku: midpoints of the high/low ranges; spans are shifted for drawing only", () => {
  const out = run("ichimoku", {}, B);
  const i = 200, mid = (n) => (hh(B, i, n) + ll(B, i, n)) / 2;
  near(out[i].conv, mid(9)); near(out[i].base, mid(26)); near(out[i].b, mid(52));
  near(out[i].a, (mid(9) + mid(26)) / 2); near(out[i].lag, B[i].close);
  const def = getIndicator("ichimoku"), p = defaultParams(def);
  const shifts = Object.fromEntries(def.outputs.map((o) => [o.key, o.shift ? o.shift(p) : 0]));
  assert.deepEqual(shifts, { conv: 0, base: 0, lag: -25, a: 25, b: 25 });
});

test("ADX / DMI match Wilder's formulas computed from scratch", () => {
  const up = [null], dn = [null], t = tr(B);
  for (let i = 1; i < B.length; i++) {
    const u = B[i].high - B[i - 1].high, d = B[i - 1].low - B[i].low;
    up.push(u > d && u > 0 ? u : 0); dn.push(d > u && d > 0 ? d : 0);
  }
  const trs = ema([null, ...t.slice(1)], 14, 1 / 14), pu = ema(up, 14, 1 / 14), pd = ema(dn, 14, 1 / 14);
  const plus = trs.map((x, i) => (x === null ? null : (100 * pu[i]) / x)), minus = trs.map((x, i) => (x === null ? null : (100 * pd[i]) / x));
  const dx = plus.map((p, i) => (p === null ? null : (100 * Math.abs(p - minus[i])) / (p + minus[i])));
  const adx = ema(dx, 14, 1 / 14);
  const out = run("dmi", {}, B);
  out.forEach((o, i) => { near(o.plus, plus[i], 1e-8, `+di ${i}`); near(o.minus, minus[i], 1e-8); near(o.adx, adx[i], 1e-8, `adx ${i}`); });
  assert.deepEqual(col(run("adx", {}, B), "adx"), col(out, "adx"));
});

test("Aroon: 100 on a new high, falling by 100/N per candle after it", () => {
  const bars = [10, 11, 12, 11, 10, 9].map((c, i) => bar(i + 1, c, c, c, c));
  const out = run("aroon", { length: 4 }, bars);
  // window of 5 candles: at candle 5 the high (12) was 2 candles ago -> 100 x (4-2)/4 = 50; low 10 is now -> 100
  assert.deepEqual(out[4], { up: 50, down: 100 });
  assert.deepEqual(out[5], { up: 25, down: 100 });
  assert.deepEqual(out[3], { up: null, down: null });
});

test("Linear regression channel: middle is the fitted line's end, bands +/- deviations", () => {
  const bars = [1, 3, 5, 7].map((c, i) => bar(i + 1, c, c, c, c));
  assert.deepEqual(run("linreg", { length: 4, dev: 2 }, bars)[3], { mid: 7, upper: 7, lower: 7 });
});

// ---- momentum ------------------------------------------------------------------------------------
test("Stochastic %K/%D, Williams %R, and flat ranges", () => {
  const out = run("stoch", { length: 14, smoothK: 3, smoothD: 3 }, B);
  const raw = B.map((b, i) => (i < 13 ? null : (100 * (b.close - ll(B, i, 14))) / (hh(B, i, 14) - ll(B, i, 14))));
  const k = sma(raw, 3), d = sma(k, 3);
  out.forEach((o, i) => { near(o.k, k[i], 1e-8, `k ${i}`); near(o.d, d[i], 1e-8, `d ${i}`); });
  run("willr", {}, B).forEach((o, i) => near(o.r, raw[i] === null ? null : raw[i] - 100, 1e-8));
  const flat = Array.from({ length: 5 }, (_, i) => bar(i + 1, 5, 5, 5, 5));
  assert.equal(run("stoch", { length: 3 }, flat)[4].k, 50);
  assert.equal(run("willr", { length: 3 }, flat)[4].r, -50);
});

test("CCI uses mean absolute deviation, and 0 when there is none", () => {
  const tp = B.map((b) => (b.high + b.low + b.close) / 3);
  run("cci", {}, B).forEach((o, i) => {
    const w = win(tp, i, 20);
    if (!w) return assert.equal(o.cci, null);
    const m = mean(w), md = mean(w.map((x) => Math.abs(x - m)));
    near(o.cci, (tp[i] - m) / (0.015 * md), 1e-8, `cci ${i}`);
  });
  // hand example: typical prices 1, 2, 3 -> mean 2, mean deviation 2/3, CCI = (3 - 2) / (0.015 x 2/3) = 100
  near(run("cci", { length: 3 }, [1, 2, 3].map((c, i) => bar(i + 1, c, c, c, c)))[2].cci, 100);
  assert.equal(run("cci", { length: 3 }, [4, 4, 4].map((c, i) => bar(i + 1, c, c, c, c)))[2].cci, 0);
});

test("ROC and Momentum compare with N candles ago; ROC is undefined from 0", () => {
  const bars = [10, 11, 12, 15].map((c, i) => bar(i + 1, c, c, c, c));
  assert.deepEqual(col(run("roc", { length: 2 }, bars), "roc"), [null, null, 20, 100 * 4 / 11]);
  assert.deepEqual(col(run("mom", { length: 2 }, bars), "mom"), [null, null, 2, 4]);
  assert.equal(run("roc", { length: 1 }, [0, 5].map((c, i) => bar(i + 1, c, c, c, c)))[1].roc, null);
});

test("Awesome Oscillator = SMA5 - SMA34 of HL2", () => {
  const hl2 = B.map((b) => (b.high + b.low) / 2), f = sma(hl2, 5), s = sma(hl2, 34);
  run("ao", {}, B).forEach((o, i) => near(o.ao, s[i] === null ? null : f[i] - s[i], 1e-8));
});

test("TSI double smooths price change; Ultimate Oscillator weights 4:2:1", () => {
  const ch = [null, ...closes.slice(1).map((c, i) => c - closes[i])];
  const num = ema(ema(ch, 25), 13), den = ema(ema(ch.map((x) => (x === null ? null : Math.abs(x))), 25), 13);
  run("tsi", {}, B).forEach((o, i) => near(o.tsi, num[i] === null ? null : (100 * num[i]) / den[i], 1e-8, `tsi ${i}`));

  const bp = B.map((b, i) => (i ? b.close - Math.min(b.low, B[i - 1].close) : null));
  const t = B.map((b, i) => (i ? Math.max(b.high, B[i - 1].close) - Math.min(b.low, B[i - 1].close) : null));
  const avg = (i, n) => { const a = win(bp, i, n), b = win(t, i, n); return !a || a.includes(null) ? null : a.reduce((s, x) => s + x, 0) / b.reduce((s, x) => s + x, 0); };
  run("uo", {}, B).forEach((o, i) => {
    const a = avg(i, 7), b = avg(i, 14), c = avg(i, 28);
    near(o.uo, c === null ? null : (100 * (4 * a + 2 * b + c)) / 7, 1e-8, `uo ${i}`);
  });
});

test("MFI: hand-worked, with positive and negative money flow", () => {
  // typical prices 10, 12, 11, 13 with volumes 1, 2, 3, 4 (all candles flat so TP = close)
  const bars = [[10, 1], [12, 2], [11, 3], [13, 4]].map(([c, v], i) => bar(i + 1, c, c, c, c, v));
  // flows: +24 (12x2), -33 (11x3), +52 (13x4). Length 3 over the last 3: pos 76, neg 33
  near(run("mfi", { length: 3 }, bars)[3].mfi, 100 - 100 / (1 + 76 / 33));
  assert.equal(run("mfi", { length: 3 }, bars)[2].mfi, null);
});

test("Stochastic RSI applies the stochastic formula to RSI", () => {
  const out = run("stoch_rsi", { smoothK: 1, smoothD: 1, rsiLength: 14, length: 14 }, B);
  const rsi = col(run("rsi", { length: 14 }, B), "rsi");
  const i = 300, w = rsi.slice(i - 13, i + 1);
  near(out[i].k, (100 * (rsi[i] - Math.min(...w))) / (Math.max(...w) - Math.min(...w)));
});

// ---- volatility ----------------------------------------------------------------------------------
test("ATR with each smoothing, Keltner bands and Donchian channel", () => {
  const t = tr(B);
  near(run("atr", {}, B)[100].atr, ema(t, 14, 1 / 14)[100]);
  near(run("atr", { smoothing: "sma" }, B)[100].atr, sma(t, 14)[100]);
  const kc = run("keltner", {}, B)[150], e = ema(closes, 20)[150], a = ema(t, 10, 1 / 10)[150];
  near(kc.mid, e); near(kc.upper, e + 2 * a); near(kc.lower, e - 2 * a);
  const dc = run("donchian", {}, B)[150];
  assert.deepEqual(dc, { upper: hh(B, 150, 20), basis: (hh(B, 150, 20) + ll(B, 150, 20)) / 2, lower: ll(B, 150, 20) });
  // hand ATR: ranges 2, then a gap candle with TR 6: SMA(2) = 4
  assert.equal(run("atr", { length: 2, smoothing: "sma" }, [bar(1, 10, 11, 9, 10), bar(2, 15, 16, 14, 15)])[1].atr, 4);
});

test("Bollinger %B and Band Width; undefined on zero width", () => {
  const bars = [1, 2, 3].map((c, i) => bar(i + 1, c, c, c, c));
  const sd = Math.sqrt(2 / 3), up = 2 + 2 * sd, lo = 2 - 2 * sd;
  near(run("bbpb", { length: 3 }, bars)[2].pb, (3 - lo) / (up - lo));
  near(run("bbw", { length: 3 }, bars)[2].bbw, (up - lo) / 2);
  const flat = [4, 4, 4].map((c, i) => bar(i + 1, c, c, c, c));
  assert.equal(run("bbpb", { length: 3 }, flat)[2].pb, null);
  assert.equal(run("bbw", { length: 3 }, flat)[2].bbw, 0);
});

test("Historical volatility annualises with simulated candles per year", () => {
  // closes alternate x1.01 / ÷1.01: log returns +r, -r, +r ... sample std over 2 returns = r x sqrt(2)
  const r = Math.log(1.01), c = [100, 101, 100];
  const bars = c.map((x, i) => bar(i + 1, x, x, x, x));
  const out = run("hv", { length: 2 }, bars, { barSeconds: 3600 });
  near(out[2].hv, 100 * r * Math.SQRT2 * Math.sqrt(8760), 1e-9);
  assert.equal(run("hv", { length: 2 }, bars, {})[2].hv, null);        // unknown candle length: no annualising guess
});

test("Choppiness: straight moves read low, flat ranges are undefined", () => {
  // 1, 2, 3 with no wicks: TRs 0 (first candle, range 0), 1, 1 -> sum 2; range 3 - 1 = 2 -> log10(1) = 0
  const up = [1, 2, 3].map((c, i) => bar(i + 1, c, c, c, c));
  near(run("chop", { length: 3 }, up)[2].chop, 0);
  assert.equal(run("chop", { length: 3 }, [5, 5, 5].map((c, i) => bar(i + 1, c, c, c, c)))[2].chop, null);
});

test("ATR trailing stop only tightens while price stays on one side, then flips", () => {
  const bars = [bar(1, 10, 11, 9, 10), bar(2, 10, 12, 10, 11), bar(3, 11, 13, 11, 12), bar(4, 12, 12, 4, 5)];
  const out = run("atr_stop", { atrLength: 1, mult: 1 }, bars);
  // candle 1: ATR 2 -> stop 10 - 2 = 8 (below). candle 2: TR 2 -> max(8, 11 - 2) = 9. candle 3: max(9, 10) = 10.
  assert.deepEqual(col(out, "long").slice(0, 3), [8, 9, 10]);
  // candle 4 closes at 5, below the stop: flips above price at 5 + TR(8) = 13
  assert.deepEqual(out[3], { long: null, short: 13 });
});

// ---- volume --------------------------------------------------------------------------------------
test("OBV, A/D and PVT running totals", () => {
  const bars = [bar(1, 10, 10, 10, 10, 5), bar(2, 10, 12, 10, 12, 3), bar(3, 12, 12, 9, 10, 4), bar(4, 10, 10, 10, 10, 9)];
  assert.deepEqual(col(run("obv", {}, bars), "v"), [0, 3, -1, -1]);
  // A/D multipliers: flat 0; (2 - 0)/2 = 1 -> +3; ((10-9) - (12-10))/3 = -1/3 -> -4/3; flat 0
  near(run("ad", {}, bars)[2].v, 3 - 4 / 3);
  // PVT: 3 x 2/10 = 0.6; 4 x (-2/12) = -2/3
  near(run("pvt", {}, bars)[2].v, 0.6 - 2 / 3);
});

test("Chaikin Money Flow, Volume oscillator and Relative volume", () => {
  const bars = [bar(1, 10, 12, 10, 12, 3), bar(2, 12, 12, 9, 10, 4)];
  // money flow volumes: 1 x 3 = 3 and -1/3 x 4 = -4/3 -> (3 - 4/3) / 7
  near(run("cmf", { length: 2 }, bars)[1].cmf, (3 - 4 / 3) / 7);
  const vols = B.map((b) => b.volume), f = ema(vols, 5), s = ema(vols, 10);
  run("vosc", {}, B).forEach((o, i) => near(o.vo, s[i] === null || s[i] === 0 ? null : (100 * (f[i] - s[i])) / s[i], 1e-8));
  const rv = run("rvol", { length: 2 }, [5, 10, 30, 0].map((v, i) => bar(i + 1, 1, 1, 1, 1, v)));
  assert.deepEqual(col(rv, "rvol"), [null, null, 30 / 7.5, 0]);
});

test("VWAP restarts every session and its bands use volume-weighted deviation", () => {
  const day = 86400;
  const bars = [bar(day - 60, 10, 10, 10, 10, 5), bar(day, 10, 10, 10, 10, 1), bar(day + 60, 20, 20, 20, 20, 3)];
  const out = run("vwap", { source: "close", bands: 1 }, bars);
  assert.equal(out[0].vwap, 10);
  assert.equal(out[1].vwap, 10);                                    // new day: the 5 @ 10 is forgotten
  assert.equal(out[2].vwap, (10 * 1 + 20 * 3) / 4);                 // 17.5
  near(out[2].upper, 17.5 + Math.sqrt((100 + 1200) / 4 - 17.5 ** 2));
  assert.equal(run("vwap", {}, [bar(60, 1, 1, 1, 1, 0)])[0].vwap, null);
});

test("session anchors are fixed slices of simulated UTC (weeks start on Monday)", () => {
  assert.equal(anchorStart(3600 * 5 + 10, "4h"), 3600 * 4);
  assert.equal(anchorStart(86400 * 4 + 5, "1w"), 86400 * 4);       // 1970-01-05 was a Monday
  assert.equal(anchorStart(86400 * 10, "1w"), 86400 * 4);
});

test("Volume pane shows each candle's own simulated volume and its average", () => {
  const out = run("volume", { maLength: 2 }, [3, 5].map((v, i) => bar(i + 1, 1, 1, 1, 1, v)));
  assert.deepEqual(out, [{ vol: 3, ma: null }, { vol: 5, ma: 4 }]);
});

// ---- the whole catalogue --------------------------------------------------------------------------
test("the library now covers every stage 2 indicator in the right sections", () => {
  const want = {
    trend: ["sma", "ema", "wma", "dema", "tema", "hma", "smma", "vwma", "ma_ribbon", "supertrend", "psar", "ichimoku", "adx", "dmi", "aroon", "linreg"],
    momentum: ["rsi", "macd", "stoch", "stoch_rsi", "cci", "willr", "roc", "mom", "ao", "tsi", "uo", "mfi"],
    volatility: ["bb", "atr", "keltner", "donchian", "stdev", "bbw", "bbpb", "hv", "chop", "atr_stop"],
    volume: ["volume", "vol_ma", "vwap", "obv", "ad", "cmf", "vosc", "pvt", "rvol", "vol_delta", "cvd"],
  };
  for (const [cat, ids] of Object.entries(want)) {
    for (const id of ids) assert.equal(getIndicator(id)?.category, cat, id);
  }
  // Stage 3 adds more (see indicators-structure.test.mjs); these are all the stage 2 ones.
  const stage3 = new Set(["volume_profile"]);
  const stage2 = allIndicators().filter((d) => Object.keys(want).includes(d.category) && !stage3.has(d.id));
  assert.equal(stage2.length, Object.values(want).flat().length);
  assert.ok(CATEGORIES.length >= 12);
});

test("every indicator's history equals pushing candle by candle with peeks in between", () => {
  for (const def of allIndicators()) {
    const p = defaultParams(def);
    const a = def.create(p, { barSeconds: 60 }), b = def.create(p, { barSeconds: 60 });
    const plain = B.map((x) => a.push(x));
    const withPeeks = B.map((x) => { b.peek({ ...x, close: x.open }); b.peek(x); return b.push(x); });
    assert.deepEqual(withPeeks, plain, def.id);
  }
});
