// Indicator state: which indicators are on the chart, with which settings, in which pane; plus the
// user's favorites, recently used list and saved templates. Saved in the browser (localStorage).
// No page or chart code here (the Node tests run it).
//
// Everything read back from storage is checked again (unknown indicators dropped, bad settings
// replaced by defaults, panes rebuilt), because storage can hold anything: an old version of this
// file, a manual edit, or a half-written value.
//
// None of this is market data. Changing it never touches the simulated market or any account.
//
// Shape (version 1):
//   instances: [{ uid, id, params, style, visible, pane, timeframes }]
//       uid        unique per instance, so EMA 9 and EMA 200 are two separate things
//       pane       "main" (on the price chart) or the id of one of `panes`
//       timeframes null = show on every timeframe, or a list like ["1m", "5m"]
//       calcTf     null = calculate on the chart's timeframe, or a higher one like "1h" (see mtf.js)
//       mtfProvisional  show the forming higher-timeframe value on the forming chart candle
//   panes:     [{ id, factor, collapsed }]   indicator panes under the chart, top to bottom
//   favorites: [indicator id], recents: [indicator id] (newest first), templates: { name: {...} }

import { getIndicator, defaultParams, defaultStyle, validateParams, sanitizeStyle } from "./registry.js";
import { TIMEFRAME_ORDER } from "./mtf.js";

export const STORAGE_KEY = "soba.indicators.v1";
export const MAX_RECENTS = 8;
export const MAX_INSTANCES = 30;
export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];

// Extra instances of the same indicator get the next color, so EMA 9 / EMA 20 / EMA 50 differ.
export const PALETTE = ["#ff7a1a", "#5b9cf6", "#f5c542", "#b07cf7", "#3ec7b0", "#f06292", "#9ccc65", "#ffffff"];

const UID = /^[a-z][a-z0-9]{0,15}$/;
const NAME = /^[^\u0000-\u001f]{1,40}$/;

/** Scale family: indicators in one pane share a value scale, so only same-family ones may share. */
export function scaleGroup(def) {
  if (def.plot === "overlay") return "price";
  if (def.range) return `${def.range.min}..${def.range.max}`;
  return def.id;
}

export function emptyState() {
  return { version: 1, nextId: 1, instances: [], panes: [], favorites: [], recents: [], templates: {} };
}

/** Parse and repair whatever was saved. Always returns a valid state. */
export function loadState(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return emptyState(); }
  if (!raw || typeof raw !== "object" || raw.version !== 1) return emptyState();
  const s = emptyState();
  s.nextId = Number.isInteger(raw.nextId) && raw.nextId > 0 ? raw.nextId : 1;
  const ids = (list) => (Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === "string" && getIndicator(id)))] : []);
  s.favorites = ids(raw.favorites);
  s.recents = ids(raw.recents).slice(0, MAX_RECENTS);
  const layout = cleanLayout(raw);
  s.instances = layout.instances; s.panes = layout.panes;
  for (const inst of s.instances) s.nextId = Math.max(s.nextId, Number(inst.uid.slice(1)) + 1 || s.nextId);
  if (raw.templates && typeof raw.templates === "object") {
    for (const [name, t] of Object.entries(raw.templates).slice(0, 50)) {
      if (NAME.test(name) && t && typeof t === "object") s.templates[name] = cleanLayout(t);
    }
  }
  return s;
}

function cleanLayout(raw) {
  const panes = [];
  for (const p of Array.isArray(raw.panes) ? raw.panes : []) {
    if (!p || !UID.test(p.id) || panes.some((q) => q.id === p.id)) continue;
    const factor = Number.isFinite(p.factor) && p.factor > 0 && p.factor <= 10 ? p.factor : 1;
    panes.push({ id: p.id, factor, collapsed: p.collapsed === true });
  }
  const instances = [];
  for (const i of Array.isArray(raw.instances) ? raw.instances : []) {
    const def = i && getIndicator(i.id);
    if (!def || !UID.test(i.uid) || instances.some((x) => x.uid === i.uid)) continue;
    if (instances.length >= MAX_INSTANCES) break;
    const pane = i.pane === "main" || panes.some((p) => p.id === i.pane) ? i.pane : def.plot === "overlay" ? "main" : null;
    const tfs = Array.isArray(i.timeframes) ? i.timeframes.filter((t) => TIMEFRAMES.includes(t)) : null;
    instances.push({
      uid: i.uid, id: def.id,
      params: validateParams(def, i.params).params,
      style: sanitizeStyle(def, i.style),
      visible: i.visible !== false,
      pane: pane ?? "",          // fixed below: a pane indicator with no valid pane gets a new one
      timeframes: tfs && tfs.length ? tfs : null,
      calcTf: def.mtf !== false && TIMEFRAME_ORDER.includes(i.calcTf) ? i.calcTf : null,
      mtfProvisional: i.mtfProvisional === true,
    });
  }
  for (const inst of instances) {
    if (inst.pane) continue;
    const id = freshPaneId(panes);
    panes.push({ id, factor: 1, collapsed: false });
    inst.pane = id;
  }
  // A pane may only hold one scale family; split any mix found in storage.
  for (const p of panes.slice()) {
    const members = instances.filter((i) => i.pane === p.id);
    const first = members[0] && scaleGroup(getIndicator(members[0].id));
    for (const m of members) {
      if (scaleGroup(getIndicator(m.id)) === first) continue;
      const id = freshPaneId(panes);
      panes.push({ id, factor: 1, collapsed: false });
      m.pane = id;
    }
  }
  return { instances, panes: panes.filter((p) => instances.some((i) => i.pane === p.id)) };
}

function freshPaneId(panes) {
  let n = 1;
  while (panes.some((p) => p.id === `p${n}`)) n++;
  return `p${n}`;
}

/**
 * The state plus the actions the UI calls. Every action saves and then tells listeners.
 * @param storage  something with getItem/setItem (window.localStorage, or a fake in tests)
 */
export function createIndicatorState(storage) {
  let s = loadState(safeGet(storage));
  const listeners = new Set();
  const changed = (what) => {
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* storage full or blocked: keep working */ }
    for (const fn of listeners) fn(what);
  };
  const find = (uid) => s.instances.find((i) => i.uid === uid) ?? null;
  const dropEmptyPanes = () => { s.panes = s.panes.filter((p) => s.instances.some((i) => i.pane === p.id)); };
  const touchRecent = (id) => { s.recents = [id, ...s.recents.filter((x) => x !== id)].slice(0, MAX_RECENTS); };

  const api = {
    get instances() { return s.instances; },
    get panes() { return s.panes; },
    get favorites() { return s.favorites; },
    get recents() { return s.recents; },
    get templates() { return s.templates; },
    instance: find,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Apply an indicator with its default settings. Returns the new instance, or null. */
    add(id) {
      const def = getIndicator(id);
      if (!def || s.instances.length >= MAX_INSTANCES) return null;
      const style = defaultStyle(def);
      const same = s.instances.filter((i) => i.id === id).length;
      if (same) {
        const first = def.outputs[0].key;
        style[first].color = PALETTE[(PALETTE.indexOf(def.outputs[0].color) + same + PALETTE.length) % PALETTE.length];
      }
      let pane = "main";
      if (def.plot === "pane") { pane = freshPaneId(s.panes); s.panes.push({ id: pane, factor: 1, collapsed: false }); }
      const inst = { uid: `i${s.nextId++}`, id, params: defaultParams(def), style, visible: true, pane, timeframes: null, calcTf: null, mtfProvisional: false };
      s.instances.push(inst);
      touchRecent(id);
      changed("layout");
      return inst;
    },

    remove(uid) {
      const before = s.instances.length;
      s.instances = s.instances.filter((i) => i.uid !== uid);
      if (s.instances.length === before) return;
      dropEmptyPanes();
      changed("layout");
    },

    /** Apply new settings. Returns { ok, errors }. Nothing changes unless every input is valid. */
    update(uid, { params, style, timeframes, calcTf, mtfProvisional } = {}) {
      const inst = find(uid);
      if (!inst) return { ok: false, errors: { _: "Indicator not found" } };
      const def = getIndicator(inst.id);
      let nextParams = inst.params;
      if (params) {
        const r = validateParams(def, params);
        if (Object.keys(r.errors).length) return { ok: false, errors: r.errors };
        nextParams = r.params;
      }
      let paramsChanged = JSON.stringify(nextParams) !== JSON.stringify(inst.params);
      inst.params = nextParams;
      if (calcTf !== undefined) {
        const tf = def.mtf !== false && TIMEFRAME_ORDER.includes(calcTf) ? calcTf : null;
        if (tf !== inst.calcTf) { inst.calcTf = tf; paramsChanged = true; }
      }
      if (mtfProvisional !== undefined && !!mtfProvisional !== inst.mtfProvisional) { inst.mtfProvisional = !!mtfProvisional; paramsChanged = true; }
      if (style) inst.style = sanitizeStyle(def, style);
      if (timeframes !== undefined) {
        const tfs = Array.isArray(timeframes) ? timeframes.filter((t) => TIMEFRAMES.includes(t)) : null;
        inst.timeframes = tfs && tfs.length && tfs.length < TIMEFRAMES.length ? tfs : null;
      }
      changed(paramsChanged ? "params" : "style");
      return { ok: true, errors: {} };
    },

    setVisible(uid, visible) {
      const inst = find(uid);
      if (!inst || inst.visible === visible) return;
      inst.visible = visible;
      changed("style");
    },

    /**
     * Panes this instance may move to: "main" for overlays, existing panes holding the same scale
     * family, and "new" (a pane of its own) unless it is already alone in its pane.
     */
    moveTargets(uid) {
      const inst = find(uid);
      if (!inst) return [];
      const group = scaleGroup(getIndicator(inst.id));
      const out = [];
      if (group === "price" && inst.pane !== "main") out.push("main");
      for (const p of s.panes) {
        if (p.id === inst.pane) continue;
        const members = s.instances.filter((i) => i.pane === p.id);
        if (members.every((m) => scaleGroup(getIndicator(m.id)) === group)) out.push(p.id);
      }
      const alone = inst.pane !== "main" && s.instances.filter((i) => i.pane === inst.pane).length === 1;
      if (!alone) out.push("new");
      return out;
    },

    moveToPane(uid, target) {
      const inst = find(uid);
      if (!inst || !api.moveTargets(uid).includes(target)) return false;
      if (target === "new") {
        const id = freshPaneId(s.panes);
        const at = inst.pane === "main" ? 0 : s.panes.findIndex((p) => p.id === inst.pane) + 1;
        s.panes.splice(at, 0, { id, factor: 1, collapsed: false });
        inst.pane = id;
      } else inst.pane = target;
      dropEmptyPanes();
      changed("layout");
      return true;
    },

    /** Move a pane up (-1) or down (+1) among the indicator panes. */
    movePane(paneId, dir) {
      const i = s.panes.findIndex((p) => p.id === paneId), j = i + dir;
      if (i < 0 || j < 0 || j >= s.panes.length) return false;
      [s.panes[i], s.panes[j]] = [s.panes[j], s.panes[i]];
      changed("layout");
      return true;
    },

    setCollapsed(paneId, collapsed) {
      const p = s.panes.find((q) => q.id === paneId);
      if (!p || p.collapsed === collapsed) return;
      p.collapsed = collapsed;
      changed("panes");
    },

    /** Remember pane heights after the user drags a separator ({ paneId: factor }). */
    setFactors(factors) {
      let any = false;
      for (const p of s.panes) {
        const f = factors[p.id];
        if (Number.isFinite(f) && f > 0 && f <= 10 && Math.abs(f - p.factor) > 1e-3) { p.factor = f; any = true; }
      }
      if (any) changed("factors");
    },

    toggleFavorite(id) {
      if (!getIndicator(id)) return;
      s.favorites = s.favorites.includes(id) ? s.favorites.filter((x) => x !== id) : [...s.favorites, id];
      changed("favorites");
    },
    isFavorite: (id) => s.favorites.includes(id),

    /** Save the current indicators and panes under a name (e.g. "Momentum setup"). */
    saveTemplate(name) {
      const n = String(name ?? "").trim();
      if (!NAME.test(n)) return false;
      s.templates[n] = JSON.parse(JSON.stringify({ instances: s.instances, panes: s.panes }));
      changed("templates");
      return true;
    },
    deleteTemplate(name) {
      if (!(name in s.templates)) return;
      delete s.templates[name];
      changed("templates");
    },
    /** Replace the chart's indicators with a template's. Only indicator settings change. */
    applyTemplate(name) {
      const t = s.templates[name];
      if (!t) return false;
      return api.applyLayout(t).ok;
    },
    renameTemplate(from, to) {
      const n = String(to ?? "").trim();
      if (!s.templates[from] || !NAME.test(n) || (n !== from && s.templates[n])) return false;
      s.templates = Object.fromEntries(Object.entries(s.templates).map(([k, v]) => [k === from ? n : k, v]));
      changed("templates");
      return true;
    },

    /** The indicators and panes on the chart, as plain data. */
    layout: () => JSON.parse(JSON.stringify({ instances: s.instances, panes: s.panes })),
    /**
     * Put a layout on the chart: instead of the present indicators, or with `add` next to them.
     * Adding skips an indicator that is already there with the same settings. Anything unknown or
     * damaged is dropped. Returns { ok, added, skipped }.
     */
    applyLayout(raw, { add = false } = {}) {
      const copy = cleanLayout(JSON.parse(JSON.stringify(raw ?? {})));
      const key = (i) => JSON.stringify([i.id, i.params, i.calcTf]);
      const have = new Set(add ? s.instances.map(key) : []);
      const fresh = copy.instances.filter((i) => !have.has(key(i))), skipped = copy.instances.length - fresh.length;
      const room = MAX_INSTANCES - (add ? s.instances.length : 0), take = fresh.slice(0, room);
      const panes = add ? s.panes.slice() : [], ids = new Map();
      for (const p of copy.panes) {
        if (!take.some((i) => i.pane === p.id)) continue;
        const id = add ? freshPaneId(panes) : p.id;
        ids.set(p.id, id); panes.push({ ...p, id });
      }
      // Fresh uids, so the copy and anything removed earlier can never be confused.
      const next = take.map((i) => ({ ...i, uid: `i${s.nextId++}`, pane: ids.get(i.pane) ?? i.pane }));
      s.instances = add ? [...s.instances, ...next] : next;
      s.panes = panes;
      changed("layout");
      return { ok: true, added: next.length, skipped: skipped + fresh.length - take.length };
    },

    /** Templates and favorites from another device (settings/apply.js). */
    library: () => (Object.keys(s.templates).length || s.favorites.length ? JSON.parse(JSON.stringify({ templates: s.templates, favorites: s.favorites })) : {}),
    setLibrary(raw) {
      const clean = loadState(JSON.stringify({ version: 1, nextId: 1, templates: raw?.templates ?? {}, favorites: raw?.favorites ?? [] }));
      s.templates = clean.templates; s.favorites = clean.favorites;
      changed("templates");
    },

    /** Is this instance shown on the given timeframe? */
    showsOn: (inst, tf) => !inst.timeframes || inst.timeframes.includes(tf),
  };
  return api;
}

function safeGet(storage) {
  try { return storage?.getItem(STORAGE_KEY) ?? null; } catch { return null; }
}
