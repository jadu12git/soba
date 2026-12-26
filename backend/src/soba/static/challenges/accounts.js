// Which account the page is looking at: the learner's practice account, or a challenge account.
//
// A challenge phase has its own account on its own market, so "switching account" means pointing
// the page at that market: the chart, Market Watch, the order ticket and the trading panel then
// all show that market and that account, through the same WebSocket and the same modules. The
// chart object is never re-created. Switching closes an order ticket that was being prepared,
// because its prices belong to the other market, and never touches an order or a position.
//
// Which challenge was on screen is remembered on this device, so a reload comes back to it.

import { isOpen, liveOf } from "./model.js";

const KEY = "soba.challenges.v1";

/** page: { getMarket(), homeMarket(), openMarket(id, info), reconnect() } from demo.html. */
export function createAccounts({ page, api, trading, onChange, say, storage = globalThis.localStorage }) {
  let open = [];             // views of the open attempts, from the server
  let ended = null;          // the attempt on screen, once it has ended
  let loaded = false, busy = null, waiting = false;
  const events = new Map();  // account id -> newest events, for the panel's short list

  const phaseOf = (a) => a?.phase_list?.[a.phase - 1] ?? null;
  const onMarket = (a) => a?.phase_list?.some((p) => p.market_id === page.getMarket());
  const current = () => open.find(onMarket) ?? (ended && onMarket(ended) ? ended : null);
  const remember = (id) => { try { storage?.setItem(KEY, JSON.stringify({ attempt: id })); } catch { /* private mode */ } };
  const remembered = () => { try { return JSON.parse(storage?.getItem(KEY) ?? "{}").attempt ?? null; } catch { return null; } };

  /** Read the open attempts again. Concurrent calls share one request. */
  function refresh() {
    busy ??= (async () => {
      const was = current();
      await api.ensure();
      open = await api.active();
      for (const a of open) for (const p of a.phase_list) trading.client.registerAccount(p.market_id, p.account_id);
      if (was && !open.some((a) => a.id === was.id)) ended = await api.attempt(was.id);
      loaded = true;
      onChange();
    })().finally(() => { busy = null; });
    return busy;
  }

  /** Take over a view another call returned, without asking again. */
  function put(view) {
    const i = open.findIndex((a) => a.id === view.id);
    for (const p of view.phase_list) trading.client.registerAccount(p.market_id, p.account_id);
    if (isOpen(view)) { if (i >= 0) open[i] = view; else open.push(view); }
    else { if (i >= 0) open.splice(i, 1); ended = view; }
    onChange();
    return view;
  }

  async function enter(view) {
    const p = phaseOf(view);
    if (!p) return;
    trading.client.registerAccount(p.market_id, p.account_id);
    waiting = false;
    remember(view.id);
    await page.openMarket(p.market_id, { name: view.name, challenge: view.id });
    if (!trading.client.prefs.oneClick) say(`Switched to the challenge account: ${view.name}.`);
    else say(`Switched to the challenge account: ${view.name}. One-click trading is on and applies here too.`, "warn");
    onChange();
  }
  async function leave() {
    waiting = false;
    remember(null);
    await page.openMarket(page.homeMarket());
    say("Back on your practice account.");
    onChange();
  }

  return {
    refresh, put, enter, leave, current, phaseOf,
    /** Another kind of account was opened: a reload must not come back to this challenge. */
    forget() { waiting = false; remember(null); },
    get open() { return open; },
    get loaded() { return loaded; },
    live: (a) => liveOf(a, trading.state.account),
    /** The trading panel's account, when it belongs to this attempt's current phase. */
    account: (a) => { const acc = trading.state.account; return acc && acc.id === phaseOf(a)?.account_id ? acc : null; },
    byAccount: (id) => open.find((a) => a.phase_list.some((p) => p.account_id === id)) ?? null,
    noteEvent(accountId, ev) {
      if (!accountId) return;
      const list = events.get(accountId) ?? [];
      list.unshift(ev);
      events.set(accountId, list.slice(0, 40));
    },
    /** Newest first: what arrived live, then what the server's snapshot already had. */
    events(a) {
      const now = events.get(phaseOf(a)?.account_id) ?? [];
      const seen = new Set(now.map((e) => e.seq));
      return [...now, ...(a.recent ?? []).filter((e) => !seen.has(e.seq))].sort((x, y) => y.seq - x.seq);
    },
    /** After the page has loaded: return to the challenge that was on screen. */
    async restore() {
      const id = remembered();
      if (!id) return;
      await refresh();
      const a = open.find((x) => x.id === id);
      if (!a) { waiting = false; remember(null); return; }
      if (a.recovering) {
        // The server has just restarted and is rebuilding this market: there's nothing to open yet.
        if (!waiting) say(`Your challenge ${a.name} is being restored after a server restart. It opens by itself when it's ready.`);
        waiting = true;
        return;
      }
      waiting = false;
      await enter(a);
    },
    /** True while a remembered challenge can't be opened yet. */
    get waiting() { return waiting; },
  };
}
