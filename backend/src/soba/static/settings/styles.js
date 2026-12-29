export const GEAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><path d="M19.2 14.6a1.5 1.5 0 0 0 .3 1.7l.1.1a1.9 1.9 0 1 1-2.6 2.6l-.1-.1a1.5 1.5 0 0 0-2.6 1.1v.2a1.9 1.9 0 0 1-3.7 0v-.1a1.5 1.5 0 0 0-2.6-1l-.1.1a1.9 1.9 0 1 1-2.6-2.7l.1-.1a1.5 1.5 0 0 0-1.1-2.5h-.2a1.9 1.9 0 0 1 0-3.8h.1a1.5 1.5 0 0 0 1.1-2.6l-.1-.1a1.9 1.9 0 1 1 2.6-2.6l.1.1a1.5 1.5 0 0 0 2.6-1.1v-.2a1.9 1.9 0 0 1 3.7 0v.1a1.5 1.5 0 0 0 2.6 1.1l.1-.1a1.9 1.9 0 1 1 2.6 2.6l-.1.1a1.5 1.5 0 0 0 1.1 2.6h.2a1.9 1.9 0 0 1 0 3.8h-.1a1.5 1.5 0 0 0-1.4.8z"/></svg>';

const CSS = `
.st-off { display:none !important; }
.st-ws .jr-ws-nav { width:220px; }
.st-gear svg { width:20px; height:20px; display:block; fill:none; stroke:var(--accent-fg); stroke-width:1.6; stroke-linejoin:round; }
.st-ws .st-top { display:flex; align-items:center; gap:calc(10px*var(--d,1)); flex-wrap:wrap; }
.st-find { position:relative; flex:1 1 260px; max-width:460px; }
.st-find input { width:100%; }
.st-ws h4.grp { margin:calc(10px*var(--d,1)) calc(8px*var(--d,1)) calc(3px*var(--d,1)); font-size:calc(11px*var(--fs,1)); font-weight:600; color:var(--tx3); }
.st-state { font-size:calc(12px*var(--fs,1)); color:var(--tx3); white-space:nowrap; } .st-state.warn { color:var(--warn-fg); }
.st-sec { background:var(--bg2); border:1px solid var(--bg5); border-radius:12px; padding:calc(4px*var(--d,1)) calc(16px*var(--d,1)); max-width:860px; margin:0; flex:none; }
.st-sec > h3 { margin:calc(12px*var(--d,1)) 0 calc(4px*var(--d,1)); font-size:calc(13.5px*var(--fs,1)); color:var(--tx0); }
.st-sec > p { color:var(--tx2); margin:0 0 calc(10px*var(--d,1)); }
.st-sec.pad { padding-bottom:calc(14px*var(--d,1)); }
.st-row { display:flex; gap:calc(18px*var(--d,1)); align-items:center; justify-content:space-between; padding:calc(11px*var(--d,1)) 0; border-top:1px solid var(--bg4); border-radius:4px; }
.st-row:first-of-type { border-top:0; }
.st-row .st-txt { flex:1 1 280px; min-width:0; } .st-row .st-c { flex:0 1 auto; display:flex; align-items:center; gap:calc(8px*var(--d,1)); max-width:60%; justify-content:flex-end; }
.st-l { font-weight:600; display:flex; gap:calc(8px*var(--d,1)); align-items:center; flex-wrap:wrap; } .st-d { color:var(--tx2); font-size:calc(12px*var(--fs,1)); line-height:1.45; margin-top:2px; }
.st-e { font-size:calc(12px*var(--fs,1)); } .st-e.bad { color:var(--bad-text); } .st-e.hint { color:var(--tx2); }
.st-tag { font-weight:400; font-size:calc(11px*var(--fs,1)); color:var(--tx2); background:var(--bg4); border-radius:9px; padding:1px calc(7px*var(--d,1)); white-space:nowrap; }
.st-row.compact { padding:calc(7px*var(--d,1)) 0; gap:calc(10px*var(--d,1)); flex-wrap:wrap; } .st-row.compact .st-txt { flex:1 1 130px; } .st-row.compact .st-d { display:none; } .st-row.compact .st-c { max-width:100%; } .st-row.compact .st-l { font-weight:500; }
.st-row.hit { animation:st-hit 2.4s ease-out; outline:2px solid var(--accent); outline-offset:4px; }
@keyframes st-hit { 0%, 60% { background:var(--accent-tint); } 100% { background:transparent; } }
.st .sr, .st-ws .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
.st-c select, .st-c input[type=text], .st-c input[type=time], .st-c input[type=number], .st-f select, .st-f input:not([type=checkbox], [type=radio]), .st-f textarea { background:var(--bg0); color:var(--tx0); border:1px solid var(--bg7); border-radius:7px; padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); font:inherit; max-width:100%; }
.st-c input[type=number] { width:86px; } .st-c .u { color:var(--tx3); margin-left:6px; } .st-c input[type=text] { width:210px; }
.st-c :is(input, select, button):focus-visible, .st-f :is(input, select, textarea, button):focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.st-num { display:inline-flex; align-items:center; gap:calc(8px*var(--d,1)); } .st input[type=range], .st-ws input[type=range] { accent-color:var(--accent); width:150px; padding:0; }
.st-undo { border:1px solid var(--bg6); background:none; color:var(--tx2); border-radius:7px; width:28px; height:28px; padding:0; cursor:pointer; flex:none; } .st-undo:hover { color:var(--ink); }
.st-switch { position:relative; display:inline-block; width:40px; height:23px; flex:none; cursor:pointer; }
.st-switch input { position:absolute; inset:0; width:100% !important; height:100%; opacity:0; margin:0; cursor:pointer; min-height:0 !important; }
.st-switch span { position:absolute; inset:0; border-radius:12px; background:var(--bg6); border:1px solid var(--bg8); pointer-events:none; }
.st-switch span::after { content:""; position:absolute; top:3px; left:3px; width:15px; height:15px; border-radius:50%; background:var(--tx1); transition:transform .15s; }
.st-switch input:checked + span { background:var(--accent); border-color:var(--accent); } .st-switch input:checked + span::after { transform:translateX(17px); background:var(--on-accent); }
.st-switch input:focus-visible + span { outline:2px solid var(--accent); outline-offset:2px; } .st-switch input:disabled + span { opacity:.45; }
.st-seg { display:inline-flex; flex-wrap:wrap; border:1px solid var(--bg7); border-radius:8px; overflow:hidden; background:var(--bg0); }
.st-seg label { position:relative; cursor:pointer; } .st-seg input { position:absolute; inset:0; opacity:0; width:100% !important; height:100%; margin:0; cursor:pointer; min-height:0 !important; }
.st-seg span { display:block; padding:calc(5px*var(--d,1)) calc(11px*var(--d,1)); color:var(--tx1); } .st-seg input:checked + span { background:var(--accent); color:var(--on-accent); font-weight:600; }
.st-seg input:focus-visible + span { outline:2px solid var(--ink); outline-offset:-3px; } .st-seg input:disabled + span { opacity:.5; }
.st-multi { display:grid; grid-template-columns:repeat(auto-fill, minmax(120px, 1fr)); gap:calc(4px*var(--d,1)) calc(12px*var(--d,1)); min-width:min(380px, 100%); } .st-multi input { accent-color:var(--accent); }
.st-colors { display:flex; gap:calc(7px*var(--d,1)); align-items:center; flex-wrap:wrap; } .st-colors label { position:relative; width:24px; height:24px; cursor:pointer; }
.st-colors input[type=radio] { position:absolute; inset:0; opacity:0; width:100% !important; height:100%; margin:0; cursor:pointer; min-height:0 !important; min-width:0 !important; }
.st-colors label > span:not(.sr) { display:block; width:24px; height:24px; border-radius:50%; border:1px solid var(--bg8); }
.st-colors .auto { background:linear-gradient(135deg, #0f1115 49%, #fff 51%); } .st-colors input:checked + span { outline:2px solid var(--accent); outline-offset:2px; } .st-colors input:focus-visible + span { outline:3px solid var(--ink); outline-offset:2px; }
.st-colors input:checked + span::after { content:"✓"; display:grid; place-items:center; height:100%; font-size:13px; font-weight:700; color:#14171d; } .st-colors input:checked + span.dk::after { color:#fff; } .st-colors input:checked + span.auto::after { color:var(--accent); }
.st-colors .own { width:34px; } .st-colors input[type=color] { width:34px; height:24px; padding:0; border:1px solid var(--bg8); border-radius:6px; background:none; cursor:pointer; } .st-colors input[data-on] { outline:2px solid var(--accent); outline-offset:2px; }
.st-list { display:flex; flex-direction:column; } .st-item { display:flex; gap:calc(10px*var(--d,1)); align-items:center; flex-wrap:wrap; padding:calc(9px*var(--d,1)) 0; border-top:1px solid var(--bg4); } .st-item:first-child { border-top:0; }
.st-item .grow { flex:1 1 220px; min-width:0; } .st-item b { font-weight:600; } .st-item small, .st-small { color:var(--tx2); font-size:calc(12px*var(--fs,1)); } .st-item.now { background:var(--accent-tint); margin:0 calc(-10px*var(--d,1)); padding-left:calc(10px*var(--d,1)); padding-right:calc(10px*var(--d,1)); border-radius:8px; }
.st-btns { display:flex; gap:calc(8px*var(--d,1)); flex-wrap:wrap; margin-top:calc(10px*var(--d,1)); align-items:center; }
.jr-ibtn.danger { color:var(--bad-text); border-color:var(--bad); }
.st-f { display:flex; flex-direction:column; gap:calc(10px*var(--d,1)); } .st-f label { display:flex; flex-direction:column; gap:calc(3px*var(--d,1)); color:var(--tx1); } .st-f label.ck { flex-direction:row; gap:calc(8px*var(--d,1)); align-items:flex-start; } .st-f .two { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:calc(10px*var(--d,1)); }
.st-f textarea { min-height:90px; resize:vertical; }
.st-tab { width:100%; border-collapse:collapse; font-size:calc(12.5px*var(--fs,1)); } .st-tab th { text-align:left; color:var(--tx3); font-weight:500; } .st-tab th, .st-tab td { padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)) calc(5px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); vertical-align:top; }
.st-tab .num { text-align:right; font-variant-numeric:tabular-nums; }
.st-box { border-left:3px solid var(--accent); background:var(--accent-tint); padding:calc(8px*var(--d,1)) calc(12px*var(--d,1)); border-radius:0 8px 8px 0; line-height:1.5; margin:calc(8px*var(--d,1)) 0; } .st-box.warn { border-color:var(--warn); background:var(--warn-tint); color:var(--tx0); }
.st kbd, .st-ws kbd, .st-pal kbd { font:inherit; font-size:calc(11.5px*var(--fs,1)); border:1px solid var(--bg7); border-bottom-width:2px; background:var(--bg3); color:var(--tx0); border-radius:5px; padding:1px calc(7px*var(--d,1)); white-space:nowrap; }
.st-key { min-width:96px; text-align:center; cursor:pointer; } .st-key.wait { border-color:var(--accent); color:var(--accent-fg); }
.st { flex:1; min-height:0; display:flex; flex-direction:column; font-size:calc(13px*var(--fs,1)); }
.st header { display:flex; align-items:center; gap:calc(8px*var(--d,1)); padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); border-bottom:1px solid var(--bg4); background:transparent; } .st header h2 { margin:0; font-size:calc(14px*var(--fs,1)); flex:1; }
.st .body { flex:1; min-height:0; overflow:auto; padding:calc(4px*var(--d,1)) calc(14px*var(--d,1)) calc(16px*var(--d,1)); } .st .body h3 { margin:calc(14px*var(--d,1)) 0 calc(2px*var(--d,1)); font-size:calc(12px*var(--fs,1)); color:var(--tx3); font-weight:600; }
.st footer { display:block; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)); border-top:1px solid var(--bg4); background:transparent; } .st footer .jr-btn { width:100%; }
.st-mini { border:1px solid var(--bg5); border-radius:10px; padding:calc(10px*var(--d,1)); background:var(--bg3); display:flex; flex-direction:column; gap:calc(8px*var(--d,1)); }
#practice-bar { display:flex; align-items:center; flex-wrap:wrap; gap:calc(6px*var(--d,1)) 12px; padding:calc(5px*var(--d,1)) 14px; background:var(--bg2); border-bottom:1px solid var(--bg5); font-size:calc(13px*var(--fs,1)); }
#practice-bar[hidden] { display:none; }
#practice-bar .spd, #practice-bar .steps { display:flex; align-items:center; flex-wrap:wrap; gap:6px; color:var(--tx2); }
#practice-bar .grow { flex:1; }
#practice-bar select { background:var(--bg0); color:var(--tx0); border:1px solid var(--bg6); border-radius:6px; padding:3px 6px; font:inherit; }
.st-ws main:focus { outline:none; }
.st-prev { height:150px; border:1px solid var(--bg5); border-radius:10px; overflow:hidden; } .st-prev svg { display:block; width:100%; height:100%; }
.st-pal-back { position:fixed; inset:0; z-index:97; background:rgba(0,0,0,.45); display:flex; justify-content:center; align-items:flex-start; padding-top:12vh; }
.st-pal { width:min(620px, calc(100vw - 20px)); max-height:64vh; display:flex; flex-direction:column; background:var(--bg2); color:var(--tx0); border:1px solid var(--bg6); border-radius:14px; box-shadow:0 22px 60px rgba(0,0,0,.5); overflow:hidden; font-size:calc(13.5px*var(--fs,1)); }
.st-pal input { border:0; border-bottom:1px solid var(--bg5); background:transparent; color:var(--tx0); font:inherit; font-size:calc(15px*var(--fs,1)); padding:calc(14px*var(--d,1)) calc(16px*var(--d,1)); outline:none; } .st-pal input:focus-visible { box-shadow:inset 0 -2px 0 var(--accent); }
.st-pal ul { list-style:none; margin:0; padding:calc(6px*var(--d,1)); overflow:auto; } .st-pal li { display:flex; gap:calc(10px*var(--d,1)); align-items:center; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border-radius:8px; cursor:pointer; } .st-pal li[aria-selected=true] { background:var(--accent-tint); box-shadow:inset 3px 0 0 var(--accent); } .st-pal li small { color:var(--tx3); } .st-pal li .grow { flex:1; min-width:0; }
.st-hits { position:absolute; z-index:5; left:0; right:0; top:calc(100% + 4px); background:var(--bg2); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 14px 40px rgba(0,0,0,.4); max-height:min(60vh, 520px); overflow:auto; padding:calc(5px*var(--d,1)); margin:0; list-style:none; } .st-hits li { padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); border-radius:7px; cursor:pointer; } .st-hits li[aria-selected=true], .st-hits li:hover { background:var(--accent-tint); } .st-hits small { display:block; color:var(--tx3); }
.st-lost { position:fixed; inset:0; z-index:120; background:var(--bg0); color:var(--tx0); display:grid; place-items:center; padding:20px; } .st-lost > div { max-width:480px; display:flex; flex-direction:column; gap:12px; }
@media (max-width: 760px) { .st-ws .jr-ws-nav { width:auto; } .st-ws h4.grp { display:none; } .st-row { flex-wrap:wrap; } .st-row .st-c { max-width:100%; } .st-row .st-txt { flex-basis:100%; } .st-row:not(.compact):has(.st-switch) { flex-wrap:nowrap; } .st-row:has(.st-switch) .st-txt { flex-basis:160px; } }
`;
export function injectSettingsCss() {
  if (document.getElementById("settings-css")) return;
  const s = document.createElement("style"); s.id = "settings-css"; s.textContent = CSS; document.head.append(s);
}
