// The full Leaderboards & Competitions workspace. It opens over the page like the journal's and
// the challenges' workspaces; the chart and every market keep running underneath and are never
// rebuilt. This file is the frame (navigation, focus, dialogs shared by pages); the pages are in
// pages-main.js, pages-compete.js and pages-results.js.

import { openDialog } from "../journal/ui.js";
import { PODIUM } from "./styles.js";
import { SECTIONS, confirmations, esc, realDate } from "./model.js";
import { tickTimes } from "./views.js";
import { mainPages } from "./pages-main.js";
import { competePages } from "./pages-compete.js";
import { resultPages } from "./pages-results.js";

const NAV = { competition: "competitions", private: "competitions", result: "results", trader: "profile", admin: "profile" };

export function createWorkspace(ctx) {
  const root = document.createElement("div");
  root.className = "ch-ws cp-ws";
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Leaderboard and Competition");
  root.innerHTML = `<div class="jr-ws-top"><h1>${PODIUM}Leaderboard &amp; Competition</h1><span class="jr-pill sim">Virtual money, simulated markets</span><span class="grow"></span>
      <button type="button" class="jr-ibtn notes">Notifications</button><button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Competition sections">${SECTIONS.map(([id, l]) => `<button type="button" data-sec="${id}">${esc(l)}</button>`).join("")}</nav>
      <main class="jr-ws-content" tabindex="-1"></main></div>`;
  document.body.appendChild(root);
  const main = root.querySelector("main"), { api, store } = ctx;
  let section = "overview", current = null, page = null, before = null, showing = 0, names = null, challengeNames = null, timer = 0;

  root.querySelector(".close").onclick = () => close();
  root.querySelector(".notes").onclick = () => notifications();
  root.querySelectorAll("[data-sec]").forEach((b) => (b.onclick = () => show(b.dataset.sec)));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back")) { e.preventDefault(); close(); }
    if (e.key === "Tab") {
      const f = [...root.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });

  function open(sec = "overview", arg = null) {
    if (root.hidden) before = document.activeElement;
    root.hidden = false;
    clearInterval(timer);
    timer = setInterval(() => { tickTimes(main, store.clock.now()); page?.tick?.(); }, 1000);
    show(sec, arg);
  }
  function close() {
    page?.destroy?.(); page = null; showing++;
    clearInterval(timer);
    root.hidden = true;
    ctx.onClose?.();
    before?.focus?.();
  }

  async function show(sec, arg = null, { keep = false } = {}) {
    page?.destroy?.(); page = null;
    if (!Object.hasOwn(PAGES, sec)) { sec = "overview"; arg = null; } // an old or mistyped link
    section = sec; current = arg;
    const nav = NAV[sec] ?? sec, my = ++showing, top = main.scrollTop;
    root.querySelectorAll("[data-sec]").forEach((b) => { if (b.dataset.sec === nav) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    if (!keep) { main.innerHTML = '<p class="ch-empty" role="status">Loading…</p>'; main.scrollTop = 0; main.focus({ preventScroll: true }); }
    dot();
    try {
      page = (await PAGES[sec](arg, () => my === showing && !root.hidden)) ?? null;
      if (keep && my === showing) main.scrollTop = top;
    } catch (e) {
      if (my !== showing) return;
      main.innerHTML = `<p class="jr-warn" role="alert">${esc(e.message)}</p><div class="ch-btns"><button type="button" class="jr-ibtn again">Try again</button></div>`;
      main.querySelector(".again").onclick = () => show(sec, arg);
    }
  }

  /** The links every page uses. */
  function wire(el = main) {
    const on = (attr, fn) => el.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = () => fn(b.dataset[attr], b)));
    ctx.wire(el);
    on("go", (s, b) => show(s, b.dataset.arg || null));
    on("lesson", (id) => ctx.openAcademy("lesson", id));
    on("challenge", (id) => ctx.openChallenge(id));
    on("lab", (id) => ctx.openAcademy("lab", id));
  }

  /** Titles of lessons and challenges, so a recommendation shows a name and not an id. */
  async function lessonNames() {
    if (!names) try { names = Object.fromEntries((await ctx.curriculum()).modules.flatMap((m) => m.lessons).map((l) => [l.id, l.title])); } catch { return {}; }
    return names;
  }

  function dot() {
    const n = store.unread, b = root.querySelector(".notes");
    b.textContent = n ? `Notifications (${n} new)` : "Notifications";
  }

  async function notifications() {
    let r;
    try { r = await api.notifications(); } catch (e) { return ctx.say(e.message, "warn"); }
    const dlg = openDialog("Notifications", `<div style="max-height:60vh;overflow:auto" tabindex="0" role="region" aria-label="Notification list">${r.items.map((n) => `<div class="cp-note ${n.read ? "" : "new"}"><div class="b"><b>${esc(n.data.title)}</b><p class="jr-small" style="margin:3px 0 0">${esc(n.data.text)}</p><span class="jr-small jr-muted">${esc(realDate(n.at))}</span></div>${n.data.competition ? `<button type="button" class="jr-ibtn" data-n="${esc(n.data.competition)}">Open<span class="sr"> ${esc(n.data.title)}</span></button>` : ""}</div>`).join("") || '<p class="ch-empty">Nothing yet.</p>'}</div>`, { wide: true, cancelLabel: "Close", extra: '<button type="button" class="jr-ibtn set">Settings</button>' });
    dlg.root.querySelectorAll("[data-n]").forEach((b) => (b.onclick = () => { dlg.close(); show("competition", b.dataset.n); }));
    dlg.root.querySelector(".set").onclick = () => { dlg.close(); show("profile", "settings"); };
    if (r.unread) { try { store.unread = (await api.readNotifications()).unread; dot(); ctx.badge(); } catch { /* they stay unread */ } }
  }

  /** One confirmation for every way into a competition. Resolves after the server has accepted. */
  function confirmRules(d, { title, okLabel, run, note = "" }) {
    const x = d.definition ?? d;
    openDialog(title, `<dl class="cp-dlg-list">${confirmations(d).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>${note ? `<p>${esc(note)}</p>` : ""}
      <p class="jr-small jr-muted">The complete rules, with the disconnection, withdrawal and integrity policies, are on the competition's page. They can't change after you register.</p>
      <label class="ch-check"><input type="checkbox" name="ok"> <span>I have read the rules, including the limits, the scoring and what happens when I lose the connection.</span></label>`,
    { wide: true, okLabel, onOk: async (r) => {
      if (!r.querySelector("[name=ok]").checked) throw new Error("Confirm that you have read the rules.");
      await run(x);
    } });
  }

  const env = { ctx, api, store, main, root, show, close, wire, lessonNames, confirmRules, reload: () => show(section, current, { keep: true }), openDialog };
  const PAGES = { ...mainPages(env), ...competePages(env), ...resultPages(env) };

  return {
    open, close,
    get isOpen() { return !root.hidden; },
    get section() { return section; },
    /** Something happened: { what, data } from the store. A page may take it, or ask for a reload. */
    live(what, data) { if (root.hidden) return; dot(); page?.live?.(what, data); },
  };
}
