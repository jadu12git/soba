// Panels for how things look: workspaces, chart templates, drawing styles, indicator templates,
// shortcuts, and the short information panels.

import { esc } from "../marketwatch/ui.js";
import { openDialog } from "../journal/ui.js";
import { realTime } from "../format.js";
import { allShortcuts, captureKeys, conflict, keysText } from "../shortcuts.js";
import { allTools, getTool } from "../drawings/registry.js";
import { CARDS } from "../analytics/model.js";
import { PRESETS } from "./workspaces.js";
import { importFile } from "./personal.js";

const nameDialog = (title, value, onOk, extra = "") => openDialog(title, `<label class="f">Name<input type="text" name="n" maxlength="60" value="${esc(value)}"></label>${extra}`, { onOk: (r) => { const n = r.querySelector("[name=n]").value.trim(); if (!n) throw new Error("Give it a name."); return onOk(n, r); } });
const buttons = (el, map, say) => { el.onclick = async (e) => { const b = e.target.closest("button[data-a]"); if (!b) return; try { await map[b.dataset.a]?.(b.closest("[data-id]")?.dataset.id, b); } catch (x) { say(x.message, "warn"); } }; };

export async function workspacesPanel(el, env) {
  const { ws, say } = env;
  if (!ws.loaded) await ws.load();
  const switchTo = async (id) => { const r = await ws.open(id); say(`${r.name} is on screen. Orders, positions and drawings are unchanged.`, "info", { action: { label: "Undo", run: () => ws.back() } }); };
  const draw = () => {
    if (!el.isConnected) return;
    const cur = ws.current(), mine = ws.list();
    el.innerHTML = `<p>${cur ? `Now: <b>${esc(cur.name)}</b>${cur.changed ? ", changed since you saved it" : ""}.` : "Now: your own arrangement, not saved under a name."} A workspace remembers bars and panels, chart look, timeframe, chart type and indicators. It never contains orders, positions, drawings or permissions.</p>
      <div class="st-btns"><button type="button" class="jr-btn" data-a="save">Save as a new workspace</button>${cur?.changed ? '<button type="button" class="jr-ibtn" data-a="update">Save the changes</button><button type="button" class="jr-ibtn" data-a="restore">Go back to the saved version</button>' : ""}<label class="jr-ibtn" style="cursor:pointer">Load a shared one…<input type="file" accept=".json,application/json" class="sr"></label></div><div class="found"></div>
      <h3>Yours</h3><div class="st-list">${mine.map((d) => `<div class="st-item${cur?.id === d.id ? " now" : ""}" data-id="${d.id}"><div class="grow"><b>${esc(d.name)}</b>${d.is_default ? ' <span class="st-tag">Opens with SOBA</span>' : ""}<br><small>${esc(d.data.timeframe ?? "")} ${esc(d.data.symbol ?? "")} ${d.data.indicators?.instances?.length ?? 0} indicators. Saved ${esc(realTime(d.updated_at, "full"))}</small></div>
        <button type="button" class="jr-btn" data-a="open">Switch</button><button type="button" class="jr-ibtn" data-a="more" aria-haspopup="true">More</button></div>`).join("") || '<p class="ch-empty">None yet. Arrange SOBA the way you like it, then save it here.</p>'}</div>
      <h3>Ready-made</h3><div class="st-list">${PRESETS.map((p) => `<div class="st-item${cur?.id === `preset:${p.id}` ? " now" : ""}" data-id="preset:${p.id}"><div class="grow"><b>${esc(p.name)}</b><br><small>${esc(p.about)}</small></div><button type="button" class="jr-btn ghost" data-a="open">Use</button><button type="button" class="jr-ibtn" data-a="copy">Make my copy</button></div>`).join("")}</div>`;
    el.querySelector("input[type=file]").onchange = async (e) => { const f = e.target.files[0]; if (f) await importFile(env, f, el.querySelector(".found")); };
  };
  buttons(el, {
    save: () => nameDialog("Save this arrangement", "My workspace", (n, r) => ws.create("workspace", n, ws.capture({ symbol: r.querySelector("[name=sy]").checked })), `<label class="ck" style="display:flex;gap:8px"><input type="checkbox" name="sy"> Also the instrument (${esc(env.app.state.symbol)})</label>`),
    update: () => { const c = ws.current(); return ws.change(c.id, { data: ws.capture({ symbol: "symbol" in ws.get(c.id).data }) }).then(() => say("Saved.")); },
    restore: () => ws.open(ws.current().id), open: switchTo,
    copy: (id) => nameDialog("Make my copy", PRESETS.find((p) => `preset:${p.id}` === id).name, (n) => ws.create("workspace", n, ws.presetData(id.slice(7)), true)),
    more: (id) => moreDialog(env, id),
  }, say);
  draw();
  const a = ws.onChange(draw), b = env.store.onChange((c) => { if (c.size) draw(); });
  return { destroy() { a(); b(); } };
}
function moreDialog(env, id) {
  const { ws, say } = env, d = ws.get(id);
  const { root, close } = openDialog(d.name, `<div class="st-list">${[["name", "Rename"], ["dup", "Duplicate"], ["def", d.is_default ? "Don't open SOBA with it" : "Open SOBA with it"], ["share", "Save as a file to share"], ["del", "Delete"]].map(([k, l]) => `<button type="button" class="jr-ibtn${k === "del" ? " danger" : ""}" style="margin-bottom:6px;text-align:left" data-k="${k}">${l}</button>`).join("")}</div>`, { cancelLabel: "Close" });
  root.onclick = async (e) => {
    const k = e.target.closest("[data-k]")?.dataset.k;
    if (!k) return;
    close();
    try {
      if (k === "name") nameDialog("Rename", d.name, (n) => ws.change(id, { name: n }));
      if (k === "dup") { const cur = env.store.get("app.active_workspace"); await ws.create("workspace", d.name, d.data, true); await env.store.set({ "app.active_workspace": cur }); }
      if (k === "def") { await ws.change(id, { is_default: !d.is_default }); say(d.is_default ? "SOBA opens the way you left it." : `SOBA opens with ${d.name} on every device.`); }
      if (k === "share") env.save(`${d.name.replace(/[^\w -]+/g, "").trim() || "workspace"}.soba.json`, ws.shareFile(id));
      if (k === "del") openDialog(`Delete ${d.name}?`, "<p>What is on screen now stays as it is. Trades and drawings are not affected.</p>", { okLabel: "Delete", onOk: () => ws.remove(id) });
    } catch (x) { say(x.message, "warn"); }
  };
}

export async function chartTemplatesPanel(el, env) {
  const { ws, say } = env;
  if (!ws.loaded) await ws.load();
  const draw = () => {
    if (!el.isConnected) return;
    el.innerHTML = `<p>Colors, grid, scales and crosshair. The instrument, the timeframe, indicators and drawings stay as they are.</p><div class="st-list">${ws.list("chart_template").map((d) => `<div class="st-item" data-id="${d.id}"><div class="grow"><b>${esc(d.name)}</b></div><button type="button" class="jr-btn" data-a="use">Use</button><button type="button" class="jr-ibtn" data-a="update">Replace with the present look</button><button type="button" class="jr-ibtn" data-a="name">Rename</button><button type="button" class="jr-ibtn danger" data-a="del">Delete</button></div>`).join("") || '<p class="ch-empty">None yet.</p>'}</div><div class="st-btns"><button type="button" class="jr-btn ghost" data-a="save">Save the present look</button></div>`;
  };
  buttons(el, {
    save: () => nameDialog("Save the chart look", "My chart", (n) => ws.create("chart_template", n, { values: ws.templateValues() })), use: (id) => ws.applyTemplate(id).then(() => say("The template is in use.")),
    update: (id) => ws.change(id, { data: { values: ws.templateValues() } }).then(() => say("Replaced.")), name: (id) => nameDialog("Rename", ws.get(id).name, (n) => ws.change(id, { name: n })),
    del: (id) => openDialog(`Delete ${ws.get(id).name}?`, "<p>The chart keeps its present look.</p>", { okLabel: "Delete", onOk: () => ws.remove(id) }),
  }, say);
  draw();
  return { destroy: ws.onChange(draw) };
}

export function indicatorTemplatesPanel(el, env) {
  const { app, say, store } = env, st = app.indicators.state;
  const draw = () => {
    if (!el.isConnected) return;
    const names = Object.keys(st.templates), n = st.layout().instances.length;
    el.innerHTML = `<div class="st-list">${names.map((k) => `<div class="st-item" data-id="${esc(k)}"><div class="grow"><b>${esc(k)}</b><br><small>${st.templates[k].instances.map((i) => esc(i.id.toUpperCase().replaceAll("_", " "))).join(", ") || "Empty"}</small></div><button type="button" class="jr-btn" data-a="replace">Use instead</button><button type="button" class="jr-ibtn" data-a="add">Add to the chart</button><button type="button" class="jr-ibtn" data-a="name">Rename</button><button type="button" class="jr-ibtn danger" data-a="del">Delete</button></div>`).join("") || '<p class="ch-empty">None yet.</p>'}</div>
      <div class="st-btns"><button type="button" class="jr-btn ghost" data-a="save"${n ? "" : " disabled"}>Save the ${n} indicator${n === 1 ? "" : "s"} on the chart</button></div>`;
  };
  const use = (id, add) => { const r = st.applyLayout(st.templates[id], { add }); say(`${r.added} indicator${r.added === 1 ? "" : "s"} ${add ? "added" : "on the chart"}.${r.skipped ? ` ${r.skipped} already there with the same settings, or no room.` : ""}`); };
  buttons(el, {
    save: () => nameDialog("Save the indicators", "My indicators", (n) => { if (n in st.templates) throw new Error("You already have one with this name."); if (st.saveTemplate(n) === false) throw new Error("This name can't be used."); }),
    replace: (id) => use(id, false), add: (id) => use(id, true), del: (id) => openDialog(`Delete ${id}?`, "<p>The chart doesn't change.</p>", { okLabel: "Delete", async onOk() { st.deleteTemplate(id); } }),
    name: (id) => nameDialog("Rename", id, (n) => { if (!st.renameTemplate(id, n)) throw new Error("This name is taken or can't be used."); }),
  }, say);
  draw(); st.onChange(draw);
}
export function strategiesPanel(el) { el.innerHTML = '<p>SOBA has no strategy tester yet, so there is no commission, slippage or capital to set for one. Your written setups live in the Journal\'s playbook.</p>'; }

const toolName = (id) => getTool(id)?.name ?? id;
export function drawingStylesPanel(el, env) {
  const { app, say } = env, dp = app.drawings.prefs;
  const draw = () => {
    if (!el.isConnected) return;
    const p = dp.get(), rows = [...Object.keys(p.styles ?? {}).map((t) => ["styles", t, `${toolName(t)}: default for new ones`]), ...Object.entries(p.stylePresets ?? {}).flatMap(([t, m]) => Object.keys(m).map((n) => ["stylePresets", `${t}|${n}`, `${toolName(t)}: ${n}`])), ...Object.keys(p.fibPresets ?? {}).map((n) => ["fibPresets", n, `Fibonacci levels: ${n}`])];
    el.innerHTML = `<p>Save a style in the settings of any drawing. A saved default of a tool comes before the color and width above. Deleting one here never changes a drawing.</p><div class="st-list">${rows.map(([k, id, l]) => `<div class="st-item" data-id="${esc(id)}" data-k="${k}"><div class="grow">${esc(l)}</div><button type="button" class="jr-ibtn" data-a="del">Delete</button></div>`).join("") || '<p class="ch-empty">None yet.</p>'}</div>`;
  };
  buttons(el, { del(id, b) { const k = b.closest("[data-k]").dataset.k, v = structuredClone(dp.get()[k]); if (k === "stylePresets") { const [t, ...n] = id.split("|"); delete v[t][n.join("|")]; if (!Object.keys(v[t]).length) delete v[t]; } else delete v[id]; dp.set({ [k]: v }); } }, say);
  draw();
  return { destroy: dp.onChange(draw) };
}
export function favoriteToolsPanel(el, env) {
  const dp = env.app.drawings.prefs, tools = allTools().filter((t) => t.kind !== "transient");
  el.innerHTML = `<div class="st-multi">${tools.map((t) => `<label><input type="checkbox" value="${t.id}"${dp.get().favorites.includes(t.id) ? " checked" : ""}> ${esc(t.name)}</label>`).join("")}</div><p class="st-small" style="margin-top:10px">Shortcuts of drawing tools are in <button type="button" class="jr-ibtn">All shortcuts</button></p>`;
  el.onchange = (e) => { const f = dp.get().favorites.filter((x) => x !== e.target.value); dp.set({ favorites: e.target.checked ? [...f, e.target.value] : f }); };
  el.querySelector("button").onclick = () => env.go({ panel: "shortcuts" });
}

export function shortcutsPanel(el, env) {
  const { store, app, say } = env;
  let filter = "", asking = null;
  const list = () => allShortcuts().filter((a) => !filter || `${a.label} ${a.group} ${keysText(a.keys)}`.toLowerCase().includes(filter));
  // Drawing tools keep their keys with the other tool preferences: Alt plus a letter or a digit.
  const toolKeys = (k) => { if (!k) return null; const m = /^Alt\+(Shift\+)?(Key[A-Z]|Digit[0-9])$/.exec(k); if (!m) throw new Error("Drawing tools need Alt together with a letter or a digit."); return { code: m[2], alt: true, shift: !!m[1] }; };
  const save = async (id, keys, steal = null, standard = false) => {
    const isTool = (x) => x?.startsWith("tool."), tools = { ...app.drawings.prefs.get().shortcuts }, own = { ...store.get("shortcuts.custom") };
    const a = allShortcuts().find((x) => x.id === id);
    if (isTool(id)) { if (standard) delete tools[id.slice(5)]; else tools[id.slice(5)] = toolKeys(keys); } else if (standard || keys === a.standard) delete own[id]; else own[id] = keys;
    if (isTool(steal)) tools[steal.slice(5)] = null; else if (steal) own[steal] = "";
    if (isTool(id) || isTool(steal)) app.drawings.prefs.set({ shortcuts: tools });
    if (JSON.stringify(own) !== JSON.stringify(store.get("shortcuts.custom"))) await store.set({ "shortcuts.custom": own });
    asking = null; draw(id);
  };
  function draw(focus = null) {
    if (!el.isConnected) return;
    const groups = Map.groupBy ? Map.groupBy(list(), (a) => a.group) : list().reduce((m, a) => m.set(a.group, [...(m.get(a.group) ?? []), a]), new Map());
    el.querySelector(".all").innerHTML = [...groups].map(([g, as]) => `<h3>${esc(g)}</h3><div class="st-list">${as.map((a) => `<div class="st-item" data-id="${esc(a.id)}"><div class="grow">${esc(a.label)}${asking?.id === a.id ? `<div class="st-e bad" role="alert">${esc(asking.text)}${asking.other ? ` <button type="button" class="jr-ibtn" data-a="steal">Use it here instead</button> <button type="button" class="jr-ibtn" data-a="no">Keep it there</button>` : ""}</div>` : ""}</div>
      ${a.editable !== false ? `<button type="button" class="jr-ibtn st-key" data-a="key" aria-label="${esc(a.label)}: ${a.keys ? esc(keysText(a.keys)) : "no shortcut"}. Change">${a.keys ? `<kbd>${esc(keysText(a.keys))}</kbd>` : "None"}</button>${a.keys ? `<button type="button" class="jr-ibtn" data-a="off" aria-label="${esc(a.label)}: remove the shortcut" title="Remove">×</button>` : ""}${a.keys !== a.standard ? `<button type="button" class="st-undo" data-a="std" title="Back to ${esc(keysText(a.standard) || "none")}" aria-label="${esc(a.label)}: back to the default">↺</button>` : ""}` : `<kbd>${esc(keysText(a.keys))}</kbd>`}</div>`).join("")}</div>`).join("") || '<p class="ch-empty">No action with this name.</p>';
    if (focus) el.querySelector(`[data-id="${CSS.escape(focus)}"] button`)?.focus();
  }
  el.innerHTML = '<p>No shortcut ever sends an order: Buy and Sell open the ticket. Keys the browser needs can\'t be taken. While a key is asked for: Esc cancels, Backspace removes the shortcut.</p><div class="st-btns" style="margin-top:0"><input type="search" placeholder="Find an action" aria-label="Find an action" style="max-width:240px"><button type="button" class="jr-ibtn" data-a="reset">All back to the defaults</button></div><div class="all"></div>';
  el.querySelector("input").oninput = (e) => { filter = e.target.value.trim().toLowerCase(); draw(); };
  buttons(el, {
    async key(id, b) {
      b.classList.add("wait"); b.textContent = "Press keys…";
      const k = await captureKeys(b);
      if (k === null) return draw(id);
      const c = k === "?" ? { hard: true, text: "This key can't be used." } : conflict(k, id);
      if (!c) return save(id, k);
      asking = { id, keys: k, text: c.text, other: c.hard ? null : c.id }; draw(id);
    },
    steal: (id) => save(id, asking.keys, asking.other, asking.standard), no: (id) => { asking = null; draw(id); }, off: (id) => save(id, ""),
    std: (id) => { const a = allShortcuts().find((x) => x.id === id), c = conflict(a.standard, id); if (c) { asking = { id, keys: a.standard, text: c.text, other: c.id, standard: true }; return draw(id); } return save(id, a.standard, null, true); },
    reset: () => openDialog("All shortcuts back to the defaults?", "<p>Your own keys are removed, for drawing tools too.</p>", { okLabel: "Back to the defaults", async onOk() { await store.set({ "shortcuts.custom": {} }); app.drawings.prefs.set({ shortcuts: {} }); asking = null; draw(); say("The default shortcuts are back."); } }),
  }, say);
  draw();
}

// ----------------------------------------------------------------- journal, analytics, information
export async function journalTemplatesPanel(el, env) {
  const { app } = env;
  el.innerHTML = '<p>Checklists, plan templates and setups are made in the Journal, where they are used.</p><div class="st-btns"><button type="button" class="jr-btn" data-s="plans">Trading plans</button><button type="button" class="jr-ibtn" data-s="playbook">Playbook</button></div>';
  el.onclick = (e) => { const s = e.target.closest("[data-s]")?.dataset.s; if (s) { env.close(); app.journal.openWorkspace(s); } };
}
export async function analyticsCardsPanel(el, env) {
  const { req, store, say } = env;
  let p = await req("GET", "/v1/analytics/prefs");
  const draw = () => { if (!el.isConnected) return; const adv = store.get("analytics.layout") === "advanced"; el.innerHTML = `<div class="st-multi">${Object.entries(CARDS).filter(([, c]) => adv || c.beginner).map(([k, c]) => `<label><input type="checkbox" value="${k}"${p.hidden_cards.includes(k) ? "" : " checked"}> ${esc(c.label)}</label>`).join("")}</div>${adv ? "" : '<p class="st-small">The advanced view has more of them.</p>'}`; };
  el.onchange = async (e) => { const h = p.hidden_cards.filter((x) => x !== e.target.value); try { p = await req("PATCH", "/v1/analytics/prefs", { hidden_cards: e.target.checked ? h : [...h, e.target.value] }); } catch (x) { say(x.message, "warn"); draw(); } };
  draw();
  return { destroy: store.onChange((c) => { if (c.has("analytics.layout")) draw(); }) };
}
export function languagePanel(el) { el.innerHTML = "<p>The app, the lessons and the coach's rules are written in English. Other languages would have to be translated and checked by people first, so none is offered until that is done.</p>"; }
export function accessInfoPanel(el) {
  el.innerHTML = `<ul><li>Everything outside the chart works with the keyboard: Tab moves, Enter opens, Esc closes and brings you back to where you were.</li><li>Profit and loss always have a sign or a word, never only a color. Sounds never carry information alone.</li><li>Screen readers get names for all controls and hear new messages. <b>The candles themselves are a picture:</b> the numbers are in Market Watch, in the ticket and in the trading panel.</li><li>Drawing with the keyboard isn't possible yet. Drawings can be selected, edited and deleted in the object list.</li></ul>`;
}
export async function aboutPanel(el, env) {
  const { req, app, store } = env, h = await req("GET", "/v1/health").catch((e) => ({ status: e.message }));
  if (!el.isConnected) return;
  const s = store.status, set = { saved: "Saved", saving: "Saving", offline: "Offline: changes wait in this browser", problem: "The settings service has a problem. Trading and charts are not affected", loading: "Loading" }[s.state];
  el.innerHTML = `<table class="st-tab"><tbody><tr><th scope="row">Version</th><td>${esc(h.version ?? "unknown")}, market engine ${esc(h.engine_version ?? "unknown")}</td></tr><tr><th scope="row">Server</th><td>${h.status === "ok" ? "✓ Answers" : `Doesn't answer: ${esc(h.status)}`}</td></tr><tr><th scope="row">Live prices</th><td>${app.marketWatch.feed.connected ? "✓ Connected" : "Not connected"}</td></tr><tr><th scope="row">Settings</th><td>${esc(set)}</td></tr></tbody></table>
    <p>SOBA is a trading simulator for learning. Every market, price and dollar in it is simulated. Nothing here is financial advice, and a good result here doesn't mean a good result with real money.</p>
    <p class="st-small">Charts by <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView Lightweight Charts</a>. The rules of orders, fills and scores are written down in the <code>docs</code> folder of the project.</p><div class="st-btns"><button type="button" class="jr-ibtn" data-g="glossary">Glossary</button><button type="button" class="jr-ibtn" data-g="path">Learn SOBA in the Academy</button></div>`;
  el.onclick = (e) => { const g = e.target.closest("[data-g]")?.dataset.g; if (g) { env.close(); app.academy.openWorkspace(g); } };
}
export function guidePanel(el, env) { el.innerHTML = '<div class="st-btns" style="margin-top:0"><button type="button" class="jr-btn">Start the five questions</button></div>'; el.querySelector("button").onclick = () => env.guide(); }
export function feedbackPanel(el, env) {
  const { req, say, app } = env;
  const context = () => ({ page: "settings", market: app.state.market ?? "", symbol: app.state.symbol ?? "", timeframe: app.state.tf, browser: navigator.userAgent.slice(0, 200), window: `${innerWidth}x${innerHeight}` });
  el.innerHTML = `<div class="st-f"><label>What is it about<select name="kind"><option value="bug">Something doesn't work</option><option value="idea">An idea</option><option value="question">A question</option></select></label><label>Your message<textarea name="text" maxlength="4000" placeholder="What did you do, what did you expect, and what happened?"></textarea></label>
    <label class="ck"><input type="checkbox" name="ctx" checked> Add this technical information</label><pre class="st-small" style="white-space:pre-wrap;margin:0">${esc(JSON.stringify(context(), null, 1))}</pre><p class="st-small">Please don't write passwords or private details. The message is stored on this SOBA server for the people who run it. Nobody promises an answer.</p></div>
    <div class="st-btns"><button type="button" class="jr-btn">Send</button><span role="status" class="st-small"></span></div>`;
  el.querySelector(".jr-btn").onclick = async (e) => {
    const text = el.querySelector("[name=text]").value.trim(), s = el.querySelector("[role=status]");
    if (text.length < 5) { s.textContent = "Write a few words first."; return; }
    e.target.disabled = true;
    try { const r = await req("POST", "/v1/feedback", { kind: el.querySelector("[name=kind]").value, text, context: el.querySelector("[name=ctx]").checked ? context() : {} }); s.textContent = `Sent. Its number is ${r.id}.`; el.querySelector("[name=text]").value = ""; } catch (x) { s.textContent = `Not sent: ${x.message}`; say(x.message, "warn"); } finally { e.target.disabled = false; }
  };
}
