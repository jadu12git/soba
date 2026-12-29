// Favorites bar: a small row at the top left of the chart with the tools you starred in the
// toolbar menus, so the ones you use most are one click away. The × hides the bar; starring
// another tool brings it back.

import { getTool } from "./registry.js";
import { esc } from "./toolbar.js";

const CSS = `
  .drw-fav { position:absolute; z-index:5; left:10px; top:8px; display:flex; align-items:center; gap:2px; padding:calc(3px*var(--d,1)); border-radius:8px;
    background:color-mix(in srgb, var(--bg3) 95%, transparent); border:1px solid var(--bg6); box-shadow:0 4px 14px rgba(0,0,0,.35); }
  .drw-fav[hidden] { display:none; }
  .drw-fav button { width:30px; height:28px; display:grid; place-items:center; border:none; border-radius:6px; background:transparent; color:var(--tx1); cursor:pointer; padding:0; }
  .drw-fav button:hover { background:color-mix(in srgb, var(--ink) 8%, transparent); color:var(--ink); }
  .drw-fav button.on { color:var(--accent-fg); background:color-mix(in srgb, var(--accent) 12%, transparent); }
  .drw-fav button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  .drw-fav svg { width:22px; height:22px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .drw-fav .x { width:18px; color:var(--tx4); font-size:calc(14px*var(--fs,1)); }
`;

export function createFavoritesBar(wrap, { controller, prefs, shortcutText }) {
  if (!document.getElementById("drawings-fav-css")) {
    const s = document.createElement("style"); s.id = "drawings-fav-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const bar = document.createElement("div");
  bar.className = "drw-fav";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Favorite drawing tools");
  for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick"]) bar.addEventListener(ev, (e) => e.stopPropagation());
  wrap.appendChild(bar);

  let key = "";
  function refresh() {
    const p = prefs.get();
    const favs = p.favorites.map(getTool).filter(Boolean);
    bar.hidden = !favs.length || !p.favoritesBar;
    const next = JSON.stringify([favs.map((t) => t.id), controller.tool, favs.map((t) => shortcutText(t.id))]);
    if (next === key) return;
    key = next;
    bar.innerHTML = favs.map((t) => {
      const k = shortcutText(t.id);
      const label = `${t.name}${k ? ` (${k})` : ""}`;
      return `<button type="button" data-id="${esc(t.id)}" class="${controller.tool === t.id ? "on" : ""}" aria-pressed="${controller.tool === t.id}" aria-label="${esc(label)}" title="${esc(label)}"><svg viewBox="0 0 28 28" aria-hidden="true">${t.icon}</svg></button>`;
    }).join("") + `<button type="button" class="x" aria-label="Hide favorites bar" title="Hide favorites bar (star a tool to show it again)">×</button>`;
    for (const b of bar.querySelectorAll("[data-id]")) {
      b.onclick = () => {
        const id = b.dataset.id;
        if (controller.tool === id) controller.setTool(prefs.get().cursor);
        else controller.setTool(id, id === "symbol" ? { symbol: prefs.get().symbol } : {});
      };
    }
    bar.querySelector(".x").onclick = () => prefs.set({ favoritesBar: false });
  }
  refresh();
  return { el: bar, refresh };
}
