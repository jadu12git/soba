// Trading Challenges: the trophy icon in the right sidebar (after Market Watch, the Journal,
// Analytics and the Academy), the compact panel, the full workspace, and the indicator above the
// chart that says when a challenge account is on screen.
//
//   model.js          pure helpers (labels, filters, event texts, builder settings): tested in Node
//   api.js            REST calls (/v1/challenges/...)
//   accounts.js       which account the page shows: practice or a challenge phase
//   bar.js            the account indicator above the chart
//   views.js          rule cards, challenge cards and the live dashboard (HTML from server data)
//   panel.js          the compact sidebar panel
//   workspace.js      the full workspace; attempt.js, report.js and builder.js are its big pages
//   equity-chart.js   equity with step thresholds (SVG); replay.js  read-only candles of a phase
//   ticket-review.js  the challenge part of the order ticket
//
// The server owns the rules. It checks every price update and every order, also while no page is
// open; nothing in this folder can change a limit, a balance or a result. Live values arrive in
// the `challenge` block of the existing account channel, on the page's one WebSocket.

import { createChallengesApi } from "./api.js";
import { createAccounts } from "./accounts.js";
import { createBar } from "./bar.js";
import { createChallengesPanel, TROPHY } from "./panel.js";
import { createWorkspace } from "./workspace.js";
import { injectChallengesCss } from "./styles.js";
import { ticketReviewHtml } from "./ticket-review.js";
import { accountTitle, createDeduper, eventNotice, isOpen, scopeOptions } from "./model.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/**
 * opts: { sidebar, trading, LC, barHost, page (see accounts.js), connected(), say(text, level),
 *         academy, journal, analytics }
 */
export function addChallenges(opts) {
  injectChallengesCss();
  const { trading } = opts;
  const api = createChallengesApi(trading.client);
  let panel = null, workspace = null, prefs = {}, timer = 0;
  const once = createDeduper();
  const say = (text, level) => opts.say(text, level);

  const accounts = createAccounts({ page: opts.page, api, trading, say, onChange: () => redraw(true) });
  const ctx = {
    api, accounts, say, LC: opts.LC,
    connected: () => opts.connected(),
    openWorkspace,
    openAcademy: (section, arg) => opts.academy.openWorkspace(section, arg),
    curriculum: () => opts.academy.api.curriculum(),
    openJournal: (scope, label) => opts.journal.openWorkspace("trades", null, { scope, label }),
    openTrade: (trade, scope) => opts.journal.openReview(trade, scope),
    openAnalytics: (scope, label) => opts.analytics.openWorkspace("overview", { scope, label }),
    async setPrefs(p) { prefs = await api.setPrefs(p); },
    act,
  };
  const bar = createBar(opts.barHost, ctx);

  function redraw(all = false) { bar.render(); panel?.render(); if (all || workspace) workspace?.live(); }

  function openWorkspace(section = "discover", arg = null) {
    workspace ??= createWorkspace({ ...ctx, onClose: () => panel?.refresh() });
    workspace.open(section, arg);
  }

  /** What the buttons do. Resolves true when it worked. Errors are said, never swallowed. */
  async function act(a, name, arg) {
    try {
      if (name === "open") await accounts.enter(a);
      else if (name === "begin") { await accounts.enter(a); accounts.put(await api.begin(a.id)); }
      else if (name === "suspend") { accounts.put(await api.suspend(a.id)); say("Challenge paused. Everything stands still until you resume."); }
      else if (name === "resume") { accounts.put(await api.resume(a.id)); await accounts.enter(accounts.open.find((x) => x.id === a.id) ?? a); }
      else if (name === "speed") accounts.put(await api.speed(a.id, arg));
      else if (name === "next") { say("Building the next phase's market. This takes a few seconds."); accounts.put(await api.next(a.id)); }
      else if (name === "report") openWorkspace("attempt", a.id);
      workspace?.changed(accounts.open.find((x) => x.id === a.id) ?? a);
      panel?.refresh();
      return true;
    } catch (e) { say(e.message, "warn"); redraw(true); return false; }
  }

  opts.sidebar.register({
    id: "challenges",
    label: "Trading Challenges",
    shortcut: `${IS_MAC ? "⌥" : "Alt+"}C`,
    icon: TROPHY,
    width: 340,
    mount(el) { panel = createChallengesPanel(el, ctx); },
    onShow() { panel?.onShow(); },
    onHide() { panel?.onHide(); },
  });
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyC") return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    opts.sidebar.toggle("challenges");
  });
  // While the connection is down the numbers on screen are old: say so within a few seconds.
  let was = true, restoring = null;
  setInterval(() => {
    const now = opts.connected();
    if (now !== was) { was = now; if (now) accounts.refresh().catch(() => {}); redraw(true); }
    // After a server restart the challenge's market is rebuilt first. Ask until it is back, then
    // connect again, so the chart, Market Watch and the account all subscribe to it once more
    // (the server refused those subscriptions while the market didn't exist).
    const a = accounts.current();
    if (now && a?.recovering) { restoring = a.id; soon(0); }
    else if (now && accounts.waiting) accounts.restore().catch(() => {});
    else if (now && a && restoring === a.id) { restoring = null; opts.page.reconnect(); }
  }, 1500);

  /** Read the state again a moment after something happened (several events make one request). */
  function soon(ms = 300) { clearTimeout(timer); timer = setTimeout(() => accounts.refresh().then(() => { const a = accounts.current(); if (a) workspace?.changed(a); panel?.refresh(); }).catch(() => {}), ms); }

  return {
    api, accounts, openWorkspace,
    get panel() { return panel; },
    get workspace() { return workspace; },
    /** After the page has loaded: preferences, and back to the challenge that was on screen. */
    async start() {
      if (!trading.client.token) return;   // a first visit has no challenges
      try { prefs = await api.prefs(); } catch { /* defaults: show everything */ }
      try { await accounts.restore(); } catch (e) { say(`Challenges: ${e.message}`, "warn"); }
    },
    /** Every account event of the account on screen. */
    onAccountEvent(ev, accountId) {
      if (!ev.type.startsWith("challenge.")) return;
      accounts.noteEvent(accountId, ev);
      if (!["challenge.warning", "challenge.threshold_raised", "challenge.order_flagged"].includes(ev.type)) soon();
      redraw();
    },
    /** New numbers for the account on screen. */
    onAccount() { redraw(); },
    /** The message for a challenge event: { text, level, always } or null. */
    notice(ev) {
      const m = eventNotice(ev, prefs);
      if (!m || (!m.always && prefs.toasts === false) || !once(m.key)) return null;
      return m;
    },
    ticketReview: ticketReviewHtml,
    /** Attempts to offer as a scope in the journal and analytics. */
    async scopes() { const [open, ended] = await Promise.all([api.active(), api.history({ limit: 50 })]); return scopeOptions([...open, ...ended.attempts]); },
    /** Name of the account on screen for the order ticket, or null for practice. */
    accountLabel() { const a = accounts.current(); return a ? accountTitle(a) : null; },
    /** Market Watch: may this instrument be traded in the challenge on screen? null = no challenge. */
    permitted(symbol) {
      const a = accounts.current();
      if (!a || !isOpen(a)) return null;
      const p = a.detail.phase_list[a.phase - 1];
      return p.instruments.includes(symbol) && !(p.view_only ?? []).includes(symbol);
    },
  };
}
