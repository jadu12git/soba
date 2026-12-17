// The shared market subscription manager.
//
// Every part of the page that wants live prices (Market Watch rows, the instrument details, the
// chart header, the order ticket) asks this one object, which keeps ONE "watch" subscription
// on the page's single WebSocket for all the instruments anyone needs. Reference counting:
// acquire(symbol) adds one user of a symbol, the release function it returns removes it, and a
// symbol leaves the subscription when nobody uses it any more. Two parts showing the same
// instrument never cause two server streams.
//
// The server is the only source of prices. Nothing here invents or interpolates a price: when
// the connection drops, rows keep their last price and are marked disconnected or stale.
//
// Changing the list of symbols subscribes again with a new id, waits for that snapshot, and
// only then drops the old subscription, so prices never blank out. Messages from an old
// subscription are ignored. Each message has a sequence number; a gap means something was lost,
// so we subscribe again and take a fresh snapshot. Each quote also has the tick's own sequence
// number, so a repeated or out-of-order quote can never move a price backwards (model.applyQuote).

import { applyQuote, applySummary } from "./model.js";

export function createFeed({ send, now = () => Date.now(), debounceMs = 30, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const counts = new Map();          // symbol -> number of users
  const listeners = new Map();       // symbol -> Set(fn(row))
  const anyListeners = new Set();    // fn(changedSymbols:Set)
  let rows = {};                     // symbol -> row (prices are strings from the server)
  let market = null, period = "24h";
  let connected = false, paused = false, speed = 1;
  let n = 0, current = null, pending = null;   // { id, key, seq }
  const dead = new Set();            // ids we unsubscribed (their late messages are ignored)
  let timer = null;
  let lastMessageAt = 0;

  const wanted = () => [...counts.keys()].filter((s) => counts.get(s) > 0).sort();
  const keyOf = (syms) => JSON.stringify([market, period, syms]);

  function emit(changed) {
    if (!changed.size) return;
    for (const s of changed) for (const fn of listeners.get(s) ?? []) { try { fn(rows[s]); } catch (e) { console.error(e); } }
    for (const fn of anyListeners) { try { fn(changed); } catch (e) { console.error(e); } }
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimer(() => { timer = null; sync(); }, debounceMs);
  }

  function drop(sub) {
    if (!sub) return;
    dead.add(sub.id);
    send({ op: "unsubscribe", id: sub.id });
  }

  /** Make the server subscription match what's wanted (called debounced). */
  function sync(force = false) {
    const syms = wanted();
    const key = keyOf(syms);
    if (!connected || !market) return;
    if (!force && (pending?.key === key || (!pending && current?.key === key))) return;
    if (pending) { drop(pending); pending = null; }
    if (!syms.length) { drop(current); current = null; return; }
    pending = { id: `w${++n}`, key, seq: null, symbols: syms };
    send({ op: "subscribe", channel: "watch", id: pending.id, market, symbols: syms, period });
  }

  function onSnapshot(sub, m) {
    const t = now();
    const changed = new Set();
    for (const s of m.summaries ?? []) {
      const r = applySummary(rows[s.symbol], s, t);
      if (r) { rows[s.symbol] = r; changed.add(s.symbol); }
    }
    paused = m.status === "paused"; speed = m.speed ?? speed;
    if (sub === pending) { drop(current); current = pending; pending = null; }
    current.seq = 0;
    emit(changed);
  }

  function onUpdate(m) {
    const t = now();
    const changed = new Set();
    for (const s of m.summaries ?? []) {
      const r = applySummary(rows[s.symbol], s, t);
      if (r) { rows[s.symbol] = r; changed.add(s.symbol); }
    }
    for (const q of m.quotes ?? []) {
      const r = applyQuote(rows[q.symbol], q, t);
      if (r) { rows[q.symbol] = r; changed.add(q.symbol); }
    }
    if (m.status) paused = m.status === "paused";
    emit(changed);
  }

  return {
    /** Start receiving `symbol`. `fn(row)` is called on every change. Returns release(). */
    acquire(symbol, fn) {
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
      if (fn) (listeners.get(symbol) ?? listeners.set(symbol, new Set()).get(symbol)).add(fn);
      schedule();
      if (fn && rows[symbol]) queueMicrotask(() => fn(rows[symbol]));
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const c = (counts.get(symbol) ?? 1) - 1;
        if (c <= 0) counts.delete(symbol); else counts.set(symbol, c);
        if (fn) listeners.get(symbol)?.delete(fn);
        schedule();
      };
    },
    /** Called with the set of changed symbols after every batch of updates. */
    onChange(fn) { anyListeners.add(fn); return () => anyListeners.delete(fn); },
    setMarket(m) {
      if (m === market) return;
      market = m; rows = {};
      emit(new Set(counts.keys()));
      schedule();
    },
    setPeriod(p) { if (p !== period) { period = p; schedule(); } },
    get period() { return period; },
    /** The WebSocket (re)connected: it has no subscriptions, so start over with a snapshot. */
    onOpen() {
      connected = true; current = null; pending = null; dead.clear();
      sync(true);
      emit(new Set(Object.keys(rows)));
    },
    onClose() {
      connected = false; current = null; pending = null;
      emit(new Set(Object.keys(rows)));
    },
    /** Returns true if the message was the feed's (handled or deliberately ignored). */
    onMessage(m) {
      if (!m || !m.id) return false;
      if (dead.has(m.id)) { if (m.type === "unsubscribed") dead.delete(m.id); return true; }
      const sub = m.id === pending?.id ? pending : m.id === current?.id ? current : null;
      if (!sub) return false;
      lastMessageAt = now();
      if (m.type === "subscribed") return true;
      if (m.type === "error") {
        if (sub === pending) pending = null; else current = null;
        console.warn("Market Watch:", m.message);
        return true;
      }
      if (m.type === "snapshot") { sub.seq = 0; onSnapshot(sub, m); return true; }
      if (m.type === "watch") {
        if (sub.seq === null || m.seq !== sub.seq + 1) {   // a gap: something was lost
          if (sub === current && !pending) sync(true);       // fresh snapshot (once)
          return true;
        }
        sub.seq = m.seq;
        onUpdate(m);
        return true;
      }
      return true;
    },
    row: (s) => rows[s] ?? null,
    get rows() { return rows; },
    get connected() { return connected; },
    get paused() { return paused; },
    get speed() { return speed; },
    get lastMessageAt() { return lastMessageAt; },
    /** For tests and the console: how many server subscriptions and which symbols. */
    debug: () => ({ subscriptions: (current ? 1 : 0) + (pending ? 1 : 0), symbols: wanted(), current: current?.id ?? null, pending: pending?.id ?? null }),
  };
}
