// The coaching workspace: AI Chat, Trading Reviews, Personal Development, Improvement Plan,
// Coaching History, Saved Lessons and Coach Settings. It opens over the page like the other
// workspaces; the chart and every market keep running underneath and are never rebuilt.

import { COACH_ICON } from "./styles.js";
import { SECTIONS, esc } from "./model.js";
import { createChat } from "./chat.js";
import { createHistoryList } from "./history.js";
import { recordPages } from "./pages.js";
import { settingsPage } from "./settings.js";

export function createWorkspace(ctx) {
  const root = document.createElement("div");
  root.className = "ch-ws co-ws co-root"; root.hidden = true;
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "AI Trading Coach");
  root.innerHTML = `<div class="jr-ws-top"><h1>${COACH_ICON}AI Trading Coach</h1><span class="jr-pill sim">For learning, simulated markets</span><span class="grow"></span><button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Coach sections">${SECTIONS.map(([id, l]) => `<button type="button" data-sec="${id}">${esc(l)}</button>`).join("")}</nav><main class="jr-ws-content" tabindex="-1"></main></div>`;
  document.body.appendChild(root);
  const main = root.querySelector("main");
  let section = "chat", current = null, page = null, before = null, showing = 0;

  root.querySelector(".close").onclick = () => close();
  root.querySelectorAll("[data-sec]").forEach((b) => (b.onclick = () => show(b.dataset.sec)));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back")) { e.preventDefault(); close(); }
    if (e.key !== "Tab") return;
    const f = [...root.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")].filter((x) => !x.disabled && x.offsetParent !== null);
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  });

  function open(sec = "chat", arg = null) {
    if (root.hidden) before = document.activeElement;
    root.hidden = false;
    ctx.onOpen?.();
    show(sec, arg);
  }
  function close() {
    page?.destroy?.(); page = null; showing++;
    root.hidden = true;
    ctx.onClose?.();
    before?.focus?.();
  }
  async function show(sec, arg = null, { keep = false } = {}) {
    if (!Object.hasOwn(PAGES, sec)) sec = "chat";
    page?.destroy?.(); page = null;
    section = sec; current = arg;
    const my = ++showing, top = main.scrollTop;
    root.querySelectorAll("[data-sec]").forEach((b) => { if (b.dataset.sec === sec) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    main.classList.toggle("chat", sec === "chat");
    if (!keep) { main.innerHTML = '<p class="ch-empty" role="status">Loading…</p>'; main.scrollTop = 0; main.focus({ preventScroll: true }); }
    try {
      const p = (await PAGES[sec](arg, () => my === showing && !root.hidden)) ?? null;
      if (my !== showing) { p?.destroy?.(); return; }
      page = p;
      if (keep) main.scrollTop = top;
    } catch (e) {
      if (my !== showing) return;
      main.innerHTML = `<p class="jr-warn" role="alert">${esc(e.message)}</p><div class="ch-btns"><button type="button" class="jr-ibtn again">Try again</button></div>`;
      main.querySelector(".again").onclick = () => show(sec, arg);
    }
  }

  async function chat() {
    main.innerHTML = '<div class="co-split"><aside class="hist" aria-label="Conversations"></aside></div>';
    const split = main.querySelector(".co-split"), list = createHistoryList(split.querySelector(".hist"), ctx);
    const view = createChat(split, ctx, { big: true });
    if (!ctx.session.state.overview) await ctx.session.refresh();
    view.focus();
    return { focus: view.focus, destroy() { list.destroy(); view.destroy(); } };
  }
  const env = { ctx, main, show, reload: () => show(section, current, { keep: true }) };
  const PAGES = { chat, ...recordPages(env), settings: settingsPage(env) };

  return { open, close, show, get isOpen() { return !root.hidden; }, get section() { return section; }, get page() { return page; } };
}
