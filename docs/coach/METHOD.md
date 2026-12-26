# How the AI coach works

For readers who want to know what the coach may see, where its numbers come from and what stops it.
The plan and the picture of the parts are in [`PLAN.md`](PLAN.md).

## 1. One answer, step by step

1. The page sends your text, the records you attached, and which chart is on screen.
2. SOBA checks: do you own these records, does a running event limit the coach, is the question short
   enough, is your allowance left. Your message is stored.
3. `routing.py` picks a model by fixed rules (section 7).
4. The model gets: the instructions for the mode, a short description of the situation (server time,
   what you attached, what is allowed), and the conversation. It gets **no** record data yet.
5. It asks for tools. SOBA runs each one, checks it again, and returns the result. The page shows
   each real step ("Reading the trade").
6. It writes the answer. SOBA checks it (section 4), stores it and adds the usage.

The answer belongs to the server. Closing the page doesn't stop it; "Stop" does. After a server
restart an unfinished answer is marked as stopped.

## 2. What the coach may read

Four checks come before every tool call, in this order: the event limits (section 3), your
permission, the owner of the record, and the time.

**Permissions.** Nine switches, all off at first: charts, virtual accounts, completed trades, trading
journal, emotions and private reflections, Academy progress, challenges, competitions, memory. An
attached record is allowed for that conversation only. A private feeling is never sent because the
trade was attached; it has its own switch.

**Time.** Candles end at the moment you pressed Send. A later candle can't be requested, and future
prices don't exist: the engine makes each one when its time comes.

| Tool | Group | Permission | Modes |
|---|---|---|---|
| `search_academy_content` | general | none needed | all |
| `look_up_term` | rules | none needed | all |
| `get_lesson` | general | none needed | all |
| `calculate` | general | none needed | all |
| `get_academy_progress` | general | learning | all |
| `get_learning_objectives` | general | none needed | all |
| `get_visible_chart_data` | live | chart | general, chart |
| `get_current_market_context` | live | chart | general, chart, risk |
| `get_indicator_values` | live | chart | general, chart |
| `get_chart_drawings` | live | chart | general, chart |
| `get_account_summary` | live | accounts | general, risk |
| `check_trade_plan` | live | accounts | general, risk |
| `get_trade_details` | records | trades, journal, private notes | trade, performance |
| `record_entry_view` | records | trades | trade |
| `get_trade_chart` | records | trades | trade, performance |
| `get_trade_execution_history` | records | trades | trade, performance |
| `get_trade_plan` | records | journal | general, trade, performance |
| `list_trades` | records | trades | general, performance, strategy, development |
| `get_performance_metrics` | records | trades | general, performance, strategy, challenge, development |
| `get_risk_metrics` | records | trades | performance, risk, development |
| `get_journal_entries` | records | journal, private notes | trade, performance, development |
| `get_session_review` | records | trades, journal | performance, development |
| `get_strategy_definition` | records | journal | strategy |
| `get_backtest_results` | records | none needed | strategy |
| `get_risk_events` | records | accounts | general, risk |
| `get_challenge_rules` | rules | none needed | general, challenge |
| `get_challenge_results` | results | challenges | challenge |
| `get_competition_rules` | rules | none needed | general, competition |
| `get_competition_results` | results | competitions | competition |
| `submit_trade_review` | records | trades | trade |
| `propose_chart_notes` | live | chart | general, chart |
| `propose_improvement_plan` | records | trades | general, performance, risk, challenge, development |
| `propose_memory` | general | memory | all |
| `propose_strategy_draft` | records | journal | strategy |
| `propose_exercise` | exercise | none needed | all |

There is no tool that places, changes or closes an order, and none that reads another person's
records. A test reads the coach's source and fails if it ever calls such a method of the broker
(`test_no_code_path_from_the_coach_to_an_order`).

**Tools whose name starts with `propose_`** write a card. Nothing else changes until you press the
button on it, and then SOBA checks the content once more. `submit_trade_review` and
`record_entry_view` store text in the conversation only.

## 3. During challenges and competitions

The server works out the level from your open entries, for every answer and again for every tool.
Another mode, an old conversation or a new one changes nothing. The table is
`content/assistance.json`:

| Situation | Level | What still works |
|---|---|---|
| Challenge you built yourself | full | everything you allowed |
| Official challenge | general concepts | ideas, lessons, exercises, rules |
| Unranked competition | general concepts | the same |
| Ranked competition or assessment | rules only | terms and published rules |
| Head-to-head match | none | the coach is off until it ends |

In an official challenge you can still ask about your *other* accounts. In a competition the limit
covers everything. Messages from before the event are not sent along while it runs.

## 4. Checks after the answer

- **References.** `[[trade:...]]` stays only if a tool returned that record in this conversation.
- **Numbers.** Every number above 12 is looked up in the tool results, your own words and earlier
  checked answers; rounding is allowed. Numbers that aren't found are listed under the answer: "Not
  from SOBA's data, so check them yourself". An invented example is fine, but you can see that it
  is one.
- **Wording.** Instructions to trade, promises, forecasts and pressure to win money back are marked
  above the answer. On a card they are refused, and the model has to write it again.

These checks find wrong numbers and links. They can't tell whether an explanation is good.

## 5. Trade reviews without hindsight

In the mode Trade review the first call returns only what was known at the entry: plan, order, stop,
size, and candles that were complete then. The exit, the result and later candles are **locked on the
server** until the coach has written down its view of the entry. That text is shown to you unchanged,
as the first part of the review.

A review has ten parts: summary, original reasoning, market context, risk management, execution
quality, trade management, decision quality, strengths, improvements, next step. Figures come from
the broker. Process against outcome is decided by the rules of
[`docs/analytics/METHOD.md`](../analytics/METHOD.md), so a sound loss stays a sound loss. Words such
as "obviously" or "should have known" are refused.

If you wrote no plan, the review says that your reasons aren't recorded. It isn't allowed to guess.

## 6. Performance, plans, memory

- **Figures** come from `/v1/analytics`. Below 20 trades the answer has to say that the sample is small.
- **Patterns** are the fixed rules of the analytics. The coach may explain them, not add new ones.
- **Improvement plans** use one of seven measures, each a documented journal check. SOBA counts the
  measurable trades after you accepted. Fewer than 5 is "too early to say". Profit is never a target.
- **Daily, session and weekly reviews** and **Personal Development** are calculated without AI.
- **Memory** holds only what you accepted, with where it came from. You can read, change, export by
  copying, delete, switch it off, and choose how long it is kept. Health and character are refused.

## 7. Models, limits, cost

A question is *deep* in the modes chart, trade, performance, strategy and development, with a trade,
session, strategy or performance figures attached, or when it is longer than 700 characters. Everything else uses the light model, and so does everybody whose daily number of deep answers
is used up. Adding a provider means writing one class with one method (`Provider.stream`).

Limits per answer: 4,000 characters of question, 48,000 of conversation (older messages become an
outline written by a fixed rule), 14 tools, 16,000 characters per tool. Per person: 8 questions a
minute and a daily allowance. For everybody: 4 answers at once and a monthly allowance. Each answer
stores tokens, model, time to the first word and total time, never the text a second time.
`GET /v1/coach/admin/usage` shows sums, and no person's questions.

SOBA contains no prices. Cost appears only if the operator enters them in `SOBA_AI_PRICES`.

## 8. When something is missing

No provider, an outage, a limit, a timeout: each has its own sentence, your question is kept, and
calculators, checklists, glossary, reviews and plans stay available. They are labelled as "without
AI", because they are. Trading and the charts don't depend on the coach.

## 9. Text that isn't an instruction

Notes, plans and names that people typed are data. They reach the model inside marked blocks with the
instruction to quote and never follow them. That lowers the risk but can't remove it, so the real
protection is elsewhere: even a model that obeys such a note finds no tool that could trade, write
or read other people's records. The tests use a scripted model that *does* obey.

## 10. What is stored

`coach_*` tables (schema v9): settings and permissions, conversations, messages, cards, memories,
plans, reviews, usage, feedback and an audit of tool names and record ids. No candles and no copies
of money. Deleting a conversation deletes its messages, cards and feedback. The provider's own
retention is separate: see the README.
