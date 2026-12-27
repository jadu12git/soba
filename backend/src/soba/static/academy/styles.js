// Trading Academy styles. Reuses the journal's cards, buttons, chips and dialogs
// (static/journal/styles.js) and adds the lesson player, exercises, labs and progress pieces.
// Soba's orange stays the accent; right/wrong always carry a word and a symbol too.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.ac { display:flex; flex-direction:column; min-height:0; height:100%; color:#e6e8eb; font-size:13px; }
.ac .sr, .ac-ws .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.ac-body { flex:1; min-height:0; overflow:auto; padding:10px; display:flex; flex-direction:column; gap:10px; }
.ac-level { display:flex; align-items:center; gap:10px; }
.ac-level .badge { width:38px; height:38px; border-radius:50%; background:rgba(255,122,26,.16); border:2px solid #ff7a1a; display:grid; place-items:center; flex:none; }
.ac-level .badge svg { width:20px; height:20px; stroke:#ffb27a; fill:none; stroke-width:1.8; }
.ac-level b { display:block; font-size:14px; }
.ac-bar { height:8px; background:#232834; border-radius:4px; overflow:hidden; margin-top:4px; }
.ac-bar > i { display:block; height:100%; background:#ff7a1a; border-radius:4px; }
.ac-bar.ok > i { background:#4caf8f; }
.ac-pill { display:inline-flex; align-items:center; gap:4px; padding:1px 7px; border-radius:10px; background:#232834; color:#c9ced6; font-size:11px; white-space:nowrap; }
.ac-pill.sim { background:rgba(255,122,26,.14); color:#ffb27a; }
.ac-pill.planned { background:#1d2029; color:#9aa3b2; border:1px dashed #3a4252; }
.ac-pill.draft { background:rgba(127,179,255,.12); color:#b8d3ff; }
.ac-status { font-size:11.5px; white-space:nowrap; color:#c9ced6; }
.ac-status.completed { color:#8fd3b6; } .ac-status.started { color:#ffb27a; } .ac-status.planned { color:#9aa3b2; }
.ac-band { font-size:11.5px; white-space:nowrap; }
.ac-band.insufficient { color:#9aa3b2; } .ac-band.beginning { color:#ffc65c; } .ac-band.developing { color:#ffb27a; }
.ac-band.proficient, .ac-band.strong { color:#8fd3b6; }
.ac-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.ac-row .grow { flex:1; min-width:0; }
.ac-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; }
.ac-item { display:flex; align-items:center; gap:8px; width:100%; text-align:left; background:#161a21; border:1px solid #232834; border-radius:8px; padding:7px 9px; color:inherit; font:inherit; cursor:pointer; }
.ac-item:hover { border-color:#3a4252; }
.ac-item[disabled] { cursor:default; opacity:.75; }
.ac-item .t { font-weight:600; }
.ac-item .m { color:#8b93a1; font-size:11.5px; }
.ac-item .grow { flex:1; min-width:0; }
.ac-rec { border-left:3px solid #ff7a1a; padding:6px 8px; background:#161a21; border-radius:0 8px 8px 0; display:flex; flex-direction:column; gap:4px; }
.ac-rec .why { color:#9aa3b2; font-size:11.5px; }
.ac-btns { display:flex; gap:6px; flex-wrap:wrap; }
.ac-link { background:none; border:none; color:#ffb27a; padding:0; font:inherit; cursor:pointer; text-decoration:underline; text-underline-offset:2px; }
.ac-link:hover { color:#fff; }
.ac-toast { position:fixed; right:16px; bottom:16px; z-index:99; display:flex; flex-direction:column; gap:6px; pointer-events:none; }
.ac-toast div { background:#1d2029; border:1px solid #ff7a1a; color:#fff; border-radius:8px; padding:7px 11px; box-shadow:0 8px 24px rgba(0,0,0,.45); font-size:12.5px; }

/* workspace */
.ac-ws { position:fixed; inset:0; z-index:59; background:#0f1115; color:#e6e8eb; display:flex; flex-direction:column; font-size:13px; }
.ac-ws[hidden] { display:none; }
.ac-ws-head { display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:1px solid #262b36; }
.ac-ws-head h1 { margin:0; font-size:16px; display:flex; align-items:center; gap:8px; }
.ac-ws-head h1 svg { width:20px; height:20px; stroke:#ff7a1a; fill:none; stroke-width:1.8; }
.ac-ws-head .grow { flex:1; }
.ac-ws-main { flex:1; min-height:0; display:flex; }
.ac-nav { width:190px; flex:none; border-right:1px solid #262b36; padding:10px 8px; display:flex; flex-direction:column; gap:2px; overflow:auto; }
.ac-nav button { text-align:left; background:none; border:none; color:#c9ced6; padding:7px 10px; border-radius:7px; font:inherit; cursor:pointer; }
.ac-nav button:hover { background:#1b1f27; color:#fff; }
.ac-nav button[aria-current="page"] { background:rgba(255,122,26,.16); color:#fff; box-shadow:inset 3px 0 0 #ff7a1a; }
.ac-page { flex:1; min-width:0; overflow:auto; padding:16px 22px 40px; }
.ac-page h2 { margin:0 0 10px; font-size:18px; }
.ac-page h3 { margin:14px 0 8px; font-size:14px; }
.ac-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:10px; }
.ac-cardbtn { text-align:left; background:#1b1f27; border:1px solid #262b36; border-radius:10px; padding:12px; color:inherit; font:inherit; cursor:pointer; display:flex; flex-direction:column; gap:6px; }
.ac-cardbtn:hover { border-color:#ff7a1a; }
.ac-cardbtn[aria-disabled="true"] { cursor:default; opacity:.8; }
.ac-cardbtn[aria-disabled="true"]:hover { border-color:#262b36; }
.ac-cardbtn .t { font-weight:600; font-size:14px; }
.ac-cardbtn .d { color:#9aa3b2; line-height:1.4; }
.ac-module { margin-bottom:16px; }
.ac-module > header { display:flex; align-items:center; gap:8px; margin-bottom:6px; }
.ac-module > header h3 { margin:0; flex:1; }
.ac-path { list-style:none; margin:0; padding:0 0 0 14px; border-left:2px solid #262b36; display:flex; flex-direction:column; gap:6px; }
.ac-path li { position:relative; }
.ac-path li::before { content:""; position:absolute; left:-21px; top:12px; width:10px; height:10px; border-radius:50%; background:#262b36; border:2px solid #0f1115; }
.ac-path li.done::before { background:#4caf8f; } .ac-path li.now::before { background:#ff7a1a; }
.ac-skill { display:grid; grid-template-columns:minmax(140px, 1fr) 2fr auto; gap:10px; align-items:center; padding:8px 0; border-bottom:1px solid #1d2129; }
.ac-skill:last-child { border-bottom:none; }
.ac-ach { display:flex; gap:10px; align-items:flex-start; background:#1b1f27; border:1px solid #262b36; border-radius:10px; padding:10px; }
.ac-ach .i { width:34px; height:34px; border-radius:50%; display:grid; place-items:center; background:#232834; flex:none; font-size:16px; }
.ac-ach.earned .i { background:rgba(255,122,26,.2); color:#ffb27a; }
.ac-ach.earned { border-color:rgba(255,122,26,.45); }
.ac-gloss dt { font-weight:600; margin-top:10px; }
.ac-gloss dd { margin:2px 0 0; color:#c9ced6; line-height:1.45; }
.ac-letters { display:flex; flex-wrap:wrap; gap:3px; margin:6px 0; }
.ac-letters a { color:#ffb27a; text-decoration:none; padding:1px 6px; border-radius:5px; border:1px solid #2e3442; font-size:12px; }

/* lesson player */
.ac-lesson { max-width:820px; margin:0 auto; }
.ac-lesson-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px; }
.ac-steps { display:flex; gap:3px; margin:8px 0 14px; }
.ac-steps button { flex:1; height:6px; border:none; border-radius:3px; background:#262b36; cursor:pointer; padding:0; }
.ac-steps button.done { background:#8a4a1c; } .ac-steps button[aria-current="step"] { background:#ff7a1a; }
.ac-steps button:focus-visible { outline:2px solid #fff; outline-offset:2px; }
.ac-stage { color:#ffb27a; font-size:11.5px; text-transform:uppercase; letter-spacing:.06em; font-weight:700; }
.ac-section h2 { margin:2px 0 12px; font-size:20px; }
.ac-block { margin:0 0 14px; line-height:1.55; font-size:14px; }
.ac-block p { margin:0 0 8px; }
.ac-block code, .ac-formula code { background:#1d2029; padding:1px 5px; border-radius:4px; font-size:.92em; }
.ac-def { border:1px solid #262b36; border-radius:10px; padding:10px 12px; background:#151820; }
.ac-def dt { font-weight:700; color:#ffb27a; margin-bottom:3px; }
.ac-def dd { margin:0; }
.ac-callout { border-radius:10px; padding:10px 12px; border:1px solid #2e3442; background:#151820; display:flex; gap:10px; }
.ac-callout .ic { flex:none; font-weight:700; }
.ac-callout.caution { border-color:rgba(255,198,92,.5); background:rgba(255,198,92,.06); }
.ac-callout.key { border-color:rgba(255,122,26,.55); background:rgba(255,122,26,.07); }
.ac-callout.simulated { border-color:rgba(127,179,255,.45); background:rgba(127,179,255,.06); }
.ac-mis { border:1px solid #2e3442; border-radius:10px; padding:10px 12px; background:#151820; }
.ac-mis .wrong { color:#ffb4b0; } .ac-mis .right { color:#8fd3b6; }
.ac-formula { border:1px solid #2e3442; border-radius:10px; padding:10px 12px; background:#12151b; }
.ac-formula .expr { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:13.5px; color:#fff; margin:4px 0 6px; white-space:pre-wrap; }
.ac-formula table { border-collapse:collapse; font-size:12.5px; } .ac-formula td { padding:2px 10px 2px 0; vertical-align:top; }
.ac-summary { border:1px solid rgba(76,175,143,.45); border-radius:10px; padding:10px 12px; background:rgba(76,175,143,.06); }
.ac-summary ul { margin:4px 0 0; padding-left:20px; }
.ac-diagram svg { width:100%; max-width:560px; height:auto; display:block; }
.ac-diagram figcaption, .ac-chartbox figcaption { color:#9aa3b2; font-size:12px; margin-top:4px; }
.ac-nav-foot { display:flex; gap:8px; align-items:center; margin-top:18px; border-top:1px solid #262b36; padding-top:12px; }
.ac-nav-foot .grow { flex:1; }

/* questions and exercises */
.ac-q { border:1px solid #2e3442; border-radius:12px; padding:12px; background:#151820; }
.ac-q .prompt { font-weight:600; margin-bottom:8px; line-height:1.5; }
.ac-q .kind { color:#9aa3b2; font-size:11px; text-transform:uppercase; letter-spacing:.05em; margin-bottom:4px; display:flex; gap:6px; align-items:center; }
.ac-choices { display:flex; flex-direction:column; gap:5px; margin:0; padding:0; border:none; }
.ac-choices label { display:flex; gap:8px; align-items:flex-start; padding:7px 9px; border:1px solid #2a303c; border-radius:8px; cursor:pointer; }
.ac-choices label:hover { border-color:#454d5e; }
.ac-choices input { accent-color:#ff7a1a; margin-top:3px; }
.ac-order { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; }
.ac-order li { display:flex; gap:6px; align-items:center; border:1px solid #2a303c; border-radius:8px; padding:5px 8px; }
.ac-order li span { flex:1; }
.ac-order button { border:1px solid #2e3442; background:#1d2029; color:#c9ced6; border-radius:6px; width:26px; height:24px; cursor:pointer; }
.ac-match { display:grid; grid-template-columns:1fr minmax(140px, 220px); gap:6px 10px; align-items:center; }
.ac-q input[type=text], .ac-q input[type=number], .ac-q select, .ac-q textarea, .ac-calc input, .ac-calc select, .ac-lab input, .ac-lab select, .ac-ws textarea, .ac-ws input[type=search] {
  background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:6px 8px; font:inherit; box-sizing:border-box; }
.ac-q textarea { width:100%; min-height:80px; }
.ac-actions { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-top:10px; }
.ac-fb { margin-top:10px; border-radius:10px; padding:10px 12px; border:1px solid #2e3442; line-height:1.5; }
.ac-fb.ok { border-color:rgba(76,175,143,.6); background:rgba(76,175,143,.07); }
.ac-fb.no { border-color:rgba(239,107,103,.55); background:rgba(239,107,103,.06); }
.ac-fb .v { font-weight:700; }
.ac-fb.ok .v { color:#8fd3b6; } .ac-fb.no .v { color:#ffb4b0; }
.ac-fb ul.crit { list-style:none; padding:0; margin:6px 0; }
.ac-fb ul.crit li { padding:2px 0; }
.ac-fb .expl { color:#c9ced6; margin-top:6px; }
.ac-hint { margin-top:8px; border-left:3px solid #7fb3ff; padding:4px 8px; color:#cfe0ff; }
.ac-chartbox { margin:0; }
.ac-chart { position:relative; height:300px; border:1px solid #262b36; border-radius:10px; overflow:hidden; background:#12151b; }
.ac-chart.tall { height:360px; }
.ac-chart .host { position:absolute; inset:0; }
.ac-chart .mode { position:absolute; left:8px; top:6px; z-index:3; font-size:11px; color:#ffb27a; background:rgba(15,17,21,.85); padding:2px 7px; border-radius:5px; pointer-events:none; }
.ac-chart .sim { position:absolute; right:58px; top:6px; z-index:3; font-size:10.5px; color:#9aa3b2; background:rgba(15,17,21,.85); padding:1px 6px; border-radius:5px; pointer-events:none; }
.ac-chart-tools { display:flex; gap:4px; align-items:center; flex-wrap:wrap; margin:6px 0; }
.ac-chart-tools .grow { flex:1; }
.ac-chart-tools button { border:1px solid #2e3442; background:#161a21; color:#c9ced6; border-radius:14px; padding:2px 9px; font:inherit; font-size:11.5px; cursor:pointer; }
.ac-chart-tools button[aria-pressed="true"] { border-color:#ff7a1a; background:rgba(255,122,26,.16); color:#fff; }
.ac-alt { font-size:12px; color:#c9ced6; }
.ac-alt table { border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums; }
.ac-alt th, .ac-alt td { text-align:right; padding:2px 6px; border-bottom:1px solid #1d2129; }
.ac-alt th:first-child, .ac-alt td:first-child { text-align:left; }
.ac-info { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:6px; margin:8px 0; }
.ac-info div { background:#12151b; border:1px solid #232834; border-radius:8px; padding:6px 8px; }
.ac-info span { display:block; color:#8b93a1; font-size:11px; }
.ac-info b { font-variant-numeric:tabular-nums; }
.ac-trades { border-collapse:collapse; font-variant-numeric:tabular-nums; font-size:12.5px; }
.ac-trades td, .ac-trades th { padding:2px 10px 2px 0; text-align:right; }
.ac-calc { border:1px solid #2e3442; border-radius:12px; padding:12px; background:#12151b; }
.ac-calc .fields { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:8px; }
.ac-calc label { display:flex; flex-direction:column; gap:3px; color:#9aa3b2; font-size:12px; }
.ac-calc .out { margin-top:10px; }
.ac-calc .out ol { margin:6px 0 0; padding-left:18px; color:#c9ced6; }

/* labs */
.ac-lab { display:grid; grid-template-columns:minmax(0, 1fr) 300px; gap:12px; }
.ac-lab .side { display:flex; flex-direction:column; gap:10px; }
.ac-task { display:flex; gap:8px; align-items:flex-start; padding:6px 0; border-bottom:1px solid #1d2129; }
.ac-task:last-child { border-bottom:none; }
.ac-task .ck { width:20px; flex:none; text-align:center; }
.ac-task.done .ck { color:#8fd3b6; }
.ac-task small { display:block; color:#9aa3b2; }
.ac-quote { display:flex; gap:8px; font-variant-numeric:tabular-nums; }
.ac-quote div { flex:1; text-align:center; border-radius:8px; padding:6px; border:1px solid #2e3442; }
.ac-quote .bid { color:#ffb4b0; } .ac-quote .ask { color:#8fd3b6; }
.ac-form { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:6px; }
.ac-form input, .ac-form select, .ac-form button { width:100%; min-width:0; box-sizing:border-box; }
.ac-form label { display:flex; flex-direction:column; gap:2px; color:#9aa3b2; font-size:11.5px; }
.ac-form .wide { grid-column:1 / -1; }
.ac-pos { border:1px solid #2e3442; border-radius:8px; padding:8px; display:flex; flex-direction:column; gap:6px; }
.ac-result { border-radius:12px; padding:12px; border:1px solid #2e3442; background:#151820; }
.ac-result.ok { border-color:rgba(76,175,143,.6); } .ac-result.no { border-color:rgba(239,107,103,.55); }
.ac-onb { max-width:640px; margin:0 auto; }
.ac-onb fieldset { border:1px solid #262b36; border-radius:10px; padding:10px 12px; margin:0 0 10px; }
.ac-onb legend { color:#c9ced6; padding:0 4px; }
.ac-onb .opts { display:flex; flex-wrap:wrap; gap:6px; }
.ac-onb .opts label { display:flex; gap:6px; align-items:center; border:1px solid #2a303c; border-radius:16px; padding:4px 10px; cursor:pointer; }
.ac-onb .opts input { accent-color:#ff7a1a; }
@media (max-width: 860px) {
  .ac-nav { width:auto; flex-direction:row; border-right:none; border-bottom:1px solid #262b36; overflow-x:auto; padding:6px; }
  .ac-nav button { white-space:nowrap; }
  .ac-ws-main { flex-direction:column; }
  .ac-lab { grid-template-columns:1fr; }
  .ac-page { padding:12px; }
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
