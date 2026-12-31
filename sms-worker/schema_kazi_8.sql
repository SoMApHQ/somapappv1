-- Kazi, step 8 (31 Dec 2026): the internal scheme of each bank (book) per school and year.
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_8.sql
-- No row = the draft SoMAp works out from the book and the calendar. A row = the teacher moved or confirmed it.
CREATE TABLE IF NOT EXISTS kazi_schemes (
  school_id    TEXT NOT NULL,
  year         TEXT NOT NULL,
  bank_id      TEXT NOT NULL,
  starts       TEXT NOT NULL,          -- {chapter: monday of its first week}
  status       TEXT NOT NULL,          -- moved | confirmed
  teacher_id   TEXT,
  teacher_name TEXT,
  decided_at   INTEGER,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (school_id, year, bank_id)
);
