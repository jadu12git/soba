// Timeframe picker: the timeframe buttons above the chart plus a dropdown with every timeframe,
// a search box, and favorites.
//
// Everything for this feature lives in this one file: its look (CSS), its HTML, the favorites and
// "recently used" memory, the search, and the keyboard handling. A page uses it like this:
//
//   <script type="module">
//     import { addTimeframePicker } from "/static/timeframe-picker.js";
//     const picker = addTimeframePicker(document.getElementById("tf-picker"), {
//       value: "1m",                         // the timeframe the chart starts on
//       onChange: (tf) => { ...switch the chart to tf... },
//     });
//   </script>
//
// How it works, in plain words:
//   * The bar shows your FAVORITE timeframes, then the ones you RECENTLY opened (that are not
//     already favorites). The one on the chart now is orange.
//   * The arrow button opens the dropdown with every timeframe Soba has, grouped into Minutes,
//     Hours and Days. Click one to open it on the chart.
//   * Click the star on a timeframe to add it to (or remove it from) your favorites. The pencil
//     button turns on edit mode: every timeframe shows its star, and a click toggles the favorite
//     instead of switching the chart. Handy on touch screens where there is no hover.
//   * The search box filters the list. It understands "5m", "5", "5 min", "1h", "1 hour", "4H",
//     "D", "1 day" and so on. Press Enter to open the first match.
//   * Favorites and recents are saved in the browser (localStorage), so they survive a reload.
//     They are only a display preference: nothing here talks to the server.

// ---- The timeframes Soba has -------------------------------------------------------------
// These must match the Timeframe enum in backend/src/soba/market/candles.py. The server only
// builds candles for these, so the picker can't offer anything else (yet).
export const TIMEFRAMES = [
  { code: "1m", group: "Minutes", label: "1 minute", minutes: 1 },
  { code: "5m", group: "Minutes", label: "5 minutes", minutes: 5 },
  { code: "15m", group: "Minutes", label: "15 minutes", minutes: 15 },
  { code: "30m", group: "Minutes", label: "30 minutes", minutes: 30 },
  { code: "1h", group: "Hours", label: "1 hour", minutes: 60 },
  { code: "4h", group: "Hours", label: "4 hours", minutes: 240 },
  { code: "1d", group: "Days", label: "1 day", minutes: 1440 },
];

// ---- Settings ------------------------------------------------------------------------------
const DEFAULT_FAVORITES = ["1m", "5m", "15m", "1h", "4h", "1d"]; // what a brand new user sees
const MAX_RECENTS = 3;                                           // non-favorites kept in the bar
const STORAGE_KEY = "soba.timeframePicker.v1";                   // where the browser saves them

// ---- The look (CSS) -----------------------------------------------------------------------
// Soba's colors are orange and white. The bar sits on the dark page header; the dropdown is a
// white card with orange highlights.
const CSS = `
  .tfp { --tfp-orange:var(--accent); --tfp-orange-dark:var(--accent-on-white); --tfp-orange-soft:var(--accent-wash);
    position:relative; display:flex; align-items:center; gap:2px; }
  .tfp-bar { display:flex; gap:2px; }
  .tfp button { font:inherit; cursor:pointer; }
  .tfp-quick { background:transparent; border:1px solid transparent; color:var(--tx0); border-radius:6px;
    padding:calc(5px*var(--d,1)) calc(9px*var(--d,1)); min-width:36px; }
  .tfp-quick:hover { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .tfp-quick.recent { color:var(--tx2); font-style:italic; }        /* recently used, not a favorite */
  .tfp-quick[aria-pressed="true"] { background:var(--tfp-orange); color:var(--on-accent); font-style:normal; }
  .tfp-toggle { display:grid; place-items:center; width:28px; height:30px; border-radius:6px;
    background:transparent; border:1px solid transparent; color:var(--tx0); padding:0; }
  .tfp-toggle:hover, .tfp-toggle[aria-expanded="true"] { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .tfp-toggle svg { width:14px; height:14px; transition:transform .15s; }
  .tfp-toggle[aria-expanded="true"] svg { transform:rotate(180deg); }
  .tfp button:focus-visible { outline:2px solid var(--tfp-orange); outline-offset:1px; }

  /* The dropdown: a white card under the bar. */
  .tfp-panel { position:absolute; top:calc(100% + 8px); left:0; z-index:20; width:300px;
    background:#fff; color:#1d1f24; border-radius:12px; padding:calc(14px*var(--d,1));
    box-shadow:0 12px 32px rgba(0,0,0,.45); border-top:3px solid var(--tfp-orange); }
  .tfp-panel[hidden] { display:none; }
  .tfp-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; }
  .tfp-head h2 { margin:0; font-size:calc(14px*var(--fs,1)); font-weight:600; }
  .tfp-edit { display:grid; place-items:center; width:30px; height:30px; border-radius:8px; padding:0;
    background:transparent; border:1px solid transparent; color:var(--tx4); }
  .tfp-edit:hover { background:var(--tfp-orange-soft); color:var(--tfp-orange-dark); }
  .tfp-edit[aria-pressed="true"] { background:var(--tfp-orange); color:var(--on-accent); }
  .tfp-edit svg { width:16px; height:16px; }
  .tfp-search { width:100%; box-sizing:border-box; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border-radius:8px; font:inherit;
    border:1px solid #d9dce2; background:#fafafa; color:#1d1f24; outline:none; }
  .tfp-search:focus { border-color:var(--tfp-orange); background:#fff; box-shadow:0 0 0 3px var(--tfp-orange-soft); }
  .tfp-hint { margin:8px 0 0; font-size:calc(12px*var(--fs,1)); color:var(--tx4); min-height:0; }
  .tfp-hint:empty { display:none; }
  .tfp-group h3 { margin:14px 0 6px; font-size:calc(11px*var(--fs,1)); font-weight:600; letter-spacing:.06em;
    text-transform:uppercase; color:#8a8f99; }
  .tfp-grid { display:grid; grid-template-columns:repeat(4, 1fr); gap:calc(6px*var(--d,1)); }
  .tfp-item { position:relative; padding:calc(8px*var(--d,1)) 0; border-radius:8px; border:1px solid var(--tx0);
    background:var(--tx0); color:#1d1f24; }
  .tfp-item:hover { border-color:var(--tfp-orange); background:var(--tfp-orange-soft); }
  .tfp-item.current { background:var(--tfp-orange); border-color:var(--tfp-orange); color:var(--on-accent); font-weight:600; }
  .tfp-item.match { box-shadow:0 0 0 2px var(--tfp-orange); }      /* what Enter will open */
  /* The star sits on the tile's top-right corner. Filled orange = favorite. Hollow stars only show
     on hover, keyboard focus, or in edit mode, so the list stays calm. */
  .tfp-star { position:absolute; top:-7px; right:-7px; width:20px; height:20px; padding:0; display:grid;
    place-items:center; border-radius:50%; border:none; background:#fff; color:var(--tx2);
    box-shadow:0 1px 3px rgba(0,0,0,.25); opacity:0; transition:opacity .12s; }
  .tfp-star svg { width:12px; height:12px; }
  .tfp-star[aria-pressed="true"] { color:var(--tfp-orange); opacity:1; }
  .tfp-cell:hover .tfp-star, .tfp-cell:focus-within .tfp-star, .tfp.editing .tfp-star { opacity:1; }
  .tfp-star:hover { color:var(--tfp-orange-dark); }
  .tfp-cell { position:relative; display:grid; }
  .tfp-cell[hidden] { display:none; }
  .tfp-group[hidden] { display:none; }
  .tfp.editing .tfp-item { border-style:dashed; }
  .tfp-foot { margin:12px 0 0; font-size:calc(11px*var(--fs,1)); color:#8a8f99; }
`;

const ICON_CHEVRON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
const ICON_PENCIL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>`;
const ICON_STAR = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>`;

// ---- Search: turn what the user typed into a timeframe code ------------------------------
// "5" -> "5m", "5 min" -> "5m", "1 hour" -> "1h", "4H" -> "4h", "d" / "day" -> "1d".
// Returns null when the text isn't a timeframe at all.
const UNIT_WORDS = {
  m: "m", min: "m", mins: "m", minute: "m", minutes: "m",
  h: "h", hr: "h", hrs: "h", hour: "h", hours: "h",
  d: "d", day: "d", days: "d",
};
export function parseTimeframe(text) {
  const match = String(text).trim().toLowerCase().match(/^(\d+)?\s*([a-z]*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  const amount = match[1] ? Number(match[1]) : 1;   // "D" means "1D", like TradingView
  const unit = match[2] ? UNIT_WORDS[match[2]] : "m"; // a bare number means minutes
  if (!unit || amount <= 0) return null;
  return amount + unit;
}

// Which timeframes should stay visible while the user is typing? Matches on the code ("15m")
// and on the label ("15 minutes"), so typing "15", "15m", "hour" or "day" all work.
export function filterTimeframes(text, list = TIMEFRAMES) {
  const q = String(text).trim().toLowerCase();
  if (!q) return list.slice();
  const exact = parseTimeframe(q);
  return list.filter((tf) => tf.code === exact || tf.code.startsWith(q) || tf.label.includes(q));
}

// ---- Saved preferences (favorites + recents) --------------------------------------------
function loadPrefs(storage) {
  const known = new Set(TIMEFRAMES.map((t) => t.code));
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY) || "null");
    if (saved && Array.isArray(saved.favorites) && Array.isArray(saved.recents)) {
      // Drop anything the server no longer offers, so an old save can't break the bar.
      return {
        favorites: saved.favorites.filter((c) => known.has(c)),
        recents: saved.recents.filter((c) => known.has(c)),
      };
    }
  } catch { /* broken or blocked storage: fall through to the defaults */ }
  return { favorites: DEFAULT_FAVORITES.slice(), recents: [] };
}
function savePrefs(storage, prefs) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch { /* private mode: just don't save */ }
}

function addStylesOnce() {
  if (document.getElementById("timeframe-picker-css")) return;
  const style = document.createElement("style");
  style.id = "timeframe-picker-css";
  style.textContent = CSS;
  document.head.appendChild(style);
}

// Sort codes by length of time, so the bar always reads short to long: 1m 5m 15m 1h ...
const ORDER = new Map(TIMEFRAMES.map((t, i) => [t.code, i]));
const byLength = (a, b) => ORDER.get(a) - ORDER.get(b);

// ---- Putting it together ------------------------------------------------------------------

/**
 * Build the timeframe picker inside `container`.
 * @param container  an empty element in the page header
 * @param options    { value: starting timeframe code, onChange(code): called when the user picks one,
 *                     storage: where to save favorites (defaults to localStorage) }
 * @returns { get value(), select(code), favorites(), recents() }
 */
export function addTimeframePicker(container, { value = "1m", onChange = () => {}, storage = window.localStorage } = {}) {
  addStylesOnce();
  const prefs = loadPrefs(storage);
  let current = value;
  let editing = false;

  container.classList.add("tfp");
  container.innerHTML = `
    <div class="tfp-bar" role="group" aria-label="Favorite and recent timeframes"></div>
    <button class="tfp-toggle" type="button" aria-haspopup="dialog" aria-expanded="false"
      aria-controls="tfp-panel" title="All timeframes" aria-label="All timeframes">${ICON_CHEVRON}</button>
    <div class="tfp-panel" id="tfp-panel" role="dialog" aria-label="Chart timeframe" hidden>
      <div class="tfp-head">
        <h2>Chart timeframe</h2>
        <button class="tfp-edit" type="button" aria-pressed="false" title="Edit favorites"
          aria-label="Edit favorites">${ICON_PENCIL}</button>
      </div>
      <input class="tfp-search" type="search" placeholder="Search: 5m, 1h, 1D" aria-label="Search timeframes"
        autocomplete="off" spellcheck="false">
      <p class="tfp-hint" aria-live="polite"></p>
      <div class="tfp-groups"></div>
      <p class="tfp-foot">Star a timeframe to keep it in the bar.</p>
    </div>`;
  const bar = container.querySelector(".tfp-bar");
  const toggle = container.querySelector(".tfp-toggle");
  const panel = container.querySelector(".tfp-panel");
  const editBtn = container.querySelector(".tfp-edit");
  const search = container.querySelector(".tfp-search");
  const hint = container.querySelector(".tfp-hint");
  const groups = container.querySelector(".tfp-groups");

  // Build the dropdown's tiles once. Each tile = the timeframe button + its star button.
  for (const name of [...new Set(TIMEFRAMES.map((t) => t.group))]) {
    const section = document.createElement("div");
    section.className = "tfp-group";
    section.dataset.group = name;
    section.innerHTML = `<h3>${name}</h3><div class="tfp-grid"></div>`;
    const grid = section.querySelector(".tfp-grid");
    for (const tf of TIMEFRAMES.filter((t) => t.group === name)) {
      const cell = document.createElement("div");
      cell.className = "tfp-cell";
      cell.dataset.tf = tf.code;
      cell.innerHTML = `
        <button class="tfp-item" type="button" data-tf="${tf.code}" title="${tf.label}">${tf.code}</button>
        <button class="tfp-star" type="button" data-star="${tf.code}" aria-pressed="false">${ICON_STAR}</button>`;
      grid.appendChild(cell);
    }
    groups.appendChild(section);
  }

  // ---- Drawing: make the HTML match the current state ----------------------------------
  function barCodes() {
    const favs = prefs.favorites.slice().sort(byLength);
    const extra = prefs.recents.filter((c) => !favs.includes(c));
    // The chart's current timeframe always shows, even if it's neither a favorite nor recent.
    if (!favs.includes(current) && !extra.includes(current)) extra.unshift(current);
    return { favs, extra: extra.slice(0, MAX_RECENTS).sort(byLength) };
  }

  function renderBar() {
    const { favs, extra } = barCodes();
    bar.innerHTML = "";
    for (const code of [...favs, ...extra]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tfp-quick" + (favs.includes(code) ? "" : " recent");
      b.dataset.tf = code;
      b.textContent = code;
      b.title = TIMEFRAMES.find((t) => t.code === code).label + (favs.includes(code) ? "" : " (recent)");
      b.setAttribute("aria-pressed", String(code === current));
      bar.appendChild(b);
    }
  }

  function renderPanel() {
    for (const cell of groups.querySelectorAll(".tfp-cell")) {
      const code = cell.dataset.tf;
      const fav = prefs.favorites.includes(code);
      const label = TIMEFRAMES.find((t) => t.code === code).label;
      cell.querySelector(".tfp-item").classList.toggle("current", code === current);
      const star = cell.querySelector(".tfp-star");
      star.setAttribute("aria-pressed", String(fav));
      star.setAttribute("aria-label", (fav ? "Remove " : "Add ") + label + (fav ? " from favorites" : " to favorites"));
      star.title = fav ? "Remove from favorites" : "Add to favorites";
    }
    container.classList.toggle("editing", editing);
    editBtn.setAttribute("aria-pressed", String(editing));
    editBtn.title = editing ? "Done editing" : "Edit favorites";
  }

  // Filter the tiles while typing, and mark the first match (that's what Enter opens).
  function applySearch() {
    const shown = new Set(filterTimeframes(search.value).map((t) => t.code));
    for (const cell of groups.querySelectorAll(".tfp-cell")) {
      cell.hidden = !shown.has(cell.dataset.tf);
      cell.querySelector(".tfp-item").classList.remove("match");
    }
    for (const section of groups.querySelectorAll(".tfp-group")) {
      section.hidden = !section.querySelector(".tfp-cell:not([hidden])");
    }
    const first = groups.querySelector(".tfp-cell:not([hidden]) .tfp-item");
    if (search.value.trim() && first) first.classList.add("match");
    if (search.value.trim() && !first) {
      const wanted = parseTimeframe(search.value);
      hint.textContent = wanted
        ? `Soba doesn't have ${wanted} charts yet. Try ${TIMEFRAMES.map((t) => t.code).join(", ")}.`
        : "Type a timeframe like 5m, 1h or 1D.";
    } else {
      hint.textContent = "";
    }
  }

  function render() { renderBar(); renderPanel(); }

  // ---- Actions ---------------------------------------------------------------------------
  function select(code) {
    if (!TIMEFRAMES.some((t) => t.code === code)) return;
    const changed = code !== current;
    current = code;
    // Remember it as recently used (most recent first). Favorites are already in the bar.
    prefs.recents = [code, ...prefs.recents.filter((c) => c !== code)].slice(0, MAX_RECENTS + DEFAULT_FAVORITES.length);
    savePrefs(storage, prefs);
    render();
    if (changed) onChange(code);
  }

  function toggleFavorite(code) {
    prefs.favorites = prefs.favorites.includes(code)
      ? prefs.favorites.filter((c) => c !== code)
      : [...prefs.favorites, code];
    savePrefs(storage, prefs);
    render();
  }

  function open() {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    search.value = "";
    applySearch();
    renderPanel();
    // On a narrow window the card could stick out past the right edge. If so, line it up with
    // the right side of the picker instead of the left.
    panel.style.left = "0"; panel.style.right = "auto";
    if (panel.getBoundingClientRect().right > window.innerWidth - 8) { panel.style.left = "auto"; panel.style.right = "0"; }
    search.focus();
  }
  function close({ returnFocus = false } = {}) {
    if (panel.hidden) return;
    panel.hidden = true;
    editing = false;
    toggle.setAttribute("aria-expanded", "false");
    renderPanel();
    if (returnFocus) toggle.focus();
  }

  // ---- Events ----------------------------------------------------------------------------
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tf]");
    if (b) select(b.dataset.tf);
  });
  toggle.addEventListener("click", () => (panel.hidden ? open() : close()));
  editBtn.addEventListener("click", () => { editing = !editing; renderPanel(); });
  groups.addEventListener("click", (e) => {
    const star = e.target.closest("[data-star]");
    if (star) { toggleFavorite(star.dataset.star); return; }
    const item = e.target.closest(".tfp-item");
    if (!item) return;
    if (editing) { toggleFavorite(item.dataset.tf); return; } // edit mode: tiles toggle favorites
    select(item.dataset.tf);
    close();
  });
  search.addEventListener("input", applySearch);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const first = groups.querySelector(".tfp-cell:not([hidden]) .tfp-item");
    if (first) { select(first.dataset.tf); close({ returnFocus: true }); }
  });
  // Escape closes the dropdown; so does a click anywhere outside it.
  container.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) { e.preventDefault(); close({ returnFocus: true }); }
  });
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !container.contains(e.target)) close();
  });

  render();
  return {
    get value() { return current; },
    select,
    favorites: () => prefs.favorites.slice(),
    recents: () => prefs.recents.slice(),
  };
}
