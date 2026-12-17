// Tests for Market Watch's pure parts (model.js), the shared price feed (feed.js), the REST
// client's debounced preferences (api.js) and the sidebar's width rules (sidebar.js).
// Run from the repo root with:  node --test backend/tests/js/

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  change, fmtPrice, fmtChange, fmtPct, direction, fmtVol, spreadTicks, applyQuote, applySummary, rowState,
  matchRank, searchInstruments, sortSymbols, filterSymbols, tradingActivity, groups, layoutBody, moveSymbol,
  moveSection, visibleSymbols, cleanName, pushRecent, sparkPoints, describeConditions, characteristics, compareRow,
} from "../../src/soba/static/marketwatch/model.js";
import { createFeed } from "../../src/soba/static/marketwatch/feed.js";
import { createMarketApi } from "../../src/soba/static/marketwatch/api.js";
import { clampWidth, loadSidebarPrefs, MIN_W, MAX_W } from "../../src/soba/static/marketwatch/sidebar.js";

const INSTRUMENTS = {
  EURUSD: { symbol: "EURUSD", name: "Euro / US Dollar-inspired (simulated)", asset_class: "fx", tick_size: "0.00001", precision: 5,
    trading: { min_quantity: "1000", quantity_step: "1000", contract_multiplier: "1", margin_rate: "0.02", quantity_unit: "unit", currency: "USD", tick_value: "0.00001", commission_per_unit: "0.00003", commission_rate: "0", max_leverage: "50" } },
  XAUUSD: { symbol: "XAUUSD", name: "Gold-inspired (simulated)", asset_class: "commodity", tick_size: "0.01", precision: 2,
    trading: { min_quantity: "0.01", quantity_step: "0.01", contract_multiplier: "100", margin_rate: "0.05", quantity_unit: "contract", currency: "USD", tick_value: "1", commission_per_unit: "5", commission_rate: "0", max_leverage: "20" } },
  BTCUSD: { symbol: "BTCUSD", name: "Bitcoin-inspired coin (simulated)", asset_class: "crypto", tick_size: "0.01", precision: 2,
    trading: { min_quantity: "0.001", quantity_step: "0.001", contract_multiplier: "1", margin_rate: "0.5", quantity_unit: "coin", currency: "USD", tick_value: "0.01", commission_per_unit: "0", commission_rate: "0.001", max_leverage: "2" } },
  NAS100: { symbol: "NAS100", name: "Nasdaq 100-inspired index (simulated)", asset_class: "index", tick_size: "0.1", precision: 1, trading: {} },
};

// ------------------------------------------------------------------------------- price change
test("change is (last - reference) and (last - reference) / reference x 100", () => {
  const c = change("110", "100");
  assert.equal(c.abs, 10);
  assert.equal(c.pct, 10);
  const d = change("1.08000", "1.08500");
  assert.ok(Math.abs(d.abs - -0.005) < 1e-12);
  assert.ok(Math.abs(d.pct - (-0.005 / 1.085) * 100) < 1e-9);
});

test("a missing reference gives unavailable values, never a fabricated 0", () => {
  assert.deepEqual(change("100", null), { abs: null, pct: null });
  assert.deepEqual(change("100", "0"), { abs: null, pct: null });
  assert.equal(fmtChange(null, 2), "—");
  assert.equal(fmtPct(undefined), "—");
  assert.equal(direction(null), "none");
});

test("each instrument keeps its own precision and signs don't rely on colour", () => {
  assert.equal(fmtPrice("1.085", 5), "1.08500");
  assert.equal(fmtPrice("2350.5", 2), "2350.50");
  assert.equal(fmtPrice("18500", 1), "18500.0");
  assert.equal(fmtPrice(null, 2), "—");
  assert.equal(fmtChange(0.000921, 5), "+0.00092");
  assert.equal(fmtChange(-12.345, 2), "−12.35");
  assert.equal(fmtChange(0, 2), "0.00");
  assert.equal(fmtPct(1.234), "+1.23%");
  assert.equal(fmtPct(-0.004), "0.00%");     // rounds to zero: no sign
  assert.equal(direction(-0.1), "down");
  assert.equal(fmtVol(0.1534), "15.3%");
});

test("spread in ticks", () => {
  assert.equal(spreadTicks("1.08500", "1.08506", "0.00001"), 6);
  assert.equal(spreadTicks("2350.10", "2350.25", "0.01"), 15);
  assert.equal(spreadTicks(null, "1", "0.1"), null);
});

// ------------------------------------------------------------------------------- live updates
test("quotes merge by tick sequence: duplicates and out-of-order quotes are ignored", () => {
  let row = applySummary(null, { symbol: "EURUSD", seq: 10, t: 1000, bid: "1.08000", ask: "1.08006", mid: "1.08003", spread: "0.00006", ref_price: "1.07003", high: "1.09000", low: "1.07000" }, 5);
  assert.ok(Math.abs(row.change - 0.01) < 1e-12);
  const q = (seq, mid) => ({ symbol: "EURUSD", seq, t: seq * 1000, bid: String(mid - 0.00003), ask: String(mid + 0.00003), mid: String(mid), spread: "0.00006" });
  const up = applyQuote(row, q(11, 1.081), 6);
  assert.equal(up.mid, "1.081");
  assert.equal(up.tickDir, "up");
  assert.ok(Math.abs(up.change - (1.081 - 1.07003)) < 1e-12);   // change recomputed from the reference
  assert.equal(applyQuote(up, q(11, 1.2), 7), null);   // duplicate
  assert.equal(applyQuote(up, q(9, 1.0), 7), null);    // older
  row = applyQuote(up, q(12, 1.095), 8);
  assert.equal(row.high, "1.095");                     // a new high extends the range
  assert.equal(applyQuote(row, { symbol: "EURUSD", t: 1 }, 9), null);   // no seq: rejected
});

test("an older summary keeps the newer quote but updates the reference", () => {
  const row = { symbol: "X", seq: 50, mid: "105", last: "105", ref_price: "100" };
  const r = applySummary(row, { symbol: "X", seq: 40, mid: "90", ref_price: "104", volatility: 0.2 }, 1);
  assert.equal(r.mid, "105");
  assert.equal(r.ref_price, "104");
  assert.ok(Math.abs(r.change - 1) < 1e-12);
  assert.equal(r.volatility, 0.2);
});

test("row states: loading, live, stale, paused, disconnected", () => {
  assert.equal(rowState({ row: null, connected: true, paused: false, wallNow: 0 }), "loading");
  const row = { seq: 1, seenAt: 1000 };
  assert.equal(rowState({ row, connected: true, paused: false, wallNow: 5000 }), "live");
  assert.equal(rowState({ row, connected: true, paused: false, wallNow: 12_000 }), "stale");
  assert.equal(rowState({ row, connected: true, paused: true, wallNow: 12_000 }), "paused");
  assert.equal(rowState({ row, connected: false, paused: false, wallNow: 1000 }), "disconnected");
});

// ------------------------------------------------------------------------------------ search
test("search: symbol, name, category, partial, case-insensitive, ranked (same rules as the server)", () => {
  const list = Object.values(INSTRUMENTS);
  const syms = (q, c = "") => searchInstruments(list, q, c).map((i) => i.symbol);
  assert.deepEqual(syms("xau"), ["XAUUSD"]);
  assert.deepEqual(syms("GOLD"), ["XAUUSD"]);
  assert.deepEqual(syms("eur/usd"), ["EURUSD"]);
  assert.deepEqual(syms("crypto"), ["BTCUSD"]);
  assert.deepEqual(syms("usd"), ["EURUSD", "XAUUSD", "BTCUSD"]);
  assert.deepEqual(syms("", "index"), ["NAS100"]);
  assert.deepEqual(syms("nothing"), []);
  assert.equal(matchRank(INSTRUMENTS.EURUSD, "eurusd"), 0);
  assert.equal(matchRank(INSTRUMENTS.EURUSD, "eur"), 1);
  assert.equal(matchRank(INSTRUMENTS.EURUSD, "rus"), 2);
  assert.equal(matchRank(INSTRUMENTS.EURUSD, "euro"), 3);
});

// ------------------------------------------------------------------------- sorting & filtering
test("sorting by value keeps unknown values last; manual keeps your order", () => {
  const rows = { EURUSD: { symbol: "EURUSD", change_pct: 0.5, mid: "1", spread: "0.0001" }, XAUUSD: { symbol: "XAUUSD", change_pct: -1, mid: "2000", spread: "0.5" }, BTCUSD: { symbol: "BTCUSD", change_pct: null } };
  const syms = ["BTCUSD", "XAUUSD", "EURUSD"];
  assert.deepEqual(sortSymbols(syms, rows, INSTRUMENTS, { key: "manual", dir: "asc" }), syms);
  assert.deepEqual(sortSymbols(syms, rows, INSTRUMENTS, { key: "change_pct", dir: "desc" }), ["EURUSD", "XAUUSD", "BTCUSD"]);
  assert.deepEqual(sortSymbols(syms, rows, INSTRUMENTS, { key: "change_pct", dir: "asc" }), ["XAUUSD", "EURUSD", "BTCUSD"]);
  assert.deepEqual(sortSymbols(syms, rows, INSTRUMENTS, { key: "symbol", dir: "asc" }), ["BTCUSD", "EURUSD", "XAUUSD"]);
  assert.deepEqual(sortSymbols(syms, rows, INSTRUMENTS, { key: "category", dir: "asc" }), ["XAUUSD", "BTCUSD", "EURUSD"]);
  // Spread is compared as % of price, so gold's 0.5 isn't "wider" than EURUSD just by scale.
  assert.deepEqual(sortSymbols(["XAUUSD", "EURUSD"], rows, INSTRUMENTS, { key: "spread", dir: "desc" }), ["XAUUSD", "EURUSD"]);
});

test("filters by category, direction and trading activity", () => {
  const rows = { EURUSD: { change: 0.1 }, XAUUSD: { change: -2 }, BTCUSD: { change: null } };
  const syms = ["EURUSD", "XAUUSD", "BTCUSD"];
  assert.deepEqual(filterSymbols(syms, rows, INSTRUMENTS, { category: "fx" }), ["EURUSD"]);
  assert.deepEqual(filterSymbols(syms, rows, INSTRUMENTS, { change: "up" }), ["EURUSD"]);
  assert.deepEqual(filterSymbols(syms, rows, INSTRUMENTS, { change: "down" }), ["XAUUSD"]);
  const act = tradingActivity({
    positions: [{ symbol: "XAUUSD", id: "p1" }],
    orders: [{ symbol: "XAUUSD", role: "stop_loss", position_id: "p1" }, { symbol: "BTCUSD", role: "entry" }],
  });
  assert.deepEqual(act, { XAUUSD: { positions: 1, orders: 0 }, BTCUSD: { positions: 0, orders: 1 } });  // a stop loss belongs to its position
  assert.deepEqual(filterSymbols(syms, rows, INSTRUMENTS, { trading: "positions" }, act), ["XAUUSD"]);
  assert.deepEqual(filterSymbols(syms, rows, INSTRUMENTS, { trading: "orders" }, act), ["BTCUSD"]);
});

// ------------------------------------------------------------------------------------- layout
const LIST = {
  sections: [{ id: "s2", name: "Crypto", position: 1, collapsed: true }, { id: "s1", name: "Metals", position: 0, collapsed: false }],
  items: [
    { symbol: "BTCUSD", section_id: "s2", position: 3 }, { symbol: "EURUSD", section_id: null, position: 0 },
    { symbol: "XAUUSD", section_id: "s1", position: 2 }, { symbol: "GBPUSD", section_id: null, position: 1 },
  ],
};

test("groups: ungrouped first, then sections in order; layout round-trips", () => {
  const gs = groups(LIST);
  assert.deepEqual(gs.map((g) => [g.section?.name ?? null, g.symbols]), [[null, ["EURUSD", "GBPUSD"]], ["Metals", ["XAUUSD"]], ["Crypto", ["BTCUSD"]]]);
  assert.deepEqual(layoutBody(gs), { ungrouped: ["EURUSD", "GBPUSD"], sections: [{ id: "s1", symbols: ["XAUUSD"] }, { id: "s2", symbols: ["BTCUSD"] }] });
  assert.deepEqual(visibleSymbols(gs), ["EURUSD", "GBPUSD", "XAUUSD"]);   // Crypto is collapsed
});

test("moving instruments within and between sections, and reordering sections", () => {
  const gs = groups(LIST);
  let m = moveSymbol(gs, "GBPUSD", null, 0);
  assert.deepEqual(m[0].symbols, ["GBPUSD", "EURUSD"]);
  m = moveSymbol(gs, "EURUSD", "s2", 0);
  assert.deepEqual(layoutBody(m), { ungrouped: ["GBPUSD"], sections: [{ id: "s1", symbols: ["XAUUSD"] }, { id: "s2", symbols: ["EURUSD", "BTCUSD"] }] });
  m = moveSymbol(gs, "XAUUSD", null);           // to the end of the ungrouped part
  assert.deepEqual(m[0].symbols, ["EURUSD", "GBPUSD", "XAUUSD"]);
  assert.equal(moveSymbol(gs, "XAUUSD", "nope", 0), gs);
  const s = moveSection(gs, "s2", 0);
  assert.deepEqual(layoutBody(s).sections.map((x) => x.id), ["s2", "s1"]);
  // every item is still listed exactly once (the server checks this too)
  const all = (b) => [...b.ungrouped, ...b.sections.flatMap((x) => x.symbols)].sort();
  assert.deepEqual(all(layoutBody(m)), ["BTCUSD", "EURUSD", "GBPUSD", "XAUUSD"]);
});

test("names are validated like the server", () => {
  assert.deepEqual(cleanName("  Swing   Trading "), { name: "Swing Trading" });
  assert.ok(cleanName("   ").error);
  assert.ok(cleanName("x".repeat(41)).error);
  assert.ok(cleanName("bad\u0007").error);
});

test("recently viewed: newest first, no duplicates, bounded", () => {
  let r = [];
  for (const s of ["A", "B", "A", "C"]) r = pushRecent(r, s, 3);
  assert.deepEqual(r, ["C", "A", "B"]);
  r = pushRecent(r, "D", 3);
  assert.deepEqual(r, ["D", "C", "A"]);
});

test("sparklines use the real points (nothing invented)", () => {
  assert.equal(sparkPoints(["1"], 10, 10), null);
  const p = sparkPoints(["1", "3", "2"], 10, 10, 0).split(" ");
  assert.deepEqual(p, ["0.0,10.0", "5.0,0.0", "10.0,5.0"]);
});

// ---------------------------------------------------------------------------- Learning Assist
test("instrument characteristics come from the configured specification", () => {
  const lines = Object.fromEntries(characteristics(INSTRUMENTS.XAUUSD).map((l) => [l.k, l.text]));
  assert.match(lines.Quantity, /minimum 0\.01, in steps of 0\.01/);
  assert.match(lines.Multiplier, /100 USD/);
  assert.match(lines.Costs, /5 USD commission per contract/);
  assert.match(lines.Leverage, /20x.*5\.0%/);
  assert.match(Object.fromEntries(characteristics(INSTRUMENTS.BTCUSD).map((l) => [l.k, l.text])).Costs, /0\.10% commission/);
});

test("conditions are described, with insufficient-data states and no advice", () => {
  const none = describeConditions({ volatility: { label: "insufficient_data" }, direction: { label: "insufficient_data" }, spread: { label: "insufficient_data" } });
  assert.ok(none.every((l) => l.label === "Insufficient data"));
  const lines = describeConditions({
    volatility: { label: "elevated", now: 0.3, usual: 0.2 }, direction: { label: "upward", efficiency: 0.45 },
    atr: { value: "1.25", pct: 0.05 }, spread: { label: "wider", now: "0.30", usual: "0.15" },
  });
  const text = lines.map((l) => l.text).join(" ").toLowerCase();
  assert.match(text, /higher than usual/);
  assert.match(text, /mostly upward/);
  assert.doesNotMatch(text, /\b(buy|sell|should|will)\b/);
});

test("comparison uses normalised numbers and the broker's margin rule", () => {
  const x = compareRow(INSTRUMENTS.XAUUSD, { mid: "2000", bid: "1999.9", ask: "2000.1", spread: "0.2", volatility: 0.16 }, 30);
  assert.equal(x.exposure, 2000 * 0.01 * 100);
  assert.equal(x.margin, 2000 * 0.05);                 // max(5%, 1/30) = 5%
  assert.equal(x.onePct, 20);
  assert.equal(x.spreadTicks, 20);
  assert.ok(Math.abs(x.spreadPct - 0.01) < 1e-12);
  const b = compareRow(INSTRUMENTS.BTCUSD, { mid: "60000", bid: "59990", ask: "60010", spread: "20" }, 30);
  assert.equal(b.margin, 60 * 0.5);
  const e = compareRow(INSTRUMENTS.EURUSD, { mid: "1.1" }, 100);
  assert.ok(Math.abs(e.margin - 1100 * 0.02) < 1e-9);  // max(2%, 1%) = 2%
  assert.equal(compareRow(INSTRUMENTS.EURUSD, null).exposure, null);
});

// ------------------------------------------------------------------------------- shared feed
function feedHarness() {
  const sent = [];
  const timers = [];
  const feed = createFeed({ send: (m) => sent.push(m), now: () => 1000, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  const flush = () => { while (timers.length) timers.shift()(); };
  return { feed, sent, flush };
}
const subs = (sent) => sent.filter((m) => m.op === "subscribe");

test("feed: one subscription for many users; reference counted; no duplicates", () => {
  const { feed, sent, flush } = feedHarness();
  feed.setMarket("global");
  feed.onOpen();
  const relA = feed.acquire("EURUSD");
  const relB = feed.acquire("EURUSD");    // chart and watchlist both show EURUSD
  feed.acquire("XAUUSD");
  flush();
  assert.equal(subs(sent).length, 1);
  assert.deepEqual(subs(sent)[0].symbols, ["EURUSD", "XAUUSD"]);
  const id = subs(sent)[0].id;
  feed.onMessage({ type: "subscribed", id });
  feed.onMessage({ type: "snapshot", id, seq: 0, channel: "watch", status: "running", summaries: [{ symbol: "EURUSD", seq: 5, mid: "1.1", ref_price: "1.0" }] });
  relA(); flush();
  assert.equal(subs(sent).length, 1);     // still one user of EURUSD: nothing changes
  relB(); relB(); flush();                // releasing twice is harmless
  assert.equal(subs(sent).length, 2);
  assert.deepEqual(subs(sent)[1].symbols, ["XAUUSD"]);
  assert.equal(feed.debug().subscriptions, 2);   // the old one stays until the new snapshot...
  const id2 = subs(sent)[1].id;
  feed.onMessage({ type: "snapshot", id: id2, seq: 0, channel: "watch", summaries: [] });
  assert.equal(feed.debug().subscriptions, 1);   // ...then it's dropped
  assert.deepEqual(sent.at(-1), { op: "unsubscribe", id });
  // A late message of the old subscription is ignored.
  assert.equal(feed.onMessage({ type: "watch", id, seq: 1, quotes: [{ symbol: "EURUSD", seq: 9, mid: "9" }] }), true);
  assert.equal(feed.row("EURUSD").mid, "1.1");
});

test("feed: sequence gaps resubscribe once; duplicate quotes don't move prices; listeners", () => {
  const { feed, sent, flush } = feedHarness();
  feed.setMarket("global"); feed.onOpen();
  const seen = [];
  feed.acquire("EURUSD", (row) => seen.push(row.mid));
  flush();
  const id = subs(sent)[0].id;
  feed.onMessage({ type: "snapshot", id, seq: 0, summaries: [{ symbol: "EURUSD", seq: 5, mid: "1.1", ref_price: "1.0" }] });
  feed.onMessage({ type: "watch", id, seq: 1, quotes: [{ symbol: "EURUSD", seq: 6, mid: "1.2" }] });
  feed.onMessage({ type: "watch", id, seq: 2, quotes: [{ symbol: "EURUSD", seq: 6, mid: "1.9" }] });  // duplicate tick
  assert.equal(feed.row("EURUSD").mid, "1.2");
  assert.deepEqual(seen, ["1.1", "1.2"]);
  feed.onMessage({ type: "watch", id, seq: 9, quotes: [{ symbol: "EURUSD", seq: 7, mid: "1.3" }] });   // gap
  feed.onMessage({ type: "watch", id, seq: 10, quotes: [] });
  assert.equal(subs(sent).length, 2);       // exactly one fresh snapshot requested
  assert.equal(feed.row("EURUSD").mid, "1.2");
});

test("feed: reconnect starts over with one subscription; disconnect keeps last prices", () => {
  const { feed, sent, flush } = feedHarness();
  feed.setMarket("global"); feed.onOpen();
  feed.acquire("EURUSD"); flush();
  const id = subs(sent)[0].id;
  feed.onMessage({ type: "snapshot", id, seq: 0, summaries: [{ symbol: "EURUSD", seq: 5, mid: "1.1" }] });
  feed.onClose();
  assert.equal(feed.connected, false);
  assert.equal(feed.row("EURUSD").mid, "1.1");   // kept, shown as disconnected (not replaced)
  feed.onOpen();
  assert.equal(subs(sent).length, 2);
  assert.equal(sent.filter((m) => m.op === "unsubscribe").length, 0);   // a new socket has nothing to unsubscribe
  feed.setMarket("practice-demo");               // another market: rows start empty
  assert.equal(feed.row("EURUSD"), null);
});

// ------------------------------------------------------------------------------- api + sidebar
test("preferences are merged and sent once after a pause", async () => {
  const calls = [];
  const timers = [];
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const api = createMarketApi(async (method, path, body) => { calls.push([method, path, body]); return { ...body }; },
    { storage, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  api.setPrefs({ columns: ["last"] });
  api.setPrefs({ sort: { key: "symbol", dir: "asc" } });
  api.setPrefs({ columns: ["last", "bid"] });
  assert.equal(calls.length, 0);
  assert.deepEqual(api.cachedPrefs().columns, ["last", "bid"]);   // shown immediately
  await timers.at(-1)();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ["PATCH", "/v1/market-prefs", { columns: ["last", "bid"], sort: { key: "symbol", dir: "asc" } }]);
});

test("sidebar width is clamped and always leaves the chart room", () => {
  assert.equal(clampWidth(100, 1400), MIN_W);
  assert.equal(clampWidth(5000, 4000), MAX_W);
  assert.equal(clampWidth(500, 800), 440);    // 800 - 360 for the chart
  assert.equal(clampWidth(500, 500), MIN_W);
  const mem = new Map([["soba.sidebar.v1", '{"open":true,"module":"watch","width":9999}']]);
  assert.deepEqual(loadSidebarPrefs({ getItem: (k) => mem.get(k) ?? null }), { open: true, module: "watch", width: MAX_W, widths: {} });
  assert.deepEqual(loadSidebarPrefs({ getItem: () => "not json" }), { open: false, module: null, width: 330, widths: {} });
  // each module remembers its own width (the journal is wider than Market Watch)
  const per = new Map([["soba.sidebar.v1", '{"open":true,"module":"journal","width":400,"widths":{"watch":300,"journal":9999}}']]);
  assert.deepEqual(loadSidebarPrefs({ getItem: (k) => per.get(k) ?? null }).widths, { watch: 300, journal: MAX_W });
});
