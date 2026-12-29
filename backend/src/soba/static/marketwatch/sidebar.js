// The right-hand sidebar: an icon rail that is always visible, and a panel that opens inward
// toward the chart when you click a module's icon (Market Watch first; alerts, calendar,
// journal... can be added later with sidebar.register()).
//
//   [drawing toolbar] [chart] [panel (resizable, collapsible)] [icon rail]
//
// Opening, closing or resizing the panel only changes the width of the chart's box. The chart
// itself (Lightweight Charts, created with autoSize) notices the new size and redraws: it is
// never re-created, so zoom, scroll, indicators, drawings and trading lines all stay put.
//
// On narrow screens (under 700px) the panel slides over the chart instead of squeezing it, with
// a backdrop; closing it gives the chart back untouched.
//
// Preferences (open or closed, which module, width) are saved in localStorage
// ("soba.sidebar.v1"): they describe this screen, so they stay on this device.

import { onShortcuts, shortcutOf, shortcutText, known } from "../shortcuts.js";

const KEY = "soba.sidebar.v1";
export const MIN_W = 240, MAX_W = 560, DEFAULT_W = 330, RAIL_W = 44;
const MOBILE = "(max-width: 700px)";

export function clampWidth(w, viewport = 1400) {
  const max = Math.max(MIN_W, Math.min(MAX_W, viewport - 360));   // always leave the chart room
  return Math.round(Math.max(MIN_W, Math.min(max, +w || DEFAULT_W)));
}

export function loadSidebarPrefs(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "{}");
    // Each module keeps its own width (the journal likes to be wider than Market Watch).
    const widths = {};
    if (raw.widths && typeof raw.widths === "object") for (const [k, v] of Object.entries(raw.widths)) widths[k] = clampWidth(v, 1e9);
    return { open: raw.open === true, module: typeof raw.module === "string" ? raw.module : null, width: clampWidth(raw.width ?? DEFAULT_W, 1e9), widths };
  } catch { return { open: false, module: null, width: DEFAULT_W, widths: {} }; }
}

const CSS = `
.rsb { display:flex; flex:none; height:100%; position:relative; z-index:7; }
.rsb-panel { width:0; overflow:hidden; background:var(--bg2); border-left:1px solid var(--bg4); position:relative;
  transition:width .18s ease; display:flex; flex-direction:column; min-height:0; }
.rsb.open .rsb-panel { width:var(--rsb-w); }
.rsb.resizing .rsb-panel { transition:none; }
.rsb-inner { width:var(--rsb-w); height:100%; display:flex; flex-direction:column; min-height:0; }
.rsb-grip { position:absolute; left:0; top:0; bottom:0; width:7px; cursor:col-resize; z-index:3; touch-action:none; }
.rsb-grip:hover, .rsb-grip:focus-visible, .rsb.resizing .rsb-grip { background:color-mix(in srgb, var(--accent) 35%, transparent); outline:none; }
.rsb-rail { width:${RAIL_W}px; flex:none; display:flex; flex-direction:column; align-items:center; gap:2px; padding:calc(6px*var(--d,1)) 0;
  background:var(--bg2); border-left:1px solid var(--bg4); }
.rsb-mods { display:flex; flex-direction:column; align-items:center; gap:2px; flex:1 1 auto; min-height:0; overflow-y:auto; scrollbar-width:none; width:100%; }
.rsb-foot { flex:none; display:flex; flex-direction:column; align-items:center; width:100%; padding-top:calc(5px*var(--d,1)); border-top:1px solid var(--bg6); }
.rsb-btn { flex:none; width:36px; height:36px; display:grid; place-items:center; border:none; border-radius:6px; background:transparent; color:var(--tx1); cursor:pointer; padding:0; }
.rsb-btn svg { width:22px; height:22px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
.rsb-btn:hover { background:color-mix(in srgb, var(--ink) 7%, transparent); color:var(--ink); }
.rsb-btn:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.rsb-btn[aria-pressed="true"] { color:var(--accent-fg); background:color-mix(in srgb, var(--accent) 12%, transparent); }
.rsb-mod { display:flex; flex-direction:column; flex:1; min-height:0; }
.rsb-mod[hidden] { display:none; }
.rsb-backdrop { display:none; }
@media ${MOBILE} {
  .rsb-panel { position:absolute; right:${RAIL_W}px; top:0; bottom:0; box-shadow:-12px 0 32px rgba(0,0,0,.45); }
  .rsb.open .rsb-panel { width:min(var(--rsb-w), calc(100vw - ${RAIL_W + 24}px)); }
  .rsb-inner { width:min(var(--rsb-w), calc(100vw - ${RAIL_W + 24}px)); }
  .rsb.open .rsb-backdrop { display:block; position:fixed; inset:0; right:${RAIL_W}px; background:rgba(0,0,0,.35); z-index:-1; }
  .rsb-grip { display:none; }
  .rsb-rail { width:40px; }
}
@media (prefers-reduced-motion: reduce) { .rsb-panel { transition:none; } }
`;

export function createSidebar(host, { storage = globalThis.localStorage, onResize } = {}) {
  if (!document.getElementById("rsb-css")) {
    const s = document.createElement("style"); s.id = "rsb-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const prefs = loadSidebarPrefs(storage);
  const subs = new Set();
  const save = () => { try { storage?.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode */ } for (const fn of subs) fn(); };
  const modules = new Map();   // id -> { label, icon, shortcut, el, mount, mounted, onShow, onHide }

  host.classList.add("rsb");
  host.innerHTML = `<div class="rsb-backdrop"></div><div class="rsb-panel" id="rsb-panel"><div class="rsb-grip" role="separator" aria-orientation="vertical" aria-label="Resize panel" tabindex="0"></div><div class="rsb-inner"></div></div>` +
    `<nav class="rsb-rail" aria-label="Right sidebar"><div class="rsb-mods"></div><div class="rsb-foot"></div></nav>`;
  const panel = host.querySelector(".rsb-panel"), inner = host.querySelector(".rsb-inner");
  const rail = host.querySelector(".rsb-rail"), grip = host.querySelector(".rsb-grip");
  host.querySelector(".rsb-backdrop").onclick = () => close();
  const mobile = () => window.matchMedia?.(MOBILE).matches;

  function applyWidth() {
    prefs.width = clampWidth(prefs.width, window.innerWidth);
    if (prefs.module) prefs.widths[prefs.module] = prefs.width;
    host.style.setProperty("--rsb-w", prefs.width + "px");
    grip.setAttribute("aria-valuenow", String(prefs.width));
    grip.setAttribute("aria-valuemin", String(MIN_W));
    grip.setAttribute("aria-valuemax", String(MAX_W));
  }
  applyWidth();

  // The chart box changes size during the open/close animation; tell the chart once it's done.
  panel.addEventListener("transitionend", (e) => { if (e.propertyName === "width") onResize?.(); });

  function show(id) {
    const m = modules.get(id);
    if (!m) return;
    for (const [mid, x] of modules) {
      x.button.setAttribute("aria-pressed", String(mid === id));
      x.el.hidden = mid !== id;
      if (mid !== id && x.visible) { x.visible = false; x.onHide?.(); }
    }
    if (!m.mounted) { m.mounted = true; m.mount(m.el); }
    if (prefs.module !== id) {
      prefs.module = id;
      prefs.width = prefs.widths[id] ?? m.width ?? prefs.width;
      applyWidth(); onResize?.();
    }
    host.classList.add("open");
    panel.setAttribute("aria-label", m.label);
    prefs.open = true; prefs.module = id; save();
    if (!m.visible) { m.visible = true; m.onShow?.(); }
  }

  function close() {
    host.classList.remove("open");
    for (const x of modules.values()) {
      x.button.setAttribute("aria-pressed", "false");
      if (x.visible) { x.visible = false; x.onHide?.(); }
    }
    prefs.open = false; save();
  }

  /** Click on a module's icon: open it, or close the panel if it's already showing. */
  function toggle(id) {
    if (host.classList.contains("open") && prefs.module === id) close();
    else show(id);
  }

  // ---- resizing: drag the left edge, or focus it and use the arrow keys ------------------------
  grip.addEventListener("pointerdown", (e) => {
    if (mobile()) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    host.classList.add("resizing");
    const startX = e.clientX, startW = prefs.width;
    const move = (ev) => { prefs.width = clampWidth(startW + (startX - ev.clientX), window.innerWidth); host.style.setProperty("--rsb-w", prefs.width + "px"); };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      host.classList.remove("resizing");
      applyWidth(); save(); onResize?.();      // saved once, when you let go
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  grip.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") prefs.width += step;
    else if (e.key === "ArrowRight") prefs.width -= step;
    else if (e.key === "Home") prefs.width = MAX_W;
    else if (e.key === "End") prefs.width = MIN_W;
    else return;
    e.preventDefault();
    applyWidth(); save(); onResize?.();
  });
  window.addEventListener("resize", () => applyWidth());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && host.classList.contains("open") && mobile()) close();
  });

  return {
    /**
     * Add a module: { id, label, icon (svg markup), shortcut (text for the tooltip), width (default),
     * mount(el) once on first open, onShow(), onHide() }.
     * Only register modules that work: the rail never shows placeholder buttons.
     */
    register(mod) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "rsb-btn";
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-controls", "rsb-panel");
      button.setAttribute("aria-label", mod.label);
      button.innerHTML = mod.icon;
      button.onclick = () => toggle(mod.id);
      // The settings gear stays at the very bottom, below a line, however many icons there are.
      rail.querySelector(mod.foot ? ".rsb-foot" : ".rsb-mods").appendChild(button);
      const tip = () => { const k = shortcutText(`panel.${mod.id}`) || (shortcutOf(`panel.${mod.id}`) === "" && known(`panel.${mod.id}`) ? "" : mod.shortcut); button.title = k ? `${mod.label} (${k})` : mod.label; };
      tip(); onShortcuts(tip);
      const el = document.createElement("section");
      el.className = "rsb-mod";
      el.hidden = true;
      inner.appendChild(el);
      modules.set(mod.id, { ...mod, button, el, mounted: false, visible: false });
      // Re-open what was open last time (not on a phone, where it would cover the chart).
      if (prefs.open && prefs.module === mod.id && !mobile()) show(mod.id);
      return el;
    },
    show, close, toggle,
    get isOpen() { return host.classList.contains("open"); },
    get module() { return host.classList.contains("open") ? prefs.module : null; },
    get width() { return prefs.width; },
    get modules() { return [...modules].map(([id, m]) => ({ id, label: m.label })); },
    /** fn() after a panel opened, closed or got another width. */
    onChange(fn) { subs.add(fn); },
    setWidth(w) { prefs.width = w; applyWidth(); save(); onResize?.(); },
  };
}
