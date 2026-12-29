// Chart type picker: the button in the chart header that shows the current chart type's icon, and
// the dropdown that lists every chart type (Candles, Line, Renko...) plus the current type's settings.
//
// Everything for this menu lives in this one file: its look (CSS), its HTML, keyboard handling,
// and saving your choice in the browser. It does NOT draw anything on the chart; it just tells the
// page "the user picked X with these settings" through onChange. chart-series.js does the drawing.
//
//   import { addChartTypePicker } from "/static/chart-type-picker.js";
//   const picker = addChartTypePicker(document.getElementById("ct-picker"), {
//     onChange: (typeId, options) => { ...redraw the chart... },
//     getInfo: () => "Brick size 0.25",   // optional: a line shown under the settings
//   });
//   picker.value            // the chosen type id, e.g. "candles"
//   picker.optionsFor(id)   // that type's saved settings
//
// Keyboard: Enter/Space/ArrowDown on the button opens the menu. In the menu, ArrowUp/ArrowDown move,
// Home/End jump to the first/last type, Enter or Space picks, Escape closes, Tab reaches settings.

import { CHART_TYPES, getChartType, isAvailable, loadPreference, sanitizeOptions } from "./chart-types.js";

const STORAGE_KEY = "soba.chartType.v1";

// ---- The look (CSS) -----------------------------------------------------------------------
// Same family as the timeframe picker: the button sits on the dark header, the dropdown is a white
// card with an orange top edge and orange highlights.
const CSS = `
  .ctp { --ctp-orange:var(--accent); --ctp-orange-dark:var(--accent-on-white); --ctp-orange-soft:var(--accent-wash); position:relative; display:flex; }
  .ctp-toggle { display:flex; align-items:center; gap:calc(4px*var(--d,1)); height:30px; padding:0 calc(6px*var(--d,1)) 0 calc(7px*var(--d,1)); border-radius:6px;
    background:transparent; border:1px solid transparent; color:var(--tx0); cursor:pointer; font:inherit; }
  .ctp-toggle:hover, .ctp-toggle[aria-expanded="true"] { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .ctp-toggle:focus-visible { outline:2px solid var(--ctp-orange); outline-offset:1px; }
  .ctp-toggle .ctp-icon { width:20px; height:20px; color:var(--ctp-orange); }
  .ctp-toggle .ctp-chev { width:12px; height:12px; transition:transform .15s; }
  .ctp-toggle[aria-expanded="true"] .ctp-chev { transform:rotate(180deg); }
  .ctp-icon { fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; flex:none; }

  /* position:fixed so the card floats above the chart canvas and is never clipped by it. The
     script places it under the button and keeps it inside the window. */
  .ctp-panel { position:fixed; z-index:30; width:270px; overflow-y:auto; overscroll-behavior:contain;
    background:#fff; color:#1d1f24; border-radius:12px; padding:calc(6px*var(--d,1));
    box-shadow:0 12px 32px rgba(0,0,0,.45); border-top:3px solid var(--ctp-orange); }
  .ctp-panel[hidden] { display:none; }
  .ctp-group + .ctp-group { border-top:1px solid #eceef2; margin-top:4px; padding-top:calc(4px*var(--d,1)); }
  .ctp-item { display:flex; align-items:center; gap:calc(10px*var(--d,1)); width:100%; padding:calc(7px*var(--d,1)) calc(10px*var(--d,1)); border:none; border-radius:8px;
    background:transparent; color:#1d1f24; font:inherit; font-size:calc(13px*var(--fs,1)); text-align:left; cursor:pointer; }
  .ctp-item .ctp-icon { width:20px; height:20px; color:var(--tx4); }
  .ctp-item:hover, .ctp-item:focus-visible { background:var(--ctp-orange-soft); outline:none; }
  .ctp-item:hover .ctp-icon, .ctp-item:focus-visible .ctp-icon { color:var(--ctp-orange-dark); }
  .ctp-item[aria-checked="true"] { background:var(--ctp-orange); color:#fff; font-weight:600; }
  .ctp-item[aria-checked="true"] .ctp-icon { color:#fff; }
  .ctp-item[aria-disabled="true"] { color:var(--tx2); cursor:not-allowed; background:transparent; }
  .ctp-item[aria-disabled="true"] .ctp-icon { color:var(--tx1); }
  .ctp-item .ctp-soon { margin-left:auto; font-size:calc(10px*var(--fs,1)); font-weight:600; letter-spacing:.03em; text-transform:uppercase;
    color:var(--tx2); border:1px solid var(--tx1); border-radius:4px; padding:1px calc(5px*var(--d,1)); }

  .ctp-settings { border-top:1px solid #eceef2; margin-top:4px; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)) calc(6px*var(--d,1)); font-size:calc(12px*var(--fs,1)); }
  .ctp-settings[hidden] { display:none; }
  .ctp-settings h3 { margin:0 0 6px; font-size:calc(11px*var(--fs,1)); font-weight:600; color:#8a8f99; text-transform:uppercase; letter-spacing:.04em; }
  .ctp-field { display:flex; align-items:center; justify-content:space-between; gap:calc(10px*var(--d,1)); margin:6px 0; }
  .ctp-field input, .ctp-field select { width:110px; padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)); border-radius:6px; border:1px solid #d9dce2;
    background:#fafafa; color:#1d1f24; font:inherit; }
  .ctp-field input:focus, .ctp-field select:focus { outline:none; border-color:var(--ctp-orange); box-shadow:0 0 0 3px var(--ctp-orange-soft); }
  .ctp-info { margin:6px 0 0; color:#8a8f99; }
`;

const CHEVRON = `<svg class="ctp-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
const icon = (type) => `<svg class="ctp-icon" viewBox="0 0 20 20" aria-hidden="true">${type.icon}</svg>`;
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

function addStylesOnce() {
  if (document.getElementById("chart-type-picker-css")) return;
  const style = document.createElement("style");
  style.id = "chart-type-picker-css";
  style.textContent = CSS;
  document.head.appendChild(style);
}

function load(storage) {
  try { return loadPreference(storage.getItem(STORAGE_KEY)); } catch { return loadPreference(null); }
}
function save(storage, prefs) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch { /* private mode: just don't save */ }
}

/**
 * Build the chart type picker inside `container`.
 * @param container  an empty element in the page header
 * @param options    { onChange(typeId, options), getInfo(): string, storage, tickSize(): number }
 * @returns { get value(), optionsFor(id), select(id), close() }
 */
export function addChartTypePicker(container, { onChange = () => {}, getInfo = () => "", storage = window.localStorage, tickSize = () => 0.01 } = {}) {
  addStylesOnce();
  const prefs = load(storage);
  container.classList.add("ctp");
  container.innerHTML = `
    <button class="ctp-toggle" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="ctp-panel"></button>
    <div class="ctp-panel" id="ctp-panel" role="dialog" aria-label="Chart type" hidden>
      <div class="ctp-menu" role="menu" aria-label="Chart types"></div>
      <div class="ctp-settings" aria-label="Chart type settings" hidden></div>
    </div>`;
  const toggle = container.querySelector(".ctp-toggle");
  const panel = container.querySelector(".ctp-panel");
  const menu = container.querySelector(".ctp-menu");
  const settings = container.querySelector(".ctp-settings");

  // Menu items, built once, grouped with a thin line between groups.
  for (const group of [...new Set(CHART_TYPES.map((t) => t.group))]) {
    const g = document.createElement("div");
    g.className = "ctp-group";
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", group);
    for (const t of CHART_TYPES.filter((x) => x.group === group)) {
      const ok = isAvailable(t);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ctp-item";
      b.dataset.type = t.id;
      b.tabIndex = -1;
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", "false");
      if (!ok) { b.setAttribute("aria-disabled", "true"); b.title = t.blocker; }
      b.innerHTML = `${icon(t)}<span>${escapeHtml(t.name)}</span>${ok ? "" : '<span class="ctp-soon">Soon</span>'}`;
      g.appendChild(b);
    }
    menu.appendChild(g);
  }
  const items = () => [...menu.querySelectorAll(".ctp-item")];
  const enabledItems = () => items().filter((b) => b.getAttribute("aria-disabled") !== "true");

  // ---- Drawing --------------------------------------------------------------------------------
  function renderToggle() {
    const t = getChartType(prefs.type);
    toggle.innerHTML = icon(t) + CHEVRON;
    toggle.title = "Chart type";
    toggle.setAttribute("aria-label", `Chart type: ${t.name}`);
  }

  function renderMenu() {
    for (const b of items()) b.setAttribute("aria-checked", String(b.dataset.type === prefs.type));
  }

  // Settings for the current type (only types that have options show this section).
  function renderSettings() {
    const t = getChartType(prefs.type);
    const specs = Object.entries(t.options ?? {});
    settings.hidden = specs.length === 0;
    if (!specs.length) { settings.innerHTML = ""; return; }
    const opts = prefs.options[t.id];
    const step = tickSize();
    settings.innerHTML = `<h3>${escapeHtml(t.name)} settings</h3>` + specs.map(([key, spec]) => {
      const id = `ctp-opt-${t.id}-${key}`;
      let input;
      if (spec.type === "choice") {
        input = `<select id="${id}" data-opt="${key}">${spec.choices.map(([v, label]) =>
          `<option value="${v}"${opts[key] === v ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>`;
      } else if (spec.type === "int") {
        input = `<input id="${id}" data-opt="${key}" type="number" inputmode="numeric" min="${spec.min}" max="${spec.max}" step="1" value="${opts[key]}">`;
      } else {
        input = `<input id="${id}" data-opt="${key}" type="number" inputmode="decimal" min="0" step="${step}" placeholder="auto" value="${opts[key] ?? ""}">`;
      }
      return `<div class="ctp-field"><label for="${id}">${escapeHtml(spec.label)}</label>${input}</div>`;
    }).join("") + `<p class="ctp-info" aria-live="polite"></p>`;
    settings.querySelector(".ctp-info").textContent = getInfo();
  }

  function render() { renderToggle(); renderMenu(); if (!panel.hidden) renderSettings(); }

  // ---- Placing the card -----------------------------------------------------------------------
  // Under the button, but always inside the window (phones included); scrolls if it's too tall.
  function place() {
    const r = toggle.getBoundingClientRect();
    const width = Math.min(270, window.innerWidth - 16);
    panel.style.width = width + "px";
    panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + "px";
    panel.style.top = r.bottom + 6 + "px";
    panel.style.maxHeight = Math.max(160, window.innerHeight - r.bottom - 16) + "px";
  }

  // ---- Actions --------------------------------------------------------------------------------
  /** `options`: also use these settings of the type (a workspace brings its own). */
  function select(id, options = null) {
    const t = getChartType(id);
    if (!t || !isAvailable(t)) return;
    const opts = options ? sanitizeOptions(t, options) : null;
    const changed = id !== prefs.type || (opts && JSON.stringify(opts) !== JSON.stringify(prefs.options[id] ?? {}));
    prefs.type = id;
    if (opts) prefs.options[id] = opts;
    save(storage, prefs);
    render();
    if (changed) onChange(id, prefs.options[id] ?? {});
  }

  function setOption(key, raw) {
    const t = getChartType(prefs.type);
    const spec = t.options[key];
    let v = raw;
    if (spec.type === "int") v = Number.parseInt(raw, 10);
    if (spec.type === "price") v = raw === "" ? null : Number(raw);
    // Bad input (letters, 0, out of range) falls back to the default instead of breaking the chart.
    prefs.options[t.id] = sanitizeOptions(t, { ...prefs.options[t.id], [key]: v });
    save(storage, prefs);
    onChange(t.id, prefs.options[t.id]);
    renderSettings();
  }

  function open({ focus = "current" } = {}) {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    renderMenu(); renderSettings(); place();
    const list = enabledItems();
    const target = focus === "last" ? list[list.length - 1] : list.find((b) => b.dataset.type === prefs.type) ?? list[0];
    target?.focus();
  }
  function close({ returnFocus = false } = {}) {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (returnFocus) toggle.focus();
  }

  // ---- Events -----------------------------------------------------------------------------------
  toggle.addEventListener("click", () => (panel.hidden ? open() : close()));
  toggle.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); open(); }
    if (e.key === "ArrowUp") { e.preventDefault(); open({ focus: "last" }); }
  });
  menu.addEventListener("click", (e) => {
    const b = e.target.closest(".ctp-item");
    if (!b || b.getAttribute("aria-disabled") === "true") return;
    select(b.dataset.type);
    close({ returnFocus: true });
  });
  menu.addEventListener("keydown", (e) => {
    const list = enabledItems();
    const i = list.indexOf(document.activeElement);
    const go = (j) => { e.preventDefault(); list[(j + list.length) % list.length].focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
  });
  settings.addEventListener("change", (e) => {
    const key = e.target.dataset?.opt;
    if (key) setOption(key, e.target.value);
  });
  // Escape closes the card; so does a click anywhere outside it, or resizing the window.
  container.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) { e.preventDefault(); close({ returnFocus: true }); }
  });
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !container.contains(e.target)) close();
  });
  window.addEventListener("resize", () => { if (!panel.hidden) place(); });

  render();
  return {
    get value() { return prefs.type; },
    optionsFor: (id) => ({ ...(prefs.options[id] ?? {}) }),
    select,
    close,
  };
}
