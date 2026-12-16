// Tests for the trading UI's pure parts (model.js) and the API client (client.js).
// Run from the repo root with:  node --test backend/tests/js/

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fmtMoney, fmtSigned, pnlTone, snapPrice, fmtDuration, describeOrder, emptyAccount, applySnapshot, noteEvent,
  tradingLines, lineAt, dragRequest, fillMarkers, sortRows, filterRows, eventMessage,
} from "../../src/soba/static/trading/model.js";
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
