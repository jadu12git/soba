// Tests for the Trading Challenges' pure helpers (static/challenges/model.js) and for the trading
// client's rule that a challenge account is never created or replaced by the page.
// Run: node --test backend/tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUS, accountTitle, createDeduper, describeEquity, duration, emptyFilters, equivalent, eventNotice, filterCatalog,
  getPath, groupFills, liveOf, liveSummary, primaryAction, recommend, replayAt, scopeOptions, setPath, shortPrice, spread,
  stepOf, stepPath, timelineRow, usd,
} from "../../src/soba/static/challenges/model.js";
import { catchUp } from "../../src/soba/static/trading/model.js";
import { createClient } from "../../src/soba/static/trading/client.js";

const ch = (id, o = {}) => ({
  id, name: id, summary: "", category: "risk", category_name: "Risk", difficulty: "beginner", learning_objective: "",
  balance: "10000", est_minutes: 30, environments: ["mixed"], skills: ["risk"], instruments: ["SPX500"], major_rules: [], history: null, ...o,
});

test("every status has a word and a symbol, and a sensible main button", () => {
  for (const [id, s] of Object.entries(STATUS)) assert.ok(s.label && s.icon, id);
  assert.equal(primaryAction({ status: "active" }).label, "Continue Challenge");
  assert.equal(primaryAction({ status: "awaiting_next_phase", phase: 1 }).label, "Set up phase 2");
  assert.equal(primaryAction({ status: "failed" }).act, "report");
  assert.equal(primaryAction({ status: "created" }), null);
});

test("the account indicator names the challenge, and the phase only when there are several", () => {
  assert.equal(accountTitle({ name: "The $100K Evaluation", phases: 1, phase: 1 }), "Challenge Account — The $100K Evaluation");
  assert.equal(accountTitle({ name: "Two", phases: 2, phase: 1 }), "Challenge Account — Two — Phase 1");
});

test("money and durations read naturally", () => {
  assert.equal(usd("5000.00"), "$5,000");
  assert.equal(usd("97986.30"), "$97,986.30");
  assert.equal(usd(null), "—");
  assert.equal(duration(90 * 60_000), "1 h 30 min");
  assert.equal(shortPrice("5377.353428571428"), "5377.35343");
  assert.equal(shortPrice(null), "—");
});

test("catalog filters combine and search looks at rules and instruments", () => {
  const list = [
    ch("a", { balance: "100000", est_minutes: 120, major_rules: ["Trailing drawdown $3,000"] }),
    ch("b", { difficulty: "advanced", instruments: ["EURUSD"] }),
    ch("c", { category: "plan", history: { state: "passed" } }),
  ];
  const ids = (f) => filterCatalog(list, { ...emptyFilters(), ...f }).map((c) => c.id);
  assert.deepEqual(ids({}), ["a", "b", "c"]);
  assert.deepEqual(ids({ q: "trailing 3,000" }), ["a"]);
  assert.deepEqual(ids({ q: "eurusd", difficulty: "beginner" }), []);
  assert.deepEqual(ids({ size: "large" }), ["a"]);
  assert.deepEqual(ids({ size: "small", time: "short", category: "risk" }), ["b"]);
  assert.deepEqual(ids({ state: "not_started" }), ["a", "b"]);
});

test("suggestions skip passed and running ones, start easy and vary the category", () => {
  const out = recommend([
    ch("hard", { difficulty: "advanced" }), ch("done", { history: { state: "passed" } }), ch("r1"), ch("r2"),
    ch("p1", { category: "plan", category_name: "Plan", history: { state: "attempted" } }),
  ], 3);
  assert.deepEqual(out.map((c) => c.id), ["r1", "p1", "r2"]);
  assert.match(out[1].why, /haven't passed/);
});

const floors = [{ id: "d", measure: "equity", state: "ok", remaining: "2000.00", threshold: "98000.00" }];
const view = { id: "x", phase: 1, status: "active", live: { attempt_id: "x", phase: 1, sim: 10, floors, closest: "d", restricted: null } };

test("the newest server values win, and never those of another attempt or phase", () => {
  const push = (o) => ({ challenge: { attempt_id: "x", phase: 1, sim: 20, ...o } });
  assert.equal(liveOf(view, push({})).sim, 20);
  assert.equal(liveOf(view, push({ sim: 5 })).sim, 10);
  assert.equal(liveOf(view, push({ attempt_id: "y" })).sim, 10);
  assert.equal(liveOf(view, push({ phase: 2 })).sim, 10);
});

test("the status line says what is left, and says when the numbers may be old", () => {
  assert.match(liveSummary(view, view.live).text, /\$2,000 left before equity reaches \$98,000/);
  assert.match(liveSummary(view, view.live, { connected: false }).text, /out of date/);
  assert.match(liveSummary(view, { ...view.live, restricted: "lock" }).text, /locked/);
  assert.equal(liveSummary({ status: "failed", reason: "Daily loss limit" }, null).text, "Failed: Daily loss limit");
});

test("breaches and results are always announced; the rest follows the preferences", () => {
  const breach = { seq: 1, type: "challenge.breach", data: { rule_id: "d", title: "Daily loss limit", measure: "equity", observed: "97986.30", threshold: "98000" } };
  const off = { approaching: false, thresholds: false, objectives: false, sessions: false };
  assert.equal(eventNotice(breach, off).always, true);
  assert.match(eventNotice(breach, off).text, /\$97,986\.30.*\$98,000/);
  assert.equal(eventNotice({ type: "challenge.phase_finished", data: { phase: 1, outcome: "passed" } }, off).always, true);
  for (const type of ["warning", "threshold_raised", "objective", "session_ended", "unlocked"]) {
    assert.equal(eventNotice({ type: `challenge.${type}`, data: {} }, off), null, type);
    assert.ok(eventNotice({ type: `challenge.${type}`, data: {} }, {}), type);
  }
  assert.equal(eventNotice({ type: "execution", data: {} }), null);
});

test("the same news is one message until the window has passed", () => {
  let t = 0;
  const fresh = createDeduper(1000, () => t);
  assert.equal(fresh("a"), true);
  assert.equal(fresh("a"), false);
  assert.equal(fresh("b"), true);
  t = 1500;
  assert.equal(fresh("a"), true);
});

test("events missed while offline use the challenge wording, warnings first", () => {
  const msg = (e) => eventNotice(e);
  const out = catchUp([
    { type: "challenge.objective", data: { objective_id: "o", title: "Days" } },
    { seq: 2, type: "challenge.breach", data: { rule_id: "d", title: "Daily loss limit", observed: "1", threshold: "2" } },
  ], 1, msg);
  assert.match(out.messages[0].text, /Rule broken/);
  assert.equal(out.more, 1);
});

test("the timeline words known events and leaves out internal order steps", () => {
  assert.equal(timelineRow({ type: "order", data: { to: "submitted" } }), null);
  assert.equal(timelineRow({ type: "challenge.breach", data: { title: "X", measure: "equity", observed: "1", threshold: "2", beyond: "1" } }).tone, "bad");
  assert.match(timelineRow({ type: "challenge.threshold_raised", data: { title: "Trailing", from: "97000", threshold: "101000", reference_name: "highest equity", reference: "104000" } }).detail, /\$97,000 to \$101,000 after highest equity reached \$104,000/);
});

test("builder settings are changed without touching the original", () => {
  const a = { risk: { daily: { value: "2" } }, name: "x" };
  const b = setPath(a, "risk.daily.value", "3");
  assert.equal(getPath(a, "risk.daily.value"), "2");
  assert.equal(getPath(b, "risk.daily.value"), "3");
  assert.deepEqual(setPath(a, "name", null), { risk: a.risk });
  assert.equal(getPath(setPath({}, "a.b.c", 1), "a.b.c"), 1);
});

test("each validation error leads to the step that holds its field", () => {
  const want = { name: 0, "account.balance": 1, "market.instruments": 2, "risk.daily_loss.limit": 3, "phases.0.rules.trailing_drawdown": 3, "objectives.trading_days": 4, "trading.order_types": 5, max_days: 6 };
  for (const [p, n] of Object.entries(want)) assert.equal(stepOf(p), n, p);
});

test("percent and dollar equivalents are exact", () => {
  assert.equal(equivalent({ unit: "pct", value: "2" }, "25000"), "$500");
  assert.equal(equivalent({ unit: "amount", value: "500" }, "25000"), "2%");
  assert.equal(equivalent({ unit: "pct", value: "0.0001" }, "100000"), "$0.10");
  assert.equal(equivalent({ unit: "pct", value: "abc" }, "25000"), "");
  assert.equal(equivalent({ unit: "pct", value: "2" }, ""), "");
});

test("thresholds are drawn as steps, never as slopes, with gaps where there's no value", () => {
  const id = (x) => x;
  assert.equal(stepPath([{ t: 0, v: 5 }, { t: 2, v: 5 }, { t: 4, v: 9 }], id, id), "M0.0,5.0H2.0H4.0V9.0");
  assert.equal(stepPath([{ t: 0, v: 5 }, { t: 1, v: null }, { t: 2, v: 6 }], id, id), "M0.0,5.0M2.0,6.0");
});

test("chart labels keep their distance and stay inside", () => {
  const at = spread([{ y: 98 }, { y: 99 }, { y: 100 }], 10, 0, 100).map((l) => l.at);
  assert.deepEqual(at, [80, 90, 100]);
});

test("the chart has a text version", () => {
  const data = {
    points: [{ equity: "100000", low: "100000", high: "100000", floors: { t: "97000" } }, { equity: "100950", low: "100950", high: "104000", floors: { t: "101000" } }],
    rules: [{ id: "t", title: "Trailing" }], breaches: [{ title: "Trailing", equity: "100950" }],
  };
  assert.match(describeEquity(data), /as high as \$104,000.*\$97,000 at the start, \$101,000 at the end.*Broken: Trailing at \$100,950/);
});

test("replay shows nothing that wasn't known yet", () => {
  const src = {
    candles: [{ time: 0 }, { time: 60 }, { time: 120 }], tfSec: 60,
    fills: [{ sim_t: 50_000 }, { sim_t: 150_000 }], points: [{ t: 0 }, { t: 100_000 }, { t: 200_000 }],
  };
  const r = replayAt(src, 125_000);
  assert.deepEqual(r.candles.map((c) => c.time), [0, 60]);   // the 120 candle isn't complete
  assert.equal(r.fills.length, 1);
  assert.equal(r.point.t, 100_000);
});

test("partial fills of one order make one marker", () => {
  const f = (sim_t, quantity, entry = true) => ({ sim_t, quantity, side: "buy", entry });
  const g = groupFills([f(1000, "0.1"), f(2000, "0.2"), f(61_000, "1"), f(3000, "5", false)], 60_000);
  assert.deepEqual(g.map((x) => [x.slot, x.quantity, x.fills]), [[0, "0.3", 2], [60_000, "1", 1], [0, "5", 1]]);
});

test("journal and analytics can pick one attempt", () => {
  assert.deepEqual(scopeOptions([{ id: "7", name: "Eval", number: 2 }]), [{ value: "attempt:7", label: "Eval, attempt 2" }]);
});

test("a market with a challenge account uses that account and never opens a new one", async () => {
  const calls = [], mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  storage.setItem("soba.trading.v1", JSON.stringify({ token: "t", accounts: {} }));
  const fetchImpl = async (path, o) => { calls.push(`${o.method} ${path}`); return { ok: true, status: 200, text: async () => JSON.stringify({ id: "acc-1" }) }; };
  const c = createClient({ fetchImpl, storage });
  c.registerAccount("chl-1", "acc-1");
  await c.ensureAccount("chl-1");
  assert.deepEqual(calls, ["GET /v1/accounts/acc-1"]);
  assert.deepEqual(JSON.parse(mem.get("soba.trading.v1")).accounts, {});
});
