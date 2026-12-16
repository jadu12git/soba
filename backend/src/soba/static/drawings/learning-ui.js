// Learning Assist on screen: the guide card when you pick a tool for the first time, the
// step-by-step hint while you place it, and the "Review my analysis" panel.
// The rules themselves are in learning.js.

import { getTool } from "./registry.js";
import { esc } from "./toolbar.js";
import { guideFor, stepHint, reviewAnalysis } from "./learning.js";

const CSS = `
  .drw-guide { position:absolute; z-index:7; left:10px; top:44px; width:330px; max-width:calc(100% - 24px); padding:10px 12px;
    background:rgba(29,32,41,.96); border:1px solid #2e3442; border-left:3px solid #ff7a1a; border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:#e6e8eb; font-size:12.5px; line-height:1.45;
    pointer-events:none; }
  .drw-guide button { pointer-events:auto; }
  .drw-guide h4 { margin:0 0 6px; font-size:13px; }
  .drw-guide dl { margin:0; } .drw-guide dt { color:#ff7a1a; font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:.04em; margin-top:6px; }
  .drw-guide dd { margin:1px 0 0; }
  .drw-guide .row, .drw-rev .row { display:flex; gap:6px; justify-content:flex-end; margin-top:10px; flex-wrap:wrap; }
  .drw-guide button, .drw-rev button.btn { padding:5px 10px; border-radius:6px; border:1px solid #2e3442; background:#222733; color:#e6e8eb; font:inherit; cursor:pointer; }
  .drw-guide button.go { background:#ff7a1a; border-color:#ff7a1a; color:#111; font-weight:600; }
  .drw-guide button:focus-visible, .drw-rev button:focus-visible { outline:2px solid #ff7a1a; outline-offset:1px; }
  .drw-hint { position:absolute; z-index:4; top:32px; left:50%; transform:translateX(-50%); pointer-events:none; max-width:70%;
    background:rgba(255,122,26,.14); border:1px solid rgba(255,122,26,.5); color:#ffd2ad; font-size:12px; padding:4px 10px; border-radius:6px; text-align:center; }
  .drw-hint[hidden] { display:none; }
  .drw-rev { position:absolute; z-index:8; right:70px; top:10px; width:360px; max-height:calc(100% - 20px); display:flex; flex-direction:column;
    background:#1d2029; border:1px solid #2e3442; border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:#e6e8eb; font-size:12.5px; }
  .drw-rev .hd { display:flex; align-items:center; justify-content:space-between; padding:10px 12px 4px; font-weight:600; font-size:13px; }
  .drw-rev .hd button { border:none; background:transparent; color:#8b93a1; font-size:18px; cursor:pointer; }
  .drw-rev .note { margin:0 12px 6px; color:#8b93a1; line-height:1.4; font-size:11.5px; }
  .drw-rev ul { list-style:none; margin:0; padding:0 8px 4px; overflow:auto; }
  .drw-rev li { padding:7px 8px; margin:4px 0; border-radius:6px; background:#222733; border-left:3px solid #6ea8ff; line-height:1.4; }
  .drw-rev li.warn { border-left-color:#ef5350; } .drw-rev li.tip { border-left-color:#f5b942; }
  .drw-rev li b { display:block; font-size:11px; color:#8b93a1; font-weight:600; margin-bottom:2px; }
  .drw-rev li button { margin-top:4px; padding:2px 8px; border-radius:5px; border:1px solid #2e3442; background:transparent; color:#ff7a1a; font:inherit; font-size:11.5px; cursor:pointer; }
  .drw-rev .ft { padding:8px 12px; border-top:1px solid #2e3442; }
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
      `<div class="ft"><label style="display:flex;gap:8px;align-items:center;color:#c9ced6;cursor:pointer"><input type="checkbox" class="la" ${on() ? "checked" : ""} style="accent-color:#ff7a1a"> Learning Assist (tool guides and step hints)</label></div>`;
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
