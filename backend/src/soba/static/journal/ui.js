// Small DOM helpers for the journal: dialogs, option lists and chips. No browser pop-ups
// (alert/confirm/prompt), so nothing ever freezes the chart or the live prices.

import { esc, cap } from "./model.js";
import { injectJournalCss } from "./styles.js";

/** In-page dialog. onOk(root) may throw to show the error and keep it open. Returns { root, close }. */
export function openDialog(title, html, { onOk, okLabel = "Save", cancelLabel = "Cancel", wide = false, extra = "", onClose } = {}) {
  injectJournalCss();
  const before = document.activeElement;
  const back = document.createElement("div");
  back.className = "jr-dlg-back";
  back.innerHTML = `<div class="jr-dlg${wide ? " wide" : ""}" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${html}` +
    `<p class="err" role="alert"></p><div class="btns">${extra}${cancelLabel ? `<button type="button" class="jr-ibtn cancel">${esc(cancelLabel)}</button>` : ""}` +
    `${onOk ? `<button type="button" class="jr-btn ok">${esc(okLabel)}</button>` : ""}</div></div>`;
  document.body.appendChild(back);
  const root = back.querySelector(".jr-dlg");
  const close = () => { back.remove(); onClose?.(); before?.focus?.(); };
  back.querySelector(".cancel")?.addEventListener("click", close);
  back.addEventListener("pointerdown", (e) => { if (e.target === back) close(); });
  back.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } });
  const ok = back.querySelector(".ok");
  if (ok) ok.onclick = async () => {
    ok.disabled = true;
    try { await onOk(root); close(); }
    catch (e) { root.querySelector(".err").textContent = e.message; }
    finally { ok.disabled = false; }
  };
  (root.querySelector(":is(input, textarea, select):not([disabled])") ?? ok ?? root.querySelector(".cancel") ?? root).focus(); // focus inside, so that Escape works
  return { root, close };
}

export const options = (values, selected, { blank = "—", label = cap } = {}) =>
  (blank !== null ? `<option value="">${esc(blank)}</option>` : "") +
  values.map((v) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(label(v))}</option>`).join("");

/** Toggle chips for tags; returns HTML. */
export function tagChips(tags, selected, kind) {
  const on = new Set(selected ?? []);
  const groups = {};
  for (const t of tags) if (t.kind === kind && (!t.archived || on.has(t.id))) (groups[t.category] ??= []).push(t);
  return Object.entries(groups).map(([cat, ts]) =>
    `<div class="jr-small jr-muted" style="margin:4px 0 2px">${esc(cat)}</div><div class="jr-chips">` +
    ts.map((t) => `<button type="button" class="jr-chip${kind === "positive" ? " pos" : ""}" data-tag="${esc(t.id)}" aria-pressed="${on.has(t.id)}">${esc(t.label)}</button>`).join("") +
    "</div>").join("");
}

/** Read every named field of a form-ish element into an object (checkbox -> bool). */
export function readFields(root) {
  const out = {};
  for (const el of root.querySelectorAll("[name]")) {
    if (el.type === "checkbox") out[el.name] = el.checked;
    else if (el.type === "radio") { if (el.checked) out[el.name] = el.value; else if (!(el.name in out)) out[el.name] = ""; }
    else out[el.name] = el.value;
  }
  return out;
}

export function relTime(ms, now = Date.now()) {
  const s = Math.round((now - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function showImage(src, caption) {
  openDialog(caption || "Screenshot", `<img class="full" src="${esc(src)}" alt="${esc(caption || "Screenshot")}">`, { wide: true, cancelLabel: "Close" });
}

const IN_COMPETITIONS = /^(competitions$|entry:|contest:)/;
/**
 * The "Challenges" and "Competitions" groups of a scope list (journal and analytics): all their
 * trades, and one line per attempt or competition entry. `want` keeps a requested one in the list
 * while the others still load.
 */
export function fillChallengeScopes(select, scopes, want = null, label = "") {
  const list = [...scopes];
  if (want && want !== "challenges" && !list.some((s) => s.value === want)) list.unshift({ value: want, label: label || "This attempt" });
  const current = select.value;
  for (const [cls, rows, all] of [["chs", list.filter((s) => !IN_COMPETITIONS.test(s.value)), "challenges"], ["cps", list.filter((s) => IN_COMPETITIONS.test(s.value)), null]]) {
    const group = select.querySelector(`.${cls}`);
    if (!group || (!rows.length && group.children.length)) continue;   // keep what is already there
    group.hidden = !rows.length;
    group.innerHTML = rows.length ? options([...(all ? [all] : []), ...rows.map((s) => s.value)], null, { blank: null, label: (v) => (v === all ? "All challenge trades" : rows.find((s) => s.value === v).label) }) : "";
  }
  if (current) select.value = current;
}
