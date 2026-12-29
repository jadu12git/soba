// Tests for Performance Analytics' pure helpers (static/analytics/model.js).
// Run: node --test backend/tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESETS, SECTIONS, CARDS, defaultFilters, toQuery, activeTradeFilters, scopeText, fmtPct, fmtNum, signedHtml,
  changeText, valueText, extent, niceTicks, scale, downsample, nearest, zoomWindow, panWindow, describeSeries,
  visibleCards, orderedSections, sampleBadge, heatColor,
} from "../../src/soba/static/analytics/model.js";

test("filters become query params: lists joined, empties dropped, dates only for custom", () => {
  const f = { ...defaultFilters(), symbol: ["SBX", "KITE"], direction: "long", outcome: "", mistake: [], from: "2026-12-01", to: "2026-12-05" };
  assert.deepEqual(toQuery(f, "acc_1"), { account_id: "acc_1", period: "current", preset: "all", basis: "practice", symbol: "SBX,KITE", direction: "long" });
  const c = toQuery({ ...f, preset: "custom" }, "acc_1");
  assert.equal(c.from, "2026-12-01");
  assert.equal(c.to, "2026-12-05");
  // "all practice accounts" drops the account and the period
  const all = toQuery({ ...f, scope: "everything" }, "acc_1");
  assert.equal(all.account_id, undefined);
  assert.equal(all.period, undefined);
});

test("default filters follow saved preferences", () => {
  assert.deepEqual(defaultFilters({ default_preset: "30d", basis: "sim" }), { period: "current", preset: "30d", basis: "sim" });
  assert.equal(PRESETS.length, 8);
  assert.deepEqual(activeTradeFilters({ symbol: ["SBX"], direction: null, mistake: [], preset: "7d" }), ["symbol"]);
});

test("scope text joins the server's labels", () => {
  assert.equal(scopeText({ scope: "Practice account", period: { label: "Last 7 days" }, basis_label: "Practice dates" }), "Practice account · Last 7 days · Practice dates");
  assert.equal(scopeText(null), "");
});

test("formatting never invents numbers", () => {
  assert.equal(fmtPct(null), "—");
  assert.equal(fmtPct("33.3"), "33.3%");
  assert.equal(fmtNum(undefined), "—");
  assert.equal(fmtNum("1.234", 1), "1.2");
  assert.equal(valueText(null, "money"), "—");
  assert.equal(valueText("12.5", "%"), "12.5%");
  assert.equal(valueText("0.5", "R"), "0.50R");
});

test("gains and losses carry a symbol and a word, not only colour", () => {
  const up = signedHtml("12.00"), down = signedHtml("-3.50"), flat = signedHtml("0.00");
  assert.match(up, /▲/); assert.match(up, /gain/); assert.match(up, /pos/);
  assert.match(down, /▼/); assert.match(down, /loss/);
  assert.match(flat, /■/); assert.match(flat, /flat/);
  assert.match(signedHtml(null), /—/);
});

test("comparison: rates change in percentage points, relative change only when meaningful", () => {
  assert.equal(changeText({ abs_change: "12.5", change_unit: "pp", rel_change_pct: "50.0" }), "+12.5 pp (+50.0% relative)");
  assert.equal(changeText({ abs_change: "-5", change_unit: "pp", rel_change_pct: null }), "-5.0 pp");
  assert.equal(changeText({ abs_change: "20.00", unit: "money", rel_change_pct: null }), "+$20.00");
  assert.equal(changeText({ abs_change: null }), "—");
});

test("chart scales and ticks", () => {
  assert.deepEqual(extent([3, 1, 2]), [1, 3]);
  assert.deepEqual(extent([]), [0, 1]);
  const [lo, hi] = extent([5, 5]);
  assert.ok(lo < 5 && hi > 5);
  assert.deepEqual(niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(niceTicks(-1, 1, 4), [-1, -0.5, 0, 0.5, 1]);
  const s = scale(0, 10, 100, 200);
  assert.equal(s(5), 150);
  assert.equal(scale(1, 1, 0, 10)(1), 5);
});

test("downsampling keeps the first, last and every bucket's extremes", () => {
  const pts = Array.from({ length: 10_000 }, (_, i) => ({ t: i, v: Math.sin(i / 50) * 100 + (i === 4321 ? 1000 : 0) }));
  const d = downsample(pts, 600);
  assert.ok(d.length <= 700, `kept ${d.length}`);
  assert.equal(d[0], pts[0]);
  assert.equal(d[d.length - 1], pts[pts.length - 1]);
  assert.ok(d.some((p) => p.t === 4321), "the spike survives");
  for (let i = 1; i < d.length; i++) assert.ok(d[i].t >= d[i - 1].t, "stays in time order");
  assert.equal(downsample(pts.slice(0, 5), 600).length, 5);
});

test("nearest point lookup", () => {
  const xs = [0, 10, 20, 30];
  assert.equal(nearest(xs, 14), 1);
  assert.equal(nearest(xs, 16), 2);
  assert.equal(nearest(xs, -5), 0);
  assert.equal(nearest(xs, 99), 3);
  assert.equal(nearest([], 1), -1);
});

test("zoom and pan stay inside the data", () => {
  const full = [0, 1000];
  const z = zoomWindow(full, 500, 0.5, full);
  assert.deepEqual(z, [250, 750]);
  assert.deepEqual(zoomWindow(z, 500, 4, full), [0, 1000]);
  const p = panWindow([250, 750], 400, full);
  assert.deepEqual(p, [500, 1000]);
  assert.deepEqual(panWindow([250, 750], -999, full), [0, 500]);
  const tiny = zoomWindow(full, 10, 0.000001, full);
  assert.ok(tiny[1] - tiny[0] >= 1, "never zooms to nothing");
});

test("series descriptions for screen readers", () => {
  assert.equal(describeSeries("Equity", []), "Equity: no data.");
  const t = describeSeries("Equity", [{ t: 1, v: "10" }, { t: 2, v: "8" }, { t: 3, v: "12" }], (v) => `$${v}`);
  assert.equal(t, "Equity: 3 points, from $10 to $12; lowest $8, highest $12.");
});

test("beginner and advanced layouts show the same cards' numbers; advanced shows more", () => {
  const b = visibleCards("beginner"), a = visibleCards("advanced");
  assert.ok(b.every((k) => a.includes(k)));
  assert.ok(a.length > b.length);
  assert.ok(b.includes("net") && b.includes("win_rate") && b.includes("drawdown") && b.includes("review_rate"));
  assert.ok(!visibleCards("advanced", ["net"]).includes("net"));
  for (const k of a) assert.ok(CARDS[k].def, `${k} has a definition`);
});

test("section order: saved order first, unknown ignored, missing appended", () => {
  const o = orderedSections(["reports", "nope", "risk"]).map(([id]) => id);
  assert.equal(o[0], "reports");
  assert.equal(o[1], "risk");
  assert.equal(o.length, SECTIONS.length);
  assert.ok(!o.includes("nope"));
});

test("sample-size badges warn on small samples", () => {
  assert.equal(sampleBadge(null), "");
  assert.match(sampleBadge({ n: 3, level: "insufficient", text: "Only 3 trades" }), /low/);
  assert.match(sampleBadge({ n: 3, level: "insufficient", text: "Only 3 trades" }), /⚠/);
  assert.match(sampleBadge({ n: 50, level: "ok", text: "50 trades" }), /an-sample ok/);
});

test("heat-map colours: neutral at zero, green up, red down, stronger with size", () => {
  assert.equal(heatColor(0, 10), "var(--bg3)");
  assert.match(heatColor(5, 10), /^rgba\(76,175,143/);
  assert.match(heatColor(-5, 10), /^rgba\(239,107,103/);
  const a = +heatColor(2, 10).split(",")[3].slice(0, -1), b = +heatColor(10, 10).split(",")[3].slice(0, -1);
  assert.ok(b > a);
});

test("time ticks get finer as you zoom in; simulated time is UTC", async () => {
  const { timeTick } = await import("../../src/soba/static/analytics/model.js");
  const t = Date.UTC(2026, 11, 17, 23, 46, 39);
  assert.match(timeTick(t, [t - 60_000, t], true), /23:46:39/);
  assert.match(timeTick(t, [t - 3_600_000, t], true), /^23:46$/);
  assert.match(timeTick(t, [t - 10 * 86_400_000, t], true), /Dec/);
});
