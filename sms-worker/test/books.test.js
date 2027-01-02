// Book watch, the reader, changed and archived books, kinds of paper, the switch "Vitabu vipya vijiendeshe".
// Made-up books, invented questions and made-up children only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { runKazi } from '../src/kazi.js';
import { nextBook, watchBooks, readerNow } from '../src/books.js';
import { _resetFirebaseCachesForTests, createFirebaseReader } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const TOKEN = 'reader-token-for-tests-only-0123456789';
const at = (iso) => Date.parse(iso + '+03:00');
const W = ['leaf', 'root', 'stem', 'seed', 'flower', 'fruit', 'soil', 'rain', 'cloud', 'river', 'sun', 'wind', 'stone', 'sand', 'clay', 'tree', 'grass', 'bird', 'fish', 'frog'];
const Q = (i, topic, extra = {}) => ({
  qid: `mk-${String(i).padStart(3, '0')}`, topic, kind: 'exercise', marks: 1,
  text: `Which item ${i}: ${W[i % 20]}, ${W[(i * 7 + 3) % 20]} or ${W[(i * 3 + 11) % 20]}?`,
  input: { type: 'choice', options: [{ key: 'A', text: `wrong ${i}` }, { key: 'B', text: `right ${i}` }, { key: 'C', text: `other ${i}` }], answer: 'B' },
  scheme: 'B', learn: 'Read the chapter again.', source: `chapter 1 exercise, Q${i}`, ...extra,
});
const BANK = (qs) => ({ className: 'Class 3', subject: 'Science', language: 'en', book: 'made-up.docx',
  topics: [{ id: 't01', chapter: 'Chapter 1', title: 'Plants' }, { id: 't02', chapter: 'Chapter 2', title: 'Water' }], questions: qs });
const V1 = () => BANK(Array.from({ length: 14 }, (_, i) => Q(i + 1, i < 7 ? 't01' : 't02')));
const BOOK = (extra = {}) => ({ class: 'Class 3', subject: 'Science', title: 'Made-up Science', status: 'active', bookKind: 'syllabus', year: 2027, driveFileId: 'F1', version: 1, fileSize: 100, primary_file_type: 'docx', fileName: 'made-up.docx', ...extra });

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  w.env.KAZI_READER_TOKEN = TOKEN;
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2027/teachers_config'] = { T1: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['Science', 'Kiswahili'] }] } };
  w.rtdb['workers/T1/profile'] = { firstName: 'Rehema', phone: '0712 000 001' };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-01-05T10:00:00');
  const now = Date.now();
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, ?, ?, '{}', ?, ?)").run(SOC, 2026, 'S1', now, JSON.stringify({ name: 'AMANI TEST', cls: 'Class 3', phones: ['255713000001'] }));
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, ?, ?, '{}', ?, ?)").run(SOC, 2027, 'S1', now, JSON.stringify({ name: 'AMANI TEST', cls: 'Class 4', phones: ['255713000001'] }));
  w.env.DB.sqlite.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, phone, children, is_test, created_at, updated_at, expires_at)
    VALUES ('FAMAAAAAAAAAAA', ?, 'likizo-2026', 'family', 'h1', '255713000001', ?, 0, ?, ?, ?)`).run(SOC, JSON.stringify([{ studentId: 'S1', name: 'Amani', cls: 'Class 3' }]), now, now, now + 400 * 864e5);
  const setBook = (id, b) => { w.rtdb.books = { ...(w.rtdb.books || {}), [id]: b }; w.rtdb[`books/${id}`] = b; };
  return { w, setBook };
}
async function pub(w, method, path, body, headers = {}) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.9', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}
const reader = (w, method, path, body, token = TOKEN) => pub(w, method, path, body, { authorization: `Bearer ${token}` });
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
const watch = (w) => { _resetFirebaseCachesForTests(); return watchBooks(w.env, createFirebaseReader(w.env), Date.now(), true); };
const fam = (w) => pub(w, 'GET', '/kazi/c?k=FAMAAAAAAAAAAA');
const BID = 'bank-class-3-science';

test('book watch, the reader, a changed book, an archived book', async () => {
  const { w, setBook } = await world();
  const db = w.env.DB;
  setBook('BK1', BOOK());
  // Without the reader's own token: nothing.
  assert.equal((await reader(w, 'GET', '/kazi/reader/next', null, 'wrong-token-wrong-token-wrong-tok')).status, 401);
  assert.equal((await pub(w, 'GET', '/kazi/reader/next')).status, 401);
  // The reader finds the new book and takes it; the word becomes "being read" (Kinasomwa).
  let r = await reader(w, 'GET', '/kazi/reader/next');
  assert.equal(r.data.book.bookId, 'BK1');
  assert.equal(r.data.book.changed, false);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Kinasomwa');
  await reader(w, 'POST', '/kazi/reader/place', { bookId: 'BK1', place: 'Chapter 2' });
  // Stopped (computer off): next time the same book comes back with its place.
  r = await reader(w, 'GET', '/kazi/reader/next');
  assert.equal(r.data.book.bookId, 'BK1'); assert.equal(r.data.book.place, 'Chapter 2');
  // A broken bank is refused; a good one is loaded as a draft (never open to children).
  const bad = V1(); bad.questions[0].input.answer = 'Z'; bad.questions[1].topic = 't09';
  assert.equal((await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: bad })).status, 400);
  r = await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() });
  assert.equal(r.status, 200); assert.equal(r.data.bankId, BID);
  assert.equal(db.one('SELECT status FROM kazi_banks WHERE id = ?', BID).status, 'draft');
  assert.equal(db.one('SELECT released_at FROM kazi_banks WHERE id = ?', BID).released_at, null);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Tayari');
  // Nothing left: the reader stops at once.
  assert.equal((await reader(w, 'GET', '/kazi/reader/next')).data.none, true);
  // The card: every book with its word, and the class's subjects with no book (Kiswahili) with the upload link.
  const card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.equal(card.data.books[0].label, 'Tayari');
  assert.deepEqual(card.data.missing, [{ cls: 'Class 3', subject: 'Kiswahili' }]);
  assert.match(card.data.uploadUrl, /Bookshtml\/upload\.html$/);

  // The teacher approves (released); a child does a quiz; a teacher corrects question 2.
  db.sqlite.prepare("UPDATE kazi_banks SET status = 'approved', released_at = 1 WHERE id = ?").run(BID);
  db.sqlite.prepare("UPDATE kazi_bank_questions SET q = json_set(q, '$.learn', 'TEACHER NOTE'), edited_at = 5 WHERE qid = 'mk-002'").run();
  w.env.KAZI_NOW = at('2027-01-20T10:00:00'); // school open, Amani in Class 4 ... and Class 3 for revision
  const s = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BID, topic: 'mix' });
  assert.equal(s.status, 200);
  const done = await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: s.data.practice.id, answers: Object.fromEntries(s.data.practice.questions.map((q) => [q.n, 'B'])) });
  const before = db.one('SELECT items, score, total, questions FROM kazi_practice WHERE id = ?', s.data.practice.id);

  // The file is replaced: question 14 is gone from the book, 15 is new, 2 was changed in the file (the teacher's version stays).
  setBook('BK1', BOOK({ version: 2, fileSize: 120, replacedAt: 99 }));
  await watch(w);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Kimebadilika');
  r = await reader(w, 'GET', '/kazi/reader/next');
  assert.equal(r.data.book.changed, true); assert.equal(r.data.book.bankId, BID);
  const v2 = V1(); v2.questions.pop(); v2.questions[1].learn = 'FILE NOTE'; v2.questions.push(Q(15, 't02'));
  r = await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H2', bank: v2 });
  assert.deepEqual(r.data.schools[SOC], { added: 1, kept: 13, gone: 1, waiting: 1 });
  const qrow = (qid) => db.one('SELECT q, gone, pending FROM kazi_bank_questions WHERE bank_id = ? AND qid = ?', BID, qid);
  assert.equal(JSON.parse(qrow('mk-002').q).learn, 'TEACHER NOTE');
  assert.equal(qrow('mk-014').gone, 1);
  assert.equal(qrow('mk-015').pending, 1);
  // The bank goes back to the teacher for the new question, but children keep practising the checked ones.
  const bank = db.one('SELECT status, released_at FROM kazi_banks WHERE id = ?', BID);
  assert.equal(bank.status, 'draft'); assert.ok(bank.released_at);
  // The child's marks and history never change.
  assert.deepEqual(db.one('SELECT items, score, total, questions FROM kazi_practice WHERE id = ?', s.data.practice.id), before);
  const pool = new Set();
  for (let i = 0; i < 3; i++) {
    const p = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BID, topics: ['t01', 't02'], kind: 'quiz', accept: true });
    for (const q of p.data.practice.questions) pool.add(q.text);
    await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: p.data.practice.id, answers: {} });
  }
  assert.ok(![...pool].some((t) => /Which item 1[45]:/.test(t)), 'a gone question and a question waiting for the teacher never show');
  // The teacher approves: the new question joins.
  db.sqlite.prepare('UPDATE kazi_bank_questions SET pending = 0 WHERE bank_id = ?').run(BID);

  // A changed class on the book list: the bank follows the class.
  setBook('BK1', BOOK({ version: 2, fileSize: 120, replacedAt: 99, class: 'Class 4' }));
  await watch(w);
  assert.equal(db.one('SELECT cls FROM kazi_banks WHERE id = ?', BID).cls, 'Class 4');
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Tayari');

  // Archived: no new tests; history stays.
  setBook('BK1', BOOK({ version: 2, fileSize: 120, replacedAt: 99, class: 'Class 4', status: 'archived' }));
  await watch(w);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Kimeondolewa');
  assert.equal(db.one('SELECT archived FROM kazi_banks WHERE id = ?', BID).archived, 1);
  const f = await fam(w);
  assert.equal(f.data.children[0].practice.length, 0);
  assert.equal((await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BID, topic: 'mix' })).status, 404);
  assert.equal((await pub(w, 'GET', `/kazi/c/practice?k=FAMAAAAAAAAAAA&s=S1&id=${s.data.practice.id}`)).data.result.score, done.data.result.score);
  assert.ok(f.data.children[0].progress.practiceDone >= 1);
  assert.equal((await reader(w, 'GET', '/kazi/reader/next')).data.none, true);
});

test('an AB twin with the same file uses the same bank; the order of reading', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK()); setBook('BK2', BOOK({ class: '3B', driveFileId: 'F2' }));
  const a = await reader(w, 'GET', '/kazi/reader/next');
  await reader(w, 'POST', '/kazi/reader/load', { bookId: a.data.book.bookId, contentHash: 'SAME', bank: V1() });
  const b = await reader(w, 'GET', '/kazi/reader/next');
  assert.notEqual(b.data.book.bookId, a.data.book.bookId);
  const t = await reader(w, 'POST', '/kazi/reader/twin', { bookId: b.data.book.bookId, contentHash: 'SAME' });
  assert.equal(t.data.twin, true); assert.equal(t.data.bankId, BID);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM kazi_banks').n, 1);
  // Order: a half-read book first; then classes with no bank; Word before PDF.
  const now = 1e12;
  const S = 'syllabus';
  const rows = [
    { book_id: 'a', cls: 'Class 5', word: 'new', file_type: 'pdf', subject: 'English', kind: S },
    { book_id: 'b', cls: 'Class 3', word: 'new', file_type: 'pdf', subject: 'English', kind: S },
    { book_id: 'c', cls: 'Class 3', word: 'ready', bank_id: 'x', file_type: 'docx', subject: 'Science', kind: S },
    { book_id: 'd', cls: 'Class 6', word: 'new', file_type: 'docx', subject: 'Math', kind: S },
  ];
  // A story book, or a book whose kind is not chosen, is never read (even a class with no bank, even a Word file).
  assert.equal(nextBook([{ book_id: 's', cls: 'Class 1', word: 'new', file_type: 'docx', subject: 'Listening', kind: 'story' }, { book_id: 'n', cls: 'Class 1', word: 'new', file_type: 'docx', subject: 'English', kind: null }], now), null);
  assert.equal(nextBook([...rows, { book_id: 's', cls: 'Baby Class', word: 'new', file_type: 'docx', subject: 'Communication', kind: 'story' }], now).book_id, 'a');
  assert.equal(nextBook(rows, now).book_id, 'a');
  assert.equal(nextBook([...rows, { book_id: 'e', cls: 'Class 7', word: 'reading', claimed_at: now - 1000, kind: S }], now).book_id, 'e');
  assert.equal(nextBook([...rows, { book_id: 'e', cls: 'Class 7', word: 'reading', claimed_at: now - 13 * 3600e3, kind: S }], now).book_id, 'a', 'a book left 12 hours goes back to the list');
});

test('kinds: quiz, test, CAT, exam; coverage; too few questions; never a question twice', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK());
  await reader(w, 'GET', '/kazi/reader/next');
  await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() });
  w.env.DB.sqlite.prepare("UPDATE kazi_banks SET status = 'approved', released_at = 1 WHERE id = ?").run(BID);
  const f = await fam(w);
  assert.deepEqual(f.data.children[0].practice[0].lengths, { quiz: 10, test: 20, cat: 30, exam: 25 });
  const start = (b) => pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BID, ...b });
  // A test wants 20; the book has 14: the child is told and offered 14.
  let r = await start({ kind: 'test', topic: 'mix' });
  assert.deepEqual(r.data.tooFew, { kind: 'test', want: 20, available: 14 });
  r = await start({ kind: 'test', topic: 'mix', accept: true });
  assert.equal(r.data.practice.questions.length, 14);
  assert.equal(new Set(r.data.practice.questions.map((q) => q.text)).size, 14);
  assert.equal(r.data.practice.title, 'Test');
  // Several topics take turns; one topic stays inside it.
  r = await start({ kind: 'quiz', topics: ['t02'] , accept: true });
  assert.ok(r.data.practice.questions.every((q) => q.section === 'Water'));
  // An exam reads in the order of the book.
  r = await start({ kind: 'exam', topic: 'mix', accept: true });
  const ns = r.data.practice.questions.map((q) => Number(q.text.match(/item (\d+)/)[1]));
  assert.deepEqual(ns, [...ns].sort((a, b) => a - b));
  await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: r.data.practice.id, answers: {} });
  const p = (await fam(w)).data.children[0].progress;
  assert.deepEqual(p.practiceByKind.map((x) => x.kind), ['exam']);
  // Lengths are settings.
  await admin(w, 'POST', '/kazi/banks/settings', { questions: 10, lengths: { test: 12 }, exam: { 'Class 3': 8 } });
  assert.deepEqual((await fam(w)).data.children[0].practice[0].lengths, { quiz: 10, test: 12, cat: 30, exam: 8 });
  assert.equal((await admin(w, 'POST', '/kazi/banks/settings', { questions: 10, lengths: { test: 900 } })).status, 400);
});

test('switch "Vitabu vipya vijiendeshe": OFF sends nothing; ON sends once (not at night) and opens on no answer; a returned bank never opens', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK());
  await reader(w, 'GET', '/kazi/reader/next');
  await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() });
  const db = w.env.DB;
  const outbox = () => db.one("SELECT COUNT(*) AS n FROM kazi_outbox WHERE round = 'bank'").n;
  await runKazi(w.env, at('2027-01-05T10:00:00'));
  assert.equal(outbox(), 0, 'switch OFF: nothing goes');
  await admin(w, 'POST', '/kazi/banks/settings', { questions: 10, autoBooks: true });
  await runKazi(w.env, at('2027-01-05T22:00:00'));
  assert.equal(outbox(), 0, 'never at night');
  await runKazi(w.env, at('2027-01-06T09:00:00'));
  assert.equal(outbox(), 1, 'one SMS for the teacher');
  assert.equal(db.one('SELECT status FROM kazi_banks WHERE id = ?', BID).status, 'waiting');
  await runKazi(w.env, at('2027-01-06T09:20:00'));
  assert.equal(outbox(), 1, 'never twice');
  await runKazi(w.env, at('2027-01-06T12:00:00')); // second SMS
  await runKazi(w.env, at('2027-01-06T15:00:00')); // no answer -> opens
  assert.ok(db.one('SELECT released_at FROM kazi_banks WHERE id = ?', BID).released_at, 'opened after no answer');
  // A returned bank never opens.
  db.sqlite.prepare("UPDATE kazi_banks SET status = 'returned', released_at = NULL WHERE id = ?").run(BID);
  await runKazi(w.env, at('2027-01-07T15:00:00'));
  assert.equal(db.one('SELECT released_at FROM kazi_banks WHERE id = ?', BID).released_at, null);
  assert.ok(w.sent.length <= 2 && w.sent.every((x) => /^(255|0)?712000001$/.test(String(x.to).replace(/\D/g, ''))), JSON.stringify(w.sent.map((x) => x.to)));
});

test('the reader: its run log and switch in the card; a book it cannot open waits until its file changes', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK()); setBook('BK2', BOOK({ subject: 'English', driveFileId: 'F2' }));
  let r = await reader(w, 'GET', '/kazi/reader/next');
  const first = r.data.book.bookId;
  await reader(w, 'POST', '/kazi/reader/fail', { bookId: first, why: 'The file could not be downloaded.' });
  r = await reader(w, 'GET', '/kazi/reader/next');
  assert.notEqual(r.data.book.bookId, first, 'the book that failed waits');
  await reader(w, 'POST', '/kazi/reader/run', { result: 'Nothing new', title: '' });
  let card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.equal(card.data.reader.runs[0].result, 'Nothing new');
  assert.ok(card.data.books.find((b) => b.bookId === first).note);
  // Off: the reader stops at once.
  assert.equal((await admin(w, 'POST', '/kazi/books/reader', { off: true })).data.off, true);
  assert.equal((await reader(w, 'GET', '/kazi/reader/next')).data.off, true);
  await admin(w, 'POST', '/kazi/books/reader', { off: false });
  // A new file for the book that failed: it is read again.
  setBook(first, { ...(first === 'BK1' ? BOOK() : BOOK({ subject: 'English', driveFileId: 'F2' })), version: 9 });
  await watch(w);
  card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.equal(card.data.books.find((b) => b.bookId === first).note, null);
});

// ------------------------------------------------------------ private copies and test books
import { createHash } from 'node:crypto';
import { PART } from '../src/bookfiles.js';
async function sendCopy(w, bookId, bytes) {
  const sha = createHash('sha256').update(bytes).digest('hex');
  const s = await admin(w, 'POST', '/kazi/bookfile/start', { bookId, sha256: sha, size: bytes.length, name: 'made-up.pdf', mime: 'application/pdf' });
  if (s.status !== 200) return s;
  for (let i = 0; i < s.data.parts; i++) {
    const res = await worker.fetch(new Request(`https://w.test/kazi/bookfile/part?bookId=${bookId}&sha=${sha}&i=${i}&school=${SOC}`, { method: 'POST', headers: { authorization: `Bearer ${await w.token(ADMIN)}` }, body: bytes.subarray(i * PART, (i + 1) * PART) }), w.env);
    if (res.status !== 200) return { status: res.status, data: await res.json() };
  }
  return admin(w, 'POST', '/kazi/bookfile/done', { bookId, sha256: sha });
}

test('the reader gets the right file: a private copy for a new book; an old copy or another file is never used', async () => {
  const { w, setBook } = await world();
  setBook('OLD1', BOOK({ subject: 'English', driveFileId: 'F9' }));
  await watch(w); // the first watch: OLD1 is a book listed today
  w.env.KAZI_NOW = at('2027-01-06T10:00:00');
  const big = new Uint8Array(PART * 2 + 1234).map((_, i) => (i * 7) % 251);
  setBook('NEW1', BOOK({ fileSize: big.length, driveFileId: 'N1' }));
  await watch(w);
  let card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  const word = (id) => card.data.books.find((b) => b.bookId === id);
  assert.equal(word('OLD1').copy, 'legacy', 'a book listed at the first watch may use the VITABU copy');
  assert.equal(word('NEW1').copy, 'none');
  // A wrong file (other size) is refused.
  const wrong = await sendCopy(w, 'NEW1', big.subarray(0, 1000)); assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
  // The right file: the reader gets exactly it, and only with its token.
  assert.equal((await sendCopy(w, 'NEW1', big)).status, 200);
  card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.equal(word('NEW1').copy, 'private');
  assert.equal((await pub(w, 'GET', '/kazi/reader/file?bookId=NEW1')).status, 401);
  let f = await worker.fetch(new Request('https://w.test/kazi/reader/file?bookId=NEW1', { headers: { authorization: `Bearer ${TOKEN}` } }), w.env);
  assert.equal(f.status, 200);
  assert.deepEqual(new Uint8Array(await f.arrayBuffer()), big);
  // The book gets a new file: the old copy is never given; the reader is told there is no copy.
  setBook('NEW1', BOOK({ fileSize: big.length, driveFileId: 'N2', version: 2 }));
  setBook('OLD1', BOOK({ subject: 'English', driveFileId: 'F9b' }));
  await watch(w);
  f = await worker.fetch(new Request('https://w.test/kazi/reader/file?bookId=NEW1', { headers: { authorization: `Bearer ${TOKEN}` } }), w.env);
  assert.equal(f.status, 409);
  card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.equal(word('NEW1').copy, 'none');
  assert.equal(word('OLD1').copy, 'none', 'a changed old book may no longer use the VITABU copy');
  const n = await reader(w, 'GET', '/kazi/reader/next');
  assert.equal(n.data.book.privateCopy, false); assert.equal(n.data.book.legacyCopy, false);
});

test('a test book (majaribio): hidden from every page, read by the reader, never sent to a teacher or opened to a child', async () => {
  const { w, setBook } = await world();
  setBook('TST1', BOOK({ status: 'archived', kaziTest: true }));
  await watch(w);
  const n = await reader(w, 'GET', '/kazi/reader/next');
  assert.equal(n.data.book.bookId, 'TST1'); assert.equal(n.data.book.test, true);
  const r = await reader(w, 'POST', '/kazi/reader/load', { bookId: 'TST1', contentHash: 'T', bank: V1() });
  assert.equal(r.data.bankId, 'bank-test-class-3-science');
  const card = await admin(w, 'GET', `/kazi/books?school=${SOC}`);
  assert.deepEqual(card.data.missing.map((m) => m.subject).sort(), ['Kiswahili', 'Science'], 'a test book does not count as the class book');
  const banks = await admin(w, 'GET', `/kazi/banks?school=${SOC}`);
  assert.equal(banks.data.teachersToSendNow, 0);
  assert.equal((await admin(w, 'POST', '/kazi/banks/send', { confirm: true })).data.queued, 0);
  assert.equal((await admin(w, 'POST', '/kazi/banks/open', { confirm: true, bankId: 'bank-test-class-3-science' })).status, 409);
  w.env.DB.sqlite.prepare("UPDATE kazi_banks SET released_at = 1, status = 'approved'").run();
  assert.equal((await fam(w)).data.children.length, 0, 'no child sees it, even if it were opened by mistake');
  // Deleted: removed.
  setBook('TST1', BOOK({ status: 'deleted', kaziTest: true }));
  await watch(w);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.TST1.label, 'Kimeondolewa');
});

// ------------------------------------------------------------ the scheme
import { draftStarts, reached, schoolWeeks, unitsOf } from '../src/scheme.js';

test('draft scheme: book order, longer topics more weeks, holidays and exam weeks left out, revision before exams', () => {
  const entries = {
    a: { type: 'reopening', startDate: '2027-01-11', endDate: '2027-01-11' },
    b: { type: 'school_break', startDate: '2027-03-26', endDate: '2027-04-04' },
    c: { type: 'reopening', startDate: '2027-04-05', endDate: '2027-04-05' },
    d: { type: 'school_break', startDate: '2027-06-09', endDate: '2027-07-11' },
  };
  const weeks = schoolWeeks(2027, entries, [{ startDate: '2027-01-12', endDate: '2027-01-12' }]);
  assert.equal(weeks[0].week, '2027-01-11');
  assert.ok(!weeks.some((w) => w.week === '2027-03-29'), 'a holiday week is left out');
  assert.equal(weeks.find((w) => w.week === '2027-06-07').kind, 'exam', 'the week before the long holiday is the exam week');
  assert.equal(weeks.find((w) => w.week === '2027-05-31').kind, 'revision');
  const topics = [{ id: 't01', chapter: 'Holiday Homework', title: 'Holiday' }, { id: 't02', chapter: 'Chapter 1', title: 'A' }, { id: 't03', chapter: 'Chapter 2', title: 'B: one' }, { id: 't04', chapter: 'Chapter 2', title: 'B: two' }, { id: 't05', chapter: 'Chapter 3', title: 'C' }];
  const { units, always } = unitsOf(topics, { t02: 10, t03: 50, t04: 50, t05: 10 });
  assert.deepEqual(always, ['t01']);
  const st = draftStarts(units, weeks);
  assert.deepEqual(st, [...st].sort());
  const len = (i) => weeks.filter((w) => w.kind === 'teach' && w.week >= st[i] && (i + 1 >= st.length || w.week < st[i + 1])).length;
  assert.ok(len(1) > len(0) && len(1) > len(2), 'the long topic has more weeks');
  assert.deepEqual([...reached(units, always, st, weeks, '2027-01-03').open].sort(), ['t01', 't02'], 'before school opens: the first topic only');
  assert.ok(reached(units, always, st, weeks, '2027-12-20').open.has('t05'));
});

test('the teacher confirms or moves the scheme; weeks already taught never change; the office cannot confirm for a teacher', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK());
  await reader(w, 'GET', '/kazi/reader/next');
  await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() });
  const db = w.env.DB.sqlite;
  db.prepare("UPDATE kazi_banks SET teacher_ids = ? WHERE id = ?").run(JSON.stringify([{ id: 'T1', name: 'Rehema', phone: '255712000001' }]), BID);
  const weeks = []; for (let d = Date.parse('2027-01-11T00:00:00Z'); weeks.length < 12; d += 7 * 864e5) weeks.push({ week: new Date(d).toISOString().slice(0, 10), days: 5, kind: 'teach' });
  db.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES (?, 'weeks-2027', ?, ?)").run(SOC, JSON.stringify(weeks), Date.now() + 1e12);
  const now = Date.now();
  db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, name, phone, children, is_test, created_at, updated_at, expires_at) VALUES ('TEACHAAAAAAAAA', ?, 'bank', 'teacher', 'h-t', 'T1', 'Rehema', '255712000001', '[]', 0, ?, ?, ?)`).run(SOC, now, now, now + 9e9);
  let v = await pub(w, 'GET', '/kazi/t?k=TEACHAAAAAAAAA');
  const sc = v.data.papers[0].scheme;
  assert.equal(sc.status, 'draft');
  assert.equal(sc.topics[0].start, '2027-01-11');
  // The card: draft, not confirmed (with the teacher's name in the bank row).
  const card = await admin(w, 'GET', `/kazi/banks?school=${SOC}`);
  assert.equal(card.data.banks[0].scheme.status, 'draft');
  // Move Chapter 2 two weeks later (the topics after it follow); then "still on this topic" pushes it one more week.
  w.env.KAZI_NOW = at('2027-01-12T10:00:00');
  const second = sc.topics[1].start;
  const later = weeks[weeks.findIndex((x) => x.week === second) + 2].week;
  v = await pub(w, 'POST', '/kazi/t/scheme', { k: 'TEACHAAAAAAAAA', paperId: BID, action: 'move', unit: 1, week: later });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.papers[0].scheme.topics[1].start, later);
  assert.equal(v.data.papers[0].scheme.status, 'moved');
  v = await pub(w, 'POST', '/kazi/t/scheme', { k: 'TEACHAAAAAAAAA', paperId: BID, action: 'still' });
  assert.equal(v.data.papers[0].scheme.topics[1].start, weeks[weeks.findIndex((x) => x.week === later) + 1].week);
  // The first topic has started: it cannot be moved.
  assert.equal((await pub(w, 'POST', '/kazi/t/scheme', { k: 'TEACHAAAAAAAAA', paperId: BID, action: 'move', unit: 0, week: later })).status, 409);
  v = await pub(w, 'POST', '/kazi/t/scheme', { k: 'TEACHAAAAAAAAA', paperId: BID, action: 'confirm' });
  assert.equal(v.data.papers[0].scheme.status, 'confirmed'); assert.equal(v.data.papers[0].scheme.confirmedBy, 'Rehema');
  // The office link may look, never confirm.
  const off = await admin(w, 'POST', '/kazi/office-link', { round: 'bank' });
  const key = new URL(off.data.url).searchParams.get('k');
  assert.equal((await pub(w, 'POST', '/kazi/t/scheme', { k: key, paperId: BID, action: 'confirm' })).status, 404);
});

test('a story book is for reading only: never read, never questions; the kind can change later and the bank follows', async () => {
  const { w, setBook } = await world();
  const db = w.env.DB;
  setBook('ST1', BOOK({ title: 'Made-up Story', subject: 'Listening', class: 'Class 1', bookKind: 'story' }));
  setBook('NK1', BOOK({ title: 'Made-up No Kind', subject: 'English', class: 'Class 2', bookKind: undefined }));
  // Neither the story book nor the book with no kind goes to the reader.
  assert.equal((await reader(w, 'GET', '/kazi/reader/next')).data.none, true);
  const words = (await pub(w, 'GET', '/kazi/bookwords')).data.words;
  assert.equal(words.ST1.label, 'Hadithi'); assert.equal(words.ST1.kind, 'story');
  assert.equal(words.NK1.label, 'Aina haijachaguliwa');
  const list = await admin(w, 'GET', '/kazi/books?school=' + SOC);
  assert.equal(list.data.books.find((b) => b.bookId === 'ST1').label, 'Hadithi');
  // Questions can never be loaded for a story book.
  assert.equal((await reader(w, 'POST', '/kazi/reader/load', { bookId: 'ST1', contentHash: 'HS', bank: V1() })).status, 409);
  // A syllabus book is read and gets its bank; changed to a story book, its bank is archived (no new tests); back, it opens again.
  setBook('BK1', BOOK());
  await watch(w);
  assert.equal((await reader(w, 'GET', '/kazi/reader/next')).data.book.bookId, 'BK1');
  assert.equal((await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() })).status, 200);
  assert.equal((await admin(w, 'POST', '/kazi/books/kind', { bookId: 'BK1', kind: 'nonsense' })).status, 400);
  assert.equal((await admin(w, 'POST', '/kazi/books/kind', { bookId: 'BK1', kind: 'story' })).status, 200);
  assert.equal(db.one('SELECT archived FROM kazi_banks WHERE id = ?', BID).archived, 1);
  assert.equal((await pub(w, 'GET', '/kazi/bookwords')).data.words.BK1.label, 'Hadithi');
  assert.equal((await admin(w, 'POST', '/kazi/books/kind', { bookId: 'BK1', kind: 'syllabus' })).status, 200);
  assert.equal(db.one('SELECT archived FROM kazi_banks WHERE id = ?', BID).archived, 0);
  // The kind written on the book (upload page) is copied by the watch; a file replaced keeps its kind.
  setBook('NK1', BOOK({ title: 'Made-up No Kind', subject: 'English', class: 'Class 2', bookKind: 'story' }));
  await watch(w);
  assert.equal(db.one('SELECT kind FROM kazi_books WHERE book_id = ?', 'NK1').kind, 'story');
  setBook('NK1', BOOK({ title: 'Made-up No Kind', subject: 'English', class: 'Class 2', driveFileId: 'F2', version: 2, bookKind: undefined }));
  await watch(w);
  assert.equal(db.one('SELECT kind FROM kazi_books WHERE book_id = ?', 'NK1').kind, 'story');
});

test('the reader adds the contents and notes of a book read before: questions, status and papers unchanged', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK());
  await reader(w, 'GET', '/kazi/reader/next');
  await reader(w, 'POST', '/kazi/reader/load', { bookId: 'BK1', contentHash: 'H1', bank: V1() });
  const db = w.env.DB;
  db.sqlite.prepare("UPDATE kazi_banks SET status = 'approved', released_at = 1 WHERE id = ?").run(BID);
  const before = db.sqlite.prepare('SELECT qid, q FROM kazi_bank_questions WHERE bank_id = ? ORDER BY qid').all(BID);
  const pic = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const r = await reader(w, 'POST', '/kazi/reader/notes', { bookId: 'BK1', toc: [{ chapter: '1', title: 'Chapter one', page: 3 }], notes: { t01: { subtopics: ['A part'], text: 'From the book.', pics: ['pic:p-aa-n001.svg'] }, t77: { text: 'not a topic' } }, pics: { 'p-aa-n001.svg': pic } });
  assert.equal(r.status, 200); assert.equal(r.data.bankId, BID);
  const rows = db.sqlite.prepare('SELECT topic_id, body FROM kazi_book_notes WHERE bank_id = ? ORDER BY topic_id').all(BID);
  assert.deepEqual(rows.filter((x) => x.topic_id !== '_toc' || true).map((x) => x.topic_id).filter((x, i, a) => a.indexOf(x) === i), ['_toc', 't01']);
  assert.equal(JSON.parse(rows.find((x) => x.topic_id === 't01').body).subtopics[0], 'A part');
  assert.equal(db.one('SELECT status FROM kazi_banks WHERE id = ?', BID).status, 'approved');
  assert.deepEqual(db.sqlite.prepare('SELECT qid, q FROM kazi_bank_questions WHERE bank_id = ? ORDER BY qid').all(BID), before);
  assert.equal((await reader(w, 'POST', '/kazi/reader/notes', { bookId: 'NOPE', notes: {} })).status, 404);
});

test('the card says what the reader does now: reading, waiting, stopped (why), and when something was last saved', async () => {
  const { w, setBook } = await world();
  setBook('BK1', BOOK()); await watch(w);
  const now = w.env.KAZI_NOW; const card = async () => (await admin(w, 'GET', `/kazi/books?school=${SOC}`)).data.reader.now;
  assert.equal(await card(), null, 'no news yet');
  const S = { state: 'reading', why: '', title: 'Class 3 Science', place: 'Chapter 2, page 31', savedAt: now - 60000 };
  assert.equal((await reader(w, 'POST', '/kazi/reader/status', S, 'wrong-token-wrong-token-wrong-tok')).status, 401);
  assert.equal((await reader(w, 'POST', '/kazi/reader/status', { ...S, state: 'flying' })).status, 400);
  assert.equal((await reader(w, 'POST', '/kazi/reader/status', S)).status, 200);
  let n = await card(); assert.equal(n.state, 'reading'); assert.equal(n.place, S.place); assert.equal(n.savedAt, S.savedAt);
  w.env.KAZI_NOW = now + 31 * 60000; n = await card(); assert.equal(n.state, 'stopped'); assert.match(n.why, /off, asleep or has no internet/); assert.equal(n.savedAt, S.savedAt);
  await reader(w, 'POST', '/kazi/reader/status', { state: 'waiting', why: 'The Claude plan limit is used up.' });
  w.env.KAZI_NOW += 90 * 60000; assert.equal((await card()).state, 'waiting', 'it looks once an hour');
  // The switch and the news never overwrite each other.
  await admin(w, 'POST', '/kazi/books/reader', { off: true }); await reader(w, 'POST', '/kazi/reader/status', S);
  n = await card(); assert.equal(n.state, 'stopped'); assert.match(n.why, /switched the reader off/);
  assert.equal(readerNow(null, false, now), null);
});
