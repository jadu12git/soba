# Trading journal: rules and formulas

Every number the journal shows either comes straight from the broker's records or is computed
from them by a rule written here. Where a value can't be computed honestly it is shown as
"Unavailable" with the reason, never as 0.

## What a journal entry is

- **One entry per closed position** on a practice account. A position can have several fills:
  adding to it, partial closes, and the final close all belong to the same entry.
- **Created automatically** when the broker reports `position.closed`. If that message is
  missed (crash, restart, out-of-order events), `sync()` creates it on the next read and at
  server start. The `UNIQUE(position_id)` constraint makes duplicates impossible.
- **Reversals**: when one order flips a long into a short, the broker closes the old position
  and opens a new one. The journal shows two entries, and the first is marked "Reversed".
- **Practice periods**: resetting an account starts a new period. Old entries stay; they're
  labelled "Earlier practice period" and hidden from "This practice period" views.

## Broker facts (read-only)

| Field | Rule |
|---|---|
| Average entry / exit | Quantity-weighted average of the position's opening / closing fills |
| Gross P&L | Sum of the broker's trade slices' gross P&L |
| Commission, financing | Sum over all fills (entry and exit) |
| Net P&L | Gross − commission − financing, exactly as the broker booked it |
| Outcome | Profit if net > 0, Loss if net < 0, Break-even if net = 0 |
| Holding time | Close − open, in **simulated** time |
| Max quantity | Largest open quantity reached (adds count; partial closes don't reduce the max) |

## Planned risk and R

- **Planned risk (1R)** = sum over the closed slices of |entry − original stop| × quantity ×
  contract size, using the stop that was on the position **when it opened** (the order's stop,
  or the first stop set right after entry). Costs are not part of 1R.
- If there was no stop, planned risk is **Unavailable** and so is R. The journal never invents
  a stop (for example from the plan's text or from the exit price).
- **R-multiple** = net P&L (after costs) ÷ planned risk. So a trade stopped out exactly at its
  original stop shows a little worse than −1R because of commission and spread.

## Best and worst point (MFE / MAE)

- Measured by the broker on **every simulated tick** while the position was open, at the price
  you could actually have closed at (bid for a long, ask for a short), up to the close.
- Shown as price, distance, money at the closed quantity, and in R when R exists.
- It describes what happened. It wasn't knowable during the trade, and the UI says so.

## Process checks (Soba's assessment)

Each check is **met**, **not met** or **unavailable**, with the evidence that decided it.
Unavailable checks are left out of the count: "4 of 5 checks met (2 unavailable)".

| Check | Rule |
|---|---|
| Trading plan documented | A pre-trade plan was saved and linked to the order |
| Stop loss at entry | The opening order carried a stop loss |
| Planned risk within your limit | Risk at the stop ÷ equity when the order was sent ≤ your per-trade limit (practice rules or journal settings). Unavailable without a limit or a stop |
| No practice-rule warnings | The broker raised none of your configured practice-rule warnings for the order |
| Stop never moved farther away | No stop change increased the distance from entry. Unavailable without a stop |
| Exit by a planned order | Closed by stop, target or trailing stop. A manual exit is unavailable (only you know if it followed your plan); a liquidation is not met |
| Review completed | You completed the review |

The outcome (money, R) is shown **next to** the checks, never mixed into them. "Your
assessment" (did you follow your plan, was the entry justified, emotional influence, exit,
setup conditions) is shown separately and labelled as yours.

## Observations

Plain sentences, each backed by a record: a loss that stayed within the limit, a profit that
broke a rule, a widened stop, costs larger than the gross result, a system exit, hindsight
MFE. One pattern is only ever phrased as a **question**: if a trade was opened within 15
minutes of a loss with more than 1.5× the previous size, the journal asks whether that was
planned. It never labels a trade "revenge trading"; only you can tag that.

## Planned vs actual

Entry, stop, exit, quantity, risk and costs: what the plan (or the order) said and what the
broker recorded, with the cause. Spread, slippage and partial fills are labelled **market**
effects, not your mistakes. The cost estimate covered the entry commission only; the actual
is entry + exit.

## Dates

- **Simulated time** (the market's clock, UTC) is shown on fills, notes and the chart.
- **Practice date** = the real-world date on which the position closed, in your journal time
  zone (set from your browser the first time, editable). The calendar, daily journal and
  weekly review use practice dates. Weeks are ISO weeks (Monday–Sunday).

## Mistakes, strengths and objectives

- Tag counts come only from tags **you** picked in completed reviews.
- Denominator = reviewed trades in the current view ("recorded in 3 of your 9 reviewed
  trades"). With fewer than 5 reviewed trades the analysis says the sample is too small.
- Average net and average R per tag describe what happened; they don't show cause and effect.
- **Suggested objective**: offered only when one mistake tag appears in at least 3 of your last
  12 reviewed trades **and** in at least a quarter of them. You choose whether to adopt it.

## Charts and replay

- At close, the server stores the trade's candles from the **same market instance**: 60 bars
  before the entry, the smallest of 1m/5m/15m/1h/4h/1d that fits the trade in 160 bars.
- Later, if the snapshot is missing and the market instance has changed, the chart is
  unavailable (it would otherwise be a different market's prices).
- Replay reveals a bar only when it is complete at the cursor (bar start + length ≤ cursor);
  fills, stop moves and notes appear once their simulated time has passed. Checkpoints stop on
  the last frame **before** each decision.
- Limitation: the bar that contains the exit is the whole bar, so it can include price movement
  after the exit inside that bar. The chart says so.

## Screenshots

- Taken from your live chart (`chart.takeScreenshot()`), so they are real pictures, never
  generated. Automatic ones are taken when a position opens and closes **only if the chart is
  showing that instrument at that moment**; otherwise none is taken.
- PNG, JPEG or WebP, checked by content (magic bytes), at most 3 MB each, 400 images / 200 MB
  per user. Served only to their owner, with `nosniff`, a sandbox CSP and private caching.

## Exports

CSV (one row per trade; cells that start with `= + - @` are prefixed so spreadsheets don't run
them), Markdown (readable report), JSON (`soba-journal/1`, everything structured, for backups
and a future coach).
