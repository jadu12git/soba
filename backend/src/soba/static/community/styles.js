// Community styles. Cards, buttons, dialogs and the workspace frame are the journal's and the
// challenges'; this adds posts, comments, the composer, the frozen chart and messages. Every state
// has a word, not only a colour.

import { injectChallengesCss } from "../challenges/styles.js";
import { avatarHtml, injectCompetitionsCss } from "../competitions/styles.js";
import { esc } from "../journal/model.js";

const CSS = `
.cm-ws { z-index:62; }
.cm-ws h1 svg { stroke:#ff7a1a; }
.cm-ws .jr-ws-nav { width:176px; } .cm-ws .jr-ws-nav hr { width:100%; border:0; border-top:1px solid #222733; margin:6px 0; }
.cm-ws.ch-ws main:focus, .cm-ws.ch-ws main:focus-visible { outline:none; } .cm-ws.ch-ws main:focus-visible { box-shadow:inset 0 0 0 1px #3a4150; } .cm-ws [hidden], .cm [hidden] { display:none !important; } .cm-page { display:contents; } .cm .cm-main { gap:0; } .cm-preview .cm-acts, .cm-preview .cm-why, .cm-preview [data-cm="detach"] { display:none; }
.cm-ws :is(textarea, input, select) { background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:7px 9px; font:inherit; width:100%; box-sizing:border-box; } .cm-ws :is(input[type=checkbox], input[type=radio]), .cm input[type=checkbox], .cm input[type=radio] { width:auto; accent-color:#ff7a1a; }
.cm :is(textarea, input:not([type=checkbox], [type=radio]), select) { background:#12151b; color:#e6e8eb; border:1px solid #2e3442; border-radius:7px; padding:6px 8px; font:inherit; width:100%; box-sizing:border-box; }
.cm-ws :is(textarea, input, select):focus-visible, .cm :is(textarea, input, select):focus-visible { outline:2px solid #ff7a1a; outline-offset:-1px; }
.cm-ws label.f, .cm label.f { display:flex; flex-direction:column; gap:4px; color:#b5bcc8; font-size:13px; } .cm-ws label.f .cm-help { display:block; } .cm-ws .jr-grid2 { gap:13px; } .cm-page:empty::before { content:"Loading…"; color:#9aa3b2; }
.cm-n { display:inline-block; min-width:17px; text-align:center; padding:0 5px; border-radius:9px; background:#ff7a1a; color:#1b1b1b; font-size:11px; font-weight:700; line-height:17px; }
.cm-cols { display:grid; grid-template-columns:minmax(0, 720px) minmax(220px, 290px); gap:22px; align-items:start; justify-content:center; width:100%; }
.cm-cols.one { grid-template-columns:minmax(0, 860px); }
.cm-main { display:flex; flex-direction:column; gap:12px; min-width:0; } .cm-side { display:flex; flex-direction:column; gap:12px; position:sticky; top:0; }
.cm-side .jr-card { background:transparent; border:none; border-bottom:1px solid #222733; border-radius:0; padding:0 0 12px; }
.cm, .cm-ws { font-size:13px; } .cm-ws .cm-main { font-size:14px; }
.cm button:focus-visible, .cm-ws button:focus-visible, .cm a:focus-visible, .cm-ws a:focus-visible, .cm-ws summary:focus-visible, .cm summary:focus-visible, .jr-dlg a:focus-visible, .cm-post:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; }

/* a post */
.cm-post { background:#171a21; border:1px solid #262b36; border-radius:12px; padding:14px 16px; display:flex; flex-direction:column; gap:10px; min-width:0; }
.cm-by { display:flex; align-items:center; gap:9px; min-width:0; } .cm-by .who { flex:1; min-width:0; line-height:1.35; } .cm-by .meta { color:#9aa3b2; font-size:12px; }
.cm-av { width:34px; height:34px; border-radius:28%; flex:none; overflow:hidden; display:grid; place-items:center; background:#232834; } .cm-av.s { width:24px; height:24px; } .cm-av.l { width:76px; height:76px; }
.cm-av > img { width:100%; height:100%; object-fit:cover; display:block; } .cm-av .cp-av { width:100%; height:100%; box-sizing:border-box; border-radius:inherit; } .cm-av .cp-av svg { width:62%; height:62%; }
.cm-av.off { background:#ff7a1a; color:#1b1b1b; font-weight:800; font-size:.72em; }
.cm-name { background:none; border:none; padding:0; color:#fff; font:inherit; font-weight:600; cursor:pointer; text-align:left; } .cm-name:hover { text-decoration:underline; text-underline-offset:2px; }
.cm-offi { color:#ffb27a; font-size:12px; font-weight:600; }
.cm-title { margin:0; font-size:16.5px; line-height:1.35; font-weight:650; overflow-wrap:anywhere; } .cm-title button { all:unset; cursor:pointer; } .cm-title button:hover { color:#ffcfa8; } .cm-title button:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; border-radius:3px; }
.cm-main > .cm-post.full .cm-title { font-size:20px; }
.cm-txt { line-height:1.6; overflow-wrap:anywhere; } .cm-txt p { margin:0 0 9px; } .cm-txt > :last-child { margin-bottom:0; } .cm-txt h4, .cm-txt h5, .cm-txt h6 { margin:10px 0 4px; } .cm-txt a { color:#ffb27a; } .cm-txt ul, .cm-txt ol { margin:0 0 9px; padding-left:20px; }
.cm-men { background:none; border:none; padding:0; color:#ffb27a; font:inherit; cursor:pointer; }
.cm-tags { display:flex; flex-wrap:wrap; gap:6px; align-items:center; } .cm-tag { background:none; border:1px solid #333a48; color:#c9ced6; border-radius:12px; padding:1px 9px; font:inherit; font-size:12px; cursor:pointer; } .cm-tag:hover { border-color:#ff7a1a; color:#fff; } span.cm-tag { cursor:default; border-color:transparent; padding:1px 0; color:#aab2bf; }
.cm-kind { font-size:12px; color:#ffb27a; font-weight:600; }
.cm-fields { display:flex; flex-direction:column; gap:9px; margin:0; } .cm-fields dt { color:#aab2bf; font-size:12.5px; font-weight:600; } .cm-fields dd { margin:2px 0 0; }
.cm-why { color:#9aa3b2; font-size:12px; }
.cm-acts { display:flex; gap:4px; flex-wrap:wrap; align-items:center; border-top:1px solid #222733; padding-top:8px; }
.cm-act { background:none; border:none; color:#b5bcc8; padding:5px 8px; border-radius:7px; font:inherit; font-size:12.5px; cursor:pointer; min-height:28px; } .cm-act:hover { background:#232834; color:#fff; } .cm-act[aria-pressed="true"] { color:#ffb27a; font-weight:600; } .cm-acts .grow { flex:1; }
.cm-state { border:1px solid rgba(255,198,92,.35); background:rgba(255,198,92,.07); color:#ffe1a6; border-radius:8px; padding:7px 10px; font-size:12.5px; line-height:1.5; }
.cm-row { background:none; border:none; border-bottom:1px solid #222733; color:inherit; font:inherit; text-align:left; padding:9px 2px; cursor:pointer; display:flex; flex-direction:column; gap:2px; width:100%; } .cm-row:hover b { color:#ffcfa8; } .cm-row b { font-weight:600; line-height:1.4; } .cm-row span { color:#9aa3b2; font-size:12px; }

/* records */
.cm-att { border:1px solid #2a303c; border-radius:10px; overflow:hidden; background:#12151b; min-width:0; }
.cm-att > .hd { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px 11px; border-bottom:1px solid #222733; } .cm-att > .hd b { flex:1; min-width:120px; overflow-wrap:anywhere; }
.cm-att > .bd { padding:10px 11px; display:flex; flex-direction:column; gap:8px; }
.cm-ver { color:#8fd3b6; font-size:12px; font-weight:600; white-space:nowrap; } .cm-unv { color:#aab2bf; font-size:12px; white-space:nowrap; }
.cm-facts { margin:0; display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:8px 14px; } .cm-facts dt { color:#9aa3b2; font-size:12px; } .cm-facts dd { margin:0; font-variant-numeric:tabular-nums; font-weight:600; overflow-wrap:anywhere; } .cm-facts .wide { grid-column:1/-1; } .cm-facts .wide dd { font-weight:400; line-height:1.5; }
.cm-pic { display:block; max-width:100%; max-height:520px; margin:0 auto; } .cm-pic-box { background:#0c0e12; min-height:80px; text-align:center; } .cm-cap { color:#aab2bf; font-size:12px; line-height:1.5; margin:0; }

/* the frozen chart */
.cm-chart { position:relative; height:360px; background:#0f1115; } .cm-chart .host { position:absolute; inset:0; }
.cm-chart.short { height:270px; }
.cm-ohlc { padding:6px 11px 0; font-size:11.5px; color:#c9ced6; font-variant-numeric:tabular-nums; }
.cm-ctools { display:flex; gap:5px; flex-wrap:wrap; align-items:center; padding:7px 9px; border-top:1px solid #222733; }
.cm-ctools [aria-pressed="true"] { border-color:#ff7a1a; color:#fff; } .cm-ctools [aria-pressed="false"] { text-decoration:line-through; border-style:dashed; }
.cm-ctools details { font-size:12px; color:#c9ced6; } .cm-ctools summary { cursor:pointer; color:#ffb27a; padding:4px; }

/* comments */
.cm-com { display:flex; flex-direction:column; gap:5px; padding:11px 0; border-bottom:1px solid #222733; min-width:0; } .cm-com.r { border-bottom:none; border-left:2px solid #2a303c; margin-left:16px; padding:8px 0 8px 12px; } .cm-com.r2 { margin-left:32px; } .cm-com.r3 { margin-left:48px; }
.cm-com.ok { background:rgba(76,175,143,.07); border-radius:8px; padding-left:10px; padding-right:10px; } .cm-com .ft { display:flex; gap:2px; flex-wrap:wrap; margin-left:-8px; }
.cm-com .gone { color:#9aa3b2; font-style:italic; }
.cm-write { display:flex; flex-direction:column; gap:7px; } .cm-write textarea { min-height:74px; resize:vertical; line-height:1.5; }
.cm-sug { position:relative; } .cm-sug ul { position:absolute; z-index:5; left:0; bottom:100%; margin:0 0 4px; padding:4px; list-style:none; background:#1d2029; border:1px solid #3a4252; border-radius:9px; min-width:200px; box-shadow:0 8px 24px rgba(0,0,0,.5); } .cm-sug li button { width:100%; text-align:left; background:none; border:none; color:#e6e8eb; font:inherit; padding:6px 8px; border-radius:6px; cursor:pointer; } .cm-sug li button:hover, .cm-sug li button:focus { background:#2a303c; }

/* forms */
.cm-form { display:flex; flex-direction:column; gap:13px; } .cm-form label.f, .jr-dlg .cm-form label.f { margin:0; } .cm-form textarea { resize:vertical; line-height:1.5; min-height:62px; } .cm-form textarea.big { min-height:150px; }
.cm-types { display:flex; flex-wrap:wrap; gap:6px; } .cm-types button { border:1px solid #2e3442; background:#161a21; color:#c9ced6; border-radius:9px; padding:7px 12px; font:inherit; cursor:pointer; } .cm-types button[aria-pressed="true"] { border-color:#ff7a1a; background:rgba(255,122,26,.16); color:#fff; }
.cm-pick { display:flex; flex-direction:column; gap:1px; max-height:260px; overflow:auto; border:1px solid #262b36; border-radius:9px; padding:4px; } .cm-pick label, .cm-tick { display:flex; gap:9px; align-items:flex-start; padding:6px 8px; border-radius:7px; line-height:1.45; cursor:pointer; color:#e6e8eb; } .cm-pick label:hover { background:#1b1f27; } .cm-pick input, .cm-tick input { margin-top:3px; flex:none; } .cm-pick small, .cm-tick small { display:block; color:#9aa3b2; }
.cm-help { color:#9aa3b2; font-size:12px; line-height:1.5; margin:0; }
.cm-tools { display:flex; gap:4px; flex-wrap:wrap; } .cm-tools button { border:1px solid #2e3442; background:#161a21; color:#c9ced6; border-radius:6px; min-width:30px; padding:4px 8px; font:inherit; font-size:12px; cursor:pointer; }

/* people, groups, messages */
.cm-list { display:flex; flex-direction:column; } .cm-person { display:flex; gap:10px; align-items:center; padding:9px 0; border-bottom:1px solid #222733; } .cm-person .grow { flex:1; min-width:0; }
.cm-cover { height:130px; border-radius:12px; background:#1b1f27; overflow:hidden; } .cm-cover img { width:100%; height:100%; object-fit:cover; }
.cm-head { display:flex; gap:14px; align-items:flex-start; flex-wrap:wrap; } .cm-head .grow { flex:1; min-width:200px; } .cm-head h2 { font-size:21px; }
.cm-tabs { display:flex; gap:2px; border-bottom:1px solid #262b36; overflow-x:auto; scrollbar-width:thin; } .cm-tabs button { background:none; border:none; border-bottom:2px solid transparent; color:#aab2bf; padding:9px 11px; font:inherit; cursor:pointer; white-space:nowrap; } .cm-tabs button[aria-pressed="true"], .cm-tabs button[aria-current="page"] { color:#fff; border-bottom-color:#ff7a1a; }
.cm-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(250px, 1fr)); gap:12px; }
.cm-msgs { display:grid; grid-template-columns:270px minmax(0, 1fr); gap:0; border:1px solid #262b36; border-radius:12px; overflow:hidden; height:calc(100vh - 170px); min-height:380px; width:100%; max-width:1080px !important; } .cm-msgs > .l { border-right:1px solid #262b36; overflow:auto; padding:6px; } .cm-msgs > .r { display:flex; flex-direction:column; min-width:0; }
.cm-talk { flex:1; overflow:auto; padding:14px; display:flex; flex-direction:column; gap:8px; } .cm-msg { max-width:78%; background:#1f242e; border-radius:12px 12px 12px 3px; padding:8px 11px; line-height:1.5; overflow-wrap:anywhere; } .cm-msg.me { align-self:flex-end; background:#3a2413; border-radius:12px 12px 3px 12px; } .cm-msg .meta { color:#aab2bf; font-size:11.5px; display:flex; gap:8px; } .cm-msg p { margin:0 0 4px; }
.cm-conv { display:flex; gap:9px; align-items:center; width:100%; text-align:left; background:none; border:none; color:inherit; font:inherit; padding:9px 8px; border-radius:8px; cursor:pointer; } .cm-conv:hover, .cm-conv[aria-current="true"] { background:#1d222b; } .cm-conv .grow { flex:1; min-width:0; } .cm-conv .last { color:#9aa3b2; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block; }
.cm-room .cm-post { padding:10px 11px; } .cm-roombar { position:absolute; left:50%; top:54px; transform:translateX(-50%); z-index:6; background:#1f1812; border:1px solid #7c4a22; border-radius:9px; padding:5px 10px; font-size:12px; color:#f4e9e1; display:flex; gap:8px; align-items:center; max-width:calc(100% - 100px); } .cm-roombar[hidden] { display:none; }

/* the sidebar */
.cm-q { padding:0 10px 8px; } .cm .cm-tabs { padding:0 6px; } .cm .cm-tabs button { padding:8px 7px; font-size:12.5px; } .cm .ch-body { gap:0; padding:4px 12px 12px; } .cm .ch-body > .jr-card, .cm .ch-body > .cm-state { margin:8px 0; }
@media (max-width: 1080px) { .cm-cols { grid-template-columns:minmax(0, 720px); } .cm-side { position:static; } .cm-cols.feed .cm-side { display:none; } }
@media (max-width: 760px) {
  .cm-ws .jr-ws-nav { width:auto; } .cm-ws .jr-ws-nav hr { display:none; } .cm-post { padding:12px; } .cm-chart { height:290px; }
  .cm-msgs { grid-template-columns:1fr; height:calc(100vh - 190px); } .cm-msgs.open > .l, .cm-msgs:not(.open) > .r { display:none; } .cm-msgs > .l { border-right:none; }
  .cm-com.r2, .cm-com.r3 { margin-left:22px; } .cm-act, .cm-tag { min-height:34px; }
}
`;

export const COMMUNITY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"/><path d="M3.2 19.5c.4-3.4 2.7-5.5 5.8-5.5s5.4 2.1 5.8 5.5"/><path d="M15.3 5.7a3 3 0 0 1 0 5.7M17.2 14.4c2 .6 3.3 2.4 3.6 5.1"/></svg>';

export function injectCommunityCss() {
  injectChallengesCss(); injectCompetitionsCss();
  if (document.getElementById("cm-css")) return;
  const s = document.createElement("style");
  s.id = "cm-css"; s.textContent = CSS;
  document.head.appendChild(s);
}
/** The picture is loaded afterwards (see views.js): it needs the token. */
export const avatar = (p, size = "") => p.official ? `<span class="cm-av off ${size}" aria-hidden="true">SOBA</span>`
  : `<span class="cm-av ${size}" aria-hidden="true"${p.picture ? ` data-pic="${esc(p.picture)}" data-thumb="1"` : ""}>${avatarHtml(p.avatar)}</span>`;
