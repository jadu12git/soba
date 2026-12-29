// AI Trading Coach: the speech-bubble icon in the right sidebar (after Leaderboard &
// Competition), the compact conversation, and the coaching workspace.
//
//   model.js         pure helpers (answers to HTML, events, chart notes): tested in Node
//   api.js           REST calls (/v1/coach/...) and the event stream of a running answer
//   session.js       the one conversation both views show: draft, context, running answer
//   chat.js          the conversation view; cards.js its cards; chart-notes.js the preview layer
//   page.js          what may be read from the chart on screen
//   panel.js, workspace.js, history.js, pages.js, settings.js, dialogs.js, ask.js   the views
//
// The page never talks to the AI provider and never sees its key. It sends a question with the
// context you chose; SOBA's server decides what the model may read, checks what comes back, and
// writes only what you confirm. Nothing in this folder can place or change an order.

import { registerShortcut } from "../shortcuts.js";
import { isoWeek } from "../journal/model.js";
import { TF_SECONDS } from "../drawings/index.js";
import { createCoachApi } from "./api.js";
import { createSession } from "./session.js";
import { createPage } from "./page.js";
import { createChartNotes } from "./chart-notes.js";
import { createPanel } from "./panel.js";
import { createWorkspace } from "./workspace.js";
import { historyDialog } from "./history.js";
import { ASKS } from "./ask.js";
import { askNotice, askOnboarding, attachDialog, inspect, memoryDialog, planDialog, showNotice, utilitiesDialog } from "./dialogs.js";
import { COACH_ICON, injectCoachCss } from "./styles.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const OTHER = ".jr-ws, .an-ws, .ac-ws, .ch-ws:not(.co-ws)"; // full pages that cover the sidebar

/**
 * opts: { sidebar, trading, chart, wrap, state, view(), indicators, drawings, openSymbol(symbol, tf),
 *         journal, analytics, academy, challenges, competitions, say(text, level) }
 */
export function addCoach(opts) {
  injectCoachCss();
  const { trading, drawings, sidebar, chart, wrap } = opts;
  const api = createCoachApi(trading.client);
  const say = (text, level) => opts.say(text, level);
  const page = { ...createPage({ state: opts.state, indicators: opts.indicators, drawings, accountId: () => trading.accountId }), openChart: opts.openSymbol };
  const session = createSession({ api, page, say });
  const notes = createChartNotes({ wrap, drawings, getSeries: () => opts.view().series, page, onChange: () => session.emit("conversation") });
  let panel = null, workspace = null, opened = false, timer = 0;

  const covered = () => [...document.querySelectorAll(OTHER)].some((x) => !x.hidden);
  const overview = async () => session.state.overview ?? session.refresh();
  const patch = (key, value) => { if (session.state.overview) session.state.overview[key] = value; session.emit("overview"); };

  const ctx = {
    api, session, notes, page, say, academyApi: opts.academy.api,
    openWorkspace, workspaceOpen: () => !!workspace?.isOpen,
    openAcademy: (section, arg) => { leave(); opts.academy.openWorkspace(section, arg); },
    selectedDrawing: () => { const ids = drawings.controller.selected; return ids.length === 1 ? drawings.store.get(ids[0]) : null; },
    weekOf: isoWeek,
    attachDialog: () => attachDialog(ctx),
    async attachChart(o) {
      if (!page.ready()) return say("No chart is open yet.", "warn");
      try { await session.attach("chart", "", page.chart(o)); } catch (e) { say(e.message, "warn"); }
    },
    inspect: (a, o) => inspect(ctx, a, o),
    historyDialog: () => historyDialog(ctx),
    utilitiesDialog: () => utilitiesDialog(ctx),
    planDialog: (p, save, o) => planDialog(ctx, p, save, o),
    memoryDialog: (m, save, o) => memoryDialog(ctx, m, save, o),
    async showNotice() { try { showNotice(ctx, await overview()); } catch (e) { say(e.message, "warn"); } },
    /** Before the first question ever: who receives it. Resolves false when it isn't accepted. */
    async ensureNotice() {
      try { const o = await overview(); return o.prefs.notice || (await askNotice(ctx, o)); } catch (e) { say(e.message, "warn"); return false; }
    },
    async acceptNotice(consents) {
      if (Object.keys(consents).length) await ctx.setConsents(consents);
      patch("prefs", (await api.acceptNotice()).prefs);
    },
    async onboarding(after) { try { askOnboarding({ ...ctx, async onboard(...a) { await ctx.onboard(...a); after?.(); } }, await overview()); } catch (e) { say(e.message, "warn"); } },
    async onboard(changes, prefs) {
      let p = (await api.onboard(changes)).prefs;
      if (Object.keys(prefs).length) p = (await api.prefs(prefs)).prefs;
      patch("prefs", p);
    },
    async setPrefs(changes) { try { patch("prefs", (await api.prefs(changes)).prefs); } catch (e) { say(e.message, "warn"); session.emit("overview"); } },
    async setConsents(changes) { patch("consents", (await api.consents(changes)).consents); },
    openNote(kind, ref) {
      if (kind === "lesson") return ctx.openRef({ kind, id: ref });
      if (kind === "plan") return openWorkspace("plan");
      return openWorkspace("reviews", `${kind}:${ref}`);
    },
    openRef, ask,
  };

  /** Leave the coach's own page before another page opens underneath it. */
  function leave() { workspace?.close(); }
  function openRef({ kind, id }) {
    if (kind === "plan") return openWorkspace("plan");
    if (kind === "session") return openWorkspace("reviews", `session:${id}`);
    if (kind === "chart") {
      const [market, symbol, tf] = id.split("/");
      if (market !== opts.state.market) return say("That chart belongs to a market that isn't open now.", "warn");
      leave();
      return opts.openSymbol(symbol, tf);
    }
    leave();
    if (kind === "post") return opts.community()?.openWorkspace("post", id);
    if (kind === "draft") return opts.community()?.openDraft(id);
    if (kind === "trade") return opts.journal.openWorkspace("trade", id);
    if (kind === "day") return opts.journal.openWorkspace("daily", id);
    if (kind === "strategy") return opts.journal.openWorkspace("playbook", id);
    if (kind === "lesson") return opts.academy.openWorkspace("lesson", id);
    if (kind === "challenge" || kind === "attempt") return opts.challenges.openWorkspace(kind, id);
    if (kind === "competition" || kind === "result") return opts.competitions.openWorkspace(kind, id);
    if (kind === "performance") return opts.analytics.openWorkspace("overview");
    if (kind === "account") return trading.showTab("positions");
  }

  function openWorkspace(section = "chat", arg = null) {
    workspace ??= createWorkspace({ ...ctx, onOpen: () => panel?.chat.visible(false), onClose: () => panel?.chat.visible(true) });
    workspace.open(section, arg);
    begin();
  }
  /** The conversation where it can be seen: the sidebar, or the workspace above another full page. */
  function openChat() {
    if (workspace?.isOpen || covered()) { openWorkspace("chat"); return; }
    sidebar.show("coach");
    setTimeout(() => panel?.chat.focus(), 0);
  }

  /**
   * A new question about something: { mode, text, attach: [[kind, ref, data]] }. It opens the coach
   * with the context as chips and a first sentence. The learner looks, changes, and sends.
   */
  async function ask({ mode = "general", text = "", attach = [] }) {
    session.start({ mode, text });
    openChat();
    for (const [kind, ref, data] of attach) try { await session.attach(kind, ref, data); } catch (e) { say(e.message, "warn"); }
    workspace?.page?.focus?.();
  }
  const askChart = (o, text = "What does this chart show? Please describe it step by step.") => ask({ mode: "chart", text, attach: [["chart", "", page.chart(o)]] });
  const askDrawing = (id) => { const data = page.drawing(id); if (data) ask({ mode: "chart", text: "I drew this. Does it fit what the chart shows?", attach: [["drawing", "", data]] }); };

  /** First time the coach is on screen: read the state and bring back the last conversation. */
  async function begin() {
    if (opened) return void session.refresh().catch(() => {});
    opened = true;
    try {
      const o = await session.refresh();
      await session.resume();
      if (o.prefs.onboarding === null && o.prefs.notice === false && !session.state.conversation && !session.state.draft && !session.state.attachments.length && !document.querySelector(".jr-dlg-back")) askOnboarding(ctx, o);
    } catch (e) { opened = false; session.state.error = e.message; session.emit("conversation"); }
  }

  sidebar.register({
    id: "coach", label: "AI Coach", shortcut: `${IS_MAC ? "⌥" : "Alt+"}I`, icon: COACH_ICON, width: 380,
    mount(el) { panel = createPanel(el, ctx); },
    onShow() { panel?.chat.visible(!workspace?.isOpen); begin(); },
    onHide() { panel?.chat.visible(false); },
  });
  registerShortcut({ id: "panel.coach", label: "AI Coach", group: "Panels", keys: "Alt+KeyI", typingIn: ".co", run: () => { if (!covered()) sidebar.toggle("coach"); } });

  // "Ask AI" buttons anywhere in the app (ask.js).
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-ai-kind]");
    if (!b) return;
    const a = ASKS[b.dataset.aiKind];
    b.closest(".jr-dlg-back")?.querySelector(".cancel")?.click(); // a dialog would stay on top
    ask({ mode: a.mode, text: a.text, attach: [[b.dataset.aiKind, b.dataset.aiRef], ...(a.also ?? [])] });
  });
  window.addEventListener("soba:ask-indicator", (e) => {
    const d = page.chart(), only = d.indicators.filter((i) => i.name === e.detail.name);
    ask({ mode: "chart", text: `What does ${e.detail.name} measure, and what do my settings change?`, attach: [["chart", "", { ...d, indicators: only, drawings: [] }]] });
  });

  // ---------------------------------------------------------------------- right click on the chart
  let menu = null;
  const closeMenu = () => { menu?.remove(); menu = null; removeEventListener("pointerdown", away, true); };
  const away = (e) => { if (menu && !menu.contains(e.target)) closeMenu(); };
  wrap.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented || !page.ready() || e.target.closest("button, input, .drw-ctx, .co-prev")) return;
    e.preventDefault(); closeMenu();
    const sel = ctx.selectedDrawing(), now = page.now(), box = wrap.getBoundingClientRect();
    const t = chart.timeScale().coordinateToTime(e.clientX - box.left), items = [[`Ask AI about this chart (${now.symbol} ${now.tf})`, () => askChart()]];
    if (typeof t === "number" && TF_SECONDS[now.tf]) items.push(["Ask AI about the chart up to this candle", () => askChart({ to: (t + TF_SECONDS[now.tf]) * 1000 }, "What did the chart show up to this moment?")]);
    if (sel) items.push(["Ask AI about the selected drawing", () => askDrawing(sel.id)]);
    items.push(["Add this chart to my question", () => { openChat(); ctx.attachChart(); }]);
    items.push(["Share this chart with the community", () => opts.community()?.share("chart")]);
    items.push(["Chart settings", () => opts.openSettings?.("chart")]);
    menu = document.createElement("div");
    menu.className = "co-menu"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "Chart");
    for (const [text, fn] of items) {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "menuitem"); b.textContent = text; b.onclick = () => { closeMenu(); fn(); };
      menu.append(b);
    }
    menu.onkeydown = (k) => {
      const bs = [...menu.children], i = bs.indexOf(document.activeElement);
      if (k.key === "Escape") closeMenu();
      else if (k.key === "ArrowDown" || k.key === "ArrowUp") { k.preventDefault(); bs[(i + (k.key === "ArrowDown" ? 1 : bs.length - 1)) % bs.length].focus(); }
    };
    document.body.append(menu);
    menu.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 6))}px`;
    menu.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 6))}px`;
    menu.firstChild.focus();
    addEventListener("pointerdown", away, true);
  });

  return {
    /** The settings changed preferences or permissions on the server. */
    async refresh() { if (opened) await session.refresh(); },
    api, session, notes, openWorkspace, ask, askDrawing,
    get panel() { return panel; }, get workspace() { return workspace; },
    /** Another account or event is on screen: the help allowed there may differ. */
    onAccount() { if (!opened) return; clearTimeout(timer); timer = setTimeout(() => session.refresh().catch(() => {}), 500); },
  };
}
