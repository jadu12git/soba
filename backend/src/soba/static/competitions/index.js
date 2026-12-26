// Leaderboards & Competitions: the podium icon in the right sidebar (after Trading Challenges),
// the compact panel, the full workspace, and the bar above the chart that names the competition
// account on screen.
//
//   model.js          pure helpers (labels, times, Learning Assist texts): tested in Node
//   api.js            REST calls (/v1/competitions/...)
//   store.js          the page's copy of the state and the one live subscription
//   accounts.js       which account the page shows: practice or a competition round
//   bar.js            the account indicator above the chart
//   views.js          cards, standings, score parts, the match view (HTML from server data)
//   panel.js          the compact sidebar panel
//   workspace.js      the frame of the full workspace; pages-main.js, pages-compete.js and
//                     pages-results.js are its pages; rating-line.js the rating chart
//
// The server owns everything that decides: clocks, prices, rules, scores, places, ratings. It
// goes on while no page is open. Nothing in this folder can change a result.

import { createCompetitionsApi } from "./api.js";
import { createStore } from "./store.js";
import { createAccounts } from "./accounts.js";
import { createBar } from "./bar.js";
import { createCompetitionsPanel, PODIUM } from "./panel.js";
import { createWorkspace } from "./workspace.js";
import { injectCompetitionsCss } from "./styles.js";
import { ticketReviewHtml } from "../challenges/ticket-review.js";
import { createDeduper, eventNotice, scopeOptions } from "./model.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const QUEUE_MS = 10_000;

/**
 * opts: { sidebar, trading, barHost, page (see accounts.js), send(message), connected(),
 *         say(text, level), academy, challenges, journal, analytics }
 */
export function addCompetitions(opts) {
  injectCompetitionsCss();
  const { trading } = opts;
  const api = createCompetitionsApi(trading.client);
  const once = createDeduper();
  const say = (text, level) => opts.say(text, level);
  let panel = null, workspace = null, timer = 0, wanted = null;

  const store = createStore({ api, send: opts.send, onChange: changed });
  const accounts = createAccounts({ page: opts.page, store, trading, say, onChange: () => { redraw(); refocus(); } });

  // ----------------------------------------------------------------------------- head-to-head
  let queue = null, poll = 0;
  const duel = {
    set(s) {
      const was = queue;
      queue = s;
      clearTimeout(poll);
      if (s?.waiting) poll = setTimeout(async () => { try { duel.set(await api.queue()); } catch { duel.set(queue); } }, QUEUE_MS);
      if (was?.waiting && !s?.waiting && !s?.match && !duel.left) say("You are no longer in the queue. A page that is asleep in the background for 30 seconds leaves it.", "warn");
      if (s?.match && s.match !== was?.match) openWhenReady(s.match);
      workspace?.live("queue", s);
    },
    async join(d) { duel.left = false; duel.set(await api.joinQueue(d)); },
    async leave() { duel.left = true; duel.set(await api.leaveQueue()); },
  };

  /** Asked for by the learner (an attempt, a match): show its account as soon as it can trade. */
  function openWhenReady(cid) {
    wanted = { cid, until: Date.now() + 120_000 };
    soon(0);
  }
  async function tryWanted() {
    if (!wanted) return;
    if (Date.now() > wanted.until) { wanted = null; return; }
    const c = accounts.active().find((x) => x.id === wanted.cid);
    if (!c?.me.market_id) return void soon(1500);
    wanted = null;
    await accounts.enter(c);
    workspace?.close();
  }

  const ctx = {
    api, store, accounts, duel, say, openWhenReady,
    connected: () => opts.connected(),
    openWorkspace,
    openAcademy: (section, arg) => opts.academy.openWorkspace(section, arg),
    openChallenge: (id) => opts.challenges.openWorkspace("challenge", id),
    curriculum: () => opts.academy.api.curriculum(),
    openJournal: (scope, label) => opts.journal.openWorkspace("trades", null, { scope, label }),
    openAnalytics: (scope, label) => opts.analytics.openWorkspace("overview", { scope, label }),
    badge, refocus,
    /** Links that work in the panel and in the workspace alike. */
    wire(el) {
      el.querySelectorAll("[data-comp]").forEach((b) => (b.onclick = () => openWorkspace("competition", b.dataset.comp)));
      el.querySelectorAll("[data-result]").forEach((b) => (b.onclick = () => openWorkspace("result", b.dataset.result)));
      el.querySelectorAll("[data-trader]").forEach((b) => (b.onclick = () => openWorkspace("trader", b.dataset.trader)));
      el.querySelectorAll("[data-enter]").forEach((b) => (b.onclick = async () => { const c = accounts.active().find((x) => x.id === b.dataset.enter); if (c && await act("enter", c)) workspace?.close(); }));
    },
    /** What the buttons do. Errors are said, never swallowed. */
    act,
  };
  async function act(name, c) {
    try {
      if (name === "enter") await accounts.enter(accounts.active().find((x) => x.id === c.id) ?? c);
      else if (name === "checkin") { store.keep(await api.checkIn(c.id)); say(`You are checked in for ${c.name}.`); await store.refresh(); }
      return true;
    } catch (e) { say(e.message, "warn"); return false; }
  }
  const bar = createBar(opts.barHost, ctx);

  function openWorkspace(section = "overview", arg = null) {
    workspace ??= createWorkspace({ ...ctx, onClose: () => panel?.refresh() });
    workspace.open(section, arg);
  }
  /** Which competition's standings should arrive: the one on screen, else a running one. */
  function refocus() {
    if (workspace?.isOpen && workspace.section === "competition") return;
    store.watch((accounts.current()?.me?.status === "active" ? accounts.current() : accounts.active()[0])?.id ?? null);
  }
  function badge() {
    const b = document.querySelector('.rsb-btn[aria-label^="Leaderboard"]');
    if (!b) return;
    let d = b.querySelector(".cp-dot");
    if (!store.unread) { d?.remove(); return; }
    if (!d) { d = document.createElement("span"); d.className = "cp-dot"; d.innerHTML = '<span class="sr"></span>'; b.style.position = "relative"; b.append(d); }
    d.title = `${store.unread} new`;
  }
  function redraw() { bar.render(); panel?.render(); workspace?.live("account"); badge(); }

  /** Something changed on the server: read the overview a moment later (several make one request). */
  function soon(ms = 300) { clearTimeout(timer); timer = setTimeout(() => store.refresh().catch(() => {}), ms); }

  function changed(what, data) {
    if (what === "overview") {
      accounts.follow().then(tryWanted).catch((e) => say(e.message, "warn"));
      if (store.overview.duel.waiting !== !!queue?.waiting || store.overview.duel.match !== (queue?.match ?? null)) duel.set(store.overview.duel);
      refocus();
    } else if (what === "notification") {
      if (store.overview?.me.prefs.toasts && once(`n:${data.id}`)) say(`${data.data.title}. ${data.data.text}`);
      soon();
    } else if (what === "match_found") { duel.set({ waiting: false, match: data.competition_id }); soon(0); }
    else if (what !== "standings") soon();
    workspace?.live(what, data);
    bar.render(); panel?.render(); badge();
  }

  opts.sidebar.register({
    id: "competitions",
    label: "Leaderboard & Competition",
    shortcut: `${IS_MAC ? "⌥" : "Alt+"}L`,
    icon: PODIUM,
    width: 340,
    mount(el) { panel = createCompetitionsPanel(el, ctx); },
    onShow() { panel?.onShow(); },
    onHide() { panel?.onHide(); },
  });
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyL") return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    opts.sidebar.toggle("competitions");
  });
  let was = true;
  setInterval(() => {                     // the time left, and whether the connection is up
    const now = opts.connected();
    if (now !== was) { was = now; if (now) soon(0); }
    bar.render();
  }, 1000);

  return {
    api, store, accounts, openWorkspace, duel,
    get panel() { return panel; },
    get workspace() { return workspace; },
    /** After the page has loaded. A visitor without an account has no competitions to restore. */
    async start() {
      if (!trading.client.token) return;
      try { await store.refresh(); await accounts.restore(); } catch (e) { say(`Competitions: ${e.message}`, "warn"); }
    },
    onWsOpen() { store.onOpen(); },
    onMessage: (m) => store.onMessage(m),
    onAccountEvent(ev) {
      if (!ev.type.startsWith("competition.")) return;
      if (["competition.breach", "competition.phase_finished"].includes(ev.type)) soon(500);
      redraw();
    },
    onAccount() { redraw(); },
    /** The message for a rule event: { text, level, always } or null. */
    notice(ev) { const m = eventNotice(ev); return m && once(m.key) ? m : null; },
    ticketReview: (p) => ticketReviewHtml(p, "Competition"),
    /** Competition entries as scopes of the journal and the analytics. */
    async scopes() { return trading.client.token ? scopeOptions((await api.links()).accounts) : []; },
    accountLabel() { const c = accounts.current(); return c ? `Competition: ${c.name}` : null; },
    /** Market Watch: may this instrument be traded here? null = no competition account on screen. */
    permitted(symbol) { const c = accounts.current(); return c ? c.instruments.includes(symbol) : null; },
  };
}
