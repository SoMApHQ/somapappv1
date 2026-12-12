// "No mercy" for 2027+ plan choices (js/special_plan_compliance.js + shared/finance_math.js SomapPlanOverrideRule).
// Reuses the fixture/harness of tests/special-plan-compliance.test.cjs with a movable clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const src = fs.readFileSync('tests/special-plan-compliance.test.cjs', 'utf8');
let CLOCK = '2027-01-12T12:00:00';
// eslint-disable-next-line no-eval
eval(src.slice(src.indexOf('const copy ='), src.indexOf("test('1 Gracious")).replace(/'2026-09-06T12:00:00'/g, 'CLOCK'));

const pay = (amount, date, year = 2027) => ({ amount, timestamp: new Date(date + 'T12:00:00').getTime(), academicYear: year, approvedAt: 1, status: 'approved' });
const SIX = [[12, 1, 1, 10, 242000], [3, 1, 3, 15, 72000], [4, 1, 4, 15, 66000], [5, 1, 5, 15, 121000], [7, 1, 7, 15, 121000], [9, 1, 9, 15, 97000]];
function fixture2027(payments, { planId = 'mara-2-2027', fee = 690000 } = {}) {
  const installments = Object.fromEntries(SIX.map(([fm, fd, tm, td, amount], i) => [`mkupuo${i + 1}`, { label: `Mkupuo ${i + 1}`, amount, weight: 1, active: true, window: { from: [fm, fd], to: [tm, td] } }]));
  const school = {
    students: { kid: { firstName: 'INNOCENT', lastName: 'STEVEN', admissionNumber: 'ADM-7', classLevel: 'Class 2', academicYear: 2026, schoolId: 'school-a', payments: {} } },
    enrollments: { 2027: { kid: { className: 'Class 2' } } },
    feesStructure: { 2027: { 'Class 2': { feePerYear: 719000, defaultPlanId: 'mikupuo-6-2027', installments } } },
    installmentPlans: { 2027: {
      'mikupuo-6-2027': { name: 'Mikupuo 6 (2027)', schedule: SIX.map(([fm, fd, tm, td, amount], i) => ({ label: `Mkupuo ${i + 1}`, from: `${String(fm).padStart(2, '0')}-${String(fd).padStart(2, '0')}`, to: `${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`, weight: amount })) },
      'mara-2-2027': { name: 'Mara 2: Januari na Julai (2027)', schedule: [{ label: 'Nusu ya 1 (Januari)', from: '01-01', to: '01-10', weight: 1 }, { label: 'Nusu ya 2 (Julai)', from: '07-01', to: '07-10', weight: 1 }] },
    } },
    studentOverrides: { 2027: { kid: { feePerYear: fee, planId, planName: 'Mara 2: Januari na Julai (2027)', paymentPlan: 'Mara 2: Januari na Julai (2027)', customSchedule: null } } },
    studentFees: {},
    finance: { 2027: { studentFees: { kid: { feePerYear: fee, locked: true } }, studentPlans: { kid: { planId } } } },
    financeLedgers: { 2027: { kid: payments } },
  };
  return { schools: { 'school-a': school } };
}

test('2027 mara 2: first half paid by 10 January -> compliant (nothing queued)', async () => {
  CLOCK = '2027-03-20T12:00:00';
  const h = harness(fixture2027({ a: pay(345000, '2027-01-08') }));
  const counts = await h.api.review(2027);
  assert.equal(counts.compliant, 1, JSON.stringify(counts));
  assert.equal(h.pending().length, 0);
});

test('2027 mara 2: first half short on 10 January -> one review to return to the class default; approval restores 6 mikupuo, payments kept', async () => {
  CLOCK = '2027-01-12T12:00:00';
  const h = harness(fixture2027({ a: pay(200000, '2027-01-09') }));
  const ledger = JSON.parse(JSON.stringify(h.school().financeLedgers));
  const counts = await h.api.review(2027);
  assert.equal(counts.breached, 1, JSON.stringify(counts));
  const [record] = h.pending();
  assert.equal(record.modulePayload.compliance.breaches[0].deadline, '2027-01-10');
  assert.equal(record.modulePayload.compliance.breaches[0].required, 345000);
  assert.equal(record.modulePayload.compliance.breaches[0].paid, 200000);
  assert.equal(h.school().studentOverrides[2027].kid.planId, 'mara-2-2027', 'nothing changes before approval');
  await h.api.decide(record, 'approved', 'admin@test');
  assert.equal(h.school().studentOverrides[2027].kid.planId, undefined);
  assert.equal(h.school().finance[2027].studentFees.kid, undefined);
  assert.deepEqual(h.school().financeLedgers, ledger, 'payments untouched');
});

test('2027 monthly: a missed month is a breach the day after its date, not before', async () => {
  const monthly = { name: 'Malipo kwa mwezi 62,000 (2027)', monthly: { amount: 62000, doubleMonths: [1, 7], excludedMonths: [11, 12], dueDayStart: 1, windowLengthDays: 10 },
    schedule: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => ({ label: `Monthly: ${m}`, from: `${String(m).padStart(2, '0')}-01`, to: `${String(m).padStart(2, '0')}-10`, amount: 62000 * ([1, 7].includes(m) ? 2 : 1), weight: 1 })) };
  for (const [clock, expect] of [['2027-02-10T18:00:00', 'compliant'], ['2027-02-11T09:00:00', 'breached']]) {
    CLOCK = clock;
    const data = fixture2027({ a: pay(124000, '2027-01-05') }, { planId: 'monthly-62k-2027', fee: 744000 });
    data.schools['school-a'].installmentPlans[2027]['monthly-62k-2027'] = monthly;
    const h = harness(data);
    const counts = await h.api.review(2027);
    assert.equal(counts[expect], 1, clock + ' ' + JSON.stringify(counts));
  }
});

test('2026 is unchanged: a plan-only override (no custom schedule) is still skipped', async () => {
  CLOCK = '2026-09-06T12:00:00';
  const data = fixture2027({ a: pay(1000, '2026-01-08', 2026) });
  const s = data.schools['school-a'];
  for (const k of ['enrollments', 'feesStructure', 'installmentPlans', 'studentOverrides', 'financeLedgers']) { s[k] = { 2026: s[k][2027] }; }
  s.finance = { 2026: s.finance[2027] };
  const h = harness(data);
  const counts = await h.api.review(2026);
  assert.equal(counts.skipped, 1, JSON.stringify(counts));
  assert.equal(h.pending().length, 0);
});
