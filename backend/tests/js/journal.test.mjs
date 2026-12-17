// Tests for the trading journal's pure helpers (static/journal/model.js) and autosave.
// Run: node --test backend/tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  esc, fmtMoney, fmtSignedMoney, fmtR, fmtDuration, renderMarkdown, query, monthGrid, shiftMonth, today, isoWeek,
  tfMs, replayFrames, visibleAt, replayStart, checkpoints, loadDrafts, saveLocalDraft, localDraft, pickDraft,
  cleanReview, reviewProgress, promptsFor, firstTradeSteps, outcomeHtml, statusHtml, cmpValue,
} from "../../src/soba/static/journal/model.js";
import { createAutosave } from "../../src/soba/static/journal/autosave.js";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test("money, R and durations: unknown is a dash, never zero", () => {
  assert.equal(fmtMoney("-1234.5"), "−$1,234.50");
  assert.equal(fmtSignedMoney("12"), "+$12.00");
  assert.equal(fmtMoney(null), "—");
  assert.equal(fmtR(null), "—");
  assert.equal(fmtR("-1"), "-1.00R");
  assert.equal(fmtR("2.5"), "+2.50R");
  assert.equal(fmtDuration(59_000), "59s");
  assert.equal(fmtDuration(3_720_000), "1h 2m");
  assert.equal(fmtDuration(null), "—");
});

test("outcome and status are never colour only", () => {
  const h = outcomeHtml({ outcome: "loss", net_pnl: "-5" });
  assert.match(h, /▼/);
  assert.match(h, /\(Loss\)/);
  assert.match(statusHtml("not_reviewed"), /Needs review/);
});

test("markdown escapes HTML before formatting", () => {
  const h = renderMarkdown('<img src=x onerror=alert(1)> **bold** and *it*\n- [x] done\n- item\n1. one\n# Head');
  assert.ok(!h.includes("<img"));
  assert.match(h, /&lt;img/);
  assert.match(h, /<strong>bold<\/strong>/);
  assert.match(h, /<em>it<\/em>/);
  assert.match(h, /☑/);
  assert.match(h, /<ol><li>one<\/li><\/ol>/);
  assert.match(h, /<h4>Head<\/h4>/);
  assert.equal(esc(`"'&`), "&quot;&#39;&amp;");
});

test("query strings skip empty values and join lists", () => {
  assert.equal(query({ a: 1, b: "", c: null, d: ["x", "y"], e: [] }), "?a=1&d=x%2Cy");
  assert.equal(query({}), "");
});

test("calendar month grid starts on Monday and pads the weeks", () => {
  const w = monthGrid("2026-12", [{ day: "2026-12-17", trades: 2, net_pnl: "5.00", result: "profit" }]);
  assert.equal(w[0].length, 7);
  assert.equal(w[0][0], null);                        // 1 Dec 2026 is a Tuesday
  assert.equal(w[0][1].day, "2026-12-01");
  assert.equal(w.flat().find((d) => d?.day === "2026-12-17").trades, 2);
  assert.equal(w.flat().filter(Boolean).length, 31);
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
});

test("practice dates and ISO weeks", () => {
  const t = Date.UTC(2026, 11, 17, 23, 30);
  assert.equal(today("UTC", t), "2026-12-17");
  assert.equal(today("Asia/Tokyo", t), "2026-12-18");   // already the next day there
  assert.equal(isoWeek("2026-12-17"), "2026-W51");
  assert.equal(isoWeek("2027-01-01"), "2026-W53");
  assert.equal(isoWeek("2026-01-01"), "2026-W01");
});

const CHART = {
  tf: "1m",
  opened_sim: 600_000 + 30_000,          // inside the bar that starts at 10 min
  candles: Array.from({ length: 30 }, (_, i) => ({ t: i * 60_000, o: "1", h: "2", l: "0.5", c: "1.5" })),
  markers: [
    { sim_t: 630_000, kind: "entry", side: "buy", price: "1.2", quantity: "1" },
    { sim_t: 900_000, kind: "exit", side: "sell", price: "1.4", quantity: "1" },
  ],
  protection: [
    { sim_t: 630_000, role: "stop_loss", action: "set", price: "1.0" },
    { sim_t: 750_000, role: "stop_loss", action: "moved", price: "1.1" },
  ],
  notes: [{ sim_t: 700_000, body: "x" }],
};

test("replay never shows a bar before it has completely happened", () => {
  assert.equal(tfMs("15m"), 900_000);
  assert.equal(tfMs("4h"), 14_400_000);
  const frames = replayFrames(CHART);
  assert.equal(frames[0], 60_000);
  const v = visibleAt(CHART, 630_000);                   // the moment of entry
  assert.ok(v.candles.every((c) => c.t + 60_000 <= 630_000));
  assert.equal(v.candles.at(-1).t, 540_000);             // the entry's own bar isn't finished
  assert.equal(v.markers.length, 0);                      // the fill is not shown before it happens
  const later = visibleAt(CHART, 720_000);
  assert.equal(later.markers.length, 1);
  assert.equal(later.notes.length, 1);
  assert.equal(later.protection.length, 1);
});

test("replay starts before the entry and checkpoints stop before each decision", () => {
  const s = replayStart(CHART, 5);
  assert.ok(s.cursor <= CHART.opened_sim);
  const cps = checkpoints(CHART);
  assert.deepEqual(cps.map((c) => c.kind), ["entry", "stop_moved", "exit"]);
  for (const c of cps) assert.ok(c.cursor <= c.sim_t, `${c.kind} checkpoint must not reveal the event`);
});

test("drafts: kept on this device, newest copy wins", () => {
  const st = memStorage();
  saveLocalDraft("entry:a", { lesson: "x" }, st);
  assert.deepEqual(localDraft("entry:a", st), { lesson: "x" });
  const local = loadDrafts(st)["entry:a"];
  assert.deepEqual(pickDraft({ lesson: "server" }, local.at - 1000, local), { lesson: "x" });
  assert.deepEqual(pickDraft({ lesson: "server" }, local.at + 1000, local), { lesson: "server" });
  saveLocalDraft("entry:a", null, st);
  assert.equal(localDraft("entry:a", st), null);
  for (let i = 0; i < 120; i++) saveLocalDraft(`k${i}`, { i }, st);
  assert.equal(Object.keys(loadDrafts(st)).length, 100);
});

test("review answers are cleaned before sending", () => {
  assert.deepEqual(cleanReview({ lesson: "a", improve: "", tag_ids: [], emotion_intensity: "3", x: null }), { lesson: "a", emotion_intensity: 3 });
  assert.equal(reviewProgress({}), 0);
  assert.equal(reviewProgress({ plan_adherence: "followed", emotion_before: "calm", lesson: "x" }), 0.5);
});

test("prompts and the first-trade explanation come from the trade itself", () => {
  const prompts = { entry: ["E1", "E2", "E3"], loss: ["L1"], management: ["M1"], exit: ["X1"], lesson: ["S1"] };
  const p = promptsFor({ facts: { outcome: "loss", protection: [{ action: "moved" }] } }, prompts);
  assert.deepEqual(p, ["E1", "E2", "L1", "M1", "X1", "S1"]);
  const f = { direction: "long", quantity: "1", symbol: "SBX", entry_price: "100", exit_price: "90", gross_pnl: "-10", commission: "2", financing: "0", net_pnl: "-12", planned_risk: "12", r_multiple: "-1.00" };
  const steps = firstTradeSteps(f);
  assert.match(steps[0], /bought 1 SBX/);
  assert.match(steps.join(" "), /−\$12\.00 net/);
  assert.match(steps.join(" "), /-1\.00R/);
  assert.match(firstTradeSteps({ ...f, planned_risk: null }).join(" "), /no stop loss/);
});

test("planned-vs-actual cells", () => {
  assert.equal(cmpValue(null), "—");
  assert.equal(cmpValue({ initial: "10", final: "12" }), "10 → 12");
  assert.equal(cmpValue({ initial: "10", final: "10" }), "10");
  assert.equal(cmpValue({ initial: null, final: null }), "none");
  assert.equal(cmpValue({ planned_risk: "40", net_pnl: "-7", r: "-0.18" }), "risk $40.00 · net −$7.00 · -0.18R");
});

function fakeTimers() {
  let id = 0; const q = new Map();
  return {
    setTimeout: (fn) => { q.set(++id, fn); return id; },
    clearTimeout: (i) => q.delete(i),
    run: async () => { const fns = [...q.values()]; q.clear(); for (const f of fns) await f(); },
  };
}

test("autosave: local copy at once, server after a pause, offline keeps the local copy", async () => {
  const st = memStorage(), timers = fakeTimers(), states = [], sent = [];
  let fail = null;
  const a = createAutosave({ key: "k", storage: st, timers, onState: (s) => states.push(s), save: async (v) => { if (fail) throw fail; sent.push(v); } });
  a.change({ lesson: "a" });
  a.change({ lesson: "ab" });
  assert.deepEqual(localDraft("k", st), { lesson: "ab" });
  assert.equal(sent.length, 0);
  await timers.run();
  assert.deepEqual(sent, [{ lesson: "ab" }]);           // only the last version is sent
  assert.equal(a.state, "saved");
  assert.equal(localDraft("k", st), null);              // the server has it now
  fail = Object.assign(new Error("offline"), { status: 0 });
  a.change({ lesson: "abc" });
  await timers.run();
  assert.equal(a.state, "local");
  assert.deepEqual(localDraft("k", st), { lesson: "abc" });
  fail = null;
  await timers.run();                                     // retried later
  assert.equal(a.state, "saved");
  assert.deepEqual(sent.at(-1), { lesson: "abc" });
  fail = Object.assign(new Error("Too long"), { status: 422 });
  a.change({ lesson: "x" });
  await a.flush();
  assert.equal(a.state, "failed");
  assert.ok(states.includes("saving"));
});
