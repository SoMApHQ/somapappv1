// shared/plan_choice.js: which plans a parent may choose, their dates, and the approval record.
const test = require('node:test');
const assert = require('node:assert');
const FEES = require('../shared/ada_fees.js');
const PC = require('../shared/plan_choice.js');
const ada = FEES.staticYear(2027);
const at = (iso) => Date.parse(iso + '+03:00');

test('per class: only what Ada allows, default first; exam classes never monthly or mara 2', () => {
  const ids = (cls, now = at('2026-12-13T09:00:00')) => PC.optionsFor(ada, cls, now).options.map((o) => o.id);
  for (const c of ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1']) assert.deepStrictEqual(ids(c), ['monthly', 'twice'], c);
  for (const c of ['Class 2', 'Class 3', 'Class 5']) assert.deepStrictEqual(ids(c), ['inst', 'monthly', 'twice', 'early'], c);
  for (const c of ['Class 4', 'Class 6', 'Class 7']) assert.deepStrictEqual(ids(c), ['inst', 'early'], c);
  assert.deepStrictEqual(ids('Class 5', at('2026-12-16T00:00:00')), ['inst', 'monthly', 'twice'], 'lipa yote gone after 15 Dec');
});

test('totals and dates come from the table; mara 2 is 10 January and 10 July', () => {
  const o = PC.optionsFor(ada, 'Class 2', at('2026-12-13T09:00:00')).options;
  assert.deepStrictEqual(o.map((x) => x.total), [719000, 744000, 690000, 619000]);
  const twice = o.find((x) => x.id === 'twice');
  assert.deepStrictEqual(twice.rows.map((r) => [r.amount, r.due.iso]), [[345000, '2027-01-10'], [345000, '2027-07-10']]);
  const inst = o.find((x) => x.id === 'inst');
  assert.strictEqual(inst.rows[5].due.iso, '2027-09-15');
  assert.strictEqual(o.find((x) => x.id === 'early').rows[0].due.iso, '2026-12-15');
});

test('check: default and lipa yote need no approval; closed after 10 January', () => {
  const now = at('2026-12-13T09:00:00');
  assert.strictEqual(PC.check(ada, 'Class 5', 'inst', now).needsApproval, false);
  assert.strictEqual(PC.check(ada, 'Class 5', 'early', now).needsApproval, false);
  assert.strictEqual(PC.check(ada, 'Class 5', 'monthly', now).needsApproval, true);
  assert.strictEqual(PC.check(ada, 'Class 1', 'twice', now).needsApproval, true);
  assert.strictEqual(PC.check(ada, 'Class 6', 'monthly', now).reason, 'NOT_OFFERED');
  assert.strictEqual(PC.check(ada, 'Class 5', 'twice', at('2027-01-10T23:59:00')).ok, true);
  assert.strictEqual(PC.check(ada, 'Class 5', 'twice', at('2027-01-11T00:00:01')).reason, 'CLOSED');
});

test('approval record = paymentedits Set Fee + Set Plan, 2027 paths only', () => {
  const t = PC.financeTarget(ada, 'Class 5', 'monthly');
  assert.deepStrictEqual(t, { planId: 'monthly-73k-2027', planName: 'Malipo kwa mwezi 73,000 (2027)', fee: 876000 });
  const r = PC.overrideRecord(t, { year: 2027, schoolId: 'socrates-school', studentId: '-OaUxBeVSWOTDLy8LHPf', approvalId: 'p1', now: 1, recordedBy: 'x', choice: 'monthly', choiceTitle: 'Kila mwezi', defaultTitle: 'Mikupuo 6', version: 3, className: 'Class 5', studentName: 'SHABANI JUMA MFUNDO' });
  assert.strictEqual(r.sourceModule, 'financeconfig');
  assert.deepStrictEqual(r.modulePayload.planChoice, { schoolId: 'socrates-school', year: 2027, studentId: '-OaUxBeVSWOTDLy8LHPf', choice: 'monthly', version: 3 });
  assert.ok(r.modulePayload.operations.every((op) => /^(finance|studentOverrides)\/2027\//.test(op.path)));
  assert.strictEqual(r.modulePayload.operations[3].value.planId, 'monthly-73k-2027');
});

test('Head of Finance alert gate: at once by day, then every 4 hours, never at night', () => {
  assert.ok(PC.alertGate({}, at('2026-12-13T07:00:00')).send);
  assert.strictEqual(PC.alertGate({ day: '2026-12-13', sentToday: 1, lastSentAt: at('2026-12-13T07:00:00') }, at('2026-12-13T10:59:00')).hold, 'BATCH');
  assert.ok(PC.alertGate({ day: '2026-12-13', sentToday: 1, lastSentAt: at('2026-12-13T07:00:00') }, at('2026-12-13T11:00:00')).send);
  assert.strictEqual(PC.alertGate({}, at('2026-12-13T21:30:00')).hold, 'NIGHT');
  assert.strictEqual(PC.alertGate({}, at('2026-12-14T05:59:00')).hold, 'NIGHT');
});
