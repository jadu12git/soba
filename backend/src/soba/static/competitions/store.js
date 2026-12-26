// The page's copy of the competition state, and the one subscription that keeps it fresh.
//
// The `competitions` channel shares the page's WebSocket. It always carries the learner's own
// messages (notifications, a found match) and, for one competition at a time, its standings and
// life-cycle events. After a gap or a reconnect the page subscribes again: the snapshot is the
// truth. Standings are snapshots with a time, so an old one that arrives late changes nothing.

import { createClock, createLiveTable } from "./model.js";

/** opts: { api, send(message), onChange(what, data) } */
export function createStore({ api, send, onChange }) {
  const clock = createClock(), tables = createLiveTable();
  const details = new Map();
  let overview = null, busy = null, focus = null, sub = null, n = 0, seq = 0, unread = 0;

  /** Read the overview again. Concurrent calls share one request. */
  function refresh() {
    busy ??= api.overview().then((o) => {
      clock.sync(o.server_time);
      overview = o; unread = o.unread;
      if (!sub) subscribe();
      onChange("overview");
      return o;
    }).finally(() => { busy = null; });
    return busy;
  }
  async function detail(cid) { return keep(await api.detail(cid)); }
  /** Take over a view another call returned. */
  function keep(d) {
    clock.sync(d.server_time);
    details.set(d.id, d);
    tables.seen(d.id, d.events_seq);
    return d;
  }
  async function standings(cid) {
    const t = await api.standings(cid, { limit: 50 });
    tables.standings(cid, t);
    return tables.get(cid);
  }

  function subscribe() {
    if (sub) send({ op: "unsubscribe", id: sub });
    sub = null;
    const token = api.client.token;
    if (!token) return;
    sub = `cmp${++n}`; seq = 0;
    send({ op: "subscribe", channel: "competitions", id: sub, token, ...(focus ? { competition: focus } : {}) });
  }
  /** The competition whose standings and events should arrive, or null. */
  function watch(cid) {
    if (cid === focus) return;
    focus = cid;
    subscribe();
  }

  /** Returns true when the message belonged to this channel. */
  function onMessage(m) {
    if (!m.id || m.id !== sub) return m.type === "competition" || (typeof m.id === "string" && m.id.startsWith("cmp"));
    if (m.type === "snapshot") {
      clock.sync(m.server_time); seq = 0; unread = m.unread;
      if (m.competition) keep(m.competition);
      if (m.standings) tables.standings(m.standings.competition_id, m.standings);
      onChange("snapshot");
      return true;
    }
    if (m.type === "error") { if (m.code === "not_found") focus = null; sub = null; if (m.code === "not_found") subscribe(); return true; }
    if (m.type !== "competition") return true;
    if (m.seq !== seq + 1) { subscribe(); return true; }   // something was missed: ask for the truth
    seq = m.seq;
    const d = m.data;
    if (m.kind === "standings") {
      const old = tables.get(d.competition_id);
      if (tables.standings(d.competition_id, { ...old, ...d, offset: 0 })) onChange("standings", d);
    } else if (m.kind === "event") {
      const is = tables.event(d.competition_id, d.seq);
      if (is !== "duplicate") onChange("event", d);
    } else {
      if (m.kind === "notification") unread += 1;
      onChange(m.kind, d);
    }
    return true;
  }

  return {
    clock, refresh, detail, keep, standings, watch, subscribe, onMessage,
    onOpen() { sub = null; subscribe(); },
    get overview() { return overview; },
    get unread() { return unread; }, set unread(v) { unread = v; },
    known: (cid) => details.get(cid) ?? null,
    table: (cid) => tables.get(cid),
    get handle() { return overview?.me.handle ?? null; },
  };
}
