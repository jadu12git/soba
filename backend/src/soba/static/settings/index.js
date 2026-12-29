// Platform settings: the gear at the bottom of the right sidebar.
//
//   ../../settings/registry.json   every setting, once: type, limits, default, words, where it is kept
//   store.js        reading, changing, saving, offline, other devices
//   apply.js        what each setting does
//   controls.js     one row: name, explanation, control
//   page.js         the full page, its search and its panels (look.js, accounts.js, personal.js)
//   quick.js        the sidebar panel          palette.js   Ctrl/Cmd+K
//   workspaces.js   named arrangements         practice.js  your own markets
//   guide.js        five questions             search.js    finding a setting

import { registerShortcut } from "../shortcuts.js";
import { openDialog } from "../journal/ui.js";
import { injectJournalCss } from "../journal/styles.js";
import { connect } from "./apply.js";
import { resetAccount } from "./accounts.js";
import { valueText } from "./controls.js";
import { openGuide } from "./guide.js";
import { createPage } from "./page.js";
import { createPalette } from "./palette.js";
import { lostScreen, useCode } from "./personal.js";
import { createPractice } from "./practice.js";
import { createQuick } from "./quick.js";
import { createStore, ownerMark, CACHE_KEY } from "./store.js";
import { GEAR, injectSettingsCss } from "./styles.js";
import { createWorkspaces } from "./workspaces.js";

const registry = () => JSON.parse(document.getElementById("soba-registry").textContent);
let connection = null;          // the client arrives with the trading module, after the first colors

/** The settings before anything else exists: from this browser, without waiting for the server. */
export function settingsStore() {
  const token = () => { try { return JSON.parse(localStorage.getItem("soba.trading.v1") ?? "{}").token ?? ""; } catch { return ""; } };
  return createStore({ registry: registry(), storage: localStorage, req: (...a) => (connection ? connection(...a) : Promise.reject(Object.assign(new Error("not ready"), { status: 0 }))), owner: () => ownerMark(token()) });
}

export function addSettings(app) {
  injectSettingsCss(); injectJournalCss();
  const { store, sidebar, trading, say } = app, client = trading.client, reg = registry();
  connection = (m, p, b) => client.req(m, p, b);
  const req = connection;
  const ws = createWorkspaces({ store, req, app }), practice = createPractice({ req, app, store, say });
  let page = null, quick = null;
  const getPage = () => (page ??= createPage(env));

  /** Make a file in the browser and save it. */
  const save = (name, data) => { const a = document.createElement("a"); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  const env = {
    store, app, registry: reg, req, ws, practice, say, save,
    open(t = {}, find = false) { document.querySelectorAll(".st-pal-back").forEach((x) => x.remove()); getPage().open(t); if (find) page.focusSearch(); },
    go: (t) => getPage().open(t), close: () => page?.close(), closePage: () => page?.close(), refresh: () => page?.refresh(), page: getPage,
    guide: () => openGuide(env),
    async download(path, method, name) {
      const r = await fetch(path, { method, headers: { Authorization: `Bearer ${client.token}` } });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail ?? `Not downloaded (${r.status})`); }
      save(/filename="?([^";]+)/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? name, await r.blob());
    },
    /** Another profile in this browser. The page starts again so nothing of the old one stays. */
    signIn(token) { store.forget(false); client.signIn(token); location.reload(); },
    ended(text) { lostScreen(env, text); },
    // Settings that need more than a saved value.
    special: {
      "trading.one_click": async (v) => { const on = await trading.setOneClick(v); return { ok: on === v, errors: {} }; },
      "notifications.desktop": async (v) => {
        if (v && !("Notification" in globalThis)) return { errors: { "notifications.desktop": "This browser can't show them." } };
        if (v && Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") return { errors: { "notifications.desktop": "Your browser doesn't allow them for SOBA. You can change that in the browser's settings for this site." } };
        return store.set({ "notifications.desktop": v });
      },
    },
  };
  // Privacy settings that show more of you, or delete something, ask first.
  for (const d of store.defs.values()) if (d.apply === "confirm" && !env.special[d.id]) env.special[d.id] = (v) => new Promise((done) => {
    openDialog(`${d.label}: ${valueText(d, v)}?`, `<p></p><p>Now: <b></b>. After: <b></b>.</p>`, { okLabel: "Change it", async onOk() { const r = await store.set({ [d.id]: v }); if (!r.ok) throw new Error(r.errors[d.id]); done(r); }, onClose: () => done({ ok: false, errors: {} }) });
    const box = [...document.querySelectorAll(".jr-dlg")].at(-1), [p] = box.querySelectorAll("p"), [a, b] = box.querySelectorAll("b");
    p.textContent = d.desc; a.textContent = valueText(d, store.get(d.id)); b.textContent = valueText(d, v);
  });

  const link = connect(store, app);
  const palette = createPalette({ ...env, page: getPage });

  // ---- the gear, the shortcuts, links from other parts --------------------------------------------
  sidebar.register({ id: "settings", label: "Settings", icon: GEAR, width: 340, foot: true, mount(el) { quick = createQuick(el, env); if (store.loaded && !ws.loaded) ws.load().catch(() => {}); }, onShow() { quick?.top(); } });
  registerShortcut({ id: "panel.settings", label: "Quick settings", group: "Panels", keys: "Alt+Comma", search: "gear preferences", run: () => { if (!page?.isOpen) sidebar.toggle("settings"); } });
  registerShortcut({ id: "settings.open", label: "All settings", group: "Settings", keys: "Mod+Comma", always: true, search: "preferences options", run: () => env.open({}) });
  registerShortcut({ id: "app.palette", label: "Search commands", group: "Settings", keys: "Mod+KeyK", always: true, run: () => palette.open() });
  registerShortcut({ id: "settings.theme", label: "Switch between light and dark", group: "Settings", keys: "", search: "theme night", run: () => store.set({ "appearance.theme": document.documentElement.dataset.theme === "dark" ? "light" : "dark" }) });
  registerShortcut({ id: "settings.shortcuts", label: "Show all shortcuts", group: "Settings", keys: "", search: "keys help", run: () => env.open({ panel: "shortcuts" }) });
  for (const [id, label] of [["layout.drawing_toolbar", "Show or hide the drawing toolbar"], ["layout.trading_panel", "Show or hide the trading panel"], ["layout.status_bar", "Show or hide the status bar"], ["layout.chart_buttons", "Show or hide the zoom buttons"]]) registerShortcut({ id: `view.${id.slice(7)}`, label, group: "On screen", keys: "", search: "view layout", run: () => store.set({ [id]: !store.get(id) }) });
  registerShortcut({ id: "app.practice", label: "New practice market", group: "Trading", keys: "", search: "simulation speed scenario", run: () => env.open({ panel: "practice_markets" }) });
  if (app.paletteButton) app.paletteButton.onclick = () => palette.open();
  // A button anywhere with data-settings="risk" (a panel), "trading" (a category) or a setting's id.
  document.addEventListener("click", (e) => {
    const t = e.target.closest?.("[data-settings]")?.dataset.settings;
    if (t) env.open(store.defs.has(t) ? { setting: t } : reg.panels.some((p) => p.id === t) ? { panel: t } : { category: t });
  });

  // ---- the server ----------------------------------------------------------------------------------------
  store.onNote((n) => say(n.text, n.kind === "refused" || n.kind === "storage" ? "warn" : "info"));
  client.onEnded((text) => env.ended(text));
  window.addEventListener("storage", (e) => { if (e.key === CACHE_KEY) store.fromStorage(); });
  window.addEventListener("online", () => store.online());
  window.addEventListener("pagehide", () => { store.flush().catch(() => {}); });
  let sub = null, n = 0, tries = 0;
  function subscribe() { sub = `set${++n}`; app.send({ op: "subscribe", channel: "settings", id: sub, token: client.token }); }
  async function load() {
    try {
      const r = await store.load();
      if (r) link.link(r);
      subscribe();
      return true;
    } catch (e) {
      // The defaults and this browser's copy are in use; trading doesn't wait for this.
      console.warn("settings:", e.message);
      if (e.code !== "session_ended") setTimeout(() => { if (!store.loaded) load(); }, Math.min(60, 5 * 2 ** tries++) * 1000);
      return false;
    }
  }
  return {
    store, ws, practice, palette, look: link.look, open: env.open, guide: env.guide, env,
    get page() { return page; }, get failed() { return link.failed; },
    resetAccount: (a) => resetAccount(env, a), useCode: () => useCode(env),
    oneClick(on) { req("POST", "/v1/settings/one-click", { on }).catch(() => { /* history only */ }); },
    onMessage(m) {
      if (m.type === "settings" && m.id === sub) { store.remote(m.rev); if (ws.loaded) ws.load().catch(() => {}); return true; }
      if (m.type === "error" && m.code === "session_ended") { client.noteEnded(m.message); return true; }
      return m.id === sub && m.type === "snapshot";
    },
    onWsOpen() { sub = null; if (practice.current()) practice.load().catch(() => {}); if (store.loaded) { subscribe(); store.online(); store.load().catch(() => {}); } },
    /** After the chart is there. */
    async start() {
      const panel = store.get("general.start_panel");
      if (panel === "none") sidebar.close(); else if (panel !== "last") sidebar.show(panel === "market-watch" ? "watch" : panel);
      if (!(await load())) return;
      await practice.restore();
      try {
        await ws.load();
        const d = ws.list().find((x) => x.is_default);
        if (d) await ws.open(d.id);
      } catch (e) { say(`Your workspaces could not be loaded: ${e.message}`, "warn"); }
      if (!store.get("app.onboarding") && !store.rev) say("New here? Five short questions set SOBA up for you.", "info", { action: { label: "Start", run: env.guide } });
    },
  };
}
