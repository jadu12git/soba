// Your settings in the browser: reading, changing, saving and synchronizing. No page code here
// (the Node tests run it).
//
//   default  <  saved on the server (or, for "device" settings, in this browser)  <  just changed
//
// An ordinary change shows at once, is written to the browser and sent to the server a moment
// later. Without a connection it waits and is sent later; `status()` says so, nothing pretends to
// be saved. A sensitive one (privacy, permissions) is only shown as changed after the server has
// confirmed it, and never waits: offline it is refused.
//
// Each setting is sent by itself with the value it had before, so a change on another device to
// another setting is never undone. The server says when the same one was changed in both places.

export const CACHE_KEY = "soba.settings.v1";
const SEND_AFTER = 350;
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A value checked against its definition: { ok, value } or { ok: false, message }. */
export function check(def, v) {
  const no = (message) => ({ ok: false, message });
  switch (def.type) {
    case "toggle": return typeof v === "boolean" ? { ok: true, value: v } : no("Choose on or off.");
    case "select": return def.options.some(([o]) => o === v) ? { ok: true, value: v } : no("Choose one of the options.");
    case "multi": return Array.isArray(v) && v.every((x) => def.options.some(([o]) => o === x)) ? { ok: true, value: [...new Set(v)] } : no("Choose from the list.");
    case "number": {
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n !== "number" || !Number.isFinite(n)) return no("Enter a number.");
      return n < def.min || n > def.max ? no(`Enter a number from ${def.min} to ${def.max}.`) : { ok: true, value: n };
    }
    case "color": return (v === "" && def.nullable) || /^#[0-9a-f]{6}$/i.test(v ?? "") ? { ok: true, value: String(v).toLowerCase() } : no("Enter a color like #ff7a1a.");
    case "time": return /^([01]\d|2[0-3]):[0-5]\d$/.test(v ?? "") ? { ok: true, value: v } : no("Enter a time like 22:00.");
    case "timezone":
      if (v === "" && def.nullable) return { ok: true, value: v };
      try { new Intl.DateTimeFormat("en", { timeZone: v }); return typeof v === "string" && v ? { ok: true, value: v } : no("Choose a time zone."); } catch { return no("Choose a time zone from the list."); }
    case "json": return v && typeof v === "object" && !Array.isArray(v) ? { ok: true, value: v } : no("This can't be read.");
    default: return typeof v === "string" && v.length <= (def.max_length ?? 100) ? { ok: true, value: v } : no("This text is too long.");
  }
}

/** A short mark of whose settings these are, so one person's cache is never used for another. */
export function ownerMark(token) {
  let h = 5381;
  for (const c of token ?? "") h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return token ? h.toString(36) : "";
}

/**
 * @param o { registry, storage, req(method, path, body), owner(): mark, setTimeout?, clearTimeout? }
 */
export function createStore({ registry, storage, req, owner = () => "", setTimeout: later = globalThis.setTimeout, clearTimeout: stop = globalThis.clearTimeout }) {
  const defs = new Map(registry.settings.map((s) => [s.id, s]));
  let c = blank();                 // what is in the browser's storage
  let loaded = false, state = "loading", problem = "", timer = 0, sending = null, retry = 0;
  let unavailable = {};            // id -> why it can't be used now
  const busy = new Set();          // sensitive settings on their way
  const subs = new Set(), notes = new Set();

  function blank() { return { version: 1, who: "", rev: 0, values: {}, device: {}, pending: {} }; }
  function read() {
    try {
      const raw = JSON.parse(storage?.getItem(CACHE_KEY) ?? "null"), out = blank();
      if (!raw || raw.version !== 1) return out;
      out.who = String(raw.who ?? ""); out.rev = Number.isInteger(raw.rev) ? raw.rev : 0;
      for (const [k, v] of Object.entries(raw.device ?? {})) { const d = defs.get(k), r = d?.scope === "device" && check(d, v); if (r?.ok) out.device[k] = r.value; }
      for (const [k, v] of Object.entries(raw.values ?? {})) { const d = defs.get(k), r = d && d.scope !== "device" && !d.sensitive && check(d, v); if (r?.ok) out.values[k] = r.value; }
      for (const [k, v] of Object.entries(raw.pending ?? {})) { const d = defs.get(k), r = d && d.scope !== "device" && !d.sensitive && v && check(d, v.v); if (r?.ok) out.pending[k] = { v: r.value, was: v.was }; }
      return out;
    } catch { return blank(); }
  }
  function write() {
    const values = Object.fromEntries(Object.entries(c.values).filter(([k]) => !defs.get(k)?.sensitive));   // sensitive ones are asked for every time
    try { storage?.setItem(CACHE_KEY, JSON.stringify({ ...c, values })); return true; } catch { return false; }
  }
  c = read();

  /** Another person uses this browser now: their account settings, not the last person's. */
  function forget(tell = true) {
    const before = snapshot();
    c = { ...blank(), device: c.device, who: owner() };
    loaded = false; unavailable = {}; write();
    if (tell) announce(before);
  }

  const get = (id) => {
    const d = defs.get(id);
    if (!d) return undefined;
    if (d.scope === "device") return c.device[id] ?? d.default;
    if (Object.hasOwn(c.pending, id)) return c.pending[id].v;
    return Object.hasOwn(c.values, id) ? c.values[id] : d.default;
  };
  const snapshot = () => new Map([...defs.keys()].map((id) => [id, get(id)]));
  function announce(before, why = "set") {
    const changed = new Set([...defs.keys()].filter((id) => !same(before.get(id), get(id))));
    if (changed.size || why === "status") for (const fn of [...subs]) { try { fn(changed, why); } catch (e) { console.error("a setting could not be applied", e); } }
    return changed;
  }
  if (owner() && c.who && c.who !== owner()) forget(false);
  const setState = (s, p = "") => { if (s === state && p === problem) return; state = s; problem = p; for (const fn of [...subs]) { try { fn(new Set(), "status"); } catch (e) { console.error(e); } } };
  const note = (n) => { for (const fn of [...notes]) fn(n); };

  /**
   * Change settings: { id: value }. Resolves with { ok, errors: { id: text } }; ordinary settings
   * already show the new value by then.
   */
  async function set(changes) {
    const errors = {}, now = {}, careful = {};
    for (const [id, v] of Object.entries(changes)) {
      const d = defs.get(id);
      if (!d) { errors[id] = "This setting doesn't exist."; continue; }
      if (unavailable[id]) { errors[id] = unavailable[id]; continue; }
      const r = check(d, v);
      if (!r.ok) { errors[id] = r.message; continue; }
      if (same(r.value, get(id)) && !Object.hasOwn(c.pending, id)) continue;
      (d.sensitive && d.scope !== "device" ? careful : now)[id] = r.value;
    }
    const before = snapshot();
    let account = false;
    for (const [id, v] of Object.entries(now)) {
      const d = defs.get(id);
      if (d.scope === "device") { if (same(v, d.default)) delete c.device[id]; else c.device[id] = v; continue; }
      const old = c.pending[id];
      c.pending[id] = { v, was: old ? old.was : (Object.hasOwn(c.values, id) ? c.values[id] : d.default) };
      account = true;
    }
    const kept = Object.keys(now).length ? write() : true;
    announce(before);
    if (!kept) note({ kind: "storage", text: "This browser's storage is full, so the change may be gone after a reload." });
    if (account) schedule();
    if (Object.keys(careful).length) Object.assign(errors, await direct(careful));
    return { ok: !Object.keys(errors).length, errors };
  }

  /** Sensitive settings: the server first, then the screen. */
  async function direct(changes) {
    const was = Object.fromEntries(Object.keys(changes).map((id) => [id, get(id)]));
    for (const id of Object.keys(changes)) busy.add(id);
    setState(state, problem); for (const fn of [...subs]) fn(new Set(), "status");
    try {
      const r = await req("PATCH", "/v1/settings", { changes, base_rev: c.rev, was });
      const before = snapshot();
      Object.assign(c.values, r.applied, r.conflicts);
      settle(r); write(); announce(before);
      return Object.fromEntries(Object.keys(r.conflicts).map((id) => [id, "This was changed on another device. You see the current value now; change it again if you want."]));
    } catch (e) {
      const text = e.status === 0 ? "Not saved: there is no connection to the server. Nothing was changed." : `Not saved: ${e.message}`;
      return Object.fromEntries(Object.keys(changes).map((id) => [id, e.errors?.find((x) => x.field === id)?.message ?? text]));
    } finally {
      for (const id of Object.keys(changes)) busy.delete(id);
      for (const fn of [...subs]) fn(new Set(), "status");
    }
  }

  function settle(r) {
    // The number moved by more than our own change: something else was changed elsewhere too.
    const missed = r.rev > c.rev + 1;
    if (!missed) c.rev = Math.max(c.rev, r.rev); else load().catch(() => {});
  }
  function schedule(ms = SEND_AFTER) { stop(timer); timer = later(() => flush(), ms); if (state !== "offline") setState("saving"); }

  /** Send what waits. */
  function flush() {
    stop(timer); timer = 0;
    sending ??= doFlush().finally(() => { sending = null; if (Object.keys(c.pending).length && (state === "saving" || state === "saved")) schedule(0); });
    return sending;
  }
  async function doFlush() {
    const todo = Object.entries(c.pending);
    if (!todo.length) { if (loaded) setState("saved"); return; }
    setState("saving");
    const changes = Object.fromEntries(todo.map(([k, p]) => [k, p.v])), was = Object.fromEntries(todo.map(([k, p]) => [k, p.was]));
    try {
      const r = await req("PATCH", "/v1/settings", { changes, base_rev: c.rev, was });
      retry = 0;
      for (const [k, p] of todo) {
        c.values[k] = Object.hasOwn(r.applied, k) ? r.applied[k] : p.v;
        if (same(c.pending[k]?.v, p.v)) delete c.pending[k]; else if (c.pending[k]) c.pending[k].was = p.v;   // changed again meanwhile
      }
      settle(r); write();
      const lost = Object.keys(r.overwrote ?? {}).filter((k) => !defs.get(k)?.hidden);
      if (lost.length) note({ kind: "overwrote", ids: lost, values: r.overwrote, text: `${lost.map((k) => defs.get(k).label).join(", ")}: also changed on another device. Your choice here was kept.` });
      setState("saved");
    } catch (e) {
      if (e.errors?.length || e.status === 422 || e.status === 409 || e.status === 413) {
        // Refused: go back to what was there before, and say why. The others are sent again.
        const before = snapshot(), bad = (e.errors ?? []).map((x) => x.field).filter((k) => c.pending[k]);
        const drop = bad.length ? bad : todo.map(([k]) => k);
        for (const k of drop) delete c.pending[k];
        write(); announce(before);
        note({ kind: "refused", ids: drop, text: `Not saved: ${(e.errors ?? []).map((x) => x.message).join(". ") || e.message}` });
        setState(Object.keys(c.pending).length ? "saving" : "saved");
      } else {
        // No connection, or the settings part of the server has a problem: the changes wait here.
        setState(e.status === 0 ? "offline" : "problem", e.status === 0 ? "" : e.message);
        retry = Math.min(retry + 1, 6);
        timer = later(() => flush(), Math.min(60, 2 ** retry) * 1000);
      }
    }
  }

  /** Read everything from the server. Changes that still wait keep their value here. */
  async function load() {
    const mark = owner();
    if (mark && c.who && c.who !== mark) forget();
    let r;
    try { r = await req("GET", "/v1/settings"); }
    catch (e) { setState(e.status === 0 ? "offline" : "problem", e.message); throw e; }
    const before = snapshot(), first = !c.who;
    c.who = owner() || mark; c.rev = r.rev; c.values = {};
    for (const [k, v] of Object.entries(r.values)) { const d = defs.get(k), x = d && check(d, v); if (x?.ok) c.values[k] = x.value; }
    unavailable = r.unavailable ?? {};
    loaded = true; write();
    announce(before, "load");
    if (r.issues?.length) note({ kind: "issues", text: "Some settings could not be carried over by an update and are back to their default.", issues: r.issues });
    if (Object.keys(c.pending).length) schedule(0); else setState("saved");
    return { first, known: r.revs ?? {} };
  }

  return {
    defs, get, set, load, flush, forget, check: (id, v) => check(defs.get(id), v),
    all: () => Object.fromEntries(snapshot()),
    isDefault: (id) => same(get(id), defs.get(id)?.default),
    onChange(fn) { subs.add(fn); return () => subs.delete(fn); },
    onNote(fn) { notes.add(fn); return () => notes.delete(fn); },
    /** Another tab or device saved something. */
    remote(rev) { if (rev > c.rev && !sending) load().catch(() => {}); else if (rev > c.rev) sending.then(() => { if (rev > c.rev) return load(); }).catch(() => {}); },
    /** This browser's storage changed in another tab. */
    fromStorage() { const before = snapshot(), was = c.values; c = read(); for (const [k, v] of Object.entries(was)) if (defs.get(k)?.sensitive) c.values[k] = v; announce(before, "tab"); },
    online() { if (Object.keys(c.pending).length) { retry = 0; flush(); } else if (state === "offline" || state === "problem") load().catch(() => {}); },
    whyNot: (id) => unavailable[id] ?? null,
    waiting: (id) => Object.hasOwn(c.pending, id) || busy.has(id),
    get loaded() { return loaded; }, get rev() { return c.rev; },
    /** "loading" | "saving" | "saved" | "offline" (waits here) | "problem" (the server can't save now). */
    get status() { return { state, problem, waiting: Object.keys(c.pending).length }; },
  };
}
