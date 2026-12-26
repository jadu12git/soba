// Trading Challenges REST calls (/v1/challenges/...), through the trading client so they use the
// same guest token. The server owns every rule, threshold and result; these calls only say what
// the learner wants to do. Trading itself uses the normal broker routes with the challenge account.

const C = "/v1/challenges";
const enc = encodeURIComponent;
const qs = (o) => {
  const p = Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined && v !== false);
  return p.length ? `?${p.map(([k, v]) => `${k}=${enc(v)}`).join("&")}` : "";
};

export function createChallengesApi(client) {
  const req = (m, p, b) => client.req(m, C + p, b);
  const at = (id, rest = "") => `/attempts/${enc(id)}${rest}`;
  return {
    ensure: () => client.ensureToken(),
    catalog: () => req("GET", "/catalog"),
    detail: (ref) => req("GET", `/catalog/${enc(ref)}`),
    /** `client_key` makes a repeated click (or a retried request) one attempt. */
    start: (d, key, plan) => req("POST", "/attempts", { challenge_id: d.id, version: d.version, accept_rules: true, accept_plan: !!plan, client_key: key }),
    active: async () => (await req("GET", "/attempts/active")).attempts,
    history: (f = {}) => req("GET", `/attempts${qs(f)}`),
    attempt: (id) => req("GET", at(id)),
    begin: (id) => req("POST", at(id, "/begin")),
    suspend: (id) => req("POST", at(id, "/suspend")),
    resume: (id) => req("POST", at(id, "/resume")),
    speed: (id, speed) => req("POST", at(id, "/speed"), { speed }),
    withdraw: (id) => req("POST", at(id, "/withdraw"), { confirm: true }),
    next: (id) => req("POST", at(id, "/next-phase")),
    archive: (id) => req("POST", at(id, "/archive")),
    sessionReview: (id, session, text) => req("POST", at(id, "/session-review"), { session, text }),
    reflection: (id, answers) => req("POST", at(id, "/reflection"), { answers }),
    drill: (id) => req("GET", at(id, "/drill")),
    answerDrill: (id, n, quantity) => req("POST", at(id, "/drill"), { n, quantity }),
    saveReview: (id, data) => req("PUT", at(id, "/review"), data),
    report: (id) => req("GET", at(id, "/report")),
    breaches: async (id) => (await req("GET", at(id, "/breaches"))).breaches,
    equity: (id, n) => req("GET", at(id, `/phases/${n}/equity`)),
    timeline: (id, n, kind = "", after = 0) => req("GET", at(id, `/phases/${n}/timeline${qs({ kind, after: after || "", limit: 300 })}`)),
    trades: async (id, n) => (await req("GET", at(id, `/phases/${n}/trades`))).trades,
    candles: (id, n, symbol, tf) => req("GET", at(id, `/phases/${n}/candles${qs({ symbol, tf })}`)),
    statistics: () => req("GET", "/statistics"),
    achievements: () => req("GET", "/achievements"),
    compare: (ids) => req("GET", `/compare?ids=${enc(ids.join(","))}`),
    builder: (base = "") => req("GET", `/builder${qs({ base })}`),
    validate: (config, path = []) => req("POST", "/validate", { config, path }),
    templates: async (archived = false) => (await req("GET", `/templates${qs({ archived })}`)).templates,
    template: (id) => req("GET", `/templates/${enc(id)}`),
    createTemplate: (config) => req("POST", "/templates", { config }),
    updateTemplate: (id, config) => req("PUT", `/templates/${enc(id)}`, { config }),
    renameTemplate: (id, name) => req("POST", `/templates/${enc(id)}/rename`, { name }),
    duplicateTemplate: (id) => req("POST", `/templates/${enc(id)}/duplicate`),
    archiveTemplate: (id, archived) => req("POST", `/templates/${enc(id)}/archive`, { archived }),
    prefs: () => req("GET", "/prefs"),
    setPrefs: (p) => req("PUT", "/prefs", p),
  };
}
