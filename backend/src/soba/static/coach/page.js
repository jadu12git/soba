// What the coach's page part may read from the chart: the market, instrument and timeframe on
// screen, the indicators that are switched on, and your drawings. It only reads.

import { chartData } from "./model.js";
import { getIndicator } from "../indicators/registry.js";
import { getTool } from "../drawings/registry.js";

/** opts: { state (the page's), indicators, drawings, accountId() } */
export function createPage({ state, indicators, drawings, accountId }) {
  const scope = () => ({ workspace: "default", market: state.market, instance: state.markets[state.market]?.seed_commitment ?? "", symbol: state.symbol });

  function indicatorList() {
    return indicators.state.instances.filter((i) => i.visible !== false && (!i.timeframes || i.timeframes.includes(state.tf))).flatMap((i) => {
      const def = getIndicator(i.id);
      if (!def) return [];
      if (i.calcTf) return [{ name: `${def.label(i.params)} on ${i.calcTf}`, params: i.params }];
      const run = indicators.engine.acquire(def, i.params), v = run.values.at(-1);
      indicators.engine.release(run);
      return [{ name: def.label(i.params), params: i.params, values: v && typeof v === "object" ? v : {} }];
    });
  }
  const drawingList = () => (drawings.controller.model().hidden ? [] : drawings.store.inScope(scope()).filter((d) => d.visible && (!d.tfs || d.tfs.includes(state.tf))));
  const named = (d) => ({ ...d, type: getTool(d.type)?.name ?? d.type });

  const chart = ({ to = null } = {}) => chartData({ market: state.market, symbol: state.symbol, tf: state.tf, indicators: indicatorList(), drawings: drawingList().map(named), to });

  return {
    scope, chart,
    ready: () => !!(state.market && state.symbol),
    where: () => ({ market: state.market, symbol: state.symbol, tf: state.tf, account_id: accountId() ?? null }),
    now: () => ({ market: state.market, symbol: state.symbol, tf: state.tf, instance: scope().instance }),
    /** One drawing with nothing else, or null when it is gone. */
    drawing(id) {
      const d = drawings.store.get(id);
      return d ? chartData({ market: d.market, symbol: d.symbol, tf: state.tf, drawings: [named(d)] }) : null;
    },
    /** The same chart just before sending: indicator values move with the market; the rest is what you inspected. */
    fresh(a) {
      const d = a.data;
      if (a.kind !== "chart" || d.to || d.market !== state.market || d.symbol !== state.symbol || d.tf !== state.tf) return d;
      const live = new Map(chart().indicators.map((i) => [i.name, i.values]));
      return { ...d, indicators: d.indicators?.map((i) => ({ ...i, values: live.get(i.name) ?? i.values })) };
    },
  };
}
