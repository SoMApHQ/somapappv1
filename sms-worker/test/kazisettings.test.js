// Kazi: the school's own settings (Part A7). Made-up pupils, teachers and phones only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { runKazi } from '../src/kazi.js';
import { nightAt } from '../src/kazisettings.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const ROUND = 'likizo-2026';
const at = (iso) => Date.parse(iso + '+03:00');
const PAPER = (cls) => ({ title: cls, language: 'en', scaleTo: 100, questions: [
  { n: 1, section: 'Addition', text: 'Add 2 + 3', marks: 25, input: { type: 'number', answer: 5 }, scheme: '5', source: 'invented' },
  { n: 2, section: 'Addition', text: 'Add 1 + 1', marks: 25, input: { type: 'number', answer: 2 }, scheme: '2', source: 'invented' },
] });

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2026/teachers_config'] = {
    T1: { active: true, classSubjectMappings: [{ class: 'Class 3', subjects: ['Math'] }] },
    T2: { active: true, classSubjectMappings: [{ class: 'Class 6', subjects: ['Mathematics'] }] },
    T5: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Mathematics'] }] },
  };
  w.rtdb['workers/T1/profile'] = { firstName: 'Rehema', phone: '0712 000 001' };
  w.rtdb['workers/T2/profile'] = { firstName: 'Juma', phone: '0712 000 002' };
  w.rtdb['workers/T5/profile'] = { firstName: 'Asha', phone: '0712 000 005' };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2026-12-30T10:00:00');
  const now = Date.now();
  const ins = (id, cls) => w.env.DB.sqlite.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?, ?, ?, 'holiday', 2026, ?, 'Mathematics', 'math', ?, 'en', ?, ?, 'draft', '[]', ?, ?)`).run(SOC, id, ROUND, cls, cls, JSON.stringify(PAPER(cls)), JSON.stringify(PAPER(cls)), now, now);
  ins('p3', 'Class 3'); ins('p5', 'Class 5'); ins('p6', 'Class 6');
  const snap = (id, name, cls, phone) => w.env.DB.sqlite.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2026, ?, '{}', ?, ?)")
    .run(SOC, id, now, JSON.stringify({ name, fullName: name, cls, phones: [phone] }));
  snap('S3', 'AMANI TEST', 'Class 3', '255713000003');
  snap('S5', 'NEEMA TEST', 'Class 5', '255713000005');
  snap('S6', 'BARAKA TEST', 'Class 6', '255713000006');
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, round: ROUND, ...body } : undefined });
async function pub(w, method, path, body) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.8', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json().catch(() => null) };
}
const linkOf = (w, kind, phone) => w.env.DB.one('SELECT key FROM kazi_links WHERE kind = ? AND phone = ? AND is_test = 0', kind, phone)?.key;
const familySms = (w) => w.env.DB.sqlite.prepare("SELECT msisdn, text FROM kazi_outbox WHERE kind = 'family'").all();

test('night hours: the default, the school\'s own, and never when from = to', () => {
  assert.equal(nightAt(at('2026-12-30T21:00:00')), true);
  assert.equal(nightAt(at('2026-12-30T06:59:00')), true);
  assert.equal(nightAt(at('2026-12-30T07:00:00')), false);
  assert.equal(nightAt(at('2026-12-30T21:00:00'), { from: '22:00', to: '06:00' }), false);
  assert.equal(nightAt(at('2026-12-30T23:00:00'), { from: '22:00', to: '06:00' }), true);
  assert.equal(nightAt(at('2026-12-30T13:30:00'), { from: '13:00', to: '14:00' }), true, 'a night that does not cross midnight');
  assert.equal(nightAt(at('2026-12-30T03:00:00'), { from: '00:00', to: '00:00' }), false);
});

test('settings: words go into SMS and pages, night hours, paper formats checked, only the admin, another school untouched', async () => {
  const w = await world();
  let r = await admin(w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.school.words.holiday.sw, 'Kazi ya likizo');
  assert.deepEqual(r.data.school.formats['Class 5'], { questions: 45, marks: 1, lastCount: 5, lastMarks: 2, outOf: 100 });
  assert.equal(r.data.school.auto.on, false, 'send by itself starts OFF');
  assert.match(r.data.examples.teacher, /kagua kazi za likizo za wanafunzi wako/, 'the director\'s words by default');

  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { words: { holiday: { sw: 'Kazi ya Krismasi', en: 'Christmas homework' } }, night: { from: '22:00', to: '06:00' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  w.env.KAZI_NOW = at('2026-12-30T21:00:00');
  r = await admin(w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`);
  assert.equal(r.data.night, false, 'the school\'s own night starts at 22:00');
  assert.equal(r.data.kindWord, 'Kazi ya Krismasi');
  assert.match(r.data.examples.teacher, /kagua kazi ya Krismasi ya wanafunzi wako/);
  assert.match(r.data.examples.parent, /Kazi ya Krismasi ya Amani iko hapa/);
  w.env.KAZI_NOW = at('2026-12-30T10:00:00');

  // Formats: "out of" must be a whole multiple of the total; a class can be taken away; an unknown class is refused.
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { formats: { 'Class 2': { questions: 20, marks: 1, lastCount: 0, outOf: 30 } } } });
  assert.equal(r.status, 400); assert.match(r.data.message, /jumla ni 20/);
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { formats: { 'Class 2': { questions: 20, marks: 1, lastCount: 0, outOf: 40 }, 'Class 7': null } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.school.formats['Class 2'], { questions: 20, marks: 1, lastCount: 0, lastMarks: 0, outOf: 40 });
  assert.equal(r.data.school.formats['Class 7'], undefined);
  assert.ok(r.data.school.classes.includes('Class 2'));
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { formats: { Darasa: { questions: 5, marks: 1 } } } });
  assert.equal(r.status, 400);
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { words: { exam: { sw: 'x'.repeat(31) } } } });
  assert.equal(r.status, 400, 'a word is short');

  // Teachers get the school's word; the family page gets the English word.
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  const outT = w.env.DB.sqlite.prepare("SELECT text FROM kazi_outbox WHERE kind = 'teacher'").all();
  assert.ok(outT.length && outT.every((o) => /kazi ya Krismasi/.test(o.text)), JSON.stringify(outT));
  await pub(w, 'POST', '/kazi/t/decide', { k: linkOf(w, 'teacher', '255712000002'), paperId: 'p6', decision: 'approve' });
  await admin(w, 'POST', '/kazi/send', { who: 'parents', confirm: true });
  const f = await pub(w, 'GET', `/kazi/c?k=${linkOf(w, 'family', '255713000006')}`);
  assert.equal(f.status, 200, JSON.stringify(f.data));
  assert.equal(f.data.words.holiday, 'Christmas homework');
  assert.equal(f.data.children[0].papers[0].kindWord, 'Christmas homework');
  assert.deepEqual(f.data.children[0].papers[0].scale, { factor: 2, to: 100 }, 'a paper with its own number keeps it');

  // Another school and a non-admin cannot change them.
  w.rtdb.users['teacher_x@example_com'] = { role: 'teacher', schoolId: '' };
  r = await call(worker, w, 'POST', '/kazi/school-settings', { email: 'teacher.x@example.com', body: { schoolId: SOC, settings: { night: { from: '01:00', to: '02:00' } } } });
  assert.equal(r.status, 403);
  assert.equal(w.env.DB.one("SELECT COUNT(*) AS n FROM kazi_rounds WHERE round = 'kazi-school' AND school_id != ?", SOC).n, 0);
});

test('send to parents by itself: OFF by default, needs confirm, never at night, at its hour only approved or no-answer papers, a returned paper never, never twice', async () => {
  const w = await world();
  let r = await admin(w, 'POST', '/kazi/school-settings', { settings: { auto: { on: true, hour: '16:00' } } });
  assert.equal(r.status, 400, 'turning it on needs confirm'); assert.equal(r.data.code, 'BAD_SETTING');
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { auto: { on: true, hour: '21:00' } }, confirm: true });
  assert.equal(r.status, 400, 'not in the night hours');
  // Teachers get their SMS (the director's press); Juma approves Class 6, Rehema returns Class 3, Asha never answers (Class 5).
  await admin(w, 'POST', '/kazi/send', { who: 'teachers', confirm: true });
  await pub(w, 'POST', '/kazi/t/decide', { k: linkOf(w, 'teacher', '255712000002'), paperId: 'p6', decision: 'approve' });
  await pub(w, 'POST', '/kazi/t/decide', { k: linkOf(w, 'teacher', '255712000001'), paperId: 'p3', decision: 'return', reason: 'Question 2 is wrong' });
  // Still OFF: nothing goes at 16:10.
  let out = await runKazi(w.env, at('2026-12-30T16:10:00'));
  assert.equal(familySms(w).length, 0, 'OFF: nothing to parents');
  r = await admin(w, 'POST', '/kazi/school-settings', { settings: { auto: { on: true, hour: '16:00' } }, confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.school.auto.on, true);
  out = await runKazi(w.env, at('2026-12-30T15:00:00'));
  assert.equal(familySms(w).length, 0, 'not before its hour');
  w.env.KAZI_NOW = at('2026-12-30T16:10:00');
  out = await runKazi(w.env, at('2026-12-30T16:10:00'));
  let fam = familySms(w);
  assert.deepEqual(fam.map((x) => x.msisdn), ['255713000006'], 'only the approved class: ' + JSON.stringify(out));
  // The second SMS and "no answer" for Class 5 (the next day), then its hour again: Class 5 goes, Class 3 (returned) never.
  await runKazi(w.env, at('2026-12-31T08:00:00'));
  await runKazi(w.env, at('2026-12-31T11:00:00'));
  assert.equal(w.env.DB.one("SELECT no_answer FROM kazi_papers WHERE id = 'p5'").no_answer, 1);
  w.env.KAZI_NOW = at('2026-12-31T16:05:00');
  await runKazi(w.env, at('2026-12-31T16:05:00'));
  await runKazi(w.env, at('2026-12-31T16:15:00'));
  fam = familySms(w);
  assert.deepEqual(fam.map((x) => x.msisdn).sort(), ['255713000005', '255713000006'], 'no-answer class goes; returned never; nobody twice');
  const pr = await admin(w, 'GET', `/kazi/admin?school=${SOC}&round=${ROUND}`);
  assert.ok(pr.data.presses.some((p) => /kwa yenyewe/.test(p.by) && /Tuma kwa wazazi/.test(p.what)), JSON.stringify(pr.data.presses));
  assert.ok(pr.data.presses.some((p) => /Tuma kwa wazazi kwa yenyewe: ON saa 16:00/.test(p.what)), 'turning it on is written down');
  // OFF again: nothing more.
  await admin(w, 'POST', '/kazi/school-settings', { settings: { auto: { on: false, hour: '16:00' } } });
  w.env.DB.sqlite.prepare("UPDATE kazi_papers SET status = 'approved' WHERE id = 'p3'").run();
  await runKazi(w.env, at('2027-01-01T16:10:00'));
  assert.equal(familySms(w).length, 2);
});
