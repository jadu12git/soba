// Keyboard shortcuts: a searchable list of every drawing shortcut, where you can change or remove
// a tool's shortcut. Open it with "?" or the keyboard button at the bottom of the toolbar.
//
// Tool shortcuts always use Option (Mac) / Alt, plus a letter or digit and optionally Shift, so
// they never get in the way of typing. Your choices are saved in soba.drawingPrefs.v1.

import { allShortcuts, shortcutText } from "../shortcuts.js";
import { allTools, getTool } from "./registry.js";
import { shortcutLabel, esc, ALT, MOD } from "./toolbar.js";
import { effectiveShortcuts, findConflict, comboFromEvent } from "./manage.js";

const CSS = `
  .drw-keys { position:absolute; z-index:9; left:50%; top:20px; transform:translateX(-50%); width:440px; max-width:calc(100% - 20px); max-height:calc(100% - 40px);
    display:flex; flex-direction:column; background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 16px 40px rgba(0,0,0,.55); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
  .drw-keys .hd { display:flex; align-items:center; justify-content:space-between; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1)) calc(4px*var(--d,1)); font-weight:600; font-size:calc(13.5px*var(--fs,1)); }
  .drw-keys .hd button { border:none; background:transparent; color:var(--tx3); font-size:calc(18px*var(--fs,1)); cursor:pointer; }
  .drw-keys input[type=search] { margin:4px 12px 6px; padding:calc(7px*var(--d,1)) calc(9px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg1); color:var(--tx0); font:inherit; }
  .drw-keys input:focus-visible, .drw-keys button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .drw-keys .body { overflow:auto; padding:0 calc(12px*var(--d,1)) calc(6px*var(--d,1)); }
  .drw-keys h5 { margin:10px 0 4px; font-size:calc(11px*var(--fs,1)); color:var(--tx3); text-transform:uppercase; letter-spacing:.05em; }
  .drw-keys .r { display:flex; align-items:center; gap:calc(8px*var(--d,1)); padding:calc(4px*var(--d,1)) 0; border-bottom:1px solid var(--bg4); }
  .drw-keys .r .n { flex:1; }
  .drw-keys kbd { min-width:44px; text-align:center; padding:2px calc(6px*var(--d,1)); border-radius:5px; border:1px solid var(--bg6); background:var(--bg1); color:var(--tx0); font:inherit; font-size:calc(11.5px*var(--fs,1)); }
  .drw-keys kbd.none { color:var(--tx4); }
  .drw-keys .r button { padding:calc(3px*var(--d,1)) calc(8px*var(--d,1)); border-radius:5px; border:1px solid var(--bg6); background:var(--bg4); color:var(--tx1); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
  .drw-keys .r.wait kbd { border-color:var(--accent); color:var(--accent-fg); }
  .drw-keys .msg { margin:4px 12px; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border-radius:5px; background:color-mix(in srgb, var(--warn) 14%, transparent); border-left:3px solid var(--warn); line-height:1.4; }
  .drw-keys .msg[hidden] { display:none; }
  .drw-keys .ft { display:flex; justify-content:space-between; align-items:center; padding:calc(8px*var(--d,1)) calc(12px*var(--d,1)); border-top:1px solid var(--bg6); color:var(--tx3); }
  .drw-keys .ft button { padding:calc(5px*var(--d,1)) calc(10px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); font:inherit; cursor:pointer; }
`;

/** Shortcuts that aren't tools (fixed). */
export const GENERAL_SHORTCUTS = [
  ["Esc", "Cancel what you're drawing, then deselect, then go back to your cursor"],
  ["Del / ⌫", "Delete the selected drawings"],
  [`${MOD}Z`, "Undo"], [`${MOD}⇧Z`, "Redo"], [`${MOD}D`, "Duplicate the selected drawings"],
  ["Enter", "Finish a polygon, polyline or path; keep a ruler measurement"],
  ["Shift + drag", "Quick ruler, with no tool selected"],
  [`Hold ${ALT.replace("+", "")}`, "Place a point freely (no magnet, no FVG assist)"],
  ["Double-click", "Edit a text, note or label; finish a polygon"],
  ["↑ / ↓, Enter", "In Market Watch: move between instruments, open one on the chart"],
  ["?", "This list"],
];
/** What the rest of SOBA uses now (Settings > Keyboard Shortcuts), so a tool can't take it. */
const reserved = () => allShortcuts().filter((a) => !a.tool && /^Alt\+(Shift\+)?(Key|Digit)/.test(a.keys))
  .map((a) => ({ code: a.keys.split("+").at(-1), alt: true, shift: a.keys.includes("Shift"), what: a.label }));

export function createShortcutsDialog(wrap, { prefs, onClose }) {
  if (!document.getElementById("drawings-keys-css")) {
    const s = document.createElement("style"); s.id = "drawings-keys-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  let panel = null, waiting = null, query = "";
  const map = () => effectiveShortcuts(allTools(), prefs.get().shortcuts);
  const setOverride = (patch) => prefs.set({ shortcuts: { ...prefs.get().shortcuts, ...patch } });

  function open() {
    if (panel) return;
    panel = document.createElement("div");
    panel.className = "drw-keys";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Keyboard shortcuts");
    for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick", "wheel"]) panel.addEventListener(ev, (e) => e.stopPropagation());
    panel.addEventListener("keydown", onKey);
    panel.innerHTML = `<div class="hd"><span>Keyboard shortcuts</span><button type="button" aria-label="Close">×</button></div>` +
      `<input type="search" placeholder="Search tools and shortcuts" aria-label="Search shortcuts"><div class="msg" role="status" hidden></div><div class="body"></div>` +
      `<div class="ft"><span>Tool shortcuts use ${esc(ALT.replace("+", ""))} + a letter.</span><button type="button" class="reset">Reset all</button></div>`;
    panel.querySelector(".hd button").onclick = close;
    const search = panel.querySelector("input");
    search.oninput = () => { query = search.value; renderList(); };
    panel.querySelector(".reset").onclick = () => { prefs.set({ shortcuts: {} }); say("All tool shortcuts are back to their defaults."); renderList(); };
    wrap.appendChild(panel);
    renderList();
    search.focus();
  }
  function close() { panel?.remove(); panel = null; waiting = null; onClose?.(); }
  function say(text) { const m = panel?.querySelector(".msg"); if (!m) return; m.textContent = text; m.hidden = !text; }

  function onKey(e) {
    if (waiting) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") { waiting = null; say(""); renderList(); return; }
      if (["Alt", "Shift", "Meta", "Control"].includes(e.key)) return;
      const sc = comboFromEvent(e);
      if (!sc) { say(`Hold ${ALT.replace("+", "")} and press a letter or digit (Shift is optional). Esc cancels.`); return; }
      const c = findConflict(sc, map(), waiting, reserved());
      if (c?.reserved) { say(`${shortcutLabel(sc)} is used by the chart (${c.reserved}). Try another key.`); return; }
      const patch = { [waiting]: sc };
      if (c?.id) patch[c.id] = null;   // moved from that tool, which now has none
      setOverride(patch);
      say(c?.id ? `${shortcutLabel(sc)} now picks ${getTool(waiting).name}. ${getTool(c.id).name} has no shortcut any more.` : `${shortcutLabel(sc)} now picks ${getTool(waiting).name}.`);
      waiting = null;
      renderList();
      return;
    }
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  }

  function renderList() {
    if (!panel) return;
    const body = panel.querySelector(".body");
    const q = query.trim().toLowerCase();
    const m = map(), over = prefs.get().shortcuts;
    const tools = allTools().filter((t) => t.kind !== "cursor" || t.shortcut || m.has(t.id))
      .filter((t) => !q || t.name.toLowerCase().includes(q) || shortcutLabel(m.get(t.id)).toLowerCase().includes(q));
    const general = GENERAL_SHORTCUTS.filter(([k, w]) => !q || k.toLowerCase().includes(q) || w.toLowerCase().includes(q));
    body.innerHTML = (tools.length ? "<h5>Tools</h5>" : "") + tools.map((t) => {
      const sc = m.get(t.id), mine = Object.prototype.hasOwnProperty.call(over, t.id);
      const kb = waiting === t.id ? "press keys…" : sc ? esc(shortcutLabel(sc)) : "none";
      return `<div class="r${waiting === t.id ? " wait" : ""}"><span class="n">${esc(t.name)}</span><kbd class="${sc ? "" : "none"}">${kb}</kbd>` +
        `<button type="button" data-ch="${esc(t.id)}" aria-label="Change shortcut for ${esc(t.name)}">Change</button>` +
        (sc ? `<button type="button" data-rm="${esc(t.id)}" aria-label="Remove shortcut for ${esc(t.name)}">Remove</button>` : "") +
        (mine ? `<button type="button" data-df="${esc(t.id)}" aria-label="Default shortcut for ${esc(t.name)}">Default</button>` : "") + "</div>";
    }).join("") + (general.length ? "<h5>General</h5>" : "") + general.map(([k, w]) => `<div class="r"><span class="n">${esc(w)}</span><kbd>${esc(k)}</kbd></div>`).join("");
    if (!tools.length && !general.length) body.innerHTML = `<p style="color:var(--tx3)">Nothing matches “${esc(query)}”.</p>`;
    for (const b of body.querySelectorAll("[data-ch]")) b.onclick = () => { waiting = b.dataset.ch; say(`Press the new shortcut for ${getTool(waiting).name}: hold ${ALT.replace("+", "")} and press a letter. Esc cancels.`); renderList(); panel.querySelector(".r.wait button")?.focus(); };
    for (const b of body.querySelectorAll("[data-rm]")) b.onclick = () => { setOverride({ [b.dataset.rm]: null }); renderList(); };
    for (const b of body.querySelectorAll("[data-df]")) b.onclick = () => {
      const id = b.dataset.df, def = getTool(id).shortcut;
      const c = def ? findConflict({ code: def.code, alt: true, shift: !!def.shift }, map(), id, reserved()) : null;
      if (c?.id) { say(`The default, ${shortcutLabel(def)}, is now used by ${getTool(c.id).name}. Change that one first.`); return; }
      const rest = { ...prefs.get().shortcuts }; delete rest[id];
      prefs.set({ shortcuts: rest }); renderList();
    };
  }

  return { open, close, toggle() { if (panel) close(); else open(); }, get isOpen() { return !!panel; } };
}
