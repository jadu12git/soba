// Tests for drawing tools stages 6 and 7: Learning Assist (guides, step hints, Review my analysis),
// the advanced tools (Fib channel and time zones, regression trend, Gann box and fan), and
// performance with large workspaces. Run with: node --test backend/tests/js/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { allTools, getTool } from "../../src/soba/static/drawings/registry.js";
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
import {
  linearRegression, regressionFor, channelOffset, fanLines, FIB_TIME, GANN_FAN,
} from "../../src/soba/static/drawings/tools-advanced.js";
import { guideFor, stepHint, typicalRange, countTouches, isSwing, reviewAnalysis } from "../../src/soba/static/drawings/learning.js";
import { createDrawingStore, STORAGE_KEY, SCHEMA } from "../../src/soba/static/drawings/store.js";
import { reorder } from "../../src/soba/static/drawings/manage.js";
import { planFor } from "../../src/soba/static/drawings/tools-position.js";
import { tradingSpec } from "../../src/soba/static/drawings/risk.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// A calm zig-zag market: 1-minute candles oscillating around 100 with a 2-point range.
function market(n = 200, f = (i) => 100 + 3 * Math.sin(i / 6)) {
  return Array.from({ length: n }, (_, i) => { const m = f(i); return { time: i * 60, open: m - 0.2, high: m + 1, low: m - 1, close: m + 0.2 }; });
}
const ctx = { fmtPrice: (p) => (+p).toFixed(2), fmtTime: (t) => `t${t}`, toolName: (type) => getTool(type)?.name ?? type };
const D = (type, anchors, extra = {}) => ({ id: `d-${type}-${anchors.length}-${anchors[0]?.t}`, type, anchors, name: "", visible: true, settings: {}, ...extra });

// ---- Learning Assist -------------------------------------------------------------------------------
test("every drawing tool has guidance to show", () => {
  for (const t of allTools()) {
    if (t.kind === "cursor") continue;
    const g = guideFor(t);
    assert.ok(g && g.what, t.id);
  }
  assert.ok(guideFor(getTool("ms.BOS")).mistake);
  assert.ok(guideFor(getTool("ray")).how);
});

test("step hints follow the clicks", () => {
  assert.match(stepHint(getTool("fibRetracement"), 0), /^Step 1 of 2: Click where the move started/);
  assert.match(stepHint(getTool("parallelChannel"), 2), /^Step 3 of 3/);
  assert.match(stepHint(getTool("headShoulders"), 4), /^Point 5 of 7/);
  assert.match(stepHint(getTool("polygon"), 1), /Enter or a double-click finishes/);
  assert.equal(stepHint(getTool("horizontalLine"), 0), "");
  assert.equal(stepHint(getTool("cursor.cross"), 0), "");
});

test("touches: neighbouring candles at a level count once", () => {
  const c = market(10, () => 100);
  assert.equal(countTouches(c, 0, 9, () => 100.5, 0.1), 1);              // every candle touches: one long touch
  const z = [99, 105, 99, 105, 99].map((m, i) => ({ time: i, high: m + 0.5, low: m - 0.5 }));
  assert.equal(countTouches(z, 0, 4, () => 99, 0.1), 3);
  assert.equal(countTouches(z, 0, 4, () => 50, 0.1), 0);
  close(typicalRange(c), 2);
});

test("swing check: Fib ends on a swing point or not", () => {
  const c = market();
  // The sine peaks near i = 9 (6 * pi / 2): the high there is a swing high.
  const peak = c.reduce((best, x, i) => (i < 30 && x.high > c[best].high ? i : best), 0);
  assert.equal(isSwing(c, { t: c[peak].time, p: c[peak].high }, 0.2), true);
  assert.equal(isSwing(c, { t: c[peak + 9].time, p: c[peak + 9].close }, 0.2), false);
});

test("review: a two-touch line, a level, a bad position, a wrong HH, a filled gap", () => {
  const c = market();
  const api = { tick: 0.01, spread: 0, trading: tradingSpec({}) };
  const findings = reviewAnalysis([
    D("trendLine", [{ t: 0, p: 90 }, { t: 600, p: 80 }]),                       // far below price: few touches
    D("horizontalLine", [{ t: 0, p: 102 }]),
    D("horizontalLine", [{ t: 0, p: 500 }]),
    D("longPosition", [{ t: 6000, p: 100 }, { t: 6600, p: 99.9 }, { p: 100.05 }],
      { settings: { balance: 10000, sizing: "risk%", riskPercent: 1, riskLimit: 2 } }),
    D("ms.HH", [{ t: 600, p: 103 }]), D("ms.HH", [{ t: 1200, p: 101 }]),
    D("fvg", [{ t: 60, p: 101 }, { t: 600, p: 100 }], { settings: { side: "bullish" } }),
  ], c, { ...ctx, plan: (d) => planFor(d, api) });
  const text = findings.map((f) => `${f.level}|${f.name}|${f.text}`).join("\n");
  assert.match(text, /tip\|Trend line\|0 touches/);
  assert.match(text, /info\|Horizontal line\|Price traded near 102.00 \d+ times/);
  assert.match(text, /tip\|Horizontal line\|No closed candle .* 500.00/);
  assert.match(text, /warn\|Long position\|The target is closer than the stop/);
  assert.match(text, /tip\|Long position\|The stop is 0.10 away/);
  assert.match(text, /warn\|Higher high\|Labelled HH, but it is not above the previous high/);
  assert.match(text, /info\|Fair value gap\|Price has traded all the way through this gap/);
  // Problems come first.
  assert.equal(findings[0].level, "warn");
});

test("review: nothing to review, too few candles, a busy chart", () => {
  assert.match(reviewAnalysis([], market(), ctx)[0].text, /nothing to review/);
  assert.match(reviewAnalysis([D("horizontalLine", [{ t: 0, p: 1 }])], market(5), ctx)[0].text, /Not enough closed candles/);
  const many = Array.from({ length: 35 }, (_, i) => D("rectangle", [{ t: i, p: 1 }, { t: i + 60, p: 2 }], { id: `r${i}` }));
  assert.ok(reviewAnalysis(many, market(), ctx).some((f) => /35 drawings are showing/.test(f.text)));
});

test("review only reads the candles it is given (the page gives it closed ones)", () => {
  const c = market();
  const line = D("horizontalLine", [{ t: 0, p: 130 }]);
  const before = reviewAnalysis([line], c, ctx);
  // A spike in a candle the review is NOT given changes nothing.
  const withForming = [...c, { time: c.length * 60, open: 100, high: 131, low: 99, close: 130 }];
  assert.deepEqual(reviewAnalysis([line], withForming.slice(0, -1), ctx), before);
});

// ---- advanced tools --------------------------------------------------------------------------------
test("linear regression: exact on a straight line, R² and spread on noise", () => {
  const r = linearRegression([1, 3, 5, 7, 9]);
  close(r.slope, 2); close(r.intercept, 1); close(r.sd, 0); close(r.r2, 1);
  const n = linearRegression([1, 3, 1, 3]);
  close(n.slope, 0.4); assert.ok(n.r2 < 0.5 && n.sd > 0);
  assert.equal(linearRegression([5]), null);
});

test("regression trend ignores the forming candle", () => {
  const bars = Array.from({ length: 6 }, (_, i) => ({ time: i * 60, close: 10 + i }));
  bars[5].close = 999;   // the forming candle
  const r = regressionFor(bars, 0, 300);
  assert.equal(r.i1, 4);
  close(r.fit.slope, 1);
  assert.equal(regressionFor(bars, 0, 0), null);
});

test("Fib channel offset, Fib time zones, Gann fan angles", () => {
  assert.deepEqual(channelOffset({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 15 }), { dx: 0, dy: 10 });
  assert.deepEqual(channelOffset({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 7, y: 3 }), { dx: 7, dy: 0 });
  assert.deepEqual(FIB_TIME.slice(0, 7), [0, 1, 2, 3, 5, 8, 13]);
  const box = { width: 1000, height: 1000 };
  const ls = fanLines({ x: 100, y: 500 }, { x: 200, y: 400 }, box);
  assert.equal(ls.length, GANN_FAN.length);
  const slope = (l) => (l.seg[1].y - l.seg[0].y) / (l.seg[1].x - l.seg[0].x);
  close(slope(ls.find((l) => l.ratio === "1x1")), -1);
  close(slope(ls.find((l) => l.ratio === "2x1")), -2);
  close(slope(ls.find((l) => l.ratio === "1x2")), -0.5);
  assert.deepEqual(fanLines({ x: 1, y: 1 }, { x: 1, y: 5 }, box), []);
});

test("advanced tools are in the right toolbar groups", () => {
  for (const id of ["fibChannel", "fibTimeZones", "gannBox", "gannFan"]) assert.equal(getTool(id).group, "fib", id);
  assert.equal(getTool("regressionTrend").group, "lines");
  assert.equal(getTool("gannFan").section, "Gann");
});

// ---- performance with large workspaces ---------------------------------------------------------------
const base = { schema: SCHEMA, user: "local", workspace: "default", market: "demo", instance: "s", symbol: "SBX", style: { color: "#ff7a1a", width: 2 },
  name: "", visible: true, locked: false, group: null, created: 0, modified: 0 };

test("performance: 5,000 saved drawings load, list and reorder quickly", () => {
  const drawings = Array.from({ length: 5000 }, (_, i) => ({ ...base, id: `d${i}`, type: i % 2 ? "trendLine" : "rectangle", z: i,
    anchors: [{ t: i * 60, p: 100 + (i % 50) }, { t: i * 60 + 600, p: 105 }], settings: {} }));
  const raw = JSON.stringify({ schema: SCHEMA, drawings });
  const storage = { getItem: (k) => (k === STORAGE_KEY ? raw : null), setItem() {} };
  let t0 = performance.now();
  const store = createDrawingStore(storage);
  const load = performance.now() - t0;
  assert.equal(store.all().length, 5000);
  t0 = performance.now();
  const list = store.inScope({ workspace: "default", market: "demo", instance: "s", symbol: "SBX" });
  const z = reorder(list, list.slice(0, 100).map((d) => d.id), "front");
  const ops = performance.now() - t0;
  assert.equal(z.size, 5000);
  // Generous limits (CI machines are slow); typical numbers are a few times smaller.
  assert.ok(load < 1500, `load took ${load.toFixed(0)} ms`);
  assert.ok(ops < 500, `list + reorder took ${ops.toFixed(0)} ms`);
});

test("performance: drawing and hit-testing 1,000 drawings of every type", () => {
  const tools = allTools().filter((t) => t.kind !== "cursor");
  const api = { tick: 0.01, precision: 2, fmtPrice: (p) => (+p).toFixed(2), fmtTime: String, boxes: new Map(), toPx: (a) => ({ x: a.t / 60, y: 1000 - a.p }),
    candles: { times: [], volumes: [], tfSec: 60, bars: market(500) }, trading: tradingSpec({}), spread: 0 };
  const items = Array.from({ length: 1000 }, (_, i) => {
    const t = tools[i % tools.length], n = t.anchors || t.minAnchors || 8;
    return { ...base, id: `p${i}`, type: t.id, z: i, style: { ...t.style }, settings: structuredClone(t.settings),
      anchors: Array.from({ length: n }, (_, k) => ({ t: (i % 400) * 60 + k * 300, p: 500 + ((k * 37) % 60) })) };
  });
  const geo = (d) => ({ pts: d.anchors.map(api.toPx), box: { width: 1200, height: 800 } });
  const ctx = fakeCtx();
  let t0 = performance.now();
  for (const d of items) getTool(d.type).draw(ctx, d, geo(d), api);
  const draw = performance.now() - t0;
  t0 = performance.now();
  for (const d of items) getTool(d.type).hit(d, geo(d), 300, 480, 6, api);
  const hit = performance.now() - t0;
  assert.ok(draw < 1500, `draw took ${draw.toFixed(0)} ms`);
  assert.ok(hit < 500, `hit test took ${hit.toFixed(0)} ms`);
});

function fakeCtx() {
  const o = { measureText: (s) => ({ width: String(s).length * 6 }) };
  return new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
}
globalThis.Path2D ??= class { constructor(d) { this.d = d; } };
