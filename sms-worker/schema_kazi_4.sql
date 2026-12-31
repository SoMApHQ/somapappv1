-- Kazi, step 4 (31 Dec 2026): one family link all year, failed SMS tried again on press.
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_4.sql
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
