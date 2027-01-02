// Ratiba: fully automatic once switched on. Families, links and texts built by the Worker from finance.html's
// snapshots; statuses re-computed at send time; daily cap; whole-send balance; SMS to the director.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runRatiba, nextWeekly } from '../src/ratiba.js';
import { call, makeWorld } from './helpers.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import smsCore from '../../shared/sms_core.js';
import adaFees from '../../shared/ada_fees.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Finance class fees equal to the Ada table (approved), so statements are not held by the class-fee gate.
function approvedFees(year = 2027) {
  const ada = adaFees.staticYear(year);
  return Object.fromEntries(Object.entries(ada.classPlan).map(([cls, p]) => [cls, { feePerYear: ada.plans[p].yearFee }]));
}
async function world(balance = 40) {
  const w = await makeWorld();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  w.rtdb['feesStructure/2027'] = approvedFees();
  if (balance) await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: balance, note: 'test' } });
  return w;
}
const setSwitch = (w, kind, enabled, extra = {}) => call(worker, w, 'POST', '/ratiba/settings', { email: ADMIN, body: { schoolId: SOC, kind, enabled, dailyCap: 450, alertPhone: '0686828732', ...extra } });
const alerts = (w) => w.env.DB.rows("SELECT text FROM messages WHERE ref LIKE 'ratiba:%' ORDER BY rowid").map((r) => r.text);
const sent = (w, purpose) => w.env.DB.rows("SELECT m.msisdn, m.text FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.purpose = ? AND c.created_by = 'auto:ratiba' ORDER BY m.rowid", purpose);
const due = (days) => Date.now() + days * DAY;
const SNAP = (o) => ({ name: 'X', fullName: 'X Y', adm: 'A', cls: 'Class 2', plan: 'Mikupuo 6', fee: 719000, paid: 0, balance: 719000, carry: null, debt: { value: 0 },
  items: [{ label: 'Mkupuo 1', amount: 242000, carry: 0, dueMs: due(20), paid: 0 }], payments: [], transport: null, phone: '', ...o });
async function snapshots(w, items) {
  const r = await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
// The night check compared every copy with Finance at this time (amounts.js); a fee SMS with older amounts is held.
const checked = (w, at) => w.env.DB.sqlite.exec(`UPDATE st_snapshots SET checked_at = ${at}`);
async function family(w) {
  await snapshots(w, [
    { studentId: '-Owes1', adm: 'A1', data: SNAP({ name: 'Amina', fullName: 'AMINA OWES', phone: '0712000001' }) },
    { studentId: '-Paid1', adm: 'A2', data: SNAP({ name: 'Juma', fullName: 'JUMA PAID', paid: 719000, balance: 0, phone: '0712000002' }) },
    // Snapshot made "today" but its first instalment is due in 2 days: at a send 3 days later it is overdue.
    { studentId: '-Soon1', adm: 'A3', data: SNAP({ name: 'Neema', fullName: 'NEEMA SOON', items: [{ label: 'Mkupuo 1', amount: 242000, carry: 0, dueMs: due(2), paid: 0 }], phone: '0712000003' }) },
    { studentId: '-Sib1', adm: 'A4', data: SNAP({ name: 'Baraka', fullName: 'BARAKA OWES', phone: '0712000001 / 0712000009' }) },
  ]);
}

test('plan choice: switched on with a time = sent automatically to every family, links made by the Worker, Maoni in every SMS', async () => {
  const w = await world();
  await family(w);
  const at = Date.now() + 2 * HOUR;
  await setSwitch(w, 'plan_choice', true, { nextAt: at, year: 2027 });
  await runRatiba(w.env, at - 5 * MIN);
  assert.equal(sent(w, 'mpango').length, 0, 'not before its time');
  await runRatiba(w.env, at + MIN);
  const s = sent(w, 'mpango');
  assert.deepEqual(s.map((x) => x.msisdn).sort(), ['255712000001', '255712000002', '255712000003', '255712000009']);
  const both = s.find((x) => x.msisdn === '255712000001');
  assert.match(both.text, /^Socrates School: Ndugu mzazi, chagua jinsi utakavyolipa ada 2027 ya (Amina na Baraka|Baraka na Amina)\. Chagua\/maoni: somapv2i\.com\/mp\/\?k=[A-Za-z0-9]{14}$/);
  assert.ok(s.every((x) => smsCore.countSmsParts(x.text).parts === 1 && /maoni/i.test(x.text)));
  assert.equal(w.env.DB.rows('SELECT * FROM plan_links').length, 4);
  assert.ok(alerts(w).some((t) => /imetumwa: SMS 4 zimefika/.test(t)), 'summary SMS to the director');
  // One-off: it does not repeat.
  await runRatiba(w.env, at + DAY);
  assert.equal(sent(w, 'mpango').length, 4);
});

test('statement: every family that owes anything; status re-computed at the send time; the copies were checked the night before', async () => {
  const w = await world();
  await family(w);
  const at = Date.now() + 3 * DAY; // figures are 3 days old at the send: still sent, brought forward
  await setSwitch(w, 'statement', true, { nextAt: Date.now() + HOUR });
  w.env.DB.sqlite.exec(`UPDATE rt_settings SET next_at = ${at} WHERE kind = 'statement'`);
  checked(w, at - 12 * HOUR);
  await runRatiba(w.env, at + MIN);
  const s = sent(w, 'fee_reminder');
  assert.deepEqual(s.map((x) => x.msisdn).sort(), ['255712000001', '255712000003', '255712000009'], 'the family that paid everything gets nothing');
  const neema = s.find((x) => x.msisdn === '255712000003').text;
  assert.match(neema, /Taarifa ya ada ya Neema: .*lipa 242,000 sasa.*Lipa\/maoni: somapv2i\.com\/s\/\?k=/, 'overdue at the send time');
  assert.ok(s.every((x) => smsCore.countSmsParts(x.text).parts === 1));
});

test('weekly Friday 15:00: only families with something due now; a new learner is included the same week', async () => {
  const w = await world();
  await family(w);
  await setSwitch(w, 'statement_weekly', true);
  const fri = nextWeekly(Date.now() + 3 * DAY);
  await snapshots(w, [{ studentId: '-New1', adm: 'A9', data: SNAP({ name: 'Rehema', fullName: 'REHEMA NEW', paid: 0, balance: 400000, debt: { value: 0 }, items: [{ label: 'Mkupuo 1', amount: 242000, carry: 0, dueMs: due(1), paid: 0 }], phone: '0712000077' }) }]);
  checked(w, fri - 12 * HOUR);
  await runRatiba(w.env, fri - HOUR);
  assert.equal(sent(w, 'fee_reminder').length, 0);
  await runRatiba(w.env, fri + MIN);
  assert.deepEqual(sent(w, 'fee_reminder').map((x) => x.msisdn).sort(), ['255712000003', '255712000077']);
  await runRatiba(w.env, fri + 20 * MIN);
  assert.equal(sent(w, 'fee_reminder').length, 2, 'once per Friday');
});

test('balance too low: nothing sent, SMS with the shortfall; daily cap respected', async () => {
  const w = await world(2);
  await family(w);
  const at = Date.now() + HOUR;
  await setSwitch(w, 'plan_choice', true, { nextAt: at, year: 2027 });
  await runRatiba(w.env, at + MIN);
  assert.equal(sent(w, 'mpango').length, 0);
  assert.ok(alerts(w).some((t) => /HAIJATUMWA: salio la SMS halitoshi\. zinahitajika 4, salio 2, pungufu 2/.test(t)), alerts(w).join(' | '));
  const w2 = await world();
  await family(w2);
  await setSwitch(w2, 'plan_choice', true, { nextAt: at, year: 2027, dailyCap: 3 });
  await runRatiba(w2.env, at + MIN);
  assert.equal(sent(w2, 'mpango').length, 0);
  assert.ok(alerts(w2).some((t) => /kikomo cha siku/.test(t)));
});

test('switched off: no job is made; switched off after it was made: cancelled, nothing sent', async () => {
  const w = await world();
  await family(w);
  const at = Date.now() + HOUR;
  await setSwitch(w, 'statement', false, { nextAt: at });
  await runRatiba(w.env, at + MIN);
  assert.equal(w.env.DB.rows('SELECT * FROM rt_jobs').length, 0);
  await setSwitch(w, 'statement', true, { nextAt: at });
  await runRatiba(w.env, at + MIN);
  assert.equal(sent(w, 'fee_reminder').length, 3);
  const list = await call(worker, w, 'GET', `/ratiba?school=${SOC}`, { email: ADMIN });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.items.find((i) => i.kind === 'statement').last.status, 'sent');
  assert.equal(list.data.families, 4);
  const t = await call(worker, w, 'GET', `/ratiba?school=${SOC}`, { email: 'teacher@example.com' });
  assert.equal(t.status, 403);
});

test('held children (early offer) get no automatic SMS until Finance holds their approved per-child fee', async () => {
  const w = await world();
  await family(w);
  w.env.DB.sqlite.exec(`INSERT INTO rt_holds (school_id, year, student_id, reason, fee, created_at) VALUES ('socrates-school', 2027, '-Soon1', 'early-offer', 609000, 1), ('socrates-school', 2027, '-Sib1', 'early-offer', 690000, 1)`);
  const at = Date.now() + 2 * HOUR;
  await setSwitch(w, 'plan_choice', true, { nextAt: at, year: 2027 });
  await runRatiba(w.env, at + MIN);
  const s = sent(w, 'mpango');
  assert.deepEqual(s.map((x) => x.msisdn).sort(), ['255712000001', '255712000002'], 'Neema and Baraka held; Amina still told');
  assert.ok(!/Baraka/.test(s.find((x) => x.msisdn === '255712000001').text), 'the held sibling is left out of the family SMS');
  // Override approved in Finance: the hold goes by itself.
  w.rtdb['finance/2027/studentFees/-Soon1'] = { feePerYear: 609000, locked: true };
  _resetFirebaseCachesForTests();
  const list = await call(worker, w, 'GET', '/ratiba?school=socrates-school', { email: ADMIN });
  assert.equal(list.data.held, 1, JSON.stringify(list.data).slice(0, 200));
  assert.ok(w.env.DB.rows("SELECT released_at FROM rt_holds WHERE student_id = '-Soon1'")[0].released_at > 0);
});

test('daily cap: 1200 when none is saved; the card can change it and the send time stays', async () => {
  const w = await world();
  const cap = async (kind) => (await call(worker, w, 'GET', `/ratiba?school=${SOC}`, { email: ADMIN })).data.items.find((x) => x.kind === kind);
  assert.equal((await cap('statement')).dailyCap, 1200);
  const at = Date.now() + 5 * HOUR;
  await call(worker, w, 'POST', '/ratiba/settings', { email: ADMIN, body: { schoolId: SOC, kind: 'statement', enabled: true, nextAt: at, year: 2027 } });
  assert.equal((await cap('statement')).dailyCap, 1200);
  const r = await call(worker, w, 'POST', '/ratiba/settings', { email: ADMIN, body: { schoolId: SOC, kind: 'statement', enabled: true, dailyCap: 900, year: 2027 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const it = await cap('statement');
  assert.equal(it.dailyCap, 900);
  assert.equal(it.enabled, true);
  assert.equal(it.nextAt, at);
});

test('class-fee gate: a statement waits while a 2027 class fee in Finance differs from Ada; SMS to the director', async () => {
  const w = await world();
  await family(w);
  const fees = approvedFees();
  fees['Class 4'] = { feePerYear: 820000 }; // still the old figure: not approved yet
  fees['Class 7'] = { feePerYear: 820000 };
  w.rtdb['feesStructure/2027'] = fees;
  _resetFirebaseCachesForTests();
  const at = Date.now() + HOUR;
  await setSwitch(w, 'statement', true, { nextAt: at });
  await runRatiba(w.env, at + MIN);
  assert.equal(sent(w, 'fee_reminder').length, 0, 'nothing sent');
  const job = w.env.DB.rows("SELECT status, hold_reason FROM rt_jobs WHERE switch_key = 'statement'")[0];
  assert.deepEqual([job.status, job.hold_reason], ['held', 'FEES_PENDING']);
  assert.ok(alerts(w).some((t) => /Taarifa imesubiri: ada za darasa 2 bado hazijaidhinishwa/.test(t)), alerts(w).join(' | '));
  // Plan choice (Mpango) is not gated.
  const at2 = Date.now() + 2 * HOUR;
  await setSwitch(w, 'plan_choice', true, { nextAt: at2, year: 2027 });
  await runRatiba(w.env, at2 + MIN);
  assert.ok(sent(w, 'mpango').length > 0);
  // Approved (Finance = Ada) and "Jaribu tena": it goes.
  w.rtdb['feesStructure/2027'] = approvedFees();
  _resetFirebaseCachesForTests();
  const id = w.env.DB.rows("SELECT id FROM rt_jobs WHERE switch_key = 'statement'")[0].id;
  await call(worker, w, 'POST', '/ratiba/decide', { email: ADMIN, body: { schoolId: SOC, id, action: 'retry' } });
  await runRatiba(w.env, Date.now() + 2 * HOUR + 2 * MIN);
  assert.ok(sent(w, 'fee_reminder').length > 0);
});
