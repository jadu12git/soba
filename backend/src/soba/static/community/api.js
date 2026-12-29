// Community REST calls (/v1/community/...), through the trading client's req() with the same guest
// token. A key goes with everything that creates something, so a retry never creates it twice.

import { query } from "../journal/model.js";

const B = "/v1/community";
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function createCommunityApi(client, { fetchImpl = (...a) => fetch(...a) } = {}) {
  const e = encodeURIComponent;
  const req = async (m, p, b, h) => client.req(m, B + p, b, h);
  const get = (p, q) => req("GET", p + query(q)), put = (p, b) => req("PUT", p, b), del = (p) => req("DELETE", p);
  const make = async (p, b, key = newKey()) => {
    const go = () => req("POST", p, b, { "Idempotency-Key": key });
    try { return await go(); } catch (x) { if (x.code !== "network") throw x; await new Promise((ok) => setTimeout(ok, 800)); return go(); }
  };
  const pictures = new Map(); // media id -> object URL: pictures need the token, so <img> can't load them itself

  return {
    newKey,
    catalog: () => get("/catalog"),
    me: () => get("/me"), join: (b) => req("POST", "/me", b), update: (b) => req("PATCH", "/me", b), preview: () => get("/me/preview"),
    allowMessages: (on) => put("/me/messages", { on }), notify: (b) => put("/me/notifications", b),
    mutes: () => get("/me/mutes"), mute: (kind, ref, on) => put("/me/mutes", { kind, ref, on }),
    notifications: (offset = 0) => get("/notifications", { offset }), read: (ids = null) => req("POST", "/notifications/read", { ids }),

    person: (h) => get(`/people/${e(h)}`), people: (h, which, offset = 0) => get(`/people/${e(h)}/${which}`, { offset }), suggest: (q) => get("/people/suggest", { q }),
    follow: (h, on) => put(`/people/${e(h)}/follow`, { on }), block: (h, on) => put(`/people/${e(h)}/block`, { on }), follower: (h, on) => put(`/people/${e(h)}/follower`, { on }),

    feed: (name, q) => get(`/feed/${e(name)}`, q), explore: () => get("/explore"), side: () => get("/side"), search: (q) => get("/search", q),

    post: (id) => get(`/posts/${e(id)}`), publish: (b, key) => make("/posts", b, key), edit: (id, b) => req("PATCH", `/posts/${e(id)}`, b), remove: (id) => del(`/posts/${e(id)}`),
    audience: (id, audience) => put(`/posts/${e(id)}/audience`, { audience }), archive: (id, on) => put(`/posts/${e(id)}/archive`, { on }),
    followUp: (id, b) => req("POST", `/posts/${e(id)}/updates`, b), dropAttachment: (id, a) => del(`/posts/${e(id)}/attachments/${e(a)}`),
    vote: (id, option) => put(`/posts/${e(id)}/vote`, { option }), react: (id, reaction) => put(`/posts/${e(id)}/reaction`, { reaction }),
    accept: (id, comment_id) => put(`/posts/${e(id)}/accepted`, { comment_id }), resolve: (id, on) => put(`/posts/${e(id)}/resolved`, { on }),
    pin: (id, on) => put(`/posts/${e(id)}/pin`, { on }), groupRemove: (kind, id, reason) => req("POST", `/${kind}s/${e(id)}/group-removal`, { reason }),
    comments: (id, sort, cursor) => get(`/posts/${e(id)}/comments`, { sort, cursor }), thread: (cid, after = 0) => get(`/comments/${e(cid)}/thread`, { after }), comment: (id, b, key) => make(`/posts/${e(id)}/comments`, b, key),
    editComment: (id, body) => req("PATCH", `/comments/${e(id)}`, { body }), deleteComment: (id) => del(`/comments/${e(id)}`), reactComment: (id, reaction) => put(`/comments/${e(id)}/reaction`, { reaction }),
    drafts: () => get("/drafts"), saveDraft: (id, data, ai = false) => put("/drafts", { id, data, ai }), deleteDraft: (id) => del(`/drafts/${e(id)}`),

    save: (id, on, collection = null) => put(`/posts/${e(id)}/saved`, { on, collection }), saved: (q) => get("/saved", q),
    addCollection: (name) => req("POST", "/collections", { name }), renameCollection: (id, name) => req("PATCH", `/collections/${e(id)}`, { name }), deleteCollection: (id) => del(`/collections/${e(id)}`),

    attach: (kind, b) => req("POST", `/attachments/${e(kind)}`, b), attachment: (id) => get(`/attachments/${e(id)}`), shareable: (kind) => get(`/shareable/${e(kind)}`), journalTexts: (id) => get(`/journal-texts/${e(id)}`),
    copyStrategy: (id) => req("POST", `/posts/${e(id)}/strategy-copy`), copies: () => get("/strategy-copies"), compare: (id) => get(`/strategy-copies/${e(id)}`),

    groups: (q) => get("/groups", q), group: (id) => get(`/groups/${e(id)}`), createGroup: (b, key) => make("/groups", b, key), editGroup: (id, b) => req("PATCH", `/groups/${e(id)}`, b),
    archiveGroup: (id, on) => put(`/groups/${e(id)}/archive`, { on }), membership: (id, on) => put(`/groups/${e(id)}/membership`, { on }),
    members: (id, status = "active", offset = 0) => get(`/groups/${e(id)}/members`, { status, offset }), invite: (id, handle) => req("POST", `/groups/${e(id)}/invitations`, { handle }),
    answerRequest: (id, h, on) => put(`/groups/${e(id)}/members/${e(h)}/request`, { on }), role: (id, h, role) => put(`/groups/${e(id)}/members/${e(h)}/role`, { role }),
    removeMember: (id, h, ban = false) => del(`/groups/${e(id)}/members/${e(h)}${ban ? "?ban=true" : ""}`), unban: (id, h) => del(`/groups/${e(id)}/bans/${e(h)}`),
    transfer: (id, handle) => req("POST", `/groups/${e(id)}/owner`, { handle }), groupHistory: (id) => get(`/groups/${e(id)}/history`),

    events: (q) => get("/events", q), event: (id) => get(`/events/${e(id)}`), createEvent: (b, key) => make("/events", b, key), register: (id, on, remind = true) => put(`/events/${e(id)}/registration`, { on, remind }), cancelEvent: (id) => req("POST", `/events/${e(id)}/cancel`),
    createRoom: (b, key) => make("/rooms", b, key), room: (id, enter = false) => get(`/rooms/${e(id)}`, { enter: enter || "" }), addNote: (id, label, drawing) => req("POST", `/rooms/${e(id)}/notes`, { label, drawing }), removeNote: (id, n) => del(`/rooms/${e(id)}/notes/${e(n)}`),
    answer: (id, b) => req("POST", `/rooms/${e(id)}/answer`, b), reveal: (id) => req("POST", `/rooms/${e(id)}/reveal`), closeRoom: (id) => req("POST", `/rooms/${e(id)}/close`),

    conversations: (offset = 0) => get("/conversations", { offset }), conversation: (id, before) => get(`/conversations/${e(id)}`, { before }), write: (h, b, key) => make(`/people/${e(h)}/messages`, b, key), send: (id, b, key) => make(`/conversations/${e(id)}/messages`, b, key),
    answerMessageRequest: (id, on) => put(`/conversations/${e(id)}/request`, { on }), muteConversation: (id, on) => put(`/conversations/${e(id)}/mute`, { on }), readConversation: (id) => req("POST", `/conversations/${e(id)}/read`), deleteMessage: (id) => del(`/messages/${e(id)}`),

    report: (kind, id, category, text) => req("POST", "/reports", { kind, id, category, text }), decisions: () => get("/decisions"), appeal: (id, text) => req("POST", `/decisions/${e(id)}/appeal`, { text }),
    queue: (status) => get("/moderation/queue", { status }), case: (kind, id) => get(`/moderation/cases/${kind}/${e(id)}`), act: (kind, id, b) => req("POST", `/moderation/cases/${kind}/${e(id)}`, b),
    appeals: (status) => get("/moderation/appeals", { status }), decide: (id, accept, note) => req("POST", `/moderation/appeals/${e(id)}`, { accept, note }), log: (before) => get("/moderation/log", { before }), health: () => get("/moderation/health"),

    async upload(file, purpose = "post") {
      await client.ensureToken();
      const r = await fetchImpl(`${B}/media?purpose=${purpose}`, { method: "POST", headers: { Authorization: `Bearer ${client.token}`, "content-type": "application/octet-stream" }, body: file });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail ?? "The picture couldn't be uploaded.");
      return d;
    },
    /** A picture as an object URL. Rejected when it may not be read any more. */
    picture(id, thumb = false) {
      const k = `${id}${thumb ? "t" : ""}`;
      if (!pictures.has(k)) {
        const p = client.ensureToken().then(() => fetchImpl(`${B}/media/${e(id)}${thumb ? "?thumb=true" : ""}`, { headers: { Authorization: `Bearer ${client.token}` } }))
          .then(async (r) => { if (!r.ok) throw new Error("This picture isn't available."); return URL.createObjectURL(await r.blob()); });
        p.catch(() => pictures.delete(k));
        pictures.set(k, p);
      }
      return pictures.get(k);
    },
    /** Somebody's rights changed: load pictures again, so a removed one disappears. */
    forgetPictures() { for (const p of pictures.values()) p.then((u) => URL.revokeObjectURL(u), () => {}); pictures.clear(); },
    get client() { return client; },
  };
}
