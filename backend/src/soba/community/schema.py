"""Tables of the community database (its own SQLite file, ``SOBA_COMMUNITY_DB``).

Why a second file: a slow search or a broken community can then never hold the lock of the broker's
database. People are referenced by their user id; trades, journals, lessons and results stay in the
main database. What is published of them is copied once into ``attachments.data`` and a trigger
keeps that copy from ever being changed.

Counts (comments, reactions, followers, members, reputation) are not stored. They are counted when
they are read, so they can't drift.
"""

VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- ------------------------------------------------------------------------------------- people
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',        -- experience, instruments, styles, interests, peer
  restricted INTEGER NOT NULL DEFAULT 0,  -- 1: only approved followers see the profile and posts
  privacy TEXT NOT NULL DEFAULT '{}',
  notify TEXT NOT NULL DEFAULT '{}',
  avatar_media TEXT,
  cover_media TEXT,
  official INTEGER NOT NULL DEFAULT 0,
  guidelines INTEGER NOT NULL,            -- the version that was accepted
  adult_at INTEGER,                       -- when "I am 18 or older" was confirmed (messages)
  joined_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  followee_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'requested')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id != followee_id)
);
CREATE INDEX IF NOT EXISTS follows_of ON follows(followee_id, status);
CREATE TABLE IF NOT EXISTS blocks (
  user_id TEXT NOT NULL,
  other_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, other_id)
);
CREATE INDEX IF NOT EXISTS blocks_other ON blocks(other_id, user_id);
CREATE TABLE IF NOT EXISTS mutes (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'post', 'group', 'tag')),
  ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, ref)
);

-- -------------------------------------------------------------------------------------- posts
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',        -- the fields of this type
  audience TEXT NOT NULL CHECK (audience IN ('public', 'followers', 'group', 'private')),
  group_id TEXT REFERENCES groups(id),
  status TEXT NOT NULL,                   -- published | pending | restricted | removed | archived
                                          -- | deleted. Separate from the audience.
  symbol TEXT,
  tf TEXT,
  lesson_id TEXT,
  beginner INTEGER NOT NULL DEFAULT 0,
  ai INTEGER NOT NULL DEFAULT 0,          -- substantially written with AI help
  announcement INTEGER NOT NULL DEFAULT 0,
  pinned_at INTEGER,
  accepted_id TEXT,                       -- a question's answer, chosen by its author
  resolved INTEGER NOT NULL DEFAULT 0,
  text_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  CHECK ((group_id IS NULL) = (audience != 'group'))
);
CREATE INDEX IF NOT EXISTS posts_new ON posts(status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS posts_group ON posts(group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS posts_lesson ON posts(lesson_id, created_at DESC);
CREATE INDEX IF NOT EXISTS posts_type ON posts(type, status, created_at DESC);
CREATE TABLE IF NOT EXISTS post_revisions (  -- earlier wording, visible to every reader
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL,
  replaced_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, n)
);
CREATE TABLE IF NOT EXISTS post_updates (    -- follow-ups of a chart idea; never changed
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  attachment_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS post_updates_post ON post_updates(post_id, created_at);
CREATE TRIGGER IF NOT EXISTS post_updates_fixed BEFORE UPDATE ON post_updates
  BEGIN SELECT RAISE(ABORT, 'published updates never change'); END;
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,   -- NULL until it is published
  position INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL DEFAULT '',            -- the private source record; never sent to readers
  market_id TEXT,                          -- for the fairness rules; never sent to readers
  data TEXT NOT NULL,                      -- what readers see
  verified INTEGER NOT NULL,               -- 1: SOBA took the facts from its own records
  sha256 TEXT NOT NULL,
  media_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_post ON attachments(post_id, position);
CREATE INDEX IF NOT EXISTS attachments_owner ON attachments(owner_id, post_id);
CREATE INDEX IF NOT EXISTS attachments_media ON attachments(media_id);
CREATE TRIGGER IF NOT EXISTS attachments_fixed
  BEFORE UPDATE OF owner_id, kind, ref, market_id, data, verified, sha256, created_at ON attachments
  BEGIN SELECT RAISE(ABORT, 'published records never change'); END;
CREATE TABLE IF NOT EXISTS post_tags (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (post_id, tag)
);
CREATE INDEX IF NOT EXISTS post_tags_tag ON post_tags(tag, post_id);
CREATE TABLE IF NOT EXISTS poll_votes (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  option INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  data TEXT NOT NULL,
  ai INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS drafts_user ON drafts(user_id, updated_at);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
  kind UNINDEXED, ref UNINDEXED, title, body, tokenize = 'porter unicode61');

-- --------------------------------------------------------------------------------- discussion
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES comments(id),
  root_id TEXT NOT NULL,
  depth INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  review TEXT,                             -- the topic of a structured review
  note_id TEXT,                            -- the room annotation it is about
  status TEXT NOT NULL,                    -- published | pending | removed | deleted
  text_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  edited_at INTEGER
);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, depth, created_at);
CREATE INDEX IF NOT EXISTS comments_root ON comments(root_id, created_at);
CREATE INDEX IF NOT EXISTS comments_author ON comments(author_id, created_at);
CREATE TABLE IF NOT EXISTS reactions (
  user_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('post', 'comment')),
  target_id TEXT NOT NULL,
  author_id TEXT NOT NULL,                 -- who wrote the target
  reaction TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target_kind, target_id)   -- one per person, so repeats can't count twice
);
CREATE INDEX IF NOT EXISTS reactions_target ON reactions(target_kind, target_id, reaction);
CREATE INDEX IF NOT EXISTS reactions_author ON reactions(author_id, reaction);
CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS saved (
  user_id TEXT NOT NULL,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE TABLE IF NOT EXISTS strategy_copies (   -- who a playbook setup was copied from
  user_id TEXT NOT NULL,
  setup_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  original TEXT NOT NULL,                  -- the version that was copied
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, setup_id)
);

-- ------------------------------------------------------------------------------------- groups
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  rules TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  topics TEXT NOT NULL DEFAULT '[]',
  lessons TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private', 'invite')),
  cover_media TEXT,
  official INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                    -- active | archived | removed
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'member')),
  status TEXT NOT NULL CHECK (status IN ('active', 'requested', 'invited', 'banned')),
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members(user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS group_one_owner ON group_members(group_id) WHERE role = 'owner';
CREATE TABLE IF NOT EXISTS group_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS group_audit_group ON group_audit(group_id, id);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  group_id TEXT REFERENCES groups(id),     -- NULL: an official event for everybody
  organizer_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  starts_at INTEGER NOT NULL,              -- real time, never simulated time
  minutes INTEGER NOT NULL,
  tz TEXT NOT NULL,
  capacity INTEGER,
  lesson_id TEXT,
  room_id TEXT,
  status TEXT NOT NULL,                    -- scheduled | canceled | removed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_time ON events(status, starts_at);
CREATE TABLE IF NOT EXISTS event_registrations (
  event_id TEXT NOT NULL REFERENCES events(id),
  user_id TEXT NOT NULL,
  remind INTEGER NOT NULL,
  reminded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, user_id)
);

-- ------------------------------------------------------------------------------ practice rooms
CREATE TABLE IF NOT EXISTS rooms (          -- its discussion is the post with the same id
  id TEXT PRIMARY KEY REFERENCES posts(id),
  host_id TEXT NOT NULL,
  market_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  question TEXT NOT NULL DEFAULT '',
  revealed_at INTEGER,
  revealed_sim INTEGER,
  closed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_people (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS room_notes (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  author_id TEXT NOT NULL,
  label TEXT NOT NULL,
  drawing TEXT NOT NULL,
  sim_t INTEGER NOT NULL,
  removed_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS room_notes_room ON room_notes(room_id, created_at);
CREATE TABLE IF NOT EXISTS room_answers (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL,
  view TEXT NOT NULL,                      -- up | down | sideways | unclear
  reasoning TEXT NOT NULL,
  invalidation TEXT NOT NULL,
  sim_t INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

-- ---------------------------------------------------------------------------------- messages
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  a_id TEXT NOT NULL,                      -- a_id < b_id, so two people share one conversation
  b_id TEXT NOT NULL,
  status TEXT NOT NULL,                    -- requested | open | declined
  requester_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (a_id, b_id),
  CHECK (a_id < b_id)
);
CREATE INDEX IF NOT EXISTS conversations_b ON conversations(b_id);
CREATE TABLE IF NOT EXISTS conversation_state (
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL,
  read_seq INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  seq INTEGER NOT NULL,
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  post_id TEXT,
  status TEXT NOT NULL,                    -- sent | deleted | removed
  created_at INTEGER NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS messages_sender ON messages(sender_id, created_at);

-- ------------------------------------------------------------- notifications, media, housekeeping
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  topic TEXT NOT NULL,                     -- unread ones about the same thing are one line
  actors TEXT NOT NULL,                    -- user ids, newest first
  data TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_one ON notifications(user_id, kind, topic)
  WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS notifications_target ON notifications(target_kind, target_id);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  purpose TEXT NOT NULL,                   -- post | avatar | cover | group
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  thumb BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_owner ON media(owner_id);
CREATE TABLE IF NOT EXISTS idempotency (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  what TEXT NOT NULL,
  ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS actions (         -- for the rate limits; kept for 2 days
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS actions_user ON actions(user_id, kind, created_at);
CREATE TABLE IF NOT EXISTS achievements (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  earned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

-- --------------------------------------------------------------------------------- moderation
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id TEXT,                        -- NULL: SOBA's own check
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_user TEXT NOT NULL,
  category TEXT NOT NULL,
  text TEXT NOT NULL,
  evidence TEXT NOT NULL,                  -- what was reported, as it was then
  status TEXT NOT NULL,                    -- open | acted | dismissed
  action_id INTEGER,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (reporter_id, target_kind, target_id)
);
CREATE INDEX IF NOT EXISTS reports_open ON reports(status, target_kind, target_id);
CREATE TABLE IF NOT EXISTS mod_actions (     -- append only
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  moderator_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_user TEXT NOT NULL,
  category TEXT NOT NULL,
  reason TEXT NOT NULL,                    -- told to the person
  note TEXT NOT NULL,                      -- for moderators
  before TEXT NOT NULL,
  until INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mod_actions_user ON mod_actions(target_user, id);
CREATE TRIGGER IF NOT EXISTS mod_actions_no_update BEFORE UPDATE ON mod_actions
  BEGIN SELECT RAISE(ABORT, 'the moderation log is append only'); END;
CREATE TRIGGER IF NOT EXISTS mod_actions_no_delete BEFORE DELETE ON mod_actions
  BEGIN SELECT RAISE(ABORT, 'the moderation log is append only'); END;
CREATE TABLE IF NOT EXISTS suspensions (
  user_id TEXT PRIMARY KEY,
  until INTEGER,                           -- NULL: permanent
  action_id INTEGER NOT NULL REFERENCES mod_actions(id)
);
CREATE TABLE IF NOT EXISTS appeals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id INTEGER NOT NULL UNIQUE REFERENCES mod_actions(id),
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,                    -- open | accepted | rejected
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  same_moderator INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
"""
