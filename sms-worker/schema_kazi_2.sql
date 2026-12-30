-- Kazi, step 2 (30 Dec 2026): records kept by student for good, and the question the child is on.
-- Run ONCE on a database made with schema_kazi.sql:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_2.sql
ALTER TABLE kazi_attempts ADD COLUMN round TEXT;
ALTER TABLE kazi_attempts ADD COLUMN kind TEXT;
ALTER TABLE kazi_attempts ADD COLUMN year INTEGER;
ALTER TABLE kazi_attempts ADD COLUMN cls TEXT;
ALTER TABLE kazi_attempts ADD COLUMN subject TEXT;
ALTER TABLE kazi_attempts ADD COLUMN paper_hash TEXT;
ALTER TABLE kazi_attempts ADD COLUMN pos INTEGER;
CREATE INDEX IF NOT EXISTS idx_kazi_attempts_student ON kazi_attempts (school_id, student_id);
-- Every version of a paper a child answered, so an old result always shows the questions as they were asked.
CREATE TABLE IF NOT EXISTS kazi_paper_versions (
  school_id  TEXT NOT NULL,
  paper_id   TEXT NOT NULL,
  hash       TEXT NOT NULL,
  paper      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, paper_id, hash)
);
