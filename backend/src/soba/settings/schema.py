"""Tables of the settings system (schema version 10).

They hold preferences and their history, never money: accounts, orders and results stay in the
broker's tables. Preferences that another part of SOBA owns (the journal's checklist, the coach's
permissions, ...) stay in that part's table; the registry only points at them.
"""

SETTINGS_SCHEMA = """
-- One row per setting that differs from its default, with its own revision: saving one setting
-- can never overwrite another one that was changed on a different device.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  value TEXT,                         -- JSON; NULL: back to the default (kept for its revision)
  rev INTEGER NOT NULL,               -- the user's counter when this value was saved
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS user_settings_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  rev INTEGER NOT NULL,               -- counts every saved change of settings and documents
  schema INTEGER NOT NULL,            -- registry version the rows were written with
  issues TEXT NOT NULL DEFAULT '[]'   -- what a migration had to leave out, in words
);
-- Named things a person builds: workspaces, chart templates, drawing templates.
CREATE TABLE IF NOT EXISTS user_documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, name COLLATE NOCASE)
);
CREATE INDEX IF NOT EXISTS user_documents_user ON user_documents(user_id, kind, updated_at);
-- Significant changes only (risk, privacy, security, one-click, exports, deletion). No values of
-- private texts and no tokens. Append only while the person exists.
CREATE TABLE IF NOT EXISTS settings_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS settings_audit_user ON settings_audit(user_id, id);
CREATE TRIGGER IF NOT EXISTS settings_audit_no_update BEFORE UPDATE ON settings_audit
  BEGIN SELECT RAISE(ABORT, 'the settings history is append only'); END;
-- A signed-in device. Older tokens get their row the first time they are used again.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE REFERENCES tokens(token_hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  browser TEXT NOT NULL,              -- "Safari", never the full user agent
  device TEXT NOT NULL,               -- "Mac", "iPhone", ...
  name TEXT NOT NULL DEFAULT '',      -- the person's own label
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, last_seen);
-- Short-lived one-time codes: "link" signs in another device, "delete" confirms a deletion.
CREATE TABLE IF NOT EXISTS one_time_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- Why a token stopped working, so its device can say so instead of starting over as a new person.
CREATE TABLE IF NOT EXISTS ended_tokens (
  token_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL,               -- signed_out | deleted
  ended_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,                 -- bug | idea | other
  text TEXT NOT NULL,
  context TEXT NOT NULL,              -- only what the person saw and agreed to send
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_user ON feedback(user_id, created_at);
-- For the equity-based personal risk rules (soba/broker/risk.py).
CREATE TABLE IF NOT EXISTS account_risk (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  day INTEGER NOT NULL,
  day_open TEXT,
  peak TEXT
);
-- A person's own practice markets (soba/practice). The seed is never stored: the server derives
-- it from the market id and its secret.
CREATE TABLE IF NOT EXISTS practice_markets (
  id TEXT PRIMARY KEY,                -- the market id
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  config TEXT NOT NULL,               -- JSON: scenario, difficulty, instruments, history
  blind INTEGER NOT NULL,             -- 1: the scenario is told only after the market ended
  instance TEXT NOT NULL,
  genesis INTEGER NOT NULL,
  started_sim INTEGER NOT NULL,
  sim INTEGER NOT NULL,               -- simulated time everything is processed up to
  speed REAL NOT NULL,
  paused INTEGER NOT NULL,
  status TEXT NOT NULL,               -- active | ended | lost
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS practice_markets_user ON practice_markets(user_id, status);
"""
