// The vertical drawing toolbar on the left of the chart, and its flyout menus.
//
// Top: one button per tool group. Each shows the tool you used last in that group; clicking it
// picks that tool again, and the small arrow (or a right-click, or a long press on touch) opens the
// group's menu with every tool, its name and its shortcut.
// Bottom: magnet, stay in drawing mode, lock all, hide all, remove.
//
// Menus are attached to <body> with position: fixed, so the chart's canvas can never cover them,
// and they're kept inside the window.

import { GROUPS, toolsInGroup, getTool } from "./registry.js";
import { SYMBOLS, SYMBOL_CATEGORIES, searchSymbols, symbolSvg, getSymbol } from "./symbols.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const ALT = IS_MAC ? "⌥" : "Alt+";
export const MOD = IS_MAC ? "⌘" : "Ctrl+";

/** "Alt+T" / "⌥T" for a tool's shortcut. */
export function shortcutLabel(sc) {
  if (!sc) return "";
  const key = sc.code.replace(/^Key/, "").replace(/^Digit/, "");
  return `${sc.alt ? ALT : ""}${sc.shift ? "⇧" : ""}${key}`;
}

const CSS = `
  .drw-bar { width:46px; flex:none; display:flex; flex-direction:column; align-items:center; gap:2px; padding:calc(6px*var(--d,1)) 0;
    background:var(--bg2); border-right:1px solid var(--bg4); overflow-y:auto; overflow-x:hidden; scrollbar-width:none; }
  .drw-bar::-webkit-scrollbar { display:none; }
  .drw-bar hr { width:26px; border:none; border-top:1px solid var(--bg5); margin:4px 0; }
  .drw-grp { position:relative; width:40px; height:36px; flex:none; }
  .drw-btn { width:40px; height:36px; display:grid; place-items:center; border:none; border-radius:6px; background:transparent;
    color:var(--tx1); cursor:pointer; padding:0; }
  .drw-btn svg { width:26px; height:26px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .drw-btn:hover { background:color-mix(in srgb, var(--ink) 7%, transparent); color:var(--ink); }
  .drw-btn:focus-visible, .drw-more:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .drw-btn.on { color:var(--accent-fg); background:color-mix(in srgb, var(--accent) 12%, transparent); }
  .drw-btn.on-soft { color:var(--accent-fg); }
  .drw-more { position:absolute; right:0; bottom:0; width:12px; height:14px; border:none; padding:0; background:transparent;
    color:var(--tx4); cursor:pointer; display:grid; place-items:center; opacity:0; transition:opacity .12s; }
  .drw-grp:hover .drw-more, .drw-more:focus-visible, .drw-more[aria-expanded="true"] { opacity:1; }
  .drw-more svg { width:8px; height:8px; fill:currentColor; }
  .drw-more:hover { color:var(--ink); }

  .drw-menu { position:fixed; z-index:60; min-width:230px; max-width:360px; max-height:calc(100vh - 16px); overflow:auto; padding:calc(6px*var(--d,1));
    background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
  .drw-menu h5 { margin:8px 8px 2px; font-size:calc(10.5px*var(--fs,1)); font-weight:600; color:var(--tx4); }
  .drw-menu h4 { margin:6px 8px 4px; font-size:calc(11px*var(--fs,1)); font-weight:600; color:var(--tx3); text-transform:uppercase; letter-spacing:.05em; }
  .drw-item { display:flex; align-items:center; gap:calc(10px*var(--d,1)); width:100%; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border:none; border-radius:6px;
    background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }
  .drw-item:hover, .drw-item:focus-visible { background:color-mix(in srgb, var(--ink) 7%, transparent); outline:none; }
  .drw-item.on { color:var(--accent-fg); }
  .drw-row { display:flex; align-items:center; gap:2px; }
  .drw-row .drw-item { flex:1; min-width:0; }
  .drw-favbtn { flex:none; width:26px; height:26px; display:grid; place-items:center; border:none; border-radius:6px; background:transparent; color:var(--bg8); cursor:pointer; padding:0; }
  .drw-favbtn svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linejoin:round; }
  .drw-row:hover .drw-favbtn { color:var(--tx3); }
  .drw-favbtn:hover, .drw-favbtn:focus-visible { color:var(--accent-fg) !important; outline:none; background:color-mix(in srgb, var(--ink) 7%, transparent); }
  .drw-favbtn.on { color:var(--accent-fg) !important; }
  .drw-favbtn.on svg { fill:currentColor; }
  .drw-item svg { width:24px; height:24px; flex:none; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .drw-item .k { margin-left:auto; color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
  .drw-item .d { display:block; color:var(--tx3); font-size:calc(11px*var(--fs,1)); }
  .drw-item.danger { color:var(--bad-text); }
  .drw-menu input[type=search] { width:100%; margin:2px 0 6px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg1); color:var(--tx0); font:inherit; }
  .drw-menu input[type=search]:focus { outline:2px solid var(--accent); outline-offset:-1px; }
  .drw-syms { display:grid; grid-template-columns:repeat(6, 36px); gap:calc(4px*var(--d,1)); padding:0 calc(4px*var(--d,1)) calc(4px*var(--d,1)); }
  .drw-sym { width:36px; height:36px; display:grid; place-items:center; border:1px solid transparent; border-radius:6px; background:transparent; cursor:pointer; }
  .drw-sym:hover, .drw-sym:focus-visible { background:color-mix(in srgb, var(--ink) 7%, transparent); outline:none; border-color:var(--bg6); }
  .drw-sym.on { border-color:var(--accent); }
  .drw-confirm { padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); max-width:260px; }
  .drw-confirm p { margin:0 0 10px; line-height:1.4; }
  .drw-confirm .row { display:flex; gap:calc(8px*var(--d,1)); justify-content:flex-end; }
  .drw-confirm button { padding:calc(6px*var(--d,1)) calc(12px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); font:inherit; cursor:pointer; }
  .drw-confirm button.go { background:var(--down-deep); border-color:var(--down-deep); color:var(--ink); }
  .drw-tip { position:fixed; z-index:61; pointer-events:none; background:color-mix(in srgb, var(--bg3) 97%, transparent); border:1px solid var(--bg6); color:var(--tx0);
    font-size:calc(12px*var(--fs,1)); padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); border-radius:6px; white-space:nowrap; }
  .drw-tip .k { color:var(--tx3); margin-left:8px; }
  @media (max-width: 700px) { .drw-bar { width:40px; } .drw-grp, .drw-btn { width:36px; } }
  @media (prefers-reduced-motion: reduce) { .drw-more { transition:none; } }
  /* Touch: bigger targets, and the menu arrows are always visible (there is no hover). */
  @media (pointer: coarse) { .drw-grp, .drw-btn { height:44px; } .drw-more { opacity:1; width:14px; height:16px; } .drw-item { padding:calc(10px*var(--d,1)) calc(8px*var(--d,1)); } .drw-favbtn { width:36px; height:36px; color:var(--tx3); } }
`;

const STAR = '<path d="M14 4l2.9 6.2 6.6.7-5 4.5 1.4 6.6L14 18.6 8.1 22l1.4-6.6-5-4.5 6.6-.7z"/>';
const svg = (inner) => `<svg viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;
const CARET = '<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M8 0v8H0z"/></svg>';
export const MGMT_ICONS = {
  magnet: '<path d="M7 5v8a7 7 0 0 0 14 0V5h-4.5v8a2.5 2.5 0 0 1-5 0V5z"/><path d="M7 9h4.5M16.5 9H21"/>',
  sticky: '<path d="M6 22l1.3-5L18 6.3l3.7 3.7L11 20.7z"/><path d="M15.5 8.8l3.7 3.7"/><path d="M4 25h8"/>',
  lock: '<rect x="7" y="13" width="14" height="10" rx="2"/><path d="M10 13V9.5a4 4 0 0 1 8 0V13"/>',
  unlock: '<rect x="7" y="13" width="14" height="10" rx="2"/><path d="M10 13V9.5a4 4 0 0 1 7.8-1.2"/>',
  eye: '<path d="M3 14s4-7 11-7 11 7 11 7-4 7-11 7S3 14 3 14z"/><circle cx="14" cy="14" r="3"/>',
  eyeOff: '<path d="M3 14s4-7 11-7 11 7 11 7-4 7-11 7S3 14 3 14z"/><circle cx="14" cy="14" r="3"/><path d="M5 23 23 5"/>',
  tree: '<path d="M5 6h4M5 14h4M5 22h4M12 6h11M15 14h8M15 22h8M7 6v16"/>',
  learn: '<path d="M14 6 3 11l11 5 11-5z"/><path d="M8 13.5V19c0 1.5 2.7 3 6 3s6-1.5 6-3v-5.5M25 11v6"/>',
  keys: '<rect x="3" y="8" width="22" height="13" rx="2"/><path d="M7 12h1M11 12h1M15 12h1M19 12h1M7 16h1M10 17h8M20 16h1"/>',
  trash: '<path d="M6 8h16M11.5 8V5.5h5V8M8 8l1 15h10l1-15M12 12v7M16 12v7"/>',
};

function addStylesOnce() {
  if (document.getElementById("drawings-toolbar-css")) return;
  const s = document.createElement("style");
  s.id = "drawings-toolbar-css"; s.textContent = CSS;
  document.head.appendChild(s);
}

export function createToolbar(container, { controller, prefs, onRemove, counts, getSymbolChoice, setSymbolChoice, shortcutOf = (id) => getTool(id)?.shortcut, onObjectTree, onShortcuts, isTreeOpen = () => false, onReview, isReviewOpen = () => false }) {
  addStylesOnce();
  const bar = document.createElement("nav");
  bar.className = "drw-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Drawing tools");
  bar.setAttribute("aria-orientation", "vertical");
  container.appendChild(bar);

  let menu = null, menuOwner = null, tip = null;

  // ---- tooltips (custom, so they can show the shortcut and never hide behind the chart) ------
  function showTip(btn) {
    hideTip();
    const text = btn.dataset.tip;
    if (!text || menu) return;
    tip = document.createElement("div");
    tip.className = "drw-tip";
    tip.innerHTML = `${esc(text)}${btn.dataset.keys ? `<span class="k">${esc(btn.dataset.keys)}</span>` : ""}`;
    document.body.appendChild(tip);
    const r = btn.getBoundingClientRect();
    tip.style.left = `${r.right + 8}px`;
    tip.style.top = `${Math.max(4, r.top + r.height / 2 - tip.offsetHeight / 2)}px`;
  }
  function hideTip() { tip?.remove(); tip = null; }

  // ---- menus ----------------------------------------------------------------------------------
  function openMenu(owner, build) {
    closeMenu();
    hideTip();
    menu = document.createElement("div");
    menu.className = "drw-menu";
    menu.setAttribute("role", "menu");
    build(menu);
    document.body.appendChild(menu);
    menuOwner = owner;
    owner.querySelector(".drw-more")?.setAttribute("aria-expanded", "true");
    place();
    (menu.querySelector("input, .drw-item.on, .drw-item, .drw-sym") ?? menu).focus?.();
  }
  function place() {
    if (!menu || !menuOwner) return;
    // Open toward the chart (to the right), aligned with the button, kept inside the window.
    const r = menuOwner.getBoundingClientRect();
    const mh = menu.offsetHeight, mw = menu.offsetWidth;
    menu.style.left = `${Math.min(r.right + 6, window.innerWidth - mw - 8)}px`;
    menu.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - mh - 8))}px`;
  }
  function closeMenu() {
    menuOwner?.querySelector(".drw-more")?.setAttribute("aria-expanded", "false");
    menu?.remove(); menu = null; menuOwner = null;
  }
  document.addEventListener("pointerdown", (e) => {
    if (menu && !menu.contains(e.target) && !menuOwner?.contains(e.target)) closeMenu();
  }, true);
  window.addEventListener("resize", () => { closeMenu(); hideTip(); });

  function menuKeys(e) {
    // Up/Down moves between items, Escape closes and returns focus to the toolbar button.
    const items = [...menu.querySelectorAll(".drw-item, .drw-favbtn, .drw-sym, input, .drw-confirm button")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); const o = menuOwner; closeMenu(); o?.querySelector(".drw-btn")?.focus(); }
    else if (e.key === "ArrowDown" || (e.key === "ArrowRight" && document.activeElement?.classList.contains("drw-sym"))) { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus(); }
    else if (e.key === "ArrowUp" || (e.key === "ArrowLeft" && document.activeElement?.classList.contains("drw-sym"))) { e.preventDefault(); items[Math.max(0, i - 1)]?.focus(); }
  }

  function item(iconHtml, name, { keys = "", desc = "", on = false, danger = false, onClick }) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `drw-item${on ? " on" : ""}${danger ? " danger" : ""}`;
    b.setAttribute("role", "menuitem");
    b.innerHTML = `${iconHtml}<span>${esc(name)}${desc ? `<span class="d">${esc(desc)}</span>` : ""}</span>${keys ? `<span class="k">${esc(keys)}</span>` : ""}`;
    b.onclick = () => { onClick(); };
    return b;
  }

  // ---- tool group buttons ---------------------------------------------------------------------
  const groupEls = new Map();

  function groupButton(group) {
    const tools = toolsInGroup(group.id);
    if (!tools.length) return null;
    const wrap = document.createElement("div");
    wrap.className = "drw-grp";
    wrap.innerHTML = `<button type="button" class="drw-btn"></button>${tools.length > 1 || group.id === "symbols" ? `<button type="button" class="drw-more" aria-haspopup="menu" aria-expanded="false" aria-label="More ${esc(group.name.toLowerCase())}">${CARET}</button>` : ""}`;
    const main = wrap.querySelector(".drw-btn");
    const more = wrap.querySelector(".drw-more");
    main.addEventListener("click", () => {
      if (group.id === "symbols") { controller.setTool("symbol", { symbol: getSymbolChoice() }); return; }
      const id = current(group);
      // Clicking the active drawing tool again turns it off (back to your cursor).
      if (controller.tool === id && getTool(id).kind !== "cursor") controller.setTool(prefs.get().cursor);
      else controller.setTool(id);
    });
    main.addEventListener("contextmenu", (e) => { if (more) { e.preventDefault(); openGroup(group, wrap); } });
    let holdTimer = null;   // long press on touch opens the menu
    main.addEventListener("pointerdown", (e) => { if (more && e.pointerType === "touch") holdTimer = setTimeout(() => openGroup(group, wrap), 450); });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) main.addEventListener(ev, () => clearTimeout(holdTimer));
    more?.addEventListener("click", () => (menuOwner === wrap ? closeMenu() : openGroup(group, wrap)));
    for (const b of [main, more].filter(Boolean)) {
      b.addEventListener("mouseenter", () => showTip(main));
      b.addEventListener("mouseleave", hideTip);
      b.addEventListener("focus", () => showTip(main));
      b.addEventListener("blur", hideTip);
    }
    groupEls.set(group.id, wrap);
    return wrap;
  }

  /** The tool a group button shows: the one used last in that group, else its first tool. */
  function current(group) {
    if (group.id === "cursors") return prefs.get().cursor;
    const last = prefs.get().lastInGroup[group.id];
    return last && getTool(last)?.group === group.id ? last : toolsInGroup(group.id)[0].id;
  }

  function openGroup(group, wrap) {
    if (group.id === "symbols") return openSymbols(wrap);
    openMenu(wrap, (m) => {
      m.setAttribute("aria-label", group.name);
      m.innerHTML = `<h4>${esc(group.name)}</h4>`;
      let section = null;
      for (const t of toolsInGroup(group.id)) {
        // Long groups are split under small headings ("Reversal", "Zones (manual)"...).
        if (t.section && t.section !== section) {
          section = t.section;
          const h = document.createElement("h5"); h.textContent = section; m.appendChild(h);
        }
        const row = document.createElement("div");
        row.className = "drw-row";
        row.appendChild(item(svg(t.icon), t.name, {
          keys: shortcutLabel(shortcutOf(t.id)), desc: t.help ?? "", on: controller.tool === t.id,
          onClick: () => { closeMenu(); controller.setTool(t.id); },
        }));
        // The star adds the tool to the favorites bar (or takes it off).
        const fav = prefs.get().favorites.includes(t.id);
        const star = document.createElement("button");
        star.type = "button"; star.className = `drw-favbtn${fav ? " on" : ""}`;
        star.setAttribute("aria-pressed", String(fav));
        star.setAttribute("aria-label", fav ? `Remove ${t.name} from favorites` : `Add ${t.name} to favorites`);
        star.innerHTML = svg(STAR);
        star.onclick = () => {
          const f = prefs.get().favorites;
          const on = !f.includes(t.id);
          prefs.set({ favorites: on ? [...f, t.id].slice(0, 24) : f.filter((x) => x !== t.id), ...(on ? { favoritesBar: true } : {}) });
          star.classList.toggle("on", on); star.setAttribute("aria-pressed", String(on));
          star.setAttribute("aria-label", on ? `Remove ${t.name} from favorites` : `Add ${t.name} to favorites`);
        };
        row.appendChild(star);
        m.appendChild(row);
      }
      m.addEventListener("keydown", menuKeys);
    });
  }

  function openSymbols(wrap) {
    openMenu(wrap, (m) => {
      m.setAttribute("aria-label", "Symbols and markers");
      m.innerHTML = `<h4>Symbols and markers</h4><input type="search" placeholder="Search symbols" aria-label="Search symbols"><div class="drw-sym-list"></div>`;
      const list = m.querySelector(".drw-sym-list");
      const render = (q) => {
        const found = searchSymbols(q);
        list.innerHTML = "";
        for (const cat of SYMBOL_CATEGORIES) {
          const syms = found.filter((s) => s.cat === cat.id);
          if (!syms.length) continue;
          const h = document.createElement("h4"); h.textContent = cat.name; list.appendChild(h);
          const grid = document.createElement("div"); grid.className = "drw-syms";
          for (const s of syms) {
            const b = document.createElement("button");
            b.type = "button"; b.className = `drw-sym${getSymbolChoice() === s.id ? " on" : ""}`;
            b.setAttribute("role", "menuitem"); b.setAttribute("aria-label", s.name); b.title = s.name;
            b.innerHTML = symbolSvg(s, 22);
            b.onclick = () => { setSymbolChoice(s.id); closeMenu(); controller.setTool("symbol", { symbol: s.id }); render(""); };
            grid.appendChild(b);
          }
          list.appendChild(grid);
        }
        if (!found.length) list.innerHTML = `<p style="margin:8px;color:var(--tx3)">No symbol matches “${esc(q)}”.</p>`;
      };
      render("");
      m.querySelector("input").addEventListener("input", (e) => { render(e.target.value); place(); });
      m.addEventListener("keydown", menuKeys);
    });
  }

  // ---- management buttons -----------------------------------------------------------------------
  function mgmtButton(id, onClick, withMenu = null) {
    const wrap = document.createElement("div");
    wrap.className = "drw-grp";
    wrap.dataset.mgmt = id;
    wrap.innerHTML = `<button type="button" class="drw-btn"></button>${withMenu ? `<button type="button" class="drw-more" aria-haspopup="menu" aria-expanded="false" aria-label="${id} options">${CARET}</button>` : ""}`;
    const main = wrap.querySelector(".drw-btn");
    main.addEventListener("click", () => onClick(wrap));
    if (withMenu) {
      wrap.querySelector(".drw-more").addEventListener("click", () => (menuOwner === wrap ? closeMenu() : withMenu(wrap)));
      main.addEventListener("contextmenu", (e) => { e.preventDefault(); withMenu(wrap); });
    }
    main.addEventListener("mouseenter", () => showTip(main));
    main.addEventListener("mouseleave", hideTip);
    main.addEventListener("focus", () => showTip(main));
    main.addEventListener("blur", hideTip);
    return wrap;
  }

  const MAGNET = {
    off: { name: "Magnet off", desc: "Anchors go exactly where you click." },
    weak: { name: "Weak magnet", desc: "Snaps to a candle's open, high, low or close when you click close to it." },
    strong: { name: "Strong magnet", desc: "Always snaps to the nearest open, high, low or close of the candle." },
  };
  const magnet = mgmtButton("magnet", () => {
    const m = prefs.get().magnet;
    prefs.set({ magnet: m === "off" ? (lastMagnet || "weak") : "off" });
  }, (wrap) => openMenu(wrap, (m) => {
    m.innerHTML = "<h4>Magnet</h4>";
    for (const k of ["off", "weak", "strong"]) {
      m.appendChild(item(svg(MGMT_ICONS.magnet), MAGNET[k].name, { desc: MAGNET[k].desc, on: prefs.get().magnet === k, onClick: () => { closeMenu(); prefs.set({ magnet: k }); } }));
    }
    const note = document.createElement("p");
    note.style.cssText = "margin:6px 8px 2px;color:var(--tx3);font-size:calc(11px*var(--fs,1));max-width:240px";
    note.textContent = `Hold ${IS_MAC ? "Option (⌥)" : "Alt"} while clicking or dragging to place freely for one click. Snapping also catches other drawings' anchors.`;
    m.appendChild(note);
    m.addEventListener("keydown", menuKeys);
  }));
  let lastMagnet = prefs.get().magnet !== "off" ? prefs.get().magnet : "weak";

  const sticky = mgmtButton("sticky", () => prefs.set({ sticky: !prefs.get().sticky }));
  const lock = mgmtButton("lock", () => prefs.set({ lockAll: !prefs.get().lockAll }));
  const hide = mgmtButton("hide", () => prefs.set({ hideAll: !prefs.get().hideAll }));
  const remove = mgmtButton("remove", (wrap) => openRemove(wrap), (wrap) => openRemove(wrap));
  const tree = mgmtButton("tree", () => onObjectTree?.());
  const keys = mgmtButton("keys", () => onShortcuts?.());
  // Learning: the button opens "Review my analysis"; its menu turns Learning Assist on or off.
  const learn = mgmtButton("learn", () => onReview?.(), (wrap) => openMenu(wrap, (m) => {
    const p = prefs.get();
    m.innerHTML = "<h4>Learning</h4>";
    m.appendChild(item(svg(MGMT_ICONS.learn), "Review my analysis", { desc: "Plain rules about your drawings, checked against the closed candles on this chart.", onClick: () => { closeMenu(); onReview?.(); } }));
    m.appendChild(item(svg(MGMT_ICONS.learn), p.learning ? "Turn off Learning Assist" : "Turn on Learning Assist", {
      desc: "A short guide the first time you pick each tool, and step-by-step hints while you place it.", on: p.learning,
      onClick: () => { closeMenu(); prefs.set({ learning: !p.learning }); },
    }));
    m.appendChild(item(svg(MGMT_ICONS.learn), "Show every tool guide again", { desc: `${p.seenGuides.length} guide${p.seenGuides.length === 1 ? "" : "s"} closed so far.`, onClick: () => { closeMenu(); prefs.set({ seenGuides: [], learning: true }); } }));
    m.addEventListener("keydown", menuKeys);
  }));

  function openRemove(wrap) {
    const c = counts();
    openMenu(wrap, (m) => {
      const list = () => {
        m.innerHTML = "<h4>Remove drawings</h4>";
        m.appendChild(item(svg(MGMT_ICONS.trash), c.selected > 1 ? `Remove ${c.selected} selected drawings` : "Remove selected drawing", {
          keys: "Del", desc: c.selected ? "" : "Nothing is selected", onClick: () => { closeMenu(); onRemove("selected"); },
        }));
        m.appendChild(item(svg(MGMT_ICONS.trash), `Remove all drawings on ${c.symbol}`, {
          desc: `${c.symbol}: ${c.instrument} drawing${c.instrument === 1 ? "" : "s"}`, danger: true, onClick: () => confirm("instrument", `Delete all ${c.instrument} drawings on ${c.symbol}?`),
        }));
        m.appendChild(item(svg(MGMT_ICONS.trash), "Remove all drawings in this workspace", {
          desc: `Every instrument and market: ${c.workspace} drawing${c.workspace === 1 ? "" : "s"}`, danger: true, onClick: () => confirm("workspace", `Delete all ${c.workspace} drawings in this workspace, on every instrument?`),
        }));
        const note = document.createElement("p");
        note.style.cssText = "margin:6px 8px 2px;color:var(--tx3);font-size:calc(11px*var(--fs,1));max-width:260px";
        note.textContent = "Only drawings are removed. Indicators and the simulated market stay as they are. You can undo with " + MOD + "Z.";
        m.appendChild(note);
        m.addEventListener("keydown", menuKeys);
      };
      const confirm = (what, question) => {
        m.innerHTML = `<div class="drw-confirm" role="alertdialog" aria-label="Confirm"><p>${esc(question)}</p><div class="row"><button type="button" class="no">Cancel</button><button type="button" class="go">Delete</button></div></div>`;
        m.querySelector(".no").onclick = () => list();
        m.querySelector(".go").onclick = () => { closeMenu(); onRemove(what); };
        m.querySelector(".no").focus();
      };
      list();
    });
  }

  // ---- build ------------------------------------------------------------------------------------
  for (const g of GROUPS) {
    const el = groupButton(g);
    if (!el) continue;
    bar.appendChild(el);
    if (g.id === "cursors" || g.id === "symbols") bar.appendChild(document.createElement("hr"));
  }
  bar.appendChild(document.createElement("hr"));
  for (const el of [magnet, sticky, lock, hide]) bar.appendChild(el);
  bar.appendChild(document.createElement("hr"));
  bar.appendChild(tree);
  bar.appendChild(learn);
  bar.appendChild(keys);
  bar.appendChild(remove);

  /** Redraw icons and on/off states (after any tool or preference change). */
  function refresh() {
    const p = prefs.get();
    if (p.magnet !== "off") lastMagnet = p.magnet;
    for (const g of GROUPS) {
      const wrap = groupEls.get(g.id);
      if (!wrap) continue;
      const main = wrap.querySelector(".drw-btn");
      let id = current(g), icon, name;
      if (g.id === "symbols") {
        const s = getSymbol(getSymbolChoice()) ?? SYMBOLS[0];
        icon = symbolSvg({ ...s, color: "currentColor" }, 26);
        name = `Symbol: ${s.name}`;
        id = "symbol";
      } else {
        icon = svg(getTool(id).icon); name = getTool(id).name;
      }
      main.innerHTML = icon;
      main.dataset.tip = name;
      main.dataset.keys = shortcutLabel(shortcutOf(id));
      main.setAttribute("aria-label", name);
      const active = controller.tool === id;
      main.classList.toggle("on", active);
      main.setAttribute("aria-pressed", String(active));
    }
    const set = (wrap, on, icon, tipText) => {
      const b = wrap.querySelector(".drw-btn");
      b.innerHTML = svg(icon); b.dataset.tip = tipText; b.setAttribute("aria-label", tipText);
      b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
    };
    set(magnet, p.magnet !== "off", MGMT_ICONS.magnet, p.magnet === "off" ? "Magnet: off" : `Magnet: ${p.magnet}`);
    set(sticky, p.sticky, MGMT_ICONS.sticky, p.sticky ? "Stay in drawing mode: on" : "Stay in drawing mode: off");
    set(lock, p.lockAll, p.lockAll ? MGMT_ICONS.lock : MGMT_ICONS.unlock, p.lockAll ? "All drawings locked" : "Lock all drawings");
    set(hide, p.hideAll, p.hideAll ? MGMT_ICONS.eyeOff : MGMT_ICONS.eye, p.hideAll ? "Show all drawings" : "Hide all drawings");
    set(remove, false, MGMT_ICONS.trash, "Remove drawings");
    set(tree, isTreeOpen(), MGMT_ICONS.tree, "Object Tree: every drawing on this chart");
    set(keys, false, MGMT_ICONS.keys, "Keyboard shortcuts (?)");
    set(learn, isReviewOpen(), MGMT_ICONS.learn, p.learning ? "Review my analysis (Learning Assist is on)" : "Review my analysis");
  }
  refresh();

  return { el: bar, refresh, closeMenu, get menuOpen() { return !!menu; } };
}

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
