"""Tables of the AI coach (schema version 9).

They hold what is new: conversations, permissions, memory, plans, proposals, usage. Trades, orders,
journal entries and results stay where they are; here they appear only as references.

Deleting a conversation deletes its messages, attachments, cards and feedback. ``coach_usage`` and
``coach_audit`` stay (they hold ids and counts, never what was said) for ``AUDIT_DAYS``.
"""

COACH_SCHEMA = """
CREATE TABLE IF NOT EXISTS coach_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS coach_consents (
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL,
  granted INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope)
);
CREATE TABLE IF NOT EXISTS coach_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  titled INTEGER NOT NULL DEFAULT 0,   -- 1: the user chose the name
  mode TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coach_conversations_user ON coach_conversations(user_id, updated_at);
CREATE TABLE IF NOT EXISTS coach_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES coach_conversations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,                  -- user | coach
  text TEXT NOT NULL,
  status TEXT NOT NULL,                -- done | running | stopped | failed
  mode TEXT NOT NULL,
  level TEXT NOT NULL,                 -- the assistance level it was written under
  data TEXT NOT NULL,                  -- steps, references, checks, error (never tool results)
  created_at INTEGER NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE TABLE IF NOT EXISTS coach_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES coach_messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  label TEXT NOT NULL,
  data TEXT NOT NULL                   -- the chart view the page sent; {} for records
);
CREATE INDEX IF NOT EXISTS coach_attachments_message ON coach_attachments(message_id);
CREATE TABLE IF NOT EXISTS coach_cards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  conversation_id TEXT NOT NULL REFERENCES coach_conversations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES coach_messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,                -- open | accepted | dismissed | answered | info
  data TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS coach_cards_message ON coach_cards(message_id);
CREATE TABLE IF NOT EXISTS coach_saved (
  user_id TEXT NOT NULL REFERENCES users(id),
  message_id TEXT NOT NULL REFERENCES coach_messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE TABLE IF NOT EXISTS coach_feedback (
  user_id TEXT NOT NULL REFERENCES users(id),
  message_id TEXT NOT NULL REFERENCES coach_messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE TABLE IF NOT EXISTS coach_memory (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,                -- user | coach (proposed, you confirmed)
  basis TEXT NOT NULL,                 -- stated (you said it) | records (seen in your records)
  confirmed INTEGER NOT NULL,          -- 1: you wrote, confirmed or corrected it
  archived INTEGER NOT NULL DEFAULT 0,
  refs TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coach_memory_user ON coach_memory(user_id, archived);
CREATE TABLE IF NOT EXISTS coach_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,                -- active | completed | abandoned
  primary_plan INTEGER NOT NULL,
  data TEXT NOT NULL,                  -- objective, measure, target, activities
  baseline TEXT NOT NULL,              -- the measurement when you accepted it, never rewritten
  history TEXT NOT NULL,               -- earlier versions of data, oldest first
  created_at INTEGER NOT NULL,
  review_at INTEGER NOT NULL,
  ended_at INTEGER,
  final TEXT
);
CREATE INDEX IF NOT EXISTS coach_plans_user ON coach_plans(user_id, status);
CREATE TABLE IF NOT EXISTS coach_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,                  -- day | session | week
  ref TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, ref)
);
CREATE TABLE IF NOT EXISTS coach_usage (
  run_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  tier TEXT NOT NULL,                  -- light | deep
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  status TEXT NOT NULL,                -- running | done | stopped | failed
  error TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  first_text_ms INTEGER,
  total_ms INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coach_usage_user ON coach_usage(user_id, created_at);
CREATE INDEX IF NOT EXISTS coach_usage_time ON coach_usage(created_at);
CREATE TABLE IF NOT EXISTS coach_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  run_id TEXT,
  kind TEXT NOT NULL,                  -- tool | denied | consent | card | memory | plan | ...
  data TEXT NOT NULL,                  -- names and ids only
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coach_audit_time ON coach_audit(created_at);
"""
