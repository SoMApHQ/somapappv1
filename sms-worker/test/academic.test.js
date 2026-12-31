// Academic dashboard (Part A6): made-up teachers and numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const at = (iso) => Date.parse(iso + '+03:00');

async function world() {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.env.KAZI_TEST_PHONES = '0686000001';
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['years/2027/teachers_config'] = {
    T9: { active: true, teacherType: 'Academic Teacher', classSubjectMappings: [] },
    T1: { active: true, teacherType: 'Teacher', classSubjectMappings: [{ class: 'Class 3', subjects: ['Science'] }] },
  };
  w.rtdb['workers/T9/profile'] = { firstName: 'Zawadi', phone: '0712 000 009' };
  w.rtdb['workers/T1/profile'] = { firstName: 'Rehema', phone: '0712 000 001' };
  w.sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    for (const r of body.recipients || []) w.sent.push({ to: r.to || r, text: body.message || r.message });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + Math.random(), status: 'queued', units: 1 })) } } };
  };
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 100, note: 'test' } });
  w.env.KAZI_NOW = at('2027-01-05T10:00:00');
  return w;
}
const admin = (w, method, path, body) => call(worker, w, method, path, { email: ADMIN, body: body ? { schoolId: SOC, ...body } : undefined });
async function ak(w, key, method, path, body) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.9.9.7', 'x-kazi-academic': key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}

test('the academic link: sent only on the director\'s press (once), a test copy only to the test phone', async () => {
  const w = await world();
  const list = await admin(w, 'GET', '/kazi/academic?school=' + SOC);
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.deepEqual(list.data.people.map((p) => [p.name, p.sentAt]), [['Zawadi', 0]]);
  assert.equal(w.sent.length, 0, 'nothing is sent by itself');
  assert.equal((await admin(w, 'POST', '/kazi/academic/send', {})).status, 400);
  const t = await admin(w, 'POST', '/kazi/academic/send', { confirm: true, test: true });
  assert.equal(t.status, 200); assert.equal(w.sent.length, 1); assert.equal(w.sent[0].to, '+255686000001'); assert.ok(/JARIBIO/.test(w.sent[0].text));
  const r = await admin(w, 'POST', '/kazi/academic/send', { confirm: true });
  assert.equal(r.data.queued, 1); assert.equal(w.sent.length, 2); assert.equal(w.sent[1].to, '+255712000009');
  assert.ok(/academic\.html\?ak=[A-Za-z0-9]{14}/.test(w.sent[1].text));
  assert.equal((await admin(w, 'POST', '/kazi/academic/send', { confirm: true })).data.queued, 0, 'never twice');
  const presses = (await admin(w, 'GET', '/kazi/academic?school=' + SOC)).data.presses;
  assert.equal(presses.length, 3); assert.equal(presses[0].by, ADMIN);
});

test('with the link: the Kazi and Maendeleo cards of that school only; admin-only things refused; checked on every call', async () => {
  const w = await world();
  await admin(w, 'POST', '/kazi/academic/send', { confirm: true });
  const key = w.env.DB.one("SELECT key FROM kazi_links WHERE kind = 'academic' AND is_test = 0").key;
  // Cards: allowed, and always the link's own school (a schoolId of another school is ignored).
  const k = await ak(w, key, 'GET', '/kazi/admin?school=mnyore-academy-dampo-map');
  assert.equal(k.status, 200, JSON.stringify(k.data)); assert.equal(k.data.viewer.academic, true); assert.equal(k.data.viewer.name, 'Zawadi');
  assert.equal((await ak(w, key, 'GET', '/kazi/maendeleo?school=' + SOC)).status, 200);
  assert.equal((await ak(w, key, 'GET', '/kazi/banks?school=' + SOC)).status, 200);
  const books = await ak(w, key, 'GET', '/kazi/books?school=' + SOC);
  assert.equal(books.status, 200); assert.equal(books.data.reader.canSwitch, false);
  // A press by the academic teacher is written with the name.
  await ak(w, key, 'POST', '/kazi/test', { schoolId: SOC, round: 'nothing', phone: '0686000001' });
  // Never: HQ, campaigns, family links, book kind, the reader switch, sending the academic link.
  for (const [m, p] of [['GET', '/hq/overview'], ['POST', '/campaigns/start'], ['POST', '/kazi/family'], ['POST', '/kazi/books/kind'], ['POST', '/kazi/books/reader'], ['POST', '/kazi/academic/send'], ['GET', '/kazi/academic']]) {
    assert.equal((await ak(w, key, m, p + (m === 'GET' ? '?school=' + SOC : ''), m === 'POST' ? { schoolId: SOC, confirm: true } : null)).status, 403, p);
  }
  // A wrong key: nothing.
  assert.equal((await ak(w, 'AAAAAAAAAAAAAA', 'GET', '/kazi/admin?school=' + SOC)).status, 404);
  // No longer the academic teacher this year: refused at once.
  w.rtdb['years/2027/teachers_config'].T9.teacherType = 'Teacher';
  _resetFirebaseCachesForTests();
  assert.equal((await ak(w, key, 'GET', '/kazi/admin?school=' + SOC)).status, 403);
  w.rtdb['years/2027/teachers_config'].T9.teacherType = 'Academic Teacher';
  _resetFirebaseCachesForTests();
  // An ended link: nothing.
  w.env.DB.sqlite.prepare("UPDATE kazi_links SET ended_at = 1 WHERE key = ?").run(key);
  assert.equal((await ak(w, key, 'GET', '/kazi/admin?school=' + SOC)).status, 404);
});
