// How the main chart looks and moves, from the settings: background, grid, candles, scales,
// crosshair, wheel. It changes options of the chart that is already there. It never creates a
// chart, never touches candles or prices, and never asks the server for anything.
//
// `look` holds what the files that draw need to know (chart-series.js, indicators, order pills).

import { C, alpha, onTheme, setChartColors } from "./theme.js";
import { setCandleColors } from "./chart-types.js";

export const look = { side: "right", wicks: true, borders: false, hollowDown: false, lastLine: true, lastLabel: true, indicatorLabels: true };

const SCALE = { normal: 0, log: 1, percent: 2, indexed: 3 };
const CROSS = { normal: 0, magnet: 1, hidden: 2, ohlc: 3 };
const LINE = { solid: 0, dotted: 1, dashed: 2 };

/** Settings -> options for Lightweight Charts. Pure, so a test can check it. */
export function chartOptions(s) {
  const grid = s["chart.grid"], cross = { color: alpha(C.chartText, 0.55), style: LINE[s["chart.crosshair_style"]], labelBackgroundColor: C.bg6 };
  const wheel = s["chart.wheel"];
  return {
    layout: { background: { color: C.chartBg }, textColor: C.chartText },
    grid: {
      vertLines: { color: C.chartGrid, visible: grid === "both" || grid === "vertical" },
      horzLines: { color: C.chartGrid, visible: grid === "both" || grid === "horizontal" },
    },
    crosshair: { mode: CROSS[s["chart.crosshair"]], vertLine: cross, horzLine: cross },
    timeScale: { timeVisible: true, secondsVisible: false, borderColor: C.chartGrid, shiftVisibleRangeOnNewBar: s["chart.follow"] },
    rightPriceScale: { visible: s["chart.scale_side"] === "right", borderColor: C.chartGrid },
    leftPriceScale: { visible: s["chart.scale_side"] === "left", borderColor: C.chartGrid },
    handleScroll: { mouseWheel: wheel !== "off" }, handleScale: { mouseWheel: wheel === "zoom" },
  };
}

/**
 * @param o { chart, LC, wrap, chartEl, view(), indicators(), trading(), title() }
 * Returns apply(settings, changedIds | null).
 */
export function createChartLook(o) {
  const { chart, LC } = o;
  let s = null, mark = null, frame = 0;

  function watermark() {
    const lines = s["chart.watermark"] ? [{ text: o.title(), color: alpha(C.chartText, 0.1), fontSize: 54 }] : [];
    if (!lines.length) { mark?.detach(); mark = null; return; }
    if (mark) mark.applyOptions({ lines });
    else mark = LC.createTextWatermark?.(chart.panes()[0], { horzAlign: "center", vertAlign: "center", lines }) ?? null;
  }

  function apply(settings, changed = null) {
    s = settings;
    const has = (...ids) => !changed || ids.some((id) => changed.has(id));
    // Background and candle colors: your own, or those of the theme.
    setChartColors({ bg: s["chart.background"], grid: s["chart.grid_color"], wrap: o.wrap });
    setCandleColors(s["chart.up_color"] || C.up, s["chart.down_color"] || C.down);
    Object.assign(look, {
      side: s["chart.scale_side"], wicks: s["chart.wicks"], borders: s["chart.borders"],
      hollowDown: s["accessibility.pnl_colors"] === "mono" && !s["chart.down_color"],
      lastLine: s["chart.last_price_line"], lastLabel: s["chart.last_price_label"], indicatorLabels: s["indicators.value_labels"],
    });
    const ts = chart.timeScale(), range = ts.getVisibleLogicalRange();
    chart.applyOptions(chartOptions(s));
    const scale = { mode: SCALE[s["chart.scale"]], invertScale: s["chart.invert_scale"] };
    if (has("chart.auto_scale", "chart.scale_side", "chart.scale")) scale.autoScale = s["chart.auto_scale"];
    // The view first: it moves the candles to the side of the scale.
    o.view().restyle();
    chart.priceScale(look.side).applyOptions(scale);
    o.indicators()?.restyle();
    o.trading()?.restyle();
    if (has("chart.bar_spacing")) chart.applyOptions({ timeScale: { barSpacing: s["chart.bar_spacing"] } });
    else if (range) ts.setVisibleLogicalRange(range);
    if (has("chart.right_space")) { chart.applyOptions({ timeScale: { rightOffset: s["chart.right_space"] } }); }
    o.wrap.classList.toggle("no-ohlc", !s["chart.ohlc"]);
    o.wrap.classList.toggle("no-ind-legend", !s["indicators.legend"]);
    watermark();
  }

  // "Scrolls": the wheel moves through time instead of zooming.
  o.chartEl.addEventListener("wheel", (e) => {
    if (s?.["chart.wheel"] !== "scroll" || e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault(); e.stopPropagation();
    const ts = chart.timeScale();
    ts.scrollToPosition(ts.scrollPosition() + e.deltaY / Math.max(4, ts.options().barSpacing) / 2, false);
  }, { capture: true, passive: false });

  onTheme(() => {
    if (!s || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; apply(s, new Set()); });
  });
  return { apply, title: () => s && watermark() };
}
