// Parents' amounts refresh by themselves. Made-up children and amounts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { AMOUNTS_CRON, KIDS_PER_RUN, OLD_AFTER, briefOf, gate, markDirty, runAmounts } from '../src/amounts.js';
import { balanceOf, freshCopy } from '../src/amounts_core.js';
import { runRatiba } from '../src/ratiba.js';
import { syncPendingRefs } from '../src/statement.js';
import { _resetFirebaseCachesForTests, createFirebaseReader } from '../src/firebase.js';
import adaFees from '../../shared/ada_fees.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school'; const ADMIN = 'admin.socrates@example.com'; const HOUR = 3600e3; const DAY = 24 * HOUR;
const NOW = Date.parse('2027-01-20T12:05:00+03:00');
const INST = { a: { amount: 400000, label: 'Mkupuo 1', active: true, window: { from: [12, 1], to: [1, 10] } }, b: { amount: 319000, label: 'Mkupuo 2', active: true, window: { from: [3, 1], to: [3, 15] } } };
const pay = (amount, day, ref, y = 2027) => ({ amount, timestamp: Date.parse(day + 'T12:00:00+03:00'), referenceCode: ref, academicYear: y, approvedAt: 1, method: 'NMB' });
async function world(n = 3) {
  const w = await makeWorld(); const R = w.rtdb; _resetFirebaseCachesForTests();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  const ada = adaFees.staticYear(2027);
  for (const y of [2026, 2027]) R[`feesStructure/${y}`] = Object.fromEntries(Object.entries(ada.classPlan).map(([c, p]) => [c, { feePerYear: ada.plans[p].yearFee, defaultPlan: 'Mikupuo 2', installments: INST }]));
  w.ids = [];
  for (let i = 1; i <= n; i++) {
    const id = `-Kid${i}`; w.ids.push(id);
    R[`students/${id}`] = { firstName: 'Kid' + i, lastName: 'Test', admissionNumber: 'ADM-' + i, classLevel: 'Class 1', academicYear: 2026, primaryParentContact: '07120000' + String(10 + i), schoolId: SOC };
    R[`financeLedgers/2026/${id}`] = { payments: { p26: pay(ada.plans[ada.classPlan['Class 1']].yearFee - (i === 1 ? 50000 : 0), '2026-03-02', 'R26' + i, 2026) } };
  }
  w.fb = createFirebaseReader(w.env);
  w.raw = async (y, id) => ({ student: R[`students/${id}`], classFees: R[`feesStructure/${y}`], ledger: R[`financeLedgers/${y}/${id}`] || null, fees: R[`studentFees/${y}`], overrides: R[`studentOverrides/${y}`], enrollments: R[`enrollments/${y}`] });
  w.truth = async (id, now = NOW) => freshCopy({ schoolId: SOC, raw: await w.raw(2027, id), id, year: 2027, prevBalance: balanceOf({ schoolId: SOC, raw: await w.raw(2026, id), id, year: 2026, now }), now });
  w.put = async (id, at) => { const d = { ...(await w.truth(id, at)), transport: { debt: 7 }, madeAt: at }; w.env.DB.sqlite.prepare('INSERT OR REPLACE INTO st_snapshots (school_id, year, student_id, adm, data, made_at, brief) VALUES (?, 2027, ?, ?, ?, ?, ?)').run(SOC, id, d.adm, JSON.stringify(d), at, briefOf(d, at)); };
  w.copy = (id) => { const r = w.env.DB.one('SELECT * FROM st_snapshots WHERE student_id = ? AND year = 2027', id); return { ...r, d: JSON.parse(r.data) }; };
  w.run = (now = NOW) => runAmounts(w.env, w.fb, now);
  w.dirty = () => w.env.DB.rows('SELECT year, student_id, why FROM st_dirty ORDER BY year, student_id');
  for (const id of w.ids) await w.put(id, NOW - HOUR);
  return w;
}

test('a decided payment brings the copy up to date by itself; transport stays; nothing to do reads nothing from Firebase', async () => {
  const w = await world(); const reads = () => w.calls.filter((c) => c.url.startsWith('https://fake-rtdb/')).length;
  assert.equal(w.copy('-Kid1').d.carry.amount, 50000, 'last year\'s debt is carried');
  let n = reads(); assert.deepEqual(await w.run(), []); assert.equal(reads(), n);
  w.rtdb['financeLedgers/2027/-Kid1'] = { payments: { p1: pay(120000, '2027-01-19', 'NEW1') } };
  const r = await call(worker, w, 'POST', '/refs/status', { email: ADMIN, body: { schoolId: SOC, items: [{ ref: 'NEWREF12345', approvalId: 'ap1', studentKey: '-Kid1', module: 'finance', amount: 120000, year: 2027, status: 'approved' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(w.dirty().map((x) => x.student_id), ['-Kid1']);
  const out = await w.run(Date.now()); assert.equal(out[0].updated, 1);
  const c = w.copy('-Kid1'); const t = await w.truth('-Kid1', Date.now());
  assert.equal(c.d.paid, 120000); assert.equal(c.d.balance, t.balance); assert.deepEqual(c.d.items, t.items); assert.deepEqual(c.d.debt, t.debt); assert.equal(c.d.payments[0].id, 'p1');
  assert.deepEqual(c.d.transport, { debt: 7 }); assert.equal(c.made_by, 'auto:amounts'); assert.equal(c.needs, null); assert.equal(JSON.parse(c.brief).si.paid, 120000); assert.equal(w.dirty().length, 0);
  // Cancelled again: the copy follows... but an empty list is finance.html's to decide.
  w.rtdb['financeLedgers/2027/-Kid1'] = null; await markDirty(w.env.DB, SOC, [{ year: 2027, studentId: '-Kid1' }], NOW); await w.run(); assert.equal(w.copy('-Kid1').needs, 'LEDGER_EMPTY');
});

test('a payment corrected or one of two cancelled; a payment of last year lowers the carried debt', async () => {
  const w = await world(); w.rtdb['financeLedgers/2027/-Kid2'] = { payments: { a: pay(100000, '2027-01-05', 'A'), b: pay(60000, '2027-01-06', 'B') } }; await w.put('-Kid2', NOW - HOUR);
  w.rtdb['financeLedgers/2027/-Kid2'] = { payments: { a: pay(90000, '2027-01-05', 'A') } };
  w.rtdb['financeLedgers/2026/-Kid1'].payments.late = pay(20000, '2027-01-18', 'L', 2026);
  await markDirty(w.env.DB, SOC, [{ year: 2027, studentId: '-Kid2' }, { year: 2026, studentId: '-Kid1' }], NOW);
  await w.run();
  assert.equal(w.copy('-Kid2').d.paid, 90000); assert.equal(w.copy('-Kid1').d.carry.amount, 30000); assert.equal(w.copy('-Kid1').needs, null);
});

test('approved on any phone: gone from approvalsPending = checked; a failed read is not an empty list', async () => {
  const w = await world(); const P = (o) => ({ sourceModule: 'finance', status: 'pending', forYear: 2027, paymentReferenceCode: 'REFWAIT' + o, modulePayload: { studentKey: '-Kid' + o } });
  w.env.DB.sqlite.prepare("INSERT INTO pay_refs (school_id, ref, source_id, status, updated_at) VALUES (?, 'X1', 'x', 'approved', 1)").run(SOC);
  w.rtdb.approvalsPending = { q1: P(1), q2: P(2) };
  await syncPendingRefs(w.env, w.fb); assert.equal(w.dirty().length, 0);
  await syncPendingRefs(w.env, { get: async () => { throw new Error('down'); } }); assert.equal(w.dirty().length, 0, 'Firebase down: nobody is marked');
  w.rtdb.approvalsPending = { q2: P(2) }; _resetFirebaseCachesForTests();
  await syncPendingRefs(w.env, w.fb); assert.deepEqual(w.dirty().map((x) => x.student_id), ['-Kid1']);
  // A class fee change (no single child): every copy of the year is checked.
  w.rtdb.approvalsPending = { c1: { sourceModule: 'financeconfig', forYear: 2027, modulePayload: {} } }; _resetFirebaseCachesForTests(); await syncPendingRefs(w.env, w.fb);
  w.rtdb.approvalsPending = null; _resetFirebaseCachesForTests(); await syncPendingRefs(w.env, w.fb); assert.equal(w.dirty().length, 3);
});

test('fee, class, plan or discount changed: needs finance.html, the amounts stay; finance.html clears it', async () => {
  const w = await world(); const before = w.copy('-Kid1').data;
  w.rtdb['studentFees/2027'] = { '-Kid1': { feePerYear: 600000 } }; w.rtdb['enrollments/2027'] = { '-Kid2': { className: 'Class 5' } };
  w.rtdb['financeLedgers/2027/-Kid1'] = { payments: { p1: pay(120000, '2027-01-19', 'NEW1') } };
  await markDirty(w.env.DB, SOC, w.ids.map((id) => ({ year: 2027, studentId: id })), NOW); await w.run();
  assert.equal(w.copy('-Kid1').needs, 'FEE_CHANGED'); assert.equal(w.copy('-Kid1').data, before); assert.equal(w.copy('-Kid2').needs, 'CLASS_CHANGED'); assert.equal(w.copy('-Kid3').needs, null);
  const card = await call(worker, w, 'GET', `/ratiba?school=${SOC}`, { email: ADMIN }); assert.equal(card.data.figures.needs, 2, JSON.stringify(card.data).slice(0, 300));
  const r = await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: '-Kid1', adm: 'ADM-1', data: await w.truth('-Kid1') }] } });
  assert.equal(r.data.saved, 1); assert.equal(w.copy('-Kid1').needs, null);
});

test('finance.html saved a newer copy meanwhile: that one wins; Firebase down: tried again, then no doubtful amount', async () => {
  const w = await world(); w.rtdb['financeLedgers/2027/-Kid1'] = { payments: { p1: pay(5000, '2027-01-19', 'N') } }; await markDirty(w.env.DB, SOC, [{ year: 2027, studentId: '-Kid1' }], NOW);
  const slow = { get: async (p, o) => { w.env.DB.sqlite.prepare('UPDATE st_snapshots SET made_at = ? WHERE student_id = ?').run(NOW - 5, '-Kid1'); return w.fb.get(p, o); } };
  await runAmounts(w.env, slow, NOW); assert.equal(w.copy('-Kid1').made_at, NOW - 5); assert.equal(w.copy('-Kid1').d.paid, 0);
  await markDirty(w.env.DB, SOC, [{ year: 2027, studentId: '-Kid3' }], NOW); const down = { get: async () => { throw new Error('down'); } };
  for (let i = 0; i < 5; i++) await runAmounts(w.env, down, NOW); assert.equal(w.dirty().length, 1); assert.equal(w.copy('-Kid3').needs, null);
  await runAmounts(w.env, down, NOW); assert.equal(w.dirty().length, 0); assert.equal(w.copy('-Kid3').needs, 'NOT_READ');
});

test('the night check finds a change made by hand; by day it does nothing; calls stay below the free plan', async () => {
  const w = await world(20); w.rtdb['financeLedgers/2027/-Kid5'] = { payments: { p: pay(70000, '2027-01-20', 'H') } };
  const night = Date.parse('2027-01-21T20:05:00+03:00'); assert.deepEqual(await w.run(night - 6 * HOUR), []);
  for (let i = 0; i < 4; i++) { const n = w.calls.length; await w.run(night + i * 600e3); assert.ok(w.calls.length - n < 48, String(w.calls.length - n)); }
  assert.equal(w.copy('-Kid5').d.paid, 70000); assert.ok(w.ids.every((id) => w.copy(id).checked_at >= night)); assert.ok(KIDS_PER_RUN <= 8);
});

test('before the fee SMS: waits for the queue, skips a doubtful family, holds old amounts with one SMS to the director', async () => {
  const mk = async (n) => { const w = await world(n); await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 90, note: 't' } });
    await call(worker, w, 'POST', '/ratiba/settings', { email: ADMIN, body: { schoolId: SOC, kind: 'statement', enabled: true, dailyCap: 450, alertPhone: '0686828732', nextAt: Date.now() + HOUR } }); w.env.DB.sqlite.exec(`UPDATE rt_settings SET next_at = ${NOW} WHERE kind = 'statement'`); return w; };
  const fee = (w) => w.env.DB.rows("SELECT m.msisdn FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.purpose = 'fee_reminder' AND c.created_by = 'auto:ratiba' AND m.ref LIKE 'taarifa%'").map((x) => x.msisdn).sort();
  const w = await mk(3); w.env.DB.sqlite.exec("UPDATE st_snapshots SET needs = 'FEE_CHANGED' WHERE student_id = '-Kid2'"); await markDirty(w.env.DB, SOC, [{ year: 2027, studentId: '-Kid1' }], NOW);
  let r = await runRatiba(w.env, NOW + 60e3); assert.ok(r.some((x) => x.waiting === 'AMOUNTS')); assert.equal(fee(w).length, 0);
  await w.run(NOW + 5 * 60e3); await runRatiba(w.env, NOW + 10 * 60e3); assert.deepEqual(fee(w), ['255712000011', '255712000013'], 'the doubtful family gets nothing');
  const o = await mk(25); const late = NOW - HOUR + OLD_AFTER + HOUR; o.env.DB.sqlite.exec(`UPDATE rt_settings SET next_at = ${late} WHERE kind = 'statement'`);
  await runRatiba(o.env, late + 60e3); await runRatiba(o.env, late + 11 * 60e3); assert.equal(fee(o).length, 0); assert.equal(o.env.DB.one('SELECT hold_reason FROM rt_jobs').hold_reason, 'OLD_AMOUNTS');
  const sms = o.env.DB.rows("SELECT text FROM messages WHERE ref LIKE 'ratiba:%'"); assert.equal(sms.length, 1, 'one SMS only'); assert.match(sms[0].text, /HAIJATUMWA: viwango si vya leo/);
  const few = await world(3); few.env.DB.sqlite.exec(`UPDATE st_snapshots SET made_at = ${NOW - 2 * DAY} WHERE student_id = '-Kid3'`);
  assert.equal((await gate(few.env.DB, SOC, 2027, NOW, NOW)).wait, true); assert.deepEqual(few.dirty().map((x) => x.student_id), ['-Kid3'], 'old ones are fetched first');
});

test('a payment edited in finance.html: next year is looked at again; a normal upload queues nobody', async () => {
  const w = await world(2); const up = async (extra) => call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2026, items: [{ studentId: '-Kid1', adm: 'ADM-1', data: await w.truth('-Kid1') }], ...extra } });
  await up({}); assert.equal(w.dirty().length, 0); await up({ edited: true });
  assert.deepEqual(w.dirty().map((x) => [x.year, x.student_id, x.why]), [[2026, '-Kid1', 'edit'], [2027, '-Kid1', 'carry']]);
});

test('the amounts have their own run: no other job runs in it', async () => {
  const w = await world(1); const jobs = []; await worker.scheduled({ cron: AMOUNTS_CRON }, w.env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs);
  assert.equal(w.calls.filter((c) => c.url.startsWith('https://fake-rtdb/')).length, 0);
});
