// Small shared UI pieces for Market Watch: escaping, icons, menus and in-page dialogs
// (no browser pop-ups, so nothing blocks the chart or the live prices).

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const PATHS = {
  // A list with a pulse: Market Watch.
  watch: '<path d="M4 6h9M4 11h7M4 16h6"/><path d="M13 16l2.5-4 2.5 2.5L21 9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  columns: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M10 5v14M15 5v14"/>',
  star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  grip: '<circle cx="9" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="9" cy="17" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="17" r="1" fill="currentColor" stroke="none"/>',
  learn: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M8 10v5c2 1.5 6 1.5 8 0v-5"/>',
  sort: '<path d="M8 5v14M5 16l3 3 3-3M16 19V5M13 8l3-3 3 3"/>',
  filter: '<path d="M4 6h16l-6 7v5l-4 2v-7z"/>',
};

export function icon(name, cls = "") {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" class="${cls}">${PATHS[name] ?? ""}</svg>`;
}

// A neutral round badge per category (letters, no logos: these aren't the real assets).
const CAT_COLOR = { fx: "#7fb3ff", commodity: "#ffc65c", index: "#9be08f", crypto: "#c79bff" };
export function instIcon(inst, size = 28) {
  const letters = (inst?.symbol ?? "?").slice(0, inst?.asset_class === "fx" ? 3 : 2);
  return `<span class="mw-ico" aria-hidden="true" style="width:${size}px;height:${size}px;background:${CAT_COLOR[inst?.asset_class] ?? "#8b93a1"};font-size:${size < 24 ? 8 : 10}px">${esc(letters)}</span>`;
}

const CSS = `
.mw-ico { flex:none; border-radius:50%; display:inline-grid; place-items:center; font-weight:700; color:#12151b; letter-spacing:-.02em; }
.mw-menu { position:fixed; z-index:90; min-width:210px; max-width:300px; max-height:calc(100vh - 16px); overflow:auto; padding:5px;
  background:#1d2029; border:1px solid #2e3442; border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:#e6e8eb; font-size:13px; }
.mw-menu h5 { margin:6px 8px 2px; font-size:10.5px; font-weight:600; color:#6b7383; text-transform:uppercase; letter-spacing:.05em; }
.mw-menu button { display:flex; align-items:center; gap:8px; width:100%; padding:6px 8px; border:none; border-radius:6px; background:transparent;
  color:inherit; font:inherit; text-align:left; cursor:pointer; }
.mw-menu button:hover, .mw-menu button:focus-visible { background:rgba(255,255,255,.08); outline:none; }
.mw-menu button[aria-checked="true"]::after { content:"✓"; margin-left:auto; color:#ff7a1a; }
.mw-menu button.danger { color:#ff8a80; }
.mw-menu button:disabled { color:#5b6270; cursor:default; background:transparent; }
.mw-menu hr { border:none; border-top:1px solid #2a303c; margin:4px 2px; }
.mw-dlg-back { position:fixed; inset:0; z-index:85; background:rgba(0,0,0,.45); display:grid; place-items:center; }
.mw-dlg { width:min(420px, calc(100vw - 24px)); background:#1d2029; color:#e6e8eb; border:1px solid #2e3442; border-radius:12px; padding:16px;
  box-shadow:0 18px 48px rgba(0,0,0,.55); font-size:13px; }
.mw-dlg.wide { width:min(760px, calc(100vw - 24px)); max-height:86vh; overflow:auto; }
.mw-dlg h2 { margin:0 0 10px; font-size:15px; }
.mw-dlg p { margin:0 0 10px; color:#c9ced6; line-height:1.45; }
.mw-dlg input[type=text] { width:100%; padding:8px 10px; border-radius:8px; border:1px solid #2e3442; background:#12151b; color:#e6e8eb; font:inherit; }
.mw-dlg input[type=text]:focus { outline:2px solid #ff7a1a; outline-offset:-1px; }
.mw-dlg .err { color:#ff8a80; min-height:1.2em; margin:6px 0 0; }
.mw-dlg .btns { display:flex; justify-content:flex-end; gap:8px; margin-top:12px; }
.mw-dlg .btns button { border:1px solid #2e3442; background:#222733; color:#e6e8eb; border-radius:8px; padding:6px 14px; font:inherit; cursor:pointer; }
.mw-dlg .btns button.ok { background:#ff7a1a; border-color:#ff7a1a; color:#1b1b1b; font-weight:600; }
.mw-dlg .btns button.ok.danger { background:#ef5350; border-color:#ef5350; color:#fff; }
.mw-dlg button:focus-visible { outline:2px solid #fff; outline-offset:1px; }
`;

export function injectUiCss() {
  if (document.getElementById("mw-ui-css")) return;
  const s = document.createElement("style"); s.id = "mw-ui-css"; s.textContent = CSS; document.head.appendChild(s);
}

let openMenuEl = null;
/**
 * A menu at (x, y). items: [{ label, onClick, checked?, danger?, disabled? } | "-" | { heading }].
 * Arrow keys move, Enter picks, Esc closes; focus returns to where it was.
 */
export function showMenu(x, y, items, { label = "Menu" } = {}) {
  injectUiCss();
  closeMenu();
  const back = document.activeElement;
  const el = document.createElement("div");
  el.className = "mw-menu";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", label);
  for (const it of items) {
    if (it === "-") { el.appendChild(document.createElement("hr")); continue; }
    if (it.heading) { const h = document.createElement("h5"); h.textContent = it.heading; el.appendChild(h); continue; }
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", it.checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (it.checked !== undefined) b.setAttribute("aria-checked", String(!!it.checked));
    b.textContent = it.label;
    if (it.danger) b.classList.add("danger");
    if (it.disabled) b.disabled = true;
    b.onclick = () => { if (!it.keepOpen) closeMenu(); it.onClick?.(); if (it.keepOpen && it.checked !== undefined) { it.checked = !it.checked; b.setAttribute("aria-checked", String(it.checked)); } };
    el.appendChild(b);
  }
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + "px";
  el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + "px";
  const buttons = () => [...el.querySelectorAll("button:not(:disabled)")];
  buttons()[0]?.focus();
  el.addEventListener("keydown", (e) => {
    const bs = buttons(), i = bs.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); bs[(i + 1) % bs.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length]?.focus(); }
    else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); back?.focus?.(); }
  });
  const outside = (e) => { if (!el.contains(e.target)) closeMenu(); };
  setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
  openMenuEl = { el, outside };
  return el;
}

export function closeMenu() {
  if (!openMenuEl) return;
  document.removeEventListener("pointerdown", openMenuEl.outside, true);
  openMenuEl.el.remove();
  openMenuEl = null;
}

/** In-page dialog. onOk(back) may throw to show an error and keep the dialog open. */
export function dialog(html, onOk, { okLabel = "OK", danger = false, wide = false, cancel = true } = {}) {
  injectUiCss();
  const before = document.activeElement;
  const back = document.createElement("div");
  back.className = "mw-dlg-back";
  back.innerHTML = `<div class="mw-dlg${wide ? " wide" : ""}" role="dialog" aria-modal="true">${html}<p class="err" role="alert"></p><div class="btns">` +
    `${cancel ? '<button type="button" class="cancel">Cancel</button>' : ""}<button type="button" class="ok${danger ? " danger" : ""}">${esc(okLabel)}</button></div></div>`;
  document.body.appendChild(back);
  const close = () => { back.remove(); before?.focus?.(); };
  back.querySelector(".cancel")?.addEventListener("click", close);
  back.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); back.querySelector(".ok").click(); }
  });
  back.querySelector(".ok").onclick = async () => {
    try { await onOk?.(back); close(); }
    catch (e) { back.querySelector(".err").textContent = e.message; }
  };
  (back.querySelector("input") ?? back.querySelector(".ok")).focus();
  back.querySelector("input")?.select?.();
  return back;
}

export function promptName(title, value, onOk, okLabel = "Save") {
  return dialog(`<h2>${esc(title)}</h2><input type="text" maxlength="60" value="${esc(value ?? "")}" aria-label="${esc(title)}">`,
    async (back) => onOk(back.querySelector("input").value), { okLabel });
}
