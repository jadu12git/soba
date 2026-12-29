// Search over every setting and page. Words may be anywhere (title, description, section,
// keywords), in any order, and a small list of everyday words finds what people call things.

const SAME = {
  dark: "theme", light: "theme", night: "theme", color: "colour colors", colour: "color", colours: "color", font: "text size", zoom: "text size scroll", big: "size bigger", small: "size density",
  hotkey: "shortcut", hotkeys: "shortcut", keys: "shortcut", keyboard: "shortcut", key: "shortcut", sl: "stop loss", tp: "take profit", stoploss: "stop loss",
  alert: "notification message", alerts: "notification message", mute: "sound quiet", silent: "sound quiet", noise: "sound", ai: "coach", bot: "coach", gpt: "coach",
  delete: "remove deleting", erase: "delete reset", remove: "delete", private: "privacy who can", hide: "visibility show", fast: "speed", faster: "speed", slow: "speed", pause: "speed practice market",
  timezone: "time zone", clock: "time", logout: "sign out device", login: "sign in device", password: "sign in device", device: "devices", phone: "device sign in", money: "balance account", balance: "account",
  fees: "commission account", leverage: "account risk", ema: "indicator", rsi: "indicator", colorblind: "color vision red green", blind: "color vision screen reader", backup: "export", restore: "reset import", default: "reset",
  confirm: "ask before", confirmation: "ask before", ask: "before", candle: "candles", bars: "candles", layout: "workspace", dashboard: "workspace overview", help: "guide about", bug: "feedback", contact: "feedback", language: "english translation",
};
const norm = (s) => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9%+$.]+/g, " ").trim();

/** [{ id, kind: "setting" | "panel" | "category", title, category, section, text }] */
export function buildIndex(reg) {
  const cat = (id) => reg.categories[id]?.title ?? "";
  const out = [];
  for (const [id, c] of Object.entries(reg.categories)) out.push({ kind: "category", id, title: c.title, category: id, section: "", where: c.title, text: norm(c.desc) });
  for (const p of reg.panels) out.push({ kind: "panel", id: p.id, title: p.title, category: p.category, section: "", where: cat(p.category), text: norm(`${p.desc} ${p.keywords} ${cat(p.category)}`) });
  for (const s of reg.settings) {
    if (s.hidden) continue;
    out.push({ kind: "setting", id: s.id, title: s.label, category: s.category, section: s.section ?? "", where: `${cat(s.category)}${s.section ? `, ${s.section}` : ""}`,
      text: norm(`${s.desc} ${s.section} ${cat(s.category)} ${s.keywords ?? ""} ${(s.options ?? []).map(([, l]) => l).join(" ")}`) });
  }
  for (const e of out) e.t = norm(e.title);
  return out;
}

function scoreWord(e, w) {
  if (e.t === w) return 12;
  if (e.t.split(" ").some((x) => x === w)) return 8;
  if (e.t.split(" ").some((x) => x.startsWith(w))) return 6;
  if (w.length > 2 && e.t.includes(w)) return 4;
  if (` ${e.text}`.includes(` ${w}`)) return 3;
  return w.length > 3 && e.text.includes(w) ? 1 : 0;
}

/** The best matches first. Every word has to match, itself or by an everyday synonym. */
export function search(index, query, limit = 30) {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const e of index) {
    let total = 0;
    for (const w of words) {
      let best = scoreWord(e, w);
      for (const alt of (SAME[w] ?? "").split(" ").filter(Boolean)) best = Math.max(best, scoreWord(e, alt) * 0.6);
      if (!best) { total = 0; break; }
      total += best;
    }
    if (total && e.t.startsWith(norm(query))) total += 5;
    if (total) out.push([total + (e.kind === "setting" ? 0.2 : e.kind === "category" ? 0.1 : 0), e]);
  }
  return out.sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title)).slice(0, limit).map(([, e]) => e);
}

/** Words to try when nothing was found. */
export const SUGGESTIONS = ["theme", "candle colors", "shortcuts", "stop loss", "quiet hours", "export", "sign out", "text size"];
