// Tests for the trading UI's pure parts (model.js) and the API client (client.js).
// Run from the repo root with:  node --test backend/tests/js/

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fmtMoney, fmtSigned, pnlTone, snapPrice, fmtDuration, describeOrder, emptyAccount, applySnapshot, noteEvent,
  tradingLines, lineAt, dragRequest, fillMarkers, sortRows, filterRows, eventMessage, catchUp, periodLabel, curvePath, draftLines, defaultBracket, barRange, keepSide, wrongSide, entryTypeFor,
} from "../../src/soba/static/trading/model.js";
import { ladderModel } from "../../src/soba/static/trading/depth.js";
import { performanceHtml, orderDetailHtml } from "../../src/soba/static/trading/history.js";
import { createClient, loadSaved } from "../../src/soba/static/trading/client.js";

test("money formatting never relies on colour alone", () => {
  assert.equal(fmtMoney("1234.5"), "$1,234.50");
  assert.equal(fmtMoney("-12"), "-$12.00");
  assert.equal(fmtSigned("12.3"), "+$12.30");
  assert.equal(fmtSigned("-0.5"), "-$0.50");
  assert.equal(pnlTone("0.00"), "flat");
  assert.equal(pnlTone("-1"), "loss");
  assert.equal(fmtMoney(null), "–");
});

test("dragged prices snap to the tick grid", () => {
  assert.equal(snapPrice(4800.04, 0.1, 1), "4800.0");
  assert.equal(snapPrice(4800.06, 0.1, 1), "4800.1");
  assert.equal(snapPrice(1.250046, 0.00001, 5), "1.25005");
  assert.equal(snapPrice(NaN, 0.1, 1), null);
});

test("durations", () => {
  assert.equal(fmtDuration(45_000), "45s");
  assert.equal(fmtDuration(125_000), "2m 5s");
  assert.equal(fmtDuration(3 * 3600e3 + 60e3), "3h 1m");
});

test("orders are described in plain words", () => {
  assert.equal(describeOrder({ side: "buy", quantity: "2", symbol: "SBX", type: "limit", limit_price: "4795.0", role: "entry" }), "Buy 2 SBX limit @ 4795.0");
  assert.equal(describeOrder({ side: "sell", quantity: "1", symbol: "SBX", type: "stop", stop_price: "4790.0", role: "stop_loss" }), "Stop loss: sell 1 SBX @ 4790.0");
});

test("events: duplicates ignored, gaps detected", () => {
  let s = applySnapshot(emptyAccount(), { account: { id: "a" }, positions: [], orders: [], event_seq: 5 });
  assert.equal(s.eventSeq, 5);
  let r = noteEvent(s, { seq: 5 });
  assert.ok(r.duplicate);
  r = noteEvent(s, { seq: 6 });
  assert.ok(!r.gap && !r.duplicate);
  s = r.state;
  r = noteEvent(s, { seq: 8 });
  assert.ok(r.gap && r.state.stale);
});

const STATE = {
  positions: [{ id: "p1", symbol: "SBX", direction: "long", quantity: "2", avg_entry_price: "4800.3", unrealized_pnl: "12.00" }],
  orders: [
    { id: "o1", symbol: "SBX", role: "stop_loss", side: "sell", type: "stop", stop_price: "4790.0", quantity: "2", position_id: "p1" },
    { id: "o2", symbol: "SBX", role: "take_profit", side: "sell", type: "limit", limit_price: "4830.0", quantity: "2", position_id: "p1" },
    { id: "o3", symbol: "SBX", role: "entry", side: "buy", type: "limit", limit_price: "4780.0", quantity: "1", remaining_quantity: "1" },
    { id: "o4", symbol: "OREX", role: "entry", side: "buy", type: "limit", limit_price: "70.00", quantity: "1", remaining_quantity: "1" },
    { id: "o5", symbol: "SBX", role: "entry", side: "buy", type: "stop_limit", stop_price: "4810.0", limit_price: "4812.0", status: "pending", quantity: "1", remaining_quantity: "1" },
  ],
};

test("chart lines come only from the server state of this instrument", () => {
  const lines = tradingLines(STATE, "SBX");
  assert.deepEqual(lines.map((l) => [l.kind, l.price, l.draggable]), [
    ["position", 4800.3, false], ["stop_loss", 4790, true], ["take_profit", 4830, true], ["pending", 4780, true], ["pending", 4810, true],
  ]);
  assert.match(lines[0].label, /Long 2 · \+\$12\.00/);
});

test("line hit testing and drag requests", () => {
  const lines = tradingLines(STATE, "SBX");
  const y = (p) => (5000 - p) * 2;   // fake price -> pixel (2 px per point)
  assert.equal(lineAt(lines, y(4790) + 3, y)?.kind, "stop_loss");
  assert.equal(lineAt(lines, y(4790) + 9, y), null);
  assert.deepEqual(dragRequest(lines[1], "4795.0"), { kind: "protection", positionId: "p1", body: { stop_loss: "4795.0" } });
  assert.deepEqual(dragRequest(lines[3], "4785.0"), { kind: "order", orderId: "o3", body: { limit_price: "4785.0" } });
  assert.deepEqual(dragRequest(lines[4], "4811.0"), { kind: "order", orderId: "o5", body: { stop_price: "4811.0" } });
  assert.equal(dragRequest(lines[0], "1"), null);   // a position line is not draggable
});

test("fill markers sit on the bar that contains the fill", () => {
  const ex = [
    { id: "e2", symbol: "SBX", side: "sell", quantity: "1", price: "4810.0", sim_t: 1_797_156_125_000, reason: "take_profit" },
    { id: "e1", symbol: "SBX", side: "buy", quantity: "1", price: "4800.3", sim_t: 1_797_156_061_000, reason: "entry" },
    { id: "e3", symbol: "OREX", side: "buy", quantity: "1", price: "78.0", sim_t: 1_797_156_061_000, reason: "entry" },
  ];
  const m = fillMarkers(ex, "SBX", "1m");
  assert.deepEqual(m.map((x) => [x.time, x.shape, x.text]), [
    [1_797_156_060, "arrowUp", "Buy 1 @ 4800.3"],
    [1_797_156_120, "arrowDown", "Close 1 @ 4810.0"],
  ]);
  assert.equal(fillMarkers(ex, "SBX", "1h")[0].time, 1_797_156_000);
});

test("tables sort numbers as numbers and filter text", () => {
  const rows = [{ s: "SBX", v: "10" }, { s: "KITE", v: "9" }, { s: "OREX", v: "-1" }];
  assert.deepEqual(sortRows(rows, "v").map((r) => r.v), ["-1", "9", "10"]);
  assert.deepEqual(sortRows(rows, "s", "desc").map((r) => r.s), ["SBX", "OREX", "KITE"]);
  assert.deepEqual(filterRows(rows, "ki", ["s"]).map((r) => r.s), ["KITE"]);
});

test("notifications for important events only", () => {
  assert.match(eventMessage({ type: "execution", data: { reason: "stop_loss", side: "sell", quantity: "1", symbol: "SBX", price: "4790.0" } }).text, /Stop loss filled/);
  assert.equal(eventMessage({ type: "ledger", data: {} }), null);
  assert.equal(eventMessage({ type: "liquidation", data: { equity_after: "5" } }).level, "warn");
  assert.equal(eventMessage({ type: "order", data: { to: "cancelled", reason: "user" } }), null);
});

function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

test("client: guest token, one account per market, idempotency header, retry after a lost token", async () => {
  const calls = [];
  let tokens = 0, accounts = 0, forget = false;
  const fetchImpl = async (path, init) => {
    calls.push([init.method, path, init.headers]);
    const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
    if (path === "/v1/auth/guest") return json(201, { token: `soba_t${++tokens}` });
    if (forget && init.headers.Authorization === "Bearer soba_t1") return json(401, { code: "unauthorized", detail: "no" });
    if (path === "/v1/accounts" && init.method === "GET") return json(200, { accounts: [] });   // none on another device either
    if (path === "/v1/accounts" && init.method === "POST") return json(201, { account: { id: `acc${++accounts}` } });
    if (path.startsWith("/v1/accounts/") && init.method === "GET") return json(200, { account: { id: path.split("/").pop() } });
    if (path.endsWith("/orders")) return json(201, { order: { status: "pending" } });
    return json(404, { code: "not_found", detail: "missing" });
  };
  const storage = memStorage();
  const c = createClient({ fetchImpl, storage });
  const a = await c.ensureAccount("practice-demo");
  assert.equal(a.account.id, "acc1");
  const b = await c.ensureAccount("practice-demo");   // remembered, not re-created
  assert.equal(b.account.id, "acc1");
  assert.equal(accounts, 1);
  assert.equal(loadSaved(storage).accounts["practice-demo"], "acc1");
  await c.submit("acc1", { symbol: "SBX" }, "key-1");
  assert.equal(calls.at(-1)[2]["Idempotency-Key"], "key-1");
  forget = true;   // the server lost the guest (new database): the client starts again
  await c.ensureAccount("practice-demo");
  assert.equal(c.token, "soba_t2");
  assert.equal(loadSaved(storage).prefs.oneClick, false);   // one-click is off by default
});

test("catching up after a reconnect shows the important events first", () => {
  const ev = [
    { seq: 4, type: "order", data: { to: "pending" } },
    { seq: 5, type: "execution", data: { reason: "entry", side: "buy", quantity: "1", symbol: "SBX", price: "4800.0" } },
    { seq: 6, type: "execution", data: { reason: "stop_loss", side: "sell", quantity: "1", symbol: "SBX", price: "4790.0" } },
    { seq: 7, type: "trade.closed", data: { symbol: "SBX", net_pnl: "-10.20" } },
    { seq: 8, type: "margin.warning", data: { message: "Margin call: level 90%" } },
  ];
  const r = catchUp(ev, 2);
  assert.deepEqual(r.messages.map((m) => m.text), ["Margin call: level 90%", "Filled: buy 1 SBX @ 4800.0"]);
  assert.equal(r.more, 2);
  assert.equal(r.fills, 2);
  assert.equal(r.total, 5);
  assert.deepEqual(catchUp([]), { messages: [], more: 0, fills: 0, total: 0 });
});

test("period labels name the current period and why old ones ended", () => {
  assert.equal(periodLabel({ id: "b", number: 2 }, "b"), "Period 2 (current)");
  assert.equal(periodLabel({ id: "a", number: 1, end_reason: "account_reset" }, "b"), "Period 1 · account reset");
});

test("balance curve is scaled into the box, first point on the base line", () => {
  const c = curvePath([{ balance: "1000" }, { balance: "1100" }, { balance: "900" }], 104, 104, 2);
  assert.equal(c.d, "M2.0,52.0L52.0,2.0L102.0,102.0");
  assert.equal(c.baseY, 52);
  assert.equal(curvePath([{ balance: "5" }], 10, 10).d.startsWith("M4.0,"), true);   // flat: no divide by zero
  assert.equal(curvePath([], 10, 10).d, "");
});

const STATS = {
  period_id: "p", period_number: 1, initial_balance: "1000.00", trades: 2, wins: 1, losses: 1, breakeven: 0,
  win_rate: "50", net_pnl: "20.00", gross_profit: "50.00", gross_loss: "-30.00", commission: "2.00", financing: "0.00",
  profit_factor: "1.67", avg_win: "50.00", avg_loss: "-30.00", expectancy: "10.00", largest_win: "50.00", largest_loss: "-30.00",
  max_drawdown: "30.00", max_drawdown_pct: "2.9", longest_win_streak: 1, longest_loss_streak: 1, avg_holding_ms: 90000,
  avg_r: null, r_trades: 0, with_stop: 0, by_symbol: { "SB<X": { trades: 2, wins: 1, net_pnl: "20.00" } },
  by_exit_reason: { manual: 1, stop_loss: 1 },
  curve: [{ sim_t: 0, balance: "1000.00" }, { sim_t: 1, balance: "1050.00" }, { sim_t: 2, balance: "1020.00" }],
};

test("performance tab shows server numbers, escapes names, and explains an empty period", () => {
  const h = performanceHtml(STATS);
  assert.match(h, /Profit factor<\/dt><dd>1\.67/);
  assert.match(h, /\$30\.00 <small>\(2\.9%\)/);
  assert.match(h, /SB&lt;X/);
  assert.doesNotMatch(h, /SB<X/);
  assert.match(h, /Stop loss: <b>1<\/b>/);
  assert.match(h, /set a stop loss to measure R/);
  assert.match(h, /aria-label="Balance after each closed trade/);
  assert.match(performanceHtml({ ...STATS, trades: 0 }), /No closed trades in period 1 yet/);
  assert.match(performanceHtml(null), /Loading/);
});

test("order detail lists every state and the fills", () => {
  const h = orderDetailHtml({
    id: "ord_1", symbol: "SBX", side: "buy", type: "limit", role: "entry", status: "filled", tif: "gtc",
    quantity: "1", filled_quantity: "1", limit_price: "4800.0", avg_fill_price: "4799.5",
    history: [
      { to: "pending", sim_t: 1_797_156_060_000 },
      { to: "filled", fill_price: "4799.5", sim_t: 1_797_156_061_000 },
    ],
    fills: [{ sim_t: 1_797_156_061_000, quantity: "1", price: "4799.5", commission: "0.50", slippage_ticks: 0 }],
  });
  assert.match(h, /Waiting<\/li>/);
  assert.match(h, /Filled at 4799\.5/);
  assert.match(h, /<td>4799\.5<\/td>/);
  assert.match(h, /GTC/);
});

test("client.reload picks up settings another tab saved", () => {
  const storage = memStorage();
  const a = createClient({ storage, fetchImpl: async () => { throw new Error("offline"); } });
  const b = createClient({ storage, fetchImpl: async () => { throw new Error("offline"); } });
  a.setPrefs({ notify: false });
  assert.equal(b.prefs.notify, true);
  b.reload();
  assert.equal(b.prefs.notify, false);
});

test("stop loss and take profit lines show the server's result at that price", () => {
  const st = {
    positions: [{ ...STATE.positions[0], pnl_at_stop_loss: "-208.00", pnl_at_take_profit: "592.00" }],
    orders: STATE.orders,
  };
  const lines = tradingLines(st, "SBX");
  assert.equal(lines.find((l) => l.kind === "stop_loss").label, "Stop loss 2 · -$208.00");
  assert.equal(lines.find((l) => l.kind === "take_profit").label, "Take profit 2 · +$592.00");
});

test("chart order: draft lines carry the server's $ at stop and target", () => {
  const draft = { side: "buy", type: "limit", quantity: "2", entryField: "limit_price", entry: "4790.0", stop_loss: "4780.0", take_profit: "4810.0" };
  const waiting = draftLines(draft, null);
  assert.deepEqual(waiting.map((l) => [l.kind, l.price, l.field, l.label]), [
    ["draft_entry", 4790, "entry", "Buy limit 2 (not sent)"],
    ["draft_sl", 4780, "stop_loss", "SL …"],
    ["draft_tp", 4810, "take_profit", "TP …"],
  ]);
  const p = { valid: true, quantity: "2", loss_at_stop: "204.00", risk_pct_of_equity: "2.04", reward_at_target: "396.00", risk_reward: "1.94" };
  const lines = draftLines(draft, p);
  assert.equal(lines[1].label, "SL -$204.00 · 2.04%");
  assert.equal(lines[2].label, "TP +$396.00 · 1.94R");
  // market order: no entry line; empty SL/TP: no line
  assert.deepEqual(draftLines({ ...draft, type: "market", entryField: null, entry: "", take_profit: "" }, p).map((l) => l.kind), ["draft_sl"]);
  assert.deepEqual(draftLines(null, p), []);
  assert.deepEqual(dragRequest(lines[1], "4781.0"), { kind: "draft", field: "stop_loss", price: "4781.0" });
});

test("a chart order starts with a stop at max(20 spreads, 0.3%) and a target at twice that", () => {
  assert.deepEqual(defaultBracket("buy", "4800.0", { tick: "0.1", precision: 1, spread: "0.2" }), { stop_loss: "4785.6", take_profit: "4828.8" });
  assert.deepEqual(defaultBracket("sell", "100.00", { tick: "0.01", precision: 2, spread: "0.05" }), { stop_loss: "101.00", take_profit: "98.00" });
  assert.equal(defaultBracket("buy", null, { tick: "0.1", precision: 1 }), null);
});

test("order book ladder: asks on top, running totals from the touch, bars scaled to the biggest level", () => {
  const depth = {
    asks: [{ price: "4800.2", size: "3" }, { price: "4800.3", size: "6" }, { price: "4800.4", size: "1.5" }],
    bids: [{ price: "4800.0", size: "2" }, { price: "4799.9", size: "4" }, { price: "4799.8", size: "12" }],
  };
  const m = ladderModel(depth, 2);
  assert.deepEqual(m.asks.map((r) => [r.price, r.cum, r.level, r.pct]), [["4800.3", 9, 1, 100], ["4800.2", 3, 0, 50]]);
  assert.deepEqual(m.bids.map((r) => [r.price, r.cum, r.level, r.pct]), [["4800.0", 2, 0, 33], ["4799.9", 6, 1, 67]]);
  assert.ok(Math.abs(m.spread - 0.2) < 1e-9);
  assert.deepEqual(ladderModel(null), { asks: [], bids: [], spread: null });
});

test("client asks the market's depth endpoint", async () => {
  const calls = [];
  const fetchImpl = async (path, init) => {
    calls.push([init.method, path]);
    if (path === "/v1/auth/guest") return new Response(JSON.stringify({ token: "t" }), { status: 201 });
    return new Response(JSON.stringify({ depth: null }), { status: 200 });
  };
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const c = createClient({ fetchImpl, storage });
  await c.depth("global", "SBX");
  assert.deepEqual(calls.at(-1), ["GET", "/v1/markets/global/instruments/SBX/depth"]);
});

test("default bracket: buy = target above and stop below, sell = the other way, sized to the chart's bars", () => {
  // typical bar 2.0 points: stop 1.5 bars away (3.0), target twice that (6.0)
  assert.deepEqual(defaultBracket("buy", "4761.1", { tick: "0.1", precision: 1, spread: "0.4", range: 2 }), { stop_loss: "4758.1", take_profit: "4767.1" });
  assert.deepEqual(defaultBracket("sell", "4760.7", { tick: "0.1", precision: 1, spread: "0.4", range: 2 }), { stop_loss: "4763.7", take_profit: "4754.7" });
  // very quiet bars: never closer than 3 spreads (1.2) or 5 ticks
  assert.deepEqual(defaultBracket("buy", "4761.1", { tick: "0.1", precision: 1, spread: "0.4", range: 0.1 }), { stop_loss: "4759.9", take_profit: "4763.5" });
  for (const side of ["buy", "sell"]) {
    const b = defaultBracket(side, "100.00", { tick: "0.01", precision: 2, spread: "0.02", range: 0.5 });
    assert.equal(wrongSide("stop_loss", side, "100.00", b.stop_loss), false);
    assert.equal(wrongSide("take_profit", side, "100.00", b.take_profit), false);
  }
});

test("bar range averages the last bars' high-low and skips line data", () => {
  const bars = [{ high: 10, low: 8 }, { high: 12, low: 11 }, { value: 5 }, { high: 13, low: 10 }];
  assert.equal(barRange(bars, 2), 2);         // (1 + 3) / 2
  assert.equal(barRange(bars), 2);            // (2 + 1 + 3) / 3
  assert.equal(barRange([{ value: 1 }]), null);
  assert.equal(barRange([]), null);
});

test("a dragged stop or target can't cross to the wrong side of the entry", () => {
  // buy at 100: stop stays below (max 99.99), target above (min 100.01)
  assert.equal(keepSide("stop_loss", "buy", "100", 100.5, "0.01"), 99.99);
  assert.equal(keepSide("stop_loss", "buy", "100", 98, "0.01"), 98);
  assert.equal(keepSide("take_profit", "buy", "100", 99, "0.01"), 100.01);
  // sell: the other way round
  assert.equal(keepSide("stop_loss", "sell", "100", 99, "0.01"), 100.01);
  assert.equal(keepSide("take_profit", "sell", "100", 101, "0.01"), 99.99);
  assert.equal(wrongSide("take_profit", "buy", "100", "99"), true);
  assert.equal(wrongSide("take_profit", "sell", "100", "99"), false);
  assert.equal(wrongSide("stop_loss", "buy", "100", ""), false);
});

test("chart pills: market entry at the current price, $ and qty on SL / TP, cancel on everything", () => {
  const draft = { side: "sell", type: "market", quantity: "1", entryField: null, entry: "", marketPrice: "4760.7", stop_loss: "4763.7", take_profit: "4754.7" };
  const p = { valid: true, quantity: "1", loss_at_stop: "32.00", risk_pct_of_equity: "0.32", reward_at_target: "58.00", risk_reward: "1.81" };
  const [entry, sl, tp] = draftLines(draft, p);
  assert.deepEqual([entry.kind, entry.price, entry.draggable, entry.field], ["draft_entry", 4760.7, true, "entry"]);
  assert.equal(entry.pill.action, "submit");   // pressing Sell on the line places the order
  assert.deepEqual(dragRequest(entry, "4770.0"), { kind: "draft", field: "entry", price: "4770.0" });
  assert.deepEqual([entry.pill.badge, entry.pill.badgeTone, entry.pill.qty, entry.pill.text], ["Sell", "sell", "1", "Market"]);
  assert.deepEqual([sl.pill.tag, sl.pill.qty, sl.pill.money, sl.pill.moneyTone], ["SL", "1", "-$32.00", "loss"]);
  assert.deepEqual([tp.pill.tag, tp.pill.money, tp.pill.extra], ["TP", "+$58.00", "1.81R"]);
  for (const l of [entry, sl, tp]) assert.ok(l.pill.cancel);
  const live = tradingLines({ ...STATE, positions: [{ ...STATE.positions[0], pnl_at_stop_loss: "-208.00", pnl_at_take_profit: "592.00" }] }, "SBX");
  for (const l of live) assert.ok(l.pill?.cancel, l.kind);
  assert.equal(live.find((l) => l.kind === "stop_loss").pill.money, "-$208.00");
});

test("dragging the entry picks the order type that waits for that price", () => {
  // bid 99.98 / ask 100.00
  assert.equal(entryTypeFor("buy", "100.00", "99.98", "100.00"), "market");
  assert.equal(entryTypeFor("buy", "99.50", "99.98", "100.00"), "limit");   // buy cheaper: wait for a dip
  assert.equal(entryTypeFor("buy", "100.50", "99.98", "100.00"), "stop");   // buy a breakout
  assert.equal(entryTypeFor("sell", "99.98", "99.98", "100.00"), "market");
  assert.equal(entryTypeFor("sell", "100.40", "99.98", "100.00"), "limit"); // sell higher
  assert.equal(entryTypeFor("sell", "99.50", "99.98", "100.00"), "stop");   // sell a breakdown
});
