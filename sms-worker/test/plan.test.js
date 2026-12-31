// "Chagua jinsi ya kulipa ada": links, parent choices, approvals hand-over, Head of Finance alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { flushPlanAlert } from '../src/plan.js';
import { _resetFinanceFeesCache } from '../src/finance_fees.js';
import { createFirebaseReader } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';
import smsCore from '../../shared/sms_core.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const HF = '-HeadFinanceW3z';
const EAT = 3 * 3600 * 1000;
const at = (iso) => Date.parse(iso + '+03:00');
const Y = 2026; // the year of this test's own dates (Dec 2026 to Jan 2027), not the real clock

async function world({ balance = 30 } = {}) {
  const w = await makeWorld();
  _resetFinanceFeesCache();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  const hf = { profile: { role: 'head_finance', fullNameUpper: 'REHEMA TEST', phone: '0755 444 555', active: true } };
  for (const yy of [Y, Y + 1]) { w.rtdb[`years/${yy}/workers`] = { [HF]: hf }; }
  if (balance) {
    const r = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: balance, note: 'test' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  return w;
}
async function pub(w, method, path, body, later = []) {
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.2.2.2', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json() };
}
const FAM = [{ ref: '0686828732', children: [{ studentId: '-OaUxBeVSWOTDLy8LHPf', name: 'SHABANI JUMA MFUNDO', cls: 'Class 5' }, { studentId: '-Oa-HF3FM-F2hXXNCm1X', name: 'William Zawadi', cls: 'Class 6' }] }];
async function link(w, families = FAM, extra = {}) {
  const r = await call(worker, w, 'POST', '/plan/links', { email: ADMIN, body: { schoolId: SOC, year: 2027, families, ...extra } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.keys[0].key;
}

test('only the Socrates admin (or HQ) makes links; the page shows only the plans Ada allows per class', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w);
  const v = await pub(w, 'GET', `/plan?k=${k}`);
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.open, true);
  const [shabani, william] = v.data.children;
  assert.equal(shabani.name, 'Shabani');
  assert.deepEqual(shabani.options.map((o) => o.id), ['inst', 'monthly', 'twice', 'early']);
  assert.equal(shabani.options[0].total, 854000);
  assert.deepEqual(william.options.map((o) => o.id), ['inst', 'early'], 'exam class: never monthly or mara 2');
  assert.equal(JSON.stringify(v.data).includes('0686828732'), false, 'the page never shows the phone');
  const bad = await pub(w, 'GET', '/plan?k=AAAAAAAAAAAAAA');
  assert.equal(bad.status, 404);
});

test('choices: default and lipa yote need no approval; monthly waits for the Head of Finance; exam class cannot take monthly', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w);
  let r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'inst' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.children[0].choice.status, 'default');
  r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-Oa-HF3FM-F2hXXNCm1X', choice: 'monthly' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'NOT_OFFERED');
  r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-Oa-HF3FM-F2hXXNCm1X', choice: 'early' });
  assert.equal(r.data.children[1].choice.status, 'early');
  r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  assert.equal(r.data.children[0].choice.status, 'pending');
  const adm = await call(worker, w, 'GET', `/plan/admin?school=${SOC}&year=2027`, { email: ADMIN });
  assert.equal(adm.status, 200, JSON.stringify(adm.data));
  assert.deepEqual(adm.data.pending.map((p) => [p.studentId, p.choice, p.version]), [['-OaUxBeVSWOTDLy8LHPf', 'monthly', 2]]);
  r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  assert.equal(r.status, 200);
});

test('after 15 December lipa yote is gone; after 10 January choosing is closed', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-16T08:00:00');
  const k = await link(w);
  let v = await pub(w, 'GET', `/plan?k=${k}`);
  assert.deepEqual(v.data.children[0].options.map((o) => o.id), ['inst', 'monthly', 'twice']);
  let r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'early' });
  assert.equal(r.data.code, 'NOT_OFFERED');
  w.env.PLAN_NOW = at('2027-01-11T00:00:01');
  v = await pub(w, 'GET', `/plan?k=${k}`);
  assert.equal(v.data.open, false);
  r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'twice' });
  assert.equal(r.data.code, 'CLOSED');
});

test('queued + approved: the parent gets one SMS; after approval the choice is locked (maoni only)', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w);
  await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'twice' });
  let q = await call(worker, w, 'POST', '/plan/queued', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: '-OaUxBeVSWOTDLy8LHPf', version: 1, approvalId: '-P9abcAPPROVAL' }] } });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  const wrong = await call(worker, w, 'POST', '/plan/decided', { email: ADMIN, body: { schoolId: SOC, year: 2027, studentId: '-OaUxBeVSWOTDLy8LHPf', approvalId: '-P9other', decision: 'approved' } });
  assert.equal(wrong.data.skipped, 'NOT_THIS_APPROVAL');
  const ok = await call(worker, w, 'POST', '/plan/decided', { email: ADMIN, body: { schoolId: SOC, year: 2027, studentId: '-OaUxBeVSWOTDLy8LHPf', approvalId: '-P9abcAPPROVAL', decision: 'approved' } });
  assert.equal(ok.data.status, 'approved', JSON.stringify(ok.data));
  const sms = w.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'mpango:%'");
  assert.equal(sms.length, 1);
  assert.equal(sms[0].msisdn, '255686828732');
  assert.match(sms[0].text, /^Socrates School: Mpango wa ada 2027 wa Shabani umethibitishwa: mara 2/);
  assert.equal(smsCore.countSmsParts(sms[0].text).parts, 1);
  const again = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'inst' });
  assert.equal(again.data.code, 'ALREADY_APPROVED');
  const note = await pub(w, 'POST', '/plan/note', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', text: 'Naomba nilipe tarehe 20 badala ya 10.' });
  assert.equal(note.status, 200, JSON.stringify(note.data));
  const adm = await call(worker, w, 'GET', `/plan/admin?school=${SOC}&year=2027`, { email: ADMIN });
  assert.equal(adm.data.notes[0].text, 'Naomba nilipe tarehe 20 badala ya 10.');
  assert.equal(adm.data.notes[0].phone, '0686 *** 732');
});

test('Head of Finance alert: at once in the day, then at most every 4 hours, never at night; her number from the worker record', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T09:00:00');
  const k = await link(w);
  await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  const fin = () => w.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'mpangofin:%'");
  assert.equal(fin().length, 1);
  assert.equal(fin()[0].msisdn, '255755444555');
  assert.equal(fin()[0].text, 'Socrates School: Mpango wa ada 2027: wazazi 1 wanasubiri idhini. Fungua: somapv2i.com/Todashboardhtml/approvals.html');
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  await pub(w, 'POST', '/plan/note', { k, text: 'Swali kuhusu mara 2.' });
  assert.equal(fin().length, 1, 'held: less than 4 hours');
  const fb = createFirebaseReader(w.env);
  assert.equal((await flushPlanAlert(w.env, fb, SOC, at('2026-12-13T13:01:00'))).status, 'SENT');
  assert.match(fin()[1].text, /maoni mapya 1/);
  await pub(w, 'POST', '/plan/note', { k, text: 'Na swali jingine.' });
  assert.equal((await flushPlanAlert(w.env, fb, SOC, at('2026-12-13T22:00:00'))).status, 'HELD_NIGHT');
  assert.equal((await flushPlanAlert(w.env, fb, SOC, at('2026-12-14T06:05:00'))).status, 'SENT');
});

test('preview links store nothing; a teacher cannot read the choices', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w, FAM, { preview: true });
  const r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  assert.equal(r.data.code, 'PREVIEW');
  w.rtdb['users/teacher_soc@example_com'] = { role: 'teacher', schoolId: '' };
  w.rtdb.users['teacher_soc@example_com'] = { role: 'teacher', schoolId: '' };
  const t = await call(worker, w, 'GET', `/plan/admin?school=${SOC}&year=2027`, { email: 'teacher.soc@example.com' });
  assert.equal(t.status, 403);
});

test('a test link: the Head of Finance alert goes to the TESTER, marked JARIBIO; Rehema gets nothing', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w, [{ ...FAM[0], ref: 'test:0686828732' }]);
  const r = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  assert.equal(r.data.children[0].choice.status, 'pending');
  assert.equal(w.env.DB.rows("SELECT * FROM messages WHERE ref LIKE 'mpangofin:%'").length, 0, 'nothing to the Head of Finance');
  const t = w.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'mpangotest:%'");
  assert.equal(t.length, 1);
  assert.equal(t[0].msisdn, '255686828732');
  assert.equal(t[0].text, 'Socrates School: JARIBIO - Mpango wa ada 2027: wazazi 1 wanasubiri idhini. Fungua: somapv2i.com/Todashboardhtml/approvals.html');
});

test('rejected: the parent is told the child stays on the class default, and may choose again', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const k = await link(w);
  await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'twice' });
  await call(worker, w, 'POST', '/plan/queued', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: '-OaUxBeVSWOTDLy8LHPf', version: 1, approvalId: '-P9rej' }] } });
  const r = await call(worker, w, 'POST', '/plan/decided', { email: ADMIN, body: { schoolId: SOC, year: 2027, studentId: '-OaUxBeVSWOTDLy8LHPf', approvalId: '-P9rej', decision: 'rejected' } });
  assert.equal(r.data.status, 'rejected');
  const sms = w.env.DB.rows("SELECT text FROM messages WHERE ref LIKE 'mpango:%'");
  assert.equal(sms.length, 1);
  assert.equal(sms[0].text, `Socrates School: Mpango wa mara 2 wa Shabani (ada 2027) haukukubaliwa. Anabaki: mikupuo 6. Chagua tena/maoni: somapv2i.com/mp/?k=${k}`);
  assert.equal(smsCore.countSmsParts(sms[0].text).parts, 1);
  const again = await pub(w, 'POST', '/plan/choose', { k, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly' });
  assert.equal(again.data.children[0].choice.status, 'pending');
});

test('carry from earlier years travels with the child to the parent page', async () => {
  const w = await world();
  w.env.PLAN_NOW = at('2026-12-13T10:00:00');
  const fam = [{ ref: '0712000111', children: [{ studentId: '-OhiSCNFWP9p_NZB9JJ9', name: 'ETHAN RICHARD VICENT', cls: 'Class 2', carry: { amount: 20000, fromYear: 2026, asOf: 1797000000000 } }] }];
  const k = await link(w, fam);
  const v = await pub(w, 'GET', `/plan?k=${k}`);
  assert.deepEqual(v.data.children[0].carry, { amount: 20000, fromYear: 2026, asOf: 1797000000000 });
});
