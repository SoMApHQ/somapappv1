-- D1 repair (2 Jan 2027): counts instead of reading every question; indexes for the queries that scanned whole tables.
CREATE TABLE IF NOT EXISTS kazi_bank_counts (
  school_id TEXT NOT NULL, bank_id TEXT NOT NULL, topic TEXT NOT NULL,
  removed INTEGER NOT NULL, pending INTEGER NOT NULL, jrem INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (school_id, bank_id, topic, removed, pending, jrem)
);
CREATE TABLE IF NOT EXISTS kazi_bank_hidden (school_id TEXT NOT NULL, bank_id TEXT NOT NULL, sig_key TEXT NOT NULL, hidden TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (school_id, bank_id));
CREATE INDEX IF NOT EXISTS kazi_bank_q_topic ON kazi_bank_questions (school_id, bank_id, topic);
CREATE INDEX IF NOT EXISTS st_snapshots_student ON st_snapshots (school_id, student_id);
CREATE INDEX IF NOT EXISTS pay_refs_pending ON pay_refs (school_id, source, status, updated_at);
CREATE INDEX IF NOT EXISTS messages_ref ON messages (ref);
-- Rows read and written by the Worker each day (UTC day, the same day as Cloudflare's limit), and whether the director was told.
CREATE TABLE IF NOT EXISTS d1_usage (day TEXT PRIMARY KEY, reads INTEGER NOT NULL DEFAULT 0, writes INTEGER NOT NULL DEFAULT 0, alerted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS kazi_outbox_round ON kazi_outbox (school_id, round, kind);
