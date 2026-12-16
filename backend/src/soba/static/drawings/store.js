// Drawing store: every drawing object, saved in the browser, plus the undo / redo history.
//
// One drawing is plain data (so it can be saved, copied, undone and, later, sent to the server):
//
//   {
//     id:        "d-…"                 unique id
//     schema:    1                     version of this format (see MIGRATIONS below)
//     type:      "trendLine"           which tool made it (tools are in registry.js)
//     user:      "local"               no accounts yet, so every drawing belongs to this browser
//     workspace: "default"
//     market:    "demo"                the simulated market...
//     instance:  "ab12…"               ...and its seed commitment: a regenerated market gets a new
//                                      one, so old drawings never land on a different price history
//     symbol:    "SBX"
//     anchors:   [{ t, p }, …]         simulated time (seconds) and price, never pixels
//     style:     { color, width, dash, fill, fillOpacity, fontSize, … }
//     settings:  { extendLeft, extendRight, text, showStats, … }   tool-specific options
//     name:      ""                    optional name (Object Tree, later stage)
//     visible, locked, z, group, created, modified
//     tfs:       null or ["1h", "4h"]  the timeframes it shows on (null = every timeframe)
//   }
//
// Saved under the localStorage key soba.drawings.v1. Until Soba has accounts (roadmap Phase 3)
// the browser is the only storage; the format already carries user/workspace/market fields so a
// server copy can be added without changing it.
//
// No DOM in this file (storage is passed in), so tests run in Node.

export const SCHEMA = 1;
export const STORAGE_KEY = "soba.drawings.v1";
const MAX_DRAWINGS = 5000;      // per browser, a safety limit against runaway storage

// When the format changes, bump SCHEMA and add a step here: MIGRATIONS[n] turns schema n into n + 1.
// Old drawings are upgraded when loaded, so nothing a user drew is ever thrown away by an update.
export const MIGRATIONS = {
  // 0: drawings saved before `settings` existed kept their options inside `style`.
  0: (d) => ({ ...d, settings: { ...(d.settings ?? {}) }, schema: 1 }),
};

export function migrate(raw) {
  let d = { ...raw };
  let v = Number.isInteger(d.schema) ? d.schema : 0;
  while (v < SCHEMA) {
    const step = MIGRATIONS[v];
    if (!step) return null;
    d = step(d);
    v = d.schema;
  }
  return v === SCHEMA ? d : null;  // from a newer Soba than this one: leave it alone
}

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const str = (x, max = 200) => typeof x === "string" && x.length <= max;

/** Check (and clean) one drawing read from storage. Returns null if it can't be trusted. */
export function validateDrawing(raw) {
  if (!raw || typeof raw !== "object") return null;
  const d = migrate(raw);
  if (!d) return null;
  if (!str(d.id, 64) || !str(d.type, 64) || !str(d.market, 64) || !str(d.symbol, 32)) return null;
  if (!Array.isArray(d.anchors) || d.anchors.length > 2000) return null;
  const anchors = [];
  for (const a of d.anchors) {
    if (!a || !finite(a.t) || !finite(a.p)) return null;
    anchors.push({ t: a.t, p: a.p });
  }
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  return {
    id: d.id, schema: SCHEMA, type: d.type,
    user: str(d.user, 64) ? d.user : "local",
    workspace: str(d.workspace, 64) ? d.workspace : "default",
    market: d.market, instance: str(d.instance, 128) ? d.instance : "", symbol: d.symbol,
    anchors,
    style: { ...obj(d.style) },
    settings: { ...obj(d.settings) },
    name: str(d.name, 80) ? d.name : "",
    visible: d.visible !== false,
    locked: d.locked === true,
    z: finite(d.z) ? d.z : 0,
    group: str(d.group, 64) ? d.group : null,
    // Timeframes it shows on (null = all). Added in stage 5; older drawings simply have none.
    tfs: Array.isArray(d.tfs) ? d.tfs.filter((x) => str(x, 8)).slice(0, 20) : null,
    created: finite(d.created) ? d.created : 0,
    modified: finite(d.modified) ? d.modified : 0,
  };
}

let counter = 0;
export function newId() {
  counter = (counter + 1) % 1e6;
  return `d-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const clone = (d) => (d ? JSON.parse(JSON.stringify(d)) : d);

/**
 * The store. `storage` is window.localStorage (or a fake in tests, or null for no saving).
 *   store.all()                     every drawing (all markets)
 *   store.inScope(scope)            drawings of { workspace, market, instance, symbol }
 *   store.get(id) / put(d) / remove(ids)
 *   store.onChange(fn)              called after any change
 */
export function createDrawingStore(storage) {
  const items = new Map();
  const listeners = new Set();
  let saveTimer = null;

  try {
    const raw = storage?.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    for (const r of Array.isArray(parsed?.drawings) ? parsed.drawings : []) {
      const d = validateDrawing(r);
      if (d && !items.has(d.id)) items.set(d.id, d);
    }
  } catch { /* unreadable storage: start empty rather than break the chart */ }

  function save() {
    if (!storage) return;
    clearTimeout(saveTimer);
    // Dragging fires many changes a second; write once things settle.
    saveTimer = setTimeout(() => {
      try { storage.setItem(STORAGE_KEY, JSON.stringify({ schema: SCHEMA, drawings: [...items.values()] })); } catch { /* full or blocked */ }
    }, 150);
  }
  function changed() { save(); for (const fn of listeners) fn(); }

  const inScope = (d, s) => d.workspace === s.workspace && d.market === s.market && d.instance === s.instance && d.symbol === s.symbol;

  return {
    all: () => [...items.values()],
    inScope: (scope) => [...items.values()].filter((d) => inScope(d, scope)).sort((a, b) => a.z - b.z),
    get: (id) => items.get(id) ?? null,
    has: (id) => items.has(id),
    /** Add or replace a drawing (a copy is stored). */
    put(d) {
      if (!items.has(d.id) && items.size >= MAX_DRAWINGS) return false;
      items.set(d.id, clone(d)); changed(); return true;
    },
    /** Change several at once: list of { id, value } where value null means "delete". */
    apply(list) {
      for (const { id, value } of list) { if (value) items.set(id, clone(value)); else items.delete(id); }
      changed();
    },
    remove(ids) { for (const id of ids) items.delete(id); changed(); },
    maxZ(scope) { let z = 0; for (const d of items.values()) if (inScope(d, scope)) z = Math.max(z, d.z); return z; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Write now (used by tests and before the page unloads). */
    flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } if (storage) storage.setItem(STORAGE_KEY, JSON.stringify({ schema: SCHEMA, drawings: [...items.values()] })); },
  };
}

/**
 * Undo / redo, built from "commands". A command remembers, for each drawing it touched, the
 * drawing before and after (null = didn't exist). Undo puts the "before" copies back; redo the
 * "after" ones. A whole drag is ONE command: the page takes a `begin()` snapshot when the pointer
 * goes down and calls `commit()` when it comes up, however many pointer moves happened between.
 *
 * Only drawings are in here. Undo can never touch candles, orders, balances or history.
 */
export function createHistory(store, limit = 200) {
  const undoStack = [], redoStack = [];
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };

  function record(label, before, after) {
    const changes = [];
    const ids = new Set([...before.keys(), ...after.keys()]);
    for (const id of ids) {
      const b = before.get(id) ?? null, a = after.get(id) ?? null;
      if (JSON.stringify(b) !== JSON.stringify(a)) changes.push({ id, before: clone(b), after: clone(a) });
    }
    if (!changes.length) return false;
    undoStack.push({ label, changes });
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    notify();
    return true;
  }

  return {
    /** Snapshot the given drawings; returns a token for commit(). */
    begin(ids) {
      const before = new Map();
      for (const id of ids) before.set(id, clone(store.get(id)));
      return { ids: [...ids], before };
    },
    /** Finish a transaction started with begin(); `extraIds` are drawings created meanwhile. */
    commit(token, label, extraIds = []) {
      const before = new Map(token.before);
      for (const id of extraIds) if (!before.has(id)) before.set(id, null);
      const after = new Map();
      for (const id of before.keys()) after.set(id, clone(store.get(id)));
      return record(label, before, after);
    },
    /** Run fn (which changes drawings `ids`) as one undoable step. */
    run(label, ids, fn) {
      const t = this.begin(ids);
      const created = fn();   // fn may return the ids of drawings it created
      return this.commit(t, label, Array.isArray(created) ? created : []);
    },
    undo() {
      const c = undoStack.pop();
      if (!c) return null;
      store.apply(c.changes.map((x) => ({ id: x.id, value: x.before })));
      redoStack.push(c); notify();
      return c.label;
    },
    redo() {
      const c = redoStack.pop();
      if (!c) return null;
      store.apply(c.changes.map((x) => ({ id: x.id, value: x.after })));
      undoStack.push(c); notify();
      return c.label;
    },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
