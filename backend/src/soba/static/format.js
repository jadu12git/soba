// Dates, times and numbers the way you chose them (Settings > Language & Regional). Every place
// that writes one uses these, so a change shows everywhere. Market time is simulated and its days
// start at 00:00 UTC; showing it in your time zone changes the writing only, never the market.

const f = { timezone: "", clock: "24", date: "iso", market: "utc", numbers: "en" };
const subs = new Set();
const parts = new Map();   // time zone -> Intl.DateTimeFormat (slow to make, so kept)

export function setFormat(next) { Object.assign(f, next); for (const fn of [...subs]) fn(); }
export function onFormat(fn) { subs.add(fn); return () => subs.delete(fn); }
export const myZone = () => f.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function split(ms, zone) {
  let d = parts.get(zone);
  if (!d) {
    d = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    parts.set(zone, d);
  }
  return Object.fromEntries(d.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function day(p, short = false) {
  if (f.date === "dmy") return short ? `${p.day}/${p.month}` : `${p.day}/${p.month}/${p.year}`;
  if (f.date === "mdy") return short ? `${p.month}/${p.day}` : `${p.month}/${p.day}/${p.year}`;
  if (f.date === "text") return `${+p.day} ${MONTHS[p.month - 1]}${short ? "" : ` ${p.year}`}`;
  return short ? `${p.month}-${p.day}` : `${p.year}-${p.month}-${p.day}`;
}
function clock(p, seconds = false) {
  const s = seconds ? `:${p.second}` : "";
  if (f.clock !== "12") return `${p.hour}:${p.minute}${s}`;
  return `${+p.hour % 12 || 12}:${p.minute}${s} ${+p.hour < 12 ? "AM" : "PM"}`;
}

const marketZone = () => (f.market === "local" ? myZone() : "UTC");
const zoneName = () => {
  if (f.market !== "local") return "UTC";
  try { return new Intl.DateTimeFormat("en-GB", { timeZone: myZone(), timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName").value; } catch { return myZone(); }
};

/** Market time. how: "full" (date, time and zone), "exact" (with seconds), "clock", "day" or "stamp" (date and time). */
export function chartTime(ms, how = "full") {
  const p = split(ms, marketZone());
  if (how === "clock") return clock(p);
  if (how === "day") return day(p);
  return `${day(p)} ${clock(p, how === "exact")}${how === "stamp" ? "" : ` ${zoneName()}`}`;
}
/** A label under the chart. kind: 0 year, 1 month, 2 day, 3 time, 4 time with seconds. */
export function chartTick(ms, kind) {
  if (f.market === "utc" && f.clock === "24" && f.date === "iso") return null;   // the chart's own labels
  const p = split(ms, marketZone());
  // Seen from another time zone a market day starts in the middle of a day: write both.
  if (kind <= 2) { const c = f.market === "local" && (p.hour !== "00" || p.minute !== "00") ? ` ${clock(p)}` : ""; return kind === 0 ? `${p.year}${c}` : day(p, true) + c; }
  return clock(p, kind === 4);
}
/** A real moment, in your time zone. how: "full", "day" or "clock". */
export function realTime(ms, how = "full") {
  const p = split(ms, myZone());
  return how === "day" ? day(p) : how === "clock" ? clock(p) : `${day(p)} ${clock(p)}`;
}
/** Minutes since midnight in your time zone (for quiet hours). */
export const minutesNow = (ms = Date.now()) => { const p = split(ms, myZone()); return +p.hour * 60 + +p.minute; };

const SEP = { en: [",", "."], de: [".", ","], fr: ["\u202f", ","], plain: ["", "."] };
/** 1234.5 -> "1,234.50". Text such as "1234.50" keeps its decimals. */
export function num(x, digits = null) {
  const n = +x;
  if (x === null || x === undefined || x === "" || !Number.isFinite(n)) return String(x ?? "");
  const t = digits === null ? (typeof x === "string" ? x : String(n)) : n.toFixed(digits);
  const [i, d] = t.replace("-", "").split("."), [th, dec] = SEP[f.numbers] ?? SEP.en;
  return (n < 0 ? "-" : "") + i.replace(/\B(?=(\d{3})+$)/g, th) + (d ? dec + d : "");
}
