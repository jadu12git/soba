// Which competition account the page shows. A competition round has its own account on the market
// all participants share, so entering means pointing the page at that market (the chart, Market
// Watch, the order ticket and the trading panel follow; the chart object is never re-created).
// While a competition account is on screen every order goes to it and none to the practice account.

const KEY = "soba.competitions.v1";

/** page: { getMarket(), homeMarket(), openMarket(id, info) } from demo.html. */
export function createAccounts({ page, store, trading, say, onChange, storage = globalThis.localStorage }) {
  const seen = new Map();      // market id -> { competition row } of every round shown here
  let ended = null;            // the last competition whose account is still on screen
  const remember = (id) => { try { if (id) storage?.setItem(KEY, JSON.stringify({ competition: id })); else storage?.removeItem(KEY); } catch { /* private mode */ } };
  const remembered = () => { try { return JSON.parse(storage?.getItem(KEY) ?? "{}").competition ?? null; } catch { return null; } };
  const active = () => store.overview?.active ?? [];

  /** The competition whose account is on screen, or null. */
  function current() {
    const m = page.getMarket(), a = active().find((c) => c.me.market_id === m);
    if (a) return a;
    const old = seen.get(m);
    if (!old) return null;
    return active().find((c) => c.id === old.id) ?? (ended?.id === old.id ? ended : old);
  }
  /** True when the account on screen is the one that can trade now. */
  const onScreen = (c) => !!c?.me?.market_id && c.me.market_id === page.getMarket();

  function learn() {
    for (const c of active()) {
      if (!c.me.market_id) continue;
      trading.client.registerAccount(c.me.market_id, c.me.account_id);
      seen.set(c.me.market_id, c);
    }
  }

  async function enter(c, { quiet = false } = {}) {
    if (!c?.me?.market_id) throw new Error("This competition has no open account now");
    learn();
    trading.client.registerAccount(c.me.market_id, c.me.account_id);
    seen.set(c.me.market_id, c);
    remember(c.id);
    if (onScreen(c)) return;
    await page.openMarket(c.me.market_id, { name: c.name, competition: c.id });
    if (!quiet) say(`Switched to the competition account: ${c.name}.${trading.client.prefs.oneClick ? " One-click trading is on and applies here too." : ""}`, trading.client.prefs.oneClick ? "warn" : undefined);
    onChange();
  }
  async function leave() {
    remember(null);
    await page.openMarket(page.homeMarket());
    say("Back on your practice account.");
    onChange();
  }

  return {
    current, onScreen, enter, leave, learn, active,
    forget() { remember(null); },
    /** The live block of the account on screen, when it belongs to this competition. */
    live(c) { const b = trading.state.account?.competition; return b && b.competition_id === c?.id ? b : null; },
    account(c) { const a = trading.state.account; return a && a.id === c?.me?.account_id ? a : null; },
    /** The overview was read again: follow a competition into its next round, notice its end. */
    async follow() {
      const before = seen.get(page.getMarket());
      learn();
      if (!before) return null;
      const now = active().find((c) => c.id === before.id);
      if (now?.me.market_id && now.me.market_id !== page.getMarket()) { await enter(now, { quiet: true }); say(`${now.name}: round ${now.me.round} is on screen.`); return now; }
      if (!now) {
        try { ended = await store.detail(before.id); } catch { ended = before; }
        remember(null);
        onChange();
      }
      return now ?? null;
    },
    /** After a reload: back to the competition that was on screen, if it still runs. */
    async restore() {
      const id = remembered();
      if (!id) return;
      const c = active().find((x) => x.id === id);
      if (c?.me.market_id) await enter(c, { quiet: true });
      else if (!c) remember(null);
    },
  };
}
