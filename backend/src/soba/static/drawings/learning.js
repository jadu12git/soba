// Learning Assist: beginner guidance for each tool, step-by-step placement hints, and
// "Review my analysis", a set of plain rules that look at your drawings next to the candles.
//
// The review only reads CLOSED candles that are already on your chart, never the candle still
// forming and never anything ahead of it, so it can't leak future prices. It describes your
// drawings ("this line has 2 touches"); it never says what price will do. No DOM in this file.

import { floorIndex } from "./coords.js";

// ---- guides for tools that don't carry their own -------------------------------------------------
const G = (what, why, how, mistake) => ({ what, why, how, mistake });
const LEVEL_LABEL = G("A label you put on a swing or a break, to write down your reading of the structure.",
  "Naming highs, lows and breaks makes you look at structure the same way every time.",
  "Click the candle (and for breaks, the candle that broke the level).",
  "Labelling with hindsight. Only call a high a higher high once the swing has actually formed.");
const ZONE = G("A price area you mark by hand.", "Zones show where you expect price might react, so you can plan instead of react.",
  "Click one corner, then the opposite corner.", "Zones that are too tall. A tight zone is a clearer, more testable idea.");

export const GUIDES = {
  ray: G("A line from a point through a second point, continuing to the right.", "Projects a trend line into the future space.",
    "Click two points; the line keeps going past the second.", "Treating where it crosses future candles as a forecast. It's your projection, not a prediction."),
  extendedLine: G("A line through two points, extended both ways.", "Shows how a slope lines up with older and newer price.",
    "Click two points.", "Extending lines so far they cut through everything and stop meaning anything."),
  horizontalRay: G("A level that starts where you click and runs to the right.", "Marks a level from the moment it formed onward.",
    "Click the candle where the level was made.", "Starting the ray in the wrong place, so it seems to have mattered earlier than it did."),
  verticalLine: G("A line at one moment in time.", "Marks an event, a session start or a time you want to compare around.",
    "Click the candle.", "Reading meaning into a time just because a line is there."),
  priceRange: G("The distance between two prices, in points, % and ticks.", "Measures a move or a stop distance exactly.",
    "Click the first price, then the second.", "Measuring from a wick when you meant the close (or the other way round)."),
  dateRange: G("The time between two candles, in bars and duration.", "Compares how long moves and pauses last.",
    "Click the first candle, then the second.", "Comparing durations across timeframes without noticing the bar count changes."),
  datePriceRange: G("Price and time distance together.", "Shows how far and how fast a move went.", "Click the start, then the end.",
    "Comparing speed of moves of very different sizes."),
  ruler: G("A quick measurement that disappears on the next click.", "Answers 'how far?' without cluttering the chart.",
    "Click two points. Press Enter to keep it.", "Forgetting that a wick-to-wick measurement overstates a move's body."),
  arrowLine: G("A line with an arrowhead.", "Points out a move or a direction you expect, so your chart explains itself.",
    "Click where it starts, then where it points.", "Arrows everywhere: keep them for the one idea you want to remember."),
  crossLine: G("A horizontal and a vertical line through one point.", "Marks an exact moment and price together.",
    "Click once.", "Using it as a level when you only meant to mark a time, or the other way round."),
  text: G("Your own words on the chart.", "Writing down WHY you drew something is the best way to learn from it later.",
    "Click where the text goes and type. Double-click to edit.", "Notes that only make sense today. Write them for yourself next week."),
  symbol: G("A small mark (arrow, check, star, plan badge...).", "Tags events quickly without words.",
    "Pick a symbol in the Symbols menu, then click the chart.", "Using a BUY badge as if it were a trade. Plan badges are only marks."),
  orderBlock: ZONE, supplyZone: ZONE, demandZone: ZONE, liquidityZone: ZONE,
};
for (const id of ["HH", "HL", "LH", "LL", "SH", "SL", "BOS", "CHoCH", "MSS", "EQH", "EQL", "BSL", "SSL"]) GUIDES[`ms.${id}`] = LEVEL_LABEL;

/** The guide card for a tool: its own, one from above, or just its help sentence. */
export function guideFor(tool) {
  if (!tool) return null;
  const g = tool.guide ?? GUIDES[tool.id];
  if (g) return { ...g, what: g.what ?? tool.help };
  return tool.help ? { what: tool.help } : null;
}

// ---- placement hints ---------------------------------------------------------------------------------
export const STEPS = {
  trendLine: ["Click the first swing point (a low in a rise, a high in a fall).", "Click a second swing point of the same kind."],
  ray: ["Click where the line starts.", "Click a second point it should pass through."],
  extendedLine: ["Click the first point.", "Click the second point."],
  arrowLine: ["Click where the arrow starts.", "Click where it points."],
  parallelChannel: ["Click the first swing point of the main line.", "Click its second swing point.", "Click a point on the other side to set the channel's width."],
  rectangle: ["Click one corner.", "Click the opposite corner."],
  fibRetracement: ["Click where the move started (the swing low of a rise, or the high of a fall).", "Click where the move ended."],
  fibExtension: ["Click the start of the first move.", "Click the end of the first move.", "Click the end of the pullback."],
  priceRange: ["Click the first price.", "Click the second price."],
  dateRange: ["Click the first candle.", "Click the last candle."],
  datePriceRange: ["Click the start.", "Click the end."],
  fvg: ["Click the middle candle of the three-candle gap (or one corner to draw it yourself).", "Click the opposite corner."],
};

/** The sentence to show while placing point `step` (0-based) of a tool. */
export function stepHint(tool, step) {
  if (!tool || tool.kind === "cursor") return "";
  const own = STEPS[tool.id]?.[step];
  if (own) return `Step ${step + 1} of ${tool.anchors}: ${own}`;
  if (tool.freehand) return "Press and drag to draw.";
  if (tool.anchors === 0) return `Point ${step + 1}: click each point; Enter or a double-click finishes.`;
  if (tool.anchors <= 1) return "";
  return `Point ${step + 1} of ${tool.anchors}.`;
}

// ---- review my analysis ------------------------------------------------------------------------------

/** Average high-low range of the last `n` closed candles: what "normal" movement looks like here. */
export function typicalRange(candles, n = 50) {
  const c = candles.slice(-n);
  if (!c.length) return 0;
  return c.reduce((s, x) => s + (x.high - x.low), 0) / c.length;
}

/** Price of the line through a and b at time t. */
const lineAt = (a, b, t) => a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);

/**
 * Candles that came within `tol` of a line (or level) between two indexes, counted as touches:
 * neighbouring candles that all touch are ONE touch, so a slow grind along a level counts once.
 */
export function countTouches(candles, from, to, priceAt, tol) {
  let touches = 0, inTouch = false;
  for (let i = Math.max(0, from); i <= Math.min(to, candles.length - 1); i++) {
    const c = candles[i], p = priceAt(c.time);
    const near = c.low - tol <= p && p <= c.high + tol;
    if (near && !inTouch) touches++;
    inTouch = near;
  }
  return touches;
}

const idxAt = (candles, t) => floorIndex(candles.map((c) => c.time), t);

/**
 * Review the drawings. `candles` must be the CLOSED candles on the chart (oldest first).
 * ctx: { fmtPrice, fmtTime, toolName(type), plan(d) -> position plan or null }
 * Returns findings: { level: "info" | "tip" | "warn", id (drawing id or null), text }.
 */
export function reviewAnalysis(drawings, candles, ctx) {
  const out = [];
  const add = (level, d, text) => out.push({ level, id: d?.id ?? null, name: d ? d.name || ctx.toolName(d.type) : "", text });
  const visible = drawings.filter((d) => d.visible);
  if (!visible.length) { add("info", null, "There is nothing to review yet. Draw your levels, lines or a position plan first."); return out; }
  if (candles.length < 20) { add("info", null, "Not enough closed candles on the chart to review against yet."); return out; }
  const tr = typicalRange(candles), tol = Math.max(tr * 0.15, 1e-9);

  for (const d of visible) {
    const [a, b] = d.anchors;
    switch (d.type) {
      case "trendLine": case "ray": case "extendedLine": {
        if (!a || !b || a.t === b.t) break;
        const [p, q] = a.t < b.t ? [a, b] : [b, a];
        const i0 = d.type === "extendedLine" ? 0 : idxAt(candles, p.t), i1 = d.type === "trendLine" ? idxAt(candles, q.t) : candles.length - 1;
        if (i0 < 0 || i1 < i0) break;
        const n = countTouches(candles, i0, d.type === "trendLine" ? i1 : idxAt(candles, q.t), (t) => lineAt(p, q, t), tol);
        if (n < 3) add("tip", d, `${n} touch${n === 1 ? "" : "es"} between its two points. Any two points make a line; a third touch is what makes a trend line worth watching.`);
        else add("info", d, `${n} touches between its two points.`);
        // Which side was price on, and did a later candle CLOSE through it?
        const iq = idxAt(candles, q.t);
        let above = 0;
        for (let i = Math.max(0, i0); i <= iq; i++) if (candles[i].close >= lineAt(p, q, candles[i].time)) above++;
        const support = above * 2 >= iq - i0 + 1;
        for (let i = iq + 1; i < candles.length; i++) {
          const L = lineAt(p, q, candles[i].time), c = candles[i].close;
          if (support ? c < L - tol : c > L + tol) {
            add("info", d, `Price closed ${support ? "below" : "above"} it at ${ctx.fmtTime(candles[i].time)}. A broken line can flip role, but it doesn't have to.`);
            break;
          }
        }
        break;
      }
      case "horizontalLine": case "horizontalRay": {
        if (!a) break;
        const from = d.type === "horizontalRay" ? Math.max(0, idxAt(candles, a.t)) : 0;
        const n = countTouches(candles, from, candles.length - 1, () => a.p, tol);
        if (!n) add("tip", d, `No closed candle on the chart has traded near ${ctx.fmtPrice(a.p)}. It may still matter, but nothing visible supports it yet.`);
        else add("info", d, `Price traded near ${ctx.fmtPrice(a.p)} ${n} time${n === 1 ? "" : "s"} on this chart.`);
        break;
      }
      case "fibRetracement": case "fibExtension": {
        const pts = d.type === "fibRetracement" ? [a, b] : d.anchors.slice(0, 2);
        const off = pts.filter((x) => x && !isSwing(candles, x, tol)).length;
        if (off) add("tip", d, `${off === 2 ? "Neither end of this Fibonacci is" : "One end of this Fibonacci isn't"} on a swing high or low. Levels are drawn from the move you pick, so start and end it on clear swing points.`);
        break;
      }
      case "longPosition": case "shortPosition": {
        const plan = ctx.plan?.(d);
        if (!plan) break;
        for (const msg of plan.problems ?? []) add("warn", d, msg);
        if (plan.rr !== null && plan.rr !== undefined && plan.rr < 1) add("warn", d, `The target is closer than the stop (reward to risk ${plan.rr.toFixed(2)}). You'd need to be right more often than wrong just to break even.`);
        if (plan.stopDist > 0 && plan.stopDist < tr * 0.5) add("tip", d, `The stop is ${ctx.fmtPrice(plan.stopDist)} away, less than half a typical candle's range here (${ctx.fmtPrice(tr)}). Ordinary movement can reach it.`);
        for (const msg of plan.warnings ?? []) add("tip", d, msg);
        break;
      }
      case "fvg": {
        if (!a || !b) break;
        const lo = Math.min(a.p, b.p), hi = Math.max(a.p, b.p);
        const start = idxAt(candles, Math.min(a.t, b.t)) + 3;   // after the three candles that made it
        let entered = null, filled = null;
        for (let i = Math.max(0, start); i < candles.length; i++) {
          const c = candles[i];
          if (entered === null && c.low <= hi && c.high >= lo) entered = c.time;
          if (c.low <= lo && c.high >= hi) { filled = c.time; break; }
          if (d.settings.side === "bullish" ? c.low <= lo : c.high >= hi) { filled = c.time; break; }
        }
        if (filled !== null) add("info", d, `Price has traded all the way through this gap (by ${ctx.fmtTime(filled)}). Many traders treat a filled gap as done.`);
        else if (entered !== null) add("info", d, `Price came back into this gap at ${ctx.fmtTime(entered)} but hasn't filled it.`);
        else add("info", d, "Price hasn't come back to this gap yet.");
        break;
      }
      default: break;
    }
  }
  structureChecks(visible.filter((d) => /^ms\.(HH|HL|LH|LL|SH|SL)$/.test(d.type)), candles, tol, ctx, add);
  if (visible.length > 30) add("tip", null, `${visible.length} drawings are showing. A crowded chart hides the few levels that matter; the Object Tree can hide or group the rest.`);
  if (!out.length) add("info", null, "Nothing to flag in these drawings. The review only checks lines, levels, Fibonacci, positions, gaps and structure labels.");
  // Problems first, then tips, then plain information.
  const rank = { warn: 0, tip: 1, info: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

/** Is the anchor at (or very near) a swing high or low: the extreme of the candles around it? */
export function isSwing(candles, a, tol, k = 3) {
  const i = idxAt(candles, a.t);
  if (i < 0 || i >= candles.length) return false;
  const lo = Math.max(0, i - k), hi = Math.min(candles.length - 1, i + k);
  let max = -Infinity, min = Infinity;
  for (let j = lo; j <= hi; j++) { max = Math.max(max, candles[j].high); min = Math.min(min, candles[j].low); }
  return Math.abs(a.p - max) <= tol || Math.abs(a.p - min) <= tol;
}

function structureChecks(labels, candles, tol, ctx, add) {
  const sorted = [...labels].sort((x, y) => x.anchors[0].t - y.anchors[0].t);
  let lastHigh = null, lastLow = null;
  for (const d of sorted) {
    const kind = d.type.slice(3), a = d.anchors[0];
    const high = kind === "HH" || kind === "LH" || kind === "SH";
    const i = idxAt(candles, a.t);
    if (i >= 0 && i < candles.length && Math.abs(a.p - (high ? candles[i].high : candles[i].low)) > tol * 3) {
      add("tip", d, `${kind} is placed away from that candle's ${high ? "high" : "low"}. Put structure labels on the actual swing price.`);
    }
    const prev = high ? lastHigh : lastLow;
    if (prev) {
      const wantAbove = kind === "HH" || kind === "HL";
      if ((kind === "HH" || kind === "LH" || kind === "HL" || kind === "LL") && (wantAbove ? a.p <= prev.p : a.p >= prev.p)) {
        add("warn", d, `Labelled ${kind}, but it is ${wantAbove ? "not above" : "not below"} the previous ${high ? "high" : "low"} (${prev.kind} at ${ctx.fmtPrice(prev.p)}).`);
      }
    }
    if (high) lastHigh = { p: a.p, kind }; else lastLow = { p: a.p, kind };
  }
}
