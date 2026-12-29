// The coach's chart notes. While you decide they are a preview: a separate, dashed blue layer that
// is never saved and never part of your drawings. "Add to my chart" turns the ones you ticked into
// normal drawings named "Coach: ...", in one step of the drawing tools' own undo.

import { C, alpha } from "../theme.js";
import { NOTE_COLOR, esc, noteShape, notesMismatch, notesToDrawings, plural } from "./model.js";
import { withAlpha, labelBox } from "../drawings/registry.js";
import { newId } from "../drawings/store.js";

const KEY = "soba.coach.notes.v1"; // which drawings came from which card, in this browser

export function createChartNotes({ wrap, drawings, getSeries, page, storage = globalThis.localStorage, onChange }) {
  let made = {};
  try { made = JSON.parse(storage?.getItem(KEY) ?? "{}") ?? {}; } catch { /* none */ }
  const save = () => { try { storage?.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(made).slice(-60)))); } catch { /* private mode */ } };
  let shown = null, series = null, requestUpdate = null, timer = 0;

  const bar = document.createElement("div");
  bar.className = "co-prev"; bar.hidden = true; bar.setAttribute("role", "status");
  wrap.appendChild(bar);
  for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick"]) bar.addEventListener(ev, (e) => e.stopPropagation());

  function paint(ctx, size) {
    if (!shown || notesMismatch(shown.card, page.now())) return;
    for (const n of shown.card.data.notes) {
      if (!shown.ids.has(n.id)) continue;
      const a = drawings.layer.toPx({ t: n.from_t / 1000, p: +n.price });
      const b = n.to_price ? drawings.layer.toPx({ t: (n.to_t ?? n.from_t) / 1000, p: +n.to_price }) : a;
      if (!a || !b) continue;
      ctx.save();
      ctx.strokeStyle = NOTE_COLOR; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      const shape = noteShape(n.type);
      if (shape === "line") { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      else if (shape === "box") {
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.max(2, Math.abs(b.x - a.x)), h = Math.max(2, Math.abs(b.y - a.y));
        ctx.fillStyle = withAlpha(NOTE_COLOR, 0.1); ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
      } else { ctx.beginPath(); ctx.arc(a.x, a.y, 6, 0, Math.PI * 2); ctx.stroke(); }
      ctx.setLineDash([]);
      labelBox(ctx, [`AI: ${n.label}`], a.x + 8, Math.min(a.y, b.y) - 22, { color: C.tx0, bg: alpha(C.bg2, 0.94), border: NOTE_COLOR, size: 11, pad: 5, clampWidth: size.width });
      ctx.restore();
    }
  }
  const view = { zOrder: () => "top", renderer: () => ({ draw(t) { t.useMediaCoordinateSpace(({ context, mediaSize }) => paint(context, mediaSize)); } }) };
  const primitive = { attached(p) { requestUpdate = p.requestUpdate; }, detached() { requestUpdate = null; }, updateAllViews() {}, paneViews: () => [view] };

  /** The chart type, symbol or timeframe may change while a preview is on: follow it. */
  function sync() {
    const want = shown ? getSeries() : null;
    if (want !== series) {
      try { series?.detachPrimitive(primitive); } catch { /* that series is gone */ }
      series = want;
      series?.attachPrimitive(primitive);
    }
    requestUpdate?.();
    if (!shown) { bar.hidden = true; return; }
    const wrong = notesMismatch(shown.card, page.now()), n = shown.ids.size;
    const html = wrong ? `<span>${esc(wrong.text)}</span>${wrong.what === "chart" ? '<button type="button" class="jr-ibtn go">Show that chart</button>' : ""}<button type="button" class="jr-ibtn off">Close preview</button>`
      : `<span><b>Preview:</b> ${plural(n, "note")} from the coach. Not saved yet.</span><button type="button" class="jr-ibtn off">Close preview</button>`;
    if (bar.dataset.html !== html) {
      bar.dataset.html = html; bar.innerHTML = html;
      bar.querySelector(".off").onclick = () => hide();
      const go = bar.querySelector(".go");
      if (go) go.onclick = () => page.openChart(shown.card.data.symbol, shown.card.data.timeframe);
    }
    bar.hidden = false;
  }
  function start(card, ids) {
    shown = { card, ids: new Set(ids) };
    clearInterval(timer); timer = setInterval(sync, 400);
    sync();
  }
  function hide(id = null) {
    if (!shown || (id && shown.card.id !== id)) return;
    shown = null; clearInterval(timer); sync(); onChange?.();
  }

  const present = (id) => (made[id] ?? []).filter((d) => drawings.store.has(d));

  return {
    hide,
    get previewing() { return shown?.card.id ?? null; },
    togglePreview(card, ids) {
      if (shown?.card.id === card.id) return hide();
      start(card, ids);
      const wrong = notesMismatch(card, page.now());
      if (wrong?.what === "chart") page.openChart(card.data.symbol, card.data.timeframe);
    },
    updatePreview(card, ids) { if (shown?.card.id === card.id) { shown.ids = new Set(ids); sync(); } },
    /** Throws, in words, when the chart on screen isn't the one these notes belong to. */
    check(card) {
      const wrong = notesMismatch(card, page.now());
      if (!wrong) return;
      if (wrong.what === "chart") page.openChart(card.data.symbol, card.data.timeframe);
      throw new Error(wrong.what === "chart" ? `${wrong.text} That chart is open now: look at them there, then press the button again.` : wrong.text);
    },
    apply(card, ids) {
      hide(card.id);
      const scope = page.scope();
      const list = notesToDrawings(card, ids, { scope, newId, z: drawings.store.maxZ(scope) });
      drawings.history.run("Coach notes", list.map((d) => d.id), () => { for (const d of list) if (!drawings.store.put(d)) throw new Error("There are too many drawings on this device. Delete some first."); });
      drawings.layer.update();
      made[card.id] = list.map((d) => d.id); save();
    },
    onChart: (id) => present(id).length > 0,
    remove(id) {
      const ids = present(id);
      if (ids.length) drawings.history.run("Remove coach notes", ids, () => { drawings.store.remove(ids); });
      drawings.layer.update();
    },
  };
}
