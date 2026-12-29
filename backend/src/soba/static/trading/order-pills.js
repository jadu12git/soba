// Order pills: the small labels that sit ON the chart's trading lines, TradingView style.
//
//   (–) [ Buy ][ ⋮⋮ 1 | Market ]          the order you're preparing (entry)
//   (–) [ ⋮⋮ TP  1 | +$54.00 ]            its take profit: the money you'd make
//   (–) [ ⋮⋮ SL  1 | −$27.00 ]            its stop loss: the money you'd lose
//
// Press the Buy / Sell badge on the entry pill to place the order (same checks as the ticket).
// The (–) button removes that thing (clears a draft stop, cancels an order, closes a position);
// the ⋮⋮ part is a handle you drag to move the line. The money is always the server's estimate.
// The lines themselves are price lines drawn by chart-layer.js; this file only draws the labels,
// and asks chart-layer.js to start a drag or to remove something.

import { esc } from "./ticket.js";

const PILL_GAP = 4;        // px between pills that would overlap
const RIGHT_MARGIN = 56;   // px between the pills and the price axis

/**
 * @param {HTMLElement} wrap     the element around the chart (position: relative)
 * @param {{chartEl: HTMLElement, priceToY: (p:number)=>number|null, axisWidth: ()=>number,
 *          lines: ()=>object[], dragging: ()=>({key:string, price:number, note?:string}|null),
 *          onGrab: (line:object, e:PointerEvent)=>void, onCancel: (line:object)=>void,
 *          onAction?: (line:object, action:string)=>void, obstacles?: ()=>HTMLElement[]}} ctx   things on the chart pills must not cover (Buy/Sell bar)
 */
export function createOrderPills(wrap, ctx) {
  const layer = document.createElement("div");
  layer.className = "trd-pills";
  layer.setAttribute("role", "group");
  layer.setAttribute("aria-label", "Orders on the chart");
  wrap.appendChild(layer);
  const nodes = new Map();   // line key -> element
  let raf = 0, current = [];

  function pillHtml(l, drag) {
    const p = l.pill;
    const money = drag?.note ?? p.money ?? "";
    const badge = !p.badge ? ""
      : p.action ? `<button type="button" class="badge act ${p.badgeTone ?? ""}" title="${esc(p.actionTitle ?? p.badge)}" aria-label="${esc(p.actionTitle ?? p.badge)}">${esc(p.badge)}</button>`
      : `<span class="badge ${p.badgeTone ?? ""}">${esc(p.badge)}</span>`;
    const grab = l.draggable ? `<span class="grip" aria-hidden="true">⋮⋮</span>` : "";
    const tag = p.tag ? `<span class="tag">${esc(p.tag)}</span>` : "";
    const text = p.text ? `<span class="txt">${esc(p.text)}</span>` : "";
    const m = money ? `<span class="money ${p.moneyTone ?? ""}">${esc(money)}</span>` : "";
    const extra = p.extra && !drag ? `<span class="extra">${esc(p.extra)}</span>` : "";
    const cancel = p.cancel ? `<button type="button" class="cancel" aria-label="${esc(p.cancel)}" title="${esc(p.cancel)}">–</button>` : "";
    return `${cancel}${badge}<span class="body${l.draggable ? " grab" : ""}" title="${l.draggable ? "Drag to move" : ""}">${grab}${tag}<span class="qty">${esc(p.qty ?? "")}</span>${text || m ? `<span class="sep"></span>` : ""}${text}${m}${extra}</span>`;
  }

  /** Rebuild the pills from the current lines (call after every line change). */
  function render() {
    current = ctx.lines().filter((l) => l.pill);
    const keep = new Set();
    const drag = ctx.dragging();
    for (const l of current) {
      keep.add(l.key);
      let n = nodes.get(l.key);
      if (!n) {
        n = document.createElement("div");
        n.className = "trd-pill";
        n.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          const line = n._line;
          if (e.target.closest(".cancel, .act")) { e.preventDefault(); return; }
          if (line?.draggable && e.target.closest(".grab")) { e.preventDefault(); ctx.onGrab(line, e); }
        });
        n.addEventListener("click", (e) => {
          if (e.target.closest(".act")) { e.stopPropagation(); ctx.onAction?.(n._line, n._line?.pill?.action); return; }
          if (!e.target.closest(".cancel")) return;
          e.stopPropagation();
          ctx.onCancel(n._line);
        });
        for (const ev of ["mousedown", "touchstart", "wheel", "dblclick"]) n.addEventListener(ev, (e) => e.stopPropagation());
        layer.appendChild(n);
        nodes.set(l.key, n);
      }
      n._line = l;
      n.dataset.kind = l.kind;
      const d = drag?.key === l.key ? drag : null;
      const html = pillHtml(l, d);
      if (n._html !== html) { n.innerHTML = html; n._html = html; }
    }
    for (const [k, n] of nodes) if (!keep.has(k)) { n.remove(); nodes.delete(k); }
    place();
    if (current.length && !raf) loop();
  }

  /** Put each pill on its line. Pills that would overlap are moved left, never off their line. */
  function place() {
    const off = ctx.chartEl.getBoundingClientRect(), base = wrap.getBoundingClientRect();
    const right = base.right - off.right + ctx.axisWidth() + RIGHT_MARGIN;
    const drag = ctx.dragging();
    // Obstacles count as already-placed pills, so a pill at their height moves left of them.
    const placed = (ctx.obstacles?.() ?? []).filter((el) => el && !el.hidden).map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top - base.top, h: r.height, r: base.right - r.right, w: r.width };
    });
    const items = current.map((l) => ({ l, y: ctx.priceToY(drag?.key === l.key ? drag.price : l.price) }))
      .sort((a, b) => (a.l.kind.startsWith("draft") ? 1 : 0) - (b.l.kind.startsWith("draft") ? 1 : 0));
    for (const { l, y } of items) {
      const n = nodes.get(l.key);
      if (!n) continue;
      if (y === null || y === undefined || y < 0 || y > off.height) { n.hidden = true; continue; }
      n.hidden = false;
      const h = n.offsetHeight || 22, w = n.offsetWidth || 120;
      const top = off.top - base.top + y - h / 2;
      let r = right;
      // Walk right-to-left past anything at the same height (re-check after each move).
      for (let moved = true; moved;) {
        moved = false;
        for (const p of placed) {
          const overlapY = top < p.top + (p.h ?? h) && p.top < top + h;
          const overlapX = r < p.r + p.w + PILL_GAP && p.r < r + w + PILL_GAP;
          if (overlapY && overlapX) { r = p.r + p.w + PILL_GAP; moved = true; }
        }
      }
      n.style.top = `${Math.round(top)}px`;
      n.style.right = `${Math.round(r)}px`;
      placed.push({ top, h, r, w });
    }
  }

  // The price scale can change without an event (auto-scale as prices arrive): keep pills on
  // their lines every frame while there are any. Stops by itself when there are none.
  function loop() {
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!current.length) return;
      place();
      loop();
    });
  }

  return { render, el: layer };
}

export const PILL_CSS = `
.trd-pills{position:absolute;inset:0;pointer-events:none;z-index:6}
.trd-pill{position:absolute;display:flex;align-items:center;gap:calc(4px*var(--d,1));pointer-events:auto;font:calc(12px*var(--fs,1))/1 system-ui,-apple-system,sans-serif;white-space:nowrap;user-select:none;-webkit-user-select:none}
.trd-pill .body{display:flex;align-items:center;gap:calc(6px*var(--d,1));height:22px;padding:0 calc(8px*var(--d,1));border-radius:4px;background:var(--bg1);border:1px solid currentColor;font-variant-numeric:tabular-nums}
.trd-pill .body.grab{cursor:ns-resize;touch-action:none}
.trd-pill .grip{opacity:.7;letter-spacing:-2px;margin-right:2px}
.trd-pill .tag{font-weight:700;font-size:calc(11px*var(--fs,1))}
.trd-pill .qty{color:var(--tx0);font-weight:600}
.trd-pill .sep{width:1px;align-self:stretch;margin:4px 0;background:currentColor;opacity:.5}
.trd-pill .txt{color:var(--tx0)}
.trd-pill .money{font-weight:700}
.trd-pill .money.profit{color:var(--good-fg)}.trd-pill .money.loss{color:var(--bad-text)}.trd-pill .money.flat{color:var(--tx0)}
.trd-pill .extra{color:var(--tx2);font-size:calc(11px*var(--fs,1))}
.trd-pill .badge{height:22px;display:flex;align-items:center;padding:0 calc(10px*var(--d,1));border-radius:11px;font-weight:700;color:var(--ink);background:var(--up-deep)}
.trd-pill .badge.sell{background:var(--down-deep)}
.trd-pill button.badge{border:0;font:inherit;font-weight:700;cursor:pointer;box-shadow:0 0 0 2px color-mix(in srgb, var(--ink) 0%, transparent)}
.trd-pill button.badge:hover{filter:brightness(1.15);box-shadow:0 0 0 2px color-mix(in srgb, var(--ink) 35%, transparent)}
.trd-pill button.badge:focus-visible{outline:2px solid #fff;outline-offset:2px}
.trd-pill .cancel{width:20px;height:20px;border-radius:50%;border:1px solid currentColor;background:var(--bg1);color:inherit;font:700 calc(14px*var(--fs,1))/1 system-ui;padding:0;cursor:pointer;display:flex;align-items:center;justify-content:center}
.trd-pill .cancel:hover{background:var(--bg5)}.trd-pill .cancel:focus-visible{outline:2px solid #fff;outline-offset:1px}
.trd-pill[data-kind=draft_tp],.trd-pill[data-kind=take_profit]{color:var(--up-fg)}
.trd-pill[data-kind=draft_sl],.trd-pill[data-kind=stop_loss]{color:var(--down-fg)}
.trd-pill[data-kind=draft_entry],.trd-pill[data-kind=pending]{color:var(--accent-fg)}
.trd-pill[data-kind=position]{color:var(--tx1)}
.trd-pill[data-kind^=draft] .body{border-style:dashed}
@media (max-width:700px){.trd-pill .extra{display:none}.trd-pill .body{height:26px}.trd-pill .cancel{width:24px;height:24px}}
`;
