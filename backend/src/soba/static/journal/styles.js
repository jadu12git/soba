// Journal styles (one place, injected once). Soba's dark chart theme with orange accents.
// Outcomes and statuses always carry a word and a symbol, so nothing relies on colour alone.

const CSS = `
.jr { display:flex; flex-direction:column; min-height:0; height:100%; color:#e6e8eb; font-size:13px; }
.jr .sr, .jr-ws .sr, .jr-dlg .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.jr-head { display:flex; align-items:center; gap:6px; padding:10px 10px 6px; }
.jr-head h2 { margin:0; font-size:14px; flex:1; }
.jr-ibtn { border:1px solid #2e3442; background:#1d2029; color:#c9ced6; border-radius:7px; padding:4px 8px; font:inherit; font-size:12px; cursor:pointer; }
.jr-ibtn:hover { color:#fff; border-color:#454d5e; }
.jr-ibtn:focus-visible, .jr button:focus-visible, .jr-ws button:focus-visible, .jr-dlg button:focus-visible { outline:2px solid #ff7a1a; outline-offset:1px; }
.jr-btn { border:1px solid #ff7a1a; background:#ff7a1a; color:#1b1b1b; font-weight:600; border-radius:8px; padding:6px 12px; font:inherit; font-weight:600; cursor:pointer; }
.jr-btn.ghost { background:transparent; color:#ffb27a; }
.jr-btn:disabled { opacity:.5; cursor:default; }
.jr-tabs { display:flex; gap:2px; padding:0 8px; border-bottom:1px solid #262b36; }
.jr-tabs button { flex:1; border:none; background:transparent; color:#9aa3b2; padding:8px 4px; font:inherit; cursor:pointer; border-bottom:2px solid transparent; }
.jr-tabs button[aria-selected="true"] { color:#fff; border-bottom-color:#ff7a1a; }
.jr-tabs .count { display:inline-block; min-width:16px; padding:0 4px; margin-left:4px; border-radius:8px; background:#ff7a1a; color:#1b1b1b; font-size:10.5px; font-weight:700; }
.jr-body { flex:1; min-height:0; overflow:auto; padding:10px; display:flex; flex-direction:column; gap:10px; }
.jr-card { background:#1b1f27; border:1px solid #262b36; border-radius:10px; padding:10px; }
.jr-card h3 { margin:0 0 6px; font-size:12px; color:#9aa3b2; font-weight:600; text-transform:uppercase; letter-spacing:.04em; display:flex; align-items:center; gap:6px; }
.jr-card h3 .grow { flex:1; }
.jr-muted { color:#8b93a1; }
.jr-small { font-size:11.5px; }
.jr-kv { display:grid; grid-template-columns:auto 1fr; gap:3px 10px; }
.jr-kv dt { color:#8b93a1; } .jr-kv dd { margin:0; text-align:right; font-variant-numeric:tabular-nums; }
.jr-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(92px, 1fr)); gap:6px; }
.jr-stat { background:#151820; border:1px solid #232834; border-radius:8px; padding:6px 8px; }
.jr-stat b { display:block; font-size:15px; font-variant-numeric:tabular-nums; }
.jr-stat span { color:#8b93a1; font-size:11px; }
.jr-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; }
.jr-row { display:grid; grid-template-columns:1fr auto; gap:2px 8px; padding:7px 8px; border-radius:8px; border:1px solid #232834; background:#161a21; cursor:pointer; text-align:left; color:inherit; font:inherit; width:100%; }
.jr-row:hover { border-color:#3a4252; }
.jr-row .sym { font-weight:600; }
.jr-row .meta { color:#8b93a1; font-size:11.5px; }
.jr-out { font-variant-numeric:tabular-nums; font-weight:600; }
.jr-out.profit { color:#4caf8f; } .jr-out.loss { color:#ef6b67; } .jr-out.breakeven { color:#c9ced6; }
.jr-status { font-size:11.5px; color:#c9ced6; white-space:nowrap; }
.jr-status.not_reviewed { color:#ffb27a; }
.jr-status.reviewed { color:#8fd3b6; }
.jr-pill { display:inline-flex; align-items:center; gap:4px; padding:1px 7px; border-radius:10px; background:#232834; color:#c9ced6; font-size:11px; }
.jr-pill.sim { background:rgba(255,122,26,.14); color:#ffb27a; }
.jr textarea, .jr input, .jr select, .jr-ws textarea, .jr-ws input, .jr-ws select, .jr-dlg textarea, .jr-dlg input, .jr-dlg select {
  background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:6px 8px; font:inherit; width:100%; box-sizing:border-box; }
.jr input[type=checkbox], .jr-ws input[type=checkbox], .jr-dlg input[type=checkbox], .jr-ws input[type=radio], .jr-dlg input[type=radio], .jr input[type=radio] { width:auto; accent-color:#ff7a1a; }
.jr textarea:focus, .jr input:focus, .jr select:focus, .jr-ws textarea:focus, .jr-ws input:focus, .jr-ws select:focus, .jr-dlg textarea:focus, .jr-dlg input:focus, .jr-dlg select:focus { outline:2px solid #ff7a1a; outline-offset:-1px; }
.jr label, .jr-ws label.f, .jr-dlg label.f { display:flex; flex-direction:column; gap:3px; color:#9aa3b2; font-size:12px; }
.jr-ws label.f, .jr-dlg label.f { margin-bottom:8px; }
.jr-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
.jr-chips { display:flex; flex-wrap:wrap; gap:4px; }
.jr-chip { border:1px solid #2e3442; background:#161a21; color:#c9ced6; border-radius:14px; padding:3px 9px; font:inherit; font-size:12px; cursor:pointer; }
.jr-chip[aria-pressed="true"] { border-color:#ff7a1a; background:rgba(255,122,26,.16); color:#fff; }
.jr-chip[aria-pressed="true"]::before { content:"✓ "; }
.jr-chip.pos[aria-pressed="true"] { border-color:#4caf8f; background:rgba(76,175,143,.16); }
.jr-save { font-size:11.5px; color:#8b93a1; min-height:1.2em; }
.jr-save.failed { color:#ff8a80; } .jr-save.local { color:#ffc65c; }
.jr-note { border-left:3px solid #ff7a1a; padding:2px 0 2px 8px; margin:0; }
.jr-note .when { color:#8b93a1; font-size:11px; }
.jr-md p { margin:0 0 6px; } .jr-md ul, .jr-md ol { margin:0 0 6px; padding-left:18px; } .jr-md h4, .jr-md h5, .jr-md h6 { margin:6px 0 4px; }
.jr-md .md-check { list-style:none; padding-left:2px; }
.jr-learn { background:rgba(127,179,255,.08); border:1px solid rgba(127,179,255,.25); border-radius:8px; padding:7px 9px; color:#cfe0ff; font-size:12px; line-height:1.45; }
.jr-warn { background:rgba(255,198,92,.08); border:1px solid rgba(255,198,92,.3); border-radius:8px; padding:7px 9px; color:#ffe1a6; font-size:12px; }
.jr-empty { color:#8b93a1; text-align:center; padding:16px 6px; line-height:1.5; }
.jr-check { display:flex; gap:8px; align-items:flex-start; padding:5px 0; border-bottom:1px solid #222733; }
.jr-check:last-child { border-bottom:none; }
.jr-check .mark { flex:none; width:20px; text-align:center; font-weight:700; }
.jr-check.met .mark { color:#4caf8f; } .jr-check.not_met .mark { color:#ef6b67; } .jr-check.unavailable .mark { color:#8b93a1; }
.jr-check .ev { color:#8b93a1; font-size:11.5px; }
.jr-table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.jr-table th { text-align:left; font-weight:600; color:#8b93a1; font-size:11.5px; padding:6px; border-bottom:1px solid #2a303c; position:sticky; top:0; background:#171a21; }
.jr-table td { padding:6px; border-bottom:1px solid #20252f; }
.jr-table tbody tr { cursor:pointer; } .jr-table tbody tr:hover td { background:#1b1f27; }
.jr-table th button { background:none; border:none; color:inherit; font:inherit; cursor:pointer; padding:0; }
.jr-table .num { text-align:right; }

/* full workspace: covers the page, the chart and the market keep running underneath */
.jr-ws { position:fixed; inset:0; z-index:60; background:#0f1115; color:#e6e8eb; display:flex; flex-direction:column; font-size:13px; }
.jr-ws[hidden] { display:none; }
.jr-ws-top { display:flex; align-items:center; gap:10px; padding:8px 14px; border-bottom:1px solid #222733; background:#171a21; flex-wrap:wrap; }
.jr-ws-top h1 { font-size:15px; margin:0; }
.jr-ws-top .grow { flex:1; }
.jr-ws-top select { width:auto; }
.jr-ws-main { flex:1; min-height:0; display:flex; }
.jr-ws-nav { width:190px; flex:none; border-right:1px solid #222733; padding:10px 6px; display:flex; flex-direction:column; gap:2px; background:#13161c; overflow:auto; }
.jr-ws-nav button { text-align:left; background:transparent; border:none; color:#c9ced6; padding:8px 10px; border-radius:7px; font:inherit; cursor:pointer; display:flex; justify-content:space-between; }
.jr-ws-nav button[aria-current="page"] { background:rgba(255,122,26,.14); color:#fff; }
.jr-ws-content { flex:1; min-width:0; overflow:auto; padding:16px 20px 40px; display:flex; flex-direction:column; gap:12px; }
.jr-ws-content h2 { margin:0; font-size:17px; }
.jr-ws-cols { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:12px; align-items:start; }
.jr-filters { display:flex; flex-wrap:wrap; gap:6px; align-items:end; }
.jr-filters label { display:flex; flex-direction:column; gap:2px; color:#8b93a1; font-size:11px; }
.jr-filters input, .jr-filters select { width:auto; min-width:90px; }
.jr-cal { display:grid; grid-template-columns:repeat(7, 1fr); gap:4px; }
.jr-cal .dow { color:#8b93a1; font-size:11px; text-align:center; }
.jr-cal button { min-height:66px; border:1px solid #232834; background:#161a21; border-radius:8px; color:inherit; font:inherit; text-align:left; padding:5px 6px; cursor:pointer; display:flex; flex-direction:column; gap:2px; }
.jr-cal button.profit { border-color:rgba(76,175,143,.5); } .jr-cal button.loss { border-color:rgba(239,107,103,.5); }
.jr-cal button.today { outline:1px solid #ff7a1a; }
.jr-cal button[aria-pressed="true"] { background:#222733; }
.jr-cal .d { font-weight:600; font-size:12px; }
.jr-cal .s { font-size:11px; color:#9aa3b2; }
.jr-cal .blank { min-height:66px; }
.jr-bar { height:7px; background:#232834; border-radius:4px; overflow:hidden; }
.jr-bar > i { display:block; height:100%; background:#ff7a1a; }
.jr-tl { list-style:none; margin:0; padding:0 0 0 14px; border-left:2px solid #2a303c; display:flex; flex-direction:column; gap:7px; }
.jr-tl li { position:relative; }
.jr-tl li::before { content:""; position:absolute; left:-19px; top:5px; width:8px; height:8px; border-radius:50%; background:#8b93a1; }
.jr-tl li.broker::before { background:#7fb3ff; } .jr-tl li.journal::before { background:#ff7a1a; } .jr-tl li.plan::before { background:#c79bff; }
.jr-tl .src { font-size:10.5px; color:#8b93a1; text-transform:uppercase; letter-spacing:.04em; }
.jr-chart { height:340px; border:1px solid #232834; border-radius:8px; position:relative; }
.jr-chart .lbl { position:absolute; left:8px; top:6px; z-index:3; font-size:11px; color:#ffb27a; background:rgba(15,17,21,.8); padding:2px 6px; border-radius:5px; pointer-events:none; }
.jr-replay { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.jr-replay input[type=range] { flex:1; min-width:140px; }
.jr-thumbs { display:flex; flex-wrap:wrap; gap:8px; }
.jr-thumbs figure { margin:0; width:150px; }
.jr-thumbs img { width:150px; height:94px; object-fit:cover; border-radius:6px; border:1px solid #2e3442; background:#12151b; cursor:zoom-in; }
.jr-thumbs figcaption { font-size:11px; color:#8b93a1; }
.jr-dlg-back { position:fixed; inset:0; z-index:95; background:rgba(0,0,0,.5); display:grid; place-items:center; }
.jr-dlg:focus { outline:none; }
.jr-dlg { width:min(560px, calc(100vw - 20px)); max-height:90vh; overflow:auto; background:#1d2029; border:1px solid #2e3442; border-radius:12px; padding:16px; color:#e6e8eb; font-size:13px; box-shadow:0 18px 48px rgba(0,0,0,.55); }
.jr-dlg.wide { width:min(900px, calc(100vw - 20px)); }
.jr-dlg h2 { margin:0 0 10px; font-size:15px; }
.jr-dlg .btns { display:flex; justify-content:flex-end; gap:8px; margin-top:12px; flex-wrap:wrap; position:sticky; bottom:-16px; background:#1d2029; padding:8px 0 4px; }
.jr-dlg .err { color:#ff8a80; min-height:1.2em; margin:6px 0 0; }
.jr-dlg img.full { max-width:100%; border-radius:8px; }
@media (max-width: 760px) {
  .jr-ws-main { flex-direction:column; }
  .jr-ws-nav { width:auto; flex-direction:row; overflow-x:auto; border-right:none; border-bottom:1px solid #222733; padding:6px; }
  .jr-ws-nav button { white-space:nowrap; }
  .jr-ws-content { padding:12px; }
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
