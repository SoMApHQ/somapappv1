-- Parents' amounts refresh by themselves (2 Jan 2027). Run ONCE, BEFORE the deploy:
--   wrangler d1 execute somap-sms --remote --file=schema_amounts.sql
-- checked_at: when the Worker last compared this copy with today's Finance data. needs: why only finance.html can work it out (NULL = exact).
ALTER TABLE st_snapshots ADD COLUMN checked_at INTEGER;
ALTER TABLE st_snapshots ADD COLUMN needs TEXT;
-- Children waiting for the 10-minute job. Empty most of the time: a run with nothing to do reads no rows here.
CREATE TABLE IF NOT EXISTS st_dirty (
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  why TEXT,
  at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, year, student_id)
) WITHOUT ROWID;
-- What waited in approvalsPending at the last look (one row per school): what is gone since was decided.
CREATE TABLE IF NOT EXISTS st_watch (
  school_id TEXT PRIMARY KEY,
  pending TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
