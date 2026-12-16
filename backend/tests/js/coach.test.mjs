// Tests for the trading coach (static/trading/coach.js). Run: node --test backend/tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  preTradeChecks, preTradeHtml, tradeReview, tradeReviewHtml, parseRiskRules, riskRulesSummary,
  loadJournal, saveJournalEntry,
} from "../../src/soba/static/trading/coach.js";

const PREVIEW = { valid: true, loss_at_stop: "50.00", risk_pct_of_equity: "0.50", spread_cost: "3.00", risk_reward: "2.00", warnings: [] };

test("a planned order passes the pre-trade review", () => {
  const c = preTradeChecks(PREVIEW);
  assert.deepEqual(c.map((x) => x.level), ["ok", "ok"]);
  assert.match(c[1].text, /break even winning 33%/);
  assert.match(preTradeHtml(c), /looks planned/);
});

test("the review flags missing stops, big risk, wide spreads and poor targets", () => {
  const noStop = preTradeChecks({ valid: true, spread_cost: "1", warnings: [{ code: "high_exposure", message: "Big <exposure>" }] });
  assert.equal(noStop[0].text, "Big <exposure>");          // server warnings first
  assert.match(noStop[1].text, /No stop loss/);
  assert.match(preTradeHtml(noStop), /Big &lt;exposure&gt;/);    // escaped
  // the server already warned about the missing stop: not said twice
  const once = preTradeChecks({ valid: true, warnings: [{ code: "no_stop_loss", message: "No stop loss set" }] });
  assert.deepEqual(once.map((c) => c.text), ["No stop loss set"]);
  const risky = preTradeChecks({ ...PREVIEW, risk_pct_of_equity: "5.00", spread_cost: "20.00", risk_reward: "0.50" });
  assert.deepEqual(risky.map((x) => x.level), ["warn", "warn", "warn"]);
  assert.match(risky[1].text, /40% of your risk/);
  assert.match(preTradeHtml(risky), /3 to check/);
  const noTarget = preTradeChecks({ ...PREVIEW, risk_reward: undefined });
  assert.match(noTarget.at(-1).text, /No take profit/);
  assert.deepEqual(preTradeChecks({ valid: false }), []);
});

const TRADE = {
  id: "t1", symbol: "SBX", direction: "long", quantity: "1", entry_price: "100", exit_price: "104",
  initial_stop_loss: "98", mfe_price: "108", mae_price: "99", gross_pnl: "4.00", net_pnl: "3.00",
  commission: "1.00", r_multiple: "1.50", exit_reason: "manual", holding_ms: 60_000,
};

test("post-trade review measures the move in R and how much was kept", () => {
  const rv = tradeReview(TRADE);
  assert.equal(rv.moved, 4);
  assert.equal(rv.best, 8);
  assert.equal(rv.worst, -1);
  assert.equal(rv.bestR, 4);
  assert.equal(rv.worstR, -0.5);
  assert.equal(rv.captured, 0.5);
  assert.equal(rv.r, 1.5);
  assert.match(rv.notes[0].text, /stop at 98, 2 away/);
  const short = tradeReview({ ...TRADE, direction: "short", exit_price: "97", mfe_price: "95", mae_price: "101", initial_stop_loss: "102", net_pnl: "2" });
  assert.equal(short.best, 5);
  assert.equal(short.worst, -1);
  assert.equal(short.captured, 0.6);
});

test("post-trade review notes: no stop, early nervous exit, costs ate the win, liquidation", () => {
  assert.equal(tradeReview({ ...TRADE, initial_stop_loss: null }).notes[0].level, "warn");
  assert.equal(tradeReview({ ...TRADE, initial_stop_loss: null }).bestR, null);
  const nervous = tradeReview({ ...TRADE, exit_price: "99.5", net_pnl: "-1.50", gross_pnl: "-0.50", mae_price: "99.5" });
  assert.match(nervous.notes[1].text, /closed early/);
  const costs = tradeReview({ ...TRADE, gross_pnl: "0.50", net_pnl: "-0.50" });
  assert.match(costs.notes.at(-1).text, /costs turned it into a loss/);
  assert.match(tradeReview({ ...TRADE, exit_reason: "liquidation" }).notes[1].text, /margin policy/);
  const h = tradeReviewHtml({ ...TRADE, symbol: "<b>" }, tradeReview(TRADE), { note: "fomo", rating: "broke" });
  assert.match(h, /&lt;b&gt;/);
  assert.match(h, /\+1\.50R/);
  assert.match(h, /<option value="broke" selected>/);
  assert.match(h, />fomo<\/textarea>/);
});

test("risk rules: empty means no limit, bad input explains itself", () => {
  assert.deepEqual(parseRiskRules({ max_risk_pct: "1", max_daily_loss: "1,000", max_positions: "3", enforce: true }), {
    require_stop_loss: false, enforce: true, max_risk_pct: "1", max_daily_loss: "1000", max_positions: 3,
    max_leverage: null, max_exposure_per_instrument: null, cooldown_minutes: null,
  });
  assert.throws(() => parseRiskRules({ max_positions: "2.5" }), /whole number/);
  assert.throws(() => parseRiskRules({ max_risk_pct: "-1" }), /positive number/);
  assert.equal(riskRulesSummary({}), "No rules set");
  assert.equal(riskRulesSummary({ max_positions: 1, enforce: true }), "1 position (enforced)");
  assert.equal(riskRulesSummary({ max_risk_pct: "1", require_stop_loss: true, enforce: false }), "1% per trade · stop loss required (warnings only)");
});

test("journal entries are kept per trade and removed when emptied", () => {
  const m = new Map();
  const storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  saveJournalEntry("t1", { note: "good", rating: "followed" }, storage);
  saveJournalEntry("t2", { note: "x", rating: "nonsense" }, storage);
  assert.deepEqual(loadJournal(storage), { t1: { note: "good", rating: "followed" }, t2: { note: "x", rating: "" } });
  saveJournalEntry("t1", { note: "", rating: "" }, storage);
  assert.deepEqual(Object.keys(loadJournal(storage)), ["t2"]);
});
