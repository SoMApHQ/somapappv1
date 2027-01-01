-- Kazi, Part B 4 (1 Jan 2027): what the book reader saves beside the questions: the book's table of contents
-- (topic_id '_toc') and short notes of each topic (in the book's language, with its pictures as pic:<name>).
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_10.sql
CREATE TABLE IF NOT EXISTS kazi_book_notes (
  school_id  TEXT NOT NULL,
  bank_id    TEXT NOT NULL,
  topic_id   TEXT NOT NULL,
  body       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, bank_id, topic_id)
);
