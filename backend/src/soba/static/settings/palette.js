// The command palette: type what you want, press Enter. It lists the same actions as the shortcuts
// page, plus settings, instruments, workspaces and pages. It can open an order ticket; it can't
// send an order.

import { esc } from "../marketwatch/ui.js";
import { allShortcuts, keysText } from "../shortcuts.js";
import { search } from "./search.js";
import { PRESETS } from "./workspaces.js";

const norm = (s) => String(s).toLowerCase();
/** Rank plain entries: { label, extra, group }. Every word must be somewhere. */
export function rank(entries, q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  return entries.map((e) => {
    const l = norm(e.label), all = `${l} ${norm(e.extra ?? "")} ${norm(e.group)}`;
    if (!words.every((w) => all.includes(w))) return [0, e];
    return [1 + words.reduce((s, w) => s + (l === w ? 12 : l.startsWith(w) ? 8 : l.includes(` ${w}`) ? 6 : l.includes(w) ? 4 : 1), 0), e];
  }).filter(([s]) => s).sort((a, b) => b[0] - a[0]).map(([, e]) => e);
}

export function createPalette(env) {
  const { app, ws, page } = env;
  let back = null;
  const uncover = () => { for (const x of document.querySelectorAll(".jr-ws:not([hidden]) .close, .ch-ws:not([hidden]) .close, .ac-ws:not([hidden]) .close")) x.click(); };
  const entries = () => [
    ...allShortcuts().filter((a) => a.run && a.palette !== false && a.id !== "app.palette").map((a) => ({ label: a.label, group: a.group, extra: a.search, keys: a.keys, run: () => { if (!a.id.startsWith("settings.")) uncover(); a.run(); } })),
    ...Object.values(app.state.instruments).map((i) => ({ label: i.symbol, group: "Instrument", extra: i.name, run: () => { uncover(); app.selectSymbol(i.symbol); } })),
    ...[...ws.list().map((d) => [d.id, d.name]), ...PRESETS.map((p) => [`preset:${p.id}`, p.name])].map(([id, name]) => ({ label: `Workspace: ${name}`, group: "Workspace", extra: "layout switch", run: () => { uncover(); ws.open(id).then((r) => env.say(`${r.name} is on screen.`, "info", { action: { label: "Undo", run: () => ws.back() } })).catch((e) => env.say(e.message, "warn")); } })),
  ];
  function close() { const b = back; back = null; b?.el.remove(); if (b?.before?.isConnected) b.before.focus?.(); }
  function open() {
    if (back) return close();
    const el = document.createElement("div"), before = document.activeElement;
    el.className = "st-pal-back"; back = { el, before };
    el.innerHTML = '<div class="st-pal" role="dialog" aria-modal="true" aria-label="Commands"><input type="text" role="combobox" aria-expanded="true" aria-controls="st-pal-list" aria-autocomplete="list" aria-label="Search commands, settings and instruments" placeholder="What do you want to do?" autocomplete="off" spellcheck="false"><ul id="st-pal-list" role="listbox" aria-label="Commands"></ul></div>';
    document.body.append(el);
    const input = el.querySelector("input"), ul = el.querySelector("ul"), all = entries();
    let list = [], sel = 0;
    const draw = () => {
      const q = input.value.trim();
      list = q ? [...rank(all, q).slice(0, 14), ...search(page().index, q, 8).map((e) => ({ label: e.title, group: `Setting, ${e.where}`, run: () => env.open(e.kind === "setting" ? { setting: e.id } : e.kind === "panel" ? { panel: e.id } : { category: e.id }) }))] : all.filter((e) => e.group === "Panels" || e.group === "Settings" || e.group === "Trading").slice(0, 16);
      sel = Math.max(0, Math.min(sel, list.length - 1));
      ul.innerHTML = list.map((e, i) => `<li role="option" id="st-pal-${i}" data-i="${i}" aria-selected="${i === sel}"><span class="grow">${esc(e.label)}<br><small>${esc(e.group)}${e.group === "Instrument" ? `, ${esc(e.extra)}` : ""}</small></span>${e.keys ? `<kbd>${esc(keysText(e.keys))}</kbd>` : ""}</li>`).join("") || `<li role="option" aria-disabled="true" style="cursor:default">Nothing found. Try “theme”, “journal” or the name of an instrument.</li>`;
      if (list.length) input.setAttribute("aria-activedescendant", `st-pal-${sel}`); else input.removeAttribute("aria-activedescendant");
      ul.querySelector(`#st-pal-${sel}`)?.scrollIntoView({ block: "nearest" });
    };
    const run = (e) => { if (!e) return; close(); e.run(); };
    input.oninput = () => { sel = 0; draw(); };
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + list.length) % Math.max(1, list.length); draw(); }
      else if (e.key === "Enter") { e.preventDefault(); run(list[sel]); }
      else if (e.key === "Tab") e.preventDefault();
    });
    el.onpointerdown = (e) => { if (e.target === el) close(); };
    ul.onclick = (e) => run(list[+e.target.closest("[data-i]")?.dataset.i]);
    draw(); input.focus();
  }
  return { open, close, get isOpen() { return !!back; } };
}
