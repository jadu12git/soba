// Order flow math: turns the server's simulated "volume at each price" data into what the
// Volume footprint, Session volume profile and TPO charts draw.
//
// Like chart-types.js, this file has NO page or chart code, so backend/tests/js/ can test it with
// `node --test`. It never makes up volume: every number comes from the server's "orderflow"
// channel, which files each simulated trade under the price it happened at.
//
// What the server sends for one candle (a "footprint"):
//   { t: 1700000000000, complete: true, rows: [["101.20", buy, sell, seconds], ...] }
//   * each row covers `rowSize` of price, starting at the row's price (lowest row first);
//   * buy  = simulated volume from buyers who crossed the spread (traded at the ask);
//   * sell = simulated volume from sellers who crossed the spread (traded at the bid);
//   * seconds = how many seconds of simulated time the price spent in that row.
//
// Sessions: Soba's markets run 24/7 on a simulated clock, so a "session" is just a fixed slice of
// simulated UTC time (each 1 hour, 4 hours or day), not a real exchange's opening hours.

export const HOUR_MS = 3_600_000;
export const SESSION_CHOICES = [["1h", "1 hour"], ["4h", "4 hours"], ["1d", "1 day"]];
export const PERIOD_CHOICES = [["5m", "5 minutes"], ["15m", "15 minutes"], ["30m", "30 minutes"], ["1h", "1 hour"]];
// TPO also offers "auto": a session and letter size that fit the chart's timeframe.
export const TPO_SESSION_CHOICES = [["auto", "Auto"], ...SESSION_CHOICES];
export const TPO_PERIOD_CHOICES = [["auto", "Auto"], ...PERIOD_CHOICES];
const TF_MS = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": HOUR_MS, "4h": 4 * HOUR_MS, "1d": 24 * HOUR_MS };

/** Milliseconds in a timeframe code like "30m" (0 if unknown). */
export function tfMs(code) { return TF_MS[code] ?? 0; }

/**
 * Automatic TPO session for a chart timeframe: long enough to hold a readable profile, short enough
 * that each session sits on its own stretch of the chart (1m chart: 1 hour, 5m: 4 hours, else 1 day).
 */
export function autoTpoSession(chartTf) {
  const ms = tfMs(chartTf);
  return ms <= TF_MS["1m"] ? "1h" : ms <= TF_MS["5m"] ? "4h" : "1d";
}

/** Automatic TPO letter period: about a dozen letters per session (1h: 5m, 4h: 15m, 1 day: 1h). */
export function autoTpoPeriod(session) {
  const target = tfMs(session) / 12;
  let best = PERIOD_CHOICES[0][0];
  for (const [code] of PERIOD_CHOICES) if (tfMs(code) <= target) best = code;
  return best;
}

/** The larger of two timeframe codes. */
export function largerTf(a, b) { return tfMs(a) >= tfMs(b) ? a : b; }

/** Turn the server's footprint into numbers. Times become seconds, like chart candles. */
export function normalizeFootprint(raw) {
  return {
    time: raw.t / 1000,
    complete: raw.complete !== false,
    rows: raw.rows.map(([p, buy, sell, n]) => ({ price: +p, buy, sell, n })),
  };
}

/**
 * Totals for one footprint: buy, sell, delta (buy - sell), the point of control (the row with the
 * most volume) and the biggest single-side number (for scaling colors).
 */
export function footprintStats(fp) {
  let buy = 0, sell = 0, poc = null, pocVol = -1, maxSide = 0;
  for (const r of fp.rows) {
    buy += r.buy; sell += r.sell;
    const v = r.buy + r.sell;
    if (v > pocVol) { pocVol = v; poc = r.price; }
    maxSide = Math.max(maxSide, r.buy, r.sell);
  }
  return { buy, sell, delta: buy - sell, volume: buy + sell, poc, maxSide };
}

/**
 * Imbalance at one row: "buy" when buying is at least `ratio` times the selling at the same
 * price, "sell" for the opposite, otherwise null. (Soba files both sides under the mid price, so
 * this compares the two sides of the same row rather than diagonally across rows.)
 * Rows with very little volume (under `minVolume`) never count as imbalanced.
 */
export function imbalance(row, ratio = 3, minVolume = 1) {
  if (row.buy + row.sell < minVolume) return null;
  if (row.buy >= ratio * Math.max(row.sell, 1)) return "buy";
  if (row.sell >= ratio * Math.max(row.buy, 1)) return "sell";
  return null;
}

/** Add footprints together into one profile: [{price, buy, sell, n}], lowest price first. */
export function mergeRows(footprints) {
  const by = new Map();
  for (const fp of footprints) {
    for (const r of fp.rows) {
      const cur = by.get(r.price);
      if (cur) { cur.buy += r.buy; cur.sell += r.sell; cur.n += r.n; }
      else by.set(r.price, { price: r.price, buy: r.buy, sell: r.sell, n: r.n });
    }
  }
  return [...by.values()].sort((a, b) => a.price - b.price);
}

/**
 * Point of control and value area for rows sorted by price, using `weight(row)` as the amount
 * (volume for a volume profile, letter count for TPO).
 *   POC = the row with the largest amount (on a tie, the one nearest the middle of the range).
 *   Value area = start at the POC and keep adding the bigger neighbour (the next row up or the
 *   next row down; up wins a tie) until it holds `percent` % of the total.
 * Returns { poc, vah, val, lo, hi } where lo/hi are row indexes, or null for no rows.
 * vah is the TOP of the highest row in the value area (row price + rowSize), val the bottom of the lowest.
 */
export function valueArea(rows, percent, weight, rowSize) {
  if (!rows.length) return null;
  const w = rows.map(weight);
  const total = w.reduce((a, b) => a + b, 0);
  const mid = (rows.length - 1) / 2;
  let p = 0;
  for (let i = 1; i < rows.length; i++) {
    if (w[i] > w[p] || (w[i] === w[p] && Math.abs(i - mid) < Math.abs(p - mid))) p = i;
  }
  let lo = p, hi = p, acc = w[p];
  const target = total * percent / 100;
  while (acc < target && (lo > 0 || hi < rows.length - 1)) {
    const up = hi < rows.length - 1 ? w[hi + 1] : -1;
    const down = lo > 0 ? w[lo - 1] : -1;
    if (up >= down) acc += w[++hi]; else acc += w[--lo];
  }
  return { poc: rows[p].price, vah: rows[hi].price + rowSize, val: rows[lo].price, lo, hi, pocIndex: p };
}

/** Group footprints by session (fixed slices of simulated UTC time). Returns Map(sessionStartSec -> [fp]). */
export function groupBySession(footprints, sessionMs) {
  const s = sessionMs / 1000;
  const out = new Map();
  for (const fp of footprints) {
    const start = fp.time - (fp.time % s);
    if (!out.has(start)) out.set(start, []);
    out.get(start).push(fp);
  }
  return out;
}

/**
 * Session volume profile for one session's footprints:
 *   { rows: [{price, buy, sell, n, volume}], poc, vah, val, lo, hi, maxVolume, complete }
 */
export function sessionVolumeProfile(footprints, percent, rowSize) {
  const rows = mergeRows(footprints).map((r) => ({ ...r, volume: r.buy + r.sell }));
  const va = valueArea(rows, percent, (r) => r.volume, rowSize);
  return {
    rows, ...(va ?? { poc: null, vah: null, val: null, lo: -1, hi: -1 }),
    maxVolume: rows.reduce((m, r) => Math.max(m, r.volume), 0),
    complete: footprints.every((f) => f.complete),
  };
}

// TPO letters: A-Z then a-z, then around again.
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function tpoLetter(i) { return LETTERS[i % LETTERS.length]; }

/**
 * Time Price Opportunity profile for one session. `periods` are the footprints of the TPO periods
 * (e.g. each 30 minutes) inside the session. Every period gets a letter (A for the first, B for the
 * second...). A row gets a period's letter if price traded in that row during the period (it spent
 * at least one simulated second there).
 *   { rows: [{price, letters: [periodIndex...]}], poc, vah, val, lo, hi, maxCount, periodCount,
 *     open: price row of the first trade, close: row of the last trade }
 * POC and value area use letter counts (time at price), not volume.
 */
export function tpoProfile(periods, percent, rowSize) {
  const sorted = [...periods].sort((a, b) => a.time - b.time);
  const by = new Map();
  sorted.forEach((fp, i) => {
    for (const r of fp.rows) {
      if (r.n <= 0) continue;
      if (!by.has(r.price)) by.set(r.price, { price: r.price, letters: [] });
      by.get(r.price).letters.push(i);
    }
  });
  const rows = [...by.values()].sort((a, b) => a.price - b.price);
  const va = valueArea(rows, percent, (r) => r.letters.length, rowSize);
  return {
    rows, ...(va ?? { poc: null, vah: null, val: null, lo: -1, hi: -1 }),
    maxCount: rows.reduce((m, r) => Math.max(m, r.letters.length), 0),
    periodCount: sorted.length,
    complete: sorted.every((f) => f.complete),
  };
}

/** Short volume label: 950, 1.2K, 34K, 1.5M. */
export function compactVolume(v) {
  const a = Math.abs(v), sign = v < 0 ? "-" : "";
  if (a < 1000) return sign + a;
  if (a < 10_000) return sign + (a / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  if (a < 1_000_000) return sign + Math.round(a / 1000) + "K";
  return sign + (a / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
}

/**
 * Footprint store: keeps the latest footprint for each candle time, ignoring stale messages.
 * One store per order-flow subscription; it is reset when the subscription changes.
 */
export function createFootprintStore() {
  const map = new Map();
  let rev = 0;
  return {
    get size() { return map.size; },
    get rev() { return rev; },
    reset() { map.clear(); rev++; },
    /** Replace everything (after a snapshot). */
    load(list) { map.clear(); for (const raw of list) { const fp = normalizeFootprint(raw); map.set(fp.time, fp); } rev++; },
    /** One live update. A footprint for a time we already have replaces it (it grew). */
    put(raw) { const fp = normalizeFootprint(raw); map.set(fp.time, fp); rev++; return fp; },
    get(time) { return map.get(time) ?? null; },
    all() { return [...map.values()].sort((a, b) => a.time - b.time); },
    /** Drop footprints older than `time` (keeps memory bounded on long sessions). */
    trimBefore(time) { for (const t of map.keys()) if (t < time) map.delete(t); },
  };
}
