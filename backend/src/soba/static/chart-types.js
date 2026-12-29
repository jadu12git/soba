// Chart types: the list of ways Soba can draw a market, and the math that turns candles into
// what each chart type draws.
//
// This file has NO page or chart code in it (no DOM, no Lightweight Charts). It is plain data and
// plain functions, so the tests in backend/tests/js/ can run it with `node --test`.
//
// The big rule: every chart type is only a different PICTURE of the same simulated market. The
// candles come from the server (one tick stream, aggregated per timeframe). Nothing here changes
// them, invents prices or invents volume. Heikin Ashi, Renko and Line Break prices are derived
// drawings and are never used as trade prices.
//
// Two kinds of chart type:
//   * "time"  types put one point on the chart per candle (Candles, Line, Area, Heikin Ashi...).
//   * "price" types (Renko, Line Break) add a new brick/line only when price moves far enough,
//     however long that takes. They are built from the CLOSING price of each candle of the
//     selected timeframe, so a smaller timeframe gives them finer input. Their bricks are spaced
//     evenly on the chart and are NOT time candles: the time shown for a brick is when it formed.

import { SESSION_CHOICES, TPO_SESSION_CHOICES, TPO_PERIOD_CHOICES } from "./order-flow.js";

// ---- Icons (SVG drawn on a 20x20 grid, stroked with currentColor) -------------------------
const I = {
  bars: '<path d="M5 4v12M3 7h2M5 13h2M12 3v12M10 12h2M12 6h2"/>',
  candles: '<path d="M6 3v3M6 14v3M12 2v4M12 13v3"/><rect x="4" y="6" width="4" height="8" rx=".5" fill="currentColor"/><rect x="10" y="6" width="4" height="7" rx=".5"/>',
  hollow: '<path d="M6 3v3M6 14v3M13 2v4M13 13v3"/><rect x="4" y="6" width="4" height="8" rx=".5"/><rect x="11" y="6" width="4" height="7" rx=".5" fill="currentColor"/>',
  volCandles: '<path d="M5 4v2M5 14v2M13 3v3M13 13v3"/><rect x="3.5" y="6" width="3" height="8" rx=".5" fill="currentColor"/><rect x="9.5" y="6" width="7" height="7" rx=".5"/>',
  line: '<path d="M2 15l5-6 4 3 7-8"/>',
  lineMarkers: '<path d="M2 15l5-6 4 3 7-8"/><circle cx="7" cy="9" r="1.6" fill="currentColor"/><circle cx="11" cy="12" r="1.6" fill="currentColor"/><circle cx="2.5" cy="14.5" r="1.4" fill="currentColor"/><circle cx="17.5" cy="4.5" r="1.4" fill="currentColor"/>',
  step: '<path d="M2 15h4v-5h5v3h4V5h3"/>',
  area: '<path d="M2 15l5-6 4 3 7-8"/><path d="M2 15l5-6 4 3 7-8V18H2z" fill="currentColor" opacity=".3" stroke="none"/>',
  hlcArea: '<path d="M2 9l5-5 4 2 7-4M2 16l5-4 4 2 7-6" opacity=".55"/><path d="M2 9l5-5 4 2 7-4V8l-7 6-4-2-5 4z" fill="currentColor" opacity=".25" stroke="none"/><path d="M2 12l5-4 4 3 7-6"/>',
  baseline: '<path d="M2 10h16" stroke-dasharray="2 2"/><path d="M2 13l4-6 4 2 3 5 5-9"/>',
  columns: '<path d="M3 17V10M7 17V6M11 17V9M15 17V4" stroke-width="2.6"/>',
  highLow: '<rect x="3" y="5" width="3.5" height="9" rx="1"/><rect x="8.5" y="3" width="3.5" height="8" rx="1"/><rect x="14" y="7" width="3.5" height="9" rx="1"/>',
  footprint: '<rect x="3" y="3" width="14" height="14" rx="1"/><path d="M10 3v14M3 8h14M3 12.5h14"/>',
  tpo: '<path d="M3 4h4M3 7h8M3 10h12M3 13h7M3 16h3"/>',
  volumeProfile: '<path d="M3 3v14"/><path d="M3 5h5M3 8h9M3 11h13M3 14h6" stroke-width="2.2"/>',
  heikinAshi: '<path d="M6 2v4M6 14v3M13 4v3M13 13v3"/><rect x="4" y="6" width="4" height="8" rx="1.5" fill="currentColor"/><rect x="11" y="7" width="4" height="6" rx="1.5"/>',
  renko: '<rect x="2" y="12" width="5" height="5"/><rect x="7.5" y="7" width="5" height="5"/><rect x="13" y="2" width="5" height="5" fill="currentColor"/>',
  lineBreak: '<rect x="2" y="11" width="4" height="6"/><rect x="7" y="5" width="4" height="6" fill="currentColor"/><rect x="12" y="2" width="4" height="9"/>',
};

// ---- The registry ------------------------------------------------------------------------
// Every chart type, in the order the menu shows them. Fields:
//   id        unique key (saved in the browser, used by the renderer)
//   name      what the menu says
//   group     menu section; sections are separated by a thin line
//   icon      SVG inner markup (above)
//   kind      "time" (one point per candle) or "price" (bricks form on price movement)
//   draw      how chart-series.js draws it (a Lightweight Charts series type or a custom renderer)
//   needs     data the type needs. "ohlc" and "volume" come with every candle; "volumeAtPrice" and
//             "aggressorSide" come from the server's "orderflow" channel (simulated order flow).
//             A type whose needs aren't all in DATA_AVAILABLE is shown disabled with its blocker.
//   options   settings the user can change, with their defaults
//   blocker   (unavailable types only) why it is disabled, in plain words
export const DATA_AVAILABLE = new Set(["ohlc", "volume", "volumeAtPrice", "aggressorSide"]);

export const CHART_TYPES = [
  { id: "bars", name: "Bars", group: "OHLC", icon: I.bars, kind: "time", draw: "bar", needs: ["ohlc"] },
  { id: "candles", name: "Candles", group: "OHLC", icon: I.candles, kind: "time", draw: "candles", needs: ["ohlc"] },
  { id: "hollow", name: "Hollow candles", group: "OHLC", icon: I.hollow, kind: "time", draw: "candles", needs: ["ohlc"] },
  { id: "volumeCandles", name: "Volume candles", group: "OHLC", icon: I.volCandles, kind: "time", draw: "custom", needs: ["ohlc", "volume"] },

  { id: "line", name: "Line", group: "Line", icon: I.line, kind: "time", draw: "line", needs: ["ohlc"] },
  { id: "lineMarkers", name: "Line with markers", group: "Line", icon: I.lineMarkers, kind: "time", draw: "line", needs: ["ohlc"] },
  { id: "stepLine", name: "Step line", group: "Line", icon: I.step, kind: "time", draw: "line", needs: ["ohlc"] },

  { id: "area", name: "Area", group: "Area", icon: I.area, kind: "time", draw: "area", needs: ["ohlc"] },
  { id: "hlcArea", name: "HLC area", group: "Area", icon: I.hlcArea, kind: "time", draw: "custom", needs: ["ohlc"] },
  { id: "baseline", name: "Baseline", group: "Area", icon: I.baseline, kind: "time", draw: "baseline", needs: ["ohlc"],
    options: { baselinePrice: { label: "Baseline price (empty = middle of the screen)", type: "price", default: null } } },

  { id: "columns", name: "Columns", group: "Range", icon: I.columns, kind: "time", draw: "custom", needs: ["ohlc"] },
  { id: "highLow", name: "High-low", group: "Range", icon: I.highLow, kind: "time", draw: "custom", needs: ["ohlc"] },

  // These three read the simulated order flow (buy/sell volume per price level) from the server's
  // "orderflow" channel. See order-flow.js for the math and order-flow-series.js for the drawing.
  { id: "footprint", name: "Volume footprint", group: "Market profile", icon: I.footprint, kind: "time", draw: "custom",
    needs: ["ohlc", "volumeAtPrice", "aggressorSide"],
    options: {
      rowTicks: { label: "Row size in ticks (0 = auto)", type: "int", min: 0, max: 100000, default: 0 },
      imbalancePercent: { label: "Imbalance at (% of other side)", type: "int", min: 150, max: 1000, default: 300 },
    } },
  { id: "tpo", name: "Time price opportunity", group: "Market profile", icon: I.tpo, kind: "time", draw: "custom",
    needs: ["ohlc", "volumeAtPrice"],
    options: {
      sessionLength: { label: "Session (simulated UTC)", type: "choice", choices: TPO_SESSION_CHOICES, default: "auto" },
      letterPeriod: { label: "Letter every", type: "choice", choices: TPO_PERIOD_CHOICES, default: "auto" },
      rowTicks: { label: "Price step in ticks (0 = auto)", type: "int", min: 0, max: 100000, default: 0 },
      valueArea: { label: "Value area %", type: "int", min: 50, max: 95, default: 70 },
    } },
  { id: "sessionVolumeProfile", name: "Session volume profile", group: "Market profile", icon: I.volumeProfile, kind: "time", draw: "custom",
    needs: ["ohlc", "volumeAtPrice", "aggressorSide"],
    options: {
      session: { label: "Session (simulated UTC)", type: "choice", choices: SESSION_CHOICES, default: "1d" },
      rows: { label: "Rows per session", type: "int", min: 10, max: 200, default: 40 },
      valueArea: { label: "Value area %", type: "int", min: 50, max: 95, default: 70 },
    } },

  { id: "heikinAshi", name: "Heikin Ashi", group: "Derived", icon: I.heikinAshi, kind: "time", draw: "candles", needs: ["ohlc"] },
  { id: "renko", name: "Renko", group: "Derived", icon: I.renko, kind: "price", draw: "candles", needs: ["ohlc"],
    options: {
      brickMethod: { label: "Brick size", type: "choice", choices: [["atr", "ATR"], ["fixed", "Fixed"]], default: "atr" },
      atrLength: { label: "ATR length", type: "int", min: 2, max: 200, default: 14 },
      brickSize: { label: "Fixed brick size", type: "price", default: null },
    } },
  { id: "lineBreak", name: "Line break", group: "Derived", icon: I.lineBreak, kind: "price", draw: "candles", needs: ["ohlc"],
    options: { lineCount: { label: "Lines to break", type: "int", min: 1, max: 10, default: 3 } } },
];

export const DEFAULT_TYPE = "candles";
const BY_ID = new Map(CHART_TYPES.map((t) => [t.id, t]));

export function getChartType(id) { return BY_ID.get(id) ?? null; }

/** True when the server sends everything this chart type needs. */
export function isAvailable(type) { return !!type && type.needs.every((n) => DATA_AVAILABLE.has(n)); }

/** Default option values for a chart type: { optionName: default }. */
export function defaultOptions(type) {
  const out = {};
  for (const [k, spec] of Object.entries(type?.options ?? {})) out[k] = spec.default;
  return out;
}

/**
 * Clean up a saved option object: unknown keys are dropped, bad values fall back to defaults.
 * Saved settings come from the browser, so never trust them blindly.
 */
export function sanitizeOptions(type, saved) {
  const out = defaultOptions(type);
  if (!saved || typeof saved !== "object") return out;
  for (const [k, spec] of Object.entries(type?.options ?? {})) {
    const v = saved[k];
    if (spec.type === "choice" && spec.choices.some(([c]) => c === v)) out[k] = v;
    else if (spec.type === "int" && Number.isInteger(v) && v >= spec.min && v <= spec.max) out[k] = v;
    else if (spec.type === "price" && (v === null || (typeof v === "number" && Number.isFinite(v) && v > 0))) out[k] = v;
  }
  return out;
}

/**
 * Read the saved chart choice ({ type, options: { [typeId]: {...} } }) and make it safe:
 * an unknown or unavailable type falls back to candles.
 */
export function loadPreference(raw) {
  let p = null;
  try { p = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { p = null; }
  const type = getChartType(p?.type);
  const options = {};
  for (const t of CHART_TYPES) if (t.options) options[t.id] = sanitizeOptions(t, p?.options?.[t.id]);
  return { type: type && isAvailable(type) ? type.id : DEFAULT_TYPE, options };
}

// ---- Raw candles ---------------------------------------------------------------------------
// The server sends { t: ms, o, h, l, c: "123.45" (strings), v, n }. We turn that into numbers once.
// buyVolume: the simulated buyer-initiated part of the volume ("bv"). null if the server didn't
// send it (an older server), so indicators that need it show nothing rather than a guess.
export function normalizeCandle(c) {
  return { time: c.t / 1000, open: +c.o, high: +c.h, low: +c.l, close: +c.c, volume: c.v ?? 0, buyVolume: Number.isFinite(c.bv) ? c.bv : null };
}

// ---- Time types: one output point per candle ---------------------------------------------
// Each returns a function (candle, prevCandle) => point. prevCandle is the candle before it (or
// null for the first one); several types color by "did it close higher than the last close?".
// The colors of rising and falling candles. They are "live": when the settings change them,
// everything that imported UP and DOWN sees the new ones (chart-series.js redraws).
export let UP = "#26a69a", DOWN = "#ef5350";
export function setCandleColors(up, down) { UP = up; DOWN = down; }
const upVsPrev = (c, prev) => c.close >= (prev ? prev.close : c.open);

export function ohlcPoint(c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }
export function closePoint(c) { return { time: c.time, value: c.close }; }

/**
 * Hollow candles: the BODY is hollow when close > open (price rose during the candle) and filled
 * when close < open. The COLOR says whether it closed above (green) or below (red) the last close.
 */
export function hollowPoint(c, prev) {
  const color = upVsPrev(c, prev) ? UP : DOWN;
  const hollow = c.close > c.open;
  return { ...ohlcPoint(c), color: hollow ? "rgba(0,0,0,0)" : color, borderColor: color, wickColor: color };
}

/** Full candle for the custom renderers (columns, high-low, HLC area, volume candles). */
export function customPoint(c, prev) {
  // `t` repeats the time: Lightweight Charts hands custom renderers the point WITHOUT its `time`,
  // and the order-flow charts need it to find each candle's footprint.
  return { ...ohlcPoint(c), volume: c.volume, up: upVsPrev(c, prev), t: c.time };
}

// ---- Heikin Ashi ----------------------------------------------------------------------------
// HA close = (O + H + L + C) / 4
// HA open  = (previous HA open + previous HA close) / 2   (first candle: (O + C) / 2)
// HA high  = max(H, HA open, HA close),  HA low = min(L, HA open, HA close)
export function heikinAshiPoint(c, prevHa) {
  const close = (c.open + c.high + c.low + c.close) / 4;
  const open = prevHa ? (prevHa.open + prevHa.close) / 2 : (c.open + c.close) / 2;
  return { time: c.time, open, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close), close };
}

export function heikinAshi(candles) {
  const out = [];
  let prev = null;
  for (const c of candles) { prev = heikinAshiPoint(c, prev); out.push(prev); }
  return out;
}

// ---- Price types: Renko and Line Break -------------------------------------------------------
// Both work in whole price TICKS (integers) so bricks never drift by tiny rounding errors, then
// turn back into prices at the end. Each brick/line remembers the candle time it formed in.

/** Average true range over the last `length` candles (or all, if fewer). 0 for empty input. */
export function averageTrueRange(candles, length) {
  if (!candles.length) return 0;
  const n = Math.min(length, candles.length);
  let sum = 0;
  for (let i = candles.length - n; i < candles.length; i++) {
    const c = candles[i], pc = i > 0 ? candles[i - 1].close : c.open;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  return sum / n;
}

/**
 * The Renko brick size in price units, rounded to the instrument's tick size (at least 1 tick).
 * ATR mode measures it once, from the history loaded when the chart opens, and then keeps it
 * fixed: if it changed with every candle, old bricks would move, which would be confusing.
 */
export function renkoBrickSize(candles, options, tickSize) {
  const raw = options.brickMethod === "fixed" && options.brickSize ? options.brickSize : averageTrueRange(candles, options.atrLength ?? 14);
  return Math.max(1, Math.round(raw / tickSize)) * tickSize;
}

/**
 * Renko builder. feed(time, close) adds one closing price and may add bricks.
 * Rules (traditional, close-based):
 *   * Keep going the same way: one brick for every full brick size beyond the last brick's close.
 *   * Turn around: price must move a full brick beyond the last brick's OPEN (two bricks' worth
 *     from its close), then the new brick starts at that open.
 *   * A big move adds several bricks at once.
 * The first price just sets the starting level; the first brick forms once price moves a brick
 * away from it in either direction.
 */
export function createRenko(brickSize, tickSize) {
  const s = Math.max(1, Math.round(brickSize / tickSize));
  const bricks = []; // { time, o, c } in ticks
  let anchor = null;
  return {
    bricks,
    snapshot() { return { n: bricks.length, anchor }; },
    restore(snap) { bricks.length = snap.n; anchor = snap.anchor; },
    feed(time, close) {
      const p = Math.round(close / tickSize);
      if (anchor === null) { anchor = p; return; }
      if (!bricks.length) {
        // First brick(s): count from the starting level in whichever direction price went.
        const dir = p >= anchor + s ? 1 : p <= anchor - s ? -1 : 0;
        for (let from = anchor; dir && (dir > 0 ? p >= from + s : p <= from - s); from += dir * s) {
          bricks.push({ time, o: from, c: from + dir * s });
        }
        return;
      }
      for (;;) {
        const last = bricks[bricks.length - 1];
        const up = last.c > last.o;
        if (up ? p >= last.c + s : p <= last.c - s) bricks.push({ time, o: last.c, c: last.c + (up ? s : -s) });
        else if (up ? p <= last.o - s : p >= last.o + s) bricks.push({ time, o: last.o, c: last.o + (up ? -s : s) });
        else return;
      }
    },
  };
}

/**
 * Line break builder (default 3-line break). feed(time, close):
 *   * A new line in the same direction forms when the close goes beyond the last line's end.
 *   * A reversal line forms only when the close goes beyond the far end of the last N lines
 *     (all lines, if there are fewer than N). It starts at the last line's start.
 *   * Closes that do neither add nothing.
 * The first price sets the starting level; the first line goes from there to the first different close.
 */
export function createLineBreak(lineCount, tickSize) {
  const lines = []; // { time, o, c } in ticks
  let start = null;
  return {
    bricks: lines,
    snapshot() { return { n: lines.length, start }; },
    restore(snap) { lines.length = snap.n; start = snap.start; },
    feed(time, close) {
      const p = Math.round(close / tickSize);
      if (start === null) { start = p; return; }
      const last = lines[lines.length - 1];
      if (!last) { if (p !== start) lines.push({ time, o: start, c: p }); return; }
      const up = last.c > last.o;
      if (up ? p > last.c : p < last.c) { lines.push({ time, o: last.c, c: p }); return; }
      const recent = lines.slice(-lineCount);
      const extreme = up ? Math.min(...recent.map((l) => Math.min(l.o, l.c))) : Math.max(...recent.map((l) => Math.max(l.o, l.c)));
      if (up ? p < extreme : p > extreme) lines.push({ time, o: last.o, c: p });
    },
  };
}

/** Turn bricks/lines (ticks) into candle points. Bricks have no wicks, so high/low = body. */
export function bricksToPoints(bricks, tickSize, decimals, xOf) {
  const px = (t) => +(t * tickSize).toFixed(decimals);
  return bricks.map((b, i) => {
    const o = px(b.o), c = px(b.c);
    return { time: xOf(i), open: o, high: Math.max(o, c), low: Math.min(o, c), close: c, formedAt: b.time };
  });
}

/** Decimal places of a tick size like 0.01 -> 2, 0.25 -> 2, 1 -> 0. */
export function decimalsOf(tickSize) {
  const s = String(tickSize);
  return s.includes("e-") ? +s.split("e-")[1] : (s.split(".")[1] || "").length;
}
