// Messages, in one place: the short texts over the chart, sounds and notifications of the device.
// The settings decide what is shown (Settings > Notifications).
//
//   answer   what you just did ("Order cancelled."): always shown
//   event    something happened by itself (a fill, a competition note): can be silenced
//   always   an event that must be seen (margin call, refused order, broken rule, security)
//
// Quiet hours hold back events, sounds and device notifications, but never an `always` one.

import { minutesNow } from "./format.js";

const p = { duration: 6, quiet: false, from: "22:00", to: "07:00", sound: false, volume: 40, sounds: { fill: true, warning: true, message: true }, desktop: false };
let host = null, audio = null;
const recent = [];          // the last messages, for "what did it say?" (Settings > Notifications)

export function setNotify(next) { Object.assign(p, next); }
export function mountNotify(el) { host = el; }
export const recentMessages = () => recent.slice().reverse();

const min = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
/** Is this minute of the day inside the quiet hours? They may pass midnight. */
export function inQuiet(now, from, to) {
  const a = min(from), b = min(to);
  return a === b ? false : a < b ? now >= a && now < b : now >= a || now < b;
}
/** What to do with a message. Pure: `hidden` = the tab isn't on screen, `now` = minutes of the day. */
export function decide(m, prefs, hidden, now) {
  const event = !!m.event, quiet = event && prefs.quiet && inQuiet(now, prefs.from, prefs.to) && !m.always;
  const kind = m.always || m.level === "warn" ? "warning" : m.event === "fill" ? "fill" : "message";
  return {
    show: !quiet, important: !!m.always,
    sound: event && !quiet && prefs.sound && prefs.sounds[kind] ? kind : null,
    desktop: event && !quiet && prefs.desktop && hidden,
    ms: prefs.duration === 0 ? 0 : Math.max(prefs.duration, m.always ? 12 : m.level === "warn" ? 9 : 0) * 1000,
  };
}

const TONES = { fill: [[660, 0], [880, 0.09]], warning: [[440, 0], [330, 0.14]], message: [[740, 0]] };
/** A short, quiet tone. A win and a loss sound the same on purpose. */
export function play(kind, volume = p.volume) {
  try {
    audio ??= new (globalThis.AudioContext ?? globalThis.webkitAudioContext)();
    audio.resume?.();
    for (const [hz, at] of TONES[kind] ?? TONES.message) {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
      o.frequency.value = hz; o.type = "sine";
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime((volume / 100) * 0.25, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.2);
    }
    return true;
  } catch { return false; }        // no sound on this device: the message on screen says it
}

/** Show a message. meta: { event: "fill" | "message" | ..., always, action: { label, run } }. */
export function notify(text, level = "info", meta = {}) {
  const m = { text, level, ...meta }, d = decide(m, p, document.hidden, minutesNow());
  recent.push({ text, level, at: Date.now(), shown: d.show });
  if (recent.length > 50) recent.shift();
  if (d.sound) play(d.sound);
  if (d.desktop && globalThis.Notification?.permission === "granted") {
    try { const n = new Notification("SOBA (simulated market)", { body: text, tag: text, silent: true }); n.onclick = () => { globalThis.focus(); n.close(); }; } catch { /* some phones refuse */ }
  }
  if (!d.show || !host) return null;
  const t = document.createElement("div");
  t.className = `trd-toast ${level}`;
  if (m.always) t.setAttribute("role", "alert");
  t.append(Object.assign(document.createElement("span"), { textContent: text }));
  if (meta.action) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "act", textContent: meta.action.label });
    b.onclick = () => { t.remove(); meta.action.run(); };
    t.append(b);
  }
  const x = Object.assign(document.createElement("button"), { type: "button", className: "x", textContent: "×", title: "Close" });
  x.setAttribute("aria-label", "Close this message");
  x.onclick = () => t.remove();
  t.append(x);
  // A full page (journal, settings, ...) covers the chart: show it above that page then.
  host.classList.toggle("over", !!document.querySelector(".jr-ws:not([hidden]), .ch-ws:not([hidden])"));
  host.append(t);
  if (d.ms) setTimeout(() => t.remove(), d.ms);
  // At most four at a time; the ones that must be seen go last.
  while (host.children.length > 4) ([...host.children].find((c) => c.getAttribute("role") !== "alert") ?? host.firstChild).remove();
  return t;
}
