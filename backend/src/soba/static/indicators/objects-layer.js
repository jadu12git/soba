// Draws the SHAPES of Stage 3 indicators (boxes, levels, labels, lines, volume profiles) on the
// price pane. Indicators describe shapes as plain objects; this file turns them into pixels.
//
// A shape uses chart times (seconds, the open time of a candle) and prices, never pixels, so it
// stays in place when the chart scrolls or zooms. Shapes:
//
//   { type: "box",   t0, t1, top, bottom, style, text?, ended?, provisional? }   t1 null = up to now
//   { type: "hline", t0, t1, price, style, text?, showPrice?, provisional? }      t1 null = to the right edge
//   { type: "seg",   t0, p0, t1, p1, style, text?, provisional? }                  a straight line
//   { type: "path",  points: [[time, price]...], style }                           a polyline
//   { type: "label", t, price, text, at: "above" | "below", style, provisional? }
//   { type: "profile", t0, t1, rows: [{price, buy, sell, volume}], rowSize, maxVolume, poc, vah, val,
//     widthPct, split }   (uses the styles buy, sell, poc, va)
//
// `style` names one of the indicator's "object" outputs; its colour, width, line style, fill
// opacity and Show switch come from the instance's Style settings. Provisional shapes (they depend
// on the forming candle) are drawn faded and dashed; ended ones (a mitigated gap) are faded.
//
// It is a Lightweight Charts "series primitive" on an invisible carrier series, so the chart calls
// it whenever it repaints and it uses the chart's own time and price coordinates.

const FONT = "11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";

export function rgba(hex, alpha) {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

const dash = (style, w) => (style === 1 ? [w, 2 * w] : style === 2 ? [5 * w, 4 * w] : []);

export class ObjectLayer {
  /**
   * @param chart the chart
   * @param get   { objects(): shape[], style(key): {color, lineWidth, lineStyle, opacity?, visible}, shown(): bool, precision(): number }
   */
  constructor(chart, get) {
    this.chart = chart; this.get = get; this.series = null; this.requestUpdate = null;
    this.views = [
      { zOrder: () => "bottom", renderer: () => ({ draw: () => {}, drawBackground: (t) => this.draw(t, "back") }) },
      { zOrder: () => "top", renderer: () => ({ draw: (t) => this.draw(t, "front") }) },
    ];
  }
  attached({ series, requestUpdate }) { this.series = series; this.requestUpdate = requestUpdate; }
  detached() { this.series = null; }
  paneViews() { return this.views; }
  updateAllViews() {}
  update() { this.requestUpdate?.(); }

  draw(target, layer) {
    const { series, get } = this;
    if (!series || !get.shown()) return;
    const ts = this.chart.timeScale();
    const objs = get.objects();
    if (!objs.length) return;
    const x = (t) => (t === null || t === undefined ? null : ts.timeToCoordinate(t));
    const y = (p) => series.priceToCoordinate(p);
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const W = bitmapSize.width / hr;
      const offscreen = (a, b) => (a === null && b === null) || Math.max(a ?? -1, b ?? W + 1) < 0 || Math.min(a ?? W + 1, b ?? -1) > W;
      ctx.save();
      ctx.font = FONT.replace("11px", `${11 * vr}px`);
      this.slots = new Map();     // labels on the same candle and side stack instead of overlapping
      for (const o of objs) {
        const st = o.type === "profile" ? null : get.style(o.style);
        if (st && !st.visible) continue;
        const alpha = o.provisional ? 0.55 : o.ended ? 0.45 : 1;
        if (layer === "back" && o.type === "box") this.box(ctx, o, st, alpha, x, y, W, hr, vr, offscreen);
        else if (layer === "back" && o.type === "profile") this.profile(ctx, o, alpha, x, y, W, hr, vr);
        else if (layer === "front" && (o.type === "hline" || o.type === "seg")) this.line(ctx, o, st, alpha, x, y, W, hr, vr, offscreen);
        else if (layer === "front" && o.type === "path") this.path(ctx, o, st, x, y, hr, vr);
        else if (layer === "front" && o.type === "label") this.label(ctx, o, st, alpha, x, y, W, hr, vr);
      }
      ctx.restore();
    });
  }

  box(ctx, o, st, alpha, x, y, W, hr, vr, offscreen) {
    const x0 = x(o.t0), x1 = o.t1 === null ? W : x(o.t1);
    const yt = y(o.top), yb = y(o.bottom);
    if (x0 === null || x1 === null || yt === null || yb === null || offscreen(x0, x1)) return;
    const left = Math.max(-2, x0) * hr, right = Math.min(W + 2, x1) * hr;
    ctx.fillStyle = rgba(st.color, ((st.opacity ?? 15) / 100) * alpha);
    ctx.fillRect(left, yt * vr, right - left, (yb - yt) * vr);
    ctx.strokeStyle = rgba(st.color, 0.7 * alpha);
    ctx.lineWidth = st.lineWidth * hr;
    ctx.setLineDash(o.provisional ? dash(2, hr) : dash(st.lineStyle ?? 0, hr));
    ctx.strokeRect(left, yt * vr, right - left, (yb - yt) * vr);
    if (o.text && x0 >= -40) {
      ctx.fillStyle = rgba(st.color, 0.95 * alpha);
      ctx.textBaseline = "top"; ctx.textAlign = "left";
      ctx.fillText(o.text, (Math.max(0, x0) + 4) * hr, (yt + 2) * vr);
    }
  }

  line(ctx, o, st, alpha, x, y, W, hr, vr, offscreen) {
    const hl = o.type === "hline";
    const x0 = x(o.t0), x1 = hl && o.t1 === null ? W : x(o.t1);
    const y0 = y(hl ? o.price : o.p0), y1 = y(hl ? o.price : o.p1);
    if (x0 === null || x1 === null || y0 === null || y1 === null || offscreen(x0, x1)) return;
    ctx.strokeStyle = rgba(st.color, alpha);
    ctx.lineWidth = st.lineWidth * hr;
    ctx.setLineDash(o.provisional ? dash(2, hr) : dash(st.lineStyle ?? 0, hr));
    ctx.beginPath(); ctx.moveTo(x0 * hr, y0 * vr); ctx.lineTo(x1 * hr, y1 * vr); ctx.stroke();
    let text = o.text ?? "";
    if (o.showPrice) text = `${text}${text ? "  " : ""}${o.price.toFixed(this.get.precision())}`;
    if (!text) return;
    ctx.fillStyle = rgba(st.color, alpha);
    ctx.textBaseline = "bottom";
    if (hl) { ctx.textAlign = "right"; ctx.fillText(text, (Math.min(W, x1) - 6) * hr, (y0 - 2) * vr); }
    else { ctx.textAlign = "center"; ctx.fillText(text, ((x0 + x1) / 2) * hr, (Math.min(y0, y1) - 2) * vr); }
  }

  path(ctx, o, st, x, y, hr, vr) {
    ctx.strokeStyle = st.color;
    ctx.lineWidth = st.lineWidth * hr;
    ctx.setLineDash(dash(st.lineStyle ?? 0, hr));
    ctx.beginPath();
    let pen = false;
    for (const [t, p] of o.points) {
      const px = x(t), py = p === null || p === undefined ? null : y(p);
      if (px === null || py === null) { pen = false; continue; }
      if (pen) ctx.lineTo(px * hr, py * vr); else { ctx.moveTo(px * hr, py * vr); pen = true; }
    }
    ctx.stroke();
  }

  label(ctx, o, st, alpha, x, y, W, hr, vr) {
    const px = x(o.t), py = y(o.price);
    if (px === null || py === null || px < -30 || px > W + 30) return;
    ctx.setLineDash([]);
    ctx.fillStyle = rgba(st.color, alpha);
    ctx.textAlign = "center";
    const above = o.at !== "below";
    ctx.textBaseline = above ? "bottom" : "top";
    const slot = `${Math.round(px)}:${above}`;
    const n = this.slots.get(slot) ?? 0;
    this.slots.set(slot, n + 1);
    const off = 4 + n * 13;
    ctx.fillText(o.text, px * hr, (py + (above ? -off : off)) * vr);
  }

  profile(ctx, o, alpha, x, y, W, hr, vr) {
    const x0 = x(o.t0), x1 = x(o.t1);
    if (x0 === null || x1 === null || x1 < 0 || x0 > W || !o.maxVolume) return;
    const span = Math.max(x1 - x0, 24) * (o.widthPct / 100);
    const buy = this.get.style("buy"), sell = this.get.style("sell"), poc = this.get.style("poc"), va = this.get.style("va");
    for (const r of o.rows) {
      const yt = y(r.price + o.rowSize), yb = y(r.price);
      if (yt === null || yb === null) continue;
      const inVa = r.price + o.rowSize <= o.vah + 1e-9 && r.price >= o.val - 1e-9;
      const k = (inVa ? 1 : 0.5) * alpha;
      const len = (r.volume / o.maxVolume) * span;
      const top = yt * vr + 0.5, h = Math.max(1, (yb - yt) * vr - 1);
      if (o.split && r.volume) {
        const lb = len * (r.buy / r.volume);
        if (buy.visible) { ctx.fillStyle = rgba(buy.color, (buy.opacity ?? 45) / 100 * k); ctx.fillRect(x0 * hr, top, lb * hr, h); }
        if (sell.visible) { ctx.fillStyle = rgba(sell.color, (sell.opacity ?? 45) / 100 * k); ctx.fillRect((x0 + lb) * hr, top, (len - lb) * hr, h); }
      } else if (buy.visible) {
        ctx.fillStyle = rgba(buy.color, (buy.opacity ?? 45) / 100 * k); ctx.fillRect(x0 * hr, top, len * hr, h);
      }
    }
    const hline = (st, price) => {
      const py = y(price);
      if (py === null || !st.visible) return;
      ctx.strokeStyle = rgba(st.color, alpha); ctx.lineWidth = st.lineWidth * hr;
      ctx.setLineDash(dash(st.lineStyle ?? 0, hr));
      ctx.beginPath(); ctx.moveTo(x0 * hr, py * vr); ctx.lineTo(Math.max(x1, x0 + span) * hr, py * vr); ctx.stroke();
    };
    hline(va, o.vah); hline(va, o.val); hline(poc, o.poc);
  }
}
