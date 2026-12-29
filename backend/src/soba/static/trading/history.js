// History screens for the trading panel: the Performance tab and the order detail view.
//
// Both only lay out what the server sent:
//   GET /v1/accounts/{a}/stats?period=   performance of one account period, from closed trades
//   GET /v1/accounts/{a}/orders/{o}      one order, every state it went through, and its fills
// Pure string builders (no DOM), so Node tests can check them.

import { fmtMoney, fmtSigned, pnlTone, fmtSimTime, fmtDuration, describeOrder, curvePath } from "./model.js";
import { esc } from "./ticket.js";

const signed = (v) => `<span class="pnl ${pnlTone(v)}">${esc(fmtSigned(v))}</span>`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const dash = (v, fn = esc) => (v === null || v === undefined || v === "" ? "–" : fn(v));

const EXIT_NAMES = {
  manual: "Closed by you", stop_loss: "Stop loss", take_profit: "Take profit", trailing_stop: "Trailing stop",
  liquidation: "Margin close-out", market_reset: "Market restarted", market_ended: "Practice market ended", account_reset: "Account reset", partial_close: "Partly closed by you", opposite_order: "Opposite order",
  challenge_breach: "Closed by a loss limit", challenge_rule: "Closed by a rule", challenge_end: "Challenge or competition ended",
};

/** The Performance tab. `stats` is the server's /stats answer. */
export function performanceHtml(s) {
  if (!s) return `<p class="empty">Loading…</p>`;
  if (!s.trades) {
    return `<p class="empty">No closed trades in period ${esc(s.period_number)} yet. Statistics appear after your first trade closes.</p>`;
  }
  const W = 320, H = 90;
  const c = curvePath(s.curve, W, H);
  const up = +s.net_pnl >= 0;
  const cell = (k, v, note = "") => `<div><dt>${k}</dt><dd>${v}${note ? ` <small>${note}</small>` : ""}</dd></div>`;
  const pf = s.profit_factor === null ? "–" : esc(s.profit_factor);
  const sym = Object.entries(s.by_symbol)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.trades}</td><td>${v.trades ? Math.round((v.wins / v.trades) * 100) : 0}%</td><td>${signed(v.net_pnl)}</td></tr>`).join("");
  const exits = Object.entries(s.by_exit_reason)
    .map(([k, n]) => `<li>${esc(EXIT_NAMES[k] ?? k.replaceAll("_", " "))}: <b>${n}</b></li>`).join("");
  return `<div class="perf">
    <figure class="curve">
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Balance after each closed trade, from ${esc(fmtMoney(s.initial_balance))} to ${esc(fmtMoney(s.curve.at(-1).balance))}">
        <line x1="0" x2="${W}" y1="${c.baseY.toFixed(1)}" y2="${c.baseY.toFixed(1)}" class="base"/>
        <path d="${c.d}" class="${up ? "up" : "down"}"/>
      </svg>
      <figcaption>Balance after each closed trade (period ${esc(s.period_number)}, started at ${esc(fmtMoney(s.initial_balance))})</figcaption>
    </figure>
    <dl class="summary">
      ${cell("Net P&amp;L", signed(s.net_pnl), "after costs")}
      ${cell("Trades", `${s.trades}`, `${s.wins} won · ${s.losses} lost${s.breakeven ? ` · ${s.breakeven} even` : ""}`)}
      ${cell("Win rate", `${dash(s.win_rate)}%`)}
      ${cell("Profit factor", pf, "won ÷ lost; above 1 is profitable")}
      ${cell("Average win", dash(s.avg_win, fmtMoney))}
      ${cell("Average loss", dash(s.avg_loss, fmtMoney))}
      ${cell("Expectancy", s.expectancy === null ? "–" : signed(s.expectancy), "average result per trade")}
      ${cell("Average R", dash(s.avg_r), s.r_trades ? `${s.r_trades} trades had a planned risk` : "set a stop loss to measure R")}
      ${cell("Largest win", signed(s.largest_win))}
      ${cell("Largest loss", signed(s.largest_loss))}
      ${cell("Max drawdown", `${esc(fmtMoney(s.max_drawdown))} <small>(${esc(s.max_drawdown_pct)}%)</small>`, "biggest fall from a high, closed trades only")}
      ${cell("Streaks", `${plural(s.longest_win_streak, "win", "wins")} · ${plural(s.longest_loss_streak, "loss", "losses")}`, "longest in a row")}
      ${cell("Average hold", dash(s.avg_holding_ms, fmtDuration), "simulated time")}
      ${cell("Costs", esc(fmtMoney(s.commission)), +s.financing ? `financing ${esc(fmtSigned(s.financing))}` : "commission")}
      ${cell("With a stop loss", `${s.with_stop} of ${s.trades}`)}
    </dl>
    <div class="split">
      <table><thead><tr><th scope="col">Instrument</th><th scope="col">Trades</th><th scope="col">Won</th><th scope="col">Net</th></tr></thead><tbody>${sym}</tbody></table>
      <div><h4>How trades ended</h4><ul class="exits">${exits}</ul></div>
    </div>
    <p class="note">Simulated market, virtual money. Past results in a simulation say little about real trading.</p>
  </div>`;
}

const STATE_NAMES = {
  created: "Created", submitted: "Sent to the broker", validating: "Checking", accepted: "Accepted",
  pending: "Waiting", triggered: "Triggered", partially_filled: "Partly filled", filled: "Filled",
  cancellation_pending: "Cancelling", cancelled: "Cancelled", rejected: "Rejected", expired: "Expired",
};

/** The order detail dialog body. `o` is the server's /orders/{id} answer. */
export function orderDetailHtml(o) {
  const row = (k, v) => (v === null || v === undefined || v === "" ? "" : `<div><dt>${k}</dt><dd>${v}</dd></div>`);
  const steps = (o.history ?? []).map((h) => {
    const extra = h.fill_price ? ` at ${esc(h.fill_price)}` : h.trigger_price ? ` at ${esc(h.trigger_price)}` : h.reason ? `: ${esc(String(h.reason).replaceAll("_", " "))}` : "";
    return `<li><span class="t">${esc(fmtSimTime(h.sim_t))}</span> ${esc(STATE_NAMES[h.to] ?? h.to)}${extra}</li>`;
  }).join("");
  const fills = (o.fills ?? []).map((f) =>
    `<tr><td>${esc(fmtSimTime(f.sim_t))}</td><td>${esc(f.quantity)}</td><td>${esc(f.price)}</td><td>${esc(fmtMoney(f.commission))}</td><td>${dash(f.slippage_ticks)}</td></tr>`).join("");
  return `<h3>${esc(describeOrder(o))}</h3>
    <dl class="detail">
      ${row("Order", esc(o.id))}
      ${row("Status", esc(STATE_NAMES[o.status] ?? o.status))}
      ${row("Role", esc(o.role))}
      ${row("Quantity", `${esc(o.quantity)}${o.filled_quantity && o.filled_quantity !== "0" ? ` (filled ${esc(o.filled_quantity)})` : ""}`)}
      ${row("Trigger", o.stop_price ? esc(o.stop_price) : "")}
      ${row("Limit", o.limit_price ? esc(o.limit_price) : "")}
      ${row("Average fill", o.avg_fill_price ? esc(o.avg_fill_price) : "")}
      ${row("Stop loss", o.stop_loss ? esc(o.stop_loss) : "")}
      ${row("Take profit", o.take_profit ? esc(o.take_profit) : "")}
      ${row("Time in force", o.tif ? esc(String(o.tif).toUpperCase()) : "")}
      ${row("Why it ended", o.reject_message ? esc(o.reject_message) : o.cancel_reason ? esc(String(o.cancel_reason).replaceAll("_", " ")) : "")}
    </dl>
    <h4>What happened</h4>
    <ol class="steps">${steps || "<li>No history recorded.</li>"}</ol>
    ${fills ? `<h4>Fills</h4><table><thead><tr><th scope="col">Time</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col">Commission</th><th scope="col">Slippage (ticks)</th></tr></thead><tbody>${fills}</tbody></table>` : ""}
    <p class="note">Times are simulated market time.</p>`;
}
