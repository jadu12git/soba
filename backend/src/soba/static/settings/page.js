// The settings page: every category, searchable, over the chart like the other full pages. The
// chart, the market and your orders keep running underneath. The rows come from the registry; the
// larger tools (accounts, risk rules, devices, ...) are panels. A panel that fails shows its own
// message and the rest of the page keeps working.

import { esc } from "../marketwatch/ui.js";
import { buildIndex, search, SUGGESTIONS } from "./search.js";
import { settingRow, zoneList } from "./controls.js";
import { chartPreview } from "./preview.js";
import { GEAR } from "./styles.js";
import * as look from "./look.js";
import * as accounts from "./accounts.js";
import * as personal from "./personal.js";
import { practicePanel } from "./practice.js";

const PANELS = {
  workspaces: look.workspacesPanel, chart_templates: look.chartTemplatesPanel, drawing_styles: look.drawingStylesPanel, drawing_shortcuts: look.favoriteToolsPanel, indicator_templates: look.indicatorTemplatesPanel, strategies: look.strategiesPanel,
  shortcuts: look.shortcutsPanel, accounts: accounts.accountsPanel, practice_markets: practicePanel, risk: accounts.riskPanel, journal_templates: look.journalTemplatesPanel, analytics_cards: look.analyticsCardsPanel, conversations: personal.conversationsPanel,
  profile: personal.profilePanel, sessions: personal.sessionsPanel, history: personal.historyPanel, delete_account: personal.deletePanel, data_overview: personal.dataPanel, export: personal.exportPanel, transfer: personal.transferPanel, reset: personal.resetPanel,
  storage: personal.storagePanel, contrast_check: look.accessInfoPanel, language: look.languagePanel, about: look.aboutPanel, guide: look.guidePanel, feedback: look.feedbackPanel,
};
// Panels that belong above the rows of their page.
const FIRST = new Set(["workspaces", "accounts", "practice_markets", "risk", "shortcuts", "profile", "sessions", "guide"]);
/** What the settings can't do yet, said where somebody would look for it. */
const NOTES = {
  layout: "One chart at a time: several charts next to each other aren't available yet.",
  trading: "Amounts are in virtual US dollars. SOBA has no currency conversion.",
  notifications: "Messages appear in SOBA, and in your device if you allow it below, while SOBA is open. There is no e-mail and no push service. Order rejections and margin warnings always appear.",
  indicators: "A calculation is never changed by a setting on this page, only what a new indicator starts with and what is shown.",
  security: "SOBA has no password, e-mail sign-in, two-step sign-in or passkey yet.",
};

export function createPage(env) {
  const { store, registry } = env, index = buildIndex(registry), root = document.createElement("div");
  root.className = "jr-ws st-ws"; root.hidden = true;
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Settings");
  root.innerHTML = `<div class="jr-ws-top st-top"><h1 style="display:flex;gap:8px;align-items:center"><span class="st-gear">${GEAR}</span>Settings</h1>
      <div class="st-find"><input type="search" placeholder="Search settings" aria-label="Search settings" role="combobox" aria-expanded="false" aria-controls="st-hits" aria-autocomplete="list" autocomplete="off"><ul class="st-hits" id="st-hits" role="listbox" aria-label="Settings found" hidden></ul></div>
      <span class="grow"></span><span class="st-state" role="status"></span><button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Setting categories">${registry.groups.map((g) => `<h4 class="grp">${esc(g.title)}</h4>${g.categories.map((c) => `<button type="button" data-cat="${c}">${esc(registry.categories[c].title)}</button>`).join("")}`).join("")}</nav><main class="jr-ws-content" tabindex="-1"></main></div>`;
  document.body.append(root);
  const main = root.querySelector("main"), find = root.querySelector(".st-find input"), hits = root.querySelector("#st-hits"), stateEl = root.querySelector(".st-state");
  let category = "general", rows = [], live = [], before = null, found = [], sel = -1, showing = 0;

  // ---- status -------------------------------------------------------------------------------------
  function status() {
    const s = store.status;
    stateEl.textContent = { loading: "Loading your settings…", saving: "Saving…", saved: "✓ Saved", offline: `No connection. ${s.waiting ? `${s.waiting} change${s.waiting === 1 ? "" : "s"} wait here and ${s.waiting === 1 ? "is" : "are"} sent later.` : "Changes will wait here."}`, problem: "The server can't save settings now. Your changes wait here." }[s.state];
    stateEl.classList.toggle("warn", s.state === "offline" || s.state === "problem");
  }
  store.onChange((changed) => { status(); if (!root.hidden) for (const r of rows) r.sync(changed.has(r.dataset.setting)); });
  status();

  // ---- a category -----------------------------------------------------------------------------------
  function section(title, items) {
    const s = document.createElement("section"); s.className = "st-sec";
    if (title) s.append(Object.assign(document.createElement("h3"), { textContent: title }));
    for (const d of items) { const r = settingRow(d, env); rows.push(r); s.append(r); }
    return s;
  }
  function panel(p, arg) {
    const s = document.createElement("section"); s.className = "st-sec pad"; s.dataset.panel = p.id;
    s.innerHTML = `<h3 tabindex="-1">${esc(p.title)}</h3><p>${esc(p.desc)}</p><div class="pb"><p class="st-small" role="status">Loading…</p></div>`;
    const my = showing, body = s.querySelector(".pb");
    const load = async () => {
      try { const h = await PANELS[p.id](body, env, arg); if (h?.destroy) { if (my === showing) live.push(h); else h.destroy(); } }
      catch (e) {
        if (!body.isConnected) return;
        console.warn(`settings: ${p.id}`, e);
        body.innerHTML = `<p class="st-e bad" role="alert">This part can't be shown now: ${esc(e.message)}</p><button type="button" class="jr-ibtn">Try again</button>`;
        body.querySelector("button").onclick = load;
      }
    };
    return [s, load];
  }
  function show(cat, { setting = null, panel: only = null, arg = null } = {}) {
    if (!registry.categories[cat]) cat = "general";
    showing++; for (const h of live) h.destroy(); live = []; rows = []; category = cat;
    root.querySelectorAll("[data-cat]").forEach((b) => { if (b.dataset.cat === cat) { b.setAttribute("aria-current", "page"); b.scrollIntoView?.({ block: "nearest", inline: "nearest" }); } else b.removeAttribute("aria-current"); });
    const c = registry.categories[cat], defs = registry.settings.filter((s) => !s.hidden && (s.category === cat || s.also?.includes(cat)));
    main.innerHTML = `<div><h2>${esc(c.title)}</h2><p class="st-small" style="margin:4px 0 0;font-size:calc(13px*var(--fs,1))">${esc(c.desc)}</p>${NOTES[cat] ? `<p class="st-small" style="margin:6px 0 0">${esc(NOTES[cat])}</p>` : ""}</div>`;
    main.scrollTop = 0;
    const loads = [], mine = registry.panels.filter((p) => p.category === cat), put = (p) => { const [el, load] = panel(p, p.id === only ? arg : null); main.append(el); loads.push(load); };
    if (cat === "chart") { const h = chartPreview(main, env); if (h) live.push(h); }
    mine.filter((p) => FIRST.has(p.id)).forEach(put);
    // Rows of this category by section; rows of other categories that also belong here, by theirs.
    const groups = new Map();
    for (const d of defs) { const k = d.category === cat ? d.section : registry.categories[d.category].title; groups.set(k, [...(groups.get(k) ?? []), d]); }
    for (const [title, items] of groups) main.append(section(title, items));
    mine.filter((p) => !FIRST.has(p.id)).forEach(put);
    loads.forEach((f) => f());
    if (setting) mark(rows.find((r) => r.dataset.setting === setting));
    else if (only) { const p = main.querySelector(`[data-panel="${only}"]`); if (p && mine.length + groups.size > 1) p.scrollIntoView({ block: "start" }); p?.querySelector("h3").focus({ preventScroll: true }); }
    else main.focus({ preventScroll: true });
  }
  function mark(row) {
    if (!row) return;
    row.scrollIntoView({ block: "center" }); row.classList.add("hit");
    row.querySelector(".st-c :is(input, select, button)")?.focus({ preventScroll: true });
    setTimeout(() => row.classList.remove("hit"), 2600);
  }

  // ---- search ----------------------------------------------------------------------------------------
  function paint() {
    const q = find.value.trim();
    found = q ? search(index, q) : []; sel = found.length ? Math.max(0, Math.min(sel, found.length - 1)) : -1;
    hits.hidden = !q; find.setAttribute("aria-expanded", String(!!q));
    hits.innerHTML = found.length ? found.map((e, i) => `<li role="option" id="st-hit-${i}" data-i="${i}" aria-selected="${i === sel}">${esc(e.title)}<small>${esc(e.where)}</small></li>`).join("")
      : q ? `<li role="option" aria-disabled="true" style="cursor:default">Nothing found for “${esc(q)}”.<small>Try one of these: ${SUGGESTIONS.map((s) => `<button type="button" class="jr-ibtn" data-q="${esc(s)}" style="margin:3px 3px 0 0">${esc(s)}</button>`).join("")}</small></li>` : "";
    if (sel >= 0) { find.setAttribute("aria-activedescendant", `st-hit-${sel}`); hits.querySelector(`#st-hit-${sel}`)?.scrollIntoView({ block: "nearest" }); } else find.removeAttribute("aria-activedescendant");
  }
  const jump = (e) => { find.value = ""; paint(); target(e.kind === "setting" ? { setting: e.id } : e.kind === "panel" ? { panel: e.id } : { category: e.id }); };
  find.oninput = () => { sel = 0; paint(); };
  find.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (found.length) { sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length; paint(); } }
    else if (e.key === "Enter" && found[sel]) { e.preventDefault(); jump(found[sel]); }
    else if (e.key === "Escape" && find.value) { e.preventDefault(); e.stopPropagation(); find.value = ""; paint(); }
  };
  hits.onpointerdown = (e) => { e.preventDefault(); const q = e.target.closest("[data-q]")?.dataset.q, i = e.target.closest("[data-i]")?.dataset.i; if (q) { find.value = q; sel = 0; paint(); } else if (i !== undefined) jump(found[+i]); };
  find.onblur = () => setTimeout(() => { if (document.activeElement !== find) hits.hidden = true; }, 100);
  find.onfocus = () => { if (find.value) paint(); };

  // ---- open, close -------------------------------------------------------------------------------------
  function target({ category: c = null, setting = null, panel: p = null, arg = null } = {}) {
    const cat = c ?? (setting ? store.defs.get(setting)?.category : null) ?? registry.panels.find((x) => x.id === p)?.category ?? category;
    show(cat, { setting, panel: p, arg });
  }
  function open(t = {}) {
    if (root.hidden) before = document.activeElement;
    zoneList();
    // Above any other full page, so that a link from there works.
    root.hidden = false; document.body.append(root); target(t);
    // Other parts of SOBA write their own preferences too: look at the newest ones.
    store.load().catch(() => {});
  }
  function close() {
    if (root.hidden) return;
    showing++; for (const h of live) h.destroy(); live = []; rows = []; main.innerHTML = ""; root.hidden = true;
    store.flush().catch(() => {});
    if (before?.isConnected) before.focus?.();
  }
  root.querySelector(".close").onclick = close;
  root.querySelectorAll("[data-cat]").forEach((b) => (b.onclick = () => show(b.dataset.cat)));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".jr-dlg-back, .trd-modal, .st-pal-back")) { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key !== "Tab") return;
    const f = [...root.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")].filter((x) => !x.disabled && x.offsetParent !== null);
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  });
  return { open, close, show, focusSearch: () => find.focus(), index, get isOpen() { return !root.hidden; }, get category() { return category; }, refresh: () => show(category), root };
}
