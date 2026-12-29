// Community styles. Cards, buttons, dialogs and the workspace frame are the journal's and the
// challenges'; this adds posts, comments, the composer, the frozen chart and messages. Every state
// has a word, not only a colour.

import { injectChallengesCss } from "../challenges/styles.js";
import { avatarHtml, injectCompetitionsCss } from "../competitions/styles.js";
import { esc } from "../journal/model.js";

const CSS = `
.cm-ws { z-index:62; }
.cm-ws h1 svg { stroke:var(--accent); }
.cm-ws .jr-ws-nav { width:176px; } .cm-ws .jr-ws-nav hr { width:100%; border:0; border-top:1px solid var(--bg4); margin:6px 0; }
.cm-ws.ch-ws main:focus, .cm-ws.ch-ws main:focus-visible { outline:none; } .cm-ws.ch-ws main:focus-visible { box-shadow:inset 0 0 0 1px var(--bg7); } .cm-ws [hidden], .cm [hidden] { display:none !important; } .cm-page { display:contents; } .cm .cm-main { gap:0; } .cm-preview .cm-acts, .cm-preview .cm-why, .cm-preview [data-cm="detach"] { display:none; }
.cm-ws :is(textarea, input, select) { background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); font:inherit; width:100%; box-sizing:border-box; } .cm-ws :is(input[type=checkbox], input[type=radio]), .cm input[type=checkbox], .cm input[type=radio] { width:auto; accent-color:var(--accent); }
.cm :is(textarea, input:not([type=checkbox], [type=radio]), select) { background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; width:100%; box-sizing:border-box; }
.cm-ws :is(textarea, input, select):focus-visible, .cm :is(textarea, input, select):focus-visible { outline:2px solid var(--accent); outline-offset:-1px; }
.cm-ws label.f, .cm label.f { display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); color:var(--tx2); font-size:calc(13px*var(--fs,1)); } .cm-ws label.f .cm-help { display:block; } .cm-ws .jr-grid2 { gap:calc(13px*var(--d,1)); } .cm-page:empty::before { content:"Loading…"; color:var(--tx2); }
.cm-n { display:inline-block; min-width:17px; text-align:center; padding:0 calc(5px*var(--d,1)); border-radius:9px; background:var(--accent); color:var(--on-accent); font-size:calc(11px*var(--fs,1)); font-weight:700; line-height:17px; }
.cm-cols { display:grid; grid-template-columns:minmax(0, 720px) minmax(220px, 290px); gap:calc(22px*var(--d,1)); align-items:start; justify-content:center; width:100%; }
.cm-cols.one { grid-template-columns:minmax(0, 860px); }
.cm-main { display:flex; flex-direction:column; gap:calc(12px*var(--d,1)); min-width:0; } .cm-side { display:flex; flex-direction:column; gap:calc(12px*var(--d,1)); position:sticky; top:0; }
.cm-side .jr-card { background:transparent; border:none; border-bottom:1px solid var(--bg4); border-radius:0; padding:0 0 calc(12px*var(--d,1)); }
.cm, .cm-ws { font-size:calc(13px*var(--fs,1)); } .cm-ws .cm-main { font-size:calc(14px*var(--fs,1)); }
.cm button:focus-visible, .cm-ws button:focus-visible, .cm a:focus-visible, .cm-ws a:focus-visible, .cm-ws summary:focus-visible, .cm summary:focus-visible, .jr-dlg a:focus-visible, .cm-post:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }

/* a post */
.cm-post { background:var(--bg2); border:1px solid var(--bg5); border-radius:12px; padding:calc(14px*var(--d,1)) calc(16px*var(--d,1)); display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); min-width:0; }
.cm-by { display:flex; align-items:center; gap:calc(9px*var(--d,1)); min-width:0; } .cm-by .who { flex:1; min-width:0; line-height:1.35; } .cm-by .meta { color:var(--tx2); font-size:calc(12px*var(--fs,1)); }
.cm-av { width:34px; height:34px; border-radius:28%; flex:none; overflow:hidden; display:grid; place-items:center; background:var(--bg4); } .cm-av.s { width:24px; height:24px; } .cm-av.l { width:76px; height:76px; }
.cm-av > img { width:100%; height:100%; object-fit:cover; display:block; } .cm-av .cp-av { width:100%; height:100%; box-sizing:border-box; border-radius:inherit; } .cm-av .cp-av svg { width:62%; height:62%; }
.cm-av.off { background:var(--accent); color:var(--on-accent); font-weight:800; font-size:.72em; }
.cm-name { background:none; border:none; padding:0; color:var(--ink); font:inherit; font-weight:600; cursor:pointer; text-align:left; } .cm-name:hover { text-decoration:underline; text-underline-offset:2px; }
.cm-offi { color:var(--accent-text); font-size:calc(12px*var(--fs,1)); font-weight:600; }
.cm-title { margin:0; font-size:calc(16.5px*var(--fs,1)); line-height:1.35; font-weight:650; overflow-wrap:anywhere; } .cm-title button { all:unset; cursor:pointer; } .cm-title button:hover { color:var(--accent-text); } .cm-title button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; border-radius:3px; }
.cm-main > .cm-post.full .cm-title { font-size:calc(20px*var(--fs,1)); }
.cm-txt { line-height:1.6; overflow-wrap:anywhere; } .cm-txt p { margin:0 0 9px; } .cm-txt > :last-child { margin-bottom:0; } .cm-txt h4, .cm-txt h5, .cm-txt h6 { margin:10px 0 4px; } .cm-txt a { color:var(--accent-text); } .cm-txt ul, .cm-txt ol { margin:0 0 9px; padding-left:20px; }
.cm-men { background:none; border:none; padding:0; color:var(--accent-text); font:inherit; cursor:pointer; }
.cm-tags { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)); align-items:center; } .cm-tag { background:none; border:1px solid var(--bg7); color:var(--tx1); border-radius:12px; padding:1px calc(9px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; } .cm-tag:hover { border-color:var(--accent); color:var(--ink); } span.cm-tag { cursor:default; border-color:transparent; padding:1px 0; color:var(--tx2); }
.cm-kind { font-size:calc(12px*var(--fs,1)); color:var(--accent-text); font-weight:600; }
.cm-fields { display:flex; flex-direction:column; gap:calc(9px*var(--d,1)); margin:0; } .cm-fields dt { color:var(--tx2); font-size:calc(12.5px*var(--fs,1)); font-weight:600; } .cm-fields dd { margin:2px 0 0; }
.cm-why { color:var(--tx2); font-size:calc(12px*var(--fs,1)); }
.cm-acts { display:flex; gap:calc(4px*var(--d,1)); flex-wrap:wrap; align-items:center; border-top:1px solid var(--bg4); padding-top:calc(8px*var(--d,1)); }
.cm-act { background:none; border:none; color:var(--tx2); padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); border-radius:7px; font:inherit; font-size:calc(12.5px*var(--fs,1)); cursor:pointer; min-height:28px; } .cm-act:hover { background:var(--bg4); color:var(--ink); } .cm-act[aria-pressed="true"] { color:var(--accent-text); font-weight:600; } .cm-acts .grow { flex:1; }
.cm-state { border:1px solid color-mix(in srgb, var(--warn) 35%, transparent); background:color-mix(in srgb, var(--warn) 7%, transparent); color:var(--warn-text); border-radius:8px; padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); font-size:calc(12.5px*var(--fs,1)); line-height:1.5; }
.cm-row { background:none; border:none; border-bottom:1px solid var(--bg4); color:inherit; font:inherit; text-align:left; padding:calc(9px*var(--d,1)) 2px; cursor:pointer; display:flex; flex-direction:column; gap:2px; width:100%; } .cm-row:hover b { color:var(--accent-text); } .cm-row b { font-weight:600; line-height:1.4; } .cm-row span { color:var(--tx2); font-size:calc(12px*var(--fs,1)); }

/* records */
.cm-att { border:1px solid var(--bg5); border-radius:10px; overflow:hidden; background:var(--bg1); min-width:0; }
.cm-att > .hd { display:flex; gap:calc(8px*var(--d,1)); align-items:center; flex-wrap:wrap; padding:calc(8px*var(--d,1)) calc(11px*var(--d,1)); border-bottom:1px solid var(--bg4); } .cm-att > .hd b { flex:1; min-width:120px; overflow-wrap:anywhere; }
.cm-att > .bd { padding:calc(10px*var(--d,1)) calc(11px*var(--d,1)); display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); }
.cm-ver { color:var(--good-text); font-size:calc(12px*var(--fs,1)); font-weight:600; white-space:nowrap; } .cm-unv { color:var(--tx2); font-size:calc(12px*var(--fs,1)); white-space:nowrap; }
.cm-facts { margin:0; display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:calc(8px*var(--d,1)) calc(14px*var(--d,1)); } .cm-facts dt { color:var(--tx2); font-size:calc(12px*var(--fs,1)); } .cm-facts dd { margin:0; font-variant-numeric:tabular-nums; font-weight:600; overflow-wrap:anywhere; } .cm-facts .wide { grid-column:1/-1; } .cm-facts .wide dd { font-weight:400; line-height:1.5; }
.cm-pic { display:block; max-width:100%; max-height:520px; margin:0 auto; } .cm-pic-box { background:var(--bg0); min-height:80px; text-align:center; } .cm-cap { color:var(--tx2); font-size:calc(12px*var(--fs,1)); line-height:1.5; margin:0; }

/* the frozen chart */
.cm-chart { position:relative; height:360px; background:var(--bg0); } .cm-chart .host { position:absolute; inset:0; }
.cm-chart.short { height:270px; }
.cm-ohlc { padding:calc(6px*var(--d,1)) calc(11px*var(--d,1)) 0; font-size:calc(11.5px*var(--fs,1)); color:var(--tx1); font-variant-numeric:tabular-nums; }
.cm-ctools { display:flex; gap:calc(5px*var(--d,1)); flex-wrap:wrap; align-items:center; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); border-top:1px solid var(--bg4); }
.cm-ctools [aria-pressed="true"] { border-color:var(--accent); color:var(--ink); } .cm-ctools [aria-pressed="false"] { text-decoration:line-through; border-style:dashed; }
.cm-ctools details { font-size:calc(12px*var(--fs,1)); color:var(--tx1); } .cm-ctools summary { cursor:pointer; color:var(--accent-text); padding:calc(4px*var(--d,1)); }

/* comments */
.cm-com { display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); padding:calc(11px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); min-width:0; } .cm-com.r { border-bottom:none; border-left:2px solid var(--bg5); margin-left:16px; padding:calc(8px*var(--d,1)) 0 calc(8px*var(--d,1)) calc(12px*var(--d,1)); } .cm-com.r2 { margin-left:32px; } .cm-com.r3 { margin-left:48px; }
.cm-com.ok { background:color-mix(in srgb, var(--good) 7%, transparent); border-radius:8px; padding-left:10px; padding-right:10px; } .cm-com .ft { display:flex; gap:2px; flex-wrap:wrap; margin-left:-8px; }
.cm-com .gone { color:var(--tx2); font-style:italic; }
.cm-write { display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); } .cm-write textarea { min-height:74px; resize:vertical; line-height:1.5; }
.cm-sug { position:relative; } .cm-sug ul { position:absolute; z-index:5; left:0; bottom:100%; margin:0 0 4px; padding:calc(4px*var(--d,1)); list-style:none; background:var(--bg3); border:1px solid var(--bg7); border-radius:9px; min-width:200px; box-shadow:0 8px 24px rgba(0,0,0,.5); } .cm-sug li button { width:100%; text-align:left; background:none; border:none; color:var(--tx0); font:inherit; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border-radius:6px; cursor:pointer; } .cm-sug li button:hover, .cm-sug li button:focus { background:var(--bg5); }

/* forms */
.cm-form { display:flex; flex-direction:column; gap:calc(13px*var(--d,1)); } .cm-form label.f, .jr-dlg .cm-form label.f { margin:0; } .cm-form textarea { resize:vertical; line-height:1.5; min-height:62px; } .cm-form textarea.big { min-height:150px; }
.cm-types { display:flex; flex-wrap:wrap; gap:calc(6px*var(--d,1)); } .cm-types button { border:1px solid var(--bg6); background:var(--bg2); color:var(--tx1); border-radius:9px; padding:calc(7px*var(--d,1)) calc(12px*var(--d,1)); font:inherit; cursor:pointer; } .cm-types button[aria-pressed="true"] { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); }
.cm-pick { display:flex; flex-direction:column; gap:1px; max-height:260px; overflow:auto; border:1px solid var(--bg5); border-radius:9px; padding:calc(4px*var(--d,1)); } .cm-pick label, .cm-tick { display:flex; gap:calc(9px*var(--d,1)); align-items:flex-start; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border-radius:7px; line-height:1.45; cursor:pointer; color:var(--tx0); } .cm-pick label:hover { background:var(--bg3); } .cm-pick input, .cm-tick input { margin-top:3px; flex:none; } .cm-pick small, .cm-tick small { display:block; color:var(--tx2); }
.cm-help { color:var(--tx2); font-size:calc(12px*var(--fs,1)); line-height:1.5; margin:0; }
.cm-tools { display:flex; gap:calc(4px*var(--d,1)); flex-wrap:wrap; } .cm-tools button { border:1px solid var(--bg6); background:var(--bg2); color:var(--tx1); border-radius:6px; min-width:30px; padding:calc(4px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }

/* people, groups, messages */
.cm-list { display:flex; flex-direction:column; } .cm-person { display:flex; gap:calc(10px*var(--d,1)); align-items:center; padding:calc(9px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); } .cm-person .grow { flex:1; min-width:0; }
.cm-cover { height:130px; border-radius:12px; background:var(--bg3); overflow:hidden; } .cm-cover img { width:100%; height:100%; object-fit:cover; }
.cm-head { display:flex; gap:calc(14px*var(--d,1)); align-items:flex-start; flex-wrap:wrap; } .cm-head .grow { flex:1; min-width:200px; } .cm-head h2 { font-size:calc(21px*var(--fs,1)); }
.cm-tabs { display:flex; gap:2px; border-bottom:1px solid var(--bg5); overflow-x:auto; scrollbar-width:thin; } .cm-tabs button { background:none; border:none; border-bottom:2px solid transparent; color:var(--tx2); padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)); font:inherit; cursor:pointer; white-space:nowrap; } .cm-tabs button[aria-pressed="true"], .cm-tabs button[aria-current="page"] { color:var(--ink); border-bottom-color:var(--accent); }
.cm-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(250px, 1fr)); gap:calc(12px*var(--d,1)); }
.cm-msgs { display:grid; grid-template-columns:270px minmax(0, 1fr); gap:0; border:1px solid var(--bg5); border-radius:12px; overflow:hidden; height:calc(100vh - 170px); min-height:380px; width:100%; max-width:1080px !important; } .cm-msgs > .l { border-right:1px solid var(--bg5); overflow:auto; padding:calc(6px*var(--d,1)); } .cm-msgs > .r { display:flex; flex-direction:column; min-width:0; }
.cm-talk { flex:1; overflow:auto; padding:calc(14px*var(--d,1)); display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); } .cm-msg { max-width:78%; background:var(--bg3); border-radius:12px 12px 12px 3px; padding:calc(8px*var(--d,1)) calc(11px*var(--d,1)); line-height:1.5; overflow-wrap:anywhere; } .cm-msg.me { align-self:flex-end; background:var(--accent-tint); border-radius:12px 12px 3px 12px; } .cm-msg .meta { color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); display:flex; gap:calc(8px*var(--d,1)); } .cm-msg p { margin:0 0 4px; }
.cm-conv { display:flex; gap:calc(9px*var(--d,1)); align-items:center; width:100%; text-align:left; background:none; border:none; color:inherit; font:inherit; padding:calc(9px*var(--d,1)) calc(8px*var(--d,1)); border-radius:8px; cursor:pointer; } .cm-conv:hover, .cm-conv[aria-current="true"] { background:var(--bg3); } .cm-conv .grow { flex:1; min-width:0; } .cm-conv .last { color:var(--tx2); font-size:calc(12px*var(--fs,1)); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block; }
.cm-room .cm-post { padding:calc(10px*var(--d,1)) calc(11px*var(--d,1)); } .cm-roombar { position:absolute; left:50%; top:54px; transform:translateX(-50%); z-index:6; background:var(--accent-tint); border:1px solid var(--accent-line); border-radius:9px; padding:calc(5px*var(--d,1)) calc(10px*var(--d,1)); font-size:calc(12px*var(--fs,1)); color:var(--tx0); display:flex; gap:calc(8px*var(--d,1)); align-items:center; max-width:calc(100% - 100px); } .cm-roombar[hidden] { display:none; }

/* the sidebar */
.cm-q { padding:0 calc(10px*var(--d,1)) calc(8px*var(--d,1)); } .cm .cm-tabs { padding:0 calc(6px*var(--d,1)); } .cm .cm-tabs button { padding:calc(8px*var(--d,1)) calc(7px*var(--d,1)); font-size:calc(12.5px*var(--fs,1)); } .cm .ch-body { gap:0; padding:calc(4px*var(--d,1)) calc(12px*var(--d,1)) calc(12px*var(--d,1)); } .cm .ch-body > .jr-card, .cm .ch-body > .cm-state { margin:8px 0; }
@media (max-width: 1080px) { .cm-cols { grid-template-columns:minmax(0, 720px); } .cm-side { position:static; } .cm-cols.feed .cm-side { display:none; } }
@media (max-width: 760px) {
  .cm-ws .jr-ws-nav { width:auto; } .cm-ws .jr-ws-nav hr { display:none; } .cm-post { padding:calc(12px*var(--d,1)); } .cm-chart { height:290px; }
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
