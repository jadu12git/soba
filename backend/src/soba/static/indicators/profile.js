// Volume profile indicator (Stage 3): how much simulated volume traded at each price, per period,
// drawn as sideways bars on the price chart with the point of control and value area.
//
// It never estimates volume from candles. Every number comes from the server's order-flow
// channel (the same data as the Volume footprint and Session volume profile chart types), which
// files each simulated trade under the price it happened at. The page subscribes to it only while
// this indicator is on the chart. Order flow is kept for the latest 1000 candles of the chart's
// timeframe, so older periods have no profile; the indicator says so instead of guessing.

import { defineIndicator } from "./registry.js";
import { anchorStart } from "./volume.js";
import { PERIOD_CHOICES, resolvePeriod } from "./levels.js";
import { mergeRows, valueArea } from "../order-flow.js";

/**
 * Re-bin order-flow rows (each `rowSize` tall) into about `target` rows. Returns
 * { rows: [{ price, buy, sell, volume }], rowSize }, lowest first.
 */
export function rebin(rows, rowSize, target) {
  if (!rows.length) return { rows: [], rowSize };
  const lo = rows[0].price, hi = rows[rows.length - 1].price + rowSize;
  const k = Math.max(1, Math.ceil((hi - lo) / rowSize / target));
  const size = k * rowSize;
  const by = new Map();
  for (const r of rows) {
    const i = Math.floor((r.price - lo) / size + 1e-9);
    const cur = by.get(i) ?? { price: lo + i * size, buy: 0, sell: 0, volume: 0 };
    cur.buy += r.buy; cur.sell += r.sell; cur.volume += r.buy + r.sell;
    by.set(i, cur);
  }
  return { rows: [...by.values()].sort((a, b) => a.price - b.price), rowSize: size };
}

/**
 * Profiles for every period that has order flow. footprints: [{ time, rows, complete }] sorted.
 * Returns [{ start, t0, t1, rows, rowSize, poc, vah, val, maxVolume, complete, partial }].
 */
export function buildProfiles(footprints, rowSize, { period, rows: target, valueArea: pct }) {
  const groups = new Map();
  for (const fp of footprints) {
    const s = anchorStart(fp.time, period);
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(fp);
  }
  const out = [];
  let first = true;
  for (const [start, fps] of [...groups].sort((a, b) => a[0] - b[0])) {
    const merged = mergeRows(fps);
    const { rows, rowSize: size } = rebin(merged, rowSize, target);
    const va = valueArea(rows, pct, (r) => r.volume, size);
    if (!va) continue;
    out.push({
      start, t0: fps[0].time, t1: fps[fps.length - 1].time, rows, rowSize: size,
      poc: va.poc + size / 2, vah: va.vah, val: va.val, maxVolume: Math.max(...rows.map((r) => r.volume)),
      complete: fps.every((f) => f.complete),
      // The oldest period is cut off when the stored order flow starts inside it: not shown.
      partial: first && fps[0].time > start,
    });
    first = false;
  }
  return out;
}

defineIndicator({
  id: "volume_profile", name: "Volume Profile (periodic)", shortName: "VP", category: "volume",
  keywords: ["volume profile", "vp", "poc", "value area", "vah", "val", "volume at price", "market profile", "session"],
  description: "Simulated volume traded at each price for every hour, 4 hours, day or week, with POC and value area.",
  doc: "For each period (fixed slices of simulated UTC time; weeks start Monday; Auto picks 1 hour on a 1m chart, 4 hours on 5m and 15m, 1 day on 30m and 1h, 1 week above), the simulated volume traded at each price is added up from the server's order flow and grouped into about N rows. The longest bar is the point of control (POC), the price with the most volume. The value area is built outwards from the POC, always adding the bigger neighbouring row, until it holds the chosen share of the period's volume (70% by default); VAH and VAL are its top and bottom. Bars are split into buyer- and seller-initiated volume. The current period's profile grows with every trade and is provisional until the period ends. Order flow is kept for the latest 1000 candles of the chart's timeframe; earlier periods have no profile.",
  plot: "overlay", needs: ["ohlc", "volumeAtPrice"], mtf: false,
  inputs: [
    { key: "period", label: "Period", type: "select", default: "auto", choices: PERIOD_CHOICES },
    { key: "rows", label: "Rows per profile (about)", type: "int", default: 24, min: 4, max: 120 },
    { key: "valueArea", label: "Value area %", type: "int", default: 70, min: 10, max: 100 },
    { key: "width", label: "Width, % of the period", type: "int", default: 60, min: 10, max: 100 },
    { key: "split", label: "Split bars into buy and sell volume", type: "bool", default: true },
    { key: "maxShown", label: "Show the latest N periods", type: "int", default: 12, min: 1, max: 100 },
  ],
  outputs: [
    { key: "buy", title: "Buy volume", type: "object", color: "#22ab94", lineWidth: 1, opacity: 45 },
    { key: "sell", title: "Sell volume", type: "object", color: "#f23645", lineWidth: 1, opacity: 45 },
    { key: "poc", title: "Point of control", type: "object", color: "#ff7a1a", lineWidth: 2 },
    { key: "va", title: "Value area high / low", type: "object", color: "#5b9cf6", lineWidth: 1, lineStyle: 2 },
  ],
  warmup: () => 1,
  repaint: "none",
  label: (p) => `VP ${p.period} ${p.valueArea}%`,
  create(params, ctx) {
    const p = { ...params, period: resolvePeriod(params.period, ctx?.barSeconds) };
    let cache = null;
    return {
      push() { return {}; },
      peek() { return {}; },
      objects(forming, env) {
        const flow = env?.flow;
        if (!flow || !env.rowSize) return [];
        if (!cache || cache.rev !== flow.rev) {
          cache = { rev: flow.rev, profiles: buildProfiles(flow.all(), env.rowSize, p).filter((x) => !x.partial).slice(-p.maxShown) };
        }
        const latest = forming ? anchorStart(forming.time, p.period) : null;
        return cache.profiles.map((pr) => ({
          type: "profile", t0: pr.t0, t1: pr.t1, rows: pr.rows, rowSize: pr.rowSize, maxVolume: pr.maxVolume,
          poc: pr.poc, vah: pr.vah, val: pr.val, widthPct: p.width, split: p.split,
          provisional: pr.start === latest || !pr.complete,
        }));
      },
      summary(forming, env) {
        if (!env?.flow) return "Order flow not connected";
        if (!env.flow.size) return "Waiting for order flow…";
        const last = cache?.profiles?.[cache.profiles.length - 1];
        return last ? `POC ${last.poc.toFixed(env.precision ?? 2)}` : "Not enough order flow yet";
      },
    };
  },
});
