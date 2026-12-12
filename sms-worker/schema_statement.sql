-- "Taarifa ya malipo" + "Lipa sasa" + receipts (statement.js). Snapshots are finance.html's own figures,
-- uploaded by a logged-in staff page (js/statement_sync.js). Parents only read them. Phones are kept only
-- to send the parent's SMS and are cleared after the link expires.
CREATE TABLE IF NOT EXISTS st_links (
  key TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  ref_hash TEXT NOT NULL,
  phone TEXT,
  children TEXT NOT NULL,
  preview INTEGER NOT NULL DEFAULT 0,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  sends_day TEXT,
  sends_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (school_id, year, ref_hash)
);
CREATE INDEX IF NOT EXISTS st_links_expiry ON st_links (expires_at);
CREATE TABLE IF NOT EXISTS st_snapshots (
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  adm TEXT,
  data TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  made_by TEXT,
  brief TEXT,
  PRIMARY KEY (school_id, year, student_id)
);
CREATE INDEX IF NOT EXISTS st_snapshots_adm ON st_snapshots (school_id, year, adm);
-- Every payment reference ever used (fees, transport, graduation...), approved or pending.
CREATE TABLE IF NOT EXISTS pay_refs (
  school_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  source_id TEXT NOT NULL,
  module TEXT,
  student_key TEXT,
  student_adm TEXT,
  amount INTEGER,
  year INTEGER,
  status TEXT NOT NULL,
  source TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, ref, source_id)
);
CREATE INDEX IF NOT EXISTS pay_refs_ref ON pay_refs (school_id, ref);
CREATE TABLE IF NOT EXISTS pay_submissions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  link_key TEXT NOT NULL,
  student_id TEXT NOT NULL,
  adm TEXT,
  name TEXT,
  cls TEXT,
  module TEXT NOT NULL,
  amount INTEGER NOT NULL,
  paid_date TEXT NOT NULL,
  method TEXT NOT NULL,
  ref TEXT NOT NULL,
  paid_by TEXT NOT NULL,
  payer_contact TEXT NOT NULL,
  note TEXT,
  transport_month INTEGER,
  status TEXT NOT NULL,
  approval_id TEXT,
  reason TEXT,
  receipt_no TEXT,
  sms_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS pay_submissions_school ON pay_submissions (school_id, status);
CREATE TABLE IF NOT EXISTS receipt_seq (
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  last INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, year)
);
CREATE TABLE IF NOT EXISTS receipts (
  approval_id TEXT NOT NULL,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  receipt_no TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  student_id TEXT,
  adm TEXT,
  name TEXT,
  cls TEXT,
  module TEXT,
  amount INTEGER,
  ref TEXT,
  method TEXT,
  paid_date TEXT,
  paid_by TEXT,
  approved_at INTEGER,
  approved_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, approval_id)
);
CREATE TABLE IF NOT EXISTS pay_fin_alerts (
  school_id TEXT PRIMARY KEY,
  pending INTEGER NOT NULL DEFAULT 0,
  pending_at INTEGER,
  last_sent_at INTEGER,
  day TEXT,
  sent_today INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
