"""Durable storage for brokerage records (SQLite).

SQLite ships with Python, needs no server, and gives real ACID transactions, so every financial
operation is written all-or-nothing. The schema mirrors the Postgres design (TEXT decimals there
become NUMERIC), so moving to Postgres later changes this file only.

Rules enforced by the database itself, not just by Python:

* one open position per account and instrument (netting): partial unique index;
* one fill per order per market event: UNIQUE(order_id, quote_seq) on executions;
* one ledger entry per idempotency key, and gap-free ledger/event sequences per account;
* foreign keys between accounts, periods, orders, executions, positions and trades.

Money and quantities are stored as decimal TEXT, never REAL.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path
from typing import Any

from soba.broker.models import (
    Account,
    AccountStatus,
    AccountType,
    Execution,
    LedgerEntry,
    LedgerType,
    Order,
    OrderRole,
    OrderStatus,
    OrderType,
    Position,
    RiskSettings,
    Side,
    TimeInForce,
    Trade,
    Trailing,
)
from soba.coach.schema import COACH_SCHEMA
from soba.settings.schema import SETTINGS_SCHEMA

SCHEMA_VERSION = 10  # 2: executions unique per (order, quote, price level); 3: watchlists;
# 4: trading journal (journal_* tables; see soba/journal/service.py);
# 5: performance analytics (analytics_* tables; see soba/analytics/);
# 6: trading academy (academy_* tables; see soba/academy/service.py)
# 7: trading challenges; 8: competitions (competition* tables; see soba/competitions/)
# 9: AI coach (coach_* tables; see soba/coach/schema.py)
# 10: settings, sessions, practice markets (see soba/settings/schema.py)

EXECUTIONS_TABLE = """
CREATE TABLE IF NOT EXISTS {name} (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity TEXT NOT NULL,
  price_ticks INTEGER NOT NULL,
  commission TEXT NOT NULL,
  sim_t INTEGER NOT NULL,
  quote_seq INTEGER NOT NULL,
  position_id TEXT REFERENCES positions(id),
  realized TEXT NOT NULL,
  slippage_ticks INTEGER,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- the same market event can never fill the same order twice at the same price level
  -- (an order can fill at several levels of the simulated book on one quote)
  UNIQUE (order_id, quote_seq, price_ticks)
);
"""

SCHEMA = (
    """
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  currency TEXT NOT NULL,
  market_id TEXT NOT NULL,
  leverage INTEGER NOT NULL CHECK (leverage >= 1),
  initial_balance TEXT NOT NULL,
  status TEXT NOT NULL,
  period_id TEXT NOT NULL,
  period_number INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  risk TEXT NOT NULL DEFAULT '{}',
  cooldown_until_sim INTEGER
);
CREATE INDEX IF NOT EXISTS accounts_user ON accounts(user_id);

CREATE TABLE IF NOT EXISTS account_periods (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  number INTEGER NOT NULL,
  initial_balance TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  started_sim INTEGER NOT NULL,
  ended_at INTEGER,
  ended_sim INTEGER,
  end_reason TEXT,
  final_balance TEXT,
  UNIQUE (account_id, number)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  market_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type TEXT NOT NULL,
  role TEXT NOT NULL,
  tif TEXT NOT NULL,
  status TEXT NOT NULL,
  quantity TEXT NOT NULL,
  filled_qty TEXT NOT NULL,
  limit_ticks INTEGER,
  stop_ticks INTEGER,
  expire_at INTEGER,
  reduce_only INTEGER NOT NULL,
  position_id TEXT,
  oco_group TEXT,
  sl_ticks INTEGER,
  tp_ticks INTEGER,
  trailing TEXT,
  trail_best INTEGER,
  avg_fill TEXT,
  eligible_after_seq INTEGER NOT NULL,
  ref_ticks INTEGER,
  reject_code TEXT,
  reject_message TEXT,
  cancel_reason TEXT,
  source TEXT NOT NULL,
  client_order_id TEXT,
  plan TEXT NOT NULL DEFAULT '{}',
  seq INTEGER NOT NULL,
  created_sim INTEGER NOT NULL,
  updated_sim INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_account ON orders(account_id, seq);
CREATE INDEX IF NOT EXISTS orders_working ON orders(status)
  WHERE status IN ('pending', 'triggered', 'partially_filled');

CREATE TABLE IF NOT EXISTS positions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  market_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity TEXT NOT NULL,
  avg_price TEXT NOT NULL,
  opened_sim INTEGER NOT NULL,
  updated_sim INTEGER NOT NULL,
  entry_commission TEXT NOT NULL,
  commissions TEXT NOT NULL,
  realized TEXT NOT NULL,
  initial_margin TEXT NOT NULL,
  open_order_id TEXT,
  initial_sl_ticks INTEGER,
  initial_tp_ticks INTEGER,
  initial_qty TEXT NOT NULL,
  best_ticks INTEGER,
  worst_ticks INTEGER,
  status TEXT NOT NULL
);
-- Netting: at most one open position per account and instrument.
CREATE UNIQUE INDEX IF NOT EXISTS positions_one_open
  ON positions(account_id, symbol) WHERE status = 'open';

"""
    + EXECUTIONS_TABLE.format(name="executions")
    + """CREATE INDEX IF NOT EXISTS executions_account ON executions(account_id, sim_t);

CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  position_id TEXT NOT NULL REFERENCES positions(id),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity TEXT NOT NULL,
  entry_price TEXT NOT NULL,
  exit_ticks INTEGER NOT NULL,
  gross TEXT NOT NULL,
  commission TEXT NOT NULL,
  financing TEXT NOT NULL,
  net TEXT NOT NULL,
  opened_sim INTEGER NOT NULL,
  closed_sim INTEGER NOT NULL,
  entry_order_id TEXT,
  exit_order_id TEXT,
  exit_execution_id TEXT REFERENCES executions(id),
  exit_reason TEXT NOT NULL,
  initial_sl_ticks INTEGER,
  initial_tp_ticks INTEGER,
  planned_risk TEXT,
  mfe_ticks INTEGER,
  mae_ticks INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trades_account ON trades(account_id, closed_sim);

CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  amount TEXT NOT NULL,
  currency TEXT NOT NULL,
  balance_after TEXT NOT NULL,
  order_id TEXT,
  position_id TEXT,
  execution_id TEXT,
  sim_t INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  meta TEXT NOT NULL DEFAULT '{}',
  UNIQUE (account_id, seq)
);

CREATE TABLE IF NOT EXISTS events (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  order_id TEXT,
  position_id TEXT,
  payload TEXT NOT NULL,
  sim_t INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, seq)
);

CREATE TABLE IF NOT EXISTS idempotency (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- Market Watch (version 3). Watchlists hold instrument ids only, never prices, orders or
-- positions: deleting a watchlist can't touch trading.
CREATE TABLE IF NOT EXISTS watchlists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name COLLATE NOCASE)
);
CREATE INDEX IF NOT EXISTS watchlists_user ON watchlists(user_id, position);

CREATE TABLE IF NOT EXISTS watchlist_sections (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS watchlist_sections_list ON watchlist_sections(watchlist_id, position);

CREATE TABLE IF NOT EXISTS watchlist_items (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  section_id TEXT REFERENCES watchlist_sections(id) ON DELETE SET NULL,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  -- an instrument appears at most once per watchlist
  UNIQUE (watchlist_id, symbol)
);
CREATE INDEX IF NOT EXISTS watchlist_items_list ON watchlist_items(watchlist_id, position);

CREATE TABLE IF NOT EXISTS market_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,
  defaults_created INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Trading journal (version 4). Journal tables only ever REFERENCE brokerage records (by
-- position, order and account id); they hold the user's own words and choices, never prices,
-- quantities or money. Nothing in them can change a balance or a trade.
CREATE INDEX IF NOT EXISTS trades_position ON trades(position_id);
CREATE INDEX IF NOT EXISTS events_position ON events(account_id, position_id);
CREATE INDEX IF NOT EXISTS events_order ON events(account_id, order_id);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  -- one entry per closed position: a duplicated "position closed" event can't make two
  position_id TEXT NOT NULL UNIQUE REFERENCES positions(id),
  symbol TEXT NOT NULL,
  closed_at INTEGER NOT NULL,       -- server wall ms of the final close (practice time)
  closed_sim INTEGER NOT NULL,      -- simulated ms of the final close (market time)
  status TEXT NOT NULL DEFAULT 'not_reviewed'
    CHECK (status IN ('not_reviewed', 'draft', 'in_progress', 'reviewed')),
  setup_id TEXT,
  plan_id TEXT,
  review TEXT NOT NULL DEFAULT '{}',   -- the last saved review (user's words)
  draft TEXT,                          -- autosaved answers not yet saved as the review
  search TEXT NOT NULL DEFAULT '',     -- lower-case text of the review, for search
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_entries_user ON journal_entries(user_id, account_id, closed_at);
CREATE INDEX IF NOT EXISTS journal_entries_status ON journal_entries(user_id, status);

CREATE TABLE IF NOT EXISTS journal_revisions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,                  -- review | plan | setup | objective
  ref_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_revisions_ref ON journal_revisions(kind, ref_id, created_at);

CREATE TABLE IF NOT EXISTS journal_tags (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('mistake', 'positive')),
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  builtin TEXT,                        -- key of a suggested tag, NULL for your own
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, label COLLATE NOCASE)
);

CREATE TABLE IF NOT EXISTS journal_entry_tags (
  entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES journal_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX IF NOT EXISTS journal_entry_tags_tag ON journal_entry_tags(tag_id);

CREATE TABLE IF NOT EXISTS journal_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  original TEXT NOT NULL,              -- the first saved plan: never changed afterwards
  current TEXT NOT NULL,               -- latest revision (each change is in journal_revisions)
  revisions INTEGER NOT NULL DEFAULT 0,
  template_id TEXT,
  setup_id TEXT,
  created_sim INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_plans_user ON journal_plans(user_id, created_at);

CREATE TABLE IF NOT EXISTS journal_notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT,
  position_id TEXT,                    -- a note made while the position was open (or after)
  session_id TEXT,
  kind TEXT NOT NULL,                  -- position | session | quick | replay | emotion
  body TEXT NOT NULL,
  emotion TEXT,
  intensity INTEGER,
  symbol TEXT,
  price TEXT,                          -- the price shown when the note was written
  sim_t INTEGER,                       -- simulated time when the note was written
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_notes_user ON journal_notes(user_id, created_at);
CREATE INDEX IF NOT EXISTS journal_notes_position ON journal_notes(position_id);

CREATE TABLE IF NOT EXISTS journal_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  started_sim INTEGER,
  ended_sim INTEGER,
  data TEXT NOT NULL DEFAULT '{}',     -- objective, instruments, reflection...
  status TEXT NOT NULL CHECK (status IN ('active', 'completed'))
);
CREATE INDEX IF NOT EXISTS journal_sessions_user ON journal_sessions(user_id, started_at);

CREATE TABLE IF NOT EXISTS journal_days (
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,                   -- practice date YYYY-MM-DD in your time zone
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS journal_weeks (
  user_id TEXT NOT NULL REFERENCES users(id),
  week TEXT NOT NULL,                  -- ISO week YYYY-Www of practice dates
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, week)
);

CREATE TABLE IF NOT EXISTS journal_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('plan', 'setup')),   -- plan template | playbook setup
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_templates_user ON journal_templates(user_id, kind);

CREATE TABLE IF NOT EXISTS journal_objectives (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  description TEXT NOT NULL,
  tag_id TEXT,
  data TEXT NOT NULL DEFAULT '{}',     -- criterion, reflections, progress notes
  source TEXT NOT NULL,                -- manual | suggested
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'dismissed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  position_id TEXT,
  entry_id TEXT,
  day TEXT,
  setup_id TEXT,
  phase TEXT NOT NULL,                 -- before | during | after | manual | example
  source TEXT NOT NULL,                -- screenshot | auto | upload
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BLOB NOT NULL,
  thumb BLOB,
  meta TEXT NOT NULL DEFAULT '{}',     -- chart state when captured, description
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_attachments_user ON journal_attachments(user_id, created_at);
CREATE INDEX IF NOT EXISTS journal_attachments_position ON journal_attachments(position_id);

-- Chart data around a trade, copied from the market's own history when the trade closed (the
-- market keeps a limited window in memory and a new market instance starts a new history).
CREATE TABLE IF NOT EXISTS journal_charts (
  position_id TEXT PRIMARY KEY REFERENCES positions(id),
  instance TEXT NOT NULL,
  tf TEXT NOT NULL,
  data TEXT NOT NULL,
  source TEXT NOT NULL,                -- at_close | later
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Performance analytics (version 5). Observations are recorded from the moment this version
-- runs; nothing is back-filled or invented for earlier times. Like the journal, these tables
-- only REFERENCE brokerage records and can't change a balance, an order or a trade.
CREATE TABLE IF NOT EXISTS analytics_equity (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  period_id TEXT NOT NULL REFERENCES account_periods(id),
  wall_t INTEGER NOT NULL,          -- real practice time (server ms)
  sim_t INTEGER NOT NULL,           -- simulated market time of the account's market
  balance TEXT NOT NULL,
  equity TEXT NOT NULL,             -- balance + unrealized P&L at the latest quotes
  unrealized TEXT NOT NULL,
  used_margin TEXT NOT NULL,
  exposure TEXT NOT NULL,           -- gross notional of open positions
  long_exposure TEXT NOT NULL,
  short_exposure TEXT NOT NULL,
  open_positions INTEGER NOT NULL,
  working_orders INTEGER NOT NULL,
  event_seq INTEGER NOT NULL,       -- the account's event sequence when observed
  source TEXT NOT NULL CHECK (source IN ('event', 'sample')),
  PRIMARY KEY (account_id, wall_t, source)
);
CREATE INDEX IF NOT EXISTS analytics_equity_period
  ON analytics_equity(account_id, period_id, wall_t);

-- Observed market conditions when a position opened (only information available then).
CREATE TABLE IF NOT EXISTS analytics_conditions (
  position_id TEXT PRIMARY KEY REFERENCES positions(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  symbol TEXT NOT NULL,
  sim_t INTEGER NOT NULL,
  method TEXT NOT NULL,             -- classification version
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS analytics_conditions_account ON analytics_conditions(account_id);

CREATE TABLE IF NOT EXISTS analytics_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,               -- layout, saved filters, report sections
  updated_at INTEGER NOT NULL
);

-- Trading Academy (version 6). Learning records only: they never reference a brokerage account.
-- Lab accounts live in a separate lab database (soba/academy/labs.py), so nothing here can change a
-- balance, an order or a trade, and lab activity can't reach the journal or analytics.
CREATE TABLE IF NOT EXISTS academy_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,               -- onboarding answers, path, pace, timezone, preferences
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS academy_progress (
  user_id TEXT NOT NULL REFERENCES users(id),
  lesson_id TEXT NOT NULL,
  lesson_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'completed')),
  section INTEGER NOT NULL DEFAULT 0,  -- furthest section reached
  position INTEGER NOT NULL DEFAULT 0, -- section shown last (resume point)
  blocks TEXT NOT NULL DEFAULT '[]',   -- ids of completed blocks
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  PRIMARY KEY (user_id, lesson_id)
);
CREATE TABLE IF NOT EXISTS academy_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  item TEXT NOT NULL,               -- "<lesson>/<item>" or "assessment:<module>" / "diagnostic"
  item_kind TEXT NOT NULL
    CHECK (item_kind IN ('question', 'exercise', 'reflection', 'assessment', 'lab_task')),
  item_version INTEGER NOT NULL,
  content_version TEXT NOT NULL,    -- curriculum version + fingerprint when attempted
  context TEXT NOT NULL,            -- lesson | assessment | diagnostic | review | lab
  context_id TEXT,
  variant INTEGER,                  -- exercise scenario variant (server-only)
  status TEXT NOT NULL CHECK (status IN ('open', 'submitted')),
  submission TEXT,
  result TEXT,
  score REAL,
  passed INTEGER,
  hints INTEGER NOT NULL DEFAULT 0,
  revealed INTEGER NOT NULL DEFAULT 0,
  client_key TEXT,                  -- idempotency key from the client (network retries)
  created_at INTEGER NOT NULL,
  submitted_at INTEGER,
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS academy_attempts_item ON academy_attempts(user_id, item, created_at);
CREATE INDEX IF NOT EXISTS academy_attempts_ctx ON academy_attempts(user_id, context, context_id);
CREATE TABLE IF NOT EXISTS academy_evidence (
  attempt_id TEXT NOT NULL REFERENCES academy_attempts(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  skill TEXT NOT NULL,
  item TEXT NOT NULL,
  item_kind TEXT NOT NULL,
  difficulty INTEGER NOT NULL,
  weight REAL NOT NULL,
  score REAL NOT NULL,
  variant INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (attempt_id, skill)
);
CREATE INDEX IF NOT EXISTS academy_evidence_skill ON academy_evidence(user_id, skill, created_at);
CREATE TABLE IF NOT EXISTS academy_xp (
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,                -- one reward per key: duplicates are impossible
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS academy_achievements (
  user_id TEXT NOT NULL REFERENCES users(id),
  achievement_id TEXT NOT NULL,
  awarded_at INTEGER NOT NULL,
  evidence TEXT NOT NULL,
  PRIMARY KEY (user_id, achievement_id)
);
CREATE TABLE IF NOT EXISTS academy_days (
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,                -- learner's local calendar date (real time, not market time)
  activities INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS academy_reviews (
  user_id TEXT NOT NULL REFERENCES users(id),
  item TEXT NOT NULL,               -- "<lesson>/<question>"
  box INTEGER NOT NULL,             -- Leitner box 1..5
  due_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  lapses INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, item)
);
CREATE INDEX IF NOT EXISTS academy_reviews_due ON academy_reviews(user_id, due_at);
CREATE TABLE IF NOT EXISTS academy_recommendations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  rule TEXT NOT NULL,
  skill TEXT NOT NULL,
  target_kind TEXT NOT NULL,        -- lesson | lab | review
  target_id TEXT NOT NULL,
  evidence TEXT NOT NULL,
  explanation TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'accepted', 'dismissed', 'saved')),
  strength INTEGER NOT NULL,        -- how much evidence (e.g. number of tagged trades)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, rule, target_id)
);
CREATE TABLE IF NOT EXISTS academy_bookmarks (
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('lesson', 'glossary', 'concept', 'lab')),
  ref TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, ref)
);
CREATE TABLE IF NOT EXISTS academy_notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  lesson_id TEXT,
  ref TEXT,                         -- optional concept/glossary/journal entry reference
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS academy_notes_user ON academy_notes(user_id, updated_at);
CREATE TABLE IF NOT EXISTS academy_labs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  lab_id TEXT NOT NULL,
  content_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'closed')),
  lab_account TEXT,                 -- account id in the LAB database (never a personal account)
  lab_market TEXT,
  genesis INTEGER,
  sim_start INTEGER,
  sim_now INTEGER,
  variant INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS academy_labs_user ON academy_labs(user_id, lab_id, created_at);
CREATE TABLE IF NOT EXISTS academy_certificates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL,              -- module id
  issued_at INTEGER NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (user_id, scope)
);

CREATE TABLE IF NOT EXISTS marks (
  instance TEXT NOT NULL,
  symbol TEXT NOT NULL,
  seq INTEGER NOT NULL,
  t INTEGER NOT NULL,
  bid INTEGER NOT NULL,
  ask INTEGER NOT NULL,
  PRIMARY KEY (instance, symbol)
);
-- Version 7: trading challenges (soba/challenges). An attempt keeps an immutable copy of the
-- definition it started with. Money lives in the ordinary account tables: each phase has its own
-- account (type "challenge"); nothing here duplicates balances, orders or trades.
CREATE TABLE IF NOT EXISTS challenge_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  client_key TEXT NOT NULL,           -- repeating a start request returns the same attempt
  challenge_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  official INTEGER NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  number INTEGER NOT NULL,            -- 1st, 2nd, ... attempt of this challenge by this user
  definition TEXT NOT NULL,           -- JSON snapshot
  fingerprint TEXT NOT NULL,          -- sha256 of the snapshot
  status TEXT NOT NULL,
  outcome TEXT,                       -- passed | failed | expired | withdrawn, once terminal
  reason TEXT NOT NULL DEFAULT '{}',
  phase INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  report TEXT,                        -- the final report, written once
  UNIQUE (user_id, client_key),
  UNIQUE (user_id, challenge_id, number)
);
CREATE INDEX IF NOT EXISTS challenge_attempts_user ON challenge_attempts(user_id, created_at);
CREATE INDEX IF NOT EXISTS challenge_attempts_status ON challenge_attempts(status);
CREATE TABLE IF NOT EXISTS challenge_phases (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES challenge_attempts(id),
  idx INTEGER NOT NULL,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  market_id TEXT NOT NULL UNIQUE,
  instance TEXT NOT NULL,             -- identity of the price series (market, start, commitment)
  genesis INTEGER NOT NULL,
  speed INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,               -- active | passed | failed | expired | withdrawn
  state TEXT NOT NULL,                -- PhaseState
  evidence TEXT NOT NULL,             -- Evidence
  result TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (attempt_id, idx)
);
CREATE TABLE IF NOT EXISTS challenge_breaches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phase_id TEXT NOT NULL REFERENCES challenge_phases(id),
  rule_id TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- breach | order (refused or flagged)
  consequence TEXT NOT NULL,
  seq INTEGER NOT NULL,               -- account event sequence when it was recorded
  sim_t INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  audit TEXT NOT NULL,
  UNIQUE (phase_id, rule_id, seq)
);
CREATE INDEX IF NOT EXISTS challenge_breaches_phase ON challenge_breaches(phase_id, sim_t);
CREATE TABLE IF NOT EXISTS challenge_equity (
  phase_id TEXT NOT NULL REFERENCES challenge_phases(id),
  t INTEGER NOT NULL,
  equity TEXT NOT NULL,
  low TEXT NOT NULL,                  -- lowest and highest equity since the previous row
  high TEXT NOT NULL,
  balance TEXT NOT NULL,
  peak TEXT NOT NULL,
  session INTEGER NOT NULL,
  floors TEXT NOT NULL,               -- JSON: rule id -> threshold in force
  PRIMARY KEY (phase_id, t)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS challenge_charts (
  phase_id TEXT NOT NULL REFERENCES challenge_phases(id),
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  data BLOB NOT NULL,                 -- compressed candles up to the end of the phase, never later
  PRIMARY KEY (phase_id, symbol, tf)
);
CREATE TABLE IF NOT EXISTS challenge_reviews (  -- the learner's own words after an attempt ended
  attempt_id TEXT PRIMARY KEY REFERENCES challenge_attempts(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS challenge_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS challenge_templates_user ON challenge_templates(user_id, updated_at);
CREATE TABLE IF NOT EXISTS challenge_template_versions (
  template_id TEXT NOT NULL REFERENCES challenge_templates(id),
  version INTEGER NOT NULL,
  config TEXT NOT NULL,               -- the builder's settings
  definition TEXT NOT NULL,           -- what they compiled to
  created_at INTEGER NOT NULL,
  PRIMARY KEY (template_id, version)
);
CREATE TABLE IF NOT EXISTS challenge_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL
);
-- Version 8: competitions (soba/competitions). Money again lives only in the account tables: every
-- participant has an own account (type "competitive") per round. Scores and places are derived from
-- these records and stored with their inputs; leaderboards can always be rebuilt from them.
CREATE TABLE IF NOT EXISTS competition_seasons (
  id TEXT PRIMARY KEY,                -- "2030-q1"
  number INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL,               -- active | finalizing | archived
  rules TEXT NOT NULL,                -- JSON: how points were counted in this season
  archive TEXT,                       -- JSON: final standings, written once
  archived_at INTEGER
);
CREATE TABLE IF NOT EXISTS competitions (
  id TEXT PRIMARY KEY,
  slot TEXT NOT NULL UNIQUE,          -- template and time (or season, match, owner's request)
  def_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,          -- sha256 of the snapshot
  definition TEXT NOT NULL,           -- JSON snapshot, never changed after publication
  mode TEXT NOT NULL,                 -- live | solo | duel
  ranked INTEGER NOT NULL,
  owner_id TEXT REFERENCES users(id), -- private competitions only
  code_hash TEXT,
  season_id TEXT REFERENCES competition_seasons(id),
  status TEXT NOT NULL,
  opens_at INTEGER NOT NULL,
  checkin_at INTEGER NOT NULL,
  closes_at INTEGER NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,           -- planned end; moves with an outage
  ended_at INTEGER,
  finalized_at INTEGER,
  round INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS competitions_status ON competitions(status, starts_at);
CREATE TABLE IF NOT EXISTS competition_participants (
  id TEXT PRIMARY KEY,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  attempt INTEGER NOT NULL DEFAULT 1, -- solo assessments allow several
  status TEXT NOT NULL,
  outcome TEXT,                       -- completed | eliminated | withdrawn | disqualified
  reason TEXT NOT NULL DEFAULT '{}',
  registered_at INTEGER NOT NULL,
  checked_in_at INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  finalized_at INTEGER,
  score TEXT,                         -- final score with 6 decimals; NULL while undecided
  eligible INTEGER,                   -- may be placed (NULL while undecided)
  place INTEGER,
  result TEXT,                        -- JSON: scoring version, inputs, weights, components
  report TEXT,
  UNIQUE (competition_id, user_id, attempt)
);
CREATE INDEX IF NOT EXISTS competition_participants_user
  ON competition_participants(user_id, registered_at);
CREATE TABLE IF NOT EXISTS competition_rooms (
  id TEXT PRIMARY KEY,                -- the market id
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  participant_id TEXT,                -- solo assessments: whose room this is
  round INTEGER NOT NULL,
  instance TEXT NOT NULL,
  status TEXT NOT NULL,               -- preparing | active | ended | canceled
  start_sim INTEGER NOT NULL,
  end_sim INTEGER NOT NULL,
  sim INTEGER NOT NULL,               -- simulated time every account of the room is saved at
  started_at INTEGER,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS competition_rooms_competition ON competition_rooms(competition_id);
CREATE TABLE IF NOT EXISTS competition_entries (  -- one participant's account in one round
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES competition_participants(id),
  round INTEGER NOT NULL,
  room_id TEXT NOT NULL REFERENCES competition_rooms(id),
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  status TEXT NOT NULL,               -- active | completed | eliminated | withdrawn | void
  state TEXT NOT NULL,
  evidence TEXT NOT NULL,
  result TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (participant_id, round)
);
CREATE INDEX IF NOT EXISTS competition_entries_room ON competition_entries(room_id);
CREATE TABLE IF NOT EXISTS competition_breaches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL REFERENCES competition_entries(id),
  rule_id TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  kind TEXT NOT NULL,
  consequence TEXT NOT NULL,
  seq INTEGER NOT NULL,
  sim_t INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  audit TEXT NOT NULL,
  UNIQUE (entry_id, rule_id, seq)
);
CREATE TABLE IF NOT EXISTS competition_equity (
  entry_id TEXT NOT NULL REFERENCES competition_entries(id),
  t INTEGER NOT NULL,
  equity TEXT NOT NULL,
  low TEXT NOT NULL,
  high TEXT NOT NULL,
  balance TEXT NOT NULL,
  PRIMARY KEY (entry_id, t)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS competition_events (   -- lifecycle, gap-free per competition
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (competition_id, seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS competition_ratings (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  rating REAL NOT NULL,
  rd REAL NOT NULL,
  volatility REAL NOT NULL,
  matches INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  draws INTEGER NOT NULL,
  best REAL,                          -- best rating after the provisional matches
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS competition_rating_history (
  user_id TEXT NOT NULL REFERENCES users(id),
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  number INTEGER NOT NULL,            -- 1st, 2nd, ... rated match
  opponent_id TEXT NOT NULL REFERENCES users(id),
  outcome REAL NOT NULL,              -- 1 win, 0.5 draw, 0 loss
  before TEXT NOT NULL,               -- JSON: rating, rd, volatility
  after TEXT NOT NULL,
  opponent TEXT NOT NULL,             -- JSON: the opponent's rating and rd used
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, competition_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS competition_points (   -- seasonal points, once per competition
  season_id TEXT NOT NULL REFERENCES competition_seasons(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  points TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (season_id, user_id, competition_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS competition_board_days (   -- ranks at the start of a day (movement)
  board TEXT NOT NULL,
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  rank INTEGER NOT NULL,
  PRIMARY KEY (board, day, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS competition_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  handle TEXT NOT NULL UNIQUE,        -- public id; the user id is never shown
  username TEXT,
  username_key TEXT UNIQUE,           -- normalized, so look-alikes collide
  avatar TEXT NOT NULL,
  visibility TEXT NOT NULL,           -- public | limited
  prefs TEXT NOT NULL DEFAULT '{}',
  renamed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS competition_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,                  -- one notification per fact
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  UNIQUE (user_id, key)
);
CREATE TABLE IF NOT EXISTS competition_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id TEXT REFERENCES competitions(id),
  participant_id TEXT REFERENCES competition_participants(id),
  user_id TEXT REFERENCES users(id),
  kind TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  holds INTEGER NOT NULL,             -- 1 = the result waits for a decision
  evidence TEXT NOT NULL,
  status TEXT NOT NULL,               -- open | dismissed | upheld | expired
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS competition_flags_open ON competition_flags(status, competition_id);
CREATE TABLE IF NOT EXISTS competition_appeals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL UNIQUE REFERENCES competition_participants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  status TEXT NOT NULL,               -- open | accepted | rejected
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  note TEXT
);
CREATE TABLE IF NOT EXISTS competition_audit (    -- every administrative action, append only
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  reason TEXT NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS competition_audit_no_update BEFORE UPDATE ON competition_audit
  BEGIN SELECT RAISE(ABORT, 'the audit log is append only'); END;
CREATE TRIGGER IF NOT EXISTS competition_audit_no_delete BEFORE DELETE ON competition_audit
  BEGIN SELECT RAISE(ABORT, 'the audit log is append only'); END;
"""
)


def _d(v: Any) -> Decimal:
    return Decimal(v)


def _od(v: Any) -> Decimal | None:
    return None if v is None else Decimal(v)


def _s(v: Decimal | None) -> str | None:
    return None if v is None else str(v)


class Store:
    """Thread-safe SQLite store. Use ``with store.tx():`` around each financial operation."""

    def __init__(self, path: str | Path = ":memory:") -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._depth = 0
        self._db.execute("PRAGMA foreign_keys = ON")
        if self.path != ":memory:":
            self._db.execute("PRAGMA journal_mode = WAL")
            self._db.execute("PRAGMA synchronous = NORMAL")
        self._migrate()

    def _migrate(self) -> None:
        with self._lock:
            self._db.executescript(SCHEMA)
            self._db.executescript(COACH_SCHEMA)
            self._db.executescript(SETTINGS_SCHEMA)
            row = self._db.execute("SELECT version FROM schema_version").fetchone()
            if row is None:
                self._db.execute("INSERT INTO schema_version VALUES (?)", (SCHEMA_VERSION,))
            elif row[0] > SCHEMA_VERSION:
                raise RuntimeError("database was created by a newer version of SOBA")
            else:
                if row[0] < 2:
                    self._upgrade_to_2()
                if row[0] < SCHEMA_VERSION:
                    # Versions 3 to 10 only add tables and indexes (created above by
                    # CREATE ... IF NOT EXISTS), so nothing else has to change.
                    self._db.execute("UPDATE schema_version SET version = ?", (SCHEMA_VERSION,))

    def _upgrade_to_2(self) -> None:
        """Version 2 lets one order fill at several book levels on the same quote. SQLite can't
        change a table constraint, so the executions table is rebuilt (the documented way:
        new table, copy, drop, rename; foreign key checks off meanwhile)."""
        self._db.execute("PRAGMA foreign_keys = OFF")
        try:
            self._db.executescript(
                "BEGIN;"
                + EXECUTIONS_TABLE.format(name="executions_v2")
                + "INSERT INTO executions_v2 SELECT * FROM executions;"
                "DROP TABLE executions;"
                "ALTER TABLE executions_v2 RENAME TO executions;"
                "CREATE INDEX IF NOT EXISTS executions_account ON executions(account_id, sim_t);"
                "UPDATE schema_version SET version = 2;"
                "COMMIT;"
            )
        except Exception:
            self._db.execute("ROLLBACK")
            raise
        finally:
            self._db.execute("PRAGMA foreign_keys = ON")

    def close(self) -> None:
        self._db.close()

    @contextmanager
    def tx(self) -> Iterator[None]:
        """One atomic transaction. Nested calls join the outer one through a savepoint, so a
        nested operation that fails undoes only its own writes when the caller handles it."""
        with self._lock:
            level = self._depth
            self._db.execute("BEGIN IMMEDIATE" if level == 0 else f"SAVEPOINT sp{level}")
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if level == 0:
                    self._db.execute("ROLLBACK")
                else:
                    self._db.execute(f"ROLLBACK TO sp{level}")
                    self._db.execute(f"RELEASE sp{level}")
                raise
            self._depth -= 1
            self._db.execute("COMMIT" if level == 0 else f"RELEASE sp{level}")

    # Public names for other modules that keep their tables in this database (watchlists).
    def execute(self, sql: str, args: tuple[Any, ...] = ()) -> sqlite3.Cursor:
        return self._x(sql, args)

    def rows(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        return self._all(sql, args)

    def row(self, sql: str, args: tuple[Any, ...] = ()) -> sqlite3.Row | None:
        return self._one(sql, args)

    def _x(self, sql: str, args: tuple[Any, ...] = ()) -> sqlite3.Cursor:
        with self._lock:
            return self._db.execute(sql, args)

    def _all(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._db.execute(sql, args).fetchall()

    def _one(self, sql: str, args: tuple[Any, ...] = ()) -> sqlite3.Row | None:
        with self._lock:
            row: sqlite3.Row | None = self._db.execute(sql, args).fetchone()
            return row

    # ------------------------------------------------------------- identity
    def add_user(self, user_id: str, token_hash: str, now: int) -> None:
        with self.tx():
            self._x("INSERT INTO users VALUES (?, ?)", (user_id, now))
            self._x("INSERT INTO tokens VALUES (?, ?, ?)", (token_hash, user_id, now))

    def user_for_token(self, token_hash: str) -> str | None:
        row = self._one("SELECT user_id FROM tokens WHERE token_hash = ?", (token_hash,))
        return None if row is None else str(row[0])

    # -------------------------------------------------------------- accounts
    def save_account(self, a: Account) -> None:
        self._x(
            """INSERT INTO accounts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name, leverage=excluded.leverage,
               initial_balance=excluded.initial_balance, status=excluded.status,
               period_id=excluded.period_id, period_number=excluded.period_number,
               risk=excluded.risk, cooldown_until_sim=excluded.cooldown_until_sim""",
            (
                a.id,
                a.user_id,
                a.name,
                a.type.value,
                a.currency,
                a.market_id,
                a.leverage,
                str(a.initial_balance),
                a.status.value,
                a.period_id,
                a.period_number,
                a.created_at,
                json.dumps(a.risk.to_json()),
                a.cooldown_until_sim,
            ),
        )

    def load_accounts(self) -> list[Account]:
        return [self._account(r) for r in self._all("SELECT * FROM accounts ORDER BY created_at")]

    @staticmethod
    def _account(r: sqlite3.Row) -> Account:
        return Account(
            id=r["id"],
            user_id=r["user_id"],
            name=r["name"],
            type=AccountType(r["type"]),
            currency=r["currency"],
            market_id=r["market_id"],
            leverage=r["leverage"],
            initial_balance=_d(r["initial_balance"]),
            status=AccountStatus(r["status"]),
            period_id=r["period_id"],
            period_number=r["period_number"],
            created_at=r["created_at"],
            risk=RiskSettings.from_json(json.loads(r["risk"])),
            cooldown_until_sim=r["cooldown_until_sim"],
        )

    def load_risk_state(self, account_id: str) -> tuple[int, Decimal | None, Decimal | None]:
        r = self._one("SELECT * FROM account_risk WHERE account_id=?", (account_id,))
        return (-1, None, None) if r is None else (r["day"], _od(r["day_open"]), _od(r["peak"]))

    def save_risk_state(
        self, account_id: str, day: int, day_open: Decimal | None, peak: Decimal | None
    ) -> None:
        self._x(
            "INSERT OR REPLACE INTO account_risk VALUES (?,?,?,?)",
            (account_id, day, _s(day_open), _s(peak)),
        )

    def positions_opened_since(self, account_id: str, period_id: str, sim: int) -> int:
        r = self._one(
            "SELECT count(*) FROM positions WHERE account_id=? AND period_id=? AND opened_sim>=?",
            (account_id, period_id, sim),
        )
        return int(r[0]) if r else 0

    def start_period(
        self, pid: str, account_id: str, number: int, initial: Decimal, now: int, sim: int
    ) -> None:
        self._x(
            "INSERT INTO account_periods (id, account_id, number, initial_balance, started_at,"
            " started_sim) VALUES (?,?,?,?,?,?)",
            (pid, account_id, number, str(initial), now, sim),
        )

    def end_period(self, pid: str, now: int, sim: int, reason: str, final: Decimal) -> None:
        self._x(
            "UPDATE account_periods SET ended_at=?, ended_sim=?, end_reason=?, final_balance=?"
            " WHERE id=?",
            (now, sim, reason, str(final), pid),
        )

    def periods(self, account_id: str) -> list[dict[str, Any]]:
        rows = self._all(
            "SELECT * FROM account_periods WHERE account_id=? ORDER BY number", (account_id,)
        )
        return [dict(r) for r in rows]

    # ---------------------------------------------------------------- orders
    def save_order(self, o: Order) -> None:
        self._x(
            "INSERT OR REPLACE INTO orders VALUES"
            " (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                o.id,
                o.account_id,
                o.period_id,
                o.market_id,
                o.instance,
                o.symbol,
                o.side.value,
                o.type.value,
                o.role.value,
                o.tif.value,
                o.status.value,
                str(o.quantity),
                str(o.filled_qty),
                o.limit_ticks,
                o.stop_ticks,
                o.expire_at,
                int(o.reduce_only),
                o.position_id,
                o.oco_group,
                o.sl_ticks,
                o.tp_ticks,
                json.dumps(o.trailing.to_json()) if o.trailing else None,
                o.trail_best,
                _s(o.avg_fill),
                o.eligible_after_seq,
                o.ref_ticks,
                o.reject_code,
                o.reject_message,
                o.cancel_reason,
                o.source,
                o.client_order_id,
                json.dumps(o.plan),
                o.seq,
                o.created_sim,
                o.updated_sim,
                o.created_at,
                o.updated_at,
            ),
        )

    @staticmethod
    def _order(r: sqlite3.Row) -> Order:
        tr = json.loads(r["trailing"]) if r["trailing"] else None
        return Order(
            id=r["id"],
            account_id=r["account_id"],
            period_id=r["period_id"],
            market_id=r["market_id"],
            instance=r["instance"],
            symbol=r["symbol"],
            side=Side(r["side"]),
            type=OrderType(r["type"]),
            role=OrderRole(r["role"]),
            tif=TimeInForce(r["tif"]),
            status=OrderStatus(r["status"]),
            quantity=_d(r["quantity"]),
            filled_qty=_d(r["filled_qty"]),
            limit_ticks=r["limit_ticks"],
            stop_ticks=r["stop_ticks"],
            expire_at=r["expire_at"],
            reduce_only=bool(r["reduce_only"]),
            position_id=r["position_id"],
            oco_group=r["oco_group"],
            sl_ticks=r["sl_ticks"],
            tp_ticks=r["tp_ticks"],
            trailing=Trailing(tr["mode"], Decimal(tr["value"])) if tr else None,
            trail_best=r["trail_best"],
            avg_fill=_od(r["avg_fill"]),
            eligible_after_seq=r["eligible_after_seq"],
            ref_ticks=r["ref_ticks"],
            reject_code=r["reject_code"],
            reject_message=r["reject_message"],
            cancel_reason=r["cancel_reason"],
            source=r["source"],
            client_order_id=r["client_order_id"],
            plan=json.loads(r["plan"]),
            seq=r["seq"],
            created_sim=r["created_sim"],
            updated_sim=r["updated_sim"],
            created_at=r["created_at"],
            updated_at=r["updated_at"],
        )

    def working_orders(self, account_id: str) -> list[Order]:
        rows = self._all(
            "SELECT * FROM orders WHERE account_id=? AND status IN"
            " ('pending','triggered','partially_filled','cancellation_pending') ORDER BY seq",
            (account_id,),
        )
        return [self._order(r) for r in rows]

    def orders(
        self, account_id: str, period_id: str | None = None, limit: int = 200, offset: int = 0
    ) -> list[Order]:
        if period_id is None:
            rows = self._all(
                "SELECT * FROM orders WHERE account_id=? ORDER BY seq DESC LIMIT ? OFFSET ?",
                (account_id, limit, offset),
            )
        else:
            rows = self._all(
                "SELECT * FROM orders WHERE account_id=? AND period_id=?"
                " ORDER BY seq DESC LIMIT ? OFFSET ?",
                (account_id, period_id, limit, offset),
            )
        return [self._order(r) for r in rows]

    def order(self, account_id: str, order_id: str) -> Order | None:
        r = self._one("SELECT * FROM orders WHERE account_id=? AND id=?", (account_id, order_id))
        return None if r is None else self._order(r)

    def max_order_seq(self, account_id: str) -> int:
        row = self._one("SELECT MAX(seq) FROM orders WHERE account_id=?", (account_id,))
        return int(row[0] or 0) if row else 0

    # ------------------------------------------------------------- positions
    def save_position(self, p: Position) -> None:
        self._x(
            "INSERT OR REPLACE INTO positions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                p.id,
                p.account_id,
                p.period_id,
                p.market_id,
                p.instance,
                p.symbol,
                p.side.value,
                str(p.quantity),
                str(p.avg_price),
                p.opened_sim,
                p.updated_sim,
                str(p.entry_commission),
                str(p.commissions),
                str(p.realized),
                str(p.initial_margin),
                p.open_order_id,
                p.initial_sl_ticks,
                p.initial_tp_ticks,
                str(p.initial_qty),
                p.best_ticks,
                p.worst_ticks,
                p.status,
            ),
        )

    @staticmethod
    def _position(r: sqlite3.Row) -> Position:
        return Position(
            id=r["id"],
            account_id=r["account_id"],
            period_id=r["period_id"],
            market_id=r["market_id"],
            instance=r["instance"],
            symbol=r["symbol"],
            side=Side(r["side"]),
            quantity=_d(r["quantity"]),
            avg_price=_d(r["avg_price"]),
            opened_sim=r["opened_sim"],
            updated_sim=r["updated_sim"],
            entry_commission=_d(r["entry_commission"]),
            commissions=_d(r["commissions"]),
            realized=_d(r["realized"]),
            initial_margin=_d(r["initial_margin"]),
            open_order_id=r["open_order_id"],
            initial_sl_ticks=r["initial_sl_ticks"],
            initial_tp_ticks=r["initial_tp_ticks"],
            initial_qty=_d(r["initial_qty"]),
            best_ticks=r["best_ticks"],
            worst_ticks=r["worst_ticks"],
            status=r["status"],
        )

    def open_positions(self, account_id: str) -> list[Position]:
        rows = self._all(
            "SELECT * FROM positions WHERE account_id=? AND status='open' ORDER BY opened_sim",
            (account_id,),
        )
        return [self._position(r) for r in rows]

    # ------------------------------------------------- executions and trades
    def insert_execution(self, e: Execution) -> None:
        self._x(
            "INSERT INTO executions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                e.id,
                e.order_id,
                e.account_id,
                e.period_id,
                e.symbol,
                e.side.value,
                str(e.quantity),
                e.price_ticks,
                str(e.commission),
                e.sim_t,
                e.quote_seq,
                e.position_id,
                str(e.realized),
                e.slippage_ticks,
                e.reason,
                e.created_at,
            ),
        )

    def executions(
        self,
        account_id: str,
        period_id: str | None = None,
        limit: int = 200,
        offset: int = 0,
        order_id: str | None = None,
    ) -> list[Execution]:
        where, args = self._period_filter(account_id, period_id)
        if order_id is not None:
            where, args = f"{where} AND order_id=?", (*args, order_id)
        rows = self._all(
            f"SELECT * FROM executions WHERE {where} ORDER BY sim_t DESC, rowid DESC"
            " LIMIT ? OFFSET ?",
            (*args, limit, offset),
        )
        return [self._execution(r) for r in rows]

    @staticmethod
    def _execution(r: sqlite3.Row) -> Execution:
        return Execution(
            id=r["id"],
            order_id=r["order_id"],
            account_id=r["account_id"],
            period_id=r["period_id"],
            symbol=r["symbol"],
            side=Side(r["side"]),
            quantity=_d(r["quantity"]),
            price_ticks=r["price_ticks"],
            commission=_d(r["commission"]),
            sim_t=r["sim_t"],
            quote_seq=r["quote_seq"],
            position_id=r["position_id"],
            realized=_d(r["realized"]),
            slippage_ticks=r["slippage_ticks"],
            reason=r["reason"],
            created_at=r["created_at"],
        )

    def insert_trade(self, t: Trade) -> None:
        self._x(
            "INSERT INTO trades VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                t.id,
                t.account_id,
                t.period_id,
                t.position_id,
                t.symbol,
                t.side.value,
                str(t.quantity),
                str(t.entry_price),
                t.exit_ticks,
                str(t.gross),
                str(t.commission),
                str(t.financing),
                str(t.net),
                t.opened_sim,
                t.closed_sim,
                t.entry_order_id,
                t.exit_order_id,
                t.exit_execution_id,
                t.exit_reason,
                t.initial_sl_ticks,
                t.initial_tp_ticks,
                _s(t.planned_risk),
                t.mfe_ticks,
                t.mae_ticks,
                t.created_at,
            ),
        )

    def trades(
        self, account_id: str, period_id: str | None = None, limit: int = 200, offset: int = 0
    ) -> list[Trade]:
        where, args = self._period_filter(account_id, period_id)
        rows = self._all(
            f"SELECT * FROM trades WHERE {where} ORDER BY closed_sim DESC, rowid DESC"
            " LIMIT ? OFFSET ?",
            (*args, limit, offset),
        )
        return [self._trade(r) for r in rows]

    @staticmethod
    def _trade(r: sqlite3.Row) -> Trade:
        return Trade(
            id=r["id"],
            account_id=r["account_id"],
            period_id=r["period_id"],
            position_id=r["position_id"],
            symbol=r["symbol"],
            side=Side(r["side"]),
            quantity=_d(r["quantity"]),
            entry_price=_d(r["entry_price"]),
            exit_ticks=r["exit_ticks"],
            gross=_d(r["gross"]),
            commission=_d(r["commission"]),
            financing=_d(r["financing"]),
            net=_d(r["net"]),
            opened_sim=r["opened_sim"],
            closed_sim=r["closed_sim"],
            entry_order_id=r["entry_order_id"],
            exit_order_id=r["exit_order_id"],
            exit_execution_id=r["exit_execution_id"],
            exit_reason=r["exit_reason"],
            initial_sl_ticks=r["initial_sl_ticks"],
            initial_tp_ticks=r["initial_tp_ticks"],
            planned_risk=_od(r["planned_risk"]),
            mfe_ticks=r["mfe_ticks"],
            mae_ticks=r["mae_ticks"],
            created_at=r["created_at"],
        )

    # ------------------------------------------------- journal read helpers
    def position(self, position_id: str) -> Position | None:
        r = self._one("SELECT * FROM positions WHERE id=?", (position_id,))
        return None if r is None else self._position(r)

    def positions_by_id(self, ids: list[str]) -> dict[str, Position]:
        out: dict[str, Position] = {}
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            marks = ",".join("?" * len(chunk))
            for r in self._all(f"SELECT * FROM positions WHERE id IN ({marks})", tuple(chunk)):
                out[r["id"]] = self._position(r)
        return out

    def position_trades(self, position_ids: list[str]) -> dict[str, list[Trade]]:
        """Closed slices of these positions, oldest first, by position id."""
        out: dict[str, list[Trade]] = {p: [] for p in position_ids}
        for i in range(0, len(position_ids), 500):
            chunk = position_ids[i : i + 500]
            marks = ",".join("?" * len(chunk))
            for r in self._all(
                f"SELECT * FROM trades WHERE position_id IN ({marks}) ORDER BY closed_sim, rowid",
                tuple(chunk),
            ):
                out[r["position_id"]].append(self._trade(r))
        return out

    def position_events(
        self, account_id: str, position_id: str, order_ids: list[str]
    ) -> list[dict[str, Any]]:
        """Account events about a position or any of the given orders, in order."""
        marks = ",".join("?" * len(order_ids)) or "''"
        rows = self._all(
            "SELECT * FROM events WHERE account_id=? AND (position_id=? OR order_id IN "
            f"({marks})) ORDER BY seq",
            (account_id, position_id, *order_ids),
        )
        return [
            {
                "seq": r["seq"],
                "type": r["type"],
                "order_id": r["order_id"],
                "position_id": r["position_id"],
                "sim_t": r["sim_t"],
                "server_time": r["created_at"],
                "data": json.loads(r["payload"]),
            }
            for r in rows
        ]

    def position_orders(self, position_id: str, open_order_id: str | None) -> list[Order]:
        rows = self._all(
            "SELECT * FROM orders WHERE position_id=? OR id=? ORDER BY seq",
            (position_id, open_order_id or ""),
        )
        return [self._order(r) for r in rows]

    def position_executions(self, position_id: str, order_ids: list[str]) -> list[Execution]:
        marks = ",".join("?" * len(order_ids)) or "''"
        rows = self._all(
            f"SELECT * FROM executions WHERE position_id=? OR order_id IN ({marks})"
            " ORDER BY sim_t, rowid",
            (position_id, *order_ids),
        )
        return [self._execution(r) for r in rows]

    # ---------------------------------------------------------------- ledger
    def insert_ledger(self, e: LedgerEntry) -> None:
        self._x(
            "INSERT INTO ledger VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                e.id,
                e.account_id,
                e.period_id,
                e.seq,
                e.type.value,
                str(e.amount),
                e.currency,
                str(e.balance_after),
                e.order_id,
                e.position_id,
                e.execution_id,
                e.sim_t,
                e.created_at,
                e.idempotency_key,
                json.dumps(e.meta),
            ),
        )

    def ledger(
        self, account_id: str, period_id: str | None = None, limit: int = 500, offset: int = 0
    ) -> list[LedgerEntry]:
        where, args = self._period_filter(account_id, period_id)
        rows = self._all(
            f"SELECT * FROM ledger WHERE {where} ORDER BY seq DESC LIMIT ? OFFSET ?",
            (*args, limit, offset),
        )
        return [
            LedgerEntry(
                id=r["id"],
                account_id=r["account_id"],
                period_id=r["period_id"],
                seq=r["seq"],
                type=LedgerType(r["type"]),
                amount=_d(r["amount"]),
                currency=r["currency"],
                balance_after=_d(r["balance_after"]),
                order_id=r["order_id"],
                position_id=r["position_id"],
                execution_id=r["execution_id"],
                sim_t=r["sim_t"],
                created_at=r["created_at"],
                idempotency_key=r["idempotency_key"],
                meta=json.loads(r["meta"]),
            )
            for r in rows
        ]

    def ledger_sum(self, account_id: str, period_id: str) -> Decimal:
        """Balance rebuilt from the ledger (exact Decimal sum, not SQL floating point)."""
        rows = self._all(
            "SELECT amount FROM ledger WHERE account_id=? AND period_id=?", (account_id, period_id)
        )
        return sum((Decimal(r[0]) for r in rows), Decimal("0"))

    def ledger_tail(self, account_id: str) -> tuple[int, Decimal | None]:
        row = self._one(
            "SELECT seq, balance_after FROM ledger WHERE account_id=? ORDER BY seq DESC LIMIT 1",
            (account_id,),
        )
        return (0, None) if row is None else (int(row[0]), Decimal(row[1]))

    def has_ledger_key(self, key: str) -> bool:
        return self._one("SELECT 1 FROM ledger WHERE idempotency_key=?", (key,)) is not None

    # ---------------------------------------------------------------- events
    def insert_event(
        self,
        account_id: str,
        seq: int,
        type_: str,
        payload: dict[str, Any],
        sim_t: int,
        now: int,
        order_id: str | None = None,
        position_id: str | None = None,
    ) -> None:
        self._x(
            "INSERT INTO events VALUES (?,?,?,?,?,?,?,?)",
            (account_id, seq, type_, order_id, position_id, json.dumps(payload), sim_t, now),
        )

    def events(self, account_id: str, after: int = 0, limit: int = 500) -> list[dict[str, Any]]:
        rows = self._all(
            "SELECT * FROM events WHERE account_id=? AND seq>? ORDER BY seq LIMIT ?",
            (account_id, after, limit),
        )
        return self._events(rows)

    def latest_events(self, account_id: str, prefix: str, limit: int) -> list[dict[str, Any]]:
        """The newest events whose type starts with ``prefix``, newest first."""
        rows = self._all(
            "SELECT * FROM events WHERE account_id=? AND substr(type, 1, ?) = ? "
            "ORDER BY seq DESC LIMIT ?",
            (account_id, len(prefix), prefix, limit),
        )
        return self._events(rows)

    @staticmethod
    def _events(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
        return [
            {
                "seq": r["seq"],
                "type": r["type"],
                "order_id": r["order_id"],
                "position_id": r["position_id"],
                "sim_t": r["sim_t"],
                "server_time": r["created_at"],
                "data": json.loads(r["payload"]),
            }
            for r in rows
        ]

    def max_event_seq(self, account_id: str) -> int:
        row = self._one("SELECT MAX(seq) FROM events WHERE account_id=?", (account_id,))
        return int(row[0] or 0) if row else 0

    def order_events(self, order_id: str) -> list[dict[str, Any]]:
        rows = self._all(
            "SELECT * FROM events WHERE order_id=? AND type='order' ORDER BY seq", (order_id,)
        )
        return [json.loads(r["payload"]) | {"seq": r["seq"], "sim_t": r["sim_t"]} for r in rows]

    # ----------------------------------------------------------- idempotency
    def idempotent_response(self, account_id: str, key: str) -> tuple[str, str] | None:
        row = self._one(
            "SELECT request_hash, response FROM idempotency WHERE account_id=? AND key=?",
            (account_id, key),
        )
        return None if row is None else (str(row[0]), str(row[1]))

    def save_idempotent(
        self, account_id: str, key: str, req_hash: str, response: str, now: int
    ) -> None:
        self._x(
            "INSERT INTO idempotency VALUES (?,?,?,?,?)", (account_id, key, req_hash, response, now)
        )

    # ----------------------------------------------------------------- marks
    def save_mark(self, instance: str, symbol: str, seq: int, t: int, bid: int, ask: int) -> None:
        self._x(
            "INSERT OR REPLACE INTO marks VALUES (?,?,?,?,?,?)",
            (instance, symbol, seq, t, bid, ask),
        )

    def mark(self, instance: str, symbol: str) -> tuple[int, int, int, int] | None:
        row = self._one(
            "SELECT seq, t, bid, ask FROM marks WHERE instance=? AND symbol=?", (instance, symbol)
        )
        return None if row is None else (row[0], row[1], row[2], row[3])

    # --------------------------------------------------------------- helpers
    @staticmethod
    def _period_filter(account_id: str, period_id: str | None) -> tuple[str, tuple[Any, ...]]:
        if period_id is None:
            return "account_id=?", (account_id,)
        return "account_id=? AND period_id=?", (account_id, period_id)
