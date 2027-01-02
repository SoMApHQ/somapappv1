// Book watch and the reader's queue (the big push, steps 3 to 6).
// The Worker reads the shared book list (Firebase `books`, READ ONLY) on its timer and keeps what it saw in D1 (kazi_books):
// a new book, a replaced file, a changed class or subject, an archived book. Each book has one short word:
//   new (Kipya) | changed (Kimebadilika) | reading (Kinasomwa) | ready (Tayari) | removed (Kimeondolewa)
// The reader (a scheduled Claude Code run on the director's computer; SoMAp has no AI inside) asks for the next book,
// reads it, makes the bank, checks it and sends it here; the Worker loads it as a draft for every school.
//
// Reader (personal token KAZI_READER_TOKEN, nothing else: it cannot send SMS, change Firebase or publish code):
//  GET  /kazi/reader/next                 the next book to read (or { none:true }); a book left half-read comes first
//  POST /kazi/reader/place                { bookId, place }  where it stopped (a chapter), to continue after a stop
//  POST /kazi/reader/load                 { bookId, contentHash, bank, pics:{ name: base64 } }  the finished bank, loaded as a draft
//  POST /kazi/reader/status               { state, why, title, place, savedAt }  what the reader does now (shown in the card)
//  POST /kazi/reader/fail                 { bookId, why }  the book could not be read (it waits for a person)
// Staff: GET /kazi/books  every book with its word and date, and the subjects of each class that have no book.
import { _k } from './kazi.js';
import { usageToday } from './d1usage.js';
import { recountStmts } from './bankcounts.js';
import { HttpError, json } from './http.js';
import { sha256Hex } from './util.js';
import marker from '../../shared/homework_marker.js';
import { copyMap, copyState } from './bookfiles.js';

/** A copy kept on the director's computer (VITABU) may be used only for a book listed at the first watch, while its file is unchanged. */
export const legacyOk = (r, firstWatch) => !Number(r.is_test) && Number(r.first_seen) === firstWatch && Boolean(r.first_fp) && r.first_fp === r.file_fp;
export const WORDS = { new: 'Kipya', changed: 'Kimebadilika', reading: 'Kinasomwa', ready: 'Tayari', removed: 'Kimeondolewa', story: 'Hadithi', nokind: 'Aina haijachaguliwa' };
// The kind of a book, chosen on the upload page: a syllabus book goes to the question reader; a story book is for reading only.
export const KINDS = ['syllabus', 'story'];
const kindOf = (b) => (KINDS.includes(b && b.bookKind) ? b.bookKind : null);
/** The word shown for a book: a story book is "Hadithi"; a book whose kind is not chosen waits ("Aina haijachaguliwa"). */
const shownWord = (r) => (r.word === 'removed' ? 'removed' : r.kind === 'story' ? 'story' : !r.kind && !r.bank_id ? 'nokind' : r.word);
const WATCH_EVERY = 60 * 60 * 1000;      // the book list is read once an hour
const CLAIM_MS = 12 * 60 * 60 * 1000;     // a book "being read" with no news for 12 hours goes back to the list
const SCHOOL = 'socrates-school';
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function fileFp(b) {
  return [b.driveFileId, b.asset_id, b.public_id, b.version, b.fileSize, b.replacedAt, b.word_drive_file_id, b.url].map((x) => String(x == null ? '' : x)).join('|');
}
// A test book (upload page "majaribio"): archived in the book list so that no page shows it, but the reader reads it. Gone only when deleted.
const isTestBook = (b) => Boolean(b && b.kaziTest === true);
const isGone = (b) => (isTestBook(b) ? /^deleted$/i : /^(archived|deleted)$/i).test(String((b && b.status) || 'active'));
const fileTypeOf = (b) => (b.primary_file_type || (/\.docx?(\?|$)/i.test(String(b.fileName || b.url || '')) ? 'docx' : 'pdf'));

/** One pass of the book watch: compare the book list with what the Worker knows. Returns the changes. */
export async function watchBooks(env, fb, now, force) {
  const db = env.DB;
  const last = await db.prepare("SELECT settings FROM kazi_rounds WHERE school_id = '*' AND round = 'books'").first().catch(() => null);
  const lastAt = last ? Number(JSON.parse(last.settings).at || 0) : 0;
  if (!force && now - lastAt < WATCH_EVERY) return null;
  const list = (await fb.get('books')) || {};
  const { results } = await db.prepare('SELECT * FROM kazi_books').all();
  const known = new Map((results || []).map((r) => [r.book_id, r]));
  const stmts = []; const out = { new: 0, changed: 0, removed: 0 };
  for (const [id, b] of Object.entries(list)) {
    if (!b || typeof b !== 'object') continue;
    const cls = _k.canonClass(b.class); const subject = String(b.subject || '').trim(); const fp = fileFp(b);
    const k = known.get(id);
    if (isGone(b)) {
      if (k && k.word !== 'removed') { stmts.push(db.prepare("UPDATE kazi_books SET word = 'removed', word_at = ?2, changed_at = ?2 WHERE book_id = ?1").bind(id, now)); out.removed++; }
      else if (!k) stmts.push(db.prepare(`INSERT INTO kazi_books (book_id, title, cls, cls_raw, subject, subject_key, year, file_type, file_name, file_fp, word, word_at, first_seen, is_test, first_fp)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'removed', ?11, ?11, ?12, ?10)`).bind(id, b.title || '', cls, b.class || '', subject, _k.subjectKey(subject), String(b.year || ''), fileTypeOf(b), b.fileName || '', fp, now, isTestBook(b) ? 1 : 0));
      continue;
    }
    if (!k) {
      stmts.push(db.prepare(`INSERT INTO kazi_books (book_id, title, cls, cls_raw, subject, subject_key, year, file_type, file_name, file_fp, word, word_at, first_seen, is_test, first_fp, kind, kind_at, kind_by)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'new', ?11, ?11, ?12, ?10, ?13, ?14, ?15)`).bind(id, b.title || '', cls, b.class || '', subject, _k.subjectKey(subject), String(b.year || ''), fileTypeOf(b), b.fileName || '', fp, now, isTestBook(b) ? 1 : 0,
        kindOf(b), kindOf(b) ? now : null, kindOf(b) ? 'upload' : null));
      out.new++; continue;
    }
    if (kindOf(b) && kindOf(b) !== k.kind) stmts.push(db.prepare("UPDATE kazi_books SET kind = ?2, kind_at = ?3, kind_by = 'upload' WHERE book_id = ?1").bind(id, kindOf(b), now));
    const moved = k.cls !== cls || k.subject_key !== _k.subjectKey(subject);
    const back = k.word === 'removed';
    if (k.file_fp !== fp || moved || back) {
      // A new file (or a book back from the archive whose bank was made from another file) is read again; the bank keeps serving meanwhile.
      const reread = k.file_fp !== fp || !k.bank_fp || k.bank_fp !== fp;
      const word = reread ? (k.bank_id ? 'changed' : 'new') : 'ready';
      stmts.push(db.prepare(`UPDATE kazi_books SET title = ?2, cls = ?3, cls_raw = ?4, subject = ?5, subject_key = ?6, year = ?7, file_type = ?8, file_name = ?9, file_fp = ?10,
        word = ?11, word_at = ?12, changed_at = ?12, claimed_at = NULL, note = NULL WHERE book_id = ?1`).bind(id, b.title || '', cls, b.class || '', subject, _k.subjectKey(subject), String(b.year || ''), fileTypeOf(b), b.fileName || '', fp, word, now));
      // A changed class or subject: the bank serves the new class at once.
      if (moved && k.bank_id) stmts.push(db.prepare('UPDATE kazi_banks SET cls = ?2, subject = ?3, subject_key = ?4, updated_at = ?5 WHERE id = ?1').bind(k.bank_id, cls, subject, _k.subjectKey(subject), now));
      if (back && k.bank_id) stmts.push(db.prepare('UPDATE kazi_banks SET archived = 0, updated_at = ?2 WHERE id = ?1').bind(k.bank_id, now));
      out.changed++;
    } else if (k.title !== (b.title || '')) stmts.push(db.prepare('UPDATE kazi_books SET title = ?2 WHERE book_id = ?1').bind(id, b.title || ''));
  }
  // A book gone from the list altogether is removed too.
  for (const k of known.values()) if (!list[k.book_id] && k.word !== 'removed') { stmts.push(db.prepare("UPDATE kazi_books SET word = 'removed', word_at = ?2, changed_at = ?2 WHERE book_id = ?1").bind(k.book_id, now)); out.removed++; }
  // An archived book stops giving new tests (its history stays). So does a story book: never questions from a story book.
  stmts.push(...storyStmts(db));
  // Banks made before the watch (no book yet): joined to the active book of the same class and subject.
  stmts.push(db.prepare(`UPDATE kazi_books SET bank_id = (SELECT b.id FROM kazi_banks b WHERE b.cls = kazi_books.cls AND b.subject_key = kazi_books.subject_key AND b.book_id IS NULL LIMIT 1),
    bank_fp = file_fp, word = 'ready', word_at = ?1 WHERE bank_id IS NULL AND word = 'new' AND EXISTS (SELECT 1 FROM kazi_banks b WHERE b.cls = kazi_books.cls AND b.subject_key = kazi_books.subject_key AND b.book_id IS NULL)`).bind(now));
  stmts.push(db.prepare('UPDATE kazi_banks SET book_id = (SELECT k.book_id FROM kazi_books k WHERE k.bank_id = kazi_banks.id LIMIT 1) WHERE book_id IS NULL'));
  stmts.push(db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES ('*', 'books', ?1, 'auto:books', ?2)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`).bind(JSON.stringify({ at: now }), now));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return out;
}

/** Banks follow their book: archived when the book is removed or is a story book; open again when it is back as a syllabus book. */
function storyStmts(db) {
  return [
    db.prepare("UPDATE kazi_banks SET archived = 1 WHERE book_id IN (SELECT book_id FROM kazi_books WHERE word = 'removed' OR kind = 'story') AND archived = 0"),
    db.prepare("UPDATE kazi_banks SET archived = 0 WHERE archived = 1 AND book_id IN (SELECT book_id FROM kazi_books WHERE word != 'removed' AND kind = 'syllabus')"),
  ];
}

/** The upload page changes a book's kind (school admin or HQ). The page also writes it on the book; the change counts at once here. */
export async function bookKind(env, staff, body) {
  _k.assertAdmin(staff);
  const db = env.DB; const now = _k.nowOf(env);
  const id = _k.s(body && body.bookId, 40); const kind = String((body && body.kind) || '');
  if (!KINDS.includes(kind)) throw new HttpError(400, 'BAD_KIND', 'Chagua aina ya kitabu.', 'Choose syllabus or story.');
  const r = await db.prepare('SELECT book_id FROM kazi_books WHERE book_id = ?1').bind(id).first();
  if (!r) return { ok: true, later: true }; // a book the watch has not seen yet: it takes the kind from the book itself
  await db.prepare("UPDATE kazi_books SET kind = ?2, kind_at = ?3, kind_by = ?4, claimed_at = CASE WHEN ?2 = 'story' THEN NULL ELSE claimed_at END, note = CASE WHEN note LIKE 'Hadithi%' THEN NULL ELSE note END WHERE book_id = ?1")
    .bind(id, kind, now, String(staff.email || '')).run();
  await db.batch(storyStmts(db));
  return { ok: true, kind };
}

// ------------------------------------------------------------------ the reader
export async function readerAuth(request, env) {
  const want = String(env.KAZI_READER_TOKEN || '');
  const got = String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (want.length < 24 || got.length !== want.length) throw new HttpError(401, 'READER_ONLY', 'Hapana.', 'Reader token required.');
  const [a, b] = await Promise.all([sha256Hex(want), sha256Hex(got)]);
  if (a !== b) throw new HttpError(401, 'READER_ONLY', 'Hapana.', 'Reader token required.');
}
/** The order the reader takes books: a book half-read first; then classes that have no ready bank; then by class; Word before PDF. */
export function nextBook(rows, now) {
  // Only a syllabus book is read; a story book or a book whose kind is not chosen never goes to the reader.
  const live = rows.filter((r) => r.word !== 'removed' && r.cls && r.kind === 'syllabus');
  // A book the reader could not open waits (its note shows in the card) until its file changes.
  const half = live.find((r) => r.word === 'reading' && !r.note && now - Number(r.claimed_at || 0) < CLAIM_MS);
  if (half) return half;
  const readyCls = new Set(live.filter((r) => r.bank_id && r.word !== 'new').map((r) => r.cls));
  const todo = live.filter((r) => !r.note).filter((r) => r.word === 'new' || r.word === 'changed' || (r.word === 'reading' && now - Number(r.claimed_at || 0) >= CLAIM_MS));
  return todo.sort((a, b) => Number(readyCls.has(a.cls)) - Number(readyCls.has(b.cls)) || _k.classRank(a.cls) - _k.classRank(b.cls)
    || (a.word === 'changed') - (b.word === 'changed') || (a.file_type === 'docx' ? 0 : 1) - (b.file_type === 'docx' ? 0 : 1) || String(a.subject).localeCompare(String(b.subject)))[0] || null;
}

// The reader's switch and its last runs (shown in the card; the books are one list for all schools).
async function readerState(db) {
  const r = await db.prepare("SELECT settings FROM kazi_rounds WHERE school_id = '*' AND round = 'reader'").first().catch(() => null);
  let v = {}; try { v = r ? JSON.parse(r.settings) : {}; } catch (_) { v = {}; }
  return { off: false, runs: [], ...v };
}
async function saveReaderState(db, st, by, now) {
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES ('*', 'reader', ?1, ?2, ?3)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).bind(JSON.stringify(st), by, now).run();
}
export async function readerRun(request, env, body) {
  await readerAuth(request, env);
  const db = env.DB; const now = _k.nowOf(env);
  const st = await readerState(db);
  st.runs = [{ at: now, result: _k.s(body.result, 200), book: _k.s(body.title, 120) || null }, ...(st.runs || [])].slice(0, 10);
  await saveReaderState(db, st, 'reader', now);
  return json({ ok: true });
}
// What the reader does now, for the card. Kept in its own row, so the reader's news never touches the switch.
const NOW_STATES = ['reading', 'waiting', 'stopped', 'idle'];
export async function readerStatus(request, env, body) {
  await readerAuth(request, env);
  const now = _k.nowOf(env);
  if (!NOW_STATES.includes(body.state)) throw new HttpError(400, 'BAD_STATE', 'Hali haijulikani.', 'Unknown reader state.');
  const saved = Number(body.savedAt) || 0;
  const v = { state: body.state, why: _k.s(body.why, 240), title: _k.s(body.title, 120), place: _k.s(body.place, 200), savedAt: saved > 0 && saved <= now + 10 * 60000 ? Math.round(saved) : null, at: now };
  await env.DB.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES ('*', 'reader-now', ?1, 'reader', ?2)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`).bind(JSON.stringify(v), now).run();
  return json({ ok: true });
}
/** The card's words. No news while reading for 30 minutes, or no hourly look for 2 hours: the computer is off or has no internet. */
export function readerNow(v, off, now) {
  if (off) return { state: 'stopped', why: 'You switched the reader off in this card.', title: '', place: '', savedAt: (v && v.savedAt) || null, at: (v && v.at) || null };
  if (!v || !v.at) return null;
  if (now - v.at > (v.state === 'reading' ? 30 : 120) * 60000) return { ...v, state: 'stopped', silent: true, why: 'No news from the reading computer: it is off, asleep or has no internet. It goes on by itself when the computer is on again.' };
  return v;
}
async function readerNowRow(db) {
  const r = await db.prepare("SELECT settings FROM kazi_rounds WHERE school_id = '*' AND round = 'reader-now'").first().catch(() => null);
  try { return r ? JSON.parse(r.settings) : null; } catch (_) { return null; }
}
export async function readerSwitch(env, staff, body) {
  _k.assertAdmin(staff);
  if (!staff.isHq && staff.schoolId !== SCHOOL) throw new HttpError(403, 'ADMIN_ONLY', 'Ni kwa mkurugenzi pekee.', 'Director only.');
  const db = env.DB; const now = _k.nowOf(env);
  const st = await readerState(db);
  st.off = body.off === true;
  await saveReaderState(db, st, String(staff.email || ''), now);
  return { ok: true, off: st.off };
}

export async function readerNext(request, env, fb) {
  await readerAuth(request, env);
  const db = env.DB; const now = _k.nowOf(env);
  if ((await readerState(db)).off) return json({ ok: true, none: true, off: true });
  if (fb) await watchBooks(env, fb, now, false).catch(() => null);
  const { results } = await db.prepare('SELECT * FROM kazi_books').all();
  const b = nextBook(results || [], now);
  if (!b) return json({ ok: true, none: true });
  await db.prepare("UPDATE kazi_books SET word = 'reading', word_at = CASE WHEN word = 'reading' THEN word_at ELSE ?2 END, claimed_at = ?2 WHERE book_id = ?1").bind(b.book_id, now).run();
  // The file's address is read now (never kept in D1); the reader downloads it to the private folder only.
  let file = {};
  if (fb) { const f = (await fb.get(`books/${b.book_id}`).catch(() => null)) || {}; file = { url: f.driveDownloadLink || f.url || '', viewUrl: f.driveWebViewLink || '', fileName: f.fileName || '', fileSize: f.fileSize || null }; }
  const all = results || [];
  const firstWatch = Math.min(...all.map((r) => Number(r.first_seen)));
  const copy = await copyState(env, b.book_id, b.file_fp);
  return json({ ok: true, book: { bookId: b.book_id, test: Number(b.is_test) === 1, privateCopy: copy === 'private', legacyCopy: legacyOk(b, firstWatch), title: b.title, cls: b.cls, classOnBook: b.cls_raw, subject: b.subject, year: b.year, fileType: b.file_type, word: b.word === 'reading' ? 'reading' : b.word,
    changed: Boolean(b.bank_id), bankId: b.bank_id || null, place: b.place || null, file,
    // Changes whenever the file is replaced (the reader then downloads it again).
    fileKey: (await sha256Hex(String(b.file_fp))).slice(0, 16) } });
}
export async function readerPlace(request, env, body) {
  await readerAuth(request, env);
  await env.DB.prepare('UPDATE kazi_books SET place = ?2, claimed_at = ?3 WHERE book_id = ?1').bind(_k.s(body.bookId, 40), _k.s(body.place, 200), _k.nowOf(env)).run();
  return json({ ok: true });
}
export async function readerFail(request, env, body) {
  await readerAuth(request, env);
  const id = _k.s(body.bookId, 40);
  await env.DB.prepare("UPDATE kazi_books SET word = CASE WHEN bank_id IS NULL THEN 'new' ELSE 'changed' END, note = ?2, claimed_at = NULL, word_at = ?3 WHERE book_id = ?1").bind(id, _k.s(body.why, 300), _k.nowOf(env)).run();
  return json({ ok: true });
}

// ------------------------------------------------------------------ loading a bank (new or changed book)
const QID = /^[a-z0-9][a-z0-9-]{2,60}$/;
function sampleAnswer(i) { if (i.type === 'number') return String(i.answer); if (i.type === 'list') return (i.answer || []).join(', '); if (i.type === 'choice') return i.answer; return (i.accept || [])[0]; }
const selfOk = (i) => (i.type === 'parts' ? (i.parts || []).length > 0 && i.parts.every(selfOk) : marker.isRight(i, sampleAnswer(i)));
/** The bank's form, as check_bank.js checks it (the reader ran the full checker already; this refuses a broken upload). */
export function checkUpload(bank) {
  const bad = [];
  const tids = new Set((bank.topics || []).map((t) => t.id));
  if (!tids.size) bad.push('no topics');
  const seen = new Set();
  for (const q of bank.questions || []) {
    if (!QID.test(q.qid || '') || seen.has(q.qid)) { bad.push(`qid ${q.qid}`); continue; }
    seen.add(q.qid);
    if (!tids.has(q.topic)) bad.push(`${q.qid}: topic`);
    if (!q.text || !q.input || !(q.marks > 0)) bad.push(`${q.qid}: form`);
    else if (!selfOk(q.input)) bad.push(`${q.qid}: its own answer is not marked right`);
    else if (q.input.type === 'choice' && !(q.input.options || []).some((o) => String(o.key) === String(q.input.answer))) bad.push(`${q.qid}: the answer is not one of the choices`);
  }
  if ((bank.questions || []).length < 10) bad.push('fewer than 10 questions');
  return bad;
}
/**
 * Puts a bank into one school. A changed book: the questions still in the book keep their id (and a teacher's change);
 * new ones are added (waiting for the teacher when the bank was already checked); the ones gone are hidden, never deleted.
 * Children's marks, history and open tests are never touched.
 */
export async function putBank(db, schoolId, bankId, bookId, bank, now) {
  const cls = _k.canonClass(bank.className); const subject = String(bank.subject || '').trim();
  const topics = (bank.topics || []).map((t) => ({ id: t.id, chapter: t.chapter || '', title: t.title }));
  const had = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1 AND id = ?2').bind(schoolId, bankId).first();
  const checked = had && had.status !== 'draft';
  const { results } = had ? await db.prepare('SELECT qid, q, edited_at, gone, pending FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId).all() : { results: [] };
  const old = new Map((results || []).map((r) => [r.qid, r]));
  const stmts = [];
  stmts.push(had
    ? db.prepare(`UPDATE kazi_banks SET topics = ?3, cls = ?4, subject = ?5, subject_key = ?6, language = ?7, book = ?8, book_id = ?9, archived = 0, updated_at = ?10 WHERE school_id = ?1 AND id = ?2`)
      .bind(schoolId, bankId, JSON.stringify(topics), cls, subject, _k.subjectKey(subject), bank.language || 'en', bank.book || '', bookId, now)
    : db.prepare(`INSERT INTO kazi_banks (school_id, id, cls, subject, subject_key, language, book, topics, status, teacher_ids, book_id, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'draft', '[]', ?9, ?10, ?10)`).bind(schoolId, bankId, cls, subject, _k.subjectKey(subject), bank.language || 'en', bank.book || '', JSON.stringify(topics), bookId, now));
  // A changed book: which topics are new and which are gone (the teacher sees it beside the scheme).
  if (had) {
    const old = JSON.parse(had.topics || '[]'); const key = (t) => String(t.title || '').trim().toLowerCase();
    const oldKeys = new Set(old.map(key)); const newKeys = new Set(topics.map(key));
    const addedT = topics.filter((t) => !oldKeys.has(key(t))).map((t) => t.title); const goneT = old.filter((t) => !newKeys.has(key(t))).map((t) => t.title);
    if (addedT.length || goneT.length) stmts.push(db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, 'auto:reader', ?4)
      ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`).bind(schoolId, `topicdiff-${bankId}`, JSON.stringify({ at: now, added: addedT.slice(0, 40), gone: goneT.slice(0, 40) }), now));
  }
  let added = 0; let kept = 0; let gone = 0; let waiting = 0;
  const now_ = new Set();
  (bank.questions || []).forEach((x, i) => {
    now_.add(x.qid);
    const body = JSON.stringify({ text: x.text, passage: x.passage || null, figure: x.figure || null, marks: x.marks, input: x.input, scheme: x.scheme, learn: x.learn || '', source: x.source || '' });
    const o = old.get(x.qid);
    if (!o) {
      added++; if (checked) waiting++;
      stmts.push(db.prepare(`INSERT INTO kazi_bank_questions (school_id, bank_id, qid, n, topic, kind, q, original, created_at, pending) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9)`)
        .bind(schoolId, bankId, x.qid, i + 1, x.topic, x.kind || '', body, now, checked ? 1 : 0));
    } else {
      kept++;
      // A teacher's correction stays; an unchecked question takes the new reading; a checked one keeps what the teacher saw.
      const take = !o.edited_at && !checked;
      stmts.push(db.prepare(`UPDATE kazi_bank_questions SET n = ?4, topic = ?5, kind = ?6, gone = 0${take ? ', q = ?7, original = ?7' : ''} WHERE school_id = ?1 AND bank_id = ?2 AND qid = ?3`)
        .bind(schoolId, bankId, x.qid, i + 1, x.topic, x.kind || '', ...(take ? [body] : [])));
    }
  });
  for (const o of old.values()) if (!now_.has(o.qid) && !Number(o.gone)) { gone++; stmts.push(db.prepare('UPDATE kazi_bank_questions SET gone = 1 WHERE school_id = ?1 AND bank_id = ?2 AND qid = ?3').bind(schoolId, bankId, o.qid)); }
  // New questions in a bank the teacher already checked: the bank goes back to the teacher (children keep practising the checked ones).
  if (checked && waiting) stmts.push(db.prepare("UPDATE kazi_banks SET status = 'draft', teacher_sms_at = NULL, reminder_at = NULL, no_answer = 0 WHERE school_id = ?1 AND id = ?2 AND status != 'returned'").bind(schoolId, bankId));
  stmts.push(...recountStmts(db, schoolId, bankId)); // the counts follow the questions (last, after every change above)
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { added, kept, gone, waiting };
}
/** The book's table of contents and the short notes of each topic (from the reader), kept for the lesson notes. */
async function putNotes(db, schoolId, bankId, bank, now) {
  const stmts = [];
  const put = (topic, body) => stmts.push(db.prepare(`INSERT INTO kazi_book_notes (school_id, bank_id, topic_id, body, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, bank_id, topic_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`).bind(schoolId, bankId, topic, body, now));
  if (Array.isArray(bank.toc) && bank.toc.length) put('_toc', JSON.stringify(bank.toc.slice(0, 400).map((t) => ({ chapter: _k.s(t.chapter || '', 20), title: _k.s(t.title || '', 160), page: Number(t.page) || null, level: Number(t.level) || 1 }))));
  const tids = new Set((bank.topics || []).map((t) => t.id));
  for (const [topic, note] of Object.entries(bank.notes || {})) {
    if (!tids.has(topic)) continue;
    const body = typeof note === 'string' ? note : JSON.stringify(note);
    if (body.length > 60000) throw new HttpError(400, 'BIG_NOTES', 'Maelezo', `notes of ${topic} are over 60 KB`);
    put(topic, body);
  }
  for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));
}
async function putPictures(db, schoolId, bankId, pics, now) {
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', gif: 'image/gif' };
  const stmts = [];
  for (const [name, b64] of Object.entries(pics || {})) {
    const ext = String(name).split('.').pop().toLowerCase();
    if (!MIME[ext] || !/^[a-z0-9-]+\.[a-z]+$/.test(name)) throw new HttpError(400, 'BAD_PICTURE', 'Picha', `Bad picture name ${name}`);
    const bytes = Uint8Array.from(atob(String(b64)), (c) => c.charCodeAt(0));
    if (bytes.length > 40 * 1024) throw new HttpError(400, 'BIG_PICTURE', 'Picha', `${name} is over 40 KB`);
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    stmts.push(db.prepare('INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(school_id, paper_id, name) DO NOTHING')
      .bind(id, schoolId, bankId, name, MIME[ext], bytes, bytes.length, now));
  }
  for (let i = 0; i < stmts.length; i += 20) await db.batch(stmts.slice(i, i + 20));
}
/** Schools that get the banks: every school that uses Kazi (has links or papers), and the main school. */
async function bankSchools(db) {
  const { results } = await db.prepare("SELECT DISTINCT school_id FROM kazi_links UNION SELECT DISTINCT school_id FROM kazi_papers UNION SELECT DISTINCT school_id FROM kazi_banks").all();
  return [...new Set([SCHOOL, ...(results || []).map((r) => r.school_id)])].filter((x) => x && x !== '*');
}

export async function readerLoad(request, env, body) {
  await readerAuth(request, env);
  const db = env.DB; const now = _k.nowOf(env);
  const id = _k.s(body.bookId, 40);
  const book = await db.prepare('SELECT * FROM kazi_books WHERE book_id = ?1').bind(id).first();
  if (!book) throw new HttpError(404, 'NO_BOOK', 'Kitabu hakipo.', 'Unknown book.');
  if (book.kind !== 'syllabus') throw new HttpError(409, 'NOT_SYLLABUS', 'Hiki si kitabu cha mtaala: hakitolewi maswali.', 'Only a syllabus book gets questions.');
  const bank = body.bank || {};
  const bad = checkUpload(bank);
  if (bad.length) throw new HttpError(400, 'BAD_BANK', 'Maswali yana makosa.', bad.slice(0, 10).join('; '));
  const hash = _k.s(body.contentHash, 80) || null;
  // An AB twin with the very same file uses the bank already made: nothing is read or loaded twice.
  let bankId = book.bank_id;
  if (!bankId && hash) { const twin = await db.prepare('SELECT bank_id FROM kazi_books WHERE content_hash = ?1 AND bank_id IS NOT NULL AND book_id != ?2 LIMIT 1').bind(hash, id).first(); if (twin) bankId = twin.bank_id; }
  if (!bankId) {
    // A test book's bank never reaches a teacher or a child (bank-test-...).
    const base = `bank-${Number(book.is_test) ? 'test-' : ''}${slug(book.cls)}-${slug(book.subject)}`;
    const taken = await db.prepare('SELECT bank_id FROM kazi_books WHERE bank_id LIKE ?1').bind(`${base}%`).all();
    const used = new Set((taken.results || []).map((r) => r.bank_id));
    const exist = await db.prepare('SELECT id FROM kazi_banks WHERE id LIKE ?1 AND (book_id IS NULL OR book_id != ?2)').bind(`${base}%`, id).all();
    for (const r of exist.results || []) used.add(r.id);
    bankId = base; for (let n = 2; used.has(bankId); n++) bankId = `${base}-${n}`;
  }
  const out = {};
  for (const sid of await bankSchools(db)) {
    out[sid] = await putBank(db, sid, bankId, id, { ...bank, className: book.cls || bank.className, subject: book.subject || bank.subject }, now);
    await putPictures(db, sid, bankId, body.pics, now);
    await putNotes(db, sid, bankId, bank, now);
  }
  await db.prepare("UPDATE kazi_books SET word = 'ready', word_at = ?2, bank_id = ?3, bank_fp = file_fp, content_hash = COALESCE(?4, content_hash), place = NULL, claimed_at = NULL, note = NULL WHERE book_id = ?1")
    .bind(id, now, bankId, hash).run();
  return json({ ok: true, bankId, schools: out });
}

export async function readerNotes(request, env, body) {
  // The table of contents and the notes of a book read before the reader kept them: only these are added.
  // The questions, their ids, the bank's status and every paper stay as they are.
  await readerAuth(request, env);
  const db = env.DB; const now = _k.nowOf(env);
  const id = _k.s(body.bookId, 40);
  const book = await db.prepare('SELECT bank_id FROM kazi_books WHERE book_id = ?1').bind(id).first();
  if (!book || !book.bank_id) throw new HttpError(404, 'NO_BANK', 'Kitabu hiki hakina maswali bado.', 'This book has no bank yet.');
  const row = await db.prepare('SELECT topics FROM kazi_banks WHERE id = ?1 LIMIT 1').bind(book.bank_id).first();
  let topics = []; try { topics = JSON.parse((row && row.topics) || '[]'); } catch { topics = []; }
  const part = { toc: body.toc, notes: body.notes, topics };
  for (const sid of await bankSchools(db)) {
    await putPictures(db, sid, book.bank_id, body.pics, now);
    await putNotes(db, sid, book.bank_id, part, now);
  }
  return json({ ok: true, bankId: book.bank_id, notes: Object.keys(body.notes || {}).length, toc: Array.isArray(body.toc) ? body.toc.length : 0 });
}

export async function readerTwin(request, env, body) {
  // The reader found the same file under another book (an AB twin): the twin uses that bank; nothing is read twice.
  await readerAuth(request, env);
  const db = env.DB; const now = _k.nowOf(env);
  const id = _k.s(body.bookId, 40); const hash = _k.s(body.contentHash, 80);
  const twin = hash ? await db.prepare('SELECT bank_id FROM kazi_books WHERE content_hash = ?1 AND bank_id IS NOT NULL AND book_id != ?2 LIMIT 1').bind(hash, id).first() : null;
  if (!twin) return json({ ok: true, twin: false });
  await db.prepare("UPDATE kazi_books SET word = 'ready', word_at = ?2, bank_id = ?3, bank_fp = file_fp, content_hash = ?4, place = NULL, claimed_at = NULL WHERE book_id = ?1").bind(id, now, twin.bank_id, hash).run();
  return json({ ok: true, twin: true, bankId: twin.bank_id });
}

// ------------------------------------------------------------------ staff list
export async function booksList(env, staff, fb) {
  _k.assertAdmin(staff);
  const db = env.DB; const now = _k.nowOf(env);
  if (fb) await watchBooks(env, fb, now, false).catch(() => null);
  const { results } = await db.prepare('SELECT book_id, title, cls, cls_raw, subject, subject_key, year, file_type, word, word_at, bank_id, place, note, is_test, file_fp, first_fp, first_seen, kind FROM kazi_books ORDER BY cls, subject').all();
  const firstWatch = Math.min(...(results || []).map((r) => Number(r.first_seen)));
  const cm = await copyMap(env);
  const copies = (results || []).map((r) => (cm.get(r.book_id) === r.file_fp ? 'private' : 'none'));
  const books = (results || []).map((r, i) => ({ bookId: r.book_id, title: r.title, cls: r.cls, classOnBook: r.cls_raw, subject: r.subject, year: r.year, fileType: r.file_type,
    test: Number(r.is_test) === 1, copy: copies[i] === 'private' ? 'private' : legacyOk(r, firstWatch) ? 'legacy' : 'none',
    kind: r.kind || null, word: shownWord(r), label: WORDS[shownWord(r)] || r.word, at: Number(r.word_at), bankId: r.kind === 'story' ? null : r.bank_id, place: r.place || null, note: r.kind === 'story' ? null : r.note || null }))
    .sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || String(a.subject).localeCompare(String(b.subject)));
  // Subjects each class is taught this year (from the teachers' class and subject lists) with no active book.
  let missing = [];
  if (fb) {
    try {
      const y = Number(new Date(now + 3 * 3600 * 1000).toISOString().slice(0, 4));
      const pre = staff.schoolId === SCHOOL ? '' : `schools/${staff.schoolId}/`;
      let cfg = (await fb.get(`${pre}years/${y}/teachers_config`)) || {};
      if (!Object.keys(cfg).length) cfg = (await fb.get(`${pre}years/${y - 1}/teachers_config`)) || {};
      const taught = new Map();
      for (const t of Object.values(cfg)) {
        if (!t || t.active === false) continue;
        for (const r of Object.values(t.classSubjectMappings || {})) {
          const cls = _k.canonClass(r && r.class); if (!cls) continue;
          const subs = new Set(Object.values((r && r.subjects) || {}));
          for (const st of Object.values((r && r.streams) || {})) for (const x of Object.values((st && st.subjects) || {})) subs.add(x);
          for (const sub of subs) { const k = `${cls}|${_k.subjectKey(sub)}`; if (!taught.has(k)) taught.set(k, { cls, subject: String(sub) }); }
        }
      }
      const have = new Set(books.filter((b) => b.word !== 'removed' && !b.test).map((b) => `${b.cls}|${_k.subjectKey(b.subject)}`));
      missing = [...taught.entries()].filter(([k]) => !have.has(k)).map(([, v]) => v).sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
    } catch (_) { missing = []; }
  }
  const rs = await readerState(db);
  return { ok: true, words: WORDS, books, missing, uploadUrl: 'https://somapv2i.com/Bookshtml/upload.html',
    reader: { off: Boolean(rs.off), runs: rs.runs || [], now: readerNow(await readerNowRow(db), Boolean(rs.off), now), canSwitch: Boolean(!staff.isAcademic && (staff.isHq || staff.schoolId === SCHOOL)) } };
}

/** The upload page: one word and its date per book (no names, no links). */
export async function bookWords(env) {
  const { results } = await env.DB.prepare('SELECT book_id, word, word_at, file_fp, first_fp, first_seen, is_test, kind, bank_id FROM kazi_books').all();
  const firstWatch = Math.min(...(results || []).map((r) => Number(r.first_seen)));
  const copies = await copyMap(env);
  const words = {};
  for (const r of results || []) {
    const copy = copies.get(r.book_id) === r.file_fp ? 'private' : legacyOk(r, firstWatch) ? 'legacy' : 'none';
    words[r.book_id] = { word: shownWord(r), label: WORDS[shownWord(r)] || r.word, at: Number(r.word_at), copy, kind: r.kind || null };
  }
  return json({ ok: true, words }, 200, { 'cache-control': 'public, max-age=120' });
}

/** GET /kazi/reader/health: the reader starts Claude only when D1 answers and today's rows are below 85% of the free plan. */
export async function readerHealth(request, env) {
  await readerAuth(request, env);
  await env.DB.prepare('SELECT 1 AS ok').first(); // D1 stopped: throws, the reader gets 503 DB_RESTING and waits
  if (env.BOOKS) await env.BOOKS.prepare('SELECT 1 AS ok').first();
  const u = await usageToday(env.DB, env);
  return { ok: true, busy: u.reads >= 0.85 * u.readLimit || u.writes >= 0.85 * u.writeLimit, reads: u.reads, writes: u.writes };
}
