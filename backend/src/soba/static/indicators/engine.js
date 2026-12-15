// Indicator engine: keeps the candles the page received and the computed values of every applied
// indicator, and updates them as live candles arrive. No page or chart code (Node tests run it).
//
//   const engine = createIndicatorEngine();
//   engine.setSnapshot(serverCandles, serverForming, { barSeconds: 60 });   // after every (re)subscribe
//   engine.onCandle(serverCandle, isFinal);             // every live candle message
//   const run = engine.acquire(def, params);            // start computing an indicator
//   run.values[i]       results for closed candle i ({ [output key]: number | null })
//   run.forming         provisional results for the forming candle (or null)
//   engine.release(run) // stop computing it
//
// It never asks the server for anything. It reads the SAME candle messages the chart draws, so
// adding or removing indicators can't change the market or open another subscription.
//
// Cost: a snapshot computes each indicator once over the history; after that a closed candle costs
// one push() per indicator and a live tick one peek(). Two instances with identical settings (for
// example EMA 20 close twice, one red and one blue) share one computation.

import { normalizeCandle } from "../chart-types.js";

const MAX_CANDLES = 6000;   // same limits as chart-series.js
const KEEP_CANDLES = 5000;

export function createIndicatorEngine() {
  let closed = [];
  let forming = null;
  let ctx = {};               // { barSeconds }: passed to every indicator's create()
  const runs = new Map();     // key -> run
  const listeners = new Set();

  function makeRun(def, params, key) {
    const run = {
      key, def, params, refs: 0, calc: null, values: [], forming: null,
      reset() {
        run.calc = def.create(params, ctx);
        run.values = closed.map((c) => run.calc.push(c));
        run.forming = forming ? run.calc.peek(forming) : null;
      },
    };
    run.reset();
    return run;
  }

  let version = 0;            // goes up on every change (lets multi-timeframe views know to re-align)
  const emit = (what) => { version++; for (const fn of listeners) fn(what); };

  function commit(c) {
    closed.push(c);
    for (const run of runs.values()) run.values.push(run.calc.push(c));
  }

  return {
    get candles() { return closed; },
    get forming() { return forming; },
    get version() { return version; },
    /** Length of one candle in seconds, if the page said (used to place drawings ahead of price). */
    get barSeconds() { return ctx.barSeconds ?? null; },

    /** Same settings -> same computation. Call release() when done. */
    acquire(def, params) {
      const key = def.id + JSON.stringify(params);
      let run = runs.get(key);
      if (!run) { run = makeRun(def, params, key); runs.set(key, run); }
      run.refs++;
      return run;
    },
    release(run) {
      if (--run.refs <= 0) runs.delete(run.key);
    },
    get runCount() { return runs.size; },

    /** Called with "reset" (everything recomputed) or "update" (last values changed). */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Full history from the server. Duplicate times are dropped, order is fixed. */
    setSnapshot(candles, formingCandle, context = {}) {
      ctx = { ...context };
      const seen = new Map();
      for (const c of candles.map(normalizeCandle)) seen.set(c.time, c);
      closed = [...seen.values()].sort((a, b) => a.time - b.time);
      forming = formingCandle ? normalizeCandle(formingCandle) : null;
      if (forming && closed.length && forming.time <= closed[closed.length - 1].time) forming = null;
      for (const run of runs.values()) run.reset();
      emit("reset");
    },

    /**
     * One live candle. Same rules as the chart: old or out-of-order messages are ignored, and a
     * newer forming candle means the previous one closed (its close message was missed).
     * Returns true if anything changed.
     */
    onCandle(raw, final) {
      const c = normalizeCandle(raw);
      const last = closed[closed.length - 1];
      if (last && c.time <= last.time) return false;
      if (forming && c.time < forming.time) return false;
      let structural = false;
      if (forming && c.time > forming.time) { commit(forming); structural = true; }
      if (final) { commit(c); forming = null; structural = true; } else forming = c;
      if (closed.length > MAX_CANDLES) {
        closed = closed.slice(-KEEP_CANDLES);
        for (const run of runs.values()) run.reset();
        emit("reset");
        return true;
      }
      for (const run of runs.values()) run.forming = forming ? run.calc.peek(forming) : null;
      emit(structural ? "append" : "update");
      return true;
    },
  };
}
