// Talks to the brokerage API. Keeps the guest token and which practice account belongs to which
// market in localStorage ("soba.trading.v1"), together with the trading UI preferences.
//
// SOBA has no sign-up yet: the first visit asks the server for a guest identity (a random token)
// and opens a practice account with 10,000 virtual dollars on the market you're looking at.

const KEY = "soba.trading.v1";

export const DEFAULT_PREFS = {
  oneClick: false,          // one-click trading: OFF until you opt in
  oneClickAck: false,       // you read and accepted the one-click warning
  quickQty: {},             // symbol -> quantity for the chart Buy/Sell buttons
  notify: true,             // trade notifications
  showLines: true,          // positions and orders on the chart
  showMarkers: true,        // fill markers on the chart
  chartBrackets: true,      // Buy/Sell on the chart opens the ticket with SL/TP lines to drag
  panelHeight: 240,
  panelCollapsed: false,
  panelTab: "positions",
};

export function loadSaved(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "{}");
    return { token: typeof raw.token === "string" ? raw.token : null, accounts: raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {}, prefs: { ...DEFAULT_PREFS, ...(raw.prefs ?? {}) } };
  } catch {
    return { token: null, accounts: {}, prefs: { ...DEFAULT_PREFS } };
  }
}

export class ApiError extends Error {
  constructor(status, code, message, errors = null) { super(message); this.status = status; this.code = code; this.errors = errors; }
}

export function createClient({ fetchImpl = globalThis.fetch?.bind(globalThis), storage = globalThis.localStorage } = {}) {
  const saved = loadSaved(storage);
  const save = () => { try { storage?.setItem(KEY, JSON.stringify(saved)); } catch { /* private mode: keep in memory */ } };

  async function raw(method, path, body, headers = {}) {
    let r;
    try {
      r = await fetchImpl(path, {
        method,
        headers: { "content-type": "application/json", ...(saved.token ? { Authorization: `Bearer ${saved.token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new ApiError(0, "network", `Can't reach the Soba server (${e.message}).`);
    }
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!r.ok) throw new ApiError(r.status, data?.code ?? "error", data?.detail ?? `${method} ${path} failed (${r.status})`, data?.errors ?? null);
    return data;
  }

  async function ensureToken() {
    if (saved.token) return saved.token;
    const g = await raw("POST", "/v1/auth/guest");
    saved.token = g.token; saved.accounts = {}; save();
    return saved.token;
  }

  async function req(method, path, body, headers) {
    await ensureToken();
    try {
      return await raw(method, path, body, headers);
    } catch (e) {
      if (e.status === 401) {          // the server forgot us (new database): start again
        saved.token = null; saved.accounts = {}; save();
        await ensureToken();
        return raw(method, path, body, headers);
      }
      throw e;
    }
  }

  // Accounts that belong to a market but were not opened here: a challenge phase brings its own
  // account and its own market. They are never created, replaced or saved by this client.
  const fixed = {};

  /** The practice account for a market, created on first use (or a challenge's own account). */
  async function ensureAccount(market) {
    await ensureToken();
    if (fixed[market]) return req("GET", `/v1/accounts/${fixed[market]}`);
    const known = saved.accounts[market];
    if (known) {
      try { return await req("GET", `/v1/accounts/${known}`); }
      catch (e) { if (e.status !== 404) throw e; }
    }
    const snap = await req("POST", "/v1/accounts", { market, name: "Practice account" });
    saved.accounts[market] = snap.account.id; save();
    return snap;
  }

  return {
    get token() { return saved.token; },
    get prefs() { return saved.prefs; },
    setPrefs(p) { Object.assign(saved.prefs, p); save(); },
    /** Read storage again (another tab changed it). */
    reload() { Object.assign(saved, loadSaved(storage)); },
    accountFor: (market) => fixed[market] ?? saved.accounts[market] ?? null,
    registerAccount(market, accountId) { fixed[market] = accountId; },
    ensureToken, ensureAccount, req,
    preview: (aid, body) => req("POST", `/v1/accounts/${aid}/orders/preview`, body),
    submit: (aid, body, key) => req("POST", `/v1/accounts/${aid}/orders`, body, key ? { "Idempotency-Key": key } : {}),
    modify: (aid, oid, body) => req("PATCH", `/v1/accounts/${aid}/orders/${oid}`, body),
    cancel: (aid, oid) => req("DELETE", `/v1/accounts/${aid}/orders/${oid}`),
    protect: (aid, pid, body) => req("PATCH", `/v1/accounts/${aid}/positions/${pid}/protection`, body),
    close: (aid, pid, quantity) => req("POST", `/v1/accounts/${aid}/positions/${pid}/close`, quantity ? { quantity } : {}),
    closeAll: (aid, symbol) => req("POST", `/v1/accounts/${aid}/positions/close-all`, { confirm: true, ...(symbol ? { symbol } : {}) }),
    riskSettings: (aid, body) => req("PUT", `/v1/accounts/${aid}/risk-settings`, body),
    reset: (aid, body) => req("POST", `/v1/accounts/${aid}/reset`, { confirm: true, ...body }),
    snapshot: (aid) => req("GET", `/v1/accounts/${aid}`),
    list: (aid, what, query = "") => req("GET", `/v1/accounts/${aid}/${what}${query}`),
    specs: (market) => req("GET", `/v1/markets/${market}/trading-specs`),
    depth: (market, symbol) => req("GET", `/v1/markets/${market}/instruments/${symbol}/depth`),
  };
}
