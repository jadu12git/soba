// Performance Analytics: the chart icon in the right sidebar (under Market Watch and the
// Journal), the compact Performance panel, and the full analytics workspace.
//
//   model.js      pure helpers (formatting, filters <-> query, chart maths, layouts): tested in Node
//   api.js        REST calls (/v1/analytics/...) and report downloads
//   charts.js     line, bar, histogram, scatter and heat-map charts, each with a table view
//   explain.js    the (?) buttons: metric definitions from the server's catalogue
//   panel.js      the compact sidebar panel
//   workspace.js  the full workspace (Overview ... Reports) with one global filter bar
//   drill.js      the drawer listing the trades behind any number
//
// Everything is computed on the server from the broker's and journal's own records (one
// calculation layer, also used for reports). Analytics never changes a trade, order or balance.

import { createAnalyticsApi } from "./api.js";
import { createAnalyticsPanel } from "./panel.js";
import { createAnalyticsWorkspace } from "./workspace.js";
import { injectAnalyticsCss } from "./styles.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V4"/><path d="M4 20h16"/><path d="M7 15l4-5 3 3 5-6"/></svg>';

/**
 * opts: { sidebar, client (trading client), accountId(), tradingState(), learning(), say(text),
 *         openTrade(entryId), tags(), setups(), instruments() }
 */
export function addAnalytics(opts) {
  injectAnalyticsCss();
  const api = createAnalyticsApi(opts.client);
  const say = (t) => opts.say?.(t);
  let panel = null, workspace = null;

  function ws() {
    workspace ??= createAnalyticsWorkspace({
      api, say, accountId: opts.accountId, learning: opts.learning, instruments: opts.instruments,
      openTrade: (id) => opts.openTrade(id),
      challengeScopes: opts.challengeScopes,
      tags: async () => (await opts.tags?.()) ?? [],
      setups: async () => (await opts.setups?.()) ?? [],
      onClose: () => panel?.refresh(),
    });
    return workspace;
  }
  async function openWorkspace(section = "overview", o = {}) {
    try { await opts.client.ensureToken(); } catch (e) { say(`Analytics unavailable: ${e.message}`); return; }
    ws().open(section, o);
  }

  opts.sidebar.register({
    id: "analytics",
    label: "Performance analytics",
    shortcut: `${IS_MAC ? "⌥" : "Alt+"}P`,
    icon: ICON,
    width: 360,
    mount(el) {
      panel = createAnalyticsPanel(el, { api, accountId: opts.accountId, tradingState: opts.tradingState, learning: opts.learning, openWorkspace });
    },
    onShow() { panel?.onShow(); },
    onHide() { panel?.onHide(); },
  });

  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyP") return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    opts.sidebar.toggle("analytics");
  });

  // Account events arrive in bursts (a close books several ledger rows): refresh once, shortly after.
  const RELEVANT = new Set(["position.opened", "position.changed", "position.closed", "trade.closed", "account.reset", "account.period_started", "account.status"]);
  let timer = 0, wsTimer = 0;
  return {
    api,
    get panel() { return panel; },
    get workspace() { return workspace; },
    openWorkspace,
    /** Broker account events (from the trading WebSocket). */
    onAccountEvent(ev) {
      if (!RELEVANT.has(ev.type)) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (opts.sidebar.module === "analytics") panel?.refresh(); }, 700);
      if (ev.type === "position.closed" || ev.type === "account.reset") {
        clearTimeout(wsTimer);
        wsTimer = setTimeout(() => workspace?.refresh(), 1200);
      }
    },
    accountChanged() { panel?.refresh(); workspace?.refresh(); },
  };
}
