// Class and year: the patterns found in docs/fomu/CLASS_YEAR_CHECK.md (made-up children with the
// same record shapes as the real cases). Run: node --test tests/class-year.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const A = require('../shared/ada_core.js');

function loadYearClass() {
  const ctx = { console: { ...console, warn() {}, log() {} }, Date, Math, JSON, Promise, Number, String, Object, Array, Set, Map, setTimeout, clearTimeout, SOMAP: { getSchoolId: () => 'socrates-school', getSchool: () => ({ id: 'socrates-school' }) } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared', 'finance_math.js'), 'utf8'), ctx);
  return ctx.SomapYearClass;
}
const YC = loadYearClass();
const ms = (iso) => new Date(iso + 'T09:00:00Z').getTime();
const cls = (s, year, anchor = {}, yearEnroll = {}) => YC.resolveYearClass(s, anchor, yearEnroll, year);

// ---------------------------------------------------------------- the class engine
test('pattern A (Greyson): 2025 enrollment written for a child who joined in Jan 2026 -> one promotion for 2027, not two', () => {
  const s = {
    classLevel: 'Class 5', academicYear: '2025', createdAt: ms('2026-01-08'), admissionNumber: 'AUTO-' + ms('2026-01-08'),
    lastClassTransfer: { effectiveDate: '2026-02-18', fromClass: 'Class 4', toClass: 'Class 5' },
  };
  const anchor2025 = { className: 'Class 5' };
  assert.equal(cls(s, 2026, anchor2025), 'Class 5');
  assert.equal(cls(s, 2027, anchor2025), 'Class 6');
  assert.equal(cls(s, 2028, anchor2025), 'Class 7');
});

test('pattern A without a transfer: a late 2025 enrollment counts from the real joining year', () => {
  const s = { classLevel: 'Class 2', createdAt: ms('2026-01-20'), admissionNumber: 'AUTO-' + ms('2026-01-20') };
  assert.equal(cls(s, 2027, { className: 'Class 2' }), 'Class 3');
});

test('a real 2025 child whose record was re-saved in 2026 still counts from 2025', () => {
  const s = { classLevel: 'Class 3', createdAt: ms('2026-03-01'), admissionNumber: 'AUTO-' + ms('2025-02-01') };
  assert.equal(cls(s, 2026, { className: 'Class 3' }), 'Class 4');
  assert.equal(cls(s, 2027, { className: 'Class 3' }), 'Class 5');
});

test('2026 results never change (the fix starts in 2027)', () => {
  const s = { classLevel: 'Class 5', createdAt: ms('2026-01-08'), lastClassTransfer: { effectiveDate: '2026-02-18', toClass: 'Class 5' } };
  assert.equal(cls(s, 2026, { className: 'Class 5' }), 'Class 5');
  const late = { classLevel: 'Class 2', createdAt: ms('2026-01-20') };
  assert.equal(cls(late, 2026, { className: 'Class 2' }), 'Class 3', '2026 keeps the old behaviour exactly');
});

test('a registration in November for the same year moves up once on 1 January (Nimraty, new record)', () => {
  const s = { classLevel: 'Pre Unit Class', academicYear: '2026', createdAt: ms('2026-11-02') };
  assert.equal(cls(s, 2026, {}, { className: 'Pre Unit Class' }), 'Pre Unit Class');
  assert.equal(cls(s, 2027), 'Class 1');
});

test('an enrollment saved for the year always wins', () => {
  const s = { classLevel: 'Class 5', createdAt: ms('2026-01-08') };
  assert.equal(cls(s, 2027, { className: 'Class 5' }, { className: 'Class 6' }), 'Class 6');
});

// ---------------------------------------------------------------- Ada rows (shifted children)
const school = (students, extra = {}) => ({ students, anchor: {}, target: {}, ...extra });
function families(data) {
  const rows = A.collectRows({ socrates: school({}), map: school({}), mau: school({}), shifted: {}, pfOld: {}, pfNew: {}, grad: {}, ...data }, { feeYear: 2027, YC });
  return A.buildFamilies(rows, { groups: A.GROUP_IDS, pdfPhones: new Set() }).families;
}

test('pattern B (Nimraty): shift reported from the wrong class -> Ada uses the class resolved at the shift', () => {
  const fams = families({
    shifted: { k1: { studentName: 'AMANI JUMA KIOKO', admissionNo: 'AUTO-1', className: 'Class 1', classResolvedAtShift: 'Pre Unit Class', shiftYear: '2026', parentContact: '0767000111', status: 'shifted' } },
  });
  assert.deepEqual(fams[0].children, [{ name: 'Amani', cls: 'Class 1' }]);
});

test('pattern C (Nimraty/Muhaji): a shifted child registered again under a new number takes the new record\'s class', () => {
  const fams = families({
    socrates: school({ n1: { firstName: 'AMANI', middleName: 'JUMA', lastName: 'MOSHI', classLevel: 'Class 1', createdAt: ms('2026-04-10'), primaryParentContact: '0758000222', status: 'active' } }),
    shifted: { k1: { studentName: 'AMANI JUMA MOSHI', admissionNo: 'AUTO-OLD', className: 'Class 2', classResolvedAtShift: 'Class 2', shiftYear: '2026', parentContact: '0758000333', status: 'shifted' } },
  });
  const byPhone = Object.fromEntries(fams.map((f) => [f.msisdn, f.children]));
  assert.deepEqual(byPhone['255758000222'], [{ name: 'Amani', cls: 'Class 2' }]);
  assert.deepEqual(byPhone['255758000333'], [{ name: 'Amani', cls: 'Class 2' }], 'the second phone gets the same, right class');
});

test('a returned shifted child is not counted twice', () => {
  const fams = families({
    socrates: school({ n1: { firstName: 'NEEMA', lastName: 'ALLY', classLevel: 'Class 3', admissionNumber: 'AUTO-9', createdAt: ms('2026-02-01'), primaryParentContact: '0711000444' } }),
    shifted: { k1: { studentName: 'NEEMA ALLY', admissionNo: 'AUTO-9', className: 'Class 5', shiftYear: '2026', parentContact: '0711000444', status: 'returned' } },
  });
  assert.deepEqual(fams[0].children, [{ name: 'Neema', cls: 'Class 4' }]);
});

test('an ordinary shifted child still moves up one class per year since the shift', () => {
  const fams = families({ shifted: { k1: { studentName: 'BARAKA ELIA', admissionNo: 'AUTO-5', className: 'Class 3', classResolvedAtShift: 'Class 3', shiftYear: '2026', parentContact: '0712000555', status: 'shifted' } } });
  assert.deepEqual(fams[0].children, [{ name: 'Baraka', cls: 'Class 4' }]);
});
