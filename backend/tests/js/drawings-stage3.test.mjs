// Tests for drawing tools stage 3: Fibonacci, position planning and ranges.
// Run from the repo root with:  node --test backend/tests/js/

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  retracementPrice, extensionPrice, sanitizeLevels, levelLabel, makeLevels, RETRACEMENT_LEVELS, EXTENSION_LEVELS, FIB_PRESETS,
} from "../../src/soba/static/drawings/fib.js";
import { planPosition, tradingSpec, roundQty, tradeCosts, fmtMoney, fmtQty } from "../../src/soba/static/drawings/risk.js";
import { getTool, allTools } from "../../src/soba/static/drawings/registry.js";
import { sanitizePrefs } from "../../src/soba/static/drawings/prefs.js";
import "../../src/soba/static/drawings/tools-modes.js";
import "../../src/soba/static/drawings/tools-lines.js";
import "../../src/soba/static/drawings/tools-annotations.js";
import "../../src/soba/static/drawings/tools-fib.js";
import "../../src/soba/static/drawings/tools-position.js";
import "../../src/soba/static/drawings/tools-ranges.js";
import "../../src/soba/static/drawings/tools-structure.js";
import "../../src/soba/static/drawings/tools-patterns.js";
import "../../src/soba/static/drawings/tools-shapes.js";
import "../../src/soba/static/drawings/tools-notes.js";
import "../../src/soba/static/drawings/tools-advanced.js";
import { planFor } from "../../src/soba/static/drawings/tools-position.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---- Fibonacci ---------------------------------------------------------------------------------
test("retracement: 0 at the swing end, 1 at the start, levels in between", () => {
  // Swing up from 100 (A) to 200 (B).
  assert.equal(retracementPrice(100, 200, 0), 200);
  assert.equal(retracementPrice(100, 200, 1), 100);
  close(retracementPrice(100, 200, 0.5), 150);
  close(retracementPrice(100, 200, 0.618), 138.2);
  close(retracementPrice(100, 200, 0.236), 176.4);
  // Swing down from 200 to 100: retracements go back UP.
  close(retracementPrice(200, 100, 0.382), 138.2);
  // Beyond 1 continues past the start.
  close(retracementPrice(100, 200, 1.618), 38.2);
});

test("retracement in log space uses percentages", () => {
  close(retracementPrice(100, 200, 0.5, true), Math.sqrt(100 * 200));   // ~141.42, the geometric middle
  close(retracementPrice(100, 200, 0, true), 200, 1e-9);
  close(retracementPrice(100, 200, 1, true), 100);
  close(retracementPrice(-1, 200, 0.5, true), 99.5);                      // non-positive prices fall back to arithmetic
});

test("trend-based extension: C plus the A->B move times the level", () => {
  // Up 100 -> 150, pullback to 130.
  assert.equal(extensionPrice(100, 150, 130, 0), 130);
  assert.equal(extensionPrice(100, 150, 130, 1), 180);
  close(extensionPrice(100, 150, 130, 1.618), 130 + 50 * 1.618);
  close(extensionPrice(100, 150, 130, 0.618), 160.9);
  // Down move projects down.
  assert.equal(extensionPrice(150, 100, 120, 1), 70);
  close(extensionPrice(100, 200, 150, 1, true), 300);                      // log: the same +100% again
});

test("default levels match the spec", () => {
  assert.deepEqual(RETRACEMENT_LEVELS, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  assert.deepEqual(EXTENSION_LEVELS, [0, 0.618, 1, 1.272, 1.618, 2, 2.618]);
  assert.deepEqual(FIB_PRESETS.retracement.Standard, RETRACEMENT_LEVELS);
});

test("sanitizeLevels sorts, dedupes, drops junk, keeps on/off and colors", () => {
  const out = sanitizeLevels([{ v: 0.618, on: false, color: "#123456" }, 0.5, { v: 0.5 }, { v: "x" }, { v: 99 }, { v: 0.2360001, color: "red" }]);
  assert.deepEqual(out.map((l) => l.v), [0.236, 0.5, 0.618]);
  assert.equal(out[2].on, false); assert.equal(out[2].color, "#123456");
  assert.match(out[0].color, /^#[0-9a-f]{6}$/i);
  assert.equal(sanitizeLevels("nope").length, 0);
  assert.equal(levelLabel(0.618, false), "0.618");
  assert.equal(levelLabel(0.618, true), "61.8%");
  assert.equal(makeLevels([0.5])[0].on, true);
});

test("fib tools compute level prices from their anchors (reverse and hidden levels)", () => {
  const retr = getTool("fibRetracement");
  const d = { anchors: [{ t: 0, p: 100 }, { t: 60, p: 200 }], settings: { ...retr.settings } };
  const prices = retr.levelPrices(d).map((l) => +l.p.toFixed(4));
  assert.deepEqual(prices, [200, 176.4, 161.8, 150, 138.2, 121.4, 100]);
  const rev = retr.levelPrices({ ...d, settings: { ...d.settings, reverse: true } }).map((l) => +l.p.toFixed(4));
  assert.deepEqual(rev, [100, 123.6, 138.2, 150, 161.8, 178.6, 200]);
  const hidden = { ...d, settings: { ...d.settings, levels: d.settings.levels.map((l) => ({ ...l, on: l.v === 0.5 })) } };
  assert.deepEqual(retr.levelPrices(hidden).map((l) => l.p), [150]);
  const ext = getTool("fibExtension");
  const e = { anchors: [{ t: 0, p: 100 }, { t: 60, p: 150 }, { t: 120, p: 130 }], settings: { ...ext.settings } };
  assert.equal(ext.levelPrices(e).find((l) => l.v === 1).p, 180);
  assert.deepEqual(ext.levelPrices({ ...e, anchors: e.anchors.slice(0, 2) }), []);   // preview with 2 anchors
});

// ---- position planning ---------------------------------------------------------------------------
const SBX = tradingSpec({ contract_multiplier: "10", quantity_step: "1", min_quantity: "1", quantity_unit: "contract", commission_per_unit: "2", commission_rate: "0", margin_rate: "0.05", currency: "USD" });
const KITE = tradingSpec({ contract_multiplier: "1", quantity_step: "0.001", min_quantity: "0.001", quantity_unit: "coin", commission_per_unit: "0", commission_rate: "0.001", margin_rate: "0.5" });

test("tradingSpec parses the server strings with safe defaults", () => {
  assert.deepEqual(SBX, { multiplier: 10, qtyStep: 1, minQty: 1, unit: "contract", commissionPerUnit: 2, commissionRate: 0, marginRate: 0.05, currency: "USD" });
  const d = tradingSpec(undefined);
  assert.equal(d.multiplier, 1); assert.equal(d.marginRate, 1); assert.equal(d.currency, "USD");
});

test("roundQty rounds DOWN to the step without float noise", () => {
  assert.equal(roundQty(2.99, 1), 2);
  assert.equal(roundQty(0.1239, 0.001), 0.123);
  assert.equal(roundQty(12345, 1000), 12000);
  assert.equal(roundQty(0.3, 0.1), 0.3);
  assert.equal(roundQty(-1, 1), 0);
});

test("costs: commission both sides, spread once", () => {
  const c = tradeCosts(3, 4800, 4790, SBX, 1.0);
  assert.equal(c.commission, 12);           // 2 per contract x 2 sides x 3
  assert.equal(c.spread, 30);               // 1.0 point x 10 x 3
  const k = tradeCosts(0.5, 32000, 31000, KITE, 0);
  close(k.commission, 0.001 * (32000 + 31000) * 0.5);
});

test("long plan: distances, R:R, size from % risk, loss and profit", () => {
  const p = planPosition({ side: "long", entry: 4800, stop: 4790, target: 4830, spec: SBX, tick: 0.1, spread: 1, balance: 100000, sizing: { mode: "risk%", value: 1 } });
  assert.ok(p.valid);
  assert.equal(p.stopDist, 10); assert.equal(p.targetDist, 30); assert.equal(p.rr, 3);
  assert.equal(p.stopTicks, 100); assert.equal(p.targetTicks, 300);
  assert.equal(p.unitRisk, 114);            // 10 x 10 + spread 10 + commission 4
  assert.equal(p.qty, 8);                   // 1,000 / 114 = 8.77 -> 8
  assert.equal(p.loss, 8 * 114);            // 912
  assert.equal(p.profit, 30 * 10 * 8 - (32 + 80));   // 2400 - commission 32 - spread 80 = 2288
  close(p.riskPct, 0.912);
  assert.equal(p.margin, 4800 * 8 * 10 * 0.05);
  assert.deepEqual(p.warnings, []);
});

test("short plan uses the inverse relationships", () => {
  const p = planPosition({ side: "short", entry: 100, stop: 105, target: 90, spec: KITE, tick: 0.01, balance: 1000, sizing: { mode: "risk$", value: 10 } });
  assert.ok(p.valid);
  assert.equal(p.stopDist, 5); assert.equal(p.targetDist, 10); assert.equal(p.rr, 2);
  // Risk per coin: 5 + commission 0.001 x (100 + 105) = 5.205 -> 10 / 5.205 = 1.921... -> 1.921
  assert.equal(p.qty, 1.921);
  close(p.loss, 1.921 * 5 + 0.001 * 205 * 1.921);
});

test("fixed quantity mode", () => {
  const p = planPosition({ side: "long", entry: 4800, stop: 4790, target: 4830, spec: SBX, tick: 0.1, balance: 100000, sizing: { mode: "qty", value: 2.7 } });
  assert.equal(p.qty, 2);
});

test("invalid stop and target placement are reported, not silently drawn", () => {
  const bad = planPosition({ side: "long", entry: 100, stop: 101, target: 99, spec: SBX, tick: 0.1, balance: 1000 });
  assert.equal(bad.valid, false);
  assert.equal(bad.problems.length, 2);
  assert.match(bad.problems[0], /stop loss must be below/);
  const badShort = planPosition({ side: "short", entry: 100, stop: 100, target: 90, spec: SBX, tick: 0.1, balance: 1000 });
  assert.match(badShort.problems[0], /stop loss must be above/);
});

test("warnings: size rounds to zero, risk limit, insufficient margin", () => {
  const tiny = planPosition({ side: "long", entry: 4800, stop: 4790, target: 4830, spec: SBX, tick: 0.1, spread: 1, balance: 10000, sizing: { mode: "risk%", value: 1 } });
  assert.equal(tiny.qty, 0);                                       // 100 < 114 per contract
  assert.match(tiny.warnings[0], /isn't enough for even the smallest size/);
  const big = planPosition({ side: "long", entry: 4800, stop: 4790, target: 4830, spec: SBX, tick: 0.1, balance: 10000, sizing: { mode: "risk%", value: 6 } });
  assert.ok(big.warnings.some((w) => /above your 2% practice limit/.test(w)));
  const margin = planPosition({ side: "long", entry: 4800, stop: 4799, target: 4830, spec: SBX, tick: 0.1, balance: 10000, sizing: { mode: "qty", value: 10 } });
  assert.ok(margin.warnings.some((w) => /Not enough practice money/.test(w)));  // 4800 x 10 x 10 x 5% = 24,000
});

test("fmtMoney and fmtQty", () => {
  assert.equal(fmtMoney(1234.5), "$1,234.50");
  assert.equal(fmtMoney(-12), "-$12.00");
  assert.equal(fmtMoney(5, "EUR"), "5.00 EUR");
  assert.equal(fmtMoney(NaN), "?");
  assert.equal(fmtQty(0.125, 0.001), "0.125");
  assert.equal(fmtQty(12000, 1000), "12,000");
});

test("position tools: one click expands to entry, stop and target; handles move one thing each", () => {
  const long = getTool("longPosition"), short = getTool("shortPosition");
  const ctx = { tick: 0.1, priceToY: (p) => 1000 - p, yToPrice: (y) => 1000 - y, shiftBars: (t, n) => t + n * 60 };
  const [e, s, t] = long.expand([{ t: 0, p: 500 }], ctx);
  assert.deepEqual(e, { t: 0, p: 500 });
  assert.equal(s.p, 440); assert.equal(t.p, 620); assert.equal(s.t, 1200);    // stop below, target above, 20 bars wide
  const [, s2, t2] = short.expand([{ t: 0, p: 500 }], ctx);
  assert.equal(s2.p, 560); assert.equal(t2.p, 380);
  const g = { pts: [{ x: 10, y: 500 }, { x: 110, y: 540 }, { x: 110, y: 420 }] };
  const hs = long.handles({}, g);
  assert.deepEqual(hs.map((h) => h.set), [{ t: 0, p: 0 }, { t: null, p: 1 }, { t: null, p: 2 }, { t: 1, p: null }]);
  assert.ok(long.hit({}, g, 60, 450, 3));
  assert.ok(!long.hit({}, g, 200, 450, 3));
});

test("planFor reads the drawing's own sizing settings and the page's spec and spread", () => {
  const long = getTool("longPosition");
  const d = { type: "longPosition", anchors: [{ t: 0, p: 4800 }, { t: 60, p: 4790 }, { t: 60, p: 4830 }], settings: { ...long.settings, balance: 100000 } };
  const p = planFor(d, { trading: SBX, tick: 0.1, spread: 1 });
  assert.equal(p.qty, 8);
  const init = long.init({ settings: { ...long.settings } }, { practiceBalance: 5000, practiceRisk: 0.5, riskLimit: 1 });
  assert.deepEqual([init.settings.balance, init.settings.riskPercent, init.settings.riskLimit], [5000, 0.5, 1]);
});

test("stage 3 tools are registered and their shortcuts are unique", () => {
  for (const [id, n] of Object.entries({ fibRetracement: 2, fibExtension: 3, longPosition: 1, shortPosition: 1, priceRange: 2, dateRange: 2, datePriceRange: 2 })) {
    assert.equal(getTool(id)?.anchors, n, id);
  }
  const codes = allTools().filter((t) => t.shortcut).map((t) => `${t.shortcut.alt}${t.shortcut.shift}${t.shortcut.code}`);
  assert.equal(new Set(codes).size, codes.length);
});

test("range tools hit inside their box", () => {
  const pr = getTool("priceRange");
  const g = { pts: [{ x: 10, y: 10 }, { x: 50, y: 80 }] };
  assert.ok(pr.hit({}, g, 30, 40, 3));
  assert.ok(!pr.hit({}, g, 70, 40, 3));
});

test("prefs: practice settings and Fibonacci presets are validated", () => {
  const p = sanitizePrefs({ practiceBalance: 25000, practiceRisk: 500, riskLimit: 3, fibPresets: { retracement: { Mine: [0, 0.5, 1], Bad: ["x"] }, junk: 1 } });
  assert.equal(p.practiceBalance, 25000);
  assert.equal(p.practiceRisk, 1);            // 500% is not a sane risk: default
  assert.equal(p.riskLimit, 3);
  assert.deepEqual(p.fibPresets.retracement, { Mine: [0, 0.5, 1] });
  assert.deepEqual(p.fibPresets.extension, {});
});
