# Stage 10: Trading Challenges — plan and decisions

## Goal

Let a learner practise under structured account rules (profit target, daily loss, drawdown, order
rules), on a separate virtual account and a separate simulated market, and then explain exactly why
the attempt passed or failed and what to learn next. No real money, prizes or funded accounts.

## What was reused

| Need | Existing part |
|---|---|
| Orders, fills, margin, ledger, liquidation | `broker/service.py`, with a small `AccountGuard` hook |
| Prices | `market/runtime.py`, one private instance per phase |
| Live updates | the page's one WebSocket and its account channel |
| Trades, reviews | Trading Journal (`journal/`) |
| Statistics | Performance Analytics (`analytics/`) |
| Lessons, XP, achievements | Trading Academy (`academy/`) |
| Page | sidebar registry, order ticket, trading panel, Market Watch |

## Decisions

1. **Rules run inside the broker.** The broker calls the guard under its own lock and in its own
   database transaction. There is no second process that could lag behind or stop unnoticed.
2. **Challenges are data.** Eleven JSON files and every custom challenge compile to one typed model.
   There is no code for a particular challenge.
3. **A phase is an account plus a market.** Switching accounts on the page means opening that
   market. The chart object is never created again.
4. **Outcome and learning score are separate**, and profit is never part of the score.
5. **An attempt keeps the exact version it started with.** Editing a custom challenge makes a new
   version.
6. **Time belongs to the server.** Closing the browser doesn't stop a market with an open position,
   and each challenge states its pause and offline policy before the start.
7. **Challenge trades stay out of personal statistics** unless you choose a challenge in the filter.

## Stages

1. Rule engine, state, attempts, official challenges, tests.
2. REST API; journal, analytics and Academy connections.
3. Interface: sidebar, workspace, builder, report, replay, account switching.
4. Browser scenarios, accessibility, responsive checks, benchmark, documentation.
