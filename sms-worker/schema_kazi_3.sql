-- Kazi, step 3 (30 Dec 2026): a family is told once per class (a class whose paper comes later gets its own SMS).
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_3.sql
ALTER TABLE kazi_links ADD COLUMN sms_cls TEXT;
