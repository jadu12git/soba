// Market Watch: find simulated instruments, keep them in watchlists, watch live prices, and
// switch the chart between them.
//
//   model.js    pure maths and rules (price change, sorting, search, layout, Learning Assist text)
//   feed.js     the shared live-price subscription (one WebSocket subscription for everything)
//   api.js      watchlists, sections, favorites, recents and preferences on the server
//   sidebar.js  the right-hand icon rail and the resizable panel (other modules can join later)
//   panel.js    the Market Watch panel: header, live table, instrument details
//   search.js   the instrument search dialog (open on the chart, or add to a watchlist)
//   learn.js    Learning Assist: compare instruments
//   ui.js       icons, menus and in-page dialogs
//
// It reads prices; it never creates them, and it never trades. Picking an instrument calls
// opts.onSelect(symbol): the page switches the chart, and the order ticket follows.

import { createFeed } from "./feed.js";
import { createMarketApi } from "./api.js";
import { createSidebar } from "./sidebar.js";
import { createMarketWatchPanel } from "./panel.js";
import { createSearch } from "./search.js";
import { openCompare } from "./learn.js";
import { characteristics, describeConditions, pushRecent } from "./model.js";
import { icon } from "./ui.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const altLabel = (k) => `${IS_MAC ? "⌥" : "Alt+"}${k}`;

/**
 * opts: {
 *   host,                 element for the right sidebar (rail + panel)
 *   send(msg),            send on the page's WebSocket
 *   req(method, path, body),  authenticated REST (the trading client's)
 *   getMarket(), getSymbol(), instruments() -> { symbol: spec },
 *   onSelect(symbol),     switch the chart
 *   tradingState(), openTicket(side), showTrading(tab), leverage(),
 *   learning(), setLearning(on), onLearningChange(fn),
 *   say(text), onResize(),
 * }
 */
export function addMarketWatch(opts) {
  const feed = createFeed({ send: opts.send });
  const api = createMarketApi(opts.req);
  const sidebar = createSidebar(opts.host, { onResize: opts.onResize });
  let panel = null;
  let recents = api.cachedPrefs()?.recents ?? [];

  const loadConditions = async (sym) => {
    const r = await fetch(`/v1/markets/${encodeURIComponent(opts.getMarket())}/instruments/${encodeURIComponent(sym)}/conditions`);
    if (!r.ok) throw new Error(`conditions ${r.status}`);
    return r.json();
  };

  const compare = (initial = []) => openCompare({
    instruments: opts.instruments, feed, leverage: opts.leverage,
    initial: initial.length ? initial : [opts.getSymbol()],
    favorites: panel?.prefs.favorites ?? [],
    listSymbols: (panel?.list?.items ?? []).map((i) => i.symbol),
  });

  const search = createSearch({
    instruments: () => Object.values(opts.instruments()),
    listName: () => panel?.list?.name ?? null,
    inList: (s) => panel?.inList(s) ?? false,
    favorites: () => panel?.prefs.favorites ?? api.cachedPrefs()?.favorites ?? [],
    recents: () => recents,
    isFav: (s) => panel?.isFav(s) ?? false,
    onOpen: (s) => select(s),
    onAdd: (s) => panel.addSymbol(s),
    onRemove: (s) => panel.removeSymbol(s),
    onToggleFav: (s) => panel.toggleFav(s),
  });
  const openSearch = (mode = "open") => {
    if (mode === "add" && !panel) { sidebar.show("watch"); }
    search.open({ mode });
  };

  function select(symbol) {
    if (!opts.instruments()[symbol]) return;
    opts.onSelect(symbol);
    if (window.matchMedia?.("(max-width: 700px)").matches) sidebar.close();   // phones: show the chart
  }

  sidebar.register({
    id: "watch",
    label: "Market Watch",
    shortcut: altLabel("W"),
    icon: icon("watch"),
    mount(el) {
      panel = createMarketWatchPanel(el, {
        feed, api,
        instruments: opts.instruments,
        selected: opts.getSymbol,
        onSelect: select,
        openSearch,
        openCompare: compare,
        openTicket: () => opts.openTicket("buy"),
        showTrading: opts.showTrading,
        tradingState: opts.tradingState,
        permitted: opts.permitted,
        learning: opts.learning,
        setLearning: opts.setLearning,
        characteristics, describeConditions, loadConditions,
        shortcutLabel: altLabel,
        say: opts.say,
        onListsChanged: () => { if (search.isOpen) search.refresh(); },
      });
    },
    onShow() { panel?.focus?.(); },
  });

  // Keyboard: Alt+W opens or closes Market Watch, Alt+S searches instruments. (Option on a Mac;
  // KeyboardEvent.code is used because Option+letter types a special character there.)
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.code === "KeyW") { e.preventDefault(); sidebar.toggle("watch"); }
    else if (e.code === "KeyS") { e.preventDefault(); openSearch("open"); }
  });

  opts.onLearningChange?.(() => panel?.refreshLearning());

  return {
    feed, sidebar, search,
    get panel() { return panel; },
    openSearch,
    openCompare: compare,
    /** The page switched instrument (from anywhere): highlight it and remember it as recent. */
    selected(symbol) {
      panel?.selectedChanged();
      if (!symbol) return;
      recents = pushRecent(recents, symbol);
      panel?.noteRecent(recents);
      api.viewed(symbol).then((p) => { recents = p.recents ?? recents; }).catch(() => { /* offline: kept locally */ });
    },
    /** Lets the page route WebSocket messages; true if it was Market Watch's. */
    onMessage: (m) => feed.onMessage(m),
    onWsOpen: () => feed.onOpen(),
    onWsClose: () => feed.onClose(),
    /** A market was chosen and its instruments loaded (also on first load). */
    setMarket(m) { feed.setMarket(m); panel?.instrumentsChanged(); },
  };
}
