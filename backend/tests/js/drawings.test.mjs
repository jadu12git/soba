// Tests for the drawing tools' maths and data (static/drawings/). No browser needed.
// Run from the repo root with:  node --test backend/tests/js/
// Numbers are small and hand-made so every expected value can be checked on paper.

import { test } from "node:test";
import assert from "node:assert/strict";
import { timeToLogical, logicalToTime, floorIndex, roundToTick, createCoords } from "../../src/soba/static/drawings/coords.js";
import {
  distToSegment, extendSegment, nearRect, distToRectEdge, priceOnLine, parallelChannel, measure, formatDuration, signed, magnetPrice,
} from "../../src/soba/static/drawings/geometry.js";
import { createDrawingStore, createHistory, validateDrawing, migrate, STORAGE_KEY, SCHEMA } from "../../src/soba/static/drawings/store.js";
import { createPrefs, sanitizePrefs, PREFS_KEY } from "../../src/soba/static/drawings/prefs.js";
import { GROUPS, allTools, getTool, toolsInGroup, registerTool, withAlpha, hitLine } from "../../src/soba/static/drawings/registry.js";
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
import { lineStats } from "../../src/soba/static/drawings/tools-lines.js";
import { rulerText } from "../../src/soba/static/drawings/tools-modes.js";
import { SYMBOLS, searchSymbols, getSymbol } from "../../src/soba/static/drawings/symbols.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// Hourly candles at t = 0, 3600, 7200, 10800 (seconds).
const H = [0, 3600, 7200, 10800];

// ---- coordinates -------------------------------------------------------------------------------
test("time -> logical: candle times map to their index", () => {
  H.forEach((t, i) => assert.equal(timeToLogical(t, H, 3600), i));
});

test("time -> logical: a 5m anchor sits between hourly candles (no distortion across timeframes)", () => {
  close(timeToLogical(1800, H, 3600), 0.5);         // 00:30 is half way through the 00:00 candle
  close(timeToLogical(7200 + 300, H, 3600), 2 + 300 / 3600);
});

test("time -> logical: before the first and after the last candle extend by the timeframe", () => {
  close(timeToLogical(-7200, H, 3600), -2);
  close(timeToLogical(10800 + 5 * 3600, H, 3600), 8);   // 5 hours into the future = 5 bars past the last
});

test("logical -> time is the exact inverse", () => {
  for (const l of [-3, -0.25, 0, 0.5, 1, 2.75, 3, 7.5]) close(timeToLogical(logicalToTime(l, H, 3600), H, 3600), l);
});

test("empty chart: no conversion", () => {
  assert.equal(timeToLogical(5, [], 60), null);
  assert.equal(logicalToTime(5, [], 60), null);
});

test("floorIndex finds the last time <= t", () => {
  assert.equal(floorIndex(H, -1), -1);
  assert.equal(floorIndex(H, 0), 0);
  assert.equal(floorIndex(H, 3599), 0);
  assert.equal(floorIndex(H, 3600), 1);
  assert.equal(floorIndex(H, 99999), 3);
});

test("a drawing anchored on 1h stays on the same moment on 5m", () => {
  // 5m candles covering the same 4 hours: 48 of them.
  const M5 = Array.from({ length: 48 }, (_, i) => i * 300);
  const t = 7200;   // the 02:00 hourly candle
  assert.equal(timeToLogical(t, H, 3600), 2);
  assert.equal(timeToLogical(t, M5, 300), 24);      // 24th five-minute candle = 02:00
});

test("roundToTick rounds to the instrument's tick without float noise", () => {
  assert.equal(roundToTick(4800.04, 0.1), 4800);
  assert.equal(roundToTick(4800.06, 0.1), 4800.1);
  assert.equal(roundToTick(1.250004, 0.00001), 1.25);
  assert.equal(roundToTick(1.2500051, 0.00001), 1.25001);
  assert.equal(roundToTick(32000.005, 0.01), 32000.01);
  assert.equal(roundToTick(12.3456, 0), 12.3456);       // no tick: unchanged
});

test("createCoords uses the chart's own converters, read fresh each call (zoom, pan, resize)", () => {
  let barSpacing = 10, offset = 0, scale = 2;
  const chart = { timeScale: () => ({
    // Like Lightweight Charts 5.4: only whole logical positions convert (fractions come back as 0).
    logicalToCoordinate: (l) => (Number.isInteger(l) ? l * barSpacing + offset : 0),
    coordinateToLogical: (x) => (x - offset) / barSpacing,
    options: () => ({ barSpacing }),
  }) };
  const series = { priceToCoordinate: (p) => 500 - p * scale, coordinateToPrice: (y) => (500 - y) / scale };
  const c = createCoords({ chart, series: () => series, bars: () => ({ times: H, tfSec: 3600 }) });
  assert.equal(c.timeToX(7200), 20);
  assert.equal(c.priceToY(100), 300);
  barSpacing = 20; offset = -15;                        // zoom in and pan
  assert.equal(c.timeToX(7200), 25);
  close(c.xToTime(25), 7200);
  scale = 4;                                            // price scale stretched
  assert.equal(c.priceToY(100), 100);
  close(c.yToPrice(100), 100);
  assert.equal(c.timeToX(10800 + 3600), 4 * 20 - 15);   // off-screen / future anchors still convert
  assert.equal(c.timeToX(1800), 0.5 * 20 - 15);         // between two candles (e.g. a 5m anchor on 1h)
  const none = createCoords({ chart, series: () => null, bars: () => ({ times: H, tfSec: 3600 }) });
  assert.equal(none.priceToY(1), null);
});

// ---- geometry ----------------------------------------------------------------------------------
test("distance to a segment", () => {
  const a = { x: 0, y: 0 }, b = { x: 10, y: 0 };
  assert.equal(distToSegment(5, 3, a, b), 3);
  assert.equal(distToSegment(-4, 3, a, b), 5);          // beyond the end: distance to the end point
  assert.equal(distToSegment(3, 4, a, a), 5);           // zero-length segment
});

test("extendSegment: rays and extended lines reach the box edges", () => {
  const box = { width: 100, height: 100 };
  const a = { x: 10, y: 50 }, b = { x: 20, y: 50 };
  assert.deepEqual(extendSegment(a, b, false, false, box), [a, b]);
  const [, r] = extendSegment(a, b, false, true, box);
  assert.equal(r.y, 50); assert.ok(r.x >= 100);
  const [l, r2] = extendSegment(a, b, true, true, box);
  assert.ok(l.x <= 0 && r2.x >= 100);
  // A diagonal ray leaves through the top edge.
  const [, top] = extendSegment({ x: 0, y: 100 }, { x: 10, y: 90 }, false, true, box);
  assert.ok(top.y <= 0);
  // Entirely outside: nothing to draw.
  assert.equal(extendSegment({ x: 200, y: 200 }, { x: 210, y: 210 }, false, true, box), null);
});

test("rectangle hit helpers", () => {
  const a = { x: 10, y: 10 }, b = { x: 50, y: 30 };
  assert.ok(nearRect(20, 20, a, b));
  assert.ok(!nearRect(60, 20, a, b));
  assert.ok(nearRect(53, 20, a, b, 4));
  assert.equal(distToRectEdge(30, 10, a, b), 0);
  assert.equal(distToRectEdge(30, 20, a, b), 10);
});

test("priceOnLine is linear in time", () => {
  const a = { t: 0, p: 100 }, b = { t: 100, p: 200 };
  assert.equal(priceOnLine(a, b, 50), 150);
  assert.equal(priceOnLine(a, b, 150), 250);
  assert.equal(priceOnLine(a, { t: 0, p: 300 }, 10), 100);   // vertical: the first anchor's price
});

test("parallel channel: second boundary is the first moved to pass through anchor 3", () => {
  const ch = parallelChannel({ t: 0, p: 100 }, { t: 100, p: 120 }, { t: 50, p: 90 });
  assert.equal(ch.offset, -20);                           // line is at 110 at t=50; anchor 3 is 20 lower
  assert.deepEqual(ch.a2, { t: 0, p: 80 });
  assert.deepEqual(ch.b2, { t: 100, p: 100 });
  assert.deepEqual(ch.mid, [{ t: 0, p: 90 }, { t: 100, p: 110 }]);
  // Slopes are equal: the lines really are parallel.
  assert.equal((ch.b2.p - ch.a2.p) / 100, (120 - 100) / 100);
});

test("measure: price, percent, ticks, bars, time and volume", () => {
  const m = measure({ t: 0, p: 4800 }, { t: 7200, p: 4848 }, 0.1, { times: H, volumes: [10, 20, 30, 40], tfSec: 3600 });
  assert.equal(m.change, 48);
  close(m.percent, 1);
  assert.equal(m.ticks, 480);
  assert.equal(m.seconds, 7200);
  assert.equal(m.bars, 2);
  assert.equal(m.volume, 60);                             // candles at 0, 3600 and 7200
  const down = measure({ t: 7200, p: 50 }, { t: 0, p: 40 }, 1);
  assert.equal(down.change, -10); close(down.percent, -20); assert.equal(down.ticks, -10);
  assert.equal(down.seconds, -7200); assert.equal(down.bars, null);
});

test("formatDuration and signed", () => {
  assert.equal(formatDuration(30), "30s");
  assert.equal(formatDuration(45 * 60), "45m");
  assert.equal(formatDuration(3 * 3600 + 20 * 60), "3h 20m");
  assert.equal(formatDuration(86400 + 4 * 3600), "1d 4h");
  assert.equal(formatDuration(-7200), "-2h");
  assert.equal(signed(1.5, 2), "+1.50");
  assert.equal(signed(-0.3, 1), "-0.3");
  assert.equal(signed(0, 1), "0.0");
});

test("magnet: off, weak (only when close) and strong (always)", () => {
  const candle = { open: 100, high: 110, low: 90, close: 105 };
  const toY = (p) => 1000 - p * 10;                       // 10 px per price unit
  assert.deepEqual(magnetPrice(candle, 104, toY(104), toY, "off"), { price: 104, snapped: null });
  assert.deepEqual(magnetPrice(candle, 104, toY(104), toY, "weak", 14), { price: 105, snapped: "close" }); // 10 px away
  assert.deepEqual(magnetPrice(candle, 97, toY(97), toY, "weak", 14), { price: 97, snapped: null });      // 30 px from 100
  assert.deepEqual(magnetPrice(candle, 97, toY(97), toY, "strong"), { price: 100, snapped: "open" });
  assert.deepEqual(magnetPrice(candle, 120, toY(120), toY, "strong"), { price: 110, snapped: "high" });
  assert.deepEqual(magnetPrice(null, 1, 1, toY, "strong"), { price: 1, snapped: null });
});

// ---- registry ----------------------------------------------------------------------------------
test("every tool is complete and in a known group; no group is an empty placeholder", () => {
  for (const t of allTools()) {
    assert.ok(GROUPS.some((g) => g.id === t.group), t.id);
    for (const k of ["id", "name", "icon", "draw", "hit"]) assert.ok(t[k] !== undefined, `${t.id}.${k}`);
    assert.ok(Number.isInteger(t.anchors) && t.anchors >= 0, t.id);
  }
  for (const g of GROUPS) assert.ok(toolsInGroup(g.id).length > 0, `group ${g.id} has no tools`);
});

test("stage 2 tools are registered with the anchors they need", () => {
  const want = { trendLine: 2, ray: 2, extendedLine: 2, arrowLine: 2, horizontalLine: 1, horizontalRay: 1, verticalLine: 1, crossLine: 1,
    parallelChannel: 3, rectangle: 2, text: 1, symbol: 1, ruler: 2, zoomIn: 2 };
  for (const [id, n] of Object.entries(want)) assert.equal(getTool(id)?.anchors, n, id);
  for (const id of ["cursor.cross", "cursor.dot", "cursor.arrow", "cursor.eraser"]) assert.equal(getTool(id)?.kind, "cursor");
});

test("shortcuts are unique and never use Alt+R (reset view)", () => {
  const codes = allTools().filter((t) => t.shortcut).map((t) => `${t.shortcut.alt}${t.shortcut.shift}${t.shortcut.code}`);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(!allTools().some((t) => t.shortcut?.alt && t.shortcut.code === "KeyR"));
});

test("registering a broken or duplicate tool fails loudly", () => {
  assert.throws(() => registerTool({ id: "x", name: "X", group: "lines" }), /missing/);
  assert.throws(() => registerTool({ id: "trendLine", name: "T", group: "lines", icon: "", draw() {}, hit() {} }), /twice/);
  assert.throws(() => registerTool({ id: "y", name: "Y", group: "nope", icon: "", draw() {}, hit() {} }), /unknown group/);
});

test("hit testing lines, rays and horizontal lines", () => {
  const box = { width: 400, height: 300 };
  const a = { x: 100, y: 100 }, b = { x: 200, y: 100 };
  assert.ok(hitLine(a, b, 150, 103, 5));
  assert.ok(!hitLine(a, b, 300, 100, 5));                 // past the end of a plain line
  assert.ok(hitLine(a, b, 300, 100, 5, false, true, box)); // ...but on the ray
  const h = getTool("horizontalLine");
  assert.ok(h.hit({ settings: {} }, { pts: [{ x: 5, y: 50 }], box }, 390, 53, 5));
  const v = getTool("verticalLine");
  assert.ok(v.hit({ settings: {} }, { pts: [{ x: 50, y: 5 }], box }, 52, 290, 5));
  const rect = getTool("rectangle");
  const d = { style: { fill: true }, settings: { extendRight: false } };
  assert.ok(rect.hit(d, { pts: [{ x: 10, y: 10 }, { x: 50, y: 50 }], box }, 30, 30, 4));
  assert.ok(!rect.hit({ ...d, style: { fill: false } }, { pts: [{ x: 10, y: 10 }, { x: 50, y: 50 }], box }, 30, 30, 4));
  assert.ok(rect.hit({ ...d, settings: { extendRight: true } }, { pts: [{ x: 10, y: 10 }, { x: 50, y: 50 }], box }, 350, 30, 4));
});

test("channel hit test: lines, and the fill between them", () => {
  const ch = getTool("parallelChannel");
  const d = { anchors: [{ t: 0, p: 100 }, { t: 100, p: 100 }, { t: 50, p: 80 }], style: { fill: true }, settings: {} };
  const api = { toPx: (q) => ({ x: q.t, y: 200 - q.p }) };
  const g = { pts: d.anchors.map(api.toPx), box: { width: 300, height: 300 } };
  assert.ok(ch.hit(d, g, 50, 100, 3, api));               // top line (price 100 -> y 100)
  assert.ok(ch.hit(d, g, 50, 120, 3, api));               // bottom line (price 80 -> y 120)
  assert.ok(ch.hit(d, g, 50, 110, 3, api));               // inside the fill
  assert.ok(!ch.hit(d, g, 150, 110, 3, api));             // beyond the anchors, not extended
  assert.ok(!ch.hit({ ...d, style: { fill: false } }, g, 50, 110, 3, api));
});

test("trend line and ruler labels use chart coordinates, not pixels", () => {
  const api = { tick: 0.1, precision: 1, candles: { times: H, volumes: [1, 2, 3, 4], tfSec: 3600 } };
  assert.deepEqual(lineStats({ t: 0, p: 4800 }, { t: 3600, p: 4824 }, api), ["+24.0 (+0.50%), +240 ticks", "1 bars, 1h"]);
  assert.deepEqual(rulerText({ t: 3600, p: 50 }, { t: 10800, p: 45 }, api), ["-5.0 (-10.00%), -50 ticks", "2 bars, 2h simulated", "Volume 9 (simulated)"]);
});

test("withAlpha", () => {
  assert.equal(withAlpha("#ff7a1a", 0.2), "rgba(255,122,26,0.2)");
  assert.equal(withAlpha("red", 0.2), "red");
});

test("symbols: unique ids, valid colors, search", () => {
  assert.equal(new Set(SYMBOLS.map((s) => s.id)).size, SYMBOLS.length);
  for (const s of SYMBOLS) assert.match(s.color, /^#[0-9a-f]{6}$/i);
  assert.deepEqual(searchSymbols("arrow").map((s) => s.id), ["arrowUp", "arrowDown", "arrowLeft", "arrowRight"]);
  assert.equal(searchSymbols("").length, SYMBOLS.length);
  assert.equal(searchSymbols("zzz").length, 0);
  assert.equal(getSymbol("flag").name, "Flag");
});

// ---- store, persistence, undo / redo -----------------------------------------------------------
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), raw: m };
}
const scopeA = { workspace: "default", market: "demo", instance: "seed1", symbol: "SBX" };
const draw = (id, extra = {}) => ({ id, schema: SCHEMA, type: "trendLine", user: "local", ...scopeA, anchors: [{ t: 0, p: 1 }, { t: 60, p: 2 }],
  style: { color: "#ff7a1a", width: 2 }, settings: {}, name: "", visible: true, locked: false, z: 1, group: null, created: 1, modified: 1, ...extra });

test("validateDrawing keeps good drawings and rejects broken ones", () => {
  assert.equal(validateDrawing(draw("a")).id, "a");
  assert.equal(validateDrawing({ ...draw("a"), anchors: [{ t: "x", p: 1 }] }), null);
  assert.equal(validateDrawing({ ...draw("a"), anchors: [{ t: NaN, p: 1 }] }), null);
  assert.equal(validateDrawing({ ...draw("a"), market: 5 }), null);
  assert.equal(validateDrawing(null), null);
  const cleaned = validateDrawing({ ...draw("a"), visible: "yes", locked: "no", z: "1", evil: "<script>" });
  assert.equal(cleaned.visible, true); assert.equal(cleaned.locked, false); assert.equal(cleaned.z, 0); assert.equal(cleaned.evil, undefined);
});

test("schema migration upgrades old drawings and leaves newer ones alone", () => {
  const old = { ...draw("old"), schema: undefined, settings: undefined };
  const m = migrate(old);
  assert.equal(m.schema, 1); assert.deepEqual(m.settings, {});
  assert.equal(migrate({ ...draw("new"), schema: 99 }), null);
});

test("store saves to and restores from storage (a page reload)", async () => {
  const st = fakeStorage();
  const s1 = createDrawingStore(st);
  s1.put(draw("a")); s1.put(draw("b", { symbol: "KITE" }));
  s1.flush();
  const s2 = createDrawingStore(st);
  assert.deepEqual(s2.all().map((d) => d.id).sort(), ["a", "b"]);
  assert.deepEqual(s2.get("a").anchors, [{ t: 0, p: 1 }, { t: 60, p: 2 }]);
  // Damaged storage never breaks the chart.
  assert.equal(createDrawingStore(fakeStorage({ [STORAGE_KEY]: "{not json" })).all().length, 0);
});

test("scopes: instrument, market instance and workspace isolation", () => {
  const s = createDrawingStore(null);
  s.put(draw("a"));
  s.put(draw("b", { symbol: "KITE" }));                    // another instrument
  s.put(draw("c", { instance: "seed2" }));                 // same market id, regenerated (new seed)
  s.put(draw("d", { workspace: "other" }));
  s.put(draw("e", { market: "practice" }));
  assert.deepEqual(s.inScope(scopeA).map((d) => d.id), ["a"]);
  assert.deepEqual(s.inScope({ ...scopeA, symbol: "KITE" }).map((d) => d.id), ["b"]);
  assert.deepEqual(s.inScope({ ...scopeA, instance: "seed2" }).map((d) => d.id), ["c"]);
});

test("store returns copies: changing a returned drawing doesn't change the store", () => {
  const s = createDrawingStore(null);
  const d = draw("a");
  s.put(d);
  d.anchors[0].p = 999;
  assert.equal(s.get("a").anchors[0].p, 1);
});

test("undo / redo: add, move (one step for a whole drag), delete", () => {
  const s = createDrawingStore(null), h = createHistory(s);
  h.run("Add", [], () => { s.put(draw("a")); return ["a"]; });
  // A drag: many changes between begin() and commit(), one undo step.
  const tok = h.begin(["a"]);
  for (let i = 1; i <= 50; i++) s.put({ ...s.get("a"), anchors: [{ t: 0, p: 1 + i }, { t: 60, p: 2 + i }] });
  h.commit(tok, "Move");
  assert.equal(s.get("a").anchors[0].p, 51);
  assert.equal(h.undo(), "Move");
  assert.equal(s.get("a").anchors[0].p, 1);
  assert.equal(h.redo(), "Move");
  assert.equal(s.get("a").anchors[0].p, 51);
  h.run("Delete", ["a"], () => s.remove(["a"]));
  assert.equal(s.get("a"), null);
  h.undo();
  assert.equal(s.get("a").anchors[0].p, 51);
  h.undo(); h.undo();
  assert.equal(s.get("a"), null);
  assert.equal(h.canUndo, false);
  assert.equal(h.undo(), null);
});

test("undo: a change that changed nothing is not recorded; a new change clears redo", () => {
  const s = createDrawingStore(null), h = createHistory(s);
  s.put(draw("a"));
  assert.equal(h.run("Nothing", ["a"], () => {}), false);
  h.run("Style", ["a"], () => s.put({ ...s.get("a"), style: { color: "#fff", width: 3 } }));
  h.undo();
  assert.ok(h.canRedo);
  h.run("Lock", ["a"], () => s.put({ ...s.get("a"), locked: true }));
  assert.ok(!h.canRedo);
});

test("bulk delete is one undo step and only touches drawings", () => {
  const s = createDrawingStore(null), h = createHistory(s);
  for (const id of ["a", "b", "c"]) s.put(draw(id));
  h.run("Remove all", ["a", "b", "c"], () => s.remove(["a", "b", "c"]));
  assert.equal(s.all().length, 0);
  h.undo();
  assert.equal(s.all().length, 3);
});

// ---- prefs -------------------------------------------------------------------------------------
test("prefs: defaults, validation and last tool per group", () => {
  const st = fakeStorage({ [PREFS_KEY]: JSON.stringify({ magnet: "huge", sticky: "yes", cursor: "cursor.dot", recent: ["trendLine", 5] }) });
  const p = createPrefs(st, { isTool: (id) => !!getTool(id), groupOf: (id) => getTool(id)?.group });
  assert.equal(p.get().magnet, "off");
  assert.equal(p.get().sticky, false);
  assert.equal(p.get().cursor, "cursor.dot");
  assert.deepEqual(p.get().recent, ["trendLine"]);
  p.rememberTool("ray");
  assert.equal(p.get().lastInGroup.lines, "ray");
  assert.deepEqual(p.get().recent, ["ray", "trendLine"]);
  p.set({ magnet: "strong" });
  assert.equal(JSON.parse(st.getItem(PREFS_KEY)).magnet, "strong");
  assert.equal(sanitizePrefs({ cursor: "trendLine" }).cursor, "cursor.cross");   // a cursor must be a cursor
});
