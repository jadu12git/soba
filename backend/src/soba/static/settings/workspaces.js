// Named workspaces and chart templates. A workspace is an arrangement: which settings of the look,
// which bars and panels, the timeframe, the chart type and the indicators. It never holds an order,
// a position, a drawing or a permission, and switching never touches them: the chart object stays
// and only gets other options.

export const PRESETS = [
  { id: "beginner", name: "Beginner", about: "Plain candles, one average, Market Watch and explanations next to it.", timeframe: "5m", chart_type: "candles", panel: "watch", indicators: [["ema", { length: 20 }]],
    values: { "appearance.density": "comfortable", "layout.drawing_toolbar": false, "layout.trading_panel": true, "layout.chart_buttons": true, "layout.status_bar": true, "chart.grid": "both", "chart.ohlc": true, "chart.scale": "normal", "chart.auto_scale": true, "trading.order_type": "market" } },
  { id: "price-action", name: "Price Action", about: "Only price and your drawings: no indicators, no grid.", timeframe: "15m", chart_type: "candles", panel: "", indicators: [],
    values: { "layout.drawing_toolbar": true, "layout.trading_panel": true, "layout.chart_buttons": false, "chart.grid": "none", "chart.ohlc": true, "chart.crosshair": "ohlc", "drawing.magnet": "weak" } },
  { id: "technical", name: "Technical Analysis", about: "Two averages, Bollinger Bands, RSI and MACD below the chart.", timeframe: "1h", chart_type: "candles", panel: "", indicators: [["ema", { length: 20 }], ["ema", { length: 50 }], ["bb", {}], ["rsi", {}], ["macd", {}]],
    values: { "layout.drawing_toolbar": true, "layout.trading_panel": false, "layout.chart_buttons": true, "chart.grid": "both", "indicators.legend": true, "indicators.value_labels": true, "appearance.density": "compact" } },
  { id: "day-trading", name: "Day Trading", about: "One minute candles with VWAP and volume, Market Watch and the trading panel.", timeframe: "1m", chart_type: "candles", panel: "watch", indicators: [["vwap", {}], ["ema", { length: 9 }], ["volume", {}]],
    values: { "appearance.density": "compact", "layout.drawing_toolbar": true, "layout.trading_panel": true, "layout.chart_buttons": false, "trading.show_lines": true, "trading.show_markers": true, "chart.follow": true, "chart.right_space": 8 } },
  { id: "swing", name: "Swing Trading", about: "Four hour candles with slow averages and average range, the journal open.", timeframe: "4h", chart_type: "candles", panel: "journal", indicators: [["sma", { length: 50 }], ["sma", { length: 200 }], ["atr", {}]],
    values: { "layout.drawing_toolbar": true, "layout.trading_panel": true, "chart.grid": "horizontal", "chart.scale": "normal", "chart.right_space": 12, "trading.order_type": "limit" } },
  { id: "quant", name: "Quantitative Research", about: "Percent scale, volatility and trend strength, the analytics open.", timeframe: "1h", chart_type: "line", panel: "analytics", indicators: [["hv", {}], ["adx", {}], ["bb", {}]],
    values: { "appearance.density": "compact", "layout.drawing_toolbar": false, "layout.trading_panel": false, "chart.scale": "percent", "chart.grid": "both", "indicators.value_labels": true, "layout.status_bar": true } },
  { id: "learning", name: "Learning", about: "The Academy next to a quiet chart.", timeframe: "15m", chart_type: "candles", panel: "academy", indicators: [],
    values: { "appearance.density": "comfortable", "layout.drawing_toolbar": true, "layout.trading_panel": false, "layout.chart_buttons": true, "chart.ohlc": true, "chart.grid": "horizontal" } },
  { id: "minimal", name: "Minimal", about: "The chart and nothing else. The bars come back in the settings, with a click or a shortcut.", timeframe: "15m", chart_type: "candles", panel: "", indicators: [],
    values: { "appearance.density": "comfortable", "layout.drawing_toolbar": false, "layout.trading_panel": false, "layout.chart_buttons": false, "layout.status_bar": false, "chart.grid": "none", "chart.ohlc": false } },
];
const presetData = (p) => ({ values: p.values, timeframe: p.timeframe, chart_type: p.chart_type, panel: p.panel, indicators: { instances: p.indicators.map(([id, params], i) => ({ uid: `i${i + 1}`, id, params })), panes: [] } });

const UNDO = "soba.workspace.before";
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** Do two arrangements look the same? The numbering of indicators and panes doesn't matter. */
export function sameArrangement(a, b) {
  const shape = (d) => {
    const { indicators: n = {}, ...rest } = d ?? {};
    const panes = (n.panes ?? []).map((p) => p.id);
    return { ...rest, indicators: (n.instances ?? []).map(({ uid, ...i }) => ({ ...i, pane: i.pane === "main" ? "main" : panes.indexOf(i.pane) })), sizes: (n.panes ?? []).map((p) => [Math.round(p.factor * 20), p.collapsed]) };
  };
  return same(shape(a), shape(b));
}

/**
 * @param o { store, req, app: { state, typePicker, indicators, sidebar, selectSymbol }, storage }
 */
export function createWorkspaces({ store, req, app, storage = globalThis.localStorage }) {
  let docs = [], loaded = false;
  const subs = new Set();
  const tell = () => { for (const fn of [...subs]) fn(); };
  const ids = (what) => [...store.defs.values()].filter((d) => d[what]).map((d) => d.id);
  const of = (what) => Object.fromEntries(ids(what).map((id) => [id, store.get(id)]));

  /** The arrangement on screen now. */
  function capture({ symbol = false } = {}) {
    const type = app.typePicker.value;
    return { values: of("workspace"), timeframe: app.state.tf, chart_type: type, chart_options: app.typePicker.optionsFor(type), panel: app.sidebar.module ?? "", indicators: app.indicators.state.layout(), ...(symbol ? { symbol: app.state.symbol } : {}) };
  }

  /** Put an arrangement on screen. What it doesn't name stays as it is; unknown parts are skipped. */
  async function apply(data, { name = "", id = "", undo = true } = {}) {
    if (undo) try { storage?.setItem(UNDO, JSON.stringify({ data: capture(), id: store.get("app.active_workspace") })); } catch { /* no undo then */ }
    const values = Object.fromEntries(Object.entries(data.values ?? {}).filter(([k, v]) => store.defs.get(k)?.workspace && store.check(k, v).ok));
    const r = await store.set({ ...values, "app.active_workspace": id });
    if (data.chart_type) app.typePicker.select(data.chart_type, data.chart_options);
    if (data.indicators) app.indicators.state.applyLayout(data.indicators);
    if (data.timeframe && data.timeframe !== app.state.tf) app.state.tfPicker?.select(data.timeframe);
    if (data.symbol) app.selectSymbol(data.symbol);
    if (data.panel === "") app.sidebar.close();
    else if (data.panel && app.sidebar.modules.some((m) => m.id === data.panel)) app.sidebar.show(data.panel);
    tell();
    return { ...r, name };
  }

  const api = {
    capture, apply,
    onChange(fn) { subs.add(fn); return () => subs.delete(fn); },
    get loaded() { return loaded; },
    list: (kind = "workspace") => docs.filter((d) => d.kind === kind),
    get: (id) => docs.find((d) => d.id === id) ?? null,
    async load() { docs = (await req("GET", "/v1/settings/documents")).documents; loaded = true; tell(); return docs; },
    /** The one switched to last: { id, name, preset, changed } or null. */
    current() {
      const id = store.get("app.active_workspace"), doc = api.get(id), p = PRESETS.find((x) => `preset:${x.id}` === id);
      if (doc) return { id, name: doc.name, preset: false, changed: !sameArrangement(capture({ symbol: "symbol" in doc.data }), doc.data) };
      return p ? { id, name: p.name, preset: true, changed: false } : null;
    },
    async create(kind, name, data, unique = false) { const d = await req("POST", "/v1/settings/documents", { kind, name, data, unique }); docs = docs.concat(d); if (kind === "workspace") await store.set({ "app.active_workspace": d.id }); tell(); return d; },
    async change(id, patch) {
      const d = await req("PATCH", `/v1/settings/documents/${id}`, { base_rev: api.get(id)?.rev, ...patch });
      docs = docs.map((x) => (x.id === id ? d : patch.is_default && x.kind === d.kind ? { ...x, is_default: false } : x)); tell(); return d;
    },
    async remove(id) { await req("DELETE", `/v1/settings/documents/${id}`); docs = docs.filter((x) => x.id !== id); if (store.get("app.active_workspace") === id) await store.set({ "app.active_workspace": "" }); tell(); },
    open(id) {
      const p = PRESETS.find((x) => `preset:${x.id}` === id), d = api.get(id);
      return p ? apply(presetData(p), { name: p.name, id }) : d ? apply(d.data, { name: d.name, id }) : Promise.reject(new Error("This workspace doesn't exist any more."));
    },
    /** Back to what was on screen before the last switch. */
    async back() {
      let b = null;
      try { b = JSON.parse(storage?.getItem(UNDO) ?? "null"); storage?.removeItem(UNDO); } catch { /* damaged */ }
      if (!b?.data) return false;
      await apply(b.data, { id: b.id ?? "", undo: false });
      return true;
    },
    /** A file or text to pass on. It holds the arrangement only: no account, record or name of yours. */
    shareFile: (id) => { const d = api.get(id), p = PRESETS.find((x) => `preset:${x.id}` === id); return { format: "soba-workspace", version: 1, name: d?.name ?? p.name, data: d?.data ?? presetData(p) }; },
    presetData: (id) => presetData(PRESETS.find((p) => p.id === id)),
    templateValues: () => of("template"),
    async applyTemplate(id) { const d = api.get(id); return store.set(Object.fromEntries(Object.entries(d.data.values ?? {}).filter(([k]) => store.defs.get(k)?.template))); },
  };
  return api;
}
