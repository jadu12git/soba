// Drawing management maths: per-timeframe visibility, layer order, groups, keyboard shortcuts,
// style presets and the time format the settings dialog edits. No DOM here, so it is tested in Node.

export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];

/** Is drawing d shown on timeframe tf? `d.tfs` null (the default) means every timeframe. */
export function visibleOn(d, tf) {
  return !Array.isArray(d.tfs) || !tf || d.tfs.includes(tf);
}

/** Clean a list of timeframes: known ones only, in order; all of them (or none) -> null. */
export function sanitizeTfs(tfs) {
  if (!Array.isArray(tfs)) return null;
  const out = TIMEFRAMES.filter((t) => tfs.includes(t));
  return out.length === TIMEFRAMES.length ? null : out;
}

/**
 * New layer order. `list` is the scope's drawings (any order), `ids` the ones to move.
 *   front / back          above / below everything else
 *   forward / backward    one step past the next drawing that isn't being moved
 * Returns Map id -> new z for the drawings whose z changes (z values are renumbered 1..n).
 */
export function reorder(list, ids, op) {
  const sel = new Set(ids);
  const order = [...list].sort((a, b) => a.z - b.z).map((d) => d.id);
  let next;
  if (op === "front") next = order.filter((id) => !sel.has(id)).concat(order.filter((id) => sel.has(id)));
  else if (op === "back") next = order.filter((id) => sel.has(id)).concat(order.filter((id) => !sel.has(id)));
  else if (op === "forward" || op === "backward") {
    next = op === "forward" ? [...order].reverse() : [...order];
    // Walk from the end we move toward; each moving item hops over one non-moving neighbour.
    for (let i = 1; i < next.length; i++) {
      if (sel.has(next[i]) && !sel.has(next[i - 1])) { [next[i - 1], next[i]] = [next[i], next[i - 1]]; }
    }
    if (op === "forward") next.reverse();
  } else return new Map();
  const z = new Map();
  const old = new Map(list.map((d) => [d.id, d.z]));
  next.forEach((id, i) => { if (old.get(id) !== i + 1) z.set(id, i + 1); });
  return z;
}

/** "Group 3": the first free name of that shape among the drawings' groups. */
export function nextGroupName(list) {
  const used = new Set(list.map((d) => d.group).filter(Boolean));
  let n = 1;
  while (used.has(`Group ${n}`)) n++;
  return `Group ${n}`;
}

// ---- keyboard shortcuts --------------------------------------------------------------------------
// A tool shortcut is { code, alt, shift } with code a KeyboardEvent.code ("KeyT"). Every tool
// shortcut uses Alt/Option, so it can't clash with typing or with browser shortcuts.

/** Taken by the chart and Market Watch (Alt+R resets the view...), so tools can't use them. */
export const RESERVED = [
  { code: "KeyR", alt: true, shift: false, what: "Reset chart view" },
  { code: "KeyW", alt: true, shift: false, what: "Open or close Market Watch" },
  { code: "KeyS", alt: true, shift: false, what: "Search instruments" },
];

const same = (a, b) => !!a && !!b && a.code === b.code && !!a.alt === !!b.alt && !!a.shift === !!b.shift;

/** The shortcut each tool uses: your own choice (null = none) or else the tool's default. */
export function effectiveShortcuts(tools, overrides = {}) {
  const out = new Map();
  for (const t of tools) {
    const sc = Object.prototype.hasOwnProperty.call(overrides, t.id) ? overrides[t.id] : t.shortcut ?? null;
    if (sc) out.set(t.id, { code: sc.code, alt: true, shift: !!sc.shift });
  }
  return out;
}

/** Which tool (or reserved action) already uses this combination? -> { id } / { reserved } / null */
export function findConflict(sc, map, exceptId = null, reserved = RESERVED) {
  const r = reserved.find((x) => same(x, sc));
  if (r) return { reserved: r.what };
  for (const [id, s] of map) if (id !== exceptId && same(s, sc)) return { id };
  return null;
}

/** A keydown -> shortcut, or null if it isn't one we accept (needs Alt, a letter or digit). */
export function comboFromEvent(e) {
  if (!e.altKey || e.metaKey || e.ctrlKey) return null;
  if (!/^(Key[A-Z]|Digit[0-9])$/.test(e.code ?? "")) return null;
  return { code: e.code, alt: true, shift: !!e.shiftKey };
}

/** Clean saved shortcut overrides: { toolId: shortcut | null }. */
export function sanitizeShortcuts(raw, isTool = () => true) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [id, sc] of Object.entries(raw)) {
    if (!isTool(id)) continue;
    if (sc === null) out[id] = null;
    else if (sc && typeof sc.code === "string" && /^(Key[A-Z]|Digit[0-9])$/.test(sc.code)) out[id] = { code: sc.code, alt: true, shift: !!sc.shift };
  }
  return out;
}

// ---- style presets ---------------------------------------------------------------------------------

export const STYLE_KEYS = ["color", "width", "dash", "fill", "fillOpacity", "fontSize", "bold", "size", "opacity", "background", "border"];

export const pickStyle = (style) => Object.fromEntries(Object.entries(style ?? {}).filter(([k]) => STYLE_KEYS.includes(k)));

/** Clean saved presets: { toolType: { presetName: style } }, at most 20 per tool. */
export function sanitizeStylePresets(raw, isTool = () => true) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [type, presets] of Object.entries(raw)) {
    if (!isTool(type) || !presets || typeof presets !== "object") continue;
    const ok = Object.entries(presets).filter(([n, s]) => typeof n === "string" && n.length <= 40 && s && typeof s === "object").slice(0, 20);
    if (ok.length) out[type] = Object.fromEntries(ok.map(([n, s]) => [n, pickStyle(s)]));
  }
  return out;
}

// ---- time as text (settings dialog) ----------------------------------------------------------------

/** Simulated seconds -> "2026-12-16 01:30:00" (UTC, the same clock as the chart). */
export function fmtUtc(t) {
  return new Date(t * 1000).toISOString().slice(0, 19).replace("T", " ");
}

/** "2026-12-16 01:30" or "2026-12-16 01:30:15" (UTC) -> seconds, or null if it isn't one. */
export function parseUtc(s) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*$/.exec(s ?? "");
  if (!m) return null;
  const [, y, mo, d, h, mi, se = "0"] = m;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  const back = new Date(ms);
  if (back.getUTCMonth() !== +mo - 1 || back.getUTCDate() !== +d || +h > 23 || +mi > 59 || +se > 59) return null;
  return ms / 1000;
}
