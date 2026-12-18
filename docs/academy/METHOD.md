# Trading Academy — method

Every rule the Academy uses to grade, reward and recommend. The code is the source of truth;
file names are given so each rule can be checked. Nothing here reads a trade's profit, an account
balance, a trade count or time spent in the app.

## 1. Content

- Curriculum: `academy/content/curriculum.json` (version `2026.12-1`, schema 1): 10 modules,
  paths (`beginner`, `developing`, `experienced`), levels, achievements, diagnostic.
- Lessons: one JSON file each in `content/lessons/`, validated by pydantic models in
  `academy/schema.py` (unknown fields are rejected). Sections follow the stages
  introduction → concept → visual → guided → independent → summary; introduction, concept,
  independent and summary are required.
- Status: `draft`, `review`, `published`, `archived`. Only published lessons are shown as
  available; planned lessons are listed by title as "planned".
- Content version = curriculum version + a hash of all content files. Progress rows store the
  lesson version they were earned on.
- Validation (`python -m soba.academy.validate`; the catalogue also refuses to load invalid
  content, so a broken lesson is never served): unique ids, every
  prerequisite exists and the prerequisite graph has no cycles, every exercise kind, diagram,
  calculator and glossary reference exists, every question has a valid answer, every lesson has
  its required stages and something in "independent" to grade.

## 2. Questions

Kinds: single choice, multiple choice (all that apply), true/false, numeric (with tolerance and
unit), ordering, matching. Public views never include `answer`, `explanation` or option
feedback (`catalog.public_question`, tested). Grading is in `evaluate.question`:

- single / true-false: exact.
- multiple: score = (correct picks − wrong picks) / correct options, floored at 0; passed only
  when exactly right.
- numeric: passed when |answer − expected| ≤ tolerance.
- ordering: fraction of positions right; passed when all are.
- matching: fraction of pairs right; passed when all are.

Answers are idempotent with a client key (the same submission is stored once). Hints are given
one at a time. On practice items "show answer" is offered after 2 wrong submissions
(`REVEAL_AFTER`); revealed items earn no XP.

## 3. Scenarios (charts for exercises)

`academy/scenarios.py`. Every exercise chart is produced by SOBA's own `PriceProcess` with an
educational instrument, then aggregated by the normal `CandleAggregator`. To show a concept the
generator **selects** engine paths (from successive seeds) that satisfy an objective rule; it
never draws prices by hand. Seeds are `HMAC(master secret, "academy", exercise, variant, draw)`.

Conventions stated to the learner:

- **Swing high**: a high above the highs of the 3 candles on each side; *confirmed* only once
  those 3 later candles exist. Swing lows mirror it.
- **Uptrend**: the last three confirmed swing highs rise and the last three swing lows rise.
  Downtrend: both fall. Anything else: no clear trend.
- **ATR**: mean true range of the last 14 visible candles; used to size tolerances.
- **Resistance zone**: 3+ confirmed swing highs whose highs lie within one ATR (support mirrors).
- **Confirmed breakout**: a candle closes beyond the zone by at least 0.25 ATR.

Answers are computed from the visible candles only. Candles after the visible window
(`reveal`) and the expected answer (`key`) are sent only after submission. Each new attempt
gets a new variant, so a retry is a different market history (Scenario 11).

## 4. Exercises (`evaluate.exercise`)

Each returns a verdict, score, the learner's submission in words, criteria met or missed, the
expected answer (once submitted) and an explanation.

| Kind | Passed when |
|---|---|
| candle_ohlc | open, high, low, close markers and bullish/bearish all right |
| trend_classify | matches the trend rule above |
| swing_mark | at least N marks each within 1 candle and a tolerance of a confirmed swing, at most 1 extra mark |
| zone | overlaps the turning points, centred within 0.75 ATR of them, width ≤ max(core + ATR, min(core + 3 ATR, 40% of the chart range)) — a reasonable range, never an exact pixel |
| trendline | through two swing points on the right side, with price mostly on the correct side between them |
| breakout_check | identifies whether a confirmed breakout happened and where |
| position_size | equals SOBA's broker sizing (`broker/calc.py`: risk per unit incl. costs, quantity step, minimum); if the minimum quantity already exceeds the budget the right answer is "don't place this trade (0)" |
| reward_risk | reward ÷ risk within tolerance |
| trade_stats | win rate / average win / loss / expectancy computed from the given trades |

## 5. Calculators (`academy/calculators.py`)

position size, planned risk, reward:risk, R-multiple, margin, drawdown recovery, expectancy,
break-even win rate, transaction cost, losing-streak probability, compounding. Instrument maths
(contract size, tick value, quantity step, margin) comes from the broker's instrument specs.
Every result explains its formula and inputs; inputs are validated with clear errors.

## 6. Lesson completion

A lesson completes when the learner reaches its last section **and** scores at least
`pass_pct` (default 70%) on the "Your turn" (independent) items, best attempt of each item
counting. A lesson with no graded independent items completes on reaching the end.

## 7. Assessments

Module checks and the diagnostic draw fixed question sets. Answers are hidden until the whole
check is submitted; it is submitted once per attempt; unanswered items score 0. Pass mark
`pass_pct` (default 70%). The diagnostic is never "failed": it only suggests weak skills and
locks nothing.

## 8. Mastery (`academy/mastery.py`)

Per skill (10 skills), from evidence rows written by graded answers, exercises and lab tasks:

- item score = mean of its last 3 attempts (improvement counts; one lucky answer doesn't);
- item weight = content weight × (1 + 0.5 × (difficulty − 1)) × kind factor (exercises and lab
  tasks ×1.5);
- estimate = weighted mean × 100;
- fewer than 3 distinct items → "insufficient evidence" (the provisional value is shown as such);
- bands: ≥85 strong, ≥70 proficient, ≥40 developing, else beginning.

Mastery is "curriculum mastery inside SOBA", never real-world competence. XP, streaks, profits
and time spent are not inputs.

## 9. XP, levels, achievements

One reward per key, enforced by a unique database key `(user, key)`, so duplicates are
impossible even under retries or concurrent requests (Scenario 10):

| Rule | XP |
|---|---|
| lesson completed (once per lesson) | 50 |
| first correct answer to an item (× difficulty 1–3, once per item) | 10 |
| passing an exercise in a new scenario (up to 3 per exercise) | 5 |
| reflection completed (once each) | 15 |
| module check passed (once per module) | 100 |
| diagnostic completed (once) | 20 |
| lab completed (once per lab) | 75 |
| correct answer to a due review item (once per item per day, max 10/day) | 5 |

Levels need XP **and** learning: Explorer (0), Apprentice (300 XP, 3 lessons), Analyst (900, 8
lessons, 1 check), Practitioner (1800, 13 lessons, 3 checks), Advanced Learner (3000, 17 lessons,
5 checks). Achievements (11) are declared in `curriculum.json` with a rule (`lessons_completed`,
`module_completed`, `exercises_passed`, `assessment_passed`, `labs_completed`, `lab_completed`,
`learning_days`, `curriculum_completed`) and are unlocked once.

## 10. Learning days

A learning day is a local calendar date (profile time zone) with a completed lesson, a correct
answer, a review or a completed reflection. The current streak counts consecutive days ending
today, or yesterday if today has no activity yet. A break restarts the count and never reduces
XP or mastery. Streaks can be hidden.

## 11. Spaced review

Leitner boxes with intervals 1, 2, 4, 8, 16 days. A missed item enters box 1; a correct answer
moves an item up one box; a wrong one sends it back to box 1.

## 12. Recommendations

Fixed rules, each stored with its evidence and shown with it:

- an item missed repeatedly → its lesson or the review queue;
- mistake tags the learner chose in **reviewed** journal entries (at least 2 entries): risk-limit
  tags → Position sizing lesson and Risk lab; stop-loss tags → Stop loss & take profit; plan
  tags (ignored plan, off strategy, overtrading, FOMO, revenge, chased…) → Trading discipline
  lesson and Discipline lab.

They never suggest trades or market positions and never infer feelings or motives. Each can be
opened, saved or dismissed; personalisation can be switched off (then only the next lesson on
the path is suggested).

## 13. SOBA Labs

- **Exercise labs** (charts, structure, risk, performance): a set of generated exercises;
  complete when each task is passed.
- **Order Execution Lab**: SOBA's real broker on a private market (`lab-<session>`) whose clock
  is paused; time moves only with Advance (+10 s, +1 min, +5 min, +15 min). Tasks are checked
  from the broker's own orders and positions: a buy limit below the ask for 2 contracts; a stop
  loss below and take profit above the entry once it fills; a partial close; a sell stop below
  the bid, then cancelling it.
- **Trading Discipline Lab**: a written plan (SBX only; buy only after a 5-minute close above a
  level; a stop on every entry; planned loss ≤ 100 USD; at most one entry). The level is set
  from the session's own ATR (1 or 3.5 ATR above the last close by variant), so the condition
  may never happen; not trading is then the disciplined result. On finish each rule is checked;
  the simulated P&L is shown separately and does not change the result (Scenario 12).
- **Isolation**: separate database and broker instance, separate markets, ownership checks on
  every call, lab orders limited to the lab's symbol and account, at most 3 active sessions,
  idle sessions expire after 6 hours. The journal and analytics listen only to the personal
  broker.
