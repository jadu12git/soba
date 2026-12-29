// The small floating toolbar that appears above a selected drawing: color, line width, line style,
// fill, extend, price-change label, text, size, lock, duplicate and delete. Which buttons appear
// depends on the tool's `caps` (see registry.js), so every tool reuses the same controls.
//
// Every change goes through controller.updateSelected(), which makes it one undo step.

import { getTool, DASHES } from "./registry.js";
import { MGMT_ICONS, MOD, esc } from "./toolbar.js";

export const PALETTE = ["#ff7a1a", "#ffb067", "#ffffff", "#c9ced6", "#8b93a1", "#f5b942", "#26a69a", "#3fe0b0", "#3b82f6", "#6ea8ff", "#a78bfa", "#ef5350"];

const CSS = `
  .drw-ctx { position:absolute; z-index:6; display:flex; align-items:center; gap:2px; padding:calc(3px*var(--d,1)); border-radius:8px;
    background:var(--bg3); border:1px solid var(--bg6); box-shadow:0 6px 18px rgba(0,0,0,.45); font-size:calc(12px*var(--fs,1)); color:var(--tx0); }
  .drw-ctx[hidden] { display:none; }
  .drw-ctx > button, .drw-ctx .pop > button { height:28px; min-width:28px; padding:0 calc(6px*var(--d,1)); display:inline-flex; align-items:center; justify-content:center; gap:calc(4px*var(--d,1));
    border:none; border-radius:6px; background:transparent; color:inherit; font:inherit; cursor:pointer; }
  .drw-ctx button:hover { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .drw-ctx button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .drw-ctx button.on { color:var(--accent-fg); }
  .drw-ctx button.txt { width:auto; padding:0 calc(8px*var(--d,1)); color:var(--accent-fg); font-weight:600; white-space:nowrap; }
  .drw-ctx svg { width:20px; height:20px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .drw-ctx .sw { width:16px; height:16px; border-radius:4px; border:1px solid color-mix(in srgb, var(--ink) 30%, transparent); }
  .drw-ctx .sep { width:1px; height:18px; background:var(--bg6); margin:0 2px; }
  .drw-ctx .pop { position:absolute; top:calc(100% + 4px); left:0; display:flex; flex-wrap:wrap; gap:calc(4px*var(--d,1)); padding:calc(6px*var(--d,1)); background:var(--bg3);
    border:1px solid var(--bg6); border-radius:8px; box-shadow:0 8px 22px rgba(0,0,0,.5); }
  .drw-ctx .pop.col { flex-direction:column; min-width:120px; }
  .drw-ctx .pop .chip { width:22px; height:22px; min-width:0; padding:0; border-radius:5px; border:2px solid transparent; }
  .drw-ctx .pop .chip.on { border-color:#fff; }
  .drw-ctx .pop label { display:flex; align-items:center; gap:calc(8px*var(--d,1)); width:100%; padding:calc(4px*var(--d,1)) 2px; color:var(--tx3); }
  @media (pointer: coarse) { .drw-ctx > button, .drw-ctx .pop > button { height:38px; min-width:38px; } }
  .drw-ctx .pop input[type=range] { flex:1; accent-color:var(--accent); }
`;
const svg = (inner) => `<svg viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;
const ICON = {
  dup: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M6 18V8a2 2 0 0 1 2-2h10"/>',
  fill: '<rect x="5" y="7" width="18" height="14" rx="2" fill="currentColor" fill-opacity=".35"/>',
  extL: '<path d="M10 14h14M4 14h3M14 10l-4 4 4 4"/>',
  extR: '<path d="M4 14h14M21 14h3M14 10l4 4-4 4"/>',
  stats: '<path d="M5 21 23 7"/><path d="M16 21h7v-7" opacity=".5"/><path d="M5 7h6M8 4v6"/>',
  text: '<path d="M7 8V6h14v2M14 6v16M11 22h6"/>',
  bigger: '<path d="M5 20 10 8l5 12M7 16h6M19 9v8M15 13h8"/>',
  smaller: '<path d="M5 20 10 8l5 12M7 16h6M15 13h8"/>',
  star: '<path d="M14 4l2.9 6.2 6.6.7-5 4.5 1.4 6.6L14 18.6 8.1 22l1.4-6.6-5-4.5 6.6-.7z"/>',
  mid: '<path d="M4 9h20M4 19h20"/><path d="M4 14h20" stroke-dasharray="2 2.5"/>',
  help: '<circle cx="14" cy="14" r="10"/><path d="M11 11a3 3 0 1 1 4 2.8c-.7.3-1 .9-1 1.6v.6M14 19.5v.5"/>',
  gear: '<circle cx="14" cy="14" r="3.5"/><path d="M14 3.5v3M14 21.5v3M3.5 14h3M21.5 14h3M6.6 6.6l2.1 2.1M19.3 19.3l2.1 2.1M6.6 21.4l2.1-2.1M19.3 8.7l2.1-2.1"/>',
};

export function createContextToolbar(wrap, { controller, store, prefs, editText, openSettings, showGuide, prepareOrder, askCoach }) {
  if (!document.getElementById("drawings-ctx-css")) {
    const s = document.createElement("style"); s.id = "drawings-ctx-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const bar = document.createElement("div");
  bar.className = "drw-ctx";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Selected drawing");
  bar.hidden = true;
  wrap.appendChild(bar);
  // Presses on this bar must not reach the chart (or deselect the drawing).
  for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick"]) bar.addEventListener(ev, (e) => e.stopPropagation());

  let pop = null, renderedKey = "";

  const sel = () => controller.selected.map((id) => store.get(id)).filter(Boolean);
  const update = (fn, label) => controller.updateSelected(fn, label);

  function button(html, tip, onClick, on = false) {
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = html; b.title = tip; b.setAttribute("aria-label", tip);
    if (on) { b.classList.add("on"); b.setAttribute("aria-pressed", "true"); }
    b.onclick = (e) => { e.stopPropagation(); onClick(b); };
    return b;
  }
  const sep = () => { const s = document.createElement("span"); s.className = "sep"; return s; };

  function openPop(anchor, build, col = false) {
    closePop();
    pop = document.createElement("div");
    pop.className = `pop${col ? " col" : ""}`;
    build(pop);
    bar.appendChild(pop);
    pop.style.left = `${anchor.offsetLeft}px`;
    pop.querySelector("button, input")?.focus();
    pop.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closePop(); anchor.focus(); } });
  }
  function closePop() { pop?.remove(); pop = null; }

  function render() {
    const list = sel();
    closePop();
    bar.innerHTML = "";
    if (!list.length) return;
    const d = list[0], tool = getTool(d.type);
    if (!tool) return;
    const caps = tool.caps ?? {};
    const locked = list.every((x) => x.locked);
    const isText = d.type === "text";

    if (list.length === 1) bar.appendChild(button(svg(ICON.gear), "Settings", () => openSettings(d.id)));
    // Long / Short position: hand the plan to the order ticket. It only FILLS the ticket; you
    // still check and submit the order yourself. Drawings never place orders.
    if (list.length === 1 && prepareOrder && (d.type === "longPosition" || d.type === "shortPosition")) {
      const b = button("Prepare order", "Prepare an order from this plan (opens the order ticket, sends nothing)", () => prepareOrder(d));
      b.classList.add("txt");
      bar.appendChild(b);
    }
    if (list.length === 1 && askCoach) {
      const b = button("✦ Ask AI", "Ask the AI Coach about this drawing (opens the coach, sends nothing yet)", () => askCoach(d.id));
      b.classList.add("txt");
      bar.appendChild(b);
    }
    if (list.length === 1 && showGuide) bar.appendChild(button(svg(ICON.help), `About the ${tool.name.toLowerCase()} tool`, () => showGuide(d.type)));
    // Color
    if (!caps.noStyle && !caps.noColor) bar.appendChild(button(`<span class="sw" style="background:${esc(d.style.color)}"></span>`, isText ? "Text color" : "Color", (b) => openPop(b, (p) => {
      for (const c of PALETTE) {
        const chip = button("", c, () => { update((x) => ({ ...x, style: { ...x.style, color: c } }), "Change color"); }, c === d.style.color);
        chip.classList.add("chip"); chip.style.background = c;
        p.appendChild(chip);
      }
      if (caps.fill) {
        const l = document.createElement("label");
        l.innerHTML = `Fill <input type="range" min="0" max="0.6" step="0.03" value="${d.style.fillOpacity ?? 0.15}" aria-label="Fill opacity">`;
        l.querySelector("input").onchange = (e) => update((x) => ({ ...x, style: { ...x.style, fillOpacity: +e.target.value, fill: +e.target.value > 0 } }), "Change fill");
        p.appendChild(l);
      }
    })));

    if (!isText && d.type !== "symbol" && !caps.noStyle && !caps.noLine) {
      // Line width
      bar.appendChild(button(`<svg viewBox="0 0 28 28"><path d="M5 14h18" stroke-width="${Math.min(4, d.style.width ?? 2)}"/></svg>${d.style.width ?? 2}px`, "Line width", (b) => openPop(b, (p) => {
        for (const w of caps.widths ?? [1, 2, 3, 4]) {
          p.appendChild(button(`<svg viewBox="0 0 28 28"><path d="M4 14h20" stroke-width="${w}"/></svg>${w}px`, `${w} px`, () => { closePop(); update((x) => ({ ...x, style: { ...x.style, width: w } }), "Change line width"); }, w === d.style.width));
        }
      }, true)));
      // Line style
      if (!caps.noDash) bar.appendChild(button(dashIcon(d.style.dash), "Line style", (b) => openPop(b, (p) => {
        for (const k of Object.keys(DASHES)) {
          p.appendChild(button(`${dashIcon(k)}${k[0].toUpperCase() + k.slice(1)}`, k, () => { closePop(); update((x) => ({ ...x, style: { ...x.style, dash: k } }), "Change line style"); }, k === d.style.dash));
        }
      }, true)));
    }
    if (caps.fill) bar.appendChild(button(svg(ICON.fill), d.style.fill ? "Background fill: on" : "Background fill: off", () => update((x) => ({ ...x, style: { ...x.style, fill: !x.style.fill } }), "Toggle fill"), !!d.style.fill));
    if (caps.extend) {
      if (d.type !== "rectangle") bar.appendChild(button(svg(ICON.extL), "Extend left", () => update((x) => ({ ...x, settings: { ...x.settings, extendLeft: !x.settings.extendLeft } }), "Extend left"), !!d.settings.extendLeft));
      bar.appendChild(button(svg(ICON.extR), "Extend right", () => update((x) => ({ ...x, settings: { ...x.settings, extendRight: !x.settings.extendRight } }), "Extend right"), !!d.settings.extendRight));
    }
    if (d.type === "parallelChannel") bar.appendChild(button(svg(ICON.mid), "Middle line", () => update((x) => ({ ...x, settings: { ...x.settings, showMiddle: !x.settings.showMiddle } }), "Toggle middle line"), !!d.settings.showMiddle));
    if (caps.stats) bar.appendChild(button(svg(ICON.stats), "Show price change, bars and time", () => update((x) => ({ ...x, settings: { ...x.settings, showStats: !x.settings.showStats } }), "Toggle stats"), !!d.settings.showStats));
    if (caps.fontSize) {
      bar.appendChild(button(svg(ICON.smaller), "Smaller text", () => update((x) => ({ ...x, style: { ...x.style, fontSize: Math.max(9, (x.style.fontSize ?? 14) - 2) } }), "Text size")));
      bar.appendChild(button(svg(ICON.bigger), "Bigger text", () => update((x) => ({ ...x, style: { ...x.style, fontSize: Math.min(48, (x.style.fontSize ?? 14) + 2) } }), "Text size")));
      bar.appendChild(button("<b>B</b>", "Bold", () => update((x) => ({ ...x, style: { ...x.style, bold: !x.style.bold } }), "Bold"), !!d.style.bold));
    }
    if (caps.size) {
      bar.appendChild(button("−", "Smaller", () => update((x) => ({ ...x, style: { ...x.style, size: Math.max(12, (x.style.size ?? 24) - 4) } }), "Symbol size")));
      bar.appendChild(button("+", "Bigger", () => update((x) => ({ ...x, style: { ...x.style, size: Math.min(96, (x.style.size ?? 24) + 4) } }), "Symbol size")));
    }
    if (caps.text && list.length === 1) bar.appendChild(button(svg(ICON.text), isText || tool.editable ? "Edit text" : "Label", () => editText(d.id)));
    bar.appendChild(sep());
    if (list.length === 1) {
      bar.appendChild(button(svg(ICON.star), `Use this style for new ${tool.name.toLowerCase()} drawings`, () => {
        const keep = ["color", "width", "dash", "fill", "fillOpacity", "fontSize", "bold", "size"];
        const style = Object.fromEntries(Object.entries(d.style).filter(([k]) => keep.includes(k)));
        prefs.set({ styles: { ...prefs.get().styles, [d.type]: style } });
        flash("Saved as the default style");
      }));
    }
    bar.appendChild(button(svg(locked ? MGMT_ICONS.lock : MGMT_ICONS.unlock), locked ? "Unlock" : "Lock (can't be moved or deleted)", () => update((x) => ({ ...x, locked: !locked }), locked ? "Unlock" : "Lock"), locked));
    bar.appendChild(button(svg(ICON.dup), `Duplicate (${MOD}D)`, () => controller.duplicateSelected()));
    bar.appendChild(button(svg(MGMT_ICONS.trash), "Delete (Del)", () => controller.removeSelected()));
  }

  function flash(text) {
    const t = document.createElement("span");
    t.textContent = text; t.style.cssText = "padding:0 8px;color:var(--accent-fg)";
    bar.appendChild(t);
    setTimeout(() => t.remove(), 1400);
  }

  function dashIcon(k) {
    const da = (DASHES[k] ?? []).join(" ");
    return `<svg viewBox="0 0 28 28"><path d="M4 14h20" stroke-width="2" stroke-dasharray="${da}"/></svg>`;
  }

  /** Show / hide / move the bar to match the current selection. Called after every change. */
  function refresh() {
    const list = sel();
    const show = list.length > 0 && !controller.dragging && !controller.pending && !prefs.get().hideAll;
    if (!show) { bar.hidden = true; renderedKey = ""; closePop(); return; }
    const key = JSON.stringify(list.map((d) => [d.id, d.style, d.settings, d.locked]));
    if (key !== renderedKey) { render(); renderedKey = key; }
    bar.hidden = false;
    const box = controller.selectionBox();
    if (!box) { bar.hidden = true; return; }
    const W = wrap.clientWidth, bw = bar.offsetWidth, bh = bar.offsetHeight;
    let top = box.top - bh - 14;
    if (top < 6) top = Math.min(box.bottom + 14, wrap.clientHeight - bh - 40);
    const left = Math.max(6, Math.min(W - bw - 70, (box.left + box.right) / 2 - bw / 2));
    bar.style.left = `${left}px`;
    bar.style.top = `${Math.max(6, top)}px`;
  }

  return { refresh, el: bar };
}
