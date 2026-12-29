// Drawing controller: turns pointer clicks and drags on the chart into drawings, and edits them.
//
// The life of a drawing:
//   1. pick a tool in the toolbar (or with its shortcut)    -> setTool("trendLine")
//   2. click on the chart: first anchor; a preview follows the pointer
//   3. click again until the tool has all its anchors (a drag works too for 2-anchor tools)
//   4. it is saved (one undo step), selected, and the tool goes back to the cursor
//      (unless "Stay in drawing mode" is on)
//   5. click it to select it; drag the body to move it, a round handle to reshape it
//
// How it shares the pointer with the chart: Lightweight Charts pans and zooms on mouse/touch
// events. We listen in the "capture" phase on the chart element, which runs BEFORE the chart sees
// the event. When the press belongs to us (a tool is active, or it landed on a drawing) we stop
// the event there, so the chart doesn't pan. Otherwise we let it through untouched, so panning,
// zooming and the crosshair keep working exactly as before.
//
// Nothing here can place an order or change the market: it only reads candles (to snap to them)
// and writes drawing objects.

import { getTool } from "./registry.js";
import { timeToLogical, logicalToTime, roundToTick } from "./coords.js";
import { magnetPrice, simplifyPath } from "./geometry.js";
import { newId, SCHEMA } from "./store.js";
import { visibleOn } from "./manage.js";

const DRAG_PX = 4;            // a press that moves less than this is a click, not a drag
const ANCHOR_SNAP_PX = 8;     // magnet also snaps to other drawings' anchors this close
const WEAK_MAGNET_PX = 14;    // weak magnet: snap only when this close to open/high/low/close
const MAX_FREEHAND = 1500;    // points kept per brush stroke (storage allows 2000 anchors)
const FREEHAND_STEP_PX = 2;   // a new brush point every 2 px of pointer movement

export function createController({ chart, layer, coords, store, history, prefs, getScope, getBars, getTick, isEnabled, onState, getTimeframe = () => null }) {
  const el = chart.chartElement();
  let tool = prefs.get().cursor;          // active tool id
  let pending = null;                     // { type, anchors, settings } while placing
  let pointerAnchor = null;               // where the pointer is, in chart coordinates
  let transient = null;                   // ruler / zoom box on screen
  let selected = new Set();
  let drag = null;
  let press = null;                       // { x, y, moved } of the current press
  let swallow = false;                    // true while a press belongs to us
  let snap = null, dot = null;
  let hoverCursor = "";

  const scope = () => getScope();
  // Drawings on this chart: this scope, and shown on this timeframe (see "Visibility" in settings).
  const drawings = () => (scope() ? store.inScope(scope()).filter((d) => visibleOn(d, getTimeframe())) : []);
  const isCursor = (id) => getTool(id)?.kind === "cursor";
  const P = () => prefs.get();

  // ---- coordinates -------------------------------------------------------------------------
  function local(e) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function inPane({ x, y }) {
    const w = chart.timeScale().width(), h = chart.panes()[0]?.getHeight() ?? 0;
    return x >= 0 && x <= w && y >= 0 && y <= h;
  }

  /**
   * Pixel -> anchor { t, p }. Time snaps to the nearest candle (or future candle slot); price
   * snaps to the magnet target, then to the instrument's tick size. Alt/Option skips the magnet.
   */
  function toAnchor({ x, y }, { magnet = true, exclude = null } = {}) {
    const { times, tfSec, candles } = getBars();
    const l = coords.xToLogical(x);
    if (l === null || !times.length) return null;
    const bar = Math.round(l);
    const t = logicalToTime(bar, times, tfSec);
    let p = coords.yToPrice(y);
    if (p === null) return null;
    snap = null;
    const mode = magnet ? P().magnet : "off";
    if (mode !== "off") {
      // Another drawing's anchor nearby wins: lets you connect lines exactly.
      for (const d of drawings()) {
        if (d.id === exclude || !d.visible) continue;
        for (const a of d.anchors) {
          const q = layer.toPx(a);
          if (q && Math.hypot(q.x - x, q.y - y) <= ANCHOR_SNAP_PX) {
            snap = { x: q.x, y: q.y, label: "anchor" };
            return { t: a.t, p: a.p };
          }
        }
      }
      const c = bar >= 0 && bar < candles.length ? candles[bar] : null;
      const m = magnetPrice(c, p, y, (v) => coords.priceToY(v), mode, WEAK_MAGNET_PX);
      if (m.snapped) {
        p = m.price;
        snap = { x: coords.timeToX(t), y: coords.priceToY(p), label: m.snapped };
      }
    }
    return { t, p: roundToTick(p, getTick()) };
  }

  // ---- state for the layer -------------------------------------------------------------------
  function previewDrawing() {
    if (!pending) return null;
    const anchors = pending.anchors.concat(pointerAnchor ? [pointerAnchor] : []);
    return makeDrawing(pending.type, anchors, pending.settings, { id: "__preview__" });
  }
  function model() {
    return {
      enabled: isEnabled(),
      hidden: P().hideAll,
      drawings: drawings(),
      preview: pending && getTool(pending.type)?.kind !== "transient" ? previewDrawing() : null,
      transient: transient ?? (pending && getTool(pending.type)?.kind === "transient" ? previewDrawing() : null),
      selected,
      snap,
      dot,
    };
  }

  // Color and width for new drawings from the settings; a style you saved for one tool wins.
  const newStyle = () => { const s = prefs.newStyle?.() ?? {}; return { ...(s.color ? { color: s.color } : {}), ...(s.width ? { width: s.width } : {}) }; };
  function makeDrawing(type, anchors, settings = {}, extra = {}) {
    const t = getTool(type), sc = scope();
    const saved = P().styles?.[type] ?? {};
    const now = Date.now();
    return {
      id: newId(), schema: SCHEMA, type, user: "local", workspace: sc.workspace, market: sc.market, instance: sc.instance, symbol: sc.symbol,
      anchors: anchors.map((a) => ({ t: a.t, p: a.p })),
      style: { ...t.style, ...(t.caps?.noLine ? {} : newStyle()), ...saved, ...(settings.__style ?? {}) },
      settings: { ...t.settings, ...Object.fromEntries(Object.entries(settings).filter(([k]) => k !== "__style")) },
      name: "", visible: true, locked: false, z: store.maxZ(sc) + 1, group: null, tfs: null, created: now, modified: now,
      ...extra,
    };
  }

  function changed() { layer.update(); onState?.(); }

  // ---- tools ---------------------------------------------------------------------------------
  function setTool(id, settings = {}) {
    if (!getTool(id)) return;
    if (!isEnabled() && !isCursor(id)) onState?.("Drawing tools work on time-based chart types (not Renko or Line Break), once the chart has loaded.");
    pending = null; transient = null; snap = null;
    tool = id;
    if (isCursor(id)) prefs.set({ cursor: id });
    else if (getTool(id).kind !== "cursor") pendingSettings = settings;
    prefs.rememberTool(id);
    applyCursorStyle();
    changed();
  }
  let pendingSettings = {};

  function backToCursor() {
    if (P().sticky && !isCursor(tool)) return;
    tool = P().cursor;
    applyCursorStyle();
  }

  function applyCursorStyle() {
    // Chart crosshair: full lines for Crosshair and drawing tools; hidden lines (labels stay) for Dot and Arrow.
    const lines = tool === "cursor.cross" || !isCursor(tool);
    chart.applyOptions({ crosshair: { vertLine: { visible: lines }, horzLine: { visible: lines } } });
    let c = "";
    if (!isCursor(tool) || tool === "cursor.cross") c = "crosshair";
    if (tool === "cursor.dot") c = "none";
    if (tool === "cursor.arrow") c = "default";
    if (tool === "cursor.eraser") c = "cell";
    el.dataset.drawCursor = c;
    setCursor(hoverCursor || c);
  }
  function setCursor(c) {
    el.style.setProperty("--draw-cursor", c || "");
    el.classList.toggle("drw-cursor", !!c);
  }

  // ---- placing -----------------------------------------------------------------------------
  const variable = (t) => t.anchors === 0 && !t.freehand;

  function addAnchor(a, { assist = true } = {}) {
    const t = getTool(tool);
    if (!pending) pending = { type: tool, anchors: [], settings: { ...pendingSettings } };
    pending.anchors.push(a);
    // Assist (Fair value gap): a first click on the right candle can complete the drawing.
    if (pending.anchors.length === 1 && t.assist && assist) {
      const r = t.assist(a, assistContext());
      if (r) {
        pending.anchors = r.anchors;
        pending.settings = { ...pending.settings, ...(r.settings ?? {}) };
        finish();
        return;
      }
    }
    if (variable(t)) {
      if (pending.anchors.length >= (t.maxAnchors ?? 50)) finish();
      else if (pending.anchors.length === 1) onState?.(`Click each point. Enter or a double-click finishes the ${t.name.toLowerCase()}.`);
      return;
    }
    if (pending.anchors.length >= Math.max(1, t.anchors)) finish();
  }

  /** Enter or double-click: finish a polygon / polyline / path. */
  function finishVariable() {
    if (!pending) return false;
    const t = getTool(pending.type);
    if (!variable(t)) return false;
    // A double-click also sent two clicks at the same spot: drop the repeats.
    const out = [];
    for (const a of pending.anchors) { const last = out[out.length - 1]; if (!last || last.t !== a.t || last.p !== a.p) out.push(a); }
    pending.anchors = out;
    if (out.length < (t.minAnchors ?? 2)) { onState?.(`A ${t.name.toLowerCase()} needs at least ${t.minAnchors ?? 2} points.`); return true; }
    finish();
    return true;
  }

  function finish() {
    const t = getTool(pending.type);
    // Tools placed with one click but drawn with more anchors (Long / Short position) fill in the rest.
    const anchors = t.expand ? t.expand(pending.anchors, expandContext()) : pending.anchors;
    const settings = pending.settings;
    pending = null; pointerAnchor = null; snap = null;
    if (t.kind === "transient") {
      if (t.id === "zoomIn") zoomTo(anchors);
      else { transient = makeDrawing(t.id, anchors, {}, { id: "__transient__" }); onState?.("Press Enter to keep this measurement on the chart."); }
      backToCursor();
      changed();
      return;
    }
    let d = makeDrawing(t.id, anchors, settings);
    if (t.init) d = t.init(d, P(), { toPx: layer.toPx, box: layer.box });
    history.run(`Add ${t.name.toLowerCase()}`, [], () => { store.put(d); return [d.id]; });
    selected = new Set([d.id]);
    backToCursor();
    changed();
    if (t.editable) api.editText?.(d.id);
  }

  function expandContext() {
    const { times, tfSec } = getBars();
    return {
      tick: getTick(),
      priceToY: (p) => coords.priceToY(p),
      yToPrice: (y) => coords.yToPrice(y),
      shiftBars: (t, n) => logicalToTime(timeToLogical(t, times, tfSec) + n, times, tfSec),
    };
  }

  // What an assist may read: closed candles only (never the one still forming).
  function assistContext() {
    const { times, tfSec, candles } = getBars();
    return {
      ...expandContext(),
      candles,
      closedCount: Math.max(0, candles.length - 1),
      barIndex: (t) => { const l = timeToLogical(t, times, tfSec); return l === null || Math.abs(l - Math.round(l)) > 1e-6 ? null : Math.round(l); },
    };
  }

  // Freehand points keep their exact position (not snapped to a candle), or the stroke would
  // turn into steps.
  function freeAnchor({ x, y }) {
    const { times, tfSec } = getBars();
    const l = coords.xToLogical(x), p = coords.yToPrice(y);
    if (l === null || p === null || !times.length) return null;
    return { t: +logicalToTime(l, times, tfSec).toFixed(3), p };
  }

  function finishFreehand() {
    const t = getTool(pending.type);
    // Keep only the points that matter (within 1 px of the stroke you drew).
    const px = pending.anchors.map((a) => layer.toPx(a));
    if (px.every(Boolean) && px.length > 2) {
      let eps = 1, keep = simplifyPath(px, eps);
      while (keep.length > MAX_FREEHAND && eps < 64) keep = simplifyPath(px, (eps *= 2));
      pending.anchors = keep.map((i) => pending.anchors[i]);
    }
    if (pending.anchors.length > MAX_FREEHAND) pending.anchors = pending.anchors.slice(0, MAX_FREEHAND);
    if (!pending.anchors.length) { pending = null; return; }
    if (t) finish();
  }

  function zoomTo(anchors) {
    const { times, tfSec } = getBars();
    const l1 = timeToLogical(anchors[0].t, times, tfSec), l2 = timeToLogical(anchors[1].t, times, tfSec);
    if (l1 === null || Math.abs(l2 - l1) < 2) return;
    chart.timeScale().setVisibleLogicalRange({ from: Math.min(l1, l2) - 0.5, to: Math.max(l1, l2) + 0.5 });
  }

  function cancel() {
    const had = !!(pending || transient);
    pending = null; transient = null; pointerAnchor = null; snap = null;
    changed();
    return had;
  }

  // ---- editing -----------------------------------------------------------------------------
  const editable = (d) => d && !d.locked && !P().lockAll;

  function startDrag(hit, p, e) {
    const ids = hit.handle ? [hit.d.id] : [...selected].filter((id) => editable(store.get(id)));
    if (!ids.length || !editable(hit.d)) return;
    const start = toAnchor(p, { magnet: false });
    if (!start) return;
    drag = {
      ids, handle: hit.handle, start, startY: p.y,
      startLogical: coords.xToLogical(p.x), startX: p.x,
      orig: new Map(ids.map((id) => [id, structuredClone(store.get(id))])),
      token: history.begin(ids), label: hit.handle ? "Reshape drawing" : ids.length > 1 ? "Move drawings" : "Move drawing",
      alt: e.altKey,
    };
  }

  function dragTo(p, e) {
    const { times, tfSec } = getBars();
    if (drag.handle) {
      const d0 = drag.orig.get(drag.ids[0]);
      const q = toAnchor(p, { magnet: !e.altKey, exclude: d0.id });
      if (!q) return;
      const anchors = d0.anchors.map((a) => ({ ...a }));
      // A handle moves one anchor's time and/or one anchor's price (null = leave it).
      const set = drag.handle.set;
      if (set.t !== null && anchors[set.t]) anchors[set.t].t = q.t;
      if (set.p !== null && anchors[set.p]) anchors[set.p].p = q.p;
      store.put({ ...store.get(d0.id), anchors, modified: Date.now() });
    } else {
      // Moving whole drawings: by whole bars in time (so anchors stay on candles on every
      // timeframe) and by a price distance, rounded to ticks.
      const l = coords.xToLogical(p.x), p0 = coords.yToPrice(drag.startY), p1 = coords.yToPrice(p.y);
      if (l === null || p0 === null || p1 === null) return;
      const dBars = Math.round(l - drag.startLogical), dp = p1 - p0;
      for (const id of drag.ids) {
        const d0 = drag.orig.get(id), mover = getTool(d0.type)?.moveBy;
        if (mover) { store.put({ ...mover(d0, p.x - drag.startX, p.y - drag.startY, layer.box), modified: Date.now() }); continue; }
        const anchors = d0.anchors.map((a) => ({
          t: dBars ? logicalToTime(timeToLogical(a.t, times, tfSec) + dBars, times, tfSec) : a.t,
          p: roundToTick(a.p + dp, getTick()),
        }));
        store.put({ ...store.get(id), anchors, modified: Date.now() });
      }
    }
    changed();
  }

  function endDrag() {
    if (!drag) return;
    history.commit(drag.token, drag.label);
    drag = null; snap = null;
    changed();
  }

  function select(ids, add = false) {
    if (!add) selected = new Set(ids);
    else for (const id of ids) { if (selected.has(id)) selected.delete(id); else selected.add(id); }
    changed();
  }

  function eraseAt(p) {
    const hit = layer.hitTest(p.x, p.y, 6);
    if (!hit) return false;
    if (!editable(hit.d)) { onState?.("That drawing is locked. Unlock it to delete it."); return true; }
    remove([hit.d.id], "Erase drawing");
    return true;
  }

  function remove(ids, label = "Delete drawing") {
    const ok = ids.filter((id) => store.get(id));
    if (!ok.length) return 0;
    history.run(label, ok, () => { store.remove(ok); });
    for (const id of ok) selected.delete(id);
    changed();
    return ok.length;
  }

  // ---- pointer events ----------------------------------------------------------------------
  function onPointerDown(e) {
    if (!isEnabled() || (e.button !== undefined && e.button !== 0)) return;
    const p = local(e);
    if (!inPane(p)) return;
    press = { x: p.x, y: p.y, moved: false, pointerId: e.pointerId };
    const t = getTool(tool);

    // A temporary ruler disappears on the next press anywhere.
    if (transient && !pending) { transient = null; changed(); }

    if (t && t.freehand) {
      take(e);
      const a = freeAnchor(p);
      if (a) { pending = { type: tool, anchors: [a], settings: { ...pendingSettings }, last: p }; }
      changed();
      return;
    }
    if (t && t.kind !== "cursor") {
      take(e);
      const a = toAnchor(p, { magnet: !e.altKey });
      if (a) { pointerAnchor = a; addAnchor(a, { assist: !e.altKey }); }
      changed();
      return;
    }
    if (tool === "cursor.eraser") {
      if (eraseAt(p)) take(e);
      return;
    }
    // Cursor modes: press on a drawing selects it (and starts a drag); Shift+press starts a ruler.
    const hit = P().hideAll ? null : layer.hitTest(p.x, p.y, e.pointerType === "touch" ? 12 : 6);
    if (hit) {
      take(e);
      // A drawing in a group selects the whole group (Object Tree), so it moves together.
      const ids = hit.d.group && !hit.handle ? drawings().filter((d) => d.group === hit.d.group).map((d) => d.id) : [hit.d.id];
      if (e.shiftKey || e.metaKey || e.ctrlKey) select(ids, true);
      else if (!selected.has(hit.d.id)) select(ids);
      startDrag(hit, p, e);
      return;
    }
    if (e.shiftKey) {
      take(e);
      pending = { type: "ruler", anchors: [], settings: {} };
      const a = toAnchor(p, { magnet: !e.altKey });
      if (a) { pending.anchors.push(a); pointerAnchor = a; }
      changed();
      return;
    }
    if (selected.size) select([]);
  }

  function take(e) {
    swallow = true;
    e.preventDefault();
    e.stopPropagation();
    try { el.setPointerCapture?.(e.pointerId); } catch { /* not supported */ }
  }

  function onPointerMove(e) {
    if (!isEnabled()) return;
    const p = local(e);
    if (press && Math.hypot(p.x - press.x, p.y - press.y) > DRAG_PX) press.moved = true;
    if (drag) { dragTo(p, e); return; }
    dot = tool === "cursor.dot" && inPane(p) ? p : null;
    if (pending && getTool(pending.type)?.freehand) {
      if (press && pending.last && Math.hypot(p.x - pending.last.x, p.y - pending.last.y) >= FREEHAND_STEP_PX) {
        const a = freeAnchor(p);
        if (a) { pending.anchors.push(a); pending.last = p; changed(); }
      }
      return;
    }
    if (pending) {
      pointerAnchor = inPane(p) || press ? toAnchor(p, { magnet: !e.altKey }) : pointerAnchor;
      changed();
      return;
    }
    // Hover feedback in cursor modes: a hand over drawings (or a move cross over handles).
    let c = "";
    if (isCursor(tool) && inPane(p) && !P().hideAll) {
      const hit = layer.hitTest(p.x, p.y, 6);
      if (hit) c = tool === "cursor.eraser" ? "cell" : hit.handle ? "move" : editable(hit.d) ? "pointer" : "default";
    }
    if (c !== hoverCursor) { hoverCursor = c; setCursor(c || el.dataset.drawCursor); }
    if (tool === "cursor.dot" || snap) { snap = null; layer.update(); }
  }

  function onPointerUp(e) {
    const p = local(e);
    if (drag) endDrag();
    else if (pending && getTool(pending.type)?.freehand) { finishFreehand(); changed(); }
    // Press-drag-release with a 2-anchor tool: the release is the second anchor.
    else if (pending && press?.moved && pending.anchors.length === 1 && (getTool(pending.type).anchors === 2)) {
      const a = toAnchor(p, { magnet: !e.altKey });
      if (a) addAnchor(a);
      changed();
    }
    press = null;
    swallow = false;
  }

  function onDblClick(e) {
    if (!isEnabled()) return;
    if (pending && finishVariable()) { e.preventDefault(); e.stopPropagation(); changed(); return; }
    const p = local(e);
    const hit = inPane(p) ? layer.hitTest(p.x, p.y, 6) : null;
    if (!hit) return;
    e.preventDefault(); e.stopPropagation();
    if (getTool(hit.d.type)?.editable && editable(hit.d)) api.editText?.(hit.d.id);
  }

  // The chart listens to mouse and touch events. While a press is ours, it must not see them.
  const block = (e) => { if (swallow) { e.stopPropagation(); if (e.type === "touchstart" || e.type === "touchmove") e.preventDefault(); } };
  for (const type of ["mousedown", "touchstart", "touchmove", "mouseup", "touchend"]) el.addEventListener(type, block, { capture: true, passive: false });
  el.addEventListener("pointerdown", onPointerDown, { capture: true });
  el.addEventListener("pointermove", onPointerMove, { capture: true });
  el.addEventListener("pointerup", onPointerUp, { capture: true });
  el.addEventListener("pointercancel", () => {
    if (drag) endDrag();
    if (pending && getTool(pending.type)?.freehand) { pending = null; changed(); }
    press = null; swallow = false;
  }, { capture: true });
  el.addEventListener("dblclick", onDblClick, { capture: true });
  el.addEventListener("pointerleave", () => { dot = null; snap = null; if (pending) { pointerAnchor = null; } layer.update(); });

  applyCursorStyle();

  const api = {
    model,
    get tool() { return tool; },
    get pending() { return pending; },
    get selected() { return [...selected]; },
    get dragging() { return !!drag; },
    setTool,
    cancel,
    /** Enter: finish a polygon, polyline or path being placed. */
    finishPending() { const r = finishVariable(); if (r) changed(); return r; },
    select,
    /** Escape: cancel what's in progress, else deselect, else go back to the cursor. */
    escape() {
      if (cancel()) return true;
      if (selected.size) { select([]); return true; }
      if (!isCursor(tool)) { tool = P().cursor; applyCursorStyle(); changed(); return true; }
      return false;
    },
    remove,
    /** Enter after a ruler: keep it as a "Date and price range" drawing. */
    keepTransient() {
      if (!transient || transient.type !== "ruler") return false;
      const d = makeDrawing("datePriceRange", transient.anchors);
      transient = null;
      history.run("Keep measurement", [], () => { store.put(d); return [d.id]; });
      selected = new Set([d.id]);
      changed();
      return true;
    },
    get transient() { return transient; },
    removeSelected() { return remove([...selected].filter((id) => editable(store.get(id))), selected.size > 1 ? "Delete drawings" : "Delete drawing"); },
    /**
     * Change any drawings by id (Object Tree). Locked ones are skipped unless `evenLocked`
     * (showing, hiding, locking and renaming work on locked drawings too). One undo step.
     */
    updateIds(ids, fn, label, evenLocked = false) {
      const ok = ids.filter((id) => store.get(id) && (evenLocked || editable(store.get(id))));
      if (!ok.length) return 0;
      history.run(label, ok, () => { for (const id of ok) store.put({ ...fn(structuredClone(store.get(id))), modified: Date.now() }); });
      changed();
      return ok.length;
    },
    /** Change the selected drawings (fn gets a copy and returns the new version). One undo step. */
    updateSelected(fn, label = "Change style") {
      const ids = [...selected].filter((id) => store.get(id) && (editable(store.get(id)) || label === "Unlock"));
      if (!ids.length) return;
      history.run(label, ids, () => {
        for (const id of ids) store.put({ ...fn(structuredClone(store.get(id))), modified: Date.now() });
      });
      changed();
    },
    /**
     * Keyboard move (arrow keys): the selected drawings move by whole bars in time and by ticks
     * in price, so they stay on candles and on valid prices. One undo step per press.
     */
    nudgeSelected(dBars, dTicks) {
      const ids = [...selected].filter((id) => editable(store.get(id)));
      if (!ids.length) return false;
      const { times, tfSec } = getBars(), tick = getTick();
      history.run("Nudge drawing", ids, () => {
        for (const id of ids) {
          const d = store.get(id), mover = getTool(d.type)?.moveBy;
          if (mover) { store.put({ ...mover(d, dBars * 8, -dTicks * 8, layer.box), modified: Date.now() }); continue; }
          const anchors = d.anchors.map((a) => ({
            t: dBars ? logicalToTime(timeToLogical(a.t, times, tfSec) + dBars, times, tfSec) : a.t,
            p: dTicks ? roundToTick(a.p + dTicks * tick, tick) : a.p,
          }));
          store.put({ ...d, anchors, modified: Date.now() });
        }
      });
      changed();
      return true;
    },
    duplicateSelected() {
      const src = [...selected].map((id) => store.get(id)).filter(Boolean);
      if (!src.length) return;
      // Copies appear 20 px right and down, converted to time and price so they stay put on zoom.
      const shift = (a) => {
        const q = layer.toPx(a);
        if (!q) return a;
        const t = coords.xToTime(q.x + 20), p = coords.yToPrice(q.y + 20);
        return { t: t ?? a.t, p: p === null ? a.p : roundToTick(p, getTick()) };
      };
      const copies = src.map((d, i) => ({ ...structuredClone(d), id: newId(), anchors: d.anchors.map(shift), locked: false, group: null, z: store.maxZ(scope()) + 1 + i, created: Date.now(), modified: Date.now() }));
      history.run(copies.length > 1 ? "Duplicate drawings" : "Duplicate drawing", [], () => { for (const c of copies) store.put(c); return copies.map((c) => c.id); });
      selected = new Set(copies.map((c) => c.id));
      changed();
    },
    /** Bounding box (pixels) of the selection, for placing the context toolbar. */
    selectionBox() {
      const pts = [];
      for (const id of selected) {
        const d = store.get(id);
        if (!d || !d.visible) continue;
        for (const a of d.anchors) { const q = layer.toPx(a); if (q) pts.push(q); }
        const b = layer.boxes.get(id);
        if (b) pts.push({ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h });
      }
      if (!pts.length) return null;
      const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
      return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    },
    /** Set by index.js: opens the inline text editor on a text drawing. */
    editText: null,
    /** For tests: what the pointer at (x, y) would place. */
    toAnchor,
    /** Forget selection of drawings that no longer exist (after undo, other scope...). */
    prune() { for (const id of [...selected]) if (!store.get(id) || !drawings().some((d) => d.id === id)) selected.delete(id); },
  };
  return api;
}
