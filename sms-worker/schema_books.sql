-- SoMAp private book copies (D1 somap-books, binding BOOKS). Only the book reader's token can fetch a file.
-- Run ONCE:  npx wrangler d1 execute somap-books --remote --file=schema_books.sql
-- One row per copy; the newest complete copy of a book is the one the reader gets, only while the book's file is unchanged.
CREATE TABLE IF NOT EXISTS book_files (
  book_id    TEXT NOT NULL,
  sha256     TEXT NOT NULL,          -- of the whole file
  size       INTEGER NOT NULL,
  name       TEXT,
  mime       TEXT,
  parts      INTEGER NOT NULL,
  book_fp    TEXT,                   -- the book record's file fingerprint when the copy was finished
  complete   INTEGER NOT NULL DEFAULT 0,
  school_id  TEXT,
  by_email   TEXT,
  created_at INTEGER NOT NULL,
  done_at    INTEGER,
  PRIMARY KEY (book_id, sha256)
);
CREATE TABLE IF NOT EXISTS book_file_parts (
  book_id TEXT NOT NULL,
  sha256  TEXT NOT NULL,
  i       INTEGER NOT NULL,
  data    BLOB NOT NULL,
  PRIMARY KEY (book_id, sha256, i)
);
