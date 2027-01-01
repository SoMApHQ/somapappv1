// School calendar of the year (Part B 3): made-up people and phones only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { calendarOf, dueOf } from '../src/schoolcal.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');
const TERMS = [
  { name: 'Term I', opens: '2027-01-11', breakCloses: '2027-03-25', breakOpens: '2027-04-05', closes: '2027-06-08' },
  { name: 'Term II', opens: '2027-07-12', breakCloses: '2027-09-10', breakOpens: '2027-09-20', closes: '2027-12-03' },
];

async function world({ terms = true } = {}) {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' }, 'teacher_x@example_com': { role: 'teacher', schoolId: '' } };
  w.rtdb['years/2027/teachers_config'] = { T9: { active: true, teacherType: 'Academic Teacher', classSubjectMappings: [] } };
  w.rtdb['workers/T9/profile'] = { firstName: 'Zawadi', phone: '0712 000 009' };
  if (terms) w.rtdb['years/2027/schoolCalendar/country'] = { country: 'tanzania', year: 2027, terms: TERMS, confirmedAt: 1 };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-01-03T10:00:00');
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
async function withKey(w, key, method, path, body) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.8', 'x-kazi-academic': key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('the academic teacher fills the calendar with the term dates already in, confirms; no SMS; the press is written down', async () => {
  const w = await world();
  await admin(w, 'POST', '/kazi/academic/send', { confirm: true });
  const key = w.env.DB.one("SELECT key FROM kazi_links WHERE kind = 'academic' AND is_test = 0").key;
  const sentBefore = w.sent.length;
  let r = await withKey(w, key, 'GET', '/kazi/calendar?year=2027&school=' + SOC);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.terms.map((t) => t.opens), ['2027-01-11', '2027-07-12']);
  assert.equal(r.data.due.day, '2027-01-10'); assert.equal(r.data.late, false); assert.equal(r.data.confirmedAt, null);
  assert.equal(r.data.viewer.academic, true);
  const events = [
    { kind: 'exam', title: 'Mid-term exams', start: '2027-03-15', end: '2027-03-19' },
    { kind: 'parents', start: '2027-02-20' },
    { kind: 'sports', title: 'Sports day', start: '2027-05-14', end: '2027-05-14' },
  ];
  r = await withKey(w, key, 'POST', '/kazi/calendar', { schoolId: SOC, year: 2027, events, confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.events.map((e) => [e.kind, e.start, e.end, e.title]), [['parents', '2027-02-20', '2027-02-20', "Parents' day"], ['exam', '2027-03-15', '2027-03-19', 'Mid-term exams'], ['sports', '2027-05-14', '2027-05-14', 'Sports day']]);
  assert.ok(r.data.confirmedAt); assert.ok(/Mwalimu wa taaluma/.test(r.data.confirmedBy));
  assert.equal(w.sent.length, sentBefore, 'no SMS');
  const presses = (await admin(w, 'GET', `/kazi/admin?school=${SOC}`)).data.presses;
  assert.ok(presses.some((p) => /Kalenda ya shule 2027 imethibitishwa/.test(p.what)));
  // Saved again without a change: still confirmed and not "changed". A change after confirming is shown.
  const ids = r.data.events.map((e) => ({ ...e }));
  r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: ids });
  assert.equal(r.data.changedAt, null);
  r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: ids.concat([{ kind: 'cultural', start: '2027-10-01' }]) });
  assert.ok(r.data.confirmedAt); assert.ok(r.data.changedAt);
  const c = await calendarOf(w.env, SOC, 2027);
  assert.equal(c.state, 'confirmed'); assert.equal(c.events.length, 4);
});

test('wrong dates are refused in plain words; a teacher may not; late means the country calendar alone', async () => {
  const w = await world();
  let r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', start: '2026-12-01' }] });
  assert.equal(r.status, 400); assert.equal(r.data.code, 'OTHER_YEAR');
  r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', start: '2027-03-10', end: '2027-03-01' }] });
  assert.equal(r.data.code, 'END_BEFORE');
  r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', start: '2027-03' }] });
  assert.equal(r.data.code, 'BAD_DATE');
  r = await call(worker, w, 'GET', '/kazi/calendar?year=2027&school=' + SOC, { email: 'teacher.x@example.com' });
  assert.equal(r.status, 403);
  // Nobody confirmed: waiting before the deadline, late after it (the day before Term I opens).
  assert.equal((await calendarOf(w.env, SOC, 2027)).state, 'waiting');
  await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [{ kind: 'exam', start: '2027-03-15' }] });
  w.env.KAZI_NOW = at('2027-01-11T00:00:01');
  const c = await calendarOf(w.env, SOC, 2027);
  assert.equal(c.state, 'late'); assert.deepEqual(c.events, [], 'late: the country calendar alone');
  assert.equal(c.terms.length, 2);
  assert.deepEqual(dueOf(TERMS, 3).day, '2027-01-08');
});

test('confirming needs the term dates of the year first', async () => {
  const w = await world({ terms: false });
  const r = await admin(w, 'POST', '/kazi/calendar', { year: 2027, events: [], confirm: true });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'NO_TERMS');
});
