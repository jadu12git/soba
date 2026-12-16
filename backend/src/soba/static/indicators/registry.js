// Indicator registry: the list of indicators Soba knows, what each one needs, and the checks that
// keep user settings valid. No page or chart code here (the Node tests run it).
//
// An indicator DEFINITION is a plain object. Fields:
//
//   id          unique key, saved in the browser (never rename one)
//   name        full name shown in the library, e.g. "Exponential Moving Average"
//   shortName   abbreviation shown in legends, e.g. "EMA"
//   category    one of CATEGORIES below (not the virtual ones like "favorites")
//   description one sentence for the library list
//   doc         how it is calculated, in plain words (shown by the (i) button)
//   plot        "overlay" (drawn on the price chart) or "pane" (its own panel under the chart)
//   needs       market data it reads: "ohlc", "volume", "buyVolume" (all on every candle). A
//               need not in DATA_AVAILABLE makes the indicator show as unavailable with the reason
//   mtf         false if it can't be calculated on another timeframe (session or drawing-based ones)
//   inputs      calculation settings: [{ key, label, type, default, min, max, step, choices }]
//               type is "int", "float", "source" (open/high/low/close/hl2/hlc3/ohlc4),
//               "select" (choices: [[value, label]...]) or "bool"
//   outputs     what it draws: [{ key, title, type: "line" | "histogram" | "dots" | "object", color, negColor?,
//               lineWidth?, when?, colorBy?, shift?, opacity? }]
//               type "object" is not a series: it is a style slot (colour, width, opacity, show) for the
//               shapes an indicator draws with objects() (boxes, levels, labels; see objects-layer.js).
//               opacity (0..100) on an object output means its boxes are filled with that opacity
//               colorBy (histograms): "sign" (default: color when >= 0, negColor below), "change"
//               (color when higher than the previous bar), "candle" (color when the candle closed up)
//               gaps: true if the line switches off and on (it is drawn with breaks instead of
//               being joined across the missing candles)
//               shift(p): draw each value this many candles later (+) or earlier (-), like
//               Ichimoku's cloud. Only the DRAWING moves; the value still belongs to its own candle.
//               when(p), optional: false if this output is switched off by the settings (e.g. RSI's MA)
//   fills       (optional) shaded areas between two outputs: [{ between: [keyA, keyB], color, negColor?,
//               opacity (0..100), title }]; negColor is used where A is below B
//   levels      (pane only, optional) fixed horizontal lines, e.g. RSI 70 / 30: [{ value, label }]
//   range       (pane only, optional) fixed scale { min, max }, e.g. RSI 0..100
//   warmup(p)   how many closed candles it needs before the first value
//   repaint     "none": a closed candle's value never changes after it closes. Only the forming
//               candle's value moves (and it is drawn as provisional).
//               "delayed": nothing is ever changed, but some shapes are only KNOWN some candles after
//               the candle they are drawn on (a swing high is confirmed `right` candles later).
//               "redraws": the drawing is rebuilt from the latest information (auto Fibonacci moves
//               to the newest swing). Values on past candles still use no future data.
//               Anything but "none" needs repaintNote: one sentence saying exactly what happens.
//   label(p)    the legend text for these settings, e.g. "EMA 20 close"
//   create(p, ctx) returns a calculator { push(bar), peek(bar) } (see math.js) whose results are
//               { [output key]: number | null }. ctx = { barSeconds } (the candle length, for
//               indicators that annualise, like Historical Volatility)
//               A calculator may also have:
//                 objects(forming, env) the shapes to draw now (see objects-layer.js). forming is the
//                   forming candle or null; anything that depends on it must say provisional: true.
//                   env.flow is the order-flow store for indicators that need "volumeAtPrice".
//                 summary(forming) a short text for the legend, e.g. "Trend up"
//   check(p)    (optional) extra rule across inputs; returns an error message or null

import { SOURCES } from "./math.js";

// Library sections. "virtual" ones are built from the user's own lists, not from a category.
export const CATEGORIES = [
  { id: "favorites", name: "Favorites", virtual: true },
  { id: "recent", name: "Recently used", virtual: true },
  { id: "applied", name: "On this chart", virtual: true },
  { id: "all", name: "All indicators", virtual: true },
  { id: "trend", name: "Trend" },
  { id: "momentum", name: "Momentum" },
  { id: "volatility", name: "Volatility" },
  { id: "volume", name: "Volume" },
  { id: "structure", name: "Market structure" },
  { id: "levels", name: "Support & resistance" },
  { id: "metrics", name: "Metrics" },
  { id: "strategies", name: "Strategies" },
];

// What the page can feed indicators today. Candles carry OHLC and total volume.
// "buyVolume" is the simulated buyer-initiated volume ("bv") the server adds to every candle.
// "volumeAtPrice" is the simulated volume traded at each price (the server's order-flow channel);
// the page passes it in through a separate subscription, only for indicators that need it.
export const DATA_AVAILABLE = new Set(["ohlc", "volume", "buyVolume", "volumeAtPrice"]);
export const DATA_BLOCKERS = {};

export const LINE_STYLES = [[0, "Solid"], [1, "Dotted"], [2, "Dashed"]];

const INPUT_TYPES = new Set(["int", "float", "source", "select", "bool"]);
const OUTPUT_TYPES = new Set(["line", "histogram", "dots", "object"]);
const REPAINT = new Set(["none", "delayed", "redraws"]);
const COLOR_BY = new Set(["sign", "change", "candle"]);

const registry = new Map();

/** Add a definition after checking it is complete. Throws on a broken definition. */
export function defineIndicator(def) {
  const problems = checkDefinition(def);
  if (problems.length) throw new Error(`indicator ${def?.id}: ${problems.join("; ")}`);
  if (registry.has(def.id)) throw new Error(`duplicate indicator id ${def.id}`);
  registry.set(def.id, Object.freeze(def));
  return def;
}

export function checkDefinition(def) {
  const p = [];
  if (!def || typeof def.id !== "string" || !/^[a-z][a-z0-9_]*$/.test(def.id)) p.push("id must be lower_snake_case");
  for (const k of ["name", "shortName", "description", "doc"]) if (!def?.[k]) p.push(`missing ${k}`);
  if (!CATEGORIES.some((c) => c.id === def?.category && !c.virtual)) p.push("unknown category");
  if (!["overlay", "pane"].includes(def?.plot)) p.push("plot must be overlay or pane");
  if (!Array.isArray(def?.needs) || !def.needs.length) p.push("needs is required");
  if (!Array.isArray(def?.inputs)) p.push("inputs must be a list");
  else for (const i of def.inputs) {
    if (!i.key || !i.label || !INPUT_TYPES.has(i.type)) p.push(`bad input ${i.key}`);
    if (i.type === "select" && !i.choices?.some(([v]) => v === i.default)) p.push(`input ${i.key} default not in choices`);
  }
  if (!Array.isArray(def?.outputs) || !def.outputs.length) p.push("outputs is required");
  else for (const o of def.outputs) {
    if (!o.key || !o.title || !OUTPUT_TYPES.has(o.type) || !o.color) p.push(`bad output ${o.key}`);
    if (o.colorBy && !COLOR_BY.has(o.colorBy)) p.push(`bad colorBy on ${o.key}`);
    if (o.shift && typeof o.shift !== "function") p.push(`shift on ${o.key} must be a function`);
  }
  for (const f of def?.fills ?? []) {
    if (!f.between?.every((k) => def.outputs?.some((o) => o.key === k)) || !HEX.test(f.color)) p.push("bad fill");
  }
  for (const f of ["warmup", "label", "create"]) if (typeof def?.[f] !== "function") p.push(`${f} must be a function`);
  if (!REPAINT.has(def?.repaint)) p.push('repaint must be "none", "delayed" or "redraws"');
  else if (def.repaint !== "none" && !def.repaintNote) p.push("repaintNote is required when repaint isn't none");
  if (def?.outputs?.some((o) => o.type === "object") && def.plot !== "overlay") p.push("object outputs are only drawn on the price chart");
  if (def?.outputs?.some((o) => o.type === "object") && def.mtf !== false) p.push("indicators that draw objects must set mtf: false");
  return p;
}

export const getIndicator = (id) => registry.get(id) ?? null;
export const allIndicators = () => [...registry.values()];

/** Is everything this indicator reads available? Returns null if yes, else the reason. */
export function blocker(def) {
  for (const n of def.needs) if (!DATA_AVAILABLE.has(n)) return DATA_BLOCKERS[n] ?? `Needs ${n} data, which the market doesn't provide yet.`;
  return null;
}

export const defaultParams = (def) => Object.fromEntries(def.inputs.map((i) => [i.key, i.default]));

export function defaultStyle(def) {
  const st = Object.fromEntries(def.outputs.map((o) => [o.key, {
    color: o.color, negColor: o.negColor ?? o.color, lineWidth: o.lineWidth ?? 2, lineStyle: o.lineStyle ?? 0, visible: true,
    ...(o.opacity !== undefined ? { opacity: o.opacity } : {}),
  }]));
  if (def.fills?.length) st.fills = def.fills.map((f) => ({ color: f.color, negColor: f.negColor ?? f.color, opacity: f.opacity ?? 10, visible: true }));
  return st;
}

/**
 * Check user-entered settings. Returns { params, errors } where params has every input (invalid
 * or missing ones replaced by the default) and errors maps input key -> message.
 */
export function validateParams(def, raw) {
  const params = {}, errors = {};
  for (const i of def.inputs) {
    const v = raw?.[i.key];
    const r = checkInput(i, v);
    if (r.error) { errors[i.key] = r.error; params[i.key] = i.default; } else params[i.key] = r.value;
  }
  if (!Object.keys(errors).length && def.check) {
    const msg = def.check(params);
    if (msg) errors._ = msg;
  }
  return { params, errors };
}

function checkInput(i, v) {
  if (v === undefined || v === null || v === "") return { value: i.default };
  switch (i.type) {
    case "int": case "float": {
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isFinite(n)) return { error: "Enter a number" };
      if (i.type === "int" && !Number.isInteger(n)) return { error: "Enter a whole number" };
      if (i.min !== undefined && n < i.min) return { error: `At least ${i.min}` };
      if (i.max !== undefined && n > i.max) return { error: `At most ${i.max}` };
      return { value: n };
    }
    case "source": return SOURCES.some(([k]) => k === v) ? { value: v } : { error: "Unknown source" };
    case "select": return i.choices.some(([k]) => k === v) ? { value: v } : { error: "Unknown choice" };
    case "bool": return typeof v === "boolean" ? { value: v } : { error: "Must be on or off" };
    default: return { error: "Unknown input type" };
  }
}

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** Clean saved style (colors must be #rrggbb or #rrggbbaa, widths 1..4). Unknown keys are dropped. */
export function sanitizeStyle(def, raw) {
  const base = defaultStyle(def), out = {};
  for (const o of def.outputs) {
    const r = raw?.[o.key] ?? {}, d = base[o.key];
    out[o.key] = {
      color: HEX.test(r.color) ? r.color : d.color,
      negColor: HEX.test(r.negColor) ? r.negColor : d.negColor,
      lineWidth: [1, 2, 3, 4].includes(r.lineWidth) ? r.lineWidth : d.lineWidth,
      lineStyle: [0, 1, 2].includes(r.lineStyle) ? r.lineStyle : d.lineStyle,
      visible: typeof r.visible === "boolean" ? r.visible : d.visible,
    };
    if (d.opacity !== undefined) out[o.key].opacity = Number.isInteger(r.opacity) && r.opacity >= 0 && r.opacity <= 100 ? r.opacity : d.opacity;
  }
  if (base.fills) {
    out.fills = base.fills.map((d, i) => {
      const r = raw?.fills?.[i] ?? {};
      return {
        color: HEX.test(r.color) ? r.color : d.color,
        negColor: HEX.test(r.negColor) ? r.negColor : d.negColor,
        opacity: Number.isInteger(r.opacity) && r.opacity >= 0 && r.opacity <= 100 ? r.opacity : d.opacity,
        visible: typeof r.visible === "boolean" ? r.visible : d.visible,
      };
    });
  }
  return out;
}

/**
 * Search the library. Empty query returns everything. Ranked: exact abbreviation, then name or
 * abbreviation starting with the query, then the query anywhere in name, abbreviation, category
 * or keywords.
 */
export function searchIndicators(query, list = allIndicators()) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return list.slice();
  const scored = [];
  for (const d of list) {
    const short = d.shortName.toLowerCase(), name = d.name.toLowerCase();
    const cat = CATEGORIES.find((c) => c.id === d.category)?.name.toLowerCase() ?? "";
    const hay = [name, short, cat, ...(d.keywords ?? [])].join(" ");
    let score = 0;
    if (short === q) score = 3;
    else if (short.startsWith(q) || name.startsWith(q)) score = 2;
    else if (q.split(/\s+/).every((w) => hay.includes(w))) score = 1;
    if (score) scored.push([score, d]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).map(([, d]) => d);
}

/** A short "SOURCE" label, e.g. "close" -> "close", "hlc3" -> "hlc3". */
export const sourceLabel = (src) => SOURCES.find(([k]) => k === src)?.[1] ?? src;
