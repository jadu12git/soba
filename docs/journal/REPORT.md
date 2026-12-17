# Stage 7: trading journal & learning system — final engineering report

## Summary

Every practice trade now lands in a journal by itself, with the broker's own numbers, and the
learner adds the thinking: a plan before the trade, notes while it's open, and a quick or
detailed review after it closes. The journal keeps three things visibly apart: **what the
broker recorded** (read-only), **what you wrote**, and **what Soba's rule-based checks say**,
each with its evidence. Process quality is shown separately from profit, and nothing rewards
trading more or with more leverage.

It lives in the right sidebar, under Market Watch (Journal icon, `Alt+J`), with a full-screen
workspace on top of the chart (the chart, prices and orders keep running underneath).

## What a user can do

- **Automatic journal.** Each closed position becomes one entry (adds and partial closes
  included). Nothing to type. Old browser-only notes (`soba.journal.v1`) are imported once.
- **Sidebar** (`Trades`, `Notes`, `Review`): period stats, "Review N trades", sessions, current
  objective, notes on open positions (records sim time and price), quick notes with an optional
  feeling, today's plan and reflection (autosaved), and a quick review of each waiting trade.
- **Plan this trade** in the order ticket: reason, strategy/template, setup, invalidation,
  confidence, feeling, checklist. The plan is attached to the order and its first version is
  kept; edits become revisions. Optional checklist prompt before every order, which only blocks
  sending if you switch on "require every item".
- **Trade detail**: broker record, planned risk and R (or "Unavailable" and why), MFE/MAE,
  process checks, your assessment, result, observations, planned vs actual with causes, the
  timeline (broker events + your notes), screenshots, review history.
- **Chart and replay** on a separate read-only chart from the same market instance: play,
  pause, step, speed, scrub, and checkpoints that stop just before each decision, where you
  can save a reflection.
- **Reviews**: quick (plan adherence, feelings, mistake/strength tags, one lesson) or detailed
  (setup, reasons, five self-assessment questions, risk, did well/improve/action, private
  emotions, Markdown notes). Autosave: this device at once, the server after a pause, with a
  visible state (Saving…/Saved/Saved on this device/Couldn't save). Drafts survive a reload.
- **Workspace**: Overview, Trades (search, 10 filters, sorting, paging), Calendar (by practice
  date, P&L and review state per day), Daily journal (before/during/after), Trading plans
  (templates, checklist and journal settings), Playbook (setups, starters, compare), Mistakes &
  lessons (tag frequencies with denominators, suggested objective, tag management), Progress
  (objectives, weekly review, sessions). Scope: this period / all periods / all accounts.
- **Export** CSV, JSON or Markdown.
- **Learning help** (when Learning Assist is on): a guided explanation of your first reviewed
  trade, R/MFE/MAE explanations, reflection questions chosen from the trade's own events, and a
  "good decision vs good result" reminder. No AI: every text is a fixed rule.

## How it's built

See [PLAN.md](PLAN.md) for architecture and [METHOD.md](METHOD.md) for every formula.

- Backend: `journal/` (`catalog.py`, `facts.py`, `assess.py`, `text.py`, `service.py`),
  `api/journal.py` (52 routes under `/v1/journal`), broker store schema v4 (15 journal tables
  with foreign keys, unique constraints and indexes), a post-commit listener on the broker.
- Frontend: `static/journal/` (11 modules), hooks in the ticket (`planTrade`, `beforeSubmit`),
  trading (`onAccountEvent`, `openReview`, `reviewedPositions`) and per-module sidebar widths.

## Verification

| Check | Result |
|---|---|
| Backend tests | full suite passes (369 tests), incl. 30 journal service + 4 REST contract tests |
| JS tests | 310 pass, incl. 13 new journal tests (replay never leaks, drafts, autosave, Markdown escaping) |
| ruff, ruff format, mypy --strict | clean |
| Browser (Playwright, Chromium) | scenarios below, no console errors |
| axe-core (WCAG 2 A/AA) | sidebar tabs and all 8 workspace sections clean after fixes |
| Performance (2,000 journaled trades, SQLite) | list page ~100 ms, filtered text search ~90 ms, overview ~130 ms, calendar ~100 ms, trade detail ~12 ms, CSV export ~100 ms |

Browser scenarios checked end to end: journal icon directly under Market Watch; plan → trade →
automatic entry with the plan linked; quick review from the sidebar (badge count goes down);
quick note and today's plan autosave; workspace overview, trades, detail, chart, replay with
checkpoints, all sections; "Plan this trade" in the ticket attaches the plan; session start and
finish leave the open position untouched; partial close then full close = one entry
(`partial_closes=1`, `max_quantity=2`) with the position note in its timeline; automatic
screenshots at open and close (without opening the journal first); an unsaved review draft
restored after a page reload; required checklist blocks sending and cancelling sends nothing;
CSV export downloads; account reset keeps every entry (visible under "all periods"); phone
layout. Screenshots are in the project files (`soba/journal/`).

## Privacy and safety

- Every route needs the guest token; every row is filtered by its owner (tested: another user
  gets 404 for your entries, charts, attachments and account, and sees none of your notes). Writes go through the same rate limiter
  as trading, except draft autosave.
- Text is stored as text and escaped on display; the Markdown renderer escapes first. Unknown
  review fields (for example `net_pnl`) are rejected with 422.
- Images: content-checked PNG/JPEG/WebP, size and quota limits, served only to the owner with
  `nosniff`, a sandbox CSP and private caching, shown through `blob:` URLs. No public URLs.
- CSV cells that could run as spreadsheet formulas are neutralised.
- No future prices: the replay and stored charts end at the close; MFE/MAE stop at the close.

## Known limitations (honest list)

- **Guest identity only.** The journal is as private as the guest token in your browser. Lose
  the token (clear site data) and the journal is unreachable, as with the practice account.
- **Exit bar.** The candle containing the exit is a full candle, so it can show movement after
  the exit inside that bar. The chart says so.
- **Chart after a restart.** Trades closed before this feature, or whose snapshot is missing,
  can't be drawn once the market instance has changed; the detail page says why.
- **Automatic screenshots** need the chart to show that instrument at that moment, and a
  "before entry" picture is only taken if you take it yourself.
- **MFE/MAE money** is at the closed quantity; for trades that were scaled in and out it is an
  approximation (the price and R are exact).
- **Rich text** is a Markdown subset (bold, italic, headings, lists, checklists), not a
  WYSIWYG editor. Attachments to setups and days are supported by the API; the UI exposes
  uploads on trades only.
- **Sample sizes.** Tag analysis and setup comparison warn below 5 reviewed trades / 20 trades
  per setup but don't run statistical tests.
- The workspace is one long page per section; there is no saved filter view yet.

## Natural next steps

1. Stage 8 analytics and coach: the JSON export and structured review fields are ready to feed it.
2. Screenshot and attachment upload on the daily journal and playbook pages (API exists).
3. Saved trade filters and a "next unreviewed trade" button in the trade detail.
