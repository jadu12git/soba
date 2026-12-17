// Journal REST calls. JSON goes through the trading client's req() (same guest token, same
// "the server forgot us" handling). Images are binary, so they use fetch() directly with the
// same token, and come back as blob: URLs that only this page can see (attachments are never
// given public URLs).

import { query } from "./model.js";

const J = "/v1/journal";
const enc = encodeURIComponent;

export function createJournalApi(client) {
  const req = (m, p, b) => client.req(m, J + p, b);

  async function binary(method, path, body, type) {
    await client.ensureToken();
    const r = await fetch(J + path, {
      method,
      headers: { Authorization: `Bearer ${client.token}`, ...(type ? { "content-type": type } : {}) },
      body,
    });
    if (!r.ok) {
      let msg = `${method} ${path} failed (${r.status})`;
      try { msg = (await r.json()).detail ?? msg; } catch { /* not JSON */ }
      const e = new Error(msg); e.status = r.status; throw e;
    }
    return r;
  }

  const blobUrls = new Map();   // attachment id (+thumb) -> blob: URL, fetched once per page
  return {
    catalog: () => req("GET", "/catalog"),
    prefs: () => req("GET", "/prefs"),
    setPrefs: (p) => req("PATCH", "/prefs", p),
    sync: () => req("POST", "/sync"),

    entries: (params) => req("GET", "/entries" + query(params)),
    entry: (id) => req("GET", `/entries/${enc(id)}`),
    saveDraft: (id, draft) => req("PUT", `/entries/${enc(id)}/draft`, { draft }),
    discardDraft: (id) => req("DELETE", `/entries/${enc(id)}/draft`),
    saveReview: (id, review, complete) => req("PUT", `/entries/${enc(id)}/review`, { review, complete }),
    revisions: (id) => req("GET", `/entries/${enc(id)}/revisions`),
    chart: (id) => req("GET", `/entries/${enc(id)}/chart`),

    tags: () => req("GET", "/tags"),
    createTag: (kind, label, category = "Custom") => req("POST", "/tags", { kind, label, category }),
    updateTag: (id, changes) => req("PATCH", `/tags/${enc(id)}`, changes),

    plans: (params) => req("GET", "/plans" + query(params)),
    createPlan: (body) => req("POST", "/plans", body),
    plan: (id) => req("GET", `/plans/${enc(id)}`),
    revisePlan: (id, plan, reason) => req("POST", `/plans/${enc(id)}/revisions`, { plan, reason }),
    position: (pid) => req("GET", `/positions/${enc(pid)}`),

    notes: (params) => req("GET", "/notes" + query(params)),
    addNote: (body) => req("POST", "/notes", body),
    editNote: (id, body) => req("PATCH", `/notes/${enc(id)}`, { body }),
    deleteNote: (id) => req("DELETE", `/notes/${enc(id)}`),

    sessions: () => req("GET", "/sessions"),
    startSession: (account_id, data) => req("POST", "/sessions", { account_id, data }),
    session: (id) => req("GET", `/sessions/${enc(id)}`),
    updateSession: (id, data) => req("PATCH", `/sessions/${enc(id)}`, { data }),
    finishSession: (id, data) => req("POST", `/sessions/${enc(id)}/finish`, { data }),

    day: (day, account_id) => req("GET", `/days/${enc(day)}` + query({ account_id })),
    saveDay: (day, data) => req("PUT", `/days/${enc(day)}`, { data }),
    calendar: (month, scope) => req("GET", "/calendar" + query({ month, ...scope })),

    templates: (kind, archived = false) => req("GET", "/templates" + query({ kind, archived: archived || null })),
    saveTemplate: (kind, body, id) => (id ? req("PUT", `/templates/${enc(id)}`, { kind, ...body }) : req("POST", "/templates", { kind, ...body })),
    duplicateTemplate: (kind, source) => req("POST", "/templates/duplicate", { kind, source }),
    archiveTemplate: (kind, id, archived) => req("POST", `/templates/${enc(id)}/archive`, { kind, archived }),
    setup: (id) => req("GET", `/setups/${enc(id)}`),
    compareSetups: () => req("GET", "/setups-compare"),

    overview: (scope) => req("GET", "/overview" + query(scope)),
    analysis: (scope) => req("GET", "/analysis" + query(scope)),
    objectives: () => req("GET", "/objectives"),
    createObjective: (body) => req("POST", "/objectives", body),
    updateObjective: (id, body) => req("PATCH", `/objectives/${enc(id)}`, body),
    week: (w) => req("GET", `/weeks/${enc(w)}`),
    saveWeek: (w, data) => req("PUT", `/weeks/${enc(w)}`, { data }),

    importLegacy: (items) => req("POST", "/import-legacy", { items }),

    /** Upload an image (Blob). target: { position_id | entry_id | day | setup_id, phase, source, meta }. */
    async upload(blob, target) {
      const { meta, ...rest } = target;
      const r = await binary("POST", "/attachments" + query({ ...rest, meta: meta ? JSON.stringify(meta) : null }), blob, blob.type || "image/png");
      return r.json();
    },
    async setThumbnail(id, blob) {
      const r = await binary("PUT", `/attachments/${enc(id)}/thumbnail`, blob, "image/jpeg");
      return r.json();
    },
    attachments: (params) => req("GET", "/attachments" + query(params)),
    deleteAttachment: (id) => { blobUrls.delete(id); blobUrls.delete(id + ":t"); return req("DELETE", `/attachments/${enc(id)}`); },
    /** A blob: URL for an attachment (or its thumbnail), fetched with your token. */
    async imageUrl(id, thumb = false) {
      const key = id + (thumb ? ":t" : "");
      if (!blobUrls.has(key)) {
        const p = binary("GET", `/attachments/${enc(id)}${thumb ? "/thumbnail" : ""}`).then(async (r) => URL.createObjectURL(await r.blob()));
        p.catch(() => blobUrls.delete(key));
        blobUrls.set(key, p);
      }
      return blobUrls.get(key);
    },
    /** Download an export file (csv, json or md) through the browser. */
    async download(format, scope) {
      const r = await binary("GET", "/export" + query({ format, ...scope }));
      const name = /filename="?([^";]+)/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? `soba-journal.${format}`;
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
  };
}
