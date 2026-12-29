// Market picker: the small "Markets" button at the left of the chart's top bar.
//
// It used to be a <select> that showed the full market name ("Global market (simulated)"), which
// took a lot of room. Now the button only says "Markets"; clicking it opens a small card that lists
// the markets (Global market, Practice demo at 60x, ...) with the current one highlighted.
// The banner at the top of the page already says everything in Soba is simulated, so the names
// don't repeat it.
//
// Usage (see demo.html):
//   const picker = addMarketPicker(document.getElementById("market-picker"), {
//     markets: [{ id: "global", name: "Global market" }, ...],
//     value: "global",
//     onChange: (id) => { ... },
//   });
//   picker.value   // the market shown now

// Same look as the chart type and timeframe pickers: a quiet button on the dark header, and a white
// card with an orange top edge.
const CSS = `
  .mkp { --mkp-orange:var(--accent); --mkp-orange-soft:var(--accent-wash); position:relative; display:flex; }
  .mkp-toggle { display:flex; align-items:center; gap:calc(5px*var(--d,1)); height:30px; padding:0 calc(6px*var(--d,1)) 0 calc(8px*var(--d,1)); border-radius:6px;
    background:transparent; border:1px solid transparent; color:var(--tx0); cursor:pointer; font:inherit; font-size:calc(13px*var(--fs,1)); }
  .mkp-toggle:hover, .mkp-toggle[aria-expanded="true"] { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .mkp-toggle:focus-visible { outline:2px solid var(--mkp-orange); outline-offset:1px; }
  .mkp-toggle .mkp-globe { width:16px; height:16px; color:var(--mkp-orange); }
  .mkp-toggle .mkp-chev { width:12px; height:12px; transition:transform .15s; }
  .mkp-toggle[aria-expanded="true"] .mkp-chev { transform:rotate(180deg); }
  .mkp svg { fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; flex:none; }

  /* position:fixed so the card floats above the chart canvas instead of being clipped by it. */
  .mkp-panel { position:fixed; z-index:30; width:240px; background:#fff; color:#1d1f24; border-radius:12px;
    padding:calc(6px*var(--d,1)); box-shadow:0 12px 32px rgba(0,0,0,.45); border-top:3px solid var(--mkp-orange); }
  .mkp-panel[hidden] { display:none; }
  .mkp-panel h3 { margin:4px 10px 6px; font-size:calc(11px*var(--fs,1)); font-weight:600; color:#8a8f99; text-transform:uppercase; letter-spacing:.04em; }
  .mkp-item { display:flex; align-items:center; width:100%; padding:calc(8px*var(--d,1)) calc(10px*var(--d,1)); border:none; border-radius:8px;
    background:transparent; color:#1d1f24; font:inherit; font-size:calc(13px*var(--fs,1)); text-align:left; cursor:pointer; }
  .mkp-item:hover, .mkp-item:focus-visible { background:var(--mkp-orange-soft); outline:none; }
  .mkp-item[aria-checked="true"] { background:var(--mkp-orange); color:#fff; font-weight:600; }
`;

const GLOBE = '<svg class="mkp-globe" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
const CHEVRON = '<svg class="mkp-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function addStylesOnce() {
  if (document.getElementById("mkp-styles")) return;
  const style = document.createElement("style");
  style.id = "mkp-styles";
  style.textContent = CSS;
  document.head.appendChild(style);
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function addMarketPicker(container, { markets, value, onChange = () => {} }) {
  addStylesOnce();
  let current = value ?? markets[0]?.id;
  container.classList.add("mkp");
  container.innerHTML = `
    <button class="mkp-toggle" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="mkp-panel">${GLOBE}<span>Markets</span>${CHEVRON}</button>
    <div class="mkp-panel" id="mkp-panel" hidden>
      <h3 id="mkp-title">Markets</h3>
      <div class="mkp-menu" role="menu" aria-labelledby="mkp-title">
        ${markets.map((m) => `<button type="button" class="mkp-item" role="menuitemradio" tabindex="-1" data-id="${escapeHtml(m.id)}" aria-checked="false">${escapeHtml(m.name)}</button>`).join("")}
      </div>
    </div>`;
  const toggle = container.querySelector(".mkp-toggle");
  const panel = container.querySelector(".mkp-panel");
  const items = () => [...panel.querySelectorAll(".mkp-item")];
  const nameOf = (id) => markets.find((m) => m.id === id)?.name ?? id;

  function render() {
    for (const b of items()) b.setAttribute("aria-checked", String(b.dataset.id === current));
    // The button only says "Markets"; hovering it (or a screen reader) tells you which one is open.
    toggle.title = `Market: ${nameOf(current)}`;
    toggle.setAttribute("aria-label", `Markets. Current: ${nameOf(current)}`);
  }

  // Under the button, always inside the window.
  function place() {
    const r = toggle.getBoundingClientRect();
    const width = Math.min(240, window.innerWidth - 16);
    panel.style.width = width + "px";
    panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + "px";
    panel.style.top = r.bottom + 6 + "px";
  }

  function open({ focus = "current" } = {}) {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    render(); place();
    const list = items();
    (focus === "last" ? list[list.length - 1] : list.find((b) => b.dataset.id === current) ?? list[0])?.focus();
  }
  function close({ returnFocus = false } = {}) {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (returnFocus) toggle.focus();
  }
  function select(id) {
    if (id === current) return;
    current = id;
    render();
    onChange(id);
  }

  toggle.addEventListener("click", () => (panel.hidden ? open() : close()));
  toggle.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); open(); }
    if (e.key === "ArrowUp") { e.preventDefault(); open({ focus: "last" }); }
  });
  panel.addEventListener("click", (e) => {
    const b = e.target.closest(".mkp-item");
    if (!b) return;
    close({ returnFocus: true });
    select(b.dataset.id);
  });
  panel.addEventListener("keydown", (e) => {
    const list = items();
    const i = list.indexOf(document.activeElement);
    const go = (j) => { e.preventDefault(); list[(j + list.length) % list.length].focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
  });
  // Escape, a click outside, or resizing the window closes the card.
  container.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) { e.preventDefault(); close({ returnFocus: true }); }
  });
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !container.contains(e.target)) close();
  });
  window.addEventListener("resize", () => { if (!panel.hidden) place(); });

  render();
  return {
    get value() { return current; },
    /** The page changed the market itself (for example to a challenge's own market, which isn't in
        the list): show that without calling onChange. */
    set(id, name) {
      current = id;
      render();
      if (name) { toggle.title = `Market: ${name}`; toggle.setAttribute("aria-label", `Markets. Current: ${name}`); }
    },
  };
}
