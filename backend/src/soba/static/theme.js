// The theme for code that draws. CSS uses the variables of theme.css directly; a canvas (the chart
// and everything drawn on it) needs real color values, which it reads from C. C always holds the
// colors of the theme on screen, and onTheme() says when they changed.
//
// setTheme() is the only place that writes the theme to the page. It changes attributes and
// variables, nothing else, so switching the theme never reloads a chart, a feed or an order form.

const NAMES = ["bg0", "bg1", "bg2", "bg3", "bg4", "bg5", "bg6", "bg7", "tx0", "tx1", "tx2", "tx3", "accent", "up", "down", "good", "bad", "warn", "info", "pink", "up-fg", "down-fg", "accent-fg", "warn-fg", "info-text", "bad-text", "good-text", "chart-bg", "chart-grid"];
const key = (n) => n.replace(/-(\w)/g, (_, c) => c.toUpperCase());
// The dark theme, for the moment before the page has styles (and for tests without a page).
export const C = {
  bg0: "#0f1115", bg1: "#12151b", bg2: "#171a21", bg3: "#1b1f27", bg4: "#232834", bg5: "#2a303c", bg6: "#2e3442",
  tx0: "#e6e8eb", tx1: "#c9ced6", tx2: "#aab2bf", tx3: "#8b93a1", accent: "#ff7a1a", up: "#26a69a", down: "#ef5350",
  good: "#4caf8f", bad: "#ef6b67", warn: "#f5b942", info: "#5b9cf6", pink: "#d9557f", upFg: "#26a69a", downFg: "#ef5350",
  accentFg: "#ff7a1a", warnFg: "#ffc65c", infoText: "#7fb3ff", badText: "#ff9a94", goodText: "#8fd3b6", chartBg: "#0f1115", chartGrid: "#1c202a", chartText: "#c9ced6", bg7: "#3a4252",
};
const subs = new Set();

/** fn() after the colors changed. Returns the way to stop. */
export function onTheme(fn) { subs.add(fn); return () => subs.delete(fn); }

/** Read the current colors from the page and tell everybody who draws with them. */
export function refreshTheme() {
  const css = getComputedStyle(document.documentElement);
  for (const n of NAMES) {
    let v = css.getPropertyValue(`--${n}`).trim();
    if (/^#[0-9a-f]{3}$/i.test(v)) v = "#" + [...v.slice(1)].map((c) => c + c).join("");
    if (/^#[0-9a-f]{6}$/i.test(v)) C[key(n)] = v;
  }
  C.chartText = tone(C.chartBg) === "light" ? "#2c3340" : "#c9ced6";
  for (const fn of [...subs]) { try { fn(); } catch (e) { console.error("a chart did not follow the theme", e); } }
}

/** "#ff7a1a", 0.2 -> "rgba(255,122,26,0.2)" */
export const alpha = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
/** Light or dark: which text can be read on this color. */
export const tone = (hex) => (lum(hex) > 0.22 ? "light" : "dark");
/** WCAG contrast of two colors, 1 to 21. */
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const seen = new Map();
/** A saved color as it is drawn on this chart: the same, or, when it would be all but invisible on
 *  the background (white on white), black or white instead. What you saved never changes. */
export function onChart(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? "")) return hex;
  const k = hex + C.chartBg;
  if (!seen.has(k)) { if (seen.size > 500) seen.clear(); seen.set(k, contrast(hex, C.chartBg) >= 1.45 ? hex : tone(C.chartBg) === "light" ? "#1d2433" : "#e6e8eb"); }
  return seen.get(k);
}
const mix = (a, b, k) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("");

/** The accent in versions that can be read: as text on the background, on white, and under text. */
export function accentShades(accent, dark, high = false) {
  const readable = (bg, to) => { let c = accent; for (let k = 0; k <= 1 && contrast(c, bg) < (high ? 7 : 4.6); k += 0.04) c = mix(accent, to, k); return c; };
  return {
    "--accent": accent,
    "--on-accent": contrast(accent, "#1b1b1b") >= contrast(accent, "#ffffff") ? "#1b1b1b" : "#ffffff",
    "--accent-fg": dark ? readable("#232834", "#ffffff") : readable("#eceff3", "#000000"),
    "--accent-on-white": readable("#fff1e6", "#000000"),
    "--accent-strong": mix(accent, "#000000", 0.12),
  };
}

const mq = (q) => globalThis.matchMedia?.(q)?.matches ?? false;
/** The theme that applies: "system" follows the device. */
export const effectiveTheme = (v) => (v === "system" ? (mq("(prefers-color-scheme: light)") ? "light" : "dark") : v === "light" ? "light" : "dark");

/** Everything about the look, from settings, onto <html>. */
export function setTheme(s, root = document.documentElement) {
  const theme = effectiveTheme(s.theme);
  const high = s.contrast === "high" || (s.contrast === "system" && mq("(prefers-contrast: more)"));
  const reduce = s.motion === "reduce" || (s.motion === "system" && mq("(prefers-reduced-motion: reduce)"));
  const attrs = { theme, pnl: s.pnl === "standard" ? null : s.pnl, contrast: high ? "high" : null, motion: reduce ? "reduce" : null, density: s.density === "comfortable" ? null : s.density,
    focus: s.focus ? "strong" : null, underline: s.underline ? "on" : null, targets: s.targets ? "large" : null };
  for (const [k, v] of Object.entries(attrs)) if (v) root.dataset[k] = v; else delete root.dataset[k];
  for (const [k, v] of Object.entries(accentShades(s.accent, theme === "dark", high))) root.style.setProperty(k, v);
  root.style.setProperty("--fs", String((s.fontScale ?? 100) / 100));
  refreshTheme();
  return theme;
}

/** The main chart's own background and grid ("" = those of the theme). What lies on the chart
 *  (legends, the ticket, menus) switches between light and dark with the background. */
export function setChartColors({ bg = "", grid = "", wrap = null }, root = document.documentElement) {
  const css = getComputedStyle(root);
  C.chartBg = bg || css.getPropertyValue("--chart-bg").trim();
  const t = tone(C.chartBg), own = !!bg && t !== root.dataset.theme;
  C.chartText = t === "light" ? "#2c3340" : "#c9ced6";
  C.chartGrid = grid || (bg ? mix(C.chartBg, C.chartText, 0.1) : css.getPropertyValue("--chart-grid").trim());
  if (!wrap) return;
  if (own) wrap.dataset.tone = t; else delete wrap.dataset.tone;
  for (const [k, v] of Object.entries(accentShades(C.accent, t === "dark", root.dataset.contrast === "high"))) if (own) wrap.style.setProperty(k, v); else wrap.style.removeProperty(k);
}

/** Colors of a small chart (Lightweight Charts options). */
export const chartTheme = (bg = C.bg1) => ({
  layout: { background: { color: bg }, textColor: C.tx1 },
  grid: { vertLines: { color: C.chartGrid }, horzLines: { color: C.chartGrid } },
  timeScale: { borderColor: C.bg5 }, rightPriceScale: { borderColor: C.bg5 },
});
/** Keep a small chart in the theme until it is removed; `series()` recolors what is in it. */
export function followTheme(chart, more = null) {
  const go = () => { try { chart.applyOptions(chartTheme()); more?.(); } catch { stop(); } };   // the chart was removed
  const stop = onTheme(go);
  const remove = chart.remove.bind(chart);
  chart.remove = () => { stop(); remove(); };
  go();
  return stop;
}
