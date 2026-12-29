// Chart view controls: the dock with zoom in/out, scroll left/right and reset view buttons
// for a Lightweight Charts chart.
//
// Everything for this feature lives in this one file: the dock's look (CSS), its buttons (HTML),
// when it shows and hides, what each button does, and the keyboard shortcut. A page uses it in
// two steps:
//
//   <script type="module">
//     import { addChartViewControls } from "/static/chart-view-controls.js";
//     addChartViewControls(chart, document.querySelector(".chart-wrap"));
//   </script>
//
// `chart` is the object LightweightCharts.createChart() returned. The container is the element
// around the chart. It needs `position: relative` so the dock can float on top of the chart.
//
// These controls only change what part of the chart you are LOOKING at. They never touch the
// data or the server.
//
// How zoom and scroll work: Lightweight Charts measures the horizontal axis in "logical" units,
// meaning bar 0, bar 1, bar 2 and so on. The visible range is { from, to } in those units.
// Zooming changes how many bars fit on the screen. Scrolling slides that window left or right.

// ---- Settings: change these to tune how the dock feels ------------------------------------
import { registerShortcut } from "./shortcuts.js";
import { look } from "./chart-look.js";

const ZOOM_STEP = 1.25;      // each click shows 25% more bars (zoom out) or 20% fewer (zoom in)
const SCROLL_BARS = 1;       // each click of the scroll arrows moves the chart this many bars (candles)
const HOLD_DELAY_MS = 400;   // hold a scroll arrow this long and it starts repeating...
const HOLD_REPEAT_MS = 60;   // ...one SCROLL_BARS step every this many milliseconds, until you let go
const MIN_BARS = 10;         // never zoom in closer than 10 bars across the screen
const MAX_BARS = 2000;       // never zoom out further than this many bars
const SHOW_ZONE_PX = 120;    // how close to the bottom edge of the chart the pointer must be
const HIDE_DELAY_MS = 2500;  // how long the dock waits, unused, before fading out

// ---- The look (CSS) -----------------------------------------------------------------------
// Added to the page once, the first time addChartViewControls() runs.
const CSS = `
  /* Dock: one frosted-glass pill that holds all the view controls as small, colored app-style tiles. */
  .chart-controls { position:absolute; left:50%; bottom:44px; transform:translateX(-50%); z-index:5;
    display:flex; align-items:center; gap:calc(6px*var(--d,1)); padding:calc(5px*var(--d,1)) calc(6px*var(--d,1)); border-radius:14px;
    background:color-mix(in srgb, var(--bg2) 62%, transparent); border:1px solid color-mix(in srgb, var(--ink) 8%, transparent);
    -webkit-backdrop-filter:blur(14px) saturate(160%); backdrop-filter:blur(14px) saturate(160%);
    box-shadow:0 8px 24px rgba(0,0,0,.45), inset 0 1px 0 color-mix(in srgb, var(--ink) 6%, transparent);
    opacity:0; pointer-events:none; transition:opacity .25s; }
  /* Hidden by default. The script adds .show when the pointer reaches the bottom of the chart (see
     "When the dock shows" below). pointer-events:none means a hidden button can't be clicked by accident. */
  .chart-controls.show, .chart-controls:focus-within { opacity:1; pointer-events:auto; }
  .chart-controls .gap { width:1px; height:18px; margin:0 2px; background:color-mix(in srgb, var(--ink) 12%, transparent); }
  .chart-controls button { position:relative; display:grid; place-items:center; width:28px; height:28px; padding:0;
    border:none; border-radius:8px; color:#fff; background:var(--tile); cursor:pointer;
    box-shadow:0 2px 6px rgba(0,0,0,.35), inset 0 1px 0 color-mix(in srgb, var(--ink) 25%, transparent);
    transition:filter .15s; }
  .chart-controls button svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:2.2;
    stroke-linecap:round; stroke-linejoin:round; filter:drop-shadow(0 1px 1px rgba(0,0,0,.25)); }
  /* No movement on hover or click: the tile just gets slightly brighter, then slightly darker while pressed. */
  .chart-controls button:hover { filter:brightness(1.12); }
  .chart-controls button:active { filter:brightness(.92); }
  .chart-controls button:focus-visible { outline:2px solid #fff; outline-offset:2px; }
  .chart-controls .t-zoom   { --tile:linear-gradient(160deg,#6ea8ff,#2f6fed); }
  .chart-controls .t-scroll { --tile:linear-gradient(160deg,#3fe0b0,#10a37f); }
  .chart-controls .t-reset  { --tile:linear-gradient(160deg,#ffc35a,#f2711c); }
  /* Tooltip: shows the button's data-tip text (and data-keys shortcut) above it on hover or keyboard focus. */
  .chart-controls button[data-tip]:hover::after, .chart-controls button[data-tip]:focus-visible::after {
    content:attr(data-tip) attr(data-keys); position:absolute; bottom:calc(100% + 10px); left:50%; transform:translateX(-50%);
    white-space:pre; background:color-mix(in srgb, var(--bg3) 95%, transparent); border:1px solid color-mix(in srgb, var(--ink) 8%, transparent); color:var(--tx0);
    font-size:calc(11px*var(--fs,1)); line-height:1; padding:calc(6px*var(--d,1)) calc(9px*var(--d,1)); border-radius:6px; pointer-events:none; }
`;

// ---- The buttons (HTML) -------------------------------------------------------------------
// Each button has an id (the script and tests find it by that), a color class (t-zoom, t-scroll,
// t-reset), a tooltip (data-tip), an aria-label so screen readers can name it, and an SVG icon.
const DOCK_HTML = `
  <button id="zoom-out" class="t-zoom" data-tip="Zoom out" aria-label="Zoom out">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg></button>
  <button id="zoom-in" class="t-zoom" data-tip="Zoom in" aria-label="Zoom in">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg></button>
  <span class="gap" aria-hidden="true"></span>
  <button id="scroll-left" class="t-scroll" data-tip="Scroll to the left" aria-label="Scroll to the left">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg></button>
  <button id="scroll-right" class="t-scroll" data-tip="Scroll to the right" aria-label="Scroll to the right">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg></button>
  <span class="gap" aria-hidden="true"></span>
  <button id="reset-view" class="t-reset" data-tip="Reset chart view" data-keys="   Alt/⌥ + R" aria-label="Reset chart view" aria-keyshortcuts="Alt+R">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/></svg></button>
`;

function addStylesOnce() {
  if (document.getElementById("chart-view-controls-css")) return;
  const style = document.createElement("style");
  style.id = "chart-view-controls-css";
  style.textContent = CSS;
  document.head.appendChild(style);
}

function buildDock() {
  const dock = document.createElement("div");
  dock.className = "chart-controls";
  dock.setAttribute("role", "toolbar");
  dock.setAttribute("aria-label", "Chart view");
  dock.innerHTML = DOCK_HTML;
  return dock;
}

// ---- What the buttons do ------------------------------------------------------------------
// Exported on their own too, so other code (or a test) can call them without clicking.

export function zoom(chart, factor) {
  const ts = chart.timeScale();
  const r = ts.getVisibleLogicalRange();
  if (!r) return; // no data yet
  const width = Math.min(MAX_BARS, Math.max(MIN_BARS, (r.to - r.from) * factor));
  // Keep the right edge (the newest candles) where it is, like TradingView does.
  ts.setVisibleLogicalRange({ from: r.to - width, to: r.to });
}

export function scrollBars(chart, direction, bars = SCROLL_BARS) {
  const ts = chart.timeScale();
  if (!ts.getVisibleLogicalRange()) return; // no data yet
  // scrollPosition() = how many bars the newest candle sits away from the right edge.
  // direction: -1 = left (older candles), +1 = right (newer).
  // The last argument `false` means "jump, don't animate": a 1-bar move is small enough to look
  // smooth, and an animation would lag behind when the button is held down and repeating.
  ts.scrollToPosition(ts.scrollPosition() + bars * direction, false);
}

// Press-and-hold for the scroll arrows, like TradingView: one step as soon as you press, then,
// if you keep holding, a step every HOLD_REPEAT_MS until you let go or the pointer leaves the button.
function holdToRepeat(button, step) {
  let delayTimer = null;
  let repeatTimer = null;
  function stop() {
    clearTimeout(delayTimer);
    clearInterval(repeatTimer);
    delayTimer = repeatTimer = null;
  }
  button.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; // left mouse button, finger or pen only
    stop();
    step();
    delayTimer = setTimeout(() => { repeatTimer = setInterval(step, HOLD_REPEAT_MS); }, HOLD_DELAY_MS);
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(ev, stop);
  window.addEventListener("blur", stop); // switching apps mid-hold must not leave it scrolling
}

export function resetView(chart) {
  chart.timeScale().resetTimeScale(); // default candle width, newest candle on the right
  chart.priceScale(look.side).applyOptions({ autoScale: true }); // re-fit prices if you dragged the price axis
}

// ---- When the dock shows ------------------------------------------------------------------
// The dock stays hidden while you just watch the chart. Moving the pointer (or tapping) into the
// bottom strip of the chart shows it. Once you stop using it, it fades out after HIDE_DELAY_MS.
function autoShowDock(dock, container) {
  let hideTimer = null;
  let lastPointer = "mouse";

  function showDock() { dock.classList.add("show"); }
  function hideDockSoon() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      // Still in use? A mouse resting on the dock or a keyboard focus inside it keeps it open.
      // (Touch screens leave a fake :hover behind after a tap, so don't trust :hover for touch.)
      const hovering = lastPointer === "mouse" && dock.matches(":hover");
      if (hovering || dock.matches(":focus-within")) hideDockSoon();
      else dock.classList.remove("show");
    }, HIDE_DELAY_MS);
  }
  function onChartPointer(e) {
    lastPointer = e.pointerType;
    const inZone = container.getBoundingClientRect().bottom - e.clientY <= SHOW_ZONE_PX;
    if (inZone) { showDock(); hideDockSoon(); }                                // every move/tap in the zone restarts the countdown
    else if (dock.classList.contains("show") && !hideTimer) hideDockSoon();    // left the zone: let it time out
  }
  // Capture phase: we see the events before the chart's own canvas handles them.
  container.addEventListener("pointermove", onChartPointer, { capture: true });
  container.addEventListener("pointerdown", onChartPointer, { capture: true });
  container.addEventListener("pointerleave", () => { if (dock.classList.contains("show")) hideDockSoon(); });
  dock.addEventListener("focusout", hideDockSoon); // keyboard user tabbed away from the dock
}

// ---- Putting it together ------------------------------------------------------------------

/**
 * Add the zoom / scroll / reset dock on top of a chart.
 * @param chart      the chart from LightweightCharts.createChart()
 * @param container  the element around the chart (must have position: relative)
 * @returns the dock element
 */
export function addChartViewControls(chart, container) {
  addStylesOnce();
  const dock = buildDock();
  container.appendChild(dock);

  const actions = {
    "zoom-in": () => zoom(chart, 1 / ZOOM_STEP),
    "zoom-out": () => zoom(chart, ZOOM_STEP),
    "scroll-left": () => scrollBars(chart, -1),
    "scroll-right": () => scrollBars(chart, +1),
    "reset-view": () => resetView(chart),
  };
  const isScroll = (id) => id === "scroll-left" || id === "scroll-right";

  // The scroll arrows react on press (and repeat while held), not on click.
  for (const id of ["scroll-left", "scroll-right"]) holdToRepeat(dock.querySelector("#" + id), actions[id]);

  // One click listener for the whole dock: find which button was clicked and run its action.
  dock.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || !actions[btn.id]) return;
    // A mouse/touch click on a scroll arrow already moved the chart on pointerdown. e.detail is 0
    // only for keyboard "clicks" (Enter or Space), so those still scroll one step.
    if (isScroll(btn.id) && e.detail !== 0) return;
    actions[btn.id]();
  });

  autoShowDock(dock, container);

  // Keyboard shortcuts (yours can differ: Settings > Keyboard Shortcuts).
  registerShortcut({ id: "chart.reset", label: "Reset the chart view", group: "Chart", keys: "Alt+KeyR", run: () => resetView(chart) });
  registerShortcut({ id: "chart.zoom_in", label: "Zoom in", group: "Chart", keys: "", run: actions["zoom-in"] });
  registerShortcut({ id: "chart.zoom_out", label: "Zoom out", group: "Chart", keys: "", run: actions["zoom-out"] });

  return dock;
}
