// "Kazi mpya" (Part A8): made-up book questions, pupils and phones only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');
const Q = (n, topic, extra = {}) => ({ text: `Add ${n} + ${n}`, marks: 2, input: { type: 'number', answer: n * 2 }, scheme: String(n * 2), source: `invented p${n}`, ...extra });

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' }, 'teacher_x@example_com': { role: 'teacher', schoolId: '' } };
  w.rtdb['years/2027/teachers_config'] = {
    T5: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Science'] }] },
    T9: { active: true, teacherType: 'Academic Teacher', classSubjectMappings: [] },
  };
  w.rtdb['workers/T5/profile'] = { firstName: 'Asha', phone: '0712 000 005' };
  w.rtdb['workers/T9/profile'] = { firstName: 'Zawadi', phone: '0712 000 009' };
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
  const db = w.env.DB.sqlite;
  db.prepare(`INSERT INTO kazi_banks (school_id, id, cls, subject, subject_key, language, topics, status, released_at, created_at, updated_at) VALUES (?, 'bank-c5-sci', 'Class 5', 'Science', 'science', 'en', ?, 'approved', ?, ?, ?)`)
    .run(SOC, JSON.stringify([{ id: 't01', title: 'Plants' }, { id: 't02', title: 'Water' }]), now, now, now);
  for (let i = 1; i <= 60; i++) {
    const q = Q(i, i <= 50 ? 't01' : 't02', i === 3 ? { figure: 'pic:leaf.png' } : {});
    db.prepare('INSERT INTO kazi_bank_questions (school_id, bank_id, qid, n, topic, q, original, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(SOC, 'bank-c5-sci', 'q' + i, i, q.topic || (i <= 50 ? 't01' : 't02'), JSON.stringify(q), JSON.stringify(q), now);
  }
  db.prepare("INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES ('PICBANKAAAAAAAAAAAAA', ?, 'bank-c5-sci', 'leaf.png', 'image/png', ?, 3, ?)").run(SOC, Buffer.from([1, 2, 3]), now);
  db.prepare("INSERT INTO st_snapshots (school_id, year, student_id, data, made_at, brief) VALUES (?, 2027, 'S5', '{}', ?, ?)").run(SOC, now, JSON.stringify({ name: 'NEEMA TEST', fullName: 'NEEMA TEST', cls: 'Class 5', phones: ['255713000005'] }));
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
async function pub(w, method, path, body, headers = {}) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.6', ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json().catch(() => null) };
}
const linkOf = (w, kind, phone) => w.env.DB.one('SELECT key FROM kazi_links WHERE kind = ? AND phone = ? AND is_test = 0', kind, phone)?.key;

test('Kazi mpya: drafts from chosen topics in the class format, no SMS, pictures go with the paper, then teachers approve and parents receive', async () => {
  const w = await world();
  let r = await admin(w, 'GET', `/kazi/new?school=${SOC}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.banks.map((b) => [b.id, b.topics.map((t) => t.questions)]), [['bank-c5-sci', [50, 10]]]);
  const opensAt = at('2027-01-06T08:00:00'); const closesAt = at('2027-01-09T18:00:00');
  r = await admin(w, 'POST', '/kazi/new', { kind: 'weekend', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci', topics: ['t01'] }] });
  assert.equal(r.status, 400, 'confirm first');
  r = await admin(w, 'POST', '/kazi/new', { kind: 'weekend', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci', topics: ['t01'] }], confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const round = r.data.round;
  assert.match(round, /^weekend-20270105\d{4}$/);
  assert.equal(r.data.papers[0].questions, 45, 'Class 5 format: 45 questions');
  assert.equal(r.data.papers[0].total, 50, '40 x 1 + 5 x 2');
  assert.equal(w.sent.length, 0, 'no SMS when the paper is made');
  const p = w.env.DB.one('SELECT * FROM kazi_papers WHERE round = ?', round);
  assert.equal(p.status, 'draft'); assert.equal(p.kind, 'weekend'); assert.equal(Number(p.year), 2027);
  const qs = JSON.parse(p.paper).questions;
  assert.ok(qs.every((q) => q.topic === 't01'), 'only the chosen topic');
  assert.ok(qs.some((q) => q.figure === 'pic:leaf.png') ? w.env.DB.one('SELECT COUNT(*) AS n FROM kazi_pictures WHERE paper_id = ?', p.id).n === 1 : true, 'its picture is copied');
  // A second press in the same minute adds nothing.
  r = await admin(w, 'POST', '/kazi/new', { kind: 'weekend', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci', topics: ['t01'] }], confirm: true });
  assert.equal(r.data.already, true);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM kazi_papers WHERE round = ?', round).n, 1);
  // The usual flow: teachers (press), approve, parents (press) on the family's one link.
  const card = await admin(w, 'GET', `/kazi/admin?school=${SOC}&round=${round}`);
  assert.equal(card.data.kindWord, 'Kazi ya wikendi');
  assert.equal(card.data.settings.closesAt, closesAt);
  r = await admin(w, 'POST', '/kazi/send', { round, who: 'teachers', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await admin(w, 'POST', '/kazi/pump', { round });
  assert.ok(w.sent.some((m) => /kagua kazi ya wikendi/.test(m.text)), JSON.stringify(w.sent));
  r = await pub(w, 'POST', '/kazi/t/decide', { k: linkOf(w, 'teacher', '255712000005'), paperId: p.id, decision: 'approve' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  w.env.KAZI_NOW = at('2027-01-06T09:00:00');
  r = await admin(w, 'POST', '/kazi/send', { round, who: 'parents', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 1);
  const f = await pub(w, 'GET', `/kazi/c?k=${linkOf(w, 'family', '255713000005')}`);
  assert.equal(f.status, 200, JSON.stringify(f.data));
  const paper = f.data.children[0].papers.find((x) => x.id === p.id);
  assert.ok(paper, 'on the family link');
  assert.equal(paper.kindWord, 'Weekend homework');
  assert.deepEqual(paper.scale, { factor: 2, to: 100 });
  // Those questions do not show in practice while the weekend homework is open: a second Kazi mpya cannot take them again.
  r = await admin(w, 'POST', '/kazi/new', { kind: 'homework', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci', topics: ['t01'] }], confirm: true });
  assert.ok(r.status === 409 || (r.status === 200 && r.data.papers[0].questions <= 5), 'open homework questions are not used twice: ' + JSON.stringify(r.data));
});

test('Kazi mpya: a ready paper, checks, the academic teacher may, a teacher may not', async () => {
  const w = await world();
  const opensAt = at('2027-01-06T08:00:00'); const closesAt = at('2027-01-07T18:00:00');
  let r = await admin(w, 'POST', '/kazi/new', { kind: 'homework', opensAt: closesAt, closesAt: opensAt, items: [{ bankId: 'bank-c5-sci' }], confirm: true });
  assert.equal(r.status, 400, 'closing after opening');
  r = await admin(w, 'POST', '/kazi/new', { kind: 'exam', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci' }], confirm: true });
  assert.equal(r.status, 400, 'an exam is not made here');
  r = await admin(w, 'POST', '/kazi/new', { kind: 'homework', opensAt, closesAt, items: [{ bankId: 'nope' }], confirm: true });
  assert.equal(r.status, 404);
  r = await admin(w, 'POST', '/kazi/new', { kind: 'homework', opensAt, closesAt, items: [{ bankId: 'bank-c5-sci', topics: ['t02'], count: 8 }], confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.papers[0].questions, 8);
  const first = r.data.papers[0].id;
  // A teacher may not.
  r = await call(worker, w, 'POST', '/kazi/new', { email: 'teacher.x@example.com', body: { schoolId: SOC, kind: 'homework', opensAt, closesAt, items: [{ paperId: first }], confirm: true } });
  assert.equal(r.status, 403);
  // The academic teacher (her private link) may: a ready paper copied into a new round; the old one unchanged.
  r = await admin(w, 'POST', '/kazi/academic/send', { confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ak = linkOf(w, 'academic', '255712000009');
  assert.ok(ak);
  w.env.KAZI_NOW = at('2027-01-05T10:05:00');
  r = await pub(w, 'POST', '/kazi/new', { schoolId: SOC, kind: 'weekend', opensAt, closesAt, items: [{ paperId: first }], confirm: true }, { 'x-kazi-academic': ak });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.notEqual(r.data.papers[0].id, first);
  assert.equal(r.data.papers[0].questions, 8);
  assert.equal(w.env.DB.one('SELECT status FROM kazi_papers WHERE id = ?', first).status, 'draft', 'the ready paper is not touched');
  const presses = (await admin(w, 'GET', `/kazi/admin?school=${SOC}`)).data.presses;
  assert.ok(presses.some((x) => /Mwalimu wa taaluma/.test(x.by) && /Kazi mpya/.test(x.what)), JSON.stringify(presses));
});
