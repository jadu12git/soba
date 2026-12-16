// Coordinates: how a drawing's anchors (simulated time + price) become screen pixels and back.
//
// A drawing never stores pixels. Each anchor is { t, p }:
//   t = simulated time in seconds (UTC), the same clock the candles use
//   p = price
// so a line drawn on the 1h chart sits on the very same moments and prices on the 5m chart,
// survives zooming, scrolling, resizing and reloading, and never needs a copy per timeframe.
//
// Lightweight Charts measures its horizontal axis in "logical" units: bar 0, bar 1, bar 2...
// (fractions are allowed, so 2.5 is halfway between bars 2 and 3). This file turns a time into a
// logical position using the candle times of the chart that is showing:
//   * a time that IS a candle time maps to that candle's index;
//   * a time between two candles (e.g. a 5m anchor on a 1h chart) maps to the fraction between them;
//   * a time before the first candle or after the last one (the empty space on the right, where
//     you can draw into the future) is extended using the timeframe's length.
// The page then asks the chart where that logical position is on screen.
//
// No DOM in this file, so the tests in backend/tests/js/drawings.test.mjs can check it directly.

/** Index of the last time <= t (or -1). `times` is sorted, ascending. */
export function floorIndex(times, t) {
  let lo = 0, hi = times.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Simulated time (seconds) -> logical bar position on a chart whose candles start at `times`. */
export function timeToLogical(t, times, tfSec) {
  const n = times.length;
  if (!n) return null;
  if (t <= times[0]) return (t - times[0]) / tfSec;
  if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / tfSec;
  const i = floorIndex(times, t);
  const a = times[i], b = times[i + 1];
  return i + (t - a) / (b - a);
}

/** Logical bar position -> simulated time (the exact inverse of timeToLogical). */
export function logicalToTime(l, times, tfSec) {
  const n = times.length;
  if (!n) return null;
  if (l <= 0) return times[0] + l * tfSec;
  if (l >= n - 1) return times[n - 1] + (l - (n - 1)) * tfSec;
  const i = Math.floor(l);
  return times[i] + (l - i) * (times[i + 1] - times[i]);
}

/** Round a price to the instrument's tick size (e.g. 0.1 for SBX), without float noise. */
export function roundToTick(price, tick) {
  if (!(tick > 0)) return price;
  const decimals = Math.max(0, Math.ceil(-Math.log10(tick) - 1e-9));
  return +(Math.round(price / tick) * tick).toFixed(Math.min(decimals + 2, 12));
}

/**
 * The coordinate converter the drawing code uses. It reads the chart lazily, every call, so it is
 * always right after a zoom, scroll, resize, price-scale change or new candle.
 *   chart   the Lightweight Charts chart
 *   series  () => the main price series (it changes when the chart type changes)
 *   bars    () => { times, tfSec }
 */
export function createCoords({ chart, series, bars }) {
  const ts = () => chart.timeScale();
  // Lightweight Charts 5.4 only converts WHOLE logical positions (a fraction like 2.5 comes back as
  // 0), so a fraction is placed between its two neighbouring bars here.
  const logicalToX = (l) => {
    const i = Math.floor(l), f = l - i;
    const a = ts().logicalToCoordinate(i);
    if (!f || a === null) return a;
    const b = ts().logicalToCoordinate(i + 1);
    return b === null ? null : a + (b - a) * f;
  };
  return {
    timeToX(t) {
      const { times, tfSec } = bars();
      const l = timeToLogical(t, times, tfSec);
      return l === null ? null : logicalToX(l);
    },
    xToTime(x) {
      const { times, tfSec } = bars();
      const l = ts().coordinateToLogical(x);
      return l === null ? null : logicalToTime(l, times, tfSec);
    },
    /** x -> logical (fractional bar index). */
    xToLogical(x) { return ts().coordinateToLogical(x); },
    logicalToX,
    priceToY(p) { const s = series(); return s ? s.priceToCoordinate(p) : null; },
    yToPrice(y) { const s = series(); return s ? s.coordinateToPrice(y) : null; },
    /** Pixel distance between two neighbouring candles, for snapping thresholds. */
    barSpacing() { return ts().options().barSpacing; },
  };
}
