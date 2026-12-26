// Trading journal & learning system: the journal icon in the right sidebar (just under Market
// Watch), the full journal workspace, "Plan this trade" in the order ticket, and screenshots.
//
//   model.js         pure helpers (formatting, calendar, replay rules, drafts): tested in Node
//   api.js           REST calls (/v1/journal/...)
//   autosave.js      "Saving… / Saved / Saved on this device" for everything you type
//   panel.js         the compact sidebar: Trades, Notes, Review
//   workspace.js     the full journal (Overview, Trades, Calendar, Daily, Plans, Playbook, ...)
//   trade-detail.js  one trade: broker record, plan, checks, timeline, chart, review
//   review-form.js   quick and detailed reviews
//   history-chart.js the trade on its own read-only chart, with replay
//   plan-form.js     pre-trade plan and the optional checklist before sending
//   capture.js       chart screenshots
//
// Trades are journaled by the SERVER when a position closes (from the broker's own records), so
// nothing here can create, change or delete a trade, a price or a P&L.

import { createJournalApi } from "./api.js";
import { createJournalPanel } from "./panel.js";
import { createWorkspace } from "./workspace.js";
import { openPlanDialog, confirmChecklist } from "./plan-form.js";
import { createCapture } from "./capture.js";
import { injectJournalCss } from "./styles.js";
import { EMOTIONS, esc } from "./model.js";
import { openDialog, options, readFields } from "./ui.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const BOOK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h10"/><path d="M9 8h5"/></svg>';

/**
 * opts: { sidebar, client (trading client), LC, chart, getMarket(), getSymbol(), accountId(),
 *         tradingState(), learning(), say(text) }
 */
export function addJournal(opts) {
  injectJournalCss();
  const api = createJournalApi(opts.client);
  const say = (t) => opts.say?.(t);
  let panel = null, workspace = null, ready = null;
  let reviewed = {};   // position id -> true, for the ✓ on the Trades tab under the chart

  const store = {
    catalog: null, prefs: { timezone: "UTC", checklist: [], checklist_mode: "plan", auto_screenshots: true }, tags: [], setups: [], templates: null,
    async loadTags() { this.tags = (await api.tags()).tags; return this.tags; },
    async loadPrefs() { this.prefs = await api.prefs(); return this.prefs; },
    async savePrefs(p) { this.prefs = await api.setPrefs(p); return this.prefs; },
    addTag(t) { this.tags = [...this.tags, t]; },
    async loadTemplates(force = false) {
      if (this.templates && !force) return this.templates;
      const [plan, setup] = await Promise.all([api.templates("plan", true), api.templates("setup", true)]);
      this.templates = { ...plan, setups: setup };
      this.setups = setup.mine.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name }));
      return this.templates;
    },
  };

  function init() {
    ready ??= (async () => {
      await opts.client.ensureToken();
      const [catalog] = await Promise.all([api.catalog(), store.loadPrefs(), store.loadTags(), store.loadTemplates()]);
      store.catalog = catalog;
      await firstRun().catch(() => { /* optional */ });
      await loadReviewed().catch(() => {});
    })();
    ready.catch(() => { ready = null; });
    return ready;
  }

  /** Once: your browser's time zone for practice dates, and notes from the old browser-only journal. */
  async function firstRun() {
    if (store.prefs.legacy_imported) return;
    const change = { legacy_imported: true };
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && store.prefs.timezone === "UTC") change.timezone = tz;
    let legacy = {};
    try { legacy = JSON.parse(localStorage.getItem("soba.journal.v1") ?? "{}") ?? {}; } catch { /* none */ }
    const items = Object.entries(legacy).map(([trade_id, v]) => ({ trade_id, note: v?.note ?? "", rating: v?.rating ?? "" })).filter((x) => x.note || x.rating);
    if (items.length) {
      const r = await api.importLegacy(items);
      if (r.imported) say(`Moved ${r.imported} note${r.imported > 1 ? "s" : ""} from your earlier browser journal into your journal.`);
    }
    await store.savePrefs(change);
  }

  async function loadReviewed() {
    const aid = opts.accountId();
    if (!aid) return;
    const r = await api.entries({ account_id: aid, status: "reviewed", limit: 200 });
    reviewed = Object.fromEntries(r.entries.map((e) => [e.facts.position_id, true]));
  }

  const capture = createCapture({ api, chart: opts.chart, getSymbol: opts.getSymbol, getMarket: opts.getMarket, prefs: () => store.prefs });

  function ws() {
    workspace ??= createWorkspace({
      api, store, LC: opts.LC, accountId: opts.accountId, learning: opts.learning, say,
      uploadImage: (file, target) => capture.upload(file, target),
      challengeScopes: opts.challengeScopes,
      changed: () => { panel?.refresh(); loadReviewed().catch(() => {}); },
      onClose: () => panel?.refresh(),
    });
    return workspace;
  }
  async function openWorkspace(section, arg, o) {
    try { await init(); } catch (e) { say(`Journal unavailable: ${e.message}`); return; }
    ws().open(section, arg, o);
  }

  function startSession(done) {
    if (!opts.accountId()) return;
    openDialog("Start a practice session", `
      <label class="f">Objective for this session<textarea name="objective" rows="2" maxlength="4000" placeholder="e.g. Only take trades from my plan, max 3 trades"></textarea></label>
      <label class="f">Instruments (one per line)<textarea name="instruments" rows="2">${esc(opts.getSymbol() ?? "")}</textarea></label>
      <label class="f">Maximum risk for the session ($)<input name="max_risk" type="number" min="0" step="any"></label>
      <label class="f">I'll stop if…<textarea name="stop_conditions" rows="2" maxlength="4000" placeholder="e.g. two losses in a row"></textarea></label>
      <label class="f">How do you feel?<select name="emotion">${options(EMOTIONS, "")}</select></label>`, {
      okLabel: "Start session",
      onOk: async (r) => {
        const f = readFields(r);
        const data = { objective: f.objective, instruments: f.instruments.split("\n").map((s) => s.trim().toUpperCase()).filter(Boolean), max_risk: f.max_risk || null, stop_conditions: f.stop_conditions, emotion: f.emotion || null };
        for (const k of Object.keys(data)) if (data[k] === "" || data[k] === null || (Array.isArray(data[k]) && !data[k].length)) delete data[k];
        await api.startSession(opts.accountId(), data);
        say("Session started.");
        done?.();
      },
    });
  }
  function finishSession(s, done) {
    openDialog("Finish your session", `<p class="jr-small jr-muted">Finishing a session doesn't close any position or cancel any order.</p>
      <p class="jr-small">${s.summary?.trades ?? 0} trades closed in this session.</p>
      <label class="f">What went well?<textarea name="went_well" rows="2"></textarea></label>
      <label class="f">What went poorly?<textarea name="went_poorly" rows="2"></textarea></label>
      <label class="f">Did you follow your plan?<select name="followed_plan">${options(["yes", "partly", "no"], "")}</select></label>
      <label class="f">What did you learn?<textarea name="learned" rows="2"></textarea></label>
      <label class="f">How do you feel now?<select name="emotion_after">${options(EMOTIONS, "")}</select></label>`, {
      okLabel: "Finish session",
      onOk: async (r) => {
        const f = readFields(r);
        for (const k of Object.keys(f)) if (!f[k]) delete f[k];
        await api.finishSession(s.id, f);
        say("Session finished. Your positions and orders are unchanged.");
        done?.();
      },
    });
  }

  opts.sidebar.register({
    id: "journal",
    label: "Journal",
    shortcut: `${IS_MAC ? "⌥" : "Alt+"}J`,
    icon: BOOK,
    width: 380,
    mount(el) {
      panel = createJournalPanel(el, {
        api, store, say, accountId: opts.accountId, tradingState: opts.tradingState, learning: opts.learning,
        openWorkspace, startSession, finishSession,
        changed: () => loadReviewed().catch(() => {}),
      });
      init().then(() => panel.refresh()).catch((e) => say(`Journal unavailable: ${e.message}`));
    },
    onShow() { if (ready) panel?.refresh(); },
    onHide() { panel?.flush(); },
  });

  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyJ") return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    opts.sidebar.toggle("journal");
  });

  // Load your journal settings soon after the page starts (not during the chart's first load),
  // so automatic screenshots and the checklist work even if the journal was never opened.
  setTimeout(() => { init().catch(() => { /* tried again when you open the journal */ }); }, 1500);

  let refreshTimer = 0;
  return {
    api, store,
    get panel() { return panel; },
    get workspace() { return workspace; },
    openWorkspace,
    /** Ticket hook: "Plan this trade". Resolves { id } or null. */
    async planTrade(d) {
      try { await init(); } catch (e) { say(`Journal unavailable: ${e.message}`); return null; }
      return openPlanDialog(d, { api, say, prefs: () => store.prefs, templates: () => store.templates, setups: () => store.setups });
    },
    /** Ticket hook: right before sending. Only asks when you turned the checklist prompt on. */
    async beforeSubmit(body) {
      if (!ready) return true;   // the journal never holds up trading while it loads
      return confirmChecklist(body, store.prefs);
    },
    /** Broker account events (from the trading WebSocket). */
    onAccountEvent(ev) {
      capture.onAccountEvent(ev);
      if (ev.type === "position.closed" || ev.type === "account.reset") {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { panel?.refresh(); workspace?.refresh(); }, 500);
      }
    },
    /** "Review" on a closed trade under the chart: open that trade's journal entry. */
    async openReview(t, scope = null) {
      try {
        await init();
        await api.sync();
        const r = await api.entries({ account_id: scope ?? opts.accountId(), period_id: "all", limit: 200 });
        const e = r.entries.find((x) => x.facts.position_id === t.position_id);
        if (e) ws().open("trade", e.id);
        else say("This trade's journal entry isn't ready yet (the position is still open).");
      } catch (err) { say(err.message); }
    },
    reviewedPositions: () => reviewed,
    accountChanged() { reviewed = {}; loadReviewed().catch(() => {}); panel?.refresh(); },
  };
}
