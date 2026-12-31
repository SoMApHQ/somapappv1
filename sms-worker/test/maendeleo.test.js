// Maendeleo ya watoto (Part A5): made-up children and invented work only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { judge, DEFAULTS } from '../src/maendeleo.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');
const NOW = at('2027-01-20T10:00:00');
const DAY = 864e5;

async function world() {
  const w = await makeWorld();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' }, 'teacher_socrates@example_com': { role: 'teacher', schoolId: '' } };
  w.env.KAZI_NOW = NOW;
  const db = w.env.DB.sqlite;
  const snap = (id, name, year, cls) => db.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, ?, ?, '{}', ?, ?)")
    .run(SOC, year, id, NOW, JSON.stringify({ name, fullName: name, cls, phones: ['255713000001'] }));
  // Brother and sister on one link; a third child whose family never opened the link.
  snap('S1', 'AMANI TEST', 2026, 'Class 3'); snap('S1', 'AMANI TEST', 2027, 'Class 4');
  snap('S2', 'NEEMA TEST', 2026, 'Class 6'); snap('S2', 'NEEMA TEST', 2027, 'Class 7');
  snap('S3', 'JUMA TEST', 2026, 'Class 3'); snap('S3', 'JUMA TEST', 2027, 'Class 4');
  const link = (key, kind, children, extra = {}) => db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, name, phone, children, is_test, views, created_at, updated_at, expires_at, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '255713000001', ?, ?, ?, ?, ?, ?, ?)`).run(key, extra.school || SOC, extra.round || 'likizo-2026', kind, 'h-' + key, extra.owner || null, extra.name || null,
    JSON.stringify(children), extra.test ? 1 : 0, extra.views || 0, NOW, NOW, NOW + 400 * DAY, extra.ended || null);
  link('FAMAAAAAAAAAAA', 'family', [{ studentId: 'S1', name: 'Amani', cls: 'Class 3' }, { studentId: 'S2', name: 'Neema', cls: 'Class 6' }], { views: 4 });
  link('FAMBBBBBBBBBBB', 'family', [{ studentId: 'S3', name: 'Juma', cls: 'Class 3' }]);
  link('ENDEDAAAAAAAAA', 'family', [{ studentId: 'S9', name: 'Ended', cls: 'Class 3' }], { ended: NOW - 1000, views: 9 });
  link('TESTLINKAAAAAA', 'family', [{ studentId: 'jaribio-1', name: 'Jaribio', cls: 'Class 3' }], { test: true, views: 9 });
  link('OTHERSCHOOLAAA', 'family', [{ studentId: 'X1', name: 'Other', cls: 'Class 4' }], { school: 'mnyore-academy-dampo-map', views: 3 });
  link('TEACHERAAAAAAA', 'teacher', [], { round: 'bank', owner: 'T1', name: 'Rehema' });
  link('TEACHERBBBBBBB', 'teacher', [], { round: 'bank', owner: 'T2', name: 'Baraka' });
  link('OFFICEAAAAAAAA', 'office', [], { round: 'bank' });
  db.prepare(`INSERT INTO kazi_banks (school_id, id, cls, subject, subject_key, language, book, topics, status, teacher_ids, created_at, updated_at)
    VALUES (?, 'bank-class-4-science', 'Class 4', 'Science', 'science', 'en', 'invented.docx', ?, 'approved', ?, ?, ?)`)
    .run(SOC, JSON.stringify([{ id: 't01', chapter: 'Chapter 1', title: 'Plants' }, { id: 't02', chapter: 'Chapter 2', title: 'Water' }]), JSON.stringify([{ id: 'T1', name: 'Rehema', phone: '255712000001' }]), NOW, NOW);
  // Practice: questions 1-2 in "Plants", 3-4 in "Water"; got = how many right.
  let n = 0;
  const practice = (student, cls, daysAgo, right, extra = {}) => {
    const qs = [1, 2, 3, 4].map((i) => ({ n: i, qid: 'q' + i, topic: i < 3 ? 't01' : 't02', section: i < 3 ? 'Plants' : 'Water' }));
    const items = [1, 2, 3, 4].map((i) => ({ n: i, got: right.includes(i) ? 1 : 0, marks: 1, correct: right.includes(i) }));
    db.prepare(`INSERT INTO kazi_practice (school_id, id, student_id, link_key, name, bank_id, cls, subject, topic, year, questions, items, score, total, started_at, sent_at, kind)
      VALUES (?, ?, ?, 'FAMAAAAAAAAAAA', 'x', ?, ?, 'Science', 'mix', 2027, ?, ?, ?, 4, ?, ?, 'quiz')`)
      .run(SOC, 'p' + (++n), student, extra.bank || 'bank-class-4-science', cls, JSON.stringify(qs), JSON.stringify(items), right.length, NOW - daysAgo * DAY, NOW - daysAgo * DAY + 60000);
  };
  return { w, practice };
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
async function pub(w, method, path, body) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.8', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}

test('judge: one piece is "bado mapema"; low marks or marks going down need help; work often = busy', () => {
  const now = NOW; const w = (d, p) => ({ at: now - d * DAY, sent: true, percent: p, wrong: [], subject: 'Science', what: 'practice' });
  assert.equal(judge([w(1, 10)], DEFAULTS, now).early, true);
  assert.equal(judge([w(1, 10)], DEFAULTS, now).help, null);
  assert.ok(judge([w(3, 30), w(1, 40)], DEFAULTS, now).help.low);
  const down = judge([w(9, 95), w(8, 90), w(2, 60), w(1, 55)], DEFAULTS, now);
  assert.equal(down.help.low, false); assert.equal(down.help.down, true); assert.equal(down.help.from, 93); assert.equal(down.help.to, 58);
  assert.equal(judge([w(1, 80), w(2, 80), w(3, 80)], DEFAULTS, now).busy, true);
  assert.equal(judge([w(1, 80), w(2, 80), w(20, 80)], DEFAULTS, now).busy, false);
});

test('Maendeleo card: by class this week; busy, needs help (with the topic), bado mapema, not opened; school only', async () => {
  const { w, practice } = await world();
  practice('S1', 'Class 4', 1, [1]); practice('S1', 'Class 4', 2, [1]); practice('S1', 'Class 4', 3, [1, 2]);
  practice('S2', 'Class 7', 2, [1, 2, 3, 4]);
  practice('S1', 'Class 4', 1, [1, 2, 3, 4], { bank: 'bank-test-invented' }); // a test bank never counts
  const r = await admin(w, 'GET', '/kazi/maendeleo?school=' + SOC);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.deepEqual(d.classes.map((c) => [c.cls, c.children, c.activeWeek, c.opened]), [['Class 4', 2, 1, 1], ['Class 7', 1, 1, 1]]);
  assert.deepEqual(d.busy.map((c) => c.name), ['Amani']);
  assert.equal(d.help.length, 1); assert.equal(d.help[0].name, 'Amani'); assert.equal(d.help[0].low, true);
  assert.equal(d.help[0].topics[0].topic, 'Water');
  assert.deepEqual(d.early.map((c) => c.name), ['Neema']);
  assert.deepEqual(d.notOpened.map((c) => [c.name, c.cls]), [['Juma', 'Class 4']]);
  const all = JSON.stringify(d);
  for (const x of ['Ended', 'Jaribio', 'Other']) assert.equal(all.includes(x), false, x + ' must not show');
  const c = await admin(w, 'GET', '/kazi/maendeleo/child?school=' + SOC + '&s=S1');
  assert.equal(c.status, 200);
  assert.equal(c.data.child.cls, 'Class 4'); assert.deepEqual(c.data.teachers, [{ subject: 'Science', name: 'Rehema' }]);
  assert.equal(c.data.work.length, 3); assert.equal(c.data.subjects[0].practice, 33);
  assert.equal((await admin(w, 'GET', '/kazi/maendeleo/child?school=' + SOC + '&s=X1')).status, 404);
  // The limits are settings.
  const s = await admin(w, 'POST', '/kazi/maendeleo/settings', { lowPct: 30, dropPct: 40 });
  assert.equal(s.data.limits.lowPct, 30);
  assert.equal((await admin(w, 'GET', '/kazi/maendeleo?school=' + SOC)).data.help.length, 0);
  // A teacher (not admin) cannot read the school list.
  const t = await call(worker, w, 'GET', '/kazi/maendeleo?school=' + SOC, { email: 'teacher.socrates@example.com' });
  assert.equal(t.status, 403);
});

test('teacher link: own pupils only (homework, practice, average by subject, weakest topics); another class is refused', async () => {
  const { w, practice } = await world();
  practice('S1', 'Class 4', 1, [1]); practice('S1', 'Class 4', 2, [1, 3]);
  const v = await pub(w, 'GET', '/kazi/t?k=TEACHERAAAAAAA');
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.pupils.length, 1);
  const cl = v.data.pupils[0];
  assert.equal(cl.cls, 'Class 4'); assert.equal(cl.year, 2027);
  assert.deepEqual(cl.children.map((c) => [c.name, c.practice, c.practiceAvg, c.opened]), [['Amani', 2, 38, true], ['Juma', 0, null, false]]);
  assert.equal(cl.weak[0].topic, 'Water');
  const h = await pub(w, 'POST', '/kazi/t/pupil', { k: 'TEACHERAAAAAAA', studentId: 'S1' });
  assert.equal(h.status, 200); assert.equal(h.data.work.length, 2);
  assert.equal((await pub(w, 'POST', '/kazi/t/pupil', { k: 'TEACHERAAAAAAA', studentId: 'S2' })).status, 404);
  // A teacher with no class here sees no pupils and opens no child; the office link shows no pupils list.
  assert.equal((await pub(w, 'GET', '/kazi/t?k=TEACHERBBBBBBB')).data.pupils, undefined);
  assert.equal((await pub(w, 'POST', '/kazi/t/pupil', { k: 'TEACHERBBBBBBB', studentId: 'S1' })).status, 404);
  assert.equal((await pub(w, 'GET', '/kazi/t?k=OFFICEAAAAAAAA')).data.pupils, undefined);
  assert.equal((await pub(w, 'POST', '/kazi/t/pupil', { k: 'OFFICEAAAAAAAA', studentId: 'S1' })).status, 404);
});
