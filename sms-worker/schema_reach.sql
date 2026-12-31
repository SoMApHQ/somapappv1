-- Every SMS followed to the phone, and one parent-phone change (31 Dec 2026).
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_reach.sql
CREATE TABLE IF NOT EXISTS sms_followup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id TEXT NOT NULL,
  msisdn TEXT NOT NULL,
  message_id TEXT,
  called_by TEXT NOT NULL,
  called_at INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_sms_followup ON sms_followup (school_id, msisdn, called_at);
CREATE TABLE IF NOT EXISTS sms_resends (
  message_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  school_id TEXT NOT NULL,
  by_email TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (message_id, n)
);
CREATE TABLE IF NOT EXISTS phone_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id TEXT NOT NULL,
  old_msisdn TEXT NOT NULL,
  new_msisdn TEXT NOT NULL,
  students TEXT NOT NULL,
  prefone TEXT NOT NULL,
  fields TEXT,
  links TEXT,
  by_email TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_phone_changes ON phone_changes (school_id, at);
