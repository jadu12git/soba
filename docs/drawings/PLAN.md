# Drawing tools, symbols and chart analysis: implementation plan

This is the plan for Soba's drawing toolbar: the vertical bar on the left of the chart with
lines, Fibonacci tools, position planners, shapes, text, symbols, measuring and drawing
management. It is built in **stages, one pull request per stage**, so each step can be tried and
reviewed before the next one starts. The rules every stage keeps:

* Drawings are **your analysis, not market data**. They only read the candles the page already
  receives. They never open a subscription, never generate or change prices, never touch the
  simulation clock, and can never place, change or cancel an order.
* Drawings are stored in **chart coordinates** (simulated time and price), never in pixels.
* Nothing looks into the future. Measurements and (later) the Analysis Review only use candles
  that already exist on your chart.
* No placeholders: a tool appears in the toolbar only once it really works.

## What exists today (inspected before starting)

| Area | Where | What it means for drawings |
|---|---|---|
| Charting | Lightweight Charts **5.4.0** | No built-in drawing tools. It offers **series primitives**: an object the chart asks to paint on its own canvas every frame, plus price-axis and time-axis labels. Drawings use that, so there is no second canvas or chart. |
| Chart page | `static/demo.html`, one ES module per feature, no build step | Drawings live in `static/drawings/`, tested in Node like the other modules. |
| Chart types | `chart-types.js`, `chart-series.js` | "time" types (one point per candle) and "price" types (Renko, Line Break). The price series object is **replaced** when you switch type, so the drawing layer re-attaches itself. |
| Timeframes | 1m, 5m, 15m, 30m, 1h, 4h, 1d, all folded from one tick stream | One drawing shows on every timeframe because it is anchored to time, not to a bar number. |
| Indicators | `static/indicators/` (legends top-left, extra panes) | Drawings stay in the price pane and never touch indicators. The crosshair is shared by all panes natively. |
| Instruments | `market/instruments.py` | Stage 3 added a `TradingSpec` (multiplier, tick value, quantity step, commission, margin, currency) for position planning. |
| Trading, accounts, order ticket | **not built yet** (roadmap Phase 3) | "Prepare Order", margin checks and account equity have nothing to connect to yet. See "Blocked" below. |
| Storage | browser `localStorage` | No server-side user storage until accounts exist. |
| Price scale modes | the chart is linear; no log / percent toggle exists yet | Drawings convert through the series' own `priceToCoordinate`, so they will follow a log or percent scale when one is added. |

### Library limitations found (and how they're handled)

* **Fractional logical positions.** `timeScale().logicalToCoordinate(2.5)` returns `0` in 5.4.0;
  only whole bar numbers convert. A 5m anchor on a 1h chart sits between bars, so `coords.js`
  converts the two neighbouring whole bars and interpolates. Covered by a test.
* **The price series is replaced on chart type change**, and primitives belong to a series.
  `layer.attach(series)` moves the primitive to the new series whenever it changes.
* **Pointer events.** The chart pans on mouse/touch events. Drawing code listens in the capture
  phase and only stops events that belong to a drawing action, so panning and zooming are
  untouched everywhere else.

## Architecture

All code is in `backend/src/soba/static/drawings/`:

| File | Job | DOM? |
|---|---|---|
| `coords.js` | Coordinate layer: time <-> logical bar position <-> pixels, price <-> pixels, tick rounding. | no |
| `geometry.js` | Distances, line extension and clipping, parallel channel, measurements, magnet snapping. | no |
| `registry.js` | Tool definition format, toolbar groups, shared paint helpers. | canvas only |
| `tools-lines.js`, `tools-annotations.js`, `tools-modes.js`, `tools-fib.js`, `tools-position.js`, `tools-ranges.js`, `tools-structure.js`, `tools-patterns.js`, `tools-shapes.js`, `tools-notes.js`, `tools-advanced.js` | The tools themselves. | canvas only |
| `symbols.js` | Symbol library (one SVG path per symbol, used for the menu and the chart). | no |
| `store.js` | Drawing objects, validation, schema migrations, saving; command-based undo / redo. | no |
| `prefs.js` | Magnet, stay-in-drawing-mode, lock, hide, last tool per group, saved styles. | no |
| `layer.js` | Rendering (series primitive), axis labels, culling, hit testing. | canvas |
| `controller.js` | Interaction: placing, previewing, selecting, dragging, reshaping, eraser, snapping. | yes |
| `toolbar.js` | Vertical toolbar, group menus, symbol search, remove menu with confirmation. | yes |
| `context-toolbar.js` | Floating bar for the selected drawing (color, width, style, fill, extend...). | yes |
| `index.js` | `addDrawings(...)`: wiring, OHLC readout, text editor, keyboard shortcuts. | yes |
| `settings-panel.js`, `object-tree.js`, `favorites-bar.js`, `shortcuts-dialog.js` | Drawing settings tabs, Object Tree, favorites bar, shortcut editor. | yes |
| `manage.js` | Layer order, groups, per-timeframe visibility, shortcut conflicts, style presets, UTC time text. | no |
| `learning.js` | Tool guides, placement hints and the Review my analysis rules. | no |
| `learning-ui.js` | Guide card, hint line, review panel. | yes |

**A tool is one object** in the registry (id, name, group, icon, anchors, default style and
settings, `draw`, `hit`, optional `handles`, `axis`, `guide`). Adding a tool never changes the
controller or the renderer.

**Coordinates.** An anchor is `{ t, p }`: simulated time in seconds and price. To draw, `t` becomes
a logical bar position using the candle times of the chart on screen (a candle time maps to its
bar, a time between candles to the fraction between them, a time before the first or after the
last candle extends by the timeframe length, which is how you draw into the empty future space),
then the chart turns that into pixels. Price goes through the series' converter. Measurements
(price change, %, ticks, bars, duration, volume) are computed from anchors, never from pixels.

**Renko and Line Break** have an axis that counts bricks, not time, so a time-anchored drawing
can't be placed honestly there. Drawings are hidden (not changed, not deleted) on those types,
with a note, and reappear on any other type.

**Scope.** Each drawing carries user (`local` for now), workspace, market id, market instance (the
market's seed commitment) and symbol. Drawings only show for the exact scope they were made in, so
they never appear on another instrument, and a regenerated practice market (new seed) starts with
a clean chart while the old drawings stay stored under the old instance.

**Undo / redo** is command based. A command stores each touched drawing before and after, so a
whole drag is one step, a bulk delete is one step, and undo can only ever touch drawings.

## Stages

| Stage | PR | Contents | Status |
|---|---|---|---|
| 1 + 2 | Engine and essential tools | Registry, coordinate layer, rendering, interaction, selection and hit testing, vertical toolbar, persistence, undo / redo. Tools: crosshair, dot, arrow, eraser cursors; trend line, ray, extended line, arrow, horizontal line and ray, vertical line, cross line, parallel channel; rectangle; text; 16 basic symbols; ruler; zoom-to-area. Also (pulled forward because the engine needed them): weak / strong magnet with snap feedback, stay in drawing mode, lock all, hide all, remove menu with confirmation, context toolbar, saved default style per tool, keyboard shortcuts, OHLC crosshair readout. | merged (PR 11) |
| 3 | Fibonacci and trade planning | Fib retracement and trend-based Fib extension (add / remove / edit / hide / recolor levels, reverse, level and price labels, percentages, shading, extend, log calculation, built-in and saved presets). Price range, date range, date and price range; Enter keeps a ruler as a date and price range. Long and Short position planners: drag entry, stop, target and the right edge; size from % risk, an amount or a fixed quantity, rounded down to the instrument's quantity step; estimated loss and profit including commission and spread; margin; warnings for invalid stop / target, a size that rounds to zero, insufficient practice money and risk above your practice limit. Instruments now carry a trading spec (`market/instruments.py` `TradingSpec`: multiplier, tick value, quantity step, minimum, commission, margin, currency), served in `/v1/markets/{id}/instruments`. The practice balance is typed into the planner until accounts exist. | merged (PR 12) |
| 4 | Advanced analysis tools | Market structure labels (HH, HL, LH, LL, BOS, CHoCH, MSS, EQH, EQL, BSL, SSL...), FVG / order block / supply-demand / liquidity zones (manual, clearly marked as your annotation), chart patterns (H&S, double / triple tops and bottoms, triangles, wedges, flags, ABCD), more shapes (rotated rectangle, circle, ellipse, triangle, polygon, polyline, path, arc, curve), brush, highlighter, extended symbol library and annotation types (note, callout, price label, flag, screen-anchored note). Built: 13 structure labels; 5 zones, where a first click on the middle candle of a closed three-candle gap fills in the FVG for you (Alt/Option skips that); 14 patterns with ABCD ratios; 10 shapes (rectangle included), polygon / polyline / path finished with Enter or a double-click; brush and highlighter (pointer samples simplified with Ramer-Douglas-Peucker, drawn smoothed); 8 note types including a note pinned to the screen; 15 more symbols, including hollow dashed trade plan badges (BUY, SELL, ENTRY, EXIT, STOP, TARGET) that can never look like a fill. | merged (PR 14) |
| 5 | Drawing management | Full settings dialog (style, exact coordinates, per-timeframe visibility, tool settings), Object Tree (rename, show / hide, lock, group, reorder layers), favorites toolbar, configurable shortcuts and a searchable shortcut list, style presets. Built: the settings panel has Settings / Style / Coordinates (exact UTC time and price of each point) / Visibility (per timeframe) tabs, a name and named style presets per tool; the Object Tree (toolbar button) lists every drawing on the chart, top layer first, including ones hidden on this timeframe, and can select, rename, hide, lock, delete, group (a group selects and moves together) and reorder (front, forward, backward, back); a star in each toolbar menu puts a tool on the favorites bar; `?` opens the shortcut list, where any tool's Alt shortcut can be changed, removed or reset, with conflict and reserved-key checks. | merged (PR 15) |
| 6 | Learning Assist | On / off preference, first-use guidance per tool (texts already written in the tool `guide` fields), guided placement, educational risk assistant, rule-based "Review My Analysis" that only reads candles already on your chart. |Built: Learning Assist is on by default (toolbar graduation-cap menu turns it off). The first time you pick a tool, a guide card says what it is, why traders use it, how to place it and a common mistake (every tool has one); clicks pass through the card. While placing, a hint line says what each click is for. The Long / Short settings show the break-even win rate for the plan's reward to risk. "Review my analysis" checks your drawings against closed candles only: touches on trend lines and levels, lines that price has closed through, Fibonacci ends away from swing points, positions whose target is closer than the stop or whose stop is inside normal noise, HH / HL / LH / LL labels that contradict the previous swing, filled fair value gaps, crowded charts. | this PR (with stage 7) |
| 7 | Extended tools and validation | Fibonacci channel and time zones, regression trend, Gann box and fan (with an explicit price-per-bar scale so zooming never changes them), touch and tablet refinement, accessibility pass, performance tests with very large workspaces. |Built: Fib channel, Fib time zones, regression trend (closed candles only, with R² and a standard deviation band), Gann box, Gann fan (the 1x1 line is your second click, stored in time and price). Touch: bigger handles and toolbar targets on coarse pointers, menu arrows always visible. Keyboard: arrow keys move the selection by a bar / a tick (Shift: 10), selections are announced to screen readers. Performance: tests with 5,000 saved drawings and 1,000 mixed drawings; numbers in REPORT.md. | this PR (with stage 6) |

## Blocked until other Soba features exist

| Feature | Waits for | What happens until then |
|---|---|---|
| "Prepare Order" from a Long / Short position | the order ticket (Phase 3) | Position tools are planning only. |
| Margin, leverage, insufficient-equity warnings against your real (simulated) account | accounts and the ledger (Phase 3) | The planner checks against a practice balance you type in, labelled as such. |
| Saving drawings on the server, logout / login restore, per-user access control | accounts (Phase 3) | Saved in this browser (`soba.drawings.v1`). The format already has user and workspace fields, so moving it server-side won't change it. |
| Executed trade markers | order execution | Nothing to show yet. Your Buy / Sell symbols will always look different from real (simulated) fills. |
| Anchored VWAP from a drawing anchor | an Anchored VWAP indicator | |


The final engineering report (what was built, how it's tested, performance, limits) is in
[REPORT.md](REPORT.md).
