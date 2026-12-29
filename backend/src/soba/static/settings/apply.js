// Where a setting takes effect. One function per part of the app; each runs at the start and again
// when one of its settings changes. If one part fails, the others still work and the chart and the
// trading keep going (a settings problem must never stop them).
//
// Some preferences already lived in the drawing, trading and indicator modules. They stay there
// (those modules work without the settings), and `bridges` keeps both sides equal: a change in the
// module's own menu shows up in the settings and the other way round.

import { setTheme } from "../theme.js";
import { setFormat } from "../format.js";
import { setNotify } from "../notify.js";
import { setCustomShortcuts } from "../shortcuts.js";
import { createChartLook } from "../chart-look.js";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const THEME_IDS = ["appearance.theme", "appearance.accent", "appearance.density", "appearance.font_scale", "accessibility.pnl_colors", "accessibility.motion", "accessibility.contrast", "accessibility.focus", "accessibility.underline", "accessibility.targets", "performance.mode"];
export const themeOf = (get) => ({
  theme: get("appearance.theme"), accent: get("appearance.accent"), density: get("appearance.density"), fontScale: get("appearance.font_scale"),
  pnl: get("accessibility.pnl_colors"), motion: get("performance.mode") === "low" ? "reduce" : get("accessibility.motion"), contrast: get("accessibility.contrast"),
  focus: get("accessibility.focus"), underline: get("accessibility.underline"), targets: get("accessibility.targets"),
});

/** How many candles to load and how often to draw, from the performance settings. */
export const performanceOf = (get) => {
  const low = get("performance.mode") === "low";
  return { candles: low ? Math.min(300, get("performance.candles")) : get("performance.candles"), every: low ? 250 : 0, background: get("performance.background") };
};

export function connect(store, app) {
  const { get } = store, $ = (id) => document.getElementById(id);
  const { chart, LC, trading, drawings, indicators, marketWatch } = app;
  const look = createChartLook({ chart, LC, wrap: app.wrap, chartEl: $("chart"), view: app.view, indicators: () => indicators, trading: () => trading, title: () => `${app.state.symbol ?? ""}  ${app.state.tf}` });

  // ---- one entry per part: [the settings it needs, what it does] ---------------------------------
  const on = (el, yes) => el?.classList.toggle("st-off", !yes);
  const parts = {
    theme: [THEME_IDS, () => setTheme(themeOf(get))],
    chart: [[...store.defs.keys()].filter((k) => k.startsWith("chart.") || k === "indicators.legend" || k === "indicators.value_labels" || k === "accessibility.pnl_colors"), (changed) => look.apply(store.all(), changed)],
    layout: [["layout.drawing_toolbar", "layout.trading_panel", "layout.chart_buttons", "layout.status_bar", "general.technical_status"], () => {
      on($("draw-toolbar"), get("layout.drawing_toolbar"));
      on($("trade-panel"), get("layout.trading_panel"));
      on(app.wrap.querySelector(".chart-controls"), get("layout.chart_buttons"));
      on(document.querySelector("footer.status"), get("layout.status_bar"));
      on($("seqinfo"), get("general.technical_status"));
    }],
    drawing: [["drawing.color", "drawing.width"], () => { drawings.prefs.newStyle = () => ({ color: get("drawing.color"), width: get("drawing.width") }); }],
    indicators: [["indicators.apply_mode"], () => { indicators.state.applyMode = () => get("indicators.apply_mode"); }],
    shortcuts: [["shortcuts.custom", "shortcuts.single_keys"], () => setCustomShortcuts(get("shortcuts.custom"), get("shortcuts.single_keys"))],
    messages: [[...store.defs.keys()].filter((k) => k.startsWith("notifications.")), () => setNotify({
      duration: get("notifications.duration"), quiet: get("notifications.quiet"), from: get("notifications.quiet_from"), to: get("notifications.quiet_to"),
      sound: get("notifications.sound"), volume: get("notifications.volume"), desktop: get("notifications.desktop"),
      sounds: { fill: get("notifications.sound_fill"), warning: get("notifications.sound_warning"), message: get("notifications.sound_message") },
    })],
    format: [[...store.defs.keys()].filter((k) => k.startsWith("regional.")), () => {
      setFormat({ timezone: get("regional.timezone"), clock: get("regional.clock"), date: get("regional.date"), market: get("regional.chart_time"), numbers: get("regional.numbers") });
      app.view().refreshTimes?.(); trading.redraw?.();
    }],
    performance: [["performance.mode", "performance.candles", "performance.background"], (changed) => app.setPerformance(performanceOf(get), !!changed && changed.has("performance.candles"))],
  };
  // Settings kept by another part of SOBA: the server has the new value, now that part reads it.
  const OWNERS = { watch: () => marketWatch.reloadPrefs(), journal: () => app.journal.store.loadPrefs(), academy: () => app.academy.reloadPrefs(), challenges: () => app.challenges.reloadPrefs(), competition: () => app.competitions.refresh?.(), coach: () => app.coach.refresh?.(), consent: () => app.coach.refresh?.(), community: () => app.community.refresh?.() };

  const failed = new Set();
  function apply(changed = null, why = "start") {
    for (const [name, [ids, fn]] of Object.entries(parts)) {
      if (changed && !ids.some((id) => changed.has(id))) continue;
      try { fn(changed); failed.delete(name); } catch (e) { failed.add(name); console.error(`settings: ${name} could not be applied`, e); }
    }
    if (changed && why === "set") return;   // the owners are told once the server has saved it
    if (changed) tellOwners(changed);
  }
  function tellOwners(ids) {
    const who = new Set([...ids].map((id) => store.defs.get(id)?.owner).filter((o) => OWNERS[o]));
    for (const o of who) Promise.resolve().then(OWNERS[o]).catch((e) => console.warn(`settings: ${o}`, e.message));
  }
  const waiting = new Set();
  store.onChange((changed, why) => {
    if (changed.size) apply(changed, why);
    if (why === "set") for (const id of changed) if (OWNERS[store.defs.get(id)?.owner]) waiting.add(id);
    if (store.status.state === "saved" && waiting.size) { tellOwners(waiting); waiting.clear(); }
  });

  // "Same as my device": the device can change its mind while SOBA is open.
  for (const q of ["(prefers-color-scheme: light)", "(prefers-contrast: more)", "(prefers-reduced-motion: reduce)"]) globalThis.matchMedia?.(q).addEventListener?.("change", () => { try { parts.theme[1](); } catch (e) { console.error(e); } });

  // ---- bridges ------------------------------------------------------------------------------------
  const dp = drawings.prefs, tc = trading.client, sb = marketWatch.sidebar;
  const DRAW_LIB = ["styles", "stylePresets", "favorites", "shortcuts", "fibPresets"];
  const empty = (v) => (Array.isArray(v) ? !v.length : v && typeof v === "object" ? Object.values(v).every(empty) : false);
  const drawing = (k) => ({ get: () => dp.get()[k], set: (v) => dp.set({ [k]: v }) });
  const trade = (k) => ({ get: () => tc.prefs[k], set: (v) => { tc.setPrefs({ [k]: v }); trading.prefsChanged(); } });
  const bridges = {
    "drawings.learning": drawing("learning"), "drawings.magnet": drawing("magnet"), "drawings.sticky": drawing("sticky"), "drawings.favoritesBar": drawing("favoritesBar"),
    "drawings.practiceBalance": drawing("practiceBalance"), "drawings.practiceRisk": drawing("practiceRisk"),
    "drawings.library": {
      get: () => { const p = dp.get(), o = Object.fromEntries(DRAW_LIB.filter((k) => !empty(p[k])).map((k) => [k, p[k]])); return o; },
      set: (v) => dp.set(dp.clean(Object.fromEntries(DRAW_LIB.map((k) => [k, v[k] ?? (k === "favorites" ? [] : {})])))),
    },
    "indicators.library": { get: () => indicators.state.library(), set: (v) => indicators.state.setLibrary(v) },
    "trading.panelHeight": trade("panelHeight"), "trading.chartBrackets": trade("chartBrackets"), "trading.showLines": trade("showLines"), "trading.showMarkers": trade("showMarkers"), "trading.notify": trade("notify"),
    // One-click trading is switched in one place only, which asks first (trading/index.js).
    "trading.oneClick": { get: () => !!tc.prefs.oneClick, set: null },
    "sidebar.width": { get: () => sb.width, set: (v) => sb.setWidth(v) },
  };
  const byClient = [...store.defs.values()].filter((d) => d.client).map((d) => [d, bridges[d.client]]);
  const missing = byClient.filter(([, b]) => !b).map(([d]) => d.id);
  if (missing.length) console.error("settings without an effect:", missing);
  let pushing = false, ready = false;
  function toModules(changed) {
    pushing = true;
    try { for (const [d, b] of byClient) if (b?.set && (!changed || changed.has(d.id)) && !same(b.get(), get(d.id))) b.set(structuredClone(get(d.id))); } finally { pushing = false; }
  }
  function toStore() {
    if (pushing || !ready) return;
    const ch = {};
    for (const [d, b] of byClient) { if (!b) continue; const v = b.get(); if (!same(v, get(d.id)) && store.check(d.id, v).ok) ch[d.id] = structuredClone(v); }
    if (Object.keys(ch).length) store.set(ch);
  }
  let soon = 0;
  const later = () => { if (!pushing) { clearTimeout(soon); soon = setTimeout(toStore, 60); } };
  dp.onChange(later); tc.onPrefs(later); indicators.state.onChange(later); sb.onChange(later);
  store.onChange((changed) => { if (changed.size) toModules(changed); });

  /**
   * After the first answer of the server. `known`: the settings the server has a value for. What
   * this browser had before the settings existed is taken over when the server knows nothing yet;
   * saved styles and templates of both sides are put together, nothing is lost.
   */
  function link({ first, known }) {
    for (const [d, b] of byClient) {
      if (!b || !first) continue;
      const mine = b.get(), theirs = get(d.id);
      if (d.type === "json" && !empty(mine)) {
        const both = {};
        for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
          const x = mine[k], y = theirs[k];
          both[k] = Array.isArray(x ?? y) ? [...new Set([...(y ?? []), ...(x ?? [])])] : { ...(x ?? {}), ...(y ?? {}) };
        }
        if (!same(both, theirs)) store.set({ [d.id]: both });
      } else if (!(d.id in known) && store.isDefault(d.id) && !same(mine, theirs) && store.check(d.id, mine).ok) store.set({ [d.id]: mine });
    }
    ready = true;
    toModules(null);
  }

  apply();
  return { apply, link, look, get failed() { return [...failed]; }, toStore };
}
