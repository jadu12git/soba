// AI Coach, the parts without a page: answers and their references, the event stream, what a chart
// shares, chart notes, and the conversation that survives closing, reloading and lost connections.
// (coach.test.mjs next to this file is about the hints in the order ticket.)
// `node --test backend/tests/js/*.test.mjs`
import test from "node:test";
import assert from "node:assert/strict";
import {
  answerHtml, applyEvent, chartData, createSseParser, groupByDay, newRun, noteShape, notesMismatch, notesToDrawings, plainText, sentences, statusText, usageText,
} from "../../src/soba/static/coach/model.js";
import { createSession } from "../../src/soba/static/coach/session.js";
import { ASKS, askButton } from "../../src/soba/static/coach/ask.js";
import { getTool } from "../../src/soba/static/drawings/registry.js";
import "../../src/soba/static/drawings/tools-lines.js";
import "../../src/soba/static/drawings/tools-shapes.js";
import "../../src/soba/static/drawings/tools-notes.js";
import "../../src/soba/static/drawings/tools-annotations.js";

const REFS = [{ kind: "lesson", id: "risk", label: "Lesson: Risk & size" }];

test("only records that SOBA looked up become buttons", () => {
  const html = answerHtml("Read [[lesson:risk]] and [[trade:jrn_1]].", REFS);
  assert.match(html, /data-kind="lesson" data-id="risk"/); assert.match(html, /Lesson: Risk &amp; size/);
  assert.ok(!html.includes("jrn_1") && !html.includes("[["));
  assert.equal(plainText("**Read** [[lesson:risk]] or [[trade:x]].", REFS), "Read Lesson: Risk & size or.");
});

test("an answer can't bring its own HTML or scripts", () => {
  const html = answerHtml('<img src=x onerror="alert(1)"> [x](javascript:alert(1)) <script>1</script>');
  assert.ok(!/<img|<script|href="javascript/i.test(html), html);
  const label = answerHtml("[[lesson:risk]]", [{ ...REFS[0], label: '"><img src=x>' }]);
  assert.ok(!label.includes("<img"));
});

test("half a reference is held back while text arrives", () => {
  assert.ok(!answerHtml("See [[lesson:ri", REFS, { partial: true }).includes("["));
  assert.ok(!answerHtml("See [", REFS, { partial: true }).includes("["));
});

test("answers are announced in whole sentences, each once", () => {
  const a = sentences("One. Two and a ha");
  assert.deepEqual(a, { say: "One.", next: 4 });
  assert.equal(sentences("One. Two and a half. ", a.next).say, "Two and a half.");
  assert.equal(sentences("4785.5 is", 0).say, "");
});

test("events arrive whole, however the network cuts them", () => {
  const all = 'data: {"n":1,"type":"text","text":"ä"}\n\n: keep-alive\n\ndata: broken\n\ndata: {"n":2,"type":"done"}\r\n\r\n';
  for (const size of [1, 7, 500]) {
    const feed = createSseParser(), got = [];
    for (let i = 0; i < all.length; i += size) got.push(...feed(all.slice(i, i + size)));
    assert.deepEqual(got.map((e) => e.n), [1, 2]);
  }
});

test("events that come twice after a reconnect change nothing", () => {
  const r = newRun("run_1"), ev = [{ n: 1, type: "step", i: 0, label: "Reading the chart", state: "running" }, { n: 2, type: "step", i: 0, label: "Reading the chart", state: "done" }, { n: 3, type: "text", text: "Hello" }];
  assert.equal(statusText(r), "Thinking…");
  applyEvent(r, ev[0]); assert.equal(statusText(r), "Reading the chart…");
  for (const e of [...ev, ...ev]) applyEvent(r, e);
  assert.equal(r.text, "Hello"); assert.equal(r.steps.length, 1); assert.equal(statusText(r), "Writing…");
  r.stopping = true; assert.equal(statusText(r), "Stopping…");
});

test("conversations by day, allowance in words", () => {
  const now = new Date(2026, 11, 26, 15).getTime(), H = 3_600_000;
  const g = groupByDay([{ updated_at: now }, { updated_at: now - 20 * H }, { updated_at: now - 80 * H }, { updated_at: now - 900 * H }], now);
  assert.deepEqual(g.map(([k]) => k), ["Today", "Yesterday", "Last 7 days", "Earlier"]);
  assert.match(usageText({ left_pct: 40 }), /40%/); assert.match(usageText({ left_pct: 0 }), /used up/); assert.equal(usageText(null), "");
});

test("a chart shares names, settings and drawings, never candles", () => {
  const d = chartData({
    market: "global", symbol: "SBX", tf: "5m",
    indicators: [{ name: "EMA 20", params: { length: 20, secret: { a: 1 } }, values: { line: 4780.5, bad: NaN } }],
    drawings: [{ id: "private-id", type: "Trend line", anchors: [{ t: 10, p: 4780 }], settings: { text: "x".repeat(900) }, user: "local" }],
  });
  assert.deepEqual(Object.keys(d), ["market", "symbol", "tf", "indicators", "drawings"]);
  assert.deepEqual(d.indicators[0], { name: "EMA 20", settings: { length: 20 }, values: { line: 4780.5, bad: null } });
  assert.deepEqual(d.drawings[0].points, [{ t: 10_000, price: 4780 }]); assert.equal(d.drawings[0].text.length, 500);
  assert.ok(!("id" in d.drawings[0]) && !("user" in d.drawings[0]));
  assert.equal(chartData({ market: "m", symbol: "S", tf: "1m", to: 5 }).to, 5);
});

const scope = { workspace: "default", market: "global", instance: "abc", symbol: "SBX" };
const card = { id: "c1", data: { market: "global", instance: "abc", symbol: "SBX", timeframe: "1m", notes: [
  { id: "n0", type: "swing_high", label: "High", from_t: 60_000, to_t: 60_000, price: "10.5", to_price: "10.5" },
  { id: "n1", type: "range", label: "Range", from_t: 60_000, to_t: 120_000, price: "9", to_price: "11" },
  { id: "n2", type: "trendline", label: "Line", from_t: 60_000, to_t: 120_000, price: "9", to_price: "10" }] } };

test("accepted notes become normal drawings that say who made them", () => {
  let i = 0;
  const all = notesToDrawings(card, ["n0", "n1", "n2"], { scope, newId: () => `d${i++}`, z: 4 });
  assert.deepEqual(all.map((d) => d.type), ["note", "rectangle", "trendLine"]);
  for (const d of all) { assert.ok(getTool(d.type), d.type); assert.match(d.name, /^Coach: /); assert.equal(d.instance, "abc"); assert.equal(d.locked, false); }
  assert.deepEqual(all.map((d) => d.z), [5, 6, 7]); assert.deepEqual(all[1].anchors, [{ t: 60, p: 11 }, { t: 120, p: 9 }]);
  assert.equal(notesToDrawings(card, ["n1"], { scope, newId: () => "x" }).length, 1);
  assert.deepEqual(["swing_low", "support_zone", "trendline"].map(noteShape), ["point", "box", "line"]);
});

test("notes are only shown on the chart they were made for", () => {
  const at = { market: "global", instance: "abc", symbol: "SBX", tf: "1m" };
  assert.equal(notesMismatch(card, at), null);
  assert.equal(notesMismatch(card, { ...at, tf: "5m" }).what, "chart"); assert.equal(notesMismatch(card, { ...at, symbol: "KITE" }).what, "chart");
  assert.equal(notesMismatch(card, { ...at, instance: "new" }).what, "instance"); assert.equal(notesMismatch(card, { ...at, market: "m" }).what, "market");
});

test("Ask AI buttons say what they are about and escape it", () => {
  for (const [kind, a] of Object.entries(ASKS)) assert.ok(a.mode && a.text && askButton(kind, "x").includes(`data-ai-kind="${kind}"`));
  assert.ok(!askButton("trade", '"><b>').includes("<b>"));
});

// ------------------------------------------------------------------------------- the conversation
function rig({ saved = {}, over = {} } = {}) {
  const box = new Map([["soba.coach.v1", JSON.stringify(saved)]]), calls = [], said = [];
  const storage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) };
  const conv = { id: "cnv_1", mode: "general", messages: [], run: null };
  let finish; const until = new Promise((r) => { finish = r; });
  const api = {
    overview: async () => ({ modes: [{ id: "general" }, { id: "chart" }], limits: { attachments: 2 } }),
    create: async (mode) => { calls.push(["create", mode]); return { ...conv, mode }; },
    conversation: async () => structuredClone(conv),
    send: async (id, body) => { calls.push(["send", body]); conv.messages = [{ id: "m1", role: "user" }, { id: "m2", role: "coach", status: "running" }]; conv.run = "run_1"; return { answer: { id: "m2" } }; },
    follow: async (rid, run, on) => { calls.push(["follow", rid]); on({ n: 1, type: "text", text: "Hi" }); await until; conv.messages[1] = { id: "m2", role: "coach", status: "done", text: "Hi" }; conv.run = null; },
    stop: async (rid) => calls.push(["stop", rid]),
    describe: async (a) => ({ kind: a.kind, ref: a.ref, label: a.ref }),
    ...over,
  };
  const session = createSession({ api, page: { where: () => ({}), fresh: (a) => a.data ?? {} }, say: (t) => said.push(t), storage });
  return { session, calls, said, conv, finish, stored: () => JSON.parse(box.get("soba.coach.v1")) };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("a question is sent once, followed and finished", async () => {
  const r = rig(), s = r.session; await s.refresh();
  s.setDraft("What is equity?"); await s.attach("trade", "a");
  await Promise.all([s.send(), s.send()]); // a double click
  assert.equal(r.calls.filter(([c]) => c === "send").length, 1);
  assert.equal(s.state.run.text, "Hi"); assert.equal(s.state.draft, ""); assert.equal(s.state.attachments.length, 0);
  assert.equal(await s.send(), false, "no second question while an answer is written");
  await s.stop(); await s.stop(); assert.equal(r.calls.filter(([c]) => c === "stop").length, 1);
  r.finish(); await tick();
  assert.equal(s.state.run, null); assert.equal(s.state.conversation.messages[1].status, "done");
});

test("a refused question keeps its text and its attachments", async () => {
  const r = rig({ over: { send: async () => { throw Object.assign(new Error("Limit reached"), { code: "limit" }); } } }), s = r.session;
  await s.refresh(); s.setDraft("Why?"); await s.attach("trade", "a");
  assert.equal(await s.send(), false);
  assert.equal(s.state.error, "Limit reached"); assert.equal(s.state.draft, "Why?"); assert.equal(s.state.attachments.length, 1);
});

test("after a reload the conversation, the running answer and the draft are back", async () => {
  const r = rig({ saved: { id: "cnv_1", mode: "chart", draft: "half a quest" } });
  r.conv.messages = [{ id: "m1", role: "user" }, { id: "m2", role: "coach", status: "running" }]; r.conv.run = "run_9";
  await r.session.resume();
  assert.equal(r.session.state.draft, "half a quest"); assert.deepEqual(r.calls, [["follow", "run_9"]]); assert.equal(r.session.state.run.of, "m2");
  assert.equal(r.stored().id, "cnv_1"); r.finish(); await tick(); assert.equal(r.session.state.run, null);
});

test("a deleted conversation or a damaged memory of it opens a clean page", async () => {
  const gone = rig({ saved: { id: "x" }, over: { conversation: async () => { throw Object.assign(new Error("No"), { status: 404 }); } } });
  await gone.session.resume(); assert.equal(gone.session.state.conversation, null); assert.equal(gone.session.state.error, null);
  const odd = createSession({ api: {}, page: {}, say() {}, storage: { getItem: () => "{not json", setItem() { throw new Error("full"); } } });
  odd.setDraft("still works"); assert.equal(odd.state.draft, "still works");
});

test("attachments: the same record once, and no more than the server takes", async () => {
  const { session: s } = rig(); await s.refresh();
  await s.attach("trade", "a"); await s.attach("trade", "a"); assert.equal(s.state.attachments.length, 1);
  await s.attach("trade", "b"); await assert.rejects(s.attach("trade", "c"), /At most 2/);
  s.detach(s.state.attachments[0]); assert.deepEqual(s.state.attachments.map((a) => a.ref), ["b"]);
});
