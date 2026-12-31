// Private copies of the books for the book reader (D1 somap-books, binding BOOKS).
// The upload page sends the file it has just uploaded, in parts, right after it saved the book record.
// Only the reader's token can fetch it, and only while the book's file is the one the copy was made for.
// No download is opened for parents or teachers; no book link or file is ever written to the repo or a log.
//   POST /kazi/bookfile/start  {bookId, sha256, size, name, mime}      staff admin
//   POST /kazi/bookfile/part?bookId=&sha=&i=   raw bytes (one part)   staff admin
//   POST /kazi/bookfile/done   {bookId, sha256}                        staff admin
//   GET  /kazi/reader/file?bookId=                                     reader token
import { _k } from './kazi.js';
import { HttpError } from './http.js';
import { fileFp, readerAuth } from './books.js';

export const PART = 1_500_000;              // D1 keeps a row under 2 MB
const MAX = 60 * 1024 * 1024;
const SHA = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9_-]{3,40}$/;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function store(env) {
  if (!env.BOOKS) throw new HttpError(503, 'NO_STORE', 'Hifadhi ya vitabu haipo.', 'Book store not configured.');
  return env.BOOKS;
}
async function bookRecord(fb, bookId) {
  const b = await fb.get(`books/${bookId}`, { fresh: true });
  if (!b || typeof b !== 'object' || /^deleted$/i.test(String(b.status || ''))) throw new HttpError(404, 'NO_BOOK', 'Kitabu hakipo.', 'Book not found.');
  return b;
}

export async function fileStart(env, staff, body, fb) {
  _k.assertAdmin(staff);
  const db = store(env); const now = _k.nowOf(env);
  const bookId = String(body.bookId || ''); const sha = String(body.sha256 || '').toLowerCase(); const size = Number(body.size);
  if (!ID.test(bookId) || !SHA.test(sha) || !(size > 0 && size <= MAX)) throw new HttpError(400, 'BAD_FILE', 'Faili si sahihi.', 'Bad file details.');
  await bookRecord(fb, bookId);
  const parts = Math.ceil(size / PART);
  const had = await db.prepare('SELECT complete FROM book_files WHERE book_id = ?1 AND sha256 = ?2').bind(bookId, sha).first();
  if (had && Number(had.complete)) return { ok: true, already: true, parts, partSize: PART };
  await db.prepare(`INSERT INTO book_files (book_id, sha256, size, name, mime, parts, school_id, by_email, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT(book_id, sha256) DO UPDATE SET created_at = excluded.created_at`).bind(bookId, sha, size, _k.s(body.name, 200), _k.s(body.mime, 120), parts, staff.schoolId, String(staff.email || ''), now).run();
  return { ok: true, parts, partSize: PART };
}

export async function filePart(env, staff, url, bytes) {
  _k.assertAdmin(staff);
  const db = store(env);
  const bookId = String(url.searchParams.get('bookId') || ''); const sha = String(url.searchParams.get('sha') || '').toLowerCase(); const i = Number(url.searchParams.get('i'));
  const row = ID.test(bookId) && SHA.test(sha) ? await db.prepare('SELECT size, parts, complete FROM book_files WHERE book_id = ?1 AND sha256 = ?2').bind(bookId, sha).first() : null;
  if (!row) throw new HttpError(404, 'NO_FILE', 'Anza upya.', 'Start the file first.');
  if (Number(row.complete)) return { ok: true, already: true };
  const want = i === row.parts - 1 ? row.size - PART * (row.parts - 1) : PART;
  if (!Number.isInteger(i) || i < 0 || i >= row.parts || bytes.length !== want) throw new HttpError(400, 'BAD_PART', 'Sehemu si sahihi.', 'Bad part.');
  await db.prepare('INSERT INTO book_file_parts (book_id, sha256, i, data) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(book_id, sha256, i) DO UPDATE SET data = excluded.data').bind(bookId, sha, i, bytes).run();
  return { ok: true };
}

async function joined(db, bookId, sha, parts) {
  const { results } = await db.prepare('SELECT i, data FROM book_file_parts WHERE book_id = ?1 AND sha256 = ?2 ORDER BY i').bind(bookId, sha).all();
  if ((results || []).length !== parts) return null;
  const chunks = results.map((r) => new Uint8Array(r.data));
  const out = new Uint8Array(chunks.reduce((t, c) => t + c.length, 0));
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export async function fileDone(env, staff, body, fb) {
  _k.assertAdmin(staff);
  const db = store(env); const now = _k.nowOf(env);
  const bookId = String(body.bookId || ''); const sha = String(body.sha256 || '').toLowerCase();
  const row = ID.test(bookId) && SHA.test(sha) ? await db.prepare('SELECT * FROM book_files WHERE book_id = ?1 AND sha256 = ?2').bind(bookId, sha).first() : null;
  if (!row) throw new HttpError(404, 'NO_FILE', 'Anza upya.', 'Start the file first.');
  const bytes = await joined(db, bookId, sha, row.parts);
  if (!bytes) throw new HttpError(409, 'PARTS_MISSING', 'Sehemu za faili hazijafika zote.', 'Some parts are missing.');
  if (hex(await crypto.subtle.digest('SHA-256', bytes)) !== sha) throw new HttpError(400, 'BAD_SHA', 'Faili limeharibika njiani. Jaribu tena.', 'The file arrived damaged.');
  const book = await bookRecord(fb, bookId);
  // The copy must be the book's own file: same size when the record knows it.
  const known = Number(book.fileSize);
  if (known > 0 && known !== row.size) throw new HttpError(409, 'NOT_THIS_FILE', 'Faili hili si la kitabu hiki (ukubwa tofauti).', 'This is not the file of this book (size differs).');
  await db.batch([
    db.prepare('UPDATE book_files SET complete = 1, done_at = ?3, book_fp = ?4 WHERE book_id = ?1 AND sha256 = ?2').bind(bookId, sha, now, fileFp(book)),
    // One copy per book: older copies go.
    db.prepare('DELETE FROM book_file_parts WHERE book_id = ?1 AND sha256 != ?2').bind(bookId, sha),
    db.prepare('DELETE FROM book_files WHERE book_id = ?1 AND sha256 != ?2').bind(bookId, sha),
  ]);
  // A book that waited for its file is read again.
  await env.DB.prepare('UPDATE kazi_books SET note = NULL WHERE book_id = ?1 AND file_fp = ?2').bind(bookId, fileFp(book)).run().catch(() => null);
  return { ok: true, size: row.size };
}

/** Is there a copy the reader may use for this book now? */
export async function copyState(env, bookId, fileFpNow) {
  if (!env.BOOKS) return 'none';
  const r = await env.BOOKS.prepare('SELECT book_fp FROM book_files WHERE book_id = ?1 AND complete = 1').bind(bookId).first().catch(() => null);
  if (!r) return 'none';
  return r.book_fp === fileFpNow ? 'private' : 'old';
}

/** bookId -> the file fingerprint its private copy was made for (complete copies only). */
export async function copyMap(env) {
  if (!env.BOOKS) return new Map();
  const { results } = await env.BOOKS.prepare('SELECT book_id, book_fp FROM book_files WHERE complete = 1').all().catch(() => ({ results: [] }));
  return new Map((results || []).map((r) => [r.book_id, r.book_fp]));
}

export async function readerFile(request, env) {
  await readerAuth(request, env);
  const bookId = String(new URL(request.url).searchParams.get('bookId') || '');
  if (!ID.test(bookId)) throw new HttpError(400, 'BAD_BOOK', 'Kitabu?', 'Bad book id.');
  const kb = await env.DB.prepare('SELECT file_fp FROM kazi_books WHERE book_id = ?1').bind(bookId).first();
  const db = store(env);
  const row = await db.prepare('SELECT * FROM book_files WHERE book_id = ?1 AND complete = 1').bind(bookId).first();
  if (!kb || !row) throw new HttpError(404, 'NO_COPY', 'Nakala ya kitabu haipo.', 'No private copy of this book.');
  if (row.book_fp !== kb.file_fp) throw new HttpError(409, 'OLD_COPY', 'Nakala ni ya faili la zamani.', 'The copy is of an older file.');
  const bytes = await joined(db, bookId, row.sha256, row.parts);
  if (!bytes) throw new HttpError(409, 'PARTS_MISSING', 'Nakala haijakamilika.', 'The copy is incomplete.');
  return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream', 'x-sha256': row.sha256, 'x-name': encodeURIComponent(row.name || ''), 'cache-control': 'no-store' } });
}
