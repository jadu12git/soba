# Stage 10: Trading Challenges — engineering report

Status: implemented and verified on branch `claude/project-thread-970no7` (2026-12-26).
Plan and decisions: [PLAN.md](PLAN.md). Every formula: [METHOD.md](METHOD.md).

## 1. What was built

- **Sidebar**: a trophy icon directly under Trading Academy in the existing right rail (Alt+C). It
  shows suggestions when nothing runs and a live risk dashboard when a challenge does.
- **Workspace**: Discover (search and filters), My Challenges, Custom Challenges, History and
  Achievements. Every rule is shown, with an example, before you can start.
- **11 official challenges**: Order Execution Master, Risk Master, The Patient Trader, Capital
  Protector, The Consistent Trader, Trend Navigator, Range Survivor, Volatility Survival, Strategy
  Stress Test (4 scenarios), The $100K Evaluation, Two-Phase Evaluation.
- **Custom builder**: 8 steps, percent and dollar equivalents, errors on the step that holds the
  setting, and a threshold preview calculated by the real rule engine.
- **During an attempt**: account indicator above the chart, limits in the order ticket, permitted
  instruments in Market Watch, pause, speed, withdrawal, notifications you can choose.
- **Afterwards**: report with the exact reason, equity and threshold chart, read-only replay,
  timeline, written review, comparison of attempts, lessons that match what happened.

## 2. Architecture

| Part | Where | Notes |
|---|---|---|
| Definitions | `challenges/schema.py`, `content/*.json` | Typed, versioned, fingerprinted. Unknown settings are rejected |
| Rule engine | `rules.py` (pure), `guard.py` | Called by the broker under its lock, in its transaction |
| Objectives | `objectives.py` | Pure functions of recorded evidence |
| Life cycle | `lifecycle.py`, `service.py` | Explicit state machine; one outcome per attempt |
| Markets | `markets.py` | One private instance of the normal engine per phase |
| Storage | `repo.py`, `state.py` | Phase state saved with every batch of prices |
| Report and score | `report.py`, `scoring.py` | Built once from records, then stored |
| Builder | `custom.py` | Compiles to the same definition model |
| Interface | `static/challenges/` | 15 modules; no rule is decided in the browser |

**Account isolation.** Each phase has its own broker account. It can't be reset, re-leveraged or
used on another market, and the practice account is never touched.

**Market isolation.** Each phase has its own market with a random id. Other users get "not found".

**Existing code changed**: the broker (guard hooks, `challenge` account type), the store (schema 7),
journal and analytics (scopes), Academy (XP, achievements, recommendations, one new lesson), and
on the page the order ticket, trading panel, Market Watch, market picker and `demo.html`.

## 3. Rules and calculations

21 rule types can be combined, in three groups:

- **Account**: daily loss, static drawdown, intraday trailing drawdown, end-of-day trailing
  drawdown, losing streak.
- **Order**: instruments, order types, order size, position size, number of positions, exposure,
  leverage, margin, risk per trade, open risk, stop required, reward to risk, trades per session,
  trading hours.
- **Position**: longest holding time, no overnight positions.

The daily, static, intraday trailing and end-of-day methods, event order, breach steps and forced
closing are in [METHOD.md](METHOD.md).

**High-water marks** and session references are saved in the same database transaction as the
prices that moved them. **Forced closing** uses the broker's normal fills and costs.

## 4. Database, API and live events

Schema 7 adds `challenge_attempts`, `challenge_phases`, `challenge_breaches`, `challenge_equity`,
`challenge_charts`, `challenge_reviews`, `challenge_templates`, `challenge_template_versions` and
`challenge_prefs`. A database made by the version on `main` (schema 6) was opened and upgraded.

REST routes are under `/v1/challenges` (catalog, attempts, phases, reports, statistics, compare,
builder, templates, preferences) and are listed in `/docs`. Trading uses the normal broker routes.

Live values arrive on the page's existing account channel as `challenge` on the account, and as
`challenge.*` events: ready, started, suspended, resumed, speed, session_started, session_ended,
session_reviewed, warning, threshold_raised, order_refused, order_flagged, breach, restricted,
unlocked, liquidation_started, liquidation_completed, objective, calculation, trading_complete,
phase_finished.

## 5. Security and recovery

- Every attempt route checks the owner. There is no route that sets a result, balance or score.
- Starting twice with the same key makes one attempt. XP is recorded once per challenge.
- Hidden conditions, seeds and later prices are not in any answer
  (`test_no_future_information_in_any_answer`).
- If a batch of prices can't be processed, none of it is saved, it is tried again, and meanwhile no
  new risk is accepted.
- After a server restart, markets are rebuilt and attempts continue at the saved simulated moment.
  Simulated time doesn't pass while the server is down. If the server's secret changed, the attempt
  is ended and explained instead of continuing on different prices.

## 6. Checks

| Check | Result |
|---|---|
| `pytest`, whole backend | 531 passed (77 for challenges) |
| `node --test`, interface helpers | 355 passed (21 for challenges) |
| `ruff check`, `ruff format --check`, `mypy` strict | clean |
| Academy content check | valid |
| Wheel build | builds, with all 11 challenges and the 15 interface modules |
| axe (WCAG 2.0 and 2.1, A and AA) | no violations on the challenge pages, sidebar, bar and start dialog |
| Phone (390 px) and tablet (820 px) | no page overflow on the five pages checked |

axe finds only part of all accessibility problems, and no screen reader was used by a person.

## 7. The 22 scenarios

"Browser" means a real Chromium page against a running server. "Test" names are in
`backend/tests/test_challenge_*.py`.

| # | Scenario | Evidence |
|---|---|---|
| 1 | Navigation, icon order, same chart | Browser: order in the rail; chart canvas is the same object after opening all five modules |
| 2 | Start a $100K account | Browser: refused until the box is ticked. `test_start_creates_attempt_account_and_market_together` |
| 3 | Static drawdown breach | `test_static_drawdown_breaches_exactly_at_the_threshold`; browser with a tight floor |
| 4 | Floating daily loss breach | Browser: failed at equity $97,986.30 against $98,000 with the trade open. `test_daily_loss_includes_floating_loss_and_uses_session_reference` |
| 5 | Intraday trailing ($104,000 peak, $101,000 threshold, $100,950 equity) | `test_intraday_trailing_scenario_from_the_spec`; a live trailing breach in the browser |
| 6 | End-of-day trailing | `test_eod_trailing_updates_only_at_the_boundary_but_is_enforced_all_day` |
| 7 | Trailing cap | `test_trailing_caps` |
| 8 | Several limits at once | `test_simultaneous_breaches_are_all_recorded_and_the_heaviest_decides`, `test_most_restrictive_compatible_floor_and_separate_measures`; closest limit shown in the browser |
| 9 | Stop loss against account limit | `test_stop_loss_fills_before_the_account_limit_is_checked`, `test_account_limit_comes_before_a_distant_stop` |
| 10 | Price gap | `test_price_gap_keeps_breach_and_liquidation_apart` |
| 11 | Profit target with open positions | `test_profit_target_needs_realized_profit_and_no_position` |
| 12 | Several phases | Browser: phase 1 passed, phase 2 has a new account and market. `test_two_phases_use_new_accounts_and_keep_the_first` |
| 13 | Custom challenge is enforced | Browser: built, saved, started, limits enforced. `test_custom_template_versions_and_attempts` |
| 14 | Invalid settings | Browser: the step is marked, Review explains the error. `test_rejected_configuration_lists_errors` |
| 15 | Starting again keeps the old attempt | Browser: attempt 2 starts at $100,000, both in History |
| 16 | Server restart | Browser: threshold and peak kept or higher, page recovers without a reload. `test_restart_continues_exactly_where_it_stopped` |
| 17 | Disconnected learner | Browser: numbers marked out of date, then back. `test_offline_position_can_breach_and_report_is_waiting` |
| 18 | A valid no-trade session | Browser: a session without trades, reviewed, passed the phase. `test_reviews_and_reflection_are_required_paperwork` |
| 19 | Score apart from outcome | `test_the_score_follows_the_process_not_the_profit`: a careful loser scores 100, a careless winner 0 |
| 20 | Journal and Analytics | Browser: both filter on one attempt. `test_attempt_trades_stay_out_of_personal_records` |
| 21 | Academy recommendation | Browser: the failed report links the matching lessons and says why |
| 22 | Manipulation | `test_manipulation_is_refused`, `test_client_cannot_change_a_challenge_account`; browser: orders and resume refused after the end |

## 8. Benchmark

`python -m tests.bench_challenges 1 10 100` in the development container. Each attempt has four
account limits and an open position.

| | 1 attempt | 10 | 100 |
|---|---|---|---|
| One price update, median | 0.28 ms | 0.22 ms | 0.22 ms |
| One price update, 95th percentile | 0.41 ms | 0.38 ms | 0.71 ms |
| Dashboard, median | 0.80 ms | 0.45 ms | 0.37 ms |
| Updates per second, one process | 3,271 | 3,860 | 3,009 |

Preparing the $100K Evaluation's market takes about 4 to 5 s. One simulated hour of its three
instruments takes about 90 ms, so generating prices, not checking rules, limits how many fast
challenges one server can run.

## 9. Not supported, and known limits

- **Strategy Tester link**: SOBA has no Strategy Tester, so challenges can't check an automated
  strategy. The Strategy Stress Test uses a written plan and your own trades.
- **Currencies**: accounts are in USD, because the broker has no currency conversion.
- **Sessions** are 24 simulated hours with no weekends or holidays, like SOBA's markets.
- **One server process**: running markets live in memory. Several servers would need attempts to be
  assigned to one of them.
- At most 3 open challenges per learner, and one open attempt per challenge.
- No leaderboards or competitions. Definitions are versioned and markets reproducible, which a
  future standardized competition would need.
- The lesson texts and challenge parameters haven't been reviewed by a trading educator.
- After a restart, a challenge needs roughly 5 to 15 s before its market is back.

## 10. Good next steps

1. Prepare markets ahead of time so a challenge starts at once.
2. A human review of the challenge numbers and texts.
3. Shared-market challenges, where several learners trade the same prices.
