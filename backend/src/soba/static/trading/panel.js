// The trading panel under the chart: account summary, positions, working orders and history.
//
// Orders, fills, positions and closed trades are different things and get different tabs:
//   Positions     what you hold now (one net position per instrument)
//   Orders        instructions still waiting (pending, triggered)
//   Trades        closed slices of positions, with the result
//   Performance   statistics of the period's closed trades (history.js)
//   Order history every order and how it ended (filled, rejected, cancelled, expired)
//   Fills         each execution: price, quantity, commission, slippage
//   Ledger        every change of virtual cash
// The panel can be resized (drag its top edge), collapsed, sorted (click a column) and searched.
// History tabs can show an earlier account period (each reset starts a new one): pick it in the
// period box. Click an order number to see everything that happened to that order.

import { fmtMoney, fmtSigned, pnlTone, fmtSimTime, fmtDuration, sortRows, filterRows, periodLabel } from "./model.js";
import { esc } from "./ticket.js";
import { performanceHtml } from "./history.js";
import { riskRulesSummary } from "./coach.js";

const TABS = [
  ["account", "Account"], ["positions", "Positions"], ["orders", "Orders"], ["trades", "Trades"],
  ["performance", "Performance"], ["history", "Order history"], ["fills", "Fills"], ["ledger", "Ledger"],
];

const money = (v) => fmtMoney(v);
const signed = (v) => `<span class="pnl ${pnlTone(v)}">${esc(fmtSigned(v))}</span>`;
const orderLink = (v) => (v ? `<button type="button" class="link" data-detail="${esc(v)}" title="Show what happened to this order">${esc(v)}</button>` : "");
const dir = (d) => `<span class="dir ${d}">${d === "long" || d === "buy" ? "▲" : "▼"} ${esc(d)}</span>`;

// column: [key, label, render?]
const COLS = {
  positions: [["symbol", "Instrument"], ["direction", "Side", dir], ["quantity", "Qty"], ["avg_entry_price", "Entry"], ["mark_price", "Price"], ["stop_loss", "Stop loss"], ["take_profit", "Take profit"], ["unrealized_pnl", "Unrealized P&L", signed], ["margin", "Margin", money], ["opened_sim", "Opened", fmtSimTime]],
  orders: [["id", "Order", orderLink], ["symbol", "Instrument"], ["type", "Type"], ["side", "Side", dir], ["role", "Role"], ["quantity", "Qty"], ["filled_quantity", "Filled"], ["remaining_quantity", "Left"], ["stop_price", "Trigger"], ["limit_price", "Limit"], ["stop_loss", "SL"], ["take_profit", "TP"], ["status", "Status"], ["expire_at", "Expires", (v) => (v ? fmtSimTime(v) : "GTC")]],
  trades: [["symbol", "Instrument"], ["direction", "Side", dir], ["quantity", "Qty"], ["entry_price", "Entry"], ["exit_price", "Exit"], ["gross_pnl", "Gross", signed], ["commission", "Costs", money], ["net_pnl", "Net", signed], ["r_multiple", "R"], ["holding_ms", "Held", fmtDuration], ["exit_reason", "Exit reason"], ["closed_sim", "Closed", fmtSimTime]],
  history: [["id", "Order", orderLink], ["symbol", "Instrument"], ["side", "Side", dir], ["type", "Type"], ["role", "Role"], ["quantity", "Qty"], ["avg_fill_price", "Avg fill"], ["status", "Status"], ["reject_message", "Reason", (v, r) => esc(v ?? r.cancel_reason ?? "")], ["created_sim", "Created", fmtSimTime]],
  fills: [["order_id", "Order", orderLink], ["symbol", "Instrument"], ["side", "Side", dir], ["quantity", "Qty"], ["price", "Price"], ["commission", "Commission", money], ["realized_pnl", "Realized", signed], ["slippage_ticks", "Slippage (ticks)"], ["reason", "Reason"], ["sim_t", "Time", fmtSimTime]],
  ledger: [["seq", "#"], ["type", "Type"], ["amount", "Amount", signed], ["balance_after", "Balance", money], ["order_id", "Order", orderLink], ["sim_t", "Time", fmtSimTime]],
};
const REMOTE = { trades: "trades", performance: "stats", history: "orders", fills: "executions", ledger: "ledger" };
const ROWS_KEY = { trades: "trades", orders: "orders", executions: "executions", ledger: "entries" };   // stats is one object

export function createPanel(host, ctx) {
  const el = document.createElement("section");
  el.className = "trd-panel";
  el.setAttribute("aria-label", "Trading panel (simulated account)");
  el.innerHTML = `
    <div class="grip" role="separator" aria-orientation="horizontal" aria-label="Resize trading panel (arrow keys)" tabindex="0" aria-valuemin="120" aria-valuemax="${Math.round(window.innerHeight * 0.7)}" aria-valuenow="240"></div>
    <div class="bar">
      <div class="tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}">${l}<span class="n"></span></button>`).join("")}</div>
      <div class="acct" aria-live="polite"></div>
      <select class="period" aria-label="Account period to show" hidden></select>
      <input type="search" class="q" placeholder="Search" aria-label="Search this tab">
      <button type="button" class="tool csv" hidden>Export CSV</button>
      <button type="button" class="tool closeall" hidden>Close all…</button>
      <button type="button" class="tool" data-settings="accounts">Accounts</button>
      <button type="button" class="tool collapse" aria-expanded="true" aria-label="Collapse trading panel">▾</button>
    </div>
    <div class="body" role="tabpanel"></div>`;
  host.appendChild(el);
  const $ = (s) => el.querySelector(s);
  const prefs = ctx.client.prefs;
  let tab = prefs.panelTab ?? "positions", sort = {}, query = "", remote = {}, loading = 0;
  let period = null;        // null = the account's current period
  let periods = [];         // [{id, number, end_reason, ...}] from the server
  let periodsFor = null;    // account id the list belongs to
  const periodId = () => period ?? ctx.state().account?.period_id ?? "";

  function setHeight(h) {
    const px = Math.max(120, Math.min(window.innerHeight * 0.7, h));
    el.style.setProperty("--h", `${px}px`);
    const grip = el.querySelector(".grip");
    grip.setAttribute("aria-valuenow", String(Math.round(px)));
    grip.setAttribute("aria-valuemax", String(Math.round(window.innerHeight * 0.7)));
    return px;
  }
  setHeight(prefs.panelHeight ?? 240);
  el.classList.toggle("collapsed", !!prefs.panelCollapsed);

  // resize by dragging the top edge (or arrow keys on the grip)
  $(".grip").addEventListener("pointerdown", (e) => {
    const startY = e.clientY, startH = el.getBoundingClientRect().height;
    const move = (ev) => setHeight(startH + (startY - ev.clientY));
    const up = (ev) => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); ctx.client.setPrefs({ panelHeight: setHeight(startH + (startY - ev.clientY)) }); ctx.onResize?.(); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  });
  $(".grip").addEventListener("keydown", (e) => {
    const cur = el.getBoundingClientRect().height;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); ctx.client.setPrefs({ panelHeight: setHeight(cur + (e.key === "ArrowUp" ? 24 : -24)) }); ctx.onResize?.(); }
  });
  $(".collapse").onclick = () => {
    const c = !el.classList.contains("collapsed");
    el.classList.toggle("collapsed", c);
    $(".collapse").setAttribute("aria-expanded", String(!c));
    $(".collapse").textContent = c ? "▴" : "▾";
    ctx.client.setPrefs({ panelCollapsed: c });
    ctx.onResize?.();
  };
  for (const b of el.querySelectorAll("[data-tab]")) b.onclick = () => select(b.dataset.tab);
  $(".q").addEventListener("input", (e) => { query = e.target.value; draw(); });
  $(".csv").onclick = () => ctx.downloadCsv(periodId());
  $(".period").addEventListener("change", (e) => {
    period = e.target.value === ctx.state().account?.period_id ? null : e.target.value;
    remote = {};
    if (REMOTE[tab]) load(tab);
    draw();
  });
  $(".closeall").onclick = () => ctx.confirm("Close all open positions with market orders? Each one fills at the next available price.", "Close all", () => ctx.closeAll());

  function select(k) {
    tab = k; ctx.client.setPrefs({ panelTab: k });
    if (el.classList.contains("collapsed")) $(".collapse").click();
    draw();
    if (REMOTE[k]) load(k);
  }

  async function load(k) {
    const aid = ctx.accountId();
    if (!aid) return;
    const what = REMOTE[k];
    const my = ++loading;
    if (periodsFor !== aid) loadPeriods(aid);
    try {
      const q = what === "stats" ? `?period=${encodeURIComponent(periodId())}` : `?limit=500&period=${encodeURIComponent(periodId())}`;
      const data = await ctx.client.list(aid, what, q);
      if (my !== loading && tab !== k) return;
      remote[k] = what === "stats" ? data : data[ROWS_KEY[what]] ?? [];
      if (tab === k) draw();
    } catch (e) {
      if (tab === k) $(".body").innerHTML = `<p class="empty">${esc(e.message)}</p>`;
    }
  }

  async function loadPeriods(aid) {
    periodsFor = aid;
    try { periods = (await ctx.client.list(aid, "periods")).periods ?? []; } catch { periods = []; }
    drawPeriods();
  }
  function drawPeriods() {
    const sel = $(".period");
    const cur = ctx.state().account?.period_id;
    const list = periods.length ? periods : cur ? [{ id: cur, number: ctx.state().account?.period_number ?? 1 }] : [];
    sel.innerHTML = list.slice().reverse().map((p) => `<option value="${esc(p.id)}">${esc(periodLabel(p, cur))}</option>`).join("");
    sel.value = periodId();
  }

  function header() {
    const st = ctx.state();
    const a = st.account;
    $(".acct").innerHTML = a
      ? `<b>${esc(a.name)}</b> <span class="tag">${a.type === "challenge" ? "challenge" : a.type === "competitive" ? "competition" : "practice"} · virtual money</span> Balance <b>${money(a.balance)}</b> Equity <b>${money(a.equity)}</b> P&amp;L ${signed(a.unrealized_pnl)}${a.status !== "active" ? ` <span class="tag warn">${esc(a.status.replace("_", " "))}</span>` : ""}`
      : "Connecting your account…";
    const counts = { positions: st.positions.length, orders: st.orders.length };
    for (const b of el.querySelectorAll("[data-tab]")) {
      b.setAttribute("aria-selected", String(b.dataset.tab === tab));
      b.querySelector(".n").textContent = counts[b.dataset.tab] ? ` ${counts[b.dataset.tab]}` : "";
    }
    $(".csv").hidden = tab !== "trades";
    $(".period").hidden = !REMOTE[tab] || periods.length < 2;
    $(".closeall").hidden = !(tab === "positions" && st.positions.length);
  }

  function table(kind, rows, actions) {
    const cols = COLS[kind];
    const s = sort[kind];
    let list = filterRows(rows, query, cols.map((c) => c[0]).concat(["symbol", "id"]));
    if (s) list = sortRows(list, s.key, s.dir);
    if (!list.length) return `<p class="empty">${rows.length ? "Nothing matches your search." : EMPTY[kind]}</p>`;
    const th = cols.map(([k, l]) => `<th scope="col" aria-sort="${s?.key === k ? (s.dir === "asc" ? "ascending" : "descending") : "none"}"><button type="button" data-sort="${k}">${l}</button></th>`).join("");
    const body = list.slice(0, 500).map((r) => `<tr>${cols.map(([k, , fn]) => `<td>${fn ? fn(r[k], r) : esc(r[k] ?? "")}</td>`).join("")}${actions ? `<td class="act">${actions(r)}</td>` : ""}</tr>`).join("");
    return `<table><thead><tr>${th}${actions ? "<th><span class='sr'>Actions</span></th>" : ""}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function draw() {
    header();
    const st = ctx.state();
    const body = $(".body");
    if (tab === "account") { body.innerHTML = accountView(st.account); bindAccount(body); return; }
    if (tab === "positions") {
      body.innerHTML = table("positions", st.positions, (p) =>
        `<button data-act="close" data-id="${p.id}">Close</button><button data-act="half" data-id="${p.id}">Close half</button><button data-act="protect" data-id="${p.id}">Protect…</button><button data-act="be" data-id="${p.id}">Stop to entry</button>`);
    } else if (tab === "orders") {
      body.innerHTML = table("orders", st.orders, (o) => `${o.role === "entry" ? `<button data-act="modify" data-id="${o.id}">Modify…</button>` : ""}<button data-act="cancel" data-id="${o.id}">Cancel</button>`);
    } else if (tab === "trades" && remote.trades) {
      const j = ctx.journal();
      body.innerHTML = table("trades", remote.trades, (t) => `<button data-review="${esc(t.id)}">${j[t.id] || j[t.position_id] ? "Review ✓" : "Review"}</button>`);
    } else if (tab === "performance") {
      body.innerHTML = performanceHtml(remote.performance);
    } else {
      body.innerHTML = remote[tab] ? table(tab, remote[tab]) : `<p class="empty">Loading…</p>`;
    }
    if (period && REMOTE[tab]) body.insertAdjacentHTML("afterbegin", `<p class="archived">Showing an earlier period (archived, read only). <button type="button" class="link" data-current>Back to the current period</button></p>`);
    body.querySelector("[data-current]")?.addEventListener("click", () => { period = null; drawPeriods(); remote = {}; if (REMOTE[tab]) load(tab); draw(); });
    for (const b of body.querySelectorAll("[data-detail]")) b.onclick = () => ctx.orderDetail(b.dataset.detail);
    for (const b of body.querySelectorAll("[data-review]")) b.onclick = () => ctx.reviewTrade(remote.trades.find((t) => t.id === b.dataset.review), () => draw());
    for (const b of body.querySelectorAll("[data-sort]")) b.onclick = () => {
      const cur = sort[tab];
      sort[tab] = { key: b.dataset.sort, dir: cur?.key === b.dataset.sort && cur.dir === "asc" ? "desc" : "asc" };
      draw();
    };
    for (const b of body.querySelectorAll("[data-act]")) b.onclick = () => ctx.action(b.dataset.act, b.dataset.id);
  }

  function accountView(a) {
    if (!a) return `<p class="empty">Connecting…</p>`;
    const r = (k, v, note = "") => `<div><dt>${k}</dt><dd>${v}${note ? ` <small>${note}</small>` : ""}</dd></div>`;
    return `<dl class="summary">
      ${r("Balance", money(a.balance), "cash after closed trades and costs")}
      ${r("Equity", money(a.equity), "balance + open P&L")}
      ${r("Open P&L", signed(a.unrealized_pnl))}
      ${r("Realized P&L", signed(a.realized_pnl))}
      ${r("Used margin", money(a.used_margin))}
      ${r("Reserved margin", money(a.reserved_margin), "for pending orders")}
      ${r("Free margin", money(a.free_margin))}
      ${r("Margin level", a.margin_level ? `${a.margin_level}%` : "–", a.margin_level ? "below 100%: margin call; below 50%: positions closed" : "no margin in use")}
      ${r("Buying power", money(a.buying_power), `at 1:${a.leverage}`)}
      ${r("Commissions", money(a.total_commissions))}
      ${r("Return", `${a.return_pct}%`, `from ${money(a.initial_balance)}`)}
      ${r("Account", `${esc(a.id)} · period ${a.period_number}`, esc(a.market))}
    </dl>
    ${a.type === "challenge" || a.type === "competitive" ? `<p class="note">Virtual money on simulated prices. This account belongs to a ${a.type === "challenge" ? "challenge" : "competition"}: its rules, balance and leverage are fixed, and it can't be reset.</p>` : `<p class="note">Practice rules: ${esc(riskRulesSummary(a.risk_settings ?? {}))}. <button type="button" data-rules>Practice rules…</button></p>
    <p class="note">Virtual money on simulated prices. <button type="button" data-reset>Reset account…</button></p>`}`;
  }
  function bindAccount(body) {
    body.querySelector("[data-reset]")?.addEventListener("click", () =>
      ctx.resetDialog());
    body.querySelector("[data-rules]")?.addEventListener("click", () => ctx.riskDialog());
  }

  return {
    el,
    render: draw, setHeight,
    /** Show a tab ("positions", "orders", ...) and expand the panel if it was collapsed. */
    showTab: select,
    reloadHistory() { remote = {}; if (REMOTE[tab]) load(tab); },
    historyChanged() { for (const k of Object.keys(remote)) delete remote[k]; if (REMOTE[tab]) load(tab); },
    /** After a reset: a new period exists, so show it and refresh the period list. */
    periodsChanged() { period = null; periodsFor = null; remote = {}; const aid = ctx.accountId(); if (aid) loadPeriods(aid); if (REMOTE[tab]) load(tab); },
  };
}

const EMPTY = {
  positions: "No open positions. Use Buy or Sell on the chart, or open the order ticket (Shift+B / Shift+S).",
  orders: "No working orders.",
  trades: "No closed trades in this account period yet.",
  history: "No orders yet.",
  fills: "No fills yet.",
  ledger: "No ledger entries.",
};
