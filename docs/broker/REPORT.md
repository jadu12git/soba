# Broker & execution engine: final engineering report

The simulated brokerage (spec "Professional Broker & Execution Engine") is built in 7 pull requests
over the plan in [PLAN.md](PLAN.md). Everything runs on synthetic prices with virtual money. The
server is the only source of truth for prices, fills, balances and P&L; the page shows what the
server says.

| Stage | What | PR | Status |
|---|---|---|---|
| 1 | Financial foundation: instruments, accounts, ledger, quotes, money rules, storage | 17 | Done |
| 2 | Core execution: order state machine, market/limit/stop/stop-limit, netting positions, P&L | 17 | Done |
| 3 | Risk and protection: SL/TP (OCO), brackets, trailing stops, risk sizing, margin, liquidation | 17 | Done |
| 4 | Trading interface: ticket, Buy/Sell, chart lines and markers, bottom panel | 18 | Done |
| 5 | History, performance statistics, periods, order detail, catch-up after reconnect | 19 | Done |
| 6 | Learning Assist: pre-trade review, post-trade review, journal, practice rules | 20 | Done |
| 7 | Advanced execution: order book depth, partial fills, size impact | 23 | Done (added later; see "Stage 7, added later") |
| 8 | Validation sweep, accessibility, phone layout, this report | 21 | Done |

## What a user can do

* Open a practice account (guest identity, no sign-up) with virtual dollars on either market.
* Trade from the chart: market, limit, stop and stop-limit orders; size by quantity, money at
  risk or % of equity; stop loss, take profit, trailing stop; GTC / GTD / IOC / FOK.
* See and drag position, SL, TP and pending order lines; the server accepts or refuses the move.
* Manage positions: close, close half, stop to break-even, protect, modify, cancel, close all.
* Read the account (balance, equity, margin, margin level, buying power), trades, order history,
  fills and ledger; export trades as CSV; open any order's full history.
* See performance statistics per account period; reset the account (new balance and leverage)
  and still read earlier periods.
* With Learning Assist on: an order-type guide, a pre-trade review, a post-trade review with
  MFE/MAE and R, a trade journal, and self-set practice rules (warn or enforce).

## How it was verified

| Check | Result |
|---|---|
| `pytest` (backend) | 244 passed |
| `node --test backend/tests/js/*.test.mjs` | 264 passed |
| `ruff check`, `ruff format --check`, `mypy --strict` | clean |
| The 10 scenarios required by the spec (`test_broker_scenarios.py`) | all pass, with hand-worked numbers in the comments |
| Randomised invariant test (`test_broker_invariants.py`), 6 seeds x 300 steps | pass (see below) |
| Performance: 200 open positions + 1,200 working orders on one instrument | 2.4 ms per tick |
| Browser checks (Playwright against a real server), one per UI stage | pass, no console errors |
| axe-core (WCAG 2 A/AA) on page, ticket, positions, account, rules dialog; desktop and iPhone 13 | no violations |

### The randomised invariant test

A seeded random trader places every order type with random protection, modifies, cancels and
closes (fully and partly) while prices wander and sometimes gap. After **every** step:

* balance = sum of the ledger = rebuild from trades and fills (`reconcile`);
* equity = balance + open P&L; free margin = equity - used - reserved;
* positions are positive multiples of the quantity step; every SL/TP belongs to an open position;
* the account's event numbers have no gaps; the balance is never negative;
* every 100 steps, a restart (new broker on the same database) shows exactly the same account.

It found three real bugs, all fixed in PR 21 with regression tests:

1. **A pending entry order with a trailing stop setting was "trailed" itself.** The trailing
   setting is meant for the stop loss the entry creates when it fills. A pending stop entry's
   trigger moved with the price (so it could fill at the wrong place), and a pending limit entry
   raised an error on every tick. Only protective stop-loss orders trail now.
2. **Today's realized loss was forgotten after a restart**, so a restart reset the daily loss
   limit. It is now rebuilt from the ledger when accounts load.
3. **Right after a restart, open positions had no price** until the first live tick (equity
   showed without open P&L, and pending market orders reserved no margin). The broker now saves
   prices for every instrument with a position *or* a working order and restores them on load.
   A restored price is marked old, so nothing can be traded on it, and the first live tick
   always replaces it.

### Accessibility and phone layout

axe-core found two issues, both fixed: white text on the brand orange (contrast 2.6:1, now dark
text on orange, 8:1), and the panel's resize handle lacked its current value for screen readers
(now `aria-valuenow/min/max`). The buy buttons were darkened slightly for margin. Everything is
reachable by keyboard (tabs, sortable column buttons, Shift+B/S for the ticket, arrow keys on the
resize handle, Escape closes dialogs). P&L is never shown by colour alone (always a sign). On a
phone the ticket becomes a scrolling sheet over the chart and the Buy/Sell bar sits at the
bottom of the chart.

## Key design decisions

* **Money**: `Decimal` everywhere; prices are integer ticks; P&L rounds half-even, fees half-up,
  margin up. The ledger is append-only and the balance is always its sum.
* **One lock and one SQLite transaction per operation**: a cancel and a fill, or two orders
  spending the same margin, can't interleave. Events go out after commit.
* **Netting positions**; SL/TP are real reduce-only OCO orders; liquidation closes the largest
  loss first; negative-balance protection on practice accounts.
* **Event numbers per account, without gaps**: the page detects a missed event, reloads the
  snapshot (the truth) and then fetches the missed events to tell the user what happened.
* **Market resets**: the practice market is regenerated on restart; positions from the old
  series settle at the last saved price with reason `market_reset`.
* **Statistics** from closed trades only, after costs; drawdown is the closed-trade drawdown.
* **Coach never blocks**: it only adds a second press; only the user's own enforced rules block.

## Stage 7, added later

Stage 7 was first left out because the engine had no depth, and the spec forbids a made-up book
that the market doesn't stand behind. PR 23 adds the book to the **market engine** itself
(seeded and deterministic, thinner when the spread is wide), and the broker fills against it:
orders walk the levels, the rest stays `partially_filled`, IOC and FOK use the real book, and
liquidity is shared between accounts on the same quote. The rules are in
[PLAN.md](PLAN.md#execution-model). Verified by `tests/test_broker_depth.py` (hand-worked cases)
and by running the invariant test against a deliberately thin book, so partial fills happen all
the time while the ledger, positions and protection must still reconcile.

## Not built, and why

* **More commission models** (tiers, maker/taker) from stage 7.
* **Hedging accounts, financing/swaps, floating FX, competitions, real sign-up**: see the list
  in [PLAN.md](PLAN.md#not-supported-yet-and-why).
* **Journal on the server**: the trade journal is kept in the browser until user accounts exist.
* **Downtime replay**: prices generated while the server is off are not replayed to the broker;
  the first live price after a restart behaves like a gap.

## Suggested next steps

1. Real user accounts, which moves the journal and settings to the server.
2. A Postgres store behind the same `Store` interface (Phase 2 of the roadmap).
