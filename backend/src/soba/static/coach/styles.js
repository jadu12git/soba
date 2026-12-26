// AI Coach styles. Cards, buttons, dialogs and the workspace frame are the journal's and the
// challenges'; this adds the conversation, the context chips, the coach's cards and the chart menu.
// Soba's dark theme with orange accents. Every state has a word or a symbol, not only a colour.

import { injectChallengesCss } from "../challenges/styles.js";

const CSS = `
.co-ws { z-index:61; }
.co, .co-ws { --co-line:#262b36; }
.co button:focus-visible, .co-ws button:focus-visible, .co-menu button:focus-visible, .co a:focus-visible, .co-ws [tabindex]:focus-visible, .co [tabindex]:focus-visible, .co summary:focus-visible, .co-ws summary:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; }
.co p, .jr-dlg .co-p { margin:0; line-height:1.5; }
.co-ws h1 svg { stroke:#ff7a1a; }
.co-chat { flex:1; min-height:0; display:flex; flex-direction:column; }
.co-log { flex:1; min-height:0; overflow:auto; padding:12px 10px; display:flex; flex-direction:column; gap:14px; overscroll-behavior:contain; }
.co-chat.big .co-log { font-size:15.5px; } .co-chat.big .co-in textarea { font-size:15.5px; }
.co-ws .co-log > *, .co-ws .co-in > * { width:100%; max-width:780px; margin-left:auto; margin-right:auto; }
.co-ws .co-log { font-size:14px; } .co-ws .co-chat.big .co-log { font-size:16.5px; }
.co-you { align-self:flex-end; max-width:92%; background:#2a1c12; border:1px solid #5a3a22; border-radius:12px 12px 3px 12px; padding:8px 11px; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.5; }
.co-ws .co-log > .co-you { width:auto; margin-right:max(0px, calc((100% - 780px) / 2)); margin-left:0; max-width:min(640px, 90%); }
.co-you .co-chips { margin-top:6px; }
.co-ans { display:flex; flex-direction:column; gap:8px; min-width:0; }
.co-ans .txt { line-height:1.6; overflow-wrap:anywhere; } .co-ans .txt p, .co-card .jr-md p { margin:0 0 10px; } .co-ans .txt > :last-child { margin-bottom:0; }
.co-ans .txt h4, .co-ans .txt h5, .co-ans .txt h6 { font-size:1.05em; margin:10px 0 4px; } .co-ans .txt li { margin:3px 0; }
.co-ref { display:inline; background:rgba(255,122,26,.12); border:1px solid rgba(255,122,26,.45); color:#ffc59b; border-radius:6px; padding:0 6px; font:inherit; font-size:.92em; line-height:1.45; cursor:pointer; text-align:left; }
.co-ref:hover { color:#fff; border-color:#ff7a1a; }
.co-now { display:flex; gap:8px; align-items:center; color:#c9ced6; } .co-now::before { content:""; width:8px; height:8px; border-radius:50%; background:#ff7a1a; animation:co-p 1.4s ease-in-out infinite; }
@keyframes co-p { 50% { opacity:.25; } }
.co-steps { margin:0; color:#aab2bf; font-size:12px; } .co-steps summary { cursor:pointer; } .co-steps ul { list-style:none; margin:6px 0 0; padding:0; display:flex; flex-direction:column; gap:4px; } .co-steps li { display:flex; gap:7px; } .co-steps .m { width:14px; flex:none; text-align:center; }
.co-foot { display:flex; gap:5px; flex-wrap:wrap; align-items:center; } .co-foot button { background:none; border:none; color:#aab2bf; padding:3px 6px; border-radius:6px; font:inherit; font-size:12px; cursor:pointer; } .co-foot button:hover { color:#fff; background:#232834; } .co-foot button[aria-pressed="true"] { color:#ffb27a; }
.co-chips { display:flex; flex-wrap:wrap; gap:5px; }
.co-chip { display:inline-flex; align-items:center; max-width:100%; border:1px solid #3a4252; background:#1d2029; border-radius:8px; color:#dfe3e9; font-size:12px; overflow:hidden; }
.co-chip button { background:none; border:none; color:inherit; font:inherit; cursor:pointer; padding:4px 8px; min-width:0; } .co-chip .v { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .co-chip .x { border-left:1px solid #3a4252; color:#aab2bf; padding:4px 8px; } .co-chip button:hover { background:#2a2f3b; color:#fff; }
.co-chip span.v { padding:3px 8px; }
.co-in { border-top:1px solid var(--co-line); padding:9px 10px 10px; display:flex; flex-direction:column; gap:7px; background:#14171d; }
.co-box { border:1px solid #3a4252; border-radius:11px; background:#12151b; display:flex; flex-direction:column; } .co-box:focus-within { border-color:#ff7a1a; }
.co .co-box textarea, .co-ws .co-box textarea { border:none; background:none; color:#e6e8eb; font:inherit; line-height:1.45; padding:9px 11px 4px; resize:none; min-height:42px; max-height:220px; width:100%; box-sizing:border-box; } .co .co-box textarea:focus, .co-ws .co-box textarea:focus { outline:none; }
.co-bar { display:flex; gap:5px; align-items:center; padding:4px 6px 6px; } .co-bar > * { flex:none; } .co-bar .grow { flex:1; }
.co .co-bar select, .co-ws .co-bar select { width:auto; flex:0 1 auto; min-width:0; max-width:122px; border:1px solid transparent; background:#1d2029; color:#c9ced6; border-radius:7px; padding:4px 5px; font:inherit; font-size:12px; }
.co .co-bar .style { flex:none; }
.co-bar .add { width:30px; padding:3px 0; font-size:16px; line-height:1.2; }
.co-hint { color:#aab2bf; font-size:11.5px; line-height:1.45; } .co-hint .ch-link { font-size:inherit; }
.co-start { display:flex; flex-direction:column; gap:10px; } .co-start h3 { margin:4px 0 0; font-size:16px; }
.co-ask { display:flex; flex-direction:column; gap:6px; } .co-ask button { text-align:left; background:#1b1f27; border:1px solid var(--co-line); color:#e6e8eb; border-radius:10px; padding:9px 11px; font:inherit; line-height:1.4; cursor:pointer; } .co-ask button:hover { border-color:#7c4a22; background:#211d1b; }
.co-err { border:1px solid rgba(255,140,132,.55); background:rgba(239,107,103,.09); border-radius:9px; padding:9px 11px; color:#ffd0cc; display:flex; flex-direction:column; gap:7px; }
.co-bann { border:1px solid rgba(255,198,92,.4); background:rgba(255,198,92,.08); border-radius:9px; padding:8px 11px; color:#ffe1a6; line-height:1.5; }
.co-card { flex:none; border:1px solid #3a4252; border-radius:12px; background:#1b1f27; overflow:hidden; } .co-card > header { display:flex; gap:8px; align-items:center; padding:9px 12px; border-bottom:1px solid var(--co-line); background:#1f232c; flex-wrap:wrap; } .co-card > header b { flex:1; min-width:0; } .co-card > .b { padding:11px 12px; display:flex; flex-direction:column; gap:9px; }
.co-card h5 { margin:0 0 3px; font-size:12.5px; color:#ffb27a; } .co-card dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:3px 12px; } .co-card dt { color:#aab2bf; } .co-card dd { margin:0; text-align:right; font-variant-numeric:tabular-nums; } .co-card ul { margin:0; padding-left:18px; line-height:1.5; }
.co-card .left dd { text-align:left; } .co-card section p { overflow-wrap:anywhere; }
.co-notes { list-style:none; margin:0; padding:0 !important; display:flex; flex-direction:column; gap:5px; } .co-notes label { display:flex !important; flex-direction:row !important; gap:8px !important; align-items:flex-start; color:#e6e8eb !important; font-size:inherit !important; cursor:pointer; }
.co-tag { color:#8ab4ff; border:1px dashed #8ab4ff; border-radius:6px; padding:0 6px; font-size:11px; white-space:nowrap; }
.co-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:3px; } .co-list li { display:flex; align-items:center; border-radius:8px; } .co-list li:hover, .co-list li.on { background:#1f232c; } .co-list .o { flex:1; min-width:0; background:none; border:none; color:inherit; font:inherit; text-align:left; padding:8px 9px; cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .co-list .m { background:none; border:none; color:#aab2bf; cursor:pointer; padding:6px 9px; font:inherit; } .co-list .m:hover { color:#fff; }
.co-split { flex:1; min-height:0; display:flex; } .co-split > .hist { width:250px; flex:none; border-right:1px solid var(--co-line); padding:10px; overflow:auto; display:flex; flex-direction:column; gap:8px; } .co-split > .co-chat { min-width:0; } .co-ws .jr-ws-content.chat { padding:0; gap:0; overflow:hidden; } .co-ws .jr-ws-content.chat > * { max-width:none; }
.co-ws { color-scheme:dark; } .co-ws .co-bar select { max-width:190px; } .co-ws input[type=search], .co-ws input[type=date] { background:#14171d; border:1px solid #2e3442; border-radius:7px; color:#e6e8eb; font:inherit; font-size:12.5px; padding:6px 8px; }
.co-ws .jr-card > p + label, .co-ws .jr-card > p + div { margin-top:9px; } .co-ws .jr-card > label > select { margin:0 8px; }
.co-hist h2 { margin:10px 0 3px; font-size:11.5px; color:#aab2bf; font-weight:600; }
.co-tog { display:flex !important; flex-direction:row !important; gap:10px !important; align-items:flex-start; padding:8px 0; border-bottom:1px solid #222733; cursor:pointer; color:#e6e8eb !important; font-size:13px !important; line-height:1.45; } .co-tog:last-child { border-bottom:none; } .co-tog small { display:block; color:#aab2bf; font-size:12px; } .co-tog input { margin-top:3px; flex:none; }
.co-form { display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:10px; } .co-form label { display:flex; flex-direction:column; gap:3px; color:#aab2bf; font-size:12px; }
.co-meter { height:7px; background:#2a303c; border-radius:4px; overflow:hidden; } .co-meter i { display:block; height:100%; background:#ff7a1a; }
.co-menu { position:fixed; z-index:70; min-width:230px; background:#1d2029; border:1px solid #3a4252; border-radius:10px; padding:5px; box-shadow:0 14px 34px rgba(0,0,0,.55); display:flex; flex-direction:column; } .co-menu button { background:none; border:none; color:#e6e8eb; text-align:left; font:inherit; font-size:13px; padding:8px 10px; border-radius:7px; cursor:pointer; } .co-menu button:hover, .co-menu button:focus { background:#2b303c; }
.co-prev { position:absolute; z-index:6; top:72px; left:50%; transform:translateX(-50%); max-width:min(560px, calc(100% - 90px)); background:#17202f; border:1px dashed #8ab4ff; color:#dbe7ff; border-radius:10px; padding:7px 10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; font-size:12.5px; }
.co-prev[hidden] { display:none; }
.co-dot { position:absolute; top:4px; right:4px; width:8px; height:8px; border-radius:50%; background:#ff7a1a; }
.ai-ask { white-space:nowrap; }
.co-pre { margin:0; max-height:46vh; overflow:auto; background:#12151b; border:1px solid var(--co-line,#262b36); border-radius:8px; padding:9px; font:12px/1.45 ui-monospace, Menlo, monospace; white-space:pre-wrap; overflow-wrap:anywhere; }
@media (max-width: 900px) { .co-split > .hist { display:none; } }
@media (pointer: coarse) { .co-chip button, .co-foot button, .co-bar button, .co-list .o, .co-list .m { min-height:36px; } }
@media (prefers-reduced-motion: reduce) { .co-now::before { animation:none; } }
`;

/** A speech bubble with a small rising line: a coach who talks about charts. */
export const COACH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 4h15A1.5 1.5 0 0 1 21 5.5v10a1.5 1.5 0 0 1-1.5 1.5H12l-4.5 4v-4h-3A1.5 1.5 0 0 1 3 15.5v-10A1.5 1.5 0 0 1 4.5 4Z"/><path d="m7 12.6 3-3 2.4 2 4.4-4.4"/></svg>';

export function injectCoachCss() {
  injectChallengesCss();
  if (document.getElementById("co-css")) return;
  const s = document.createElement("style");
  s.id = "co-css"; s.textContent = CSS;
  document.head.appendChild(s);
}
