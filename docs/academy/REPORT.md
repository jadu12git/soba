# Stage 9: Trading Academy — engineering report

Status: implemented and verified on branch `claude/project-thread-wvo8ya` (2026-12-18).
Plan: [PLAN.md](PLAN.md). Every rule and formula: [METHOD.md](METHOD.md).

## 1. Summary

- **Right sidebar**: a graduation-cap icon, 4th under Market Watch, Journal and Analytics, opens
  a compact **Academy** panel (welcome/onboarding card, level and XP, published-lesson
  progress, continue/start here, recommended, daily practice, review due, saved, links to Labs,
  Glossary, Achievements, and "Open full Academy"). Alt+A. It reuses the shared sidebar
  container: one module at a time, the chart is never re-created, and collapsing gives the
  chart its width back.
- **Workspace**: Overview, Learning path, Courses, SOBA Labs, Assessments, Skill mastery,
  Review, Achievements, Glossary, plus the lesson player and onboarding. It sits over the page;
  prices, orders and positions keep running ("The market keeps running while you learn").
- **Curriculum**: 10 modules; 17 published lessons with real content (fundamentals, charts,
  market structure, execution, risk, decisions, performance) and 37 planned lessons listed by
  title and marked *planned*. 54 glossary terms, 30 contextual "Learn" links.
- **Lesson player**: staged sections with progress bar, saved position (resume after refresh),
  bookmarks, notes, inline glossary, 10 SVG diagrams, formula blocks, misconception blocks,
  calculators, and an **education chart** (candles, bars, line, Heikin Ashi with a note that its
  values aren't tradable; timeframe regrouping; point, zone and line marking; an accessible
  candle table with keyboard input; faded "what happened next" candles after submission).
- **Exercises**: 6 question kinds, 9 exercise kinds graded by an explainable engine (verdict,
  criteria, expected answer, explanation, glossary link), hints, "new scenario" retries on fresh
  engine-generated charts, attempt history.
- **Assessments**: module checks and a diagnostic; answers never sent before submission.
- **Mastery / XP / levels / achievements / learning days / spaced review / recommendations /
  certificates**: all server-side, rules in METHOD.md.
- **SOBA Labs**: 4 exercise labs, the **Order Execution Lab** and the **Trading Discipline Lab**
  on SOBA's real broker with a separate database and private stepped markets; 3 labs planned.
- **Integration**: Analytics metric explanations get a "🎓 Learn" button that opens the matching
  lesson (`soba:learn` event / `window.soba.academy.learn(key)`).

## 2. Verification

| Check | Result |
|---|---|
| `pytest` (whole backend) | 454 passed |
| `node --test backend/tests/js/*.test.mjs` | 334 passed (8 new Academy tests) |
| `ruff check`, `ruff format --check`, `mypy src` (strict) | clean |
| Content validator | 0 problems in the shipped curriculum |
| Browser E2E (Playwright, Chromium, 1440×900) | full learner journey with 0 console errors |
| Phone size (390×844) | workspace and lesson player usable, no horizontal overflow |

Academy test files: `tests/test_academy_content.py` (content validation, every exercise solvable
and wrong answers rejected over 6 variants, no answer leaks, determinism and no future candles,
zone tolerance, calculators), `tests/test_academy.py` (progress, idempotent XP, hints/reveal,
variants, assessments, mastery, streaks, review, recommendations, privacy, labs isolation and
rules-over-profit), `tests/test_academy_api.py` (auth, REST flow, validation problems, lab never
touching the personal account), `tests/js/academy.test.mjs` (UI model maths).

## 3. The 14 mandatory scenarios

| # | Scenario | How it was verified | Result |
|---|---|---|---|
| 1 | Academy navigation | Browser: rail is Market Watch, Journal, Performance analytics, Trading Academy; each shows alone in the shared panel; chart width 1349 → 1010 open → 1349 collapsed | Pass |
| 2 | Beginner journey | Browser: onboarding → Overview → Courses → Candlestick anatomy completed with questions and an exercise; XP toasts, level card, mastery evidence. Tests: `test_lesson_completes_once_and_awards_xp_once`, `test_full_lesson_flow_over_rest` | Pass |
| 3 | Chart exercise, reasonable zone | `test_zone_answers_accept_a_reasonable_range_not_an_exact_position` (zone nudged off the turning points still passes); browser chart marking with clicks | Pass |
| 4 | Incorrect answer | Browser: wrong OHLC answer shows criteria, expected answer and a glossary link; tests `test_hints_and_reveal_rules`, `test_exercise_new_variant_each_attempt_and_resubmit_is_stable` (attempt history kept) | Pass |
| 5 | Risk exercise | `test_position_size_uses_broker_rounding_and_no_trade` (broker `calc.py` sizing, and "don't place this trade" when the minimum quantity exceeds the budget); calculators test | Pass |
| 6 | Order Execution Lab | Browser: limit order, SL/TP, partial close on the lab account; task checklist updates from broker events with explanations. Tests: `test_execution_lab_uses_the_real_broker_and_is_isolated` (all 4 tasks, personal snapshot unchanged) | Pass |
| 7 | No-trade decision | Browser: Discipline Lab finished without trading → "You followed the plan"; `test_discipline_lab_rewards_rules_not_profit` | Pass |
| 8 | Recommendation | `test_journal_tags_drive_recommendations_without_reading_money` (reviewed journal tags → Position sizing lesson + Risk lab, with evidence), `test_recommendations_from_missed_items_can_be_dismissed_and_disabled` | Pass |
| 9 | Progress persistence | Browser: lesson at section 3 of 5 → close → page reload → reopens at section 3 of 5 | Pass |
| 10 | Duplicate rewards | `test_lesson_completes_once_and_awards_xp_once`, `test_answers_are_idempotent_with_client_key_and_xp_needs_a_correct_answer` (unique `(user, key)`) | Pass |
| 11 | Scenario variation | `test_exercise_new_variant_each_attempt_and_resubmit_is_stable`, `test_scenarios_are_deterministic_and_never_leak_future_candles`, `test_public_views_never_contain_answers` | Pass |
| 12 | Learning vs profit | `test_assessment_follows_the_rules_whatever_the_profit`: plan followed with a −80 USD result passes; +950 USD with no stop and an early entry fails | Pass |
| 13 | Active personal position | Browser: personal SBX position opened, execution lab run (orders, SL/TP, partial close), personal positions and balance identical afterwards | Pass |
| 14 | Privacy | `test_learners_cannot_see_each_others_records` (notes, attempts, bookmarks, XP), `test_lab_orders_cannot_target_other_symbols_or_accounts`, API auth test | Pass |

Bugs found by the browser run and fixed: onboarding answers were rejected by the API model
(422); a lab action replaced the session view with the lab card (empty chart, "reading 'kind'"
error); the lab order form overflowed its column; swing feedback sentences ran together; an
empty "Expected:" line on unanswered assessment items; a lab completion toast was labelled as an
achievement.

## 4. Limitations (honest list)

- **Content volume**: 17 of 54 listed lessons are published; the rest are planned and shown as
  such. Technical analysis, strategies and advanced modules have no published lessons yet.
- **Content review**: lessons are self-reviewed against SOBA's code; a human review is pending
  and the Overview says so.
- **Labs**: technical, volatility and strategy labs are planned. The Strategy Tester doesn't exist
  yet, so nothing links to it.
- **Lab markets** use the instrument's normal behaviour; there is no "news spike" or regime
  switch inside a lab yet.
- **Certificates** are module-completion records inside SOBA, not external credentials.
- **Mastery** is curriculum mastery inside SOBA and says so; it is not a measure of real-world
  trading skill.
