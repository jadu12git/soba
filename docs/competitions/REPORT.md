# Stage 11: Leaderboard & Competition — engineering report

Status: implemented and verified on branch `claude/project-thread-bz8hgm` (2026-12-26).
Plan and decisions: [PLAN.md](PLAN.md). Every formula and policy: [METHOD.md](METHOD.md).

## 1. What was built

- **Sidebar**: a podium icon directly beneath Trading Challenges (Alt+L), with a compact panel for
  "nothing running" and "running".
- **Workspace**: Overview, Leaderboards, Competitions, Ranked Trading, Seasons, My Results and Trader
  Profile. The chart underneath is never created again.
- **14 official definitions**: Gold Masters, Capital Defense, Market Marathon, Precision Trader,
  Volatility Arena, Strategy Showdown (3 rounds), SOBA Championship (2 rounds, weekly), Open Practice
  (every 15 minutes), First Competition (alone, any time), 3 ranked assessments and 2 duels.
- **Head-to-head** matches between two real people, with a Glicko-2 rating and divisions.
- **Seasons** with points and a permanent archive.
- **Private competitions** by code, never ranked.
- **During a competition**: a bar above the chart with score, place, time and the distance to the
  loss limit; limits in the order ticket; live standings; comparison with anybody in the table.
- **Afterwards**: a report with the score step by step, why somebody else was ahead, rule breaks,
  equity against the limit, lessons and challenges that fit what was recorded.
- **Integrity**: observations, review by an administrator, appeals and an audit log.

## 2. Architecture

| Part | Where | Notes |
|---|---|---|
| Definitions | `competitions/schema.py`, `content/*.json` | Typed, versioned, fingerprinted |
| Life cycle | `lifecycle.py`, `service.py` | Two explicit state machines: 13 competition states, 10 participant states. A late or repeated event can't go backwards |
| Shared market | `markets.py` | One market with a random id per live round. One per attempt when alone |
| Rules | `guard.py` on `challenges/rules.py` | The same rule engine and broker hooks as Trading Challenges |
| Score, places, rating | `scoring.py`, `ranking.py`, `rating.py` | Pure functions without database access |
| Matches | `duels.py` | Queue in memory; matches in the database |
| Seasons, boards, awards | `seasons.py`, `boards.py`, `awards.py` | Boards are calculated from final records and kept for a minute |
| Reports and public views | `report.py`, `views.py` | The only place that decides what others may see |
| Private, integrity, people | `private.py`, `integrity.py`, `people.py` | |
| Storage | `repo.py`, schema 8 in `broker/store.py` | |
| Interface | `static/competitions/` | 14 modules. No result is decided in the browser |

**Account isolation.** Every participant gets one broker account per round. It can't be reset, given
other leverage or used on another market. The practice account is never touched.

**Time.** The server's clock decides start, end and simulated time. The page only shows a countdown
that is corrected with every message.

**Trust.** Market ids of coming rounds, seeds and later prices never leave the server.

**Changed existing code**: broker (guard hooks, account type `competitive`), store (schema 8),
market clock and runtime (freeze and resume at a moment), journal and analytics (competition
scopes), Academy (XP, achievements, one curriculum entry), WebSocket gateway (one channel), and on
the page the ticket, trading panel, Market Watch, journal and analytics menus and `demo.html`.

## 3. Database, API and live events

Schema 8 adds `competitions`, `competition_seasons`, `_participants`, `_rooms`, `_entries`,
`_breaches`, `_equity`, `_events`, `_ratings`, `_rating_history`, `_points`, `_board_days`,
`_profiles`, `_notifications`, `_flags`, `_appeals` and `_audit`. Older databases are upgraded on
start.

REST routes are under `/v1/competitions` and listed in `/docs`: overview, catalog, method, one
competition, register, check in, start, withdraw, standings, compare, events, boards, duels and their
queue, seasons, private competitions, results, reports, appeals, profiles, notifications,
administration. Trading uses the normal broker routes.

The WebSocket channel `competitions` sends a snapshot, then numbered messages: `standings` (newest
wins), `event` (numbered without gaps per competition), and personal `notification` messages. After a
gap the page subscribes again and gets a new snapshot. Live standings go out at most every 2
seconds, in a match every 15 seconds.

## 4. Security, privacy, recovery

- No route sets a score, place, rating, balance or time. Results are only calculated.
- Another person's account, market, report or entry answers "not found".
- Public data has a chosen name, an avatar from a fixed list, and results. Email, journal, notes,
  practice account, positions and ledgers are never in it. With a limited profile, the profile page
  shows only the name and picture.
- Ratings, points, XP and achievements have a unique key in the database, so a repeated event can't
  pay twice.
- Accounts, standings and time continue after a restart. The policy for longer outages is in
  [METHOD.md](METHOD.md).
- Every administrative action needs a reason and is written to a log that is only added to.

## 5. Checks

| Check | Result |
|---|---|
| `pytest`, whole backend | 587 passed (56 for competitions) |
| `node --test`, interface helpers | 376 passed (21 for competitions) |
| `ruff check`, `ruff format --check`, `mypy` strict | clean |
| axe (WCAG 2.0 and 2.1, A and AA, and best practice) | one finding on 9 pages (a table that couldn't be scrolled with the keyboard), fixed; the pages are clean since |
| Phone (390 px), tablet (820 px), desktop | no page overflow on 9 pages each; buttons are at least 44 px high on touch screens |

axe finds only part of all accessibility problems, and no person used a screen reader. States always
have a word and a symbol, not only a color.

## 6. The 22 scenarios

"Browser" means real Chromium pages against a running server. Test names are in
`backend/tests/test_competition_*.py`.

| # | Scenario | Evidence |
|---|---|---|
| 1 | Toolbar | Browser: the icon is directly under Trading Challenges, the panel opens and closes, the chart is the same object after all pages |
| 2 | Registration, capacity, duplicates | `test_capacity_and_withdrawal_before_the_start`, `test_registration_shows_and_requires_the_rules`. Browser: three people joined with a code, a fourth read "All places are taken." |
| 3 | Shared market | `test_everyone_trades_the_same_market_on_an_account_of_their_own`. Browser: both players of a match were on one market with two accounts |
| 4 | Isolated accounts | the same test, `test_somebody_elses_account_cannot_be_touched` |
| 5 | Fair execution | `test_equal_orders_get_equal_fills` |
| 6 | Live ranking | `test_a_private_competition_over_rest_and_websocket`. Browser: places and scores changed while three people traded |
| 7 | Balanced scoring | `test_the_score_counts_risk_not_only_return` |
| 8 | Rule breach | `test_a_loss_limit_eliminates_one_and_the_others_go_on`. Browser: eliminated at equity $48,976.22 against a limit of $49,000, position closed, others went on |
| 9 | Ties | `test_ties_are_broken_in_the_published_order`, `test_shared_places_when_everything_is_equal` |
| 10 | End with open positions | `test_open_positions_and_orders_are_settled_at_the_end`. Browser: two of three still had a position at the end |
| 11 | Rating after a match | `test_a_finished_match_changes_both_ratings_once`. Browser: a full 12-minute match, 73.5 to 67.5 points, ratings 1500 to 1662 and 1500 to 1338. The same numbers come out of a separate calculation from the published paper |
| 12 | Repeated completion | `test_results_are_provisional_first_and_finalized_once`, `test_an_assessment_reaches_the_academy_once` |
| 13 | Lost connection | Browser: one participant left for 15 seconds; account and position were back, the market had gone on |
| 14 | Platform outage | `test_a_restart_continues_everybody_from_the_same_moment`, `test_a_long_outage_cancels_for_everybody`, `test_a_stalled_server_extends_the_round_for_everybody`. Browser: the server was stopped for about 15 seconds in the middle of a competition; everybody continued with their position from the saved moment, the end moved by the same 20 seconds for all, and the chart went on by itself |
| 15 | Private competition | `test_private_competitions_need_the_code_and_change_no_rating`. Browser: created, played and finished; no rating changed |
| 16 | Season end | `test_season_points_and_archive` |
| 17 | Future prices | `test_no_route_gives_prices_from_the_future`, `test_nothing_about_the_coming_market_is_published`. The Strategy Tester doesn't exist, so that part can't be tested |
| 18 | Manipulation | `test_results_cannot_be_sent_or_changed_by_a_client`, `test_somebody_elses_account_cannot_be_touched` |
| 19 | Ranking cache | `test_a_large_leaderboard_is_paged_and_rebuilt_from_the_records`, `test_the_stored_result_can_be_calculated_again` |
| 20 | Lessons and challenges | `test_a_loss_limit_eliminates_one_and_the_others_go_on` (the lesson and challenge named with the recorded reason), `test_an_assessment_reaches_the_academy_once`; links in the report in the browser |
| 21 | Privacy | `test_public_data_never_carries_private_data`. Browser: another person's view of a profile |
| 22 | Large leaderboard | the test of number 19 and the benchmark with 20,000 traders |

## 7. Benchmark

`python -m tests.bench_competitions 10 50 100`, on a 4-core cloud machine. Every participant holds a
position with a stop. The server advances ten times a second.

| Participants in one market | One turn, average | 95th percentile |
|---|---|---|
| 10 | 3.2 ms | |
| 50 | 14.5 ms | 15.8 ms |
| 100 | 28.4 ms | |

Live standings of one competition take 1.9 ms, settling and finalizing 17 ms. A leaderboard of
20,000 traders takes 122 ms the first time and 0.7 ms from memory. The turn must stay below 100 ms for
all running competitions together. The limit is 50 participants per competition, 100 in the
championship.

## 8. What is not there, and why

- **Strategy Tester** isn't part of SOBA yet, so there is nothing to connect. There is also no
  separate competition for automated strategies.
- **Automated trading** is not allowed by the rules, but the server can't recognize every program
  that uses the API. Only nearly identical orders of two people are found automatically.
- **Friends board**: the service can already filter a board by a list of people, but SOBA has no
  friends, so the interface doesn't offer it.
- **Brackets, teams, chat, spectating**: not built, as the specification asks for simple tournaments first.
- **Email or phone notifications**: only inside the app.

## 9. Known limits

- One server process runs everything. Several processes would need a shared queue and clock.
- Users are guest accounts, so one person can open several. Flags find patterns, but not every case.
- Administrators are named in `SOBA_ADMIN_USERS`. There is no page to manage them.
- Score bounds and weights are reasoned choices. They should be checked with real results after some
  weeks, and changed only in a new version of a definition.
- Matchmaking needs two people waiting at the same time, which will be rare at first.

## 10. Good next steps

1. Look at the first real results and adjust the bounds in new definition versions.
2. Sign-in with real accounts, which also makes friends boards possible.
3. A person should read all texts and try the pages with a screen reader.
