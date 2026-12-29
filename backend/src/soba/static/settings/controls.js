// One row of the settings: the name, what it does, the control, whether it differs from the
// default, and what went wrong. Built from the registry, so the page, the quick panel and the
// search results can never offer a setting that doesn't exist.

import { esc } from "../marketwatch/ui.js";
import { contrast } from "../theme.js";

const uid = (() => { let n = 0; return () => `st${++n}`; })();
const label = (d, v) => { const o = d.options?.find(([x]) => x === v); return o ? o[1] : v === "" ? d.nullable : String(v); };
/** A value in words, for previews and the history. */
export function valueText(d, v) {
  if (!d) return JSON.stringify(v);
  if (d.type === "toggle") return v ? "On" : "Off";
  if (d.type === "multi") return v.map((x) => label(d, x)).join(", ") || "None";
  if (d.type === "json") return "Your saved list";
  if (d.type === "number") return `${v}${d.unit ? (d.unit === "%" || d.unit === "px" ? d.unit : ` ${d.unit}`) : ""}`;
  return label(d, v);
}

/** Accent colors that can't be told apart from what means "warning", "loss" or "profit" get a note. */
export function accentNote(hex) {
  if (Math.min(contrast(hex, "#171a21"), contrast(hex, "#ffffff")) < 1.6) return "This color is very close to the background of one of the themes. Text in it is made darker or lighter so that it can be read.";
  const near = (a, b) => [1, 3, 5].reduce((s, i) => s + Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)), 0) < 90;
  if (near(hex, "#ef5350") || near(hex, "#26a69a")) return "This is close to the color of falling or rising prices. Those keep their own color.";
  return "";
}

const isDark = (hex) => contrast(hex, "#ffffff") > 4;

function control(d, v, id, dis) {
  const by = `aria-labelledby="${id}-l" aria-describedby="${id}-d ${id}-e"`, off = dis ? " disabled" : "";
  switch (d.type) {
    case "toggle": return `<label class="st-switch"><input type="checkbox" role="switch" id="${id}" ${by}${v ? " checked" : ""}${off}><span aria-hidden="true"></span></label>`;
    case "select":
      if (d.options.length <= 3 && d.options.every(([, l]) => l.length < 17)) return `<div class="st-seg" role="radiogroup" ${by}>${d.options.map(([o, l]) => `<label><input type="radio" name="${id}" value="${esc(JSON.stringify(o))}"${o === v ? " checked" : ""}${off}><span>${esc(l)}</span></label>`).join("")}</div>`;
      return `<select id="${id}" ${by}${off}>${d.options.map(([o, l]) => `<option value="${esc(JSON.stringify(o))}"${o === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    case "multi": return `<div class="st-multi" role="group" ${by}>${d.options.map(([o, l]) => `<label><input type="checkbox" value="${esc(o)}"${v.includes(o) ? " checked" : ""}${off}> ${esc(l)}</label>`).join("")}</div>`;
    case "number": {
      const n = `<input type="number" id="${id}" ${by} min="${d.min}" max="${d.max}" step="${d.step ?? 1}" value="${v}"${off}>${d.unit ? `<span class="u">${esc(d.unit)}</span>` : ""}`;
      return d.slider ? `<span class="st-num"><input type="range" aria-label="${esc(d.label)}" min="${d.min}" max="${d.max}" step="${d.step ?? 1}" value="${v}"${off}>${n}</span>` : `<span class="st-num">${n}</span>`;
    }
    case "color": {
      const opts = d.nullable ? [["", d.nullable], ...d.options] : d.options, own = !opts.some(([o]) => o === v);
      return `<div class="st-colors" role="radiogroup" ${by}>${opts.map(([o, l]) => `<label title="${esc(l)}"><input type="radio" name="${id}" value="${esc(o)}"${o === v ? " checked" : ""}${off}><span class="${o === "" ? "auto" : isDark(o) ? "dk" : ""}" style="${o ? `background:${o}` : ""}"></span><span class="sr">${esc(l)}</span></label>`).join("")}
        <label class="own" title="Another color"><input type="color" value="${v || opts.find(([o]) => o)?.[0] || "#888888"}" aria-label="${esc(d.label)}: another color"${off}${own ? ' data-on="1"' : ""}><span class="sr">Another color</span></label></div>`;
    }
    case "time": return `<input type="time" id="${id}" ${by} value="${esc(v)}"${off}>`;
    case "timezone": return `<input type="text" id="${id}" ${by} list="st-zones" value="${esc(v)}" placeholder="${esc(d.nullable ?? "UTC")}" autocomplete="off"${off}>`;
    default: return `<input type="text" id="${id}" ${by} value="${esc(v)}" maxlength="${d.max_length ?? 100}"${off}>`;
  }
}

/**
 * @param ctx { store, special: { settingId: async (value) => { ok, error } }, onDone(id) }
 * Returns the row's element; row.sync() shows the current value again.
 */
export function settingRow(d, ctx, { compact = false } = {}) {
  const { store } = ctx, id = uid(), el = document.createElement("div");
  el.className = `st-row${compact ? " compact" : ""}`;
  el.dataset.setting = d.id;
  let editing = false;

  const scope = d.scope === "device" ? '<span class="st-tag" title="Not sent to other devices">This device</span>' : "";
  function draw() {
    const v = store.get(d.id), why = store.whyNot(d.id), needs = d.needs && !store.get(d.needs);
    const waiting = store.waiting(d.id), dis = !!why || !!needs || (waiting && d.sensitive);
    el.classList.toggle("changed", !store.isDefault(d.id));
    el.innerHTML = `<div class="st-txt"><div class="st-l"><span id="${id}-l">${esc(d.label)}</span>${scope}${d.apply === "new" && !compact ? '<span class="st-tag">New ones only</span>' : d.apply === "next" && !compact ? '<span class="st-tag">Next time</span>' : ""}</div>
        <div class="st-d" id="${id}-d">${esc(why ?? (needs ? `Turn on "${store.defs.get(d.needs).label}" first.` : d.desc))}</div>
        <div class="st-e" id="${id}-e" role="alert"></div></div>
      <div class="st-c">${control(d, v, id, dis)}${!compact && !store.isDefault(d.id) && !d.sensitive && !dis ? `<button type="button" class="st-undo" title="Back to the default: ${esc(valueText(d, d.default))}" aria-label="${esc(d.label)}: back to the default, ${esc(valueText(d, d.default))}">↺</button>` : ""}</div>`;
    note(d.id === "appearance.accent" ? accentNote(v) : "", "hint");
  }
  function note(text, kind = "bad") { const e = el.querySelector(".st-e"); e.textContent = text; e.className = `st-e ${kind}`; }

  async function save(v) {
    note("");
    const r = ctx.special?.[d.id] ? await ctx.special[d.id](v) : await store.set({ [d.id]: v });
    const err = r.errors?.[d.id];
    sync(true);
    if (err) note(err);
    else ctx.onDone?.(d.id);
    return !err;
  }
  const read = (t) => {
    if (d.type === "toggle") return t.checked;
    if (d.type === "select") return JSON.parse(t.value);
    if (d.type === "multi") return [...el.querySelectorAll(".st-multi input:checked")].map((x) => x.value);
    if (d.type === "number") return t.value === "" ? "" : Number(t.value);
    return t.value;
  };
  el.addEventListener("input", (e) => {
    const t = e.target;
    if (t.type === "range") { const n = el.querySelector("[type=number]"); n.value = t.value; if (d.apply === "now") { editing = true; store.set({ [d.id]: +t.value }).finally(() => { editing = false; }); } }
    if (t.type === "color" && d.apply === "now") { editing = true; store.set({ [d.id]: t.value }).finally(() => { editing = false; }); }
  });
  el.addEventListener("change", (e) => {
    const t = e.target, v = read(t), r = store.check(d.id, v);
    if (!r.ok) { note(r.message); t.setAttribute("aria-invalid", "true"); return; }
    save(r.value);
  });
  el.addEventListener("click", (e) => { if (e.target.closest(".st-undo")) save(d.default); });

  /** Show the current value. While you type or drag here, only when `force`. */
  function sync(force = false) {
    if (!force && (editing || (el.contains(document.activeElement) && /^(number|text|range|color|time)$/.test(document.activeElement.type)))) return;
    const a = document.activeElement, had = el.contains(a) ? [...el.querySelectorAll("input, select, button")].indexOf(a) : -1;
    const pick = had >= 0 && a.type === "radio" ? a.value : null;
    draw();
    if (had >= 0) { const all = [...el.querySelectorAll("input, select, button")]; (pick !== null ? all.find((x) => x.type === "radio" && x.value === pick) : all[Math.min(had, all.length - 1)])?.focus({ preventScroll: true }); }
  }
  draw();
  el.sync = sync; el.say = note;
  return el;
}

/** The list of time zones for every time zone field. */
export function zoneList() {
  if (document.getElementById("st-zones")) return;
  const l = document.createElement("datalist"); l.id = "st-zones";
  let zones = ["UTC"];
  try { zones = ["UTC", ...Intl.supportedValuesOf("timeZone")]; } catch { /* old browser: type it */ }
  l.innerHTML = zones.map((z) => `<option value="${esc(z)}"></option>`).join("");
  document.body.append(l);
}
