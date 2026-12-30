-- Kazi (homework by SMS link): papers, pictures, links, attempts. D1 only, never Firebase.
-- npx wrangler d1 execute somap-sms --remote --file=schema_kazi.sql
-- Answers live only in kazi_papers.paper (private). The child's page receives publicQuestions() only.

-- One paper of one class and subject. kind: holiday | weekend | cat | exam. round groups the papers sent together.
CREATE TABLE IF NOT EXISTS kazi_papers (
  school_id     TEXT NOT NULL,
  id            TEXT NOT NULL,             -- e.g. likizo-2026-c3-math
  round         TEXT NOT NULL,             -- e.g. likizo-2026
  kind          TEXT NOT NULL DEFAULT 'holiday',
  year          INTEGER NOT NULL,          -- the school year whose pupils do it (their class in that year)
  cls           TEXT NOT NULL,             -- canonical class (Baby Class ... Class 7)
  subject       TEXT NOT NULL,             -- as the book writes it
  subject_key   TEXT NOT NULL,             -- canonical subject (math, arithmetic, science, ...)
  title         TEXT,
  language      TEXT,
  paper         TEXT NOT NULL,             -- full paper JSON WITH answers (teacher edits applied)
  original      TEXT,                      -- the paper as loaded
  source_id     TEXT,                      -- test copies: the paper they copy (pictures are shared)
  status        TEXT NOT NULL DEFAULT 'draft',  -- draft | waiting | approved | returned
  teacher_ids   TEXT,                      -- JSON [{id, name, phone}] active teachers of this class+subject
  return_reason TEXT,
  decided_by    TEXT,
  decided_at    INTEGER,
  teacher_sms_at INTEGER,                  -- first SMS to its teacher(s)
  reminder_at   INTEGER,                   -- second SMS
  no_answer     INTEGER NOT NULL DEFAULT 0, -- teacher did not answer the second SMS in time
  released_at   INTEGER,                   -- visible to families (approved, or released by the director)
  released_by   TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (school_id, id)
);
CREATE INDEX IF NOT EXISTS idx_kazi_papers_round ON kazi_papers (school_id, round, cls);

-- Pictures of a paper. The paper says "pic:<name>"; pages only ever see the random id.
CREATE TABLE IF NOT EXISTS kazi_pictures (
  id         TEXT PRIMARY KEY,             -- random, never tells what the picture shows
  school_id  TEXT NOT NULL,
  paper_id   TEXT NOT NULL,
  name       TEXT NOT NULL,                -- file name in the paper (private)
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (school_id, paper_id, name)
);

-- Settings of a round: opening and closing day, when answers show, second-SMS delay, the stop switch.
CREATE TABLE IF NOT EXISTS kazi_rounds (
  school_id   TEXT NOT NULL,
  round       TEXT NOT NULL,
  settings    TEXT NOT NULL,               -- JSON
  updated_by  TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (school_id, round)
);

-- One private link per teacher (owner = teacher id) or per family phone, per round.
CREATE TABLE IF NOT EXISTS kazi_links (
  key         TEXT PRIMARY KEY,            -- 14 random characters
  school_id   TEXT NOT NULL,
  round       TEXT NOT NULL,
  kind        TEXT NOT NULL,               -- teacher | family
  ref_hash    TEXT NOT NULL,
  owner       TEXT,                        -- teacher id (teacher links)
  name        TEXT,                        -- teacher first name (teacher links)
  phone       TEXT,                        -- msisdn 255...
  children    TEXT,                        -- family links: JSON [{studentId, name (first), cls}]
  is_test     INTEGER NOT NULL DEFAULT 0,
  sms_at      INTEGER,                     -- the link's SMS was queued (never twice)
  views       INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  UNIQUE (school_id, round, kind, ref_hash)
);

-- One attempt per child and paper; the final one is "sent". Marks per question as the Worker gave them.
CREATE TABLE IF NOT EXISTS kazi_attempts (
  school_id     TEXT NOT NULL,
  paper_id      TEXT NOT NULL,
  student_id    TEXT NOT NULL,
  link_key      TEXT NOT NULL,
  name          TEXT,                      -- first name only
  answers       TEXT,                      -- JSON { n: answer }
  items         TEXT,                      -- JSON markPaper items (after sending)
  teacher_marks TEXT,                      -- JSON { n: marks } given by the teacher (needsTeacher)
  score         REAL,
  total         REAL,
  started_at    INTEGER NOT NULL,
  saved_at      INTEGER NOT NULL,
  sent_at       INTEGER,
  changed_at    INTEGER,                   -- teacher changed the marks
  PRIMARY KEY (school_id, paper_id, student_id)
);

-- SMS waiting to go (pressed buttons, second SMS). Sent a few at a time by the card and by the cron.
CREATE TABLE IF NOT EXISTS kazi_outbox (
  id         TEXT PRIMARY KEY,             -- also the idempotency seed of the SMS
  school_id  TEXT NOT NULL,
  round      TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- teacher | reminder | family
  link_key   TEXT NOT NULL,
  msisdn     TEXT NOT NULL,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',  -- pending | sent | failed | held
  result     TEXT,
  tries      INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_kazi_outbox_pending ON kazi_outbox (status, created_at);
