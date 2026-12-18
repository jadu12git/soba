// Trading Academy REST calls (/v1/academy/...), through the trading client's req() so they use the
// same guest token. Every grade, XP point and mastery estimate is computed by the server; these
// calls only send what the learner chose.

const A = "/v1/academy";
const enc = encodeURIComponent;
const ref = (r) => r.split("/").map(enc).join("/");

export function createAcademyApi(client) {
  const req = (m, p, b) => client.req(m, A + p, b);
  let curriculum = null;
  const key = () => `ak_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return {
    ensure: () => client.ensureToken(),
    home: () => req("GET", "/home"),
    curriculum(force = false) {
      if (force || !curriculum) {
        curriculum = req("GET", "/curriculum");
        curriculum.catch(() => { curriculum = null; });
      }
      return curriculum;
    },
    invalidate() { curriculum = null; },
    profile: () => req("GET", "/profile"),
    onboard: (body) => req("POST", "/onboarding", body),
    prefs: (body) => req("PATCH", "/prefs", body),
    lesson: (id) => req("GET", `/lessons/${enc(id)}`),
    position: (id, position, block = null) => req("PUT", `/lessons/${enc(id)}/position`, block ? { position, block } : { position }),
    answer: (r, answer, context = "lesson") => req("POST", `/items/${ref(r)}/answer`, { answer, context, client_key: key() }),
    hint: (r) => req("POST", `/items/${ref(r)}/hint`),
    reveal: (r) => req("POST", `/items/${ref(r)}/reveal`),
    reflect: (r, text, checked) => req("POST", `/items/${ref(r)}/reflect`, { text, checked }),
    startExercise: (r, context = "lesson", context_id = null) => req("POST", `/exercises/${ref(r)}/start`, context_id ? { context, context_id } : { context }),
    attempt: (id) => req("GET", `/attempts/${enc(id)}`),
    submitExercise: (id, submission) => req("POST", `/attempts/${enc(id)}/submit`, { submission, client_key: key() }),
    startAssessment: (kind) => req("POST", `/assessments/${enc(kind)}/start`),
    submitAssessment: (id, answers) => req("POST", `/assessments/attempts/${enc(id)}/submit`, { answers }),
    mastery: () => req("GET", "/mastery"),
    xp: () => req("GET", "/xp"),
    achievements: () => req("GET", "/achievements"),
    streak: () => req("GET", "/streak"),
    review: () => req("GET", "/review"),
    recommendations: () => req("GET", "/recommendations"),
    setRecommendation: (id, status) => req("PUT", `/recommendations/${enc(id)}`, { status }),
    bookmarks: () => req("GET", "/bookmarks"),
    bookmark: (kind, r, on) => req("POST", "/bookmarks", { kind, ref: r, on }),
    notes: (lessonId) => req("GET", `/notes${lessonId ? `?lesson_id=${enc(lessonId)}` : ""}`),
    addNote: (body, lesson_id) => req("POST", "/notes", { body, lesson_id }),
    editNote: (id, body) => req("PUT", `/notes/${enc(id)}`, { body }),
    deleteNote: (id) => req("DELETE", `/notes/${enc(id)}`),
    glossary: (q = "") => req("GET", `/glossary${q ? `?q=${enc(q)}` : ""}`),
    context: (k) => req("GET", `/context/${enc(k)}`),
    contexts: () => req("GET", "/contexts"),
    calculate: (name, inputs) => req("POST", `/calculators/${enc(name)}`, inputs),
    labSessions: () => req("GET", "/labs/sessions"),
    labStart: (id) => req("POST", `/labs/${enc(id)}/start`),
    lab: (sid, tf = "1m") => req("GET", `/labs/sessions/${enc(sid)}?tf=${enc(tf)}`),
    labStep: (sid, seconds) => req("POST", `/labs/sessions/${enc(sid)}/step`, { seconds }),
    labOrder: (sid, body) => req("POST", `/labs/sessions/${enc(sid)}/orders`, body),
    labCancel: (sid, oid) => req("DELETE", `/labs/sessions/${enc(sid)}/orders/${enc(oid)}`),
    labProtect: (sid, pid, body) => req("PUT", `/labs/sessions/${enc(sid)}/positions/${enc(pid)}/protection`, body),
    labClose: (sid, pid, quantity) => req("POST", `/labs/sessions/${enc(sid)}/positions/${enc(pid)}/close`, quantity ? { quantity } : {}),
    labTask: (sid, tid) => req("POST", `/labs/sessions/${enc(sid)}/tasks/${enc(tid)}/start`),
    labFinish: (sid) => req("POST", `/labs/sessions/${enc(sid)}/finish`),
    labEnd: (sid) => req("POST", `/labs/sessions/${enc(sid)}/close`),
  };
}
