// Market Watch's connection to the server: watchlists, sections, favorites, recents and
// preferences (REST under /v1/watchlists and /v1/market-prefs, with the same guest identity as
// trading). The server keeps the truth; a copy of the preferences is kept in localStorage so
// the panel looks right immediately after a reload, before the server answers.
//
// Preference changes (columns, sort, period, favorites...) are sent at most once every
// `debounceMs`: dragging or clicking quickly doesn't send a request per click, and nothing is
// ever written because a price changed.

const CACHE = "soba.marketwatch.v1";

export function createMarketApi(req, { storage = globalThis.localStorage, debounceMs = 600, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let cached = {};
  try { cached = JSON.parse(storage?.getItem(CACHE) ?? "{}"); } catch { cached = {}; }
  const keep = (patch) => { cached = { ...cached, ...patch }; try { storage?.setItem(CACHE, JSON.stringify(cached)); } catch { /* private mode */ } };

  let pendingPrefs = {}, timer = null, inflight = null;
  async function flushPrefs() {
    timer = null;
    const body = pendingPrefs; pendingPrefs = {};
    if (!Object.keys(body).length) return;
    inflight = req("PATCH", "/v1/market-prefs", body).then((p) => { keep({ prefs: p }); return p; }).finally(() => { inflight = null; });
    return inflight;
  }

  const enc = encodeURIComponent;
  return {
    cachedPrefs: () => cached.prefs ?? null,
    /** -> { watchlists:[{id,name,count}], prefs } */
    async lists() { const r = await req("GET", "/v1/watchlists"); keep({ prefs: r.prefs }); return r; },
    get: (id) => req("GET", `/v1/watchlists/${enc(id)}`),
    create: (name, symbols = []) => req("POST", "/v1/watchlists", { name, symbols }),
    rename: (id, name) => req("PATCH", `/v1/watchlists/${enc(id)}`, { name }),
    duplicate: (id, name) => req("POST", `/v1/watchlists/${enc(id)}/duplicate`, name ? { name } : {}),
    remove: (id) => req("DELETE", `/v1/watchlists/${enc(id)}`),
    reorderLists: (ids) => req("PUT", "/v1/watchlists/order", { ids }),
    addItem: (id, symbol, sectionId = null) => req("POST", `/v1/watchlists/${enc(id)}/items`, { symbol, ...(sectionId ? { section_id: sectionId } : {}) }),
    removeItem: (id, symbol) => req("DELETE", `/v1/watchlists/${enc(id)}/items/${enc(symbol)}`),
    layout: (id, body) => req("PUT", `/v1/watchlists/${enc(id)}/layout`, body),
    addSection: (id, name) => req("POST", `/v1/watchlists/${enc(id)}/sections`, { name }),
    updateSection: (id, sid, patch) => req("PATCH", `/v1/watchlists/${enc(id)}/sections/${enc(sid)}`, patch),
    removeSection: (id, sid, keepItems = true) => req("DELETE", `/v1/watchlists/${enc(id)}/sections/${enc(sid)}?keep_items=${keepItems}`),
    viewed: (symbol) => req("POST", "/v1/market-prefs/viewed", { symbol }).then((p) => { keep({ prefs: p }); return p; }),
    /** Queue preference changes; they are merged and sent together a moment later. */
    setPrefs(patch) {
      pendingPrefs = { ...pendingPrefs, ...patch };
      keep({ prefs: { ...(cached.prefs ?? {}), ...patch } });
      if (timer !== null) clearTimer(timer);
      timer = setTimer(flushPrefs, debounceMs);
    },
    /** Send queued preferences now (e.g. before the page closes). */
    flush() { if (timer !== null) { clearTimer(timer); return flushPrefs(); } return inflight ?? Promise.resolve(); },
  };
}
