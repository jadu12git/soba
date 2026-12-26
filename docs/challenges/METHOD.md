# How Trading Challenges calculate things

Everything here is enforced by the server in `backend/src/soba/challenges/`. The page only shows it.

## Money

- All amounts are `Decimal`, in whole cents (percentages round half to even).
- **Balance** changes only when something is realized: a closed trade or a commission.
- **Equity** = balance + unrealized P&L. Longs are valued at the bid, shorts at the ask.
- Commissions post with the fill they belong to, so they count at once.
- A percentage is of the phase's starting balance unless the rule says otherwise.

## Account limits

Each limit is one line: *threshold = reference − allowance*. *Remaining = measured value −
threshold*. By default the measured value is equity, and reaching the threshold exactly is a breach
(a definition can say that only going below it counts).

| Limit | Reference | When the threshold moves |
|---|---|---|
| Daily loss | Higher of balance and equity at the start of the simulated session (or one of them, or the starting balance) | At each session start. Optionally it also follows the session's best value |
| Static maximum drawdown | Starting balance | Never |
| Intraday trailing drawdown | Highest equity so far, unrealized profit included (or highest balance) | Up, at every new high. Never down |
| End-of-day trailing drawdown | Highest end-of-session balance (or equity, or the higher one) | Up, only when a session ends. It is enforced all day |

**Trailing cap.** A trailing threshold can stop rising at the starting balance, or at the starting
balance plus or minus an amount.

### Worked example (intraday trailing)

$100,000 account, $3,000 allowance. The first threshold is $97,000. A trade floats up and equity
peaks at $104,000: the threshold becomes $101,000 and stays there. Equity then falls to $100,950.
That is below $101,000, so the rule breaks, although the account is still above its starting
balance. (`test_intraday_trailing_scenario_from_the_spec`)

### Several limits

Every limit is checked on its own at every price update. The dashboard points out the closest one.
Limits measured on balance and limits measured on equity are never compared with each other.

## Sessions

A simulated session is 24 simulated hours and starts at the definition's hour (simulated UTC). Time
runs at the chosen speed; pausing stops it. Dates in rules are always simulated.

## Order of events

For each simulated moment:

1. Session boundary, if it was reached: overnight rule, end-of-session references, then the new
   session's references.
2. Per instrument: new quote, stop losses, take profits, closing orders, entry orders, then margin
   call or stop-out.
3. The whole account is valued, peaks are updated, and the account limits are checked. All limits
   broken at that moment are recorded; the heaviest consequence decides.
4. Only if nothing ended the phase: position rules, objectives and completion.

So a stop loss that fills now counts before the account limits are checked now, and a breach wins
over an objective reached at the same moment.

## What happens at a breach

1. The evidence is written: observed value, threshold, reference, allowance, prices, positions.
2. Working orders are cancelled.
3. Open positions are closed through the normal broker at the next available price, with normal
   costs. If the price jumped, the result can be worse than the threshold; the report shows the
   breach and the liquidation separately.
4. The outcome is written once and never changes. The account stays readable.

Consequences: `info`, `warn`, `deduct`, `reject`, `restrict` (no new risk this session),
`lock_session` (closed and locked until the next session), `liquidate`, `fail_phase`, `fail`.

## Order rules

Checked by the server for every new order and every change, before anything is accepted. They count
the open position and the entry orders that are still waiting, because each could fill. Planned risk
includes commissions on entry and exit. A refused order doesn't end a challenge.

## Objectives

- **Profit target**: by default *net realized* profit, after costs, with no open positions and no
  working orders. Unrealized profit doesn't count.
- **Trading days**: simulated sessions with a filled entry. A definition can also count a session
  without a trade that has a written review.
- **Consistency**: the largest share of the total profit one session may contribute. It delays
  completion; it isn't a breach.
- Also: sessions completed, closed trades, planned-risk compliance, plan adherence, order tasks,
  sizing calculations, session reviews, a final reflection.

Reaching the longest duration is *expired*. Leaving is *withdrawn*. Neither is a rule breach.

## The learning assessment

Each challenge weights its own criteria. A criterion scores 0 to 100 from recorded evidence, or has
no score when there is too little. The weights of scored criteria are scaled up; if too little
weight is left, the result is "not enough evidence". Profit is never a criterion.

Rule adherence starts at 100 and loses points per recorded break: warn or refused order 5, deduct
10, restrict or liquidate 15, session lock 20, failed phase 40, failed challenge 50.

## Statistics

- Reached a result = passed, failed or expired attempts ÷ ended attempts.
- Passed = passed attempts ÷ attempts that reached a result.

Both show their counts, and nothing is shown as a rate when the denominator is zero.

## Markets

Each phase has a private instance of the normal SOBA engine. Its id is random, and the price series
follows from the id and the server's secret, so it can't be chosen or predicted, doesn't react to
your positions, and can be rebuilt exactly after a restart. Environments (trending, ranging,
volatile and so on) change how long conditions last and how strong they are. They never script a
path. The hidden condition, the seed and later prices are never sent.
