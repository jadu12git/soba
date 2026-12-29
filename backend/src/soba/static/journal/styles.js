// Journal styles (one place, injected once). Soba's dark chart theme with orange accents.
// Outcomes and statuses always carry a word and a symbol, so nothing relies on colour alone.

const CSS = `
.jr { display:flex; flex-direction:column; min-height:0; height:100%; color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.jr .sr, .jr-ws .sr, .jr-dlg .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.jr-head { display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:calc(10px*var(--d,1)) calc(10px*var(--d,1)) calc(6px*var(--d,1)); }
.jr-head h2 { margin:0; font-size:calc(14px*var(--fs,1)); flex:1; }
.jr-ibtn { border:1px solid var(--bg6); background:var(--bg3); color:var(--tx1); border-radius:7px; padding:calc(4px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.jr-ibtn:hover { color:var(--ink); border-color:var(--bg8); }
.jr-ibtn:focus-visible, .jr button:focus-visible, .jr-ws button:focus-visible, .jr-dlg button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.jr-btn { border:1px solid var(--accent); background:var(--accent); color:var(--on-accent); font-weight:600; border-radius:8px; padding:calc(6px*var(--d,1)) calc(12px*var(--d,1)); font:inherit; font-weight:600; cursor:pointer; }
.jr-btn.ghost { background:transparent; color:var(--accent-text); }
.jr-btn:disabled { opacity:.5; cursor:default; }
.jr-tabs { display:flex; gap:2px; padding:0 calc(8px*var(--d,1)); border-bottom:1px solid var(--bg5); }
.jr-tabs button { flex:1; border:none; background:transparent; color:var(--tx2); padding:calc(8px*var(--d,1)) calc(4px*var(--d,1)); font:inherit; cursor:pointer; border-bottom:2px solid transparent; }
.jr-tabs button[aria-selected="true"] { color:var(--ink); border-bottom-color:var(--accent); }
.jr-tabs .count { display:inline-block; min-width:16px; padding:0 calc(4px*var(--d,1)); margin-left:4px; border-radius:8px; background:var(--accent); color:var(--on-accent); font-size:calc(10.5px*var(--fs,1)); font-weight:700; }
.jr-body { flex:1; min-height:0; overflow:auto; padding:calc(10px*var(--d,1)); display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); }
.jr-card { background:var(--bg3); border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)); }
.jr-card h3 { margin:0 0 6px; font-size:calc(12px*var(--fs,1)); color:var(--tx2); font-weight:600; text-transform:uppercase; letter-spacing:.04em; display:flex; align-items:center; gap:calc(6px*var(--d,1)); }
.jr-card h3 .grow { flex:1; }
.jr-muted { color:var(--tx3); }
.jr-small { font-size:calc(11.5px*var(--fs,1)); }
.jr-kv { display:grid; grid-template-columns:auto 1fr; gap:calc(3px*var(--d,1)) calc(10px*var(--d,1)); }
.jr-kv dt { color:var(--tx3); } .jr-kv dd { margin:0; text-align:right; font-variant-numeric:tabular-nums; }
.jr-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(92px, 1fr)); gap:calc(6px*var(--d,1)); }
.jr-stat { background:var(--bg1); border:1px solid var(--bg4); border-radius:8px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); }
.jr-stat b { display:block; font-size:calc(15px*var(--fs,1)); font-variant-numeric:tabular-nums; }
.jr-stat span { color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.jr-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.jr-row { display:grid; grid-template-columns:1fr auto; gap:2px calc(8px*var(--d,1)); padding:calc(7px*var(--d,1)) calc(8px*var(--d,1)); border-radius:8px; border:1px solid var(--bg4); background:var(--bg2); cursor:pointer; text-align:left; color:inherit; font:inherit; width:100%; }
.jr-row:hover { border-color:var(--bg7); }
.jr-row .sym { font-weight:600; }
.jr-row .meta { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); }
.jr-out { font-variant-numeric:tabular-nums; font-weight:600; }
.jr-out.profit { color:var(--good-fg); } .jr-out.loss { color:var(--bad-fg); } .jr-out.breakeven { color:var(--tx1); }
.jr-status { font-size:calc(11.5px*var(--fs,1)); color:var(--tx1); white-space:nowrap; }
.jr-status.not_reviewed { color:var(--accent-text); }
.jr-status.reviewed { color:var(--good-text); }
.jr-pill { display:inline-flex; align-items:center; gap:calc(4px*var(--d,1)); padding:1px calc(7px*var(--d,1)); border-radius:10px; background:var(--bg4); color:var(--tx1); font-size:calc(11px*var(--fs,1)); }
.jr-pill.sim { background:color-mix(in srgb, var(--accent) 14%, transparent); color:var(--accent-text); }
.jr textarea, .jr input, .jr select, .jr-ws textarea, .jr-ws input, .jr-ws select, .jr-dlg textarea, .jr-dlg input, .jr-dlg select {
  background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; width:100%; box-sizing:border-box; }
.jr input[type=checkbox], .jr-ws input[type=checkbox], .jr-dlg input[type=checkbox], .jr-ws input[type=radio], .jr-dlg input[type=radio], .jr input[type=radio] { width:auto; accent-color:var(--accent); }
.jr textarea:focus, .jr input:focus, .jr select:focus, .jr-ws textarea:focus, .jr-ws input:focus, .jr-ws select:focus, .jr-dlg textarea:focus, .jr-dlg input:focus, .jr-dlg select:focus { outline:2px solid var(--accent); outline-offset:-1px; }
.jr label, .jr-ws label.f, .jr-dlg label.f { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); color:var(--tx2); font-size:calc(12px*var(--fs,1)); }
.jr-ws label.f, .jr-dlg label.f { margin-bottom:8px; }
.jr-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:calc(8px*var(--d,1)); }
.jr-chips { display:flex; flex-wrap:wrap; gap:calc(4px*var(--d,1)); }
.jr-chip { border:1px solid var(--bg6); background:var(--bg2); color:var(--tx1); border-radius:14px; padding:calc(3px*var(--d,1)) calc(9px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.jr-chip[aria-pressed="true"] { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); }
.jr-chip[aria-pressed="true"]::before { content:"✓ "; }
.jr-chip.pos[aria-pressed="true"] { border-color:var(--good); background:color-mix(in srgb, var(--good) 16%, transparent); }
.jr-save { font-size:calc(11.5px*var(--fs,1)); color:var(--tx3); min-height:1.2em; }
.jr-save.failed { color:var(--bad-text); } .jr-save.local { color:var(--warn-text); }
.jr-note { border-left:3px solid var(--accent); padding:2px 0 2px calc(8px*var(--d,1)); margin:0; }
.jr-note .when { color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.jr-md p { margin:0 0 6px; } .jr-md ul, .jr-md ol { margin:0 0 6px; padding-left:18px; } .jr-md h4, .jr-md h5, .jr-md h6 { margin:6px 0 4px; }
.jr-md .md-check { list-style:none; padding-left:2px; }
.jr-learn { background:color-mix(in srgb, var(--info-text) 8%, transparent); border:1px solid color-mix(in srgb, var(--info-text) 25%, transparent); border-radius:8px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); color:var(--info-text); font-size:calc(12px*var(--fs,1)); line-height:1.45; }
.jr-warn { background:color-mix(in srgb, var(--warn) 8%, transparent); border:1px solid color-mix(in srgb, var(--warn) 30%, transparent); border-radius:8px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); color:var(--warn-text); font-size:calc(12px*var(--fs,1)); }
.jr-empty { color:var(--tx3); text-align:center; padding:calc(16px*var(--d,1)) calc(6px*var(--d,1)); line-height:1.5; }
.jr-check { display:flex; gap:calc(8px*var(--d,1)); align-items:flex-start; padding:calc(5px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); }
.jr-check:last-child { border-bottom:none; }
.jr-check .mark { flex:none; width:20px; text-align:center; font-weight:700; }
.jr-check.met .mark { color:var(--good-fg); } .jr-check.not_met .mark { color:var(--bad-fg); } .jr-check.unavailable .mark { color:var(--tx3); }
.jr-check .ev { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); }
.jr-table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.jr-table th { text-align:left; font-weight:600; color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); padding:calc(6px*var(--d,1)); border-bottom:1px solid var(--bg5); position:sticky; top:0; background:var(--bg2); }
.jr-table td { padding:calc(6px*var(--d,1)); border-bottom:1px solid var(--bg3); }
.jr-table tbody tr { cursor:pointer; } .jr-table tbody tr:hover td { background:var(--bg3); }
.jr-table th button { background:none; border:none; color:inherit; font:inherit; cursor:pointer; padding:0; }
.jr-table .num { text-align:right; }

/* full workspace: covers the page, the chart and the market keep running underneath */
.jr-ws { position:fixed; inset:0; z-index:60; background:var(--bg0); color:var(--tx0); display:flex; flex-direction:column; font-size:calc(13px*var(--fs,1)); }
.jr-ws[hidden] { display:none; }
.jr-ws-top { display:flex; align-items:center; gap:calc(10px*var(--d,1)); padding:calc(8px*var(--d,1)) calc(14px*var(--d,1)); border-bottom:1px solid var(--bg4); background:var(--bg2); flex-wrap:wrap; }
.jr-ws-top h1 { font-size:calc(15px*var(--fs,1)); margin:0; }
.jr-ws-top .grow { flex:1; }
.jr-ws-top select { width:auto; }
.jr-ws-main { flex:1; min-height:0; display:flex; }
.jr-ws-nav { width:190px; flex:none; border-right:1px solid var(--bg4); padding:calc(10px*var(--d,1)) calc(6px*var(--d,1)); display:flex; flex-direction:column; gap:2px; background:var(--bg1); overflow:auto; }
.jr-ws-nav button { text-align:left; background:transparent; border:none; color:var(--tx1); padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border-radius:7px; font:inherit; cursor:pointer; display:flex; justify-content:space-between; }
.jr-ws-nav button[aria-current="page"] { background:color-mix(in srgb, var(--accent) 14%, transparent); color:var(--ink); }
.jr-ws-content { flex:1; min-width:0; overflow:auto; padding:calc(16px*var(--d,1)) calc(20px*var(--d,1)) calc(40px*var(--d,1)); display:flex; flex-direction:column; gap:calc(12px*var(--d,1)); }
.jr-ws-content h2 { margin:0; font-size:calc(17px*var(--fs,1)); }
.jr-ws-cols { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:calc(12px*var(--d,1)); align-items:start; }
.jr-filters { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)); align-items:end; }
.jr-filters label { display:flex; flex-direction:column; gap:2px; color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.jr-filters input, .jr-filters select { width:auto; min-width:90px; }
.jr-cal { display:grid; grid-template-columns:repeat(7, 1fr); gap:calc(4px*var(--d,1)); }
.jr-cal .dow { color:var(--tx3); font-size:calc(11px*var(--fs,1)); text-align:center; }
.jr-cal button { min-height:66px; border:1px solid var(--bg4); background:var(--bg2); border-radius:8px; color:inherit; font:inherit; text-align:left; padding:calc(5px*var(--d,1)) calc(6px*var(--d,1)); cursor:pointer; display:flex; flex-direction:column; gap:2px; }
.jr-cal button.profit { border-color:color-mix(in srgb, var(--good) 50%, transparent); } .jr-cal button.loss { border-color:color-mix(in srgb, var(--bad) 50%, transparent); }
.jr-cal button.today { outline:1px solid var(--accent); }
.jr-cal button[aria-pressed="true"] { background:var(--bg4); }
.jr-cal .d { font-weight:600; font-size:calc(12px*var(--fs,1)); }
.jr-cal .s { font-size:calc(11px*var(--fs,1)); color:var(--tx2); }
.jr-cal .blank { min-height:66px; }
.jr-bar { height:7px; background:var(--bg4); border-radius:4px; overflow:hidden; }
.jr-bar > i { display:block; height:100%; background:var(--accent); }
.jr-tl { list-style:none; margin:0; padding:0 0 0 calc(14px*var(--d,1)); border-left:2px solid var(--bg5); display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); }
.jr-tl li { position:relative; }
.jr-tl li::before { content:""; position:absolute; left:-19px; top:5px; width:8px; height:8px; border-radius:50%; background:var(--tx3); }
.jr-tl li.broker::before { background:var(--info-text); } .jr-tl li.journal::before { background:var(--accent); } .jr-tl li.plan::before { background:var(--violet); }
.jr-tl .src { font-size:calc(10.5px*var(--fs,1)); color:var(--tx3); text-transform:uppercase; letter-spacing:.04em; }
.jr-chart { height:340px; border:1px solid var(--bg4); border-radius:8px; position:relative; }
.jr-chart .lbl { position:absolute; left:8px; top:6px; z-index:3; font-size:calc(11px*var(--fs,1)); color:var(--accent-text); background:color-mix(in srgb, var(--bg0) 80%, transparent); padding:2px calc(6px*var(--d,1)); border-radius:5px; pointer-events:none; }
.jr-replay { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)); align-items:center; }
.jr-replay input[type=range] { flex:1; min-width:140px; }
.jr-thumbs { display:flex; flex-wrap:wrap; gap:calc(8px*var(--d,1)); }
.jr-thumbs figure { margin:0; width:150px; }
.jr-thumbs img { width:150px; height:94px; object-fit:cover; border-radius:6px; border:1px solid var(--bg6); background:var(--bg1); cursor:zoom-in; }
.jr-thumbs figcaption { font-size:calc(11px*var(--fs,1)); color:var(--tx3); }
.jr-dlg-back { position:fixed; inset:0; z-index:95; background:rgba(0,0,0,.5); display:grid; place-items:center; }
.jr-dlg:focus { outline:none; }
.jr-dlg { width:min(560px, calc(100vw - 20px)); max-height:90vh; overflow:auto; background:var(--bg3); border:1px solid var(--bg6); border-radius:12px; padding:calc(16px*var(--d,1)); color:var(--tx0); font-size:calc(13px*var(--fs,1)); box-shadow:0 18px 48px rgba(0,0,0,.55); }
.jr-dlg.wide { width:min(900px, calc(100vw - 20px)); }
.jr-dlg h2 { margin:0 0 10px; font-size:calc(15px*var(--fs,1)); }
.jr-dlg .btns { display:flex; justify-content:flex-end; gap:calc(8px*var(--d,1)); margin-top:12px; flex-wrap:wrap; position:sticky; bottom:-16px; background:var(--bg3); padding:calc(8px*var(--d,1)) 0 calc(4px*var(--d,1)); }
.jr-dlg .err { color:var(--bad-text); min-height:1.2em; margin:6px 0 0; }
.jr-dlg img.full { max-width:100%; border-radius:8px; }
@media (max-width: 760px) {
  .jr-ws-main { flex-direction:column; }
  .jr-ws-nav { width:auto; flex-direction:row; overflow-x:auto; border-right:none; border-bottom:1px solid var(--bg4); padding:calc(6px*var(--d,1)); }
  .jr-ws-nav button { white-space:nowrap; }
  .jr-ws-content { padding:calc(12px*var(--d,1)); }
  .jr-grid2 { grid-template-columns:1fr; }
}
@media (prefers-reduced-motion: reduce) { .jr-ws, .jr-dlg { transition:none; } }
`;

export function injectJournalCss() {
  if (document.getElementById("jr-css")) return;
  const s = document.createElement("style");
  s.id = "jr-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
