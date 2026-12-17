# Stage 7: trading journal & learning system — plan

## What already existed

- `static/trading/coach.js` kept a tiny journal in the browser (`soba.journal.v1`: trade id →
  note + "did you follow your plan?"). It reached nobody else, was lost with the browser and
  had no link to the broker's numbers.
- The broker (`broker/`) already records everything a journal needs: positions, trades
  (closed slices), executions, orders with their `plan` snapshot, protective-order events,
  best/worst prices while open (MFE/MAE), and the account's event log.
- The right sidebar (`static/marketwatch/sidebar.js`) accepts more modules with
  `sidebar.register()`.

So the journal is built **on top of the broker's records** instead of copying numbers, and
the old browser journal is imported once and then left alone.

## Architecture

```
broker (authoritative)          journal (annotations)                 browser
──────────────────────          ─────────────────────                 ───────
positions, trades,      ──►     journal_entries (1 per closed   ──►   static/journal/
executions, orders,     post-   position, facts computed from        sidebar panel
events, MFE/MAE         commit  broker rows on every read)            full workspace
                        listener + sync() on read / startup           ticket "Plan this trade"
                                journal_plans, notes, sessions,       screenshots
                                days, weeks, tags, templates,
                                objectives, attachments, charts
```

- **One entry per closed position** (`UNIQUE(position_id)`, `INSERT OR IGNORE`). A position is
  the natural "trade" for a learner: adds, partial closes and the final exit all belong to it.
- **Financial facts are never stored in the journal.** `journal/facts.py` derives them from the
  broker rows each time (weighted entry/exit, gross, costs, net, planned risk, R, MFE/MAE,
  protection history). Reviews can't change them; the API rejects money fields in a review.
- **Creation is idempotent and robust**: the broker calls `Journal.on_broker_events` after each
  committed operation; `sync()` (on reads) and `sync_all()` (startup) catch anything missed
  (crash between commit and listener, events out of order, duplicates).
- **Charts**: at close, the trade's candles are captured from the same market instance
  (`journal_charts`), so the trade can be replayed after the market restarts.

## Stages (as delivered)

| Stage | Scope | Where |
|---|---|---|
| 7.1 | Schema v4, automatic entries, facts, list/detail API | `broker/store.py`, `journal/facts.py`, `journal/service.py`, `api/journal.py` |
| 7.2 | Reviews (quick/detailed), drafts, revisions, tags, emotions | `service.save_review/save_draft`, `catalog.py`, `review-form.js`, `autosave.js` |
| 7.3 | Pre-trade plans + revisions, checklist, notes on open positions, sessions | `create_plan`, ticket `Plan this trade`, `plan-form.js`, `panel.js` |
| 7.4 | Process checks, observations, planned vs actual, timeline, chart + replay | `assess.py`, `trade-detail.js`, `history-chart.js` |
| 7.5 | Calendar, daily journal, playbook (setups), templates | `calendar`, `day`, `templates`, `workspace.js` |
| 7.6 | Mistake/strength analysis, objectives, weekly review, overview | `assess.tag_analysis/suggest_objective`, `overview`, `week` |
| 7.7 | Screenshots, export (CSV/JSON/Markdown), legacy import, tests, docs | `capture.js`, `export`, `import_legacy`, this folder |

## Out of scope (documented, not built)

- AI coaching (Stage 8). The JSON export (`soba-journal/1`) and the structured review fields
  are the hand-off point; nothing pretends to be AI today.
- Public sharing of journal content. Everything is private to the guest user.
- A WYSIWYG editor. Long text fields accept a small, safe Markdown subset instead.
