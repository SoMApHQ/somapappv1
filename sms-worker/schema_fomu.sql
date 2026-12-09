-- Fomu ya Kujiunga (online joining form). Database: somap-fomu (binding FOMU).
-- Apply with: npx wrangler d1 execute somap-fomu --remote --file=schema_fomu.sql
-- Private to the Worker: parents' details, health answers, photos and certificates never go to Firebase.

CREATE TABLE IF NOT EXISTS fj_forms (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,                 -- 14-character personal link key
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,                    -- the joining year (class below is the class IN this year)
  cls TEXT NOT NULL,
  source TEXT NOT NULL,                     -- office | shared | assisted
  status TEXT NOT NULL,                     -- draft | submitted | approved | joined | expired
  child_first TEXT, child_last TEXT, child_dob TEXT, child_key TEXT,
  phone TEXT,                               -- parent phone (E.164 digits); deleted when joined or expired
  phone_hash TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',          -- the whole form (JSON)
  referral TEXT,
  nmb_ref TEXT, nmb_ref_norm TEXT, paid_date TEXT,
  form_seq INTEGER, form_no TEXT,           -- given at approval, never earlier
  submitted_at INTEGER, decided_at INTEGER, decided_by TEXT, decision_note TEXT, rejections INTEGER NOT NULL DEFAULT 0,
  ht_decision TEXT, ht_remark TEXT, ht_name TEXT, ht_at INTEGER,
  draft_at INTEGER, reminders INTEGER NOT NULL DEFAULT 0, last_reminder_at INTEGER,
  sms_pending TEXT, sms_tries INTEGER NOT NULL DEFAULT 0,
  helper TEXT,                              -- {name, phone} of the secretary at creation
  views INTEGER NOT NULL DEFAULT 0, last_view_at INTEGER,
  created_by TEXT, created_role TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  joined_at INTEGER, student_key TEXT
);
-- One NMB reference = one form (per school, all years).
CREATE UNIQUE INDEX IF NOT EXISTS fj_ref_once ON fj_forms (school_id, nmb_ref_norm) WHERE nmb_ref_norm IS NOT NULL;
-- One number per school and year.
CREATE UNIQUE INDEX IF NOT EXISTS fj_number_once ON fj_forms (school_id, year, form_seq) WHERE form_seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS fj_school_year ON fj_forms (school_id, year, status);
CREATE INDEX IF NOT EXISTS fj_child ON fj_forms (school_id, year, child_dob);
CREATE INDEX IF NOT EXISTS fj_phone ON fj_forms (school_id, year, phone_hash);
CREATE INDEX IF NOT EXISTS fj_due ON fj_forms (status, sms_pending);

CREATE TABLE IF NOT EXISTS fj_counters (
  school_id TEXT NOT NULL, year INTEGER NOT NULL, last INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, year)
);

CREATE TABLE IF NOT EXISTS fj_files (
  form_id TEXT NOT NULL, kind TEXT NOT NULL,  -- child_photo | parent_photo | medical
  mime TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (form_id, kind)
);

-- Funnel counters for the shared link (opens, forms started) per school and year.
CREATE TABLE IF NOT EXISTS fj_stats (
  school_id TEXT NOT NULL, year INTEGER NOT NULL, opens INTEGER NOT NULL DEFAULT 0, starts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, year)
);

-- Rate limits (ip, phone, desk) per time window.
CREATE TABLE IF NOT EXISTS fj_guard (
  k TEXT NOT NULL, window_start INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (k, window_start)
);

-- Head of Finance alert per school: the waiting form, last SMS and today's count (hourly batch, 6 a day, no night SMS).
CREATE TABLE IF NOT EXISTS fj_fin_alerts (
  school_id TEXT PRIMARY KEY,
  pending_form TEXT, pending_at INTEGER,     -- an alert is waiting (held by the hour, the cap or the night)
  last_sent_at INTEGER, day TEXT, sent_today INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
