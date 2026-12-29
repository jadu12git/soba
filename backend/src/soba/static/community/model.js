// Community, the parts without a page: safe text, dates, facts, notifications, what a chart shares,
// and the unfinished post in this browser. Pure functions, tested in Node.

import { cap, esc, fmtDuration, fmtMoney, fmtR, fmtSim, query, renderMarkdown } from "../journal/model.js";

export { cap, esc, query };
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- text people wrote ---------------------------------------------------------------------------
const URL_RE = /\bhttps:\/\/[^\s<>"'`()[\]]+[^\s<>"'`()[\].,;:!?]/g;
/**
 * Text to HTML. Everything is escaped before anything becomes a tag, so a post can never bring its
 * own HTML. Only https links work; each opens in a new tab and gets no information about this page.
 */
export function richText(src) {
  const urls = [];
  const held = String(src ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(URL_RE, (u) => `\u0002${urls.push(u) - 1}\u0003`);
  return renderMarkdown(held)
    .replace(/(^|[^\w@/])@(\w{3,20})\b/g, (_, a, n) => `${a}<button type="button" class="cm-men" data-name="${n}">@${n}</button>`)
    .replace(/\u0002(\d+)\u0003/g, (_, i) => { const u = esc(urls[+i]); return `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow ugc" title="Opens another website">${u}</a>`; });
}
export const plainText = (src, n = 160) => { const t = String(src ?? "").replace(/[*_#>`]/g, "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

// ---- time ------------------------------------------------------------------------------------------
export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return plural(Math.floor(s / 86400), "day");
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
export const full = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const timeHtml = (ms) => `<time datetime="${new Date(ms).toISOString()}" title="${esc(full(ms))}">${esc(ago(ms))}</time>`;
/** An event happens in real time: my own time first, the organizer's time zone after it. */
export function eventTime(ms, tz, mine = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const f = (zone) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone });
  if (!tz || tz === mine) return `${f(mine)} (your time)`;
  try { return `${f(mine)} (your time), ${f(tz)} in ${tz.split("/").at(-1).replaceAll("_", " ")}`; } catch { return `${f(mine)} (your time)`; }
}
/** The value of a datetime-local field in milliseconds, read as local time. */
export const fmtSimShort = (ms) => fmtSim(ms);
export const localToMs = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : null; };

// ---- records ---------------------------------------------------------------------------------------
export function factText(f) {
  const v = f.value;
  if (v === null || v === undefined || v === "") return "Not recorded";
  if (typeof v === "string" && !/^-?\d+(\.\d+)?$/.test(v)) return v;
  switch (f.format) {
    case "money": return `${fmtMoney(v)} simulated`;
    case "r": return fmtR(v);
    case "pct": case "max_pct": case "drawdown_pct": case "return_pct": return `${(+v).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
    case "date": return full(+v);
    case "sim": return fmtSim(+v);
    case "duration": return fmtDuration(+v);
    case "number": return (+v).toLocaleString("en-US", { maximumFractionDigits: 2 });
    default: return String(v);
  }
}
export const KIND_NAMES = { chart: "Chart", trade: "Simulated trade", strategy: "Strategy", performance: "Practice results", challenge: "Challenge result", competition: "Competition result", achievement: "Academy achievement", image: "Picture" };

// ---- notifications ---------------------------------------------------------------------------------
export function notificationText(n) {
  const who = n.people?.[0]?.name ?? "", more = Math.max(0, (n.count ?? 1) - 1);
  const p = more ? `${who} and ${plural(more, "other")}` : who, d = n.data ?? {}, t = d.title ? `“${d.title}”` : "";
  switch (n.kind) {
    case "follow": return d.request ? `${p} asked to follow you` : d.accepted ? `${p} accepted your follow request` : `${p} ${more ? "follow" : "follows"} you now`;
    case "comment": return { reply: `${p} replied to you in ${t}`, review: `${p} reviewed your idea ${t}` }[d.what] ?? `${p} commented on ${t}`;
    case "mention": return `${p} mentioned you in ${t || "a post"}`;
    case "reaction": return d.what === "accepted" ? `${p} accepted your answer in ${t}` : `${p} found your contribution to ${t || "a discussion"} helpful`;
    case "group": return { request: `${p} would like to join ${t}`, invite: `${p} invited you to ${t}`, approved: `You are a member of ${t} now`, announcement: `New announcement in ${d.group ?? t}` }[d.what] ?? `News from ${t}`;
    case "message": return d.what === "request" ? `${p} would like to write to you` : `New message from ${p}`;
    case "event": return { reminder: `${t} starts soon`, canceled: `${t} was canceled` }[d.what] ?? `News about ${t}`;
    case "moderation": return `${d.title ?? "A decision about your content"}${d.reason ? `: ${d.reason}` : ""}`;
    default: return t || "News";
  }
}
/** Where a notification leads: [section, argument]. */
export function notificationTarget(n) {
  if (n.kind === "moderation") return ["decisions", null];
  const t = n.target;
  if (!t) return ["notifications", null];
  if (t.kind === "post") return ["post", t.id];
  if (t.kind === "group") return ["group", t.id];
  if (t.kind === "event") return ["events", t.id];
  if (t.kind === "conversation") return ["messages", t.id];
  if (t.kind === "person" || t.kind === "profile") return ["profile", n.people?.[0]?.handle ?? null];
  return ["notifications", null];
}

// ---- sharing a chart -------------------------------------------------------------------------------
const DRAWING_KEYS = ["id", "schema", "type", "anchors", "style", "settings", "name", "visible", "z", "tfs", "text"];
/**
 * What the server gets for a chart: which market and moment, the indicators' settings and the picked
 * drawings. Never candles: the server takes those from its own market. Never the seed or account.
 */
export function chartPayload({ market, symbol, tf, from = null, to = null, chartType = "candles", chartOptions = {}, instances = [], panes = [], drawings = [], notes = [] }) {
  const seen = instances.filter((i) => i.visible !== false && !i.calcTf && (!i.timeframes || i.timeframes.includes(tf)));
  const used = new Set(seen.map((i) => i.pane));
  return {
    market, symbol, tf, ...(from ? { from } : {}), ...(to ? { to } : {}), chart_type: chartType, chart_options: chartOptions,
    indicators: seen.map(({ uid, id, params, style, pane }) => ({ uid, id, params, style, pane, visible: true })),
    panes: panes.filter((p) => used.has(p.id)).map(({ id, factor }) => ({ id, factor })),
    drawings: drawings.map((d) => Object.fromEntries(DRAWING_KEYS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]))),
    annotations: notes.map((n) => ({ t: n.t, text: n.text })),
  };
}
/** Candles split into warm-up (before the author's view) and the view. */
export function chartWindow(data) {
  const all = data.candles ?? [], i = all.findIndex((c) => c.t >= data.from);
  return { all, first: i < 0 ? 0 : i, shown: i < 0 ? all.length : all.length - i };
}

// ---- the unfinished post --------------------------------------------------------------------------
export const EMPTY = Object.freeze({ type: "discussion", title: "", body: "", fields: {}, options: ["", ""], tags: [], symbol: null, tf: null, lesson_id: null, beginner: false, ai: false, audience: "public", group_id: null, announcement: false, attachments: [], draft_id: null });
const KEY = "soba.community.draft.v1";
export const isBlank = (d) => !d || !(d.title?.trim() || d.body?.trim() || Object.values(d.fields ?? {}).some((x) => x?.trim()) || d.attachments?.length || (d.options ?? []).some((x) => x?.trim()));
export function saveDraft(d, storage = globalThis.localStorage) { try { if (isBlank(d)) storage?.removeItem(KEY); else storage?.setItem(KEY, JSON.stringify(d)); } catch { /* private mode */ } }
export function loadDraft(storage = globalThis.localStorage) {
  try { const d = JSON.parse(storage?.getItem(KEY) ?? "null"); return d && typeof d === "object" ? { ...EMPTY, ...d } : null; } catch { return null; }
}
/** The body of POST /posts: only what this kind of post uses. */
export function postBody(d, type) {
  const fields = Object.fromEntries((type?.fields ?? []).map((f) => [f.id, (d.fields?.[f.id] ?? "").trim()]).filter(([, v]) => v));
  return {
    type: d.type, title: d.title.trim(), body: d.body.trim(), fields, options: d.type === "poll" ? d.options.map((x) => x.trim()).filter(Boolean) : [],
    tags: d.tags, symbol: d.symbol || null, tf: d.tf || null, lesson_id: d.lesson_id || null, beginner: !!d.beginner, ai: !!d.ai,
    audience: d.group_id ? "group" : d.audience === "group" ? "public" : d.audience, group_id: d.group_id || null, announcement: !!(d.group_id && d.announcement),
    attachments: d.attachments.map((a) => a.id), draft_id: d.draft_id || null,
  };
}
/** What is still missing before publishing, in words, or null. */
export function missing(d, type) {
  if (!d.title.trim()) return "Give it a title.";
  const kinds = d.attachments.map((a) => a.kind);
  if (type?.needs === "record" ? !kinds.length : type?.needs && !kinds.includes(type.needs)) return { chart: "Add a chart first.", trade: "Add the simulated trade first.", record: "Add the record first." }[type.needs] ?? "Add an attachment first.";
  if (d.type === "poll" && d.options.filter((x) => x.trim()).length < 2) return "A poll needs at least two answers.";
  if (d.type !== "question" && d.type !== "poll" && !d.body.trim() && !Object.values(d.fields).some((x) => x.trim()) && !d.attachments.length) return "Write something first.";
  return null;
}

// ---- lists ------------------------------------------------------------------------------------------
/** Adds a page to a list without showing anything twice. */
export const merge = (old, more) => { const have = new Set(old.map((x) => x.id)); return [...old, ...more.filter((x) => !have.has(x.id))]; };
/** Flat comments as threads: [{...top, replies: [...]}], in the order the server chose. */
export function threads(items) {
  const out = [], by = new Map();
  for (const c of items) {
    if (c.depth === 0) { const t = { ...c, replies: [] }; out.push(t); by.set(c.id, t); }
    else by.get(c.root_id)?.replies.push(c);
  }
  return out;
}
