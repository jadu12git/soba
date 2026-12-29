// Pure helpers for Leaderboards & Competitions: labels, times, the texts of Learning Assist, the
// order of live messages and the settings of a private competition. No DOM and no network, so all
// of it is tested in Node (tests/js/competitions.test.mjs).
//
// Nothing here decides a score, a place, a rating or a time. The server calculated every number
// that is shown; this file only words and arranges them.

import { esc, fmtMoney, fmtSignedMoney } from "../journal/model.js";
import { LIMIT_STATE, createDeduper, duration, plural, realDate, usd } from "../challenges/model.js";

export { esc, fmtMoney, fmtSignedMoney, LIMIT_STATE, createDeduper, duration, plural, realDate, usd };

export const SECTIONS = [
  ["overview", "Overview"], ["boards", "Leaderboards"], ["competitions", "Competitions"], ["ranked", "Ranked Trading"],
  ["seasons", "Seasons"], ["results", "My Results"], ["profile", "Trader Profile"],
];

/** Competition status -> what to show. A symbol and a word, never only a colour. */
export const STATUS = {
  draft: { label: "Draft", icon: "◌", tone: "info" },
  published: { label: "Announced", icon: "○", tone: "info" },
  registration_open: { label: "Registration open", icon: "○", tone: "good" },
  registration_closed: { label: "Registration closed", icon: "■", tone: "info" },
  scheduled: { label: "Starting soon", icon: "◔", tone: "info" },
  starting: { label: "Starting", icon: "◔", tone: "info" },
  active: { label: "Running", icon: "●", tone: "good" },
  paused_by_system: { label: "Paused by SOBA", icon: "⏸", tone: "warn" },
  ended: { label: "Ended, results provisional", icon: "≈", tone: "info" },
  under_review: { label: "Under review", icon: "≈", tone: "info" },
  finalized: { label: "Final results", icon: "✓", tone: "good" },
  canceled: { label: "Canceled", icon: "✕", tone: "info" },
  archived: { label: "Archived", icon: "▢", tone: "info" },
};
export const PART = {
  registered: { label: "Registered", icon: "○", tone: "info" },
  checked_in: { label: "Checked in", icon: "✓", tone: "good" },
  ready: { label: "Ready", icon: "✓", tone: "good" },
  active: { label: "Trading", icon: "●", tone: "good" },
  completed: { label: "Completed", icon: "✓", tone: "good" },
  withdrawn: { label: "Withdrawn", icon: "↩", tone: "info" },
  eliminated: { label: "Eliminated", icon: "✕", tone: "bad" },
  disqualified: { label: "Disqualified", icon: "✕", tone: "bad" },
  under_review: { label: "Under review", icon: "≈", tone: "info" },
  finalized: { label: "Final", icon: "✓", tone: "good" },
  void: { label: "Not counted", icon: "–", tone: "info" },
};
const pick = (table, s) => table[s] ?? { label: String(s ?? "Unknown").replaceAll("_", " "), icon: "?", tone: "info" };
export const statusOf = (s) => pick(STATUS, s);
/** A participation in one word: how it ended, or where it is now. */
export const partOf = (p) => pick(PART, p?.outcome ?? p?.status);

export const UPCOMING = ["published", "registration_open", "registration_closed", "scheduled"];
export const RUNNING = ["starting", "active", "paused_by_system"];
export const DONE = ["finalized", "canceled", "archived"];
export const isRunning = (c) => RUNNING.includes(c?.status);

// ------------------------------------------------------------------------------------- numbers
const missing = (v) => v === null || v === undefined || v === "";
export const score = (v, d = 1) => (missing(v) ? "—" : (+v).toFixed(d));
/** "+0.82%", "-1.20%", "0.00%". The sign is always written, so colour is never needed. */
export function pct(v, { sign = true } = {}) {
  if (missing(v)) return "—";
  const t = (+v).toFixed(2), zero = +t === 0;
  return `${zero ? "0.00" : (sign && +v > 0 ? "+" : "") + t}%`;
}
export function ordinal(n) {
  if (missing(n)) return "—";
  const end = n % 100 >= 10 && n % 100 <= 20 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th";
  return `${n}${end}`;
}
/** Change of place against the reference the server names. null = nothing to compare with. */
export function movement(move) {
  if (missing(move)) return { icon: "·", text: "no earlier place", tone: "" };
  if (move === 0) return { icon: "=", text: "unchanged", tone: "" };
  return move > 0 ? { icon: "▲", text: `up ${plural(move, "place")}`, tone: "up" } : { icon: "▼", text: `down ${plural(-move, "place")}`, tone: "down" };
}
export const signed = (v) => (missing(v) ? "—" : `${+v > 0 ? "+" : ""}${Math.round(+v * 10) / 10}`);

// ---------------------------------------------------------------------------------------- time
/** The server's clock, from the last server_time and this page's steady timer. */
export function createClock(now = () => Date.now()) {
  let offset = 0;
  return { sync(server) { if (Number.isFinite(server)) offset = server - now(); }, now: () => now() + offset };
}
/** Time left in calm words: minutes, and seconds only in the last two minutes. */
export function left(ms) {
  if (ms <= 0) return "a moment";
  const s = Math.ceil(ms / 1000);
  if (s < 120) return `${s} s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  if (s < 172800) { const m = Math.round(s / 60); return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; }
  return plural(Math.round(s / 86400), "day");
}
/** What happens next in a competition: { text, at } or null. */
export function nextMoment(c, now) {
  if (c.mode === "solo") return DONE.includes(c.status) ? null : { text: "Open until", at: c.closes_at, date: true };
  if (c.status === "published") return { text: "Registration opens", at: c.opens_at };
  if (UPCOMING.includes(c.status)) return c.mine?.status === "registered" && now < c.checkin_at ? { text: "Check-in opens", at: c.checkin_at } : { text: "Starts", at: c.starts_at };
  if (c.status === "active") return { text: "Ends", at: c.ends_at };
  return null;
}
export const simSpan = (c) => `${duration(c.duration_ms)} of real time at ${c.speed}x${c.rounds > 1 ? `, in ${c.rounds} rounds` : ""}`;

/** Real milliseconds left for an account in a competition. A round of its own ends at `end_sim`. */
export function timeLeft(row, live, now) {
  if (row.mode !== "solo") return Math.max(0, row.ends_at - now);
  const end = live?.ends_at ?? row.me?.end_sim;
  if (end == null || live?.sim == null) return null;
  return Math.max(0, (end - live.sim) / row.speed);
}

// ------------------------------------------------------------------------------------- catalog
export const emptyFilters = () => ({ q: "", format: "", difficulty: "", instrument: "", phase: "", ranked: "", max_minutes: "", own: "" });
/** The catalog's form as query parameters of GET /catalog. */
export function catalogQuery(f) {
  const out = {};
  for (const k of ["q", "format", "difficulty", "instrument", "phase", "ranked", "max_minutes"]) if (f[k]) out[k] = f[k];
  if (f.own === "registered") out.registered = true;
  if (f.own === "eligible") out.eligible = true;
  return out;
}
export const DURATIONS = [["15", "Up to 15 min"], ["30", "Up to 30 min"], ["60", "Up to 1 h"]];

/** Which button a competition shows, from what the server allows now. */
export function primaryAction(d) {
  const can = d.can ?? {}, me = d.me;
  if (me?.status === "active" && me.account_id) return { act: "enter", label: "Open competition account" };
  if (can.check_in) return { act: "checkin", label: "Check in" };
  if (can.start) return { act: "start", label: d.attempts_used ? "Start another attempt…" : "Start an attempt…" };
  if (can.register) return { act: "register", label: "Register…" };
  return null;
}

/** The published tie-break order as one sentence. */
export const tiesText = (ties) => ties.map((t) => t.replace(/^./, (c) => c.toLowerCase())).join(", then ").replace(/, then otherwise/, "; otherwise").replace(/^./, (c) => c.toUpperCase()) + ".";

/** Everything one must be able to read before confirming, in the order of the dialog. */
export function confirmations(d) {
  const x = d.definition ?? d;
  const list = [];
  const p = (title) => x.policies.find((q) => q.title.toLowerCase().includes(title))?.text;
  list.push(["Account", `${usd(x.balance)} of virtual money, leverage up to 1:${x.leverage}. ${x.account.costs}.`]);
  list.push(["Market", `${x.round_list.map((r) => `${r.name}: ${r.instruments.map((i) => i.symbol).join(", ")}, ${r.environment_text.replace(/\.$/, "")}`).join(". ")}. ${p("market") ?? ""}`]);
  list.push(["Time", `${simSpan(x)}. ${p("clock") ?? ""}`]);
  list.push(["Limits", x.rule_list.length ? x.rule_list.map((r) => r.what).join(" ") : "No loss limit."]);
  list.push(["Score", x.scoring.components.map((c) => `${c.title} ${c.weight}%`).join(", ") + ". " + x.participation.text]);
  list.push(["Ties", tiesText(x.scoring.ties)]);
  return list;
}

// ------------------------------------------------------------------------------- learning assist
const GAIN = {
  return: "It grows with the net result after costs, and stops growing at its published top. Taking more risk than it needs to get there earns nothing extra.",
  drawdown: "It falls with the largest drop from an equity peak, open positions included, and never recovers within a round.",
  consistency: "It compares the time windows you traded in: how many didn't lose, and how evenly the result is spread over them.",
  compliance: "It starts at 100 and only recorded rule breaks lower it. A refused order costs nothing.",
};
/** What each part gave, from the server's own components. */
export function explainScore(components) {
  const used = components.filter((c) => !missing(c.score));
  const sum = used.reduce((a, c) => a + +c.weight, 0) || 1;
  return components.map((c) => {
    const has = !missing(c.score), w = has ? (100 * +c.weight) / sum : 0;
    return { id: c.id, title: c.title, weight: c.weight, score: has ? +c.score : null, points: has ? (+c.score * w) / 100 : null, most: w, text: GAIN[c.id] ?? "" };
  });
}
/** The part with the most points still open, among those that can still be judged. */
export function largestGap(components) {
  const rows = explainScore(components).filter((r) => r.score !== null).map((r) => ({ ...r, open: r.most - r.points }));
  rows.sort((a, b) => b.open - a.open);
  return rows[0]?.open >= 0.05 ? rows[0] : null;
}
/** Return against risk, for one's own numbers. Facts and a definition, never an instruction. */
export function riskText({ return_pct: r, drawdown_pct: d }) {
  if (missing(r) || missing(d)) return "There is nothing to compare yet: no trade has changed the account.";
  const ret = +r, dd = +d;
  if (dd < 0.005) return `Return ${pct(r)} without a measurable fall from a peak so far.`;
  if (ret <= 0) return `Return ${pct(r)}, with a largest fall of ${pct(d, { sign: false })} on the way. The return isn't positive, so there is no return per unit of risk to state.`;
  return `Return ${pct(r)} for a largest fall of ${pct(d, { sign: false })}: ${(ret / dd).toFixed(1)} percent earned for each percent of drawdown.`;
}
/** Two made-up traders under the DEFINITION's own weights, labeled as an example. */
export function riskExample(weights = { return: 40, drawdown: 30 }, { full = 10, zero = 8 } = {}) {
  const part = (ret, dd) => ({ ret, dd, r: Math.max(0, Math.min(100, 50 + (50 * ret) / full)), d: Math.max(0, 100 - (100 * dd) / zero) });
  const sum = (weights.return ?? 0) + (weights.drawdown ?? 0) || 1;
  const total = (p) => (p.r * (weights.return ?? 0) + p.d * (weights.drawdown ?? 0)) / sum;
  const a = part(8, 7.5), b = part(5, 2);
  return { a: { ...a, total: total(a) }, b: { ...b, total: total(b) } };
}
/** Neighbours in a table: up to `n` rows around your own, your row included. */
export function nearby(rows, mine, n = 2) {
  const i = rows.findIndex(mine);
  if (i < 0) return rows.slice(0, 2 * n + 1);
  const from = Math.max(0, Math.min(i - n, rows.length - (2 * n + 1)));
  return rows.slice(from, from + 2 * n + 1);
}

// ------------------------------------------------------------------------------------ messages
export const accountTitle = (c, live) => `${c.ranked ? "Ranked competition" : c.private ? "Private competition" : "Unranked competition"}: ${c.name}${(live?.rounds ?? c.rounds) > 1 ? `, round ${live?.round ?? c.me?.round ?? 1} of ${live?.rounds ?? c.rounds}` : ""}`;

/** One line about where the account stands, for the bar above the chart and screen readers. */
export function liveSummary(row, live, { connected = true } = {}) {
  if (!connected) return { tone: "warn", icon: "!", text: "Connection interrupted. These numbers may be old; your stops and limits stay in force on the server." };
  if (row.status === "paused_by_system") return { tone: "warn", icon: "⏸", text: "Paused by SOBA for everybody. The lost time is added at the end." };
  if (row.me && row.me.status !== "active") { const p = partOf(row.me); return { tone: p.tone, icon: p.icon, text: `${p.label}${row.me.reason ? `. ${row.me.reason}` : ""}` }; }
  if (!live) return { tone: "info", icon: "–", text: "Live values are loading" };
  if (live.restricted === "lock") return { tone: "warn", icon: "■", text: "Trading is locked until the next simulated session" };
  if (live.restricted === "restrict") return { tone: "warn", icon: "■", text: "No new risk until the next simulated session" };
  const f = live.floors?.find((x) => x.id === live.closest);
  if (!f) return { tone: "good", icon: "●", text: "Trading" };
  const st = LIMIT_STATE[f.state];
  return { tone: st.tone, icon: st.icon, text: `${f.state === "ok" ? "Trading" : `${st.label} a limit`}. ${usd(f.remaining)} left before ${f.measure} reaches ${usd(f.threshold)}` };
}

/** Wording of a rule event of the account on screen, or null when it isn't worth a message. */
export function eventNotice(ev) {
  const d = ev.data ?? {};
  switch (ev.type) {
    case "competition.breach": return { level: "warn", always: true, key: `b:${d.rule_id}:${ev.seq}`, text: `Rule broken: ${d.title}. ${d.message ?? `${d.measure === "balance" ? "Balance" : "Equity"} was ${usd(d.observed)}, the threshold is ${usd(d.threshold)}.`}` };
    case "competition.phase_finished": return { level: d.outcome === "passed" || d.outcome === "completed" ? "info" : "warn", always: true, key: `end:${ev.seq}`, text: d.message || "Your round is over." };
    case "competition.restricted": return { level: "warn", always: true, key: `r:${ev.seq}`, text: `${d.title}: ${d.message ?? (d.lock ? "trading is locked until the next session." : "no new risk until the next session.")}` };
    case "competition.unlocked": return { level: "info", key: "unlocked", text: "A new simulated session started: you can open positions again." };
    case "competition.warning": return { level: "warn", key: `w:${d.rule_id}`, text: d.message };
    default: return null;
  }
}
/** Life-cycle events in words, for the timeline on a competition's page. */
export function lifeEvent(e) {
  const d = e.data ?? {};
  const T = {
    published: "Announced", registration_opened: "Registration opened", registered: `Somebody registered (${d.count ?? "?"} so far)`, unregistered: "Somebody left the list",
    checkin_opened: "Check-in opened", checked_in: "A participant checked in", registration_closed: `Registration closed with ${plural(d.participants ?? 0, "checked-in participant")}`,
    scheduled: "The start is fixed", starting: "The market is being prepared", round_started: `Round ${d.round} started`, round_ended: "The round ended", ended: "The trading time ended",
    paused: "Paused by SOBA for everybody", resumed: "Continued from the same moment", extended: `Extended by ${duration(d.by_ms)} for everybody`, provisional_results: "Provisional results",
    under_review: "Results are being reviewed", finalized: "Final results", canceled: `Canceled. ${d.message ?? ""}`.trim(), participant_disqualified: "A participant was disqualified after a review; the places were updated",
  };
  return T[e.type] ?? null;
}

/**
 * Order of live messages. Standings are snapshots, so only a newer `at` replaces what is shown;
 * life-cycle events have gap-free numbers, so a repeated one is ignored and a gap is reported.
 */
export function createLiveTable() {
  const tables = new Map(), seqs = new Map();
  return {
    standings(cid, t) {
      const old = tables.get(cid);
      // A final table is never replaced by a provisional one that arrives late.
      if (old && ((!old.provisional && t.provisional) || (old.provisional === t.provisional && t.at < old.at))) return false;
      tables.set(cid, t);
      return true;
    },
    event(cid, seq) {
      const last = seqs.get(cid);
      if (last !== undefined && seq <= last) return "duplicate";
      seqs.set(cid, seq);
      return last !== undefined && seq > last + 1 ? "gap" : "new";
    },
    seen(cid, seq) { seqs.set(cid, Math.max(seq, seqs.get(cid) ?? 0)); },
    get: (cid) => tables.get(cid) ?? null,
  };
}

// --------------------------------------------------------------------------------- rating curve
/** Points of the rating line with the deviation band: x = match number. */
export function ratingPoints(history) {
  const rows = [...history].sort((a, b) => a.number - b.number);
  if (!rows.length) return [];
  return [{ n: rows[0].number - 1, v: rows[0].before, rd: rows[0].rd }, ...rows.map((r) => ({ n: r.number, v: r.after, rd: r.rd, r }))];
}
/** Shape per division, so a badge is recognizable without its colour. */
export const DIVISION = {
  Bronze: ["◆", "#c98d5e"], Silver: ["◆", "var(--tx2)"], Gold: ["★", "#e6b84c"], Platinum: ["⬟", "var(--good-text)"], Diamond: ["⬢", "#93b8f5"], Master: ["✦", "#c8a4ee"], Grandmaster: ["✹", "var(--accent-text)"],
};
export const divisionMark = (label) => DIVISION[String(label ?? "").split(" ")[0]] ?? ["◇", "var(--tx2)"];

/** Competition accounts to offer as a scope in the journal and the analytics. */
export function scopeOptions(accounts) {
  const seen = new Map();
  for (const a of Object.values(accounts)) if (!seen.has(a.participant_id)) seen.set(a.participant_id, a);
  const rows = [...seen.values()].sort((a, b) => b.starts_at - a.starts_at || b.attempt - a.attempt)
    .map((a) => ({ value: `entry:${a.participant_id}`, label: `${a.name}${a.mode === "solo" ? `, attempt ${a.attempt}` : ""}, ${new Date(a.starts_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` }));
  return rows.length ? [{ value: "competitions", label: "All competition trades" }, ...rows] : [];
}

// ------------------------------------------------------------------------- private competitions
export const newPrivate = (o) => ({ name: "", instruments: [(o.instruments.find((i) => i.symbol === "SPX500") ?? o.instruments[0]).symbol], environment: "mixed", balance: "50000", leverage: 20, sessions: 1, speed: 120, start_in: 15, scoring: "balanced", participants: 10, max_loss: 8, risk_per_trade: 2, require_stop: true });
/** Problems a person can fix before asking the server, which checks everything again. */
export function checkPrivate(c, o) {
  const out = {};
  const n = c.name.trim();
  if (n.length < 3 || n.length > 60) out.name = "Give it a name of 3 to 60 characters.";
  if (!c.instruments.length) out.instruments = "Pick at least one instrument.";
  else if (c.instruments.length > o.max_instruments) out.instruments = `Pick at most ${o.max_instruments} instruments.`;
  for (const [k, l] of [["participants", "The number of participants"], ["max_loss", "The loss limit"], ["risk_per_trade", "The risk per trade"]]) {
    const v = +c[k];
    if (!Number.isFinite(v) || v < o[k][0] || v > o[k][1]) out[k] = `${l} must be between ${o[k][0]} and ${o[k][1]}.`;
  }
  return out;
}
export const cleanCode = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

/** One round's equity in the shape of the challenges' threshold chart. Only a fixed loss limit is
 *  drawn: the moving ones aren't part of the published equity record. */
export function equityData(round, d) {
  const fixed = d.rule_list.filter((r) => r.type === "static_drawdown");
  const start = +round.starting_balance;
  const rules = fixed.map((r) => ({ id: r.id, title: r.title, at: String(start - (r.config.limit.unit === "pct" ? (start * +r.config.limit.value) / 100 : +r.config.limit.value)) }));
  let peak = start;
  return {
    points: round.equity.map((p) => { peak = Math.max(peak, +p.high); return { ...p, peak: String(peak), floors: Object.fromEntries(rules.map((r) => [r.id, r.at])) }; }),
    rules: rules.map(({ id, title }) => ({ id, title })), sessions: [], breaches: [],
  };
}
