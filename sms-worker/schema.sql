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

-- ===== Kazi (homework by SMS link): same as schema_kazi.sql =====

-- One paper of one class and subject. kind: holiday | weekend | cat | exam. round groups the papers sent together.
CREATE TABLE IF NOT EXISTS kazi_papers (
  school_id     TEXT NOT NULL,
  id            TEXT NOT NULL,             -- e.g. likizo-2026-c3-math
  round         TEXT NOT NULL,             -- e.g. likizo-2026
  kind          TEXT NOT NULL DEFAULT 'holiday',
  year          INTEGER NOT NULL,          -- the school year whose pupils do it (their class in that year)
  cls           TEXT NOT NULL,             -- canonical class (Baby Class ... Class 7)
  subject       TEXT NOT NULL,             -- as the book writes it
  subject_key   TEXT NOT NULL,             -- canonical subject (math, arithmetic, science, ...)
  title         TEXT,
  language      TEXT,
  paper         TEXT NOT NULL,             -- full paper JSON WITH answers (teacher edits applied)
  original      TEXT,                      -- the paper as loaded
  source_id     TEXT,                      -- test copies: the paper they copy (pictures are shared)
  status        TEXT NOT NULL DEFAULT 'draft',  -- draft | waiting | approved | returned
  teacher_ids   TEXT,                      -- JSON [{id, name, phone}] active teachers of this class+subject
  return_reason TEXT,
  decided_by    TEXT,
  decided_at    INTEGER,
  teacher_sms_at INTEGER,                  -- first SMS to its teacher(s)
  reminder_at   INTEGER,                   -- second SMS
  no_answer     INTEGER NOT NULL DEFAULT 0, -- teacher did not answer the second SMS in time
  released_at   INTEGER,                   -- visible to families (approved, or released by the director)
  released_by   TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (school_id, id)
);
CREATE INDEX IF NOT EXISTS idx_kazi_papers_round ON kazi_papers (school_id, round, cls);

-- Pictures of a paper. The paper says "pic:<name>"; pages only ever see the random id.
CREATE TABLE IF NOT EXISTS kazi_pictures (
  id         TEXT PRIMARY KEY,             -- random, never tells what the picture shows
  school_id  TEXT NOT NULL,
  paper_id   TEXT NOT NULL,
  name       TEXT NOT NULL,                -- file name in the paper (private)
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (school_id, paper_id, name)
);

-- Settings of a round: opening and closing day, when answers show, second-SMS delay, the stop switch.
CREATE TABLE IF NOT EXISTS kazi_rounds (
  school_id   TEXT NOT NULL,
  round       TEXT NOT NULL,
  settings    TEXT NOT NULL,               -- JSON
  updated_by  TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (school_id, round)
);

-- One private link per teacher (owner = teacher id) or per family phone, per round.
CREATE TABLE IF NOT EXISTS kazi_links (
  key         TEXT PRIMARY KEY,            -- 14 random characters
  school_id   TEXT NOT NULL,
  round       TEXT NOT NULL,
  kind        TEXT NOT NULL,               -- teacher | family
  ref_hash    TEXT NOT NULL,
  owner       TEXT,                        -- teacher id (teacher links)
  name        TEXT,                        -- teacher first name (teacher links)
  phone       TEXT,                        -- msisdn 255...
  children    TEXT,                        -- family links: JSON [{studentId, name (first), cls}]
  is_test     INTEGER NOT NULL DEFAULT 0,
  sms_at      INTEGER,                     -- the link's SMS was queued (never twice)
  views       INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  UNIQUE (school_id, round, kind, ref_hash)
);

-- One attempt per child and paper; the final one is "sent". Marks per question as the Worker gave them.
CREATE TABLE IF NOT EXISTS kazi_attempts (
  school_id     TEXT NOT NULL,
  paper_id      TEXT NOT NULL,
  student_id    TEXT NOT NULL,
  link_key      TEXT NOT NULL,
  name          TEXT,                      -- first name only
  answers       TEXT,                      -- JSON { n: answer }
  items         TEXT,                      -- JSON markPaper items (after sending)
  teacher_marks TEXT,                      -- JSON { n: marks } given by the teacher (needsTeacher)
  score         REAL,
  total         REAL,
  started_at    INTEGER NOT NULL,
  saved_at      INTEGER NOT NULL,
  sent_at       INTEGER,
  changed_at    INTEGER,                   -- teacher changed the marks
  PRIMARY KEY (school_id, paper_id, student_id)
);

-- SMS waiting to go (pressed buttons, second SMS). Sent a few at a time by the card and by the cron.
CREATE TABLE IF NOT EXISTS kazi_outbox (
  id         TEXT PRIMARY KEY,             -- also the idempotency seed of the SMS
  school_id  TEXT NOT NULL,
  round      TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- teacher | reminder | family
  link_key   TEXT NOT NULL,
  msisdn     TEXT NOT NULL,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',  -- pending | sent | failed | held
  result     TEXT,
  tries      INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_kazi_outbox_pending ON kazi_outbox (status, created_at);

-- ===== Kazi step 2: same as schema_kazi_2.sql =====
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

-- ===== Kazi step 3: same as schema_kazi_3.sql =====
ALTER TABLE kazi_links ADD COLUMN sms_cls TEXT;

-- Which round's SMS each family link has had (the link itself is no longer tied to one round).
CREATE TABLE IF NOT EXISTS kazi_family_rounds (
  school_id TEXT NOT NULL,
  round     TEXT NOT NULL,
  link_key  TEXT NOT NULL,
  sms_at    INTEGER,
  sms_cls   TEXT,
  PRIMARY KEY (school_id, round, link_key)
);
INSERT OR IGNORE INTO kazi_family_rounds (school_id, round, link_key, sms_at, sms_cls)
  SELECT school_id, round, key, sms_at, sms_cls FROM kazi_links WHERE kind = 'family' AND sms_at IS NOT NULL;
-- The office can end a family link (a phone changed); the new phone gets a new link, the child's history stays (it is kept by student).
ALTER TABLE kazi_links ADD COLUMN ended_at INTEGER;
ALTER TABLE kazi_links ADD COLUMN ended_by TEXT;
CREATE INDEX IF NOT EXISTS idx_kazi_links_family_phone ON kazi_links (school_id, kind, phone);
-- A failed SMS tried again gets a new gateway seed (retry = 1, 2, ...).
ALTER TABLE kazi_outbox ADD COLUMN retry INTEGER NOT NULL DEFAULT 0;
-- Family links that are still live last 400 days from now (then 400 days from each use).
UPDATE kazi_links SET expires_at = MAX(expires_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000 + 400 * 86400000)
  WHERE kind = 'family' AND is_test = 0 AND expires_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000;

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

CREATE TABLE IF NOT EXISTS kazi_banks (
  school_id      TEXT NOT NULL,
  id             TEXT NOT NULL,              -- bank-<class>-<subject>
  cls            TEXT NOT NULL,
  subject        TEXT NOT NULL,
  subject_key    TEXT NOT NULL,
  language       TEXT NOT NULL DEFAULT 'en',
  book           TEXT,                       -- the book's file name (never a link: books are not for download)
  topics         TEXT NOT NULL,              -- JSON [{ id, chapter, title }] in book order
  status         TEXT NOT NULL DEFAULT 'draft', -- draft | waiting | approved | returned
  teacher_ids    TEXT NOT NULL DEFAULT '[]',
  teacher_sms_at INTEGER,
  reminder_at    INTEGER,
  no_answer      INTEGER NOT NULL DEFAULT 0,
  decided_by     TEXT,
  decided_at     INTEGER,
  return_reason  TEXT,
  released_at    INTEGER,                    -- children can practise from it (teacher approved, or the office opened it after no answer)
  released_by    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (school_id, id)
);
-- The questions of a bank, one row each (qid never changes; a teacher's change is kept; the loader only adds).
CREATE TABLE IF NOT EXISTS kazi_bank_questions (
  school_id  TEXT NOT NULL,
  bank_id    TEXT NOT NULL,
  qid        TEXT NOT NULL,
  n          INTEGER NOT NULL,               -- order in the bank (book order)
  topic      TEXT NOT NULL,
  kind       TEXT,                           -- exercise | homework | cat | test | exam | activity
  q          TEXT NOT NULL,                  -- JSON question (text, figure, marks, input, scheme, learn, source)
  original   TEXT NOT NULL,
  removed    INTEGER NOT NULL DEFAULT 0,
  edited_at  INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, bank_id, qid)
);
-- One practice test of one child: the questions picked by the Worker, the answers, the marks. Never in report forms.
CREATE TABLE IF NOT EXISTS kazi_practice (
  school_id  TEXT NOT NULL,
  id         TEXT NOT NULL,
  student_id TEXT NOT NULL,
  link_key   TEXT NOT NULL,
  name       TEXT,
  bank_id    TEXT NOT NULL,
  cls        TEXT NOT NULL,
  subject    TEXT NOT NULL,
  topic      TEXT NOT NULL,                  -- a topic id, or 'mix'
  year       INTEGER NOT NULL,
  questions  TEXT NOT NULL,                  -- JSON: the questions as asked (n 1..N, qid)
  answers    TEXT,
  items      TEXT,
  score      REAL,
  total      REAL,
  started_at INTEGER NOT NULL,
  sent_at    INTEGER,
  PRIMARY KEY (school_id, id)
);
CREATE INDEX IF NOT EXISTS idx_kazi_practice_student ON kazi_practice (school_id, student_id, bank_id);
CREATE INDEX IF NOT EXISTS idx_kazi_practice_bank ON kazi_practice (school_id, bank_id, sent_at);
CREATE TABLE IF NOT EXISTS kazi_books (
  book_id    TEXT PRIMARY KEY,
  title      TEXT,
  cls        TEXT,                -- canon class ('' when unknown)
  cls_raw    TEXT,
  subject    TEXT,
  subject_key TEXT,
  year       TEXT,
  file_type  TEXT,                -- docx | pdf
  file_name  TEXT,
  file_fp    TEXT NOT NULL,       -- what identifies the file (id, version, size, replaced time)
  word       TEXT NOT NULL,       -- new | changed | reading | ready | removed
  word_at    INTEGER NOT NULL,
  bank_id    TEXT,                -- the bank made from it
  bank_fp    TEXT,                -- file_fp the bank was made from
  content_hash TEXT,              -- reported by the reader: an AB twin with the same file uses the same bank
  place      TEXT,                -- where the reader stopped (chapter)
  claimed_at INTEGER,
  note       TEXT,
  first_seen INTEGER NOT NULL,
  changed_at INTEGER
);
-- Banks: which book, archived (no new tests; history stays).
ALTER TABLE kazi_banks ADD COLUMN book_id TEXT;
ALTER TABLE kazi_banks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
-- Questions: gone = no longer in the book (hidden, kept); pending = new in a bank already checked (waits for the teacher).
ALTER TABLE kazi_bank_questions ADD COLUMN gone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kazi_bank_questions ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
-- Practice: the kind (quiz | test | cat | exam) and the topics chosen.
ALTER TABLE kazi_practice ADD COLUMN kind TEXT NOT NULL DEFAULT 'quiz';
ALTER TABLE kazi_books ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kazi_books ADD COLUMN first_fp TEXT;
CREATE TABLE IF NOT EXISTS kazi_schemes (
  school_id    TEXT NOT NULL,
  year         TEXT NOT NULL,
  bank_id      TEXT NOT NULL,
  starts       TEXT NOT NULL,          -- {chapter: monday of its first week}
  status       TEXT NOT NULL,          -- moved | confirmed
  teacher_id   TEXT,
  teacher_name TEXT,
  decided_at   INTEGER,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (school_id, year, bank_id)
);

ALTER TABLE kazi_books ADD COLUMN kind TEXT;
ALTER TABLE kazi_books ADD COLUMN kind_at INTEGER;
ALTER TABLE kazi_books ADD COLUMN kind_by TEXT;
CREATE TABLE IF NOT EXISTS kazi_book_notes (
  school_id  TEXT NOT NULL,
  bank_id    TEXT NOT NULL,
  topic_id   TEXT NOT NULL,
  body       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, bank_id, topic_id)
);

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

-- D1 repair (2 Jan 2027): counts instead of reading every question; indexes for the queries that scanned whole tables.
CREATE TABLE IF NOT EXISTS kazi_bank_counts (school_id TEXT NOT NULL, bank_id TEXT NOT NULL, counts TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (school_id, bank_id));
CREATE TABLE IF NOT EXISTS kazi_bank_hidden (school_id TEXT NOT NULL, bank_id TEXT NOT NULL, sig_key TEXT NOT NULL, hidden TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (school_id, bank_id));
CREATE INDEX IF NOT EXISTS kazi_bank_q_topic ON kazi_bank_questions (school_id, bank_id, topic);
CREATE INDEX IF NOT EXISTS st_snapshots_student ON st_snapshots (school_id, student_id);
CREATE INDEX IF NOT EXISTS pay_refs_pending ON pay_refs (school_id, source, status, updated_at);
CREATE INDEX IF NOT EXISTS messages_ref ON messages (ref);
-- Rows read and written by the Worker each day (UTC day, the same day as Cloudflare's limit), and whether the director was told.
CREATE TABLE IF NOT EXISTS d1_usage (day TEXT PRIMARY KEY, reads INTEGER NOT NULL DEFAULT 0, writes INTEGER NOT NULL DEFAULT 0, alerted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS kazi_outbox_round ON kazi_outbox (school_id, round, kind);

-- ===== Parents' amounts (same as schema_amounts.sql) =====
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
