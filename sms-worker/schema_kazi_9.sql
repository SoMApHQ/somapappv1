-- Kazi, step 9 (1 Jan 2027): the kind of each book. Only a "syllabus" book goes to the question reader;
-- a "story" book is for reading only (no questions, tests, CATs, exams, notes or scheme). NULL = not chosen yet (not read).
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_9.sql
ALTER TABLE kazi_books ADD COLUMN kind TEXT;
ALTER TABLE kazi_books ADD COLUMN kind_at INTEGER;
ALTER TABLE kazi_books ADD COLUMN kind_by TEXT;
