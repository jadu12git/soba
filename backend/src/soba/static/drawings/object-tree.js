// Object Tree: the list of every drawing on this chart (this market instance and symbol), top
// layer first. From here you can select, rename, show / hide, lock, delete, group and reorder
// drawings, including ones hidden on the current timeframe that you can't click on the chart.
//
// Every change goes through the controller, so each one is a single undo step.

import { getTool } from "./registry.js";
import { MGMT_ICONS, esc } from "./toolbar.js";
import { reorder, nextGroupName, visibleOn } from "./manage.js";

const CSS = `
  .drw-tree { position:absolute; z-index:8; left:10px; top:44px; width:290px; max-height:calc(100% - 60px); display:flex; flex-direction:column;
    background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
  .drw-tree .hd { display:flex; align-items:center; justify-content:space-between; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)) calc(4px*var(--d,1)); font-weight:600; font-size:calc(13px*var(--fs,1)); }
  .drw-tree .hd button { border:none; background:transparent; color:var(--tx3); font-size:calc(18px*var(--fs,1)); cursor:pointer; line-height:1; }
  .drw-tree .acts { display:flex; gap:2px; padding:2px calc(8px*var(--d,1)) calc(6px*var(--d,1)); border-bottom:1px solid var(--bg6); flex-wrap:wrap; }
  .drw-tree .acts button { height:26px; padding:0 calc(7px*var(--d,1)); border:1px solid var(--bg6); border-radius:6px; background:var(--bg4); color:var(--tx1); font:inherit; font-size:calc(11.5px*var(--fs,1)); cursor:pointer; }
  .drw-tree .acts button:disabled { opacity:.4; cursor:default; }
  .drw-tree ul { list-style:none; margin:0; padding:calc(4px*var(--d,1)); overflow:auto; }
  .drw-tree li { display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:calc(3px*var(--d,1)) calc(4px*var(--d,1)); border-radius:6px; }
  .drw-tree li.sel { background:color-mix(in srgb, var(--accent) 14%, transparent); }
  .drw-tree li.grp { color:var(--tx3); font-weight:600; }
  .drw-tree li.in { padding-left:20px; }
  .drw-tree li.off .nm { opacity:.5; }
  .drw-tree .nm { flex:1; min-width:0; display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:calc(3px*var(--d,1)) 2px; border:none; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }
  .drw-tree .nm span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .drw-tree .nm small { color:var(--tx3); font-weight:400; }
  .drw-tree svg { width:18px; height:18px; flex:none; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .drw-tree .ic { width:24px; height:24px; display:grid; place-items:center; border:none; border-radius:5px; background:transparent; color:var(--tx3); cursor:pointer; padding:0; }
  .drw-tree .ic:hover, .drw-tree .nm:hover { color:var(--ink); background:color-mix(in srgb, var(--ink) 6%, transparent); }
  .drw-tree .ic.on { color:var(--accent-fg); }
  .drw-tree button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .drw-tree input { flex:1; min-width:0; padding:calc(3px*var(--d,1)) calc(6px*var(--d,1)); border-radius:5px; border:1px solid var(--accent); background:var(--bg1); color:var(--tx0); font:inherit; }
  .drw-tree .empty { padding:calc(14px*var(--d,1)) calc(12px*var(--d,1)); color:var(--tx3); line-height:1.4; }
`;
const svg = (inner) => `<svg viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;

export function createObjectTree(wrap, { controller, store, getScope, getTimeframe, openSettings, onClose }) {
  if (!document.getElementById("drawings-tree-css")) {
    const s = document.createElement("style"); s.id = "drawings-tree-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  let panel = null, renaming = null;   // renaming: drawing id, or "g:<group>"

  const list = () => (getScope() ? store.inScope(getScope()) : []);
  const selected = () => new Set(controller.selected);

  function open() {
    if (panel) return;
    panel = document.createElement("div");
    panel.className = "drw-tree";
    // A region, not a dialog: undo, delete and the other chart shortcuts keep working in it.
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Object Tree");
    for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick", "wheel"]) panel.addEventListener(ev, (e) => e.stopPropagation());
    panel.addEventListener("keydown", keys);
    wrap.appendChild(panel);
    render();
    panel.querySelector(".nm, .hd button")?.focus();
  }
  function close() { panel?.remove(); panel = null; renaming = null; onClose?.(); }

  function keys(e) {
    if (renaming) return;
    if (e.key === "Escape") { e.stopPropagation(); close(); return; }
    const rows = [...panel.querySelectorAll(".nm")];
    const i = rows.indexOf(document.activeElement);
    if (e.key === "ArrowDown" && i >= 0) { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)].focus(); }
    if (e.key === "ArrowUp" && i >= 0) { e.preventDefault(); rows[Math.max(0, i - 1)].focus(); }
    if (e.key === "F2" && i >= 0) { e.preventDefault(); renaming = rows[i].dataset.id ?? `g:${rows[i].dataset.group}`; render(); }
  }

  // ---- actions --------------------------------------------------------------------------------
  function move(op) {
    const ids = controller.selected;
    const z = reorder(list(), ids, op);
    if (!z.size) return;
    const labels = { front: "Bring to front", back: "Send to back", forward: "Bring forward", backward: "Send backward" };
    // Reordering only changes z; locked drawings can still be reordered.
    controller.updateIds([...z.keys()], (x) => ({ ...x, z: z.get(x.id) }), labels[op], true);
  }
  function group() {
    const ids = controller.selected;
    if (ids.length < 2) return;
    const name = nextGroupName(list());
    controller.updateIds(ids, (x) => ({ ...x, group: name }), "Group drawings", true);
  }
  function ungroup() {
    const ids = controller.selected.filter((id) => store.get(id)?.group);
    controller.updateIds(ids, (x) => ({ ...x, group: null }), "Ungroup drawings", true);
  }
  const groupIds = (g) => list().filter((d) => d.group === g).map((d) => d.id);

  // ---- rendering --------------------------------------------------------------------------------
  function render() {
    if (!panel) return;
    const all = list(), sel = selected(), tf = getTimeframe();
    const focusKey = document.activeElement?.closest?.(".drw-tree") ? document.activeElement.dataset?.key : null;
    panel.innerHTML = `<div class="hd"><span>Object Tree <small style="color:var(--tx3);font-weight:400">${all.length} drawing${all.length === 1 ? "" : "s"}</small></span><button type="button" aria-label="Close Object Tree" data-key="close">×</button></div>` +
      `<div class="acts" role="toolbar" aria-label="Arrange">` +
      `<button type="button" data-act="group" ${sel.size < 2 ? "disabled" : ""} title="Group the selected drawings: they select, move, hide and lock together">Group</button>` +
      `<button type="button" data-act="ungroup" ${![...sel].some((id) => store.get(id)?.group) ? "disabled" : ""}>Ungroup</button>` +
      `<button type="button" data-act="front" ${!sel.size ? "disabled" : ""} aria-label="Bring to front" title="Bring to front">⤒</button>` +
      `<button type="button" data-act="forward" ${!sel.size ? "disabled" : ""} aria-label="Bring forward" title="Bring forward">↑</button>` +
      `<button type="button" data-act="backward" ${!sel.size ? "disabled" : ""} aria-label="Send backward" title="Send backward">↓</button>` +
      `<button type="button" data-act="back" ${!sel.size ? "disabled" : ""} aria-label="Send to back" title="Send to back">⤓</button></div>`;
    panel.querySelector(".hd button").onclick = close;
    for (const b of panel.querySelectorAll("[data-act]")) {
      b.onclick = () => ({ group, ungroup, front: () => move("front"), back: () => move("back"), forward: () => move("forward"), backward: () => move("backward") }[b.dataset.act]());
    }
    const ul = document.createElement("ul");
    ul.setAttribute("aria-label", "Drawings, top layer first");
    if (!all.length) ul.innerHTML = `<li class="empty">No drawings on this chart yet. Pick a tool on the left and click on the chart.</li>`;
    // Top layer first. A group shows once, where its top-most member is, with its members under it.
    const seen = new Set();
    for (const d of [...all].reverse()) {
      if (d.group) {
        if (seen.has(d.group)) continue;
        seen.add(d.group);
        ul.appendChild(groupRow(d.group, all.filter((x) => x.group === d.group), sel));
        for (const m of [...all].reverse().filter((x) => x.group === d.group)) ul.appendChild(row(m, sel, tf, true));
      } else ul.appendChild(row(d, sel, tf, false));
    }
    panel.appendChild(ul);
    if (focusKey) panel.querySelector(`[data-key="${CSS_ESC(focusKey)}"]`)?.focus();
    const inp = panel.querySelector("input");
    if (inp) { inp.focus(); inp.select(); }
  }

  function iconButton(key, icon, label, on, onClick) {
    const b = document.createElement("button");
    b.type = "button"; b.className = `ic${on ? " on" : ""}`; b.dataset.key = key;
    b.setAttribute("aria-label", label); b.title = label; b.setAttribute("aria-pressed", String(!!on));
    b.innerHTML = svg(icon);
    b.onclick = onClick;
    return b;
  }

  function nameEditor(li, value, save) {
    const input = document.createElement("input");
    input.value = value; input.maxLength = 80; input.setAttribute("aria-label", "New name");
    let done = false;
    const finish = (ok) => { if (done) return; done = true; renaming = null; if (ok) save(input.value.trim().slice(0, 80)); else render(); };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
    input.onblur = () => finish(true);
    li.appendChild(input);
  }

  function row(d, sel, tf, inGroup) {
    const t = getTool(d.type);
    const li = document.createElement("li");
    const on = visibleOn(d, tf);
    li.className = `${sel.has(d.id) ? "sel" : ""}${inGroup ? " in" : ""}${!d.visible || !on ? " off" : ""}`;
    const label = d.name || t?.name || d.type;
    if (renaming === d.id) {
      nameEditor(li, d.name || "", (name) => controller.updateIds([d.id], (x) => ({ ...x, name }), "Rename drawing", true));
    } else {
      const nm = document.createElement("button");
      nm.type = "button"; nm.className = "nm"; nm.dataset.id = d.id; nm.dataset.key = `n:${d.id}`;
      nm.setAttribute("aria-pressed", String(sel.has(d.id)));
      const notHere = !on ? ` <small>(not on ${esc(tf)})</small>` : "";
      nm.innerHTML = `${t ? svg(t.icon) : ""}<span>${esc(label)}${notHere}</span>`;
      nm.title = "Click to select, double-click to rename, Enter for settings";
      nm.onclick = (e) => controller.select([d.id], e.shiftKey || e.metaKey || e.ctrlKey);
      nm.ondblclick = () => { renaming = d.id; render(); };
      nm.onkeydown = (e) => { if (e.key === "Enter" && !e.repeat && on) { e.preventDefault(); controller.select([d.id]); openSettings(d.id); } };
      li.appendChild(nm);
    }
    li.appendChild(iconButton(`v:${d.id}`, d.visible ? MGMT_ICONS.eye : MGMT_ICONS.eyeOff, d.visible ? `Hide ${label}` : `Show ${label}`, !d.visible,
      () => controller.updateIds([d.id], (x) => ({ ...x, visible: !x.visible }), d.visible ? "Hide drawing" : "Show drawing", true)));
    li.appendChild(iconButton(`l:${d.id}`, d.locked ? MGMT_ICONS.lock : MGMT_ICONS.unlock, d.locked ? `Unlock ${label}` : `Lock ${label}`, d.locked,
      () => controller.updateIds([d.id], (x) => ({ ...x, locked: !x.locked }), d.locked ? "Unlock" : "Lock", true)));
    li.appendChild(iconButton(`x:${d.id}`, MGMT_ICONS.trash, `Delete ${label}`, false, () => {
      if (d.locked) return;
      controller.remove([d.id]);
    }));
    return li;
  }

  function groupRow(g, members, sel) {
    const li = document.createElement("li");
    li.className = `grp${members.every((m) => sel.has(m.id)) ? " sel" : ""}`;
    const ids = members.map((m) => m.id);
    const allVisible = members.every((m) => m.visible), allLocked = members.every((m) => m.locked);
    if (renaming === `g:${g}`) {
      nameEditor(li, g, (name) => {
        if (!name || name === g) { render(); return; }
        controller.updateIds(ids, (x) => ({ ...x, group: name }), "Rename group", true);
      });
    } else {
      const nm = document.createElement("button");
      nm.type = "button"; nm.className = "nm"; nm.dataset.group = g; nm.dataset.key = `g:${g}`;
      nm.innerHTML = `${svg('<path d="M4 8h7l2 2h11v12H4z"/>')}<span>${esc(g)} <small>(${members.length})</small></span>`;
      nm.title = "Click to select the group, double-click to rename";
      nm.onclick = () => controller.select(groupIds(g));
      nm.ondblclick = () => { renaming = `g:${g}`; render(); };
      li.appendChild(nm);
    }
    li.appendChild(iconButton(`gv:${g}`, allVisible ? MGMT_ICONS.eye : MGMT_ICONS.eyeOff, allVisible ? `Hide ${g}` : `Show ${g}`, !allVisible,
      () => controller.updateIds(ids, (x) => ({ ...x, visible: !allVisible }), allVisible ? "Hide group" : "Show group", true)));
    li.appendChild(iconButton(`gl:${g}`, allLocked ? MGMT_ICONS.lock : MGMT_ICONS.unlock, allLocked ? `Unlock ${g}` : `Lock ${g}`, allLocked,
      () => controller.updateIds(ids, (x) => ({ ...x, locked: !allLocked }), allLocked ? "Unlock group" : "Lock group", true)));
    li.appendChild(iconButton(`gx:${g}`, MGMT_ICONS.trash, `Delete ${g}`, false, () => controller.remove(members.filter((m) => !m.locked).map((m) => m.id), "Delete group")));
    return li;
  }

  return {
    open, close,
    toggle() { if (panel) close(); else open(); },
    get isOpen() { return !!panel; },
    refresh() { if (panel && !renaming) render(); },
  };
}

const CSS_ESC = (s) => (window.CSS?.escape ? window.CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&"));
