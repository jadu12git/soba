// Pure helpers for Performance Analytics (tested in Node): formatting, filter <-> query, chart
// scales, downsampling, comparison wording and dashboard layouts. Nothing here computes a
// financial metric: every number comes from the server's analytics layer (/v1/analytics).

export { esc, fmtMoney, fmtSignedMoney, fmtR, fmtDuration, cap } from "../journal/model.js";
import { esc, fmtMoney, fmtSignedMoney } from "../journal/model.js";

export const PRESETS = [
  ["today", "Today"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["90d", "Last 90 days"],
  ["month", "Current month"], ["prev_month", "Previous month"], ["all", "All time"], ["custom", "Custom range"],
];

export const SECTIONS = [
  ["overview", "Overview"], ["performance", "Trading performance"], ["risk", "Risk analysis"],
  ["strategy", "Strategy analysis"], ["market", "Market analysis"], ["behavior", "Behavioral analysis"],
  ["learning", "Learning progress"], ["reports", "Reports"],
];

/** Filters the server understands (see soba/analytics/filters.py). Lists are arrays here. */
export const FILTER_KEYS = ["account_id", "period", "preset", "from", "to", "basis", "symbol", "asset_class", "direction",
  "setup_id", "strategy", "session_id", "duration", "outcome", "exit_reason", "review", "mistake", "positive", "condition", "emotion"];
export const TRADE_FILTERS = ["symbol", "asset_class", "direction", "setup_id", "strategy", "session_id", "duration", "outcome",
  "exit_reason", "review", "mistake", "positive", "condition", "emotion"];

export function defaultFilters(prefs = {}) {
  return { period: "current", preset: prefs.default_preset ?? "all", basis: prefs.basis ?? "practice" };
}

/** "challenges", "attempt:<id>", "competitions", "entry:<id>"...: challenge and competition
 *  accounts, kept apart from practice. */
export const isChallengeScope = (s) => s === "challenges" || s === "competitions" || /^(challenge|attempt|contest|entry):/.test(s ?? "");

/** Filter object -> query params (drops empty values; arrays become comma lists). */
export function toQuery(f, accountId) {
  const out = {};
  for (const k of FILTER_KEYS) {
    let v = k === "account_id" ? (f.scope === "everything" ? null : isChallengeScope(f.scope) ? f.scope : accountId) : f[k];
    if (Array.isArray(v)) v = v.filter(Boolean).join(",");
    if (v !== null && v !== undefined && v !== "") out[k] = v;
  }
  if (f.scope === "everything") delete out.period;
  if (out.preset !== "custom") { delete out.from; delete out.to; }
  return out;
}

export function activeTradeFilters(f) {
  return TRADE_FILTERS.filter((k) => (Array.isArray(f[k]) ? f[k].length : f[k]));
}

/** Plain-language description of the active scope, shown above every view. */
export function scopeText(meta) {
  if (!meta) return "";
  const parts = [meta.scope, meta.period?.label, meta.basis_label];
  return parts.filter(Boolean).join(" · ");
}

export function fmtPct(v, digits = 1) {
  if (v === null || v === undefined || v === "") return "—";
  return `${(+v).toFixed(digits)}%`;
}
export function fmtNum(v, digits = 2) {
  if (v === null || v === undefined || v === "") return "—";
  return (+v).toFixed(digits);
}
export const fmtSim = (ms) => (ms == null ? "—" : new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC");
export const fmtPractice = (ms) => (ms == null ? "—" : new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
export const fmtTime = (ms, basis) => (basis === "sim" ? fmtSim(ms) + " (sim)" : fmtPractice(ms));

/** "+$12.00" with a word for screen readers and a symbol, never colour alone. */
export function signedHtml(v) {
  if (v === null || v === undefined || v === "") return '<span class="an-na">—</span>';
  const n = +v;
  const cls = n > 0 ? "pos" : n < 0 ? "neg" : "zero";
  const icon = n > 0 ? "▲" : n < 0 ? "▼" : "■";
  const word = n > 0 ? "gain" : n < 0 ? "loss" : "flat";
  return `<span class="an-v ${cls}"><span aria-hidden="true">${icon}</span> ${esc(fmtSignedMoney(v))}<span class="sr"> (${word})</span></span>`;
}

/** Change between two comparison values: rates in percentage points, others in units. */
export function changeText(row) {
  if (row.abs_change === null || row.abs_change === undefined) return "—";
  const n = +row.abs_change;
  const sign = n > 0 ? "+" : "";
  let main;
  if (row.change_unit === "pp") main = `${sign}${n.toFixed(1)} pp`;
  else if (row.unit === "money") main = (n > 0 ? "+" : "") + fmtMoney(n);
  else main = `${sign}${row.abs_change}`;
  const rel = row.rel_change_pct === null || row.rel_change_pct === undefined ? "" : ` (${+row.rel_change_pct > 0 ? "+" : ""}${row.rel_change_pct}% relative)`;
  return main + rel;
}

export function valueText(v, unit) {
  if (v === null || v === undefined) return "—";
  if (unit === "money") return fmtMoney(v);
  if (unit === "%") return fmtPct(v);
  if (unit === "R") return `${(+v).toFixed(2)}R`;
  return String(v);
}

// ---- charts ---------------------------------------------------------------------------------------
export function extent(values) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo === Infinity) return [0, 1];
  if (lo === hi) { const pad = Math.abs(lo) * 0.05 || 1; return [lo - pad, hi + pad]; }
  return [lo, hi];
}

/** About ``n`` round tick values covering [lo, hi]. */
export function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

export const scale = (d0, d1, r0, r1) => (v) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

/** Keep at most ``limit`` points: first, last, and the min and max of each bucket. */
export function downsample(points, limit = 600, key = "v") {
  if (points.length <= limit) return points;
  const per = Math.max(1, Math.floor((points.length - 2) / Math.max(1, Math.floor((limit - 2) / 2))));
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i += per) {
    const chunk = points.slice(i, Math.min(i + per, points.length - 1));
    let lo = chunk[0], hi = chunk[0];
    for (const p of chunk) { if (+p[key] < +lo[key]) lo = p; if (+p[key] > +hi[key]) hi = p; }
    if (lo === hi) out.push(lo); else out.push(...(lo.t <= hi.t ? [lo, hi] : [hi, lo]));
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Index of the point closest to x (points sorted by x). */
export function nearest(xs, x) {
  let lo = 0, hi = xs.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < x) lo = mid; else hi = mid; }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

/** Zoom the window [a, b] around ``at`` by ``factor`` (<1 = in), clamped to [min, max]. */
export function zoomWindow([a, b], at, factor, [min, max]) {
  let na = at - (at - a) * factor, nb = at + (b - at) * factor;
  const minSpan = (max - min) / 1000 || 1;
  if (nb - na < minSpan) { const c = (na + nb) / 2; na = c - minSpan / 2; nb = c + minSpan / 2; }
  if (na < min) { nb += min - na; na = min; }
  if (nb > max) { na -= nb - max; nb = max; }
  return [Math.max(min, na), Math.min(max, nb)];
}
export function panWindow([a, b], dx, [min, max]) {
  const span = b - a;
  let na = a + dx;
  na = Math.max(min, Math.min(max - span, na));
  return [na, na + span];
}

/** Sentence describing a series for screen readers. */
export function describeSeries(name, points, fmt = (v) => v) {
  if (!points.length) return `${name}: no data.`;
  const vs = points.map((p) => +p.v);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  return `${name}: ${points.length} points, from ${fmt(vs[0])} to ${fmt(vs[vs.length - 1])}; lowest ${fmt(lo)}, highest ${fmt(hi)}.`;
}

// ---- dashboard layouts ------------------------------------------------------------------------------
/** Metric cards. Both layouts read the same server numbers; advanced just shows more of them. */
export const CARDS = {
  net: { label: "Net realized P&L", def: "net_pnl", beginner: true },
  win_rate: { label: "Win rate", def: "win_rate", beginner: true },
  avg_win: { label: "Average win", def: "avg_win", beginner: true },
  avg_loss: { label: "Average loss", def: "avg_loss", beginner: true },
  planned_risk: { label: "Average planned risk", def: "r_multiple", beginner: true },
  drawdown: { label: "Max drawdown", def: "drawdown", beginner: true },
  review_rate: { label: "Review completion", def: "review_rate", beginner: true },
  profit_factor: { label: "Profit factor", def: "profit_factor", beginner: false },
  expectancy: { label: "Expectancy", def: "expectancy", beginner: false },
  payoff: { label: "Payoff ratio", def: "payoff", beginner: false },
  avg_r: { label: "Average R", def: "r_multiple", beginner: false },
  median: { label: "Median trade", def: "median_trade", beginner: false },
  streaks: { label: "Longest streaks", def: "streaks", beginner: false },
  holding: { label: "Average holding", def: "holding", beginner: false },
  costs: { label: "Trading costs", def: "cost_total", beginner: false },
};

export function visibleCards(layout, hidden = []) {
  return Object.keys(CARDS).filter((k) => (layout === "advanced" || CARDS[k].beginner) && !hidden.includes(k));
}

/** Sections in the user's order (unknown names ignored, missing ones appended). */
export function orderedSections(order = []) {
  const ids = SECTIONS.map(([id]) => id);
  const first = order.filter((id) => ids.includes(id));
  return [...first, ...ids.filter((id) => !first.includes(id))].map((id) => SECTIONS.find(([x]) => x === id));
}

export function sampleBadge(sample) {
  if (!sample) return "";
  const cls = { ok: "ok", small: "small", insufficient: "low", none: "low" }[sample.level] ?? "small";
  const icon = sample.level === "ok" ? "n" : "⚠";
  return `<span class="an-sample ${cls}" title="${esc(sample.text)}"><span aria-hidden="true">${icon}</span> ${sample.n}<span class="sr"> trades. ${esc(sample.text)}</span></span>`;
}

/** Color for a heat-map cell value v in [-m, m] (green up, red down), with lightness steps. */
export function heatColor(v, m) {
  if (!m || v === 0 || v === null || v === undefined) return "#1b1f27";
  const a = Math.min(1, Math.abs(v) / m);
  return v > 0 ? `rgba(76,175,143,${(0.15 + a * 0.65).toFixed(2)})` : `rgba(239,107,103,${(0.15 + a * 0.65).toFixed(2)})`;
}

/** Axis label for a time tick: finer as you zoom in (simulated times are shown in UTC). */
export function timeTick(t, [a, b], utc = false) {
  const span = b - a, tz = utc ? { timeZone: "UTC" } : {};
  const d = new Date(t);
  if (span < 15 * 60_000) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, ...tz });
  if (span < 2 * 86_400_000) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false, ...tz });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...tz });
}
