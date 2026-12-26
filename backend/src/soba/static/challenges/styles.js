// Trading Challenges styles. Cards, buttons, tables and dialogs are the journal's
// (static/journal/styles.js); this adds the risk dashboard, the account indicator, the challenge
// cards, the builder and the threshold chart. Calm on purpose: no flashing, no countdowns.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.ch-ws { position:fixed; inset:0; z-index:56; background:#0f1115; color:#e6e8eb; display:flex; flex-direction:column; font-size:13px; }
.ch-ws[hidden] { display:none; }
.ch-ws button:focus-visible, .ch button:focus-visible, .ch-bar button:focus-visible, .ch-bar select:focus-visible, .ch-ws [tabindex]:focus-visible, .ch-ws summary:focus-visible, .ch summary:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; }
.ch-ws select, .ch select { background:#12151b; }
.ch-ws h1 svg { width:18px; height:18px; stroke:#ff7a1a; fill:none; stroke-width:1.7; vertical-align:-3px; margin-right:6px; }
.ch-ws h2 { margin:0; font-size:18px; } .ch-ws h3.sec { margin:8px 0 0; font-size:14px; }
.ch-ws p { margin:0; line-height:1.5; } .ch-ws .jr-card h3 { color:#aab2bf; }
.ch-ws .jr-ws-content > * { max-width:1240px; }
.ch-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .ch-row .grow, .ch .grow, .ch-bar .grow, .ch-eq-tools .grow { flex:1; min-width:0; }
.ch-btns { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
.ch-link { background:none; border:none; padding:0; color:#ffb27a; font:inherit; cursor:pointer; text-decoration:underline; text-underline-offset:2px; text-align:left; }
.ch-link:hover { color:#fff; }
.ch-st { display:inline-flex; gap:5px; align-items:center; font-weight:600; white-space:nowrap; }
.ch-st.good { color:#8fd3b6; } .ch-st.warn { color:#ffc65c; } .ch-st.bad { color:#ff9a94; } .ch-st.info { color:#b8c4d6; }

.ch .sr, .ch-ws .sr, .ch-bar .sr, .ch-tk .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.ch-ws .jr-card ul:not(.ch-obj):not(.jr-list), .jr-dlg ul { margin:4px 0; padding-left:18px; line-height:1.55; }

/* challenge cards */
.ch-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:12px; }
.ch-card { background:#1b1f27; border:1px solid #262b36; border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:8px; min-width:0; }
.ch-card h4 { margin:0; font-size:15px; } .ch-card .sum { color:#b5bcc8; }
.ch-card dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:3px 10px; font-size:12px; }
.ch-card dt { color:#9099a8; } .ch-card dd { margin:0; }
.ch-card ul { margin:0; padding-left:16px; font-size:12px; line-height:1.5; }
.ch-card .foot { margin-top:auto; display:flex; gap:8px; align-items:center; padding-top:4px; }
.ch-tag { display:inline-flex; padding:1px 8px; border-radius:10px; background:#232834; color:#c9ced6; font-size:11.5px; white-space:nowrap; }
.ch-tag.lv { border:1px solid #3a4252; background:transparent; }
.ch-filters { display:flex; flex-wrap:wrap; gap:8px; align-items:end; }
.ch-filters label { display:flex; flex-direction:column; gap:3px; color:#9aa3b2; font-size:11.5px; }
.ch-filters input, .ch-filters select { background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:6px 8px; font:inherit; min-width:120px; }
.ch-filters .q { min-width:220px; flex:1; }

/* rules */
.ch-rules { display:grid; grid-template-columns:repeat(auto-fill, minmax(330px, 1fr)); gap:10px; }
.ch-rule { background:#161a21; border:1px solid #262b36; border-left:3px solid #596173; border-radius:0 10px 10px 0; padding:10px 12px; display:flex; flex-direction:column; gap:6px; }
.ch-rule.critical { border-left-color:#d9557f; } .ch-rule.restriction { border-left-color:#ffb27a; }
.ch-rule h4 { margin:0; font-size:13.5px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.ch-rule .cons { color:#ffd9bf; } .ch-rule.critical .cons { color:#ffc1d2; }
.ch-rule details > summary { cursor:pointer; color:#ffb27a; }
.ch-rule details p { margin:6px 0; color:#c9ced6; }
.ch-facts { margin:0; display:grid; grid-template-columns:auto 1fr; gap:3px 12px; } .ch-facts dt { color:#9099a8; } .ch-facts dd { margin:0; font-variant-numeric:tabular-nums; }
.ch-obj { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:7px; }
.ch-obj li { display:flex; gap:8px; } .ch-obj .m { flex:none; width:16px; color:#9099a8; } .ch-obj li.met .m { color:#8fd3b6; }
.ch-obj .b { flex:1; min-width:0; }

/* live dashboard */
.ch { display:flex; flex-direction:column; min-height:0; height:100%; color:#e6e8eb; font-size:13px; }
.ch-head { display:flex; align-items:center; gap:6px; padding:10px 10px 6px; } .ch-head h2 { margin:0; font-size:14px; flex:1; }
.ch-body { flex:1; min-height:0; overflow:auto; padding:10px; display:flex; flex-direction:column; gap:10px; }
.ch-status { border:1px solid #2e3442; background:#161a21; border-radius:10px; padding:9px 11px; display:flex; flex-direction:column; gap:4px; }
.ch-status.warn { border-color:rgba(255,198,92,.6); } .ch-status.bad { border-color:rgba(255,140,132,.7); }
.ch-kv { margin:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; font-variant-numeric:tabular-nums; }
.ch-kv dt { color:#9aa3b2; } .ch-kv dd { margin:0; text-align:right; font-weight:600; }
.ch-kv .up { color:#7fd1ae; } .ch-kv .down { color:#ff9a94; }
.ch-limit { display:flex; flex-direction:column; gap:4px; padding:8px 0; border-top:1px solid #262b36; } .ch-limit:first-of-type { border-top:none; padding-top:0; }
.ch-limit .top { display:flex; gap:8px; align-items:baseline; } .ch-limit .top b { flex:1; }
.ch-limit .left { font-size:16px; font-weight:700; font-variant-numeric:tabular-nums; }
.ch-meter { height:7px; border-radius:4px; background:#2a303c; overflow:hidden; } .ch-meter > i { display:block; height:100%; background:#7b8598; border-radius:4px; }
.ch-meter.warn > i { background:#ffc65c; } .ch-meter.bad > i { background:#ef6b67; } .ch-meter.good > i { background:#4caf8f; } .ch-meter.brand > i { background:#ff7a1a; }
.ch-events { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:5px; }
.ch-events li { display:grid; grid-template-columns:18px 1fr auto; gap:6px; } .ch-events .t { color:#8b93a1; font-size:11.5px; white-space:nowrap; } .ch-events .d { color:#9aa3b2; font-size:11.5px; }
.ch-events .warn .i { color:#ffc65c; } .ch-events .bad .i { color:#ff9a94; } .ch-events .good .i { color:#8fd3b6; }
.ch-tl { max-height:460px; overflow:auto; border:1px solid #262b36; border-radius:10px; padding:10px; }
.ch-tl button.ch-link { font-size:11.5px; }

/* the account indicator above the chart */
.ch-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:5px 12px; background:#1f1812; border-bottom:2px solid #ff7a1a; color:#f4e9e1; font-size:12.5px; }
.ch-bar[hidden] { display:none; }
.ch-bar .ti { font-weight:700; display:flex; gap:7px; align-items:center; } .ch-bar svg { width:17px; height:17px; stroke:#ff9d57; fill:none; stroke-width:1.7; flex:none; }
.ch-bar .num { font-variant-numeric:tabular-nums; } .ch-bar .bt { display:flex; gap:6px; flex-wrap:wrap; }
.ch-bar label { display:flex; gap:5px; align-items:center; } .ch-bar select { padding:3px 6px; font-size:12px; }

/* threshold chart */
.ch-eq-tools { display:flex; gap:5px; flex-wrap:wrap; align-items:center; margin-bottom:6px; }
.ch-key { display:inline-flex; gap:6px; align-items:center; background:transparent; border:1px solid #2e3442; border-radius:14px; padding:3px 10px; color:#c9ced6; font:inherit; font-size:12px; cursor:pointer; }
.ch-key[aria-pressed="false"] { opacity:.6; text-decoration:line-through; border-style:dashed; }
.ch-eq-plot { position:relative; } .ch-eq-plot > svg { display:block; background:#12151b; border:1px solid #262b36; border-radius:8px; touch-action:pan-y; }
.ch-eq-plot text { fill:#aab2bf; font-size:11px; } .ch-eq-plot .grid { stroke:#222733; } .ch-eq-plot .sess { stroke:#3a4252; stroke-dasharray:1 4; } .ch-eq-plot .cross { stroke:#c9ced6; stroke-width:1; }
.ch-eq-plot .range { stroke:#e8690f; opacity:.35; stroke-width:3; }
.ch-eq-plot .breach circle { fill:#0f1115; stroke:#ff9a94; stroke-width:2; } .ch-eq-plot .breach path { stroke:#ff9a94; stroke-width:2; }
.ch-eq-tip { position:absolute; pointer-events:none; background:#1d2029; border:1px solid #3a4252; border-radius:8px; padding:7px 9px; font-size:12px; min-width:190px; box-shadow:0 8px 24px rgba(0,0,0,.45); }
.ch-eq-tip div { display:grid; grid-template-columns:12px 1fr auto; gap:6px; align-items:center; font-variant-numeric:tabular-nums; } .ch-eq-tip i { width:10px; height:3px; border-radius:2px; }
.ch-eq-table { max-height:300px; overflow:auto; margin-top:8px; border:1px solid #262b36; border-radius:8px; }
.ch-eq-desc { margin:6px 0 0; }
.ch-chart { height:360px; border:1px solid #262b36; border-radius:8px; position:relative; background:#12151b; }
.ch-scrub { display:flex; flex-wrap:wrap; gap:8px; align-items:center; } .ch-scrub input[type=range] { flex:1; min-width:160px; accent-color:#ff7a1a; }

/* builder */
.ch-steps { display:flex; gap:4px; flex-wrap:wrap; padding:0; margin:0; list-style:none; }
.ch-steps button { background:#161a21; border:1px solid #2e3442; color:#c9ced6; border-radius:16px; padding:5px 11px; font:inherit; font-size:12px; cursor:pointer; }
.ch-steps button[aria-current="step"] { background:rgba(255,122,26,.18); border-color:#ff7a1a; color:#fff; } .ch-steps button.err { border-color:#ff9a94; color:#ffc1bd; }
.ch-form { display:grid; grid-template-columns:repeat(auto-fit, minmax(270px, 1fr)); gap:12px; align-items:start; }
.ch-f { display:flex; flex-direction:column; gap:4px; } .ch-f > label, .ch-f > .lab { color:#c9ced6; font-weight:600; font-size:12.5px; }
.ch-f .help { color:#9aa3b2; font-size:12px; line-height:1.45; } .ch-f .err { color:#ff9a94; font-size:12px; }
.ch-f input:not([type=checkbox]):not([type=radio]), .ch-f select, .ch-f textarea { background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:6px 8px; font:inherit; width:100%; box-sizing:border-box; }
.ch-f [aria-invalid="true"] { border-color:#ff9a94 !important; }
.ch-f .amt { display:grid; grid-template-columns:1fr 86px; gap:6px; } .ch-f .eqv { color:#ffcfa8; font-size:12px; min-height:1.3em; }
.ch-check { display:flex; gap:8px; align-items:flex-start; line-height:1.45; } .ch-check input { margin-top:2px; accent-color:#ff7a1a; flex:none; }
.ch-fs { border:1px solid #262b36; border-radius:10px; padding:10px 12px; margin:0; display:flex; flex-direction:column; gap:10px; min-width:0; } .ch-fs legend { padding:0 6px; font-weight:600; }
.ch-score { font-size:34px; font-weight:700; font-variant-numeric:tabular-nums; }
.ch-empty { color:#9aa3b2; padding:18px 8px; text-align:center; line-height:1.6; }
.ch-scroll td.num,.ch-scroll td:nth-child(4){white-space:nowrap}
.ch-scroll { overflow-x:auto; }
.trd-ticket .ch-tk { border:1px solid #5a3a22; background:#1f1812; border-radius:8px; padding:8px; margin:8px 0; display:flex; flex-direction:column; gap:5px; font-size:12px; }
.trd-ticket .ch-tk h3 { margin:0; } .trd-ticket .ch-tk ul { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:3px; }
.trd-ticket .ch-tk .bad { color:#ffc1bd; } .trd-ticket .ch-tk .warn { color:#ffd58a; }
@media (max-width: 760px) {
  .ch-ws .jr-ws-nav { scrollbar-width:thin; }
  .ch-grid, .ch-rules { grid-template-columns:1fr; } .ch-chart { height:280px; }
  .ch-bar { gap:6px; padding:5px 8px; } .ch-bar .opt { display:none; }
  .ch-ws button, .ch button, .ch-bar button { min-height:36px; }
}
@media (prefers-reduced-motion: reduce) { .ch-ws *, .ch * { transition:none !important; animation:none !important; } }
`;

export const TROPHY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4h8v5a4 4 0 0 1-8 0V4Z"/><path d="M8 5.5H4.8V7A3.2 3.2 0 0 0 8 10.2M16 5.5h3.2V7A3.2 3.2 0 0 1 16 10.2M12 13v3.5M8.5 20h7M10 20l.6-3.5h2.8L14 20"/></svg>';

export function injectChallengesCss() {
  injectJournalCss();
  if (document.getElementById("ch-css")) return;
  const s = document.createElement("style");
  s.id = "ch-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
