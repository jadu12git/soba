// Leaderboards & Competitions styles. Cards, tables, forms, meters and the account bar are the
// journal's and the challenges'; this adds standings, badges, the match view and the rating line.
// Calm on purpose: no flashing, no countdown colours, no animated ranks.

import { injectChallengesCss } from "../challenges/styles.js";

const CSS = `
.cp-ws { z-index:56; }
.cp-ws button:focus-visible, .cp button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.cp-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:calc(10px*var(--d,1)); }
.cp-stat { background:var(--bg2); border:1px solid var(--bg5); border-radius:10px; padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)); display:flex; flex-direction:column; gap:2px; min-width:0; }
.cp-stat span { color:var(--tx2); font-size:calc(12px*var(--fs,1)); } .cp-stat b { font-size:calc(18px*var(--fs,1)); font-variant-numeric:tabular-nums; } .cp-stat small { color:var(--tx2); line-height:1.4; }
.cp-ws .col { display:flex; flex-direction:column; gap:calc(12px*var(--d,1)); min-width:0; } .ch.cp .cp-stats { grid-template-columns:repeat(auto-fit, minmax(88px, 1fr)); }
.cp-av { display:inline-flex; width:26px; height:26px; flex:none; border-radius:8px; background:var(--accent-tint); border:1px solid var(--accent-line); align-items:center; justify-content:center; vertical-align:middle; }
.cp-av svg { width:17px; height:17px; stroke:var(--accent-text); fill:none; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.cp-av.big { width:56px; height:56px; border-radius:14px; } .cp-av.big svg { width:36px; height:36px; }
.cp-name { display:inline-flex; gap:calc(8px*var(--d,1)); align-items:center; min-width:0; } .cp-name .ch-link { overflow-wrap:anywhere; }
.cp-div { display:inline-flex; gap:calc(5px*var(--d,1)); align-items:center; font-weight:600; white-space:nowrap; }
.cp-table td, .cp-table th { white-space:nowrap; } .cp-table td.wrap { white-space:normal; min-width:180px; }
.cp-table tr.me td { background:color-mix(in srgb, var(--accent) 13%, transparent); } .cp-table tr.me td:first-child { box-shadow:inset 3px 0 0 var(--accent); }
.cp-table .rank { font-weight:700; font-variant-numeric:tabular-nums; }
.cp-mv { color:var(--tx2); font-size:calc(12px*var(--fs,1)); white-space:nowrap; } .cp-mv.up { color:var(--good-text); } .cp-mv.down { color:var(--bad-text); }
.cp-prov { display:inline-flex; gap:calc(6px*var(--d,1)); align-items:center; border:1px dashed var(--warn-tint); color:var(--warn-text); border-radius:12px; padding:1px calc(9px*var(--d,1)); font-size:calc(12px*var(--fs,1)); font-weight:600; }
.cp-prov.final { border:1px solid var(--good-tint); color:var(--good-text); }
.cp-page { display:flex; gap:calc(8px*var(--d,1)); align-items:center; flex-wrap:wrap; }
.cp-parts { display:flex; flex-direction:column; gap:calc(9px*var(--d,1)); } .cp-part { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); }
.cp-part .top { display:flex; gap:calc(8px*var(--d,1)); align-items:baseline; } .cp-part .top b { flex:1; } .cp-part .v { font-variant-numeric:tabular-nums; font-weight:600; }
.cp-big { font-size:calc(30px*var(--fs,1)); font-weight:700; font-variant-numeric:tabular-nums; line-height:1.1; } .cp-ws .cp-big small, .cp .cp-big small { font-size:calc(13px*var(--fs,1)); color:var(--tx2); font-weight:500; }
.cp-vs { display:grid; grid-template-columns:1fr auto 1fr; gap:calc(14px*var(--d,1)); align-items:stretch; }
.cp-vs .side { border:1px solid var(--bg5); border-radius:12px; background:var(--bg2); padding:calc(14px*var(--d,1)); display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); min-width:0; } .cp-vs .side.me { border-color:var(--accent-line); }
.cp-vs .mid { align-self:center; color:var(--tx2); font-weight:700; }
.cp-path { list-style:none; margin:0; padding:0; display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:calc(10px*var(--d,1)); }
.cp-path > li { border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); background:var(--bg2); display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); } .cp-path > li.next { border-color:var(--accent); } .cp-path .n { color:var(--tx2); font-size:calc(12px*var(--fs,1)); font-weight:600; } .cp-path li.done .n { color:var(--good-text); }
.cp-line svg { display:block; width:100%; background:var(--bg1); border:1px solid var(--bg5); border-radius:8px; } .cp-line text { fill:var(--tx2); font-size:calc(11px*var(--fs,1)); }
.cp-assist { border:1px solid var(--accent-line); background:var(--accent-tint); border-radius:10px; padding:calc(11px*var(--d,1)) calc(13px*var(--d,1)); display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); } .cp-assist h3 { margin:0; font-size:calc(13px*var(--fs,1)); color:var(--accent-text); }
.cp-assist p { color:var(--tx0); }
.cp-note { display:flex; gap:calc(10px*var(--d,1)); padding:calc(9px*var(--d,1)) 0; border-top:1px solid var(--bg5); } .cp-note:first-child { border-top:none; } .cp-note .b { flex:1; min-width:0; } .cp-note.new b::before { content:"New: "; color:var(--accent-text); }
.cp-avs { display:flex; flex-wrap:wrap; gap:calc(8px*var(--d,1)); border:none; padding:0; margin:0; } .cp-avs label { cursor:pointer; display:flex; flex-direction:column; align-items:center; gap:calc(3px*var(--d,1)); font-size:calc(11.5px*var(--fs,1)); color:var(--tx1); padding:calc(5px*var(--d,1)); border-radius:10px; border:1px solid transparent; }
.cp-avs input { position:absolute; opacity:0; } .cp-avs label:has(input:checked) { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 12%, transparent); } .cp-avs label:has(input:focus-visible) { outline:2px solid var(--accent); }
.cp-code { font-family:ui-monospace, Menlo, monospace; font-size:calc(20px*var(--fs,1)); letter-spacing:.14em; font-weight:700; }
.cp-dot { position:absolute; top:4px; right:4px; min-width:8px; height:8px; border-radius:8px; background:var(--accent); border:2px solid var(--bg0); }
.cp-dlg-list { display:grid; grid-template-columns:auto 1fr; gap:calc(7px*var(--d,1)) calc(14px*var(--d,1)); margin:8px 0; line-height:1.5; } .cp-dlg-list dt { color:var(--accent-text); font-weight:600; } .cp-dlg-list dd { margin:0; }
.ch-bar.quiet { background:var(--bg2); border-bottom-color:var(--accent-line); }
.cp-tabs { display:flex; gap:calc(6px*var(--d,1)); flex-wrap:wrap; }
.cp-tabs button[aria-pressed="true"], .cp-tabs button[aria-current="true"] { border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); color:var(--ink); }
.cp-boards { display:grid; grid-template-columns:230px 1fr; gap:calc(16px*var(--d,1)); align-items:start; } .cp-boards nav { display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); } .cp-boards nav h3 { margin:8px 0 2px; font-size:calc(12px*var(--fs,1)); color:var(--tx2); }
.cp-boards nav button { text-align:left; background:none; border:1px solid transparent; border-radius:8px; color:var(--tx1); font:inherit; padding:calc(6px*var(--d,1)) calc(9px*var(--d,1)); cursor:pointer; display:flex; gap:calc(8px*var(--d,1)); } .cp-boards nav button span { margin-left:auto; color:var(--tx2); }
.cp-boards nav button:hover { background:var(--bg3); } .cp-boards nav button[aria-current="true"] { background:color-mix(in srgb, var(--accent) 16%, transparent); border-color:var(--accent); color:var(--ink); }
.cp-boards .main { min-width:0; display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); } .cp-boards select.one { display:none; }
@media (max-width: 760px) {
  .cp-boards { grid-template-columns:1fr; } .cp-boards nav { display:none; } .cp-boards select.one { display:block; padding:calc(9px*var(--d,1)); border-radius:8px; border:1px solid var(--bg6); color:var(--tx0); font:inherit; width:100%; }
  .cp-ws h2.grow { flex:1 1 100%; }
  .cp-vs { grid-template-columns:1fr; } .cp-vs .mid { justify-self:center; }
  .cp-table .opt { display:none; } .cp-dlg-list { grid-template-columns:1fr; gap:2px; } .cp-dlg-list dd { margin-bottom:8px; }
  .cp-ws .jr-ws-nav button { min-height:44px; }
}
@media (pointer: coarse) {
  .cp-ws button:not(.ch-link), .cp-ws select, .cp-ws input:not([type="checkbox"]):not([type="radio"]) { min-height:44px; }
}
.cp-table th.part { white-space:normal; max-width:96px; }
.cp-ws main.jr-ws-content:focus, .cp-ws main.jr-ws-content:focus-visible { outline:none; }
`;

/** A podium: the icon under the challenges' trophy. */
export const PODIUM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 20V10h6v10M3 20v-6h6M15 20v-8h6v8M2.5 20h19"/><path d="m12 3 .9 1.8 2 .3-1.45 1.4.35 2L12 7.55 10.2 8.5l.35-2L9.1 5.1l2-.3Z"/></svg>';

const AV = {
  wave: '<path d="M3 13c2.5-5 5-5 7 0s5 5 8-1l3-3"/>', peak: '<path d="m3 19 6-11 4 7 2.5-4L21 19Z"/>', comet: '<circle cx="16" cy="8" r="3.5"/><path d="M13 10.5 4 20M12 6 5 10M18 12l-4 7"/>',
  leaf: '<path d="M5 19C4 9 10 4 20 4c0 10-5 16-15 15Zm0 0 8-8"/>', anchor: '<circle cx="12" cy="5.5" r="2"/><path d="M12 7.5V20M5 13c0 4 3 7 7 7s7-3 7-7M9 11h6"/>', bolt: '<path d="M13 3 5 14h6l-1 7 8-11h-6Z"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>', lantern: '<path d="M8 8h8l1 9H7Zm1.5 0V6a2.5 2.5 0 0 1 5 0v2M7 20h10M12 11v3"/>', prism: '<path d="M12 4 3.5 19h17ZM12 4v15"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6Z"/>', orbit: '<circle cx="12" cy="12" r="2.5"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-30 12 12)"/>', kite: '<path d="M12 3 5.5 10 12 18l6.5-8ZM12 3v15M5.5 10h13M12 18c0 2 2 1.5 2 3"/>',
};
export const avatarHtml = (id, big = false) => `<span class="cp-av${big ? " big" : ""}" aria-hidden="true"><svg viewBox="0 0 24 24">${AV[id] ?? AV.wave}</svg></span>`;

export function injectCompetitionsCss() {
  injectChallengesCss();
  if (document.getElementById("cp-css")) return;
  const s = document.createElement("style");
  s.id = "cp-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
