// AI Coach styles. Cards, buttons, dialogs and the workspace frame are the journal's and the
// challenges'; this adds the conversation, the context chips, the coach's cards and the chart menu.
// Soba's dark theme with orange accents. Every state has a word or a symbol, not only a colour.

import { injectChallengesCss } from "../challenges/styles.js";

const CSS = `
.co-ws { z-index:61; }
.co, .co-ws { --co-line:var(--bg5); }
.co button:focus-visible, .co-ws button:focus-visible, .co-menu button:focus-visible, .co a:focus-visible, .co-ws [tabindex]:focus-visible, .co [tabindex]:focus-visible, .co summary:focus-visible, .co-ws summary:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.co p, .jr-dlg .co-p { margin:0; line-height:1.5; }
.co-ws h1 svg { stroke:var(--accent); }
.co-chat { flex:1; min-height:0; display:flex; flex-direction:column; }
.co-log { flex:1; min-height:0; overflow:auto; padding:calc(12px*var(--d,1)) calc(10px*var(--d,1)); display:flex; flex-direction:column; gap:calc(14px*var(--d,1)); overscroll-behavior:contain; }
.co-chat.big .co-log { font-size:calc(15.5px*var(--fs,1)); } .co-chat.big .co-in textarea { font-size:calc(15.5px*var(--fs,1)); }
.co-ws .co-log > *, .co-ws .co-in > * { width:100%; max-width:780px; margin-left:auto; margin-right:auto; }
.co-ws .co-log { font-size:calc(14px*var(--fs,1)); } .co-ws .co-chat.big .co-log { font-size:calc(16.5px*var(--fs,1)); }
.co-you { align-self:flex-end; max-width:92%; background:var(--accent-tint); border:1px solid var(--accent-line); border-radius:12px 12px 3px 12px; padding:calc(8px*var(--d,1)) calc(11px*var(--d,1)); white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.5; }
.co-ws .co-log > .co-you { width:auto; margin-right:max(0px, calc((100% - 780px) / 2)); margin-left:0; max-width:min(640px, 90%); }
.co-you .co-chips { margin-top:6px; }
.co-ans { display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); min-width:0; }
.co-ans .txt { line-height:1.6; overflow-wrap:anywhere; } .co-ans .txt p, .co-card .jr-md p { margin:0 0 10px; } .co-ans .txt > :last-child { margin-bottom:0; }
.co-ans .txt h4, .co-ans .txt h5, .co-ans .txt h6 { font-size:1.05em; margin:10px 0 4px; } .co-ans .txt li { margin:3px 0; }
.co-ref { display:inline; background:color-mix(in srgb, var(--accent) 12%, transparent); border:1px solid color-mix(in srgb, var(--accent) 45%, transparent); color:var(--accent-text); border-radius:6px; padding:0 calc(6px*var(--d,1)); font:inherit; font-size:.92em; line-height:1.45; cursor:pointer; text-align:left; }
.co-ref:hover { color:var(--ink); border-color:var(--accent); }
.co-now { display:flex; gap:calc(8px*var(--d,1)); align-items:center; color:var(--tx1); } .co-now::before { content:""; width:8px; height:8px; border-radius:50%; background:var(--accent); animation:co-p 1.4s ease-in-out infinite; }
@keyframes co-p { 50% { opacity:.25; } }
.co-steps { margin:0; color:var(--tx2); font-size:calc(12px*var(--fs,1)); } .co-steps summary { cursor:pointer; } .co-steps ul { list-style:none; margin:6px 0 0; padding:0; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); } .co-steps li { display:flex; gap:calc(7px*var(--d,1)); } .co-steps .m { width:14px; flex:none; text-align:center; }
.co-foot { display:flex; gap:calc(5px*var(--d,1)); flex-wrap:wrap; align-items:center; } .co-foot button { background:none; border:none; color:var(--tx2); padding:calc(3px*var(--d,1)) calc(6px*var(--d,1)); border-radius:6px; font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; } .co-foot button:hover { color:var(--ink); background:var(--bg4); } .co-foot button[aria-pressed="true"] { color:var(--accent-text); }
.co-chips { display:flex; flex-wrap:wrap; gap:calc(5px*var(--d,1)); }
.co-chip { display:inline-flex; align-items:center; max-width:100%; border:1px solid var(--bg7); background:var(--bg3); border-radius:8px; color:var(--tx1); font-size:calc(12px*var(--fs,1)); overflow:hidden; }
.co-chip button { background:none; border:none; color:inherit; font:inherit; cursor:pointer; padding:calc(4px*var(--d,1)) calc(8px*var(--d,1)); min-width:0; } .co-chip .v { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .co-chip .x { border-left:1px solid var(--bg7); color:var(--tx2); padding:calc(4px*var(--d,1)) calc(8px*var(--d,1)); } .co-chip button:hover { background:var(--bg5); color:var(--ink); }
.co-chip span.v { padding:calc(3px*var(--d,1)) calc(8px*var(--d,1)); }
.co-in { border-top:1px solid var(--co-line); padding:calc(9px*var(--d,1)) calc(10px*var(--d,1)) calc(10px*var(--d,1)); display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); background:var(--bg1); }
.co-box { border:1px solid var(--bg7); border-radius:11px; background:var(--bg1); display:flex; flex-direction:column; } .co-box:focus-within { border-color:var(--accent); }
.co .co-box textarea, .co-ws .co-box textarea { border:none; background:none; color:var(--tx0); font:inherit; line-height:1.45; padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)) calc(4px*var(--d,1)); resize:none; min-height:42px; max-height:220px; width:100%; box-sizing:border-box; } .co .co-box textarea:focus, .co-ws .co-box textarea:focus { outline:none; }
.co-bar { display:flex; gap:calc(5px*var(--d,1)); align-items:center; padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)) calc(6px*var(--d,1)); } .co-bar > * { flex:none; } .co-bar .grow { flex:1; }
.co .co-bar select, .co-ws .co-bar select { width:auto; flex:0 1 auto; min-width:0; max-width:122px; border:1px solid transparent; background:var(--bg3); color:var(--tx1); border-radius:7px; padding:calc(4px*var(--d,1)) calc(5px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); }
.co .co-bar .style { flex:none; }
.co-bar .add { width:30px; padding:calc(3px*var(--d,1)) 0; font-size:calc(16px*var(--fs,1)); line-height:1.2; }
.co-hint { color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); line-height:1.45; } .co-hint .ch-link { font-size:inherit; }
.co-start { display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); } .co-start h3 { margin:4px 0 0; font-size:calc(16px*var(--fs,1)); }
.co-ask { display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); } .co-ask button { text-align:left; background:var(--bg3); border:1px solid var(--co-line); color:var(--tx0); border-radius:10px; padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)); font:inherit; line-height:1.4; cursor:pointer; } .co-ask button:hover { border-color:var(--accent-line); background:var(--accent-tint); }
.co-err { border:1px solid color-mix(in srgb, var(--bad-text) 55%, transparent); background:color-mix(in srgb, var(--bad) 9%, transparent); border-radius:9px; padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)); color:var(--bad-text); display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); }
.co-bann { border:1px solid color-mix(in srgb, var(--warn) 40%, transparent); background:color-mix(in srgb, var(--warn) 8%, transparent); border-radius:9px; padding:calc(8px*var(--d,1)) calc(11px*var(--d,1)); color:var(--warn-text); line-height:1.5; }
.co-card { flex:none; border:1px solid var(--bg7); border-radius:12px; background:var(--bg3); overflow:hidden; } .co-card > header { display:flex; gap:calc(8px*var(--d,1)); align-items:center; padding:calc(9px*var(--d,1)) calc(12px*var(--d,1)); border-bottom:1px solid var(--co-line); background:var(--bg3); flex-wrap:wrap; } .co-card > header b { flex:1; min-width:0; } .co-card > .b { padding:calc(11px*var(--d,1)) calc(12px*var(--d,1)); display:flex; flex-direction:column; gap:calc(9px*var(--d,1)); }
.co-card h5 { margin:0 0 3px; font-size:calc(12.5px*var(--fs,1)); color:var(--accent-text); } .co-card dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:calc(3px*var(--d,1)) calc(12px*var(--d,1)); } .co-card dt { color:var(--tx2); } .co-card dd { margin:0; text-align:right; font-variant-numeric:tabular-nums; } .co-card ul { margin:0; padding-left:18px; line-height:1.5; }
.co-card .left dd { text-align:left; } .co-card section p { overflow-wrap:anywhere; }
.co-notes { list-style:none; margin:0; padding:0 !important; display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); } .co-notes label { display:flex !important; flex-direction:row !important; gap:calc(8px*var(--d,1)) !important; align-items:flex-start; color:var(--tx0) !important; font-size:inherit !important; cursor:pointer; }
.co-tag { color:var(--info-text); border:1px dashed var(--info-text); border-radius:6px; padding:0 calc(6px*var(--d,1)); font-size:calc(11px*var(--fs,1)); white-space:nowrap; }
.co-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); } .co-list li { display:flex; align-items:center; border-radius:8px; } .co-list li:hover, .co-list li.on { background:var(--bg3); } .co-list .o { flex:1; min-width:0; background:none; border:none; color:inherit; font:inherit; text-align:left; padding:calc(8px*var(--d,1)) calc(9px*var(--d,1)); cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .co-list .m { background:none; border:none; color:var(--tx2); cursor:pointer; padding:calc(6px*var(--d,1)) calc(9px*var(--d,1)); font:inherit; } .co-list .m:hover { color:var(--ink); }
.co-split { flex:1; min-height:0; display:flex; } .co-split > .hist { width:250px; flex:none; border-right:1px solid var(--co-line); padding:calc(10px*var(--d,1)); overflow:auto; display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); } .co-split > .co-chat { min-width:0; } .co-ws .jr-ws-content.chat { padding:0; gap:0; overflow:hidden; } .co-ws .jr-ws-content.chat > * { max-width:none; }
.co-ws { color-scheme:dark; } .co-ws .co-bar select { max-width:190px; } .co-ws input[type=search], .co-ws input[type=date] { background:var(--bg1); border:1px solid var(--bg6); border-radius:7px; color:var(--tx0); font:inherit; font-size:calc(12.5px*var(--fs,1)); padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); }
.co-ws .jr-card > p + label, .co-ws .jr-card > p + div { margin-top:9px; } .co-ws .jr-card > label > select { margin:0 8px; }
.co-hist h2 { margin:10px 0 3px; font-size:calc(11.5px*var(--fs,1)); color:var(--tx2); font-weight:600; }
.co-tog { display:flex !important; flex-direction:row !important; gap:calc(10px*var(--d,1)) !important; align-items:flex-start; padding:calc(8px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); cursor:pointer; color:var(--tx0) !important; font-size:calc(13px*var(--fs,1)) !important; line-height:1.45; } .co-tog:last-child { border-bottom:none; } .co-tog small { display:block; color:var(--tx2); font-size:calc(12px*var(--fs,1)); } .co-tog input { margin-top:3px; flex:none; }
.co-form { display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:calc(10px*var(--d,1)); } .co-form label { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); color:var(--tx2); font-size:calc(12px*var(--fs,1)); }
.co-meter { height:7px; background:var(--bg5); border-radius:4px; overflow:hidden; } .co-meter i { display:block; height:100%; background:var(--accent); }
.co-menu { position:fixed; z-index:70; min-width:230px; background:var(--bg3); border:1px solid var(--bg7); border-radius:10px; padding:calc(5px*var(--d,1)); box-shadow:0 14px 34px rgba(0,0,0,.55); display:flex; flex-direction:column; } .co-menu button { background:none; border:none; color:var(--tx0); text-align:left; font:inherit; font-size:calc(13px*var(--fs,1)); padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border-radius:7px; cursor:pointer; } .co-menu button:hover, .co-menu button:focus { background:var(--bg5); }
.co-prev { position:absolute; z-index:6; top:72px; left:50%; transform:translateX(-50%); max-width:min(560px, calc(100% - 90px)); background:var(--info-tint); border:1px dashed var(--info-text); color:var(--info-text); border-radius:10px; padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); display:flex; gap:calc(8px*var(--d,1)); align-items:center; flex-wrap:wrap; font-size:calc(12.5px*var(--fs,1)); }
.co-prev[hidden] { display:none; }
.co-dot { position:absolute; top:4px; right:4px; width:8px; height:8px; border-radius:50%; background:var(--accent); }
.ai-ask { white-space:nowrap; }
.co-pre { margin:0; max-height:46vh; overflow:auto; background:var(--bg1); border:1px solid var(--co-line,var(--bg5)); border-radius:8px; padding:calc(9px*var(--d,1)); font:calc(12px*var(--fs,1))/1.45 ui-monospace, Menlo, monospace; white-space:pre-wrap; overflow-wrap:anywhere; }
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
