# Stage 8: Performance Analytics & Trading Intelligence — plan

This is the plan that was followed. The method (every formula and rule) is in
[METHOD.md](METHOD.md); what was built, tested and measured is in [REPORT.md](REPORT.md).

## What already existed (and is reused, not re-implemented)

| Need | Source of truth reused |
| --- | --- |
| Trade money (gross, commission, financing, net) | Broker `trades` / `executions` / `ledger` rows, read through `journal/facts.py` (`summary`, `details`) |
| "One completed trade" | The journal's unit: one entry per **closed position** (`UNIQUE position_id`), so partial closes and adds are one trade |
| Planned risk and R | `facts.py`: risk from the original stop at entry; R = net / planned risk, else unavailable |
| Process checks (stop at entry, risk within limit, stop widened, exit by plan, rule warnings...) | `journal/assess.py` `objective_checks` and `RUBRIC` |
| Account balance, equity, margin, exposure | `Broker.metrics()` and the account summary |
| Market conditions | `market/summary.py` `conditions()` (same thresholds as Market Watch) |
| Practice dates | The journal's time zone preference (`prefs.timezone`) |

Broker `stats.py` counts *slices* (each partial close). Analytics deliberately uses the journal's
closed-position unit everywhere, and its totals reconcile with the ledger to the cent.

## Stages

| Stage | Scope | Where |
| --- | --- | --- |
| 8.1 | Data layer: canonical trade rows, one cached dataset per user, filters | `analytics/dataset.py`, `filters.py` |
| 8.2 | Metric library (pure functions) + definitions catalogue | `analytics/metrics.py`, `definitions.py`, `common.py` |
| 8.3 | Equity history: recorder going forward (events + 15 s samples while holding), compaction; drawdown, returns | `analytics/equity.py`, store schema v5 |
| 8.4 | Views: overview, performance, risk, strategy, market, behavior, learning, calendar, drill-down, comparison, simulation | `analytics/service.py` |
| 8.5 | Deterministic insights engine, reports (JSON/CSV/Markdown/HTML/print-to-PDF) | `analytics/insights.py`, `report.py`, `api/analytics.py` |
| 8.6 | UI: sidebar icon under the Journal, compact panel, full workspace, charts, drill-down drawer, customization | `static/analytics/` |
| 8.7 | Validation: unit, integration, API, JS, browser E2E, accessibility, benchmarks, report | `tests/`, `docs/analytics/REPORT.md` |

## Decisions

- **No fabricated history.** Equity observations did not exist before this stage. They are
  recorded from now on. Before the first observation, charts show the balance curve (rebuilt
  exactly from the ledger) and say why. Period start and reset end points are exact.
- **Scope vs. trade filters.** Account, period and dates select a whole account history; trade
  filters (instrument, setup, tag, ...) select a subset. Equity, balance and drawdown always cover
  the whole scope, and every response says `subset: true` when trade filters are active.
- **Resets** start a new practice period. Earlier periods are kept. Returns across periods are
  chained (time-weighted), so a reset never erases a drawdown.
- **No deposits/withdrawals** exist in SOBA; ledger adjustments are treated as cash flows.
- **No annualisation** of risk-adjusted ratios: the frequency is stated instead.
- **Behaviour is described, never diagnosed.** Tag outcomes are correlations; system patterns are
  phrased as questions; emotions are optional, private, can be turned off, and leave reports
  unless explicitly selected.
- **No AI.** Insights are fixed rules with thresholds, sample size, coverage and limitations.
- **Strategy Tester comparison** is reported as unavailable: the Strategy Tester (indicators stage
  6) has not been built.
- **Read-only.** Analytics never writes broker or journal records (tested).
