-- Kazi, step 6 (31 Dec 2026, the big push): book watch, the reader's queue, changed books, kinds of practice.
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_6.sql
-- Every book of the shared book list (Firebase books, read only) as the Worker last saw it, and its bank.
CREATE TABLE IF NOT EXISTS kazi_books (
  book_id    TEXT PRIMARY KEY,
  title      TEXT,
  cls        TEXT,                -- canon class ('' when unknown)
  cls_raw    TEXT,
  subject    TEXT,
  subject_key TEXT,
  year       TEXT,
  file_type  TEXT,                -- docx | pdf
  file_name  TEXT,
  file_fp    TEXT NOT NULL,       -- what identifies the file (id, version, size, replaced time)
  word       TEXT NOT NULL,       -- new | changed | reading | ready | removed
  word_at    INTEGER NOT NULL,
  bank_id    TEXT,                -- the bank made from it
  bank_fp    TEXT,                -- file_fp the bank was made from
  content_hash TEXT,              -- reported by the reader: an AB twin with the same file uses the same bank
  place      TEXT,                -- where the reader stopped (chapter)
  claimed_at INTEGER,
  note       TEXT,
  first_seen INTEGER NOT NULL,
  changed_at INTEGER
);
-- Banks: which book, archived (no new tests; history stays).
ALTER TABLE kazi_banks ADD COLUMN book_id TEXT;
ALTER TABLE kazi_banks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
-- Questions: gone = no longer in the book (hidden, kept); pending = new in a bank already checked (waits for the teacher).
ALTER TABLE kazi_bank_questions ADD COLUMN gone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kazi_bank_questions ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
-- Practice: the kind (quiz | test | cat | exam) and the topics chosen.
ALTER TABLE kazi_practice ADD COLUMN kind TEXT NOT NULL DEFAULT 'quiz';
