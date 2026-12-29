// Performance Analytics styles. It reuses the journal's look (cards, stats, tables, dialogs:
// static/journal/styles.js) and adds charts, the filter bar and the drill-down drawer.
// Gains and losses always carry a symbol and a word as well as a colour.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.an { display:flex; flex-direction:column; min-height:0; height:100%; color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.an .sr, .an-ws .sr, .an-drawer .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.an-v { font-variant-numeric:tabular-nums; font-weight:600; white-space:nowrap; }
.an-v.pos { color:var(--good-fg); } .an-v.neg { color:var(--bad-fg); } .an-v.zero { color:var(--tx1); }
.an-v span[aria-hidden] { font-size:.8em; }
.an-na { color:var(--tx3); }
.an-sample { display:inline-flex; gap:calc(3px*var(--d,1)); align-items:center; font-size:calc(10.5px*var(--fs,1)); padding:0 calc(6px*var(--d,1)); border-radius:9px; background:var(--bg4); color:var(--tx1); font-weight:600; }
.an-sample.small { background:color-mix(in srgb, var(--warn) 14%, transparent); color:var(--warn-text); }
.an-sample.low { background:color-mix(in srgb, var(--bad) 14%, transparent); color:var(--bad-text); }
.an-q { border:1px solid var(--bg6); background:transparent; color:var(--tx2); border-radius:50%; width:17px; height:17px; padding:0; font-size:calc(10.5px*var(--fs,1)); line-height:15px; cursor:pointer; flex:none; font-weight:700; }
.an-q:hover, .an-q:focus-visible { color:var(--ink); border-color:var(--accent); outline:none; }
.an-stat { position:relative; }
.an-stat .an-q { position:absolute; right:5px; top:5px; }
.an-stat small { display:block; color:var(--tx3); font-size:calc(10.5px*var(--fs,1)); margin-top:1px; }
.an-row { display:flex; align-items:center; gap:calc(6px*var(--d,1)); flex-wrap:wrap; }
.an-row .grow { flex:1; }
.an-period { display:flex; gap:calc(4px*var(--d,1)); flex-wrap:wrap; }
.an-period button { border:1px solid var(--bg6); background:var(--bg2); color:var(--tx1); border-radius:14px; padding:2px calc(9px*var(--d,1)); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
.an-period button[aria-pressed="true"] { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); }
.an-insight { border-left:3px solid var(--accent); padding:calc(4px*var(--d,1)) 0 calc(4px*var(--d,1)) calc(8px*var(--d,1)); margin:0; line-height:1.45; }
.an-insight.reliability { border-left-color:var(--info-text); }
.an-insight .lim { color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.an-focus { background:color-mix(in srgb, var(--accent) 8%, transparent); border:1px solid color-mix(in srgb, var(--accent) 35%, transparent); border-radius:8px; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); }
.an-meta { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); display:flex; flex-wrap:wrap; gap:calc(4px*var(--d,1)) calc(10px*var(--d,1)); align-items:center; }
.an-meta .subset { color:var(--warn-text); }
/* charts */
.an-chart { position:relative; user-select:none; }
.an-chart svg { display:block; width:100%; overflow:visible; touch-action:none; }
.an-chart svg:focus-visible { outline:2px solid var(--accent); outline-offset:2px; border-radius:4px; }
.an-chart .grid line { stroke:var(--bg4); }
.an-chart .axis text { fill:var(--tx3); font-size:calc(10px*var(--fs,1)); font-variant-numeric:tabular-nums; }
.an-chart .zero { stroke:var(--bg8); stroke-dasharray:3 3; }
.an-chart .xh { stroke:var(--tx2); stroke-dasharray:2 3; pointer-events:none; }
.an-chart .mk line { stroke-dasharray:2 3; }
.an-chart .mk text { font-size:calc(9.5px*var(--fs,1)); }
.an-tip { position:absolute; pointer-events:none; background:var(--bg3); border:1px solid var(--bg6); border-radius:6px; padding:calc(5px*var(--d,1)) calc(7px*var(--d,1)); font-size:calc(11.5px*var(--fs,1)); line-height:1.4; white-space:nowrap; z-index:2; box-shadow:0 6px 18px rgba(0,0,0,.4); }
.an-tools { display:flex; gap:calc(4px*var(--d,1)); align-items:center; flex-wrap:wrap; margin-bottom:4px; }
.an-tools .grow { flex:1; }
.an-legend { display:flex; gap:calc(10px*var(--d,1)); flex-wrap:wrap; font-size:calc(11px*var(--fs,1)); color:var(--tx2); }
.an-legend i { display:inline-block; width:14px; height:3px; border-radius:2px; vertical-align:middle; margin-right:4px; }
.an-legend i.dash { background:repeating-linear-gradient(90deg, currentColor 0 4px, transparent 4px 7px) !important; height:2px; }
.an-bars { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); }
.an-bars li > button, .an-bars li > div { display:grid; grid-template-columns:minmax(70px, 34%) 1fr auto; gap:calc(8px*var(--d,1)); align-items:center; width:100%; background:none; border:none; color:inherit; font:inherit; padding:calc(3px*var(--d,1)) calc(4px*var(--d,1)); border-radius:6px; text-align:left; }
.an-bars li > button { cursor:pointer; } .an-bars li > button:hover { background:var(--bg3); }
.an-bars .lab { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.an-bars .track { position:relative; height:12px; background:var(--bg2); border-radius:3px; }
.an-bars .track i { position:absolute; top:0; bottom:0; border-radius:3px; }
.an-bars .track i.pos { background:var(--good); } .an-bars .track i.neg { background:var(--bad); } .an-bars .track i.neu { background:var(--accent); }
.an-bars .track .mid { position:absolute; top:-2px; bottom:-2px; width:1px; background:var(--bg8); }
.an-bars .val { font-variant-numeric:tabular-nums; text-align:right; white-space:nowrap; font-size:calc(12px*var(--fs,1)); }
.an-hist { display:flex; align-items:flex-end; gap:2px; height:130px; padding-top:calc(6px*var(--d,1)); border-bottom:1px solid var(--bg5); }
.an-hist button { flex:1; min-width:6px; border:none; padding:0; background:var(--accent); border-radius:3px 3px 0 0; cursor:pointer; position:relative; }
.an-hist button.neg { background:var(--bad); } .an-hist button.pos { background:var(--good); }
.an-hist button:hover, .an-hist button:focus-visible { outline:2px solid #fff; outline-offset:0; }
.an-hist button.empty { background:var(--bg4); cursor:default; }
.an-hist-x { display:flex; justify-content:space-between; color:var(--tx3); font-size:calc(10px*var(--fs,1)); margin-top:3px; }
.an-heat { display:grid; gap:2px; font-size:calc(10px*var(--fs,1)); }
.an-heat .h { color:var(--tx3); text-align:center; }
.an-heat button { border:1px solid var(--bg4); border-radius:3px; min-height:20px; padding:0; color:var(--tx0); font:inherit; font-size:calc(9.5px*var(--fs,1)); cursor:pointer; }
.an-heat button.none { cursor:default; color:transparent; }
.an-matrix { display:grid; grid-template-columns:auto 1fr 1fr; gap:calc(6px*var(--d,1)); align-items:stretch; }
.an-matrix .h { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); align-self:end; }
.an-matrix .h.side { align-self:center; }
.an-matrix button, .an-cellwide button { border:1px solid var(--bg6); background:var(--bg2); border-radius:8px; color:inherit; font:inherit; padding:calc(8px*var(--d,1)); text-align:left; cursor:pointer; display:flex; flex-direction:column; gap:2px; }
.an-cellwide { margin-top:6px; } .an-cellwide button { width:100%; }
.an-matrix button:hover, .an-cellwide button:hover { border-color:var(--accent); }
.an-matrix b, .an-cellwide b { font-size:calc(16px*var(--fs,1)); }
.an-meter { height:8px; background:var(--bg4); border-radius:4px; overflow:hidden; }
.an-meter > i { display:block; height:100%; background:var(--accent); }
.an-meter > i.warn { background:var(--warn-text); } .an-meter > i.bad { background:var(--bad); }
.an-ci { position:relative; height:10px; background:var(--bg2); border-radius:5px; margin:4px 0; }
.an-ci i { position:absolute; top:2px; bottom:2px; background:color-mix(in srgb, var(--accent) 45%, transparent); border-radius:4px; }
.an-ci b { position:absolute; top:-1px; width:2px; height:12px; background:#fff; }
.an-table-wrap { overflow:auto; max-height:420px; }
.an-table-wrap.short { max-height:260px; }
.jr-table td.an-click, .jr-table tr.an-click { cursor:pointer; }
.jr-table tbody tr.static { cursor:default; } .jr-table tbody tr.static:hover td { background:none; }
/* full workspace (under the journal's overlay, so "open in journal" shows on top) */
.an-ws { position:fixed; inset:0; z-index:57; background:var(--bg0); color:var(--tx0); display:flex; flex-direction:column; font-size:calc(13px*var(--fs,1)); }
.an-ws[hidden] { display:none; }
.an-ws .jr-ws-content { gap:calc(14px*var(--d,1)); }
.an-ws h2 { margin:0; font-size:calc(17px*var(--fs,1)); }
.an-ws h2 .an-q { margin-left:6px; vertical-align:middle; }
.an-filterbar { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)) calc(8px*var(--d,1)); align-items:end; padding:calc(8px*var(--d,1)) calc(14px*var(--d,1)); border-bottom:1px solid var(--bg4); background:var(--bg1); }
.an-filterbar label[hidden] { display:none; }
.an-filterbar label { display:flex; flex-direction:column; gap:2px; color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.an-filterbar select, .an-filterbar input { width:auto; min-width:84px; padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)); }
.an-filterbar details { position:relative; }
.an-filterbar summary { cursor:pointer; list-style:none; border:1px solid var(--bg6); border-radius:7px; padding:calc(4px*var(--d,1)) calc(9px*var(--d,1)); background:var(--bg3); color:var(--tx1); font-size:calc(12px*var(--fs,1)); }
.an-filterbar summary::-webkit-details-marker { display:none; }
.an-filterbar details[open] > div { position:absolute; z-index:5; top:calc(100% + 4px); left:0; width:min(620px, 92vw); background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; padding:calc(12px*var(--d,1)); display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:calc(8px*var(--d,1)); box-shadow:0 18px 40px rgba(0,0,0,.5); }
.an-filterbar details[open] > div select, .an-filterbar details[open] > div input { width:100%; }
.an-chips { display:flex; flex-wrap:wrap; gap:calc(4px*var(--d,1)); padding:calc(6px*var(--d,1)) calc(14px*var(--d,1)) 0; }
.an-chips:empty { display:none; }
.an-chips button { border:1px solid var(--accent); background:color-mix(in srgb, var(--accent) 12%, transparent); color:var(--accent-text); border-radius:12px; padding:1px calc(8px*var(--d,1)); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
.an-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:calc(12px*var(--d,1)); align-items:start; }
.an-grid.wide { grid-template-columns:repeat(auto-fit, minmax(460px, 1fr)); }
.an-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:calc(8px*var(--d,1)); }
.an-drawer { position:fixed; top:0; right:0; bottom:0; width:min(560px, 100vw); z-index:58; background:var(--bg2); border-left:1px solid var(--bg6); display:flex; flex-direction:column; box-shadow:-12px 0 36px rgba(0,0,0,.45); color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.an-drawer header { display:flex; gap:calc(8px*var(--d,1)); align-items:center; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); border-bottom:1px solid var(--bg5); }
.an-drawer header h2 { margin:0; font-size:calc(14px*var(--fs,1)); flex:1; }
.an-drawer .body { flex:1; overflow:auto; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); }
.an-sim-run { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:calc(6px*var(--d,1)); }
@media (max-width: 760px) {
  .an-grid, .an-grid.wide { grid-template-columns:1fr; }
  .an-filterbar { padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); }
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
