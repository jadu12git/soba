// Community, the parts without a page: safe text, records, notifications, what a chart shares, the
// unfinished post, and the one subscription that keeps the page fresh.
// `node --test backend/tests/js/*.test.mjs`
import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY, ago, chartPayload, chartWindow, eventTime, factText, isBlank, loadDraft, merge, missing, notificationTarget, notificationText, plainText, postBody, richText, saveDraft, threads,
} from "../../src/soba/static/community/model.js";
import { createStore } from "../../src/soba/static/community/store.js";
import { SHARES, shareButton } from "../../src/soba/static/community/share.js";

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };
const tick = () => new Promise((r) => setTimeout(r, 0));

test("text of other people can never become HTML of its own", () => {
  for (const evil of ['<img src=x onerror=alert(1)>', "<script>alert(1)</script>", '**<b onclick="x">hi</b>**', '@ana"><svg onload=x>', "- <iframe src=//x>"]) {
    assert.doesNotMatch(richText(evil), /<(img|script|svg|iframe|b )/i, evil);
  }
  assert.match(richText("**bold**"), /<strong>bold<\/strong>/);
});

test("only https links work, and they tell the other site nothing", () => {
  const html = richText("See https://example.org/a?b=1&c=2. Not javascript:alert(1), http://plain.example or data:text/html,x");
  assert.equal(html.match(/<a /g).length, 1);
  assert.match(html, /href="https:\/\/example\.org\/a\?b=1&amp;c=2"/);
  assert.match(html, /rel="noopener noreferrer nofollow ugc"/);
  assert.doesNotMatch(richText('https://x.example/"onmouseover="alert(1)'), /onmouseover="alert/);
  assert.doesNotMatch(richText("\u00020\u0003 no link here"), /undefined|<a /);
});

test("names become buttons, addresses don't", () => {
  assert.match(richText("Thanks @Ana_1!"), /data-name="Ana_1"/);
  assert.doesNotMatch(richText("mail me@example.org"), /cm-men/);
  assert.equal(plainText("## Title **x**", 8), "Title x");
  assert.equal(plainText("abcdefghij", 5), "abcd…");
});

test("times", () => {
  assert.equal(ago(1000, 30_000), "just now");
  assert.equal(ago(0, 2 * 3600_000), "2 h");
  assert.equal(ago(0, 86400_000), "1 day");
  const t = Date.UTC(2027, 0, 20, 17, 30);
  assert.match(eventTime(t, "Asia/Tokyo", "Europe/Berlin"), /18:30.*your time.*02:30.*Tokyo|6:30.*your time.*2:30.*Tokyo/);
  assert.match(eventTime(t, "Not/AZone", "Europe/Berlin"), /your time/);
});

test("records keep their units, and money is always called simulated", () => {
  assert.equal(factText({ value: "54.2", format: "pct" }), "54.2%");
  assert.match(factText({ value: "120.5", format: "money" }), /simulated$/);
  assert.equal(factText({ value: null, format: "pct" }), "Not recorded");
  assert.equal(factText({ value: 0, format: "number" }), "0");
});

test("notifications say what happened and lead somewhere that exists", () => {
  const people = [{ name: "Ana", handle: "p_1" }];
  assert.equal(notificationText({ kind: "follow", people, count: 3, data: {} }), "Ana and 2 others follow you now");
  assert.equal(notificationText({ kind: "follow", people, count: 1, data: {} }), "Ana follows you now");
  assert.equal(notificationText({ kind: "reaction", people, count: 1, data: { title: "Swings" } }), "Ana found your contribution to “Swings” helpful");
  assert.deepEqual(notificationTarget({ kind: "comment", target: { kind: "post", id: "post_1" } }), ["post", "post_1"]);
  assert.deepEqual(notificationTarget({ kind: "moderation", target: { kind: "post", id: "post_1" } }), ["decisions", null]);
  assert.deepEqual(notificationTarget({ kind: "follow", target: { kind: "person" }, people }), ["profile", "p_1"]);
  assert.deepEqual(notificationTarget({ kind: "event", target: null }), ["notifications", null]);
});

test("a shared chart names a moment and settings, never candles, seeds or accounts", () => {
  const p = chartPayload({
    market: "demo", symbol: "SBX", tf: "5m", to: 9, candles: [1], seed: 7,
    instances: [{ uid: "a", id: "ema", params: { length: 20 }, style: {}, pane: "main", visible: true, series: [1, 2] }, { uid: "b", id: "rsi", pane: "p2", visible: false }, { uid: "c", id: "ema", pane: "main", visible: true, calcTf: "1h" }],
    panes: [{ id: "main", factor: 3 }, { id: "p2", factor: 1 }],
    drawings: [{ id: "d", type: "trendLine", anchors: [], instance: "SEED_COMMITMENT", market: "demo", user: "local", workspace: "w" }],
    notes: [{ t: 5, text: "Here", extra: 1 }],
  });
  assert.deepEqual(p.indicators.map((i) => i.uid), ["a"]);
  assert.deepEqual(p.panes, [{ id: "main", factor: 3 }]);
  assert.deepEqual(p.annotations, [{ t: 5, text: "Here" }]);
  assert.doesNotMatch(JSON.stringify(p), /SEED_COMMITMENT|"seed"|candles":\[|series|"user"|workspace|account/);
  assert.deepEqual([chartWindow({ from: 3, candles: [{ t: 1 }, { t: 3 }, { t: 5 }] })].map((w) => [w.first, w.shown]), [[1, 2]]);
});

test("an unfinished post survives, an empty one leaves nothing behind", () => {
  const s = memory();
  saveDraft({ ...EMPTY, title: "Half" }, s);
  assert.equal(loadDraft(s).title, "Half");
  saveDraft({ ...EMPTY }, s);
  assert.equal(s.m.size, 0);
  assert.equal(isBlank({ ...EMPTY, attachments: [{ id: 1 }] }), false);
  s.setItem("soba.community.draft.v1", "{broken");
  assert.equal(loadDraft(s), null);
});

test("publishing sends only what this kind of post uses, and says what is missing", () => {
  const idea = { fields: [{ id: "structure" }], needs: "chart" };
  const d = { ...EMPTY, type: "idea", title: " Up ", body: " b ", fields: { structure: " hl ", old: "from another kind" }, options: ["x", "y"], audience: "group", attachments: [{ id: "att_1", kind: "chart" }] };
  const b = postBody(d, idea);
  assert.deepEqual([b.title, b.body, b.fields, b.options, b.attachments], ["Up", "b", { structure: "hl" }, [], ["att_1"]]);
  assert.equal(b.audience, "public"); // "group" without a group can't leave the browser
  assert.equal(postBody({ ...d, group_id: "g" }, idea).audience, "group");
  assert.equal(missing({ ...d, attachments: [] }, idea), "Add a chart first.");
  assert.equal(missing({ ...EMPTY, type: "poll", title: "?", options: ["one", " "] }, {}), "A poll needs at least two answers.");
  assert.equal(missing({ ...EMPTY, type: "question", title: "Why?" }, {}), null);
  assert.equal(missing(d, idea), null);
});

test("lists never show anything twice, and replies stay under their comment", () => {
  assert.deepEqual(merge([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]).map((x) => x.id), [1, 2, 3]);
  const t = threads([{ id: "a", depth: 0 }, { id: "b", depth: 1, root_id: "a" }, { id: "c", depth: 0 }, { id: "x", depth: 1, root_id: "gone" }]);
  assert.deepEqual(t.map((x) => [x.id, x.replies.length]), [["a", 1], ["c", 0]]);
});

test("one subscription, renewed after a lost connection, and old ones are ignored", async () => {
  const sent = [], seen = []; let pictures = 0;
  const api = { client: { token: "t" }, me: async () => ({ joined: true }), catalog: async () => ({}), forgetPictures: () => pictures++ };
  const s = createStore({ api, send: (m) => sent.push(m) });
  s.on((what, ev) => seen.push([what, ev?.post]));
  await s.load(); await s.load();
  assert.deepEqual(sent.map((m) => m.op), ["subscribe"]);
  const first = sent[0].id;
  s.watch("post:p1");
  assert.deepEqual(sent.slice(1).map((m) => [m.op, m.watch]), [["unsubscribe", undefined], ["subscribe", "post:p1"]]);
  assert.equal(s.onMessage({ id: first, type: "community", event: { type: "post", post: "old" } }), true);
  assert.equal(s.onMessage({ id: "acc1", type: "tick" }), false); // somebody else's message
  s.onMessage({ id: sent.at(-1).id, type: "community", event: { type: "access", post: "p1" } });
  assert.equal(pictures, 1);
  assert.ok(!seen.some(([, p]) => p === "old") && seen.some(([w, p]) => w === "access" && p === "p1"));
  s.onWsOpen(); await tick();
  assert.equal(sent.at(-1).watch, "post:p1");
  assert.ok(seen.some(([w]) => w === "again"));
});

test("a failed load is reported and the next one can work", async () => {
  let down = true;
  const s = createStore({ api: { client: { token: null }, me: async () => { if (down) throw new Error("down"); return { joined: false }; }, catalog: async () => ({}) }, send() {} });
  await assert.rejects(s.load());
  assert.equal(s.failed.message, "down");
  down = false; await s.load();
  assert.equal(s.failed, null);
});

test("share buttons carry a reference, never a value", () => {
  for (const k of Object.keys(SHARES)) assert.match(shareButton(k, 'x"><img>'), /data-cm-ref="x&quot;&gt;&lt;img&gt;"/, k);
});
