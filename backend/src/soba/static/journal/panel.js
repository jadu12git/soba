// The compact journal in the right sidebar (under Market Watch). Three tabs:
//   Trades   this period's numbers, trades waiting for a review, recent trades, your session
//   Notes    quick notes (also on an open position), today's plan and reflection
//   Review   review the next unreviewed trade right here, in under a minute
// "Open full journal" opens the full workspace on top of the page; the chart keeps running.

import { EMOTIONS, cap, esc, fmtMoney, fmtR, fmtSignedMoney, fmtSim, outcomeHtml, renderMarkdown, statusHtml, today } from "./model.js";
import { renderReviewForm } from "./review-form.js";
import { createAutosave, SAVE_TEXT } from "./autosave.js";
import { options } from "./ui.js";
import { relTime } from "./ui.js";

const TABS = [["trades", "Trades"], ["notes", "Notes"], ["review", "Review"]];
const TAB_KEY = "soba.journalPanel.v1";

export function createJournalPanel(el, ctx) {
  const { api, store } = ctx;
  let tab = "trades";
  try { tab = JSON.parse(localStorage.getItem(TAB_KEY) ?? "{}").tab ?? "trades"; } catch { /* default */ }
  let data = { overview: null, list: null, notes: [], day: null, active: null };
  let reviewForm = null, reviewIdx = 0, loading = null, retry = 0;

  el.innerHTML = `<div class="jr">
    <div class="jr-head"><h2>Journal</h2><span class="jr-pill sim" title="Everything here is about simulated practice trading">Simulated</span>
      <button type="button" class="jr-ibtn full">Open full journal</button></div>
    <div class="jr-tabs" role="tablist" aria-label="Journal">${TABS.map(([id, l]) => `<button type="button" role="tab" data-tab="${id}" id="jr-tab-${id}" aria-controls="jr-panel">${l}${id === "review" ? '<span class="count" hidden></span>' : ""}</button>`).join("")}</div>
    <div class="jr-body" id="jr-panel" role="tabpanel"></div></div>`;
  const body = el.querySelector(".jr-body");
  el.querySelector(".full").onclick = () => ctx.openWorkspace("overview");
  el.querySelectorAll("[data-tab]").forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
  el.querySelector(".jr-tabs").addEventListener("keydown", (e) => {
    const i = TABS.findIndex(([id]) => id === tab);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const n = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
      setTab(n); el.querySelector(`[data-tab=${n}]`).focus();
    }
  });

  function setTab(t) {
    reviewForm?.flush(); reviewForm = null;
    tab = t;
    try { localStorage.setItem(TAB_KEY, JSON.stringify({ tab })); } catch { /* private mode */ }
    el.querySelectorAll("[data-tab]").forEach((b) => { b.setAttribute("aria-selected", String(b.dataset.tab === tab)); b.tabIndex = b.dataset.tab === tab ? 0 : -1; });
    body.setAttribute("aria-labelledby", `jr-tab-${tab}`);
    render();
  }

  async function load() {
    const aid = ctx.accountId();
    if (!aid) {   // the practice account is still connecting: try again shortly
      data = { ...data, overview: null, list: null }; render();
      clearTimeout(retry); retry = setTimeout(load, 1500);
      return;
    }
    loading ??= (async () => {
      try {
        const scope = { account_id: aid };
        const day = today(store.prefs.timezone);
        const [overview, list, unrev, sessions, notes, dayData] = await Promise.all([
          api.overview(scope),
          api.entries({ ...scope, limit: 8 }),
          api.entries({ ...scope, status: "not_reviewed,draft,in_progress", sort: "closed", dir: "asc", limit: 20 }),
          api.sessions(),
          api.notes({ limit: 20 }),
          api.day(day, aid),
        ]);
        data = { overview, list, unrev, active: sessions.active, notes: notes.notes, day: dayData };
        const c = el.querySelector(".count");
        c.hidden = !overview.unreviewed; c.textContent = overview.unreviewed;
        c.setAttribute("aria-label", `${overview.unreviewed} trades need a review`);
      } catch (e) { data.error = e.message; }
      finally { loading = null; }
      render();
    })();
    return loading;
  }

  const row = (e) => `<li><button type="button" class="jr-row" data-entry="${esc(e.id)}">
      <span class="sym">${esc(e.facts.symbol)} <span class="jr-muted jr-small">${esc(e.facts.direction === "long" ? "Long" : "Short")} ${esc(e.facts.quantity)}</span></span>${outcomeHtml(e.facts)}
      <span class="meta">${relTime(e.closed_at)} · ${fmtR(e.facts.r_multiple)}</span>${statusHtml(e.status)}</button></li>`;

  function tradesTab() {
    const o = data.overview;
    if (!o) return `<div class="jr-empty">${data.error ? esc(data.error) : "Loading your journal…"}</div>`;
    const sess = data.active;
    const obj = o.objective;
    const posList = (ctx.tradingState()?.positions ?? []);
    return `
      <div class="jr-small jr-muted">${esc(o.scope?.label ?? "")}</div>
      <div class="jr-stats">
        <div class="jr-stat"><b>${o.trades}</b><span>trades</span></div>
        <div class="jr-stat"><b>${fmtSignedMoney(o.net_pnl)}</b><span>net P&amp;L</span></div>
        <div class="jr-stat"><b>${o.win_rate == null ? "—" : o.win_rate + "%"}</b><span>win rate</span></div>
        <div class="jr-stat"><b>${o.avg_r == null ? "—" : fmtR(o.avg_r)}</b><span>avg R (${o.r_trades} with a stop)</span></div>
        <div class="jr-stat"><b>${o.reviewed}/${o.completed}</b><span>reviewed</span></div>
      </div>
      ${o.unreviewed ? `<button type="button" class="jr-btn goreview">Review ${o.unreviewed} trade${o.unreviewed > 1 ? "s" : ""}</button>` : (o.trades ? '<div class="jr-small jr-muted">✓ Every trade is reviewed.</div>' : "")}
      <div class="jr-card"><h3>Session <span class="grow"></span>${sess ? `<span class="jr-pill">Active since ${relTime(sess.started_at)}</span>` : ""}</h3>
        ${sess ? `<div class="jr-small">${esc(sess.data?.objective || "No objective written.")}</div>
          <div class="jr-small jr-muted">${sess.summary?.trades ?? 0} trades closed in this session · ${fmtSignedMoney(sess.summary?.net_pnl)}</div>
          <button type="button" class="jr-ibtn endsess" style="margin-top:6px">Finish session…</button>`
        : `<div class="jr-small jr-muted">A session groups a stretch of practice with a goal and a short reflection at the end.</div>
          <button type="button" class="jr-ibtn startsess" style="margin-top:6px">Start a session…</button>`}</div>
      ${obj ? `<div class="jr-card"><h3>Current objective</h3><div>${esc(obj.description)}</div>${obj.progress_by_week?.length ? `<div class="jr-small jr-muted">This week: recorded in ${obj.progress_by_week.at(-1).count} of ${obj.progress_by_week.at(-1).of} reviewed trades</div>` : ""}</div>` : ""}
      ${posList.length ? `<div class="jr-card"><h3>Open positions</h3><ul class="jr-list">${posList.map((p) => `<li style="display:flex;gap:6px;align-items:center"><span style="flex:1">${esc(p.symbol)} ${esc(p.direction === "long" || p.side === "long" ? "Long" : "Short")} ${esc(p.quantity)}</span><button type="button" class="jr-ibtn posnote" data-pos="${esc(p.id)}">Note</button></li>`).join("")}</ul></div>` : ""}
      <div class="jr-card"><h3>Recent trades</h3>${data.list?.entries?.length ? `<ul class="jr-list">${data.list.entries.map(row).join("")}</ul>` : '<div class="jr-empty">Closed trades appear here automatically, with the broker\'s numbers. Nothing to type.</div>'}</div>`;
  }

  function notesTab() {
    const day = data.day;
    const before = day?.data?.before ?? {}, after = day?.data?.after ?? {};
    const positions = ctx.tradingState()?.positions ?? [];
    return `
      <div class="jr-card"><h3>Quick note</h3>
        <textarea class="qn" rows="3" maxlength="4000" placeholder="What are you seeing or feeling right now?" aria-label="Quick note"></textarea>
        <div class="jr-grid2" style="margin-top:6px">
          <label>About<select class="qpos"><option value="">General</option>${positions.map((p) => `<option value="${esc(p.id)}">Open ${esc(p.symbol)} position</option>`).join("")}</select></label>
          <label>Feeling (optional)<select class="qemo">${options(EMOTIONS, "")}</select></label>
        </div>
        <div style="display:flex;gap:6px;align-items:center;margin-top:6px"><button type="button" class="jr-btn addnote">Add note</button><span class="jr-small jr-muted qst" aria-live="polite"></span></div>
        <div class="jr-small jr-muted">Notes record the simulated time${positions.length ? " and, for a position, its price" : ""}.</div></div>
      <div class="jr-card"><h3>Today's plan <span class="grow"></span><span class="jr-small" style="text-transform:none">${esc(day?.day ?? "")}</span></h3>
        <textarea class="dplan" rows="2" maxlength="4000" aria-label="Today's objective" placeholder="Today's objective">${esc(before.objective ?? "")}</textarea>
        <span class="jr-save dsave" aria-live="polite"></span>
        <h3 style="margin-top:8px">End-of-day reflection</h3>
        <textarea class="drefl" rows="2" maxlength="4000" aria-label="What did you learn today?" placeholder="What did you learn today?">${esc(after.learned ?? "")}</textarea>
        <button type="button" class="jr-ibtn openday" style="margin-top:6px">Full daily journal</button></div>
      <div class="jr-card"><h3>Recent notes</h3>${data.notes.length ? data.notes.map((n) => `<p class="jr-note"><span class="when">${relTime(n.created_at)}${n.symbol ? ` · ${esc(n.symbol)}` : ""}${n.price ? ` @ ${esc(n.price)}` : ""}${n.sim_t ? ` · ${fmtSim(n.sim_t)}` : ""}${n.emotion ? ` · feeling ${esc(n.emotion)}` : ""} · ${esc(n.kind)}</span>
        <span class="jr-md">${renderMarkdown(n.body)}</span> <button type="button" class="jr-ibtn delnote" data-id="${esc(n.id)}" aria-label="Delete note" style="padding:0 5px">✕</button></p>`).join("") : '<div class="jr-empty">No notes yet.</div>'}</div>`;
  }

  async function reviewTab() {
    const list = data.unrev?.entries ?? [];
    if (!data.unrev) return '<div class="jr-empty">Loading…</div>';
    if (!list.length) return '<div class="jr-empty">✓ All caught up: every closed trade has a review.<br>New trades show up here when they close.</div>';
    reviewIdx = Math.min(reviewIdx, list.length - 1);
    return `<div class="jr-small jr-muted">Trade ${reviewIdx + 1} of ${list.length} waiting</div><div class="rvbox"><div class="jr-empty">Loading trade…</div></div>
      <div style="display:flex;gap:6px"><button type="button" class="jr-ibtn prev"${reviewIdx ? "" : " disabled"}>← Previous</button><button type="button" class="jr-ibtn next"${reviewIdx < list.length - 1 ? "" : " disabled"}>Skip →</button><span style="flex:1"></span><button type="button" class="jr-ibtn detail">Open in full journal</button></div>`;
  }

  async function mountReview() {
    const list = data.unrev?.entries ?? [];
    const box = body.querySelector(".rvbox");
    if (!box || !list.length) return;
    const e = await api.entry(list[reviewIdx].id);
    if (tab !== "review") return;
    const f = e.facts;
    box.innerHTML = `<div class="jr-card"><div style="display:flex;justify-content:space-between;gap:6px"><b>${esc(f.symbol)} ${esc(f.direction === "long" ? "Long" : "Short")} ${esc(f.quantity)}</b>${outcomeHtml(f)}</div>
      <div class="jr-small jr-muted">${esc(f.entry_price)} → ${esc(f.exit_price)} · ${fmtR(f.r_multiple)} · risk ${f.planned_risk ? fmtMoney(f.planned_risk) : "unknown (no stop)"} · ${esc(e.assessment?.summary?.text ?? "")}</div>
      ${f.outcome === "loss" && ctx.learning() ? '<div class="jr-learn" style="margin-top:6px">A loss is information, not a verdict. Was it the loss you planned?</div>' : ""}</div><div class="form"></div>`;
    reviewForm = renderReviewForm(box.querySelector(".form"), {
      entry: e, catalog: store.catalog, tags: store.tags, setups: store.setups, api, mode: "quick", say: ctx.say,
      onTag: (t) => store.addTag(t),
      onSaved: async (saved, complete) => { ctx.say?.(complete ? "Review saved." : "Saved: finish it later."); ctx.changed?.(saved); await load(); },
    });
  }

  async function render() {
    el.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    if (!ctx.accountId()) { body.innerHTML = '<div class="jr-empty">Connecting to your practice account…</div>'; return; }
    if (tab === "trades") body.innerHTML = tradesTab();
    else if (tab === "notes") { body.innerHTML = notesTab(); wireNotes(); }
    else { body.innerHTML = await reviewTab(); mountReview().catch((e) => { body.querySelector(".rvbox").innerHTML = `<div class="jr-warn">${esc(e.message)}</div>`; }); }
  }

  function wireNotes() {
    const day = data.day?.day;
    if (!day) return;
    const auto = createAutosave({
      key: `day:${day}`,
      save: (v) => api.saveDay(day, v),
      onState: (s, err) => { const x = body.querySelector(".dsave"); if (x) { x.className = `jr-save dsave ${s}`; x.textContent = s === "failed" ? `${SAVE_TEXT.failed}: ${err?.message}` : SAVE_TEXT[s]; } },
    });
    const sync = () => {
      const d = structuredClone(data.day.data ?? {});
      d.before = { ...(d.before ?? {}), objective: body.querySelector(".dplan").value };
      d.after = { ...(d.after ?? {}), learned: body.querySelector(".drefl").value };
      for (const s of ["before", "after"]) for (const k of Object.keys(d[s])) if (d[s][k] === "") delete d[s][k];
      data.day.data = d;
      auto.change(d);
    };
    body.querySelector(".dplan").oninput = sync;
    body.querySelector(".drefl").oninput = sync;
  }

  body.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.entry) ctx.openWorkspace("trade", b.dataset.entry);
    else if (b.classList.contains("goreview")) setTab("review");
    else if (b.classList.contains("startsess")) ctx.startSession(() => load());
    else if (b.classList.contains("endsess")) ctx.finishSession(data.active, () => load());
    else if (b.classList.contains("posnote")) { setTab("notes"); body.querySelector(".qpos").value = b.dataset.pos; body.querySelector(".qn").focus(); }
    else if (b.classList.contains("openday")) ctx.openWorkspace("daily", data.day?.day);
    else if (b.classList.contains("detail")) ctx.openWorkspace("trade", data.unrev.entries[reviewIdx].id);
    else if (b.classList.contains("prev")) { reviewForm?.flush(); reviewIdx--; render(); }
    else if (b.classList.contains("next")) { reviewForm?.flush(); reviewIdx++; render(); }
    else if (b.classList.contains("delnote")) {
      await api.deleteNote(b.dataset.id);
      data.notes = data.notes.filter((n) => n.id !== b.dataset.id); render();
    } else if (b.classList.contains("addnote")) {
      const text = body.querySelector(".qn").value.trim(), emotion = body.querySelector(".qemo").value, pos = body.querySelector(".qpos").value;
      if (!text && !emotion) return;
      b.disabled = true;
      try {
        const n = await api.addNote({ kind: pos ? "position" : emotion && !text ? "emotion" : "quick", body: text, emotion: emotion || null, position_id: pos || null, account_id: ctx.accountId() });
        data.notes = [n, ...data.notes];
        render();
        body.querySelector(".qst").textContent = "Note saved.";
      } catch (err) { body.querySelector(".qst").textContent = err.message; b.disabled = false; }
    }
  });

  setTab(tab);
  return {
    refresh: () => load(),
    flush: () => reviewForm?.flush(),
    showReview() { setTab("review"); },
  };
}
