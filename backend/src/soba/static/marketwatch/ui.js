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
const CAT_COLOR = { fx: "var(--info-text)", commodity: "var(--warn-text)", index: "var(--good-text)", crypto: "var(--violet)" };
export function instIcon(inst, size = 28) {
  const letters = (inst?.symbol ?? "?").slice(0, inst?.asset_class === "fx" ? 3 : 2);
  return `<span class="mw-ico" aria-hidden="true" style="width:${size}px;height:${size}px;background:${CAT_COLOR[inst?.asset_class] ?? "var(--tx3)"};font-size:${size < 24 ? 8 : 10}px">${esc(letters)}</span>`;
}

const CSS = `
.mw-ico { flex:none; border-radius:50%; display:inline-grid; place-items:center; font-weight:700; color:var(--bg1); letter-spacing:-.02em; }
.mw-menu { position:fixed; z-index:90; min-width:210px; max-width:300px; max-height:calc(100vh - 16px); overflow:auto; padding:calc(5px*var(--d,1));
  background:var(--bg3); border:1px solid var(--bg6); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5); color:var(--tx0); font-size:calc(13px*var(--fs,1)); }
.mw-menu h5 { margin:6px 8px 2px; font-size:calc(10.5px*var(--fs,1)); font-weight:600; color:var(--tx4); text-transform:uppercase; letter-spacing:.05em; }
.mw-menu button { display:flex; align-items:center; gap:calc(8px*var(--d,1)); width:100%; padding:calc(6px*var(--d,1)) calc(8px*var(--d,1)); border:none; border-radius:6px; background:transparent;
  color:inherit; font:inherit; text-align:left; cursor:pointer; }
.mw-menu button:hover, .mw-menu button:focus-visible { background:color-mix(in srgb, var(--ink) 8%, transparent); outline:none; }
.mw-menu button[aria-checked="true"]::after { content:"✓"; margin-left:auto; color:var(--accent-fg); }
.mw-menu button.danger { color:var(--bad-text); }
.mw-menu button:disabled { color:var(--tx4); cursor:default; background:transparent; }
.mw-menu hr { border:none; border-top:1px solid var(--bg5); margin:4px 2px; }
.mw-dlg-back { position:fixed; inset:0; z-index:85; background:rgba(0,0,0,.45); display:grid; place-items:center; }
.mw-dlg { width:min(420px, calc(100vw - 24px)); background:var(--bg3); color:var(--tx0); border:1px solid var(--bg6); border-radius:12px; padding:calc(16px*var(--d,1));
  box-shadow:0 18px 48px rgba(0,0,0,.55); font-size:calc(13px*var(--fs,1)); }
.mw-dlg.wide { width:min(760px, calc(100vw - 24px)); max-height:86vh; overflow:auto; }
.mw-dlg h2 { margin:0 0 10px; font-size:calc(15px*var(--fs,1)); }
.mw-dlg p { margin:0 0 10px; color:var(--tx1); line-height:1.45; }
.mw-dlg input[type=text] { width:100%; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border-radius:8px; border:1px solid var(--bg6); background:var(--bg1); color:var(--tx0); font:inherit; }
.mw-dlg input[type=text]:focus { outline:2px solid var(--accent); outline-offset:-1px; }
.mw-dlg .err { color:var(--bad-text); min-height:1.2em; margin:6px 0 0; }
.mw-dlg .btns { display:flex; justify-content:flex-end; gap:calc(8px*var(--d,1)); margin-top:12px; }
.mw-dlg .btns button { border:1px solid var(--bg6); background:var(--bg4); color:var(--tx0); border-radius:8px; padding:calc(6px*var(--d,1)) calc(14px*var(--d,1)); font:inherit; cursor:pointer; }
.mw-dlg .btns button.ok { background:var(--accent); border-color:var(--accent); color:var(--on-accent); font-weight:600; }
.mw-dlg .btns button.ok.danger { background:var(--down); border-color:var(--down); color:var(--ink); }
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
