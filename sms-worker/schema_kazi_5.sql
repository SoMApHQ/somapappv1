-- Kazi, step 5 (1 Jan 2027): practice from a question bank (Part A3). Only new tables: nothing old is changed.
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_5.sql
-- One bank per book (class + subject): made once from the book, checked by the subject teacher before children see it.
CREATE TABLE IF NOT EXISTS kazi_banks (
  school_id      TEXT NOT NULL,
  id             TEXT NOT NULL,              -- bank-<class>-<subject>
  cls            TEXT NOT NULL,
  subject        TEXT NOT NULL,
  subject_key    TEXT NOT NULL,
  language       TEXT NOT NULL DEFAULT 'en',
  book           TEXT,                       -- the book's file name (never a link: books are not for download)
  topics         TEXT NOT NULL,              -- JSON [{ id, chapter, title }] in book order
  status         TEXT NOT NULL DEFAULT 'draft', -- draft | waiting | approved | returned
  teacher_ids    TEXT NOT NULL DEFAULT '[]',
  teacher_sms_at INTEGER,
  reminder_at    INTEGER,
  no_answer      INTEGER NOT NULL DEFAULT 0,
  decided_by     TEXT,
  decided_at     INTEGER,
  return_reason  TEXT,
  released_at    INTEGER,                    -- children can practise from it (teacher approved, or the office opened it after no answer)
  released_by    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (school_id, id)
);
-- The questions of a bank, one row each (qid never changes; a teacher's change is kept; the loader only adds).
CREATE TABLE IF NOT EXISTS kazi_bank_questions (
  school_id  TEXT NOT NULL,
  bank_id    TEXT NOT NULL,
  qid        TEXT NOT NULL,
  n          INTEGER NOT NULL,               -- order in the bank (book order)
  topic      TEXT NOT NULL,
  kind       TEXT,                           -- exercise | homework | cat | test | exam | activity
  q          TEXT NOT NULL,                  -- JSON question (text, figure, marks, input, scheme, learn, source)
  original   TEXT NOT NULL,
  removed    INTEGER NOT NULL DEFAULT 0,
  edited_at  INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, bank_id, qid)
);
-- One practice test of one child: the questions picked by the Worker, the answers, the marks. Never in report forms.
CREATE TABLE IF NOT EXISTS kazi_practice (
  school_id  TEXT NOT NULL,
  id         TEXT NOT NULL,
  student_id TEXT NOT NULL,
  link_key   TEXT NOT NULL,
  name       TEXT,
  bank_id    TEXT NOT NULL,
  cls        TEXT NOT NULL,
  subject    TEXT NOT NULL,
  topic      TEXT NOT NULL,                  -- a topic id, or 'mix'
  year       INTEGER NOT NULL,
  questions  TEXT NOT NULL,                  -- JSON: the questions as asked (n 1..N, qid)
  answers    TEXT,
  items      TEXT,
  score      REAL,
  total      REAL,
  started_at INTEGER NOT NULL,
  sent_at    INTEGER,
  PRIMARY KEY (school_id, id)
);
CREATE INDEX IF NOT EXISTS idx_kazi_practice_student ON kazi_practice (school_id, student_id, bank_id);
CREATE INDEX IF NOT EXISTS idx_kazi_practice_bank ON kazi_practice (school_id, bank_id, sent_at);
