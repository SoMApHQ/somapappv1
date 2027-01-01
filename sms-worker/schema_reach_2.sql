-- What SwalaSMS says about each of our SMS (asked, read only, by the delivery audit). Nothing else is changed by the audit.
CREATE TABLE IF NOT EXISTS sms_audit (
  gateway_uid TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  msisdn TEXT,
  status TEXT NOT NULL,          -- delivered | failed | unknown (SwalaSMS's word kept in raw_status)
  raw_status TEXT,
  failure_reason TEXT,
  sender_id TEXT,
  queued_at TEXT,
  delivered_at TEXT,
  asked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sms_audit_phone ON sms_audit (school_id, msisdn);
-- The audit's saved results (counts, SwalaSMS ids to give SwalaSMS), one row per school and kind.
CREATE TABLE IF NOT EXISTS sms_audit_state (id TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL);
