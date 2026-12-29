// Trading Challenges styles. Cards, buttons, tables and dialogs are the journal's
// (static/journal/styles.js); this adds the risk dashboard, the account indicator, the challenge
// cards, the builder and the threshold chart. Calm on purpose: no flashing, no countdowns.

import { injectJournalCss } from "../journal/styles.js";

const CSS = `
.ch-ws { position:fixed; inset:0; z-index:56; background:var(--bg0); color:var(--tx0); display:flex; flex-direction:column; font-size:calc(13px*var(--fs,1)); }
.ch-ws[hidden] { display:none; }
.ch-ws button:focus-visible, .ch button:focus-visible, .ch-bar button:focus-visible, .ch-bar select:focus-visible, .ch-ws [tabindex]:focus-visible, .ch-ws summary:focus-visible, .ch summary:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.ch-ws select, .ch select { background:var(--bg1); }
.ch-ws h1 svg { width:18px; height:18px; stroke:var(--accent); fill:none; stroke-width:1.7; vertical-align:-3px; margin-right:6px; }
.ch-ws h2 { margin:0; font-size:calc(18px*var(--fs,1)); } .ch-ws h3.sec { margin:8px 0 0; font-size:calc(14px*var(--fs,1)); }
.ch-ws p { margin:0; line-height:1.5; } .ch-ws .jr-card h3 { color:var(--tx2); }
.ch-ws .jr-ws-content > * { max-width:1240px; }
.ch-row { display:flex; align-items:center; gap:calc(8px*var(--d,1)); flex-wrap:wrap; } .ch-row .grow, .ch .grow, .ch-bar .grow, .ch-eq-tools .grow { flex:1; min-width:0; }
.ch-btns { display:flex; gap:calc(6px*var(--d,1)); flex-wrap:wrap; align-items:center; }
.ch-link { background:none; border:none; padding:0; color:var(--accent-text); font:inherit; cursor:pointer; text-decoration:underline; text-underline-offset:2px; text-align:left; }
.ch-link:hover { color:var(--ink); }
.ch-st { display:inline-flex; gap:calc(5px*var(--d,1)); align-items:center; font-weight:600; white-space:nowrap; }
.ch-st.good { color:var(--good-text); } .ch-st.warn { color:var(--warn-text); } .ch-st.bad { color:var(--bad-text); } .ch-st.info { color:var(--tx2); }

.ch .sr, .ch-ws .sr, .ch-bar .sr, .ch-tk .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.ch-ws .jr-card ul:not(.ch-obj):not(.jr-list), .jr-dlg ul { margin:4px 0; padding-left:18px; line-height:1.55; }

/* challenge cards */
.ch-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:calc(12px*var(--d,1)); }
.ch-card { background:var(--bg3); border:1px solid var(--bg5); border-radius:12px; padding:calc(14px*var(--d,1)); display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); min-width:0; }
.ch-card h4 { margin:0; font-size:calc(15px*var(--fs,1)); } .ch-card .sum { color:var(--tx2); }
.ch-card dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:calc(3px*var(--d,1)) calc(10px*var(--d,1)); font-size:calc(12px*var(--fs,1)); }
.ch-card dt { color:var(--tx3); } .ch-card dd { margin:0; }
.ch-card ul { margin:0; padding-left:16px; font-size:calc(12px*var(--fs,1)); line-height:1.5; }
.ch-card .foot { margin-top:auto; display:flex; gap:calc(8px*var(--d,1)); align-items:center; padding-top:calc(4px*var(--d,1)); }
.ch-tag { display:inline-flex; padding:1px calc(8px*var(--d,1)); border-radius:10px; background:var(--bg4); color:var(--tx1); font-size:calc(11.5px*var(--fs,1)); white-space:nowrap; }
.ch-tag.lv { border:1px solid var(--bg7); background:transparent; }
.ch-filters { display:flex; flex-wrap:wrap; gap:calc(8px*var(--d,1)); align-items:end; }
.ch-filters label { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); }
.ch-filters input, .ch-filters select { background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; min-width:120px; }
.ch-filters .q { min-width:220px; flex:1; }

/* rules */
.ch-rules { display:grid; grid-template-columns:repeat(auto-fill, minmax(330px, 1fr)); gap:calc(10px*var(--d,1)); }
.ch-rule { background:var(--bg2); border:1px solid var(--bg5); border-left:3px solid var(--tx4); border-radius:0 10px 10px 0; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); display:flex; flex-direction:column; gap:calc(6px*var(--d,1)); }
.ch-rule.critical { border-left-color:var(--pink); } .ch-rule.restriction { border-left-color:var(--accent-text); }
.ch-rule h4 { margin:0; font-size:calc(13.5px*var(--fs,1)); display:flex; gap:calc(8px*var(--d,1)); align-items:center; flex-wrap:wrap; }
.ch-rule .cons { color:var(--accent-text); } .ch-rule.critical .cons { color:var(--bad-text); }
.ch-rule details > summary { cursor:pointer; color:var(--accent-text); }
.ch-rule details p { margin:6px 0; color:var(--tx1); }
.ch-facts { margin:0; display:grid; grid-template-columns:auto 1fr; gap:calc(3px*var(--d,1)) calc(12px*var(--d,1)); } .ch-facts dt { color:var(--tx3); } .ch-facts dd { margin:0; font-variant-numeric:tabular-nums; }
.ch-obj { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(7px*var(--d,1)); }
.ch-obj li { display:flex; gap:calc(8px*var(--d,1)); } .ch-obj .m { flex:none; width:16px; color:var(--tx3); } .ch-obj li.met .m { color:var(--good-text); }
.ch-obj .b { flex:1; min-width:0; }

/* live dashboard */
.ch { display:flex; flex-direction:column; min-height:0; height:100%; color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.ch-head { display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:calc(10px*var(--d,1)) calc(10px*var(--d,1)) calc(6px*var(--d,1)); } .ch-head h2 { margin:0; font-size:calc(14px*var(--fs,1)); flex:1; }
.ch-body { flex:1; min-height:0; overflow:auto; padding:calc(10px*var(--d,1)); display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); }
.ch-status { border:1px solid var(--bg6); background:var(--bg2); border-radius:10px; padding:calc(9px*var(--d,1)) calc(11px*var(--d,1)); display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); }
.ch-status.warn { border-color:color-mix(in srgb, var(--warn) 60%, transparent); } .ch-status.bad { border-color:color-mix(in srgb, var(--bad-text) 70%, transparent); }
.ch-kv { margin:0; display:grid; grid-template-columns:1fr auto; gap:calc(4px*var(--d,1)) calc(10px*var(--d,1)); font-variant-numeric:tabular-nums; }
.ch-kv dt { color:var(--tx2); } .ch-kv dd { margin:0; text-align:right; font-weight:600; }
.ch-kv .up { color:var(--good-text); } .ch-kv .down { color:var(--bad-text); }
.ch-limit { display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); padding:calc(8px*var(--d,1)) 0; border-top:1px solid var(--bg5); } .ch-limit:first-of-type { border-top:none; padding-top:0; }
.ch-limit .top { display:flex; gap:calc(8px*var(--d,1)); align-items:baseline; } .ch-limit .top b { flex:1; }
.ch-limit .left { font-size:calc(16px*var(--fs,1)); font-weight:700; font-variant-numeric:tabular-nums; }
.ch-meter { height:7px; border-radius:4px; background:var(--bg5); overflow:hidden; } .ch-meter > i { display:block; height:100%; background:var(--tx3); border-radius:4px; }
.ch-meter.warn > i { background:var(--warn-text); } .ch-meter.bad > i { background:var(--bad); } .ch-meter.good > i { background:var(--good); } .ch-meter.brand > i { background:var(--accent); }
.ch-events { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); }
.ch-events li { display:grid; grid-template-columns:18px 1fr auto; gap:calc(6px*var(--d,1)); } .ch-events .t { color:var(--tx3); font-size:calc(11.5px*var(--fs,1)); white-space:nowrap; } .ch-events .d { color:var(--tx2); font-size:calc(11.5px*var(--fs,1)); }
.ch-events .warn .i { color:var(--warn-text); } .ch-events .bad .i { color:var(--bad-text); } .ch-events .good .i { color:var(--good-text); }
.ch-tl { max-height:460px; overflow:auto; border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)); }
.ch-tl button.ch-link { font-size:calc(11.5px*var(--fs,1)); }

/* the account indicator above the chart */
.ch-bar { display:flex; align-items:center; gap:calc(10px*var(--d,1)); flex-wrap:wrap; padding:calc(5px*var(--d,1)) calc(12px*var(--d,1)); background:var(--accent-tint); border-bottom:2px solid var(--accent); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
.ch-bar[hidden] { display:none; }
.ch-bar .ti { font-weight:700; display:flex; gap:calc(7px*var(--d,1)); align-items:center; } .ch-bar svg { width:17px; height:17px; stroke:var(--accent-text); fill:none; stroke-width:1.7; flex:none; }
.ch-bar .num { font-variant-numeric:tabular-nums; } .ch-bar .bt { display:flex; gap:calc(6px*var(--d,1)); flex-wrap:wrap; }
.ch-bar label { display:flex; gap:calc(5px*var(--d,1)); align-items:center; } .ch-bar select { padding:calc(3px*var(--d,1)) calc(6px*var(--d,1)); font-size:calc(12px*var(--fs,1)); }

/* threshold chart */
.ch-eq-tools { display:flex; gap:calc(5px*var(--d,1)); flex-wrap:wrap; align-items:center; margin-bottom:6px; }
.ch-key { display:inline-flex; gap:calc(6px*var(--d,1)); align-items:center; background:transparent; border:1px solid var(--bg6); border-radius:14px; padding:calc(3px*var(--d,1)) calc(10px*var(--d,1)); color:var(--tx1); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.ch-key[aria-pressed="false"] { opacity:.6; text-decoration:line-through; border-style:dashed; }
.ch-eq-plot { position:relative; } .ch-eq-plot > svg { display:block; background:var(--bg1); border:1px solid var(--bg5); border-radius:8px; touch-action:pan-y; }
.ch-eq-plot text { fill:var(--tx2); font-size:calc(11px*var(--fs,1)); } .ch-eq-plot .grid { stroke:var(--bg4); } .ch-eq-plot .sess { stroke:var(--bg7); stroke-dasharray:1 4; } .ch-eq-plot .cross { stroke:var(--tx1); stroke-width:1; }
.ch-eq-plot .range { stroke:var(--accent-strong); opacity:.35; stroke-width:3; }
.ch-eq-plot .breach circle { fill:var(--bg0); stroke:var(--bad-text); stroke-width:2; } .ch-eq-plot .breach path { stroke:var(--bad-text); stroke-width:2; }
.ch-eq-tip { position:absolute; pointer-events:none; background:var(--bg3); border:1px solid var(--bg7); border-radius:8px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); font-size:calc(12px*var(--fs,1)); min-width:190px; box-shadow:0 8px 24px rgba(0,0,0,.45); }
.ch-eq-tip div { display:grid; grid-template-columns:12px 1fr auto; gap:calc(6px*var(--d,1)); align-items:center; font-variant-numeric:tabular-nums; } .ch-eq-tip i { width:10px; height:3px; border-radius:2px; }
.ch-eq-table { max-height:300px; overflow:auto; margin-top:8px; border:1px solid var(--bg5); border-radius:8px; }
.ch-eq-desc { margin:6px 0 0; }
.ch-chart { height:360px; border:1px solid var(--bg5); border-radius:8px; position:relative; background:var(--bg1); }
.ch-scrub { display:flex; flex-wrap:wrap; gap:calc(8px*var(--d,1)); align-items:center; } .ch-scrub input[type=range] { flex:1; min-width:160px; accent-color:var(--accent); }

/* builder */
.ch-steps { display:flex; gap:calc(4px*var(--d,1)); flex-wrap:wrap; padding:0; margin:0; list-style:none; }
.ch-steps button { background:var(--bg2); border:1px solid var(--bg6); color:var(--tx1); border-radius:16px; padding:calc(5px*var(--d,1)) calc(11px*var(--d,1)); font:inherit; font-size:calc(12px*var(--fs,1)); cursor:pointer; }
.ch-steps button[aria-current="step"] { background:color-mix(in srgb, var(--accent) 18%, transparent); border-color:var(--accent); color:var(--ink); } .ch-steps button.err { border-color:var(--bad-text); color:var(--bad-text); }
.ch-form { display:grid; grid-template-columns:repeat(auto-fit, minmax(270px, 1fr)); gap:calc(12px*var(--d,1)); align-items:start; }
.ch-f { display:flex; flex-direction:column; gap:calc(4px*var(--d,1)); } .ch-f > label, .ch-f > .lab { color:var(--tx1); font-weight:600; font-size:calc(12.5px*var(--fs,1)); }
.ch-f .help { color:var(--tx2); font-size:calc(12px*var(--fs,1)); line-height:1.45; } .ch-f .err { color:var(--bad-text); font-size:calc(12px*var(--fs,1)); }
.ch-f input:not([type=checkbox]):not([type=radio]), .ch-f select, .ch-f textarea { background:var(--bg1); color:var(--tx0); border:1px solid var(--bg6); border-radius:7px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; width:100%; box-sizing:border-box; }
.ch-f [aria-invalid="true"] { border-color:var(--bad-text) !important; }
.ch-f .amt { display:grid; grid-template-columns:1fr 86px; gap:calc(6px*var(--d,1)); } .ch-f .eqv { color:var(--accent-text); font-size:calc(12px*var(--fs,1)); min-height:1.3em; }
.ch-check { display:flex; gap:calc(8px*var(--d,1)); align-items:flex-start; line-height:1.45; } .ch-check input { margin-top:2px; accent-color:var(--accent); flex:none; }
.ch-fs { border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); margin:0; display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); min-width:0; } .ch-fs legend { padding:0 calc(6px*var(--d,1)); font-weight:600; }
.ch-score { font-size:calc(34px*var(--fs,1)); font-weight:700; font-variant-numeric:tabular-nums; }
.ch-empty { color:var(--tx2); padding:calc(18px*var(--d,1)) calc(8px*var(--d,1)); text-align:center; line-height:1.6; }
.ch-scroll td.num,.ch-scroll td:nth-child(4){white-space:nowrap}
.ch-scroll { overflow-x:auto; }
.trd-ticket .ch-tk { border:1px solid var(--accent-line); background:var(--accent-tint); border-radius:8px; padding:calc(8px*var(--d,1)); margin:8px 0; display:flex; flex-direction:column; gap:calc(5px*var(--d,1)); font-size:calc(12px*var(--fs,1)); }
.trd-ticket .ch-tk h3 { margin:0; } .trd-ticket .ch-tk ul { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); }
.trd-ticket .ch-tk .bad { color:var(--bad-text); } .trd-ticket .ch-tk .warn { color:var(--warn-text); }
@media (max-width: 760px) {
  .ch-ws .jr-ws-nav { scrollbar-width:thin; }
  .ch-grid, .ch-rules { grid-template-columns:1fr; } .ch-chart { height:280px; }
  .ch-bar { gap:calc(6px*var(--d,1)); padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); } .ch-bar .opt { display:none; }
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
