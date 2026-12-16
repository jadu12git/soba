# Broker and execution engine: plan and rules

SOBA's simulated brokerage: virtual accounts that trade SOBA's own synthetic markets with
orders, fills, positions, margin and an auditable ledger. **Everything is virtual money.** There
are no deposits, withdrawals, real brokers or real market data, and nothing here can become one.

The backend is the only source of truth. The browser may show estimates while you type, but
execution prices, balances, P&L and margin always come from the server.

It is built in **stages, one pull request per stage or pair of stages**.

| Stage | What | Status |
|---|---|---|
| 1 | Financial foundation: instrument specs, accounts, ledger, bid/ask quotes, money rules, storage | Done (PR 17) |
| 2 | Core execution: order state machine, market/limit/stop, fills, netting positions, P&L | Done (PR 17) |
| 3 | Risk and protection: SL/TP (OCO), brackets, trailing stops, sizing, margin, liquidation | Done (PR 17, backend) |
| 4 | Trading interface: order ticket, Buy/Sell, chart lines and markers, bottom panel, position management | Done (PR 18) |
| 5 | History screens, performance statistics, catching up after a reconnect, reset options | Done (PR 19) |
| 6 | Learning Assist: order-type guide, pre-trade review, sizing UI, post-trade review, practice rules | Done (PR 20) |
| 7 | Advanced execution: liquidity, partial fills (order book in the market engine) | Done (PR 23). More commission models not built |
| 8 | Validation sweep: randomised invariant test, accessibility, phone layout, final report | **This PR**: [REPORT.md](REPORT.md) |

Stages 1 to 3 are the backend. Stage 4 puts trading on the demo page (see "Trading interface").
Everything is also reachable through the REST API (`/docs` on a running server) and covered by tests.

## What existed before (inspected first)

| Area | Finding | Consequence |
|---|---|---|
| Market engine | Deterministic ticks with **integer bid, ask and mid**, a spread that widens with volatility, thin liquidity and shocks, per-tick volume and buyer/seller split | The quote service uses these ticks as they are. No second price model. |
| Instruments | `InstrumentSpec` + `TradingSpec` (multiplier, quantity step, commission, margin rate) already used by the Long/Short planner | Extended, not duplicated: max quantity, maintenance ratio, base/quote currency |
| Clock | Simulated time, speed, pause; demo market at 60x | All broker times are simulated ms; nothing uses real market hours |
| Database | None (everything in memory) | Added SQLite (in the standard library, no server, real transactions) |
| Accounts, auth, orders | None | Added guest identities and the whole brokerage |
| WebSocket | One connection multiplexes subscriptions through the hub | New `account` channel on the same connection |
| Risk maths | `static/drawings/risk.js` (planner) | Backend uses the same rule (see "Risk-based sizing") |

## Architecture (`backend/src/soba/broker/`)

| Module | Responsibility (spec name) |
|---|---|
| `money.py` | Rounding policy for money, quantities, average prices |
| `instruments.py` | Instrument Specification Registry, currency conversion |
| `quotes.py` | Market Quote Service (latest bid/ask per instrument, staleness, de-duplication) |
| `models.py` | Orders, executions, positions, trades, ledger entries, accounts; the order state machine |
| `calc.py` | P&L, commission (Transaction Cost Engine), margin and leverage, sizing formulas |
| `service.py` | Trading Account Service, Order Management + Validation, Execution Engine, Position Management, Margin/Risk/Liquidation, Account Ledger posting, Trading Events, Reconciliation |
| `store.py` | Persistence, schema and constraints |
| `auth.py` | Guest identities, rate limiting |
| `views.py` | JSON shapes shared by REST and WebSocket |
| `api/broker.py` | Brokerage API |
| `streaming/gateway.py` | Real-time trading WebSocket channel |

`service.py` is one class because every operation must run under one lock and one transaction;
the formulas it uses live in the small pure modules above, so they can be tested by hand.

## Instruments

| Symbol | Kind | Unit | Multiplier | Tick value (per unit) | Min / step / max | Commission | Max leverage |
|---|---|---|---|---|---|---|---|
| SBX | index future-style | contract | 10 per point | 1.00 | 1 / 1 / 100 | 2.00 per contract per side | 20:1 (5%) |
| ARCZEN | currency pair | units of ARC | 1 | 0.00001 | 1,000 / 1,000 / 10,000,000 | 0.00003 per unit per side | 50:1 (2%) |
| KITE | crypto coin | coin | 1 | 0.01 | 0.001 / 0.001 / 100 | 0.1% of value per side | 2:1 (50%) |
| OREX | crude future-style | contract (100 bbl) | 100 | 1.00 | 1 / 1 / 100 | 2.50 per contract per side | 10:1 (10%) |

All are cash-settled on the synthetic price, traded 24/7 in simulated time, and support market,
limit, stop and stop-limit orders with GTC, GTD, IOC and FOK. Full specs:
`GET /v1/markets/{market}/trading-specs`.

**Currency.** Accounts are in simulated USD. ARCZEN is quoted in the fictional Zenith Dollar
(ZND), which SOBA defines as pegged 1:1 to the account dollar. A floating rate would need a
second synthetic price series; a fixed, documented peg is consistent until then.

## Money rules

* Prices are integer ticks (exact). Quantities must be exact multiples of the step: a wrong
  quantity is **rejected, never silently rounded**.
* Ledger amounts are rounded to 0.01: P&L half-even (no bias), commissions half-up, margin up.
* Average entry prices keep 12 decimals. Everything is `Decimal`, stored as decimal text.

## Accounts and the ledger

* Personal **practice** accounts: default 10,000 virtual USD (100 to 10,000,000), leverage
  1, 2, 5, 10, 20, 50 or 100 (default 20). `competitive` and `challenge` types exist in the model
  (standard rules, enforced limits, no resets) but can't be created until the competition system.
* **Balance = sum of the ledger.** Every cash change is one immutable entry with an id, account,
  period, type, amount, balance after, order/position/execution references, simulated and server
  time, a unique idempotency key and metadata. Types: `initial_capital`, `realized_pnl`,
  `commission`, `financing` (none charged yet: no instrument defines it), `adjustment`,
  `negative_balance_protection`.
* Opening a position moves no cash. Unrealized P&L is never written to the ledger.
* Commission is charged on every fill. The spread is **not** charged separately: it's already in
  the price (buys pay the ask), so charging it again would count it twice.
* `GET /v1/accounts/{id}/reconcile` rebuilds the balance from the ledger and from trades and
  fills, and checks all three agree.

Formulas (`calc.py`):

```
balance       = initial capital + realized P&L - commissions + adjustments
unrealized    = per position: (mark - avg entry) x qty x multiplier   (reversed for shorts)
                mark = bid for longs, ask for shorts (what you'd get by closing now)
equity        = balance + unrealized
margin rate   = max(instrument margin rate, 1 / account leverage)
used margin   = sum of notional at the mark x margin rate
maintenance   = used margin x 50% (instrument maintenance_ratio)
reserved      = margin of working entry orders that would add exposure, at their price
free margin   = equity - used - reserved
margin level  = equity / used x 100   (shown as "no margin in use" when used = 0)
buying power  = free margin x account leverage (notional you could still add)
```

Leverage never multiplies P&L. It only changes how much margin holds the same exposure.

## Orders

State machine (`models.py`, every transition is a stored event):

```
created -> submitted -> validating -> accepted -> pending -> filled
                                   \-> rejected      |  \-> triggered -> filled
                                                     |  \-> cancellation_pending -> cancelled
                                                     \-> expired
```

Filled, cancelled, rejected and expired are final. A cancelled order can't fill, a filled order
can't be cancelled, an order can't fill twice (also a database constraint: one fill per order
per market event), and an expired order can't reopen.

Rejections carry a code and a sentence: `insufficient_margin`, `invalid_quantity`,
`invalid_price_increment`, `missing_price`, `unsupported_order_type`, `invalid_protective_order`,
`invalid_expiry`, `stale_market_quote`, `account_restricted`, `instrument_unavailable`,
`risk_limit`.

### Execution model

The market engine publishes a **simulated order book** with every tick (`soba/market/depth.py`,
`GET /v1/markets/{m}/instruments/{s}/depth`). Prices are not touched by it, so the price stream
and its golden hashes are unchanged.

* **Levels**: `depth_levels` (10) per side. Level 0 is the quote's own bid / ask; deeper levels
  step away by `max(1 tick, spread / 4)`.
* **Sizes**: `depth_touch x liquidity x (1 + 0.4 x level) x u`, rounded down to the quantity
  step (at least one step). `u` is in [0.5, 1.5), drawn from a keyed BLAKE2b hash of
  `seq:side:level` with a key derived from the instrument's seed (`HMAC(seed, "soba/depth")`).
  So the book is deterministic and replays exactly, and it reveals nothing about future prices.
* **Liquidity** = normal spread / current spread, clamped to [0.15, 1.5]: when the spread widens
  (news, thin hours), the book thins out too.
* `depth_touch` is set per instrument so a big practice order (most of a 10,000 account) walks
  two or three levels: SBX 2 contracts, ARCZEN 100,000 units, KITE 0.15 coins, OREX 4 contracts.

The broker fills against that book:

* An order only executes on a quote that came **after** it was accepted.
* **Market**: buys take the asks from the best one up, sells take the bids from the best one
  down, until the quantity is filled or the levels run out. Each level used is its own fill
  (its own execution row and commission), so the average price shows the **size impact**. The
  fill can also differ from what you saw when you clicked: latency slippage, which can go either
  way.
* **Partial fills**: what the book can't take now stays working as `partially_filled` and fills
  on later quotes. Liquidity is **shared**: once an account takes a level on a quote, a second
  order on the same quote sees only what is left.
* **Limit**: buy fills when ask <= limit, sell when bid >= limit, walking levels only while
  they are at the limit or better. Never worse than the limit.
* **Stop**: buy triggers when ask >= stop, sell when bid <= stop, then fills from the book like
  a market order, which may be past the stop after a jump (gap slippage) and deeper for a big
  size. A stop on the wrong side of the market is rejected (it would trigger at once; a limit
  order does that job).
* **Stop-limit**: triggers like a stop, then works as a limit. It can stay unfilled if the price
  runs past the limit.
* **IOC** fills what the first eligible quote's book allows and cancels the rest. **FOK** fills
  only if that book can take all of it, otherwise it is cancelled with nothing filled.
* **Protection** (SL/TP) fills from the book too. While a stop loss is partly filled, its take
  profit shrinks with the position so the two always cover exactly the open quantity.
* **Forced closes** (liquidation, reset) are not limited by the book: they close
  everything at the best price, so an account can never be left half liquidated.
* The order preview shows `book_avg_price`, `book_fill_now` and `book_levels` from the current
  book, with a warning when the size moves the average (`size_impact`) or when only part could
  fill now (`thin_book`).
* Within one quote: stop losses first, then take profits, then closes, then entries; ties by
  creation time and sequence. Every tick is evaluated (not the coalesced chart updates), and a
  replayed or out-of-order tick (same or lower `seq`) is ignored.
* While the market is **paused**, you can still submit, change and cancel orders. They become
  eligible with the first quote after resume. A paused market creates no fills.
* GTD expiry uses simulated time.

### Positions (netting)

One net position per instrument per account (enforced by a unique index). A buy adds to a long
(weighted average entry) or reduces a short; an order bigger than the opposite position closes
it and opens the rest in the other direction. Each closing fill creates a **trade** record:
entry, exit, quantity, gross, allocated entry commission + exit commission, net, holding time,
exit reason, original plan (initial stop/target, planned risk), and the best and worst prices
seen while open (for MFE/MAE). Hedging accounts are not supported.

### Protection

* Stop loss and take profit are real orders: reduce-only, sized to the open quantity, and one
  cancels the other. Closing the position cancels them; a partial close shrinks them.
* Attach them on the entry order (bracket) or later. They're checked against the **current**
  market (a long's stop must be under the bid), not the entry, so you can lock in profit.
  `"breakeven"` moves the stop to the entry, rounded so it never sits on the losing side.
* Trailing stops: distance in price, ticks or percent. Reference = bid for longs, ask for
  shorts. Checked first, then ratcheted, once per quote, in whole ticks, only in your favour.
  Runs on the server, whether or not a browser is open. ATR-based trailing isn't offered yet.
* The original stop and planned risk stay on the position and its trades even if you move the
  stop later.

### Margin calls and liquidation

* Equity below used margin (level < 100%): **margin call**. A warning event, and only orders
  that reduce exposure are accepted until it recovers.
* Equity below maintenance (50% of used): **stop-out**. Working entry orders are cancelled, then
  positions close one by one, **largest unrealized loss first**, at the current quote, until
  equity is back above maintenance. Not guaranteed at the threshold price.
* If the balance ends below zero, practice accounts get a recorded
  `negative_balance_protection` entry back to zero. Nothing is reset silently.

### Risk-based sizing

`sizing: {mode: "risk_amount" | "risk_percent", value}` with a stop loss. Per-unit risk =
stop distance x multiplier + commission on entry and exit (+ one spread when the entry is a chart
price; the ticket uses the executable price, which already includes it). The size is rounded
**down** to the step, so the estimate never exceeds the budget. Same rule as the planner.

### Practice risk rules (warnings or enforced)

`PUT /v1/accounts/{id}/risk-settings`: max risk per trade (%), max daily realized loss, max open
positions, max leverage (exposure / equity), max exposure per instrument, require a stop loss.
Practice accounts choose warn-only or enforce; competitive and challenge accounts always
enforce. Every order response and preview also lists educational warnings (no stop loss, high
exposure, low free margin, adding to a position).

### Resets

A practice reset needs `confirm: true`. Working orders are cancelled, positions close at the
latest quote (exit reason `account_reset`), the period is archived with its final balance, and a
new period starts with fresh capital. History stays, filterable by `period`.

**Market resets.** The 60x practice market is regenerated when the server restarts, so its
price series changes. Positions from the old series close at the last price the broker saved
(saved every few seconds, never per tick), exit reason `market_reset`; their orders are
cancelled. The global market keeps the same series across restarts on the same day.

## API

All under `/v1`, problem+json errors with a `code`. Auth: `POST /auth/guest` returns a token;
send `Authorization: Bearer <token>`. Only a hash is stored. Trading routes are rate-limited.

| Method | Path | |
|---|---|---|
| POST | `/auth/guest` | new practice identity |
| GET | `/markets/{m}/trading-specs` | instrument specifications |
| GET/POST | `/accounts` | list / create |
| GET | `/accounts/{a}` | snapshot: summary, positions, working orders, `event_seq` |
| POST | `/accounts/{a}/reset` | `{confirm, initial_balance?, leverage?}` |
| PUT | `/accounts/{a}/risk-settings` | practice rules |
| GET | `/accounts/{a}/periods`, `/reconcile` | |
| GET | `/accounts/{a}/stats?period=` | performance of one period from its closed trades |
| POST | `/accounts/{a}/orders/preview` | estimates, changes nothing |
| POST | `/accounts/{a}/orders` | submit (`Idempotency-Key` header) |
| GET | `/accounts/{a}/orders`, `/orders/{o}` | history; one order with its state history and fills |
| PATCH/DELETE | `/accounts/{a}/orders/{o}` | modify / cancel a working entry order |
| GET | `/accounts/{a}/positions` | |
| PATCH | `/accounts/{a}/positions/{p}/protection` | `{stop_loss, take_profit, trailing}`; null removes |
| POST | `/accounts/{a}/positions/{p}/close` | `{quantity?}`, a reduce-only market order |
| POST | `/accounts/{a}/positions/close-all` | `{confirm: true, symbol?}` |
| GET | `/accounts/{a}/trades`, `/trades.csv`, `/executions`, `/ledger`, `/events?after=` | |

**WebSocket** (`/v1/stream`): `{"op":"subscribe","channel":"account","id":"a1","account":...,
"token":...}` returns a snapshot, then `account_event` messages (each with the account's gap-free
`event.seq`) and coalesced `account` summaries. After a reconnect: subscribe again (the snapshot
is the truth) and fetch `/events?after=<last seq>` for what happened meanwhile.

## Trading interface (`backend/src/soba/static/trading/`)

The page only shows what the server says. It never computes fills, balances or P&L itself.

| File | Job |
|---|---|
| `model.js` | pure helpers: formatting, account state from snapshot + events (gap detection), chart lines, fill markers, table sort/filter, notification text |
| `client.js` | REST client: guest token (renewed on 401), one account per market, idempotency keys, saved prefs (`soba.trading.v1`) |
| `ticket.js` | order ticket: side, type, quantity or risk-based size, limit/stop, SL/TP, trailing, time in force; the estimates come from `/orders/preview` |
| `order-pills.js` | the labels on the trading lines: qty, $ result, drag handle and a (–) button to remove / cancel / close |
| `chart-layer.js` | price lines for the position, SL, TP and pending orders; fill markers; drag a line to ask the server to move it (a rejected move snaps back with the reason) |
| `panel.js` | bottom panel: account, positions, orders, trades, history, fills, ledger; resize, collapse, search, sort, CSV, close/half/break-even/protect/modify/cancel, close all, reset |
| `history.js` | the Performance tab (statistics + balance curve) and the order detail view (every state, every fill) |
| `depth.js` | the "Order book (simulated)" ladder inside the ticket: asks above, bids below, running totals, and the levels your order would use highlighted; refreshed at most once a second while open |
| `coach.js` | Learning Assist: pre-trade review, post-trade review, trade journal, practice risk rules form |
| `index.js` | wires it into the page: quick Buy/Sell bar, opt-in one-click trading (with a warning), toasts, account WebSocket channel, resync on a sequence gap, Shift+B / Shift+S |

**Chart orders.** While the order ticket is open, its entry, stop loss and take profit are drawn
as dotted lines on the chart, each with a **pill** on it (`order-pills.js`), TradingView style:

* Entry: `(–) [Buy] [⋮⋮ 1 | Market]`. A market order's entry sits at the current ask (buy) or bid
  (sell) and follows it. **Drag it to another price** and the order becomes the type that waits
  for that price: a buy below the ask (or a sell above the bid) is a limit order, a buy above the
  ask (or a sell below the bid) is a stop order, back at the current price it's a market order
  again. The SL and TP move with it, so risk and reward stay the same distance away.
* **Press Buy / Sell on the line to place the order** (the same server checks, and with Learning
  Assist the same second press after a pre-trade review). Once it's sent the ticket closes and
  its draft lines go away: only the real order or position stays on the chart.
* Stop loss: `(–) [⋮⋮ SL 1 | -$43.00 0.43% of equity]`. Take profit:
  `(–) [⋮⋮ TP 1 | +$73.00 1.70R]`. The money is the server's preview of that exact order, after
  commissions. Drag the ⋮⋮ part (or the line) to move it; nothing is sent until you press the
  ticket's button. (–) removes it (on the entry pill: closes the ticket).
* **Sides**: a buy's target is above the entry and its stop below; a sell is the other way round.
  A drag can't cross the entry (it stops one tick before it), and switching Buy/Sell or changing
  the entry flips a bracket that ended up on the wrong side.
* **Starting distance**: Buy/Sell on the chart opens the ticket with a stop 1.5x the typical bar
  range of the chart you're looking at (never less than 3 spreads or 5 ticks) and a target twice
  as far (pref `chartBrackets`). A new ticket starts with no old SL/TP left over.
* Open positions, their SL/TP and pending orders get pills too: `(–)` closes the position (after a
  confirm), removes the SL or TP, or cancels the order. Their SL/TP money is
  `pnl_at_stop_loss` / `pnl_at_take_profit` from the server: the result of closing the whole
  position there, after the exit commission.
* Pills never cover the Buy/Sell bar: one at the same height moves left of it, and so do pills
  that would overlap each other.
* The chart no longer draws bid and ask lines: candles are the mid price, and the bid/ask are in
  the header, the Buy/Sell bar and the ticket.

History tabs show the current account period by default. After a reset, the period box lets you
open an earlier one (read only). Clicking an order number opens its detail. Reset asks for a new
starting balance and leverage. When the page reconnects, or notices a gap in event numbers, it
loads the snapshot (the truth) and then the events it missed, and shows the important ones
("While you were away: ..."). Settings changed in another tab apply in this one too.

**Learning Assist** (on when the drawings' Learning Assist switch is on):

* *Order-type guide*: one sentence under the order type in the ticket.
* *Sizing*: size by quantity, money at risk or % of equity; the server does the maths.
* *Pre-trade review*: the server's preview of this exact order, checked against rules of thumb
  (stop loss set, risk at most 2% of equity, spread under a quarter of the risk, target at least
  1x the risk; break-even win rate = 1 ÷ (1 + reward:risk)). If something needs a look, the first
  press of the button shows the review and a second press sends. Nothing is ever blocked by the
  coach; only the practice rules can block, and only when you set them to "enforce".
* *Post-trade review* (Trades tab, "Review"): result in R, the best and worst price reached
  (MFE/MAE, tracked by the server), how much of the best move you kept, and short coach notes
  (no stop, nervous early exit, costs ate a small win, margin close-out).
* *Journal*: a "did you follow your plan?" rating and notes per trade, kept in this browser
  (`soba.journal.v1`). It moves to the server with user accounts.
* *Practice rules* (Account tab): the risk-settings API as a form, warn only or enforced.

**Performance statistics** (`broker/stats.py`) use closed trades only, with net P&L (after
commission and financing). Win rate counts trades with net > 0; profit factor = won ÷ |lost|
(none when nothing was lost); expectancy = net ÷ trades; average R uses trades that had a
planned risk (a stop loss); max drawdown is the largest fall of the closed-trade balance from
its highest point, as money and as % of that high. The balance curve is spaced by trade number.

The Long/Short Position drawing gets a **Prepare order** button: it fills the ticket (limit or
stop depending on where the entry is versus the current price) and never sends on its own.
Charts show the mid price; the ticket shows bid and ask, and fills happen there.

## Concurrency and integrity

One lock and one database transaction per operation (request or tick batch). So a cancel and a
fill can't overlap, two orders can't spend the same margin, and a stop loss and a manual close
can't both close the same quantity. If a write fails, the transaction rolls back and the account
reloads from the database. Events go out only after commit. Ownership is checked on every
route; someone else's account answers 404. Clients never send prices that become fills,
balances or P&L.

## Performance

Only working orders of the ticking instrument are looked at, with a cheap no-write check before
any transaction; only accounts holding that instrument are re-valued. Measured on the dev
container: **2.4 ms per tick with 200 open positions and 1,200 working orders** on one
instrument, 0.2 to 0.3 ms per order submission. Account values aren't stored per tick.

## Not supported yet (and why)

* **Order book from other traders**: the book is simulated liquidity from the market's seed;
  your orders don't rest in it, so other people can't trade against them.
* **More commission models** (tiers, maker/taker): one per-unit + rate model for now.
* **Hedging accounts**: netting only, to keep one model correct.
* **Financing / swaps**: no instrument defines a financing model yet.
* **Floating FX conversion**: ZND is pegged (see above).
* **Competitive and challenge accounts**: model only, until competitions exist.
* **Per-user private markets**: practice accounts trade the shared 60x practice market.
* **Real sign-up**: guest tokens until the user system.
* **Downtime**: ticks generated while the server was off (pre-roll after a restart) aren't
  replayed to the broker; the first live quote after a restart acts like a market gap.
