// The one conversation the page works with. The sidebar panel and the workspace both show it, so
// closing, expanding or switching never loses a draft, an attachment or a running answer.
//
// The server is the truth: a message is stored before the answer starts, and the answer goes on
// without the page. After a reload the last conversation is read again and a running answer is
// followed from where it is. Only the draft text and the conversation's id live in this browser.

import { applyEvent, newRun } from "./model.js";

const KEY = "soba.coach.v1";

export function createSession({ api, page, say, storage = globalThis.localStorage }) {
  const listeners = new Set();
  const load = () => { try { return JSON.parse(storage?.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; } };
  const saved = load();
  let follower = null, turn = 0;
  const s = {
    overview: null, conversation: null, mode: typeof saved.mode === "string" ? saved.mode : "general",
    draft: typeof saved.draft === "string" ? saved.draft : "", attachments: [], run: null, sending: false, error: null, loading: false,
  };
  let lastId = typeof saved.id === "string" ? saved.id : null;
  const keep = () => { try { storage?.setItem(KEY, JSON.stringify({ id: lastId, mode: s.mode, draft: s.draft })); } catch { /* private mode */ } };
  const emit = (what) => { for (const fn of listeners) fn(what); };

  async function refresh() {
    s.overview = await api.overview();
    if (!s.overview.modes.some((m) => m.id === s.mode)) s.mode = "general";
    emit("overview");
    return s.overview;
  }

  function show(c) {
    follower?.abort(); follower = null;
    s.conversation = c; s.run = null; s.error = null;
    lastId = c?.id ?? null;
    if (c) s.mode = c.mode;
    keep();
    if (c?.run) follow(c.run, c.messages.at(-1)?.id);
    emit("conversation");
  }

  async function open(id) {
    const my = ++turn;
    s.loading = true; emit("conversation");
    try {
      const c = await api.conversation(id);
      if (my === turn) { s.loading = false; show(c); }
    } catch (e) {
      if (my !== turn) return;
      s.loading = false;
      if (e.status === 404) show(null); else { s.error = e.message; emit("conversation"); }
    }
  }

  /** A clean page. The conversation itself is created with the first message. */
  function start({ mode = s.mode, text = "", attachments = [] } = {}) {
    turn++;
    s.loading = false; s.mode = mode; s.draft = text; s.attachments = attachments;
    show(null);
    s.mode = mode; keep();
    emit("draft");
  }

  function follow(rid, messageId) {
    const run = newRun(rid), ctl = new AbortController();
    run.of = messageId;
    s.run = run; follower = ctl;
    api.follow(rid, run, (e) => { if (s.run !== run) return; applyEvent(run, e); emit(e.type === "text" ? "text" : "run"); }, ctl.signal)
      .then(() => finished(run), (e) => { if (s.run === run) { s.error = `${e.message} The answer goes on; open the conversation again in a moment.`; finished(run); } });
  }
  async function finished(run) {
    if (s.run !== run) return;
    const cid = s.conversation?.id;
    let c = null;
    try { c = cid ? await api.conversation(cid) : null; } catch { /* shown as it arrived */ }
    if (s.run !== run) return;
    if (c) s.conversation = c;
    else if (run.message && s.conversation) s.conversation.messages = s.conversation.messages.map((m) => (m.id === run.message.id ? run.message : m));
    s.run = null; follower = null;
    emit("finished");
    refresh().catch(() => {});
  }

  /** Runs one request that starts an answer. The draft is only cleared after the server has it. */
  async function begin(fn) {
    if (s.sending || s.run) return false;
    s.sending = true; s.error = null; emit("sending");
    try { await fn(); return true; }
    catch (e) { s.error = e.message; s.errorCode = e.code; return false; }
    finally { s.sending = false; emit("sending"); }
  }

  const send = () => begin(async () => {
    const text = s.draft.trim();
    if (!text) throw new Error("Write a question first.");
    let c = s.conversation;
    if (!c) c = s.conversation = await api.create(s.mode);
    lastId = c.id; keep();
    const files = s.attachments.map((a) => ({ kind: a.kind, ref: a.live ? "" : a.ref, data: page.fresh(a) }));
    const r = await api.send(c.id, { text, attachments: files, page: page.where() });
    s.draft = ""; s.attachments = []; keep(); emit("draft");
    const full = await api.conversation(c.id);
    if (s.conversation?.id !== c.id) return; // another conversation was opened meanwhile
    s.conversation = full;
    if (full.run) follow(full.run, r.answer.id ?? r.answer); // else: it already finished
    emit("conversation");
  });
  const retry = (mid) => begin(async () => {
    const c = s.conversation;
    await api.retry(c.id, mid, page.where());
    show(await api.conversation(c.id));
  });

  async function stop() {
    if (!s.run || s.run.stopping) return;
    s.run.stopping = true; emit("run");
    try { await api.stop(s.run.id); } catch (e) { say(e.message, "warn"); }
  }

  /** Shows what the server says would be shared; nothing is sent to the AI by this. */
  async function attach(kind, ref = "", data = {}) {
    const a = await api.describe({ kind, ref, data });
    const max = s.overview?.limits.attachments ?? 12;
    s.attachments = s.attachments.filter((x) => !(x.kind === a.kind && x.ref === a.ref && kind !== "drawing"));
    if (s.attachments.length >= max) throw new Error(`At most ${max} attachments fit in one question.`);
    s.attachments.push({ ...a, live: kind === "chart" || kind === "drawing" });
    emit("draft");
    return a;
  }

  return {
    state: s, refresh, open, start, send, retry, stop, attach, show,
    detach(a) { s.attachments = s.attachments.filter((x) => x !== a); emit("draft"); },
    setDraft(text) { s.draft = text; keep(); },
    async setMode(mode) {
      s.mode = mode; keep();
      if (s.conversation) { try { Object.assign(s.conversation, await api.update(s.conversation.id, { mode })); } catch (e) { say(e.message, "warn"); } }
      emit("draft");
    },
    /** A changed message or card of the open conversation, as the server returned it. */
    replaceMessage(m) { if (s.conversation) { s.conversation.messages = s.conversation.messages.map((x) => (x.id === m.id ? m : x)); emit("conversation"); } },
    replaceCard(card) {
      for (const m of s.conversation?.messages ?? []) if (m.cards) m.cards = m.cards.map((c) => (c.id === card.id ? card : c));
      if (s.run) s.run.cards = s.run.cards.map((c) => (c.id === card.id ? card : c));
      emit("conversation");
    },
    resume() { if (lastId && !s.conversation && !s.loading) return open(lastId); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit,
  };
}
