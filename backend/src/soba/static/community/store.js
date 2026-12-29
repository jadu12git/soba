// What the page knows about the community, and the one subscription that keeps it fresh.
//
// The "community" channel shares the page's WebSocket and carries ids only ("post X changed"). The
// page then asks the REST API again, which decides anew what this person may read. After a lost
// connection the page subscribes again and reloads what is on screen.

/** opts: { api, send(message) } */
export function createStore({ api, send }) {
  const listeners = new Set();
  let me = null, catalog = null, sub = null, n = 0, watched = null, loading = null, timer = 0, failed = null;
  const emit = (what, data) => { for (const f of [...listeners]) f(what, data); };

  function load() {
    loading ??= Promise.all([api.me(), catalog ?? api.catalog()]).then(([m, c]) => {
      me = m; catalog = c; failed = null;
      if (!sub) subscribe();
      emit("me");
      return m;
    }).catch((e) => { failed = e; emit("me"); throw e; }).finally(() => { loading = null; });
    return loading;
  }
  function subscribe() {
    if (sub) send({ op: "unsubscribe", id: sub });
    sub = null;
    const token = api.client.token;
    if (!token) return;
    sub = `cmy${++n}`;
    send({ op: "subscribe", channel: "community", id: sub, token, ...(watched ? { watch: watched } : {}) });
  }
  return {
    load, on(f) { listeners.add(f); return () => listeners.delete(f); }, emit,
    get me() { return me; }, get catalog() { return catalog; }, get failed() { return failed; }, get watched() { return watched; },
    set(m) { me = { ...m, unread: m.unread ?? me?.unread ?? { notifications: 0, messages: 0 } }; emit("me"); },
    /** "post:<id>", "group:<id>" or null. */
    watch(ref) { if (ref !== watched) { watched = ref; if (sub || ref) subscribe(); } },
    /** Returns true when the message belonged to this channel. */
    onMessage(m) {
      if (typeof m.id !== "string" || !m.id.startsWith("cmy")) return false;
      if (m.id !== sub || m.type !== "community") return true;
      const ev = m.event;
      if (ev.type === "access") api.forgetPictures();
      emit(ev.type, ev);
      if (["notification", "message", "moderation", "access"].includes(ev.type)) { clearTimeout(timer); timer = setTimeout(() => load().catch(() => {}), 250); }
      return true;
    },
    onWsOpen() { sub = null; if (me) { subscribe(); emit("again"); load().catch(() => {}); } },
  };
}
