# Stage 11: Leaderboard & Competition — plan and decisions

What was built and checked is in [REPORT.md](REPORT.md). Every formula is in [METHOD.md](METHOD.md).

## What existed and is used again

| Need | Used again | Not built a second time |
|---|---|---|
| Orders, fills, margin, ledger | `broker/` with its account guard hooks | No other execution engine |
| Loss limits and order rules | `challenges/rules.py`, `challenges/guard.py` | No other rule engine |
| Prices | `market/` engine and `MarketRuntime` | No other price generator |
| Equity, journal, statistics | `journal/`, `analytics/` with a new scope | No other calculations |
| XP and achievements | `academy/` | No other reward system |
| Live data | the page's one WebSocket | One new channel, no new connection |

## One architecture for every mode

A competition is a JSON definition (`competitions/content/*.json`, checked by `schema.py`) with one
of three clocks:

- `live`: everybody trades the same market at the same moment (tournaments, championship, practice
  with others, private competitions);
- `duel`: the same with exactly two people, started by matchmaking;
- `solo`: one person, a market of their own, any time (assessments, first practice).

Registration, accounts, rules, scoring, settlement, finalization, reports and boards are the same
code for all three.

## Decisions

1. **The score isn't the profit.** Return is 40% at most formats; drawdown, consistency and rule
   compliance make the rest. Fixed published bounds, never relative to other participants.
2. **Rating only from head-to-head matches.** Glicko-2. Tournaments and assessments give season
   points. The two are never mixed.
3. **No bots and no invented traders.** An empty leaderboard says that it is empty. A match without
   an opponent keeps waiting. A tournament with too few people is canceled.
4. **Nothing of value.** No fees, prizes, bets or anything to buy.
5. **A program never disqualifies anybody.** Automatic checks record facts; an administrator
   decides, with a reason that stays in an append-only log.
6. **Private competitions never count** for ratings, season points, boards, XP or achievements.
7. **An outage affects everybody alike.** Time stops for the whole competition, or it is canceled.
8. **No urging.** Notifications never tell anybody to win back points or losses.

## Order of work (the stages of the specification)

11.1 foundation, 11.2 leaderboards, 11.3 shared live competitions, 11.4 rating and matches, 11.5
tournaments and seasons, 11.6 reports and education, 11.7 private competitions and integrity, 11.8
validation. The server and its tests came first, then the interface, then the browser scenarios.
