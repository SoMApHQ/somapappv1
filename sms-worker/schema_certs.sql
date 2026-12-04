-- SoMAp Vyeti: certificate PDFs, in their OWN D1 database (binding CERTS, name somap-certs),
-- so certificates never eat into the space report cards use in somap-sms.
-- Apply: npm run db:init:certs
-- One PDF per owner (child or staff member) per batch_ref (one exam / graduation / staff round).
-- It holds every certificate page that owner won, so one SMS carries one link.
CREATE TABLE IF NOT EXISTS certs (
  key TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  owner_ref TEXT NOT NULL,
  batch_ref TEXT NOT NULL,
  kind TEXT,
  title TEXT,
  pdf BLOB NOT NULL,
  pdf_size INTEGER NOT NULL,
  pages INTEGER,
  filename TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_view_at INTEGER,
  UNIQUE (school_id, owner_ref, batch_ref)
);
CREATE INDEX IF NOT EXISTS certs_expiry ON certs (expires_at);
CREATE INDEX IF NOT EXISTS certs_batch ON certs (school_id, batch_ref);
