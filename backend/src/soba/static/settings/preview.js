// The small chart on the chart settings page. It uses the same code as the real chart, with a
// made-up piece of price history, so what you see here is what you get there.

import { chartOptions } from "../chart-look.js";
import { createChartSeries } from "../chart-series.js";

/** Always the same 70 candles. They belong to no market. */
export function sample(n = 70) {
  const out = []; let p = 100, r = 7;
  const next = () => { r = (r * 16807) % 2147483647; return r / 2147483647 - 0.5; };
  for (let i = 0; i < n; i++) {
    const o = p, c = +(o + next() * 1.6 + Math.sin(i / 9) * 0.35).toFixed(2), h = +(Math.max(o, c) + Math.abs(next()) * 0.8).toFixed(2), l = +(Math.min(o, c) - Math.abs(next()) * 0.8).toFixed(2);
    out.push({ t: Date.UTC(2030, 0, 1) + i * 900000, o: String(o), h: String(h), l: String(l), c: String(c), v: String(Math.round(400 + Math.abs(next()) * 900)) }); p = c;
  }
  return out;
}
const MODE = { normal: 0, log: 1, percent: 2, indexed: 3 };

export function chartPreview(host, { store, app }) {
  const box = document.createElement("div");
  box.className = "st-prev"; box.setAttribute("role", "img"); box.setAttribute("aria-label", "Preview of the chart settings with sample candles");
  box.style.cssText = "flex:none;height:190px;max-width:860px;position:sticky;top:-6px;z-index:3;box-shadow:0 6px 18px rgba(0,0,0,.18)";
  const inner = document.createElement("div");   // a picture: nothing in it can be focused
  inner.inert = true; inner.style.height = "100%"; box.append(inner); host.append(box);
  let chart = null, view = null, off = null;
  const draw = () => {
    if (!chart) return;
    const s = store.all();
    chart.applyOptions({ ...chartOptions(s), handleScroll: false, handleScale: false });
    view.restyle();
    chart.priceScale(s["chart.scale_side"]).applyOptions({ mode: MODE[s["chart.scale"]] ?? 0, invertScale: s["chart.invert_scale"], autoScale: true });
    chart.applyOptions({ timeScale: { barSpacing: Math.max(5, s["chart.bar_spacing"]), rightOffset: s["chart.right_space"] } });
  };
  try {
    chart = app.LC.createChart(inner, { ...chartOptions(store.all()), autoSize: true, handleScroll: false, handleScale: false });
    view = createChartSeries(chart, app.LC, { type: "candles", options: {} });
    view.setSnapshot(sample(), null);
    draw();
    // After the real chart: it sets the shared colors first.
    off = store.onChange((c) => { if (c.size) requestAnimationFrame(draw); });
  } catch (e) { console.warn("chart preview", e); box.remove(); }
  return { destroy() { off?.(); chart?.remove(); chart = null; } };
}
