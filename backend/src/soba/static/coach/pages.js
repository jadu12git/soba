// Workspace pages made of records: Trading Reviews, Personal Development, Improvement Plan,
// Coaching History and Saved Lessons. Reviews, progress and the profile are written by fixed rules
// on the server, without AI, and say so. "Talk about it" hands the record to the coach.

import { fmtSignedMoney } from "../journal/model.js";
import { openDialog } from "../journal/ui.js";
import { answerHtml, esc, fmtDate, plural, CARD_STATUS, CARD_TITLE } from "./model.js";
import { cardHtml, planStateHtml, wireCards } from "./cards.js";

const FIXED = '<p class="co-hint">Written by fixed rules from your records, without AI.</p>';
const refs = (list) => list.map((t) => `<button type="button" class="co-ref" data-kind="trade" data-id="${esc(t.id)}">${esc(t.label)}</button>`).join(" ");

export function recordPages({ ctx, main, show, reload }) {
  const { api, session, say } = ctx;
  const on = (attr, fn, el = main) => el.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { await fn(b.dataset[attr], b); } catch (e) { say(e.message, "warn"); }
    b.disabled = false;
  }));
  const wireRefs = (el = main) => el.querySelectorAll(".co-ref, .co-ref-btn").forEach((b) => (b.onclick = () => ctx.openRef({ kind: b.dataset.kind, id: b.dataset.id })));

  function reviewHtml(r) {
    const s = r.stats, f = r.focus;
    return `<article class="co-card" data-rev="${esc(r.kind)}:${esc(r.ref)}"><header><b>${esc(r.title)}</b><span class="jr-muted">made ${esc(fmtDate(r.created_at))}</span></header><div class="b">
      <p>${esc(r.summary)}</p>
      ${s.trades ? `<dl><dt>Won, lost, break-even</dt><dd>${s.wins}, ${s.losses}, ${s.breakeven}</dd><dt>Net result (virtual)</dt><dd>${esc(fmtSignedMoney(s.net))}</dd><dt>Costs</dt><dd>${esc(fmtSignedMoney(-Math.abs(+s.costs)))}</dd></dl>
        <section><h5>Process and result</h5><ul>${r.process.filter((p) => p.trades).map((p) => `<li>${esc(p.title)}: ${plural(p.trades, "trade")}</li>`).join("")}</ul></section>
        <section><h5>Every check, trade by trade</h5><ul>${r.trades.map((t) => `<li>${refs([t])} ${t.missed.length ? `missed: ${esc(t.missed.join(", "))}` : "met every check that could be made"}</li>`).join("")}</ul></section>` : ""}
      ${r.strengths.length ? `<section><h5>What went well</h5><ul>${r.strengths.map((x) => `<li>${esc(x.title)} in all ${plural(x.of, "trade")} where it could be checked</li>`).join("")}</ul></section>` : ""}
      ${f ? `<section><h5>One thing to work on</h5><p><b>${esc(f.title)}.</b> ${esc(f.why)} ${esc(f.practice)}</p><button type="button" class="ch-link co-ref-btn" data-kind="lesson" data-id="${esc(f.lesson)}">Lesson: ${esc(f.lesson_title)}</button></section>` : ""}
      ${r.kind === "week" ? `<section><h5>Compared with the week before</h5>${r.changes.length ? `<ul>${r.changes.map((c) => `<li>${esc(c.title)}: ${esc(c.this_week)}, before ${esc(c.last_week)}</li>`).join("")}</ul>` : "<p>Nothing to compare.</p>"}${r.changes_note ? `<p class="co-hint">${esc(r.changes_note)}</p>` : ""}</section>
        <section><h5>Learning</h5><p>${plural(r.sessions, "session")} finished, ${r.lessons.length ? `lessons completed: ${esc(r.lessons.map((l) => l.title).join(", "))}` : "no lesson completed"}.</p>${r.plans.map((p) => `<p>${esc(p.objective)}: ${esc(p.text)}</p>`).join("")}</section>` : ""}
      ${FIXED}<div class="ch-btns">${s.trades ? `<button type="button" class="jr-btn ghost" data-talk="${esc(r.kind)}:${esc(r.ref)}">Talk about it with the coach</button>` : ""}<button type="button" class="jr-ibtn" data-again="${esc(r.kind)}:${esc(r.ref)}">Refresh</button><button type="button" class="jr-ibtn" data-delrev="${esc(r.kind)}:${esc(r.ref)}">Delete</button></div></div></article>`;
  }
  const split = (v) => { const i = v.indexOf(":"); return [v.slice(0, i), v.slice(i + 1)]; };

  return {
    async reviews(arg, live) {
      if (arg) await api.review(...split(arg));
      const [h, a] = await Promise.all([api.history(), api.attachable()]);
      if (!live()) return;
      const cards = h.cards.filter((c) => c.kind === "trade_review");
      const today = new Date().toLocaleDateString("en-CA");
      main.innerHTML = `<h2>Trading Reviews</h2><p class="jr-muted">Look at one trade with the coach, or let SOBA sum up a day, a session or a week.</p>
        <div class="jr-ws-cols"><div class="jr-card"><h3>One trade, with the coach</h3><p>The coach judges the entry first, using only what was visible then. The result comes after that.</p>
            <label class="f" style="margin-top:8px">Trade<select class="tr"${a.trades.length ? "" : " disabled"}>${a.trades.length ? a.trades.map((t) => `<option value="${esc(t.ref)}">${esc(t.label)}</option>`).join("") : "<option>No finished trades yet</option>"}</select></label><button type="button" class="jr-btn rt"${a.trades.length ? "" : " disabled"}>Review this trade</button></div>
          <div class="jr-card"><h3>Before a trade</h3><p>Check a plan: size, stop, risk and what is missing. The coach doesn't say whether to take it.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn ghost pre">Check my plan</button></div></div>
          <div class="jr-card"><h3>A day, a session or a week</h3><div class="co-form"><label>Practice day<input type="date" class="day" max="${today}" value="${today}"></label><label>Session<select class="ses"${a.sessions.length ? "" : " disabled"}>${a.sessions.length ? a.sessions.map((s) => `<option value="${esc(s.ref)}">${esc(s.label)}</option>`).join("") : "<option>None yet</option>"}</select></label></div>
            <div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn bd">Review the day</button><button type="button" class="jr-ibtn bs"${a.sessions.length ? "" : " disabled"}>Review the session</button><button type="button" class="jr-ibtn bw">Review that week</button></div></div></div>
        <h3 class="sec">Days, sessions and weeks</h3>${h.reviews.length ? h.reviews.map(reviewHtml).join("") : '<p class="ch-empty">None yet.</p>'}
        <h3 class="sec">Trade reviews</h3>${cards.length ? cards.map((c) => cardHtml(c, ctx)).join("") : '<p class="ch-empty">None yet.</p>'}`;
      const $ = (q) => main.querySelector(q), make = (kind, ref) => show("reviews", `${kind}:${ref}`);
      $(".rt").onclick = () => ctx.ask({ mode: "trade", text: "Please review this trade with me.", attach: [["trade", $(".tr").value]] });
      $(".pre").onclick = () => ctx.ask({ mode: "risk", text: "Please check my plan before I trade. Instrument: , direction: , entry: , stop: , target: , size: . My reason: " });
      $(".bd").onclick = () => $(".day").value && make("day", $(".day").value);
      $(".bs").onclick = () => make(...split($(".ses").value));
      $(".bw").onclick = () => $(".day").value && make("week", ctx.weekOf($(".day").value));
      on("again", (v) => show("reviews", v));
      on("delrev", async (v) => { await api.deleteReview(...split(v)); show("reviews"); });
      on("talk", (v) => ctx.ask({ mode: "performance", text: "Let's talk about this review. What should I take from it?", attach: [["session", v]] }));
      wireCards(main, cards, ctx); wireRefs();
    },

    async development(_arg, live) {
      const [d, o, mem] = await Promise.all([api.development(), session.refresh(), api.memory()]);
      if (!live()) return;
      const p = o.prefs.onboarding ?? {}, l = d.learning, goals = mem.memories.filter((m) => m.category === "goal" && !m.archived);
      const known = [["Experience", { new: "New to trading", some: "Some practice", regular: "Regular" }[p.experience]], ["Risk management", { none: "New", basics: "Knows the basics", comfortable: "Comfortable" }[p.familiarity]], ["Instruments", p.instruments?.join(", ")], ["Styles", p.styles?.join(", ")], ["Wants to achieve", p.objectives?.join("; ")], ["Finds difficult", p.difficult?.join(", ")], ["Practice per week", p.practice_minutes ? `${p.practice_minutes} minutes` : ""]].filter(([, v]) => v);
      main.innerHTML = `<h2>Personal Development</h2><p class="jr-muted">${esc(d.note)}</p>
        <div class="jr-ws-cols"><div class="jr-card"><h3>What you told the coach</h3>${known.length ? `<dl class="ch-kv">${known.map(([k, v]) => `<dt>${k}</dt><dd style="text-align:right">${esc(v)}</dd>`).join("")}</dl>` : '<p class="jr-muted">Nothing. That is fine.</p>'}${goals.length ? `<p style="margin-top:8px"><b>Goals:</b> ${esc(goals.map((g) => g.content).join("; "))}</p>` : ""}<div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn edit">Change</button></div></div>
          <div class="jr-card"><h3>How you trade</h3>${d.sample.trades ? `<p>${plural(d.sample.trades, "practice trade")}${d.sample.enough ? "" : ": too few to see a pattern"}.</p><ul>${d.process.filter((x) => x.trades).map((x) => `<li>${esc(x.title)}: ${x.trades}</li>`).join("")}</ul>` : '<p class="jr-muted">No finished practice trades yet.</p>'}</div>
          <div class="jr-card"><h3>What works</h3>${d.strengths.length ? `<ul>${d.strengths.map((x) => `<li>${esc(x.title)} (${plural(x.of, "trade")})</li>`).join("")}</ul>` : '<p class="jr-muted">Not enough evidence yet.</p>'}</div>
          <div class="jr-card"><h3>What to work on</h3>${d.opportunities.length ? `<ul>${d.opportunities.map((x) => `<li>${esc(x.title)}: met in ${x.met} of ${x.of} trades</li>`).join("")}</ul>${d.focus ? `<p style="margin-top:6px">Start with: <b>${esc(d.focus.title)}</b>. ${esc(d.focus.practice)}</p><button type="button" class="ch-link co-ref-btn" data-kind="lesson" data-id="${esc(d.focus.lesson)}">Lesson: ${esc(d.focus.lesson_title)}</button>` : ""}` : '<p class="jr-muted">Nothing stands out.</p>'}</div>
          <div class="jr-card"><h3>Academy</h3><p>${plural(l.completed, "lesson")} completed.</p>${l.skills.length ? `<ul>${l.skills.map((s) => `<li>${esc(s.title)}: ${esc(s.band ?? s.estimate)}</li>`).join("")}</ul>` : ""}${l.next ? `<button type="button" class="ch-link co-ref-btn" data-kind="lesson" data-id="${esc(l.next.id)}">Next: ${esc(l.next.title)}</button>` : ""}</div>
          <div class="jr-card"><h3>Ask the coach</h3><p>It can look at your figures, explain what they can and can't show, and propose one measurable goal.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn talk">What should I work on next?</button></div></div></div>`;
      main.querySelector(".edit").onclick = () => ctx.onboarding(reload);
      main.querySelector(".talk").onclick = () => ctx.ask({ mode: "development", text: "What should I work on next, and why?", attach: d.sample.trades ? [["performance", "last:50"]] : [] });
      wireRefs();
    },

    async plan(_arg, live) {
      const r = await api.plans();
      if (!live()) return;
      const act = r.plans.filter((p) => p.status === "active"), old = r.plans.filter((p) => p.status !== "active");
      const card = (p) => { const g = p.progress, m = g.now, pct = m?.pct ?? 0; return `<article class="co-card" data-plan="${esc(p.id)}"><header><b>${esc(p.objective)}</b>${p.primary && p.status === "active" ? '<span class="ch-tag">Main goal</span>' : ""}${p.status === "active" ? planStateHtml(g.state) : `<span class="ch-tag">${p.status === "completed" ? "Completed" : "Stopped"}</span>`}</header><div class="b">
          <p>${esc(p.criteria)}</p><p><b>${esc(g.text)}</b></p>${g.state !== "too_early" ? `<div class="co-meter" role="img" aria-label="${pct}% now, target ${p.target_pct}%"><i style="width:${Math.min(100, pct)}%"></i></div>` : ""}
          <dl class="left"><dt>At the start</dt><dd>${p.baseline.of ? `${p.baseline.met} of ${p.baseline.of} trades${p.baseline.enough ? "" : ", too few to compare with"}` : "no trades to measure"}</dd>${p.practice ? `<dt>Practice</dt><dd>${esc(p.practice)}</dd>` : ""}<dt>Lesson</dt><dd>${g.lesson_done ? "✓ " : ""}<button type="button" class="ch-link co-ref-btn" data-kind="lesson" data-id="${esc(p.lesson)}">${esc(p.lesson_title)}</button></dd><dt>Challenge</dt><dd>${g.challenge_passed ? "✓ " : ""}<button type="button" class="ch-link co-ref-btn" data-kind="challenge" data-id="${esc(p.challenge)}">${esc(p.challenge_title)}</button></dd><dt>${p.status === "active" ? "Look back on" : "Ended"}</dt><dd>${esc(fmtDate(p.ended_at ?? p.review_at))}${p.review_due ? " (now)" : ""}</dd></dl>
          ${p.status === "active" ? `<div class="ch-btns">${p.review_due || ["reached", "missed"].includes(g.state) ? `<button type="button" class="jr-btn" data-done="${esc(p.id)}">Finish the plan</button>` : ""}<button type="button" class="jr-ibtn" data-chg="${esc(p.id)}">Change</button>${p.primary ? "" : `<button type="button" class="jr-ibtn" data-main="${esc(p.id)}">Make it my main goal</button>`}<button type="button" class="jr-ibtn" data-stop="${esc(p.id)}">Stop</button><button type="button" class="jr-ibtn" data-talkp="${esc(p.id)}">Talk about it</button></div>` : ""}</div></article>`; };
      main.innerHTML = `<h2>Improvement Plan</h2><p class="jr-muted">One to three goals about how you trade. SOBA measures them from your finished practice trades; you decide when a plan starts, changes or ends.</p>
        <div class="ch-btns"><button type="button" class="jr-btn own">Write my own plan</button><button type="button" class="jr-ibtn ai">Ask the coach for a proposal</button></div>
        ${act.length ? act.map(card).join("") : '<p class="ch-empty">No active plan.</p>'}${old.length ? `<h3 class="sec">Earlier plans</h3>${old.map(card).join("")}` : ""}`;
      const find = (id) => r.plans.find((p) => p.id === id);
      main.querySelector(".own").onclick = () => ctx.planDialog(null, async (p) => { await api.addPlan(p); show("plan"); }, { title: "Your own plan", okLabel: "Start the plan" });
      main.querySelector(".ai").onclick = () => ctx.ask({ mode: "development", text: "Please propose one improvement plan that fits my records.", attach: [["performance", "last:20"]] });
      on("chg", (id) => ctx.planDialog(find(id), async (p) => { await api.editPlan(id, { changes: p }); reload(); }, { okLabel: "Save" }));
      on("main", async (id) => { await api.editPlan(id, { primary: true }); reload(); });
      on("done", async (id) => { await api.editPlan(id, { end: "completed" }); reload(); });
      on("stop", async (id) => { await api.editPlan(id, { end: "abandoned" }); reload(); });
      on("talkp", (id) => ctx.ask({ mode: "development", text: `How am I doing with my plan "${find(id).objective}"?` }));
      wireRefs();
    },

    async history(_arg, live) {
      const h = await api.history();
      if (!live()) return;
      main.innerHTML = `<h2>Coaching History</h2><p class="jr-muted">Everything the coach proposed, what you decided, and the practice questions you answered.</p>
        ${h.cards.length ? `<div class="ch-scroll" tabindex="0" role="region" aria-label="Coaching history table"><table class="jr-table"><thead><tr><th scope="col">Date</th><th scope="col">What</th><th scope="col">Outcome</th><th scope="col">Conversation</th></tr></thead><tbody>${h.cards.map((c) => `<tr style="cursor:default"><td>${esc(fmtDate(c.created_at))}</td><td><button type="button" class="ch-link" data-card-open="${esc(c.id)}">${esc(CARD_TITLE[c.kind])}</button></td><td>${c.kind === "exercise" && c.status === "answered" ? (c.result.correct ? "✓ Correct" : "✗ Not correct") : esc(CARD_STATUS[c.status] || "Shown")}</td><td><button type="button" class="ch-link" data-conv="${esc(c.conversation.id)}">${esc(c.conversation.title)}</button></td></tr>`).join("")}</tbody></table></div>` : '<p class="ch-empty">Nothing yet.</p>'}`;
      on("conv", (id) => { session.open(id); show("chat"); });
      main.querySelectorAll("[data-card-open]").forEach((b) => (b.onclick = () => {
        const c = h.cards.find((x) => x.id === b.dataset.cardOpen);
        const d = openDialog(CARD_TITLE[c.kind], cardHtml(c, ctx), { wide: true, cancelLabel: "Close", onClose: () => { if (ctx.workspaceOpen()) reload(); } });
        d.root.classList.add("co-root");
        wireCards(d.root, [c], { ...ctx, onCard: () => d.close(), openRef: (r) => { d.close(); ctx.openRef(r); }, openWorkspace: (s) => { d.close(); ctx.openWorkspace(s); } });
      }));
    },

    async saved(_arg, live) {
      const r = await api.saved();
      if (!live()) return;
      main.innerHTML = `<h2>Saved Lessons</h2><p class="jr-muted">Answers you kept. They stay until you remove them here or delete their conversation.</p>
        ${r.messages.length ? r.messages.map((m) => `<article class="co-card"><header><b>${esc(m.conversation.title)}</b><span class="jr-muted">${esc(fmtDate(m.created_at))}</span></header><div class="b"><div class="jr-md">${answerHtml(m.text, m.data.refs)}</div>${m.cards.map((c) => cardHtml(c, ctx)).join("")}<div class="ch-btns"><button type="button" class="jr-ibtn" data-conv="${esc(m.conversation.id)}">Open the conversation</button><button type="button" class="jr-ibtn" data-unsave="${esc(m.id)}">Remove</button><span class="co-hint">AI-generated</span></div></div></article>`).join("") : '<p class="ch-empty">Nothing saved. Use “Save” under an answer.</p>'}`;
      on("conv", (id) => { session.open(id); show("chat"); });
      on("unsave", async (id) => { const m = await api.saveMessage(id, false); session.replaceMessage(m); show("saved"); });
      wireCards(main, r.messages.flatMap((m) => m.cards), ctx); wireRefs();
    },
  };
}
