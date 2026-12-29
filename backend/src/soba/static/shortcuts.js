// Every keyboard shortcut of SOBA in one list. A module registers an action with its default keys;
// your own keys (Settings > Keyboard Shortcuts) replace the default. There is ONE key listener, so
// a combination can never start two things, and the settings page and the command palette show
// exactly what works.
//
//   registerShortcut({ id: "panel.journal", label: "Journal", group: "Panels", keys: "Alt+KeyJ", run });
//
// Keys are written "Mod+Alt+Shift+Code": Mod is Ctrl, or Cmd on a Mac; Code is KeyboardEvent.code,
// because Option+J types "∆" on a Mac while the code stays KeyJ. "" means no shortcut.
//
// Keys a browser or a screen reader needs, and Buy or Sell without a ticket, can't be assigned:
// no shortcut of SOBA ever sends an order.

export const IS_MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
const actions = new Map();
const providers = [];          // other lists of keys (the drawing tools): () => [{ id, label, group, keys }]
let custom = {}, single = true, capturing = false;
const subs = new Set();

/** Combinations browsers and systems keep for themselves. */
const TAKEN = {
  "Mod+KeyT": "opens a tab", "Mod+KeyN": "opens a window", "Mod+KeyW": "closes the tab", "Mod+KeyQ": "quits the browser", "Mod+KeyR": "reloads the page",
  "Mod+KeyL": "goes to the address bar", "Mod+KeyC": "copies", "Mod+KeyV": "pastes", "Mod+KeyX": "cuts", "Mod+KeyA": "selects all", "Mod+KeyF": "finds text",
  "Mod+KeyP": "prints", "Mod+KeyS": "saves the page", "Mod+KeyZ": "undoes", "Mod+Shift+KeyZ": "redoes", "Mod+KeyD": "duplicates a drawing", "Mod+Shift+KeyT": "reopens a tab", "Mod+Shift+KeyN": "opens a private window",
  "Mod+Digit0": "resets the zoom", "Mod+Minus": "zooms the page", "Mod+Equal": "zooms the page", "Alt+F4": "closes the window",
  "Escape": "closes what is open", "Tab": "moves the focus", "Enter": "confirms", "Space": "presses a button", "Shift+Tab": "moves the focus", "Delete": "deletes the selected drawing", "Backspace": "deletes the selected drawing",
  "ArrowLeft": "moves things", "ArrowRight": "moves things", "ArrowUp": "moves things", "ArrowDown": "moves things", F5: "reloads the page", F11: "is full screen", F12: "opens the developer tools",
};
const ORDER = ["Mod", "Alt", "Shift"];
const CODE = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Slash|Comma|Period|Semicolon|Quote|Backquote|BracketLeft|BracketRight|Backslash|Minus|Equal|Space|Enter|Tab|Escape|Delete|Backspace|Home|End|PageUp|PageDown|Insert|Arrow(Left|Right|Up|Down))$/;
const NAME = { Slash: "/", Comma: ",", Period: ".", Semicolon: ";", Quote: "'", Backquote: "`", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Minus: "-", Equal: "=", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc" };

/** A saved text -> the same text in one fixed order, or null when it isn't a shortcut. */
export function cleanKeys(text) {
  if (text === "") return "";
  if (typeof text !== "string" || text.length > 40) return null;
  const parts = text.split("+"), code = parts.pop();
  if (!CODE.test(code) || parts.some((p) => !ORDER.includes(p)) || new Set(parts).size !== parts.length) return null;
  return [...ORDER.filter((m) => parts.includes(m)), code].join("+");
}
export function keysOf(e, mac = IS_MAC) {
  if (!CODE.test(e.code ?? "")) return null;
  if (mac ? e.ctrlKey : e.metaKey) return null;
  const out = [];
  if (mac ? e.metaKey : e.ctrlKey) out.push("Mod");
  if (e.altKey) out.push("Alt");
  if (e.shiftKey) out.push("Shift");
  return [...out, e.code].join("+");
}
/** "Alt+KeyJ" -> "Alt+J", or "⌥J" on a Mac. */
export function keysText(keys, mac = IS_MAC) {
  if (!keys) return "";
  const parts = keys.split("+"), code = parts.pop();
  const key = NAME[code] ?? code.replace(/^(Key|Digit)/, "");
  const m = mac ? { Mod: "⌘", Alt: "⌥", Shift: "⇧" } : { Mod: "Ctrl", Alt: "Alt", Shift: "Shift" };
  return parts.map((p) => m[p]).concat(key).join(mac ? "" : "+");
}
const isSingle = (keys) => !!keys && !/^(Mod|Alt)/.test(keys);

export function registerShortcut(a) {
  actions.set(a.id, { group: "General", keys: "", typingIn: null, ...a });
  return () => actions.delete(a.id);
}
export function addShortcutProvider(fn) { providers.push(fn); }
/** From the settings: { id: keys or "" }, and whether keys without Ctrl/Alt/Cmd work. */
export function setCustomShortcuts(map, allowSingle = true) {
  custom = {};
  for (const [id, k] of Object.entries(map ?? {})) { const c = cleanKeys(k); if (c !== null) custom[id] = c; }
  single = allowSingle;
  for (const fn of [...subs]) fn();
}
export function onShortcuts(fn) { subs.add(fn); return () => subs.delete(fn); }
export const singleKeys = () => single;
export const shortcutOf = (id) => custom[id] ?? actions.get(id)?.keys ?? "";
export const known = (id) => actions.has(id);
export const shortcutText = (id) => keysText(shortcutOf(id));
export function allShortcuts() {
  const own = [...actions.values()].map((a) => ({ id: a.id, label: a.label, group: a.group, keys: shortcutOf(a.id), standard: a.keys, editable: a.fixed !== true, search: a.search ?? "", run: a.run, palette: a.palette !== false }));
  return own.concat(providers.flatMap((p) => p()));
}

/**
 * May `id` use these keys? -> null (yes), or why not: { hard: true, text } when it can never work,
 * { hard: false, id, text } when another action has them (you can move them over).
 */
export function conflict(keys, id = null) {
  const k = cleanKeys(keys);
  if (k === null) return { hard: true, text: "This key can't be used." };
  if (!k) return null;
  if (Object.hasOwn(TAKEN, k)) return { hard: true, text: `${keysText(k)} already ${TAKEN[k]}.` };
  const other = allShortcuts().find((a) => a.id !== id && a.keys && cleanKeys(a.keys) === k);
  return other ? { hard: other.editable === false, id: other.id, text: `${keysText(k)} is used for "${other.label}".` } : null;
}

const TEXT = "input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=color]), textarea, select, [contenteditable=true], [contenteditable='']";
export function handleKey(e) {
  if (capturing || e.defaultPrevented || e.repeat || e.isComposing) return false;
  const k = keysOf(e);
  if (!k || (!single && isSingle(k))) return false;
  const t = e.target, typing = t?.closest?.(TEXT);
  for (const a of actions.values()) {
    if (shortcutOf(a.id) !== k) continue;
    if (typing && !(a.typingIn && t.closest(a.typingIn)) && !(a.always && /^Mod/.test(k))) return false;
    if (isSingle(k) && t?.closest?.("[role=dialog], [role=menu]")) return false;
    if (a.when && !a.when()) return false;
    e.preventDefault();
    a.run(e);
    return true;
  }
  return false;
}
globalThis.window?.addEventListener?.("keydown", handleKey);

/** Wait for the next key press (the settings page). Resolves with the keys, "" for none, null when cancelled. */
export function captureKeys(target) {
  capturing = true;
  return new Promise((done) => {
    const end = (v) => { capturing = false; removeEventListener("keydown", down, true); target.removeEventListener("blur", blur); done(v); };
    const blur = () => end(null);
    const down = (e) => {
      if (/^(Control|Shift|Alt|Meta)$/.test(e.key)) return;
      if (e.key === "Tab") return end(null);          // let the keyboard user leave
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key === "Escape") return end(null);
      if (e.key === "Backspace" || e.key === "Delete") return end("");
      end(keysOf(e) ?? "?");
    };
    addEventListener("keydown", down, true);
    target.addEventListener("blur", blur);
  });
}
