// AI Coach: pure helpers (no page, no network), tested in Node (tests/js/ai-coach.test.mjs).
//
// Everything the language model wrote is escaped before it becomes HTML (renderMarkdown escapes
// first), so an answer can never bring its own markup, links or scripts into the page.

import { esc, renderMarkdown } from "../journal/model.js";

export { esc };

export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const SECTIONS = [
  ["chat", "AI Chat"], ["reviews", "Trading Reviews"], ["development", "Personal Development"],
  ["plan", "Improvement Plan"], ["history", "Coaching History"], ["saved", "Saved Lessons"],
  ["settings", "Coach Settings"],
];

// ------------------------------------------------------------------------------------- answers
const REF = /\[\[([a-z]+):([^\][]+)\]\]/g;
export const REF_KIND = {
  trade: "Trade", lesson: "Lesson", chart: "Chart", account: "Account", performance: "Performance",
  day: "Practice day", session: "Session", strategy: "Strategy", challenge: "Challenge", attempt: "Challenge attempt",
  post: "Community post", competition: "Competition", result: "Competition result", plan: "Plan",
};

/** A button that opens a record SOBA itself looked up. */
export const refHtml = (r) =>
  `<button type="button" class="co-ref" data-kind="${esc(r.kind)}" data-id="${esc(r.id)}" title="${esc(REF_KIND[r.kind] ?? "Open")}: ${esc(r.label)}">${esc(r.label)}</button>`;

/**
 * An answer as HTML. [[kind:id]] becomes a button only when SOBA listed that record for this
 * message; anything else is dropped. While text still arrives, a half-written [[... is held back.
 */
export function answerHtml(text, refs = [], { partial = false } = {}) {
  const known = new Map(refs.map((r) => [`${r.kind}:${r.id}`, r]));
  const src = partial ? text.replace(/\[\[?[^\]]*$/, "") : text;
  return renderMarkdown(src).replace(REF, (_, kind, id) => {
    const r = known.get(`${kind}:${id.replace(/&amp;/g, "&")}`);
    return r ? refHtml(r) : "";
  });
}
/** The answer as plain text, for copying and for screen readers. */
export function plainText(text, refs = []) {
  const known = new Map(refs.map((r) => [`${r.kind}:${r.id}`, r.label]));
  return text.replace(REF, (_, kind, id) => known.get(`${kind}:${id}`) ?? "").replace(/\*\*/g, "").replace(/^#+\s+/gm, "").replace(/ +([.,;:])/g, "$1");
}

/** Whole sentences of `text` after position `from`: { say, next }. Used to announce an answer. */
export function sentences(text, from = 0) {
  const rest = text.slice(from);
  const m = [...rest.matchAll(/[.!?:](?=\s)|\n/g)].pop();
  if (!m) return { say: "", next: from };
  const end = m.index + m[0].length;
  return { say: plainText(rest.slice(0, end)).trim(), next: from + end };
}

// -------------------------------------------------------------------------------------- stream
/** Server-Sent Events: feed text chunks of any size, get whole events. */
export function createSseParser() {
  let buf = "";
  return (chunk) => {
    buf = (buf + chunk).replace(/\r\n/g, "\n");
    const out = [];
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const data = buf.slice(0, i).split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      buf = buf.slice(i + 2);
      if (data) try { out.push(JSON.parse(data)); } catch { /* a broken event: the finished message is read again anyway */ }
    }
    return out;
  };
}

export const newRun = (id) => ({ id, n: 0, steps: [], text: "", cards: [], message: null, stopping: false });

/** One event of a running answer. Events seen before (after a reconnect) change nothing. */
export function applyEvent(run, e) {
  if (typeof e.n === "number") { if (e.n <= run.n) return run; run.n = e.n; }
  if (e.type === "step") {
    const at = run.steps.findIndex((s) => s.i === e.i);
    if (at >= 0) run.steps[at] = { ...run.steps[at], ...e }; else run.steps.push(e);
  } else if (e.type === "text") run.text += e.text;
  else if (e.type === "card") run.cards.push(e.card);
  else if (e.type === "done") run.message = e.message;
  return run;
}
/** What is happening right now, from the server's real steps. */
export function statusText(run) {
  if (run.stopping) return "Stopping…";
  const s = [...run.steps].reverse().find((x) => x.state === "running");
  if (s) return `${s.label}…`;
  return run.text ? "Writing…" : "Thinking…";
}
export const STEP_STATE = {
  running: ["…", "running"], done: ["✓", "done"], refused: ["⃠", "not allowed"], failed: ["!", "failed"], stopped: ["■", "stopped"],
};

// ------------------------------------------------------------------------------- conversations
const DAY = 86_400_000;
/** Conversations under Today, Yesterday, This week, Earlier (by the reader's own clock). */
export function groupByDay(list, now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime(), groups = [["Today", t0], ["Yesterday", t0 - DAY], ["Last 7 days", t0 - 7 * DAY], ["Earlier", -Infinity]];
  const out = new Map();
  for (const c of list) {
    const g = groups.find(([, from]) => c.updated_at >= from)[0];
    if (!out.has(g)) out.set(g, []);
    out.get(g).push(c);
  }
  return [...out];
}

export function usageText(u) {
  if (!u) return "";
  return u.left_pct <= 0 ? "Today's allowance is used up" : `${u.left_pct}% of today's allowance left`;
}

// ------------------------------------------------------------------------- what a page can share
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const LIMIT = { indicators: 15, drawings: 40, points: 40 };

/**
 * The chart on screen as an attachment: which market, instrument and timeframe, plus the
 * indicators and drawings of this browser. No candles: the server reads those itself.
 *   indicators: [{ name, params, values }], drawings: drawing objects (anchors in seconds)
 *   to: end of a chosen moment in ms (optional)
 */
export function chartData({ market, symbol, tf, indicators = [], drawings = [], to = null }) {
  const data = {
    market, symbol, tf,
    indicators: indicators.slice(0, LIMIT.indicators).map((i) => ({
      name: String(i.name).slice(0, 60),
      settings: Object.fromEntries(Object.entries(i.params ?? {}).filter(([, v]) => v === null || ["string", "number", "boolean"].includes(typeof v)).slice(0, 20)),
      values: Object.fromEntries(Object.entries(i.values ?? {}).map(([k, v]) => [k, num(v)]).slice(0, 10)),
    })),
    drawings: drawings.slice(0, LIMIT.drawings).map((d) => ({
      type: d.type,
      points: d.anchors.slice(0, LIMIT.points).map((a) => ({ t: Math.round(a.t * 1000), price: a.p })),
      text: String(d.settings?.text ?? "").slice(0, 500),
    })),
  };
  if (to) data.to = to;
  return data;
}

// -------------------------------------------------------------------------------- chart notes
export const NOTE_COLOR = "#8ab4ff"; // blue on purpose: your own drawings start out orange or white
export const NOTE_TITLE = {
  swing_high: "Swing high", swing_low: "Swing low", support_zone: "Support zone", resistance_zone: "Resistance zone",
  range: "Range", trendline: "Trend line", breakout: "Breakout", volatility: "Volatility", candle: "Candle", text: "Note",
};
const LINE = new Set(["trendline"]);
const POINT = new Set(["swing_high", "swing_low", "candle", "text"]);
export const noteShape = (type) => (LINE.has(type) ? "line" : POINT.has(type) ? "point" : "box");

/** Proposed notes as normal, editable drawings, clearly named and coloured as the coach's. */
export function notesToDrawings(card, ids, { scope, newId, z = 0, now = Date.now() }) {
  const keep = new Set(ids);
  return card.data.notes.filter((n) => keep.has(n.id)).map((n, i) => {
    const shape = noteShape(n.type), t1 = n.from_t / 1000, p1 = +n.price;
    const text = `Coach: ${n.label}`;
    const base = {
      id: newId(), schema: 1, user: "local", workspace: scope.workspace, market: scope.market, instance: scope.instance, symbol: scope.symbol,
      name: text.slice(0, 80), visible: true, locked: false, z: z + i + 1, group: null, tfs: null, created: now, modified: now,
    };
    if (shape === "line") return { ...base, type: "trendLine", anchors: [{ t: t1, p: p1 }, { t: n.to_t / 1000, p: +n.to_price }], style: { color: NOTE_COLOR, width: 2, dash: "dashed" }, settings: { text } };
    if (shape === "box") return { ...base, type: "rectangle", anchors: [{ t: t1, p: +n.to_price }, { t: n.to_t / 1000, p: p1 }], style: { color: NOTE_COLOR, width: 1, dash: "dashed", fill: true, fillOpacity: 0.12 }, settings: { text, extendRight: false } };
    return { ...base, type: "note", anchors: [{ t: t1, p: p1 }], style: { color: NOTE_COLOR, fontSize: 12 }, settings: { text } };
  });
}
/** Do these notes belong to the chart on screen? Returns null, or what to change. */
export function notesMismatch(card, page) {
  const d = card.data;
  if (d.market !== page.market) return { what: "market", text: "These notes belong to another simulated market." };
  if (d.instance && page.instance && d.instance !== page.instance) return { what: "instance", text: "This market was started again with new prices, so these notes no longer fit." };
  if (d.symbol !== page.symbol || d.timeframe !== page.tf) return { what: "chart", text: `These notes belong to ${d.symbol} on ${d.timeframe}.` };
  return null;
}

// ------------------------------------------------------------------------------------- texts
export const CARD_TITLE = {
  trade_review: "Trade review", chart_notes: "Notes for your chart", plan: "Improvement plan", memory: "Something to remember",
  strategy: "Strategy draft", community: "Draft for the community", exercise: "Practice question",
};
export const CARD_STATUS = { open: "Waiting for you", accepted: "Accepted", dismissed: "Dismissed", answered: "Answered", info: "" };
export const PLAN_STATE = { too_early: ["◔", "Too early to say"], running: ["◑", "In progress"], reached: ["✓", "Target reached"], missed: ["○", "Target not reached yet"] };

export const fmtDate = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
/** A moment of the simulation, in UTC like everywhere in SOBA. */
export const fmtSimTime = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—");
export const duration = (ms) => (ms === null || ms === undefined ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
