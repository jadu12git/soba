// Pieces of HTML used by both the sidebar panel and the full workspace: status words, rule and
// objective lists, challenge cards and the live risk dashboard. They only format what the server
// sent; every name and text goes through esc().

import {
  COMPLETION, LIMIT_STATE, accountTitle, esc, estimate, fmtMoney, fmtSignedMoney, isOpen, liveSummary, plural, ruleTitle, simClock, statusOf, timeLeft, timelineRow, usd,
} from "./model.js";

export const statusHtml = (s) => { const x = statusOf(s); return `<span class="ch-st ${x.tone}"><span aria-hidden="true">${x.icon}</span>${esc(x.label)}</span>`; };
const cap = (s) => String(s ?? "").replace(/^./, (c) => c.toUpperCase());
export const CONSEQUENCE = { info: "Information", warn: "Warning", deduct: "Costs educational points", reject: "Order refused", restrict: "No new risk this session", lock_session: "Session locked", liquidate: "Position closed", fail_phase: "Phase fails", fail: "Challenge fails" };

export function ruleHtml(r, { open = false, words = CONSEQUENCE } = {}) {
  return `<article class="ch-rule ${esc(r.severity)}" data-rule="${esc(r.id)}">
    <h4>${esc(r.title)} <span class="ch-tag">${esc(words[r.consequence] ?? r.consequence)}</span></h4>
    <p>${esc(r.what)}</p><p class="cons">${esc(r.consequence_text)}</p>
    ${r.facts?.length ? `<dl class="ch-facts">${r.facts.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd>`).join("")}</dl>` : ""}
    <details${open ? " open" : ""}><summary>How it's calculated, with an example</summary><p>${esc(r.how)}</p>${r.example ? `<p><b>Example.</b> ${esc(r.example)}</p>` : ""}</details>
  </article>`;
}

/** Objectives with their live progress when there is any. */
export function objectivesHtml(objectives, live = []) {
  const by = Object.fromEntries((live ?? []).map((o) => [o.id, o]));
  return `<ul class="ch-obj">${objectives.map((o) => {
    const p = by[o.id];
    return `<li class="${p?.met ? "met" : ""}"><span class="m" aria-hidden="true">${p?.met ? "✓" : "○"}</span><span class="b"><b>${esc(o.title)}</b>${o.required ? "" : ' <span class="ch-tag">Optional</span>'}${p ? ` <span class="sr">${p.met ? "Reached." : "Not reached yet."}</span> <span>${esc(p.value)} of ${esc(p.target)}</span>` : ""}
      ${o.text ? `<br><span class="jr-small jr-muted">${esc(o.text)}</span>` : ""}${p?.detail ? `<br><span class="jr-small jr-muted">${esc(p.detail)}</span>` : ""}
      ${p ? `<span class="ch-meter ${p.met ? "good" : "brand"}" style="display:block;margin-top:3px" role="progressbar" aria-label="${esc(o.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.pct}"><i style="width:${p.pct}%"></i></span>` : ""}</span></li>`;
  }).join("")}</ul>`;
}

export function cardHtml(c, { why = "", lessons = {} } = {}) {
  const h = c.history ?? { attempts: 0, passed: 0, state: "not_started" };
  return `<article class="ch-card" data-card="${esc(c.id)}">
    <div class="ch-row"><h4 class="grow">${esc(c.name)}</h4></div>
    <div class="ch-row"><span class="ch-tag">${esc(c.category_name)}</span><span class="ch-tag lv">${esc(cap(c.difficulty))}</span><span class="ch-tag">${esc(COMPLETION[h.state] ?? h.state)}</span></div>
    <p class="sum">${esc(c.summary)}</p>${why ? `<p class="jr-small" style="color:#ffcfa8">${esc(why)}</p>` : ""}
    <dl><dt>You practise</dt><dd>${esc(c.learning_objective)}</dd>
      <dt>Virtual capital</dt><dd>${esc(usd(c.balance))}</dd><dt>Time</dt><dd>${esc(estimate(c.est_minutes))}, ${plural(c.phases, "phase")}</dd>
      <dt>Instruments</dt><dd>${esc(c.instruments.join(", "))}</dd>
      ${c.prerequisites?.length ? `<dt>Prepare with</dt><dd>${esc(c.prerequisites.map((p) => lessons[p] ?? p.replaceAll("-", " ")).join(", "))}</dd>` : ""}
      <dt>Your attempts</dt><dd>${h.attempts ? `${h.attempts}, ${h.passed} passed` : "none yet"}</dd></dl>
    <div><b class="jr-small">Main rules</b><ul>${(c.major_rules.length ? c.major_rules : ["No loss limit"]).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>
    <div><b class="jr-small">To complete it</b><ul>${c.completion.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>
    <div class="foot"><button type="button" class="jr-btn" data-detail="${esc(c.id)}">See all rules</button></div>
  </article>`;
}

const signed = (v) => `<dd class="${+v > 0 ? "up" : +v < 0 ? "down" : ""}">${esc(fmtSignedMoney(v))}</dd>`;

function limitHtml(f, view, live) {
  const st = LIMIT_STATE[f.state] ?? LIMIT_STATE.unavailable;
  const title = ruleTitle(view.detail, live.phase, f.id);
  return `<div class="ch-limit" data-limit="${esc(f.id)}"><div class="top"><b>${esc(title)}</b><span class="ch-st ${st.tone}"><span aria-hidden="true">${st.icon}</span>${st.label}</span></div>
    <div class="ch-row"><span class="left">${esc(fmtMoney(f.remaining))}</span><span class="jr-small jr-muted">${+f.remaining > +f.allowance ? `left: the ${esc(usd(f.allowance))} allowance plus gains since the reference` : `left of ${esc(usd(f.allowance))} allowed`}</span></div>
    <div class="ch-meter ${st.tone === "good" ? "" : st.tone}" role="meter" aria-label="${esc(`${title}: allowance used`)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${f.used_pct}"><i style="width:${f.used_pct}%"></i></div>
    <span class="jr-small">Breaks when ${esc(f.measure)} reaches <b>${esc(fmtMoney(f.threshold))}</b>${f.capped ? " (its highest level)" : ""}. <span class="jr-muted">Set from the ${esc(f.reference_name)}: ${esc(usd(f.reference))}.</span></span></div>`;
}

/**
 * The live dashboard of an attempt. `account` is the trading panel's account (null when another
 * account is on screen: the numbers then come from the last snapshot and say so).
 */
export function dashboardHtml(view, live, account, { connected = true, events = [] } = {}) {
  const ph = view.phase_list?.[view.phase - 1], rules = view.detail.phase_list[view.phase - 1];
  const sum = liveSummary(view, live, { connected });
  const onScreen = account && ph && account.id === ph.account_id;
  const head = `<div class="ch-status ${sum.tone}"><div class="ch-row"><b class="grow">${esc(view.name)}</b>${statusHtml(view.status)}</div>
    <span class="jr-small jr-muted">Attempt ${view.number}${view.phases > 1 ? `, phase ${view.phase} of ${view.phases}: ${esc(rules.name)}` : ""}${view.official ? "" : ", your custom challenge"}</span>
    ${sum.text === statusOf(view.status).label ? "" : `<span class="ch-st ${sum.tone}" style="white-space:normal;font-weight:500"><span aria-hidden="true">${sum.icon}</span><span class="live-sum">${esc(sum.text)}</span></span>`}</div>`;
  if (!live) return head;
  const stale = !connected ? '<p class="jr-warn">Connection interrupted: last known values.</p>' : "";
  const equity = onScreen ? account.equity : live.floors.find((f) => f.measure === "equity")?.value;
  const t = timeLeft(live, ph?.paused ? 0 : ph?.speed ?? 0);
  const limits = [...live.floors].sort((a, b) => +a.remaining - +b.remaining);
  const usage = Object.entries(live.usage ?? {});
  const blocked = live.blocked || (live.restricted ? sum.text : "");
  return `${head}${stale}
    ${blocked && view.status === "active" ? `<p class="jr-warn">${esc(blocked)}</p>` : ""}
    <section class="jr-card" aria-label="Account limits"><h3>Account limits</h3>${limits.length ? limits.map((f) => limitHtml(f, view, live)).join("") + (limits.length > 1 && live.closest ? `<p class="jr-small jr-muted">Closest limit right now: <b>${esc(ruleTitle(view.detail, live.phase, live.closest))}</b>. Every limit is checked on its own, at every price update.</p>` : "") : '<p class="jr-muted">This challenge has no account loss limit.</p>'}</section>
    <section class="jr-card" aria-label="Account"><h3>Challenge account <span class="grow"></span><span class="ch-tag">Virtual money</span></h3>
      <dl class="ch-kv"><dt>Starting balance</dt><dd>${esc(fmtMoney(live.initial))}</dd>
        <dt>Balance</dt><dd>${esc(fmtMoney(onScreen ? account.balance : +live.initial + +live.net))}</dd><dt>Equity</dt><dd>${equity !== undefined ? esc(fmtMoney(equity)) : "—"}</dd>
        <dt>Realized P&amp;L</dt>${signed(live.net)}${onScreen ? `<dt>Unrealized P&amp;L</dt>${signed(account.unrealized_pnl)}` : ""}
        <dt>This session, realized</dt>${signed(live.session_net)}<dt>Highest equity</dt><dd>${esc(fmtMoney(live.peak_equity))}</dd><dt>Largest drawdown</dt><dd>${esc(fmtMoney(live.max_drawdown))}</dd>
        ${live.margin_pct !== null ? `<dt>Margin in use</dt><dd>${esc(live.margin_pct)}% of equity</dd>` : ""}</dl></section>
    <section class="jr-card" aria-label="Objectives"><h3>Objectives</h3>${objectivesHtml(rules.objectives.map((o) => ({ ...o, text: "" })), live.objectives)}</section>
    <section class="jr-card" aria-label="Time"><h3>Time</h3><p><b>${esc(t.session)}</b>, ${esc(simClock(live.sim))} simulated UTC${ph?.paused ? " (clock stopped)" : `, ${ph?.speed}x`}</p>
      <div class="ch-meter" role="progressbar" aria-label="Simulated session elapsed" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${t.pct}" style="margin:5px 0"><i style="width:${t.pct}%"></i></div><p class="jr-small jr-muted">${esc(t.left)}.</p></section>
    ${usage.length ? `<section class="jr-card" aria-label="Other limits in use"><h3>Other limits in use</h3><dl class="ch-kv">${usage.map(([id, v]) => `<dt>${esc(ruleTitle(view.detail, live.phase, id))}</dt><dd>${esc(v)}</dd>`).join("")}</dl></section>` : ""}
    ${events.length ? `<section class="jr-card" aria-label="Recent events"><h3>Recent events</h3>${eventsHtml(events)}</section>` : ""}`;
}

export function eventsHtml(events, { jump = false } = {}) {
  const rows = events.map((e) => [e, timelineRow(e)]).filter(([, r]) => r);
  if (!rows.length) return '<p class="jr-muted">Nothing here yet.</p>';
  return `<ol class="ch-events">${rows.map(([e, r]) => `<li class="${r.tone}"><span class="i" aria-hidden="true">${r.icon}</span><span>${esc(r.title)}${r.detail ? `<br><span class="d">${esc(r.detail)}</span>` : ""}</span><span class="t">${esc(new Date(e.sim_t).toISOString().slice(5, 16).replace("T", " "))}${jump ? `<br><button type="button" class="ch-link" data-jump="${e.sim_t}" data-sym="${esc(r.symbol ?? "")}">Show on chart</button>` : ""}</span></li>`).join("")}</ol>`;
}

/** One line per attempt, for lists. */
export function attemptRow(a) {
  const when = a.ended_at ?? a.started_at ?? a.created_at;
  return `<button type="button" class="jr-row" data-attempt="${esc(a.id)}"><span class="sym">${esc(a.name)} <span class="jr-muted">attempt ${a.number}</span></span>${statusHtml(a.outcome ?? a.status)}
    <span class="meta">${esc(new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric" }))}${a.reason && !isOpen(a) ? ` · ${esc(a.reason)}` : ""}</span><span class="jr-out ${+a.net > 0 ? "profit" : +a.net < 0 ? "loss" : "breakeven"}">${a.net !== null ? esc(fmtSignedMoney(a.net)) : ""}</span></button>`;
}
export { accountTitle };
