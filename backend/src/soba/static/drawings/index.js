// Drawings: the one function the page calls. It adds the drawing toolbar on the left of the
// chart and connects the pieces:
//
//   coords.js           time + price <-> screen pixels (drawings never store pixels)
//   geometry.js         line, channel, measurement and magnet maths
//   registry.js         the tool list and toolbar groups; tools-*.js define the tools
//   store.js            the drawing objects (saved in the browser) and undo / redo
//   prefs.js            magnet, lock, hide, last tool per group... (saved in the browser)
//   layer.js            paints drawings inside the chart (a Lightweight Charts primitive)
//   controller.js       clicks and drags -> drawings; selection, moving, reshaping
//   toolbar.js          the vertical toolbar and its menus
//   context-toolbar.js  the floating bar above a selected drawing
//   settings-panel.js   a drawing's settings: its options, style, exact points, timeframes
//   object-tree.js      every drawing on the chart: rename, hide, lock, group, reorder
//   favorites-bar.js    your starred tools, at the top left of the chart
//   shortcuts-dialog.js the shortcut list (press ?), where you can change tool shortcuts
//   manage.js           the maths behind those (layer order, timeframes, shortcut conflicts)
//   learning.js         Learning Assist: tool guides, step hints, "Review my analysis" rules
//   learning-ui.js      the guide card, the hint line and the review panel
//
//   import { addDrawings } from "/static/drawings/index.js";
//   const drawings = addDrawings(chart, {
//     toolbar: document.getElementById("draw-toolbar"),   // where the vertical toolbar goes
//     wrap: document.querySelector(".chart-wrap"),        // the element around the chart
//     getSeries: () => view.series,                       // the main price series (changes with chart type)
//     getScope: () => ({ workspace, market, instance, symbol }),
//     getTimeframe: () => "1m",
//     getChartKind: () => "time",                         // "price" (Renko, Line Break): drawings hide
//     getInstrument: () => ({ tickSize: 0.1, precision: 1, trading: {...} }),   // trading = the server's spec
//     getSpread: () => 1.2,                               // latest ask - bid (position cost estimates)
//     onPrepareOrder: (plan) => {},                       // optional: "Prepare order" on Long/Short positions
//   });
//   drawings.setSnapshot(candles, forming);   // pass along the SAME candle messages the chart gets
//   drawings.onCandle(candle, isFinal);
//   drawings.refresh();                       // after a chart type, timeframe or instrument change
//
// Drawings only READ candles (to snap to them and to measure). They never open a subscription,
// never change the market, and can't place orders.

import { addShortcutProvider, singleKeys } from "../shortcuts.js";
import { chartTime } from "../format.js";
import "./tools-modes.js";
import "./tools-lines.js";
import "./tools-annotations.js";
import "./tools-fib.js";
import "./tools-position.js";
import "./tools-ranges.js";
import "./tools-structure.js";
import "./tools-patterns.js";
import "./tools-shapes.js";
import "./tools-notes.js";
import "./tools-advanced.js";
import { createSettingsPanel } from "./settings-panel.js";
import { createObjectTree } from "./object-tree.js";
import { createFavoritesBar } from "./favorites-bar.js";
import { createShortcutsDialog } from "./shortcuts-dialog.js";
import { effectiveShortcuts } from "./manage.js";
import { createLearningUi } from "./learning-ui.js";
import { planFor } from "./tools-position.js";
import { tradingSpec } from "./risk.js";
import { getTool, allTools } from "./registry.js";
import { createCoords } from "./coords.js";
import { createDrawingStore, createHistory } from "./store.js";
import { createPrefs } from "./prefs.js";
import { createDrawingLayer } from "./layer.js";
import { createController } from "./controller.js";
import { createToolbar, MOD, shortcutLabel } from "./toolbar.js";
import { createContextToolbar } from "./context-toolbar.js";

export const TF_SECONDS = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };

const CSS = `
  .drw-cursor canvas { cursor: var(--draw-cursor) !important; }
  .drw-ohlc { position:absolute; top:6px; left:50%; transform:translateX(-50%); z-index:4; pointer-events:none; display:flex; gap:calc(10px*var(--d,1));
    font:calc(12px*var(--fs,1))/1.3 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; font-variant-numeric:tabular-nums; color:var(--tx3);
    background:color-mix(in srgb, var(--bg0) 70%, transparent); padding:2px calc(8px*var(--d,1)); border-radius:6px; white-space:nowrap; }
  .drw-ohlc:empty { display:none; }
  .drw-ohlc b { font-weight:500; color:var(--tx0); }
  .drw-ohlc .up { color:var(--up-fg); } .drw-ohlc .down { color:var(--down-fg); }
  .drw-note { position:absolute; left:50%; bottom:70px; transform:translateX(-50%); z-index:5; pointer-events:none; max-width:80%;
    background:color-mix(in srgb, var(--bg3) 95%, transparent); border:1px solid var(--bg6); color:var(--tx0); font-size:calc(12px*var(--fs,1)); padding:calc(6px*var(--d,1)) calc(10px*var(--d,1)); border-radius:8px; text-align:center; }
  .drw-note[hidden] { display:none; }
  .drw-edit { position:absolute; z-index:7; min-width:80px; min-height:28px; padding:calc(4px*var(--d,1)); resize:both; border-radius:4px;
    border:1px solid var(--accent); background:var(--bg1); color:var(--tx0); font-family:system-ui, -apple-system, Segoe UI, Roboto, sans-serif; outline:none; }
`;

function safeStorage() { try { return window.localStorage; } catch { return null; } }

export function addDrawings(chart, opts) {
  if (!document.getElementById("drawings-css")) {
    const s = document.createElement("style"); s.id = "drawings-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const storage = safeStorage();
  const store = createDrawingStore(storage);
  const history = createHistory(store);
  const prefs = createPrefs(storage, { isTool: (id) => !!getTool(id), groupOf: (id) => getTool(id)?.group });

  // ---- candles (read-only copy of what the chart shows) --------------------------------------
  let candles = [], times = [], volumes = [];
  const putCandle = (raw) => {
    const c = { time: raw.t / 1000, open: +raw.o, high: +raw.h, low: +raw.l, close: +raw.c, volume: +(raw.v ?? 0) };
    const last = candles[candles.length - 1];
    if (last && c.time < last.time) return;
    if (last && c.time === last.time) { candles[candles.length - 1] = c; volumes[volumes.length - 1] = c.volume; return; }
    candles.push(c); times.push(c.time); volumes.push(c.volume);
  };
  const tfSec = () => TF_SECONDS[opts.getTimeframe()] ?? 60;
  const bars = () => ({ times, tfSec: tfSec(), candles });

  const enabled = () => opts.getChartKind() === "time" && !!opts.getScope() && times.length > 0;
  const inst = () => opts.getInstrument();

  const coords = createCoords({ chart, series: () => opts.getSeries(), bars });
  const fmtPrice = (p) => (+p).toFixed(inst().precision);
  const fmtTime = (t) => chartTime(t * 1000, "stamp");
  // What tools get to paint and measure with. Everything here is read-only.
  function getApi() {
    return {
      tick: inst().tickSize, precision: inst().precision, candles: { times, volumes, tfSec: tfSec(), bars: candles }, fmtPrice, fmtTime,
      trading: tradingSpec(inst().trading), spread: opts.getSpread?.() ?? 0,
    };
  }
  let controller = null;
  const layer = createDrawingLayer({
    coords,
    getModel: () => controller.model(),
    getApi,
  });

  const wrap = opts.wrap;
  const note = document.createElement("div");
  note.className = "drw-note"; note.hidden = true; note.setAttribute("role", "status");
  wrap.appendChild(note);
  let noteTimer = null;
  function say(text, ms = 2200) {
    note.textContent = text; note.hidden = false;
    clearTimeout(noteTimer);
    if (ms) noteTimer = setTimeout(() => { note.hidden = true; }, ms);
  }

  controller = createController({
    chart, layer, coords, store, history, prefs,
    getScope: () => opts.getScope(),
    getBars: bars,
    getTick: () => inst().tickSize,
    isEnabled: enabled,
    getTimeframe: () => opts.getTimeframe(),
    onState: (msg) => { if (typeof msg === "string") say(msg); refreshUi(); },
  });

  // ---- text editor (double-click a text, or "Edit text") -----------------------------------------
  let editor = null;
  function editText(id) {
    const d = store.get(id);
    if (!d || editor) return;
    const box = layer.boxes.get(id), p = box ?? layer.toPx(d.anchors[0]);
    if (!p) return;
    controller.select([id]);
    editor = document.createElement("textarea");
    editor.className = "drw-edit";
    editor.value = d.settings.text ?? "";
    editor.setAttribute("aria-label", "Drawing text. Enter to save, Shift+Enter for a new line, Esc to cancel");
    editor.style.left = `${(box?.x ?? p.x)}px`;
    editor.style.top = `${(box?.y ?? p.y)}px`;
    editor.style.fontSize = `${d.style.fontSize ?? 13}px`;
    editor.style.width = `${Math.max(140, (box?.w ?? 0) + 30)}px`;
    for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick"]) editor.addEventListener(ev, (e) => e.stopPropagation());
    wrap.appendChild(editor);
    editor.focus(); editor.select();
    let done = false;
    const close = (save) => {
      if (done) return;
      done = true;
      const text = editor.value.slice(0, 2000);
      editor.remove(); editor = null;
      if (!save || text === (d.settings.text ?? "")) return;
      if (!text.trim() && d.type === "text") { controller.remove([id], "Delete text"); return; }
      controller.select([id]);
      controller.updateSelected((x) => ({ ...x, settings: { ...x.settings, text } }), "Edit text");
    };
    editor.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); close(false); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); close(true); }
    });
    editor.addEventListener("blur", () => close(true));
  }
  controller.editText = editText;

  // ---- toolbars ---------------------------------------------------------------------------------
  const counts = () => {
    const sc = opts.getScope();
    return {
      selected: controller.selected.length,
      symbol: sc?.symbol ?? "",
      instrument: sc ? store.inScope(sc).length : 0,
      workspace: store.all().filter((d) => d.workspace === (sc?.workspace ?? "default")).length,
    };
  };
  function removeWhat(what) {
    const sc = opts.getScope();
    if (what === "selected") {
      if (!controller.selected.length) say("Select a drawing first: click it on the chart.");
      else controller.removeSelected();
      return;
    }
    const ids = (what === "instrument" ? store.inScope(sc) : store.all().filter((d) => d.workspace === sc.workspace)).map((d) => d.id);
    const n = controller.remove(ids, what === "instrument" ? `Remove all drawings on ${sc.symbol}` : "Remove all drawings");
    say(`${n} drawing${n === 1 ? "" : "s"} removed. ${MOD}Z brings ${n === 1 ? "it" : "them"} back.`, 4000);
  }
  // Shortcuts: each tool's default, unless you changed it (keyboard shortcuts dialog).
  const shortcutMap = () => effectiveShortcuts(allTools(), prefs.get().shortcuts);
  const shortcutOf = (id) => shortcutMap().get(id) ?? null;
  const toText = (sc) => (sc ? `Alt+${sc.shift ? "Shift+" : ""}${sc.code}` : "");
  addShortcutProvider(() => { const m = shortcutMap(); return allTools().filter((t) => t.kind !== "transient" || t.shortcut).map((t) => ({ id: `tool.${t.id}`, tool: t.id, label: `Draw: ${t.name}`, group: "Drawing tools", keys: toText(m.get(t.id)), standard: toText(t.shortcut), search: "drawing tool", run: () => pick(t.id) })); });
  const pick = (id) => { const t = getTool(id); controller.setTool(t.id, t.id === "symbol" ? { symbol: prefs.get().symbol } : {}); say(`${t.name}${t.kind === "cursor" ? "" : ": click on the chart to place it. Esc cancels."}`, 1800); };
  let tree = null, keysDialog = null, learningUi = null;
  const toolbar = createToolbar(opts.toolbar, {
    controller, prefs, counts, onRemove: removeWhat, shortcutOf,
    onObjectTree: () => { tree.toggle(); refreshUi(); },
    onShortcuts: () => keysDialog.toggle(),
    isTreeOpen: () => !!tree?.isOpen,
    onReview: () => { learningUi.toggleReview(); refreshUi(); },
    isReviewOpen: () => !!learningUi?.reviewOpen,
    getSymbolChoice: () => prefs.get().symbol,
    setSymbolChoice: (id) => prefs.set({ symbol: id }),
  });
  const settingsPanel = createSettingsPanel(wrap, { controller, store, prefs, getApi, getTimeframe: () => opts.getTimeframe() });
  tree = createObjectTree(wrap, {
    controller, store, getScope: () => opts.getScope(), getTimeframe: () => opts.getTimeframe(),
    openSettings: (id) => settingsPanel.open(id), onClose: () => toolbar.refresh(),
  });
  keysDialog = createShortcutsDialog(wrap, { prefs, onClose: () => opts.toolbar.querySelector('[data-mgmt="keys"] .drw-btn')?.focus() });
  const favBar = createFavoritesBar(wrap, { controller, prefs, shortcutText: (id) => shortcutLabel(shortcutOf(id)) });
  learningUi = createLearningUi(wrap, {
    controller, store, prefs, getScope: () => opts.getScope(), getApi, planFor, onRefresh: () => toolbar.refresh(),
    // Closed candles only: the last one is still forming, so the review never sees it.
    getClosedCandles: () => candles.slice(0, -1),
  });
  const prepareOrder = opts.onPrepareOrder
    ? (d) => {
        const plan = planFor(d, getApi());
        opts.onPrepareOrder({
          side: d.type === "longPosition" ? "long" : "short",
          entry: d.anchors[0].p, stop: d.anchors[1]?.p, target: d.anchors[2]?.p,
          qty: plan.qty, loss: plan.loss, valid: plan.valid,
        });
      }
    : null;
  const ctxBar = createContextToolbar(wrap, { controller, store, prefs, editText, openSettings: (id) => settingsPanel.open(id), showGuide: (type) => learningUi.showGuide(type, { force: true }), prepareOrder, askCoach: opts.onAskCoach });

  // Screen readers: say what got selected and what you can do with it (visually hidden).
  const sr = document.createElement("div");
  sr.setAttribute("aria-live", "polite");
  sr.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap";
  wrap.appendChild(sr);
  let lastSel = "";
  function announceSelection() {
    const ids = controller.selected, key = ids.join(",");
    if (key === lastSel) return;
    lastSel = key;
    if (!ids.length) { sr.textContent = ""; return; }
    const d = store.get(ids[0]), name = d ? d.name || getTool(d.type)?.name : "";
    sr.textContent = ids.length > 1 ? `${ids.length} drawings selected.` : `${name} selected.`;
    sr.textContent += " Arrow keys move it, Shift+arrows move faster, Delete removes it, Escape deselects.";
  }

  function refreshUi() {
    announceSelection();
    toolbar.refresh();
    ctxBar.refresh();
    settingsPanel.refresh();
    tree.refresh();
    favBar.refresh();
    learningUi.refresh();
  }
  prefs.onChange(() => { layer.update(); refreshUi(); });
  store.onChange(() => { controller.prune(); layer.update(); tree.refresh(); });
  history.onChange(refreshUi);
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => ctxBar.refresh());

  // ---- crosshair readout: time, open, high, low, close of the candle under the pointer ---------
  const ohlc = document.createElement("div");
  ohlc.className = "drw-ohlc"; ohlc.setAttribute("aria-live", "off");
  wrap.appendChild(ohlc);
  chart.subscribeCrosshairMove((param) => {
    if (!enabled() || param.logical === undefined || param.point === undefined) { ohlc.innerHTML = ""; return; }
    const c = candles[Math.round(param.logical)];
    if (!c) { ohlc.innerHTML = ""; return; }
    const ch = c.close - c.open, pct = c.open ? (ch / c.open) * 100 : 0, f = fmtPrice;
    const cls = ch >= 0 ? "up" : "down";
    ohlc.innerHTML = `<span>${fmtTime(c.time)}</span><span>O <b>${f(c.open)}</b></span><span>H <b>${f(c.high)}</b></span>` +
      `<span>L <b>${f(c.low)}</b></span><span>C <b>${f(c.close)}</b></span><span class="${cls}">${ch >= 0 ? "+" : "-"}${f(Math.abs(ch))} (${ch >= 0 ? "+" : "-"}${Math.abs(pct).toFixed(2)}%)</span>`;
  });

  // ---- keyboard -----------------------------------------------------------------------------------
  const typing = (e) => !!e.target?.closest?.("input, textarea, select, [contenteditable=true], [contenteditable=''], [role=dialog]");
  document.addEventListener("keydown", (e) => {
    if (typing(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") {
      if (toolbar.menuOpen) { toolbar.closeMenu(); return; }
      if (controller.escape()) e.preventDefault();
      return;
    }
    if (e.key === "?" && !mod && !e.altKey && singleKeys()) { e.preventDefault(); keysDialog.toggle(); return; }
    if (e.key === "Enter" && !mod && controller.finishPending()) { e.preventDefault(); return; }
    if (e.key === "Enter" && !mod && controller.keepTransient()) { e.preventDefault(); say("Kept as a Date and price range drawing.", 1500); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && !mod && controller.selected.length) {
      e.preventDefault(); controller.removeSelected(); return;
    }
    if (mod && !e.altKey && e.code === "KeyZ") {
      const can = e.shiftKey ? history.canRedo : history.canUndo;
      if (!can) return;                                  // nothing of ours to undo: leave it to the browser
      e.preventDefault();
      const label = e.shiftKey ? history.redo() : history.undo();
      if (label) say(`${e.shiftKey ? "Redo" : "Undo"}: ${label}`, 1500);
      return;
    }
    if (e.ctrlKey && !e.metaKey && e.code === "KeyY" && history.canRedo) {
      e.preventDefault(); const label = history.redo(); if (label) say(`Redo: ${label}`, 1500); return;
    }
    // Arrow keys move the selected drawings: one bar / one tick (Shift: 10).
    if (!mod && !e.altKey && e.key.startsWith("Arrow") && controller.selected.length && !controller.pending) {
      const k = e.shiftKey ? 10 : 1;
      const [db, dt] = { ArrowLeft: [-k, 0], ArrowRight: [k, 0], ArrowUp: [0, k], ArrowDown: [0, -k] }[e.key] ?? [0, 0];
      if ((db || dt) && controller.nudgeSelected(db, dt)) { e.preventDefault(); return; }
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === "KeyD" && controller.selected.length) {
      e.preventDefault(); controller.duplicateSelected(); return;
    }
    // Alt/Option + letter picks a tool. e.code, because Option+T types "†" on a Mac.
    if (e.altKey && !mod) {
      const hit = [...shortcutMap()].find(([, sc]) => sc.code === e.code && sc.shift === e.shiftKey);
      const t = hit && getTool(hit[0]);
      if (t) {
        e.preventDefault();
        pick(t.id);
      }
    }
  });
  window.addEventListener("beforeunload", () => store.flush());

  // ---- keeping up with the page ---------------------------------------------------------------------
  let lastKind = null, lastKey = "";
  function sync() {
    layer.attach(opts.getSeries());
    const kind = opts.getChartKind();
    if (kind !== lastKind) {
      lastKind = kind;
      if (kind !== "time") { controller.cancel(); controller.select([]); say("Drawings are hidden on Renko and Line Break: their axis counts bricks, not time. They're kept and come back on any other chart type.", 6000); }
    }
    layer.update();
    refreshUi();
  }

  return {
    store, history, prefs, controller, layer,
    /** The candles on screen, for a second read-only layer (a practice room's annotations). */
    bars,
    /** Full candle history after (re)subscribing. */
    setSnapshot(list, forming) {
      candles = []; times = []; volumes = [];
      for (const c of list) putCandle(c);
      if (forming) putCandle(forming);
      controller.prune();
      sync();
    },
    onCandle(c) { putCandle(c); if (layer.series !== opts.getSeries()) sync(); },
    /** After a chart type, timeframe or instrument change. */
    refresh() {
      // A new timeframe or instrument: the candles we hold belong to the old one, so drop them
      // until the new snapshot arrives (drawings hide for that moment instead of jumping around).
      const key = JSON.stringify([opts.getTimeframe(), opts.getScope()]);
      if (key !== lastKey) { lastKey = key; candles = []; times = []; volumes = []; }
      controller.cancel(); controller.prune(); sync();
    },
  };
}
