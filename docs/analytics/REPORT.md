# Stage 8: Performance Analytics — engineering report

Status: implemented and verified on branch `claude/project-thread-jij37l` (2026-12-18).
Plan: [PLAN.md](PLAN.md). Every formula and rule: [METHOD.md](METHOD.md).

## 1. Summary

- **Right sidebar**: a third icon (chart) under Market Watch and the Journal opens a compact
  **Performance** panel: live balance, equity, unrealized P&L and return (from the trading
  connection), net realized P&L, trades, win rate (with 95% range), profit factor, max drawdown,
  average R, review rate, a small equity curve, risk now (loss if every stop fills, positions
  without a stop, margin in use), the focus observation, up to two observations, your objective,
  and a period picker (Today, 7 days, 30 days, All). Shortcut Alt+P. Switching modules reuses the
  same sidebar container; the chart is never re-created.
- **Full workspace** ("Open full analytics"): Overview, Trading performance, Risk, Strategy,
  Market, Behavioral, Learning progress, Reports. It sits over the page: prices, orders and
  positions keep running (verified in the browser). One global filter bar (period presets or
  custom dates, practice vs simulated dates, account scope, instrument, direction, outcome, asset
  class, setup, strategy, holding time, exit, review, mistake/positive tag, market condition,
  emotion, session), removable filter chips, saved filters, and a "subset" warning whenever trade
  filters are active.
- **Drill-down everywhere**: bars, histogram buckets, R buckets, matrix cells, tags, rule checks,
  calendar days, drawdown periods and chart points open a drawer listing the exact trades (with
  their own totals); a row opens that trade in the journal on top.
- **Charts** (own SVG, no library): equity + balance with period/reset/peak markers, cumulative
  realized P&L (net, gross, costs), underwater drawdown, R distribution and cumulative R, risk vs
  result and MFE/MAE scatter, period bars, distribution, weekday x hour heat map, process trend.
  Zoom, pan, crosshair tooltip, keyboard control, and a **Table** button with the same numbers.
- **Insights**: 14 deterministic rules (no AI), each with sample, coverage, limitations and the
  trades behind it; one focus.
- **Reports**: HTML, print / Save as PDF, CSV (a titled table per section), JSON, Markdown. Private
  sections (emotions, written reflections) only when ticked for that report.
- **Learning Assist**: (?) on every metric (what / how / why / limits from the server catalogue),
  plus explanations (win rate vs expectancy, process vs outcome, uncertainty) when Learning Assist
  is on.
- **Customization**: Beginner/Advanced layouts (same numbers, more cards in Advanced), hide cards,
  reorder sections, default period and date basis, emotion analytics on/off. Saved on the server.
- **Educational outcome simulation** (Risk section): block bootstrap of your own R-multiples,
  clearly hypothetical.

## 2. Files

Backend (`backend/src/soba/`):

| File | Role |
| --- | --- |
| `analytics/dataset.py` | Canonical trade rows (one per closed position) from broker + journal records, batched queries, per-user cache keyed by a fingerprint of every input |
| `analytics/filters.py` | The one filter model (scope vs trade filters), presets, validation (422) |
| `analytics/metrics.py` | Pure statistics: trade stats, Wilson interval, percentiles, R buckets, return index, drawdown, risk-adjusted, concentration, block bootstrap |
| `analytics/common.py` | Formatting and the single group-statistics function |
| `analytics/equity.py` | Equity recorder (events + 15 s samples while holding), market-condition capture at the opening fill, compaction |
| `analytics/definitions.py` | Metric catalogue `analytics-1.0` |
| `analytics/service.py` | All views; history cache |
| `analytics/insights.py` | Rule-based insights |
| `analytics/report.py` | Report build and JSON/CSV/Markdown/HTML renderers |
| `api/analytics.py` | `/v1/analytics` routes |
| `broker/store.py` | Schema v5 (3 new tables) |
| `main.py` | Wiring: recorder listeners, router |

Frontend (`backend/src/soba/static/analytics/`): `index.js` (sidebar registration, Alt+P, account
events), `panel.js`, `workspace.js`, `drill.js`, `charts.js`, `explain.js`, `api.js`, `model.js`
(pure, tested), `styles.js`. `demo.html` adds it after the journal.

Tests: `tests/test_analytics_metrics.py` (14), `tests/test_analytics.py` (18),
`tests/test_analytics_api.py` (2), `tests/js/analytics.test.mjs` (16), `tests/bench_analytics.py`
(benchmark, not collected).

## 3. Schema (store v5; adds tables only)

- `analytics_equity(account_id, period_id, wall_t, sim_t, balance, equity, unrealized,
  used_margin, exposure, long_exposure, short_exposure, open_positions, working_orders, event_seq,
  source 'event'|'sample', PK(account_id, wall_t, source))` + index on (account_id, period_id, wall_t).
- `analytics_conditions(position_id PK, account_id, symbol, sim_t, method, data)`.
- `analytics_prefs(user_id PK, data, updated_at)`.

## 4. API

All `GET /v1/analytics/{view}` take the filter query (`account_id, period, preset, from, to,
basis, symbol, asset_class, direction, setup_id, strategy, session_id, duration, outcome,
exit_reason, review, mistake, positive, condition, emotion`) and return `meta` (version,
computed_at, scope, period, basis, subset + note, trades in scope / after filters, unit,
simulated notice, filters).

| Route | Returns |
| --- | --- |
| `summary` | sidebar essentials, live account, curve, drawdown, 2 insights, focus, objective |
| `overview` | stats, live, account return (TWR), history summary, periods, cash flows, recovery factor |
| `performance` | stats, cumulative P&L, day/week/month, distribution, costs, concentration, risk-adjusted |
| `equity` | equity/balance points, realized series, return index, markers, drawdowns |
| `risk` | live risk, planned risk, sizing, stops, exposure, margin history, R, MFE/MAE, violations |
| `strategy`, `market` | grouped statistics, conditions, time groups, heat maps, robustness, tester status |
| `behavior` | tags, rule checks, questions, process, process/outcome matrix, emotions |
| `learning` (`mode`=trades20/days30/periods/custom) | comparison, objectives, sessions, trend |
| `compare`, `insights`, `calendar` (`month`) | as named |
| `trades` (`r_bucket, group, cell, day, tag, check, t_from, t_to, ids, sort, dir, offset, limit`) | drill-down list + its stats |
| `GET /definitions`, `GET/PATCH /prefs`, `POST /simulate`, `GET /report?format=json|csv|md|html&sections=` | |

Errors: 401 without a token, 404 for another user's account, 422 `invalid_filter`.

## 5. Verification

- **Python**: full suite **403 passed** (34 of them analytics). ruff check + format clean, mypy
  strict clean.
- **JavaScript**: `node --test backend/tests/js/*.test.mjs` **326 passed** (16 analytics).
- **Required scenarios covered by tests**: reconciliation with the ledger to the cent; partial
  closes and adds = one trade; equity observations, duplicate events ignored, sampling and
  compaction keeps extremes; balance vs equity drawdown by hand; high win rate with negative
  expectancy insight; profit with violations; learning comparison + objective baseline; new
  account / one trade; reset keeps history and chains returns; setups, drill-down, R buckets and
  subset labelling; simulated vs practice durations; another user gets 404; analytics never
  modifies records; filter validation; cache invalidation; overlapping mistakes not double
  counted; prefs; REST contract; no future sim times, no "seed"/"regime" in any response.
- **Browser end-to-end** (Chromium, real server, real market; 39 of 39 checks): sidebar order
  Market Watch → Journal → Analytics; switching keeps the same chart object and canvas; empty
  state; panel refreshes itself after trades close; panel net = broker trades net; trade count =
  journal entries; live balance = broker; full workspace opens in ~120 ms; prices keep moving and
  the open position stays open while it's open; all 8 sections render (40-80 ms each with a few
  trades); R-bucket drill-down → journal trade → back; direction filter labels a subset and the
  chip removes it; Advanced shows 15 cards vs 7; (?) dialog; report privacy defaults; CSV
  download; chart keyboard zoom/pan; Esc closes; Alt+P toggles; **axe-core: 0 WCAG 2 A/AA
  violations** on the panel and on 6 workspace sections; reset keeps history (2 periods) and the
  new period starts empty; phone width (390 px) has no sideways scroll; no page errors.
  Screenshots: `/mnt/project-files/soba/analytics/`.

## 6. Benchmarks (measured)

`python -m tests.bench_analytics 100 1000 10000` (in-memory SQLite, one account, ~60% reviewed
with tags, this cloud container, Python 3.13). "First" = view computed with an empty history
cache (dataset already loaded); "repeated" = best of 3 with caches warm. "Cold" = rebuilding the
whole trade dataset (after any trade or journal change).

| | 100 trades | 1,000 trades | 10,000 trades |
| --- | ---: | ---: | ---: |
| Dataset rebuild + overview (cold) | 27 ms | 290 ms | 3,764 ms |
| summary (first / repeated) | 4.4 / 1.1 ms | 44 / 10 ms | 876 / 144 ms |
| overview | 3.4 / 0.5 ms | 39 / 4.9 ms | 784 / 84 ms |
| performance | 4.0 / 1.2 ms | 46 / 12 ms | 909 / 193 ms |
| equity | 2.8 / 0.1 ms | 35 / 0.9 ms | 720 / 16 ms |
| risk | 5.6 / 2.5 ms | 73 / 23 ms | 1,132 / 355 ms |
| strategy | 1.4 ms | 12 ms | 195 ms |
| market | 2.9 ms | 28 ms | 442 ms |
| behavior | 1.3 ms | 13 ms | 236 ms |
| learning / insights / calendar | <1 ms | 2-7 ms | 30-110 ms |
| drill-down page | 0.5 ms | 2.4 ms | 39 ms |
| report, all sections (JSON/CSV/HTML) | 11 ms | 100 ms | 1.6-1.7 s |
| educational simulation (500 x 100 trades x 2 risk levels) | 23 ms | 25 ms | 47 ms |

Scaling is roughly linear. At 10,000 trades the first load after a change takes ~4 s; later views
take 0.1-1 s. The UI downsamples charts (at most ~1.5 points per pixel) and pages drill-downs (50).

## 7. Known limitations and blockers

- **Equity history starts with this stage.** Earlier periods have exact start/end points and the
  exact balance curve, but no intraperiod equity (open P&L) before the recorder existed. Nothing
  is back-filled.
- **Market conditions** are captured from now on; older trades are "unclassified".
- **Strategy Tester comparison** is not possible yet: there is no Strategy Tester (indicators stage
  6). The section says so.
- **No deposits/withdrawals** exist in SOBA, so time-weighted vs money-weighted returns coincide
  apart from resets.
- **10,000+ trades**: the first load after a change takes several seconds (full dataset rebuild).
  An incremental dataset update is the natural next optimisation.
- Risk-adjusted ratios need 20+ practice days of returns; most practice accounts will show them as
  unavailable for a while (by design, with the reason).
- PDF is produced by the browser's print dialog from the HTML report (no server-side PDF library).

## 8. Next steps

Incremental dataset updates for very large histories; Strategy Tester comparison once the tester
exists; Stage 9 coach can consume `GET /v1/analytics/insights` and the `soba-analytics/1` JSON
report (no fake AI was added here, and no leaderboards).
