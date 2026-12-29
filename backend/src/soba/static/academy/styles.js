// Trading Academy styles. Reuses the journal's cards, buttons, chips and dialogs
// (static/journal/styles.js) and adds the lesson player, exercises, labs and progress pieces.
// Soba's orange stays the accent; right/wrong always carry a word and a symbol too.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.ac { display:flex; flex-direction:column; min-height:0; height:100%; color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.ac .sr, .ac-ws .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.ac-body { flex:1; min-height:0; overflow:auto; padding:calc(10px*var(--d,1)); display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); }
.ac-level { display:flex; align-items:center; gap:calc(10px*var(--d,1)); }
.ac-level .badge { width:38px; height:38px; border-radius:50%; background:color-mix(in srgb, var(--accent) 16%, transparent); border:2px solid var(--accent); display:grid; place-items:center; flex:none; }
.ac-level .badge svg { width:20px; height:20px; stroke:var(--accent-text); fill:none; stroke-width:1.8; }
.ac-level b { display:block; font-size:calc(14px*var(--fs,1)); }
.ac-bar { height:8px; background:var(--bg4); border-radius:4px; overflow:hidden; margin-top:4px; }
.ac-bar > i { display:block; height:100%; background:var(--accent); border-radius:4px; }
.ac-bar.ok > i { background:var(--good); }
.ac-pill { display:inline-flex; align-items:center; gap:calc(4px*var(--d,1)); padding:1px calc(7px*var(--d,1)); border-radius:10px; background:var(--bg4); color:var(--tx1); font-size:calc(11px*var(--fs,1)); white-space:nowrap; }
.ac-pill.sim { background:color-mix(in srgb, var(--accent) 14%, transparent); color:var(--accent-text); }
.ac-pill.planned { background:var(--bg3); color:var(--tx2); border:1px dashed var(--bg7); }
.ac-pill.draft { background:color-mix(in srgb, var(--info-text) 12%, transparent); color:var(--info-text); }
.ac-status { font-size:calc(11.5px*var(--fs,1)); white-space:nowrap; color:var(--tx1); }
.ac-status.completed { color:var(--good-text); } .ac-status.started { color:var(--accent-text); } .ac-status.planned { color:var(--tx2); }
.ac-band { font-size:calc(11.5px*var(--fs,1)); white-space:nowrap; }
.ac-band.insufficient { color:var(--tx2); } .ac-band.beginning { color:var(--warn-text); } .ac-band.developing { color:var(--accent-text); }
.ac-band.proficient, .ac-band.strong { color:var(--good-text); }
.ac-row { display:flex; align-items:center; gap:calc(8px*var(--d,1)); flex-wrap:wrap; }
.ac-row .grow { flex:1; min-width:0; }
.ac-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.ac-item { display:flex; align-items:center; gap:calc(8px*var(--d,1)); width:100%; text-align:left; background:var(--bg2); border:1px solid var(--bg4); border-radius:8px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); color:inherit; font:inherit; cursor:pointer; }
.ac-item:hover { border-color:var(--bg7); }
.ac-item[disabled] { cursor:default; opacity:.75; }
.ac-item .t { font-weight:600; }
.ac-item .m { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); }
.ac-item .grow { flex:1; min-width:0; }
.ac-rec { border-left:3px solid var(--accent); padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); background:var(--bg2); border-radius:0 8px 8px 0; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.ac-rec .why { color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); }
.ac-btns { display:flex; gap:calc(6px*var(--d,1)); flex-wrap:wrap; }
.ac-link { background:none; border:none; color:var(--accent-text); padding:0; font:inherit; cursor:pointer; text-decoration:underline; text-underline-offset:2px; }
.ac-link:hover { color:var(--ink); }
.ac-toast { position:fixed; right:16px; bottom:16px; z-index:99; display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); pointer-events:none; }
.ac-toast div { background:var(--bg3); border:1px solid var(--accent); color:var(--ink); border-radius:8px; padding:calc(7px*var(--d,1)) calc(11px*var(--d,1)); box-shadow:0 8px 24px rgba(0,0,0,.45); font-size:calc(12.5px*var(--fs,1)); }

/* workspace */
.ac-ws { position:fixed; inset:0; z-index:59; background:var(--bg0); color:var(--tx0); display:flex; flex-direction:column; font-size:calc(13px*var(--fs,1)); }
.ac-ws[hidden] { display:none; }
.ac-ws-head { display:flex; align-items:center; gap:calc(10px*var(--d,1)); padding:calc(10px*var(--d,1)) calc(14px*var(--d,1)); border-bottom:1px solid var(--bg5); }
.ac-ws-head h1 { margin:0; font-size:calc(16px*var(--fs,1)); display:flex; align-items:center; gap:calc(8px*var(--d,1)); }
.ac-ws-head h1 svg { width:20px; height:20px; stroke:var(--accent); fill:none; stroke-width:1.8; }
.ac-ws-head .grow { flex:1; }
.ac-ws-main { flex:1; min-height:0; display:flex; }
.ac-nav { width:190px; flex:none; border-right:1px solid var(--bg5); padding:calc(10px*var(--d,1)) calc(8px*var(--d,1)); display:flex; flex-direction:column; gap:2px; overflow:auto; }
.ac-nav button { text-align:left; background:none; border:none; color:var(--tx1); padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); border-radius:7px; font:inherit; cursor:pointer; }
.ac-nav button:hover { background:var(--bg3); color:var(--ink); }
.ac-nav button[aria-current="page"] { background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); box-shadow:inset 3px 0 0 var(--accent); }
.ac-page { flex:1; min-width:0; overflow:auto; padding:calc(16px*var(--d,1)) calc(22px*var(--d,1)) calc(40px*var(--d,1)); }
.ac-page h2 { margin:0 0 10px; font-size:calc(18px*var(--fs,1)); }
.ac-page h3 { margin:14px 0 8px; font-size:calc(14px*var(--fs,1)); }
.ac-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:calc(10px*var(--d,1)); }
.ac-cardbtn { text-align:left; background:var(--bg3); border:1px solid var(--bg5); border-radius:10px; padding:calc(12px*var(--d,1)); color:inherit; font:inherit; cursor:pointer; display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); }
.ac-cardbtn:hover { border-color:var(--accent); }
.ac-cardbtn[aria-disabled="true"] { cursor:default; opacity:.8; }
.ac-cardbtn[aria-disabled="true"]:hover { border-color:var(--bg5); }
.ac-cardbtn .t { font-weight:600; font-size:calc(14px*var(--fs,1)); }
.ac-cardbtn .d { color:var(--tx2); line-height:1.4; }
.ac-module { margin-bottom:16px; }
.ac-module > header { display:flex; align-items:center; gap:calc(8px*var(--d,1)); margin-bottom:6px; }
.ac-module > header h3 { margin:0; flex:1; }
.ac-path { list-style:none; margin:0; padding:0 0 0 calc(14px*var(--d,1)); border-left:2px solid var(--bg5); display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); }
.ac-path li { position:relative; }
.ac-path li::before { content:""; position:absolute; left:-21px; top:12px; width:10px; height:10px; border-radius:50%; background:var(--bg5); border:2px solid var(--bg0); }
.ac-path li.done::before { background:var(--good); } .ac-path li.now::before { background:var(--accent); }
.ac-skill { display:grid; grid-template-columns:minmax(140px, 1fr) 2fr auto; gap:calc(10px*var(--d,1)); align-items:center; padding:calc(8px*var(--d,1)) 0; border-bottom:1px solid var(--bg3); }
.ac-skill:last-child { border-bottom:none; }
.ac-ach { display:flex; gap:calc(10px*var(--d,1)); align-items:flex-start; background:var(--bg3); border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)); }
.ac-ach .i { width:34px; height:34px; border-radius:50%; display:grid; place-items:center; background:var(--bg4); flex:none; font-size:calc(16px*var(--fs,1)); }
.ac-ach.earned .i { background:color-mix(in srgb, var(--accent) 20%, transparent); color:var(--accent-text); }
.ac-ach.earned { border-color:color-mix(in srgb, var(--accent) 45%, transparent); }
.ac-gloss dt { font-weight:600; margin-top:10px; }
.ac-gloss dd { margin:2px 0 0; color:var(--tx1); line-height:1.45; }
.ac-letters { display:flex; flex-wrap:wrap; gap:calc(3px*var(--d,1)); margin:6px 0; }
.ac-letters a { color:var(--accent-text); text-decoration:none; padding:1px calc(6px*var(--d,1)); border-radius:5px; border:1px solid var(--bg6); font-size:calc(12px*var(--fs,1)); }

/* lesson player */
.ac-lesson { max-width:820px; margin:0 auto; }
.ac-lesson-top { display:flex; align-items:center; gap:calc(8px*var(--d,1)); flex-wrap:wrap; margin-bottom:6px; }
.ac-steps { display:flex; gap:calc(3px*var(--d,1)); margin:8px 0 14px; }
.ac-steps button { flex:1; height:6px; border:none; border-radius:3px; background:var(--bg5); cursor:pointer; padding:0; }
.ac-steps button.done { background:var(--accent-line); } .ac-steps button[aria-current="step"] { background:var(--accent); }
.ac-steps button:focus-visible { outline:2px solid #fff; outline-offset:2px; }
.ac-stage { color:var(--accent-text); font-size:calc(11.5px*var(--fs,1)); text-transform:uppercase; letter-spacing:.06em; font-weight:700; }
.ac-section h2 { margin:2px 0 12px; font-size:calc(20px*var(--fs,1)); }
.ac-block { margin:0 0 14px; line-height:1.55; font-size:calc(14px*var(--fs,1)); }
.ac-block p { margin:0 0 8px; }
.ac-block code, .ac-formula code { background:var(--bg3); padding:1px calc(5px*var(--d,1)); border-radius:4px; font-size:.92em; }
.ac-def { border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); background:var(--bg1); }
.ac-def dt { font-weight:700; color:var(--accent-text); margin-bottom:3px; }
.ac-def dd { margin:0; }
.ac-callout { border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); border:1px solid var(--bg6); background:var(--bg1); display:flex; gap:calc(10px*var(--d,1)); }
.ac-callout .ic { flex:none; font-weight:700; }
.ac-callout.caution { border-color:color-mix(in srgb, var(--warn) 50%, transparent); background:color-mix(in srgb, var(--warn) 6%, transparent); }
.ac-callout.key { border-color:color-mix(in srgb, var(--accent) 55%, transparent); background:color-mix(in srgb, var(--accent) 7%, transparent); }
.ac-callout.simulated { border-color:color-mix(in srgb, var(--info-text) 45%, transparent); background:color-mix(in srgb, var(--info-text) 6%, transparent); }
.ac-mis { border:1px solid var(--bg6); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); background:var(--bg1); }
.ac-mis .wrong { color:var(--bad-text); } .ac-mis .right { color:var(--good-text); }
.ac-formula { border:1px solid var(--bg6); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); background:var(--bg1); }
.ac-formula .expr { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:calc(13.5px*var(--fs,1)); color:var(--ink); margin:4px 0 6px; white-space:pre-wrap; }
.ac-formula table { border-collapse:collapse; font-size:calc(12.5px*var(--fs,1)); } .ac-formula td { padding:2px calc(10px*var(--d,1)) 2px 0; vertical-align:top; }
.ac-summary { border:1px solid color-mix(in srgb, var(--good) 45%, transparent); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); background:color-mix(in srgb, var(--good) 6%, transparent); }
.ac-summary ul { margin:4px 0 0; padding-left:20px; }
.ac-diagram svg { width:100%; max-width:560px; height:auto; display:block; }
.ac-diagram figcaption, .ac-chartbox figcaption { color:var(--tx2); font-size:calc(12px*var(--fs,1)); margin-top:4px; }
.ac-nav-foot { display:flex; gap:calc(8px*var(--d,1)); align-items:center; margin-top:18px; border-top:1px solid var(--bg5); padding-top:calc(12px*var(--d,1)); }
.ac-nav-foot .grow { flex:1; }

/* questions and exercises */
.ac-q { border:1px solid var(--bg6); border-radius:12px; padding:calc(12px*var(--d,1)); background:var(--bg1); }
.ac-q .prompt { font-weight:600; margin-bottom:8px; line-height:1.5; }
.ac-q .kind { color:var(--tx2); font-size:calc(11px*var(--fs,1)); text-transform:uppercase; letter-spacing:.05em; margin-bottom:4px; display:flex; gap:calc(6px*var(--d,1)); align-items:center; }
.ac-choices { display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); margin:0; padding:0; border:none; }
.ac-choices label { display:flex; gap:calc(8px*var(--d,1)); align-items:flex-start; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); border:1px solid var(--bg5); border-radius:8px; cursor:pointer; }
.ac-choices label:hover { border-color:var(--bg8); }
.ac-choices input { accent-color:var(--accent); margin-top:3px; }
.ac-order { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.ac-order li { display:flex; gap:calc(6px*var(--d,1)); align-items:center; border:1px solid var(--bg5); border-radius:8px; padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); }
.ac-order li span { flex:1; }
.ac-order button { border:1px solid var(--bg6); background:var(--bg3); color:var(--tx1); border-radius:6px; width:26px; height:24px; cursor:pointer; }
.ac-match { display:grid; grid-template-columns:1fr minmax(140px, 220px); gap:calc(6px*var(--d,1)) calc(10px*var(--d,1)); align-items:center; }
.ac-q input[type=text], .ac-q input[type=number], .ac-q select, .ac-q textarea, .ac-calc input, .ac-calc select, .ac-lab input, .ac-lab select, .ac-ws textarea, .ac-ws input[type=search] {
  background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; box-sizing:border-box; }
.ac-q textarea { width:100%; min-height:80px; }
.ac-actions { display:flex; gap:calc(6px*var(--d,1)); flex-wrap:wrap; align-items:center; margin-top:10px; }
.ac-fb { margin-top:10px; border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); border:1px solid var(--bg6); line-height:1.5; }
.ac-fb.ok { border-color:color-mix(in srgb, var(--good) 60%, transparent); background:color-mix(in srgb, var(--good) 7%, transparent); }
.ac-fb.no { border-color:color-mix(in srgb, var(--bad) 55%, transparent); background:color-mix(in srgb, var(--bad) 6%, transparent); }
.ac-fb .v { font-weight:700; }
.ac-fb.ok .v { color:var(--good-text); } .ac-fb.no .v { color:var(--bad-text); }
.ac-fb ul.crit { list-style:none; padding:0; margin:6px 0; }
.ac-fb ul.crit li { padding:2px 0; }
.ac-fb .expl { color:var(--tx1); margin-top:6px; }
.ac-hint { margin-top:8px; border-left:3px solid var(--info-text); padding:calc(4px*var(--d,1)) calc(8px*var(--d,1)); color:var(--info-text); }
.ac-chartbox { margin:0; }
.ac-chart { position:relative; height:300px; border:1px solid var(--bg5); border-radius:10px; overflow:hidden; background:var(--bg1); }
.ac-chart.tall { height:360px; }
.ac-chart .host { position:absolute; inset:0; }
.ac-chart .mode { position:absolute; left:8px; top:6px; z-index:3; font-size:calc(11px*var(--fs,1)); color:var(--accent-text); background:color-mix(in srgb, var(--bg0) 85%, transparent); padding:2px calc(7px*var(--d,1)); border-radius:5px; pointer-events:none; }
.ac-chart .sim { position:absolute; right:58px; top:6px; z-index:3; font-size:calc(10.5px*var(--fs,1)); color:var(--tx2); background:color-mix(in srgb, var(--bg0) 85%, transparent); padding:1px calc(6px*var(--d,1)); border-radius:5px; pointer-events:none; }
.ac-chart-tools { display:flex; gap:calc(4px*var(--d,1)); align-items:center; flex-wrap:wrap; margin:6px 0; }
.ac-chart-tools .grow { flex:1; }
.ac-chart-tools button { border:1px solid var(--bg6); background:var(--bg2); color:var(--tx1); border-radius:14px; padding:2px calc(9px*var(--d,1)); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
.ac-chart-tools button[aria-pressed="true"] { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); }
.ac-alt { font-size:calc(12px*var(--fs,1)); color:var(--tx1); }
.ac-alt table { border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums; }
.ac-alt th, .ac-alt td { text-align:right; padding:2px calc(6px*var(--d,1)); border-bottom:1px solid var(--bg3); }
.ac-alt th:first-child, .ac-alt td:first-child { text-align:left; }
.ac-info { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:calc(6px*var(--d,1)); margin:8px 0; }
.ac-info div { background:var(--bg1); border:1px solid var(--bg4); border-radius:8px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); }
.ac-info span { display:block; color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
.ac-info b { font-variant-numeric:tabular-nums; }
.ac-trades { border-collapse:collapse; font-variant-numeric:tabular-nums; font-size:calc(12.5px*var(--fs,1)); }
.ac-trades td, .ac-trades th { padding:2px calc(10px*var(--d,1)) 2px 0; text-align:right; }
.ac-calc { border:1px solid var(--bg6); border-radius:12px; padding:calc(12px*var(--d,1)); background:var(--bg1); }
.ac-calc .fields { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:calc(8px*var(--d,1)); }
.ac-calc label { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); color:var(--tx2); font-size:calc(12px*var(--fs,1)); }
.ac-calc .out { margin-top:10px; }
.ac-calc .out ol { margin:6px 0 0; padding-left:18px; color:var(--tx1); }

/* labs */
.ac-lab { display:grid; grid-template-columns:minmax(0, 1fr) 300px; gap:calc(12px*var(--d,1)); }
.ac-lab .side { display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); }
.ac-task { display:flex; gap:calc(8px*var(--d,1)); align-items:flex-start; padding:calc(6px*var(--d,1)) 0; border-bottom:1px solid var(--bg3); }
.ac-task:last-child { border-bottom:none; }
.ac-task .ck { width:20px; flex:none; text-align:center; }
.ac-task.done .ck { color:var(--good-text); }
.ac-task small { display:block; color:var(--tx2); }
.ac-quote { display:flex; gap:calc(8px*var(--d,1)); font-variant-numeric:tabular-nums; }
.ac-quote div { flex:1; text-align:center; border-radius:8px; padding:calc(6px*var(--d,1)); border:1px solid var(--bg6); }
.ac-quote .bid { color:var(--bad-text); } .ac-quote .ask { color:var(--good-text); }
.ac-form { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:calc(6px*var(--d,1)); }
.ac-form input, .ac-form select, .ac-form button { width:100%; min-width:0; box-sizing:border-box; }
.ac-form label { display:flex; flex-direction:column; gap:2px; color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); }
.ac-form .wide { grid-column:1 / -1; }
.ac-pos { border:1px solid var(--bg6); border-radius:8px; padding:calc(8px*var(--d,1)); display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); }
.ac-result { border-radius:12px; padding:calc(12px*var(--d,1)); border:1px solid var(--bg6); background:var(--bg1); }
.ac-result.ok { border-color:color-mix(in srgb, var(--good) 60%, transparent); } .ac-result.no { border-color:color-mix(in srgb, var(--bad) 55%, transparent); }
.ac-onb { max-width:640px; margin:0 auto; }
.ac-onb fieldset { border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); margin:0 0 10px; }
.ac-onb legend { color:var(--tx1); padding:0 calc(4px*var(--d,1)); }
.ac-onb .opts { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)); }
.ac-onb .opts label { display:flex; gap:calc(6px*var(--d,1)); align-items:center; border:1px solid var(--bg5); border-radius:16px; padding:calc(4px*var(--d,1)) calc(10px*var(--d,1)); cursor:pointer; }
.ac-onb .opts input { accent-color:var(--accent); }
@media (max-width: 860px) {
  .ac-nav { width:auto; flex-direction:row; border-right:none; border-bottom:1px solid var(--bg5); overflow-x:auto; padding:calc(6px*var(--d,1)); }
  .ac-nav button { white-space:nowrap; }
  .ac-ws-main { flex-direction:column; }
  .ac-lab { grid-template-columns:1fr; }
  .ac-page { padding:calc(12px*var(--d,1)); }
}
@media (prefers-reduced-motion: reduce) { .ac-bar > i { transition:none; } }
`;

let done = false;
export function injectAcademyCss() {
  injectJournalCss();
  if (done || typeof document === "undefined") return;
  done = true;
  const s = document.createElement("style");
  s.id = "academy-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
