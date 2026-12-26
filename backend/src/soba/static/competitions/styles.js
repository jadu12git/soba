// Leaderboards & Competitions styles. Cards, tables, forms, meters and the account bar are the
// journal's and the challenges'; this adds standings, badges, the match view and the rating line.
// Calm on purpose: no flashing, no countdown colours, no animated ranks.

import { injectChallengesCss } from "../challenges/styles.js";

const CSS = `
.cp-ws { z-index:56; }
.cp-ws button:focus-visible, .cp button:focus-visible { outline:2px solid #ff7a1a; outline-offset:2px; }
.cp-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:10px; }
.cp-stat { background:#161a21; border:1px solid #262b36; border-radius:10px; padding:9px 11px; display:flex; flex-direction:column; gap:2px; min-width:0; }
.cp-stat span { color:#9aa3b2; font-size:12px; } .cp-stat b { font-size:18px; font-variant-numeric:tabular-nums; } .cp-stat small { color:#9aa3b2; line-height:1.4; }
.cp-ws .col { display:flex; flex-direction:column; gap:12px; min-width:0; } .ch.cp .cp-stats { grid-template-columns:repeat(auto-fit, minmax(88px, 1fr)); }
.cp-av { display:inline-flex; width:26px; height:26px; flex:none; border-radius:8px; background:#2a1c12; border:1px solid #5a3a22; align-items:center; justify-content:center; vertical-align:middle; }
.cp-av svg { width:17px; height:17px; stroke:#ff9d57; fill:none; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.cp-av.big { width:56px; height:56px; border-radius:14px; } .cp-av.big svg { width:36px; height:36px; }
.cp-name { display:inline-flex; gap:8px; align-items:center; min-width:0; } .cp-name .ch-link { overflow-wrap:anywhere; }
.cp-div { display:inline-flex; gap:5px; align-items:center; font-weight:600; white-space:nowrap; }
.cp-table td, .cp-table th { white-space:nowrap; } .cp-table td.wrap { white-space:normal; min-width:180px; }
.cp-table tr.me td { background:rgba(255,122,26,.13); } .cp-table tr.me td:first-child { box-shadow:inset 3px 0 0 #ff7a1a; }
.cp-table .rank { font-weight:700; font-variant-numeric:tabular-nums; }
.cp-mv { color:#aab2bf; font-size:12px; white-space:nowrap; } .cp-mv.up { color:#8fd3b6; } .cp-mv.down { color:#ffb1ac; }
.cp-prov { display:inline-flex; gap:6px; align-items:center; border:1px dashed #8a6a3a; color:#ffd58a; border-radius:12px; padding:1px 9px; font-size:12px; font-weight:600; }
.cp-prov.final { border:1px solid #3d6b59; color:#8fd3b6; }
.cp-page { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.cp-parts { display:flex; flex-direction:column; gap:9px; } .cp-part { display:flex; flex-direction:column; gap:3px; }
.cp-part .top { display:flex; gap:8px; align-items:baseline; } .cp-part .top b { flex:1; } .cp-part .v { font-variant-numeric:tabular-nums; font-weight:600; }
.cp-big { font-size:30px; font-weight:700; font-variant-numeric:tabular-nums; line-height:1.1; } .cp-ws .cp-big small, .cp .cp-big small { font-size:13px; color:#9aa3b2; font-weight:500; }
.cp-vs { display:grid; grid-template-columns:1fr auto 1fr; gap:14px; align-items:stretch; }
.cp-vs .side { border:1px solid #262b36; border-radius:12px; background:#161a21; padding:14px; display:flex; flex-direction:column; gap:7px; min-width:0; } .cp-vs .side.me { border-color:#7c4a22; }
.cp-vs .mid { align-self:center; color:#9aa3b2; font-weight:700; }
.cp-path { list-style:none; margin:0; padding:0; display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:10px; }
.cp-path > li { border:1px solid #262b36; border-radius:10px; padding:10px 12px; background:#161a21; display:flex; flex-direction:column; gap:5px; } .cp-path > li.next { border-color:#ff7a1a; } .cp-path .n { color:#aab2bf; font-size:12px; font-weight:600; } .cp-path li.done .n { color:#8fd3b6; }
.cp-line svg { display:block; width:100%; background:#12151b; border:1px solid #262b36; border-radius:8px; } .cp-line text { fill:#aab2bf; font-size:11px; }
.cp-assist { border:1px solid #5a3a22; background:#1a1511; border-radius:10px; padding:11px 13px; display:flex; flex-direction:column; gap:7px; } .cp-assist h3 { margin:0; font-size:13px; color:#ffcfa8; }
.cp-assist p { color:#e3dcd5; }
.cp-note { display:flex; gap:10px; padding:9px 0; border-top:1px solid #262b36; } .cp-note:first-child { border-top:none; } .cp-note .b { flex:1; min-width:0; } .cp-note.new b::before { content:"New: "; color:#ffb27a; }
.cp-avs { display:flex; flex-wrap:wrap; gap:8px; border:none; padding:0; margin:0; } .cp-avs label { cursor:pointer; display:flex; flex-direction:column; align-items:center; gap:3px; font-size:11.5px; color:#c9ced6; padding:5px; border-radius:10px; border:1px solid transparent; }
.cp-avs input { position:absolute; opacity:0; } .cp-avs label:has(input:checked) { border-color:#ff7a1a; background:rgba(255,122,26,.12); } .cp-avs label:has(input:focus-visible) { outline:2px solid #ff7a1a; }
.cp-code { font-family:ui-monospace, Menlo, monospace; font-size:20px; letter-spacing:.14em; font-weight:700; }
.cp-dot { position:absolute; top:4px; right:4px; min-width:8px; height:8px; border-radius:8px; background:#ff7a1a; border:2px solid #0f1115; }
.cp-dlg-list { display:grid; grid-template-columns:auto 1fr; gap:7px 14px; margin:8px 0; line-height:1.5; } .cp-dlg-list dt { color:#ffb27a; font-weight:600; } .cp-dlg-list dd { margin:0; }
.ch-bar.quiet { background:#161a21; border-bottom-color:#5a3a22; }
.cp-tabs { display:flex; gap:6px; flex-wrap:wrap; }
.cp-tabs button[aria-pressed="true"], .cp-tabs button[aria-current="true"] { border-color:#ff7a1a; background:rgba(255,122,26,.16); color:#fff; }
.cp-boards { display:grid; grid-template-columns:230px 1fr; gap:16px; align-items:start; } .cp-boards nav { display:flex; flex-direction:column; gap:4px; } .cp-boards nav h3 { margin:8px 0 2px; font-size:12px; color:#9aa3b2; }
.cp-boards nav button { text-align:left; background:none; border:1px solid transparent; border-radius:8px; color:#c9ced6; font:inherit; padding:6px 9px; cursor:pointer; display:flex; gap:8px; } .cp-boards nav button span { margin-left:auto; color:#9aa3b2; }
.cp-boards nav button:hover { background:#1b1f27; } .cp-boards nav button[aria-current="true"] { background:rgba(255,122,26,.16); border-color:#ff7a1a; color:#fff; }
.cp-boards .main { min-width:0; display:flex; flex-direction:column; gap:10px; } .cp-boards select.one { display:none; }
@media (max-width: 760px) {
  .cp-boards { grid-template-columns:1fr; } .cp-boards nav { display:none; } .cp-boards select.one { display:block; padding:9px; border-radius:8px; border:1px solid #2e3442; color:#e6e8eb; font:inherit; width:100%; }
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
