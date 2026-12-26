// Competition REST calls (/v1/competitions/...), through the trading client's req() with the same
// guest token. There is no call that sends a score, a place or a result: the server makes those.

import { query } from "../journal/model.js";

const B = "/v1/competitions";

export function createCompetitionsApi(client) {
  const req = async (m, p, b) => { await client.ensureToken(); return client.req(m, B + p, b); };
  const id = encodeURIComponent;
  const accept = (d) => ({ fingerprint: d.fingerprint, accept_rules: true });
  return {
    client,
    overview: () => req("GET", "/overview"),
    catalog: (q) => req("GET", "/catalog" + query(q ?? {})),
    method: () => req("GET", "/method"),
    boards: () => req("GET", "/boards"),
    board: (bid, q) => req("GET", `/boards/${id(bid)}` + query(q ?? {})),
    duels: () => req("GET", "/duels"),
    queue: () => req("GET", "/duels/queue"),
    joinQueue: (d) => req("POST", "/duels/queue", { format_id: d.def_id, ...accept(d) }),
    leaveQueue: () => req("DELETE", "/duels/queue"),
    seasons: () => req("GET", "/seasons"),
    privateOptions: () => req("GET", "/private/options"),
    previewPrivate: (config) => req("POST", "/private/preview", { config }),
    createPrivate: (config) => req("POST", "/private", { config }),
    lookup: (code) => req("GET", "/private/lookup" + query({ code })),
    join: (code, d) => req("POST", "/private/join", { code, ...accept(d) }),
    results: (q) => req("GET", "/results" + query(q ?? {})),
    result: (pid) => req("GET", `/results/${id(pid)}`),
    appeal: (pid, text) => req("POST", `/results/${id(pid)}/appeal`, { text }),
    profile: () => req("GET", "/profile"),
    setProfile: (body) => req("PUT", "/profile", body),
    trader: (handle) => req("GET", `/profiles/${id(handle)}`),
    reportTrader: (handle, text) => req("POST", `/profiles/${id(handle)}/report`, { text }),
    notifications: () => req("GET", "/notifications"),
    readNotifications: () => req("POST", "/notifications/read"),
    links: () => req("GET", "/links"),
    detail: (cid) => req("GET", `/${id(cid)}`),
    register: (cid, d) => req("POST", `/${id(cid)}/register`, accept(d)),
    start: (cid, d) => req("POST", `/${id(cid)}/start`, accept(d)),
    checkIn: (cid) => req("POST", `/${id(cid)}/checkin`),
    withdraw: (cid) => req("POST", `/${id(cid)}/withdraw`, { confirm: true }),
    cancel: (cid) => req("POST", `/${id(cid)}/cancel`),
    remove: (cid, handle) => req("POST", `/${id(cid)}/remove`, { handle }),
    standings: (cid, q) => req("GET", `/${id(cid)}/standings` + query(q ?? {})),
    compare: (cid, a, b) => req("GET", `/${id(cid)}/compare` + query({ a, b })),
    events: (cid, after = 0) => req("GET", `/${id(cid)}/events` + query({ after })),
    adminQueue: () => req("GET", "/admin/queue"),
    adminFlag: (fid, decision, reason) => req("POST", `/admin/flags/${fid}`, { decision, reason }),
    adminAppeal: (aid, accept_, reason) => req("POST", `/admin/appeals/${aid}`, { accept: accept_, reason }),
    adminCancel: (cid, reason) => req("POST", `/admin/competitions/${id(cid)}/cancel`, { reason }),
  };
}
