// Tests for the settings: the store, search, look, formats, messages, shortcuts, workspaces, risk form.
// Run from the repo root with:  node --test backend/tests/js/*.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const at = (p) => new URL(`../../src/soba/${p}`, import.meta.url);
const { createStore, check, ownerMark, CACHE_KEY } = await import(at("static/settings/store.js"));
const { buildIndex, search, SUGGESTIONS } = await import(at("static/settings/search.js"));
const { contrast, accentShades, effectiveTheme, setTheme } = await import(at("static/theme.js"));
const { chartOptions } = await import(at("static/chart-look.js"));
const F = await import(at("static/format.js"));
const { inQuiet, decide } = await import(at("static/notify.js"));
const K = await import(at("static/shortcuts.js"));
const { PRESETS, sameArrangement, createWorkspaces } = await import(at("static/settings/workspaces.js"));
const { discipline, collect, FIELDS } = await import(at("static/settings/accounts.js"));
const { QUESTIONS, result } = await import(at("static/settings/guide.js"));
const { rank } = await import(at("static/settings/palette.js"));
const { createIndicatorState } = await import(at("static/indicators/state.js"));
const { createClient } = await import(at("static/trading/client.js"));
await import(at("static/indicators/catalog.js"));
const registry = JSON.parse(readFileSync(at("settings/registry.json"), "utf8"));

const memory = (start = {}) => { const m = { ...start }; return { m, getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); } }; };
const fail = (status, message = "no", errors) => Object.assign(new Error(message), { status, errors });

/** A small settings server: PATCH and GET, with a switch for failures. */
function fake() {
  const s = { rev: 0, values: {}, calls: [], down: null };
  s.req = async (method, path, body) => {
    s.calls.push([method, path, body]);
    if (s.down) throw s.down;
    if (method === "GET") return { rev: s.rev, values: { ...s.values }, unavailable: s.unavailable ?? {}, issues: [], revs: {} };
    s.rev += 1; const overwrote = {};
    for (const [k, v] of Object.entries(body.changes)) { if (k in s.values && JSON.stringify(s.values[k]) !== JSON.stringify(body.was[k])) overwrote[k] = s.values[k]; s.values[k] = v; }
    return { rev: s.rev, applied: body.changes, conflicts: {}, overwrote };
  };
  return s;
}
const store = (server, storage = memory(), owner = () => "me") => createStore({ registry, storage, req: server.req, owner, setTimeout: () => 0, clearTimeout: () => {} });

// ---- store
test("a setting shows at once, is checked, and is sent together with others", async () => {
  const f = fake(), s = store(f); await s.load();
  const seen = []; s.onChange((ids, why) => { if (ids.size) seen.push([...ids], why); });
  assert.equal((await s.set({ "chart.grid": "none", "chart.bar_spacing": 9 })).ok, true);
  assert.equal(s.get("chart.grid"), "none"); assert.equal(f.values["chart.grid"], undefined);
  assert.equal(s.waiting("chart.grid"), true);
  await s.flush();
  assert.deepEqual(f.values, { "chart.grid": "none", "chart.bar_spacing": 9 });
  assert.equal(f.calls.filter(([m]) => m === "PATCH").length, 1);
  const bad = await s.set({ "chart.grid": "diagonal", "no.such": 1, "chart.bar_spacing": 1000 });
  assert.deepEqual(Object.keys(bad.errors).sort(), ["chart.bar_spacing", "chart.grid", "no.such"]);
  assert.equal(s.get("chart.grid"), "none");
});

test("without a connection changes wait and are sent later, also after a reload", async () => {
  const f = fake(), mem = memory(), s = store(f, mem); await s.load();
  f.down = fail(0); await s.set({ "chart.grid": "none" }); await s.flush();
  assert.deepEqual([s.status.state, s.status.waiting, s.get("chart.grid")], ["offline", 1, "none"]);
  f.down = null; const again = store(f, mem);
  assert.equal(again.get("chart.grid"), "none"); await again.load(); await again.flush();
  assert.deepEqual([again.status.state, f.values["chart.grid"]], ["saved", "none"]);
});

test("a refused change goes back and says why", async () => {
  const f = fake(), s = store(f), notes = []; await s.load(); s.onNote((n) => notes.push(n));
  f.down = fail(422, "no", [{ field: "chart.grid", message: "Not this one" }]);
  await s.set({ "chart.grid": "none" }); await s.flush();
  assert.equal(s.get("chart.grid"), "both"); assert.match(notes[0].text, /Not this one/);
});

test("permissions: the server first, never kept in the browser, never shown as changed when it failed", async () => {
  const f = fake(), mem = memory(), s = store(f, mem); await s.load();
  f.down = fail(0);
  const r = await s.set({ "coach.may_trades": true });
  assert.equal(r.ok, false); assert.equal(s.get("coach.may_trades"), false); assert.match(r.errors["coach.may_trades"], /Nothing was changed/);
  f.down = null; assert.equal((await s.set({ "coach.may_trades": true })).ok, true);
  assert.equal(s.get("coach.may_trades"), true); assert.doesNotMatch(mem.m[CACHE_KEY], /may_trades/);
});

test("device settings stay on the device", async () => {
  const f = fake(), s = store(f); await s.load();
  await s.set({ "appearance.font_scale": 120 }); await s.flush();
  assert.equal(s.get("appearance.font_scale"), 120); assert.equal(f.calls.some(([m]) => m === "PATCH"), false);
});

test("another device's change arrives, and an overwritten one is mentioned", async () => {
  const f = fake(), s = store(f), notes = []; await s.load(); s.onNote((n) => notes.push(n));
  f.values["chart.grid"] = "horizontal"; f.rev = 5; s.remote(5); await new Promise((r) => setTimeout(r));
  assert.equal(s.get("chart.grid"), "horizontal");
  f.values["chart.grid"] = "vertical"; await s.set({ "chart.grid": "none" }); await s.flush();
  assert.equal(notes[0].kind, "overwrote"); assert.equal(s.get("chart.grid"), "none");
});

test("someone else in this browser never gets the last person's settings (and the page starts)", () => {
  const f = fake(), mem = memory({ [CACHE_KEY]: JSON.stringify({ version: 1, who: "ana", rev: 4, values: { "chart.grid": "none" }, device: { "appearance.font_scale": 120 }, pending: { "chart.scale": { v: "log", was: "normal" } } }) });
  const s = store(f, mem, () => "ben");
  assert.deepEqual([s.get("chart.grid"), s.get("chart.scale"), s.get("appearance.font_scale"), s.status.waiting], ["both", "normal", 120, 0]);
  assert.notEqual(ownerMark("soba_a"), ownerMark("soba_b")); assert.doesNotMatch(ownerMark("soba_secret"), /secret/);
});

test("damaged browser storage falls back to defaults", () => {
  for (const raw of ["{{{", "null", '{"version":99}', JSON.stringify({ version: 1, values: { "chart.grid": 7, old: 1 }, device: null, pending: { "chart.scale": null } })]) assert.equal(store(fake(), memory({ [CACHE_KEY]: raw })).get("chart.grid"), "both");
  const full = { getItem: () => null, setItem() { throw new Error("full"); } };
  assert.doesNotThrow(() => store(fake(), full).set({ "chart.grid": "none" }));
});

test("one listener that fails doesn't stop the others", async () => {
  const s = store(fake()); let n = 0; const was = console.error; console.error = () => {};
  try { s.onChange(() => { throw new Error("broken"); }); s.onChange((ids) => { n += ids.size; }); await s.set({ "chart.grid": "none" }); } finally { console.error = was; }
  assert.equal(n, 1);
});

test("every default passes its own check", () => { for (const d of registry.settings) assert.equal(check(d, d.default).ok, true, d.id); });

// ---- search
test("search finds settings by title, by everyday words, and says nothing for nonsense", () => {
  const ix = buildIndex(registry), first = (q) => search(ix, q)[0]?.id;
  assert.equal(first("dark mode"), "appearance.theme"); assert.equal(first("candle width"), "chart.bar_spacing");
  assert.ok(search(ix, "colour blind").some((e) => e.id === "accessibility.pnl_colors"));
  assert.deepEqual(search(ix, "qqqq"), []); assert.deepEqual(search(ix, "  "), []);
  for (const s of SUGGESTIONS) assert.ok(search(ix, s).length, s);
  assert.equal(ix.some((e) => registry.settings.find((s) => s.id === e.id)?.hidden), false);
});

// ---- look
test("every offered accent stays readable, also a white or a black one", () => {
  const offered = registry.settings.find((s) => s.id === "appearance.accent").options.map(([c]) => c);
  for (const a of [...offered, "#ffffff", "#000000", "#ffff00"]) for (const dark of [true, false]) {
    const v = accentShades(a, dark);
    assert.ok(contrast(v["--accent-fg"], dark ? "#232834" : "#eceff3") >= 4.5, `${a} ${dark}`); assert.ok(contrast(v["--on-accent"], a) >= 4.5, a);
  }
});
test("the accent and the theme never touch the colors of profit, loss, buy and sell", () => {
  const set = {}, root = { dataset: {}, style: { setProperty: (k, v) => { set[k] = v; } } };
  globalThis.document ??= {}; globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => "" });
  setTheme({ theme: "light", accent: "#26a69a", contrast: "off", motion: "off", pnl: "standard", density: "comfortable", fontScale: 100 }, root);
  assert.equal(Object.keys(set).some((k) => /up|down|buy|sell|warn|profit|loss/.test(k)), false); assert.equal(root.dataset.theme, "light");
  assert.equal(effectiveTheme("nonsense"), "dark");
});
test("chart settings become chart options", () => {
  const d = Object.fromEntries(registry.settings.map((s) => [s.id, s.default]));
  const o = chartOptions({ ...d, "chart.grid": "horizontal", "chart.scale_side": "left", "chart.wheel": "off" });
  assert.deepEqual([o.grid.vertLines.visible, o.grid.horzLines.visible, o.leftPriceScale.visible, o.rightPriceScale.visible, o.handleScale.mouseWheel, o.handleScroll.mouseWheel], [false, true, true, false, false, false]);
});

// ---- formats
test("dates, times and numbers follow the choice, the moment never changes", () => {
  const ms = Date.UTC(2026, 0, 5, 15, 4, 9);
  assert.equal(F.chartTime(ms), "2026-01-05 15:04 UTC"); assert.equal(F.chartTick(ms, 3), null);
  F.setFormat({ clock: "12", date: "mdy", numbers: "de", market: "local", timezone: "Asia/Tokyo" });
  assert.match(F.chartTime(ms), /^01\/06\/2026 12:04 AM /); assert.equal(F.num("1234567.50"), "1.234.567,50"); assert.equal(F.num(-1234.5, 2), "-1.234,50");
  assert.equal(F.chartTick(Date.UTC(2026, 0, 5), 2), "01/05 9:00 AM"); assert.equal(F.minutesNow(ms), 4);
  F.setFormat({ clock: "24", date: "iso", numbers: "en", market: "utc", timezone: "" });
  assert.equal(F.num(null), ""); assert.equal(F.num("n/a"), "n/a");
});

// ---- messages
test("quiet hours can pass midnight and never hide a warning about the account", () => {
  assert.deepEqual([inQuiet(1400, "22:00", "07:00"), inQuiet(100, "22:00", "07:00"), inQuiet(600, "22:00", "07:00"), inQuiet(600, "09:00", "09:00")], [true, true, false, false]);
  const p = { quiet: true, from: "22:00", to: "07:00", sound: true, sounds: { fill: true, warning: true, message: true }, desktop: true, duration: 5 };
  assert.deepEqual(decide({ event: "fill" }, p, true, 0), { show: false, important: false, sound: null, desktop: false, ms: 5000 });
  const a = decide({ event: "margin", always: true }, p, true, 0);
  assert.deepEqual([a.show, a.sound, a.desktop], [true, "warning", true]);
  assert.equal(decide({}, p, false, 0).show, true);       // an answer to something you just did
  assert.equal(decide({ event: "fill" }, { ...p, quiet: false }, false, 0).desktop, false);
});

// ---- shortcuts
test("shortcuts: one spelling, conflicts found, browser keys refused", () => {
  assert.equal(K.cleanKeys("Shift+Alt+KeyA"), "Alt+Shift+KeyA");
  for (const bad of ["Alt+Alt+KeyA", "Ctrl+KeyA", "KeyAA", "<b>", 5, "x".repeat(50)]) assert.equal(K.cleanKeys(bad), null);
  assert.equal(K.keysText("Mod+Shift+KeyK", true), "⌘⇧K"); assert.equal(K.keysText("Mod+Slash", false), "Ctrl+/");
  let ran = 0; const off = K.registerShortcut({ id: "a", label: "First", keys: "Alt+KeyA", run: () => { ran += 1; } }); K.registerShortcut({ id: "b", label: "Second", keys: "KeyB", run: () => { ran += 10; } });
  assert.equal(K.conflict("Alt+KeyA", "b").id, "a"); assert.equal(K.conflict("Alt+KeyA", "a"), null); assert.equal(K.conflict("Mod+KeyT").hard, true); assert.equal(K.conflict("nonsense").hard, true);
  const press = (code, o = {}) => K.handleKey({ code, target: null, preventDefault() {}, ...o });
  assert.equal(press("KeyA", { altKey: true }), true); K.setCustomShortcuts({ a: "", b: "bad key" }); assert.equal(press("KeyA", { altKey: true }), false);
  assert.equal(press("KeyB"), true); K.setCustomShortcuts({}, false); assert.equal(press("KeyB"), false); assert.equal(press("KeyA", { altKey: true, repeat: true }), false);
  assert.equal(ran, 11); off(); K.setCustomShortcuts({});
});

// ---- workspaces
test("presets only use what exists, and no preset changes a sensitive or trading-safety setting", () => {
  const defs = new Map(registry.settings.map((s) => [s.id, s]));
  assert.equal(PRESETS.length, 8);
  for (const p of PRESETS) {
    for (const [k, v] of Object.entries(p.values)) { assert.ok(defs.get(k)?.workspace, `${p.id} ${k}`); assert.equal(check(defs.get(k), v).ok, true, k); assert.ok(!defs.get(k).sensitive); }
    const s = createIndicatorState(memory()); assert.equal(s.applyLayout({ instances: p.indicators.map(([id, params], i) => ({ uid: `i${i + 1}`, id, params })), panes: [] }).added, p.indicators.length, p.id);
  }
  for (const id of ["trading.one_click", "coach.may_trades", "appearance.theme"]) if (defs.get(id).sensitive) assert.ok(!defs.get(id).workspace, id);
});
test("an arrangement put on screen is the same one when it is read back", async () => {
  const f = fake(), s = store(f); await s.load();
  const app = { state: { tf: "1h", symbol: "SBX", tfPicker: { select: (t) => { app.state.tf = t; } } }, typePicker: { value: "candles", optionsFor: () => ({}), select(t) { this.value = t; } }, indicators: { state: createIndicatorState(memory()) }, sidebar: { module: null, modules: [{ id: "watch" }], show(m) { this.module = m; }, close() { this.module = null; } }, selectSymbol() {} };
  const ws = createWorkspaces({ store: s, req: f.req, app, storage: memory() }), before = ws.capture();
  await ws.open("preset:technical"); const mine = ws.capture();
  assert.equal(mine.indicators.instances.length, 5); assert.equal(s.get("app.active_workspace"), "preset:technical");
  await ws.open("preset:minimal"); assert.equal(sameArrangement(ws.capture(), mine), false);
  await ws.apply(mine); assert.equal(sameArrangement(ws.capture(), mine), true);
  await ws.back(); await ws.apply(before); assert.equal(sameArrangement(ws.capture(), before), true);
  await ws.apply({ values: { "coach.may_trades": true, "trading.one_click": true, "chart.grid": "sideways" }, panel: "nowhere" });
  assert.deepEqual([s.get("coach.may_trades"), s.get("trading.one_click"), s.get("chart.grid")], [false, false, s.get("chart.grid")]);
  await assert.rejects(ws.open("gone"));
});

// ---- risk form, guide, palette
test("the risk form: a rule that is on needs its number", () => {
  const rules = Object.keys(FIELDS).map((id) => ({ id, title: id })), form = { mode_positions: "enforce", max_positions: "3", mode_stop_loss: "warn" };
  const read = (n) => form[n] ?? (n.startsWith("mode_") ? "off" : "");
  const b = collect(rules, read); assert.deepEqual([b.max_positions, b.require_stop_loss, b.require_plan, b.max_risk_pct, b.modes.positions], [3, true, false, null, "enforce"]);
  for (const v of ["", "0", "-1", "2.5", "abc", "Infinity"]) { form.max_positions = v; assert.throws(() => collect(rules, read), v || "empty"); }
  const d = discipline({ equity: "10000" }); assert.deepEqual([d.values.max_daily_loss, d.values.max_drawdown], ["300", "1000"]);
  for (const id of Object.keys(d.modes)) assert.ok(FIELDS[id], id);
});
test("the guide only sets ordinary settings that exist", () => {
  assert.deepEqual(result({}), { values: {}, workspace: null });
  const defs = new Map(registry.settings.map((s) => [s.id, s]));
  for (const q of QUESTIONS) for (const [k, , v] of q.o) { for (const [id, x] of Object.entries(v ?? {})) assert.equal(!defs.get(id).sensitive && check(defs.get(id), x).ok, true, id); if (q.id === "style") assert.ok(PRESETS.some((p) => p.id === k)); }
});
test("the command palette ranks the closest words first and needs all of them", () => {
  const e = [{ label: "Open journal", group: "Go to" }, { label: "Journal", group: "Go to" }, { label: "Theme", extra: "dark light", group: "Settings" }];
  assert.deepEqual(rank(e, "journal").map((x) => x.label), ["Journal", "Open journal"]); assert.deepEqual(rank(e, "theme dark").map((x) => x.label), ["Theme"]); assert.deepEqual(rank(e, "theme journal"), []);
});

// ---- signed out elsewhere
test("after being signed out elsewhere nothing is asked any more and no new profile is made", async () => {
  let n = 0; const mem = memory({ "soba.trading.v1": JSON.stringify({ token: "soba_x" }) }), was = globalThis.fetch;
  globalThis.fetch = async () => { n += 1; return { ok: false, status: 401, text: async () => JSON.stringify({ code: "session_ended", detail: "Signed out on another device" }) }; };
  try {
    const c = createClient({ storage: mem }); let told = "";
    c.onEnded((t) => { told = t; });
    await assert.rejects(c.req("GET", "/v1/accounts")); await assert.rejects(c.req("GET", "/v1/accounts"));
    assert.equal(n, 1); assert.match(told, /Signed out/);
  } finally { globalThis.fetch = was; }
});
