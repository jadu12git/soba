// The full Academy workspace: Overview, Learning path, Courses, SOBA Labs, Assessments, Skill
// mastery, Review, Achievements and Glossary, plus the lesson player, labs and onboarding.
// It opens over the chart without touching it: the market keeps running and positions stay open.

import { realTime } from "../format.js";
import { openLesson } from "./lesson.js";
import { openLab, labsListHtml } from "./labs.js";
import { CAP_ICON } from "./panel.js";
import { questionInputs, resultHtml, toastEvents, renderQuestion } from "./items.js";
import { esc, md, SECTIONS, levelProgress, statusHtml, bandHtml, pct, plural, byLetter } from "./model.js";

/** opts: { api, LC, onClose() } */
export function createAcademyWorkspace(opts) {
  const { api } = opts;
  let root = null, section = "overview", sub = null, before = null;

  function build() {
    root = document.createElement("div");
    root.className = "ac-ws";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Trading Academy");
    root.innerHTML = `<header class="ac-ws-head"><h1>${CAP_ICON} Trading Academy</h1><span class="ac-pill sim">Educational simulation</span><span class="grow"></span>
        <span class="jr-small jr-muted">The market keeps running while you learn.</span><button type="button" class="jr-ibtn close" aria-label="Close the Academy">Close ✕</button></header>
      <div class="ac-ws-main"><nav class="ac-nav" aria-label="Academy sections">${SECTIONS.map((s) => `<button type="button" data-s="${s.id}">${esc(s.label)}</button>`).join("")}</nav>
      <main class="ac-page" tabindex="-1"></main></div>`;
    document.body.appendChild(root);
    root.querySelector(".close").onclick = close;
    root.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => show(b.dataset.s)));
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !document.querySelector(".jr-dlg-back")) { e.preventDefault(); close(); }
    });
  }

  const page = () => root.querySelector(".ac-page");

  function open(sec = "overview", arg = null) {
    before ??= document.activeElement;
    if (!root) build();
    root.hidden = false;
    show(sec, arg);
  }

  function close() {
    sub?.destroy?.(); sub = null;
    if (root) root.hidden = true;
    before?.focus?.(); before = null;
    opts.onClose?.();
  }

  async function show(sec, arg = null) {
    sub?.destroy?.(); sub = null;
    section = sec;
    const navSec = { lesson: "courses", lab: "labs", onboarding: "overview", assessment: "assessments" }[sec] ?? sec;
    root.querySelectorAll("[data-s]").forEach((b) => (b.dataset.s === navSec ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    const el = page();
    el.scrollTop = 0;
    const ctx = {
      api, LC: opts.LC,
      back: () => show(navSec === "courses" ? "courses" : navSec),
      openGlossary: (id) => show("glossary", id),
      openLesson: (id) => show("lesson", id),
      openLab: (id) => show("lab", id),
      onProgress: () => api.invalidate(),
    };
    try {
      if (sec === "lesson") sub = await openLesson(el, arg, ctx);
      else if (sec === "lab") sub = await openLab(el, arg, ctx);
      else if (sec === "assessment") await assessment(el, arg);
      else await (PAGES[sec] ?? PAGES.overview)(el, arg);
    } catch (e) {
      el.innerHTML = `<p role="alert">Couldn't load this page: ${esc(e.message)}</p>`;
    }
    if (sec !== "lesson") el.focus({ preventScroll: true });
  }

  const lessonCard = (l) => `<button type="button" class="ac-cardbtn" data-l="${esc(l.id)}"${l.status === "planned" ? ' aria-disabled="true"' : ""}>
    <span class="ac-row"><span class="t grow">${esc(l.title)}</span>${l.status === "planned" ? '<span class="ac-pill planned">Planned</span>' : statusHtml(l.progress?.status ?? "not_started")}</span>
    <span class="d">${esc(l.description ?? l.summary ?? "")}</span>
    <span class="jr-small jr-muted">${l.status === "planned" ? "Not written yet" : `${esc(l.difficulty)} · ≈ ${l.minutes} min${l.progress?.score != null && l.progress.status !== "not_started" ? ` · score ${l.progress.score}%` : ""}`}</span></button>`;

  function wireLessons(el) {
    el.querySelectorAll("[data-l]").forEach((b) => { if (b.getAttribute("aria-disabled") !== "true") b.onclick = () => show("lesson", b.dataset.l); });
  }

  // ------------------------------------------------------------------------- pages
  const PAGES = {
    async overview(el) {
      const [h, cur] = await Promise.all([api.home(), api.curriculum()]);
      if (!h.profile.onboarded) return PAGES.onboarding(el);
      const lp = levelProgress(h.level, h.xp);
      const recs = h.recommendations ?? [];
      el.innerHTML = `<h2>Overview</h2>
        <div class="ac-grid">
          <div class="jr-card"><h3>Level</h3><b style="font-size:calc(18px*var(--fs,1))">${esc(h.level.current.title)}</b><p class="jr-small jr-muted" style="margin:2px 0">${h.xp} XP · ${esc(lp.text)}</p><div class="ac-bar"><i style="width:${lp.pct}%"></i></div><p class="jr-small jr-muted">${esc(h.level.current.description)}</p></div>
          <div class="jr-card"><h3>Progress</h3><b style="font-size:calc(18px*var(--fs,1))">${h.progress.completed} / ${h.progress.published}</b> <span class="jr-muted">published lessons</span><div class="ac-bar ok"><i style="width:${h.progress.pct}%"></i></div><p class="jr-small jr-muted">${cur.counts?.planned_lessons ?? ""} more lessons are planned and labelled as such.</p></div>
          <div class="jr-card"><h3>Learning days</h3>${h.streak.enabled ? `<b style="font-size:calc(18px*var(--fs,1))">${plural(h.streak.current, "day")}</b> <span class="jr-muted">in a row (best ${h.streak.longest})</span><p class="jr-small jr-muted">${esc(h.streak.note)}</p>` : '<p class="jr-small jr-muted">Streaks are turned off.</p>'}</div>
        </div>
        <h3>Continue</h3><div class="ac-grid">${[h.current, h.next].filter(Boolean).map(lessonCard).join("") || '<p class="jr-muted">You have completed your path. Explore the courses or the labs.</p>'}</div>
        <h3>Recommended for you</h3>${recs.length ? `<div class="ac-list">${recs.slice(0, 4).map((r) => `<div class="ac-rec"><b>${esc(r.target?.title ?? r.target_id)}</b><span class="why">${esc(r.explanation)}</span><div class="ac-btns"><button type="button" class="jr-ibtn ro" data-k="${esc(r.target_kind)}" data-id="${esc(r.target_id)}" data-r="${esc(r.id)}">Open</button><button type="button" class="jr-ibtn rs" data-r="${esc(r.id)}" data-st="saved">Save for later</button><button type="button" class="jr-ibtn rs" data-r="${esc(r.id)}" data-st="dismissed">Dismiss</button></div></div>`).join("")}</div>` : '<p class="jr-muted jr-small">No recommendations right now. They appear when your answers or your own journal tags show a pattern, with the evidence shown.</p>'}
        <h3>Settings</h3><div class="jr-card ac-row">
          <label class="ac-row"><input type="checkbox" class="pf" data-k="recommendations"${h.profile.prefs.recommendations ? " checked" : ""}> Personalised recommendations</label>
          <label class="ac-row"><input type="checkbox" class="pf" data-k="streaks"${h.profile.prefs.streaks ? " checked" : ""}> Show learning streaks</label>
          <label class="ac-row"><input type="checkbox" class="pf" data-k="contextual"${h.profile.prefs.contextual ? " checked" : ""}> “Learn about this” links in the app</label>
          <label class="ac-row">Time zone <input type="text" class="tz" value="${esc(h.profile.timezone)}" size="18" aria-label="Time zone"></label>
          <button type="button" class="jr-ibtn onb">Change learning path</button><span class="jr-small pfm" aria-live="polite"></span></div>
        <p class="jr-small jr-muted">Content version ${esc(h.content_version)}. Lessons are self-reviewed against SOBA's code; a human content review is pending.</p>`;
      wireLessons(el);
      el.querySelectorAll(".ro").forEach((b) => (b.onclick = async () => { api.setRecommendation(b.dataset.r, "accepted").catch(() => {}); show(b.dataset.k === "lesson" ? "lesson" : b.dataset.k === "lab" ? "lab" : "review", b.dataset.id); }));
      el.querySelectorAll(".rs").forEach((b) => (b.onclick = async () => { await api.setRecommendation(b.dataset.r, b.dataset.st); show("overview"); }));
      el.querySelectorAll(".pf").forEach((c) => (c.onchange = async () => { await api.prefs({ [c.dataset.k]: c.checked }); el.querySelector(".pfm").textContent = "Saved."; }));
      el.querySelector(".tz").onchange = async (e) => { try { await api.prefs({ timezone: e.target.value.trim() }); el.querySelector(".pfm").textContent = "Saved."; } catch (x) { el.querySelector(".pfm").textContent = x.message; } };
      el.querySelector(".onb").onclick = () => show("onboarding");
    },

    async onboarding(el) {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
      const q = (k, label, opts2) => `<fieldset><legend>${esc(label)}</legend><div class="opts">${opts2.map(([v, l]) => `<label><input type="radio" name="${k}" value="${v}"> ${esc(l)}</label>`).join("")}</div></fieldset>`;
      el.innerHTML = `<div class="ac-onb"><h2>Welcome to the Trading Academy</h2>
        <p>Learn how markets, charts, orders and risk work, practise on simulated charts, and use labs with a separate practice account. This is optional: you can skip it, and nothing is ever locked.</p>
        ${q("experience", "How much trading experience do you have?", [["none", "None"], ["some", "Some"], ["experienced", "A lot"]])}
        ${q("candles", "Can you read candlestick charts?", [["none", "Not yet"], ["basic", "A little"], ["good", "Yes"]])}
        ${q("orders", "Do you know market, limit and stop orders?", [["none", "Not yet"], ["basic", "A little"], ["good", "Yes"]])}
        ${q("risk", "Do you size positions from a stop loss?", [["none", "Not yet"], ["basic", "Sometimes"], ["good", "Always"]])}
        <fieldset><legend>What do you want to work on? (optional)</legend><div class="opts">${[["basics", "Basics"], ["charts", "Charts"], ["execution", "Orders"], ["risk", "Risk"], ["discipline", "Discipline"], ["statistics", "Statistics"]].map(([v, l]) => `<label><input type="checkbox" name="goals" value="${v}"> ${l}</label>`).join("")}</div></fieldset>
        <p class="jr-small jr-muted">Your answers only order the suggested lessons. They never count as knowledge or mastery. Experienced? Take the diagnostic check to find gaps.</p>
        <div class="ac-btns"><button type="button" class="jr-btn go">Start learning</button><button type="button" class="jr-ibtn diag">Take the diagnostic check</button><button type="button" class="jr-ibtn skip">Skip for now</button></div><p class="err" role="alert"></p></div>`;
      const read = () => {
        const v = (k) => el.querySelector(`input[name=${k}]:checked`)?.value;
        const body = { timezone: tz, goals: [...el.querySelectorAll("input[name=goals]:checked")].map((i) => i.value) };
        for (const k of ["experience", "candles", "orders", "risk"]) if (v(k)) body[k] = v(k);
        return body;
      };
      el.querySelector(".go").onclick = async () => { try { await api.onboard(read()); api.invalidate(); show("overview"); } catch (e) { el.querySelector(".err").textContent = e.message; } };
      el.querySelector(".diag").onclick = async () => { try { await api.onboard({ ...read(), path: "experienced" }); show("assessment", "diagnostic"); } catch (e) { el.querySelector(".err").textContent = e.message; } };
      el.querySelector(".skip").onclick = async () => { await api.onboard({ skip: true }); show("courses"); };
    },

    async path(el) {
      const [cur, h] = await Promise.all([api.curriculum(true), api.home()]);
      const pathIds = cur.paths?.[h.profile.path] ?? [];
      const byId = Object.fromEntries(cur.modules.flatMap((m) => m.lessons).map((l) => [l.id, l]));
      const firstOpen = pathIds.find((id) => byId[id]?.progress?.status !== "completed");
      el.innerHTML = `<h2>Learning path</h2><p class="jr-muted">Path: <b>${esc(h.profile.path)}</b>. A suggested order, not a lock: open any lesson at any time.</p>
        <ol class="ac-path">${pathIds.map((id) => byId[id]).filter(Boolean).map((l) => `<li class="${l.progress?.status === "completed" ? "done" : l.id === firstOpen ? "now" : ""}"><button type="button" class="ac-item" data-l="${esc(l.id)}"><span class="grow"><span class="t">${esc(l.title)}</span><br><span class="m">${esc(l.module)} · ≈ ${l.minutes} min</span></span>${statusHtml(l.progress?.status ?? "not_started")}</button></li>`).join("")}</ol>`;
      wireLessons(el);
    },

    async courses(el) {
      const cur = await api.curriculum(true);
      el.innerHTML = `<h2>Courses</h2><p class="jr-muted">${cur.modules.length} modules. Published lessons can be taken in any order; planned ones are listed so you can see what's coming.</p>
        ${cur.modules.map((m) => `<section class="ac-module"><header><h3>${m.number}. ${esc(m.title)}</h3>${m.status !== "published" ? `<span class="ac-pill ${m.status === "draft" ? "draft" : "planned"}">${esc(m.status)}</span>` : ""}${m.completed ? '<span class="ac-status completed">✓ module completed</span>' : ""}</header>
          <p class="jr-small jr-muted" style="margin:0 0 8px">${esc(m.description)}</p>
          <div class="ac-grid">${[...m.lessons, ...(m.planned ?? []).map((p) => ({ ...p, status: "planned" }))].map(lessonCard).join("")}</div></section>`).join("")}`;
      wireLessons(el);
    },

    async labs(el) {
      const [cur, s] = await Promise.all([api.curriculum(), api.labSessions()]);
      el.innerHTML = `<h2>SOBA Labs</h2><p class="jr-muted">Practice environments. Trading labs use a <b>separate lab account</b> on a private simulated market that only moves when you advance it. Your practice account, journal and analytics are never affected.</p>${labsListHtml(cur.labs, s.sessions)}`;
      el.querySelectorAll(".lab").forEach((b) => { if (b.getAttribute("aria-disabled") !== "true") b.onclick = () => show("lab", b.dataset.lab); });
    },

    async assessments(el) {
      const cur = await api.curriculum(true);
      const mods = cur.modules.filter((m) => m.assessment);
      el.innerHTML = `<h2>Assessments</h2><p class="jr-muted">Checks are graded on the server. Answers and explanations appear only after you submit.</p>
        <div class="ac-grid"><button type="button" class="ac-cardbtn as" data-k="diagnostic"><span class="t">Diagnostic check</span><span class="d">15 questions across the basics. Suggests where to start; it never locks anything.</span></button>
        ${mods.map((m) => `<button type="button" class="ac-cardbtn as" data-k="${esc(m.id)}"><span class="ac-row"><span class="t grow">${esc(m.assessment.title)}</span>${m.assessment_passed ? '<span class="ac-status completed">✓ passed</span>' : ""}</span><span class="d">${esc(m.title)} · ${m.assessment.questions} questions · pass mark ${m.assessment.pass_pct}%</span></button>`).join("")}</div>`;
      el.querySelectorAll(".as").forEach((b) => (b.onclick = () => show("assessment", b.dataset.k)));
    },

    async mastery(el) {
      const m = await api.mastery();
      el.innerHTML = `<h2>Skill mastery</h2><p class="jr-muted">${esc(m.method)}</p>
        <div class="jr-card">${m.skills.map((s) => `<div class="ac-skill"><div><b>${esc(s.title)}</b><br><span class="jr-small jr-muted">${plural(s.items, "item")} · ${plural(s.attempts ?? 0, "attempt")}${s.review_due ? ` · ${s.review_due} due for review` : ""}</span></div>
          <div>${s.estimate != null ? `<div class="ac-bar ok" role="progressbar" aria-label="${esc(s.title)}" aria-valuenow="${Math.round(s.estimate)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${s.estimate}%"></i></div><span class="jr-small">${pct(s.estimate)}</span>` : `<span class="jr-small jr-muted">${s.provisional != null ? `provisional ${pct(s.provisional)} from ${plural(s.items, "item")}` : "no graded evidence yet"}</span>`}</div>
          <div>${bandHtml(s.band)}</div></div>`).join("")}</div>
        <p class="jr-small jr-muted">Mastery comes only from graded answers, exercises and lab tasks. Profits and losses never count.</p>`;
    },

    async review(el) {
      const r = await api.review();
      el.innerHTML = `<h2>Review</h2><p class="jr-muted">${esc(r.method)}</p>
        <h3>Due now (${r.due.length})</h3><div class="due"></div>
        <h3>Recently missed</h3>${r.missed.length ? `<ul class="ac-list">${r.missed.map((m) => `<li><button type="button" class="ac-item" data-l="${esc(m.ref.split("/")[0])}"><span class="grow"><span class="t">${esc(m.lesson_title ?? "")}</span><br><span class="m">${esc(m.prompt.slice(0, 90))}</span></span></button></li>`).join("")}</ul>` : '<p class="jr-muted jr-small">Nothing missed recently.</p>'}
        <h3>Saved terms</h3>${r.saved_terms.length ? r.saved_terms.map((g) => `<button type="button" class="jr-chip gl" data-g="${esc(g.id)}">${esc(g.term)}</button>`).join(" ") : '<p class="jr-muted jr-small">Save glossary terms to see them here.</p>'}`;
      const box = el.querySelector(".due");
      if (!r.due.length) box.innerHTML = '<p class="jr-muted jr-small">Nothing is due. Come back later or practise any lesson.</p>';
      for (const q of r.due.slice(0, 10)) {
        const d = document.createElement("div");
        d.style.marginBottom = "10px";
        box.appendChild(d);
        renderQuestion(d, q, null, { api, context: "review", toast: toastEvents, openGlossary: (id) => show("glossary", id) });
      }
      wireLessons(el);
      el.querySelectorAll(".gl").forEach((b) => (b.onclick = () => show("glossary", b.dataset.g)));
    },

    async achievements(el) {
      const [a, xp] = await Promise.all([api.achievements(), api.xp()]);
      el.innerHTML = `<h2>Achievements</h2><p class="jr-muted">Earned for learning milestones, never for profits.</p>
        <div class="ac-grid">${a.achievements.map((x) => `<div class="ac-ach${x.met ? " earned" : ""}"><span class="i" aria-hidden="true">${x.met ? "★" : "☆"}</span><div><b>${esc(x.title)}</b><span class="sr">${x.met ? " (earned)" : " (not yet)"}</span><br><span class="jr-small jr-muted">${esc(x.description)}</span><div class="ac-bar" aria-hidden="true"><i style="width:${Math.min(100, (x.progress / Math.max(1, x.target)) * 100)}%"></i></div><span class="jr-small">${x.progress} / ${x.target}</span></div></div>`).join("")}</div>
        <h3>Certificates</h3>${a.certificates.length ? a.certificates.map((c) => `<div class="jr-card"><b>${esc(c.title)}</b><p class="jr-small jr-muted">${esc(c.statement ?? "")} Issued ${new Date(c.issued_at).toLocaleDateString()}. Code ${esc(c.code ?? c.id)}.</p></div>`).join("") : '<p class="jr-small jr-muted">A SOBA educational certificate is issued when every published lesson of a module is completed and its check is passed. It is not a professional qualification.</p>'}
        <h3>XP history</h3><table class="ac-trades"><tbody>${xp.history.slice(0, 30).map((h) => `<tr><td style="text-align:left">${realTime(h.created_at)}</td><td>+${h.amount}</td><td style="text-align:left">${esc(h.reason)}</td></tr>`).join("")}</tbody></table>`;
    },

    async glossary(el, focus) {
      const g = await api.glossary();
      const groups = byLetter(g.items);
      el.innerHTML = `<h2>Glossary</h2><input type="search" class="gs" placeholder="Search terms" aria-label="Search the glossary" style="width:min(420px,100%)">
        <nav class="ac-letters" aria-label="Letters">${[...groups.keys()].map((k) => `<a href="#acg-${k}">${k}</a>`).join("")}</nav><dl class="ac-gloss"></dl>`;
      const dl = el.querySelector(".ac-gloss");
      const draw = (items) => {
        dl.innerHTML = items.map((x) => `<dt id="acg-item-${esc(x.id)}">${esc(x.term)} <button type="button" class="ac-link bm" data-id="${esc(x.id)}" aria-label="Save ${esc(x.term)}">☆</button></dt><dd>${md(x.short)}${x.detail ? md(x.detail) : ""}${x.formula ? `<p><code>${esc(x.formula)}</code></p>` : ""}${x.example ? `<p class="jr-small"><b>Example:</b> ${esc(x.example)}</p>` : ""}${x.limitations ? `<p class="jr-small jr-muted">Limits: ${esc(x.limitations)}</p>` : ""}
          ${(x.related ?? []).length ? `<p class="jr-small">Related: ${x.related.map((r) => `<button type="button" class="ac-link rel" data-g="${esc(r.id)}">${esc(r.term)}</button>`).join(", ")}</p>` : ""}${(x.lessons ?? []).filter((l) => l.published).length ? `<p class="jr-small">Lessons: ${x.lessons.filter((l) => l.published).map((l) => `<button type="button" class="ac-link" data-l="${esc(l.id)}">${esc(l.title)}</button>`).join(", ")}</p>` : ""}</dd>`).join("");
        let letter = "";
        for (const x of items) { const k = x.term[0].toUpperCase(); if (k !== letter) { letter = k; dl.querySelector(`#acg-item-${CSS.escape(x.id)}`).insertAdjacentHTML("beforebegin", `<span id="acg-${k}"></span>`); } }
        dl.querySelectorAll(".rel").forEach((b) => (b.onclick = () => dl.querySelector(`#acg-item-${CSS.escape(b.dataset.g)}`)?.scrollIntoView({ block: "start" })));
        dl.querySelectorAll(".bm").forEach((b) => (b.onclick = async () => { await api.bookmark("glossary", b.dataset.id, true); b.textContent = "★"; }));
        wireLessons(dl);
      };
      draw(g.items);
      el.querySelector(".gs").oninput = (e) => { const q = e.target.value.trim().toLowerCase(); draw(g.items.filter((x) => !q || x.term.toLowerCase().includes(q) || x.short.toLowerCase().includes(q))); };
      if (focus) setTimeout(() => el.querySelector(`#acg-item-${CSS.escape(focus)}`)?.scrollIntoView({ block: "start" }), 0);
    },
  };

  async function assessment(el, kind) {
    const a = await api.startAssessment(kind);
    const forms = a.questions.map((q) => ({ q, inp: questionInputs(q) }));
    el.innerHTML = `<div class="ac-lesson"><button type="button" class="jr-ibtn back">← Assessments</button><h2 style="margin-top:8px">${esc(a.title)}</h2>
      <p class="jr-muted">${a.questions.length} questions${a.pass_pct ? ` · pass mark ${a.pass_pct}%` : ""}. No hints; answers and explanations appear after you submit. Unanswered questions count as wrong.</p>
      ${forms.map(({ q }, i) => `<div class="ac-q" data-i="${i}" style="margin-bottom:10px"><div class="kind">Question ${i + 1}</div><div class="prompt">${md(q.prompt)}</div>${forms[i].inp.html}<div class="res"></div></div>`).join("")}
      <div class="ac-actions"><button type="button" class="jr-btn sub">Submit answers</button><span class="err" role="alert"></span></div><div class="sum" aria-live="polite"></div></div>`;
    forms.forEach((f, i) => f.inp.wire(el.querySelector(`[data-i="${i}"]`)));
    el.querySelector(".back").onclick = () => show("assessments");
    el.querySelector(".sub").onclick = async () => {
      const answers = {};
      forms.forEach((f, i) => {
        const v = f.inp.read(el.querySelector(`[data-i="${i}"]`));
        if (v != null && !(Array.isArray(v) && !v.length) && v !== "" && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)) answers[f.q.ref] = v;
      });
      try {
        const r = await api.submitAssessment(a.attempt_id, answers);
        r.results.forEach((x, i) => { el.querySelector(`[data-i="${i}"] .res`).innerHTML = resultHtml(x); });
        el.querySelector(".sub").hidden = true;
        el.querySelector(".sum").innerHTML = `<div class="ac-result ${r.passed ? "ok" : "no"}"><b>Score ${r.score}%</b> ${kind === "diagnostic" ? "" : r.passed ? "· ✓ passed" : "· not passed yet (you can retake it any time)"}
          ${r.suggested_start?.length ? `<p>Suggested lessons for your weaker areas:</p><div class="ac-btns">${r.suggested_start.map((l) => `<button type="button" class="jr-ibtn" data-l="${esc(l.id)}">${esc(l.title)}</button>`).join("")}</div>` : ""}</div>`;
        wireLessons(el.querySelector(".sum"));
        toastEvents(r.events);
        el.querySelector(".sum").scrollIntoView({ block: "center" });
      } catch (e) { el.querySelector(".err").textContent = e.message; }
    };
  }

  return {
    open,
    close,
    get isOpen() { return !!root && !root.hidden; },
    get section() { return section; },
    refresh() { if (root && !root.hidden && !["lesson", "lab", "assessment"].includes(section)) show(section); },
  };
}
