// The report of a finished attempt. Four separate things, kept apart on purpose: the outcome, the
// money, the rules and the learning assessment. The explanation of a broken rule comes from the
// audit record the server wrote at that moment; nothing is reconstructed afterwards.

import { askButton } from "../coach/ask.js";
import { shareButton } from "../community/share.js";
import { equityChart } from "./equity-chart.js";
import { createReplay } from "./replay.js";
import { KINDS } from "./attempt.js";
import { accountTitle, duration, esc, fmtMoney, fmtSignedMoney, plural, realDate, shortPrice, simDate, usd } from "./model.js";
import { eventsHtml, ruleHtml, statusHtml } from "./views.js";

const RULE_STATUS = { respected: ["✓", "good", "Respected"], breached: ["✕", "bad", "Broken"], warned: ["▲", "warn", "Warning recorded"], refused: ["▲", "warn", "Orders were refused"] };

export async function createReportPage(ctx, view, at) {
  const { main, api, wire, names } = ctx;
  const rep = await api.report(view.id);
  if (!ctx.live()) return null;
  let n = view.phase, chart = null, replay = null, dead = false;
  const o = rep.outcome, f = rep.failure, a = rep.attempt, act = rep.assessment;
  const official = view.detail.official;

  main.innerHTML = `<div class="ch-row"><h2 class="grow">${esc(accountTitle(view).replace("Challenge Account — ", ""))}</h2><span class="jr-muted">Attempt ${a.number}, version ${a.version}</span></div>
    <div class="jr-card"><div class="ch-row" style="font-size:calc(18px*var(--fs,1))">${statusHtml(o.status)}</div><p style="margin-top:6px">${esc(o.text)}</p>${o.reason && !f ? `<p>${esc(o.reason)}</p>` : ""}
      <p class="jr-muted jr-small">${plural(o.phases_completed, "phase")} of ${o.phases_total} completed. ${esc(realDate(view.started_at ?? view.created_at))}, took ${esc(duration(view.ended_at - (view.started_at ?? view.created_at)))}. ${esc(rep.integrity.note)}</p>
      <div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-detail="${esc(view.challenge_id)}">Try again with a new market</button>${askButton("challenge", view.id)}${shareButton("challenge", view.id)}<button type="button" class="jr-ibtn jrn">Trades in the journal</button><button type="button" class="jr-ibtn ana">Open analytics</button>${ctx.accounts.current()?.id === view.id ? '<button type="button" class="jr-ibtn prac">Back to the practice account</button>' : ""}</div></div>
    ${f ? failureHtml(f) : ""}
    <div class="jr-ws-cols">
      <div class="jr-card"><h3>Objectives</h3>${o.objectives_met.length || o.objectives_unmet.length ? `<ul class="ch-obj">${o.objectives_met.map((x) => objLine(x, true)).join("")}${o.objectives_unmet.map((x) => objLine(x, false)).join("")}</ul>` : "<p>None recorded.</p>"}</div>
      <div class="jr-card"><h3>Learning assessment</h3>${act.score === null ? "<p><b>Not enough evidence for a score.</b></p>" : `<p class="ch-score">${act.score}<span class="jr-muted" style="font-size:calc(14px*var(--fs,1));font-weight:400"> of 100</span></p>`}<p class="jr-small jr-muted">${esc(act.note)}</p>
        <div class="ch-scroll"><table class="jr-table" style="margin-top:6px"><thead><tr><th scope="col">What was assessed</th><th scope="col">Weight</th><th scope="col">Points</th></tr></thead><tbody>${act.criteria.map((c) => `<tr><td>${esc(c.title)}<br><span class="jr-small jr-muted">${esc(c.text)}</span></td><td>${c.weight}%</td><td>${c.score === null ? "No evidence" : c.score}</td></tr>`).join("")}</tbody></table></div></div>
      <div class="jr-card"><h3>What you showed</h3>${rep.demonstrated.length ? `<ul>${rep.demonstrated.map((x) => `<li>${esc(x.title)}<br><span class="jr-small jr-muted">${esc(x.text ?? "")}</span></li>`).join("")}</ul>` : '<p class="jr-muted">Not enough evidence to say.</p>'}<h3 style="margin-top:10px">To work on</h3>${rep.improve.length ? `<ul>${rep.improve.map((x) => `<li>${esc(x.title)}<br><span class="jr-small jr-muted">${esc(x.text ?? "")}</span></li>`).join("")}</ul>` : '<p class="jr-muted">Nothing specific was recorded.</p>'}</div>
      <div class="jr-card"><h3>Next steps</h3>${recsHtml(rep.recommendations)}<p class="jr-small jr-muted" style="margin-top:6px">${esc(rep.sample_note)}</p></div></div>
    ${rep.phases.length > 1 ? `<div class="ch-row" role="group" aria-label="Phase">${rep.phases.map((p) => `<button type="button" class="jr-chip" data-phase="${p.n}">Phase ${p.n}: ${esc(p.name)}</button>`).join("")}</div>` : ""}
    <div class="phase" style="display:flex;flex-direction:column;gap:12px"></div>
    <section class="jr-card" aria-label="Your review"><h3>Your review</h3><p class="jr-muted">In your own words. It never changes the result.</p><div class="ch-form" style="margin-top:6px">${[["worked", "What worked?"], ["change", "What would you change?"], ["lessons", "What did you learn?"]].map(([k, l]) => `<label class="ch-f"><span class="lab">${l}</span><textarea name="${k}" rows="3" maxlength="2000">${esc(rep.review.review[k] ?? "")}</textarea></label>`).join("")}</div><div class="ch-row" style="margin-top:8px"><button type="button" class="jr-btn save">Save review</button><span class="saved jr-muted" role="status">${rep.review.saved ? "Saved" : ""}</span></div></section>`;
  wire();
  const $ = (s) => main.querySelector(s);
  $(".jrn").onclick = () => ctx.openJournal(`attempt:${view.id}`, `${view.name}, attempt ${view.number}`);
  $(".ana").onclick = () => ctx.openAnalytics(`attempt:${view.id}`, `${view.name}, attempt ${view.number}`);
  $(".prac")?.addEventListener("click", async () => { await ctx.accounts.leave(); ctx.close(); });
  $(".save").onclick = async () => {
    const data = Object.fromEntries([...main.querySelectorAll("textarea[name]")].map((t) => [t.name, t.value]));
    try { await api.saveReview(view.id, data); $(".saved").textContent = "Saved"; } catch (e) { $(".saved").textContent = e.message; }
  };
  main.querySelectorAll("[data-phase]").forEach((b) => (b.onclick = () => { n = +b.dataset.phase; phasePart(); }));

  function objLine(x, met) { return `<li class="${met ? "met" : ""}"><span class="m" aria-hidden="true">${met ? "✓" : "○"}</span><span class="b"><b>${esc(x.title)}</b>${rep.phases.length > 1 ? ` <span class="jr-muted">(phase ${x.phase})</span>` : ""}: ${met ? "reached" : "not reached"}, ${esc(x.value)} of ${esc(x.target)}${x.required ? "" : " (optional)"}</span></li>`; }
  function recsHtml(list) {
    if (!list.length) return '<p class="jr-muted">No lesson is suggested: no rule or objective pointed to one.</p>';
    return `<ul>${list.map((r) => `<li><button type="button" class="ch-link" ${r.kind === "lab" ? `data-lab="${esc(r.target)}"` : `data-lesson="${esc(r.target)}"`}>${esc(names[r.target] ?? r.target.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase()))}</button> <span class="ch-tag">${esc(r.kind)}</span><br><span class="jr-small jr-muted">${esc(r.why)}</span></li>`).join("")}</ul>${official ? '<p class="jr-small">You can save or dismiss suggestions in the <button type="button" class="ch-link" data-academy="home">Academy</button>.</p>' : ""}`;
  }
  main.querySelector("[data-academy]")?.addEventListener("click", () => ctx.openAcademy("overview"));

  function failureHtml(x) {
    return `<section class="jr-card" aria-label="Why it ended" style="border-color:color-mix(in srgb, var(--bad-text) 60%, transparent)"><h3 style="color:var(--bad-text)">Why it ended</h3><p style="font-size:calc(15px*var(--fs,1))"><b>${esc(x.headline)}</b></p>
      <div class="jr-ws-cols" style="margin-top:8px"><dl class="ch-kv">${x.facts.map((k) => `<dt>${esc(k.label)}</dt><dd>${esc(k.value)}</dd>`).join("")}</dl>
        <div>${x.notes.map((t) => `<p>${esc(t)}</p>`).join("")}<p class="jr-muted">${esc(x.how ?? "")}</p><p class="jr-small jr-muted">Recorded at ${esc(simDate(x.sim_t))}, phase ${x.phase}, record ${x.breach_id}.</p>
        ${x.lessons?.length ? `<p>Learn more: ${x.lessons.map((l) => `<button type="button" class="ch-link" data-lesson="${esc(l)}">${esc(names[l] ?? l)}</button>`).join(", ")}</p>` : ""}</div></div>
      ${x.levels?.length ? `<details style="margin-top:8px"><summary class="ch-link">Stop loss, daily limit, drawdown and margin: who closes what?</summary><dl style="margin:8px 0 0">${x.levels.map((l) => `<dt style="font-weight:600">${esc(l.title)}${l.id === x.rule_type ? " (this one ended the attempt)" : ""}</dt><dd style="margin:0 0 8px">${esc(l.text)}</dd>`).join("")}</dl></details>` : ""}</section>`;
  }

  async function phasePart() {
    chart?.destroy(); replay?.destroy(); chart = replay = null;
    const p = rep.phases.find((x) => x.n === n), r = p.result, perf = p.performance, box = $(".phase"), info = view.phase_list[n - 1];
    main.querySelectorAll("[data-phase]").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.phase === n)));
    if (!r) { box.innerHTML = "<p>This phase didn't run.</p>"; return; }
    const kv = (l, v) => `<dt>${esc(l)}</dt><dd>${esc(v)}</dd>`;
    box.innerHTML = `<section class="jr-card" aria-label="Equity and thresholds"><h3>Equity and breach thresholds${rep.phases.length > 1 ? `, phase ${n}` : ""}</h3><div class="eq"></div></section>
      <div class="jr-ws-cols"><div class="jr-card"><h3>Money</h3><dl class="ch-kv">${kv("Starting balance", fmtMoney(r.initial))}${kv("Final balance", fmtMoney(r.balance))}${kv("Final equity", fmtMoney(r.equity))}${kv("Net realized result", fmtSignedMoney(r.net))}${kv("Highest equity", fmtMoney(r.peak_equity))}${kv("Lowest equity", fmtMoney(r.low_equity))}${kv("Largest drawdown", `${fmtMoney(r.max_drawdown)} (${r.max_drawdown_pct}%)`)}${kv("Most margin in use", `${r.max_margin_pct}%`)}${kv("Commissions", fmtMoney(perf?.commission ?? 0))}</dl></div>
        <div class="jr-card"><h3>Trading</h3><dl class="ch-kv">${kv("Entries", r.entries)}${kv("Closed trades", r.closed_trades)}${kv("Simulated sessions", r.sessions)}${perf?.trades ? `${kv("Won and lost", `${perf.wins} and ${perf.losses}`)}${kv("Average win", fmtMoney(perf.avg_win))}${kv("Average loss", fmtMoney(perf.avg_loss))}${kv("Expectancy per trade", fmtSignedMoney(perf.expectancy))}` : ""}</dl><p class="jr-small jr-muted" style="margin-top:6px">${perf?.trades && perf.trades < 30 ? `${plural(perf.trades, "trade")}: far too few to judge a strategy.` : ""}</p></div></div>
      <section aria-label="Rules"><h3 class="sec">Every rule and how it went</h3><div class="ch-rules" style="margin-top:8px">${p.rules.map((x) => { const s = RULE_STATUS[x.status] ?? ["·", "info", x.status]; return `<div style="display:flex;flex-direction:column;gap:4px"><span class="ch-st ${s[1]}"><span aria-hidden="true">${s[0]}</span>${esc(s[2])}</span>${ruleHtml(x)}${x.events?.length ? `<details><summary class="ch-link">${plural(x.events.length, "record")}</summary><ul>${x.events.map((e) => `<li>${esc(simDate(e.sim_t))}: ${esc(e.message)}</li>`).join("")}</ul></details>` : ""}</div>`; }).join("") || "<p>No restrictions.</p>"}</div></section>
      <section class="jr-card" aria-label="Replay"><h3>Replay</h3><div class="rp"></div></section>
      <section class="jr-card" aria-label="Closed trades"><h3>Closed trades</h3><div class="tr"></div></section>
      <section class="jr-card" aria-label="Timeline"><h3>Timeline</h3><label class="jr-small jr-muted">Show <select class="kind" style="width:auto">${KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label><div class="ch-tl" tabindex="0" aria-label="Events in order" style="margin-top:8px"></div></section>`;
    try {
      const [eq, all, trades] = await Promise.all([api.equity(view.id, n), events(""), api.trades(view.id, n)]);
      if (dead) return;
      const fills = all.filter((e) => e.type === "execution").map((e) => ({ ...e.data, sim_t: e.sim_t, entry: e.data.reason === "entry" }));
      replay = createReplay(box.querySelector(".rp"), ctx.LC, api, { attempt: view, phase: info, symbols: view.detail.phase_list[n - 1].instruments, equity: eq, fills });
      const jump = (t, s) => { replay.jump(t, s); box.querySelector(".rp").scrollIntoView({ block: "center" }); };
      chart = equityChart(box.querySelector(".eq"), eq, { onPick: (t) => jump(t) });
      const tr = box.querySelector(".tr");
      tr.innerHTML = trades.length ? `<div class="ch-scroll"><table class="jr-table"><thead><tr><th scope="col">Instrument</th><th scope="col">Side</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Entry</th><th scope="col" class="num">Exit</th><th scope="col" class="num">Net</th><th scope="col">Closed by</th><th scope="col"></th></tr></thead><tbody>${trades.map((t, i) => `<tr><td>${esc(t.symbol)}</td><td>${esc(t.direction)}</td><td class="num">${esc(t.quantity)}</td><td class="num">${esc(shortPrice(t.entry_price))}</td><td class="num">${esc(shortPrice(t.exit_price))}</td><td class="num">${esc(fmtSignedMoney(t.net_pnl))}</td><td>${esc(String(t.exit_reason).replaceAll("_", " "))}</td><td><button type="button" class="ch-link" data-t="${i}">Show</button> <button type="button" class="ch-link" data-j="${i}">Journal</button></td></tr>`).join("")}</tbody></table></div>` : '<p class="jr-muted">No trade was closed in this phase.</p>';
      tr.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => jump(trades[+b.dataset.t].closed_sim, trades[+b.dataset.t].symbol)));
      tr.querySelectorAll("[data-j]").forEach((b) => (b.onclick = () => ctx.openTrade(trades[+b.dataset.j], `attempt:${view.id}`)));
      const tl = box.querySelector(".ch-tl");
      const drawTl = (list) => { tl.innerHTML = eventsHtml(list, { jump: true }); tl.querySelectorAll("[data-jump]").forEach((b) => (b.onclick = () => jump(+b.dataset.jump, b.dataset.sym || null))); };
      drawTl(all);
      box.querySelector(".kind").onchange = async (e) => { try { drawTl(await events(e.target.value)); } catch (x) { ctx.say(x.message, "warn"); } };
    } catch (e) { if (!dead) box.querySelector(".eq").innerHTML = `<p class="jr-warn">${esc(e.message)}</p>`; }
  }
  async function events(kind) {
    const out = [];
    let after = 0;
    for (let i = 0; i < 20; i++) { const r = await api.timeline(view.id, n, kind, after); out.push(...r.events); if (!r.next) break; after = r.next; }
    return out;
  }

  phasePart();
  if (at === "why") main.querySelector("[aria-label='Why it ended']")?.scrollIntoView();
  return { id: view.id, status: view.status, destroy() { dead = true; chart?.destroy(); replay?.destroy(); } };
}
