// Settings dialog for one applied indicator: Inputs (how it's calculated), Style (colors, line
// width and style, which lines show) and Visibility (on which timeframes it shows).
//
// Changes show on the chart right away when they are valid (only that indicator is recalculated;
// the market and the chart stay as they are). Cancel or Escape puts back the settings you had when
// the dialog opened. "Reset to defaults" restores the indicator's standard settings.

import { getIndicator, defaultParams, defaultStyle, validateParams, LINE_STYLES } from "./registry.js";
import { SOURCES } from "./math.js";
import { TIMEFRAMES } from "./state.js";
import { TIMEFRAME_ORDER } from "./mtf.js";

const CSS = `
  .indset-backdrop { position:fixed; inset:0; z-index:55; background:rgba(8,10,14,.45); display:grid; place-items:center; padding:calc(16px*var(--d,1)); }
  .indset { color-scheme:light; width:min(440px, 100%); max-height:calc(100vh - 32px); display:flex; flex-direction:column; background:#fff; color:#1d1f24;
    border-radius:14px; border-top:4px solid var(--accent); box-shadow:0 24px 60px rgba(0,0,0,.5); overflow:hidden;
    font:calc(13px*var(--fs,1))/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  .indset header { display:flex; align-items:center; padding:calc(14px*var(--d,1)) calc(16px*var(--d,1)) calc(6px*var(--d,1)); background:#fff; border:none; }
  .indset h2 { margin:0; font-size:calc(15px*var(--fs,1)); font-weight:650; flex:1; }
  .indset .x { width:30px; height:30px; border:none; background:transparent; border-radius:8px; cursor:pointer; color:var(--tx4); font-size:calc(20px*var(--fs,1)); }
  .indset .x:hover { background:var(--accent-wash); color:var(--accent-on-white); }
  .indset [role=tablist] { display:flex; gap:calc(4px*var(--d,1)); padding:0 calc(12px*var(--d,1)); border-bottom:1px solid #eceef2; }
  .indset [role=tab] { padding:calc(8px*var(--d,1)) calc(12px*var(--d,1)); border:none; background:transparent; font:inherit; font-weight:600; color:var(--tx4); cursor:pointer;
    border-bottom:2px solid transparent; margin-bottom:-1px; }
  .indset [role=tab][aria-selected=true] { color:var(--accent-on-white); border-bottom-color:var(--accent); }
  .indset [role=tab]:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; border-radius:6px; }
  .indset [role=tabpanel] { padding:calc(12px*var(--d,1)) calc(16px*var(--d,1)); overflow-y:auto; flex:1; }
  .indset .f { display:grid; grid-template-columns:1fr 150px; align-items:center; gap:calc(4px*var(--d,1)) calc(12px*var(--d,1)); margin:8px 0; }
  .indset .f input[type=number], .indset .f select { width:100%; padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); border-radius:7px; border:1px solid #d9dce2; background:#fafafa; font:inherit; color:#1d1f24; }
  .indset .f input:focus, .indset .f select:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px var(--accent-wash); }
  .indset .f [aria-invalid=true] { border-color:var(--down-deep); }
  .indset .err { grid-column:1 / -1; color:var(--down-deep); font-size:calc(12px*var(--fs,1)); }
  .indset .out { border:1px solid #eceef2; border-radius:10px; padding:calc(4px*var(--d,1)) calc(10px*var(--d,1)); margin:8px 0; }
  .indset .out legend { font-weight:600; padding:0 calc(4px*var(--d,1)); }
  .indset .out .row { display:flex; align-items:center; gap:calc(8px*var(--d,1)); margin:6px 0; flex-wrap:wrap; }
  .indset .out select { padding:calc(4px*var(--d,1)) calc(6px*var(--d,1)); border-radius:7px; border:1px solid #d9dce2; background:#fafafa; font:inherit; color:#1d1f24; }
  .indset input[type=color] { width:34px; height:26px; padding:0; border:1px solid #d9dce2; border-radius:6px; background:none; cursor:pointer; }
  .indset input[type=checkbox] { accent-color:var(--accent); width:16px; height:16px; }
  .indset .tfs { display:grid; grid-template-columns:repeat(4, 1fr); gap:calc(6px*var(--d,1)); margin-top:8px; }
  .indset .tfs label, .indset label.chk { display:flex; align-items:center; gap:calc(6px*var(--d,1)); }
  .indset .note { color:#8a8f99; font-size:calc(12px*var(--fs,1)); margin:4px 0 8px; }
  .indset footer { background:#fff; display:flex; gap:calc(8px*var(--d,1)); padding:calc(10px*var(--d,1)) calc(16px*var(--d,1)); border-top:1px solid #eceef2; }
  .indset footer .sp { flex:1; }
  .indset .b { padding:calc(7px*var(--d,1)) calc(14px*var(--d,1)); border-radius:8px; border:1px solid #d9dce2; background:#fff; font:inherit; font-weight:600; cursor:pointer; color:#1d1f24; }
  .indset .b.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .indset .b:disabled { opacity:.5; cursor:not-allowed; }
  .indset .b:focus-visible { outline:2px solid #1d1f24; outline-offset:1px; }
`;

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const clone = (x) => JSON.parse(JSON.stringify(x));

function addStylesOnce() {
  if (document.getElementById("indicators-settings-css")) return;
  const el = document.createElement("style");
  el.id = "indicators-settings-css"; el.textContent = CSS;
  document.head.appendChild(el);
}

export function createSettingsDialog(state) {
  addStylesOnce();
  let root = null, lastFocus = null;

  function open(uid) {
    close();
    const inst = state.instance(uid);
    if (!inst) return;
    const def = getIndicator(inst.id);
    const original = {
      params: clone(inst.params), style: clone(inst.style), timeframes: inst.timeframes ? [...inst.timeframes] : null,
      calcTf: inst.calcTf, mtfProvisional: inst.mtfProvisional,
    };
    let draft = clone(original), errors = {}, tab = "inputs";
    lastFocus = document.activeElement;

    root = document.createElement("div");
    root.className = "indset-backdrop";
    root.innerHTML = `<div class="indset" role="dialog" aria-modal="true" aria-labelledby="indset-title">
      <header><h2 id="indset-title"></h2><button class="x" aria-label="Close">×</button></header>
      <div role="tablist" aria-label="Settings sections">
        <button role="tab" id="indset-tab-inputs" data-tab="inputs">Inputs</button>
        <button role="tab" id="indset-tab-style" data-tab="style">Style</button>
        <button role="tab" id="indset-tab-visibility" data-tab="visibility">Visibility</button></div>
      <div role="tabpanel"></div>
      <footer><button class="b" data-act="reset">Reset to defaults</button><button class="b" data-act="ask" title="Keeps these settings and opens the AI Coach. Nothing is sent yet.">✦ Ask AI</button><span class="sp"></span>
        <button class="b" data-act="cancel">Cancel</button><button class="b primary" data-act="ok">OK</button></footer></div>`;
    document.body.appendChild(root);
    const panel = root.querySelector("[role=tabpanel]");

    function render() {
      root.querySelector("#indset-title").textContent = `${def.label(draft.params)} settings`;
      for (const t of root.querySelectorAll("[role=tab]")) {
        const on = t.dataset.tab === tab;
        t.setAttribute("aria-selected", on); t.tabIndex = on ? 0 : -1;
      }
      panel.setAttribute("aria-labelledby", `indset-tab-${tab}`);
      panel.innerHTML = tab === "inputs" ? inputsHtml() : tab === "style" ? styleHtml() : visibilityHtml();
      root.querySelector("[data-act=ok]").disabled = Object.keys(errors).length > 0;
    }

    function inputsHtml() {
      const rows = def.inputs.map((i) => {
        const id = `indset-${i.key}`, v = draft.params[i.key], err = errors[i.key];
        let field;
        if (i.type === "int" || i.type === "float") {
          field = `<input type="number" id="${id}" data-param="${i.key}" value="${esc(v)}" ${i.min !== undefined ? `min="${i.min}"` : ""} ${i.max !== undefined ? `max="${i.max}"` : ""} step="${i.step ?? (i.type === "int" ? 1 : "any")}" aria-invalid="${!!err}" ${err ? `aria-describedby="${id}-err"` : ""}>`;
        } else if (i.type === "bool") {
          field = `<input type="checkbox" id="${id}" data-param="${i.key}" ${v ? "checked" : ""}>`;
        } else {
          const choices = i.type === "source" ? SOURCES : i.choices;
          field = `<select id="${id}" data-param="${i.key}">${choices.map(([k, l]) => `<option value="${esc(k)}" ${k === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
        }
        return `<div class="f"><label for="${id}">${esc(i.label)}</label>${field}${err ? `<div class="err" id="${id}-err">${esc(err)}</div>` : ""}</div>`;
      }).join("");
      const mtf = def.mtf === false ? "" : `
        <div class="f"><label for="indset-calcTf">Timeframe</label><select id="indset-calcTf" data-mtf="calcTf">
          <option value="" ${!draft.calcTf ? "selected" : ""}>Same as chart</option>
          ${TIMEFRAME_ORDER.slice(1).map((tf) => `<option value="${tf}" ${draft.calcTf === tf ? "selected" : ""}>${tf}</option>`).join("")}</select></div>
        <label class="chk"><input type="checkbox" data-mtf="mtfProvisional" ${draft.mtfProvisional ? "checked" : ""} ${draft.calcTf ? "" : "disabled"}>
          Show the forming ${esc(draft.calcTf ?? "higher-timeframe")} value on the newest candle (provisional)</label>
        <p class="note">A higher timeframe is used only when it is above the chart's. Each chart candle shows the value of the last ${esc(draft.calcTf ?? "higher-timeframe")} candle that had already CLOSED, so history never shows information that didn't exist yet.</p>`;
      return rows + (errors._ ? `<div class="err" role="alert">${esc(errors._)}</div>` : "") + mtf +
        `<p class="note">Calculated from the simulated market's candles (open, high, low, close)${def.needs.includes("volumeAtPrice") ? " and its simulated order flow (volume traded at each price)" : ""}, whatever chart type is showing.</p>`;
    }

    function styleHtml() {
      return def.outputs.filter((o) => !o.when || o.when(draft.params)).map((o) => {
        const st = draft.style[o.key];
        const color = (k, label) => `<label class="chk">${label} <input type="color" data-style="${o.key}" data-k="${k}" value="${esc(st[k].slice(0, 7))}" aria-label="${esc(o.title)} ${label.toLowerCase()}"></label>`;
        const line = o.type === "line" || o.type === "object" ? `
          <select data-style="${o.key}" data-k="lineWidth" aria-label="${esc(o.title)} thickness">${[1, 2, 3, 4].map((w) => `<option value="${w}" ${w === st.lineWidth ? "selected" : ""}>${w}px</option>`).join("")}</select>
          <select data-style="${o.key}" data-k="lineStyle" aria-label="${esc(o.title)} line style">${LINE_STYLES.map(([v, l]) => `<option value="${v}" ${v === st.lineStyle ? "selected" : ""}>${l}</option>`).join("")}</select>`
          : o.type === "dots" ? `<select data-style="${o.key}" data-k="lineWidth" aria-label="${esc(o.title)} dot size">${[1, 2, 3, 4].map((w) => `<option value="${w}" ${w === st.lineWidth ? "selected" : ""}>Dot ${w}</option>`).join("")}</select>` : "";
        return `<fieldset class="out"><legend>${esc(o.title)}</legend><div class="row">
          <label class="chk"><input type="checkbox" data-style="${o.key}" data-k="visible" ${st.visible ? "checked" : ""}> Show</label>
          ${o.type === "histogram" ? color("color", "Rising") + color("negColor", "Falling") : color("color", "Color")}${line}
          ${st.opacity !== undefined ? `<label class="chk">Fill <input type="number" min="0" max="100" step="5" style="width:64px" data-style="${o.key}" data-k="opacity" value="${st.opacity}" aria-label="${esc(o.title)} fill opacity percent">%</label>` : ""}</div></fieldset>`;
      }).join("") + (def.fills ?? []).map((f, k) => {
        const st = draft.style.fills[k];
        const color = (key, label) => `<label class="chk">${label} <input type="color" data-fill="${k}" data-k="${key}" value="${esc(st[key].slice(0, 7))}" aria-label="${esc(f.title)} ${label.toLowerCase()}"></label>`;
        return `<fieldset class="out"><legend>${esc(f.title)} (fill)</legend><div class="row">
          <label class="chk"><input type="checkbox" data-fill="${k}" data-k="visible" ${st.visible ? "checked" : ""}> Show</label>
          ${f.negColor ? color("color", "Above") + color("negColor", "Below") : color("color", "Color")}
          <label class="chk">Opacity <input type="number" min="0" max="100" step="5" style="width:64px" data-fill="${k}" data-k="opacity" value="${st.opacity}" aria-label="${esc(f.title)} opacity percent">%</label></div></fieldset>`;
      }).join("");
    }

    function visibilityHtml() {
      const on = (tf) => !draft.timeframes || draft.timeframes.includes(tf);
      return `<p class="note">Show this indicator on these chart timeframes. Hidden ones keep their settings.</p>
        <label class="chk"><input type="checkbox" data-tf="all" ${!draft.timeframes ? "checked" : ""}> All timeframes</label>
        <div class="tfs">${TIMEFRAMES.map((tf) => `<label><input type="checkbox" data-tf="${tf}" ${on(tf) ? "checked" : ""}> ${tf}</label>`).join("")}</div>`;
    }

    // Push valid edits to the chart right away (preview); invalid ones only show their error.
    function preview() {
      const r = validateParams(def, draft.params);
      errors = r.errors;
      if (!Object.keys(errors).length) {
        state.update(uid, { params: r.params, style: draft.style, timeframes: draft.timeframes, calcTf: draft.calcTf, mtfProvisional: draft.mtfProvisional });
      }
    }

    panel.addEventListener("input", (e) => {
      const el = e.target;
      if (el.dataset.param) {
        const i = def.inputs.find((x) => x.key === el.dataset.param);
        draft.params[i.key] = i.type === "bool" ? el.checked : i.type === "int" || i.type === "float" ? (el.value === "" ? "" : Number(el.value)) : el.value;
        preview();
        // Re-render only what changes, so the field being typed in keeps focus.
        const ok = root.querySelector("[data-act=ok]");
        ok.disabled = Object.keys(errors).length > 0;
        for (const inp of def.inputs) {
          const field = panel.querySelector(`[data-param="${inp.key}"]`);
          field?.setAttribute("aria-invalid", !!errors[inp.key]);
          const box = field?.parentElement; box?.querySelector(".err")?.remove();
          if (errors[inp.key]) box.insertAdjacentHTML("beforeend", `<div class="err" id="indset-${inp.key}-err">${esc(errors[inp.key])}</div>`);
        }
        panel.querySelector(":scope > .err")?.remove();
        if (errors._) panel.insertAdjacentHTML("beforeend", `<div class="err" role="alert">${esc(errors._)}</div>`);
        root.querySelector("#indset-title").textContent = `${def.label(validateParams(def, draft.params).params)} settings`;
      } else if (el.dataset.style) {
        const st = draft.style[el.dataset.style], k = el.dataset.k;
        if (k === "opacity") { const n = Math.round(Number(el.value)); if (Number.isFinite(n)) st.opacity = Math.min(100, Math.max(0, n)); }
        else st[k] = k === "visible" ? el.checked : k === "lineWidth" || k === "lineStyle" ? Number(el.value) : el.value;
        preview();
      } else if (el.dataset.mtf) {
        if (el.dataset.mtf === "calcTf") draft.calcTf = el.value || null;
        else draft.mtfProvisional = el.checked;
        preview(); render(); root.querySelector(`[data-mtf="${el.dataset.mtf}"]`)?.focus();
      } else if (el.dataset.fill) {
        const st = draft.style.fills[Number(el.dataset.fill)], k = el.dataset.k;
        if (k === "visible") st.visible = el.checked;
        else if (k === "opacity") { const n = Math.round(Number(el.value)); if (Number.isFinite(n)) st.opacity = Math.min(100, Math.max(0, n)); }
        else st[k] = el.value;
        preview();
      } else if (el.dataset.tf) {
        if (el.dataset.tf === "all") draft.timeframes = el.checked ? null : [];
        else {
          const set = new Set(draft.timeframes ?? TIMEFRAMES);
          if (el.checked) set.add(el.dataset.tf); else set.delete(el.dataset.tf);
          draft.timeframes = set.size === TIMEFRAMES.length ? null : TIMEFRAMES.filter((t) => set.has(t));
        }
        if (draft.timeframes && !draft.timeframes.length) { render(); return; }   // nothing ticked: wait for a choice
        preview(); render();
      }
    });

    function finish(keep) {
      if (!keep) state.update(uid, original);
      close();
    }

    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t === root || t.closest(".x") || t.closest("[data-act=cancel]")) return finish(false);
      if (t.closest("[data-act=ok]")) return finish(true);
      if (t.closest("[data-act=ask]") && !Object.keys(errors).length) {
        finish(true);
        window.dispatchEvent(new CustomEvent("soba:ask-indicator", { detail: { name: def.label(state.instance(uid).params) } }));
        return;
      }
      if (t.closest("[data-act=reset]")) {
        draft = { params: defaultParams(def), style: defaultStyle(def), timeframes: null, calcTf: null, mtfProvisional: false };
        preview(); render(); return;
      }
      const tb = t.closest("[role=tab]");
      if (tb) { tab = tb.dataset.tab; render(); tb.focus(); }
    });

    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish(false); return; }
      if (e.target.getAttribute("role") === "tab" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        const tabs = ["inputs", "style", "visibility"];
        tab = tabs[(tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : 2)) % 3];
        render(); root.querySelector(`[data-tab=${tab}]`).focus(); return;
      }
      if (e.key === "Enter" && e.target.matches("input[type=number]") && !Object.keys(errors).length) { finish(true); return; }
      if (e.key === "Tab") {
        const f = [...root.querySelectorAll("button:not([disabled]), input, select")].filter((x) => x.offsetParent !== null && x.tabIndex !== -1);
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    render();
    root.querySelector("[role=tabpanel] input, [role=tabpanel] select")?.focus();
  }

  function close() {
    if (!root) return;
    root.remove(); root = null;
    lastFocus?.focus?.();
  }

  return { open, close };
}
