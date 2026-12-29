// Drawing settings panel: opened with the gear on the context toolbar (or by double-clicking a
// drawing in the Object Tree). Tabs: the tool's own Settings (a tool lists them with `fields(d)`,
// see tools-fib.js and tools-position.js), Style (with named presets), Coordinates (exact time
// and price of every point) and Visibility (which timeframes it shows on).
//
// Field types:
//   number    { key, label, min, step }   step "tick" = the instrument's tick, "spec" = its quantity step
//   select    { key, label, options: [[value, label], ...] }
//   checkbox  { key, label }
//   text      { key, label }                 a short line of text (labels)
//   color, time (UTC text), presets, tfs      used by the Style / Coordinates / Visibility tabs
//   levels    { key, label, presets }     Fibonacci level editor with presets
//   info      { text }                    a sentence of explanation
//   plan      {}                          the position plan breakdown (Long / Short)
// `key` is a path into the drawing: "settings.balance", "anchors.0.p"...
// Each change is one undo step (controller.updateSelected).

import { getTool } from "./registry.js";
import { sanitizeLevels, levelLabel } from "./fib.js";
import { planFor } from "./tools-position.js";
import { fmtMoney, fmtQty } from "./risk.js";
import { esc } from "./toolbar.js";
import { roundToTick } from "./coords.js";
import { TIMEFRAMES, visibleOn, sanitizeTfs, fmtUtc, parseUtc, pickStyle } from "./manage.js";

const CSS = `
  .drw-set { position:absolute; z-index:8; width:320px; max-height:calc(100% - 20px); overflow:auto; padding:calc(10px*var(--d,1)) calc(12px*var(--d,1));
    background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(12.5px*var(--fs,1)); }
  .drw-set .hd { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; font-weight:600; font-size:calc(13px*var(--fs,1)); }
  .drw-set .hd button { border:none; background:transparent; color:var(--tx3); font-size:calc(18px*var(--fs,1)); cursor:pointer; line-height:1; }
  .drw-set label.f { display:flex; align-items:center; justify-content:space-between; gap:calc(10px*var(--d,1)); margin:6px 0; color:var(--tx1); }
  .drw-set label.c { display:flex; align-items:center; gap:calc(8px*var(--d,1)); margin:6px 0; color:var(--tx1); cursor:pointer; }
  .drw-set input[type=number], .drw-set select, .drw-set input[type=text] { width:150px; padding:calc(5px*var(--d,1)) calc(7px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6);
    background:var(--bg1); color:var(--tx0); font:inherit; }
  .drw-set input:focus-visible, .drw-set select:focus-visible, .drw-set button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .drw-set input[type=checkbox] { accent-color:var(--accent); }
  .drw-set .info { color:var(--tx3); margin:4px 0 8px; line-height:1.4; }
  .drw-set .lv { display:grid; grid-template-columns:20px 1fr 30px 24px; gap:calc(6px*var(--d,1)); align-items:center; margin:3px 0; }
  .drw-set .lv input[type=number] { width:100%; }
  .drw-set .lv input[type=color] { width:28px; height:24px; padding:0; border:none; background:none; }
  .drw-set .btn { padding:calc(5px*var(--d,1)) calc(9px*var(--d,1)); border-radius:6px; border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); font:inherit; cursor:pointer; }
  .drw-set .row { display:flex; gap:calc(6px*var(--d,1)); align-items:center; margin:8px 0; flex-wrap:wrap; }
  .drw-set .x { border:none; background:transparent; color:var(--tx3); cursor:pointer; font-size:calc(15px*var(--fs,1)); }
  .drw-set h5 { margin:12px 0 4px; font-size:calc(11px*var(--fs,1)); color:var(--tx3); text-transform:uppercase; letter-spacing:.05em; }
  .drw-set table { width:100%; border-collapse:collapse; }
  .drw-set td { padding:2px 0; } .drw-set td:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  .drw-set .warn { background:color-mix(in srgb, var(--warn) 14%, transparent); border-left:3px solid var(--warn); padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); margin:6px 0; border-radius:4px; line-height:1.4; }
  .drw-set .tabs { display:flex; gap:2px; margin:8px 0 6px; border-bottom:1px solid var(--bg6); }
  .drw-set .tabs button { padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border:none; border-bottom:2px solid transparent; background:transparent; color:var(--tx3); font:inherit; cursor:pointer; }
  .drw-set .tabs button[aria-selected="true"] { color:var(--accent-fg); border-bottom-color:var(--accent); }
  .drw-set .tfs { display:grid; grid-template-columns:repeat(4, 1fr); }
  .drw-set input[type=color] { width:40px; height:26px; padding:0; border:1px solid #2e3442; border-radius:6px; background:none; }
  .drw-set input[aria-invalid="true"] { border-color:var(--down); }
  .drw-set .bad { background:color-mix(in srgb, var(--down) 14%, transparent); border-left-color:var(--down); }
`;

function setPath(obj, path, value) {
  const keys = path.split(".");
  const out = structuredClone(obj);
  let o = out;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
  o[keys[keys.length - 1]] = value;
  return out;
}
const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);

export function createSettingsPanel(wrap, { controller, store, prefs, getApi, getTimeframe }) {
  if (!document.getElementById("drawings-set-css")) {
    const s = document.createElement("style"); s.id = "drawings-set-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  let panel = null, openId = null;

  const update = (fn, label) => controller.updateSelected(fn, label);

  function close() {
    const had = panel?.contains(document.activeElement);
    panel?.remove(); panel = null; openId = null; sig = "";
    if (had) wrap.querySelector(".drw-ctx button")?.focus();
  }

  function open(id, startTab = null) {
    close();
    openId = id;
    tab = startTab;
    panel = document.createElement("div");
    panel.className = "drw-set";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Drawing settings");
    for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick", "wheel"]) panel.addEventListener(ev, (e) => e.stopPropagation());
    panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
    wrap.appendChild(panel);
    render();
    panel.querySelector("input, select, button")?.focus();
  }

  // Tabs: the tool's own settings (if it has any), Style, Coordinates, Visibility.
  let tab = null;
  function tabsFor(tool) {
    return [...(tool.fields ? [["settings", "Settings"]] : []), ["style", "Style"], ["coords", "Coordinates"], ["vis", "Visibility"]];
  }

  function fieldsFor(d, tool, api) {
    const caps = tool.caps ?? {};
    if (tab === "settings") return tool.fields(d);
    if (tab === "style") {
      const f = [];
      if (!caps.noStyle && !caps.noColor) f.push({ key: "style.color", type: "color", label: "Color" });
      if (!caps.noStyle && !caps.noLine && d.style.width !== undefined && d.type !== "text" && d.type !== "symbol") {
        f.push({ key: "style.width", type: "select", label: "Line width", num: true, options: (caps.widths ?? [1, 2, 3, 4]).map((w) => [w, `${w} px`]) });
        if (!caps.noDash) f.push({ key: "style.dash", type: "select", label: "Line style", options: [["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]] });
      }
      if (caps.fill) {
        f.push({ key: "style.fill", type: "checkbox", label: "Background fill" });
        f.push({ key: "style.fillOpacity", type: "number", label: "Fill opacity (0 to 1)", min: 0, max: 1, step: 0.05 });
      }
      if (caps.fontSize) {
        f.push({ key: "style.fontSize", type: "number", label: "Text size", min: 9, max: 48, step: 1 });
        f.push({ key: "style.bold", type: "checkbox", label: "Bold" });
      }
      if (caps.size) f.push({ key: "style.size", type: "number", label: "Size", min: 12, max: 96, step: 4 });
      f.push({ type: "presets" });
      return f;
    }
    if (tab === "coords") {
      if (tool.moveBy) return [{ type: "info", text: "This note is pinned to the screen, not to a time and price. Drag it to move it." }];
      const f = [{ type: "info", text: "Times are simulated UTC, like the chart. Prices round to the instrument's tick." }];
      d.anchors.forEach((a, i) => {
        const n = d.anchors.length > 1 ? ` ${i + 1}` : "";
        f.push({ key: `anchors.${i}.t`, type: "time", label: `Point${n} time` });
        f.push({ key: `anchors.${i}.p`, type: "number", label: `Point${n} price`, step: "tick" });
      });
      return f;
    }
    return [{ type: "tfs" }, { key: "visible", type: "checkbox", label: "Visible", always: true }];
  }

  let sig = "";
  function render() {
    if (!panel) return;
    const d = store.get(openId), tool = d && getTool(d.type);
    if (!d || !tool) { close(); return; }
    const api = getApi();
    const tabs = tabsFor(tool);
    if (!tabs.some(([k]) => k === tab)) tab = tabs[0][0];
    const fields = fieldsFor(d, tool, api);
    // Same fields as last time: update the values in place, so the input you're typing in (or
    // tabbing to) keeps its focus. Only a different set of fields rebuilds the panel.
    const nextSig = JSON.stringify([d.id, tab, d.locked, fields.map((f) => [f.type, f.key]), fields.some((f) => f.type === "levels") ? getPath(d, "settings.levels") : 0,
      tab === "style" ? Object.keys(prefs.get().stylePresets?.[d.type] ?? {}) : 0]);
    if (nextSig === sig) {
      for (const el of panel.querySelectorAll("[data-key]")) {
        if (el === document.activeElement || el.dataset.key.startsWith("lv")) continue;
        const v = getPath(d, el.dataset.key);
        if (el.type === "checkbox") el.checked = el.dataset.tf ? visibleOn(d, el.dataset.tf) : !!v;
        else el.value = el.dataset.fmt === "utc" ? fmtUtc(v) : v ?? "";
      }
      const old = panel.querySelector(".plan");
      if (old) old.replaceWith(planView(d, api));
      return;
    }
    sig = nextSig;
    panel.innerHTML = `<div class="hd"><span>${esc(tool.name)}</span><button type="button" aria-label="Close">×</button></div>` +
      `<label class="f">Name <input type="text" maxlength="80" data-key="name" placeholder="${esc(tool.name)}" value="${esc(d.name ?? "")}"></label>` +
      `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join("")}</div>`;
    panel.querySelector(".hd button").onclick = close;
    const name = panel.querySelector('[data-key="name"]');
    name.onchange = () => controller.updateIds([d.id], (x) => ({ ...x, name: name.value.trim().slice(0, 80) }), "Rename drawing", true);
    for (const b of panel.querySelectorAll("[data-tab]")) b.onclick = () => { tab = b.dataset.tab; sig = ""; render(); panel.querySelector(`[data-tab="${tab}"]`)?.focus(); };
    if (d.locked) { const w = document.createElement("div"); w.className = "warn"; w.textContent = "This drawing is locked. Unlock it (lock button on the bar above it) to change it."; panel.appendChild(w); }
    for (const f of fields) panel.appendChild(field(f, d, tool, api));
    // Sit at the top right of the chart, clear of the price scale.
    panel.style.right = "70px"; panel.style.top = "10px";
  }

  function field(f, d, tool, api) {
    const box = document.createElement("div");
    const set = (fn, label) => (f.always ? controller.updateIds([d.id], fn, label, true) : update(fn, label));
    if (f.type === "info") { box.className = "info"; box.textContent = f.text; return box; }
    if (f.type === "plan") return planView(d, api);
    if (f.type === "levels") return levelsEditor(f, d, tool);
    if (f.type === "presets") return presetsRow(d);
    if (f.type === "tfs") return tfsEditor(d);
    const val = getPath(d, f.key);
    if (f.type === "checkbox") {
      box.innerHTML = `<label class="c"><input type="checkbox" data-key="${esc(f.key)}" ${val ? "checked" : ""}> ${esc(f.label)}</label>`;
      box.querySelector("input").onchange = (e) => set((x) => setPath(x, f.key, e.target.checked), f.label);
      return box;
    }
    if (f.type === "select") {
      box.innerHTML = `<label class="f">${esc(f.label)} <select data-key="${esc(f.key)}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
      box.querySelector("select").onchange = (e) => update((x) => setPath(x, f.key, f.num ? +e.target.value : e.target.value), f.label);
      return box;
    }
    if (f.type === "text") {
      box.innerHTML = `<label class="f">${esc(f.label)} <input type="text" maxlength="80" data-key="${esc(f.key)}" value="${esc(val ?? "")}"></label>`;
      const input = box.querySelector("input");
      input.onchange = () => update((x) => setPath(x, f.key, input.value.slice(0, 80)), f.label);
      return box;
    }
    if (f.type === "color") {
      box.innerHTML = `<label class="f">${esc(f.label)} <input type="color" data-key="${esc(f.key)}" value="${esc(/^#[0-9a-f]{6}$/i.test(val ?? "") ? val : "#ff7a1a")}"></label>`;
      box.querySelector("input").onchange = (e) => update((x) => setPath(x, f.key, e.target.value), "Change color");
      return box;
    }
    if (f.type === "time") {
      box.innerHTML = `<label class="f">${esc(f.label)} <input type="text" data-key="${esc(f.key)}" data-fmt="utc" value="${esc(fmtUtc(val))}" placeholder="YYYY-MM-DD HH:MM"></label>`;
      const input = box.querySelector("input");
      input.onchange = () => {
        const t = parseUtc(input.value);
        if (t === null) { input.setAttribute("aria-invalid", "true"); input.value = fmtUtc(val); return; }
        input.removeAttribute("aria-invalid");
        update((x) => setPath(x, f.key, t), "Move point");
      };
      return box;
    }
    // number
    const step = f.step === "tick" ? api.tick : f.step === "spec" ? api.trading.qtyStep : f.step ?? "any";
    box.innerHTML = `<label class="f">${esc(f.label)} <input type="number" data-key="${esc(f.key)}" value="${val ?? ""}" step="${step}" ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""}></label>`;
    const input = box.querySelector("input");
    input.onchange = () => {
      let v = +input.value;
      if (input.value === "" || !Number.isFinite(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max)) { input.setAttribute("aria-invalid", "true"); input.value = val ?? ""; return; }
      input.removeAttribute("aria-invalid");
      if (f.step === "tick") v = roundToTick(v, api.tick);
      update((x) => setPath(x, f.key, v), f.label);
    };
    return box;
  }

  // Timeframe checkboxes: which timeframes this drawing shows on.
  function tfsEditor(d) {
    const box = document.createElement("div");
    box.innerHTML = `<h5>Show on timeframes</h5><div class="tfs">${TIMEFRAMES.map((t) => `<label class="c"><input type="checkbox" data-key="tfs" data-tf="${t}" ${visibleOn(d, t) ? "checked" : ""}> ${t}</label>`).join("")}</div>` +
      `<div class="row"><button type="button" class="btn all">All</button><button type="button" class="btn only">Only this timeframe</button></div>` +
      `<p class="info">A drawing hidden on this timeframe disappears from the chart until you switch to one it shows on. The Object Tree still lists it.</p>`;
    const save = (tfs) => controller.updateIds([d.id], (x) => ({ ...x, tfs: sanitizeTfs(tfs) }), "Change timeframes", true);
    for (const cb of box.querySelectorAll("[data-tf]")) {
      cb.onchange = () => save([...box.querySelectorAll("[data-tf]")].filter((x) => x.checked).map((x) => x.dataset.tf));
    }
    box.querySelector(".all").onclick = () => save(null);
    box.querySelector(".only").onclick = () => { const tf = getTimeframe?.(); if (tf) save([tf]); };
    return box;
  }

  // Named styles for this tool: apply one, or save the current look under a name.
  function presetsRow(d) {
    const box = document.createElement("div");
    const mine = prefs.get().stylePresets?.[d.type] ?? {};
    box.innerHTML = `<h5>Style presets</h5><div class="row">` +
      `<select aria-label="Apply a style preset"><option value="">Apply preset…</option>${Object.keys(mine).map((k) => `<option>${esc(k)}</option>`).join("")}</select>` +
      `<button type="button" class="btn save">Save as preset</button>${Object.keys(mine).length ? '<button type="button" class="btn del">Delete preset…</button>' : ""}</div>`;
    const sel = box.querySelector("select");
    sel.onchange = () => { const s = mine[sel.value]; if (s) update((x) => ({ ...x, style: { ...x.style, ...s } }), `Apply style ${sel.value}`); };
    const row = box.querySelector(".row");
    box.querySelector(".save").onclick = () => {
      row.innerHTML = `<input type="text" maxlength="40" placeholder="Preset name" aria-label="Preset name"><button type="button" class="btn">Save</button>`;
      const name = row.querySelector("input");
      name.focus();
      const go = () => {
        const n = name.value.trim();
        if (!n) return;
        const all = prefs.get().stylePresets ?? {};
        prefs.set({ stylePresets: { ...all, [d.type]: { ...(all[d.type] ?? {}), [n]: pickStyle(store.get(d.id)?.style) } } });
        sig = ""; render();
      };
      row.querySelector("button").onclick = go;
      name.onkeydown = (e) => { if (e.key === "Enter") go(); };
    };
    box.querySelector(".del")?.addEventListener("click", () => {
      const n = sel.value;
      if (!n) { sel.focus(); sel.setAttribute("aria-invalid", "true"); return; }
      const all = prefs.get().stylePresets ?? {};
      const rest = { ...(all[d.type] ?? {}) }; delete rest[n];
      prefs.set({ stylePresets: { ...all, [d.type]: rest } });
      sig = ""; render();
    });
    return box;
  }
  function levelsEditor(f, d, tool) {
    const box = document.createElement("div");
    const levels = getPath(d, f.key) ?? [];
    const save = (next, label = "Change Fibonacci levels") => update((x) => setPath(x, f.key, sanitizeLevels(next)), label);
    box.innerHTML = `<h5>${esc(f.label)}</h5>`;
    levels.forEach((l, i) => {
      const row = document.createElement("div");
      row.className = "lv";
      row.innerHTML = `<input type="checkbox" ${l.on ? "checked" : ""} aria-label="Show level ${esc(levelLabel(l.v))}">` +
        `<input type="number" step="0.001" value="${l.v}" aria-label="Level value" data-key="lv${i}">` +
        `<input type="color" value="${esc(l.color)}" aria-label="Level color">` +
        `<button type="button" class="x" aria-label="Remove level ${esc(levelLabel(l.v))}">×</button>`;
      const [on, num, col, del] = row.children;
      on.onchange = () => save(levels.map((x, j) => (j === i ? { ...x, on: on.checked } : x)), on.checked ? "Show level" : "Hide level");
      num.onchange = () => { if (Number.isFinite(+num.value) && num.value !== "") save(levels.map((x, j) => (j === i ? { ...x, v: +num.value } : x))); };
      col.onchange = () => save(levels.map((x, j) => (j === i ? { ...x, color: col.value } : x)), "Level color");
      del.onclick = () => save(levels.filter((_, j) => j !== i), "Remove level");
      box.appendChild(row);
    });
    const kind = f.presets;
    const user = prefs.get().fibPresets?.[kind] ?? {};
    const all = { ...(tool.presets ?? {}), ...user };
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<button type="button" class="btn add">+ Add level</button>` +
      `<select aria-label="Level presets"><option value="">Presets…</option>${Object.keys(all).map((k) => `<option>${esc(k)}</option>`).join("")}</select>` +
      `<button type="button" class="btn savep">Save as preset</button>`;
    row.querySelector(".add").onclick = () => {
      const max = levels.length ? Math.max(...levels.map((l) => l.v)) : 0;
      save([...levels, { v: +(max + 0.5).toFixed(3), on: true }], "Add level");
    };
    row.querySelector("select").onchange = (e) => {
      const p = all[e.target.value];
      if (p) save(p.map((v) => ({ v, on: true })), `Use preset ${e.target.value}`);
    };
    row.querySelector(".savep").onclick = () => {
      row.innerHTML = `<input type="text" maxlength="40" placeholder="Preset name" aria-label="Preset name"><button type="button" class="btn">Save</button>`;
      const name = row.querySelector("input");
      name.focus();
      const go = () => {
        const n = name.value.trim();
        if (!n) return;
        const fp = prefs.get().fibPresets ?? {};
        prefs.set({ fibPresets: { ...fp, [kind]: { ...(fp[kind] ?? {}), [n]: levels.map((l) => l.v) } } });
        render();
      };
      row.querySelector("button").onclick = go;
      name.onkeydown = (e) => { if (e.key === "Enter") go(); };
    };
    box.appendChild(row);
    return box;
  }

  function planView(d, api) {
    const box = document.createElement("div");
    box.className = "plan";
    const p = planFor(d, api), cur = api.trading.currency, M = (x) => fmtMoney(x, cur), t = api.trading;
    const unit = `${t.unit}${p.qty === 1 ? "" : "s"}`;
    const rows = [
      ["Position size", `${fmtQty(p.qty, t.qtyStep)} ${unit}`],
      ["Risk if the stop is hit", M(p.loss)],
      ["Profit if the target is hit", M(p.profit)],
      ["Reward to risk (prices)", p.rr ? p.rr.toFixed(2) : "-"],
      ["Commission (open + close)", M(p.costsAtStop.commission)],
      ["Spread (crossed once)", `${M(p.costsAtStop.spread)} at ${api.fmtPrice(api.spread ?? 0)}`],
      ["Position value", M(p.notional)],
      [`Margin (${+(t.marginRate * 100).toFixed(2)}%)`, M(p.margin)],
      ["Value of one tick", `${M(api.tick * t.multiplier)} per ${t.unit}`],
    ];
    box.innerHTML = `<h5>The plan</h5><table>${rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>` +
      p.problems.map((x) => `<div class="warn bad">${esc(x)}</div>`).join("") + p.warnings.map((x) => `<div class="warn">${esc(x)}</div>`).join("") +
      `<p class="info">How it's sized: each ${esc(t.unit)} loses ${esc(M(p.unitRisk))} if the stop is hit (the stop distance × ${t.multiplier} per point, plus spread and commission). ` +
      `${p.budget !== null ? `Your risk budget of ${esc(M(p.budget))} ÷ ${esc(M(p.unitRisk))}, rounded down to steps of ${t.qtyStep}, gives the size.` : ""} ` +
      `A wider stop means a smaller size for the same risk. Estimates only: simulated fills can differ when the spread changes or orders slip. ` +
      `Reward to risk describes this plan's shape, not how likely it is to work.</p>` +
      (prefs.get().learning && p.rr ? `<h5>Learning Assist</h5><p class="info">With reward to risk ${p.rr.toFixed(2)}, you'd need to win more than ` +
        `${(100 / (1 + p.rr)).toFixed(0)}% of trades planned like this just to break even (before costs). Ask yourself: is the stop where your idea is ` +
        `proven wrong, or just where the loss feels small? Would you take this same risk ten times in a row?</p>` : "");
    return box;
  }

  return {
    open,
    close,
    get openId() { return openId; },
    /** Re-render after any change; close if the drawing is gone or no longer selected. */
    refresh() {
      if (!panel) return;
      if (!controller.selected.includes(openId)) { close(); return; }
      render();
    },
  };
}
