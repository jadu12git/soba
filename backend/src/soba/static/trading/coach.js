// Learning Assist for trading: the pre-trade review, the post-trade review, the trade journal
// and the practice risk rules form. Pure functions and HTML strings (no DOM), so Node can test
// them. index.js shows them; the drawings' "Learning Assist" switch turns the coaching on or off.
//
// Every number here comes from the server (the order preview, the closed trade). The coach only
// compares those numbers with simple, well-known rules of thumb and explains them in words.

import { fmtMoney, fmtSigned, pnlTone, fmtDuration } from "./model.js";
import { esc } from "./ticket.js";

// Rules of thumb used by the reviews. Practice guidance, not financial advice.
export const RULES = {
  maxRiskPct: 2,       // risk at most ~1-2% of equity on one trade
  minRewardRisk: 1,    // aim to win at least what you risk
  maxSpreadShare: 25,  // the spread shouldn't eat more than a quarter of the risk
};

/**
 * Pre-trade checklist from the server's preview of this exact order.
 * Each item: { level: "ok" | "warn", text }. The server's own warnings come first.
 */
export function preTradeChecks(p, rules = RULES) {
  if (!p?.valid) return [];
  const out = (p.warnings ?? []).map((w) => ({ level: "warn", text: w.message }));
  const serverSaidNoStop = (p.warnings ?? []).some((w) => w.code === "no_stop_loss" || w.code === "limit_stop_required");
  if (!p.loss_at_stop) { if (!serverSaidNoStop) out.push({ level: "warn", text: "No stop loss: nothing limits the loss if the price runs against you." }); }
  else {
    const pct = +p.risk_pct_of_equity;
    if (Number.isFinite(pct)) {
      out.push(pct > rules.maxRiskPct
        ? { level: "warn", text: `This risks ${pct}% of your equity. Many traders keep it to ${rules.maxRiskPct}% or less, so a losing streak doesn't sink the account.` }
        : { level: "ok", text: `Risk is ${pct}% of equity (${fmtMoney(p.loss_at_stop)} if the stop fills).` });
    }
    const spread = +p.spread_cost, loss = +p.loss_at_stop;
    if (loss > 0 && spread / loss * 100 > rules.maxSpreadShare) {
      out.push({ level: "warn", text: `The spread alone (${fmtMoney(p.spread_cost)}) is ${Math.round(spread / loss * 100)}% of your risk. The stop may be too close for this instrument.` });
    }
  }
  if (p.risk_reward) {
    const rr = +p.risk_reward;
    out.push(rr < rules.minRewardRisk
      ? { level: "warn", text: `The target pays ${rr}x the risk. Below 1x you need to win more than half your trades just to break even.` }
      : { level: "ok", text: `The target pays ${rr}x the risk. You'd break even winning ${Math.round(100 / (1 + rr))}% of trades like this.` });
  } else if (p.loss_at_stop) {
    out.push({ level: "warn", text: "No take profit: decide now where you'd take the win, or how you'll trail the stop." });
  }
  return out;
}

export function preTradeHtml(checks) {
  if (!checks.length) return "";
  const warn = checks.filter((c) => c.level === "warn").length;
  return `<div class="review" role="group" aria-label="Pre-trade review">
    <h4>Pre-trade review ${warn ? `<span class="tag warn">${warn} to check</span>` : `<span class="tag ok">looks planned</span>`}</h4>
    <ul>${checks.map((c) => `<li class="${c.level}"><span aria-hidden="true">${c.level === "ok" ? "✓" : "!"}</span> ${esc(c.text)}</li>`).join("")}</ul>
  </div>`;
}

/**
 * Post-trade review of one closed trade (the server's trade record).
 * Distances are in price units; R values need the stop loss the trade started with.
 */
export function tradeReview(t) {
  const long = t.direction === "long";
  const entry = +t.entry_price, exit = +t.exit_price;
  const dirn = long ? 1 : -1;
  const moved = (exit - entry) * dirn;                               // + = in your favour
  const best = t.mfe_price != null ? (+t.mfe_price - entry) * dirn : null;   // furthest in favour
  const worst = t.mae_price != null ? (+t.mae_price - entry) * dirn : null;  // furthest against (negative)
  const sl = t.initial_stop_loss != null ? +t.initial_stop_loss : null;
  const riskDist = sl != null ? Math.abs(entry - sl) : null;
  const inR = (d) => (riskDist && d != null ? d / riskDist : null);
  const captured = best != null && best > 0 ? Math.max(-1, Math.min(1, moved / best)) : null;
  const notes = [];
  if (sl == null) notes.push({ level: "warn", text: "There was no stop loss at the start. Next time, decide where you're wrong before you enter." });
  else notes.push({ level: "ok", text: `You planned the risk: stop at ${t.initial_stop_loss}, ${round(riskDist)} away from the entry.` });
  if (t.exit_reason === "stop_loss" || t.exit_reason === "trailing_stop") {
    notes.push({ level: "ok", text: "The stop did its job and closed the trade as planned. Small planned losses are part of trading." });
  } else if (t.exit_reason === "take_profit") {
    notes.push({ level: "ok", text: "The target was reached: the plan played out." });
  } else if (t.exit_reason === "liquidation") {
    notes.push({ level: "warn", text: "The margin policy closed this trade. The position was too large for the account." });
  } else if (t.exit_reason === "manual" || t.exit_reason === "partial_close") {
    if (+t.net_pnl < 0 && sl != null && worst != null && riskDist && -worst < riskDist * 0.5) {
      notes.push({ level: "info", text: "You closed early, before the price got halfway to your stop. Was it a planned exit or nerves?" });
    } else if (+t.net_pnl > 0 && captured != null && captured < 0.5) {
      notes.push({ level: "info", text: `You kept ${Math.round(captured * 100)}% of the best move. A target or a trailing stop can help keep more.` });
    } else {
      notes.push({ level: "info", text: "You closed this trade yourself. Note why, so you can tell later whether it was the plan." });
    }
  }
  if (worst != null && riskDist && -worst > riskDist * 0.8 && +t.net_pnl > 0) {
    notes.push({ level: "info", text: "It came close to the stop before working out. The entry might be improved by waiting for a better price." });
  }
  if (+t.gross_pnl > 0 && +t.net_pnl <= 0) {
    notes.push({ level: "warn", text: "The price moved your way, but costs turned it into a loss. Small targets are hard to trade after commission and spread." });
  }
  return {
    r: t.r_multiple != null ? +t.r_multiple : null,
    moved, best, worst,
    bestR: inR(best), worstR: inR(worst), captured,
    notes,
  };
}

const round = (x, d = 4) => (x == null ? null : +x.toFixed(d));
const fmtR = (x) => (x == null ? "–" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}R`);

const RATINGS = [["", "Not rated"], ["followed", "Followed my plan"], ["partly", "Partly"], ["broke", "Broke my plan"]];

/** The post-trade review dialog body; `entry` is the journal entry saved in this browser. */
export function tradeReviewHtml(t, rv, entry = {}) {
  const pct = rv.captured == null ? "–" : `${Math.round(rv.captured * 100)}%`;
  const row = (k, v, note = "") => `<div><dt>${k}</dt><dd>${v}${note ? ` <small>${esc(note)}</small>` : ""}</dd></div>`;
  return `<h3>Review: ${esc(t.direction)} ${esc(t.quantity)} ${esc(t.symbol)}</h3>
    <dl class="detail">
      ${row("Result", `<span class="pnl ${pnlTone(t.net_pnl)}">${esc(fmtSigned(t.net_pnl))}</span>`, "after costs")}
      ${row("R multiple", esc(fmtR(rv.r)), "result ÷ planned risk")}
      ${row("Entry → exit", `${esc(t.entry_price)} → ${esc(t.exit_price)}`)}
      ${row("How it ended", esc(String(t.exit_reason).replaceAll("_", " ")))}
      ${row("Best point", rv.best == null ? "–" : `${esc(t.mfe_price)}${rv.bestR == null ? "" : ` <small>(${esc(fmtR(rv.bestR))})</small>`}`, "furthest in your favour")}
      ${row("Worst point", rv.worst == null ? "–" : `${esc(t.mae_price)}${rv.worstR == null ? "" : ` <small>(${esc(fmtR(rv.worstR))})</small>`}`, "furthest against you")}
      ${row("Kept of the best move", pct)}
      ${row("Held", esc(fmtDuration(t.holding_ms)), "simulated time")}
      ${row("Costs", esc(fmtMoney(t.commission)))}
    </dl>
    <h4>What the coach sees</h4>
    <ul class="coach">${rv.notes.map((n) => `<li class="${n.level}">${esc(n.text)}</li>`).join("")}</ul>
    <h4>Your journal</h4>
    <label>Did you follow your plan? <select name="rating">${RATINGS.map(([v, l]) => `<option value="${v}"${(entry.rating ?? "") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
    <label>Notes <textarea name="note" rows="3" maxlength="2000" placeholder="Why did you enter? Why did you exit? What would you repeat?">${esc(entry.note ?? "")}</textarea></label>
    <p class="note">Your journal is saved in this browser only. Prices are simulated.</p>`;
}

// ---- trade journal (this browser) ----------------------------------------------------------------
const JOURNAL_KEY = "soba.journal.v1";

export function loadJournal(storage = globalThis.localStorage) {
  try { const j = JSON.parse(storage?.getItem(JOURNAL_KEY) ?? "{}"); return j && typeof j === "object" ? j : {}; } catch { return {}; }
}
export function saveJournalEntry(tradeId, entry, storage = globalThis.localStorage) {
  const j = loadJournal(storage);
  const clean = { note: String(entry.note ?? "").slice(0, 2000), rating: RATINGS.some(([v]) => v === entry.rating) ? entry.rating : "" };
  if (!clean.note && !clean.rating) delete j[tradeId]; else j[tradeId] = clean;
  try { storage?.setItem(JOURNAL_KEY, JSON.stringify(j)); } catch { /* private mode */ }
  return j;
}

// ---- practice risk rules -----------------------------------------------------------------------
export const RISK_FIELDS = [
  ["max_risk_pct", "Max risk per trade (% of equity)", "decimal", "e.g. 1"],
  ["max_daily_loss", "Max loss per simulated day ($)", "decimal", "e.g. 300"],
  ["max_positions", "Max open positions", "int", "e.g. 3"],
  ["max_leverage", "Max leverage used (exposure ÷ equity)", "int", "e.g. 5"],
  ["max_exposure_per_instrument", "Max exposure per instrument ($)", "decimal", "e.g. 20000"],
  ["cooldown_minutes", "Pause after the daily loss limit (simulated minutes)", "int", "e.g. 60"],
];

export function riskRulesHtml(r = {}) {
  const f = RISK_FIELDS.map(([k, label, , ph]) => `<label>${esc(label)} <input name="${k}" value="${esc(r[k] ?? "")}" inputmode="decimal" placeholder="${esc(ph)} (empty = no limit)"></label>`).join("");
  return `<h3>Practice risk rules</h3>
    <p class="hint">Limits you set for yourself. Leave a box empty for no limit.</p>
    ${f}
    <label class="chk"><input type="checkbox" name="require_stop_loss"${r.require_stop_loss ? " checked" : ""}> Every new position needs a stop loss</label>
    <label class="chk"><input type="checkbox" name="enforce"${r.enforce ? " checked" : ""}> Block orders that break a rule (otherwise you get a warning)</label>`;
}

/** Form values (strings) -> request body. Throws an Error with a readable message. */
export function parseRiskRules(values) {
  const body = { require_stop_loss: !!values.require_stop_loss, enforce: !!values.enforce };
  for (const [k, label, kind] of RISK_FIELDS) {
    const v = String(values[k] ?? "").trim().replaceAll(",", "");
    if (!v) { body[k] = null; continue; }
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${label}: enter a positive number or leave it empty.`);
    if (kind === "int") {
      if (!Number.isInteger(n)) throw new Error(`${label}: enter a whole number.`);
      body[k] = n;
    } else body[k] = v;
  }
  return body;
}

/** One line for the account view. */
export function riskRulesSummary(r = {}) {
  const parts = [];
  if (r.max_risk_pct) parts.push(`${r.max_risk_pct}% per trade`);
  if (r.max_daily_loss) parts.push(`${fmtMoney(r.max_daily_loss)} a day`);
  if (r.max_positions) parts.push(`${r.max_positions} position${+r.max_positions === 1 ? "" : "s"}`);
  if (r.max_leverage) parts.push(`leverage ${r.max_leverage}x`);
  if (r.max_exposure_per_instrument) parts.push(`${fmtMoney(r.max_exposure_per_instrument)} per instrument`);
  if (r.require_stop_loss) parts.push("stop loss required");
  if (!parts.length) return "No rules set";
  return `${parts.join(" · ")} (${r.enforce ? "enforced" : "warnings only"})`;
}
