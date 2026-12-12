// Ratiba: scheduled automatic sends with switch, OK, conditions, freshness, cap and balance.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runRatiba } from '../src/ratiba.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

async function world(balance = 40) {
  const w = await makeWorld();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  if (balance) await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: balance, note: 'test' } });
  return w;
}
const sw = (w, kind, enabled, extra = {}) => call(worker, w, 'POST', '/hq/ratiba/settings', { email: HQ, body: { schoolId: SOC, kind, enabled, dailyCap: 400, alertPhone: '0686828732', ...extra } });
const alerts = (w) => w.env.DB.rows("SELECT text FROM messages WHERE ref LIKE 'ratiba:%' ORDER BY created_at, rowid").map((r) => r.text);
const sentTo = (w, purpose) => w.env.DB.rows('SELECT m.msisdn, m.text FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.purpose = ? AND m.ref NOT LIKE \'ratiba:%\' ORDER BY m.rowid', purpose);
async function planJob(w, sendAt, n = 3) {
  const c = await call(worker, w, 'POST', '/ratiba/create', { email: ADMIN, body: { schoolId: SOC, kind: 'plan_choice', sendAt, title: 'Mpango wa ada 2027 (wazazi wote)', year: 2027 } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const messages = Array.from({ length: n }, (_, i) => ({ phone: `07120000${10 + i}`, text: `Socrates School: Ndugu mzazi, chagua jinsi utakavyolipa ada 2027 ya Mtoto${i}: somapv2i.com/mp/?k=Ab3dE5gH7jK9m${i}`, ref: 'mpango-2027' }));
  const m = await call(worker, w, 'POST', '/ratiba/messages', { email: ADMIN, body: { schoolId: SOC, id: c.data.id, messages, done: true } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  return c.data.id;
}
const job = (w, id) => w.env.DB.one('SELECT * FROM rt_jobs WHERE id = ?', id);

test('switch off: nothing is sent, the director gets one SMS saying why', async () => {
  const w = await world();
  const t0 = Date.now() + 2 * HOUR;
  const id = await planJob(w, t0);
  await sw(w, 'plan_choice', false);
  await runRatiba(w.env, t0 + MIN);
  await runRatiba(w.env, t0 + 11 * MIN);
  assert.equal(job(w, id).status, 'held');
  assert.equal(job(w, id).hold_reason, 'SWITCHED_OFF');
  assert.equal(sentTo(w, 'mpango').length, 0);
  assert.equal(alerts(w).length, 1);
  assert.match(alerts(w)[0], /HAIJATUMWA: swichi yake imezimwa/);
});

test('needs OK: reminder 30 minutes before; no OK at the time = held; OK before the time = sent at the time', async () => {
  const w = await world();
  const t0 = Date.now() + 2 * HOUR;
  const id = await planJob(w, t0);
  await sw(w, 'plan_choice', true);
  await runRatiba(w.env, t0 - 25 * MIN);
  assert.match(alerts(w)[0], /inasubiri OK yako/);
  await runRatiba(w.env, t0 + MIN);
  assert.equal(job(w, id).hold_reason, 'NO_OK');
  assert.equal(sentTo(w, 'mpango').length, 0);
  // A second job, OK'd in time, goes at its time.
  const id2 = await planJob(w, t0 + HOUR);
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id: id2, action: 'ok' } });
  await runRatiba(w.env, t0 + HOUR - MIN);
  assert.equal(job(w, id2).status, 'scheduled', 'not before its time');
  await runRatiba(w.env, t0 + HOUR + MIN);
  assert.equal(job(w, id2).status, 'sent');
  assert.equal(sentTo(w, 'mpango').length, 3);
});

test('an OK after the time does not send by itself; "Tuma sasa" does', async () => {
  const w = await world();
  const t0 = Date.now() + HOUR;
  const id = await planJob(w, t0);
  await sw(w, 'plan_choice', true);
  await runRatiba(w.env, t0 + MIN);
  assert.equal(job(w, id).hold_reason, 'NO_OK');
  w.env.DB.sqlite.exec(`UPDATE rt_jobs SET ok_at = ${t0 + 5 * MIN} WHERE id = '${id}'`);
  w.env.DB.sqlite.exec(`UPDATE rt_jobs SET status = 'scheduled', hold_reason = NULL WHERE id = '${id}'`);
  await runRatiba(w.env, t0 + 10 * MIN);
  assert.equal(job(w, id).hold_reason, 'OK_LATE');
  assert.equal(sentTo(w, 'mpango').length, 0);
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id, action: 'send_now' } });
  await runRatiba(w.env, Date.now() + 1000);
  assert.equal(job(w, id).status, 'sent');
});

test('balance too low: nothing sent, the director is told; daily cap respected', async () => {
  const w = await world(2);
  const t0 = Date.now() + HOUR;
  const id = await planJob(w, t0, 5);
  await sw(w, 'plan_choice', true);
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id, action: 'ok' } });
  await runRatiba(w.env, t0 + MIN);
  assert.equal(job(w, id).hold_reason, 'LOW_BALANCE');
  assert.equal(sentTo(w, 'mpango').length, 0);
  assert.ok(alerts(w).some((t) => /salio la SMS halitoshi/.test(t)));
  const w2 = await world(40);
  const id2 = await planJob(w2, t0, 5);
  await sw(w2, 'plan_choice', true, { dailyCap: 3 });
  await call(worker, w2, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id: id2, action: 'ok' } });
  await runRatiba(w2.env, t0 + MIN);
  assert.equal(job(w2, id2).hold_reason, 'OVER_CAP');
});

// ------------------------------------------------------------------ statement jobs
const SNAP = (o) => ({ name: 'X', fullName: 'X', adm: 'A', cls: 'Class 2', plan: 'Mikupuo 6', fee: 719000, paid: 0, balance: 719000, carry: null, debt: { value: 0 }, items: [{ label: 'Mkupuo 1', amount: 242000, carry: 0, dueMs: Date.now() + 20 * 24 * HOUR, paid: 0 }], payments: [], transport: null, ...o });
async function statementWorld() {
  const w = await world();
  const fams = [
    { ref: '0712000001', children: [{ studentId: '-Owes1', adm: 'A1', name: 'Amina Owes', cls: 'Class 2' }] },
    { ref: '0712000002', children: [{ studentId: '-Paid1', adm: 'A2', name: 'Juma Paid', cls: 'Class 2' }] },
    { ref: '0712000003', children: [{ studentId: '-Late1', adm: 'A3', name: 'Neema Late', cls: 'Class 2' }] },
  ];
  await call(worker, w, 'POST', '/s/links', { email: ADMIN, body: { schoolId: SOC, year: 2027, families: fams } });
  await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [
    { studentId: '-Owes1', adm: 'A1', data: SNAP({}) },
    { studentId: '-Paid1', adm: 'A2', data: SNAP({ paid: 719000, balance: 0 }) },
    { studentId: '-Late1', adm: 'A3', data: SNAP({ paid: 100000, balance: 619000, debt: { value: 142000 } }) },
  ] } });
  return w;
}
async function stJob(w, sendAt, body = {}) {
  const c = await call(worker, w, 'POST', '/ratiba/create', { email: ADMIN, body: { schoolId: SOC, kind: 'statement', sendAt, title: 'Taarifa ya malipo (leo 17:00)', year: 2027, filter: 'balance', maxAgeMs: 2 * HOUR, ...body } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  return c.data.id;
}

test('statement: only families that owe; a family that paid everything gets nothing', async () => {
  const w = await statementWorld();
  await sw(w, 'statement', true);
  const t0 = Date.now() + 30 * MIN;
  const id = await stJob(w, t0);
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id, action: 'ok' } });
  await runRatiba(w.env, t0 + MIN);
  assert.equal(job(w, id).status, 'sent', JSON.stringify(job(w, id)));
  const sent = sentTo(w, 'fee_reminder').map((m) => m.msisdn).sort();
  assert.deepEqual(sent, ['255712000001', '255712000003']);
  assert.ok(sentTo(w, 'fee_reminder').some((m) => /Umepita muda: lipa 142,000 sasa/.test(m.text)));
});

test('statement: the Phase 2 test must have passed before the set time; stale figures refuse the send', async () => {
  const w = await statementWorld();
  await sw(w, 'statement', true);
  const t0 = Date.now() + 30 * MIN;
  const id = await stJob(w, t0, { cond: { testPassedBefore: Date.now() } });
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id, action: 'ok' } });
  await runRatiba(w.env, t0 + MIN);
  assert.equal(job(w, id).hold_reason, 'TEST_NOT_PASSED');
  assert.ok(alerts(w).some((t) => /jaribio la Shabani/.test(t)));
  const id2 = await stJob(w, t0 + 3 * HOUR);
  await call(worker, w, 'POST', '/hq/ratiba/decide', { email: HQ, body: { id: id2, action: 'ok' } });
  await runRatiba(w.env, t0 + 3 * HOUR - 90 * MIN);
  assert.ok(alerts(w).some((t) => /fungua finance.html/.test(t)), 'reminder to refresh before the time');
  await runRatiba(w.env, t0 + 3 * HOUR + MIN);
  assert.equal(job(w, id2).hold_reason, 'STALE');
  assert.equal(sentTo(w, 'fee_reminder').length, 0);
});

test('weekly: Friday 07:00 creates the 10:00 job (switch on); only families with something due now', async () => {
  const w = await statementWorld();
  await sw(w, 'statement_weekly', true);
  const now = Date.now();
  const d = new Date(now + 3 * HOUR);
  const add = (5 - d.getUTCDay() + 7) % 7 || 7;
  const fri = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + add) - 3 * HOUR;
  w.env.DB.sqlite.exec(`UPDATE st_snapshots SET made_at = ${fri + 9 * HOUR}`);
  await runRatiba(w.env, fri + 6 * HOUR);
  assert.equal(w.env.DB.rows('SELECT * FROM rt_jobs').length, 0, 'not before 07:00');
  await runRatiba(w.env, fri + 7 * HOUR + MIN);
  const jobs = w.env.DB.rows('SELECT * FROM rt_jobs');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].filter, 'overdue');
  await runRatiba(w.env, fri + 10 * HOUR + MIN);
  assert.equal(job(w, jobs[0].id).status, 'sent', JSON.stringify(job(w, jobs[0].id)));
  assert.deepEqual(sentTo(w, 'fee_reminder').map((m) => m.msisdn), ['255712000003']);
});
