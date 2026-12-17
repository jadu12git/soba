// Trading journal: pure helpers (no DOM, no network), so Node can test them.
//
// Every money figure shown by the journal comes from the server, which reads the broker's
// records. Nothing here recalculates P&L, risk or R: these functions only format, group and
// describe what the server sent.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const STATUS = {
  not_reviewed: { label: "Needs review", icon: "○" },
  draft: { label: "Draft", icon: "◔" },
  in_progress: { label: "In progress", icon: "◑" },
  reviewed: { label: "Reviewed", icon: "●" },
};
export const statusLabel = (s) => STATUS[s]?.label ?? s;

// Outcome is never shown by colour alone: each has a word and a symbol too.
export const OUTCOME = {
  profit: { label: "Profit", icon: "▲" },
  loss: { label: "Loss", icon: "▼" },
  breakeven: { label: "Break-even", icon: "■" },
};

export const EMOTIONS = ["calm", "focused", "confident", "uncertain", "anxious", "impatient", "frustrated", "excited", "fatigued", "fearful", "other"];
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

export function fmtMoney(v) {
  if (v === null || v === undefined || v === "") return "—";
  const n = +v;
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : ""}$${s}`;
}
export function fmtSignedMoney(v) {
  if (v === null || v === undefined || v === "") return "—";
  return (+v > 0 ? "+" : "") + fmtMoney(v);
}
/** "—" and a reason for unknown values: never 0. */
export function fmtR(v) {
  if (v === null || v === undefined || v === "") return "—";
  return `${+v > 0 ? "+" : ""}${(+v).toFixed(2)}R`;
}
export function fmtDuration(ms) {
  if (ms === null || ms === undefined) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
/** Simulated market time (UTC, it's the market's clock). */
export const fmtSim = (ms) => (ms == null ? "—" : new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC (sim)");
/** Real practice time, in the browser's time zone. */
export const fmtPractice = (ms) => (ms == null ? "—" : new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));

export function outcomeHtml(f) {
  const o = OUTCOME[f?.outcome] ?? OUTCOME.breakeven;
  return `<span class="jr-out ${esc(f?.outcome)}"><span aria-hidden="true">${o.icon}</span> ${esc(fmtSignedMoney(f?.net_pnl))}<span class="sr"> (${o.label})</span></span>`;
}
export function statusHtml(s) {
  const x = STATUS[s] ?? { label: s, icon: "?" };
  return `<span class="jr-status ${esc(s)}"><span aria-hidden="true">${x.icon}</span> ${esc(x.label)}</span>`;
}

// ---- a small, safe Markdown subset ------------------------------------------------------------
// Everything is escaped first, then a few patterns become tags. User text can never become HTML.
export function renderMarkdown(src) {
  const lines = esc(src ?? "").split("\n");
  const out = [];
  let list = null;
  const inline = (t) => t
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<em>$2</em>")
    .replace(/(^|\s)_(?!\s)(.+?)_(?=\s|$)/g, "$1<em>$2</em>");
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { close(); const n = m[1].length + 3; out.push(`<h${n}>${inline(m[2])}</h${n}>`); }
    else if ((m = l.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      if (list !== "ul") { close(); out.push('<ul class="md-check">'); list = "ul"; }
      out.push(`<li><span aria-hidden="true">${m[1].trim() ? "☑" : "☐"}</span> <span class="sr">${m[1].trim() ? "done:" : "to do:"}</span>${inline(m[2])}</li>`);
    } else if ((m = l.match(/^\s*[-*]\s+(.*)$/))) {
      if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = l.match(/^\s*\d+[.)]\s+(.*)$/))) {
      if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (!l.trim()) { close(); }
    else { close(); out.push(`<p>${inline(l)}</p>`); }
  }
  close();
  return out.join("");
}

// ---- query strings ------------------------------------------------------------------------------
export function query(params) {
  const q = Object.entries(params ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length));
  return q.length ? "?" + q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? v.join(",") : v)}`).join("&") : "";
}

// ---- calendar -----------------------------------------------------------------------------------
/** Weeks (Mon-Sun) of a month for the grid: null for days outside the month. */
export function monthGrid(month, days) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;   // Monday first
  const byDay = Object.fromEntries((days ?? []).map((d) => [d.day, d]));
  const cells = [...Array(lead).fill(null)];
  for (let d = 1; d <= n; d++) {
    const key = `${month}-${String(d).padStart(2, "0")}`;
    cells.push(byDay[key] ?? { day: key, trades: 0, reviewed: 0, net_pnl: null, result: null, journal: false });
  }
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
/** Today's practice date in a time zone, as YYYY-MM-DD. */
export function today(tz, now = Date.now()) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch { return new Date(now).toISOString().slice(0, 10); }
}
export function isoWeek(day) {
  const d = new Date(day + "T00:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 3);   // Thursday of this week decides the year
  const y = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

// ---- trade replay -------------------------------------------------------------------------------
// The replay shows a closed trade bar by bar. A bar is only revealed once it has COMPLETELY
// happened at the replay's cursor (bar start + bar length <= cursor), so the bar you see last is
// never one that still had to unfold. Events (fills, stop moves, notes) appear once their
// simulated time is before the cursor.
export function tfMs(tf) {
  const m = /^(\d+)([mhd])$/.exec(tf ?? "");
  if (!m) return 60_000;
  return +m[1] * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]];
}
export function replayFrames(chart) {
  const step = tfMs(chart.tf);
  return (chart.candles ?? []).map((c) => c.t + step);   // cursor after each bar
}
export function visibleAt(chart, cursor) {
  const step = tfMs(chart.tf);
  return {
    candles: (chart.candles ?? []).filter((c) => c.t + step <= cursor),
    markers: (chart.markers ?? []).filter((m) => m.sim_t < cursor),
    protection: (chart.protection ?? []).filter((p) => p.sim_t < cursor),
    notes: (chart.notes ?? []).filter((n) => n.sim_t < cursor),
  };
}
/** Where replay starts: `before` bars before the bar of the entry (never before the data). */
export function replayStart(chart, before = 20) {
  const frames = replayFrames(chart);
  const step = tfMs(chart.tf);
  const entryBar = frames.findIndex((f) => f > chart.opened_sim) ;
  const i = Math.max(0, (entryBar < 0 ? frames.length - 1 : entryBar) - 1 - before);
  return { index: i, cursor: frames[i] ?? (chart.opened_sim - step) };
}
/** Reflection checkpoints: the last frame BEFORE each event, so you see only what was known. */
export function checkpoints(chart) {
  const frames = replayFrames(chart);
  const events = [];
  const first = (chart.markers ?? []).find((m) => m.kind === "entry");
  if (first) events.push({ sim_t: first.sim_t, kind: "entry", prompt: "You entered here. What information supported this entry, and what would have proved it wrong?" });
  for (const p of chart.protection ?? []) {
    if (p.action === "moved" && p.role === "stop_loss") events.push({ sim_t: p.sim_t, kind: "stop_moved", prompt: "At this point you moved your stop loss. What information influenced that decision?" });
    if (p.action === "moved" && p.role === "take_profit") events.push({ sim_t: p.sim_t, kind: "target_moved", prompt: "You changed your target here. Was it part of your plan?" });
  }
  const exits = (chart.markers ?? []).filter((m) => m.kind === "exit");
  exits.forEach((m, i) => events.push({ sim_t: m.sim_t, kind: i === exits.length - 1 ? "exit" : "partial", prompt: i === exits.length - 1 ? "The trade ended here. Did the exit follow your plan?" : "You closed part of the position here. Why then?" }));
  events.sort((a, b) => a.sim_t - b.sim_t);
  return events.map((e) => {
    let idx = -1;
    for (let i = 0; i < frames.length; i++) if (frames[i] <= e.sim_t) idx = i;
    return { ...e, index: Math.max(0, idx), cursor: frames[Math.max(0, idx)] };
  });
}

// ---- drafts -------------------------------------------------------------------------------------
// Review answers are kept in this browser at once (so a refresh, a closed panel or a lost
// connection loses nothing), and sent to the server a moment later.
const DRAFT_KEY = "soba.journalDrafts.v1";
export function loadDrafts(storage = globalThis.localStorage) {
  try { const d = JSON.parse(storage?.getItem(DRAFT_KEY) ?? "{}"); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}
export function saveLocalDraft(key, value, storage = globalThis.localStorage) {
  const all = loadDrafts(storage);
  if (value === null) delete all[key]; else all[key] = { value, at: Date.now() };
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const k of keys.slice(100)) delete all[k];   // keep the 100 newest
  try { storage?.setItem(DRAFT_KEY, JSON.stringify(all)); } catch { /* private mode: memory only */ }
  return all;
}
export const localDraft = (key, storage) => loadDrafts(storage)[key]?.value ?? null;

/** Draft chosen when a review opens: this browser's copy if it's newer than the server's. */
export function pickDraft(server, serverAt, local) {
  if (local && (!server || (local.at ?? 0) > (serverAt ?? 0))) return local.value;
  return server ?? null;
}

// ---- review forms -------------------------------------------------------------------------------
export const QUICK_FIELDS = ["plan_adherence", "emotion_before", "emotion_after", "emotion_intensity", "tag_ids", "lesson"];
/** Only send what the server accepts; empty answers are left out. */
export function cleanReview(r) {
  const out = {};
  for (const [k, v] of Object.entries(r ?? {})) {
    if (v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
    out[k] = k.endsWith("_intensity") || k === "confidence_before" ? +v : v;
  }
  return out;
}
export function reviewProgress(r) {
  const keys = ["plan_adherence", "emotion_before", "lesson", "did_well", "improve", "improvement_action"];
  return keys.filter((k) => r?.[k]).length / keys.length;
}

/** Reflection prompts for the trade at hand (never answered for you). */
export function promptsFor(entry, prompts) {
  const out = [...(prompts?.entry ?? []).slice(0, 2)];
  const f = entry?.facts ?? {};
  if (f.outcome === "loss") out.push(...(prompts?.loss ?? []));
  if ((f.protection ?? []).some((p) => p.action === "moved")) out.push(...(prompts?.management ?? []).slice(0, 2));
  out.push(...(prompts?.exit ?? []).slice(0, 1), ...(prompts?.lesson ?? []).slice(0, 1));
  return [...new Set(out)];
}

/** The guided first-trade explanation, from the trade's own numbers. */
export function firstTradeSteps(f) {
  const long = f.direction === "long";
  const steps = [
    `You ${long ? "bought" : "sold"} ${f.quantity} ${f.symbol} at an average of ${f.entry_price} and ${long ? "sold" : "bought back"} at ${f.exit_price}.`,
    `${long ? "A long gains when the price rises" : "A short gains when the price falls"}: the price difference times the quantity and the contract size gave a gross result of ${fmtSignedMoney(f.gross_pnl)}.`,
    `Costs (commission${+f.financing ? " and financing" : ""}) of ${fmtMoney(f.commission)} were taken off, leaving ${fmtSignedMoney(f.net_pnl)} net.`,
  ];
  if (f.planned_risk) steps.push(`Your stop loss meant you planned to risk ${fmtMoney(f.planned_risk)} (1R). The result was ${fmtR(f.r_multiple)}: the net result divided by that risk.`);
  else steps.push("There was no stop loss, so the trade had no planned risk to compare against (no R-multiple). Deciding where you're wrong before entering is the first habit to build.");
  steps.push("Reviewing a trade separates the decision from the result: a good decision can lose and a poor one can win. Over many trades, good decisions are what you can control.");
  return steps;
}

export const LEARN = {
  r: "R-multiple: the result divided by what you planned to risk (entry to stop loss). +2R means you made twice your planned risk; −1R means you lost what you planned. Costs are included in the result.",
  mfe: "Best point (MFE): the furthest the trade went in your favour while it was open, at the price you could have closed at. It describes what happened; it wasn't knowable at the time.",
  mae: "Worst point (MAE): the furthest the trade went against you while it was open. Comparing it to your stop shows how much room the trade needed.",
  process: "Process checks look at how the trade was planned and managed, not whether it made money. A planned loss can be a well-run trade.",
  loss: "Losses are part of trading: no setup wins every time. Judge the decision (plan, risk, execution) separately from the result, and avoid jumping into another trade to win the money back.",
};

/** A planned-vs-actual cell as text (some cells hold a few related numbers). */
export function cmpValue(v) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v !== "object") return String(v);
  if ("initial" in v || "final" in v) {
    if (!v.initial && !v.final) return "none";
    return v.final && v.final !== v.initial ? `${v.initial ?? "none"} → ${v.final}` : String(v.initial ?? v.final);
  }
  if ("planned_risk" in v) {
    return [v.planned_risk ? `risk ${fmtMoney(v.planned_risk)}` : "risk unknown", `net ${fmtSignedMoney(v.net_pnl)}`, v.r != null ? fmtR(v.r) : null].filter(Boolean).join(" · ");
  }
  return Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(", ");
}
