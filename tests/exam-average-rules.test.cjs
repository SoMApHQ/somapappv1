// node tests/exam-average-rules.test.cjs
const assert = require('assert');
const A = require('../shared/academic_annual.js');
globalThis.SomapAcademicAnnual = A;
const R = require('../shared/exam_average_rules.js');

const s = (score, max = 100) => ({ score, max });
const rec = (examKey, monthKey, pctByAdm) => ({
  examKey, monthKey,
  data: Object.fromEntries(Object.entries(pctByAdm).map(([adm, p]) => [adm, { english: s(p), math: s(p) }])),
});

const rule = {
  id: 't', schoolId: 'socrates-school', year: '2026', aggregates: { annual: true },
  scope: { type: 'classes', classes: ['Class 4', 'Pre-Unit'] }, mode: 'snapshot', threshold: 60,
  classes: { 'Class 4': { excluded: { 'drill-1::Feb': {}, 'monthly::Aug': {} } } },
  startDate: '2026-11-29', endDate: '2027-02-15', status: 'active',
};
const records = [rec('drill-1', 'Feb', { a: 40 }), rec('monthly', 'Aug', { a: 30 }), rec('regional-mock', 'May', { a: 80 })];
const ctx = (o = {}) => ({ rules: [rule], schoolId: 'socrates-school', year: '2026', className: 'Class 4', aggregate: 'annual', now: new Date('2026-12-01T09:00:00Z'), ...o });
const keys = (out) => out.records.map(R.sittingKey);

// snapshot list drops exactly the frozen sittings
assert.deepStrictEqual(keys(R.filterRecords(records, ctx())), ['regional-mock::May']);
// class aliases ('4', 'Class4') match
assert.deepStrictEqual(keys(R.filterRecords(records, ctx({ className: '4' }))), ['regional-mock::May']);
// other aggregates, years, schools, classes are untouched
assert.strictEqual(R.filterRecords(records, ctx({ aggregate: 'midterm2' })).records.length, 3);
assert.strictEqual(R.filterRecords(records, ctx({ year: '2025' })).records.length, 3);
assert.strictEqual(R.filterRecords(records, ctx({ schoolId: 'mnyore-academy-dampo-map' })).records.length, 3);
assert.strictEqual(R.filterRecords(records, ctx({ schoolId: '' })).records.length, 3);
assert.strictEqual(R.filterRecords(records, ctx({ className: 'Class 5' })).records.length, 3);
// expiry: last day 14 Feb 2027 (EAT) still applies, 15 Feb 2027 reverts automatically
assert.strictEqual(R.filterRecords(records, ctx({ now: new Date('2027-02-14T20:59:00Z') })).records.length, 1);
assert.strictEqual(R.filterRecords(records, ctx({ now: new Date('2027-02-14T21:00:00Z') })).records.length, 3);
// before start / disabled
assert.strictEqual(R.filterRecords(records, ctx({ now: new Date('2026-11-27T09:00:00Z') })).records.length, 3);
assert.strictEqual(R.filterRecords(records, ctx({ rules: [{ ...rule, status: 'disabled' }] })).records.length, 3);
// mode 'all' = normal
assert.strictEqual(R.filterRecords(records, ctx({ rules: [{ ...rule, mode: 'all' }] })).records.length, 3);
// live threshold mode (Phase 2) works off the class mean
assert.deepStrictEqual(keys(R.filterRecords(records, ctx({ rules: [{ ...rule, mode: 'threshold', scope: { type: 'school' } }] }))), ['regional-mock::May']);

// month fix: exam keys ending in -N are exams, real months still months
assert.strictEqual(A.strictMonthKey('drill-2'), null);
assert.strictEqual(A.strictMonthKey('joint-exams-penta-1'), null);
assert.strictEqual(A.strictMonthKey('03'), 'Mar');
assert.strictEqual(A.strictMonthKey('March'), 'Mar');
assert.strictEqual(A.strictMonthKey('2026-03'), 'Mar');
const out = [];
A.appendSyntheticExamWindowRecords({
  'drill-2': { '03': { a: { english: s(50) } } },
  'joint-exams-penta-1': { '04': { a: { english: s(60) } } },
  monthly: { '02': { a: { english: s(70) } } },
  '05': { a: { english: s(80) } },
}, A.examMonthsForWindow('annual'), out, new Set(), {});
assert.deepStrictEqual(out.map(R.sittingKey).sort(), ['drill-2::Mar', 'joint-exams-penta-1::Apr', 'monthly::Feb', 'monthly::May']);

// ---- director's rules manager helpers ----
const at = (iso) => new Date(`${iso}T09:00:00Z`);
assert.strictEqual(R.ruleStatus(rule, at('2026-12-01')), 'active');
assert.strictEqual(R.ruleStatus(rule, at('2027-02-15')), 'expired');
assert.strictEqual(R.ruleStatus(rule, at('2026-11-01')), 'scheduled');
assert.strictEqual(R.ruleStatus({ ...rule, status: 'disabled' }, at('2026-12-01')), 'paused');
assert.deepStrictEqual(R.monthsForAggregates({ midterm1: true }), ['Jan', 'Feb', 'Mar']);
assert.deepStrictEqual(R.monthsForAggregates({ midterm1: true, midterm2: true }), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Aug', 'Sep']);
const other = { ...rule, id: 'o', scope: { type: 'classes', classes: ['class 4'] }, startDate: '2026-12-01', endDate: '2027-01-01' };
assert.deepStrictEqual(R.rulesClash(rule, other, at('2026-11-29')), { aggregates: ['annual'], classes: ['CLASS4'] });
assert.strictEqual(R.rulesClash(rule, { ...other, scope: { type: 'classes', classes: ['Class 5'] } }, at('2026-11-29')), null);
assert.strictEqual(R.rulesClash(rule, { ...other, aggregates: { midterm2: true } }, at('2026-11-29')), null);
assert.strictEqual(R.rulesClash(rule, { ...other, status: 'disabled' }, at('2026-11-29')), null);
assert.strictEqual(R.rulesClash(rule, { ...other, startDate: '2027-02-15', endDate: '2027-03-01' }, at('2026-11-29')), null);
assert.strictEqual(R.rulesClash(rule, { ...other, schoolId: 'other-school' }, at('2026-11-29')), null);
assert.ok(R.rulesClash(rule, { ...other, scope: { type: 'school' } }, at('2026-11-29')));
const listed = R.listSittings([{ monthly: { '02': { a: { english: s(40) }, b: { english: s(60) } } }, '05': { a: { english: s(90) } } }], R.monthsForAggregates({ annual: true }), {});
assert.deepStrictEqual(listed.map((x) => [x.key, x.mean, x.students]), [['monthly::May', 90, 1], ['monthly::Feb', 50, 2]]);

console.log('exam-average-rules OK');
