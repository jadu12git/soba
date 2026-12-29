// The gear's panel in the right sidebar: the settings people change most, without leaving the
// chart, and the way to everything else.

import { esc } from "../marketwatch/ui.js";
import { settingRow } from "./controls.js";
import { PRESETS } from "./workspaces.js";
import { speedName } from "./practice.js";
import { shortcutText } from "../shortcuts.js";

const GROUPS = [["Look", ["appearance.theme", "appearance.density", "appearance.font_scale"]], ["Chart", ["chart.grid", "chart.crosshair"]], ["On screen", ["layout.drawing_toolbar", "layout.trading_panel"]], ["Trading", ["trading.one_click", "trading.confirm_submit"]], ["Messages", ["notifications.trades", "notifications.sound"]], ["Accessibility", ["accessibility.motion", "accessibility.contrast"]]];

export function createQuick(el, env) {
  const { store, ws, practice, registry } = env, rows = [];
  el.classList.add("st");
  el.innerHTML = `<header><h2>Quick settings</h2><button type="button" class="jr-ibtn find">Search</button></header><div class="body"><div class="hello"></div><h3>Workspace</h3><div class="wsp"></div><div class="spd"></div></div><footer><button type="button" class="jr-btn all">All settings</button><p class="st-state" role="status" style="margin:6px 0 0"></p></footer>`;
  const body = el.querySelector(".body"), state = el.querySelector(".st-state");
  // Everything marked "quick" in the registry is here, also one that is added later.
  const seen = new Set(GROUPS.flatMap(([, ids]) => ids)), rest = registry.settings.filter((s) => s.quick && !seen.has(s.id)).map((s) => s.id);
  for (const [title, ids] of rest.length ? [...GROUPS, ["More", rest]] : GROUPS) {
    body.append(Object.assign(document.createElement("h3"), { textContent: title }));
    for (const id of ids) { const r = settingRow(store.defs.get(id), env, { compact: true }); rows.push(r); body.append(r); }
  }
  el.querySelector(".all").onclick = () => env.open({ category: "general" });
  el.querySelector(".find").onclick = () => env.open({}, true);

  function top() {
    const cur = ws.current(), box = el.querySelector(".wsp");
    if (!box.contains(document.activeElement)) {
      box.innerHTML = `<div class="st-row compact"><select aria-label="Workspace" style="flex:1"><option value="">${cur ? "" : "My present arrangement"}</option>${ws.list().length ? `<optgroup label="Yours">${ws.list().map((d) => `<option value="${d.id}"${cur?.id === d.id ? " selected" : ""}>${esc(d.name)}${cur?.id === d.id && cur.changed ? " (changed)" : ""}</option>`).join("")}</optgroup>` : ""}<optgroup label="Ready-made">${PRESETS.map((p) => `<option value="preset:${p.id}"${cur?.id === `preset:${p.id}` ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup></select><button type="button" class="jr-ibtn">Manage</button></div>`;
      box.querySelector("select").className = "sel";
      box.querySelector("select").onchange = async (e) => { const id = e.target.value; e.target.blur(); if (!id) return; try { const r = await ws.open(id); env.say(`${r.name} is on screen.`, "info", { action: { label: "Undo", run: () => ws.back() } }); } catch (x) { env.say(x.message, "warn"); } };
      box.querySelector("button").onclick = () => env.open({ panel: "workspaces" });
    }
    // Speed: only where you may change it.
    const m = practice.current(), spd = el.querySelector(".spd");
    spd.innerHTML = `<h3>Market speed</h3>${m ? `<div class="st-row compact"><div class="st-txt">${esc(m.name)}: ${m.paused ? "paused" : speedName(m.speed)}</div><button type="button" class="jr-ibtn" data-a="p">${m.paused ? "Continue" : "Pause"}</button></div><p class="st-small">Speed and steps are in the bar above the chart.</p>` : `<p class="st-small">This market runs at a fixed speed for everybody. In a practice market of your own you can pause it, step through it and change its speed.</p><button type="button" class="jr-ibtn" data-a="n">Practice markets</button>`}`;
    spd.onclick = (e) => { const a = e.target.closest("[data-a]")?.dataset.a; if (a === "p") practice.control(m.id, { paused: !m.paused }); if (a === "n") env.open({ panel: "practice_markets" }); };
    const h = el.querySelector(".hello");
    h.innerHTML = store.get("app.onboarding") ? "" : '<div class="st-mini" style="margin-top:10px"><b>New here?</b><span>Five short questions set SOBA up for you.</span><div class="st-btns" style="margin:0"><button type="button" class="jr-btn" data-g="go">Start</button><button type="button" class="jr-ibtn" data-g="no">Not now</button></div></div>';
    h.onclick = (e) => { const g = e.target.closest("[data-g]")?.dataset.g; if (g === "go") env.guide(); if (g === "no") store.set({ "app.onboarding": "skipped" }); };
    const s = store.status;
    state.textContent = { loading: "Loading…", saving: "Saving…", saved: `✓ Saved${shortcutText("app.palette") ? `. ${shortcutText("app.palette")} finds any command` : ""}`, offline: "No connection. Changes wait in this browser.", problem: "The server can't save settings now. Changes wait here." }[s.state];
    state.classList.toggle("warn", s.state === "offline" || s.state === "problem");
  }
  top();
  store.onChange((changed) => { for (const r of rows) r.sync(changed.has(r.dataset.setting)); top(); });
  ws.onChange(top); practice.onChange(top);
  return { top };
}
