// Drill-down: "which trades make up this number?" A drawer on the right lists the exact completed
// trades behind a bar, a bucket, a tag, a day or a point on a chart (from /v1/analytics/trades,
// with the same filters as the view), with their own statistics so you can check the number.
// A row opens that trade in the journal (broker record, plan, review, chart).

import { esc, fmtDuration, fmtR, fmtPct, signedHtml, fmtTime } from "./model.js";
import { injectAnalyticsCss } from "./styles.js";

const SORTS = [["closed", "Closed"], ["net", "Net P&L"], ["r", "R"], ["symbol", "Instrument"], ["risk", "Planned risk"]];
const CELL = { disciplined_profit: "Disciplined, profit", disciplined_loss: "Disciplined, loss", violation_profit: "Rule broken, profit", violation_loss: "Rule broken, loss", insufficient: "Not enough info" };

export function createDrill(ctx) {
  injectAnalyticsCss();
  let el = null, params = null, title = "", sort = "closed", dir = "desc", offset = 0, before = null;

  function close() {
    el?.remove(); el = null;
    before?.focus?.();
  }

  async function load() {
    const body = el.querySelector(".body");
    body.innerHTML = '<div class="jr-empty">Loading…</div>';
    let r;
    try { r = await ctx.api.trades({ ...ctx.query(), ...params, sort, dir, offset, limit: 50 }); }
    catch (e) { body.innerHTML = `<div class="jr-warn">${esc(e.message)}</div>`; return; }
    const s = r.stats, basis = r.meta.basis;
    body.innerHTML = `
      <div class="an-meta">${esc(r.label)} · ${esc(r.meta.scope)} · ${esc(r.meta.period.label)}</div>
      <div class="jr-stats">
        <div class="jr-stat"><b>${r.total}</b><span>trades</span></div>
        <div class="jr-stat"><b>${signedHtml(s.net)}</b><span>combined net P&amp;L</span></div>
        <div class="jr-stat"><b>${fmtPct(s.win_rate)}</b><span>win rate</span></div>
        <div class="jr-stat"><b>${s.avg_r == null ? "—" : esc(fmtR(s.avg_r))}</b><span>average R (${s.r_trades})</span></div>
      </div>
      <div class="an-row"><label class="jr-small jr-muted">Sort <select class="srt" style="width:auto">${SORTS.map(([k, l]) => `<option value="${k}"${k === sort ? " selected" : ""}>${l}</option>`).join("")}</select></label>
        <button type="button" class="jr-ibtn dir" aria-label="Sort direction">${dir === "desc" ? "▼ Descending" : "▲ Ascending"}</button><span class="grow"></span>
        <span class="jr-small jr-muted">${r.total ? `${offset + 1}–${Math.min(offset + r.limit, r.total)} of ${r.total}` : ""}</span></div>
      ${r.trades.length ? `<div class="an-table-wrap" style="max-height:none"><table class="jr-table"><caption class="sr">Trades behind this number</caption><thead><tr>
        <th scope="col">Closed</th><th scope="col">Trade</th><th scope="col" class="num">Net</th><th scope="col" class="num">R</th><th scope="col">Process</th></tr></thead><tbody>
        ${r.trades.map((t) => `<tr data-id="${esc(t.entry_id)}" tabindex="0" aria-label="Open ${esc(t.symbol)} trade in the journal">
          <td class="jr-small">${esc(fmtTime(basis === "sim" ? t.closed_sim : t.closed_at, basis))}</td>
          <td><b>${esc(t.symbol)}</b> <span class="jr-small jr-muted">${t.direction === "long" ? "Long" : "Short"} · ${esc(fmtDuration(t.holding_ms))}${t.setup ? ` · ${esc(t.setup)}` : ""}</span></td>
          <td class="num">${signedHtml(t.net)}</td><td class="num">${t.r == null ? "—" : esc(fmtR(t.r))}</td>
          <td class="jr-small">${esc(CELL[t.cell] ?? t.cell)}<br><span class="jr-muted">${t.status === "reviewed" ? "✓ reviewed" : "not reviewed"}</span></td></tr>`).join("")}
        </tbody></table></div>` : '<div class="jr-empty">No trades match.</div>'}
      <div class="an-row">${offset > 0 ? '<button type="button" class="jr-ibtn prev">Previous</button>' : ""}${offset + r.limit < r.total ? '<button type="button" class="jr-ibtn next">Next</button>' : ""}</div>
      <p class="jr-small jr-muted">Opening a trade shows its journal entry. Nothing here can change a trade or its numbers.</p>`;
    body.querySelector(".srt").onchange = (e) => { sort = e.target.value; offset = 0; load(); };
    body.querySelector(".dir").onclick = () => { dir = dir === "desc" ? "asc" : "desc"; offset = 0; load(); };
    body.querySelector(".prev")?.addEventListener("click", () => { offset = Math.max(0, offset - 50); load(); });
    body.querySelector(".next")?.addEventListener("click", () => { offset += 50; load(); });
    body.querySelectorAll("tr[data-id]").forEach((tr) => {
      const go = () => ctx.openTrade(tr.dataset.id);
      tr.onclick = go;
      tr.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
    });
  }

  /** Show the trades for params (e.g. { r_bucket: 2 } or { group: "symbol:SBX" }). */
  function open(p, t) {
    params = p; title = t; offset = 0;
    if (!el) {
      before = document.activeElement;
      el = document.createElement("aside");
      el.className = "an-drawer";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "false");
      el.innerHTML = '<header><h2></h2><button type="button" class="jr-ibtn x">Close</button></header><div class="body"></div>';
      document.body.appendChild(el);
      el.querySelector(".x").onclick = close;
      el.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !document.querySelector(".jr-dlg-back") && !document.querySelector(".jr-ws:not([hidden])")) { e.preventDefault(); e.stopPropagation(); close(); }
      });
    }
    el.setAttribute("aria-label", `Trades: ${title}`);
    el.querySelector("h2").textContent = title;
    el.querySelector(".x").focus();
    return load();
  }

  return { open, close, get isOpen() { return !!el; } };
}
