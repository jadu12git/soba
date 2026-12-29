// Indicators: the one function the page calls. It adds the "Indicators" button to the chart
// header and connects the pieces:
//
//   engine.js           candles in, indicator values out (no drawing)
//   state.js            which indicators are applied, with what settings (saved in the browser)
//   renderer.js         draws them on the chart, in the price pane or their own panes
//   library-panel.js    the searchable library dialog
//   settings-dialog.js  the settings dialog of one indicator
//
//   import { addIndicators } from "/static/indicators/index.js";
//   const indicators = addIndicators(chart, LightweightCharts, {
//     button: document.getElementById("ind-button-slot"),
//     wrap: document.querySelector(".chart-wrap"),
//     getTimeframe: () => "1m",
//     getChartKind: () => "time",      // "price" for Renko / Line Break (indicators hide there)
//     subscribeCandles: (tf, { snapshot, candle }) => unsubscribe,   // for multi-timeframe indicators
//     subscribeOrderflow: (tf, { snapshot, footprint }) => unsubscribe, // for the volume profile
//   });
//   indicators.setSnapshot(candles, forming);   // pass along the SAME messages the chart gets
//   indicators.onCandle(candle, isFinal);
//   indicators.refresh();                       // after a chart type or timeframe change
//
// Shortcut: "/" opens the library (when you aren't typing in a box).

import { registerShortcut } from "../shortcuts.js";
import "./catalog.js";
import { createIndicatorEngine } from "./engine.js";
import { createIndicatorState } from "./state.js";
import { createIndicatorRenderer } from "./renderer.js";
import { createLibraryPanel } from "./library-panel.js";
import { createSettingsDialog } from "./settings-dialog.js";
import { createFootprintStore } from "../order-flow.js";

const CSS = `
  .ind-open { display:flex; align-items:center; gap:calc(6px*var(--d,1)); height:30px; padding:0 calc(10px*var(--d,1)) 0 calc(8px*var(--d,1)); border-radius:6px; background:transparent;
    border:1px solid transparent; color:var(--tx0); font:inherit; cursor:pointer; }
  .ind-open:hover, .ind-open[aria-expanded="true"] { background:color-mix(in srgb, var(--ink) 8%, transparent); }
  .ind-open:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .ind-open svg { width:20px; height:20px; color:var(--accent-fg); fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .ind-open .ind-count { font-size:calc(11px*var(--fs,1)); font-weight:600; color:var(--on-accent); background:var(--accent); border-radius:9px; padding:0 calc(6px*var(--d,1)); }
  .ind-open .ind-count:empty { display:none; }
`;
const ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 15c3-1 4-9 8-9s4 6 8 4"/><path d="M2 11c3 0 4-4 7-4" opacity=".5"/><path d="M12.5 3.5h-2.2c-1 0-1.5.6-1.7 1.6L7 16.2"/><path d="M6.6 9.2h4.2"/></svg>';

const TF_SECONDS = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };

function safeStorage() {
  try { return window.localStorage; } catch { return null; }
}

export function addIndicators(chart, LC, opts) {
  if (!document.getElementById("indicators-button-css")) {
    const el = document.createElement("style");
    el.id = "indicators-button-css"; el.textContent = CSS;
    document.head.appendChild(el);
  }
  const engine = createIndicatorEngine();
  const state = createIndicatorState(safeStorage());
  const settings = createSettingsDialog(state);
  const library = createLibraryPanel(state, { onSettings: (uid) => settings.open(uid) });
  // Higher-timeframe candle feeds for multi-timeframe indicators: one subscription per timeframe,
  // shared by every instance that uses it, on the page's existing WebSocket (opts.subscribeCandles).
  const feeds = new Map();
  const feedApi = {
    acquire(tf) {
      let f = feeds.get(tf);
      if (!f) {
        const e = createIndicatorEngine();
        f = { engine: e, refs: 0, stop: null };
        e.subscribe(() => renderer?.higherChanged());
        f.stop = opts.subscribeCandles?.(tf, {
          snapshot: (candles, forming) => e.setSnapshot(candles, forming, { barSeconds: TF_SECONDS[tf] }),
          candle: (candle, final) => e.onCandle(candle, final),
        });
        feeds.set(tf, f);
      }
      f.refs++;
      return f;
    },
    release(tf) {
      const f = feeds.get(tf);
      if (!f || --f.refs > 0) return;
      // Redrawing releases and re-acquires everything in one go: only unsubscribe if nobody
      // picked the feed up again by the end of this task.
      queueMicrotask(() => { if (f.refs <= 0 && feeds.get(tf) === f) { f.stop?.(); feeds.delete(tf); } });
    },
  };
  // Order flow (simulated volume at each price) for indicators that need it, like the volume
  // profile: one subscription per timeframe, only while such an indicator is on the chart.
  const flows = new Map();
  const flowApi = {
    acquire(tf) {
      let f = flows.get(tf);
      if (!f) {
        f = { store: createFootprintStore(), rowSize: null, refs: 0, stop: null };
        const entry = f;
        f.stop = opts.subscribeOrderflow?.(tf, {
          snapshot(msg) { entry.rowSize = Number(msg.row_size) || null; entry.store.load(msg.footprints ?? []); if (msg.forming) entry.store.put(msg.forming); renderer?.flowChanged(); },
          footprint(fp) {
            entry.store.put(fp);
            // Keep memory bounded: the server only keeps the latest 1000 candles of order flow too.
            if (entry.store.size > 1200) { const all = entry.store.all(); entry.store.trimBefore(all[all.length - 1000].time); }
            renderer?.flowChanged();
          },
        }) ?? null;
        flows.set(tf, f);
      }
      f.refs++;
      return f;
    },
    release(tf) {
      const f = flows.get(tf);
      if (!f || --f.refs > 0) return;
      queueMicrotask(() => { if (f.refs <= 0 && flows.get(tf) === f) { f.stop?.(); flows.delete(tf); } });
    },
  };
  let renderer = null;
  renderer = createIndicatorRenderer(chart, LC, {
    engine, state, wrap: opts.wrap, feeds: feedApi, flows: flowApi,
    getTimeframe: opts.getTimeframe, getChartKind: opts.getChartKind,
    onSettings: (uid) => settings.open(uid),
    onDocs: (id) => library.open("all", id),
  });

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ind-open";
  btn.title = "Indicators, metrics & strategies ( / )";
  btn.setAttribute("aria-haspopup", "dialog");
  btn.innerHTML = `${ICON}<span>Indicators</span><span class="ind-count" aria-label="indicators on the chart"></span>`;
  btn.onclick = () => library.open();
  opts.button.appendChild(btn);
  const count = () => { btn.querySelector(".ind-count").textContent = state.instances.length || ""; };
  state.onChange(count);
  count();

  registerShortcut({ id: "chart.indicators", label: "Indicators", group: "Chart", keys: "Slash", search: "study library", when: () => !library.isOpen, run: () => library.open() });

  return {
    setSnapshot: (candles, forming) => engine.setSnapshot(candles, forming, { barSeconds: TF_SECONDS[opts.getTimeframe()] ?? null }),
    onCandle: (candle, final) => engine.onCandle(candle, final),
    refresh: () => renderer.refresh(),
    restyle: () => renderer.restyle(),
    setPrecision: (p) => renderer.setPrecision(p),
    openLibrary: () => library.open(),
    state, engine,
    /** Higher-timeframe feeds currently subscribed (for checks and tests). */
    get feedTimeframes() { return [...feeds.keys()]; },
    /** Order-flow feeds currently subscribed (for checks and tests). */
    get flowTimeframes() { return [...flows.keys()]; },
  };
}
