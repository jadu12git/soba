# How competitions are calculated

The same text is available in the app (Leaderboards, "How it works") and at
`GET /v1/competitions/method`. All amounts are virtual money.

## 1. The score of one round

    score = sum(weight x component) / sum(weights that have data)        0 to 100

| Component | Usual weight | Formula |
|---|---|---|
| Net return | 40 | 0 at `return_low`, 100 at `return_high`, a straight line between (usually -10% and +10%) |
| Drawdown control | 30 | `100 - 100 x drawdown% / drawdown_zero` (usually 10%) |
| Consistency | 20 | `50 x share of active windows that didn't lose + 50 x (1 - (h - 1/n) / (1 - 1/n))` |
| Rule compliance | 10 | 100 minus the points of recorded rule breaks |

- **Return** is net of commissions and spread. Open positions count at the price they could be
  closed at now.
- **Drawdown** is the largest fall from an equity peak in percent, open positions included.
- **Consistency**: the day is cut into windows of some hours. `n` is the number of windows with a
  position, `h` the sum of the squared shares of the total movement. One lucky window gives a low
  second half. With too few windows the component has no data and its weight is shared by the
  others.
- **Compliance**: 5 for a warning, 10 for a marked break, 15 for a forced close or restriction, 20
  for a locked session.
- Every component and score is kept with 6 decimals. Screens round; comparisons don't.
- Definitions can use other weights and bounds. They are shown before registration and can't change
  afterwards, because the result stores the definition's version and fingerprint.

The stored result contains its inputs, so anybody can repeat the calculation
(`test_the_stored_result_can_be_calculated_again`).

**Several rounds**: the average of all rounds. A missed round, or one ended by a loss limit, is 0.

**Enough activity**: a definition can ask for a small number of closed trades and active windows.
Whoever has less is "not placed". No score is invented.

## 2. Places and ties

1. higher score, 2. smaller maximum drawdown, 3. higher compliance, 4. higher net return, 5. the
place is shared and the next one is skipped (1, 2, 2, 4).

Eliminated, withdrawn and disqualified participants are listed below, without a place. In live
standings the arrow compares with about one minute earlier. On the leaderboards it compares with
the start of the UTC day.

## 3. Head-to-head rating

[Glicko-2](http://www.glicko.net/glicko/glicko2.pdf) by Mark Glickman. Glicko-2 was chosen over Elo
because it also knows how *certain* a rating is, which matters when people play rarely.

- Start: rating 1500, deviation (RD) 350, volatility 0.06. `tau` = 0.5. RD stays between 45 and 350.
- One match is one rating period. Time without matches first makes the RD larger, in whole weeks.
- Both updates use the values from before the match.
- **Provisional** until 5 rated matches and an RD of 200 or less. Provisional players aren't on the
  rating board.
- Divisions: Bronze below 1200, Silver 1200, Gold 1400, Platinum 1600, Diamond 1800, Master 2000,
  Grandmaster 2200. Diamond and above also need an RD of 110 or less.
- Win 1, draw 0.5, loss 0. The *size* of the win doesn't matter. A valid result beats an invalid one
  (loss limit, leaving, not enough trading). If neither is valid, there is no contest.
- The same two people get at most 3 rated matches in 24 hours.
- The rating isn't reset between seasons.

**Matchmaking**: the allowed rating difference starts at 150 and grows by 15 each second up to
1200. The closest possible pair goes first.

## 4. Season points

A season is a calendar quarter (UTC). For a placed result among `n` placed participants:

    weight x (20 + 80 x (n - place) / (n - 1))         weight x 20 when n = 1

An assessment gives `weight x score` of the best attempt. Only the best 5 competitions count, so
more trading never beats better trading. A season is archived when all its results are final, at the
latest 8 days after its end. A later correction is written next to the archive, not over it.

## 5. What happens at the end

1. No new risk is accepted and working orders are canceled. 2. Open positions are closed by the
broker at the last price with normal costs. 3. Final account values and rule compliance. 4. Score.
5. Places. 6. Integrity checks. 7. After about a minute without open questions the result is final.
8. Rating, points and achievements, each written once under a unique key. 9. Reports.

Steps 1 to 5 give *provisional* results and are labeled that way. If a check needs a person, the
result waits up to 7 days. If nobody decided by then, it stands but doesn't count for a rating or
points. A decision can be appealed for 14 days.

## 6. Clock, orders and interruptions

- The server owns the clock: simulated time = start + elapsed real time x speed.
- An order meets the first price after the server received it, for everybody alike. A slow
  connection means a later price; that isn't corrected.
- Everybody has their own copy of the simulated order book. Nobody can use up another person's
  liquidity, and nobody moves the price.
- **You lose your connection**: the market goes on, and your stops and limits stay active.
- **The server stops**: time stops for everybody. Afterwards all accounts continue from the same
  saved moment and the end moves by the same amount. After more than 30 minutes (10 for a match) the
  competition is canceled and nothing counts.
- **The server is too slow**: time is frozen for everybody and the round is extended.

## 7. Opponents and Learning Assist

During a competition you see other people's score, return, drawdown and status. You never see their
positions, orders or trades. In a match the opponent's numbers are updated only every 15 seconds.

Learning Assist explains the score, places and limits from recorded numbers. It never says what to
trade and never guesses a feeling.

## 8. Administrators

`SOBA_ADMIN_USERS` holds the user ids of the people who may decide reviews and appeals. The id for a
trader name is in the database (run this in `backend/`):

    sqlite3 data/soba-broker.db "SELECT user_id, username FROM competition_profiles"

After a restart of the server, those people find "Reviews and appeals" at the bottom of their Trader
Profile.
