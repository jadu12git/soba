// Tool settings panel: opened with the gear on the context toolbar. A tool lists its fields with
// `fields(d)` (see tools-fib.js and tools-position.js); this file turns them into inputs.
//
// Field types:
//   number    { key, label, min, step }   step "tick" = the instrument's tick, "spec" = its quantity step
//   select    { key, label, options: [[value, label], ...] }
//   checkbox  { key, label }
//   text      { key, label }                 a short line of text (labels)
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

const CSS = `
  .drw-set { position:absolute; z-index:8; width:320px; max-height:calc(100% - 20px); overflow:auto; padding:10px 12px;
    background:#1d2029; border:1px solid #2e3442; border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:#e6e8eb; font-size:12.5px; }
  .drw-set .hd { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; font-weight:600; font-size:13px; }
  .drw-set .hd button { border:none; background:transparent; color:#8b93a1; font-size:18px; cursor:pointer; line-height:1; }
  .drw-set label.f { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:6px 0; color:#c9ced6; }
  .drw-set label.c { display:flex; align-items:center; gap:8px; margin:6px 0; color:#c9ced6; cursor:pointer; }
  .drw-set input[type=number], .drw-set select, .drw-set input[type=text] { width:150px; padding:5px 7px; border-radius:6px; border:1px solid #2e3442;
    background:#14171d; color:#e6e8eb; font:inherit; }
  .drw-set input:focus-visible, .drw-set select:focus-visible, .drw-set button:focus-visible { outline:2px solid #ff7a1a; outline-offset:1px; }
  .drw-set input[type=checkbox] { accent-color:#ff7a1a; }
  .drw-set .info { color:#8b93a1; margin:4px 0 8px; line-height:1.4; }
  .drw-set .lv { display:grid; grid-template-columns:20px 1fr 30px 24px; gap:6px; align-items:center; margin:3px 0; }
  .drw-set .lv input[type=number] { width:100%; }
  .drw-set .lv input[type=color] { width:28px; height:24px; padding:0; border:none; background:none; }
  .drw-set .btn { padding:5px 9px; border-radius:6px; border:1px solid #2e3442; background:#222733; color:#e6e8eb; font:inherit; cursor:pointer; }
  .drw-set .row { display:flex; gap:6px; align-items:center; margin:8px 0; flex-wrap:wrap; }
  .drw-set .x { border:none; background:transparent; color:#8b93a1; cursor:pointer; font-size:15px; }
  .drw-set h5 { margin:12px 0 4px; font-size:11px; color:#8b93a1; text-transform:uppercase; letter-spacing:.05em; }
  .drw-set table { width:100%; border-collapse:collapse; }
  .drw-set td { padding:2px 0; } .drw-set td:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  .drw-set .warn { background:rgba(245,185,66,.14); border-left:3px solid #f5b942; padding:6px 8px; margin:6px 0; border-radius:4px; line-height:1.4; }
  .drw-set .bad { background:rgba(239,83,80,.14); border-left-color:#ef5350; }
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

export function createSettingsPanel(wrap, { controller, store, prefs, getApi }) {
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

  function open(id) {
    close();
    openId = id;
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

  let sig = "";
  function render() {
    if (!panel) return;
    const d = store.get(openId), tool = d && getTool(d.type);
    if (!d || !tool?.fields) { close(); return; }
    const api = getApi();
    const fields = tool.fields(d);
    // Same fields as last time: update the values in place, so the input you're typing in (or
    // tabbing to) keeps its focus. Only a different set of fields rebuilds the panel.
    const nextSig = JSON.stringify([d.id, fields.map((f) => [f.type, f.key]), fields.some((f) => f.type === "levels") ? getPath(d, "settings.levels") : 0]);
    if (nextSig === sig) {
      for (const el of panel.querySelectorAll("[data-key]")) {
        if (el === document.activeElement || el.dataset.key.startsWith("lv")) continue;
        const v = getPath(d, el.dataset.key);
        if (el.type === "checkbox") el.checked = !!v; else el.value = v ?? "";
      }
      const old = panel.querySelector(".plan");
      if (old) old.replaceWith(planView(d, api));
      return;
    }
    sig = nextSig;
    panel.innerHTML = `<div class="hd"><span>${esc(tool.name)} settings</span><button type="button" aria-label="Close">×</button></div>`;
    panel.querySelector(".hd button").onclick = close;
    for (const f of fields) panel.appendChild(field(f, d, tool, api));
    // Sit at the top right of the chart, clear of the price scale.
    panel.style.right = "70px"; panel.style.top = "10px";
  }

  function field(f, d, tool, api) {
    const box = document.createElement("div");
    if (f.type === "info") { box.className = "info"; box.textContent = f.text; return box; }
    if (f.type === "plan") return planView(d, api);
    if (f.type === "levels") return levelsEditor(f, d, tool);
    const val = getPath(d, f.key);
    if (f.type === "checkbox") {
      box.innerHTML = `<label class="c"><input type="checkbox" data-key="${esc(f.key)}" ${val ? "checked" : ""}> ${esc(f.label)}</label>`;
      box.querySelector("input").onchange = (e) => update((x) => setPath(x, f.key, e.target.checked), f.label);
      return box;
    }
    if (f.type === "select") {
      box.innerHTML = `<label class="f">${esc(f.label)} <select data-key="${esc(f.key)}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === val ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
      box.querySelector("select").onchange = (e) => update((x) => setPath(x, f.key, e.target.value), f.label);
      return box;
    }
    if (f.type === "text") {
      box.innerHTML = `<label class="f">${esc(f.label)} <input type="text" maxlength="80" data-key="${esc(f.key)}" value="${esc(val ?? "")}"></label>`;
      const input = box.querySelector("input");
      input.onchange = () => update((x) => setPath(x, f.key, input.value.slice(0, 80)), f.label);
      return box;
    }
    // number
    const step = f.step === "tick" ? api.tick : f.step === "spec" ? api.trading.qtyStep : f.step ?? "any";
    box.innerHTML = `<label class="f">${esc(f.label)} <input type="number" data-key="${esc(f.key)}" value="${val ?? ""}" step="${step}" ${f.min !== undefined ? `min="${f.min}"` : ""}></label>`;
    const input = box.querySelector("input");
    input.onchange = () => {
      let v = +input.value;
      if (input.value === "" || !Number.isFinite(v) || (f.min !== undefined && v < f.min)) { input.setAttribute("aria-invalid", "true"); input.value = val ?? ""; return; }
      if (f.step === "tick") v = roundToTick(v, api.tick);
      update((x) => setPath(x, f.key, v), f.label);
    };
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
      `Reward to risk describes this plan's shape, not how likely it is to work.</p>`;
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
