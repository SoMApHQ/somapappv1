-- Kazi, step 7 (31 Dec 2026): test books (hidden from every page, read by the reader) and the file each book had when first seen.
-- Run ONCE:  npx wrangler d1 execute somap-sms --remote --file=schema_kazi_7.sql
ALTER TABLE kazi_books ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kazi_books ADD COLUMN first_fp TEXT;
UPDATE kazi_books SET first_fp = file_fp WHERE changed_at IS NULL;
