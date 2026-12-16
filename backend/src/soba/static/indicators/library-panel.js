// The Indicators library: the dialog that opens from the "Indicators" button in the chart header.
// Search, sections on the left (Favorites, Recently used, On this chart, categories, Templates),
// results on the right. Clicking a result applies it to the chart with its default settings and
// keeps the dialog open, so several can be added in a row.
//
// Keyboard: typing goes to the search box. ArrowDown/ArrowUp move through the results, Enter adds
// the highlighted one, "i" (or ArrowRight) opens its description, Escape closes the description
// and then the dialog. Tab stays inside the dialog while it is open.

import { CATEGORIES, allIndicators, searchIndicators, getIndicator, blocker } from "./registry.js";
import { SOURCES } from "./math.js";

const CSS = `
  .indlib-backdrop { position:fixed; inset:0; z-index:50; background:rgba(8,10,14,.55); display:grid; place-items:center;
    opacity:0; transition:opacity .14s ease; padding:16px; }
  .indlib-backdrop.open { opacity:1; }
  .indlib { color-scheme:light; width:min(860px, 100%); height:min(620px, calc(100vh - 32px)); display:flex; flex-direction:column;
    background:#fff; color:#1d1f24; border-radius:14px; border-top:4px solid #ff7a1a; overflow:hidden;
    box-shadow:0 24px 60px rgba(0,0,0,.5); transform:translateY(8px) scale(.985); transition:transform .14s ease;
    font:13px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  .indlib-backdrop.open .indlib { transform:none; }
  .indlib header { display:flex; align-items:center; gap:10px; padding:14px 16px 10px; background:#fff; border:none; }
  .indlib h2 { margin:0; font-size:16px; font-weight:650; flex:1; }
  .indlib .sim { font-size:11px; font-weight:600; color:#e5620a; background:#fff1e6; border-radius:5px; padding:2px 6px; }
  .indlib .x { width:30px; height:30px; border:none; background:transparent; border-radius:8px; cursor:pointer; color:#5b6270; font-size:20px; line-height:1; }
  .indlib .x:hover { background:#fff1e6; color:#e5620a; }
  .indlib-search { margin:0 16px 10px; position:relative; }
  .indlib-search input { width:100%; padding:9px 12px 9px 34px; border-radius:9px; border:1px solid #d9dce2; background:#fafafa;
    font:inherit; font-size:14px; color:#1d1f24; }
  .indlib-search input:focus { outline:none; border-color:#ff7a1a; box-shadow:0 0 0 3px #fff1e6; background:#fff; }
  .indlib-search svg { position:absolute; left:11px; top:50%; transform:translateY(-50%); width:16px; height:16px; color:#8a8f99; }
  .indlib-body { flex:1; display:flex; min-height:0; border-top:1px solid #eceef2; }
  .indlib nav { width:200px; flex:none; overflow-y:auto; padding:8px; border-right:1px solid #eceef2; background:#fbfbfc; }
  .indlib nav button { display:flex; justify-content:space-between; width:100%; padding:7px 10px; border:none; border-radius:8px;
    background:transparent; color:#1d1f24; font:inherit; text-align:left; cursor:pointer; }
  .indlib nav button:hover, .indlib nav button:focus-visible { background:#fff1e6; outline:none; }
  .indlib nav button[aria-current="true"] { background:#ff7a1a; color:#fff; font-weight:600; }
  .indlib nav button .n { color:#8a8f99; font-size:11px; }
  .indlib nav button[aria-current="true"] .n { color:#fff; }
  .indlib nav hr { border:none; border-top:1px solid #eceef2; margin:6px 4px; }
  .indlib-results { flex:1; overflow-y:auto; padding:8px; overscroll-behavior:contain; }
  .indlib-results h3 { margin:6px 8px; font-size:11px; color:#8a8f99; text-transform:uppercase; letter-spacing:.04em; font-weight:600; }
  .indlib-item { display:flex; align-items:flex-start; gap:8px; padding:8px; border-radius:9px; cursor:pointer; }
  .indlib-item:hover, .indlib-item.active { background:#fff1e6; }
  .indlib-item.active { box-shadow:inset 3px 0 0 #ff7a1a; }
  .indlib-item[aria-disabled="true"] { cursor:not-allowed; opacity:.6; }
  .indlib-item .main { flex:1; min-width:0; }
  .indlib-item .title { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; font-weight:600; }
  .indlib-item .abbr { font-size:11px; font-weight:600; color:#e5620a; border:1px solid #ffd2b0; border-radius:4px; padding:0 5px; }
  .indlib-item .tag { white-space:nowrap; font-size:10px; font-weight:600; color:#5b6270; background:#eceef2; border-radius:4px; padding:1px 5px; text-transform:uppercase; }
  .indlib-item .desc { color:#5b6270; margin-top:2px; }
  .indlib-item .why { color:#b44a00; margin-top:3px; font-size:12px; }
  .indlib-item .count { font-size:11px; color:#fff; background:#ff7a1a; border-radius:9px; padding:0 6px; }
  .indlib-ib { width:28px; height:28px; flex:none; border:none; border-radius:7px; background:transparent; color:#8a8f99; cursor:pointer;
    display:grid; place-items:center; }
  .indlib-ib:hover, .indlib-ib:focus-visible { background:#ffe3cc; color:#e5620a; outline:none; }
  .indlib-ib[aria-pressed="true"] { color:#ff7a1a; }
  .indlib-ib svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linejoin:round; stroke-linecap:round; }
  .indlib-ib[aria-pressed="true"] svg { fill:currentColor; }
  .indlib-doc { margin:2px 8px 10px 44px; padding:10px 12px; background:#fafafa; border-left:3px solid #ff7a1a; border-radius:6px; color:#3a3f49; }
  .indlib-doc dl { display:grid; grid-template-columns:max-content 1fr; gap:3px 12px; margin:8px 0 0; font-size:12px; }
  .indlib-doc dt { color:#8a8f99; }
  .indlib-doc dd { margin:0; }
  .indlib-empty { padding:40px 20px; text-align:center; color:#8a8f99; }
  .indlib-empty b { display:block; color:#3a3f49; margin-bottom:4px; font-size:14px; }
  .indlib footer { background:#fff; display:flex; align-items:center; gap:10px; padding:8px 16px; border-top:1px solid #eceef2; color:#5b6270; font-size:12px; min-height:38px; }
  .indlib footer .status { flex:1; }
  .indlib-tpl { display:flex; gap:6px; margin:8px; }
  .indlib-tpl input { flex:1; padding:6px 9px; border-radius:7px; border:1px solid #d9dce2; font:inherit; }
  .indlib-tpl input:focus { outline:none; border-color:#ff7a1a; box-shadow:0 0 0 3px #fff1e6; }
  .indlib-btn { padding:6px 12px; border-radius:7px; border:1px solid #ff7a1a; background:#ff7a1a; color:#fff; font:inherit; font-weight:600; cursor:pointer; }
  .indlib-btn.ghost { background:#fff; color:#e5620a; }
  .indlib-btn:focus-visible { outline:2px solid #1d1f24; outline-offset:1px; }
  @media (max-width: 640px) {
    .indlib { height:calc(100vh - 32px); }
    .indlib-body { flex-direction:column; }
    .indlib nav { width:auto; display:flex; gap:4px; overflow-x:auto; border-right:none; border-bottom:1px solid #eceef2; padding:6px; flex:none; }
    .indlib nav button { width:auto; white-space:nowrap; gap:6px; }
    .indlib nav hr { display:none; }
    .indlib-doc { margin-left:8px; }
  }
  @media (prefers-reduced-motion: reduce) { .indlib-backdrop, .indlib { transition:none; } }
`;

const STAR = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 1.8l2.2 4.6 5 .6-3.7 3.4 1 5L9 12.9l-4.5 2.5 1-5L1.8 7l5-.6z"/></svg>';
const INFO = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7"/><path d="M9 8v5M9 5.2v.1"/></svg>';
const TRASH = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 5h11M7 5V3.5h4V5M5 5l.8 10h6.4L13 5"/></svg>';
const SEARCH = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M12.2 12.2L16 16"/></svg>';
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const NEED_LABELS = { ohlc: "open/high/low/close", volume: "volume", buyVolume: "buy volume", volumeAtPrice: "volume at each price" };

function addStylesOnce() {
  if (document.getElementById("indicators-library-css")) return;
  const el = document.createElement("style");
  el.id = "indicators-library-css"; el.textContent = CSS;
  document.head.appendChild(el);
}

/**
 * @param state  the indicator state (state.js)
 * @param opts   { onSettings(uid) }
 * Returns { open(section?, docId?), close(), get isOpen }.
 */
export function createLibraryPanel(state, opts = {}) {
  addStylesOnce();
  let root = null, section = "all", query = "", active = 0, openDoc = null, lastFocus = null, status = "";

  const counts = () => {
    const c = { all: allIndicators().length, favorites: state.favorites.length, recent: state.recents.length, applied: state.instances.length, templates: Object.keys(state.templates).length };
    for (const d of allIndicators()) c[d.category] = (c[d.category] ?? 0) + 1;
    return c;
  };

  // The indicator definitions to list for the current section and search.
  function listed() {
    let defs;
    if (section === "favorites") defs = state.favorites.map(getIndicator).filter(Boolean);
    else if (section === "recent") defs = state.recents.map(getIndicator).filter(Boolean);
    else if (section === "all" || section === "applied" || section === "templates") defs = allIndicators();
    else defs = allIndicators().filter((d) => d.category === section);
    if (query) defs = searchIndicators(query, section === "applied" || section === "templates" ? allIndicators() : defs);
    return defs;
  }

  function render() {
    if (!root) return;
    const c = counts();
    const nav = root.querySelector("nav");
    const navButtons = CATEGORIES.map((cat, i) => {
      const sep = i === 4 ? "<hr>" : "";
      return `${sep}<button data-section="${cat.id}" aria-current="${section === cat.id}"><span>${esc(cat.name)}</span><span class="n">${c[cat.id] ?? 0}</span></button>`;
    }).join("");
    nav.innerHTML = navButtons + `<hr><button data-section="templates" aria-current="${section === "templates"}"><span>Templates</span><span class="n">${c.templates}</span></button>`;

    const box = root.querySelector(".indlib-results");
    const searchingAll = query && (section === "applied" || section === "templates");
    if (section === "applied" && !query) box.innerHTML = appliedHtml();
    else if (section === "templates" && !query) box.innerHTML = templatesHtml();
    else {
      const defs = listed();
      active = Math.min(active, Math.max(0, defs.length - 1));
      box.innerHTML = (searchingAll ? `<h3>Results in all indicators</h3>` : "") +
        (defs.length ? defs.map((d, i) => itemHtml(d, i)).join("") : emptyHtml());
    }
    root.querySelector(".status").textContent = status;
    const input = root.querySelector("input[type=search]");
    const act = box.querySelector(".indlib-item.active");
    input.setAttribute("aria-activedescendant", act ? act.id : "");
  }

  function itemHtml(d, i) {
    const why = blocker(d);
    const fav = state.isFavorite(d.id);
    const on = state.instances.filter((x) => x.id === d.id).length;
    const cat = CATEGORIES.find((c) => c.id === d.category)?.name ?? "";
    const doc = openDoc === d.id ? docHtml(d) : "";
    return `<div class="indlib-item${i === active ? " active" : ""}" id="indlib-opt-${d.id}" role="option" aria-selected="${i === active}"
        data-id="${d.id}" ${why ? 'aria-disabled="true"' : ""}>
      <button class="indlib-ib" data-star="${d.id}" aria-pressed="${fav}" title="${fav ? "Remove from" : "Add to"} favorites" aria-label="${fav ? "Remove" : "Add"} ${esc(d.name)} ${fav ? "from" : "to"} favorites">${STAR}</button>
      <div class="main">
        <div class="title">${esc(d.name)} <span class="abbr">${esc(d.shortName)}</span>
          <span class="tag">${d.plot === "overlay" ? "on chart" : "own pane"}</span>${section === "all" || query ? `<span class="tag">${esc(cat)}</span>` : ""}
          ${on ? `<span class="count" title="On the chart ${on}x">${on}</span>` : ""}</div>
        <div class="desc">${esc(d.description)}</div>
        ${why ? `<div class="why">Unavailable: ${esc(why)}</div>` : ""}
      </div>
      <button class="indlib-ib" data-info="${d.id}" aria-expanded="${openDoc === d.id}" title="How it's calculated" aria-label="How ${esc(d.name)} is calculated">${INFO}</button>
    </div>${doc}`;
  }

  function docHtml(d) {
    const inputs = d.inputs.map((i) => `${esc(i.label)} (${i.type === "source" ? SOURCES.map(([, l]) => l).join("/") : i.type === "select" ? i.choices.map(([, l]) => l).join("/") : `default ${i.default}`})`).join(", ");
    const p = Object.fromEntries(d.inputs.map((i) => [i.key, i.default]));
    return `<div class="indlib-doc" role="region" aria-label="About ${esc(d.name)}">${esc(d.doc)}
      <dl><dt>Draws</dt><dd>${d.plot === "overlay" ? "On the price chart" : "In its own pane under the chart"}: ${d.outputs.map((o) => esc(o.title)).join(", ")}</dd>
      <dt>Settings</dt><dd>${inputs}</dd>
      <dt>Data</dt><dd>Simulated market ${d.needs.includes("volumeAtPrice") ? "order flow and candles" : "candles"} (${d.needs.map((n) => NEED_LABELS[n] ?? n).join(", ")}) from Soba's engine, never prices of a chart type like Heikin Ashi</dd>
      <dt>Warm-up</dt><dd>First value after ${d.warmup(p)} candles with default settings; before that it shows nothing</dd>
      <dt>Repainting</dt><dd>${d.repaint === "none" ? "A closed candle's value never changes. The forming candle's value moves with price and is shown in italics until the candle closes." : esc(d.repaintNote)}</dd></dl></div>`;
  }

  function emptyHtml() {
    if (query) return `<div class="indlib-empty"><b>No results for “${esc(query)}”</b>Try a shorter word or an abbreviation like RSI or EMA.</div>`;
    if (section === "favorites") return `<div class="indlib-empty"><b>No favorites yet</b>Click the star next to an indicator to keep it here.</div>`;
    if (section === "recent") return `<div class="indlib-empty"><b>Nothing used yet</b>Indicators you add show up here.</div>`;
    return `<div class="indlib-empty"><b>Coming in a later stage</b>This section is planned and will fill up as it is built. Nothing here is a placeholder you can add by mistake.</div>`;
  }

  function appliedHtml() {
    if (!state.instances.length) return `<div class="indlib-empty"><b>No indicators on the chart</b>Pick one from any section to add it.</div>`;
    return `<h3>On this chart</h3>` + state.instances.map((inst) => {
      const d = getIndicator(inst.id);
      return `<div class="indlib-item" data-uid="${inst.uid}">
        <div class="main"><div class="title">${esc(d.label(inst.params))}${inst.visible ? "" : ' <span class="tag">hidden</span>'}</div>
        <div class="desc">${esc(d.name)} · ${inst.pane === "main" ? "price chart" : "own pane"}</div></div>
        <button class="indlib-btn ghost" data-settings="${inst.uid}">Settings</button>
        <button class="indlib-ib" data-remove="${inst.uid}" title="Remove" aria-label="Remove ${esc(d.label(inst.params))}">${TRASH}</button></div>`;
    }).join("");
  }

  function templatesHtml() {
    const names = Object.keys(state.templates);
    return `<h3>Save the current indicators as a template</h3>
      <form class="indlib-tpl"><input name="tpl" maxlength="40" placeholder="e.g. Momentum setup" aria-label="Template name">
        <button class="indlib-btn" ${state.instances.length ? "" : "disabled"}>Save</button></form>
      <h3>Saved templates</h3>` +
      (names.length ? names.map((n) => {
        const t = state.templates[n];
        const what = t.instances.map((i) => getIndicator(i.id)?.label(i.params)).filter(Boolean).join(", ") || "no indicators";
        return `<div class="indlib-item" data-tpl="${esc(n)}"><div class="main"><div class="title">${esc(n)}</div><div class="desc">${esc(what)}</div></div>
          <button class="indlib-btn ghost" data-apply="${esc(n)}">Apply</button>
          <button class="indlib-ib" data-deltpl="${esc(n)}" title="Delete template" aria-label="Delete template ${esc(n)}">${TRASH}</button></div>`;
      }).join("") : `<div class="indlib-empty"><b>No templates yet</b>Set up indicators the way you like, then save them here to reuse later. Applying a template only changes indicators, never the market.</div>`);
  }

  function add(id) {
    const d = getIndicator(id);
    if (!d || blocker(d)) return;
    const inst = state.add(id);
    status = inst ? `Added ${d.label(inst.params)}` : "Too many indicators on the chart (30 at most).";
    render();
  }

  function onClick(e) {
    const t = e.target;
    if (t.closest(".x") || t === root) return close();
    const nav = t.closest("nav button");
    if (nav) { section = nav.dataset.section; active = 0; openDoc = null; status = ""; render(); return; }
    const star = t.closest("[data-star]");
    if (star) { state.toggleFavorite(star.dataset.star); render(); return; }
    const info = t.closest("[data-info]");
    if (info) { openDoc = openDoc === info.dataset.info ? null : info.dataset.info; render(); return; }
    const settings = t.closest("[data-settings]");
    if (settings) { const uid = settings.dataset.settings; close(); opts.onSettings?.(uid); return; }
    const rm = t.closest("[data-remove]");
    if (rm) { state.remove(rm.dataset.remove); status = "Removed"; render(); return; }
    const apply = t.closest("[data-apply]");
    if (apply) { state.applyTemplate(apply.dataset.apply); status = `Applied template “${apply.dataset.apply}”`; render(); return; }
    const del = t.closest("[data-deltpl]");
    if (del) { state.deleteTemplate(del.dataset.deltpl); render(); return; }
    const item = t.closest(".indlib-item[data-id]");
    if (item && item.getAttribute("aria-disabled") !== "true") {
      active = [...root.querySelectorAll(".indlib-item[data-id]")].indexOf(item);
      add(item.dataset.id);
      root?.querySelector("input[type=search]").focus();   // keep the keyboard working after a click
    }
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (openDoc) { openDoc = null; render(); } else close();
      return;
    }
    if (e.key === "Tab") return trapTab(e);
    const inSearch = e.target.matches("input[type=search]");
    const items = [...root.querySelectorAll(".indlib-item[data-id]")];
    if (!items.length || !(inSearch || e.target.closest(".indlib-results"))) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      render();
      root.querySelector(".indlib-item.active")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && inSearch) {
      e.preventDefault();
      add(items[active]?.dataset.id);
    } else if (inSearch && e.key === "ArrowRight" && e.target.selectionStart === e.target.value.length) {
      openDoc = items[active]?.dataset.id ?? null; render();
    }
  }

  function trapTab(e) {
    const f = [...root.querySelectorAll("button:not([disabled]), input, [tabindex='0']")].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function open(startSection, docId) {
    if (root) close();
    lastFocus = document.activeElement;
    section = startSection ?? (state.favorites.length ? "favorites" : "all");
    query = ""; active = 0; openDoc = docId ?? null; status = "";
    root = document.createElement("div");
    root.className = "indlib-backdrop";
    root.innerHTML = `<div class="indlib" role="dialog" aria-modal="true" aria-labelledby="indlib-title">
      <header><h2 id="indlib-title">Indicators, metrics &amp; strategies</h2><span class="sim">Simulated market data</span>
        <button class="x" aria-label="Close">×</button></header>
      <div class="indlib-search">${SEARCH}<input type="search" placeholder="Search, e.g. RSI, moving average, volatility" aria-label="Search indicators"
        role="combobox" aria-expanded="true" aria-controls="indlib-list" autocomplete="off" spellcheck="false"></div>
      <div class="indlib-body"><nav aria-label="Sections"></nav><div class="indlib-results" id="indlib-list" role="listbox" aria-label="Indicators"></div></div>
      <footer><span class="status" role="status" aria-live="polite"></span><span>Click to add · ↑↓ Enter · Esc closes</span></footer></div>`;
    document.body.appendChild(root);
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    root.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = e.target.elements.tpl.value;
      status = state.saveTemplate(name) ? `Saved template “${name.trim()}”` : "Give the template a name (up to 40 characters).";
      render();
    });
    const input = root.querySelector("input[type=search]");
    input.addEventListener("input", () => { query = input.value; active = 0; openDoc = null; render(); });
    render();
    requestAnimationFrame(() => { root?.classList.add("open"); input.focus(); });
  }

  function close() {
    if (!root) return;
    root.remove(); root = null;
    lastFocus?.focus?.();
  }

  return { open, close, get isOpen() { return !!root; } };
}
