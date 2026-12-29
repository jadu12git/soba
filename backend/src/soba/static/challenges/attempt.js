// The page of an open attempt: what to do now, the live dashboard, controls, the steps that aren't
// trading (session reviews, calculations, the final reflection), the threshold chart, the event
// timeline and every rule. It never calculates a limit: it shows the server's numbers.

import { openDialog } from "../journal/ui.js";
import { equityChart } from "./equity-chart.js";
import { accountTitle, esc, plural, primaryAction, statusOf, usd, fmtSignedMoney } from "./model.js";
import { dashboardHtml, eventsHtml, ruleHtml, statusHtml } from "./views.js";

export const KINDS = [["", "Everything"], ["challenge", "Challenge"], ["rules", "Rules and limits"], ["orders", "Orders"], ["positions", "Positions"]];

export function createAttemptPage(ctx, view, at) {
  const { main, api, wire } = ctx;
  let v = view, chart = null, timer = 0, dead = false, kind = "", stale = 0;
  const phase = () => v.phase_list[v.phase - 1], detail = v.detail.phase_list[v.phase - 1], clock = v.detail.clock;
  const act = primaryAction(v);

  main.innerHTML = `<div class="ch-row"><h2 class="grow">${esc(accountTitle(v).replace("Challenge Account — ", ""))}</h2>${statusHtml(v.status)}</div>
    <div class="jr-card ch-btns now">
      ${act ? `<button type="button" class="jr-btn go">${esc(act.act === "open" ? "Continue Challenge" : act.label)}</button>` : ""}
      ${v.status === "active" && clock.suspend !== "never" ? '<button type="button" class="jr-ibtn pause">Pause</button>' : ""}
      ${["active", "ready", "suspended"].includes(v.status) && clock.speeds.length > 1 ? `<label class="ch-row jr-small">Speed <select class="speed" style="width:auto">${clock.speeds.map((s) => `<option value="${s}"${s === phase().speed ? " selected" : ""}>${s}x</option>`).join("")}</select></label>` : ""}
      ${v.status === "ready" ? '<button type="button" class="jr-ibtn look">Look at the chart first</button>' : ""}
      <button type="button" class="jr-ibtn jrn">Open journal</button><button type="button" class="jr-ibtn ana">Open analytics</button><span class="grow"></span><button type="button" class="jr-ibtn wd">Withdraw…</button></div>
    <p class="jr-learn next"></p>
    <div class="jr-ws-cols"><div class="dash" style="display:flex;flex-direction:column;gap:10px"></div>
      <div style="display:flex;flex-direction:column;gap:10px;min-width:0"><section class="jr-card paper" hidden></section>
        <section class="jr-card" aria-label="Equity and thresholds"><h3>Equity and breach thresholds</h3><div class="eq"><p class="jr-muted">Loading…</p></div></section>
        <section class="jr-card" aria-label="Timeline"><h3>Timeline <span class="grow"></span></h3><label class="jr-small jr-muted">Show <select class="kind" style="width:auto">${KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label><div class="ch-tl" tabindex="0" aria-label="Events, newest first" style="margin-top:8px"></div></section></div></div>
    <section class="rules" aria-label="All rules"><h3 class="sec" id="ch-rules" tabindex="-1">All rules of this phase</h3><div class="ch-rules" style="margin-top:8px">${detail.rules.map((r) => ruleHtml(r)).join("") || "<p>No restrictions.</p>"}</div></section>
    ${v.detail.plan ? `<section class="jr-card" aria-label="Trading plan"><h3>Your trading plan</h3><dl class="ch-facts"><dt>Entry</dt><dd>${esc(v.detail.plan.entry)}</dd><dt>Exit</dt><dd>${esc(v.detail.plan.exit)}</dd><dt>Wrong when</dt><dd>${esc(v.detail.plan.invalidation)}</dd><dt>Size</dt><dd>${esc(v.detail.plan.sizing)}</dd><dt>Avoid</dt><dd>${esc(v.detail.plan.avoid)}</dd>${v.detail.plan.condition_text ? `<dt>Checked by SOBA</dt><dd>${esc(v.detail.plan.condition_text)}</dd>` : ""}</dl></section>` : ""}
    ${v.phase_list.length > 1 ? `<section class="jr-card"><h3>Finished phases</h3>${v.phase_list.filter((p) => p.result).map((p) => `<p>${esc(p.name)}: ${esc(p.result.outcome)}, net ${esc(fmtSignedMoney(p.result.net))}, largest drawdown ${esc(usd(p.result.max_drawdown))}. Its account and trades are kept.</p>`).join("")}</section>` : ""}`;
  wire();
  const $ = (s) => main.querySelector(s);

  $(".next").textContent = {
    ready: "The account and market are ready, and the clock hasn't started. Read the rules below, then press Begin.",
    active: "The market is running. Trade on the chart; the dashboard also fits in the sidebar next to it.",
    suspended: "Paused. Prices, positions, orders and limits stay exactly as they are until you resume.",
    awaiting_next_phase: "This phase is done. The next one starts with a new account and a new market. Take the time you need.",
  }[v.status] ?? statusOf(v.status).label;

  const run = async (name, arg) => { const ok = await ctx.act(v, name, arg); if (ok && !dead) ctx.show("attempt", v.id); return ok; };
  $(".go")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const ok = await ctx.act(v, act.act);
    if (ok && act.act !== "next") ctx.close(); else if (ok) ctx.show("attempt", v.id); else e.target.disabled = false;
  });
  $(".pause")?.addEventListener("click", () => run("suspend"));
  $(".speed")?.addEventListener("change", (e) => run("speed", +e.target.value));
  $(".look")?.addEventListener("click", async () => { await ctx.accounts.enter(v); ctx.close(); });
  $(".jrn").onclick = () => ctx.openJournal(`attempt:${v.id}`, `${v.name}, attempt ${v.number}`);
  $(".ana").onclick = () => ctx.openAnalytics(`attempt:${v.id}`, `${v.name}, attempt ${v.number}`);
  $(".wd").onclick = () => openDialog("Withdraw from this challenge?", `<p>The attempt ends now and is recorded as <b>withdrawn</b>, not as failed or as a broken rule. It can't be continued.</p><ul><li>Working orders are cancelled.</li><li>Open positions are closed at the next available price, with normal costs.</li><li>The account, trades and report stay in your history.</li><li>You can start a new attempt whenever you like, with a new market.</li></ul>`, {
    okLabel: "Withdraw", cancelLabel: "Keep going", onOk: async () => { const x = await api.withdraw(v.id); ctx.accounts.put(x); ctx.show("attempt", v.id); },
  });

  // ---- steps that aren't trading ----------------------------------------------------------------
  let paperKey = "";
  function paper() {
    const objs = detail.objectives, live = ctx.accounts.live(v);
    const has = (t) => objs.find((o) => o.type === t);
    const p = phase(), box = $(".paper");
    const done = p.sessions.length, due = [];
    const wants = has("session_reviews") || objs.some((o) => o.config?.or_no_trade_sessions || ["review", "trade_or_review"].includes(o.config?.qualify));
    for (let i = 0; i < done + (live?.status === "review" ? 1 : 0); i++) if (!p.reviews[String(i)]) due.push(i + 1);
    const drills = has("sizing_drills"), refl = has("final_reflection");
    const key = [due.join(), Object.keys(p.reviews).length, live?.status, p.reflection.length, v.status].join("|");
    if (key === paperKey) return;
    paperKey = key;
    const parts = [];
    if (done || due.length || wants) parts.push(`<h3>Session reviews</h3><p class="jr-muted">${wants ? "They count for this challenge." : "Optional here."} A session without a trade can be a good decision: say why you waited.</p>
      ${due.length ? `<label class="ch-f" style="margin:6px 0"><span class="lab">Session <select class="sn" style="width:auto">${due.map((n) => `<option value="${n}">${n}</option>`).join("")}</select></span><textarea class="sr-text" rows="3" maxlength="2000" placeholder="What did you see, what did you do or not do, and did it follow your rules?"></textarea></label><button type="button" class="jr-btn save-sr">Save review</button>` : `<p>${wants && !done ? "The first review opens when a simulated session has ended." : "All finished sessions are reviewed."}</p>`}
      ${Object.entries(p.reviews).map(([n, r]) => `<details><summary>Session ${+n + 1}</summary><p>${esc(r.text)}</p></details>`).join("")}`);
    if (drills) parts.push('<h3 style="margin-top:10px">Position size calculations</h3><div class="drill" aria-live="polite"></div>');
    if (refl) parts.push(`<h3 style="margin-top:10px">Final reflection</h3>${live?.status === "review" ? `${refl.config.prompts.map((q, i) => `<label class="ch-f" style="margin:6px 0"><span class="lab">${esc(q)}</span><textarea class="rf" rows="2" maxlength="2000">${esc(p.reflection[i] ?? "")}</textarea></label>`).join("")}<p class="jr-small jr-muted">At least ${refl.config.min_chars} characters each. Only whether it's complete counts; the words aren't graded.</p><button type="button" class="jr-btn save-rf">Save reflection</button>` : '<p class="jr-muted">It opens when the trading objectives are met.</p>'}`);
    box.hidden = !parts.length;
    box.innerHTML = `${parts.join("")}<p class="err jr-small" role="alert" style="color:var(--bad-text)"></p>`;
    const guard = (fn) => async (e) => { e.target.disabled = true; try { ctx.accounts.put(await fn()); ctx.show("attempt", v.id); } catch (x) { box.querySelector(".err").textContent = x.message; e.target.disabled = false; } };
    box.querySelector(".save-sr")?.addEventListener("click", guard(() => api.sessionReview(v.id, +box.querySelector(".sn").value, box.querySelector(".sr-text").value)));
    box.querySelector(".save-rf")?.addEventListener("click", guard(() => api.reflection(v.id, [...box.querySelectorAll(".rf")].map((t) => t.value))));
    if (drills) drill(box.querySelector(".drill"));
  }
  async function drill(box, note = "") {
    try {
      const r = await api.drill(v.id);
      if (dead) return;
      const ok = r.answered.filter((x) => x.correct).length, t = r.task;
      const word = (x) => `${x.n}. ${x.symbol}: you answered ${x.answer}, ${x.correct ? "correct ✓" : `the server's answer is ${x.expected} ✕`} (${usd(x.budget)} risk ÷ ${usd(x.risk_per_unit)} per unit${x.no_trade ? ": smaller than the minimum, so no trade fits" : ""})`;
      box.innerHTML = `${note}<p>${ok} correct so far; ${r.min_correct} of ${r.count} are needed. ${plural(r.count - r.answered.length, "question")} left.</p>
        ${t ? `<form><p><b>${esc(t.symbol)}, ${esc(t.side)}.</b> Equity ${esc(usd(t.equity))}, risk ${esc(t.risk_pct)}%. Entry ${esc(t.entry)}, stop ${esc(t.stop)}. One tick is ${esc(t.tick_size)} and is worth ${esc(usd(t.tick_value))} per ${esc(t.quantity_unit)}. Commission ${esc(usd(t.commission_per_unit))} per ${esc(t.quantity_unit)}, each way.</p>
          <label class="ch-f"><span class="lab">Largest quantity that fits (steps of ${esc(t.quantity_step)}, smallest ${esc(t.min_quantity)}; 0 if none fits)</span><input name="q" inputmode="decimal" autocomplete="off"></label><button class="jr-btn" style="margin-top:6px">Answer</button></form>` : ""}
        ${r.answered.length ? `<details><summary>Your answers</summary><ul>${r.answered.map((x) => `<li>${esc(word(x))}</li>`).join("")}</ul></details>` : ""}`;
      box.querySelector("form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        try { const a = await api.answerDrill(v.id, r.n, e.target.q.value); v = a.attempt; ctx.accounts.put(v); if (v.status !== view.status) return ctx.show("attempt", v.id); drill(box, `<p class="${a.result.correct ? "jr-learn" : "jr-warn"}">${esc(word(a.result))}</p>`); }
        catch (x) { drill(box, `<p class="jr-warn">${esc(x.message)}</p>`); }
      });
    } catch (e) { box.innerHTML = `<p class="jr-muted">${esc(v.status === "ready" ? "The calculations open when you begin." : e.message)}</p>`; }
  }

  // ---- numbers, chart and timeline ----------------------------------------------------------------
  function live() {
    if (dead) return;
    const fresh = ctx.accounts.open.find((a) => a.id === v.id);
    if (fresh) v = fresh;
    $(".dash").innerHTML = dashboardHtml(v, ctx.accounts.live(v), ctx.accounts.account(v), { connected: ctx.connected() });
    paper();
  }
  async function history() {
    clearTimeout(timer);
    try {
      const [eq, tl] = await Promise.all([api.equity(v.id, v.phase), timeline()]);
      if (dead) return;
      if (chart) chart.update(eq); else { $(".eq").innerHTML = ""; chart = equityChart($(".eq"), eq); }
      $(".ch-tl").innerHTML = eventsHtml(tl);
    } catch (e) { if (!dead && !chart) $(".eq").innerHTML = `<p class="jr-muted">${esc(e.message)}</p>`; }
    // While the market runs, look again; the further it has got, the less often.
    if (!dead && v.status === "active") timer = setTimeout(history, Math.min(30_000, 8_000 + 2_000 * stale++));
  }
  async function timeline() {
    const all = [];
    let after = 0;
    for (let i = 0; i < 10; i++) { const r = await api.timeline(v.id, v.phase, kind, after); all.push(...r.events); if (!r.next) break; after = r.next; }
    return all.reverse();
  }
  $(".kind").onchange = async (e) => { kind = e.target.value; try { $(".ch-tl").innerHTML = eventsHtml(await timeline()); } catch (x) { ctx.say(x.message, "warn"); } };

  live(); history();
  if (at === "rules") { $("#ch-rules").scrollIntoView(); $("#ch-rules").focus({ preventScroll: true }); }
  return { id: v.id, status: v.status, live, destroy() { dead = true; clearTimeout(timer); chart?.destroy(); } };
}
