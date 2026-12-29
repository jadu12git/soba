// The compact Performance panel in the right sidebar (under Market Watch and the Journal).
// It shows the essentials only: account numbers (live from the trading connection), this
// period's trade statistics, a small equity curve, a risk summary, up to two observations and
// your objective. Everything else lives in the full workspace ("Open full analytics").

import { esc, fmtMoney, fmtR, fmtPct, signedHtml, sampleBadge, fmtPractice, timeTick } from "./model.js";
import { lineChart } from "./charts.js";
import { qBtn, wireExplain } from "./explain.js";

const PANEL_PRESETS = [["today", "Today"], ["7d", "7 days"], ["30d", "30 days"], ["all", "All"]];
const KEY = "soba.analyticsPanel.v1";

const stat = (value, label, def, sub = "") =>
  `<div class="jr-stat an-stat"><b>${value}</b><span>${esc(label)}</span>${sub ? `<small>${sub}</small>` : ""}${def ? qBtn(def, label) : ""}</div>`;

export function createAnalyticsPanel(el, ctx) {
  const { api } = ctx;
  let preset = "all", data = null, error = null, loading = null, chart = null, retry = 0, liveTimer = 0;
  try { preset = JSON.parse(localStorage.getItem(KEY) ?? "{}").preset ?? "all"; } catch { /* default */ }

  el.innerHTML = `<div class="an jr">
    <div class="jr-head"><h2>Performance</h2><span class="jr-pill sim" title="Everything here is about simulated practice trading">Simulated</span>
      <button type="button" class="jr-ibtn full">Open full analytics</button></div>
    <div class="an-period" role="group" aria-label="Period" style="padding:0 10px 6px">${PANEL_PRESETS.map(([id, l]) => `<button type="button" data-p="${id}" aria-pressed="${id === preset}">${l}</button>`).join("")}</div>
    <div class="jr-body" aria-live="polite" aria-busy="false"></div></div>`;
  const body = el.querySelector(".jr-body");
  wireExplain(el, api);
  el.querySelector(".full").onclick = () => ctx.openWorkspace("overview", { preset });
  el.querySelectorAll("[data-p]").forEach((b) => {
    b.onclick = () => {
      preset = b.dataset.p;
      try { localStorage.setItem(KEY, JSON.stringify({ preset })); } catch { /* private mode */ }
      el.querySelectorAll("[data-p]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.p === preset)));
      refresh();
    };
  });

  function refresh() {
    const aid = ctx.accountId();
    if (!aid) {   // the practice account is still connecting
      body.innerHTML = '<div class="jr-empty">Connecting to your practice account…</div>';
      clearTimeout(retry); retry = setTimeout(refresh, 1500);
      return Promise.resolve();
    }
    loading ??= (async () => {
      body.setAttribute("aria-busy", "true");
      try { data = await api.view("summary", { account_id: aid, period: "current", preset }); error = null; }
      catch (e) { error = e.message; }
      finally { loading = null; body.setAttribute("aria-busy", "false"); }
      render();
    })();
    return loading;
  }

  /** Live numbers straight from the trading connection (the broker's own account summary). */
  function live() {
    const a = ctx.tradingState()?.account;
    const l = data?.live;
    if (!l) return null;
    if (!a) return l;
    return { ...l, balance: a.balance ?? l.balance, equity: a.equity ?? l.equity, unrealized: a.unrealized_pnl ?? l.unrealized, return_pct: a.return_pct ?? l.return_pct };
  }
  function renderLive() {
    const box = body.querySelector(".an-live");
    const l = live();
    if (!box || !l) return;
    box.innerHTML = `<dl class="jr-kv">
      <dt>Balance ${qBtn("balance", "balance")}</dt><dd>${esc(fmtMoney(l.balance))}</dd>
      <dt>Equity ${qBtn("equity", "equity")}</dt><dd>${esc(fmtMoney(l.equity))}</dd>
      <dt>Unrealized P&amp;L</dt><dd>${signedHtml(l.unrealized)}</dd>
      <dt>Return this period ${qBtn("account_return", "account return")}</dt><dd>${l.return_pct == null ? "—" : `${+l.return_pct > 0 ? "+" : ""}${esc(l.return_pct)}%`}</dd></dl>`;
  }

  function render() {
    chart?.destroy(); chart = null;
    if (error && !data) { body.innerHTML = `<div class="jr-warn">Analytics unavailable: ${esc(error)} <button type="button" class="jr-ibtn again">Try again</button></div>`; body.querySelector(".again").onclick = refresh; return; }
    if (!data) { body.innerHTML = '<div class="jr-empty">Loading…</div>'; return; }
    const s = data.stats, l = data.live, dd = data.drawdown, learn = ctx.learning();
    const noTrades = !s.trades;
    body.innerHTML = `
      <div class="an-meta">${esc(data.meta.period.label)} · ${esc(data.meta.basis === "sim" ? "simulated time" : "practice dates")}${error ? ` <span class="subset">Couldn't refresh: ${esc(error)}</span>` : ""}</div>
      <div class="jr-card"><h3>Account <span class="grow"></span><span class="jr-small jr-muted" style="text-transform:none">live</span></h3><div class="an-live"></div></div>
      ${noTrades ? `<div class="jr-card"><h3>No completed trades ${data.meta.period.label === "All time" ? "yet" : "in this period"}</h3>
        <p class="jr-small" style="line-height:1.5">Statistics appear once you close trades. One completed trade = one closed position, the same trades your journal shows.</p>
        ${learn ? '<p class="jr-learn">Tip: the numbers become meaningful slowly. With fewer than about 20 trades, treat every statistic here as a rough first look, not a verdict.</p>' : ""}</div>` : `
      <div class="jr-card"><h3>Trades ${sampleBadge(s.sample)}</h3><div class="jr-stats">
        ${stat(signedHtml(s.net), "net realized P&L", "net_pnl")}
        ${stat(String(s.trades), "completed trades", "", `${s.wins}W · ${s.losses}L · ${s.breakeven} BE`)}
        ${stat(fmtPct(s.win_rate), "win rate", "win_rate", s.win_rate_ci ? `95% range ${s.win_rate_ci.low}–${s.win_rate_ci.high}%` : "")}
        ${stat(s.profit_factor ?? "—", "profit factor", "profit_factor", s.profit_factor_note ? esc(s.profit_factor_note) : "")}
        ${stat(dd ? `${esc(dd.max_pct)}%` : "—", "max drawdown", "drawdown", dd ? `${esc(fmtMoney(dd.max))}${dd.kind === "balance" ? " · realized" : ""}` : "no history")}
        ${stat(s.avg_r == null ? "—" : esc(fmtR(s.avg_r)), "average R", "r_multiple", `${s.r_trades} of ${s.trades} with a stop`)}
        ${stat(fmtPct(s.review_rate), "reviewed", "review_rate", `${s.reviewed} of ${s.trades}`)}
      </div></div>`}
      ${data.curve ? `<div class="jr-card"><h3>${esc(data.curve.label)} ${qBtn(data.curve.kind, data.curve.label)}</h3><div class="curve"></div></div>` : ""}
      ${l ? `<div class="jr-card"><h3>Risk now</h3><dl class="jr-kv">
        <dt>Open positions</dt><dd>${l.open_positions}</dd>
        <dt>Loss if every stop fills</dt><dd>${l.at_risk_to_stops == null ? "—" : `${esc(fmtMoney(l.at_risk_to_stops))} (${esc(l.at_risk_pct)}% of equity)`}</dd>
        <dt>Positions without a stop</dt><dd>${l.unprotected_positions ? `<span class="an-v neg"><span aria-hidden="true">⚠</span> ${l.unprotected_positions}</span>` : "0"}</dd>
        <dt>Margin in use</dt><dd>${esc(l.margin_utilization ?? "—")}%</dd></dl>
        ${l.unprotected_positions ? '<p class="jr-small jr-muted">A position without a stop has no defined maximum loss.</p>' : ""}</div>` : ""}
      ${data.focus ? `<div class="an-focus"><b>Focus:</b> ${esc(data.focus.text)}</div>` : ""}
      ${data.insights.filter((x) => x.id !== data.focus?.id).length ? `<div class="jr-card"><h3>Observations</h3>${data.insights.filter((x) => x.id !== data.focus?.id).map((x) => `<p class="an-insight ${esc(x.category)}">${esc(x.text)}</p>`).join("")}</div>` : ""}
      ${data.objective ? `<div class="jr-card"><h3>Objective</h3><p style="margin:0 0 4px"><b>${esc(data.objective.description)}</b></p>
        ${data.objective.measurable ? `<p class="jr-small" style="margin:0">${esc(data.objective.text)}</p>` : `<p class="jr-small jr-muted" style="margin:0">${esc(data.objective.note)}</p>`}</div>` : ""}
      <p class="jr-small jr-muted">${esc(data.meta.simulated)} Updated ${esc(fmtPractice(data.meta.computed_at))}.</p>`;
    renderLive();
    const cv = body.querySelector(".curve");
    if (cv) {
      chart = lineChart(cv, {
        compact: true, height: 120, title: `${data.curve.label} curve`,
        series: [{ name: data.curve.label, color: "var(--accent)", points: data.curve.points }],
        yFmt: (v) => fmtMoney(v).replace(/\.\d+$/, ""), xFmt: (t) => fmtPractice(t),
        xTick: (t, w) => timeTick(t, w, data.meta.basis === "sim"),
      });
    }
  }

  return {
    refresh,
    onShow() { refresh(); clearInterval(liveTimer); liveTimer = setInterval(renderLive, 1000); },
    onHide() { clearInterval(liveTimer); },
    get data() { return data; },
  };
}
