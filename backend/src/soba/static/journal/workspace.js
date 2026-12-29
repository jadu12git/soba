// The full journal workspace. It opens on top of the page (the chart, live prices and your
// orders keep running underneath and nothing is re-created) and closes with Esc or "Back to
// chart". Sections: Overview, Trades, Calendar, Daily journal, Trading plans, Playbook,
// Mistakes & lessons, Progress.

import { realTime } from "../format.js";
import { shareButton } from "../community/share.js";
import { EMOTIONS, cap, esc, fmtDuration, fmtR, fmtSignedMoney, isoWeek, monthGrid, outcomeHtml, renderMarkdown, shiftMonth, statusHtml, today } from "./model.js";
import { renderTradeDetail } from "./trade-detail.js";
import { createAutosave, SAVE_TEXT } from "./autosave.js";
import { fillChallengeScopes, openDialog, options, readFields, relTime } from "./ui.js";
import { injectJournalCss } from "./styles.js";

const SECTIONS = [
  ["overview", "Overview"], ["trades", "Trades"], ["calendar", "Calendar"], ["daily", "Daily journal"],
  ["plans", "Trading plans"], ["playbook", "Playbook"], ["mistakes", "Mistakes & lessons"], ["progress", "Progress"],
];
const SORTABLE = [["closed", "Closed"], ["practice", "Date"], ["net", "Net P&L"], ["r", "R"], ["holding", "Held"], ["status", "Status"]];
const lines = (v) => (Array.isArray(v) ? v.join("\n") : v ?? "");
const toLines = (s) => String(s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const stat = (v, l) => `<div class="jr-stat"><b>${v}</b><span>${l}</span></div>`;

export function createWorkspace(ctx) {
  injectJournalCss();
  const { api, store } = ctx;
  const root = document.createElement("div");
  root.className = "jr-ws";
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Trading journal");
  root.innerHTML = `
    <div class="jr-ws-top"><h1>Trading journal</h1><span class="jr-pill sim">Simulated practice</span>
      <label class="jr-small jr-muted">Show <select class="scope" aria-label="Which trades to include">
        <option value="current">This practice period</option><option value="all">All periods of this account</option><option value="everything">All practice accounts</option><optgroup class="chs" label="Challenges" hidden></optgroup><optgroup class="cps" label="Competitions" hidden></optgroup></select></label>
      <span class="grow"></span>
      <button type="button" class="jr-ibtn exp" data-f="csv">Export CSV</button><button type="button" class="jr-ibtn exp" data-f="json">JSON</button><button type="button" class="jr-ibtn exp" data-f="md">Markdown</button>
      <button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Journal sections">${SECTIONS.map(([id, l]) => `<button type="button" data-sec="${id}">${esc(l)}<span class="jr-small jr-muted n"></span></button>`).join("")}</nav>
      <main class="jr-ws-content" tabindex="-1"></main></div>`;
  document.body.appendChild(root);
  const main = root.querySelector("main");
  let section = "overview", arg = null, detail = null, scopeKind = "current", before = null;
  const filters = { sort: "closed", dir: "desc", offset: 0, limit: 50 };
  let month = null, week = null;

  const scope = () => {
    const aid = ctx.accountId();
    if (scopeKind === "challenges" || scopeKind === "competitions" || /^(attempt|entry|contest):/.test(scopeKind)) return { account_id: scopeKind, period_id: "all" };
    if (scopeKind === "everything" || !aid) return {};
    return scopeKind === "all" ? { account_id: aid, period_id: "all" } : { account_id: aid };
  };

  root.querySelector(".close").onclick = () => close();
  root.querySelector(".scope").onchange = (e) => { scopeKind = e.target.value; filters.offset = 0; show(section === "trade" ? "trades" : section); };
  root.querySelectorAll(".exp").forEach((b) => { b.onclick = () => api.download(b.dataset.f, scope()).catch((e) => ctx.say(e.message)); });
  root.querySelectorAll("[data-sec]").forEach((b) => { b.onclick = () => show(b.dataset.sec); });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back")) { e.preventDefault(); close(); }
  });

  function open(sec = "overview", a = null, { scope: want = null, label = "" } = {}) {
    if (root.hidden) before = document.activeElement;
    root.hidden = false;
    if (want) { scopeKind = want; filters.offset = 0; }
    const sel = root.querySelector(".scope");
    const fill = (list) => { fillChallengeScopes(sel, list, want, label); sel.value = scopeKind; };
    fill([]);
    ctx.challengeScopes?.().then(fill).catch(() => {});
    show(sec, a);
  }
  function close() {
    detail?.destroy(); detail = null;
    root.hidden = true;
    ctx.onClose?.();
    before?.focus?.();
  }

  async function show(sec, a = null) {
    detail?.destroy(); detail = null;
    section = sec; arg = a;
    const navSec = sec === "trade" ? "trades" : sec === "setup" ? "playbook" : sec;
    root.querySelectorAll("[data-sec]").forEach((b) => { if (b.dataset.sec === navSec) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    main.innerHTML = '<div class="jr-empty">Loading…</div>';
    try {
      await ({ overview, trades, trade, calendar, daily, plans, playbook, setup, mistakes, progress }[sec])(a);
    } catch (e) {
      main.innerHTML = `<div class="jr-warn">${esc(e.message)}</div>`;
    }
    main.focus({ preventScroll: true });
    main.scrollTop = 0;
  }

  // ---- Overview -------------------------------------------------------------------------------
  async function overview() {
    const [o, an] = await Promise.all([api.overview(scope()), api.analysis(scope())]);
    const learn = ctx.learning();
    main.innerHTML = `<h2>Overview</h2><div class="jr-small jr-muted">${esc(o.scope?.label ?? "")}</div>
      ${o.trades === 0 ? `<div class="jr-card"><h3>Getting started</h3><p>Your journal fills itself: every trade you close is recorded with the broker's numbers. Your part is the thinking:</p>
        <ol><li>Before a trade, press <b>Plan this trade</b> in the order ticket.</li><li>While it's open, add notes from the sidebar.</li><li>After it closes, do a 1-minute review.</li></ol>
        <p class="jr-muted">The goal isn't to win every trade. It's to make good decisions consistently and learn from each one.</p></div>` : ""}
      <div class="jr-stats">
        ${stat(o.trades, "closed trades")}${stat(fmtSignedMoney(o.net_pnl), "net P&L")}${stat(o.win_rate == null ? "—" : o.win_rate + "%", `win rate (${o.wins}W / ${o.losses}L / ${o.breakeven} BE)`)}
        ${stat(o.avg_r == null ? "—" : fmtR(o.avg_r), `average R (${o.r_trades} trades with a stop)`)}${stat(o.review_rate == null ? "—" : o.review_rate + "%", `reviewed (${o.reviewed} of ${o.completed})`)}
      </div>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Process</h3>
          <p>Risk: ${esc(o.risk_adherence?.text ?? "—")}</p>
          <p>Most recorded mistake: ${o.top_mistake ? esc(o.top_mistake.text) : '<span class="jr-muted">none recorded yet</span>'}</p>
          <p>Most recorded strength: ${o.top_positive ? esc(o.top_positive.text) : '<span class="jr-muted">none recorded yet</span>'}</p>
          ${an.insufficient ? `<p class="jr-small jr-muted">${esc(an.note)}</p>` : ""}
          ${learn ? '<p class="jr-learn">A profitable trade isn\'t automatically a good one, and a losing trade isn\'t automatically a mistake. Judge the decision by your plan and your risk, then look at the result.</p>' : ""}</div>
        <div class="jr-card"><h3>Current objective</h3>${o.objective ? `<p><b>${esc(o.objective.description)}</b></p>${o.objective.criterion ? `<p class="jr-small">${esc(o.objective.criterion)}</p>` : ""}` : '<p class="jr-muted">No objective yet. One clear goal at a time works best.</p>'}
          ${an.suggestion ? `<div class="jr-learn"><b>Suggestion:</b> ${esc(an.suggestion.text)} <br><button type="button" class="jr-ibtn adopt" style="margin-top:6px">Make "${esc(an.suggestion.description)}" my objective</button></div>` : ""}
          <button type="button" class="jr-ibtn" data-go="progress" style="margin-top:6px">Objectives & weekly review</button></div>
        <div class="jr-card"><h3>Recent activity</h3>${o.activity?.length ? `<ul class="jr-list">${o.activity.map((x) => `<li class="jr-small">${relTime(x.at)} · ${esc(x.text)}</li>`).join("")}</ul>` : '<p class="jr-muted">Nothing yet.</p>'}</div>
      </div>
      ${o.unreviewed ? `<button type="button" class="jr-btn" data-go="trades" data-status="not_reviewed,draft,in_progress">Review ${o.unreviewed} waiting trade${o.unreviewed > 1 ? "s" : ""}</button>` : ""}`;
    main.querySelector(".adopt")?.addEventListener("click", async () => {
      await api.createObjective({ description: an.suggestion.description, tag_id: an.suggestion.tag_id, evidence: an.suggestion.evidence, source: "suggested" });
      ctx.say("Objective set."); overview();
    });
  }

  // ---- Trades ---------------------------------------------------------------------------------
  async function trades(preset) {
    if (preset && typeof preset === "object") Object.assign(filters, preset, { offset: 0 });
    const list = await api.entries({ ...scope(), ...filters });
    const tags = store.tags, setups = store.setups;
    const f = filters;
    const arrow = (k) => (f.sort === k ? (f.dir === "asc" ? " ▲" : " ▼") : "");
    const aria = (k) => (f.sort === k ? ` aria-sort="${f.dir === "asc" ? "ascending" : "descending"}"` : "");
    main.innerHTML = `<h2>Trades</h2>
      <form class="jr-filters" role="search" aria-label="Filter trades">
        <label>Search<input name="q" value="${esc(f.q ?? "")}" placeholder="notes, lessons, tags"></label>
        <label>Instrument<input name="symbol" value="${esc(f.symbol ?? "")}" size="7"></label>
        <label>Direction<select name="direction">${options(["long", "short"], f.direction, { blank: "Any" })}</select></label>
        <label>Result<select name="outcome">${options(["profit", "loss", "breakeven"], f.outcome, { blank: "Any" })}</select></label>
        <label>Review<select name="status">${options(["not_reviewed,draft,in_progress", "reviewed"], f.status, { blank: "Any", label: (v) => (v === "reviewed" ? "Reviewed" : "Needs review") })}</select></label>
        <label>Tag<select name="tag_id">${options(tags.map((t) => t.id), f.tag_id, { blank: "Any", label: (id) => tags.find((t) => t.id === id)?.label ?? id })}</select></label>
        ${setups.length ? `<label>Setup<select name="setup_id">${options(setups.map((s) => s.id), f.setup_id, { blank: "Any", label: (id) => setups.find((s) => s.id === id)?.name ?? id })}</select></label>` : ""}
        <label>Emotion<select name="emotion">${options(EMOTIONS, f.emotion, { blank: "Any" })}</select></label>
        <label>From<input type="date" name="from" value="${esc(f.from ?? "")}"></label>
        <label>To<input type="date" name="to" value="${esc(f.to ?? "")}"></label>
        <button type="submit" class="jr-ibtn">Apply</button><button type="button" class="jr-ibtn clear">Clear</button>
      </form>
      <div class="jr-small jr-muted">${list.total} trade${list.total === 1 ? "" : "s"} · ${list.unreviewed} need a review · ${esc(list.scope?.label ?? "")}</div>
      ${list.entries.length ? `<div style="overflow:auto"><table class="jr-table"><thead><tr>
        <th scope="col">Instrument</th>${SORTABLE.map(([k, l]) => `<th scope="col"${aria(k)}${["net", "r", "holding"].includes(k) ? ' class="num"' : ""}><button type="button" data-sort="${k}">${l}${arrow(k)}</button></th>`).join("")}<th scope="col">Lesson</th></tr></thead>
        <tbody>${list.entries.map((e) => `<tr data-entry="${esc(e.id)}" tabindex="0"><td><b>${esc(e.facts.symbol)}</b> ${esc(e.facts.direction === "long" ? "Long" : "Short")} ${esc(e.facts.quantity)}</td>
          <td>${relTime(e.closed_at)}</td><td>${esc(e.practice_day)}</td><td class="num">${outcomeHtml(e.facts)}</td><td class="num">${fmtR(e.facts.r_multiple)}</td>
          <td class="num">${fmtDuration(e.facts.holding_ms)}</td><td>${statusHtml(e.status)}</td><td class="jr-small">${esc((e.lesson ?? "").slice(0, 80))}</td></tr>`).join("")}</tbody></table></div>
        <div style="display:flex;gap:6px;align-items:center"><button type="button" class="jr-ibtn pg" data-d="-1"${f.offset ? "" : " disabled"}>← Newer</button>
          <span class="jr-small jr-muted">${f.offset + 1}–${f.offset + list.entries.length} of ${list.total}</span>
          <button type="button" class="jr-ibtn pg" data-d="1"${f.offset + list.entries.length < list.total ? "" : " disabled"}>Older →</button></div>`
      : '<div class="jr-empty">No trades match. Closed trades are added automatically.</div>'}`;
    const form = main.querySelector("form");
    form.onsubmit = (e) => { e.preventDefault(); Object.assign(filters, readFields(form), { offset: 0 }); trades(); };
    form.querySelector(".clear").onclick = () => { for (const k of Object.keys(filters)) if (!["sort", "dir", "limit"].includes(k)) delete filters[k]; filters.offset = 0; trades(); };
    main.querySelectorAll("[data-sort]").forEach((b) => { b.onclick = () => { const k = b.dataset.sort; filters.dir = filters.sort === k && filters.dir === "desc" ? "asc" : "desc"; filters.sort = k; filters.offset = 0; trades(); }; });
    main.querySelectorAll(".pg").forEach((b) => { b.onclick = () => { filters.offset = Math.max(0, filters.offset + +b.dataset.d * filters.limit); trades(); }; });
    main.querySelectorAll("tr[data-entry]").forEach((tr) => {
      tr.onclick = () => show("trade", tr.dataset.entry);
      tr.onkeydown = (e) => { if (e.key === "Enter") show("trade", tr.dataset.entry); };
    });
  }

  async function trade(id) {
    const e = await api.entry(id);
    main.innerHTML = "";
    const box = document.createElement("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:12px";
    main.appendChild(box);
    detail = renderTradeDetail(box, {
      entry: e, api, LC: ctx.LC, catalog: store.catalog, tags: () => store.tags, setups: () => store.setups,
      learning: ctx.learning, say: ctx.say, uploadImage: ctx.uploadImage,
      onTag: (t) => store.addTag(t), onChanged: (s) => ctx.changed?.(s), onBack: () => show("trades"),
    });
  }

  // ---- Calendar -------------------------------------------------------------------------------
  async function calendar(m) {
    month = m ?? month ?? today(store.prefs.timezone).slice(0, 7);
    const c = await api.calendar(month, scope());
    const now = today(store.prefs.timezone);
    const label = new Date(month + "-01T00:00:00Z").toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
    const s = c.summary;
    main.innerHTML = `<h2>Calendar</h2>
      <div style="display:flex;gap:8px;align-items:center"><button type="button" class="jr-ibtn mv" data-d="-1" aria-label="Previous month">←</button><b style="min-width:150px;text-align:center">${esc(label)}</b><button type="button" class="jr-ibtn mv" data-d="1" aria-label="Next month">→</button><button type="button" class="jr-ibtn mv" data-d="0">This month</button></div>
      <div class="jr-stats">${stat(fmtSignedMoney(s.net_pnl), "net P&L")}${stat(s.trading_days, "trading days")}${stat(`${s.profit_days} / ${s.loss_days} / ${s.breakeven_days}`, "profit / loss / flat days")}${stat(`${s.reviewed}/${s.trades}`, "trades reviewed")}${stat(s.journal_days, "days journaled")}</div>
      <div class="jr-cal" role="group" aria-label="${esc(label)}">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="dow" aria-hidden="true">${d}</div>`).join("")}
        ${monthGrid(month, c.days).flat().map((d) => (d ? `<button type="button" data-day="${d.day}" class="${esc(d.result ?? "")}${d.day === now ? " today" : ""}" aria-label="${esc(`${d.day}: ${d.trades} trades${d.trades ? `, ${d.result}, net ${fmtSignedMoney(d.net_pnl)}, ${d.reviewed} reviewed` : ""}${d.journal ? ", journal written" : ""}`)}">
          <span class="d">${+d.day.slice(8)}</span>${d.trades ? `<span class="s">${d.result === "profit" ? "▲" : d.result === "loss" ? "▼" : "■"} ${fmtSignedMoney(d.net_pnl)}</span><span class="s">${d.trades} trade${d.trades > 1 ? "s" : ""} · ${d.all_reviewed ? "✓ reviewed" : `${d.reviewed} reviewed`}</span>` : ""}${d.journal ? '<span class="s">✎ journal</span>' : ""}</button>` : '<div class="blank"></div>')).join("")}</div>
      <p class="jr-small jr-muted">${esc(c.grouping)} Time zone: ${esc(c.timezone)}.</p>`;
    main.querySelectorAll(".mv").forEach((b) => { b.onclick = () => calendar(+b.dataset.d ? shiftMonth(month, +b.dataset.d) : today(store.prefs.timezone).slice(0, 7)); });
    main.querySelectorAll("[data-day]").forEach((b) => { b.onclick = () => show("daily", b.dataset.day); });
  }

  // ---- Daily journal --------------------------------------------------------------------------
  const DAY_FORM = {
    before: [["objective", "Today's objective"], ["instruments", "Instruments I'll watch (one per line)", "lines"], ["strategies", "Strategies I'll use (one per line)", "lines"], ["max_risk", "Maximum risk today ($)"], ["restrictions", "Rules / restrictions"], ["emotion", "How I feel", "emotion"], ["stop_conditions", "I'll stop trading if…"]],
    during: [["observations", "Market observations"], ["ideas", "Trade ideas"], ["emotions", "Emotions"], ["mistakes", "Mistakes"], ["lessons", "Lessons"]],
    after: [["went_well", "What went well"], ["went_poorly", "What went poorly"], ["followed_plan", "Did I follow my plan?", "ypn"], ["respected_risk", "Did I respect my risk limits?", "ypn"], ["learned", "What I learned"], ["improve_next", "What I'll improve next time"], ["emotion", "How I feel now", "emotion"]],
  };
  async function daily(day) {
    day = day ?? today(store.prefs.timezone);
    const d = await api.day(day);
    const val = structuredClone(d.data ?? {});
    const input = (sec, [k, l, kind]) => {
      const v = val[sec]?.[k];
      const name = `${sec}.${k}`;
      if (kind === "emotion") return `<label class="f">${esc(l)}<select name="${name}">${options(EMOTIONS, v ?? "")}</select></label>`;
      if (kind === "ypn") return `<label class="f">${esc(l)}<select name="${name}">${options(["yes", "partly", "no"], v ?? "")}</select></label>`;
      return `<label class="f">${esc(l)}<textarea name="${name}" rows="2" maxlength="4000">${esc(kind === "lines" ? lines(v) : v ?? "")}</textarea></label>`;
    };
    const t = d.trades;
    main.innerHTML = `<div class="dayroot" style="display:flex;flex-direction:column;gap:12px"><h2>Daily journal · ${esc(day)}</h2>
      <div style="display:flex;gap:6px"><button type="button" class="jr-ibtn dv" data-d="-1">← Previous day</button><button type="button" class="jr-ibtn dv" data-d="1">Next day →</button><span class="jr-save dsave" aria-live="polite"></span></div>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Before trading</h3>${DAY_FORM.before.map((x) => input("before", x)).join("")}</div>
        <div class="jr-card"><h3>During</h3>${DAY_FORM.during.map((x) => input("during", x)).join("")}</div>
        <div class="jr-card"><h3>After trading</h3>${DAY_FORM.after.map((x) => input("after", x)).join("")}</div>
      </div>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Trades closed this day (${t.length})</h3>${t.length ? `<ul class="jr-list">${t.map((e) => `<li><button type="button" class="jr-row" data-entry="${esc(e.id)}"><span class="sym">${esc(e.facts.symbol)} ${esc(e.facts.direction)}</span>${outcomeHtml(e.facts)}<span class="meta">${fmtR(e.facts.r_multiple)}</span>${statusHtml(e.status)}</button></li>`).join("")}</ul>` : '<p class="jr-muted">No trades closed this day.</p>'}</div>
        <div class="jr-card"><h3>Notes and sessions</h3>${d.sessions.map((s) => `<p class="jr-small">Session ${esc(s.status)} · ${s.summary.trades} trades · ${fmtSignedMoney(s.summary.net_pnl)}${s.data?.objective ? ` · ${esc(s.data.objective)}` : ""}</p>`).join("")}
          ${d.notes.map((n) => `<p class="jr-note"><span class="when">${realTime(n.created_at, "clock")} · ${esc(n.kind)}${n.symbol ? ` · ${esc(n.symbol)}` : ""}</span> <span class="jr-md">${renderMarkdown(n.body)}</span></p>`).join("") || '<p class="jr-muted">No notes.</p>'}</div>
      </div>
      <p class="jr-small jr-muted">Days are your practice dates in ${esc(d.timezone)}. Saved automatically.</p></div>`;
    const dayroot = main.querySelector(".dayroot");
    const auto = createAutosave({
      key: `day:${day}`, save: (v) => api.saveDay(day, v),
      onState: (s, err) => { const x = main.querySelector(".dsave"); if (x) { x.className = `jr-save dsave ${s}`; x.textContent = s === "failed" ? `${SAVE_TEXT.failed}: ${err?.message}` : SAVE_TEXT[s]; } },
    });
    dayroot.addEventListener("input", (e) => {
      const n = e.target.name;
      if (!n?.includes(".")) return;
      const [sec, k] = n.split(".");
      const kind = DAY_FORM[sec].find((x) => x[0] === k)?.[2];
      const v = kind === "lines" ? toLines(e.target.value) : e.target.value;
      val[sec] = { ...(val[sec] ?? {}) };
      if (v === "" || (Array.isArray(v) && !v.length)) delete val[sec][k]; else val[sec][k] = v;
      auto.change(val);
    });
    detail = { destroy: () => auto.flush() };
    main.querySelectorAll(".dv").forEach((b) => { b.onclick = () => { const dt = new Date(day + "T12:00:00Z"); dt.setUTCDate(dt.getUTCDate() + +b.dataset.d); show("daily", dt.toISOString().slice(0, 10)); }; });
    main.querySelectorAll("[data-entry]").forEach((b) => { b.onclick = () => show("trade", b.dataset.entry); });
  }

  // ---- Trading plans and settings ---------------------------------------------------------------
  async function plans() {
    const tpl = await store.loadTemplates();
    const p = store.prefs;
    main.innerHTML = `<h2>Trading plans</h2>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Pre-trade checklist</h3>
          <label class="f">Checklist items (one per line)<textarea class="cl" rows="6" maxlength="6000">${esc(lines(p.checklist))}</textarea></label>
          <label class="f">When to show it<select class="clmode">${options(["off", "plan", "prompt"], p.checklist_mode, { blank: null, label: (v) => ({ off: "Never", plan: "Only in “Plan this trade”", prompt: "Also before every order I send" })[v] })}</select></label>
          <label style="display:flex;flex-direction:row;gap:6px;align-items:center"><input type="checkbox" class="clreq"${p.checklist_required ? " checked" : ""}> Require every item before an order is sent (only applies to “before every order”)</label>
          <label class="f" style="margin-top:8px">Risk limit per trade, % of equity (for the risk check)<input class="maxrisk" type="number" min="0.1" max="100" step="0.1" value="${esc(p.max_risk_pct ?? "")}"></label>
          <label class="f">Journal time zone (practice dates)<input class="tz" value="${esc(p.timezone)}"></label>
          <label style="display:flex;flex-direction:row;gap:6px;align-items:center"><input type="checkbox" class="autoshot"${p.auto_screenshots ? " checked" : ""}> Take a chart screenshot when a position opens and closes</label>
          <button type="button" class="jr-btn saveprefs" style="margin-top:8px">Save settings</button> <span class="jr-small pst" aria-live="polite"></span></div>
        <div class="jr-card"><h3>Plan templates <span class="grow"></span><button type="button" class="jr-ibtn newtpl">New template</button></h3>
          ${tpl.mine.map((t) => `<div class="jr-check"><div style="flex:1"><b>${esc(t.name)}</b>${t.archived ? ' <span class="jr-pill">archived</span>' : ""}<div class="ev">${esc(t.strategy ?? "")}</div></div>
            <button type="button" class="jr-ibtn edtpl" data-id="${esc(t.id)}">Edit</button><button type="button" class="jr-ibtn dup" data-kind="plan" data-src="${esc(t.id)}">Duplicate</button><button type="button" class="jr-ibtn arch" data-kind="plan" data-id="${esc(t.id)}" data-a="${t.archived ? 0 : 1}">${t.archived ? "Restore" : "Archive"}</button></div>`).join("") || '<p class="jr-muted jr-small">None yet. Start from a starter template below.</p>'}
          <h3 style="margin-top:10px">Starter templates</h3><p class="jr-small jr-muted">${esc(tpl.note)}</p>
          ${tpl.starters.map((t) => `<div class="jr-check"><div style="flex:1"><b>${esc(t.name)}</b><div class="ev">${esc((t.entry_conditions ?? []).join(" · "))}</div></div><button type="button" class="jr-ibtn dup" data-kind="plan" data-src="${esc(t.key)}">Use as my template</button></div>`).join("")}</div>
      </div>`;
    main.querySelector(".saveprefs").onclick = async () => {
      const st = main.querySelector(".pst");
      try {
        const mr = main.querySelector(".maxrisk").value;
        await store.savePrefs({
          checklist: toLines(main.querySelector(".cl").value), checklist_mode: main.querySelector(".clmode").value,
          checklist_required: main.querySelector(".clreq").checked, max_risk_pct: mr ? mr : null,
          timezone: main.querySelector(".tz").value.trim() || "UTC", auto_screenshots: main.querySelector(".autoshot").checked,
        });
        st.textContent = "Saved.";
      } catch (e) { st.textContent = e.message; }
    };
    main.querySelector(".newtpl").onclick = () => editTemplate("plan", null, plans);
    main.querySelectorAll(".edtpl").forEach((b) => { b.onclick = () => editTemplate("plan", tpl.mine.find((t) => t.id === b.dataset.id), plans); });
    wireTemplateButtons(plans);
  }

  function wireTemplateButtons(again) {
    main.querySelectorAll(".dup").forEach((b) => { b.onclick = async () => { await api.duplicateTemplate(b.dataset.kind, b.dataset.src); await store.loadTemplates(true); ctx.say("Copied. You can now edit it."); again(); }; });
    main.querySelectorAll(".arch").forEach((b) => { b.onclick = async () => { await api.archiveTemplate(b.dataset.kind, b.dataset.id, b.dataset.a === "1"); await store.loadTemplates(true); again(); }; });
  }

  const PLAN_TPL = [["strategy", "Strategy"], ["instruments", "Instruments", 1], ["timeframes", "Timeframes", 1], ["entry_conditions", "Entry conditions", 1], ["confirmation", "Confirmation", 1], ["invalidation", "Invalidation", 1], ["risk_rules", "Risk rules", 1], ["exit_conditions", "Exit conditions", 1], ["checklist", "Checklist", 1]];
  const SETUP_TPL = [["description", "Description"], ["market_conditions", "Market conditions"], ["instruments", "Instruments", 1], ["timeframes", "Timeframes", 1], ["indicators", "Indicators", 1], ["entry_criteria", "Entry criteria", 1], ["confirmation", "Confirmation", 1], ["invalidation", "Invalidation", 1], ["risk_rules", "Risk rules", 1], ["exit_criteria", "Exit criteria", 1], ["common_mistakes", "Common mistakes", 1], ["checklist", "Checklist", 1], ["observations", "My observations"]];
  function editTemplate(kind, t, after) {
    const fields = kind === "plan" ? PLAN_TPL : SETUP_TPL;
    openDialog(t ? `Edit “${t.name}”` : kind === "plan" ? "New plan template" : "New playbook setup",
      `<label class="f">Name<input name="name" maxlength="60" value="${esc(t?.name ?? "")}"></label>` +
      fields.map(([k, l, multi]) => `<label class="f">${esc(l)}${multi ? " (one per line)" : ""}<textarea name="${k}" rows="${multi ? 3 : 2}" maxlength="4000">${esc(multi ? lines(t?.[k]) : t?.[k] ?? "")}</textarea></label>`).join(""),
      {
        wide: true,
        onOk: async (r) => {
          const f = readFields(r);
          const body = { name: f.name };
          for (const [k, , multi] of fields) { const v = multi ? toLines(f[k]) : f[k].trim(); if (v.length) body[k] = v; }
          await api.saveTemplate(kind, body, t?.id);
          await store.loadTemplates(true);
          after();
        },
      });
  }

  // ---- Playbook -------------------------------------------------------------------------------
  async function playbook() {
    const [tpl, cmp] = await Promise.all([store.loadTemplates(true), api.compareSetups()]);
    const s = tpl.setups;
    main.innerHTML = `<h2>Playbook</h2>
      <p class="jr-small jr-muted">Your setups: the trade patterns you practise. Link trades to a setup in their review to compare how each one works for you. (This is separate from strategy testing: it's about how you trade a setup.)</p>
      ${cmp.length ? `<div class="jr-card"><h3>Compare setups</h3><table class="jr-table"><thead><tr><th>Setup</th><th class="num">Trades</th><th class="num">Win rate</th><th class="num">Avg R</th><th class="num">Net</th></tr></thead><tbody>
        ${cmp.map((c) => `<tr data-setup="${esc(c.setup_id)}"><td>${esc(c.name)}</td><td class="num">${c.trades}</td><td class="num">${c.win_rate ?? "—"}%</td><td class="num">${c.avg_r == null ? "—" : fmtR(c.avg_r)}</td><td class="num">${fmtSignedMoney(c.net_pnl)}</td></tr>`).join("")}</tbody></table>
        <p class="jr-small jr-muted">Small samples say little: with fewer than about 20 trades per setup, treat these numbers as early notes, not conclusions.</p></div>` : ""}
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>My setups <span class="grow"></span><button type="button" class="jr-ibtn newsetup">New setup</button></h3>
          ${s.mine.map((t) => `<div class="jr-check"><div style="flex:1"><button type="button" class="jr-ibtn" data-setup="${esc(t.id)}" style="border:none;padding:0;background:none;color:var(--ink);font-weight:600">${esc(t.name)}</button>${t.archived ? ' <span class="jr-pill">archived</span>' : ""}<div class="ev">${esc(t.description ?? "")}</div></div>
            <button type="button" class="jr-ibtn edsetup" data-id="${esc(t.id)}">Edit</button>${t.archived ? "" : shareButton("strategy", t.id)}<button type="button" class="jr-ibtn dup" data-kind="setup" data-src="${esc(t.id)}">Duplicate</button><button type="button" class="jr-ibtn arch" data-kind="setup" data-id="${esc(t.id)}" data-a="${t.archived ? 0 : 1}">${t.archived ? "Restore" : "Archive"}</button></div>`).join("") || '<p class="jr-muted jr-small">No setups yet. Copy a starter or create your own.</p>'}</div>
        <div class="jr-card"><h3>Starter setups</h3><p class="jr-small jr-muted">${esc(s.note)}</p>
          ${s.starters.map((t) => `<details class="jr-check"><summary style="flex:1"><b>${esc(t.name)}</b> <span class="jr-muted jr-small">${esc(t.description)}</span></summary>
            <div class="jr-small">${["entry_criteria", "confirmation", "invalidation", "risk_rules", "exit_criteria", "common_mistakes"].map((k) => (t[k]?.length ? `<p><b>${esc(cap(k.replace("_", " ")))}:</b> ${esc(t[k].join("; "))}</p>` : "")).join("")}</div>
            <button type="button" class="jr-ibtn dup" data-kind="setup" data-src="${esc(t.key)}">Add to my playbook</button></details>`).join("")}</div>
      </div>`;
    main.querySelector(".newsetup").onclick = () => editTemplate("setup", null, playbook);
    main.querySelectorAll(".edsetup").forEach((b) => { b.onclick = () => editTemplate("setup", s.mine.find((t) => t.id === b.dataset.id), playbook); });
    main.querySelectorAll("[data-setup]").forEach((b) => { b.onclick = () => show("setup", b.dataset.setup); });
    wireTemplateButtons(playbook);
  }

  async function setup(id) {
    const d = await api.setup(id);
    const st = d.stats;
    main.innerHTML = `<div style="display:flex;gap:8px;align-items:center"><button type="button" class="jr-ibtn back">← Playbook</button><h2>${esc(d.name)}</h2></div>
      <div class="jr-stats">${stat(st.trades, "trades")}${stat(st.win_rate == null ? "—" : st.win_rate + "%", "win rate")}${stat(st.avg_r == null ? "—" : fmtR(st.avg_r), "average R")}${stat(fmtSignedMoney(st.net_pnl), "net P&L")}</div>
      ${st.trades < 20 ? `<p class="jr-small jr-muted">Only ${st.trades} trade${st.trades === 1 ? "" : "s"}: too few to judge this setup yet.</p>` : ""}
      <div class="jr-card"><h3>Rules</h3>${SETUP_TPL.map(([k, l]) => { const v = d[k]; return v && v.length ? `<p><b>${esc(l)}:</b> ${esc(Array.isArray(v) ? v.join("; ") : v)}</p>` : ""; }).join("")}</div>
      <div class="jr-card"><h3>Trades</h3>${d.trades.length ? `<ul class="jr-list">${d.trades.map((e) => `<li><button type="button" class="jr-row" data-entry="${esc(e.id)}"><span class="sym">${esc(e.facts.symbol)} ${esc(e.facts.direction)}</span>${outcomeHtml(e.facts)}<span class="meta">${esc(e.practice_day)} · ${fmtR(e.facts.r_multiple)}</span>${statusHtml(e.status)}</button></li>`).join("")}</ul>` : '<p class="jr-muted">No trades linked yet. Pick this setup in a trade\'s detailed review.</p>'}</div>`;
    main.querySelector(".back").onclick = () => show("playbook");
    main.querySelectorAll("[data-entry]").forEach((b) => { b.onclick = () => show("trade", b.dataset.entry); });
  }

  // ---- Mistakes & lessons ---------------------------------------------------------------------
  async function mistakes() {
    const an = await api.analysis(scope());
    const row = (x) => `<tr style="cursor:default"><td>${esc(x.label)}<div class="jr-small jr-muted">${esc(x.category)}</div></td><td class="num">${x.count} of ${x.of}</td><td class="num">${x.share ?? "—"}%</td><td class="num">${x.avg_net == null ? "—" : fmtSignedMoney(x.avg_net)}</td><td class="num">${x.avg_r == null ? "—" : fmtR(x.avg_r)}</td></tr>`;
    const table = (items) => `<table class="jr-table"><thead><tr><th>Tag</th><th class="num">Trades</th><th class="num">Share</th><th class="num">Avg net</th><th class="num">Avg R</th></tr></thead><tbody>${items.map(row).join("")}</tbody></table>`;
    main.innerHTML = `<h2>Mistakes & lessons</h2>
      <p class="jr-small">${esc(an.note)}</p>
      ${an.insufficient ? '<div class="jr-warn">Too few reviewed trades to see patterns yet. Keep reviewing: patterns become meaningful with more trades.</div>' : ""}
      ${an.suggestion ? `<div class="jr-learn"><b>Suggested objective:</b> ${esc(an.suggestion.text)}<br><button type="button" class="jr-ibtn adopt" style="margin-top:6px">Set “${esc(an.suggestion.description)}” as my objective</button></div>` : ""}
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Mistakes you recorded</h3>${an.mistakes.length ? table(an.mistakes) : '<p class="jr-muted">None recorded.</p>'}</div>
        <div class="jr-card"><h3>Things you did well</h3>${an.positives.length ? table(an.positives) : '<p class="jr-muted">None recorded.</p>'}</div>
      </div>
      <p class="jr-small jr-muted">Counts come only from tags you chose in your reviews. Share = trades with the tag ÷ reviewed trades in this view. Averages describe what happened; they don't prove the tag caused it.</p>
      <div class="jr-card"><h3>Manage tags</h3><div class="tagmgr">${store.tags.map((t) => `<div class="jr-check"><span style="flex:1">${esc(t.label)} <span class="jr-small jr-muted">${esc(t.kind)} · ${esc(t.category)}${t.builtin ? "" : " · custom"}</span></span>
        ${t.builtin ? "" : `<button type="button" class="jr-ibtn rename" data-id="${esc(t.id)}">Rename</button>`}<button type="button" class="jr-ibtn tarch" data-id="${esc(t.id)}" data-a="${t.archived ? 0 : 1}">${t.archived ? "Restore" : "Hide"}</button></div>`).join("")}</div></div>`;
    main.querySelector(".adopt")?.addEventListener("click", async () => {
      await api.createObjective({ description: an.suggestion.description, tag_id: an.suggestion.tag_id, evidence: an.suggestion.evidence, source: "suggested" });
      ctx.say("Objective set."); show("progress");
    });
    main.querySelectorAll(".tarch").forEach((b) => { b.onclick = async () => { await api.updateTag(b.dataset.id, { archived: b.dataset.a === "1" }); await store.loadTags(); mistakes(); }; });
    main.querySelectorAll(".rename").forEach((b) => {
      b.onclick = () => {
        const t = store.tags.find((x) => x.id === b.dataset.id);
        openDialog("Rename tag", `<label class="f">Name<input name="label" maxlength="60" value="${esc(t.label)}"></label>`, {
          onOk: async (r) => { await api.updateTag(t.id, { label: readFields(r).label }); await store.loadTags(); mistakes(); },
        });
      };
    });
  }

  // ---- Progress: objectives, weekly review, sessions -----------------------------------------
  async function progress(w) {
    week = w ?? week ?? isoWeek(today(store.prefs.timezone));
    const [obj, wk, sess] = await Promise.all([api.objectives(), api.week(week), api.sessions()]);
    const cmp = (a, b) => (b === undefined ? "" : ` <span class="jr-small jr-muted">(last week ${b})</span>`);
    main.innerHTML = `<h2>Progress</h2>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Objectives <span class="grow"></span><button type="button" class="jr-ibtn newobj">New objective</button></h3>
          ${obj.objectives.map((o) => `<div class="jr-check"><div style="flex:1"><b>${esc(o.description)}</b> ${o.current ? '<span class="jr-pill sim">current</span>' : ""} <span class="jr-pill">${esc(o.status)}</span>
            ${o.evidence ? `<div class="ev">${esc(o.evidence)}</div>` : ""}${o.progress_by_week?.length ? `<div class="ev">By week: ${o.progress_by_week.map((p) => `${esc(p.week)} ${p.count}/${p.of}`).join(" · ")}</div>` : ""}
            ${(o.reflections ?? []).map((r) => `<div class="ev">✎ ${esc(r.text)}</div>`).join("")}</div>
            ${o.status === "active" ? `${o.current ? "" : `<button type="button" class="jr-ibtn ocur" data-id="${esc(o.id)}">Make current</button>`}<button type="button" class="jr-ibtn orefl" data-id="${esc(o.id)}">Reflect</button><button type="button" class="jr-ibtn odone" data-id="${esc(o.id)}">Completed</button>` : ""}</div>`).join("") || '<p class="jr-muted">No objectives yet. Pick one thing to improve; the Mistakes page can suggest one from your reviews.</p>'}</div>
        <div class="jr-card"><h3>Weekly review <span class="grow"></span><button type="button" class="jr-ibtn wv" data-d="-1" aria-label="Previous week">←</button><span style="text-transform:none">${esc(wk.week)}</span><button type="button" class="jr-ibtn wv" data-d="1" aria-label="Next week">→</button></h3>
          <div class="jr-stats">${stat(wk.trades + cmp(wk.trades, wk.previous_week?.trades), "trades")}${stat(wk.reviewed + cmp(wk.reviewed, wk.previous_week?.reviewed), "reviewed")}${stat(wk.sessions_completed, "sessions")}</div>
          ${wk.mistakes.length ? `<p class="jr-small"><b>Mistakes:</b> ${wk.mistakes.map((m) => `${esc(m.label)} ${m.count}/${m.of}`).join(", ")}</p>` : ""}
          ${wk.positives.length ? `<p class="jr-small"><b>Strengths:</b> ${wk.positives.map((m) => `${esc(m.label)} ${m.count}/${m.of}`).join(", ")}</p>` : ""}
          ${(wk.observations ?? []).map((o) => `<p class="jr-small">• ${esc(o.text ?? o)}</p>`).join("")}
          <label class="f">What improved this week?<textarea name="improved" rows="2">${esc(wk.answers?.improved ?? "")}</textarea></label>
          <label class="f">What remained difficult?<textarea name="difficult" rows="2">${esc(wk.answers?.difficult ?? "")}</textarea></label>
          <label class="f">Focus for next week<textarea name="next_focus" rows="2">${esc(wk.answers?.next_focus ?? "")}</textarea></label>
          <span class="jr-save wsave" aria-live="polite"></span><p class="jr-small jr-muted">${esc(wk.rule)}</p></div>
        <div class="jr-card"><h3>Sessions</h3>${sess.sessions.length ? `<ul class="jr-list">${sess.sessions.map((s) => `<li class="jr-small">${new Date(s.started_at).toLocaleString()} · ${esc(s.status)} · ${s.summary?.trades ?? 0} trades · ${fmtSignedMoney(s.summary?.net_pnl)}${s.data?.objective ? ` · ${esc(s.data.objective)}` : ""}</li>`).join("")}</ul>` : '<p class="jr-muted">No sessions yet. Start one from the journal sidebar.</p>'}</div>
      </div>`;
    const auto = createAutosave({
      key: `week:${week}`, save: (v) => api.saveWeek(week, v),
      onState: (s, err) => { const x = main.querySelector(".wsave"); if (x) { x.className = `jr-save wsave ${s}`; x.textContent = s === "failed" ? `${SAVE_TEXT.failed}: ${err?.message}` : SAVE_TEXT[s]; } },
    });
    main.querySelectorAll("textarea[name]").forEach((t) => {
      t.oninput = () => { const v = {}; main.querySelectorAll("textarea[name]").forEach((x) => { if (x.value.trim()) v[x.name] = x.value; }); auto.change(v); };
    });
    detail = { destroy: () => auto.flush() };
    main.querySelectorAll(".wv").forEach((b) => {
      b.onclick = () => {
        const [y, n] = week.split("-W").map(Number);
        const jan4 = new Date(Date.UTC(y, 0, 4));
        const mon = new Date(jan4); mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (n - 1) * 7 + 7 * +b.dataset.d);
        progress(isoWeek(mon.toISOString().slice(0, 10)));
      };
    });
    main.querySelector(".newobj").onclick = () => openDialog("New objective", `<label class="f">Objective<input name="description" maxlength="200" placeholder="e.g. Set a stop loss with every order"></label>
      <label class="f">How will you know? (optional)<textarea name="criterion" rows="2" maxlength="500"></textarea></label>`, {
      onOk: async (r) => { const f = readFields(r); await api.createObjective({ description: f.description, criterion: f.criterion }); progress(); },
    });
    main.querySelectorAll(".ocur").forEach((b) => { b.onclick = async () => { await api.updateObjective(b.dataset.id, { make_current: true }); await store.loadPrefs(); progress(); }; });
    main.querySelectorAll(".odone").forEach((b) => { b.onclick = async () => { await api.updateObjective(b.dataset.id, { status: "completed" }); progress(); }; });
    main.querySelectorAll(".orefl").forEach((b) => {
      b.onclick = () => openDialog("Reflect on this objective", '<label class="f">How is it going?<textarea name="reflection" rows="3" maxlength="2000"></textarea></label>', {
        onOk: async (r) => { await api.updateObjective(b.dataset.id, { reflection: readFields(r).reflection }); progress(); },
      });
    });
  }

  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b) return;
    if (b.dataset.status) { filters.status = b.dataset.status; filters.offset = 0; }
    show(b.dataset.go);
  });

  return {
    open, close,
    get isOpen() { return !root.hidden; },
    refresh() { if (!root.hidden && ["overview", "trades", "calendar"].includes(section)) show(section, arg); },
    el: root,
  };
}

