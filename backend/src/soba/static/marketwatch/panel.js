// The Market Watch panel: watchlist header, the live table, and the instrument details.
//
// Prices come only from the shared feed (feed.js), which gets them from the server. Rows are
// built once and then patched in place (only the cells whose value changed), at most once per
// animation frame, so a fast simulation doesn't redraw the whole page on every tick. Long lists
// only build the rows you can see (virtual scrolling).
//
// Sorting by a live value (change %, last...) re-orders at most every 2 seconds and never while
// the pointer is over the list or you're dragging, so rows don't jump out from under you.
// "Manual" order is your own drag-and-drop order, saved on the server.

import {
  COLUMNS, PERIODS, CATEGORY_LABEL, CATEGORIES, TERMS, isNum, fmtPrice, fmtChange, fmtPct, fmtVol, fmtVolume, direction,
  sortSymbols, filterSymbols, tradingActivity, groups as toGroups, layoutBody, moveSymbol, moveSection, visibleSymbols,
  cleanName, sparkPoints, rowState, change as calcChange,
} from "./model.js";
import { esc, icon, instIcon, showMenu, dialog, promptName, injectUiCss } from "./ui.js";

const ROW_H = 28;
const VIRTUAL_FROM = 60;            // build only visible rows beyond this many
const RESORT_MS = 2000;

const CSS = `
.mw { display:flex; flex-direction:column; height:100%; min-height:0; color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
.mw .hd { display:flex; align-items:center; gap:calc(4px*var(--d,1)); padding:calc(8px*var(--d,1)) calc(8px*var(--d,1)) calc(4px*var(--d,1)) calc(10px*var(--d,1)); }
.mw .hd .ttl { font-weight:600; font-size:calc(12px*var(--fs,1)); color:var(--tx3); text-transform:uppercase; letter-spacing:.05em; margin-right:2px; }
.mw .listbtn { flex:1; min-width:0; display:flex; align-items:center; gap:calc(4px*var(--d,1)); border:none; background:transparent; color:var(--tx0); font:inherit;
  font-weight:600; font-size:calc(13px*var(--fs,1)); cursor:pointer; padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)); border-radius:6px; text-align:left; }
.mw .listbtn span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mw .listbtn::after { content:"▾"; color:var(--tx3); font-size:calc(10px*var(--fs,1)); }
.mw .ib { flex:none; width:28px; height:28px; display:grid; place-items:center; border:none; border-radius:6px; background:transparent; color:var(--tx1); cursor:pointer; padding:0; }
.mw .ib svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.mw .ib:hover, .mw .listbtn:hover { background:color-mix(in srgb, var(--ink) 7%, transparent); color:var(--ink); }
.mw .ib.on { color:var(--accent-fg); }
.mw button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.mw .sub { display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:0 calc(10px*var(--d,1)) calc(6px*var(--d,1)); color:var(--tx3); font-size:calc(11px*var(--fs,1)); flex-wrap:wrap; }
.mw .sub .dot { width:7px; height:7px; border-radius:50%; background:var(--up); flex:none; }
.mw .sub.warn .dot { background:var(--accent-text); } .mw .sub.bad .dot { background:var(--down); }
.mw .sub .per { border:1px solid var(--bg6); background:transparent; color:var(--tx1); border-radius:999px; padding:0 calc(7px*var(--d,1)); font:inherit; font-size:calc(11px*var(--fs,1)); cursor:pointer; }
.mw .sub .flt { color:var(--accent-text); }
.mw .tbl { flex:1; min-height:60px; overflow:auto; position:relative; outline:none; border-top:1px solid var(--bg4); }
.mw .th, .mw .tr { display:grid; grid-template-columns:var(--mw-cols); align-items:center; column-gap:6px; padding:0 calc(8px*var(--d,1)) 0 2px; height:${ROW_H}px; min-width:max-content; }
.mw .th { position:sticky; top:0; z-index:2; background:var(--bg2); color:var(--tx3); font-size:calc(10.5px*var(--fs,1)); text-transform:uppercase; letter-spacing:.04em; height:24px; border-bottom:1px solid var(--bg4); }
.mw .th button { border:none; background:transparent; color:inherit; font:inherit; cursor:pointer; padding:0; text-align:inherit; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mw .th button[aria-sort="ascending"]::after { content:" ▲"; color:var(--accent-fg); } .mw .th button[aria-sort="descending"]::after { content:" ▼"; color:var(--accent-fg); }
.mw .tr { cursor:pointer; font-variant-numeric:tabular-nums; border-left:2px solid transparent; }
.mw .tr:hover { background:color-mix(in srgb, var(--ink) 4%, transparent); }
.mw .tr[aria-selected="true"] { background:color-mix(in srgb, var(--accent) 10%, transparent); border-left-color:var(--accent); }
.mw .tr:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.mw .tr.drag { opacity:.45; }
.mw .tr.drop-before { box-shadow:inset 0 2px 0 var(--accent); } .mw .tr.drop-after { box-shadow:inset 0 -2px 0 var(--accent); }
.mw .c { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mw .num { text-align:right; }
.mw .sym { display:flex; align-items:center; gap:calc(5px*var(--d,1)); min-width:0; font-weight:600; }
.mw .sym .s { overflow:hidden; text-overflow:ellipsis; }
.mw .grip { width:14px; height:${ROW_H}px; display:grid; place-items:center; color:var(--bg8); cursor:grab; opacity:0; touch-action:none; }
.mw .grip svg { width:12px; height:12px; }
.mw .tr:hover .grip, .mw .tr:focus-within .grip { opacity:1; }
.mw.sorted .grip { visibility:hidden; }
.mw .up { color:var(--up-fg); } .mw .down { color:var(--bad-fg); } .mw .flat, .mw .none { color:var(--tx3); }
.mw .vh { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.mw .arw { display:inline-block; width:9px; font-size:calc(9px*var(--fs,1)); }
.mw .px { border-radius:3px; padding:0 2px; }
.mw .px.f-up { animation:mwUp .6s ease-out; } .mw .px.f-down { animation:mwDown .6s ease-out; }
@keyframes mwUp { from { background:color-mix(in srgb, var(--up) 35%, transparent); } to { background:transparent; } }
@keyframes mwDown { from { background:color-mix(in srgb, var(--down) 35%, transparent); } to { background:transparent; } }
.mw .tr.stale .num, .mw .tr.disconnected .num { color:var(--tx4) !important; font-style:italic; }
.mw .badge { flex:none; font-size:calc(9.5px*var(--fs,1)); font-weight:700; border-radius:3px; padding:0 calc(3px*var(--d,1)); line-height:14px; cursor:help; }
.mw .badge.pos { background:var(--good-tint); color:var(--good-fg); } .mw .badge.ord { background:var(--warn-tint); color:var(--accent-text); }
.mw .badge.chal { background:var(--good-tint); color:var(--good-text); } .mw .badge.nochal { background:var(--bad-tint); color:var(--bad-text); }
.mw .fav { color:var(--accent-fg); font-size:calc(10px*var(--fs,1)); }
.mw .sec { display:flex; align-items:center; gap:calc(4px*var(--d,1)); height:${ROW_H}px; padding:0 calc(8px*var(--d,1)) 0 2px; color:var(--tx3); font-size:calc(10.5px*var(--fs,1)); font-weight:700;
  text-transform:uppercase; letter-spacing:.06em; cursor:pointer; background:var(--bg1); border-top:1px solid var(--bg4); }
.mw .sec .chev { width:14px; height:14px; transition:transform .12s; } .mw .sec[aria-expanded="true"] .chev { transform:rotate(90deg); }
.mw .sec .chev svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; }
.mw .sec .n { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mw .sec .cnt { font-weight:400; }
.mw .sec.drop-into { box-shadow:inset 0 0 0 1px var(--accent); }
.mw .spark { width:100%; height:18px; display:block; }
.mw .spark polyline { fill:none; stroke-width:1.2; }
.mw .empty { padding:calc(18px*var(--d,1)) calc(14px*var(--d,1)); color:var(--tx3); text-align:center; line-height:1.5; }
.mw .empty button { margin-top:8px; border:1px solid var(--accent); background:transparent; color:var(--accent-fg); border-radius:8px; padding:calc(5px*var(--d,1)) calc(12px*var(--d,1)); font:inherit; cursor:pointer; }
.mw .det { border-top:1px solid var(--bg4); background:var(--bg1); flex:none; max-height:42%; overflow:auto; }
.mw .det .dh { display:flex; align-items:center; gap:calc(8px*var(--d,1)); padding:calc(6px*var(--d,1)) calc(10px*var(--d,1)); cursor:pointer; user-select:none; }
.mw .det .dh .chev svg { width:13px; height:13px; fill:none; stroke:var(--tx3); stroke-width:2; transition:transform .12s; }
.mw .det[data-open="true"] .dh .chev svg { transform:rotate(90deg); }
.mw .det .dh b { font-size:calc(13px*var(--fs,1)); } .mw .det .dh .nm { color:var(--tx3); font-size:calc(11px*var(--fs,1)); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }
.mw .det .db { padding:0 calc(10px*var(--d,1)) calc(10px*var(--d,1)); }
.mw .det .big { display:flex; align-items:baseline; gap:calc(8px*var(--d,1)); font-variant-numeric:tabular-nums; margin-bottom:4px; flex-wrap:wrap; }
.mw .det .big .p { font-size:calc(18px*var(--fs,1)); font-weight:600; }
.mw .det .tags { display:flex; gap:calc(4px*var(--d,1)); flex-wrap:wrap; margin:2px 0 6px; }
.mw .det .tag { font-size:calc(10.5px*var(--fs,1)); color:var(--tx3); border:1px solid var(--bg6); border-radius:4px; padding:0 calc(5px*var(--d,1)); }
.mw .det .tag.sim { color:var(--accent-text); border-color:var(--accent-line); }
.mw .det dl { display:grid; grid-template-columns:auto 1fr auto 1fr; gap:2px calc(8px*var(--d,1)); margin:6px 0; font-size:calc(11.5px*var(--fs,1)); font-variant-numeric:tabular-nums; }
.mw .det dt { color:var(--tx3); } .mw .det dd { margin:0; text-align:right; }
.mw .det dt[title] { text-decoration:underline dotted var(--bg8); cursor:help; }
.mw .det .desc { color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); line-height:1.45; margin:6px 0; }
.mw .det .spk { width:100%; height:40px; display:block; margin:4px 0; }
.mw .det .spk polyline { fill:none; stroke-width:1.4; }
.mw .learn { margin-top:8px; border:1px solid var(--bg6); border-radius:8px; padding:calc(8px*var(--d,1)); background:var(--bg2); }
.mw .learn h4 { margin:0 0 6px; font-size:calc(11px*var(--fs,1)); color:var(--accent-text); text-transform:uppercase; letter-spacing:.05em; display:flex; align-items:center; gap:calc(6px*var(--d,1)); }
.mw .learn h4 svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.7; }
.mw .learn ul { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.mw .learn li { font-size:calc(11.5px*var(--fs,1)); line-height:1.4; color:var(--tx1); }
.mw .learn li b { color:var(--tx0); }
.mw .learn .lbl { display:inline-block; font-size:calc(10.5px*var(--fs,1)); border-radius:4px; padding:0 calc(5px*var(--d,1)); margin-left:4px; background:var(--bg4); color:var(--tx0); }
.mw .learn .note { color:var(--tx3); font-size:calc(10.5px*var(--fs,1)); margin-top:6px; }
.mw .learn .acts { display:flex; gap:calc(6px*var(--d,1)); margin-top:8px; flex-wrap:wrap; }
.mw .learn .acts button { border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); border-radius:6px; padding:calc(3px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
.mw .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
@media (prefers-reduced-motion: reduce) { .mw .px.f-up, .mw .px.f-down { animation:none; } .mw .sec .chev, .mw .det .dh .chev svg { transition:none; } }
@media (pointer: coarse) { .mw .th, .mw .tr, .mw .sec { height:36px; } .mw .grip { opacity:1; } .mw .ib { width:36px; height:36px; } }
`;

/**
 * Grid column widths: wide enough for the longest value in each column (in "ch", the width of
 * a digit), so numbers are never cut off and every row lines up.
 */
export function gridCols(cols, lengths = {}) {
  const fixed = { spark: "52px" };
  const minCh = { volume: 4, volatility: 5, spread: 5, change: 5, change_pct: 6 };
  const out = ["14px", "minmax(64px,1fr)"];
  for (const c of cols) {
    if (c === "trading") continue;
    if (fixed[c]) { out.push(fixed[c]); continue; }
    const n = Math.max(minCh[c] ?? 6, lengths[c] ?? 0);
    out.push(`${n + 0.6}ch`);
  }
  return out.join(" ");
}

export function createMarketWatchPanel(root, ctx) {
  injectUiCss();
  if (!document.getElementById("mw-css")) {
    const s = document.createElement("style"); s.id = "mw-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  // ---- state --------------------------------------------------------------------------------
  const cached = ctx.api.cachedPrefs() ?? {};
  let prefs = { columns: ["last", "change", "change_pct"], sort: { key: "manual", dir: "asc" }, period: "24h", details_open: true, favorites: [], recents: [], last_watchlist: null, ...cached };
  let lists = [];            // [{id,name,count}]
  let list = null;           // the open watchlist {id,name,sections,items}
  let loadError = null, loading = true;
  let filter = { category: "", change: "", trading: "" };
  let order = [];            // display: [{kind:"sec",g} | {kind:"row",sym,g}]
  let lastSortAt = 0, hovering = false, dragging = null;
  let activity = {}, activityKey = "";
  const releases = new Map(); // symbol -> release()
  const rowEls = new Map();   // symbol -> element (rendered rows only)
  let dirty = new Set(), frame = null, focusSym = null;
  let conditions = null, conditionsFor = null, conditionsAt = 0;
  ctx.feed.setPeriod(prefs.period);

  root.innerHTML = `<div class="mw">
    <div class="hd"><span class="ttl" id="mw-ttl">Watchlist</span>
      <button type="button" class="listbtn" aria-haspopup="menu" aria-label="Choose watchlist"><span>…</span></button>
      <button type="button" class="ib add" aria-label="Add instrument" title="Add instrument (${ctx.shortcutLabel("S")})">${icon("plus")}</button>
      <button type="button" class="ib sortb" aria-haspopup="menu" aria-label="Sort and filter" title="Sort and filter">${icon("sort")}</button>
      <button type="button" class="ib colsb" aria-haspopup="menu" aria-label="Columns" title="Columns">${icon("columns")}</button>
      <button type="button" class="ib menub" aria-haspopup="menu" aria-label="Watchlist menu" title="Watchlist menu">${icon("more")}</button>
    </div>
    <div class="sub" role="status" aria-live="polite"><span class="dot"></span><span class="st">Connecting…</span>
      <button type="button" class="per" aria-label="Reference period for price change"></button><span class="flt"></span></div>
    <div class="tbl" role="grid" aria-labelledby="mw-ttl" aria-rowcount="0" tabindex="-1"></div>
    <div class="det" data-open="${prefs.details_open}"></div>
    <div class="sr" aria-live="polite"></div>
  </div>`;
  const $ = (s) => root.querySelector(s);
  const el = $(".mw"), tbl = $(".tbl"), det = $(".det"), sr = $(".sr");

  const inst = (s) => ctx.instruments()[s];
  const prec = (s) => inst(s)?.precision ?? 2;
  const announce = (t) => { sr.textContent = ""; setTimeout(() => { sr.textContent = t; }, 30); };
  const say = (t) => ctx.say?.(t);
  const savePrefs = (patch) => { prefs = { ...prefs, ...patch }; ctx.api.setPrefs(patch); };

  // ---- loading watchlists -------------------------------------------------------------------
  async function load() {
    loading = true; loadError = null; render();
    try {
      const r = await ctx.api.lists();
      lists = r.watchlists;
      prefs = { ...prefs, ...r.prefs };
      ctx.feed.setPeriod(prefs.period);
      const id = lists.find((w) => w.id === prefs.last_watchlist)?.id ?? lists[0]?.id ?? null;
      list = id ? await ctx.api.get(id) : null;
      if (list && prefs.last_watchlist !== list.id) savePrefs({ last_watchlist: list.id });
    } catch (e) { loadError = e.message; }
    loading = false;
    resubscribe(); render();
    ctx.onListsChanged?.();
  }

  async function openList(id) {
    try {
      list = await ctx.api.get(id);
      savePrefs({ last_watchlist: id });
      resubscribe(); render();
      announce(`Showing watchlist ${list.name}`);
    } catch (e) { say(`Couldn't open that watchlist: ${e.message}`); }
  }

  function setList(updated) {
    list = updated;
    const i = lists.findIndex((w) => w.id === updated.id);
    if (i >= 0) lists[i] = { ...lists[i], name: updated.name, count: updated.items.length };
    resubscribe(); render(); ctx.onListsChanged?.();
  }

  /** Ask the feed for exactly the symbols this list shows (shared with the chart and others). */
  function resubscribe() {
    const want = new Set((list?.items ?? []).map((i) => i.symbol).filter((s) => inst(s)));
    for (const [s, rel] of releases) if (!want.has(s)) { rel(); releases.delete(s); }
    for (const s of want) if (!releases.has(s)) releases.set(s, ctx.feed.acquire(s));
  }

  // ---- display order ----------------------------------------------------------------------------
  function computeOrder() {
    const gs = toGroups(list);
    const rows = ctx.feed.rows, instruments = ctx.instruments();
    const out = [];
    const sorted = prefs.sort.key !== "manual";
    for (const g of gs) {
      let syms = g.symbols.filter((s) => instruments[s]);
      syms = filterSymbols(syms, rows, instruments, filter, activity);
      if (sorted) syms = sortSymbols(syms, rows, instruments, prefs.sort);
      if (g.section) out.push({ kind: "sec", g, count: syms.length });
      if (!g.section?.collapsed) for (const s of syms) out.push({ kind: "row", sym: s, g });
    }
    order = out;
    lastSortAt = performance.now();
  }

  // ---- rendering ------------------------------------------------------------------------------
  function headerHtml() {
    const cols = prefs.columns;
    const sortAttr = (k) => (prefs.sort.key === k ? ` aria-sort="${prefs.sort.dir === "asc" ? "ascending" : "descending"}"` : "");
    return `<div class="th" role="row"><span role="columnheader"><span class="vh">Reorder</span></span><span role="columnheader"><button type="button" data-sort="symbol"${sortAttr("symbol")} title="Symbol. Click to sort.">Symbol</button></span>` +
      cols.filter((c) => c !== "trading").map((c) => {
        const def = COLUMNS[c];
        const title = c === "change" || c === "change_pct" ? `${def.title} Reference: ${PERIODS[prefs.period].long}. Click to sort.` : `${def.title}${["last", "change", "change_pct", "spread", "volatility"].includes(c) ? " Click to sort." : ""}`;
        const sortable = ["last", "change", "change_pct", "spread", "volatility"].includes(c);
        return `<span role="columnheader" class="${def.num ? "num" : ""}">${sortable ? `<button type="button" data-sort="${c}"${sortAttr(c)} title="${esc(title)}">${esc(def.label)}</button>` : `<span title="${esc(title)}">${esc(def.label)}</span>`}</span>`;
      }).join("") + `</div>`;
  }

  function cellHtml(sym, c, row) {
    const p = prec(sym);
    switch (c) {
      case "last": return `<span class="px">${fmtPrice(row?.last, p)}</span>`;
      case "change": { const d = direction(row?.change); return `<span class="${d}">${fmtChange(row?.change, p)}</span>`; }
      case "change_pct": { const d = direction(row?.change_pct); return `<span class="${d}"><span class="arw" aria-hidden="true">${d === "up" ? "▲" : d === "down" ? "▼" : ""}</span>${fmtPct(row?.change_pct)}</span>`; }
      case "bid": return fmtPrice(row?.bid, p);
      case "ask": return fmtPrice(row?.ask, p);
      case "spread": return fmtPrice(row?.spread, p);
      case "open": return fmtPrice(row?.open, p);
      case "high": return fmtPrice(row?.high, p);
      case "low": return fmtPrice(row?.low, p);
      case "volume": return fmtVolume(row?.volume);
      case "volatility": return fmtVol(row?.volatility);
      case "spark": {
        const pts = sparkPoints(row?.spark, 52, 18);
        if (!pts) return "";
        const d = direction(isNum(row?.spark?.[0]) ? +row.last - +row.spark[0] : null);
        return `<svg class="spark" viewBox="0 0 52 18" aria-hidden="true"><polyline points="${pts}" stroke="${d === "down" ? "var(--down)" : "var(--up)"}"/></svg>`;
      }
      default: return "";
    }
  }

  function badges(sym) {
    const a = activity[sym];
    if (!a) return "";
    const st = ctx.tradingState();
    const pos = (st.positions ?? []).filter((p) => p.symbol === sym);
    const ords = (st.orders ?? []).filter((o) => o.symbol === sym && !(o.position_id && (o.role === "stop_loss" || o.role === "take_profit")));
    const posTip = pos.map((p) => `${p.direction} ${p.quantity} @ ${p.avg_entry_price}, unrealized ${p.unrealized_pnl} (from the broker)`).join("\n");
    const ordTip = ords.map((o) => `${o.side} ${o.type} ${o.quantity}${o.limit_price ? ` @ ${o.limit_price}` : o.stop_price ? ` stop ${o.stop_price}` : ""}`).join("\n");
    const allowed = ctx.permitted?.(sym) ?? null;
    return (allowed === null ? "" : allowed ? '<span class="badge chal" title="Tradable with this account" aria-label="tradable with this account">✓</span>' : '<span class="badge nochal" title="Not tradable with this account" aria-label="not tradable with this account">✕</span>') +
      (a.positions ? `<span class="badge pos" title="${esc(`Open position${a.positions > 1 ? "s" : ""}:\n${posTip}`)}" aria-label="${a.positions} open position${a.positions > 1 ? "s" : ""}">P</span>` : "") +
      (a.orders ? `<span class="badge ord" title="${esc(`Pending order${a.orders > 1 ? "s" : ""}:\n${ordTip}`)}" aria-label="${a.orders} pending order${a.orders > 1 ? "s" : ""}">O</span>` : "");
  }

  function rowHtml(sym, idx) {
    const row = ctx.feed.row(sym);
    const i = inst(sym);
    const selected = sym === ctx.selected();
    const fav = prefs.favorites.includes(sym);
    const label = `${sym}, ${i?.name ?? ""}`;
    return `<div class="tr" role="row" data-sym="${esc(sym)}" aria-rowindex="${idx + 2}" aria-selected="${selected}" tabindex="${(focusSym ?? ctx.selected()) === sym ? 0 : -1}" aria-label="${esc(label)}">` +
      `<span class="grip" role="gridcell" title="Drag to reorder (or Alt+↑/↓)" aria-hidden="true">${icon("grip")}</span>` +
      `<span class="c sym" role="gridcell" title="${esc(`${i?.name ?? sym} · simulated`)}"><span class="s">${esc(sym)}</span>${fav ? '<span class="fav" aria-label="favorite">★</span>' : ""}<span class="bdg">${badges(sym)}</span></span>` +
      prefs.columns.filter((c) => c !== "trading").map((c) => `<span class="c ${COLUMNS[c].num ? "num" : ""}" role="gridcell" data-c="${c}">${cellHtml(sym, c, row)}</span>`).join("") + `</div>`;
  }

  function secHtml(item) {
    const s = item.g.section;
    return `<div class="sec" role="row" data-sec="${esc(s.id)}" aria-expanded="${!s.collapsed}" tabindex="-1">` +
      `<span class="chev" aria-hidden="true">${icon("chevron")}</span><span class="n" role="gridcell">${esc(s.name)}</span><span class="cnt">${item.count}</span></div>`;
  }

  function render() {
    renderHeader();
    renderTable();
    renderDetails();
  }

  function renderHeader() {
    $(".listbtn span").textContent = loading ? "Loading…" : list?.name ?? "No watchlist";
    $(".add").disabled = !list;
    $(".per").textContent = `Chg: ${PERIODS[prefs.period].label}`;
    $(".per").title = `Price change is measured since ${PERIODS[prefs.period].long}, in simulated time. Click to change.`;
    $(".sortb").classList.toggle("on", prefs.sort.key !== "manual" || !!(filter.category || filter.change || filter.trading));
    const f = [filter.category && CATEGORY_LABEL[filter.category], filter.change === "up" ? "rising" : filter.change === "down" ? "falling" : "", filter.trading].filter(Boolean);
    $(".flt").textContent = f.length ? `Filter: ${f.join(", ")}` : "";
    el.classList.toggle("sorted", prefs.sort.key !== "manual");
    renderStatus();
  }

  function renderStatus() {
    const sub = $(".sub"), st = $(".st");
    sub.classList.remove("warn", "bad");
    if (!ctx.feed.connected) { sub.classList.add("bad"); st.textContent = "Disconnected: prices are not updating. Reconnecting…"; }
    else if (ctx.feed.paused) { sub.classList.add("warn"); st.textContent = "Simulation paused"; }
    else st.textContent = `Live · simulated${ctx.feed.speed && ctx.feed.speed !== 1 ? ` at ${ctx.feed.speed}x` : ""}`;
  }

  /** Longest text per column over the rows of this list. */
  let colsKey = "";
  function fitColumns() {
    const lengths = {};
    for (const it of list?.items ?? []) {
      const row = ctx.feed.row(it.symbol);
      for (const c of prefs.columns) {
        if (!COLUMNS[c]?.num) continue;
        const text = cellHtml(it.symbol, c, row).replace(/<[^>]+>/g, "");
        lengths[c] = Math.max(lengths[c] ?? 0, text.length, COLUMNS[c].label.length + (prefs.sort.key === c ? 2 : 0));
      }
    }
    const key = gridCols(prefs.columns, lengths);
    if (key !== colsKey) { colsKey = key; el.style.setProperty("--mw-cols", key); }
  }

  function renderTable() {
    fitColumns();
    rowEls.clear();
    if (loading) { tbl.innerHTML = `<div class="empty">Loading your watchlists…</div>`; return; }
    if (loadError) {
      tbl.innerHTML = `<div class="empty">Couldn't load your watchlists: ${esc(loadError)}<br><button type="button" class="retry">Try again</button></div>`;
      tbl.querySelector(".retry").onclick = load;
      return;
    }
    if (!list) {
      tbl.innerHTML = `<div class="empty">You have no watchlists.<br><button type="button" class="new">Create a watchlist</button></div>`;
      tbl.querySelector(".new").onclick = newList;
      return;
    }
    if (!list.items.length) {
      tbl.innerHTML = headerHtml() + `<div class="empty">This watchlist is empty.<br><button type="button" class="addi">Add instruments</button></div>`;
      tbl.querySelector(".addi").onclick = () => ctx.openSearch("add");
      wireHeader();
      return;
    }
    computeOrder();
    tbl.setAttribute("aria-rowcount", String(order.filter((o) => o.kind === "row").length + 1));
    if (!order.length) {
      tbl.innerHTML = headerHtml() + `<div class="empty">No instrument matches the filter.<br><button type="button" class="clr">Clear filter</button></div>`;
      tbl.querySelector(".clr").onclick = () => { filter = { category: "", change: "", trading: "" }; render(); };
      wireHeader();
      return;
    }
    paintRows();
  }

  /** Build the rows in view (all of them for short lists). */
  function paintRows() {
    const virtual = order.length > VIRTUAL_FROM;
    let from = 0, to = order.length;
    if (virtual) {
      const top = Math.max(0, tbl.scrollTop - 24);
      from = Math.max(0, Math.floor(top / ROW_H) - 10);
      to = Math.min(order.length, from + Math.ceil((tbl.clientHeight || 600) / ROW_H) + 20);
    }
    let rowIdx = 0, html = headerHtml();
    if (virtual) html += `<div style="height:${from * ROW_H}px" aria-hidden="true"></div>`;
    for (let i = 0; i < order.length; i++) {
      const o = order[i];
      if (o.kind === "row") rowIdx++;
      if (i < from || i >= to) continue;
      html += o.kind === "sec" ? secHtml(o) : rowHtml(o.sym, rowIdx - 1);
    }
    if (virtual) html += `<div style="height:${(order.length - to) * ROW_H}px" aria-hidden="true"></div>`;
    const keepFocus = tbl.contains(document.activeElement) ? document.activeElement.dataset?.sym : null;
    tbl.innerHTML = html;
    for (const r of tbl.querySelectorAll(".tr")) rowEls.set(r.dataset.sym, r);
    wireHeader();
    wireRows();
    if (keepFocus) rowEls.get(keepFocus)?.focus({ preventScroll: true });
  }
  tbl.addEventListener("scroll", () => { if (order.length > VIRTUAL_FROM) { cancelAnimationFrame(scrollFrame); scrollFrame = requestAnimationFrame(paintRows); } });
  let scrollFrame = 0;

  function wireHeader() {
    for (const b of tbl.querySelectorAll("[data-sort]")) b.onclick = () => {
      const k = b.dataset.sort;
      const sort = prefs.sort.key !== k ? { key: k, dir: k === "symbol" ? "asc" : "desc" } : prefs.sort.dir === "desc" ? { key: k, dir: "asc" } : { key: "manual", dir: "asc" };
      savePrefs({ sort });
      announce(sort.key === "manual" ? "Back to your own order" : `Sorted by ${b.textContent}, ${sort.dir === "asc" ? "ascending" : "descending"}`);
      render();
    };
  }

  function wireRows() {
    for (const r of tbl.querySelectorAll(".tr")) {
      const sym = r.dataset.sym;
      r.onclick = (e) => { if (e.target.closest(".grip")) return; select(sym); };
      r.oncontextmenu = (e) => { e.preventDefault(); rowMenu(sym, e.clientX, e.clientY); };
      r.querySelector(".grip").onpointerdown = (e) => startDrag(e, sym, r);
    }
    for (const s of tbl.querySelectorAll(".sec")) {
      const id = s.dataset.sec;
      s.onclick = () => toggleSection(id);
      s.oncontextmenu = (e) => { e.preventDefault(); sectionMenu(id, e.clientX, e.clientY); };
      s.onpointerdown = (e) => { if (e.button === 0 && prefs.sort.key === "manual") startSectionDrag(e, id, s); };
    }
  }

  /** Patch only changed cells of changed rows (no rebuild). */
  function patch() {
    frame = null;
    const resort = prefs.sort.key !== "manual" && !hovering && !dragging && performance.now() - lastSortAt > RESORT_MS;
    const filtering = filter.change !== "";
    if (resort || filtering) {
      const before = order.map((o) => o.sym ?? o.g.section.id).join(",");
      computeOrder();
      if (order.map((o) => o.sym ?? o.g.section.id).join(",") !== before) { paintRows(); dirty.clear(); renderDetailsLive(); return; }
    }
    const now = Date.now();
    for (const sym of dirty) {
      const r = rowEls.get(sym);
      if (!r) continue;
      const row = ctx.feed.row(sym);
      for (const cell of r.querySelectorAll("[data-c]")) {
        const html = cellHtml(sym, cell.dataset.c, row);
        if (cell.innerHTML !== html) cell.innerHTML = html;
      }
      // A short flash on the price when it moves (the arrow and sign say the direction too).
      if (row?.tickDir === "up" || row?.tickDir === "down") {
        const px = r.querySelector(".px");
        if (px && row.seq !== +r.dataset.seq) {
          px.classList.remove("f-up", "f-down");
          void px.offsetWidth;    // restart the animation
          px.classList.add(row.tickDir === "up" ? "f-up" : "f-down");
        }
      }
      r.dataset.seq = row?.seq ?? "";
      const state = rowState({ row, connected: ctx.feed.connected, paused: ctx.feed.paused, wallNow: now });
      r.classList.toggle("stale", state === "stale");
      r.classList.toggle("disconnected", state === "disconnected");
      if (state === "stale") r.title = "No new price for a while: this price may be out of date.";
      else if (state === "disconnected") r.title = "Disconnected: this is the last price received, not a live one.";
      else r.removeAttribute("title");
    }
    if (dirty.has(ctx.selected())) renderDetailsLive();
    dirty.clear();
    fitColumns();
  }
  function schedule(syms) {
    for (const s of syms) dirty.add(s);
    if (frame === null) frame = requestAnimationFrame(patch);
  }
  ctx.feed.onChange((changed) => { schedule(changed); renderStatus(); });
  tbl.addEventListener("pointerenter", () => { hovering = true; });
  tbl.addEventListener("pointerleave", () => { hovering = false; });

  // Every 2 s: re-check stale prices, connection state and position/order badges.
  setInterval(() => {
    renderStatus();
    if (list) schedule(list.items.map((i) => i.symbol));
    const a = tradingActivity(ctx.tradingState());
    const key = JSON.stringify(a);
    if (key !== activityKey) {
      activity = a; activityKey = key;
      for (const [sym, r] of rowEls) { const b = r.querySelector(".bdg"); if (b) b.innerHTML = badges(sym); }
      if (filter.trading) renderTable();
    }
  }, 2000);

  // ---- selection & keyboard ---------------------------------------------------------------------
  function select(sym) {
    focusSym = sym;
    ctx.onSelect(sym);
  }

  /** The chart's instrument changed (from here or anywhere else). */
  function selectedChanged() {
    for (const [sym, r] of rowEls) { r.setAttribute("aria-selected", String(sym === ctx.selected())); }
    conditions = null; conditionsFor = null;
    renderDetails();
  }

  tbl.addEventListener("keydown", (e) => {
    const r = e.target.closest?.(".tr");
    const syms = order.filter((o) => o.kind === "row").map((o) => o.sym);
    if (!r || !syms.length) return;
    const sym = r.dataset.sym, i = syms.indexOf(sym);
    const go = (j) => {
      const next = syms[Math.max(0, Math.min(syms.length - 1, j))];
      focusSym = next;
      const idx = order.findIndex((o) => o.sym === next);
      if (!rowEls.get(next)) { tbl.scrollTop = Math.max(0, idx * ROW_H - tbl.clientHeight / 2); paintRows(); }
      for (const x of rowEls.values()) x.tabIndex = -1;
      const n = rowEls.get(next);
      if (n) { n.tabIndex = 0; n.focus(); n.scrollIntoView?.({ block: "nearest" }); }
    };
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); nudge(sym, e.key === "ArrowUp" ? -1 : 1); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); go(i + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(i - 1); }
    else if (e.key === "Home") { e.preventDefault(); go(0); }
    else if (e.key === "End") { e.preventDefault(); go(syms.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(sym); }
    else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); const b = r.getBoundingClientRect(); rowMenu(sym, b.left + 40, b.bottom); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSymbol(sym); }
  });

  // ---- watchlist actions -----------------------------------------------------------------------
  async function guarded(fn, okText) {
    try { const r = await fn(); if (okText) announce(okText); return r; }
    catch (e) { say(`Not done: ${e.message}`); throw e; }
  }

  function newList(symbols = []) {
    promptName("New watchlist", "", async (raw) => {
      const c = cleanName(raw);
      if (c.error) throw new Error(c.error);
      const w = await ctx.api.create(c.name, Array.isArray(symbols) ? symbols : []);
      lists.push({ id: w.id, name: w.name, count: w.items.length });
      list = w; savePrefs({ last_watchlist: w.id });
      resubscribe(); render(); announce(`Created ${w.name}`);
    }, "Create");
  }

  function renameList() {
    if (!list) return;
    promptName("Rename watchlist", list.name, async (raw) => {
      const c = cleanName(raw);
      if (c.error) throw new Error(c.error);
      setList(await ctx.api.rename(list.id, c.name));
    });
  }

  async function duplicateList() {
    if (!list) return;
    const w = await guarded(() => ctx.api.duplicate(list.id));
    lists.push({ id: w.id, name: w.name, count: w.items.length });
    list = w; savePrefs({ last_watchlist: w.id }); resubscribe(); render();
    announce(`Duplicated as ${w.name}`);
  }

  function deleteList() {
    if (!list) return;
    const name = list.name;
    dialog(`<h2>Delete “${esc(name)}”?</h2><p>This removes the watchlist and its sections only. Instruments, price history, chart drawings, open positions, pending orders and your trading history are not affected.</p>`,
      async () => {
        await ctx.api.remove(list.id);
        lists = lists.filter((w) => w.id !== list.id);
        list = null;
        if (lists[0]) await openList(lists[0].id); else { savePrefs({ last_watchlist: null }); resubscribe(); render(); }
        announce(`Deleted ${name}`);
      }, { okLabel: "Delete watchlist", danger: true });
  }

  async function addSymbol(sym, target = list) {
    if (!target) return;
    const w = await guarded(() => ctx.api.addItem(target.id, sym), `Added ${sym}`);
    if (target.id === list?.id) setList(w); else { const i = lists.findIndex((x) => x.id === w.id); if (i >= 0) lists[i].count = w.items.length; }
  }

  async function removeSymbol(sym) {
    if (!list) return;
    // Removing only edits the list. Positions and orders on the instrument carry on.
    setList(await guarded(() => ctx.api.removeItem(list.id, sym), `Removed ${sym} from ${list.name}`));
  }

  async function saveLayout(gs) {
    const prev = list;
    // Show the new order straight away, then save it; put it back if the server says no.
    const items = [];
    let pos = 0;
    for (const g of gs) for (const s of g.symbols) items.push({ ...(list.items.find((i) => i.symbol === s) ?? { symbol: s }), section_id: g.section?.id ?? null, position: pos++ });
    const sections = gs.filter((g) => g.section).map((g, i) => ({ ...g.section, position: i }));
    list = { ...list, items, sections };
    render();
    try { list = await ctx.api.layout(prev.id, layoutBody(gs)); render(); }
    catch (e) { list = prev; render(); say(`Couldn't save the new order: ${e.message}`); }
  }

  /** Keyboard reorder: Alt+↑/↓ moves the instrument up or down (into the next section at the edges). */
  function nudge(sym, delta) {
    if (prefs.sort.key !== "manual") { say("Switch to manual order first (Sort → Manual) to move instruments."); return; }
    const gs = toGroups(list);
    const gi = gs.findIndex((g) => g.symbols.includes(sym));
    const g = gs[gi], i = g.symbols.indexOf(sym);
    let next;
    if (i + delta >= 0 && i + delta < g.symbols.length) next = moveSymbol(gs, sym, g.section?.id ?? null, i + delta);
    else if (gs[gi + delta]) next = moveSymbol(gs, sym, gs[gi + delta].section?.id ?? null, delta < 0 ? gs[gi + delta].symbols.length : 0);
    else return;
    focusSym = sym;
    saveLayout(next).then(() => rowEls.get(sym)?.focus());
    announce(`Moved ${sym} ${delta < 0 ? "up" : "down"}`);
  }

  async function toggleSection(id) {
    const s = list.sections.find((x) => x.id === id);
    if (!s) return;
    s.collapsed = !s.collapsed;
    render();
    try { setList(await ctx.api.updateSection(list.id, id, { collapsed: s.collapsed })); }
    catch (e) { s.collapsed = !s.collapsed; render(); say(`Not saved: ${e.message}`); }
  }

  function addSection() {
    if (!list) return;
    promptName("New section", "", async (raw) => {
      const c = cleanName(raw);
      if (c.error) throw new Error(c.error);
      setList(await ctx.api.addSection(list.id, c.name));
    }, "Add section");
  }

  function sectionMenu(id, x, y) {
    const gs = toGroups(list);
    const secs = gs.filter((g) => g.section);
    const i = secs.findIndex((g) => g.section.id === id);
    const s = secs[i].section;
    showMenu(x, y, [
      { heading: s.name },
      { label: s.collapsed ? "Expand" : "Collapse", onClick: () => toggleSection(id) },
      { label: "Rename section…", onClick: () => promptName("Rename section", s.name, async (raw) => { const c = cleanName(raw); if (c.error) throw new Error(c.error); setList(await ctx.api.updateSection(list.id, id, { name: c.name })); }) },
      { label: "Move section up", disabled: i === 0 || prefs.sort.key !== "manual", onClick: () => saveLayout(moveSection(gs, id, i - 1)) },
      { label: "Move section down", disabled: i === secs.length - 1 || prefs.sort.key !== "manual", onClick: () => saveLayout(moveSection(gs, id, i + 1)) },
      "-",
      { label: "Delete section (keep its instruments)", onClick: async () => setList(await guarded(() => ctx.api.removeSection(list.id, id, true), `Deleted section ${s.name}`)) },
      { label: "Delete section and its instruments", danger: true, onClick: () => dialog(`<h2>Delete “${esc(s.name)}” and its instruments?</h2><p>The instruments are only taken off this watchlist. Their positions, orders and history are not affected.</p>`, async () => setList(await ctx.api.removeSection(list.id, id, false)), { okLabel: "Delete", danger: true }) },
    ], { label: `Section ${s.name}` });
  }

  function rowMenu(sym, x, y) {
    const a = activity[sym] ?? {};
    const gs = toGroups(list);
    const here = gs.find((g) => g.symbols.includes(sym));
    const fav = prefs.favorites.includes(sym);
    const others = lists.filter((w) => w.id !== list?.id);
    showMenu(x, y, [
      { heading: `${sym} · simulated` },
      { label: "Open chart", onClick: () => select(sym) },
      { label: "Open order ticket…", onClick: () => { select(sym); ctx.openTicket(); } },
      { label: "Show details", onClick: () => { select(sym); setDetailsOpen(true); } },
      ...(a.positions ? [{ label: `View open position${a.positions > 1 ? "s" : ""} (${a.positions})`, onClick: () => ctx.showTrading("positions") }] : []),
      ...(a.orders ? [{ label: `View pending order${a.orders > 1 ? "s" : ""} (${a.orders})`, onClick: () => ctx.showTrading("orders") }] : []),
      "-",
      { label: fav ? "Remove from favorites" : "Add to favorites", onClick: () => toggleFav(sym) },
      ...(others.length ? [{ heading: "Add to another watchlist" }, ...others.map((w) => ({ label: w.name, onClick: async () => { await addSymbol(sym, w); say(`Added ${sym} to ${w.name}.`); } }))] : []),
      ...(list.sections.length && prefs.sort.key === "manual" ? [{ heading: "Move to section" },
        ...[{ section: null }, ...gs.filter((g) => g.section)].filter((g) => (g.section?.id ?? null) !== (here?.section?.id ?? null))
          .map((g) => ({ label: g.section ? g.section.name : "No section", onClick: () => saveLayout(moveSymbol(gs, sym, g.section?.id ?? null)) }))] : []),
      "-",
      { label: "Copy symbol", onClick: () => navigator.clipboard?.writeText(sym).then(() => announce(`Copied ${sym}`), () => say("Couldn't copy.")) },
      { label: `Remove from ${list.name}`, danger: true, onClick: () => removeSymbol(sym) },
    ], { label: `${sym} actions` });
  }

  function toggleFav(sym) {
    const favorites = prefs.favorites.includes(sym) ? prefs.favorites.filter((s) => s !== sym) : [...prefs.favorites, sym];
    savePrefs({ favorites });
    render();
    announce(favorites.includes(sym) ? `${sym} added to favorites` : `${sym} removed from favorites`);
  }

  // ---- drag and drop (pointer events: works with mouse, pen and touch) ---------------------------
  function startDrag(e, sym, rowEl) {
    if (prefs.sort.key !== "manual") { say("Rows are sorted automatically. Choose Sort → Manual to drag them."); return; }
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    dragging = { sym };
    rowEl.classList.add("drag");
    let target = null;
    const clear = () => tbl.querySelectorAll(".drop-before,.drop-after,.drop-into").forEach((x) => x.classList.remove("drop-before", "drop-after", "drop-into"));
    const move = (ev) => {
      clear();
      const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".tr,.sec");
      if (!under || !tbl.contains(under) || under === rowEl) { target = null; return; }
      const b = under.getBoundingClientRect();
      if (under.classList.contains("sec")) { under.classList.add("drop-into"); target = { section: under.dataset.sec, index: 0 }; return; }
      const after = ev.clientY > b.top + b.height / 2;
      under.classList.add(after ? "drop-after" : "drop-before");
      target = { beside: under.dataset.sym, after };
      // Scroll when dragging near the edges.
      const tb = tbl.getBoundingClientRect();
      if (ev.clientY < tb.top + 30) tbl.scrollTop -= 8; else if (ev.clientY > tb.bottom - 30) tbl.scrollTop += 8;
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      clear(); rowEl.classList.remove("drag"); dragging = null;
      if (!target) return;
      const gs = toGroups(list);
      let next;
      if (target.section) next = moveSymbol(gs, sym, target.section, 0);
      else {
        const g = gs.find((x) => x.symbols.includes(target.beside));
        const without = g.symbols.filter((s) => s !== sym);
        next = moveSymbol(gs, sym, g.section?.id ?? null, without.indexOf(target.beside) + (target.after ? 1 : 0));
      }
      saveLayout(next);
      announce(`Moved ${sym}`);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  }

  function startSectionDrag(e, id, secEl) {
    const startY = e.clientY;
    let active = false, target = null;
    const move = (ev) => {
      if (!active && Math.abs(ev.clientY - startY) < 6) return;
      if (!active) { active = true; dragging = { section: id }; secEl.setPointerCapture(e.pointerId); secEl.classList.add("drag"); }
      tbl.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before"));
      const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".sec");
      if (under && under !== secEl) { under.classList.add("drop-before"); target = under.dataset.sec; } else target = null;
    };
    const up = () => {
      secEl.removeEventListener("pointermove", move);
      secEl.removeEventListener("pointerup", up);
      secEl.removeEventListener("pointercancel", up);
      if (!active) return;
      secEl.classList.remove("drag");
      tbl.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before"));
      dragging = null;
      secEl.onclick = null; setTimeout(() => { secEl.onclick = () => toggleSection(id); }, 0);   // the drag isn't a click
      if (!target) return;
      const gs = toGroups(list);
      const secs = gs.filter((g) => g.section).map((g) => g.section.id);
      const to = secs.indexOf(target);
      saveLayout(moveSection(gs, id, to > secs.indexOf(id) ? to - 1 : to));
    };
    secEl.addEventListener("pointermove", move);
    secEl.addEventListener("pointerup", up);
    secEl.addEventListener("pointercancel", up);
  }

  // ---- header menus --------------------------------------------------------------------------------
  $(".listbtn").onclick = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    showMenu(b.left, b.bottom + 2, [
      { heading: "Your watchlists" },
      ...lists.map((w) => ({ label: `${w.name} (${w.count})`, checked: w.id === list?.id, onClick: () => openList(w.id) })),
      "-",
      { label: "New watchlist…", onClick: () => newList() },
    ], { label: "Watchlists" });
  };
  $(".menub").onclick = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    showMenu(b.left - 150, b.bottom + 2, [
      { label: "Add instrument…", disabled: !list, onClick: () => ctx.openSearch("add") },
      { label: "Add section…", disabled: !list, onClick: addSection },
      "-",
      { label: "New watchlist…", onClick: () => newList() },
      { label: "Rename…", disabled: !list, onClick: renameList },
      { label: "Duplicate", disabled: !list, onClick: duplicateList },
      { label: "Delete…", danger: true, disabled: !list, onClick: deleteList },
      "-",
      { label: prefs.details_open ? "Hide instrument details" : "Show instrument details", onClick: () => setDetailsOpen(!prefs.details_open) },
      ...(ctx.learning() ? [{ label: "Compare instruments…", onClick: () => ctx.openCompare() }] : []),
    ], { label: "Watchlist menu" });
  };
  $(".add").onclick = () => ctx.openSearch("add");
  $(".per").onclick = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    showMenu(b.left, b.bottom + 2, [
      { heading: "Change since (simulated time)" },
      ...Object.entries(PERIODS).map(([k, p]) => ({ label: `${p.label}: since ${p.long}`, checked: prefs.period === k, onClick: () => { savePrefs({ period: k }); ctx.feed.setPeriod(k); render(); } })),
    ], { label: "Reference period" });
  };
  $(".colsb").onclick = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    const toggle = (c) => {
      const cols = prefs.columns.includes(c) ? prefs.columns.filter((x) => x !== c) : [...prefs.columns, c];
      savePrefs({ columns: Object.keys(COLUMNS).filter((k) => cols.includes(k)) });
      render();
    };
    showMenu(b.left - 120, b.bottom + 2, [
      { heading: "Columns" },
      ...Object.entries(COLUMNS).filter(([k]) => k !== "trading").map(([k, c]) => ({ label: c.menu, checked: prefs.columns.includes(k), keepOpen: true, onClick: () => toggle(k) })),
      "-",
      { label: "Reset to Last, Chg, Chg%", onClick: () => { savePrefs({ columns: ["last", "change", "change_pct"] }); render(); } },
    ], { label: "Columns" });
  };
  $(".sortb").onclick = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    const setSort = (key, dir) => { savePrefs({ sort: { key, dir } }); render(); };
    const sortItem = (key, label, dir) => ({ label, checked: prefs.sort.key === key && (key === "manual" || prefs.sort.dir === dir), onClick: () => setSort(key, dir) });
    const setF = (patch) => { filter = { ...filter, ...patch }; render(); };
    showMenu(b.left - 140, b.bottom + 2, [
      { heading: "Sort" },
      sortItem("manual", "Manual (your order)", "asc"),
      sortItem("symbol", "Symbol A→Z", "asc"), sortItem("name", "Name A→Z", "asc"), sortItem("category", "Category", "asc"),
      sortItem("change_pct", "Change % (biggest rise first)", "desc"), sortItem("change_pct", "Change % (biggest fall first)", "asc"),
      sortItem("change", "Change (largest first)", "desc"), sortItem("last", "Last price (highest first)", "desc"),
      sortItem("spread", "Spread as % of price (widest first)", "desc"), sortItem("volatility", "Volatility (highest first)", "desc"),
      { heading: "Show only" },
      ...CATEGORIES.map((c) => ({ label: c.id ? c.label : "All categories", checked: filter.category === c.id, onClick: () => setF({ category: c.id }) })),
      { label: "Rising since the reference", checked: filter.change === "up", onClick: () => setF({ change: filter.change === "up" ? "" : "up" }) },
      { label: "Falling since the reference", checked: filter.change === "down", onClick: () => setF({ change: filter.change === "down" ? "" : "down" }) },
      { label: "With open positions", checked: filter.trading === "positions", onClick: () => setF({ trading: filter.trading === "positions" ? "" : "positions" }) },
      { label: "With pending orders", checked: filter.trading === "orders", onClick: () => setF({ trading: filter.trading === "orders" ? "" : "orders" }) },
      "-",
      { label: "Clear sort and filters", onClick: () => { filter = { category: "", change: "", trading: "" }; setSort("manual", "asc"); } },
    ], { label: "Sort and filter" });
  };

  // ---- instrument details ----------------------------------------------------------------------
  function setDetailsOpen(open) { savePrefs({ details_open: open }); det.dataset.open = String(open); renderDetails(); }

  function renderDetails() {
    const sym = ctx.selected();
    const i = inst(sym);
    if (!i) { det.innerHTML = ""; return; }
    const open = prefs.details_open;
    det.dataset.open = String(open);
    det.innerHTML = `<div class="dh" role="button" tabindex="0" aria-expanded="${open}" aria-controls="mw-db"><span class="chev">${icon("chevron")}</span>${instIcon(i, 20)}<b>${esc(sym)}</b><span class="nm">${esc(i.name)}</span></div>` +
      (open ? `<div class="db" id="mw-db"></div>` : "");
    const dh = det.querySelector(".dh");
    dh.onclick = () => setDetailsOpen(!open);
    dh.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDetailsOpen(!open); } };
    if (open) { renderDetailsLive(); maybeLoadConditions(); }
  }

  function renderDetailsLive() {
    const body = det.querySelector(".db");
    const sym = ctx.selected(), i = inst(sym);
    if (!body || !i) return;
    const row = ctx.feed.row(sym);
    const p = i.precision, t = i.trading ?? {};
    const st = rowState({ row, connected: ctx.feed.connected, paused: ctx.feed.paused, wallNow: Date.now() });
    const d = direction(row?.change);
    const pts = sparkPoints(row?.spark, 280, 40, 2);
    const stateText = { live: "", loading: "Loading…", stale: " · price may be out of date", disconnected: " · disconnected (last price received)", paused: " · simulation paused" }[st];
    const dt = (label, term) => term ? `<dt title="${esc(TERMS[term])}">${label}</dt>` : `<dt>${label}</dt>`;
    const ref = row?.ref_price;
    const prevClose = prefs.period === "day" ? ref : null;
    const html =
      `<div class="big"><span class="p" title="${esc(TERMS.last)}">${fmtPrice(row?.last, p)}</span><span class="${d}">${fmtChange(row?.change, p)} (${fmtPct(row?.change_pct)})</span><span style="color:var(--tx3);font-size:calc(11px*var(--fs,1))">since ${esc(PERIODS[prefs.period].label)}${esc(stateText)}</span></div>` +
      `<div class="tags"><span class="tag">${esc(CATEGORY_LABEL[i.asset_class] ?? i.asset_class)}</span><span class="tag sim" title="Prices are generated independently by Soba. They are not real market prices.">Simulated market</span><span class="tag">${i.tradable ? "Tradable 24/7 (simulated)" : "Not tradable"}</span></div>` +
      (pts ? `<svg class="spk" viewBox="0 0 280 40" preserveAspectRatio="none" role="img" aria-label="Last 24 simulated hours"><polyline points="${pts}" stroke="${d === "down" ? "var(--down)" : "var(--up)"}"/></svg>` : "") +
      `<dl>` +
      `${dt("Bid", "bid")}<dd>${fmtPrice(row?.bid, p)}</dd>${dt("Ask", "ask")}<dd>${fmtPrice(row?.ask, p)}</dd>` +
      `${dt("Spread", "spread")}<dd>${fmtPrice(row?.spread, p)}</dd>${dt("Volatility", "volatility")}<dd>${fmtVol(row?.volatility)}</dd>` +
      `<dt>Open</dt><dd>${fmtPrice(row?.open, p)}</dd><dt>${prefs.period === "day" ? "Prev. close" : "Reference"}</dt><dd>${fmtPrice(prevClose ?? ref, p)}</dd>` +
      `<dt>High</dt><dd>${fmtPrice(row?.high, p)}</dd><dt>Low</dt><dd>${fmtPrice(row?.low, p)}</dd>` +
      `<dt title="Simulated traded volume generated by Soba (not an exchange's volume).">Sim. volume</dt><dd>${fmtVolume(row?.volume)}</dd>${dt("Tick size", "tick")}<dd>${esc(i.tick_size)}</dd>` +
      `<dt>Min qty</dt><dd>${esc(t.min_quantity)}</dd><dt>Qty step</dt><dd>${esc(t.quantity_step)}</dd>` +
      `${dt("Multiplier", "multiplier")}<dd>${esc(t.contract_multiplier)}</dd><dt>Max leverage</dt><dd>${esc(t.max_leverage)}x</dd>` +
      `</dl><div class="desc">${esc(i.description ?? "")} Prices are generated by Soba's simulation and do not follow the real asset.</div>` +
      (ctx.learning() ? learnHtml(i) : "");
    body.innerHTML = html;
    body.querySelector(".cmp")?.addEventListener("click", () => ctx.openCompare([sym]));
    body.querySelector(".hidel")?.addEventListener("click", () => { ctx.setLearning(false); renderDetails(); say("Learning Assist is off. Turn it on again from the drawing toolbar's settings or the Market Watch menu."); });
  }

  function learnHtml(i) {
    const lines = ctx.characteristics(i);
    const cond = conditionsFor === i.symbol ? ctx.describeConditions(conditions) : [];
    return `<div class="learn" aria-label="Learning Assist"><h4>${icon("learn")}About this instrument</h4><ul>` +
      lines.map((l) => `<li><b>${esc(l.k)}:</b> ${esc(l.text)}</li>`).join("") + `</ul>` +
      `<h4 style="margin-top:8px">${icon("learn")}Market conditions now (measured)</h4><ul>` +
      (conditionsFor === i.symbol ? cond.map((l) => `<li><b>${esc(l.k)}</b><span class="lbl">${esc(l.label)}</span><br>${esc(l.text)}</li>`).join("") : `<li>Measuring…</li>`) +
      `</ul><div class="note">Measured from prices that already happened, the way a trader would. Not a prediction or a signal to buy or sell. The same quantity can mean very different risk on different instruments.</div>` +
      `<div class="acts"><button type="button" class="cmp">Compare with other instruments…</button><button type="button" class="hidel">Turn off Learning Assist</button></div></div>`;
  }

  async function maybeLoadConditions() {
    const sym = ctx.selected();
    if (!ctx.learning() || !inst(sym)) return;
    if (conditionsFor === sym && Date.now() - conditionsAt < 60_000) return;
    try {
      const c = await ctx.loadConditions(sym);
      if (ctx.selected() !== sym) return;       // you switched meanwhile: ignore the old answer
      conditions = c; conditionsFor = sym; conditionsAt = Date.now();
      renderDetailsLive();
    } catch { /* keep "Measuring…"; the next refresh tries again */ }
  }
  setInterval(() => { if (prefs.details_open && ctx.learning()) maybeLoadConditions(); }, 60_000);

  load();

  return {
    reload: load,
    selectedChanged,
    get list() { return list; },
    get lists() { return lists; },
    reload: load,
    get prefs() { return prefs; },
    inList: (sym) => !!list?.items.some((i) => i.symbol === sym),
    addSymbol: (sym) => addSymbol(sym),
    removeSymbol,
    toggleFav,
    isFav: (sym) => prefs.favorites.includes(sym),
    noteRecent(recents) { prefs = { ...prefs, recents }; },
    focus() { (rowEls.get(ctx.selected()) ?? rowEls.values().next().value ?? $(".listbtn")).focus(); },
    refreshLearning() { renderDetails(); },
    /** The instrument list arrived or changed (another market): show what exists there. */
    instrumentsChanged() { resubscribe(); render(); },
  };
}
