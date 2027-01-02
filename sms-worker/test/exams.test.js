// CATs and exams printed at school: never to a family, both approvals before printing. Made-up teachers, pupils, phones and books only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runKazi } from '../src/kazi.js';
import { putBank } from '../src/books.js';
import { openPaperSigs } from '../src/practice.js';
import { examPaper, pickExam } from '../src/exams.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school'; const ADMIN = 'admin.socrates@example.com'; const at = (iso) => Date.parse(iso + '+03:00');
const bank = (cls, subject, p) => { const topics = []; const questions = [];
  for (let i = 1; i <= 20; i++) { const id = `t${String(i).padStart(2, '0')}`; topics.push({ id, chapter: String(i), title: `${subject} topic ${i}` });
    for (let n = 1; n <= 10; n++) questions.push({ qid: `${p}-${id}-${n}`, topic: id, kind: n > 7 ? 'exam' : 'exercise', text: `${p} ${id} question ${n}: how many is ${i * 100 + n}?`, marks: 1, scheme: 'guide ' + n,
      input: n % 2 ? { type: 'number', answer: i * 100 + n } : { type: 'choice', answer: 'A', options: [{ key: 'A', text: 'yes ' + i + n }, { key: 'B', text: 'no' }] } }); }
  return { className: cls, subject, topics, questions }; };
async function world() {
  const w = await makeWorld(); _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb['years/2027/teachers_config'] = { T5: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Science'] }] }, T3: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['English'] }] } };
  w.rtdb['workers/T5/profile'] = { firstName: 'Asha', phone: '0712 000 005' }; w.rtdb['workers/T3/profile'] = { firstName: 'Rehema', phone: '0712 000 003' };
  w.rtdb['years/2027/schoolCalendar/country'] = { country: 'tanzania', year: 2027, terms: [{ name: 'Term I', opens: '2027-01-11', closes: '2027-06-08' }], confirmedAt: 1 };
  w.rtdb['years/2027/schoolCalendar/entries'] = { a: { type: 'reopening', title: 'Term I opens', startDate: '2027-01-11', endDate: '2027-01-11', active: true }, b: { type: 'school_break', title: 'Break', startDate: '2027-06-09', endDate: '2027-07-04', active: true } };
  w.swala = async (url, init, body) => (url.endsWith('/v1/sender-ids') ? { status: 200, json: { success: true, data: [] } } : { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u' + Math.random(), status: 'queued', units: 1 })) } } });
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-05-10T10:00:00'); w.env.KAZI_TEST_PHONES = '0686000001';
  await putBank(w.env.DB, SOC, 'bank-class-5-science', 'B5', bank('Class 5', 'Science', 'c5'), Date.now()); await putBank(w.env.DB, SOC, 'bank-class-3-english', 'B3', bank('Class 3', 'English', 'c3'), Date.now());
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2027, 'S5', '{}', 1, ?)").run(SOC, JSON.stringify({ name: 'NEEMA', fullName: 'NEEMA TEST', cls: 'Class 5', phones: ['255713000005'] }));
  w.admin = (m, p, b) => call(worker, w, m, p, { email: ADMIN, body: b ? { schoolId: SOC, ...b } : undefined });
  w.pub = async (m, p, b) => { const r = await worker.fetch(new Request('https://w.test' + p, { method: m, headers: { 'CF-Connecting-IP': '10.9.9.8', ...(b ? { 'content-type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined }), w.env, { waitUntil() {} }); return { status: r.status, data: await r.json().catch(() => null) }; };
  return w;
}
const view = async (w) => (await w.admin('GET', `/kazi/exams?school=${SOC}`)).data; const all = (w, sql, ...a) => w.env.DB.sqlite.prepare(sql).all(...a);

test('a surprise exam: only topics taught so far, half from the book\'s own exams; both approve, then it prints with its marking scheme', async () => {
  const w = await world(); const make = { kind: 'exam', date: '2027-05-12', bankIds: ['bank-class-5-science', 'bank-class-3-english'] };
  const m = await w.admin('POST', '/kazi/exams/make', make); assert.equal(m.status, 200, JSON.stringify(m.data)); assert.equal(m.data.made.length, 2); assert.equal(m.data.left, 0);
  assert.equal((await w.admin('POST', '/kazi/exams/make', make)).data.made.length, 0, 'made once'); assert.equal(all(w, 'SELECT * FROM kazi_outbox').length, 0, 'no SMS');
  let p5 = (await view(w)).rounds[0].papers.find((p) => p.cls === 'Class 5'); assert.equal(p5.questions, 45); assert.equal(p5.total, 50);
  const stored = JSON.parse(all(w, 'SELECT paper FROM kazi_papers WHERE id = ?', p5.id)[0].paper); assert.ok(stored.questions.every((q) => Number(q.topic.slice(1)) < 20), 'no topic of the end of the year');
  assert.ok(stored.questions[0].section.startsWith('Section A: Choose')); assert.deepEqual(stored.questions.map((q) => q.n), stored.questions.map((_, i) => i + 1)); assert.equal(new Set(stored.questions.map((q) => q.qid)).size, 45);
  const print = () => w.admin('GET', `/kazi/exams/print?school=${SOC}&paper=${encodeURIComponent(p5.id)}`); assert.equal((await print()).status, 409);
  await w.admin('POST', '/kazi/exams/approve', { paperId: p5.id }); assert.equal((await print()).status, 409, 'the teacher too');
  const s = await w.admin('POST', '/kazi/send', { round: p5.id.split('~')[0], who: 'teachers', confirm: true }); assert.equal(s.data.queued, 2);
  const k = all(w, "SELECT key FROM kazi_links WHERE kind = 'teacher' AND phone = '255712000005'")[0].key; const t = await w.pub('GET', `/kazi/t?k=${k}`); assert.equal(t.data.papers.length, 1); assert.equal(t.data.kindWord, 'Exam');
  await w.pub('POST', '/kazi/t/decide', { k, paperId: p5.id, decision: 'approve' });
  const pr = await print(); assert.equal(pr.status, 200, JSON.stringify(pr.data)); assert.equal(pr.data.questions.length, 45); assert.ok(pr.data.questions.every((q) => q.scheme)); assert.equal(pr.data.scale.to, 100);
  // Changed by the office: both approve again.
  await w.pub('POST', '/kazi/t/edit', { k: pr.data.key, paperId: p5.id, n: 1, op: 'remove' }); assert.equal((await print()).status, 409); p5 = (await view(w)).rounds[0].papers.find((p) => p.cls === 'Class 5'); assert.equal(p5.teacher, 'waiting'); assert.equal(p5.academic, null);
});

test('no path brings an exam to a family, and its questions stay out of practice until the day has passed', async () => {
  const w = await world(); const r = (await w.admin('POST', '/kazi/exams/make', { kind: 'cat', date: '2027-05-12', bankIds: ['bank-class-5-science'] })).data; const id = r.made[0].id;
  await w.admin('POST', '/kazi/exams/approve', { paperId: id }); w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  assert.equal((await w.admin('POST', '/kazi/send', { round: r.round, who: 'parents', confirm: true })).status, 403);
  assert.equal((await w.admin('POST', '/kazi/test', { round: r.round, papers: [id], phone: '0686000001' })).status, 403);
  await w.admin('POST', '/kazi/school-settings', { settings: { auto: { on: true, hour: '16:00' } }, confirm: true }); w.env.KAZI_NOW = at('2027-05-10T16:05:00'); await runKazi(w.env, at('2027-05-10T16:05:00'));
  assert.equal(all(w, 'SELECT released_at FROM kazi_papers')[0].released_at, null, '"send by itself" leaves it'); assert.equal(all(w, "SELECT * FROM kazi_outbox WHERE kind = 'family'").length, 0);
  // Even if a paper were ever marked released, a family link does not show it.
  w.env.DB.sqlite.exec('UPDATE kazi_papers SET released_at = 1');
  w.env.DB.sqlite.prepare("INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, phone, children, is_test, created_at, updated_at, expires_at) VALUES ('Fam12345678901', ?, 'likizo-x', 'family', 'h', '255713000005', ?, 0, 1, 1, ?)").run(SOC, JSON.stringify([{ studentId: 'S5', name: 'Neema', cls: 'Class 5' }]), at('2028-01-01T00:00:00'));
  const f = await w.pub('GET', '/kazi/c?k=Fam12345678901'); assert.equal(f.status, 200); assert.ok(!JSON.stringify(f.data).includes(id)); assert.ok(!(await w.admin('GET', `/kazi/admin?school=${SOC}`)).data.rounds.some((x) => x.round === r.round)); assert.ok(!(await w.admin('GET', `/kazi/new?school=${SOC}`)).data.papers.some((x) => x.id === id));
  assert.ok((await openPaperSigs(w.env.DB, SOC, at('2027-05-12T20:00:00'))).length > 0, 'hidden on the day'); assert.equal((await openPaperSigs(w.env.DB, SOC, at('2027-05-13T00:01:00'))).length, 0, 'open after it');
});

test('by itself: OFF by default; ON: made before a calendar exam day, teachers asked once; a past day and bad settings are refused', async () => {
  const w = await world(); await w.admin('POST', '/kazi/calendar', { year: 2027, confirm: true, events: [{ kind: 'exam', title: 'Mid-term exam', start: '2027-05-17', end: '2027-05-18' }] });
  const run = async (iso) => { w.env.KAZI_NOW = at(iso); await runKazi(w.env, at(iso)); }; const n = () => all(w, "SELECT COUNT(*) AS n FROM kazi_papers WHERE round = 'exam-20270517'")[0].n;
  assert.equal((await view(w)).coming[0].date, '2027-05-17'); await run('2027-05-13T09:10:00'); assert.equal(n(), 0);
  assert.equal((await w.admin('POST', '/kazi/school-settings', { settings: { exams: { on: true } } })).status, 400, 'needs confirm'); assert.equal((await w.admin('POST', '/kazi/school-settings', { settings: { exams: { askDays: 1, readyDays: 2 } } })).status, 400);
  assert.equal((await w.admin('POST', '/kazi/school-settings', { settings: { exams: { on: true } }, confirm: true })).status, 200);
  await run('2027-05-11T09:10:00'); assert.equal(n(), 0, '6 days before: not yet'); await run('2027-05-12T09:10:00'); assert.equal(n(), 2); await run('2027-05-12T09:20:00'); await run('2027-05-12T09:30:00');
  assert.deepEqual(all(w, "SELECT msisdn FROM kazi_outbox WHERE kind = 'teacher' ORDER BY msisdn").map((x) => x.msisdn), ['255712000003', '255712000005']); assert.equal(n(), 2);
  w.env.KAZI_NOW = at('2027-05-16T09:00:00'); assert.equal((await view(w)).rounds[0].late, true); assert.equal((await w.admin('POST', '/kazi/exams/make', { kind: 'exam', date: '2027-05-01' })).status, 400);
});

test('pickExam: the book\'s own exams first, never a question twice; Swahili books get Swahili sections', () => {
  const rows = bank('Class 5', 'Science', 'x').questions.slice(0, 40).map((q, i) => ({ qid: q.qid, n: i, topic: q.topic, kind: q.kind, q })); const p = pickExam(rows, 12, 's'); assert.equal(p.length, 12); assert.ok(p.filter((r) => r.kind === 'exam').length >= 6); assert.equal(new Set(p.map((r) => r.qid)).size, 12);
  assert.ok(examPaper({ cls: 'Class 1', subject: 'Kusoma', language: 'sw', id: 'b' }, p, {}).questions[0].section.startsWith('Sehemu A: Chagua'));
});
