// Performance Analytics styles. It reuses the journal's look (cards, stats, tables, dialogs:
// static/journal/styles.js) and adds charts, the filter bar and the drill-down drawer.
// Gains and losses always carry a symbol and a word as well as a colour.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.an { display:flex; flex-direction:column; min-height:0; height:100%; color:#e6e8eb; font-size:13px; }
.an .sr, .an-ws .sr, .an-drawer .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.an-v { font-variant-numeric:tabular-nums; font-weight:600; white-space:nowrap; }
.an-v.pos { color:#4caf8f; } .an-v.neg { color:#ef6b67; } .an-v.zero { color:#c9ced6; }
.an-v span[aria-hidden] { font-size:.8em; }
.an-na { color:#8b93a1; }
.an-sample { display:inline-flex; gap:3px; align-items:center; font-size:10.5px; padding:0 6px; border-radius:9px; background:#232834; color:#c9ced6; font-weight:600; }
.an-sample.small { background:rgba(255,198,92,.14); color:#ffe1a6; }
.an-sample.low { background:rgba(239,107,103,.14); color:#ffb4b0; }
.an-q { border:1px solid #2e3442; background:transparent; color:#9aa3b2; border-radius:50%; width:17px; height:17px; padding:0; font-size:10.5px; line-height:15px; cursor:pointer; flex:none; font-weight:700; }
.an-q:hover, .an-q:focus-visible { color:#fff; border-color:#ff7a1a; outline:none; }
.an-stat { position:relative; }
.an-stat .an-q { position:absolute; right:5px; top:5px; }
.an-stat small { display:block; color:#8b93a1; font-size:10.5px; margin-top:1px; }
.an-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.an-row .grow { flex:1; }
.an-period { display:flex; gap:4px; flex-wrap:wrap; }
.an-period button { border:1px solid #2e3442; background:#161a21; color:#c9ced6; border-radius:14px; padding:2px 9px; font:inherit; font-size:11.5px; cursor:pointer; }
.an-period button[aria-pressed="true"] { border-color:#ff7a1a; background:rgba(255,122,26,.16); color:#fff; }
.an-insight { border-left:3px solid #ff7a1a; padding:4px 0 4px 8px; margin:0; line-height:1.45; }
.an-insight.reliability { border-left-color:#7fb3ff; }
.an-insight .lim { color:#8b93a1; font-size:11px; }
.an-focus { background:rgba(255,122,26,.08); border:1px solid rgba(255,122,26,.35); border-radius:8px; padding:8px 10px; }
.an-meta { color:#8b93a1; font-size:11.5px; display:flex; flex-wrap:wrap; gap:4px 10px; align-items:center; }
.an-meta .subset { color:#ffc65c; }
/* charts */
.an-chart { position:relative; user-select:none; }
.an-chart svg { display:block; width:100%; overflow:visible; touch-action:none; }
.an-chart svg:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; border-radius:4px; }
.an-chart .grid line { stroke:#222733; }
.an-chart .axis text { fill:#8b93a1; font-size:10px; font-variant-numeric:tabular-nums; }
.an-chart .zero { stroke:#4a5262; stroke-dasharray:3 3; }
.an-chart .xh { stroke:#9aa3b2; stroke-dasharray:2 3; pointer-events:none; }
.an-chart .mk line { stroke-dasharray:2 3; }
.an-chart .mk text { font-size:9.5px; }
.an-tip { position:absolute; pointer-events:none; background:#1d2029; border:1px solid #2e3442; border-radius:6px; padding:5px 7px; font-size:11.5px; line-height:1.4; white-space:nowrap; z-index:2; box-shadow:0 6px 18px rgba(0,0,0,.4); }
.an-tools { display:flex; gap:4px; align-items:center; flex-wrap:wrap; margin-bottom:4px; }
.an-tools .grow { flex:1; }
.an-legend { display:flex; gap:10px; flex-wrap:wrap; font-size:11px; color:#9aa3b2; }
.an-legend i { display:inline-block; width:14px; height:3px; border-radius:2px; vertical-align:middle; margin-right:4px; }
.an-legend i.dash { background:repeating-linear-gradient(90deg, currentColor 0 4px, transparent 4px 7px) !important; height:2px; }
.an-bars { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:3px; }
.an-bars li > button, .an-bars li > div { display:grid; grid-template-columns:minmax(70px, 34%) 1fr auto; gap:8px; align-items:center; width:100%; background:none; border:none; color:inherit; font:inherit; padding:3px 4px; border-radius:6px; text-align:left; }
.an-bars li > button { cursor:pointer; } .an-bars li > button:hover { background:#1b1f27; }
.an-bars .lab { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.an-bars .track { position:relative; height:12px; background:#161a21; border-radius:3px; }
.an-bars .track i { position:absolute; top:0; bottom:0; border-radius:3px; }
.an-bars .track i.pos { background:#4caf8f; } .an-bars .track i.neg { background:#ef6b67; } .an-bars .track i.neu { background:#ff7a1a; }
.an-bars .track .mid { position:absolute; top:-2px; bottom:-2px; width:1px; background:#4a5262; }
.an-bars .val { font-variant-numeric:tabular-nums; text-align:right; white-space:nowrap; font-size:12px; }
.an-hist { display:flex; align-items:flex-end; gap:2px; height:130px; padding-top:6px; border-bottom:1px solid #2a303c; }
.an-hist button { flex:1; min-width:6px; border:none; padding:0; background:#ff7a1a; border-radius:3px 3px 0 0; cursor:pointer; position:relative; }
.an-hist button.neg { background:#ef6b67; } .an-hist button.pos { background:#4caf8f; }
.an-hist button:hover, .an-hist button:focus-visible { outline:2px solid #fff; outline-offset:0; }
.an-hist button.empty { background:#232834; cursor:default; }
.an-hist-x { display:flex; justify-content:space-between; color:#8b93a1; font-size:10px; margin-top:3px; }
.an-heat { display:grid; gap:2px; font-size:10px; }
.an-heat .h { color:#8b93a1; text-align:center; }
.an-heat button { border:1px solid #232834; border-radius:3px; min-height:20px; padding:0; color:#e6e8eb; font:inherit; font-size:9.5px; cursor:pointer; }
.an-heat button.none { cursor:default; color:transparent; }
.an-matrix { display:grid; grid-template-columns:auto 1fr 1fr; gap:6px; align-items:stretch; }
.an-matrix .h { color:#8b93a1; font-size:11.5px; align-self:end; }
.an-matrix .h.side { align-self:center; }
.an-matrix button, .an-cellwide button { border:1px solid #2e3442; background:#161a21; border-radius:8px; color:inherit; font:inherit; padding:8px; text-align:left; cursor:pointer; display:flex; flex-direction:column; gap:2px; }
.an-cellwide { margin-top:6px; } .an-cellwide button { width:100%; }
.an-matrix button:hover, .an-cellwide button:hover { border-color:#ff7a1a; }
.an-matrix b, .an-cellwide b { font-size:16px; }
.an-meter { height:8px; background:#232834; border-radius:4px; overflow:hidden; }
.an-meter > i { display:block; height:100%; background:#ff7a1a; }
.an-meter > i.warn { background:#ffc65c; } .an-meter > i.bad { background:#ef6b67; }
.an-ci { position:relative; height:10px; background:#161a21; border-radius:5px; margin:4px 0; }
.an-ci i { position:absolute; top:2px; bottom:2px; background:rgba(255,122,26,.45); border-radius:4px; }
.an-ci b { position:absolute; top:-1px; width:2px; height:12px; background:#fff; }
.an-table-wrap { overflow:auto; max-height:420px; }
.an-table-wrap.short { max-height:260px; }
.jr-table td.an-click, .jr-table tr.an-click { cursor:pointer; }
.jr-table tbody tr.static { cursor:default; } .jr-table tbody tr.static:hover td { background:none; }
/* full workspace (under the journal's overlay, so "open in journal" shows on top) */
.an-ws { position:fixed; inset:0; z-index:57; background:#0f1115; color:#e6e8eb; display:flex; flex-direction:column; font-size:13px; }
.an-ws[hidden] { display:none; }
.an-ws .jr-ws-content { gap:14px; }
.an-ws h2 { margin:0; font-size:17px; }
.an-ws h2 .an-q { margin-left:6px; vertical-align:middle; }
.an-filterbar { display:flex; flex-wrap:wrap; gap:6px 8px; align-items:end; padding:8px 14px; border-bottom:1px solid #222733; background:#13161c; }
.an-filterbar label[hidden] { display:none; }
.an-filterbar label { display:flex; flex-direction:column; gap:2px; color:#8b93a1; font-size:11px; }
.an-filterbar select, .an-filterbar input { width:auto; min-width:84px; padding:4px 6px; }
.an-filterbar details { position:relative; }
.an-filterbar summary { cursor:pointer; list-style:none; border:1px solid #2e3442; border-radius:7px; padding:4px 9px; background:#1d2029; color:#c9ced6; font-size:12px; }
.an-filterbar summary::-webkit-details-marker { display:none; }
.an-filterbar details[open] > div { position:absolute; z-index:5; top:calc(100% + 4px); left:0; width:min(620px, 92vw); background:#1d2029; border:1px solid #2e3442; border-radius:10px; padding:12px; display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:8px; box-shadow:0 18px 40px rgba(0,0,0,.5); }
.an-filterbar details[open] > div select, .an-filterbar details[open] > div input { width:100%; }
.an-chips { display:flex; flex-wrap:wrap; gap:4px; padding:6px 14px 0; }
.an-chips:empty { display:none; }
.an-chips button { border:1px solid #ff7a1a; background:rgba(255,122,26,.12); color:#ffd2b0; border-radius:12px; padding:1px 8px; font:inherit; font-size:11.5px; cursor:pointer; }
.an-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:12px; align-items:start; }
.an-grid.wide { grid-template-columns:repeat(auto-fit, minmax(460px, 1fr)); }
.an-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:8px; }
.an-drawer { position:fixed; top:0; right:0; bottom:0; width:min(560px, 100vw); z-index:58; background:#171a21; border-left:1px solid #2e3442; display:flex; flex-direction:column; box-shadow:-12px 0 36px rgba(0,0,0,.45); color:#e6e8eb; font-size:13px; }
.an-drawer header { display:flex; gap:8px; align-items:center; padding:10px 12px; border-bottom:1px solid #262b36; }
.an-drawer header h2 { margin:0; font-size:14px; flex:1; }
.an-drawer .body { flex:1; overflow:auto; padding:10px 12px; display:flex; flex-direction:column; gap:10px; }
.an-sim-run { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:6px; }
@media (max-width: 760px) {
  .an-grid, .an-grid.wide { grid-template-columns:1fr; }
  .an-filterbar { padding:6px 8px; }
  .an-matrix { grid-template-columns:1fr 1fr; } .an-matrix .h.side { display:none; }
}
@media print { .an-ws { position:static; } .an-filterbar, .jr-ws-nav, .jr-ws-top button { display:none; } }
`;

export function injectAnalyticsCss() {
  injectJournalCss();
  if (document.getElementById("an-css")) return;
  const s = document.createElement("style");
  s.id = "an-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
