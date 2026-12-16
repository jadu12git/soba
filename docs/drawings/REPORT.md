# Drawing tools: final engineering report

Soba's drawing toolbar is finished as specified in [PLAN.md](PLAN.md). This report sums up what
was built, the decisions behind it, how it is tested, how fast it is, and what is still waiting
for other parts of Soba.

## What was built

Seven stages, merged as PRs 11 (stages 1 and 2), 12, 14, 15 and the stage 6 + 7 PR.

| Toolbar group | Tools |
|---|---|
| Cursors (4) | Crosshair, dot, arrow, eraser |
| Lines (10) | Trend line, ray, extended line, arrow, horizontal line and ray, vertical line, cross line, parallel channel, regression trend |
| Fibonacci and Gann (6) | Fib retracement, trend-based Fib extension, Fib channel, Fib time zones, Gann box, Gann fan |
| Market structure (18) | HH, HL, LH, LL, swing high / low, BOS, CHoCH, MSS, EQH, EQL, BSL, SSL; fair value gap (with one-click assist), order block, supply, demand and liquidity zones |
| Patterns (14) | Head and shoulders and inverse, double and triple tops and bottoms, triangle, ascending and descending triangle, rising and falling wedge, bull and bear flag, ABCD |
| Positions and ranges (5) | Long and Short position planners, price range, date range, date and price range |
| Shapes (12) | Rectangle, rotated rectangle, circle, ellipse, triangle, polygon, polyline, path, arc, curve, brush, highlighter |
| Text and notes (9) | Text, note, callout, comment, price label, price note, flag, arrow marker, note pinned to the screen |
| Symbols (1 tool, 31 symbols) | Direction, analysis, shapes, trade plan badges (hollow and dashed, never confused with fills), learning |
| Measure, Zoom | Ruler (Shift + drag too, Enter keeps it), zoom to area |

That is 81 tools. Around them:

- **Drawing behaviour**:
  - magnet (off / weak / strong), which also snaps to other drawings' points;
  - stay in drawing mode, lock all, hide all, remove with confirmation;
  - undo / redo for every change;
  - duplicate.
- **Context toolbar** on the selection: color, width, style, fill, extend, stats, text, lock, duplicate, delete, "use this style for new drawings", settings, "about this tool".
- **Settings panel**: the tool's own options, Style (with named presets), Coordinates (exact UTC time and price per point), Visibility (per timeframe), and a name.
- **Object Tree**: select, rename, hide, lock, delete, group (a group selects and moves together), and reorder layers.
- **Favorites bar** and a **keyboard shortcut editor** (`?`) with conflict and reserved-key checks.
- **Learning Assist**:
  - a guide card the first time you pick each tool;
  - a hint line while you place it;
  - the break-even win rate in position plans;
  - **Review my analysis**, rule-based and reading closed candles only.
- **Touch and keyboard**:
  - larger targets on touch screens;
  - arrow keys move the selection by one bar or one tick (Shift: 10);
  - selections announced to screen readers;
  - every panel can be used with the keyboard.

## Key decisions

- **Anchors are simulated time and price, never pixels.** One drawing shows correctly on every timeframe, survives zoom, scroll, resize and reload, and moves by whole bars, so points stay on candles. The pinned screen note is the one deliberate exception, and it says so.
- **One canvas.** Drawings are a Lightweight Charts series primitive, so they repaint in the same frame as the candles. There is no second chart and no timer.
- **A tool is one object in a registry.** The controller, renderer, toolbars and panels only use the tool fields: `anchors`, `draw`, `hit`, `handles`, `fields`, `assist`, `moveBy` and so on. Adding the last 63 tools needed only small, generic additions to the controller: variable point counts, freehand drawing, assists and `moveBy`.
- **Pure logic is kept apart from the DOM.** Coordinates, geometry, Fibonacci and risk maths, layer order, shortcuts and the review rules have no DOM, so Node tests them directly.
- **Nothing looks ahead.** Measurements, the FVG assist, the regression trend and the review only use candles already on the chart, and the assist, the regression and the review leave out the candle still forming. Tests check this.
- **Nothing trades.** Position tools plan against a practice balance. Trade plan badges are marks only. Drawings never subscribe to data, change prices or send orders.
- **Gann angles don't depend on zoom.** The fan's 1x1 line is your second click, stored in time and price, so its price-per-bar scale is fixed.

## Testing

- **JavaScript (node --test):** 92 drawing tests in five files (`backend/tests/js/drawings*.test.mjs`), 241 front-end tests in total. They cover:
  - coordinates and interpolation between bars;
  - every geometry helper;
  - storage validation and migration, and undo / redo;
  - preferences;
  - Fibonacci and position maths;
  - FVG detection and its no-forming-candle rule;
  - pattern ratios;
  - path simplification, curves and arcs;
  - layer order, timeframe visibility, shortcuts, UTC parsing;
  - every review rule, regression and Gann maths;
  - that every tool draws and hit-tests both while being placed and when complete.
- **Python:** the stage 3 trading spec is covered in `tests/test_api.py`. No other stage touched Python.
- **In the browser (Chromium):** every stage was checked by placing each tool, reshaping, undoing, reloading, and switching timeframe and chart type.

## Performance

Measured on the development container (no GPU).

| Case | Result |
|---|---|
| Loading and validating 5,000 saved drawings | 15 ms |
| Drawing 1,000 mixed drawings (all 77 drawing tools, no canvas) | 7 to 18 ms |
| Hit-testing 1,000 mixed drawings | 3 ms |
| Review of 300 drawings against 5,000 candles | 33 ms |
| Real page, 1,001 drawings, dragging the chart | no long tasks (over 50 ms); frames at the display rate |

The two performance tests in `drawings-stage6-7.test.mjs` assert generous limits, so a large slowdown fails CI.

## Still waiting on other parts of Soba

| Feature | Waits for |
|---|---|
| "Prepare order" from a position plan, margin against a real (simulated) account | the order ticket and accounts (Phase 3) |
| Drawings saved on the server, restored after logging in on another device | accounts (Phase 3). The saved format already has user and workspace fields. |
| Executed trade markers | order execution |
| Anchored VWAP from a drawing point | an Anchored VWAP indicator |
| Log / percent price scale | a chart option. Drawings already convert through the series, so they will follow it. |

## Known limits

- Drawings hide on Renko and Line Break, whose axis counts bricks, not time.
- A circle's radius is measured in pixels (so it stays round), which means it doesn't scale with zoom the way the other shapes do.
- Saved in this browser only, up to 5,000 drawings, until accounts exist.
