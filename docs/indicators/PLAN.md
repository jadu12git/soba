# Indicators, Metrics & Strategies: implementation plan

This is the plan for building Soba's indicator library, market metrics, strategies and Strategy
Tester. It is built in **stages, one pull request per stage**, so each step can be reviewed,
merged and tried before the next one starts. Every stage keeps the rules Soba already has:

* The simulated market engine is the only source of prices and volume. Indicators, metrics and
  strategies only **read** candles the page already receives. They never open their own market
  subscription, never generate prices or volume, and never touch the simulation.
* Nothing may use information from the future. A value that can still change (the forming
  candle, a swing point that is not confirmed yet) is shown as **provisional** and is never
  treated as confirmed.
* Everything is labelled simulated. Strategies are educational templates, not advice, and results
  in simulated markets say nothing about real markets.

## What exists today (inspected before starting)

| Area | Where | Notes |
|---|---|---|
| Charting | Lightweight Charts **5.4.0** (unpkg script in `static/demo.html`) | v5 has native panes (`addSeries(..., paneIndex)`), one shared time axis and crosshair across panes, draggable pane separators, `createSeriesMarkers`. |
| Chart page | `static/demo.html` + one ES module per feature in `static/` | Plain JS modules, no build step. Tests run in Node (`node --test backend/tests/js/`). |
| Chart types | `chart-types.js`, `chart-series.js`, `chart-type-picker.js` | "time" types (one point per candle) and "price" types (Renko, Line Break on their own evenly spaced axis). |
| Market data | `market/engine.py` (ticks), `market/candles.py` (all timeframes folded from one tick stream), WS channels `candles`, `quotes`, `orderflow` | Candles carry OHLC, volume `v` and tick count `n`; since stage 2b also buy volume `bv`. |
| Timeframes | 1m, 5m, 15m, 30m, 1h, 4h, 1d | |
| Trading, accounts, drawings, leaderboard | **not built yet** (roadmap Phase 3 and later) | So trading-performance metrics and "applied to my account" features have no data to read yet. See "Blocked" below. |
| Persistence | browser `localStorage` (timeframe and chart type pickers) | No server-side user storage until accounts exist. |

## Architecture

All indicator code lives in `backend/src/soba/static/indicators/`, one file per responsibility:

| File | Job | Has DOM? |
|---|---|---|
| `math.js` | Streaming building blocks (SMA, EMA, Wilder RMA, WMA, rolling stdev, price sources). Each has `push(x)` (commit a closed candle) and `peek(x)` (what the value would be if this candle closed now, without changing anything). | no |
| `registry.js` | Categories, the indicator definition format, validation of definitions and of user parameters, search. | no |
| `trend.js`, `momentum.js`, `volatility.js`, ... | Indicator definitions, one file per category. | no |
| `swings.js` | Swing points with their confirmation time, and the BOS / CHoCH / MSS structure tracker shared by the stage 3 indicators. | no |
| `structure.js`, `levels.js`, `patterns.js`, `profile.js` | Stage 3 definitions. They return shapes from `objects(forming)` as well as (or instead of) one value per candle. | no |
| `objects-layer.js` | Draws those shapes on the price pane (a Lightweight Charts series primitive). | yes |
| `engine.js` | Candle store (duplicate / stale / out-of-order protection) and one "run" per applied indicator: history once, then O(1) per live update. | no |
| `state.js` | Applied instances, panes, favorites, recents, saved in the browser under a versioned key, with every field re-validated on load. | no |
| `renderer.js` | Draws instances on the existing chart: overlays on the price pane, other indicators in extra panes of the **same** chart, legends with controls. | yes |
| `library-panel.js` | The searchable Indicators library dialog. | yes |
| `settings-dialog.js` | Inputs / Style / Visibility tabs for one instance. | yes |
| `index.js` | Wires it all to the page (`addIndicators(...)`). | yes |

Later stages add `metrics/`, `strategies/` and a Python backtesting package
(`soba/analysis/`) because backtests and stress tests must run on the server (they need to create
fresh, isolated synthetic markets, which the browser must never be able to do).

**Incremental by construction.** Each indicator is a small object with `push` and `peek`. History
is computed by calling `push` once per closed candle; a live closed candle is one more `push`; the
forming candle is a `peek`. So historical and live values are the same code path, and a test
checks they are identical.

**Panes are panes of the one chart**, not separate charts, so the time axis, zoom, scroll and
crosshair are shared by construction and cannot drift.

## Stages

| Stage | PR | Contents | Status |
|---|---|---|---|
| 1 | Core infrastructure | Registry, library dialog (search, categories, favorites, recents, applied, docs), instances (many per indicator), overlay + separate panes (resize, collapse, reorder, remove, move between panes), legends with value, settings dialog (inputs, style, timeframe visibility, reset, validation), persistence. First indicators to prove both modes: SMA, EMA, WMA, Bollinger Bands, RSI, MACD. | merged (PR 9) |
| 2a | Standard indicators | All remaining trend, momentum and volatility indicators, and the volume indicators that need only OHLCV (Volume, Volume MA, VWAP, OBV, A/D, CMF, Volume Oscillator, PVT, Relative Volume). Drawing support for dots, lines shifted ahead/behind (Ichimoku), shaded fills between lines, and lines with breaks. 47 indicators in total. | PR 10 |
| 2b | Order flow on candles + multi-timeframe | **Engine extension:** every candle now carries `bv`, its simulated buy volume (the sum of its ticks' `buy_volume`; prices and ticks unchanged, older clients ignore the field). Volume Delta and Cumulative Volume Delta. Multi-timeframe: any indicator (except session/shift based ones) can be calculated on a higher timeframe through one extra candle subscription per timeframe on the same WebSocket; a chart candle shows only the last higher-timeframe value that had closed by its own close, and the live value is optional and marked provisional. | same PR as 2a (PR 10) |
| 3 | Advanced analysis | Swings with confirmation time, HH/HL/LH/LL, BOS, CHoCH/MSS, FVG, order blocks, liquidity sweeps, equal highs/lows, premium/discount, supply/demand, previous period highs/lows, auto S/R, pivots, auto Fibonacci, 21 candlestick patterns, volume profile (from the real simulated order flow), anchored VWAP. 13 indicators, 62 in total. Each subjective concept has one explicit, configurable rule, written in [STRUCTURE.md](STRUCTURE.md). Shapes (boxes, levels, labels) are drawn by `objects-layer.js`. | PR 12 |
| 4 | Metrics | Market metrics (returns, volatility with a defined simulated-time annualisation, z-score, correlation between instruments, spread, pressure...). Trading-performance metrics as a pure library tested on fixtures, wired to real trade history once trading exists. | |
| 5 | Strategies | Strategy registry, versioned JSON strategy format (no user code is ever executed), the 11 built-in templates, chart markers for hypothetical trades, clearly separate from real trades. | |
| 6 | Strategy Tester | Server-side event-driven backtester: signals at candle close fill at the **next** tick's bid/ask plus slippage, commission, margin; stop and target in the same candle resolved with tick data. Reports, trade list linked to the chart, equity and drawdown curves. | |
| 7 | Stress testing + builder | Many independent synthetic markets per regime (fresh seeds, isolated from live markets), distribution of results with confidence intervals, cost and parameter sensitivity with separate optimise/evaluate seeds. Condition builder (AND/OR/NOT, crosses, between...) on the same JSON format. | |
| 8 | Validation | Accessibility pass, performance (web worker for heavy indicators), end-to-end checks. | |

## Blocked or deferred, with the exact reason

* **Trading performance metrics, "doesn't affect my account/positions/leaderboard" checks,
  automated strategy trading:** Soba has no orders, accounts, positions or leaderboard yet
  (roadmap Phase 3/5). The metric formulas will be built and tested on fixtures in Stage 4, and
  connected when the account ledger exists.
* **Server-side saving of indicator layouts and templates:** needs user accounts (Phase 3). Until
  then they are saved in the browser, like the chart type and timeframe pickers.
* **Drawing tools:** built separately (`static/drawings/`); indicators do not depend on them.
  Click-to-anchor VWAP needs a drawing tool, so Stage 3's anchored VWAP uses rule-based anchors
  (latest swing, highest/lowest of N candles, N candles ago).
* **Session highs/lows by exchange session (Asia/London/New York):** Soba's markets trade 24/7 on
  a simulated clock with no exchange sessions, so "sessions" are fixed slices of simulated UTC
  (1h, 4h, 1d, 1w), the same as the VWAP anchors and TPO.
* **Bid-ask spread history as a metric:** the quote channel only sends the current quote; Stage 4
  will add it from candles or a small spread aggregate on the server.
