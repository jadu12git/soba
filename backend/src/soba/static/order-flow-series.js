// Order flow chart drawing: the Volume footprint, Session volume profile and TPO chart types.
//
// Lightweight Charts has none of these built in, so each is a "custom series": the chart tells us
// where every candle is on screen and how to turn a price into a y position, and we paint the
// canvas ourselves. chart-series.js creates the series and feeds it candles; the order flow numbers
// come from a footprint store (order-flow.js) that the page fills from the server's "orderflow"
// channel. Nothing in here invents volume: a candle with no order flow data is drawn as a plain
// candle.
//
//   new OrderFlowView("footprint", () => ({ store, rowSize, options, sessionMs }))
//
// All painting happens in "bitmap" pixels (real screen pixels), so it stays sharp on Retina.

import { UP, DOWN } from "./chart-types.js";
import { footprintStats, imbalance, groupBySession, sessionVolumeProfile, tpoProfile, tpoLetter, compactVolume } from "./order-flow.js";

const ORANGE = "#ff7a1a";
const TEXT = "#e6e8eb";
const MUTED = "#8b93a1";
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";

export class OrderFlowView {
  /**
   * @param mode      "footprint" | "sessionVolumeProfile" | "tpo"
   * @param getState  () => { store, rowSize, options, sessionMs } (read on every paint)
   * @param base      Lightweight Charts' customSeriesDefaultOptions
   */
  constructor(mode, getState, base) {
    this._mode = mode; this._get = getState; this._base = base; this._data = null;
    this._cache = { rev: -1, key: "", sessions: new Map() };
  }
  renderer() { return { draw: (target, toY) => this._draw(target, toY) }; }
  update(data) { this._data = data; }
  priceValueBuilder(p) { return [p.low, p.high, p.close]; }
  isWhitespace(p) { return p.close === undefined; }
  defaultOptions() { return { ...this._base }; }

  _draw(target, toY) {
    const d = this._data;
    if (!d || !d.visibleRange || !d.bars.length) return;
    const st = this._get();
    target.useBitmapCoordinateSpace((scope) => {
      const { context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize } = scope;
      const { from, to } = d.visibleRange;
      const spacing = d.barSpacing * (d.conflationFactor || 1);   // media pixels between candles
      const env = {
        ctx, hr, vr, spacing, st, width: bitmapSize.width, height: bitmapSize.height,
        y: (price) => toY(price) * vr,
        bars: d.bars.slice(from, to).filter((b) => b.originalData.close !== undefined),
        // x (media px) of any candle index, even off screen: candles are evenly spaced.
        xOfIndex: (i) => d.bars[from].x + (i - from) * spacing,
        all: d.bars,
      };
      if (this._mode === "footprint") drawFootprints(env);
      else drawSessions(env, this._mode, this._sessions(st));
    });
  }

  // Session profiles, recomputed only when new order flow arrives or settings change.
  _sessions(st) {
    const key = `${st.sessionMs}|${st.options.valueArea}|${st.rowSize}`;
    const c = this._cache;
    if (c.rev === st.store.rev && c.key === key) return c.sessions;
    const groups = groupBySession(st.store.all(), st.sessionMs);
    const out = new Map();
    for (const [start, fps] of groups) {
      const prof = this._mode === "tpo"
        ? tpoProfile(fps, st.options.valueArea, st.rowSize)
        : sessionVolumeProfile(fps, st.options.valueArea, st.rowSize);
      // The oldest session may start before the order flow we were sent: then it's only partial.
      if (fps[0].time > start) prof.complete = false;
      out.set(start, prof);
    }
    this._cache = { rev: st.store.rev, key, sessions: out };
    return out;
  }
}

// ---- Plain candle (used where there is no order flow, and under the session profiles) ----------
function plainCandle(env, b, alpha = 1) {
  const { ctx, hr, spacing, y } = env, p = b.originalData;
  const x = Math.round(b.x * hr);
  const color = p.close >= p.open ? UP : DOWN;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  const wick = Math.max(1, Math.floor(hr));
  ctx.fillRect(x - (wick >> 1), Math.round(y(p.high)), wick, Math.max(1, Math.round(y(p.low) - y(p.high))));
  const w = Math.max(1, Math.floor(spacing * 0.6 * hr));
  const top = Math.round(y(Math.max(p.open, p.close))), bottom = Math.round(y(Math.min(p.open, p.close)));
  ctx.fillRect(x - (w >> 1), top, w, Math.max(1, bottom - top));
  ctx.globalAlpha = 1;
}

// ---- Volume footprint ---------------------------------------------------------------------------
// Zoomed in (wide candles): each price row shows "sell | buy" numbers in two cells, shaded by size.
//   A strong one-sided row (imbalance) gets bright text, the busiest row (POC) an orange outline,
//   and the candle's delta (buy - sell) is written under it. A thin candle sits on the left edge.
// Zoomed out: each row becomes a small horizontal bar (red = selling, green = buying).
function drawFootprints(env) {
  const { ctx, hr, vr, spacing, st, y, bars } = env;
  const rowSize = st.rowSize;
  const ratio = (st.options.imbalancePercent ?? 300) / 100;
  if (!rowSize || spacing < 5) { for (const b of bars) plainCandle(env, b); return; }
  const rowPx = Math.abs(y(rowSize) - y(0)) / vr;                  // media px per row
  const wide = spacing >= 64 && rowPx >= 11;
  const fontPx = Math.min(12, Math.max(8, rowPx * 0.72));
  ctx.textBaseline = "middle";

  for (const b of bars) {
    const p = b.originalData, fp = st.store.get(p.t);
    if (!fp || !fp.complete) { plainCandle(env, b); continue; }
    const s = footprintStats(fp);
    const boxW = spacing * 0.88 * hr;
    const left = Math.round(b.x * hr - boxW / 2);
    const strip = Math.max(2, Math.round(3 * hr));
    // Thin candle on the left edge: wick and body.
    const up = p.close >= p.open;
    ctx.fillStyle = up ? UP : DOWN;
    ctx.fillRect(left, Math.round(y(p.high)), Math.max(1, Math.floor(hr)), Math.max(1, Math.round(y(p.low) - y(p.high))));
    const bt = Math.round(y(Math.max(p.open, p.close))), bb = Math.round(y(Math.min(p.open, p.close)));
    ctx.fillRect(left, bt, strip, Math.max(1, bb - bt));
    const cellsLeft = left + strip + Math.round(2 * hr);
    const cellsW = Math.max(1, left + boxW - cellsLeft);
    const maxRow = fp.rows.reduce((m, r) => Math.max(m, r.buy + r.sell), 1);

    for (const r of fp.rows) {
      const top = Math.round(y(r.price + rowSize)), bottom = Math.round(y(r.price));
      const h = Math.max(1, bottom - top - (wide ? 1 : 0));
      if (wide) {
        const half = cellsW / 2;
        ctx.fillStyle = rgba(DOWN, 0.10 + 0.55 * r.sell / Math.max(1, s.maxSide));
        ctx.fillRect(cellsLeft, top, half - hr, h);
        ctx.fillStyle = rgba(UP, 0.10 + 0.55 * r.buy / Math.max(1, s.maxSide));
        ctx.fillRect(cellsLeft + half, top, half, h);
        const imb = imbalance(r, ratio, 2);
        ctx.textAlign = "right";
        ctx.fillStyle = imb === "sell" ? "#ff8a80" : TEXT;
        ctx.font = `${imb === "sell" ? "700 " : ""}${Math.round(fontPx * vr)}px ${FONT}`;
        ctx.fillText(compactVolume(r.sell), cellsLeft + half - 4 * hr, top + h / 2);
        ctx.textAlign = "left";
        ctx.fillStyle = imb === "buy" ? "#69f0ae" : TEXT;
        ctx.font = `${imb === "buy" ? "700 " : ""}${Math.round(fontPx * vr)}px ${FONT}`;
        ctx.fillText(compactVolume(r.buy), cellsLeft + half + 3 * hr, top + h / 2);
      } else {
        const sellW = cellsW * r.sell / maxRow, buyW = cellsW * r.buy / maxRow;
        ctx.fillStyle = rgba(DOWN, 0.7);
        ctx.fillRect(cellsLeft, top, Math.max(0, sellW), h);
        ctx.fillStyle = rgba(UP, 0.7);
        ctx.fillRect(cellsLeft + sellW, top, Math.max(0, buyW), h);
      }
      if (r.price === s.poc) {
        ctx.strokeStyle = ORANGE; ctx.lineWidth = Math.max(1, Math.round(hr));
        ctx.strokeRect(cellsLeft + 0.5, top + 0.5, cellsW - 1, Math.max(1, bottom - top) - 1);
      }
    }
    if (spacing >= 34) {
      // Delta: buying minus selling for the whole candle.
      ctx.font = `600 ${Math.round(Math.min(11, spacing / 5) * vr)}px ${FONT}`;
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillStyle = s.delta >= 0 ? UP : DOWN;
      const lowRow = fp.rows[0]?.price ?? p.low;
      ctx.fillText((s.delta > 0 ? "+" : "") + compactVolume(s.delta), left + boxW / 2, Math.round(y(Math.min(p.low, lowRow))) + 4 * vr);
      ctx.textBaseline = "middle";
    }
  }
}

// ---- Session volume profile and TPO ----------------------------------------------------------------
function drawSessions(env, mode, sessions) {
  const { ctx, hr, vr, spacing, st, y, bars, all, xOfIndex, width: W, height: H } = env;
  const rowSize = st.rowSize;
  // Candles stay under the volume profile. TPO replaces them: its letters ARE the price action.
  if (mode !== "tpo") for (const b of bars) plainCandle(env, b, 0.9);
  if (!rowSize || !bars.length) return;

  const sessionSec = st.sessionMs / 1000;
  const first = bars[0].originalData.t, last = bars[bars.length - 1].originalData.t;
  // Find a candle's index from its time (candles are sorted by time).
  const indexAtOrAfter = (time) => {
    let lo = 0, hi = all.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (all[m].originalData.t < time) lo = m + 1; else hi = m; }
    return lo;
  };

  for (const [start, prof] of sessions) {
    if (start + sessionSec <= first || start > last || !prof.rows.length) continue;
    if (!prof.complete) continue; // part of it is older than the stored order flow: don't guess
    const i0 = indexAtOrAfter(start), i1 = indexAtOrAfter(start + sessionSec);
    if (i0 >= all.length) continue;
    const x0 = xOfIndex(i0) - spacing / 2;
    const x1 = xOfIndex(Math.max(i0, i1 - 1)) + spacing / 2;
    const sx0 = Math.round(x0 * hr), sx1 = Math.round(x1 * hr), width = sx1 - sx0;
    if (width < 2) continue;

    if (mode === "sessionVolumeProfile") {
      // The volume profile hangs off the left edge of the session's VISIBLE part, so a long session
      // that started off screen (say 1 day on a 1-minute chart) still shows its profile.
      const vx0 = Math.max(sx0, 0), vWidth = Math.min(sx1, W) - vx0;
      if (vWidth < 2) continue;
      drawVolumeProfile(ctx, prof, rowSize, vx0, vWidth, y, hr);
    } else {
      // A TPO profile sits on its own session's time span, starting where the session starts,
      // and never spills into the next session.
      ctx.save();
      ctx.beginPath(); ctx.rect(sx0, 0, width, H); ctx.clip();
      drawTpo(ctx, prof, rowSize, sx0, width, y, hr, vr);
      ctx.restore();
    }

    // POC (solid) and value area high / low (dashed) across the session.
    const line = (price, dash, label) => {
      const yy = Math.round(y(price)) + 0.5;
      ctx.strokeStyle = ORANGE; ctx.lineWidth = Math.max(1, Math.round(hr * (dash ? 1 : 1.5)));
      ctx.setLineDash(dash ? [4 * hr, 3 * hr] : []);
      ctx.beginPath(); ctx.moveTo(sx0, yy); ctx.lineTo(sx1, yy); ctx.stroke();
      ctx.setLineDash([]);
      if (width > 70 * hr) {
        ctx.font = `600 ${Math.round(9 * vr)}px ${FONT}`; ctx.fillStyle = ORANGE;
        ctx.textAlign = "right"; ctx.textBaseline = "bottom";
        ctx.fillText(label, sx1 - 3 * hr, yy - 2 * vr);
      }
    };
    line(prof.poc + rowSize / 2, false, "POC");
    line(prof.vah, true, "VAH");
    line(prof.val, true, "VAL");
    // Session divider.
    ctx.fillStyle = "rgba(255,122,26,.18)";
    ctx.fillRect(sx0, 0, Math.max(1, Math.round(hr)), H);
  }
}

function drawVolumeProfile(ctx, prof, rowSize, sx0, width, y, hr) {
  // Bars grow right from the session's start; the longest takes 60% of the session's width.
  const maxW = width * 0.6;
  prof.rows.forEach((r, i) => {
    const top = Math.round(y(r.price + rowSize)), bottom = Math.round(y(r.price));
    const h = Math.max(1, bottom - top - (bottom - top > 3 ? 1 : 0));
    const inVa = i >= prof.lo && i <= prof.hi;
    const a = inVa ? 0.6 : 0.25;
    const buyW = maxW * r.buy / Math.max(1, prof.maxVolume), sellW = maxW * r.sell / Math.max(1, prof.maxVolume);
    ctx.fillStyle = rgba(UP, a); ctx.fillRect(sx0 + Math.round(hr), top, buyW, h);
    ctx.fillStyle = rgba(DOWN, a); ctx.fillRect(sx0 + Math.round(hr) + buyW, top, sellW, h);
  });
}

function drawTpo(ctx, prof, rowSize, sx0, width, y, hr, vr) {
  // One letter per period that traded at the price; letters line up left to right.
  const cw = Math.max(2 * hr, Math.min(11 * hr, (width * 0.92) / Math.max(1, prof.maxCount)));
  const rowH = Math.abs(y(rowSize) - y(0));
  const letters = cw >= 6 * hr && rowH >= 7 * vr;   // too small for a readable letter: draw blocks
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.round(Math.min(rowH * 0.95, cw * 1.2, 12 * vr))}px ${FONT}`;
  prof.rows.forEach((r, i) => {
    const top = Math.round(y(r.price + rowSize)), bottom = Math.round(y(r.price));
    const h = Math.max(1, bottom - top);
    const inVa = i >= prof.lo && i <= prof.hi;
    if (i === prof.pocIndex) { ctx.fillStyle = "rgba(255,122,26,.22)"; ctx.fillRect(sx0, top, r.letters.length * cw, h); }
    r.letters.forEach((period, k) => {
      const x = sx0 + Math.round(hr) + k * cw;
      ctx.fillStyle = inVa ? ORANGE : MUTED;
      if (letters) ctx.fillText(tpoLetter(period), x + cw / 2, top + h / 2);
      else ctx.fillRect(x, top + (h > 3 ? 1 : 0), Math.max(1, cw - hr), Math.max(1, h - (h > 3 ? 2 : 0)));
    });
  });
}
