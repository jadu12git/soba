// Learning Assist on screen: the guide card when you pick a tool for the first time, the
// step-by-step hint while you place it, and the "Review my analysis" panel.
// The rules themselves are in learning.js.

import { getTool } from "./registry.js";
import { esc } from "./toolbar.js";
import { guideFor, stepHint, reviewAnalysis } from "./learning.js";

const CSS = `
  .drw-guide { position:absolute; z-index:7; left:10px; top:44px; width:330px; max-width:calc(100% - 24px); padding:calc(10px*var(--d,1)) calc(12px*var(--d,1));
    background:color-mix(in srgb, var(--bg3) 96%, transparent); border:1px solid var(--bg6); border-left:3px solid var(--accent); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); line-height:1.45;
    pointer-events:none; }
  .drw-guide button { pointer-events:auto; }
  .drw-guide h4 { margin:0 0 6px; font-size:calc(13px*var(--fs,1)); }
  .drw-guide dl { margin:0; } .drw-guide dt { color:var(--accent-fg); font-weight:600; font-size:calc(11px*var(--fs,1)); text-transform:uppercase; letter-spacing:.04em; margin-top:6px; }
  .drw-guide dd { margin:1px 0 0; }
  .drw-guide .row, .drw-rev .row { display:flex; gap:calc(6px*var(--d,1)); justify-content:flex-end; margin-top:10px; flex-wrap:wrap; }
  .drw-guide button, .drw-rev button.btn { padding:calc(5px*var(--d,1)) calc(10px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); font:inherit; cursor:pointer; }
  .drw-guide button.go { background:var(--accent); border-color:var(--accent); color:var(--on-accent); font-weight:600; }
  .drw-guide button:focus-visible, .drw-rev button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .drw-hint { position:absolute; z-index:4; top:32px; left:50%; transform:translateX(-50%); pointer-events:none; max-width:70%;
    background:color-mix(in srgb, var(--accent) 14%, transparent); border:1px solid color-mix(in srgb, var(--accent) 50%, transparent); color:var(--accent-text); font-size:calc(12px*var(--fs,1)); padding:calc(4px*var(--d,1)) calc(10px*var(--d,1)); border-radius:6px; text-align:center; }
  .drw-hint[hidden] { display:none; }
  .drw-rev { position:absolute; z-index:8; right:70px; top:10px; width:360px; max-height:calc(100% - 20px); display:flex; flex-direction:column;
    background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
  .drw-rev .hd { display:flex; align-items:center; justify-content:space-between; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)) calc(4px*var(--d,1)); font-weight:600; font-size:calc(13px*var(--fs,1)); }
  .drw-rev .hd button { border:none; background:transparent; color:var(--tx3); font-size:calc(18px*var(--fs,1)); cursor:pointer; }
  .drw-rev .note { margin:0 12px 6px; color:var(--tx3); line-height:1.4; font-size:calc(11.5px*var(--fs,1)); }
  .drw-rev ul { list-style:none; margin:0; padding:0 calc(8px*var(--d,1)) calc(4px*var(--d,1)); overflow:auto; }
  .drw-rev li { padding:calc(7px*var(--d,1)) calc(8px*var(--d,1)); margin:4px 0; border-radius:6px; background:var(--bg4); border-left:3px solid var(--info-text); line-height:1.4; }
  .drw-rev li.warn { border-left-color:var(--down); } .drw-rev li.tip { border-left-color:var(--warn); }
  .drw-rev li b { display:block; font-size:calc(11px*var(--fs,1)); color:var(--tx3); font-weight:600; margin-bottom:2px; }
  .drw-rev li button { margin-top:4px; padding:2px calc(8px*var(--d,1)); border-radius:5px; border:1px solid var(--bg6); background:transparent; color:var(--accent-fg); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
  .drw-rev .ft { padding:calc(8px*var(--d,1)) calc(12px*var(--d,1)); border-top:1px solid var(--bg6); }
`;

const LEVEL_NAME = { warn: "Check this", tip: "Tip", info: "Note" };

export function createLearningUi(wrap, { controller, store, prefs, getScope, getClosedCandles, getApi, planFor, onRefresh }) {
  if (!document.getElementById("drawings-learn-css")) {
    const s = document.createElement("style"); s.id = "drawings-learn-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const stop = (el) => { for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick", "wheel"]) el.addEventListener(ev, (e) => e.stopPropagation()); };
  const hint = document.createElement("div");
  hint.className = "drw-hint"; hint.hidden = true; hint.setAttribute("role", "status");
  wrap.appendChild(hint);

  let card = null, cardFor = null, review = null;
  const on = () => prefs.get().learning;

  // ---- guide card ------------------------------------------------------------------------------
  function showGuide(toolId, { force = false } = {}) {
    const t = getTool(toolId), g = guideFor(t);
    if (!g || (!force && (!on() || prefs.get().seenGuides.includes(toolId)))) return false;
    closeGuide();
    if (!force) remember(toolId);   // shown once: picking the tool again goes straight to drawing
    cardFor = toolId;
    card = document.createElement("div");
    card.className = "drw-guide";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", `About ${t.name}`);
    // Clicks on the card's text go through to the chart, so it never blocks where you're drawing.
    const rows = [["What it is", g.what], ["Why traders use it", g.why], ["How to place it", g.how], ["Common mistake", g.mistake]].filter(([, v]) => v);
    card.innerHTML = `<h4>${esc(t.name)}</h4><dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` +
      `<div class="row">${on() ? '<button type="button" class="off">Turn off tips</button>' : ""}<button type="button" class="go">Got it</button></div>`;
    for (const b of card.querySelectorAll("button")) stop(b);
    card.querySelector(".go").onclick = () => { remember(toolId); closeGuide(); };
    card.querySelector(".off")?.addEventListener("click", () => { prefs.set({ learning: false }); closeGuide(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); remember(toolId); closeGuide(); } });
    wrap.appendChild(card);
    return true;
  }
  function remember(id) { const s = prefs.get().seenGuides; if (!s.includes(id)) prefs.set({ seenGuides: [...s, id].slice(-300) }); }
  function closeGuide() { card?.remove(); card = null; cardFor = null; }

  // ---- step hints while placing ------------------------------------------------------------------
  let lastTool = null;
  function refresh() {
    const tool = controller.tool, t = getTool(tool);
    // First time you pick a drawing tool: its guide card.
    if (tool !== lastTool) {
      lastTool = tool;
      if (t && t.kind !== "cursor") showGuide(tool);
      else if (card && cardFor && getTool(cardFor)?.kind !== "cursor") closeGuide();
    }
    const placing = t && t.kind !== "cursor";
    const text = on() && placing ? stepHint(t, controller.pending?.anchors.length ?? 0) : "";
    if (hint.textContent !== text) hint.textContent = text;
    hint.hidden = !text;
    if (review) renderReview();
  }

  // ---- review my analysis ------------------------------------------------------------------------
  function openReview() {
    if (review) { renderReview(); return; }
    review = document.createElement("div");
    review.className = "drw-rev";
    review.setAttribute("role", "region");
    review.setAttribute("aria-label", "Review my analysis");
    stop(review);
    review.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeReview(); } });
    wrap.appendChild(review);
    renderReview(true);
    review.querySelector(".hd button").focus();
  }
  function closeReview() { review?.remove(); review = null; onRefresh?.(); }

  let reviewKey = "";
  function renderReview(force = false) {
    if (!review) return;
    const sc = getScope();
    const drawings = sc ? store.inScope(sc) : [];
    const candles = getClosedCandles();
    // Only re-run when drawings or the number of closed candles change.
    const key = JSON.stringify([drawings.map((d) => [d.id, d.modified, d.visible]), candles.length]);
    if (!force && key === reviewKey) return;
    reviewKey = key;
    const api = getApi();
    const findings = reviewAnalysis(drawings, candles, {
      fmtPrice: api.fmtPrice, fmtTime: api.fmtTime, toolName: (type) => getTool(type)?.name ?? type, plan: (d) => planFor(d, api),
    });
    review.innerHTML = `<div class="hd"><span>Review my analysis</span><button type="button" aria-label="Close review">×</button></div>` +
      `<p class="note">Plain rules about YOUR drawings, checked against the closed candles on this chart (never the one still forming). They describe what you drew; they don't predict anything or tell you to trade.</p>` +
      `<ul>${findings.map((f, i) => `<li class="${f.level}"><b>${LEVEL_NAME[f.level]}${f.name ? `: ${esc(f.name)}` : ""}</b>${esc(f.text)}${f.id ? `<br><button type="button" data-i="${i}">Show on chart</button>` : ""}</li>`).join("")}</ul>` +
      `<div class="ft"><label style="display:flex;gap:8px;align-items:center;color:var(--tx1);cursor:pointer"><input type="checkbox" class="la" ${on() ? "checked" : ""} style="accent-color:var(--accent)"> Learning Assist (tool guides and step hints)</label></div>`;
    review.querySelector(".hd button").onclick = closeReview;
    review.querySelector(".la").onchange = (e) => prefs.set({ learning: e.target.checked, ...(e.target.checked ? { seenGuides: [] } : {}) });
    for (const b of review.querySelectorAll("[data-i]")) b.onclick = () => controller.select([findings[+b.dataset.i].id]);
  }

  return {
    refresh, showGuide, closeGuide, openReview, closeReview,
    toggleReview() { if (review) closeReview(); else openReview(); },
    get reviewOpen() { return !!review; },
  };
}
