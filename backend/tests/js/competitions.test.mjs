// Leaderboards & Competitions, the pure parts: words, clock, order of live messages, Learning
// Assist, settings of a private competition. `node --test backend/tests/js/*.test.mjs`
import test from "node:test";
import assert from "node:assert/strict";
import {
  STATUS, PART, catalogQuery, checkPrivate, cleanCode, confirmations, createClock, createLiveTable, divisionMark, emptyFilters, equityData, eventNotice, explainScore, largestGap, left,
  lifeEvent, liveSummary, movement, nearby, newPrivate, nextMoment, ordinal, partOf, pct, primaryAction, ratingPoints, riskExample, riskText, score, scopeOptions, statusOf, tiesText, timeLeft,
} from "../../src/soba/static/competitions/model.js";
import { createStore } from "../../src/soba/static/competitions/store.js";
import { createAccounts } from "../../src/soba/static/competitions/accounts.js";
import { compareHtml, partsHtml, standingsHtml, traderHtml, versusHtml } from "../../src/soba/static/competitions/views.js";
import { isChallengeScope } from "../../src/soba/static/analytics/model.js";

const parts = (r, d, c = null, k = 100) => [
  { id: "return", title: "Net return", weight: 40, score: r }, { id: "drawdown", title: "Drawdown control", weight: 30, score: d },
  { id: "consistency", title: "Consistency", weight: 20, score: c }, { id: "compliance", title: "Rule compliance", weight: 10, score: k }];
const row = (place, handle, o = {}) => ({ place, handle, name: `Trader ${handle}`, avatar: "wave", score: "70.5", return_pct: "1.2", drawdown_pct: "0.5", components: parts("60", "90"), status: "active", outcome: null, note: null, move: 0, ...o });

test("every status has a word and a symbol, never only a colour", () => {
  for (const t of [STATUS, PART]) for (const s of Object.values(t)) assert.ok(s.label && s.icon && s.tone);
  assert.equal(statusOf("something_new").label, "something new");
  assert.equal(partOf({ status: "finalized", outcome: "eliminated" }).label, "Eliminated");
  assert.notEqual(partOf({ outcome: "eliminated" }).label, partOf({ outcome: "disqualified" }).label);
});

test("numbers carry their sign and missing ones stay missing", () => {
  assert.equal(pct("0.82"), "+0.82%"); assert.equal(pct("-1.2"), "-1.20%"); assert.equal(pct("-0.001"), "0.00%"); assert.equal(pct(null), "—"); assert.equal(pct("2", { sign: false }), "2.00%");
  assert.equal(score(null), "—"); assert.equal(score("67.734"), "67.7");
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd", "111th"]);
});

test("movement is said in words; without an earlier place nothing is claimed", () => {
  assert.equal(movement(3).text, "up 3 places"); assert.equal(movement(-1).text, "down 1 place"); assert.equal(movement(0).text, "unchanged"); assert.equal(movement(null).text, "no earlier place");
});

test("times use the server's clock and stay calm", () => {
  let t = 1000; const c = createClock(() => t);
  c.sync(500_000); t += 250; assert.equal(c.now(), 500_250); c.sync(undefined); assert.equal(c.now(), 500_250);
  assert.equal(left(90_000), "90 s"); assert.equal(left(121_000), "3 min"); assert.equal(left(3_600_000), "1 h"); assert.equal(left(5_400_000), "1 h 30 min"); assert.equal(left(3 * 86_400_000), "3 days"); assert.equal(left(-5), "a moment");
  const comp = { mode: "live", status: "registration_open", starts_at: 100, checkin_at: 50, ends_at: 200 };
  assert.equal(nextMoment(comp, 0).text, "Starts"); assert.equal(nextMoment({ ...comp, mine: { status: "registered" } }, 0).text, "Check-in opens"); assert.equal(nextMoment({ ...comp, status: "active" }, 0).at, 200); assert.equal(nextMoment({ ...comp, status: "finalized" }, 0), null);
});

test("time left: the shared end in a live one, the simulated end divided by the speed alone", () => {
  assert.equal(timeLeft({ mode: "live", ends_at: 5000 }, null, 2000), 3000); assert.equal(timeLeft({ mode: "live", ends_at: 5000 }, null, 9000), 0);
  assert.equal(timeLeft({ mode: "solo", speed: 120 }, { ends_at: 1_200_000, sim: 0 }, 0), 10_000); assert.equal(timeLeft({ mode: "solo", speed: 120 }, null, 0), null);
});

test("the button follows what the server allows", () => {
  assert.equal(primaryAction({ can: { register: true } }).act, "register"); assert.equal(primaryAction({ can: { check_in: true, withdraw: true } }).act, "checkin"); assert.equal(primaryAction({ can: { start: true }, attempts_used: 1 }).label, "Start another attempt…");
  assert.equal(primaryAction({ can: {}, me: { status: "active", account_id: "a" } }).act, "enter"); assert.equal(primaryAction({ can: {} }), null);
});

test("catalog filters become query parameters; empty ones are left out", () => {
  assert.deepEqual(catalogQuery(emptyFilters()), {});
  assert.deepEqual(catalogQuery({ ...emptyFilters(), q: "gold", ranked: "true", own: "eligible" }), { q: "gold", ranked: "true", eligible: true });
});

test("before confirming one reads account, market, time, limits, score and ties", () => {
  const d = { balance: "50000.00", leverage: 20, speed: 120, rounds: 1, duration_ms: 720_000, account: { costs: "Normal commissions and spreads" }, policies: [{ title: "Clock", text: "The server runs the clock." }, { title: "Market", text: "Same prices." }],
    round_list: [{ name: "Day", instruments: [{ symbol: "XAUUSD" }], environment_text: "Mixed" }], rule_list: [{ what: "Never fall $4,000." }], scoring: { components: [{ title: "Net return", weight: 40 }], ties: ["Higher score", "Smaller maximum drawdown", "Otherwise the place is shared"] }, participation: { text: "At least 2 trades." } };
  const c = Object.fromEntries(confirmations(d));
  assert.deepEqual(Object.keys(c), ["Account", "Market", "Time", "Limits", "Score", "Ties"]);
  assert.match(c.Account, /\$50,000 of virtual money/); assert.match(c.Time, /12 min.*server runs/); assert.equal(c.Ties, "Higher score, then smaller maximum drawdown; otherwise the place is shared.");
  assert.equal(tiesText(["A"]), "A.");
});

test("the score explanation adds up to the server's score, missing parts included", () => {
  const rows = explainScore(parts("60", "90")), sum = rows.reduce((a, r) => a + (r.points ?? 0), 0);
  assert.ok(Math.abs(sum - (60 * 40 + 90 * 30 + 100 * 10) / 80) < 1e-9);
  assert.equal(rows[2].score, null); assert.equal(rows[2].points, null);
  assert.equal(largestGap(parts("60", "90")).id, "return"); assert.equal(largestGap(parts("100", "100")), null); assert.equal(largestGap(parts(null, null, null, null)), null);
});

test("Learning Assist states facts and never a trade, a feeling or a comeback", () => {
  const texts = [riskText({ return_pct: "5", drawdown_pct: "2" }), riskText({ return_pct: "-5", drawdown_pct: "6" }), riskText({}), riskText({ return_pct: "1", drawdown_pct: "0" }), ...explainScore(parts("1", "2", "3")).map((r) => r.text)].join(" ");
  assert.match(texts, /2\.5 percent earned for each percent/);
  assert.doesNotMatch(texts, /should|buy|sell|recover your|win back|afraid|revenge|next trade/i);
  const x = riskExample({ return: 40, drawdown: 30 }); assert.ok(x.a.ret > x.b.ret && x.b.total > x.a.total);
});

test("neighbours always include the learner's own row", () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n }));
  assert.deepEqual(nearby(rows, (r) => r.n === 5).map((r) => r.n), [3, 4, 5, 6, 7]); assert.deepEqual(nearby(rows, (r) => r.n === 8).map((r) => r.n), [4, 5, 6, 7, 8]); assert.deepEqual(nearby(rows, (r) => r.n === 1).map((r) => r.n), [1, 2, 3, 4, 5]); assert.equal(nearby([], () => true).length, 0);
});

test("standings: older, duplicate and late provisional tables change nothing", () => {
  const t = createLiveTable();
  assert.ok(t.standings("c", { provisional: true, at: 20, v: 1 })); assert.equal(t.standings("c", { provisional: true, at: 10, v: 0 }), false);
  assert.ok(t.standings("c", { provisional: false, at: 15, v: 2 })); assert.equal(t.standings("c", { provisional: true, at: 99, v: 3 }), false); assert.equal(t.get("c").v, 2);
  assert.equal(t.event("c", 1), "new"); assert.equal(t.event("c", 1), "duplicate"); assert.equal(t.event("c", 2), "new"); assert.equal(t.event("c", 5), "gap"); assert.equal(t.event("c", 4), "duplicate");
});

test("the store subscribes again after a gap and ignores other subscriptions' messages", () => {
  const sent = [], seen = [];
  const s = createStore({ api: { client: { token: "T" } }, send: (m) => sent.push(m), onChange: (w, d) => seen.push([w, d]) });
  s.onOpen(); s.watch("c1");
  const id = sent.at(-1).id; assert.equal(sent.at(-1).competition, "c1"); assert.equal(sent.at(-2).op, "unsubscribe");
  assert.equal(s.onMessage({ type: "snapshot", id, channel: "competitions", server_time: 5, unread: 2 }), true); assert.equal(s.unread, 2);
  s.onMessage({ type: "competition", id, seq: 1, kind: "notification", data: { id: 1 } }); assert.equal(s.unread, 3);
  const n = sent.length; s.onMessage({ type: "competition", id, seq: 3, kind: "notification", data: { id: 3 } });
  assert.equal(sent.length, n + 2); assert.equal(sent.at(-1).competition, "c1"); assert.equal(s.unread, 3);
  assert.equal(s.onMessage({ type: "competition", id: "cmp-old", seq: 1, kind: "event", data: {} }), true); assert.equal(s.onMessage({ type: "candle", id: "c4" }), false); assert.equal(seen.filter(([w]) => w === "notification").length, 1);
});

test("a competition account is entered through its market and followed into the next round", async () => {
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  let market = "global"; const registered = {}, opened = [];
  const c = { id: "c1", name: "Gold", me: { status: "active", market_id: "cmp-1", account_id: "a1", round: 1 } };
  const store = { overview: { active: [c] }, detail: async () => ({ ...c, status: "finalized", me: { status: "finalized", outcome: "completed" } }) };
  const trading = { client: { prefs: {}, registerAccount: (m, a) => { registered[m] = a; } }, state: { account: { id: "a1", competition: { competition_id: "c1", score: "1" } } } };
  const a = createAccounts({ page: { getMarket: () => market, homeMarket: () => "global", openMarket: async (id, info) => { market = id; opened.push([id, info?.competition]); } }, store, trading, say() {}, onChange() {}, storage });
  assert.equal(a.current(), null); await a.enter(c);
  assert.equal(registered["cmp-1"], "a1"); assert.deepEqual(opened, [["cmp-1", "c1"]]); assert.equal(a.current().id, "c1"); assert.equal(a.live(c).score, "1");
  store.overview.active = [{ ...c, me: { ...c.me, market_id: "cmp-2", account_id: "a2", round: 2 } }]; await a.follow(); assert.equal(market, "cmp-2"); assert.equal(registered["cmp-2"], "a2");
  store.overview.active = []; await a.follow(); assert.equal(a.current().status, "finalized"); assert.equal(storage.getItem("soba.competitions.v1"), null);
  await a.leave(); assert.equal(market, "global"); assert.equal(a.current(), null);
});

test("summaries: interruption, pause, limits", () => {
  const c = { status: "active", me: { status: "active" } }, live = { closest: "m", floors: [{ id: "m", state: "approaching", remaining: "400.00", measure: "equity", threshold: "46000.00" }] };
  assert.match(liveSummary(c, live, { connected: false }).text, /stay in force/); assert.match(liveSummary({ ...c, status: "paused_by_system" }, live).text, /everybody/); assert.match(liveSummary(c, live).text, /Approaching a limit\. \$400 left/); assert.match(liveSummary({ status: "active", me: { status: "eliminated", outcome: "eliminated", reason: "Loss limit." } }, null).text, /Eliminated\. Loss limit/);
});

test("rule events are worded, others aren't announced", () => {
  assert.match(eventNotice({ type: "competition.breach", seq: 4, data: { rule_id: "m", title: "Maximum drawdown", observed: "45990", threshold: "46000" } }).text, /Rule broken: Maximum drawdown/);
  assert.equal(eventNotice({ type: "competition.threshold_raised", data: {} }), null); assert.equal(eventNotice({ type: "challenge.breach", data: {} }), null);
  assert.equal(lifeEvent({ type: "extended", data: { by_ms: 120_000 } }), "Extended by 2 min for everybody"); assert.equal(lifeEvent({ type: "unknown" }), null);
});

test("standings and comparisons escape names and mark the own row in words", () => {
  const t = { provisional: true, at: 1, rows: [row(1, "a", { name: "<img src=x>" }), row(2, "b", { status: "active" })] }, h = standingsHtml(t, "b");
  assert.ok(!h.includes("<img")); assert.match(h, /aria-current="true"/); assert.match(h, />You</); assert.match(h, /scope="col"/); assert.match(h, /unchanged/);
  assert.match(partsHtml(parts("60", null)), /no data yet/);
  const v = versusHtml(t.rows, "b", { balance: "50000.00" }); assert.match(v, /never shown/); assert.ok(!v.includes("<img"));
  const cmp = compareHtml({ a: row(1, "a"), b: row(2, "b"), text: ["Because."], components: [{ title: "Net return", weight: 40, a: 1, b: null, effect: null }] }); assert.match(cmp, /Because\./); assert.match(cmp, /—/);
  assert.ok(!traderHtml({ name: '"><b>', handle: '"x', avatar: "zzz" }).includes("<b>"));
});

test("the rating line starts before the first match", () => {
  const p = ratingPoints([{ number: 2, before: 1600, after: 1580, rd: 200 }, { number: 1, before: 1500, after: 1600, rd: 250 }]);
  assert.deepEqual(p.map((x) => [x.n, x.v]), [[0, 1500], [1, 1600], [2, 1580]]); assert.deepEqual(ratingPoints([]), []);
  assert.notDeepEqual(divisionMark("Gold II"), divisionMark("Diamond I")); assert.ok(divisionMark("Provisional")[0]);
});

test("equity: only a loss limit that never moves is drawn", () => {
  const d = equityData({ starting_balance: "50000", equity: [{ t: 1, equity: "50000", high: "50100", low: "49900" }, { t: 2, equity: "49900", high: "50050", low: "49800" }] }, { rule_list: [{ id: "m", type: "static_drawdown", title: "Max", config: { limit: { unit: "pct", value: "8" } } }, { id: "t", type: "trailing_drawdown", config: { limit: { unit: "pct", value: "4" } } }] });
  assert.equal(d.rules.length, 1); assert.equal(d.points[1].floors.m, "46000"); assert.equal(d.points[1].peak, "50100");
});

test("scopes of the journal and the analytics", () => {
  const l = scopeOptions({ a1: { participant_id: "p1", name: "Gold", mode: "live", attempt: 1, starts_at: 1 }, a2: { participant_id: "p1", name: "Gold", mode: "live", attempt: 1, starts_at: 1 }, a3: { participant_id: "p2", name: "Solo", mode: "solo", attempt: 2, starts_at: 5 } });
  assert.deepEqual(l.map((x) => x.value), ["competitions", "entry:p2", "entry:p1"]); assert.match(l[1].label, /attempt 2/); assert.deepEqual(scopeOptions({}), []);
  for (const s of ["competitions", "entry:x", "contest:x", "challenges", "attempt:x"]) assert.ok(isChallengeScope(s)); assert.ok(!isChallengeScope("current"));
});

test("private competitions: mistakes are named before asking the server", () => {
  const o = { instruments: [{ symbol: "SBX" }, { symbol: "SPX500" }], max_instruments: 1, participants: [2, 20], max_loss: [2, 30], risk_per_trade: [0, 10] }, c = newPrivate(o);
  assert.deepEqual(c.instruments, ["SPX500"]); assert.deepEqual(Object.keys(checkPrivate(c, o)), ["name"]); assert.deepEqual(checkPrivate({ ...c, name: "Club" }, o), {});
  assert.deepEqual(Object.keys(checkPrivate({ ...c, name: "Club", instruments: ["a", "b"], max_loss: 50, participants: "x" }, o)).sort(), ["instruments", "max_loss", "participants"]);
  assert.equal(cleanCode(" ahbj-2mrb "), "AHBJ2MRB");
});
