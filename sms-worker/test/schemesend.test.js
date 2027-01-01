// The scheme complete (Part B 4): made-up teachers, phones and books only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { putBank } from '../src/books.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');
const TERMS = [{ name: 'Term I', opens: '2027-01-11', breakCloses: '2027-03-25', breakOpens: '2027-04-05', closes: '2027-06-08' }];
const Q = (n, topic) => ({ qid: `c5sci-${topic}-${n}`, topic, text: `Add ${n} + ${n}`, marks: 1, input: { type: 'number', answer: n * 2 }, scheme: String(n * 2) });

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2027/teachers_config'] = {
    T5: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Science', 'English'] }] },
    T9: { active: true, teacherType: 'Academic Teacher', classSubjectMappings: [] },
  };
  w.rtdb['workers/T5/profile'] = { firstName: 'Asha', phone: '0712 000 005' };
  w.rtdb['workers/T9/profile'] = { firstName: 'Zawadi', phone: '0712 000 009' };
  w.rtdb['years/2027/schoolCalendar/country'] = { country: 'tanzania', year: 2027, terms: TERMS, confirmedAt: 1 };
  w.rtdb['years/2027/schoolCalendar/entries'] = {
    'country-2027-t1-open': { type: 'reopening', title: 'Term I opens', startDate: '2027-01-11', endDate: '2027-01-11', active: true },
    'country-2027-t1-break': { type: 'school_break', title: 'Term I short break', startDate: '2027-03-26', endDate: '2027-04-04', active: true },
    'country-2027-t1-holiday': { type: 'school_break', title: 'Holiday after Term I', startDate: '2027-06-09', endDate: '2027-07-11', active: true },
  };
  w.env.KAZI_TEST_PHONES = '0686000001';
  w.env.KAZI_NOW = at('2027-01-04T10:00:00');
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  const bank = { className: 'Class 5', subject: 'Science', topics: [{ id: 't01', chapter: '1', title: 'Plants' }, { id: 't02', chapter: '2', title: 'Water' }], questions: [] };
  for (let i = 1; i <= 12; i++) bank.questions.push(Q(i, i <= 6 ? 't01' : 't02'));
  await putBank(w.env.DB, SOC, 'bank-class-5-science', 'BOOK5', bank, Date.now());
  w.bank = bank;
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
const outbox = (w) => w.env.DB.sqlite.prepare("SELECT msisdn, text, kind FROM kazi_outbox WHERE id LIKE 'sch%' ORDER BY msisdn").all();

test('scheme SMS only after the calendar is confirmed, by a press; once per teacher; no-book teacher told; the director gets the upload link', async () => {
  const w = await world();
  let r = await admin(w, 'GET', `/kazi/schemes?school=${SOC}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.canSend, false); assert.equal(r.data.notConfirmed.length, 1);
  assert.deepEqual(r.data.missing.map((m) => [m.cls, m.subject, m.teachers]), [['Class 5', 'English', ['Asha']]]);
  r = await admin(w, 'POST', '/kazi/schemes/send', { confirm: true });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'CALENDAR_FIRST');
  assert.equal(outbox(w).length, 0);
  // The academic teacher confirms the calendar with exam days in March: those weeks are not teaching weeks.
  await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', title: 'Mid-term exams', start: '2027-03-15', end: '2027-03-19' }], confirm: true });
  r = await admin(w, 'POST', '/kazi/schemes/send', { confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.teachers, 1); assert.equal(r.data.missing, 1);
  const o = outbox(w);
  assert.equal(o.length, 3, JSON.stringify(o));
  assert.ok(o.some((x) => x.msisdn === '255712000005' && /scheme/.test(x.text) && /kazi\/t\/\?k=/.test(x.text)), 'teacher link');
  assert.ok(o.some((x) => x.msisdn === '255712000005' && /kitabu cha English Class 5 bado/.test(x.text)), 'no book');
  assert.ok(o.some((x) => x.msisdn === '255686000001' && /upload\.html/.test(x.text) && x.kind === 'office'), 'director');
  r = await admin(w, 'POST', '/kazi/schemes/send', { confirm: true });
  assert.equal(r.data.queued, 0, 'never twice');
  // The teacher's page: topics and subtopics by week; the exam week is not a teaching week.
  const key = w.env.DB.one("SELECT key FROM kazi_links WHERE round = 'bank' AND kind = 'teacher'").key;
  const page = await worker.fetch(new Request(`https://w.test/kazi/t?k=${key}`, { headers: { "CF-Connecting-IP": "10.9.9.9" } }), w.env, { waitUntil() {} }).then((x) => x.json());
  const sc = page.papers[0].scheme;
  assert.ok(sc.weeks.some((x) => x.week === '2027-03-15' && x.kind === 'exam'), JSON.stringify(sc.weeks.slice(8, 11)));
  assert.ok(sc.weeks.some((x) => x.title === 'Plants' || x.sub === 'Plants'));
  assert.ok(page.letterhead);
});

test('a changed book: the teacher sees the topics that are new and gone; the table of contents and notes are kept', async () => {
  const w = await world();
  const b2 = { ...w.bank, topics: [{ id: 't01', chapter: '1', title: 'Plants' }, { id: 't03', chapter: '2', title: 'Air' }], questions: w.bank.questions.map((q) => (q.topic === 't02' ? { ...q, topic: 't03' } : q)),
    toc: [{ chapter: '1', title: 'Plants', page: 3 }, { chapter: '2', title: 'Air', page: 20 }], notes: { t01: 'Plants have roots, stems and leaves. pic:leaf.png', t99: 'ignored' } };
  await putBank(w.env.DB, SOC, 'bank-class-5-science', 'BOOK5', b2, Date.now());
  const d = JSON.parse(w.env.DB.one("SELECT settings FROM kazi_rounds WHERE round = 'topicdiff-bank-class-5-science'").settings);
  assert.deepEqual([d.added, d.gone], [['Air'], ['Water']]);
});

test('the scheme fills a lesson plan: topic and subtopic of the week, the book notes with pictures; staff only; exam week not filled', async () => {
  const w = await world();
  w.rtdb['users/teacher5@example_com'] = { role: 'teacher', schoolId: '' };
  const db = w.env.DB.sqlite;
  db.prepare("INSERT INTO kazi_book_notes (school_id, bank_id, topic_id, body, updated_at) VALUES (?, 'bank-class-5-science', 't01', ?, 1)").run(SOC, JSON.stringify({ subtopics: ['Parts of a plant'], text: 'A plant has roots.', pics: ['pic:p-aa-n001.svg'] }));
  db.prepare("INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES ('abcdefabcdefabcdefabcd01', ?, 'bank-class-5-science', 'p-aa-n001.svg', 'image/svg+xml', ?, 10, 1)").run(SOC, Buffer.from('<svg/>'));
  await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', title: 'Mid-term exams', start: '2027-03-15', end: '2027-03-19' }], confirm: true });
  const fill = (email, q) => call(worker, w, 'GET', `/kazi/scheme/fill?school=${SOC}&${q}`, { email });
  let r = await fill('teacher5@example.com', 'cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.found, true); assert.equal(r.data.topic, 'Plants'); assert.equal(r.data.subtopic, 'Plants');
  assert.equal(r.data.notes.text, 'A plant has roots.'); assert.deepEqual(r.data.notes.subtopics, ['Parts of a plant']);
  assert.match(r.data.notes.pics[0].url, /\/kazi\/notes\/pic\?p=abcdefabcdefabcdefabcd01$/);
  const img = await worker.fetch(new Request('https://w.test/kazi/notes/pic?p=abcdefabcdefabcdefabcd01'), w.env, { waitUntil() {} });
  assert.equal(img.status, 200); assert.equal(await img.text(), '<svg/>');
  db.prepare("INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES ('abcdefabcdefabcdefabcd02', ?, 'bank-class-5-science', 'p-aa-001.svg', 'image/svg+xml', ?, 10, 1)").run(SOC, Buffer.from('<svg/>'));
  assert.equal((await worker.fetch(new Request('https://w.test/kazi/notes/pic?p=abcdefabcdefabcdefabcd02'), w.env, { waitUntil() {} })).status, 404, 'question pictures never here');
  r = await fill('teacher5@example.com', 'cls=Class%205&subject=Science&date=2027-03-16');
  assert.equal(r.data.found, false); assert.equal(r.data.why, 'NOT_TEACHING');
  r = await fill('teacher5@example.com', 'cls=Class%205&subject=English&date=2027-01-13');
  assert.equal(r.data.found, false); assert.equal(r.data.why, 'NO_BOOK');
  r = await fill('stranger@example.com', 'cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.status, 403);
});

test('worker pages: only a teacher of that class and subject (or the academic teacher) gets the fill', async () => {
  const w = await world();
  const get = (q) => worker.fetch(new Request(`https://w.test/kazi/scheme/fill/w?school=${SOC}&${q}`), w.env, { waitUntil() {} }).then((x) => x.json());
  let r = await get('worker=T5&cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.found, true, JSON.stringify(r)); assert.equal(r.topic, 'Plants');
  r = await get('worker=T9&cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.found, true, 'academic teacher');
  r = await get('worker=T5&cls=Class%206&subject=Science&date=2027-01-13');
  assert.equal(r.found, false); assert.equal(r.why, 'NOT_YOURS');
  // A teacher set up only last year still gets it (January, before the new year's setup).
  w.rtdb['years/2026/teachers_config'] = { T7: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Science'] }] } };
  r = await get('worker=T7&cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.found, true, 'last year setup');
  r = await get('worker=NOPE&cls=Class%205&subject=Science&date=2027-01-13');
  assert.equal(r.why, 'NOT_YOURS');
});
