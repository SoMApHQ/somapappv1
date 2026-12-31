// Kazi ya likizo: teacher link, family link, marking by the Worker, SMS never twice. Invented questions only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { parentText, teacherText, canonClass, subjectKey, runKazi } from '../src/kazi.js';
import { call, makeWorld } from './helpers.js';
import smsCore from '../../shared/sms_core.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const ROUND = 'likizo-2026';
const EAT = 3 * 3600 * 1000;
const at = (iso) => Date.parse(iso + '+03:00');
const HOUR = 3600 * 1000;

const PAPER = (cls, subject, extra = {}) => ({
  title: `${cls} ${subject} (jaribio)`, language: 'en', questions: [
    { n: 1, section: 'Addition', text: 'Add 2 + 3', marks: 2, input: { type: 'number', answer: 5 }, scheme: '5', source: 'invented' },
    { n: 2, section: 'Shapes', text: 'Which has 3 sides?', marks: 2, input: { type: 'choice', options: [{ key: 'A', text: 'square' }, { key: 'B', text: 'triangle' }], answer: 'B' }, scheme: 'B', source: 'invented' },
    { n: 3, section: 'Words', text: 'Write 12 in words', marks: 2, input: { type: 'text', accept: ['twelve'] }, scheme: 'twelve', source: 'invented' },
    { n: 4, section: 'Fractions', text: 'Half of a cake', marks: 2, input: { type: 'fraction', accept: ['1/2'] }, scheme: '1/2', source: 'invented' },
    { n: 5, section: 'Place value', text: 'Tens and ones of 47', marks: 2, input: { type: 'parts', parts: [{ type: 'number', label: 'tens', answer: 4 }, { type: 'number', label: 'ones', answer: 7 }] }, scheme: '4, 7', source: 'invented' },
  ], ...extra,
});
const RIGHT = { 1: '5', 2: 'B', 3: 'Twelve', 4: '2/4', 5: ['4', '7'] };

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2026/teachers_config'] = {
    T1: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['Math', 'English'] }] },
    T2: { active: true, classSubjectMappings: [{ class: 'Class 6', subjects: ['Mathematics'] }, { class: '3B', subjects: ['Math'] }] },
    T3: { active: false, classSubjectMappings: [{ class: 'Class 4', subjects: ['Science'] }] },
  };
  w.rtdb['workers/T1/profile'] = { firstName: 'Rehema', phone: '0712 000 001' };
  w.rtdb['workers/T2/profile'] = { firstName: 'Juma', phone: '0712 000 002' };
  w.rtdb['workers/T3/profile'] = { firstName: 'Old', phone: '0712 000 003' };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: HQ, body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  const r = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  w.env.KAZI_NOW = at('2026-12-30T10:00:00');
  w.env.KAZI_TEST_PHONES = '0686000111';
  const now = Date.now();
  const ins = (id, cls, subject, key) => w.env.DB.sqlite.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?, ?, ?, 'likizo', 2026, ?, ?, ?, ?, 'en', ?, ?, 'draft', '[]', ?, ?)`).run(SOC, id, ROUND, cls, subject, key, `${cls} ${subject}`, JSON.stringify(PAPER(cls, subject)), JSON.stringify(PAPER(cls, subject)), now, now);
  ins('p-c3-math', 'Class 3', 'Mathematics', 'math');
  ins('p-c6-math', 'Class 6', 'Mathematics', 'math');
  ins('p-c4-sci', 'Class 4', 'Science', 'science');
  const snap = (id, name, cls, phones) => w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, ?, '{}', ?, ?)")
    .run(SOC, id, now, JSON.stringify({ name, fullName: name, cls, phones }));
  snap('S1', 'AMANI TEST ONE', 'Class 3', ['255713000001']);
  snap('S2', 'NEEMA TEST TWO', 'Class 6', ['255713000001']); // same family as S1
  snap('S3', 'BARAKA TEST', '3B', ['255713000003']); // stream -> Class 3
  snap('S4', 'ZAWADI TEST', 'Class 4', ['255713000004']);
  return w;
}
async function pub(w, method, path, body, ip = '10.9.9.9') {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': ip, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null, headers: res.headers };
}
const admin = async (w, method, path, body) => {
  const r = await call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, round: ROUND, ...body } : undefined });
  return r;
};
async function pumpAll(w) { for (let i = 0; i < 10; i++) { const r = await admin(w, 'POST', '/kazi/pump', {}); assert.equal(r.status, 200, JSON.stringify(r.data)); if (!r.data.left) return; } }
const linkOf = (w, kind, phone) => w.env.DB.one('SELECT key FROM kazi_links WHERE kind = ? AND phone = ? AND is_test = 0', kind, phone)?.key;

test('names: classes, streams and subjects become one key', () => {
  assert.equal(canonClass('3B'), 'Class 3');
  assert.equal(canonClass('2 B'), 'Class 2');
  assert.equal(canonClass('Standard Five'), 'Class 5');
  assert.equal(canonClass('Pre-Unit'), 'Pre Unit Class');
  assert.equal(canonClass('Pre Unit Class'), 'Pre Unit Class');
  assert.equal(subjectKey('Math'), subjectKey('Mathematics'));
  assert.equal(subjectKey('Science and Technology'), 'science');
  assert.equal(subjectKey('Arithmetic'), 'arithmetic');
});

test('SMS texts: the director\'s words, one part each, plural for two children', () => {
  const k = 'A'.repeat(14);
  const t = teacherText(SOC, 'Rehema', k, false);
  assert.match(t, /Mwalimu Rehema, kagua kazi za likizo za wanafunzi wako na majibu, kisha uidhinishe: somapv2i\.com\/kazi\/t\/\?k=A{14}$/);
  assert.equal(smsCore.countSmsParts(t).parts, 1);
  const p1 = parentText(SOC, [{ name: 'Amani' }], k);
  assert.match(p1, /Kazi ya likizo ya Amani iko hapa\. Afanye mwenyewe, atapata alama papo hapo: somapv2i\.com\/kazi\/\?k=A{14}$/);
  const p2 = parentText(SOC, [{ name: 'Amani' }, { name: 'Neema' }], k);
  assert.match(p2, /ya watoto wako/);
  for (const x of [p1, p2, teacherText(SOC, 'Bartholomayo', k, true), parentText(SOC, [{ name: 'Christopherson' }], k)]) assert.equal(smsCore.countSmsParts(x).parts, 1, x);
});

test('only the school admin or HQ sees the card; teachers per class+subject, none or two flagged', async () => {
  const w = await world();
  const no = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: 'someone@example.com' });
  assert.notEqual(no.status, 200);
  const r = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const by = Object.fromEntries(r.data.papers.map((p) => [p.id, p]));
  assert.deepEqual(by['p-c3-math'].teachers.map((t) => t.name), ['Rehema', 'Juma']);
  assert.equal(by['p-c3-math'].twoTeachers, true);
  assert.equal(by['p-c6-math'].teachers.length, 1);
  assert.equal(by['p-c4-sci'].noTeacher, true, 'an inactive teacher does not count');
  assert.equal(by['p-c3-math'].pupils, 2, 'stream 3B counts in Class 3');
  assert.equal(r.data.families.total, 3);
  assert.equal(r.data.teachersToSendNow, 2);
  assert.equal(JSON.stringify(r.data).includes('0712000001'), false, 'phones are masked');
});

test('full flow: teachers once, approve, parents once, child marked by the Worker, no answer leaks', async () => {
  const w = await world();
  let r = await admin(w, 'POST', '/kazi/send', { who: 'teachers' });
  assert.equal(r.status, 400, 'confirm is required');
  r = await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 2);
  await pumpAll(w);
  assert.equal(w.sent.length, 2);
  r = await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  assert.equal(r.data.queued, 0, 'a second press reaches nobody: no new papers');
  await pumpAll(w);
  assert.equal(w.sent.length, 2);

  // Parents button: Class 4 has no teacher -> released by the press; Class 3/6 wait for approval.
  const tk = linkOf(w, 'teacher', '255712000002');
  let t = await pub(w, 'GET', `/kazi/t?k=${tk}`);
  assert.equal(t.status, 200);
  assert.equal(t.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.deepEqual(t.data.papers.map((p) => p.id).sort(), ['p-c3-math', 'p-c6-math']);
  assert.equal(t.data.papers[0].questions[0].input.answer, 5, 'the teacher sees answers');
  t = await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c6-math', decision: 'return' });
  assert.equal(t.status, 400, 'a reason is required');
  t = await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c6-math', decision: 'approve' });
  assert.equal(t.status, 200);
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 2, 'family of S1+S2 (Class 6) and of S4 (Class 4, no teacher)');
  await pumpAll(w);
  const famSms = w.sent.filter((m) => /kazi\/\?k=/.test(m.text));
  assert.equal(famSms.length, 2);
  assert.match(famSms.find((m) => String(m.to).endsWith('000001')).text, /watoto wako/);
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 0, 'never twice');

  // Class 3 approved later: the new family (S3) gets its first SMS, and S1's family gets ONE more SMS naming only the Class 3 child.
  const tk1 = linkOf(w, 'teacher', '255712000001');
  await pub(w, 'POST', '/kazi/t/decide', { k: tk1, paperId: 'p-c3-math', decision: 'approve' });
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 2); assert.equal(r.data.more, 1);
  await pumpAll(w);
  const fam2 = w.sent.filter((m) => /kazi\/\?k=/.test(m.text));
  assert.equal(fam2.length, 4);
  const again = fam2.filter((m) => String(m.to).endsWith('000001'));
  assert.equal(again.length, 2);
  assert.match(again[1].text, /sasa iko tayari/);
  assert.equal(again[1].text.split('k=')[1], again[0].text.split('k=')[1], 'the same link');
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 0, 'each class is told once');

  // The family page: two children, their own class papers, nothing that marks.
  const fk = linkOf(w, 'family', '255713000001');
  const f = await pub(w, 'GET', `/kazi/c?k=${fk}`);
  assert.equal(f.status, 200);
  assert.deepEqual(f.data.children.map((c) => [c.name, c.cls, c.papers.map((p) => p.id)]), [['Amani', 'Class 3', ['p-c3-math']], ['Neema', 'Class 6', ['p-c6-math']]]);
  const raw = JSON.stringify(f.data);
  for (const leak of ['"answer"', '"accept"', '"scheme"', '"source"', 'twelve', '255713']) assert.equal(raw.includes(leak), false, `leak: ${leak}`);

  // All right -> full marks; the second press gives the same result and changes nothing.
  let s = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: RIGHT });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.result.score, 10);
  assert.equal(s.data.result.total, 10);
  assert.match(s.data.result.sentence, /Excellent/);
  assert.equal(s.data.result.items[0].answer, undefined, 'answers hidden until the round closes');
  s = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: {} });
  assert.equal(s.data.already, true);
  assert.equal(s.data.result.score, 10, 'final once sent');
  // None right -> 0, and what to practise.
  s = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S2', paperId: 'p-c6-math', answers: { 1: '6', 2: 'A', 4: '1/3', 5: ['1', '1'] } });
  assert.equal(s.data.result.score, 0);
  assert.ok(s.data.result.practise.length >= 3);

  // Teacher sees results; a new accepted answer re-marks.
  t = await pub(w, 'GET', `/kazi/t?k=${tk}`);
  const c6 = t.data.papers.find((p) => p.id === 'p-c6-math');
  assert.equal(c6.results.finished, 1);
  assert.equal(c6.results.average, 0);
  assert.ok(c6.results.hardest.length > 0);
});

test('keys refused: none, wrong, another family\'s child, unreleased paper, closed, stopped; wrong keys are limited', async () => {
  const w = await world();
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true }); // Class 4 (no teacher) released
  const fk = linkOf(w, 'family', '255713000004');
  const other = linkOf(w, 'family', '255713000001');
  assert.equal((await pub(w, 'GET', '/kazi/c')).status, 404);
  assert.equal((await pub(w, 'GET', '/kazi/c?k=AAAAAAAAAAAAAA')).status, 404);
  assert.equal((await pub(w, 'GET', `/kazi/t?k=${fk}`)).status, 404, 'a family key is not a teacher key');
  let r = await pub(w, 'POST', '/kazi/c/send', { k: other, studentId: 'S4', paperId: 'p-c4-sci', answers: RIGHT });
  assert.equal(r.status, 404, 'another family\'s child');
  r = await pub(w, 'POST', '/kazi/c/send', { k: other, studentId: 'S1', paperId: 'p-c3-math', answers: RIGHT });
  assert.equal(r.status, 404, 'Class 3 not approved yet');
  await admin(w, 'POST', '/kazi/settings', { settings: { stopped: true } });
  r = await pub(w, 'POST', '/kazi/c/save', { k: fk, studentId: 'S4', paperId: 'p-c4-sci', answers: { 1: '5' } });
  assert.equal(r.status, 409);
  await admin(w, 'POST', '/kazi/settings', { settings: { stopped: false, opensAt: w.env.KAZI_NOW - 1000, closesAt: w.env.KAZI_NOW - 10 } });
  r = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S4', paperId: 'p-c4-sci', answers: RIGHT });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'CLOSED');
  let last;
  for (let i = 0; i < 40; i++) { last = await pub(w, 'GET', `/kazi/c?k=BBBBBBBBBBBB${String(i).padStart(2, '0')}`, null, '10.1.1.1'); if (last.status === 429) break; }
  assert.equal(last.status, 429, 'too many wrong keys');
});

test('network loss and reopening: the draft is kept on the server; two children on one phone stay apart', async () => {
  const w = await world();
  const tk = (await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true }), linkOf(w, 'teacher', '255712000002'));
  await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c3-math', decision: 'approve' });
  await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c6-math', decision: 'approve' });
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const fk = linkOf(w, 'family', '255713000001');
  await pub(w, 'POST', '/kazi/c/save', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: { 1: '5', 2: 'B', 99: 'x' } });
  await pub(w, 'POST', '/kazi/c/save', { k: fk, studentId: 'S2', paperId: 'p-c6-math', answers: { 1: '4' } });
  const f = await pub(w, 'GET', `/kazi/c?k=${fk}`);
  assert.deepEqual(f.data.children[0].papers[0].draft, { 1: '5', 2: 'B' });
  assert.deepEqual(f.data.children[1].papers[0].draft, { 1: '4' });
  // Two presses at once: one final attempt.
  const [a, b] = await Promise.all([
    pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: RIGHT }),
    pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: {} }),
  ]);
  assert.equal(a.data.result.score, b.data.result.score);
  assert.equal(w.env.DB.rows("SELECT * FROM kazi_attempts WHERE student_id = 'S1'").length, 1);
  // A save after sending changes nothing.
  await pub(w, 'POST', '/kazi/c/save', { k: fk, studentId: 'S1', paperId: 'p-c3-math', answers: { 1: '0' } });
  assert.equal(w.env.DB.one("SELECT score FROM kazi_attempts WHERE student_id = 'S1'").score, a.data.result.score);
});

test('teacher edits: accept another answer re-marks; written answers wait for the teacher; remove keeps a paper non-empty', async () => {
  const w = await world();
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  const tk = linkOf(w, 'teacher', '255712000002');
  await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c6-math', decision: 'approve' });
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const fk = linkOf(w, 'family', '255713000001');
  await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S2', paperId: 'p-c6-math', answers: { ...RIGHT, 3: 'twelf' } });
  let t = await pub(w, 'GET', `/kazi/t?k=${tk}`);
  let c6 = t.data.papers.find((p) => p.id === 'p-c6-math');
  assert.deepEqual(c6.results.waiting.map((x) => [x.studentId, x.n, x.given]), [['S2', 3, 'twelf']]);
  t = await pub(w, 'POST', '/kazi/t/edit', { k: tk, paperId: 'p-c6-math', op: 'accept', n: 3, value: 'twelf' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  c6 = t.data.papers.find((p) => p.id === 'p-c6-math');
  assert.equal(c6.results.children[0].score, 10, 're-marked');
  t = await pub(w, 'POST', '/kazi/t/edit', { k: tk, paperId: 'p-c6-math', op: 'answer', n: 1, value: 'abc' });
  assert.equal(t.status, 400);
  t = await pub(w, 'POST', '/kazi/t/edit', { k: tk, paperId: 'p-c6-math', op: 'remove', n: 2 });
  c6 = t.data.papers.find((p) => p.id === 'p-c6-math');
  assert.equal(c6.totalMarks, 8);
  assert.equal(c6.results.children[0].score, 8);
  const tOther = linkOf(w, 'teacher', '255712000001');
  t = await pub(w, 'POST', '/kazi/t/edit', { k: tOther, paperId: 'p-c6-math', op: 'remove', n: 1 });
  assert.equal(t.status, 404, 'not this teacher\'s paper');
});

test('second SMS after the set hours, never at night; still no answer -> released by the parents press', async () => {
  const w = await world();
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  await pumpAll(w);
  const before = w.sent.length;
  let r = await runKazi(w.env, w.env.KAZI_NOW + HOUR);
  assert.equal(r.reminders, 0, 'too early');
  r = await runKazi(w.env, at('2026-12-30T22:00:00'));
  assert.equal(r.reminders, 0, 'never at night');
  assert.equal(w.sent.length, before);
  r = await runKazi(w.env, at('2026-12-31T08:00:00'));
  assert.equal(r.reminders, 2, 'one per paper waiting');
  const rem = w.sent.slice(before);
  assert.equal(rem.length, 2, 'one SMS per teacher, not per paper');
  assert.ok(rem.every((m) => /Kumbusho/.test(m.text)));
  r = await runKazi(w.env, at('2026-12-31T10:30:00'));
  assert.equal(r.noAnswer, 2);
  assert.equal(w.sent.length, before + 2, 'no third SMS');
  const send = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(send.data.released, 3);
});

test('full test: only a test phone; copies go to that phone; approval opens the test family at once', async () => {
  const w = await world();
  let r = await admin(w, 'POST', '/kazi/test', { papers: ['p-c3-math', 'p-c6-math'], phone: '0713000001' });
  assert.equal(r.status, 403);
  r = await admin(w, 'POST', '/kazi/test', { papers: ['p-c3-math', 'p-c6-math'], phone: '0686000111' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(w.sent.length, 2);
  assert.ok(w.sent.every((m) => String(m.to).endsWith('686000111')));
  let f = await pub(w, 'GET', `/kazi/c?k=${r.data.familyKey}`);
  assert.equal(f.data.children.every((c) => c.papers.length === 0), true, 'waits for the teacher');
  await pub(w, 'POST', '/kazi/t/decide', { k: r.data.teacherKey, paperId: 'p-c3-math~jaribio', decision: 'approve' });
  f = await pub(w, 'GET', `/kazi/c?k=${r.data.familyKey}`);
  assert.deepEqual(f.data.children.map((c) => c.papers.length), [1, 0]);
  const real = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  assert.equal(real.data.papers.find((p) => p.id === 'p-c3-math').status, 'draft', 'the real paper is untouched');
});

test('a list typed without spaces is still marked as a list', async () => {
  const w = await world();
  const p = JSON.parse(w.env.DB.one("SELECT paper FROM kazi_papers WHERE id = 'p-c4-sci'").paper);
  p.questions.push({ n: 6, section: 'Expanded', text: 'Write 3470 in expanded form', marks: 2, input: { type: 'list', answer: [3000, 400, 70] }, scheme: '3000, 400, 70', source: 'invented' });
  w.env.DB.sqlite.prepare("UPDATE kazi_papers SET paper = ? WHERE id = 'p-c4-sci'").run(JSON.stringify(p));
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const fk = linkOf(w, 'family', '255713000004');
  const s = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S4', paperId: 'p-c4-sci', answers: { ...RIGHT, 6: '3000,400,70' } });
  assert.equal(s.data.result.score, 12);
});

test('the card opens the newest round when none is named', async () => {
  const w = await world();
  const r = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}`, { email: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.round, ROUND);
  assert.deepEqual(r.data.rounds.map((x) => x.round), [ROUND]);
});

test('teachers: profile under the year when workers/<id>/profile is missing; stream subjects count for the class', async () => {
  const w = await world();
  w.rtdb['years/2026/teachers_config'].T4 = { classSubjectMappings: [{ class: 'Class 4', subjects: [], streams: [{ streamKey: '4b', subjects: ['Science'] }] }] };
  w.rtdb['years/2026/workers/T4/profile'] = { firstName: 'Upendo', phone: '0712 000 004' };
  const r = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  const c4 = r.data.papers.find((p) => p.id === 'p-c4-sci');
  assert.deepEqual(c4.teachers.map((t) => t.name), ['Upendo']);
  assert.ok(c4.teachers[0].phone.endsWith('004'));
});

test('step 2: learn under wrong or empty answers only, Class 4-7 shown x 2 out of 100, minus button, not ready yet, resume position, history by student', async () => {
  const w = await world();
  const set = (id, fn) => { const p = JSON.parse(w.env.DB.one('SELECT paper FROM kazi_papers WHERE id = ?', id).paper); fn(p); w.env.DB.sqlite.prepare('UPDATE kazi_papers SET paper = ? WHERE id = ?').run(JSON.stringify(p), id); };
  set('p-c6-math', (p) => { p.scaleTo = 20; p.questions.forEach((q) => { q.learn = 'Look at the method for question ' + q.n + '.'; }); });
  set('p-c3-math', (p) => { p.scaleTo = 20; p.questions[0].input.answer = -5; p.questions[0].scheme = '-5'; });
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  const tk = linkOf(w, 'teacher', '255712000002');
  await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c6-math', decision: 'approve' });
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const fk = linkOf(w, 'family', '255713000001');
  let f = await pub(w, 'GET', `/kazi/c?k=${fk}`);
  const [amani, neema] = f.data.children;
  assert.equal(amani.notReady, true, 'Class 3 still with its teacher: shown as not ready');
  assert.equal(neema.notReady, false);
  assert.equal(neema.papers[0].minus, true, 'Class 6: minus button on every number question');
  assert.deepEqual(neema.papers[0].scale, { factor: 2, to: 20 });
  assert.equal(JSON.stringify(f.data).includes('Look at the method'), false, 'learn is never sent before the child sends');
  // resume: answers and the question the child is on
  await pub(w, 'POST', '/kazi/c/save', { k: fk, studentId: 'S2', paperId: 'p-c6-math', answers: { 1: '5' }, pos: 3 });
  f = await pub(w, 'GET', `/kazi/c?k=${fk}`);
  assert.equal(f.data.children[1].papers[0].draftPos, 3);
  const s = await pub(w, 'POST', '/kazi/c/send', { k: fk, studentId: 'S2', paperId: 'p-c6-math', answers: { 1: '5', 2: 'A' } });
  const it = Object.fromEntries(s.data.result.items.map((i) => [i.n, i]));
  assert.equal(it[1].learn, undefined, 'no comment under a right answer');
  assert.match(it[2].learn, /question 2/, 'comment under a wrong answer');
  assert.match(it[4].learn, /question 4/, 'comment under an empty answer');
  assert.equal(it[2].given, 'A', 'the answer exactly as the child gave it');
  assert.deepEqual(s.data.result.scale, { factor: 2, to: 20 });
  // teacher changes a comment
  let t = await pub(w, 'POST', '/kazi/t/edit', { k: tk, paperId: 'p-c6-math', op: 'learn', n: 2, value: 'Count the sides of each shape.' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(t.data.papers.find((p) => p.id === 'p-c6-math').questions[1].learn, 'Count the sides of each shape.');
  // history by student, kept with round, class, subject and the paper version
  const h = await call(worker, w, 'GET', `/kazi/student?school=${SOC}&student=S2`, { email: ADMIN });
  assert.equal(h.status, 200, JSON.stringify(h.data));
  assert.deepEqual(h.data.records.map((r) => [r.paper_id, r.round, r.cls, r.subject, r.kind]), [['p-c6-math', ROUND, 'Class 6', 'Mathematics', 'likizo']]);
  assert.equal(w.env.DB.rows('SELECT * FROM kazi_paper_versions').length, 1);
  // a Class 3 paper with a negative answer also gets the minus button (never only on that question)
  await pub(w, 'POST', '/kazi/t/decide', { k: tk, paperId: 'p-c3-math', decision: 'approve' });
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  f = await pub(w, 'GET', `/kazi/c?k=${fk}`);
  assert.equal(f.data.children[0].papers[0].minus, true);
  assert.equal(f.data.children[0].papers[0].scale, null, 'Class 3: a percent, not x 2');
});

test('the year profile wins when one worker record holds another person in that year', async () => {
  const w = await world();
  w.rtdb['years/2026/workers/T1/profile'] = { firstName: 'Yearname', phone: '0686 000 009' };
  const r = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  const c3 = r.data.papers.find((p) => p.id === 'p-c3-math');
  assert.ok(c3.teachers.some((t) => t.name === 'Yearname' && t.phone.endsWith('009')));
  assert.ok(!c3.teachers.some((t) => t.name === 'Rehema'));
});

test('no active teacher: the paper goes to the academic teacher(s) of the year, by the same SMS and link; a class added later gets its own SMS', async () => {
  const w = await world();
  w.rtdb['years/2026/teachers_config'].T5 = { active: true, teacherType: 'Academic Teacher', classSubjectMappings: [{ class: 'Class 5', subjects: ['English'] }] };
  w.rtdb['years/2026/teachers_config'].T6 = { active: true, teacherType: 'Internal Quality Assurer Teacher', classSubjectMappings: [] };
  w.rtdb['workers/T5/profile'] = { firstName: 'Academic', phone: '0712 000 005' };
  w.rtdb['workers/T6/profile'] = { firstName: 'Quality', phone: '0712 000 006' };
  let r = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  const c4 = r.data.papers.find((p) => p.cls === 'Class 4');
  assert.deepEqual(c4.teachers.map((t) => t.name), ['Academic'], 'only teacherType Academic Teacher, not the left teacher, not IQA');
  assert.equal(c4.byAcademic, true); assert.equal(c4.noTeacher, false);
  assert.ok(r.data.papers.filter((p) => p.cls !== 'Class 4').every((p) => !p.byAcademic), 'a paper with its own teacher stays with that teacher');
  r = await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  await pumpAll(w);
  const ak = linkOf(w, 'teacher', '255712000005');
  const tv = await pub(w, 'GET', `/kazi/t?k=${ak}`);
  assert.deepEqual(tv.data.papers.map((p) => [p.cls, p.asAcademic]), [['Class 4', true]]);
  // not released to parents without approval any more
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const before = w.env.DB.one("SELECT released_at FROM kazi_papers WHERE cls = 'Class 4'");
  assert.equal(before.released_at, null, 'the academic teacher must approve first');
  await pub(w, 'POST', '/kazi/t/decide', { k: ak, paperId: c4.id, decision: 'approve' });
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.ok(r.data.queued >= 1);
});

test('office link: every paper with answers and notes, may correct, never approve; review link: read only, 24 hours; the book photo only for them', async () => {
  const w = await world();
  // a book photo on the Class 3 paper
  const p3 = JSON.parse(w.env.DB.one("SELECT paper FROM kazi_papers WHERE id = 'p-c3-math'").paper); p3.bookTest = 'pic:book.png';
  w.env.DB.sqlite.prepare("UPDATE kazi_papers SET paper = ? WHERE id = 'p-c3-math'").run(JSON.stringify(p3));
  w.env.DB.sqlite.prepare("INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES ('BookPic0123456789AB', ?, 'p-c3-math', 'book.png', 'image/png', X'89504E47', 4, 1)").run(SOC);
  // staff only
  let r = await call(worker, w, 'POST', '/kazi/office-link', { email: 'nobody@example.com', body: { schoolId: SOC, round: ROUND, mode: 'office' } });
  assert.notEqual(r.status, 200);
  r = await admin(w, 'POST', '/kazi/office-link', { mode: 'office' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ok = r.data.key;
  const again = await admin(w, 'POST', '/kazi/office-link', { mode: 'office' });
  assert.equal(again.data.key, ok, 'one office link per staff member');
  let v = await pub(w, 'GET', `/kazi/t?k=${ok}`);
  assert.equal(v.status, 200);
  assert.equal(v.data.mode, 'office');
  assert.deepEqual(v.data.papers.map((p) => p.id).sort(), ['p-c3-math', 'p-c4-sci', 'p-c6-math'], 'all papers, drafts too');
  const c3 = v.data.papers.find((p) => p.id === 'p-c3-math');
  assert.equal(c3.bookTest, 'pic:BookPic0123456789AB');
  assert.ok(c3.questions[0].input.answer !== undefined || c3.questions[0].input.accept, 'answers shown');
  const pic = await pub(w, 'GET', `/kazi/pic?k=${ok}&p=BookPic0123456789AB`);
  assert.equal(pic.status, 200);
  // correct a note, but never approve
  r = await pub(w, 'POST', '/kazi/t/edit', { k: ok, paperId: 'p-c6-math', op: 'learn', n: 1, value: 'Count carefully, one by one.' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await pub(w, 'POST', '/kazi/t/decide', { k: ok, paperId: 'p-c6-math', decision: 'approve' });
  assert.equal(r.status, 404);
  assert.equal(w.env.DB.one("SELECT status FROM kazi_papers WHERE id = 'p-c6-math'").status, 'draft');
  // a teacher link never sees the book photo
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  const tv = await pub(w, 'GET', `/kazi/t?k=${linkOf(w, 'teacher', '255712000001')}`);
  assert.equal(tv.data.papers.find((p) => p.id === 'p-c3-math').bookTest, null);
  assert.equal(tv.data.papers.some((p) => p.id === 'p-c6-math'), false, 'a teacher still sees only their own papers');
  // review: read only, ends after 24 hours, a new link each time
  r = await admin(w, 'POST', '/kazi/office-link', { mode: 'review' });
  const rk = r.data.key;
  assert.ok(Math.abs(r.data.expiresAt - (w.env.KAZI_NOW + 24 * 3600 * 1000)) < 1000);
  assert.notEqual((await admin(w, 'POST', '/kazi/office-link', { mode: 'review' })).data.key, rk);
  v = await pub(w, 'GET', `/kazi/t?k=${rk}`);
  assert.equal(v.data.mode, 'review'); assert.equal(v.data.papers.length, 3);
  assert.equal(v.data.papers.find((p) => p.id === 'p-c6-math').questions[0].learn, 'Count carefully, one by one.');
  r = await pub(w, 'POST', '/kazi/t/edit', { k: rk, paperId: 'p-c6-math', op: 'learn', n: 1, value: 'Changed by review link.' });
  assert.equal(r.status, 404, 'read only');
  w.env.DB.sqlite.prepare('UPDATE kazi_links SET expires_at = ? WHERE key = ?').run(w.env.KAZI_NOW - 1, rk);
  assert.equal((await pub(w, 'GET', `/kazi/t?k=${rk}`)).status, 404, 'ended');
});

test('400 families: prepared 40 a request, sent 4 a request, three pumps at once, a dead request taken again: every family exactly one SMS', async () => {
  const w = await world();
  const r0 = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: 1000, note: 'test' } });
  assert.equal(r0.status, 200, JSON.stringify(r0.data));
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  const now = Date.now();
  const snap = w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, ?, '{}', ?, ?)");
  for (let i = 0; i < 400; i++) {
    const phone = '2557150' + String(i).padStart(5, '0');
    snap.run(SOC, 'B' + i, now, JSON.stringify({ name: 'MTOTO JARIBIO', fullName: 'MTOTO JARIBIO', cls: ['Class 3', 'Class 4', 'Class 6'][i % 3], phones: [phone] }));
    if (i % 50 === 0) snap.run(SOC, 'C' + i, now, JSON.stringify({ name: 'NDUGU JARIBIO', fullName: 'NDUGU JARIBIO', cls: 'Class 6', phones: [phone] })); // two children, one family
  }
  const famTotal = 400 + 3; // the 3 families of world()
  // "Tuma kwa wazazi": the card repeats until nothing is left; no request does more than 40 families.
  let calls = 0; let queued = 0; let r;
  do {
    r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.done <= 40, 'a group is 40 at most');
    queued += r.data.queued; calls++;
  } while (r.data.left && calls < 50);
  assert.equal(r.data.left, 0);
  assert.equal(calls, Math.ceil(famTotal / 40));
  assert.equal(queued, famTotal);
  assert.equal(r.data.families, famTotal);
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 0, 'pressed again: nothing new');
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_outbox WHERE kind = 'family'").n, famTotal);
  assert.equal(w.env.DB.one("SELECT COUNT(DISTINCT msisdn) AS n FROM kazi_outbox WHERE kind = 'family'").n, famTotal);

  // Three pumps at the same time (two pages and the timer): each claims its own 4.
  let rounds = 0; let last;
  for (;;) {
    const rs = await Promise.all([1, 2, 3].map(() => admin(w, 'POST', '/kazi/pump', {})));
    for (const x of rs) { assert.equal(x.status, 200, JSON.stringify(x.data)); assert.ok(x.data.claimed <= 4); last = x.data; }
    if (rs.every((x) => !x.data.left)) break;
    assert.ok(++rounds < 100, 'pumping ends');
  }
  assert.equal(last.family.total, famTotal); assert.equal(last.family.sent, famTotal); assert.equal(last.family.waiting, 0);
  const fam = w.sent.filter((m) => /kazi\/\?k=/.test(m.text));
  assert.equal(fam.length, famTotal, 'one SMS per family');
  assert.equal(new Set(fam.map((m) => String(m.to))).size, famTotal, 'nobody twice');

  // A request that died after the gateway took its SMS (rows still 'sending'): taken again after the lease, never sent twice.
  w.env.DB.sqlite.exec("UPDATE kazi_outbox SET status = 'sending', sent_at = 1 WHERE rowid IN (SELECT rowid FROM kazi_outbox WHERE kind = 'family' LIMIT 3)");
  const p = await admin(w, 'POST', '/kazi/pump', {});
  assert.equal(p.data.claimed, 3); assert.equal(p.data.sent, 3); assert.equal(p.data.left, 0);
  assert.equal(w.sent.filter((m) => /kazi\/\?k=/.test(m.text)).length, famTotal, 'still one SMS per family');
  // A fresh 'sending' row (another request is busy with it) is left alone.
  w.env.DB.sqlite.exec(`UPDATE kazi_outbox SET status = 'sending', sent_at = ${Date.now()} WHERE rowid IN (SELECT rowid FROM kazi_outbox WHERE kind = 'family' LIMIT 1)`);
  const q = await admin(w, 'POST', '/kazi/pump', {});
  assert.equal(q.data.claimed, 0); assert.equal(q.data.inflight, 1); assert.equal(q.data.left, 1);
});

test('one family link all year: a new round and a new class use the same link, history stays, each use extends it; the office moves a link to a new phone', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  let r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await pumpAll(w);
  const key = linkOf(w, 'family', '255713000001');
  // The child finishes the 2026 paper.
  r = await pub(w, 'POST', '/kazi/c/send', { k: key, studentId: 'S1', paperId: 'p-c3-math', answers: RIGHT });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // 2027: Amani moves up to Class 4; a new round for 2027 classes.
  const now = Date.now();
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2027, 'S1', '{}', ?, ?)").run(SOC, now, JSON.stringify({ name: 'AMANI TEST ONE', cls: 'Class 4', phones: ['255713000001'] }));
  w.env.DB.sqlite.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?, 'p27-c4', 'wiki-2027-01', 'weekend', 2027, 'Class 4', 'Mathematics', 'math', 'C4 maths', 'en', ?, ?, 'approved', '[]', ?, ?)`).run(SOC, JSON.stringify(PAPER('Class 4', 'Mathematics')), JSON.stringify(PAPER('Class 4', 'Mathematics')), now, now);
  r = await call(worker, w, 'POST', '/kazi/send', { email: ADMIN, body: { schoolId: SOC, round: 'wiki-2027-01', who: 'parents', confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_links WHERE kind = 'family' AND phone = '255713000001' AND is_test = 0").n, 1, 'still one link');
  const out = w.env.DB.one("SELECT link_key FROM kazi_outbox WHERE round = 'wiki-2027-01' AND msisdn = '255713000001'");
  assert.equal(out.link_key, key, 'the new round SMS carries the same link');
  const f = await pub(w, 'GET', `/kazi/c?k=${key}`);
  assert.equal(f.status, 200);
  const amani = f.data.children.find((c) => c.studentId === 'S1');
  assert.deepEqual(amani.papers.map((p) => p.id).sort(), ['p-c3-math', 'p27-c4'], 'last year\'s work and this year\'s, on one link');
  assert.ok(amani.papers.find((p) => p.id === 'p-c3-math').result, 'the 2026 result is still there');
  const exp = w.env.DB.one('SELECT expires_at FROM kazi_links WHERE key = ?', key).expires_at;
  assert.ok(exp >= w.env.KAZI_NOW + 399 * 24 * 3600 * 1000, 'a used family link lasts 400 days from its last use');

  // The parent's phone changes: the office moves the link; the old key ends, the new phone sees the same children and history.
  r = await admin(w, 'POST', '/kazi/family', { action: 'find', phone: '0713000001' });
  assert.equal(r.status, 200); assert.equal(r.data.links.length, 1);
  r = await admin(w, 'POST', '/kazi/family', { action: 'move', phone: '0713000001', newPhone: '0713999999' });
  assert.equal(r.status, 400, 'confirm first');
  r = await admin(w, 'POST', '/kazi/family', { action: 'move', phone: '0713000001', newPhone: '0713999999', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const nk = r.data.link.key;
  assert.notEqual(nk, key);
  assert.equal((await pub(w, 'GET', `/kazi/c?k=${key}`)).status, 404, 'the old link has ended');
  const g = await pub(w, 'GET', `/kazi/c?k=${nk}`);
  assert.equal(g.status, 200);
  assert.ok(g.data.children.find((c) => c.studentId === 'S1').papers.find((p) => p.id === 'p-c3-math').result, 'history follows the child');
  const before = w.sent.length;
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 0, 'no SMS to the ended phone, none to the new phone by itself');
  r = await admin(w, 'POST', '/kazi/family', { action: 'sms', phone: '0713999999', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await pumpAll(w);
  assert.equal(w.sent.length, before + 1, 'one SMS, on the office press');
  assert.match(w.sent.at(-1).text, new RegExp(nk));
});

test('failed SMS: listed with the reason; "Jaribu tena" sends only those, with a new seed, once', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  // The gateway refuses one family's SMS.
  const realSwala = w.swala;
  w.swala = async (url, init, body) => (JSON.stringify(body).includes('255713000004') ? { status: 422, json: { success: false, error: { code: 'INVALID', message: 'bad number' } } } : realSwala(url, init, body));
  await pumpAll(w);
  let a = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  assert.equal(a.data.failed.length, 1, JSON.stringify(a.data.failed));
  assert.equal(a.data.failed[0].phone, '0713 *** 004');
  assert.ok(a.data.failed[0].why);
  w.swala = realSwala;
  const before = w.sent.length;
  const r = await admin(w, 'POST', '/kazi/retry', { ids: [a.data.failed[0].id] });
  assert.equal(r.data.queued, 1);
  await pumpAll(w);
  assert.equal(w.sent.length, before + 1, 'only the failed one went');
  a = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  assert.equal(a.data.failed.length, 0);
  assert.equal((await admin(w, 'POST', '/kazi/retry', {})).data.queued, 0, 'nothing left to retry');
});

test('office: find a child by name (class, phones, link, SMS status); 2026 children with no phone by class; "Angalia kama zimefika" marks an undelivered SMS for retry', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, 'S9', '{}', 1, ?)").run(SOC, JSON.stringify({ name: 'HAPANA SIMU', fullName: 'HAPANA SIMU', cls: 'Class 6', phones: [] }));
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  await pumpAll(w);
  let r = await admin(w, 'POST', '/kazi/family', { action: 'name', name: 'neema two' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.children.length, 1);
  const c = r.data.children[0];
  assert.equal(c.cls, 'Class 6'); assert.deepEqual(c.phones, ['255713000001']);
  assert.equal(c.links.length, 1); assert.match(c.links[0].url, /\/kazi\/\?k=[A-Za-z0-9]{14}$/);
  assert.equal(c.links[0].sms.state, 'sent');
  r = await admin(w, 'POST', '/kazi/family', { action: 'nophone', year: 2026 });
  assert.equal(r.data.total, 1); assert.equal(r.data.classes[0].cls, 'Class 6'); assert.equal(r.data.classes[0].children[0].name, 'HAPANA SIMU');
  // SwalaSMS answers: one delivered, the Class 4 family's SMS failed.
  const famUid = w.env.DB.one("SELECT gateway_uid FROM messages WHERE msisdn = '255713000004'").gateway_uid;
  w.swala = async (url) => {
    const m = url.match(/\/v1\/sms\/messages\/([^/?]+)$/);
    if (m) return { status: 200, json: { success: true, data: { uid: m[1], status: decodeURIComponent(m[1]) === famUid ? 'failed' : 'delivered', failure_reason: 'Absent subscriber' } } };
    return { status: 200, json: { success: true, data: [] } };
  };
  const before = Date.now() + 1000;
  let left = 1; let rounds = 0;
  while (left && rounds++ < 10) { r = await admin(w, 'POST', '/kazi/family', { action: 'status', before }); assert.equal(r.status, 200, JSON.stringify(r.data)); left = r.data.left; }
  const a = await call(worker, w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`, { email: ADMIN });
  assert.deepEqual(a.data.delivery, { delivered: 2, failed: 1, unknown: 0 });
  assert.equal(a.data.failed.length, 1); assert.match(a.data.failed[0].why, /Haikufika: Absent subscriber/);
  r = await admin(w, 'POST', '/kazi/family', { action: 'find', phone: '0713000004' });
  assert.equal(r.data.links[0].sms.state, 'failed');
});

test('My progress: only the child\'s own finished work, average, graph points, praise and practise by topic; another child on the same link stays apart', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const key = linkOf(w, 'family', '255713000001');
  let f = await pub(w, 'GET', `/kazi/c?k=${key}`);
  const before = f.data.children.find((c) => c.studentId === 'S1').progress;
  assert.equal(before.done, 0); assert.equal(before.average, null);
  // S1: Addition right, Shapes wrong, others right -> 8/10.
  await pub(w, 'POST', '/kazi/c/send', { k: key, studentId: 'S1', paperId: 'p-c3-math', answers: { ...RIGHT, 2: 'A' } });
  f = await pub(w, 'GET', `/kazi/c?k=${key}`);
  const p = f.data.children.find((c) => c.studentId === 'S1').progress;
  assert.equal(p.done, 1); assert.equal(p.average, 80);
  assert.equal(p.work.length, 1); assert.equal(p.work[0].subject, 'Mathematics'); assert.equal(p.work[0].percent, 80);
  assert.equal(p.subjects[0].points.length, 1);
  assert.ok(p.subjects[0].praise.includes('Addition'));
  assert.deepEqual(p.subjects[0].practise, ['Shapes']);
  const other = f.data.children.find((c) => c.studentId === 'S2').progress;
  assert.equal(other.done, 0, 'the sister\'s work is not counted for her brother');
  assert.equal(JSON.stringify(f.data).includes('S3'), false, 'no other family');
});

test('Hawajapata SMS: latest SMS per family and kind, plain reasons (never invented), no-number children; resend only on press and never twice; precheck', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, 'S9', ?, 1, ?)").run(SOC, JSON.stringify({ phone: '' }), JSON.stringify({ name: 'HAPANA SIMU', fullName: 'HAPANA SIMU', cls: 'Class 6', phones: [] }));
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, 'S8', ?, 1, ?)").run(SOC, JSON.stringify({ phone: '0712' }), JSON.stringify({ name: 'NAMBA FUPI', fullName: 'NAMBA FUPI', cls: 'Class 3', phones: [] }));
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  await pumpAll(w);
  w.env.DB.sqlite.exec("UPDATE messages SET bucket = 'live'"); // the list follows real SMS only
  const uid = (p) => w.env.DB.one('SELECT gateway_uid FROM messages WHERE msisdn = ?', p).gateway_uid;
  const u1 = uid('255713000001'), u4 = uid('255713000004');
  w.env.LIVE_ENABLED = 'true'; w.env.SWALASMS_LIVE_KEY = 'swl_live_TESTONLY';
  w.swala = async (url, init, body) => {
    const m = url.match(/\/v1\/sms\/messages\/([^/?]+)$/);
    if (m) { const id = decodeURIComponent(m[1]); return { status: 200, json: { success: true, data: { uid: id, status: id === u1 ? 'delivered' : id === u4 ? 'failed' : 'sent', failure_reason: id === u4 ? 'failed' : null } } }; }
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  let r = await admin(w, 'POST', '/sms/delivery/check', { before: Date.now() + 1000 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.checked, 3);
  r = await call(worker, w, 'GET', `/sms/unreached?school=${SOC}&year=2026`, { email: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const by = Object.fromEntries(r.data.rows.map((x) => [x.phone || x.children[0].name, x]));
  assert.equal(by['0713000004'].reason, 'Haikufika (SwalaSMS haikutaja sababu)', 'no exact reason: said so, nothing invented');
  assert.equal(by['0713000004'].children[0].cls, 'Class 4');
  assert.equal(by['0713000003'].reason, 'Bado haijulikani kama imefika');
  assert.equal(by['0712'].reason, 'Namba si sahihi kwenye rekodi');
  assert.equal(r.data.rows.find((x) => x.children[0].name === 'HAPANA SIMU').reason, 'Hakuna namba kwenye rekodi');
  assert.equal(r.data.rows.some((x) => x.phone === '0713000001'), false, 'delivered families are not listed');
  assert.deepEqual(r.data.totals, [{ kind: 'Kazi ya likizo', delivered: 1, failed: 1, unknown: 1 }], 'each family once, by its latest SMS');
  // Try again: only the failed one, once.
  const failedId = by['0713000004'].messageId;
  const sentBefore = w.sent.length;
  r = await admin(w, 'POST', '/sms/resend', { messageId: by['0713000003'].messageId });
  assert.equal(r.status, 409, 'not failed: not sent again');
  r = await admin(w, 'POST', '/sms/resend', { messageId: failedId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await pumpAll(w);
  assert.equal(w.sent.length, sentBefore + 1);
  r = await admin(w, 'POST', '/sms/resend', { messageId: failedId });
  assert.equal(r.status, 409, 'the same words are already on their way: never twice');
  r = await admin(w, 'POST', '/sms/called', { msisdn: '0713000004', messageId: failedId });
  assert.equal(r.status, 200);
  // Before a send: no number, wrong number, failed twice before.
  w.env.DB.sqlite.exec("INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, status, created_at) SELECT 'x1', campaign_id, 0, 1, school_id, 'live', '255713000003', 't', 'failed', " + (Date.now() + 5) + " FROM messages LIMIT 1");
  w.env.DB.sqlite.exec("INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, status, created_at) SELECT 'x2', campaign_id, 0, 2, school_id, 'live', '255713000003', 't', 'failed', " + (Date.now() + 6) + " FROM messages LIMIT 1");
  r = await admin(w, 'POST', '/sms/precheck', { phones: ['0713000001', '', '0712', '0713000003'] });
  assert.deepEqual([r.data.willSend, r.data.noNumber, r.data.invalid, r.data.failedTwice], [2, 1, 1, 1]);
});

test('one phone change: the Worker\'s numbers for 2026 and 2027, homework and statement links follow (same key), a partial family splits, kept with who and when; only staff who edit students', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2027, 'S1', ?, 1, ?)").run(SOC, JSON.stringify({ phone: '0713 000 001' }), JSON.stringify({ name: 'AMANI TEST ONE', cls: 'Class 4', phones: ['255713000001'] }));
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const key = linkOf(w, 'family', '255713000001');
  const sh = (await import('../src/util.js')).sha256Hex;
  const stHash = (await sh(`stmt|${SOC}|2026|255713000001`)).slice(0, 32);
  w.env.DB.sqlite.prepare("INSERT INTO st_links (key, school_id, year, ref_hash, phone, children, created_at, updated_at, expires_at) VALUES ('StLinkAAAAAAAA', ?, 2026, ?, '255713000001', ?, 1, 1, 9999999999999)")
    .run(SOC, stHash, JSON.stringify([{ studentId: 'S1', name: 'Amani' }, { studentId: 'S2', name: 'Neema' }]));
  // Not allowed: a teacher.
  w.rtdb.users['teacher_x@example_com'] = { role: 'teacher', schoolId: '' };
  let r = await call(worker, w, 'POST', '/phone/change', { email: 'teacher.x@example.com', body: { schoolId: SOC, old: '0713000001', new: '0713555555', studentIds: ['S1'] } });
  assert.equal(r.status, 403);
  // Only S1 changes: S1 leaves the old links, gets the new phone's link; S2 stays.
  r = await admin(w, 'POST', '/phone/change', { oldOwner: 'same', old: '0713000001', new: '0713555555', studentIds: ['S1'], fields: [{ id: 'S1', where: 'students', fields: ['parentPhone'] }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.snapshots, 2, '2026 and 2027');
  for (const y of [2026, 2027]) assert.deepEqual(JSON.parse(w.env.DB.one('SELECT brief FROM st_snapshots WHERE student_id = ? AND year = ?', 'S1', y).brief).phones, ['255713555555']);
  assert.deepEqual(JSON.parse(w.env.DB.one("SELECT brief FROM st_snapshots WHERE student_id = 'S2'").brief).phones, ['255713000001'], 'S2 untouched');
  const oldKids = JSON.parse(w.env.DB.one('SELECT children FROM kazi_links WHERE key = ?', key).children).map((c) => c.studentId);
  assert.deepEqual(oldKids, ['S2']);
  const nk = w.env.DB.one("SELECT key, children FROM kazi_links WHERE kind = 'family' AND phone = '255713555555'");
  assert.deepEqual(JSON.parse(nk.children).map((c) => c.studentId), ['S1']);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM kazi_family_rounds WHERE link_key = ?', nk.key).n, 1, 'the new link counts as told: no SMS by itself');
  // Then S2 too: the old link moves whole, same key.
  r = await admin(w, 'POST', '/phone/change', { oldOwner: 'same', old: '0713000001', new: '0713555555', studentIds: ['S2'] });
  assert.equal(r.status, 200);
  const st = w.env.DB.one("SELECT key, phone, ref_hash FROM st_links WHERE key = 'StLinkAAAAAAAA'");
  assert.equal(st.phone, '255713000001', 'S1 had moved to a new statement link first');
  const stNew = w.env.DB.one("SELECT children FROM st_links WHERE phone = '255713555555'");
  assert.deepEqual(JSON.parse(stNew.children).map((c) => c.studentId).sort(), ['S1', 'S2']);
  r = await call(worker, w, 'GET', `/phone/history?school=${SOC}`, { email: ADMIN });
  assert.equal(r.data.changes.length, 2); assert.equal(r.data.changes[0].old, '0713000001'); assert.equal(r.data.changes[0].by, ADMIN);
  // Homework to parents after the change: nothing new goes by itself.
  r = await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  assert.equal(r.data.queued, 0);
});

test('after a number change: the old number leaves "Hawajapata SMS" and "Jaribu tena" goes to the NEW number (once)', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  await pumpAll(w);
  w.env.DB.sqlite.exec("UPDATE messages SET bucket = 'live'");
  w.env.DB.sqlite.exec("UPDATE messages SET status = 'failed', failure_reason = 'failed' WHERE msisdn = '255713000004'");
  w.env.DB.sqlite.exec("UPDATE kazi_outbox SET status = 'failed' WHERE msisdn = '255713000004'");
  w.env.LIVE_ENABLED = 'true'; w.env.SWALASMS_LIVE_KEY = 'swl_live_TESTONLY';
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  let r = await call(worker, w, 'GET', `/sms/unreached?school=${SOC}&year=2026`, { email: ADMIN });
  const row = r.data.rows.find((x) => x.phone === '0713000004');
  assert.ok(row, 'listed before the change');
  const ids = w.env.DB.rows("SELECT student_id FROM st_snapshots WHERE brief LIKE '%255713000004%'").map((x) => x.student_id);
  r = await admin(w, 'POST', '/phone/change', { oldOwner: 'same', old: '0713000004', new: '0713444444', studentIds: ids });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call(worker, w, 'GET', `/sms/unreached?school=${SOC}&year=2026`, { email: ADMIN });
  assert.equal(r.data.rows.some((x) => x.phone === '0713000004'), false, 'the old number left the list');
  const moved = r.data.rows.find((x) => x.messageId === row.messageId);
  assert.equal(moved.phone, '0713444444', 'the family line moved to the new number');
  assert.equal(moved.movedFrom, '0713000004');
  assert.ok(moved.children.length, 'its children are found under the new number');
  r = await admin(w, 'POST', '/sms/resend', { messageId: row.messageId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.to, '0713444444');
  await pumpAll(w);
  assert.deepEqual(w.sent.map((x) => String(x.to).replace(/^\+/, '')), ['255713444444'], 'sent to the new number only');
  r = await admin(w, 'POST', '/sms/resend', { messageId: row.messageId });
  assert.equal(r.status, 409, 'never twice');
});

// ---- Four fixes (1 Jan 2027) -------------------------------------------------------------------------------------
async function liveWorld() {
  const w = await world();
  w.env.DB.sqlite.exec("UPDATE kazi_papers SET status = 'approved'");
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  await pumpAll(w);
  w.env.DB.sqlite.exec("UPDATE messages SET bucket = 'live'");
  w.env.LIVE_ENABLED = 'true'; w.env.SWALASMS_LIVE_KEY = 'swl_live_TESTONLY';
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'live', units: 100, note: 'test' } });
  w.sent = [];
  return w;
}
const sh = async (t) => (await import('../src/util.js')).sha256Hex(t);
async function stLink(w, key, phone, kids) {
  const h = (await sh(`stmt|${SOC}|2026|${phone}`)).slice(0, 32);
  w.env.DB.sqlite.prepare("INSERT INTO st_links (key, school_id, year, ref_hash, phone, children, created_at, updated_at, expires_at) VALUES (?, ?, 2026, ?, ?, ?, 1, 1, 9999999999999)").run(key, SOC, h, phone, JSON.stringify(kids));
}

test('fix a: "Namba ya zamani ni ya nani?" must be answered; "wrong number" ends the old homework and statement links and makes new ones, history kept, nothing sent', async () => {
  const w = await liveWorld();
  const oldKey = linkOf(w, 'family', '255713000004');
  await stLink(w, 'StOldAAAAAAAAA', '255713000004', [{ studentId: 'S4', name: 'Zawadi' }]);
  w.env.DB.sqlite.prepare("INSERT INTO kazi_attempts (school_id, paper_id, student_id, link_key, name, score, total, started_at, saved_at, sent_at) VALUES (?, 'p-c4-sci', 'S4', ?, 'Zawadi', 8, 10, 1, 1, 1)").run(SOC, oldKey);
  let r = await admin(w, 'POST', '/phone/change', { old: '0713000004', new: '0713777777', studentIds: ['S4'] });
  assert.equal(r.status, 400); assert.equal(r.data.code || r.data.error, 'OWNER_REQUIRED', JSON.stringify(r.data));
  const sentBefore = w.sent.length;
  r = await admin(w, 'POST', '/phone/change', { oldOwner: 'other', old: '0713000004', new: '0713777777', studentIds: ['S4'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.owner, 'other');
  // Old homework link: ended. New key for the new phone, same child.
  assert.ok(w.env.DB.one('SELECT ended_at FROM kazi_links WHERE key = ?', oldKey).ended_at);
  const nk = linkOf(w, 'family', '255713777777');
  assert.ok(nk && nk !== oldKey);
  assert.deepEqual(JSON.parse(w.env.DB.one('SELECT children FROM kazi_links WHERE key = ?', nk).children).map((c) => c.studentId), ['S4']);
  r = await pub(w, 'GET', `/kazi/c?k=${oldKey}`);
  assert.notEqual(r.status, 200, 'the person with the old SMS cannot open it');
  r = await pub(w, 'GET', `/kazi/c?k=${nk}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Old statement link: ended; a new one for the new phone.
  assert.ok(w.env.DB.one("SELECT expires_at FROM st_links WHERE key = 'StOldAAAAAAAAA'").expires_at <= Date.now());
  assert.ok(w.env.DB.one("SELECT key FROM st_links WHERE phone = '255713777777' AND expires_at > ?", Date.now()));
  // History stays (it belongs to the child); nothing was sent.
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_attempts WHERE student_id = 'S4'").n, 1);
  assert.equal(w.sent.length, sentBefore);
  // "Same parent" keeps the key (S1/S2 family).
  const k1 = linkOf(w, 'family', '255713000001');
  r = await admin(w, 'POST', '/phone/change', { oldOwner: 'same', old: '0713000001', new: '0713888888', studentIds: ['S1', 'S2'] });
  assert.equal(r.status, 200);
  assert.equal(linkOf(w, 'family', '255713888888'), k1);
});

test('fix b: never twice = same sending, a later copy, or one from the 24 hours before; an older copy (weekly fee SMS) does not block', async () => {
  const w = await liveWorld();
  const db = w.env.DB.sqlite; const now = Date.now(); const DAY = 864e5;
  db.prepare("INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, created_by, status, created_at) VALUES ('cw1', ?, 'live', 'live', 'fee_reminder', 'Ada', 'x', 'closed', ?), ('cw2', ?, 'live', 'live', 'fee_reminder', 'Ada', 'x', 'closed', ?)").run(SOC, now - 21 * DAY, SOC, now);
  const text = 'Socrates School: Mzazi wa Zawadi, deni ni 100,000. Asante.';
  const h = await sh(text);
  const msg = (id, c, st, t) => db.prepare("INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, status, gateway_uid, failure_reason, created_at, updated_at) VALUES (?, ?, 0, 0, ?, 'live', '255713000004', ?, ?, NULL, ?, 'g', 'failed', ?, ?)").run(id, c, SOC, text, h, st, t, t);
  msg('old-ok', 'cw1', 'delivered', now - 21 * DAY);
  msg('today-bad', 'cw2', 'failed', now - 3600e3);
  let r = await admin(w, 'POST', '/sms/resend', { messageId: 'today-bad' });
  assert.equal(r.status, 200, 'a copy from 3 weeks ago does not block today\'s: ' + JSON.stringify(r.data));
  assert.equal(w.sent.length, 1);
  // A copy from the 24 hours before the failed one blocks.
  msg('yday-ok', 'cw1', 'delivered', now - 3600e3 - 20 * 3600e3);
  msg('today-bad2', 'cw2', 'failed', now - 1800e3);
  r = await admin(w, 'POST', '/sms/resend', { messageId: 'today-bad2' });
  assert.equal(r.status, 409);
});

test('fix c: "Jaribu tena" puts the family link that works NOW into the SMS (homework and statement), never a dead link', async () => {
  const w = await liveWorld();
  const oldKey = linkOf(w, 'family', '255713000004');
  await stLink(w, 'StOldBBBBBBBBB', '255713000004', [{ studentId: 'S4', name: 'Zawadi' }]);
  const db = w.env.DB.sqlite;
  // A failed statement SMS with the old statement link, and the failed homework SMS.
  db.prepare("INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, created_by, status, created_at) VALUES ('cs', ?, 'live', 'live', 'fee_reminder', 'Taarifa ya malipo', 'x', 'closed', ?)").run(SOC, Date.now());
  const st = 'Socrates School: taarifa ya malipo ya Zawadi: somapv2i.com/s/?k=StOldBBBBBBBBB';
  db.prepare("INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, status, gateway_uid, failure_reason, created_at, updated_at) VALUES ('st-bad', 'cs', 0, 0, ?, 'live', '255713000004', ?, ?, NULL, 'failed', 'g', 'failed', ?, ?)").run(SOC, st, await sh(st), Date.now() - 1000, Date.now() - 1000);
  db.exec("UPDATE messages SET status = 'failed', failure_reason = 'failed' WHERE msisdn = '255713000004' AND ref LIKE 'kazi:%'");
  db.exec("UPDATE kazi_outbox SET status = 'failed' WHERE msisdn = '255713000004'");
  const kaziMsg = w.env.DB.one("SELECT id, text FROM messages WHERE msisdn = '255713000004' AND ref LIKE 'kazi:%'");
  assert.ok(kaziMsg.text.includes(oldKey));
  let r = await admin(w, 'POST', '/phone/change', { oldOwner: 'other', old: '0713000004', new: '0713777777', studentIds: ['S4'] });
  assert.equal(r.status, 200);
  const nk = linkOf(w, 'family', '255713777777');
  const nst = w.env.DB.one("SELECT key FROM st_links WHERE phone = '255713777777'").key;
  r = await admin(w, 'POST', '/sms/resend', { messageId: 'st-bad' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].text.includes('/s/?k=' + nst) && !w.sent[0].text.includes('StOldBBBBBBBBB'), w.sent[0].text);
  r = await admin(w, 'POST', '/sms/resend', { messageId: kaziMsg.id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await pumpAll(w);
  const last = w.sent[w.sent.length - 1];
  assert.equal(String(last.to).replace(/^\+/, ''), '255713777777');
  assert.ok(last.text.includes(nk) && !last.text.includes(oldKey), last.text);
  // A link that no longer works anywhere: refused, nothing sent.
  db.exec("UPDATE st_links SET expires_at = 1 WHERE phone = '255713777777'");
  db.prepare("UPDATE messages SET status = 'failed' WHERE id = 'st-bad'").run();
  db.exec("DELETE FROM messages WHERE id != 'st-bad' AND text LIKE '%/s/?k=%'");
  const n = w.sent.length;
  r = await admin(w, 'POST', '/sms/resend', { messageId: 'st-bad' });
  assert.equal(r.status, 409); assert.equal(w.sent.length, n);
});

test('fix d: "Jaribu tena hizi tu" on the homework card follows the number change (new number, working link)', async () => {
  const w = await liveWorld();
  const oldKey = linkOf(w, 'family', '255713000004');
  w.env.DB.sqlite.exec("UPDATE messages SET status = 'failed', failure_reason = 'failed' WHERE msisdn = '255713000004' AND ref LIKE 'kazi:%'");
  w.env.DB.sqlite.exec("UPDATE kazi_outbox SET status = 'failed' WHERE msisdn = '255713000004'");
  let r = await admin(w, 'POST', '/phone/change', { oldOwner: 'other', old: '0713000004', new: '0713777777', studentIds: ['S4'] });
  assert.equal(r.status, 200);
  const nk = linkOf(w, 'family', '255713777777');
  r = await admin(w, 'POST', '/kazi/retry', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 1); assert.equal(r.data.moved, 1);
  await pumpAll(w);
  assert.equal(w.sent.length, 1);
  assert.equal(String(w.sent[0].to).replace(/^\+/, ''), '255713777777');
  assert.ok(w.sent[0].text.includes(nk) && !w.sent[0].text.includes(oldKey));
});

test('gap: wrong number, child moved to a SISTER\'s number: old homework, statement, plan and Ada links end and are refused; the child is on the sister\'s links; a dead link is never joined', async () => {
  const w = await liveWorld();
  const db = w.env.DB.sqlite; const far = 9999999999999;
  const h = async (p, phone) => (await sh(`${p}|${SOC}|2026|${phone}`)).slice(0, 32);
  const OLD = '255713000004', SIS = '255713000001';
  const oldKazi = linkOf(w, 'family', OLD); const sisKazi = linkOf(w, 'family', SIS);
  // Old phone's links (Zawadi, Class 4) and the sister's links (Amani + Neema).
  await stLink(w, 'StZawadiAAAAAA', OLD, [{ studentId: 'S4', name: 'Zawadi' }]);
  await stLink(w, 'StSisterAAAAAA', SIS, [{ studentId: 'S1', name: 'Amani' }, { studentId: 'S2', name: 'Neema' }]);
  const plan = async (key, phone, kids, exp = far) => db.prepare("INSERT INTO plan_links (key, school_id, year, ref_hash, phone, children, created_at, updated_at, expires_at) VALUES (?, ?, 2026, ?, ?, ?, 1, 1, ?)").run(key, SOC, await h('plan', phone), phone, JSON.stringify(kids), exp);
  await plan('PlZawadiAAAAAA', OLD, [{ studentId: 'S4', name: 'Zawadi' }]);
  await plan('PlSisterDEADAA', SIS, [{ studentId: 'S1', name: 'Amani' }], 5); // the sister's plan link has EXPIRED
  const ada = async (key, phone, kids) => db.prepare("INSERT INTO ada_links (key, school_id, year, ref_hash, payload, created_at, updated_at, expires_at) VALUES (?, ?, 2026, ?, ?, 1, 1, ?)").run(key, SOC, await h('ada', phone), JSON.stringify({ children: kids }), far);
  await ada('AdZawadiAAAAAA', OLD, [{ name: 'Zawadi', cls: 'Class 4' }]);
  await ada('AdSisterAAAAAA', SIS, [{ name: 'Amani', cls: 'Class 3' }, { name: 'Neema', cls: 'Class 6' }]);
  const sent = w.sent.length;
  const r = await admin(w, 'POST', '/phone/change', { oldOwner: 'other', old: '0713000004', new: '0713000001', studentIds: ['S4'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const now = Date.now();
  const kids = (json) => JSON.parse(json).map((c) => c.studentId);
  // Homework: old ended, Zawadi on the sister's live link.
  assert.ok(w.env.DB.one('SELECT ended_at FROM kazi_links WHERE key = ?', oldKazi).ended_at);
  assert.ok(kids(w.env.DB.one('SELECT children FROM kazi_links WHERE key = ?', sisKazi).children).includes('S4'));
  // Statement: old ended, Zawadi joined the sister's live link.
  assert.ok(w.env.DB.one("SELECT expires_at FROM st_links WHERE key = 'StZawadiAAAAAA'").expires_at <= now);
  assert.deepEqual(kids(w.env.DB.one("SELECT children FROM st_links WHERE key = 'StSisterAAAAAA'").children).sort(), ['S1', 'S2', 'S4']);
  // Plan: old ended; the sister's EXPIRED link is not joined: a new live link holds Zawadi.
  assert.ok(w.env.DB.one("SELECT expires_at FROM plan_links WHERE key = 'PlZawadiAAAAAA'").expires_at <= now);
  assert.deepEqual(kids(w.env.DB.one("SELECT children FROM plan_links WHERE key = 'PlSisterDEADAA'").children), ['S1'], 'dead link untouched');
  const np = w.env.DB.one('SELECT key, children FROM plan_links WHERE phone = ? AND expires_at > ?', SIS, now);
  assert.ok(np && np.key !== 'PlSisterDEADAA'); assert.deepEqual(kids(np.children), ['S4']);
  // Ada: old ended, Zawadi on the sister's live Ada link.
  assert.ok(w.env.DB.one("SELECT expires_at FROM ada_links WHERE key = 'AdZawadiAAAAAA'").expires_at <= now);
  assert.deepEqual(JSON.parse(w.env.DB.one("SELECT payload FROM ada_links WHERE key = 'AdSisterAAAAAA'").payload).children.map((c) => c.name).sort(), ['Amani', 'Neema', 'Zawadi']);
  // The person with the old SMS: every old link refused.
  for (const path of [`/kazi/c?k=${oldKazi}`, '/s?k=StZawadiAAAAAA', '/plan?k=PlZawadiAAAAAA', '/ada?k=AdZawadiAAAAAA']) {
    const x = await pub(w, 'GET', path);
    assert.notEqual(x.status, 200, path + ' must be refused');
  }
  assert.equal(w.sent.length, sent, 'nothing sent');
});
