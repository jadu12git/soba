// SOBA Labs: practice environments. Exercise labs reuse the exercise engine; broker labs trade a
// separate lab account on a private simulated market that only moves when you press Advance.
// Orders go through SOBA's real broker (fills, spread, protection, partial closes), on the lab
// account only: the personal practice account, journal and analytics never see lab trades.

import { UP, DOWN } from "../chart-types.js";
import { renderExercise, toastEvents } from "./items.js";
import { esc, md, fmtSeconds } from "./model.js";

const STEPS = [[10, "+10 s"], [60, "+1 min"], [300, "+5 min"], [900, "+15 min"]];

export function labsListHtml(labs, sessions) {
  const active = new Map((sessions ?? []).filter((s) => s.status === "active").map((s) => [s.lab_id, s]));
  const done = new Set((sessions ?? []).filter((s) => s.status === "completed").map((s) => s.lab_id));
  return `<div class="ac-grid">${labs.map((l) => {
    const planned = l.status === "planned";
    return `<button type="button" class="ac-cardbtn lab" data-lab="${esc(l.id)}"${planned ? ' aria-disabled="true"' : ""}>
      <span class="ac-row"><span class="t grow">${esc(l.title)}</span>${planned ? '<span class="ac-pill planned">Planned</span>' : done.has(l.id) ? '<span class="ac-status completed">✓ completed</span>' : active.has(l.id) ? '<span class="ac-status started">◐ in progress</span>' : ""}</span>
      <span class="d">${esc(l.summary)}</span>
      ${planned && l.blocker ? `<span class="jr-small jr-muted">Not available yet: ${esc(l.blocker)}</span>` : `<span class="jr-small jr-muted">${l.kind === "exercises" ? "Generated exercises" : "Isolated lab account · private stepped market"}</span>`}
    </button>`;
  }).join("")}</div>`;
}

/** ctx: { api, LC, back(), openGlossary } */
export async function openLab(el, labId, ctx, sessionId = null) {
  el.innerHTML = '<p class="jr-muted">Opening the lab…</p>';
  let v;
  try { v = sessionId ? await ctx.api.lab(sessionId) : await ctx.api.labStart(labId); }
  catch (e) { el.innerHTML = `<p role="alert">${esc(e.message)}</p><button type="button" class="jr-ibtn back">Back</button>`; el.querySelector(".back").onclick = ctx.back; return {}; }
  let chart = null, series = null, lines = [], tf = "1m";
  const sid = v.id;

  function head() {
    const l = v.lab;
    return `<div class="ac-lesson-top"><button type="button" class="jr-ibtn back">← Labs</button><span class="ac-pill sim">simulated</span><span class="ac-pill">${l.kind === "exercises" ? "exercise lab" : "isolated lab account"}</span><span style="flex:1"></span>
      ${v.status === "active" ? '<button type="button" class="jr-ibtn end">End session</button>' : `<span class="ac-status ${esc(v.status)}">${esc(v.status)}</span>`}</div>
      <h1 style="margin:4px 0 4px;font-size:22px">${esc(l.title)}</h1><div class="ac-block">${md(l.instructions)}</div>
      ${(l.rules ?? []).length ? `<div class="jr-card"><h3>The plan (rules)</h3><ol style="margin:0;padding-left:18px">${l.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ol></div>` : ""}`;
  }

  function tasksHtml() {
    return `<div class="jr-card"><h3>Tasks</h3>${v.tasks.map((t) => `<div class="ac-task${t.done ? " done" : ""}"><span class="ck" aria-hidden="true">${t.done ? "✓" : "○"}</span><div class="grow" style="flex:1">${esc(t.title)}<span class="sr">${t.done ? " (done)" : " (not done)"}</span>
      ${(t.criteria ?? []).length && !t.done ? `<small>${t.criteria.map((c) => `${c.met ? "✓" : "✗"} ${esc(c.label)}${c.detail ? ` (${esc(c.detail)})` : ""}`).join("<br>")}</small>` : ""}
      ${v.lab.kind === "exercises" && !t.done && v.status === "active" ? `<div class="tx" data-t="${esc(t.id)}"><button type="button" class="jr-ibtn go" data-t="${esc(t.id)}">Start task</button></div>` : ""}</div></div>`).join("")}</div>`;
  }

  function resultHtml() {
    const r = v.result;
    if (!r) return "";
    if (r.rules) {
      return `<div class="ac-result ${r.passed ? "ok" : "no"}" role="status"><b>${r.passed ? "✓ You followed the plan" : "✗ The plan was not followed"}</b>
        <p>${esc(r.message ?? "")}</p><ul class="ac-list">${r.rules.map((x) => `<li>${x.met ? "✓" : "✗"} ${esc(x.label)}${x.detail ? ` <span class="jr-muted">(${esc(x.detail)})</span>` : ""}</li>`).join("")}</ul>
        <p class="jr-small">Simulated P&amp;L: <b>${esc(r.pnl)} USD</b>. ${esc(r.pnl_note)}</p></div>`;
    }
    return `<div class="ac-result ok" role="status"><b>✓ Lab completed</b> · ${r.tasks ?? ""} tasks done.</div>`;
  }

  function brokerHtml() {
    const acc = v.account?.account, q = v.quote, pos = v.account?.positions ?? [], orders = (v.account?.orders ?? []);
    return `<div class="ac-lab"><div>
        <div class="ac-chart-tools"><span class="jr-small jr-muted">${esc(v.lab.symbol)} · lab market (simulated, private)</span><span class="grow"></span>
          ${["1m", "5m", "15m"].map((f) => `<button type="button" data-tf="${f}" aria-pressed="${f === tf}">${f}</button>`).join("")}</div>
        <div class="ac-chart tall"><div class="host" role="img" aria-label="Lab market chart"></div><span class="sim">Simulated</span></div>
        <div class="ac-actions" role="group" aria-label="Advance time">${STEPS.map(([s, l]) => `<button type="button" class="jr-ibtn step" data-s="${s}">${l}</button>`).join("")}
          <span class="jr-small jr-muted">Time moves only when you advance it.${v.remaining_s != null ? ` Session time left: ${fmtSeconds(v.remaining_s)}.` : ""}</span></div>
        ${v.level ? `<p class="jr-small">Plan level: <b>${esc(v.level)}</b> (orange line).</p>` : ""}
        ${resultHtml()}
      </div><div class="side">
        <div class="jr-card"><h3>Lab account</h3>${acc ? `<dl class="jr-kv"><dt>Balance</dt><dd>${esc(acc.balance)}</dd><dt>Equity</dt><dd>${esc(acc.equity)}</dd><dt>Open P&amp;L</dt><dd>${esc(acc.unrealized_pnl)}</dd></dl>` : ""}<p class="jr-small jr-muted">${esc(v.isolated)}</p></div>
        ${q ? `<div class="ac-quote" aria-label="Lab quote"><div class="bid">Bid<br><b>${esc(q.bid)}</b></div><div class="ask">Ask<br><b>${esc(q.ask)}</b></div></div>` : ""}
        ${v.status === "active" ? `<form class="jr-card ac-form of" aria-label="Lab order"><h3 class="wide">Order</h3>
          <label>Side<select name="side"><option value="buy">Buy</option><option value="sell">Sell</option></select></label>
          <label>Type<select name="type"><option value="market">Market</option><option value="limit">Limit</option><option value="stop">Stop</option></select></label>
          <label>Quantity<input name="quantity" value="1" inputmode="decimal"></label>
          <label>Price (limit/stop)<input name="price" inputmode="decimal"></label>
          <label>Stop loss<input name="stop_loss" inputmode="decimal"></label>
          <label>Take profit<input name="take_profit" inputmode="decimal"></label>
          <button type="submit" class="jr-btn wide">Place order (lab account)</button><span class="err jr-small wide" role="alert"></span></form>` : ""}
        <div class="jr-card"><h3>Positions</h3>${pos.length ? pos.map((p) => `<div class="ac-pos" data-p="${esc(p.id)}"><b>${esc(p.direction)} ${esc(p.quantity)} @ ${esc(p.avg_entry_price)}</b><span class="jr-small">P&amp;L ${esc(p.unrealized_pnl ?? "—")} · SL ${esc(p.stop_loss ?? "—")} · TP ${esc(p.take_profit ?? "—")}</span>
          ${v.status === "active" ? `<div class="ac-form"><label>SL<input class="sl" value="${esc(p.stop_loss ?? "")}" inputmode="decimal"></label><label>TP<input class="tp" value="${esc(p.take_profit ?? "")}" inputmode="decimal"></label>
          <button type="button" class="jr-ibtn prot">Set SL/TP</button><span></span><label>Close qty<input class="cq" value="${esc(p.quantity)}" inputmode="decimal"></label><button type="button" class="jr-ibtn cls" style="align-self:end">Close</button></div>` : ""}</div>`).join("") : '<p class="jr-small jr-muted">No open position.</p>'}</div>
        <div class="jr-card"><h3>Working orders</h3>${orders.length ? orders.map((o) => `<div class="ac-row jr-small"><span class="grow">${esc(o.side)} ${esc(o.type)} ${esc(o.quantity)} ${esc(o.limit_price ?? o.stop_price ?? "")} · ${esc(o.role)}</span>${o.role === "entry" && v.status === "active" ? `<button type="button" class="jr-ibtn cxl" data-o="${esc(o.id)}">Cancel</button>` : ""}</div>`).join("") : '<p class="jr-small jr-muted">None.</p>'}</div>
        ${v.lab.kind === "discipline" && v.status === "active" ? '<button type="button" class="jr-btn fin">Finish and get my assessment</button>' : ""}
        ${tasksHtml()}
      </div></div>`;
  }

  function draw() {
    chart?.remove(); chart = null;
    const isBroker = v.lab.kind !== "exercises";
    el.innerHTML = `<div class="ac-lesson" style="max-width:1100px">${head()}${isBroker && v.account ? brokerHtml() : `${resultHtml()}${tasksHtml()}`}</div>`;
    el.querySelector(".back").onclick = ctx.back;
    el.querySelector(".end")?.addEventListener("click", async () => { try { await ctx.api.labEnd(sid); } catch { /* ignore */ } ctx.back(); });
    if (isBroker && v.account) wireBroker();
    el.querySelectorAll(".go").forEach((b) => (b.onclick = () => {
      const box = el.querySelector(`.tx[data-t="${b.dataset.t}"]`);
      const t = v.lab.tasks.find((x) => x.id === b.dataset.t);
      const task = v.tasks.find((x) => x.id === b.dataset.t);
      renderExercise(box, { ref: task.exercise, title: t.title, prompt: "", kind: "", hint_count: 0, formal: false }, null, {
        ...ctx, toast: toastEvents, startFn: () => ctx.api.labTask(sid, t.id),
        onResult: async () => { v = await ctx.api.lab(sid); setTimeout(draw, 1600); },
      });
      box.querySelector(".start").click();
    }));
  }

  function wireBroker() {
    const host = el.querySelector(".host");
    chart = ctx.LC.createChart(host, {
      autoSize: true,
      layout: { background: { color: "#12151b" }, textColor: "#c9ced6", attributionLogo: false },
      grid: { vertLines: { color: "#1b1f27" }, horzLines: { color: "#1b1f27" } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#2a303c" },
      rightPriceScale: { borderColor: "#2a303c" },
    });
    series = chart.addSeries(ctx.LC.CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
    series.setData((v.candles ?? []).map((c) => ({ time: c.time, open: +c.open, high: +c.high, low: +c.low, close: +c.close })));
    lines = [];
    if (v.level) lines.push(series.createPriceLine({ price: +v.level, color: "#ff7a1a", lineWidth: 2, title: "plan level" }));
    for (const p of v.account.positions) {
      lines.push(series.createPriceLine({ price: +p.avg_entry_price, color: "#c9ced6", lineStyle: 2, lineWidth: 1, title: "entry" }));
      if (p.stop_loss) lines.push(series.createPriceLine({ price: +p.stop_loss, color: DOWN, lineStyle: 2, lineWidth: 1, title: "SL" }));
      if (p.take_profit) lines.push(series.createPriceLine({ price: +p.take_profit, color: UP, lineStyle: 2, lineWidth: 1, title: "TP" }));
    }
    chart.timeScale().fitContent();
    const run = async (fn) => {
      const err = el.querySelector(".of .err");
      try { const out = await fn(); v = "tasks" in out ? out : out.lab; draw(); if (v.status === "completed") toastEvents([{ type: "lab.completed", title: v.lab.title }]); }
      catch (e) { if (err) err.textContent = e.message; else alertInline(e.message); }
    };
    el.querySelectorAll("[data-tf]").forEach((b) => (b.onclick = () => { tf = b.dataset.tf; run(() => ctx.api.lab(sid, tf)); }));
    el.querySelectorAll(".step").forEach((b) => (b.onclick = () => run(() => ctx.api.labStep(sid, +b.dataset.s))));
    el.querySelector(".of")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const body = { symbol: v.lab.symbol, side: f.side, type: f.type, quantity: f.quantity, source: "ticket" };
      if (f.type === "limit") body.limit_price = f.price;
      if (f.type === "stop") body.stop_price = f.price;
      if (f.stop_loss) body.stop_loss = f.stop_loss;
      if (f.take_profit) body.take_profit = f.take_profit;
      run(() => ctx.api.labOrder(sid, body));
    });
    el.querySelectorAll(".cxl").forEach((b) => (b.onclick = () => run(() => ctx.api.labCancel(sid, b.dataset.o))));
    el.querySelectorAll(".ac-pos").forEach((box) => {
      const pid = box.dataset.p;
      box.querySelector(".prot")?.addEventListener("click", () => {
        const sl = box.querySelector(".sl").value.trim(), tp = box.querySelector(".tp").value.trim();
        run(() => ctx.api.labProtect(sid, pid, { stop_loss: sl || null, take_profit: tp || null }));
      });
      box.querySelector(".cls")?.addEventListener("click", () => run(() => ctx.api.labClose(sid, pid, box.querySelector(".cq").value.trim())));
    });
    el.querySelector(".fin")?.addEventListener("click", () => run(async () => { const r = await ctx.api.labFinish(sid); toastEvents(r.events); return r; }));
  }

  function alertInline(msg) {
    el.querySelector(".ac-lab")?.insertAdjacentHTML("afterbegin", `<p class="ac-fb no" role="alert">${esc(msg)}</p>`);
  }

  draw();
  return { destroy() { chart?.remove(); } };
}
