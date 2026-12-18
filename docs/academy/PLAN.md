# Stage 9: Trading Academy — implementation plan

Status: implemented on branch `claude/project-thread-wvo8ya` (2026-12-18).
Rules and formulas: [METHOD.md](METHOD.md). What was built and verified: [REPORT.md](REPORT.md).

## Principles

1. **Reuse, don't duplicate.** Academy charts come from SOBA's own market engine
   (`market/engine.PriceProcess` + `CandleAggregator`); labs run SOBA's real `Broker` on real
   `MarketRuntime`s; sizing and risk maths call `broker/calc.py`; the sidebar is the existing
   `marketwatch/sidebar.js`. Nothing is a frontend imitation.
2. **Server-authoritative.** Answers, keys, scenario seeds and future candles stay on the server.
   XP, mastery, achievements, levels and streaks are computed on the server from stored records.
3. **Education, not advice.** Every chart is labelled simulated. Mastery comes only from graded
   answers, exercises and lab tasks, never from profit, balances, trade counts or time spent.
4. **Honest scope.** Content that isn't written yet is listed as *planned*, with its reason; it
   is never shown as available.
5. **Optional and non-blocking.** Onboarding can be skipped, no lesson is ever locked, and the
   market, orders and positions keep running while the Academy is open.

## Stages (as built)

| Stage | Scope | Where |
|---|---|---|
| 9.1 Foundation | Sidebar icon (4th, after Analytics), compact panel, full workspace, versioned curriculum, typed lesson schema, progress persistence, optional onboarding | `academy/schema.py`, `catalog.py`, `validate.py`, `static/academy/panel.js`, `workspace.js`, `index.js` |
| 9.2 Content | 17 published lessons in 8 modules (fundamentals, charts, structure, execution, risk, decisions, performance) + 37 planned lessons listed by title; 54-term glossary; 30 contextual-link keys | `academy/content/*.json` |
| 9.3 Interactive learning | Six question types, nine exercise kinds, education chart (candles/bars/line/Heikin Ashi, timeframes, point/zone/line marking, accessible table input), 10 SVG diagrams, 11 calculators | `evaluate.py`, `scenarios.py`, `calculators.py`, `static/academy/chart.js`, `items.js`, `diagrams.js` |
| 9.4 Assessment & mastery | Module checks and diagnostic (answers hidden until submitted), explainable results, evidence-based mastery, spaced review | `service.py`, `mastery.py`, `drills.py` |
| 9.5 SOBA Labs | 4 exercise labs, Order Execution Lab and Trading Discipline Lab on an isolated broker with private stepped markets; 3 labs planned | `labs.py`, `content/labs.json`, `static/academy/labs.js` |
| 9.6 Progress & motivation | Idempotent XP, 5 levels, 11 achievements, local-day learning streaks without penalties, certificates of module completion | `mastery.py`, `service.py` |
| 9.7 Personalisation | Rule-based recommendations from repeatedly missed items and the learner's own journal mistake tags; accept / save / dismiss / disable | `service.py` (`JOURNAL_RULES`) |
| 9.8 Integration | "Learn" links in Analytics explanations (`soba:learn` event, `academy.learn(key)`), Alt+A shortcut, `window.soba.academy` | `static/analytics/explain.js`, `static/demo.html` |
| 9.9 Validation | Content validator, unit/API/JS tests, browser E2E, report | `tests/test_academy*.py`, `tests/js/academy.test.mjs`, REPORT.md |

## Storage

Main database (schema v6) gets `academy_*` tables: profiles, progress, attempts, evidence, xp,
achievements, days, reviews, recommendations, bookmarks, notes, labs, certificates. Lab accounts,
orders and fills live in a **separate** database (`SOBA_ACADEMY_LAB_DB`, default
`data/soba-academy-labs.db`) owned by the lab broker.

## Not in this stage (planned)

- The 37 planned lessons (technical analysis, strategies, advanced concepts, and the rest of each
  module) and three labs (technical, volatility, strategy).
- A human content review: lessons are self-reviewed against SOBA's code and marked so.
- Strategy Tester integration (the tester doesn't exist yet).
