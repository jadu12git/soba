// The full Trading Challenges workspace: Discover, one challenge's rules and preparation, My
// Challenges, an attempt's dashboard and report, Custom Challenges with the builder, History and
// Achievements. It opens over the page like the journal's and the Academy's workspaces; the chart
// and the market keep running underneath and are never rebuilt.

import { openDialog } from "../journal/ui.js";
import { TROPHY } from "./styles.js";
import {
  COMPLETION, SECTIONS, SIZE_BANDS, TIME_BANDS, emptyFilters, esc, estimate, filterCatalog, isOpen, plural, primaryAction, realDate, recommend, usd,
  duration, fmtSignedMoney,
} from "./model.js";
import { attemptRow, cardHtml, objectivesHtml, ruleHtml, statusHtml } from "./views.js";
import { createAttemptPage } from "./attempt.js";
import { createReportPage } from "./report.js";
import { createBuilder } from "./builder.js";

const cap = (s) => String(s ?? "").replace(/^./, (c) => c.toUpperCase()).replaceAll("_", " ");
const lines = (v) => [v].flat().map(esc).join("<br>");
const opt = (rows, sel, blank) => `<option value="">${esc(blank)}</option>` + rows.map(([v, l]) => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(l)}</option>`).join("");

export function createWorkspace(ctx) {
  const root = document.createElement("div");
  root.className = "ch-ws";
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Trading Challenges");
  root.innerHTML = `<div class="jr-ws-top"><h1>${TROPHY}Trading Challenges</h1><span class="jr-pill sim">Virtual money, simulated markets</span><span class="grow"></span>
      <button type="button" class="jr-ibtn prefs">Notifications</button><button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Trading Challenges sections">${SECTIONS.map(([id, l]) => `<button type="button" data-sec="${id}">${esc(l)}</button>`).join("")}</nav>
      <main class="jr-ws-content" tabindex="-1"></main></div>`;
  document.body.appendChild(root);
  const main = root.querySelector("main");
  let section = "discover", page = null, before = null, filters = emptyFilters(), showing = 0, lessonNames = null;
  const { api } = ctx;

  root.querySelector(".close").onclick = () => close();
  root.querySelector(".prefs").onclick = () => prefsDialog();
  root.querySelectorAll("[data-sec]").forEach((b) => (b.onclick = () => show(b.dataset.sec)));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back")) { e.preventDefault(); close(); }
    if (e.key === "Tab") {       // keep the focus inside, like the other full workspaces' dialogs
      const f = [...root.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });

  function open(sec = "discover", arg = null) {
    if (root.hidden) before = document.activeElement;
    root.hidden = false;
    show(sec, arg);
  }
  function close() {
    page?.destroy?.(); page = null;
    root.hidden = true;
    ctx.onClose?.();
    before?.focus?.();
  }

  async function lessons() {
    if (!lessonNames) {
      try { lessonNames = Object.fromEntries((await ctx.curriculum()).modules.flatMap((m) => m.lessons).map((l) => [l.id, l.title])); } catch { lessonNames = {}; }
    }
    return lessonNames;
  }

  const NAV = { challenge: "discover", attempt: "mine", builder: "custom" };
  async function show(sec, arg = null) {
    page?.destroy?.(); page = null;
    section = sec;
    const nav = NAV[sec] ?? sec, my = ++showing;
    root.querySelectorAll("[data-sec]").forEach((b) => { if (b.dataset.sec === nav) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    main.innerHTML = '<p class="ch-empty">Loading…</p>';
    main.scrollTop = 0;
    main.focus({ preventScroll: true });
    try { await PAGES[sec](arg, () => my === showing && !root.hidden); }
    catch (e) {
      if (my !== showing) return;
      main.innerHTML = `<p class="jr-warn">${esc(e.message)}</p><div class="ch-btns"><button type="button" class="jr-ibtn again">Try again</button></div>`;
      main.querySelector(".again").onclick = () => show(sec, arg);
    }
  }

  function wire(el = main) {
    el.querySelectorAll("[data-detail]").forEach((b) => (b.onclick = () => show("challenge", b.dataset.detail)));
    el.querySelectorAll("[data-attempt]").forEach((b) => (b.onclick = () => show("attempt", b.dataset.attempt)));
    el.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => show(b.dataset.go, b.dataset.arg || null)));
    el.querySelectorAll("[data-lesson]").forEach((b) => (b.onclick = () => ctx.openAcademy("lesson", b.dataset.lesson)));
    el.querySelectorAll("[data-lab]").forEach((b) => (b.onclick = () => ctx.openAcademy("lab", b.dataset.lab)));
  }

  function openAttemptHtml(a) {
    const act = primaryAction(a);
    return `<div class="jr-card"><div class="ch-row"><b class="grow" style="font-size:calc(15px*var(--fs,1))">${esc(a.name)}</b>${statusHtml(a.status)}</div>
      <p class="jr-muted">Attempt ${a.number}${a.phases > 1 ? `, phase ${a.phase} of ${a.phases}` : ""}. Started from ${esc(usd(a.initial))} of virtual money.</p>
      <div class="ch-btns" style="margin-top:8px">${act ? `<button type="button" class="jr-btn" data-act="${esc(act.act)}" data-id="${esc(a.id)}">${esc(act.label)}</button>` : ""}<button type="button" class="jr-ibtn" data-attempt="${esc(a.id)}">Rules and progress</button></div></div>`;
  }
  function wireActs(el = main) {
    el.querySelectorAll("[data-act]").forEach((b) => (b.onclick = async () => {
      const a = ctx.accounts.open.find((x) => x.id === b.dataset.id);
      if (!a) return show("mine");
      b.disabled = true;
      const ok = await ctx.act(a, b.dataset.act);
      b.disabled = false;
      if (ok && ["open", "resume", "begin"].includes(b.dataset.act)) close(); else if (ok) show("attempt", a.id);
    }));
  }

  const PAGES = {
    // ----------------------------------------------------------------------------- Discover
    async discover(arg, live) {
      if (arg && typeof arg === "object") filters = { ...emptyFilters(), ...arg };
      const [cat, stats, names, hist] = await Promise.all([api.catalog(), api.statistics(), lessons(), api.history({ limit: 5 }), ctx.accounts.refresh()]);
      if (!live()) return;
      const skills = [...new Set(cat.challenges.flatMap((c) => c.skills))].sort();
      const open = ctx.accounts.open;
      main.innerHTML = `<h2>Discover</h2>
        <p class="jr-muted">Practise under clear rules on a separate virtual account with its own simulated market. The evaluations are generic training examples with SOBA's own numbers. They aren't any real firm's rules, and passing gives no funded account.</p>
        ${open.length ? `<h3 class="sec">In progress</h3><div class="jr-ws-cols">${open.map(openAttemptHtml).join("")}</div>` : ""}
        <div class="rec"><h3 class="sec">Recommended for you</h3><div class="ch-grid" style="margin-top:8px">${recommend(cat.challenges).map((c) => cardHtml(c, { why: c.why, lessons: names })).join("")}</div></div>
        <div class="jr-ws-cols"><div class="jr-card"><h3>Your numbers</h3>${statsHtml(stats)}</div>
          <div class="jr-card"><h3>Recently finished</h3>${hist.attempts.length ? hist.attempts.map(attemptRow).join("") : '<p class="jr-muted">No finished attempts yet.</p>'}</div>
          <div class="jr-card"><h3>Make your own</h3><p>Choose the account, market, limits and objectives yourself. The same rule engine enforces them.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-go="builder">Create Custom Challenge</button></div></div></div>
        <h3 class="sec" id="ch-all">All challenges</h3>
        <form class="ch-filters" role="search" aria-label="Find a challenge">
          <label class="q">Search<input type="search" name="q" value="${esc(filters.q)}" placeholder="Name, rule or instrument"></label>
          <label>Category<select name="category">${opt(Object.entries(cat.categories).filter(([k]) => k !== "custom"), filters.category, "All")}</select></label>
          <label>Difficulty<select name="difficulty">${opt(cat.difficulties.map((d) => [d, cap(d)]), filters.difficulty, "All")}</select></label>
          <label>Account size<select name="size">${opt(SIZE_BANDS, filters.size, "Any")}</select></label>
          <label>Time needed<select name="time">${opt(TIME_BANDS, filters.time, "Any")}</select></label>
          <label>Market<select name="environment">${opt(Object.entries(cat.environments).map(([k]) => [k, cap(k)]), filters.environment, "Any")}</select></label>
          <label>Skill<select name="skill">${opt(skills.map((s) => [s, cap(s)]), filters.skill, "Any")}</select></label>
          <label>Your progress<select name="state">${opt(Object.entries(COMPLETION), filters.state, "Any")}</select></label>
          <button type="reset" class="jr-ibtn">Clear</button></form>
        <p class="jr-small jr-muted count" role="status"></p><div class="results"></div>`;
      const form = main.querySelector("form"), results = main.querySelector(".results");
      const draw = () => {
        const list = filterCatalog(cat.challenges, filters);
        main.querySelector(".count").textContent = `${plural(list.length, "challenge")} of ${cat.challenges.length}`;
        results.innerHTML = list.length ? ["beginner", "intermediate", "advanced"].map((lv) => { const l = list.filter((c) => c.difficulty === lv); return l.length ? `<h3 class="sec" style="margin:12px 0 8px">${cap(lv)}</h3><div class="ch-grid">${l.map((c) => cardHtml(c, { lessons: names })).join("")}</div>` : ""; }).join("") : '<p class="ch-empty">Nothing matches these filters.</p>';
        wire(results);
      };
      form.addEventListener("input", () => { for (const el of form.elements) if (el.name) filters[el.name] = el.value; draw(); });
      form.addEventListener("submit", (e) => e.preventDefault());
      form.addEventListener("reset", () => { filters = emptyFilters(); setTimeout(draw); });
      draw(); wire(); wireActs();
      if (arg && typeof arg === "object") main.querySelector("#ch-all").scrollIntoView();
    },

    // ------------------------------------------------------------------- one challenge's rules
    async challenge(id, live) {
      const [d, names] = await Promise.all([api.detail(id), lessons(), ctx.accounts.refresh()]);
      if (!live()) return;
      const running = d.attempts.find(isOpen);
      const c = d.clock;
      main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="${d.official ? "discover" : "custom"}">← ${d.official ? "All challenges" : "Custom challenges"}</button></div>
        <div class="ch-row"><h2 class="grow">${esc(d.name)}</h2><span class="ch-tag">${esc(d.category_name)}</span><span class="ch-tag lv">${esc(cap(d.difficulty))}</span><span class="ch-tag">Version ${d.version}</span></div>
        <p>${esc(d.description)}</p>
        <div class="jr-ws-cols"><div class="jr-card"><h3>What you practise</h3><ul>${d.learning_objectives.map((o) => `<li>${esc(o)}</li>`).join("")}</ul></div>
          <div class="jr-card"><h3>How it runs</h3><dl class="ch-facts"><dt>Time</dt><dd>${esc(estimate(d.est_minutes))} of real time at the fastest speed</dd><dt>Speed</dt><dd>${esc(c.speed_text)}</dd><dt>Pausing</dt><dd>${esc(c.suspend_text)}</dd><dt>When you leave</dt><dd>${esc(c.offline_text)}</dd><dt>Sessions</dt><dd>${esc(c.session_text)}</dd>${c.max_real_days ? `<dt>Real-time limit</dt><dd>${plural(c.max_real_days, "day")} after starting</dd>` : ""}</dl></div>
          <div class="jr-card"><h3>How it ends</h3><dl class="ch-facts"><dt>Passed</dt><dd>${lines(d.completion_text)}</dd><dt>Failed</dt><dd>${lines(d.failure_text)}</dd><dt>Expired</dt><dd>${lines(d.expiry_text)}</dd><dt>Starting again</dt><dd>${lines(d.restart_text)}</dd></dl><p class="jr-small jr-muted" style="margin-top:6px">${esc(d.money_text)}</p></div></div>
        ${d.phase_list.map((p, i) => phaseHtml(p, i, d.phase_list.length)).join("")}
        ${d.plan ? planHtml(d.plan) : ""}
        <h3 class="sec">Prepare</h3><div class="jr-ws-cols">
          <div class="jr-card"><h3>Lessons</h3>${d.prerequisites.length ? `<p class="jr-muted">Recommended, not required.</p><ul>${d.prerequisites.map((p) => `<li><button type="button" class="ch-link" data-lesson="${esc(p)}">${esc(names[p] ?? p)}</button></li>`).join("")}</ul>` : '<p class="jr-muted">No lesson needed.</p>'}${d.labs.length ? `<h3 style="margin-top:10px">Labs</h3><ul>${d.labs.map((l) => `<li><button type="button" class="ch-link" data-lab="${esc(l)}">${esc(cap(l.replaceAll("-", " ")))}</button></li>`).join("")}</ul>` : ""}</div>
          <div class="jr-card"><h3>Before you start, check that you can</h3><ul>${prepList(d).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
          <div class="jr-card"><h3>Practise first</h3><p>Your personal practice account is separate. Nothing you do there counts here, and nothing here touches it. The challenge's market is new and unknown until it runs, so there is nothing to look up in advance.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn practice">Go to the practice account</button></div></div></div>
        <h3 class="sec">How your work is assessed</h3><div class="jr-card"><p>The assessment is separate from passing and from profit. Each part needs evidence; parts without it are left out.</p><ul>${d.scoring.map((s) => `<li>${esc(s.text)}: ${s.weight}%</li>`).join("")}</ul></div>
        <div class="jr-card ch-row"><p class="grow">${running ? "You already have an attempt in progress." : "Starting creates a new virtual account and a new market. You then press Begin when you're ready."}</p>
          ${d.official ? `<button type="button" class="jr-ibtn" data-go="builder" data-arg="${esc(d.id)}">Customize a private copy</button>` : ""}${running ? `<button type="button" class="jr-btn" data-attempt="${esc(running.id)}">Open attempt</button>` : '<button type="button" class="jr-btn start">Start…</button>'}</div>
        ${d.attempts.length ? `<h3 class="sec">Your attempts</h3><div class="jr-list" style="gap:4px">${d.attempts.map(attemptRow).join("")}</div>${compareHtml(d.attempts)}` : ""}`;
      wire(); wireCompare();
      main.querySelector(".start")?.addEventListener("click", () => startDialog(d));
      main.querySelector(".practice").onclick = async () => { close(); if (ctx.accounts.current()) await ctx.accounts.leave(); };
    },

    // --------------------------------------------------------------------------- My Challenges
    async mine(_arg, live) {
      const [hist] = await Promise.all([api.history({ limit: 10 }), ctx.accounts.refresh()]);
      if (!live()) return;
      const open = ctx.accounts.open;
      main.innerHTML = `<h2>My Challenges</h2>${open.length ? `<div class="jr-ws-cols">${open.map(openAttemptHtml).join("")}</div>` : '<div class="jr-card"><p>Nothing in progress. You can have up to three challenges open at the same time, each with its own account and market.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-go="discover">Discover challenges</button></div></div>'}
        <h3 class="sec">Finished recently</h3>${hist.attempts.length ? `<div class="jr-list">${hist.attempts.map(attemptRow).join("")}</div><button type="button" class="ch-link" data-go="history">All history</button>` : '<p class="jr-muted">None yet.</p>'}`;
      wire(); wireActs();
    },

    async attempt(arg, live) {
      const [id, at] = String(arg).split("#");
      const v = await api.attempt(id);
      if (!live()) return;
      ctx.accounts.put(v);
      const names = await lessons();
      if (!live()) return;
      const env = { ...ctx, main, wire, show, close, names, live };
      page = isOpen(v) ? createAttemptPage(env, v, at) : await createReportPage(env, v, at);
    },

    // ------------------------------------------------------------------------ Custom Challenges
    async custom(_arg, live) {
      const [mine, old] = await Promise.all([api.templates(), api.templates(true)]);
      if (!live()) return;
      const row = (t) => `<article class="ch-card"><div class="ch-row"><h4 class="grow">${esc(t.name)}</h4><span class="ch-tag">Version ${t.version}</span></div>
        <p class="jr-muted">${esc(usd(t.card.balance))}, ${esc(t.card.instruments.join(", "))}, ${plural(t.card.phases, "phase")}. ${plural(t.attempts, "attempt")}.</p>
        <ul>${(t.card.major_rules.length ? t.card.major_rules : ["No loss limit"]).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
        <div class="foot ch-btns">${t.archived ? `<button type="button" class="jr-ibtn" data-un="${esc(t.id)}">Restore</button>` : `<button type="button" class="jr-btn" data-detail="${esc(t.id)}">Rules and start</button><button type="button" class="jr-ibtn" data-edit="${esc(t.id)}">Edit</button><button type="button" class="jr-ibtn" data-ren="${esc(t.id)}">Rename</button><button type="button" class="jr-ibtn" data-dup="${esc(t.id)}">Duplicate</button><button type="button" class="jr-ibtn" data-arc="${esc(t.id)}">Archive</button>`}</div></article>`;
      main.innerHTML = `<div class="ch-row"><h2 class="grow">Custom Challenges</h2><button type="button" class="jr-btn" data-go="builder">Create Custom Challenge</button></div>
        <p class="jr-muted">Private to you. Editing one saves a new version; attempts keep the version they started with. Custom challenges are for training: they don't earn XP or achievements.</p>
        ${mine.length ? `<div class="ch-grid">${mine.map(row).join("")}</div>` : '<p class="ch-empty">No custom challenges yet. Start from scratch, or open an official challenge and choose "Customize a private copy".</p>'}
        ${old.length ? `<details><summary class="ch-link">Archived (${old.length})</summary><div class="ch-grid" style="margin-top:8px">${old.map(row).join("")}</div></details>` : ""}`;
      wire();
      const on = (attr, fn) => main.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = async () => { b.disabled = true; try { await fn(b.dataset[attr]); } catch (e) { ctx.say(e.message, "warn"); } b.disabled = false; }));
      on("edit", (id) => show("builder", `edit:${id}`));
      on("dup", async (id) => { await api.duplicateTemplate(id); show("custom"); });
      on("arc", async (id) => { await api.archiveTemplate(id, true); show("custom"); });
      on("un", async (id) => { await api.archiveTemplate(id, false); show("custom"); });
      on("ren", (id) => { const t = mine.find((x) => x.id === id); openDialog("Rename challenge", `<label class="f">Name<input name="n" maxlength="60" value="${esc(t.name)}"></label>`, { okLabel: "Rename", onOk: async (r) => { await api.renameTemplate(id, r.querySelector("[name=n]").value.trim()); show("custom"); } }); });
    },

    async builder(arg, live) {
      const editing = String(arg ?? "").startsWith("edit:") ? arg.slice(5) : null;
      const [b, t, cat] = await Promise.all([api.builder(editing ? "" : arg ?? ""), editing ? api.template(editing) : null, api.catalog()]);
      if (!live()) return;
      page = createBuilder({ ...ctx, main, show, live }, { ...b, config: t ? t.config : b.config }, { editing, base: editing ? "" : arg ?? "", official: cat.challenges });
    },

    // --------------------------------------------------------------------------------- History
    async history(_arg, live) {
      const [cat, templates] = await Promise.all([api.catalog(), api.templates()]);
      if (!live()) return;
      const f = { category: "", difficulty: "", outcome: "", challenge: "", symbol: "", since: "", until: "", offset: 0, limit: 25 };
      const symbols = [...new Set(cat.challenges.flatMap((c) => c.instruments))].sort();
      main.innerHTML = `<h2>Challenge History</h2><p class="jr-muted">Every finished attempt stays here, with its account, trades, breaches and report.</p>
        <form class="ch-filters" aria-label="History filters"><label>Result<select name="outcome">${opt([["passed", "Passed"], ["failed", "Failed"], ["expired", "Expired"], ["withdrawn", "Withdrawn"]], "", "All")}</select></label>
          <label>Challenge<select name="challenge">${opt([...cat.challenges, ...templates].map((c) => [c.id, c.name]), "", "All")}</select></label><label>Category<select name="category">${opt(Object.entries(cat.categories), "", "All")}</select></label>
          <label>Difficulty<select name="difficulty">${opt(cat.difficulties.map((d) => [d, cap(d)]), "", "All")}</select></label><label>Instrument<select name="symbol">${opt(symbols.map((s) => [s, s]), "", "All")}</select></label>
          <label>From<input type="date" name="since"></label><label>To<input type="date" name="until"></label></form><div class="rows" aria-live="polite"></div>`;
      const rows = main.querySelector(".rows"), form = main.querySelector("form");
      let seq = 0;
      const load = async () => {
        const my = ++seq;
        const day = (v, end) => (v ? new Date(`${v}T${end ? "23:59:59.999" : "00:00:00"}`).getTime() : "");
        try {
          const r = await api.history({ ...f, since: day(f.since), until: day(f.until, true) });
          if (my !== seq || !live()) return;
          rows.innerHTML = r.attempts.length ? `<div class="ch-scroll"><table class="jr-table"><thead><tr><th scope="col">Challenge</th><th scope="col">Result</th><th scope="col">Started</th><th scope="col">Took</th><th scope="col" class="num">Start</th><th scope="col" class="num">End balance</th><th scope="col" class="num">Net</th><th scope="col" class="num">Largest drawdown</th><th scope="col">Objectives</th><th scope="col">Assessment</th></tr></thead><tbody>${r.attempts.map((a) => `<tr><td><button type="button" class="ch-link" data-attempt="${esc(a.id)}">${esc(a.name)}</button><br><span class="jr-small jr-muted">attempt ${a.number}, version ${a.version}</span></td><td>${statusHtml(a.outcome)}${a.outcome !== "passed" && a.reason ? `<br><span class="jr-small jr-muted">${esc(a.reason)}</span>` : ""}</td><td>${esc(realDate(a.started_at ?? a.created_at))}</td><td>${esc(duration(a.ended_at - (a.started_at ?? a.created_at)))}</td><td class="num">${esc(usd(a.initial))}</td><td class="num">${esc(usd(a.final_balance))}</td><td class="num">${esc(a.net === null ? "—" : fmtSignedMoney(a.net))}</td><td class="num">${esc(usd(a.max_drawdown))}</td><td>${a.objectives_met} of ${a.objectives_total}</td><td>${a.score === null ? "Not enough evidence" : `${a.score} of 100`}</td></tr>`).join("")}</tbody></table></div>
            <div class="ch-row" style="margin-top:8px"><span class="jr-muted grow">${f.offset + 1} to ${f.offset + r.attempts.length} of ${r.total}</span><button type="button" class="jr-ibtn prev"${f.offset ? "" : " disabled"}>Newer</button><button type="button" class="jr-ibtn next"${f.offset + f.limit < r.total ? "" : " disabled"}>Older</button></div>` : '<p class="ch-empty">No finished attempts match.</p>';
          wire(rows);
          rows.querySelector(".prev")?.addEventListener("click", () => { f.offset -= f.limit; load(); });
          rows.querySelector(".next")?.addEventListener("click", () => { f.offset += f.limit; load(); });
        } catch (e) { rows.innerHTML = `<p class="jr-warn">${esc(e.message)}</p>`; }
      };
      form.addEventListener("change", () => { for (const el of form.elements) if (el.name) f[el.name] = el.value; f.offset = 0; load(); });
      await load();
    },

    // ---------------------------------------------------------------------------- Achievements
    async achievements(_arg, live) {
      const [r, stats] = await Promise.all([api.achievements(), api.statistics()]);
      if (!live()) return;
      main.innerHTML = `<h2>Achievements</h2><p class="jr-muted">${esc(r.note)} They are part of your Academy profile.</p>
        <div class="ch-grid">${r.achievements.map((a) => `<div class="ch-card"><div class="ch-row"><h4 class="grow">${esc(a.title)}</h4><span class="ch-st ${a.earned_at || a.earned ? "good" : "info"}"><span aria-hidden="true">${a.earned_at || a.earned ? "✓" : "○"}</span>${a.earned_at || a.earned ? "Earned" : "Not yet"}</span></div><p class="sum">${esc(a.description ?? "")}</p></div>`).join("")}</div>
        <div class="jr-ws-cols"><div class="jr-card"><h3>XP from challenges</h3><p><b>${r.xp} XP</b> so far. Each of these counts once per challenge:</p><ul>${r.rules.map((x) => `<li>${esc(x.description)}${x.xp ? ` (${x.xp} XP)` : ""}</li>`).join("")}</ul></div><div class="jr-card"><h3>Your numbers</h3>${statsHtml(stats)}</div></div>`;
    },
  };

  // ------------------------------------------------------------------------------ page pieces
  function statsHtml(s) {
    if (!s.total) return '<p class="jr-muted">Your numbers appear after your first attempt.</p>';
    const pct = (v) => (v === null ? "—" : `${v}%`);
    return `<dl class="ch-facts"><dt>Attempts</dt><dd>${s.total}, ${s.open} open</dd><dt>Results</dt><dd>${s.passed} passed, ${s.failed} failed, ${s.expired} expired, ${s.withdrawn} withdrawn</dd>
      <dt>Reached a result</dt><dd>${pct(s.completion_rate)} <span class="jr-small jr-muted">${esc(s.completion_rate_text)}</span></dd><dt>Passed</dt><dd>${pct(s.pass_rate)} <span class="jr-small jr-muted">${esc(s.pass_rate_text)}</span></dd>
      ${s.frequent_breaches.length ? `<dt>Rules that ended attempts</dt><dd>${s.frequent_breaches.map((b) => `${esc(b.title)} (${b.count})`).join(", ")}</dd>` : ""}
      ${s.skills.length ? `<dt>Shown in attempts</dt><dd>${s.skills.slice(0, 4).map((b) => `${esc(b.title)} (${b.count})`).join("; ")}</dd>` : ""}
      ${s.progress.map((p) => `<dt>${esc(p.name)}</dt><dd>assessment ${p.scores.map((x) => x.score).join(", then ")}</dd>`).join("")}</dl><p class="jr-small jr-muted" style="margin-top:6px">${esc(s.note)}</p>`;
  }
  function phaseHtml(p, i, n) {
    return `<section aria-label="${esc(p.name)}"><h3 class="sec">${n > 1 ? `Phase ${i + 1}: ` : ""}${esc(p.name)}</h3>${p.description ? `<p class="jr-muted">${esc(p.description)}</p>` : ""}
      <div class="jr-ws-cols" style="margin:8px 0"><div class="jr-card"><h3>Account and market</h3><dl class="ch-facts"><dt>Virtual balance</dt><dd>${esc(usd(p.balance))} ${esc(p.currency)}</dd><dt>Leverage</dt><dd>up to ${p.leverage}x</dd><dt>Costs</dt><dd>${esc({ standard: "Each instrument's normal commission", none: "No commission", double: "Twice the normal commission" }[p.costs] ?? p.costs)}</dd><dt>Instruments</dt><dd>${esc(p.instruments.join(", "))}${p.view_only?.length ? `; view only: ${esc(p.view_only.join(", "))}` : ""}</dd><dt>Market</dt><dd>${esc(p.environment_text)}</dd><dt>Longest duration</dt><dd>${plural(p.max_days, "simulated session")}</dd></dl></div>
        <div class="jr-card"><h3>Objectives</h3>${objectivesHtml(p.objectives)}</div></div>
      <div class="ch-rules">${p.rules.map((r) => ruleHtml(r)).join("") || '<p class="jr-muted">No restrictions in this phase.</p>'}</div></section>`;
  }
  const planHtml = (p) => `<h3 class="sec">The trading plan</h3><div class="jr-card"><p>${esc(p.summary)}</p><dl class="ch-facts" style="margin-top:8px"><dt>Entry</dt><dd>${esc(p.entry)}</dd><dt>Exit</dt><dd>${esc(p.exit)}</dd><dt>Wrong when</dt><dd>${esc(p.invalidation)}</dd><dt>Size</dt><dd>${esc(p.sizing)}</dd><dt>Avoid</dt><dd>${esc(p.avoid)}</dd>${p.condition_text ? `<dt>Checked by SOBA</dt><dd>${esc(p.condition_text)}</dd>` : ""}</dl></div>`;
  function prepList(d) {
    const types = new Set(d.phase_list.flatMap((p) => p.rules.map((r) => r.type)));
    const out = ["Say in your own words what ends this challenge"];
    if (["daily_loss", "static_drawdown", "trailing_drawdown", "eod_trailing_drawdown"].some((t) => types.has(t))) out.push("Work out how much one trade may lose before an account limit breaks, with open losses included");
    if (types.has("risk_per_trade")) out.push("Turn a stop distance into a position size that fits the risk limit");
    if (types.has("require_stop")) out.push("Attach a stop loss when you place the order");
    if (d.plan) out.push("Tell a moment that fits the plan from one that doesn't, and wait when it doesn't");
    out.push("Find the closest limit on the dashboard while a trade is open");
    return out;
  }

  function startDialog(d) {
    // One key per dialog: pressing Start twice, or a retried request, still makes one attempt.
    const key = `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    openDialog(`Start ${d.name}`, `<p>This creates attempt ${d.attempts.length + 1} with ${esc(usd(d.phase_list[0].balance))} of virtual money and a new simulated market. The market doesn't move until you press Begin.</p>
      <ul>${d.phase_list[0].rules.filter((r) => r.severity === "critical").map((r) => `<li>${esc(r.what)}</li>`).join("")}<li>${esc(d.clock.suspend_text)}</li><li>${esc(d.clock.offline_text)}</li></ul>
      <label class="ch-check" style="margin:8px 0"><input type="checkbox" name="rules"><span>I have read the rules and what happens when one breaks. They can't change during the attempt.</span></label>
      ${d.plan ? '<label class="ch-check"><input type="checkbox" name="plan"><span>I have read the trading plan and will be assessed against it.</span></label>' : ""}<p class="wait jr-muted" role="status"></p>`, {
      okLabel: "Start", async onOk(r) {
        if (!r.querySelector("[name=rules]").checked || (d.plan && !r.querySelector("[name=plan]").checked)) throw new Error("Tick each box to confirm.");
        r.querySelector(".err").textContent = "";
        const w = r.querySelector(".wait");
        w.textContent = "Building your market. This takes a few seconds…";
        try { const v = ctx.accounts.put(await api.start(d, key, !!d.plan)); show("attempt", v.id); } finally { w.textContent = ""; }
      },
    });
  }

  const compareHtml = (attempts) => { const done = attempts.filter((a) => a.outcome); return done.length < 2 ? "" : `<details class="cmp"><summary class="ch-link">Compare attempts</summary><div class="ch-row" style="margin:8px 0">${done.slice(0, 8).map((a, i) => `<label class="ch-check"><input type="checkbox" value="${esc(a.id)}"${i < 2 ? " checked" : ""}>Attempt ${a.number}</label>`).join("")}<button type="button" class="jr-ibtn docmp">Compare</button></div><div class="cmpout" aria-live="polite"></div></details>`; };
  function wireCompare() {
    const box = main.querySelector(".cmp");
    if (!box) return;
    box.querySelector(".docmp").onclick = async () => {
      const out = box.querySelector(".cmpout");
      try {
        const r = await api.compare([...box.querySelectorAll("input:checked")].map((i) => i.value));
        const line = (l, fn) => `<tr><th scope="row">${esc(l)}</th>${r.attempts.map((a) => `<td>${fn(a)}</td>`).join("")}</tr>`;
        const crit = [...new Map(r.attempts.flatMap((a) => a.criteria).map((c) => [c.id, c.title])).entries()];
        out.innerHTML = `<p class="${r.comparable ? "jr-learn" : "jr-warn"}">${esc(r.note)}</p><div class="ch-scroll"><table class="jr-table" style="cursor:auto"><thead><tr><th></th>${r.attempts.map((a) => `<th scope="col">Attempt ${a.number}</th>`).join("")}</tr></thead><tbody>
          ${line("Result", (a) => statusHtml(a.outcome))}${line("Reason", (a) => esc(a.reason ?? "—"))}${line("Net result", (a) => esc(a.net === null ? "—" : fmtSignedMoney(a.net)))}${line("Largest drawdown", (a) => esc(usd(a.max_drawdown)))}${line("Rules broken", (a) => a.breaches)}${line("Orders refused", (a) => a.refused_orders)}${line("Objectives", (a) => `${a.objectives_met} of ${a.objectives_total}`)}${line("Assessment", (a) => (a.score === null ? "Not enough evidence" : `${a.score} of 100`))}
          ${crit.map(([id, t]) => line(t, (a) => { const c = a.criteria.find((x) => x.id === id); return c?.score === null || !c ? "—" : c.score; })).join("")}${line("What you'd change", (a) => esc(a.review?.change || "—"))}</tbody></table></div>
          ${r.differences.length ? `<h4>Settings that differ</h4><ul>${r.differences.map((x) => `<li>${esc(x.setting)}: ${x.values.map(esc).join(" / ")}</li>`).join("")}</ul>` : ""}`;
      } catch (e) { out.innerHTML = `<p class="jr-warn">${esc(e.message)}</p>`; }
    };
  }

  async function prefsDialog() {
    let p;
    try { p = await api.prefs(); } catch (e) { ctx.say(e.message, "warn"); return; }
    const row = (k, t) => `<label class="ch-check" style="margin:7px 0"><input type="checkbox" name="${k}"${p[k] ? " checked" : ""}><span>${t}</span></label>`;
    openDialog("Challenge notifications", `<p>A broken rule, a trading restriction and the end of a phase are always shown. These are optional:</p>${row("approaching", "A limit is getting close")}${row("thresholds", "A trailing threshold moved up")}${row("objectives", "An objective was reached")}${row("sessions", "A simulated session started or ended")}${row("toasts", "Show optional messages over the chart (otherwise only in the panel)")}`, {
      onOk: async (r) => { await ctx.setPrefs(Object.fromEntries([...r.querySelectorAll("input")].map((i) => [i.name, i.checked]))); },
    });
  }

  return {
    open, close, show,
    get isOpen() { return !root.hidden; },
    get section() { return section; },
    /** New live numbers, or an attempt changed state. */
    live() { if (!root.hidden) page?.live?.(); },
    changed(a) { if (!root.hidden && section === "attempt" && page?.id === a.id && page.status !== a.status) show("attempt", a.id); },
  };
}
