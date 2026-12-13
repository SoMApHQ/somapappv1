-- Ratiba (scheduled automatic sends), ratiba.js. Nothing is sent unless the per-kind switch is on.
CREATE TABLE IF NOT EXISTS rt_settings (
  school_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  daily_cap INTEGER NOT NULL DEFAULT 1200,
  alert_phone TEXT,
  next_at INTEGER,
  year INTEGER,
  updated_by TEXT,
  updated_at INTEGER,
  PRIMARY KEY (school_id, kind)
);
CREATE TABLE IF NOT EXISTS rt_jobs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  switch_key TEXT NOT NULL,
  title TEXT,
  year INTEGER,
  send_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  needs_ok INTEGER NOT NULL DEFAULT 1,
  ok_at INTEGER,
  ok_by TEXT,
  force_send INTEGER NOT NULL DEFAULT 0,
  cond TEXT,
  filter TEXT,
  max_age_ms INTEGER,
  week_key TEXT,
  built INTEGER NOT NULL DEFAULT 0,
  hold_reason TEXT,
  alerted TEXT,
  messages_total INTEGER NOT NULL DEFAULT 0,
  est_units INTEGER NOT NULL DEFAULT 0,
  reserved_units INTEGER,
  campaign_id TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  units_used INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS rt_jobs_due ON rt_jobs (status, send_at);
CREATE TABLE IF NOT EXISTS rt_messages (
  job_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  msisdn TEXT,
  text TEXT,
  ref TEXT,
  parts INTEGER NOT NULL DEFAULT 1,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, idx)
);

-- Children held out of every automatic send until released (released_at set). With fee > 0 the Worker releases the
-- hold by itself once Finance holds that per-child fee (the override was approved).
CREATE TABLE IF NOT EXISTS rt_holds (
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  reason TEXT,
  fee INTEGER,
  created_at INTEGER NOT NULL,
  released_at INTEGER,
  PRIMARY KEY (school_id, year, student_id)
);
