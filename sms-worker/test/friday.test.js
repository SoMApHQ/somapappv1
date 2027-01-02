// Weekend homework by itself (master list item 7). Made-up teachers, pupils, phones and books only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { runKazi } from '../src/kazi.js';
import { putBank } from '../src/books.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');
const TERMS = [{ name: 'Term I', opens: '2027-01-11', breakCloses: '2027-03-25', breakOpens: '2027-04-05', closes: '2027-06-08' }];
const Q = (p, n, topic) => ({ qid: `${p}-${topic}-${n}`, topic, text: `${p} ${topic}: add ${n} + ${n}`, marks: 1, input: { type: 'number', answer: n * 2 }, scheme: String(n * 2) });
const BANK = (cls, subject, p) => {
  const topics = []; const questions = [];
  for (let i = 1; i <= 20; i++) { const id = `t${String(i).padStart(2, '0')}`; topics.push({ id, chapter: String(i), title: `${subject} topic ${i}` }); for (let n = 1; n <= 3; n++) questions.push(Q(p, n, id)); }
  return { className: cls, subject, topics, questions };
};

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb['years/2027/teachers_config'] = {
    T5: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Science'] }] },
    T3: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['English'] }] },
  };
  w.rtdb['workers/T5/profile'] = { firstName: 'Asha', phone: '0712 000 005' };
  w.rtdb['workers/T3/profile'] = { firstName: 'Rehema', phone: '0712 000 003' };
  w.rtdb['years/2027/schoolCalendar/country'] = { country: 'tanzania', year: 2027, terms: TERMS, confirmedAt: 1 };
  w.rtdb['years/2027/schoolCalendar/entries'] = {
    'country-2027-t1-open': { type: 'reopening', title: 'Term I opens', startDate: '2027-01-11', endDate: '2027-01-11', active: true },
    'country-2027-t1-break': { type: 'school_break', title: 'Term I short break', startDate: '2027-03-26', endDate: '2027-04-04', active: true },
  };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-05-12T10:00:00');
  await putBank(w.env.DB, SOC, 'bank-class-5-science', 'BOOK5', BANK('Class 5', 'Science', 'c5'), Date.now());
  await putBank(w.env.DB, SOC, 'bank-class-3-english', 'BOOK3', BANK('Class 3', 'English', 'c3'), Date.now());
  const now = Date.now();
  const snap = (id, name, cls, phone) => w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2027, ?, '{}', ?, ?)")
    .run(SOC, id, now, JSON.stringify({ name, fullName: name, cls, phones: [phone] }));
  snap('S5', 'NEEMA TEST', 'Class 5', '255713000005');
  snap('S3', 'AMANI TEST', 'Class 3', '255713000005'); // the same family: one SMS
  snap('S9', 'BARAKA TEST', 'Class 5', '255713000009');
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
async function pub(w, method, path, body) {
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.7', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const run = async (w, iso) => { w.env.KAZI_NOW = at(iso); return runKazi(w.env, at(iso)); };
const papers = (w) => w.env.DB.sqlite.prepare("SELECT id, cls, status, no_answer, released_at, paper FROM kazi_papers WHERE round = 'weekend-20270514' ORDER BY cls").all();
const sms = (w, kind) => w.env.DB.sqlite.prepare('SELECT msisdn, text FROM kazi_outbox WHERE kind = ? ORDER BY msisdn').all(kind);

test('weekend homework by itself: OFF by default; on its day the teachers are asked; No gives three other topics; no reply: second SMS then the first choice goes; one SMS per family, never twice', async () => {
  const w = await world();
  let r = await admin(w, 'GET', `/kazi/admin?school=${SOC}`);
  assert.equal(r.data.school.friday.on, false, 'OFF by default');
  assert.deepEqual([r.data.school.friday.day, r.data.school.friday.hour, r.data.school.friday.askHour], [5, '15:00', '09:00']);
  await run(w, '2027-05-14T09:30:00');
  assert.equal(papers(w).length, 0, 'OFF: nothing made');
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { friday: { on: true } } });
  assert.equal(r.status, 400, 'turning it on needs confirm');
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { friday: { on: true, askHour: '16:00' } }, confirm: true });
  assert.equal(r.status, 400, 'teachers are asked before the family hour');
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { friday: { on: true } }, confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.school.friday.on, true);
  await run(w, '2027-05-13T09:30:00');
  assert.equal(papers(w).length, 0, 'not on Thursday');
  await run(w, '2027-05-14T08:30:00');
  assert.equal(sms(w, 'teacher').length, 0, 'before the ask hour nobody is asked (the drafts may already be prepared)');
  // Friday 09:30: one draft per class and subject with a book, from this week's topic; three topics taught before it.
  await run(w, '2027-05-14T09:30:00');
  let ps = papers(w);
  assert.equal(ps.length, 2);
  const f5 = JSON.parse(ps.find((p) => p.cls === 'Class 5').paper).friday;
  const num = (x) => Number(x.slice(1));
  assert.ok(num(f5.first) >= 4, f5.first); assert.equal(f5.first, f5.thisWeek);
  assert.equal(f5.choices.length, 3); assert.ok(f5.choices.every((c, i) => num(c) < num(f5.first) && (i === 0 || num(c) < num(f5.choices[i - 1]))), JSON.stringify(f5));
  assert.ok(ps.every((p) => p.status === 'waiting'));
  assert.deepEqual(sms(w, 'teacher').map((x) => x.msisdn), ['255712000003', '255712000005']);
  assert.equal(sms(w, 'family').length, 0, 'no family before the hour');
  await run(w, '2027-05-14T10:00:00');
  assert.equal(papers(w).length, 2, 'made once');
  // Asha says No and chooses topic 2 (typed): the paper is made again from it and approved.
  const k5 = w.env.DB.one("SELECT key FROM kazi_links WHERE kind = 'teacher' AND phone = '255712000005'").key;
  r = await pub(w, 'GET', `/kazi/t?k=${k5}`);
  const p5 = r.data.papers[0];
  assert.equal(p5.friday.first.id, f5.first); assert.equal(p5.friday.choices.length, 3); assert.equal(p5.friday.all.length, 20);
  r = await pub(w, 'POST', '/kazi/t/decide', { k: k5, paperId: p5.id, decision: 'other', topic: 't02' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  ps = papers(w);
  const c5 = ps.find((p) => p.cls === 'Class 5');
  assert.equal(c5.status, 'approved');
  assert.ok(JSON.parse(c5.paper).questions.every((q) => q.topic === 't02'));
  // Rehema never answers: the second SMS half way (12:00 + ), then at 15:00 the first choice goes.
  await run(w, '2027-05-14T12:40:00');
  assert.deepEqual(sms(w, 'reminder').map((x) => x.msisdn), ['255712000003']);
  await run(w, '2027-05-14T15:05:00');
  ps = papers(w);
  assert.ok(ps.every((p) => p.released_at), JSON.stringify(ps.map((p) => [p.cls, p.status, p.no_answer])));
  assert.equal(ps.find((p) => p.cls === 'Class 3').no_answer, 1);
  assert.deepEqual(sms(w, 'family').map((x) => x.msisdn), ['255713000005', '255713000009'], 'one SMS per family');
  await run(w, '2027-05-14T15:30:00');
  assert.equal(sms(w, 'family').length, 2, 'never twice');
  // A teacher cannot change the topic after it reached families.
  r = await pub(w, 'POST', '/kazi/t/decide', { k: k5, paperId: p5.id, decision: 'other', topic: 't03' });
  assert.equal(r.status, 409);
});

test('show me: one book from contents to weekend homework; the test sends only to the test number, as test copies', async () => {
  const w = await world();
  w.env.KAZI_TEST_PHONES = '0686000001';
  w.env.DB.sqlite.prepare("INSERT INTO kazi_book_notes (school_id, bank_id, topic_id, body, updated_at) VALUES (?, 'bank-class-5-science', '_toc', ?, 1)").run(SOC, JSON.stringify([{ chapter: '1', title: 'Science topic 1', page: 3, level: 1 }]));
  let r = await admin(w, 'GET', `/kazi/show?school=${SOC}&bank=bank-class-5-science&date=2027-05-12`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.toc.length, 1); assert.equal(r.data.bank.topics, 20);
  assert.ok(r.data.scheme.weeks.some((x) => x.now && x.topic));
  assert.equal(r.data.fill.found, true);
  assert.equal(r.data.friday.day, '2027-05-14'); assert.equal(r.data.friday.choices.length, 3);
  assert.equal(r.data.testPhone.endsWith('001'), true);
  r = await admin(w, 'POST', '/kazi/show/test', { bankIds: ['bank-class-5-science', 'bank-class-3-english'], date: '2027-05-12' });
  assert.equal(r.status, 400, 'needs confirm');
  r = await admin(w, 'POST', '/kazi/show/test', { bankIds: ['bank-class-5-science', 'bank-class-3-english'], date: '2027-05-12', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.papers.length, 2);
  const out = w.env.DB.sqlite.prepare("SELECT msisdn, kind FROM kazi_outbox WHERE round = ?").all(r.data.round);
  assert.deepEqual([...new Set(out.map((x) => x.msisdn))], ['255686000001'], 'only the test number');
  assert.ok(w.env.DB.sqlite.prepare('SELECT source_id FROM kazi_papers WHERE round = ?').all(r.data.round).every((p) => p.source_id === 'onyesho'), 'test copies');
  // The teacher link shows the weekend choices; No + another topic works on the test copy.
  const k = r.data.teacherUrl.split('k=')[1];
  let t = await pub(w, 'GET', `/kazi/t?k=${k}`);
  assert.equal(t.data.papers.length, 2); assert.ok(t.data.papers[0].friday.choices.length >= 1);
  const p0 = t.data.papers.find((p) => p.cls === 'Class 5');
  t = await pub(w, 'POST', '/kazi/t/decide', { k, paperId: p0.id, decision: 'other', topic: p0.friday.choices[0].id });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  // Nothing reached a real family or teacher.
  assert.equal(w.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM kazi_outbox WHERE msisdn != '255686000001'").get().n, 0);
});

test('many books: a few in each run, asked once when all are there; a run that stops half way is carried on and nobody is asked twice', async () => {
  const w = await world();
  for (const s of ['Mathematics', 'History', 'Geography', 'Civics']) await putBank(w.env.DB, SOC, `bank-class-5-${s.toLowerCase()}`, 'B' + s, BANK('Class 5', s, s), Date.now());
  await admin(w, 'POST', '/kazi/school-settings', { settings: { friday: { on: true } }, confirm: true });
  await run(w, '2027-05-14T06:50:00'); assert.equal(papers(w).length, 0, 'not before the preparing time');
  await run(w, '2027-05-14T07:00:00'); assert.equal(papers(w).length, 4);
  // The next run stops while it writes: nothing of it stays.
  const real = w.env.DB.batch; w.env.DB.batch = async () => { throw new Error('stopped'); };
  await run(w, '2027-05-14T07:10:00'); w.env.DB.batch = real; assert.equal(papers(w).length, 4);
  await run(w, '2027-05-14T07:20:00'); await run(w, '2027-05-14T07:30:00'); assert.equal(papers(w).length, 6); assert.equal(sms(w, 'teacher').length, 0);
  // The asking stops half way, then goes in the next run, once.
  w.env.DB.batch = async () => { throw new Error('stopped'); }; await run(w, '2027-05-14T09:00:00'); w.env.DB.batch = real; assert.equal(sms(w, 'teacher').length, 0);
  await run(w, '2027-05-14T09:10:00'); const n = sms(w, 'teacher').length; assert.ok(n >= 1); await run(w, '2027-05-14T09:20:00'); assert.equal(sms(w, 'teacher').length, n, 'never twice');
  assert.equal(new Set(sms(w, 'teacher').map((x) => x.msisdn)).size, n);
});
