// AI Coach REST calls (/v1/coach/...), through the trading client's req() with the same guest
// token. No key of the AI provider ever reaches the page: only SOBA's server talks to it.

import { query } from "../journal/model.js";
import { createSseParser } from "./model.js";

const B = "/v1/coach";

export function createCoachApi(client, { fetchImpl = (...a) => fetch(...a) } = {}) {
  const req = async (m, p, b) => { await client.ensureToken(); return client.req(m, B + p, b); };
  const id = encodeURIComponent;
  return {
    overview: () => req("GET", "/overview"),
    utilities: () => req("GET", "/utilities"),
    attachable: () => req("GET", "/attachable"),
    describe: (a) => req("POST", "/attachments/describe", { kind: a.kind, ref: a.ref ?? "", data: a.data ?? {} }),

    conversations: (q = "", archived = false) => req("GET", "/conversations" + query({ q, archived: archived || "" })),
    create: (mode) => req("POST", "/conversations", { mode }),
    conversation: (cid) => req("GET", `/conversations/${id(cid)}`),
    update: (cid, changes) => req("PATCH", `/conversations/${id(cid)}`, changes),
    remove: (cid) => req("DELETE", `/conversations/${id(cid)}`),
    removeAll: () => req("DELETE", "/conversations"),
    send: (cid, body) => req("POST", `/conversations/${id(cid)}/messages`, body),
    retry: (cid, mid, page) => req("POST", `/conversations/${id(cid)}/messages/${id(mid)}/retry`, { page }),
    stop: (rid) => req("POST", `/runs/${id(rid)}/stop`),

    /**
     * Follows a running answer. The server goes on without the page, so a lost connection is
     * simply opened again after the last event seen. Resolves when the answer is finished.
     */
    async follow(rid, run, onEvent, signal) {
      for (let tries = 0; ;) {
        try {
          const r = await fetchImpl(`${B}/runs/${id(rid)}/events?after=${run.n}`, { headers: { Authorization: `Bearer ${client.token}` }, signal });
          if (r.status === 404) return false; // finished long ago: the conversation has the answer
          if (!r.ok) throw new Error(`The answer can't be read (${r.status}).`);
          const parse = createSseParser(), reader = r.body.getReader(), dec = new TextDecoder();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            tries = 0;
            for (const e of parse(dec.decode(value, { stream: true }))) { onEvent(e); if (e.type === "done") return true; }
          }
        } catch (e) {
          if (signal?.aborted) return false;
          if (tries >= 6) throw e;
        }
        await new Promise((ok) => setTimeout(ok, Math.min(8000, 400 * 2 ** tries++)));
      }
    },

    saveMessage: (mid, saved) => req("PUT", `/messages/${id(mid)}/saved`, { saved }),
    feedback: (mid, kind, text = "") => req("PUT", `/messages/${id(mid)}/feedback`, { kind, text }),
    saved: () => req("GET", "/saved"),
    history: () => req("GET", "/history"),
    decide: (card, accept, changes = {}) => req("POST", `/cards/${id(card)}/decision`, { accept, changes }),
    answer: (card, value) => req("POST", `/cards/${id(card)}/answer`, { value }),

    acceptNotice: () => req("POST", "/notice"),
    onboard: (changes) => req("PUT", "/onboarding", { changes }),
    prefs: (changes) => req("PATCH", "/prefs", { changes }),
    consents: (changes) => req("PATCH", "/consents", { changes }),
    memory: () => req("GET", "/memory"),
    addMemory: (category, content) => req("POST", "/memory", { category, content }),
    editMemory: (mid, changes) => req("PATCH", `/memory/${id(mid)}`, { changes }),
    deleteMemory: (mid) => req("DELETE", `/memory/${id(mid)}`),
    clearMemory: () => req("DELETE", "/memory"),

    development: () => req("GET", "/development"),
    plans: () => req("GET", "/plans"),
    addPlan: (plan, primary = null) => req("POST", "/plans", { plan, primary }),
    editPlan: (pid, body) => req("PATCH", `/plans/${id(pid)}`, body),
    review: (kind, ref) => req("POST", "/reviews", { kind, ref }),
    deleteReview: (kind, ref) => req("DELETE", `/reviews/${id(kind)}/${id(ref)}`),
    adminUsage: (days = 30) => req("GET", "/admin/usage" + query({ days })),
  };
}
