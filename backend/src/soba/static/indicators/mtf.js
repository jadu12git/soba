// Multi-timeframe indicators: calculate on a higher timeframe (say 1h) and show the result on the
// chart's timeframe (say 5m). No page or chart code here (the Node tests run it).
//
// The higher-timeframe candles come from the server's own candle stream for that timeframe, which
// is folded from the SAME ticks as the chart's candles. So a 1h candle is exactly the twelve 5m
// candles inside it.
//
// The no-look-ahead rule: a chart candle may only show a higher-timeframe value that EXISTED when
// that chart candle closed, which means the value of the last higher-timeframe candle that had
// already closed by then. Example on a 5m chart with a 1h EMA: the 10:00-10:05 ... 10:55-11:00
// candles all show the EMA of the 09:00-10:00 hour. The 10:00 hour's EMA only appears from the
// 11:00 candle on, because before 11:00 nobody could know it.
//
// The live higher-timeframe value (the forming 1h candle, which still changes) can optionally be
// shown on the forming chart candle only, and is then marked provisional. History never shows a
// provisional value, so the past looks exactly as it did live.

export const TIMEFRAME_SECONDS = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };
export const TIMEFRAME_ORDER = Object.keys(TIMEFRAME_SECONDS);

/** Timeframes an indicator on a chart of `chartTf` may be calculated on (strictly higher ones). */
export function higherTimeframes(chartTf) {
  const s = TIMEFRAME_SECONDS[chartTf] ?? 0;
  return TIMEFRAME_ORDER.filter((tf) => TIMEFRAME_SECONDS[tf] > s && TIMEFRAME_SECONDS[tf] % s === 0);
}

/**
 * The timeframe an instance is really calculated on: its chosen one if that is higher than the
 * chart's and divides evenly, otherwise the chart's own.
 */
export function effectiveTimeframe(calcTf, chartTf) {
  return calcTf && higherTimeframes(chartTf).includes(calcTf) ? calcTf : chartTf;
}

/**
 * Line up higher-timeframe results with the chart's candles.
 * @param chart     { candles: [{time}], forming: {time}|null, seconds }
 * @param higher    { candles: [{time}], values: [result], forming: result|null, seconds }
 * @param provisional  show the forming higher-timeframe value on the forming chart candle
 * @returns { values: [result|null] (one per chart candle), forming: result|null, formingProvisional }
 */
export function alignHigher(chart, higher, provisional = false) {
  const values = new Array(chart.candles.length);
  let j = -1;                                    // last higher candle closed by the chart candle's close
  const hc = higher.candles;
  const advance = (closeTime) => {
    while (j + 1 < hc.length && hc[j + 1].time + higher.seconds <= closeTime) j++;
  };
  for (let i = 0; i < chart.candles.length; i++) {
    advance(chart.candles[i].time + chart.seconds);
    values[i] = j >= 0 ? higher.values[j] : null;
  }
  let forming = null, formingProvisional = false;
  if (chart.forming) {
    advance(chart.forming.time + chart.seconds);
    // The forming higher candle is the one that contains the forming chart candle.
    const inside = higher.formingTime !== undefined && higher.formingTime !== null
      && chart.forming.time >= higher.formingTime && chart.forming.time < higher.formingTime + higher.seconds;
    if (provisional && inside && higher.forming) { forming = higher.forming; formingProvisional = true; }
    else forming = j >= 0 ? higher.values[j] : null;
  }
  return { values, forming, formingProvisional };
}

/**
 * A "run" (same shape as engine.js runs: values[], forming) for an instance calculated on a higher
 * timeframe, recomputed only when either side has changed.
 */
export function createMtfRun(chartEngine, higherEngine, higherRun, chartSeconds, higherSeconds, provisional) {
  let cache = null, key = "";
  const get = () => {
    const k = [chartEngine.candles.length, chartEngine.forming?.time, chartEngine.version, higherEngine.version].join(",");
    if (cache && k === key) return cache;
    key = k;
    cache = alignHigher(
      { candles: chartEngine.candles, forming: chartEngine.forming, seconds: chartSeconds },
      { candles: higherEngine.candles, values: higherRun.values, forming: higherRun.forming, formingTime: higherEngine.forming?.time ?? null, seconds: higherSeconds },
      provisional,
    );
    return cache;
  };
  return {
    get values() { return get().values; },
    get forming() { return get().forming; },
    get formingProvisional() { return get().formingProvisional; },
  };
}
