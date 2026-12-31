// Practice from the question bank (Part A3): invented questions and made-up children only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { pickQuestions, placesOf, practiceClasses, sameQuestion } from '../src/practice.js';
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

test('loader: only adds; a teacher change and a bank under check are never overwritten', async () => {
  const { w, load } = await world();
  const db = w.env.DB;
  assert.equal(db.one('SELECT COUNT(*) AS n FROM kazi_bank_questions WHERE bank_id = ?', BANK3).n, 14);
  db.sqlite.prepare('UPDATE kazi_bank_questions SET q = ?, edited_at = 5 WHERE bank_id = ? AND qid = ?').run(JSON.stringify({ ...Q(1, 't01'), learn: 'TEACHER NOTE' }), BANK3, 'c3sci-01-001');
  const b = BANK(); b.questions[1].learn = 'FILE CHANGED'; b.questions.push(Q(99, 't02'));
  load(b); // draft bank: new question added, untouched question updated, teacher's question kept
  assert.match(db.one('SELECT q FROM kazi_bank_questions WHERE qid = ?', 'c3sci-01-001').q, /TEACHER NOTE/);
  assert.match(db.one('SELECT q FROM kazi_bank_questions WHERE qid = ?', 'c3sci-01-002').q, /FILE CHANGED/);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM kazi_bank_questions WHERE bank_id = ?', BANK3).n, 15);
  db.sqlite.prepare("UPDATE kazi_banks SET status = 'approved' WHERE id = ?").run(BANK3);
  const c = BANK(); c.questions[2].learn = 'NOT ALLOWED'; c.questions.push(Q(98, 't02'));
  load(c);
  assert.doesNotMatch(db.one('SELECT q FROM kazi_bank_questions WHERE qid = ?', 'c3sci-01-003').q, /NOT ALLOWED/);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM kazi_bank_questions WHERE bank_id = ?', BANK3).n, 15);
  assert.equal(db.one('SELECT status FROM kazi_banks WHERE id = ?', BANK3).status, 'approved');
});

test('a bank shows to children only after the teacher approves it (a test link may try it first)', async () => {
  const { w } = await world();
  let r = await fam(w);
  assert.equal(r.status, 200);
  assert.ok(r.data.children.every((c) => !c.practice.length), 'nothing before approval');
  r = await fam(w, 'TESTLINKAAAAAA');
  assert.equal(r.data.children[0].practice[0].bankId, BANK3);
  // The director presses "Tuma kwa walimu": one SMS link to the subject teacher; a second press sends nothing new.
  const s1 = await admin(w, 'POST', '/kazi/banks/send', { confirm: true });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.queued, 1);
  const s2 = await admin(w, 'POST', '/kazi/banks/send', { confirm: true });
  assert.equal(s2.data.queued, 0);
  const box = w.env.DB.rows("SELECT * FROM kazi_outbox WHERE round = 'bank'");
  assert.equal(box.length, 1);
  assert.match(box[0].text, /maswali ya mazoezi/);
  const key = box[0].link_key;
  // The teacher sees the bank with answers, corrects one, approves.
  const t = await pub(w, 'GET', `/kazi/t?k=${key}`);
  assert.equal(t.status, 200);
  assert.equal(t.data.papers.length, 1);
  assert.equal(t.data.papers[0].questions.length, 14);
  assert.equal(t.data.papers[0].questions[0].section, 'Plants');
  const ed = await pub(w, 'POST', '/kazi/t/edit', { k: key, paperId: BANK3, n: 2, op: 'answer', value: 'C' });
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  const other = await pub(w, 'POST', '/kazi/t/edit', { k: key, paperId: 'bank-class-4-science', n: 1, op: 'remove' });
  assert.equal(other.status, 404, 'not this teacher\'s bank');
  const ok = await pub(w, 'POST', '/kazi/t/decide', { k: key, paperId: BANK3, decision: 'approve' });
  assert.equal(ok.status, 200);
  r = await fam(w);
  const amani = r.data.children.find((c) => c.studentId === 'S1');
  assert.deepEqual(amani.practice.map((b) => b.bankId), [BANK3]);
  assert.ok(!r.data.children.some((c) => c.studentId === 'S2'), 'the sister (no bank of her class, no homework) is not shown, and never sees her brother\'s bank');
});

test('practice: 10 questions, no answer before sending, a double press gives the same test, marked once', async () => {
  const { w } = await world();
  approve(w, BANK3);
  const start = () => pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' });
  const [a, b] = await Promise.all([start(), start()]);
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.practice.id, b.data.practice.id);
  assert.equal(a.data.practice.questions.length, 10);
  assert.doesNotMatch(JSON.stringify(a.data), NO_ANSWERS);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM kazi_practice').n, 1);
  const answers = Object.fromEntries(a.data.practice.questions.map((q, i) => [q.n, i < 6 ? 'B' : 'A']));
  const s = await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.result.score, 6);
  assert.ok(s.data.result.items.filter((i) => !i.correct).every((i) => i.answer && i.learn), 'right answers and notes at once');
  const again = await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers: Object.fromEntries(Object.keys(answers).map((n) => [n, 'B'])) });
  assert.equal(again.data.already, true);
  assert.equal(again.data.result.score, 6, 'never marked twice');
  // History: in "My progress" as practice, apart from homework; the test can be opened again.
  const r = await fam(w);
  const p = r.data.children.find((c) => c.studentId === 'S1').progress;
  assert.equal(p.practiceDone, 1); assert.equal(p.practiceAverage, 60); assert.equal(p.done, 0);
  const one = await pub(w, 'GET', `/kazi/c/practice?k=FAMAAAAAAAAAAA&s=S1&id=${a.data.practice.id}`);
  assert.equal(one.data.result.score, 6);
  // The sister cannot open her brother's test, nor start a bank of another class.
  assert.equal((await pub(w, 'GET', `/kazi/c/practice?k=FAMAAAAAAAAAAA&s=S2&id=${a.data.practice.id}`)).status, 404);
  assert.equal((await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S2', bankId: BANK3, topic: 'mix' })).status, 404);
});

test('new questions first, then the wrong ones', async () => {
  const { w } = await world();
  approve(w, BANK3);
  await admin(w, 'POST', '/kazi/banks/settings', { questions: 5 });
  const run = async (answer) => {
    const a = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' });
    assert.equal(a.status, 200, JSON.stringify(a.data));
    const qids = JSON.parse(w.env.DB.one('SELECT questions FROM kazi_practice WHERE id = ?', a.data.practice.id).questions).map((q) => q.qid);
    await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers: Object.fromEntries(a.data.practice.questions.map((q) => [q.n, answer])) });
    return qids;
  };
  const first = await run('A'); // all wrong
  const second = await run('B'); // all right
  assert.equal(new Set([...first, ...second]).size, 10, 'the second test has only new questions');
  const third = await run('B');
  assert.equal(third.filter((x) => !first.includes(x) && !second.includes(x)).length, 4, 'the last 4 new ones first');
  assert.ok(first.includes(third[4]), 'then a question answered wrong');
  // Unit check of the order rule.
  const pool = ['a', 'b', 'c', 'd'].map((qid) => ({ qid }));
  const hist = [{ sent_at: 1, items: JSON.stringify([{ qid: 'a', correct: false }, { qid: 'b', correct: true }]) }];
  assert.deepEqual(pickQuestions(pool, hist, 4, 'x').map((r) => r.qid).slice(2), ['a', 'b']);
});

test('never a question of homework that is still open; it comes back after the closing day', async () => {
  const { w } = await world();
  approve(w, BANK3);
  const now = Date.now();
  const paper = { questions: [{ n: 1, ...Q(3, 't01'), text: `Please, which item 3: ${W[3]}, ${W[(3 * 7 + 3) % 20]} or ${W[(3 * 3 + 11) % 20]}?` }, { n: 2, ...Q(50, 't01') }] };
  w.env.DB.sqlite.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?, 'p1', 'likizo-2026', 'likizo', 2026, 'Class 3', 'Science', 'science', 'x', 'en', ?, ?, 'draft', '[]', ?, ?)`).run(SOC, JSON.stringify(paper), JSON.stringify(paper), now, now);
  w.env.DB.sqlite.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES (?, 'likizo-2026', ?, ?)").run(SOC, JSON.stringify({ closesAt: at('2027-01-10T23:59:00') }), now);
  await admin(w, 'POST', '/kazi/banks/settings', { questions: 30 });
  const take = async () => {
    const a = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 't01' });
    assert.equal(a.status, 200, JSON.stringify(a.data));
    const qids = JSON.parse(w.env.DB.one('SELECT questions FROM kazi_practice WHERE id = ?', a.data.practice.id).questions).map((q) => q.qid);
    await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers: {} });
    return qids;
  };
  const open = await take();
  assert.equal(open.length, 6, 'topic 1 has 7 questions, one is in open homework');
  assert.ok(!open.includes('c3sci-01-003'));
  const r = await fam(w);
  assert.equal(r.data.children.find((c) => c.studentId === 'S1').practice[0].count, 13);
  w.env.KAZI_NOW = at('2027-01-11T08:00:00');
  const later = await take();
  assert.equal(later.length, 7);
  assert.ok(later.includes('c3sci-01-003'), 'after the closing day it joins the practice');
  assert.equal(sameQuestion({ fp: 'a', tok: new Set(['plants', 'water', 'roots']), ans: 'x' }, { fp: 'b', tok: new Set(['plants', 'water', 'leaves']), ans: 'y' }), false);
  assert.equal(sameQuestion({ fp: 'add 23 45', tok: new Set(['add', '23', '45']), ans: '68' }, { fp: 'add 34 12', tok: new Set(['add', '34', '12']), ans: '46' }), false, 'other numbers: another question');
});

test('from 1 January the new class (only the topics reached, from the scheme); the class of last year all open for revision', async () => {
  const { w } = await world();
  approve(w, BANK3); approve(w, 'bank-class-4-science');
  let r = await fam(w);
  let amani = r.data.children.find((c) => c.studentId === 'S1');
  assert.deepEqual(amani.practice.map((b) => [b.cls, b.main]), [['Class 4', true], ['Class 3', false]]);
  // Before school opens: only the first topic of the new class; the old class has every topic.
  assert.deepEqual(amani.practice[0].topics.map((t) => t.id), ['t01']);
  assert.equal(amani.practice[0].upTo, true);
  assert.deepEqual(amani.practice[1].topics.map((t) => t.id), ['t01', 't02']);
  const start = (b) => pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', ...b });
  assert.equal((await start({ bankId: 'bank-class-4-science', topics: ['t02'], kind: 'quiz', accept: true })).status, 403, 'a later topic never before its time');
  const mix = await start({ bankId: 'bank-class-4-science', topic: 'mix', kind: 'quiz', accept: true });
  assert.ok(mix.data.practice.questions.every((q) => q.section === 'Plants'), 'a mix of the new class only has the topics reached');
  // The calendar: school opens 11 January; by February the draft has reached the second topic.
  const weeks = []; for (let d = Date.parse('2027-01-11T00:00:00Z'); weeks.length < 20; d += 7 * 864e5) weeks.push({ week: new Date(d).toISOString().slice(0, 10), days: 5, kind: 'teach' });
  w.env.DB.sqlite.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES (?, 'weeks-2027', ?, ?)").run(SOC, JSON.stringify(weeks), Date.now() + 1e12);
  w.env.KAZI_NOW = at('2027-05-20T10:00:00');
  r = await fam(w);
  amani = r.data.children.find((c) => c.studentId === 'S1');
  assert.deepEqual(amani.practice[0].topics.map((t) => t.id), ['t01', 't02']);
  // Unit: a child with snapshots for one year only.
  const years = new Map([['X', new Map([[2026, 'Class 2']])]]);
  assert.deepEqual(practiceClasses(years, { studentId: 'X', cls: 'Class 2' }, at('2027-03-01T10:00:00'), {}), [{ cls: 'Class 2', main: true, thisYear: false }]);
});

test('an ended link, another school, a paused round, a teacher correction re-marks the practice', async () => {
  const { w } = await world();
  approve(w, BANK3);
  assert.equal((await pub(w, 'POST', '/kazi/c/practice/start', { k: 'ENDEDAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' })).status, 404);
  assert.equal((await pub(w, 'POST', '/kazi/c/practice/start', { k: 'OTHERSCHOOLAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' })).status, 404);
  const a = await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 't01' });
  const ans = Object.fromEntries(a.data.practice.questions.map((q) => [q.n, 'C']));
  const s = await pub(w, 'POST', '/kazi/c/practice/send', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', practiceId: a.data.practice.id, answers: ans });
  assert.equal(s.data.result.score, 0);
  // The office link corrects question 1 to C: the child's practice is marked again.
  const off = await admin(w, 'POST', '/kazi/office-link', { round: 'bank' });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  const first = JSON.parse(w.env.DB.one('SELECT questions FROM kazi_practice WHERE id = ?', a.data.practice.id).questions)[0];
  const n = w.env.DB.one('SELECT n FROM kazi_bank_questions WHERE qid = ?', first.qid).n;
  const ed = await pub(w, 'POST', '/kazi/t/edit', { k: off.data.key, paperId: BANK3, n, op: 'answer', value: 'C' });
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  assert.equal(w.env.DB.one('SELECT score FROM kazi_practice WHERE id = ?', a.data.practice.id).score, 1);
  // The office can never approve.
  assert.equal((await pub(w, 'POST', '/kazi/t/decide', { k: off.data.key, paperId: BANK3, decision: 'approve' })).status, 404);
  w.env.DB.sqlite.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES (?, 'likizo-2026', ?, 1)").run(SOC, JSON.stringify({ stopped: true }));
  assert.equal((await pub(w, 'POST', '/kazi/c/practice/start', { k: 'FAMAAAAAAAAAAA', studentId: 'S1', bankId: BANK3, topic: 'mix' })).status, 409);
});

test('no answer from the teacher: second SMS (never at night), then the office may open it; a teacher without the right cannot', async () => {
  const { w } = await world();
  const s = await admin(w, 'POST', '/kazi/banks/send', { confirm: true });
  assert.equal(s.data.banks, 1, 'only the bank with a teacher with a phone');
  assert.equal((await admin(w, 'POST', '/kazi/banks/open', { bankId: BANK3, confirm: true })).status, 409);
  await runKazi(w.env, at('2027-01-05T22:00:00')); // night: no second SMS
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_outbox WHERE round = 'bank' AND kind = 'reminder'").n, 0);
  await runKazi(w.env, at('2027-01-06T09:00:00'));
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_outbox WHERE round = 'bank' AND kind = 'reminder'").n, 1);
  await runKazi(w.env, at('2027-01-06T12:00:00'));
  assert.equal(w.env.DB.one('SELECT no_answer FROM kazi_banks WHERE id = ?', BANK3).no_answer, 1);
  const o = await admin(w, 'POST', '/kazi/banks/open', { bankId: BANK3, confirm: true });
  assert.equal(o.status, 200);
  const list = await admin(w, 'GET', '/kazi/banks?school=' + SOC);
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const b3 = list.data.banks.find((b) => b.id === BANK3);
  assert.equal(b3.released, true); assert.equal(b3.questions, 14);
  w.rtdb.users['teacher_socrates@example_com'] = { role: 'teacher', schoolId: '' };
  const t = await call(worker, w, 'GET', '/kazi/banks?school=' + SOC, { email: 'teacher.socrates@example.com' });
  assert.equal(t.status, 403);
});

test('the same place in the book is the same question, even when worded differently', () => {
  assert.deepEqual(placesOf('Book.docx, Chapter 1 End of Chapter Exercise Section C, page 15'), [{ at: 'ch1-c', q: null }]);
  assert.deepEqual(placesOf('Book.docx, Annex Exam Paper 4, Section E (Diagram 4), page 76'), [{ at: 'ax4-e', q: 4 }]);
  const s = (src) => ({ fp: Math.random() + '', tok: new Set(), ans: '', places: placesOf(src) });
  assert.equal(sameQuestion(s('Chapter 1 End of Chapter Exercise Section C, page 15'), s('Chapter 1 End of Chapter Exercise Section C, Q22')), true, 'a whole section');
  assert.equal(sameQuestion(s('Chapter 5 End of Chapter Exercise Section F, Q41'), s('Chapter 5 End of Chapter Exercise Section F, Q43')), false, 'another question number');
  assert.equal(sameQuestion(s('Chapter 2 End of Chapter Exercise Section C'), s('Chapter 4 End of Chapter Exercise Section C')), false, 'another chapter');
});
