# Performance analytics — methodology

Every number on the Performance panel, the analytics workspace and in reports comes from one
calculation layer: `backend/src/soba/analytics/`. The page only formats it. Definitions version:
`analytics-1.0` (`definitions.py`, served at `GET /v1/analytics/definitions`, shown behind every
(?) button and included in reports).

## 1. The unit: one completed trade

One completed trade = **one closed position**, exactly the journal's entries. Adds and partial
closes belong to the same trade (its slices are summed); a reversal closes one trade and opens
another. Money is never stored by analytics: it is read from the broker's rows through
`journal/facts.py`.

- `gross` = sum of the position's realized slices; `commission`, `financing` from the ledger.
- `net = gross - commission - financing`. Spread and slippage are already inside the fill prices
  and are **never subtracted again** (they are shown separately as *estimates*).
- Outcome: win if net > 0, loss if net < 0, breakeven if net = 0 (exact to the cent).
- Times: simulated open/close (market time) and practice open/close (wall clock). A trade belongs
  to the day it **closed**, in practice dates (journal time zone) by default or simulated UTC.

Reconciliation (tested): sum of trade nets = balance - initial balance = sum of the broker's
`/trades` net P&L.

## 2. Trade statistics (`metrics.trade_stats`, one function for every group)

| Metric | Formula / rule |
| --- | --- |
| Win / loss / breakeven rate | count / trades x 100 |
| Average win / loss | mean net of wins / mean absolute net of losses |
| Payoff ratio | average win / average loss (unavailable without both) |
| Profit factor | gross profit / gross loss; **unavailable (not infinite)** with no losses, with a note |
| Expectancy | mean net per trade; cross-check `win rate x avg win - loss rate x avg loss - ...` shown next to it and tested equal |
| Median, percentiles | type-7 interpolation (10/25/50/75/90) |
| Streaks | consecutive wins/losses in close order; a breakeven trade ends both |
| Holding time | simulated close - simulated open (and practice time separately) |
| Recovery factor | net / max drawdown (unavailable with no drawdown) |
| Win-rate interval | Wilson 95% interval; expectancy interval only with 10+ trades (t-style mean interval) |

Sample size: under **20** trades every statistic carries a small-sample badge.

## 3. R-multiples

R = net / planned risk, where planned risk is the loss at the **original stop at entry**
(including exit commission, from `facts.py`). No stop at entry -> R unavailable; coverage is
always shown. Buckets: below -2R, -2R to -1R, -1R to 0R, 0R to 1R, 1R to 2R, 2R and above.
Lower bound included, upper bound excluded (exactly -1R is in "-1R to 0R").

## 4. Equity, balance and drawdown

- **Balance curve**: rebuilt exactly from ledger rows (`balance_after`); rows at the same
  timestamp are collapsed so a fill's P&L and its commission give one settled point.
- **Equity curve**: `analytics_equity` observations, recorded by `equity.Recorder` from this
  stage on: one after every relevant broker event (ledger, position, account) and one sample per
  15 s of wall time while the account holds positions. Samples older than 7 days are compacted to
  the min and max equity of each 5-minute bucket (event observations are kept). Each period also
  has an exact start point (initial capital) and, if reset, an exact end point (final balance).
  With fewer than 2 observations in range, the page shows the balance curve and says why.
  History before this stage is **never** invented.
- **Drawdown** = running peak - value; % = drawdown / peak. Max, current, average (mean depth of
  drawdown periods deeper than 0.05%), time underwater (share of the time span spent below a
  previous peak, step rule), longest period, time to trough and recovery.
- **Resets / cash flows**: returns are chained through a *return index* that starts each period at
  the previous period's index level (time-weighted), so a reset neither erases a drawdown nor
  counts the new capital as profit. SOBA has no deposits or withdrawals; ledger adjustments are
  treated as cash flows, not trading results.
- Equity and drawdown are per account; across accounts they are not added together.

## 5. Risk-adjusted measures

From daily (practice-day) returns of the balance return index. Needs at least **20** return
observations; otherwise unavailable with the reason. Sharpe-style = mean / standard deviation;
Sortino-style = mean / downside deviation (over all observations, MAR 0). **Not annualised**: the
frequency is stated. Return / max drawdown is always available when both exist.

## 6. Costs

Explicit (booked): commission + financing, per trade, vs gross profit, vs traded notional (bps),
by instrument. Estimates (not booked, not subtracted again): spread = the quoted spread at entry x
closed quantity x multiplier (the cost of crossing it once); slippage = fill vs quoted price. A hypothetical "same trades
without commission/financing" is labelled as not your actual result.

## 7. Concentration (sensitivity, not alternatives)

Net without the largest win, without the 5 largest wins, without the largest loss and without
both extremes; share of gross profit from the 5 largest wins; shares by instrument and setup.

## 8. Groups, setups, strategies, robustness

Every group (instrument, asset class, direction, setup version, strategy text, session, holding
time bucket, hour, weekday, market instance, practice period, market condition) uses the same
`stats()` function. A setup's version = 1 + revisions saved before the trade opened, so a changed
setup is a different setup. Setup adherence: followed / not followed / unknown from your review.
Market instances are shown by a short hash, never the seed.

## 9. Market conditions

Measured **when the position opened**, from the market's own history up to that moment (Market
Watch's `conditions()`: volatility of the last 4 simulated hours vs the usual hourly volatility;
efficiency ratio of the last 48 five-minute candles; spread vs its usual median). Never from later
candles and never from the generator's hidden state. Trades opened before this stage are
"unclassified".

## 10. Behaviour and process

- Tags (yours): count of reviewed trades, frequency, combined net, average net/R with vs without
  the tag, earlier vs recent half. Tags overlap, so rows are never summed; "any mistake" counts
  each trade once.
- Objective checks: the journal's `objective_checks` (same rubric). Unavailable checks are left out
  of rates and reported as coverage; an unreviewed trade is not counted as undisciplined.
- System patterns are **questions** (e.g. opened within 15 minutes of a loss with more than 1.5x
  the size), never labels.
- Emotions: only what you recorded, by phase (plan, before, during, after). Post-trade feelings are
  never treated as known before entry. Can be turned off; excluded from reports unless selected.
- Process vs outcome:

```
violation   = any objective rule check not met (risk over your limit, a practice-rule warning,
              a stop moved farther away, a liquidation) OR you said you broke your plan;
disciplined = no violation AND a stop at entry AND evidence of following a plan (risk within
              your limit, or you said you followed your plan);
otherwise   = insufficient information.
```

## 11. Learning progress and comparisons

Comparisons: latest 20 trades vs the 20 before, last 30 days vs the 30 before, first vs latest
practice period, or two date ranges. Rates change in **percentage points**; relative change is
omitted when the earlier value is zero or the sign flips. Objectives linked to a tag: the last 20
reviewed trades before the objective vs up to 20 since. Process trend: blocks of 10 trades.

## 12. Insights (rules, no AI)

Each insight has id, category, text, metrics, period, scope, sample, coverage, references to the
trades and limitations. One is chosen as the focus. Rules and thresholds:

| id | Fires when |
| --- | --- |
| `no_trades` | no completed trades in the view |
| `small_sample` | 1-19 trades |
| `concentration` | 3+ trades, net > 0, and the largest win is 50%+ of net |
| `high_win_rate_negative_expectancy` | 10+ trades, win rate >= 55% and expectancy < 0 |
| `avg_loss_larger` | 10+ trades and payoff < 1 |
| `unusual_losses` | 10+ trades and the largest loss > 3x the average loss |
| `no_stop` | 5+ trades and 30%+ without a planned risk |
| `review_rate` | 5+ trades and fewer than half reviewed |
| `risk_consistency` | 8+ trades with risk % and coefficient of variation >= 0.75 |
| `recurring_mistake` | the journal's suggested objective tag appears in the last 12 reviewed trades |
| `setup_sample` | a setup has fewer than 20 trades |
| `risk_adherence_change` | 20+ trades, 5+ scored in each half, and adherence moved 15+ pp |
| `costs` | 10+ trades and costs >= 30% of gross profit |
| `profit_with_violations` | 5+ trades and at least one profitable trade with a rule violation |

## 13. Educational outcome simulation

Moving-block bootstrap of your recorded R-multiples (block 1-20, default 5), fixed fractional risk
0.1%-2% of equity per trade, 100-2,000 sequences of 10-500 trades, seeded from your data so the
same inputs give the same output. Needs 30+ trades with R. Reports the 5th/25th/50th/75th/95th
percentiles of final return, max drawdown and longest losing streak, and the share of sequences
ending below the start. Labelled hypothetical; changes nothing; no leverage advice.

## 14. Privacy and integrity

Every query is scoped to the caller's accounts (another user's account -> 404). Analytics only
reads broker and journal tables and writes its own (`analytics_equity`, `analytics_conditions`,
`analytics_prefs`). Responses never contain seeds, generator state, regimes or prices after "now".
Report files are `Cache-Control: private, no-store`; HTML reports have a CSP with no scripts; CSV
cells that look like formulas are neutralised.

## Appendix: metric catalogue (`definitions.py`)

| Key | Label | Kind | How |
| --- | --- | --- | --- |
| `net_pnl` | Net realized P&L | fact | Sum of each trade's net result: gross P&L - commission - financing, exactly as the broker booked them. Spread and slippage are already inside the fill prices, so they are not subtracted again. |
| `gross_profit` | Gross profit | calculated | Sum of net results (after costs) of trades with net > 0. |
| `gross_loss` | Gross loss | calculated | Sum of /net result/ of trades with net < 0. |
| `win_rate` | Win rate | calculated | Winning trades ÷ all completed trades x 100. A break-even trade (net exactly 0.00 at the broker's cent precision) is in the denominator but isn't a win. Win, loss and break-even rates add up to 100%. The range shown is a 95% Wilson interval. |
| `loss_rate` | Loss rate | calculated | Losing trades ÷ all completed trades x 100. |
| `breakeven_rate` | Break-even rate | calculated | Break-even trades ÷ all completed trades x 100 (cent precision). |
| `avg_win` | Average winning trade | calculated | Gross profit ÷ number of winning trades. |
| `avg_loss` | Average losing trade | calculated | Gross loss ÷ number of losing trades. |
| `payoff` | Payoff ratio | calculated | Average winning trade ÷ average losing trade. |
| `profit_factor` | Profit factor | calculated | Gross profit ÷ gross loss (both net of costs). |
| `expectancy` | Expectancy | calculated | Net realized P&L ÷ completed trades. It equals win rate x average win - loss rate x average loss (break-evens add 0); both are shown and always agree. |
| `median_trade` | Median trade | calculated | Middle value (average of the two middle values for an even count). |
| `largest_win` | Largest winning trade | fact | Largest net result above 0. |
| `largest_loss` | Largest losing trade | fact | Most negative net result. |
| `streaks` | Winning and losing streaks | calculated | Trades in close order (simulated close time). A break-even ends both kinds of streak. |
| `holding` | Average holding time | calculated | Simulated time from the opening fill to the final close, averaged. Practice (real) time is shown separately: at 60x speed one simulated hour is one real minute. |
| `recovery_factor` | Recovery factor | calculated | Net realized P&L ÷ maximum monetary drawdown of the equity curve. |
| `balance` | Balance | fact | Initial virtual capital + realized P&L - commissions - financing ± adjustments. |
| `equity` | Equity | fact | Balance + unrealized P&L of open positions at the latest executable prices. |
| `account_return` | Account return | calculated | Time-weighted: each practice period's return (end equity ÷ starting capital - 1, cash flows removed) chained across periods. A reset's fresh virtual capital is not a profit. |
| `drawdown` | Drawdown | calculated | Running peak = highest value so far; drawdown = peak - value; drawdown % = drawdown ÷ peak x 100. With several periods or cash flows the % comes from a cash-flow-adjusted return index, so a reset can't erase an earlier drawdown. |
| `underwater` | Time below peak | calculated | Each observation's value is assumed to hold until the next one (step rule); time that starts below the running peak ÷ total observed time. |
| `r_multiple` | R-multiple | calculated | Net result ÷ original planned risk (distance from entry to the stop that was on the position when it opened, x quantity x contract size). A later stop move never changes it. Trades without a stop have no R and are left out, never set to 0. |
| `sharpe` | Sharpe ratio (per day) | calculated | Mean daily return ÷ standard deviation of daily returns. Daily = each practice day from the first to the last day in scope, return of the balance (realized) index; minimum acceptable return 0; at least 20 days. NOT annualised. |
| `sortino` | Sortino ratio (per day) | calculated | Mean daily return ÷ downside deviation, where downside deviation = √(mean of min(0, r)²) over all days. At least 20 days. NOT annualised. |
| `return_to_drawdown` | Return-to-drawdown | calculated | Time-weighted account return % ÷ maximum drawdown %. |
| `cost_total` | Trading costs | fact | Commission + financing from the ledger. Spread and slippage are shown separately as ESTIMATES: they are already inside the fill prices and are never subtracted twice. |
| `review_rate` | Review completion | journal | Reviewed trades ÷ completed trades x 100. |
| `process` | Process checks | journal | Each check is met, not met or unavailable from records; unavailable checks are left out of the count. Same rules as the trade detail page. |
| `risk_pct` | Planned risk % of equity | fact | Recorded by the broker with each order (stop distance x quantity x contract size + estimated commission) ÷ equity. |
| `mfe_mae` | MFE / MAE | fact | Measured by the broker on every simulated tick at the price you could have closed at, from entry to exit only. Money at the closed quantity (approximate for scaled positions); in R when a planned risk exists. |
| `concentration` | Profit concentration | sensitivity | Largest win (and top five wins) ÷ net P&L; net P&L without them is a sensitivity calculation. No trade is removed from any official figure. |
| `wilson` | 95% interval | calculated | Wilson score interval at 95% confidence. |