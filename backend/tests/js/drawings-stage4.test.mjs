// Tests for drawing tools stage 4: market structure, zones, patterns, more shapes, freehand,
// notes and the extended symbol library. Run with: node --test backend/tests/js/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  simplifyPath, smoothPoints, curveControl, curvePoints, circleThrough, arcPoints, distToPolyline, insidePolygon, rotatedRect,
} from "../../src/soba/static/drawings/geometry.js";
import { GROUPS, getTool, allTools, toolsInGroup } from "../../src/soba/static/drawings/registry.js";
import "../../src/soba/static/drawings/tools-modes.js";
import "../../src/soba/static/drawings/tools-lines.js";
import "../../src/soba/static/drawings/tools-annotations.js";
import "../../src/soba/static/drawings/tools-fib.js";
import "../../src/soba/static/drawings/tools-position.js";
import "../../src/soba/static/drawings/tools-ranges.js";
import { fairValueGap, STRUCTURE_LABELS } from "../../src/soba/static/drawings/tools-structure.js";
import { abcdRatios } from "../../src/soba/static/drawings/tools-patterns.js";
import "../../src/soba/static/drawings/tools-shapes.js";
import "../../src/soba/static/drawings/tools-notes.js";
import "../../src/soba/static/drawings/tools-advanced.js";
import { SYMBOLS, symbolSvg, searchSymbols } from "../../src/soba/static/drawings/symbols.js";
import { tradingSpec } from "../../src/soba/static/drawings/risk.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---- fair value gaps --------------------------------------------------------------------------------
const bar = (time, open, high, low, close) => ({ time, open, high, low, close });

test("fair value gap: bullish, bearish, none, and never from a forming candle", () => {
  const up = [bar(0, 10, 11, 9, 10.5), bar(60, 10.5, 15, 10.4, 14.8), bar(120, 14.8, 16, 12, 15.5)];
  assert.deepEqual(fairValueGap(up, 1), { side: "bullish", low: 11, high: 12, start: 0 });
  const down = [bar(0, 20, 21, 19, 19.5), bar(60, 19.5, 19.6, 14, 14.2), bar(120, 14.2, 17, 13, 13.5)];
  assert.deepEqual(fairValueGap(down, 1), { side: "bearish", low: 17, high: 19, start: 0 });
  const overlap = [bar(0, 10, 11, 9, 10.5), bar(60, 10.5, 12, 10, 11.8), bar(120, 11.8, 12.5, 10.9, 12)];
  assert.equal(fairValueGap(overlap, 1), null);
  // Candle 2 is still forming (closedCount 2): no gap yet, however it looks right now.
  assert.equal(fairValueGap(up, 1, 2), null);
  assert.equal(fairValueGap(up, 0), null);
  assert.equal(fairValueGap(up, 2), null);
});

test("FVG assist completes the zone from one click, and only on a gap", () => {
  const t = getTool("fvg");
  const candles = [bar(0, 10, 11, 9, 10.5), bar(60, 10.5, 15, 10.4, 14.8), bar(120, 14.8, 16, 12, 15.5), bar(180, 15.5, 16, 15, 15.2)];
  const ctx = { candles, closedCount: 3, barIndex: (t) => t / 60, shiftBars: (t, n) => t + n * 60 };
  const r = t.assist({ t: 60, p: 13 }, ctx);
  assert.deepEqual(r, { anchors: [{ t: 0, p: 12 }, { t: 720, p: 11 }], settings: { side: "bullish" } });
  assert.equal(t.assist({ t: 0, p: 10 }, ctx), null);
  assert.equal(t.assist({ t: 120, p: 10 }, ctx), null);              // its third candle is still forming
  assert.equal(t.assist({ t: 90, p: 10 }, { ...ctx, barIndex: () => null }), null);
});

// ---- structure labels and patterns ---------------------------------------------------------------------
test("structure labels and zones are registered, and zones say they're manual", () => {
  for (const L of STRUCTURE_LABELS) {
    const t = getTool(`ms.${L.id}`);
    assert.ok(t, L.id);
    assert.equal(t.anchors, L.kind === "level" ? 2 : 1);
    assert.equal(t.group, "structure");
  }
  for (const id of ["fvg", "orderBlock", "supplyZone", "demandZone", "liquidityZone"]) {
    assert.equal(getTool(id).section, "Zones (manual)");
  }
  const calls = recordCtx();
  const d = drawing("supplyZone", [{ t: 0, p: 100 }, { t: 60, p: 90 }]);
  getTool("supplyZone").draw(calls.ctx, d, geo(d), api());
  assert.ok(calls.text.some((s) => s.includes("(manual)")), calls.text.join("|"));
});

test("ABCD ratios", () => {
  const r = abcdRatios({ p: 100 }, { p: 110 }, { p: 103.82 }, { p: 113.82 });
  close(r.bcOfAb, 0.618);
  close(r.cdOfBc, 10 / 6.18);
  assert.deepEqual(abcdRatios({ p: 1 }, { p: 1 }, { p: 1 }, { p: 2 }), { bcOfAb: null, cdOfBc: null });
});

test("pattern tools have the right number of points", () => {
  const want = { headShoulders: 7, inverseHeadShoulders: 7, doubleTop: 5, doubleBottom: 5, tripleTop: 7, tripleBottom: 7,
    trianglePattern: 4, ascendingTriangle: 4, descendingTriangle: 4, risingWedge: 4, fallingWedge: 4, bullFlag: 4, bearFlag: 4, abcd: 4 };
  for (const [id, n] of Object.entries(want)) assert.equal(getTool(id)?.anchors, n, id);
  for (const t of toolsInGroup("patterns")) assert.ok(["Reversal", "Continuation", "Harmonic"].includes(t.section), t.id);
});

test("a pattern's hit test doesn't save anything onto the drawing", () => {
  const t = getTool("headShoulders");
  const d = drawing("headShoulders", [0, 1, 2, 3, 4, 5, 6].map((i) => ({ t: i * 60, p: 500 + (i % 2 ? 10 : 0) + (i === 3 ? 10 : 0) })));
  t.draw(recordCtx().ctx, d, geo(d), api());
  assert.deepEqual(Object.keys(d).sort(), Object.keys(drawing("headShoulders", [])).sort());
  // The neckline (through points 2 and 4) is hittable to the right of the last point.
  assert.equal(t.hit(d, geo(d), 700, 1000 - 500, 4, api()), true);
});

// ---- shape geometry --------------------------------------------------------------------------------------
test("simplifyPath keeps corners and drops points on straight runs", () => {
  const line = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 2 * i }));
  assert.deepEqual(simplifyPath(line), [0, 49]);
  const zig = [{ x: 0, y: 0 }, { x: 5, y: 0.2 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }];
  assert.deepEqual(simplifyPath(zig, 1), [0, 2, 3, 4]);
  assert.deepEqual(simplifyPath([{ x: 0, y: 0 }]), [0]);
});

test("curves: the bend point is on the curve; the arc passes through all three points", () => {
  const a = { x: 0, y: 0 }, m = { x: 50, y: -40 }, b = { x: 100, y: 0 };
  const pts = curvePoints(a, curveControl(a, m, b), b, 32);
  close(pts[16].x, 50); close(pts[16].y, -40);
  assert.deepEqual(pts[0], a); assert.deepEqual(pts[32], b);
  const o = circleThrough({ x: -10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 });
  close(o.x, 0); close(o.y, 0); close(o.r, 10);
  assert.equal(circleThrough(a, { x: 1, y: 0 }, { x: 2, y: 0 }), null);
  const arc = arcPoints({ x: -10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 });
  close(arc[0].x, -10); close(arc[arc.length - 1].x, 10);
  assert.ok(distToPolyline(arc, 0, 10) < 0.2, "arc goes through the middle point");
  assert.ok(Math.min(...arc.map((p) => p.y)) > -0.5, "and not round the other side");
});

test("rotated rectangle, polygon inside test, smoothing", () => {
  const r = rotatedRect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 3, y: 5 });
  assert.deepEqual(r.map((p) => [Math.round(p.x), Math.round(p.y)]), [[0, 0], [10, 0], [10, 5], [0, 5]]);
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(insidePolygon(sq, 5, 5), true);
  assert.equal(insidePolygon(sq, 15, 5), false);
  const sm = smoothPoints([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }, { x: 30, y: 10 }]);
  assert.deepEqual(sm[0], { x: 0, y: 0 });
  assert.deepEqual(sm[sm.length - 1], { x: 30, y: 10 });
});

test("variable and freehand tools say how they finish", () => {
  for (const id of ["polygon", "polyline", "path"]) {
    const t = getTool(id);
    assert.equal(t.anchors, 0, id);
    assert.ok(t.minAnchors >= 2 && t.maxAnchors <= 2000, id);
  }
  for (const id of ["brush", "highlighter"]) {
    const t = getTool(id);
    assert.equal(t.freehand, true);
    assert.deepEqual(t.handles(), []);
  }
  assert.ok(getTool("highlighter").style.opacity < 1);
});

test("circle and filled polygon hit tests", () => {
  const c = drawing("circle", [{ t: 0, p: 100 }, { t: 60, p: 100 }]);   // centre (0, 900), edge 100 px right
  assert.equal(getTool("circle").hit(c, geo(c), 50, 900, 3, api()), true);            // inside, filled
  assert.equal(getTool("circle").hit(c, geo(c), 150, 900, 3, api()), false);
  const hollow = { ...c, style: { ...c.style, fill: false } };
  assert.equal(getTool("circle").hit(hollow, geo(hollow), 50, 900, 3, api()), false);
  assert.equal(getTool("circle").hit(hollow, geo(hollow), 0, 1000, 3, api()), true);   // on the edge
});

// ---- notes ---------------------------------------------------------------------------------------------
test("pinned note: placed where you click, moved in screen space, kept on screen", () => {
  const t = getTool("screenNote");
  const d0 = drawing("screenNote", [{ t: 120, p: 500 }]);
  const box = { width: 800, height: 600 };
  const d = t.init(d0, {}, { toPx: (a) => ({ x: a.t / 60 * 100, y: 1000 - a.p }), box });
  assert.deepEqual([d.settings.sx, d.settings.sy], [200 / 800, 500 / 600]);
  const m = t.moveBy(d, 80, -60, box);
  close(m.settings.sx, 0.35); close(m.settings.sy, 0.8333333 - 0.1);
  assert.deepEqual(m.anchors, d.anchors);
  const far = t.moveBy(d, 5000, 5000, box);
  assert.ok(far.settings.sx < 1 && far.settings.sy < 1);
  assert.equal(t.moveBy(d, -5000, 0, box).settings.sx, 0);
});

test("text tools are editable and draw a hittable box", () => {
  for (const id of ["note", "callout", "comment", "priceNote", "flagMark", "arrowMarker", "screenNote"]) {
    const t = getTool(id);
    assert.equal(t.editable, true, id);
    const d = drawing(id, Array.from({ length: t.anchors }, (_, i) => ({ t: 120 + i * 120, p: 500 - i * 40 })));
    d.settings.text = "Hello";
    const a = api();
    t.draw(recordCtx().ctx, d, geo(d), a);
    const b = a.boxes.get(d.id);
    assert.ok(b && b.w > 0 && b.h > 0, id);
    assert.equal(t.hit(d, geo(d), b.x + b.w / 2, b.y + b.h / 2, 3, a), true, id);
  }
});

test("price label shows the anchor's price", () => {
  const calls = recordCtx(), d = drawing("priceLabel", [{ t: 0, p: 123.4 }]);
  getTool("priceLabel").draw(calls.ctx, d, geo(d), api());
  assert.ok(calls.text.includes("123.40"));
});

// ---- symbols -------------------------------------------------------------------------------------------
test("trade plan badges are labels, drawn dashed, and searchable", () => {
  const plans = SYMBOLS.filter((s) => s.cat === "plan");
  assert.ok(plans.length >= 6);
  for (const s of plans) {
    assert.ok(s.label && !s.path, s.id);
    assert.match(symbolSvg(s), /stroke-dasharray/);
  }
  for (const s of SYMBOLS.filter((x) => !x.label)) assert.ok(s.path, s.id);
  assert.ok(searchSymbols("planned").length >= 6);
  // The badge draws with its own color by default.
  const d = getTool("symbol").init(drawing("symbol", [{ t: 0, p: 1 }], { symbol: "planStop" }), { styles: {} });
  assert.equal(d.style.color, "#ef5350");
  const calls = recordCtx();
  const a = api();
  getTool("symbol").draw(calls.ctx, d, geo(d), a);
  assert.ok(calls.text.includes("STOP"));
  assert.ok(calls.dashes.some((x) => x.length));
});

// ---- every tool survives drawing, previewing and hit testing --------------------------------------------
test("every tool draws (complete and half-placed) and hit-tests without throwing", () => {
  for (const t of allTools()) {
    if (t.kind === "cursor") continue;
    const n = t.anchors || t.minAnchors || 12;
    const full = Array.from({ length: n }, (_, i) => ({ t: 60 + i * 60, p: 500 + (i % 2 ? 30 : -30) + i }));
    for (const anchors of [full, full.slice(0, 1), full.slice(0, Math.max(1, n - 1))]) {
      let d = drawing(t.id, anchors);
      if (t.init) d = t.init(d, { practiceBalance: 10000, practiceRisk: 1, riskLimit: 2, styles: {} }, { toPx: (a) => ({ x: a.t, y: 1000 - a.p }), box: { width: 800, height: 600 } });
      const a = api();
      assert.doesNotThrow(() => t.draw(recordCtx().ctx, d, geo(d), a), t.id);
      assert.equal(typeof t.hit(d, geo(d), 100, 500, 4, a), "boolean", t.id);
    }
  }
});

test("new groups appear in the toolbar order", () => {
  const ids = GROUPS.map((g) => g.id);
  assert.ok(ids.indexOf("structure") > ids.indexOf("fib"));
  assert.ok(ids.indexOf("patterns") > ids.indexOf("structure"));
  assert.ok(toolsInGroup("structure").length >= 18);
  assert.ok(toolsInGroup("shapes").length >= 12);
  assert.ok(toolsInGroup("text").length >= 9);
});

// ---- helpers ---------------------------------------------------------------------------------------------
function drawing(type, anchors, settings = {}) {
  const t = getTool(type);
  return {
    id: `d-${type}`, schema: 1, type, user: "local", workspace: "default", market: "demo", instance: "x", symbol: "SBX",
    anchors, style: { ...t.style }, settings: { ...t.settings, ...settings }, name: "", visible: true, locked: false, z: 1, group: null, created: 0, modified: 0,
  };
}
const geo = (d) => ({ pts: d.anchors.map((a) => ({ x: (a.t / 60) * 100, y: 1000 - a.p })), box: { width: 800, height: 600 } });
function api() {
  return {
    tick: 0.01, precision: 2, fmtPrice: (p) => (+p).toFixed(2), fmtTime: (t) => String(t), boxes: new Map(), toPx: (a) => ({ x: a.t, y: 1000 - a.p }),
    candles: { times: [0, 60, 120, 180, 240, 300], volumes: [1, 1, 1, 1, 1, 1], tfSec: 60 }, trading: tradingSpec({}), spread: 0,
  };
}

/** A canvas context that records text and dash patterns, and accepts every other call. */
function recordCtx() {
  const text = [], dashes = [];
  const target = {
    measureText: (s) => ({ width: String(s).length * 6 }),
    fillText: (s) => text.push(String(s)),
    setLineDash: (x) => dashes.push(x),
    getLineDash: () => [],
  };
  const ctx = new Proxy(target, {
    get: (o, k) => (k in o ? o[k] : typeof k === "string" && /^[a-z]/.test(k) && !["font", "fillStyle", "strokeStyle", "lineWidth", "globalAlpha", "textAlign", "textBaseline", "lineCap", "lineJoin"].includes(k) ? () => {} : o[k]),
    set: (o, k, v) => { o[k] = v; return true; },
  });
  return { ctx, text, dashes };
}

// Path2D is a browser class; the symbol tool only hands it to ctx.fill/stroke.
globalThis.Path2D ??= class { constructor(d) { this.d = d; } };
