// Drawing preferences, saved in the browser under soba.drawingPrefs.v1:
//   cursor       the cursor mode you use (crosshair, dot, arrow, eraser)
//   lastInGroup  the tool each toolbar group shows (the one you used last)
//   recent       recently used tools, newest first
//   magnet       "off" | "weak" | "strong"
//   sticky       Stay in drawing mode: keep the tool after placing a drawing
//   lockAll      Lock all drawings
//   hideAll      Hide all drawings
//   styles       your saved default style per tool ("Save as default" in the context toolbar)
//   symbol       the symbol the Symbols tool stamps
//   practiceBalance, practiceRisk, riskLimit   starting values for new Long / Short positions
//   fibPresets   your saved Fibonacci level sets: { retracement: { name: [levels] }, extension: {...} }
//   favorites    tool ids on the favorites bar; favoritesBar: show that bar
//   shortcuts    your own tool shortcuts: { toolId: { code, alt, shift } | null (none) }
//   stylePresets named styles per tool: { toolType: { name: style } }
//   learning     Learning Assist on (tool guides, step hints); seenGuides: tools whose guide you closed
// Every value is checked when loaded, so a damaged or old entry falls back to the default.

import { sanitizeShortcuts, sanitizeStylePresets } from "./manage.js";

export const PREFS_KEY = "soba.drawingPrefs.v1";

export const DEFAULT_PREFS = {
  cursor: "cursor.cross", lastInGroup: {}, recent: [], magnet: "off", sticky: false, lockAll: false, hideAll: false,
  styles: {}, symbol: "arrowUp",
  practiceBalance: 10000, practiceRisk: 1, riskLimit: 2, fibPresets: { retracement: {}, extension: {} },
  favorites: [], favoritesBar: true, shortcuts: {}, stylePresets: {}, learning: true, seenGuides: [],
};

export function sanitizePrefs(raw, isTool = () => true) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = { ...DEFAULT_PREFS };
  if (typeof r.cursor === "string" && r.cursor.startsWith("cursor.") && isTool(r.cursor)) out.cursor = r.cursor;
  if (r.lastInGroup && typeof r.lastInGroup === "object") {
    out.lastInGroup = Object.fromEntries(Object.entries(r.lastInGroup).filter(([, v]) => typeof v === "string" && isTool(v)));
  }
  if (Array.isArray(r.recent)) out.recent = r.recent.filter((v) => typeof v === "string" && isTool(v)).slice(0, 12);
  if (["off", "weak", "strong"].includes(r.magnet)) out.magnet = r.magnet;
  for (const k of ["sticky", "lockAll", "hideAll"]) out[k] = r[k] === true;
  if (r.styles && typeof r.styles === "object") {
    out.styles = Object.fromEntries(Object.entries(r.styles).filter(([k, v]) => isTool(k) && v && typeof v === "object"));
  }
  if (typeof r.symbol === "string" && r.symbol.length < 40) out.symbol = r.symbol;
  const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (num(r.practiceBalance, 0, 1e12)) out.practiceBalance = r.practiceBalance;
  if (num(r.practiceRisk, 0, 100)) out.practiceRisk = r.practiceRisk;
  if (num(r.riskLimit, 0, 100)) out.riskLimit = r.riskLimit;
  if (r.fibPresets && typeof r.fibPresets === "object") {
    for (const kind of ["retracement", "extension"]) {
      const src = r.fibPresets[kind];
      if (!src || typeof src !== "object") continue;
      out.fibPresets = { ...out.fibPresets, [kind]: Object.fromEntries(Object.entries(src)
        .filter(([k, v]) => k.length <= 40 && Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x))).slice(0, 30)) };
    }
  }
  if (Array.isArray(r.favorites)) out.favorites = [...new Set(r.favorites.filter((v) => typeof v === "string" && isTool(v)))].slice(0, 24);
  out.favoritesBar = r.favoritesBar !== false;
  out.learning = r.learning !== false;
  if (Array.isArray(r.seenGuides)) out.seenGuides = r.seenGuides.filter((v) => typeof v === "string" && isTool(v)).slice(-300);
  out.shortcuts = sanitizeShortcuts(r.shortcuts, isTool);
  out.stylePresets = sanitizeStylePresets(r.stylePresets, isTool);
  return out;
}

export function createPrefs(storage, { isTool = () => true, groupOf = () => null } = {}) {
  let p;
  try { p = sanitizePrefs(JSON.parse(storage?.getItem(PREFS_KEY) ?? "null"), isTool); } catch { p = { ...DEFAULT_PREFS }; }
  const listeners = new Set();
  const save = () => { try { storage?.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* full or blocked */ } };
  return {
    get: () => p,
    /** Values from another device, checked like everything else that is loaded. */
    clean(patch) { const c = sanitizePrefs({ ...p, ...patch }, isTool); return Object.fromEntries(Object.keys(patch).map((k) => [k, c[k]])); },
    set(patch) { p = { ...p, ...patch }; save(); for (const fn of listeners) fn(p); },
    rememberTool(id) {
      const g = groupOf(id);
      const lastInGroup = g ? { ...p.lastInGroup, [g]: id } : p.lastInGroup;
      const recent = [id, ...p.recent.filter((x) => x !== id)].slice(0, 12);
      this.set({ lastInGroup, recent });
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
