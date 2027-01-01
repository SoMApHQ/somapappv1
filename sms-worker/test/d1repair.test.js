// D1 repair (2 Jan 2027): counts instead of reading every question. The same answers as before, far fewer rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { sameQuestion, sigOf } from '../src/practice.js';
import { countingDb, flushUsage } from '../src/d1usage.js';
import { putBank } from '../src/books.js';
import { runKazi } from '../src/kazi.js';
import { bankSql } from '../tools/kazi_bank_load.mjs';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const at = (iso) => Date.parse(iso + '+03:00');

const W = ['leaf', 'root', 'stem', 'seed', 'flower', 'fruit', 'soil', 'rain', 'cloud', 'river', 'sun', 'wind', 'stone', 'sand', 'clay', 'tree', 'grass', 'bird', 'fish', 'frog'];
const Q = (i, topic, extra = {}) => ({
  qid: `c3sci-01-${String(i).padStart(3, '0')}`, topic, kind: 'exercise', marks: 1,
  text: `Which item ${i}: ${W[i % 20]}, ${W[(i * 7 + 3) % 20]} or ${W[(i * 3 + 11) % 20]}?`,
  input: { type: 'choice', options: [{ key: 'A', text: `wrong ${i}` }, { key: 'B', text: `right ${i}` }, { key: 'C', text: `other ${i}` }], answer: 'B' },
  scheme: 'B', learn: 'Think about what you read in the chapter.', source: 'invented', ...extra,
});
const BANK = (cls = 'Class 3', subject = 'Science', n = 14) => ({
  id: `bank-${cls.toLowerCase().replace(/\s+/g, '-')}-${subject.toLowerCase()}`, school: SOC, className: cls, subject, language: 'en', book: 'invented.docx',
  topics: [{ id: 't01', chapter: 'Chapter 1', title: 'Plants' }, { id: 't02', chapter: 'Chapter 2', title: 'Water' }],
  questions: Array.from({ length: n }, (_, i) => Q(i + 1, i < n / 2 ? 't01' : 't02')),
});

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2026/teachers_config'] = { T1: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['Science'] }] } };
  w.rtdb['workers/T1/profile'] = { firstName: 'Rehema', phone: '0712 000 001' };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: HQ, body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-01-05T10:00:00');
  const now = Date.now();
  const load = (bank, schoolId = SOC) => { for (const l of bankSql(bank, schoolId, now, () => null).lines) w.env.DB.sqlite.exec(l); };
  load(BANK('Class 3', 'Science'));
  load(BANK('Class 4', 'Science', 6));
  load(BANK('Class 6', 'Science', 6));
  const snap = (id, name, year, cls) => w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, ?, ?, '{}', ?, ?)")
    .run(SOC, year, id, now, JSON.stringify({ name, fullName: name, cls, phones: ['255713000001'] }));
  // A brother and a sister on one family link: Amani (2026 Class 3 -> 2027 Class 4), Neema (2026 Class 6 -> 2027 Class 7).
  snap('S1', 'AMANI TEST', 2026, 'Class 3'); snap('S1', 'AMANI TEST', 2027, 'Class 4');
  snap('S2', 'NEEMA TEST', 2026, 'Class 6'); snap('S2', 'NEEMA TEST', 2027, 'Class 7');
  const link = (key, schoolId, children, extra = {}) => w.env.DB.sqlite.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, phone, children, is_test, created_at, updated_at, expires_at, ended_at)
    VALUES (?, ?, 'likizo-2026', 'family', ?, '255713000001', ?, ?, ?, ?, ?, ?)`).run(key, schoolId, 'h-' + key, JSON.stringify(children), extra.test ? 1 : 0, now, now, now + 400 * 864e5, extra.ended || null);
  link('FAMAAAAAAAAAAA', SOC, [{ studentId: 'S1', name: 'Amani', cls: 'Class 3' }, { studentId: 'S2', name: 'Neema', cls: 'Class 6' }]);
  link('ENDEDAAAAAAAAA', SOC, [{ studentId: 'S1', name: 'Amani', cls: 'Class 3' }], { ended: now - 1000 });
  link('OTHERSCHOOLAAA', 'mnyore-academy-dampo-map', [{ studentId: 'S1', name: 'Amani', cls: 'Class 3' }]);
  link('TESTLINKAAAAAA', SOC, [{ studentId: 'jaribio-1', name: 'Jaribio', cls: 'Class 3' }], { test: true });
  return { w, load };
}
async function pub(w, method, path, body, ip = '10.9.9.9') {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': ip, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined, });
const fam = (w, k = 'FAMAAAAAAAAAAA') => pub(w, 'GET', `/kazi/c?k=${k}`);
const BANK3 = 'bank-class-3-science';
const approve = (w, id) => w.env.DB.sqlite.prepare("UPDATE kazi_banks SET status = 'approved', released_at = 1 WHERE id = ?").run(id);
const NO_ANSWERS = /"(answer|accept|scheme|learn|source|words|exact|ordered)":/;


// The old way, question by question: what a child may get now per topic (not removed, not new, not in open homework).
function bruteCounts(w, bankId, now) {
  const db = w.env.DB.sqlite;
  const rows = db.prepare('SELECT topic, q FROM kazi_bank_questions WHERE school_id = ? AND bank_id = ? AND removed = 0 AND gone = 0 AND pending = 0').all(SOC, bankId).map((r) => ({ topic: r.topic, q: JSON.parse(r.q) })).filter((r) => !r.q.removed);
  const bank = db.prepare('SELECT cls, subject_key FROM kazi_banks WHERE id = ?').get(bankId);
  const block = [];
  for (const p of db.prepare("SELECT round, cls, subject_key, paper FROM kazi_papers WHERE school_id = ? AND source_id IS NULL").all(SOC)) {
    const st = db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ? AND round = ?').get(SOC, p.round);
    const closes = st ? JSON.parse(st.settings).closesAt : null;
    if (closes && now >= closes) continue;
    if (p.cls !== bank.cls || p.subject_key !== bank.subject_key) continue;
    for (const q of JSON.parse(p.paper).questions) block.push(sigOf(q));
  }
  const out = {};
  for (const r of rows) if (!block.some((b) => sameQuestion(sigOf(r.q), b))) out[r.topic] = (out[r.topic] || 0) + 1;
  return out;
}
const pageCounts = (r, studentId, bankId) => { const p = r.data.children.find((c) => c.studentId === studentId).practice.find((x) => x.bankId === bankId); return p ? Object.fromEntries(p.topics.map((t) => [t.id, t.count])) : {}; };
function spy(w) { const log = []; const db = w.env.DB; const orig = db.prepare.bind(db); db.prepare = (sql) => { log.push(sql); return orig(sql); }; return log; }

test('family page: the same counts as question by question, through homework opening and closing, edits, approvals and a changed book', async () => {
  const { w } = await world();
  approve(w, BANK3);
  const now = Date.now();
  const paper = { questions: [{ n: 1, ...Q(3, 't01'), text: `Please, which item 3: ${W[3]}, ${W[(3 * 7 + 3) % 20]} or ${W[(3 * 3 + 11) % 20]}?` }, { n: 2, ...Q(9, 't02') }] };
  w.env.DB.sqlite.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?, 'p1', 'likizo-2026', 'likizo', 2026, 'Class 3', 'Science', 'science', 'x', 'en', ?, ?, 'draft', '[]', ?, ?)`).run(SOC, JSON.stringify(paper), JSON.stringify(paper), now, now);
  w.env.DB.sqlite.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES (?, 'likizo-2026', ?, ?)").run(SOC, JSON.stringify({ closesAt: at('2027-01-10T23:59:00') }), now);
  const check = async (why) => {
    const r = await fam(w); assert.equal(r.status, 200, JSON.stringify(r.data));
    const want = bruteCounts(w, BANK3, w.env.KAZI_NOW);
    const got = pageCounts(r, 'S1', BANK3);
    for (const t of new Set([...Object.keys(want), ...Object.keys(got)])) assert.equal(got[t] || 0, want[t] || 0, why + ' topic ' + t);
    return r;
  };
  let r = await check('homework open');
  assert.deepEqual(pageCounts(r, 'S1', BANK3), { t01: 6, t02: 6 }, 'one question of each topic is in the open homework');
  // A second open reads no question at all (counts and the hidden list are kept).
  const log = spy(w);
  await fam(w);
  assert.equal(log.filter((s) => /kazi_bank_questions/.test(s)).length, 0, 'family page reads no question: ' + log.filter((s) => /kazi_bank_questions/.test(s)).join(' | '));
  // A test reads only its topic's questions, and never a hidden one.
  log.length = 0;
  const a = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 't02' });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  const qsql = log.filter((s) => /FROM kazi_bank_questions/.test(s));
  assert.ok(qsql.length >= 1 && qsql.every((s) => /topic IN/.test(s)), 'only the chosen topics: ' + qsql.join(' | '));
  const qids = JSON.parse(w.env.DB.one('SELECT questions FROM kazi_practice WHERE id = ?', a.data.practice.id).questions).map((q) => q.qid);
  assert.equal(qids.length, 6); assert.ok(!qids.includes('c3sci-01-009'), 'the homework question stays hidden');
  // The teacher removes a question, then puts it back.
  const tl = 'TEACHBANKAAAAA';
  w.env.DB.sqlite.prepare("UPDATE kazi_banks SET teacher_ids = ? WHERE id = ?").run(JSON.stringify([{ id: 'T1', name: 'Rehema', phone: '255712000001' }]), BANK3);
  w.env.DB.sqlite.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, name, phone, children, is_test, created_at, updated_at, expires_at) VALUES (?, ?, 'bank', 'teacher', 'h-t', 'T1', 'Rehema', '255712000001', '[]', 0, ?, ?, ?)`).run(tl, SOC, now, now, now + 400 * 864e5);
  let e = await pub(w, 'POST', '/kazi/t/edit', { k: tl, paperId: BANK3, n: 1, op: 'remove' }); assert.equal(e.status, 200, JSON.stringify(e.data));
  r = await check('after a removal'); assert.equal(pageCounts(r, 'S1', BANK3).t01, 5);
  e = await pub(w, 'POST', '/kazi/t/edit', { k: tl, paperId: BANK3, n: 1, op: 'restore' }); assert.equal(e.status, 200, JSON.stringify(e.data));
  r = await check('after restore'); assert.equal(pageCounts(r, 'S1', BANK3).t01, 6);
  // A changed book: 2 new questions wait for the teacher (not counted for children), then the teacher approves them.
  const bank = BANK('Class 3', 'Science', 16);
  await putBank(w.env.DB, SOC, BANK3, 'book-x', bank, now);
  r = await check('new questions waiting');
  assert.equal(Object.values(pageCounts(r, 'S1', BANK3)).reduce((t, n) => t + n, 0), 12, 'waiting questions are not counted');
  w.env.DB.sqlite.prepare("UPDATE kazi_banks SET status = 'waiting' WHERE id = ?").run(BANK3);
  const d = await pub(w, 'POST', '/kazi/t/decide', { k: tl, paperId: BANK3, decision: 'approve' }); assert.equal(d.status, 200, JSON.stringify(d.data));
  r = await check('after approval');
  // The homework closes: the hidden questions come back.
  w.env.KAZI_NOW = at('2027-01-11T08:00:00');
  r = await check('homework closed');
  assert.equal(Object.values(pageCounts(r, 'S1', BANK3)).reduce((t, n) => t + n, 0), 16);
  // The card: the same numbers, and no question read on a second look.
  const c1 = await call(worker, w, 'GET', '/kazi/banks?school=' + SOC, { email: ADMIN });
  assert.equal(c1.status, 200, JSON.stringify(c1.data));
  const b3 = c1.data.banks.find((b) => b.id === BANK3);
  assert.equal(b3.questions, 16); assert.equal(b3.inHomework, 0);
  log.length = 0; await call(worker, w, 'GET', '/kazi/banks?school=' + SOC, { email: ADMIN });
  assert.equal(log.filter((s) => /kazi_bank_questions/.test(s)).length, 0);
});

test('marks, history and the family link are untouched: a finished practice shows the same on the family page', async () => {
  const { w } = await world();
  approve(w, BANK3);
  await admin(w, 'POST', '/kazi/banks/settings', { questions: 30 });
  const a = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.practice.questions.length, 14, 'mix: every topic');
  const s = await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers: { 1: 'B', 2: 'B' } });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const r = await fam(w);
  const p = r.data.children.find((c) => c.studentId === 'S1').practice.find((x) => x.bankId === BANK3);
  assert.equal(p.done, 1); assert.equal(p.count, 14);
  const row = w.env.DB.one('SELECT score, total, link_key FROM kazi_practice WHERE id = ?', a.data.practice.id);
  assert.deepEqual([row.score, row.total, row.link_key], [2, 14, 'FAMAAAAAAAAAAA']);
});

test('D1 stopped: a kind "resting" answer (503), never a crash', async () => {
  const { w } = await world();
  const real = w.env.DB.prepare;
  w.env.DB.prepare = () => { throw new Error('D1_ERROR: Exceeded maximum daily rows read. Try again after 00:00 UTC.'); };
  const r = await fam(w);
  w.env.DB.prepare = real;
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'DB_RESTING');
  assert.match(r.data.messageEn, /kept on this phone/);
});

test('rows counted per day; one SMS to the director at 70%, never twice, never to anyone else', async () => {
  const { w } = await world();
  w.env.KAZI_TEST_PHONES = '0686000001';
  const use = countingDb(w.env.DB);
  use.counter.reads = 3600000; use.counter.writes = 10;
  const sent = [];
  await flushUsage(w.env, use.raw, use.counter, async (o) => { sent.push(o); return { status: 'sent' }; });
  use.counter.reads = 100000;
  await flushUsage(w.env, use.raw, use.counter, async (o) => { sent.push(o); return { status: 'sent' }; });
  const day = new Date().toISOString().slice(0, 10);
  const row = w.env.DB.one('SELECT reads, writes, alerted FROM d1_usage WHERE day = ?', day);
  assert.deepEqual([row.reads, row.writes, row.alerted], [3700000, 10, 1]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msisdn, '255686000001');
  assert.match(sent[0].text, /72%|kikomo/);
  const c = await call(worker, w, 'GET', '/kazi/admin?school=' + SOC, { email: ADMIN });
  assert.equal(c.status, 200, JSON.stringify(c.data));
});

test('reader health: answers when D1 works, busy near the limit, resting when D1 is stopped', async () => {
  const { w } = await world();
  w.env.KAZI_READER_TOKEN = 'r'.repeat(32);
  const get = () => worker.fetch(new Request('https://w.test/kazi/reader/health', { headers: { authorization: 'Bearer ' + 'r'.repeat(32) } }), w.env, { waitUntil() {} }).then(async (r) => ({ status: r.status, data: await r.json() }));
  let r = await get(); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.busy, false);
  w.env.DB.sqlite.prepare('INSERT INTO d1_usage (day, reads, writes) VALUES (?, 4300000, 0)').run(new Date().toISOString().slice(0, 10));
  r = await get(); assert.equal(r.data.busy, true);
  const real = w.env.DB.prepare; w.env.DB.prepare = () => { throw new Error('D1_ERROR: Exceeded maximum daily rows read'); };
  r = await get(); w.env.DB.prepare = real;
  assert.equal(r.status, 503); assert.equal(r.data.code, 'DB_RESTING');
});

// Every query of a family page, a test start and the card: none may scan a whole big table (questions, messages,
// snapshots, outbox, attempts, practice) - it must go through an index.
test('query plans: no full scan of a big table on the family page, a test start or the card', async () => {
  const { w } = await world();
  approve(w, BANK3);
  const seen = []; const db = w.env.DB; const orig = db.prepare.bind(db);
  db.prepare = (sql) => { seen.push(sql); return orig(sql); };
  await fam(w);
  await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 't01' });
  await call(worker, w, 'GET', '/kazi/banks?school=' + SOC, { email: ADMIN });
  await call(worker, w, 'GET', '/kazi/admin?school=' + SOC, { email: ADMIN });
  db.prepare = orig;
  const BIG = /\b(kazi_bank_questions|messages|st_snapshots|kazi_outbox|kazi_attempts|kazi_practice|sms_audit|pay_refs)\b/;
  const bad = []; let planned = 0; const scans = [];
  for (const sql of new Set(seen)) {
    if (!/^\s*(SELECT|WITH)/i.test(sql)) continue;
    const plain = sql.replace(/\?\d+/g, '?');
    let plan; try { plan = w.env.DB.sqlite.prepare('EXPLAIN QUERY PLAN ' + plain).all(...Array((plain.match(/\?/g) || []).length).fill('x')); planned++; } catch (e) { scans.push('ERR ' + e.message); continue; }
    for (const p of plan) if (/^SCAN /.test(p.detail)) scans.push(p.detail);
    for (const p of plan) if (/^SCAN /.test(p.detail) && BIG.test(p.detail) && !/USING (COVERING )?INDEX/.test(p.detail)) bad.push(p.detail + '  <=  ' + plain.replace(/\s+/g, ' ').slice(0, 160));
  }
  if (process.env.SHOW_PLANS) console.log('PLANS', planned, JSON.stringify([...new Set(scans)]));
  assert.ok(planned >= 20, 'plans checked: ' + planned);
  assert.deepEqual(bad, []);
});

test('hidden cache: a block where only the passage changed is worked out again, not taken from the old key', async () => {
  const { hiddenOf } = await import('../src/bankcounts.js');
  const w = await makeWorld();
  const db = w.env.DB;
  const qq = JSON.stringify({ text: 'Read the story and answer', passage: 'Juma walked to the river with his goat', input: { type: 'text' } });
  await db.prepare('INSERT INTO kazi_bank_questions (school_id, bank_id, qid, n, topic, removed, pending, gone, q, original, created_at) VALUES (?1, ?2, ?3, 1, ?4, 0, 0, 0, ?5, ?5, 1)')
    .bind(SOC, 'bk', 'q1', 't01', qq).run();
  // The homework words differ a little from the book's (another fp), so only the passage decides 'the same question'.
  const sig = (passage) => sigOf({ text: 'Read this story then answer', passage, input: { type: 'text' } });
  const one = await hiddenOf(db, SOC, 'bk', [sig('Juma walked to the river with his goat')], sigOf, sameQuestion);
  assert.deepEqual(one, { t01: 1 });
  const k1 = (await db.prepare('SELECT sig_key FROM kazi_bank_hidden WHERE bank_id = ?1').bind('bk').first()).sig_key;
  const two = await hiddenOf(db, SOC, 'bk', [sig('Asha planted maize beans and cassava near the school garden')], sigOf, sameQuestion);
  const k2 = (await db.prepare('SELECT sig_key FROM kazi_bank_hidden WHERE bank_id = ?1').bind('bk').first()).sig_key;
  assert.notEqual(k1, k2, 'a new passage makes a new key');
  assert.deepEqual(two, {}, 'another passage hides nothing');
});
