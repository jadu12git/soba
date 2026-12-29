// Instrument search: find any simulated instrument by symbol, name or category, then OPEN it on
// the chart or ADD it to the current watchlist. The two are separate buttons; the dialog's
// title says which one Enter does. Opening from the chart header makes "Open" the main action;
// the watchlist's + button makes "Add" the main action. Nothing here can place a trade.

import { CATEGORIES, CATEGORY_LABEL, searchInstruments } from "./model.js";
import { esc, icon, injectUiCss, instIcon } from "./ui.js";

const CSS = `
.mws-back { position:fixed; inset:0; z-index:80; background:rgba(0,0,0,.45); display:grid; place-items:start center; padding-top:8vh; }
.mws { width:min(560px, calc(100vw - 20px)); max-height:min(640px, 84vh); display:flex; flex-direction:column; background:var(--bg3); color:var(--tx0);
  border:1px solid var(--bg6); border-radius:12px; box-shadow:0 18px 48px rgba(0,0,0,.55); font-size:calc(13px*var(--fs,1)); }
.mws .hd { display:flex; align-items:center; gap:calc(8px*var(--d,1)); padding:calc(12px*var(--d,1)) calc(14px*var(--d,1)) calc(6px*var(--d,1)); }
.mws .hd h2 { margin:0; font-size:calc(14px*var(--fs,1)); font-weight:600; flex:1; }
.mws .hd .x { border:none; background:transparent; color:var(--tx3); font-size:calc(20px*var(--fs,1)); cursor:pointer; line-height:1; padding:2px calc(6px*var(--d,1)); border-radius:6px; }
.mws .hd .x:hover { color:var(--ink); background:color-mix(in srgb, var(--ink) 7%, transparent); }
.mws input[type=search] { margin:4px 14px 8px; padding:calc(9px*var(--d,1)) calc(12px*var(--d,1)); border-radius:8px; border:1px solid var(--bg6); background:var(--bg1); color:var(--tx0); font:inherit; font-size:calc(14px*var(--fs,1)); }
.mws input[type=search]:focus { outline:2px solid var(--accent); outline-offset:-1px; }
.mws .tabs { display:flex; gap:calc(4px*var(--d,1)); padding:0 calc(14px*var(--d,1)) calc(8px*var(--d,1)); flex-wrap:wrap; }
.mws .tabs button { border:1px solid var(--bg6); background:transparent; color:var(--tx1); border-radius:999px; padding:calc(3px*var(--d,1)) calc(10px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.mws .tabs button[aria-selected="true"] { background:var(--accent); border-color:var(--accent); color:var(--on-accent); font-weight:600; }
.mws .tabs button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.mws .note { padding:0 calc(14px*var(--d,1)) calc(6px*var(--d,1)); color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); }
.mws ul { list-style:none; margin:0; padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)) calc(8px*var(--d,1)); overflow:auto; flex:1; min-height:80px; }
.mws li { display:flex; align-items:center; gap:calc(10px*var(--d,1)); padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border-radius:8px; cursor:pointer; }
.mws li.sel, .mws li:hover { background:color-mix(in srgb, var(--ink) 6%, transparent); }
.mws li .opt { flex:1; min-width:0; display:flex; align-items:center; gap:calc(10px*var(--d,1)); }
.mws li .tx { flex:1; min-width:0; }
.mws .vh { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.mws li .sym { font-weight:600; }
.mws li .nm { color:var(--tx2); font-size:calc(12px*var(--fs,1)); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mws li .tag { font-size:calc(10.5px*var(--fs,1)); color:var(--tx2); border:1px solid var(--bg6); border-radius:4px; padding:0 calc(5px*var(--d,1)); margin-left:6px; font-weight:400; }
.mws li .tag.sim { color:var(--accent-text); border-color:var(--accent-line); }
.mws li .inl { color:var(--up-fg); font-size:calc(11px*var(--fs,1)); margin-left:6px; font-weight:400; }
.mws li .acts { display:flex; gap:calc(4px*var(--d,1)); flex:none; }
.mws li .acts button { border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); border-radius:6px; padding:calc(3px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.mws li .acts button.main { background:var(--accent); border-color:var(--accent); color:var(--on-accent); font-weight:600; }
.mws li .acts button:focus-visible { outline:2px solid #fff; outline-offset:1px; }
.mws li .acts .fav { border:none; background:transparent; color:var(--bg8); padding:calc(3px*var(--d,1)) calc(4px*var(--d,1)); }
.mws li .acts .fav[aria-pressed="true"] { color:var(--accent-fg); }
.mws li .acts .fav svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; }
.mws li .acts .fav[aria-pressed="true"] svg { fill:currentColor; }
.mws .empty { padding:calc(24px*var(--d,1)) calc(14px*var(--d,1)); color:var(--tx3); text-align:center; }
.mws .ft { padding:calc(8px*var(--d,1)) calc(14px*var(--d,1)); border-top:1px solid var(--bg5); color:var(--tx2); font-size:calc(11px*var(--fs,1)); }
`;

/**
 * open({ mode: "open" | "add", query })
 * ctx: { instruments(): [...], listName(): str|null, inList(sym), favorites(): [..], recents(): [..],
 *        isFav(sym), onOpen(sym), onAdd(sym), onRemove(sym), onToggleFav(sym) }
 */
export function createSearch(ctx) {
  injectUiCss();
  if (!document.getElementById("mws-css")) {
    const s = document.createElement("style"); s.id = "mws-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  let back = null, mode = "open", tab = "", query = "", sel = 0, results = [], returnFocus = null;
  const TABS = [...CATEGORIES, { id: "fav", label: "Favorites" }, { id: "recent", label: "Recent" }];

  function list() {
    const all = ctx.instruments();
    if (tab === "fav") { const f = ctx.favorites(); return searchInstruments(all.filter((i) => f.includes(i.symbol)), query); }
    if (tab === "recent") {
      const r = ctx.recents();
      const found = searchInstruments(all.filter((i) => r.includes(i.symbol)), query);
      return found.sort((a, b) => r.indexOf(a.symbol) - r.indexOf(b.symbol));
    }
    return searchInstruments(all, query, tab);
  }

  function render() {
    if (!back) return;
    results = list();
    sel = Math.max(0, Math.min(sel, results.length - 1));
    const ul = back.querySelector("ul");
    const name = ctx.listName();
    back.querySelector(".tabs").innerHTML = TABS.map((t) => `<button type="button" role="tab" data-tab="${t.id}" aria-selected="${t.id === tab}">${esc(t.label)}</button>`).join("");
    for (const b of back.querySelectorAll("[data-tab]")) b.onclick = () => { tab = b.dataset.tab; sel = 0; render(); back.querySelector("input").focus(); };
    if (!results.length) {
      const why = tab === "fav" ? "You have no favorites yet. Use the star to add some." : tab === "recent" ? "Instruments you open appear here." : query ? `No instrument matches “${esc(query)}”. Try a symbol (XAU), a name (gold) or a category (crypto).` : "No instruments.";
      ul.innerHTML = `<li class="empty" role="presentation">${why}</li>`;
      back.querySelector("input").removeAttribute("aria-activedescendant");
      return;
    }
    ul.innerHTML = results.map((inst, i) => {
      const listed = name ? ctx.inList(inst.symbol) : false;
      const fav = ctx.isFav(inst.symbol);
      const addBtn = !name ? "" : listed
        ? `<button type="button" tabindex="-1" data-act="remove" ${mode === "add" ? 'class="main"' : ""} aria-label="Remove ${esc(inst.symbol)} from ${esc(name)}">Remove</button>`
        : `<button type="button" tabindex="-1" data-act="add" ${mode === "add" ? 'class="main"' : ""} aria-label="Add ${esc(inst.symbol)} to ${esc(name)}">Add</button>`;
      const openBtn = `<button type="button" tabindex="-1" data-act="open" ${mode === "open" ? 'class="main"' : ""} aria-label="Open ${esc(inst.symbol)} on the chart">Open chart</button>`;
      return `<li role="none" data-i="${i}" class="${i === sel ? "sel" : ""}"><div class="opt" role="option" id="mws-o${i}" aria-selected="${i === sel}" aria-describedby="mws-ft">${instIcon(inst)}` +
        `<div class="tx"><div class="sym">${esc(inst.symbol)}<span class="tag">${esc(CATEGORY_LABEL[inst.asset_class] ?? "")}</span>` +
        `${listed ? `<span class="inl" title="In ${esc(name)}">✓ in list</span>` : ""}</div>` +
        `<div class="nm">${esc(inst.name)} · ${inst.tradable ? "tradable 24/7" : "not tradable"}${fav ? '<span class="vh">, favorite</span>' : ""}</div></div></div>` +
        `<div class="acts" aria-hidden="true"><button type="button" tabindex="-1" class="fav" data-act="fav" aria-pressed="${fav}" aria-label="${fav ? "Remove from" : "Add to"} favorites" title="Favorite">${icon("star")}</button>${mode === "add" ? addBtn + openBtn : openBtn + addBtn}</div></li>`;
    }).join("");
    back.querySelector("input").setAttribute("aria-activedescendant", `mws-o${sel}`);
    for (const li of ul.querySelectorAll("li[data-i]")) {
      li.onclick = (e) => {
        const inst = results[+li.dataset.i];
        const act = e.target.closest("[data-act]")?.dataset.act ?? (mode === "add" ? (ctx.inList(inst.symbol) ? "none" : "add") : "open");
        run(act, inst);
      };
    }
    ul.querySelector(`#mws-o${sel}`)?.scrollIntoView?.({ block: "nearest" });
  }

  async function run(act, inst) {
    if (!inst) return;
    if (act === "open") { close(); ctx.onOpen(inst.symbol); return; }
    try {
      if (act === "add") await ctx.onAdd(inst.symbol);
      else if (act === "remove") await ctx.onRemove(inst.symbol);
      else if (act === "fav") await ctx.onToggleFav(inst.symbol);
    } catch (e) { say(e.message); }
    render();
  }

  function say(text) { const n = back?.querySelector(".note"); if (n) n.textContent = text; }

  function open({ mode: m = "open", query: q = "" } = {}) {
    if (back) close();
    mode = m; query = q; sel = 0;
    returnFocus = document.activeElement;
    back = document.createElement("div");
    back.className = "mws-back";
    const name = ctx.listName();
    const title = mode === "add" && name ? `Add instruments to ${esc(name)}` : "Open an instrument";
    back.innerHTML = `<div class="mws" role="dialog" aria-modal="true" aria-labelledby="mws-title">` +
      `<div class="hd"><h2 id="mws-title">${title}</h2><button type="button" class="x" aria-label="Close">×</button></div>` +
      `<input type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" placeholder="Symbol, name or category (e.g. XAU, gold, crypto)" aria-label="Search instruments" aria-controls="mws-list" autocomplete="off" value="${esc(q)}">` +
      `<div class="tabs" role="tablist" aria-label="Category"></div>` +
      `<div class="note" role="status">${mode === "add" ? "Enter adds the highlighted instrument to the watchlist. “Open chart” shows it on the chart." : "Enter opens the highlighted instrument on the chart. “Add” puts it in your watchlist."}</div>` +
      `<ul id="mws-list" role="listbox" aria-label="Instruments"></ul>` +
      `<div class="ft" id="mws-ft">↑ ↓ move · Enter ${mode === "add" ? "add" : "open"} · Shift+Enter ${mode === "add" ? "open chart" : "add or remove"} · Alt+Enter favorite · Esc close · Opening or adding never places a trade.</div></div>`;
    document.body.appendChild(back);
    back.onclick = (e) => { if (e.target === back) close(); };
    back.querySelector(".x").onclick = close;
    const input = back.querySelector("input");
    input.oninput = () => { query = input.value; sel = 0; render(); };
    back.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(results.length - 1, sel + 1); render(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
      else if (e.key === "Enter" && e.target === input) {
        e.preventDefault();
        const inst = results[sel];
        if (!inst) return;
        const listAct = ctx.inList(inst.symbol) ? "remove" : "add";
        if (e.altKey) run("fav", inst);                                    // Alt+Enter: star
        else if (e.shiftKey) run(mode === "add" ? "open" : ctx.listName() ? listAct : "open", inst);   // the other action
        else if (mode === "add" && ctx.listName()) run(ctx.inList(inst.symbol) ? "none" : "add", inst);
        else run("open", inst);
      }
    });
    render();
    input.focus();
  }

  function close() {
    back?.remove(); back = null;
    if (returnFocus?.isConnected) returnFocus.focus?.();
  }

  return { open, close, get isOpen() { return !!back; }, refresh: render };
}
