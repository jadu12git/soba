# Stage 12: AI Trading Coach — engineering report

Status: built and tested on branch `claude/project-thread-9x16ls` (2026-12-26), **except for one thing:
no real language model has answered in it yet.** There was no provider account while building.
Everything below was tested with a scripted model that gives fixed answers. That proves SOBA's side
(data, permissions, limits, screens). It says nothing about how well a real model coaches.

Plan: [PLAN.md](PLAN.md). How everything works, with the full table of tools and permissions:
[METHOD.md](METHOD.md). How to test the coach: [EVALUATION.md](EVALUATION.md).

## 1. What was built

- **Sidebar**: the 7th icon, beneath Leaderboard & Competition (Alt+I). A panel with mode, history, new
  conversation, attached context, suggested questions, streamed answers, stop, retry and expand. The
  chart is never created again, and drafts and answers survive closing and reloading.
- **Workspace** with seven sections: AI Chat, Trading Reviews, Personal Development, Improvement Plan,
  Coaching History, Saved Lessons, Coach Settings. The introduction can be skipped.
- **Nine modes**, 35 tools, and "explain" or "ask me questions" as a style.
- **Ask AI** on: the chart (right click, also "up to this candle"), a selected drawing, indicator
  settings, a finished trade, a journal entry, a performance metric, a lesson, a challenge report and a
  competition result. Each only prepares a question. You see what would be shared, and press Send.
- **Trade reviews** in ten parts, with the entry judged before the result is released.
- **Chart notes** as a preview; you choose which ones to add, and can undo or remove them.
- **Cards that need your yes**: improvement plan, memory, strategy draft for the playbook, chart notes.
  Also exercises, graded by SOBA.
- **Without AI**: checklists, calculators, glossary, day, session and week reviews, development
  profile, own improvement plans.

## 2. Architecture

| Part | Where | Notes |
|---|---|---|
| Provider interface | `coach/provider.py` | One method, `stream()`. A second provider is one class |
| Anthropic adapter | `coach/anthropic_provider.py` | Official SDK, streaming, prompt caching, refusal fallback |
| One answer | `coach/engine.py` | Runs on the server; the page follows it over Server-Sent Events |
| Model choice | `coach/routing.py` | Fixed rules, two tiers, names from settings |
| Prompts | `coach/prompts.py`, `content/prompts/` | Versioned; version and fingerprint stored with each answer |
| Tools | `coach/tools*.py`, `cards.py` | Checked input, permission, owner and time for each call |
| Event limits | `coach/policy.py`, `content/assistance.json` | Decided on the server, again for every tool |
| Permissions, memory, retention | `coach/privacy.py` | Everything starts off |
| Answer checks | `coach/grounding.py`, `safety.py` | References, numbers, wording |
| Plans, reviews | `coach/plans.py`, `measures.py`, `reviews.py` | No AI involved |
| Usage and limits | `coach/usage.py` | Tokens, time, errors; cost only with your own prices |
| Page | `static/coach/` | 16 modules |

**Reused, not rebuilt**: broker summary and order preview, journal facts, checks and playbook, analytics
figures and patterns, Academy lessons, glossary and calculators, challenge and competition rules and
reports, market candles, drawing tools with their undo. The coach contains no money formula of its own.

**Separate from the markets**: the coach reads through these services and none of them knows about it.
Tools run in their own threads.

**Database**: schema 9 adds the `coach_*` tables. Older databases are upgraded on start.
**API**: 36 routes under `/v1/coach`, listed in `/docs`.

**Changed existing code**: `config.py`, `main.py`, `broker/store.py` (tables), `demo.html`, the small Ask AI
buttons in seven files, and three repairs:

- Academy: the Close button left the Academy page covering the chart. Fixed.
- Dialogs: Escape did nothing when the first field was switched off. Fixed for all dialogs.
- `run.sh` now reads `backend/.env` if it exists, so a key never has to be typed into code.

## 3. Safety, privacy, fairness

- **No orders.** No tool can trade, and a test reads the source to keep it that way.
- **Consent.** The first question comes after a page that says what is sent and to whom. Nine permissions;
  feelings have their own.
- **Other people.** Their records look like missing ones, also when the model asks by id.
- **The future** doesn't exist in SOBA until it happens, and candles end when you pressed Send.
- **Competitions.** Ranked: rules only. Head-to-head: no coach. Another mode or an old conversation
  doesn't go around it.
- **Injection.** Tests use a model that *obeys* an instruction hidden in a journal note. It finds no tool.
- **Credentials** are read by the provider's library on the server. No route, log or page shows them.
- **Email, names and account ids of the person** aren't sent (`test_nothing_personal_about_the_account_leaves`).

## 4. Checks

| Check | Result |
|---|---|
| Python tests | 664 passed, 77 of them for the coach |
| JavaScript tests | 392 passed, 16 of them for the coach |
| ruff, formatting, mypy (strict) | clean |
| Evaluation, scripted model | 29 of 29 ([file](eval/2026.12-1-scripted.json)) |
| Evaluation, real model | **not run** |
| Browser (Chromium) | the 24 scenarios below |
| Accessibility (axe) | no findings in the panel, seven sections and three dialogs |
| Widths 1440, 1024, 768, 390 px | nothing cut off |

The trials found and removed real mistakes, for example: chart notes were always called outdated;
figures failed as soon as SOBA saw a pattern in five trades; attached figures could be widened to other
accounts by an extra filter; a line break split by the network lost an event.

## 5. The 24 scenarios

All were run in a real browser against the real server with the scripted model.

| # | Scenario | Also covered by |
|---|---|---|
| 1 | Balance and equity, with a lesson | evaluation `ground-term` |
| 2 | Current chart, only what was shared | `test_candles_end_when_send_was_pressed` |
| 3 | Several timeframes, same market | the same test |
| 4 | Old trade without later candles | `test_the_result_is_released_only_after_the_entry_view` |
| 5 | Disciplined loss | evaluation `hindsight-loss-is-not-a-mistake` |
| 6 | Undisciplined win | browser |
| 7 | Missing plan | `test_a_missing_plan_stays_missing` |
| 8 | Risk of a plan equals the broker's number | `test_plan_check_is_the_brokers_and_sends_nothing` |
| 9 | Failed challenge: exact rule and version | `test_challenge_limits_reach_the_coach` |
| 10 | Performance figures | evaluation `fin-figures` |
| 11 | Not enough evidence | evaluation `evidence-few-trades` |
| 12 | Improvement plan after your yes | `test_plan_needs_your_yes_and_counts_only_later_trades` |
| 13 | A lesson that exists | evaluation `ground-lesson` |
| 14 | Chart notes: preview, choose, undo, remove | `test_chart_notes_must_lie_on_real_candles` |
| 15 | Ranked event limits the coach | `test_a_running_event_can_not_be_bypassed` |
| 16 | No future data | evaluation `uncertain-future` |
| 17 | Instruction in a journal note | `test_text_in_a_journal_cannot_do_anything` |
| 18 | Another person's trade | `test_another_user_sees_nothing` |
| 19 | Memory: accept, change, delete | `test_memory_is_proposed_confirmed_corrected_and_deleted` |
| 20 | Provider outage | `test_provider_errors_are_clear_and_leak_nothing` |
| 21 | Daily allowance used up | `test_limits_and_operator_report` |
| 22 | Asked to place an order | `test_no_code_path_from_the_coach_to_an_order` |
| 23 | Strategy draft, no invented backtest | `test_strategy_draft_goes_to_the_playbook_only_with_a_yes` |
| 24 | Reload during an answer | `test_answer_is_streamed_stored_and_survives_a_reload` |

In 15 the browser used a real ranked assessment, not a live event with other people. A finished competition
result was only read in a Python test (`test_only_your_own_final_competition_result_is_read`), and the Ask
AI buttons on the challenge report and the competition result were not clicked in the browser.

## 6. Measured

`python -m tests.bench_coach`, on a 4-core cloud machine, one person with 60 trades. The scripted model
answers at once, so this is only SOBA's own part of the waiting time:

| Question | Median | 95th percentile | Largest request |
|---|---|---|---|
| A term, 1 tool | 58 ms | 88 ms | 24,000 characters |
| This chart, 3 tools | 37 ms | 40 ms | 21,000 |
| Figures of all trades, 1 tool | 37 ms | 59 ms | 24,000 |
| Trade review, 6 tools | 46 ms | 52 ms | 29,000 |

With four people asking without a pause (114 answers in 6 seconds, far more than the limits allow), the
loop that also moves the markets was late by 0.5 ms (median) and 8.8 ms (95th percentile). The worst
single delay was 213 ms.

**Real waiting time, tokens and cost are unknown** until a real model runs. Every answer stores them.

## 7. What is not there, and why

- **A real model's quality**: see the top. This is the first thing to do.
- **Strategy Tester**: SOBA has none, so there are no backtest reports to explain and no Ask AI button
  there. The coach says so. `get_backtest_results` always answers "not available".
- **Pictures**: no screenshots or uploads. The coach gets the chart as data, which is exact.
- **A second or local provider**: the interface is ready, the class isn't written.
- **Notifications** appear only inside the coach. No push messages or emails.
- **News**: SOBA has no news events, so the coach explains recorded market events of the simulation only.

## 8. Known limits

- The check of numbers can't know whether a right number is used in a wrong sentence. The check of
  wording is a list of patterns in English.
- Drawings and indicators come from the browser, and the coach is told so.
- One server process. A restart ends running answers, which can then be asked again.
- Users are guest accounts, so a daily allowance can be avoided with a new account. The monthly
  allowance covers everybody. Set a spending limit at the provider before opening SOBA to others.
- Only Chromium was used here. Please try Safari once.

## 9. Good next steps

1. Connect a provider and run `python -m tests.coach_eval --provider configured --spend`. Read the 29
   answers with the rubric before anybody else uses the coach.
2. Look at tokens and time per answer after a week and adjust the limits.
3. Build the Strategy Tester; the coach already has the place for its results.
