// Trading Academy: pure helpers (no DOM). Tested in Node (backend/tests/js/academy.test.mjs).
//
// Everything that decides correctness lives on the server. These helpers only format, build
// submissions from what the learner did on screen, and turn chart clicks into candle/price
// coordinates, so a drawing is graded the same at any zoom level or screen size.

import { esc, renderMarkdown } from "../journal/model.js";

export { esc };

export const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "path", label: "Learning path" },
  { id: "courses", label: "Courses" },
  { id: "labs", label: "SOBA Labs" },
  { id: "assessments", label: "Assessments" },
  { id: "mastery", label: "Skill mastery" },
  { id: "review", label: "Review" },
  { id: "achievements", label: "Achievements" },
  { id: "glossary", label: "Glossary" },
];

export const STAGE_LABEL = {
  introduction: "Introduction",
  concept: "Concept",
  visual: "Visual example",
  guided: "Guided example",
  practice: "Practice",
  independent: "Your turn",
  reflection: "Reflection",
  summary: "Summary",
};

export const BANDS = {
  insufficient: { label: "Not enough evidence yet", icon: "…" },
  beginning: { label: "Beginning", icon: "◔" },
  developing: { label: "Developing", icon: "◑" },
  proficient: { label: "Proficient", icon: "◕" },
  strong: { label: "Strong", icon: "●" },
};

export const STATUS = {
  not_started: { label: "Not started", icon: "○" },
  started: { label: "In progress", icon: "◐" },
  completed: { label: "Completed", icon: "✓" },
  planned: { label: "Planned", icon: "◌" },
};

/** Lesson Markdown: the journal's safe subset plus `code`. Content is escaped before any tag. */
export function md(src) {
  return renderMarkdown(src).replace(/`([^`]+?)`/g, "<code>$1</code>");
}

export const pct = (v, digits = 0) => (v == null || Number.isNaN(+v) ? "—" : `${(+v).toFixed(digits)}%`);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Progress through the levels: share of the way from this level's XP to the next one's. */
export function levelProgress(level, xp) {
  const cur = level?.current, next = level?.next;
  if (!cur) return { pct: 0, text: "" };
  if (!next) return { pct: 100, text: `${cur.title} (top level)` };
  const span = Math.max(1, next.min_xp - cur.min_xp);
  const p = Math.max(0, Math.min(100, ((xp - cur.min_xp) / span) * 100));
  return { pct: p, text: `${Math.max(0, next.min_xp - xp)} XP to ${next.title}` };
}

export function statusHtml(s) {
  const x = STATUS[s] ?? { label: s, icon: "?" };
  return `<span class="ac-status ${esc(s)}"><span aria-hidden="true">${x.icon}</span> ${esc(x.label)}</span>`;
}

export function bandHtml(b) {
  const x = BANDS[b] ?? { label: b, icon: "?" };
  return `<span class="ac-band ${esc(b)}"><span aria-hidden="true">${x.icon}</span> ${esc(x.label)}</span>`;
}

// ------------------------------------------------------------------ chart coordinates
/** Index of the candle nearest to `time` (seconds), or -1 when outside the candles. */
export function nearestCandle(candles, time) {
  if (!candles.length || time == null) return -1;
  if (time < candles[0].time || time > candles.at(-1).time) return -1;
  let best = 0;
  for (let i = 1; i < candles.length; i++) {
    if (Math.abs(candles[i].time - time) < Math.abs(candles[best].time - time)) best = i;
  }
  return best;
}

/** Round a price to the instrument's tick and format it with its precision. */
export function roundPrice(price, tick, precision) {
  const t = +tick;
  const n = Math.round(+price / t) * t;
  return n.toFixed(precision);
}

/** A point on a candle (time) at a price, snapped to the candle's high or low when within
 *  `snapFrac` of the candle range ("magnet", like a drawing tool). */
export function snapPoint(candles, time, price, { tick, precision, side = null, snapFrac = 0.35 } = {}) {
  const i = nearestCandle(candles, time);
  if (i < 0) return null;
  const c = candles[i];
  const hi = +c.high, lo = +c.low;
  let p = +price;
  const range = Math.max(hi - lo, +tick);
  if (side === "high" || (!side && Math.abs(p - hi) <= Math.abs(p - lo))) {
    if (Math.abs(p - hi) <= range * snapFrac + +tick) p = hi;
  } else if (Math.abs(p - lo) <= range * snapFrac + +tick) {
    p = lo;
  }
  return { time: c.time, price: roundPrice(p, tick, precision), index: i };
}

/** Toggle a marked point: clicking the same candle again removes it. */
export function togglePoint(points, pt, max = 20) {
  const i = points.findIndex((p) => p.time === pt.time);
  if (i >= 0) return points.filter((_, j) => j !== i);
  return points.length >= max ? points : [...points, pt];
}

/** The two clicks of a zone, ordered low..high. */
export function zoneFrom(a, b, precision) {
  const lo = Math.min(+a, +b), hi = Math.max(+a, +b);
  return { low: lo.toFixed(precision), high: hi.toFixed(precision) };
}

// ------------------------------------------------------------------ submissions
/** The submission for an exercise from the UI state (only what the learner chose). */
export function submission(kind, st) {
  switch (kind) {
    case "candle_ohlc":
      return { open: st.open, high: st.high, low: st.low, close: st.close, direction: st.direction };
    case "trend_classify":
      return { trend: st.trend };
    case "swing_mark":
      return { points: (st.points ?? []).map((p) => ({ time: p.time, price: p.price })) };
    case "zone":
      return { low: st.low, high: st.high };
    case "trendline":
      return { p1: st.p1 && { time: st.p1.time, price: st.p1.price }, p2: st.p2 && { time: st.p2.time, price: st.p2.price } };
    case "breakout_check":
      return { answer: st.answer };
    case "position_size":
      return st.no_trade ? { no_trade: true } : { quantity: String(st.quantity ?? "").trim() };
    case "reward_risk":
    case "trade_stats":
      return { answer: String(st.answer ?? "").trim() };
    default:
      return {};
  }
}

/** Whether the learner gave enough to submit (a gentle check; the server decides). */
export function readyToSubmit(kind, st) {
  const s = submission(kind, st);
  switch (kind) {
    case "candle_ohlc": return ["open", "high", "low", "close", "direction"].every((k) => s[k]);
    case "trend_classify": return !!s.trend;
    case "swing_mark": return s.points.length > 0;
    case "zone": return s.low != null && s.high != null;
    case "trendline": return !!(s.p1 && s.p2);
    case "breakout_check": return !!s.answer;
    case "position_size": return !!(s.no_trade || s.quantity);
    default: return s.answer !== "";
  }
}

/** A question answer from form state. */
export function questionAnswer(q, st) {
  switch (q.type) {
    case "single": return st.choice ?? null;
    case "multi": return [...(st.choices ?? [])];
    case "truefalse": return st.value == null ? null : st.value === true || st.value === "true";
    case "numeric": return String(st.value ?? "").trim();
    case "ordering": return [...(st.order ?? q.items.map((i) => i.id))];
    case "matching": return { ...(st.pairs ?? {}) };
    default: return null;
  }
}

export function answerReady(q, a) {
  if (a == null) return false;
  if (q.type === "multi") return a.length > 0;
  if (q.type === "numeric") return a !== "";
  if (q.type === "matching") return q.left.every((l) => a[l.id]);
  return true;
}

/** Move an item of a list up (-1) or down (+1); used by ordering questions (keyboard friendly). */
export function move(list, i, dir) {
  const j = i + dir;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// ------------------------------------------------------------------ calculators
export const CALCULATORS = {
  position_size: { title: "Position size", fields: [["symbol", "Instrument", "symbol"], ["side", "Side", "side"], ["equity", "Account equity (USD)"], ["risk_pct", "Risk per trade (%)"], ["entry", "Entry price"], ["stop", "Stop price"], ["spread", "Spread (optional)"]] },
  planned_risk: { title: "Planned risk", fields: [["symbol", "Instrument", "symbol"], ["side", "Side", "side"], ["quantity", "Quantity"], ["entry", "Entry price"], ["stop", "Stop price"], ["equity", "Equity (optional)"]] },
  reward_risk: { title: "Reward-to-risk", fields: [["side", "Side", "side"], ["entry", "Entry"], ["stop", "Stop"], ["target", "Target"]] },
  r_multiple: { title: "R-multiple", fields: [["result", "Result (USD)"], ["planned_risk", "Planned risk (USD)"]] },
  margin: { title: "Margin", fields: [["symbol", "Instrument", "symbol"], ["quantity", "Quantity"], ["price", "Price"], ["leverage", "Leverage"]] },
  drawdown_recovery: { title: "Drawdown recovery", fields: [["drawdown_pct", "Drawdown (%)"]] },
  expectancy: { title: "Expectancy", fields: [["win_rate_pct", "Win rate (%)"], ["avg_win", "Average win"], ["avg_loss", "Average loss"]] },
  breakeven_winrate: { title: "Break-even win rate", fields: [["reward_risk", "Reward-to-risk"]] },
  transaction_cost: { title: "Transaction cost", fields: [["symbol", "Instrument", "symbol"], ["quantity", "Quantity"], ["price", "Price"], ["spread", "Spread"]] },
  losing_streak: { title: "Losing streak", fields: [["losses", "Losses in a row"], ["risk_pct", "Risk per trade (%)"]] },
  compounding: { title: "Compounding", fields: [["start", "Start (USD)"], ["return_pct", "Return per period (%)"], ["periods", "Periods"]] },
};

export const LAB_SYMBOLS = ["SBX", "ARCZEN", "KITE", "OREX"];

// ------------------------------------------------------------------ misc
/** Group a glossary by first letter. */
export function byLetter(items) {
  const out = new Map();
  for (const g of items) {
    const k = (g.term[0] ?? "#").toUpperCase();
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(g);
  }
  return out;
}

/** Human text for a reward event from the server. */
export function eventText(e) {
  if (e.type === "xp.awarded") return `+${e.amount} XP · ${e.reason}`;
  if (e.type === "achievement.unlocked") return `Achievement unlocked: ${e.title}`;
  if (e.type === "certificate.issued") return `Certificate issued: ${e.title ?? e.scope}`;
  if (e.type === "lesson.completed") return `Lesson completed: ${e.title ?? e.lesson}`;
  if (e.type === "level.up") return `New level: ${e.title}`;
  if (e.type === "lab.completed") return `Lab completed: ${e.title}`;
  return null;
}

export function fmtSeconds(s) {
  if (s == null) return "—";
  const m = Math.floor(s / 60), r = s % 60;
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m ? `${m} min ${r ? `${r} s` : ""}`.trim() : `${r} s`;
}

/** Seconds in a timeframe code (1m, 5m, 15m, 1h, 4h, 1d). */
export function tfSeconds(code) {
  const m = /^(\d+)([mhd])$/.exec(code ?? "");
  if (!m) return 0;
  return +m[1] * { m: 60, h: 3600, d: 86400 }[m[2]];
}

/** Regroup candles into a longer timeframe (the same prices, like the server's aggregator):
 *  open = first open, high = max, low = min, close = last close, aligned to the period start. */
export function aggregate(candles, seconds, precision = 2) {
  const out = [];
  for (const c of candles) {
    const t = Math.floor(c.time / seconds) * seconds;
    const last = out.at(-1);
    if (last && last.time === t) {
      last.high = Math.max(last.high, +c.high);
      last.low = Math.min(last.low, +c.low);
      last.close = +c.close;
    } else out.push({ time: t, open: +c.open, high: +c.high, low: +c.low, close: +c.close });
  }
  return out.map((c) => ({ time: c.time, open: c.open.toFixed(precision), high: c.high.toFixed(precision), low: c.low.toFixed(precision), close: c.close.toFixed(precision) }));
}
