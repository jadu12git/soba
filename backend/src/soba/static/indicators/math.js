// Indicator math: small streaming building blocks that every indicator is made of.
//
// No page or chart code here, so the Node tests can run it.
//
// Every block works one candle at a time and has two methods:
//
//   push(x)  a candle CLOSED with value x: remember it and return the new value.
//   peek(x)  "what would the value be if the forming candle closed at x right now?"
//            Returns that value WITHOUT remembering anything. Called on every live tick.
//
// History is computed by calling push() once per closed candle, and live updates use the same
// push()/peek() code, so a chart that has been open for an hour shows exactly the values a fresh
// page load would compute from the same candles. Each push/peek is O(1) (rolling sums), except the
// rolling standard deviation, which re-adds its window (at most a few hundred numbers) for accuracy.
//
// While a block hasn't seen enough candles yet ("warm-up"), it returns null, never a made-up value.

// ---- Price sources ---------------------------------------------------------------------------
// Which number of a candle an indicator reads. HL2 = (high+low)/2, HLC3 = typical price,
// OHLC4 = average of all four.
export const SOURCES = [
  ["close", "Close"], ["open", "Open"], ["high", "High"], ["low", "Low"],
  ["hl2", "HL2"], ["hlc3", "HLC3"], ["ohlc4", "OHLC4"],
];

export function source(bar, src) {
  switch (src) {
    case "open": return bar.open;
    case "high": return bar.high;
    case "low": return bar.low;
    case "hl2": return (bar.high + bar.low) / 2;
    case "hlc3": return (bar.high + bar.low + bar.close) / 3;
    case "ohlc4": return (bar.open + bar.high + bar.low + bar.close) / 4;
    default: return bar.close;
  }
}

// ---- A fixed-size window of the last n values ------------------------------------------------
export class Window {
  constructor(n) { this.n = n; this.buf = new Array(n); this.start = 0; this.size = 0; }
  get full() { return this.size === this.n; }
  /** Oldest value (the one the next push will drop when full). */
  get oldest() { return this.buf[this.start]; }
  /** Add x; returns the value that fell out, or undefined. */
  push(x) {
    if (this.size < this.n) { this.buf[(this.start + this.size) % this.n] = x; this.size++; return undefined; }
    const out = this.buf[this.start];
    this.buf[this.start] = x;
    this.start = (this.start + 1) % this.n;
    return out;
  }
  /** i = 0 is the oldest value. */
  at(i) { return this.buf[(this.start + i) % this.n]; }
  /** Newest value, or undefined. */
  last() { return this.size ? this.at(this.size - 1) : undefined; }
}

// ---- Simple moving average: mean of the last n values ----------------------------------------
export class Sma {
  constructor(n) { this.n = n; this.w = new Window(n); this.sum = 0; this.pushes = 0; }
  push(x) {
    if (x === null) return this.value();
    const out = this.w.push(x);
    this.sum += x - (out ?? 0);
    // Rolling sums slowly collect rounding error; re-add the window now and then.
    if (++this.pushes % 1024 === 0) this.sum = this._resum();
    return this.value();
  }
  peek(x) {
    if (x === null) return this.value();
    if (this.w.size + 1 < this.n) return null;
    const drop = this.w.full ? this.w.oldest : 0;
    return (this.sum - drop + x) / this.n;
  }
  value() { return this.w.full ? this.sum / this.n : null; }
  _resum() { let s = 0; for (let i = 0; i < this.w.size; i++) s += this.w.at(i); return s; }
}

// ---- Exponential moving average --------------------------------------------------------------
// alpha = 2 / (n + 1). Seeded with the simple average of the first n values (the usual textbook
// seed), so the first value appears on the n-th candle.
export class Ema {
  constructor(n, alpha = 2 / (n + 1)) { this.n = n; this.alpha = alpha; this.seed = new Sma(n); this.v = null; }
  push(x) {
    if (x === null) return this.v;
    if (this.v === null) { this.v = this.seed.push(x); return this.v; }
    this.v = this.alpha * x + (1 - this.alpha) * this.v;
    return this.v;
  }
  peek(x) {
    if (x === null) return this.v;
    if (this.v === null) return this.seed.peek(x);
    return this.alpha * x + (1 - this.alpha) * this.v;
  }
  value() { return this.v; }
}

// ---- Wilder's moving average (RMA / SMMA) ----------------------------------------------------
// An EMA with alpha = 1 / n, seeded with a simple average. Used by RSI and ATR.
export class Rma extends Ema {
  constructor(n) { super(n, 1 / n); }
}

// ---- Weighted moving average: newest value weight n, oldest weight 1 -------------------------
export class Wma {
  constructor(n) { this.n = n; this.w = new Window(n); this.sum = 0; this.wsum = 0; this.denom = (n * (n + 1)) / 2; }
  push(x) {
    if (x === null) return this.value();
    if (this.w.full) {
      // Every value loses one weight step, the oldest drops out, x enters with weight n.
      this.wsum += this.n * x - this.sum;
      this.sum += x - this.w.push(x);
    } else {
      this.w.push(x);
      this.sum += x;
      this.wsum += this.w.size * x;
    }
    return this.value();
  }
  peek(x) {
    if (x === null) return this.value();
    if (this.w.size + 1 < this.n) return null;
    if (this.w.full) return (this.wsum + this.n * x - this.sum) / this.denom;
    return (this.wsum + this.n * x) / this.denom;
  }
  value() { return this.w.full ? this.wsum / this.denom : null; }
}

// ---- Rolling standard deviation (population: divides by n) -----------------------------------
export class RollingStd {
  constructor(n) { this.n = n; this.w = new Window(n); }
  push(x) { if (x !== null) this.w.push(x); return this.value(); }
  peek(x) {
    if (x === null) return this.value();
    if (this.w.size + 1 < this.n) return null;
    const vals = [];
    for (let i = this.w.full ? 1 : 0; i < this.w.size; i++) vals.push(this.w.at(i));
    vals.push(x);
    return std(vals);
  }
  value() {
    if (!this.w.full) return null;
    const vals = [];
    for (let i = 0; i < this.w.size; i++) vals.push(this.w.at(i));
    return std(vals);
  }
}

function std(vals) {
  let m = 0;
  for (const v of vals) m += v;
  m /= vals.length;
  let s = 0;
  for (const v of vals) s += (v - m) * (v - m);
  return Math.sqrt(s / vals.length);
}

/** Make a moving average of the given kind ("sma", "ema", "wma", "rma"). */
export function movingAverage(kind, n) {
  switch (kind) {
    case "ema": return new Ema(n);
    case "wma": return new Wma(n);
    case "rma": return new Rma(n);
    default: return new Sma(n);
  }
}

export const MA_KINDS = [["sma", "SMA"], ["ema", "EMA"], ["wma", "WMA"], ["rma", "RMA (Wilder)"]];
