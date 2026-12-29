// The community workspace: navigation, content, and what fits next to it. It opens over the page
// like the other workspaces; the chart and every market keep running underneath, never rebuilt.

import { composerPage } from "./composer.js";
import { comparePage, explorePage, feedPage, lessonPage, savedPage, searchPage, tagPage } from "./pages.js";
import { eventsPage, groupPage, groupsPage } from "./groups.js";
import { messagesPage } from "./messages.js";
import { moderationPage } from "./moderation.js";
import { postPage } from "./post.js";
import { decisionsPage, guidelinesPage, notificationsPage, profilePage, settingsPage } from "./people.js";
import { COMMUNITY_ICON } from "./styles.js";
import { esc } from "./model.js";

const NAV = [["home", "Home"], ["explore", "Explore"], ["ideas", "Chart Ideas"], ["discussions", "Discussions"], ["groups", "Study Groups"], ["events", "Challenges & Events"], ["following", "Following"], ["messages", "Messages"], ["saved", "Saved"], ["profile", "My Profile"]];
const PARENT = { group: "groups", tag: "explore", lesson: "discussions", settings: "profile", decisions: "profile", compare: "saved", search: "explore" };

export function createWorkspace(ctx) {
  const { store } = ctx, root = document.createElement("div");
  root.className = "ch-ws cm-ws"; root.hidden = true;
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Social & Community");
  root.innerHTML = `<div class="jr-ws-top"><h1>${COMMUNITY_ICON}Social & Community</h1><button type="button" class="jr-ibtn bk" disabled>Back</button><span class="grow"></span><button type="button" class="jr-ibtn se">Search</button><button type="button" class="jr-ibtn no">Notifications</button><button type="button" class="jr-ibtn cr">Create post</button><button type="button" class="jr-btn close">Back to chart</button></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Community sections">${NAV.map(([id, l]) => `<button type="button" data-nav="${id}">${esc(l)}</button>`).join("")}<hr><button type="button" data-nav="guidelines">Guidelines</button><button type="button" data-nav="moderation" hidden>Moderation</button></nav><main class="jr-ws-content" tabindex="0" aria-label="Community page"></main></div>`;
  document.body.append(root);
  const main = root.querySelector("main"), $ = (s) => root.querySelector(s);
  let cur = { sec: "home", arg: null, opts: {} }, trail = [], page = null, showing = 0, before = null;

  const P = {
    home: (m, a) => feedPage(m, ctx, "home", a), ideas: (m) => feedPage(m, ctx, "ideas"), discussions: (m) => feedPage(m, ctx, "discussions"), following: (m) => feedPage(m, ctx, "following"),
    explore: (m) => explorePage(m, ctx), search: (m, a) => searchPage(m, ctx, a), tag: (m, a) => tagPage(m, ctx, a), lesson: (m, a) => lessonPage(m, ctx, a), saved: (m, a) => savedPage(m, ctx, a), compare: (m, a) => comparePage(m, ctx, a),
    groups: (m) => groupsPage(m, ctx), group: (m, a) => groupPage(m, ctx, a), events: (m, a) => eventsPage(m, ctx, a), messages: (m, a) => messagesPage(m, ctx, a),
    profile: (m, a, o) => profilePage(m, ctx, a, o), settings: (m) => settingsPage(m, ctx), notifications: (m) => notificationsPage(m, ctx), decisions: (m) => decisionsPage(m, ctx), guidelines: (m) => guidelinesPage(m, ctx),
    post: (m, a, o) => postPage(m, ctx, a, o), compose: (m) => composerPage(m, ctx), moderation: (m, a) => moderationPage(m, ctx, a),
  };
  ctx.scroller = main;
  function badges() {
    const me = store.me, n = me?.unread ?? { notifications: 0, messages: 0 };
    const b = (el, text, k, word) => { el.innerHTML = `<span>${text}</span>${k ? ` <span class="cm-n" aria-label="${k} ${word}">${k > 99 ? "99+" : k}</span>` : ""}`; };
    b($(".no"), "Notifications", n.notifications, "new"); b($('[data-nav="messages"]'), "Messages", n.messages, "unread");
    $('[data-nav="moderation"]').hidden = !me?.moderator;
  }
  store.on((w) => { if (w === "me") badges(); });
  $(".close").onclick = () => close(); $(".bk").onclick = () => back(); $(".se").onclick = () => show("search"); $(".no").onclick = () => show("notifications"); $(".cr").onclick = () => show("compose");
  root.querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => show(b.dataset.nav)));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back, .co-menu")) { e.preventDefault(); close(); }
    if (e.key !== "Tab") return;
    const f = [...root.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")].filter((x) => !x.disabled && x.offsetParent !== null);
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  });

  /** Without a section it opens where you left it, at the same place on the page. */
  function open(sec = null, arg = null, opts = {}) {
    const again = root.hidden; if (again) before = document.activeElement;
    root.hidden = false;
    if (sec) return show(sec, arg, opts);
    return show(cur.sec, cur.arg, cur.opts, { top: cur.top, keep: true });
  }
  function close() { cur.top = main.scrollTop; page?.destroy?.(); page = null; showing++; main.replaceChildren(); root.hidden = true; ctx.onClose?.(); if (before?.isConnected) before.focus?.(); }
  const same = (a, b) => a.sec === b.sec && a.arg === b.arg;
  async function show(sec, arg = null, opts = {}, { top = 0, keep = false } = {}) {
    if (!Object.hasOwn(P, sec)) sec = "home";
    const next = { sec, arg, opts };
    if (!keep && page && !same(cur, next)) { trail.push({ ...cur, top: main.scrollTop }); trail = trail.slice(-30); }
    page?.destroy?.(); page = null; cur = next; const my = ++showing;
    $(".bk").disabled = !trail.length;
    const nav = P[sec] && NAV.some(([n]) => n === sec) || ["guidelines", "moderation"].includes(sec) ? (sec === "profile" && arg && arg !== store.me?.card?.handle ? null : sec) : PARENT[sec];
    root.querySelectorAll("[data-nav]").forEach((b) => { if (b.dataset.nav === nav) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    if (!top) { main.innerHTML = '<p class="ch-empty" role="status">Loading…</p>'; main.scrollTop = 0; main.focus({ preventScroll: true }); }
    try {
      // What is closed during a competition can change at any time, so these two ask again.
      if (!store.catalog || !store.me || sec === "compose" || sec === "events") await store.load();
      if (my !== showing) return;
      // Every page gets an element of its own, so a slow one can't write into the next one.
      const box = document.createElement("div"); box.className = "cm-page"; const built = P[sec](box, arg, opts);
      if (!top) main.replaceChildren(box);
      const p = await built;
      if (my !== showing) { p?.destroy?.(); return; }
      page = p ?? { destroy() {} };
      if (box.parentNode !== main) main.replaceChildren(box);
      if (top) main.scrollTop = top;
    } catch (e) {
      if (my !== showing) return;
      page = { destroy() {} };
      main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><p class="jr-warn" role="alert">${esc(e.status === 404 ? "This isn't available. It may have been deleted, or you may not have access." : e.message)}</p>${e.status === 503 ? "" : '<p class="cm-help">Charts, trading and learning work as usual.</p>'}<div class="ch-btns"><button type="button" class="jr-ibtn again">Try again</button><button type="button" class="jr-ibtn hm">Home</button></div></div></div>`;
      main.querySelector(".again").onclick = () => show(sec, arg, opts); main.querySelector(".hm").onclick = () => show("home");
    }
  }
  function back() { const t = trail.pop(); if (!t) return show("home"); return show(t.sec, t.arg, t.opts, { top: t.top, keep: true }); }
  const reload = () => (root.hidden ? null : show(cur.sec, cur.arg, cur.opts, { top: main.scrollTop, keep: true }));
  badges();
  return { open, close, show, back, reload, get isOpen() { return !root.hidden; }, get section() { return cur.sec; }, get arg() { return cur.arg; } };
}
