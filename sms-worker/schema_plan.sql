-- "Chagua jinsi ya kulipa ada" (plan.js). Phones are kept only to send the "umethibitishwa" SMS and are
-- cleared one day after the link expires (31 January of the fee year). No child surname, no fee data.
CREATE TABLE IF NOT EXISTS plan_links (
  key TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  ref_hash TEXT NOT NULL,
  phone TEXT,
  children TEXT NOT NULL,
  preview INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  changes_day TEXT,
  changes_count INTEGER NOT NULL DEFAULT 0,
  notes_count INTEGER NOT NULL DEFAULT 0,
  is_test INTEGER NOT NULL DEFAULT 0,
  UNIQUE (school_id, year, ref_hash)
);
CREATE INDEX IF NOT EXISTS plan_links_expiry ON plan_links (expires_at);
CREATE TABLE IF NOT EXISTS plan_choices (
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  link_key TEXT NOT NULL,
  name TEXT,
  cls TEXT,
  choice TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  approval_id TEXT,
  queued_version INTEGER,
  decided_at INTEGER,
  decided_by TEXT,
  sms_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, year, student_id)
);
CREATE TABLE IF NOT EXISTS plan_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  link_key TEXT NOT NULL,
  student_id TEXT,
  name TEXT,
  cls TEXT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS plan_notes_school ON plan_notes (school_id, year, created_at);
CREATE TABLE IF NOT EXISTS plan_fin_alerts (
  school_id TEXT PRIMARY KEY,
  year INTEGER,
  pending INTEGER NOT NULL DEFAULT 0,
  pending_at INTEGER,
  last_sent_at INTEGER,
  day TEXT,
  sent_today INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
