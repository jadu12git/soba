// Tests for the Trading Academy's pure helpers (static/academy/model.js).
// Run: node --test backend/tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  md, levelProgress, nearestCandle, roundPrice, snapPoint, togglePoint, zoneFrom, submission, readyToSubmit,
  questionAnswer, answerReady, move, byLetter, eventText, CALCULATORS, SECTIONS, fmtSeconds,
} from "../../src/soba/static/academy/model.js";

const candles = [
  { time: 100, open: "10.00", high: "10.50", low: "9.80", close: "10.20" },
  { time: 400, open: "10.20", high: "11.00", low: "10.10", close: "10.90" },
  { time: 700, open: "10.90", high: "10.95", low: "10.30", close: "10.40" },
];

test("lesson markdown is escaped before formatting", () => {
  const h = md("**bold** and `code` <script>alert(1)</script>");
  assert.match(h, /<strong>bold<\/strong>/);
  assert.match(h, /<code>code<\/code>/);
  assert.ok(!h.includes("<script>"));
});

test("level progress runs from this level's XP to the next", () => {
  const lv = { current: { title: "Explorer", min_xp: 0 }, next: { title: "Apprentice", min_xp: 300 } };
  assert.equal(levelProgress(lv, 150).pct, 50);
  assert.equal(levelProgress(lv, 150).text, "150 XP to Apprentice");
  assert.equal(levelProgress({ current: { title: "Top", min_xp: 3000 } }, 5000).pct, 100);
});

test("chart clicks become candle + price coordinates, snapped to highs and lows", () => {
  assert.equal(nearestCandle(candles, 380), 1);
  assert.equal(nearestCandle(candles, 50), -1);
  assert.equal(roundPrice(10.234, "0.01", 2), "10.23");
  const p = snapPoint(candles, 410, 10.93, { tick: "0.01", precision: 2 });
  assert.deepEqual(p, { time: 400, price: "11.00", index: 1 });
  const far = snapPoint(candles, 410, 10.6, { tick: "0.01", precision: 2 });
  assert.equal(far.price, "10.60");
  const low = snapPoint(candles, 700, 10.35, { tick: "0.01", precision: 2, side: "low" });
  assert.equal(low.price, "10.30");
  assert.equal(snapPoint(candles, 9999, 1, { tick: "0.01", precision: 2 }), null);
});

test("points toggle, zones order themselves", () => {
  let pts = togglePoint([], { time: 100, price: "10.50" });
  pts = togglePoint(pts, { time: 400, price: "11.00" });
  assert.equal(pts.length, 2);
  pts = togglePoint(pts, { time: 100, price: "10.50" });
  assert.deepEqual(pts, [{ time: 400, price: "11.00" }]);
  assert.deepEqual(zoneFrom("10.9", "10.4", 2), { low: "10.40", high: "10.90" });
});

test("submissions carry only what the learner chose", () => {
  assert.deepEqual(submission("swing_mark", { points: [{ time: 1, price: "2", index: 0 }] }), { points: [{ time: 1, price: "2" }] });
  assert.deepEqual(submission("position_size", { no_trade: true, quantity: "5" }), { no_trade: true });
  assert.deepEqual(submission("position_size", { quantity: " 7 " }), { quantity: "7" });
  assert.equal(readyToSubmit("candle_ohlc", { open: "A", high: "B", low: "C" }), false);
  assert.equal(readyToSubmit("trendline", { p1: { time: 1, price: "1" }, p2: { time: 2, price: "2" } }), true);
  assert.equal(readyToSubmit("trade_stats", { answer: "" }), false);
});

test("question answers from form state", () => {
  assert.equal(questionAnswer({ type: "truefalse" }, { value: "true" }), true);
  assert.deepEqual(questionAnswer({ type: "ordering", items: [{ id: "a" }, { id: "b" }] }, {}), ["a", "b"]);
  const m = { type: "matching", left: [{ id: "x" }, { id: "y" }] };
  assert.equal(answerReady(m, { x: "1" }), false);
  assert.equal(answerReady(m, { x: "1", y: "2" }), true);
  assert.deepEqual(move(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(move(["a", "b"], 0, -1), ["a", "b"]);
});

test("misc helpers", () => {
  const g = byLetter([{ term: "Ask" }, { term: "ATR" }, { term: "Bid" }]);
  assert.deepEqual([...g.keys()], ["A", "B"]);
  assert.equal(eventText({ type: "xp.awarded", amount: 10, reason: "correct answer" }), "+10 XP · correct answer");
  assert.equal(eventText({ type: "attempt.submitted" }), null);
  assert.equal(Object.keys(CALCULATORS).length, 11);
  assert.equal(SECTIONS.length, 9);
  assert.equal(fmtSeconds(3725), "1 h 2 min");
  assert.equal(fmtSeconds(90), "1 min 30 s");
});

test("timeframes regroup the same prices", async () => {
  const { aggregate, tfSeconds } = await import("../../src/soba/static/academy/model.js");
  assert.equal(tfSeconds("15m"), 900);
  assert.equal(tfSeconds("1h"), 3600);
  const five = [0, 300, 600, 900].map((t, i) => ({ time: t, open: `${10 + i}`, high: `${11 + i}`, low: `${9 + i}`, close: `${10.5 + i}` }));
  const q = aggregate(five, 900);
  assert.equal(q.length, 2);
  assert.deepEqual(q[0], { time: 0, open: "10.00", high: "13.00", low: "9.00", close: "12.50" });
  assert.deepEqual(q[1], { time: 900, open: "13.00", high: "14.00", low: "12.00", close: "13.50" });
});
