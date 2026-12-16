// Tests for drawing tools stage 5: drawing management (layer order, groups, timeframe visibility,
// shortcuts, style presets, coordinate editing). Run with: node --test backend/tests/js/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TIMEFRAMES, visibleOn, sanitizeTfs, reorder, nextGroupName, effectiveShortcuts, findConflict, comboFromEvent,
  sanitizeShortcuts, sanitizeStylePresets, pickStyle, fmtUtc, parseUtc,
} from "../../src/soba/static/drawings/manage.js";
import { validateDrawing, SCHEMA } from "../../src/soba/static/drawings/store.js";
import { sanitizePrefs } from "../../src/soba/static/drawings/prefs.js";
import { allTools } from "../../src/soba/static/drawings/registry.js";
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

const ds = (...zs) => zs.map((z, i) => ({ id: String.fromCharCode(97 + i), z }));   // a, b, c... with these z
const order = (list, z) => [...list].map((d) => ({ ...d, z: z.get(d.id) ?? d.z })).sort((a, b) => a.z - b.z).map((d) => d.id).join("");

test("layer order: front, back, forward, backward", () => {
  const list = ds(1, 2, 3, 4);                                  // a b c d, bottom to top
  assert.equal(order(list, reorder(list, ["a"], "front")), "bcda");
  assert.equal(order(list, reorder(list, ["d"], "back")), "dabc");
  assert.equal(order(list, reorder(list, ["a"], "forward")), "bacd");
  assert.equal(order(list, reorder(list, ["c"], "backward")), "acbd");
  assert.equal(order(list, reorder(list, ["a", "b"], "forward")), "cabd");    // moved together
  assert.equal(order(list, reorder(list, ["d"], "forward")), "abcd");          // already on top
  assert.equal(reorder(list, ["d"], "forward").size, 0);
  // Gaps and duplicates in z are renumbered 1..n.
  const messy = ds(5, 5, 9);
  assert.deepEqual([...reorder(messy, ["a"], "front").values()].sort(), [1, 2, 3]);
});

test("group names and timeframe visibility", () => {
  assert.equal(nextGroupName([{ group: "Group 1" }, { group: null }, { group: "Group 3" }]), "Group 2");
  assert.equal(nextGroupName([]), "Group 1");
  assert.equal(visibleOn({ tfs: null }, "5m"), true);
  assert.equal(visibleOn({ tfs: ["1h", "4h"] }, "5m"), false);
  assert.equal(visibleOn({ tfs: ["1h", "4h"] }, "1h"), true);
  assert.equal(visibleOn({ tfs: [] }, "1h"), false);
  assert.deepEqual(sanitizeTfs(["4h", "1m", "2w"]), ["1m", "4h"]);
  assert.equal(sanitizeTfs([...TIMEFRAMES]), null);
  assert.equal(sanitizeTfs("1h"), null);
});

test("saved drawings keep their timeframes; old ones show everywhere", () => {
  const base = { id: "x", schema: SCHEMA, type: "trendLine", market: "demo", symbol: "SBX", anchors: [{ t: 1, p: 2 }] };
  assert.equal(validateDrawing(base).tfs, null);
  assert.deepEqual(validateDrawing({ ...base, tfs: ["1h", 5, "4h"] }).tfs, ["1h", "4h"]);
});

test("shortcuts: defaults, your changes, conflicts, reserved keys", () => {
  const tools = allTools();
  const def = effectiveShortcuts(tools, {});
  assert.deepEqual(def.get("trendLine"), { code: "KeyT", alt: true, shift: false });
  // No two tools share a default.
  const seen = new Set();
  for (const sc of def.values()) { const k = `${sc.code}${sc.shift}`; assert.ok(!seen.has(k), k); seen.add(k); }
  const mine = effectiveShortcuts(tools, { trendLine: null, circle: { code: "KeyO", alt: true } });
  assert.equal(mine.has("trendLine"), false);
  assert.deepEqual(mine.get("circle"), { code: "KeyO", alt: true, shift: false });
  assert.deepEqual(findConflict({ code: "KeyH", alt: true, shift: false }, def), { id: "horizontalLine" });
  assert.equal(findConflict({ code: "KeyH", alt: true, shift: false }, def, "horizontalLine"), null);
  assert.ok(findConflict({ code: "KeyR", alt: true, shift: false }, def).reserved);
  assert.equal(findConflict({ code: "KeyH", alt: true, shift: true }, def), null);
});

test("a shortcut must be Alt + a letter or digit", () => {
  assert.deepEqual(comboFromEvent({ altKey: true, code: "KeyQ", shiftKey: true }), { code: "KeyQ", alt: true, shift: true });
  assert.deepEqual(comboFromEvent({ altKey: true, code: "Digit3" }), { code: "Digit3", alt: true, shift: false });
  assert.equal(comboFromEvent({ altKey: false, code: "KeyQ" }), null);
  assert.equal(comboFromEvent({ altKey: true, metaKey: true, code: "KeyQ" }), null);
  assert.equal(comboFromEvent({ altKey: true, code: "Space" }), null);
  assert.deepEqual(sanitizeShortcuts({ trendLine: null, circle: { code: "KeyO" }, nope: { code: "KeyZ" }, ray: { code: "F1" } }, (id) => id !== "nope"),
    { trendLine: null, circle: { code: "KeyO", alt: true, shift: false } });
});

test("style presets keep only style keys, and prefs load them safely", () => {
  assert.deepEqual(pickStyle({ color: "#fff", width: 2, evil: "x" }), { color: "#fff", width: 2 });
  assert.deepEqual(sanitizeStylePresets({ trendLine: { Bold: { width: 4, x: 1 } }, ghost: { a: {} } }, (id) => id === "trendLine"),
    { trendLine: { Bold: { width: 4 } } });
  const p = sanitizePrefs({ favorites: ["trendLine", "trendLine", "ghost", 3], favoritesBar: false, shortcuts: "bad", stylePresets: null }, (id) => id !== "ghost");
  assert.deepEqual(p.favorites, ["trendLine"]);
  assert.equal(p.favoritesBar, false);
  assert.deepEqual(p.shortcuts, {});
  assert.deepEqual(p.stylePresets, {});
  assert.equal(sanitizePrefs(null).favoritesBar, true);
});

test("coordinate times as UTC text, both ways", () => {
  const t = Date.UTC(2026, 11, 16, 1, 30, 15) / 1000;
  assert.equal(fmtUtc(t), "2026-12-16 01:30:15");
  assert.equal(parseUtc("2026-12-16 01:30:15"), t);
  assert.equal(parseUtc("2026-12-16T01:30"), t - 15);
  assert.equal(parseUtc("2026-02-30 10:00"), null);
  assert.equal(parseUtc("2026-12-16 24:00"), null);
  assert.equal(parseUtc("yesterday"), null);
});
