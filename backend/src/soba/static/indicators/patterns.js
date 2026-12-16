// Candlestick pattern recognition (Stage 3). 21 classic patterns, each switchable on or off, with
// an exact, written rule (PATTERNS below; docs/indicators/STRUCTURE.md lists them in plain words).
//
// A pattern is only reported when its last candle has CLOSED. On the forming candle a possible
// pattern is shown faded with a "?" because it can still disappear before the candle closes.
//
// Soba's markets trade continuously, so a candle nearly always opens at the previous close.
// Patterns that textbooks define with a GAP (piercing line, dark cloud cover, engulfing, stars)
// use "opens at or beyond the previous close" instead, and say so.

import { defineIndicator } from "./registry.js";
import { Sma } from "./math.js";

/** Measurements of one candle. */
export function shape(b) {
  const top = Math.max(b.open, b.close), bottom = Math.min(b.open, b.close);
  return {
    range: b.high - b.low, body: top - bottom, top, bottom, upper: b.high - top, lower: bottom - b.low,
    bull: b.close > b.open, bear: b.close < b.open, mid: (b.open + b.close) / 2,
  };
}

const isDoji = (s, o) => s.range > 0 && s.body <= o.doji * s.range;
const longBody = (s) => s.range > 0 && s.body >= 0.6 * s.range;
const hammerShape = (s) => s.range > 0 && s.body <= 0.35 * s.range && s.body > 0 && s.lower >= 2 * s.body && s.upper <= 0.15 * s.range;
const invertedShape = (s) => s.range > 0 && s.body <= 0.35 * s.range && s.body > 0 && s.upper >= 2 * s.body && s.lower <= 0.15 * s.range;

// context: the trend BEFORE the pattern that the pattern needs ("down" for bullish reversals).
// always: true if the pattern is meaningless without it (a hammer and a hanging man look the same).
export const PATTERNS = [
  { key: "doji", name: "Doji", abbr: "D", bias: 0, bars: 1, rule: "Body at most the doji size x the candle's range.",
    test: ([a], o) => isDoji(shape(a), o) && !PATTERNS[1].test([a], o) && !PATTERNS[2].test([a], o) },
  { key: "dragonfly", name: "Dragonfly doji", abbr: "DD", bias: 1, bars: 1, rule: "A doji with almost no upper shadow (at most 10% of the range) and a lower shadow of at least 60%.",
    test: ([a], o) => { const s = shape(a); return isDoji(s, o) && s.upper <= 0.1 * s.range && s.lower >= 0.6 * s.range; } },
  { key: "gravestone", name: "Gravestone doji", abbr: "GD", bias: -1, bars: 1, rule: "A doji with almost no lower shadow (at most 10%) and an upper shadow of at least 60%.",
    test: ([a], o) => { const s = shape(a); return isDoji(s, o) && s.lower <= 0.1 * s.range && s.upper >= 0.6 * s.range; } },
  { key: "hammer", name: "Hammer", abbr: "H", bias: 1, bars: 1, context: "down", always: true, rule: "After a fall: small body (at most 35% of the range) at the top, lower shadow at least twice the body, upper shadow at most 15%.",
    test: ([a]) => hammerShape(shape(a)) },
  { key: "hanging_man", name: "Hanging man", abbr: "HM", bias: -1, bars: 1, context: "up", always: true, rule: "The hammer's shape, but after a rise.",
    test: ([a]) => hammerShape(shape(a)) },
  { key: "inverted_hammer", name: "Inverted hammer", abbr: "IH", bias: 1, bars: 1, context: "down", always: true, rule: "After a fall: small body at the bottom, upper shadow at least twice the body, lower shadow at most 15%.",
    test: ([a]) => invertedShape(shape(a)) },
  { key: "shooting_star", name: "Shooting star", abbr: "SS", bias: -1, bars: 1, context: "up", always: true, rule: "The inverted hammer's shape, but after a rise.",
    test: ([a]) => invertedShape(shape(a)) },
  { key: "bull_marubozu", name: "Bullish marubozu", abbr: "BM", bias: 1, bars: 1, rule: "Up candle whose body is at least 90% of its range (almost no shadows).",
    test: ([a]) => { const s = shape(a); return s.bull && s.body >= 0.9 * s.range; } },
  { key: "bear_marubozu", name: "Bearish marubozu", abbr: "BM", bias: -1, bars: 1, rule: "Down candle whose body is at least 90% of its range.",
    test: ([a]) => { const s = shape(a); return s.bear && s.body >= 0.9 * s.range; } },
  { key: "bull_engulfing", name: "Bullish engulfing", abbr: "BE", bias: 1, bars: 2, context: "down", rule: "A down candle, then an up candle that opens at or below its close and closes at or above its open, with a bigger body.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bear && t.bull && b.open <= a.close && b.close >= a.open && t.body > s.body; } },
  { key: "bear_engulfing", name: "Bearish engulfing", abbr: "BE", bias: -1, bars: 2, context: "up", rule: "An up candle, then a down candle that opens at or above its close and closes at or below its open, with a bigger body.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bull && t.bear && b.open >= a.close && b.close <= a.open && t.body > s.body; } },
  { key: "bull_harami", name: "Bullish harami", abbr: "BH", bias: 1, bars: 2, context: "down", rule: "A long down candle (body at least 60% of its range), then a candle whose body sits inside it and is less than half its size.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bear && longBody(s) && t.top <= s.top && t.bottom >= s.bottom && t.body < 0.5 * s.body; } },
  { key: "bear_harami", name: "Bearish harami", abbr: "BH", bias: -1, bars: 2, context: "up", rule: "A long up candle, then a candle whose body sits inside it and is less than half its size.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bull && longBody(s) && t.top <= s.top && t.bottom >= s.bottom && t.body < 0.5 * s.body; } },
  { key: "piercing", name: "Piercing line", abbr: "PL", bias: 1, bars: 2, context: "down", rule: "A long down candle, then an up candle that opens at or below its close and closes above the middle of its body but below its open.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bear && longBody(s) && t.bull && b.open <= a.close && b.close > s.mid && b.close < a.open; } },
  { key: "dark_cloud", name: "Dark cloud cover", abbr: "DC", bias: -1, bars: 2, context: "up", rule: "A long up candle, then a down candle that opens at or above its close and closes below the middle of its body but above its open.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bull && longBody(s) && t.bear && b.open >= a.close && b.close < s.mid && b.close > a.open; } },
  { key: "tweezer_top", name: "Tweezer top", abbr: "TT", bias: -1, bars: 2, context: "up", rule: "An up candle then a down candle whose highs are within 5% of the larger range of each other.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bull && t.bear && Math.abs(a.high - b.high) <= 0.05 * Math.max(s.range, t.range); } },
  { key: "tweezer_bottom", name: "Tweezer bottom", abbr: "TB", bias: 1, bars: 2, context: "down", rule: "A down candle then an up candle whose lows are within 5% of the larger range of each other.",
    test: ([a, b]) => { const s = shape(a), t = shape(b); return s.bear && t.bull && Math.abs(a.low - b.low) <= 0.05 * Math.max(s.range, t.range); } },
  { key: "morning_star", name: "Morning star", abbr: "MS", bias: 1, bars: 3, context: "down", rule: "A long down candle, a small candle (body at most 30% of the first body), then an up candle closing above the middle of the first body.",
    test: ([a, b, c]) => { const s = shape(a), t = shape(b), u = shape(c); return s.bear && longBody(s) && t.body <= 0.3 * s.body && u.bull && c.close > s.mid; } },
  { key: "evening_star", name: "Evening star", abbr: "ES", bias: -1, bars: 3, context: "up", rule: "A long up candle, a small candle, then a down candle closing below the middle of the first body.",
    test: ([a, b, c]) => { const s = shape(a), t = shape(b), u = shape(c); return s.bull && longBody(s) && t.body <= 0.3 * s.body && u.bear && c.close < s.mid; } },
  { key: "three_soldiers", name: "Three white soldiers", abbr: "3WS", bias: 1, bars: 3, rule: "Three long up candles, each closing higher and opening inside the previous body, with short upper shadows (at most 30% of the range).",
    test: (bars) => bars.every((x, i) => { const s = shape(x); if (!s.bull || !longBody(s) || s.upper > 0.3 * s.range) return false; if (!i) return true; const p = bars[i - 1]; return x.close > p.close && x.open >= p.open && x.open <= p.close; }) },
  { key: "three_crows", name: "Three black crows", abbr: "3BC", bias: -1, bars: 3, rule: "Three long down candles, each closing lower and opening inside the previous body, with short lower shadows.",
    test: (bars) => bars.every((x, i) => { const s = shape(x); if (!s.bear || !longBody(s) || s.lower > 0.3 * s.range) return false; if (!i) return true; const p = bars[i - 1]; return x.close < p.close && x.open <= p.open && x.open >= p.close; }) },
];

/**
 * Patterns that END on the last entry of `hist` ([{ bar, trend }], oldest first, trend = +1 if that
 * candle closed above its trend SMA, -1 below, null unknown).
 */
export function detectPatterns(hist, enabled, o) {
  const found = [];
  for (const pat of PATTERNS) {
    if (!enabled(pat.key) || hist.length < pat.bars) continue;
    const bars = hist.slice(-pat.bars).map((h) => h.bar);
    if (pat.context && (pat.always || o.context)) {
      const before = hist[hist.length - pat.bars - 1];
      const want = pat.context === "down" ? -1 : 1;
      if (!before || before.trend !== want) continue;
    }
    if (pat.test(bars, o)) found.push(pat);
  }
  return found;
}

const COLORS = { 1: "bull", [-1]: "bear", 0: "neutral" };

defineIndicator({
  id: "candle_patterns", name: "Candlestick Patterns", shortName: "Patterns", category: "structure",
  keywords: ["candlestick", "pattern", "doji", "hammer", "engulfing", "harami", "star", "marubozu", "tweezer", "soldiers", "crows", "piercing", "dark cloud", "shooting star"],
  description: "Marks 21 classic candlestick patterns (doji, hammer, engulfing, stars...) with exact rules.",
  doc: "Each pattern has one exact rule (see the full list in docs/indicators/STRUCTURE.md). Reversal patterns need the right trend before them: a fall means the candle before the pattern closed below its simple moving average of the chosen length, a rise means above. Hammer, hanging man, inverted hammer and shooting star always use this (they look the same and differ only by the trend before them); for the others it can be switched off. Soba's markets trade continuously, so a candle opens where the last one closed: patterns that textbooks define with a gap use 'opens at or beyond the previous close' instead. Bullish patterns are marked under the candle, bearish ones above, with their abbreviation: " + PATTERNS.map((p) => `${p.abbr} ${p.name.toLowerCase()}`).join(", ") + ". Patterns describe the past; in a simulated market they predict nothing about real markets.",
  plot: "overlay", needs: ["ohlc"], mtf: false,
  inputs: [
    { key: "trendLength", label: "Trend: simple moving average length", type: "int", default: 10, min: 2, max: 200 },
    { key: "context", label: "Require the trend for all reversal patterns", type: "bool", default: true },
    { key: "doji", label: "Doji: body at most x range", type: "float", default: 0.1, min: 0.01, max: 0.3, step: 0.01 },
    ...PATTERNS.map((p) => ({ key: `p_${p.key}`, label: p.name, type: "bool", default: p.key !== "doji" })),
  ],
  outputs: [
    { key: "bull", title: "Bullish", type: "object", color: "#22ab94", lineWidth: 1 },
    { key: "bear", title: "Bearish", type: "object", color: "#f23645", lineWidth: 1 },
    { key: "neutral", title: "Indecision (doji)", type: "object", color: "#8b93a1", lineWidth: 1 },
  ],
  warmup: (p) => p.trendLength + 1,
  repaint: "none",
  label: (p) => `Patterns ${PATTERNS.filter((x) => p[`p_${x.key}`]).length}/${PATTERNS.length}`,
  create(p) {
    const sma = new Sma(p.trendLength);
    const hist = [], marks = [];
    const enabled = (k) => p[`p_${k}`];
    const toMark = (pat, bar, provisional) => ({
      type: "label", t: bar.time, price: pat.bias < 0 || pat.bias === 0 ? bar.high : bar.low,
      at: pat.bias > 0 ? "below" : "above", text: pat.abbr + (provisional ? "?" : ""), style: COLORS[pat.bias], provisional, title: pat.name,
    });
    return {
      push(bar) {
        const m = sma.push(bar.close);
        hist.push({ bar, trend: m === null ? null : Math.sign(bar.close - m) || null });
        if (hist.length > 4) hist.shift();
        for (const pat of detectPatterns(hist, enabled, p)) marks.push({ pat, bar });
        if (marks.length > 400) marks.splice(0, 100);
        return {};
      },
      peek() { return {}; },
      objects(forming) {
        // Several patterns on one candle share one label ("BE·3WS").
        const byTime = new Map();
        const add = (pat, bar, prov) => {
          const key = `${bar.time}:${pat.bias > 0 ? "b" : "a"}`;
          const cur = byTime.get(key);
          if (cur) { cur.text = `${cur.text.replace(/\?$/, "")}·${pat.abbr}${prov ? "?" : ""}`; cur.title += `, ${pat.name}`; }
          else byTime.set(key, toMark(pat, bar, prov));
        };
        for (const { pat, bar } of marks) add(pat, bar, false);
        if (forming) for (const pat of detectPatterns([...hist, { bar: forming, trend: null }].slice(-4), enabled, p)) add(pat, forming, true);
        return [...byTime.values()];
      },
      summary() {
        const last = marks[marks.length - 1];
        return last ? `Last: ${last.pat.name}` : "No pattern yet";
      },
    };
  },
});
