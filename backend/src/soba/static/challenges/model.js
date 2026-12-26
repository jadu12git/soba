// Pure helpers for Trading Challenges: labels, catalog filters, event texts, the builder's
// settings and equivalents, and the step paths of the threshold chart. No DOM and no network, so
// all of it is tested in Node (tests/js/challenges.test.mjs).
//
// Nothing here decides a rule. Every threshold, remaining amount, state and result shown on
// screen was calculated by the server; this file only words and arranges them.

import { esc, fmtMoney, fmtSignedMoney } from "../journal/model.js";

export { esc, fmtMoney, fmtSignedMoney };

export const SECTIONS = [
  ["discover", "Discover"], ["mine", "My Challenges"], ["custom", "Custom Challenges"],
  ["history", "History"], ["achievements", "Achievements"],
];

/** Attempt status -> what to show. Every status has a symbol and a word, never only a colour. */
export const STATUS = {
  created: { label: "Being prepared", icon: "◌", tone: "info" },
  ready: { label: "Ready to begin", icon: "○", tone: "info" },
  active: { label: "Active", icon: "●", tone: "good" },
  suspended: { label: "Paused", icon: "⏸", tone: "info" },
  phase_completed: { label: "Phase completed", icon: "✓", tone: "good" },
  awaiting_next_phase: { label: "Phase completed, next phase waiting", icon: "✓", tone: "good" },
  passed: { label: "Passed", icon: "✓", tone: "good" },
  failed: { label: "Failed", icon: "✕", tone: "bad" },
  expired: { label: "Expired", icon: "⌛", tone: "info" },
  withdrawn: { label: "Withdrawn", icon: "↩", tone: "info" },
  archived: { label: "Archived", icon: "▢", tone: "info" },
};
export const statusOf = (s) => STATUS[s] ?? { label: String(s ?? "Unknown"), icon: "?", tone: "info" };
export const OPEN = ["created", "ready", "active", "suspended", "phase_completed", "awaiting_next_phase"];
export const isOpen = (a) => OPEN.includes(a?.status);

/** State of an account limit. */
export const LIMIT_STATE = {
  ok: { label: "Normal", icon: "●", tone: "good" },
  approaching: { label: "Approaching", icon: "▲", tone: "warn" },
  breached: { label: "Breached", icon: "✕", tone: "bad" },
  unavailable: { label: "Unavailable", icon: "–", tone: "info" },
};

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Whole dollars without decimals ("$5,000"), anything else with cents. */
export function usd(v) {
  if (v === null || v === undefined || v === "") return "—";
  const s = fmtMoney(v);
  return s.endsWith(".00") ? s.slice(0, -3) : s;
}
export const simDate = (ms) => (ms === null || ms === undefined ? "—" : new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC (sim)");
export const simClock = (ms) => (ms === null || ms === undefined ? "—" : new Date(ms).toISOString().slice(11, 16));
export const realDate = (ms) => (ms === null || ms === undefined ? "—" : new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));

export function duration(ms) {
  if (ms === null || ms === undefined || ms < 0) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1 && ms > 0) return "under 1 min";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return plural(Math.round(h / 24), "day");
}
export const estimate = (min) => (min < 90 ? `about ${min} min` : `about ${Math.round(min / 30) / 2} h`);

/** The persistent indicator: "Challenge Account — The $100K Evaluation — Phase 1". */
export function accountTitle(a) {
  return `Challenge Account — ${a.name}${a.phases > 1 ? ` — Phase ${a.phase}` : ""}`;
}

/** What the main button does for an attempt in this status, or null. */
export function primaryAction(a) {
  switch (a.status) {
    case "ready": return { act: "begin", label: "Begin" };
    case "active": return { act: "open", label: "Continue Challenge" };
    case "suspended": return { act: "resume", label: "Resume" };
    case "awaiting_next_phase": return { act: "next", label: `Set up phase ${a.phase + 1}` };
    case "created": case "phase_completed": return null;
    default: return { act: "report", label: "View report" };
  }
}

// ------------------------------------------------------------------------------------- catalog
export const SIZE_BANDS = [["small", "Up to $10,000", 0, 10_000], ["medium", "$10,001 to $50,000", 10_001, 50_000], ["large", "Over $50,000", 50_001, Infinity]];
export const TIME_BANDS = [["short", "Up to 45 min", 0, 45], ["medium", "46 to 90 min", 46, 90], ["long", "Over 90 min", 91, Infinity]];
export const COMPLETION = { not_started: "Not started", in_progress: "In progress", attempted: "Attempted", passed: "Passed" };
export const emptyFilters = () => ({ q: "", category: "", difficulty: "", size: "", time: "", environment: "", skill: "", state: "" });

const inBand = (bands, id, v) => { const b = bands.find((x) => x[0] === id); return !b || (v >= b[2] && v <= b[3]); };

export function filterCatalog(list, f) {
  const words = (f.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((c) => {
    if (f.category && c.category !== f.category) return false;
    if (f.difficulty && c.difficulty !== f.difficulty) return false;
    if (!inBand(SIZE_BANDS, f.size, +c.balance)) return false;
    if (!inBand(TIME_BANDS, f.time, c.est_minutes)) return false;
    if (f.environment && !c.environments.includes(f.environment)) return false;
    if (f.skill && !c.skills.includes(f.skill)) return false;
    if (f.state && (c.history?.state ?? "not_started") !== f.state) return false;
    const text = [c.name, c.summary, c.category_name, c.difficulty, c.learning_objective, ...c.instruments, ...c.major_rules].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const LEVEL = { beginner: 0, intermediate: 1, advanced: 2 };
/**
 * Up to `n` suggestions by a rule anyone can check: challenges you haven't passed and that aren't
 * running, easiest first, one per category while that's possible. Never based on profit.
 */
export function recommend(list, n = 3) {
  const todo = list.filter((c) => !["passed", "in_progress"].includes(c.history?.state)).sort((a, b) => LEVEL[a.difficulty] - LEVEL[b.difficulty] || a.est_minutes - b.est_minutes);
  const out = [];
  for (const c of todo) if (out.length < n && !out.some((x) => x.category === c.category)) out.push(c);
  for (const c of todo) if (out.length < n && !out.includes(c)) out.push(c);
  return out.map((c) => ({
    ...c, why: c.history?.state === "attempted" ? "You've tried this one and haven't passed it yet." : `A ${c.difficulty} challenge you haven't tried in ${c.category_name}.`,
  }));
}

// ----------------------------------------------------------------------------------- live state
/** The live block to show: the newer of what the account channel sent and the last snapshot. */
export function liveOf(view, account) {
  const pushed = account?.challenge;
  if (pushed && pushed.attempt_id === view?.id && pushed.phase === view.phase && pushed.sim >= (view.live?.sim ?? 0)) return pushed;
  return view?.live ?? null;
}

/** One line about where the account stands. Used by the indicator bar and screen readers. */
export function liveSummary(view, live, { connected = true } = {}) {
  if (!isOpen(view)) return { tone: statusOf(view.status).tone, icon: statusOf(view.status).icon, text: `${statusOf(view.status).label}${view.reason ? `: ${view.reason}` : ""}` };
  if (!connected) return { tone: "warn", icon: "!", text: "Connection interrupted. These numbers may be out of date; the server keeps enforcing the rules." };
  if (view.recovering) return { tone: "info", icon: "◌", text: "Restoring this challenge after a server restart" };
  if (view.status !== "active") return { tone: statusOf(view.status).tone, icon: statusOf(view.status).icon, text: statusOf(view.status).label };
  if (!live) return { tone: "info", icon: "–", text: "Live values unavailable" };
  if (live.status === "review") return { tone: "good", icon: "✓", text: "Trading part done. Finish the remaining steps to complete the phase." };
  if (live.restricted === "lock") return { tone: "warn", icon: "■", text: "Trading is locked until the next simulated session" };
  if (live.restricted === "restrict") return { tone: "warn", icon: "■", text: "No new risk until the next simulated session" };
  const f = live.floors.find((x) => x.id === live.closest);
  if (!f) return { tone: "good", icon: "●", text: "Active" };
  const st = LIMIT_STATE[f.state];
  return { tone: st.tone, icon: st.icon, text: `${f.state === "ok" ? "Active" : `${st.label} a limit`}. ${usd(f.remaining)} left before ${f.measure} reaches ${usd(f.threshold)}` };
}

/** Simulated time left in the session and in the phase, as plain text. */
export function timeLeft(live, speed) {
  const s = Math.max(0, live.session_end - live.sim);
  const real = speed > 0 ? s / speed : null;
  return {
    session: `Session ${live.session} of up to ${live.max_days}`,
    left: `${duration(s)} of simulated time left in this session${real !== null ? ` (${duration(real)} at ${speed}x)` : ""}`,
    pct: Math.round(Math.max(0, Math.min(100, (100 * (live.sim - live.session_start)) / (live.session_end - live.session_start)))),
  };
}

export const ruleTitle = (detail, phase, id) =>
  detail?.phase_list?.[phase - 1]?.rules.find((r) => r.id === id)?.title ?? id;

// ------------------------------------------------------------------------------------ messages
/**
 * A toast for a challenge event, or null. `always` marks the ones no preference can hide: a rule
 * that broke, and the end of a phase.
 */
export function eventNotice(ev, prefs = {}) {
  const d = ev.data ?? {};
  const on = (k) => prefs[k] !== false;
  switch (ev.type) {
    case "challenge.breach":
      return { level: "warn", always: true, key: `breach:${d.rule_id}:${ev.seq}`, text: `Rule broken: ${d.title}. ${d.message ?? `${d.measure === "balance" ? "Balance" : "Equity"} was ${usd(d.observed)} and the threshold is ${usd(d.threshold)}.`}` };
    case "challenge.phase_finished":
      return { level: d.outcome === "passed" ? "info" : "warn", always: true, key: `end:${d.phase}`, text: `Phase ${d.phase} ended: ${d.outcome}. ${d.message ?? ""}`.trim() };
    case "challenge.restricted":
      return { level: "warn", always: true, key: `restricted:${ev.seq}`, text: `${d.title}: ${d.message ?? (d.lock ? "trading is locked until the next session." : "no new risk until the next session.")}` };
    case "challenge.trading_complete":
      return { level: "info", always: true, key: "trading_complete", text: d.message };
    case "challenge.warning":
      return on("approaching") ? { level: "warn", key: `warning:${d.rule_id}`, text: d.message } : null;
    case "challenge.threshold_raised":
      return on("thresholds") ? { level: "info", key: `raised:${d.rule_id}`, text: `${d.title}: the threshold rose to ${usd(d.threshold)}${d.capped ? ", its highest possible level" : ""}.` } : null;
    case "challenge.objective":
      return on("objectives") ? { level: "info", key: `objective:${d.objective_id}`, text: `Objective reached: ${d.title}.` } : null;
    case "challenge.session_ended":
      return on("sessions") ? { level: "info", key: `session:${d.n}`, text: `Simulated session ${(d.n ?? 0) + 1} ended. You can write its review in Trading Challenges.` } : null;
    case "challenge.unlocked":
      return on("sessions") ? { level: "info", key: "unlocked", text: "A new simulated session started: you can open positions again." } : null;
    default: return null;
  }
}

/** Says yes once per key within `ms`, so a burst of the same news is one message. */
export function createDeduper(ms = 15_000, now = Date.now) {
  const seen = new Map();
  return (key) => {
    const t = now();
    for (const [k, at] of seen) if (t - at > ms) seen.delete(k);
    if (seen.has(key)) return false;
    seen.set(key, t);
    return true;
  };
}

const ORDER_WORDS = { submitted: "submitted", pending: "working", filled: "filled", partially_filled: "partly filled", cancelled: "cancelled", rejected: "rejected", expired: "expired", triggered: "triggered" };

/** One line of the timeline: { icon, tone, title, detail, symbol } or null to leave it out. */
export function timelineRow(ev) {
  const d = ev.data ?? {}, t = ev.type;
  const row = (icon, title, detail = "", tone = "info") => ({ icon, title, detail, tone, symbol: d.symbol ?? null });
  if (t === "order") {
    if (!["pending", "filled", "partially_filled", "cancelled", "rejected", "expired", "triggered"].includes(d.to)) return null;
    const bad = d.to === "rejected";
    return row(bad ? "✕" : "▸", `Order ${ORDER_WORDS[d.to]}: ${d.side} ${d.quantity} ${d.symbol}`, [d.type?.replace("_", " "), d.role !== "entry" ? d.role?.replace("_", " ") : "", d.fill_price ? `at ${d.fill_price}` : "", d.reason ? String(d.reason).replaceAll("_", " ") : ""].filter(Boolean).join(", "), bad ? "warn" : "info");
  }
  switch (t) {
    case "execution": return row("⇄", `Executed: ${d.side} ${d.quantity} ${d.symbol} at ${d.price}`, `commission ${usd(d.commission)}${+d.realized_pnl ? `, realized ${fmtSignedMoney(d.realized_pnl)}` : ""}`);
    case "position.opened": return row("＋", `Position opened: ${d.direction} ${d.quantity} ${d.symbol}`, `average entry ${d.avg_entry_price}`);
    case "position.closed": return row("－", `Position closed: ${d.symbol ?? ""}`);
    case "position.increased": case "position.reduced": case "position.updated": case "position.modified": return row("±", `Position changed: ${d.symbol ?? ""}`, d.quantity ? `now ${d.quantity}` : "");
    case "trade.closed": return row("Σ", `Trade closed: ${d.symbol} ${fmtSignedMoney(d.net_pnl)}`, "net of costs");
    case "order.modified": return row("✎", `Order changed${d.symbol ? `: ${d.symbol}` : ""}`);
    case "liquidation": return row("!", "Positions closed by the margin policy", "", "bad");
    case "challenge.ready": return row("○", "Challenge initialized", `${d.name}, starting balance ${usd(d.balance)}`);
    case "challenge.started": return row("▶", `Phase ${d.phase} started`);
    case "challenge.suspended": return row("⏸", "Paused", d.reason ? String(d.reason).replaceAll("_", " ") : "");
    case "challenge.resumed": return row("▶", "Resumed");
    case "challenge.speed": return row("»", `Speed set to ${d.speed}x`);
    case "challenge.session_started": return row("☀", `Simulated session ${(d.n ?? 0) + 1} started`, `balance ${usd(d.balance)}`);
    case "challenge.session_ended": return row("☾", `Simulated session ${(d.n ?? 0) + 1} ended`, d.net !== undefined ? `net ${fmtSignedMoney(d.net)}` : "");
    case "challenge.session_reviewed": return row("✎", `Session ${d.session} reviewed`);
    case "challenge.threshold_raised": return row("↑", `Threshold rose: ${d.title}`, `${usd(d.from)} to ${usd(d.threshold)} after ${d.reference_name} reached ${usd(d.reference)}`);
    case "challenge.warning": return row("▲", `Risk warning: ${d.title}`, d.message, "warn");
    case "challenge.order_refused": return row("✕", "Order refused by a challenge rule", d.message ?? d.title ?? "", "warn");
    case "challenge.order_flagged": return row("▲", "Order recorded against a rule", d.message ?? d.title ?? "", "warn");
    case "challenge.breach": return row("✕", `Rule broken: ${d.title}`, d.message ?? `${d.measure} ${usd(d.observed)}, threshold ${usd(d.threshold)}, ${usd(d.beyond)} beyond it`, "bad");
    case "challenge.restricted": return row("■", d.lock ? "Trading locked for the session" : "New risk blocked for the session", d.message ?? d.title, "warn");
    case "challenge.unlocked": return row("□", "Restriction lifted", d.reason ?? "");
    case "challenge.liquidation_started": return row("!", "Closing all positions", `equity ${usd(d.equity)}`, "bad");
    case "challenge.liquidation_completed": return row("!", "Positions closed", `equity ${usd(d.equity_before)} before, ${usd(d.equity_after)} after the fills`, "bad");
    case "challenge.objective": return row("✓", `Objective reached: ${d.title}`, d.value ?? "", "good");
    case "challenge.calculation": return row("＝", `Calculation ${d.n}: ${d.correct ? "correct" : "not correct"}`, "", d.correct ? "good" : "info");
    case "challenge.trading_complete": return row("✓", "Trading part completed", d.message ?? "", "good");
    case "challenge.phase_finished": return row(d.outcome === "passed" ? "✓" : "■", `Phase ${d.phase} ${d.outcome}`, d.message ?? "", d.outcome === "passed" ? "good" : d.outcome === "failed" ? "bad" : "info");
    default: return t.startsWith("challenge.") ? row("·", t.slice(10).replaceAll("_", " ")) : null;
  }
}

// ------------------------------------------------------------------------------------- builder
export const STEPS = ["General", "Account", "Market", "Risk limits", "Objectives", "Trading rules", "Time and sessions", "Review"];

export const getPath = (o, path) => path.split(".").reduce((x, k) => x?.[k], o);
/** A copy of `o` with one value set (undefined or null removes the key). */
export function setPath(o, path, value) {
  const [k, ...rest] = path.split(".");
  const out = { ...(o ?? {}) };
  if (rest.length) out[k] = setPath(out[k], rest.join("."), value);
  else if (value === undefined || value === null) delete out[k];
  else out[k] = value;
  return out;
}

/** Which step holds the field a validation error is about. */
export function stepOf(path) {
  const p = String(path ?? "");
  if (/^(account|risk\.max_quantity|risk\.max_leverage|risk\.max_margin_pct)/.test(p)) return 1;
  if (/^market/.test(p)) return 2;
  if (/^(risk|phases\.\d+\.rules\.(daily|static|trailing|eod|risk|max_open|require_stop|max_position|max_expos))/.test(p)) return 3;
  if (/^(objectives|extra_phases|phases\.\d+\.objectives|scoring)/.test(p)) return 4;
  if (/^(trading|phases\.\d+\.rules)/.test(p)) return 5;
  if (/^(max_days|session_start_hour|speeds|suspend|offline|phases)/.test(p)) return 6;
  return 0;
}

const cents = (v) => { const m = /^\s*(\d+)(?:\.(\d{1,4}))?\s*$/.exec(String(v ?? "").replaceAll(",", "")); return m ? BigInt(m[1]) * 10_000n + BigInt((m[2] ?? "").padEnd(4, "0")) : null; };
/**
 * The other way to say a limit: 2% of $25,000 is "$500"; $500 of $25,000 is "2%". Exact integer
 * arithmetic, rounded half-even to cents like the server (which decides the real amount).
 */
export function equivalent(amount, balance) {
  const v = cents(amount?.value), b = cents(balance);
  if (v === null || b === null || v === 0n || b === 0n) return "";
  if (amount.unit === "pct") {
    const num = b * v, den = 100_000_000n;     // in cents
    let q = num / den; const r = num % den;
    if (r * 2n > den || (r * 2n === den && q % 2n === 1n)) q += 1n;
    return usd(`${q / 100n}.${String(q % 100n).padStart(2, "0")}`);
  }
  const pct = Number((v * 1_000_000n) / b) / 10_000;
  return `${+pct.toFixed(2)}%`;
}

/** A readable equity story for the threshold preview, in money, from the starting balance. */
export function previewPaths(balance) {
  const b = +balance || 0;
  const at = (...xs) => xs.map((x) => (x === "session" ? x : (b * (1 + x / 100)).toFixed(2)));
  return {
    rise: { label: "Rise, then give it back", path: at(0, 1, 2, 3, 4, 3, 2, 1, 0) },
    sessions: { label: "Three sessions of steady gains", path: at(0, 1, 2, "session", 2, 1.5, 3, "session", 3, 4, 3.5) },
    fall: { label: "A losing stretch", path: at(0, -0.5, -1, -1.5, "session", -1.5, -2, -3, -4, -5) },
    swing: { label: "Up and down inside one session", path: at(0, 2, -1, 3, 0, 4, 1, 2) },
  };
}

// --------------------------------------------------------------------------------------- chart
/** SVG path of a step function: the value holds until the next point, then jumps. */
export function stepPath(points, X, Y) {
  let d = "", y = null;
  for (const p of points) {
    if (p.v === null || p.v === undefined) { y = null; continue; }
    const px = X(p.t).toFixed(1), py = Y(+p.v).toFixed(1);
    d += y === null ? `M${px},${py}` : `H${px}${py === y ? "" : `V${py}`}`;
    y = py;
  }
  return d;
}
export const linePath = (points, X, Y) => points.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(+p.v).toFixed(1)}`).join("");

/** Push labels apart so they don't overlap: [{y,...}] sorted, at least `gap` between them. */
export function spread(labels, gap, lo, hi) {
  const out = labels.map((l) => ({ ...l, at: Math.max(lo, Math.min(hi, l.y)) })).sort((a, b) => a.at - b.at);
  for (let i = 1; i < out.length; i++) if (out[i].at - out[i - 1].at < gap) out[i].at = out[i - 1].at + gap;
  const over = out.length ? out[out.length - 1].at - hi : 0;
  if (over > 0) for (let i = out.length - 1; i >= 0; i--) out[i].at = Math.min(out[i].at, i === out.length - 1 ? hi : out[i + 1].at - gap);
  return out;
}

/** Text of the threshold chart for people who don't use the picture. */
export function describeEquity(data) {
  const p = data.points;
  if (!p?.length) return "No equity has been recorded yet.";
  const last = p[p.length - 1];
  const lows = p.map((x) => +x.low), highs = p.map((x) => +x.high);
  return `Equity started at ${usd(p[0].equity)}, was as high as ${usd(Math.max(...highs))} and as low as ${usd(Math.min(...lows))}, and is ${usd(last.equity)} at the end. ` +
    data.rules.map((r) => `${r.title}: threshold ${usd(p[0].floors[r.id])} at the start, ${usd(last.floors[r.id])} at the end.`).join(" ") +
    (data.breaches.length ? ` Broken: ${data.breaches.map((b) => `${b.title} at ${usd(b.equity)}`).join(", ")}.` : " No limit was broken.");
}

/** Candles, fills and equity known at a moment of a finished phase (never anything later). */
export function replayAt({ candles, tfSec, fills, points }, t) {
  const last = [...points].reverse().find((p) => p.t <= t) ?? points[0] ?? null;
  return {
    candles: candles.filter((c) => (c.time + tfSec) * 1000 <= t),
    fills: fills.filter((f) => f.sim_t <= t),
    point: last,
  };
}

/** Fills of one candle and side as one marker: a large order can fill at several prices. */
export function groupFills(fills, slotMs) {
  const out = new Map();
  for (const f of fills) {
    const slot = Math.floor(f.sim_t / slotMs) * slotMs, k = `${slot}:${f.side}:${f.entry}`;
    const g = out.get(k) ?? { slot, side: f.side, entry: f.entry, quantity: 0, fills: 0 };
    g.quantity += +f.quantity; g.fills += 1;
    out.set(k, g);
  }
  return [...out.values()].map((g) => ({ ...g, quantity: String(+g.quantity.toFixed(6)) }));
}

/** An average price has many decimals; show at most five. */
export const shortPrice = (v) => (v === null || v === undefined || v === "" ? "—" : String(+(+v).toFixed(5)));

/** Journal and Analytics scope options for challenge attempts. */
export function scopeOptions(attempts) {
  return attempts.map((a) => ({ value: `attempt:${a.id}`, label: `${a.name}, attempt ${a.number}` }));
}
