// The coach's cards: a trade review, proposals (chart notes, a plan, a memory, a strategy draft)
// and practice questions. A proposal does nothing until you press its button, and what happens
// then is done by SOBA's server or your own drawing tools, never by the language model.

import { fmtMoney, fmtSignedMoney } from "../journal/model.js";
import { CARD_STATUS, CARD_TITLE, NOTE_TITLE, PLAN_STATE, esc, fmtSimTime } from "./model.js";

const row = (k, v) => (v === null || v === undefined || v === "" ? "" : `<dt>${esc(k)}</dt><dd>${v}</dd>`);
const para = (t) => esc(t).replace(/\n+/g, "<br>");
const list = (items) => `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
const CHECK = { met: ["✓", "met"], not_met: ["✗", "not met"], unavailable: ["–", "can't be checked"] };
const sec = (title, html) => (html ? `<section><h5>${esc(title)}</h5>${html}</section>` : "");

const BODY = {
  trade_review(d) {
    const f = d.facts, r = f.r_multiple === null ? "not available (no planned stop)" : `${esc(f.r_multiple)} R`;
    return `<p><b>${esc(d.process.title)}</b></p>
      <dl>${row("Entry and exit", `${esc(f.entry_price)} → ${esc(f.exit_price)}`)}${row("Original stop", f.initial_stop_loss ? esc(f.initial_stop_loss) : "none recorded")}${row("Costs", esc(fmtMoney(+f.commission + +f.financing)))}${row("Net result (virtual)", esc(fmtSignedMoney(f.net_pnl)))}${row("In units of risk", r)}</dl>
      <p class="co-hint">These figures come from SOBA's broker records. The texts below are the coach's.</p>
      ${sec("The entry, judged before the result was known", `<p>${para(d.entry_view)}</p>`)}
      ${d.sections.map((s) => sec(s.title, `<p>${para(s.text)}</p>`)).join("")}
      ${sec("What went well", d.strengths.length ? list(d.strengths) : "")}${sec("To improve", d.improvements.length ? list(d.improvements) : "")}${sec("Next step", `<p>${para(d.next_step)}</p>`)}
      <details class="co-steps"><summary>SOBA's checks for this trade (${d.checks.length})</summary><ul>${d.checks.map((c) => { const [m, w] = CHECK[c.result] ?? CHECK.unavailable; return `<li><span class="m" aria-hidden="true">${m}</span><span>${esc(c.label ?? c.key)}: ${w}</span></li>`; }).join("")}</ul></details>
      <div class="ch-btns"><button type="button" class="jr-ibtn co-ref-btn" data-kind="trade" data-id="${esc(d.trade_id)}">Open the trade in the journal</button>${d.lesson ? `<button type="button" class="jr-ibtn co-ref-btn" data-kind="lesson" data-id="${esc(d.lesson.id)}">Lesson: ${esc(d.lesson.title)}</button>` : ""}</div>`;
  },
  chart_notes(d, card, env) {
    const open = card.status === "open", done = new Set(card.result.applied ?? []), on = env.notes.onChart(card.id);
    return `<p>${esc(d.symbol)}, ${esc(d.timeframe)}. <span class="co-tag">AI proposal</span> The notes describe what already happened. They are not targets or signals.</p>
      <ul class="co-notes">${d.notes.map((n) => `<li>${open ? `<label><input type="checkbox" name="n" value="${esc(n.id)}" checked>` : "<label>" + (done.has(n.id) ? "✓ " : "")}<span><b>${esc(NOTE_TITLE[n.type] ?? n.type)}</b>: ${esc(n.label)}<br><span class="co-hint">${fmtSimTime(n.from_t)}${n.to_t && n.to_t !== n.from_t ? ` to ${fmtSimTime(n.to_t)}` : ""}, ${esc(n.price)}${n.to_price && n.to_price !== n.price ? ` to ${esc(n.to_price)}` : ""}</span></span></label></li>`).join("")}</ul>
      ${open ? `<div class="ch-btns"><button type="button" class="jr-ibtn" data-act="preview" aria-pressed="${env.notes.previewing === card.id}">${env.notes.previewing === card.id ? "Hide preview" : "Preview on the chart"}</button><button type="button" class="jr-btn" data-act="accept">Add to my chart</button><button type="button" class="jr-ibtn" data-act="dismiss">Dismiss</button></div>`
        : card.status === "accepted" ? `<div class="ch-btns">${on ? '<button type="button" class="jr-ibtn" data-act="unapply">Remove from my chart</button>' : '<span class="co-hint">Not on this browser\'s chart any more.</span><button type="button" class="jr-ibtn" data-act="reapply">Put back</button>'}</div>` : ""}`;
  },
  plan(d, card) {
    const b = d.baseline;
    return `<p><b>${esc(d.objective)}</b></p>${d.why ? `<p>${esc(d.why)}</p>` : ""}
      <dl class="left">${row("How it is measured", esc(d.criteria))}${row("Where you start", b.of ? `${b.met} of ${b.of} trades${b.enough ? ` (${b.pct}%)` : ", too few to be sure"}` : "no trades to measure yet")}${row("Practice", esc(d.practice))}${row("Lesson", `<button type="button" class="ch-link co-ref-btn" data-kind="lesson" data-id="${esc(d.lesson)}">${esc(d.lesson_title)}</button>`)}${row("Challenge", `<button type="button" class="ch-link co-ref-btn" data-kind="challenge" data-id="${esc(d.challenge)}">${esc(d.challenge_title)}</button>`)}${row("Look back after", `${esc(d.review_days)} days`)}</dl>
      ${card.status === "open" ? '<p class="co-hint">Nothing starts until you accept. You can change or stop a plan at any time.</p><div class="ch-btns"><button type="button" class="jr-btn" data-act="accept">Accept the plan</button><button type="button" class="jr-ibtn" data-act="edit">Change it first</button><button type="button" class="jr-ibtn" data-act="dismiss">No, thanks</button></div>'
        : card.status === "accepted" ? '<div class="ch-btns"><button type="button" class="jr-ibtn" data-act="plans">Open my plans</button></div>' : ""}`;
  },
  memory(d, card) {
    return `<p>“${esc(d.content)}”</p><p class="co-hint">${d.basis === "stated" ? "Based on something you said." : "Based on your records."} The coach would use it in later conversations. You can change or delete it in Coach Settings.</p>
      ${card.status === "open" ? '<div class="ch-btns"><button type="button" class="jr-btn" data-act="accept">Remember this</button><button type="button" class="jr-ibtn" data-act="edit">Change the words</button><button type="button" class="jr-ibtn" data-act="dismiss">Don\'t remember</button></div>' : ""}`;
  },
  strategy(d, card) {
    const f = d.fields, part = (t, v) => sec(t, Array.isArray(v) ? (v.length ? list(v) : "") : v ? `<p>${para(v)}</p>` : "");
    return `<p><b>${esc(f.name)}</b></p>${f.description ? `<p>${para(f.description)}</p>` : ""}
      ${part("Instruments", f.instruments.join(", "))}${part("Timeframes", f.timeframes.join(", "))}${part("Market conditions", f.market_conditions)}${part("Entry", f.entry_criteria)}${part("Confirmation", f.confirmation)}${part("The idea is wrong when", f.invalidation)}${part("Exit", f.exit_criteria)}${part("Risk", f.risk_rules)}
      ${d.missing.length ? `<p class="jr-warn">Still missing: ${esc(d.missing.join(", "))}.</p>` : ""}${sec("Open questions", d.questions.length ? list(d.questions) : "")}
      <p class="co-hint">Written down is not the same as tested. SOBA has no Strategy Tester yet, so nothing here says that this strategy works.</p>
      ${card.status === "open" ? '<div class="ch-btns"><button type="button" class="jr-btn" data-act="accept">Save to my playbook</button><button type="button" class="jr-ibtn" data-act="dismiss">Discard</button></div>'
        : card.status === "accepted" ? '<div class="ch-btns"><button type="button" class="jr-ibtn" data-act="playbook">Open the playbook</button></div>' : ""}`;
  },
  community(d, card) {
    return `<p><b>${esc(d.title)}</b></p><p>${para(d.body)}</p>${d.left_out?.length ? `<p class="co-hint">Left out on purpose: ${esc(d.left_out.join(", "))}</p>` : ""}
      ${card.status === "open" ? '<p class="co-hint">Nothing is published. “Save the draft” puts it into your community drafts, where you change it and decide. Readers see that AI helped.</p><div class="ch-btns"><button type="button" class="jr-btn" data-act="accept">Save the draft</button><button type="button" class="jr-ibtn" data-act="dismiss">Discard</button></div>'
        : card.status === "accepted" ? '<div class="ch-btns"><button type="button" class="jr-ibtn" data-act="draft">Open in the community editor</button></div>' : ""}`;
  },
  exercise(d, card) {
    const r = card.result;
    return `<p>${para(d.question)}</p>
      ${d.hints.map((h, i) => `<details class="co-steps"><summary>Hint ${i + 1}</summary><p>${esc(h)}</p></details>`).join("")}
      ${card.status === "open" ? `<form class="ch-btns ans"><label class="grow">Your answer: ${esc(d.asked)}<input name="a" inputmode="decimal" autocomplete="off" maxlength="40"></label><button type="submit" class="jr-btn">Check</button></form><p class="co-hint">SOBA's calculator checks the answer, not the AI.</p>`
        : `<p role="status"><b>${r.correct ? "✓ Correct." : "✗ Not quite."}</b> You answered ${esc(r.given)}. The answer is ${esc(r.answer)}.</p>${r.steps?.length ? `<ul>${r.steps.map((s) => `<li>${esc(typeof s === "string" ? s : s.text ?? JSON.stringify(s))}</li>`).join("")}</ul>` : ""}`}`;
  },
};

/** env: { notes } (chart-notes.js) */
export function cardHtml(card, env) {
  const body = BODY[card.kind];
  if (!body) return "";
  const st = CARD_STATUS[card.status] ?? "";
  return `<article class="co-card" data-card="${esc(card.id)}" aria-label="${esc(CARD_TITLE[card.kind])}"><header><b>${esc(CARD_TITLE[card.kind])}${card.kind === "trade_review" ? `: ${esc(card.data.title)}` : ""}</b>${st ? `<span class="ch-tag">${st}</span>` : ""}</header><div class="b">${body(card.data, card, env)}</div></article>`;
}

export const planStateHtml = (state) => { const [i, t] = PLAN_STATE[state] ?? PLAN_STATE.running; return `<span class="ch-tag"><span aria-hidden="true">${i}</span>&nbsp;${t}</span>`; };

/** Buttons of every card inside root. ctx: { api, session, notes, say, openRef, openWorkspace, planDialog, memoryDialog } */
export function wireCards(root, cards, ctx) {
  const { api, session, notes, say } = ctx;
  for (const card of cards) {
    const el = root.querySelector(`[data-card="${CSS.escape(card.id)}"]`);
    if (!el) continue;
    const busy = async (fn) => {
      const buttons = [...el.querySelectorAll("button")];
      buttons.forEach((b) => (b.disabled = true));
      try { await fn(); } catch (e) { say(e.message, "warn"); buttons.forEach((b) => (b.disabled = false)); }
    };
    const done = (c) => { session.replaceCard(c); ctx.onCard?.(c); };
    const decide = (accept, changes) => busy(async () => done(await api.decide(card.id, accept, changes)));
    const picked = () => [...el.querySelectorAll('input[name="n"]:checked')].map((x) => x.value);
    const ACT = {
      preview: () => { notes.togglePreview(card, picked()); session.emit("conversation"); },
      accept: () => (card.kind === "chart_notes"
        ? busy(async () => {
          const ids = picked();
          if (!ids.length) throw new Error("Tick at least one note.");
          notes.check(card);                          // the right chart must be on screen first
          const c = await api.decide(card.id, true, { ids });
          notes.apply(c, ids); done(c);
          say("The notes are on your chart. They are normal drawings now: move, change or undo them.");
        })
        : decide(true)),
      dismiss: () => { notes.hide(card.id); return decide(false); },
      unapply: () => { notes.remove(card.id); session.emit("conversation"); },
      reapply: () => busy(async () => { notes.check(card); notes.apply(card, card.result.applied); session.emit("conversation"); }),
      edit: () => (card.kind === "plan" ? ctx.planDialog(card.data, (changes) => api.decide(card.id, true, changes).then(done)) : ctx.memoryDialog(card.data, (changes) => api.decide(card.id, true, changes).then(done))),
      plans: () => ctx.openWorkspace("plan"),
      draft: () => ctx.openRef({ kind: "draft", id: card.result.draft_id }),
      playbook: () => ctx.openRef({ kind: "strategy", id: card.result.setup_id }),
    };
    el.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => ACT[b.dataset.act]()));
    el.querySelectorAll('input[name="n"]').forEach((x) => (x.onchange = () => notes.updatePreview(card, picked())));
    const form = el.querySelector("form.ans");
    if (form) form.onsubmit = (e) => { e.preventDefault(); const v = form.a.value.trim(); if (v) busy(async () => done(await api.answer(card.id, v))); };
  }
  root.querySelectorAll(".co-ref, .co-ref-btn").forEach((b) => (b.onclick = () => ctx.openRef({ kind: b.dataset.kind, id: b.dataset.id })));
}
