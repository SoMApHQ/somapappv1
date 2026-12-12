-- SoMAp SMS (Mawasiliano) — Cloudflare D1 schema. Private to the Worker:
-- nothing here is ever visible through Firebase. Safe to run more than once.

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER,
  updated_by TEXT
);

-- Per-school SMS settings (who may send, limits, price).
CREATE TABLE IF NOT EXISTS school_settings (
  school_id TEXT PRIMARY KEY,
  allowed_roles TEXT NOT NULL DEFAULT '["admin","accountant","head_teacher"]',
  daily_limit INTEGER NOT NULL DEFAULT 1000,
  approval_above INTEGER NOT NULL DEFAULT 0,
  price_per_sms INTEGER,
  updated_at INTEGER,
  updated_by TEXT
);

-- Each school's own Sender ID (filled in Phase 6).
CREATE TABLE IF NOT EXISTS school_senders (
  school_id TEXT PRIMARY KEY,
  sender_id TEXT,
  status TEXT,
  is_usable INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);

-- Wallets in SMS units. 'test' = dry-run + sandbox, 'live' = real sends.
CREATE TABLE IF NOT EXISTS wallets (
  school_id TEXT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('test', 'live')),
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at INTEGER,
  PRIMARY KEY (school_id, bucket)
);

-- Every wallet change, forever.
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER,
  kind TEXT NOT NULL,          -- reserve | refund | adjust | topup | shortfall
  ref TEXT,
  note TEXT,
  actor TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_school ON ledger (school_id, bucket, created_at);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  mode TEXT NOT NULL,          -- dryrun | sandbox | live
  purpose TEXT NOT NULL,
  name TEXT,
  sender_id TEXT,
  created_by TEXT NOT NULL,
  created_role TEXT,
  status TEXT NOT NULL,        -- open | closed
  est_recipients INTEGER,
  est_units INTEGER,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  units_used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS campaigns_school ON campaigns (school_id, created_at);

-- One row per browser chunk (~200 messages). The idempotency key makes retries safe.
CREATE TABLE IF NOT EXISTS chunks (
  campaign_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  school_id TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  status TEXT NOT NULL,        -- reserved | unknown | done | failed
  units_reserved INTEGER NOT NULL DEFAULT 0,
  units_used INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  PRIMARY KEY (campaign_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  item_index INTEGER NOT NULL,
  school_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  msisdn TEXT,
  text TEXT,
  text_hash TEXT,
  ref TEXT,
  units_est INTEGER NOT NULL DEFAULT 0,
  units INTEGER,
  status TEXT NOT NULL,        -- pending | queued | sent | delivered | failed | rejected | unknown | dryrun
  gateway_uid TEXT,
  failure_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS messages_school_time ON messages (school_id, bucket, created_at);
CREATE INDEX IF NOT EXISTS messages_campaign ON messages (campaign_id, chunk_index);
CREATE INDEX IF NOT EXISTS messages_gateway ON messages (gateway_uid);
CREATE INDEX IF NOT EXISTS messages_phone ON messages (school_id, msisdn, created_at);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  event TEXT,
  received_at INTEGER NOT NULL
);

-- HQ live "pipe test" sends (to HQ test numbers only).
CREATE TABLE IF NOT EXISTS pipe_tests (
  id TEXT PRIMARY KEY,
  actor TEXT,
  msisdn TEXT,
  sender_id TEXT,
  text TEXT,
  status TEXT,
  gateway_uid TEXT,
  response TEXT,
  created_at INTEGER NOT NULL
);

-- Saved message templates (Violezo), per school. (Added in Phase 4.)
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS templates_school ON templates (school_id, updated_at);

-- Matokeo report cards (2026-11-26). Private to the Worker.
-- pdf = the EXACT A4 PDF generatereportform.html draws with drawReportCard().
-- One row per school + student + exam; the random key is what the SMS link carries.
CREATE TABLE IF NOT EXISTS reports (
  key TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_ref TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  pdf BLOB NOT NULL,
  pdf_size INTEGER NOT NULL,
  filename TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  UNIQUE (school_id, student_ref, exam_id)
);
CREATE INDEX IF NOT EXISTS reports_expiry ON reports (expires_at);

-- Wrong-key rate limit for the public /r page (IP stored only as a hash).
CREATE TABLE IF NOT EXISTS report_guard (
  ip TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, window_start)
);

-- Vyeti (certificates by SMS, 2026-12-04): per-school settings (JSON: award depths, categories,
-- automatic batches on/off, delay, head-teacher approval). Certificate PDFs live in somap-certs.
CREATE TABLE IF NOT EXISTS vyeti_settings (
  school_id TEXT PRIMARY KEY,
  settings TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER
);

-- Vyeti scheduled batches (Phase 2, 2026-12-04): certificates sent automatically after results.
-- One row per batch; the final SMS texts are in vyeti_messages; sending reuses campaigns/chunks/messages.
CREATE TABLE IF NOT EXISTS vyeti_batches (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  school_name TEXT,
  batch_ref TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT,
  source TEXT,
  source_campaign_id TEXT,
  plan TEXT,
  status TEXT NOT NULL,          -- preparing | scheduled | sending | sent | held | cancelled
  send_at INTEGER NOT NULL,
  needs_approval INTEGER NOT NULL DEFAULT 0,
  approved_by TEXT,
  approved_at INTEGER,
  owners_total INTEGER,
  messages_total INTEGER NOT NULL DEFAULT 0,
  est_units INTEGER NOT NULL DEFAULT 0,
  reserved_units INTEGER,
  send_mode TEXT,
  hold_reason TEXT,
  campaign_id TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  units_used INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  cancelled_by TEXT,
  created_by TEXT NOT NULL,
  created_role TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS vyeti_batches_due ON vyeti_batches (status, send_at);
CREATE INDEX IF NOT EXISTS vyeti_batches_school ON vyeti_batches (school_id, created_at);
CREATE TABLE IF NOT EXISTS vyeti_messages (
  batch_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  msisdn TEXT NOT NULL,
  text TEXT NOT NULL,
  ref TEXT,
  parts INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (batch_id, idx)
);

INSERT OR IGNORE INTO config (key, value, updated_at, updated_by) VALUES
  ('mode', 'dryrun', 0, 'schema'),
  ('active_gateway', 'swalasms', 0, 'schema'),
  ('fallback_sender_id', '', 0, 'schema'),
  ('sandbox_sender_id', '', 0, 'schema'),
  ('buy_price_per_sms', '13', 0, 'schema');

-- Ada (fee marketing by SMS, 2026-12-05): one fee-page link per parent phone and fee year.
-- ref_hash = SHA-256 of school|year|phone (the phone itself is never stored). payload = JSON
-- { children:[{ name (first name only), cls (class in the fee year) }] }. Public GET /ada?k=.
CREATE TABLE IF NOT EXISTS ada_links (
  key TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  ref_hash TEXT NOT NULL,
  payload TEXT NOT NULL,
  pdf_allowed INTEGER NOT NULL DEFAULT 0,
  preview INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  UNIQUE (school_id, year, ref_hash)
);
CREATE INDEX IF NOT EXISTS ada_links_expiry ON ada_links (expires_at);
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
