// "Ada" fee-marketing SMS: fee table totals, class resolution, one link per phone, the 1-part
// SMS, pdfAllowed, link expiry, current instalment, early price. Run: node --test tests/ada.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const FEES = require('../shared/ada_fees.js');
const A = require('../shared/ada_core.js');
const core = require('../shared/sms_core.js');

// The real class rule (SomapYearClass) from shared/finance_math.js.
function loadYearClass() {
  const ctx = { console: { ...console, warn() {}, log() {} }, Date, Math, JSON, Promise, Number, String, Object, Array, Set, Map, setTimeout, clearTimeout, SOMAP: { getSchoolId: () => 'socrates-school', getSchool: () => ({ id: 'socrates-school' }) } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared', 'finance_math.js'), 'utf8'), ctx);
  return ctx.SomapYearClass;
}
const YC = loadYearClass();
const F = FEES.forYear(2027);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const EAT = (y, m, d, h = 12) => Date.UTC(y, m - 1, d, h - 3);

// ------------------------------------------------------------------ fee table
test('fee file: 2027 is the latest year and every class has a plan', () => {
  assert.equal(FEES.latestYear(), 2027);
  A.CLASS_ORDER.forEach((c) => assert.ok(A.planFor(F, c), c));
});

test('fee file: every total adds up', () => {
  Object.entries(F.plans).forEach(([id, p]) => {
    if (p.instalments) {
      assert.equal(sum(p.instalments.amounts), p.instalments.total, `${id} instalments`);
      assert.equal(p.instalments.amounts.length, p.instalments.count, `${id} count`);
      assert.equal(p.instalments.windows.length, p.instalments.count, `${id} windows`);
      assert.equal(p.instalments.total, p.yearFee, `${id} year fee = instalments`);
    }
    if (p.monthly) {
      const m = p.monthly;
      const paid = [];
      for (let month = 1; month <= 12; month++) if (!m.freeMonths.includes(month)) paid.push(m.amount * (m.doubleMonths.includes(month) ? 2 : 1));
      assert.equal(paid.length, 10, `${id}: 10 payments`);
      assert.deepEqual(m.doubleMonths, [1, 7]);
      assert.deepEqual(m.freeMonths, [11, 12]);
      assert.equal(sum(paid), m.total, `${id} monthly total`);
    }
    if (p.exam) assert.equal(p.twice, null, `${id}: exam class has no "mara 2"`);
    else assert.equal(sum(p.twice.amounts), p.twice.total, `${id} twice a year`);
    if (p.reduced) {
      assert.equal(p.early, null, `${id}: no fake early discount`);
      assert.equal(p.monthly.total, p.yearFee);
      assert.equal(p.twice.total, p.yearFee);
    }
    if (p.early) assert.ok(p.early < p.yearFee, `${id}: early price is lower`);
  });
  assert.equal(sum(F.remedial.amounts), F.remedial.total);
  assert.equal(F.remedial.perMonth * 12, F.remedial.total);
  assert.deepEqual(F.remedial.classes, ['Class 4', 'Class 6', 'Class 7']);
});

test('fee file: the agreed 2027 figures', () => {
  const y = (c) => A.planFor(F, c).yearFee;
  assert.deepEqual(A.CLASS_ORDER.map(y), [408000, 408000, 456000, 564000, 719000, 719000, 884000, 854000, 929000, 929000]);
  assert.equal(A.planFor(F, 'Class 5').early, 754000);
  assert.equal(A.planFor(F, 'Class 2').early, 619000);
  assert.equal(A.planFor(F, 'Class 6').early, 794000);
  assert.equal(A.planFor(F, 'Baby Class').monthly.amount, 34000);
  assert.equal(A.planFor(F, 'Pre Unit Class').twice.amounts[0], 228000);
  assert.equal(F.transport.bands.length, 8);
  assert.deepEqual(F.transport.bands.map((b) => b.amount), [33000, 36000, 41000, 46000, 49000, 54000, 74000, 88000]);
  assert.equal(F.bank.accountNumber, '42810009574');
});

test('transport search finds stops and their band fare', () => {
  assert.deepEqual(A.searchStops(F, 'sinoni').map((r) => [r.stop, r.amount]), [['Sinoni', 36000]]);
  assert.equal(A.searchStops(F, 'KISONGO')[0].amount, 74000);
  assert.equal(A.searchStops(F, '').length, sum(F.transport.bands.map((b) => b.stops.length)));
});

// ------------------------------------------------------------------ dates
test('link expiry: end of 31 January of the fee year, Tanzania time', () => {
  const exp = A.expiryMs(2027);
  assert.equal(new Date(exp).toISOString(), '2027-01-31T20:59:59.999Z');
  assert.ok(EAT(2027, 1, 31, 23) < exp);
  assert.ok(EAT(2027, 2, 1, 0) + 60000 > exp);
});

test('current instalment from today\'s date', () => {
  const c5 = A.planFor(F, 'Class 5');
  assert.deepEqual(pickStep(A.currentStep(F, c5, EAT(2026, 12, 5))), { state: 'now', n: 1, amount: 227000 });
  assert.deepEqual(pickStep(A.currentStep(F, c5, EAT(2027, 1, 10, 23))), { state: 'now', n: 1, amount: 227000 });
  assert.deepEqual(pickStep(A.currentStep(F, c5, EAT(2027, 1, 11))), { state: 'next', n: 2, amount: 119000 });
  assert.deepEqual(pickStep(A.currentStep(F, c5, EAT(2026, 11, 20))), { state: 'next', n: 1, amount: 227000 });
  assert.equal(A.currentStep(F, c5, EAT(2027, 9, 16)).state, 'done');
  const c7 = A.planFor(F, 'Class 7');
  assert.deepEqual(pickStep(A.currentStep(F, c7, EAT(2027, 4, 7))), { state: 'now', n: 3, amount: 190000 });
  const baby = A.planFor(F, 'Baby Class');
  const b = A.currentStep(F, baby, EAT(2026, 12, 5));
  assert.equal(b.kind, 'monthly'); assert.equal(b.month, 1); assert.equal(b.amount, 68000);
  assert.equal(A.currentStep(F, baby, EAT(2027, 3, 4)).amount, 34000);
  assert.equal(A.currentStep(F, baby, EAT(2027, 11, 4)).state, 'done');
});
function pickStep(s) { return { state: s.state, n: s.n, amount: s.amount }; }

test('before-15-December price shows until the end of 15 December, then hides', () => {
  const c5 = A.planFor(F, 'Class 5');
  const o = A.earlyOffer(F, c5, EAT(2026, 12, 5));
  assert.equal(o.amount, 754000); assert.equal(o.saves, 100000); assert.equal(o.deadlineText, '15 Desemba 2026');
  assert.ok(A.earlyOffer(F, c5, EAT(2026, 12, 15, 23)));
  assert.equal(A.earlyOffer(F, c5, EAT(2026, 12, 16, 0) + 1000), null);
  assert.equal(A.earlyOffer(F, A.planFor(F, 'Class 1'), EAT(2026, 12, 5)), null, 'reduced classes never show a fake discount');
});

// ------------------------------------------------------------------ classes
test('class names and moving up', () => {
  assert.equal(A.canonClass('PREUNIT'), 'Pre Unit Class');
  assert.equal(A.canonClass('Pre-Unit'), 'Pre Unit Class');
  assert.equal(A.canonClass('class 3'), 'Class 3');
  assert.equal(A.canonClass('Form 2'), '');
  assert.equal(A.classLabel('Class 5'), 'Darasa la 5');
  assert.equal(A.classLabel('Pre Unit Class'), 'Pre-Unit');
  assert.equal(A.moveUp('Class 3', 2), 'Class 5');
  assert.equal(A.moveUp('Class 6', 2), A.FINISHED);
  assert.equal(A.moveUp('Form 1', 1), '');
});

function sampleData() {
  return {
    socrates: {
      students: {
        s1: { firstName: 'AMINA', middleName: 'X', lastName: 'JUMA', admissionNumber: 'AUTO-1', className: 'Class 4', primaryParentContact: '0712 345 678' },
        s2: { firstName: 'JUMA', lastName: 'JUMA', admissionNumber: 'AUTO-2', className: 'Baby Class', primaryParentContact: '+255712345678' }, // sibling, same phone
        s3: { firstName: 'Neema', lastName: 'Kitu', admissionNumber: 'AUTO-3', className: 'Class 7', primaryParentContact: '0755000111' }, // finishes in 2026
        s4: { firstName: 'Bakari', lastName: 'Ali', admissionNumber: 'AUTO-4', className: 'Class 2', primaryParentContact: '0766000222', status: 'shifted' },
        s5: { firstName: 'Mtu', lastName: 'Bila', admissionNumber: 'AUTO-5', className: 'Class 1', primaryParentContact: 'N/A' },
        s6: { firstName: 'Zawadi', lastName: 'Y', admissionNumber: 'AUTO-6', className: 'Weird', primaryParentContact: '0788000333' },
      },
      anchor: { s1: { className: 'Class 4' }, s2: { className: 'Baby Class' }, s3: { className: 'Class 7' }, s4: { className: 'Class 2' }, s6: { className: 'Weird' } },
      target: {},
    },
    map: { students: { m1: { firstName: 'Ikram', lastName: 'K', admissionNumber: 'AUTO-9', classLevel: 'Middle Class', primaryParentContact: '0799000444', createdAt: Date.UTC(2026, 2, 1) } }, anchor: {}, target: {} },
    mau: { students: {}, anchor: {}, target: {} },
    // Bakari shifted in 2025 from Class 2 -> 2027 = Class 4 (the shifted rule beats the school record).
    shifted: { x1: { admissionNo: 'AUTO-4', studentName: 'BAKARI ALI', className: 'Class 2', shiftYear: 2025, parentContact: '0766000222' } },
    pfOld: { p1: { firstName: 'Rehema', lastName: 'Q', parentContact: '0700111222' } },
    pfNew: { p2: { firstName: 'Neema', lastName: 'Kitu', parentContact: '0755000111', socratesAdmissionNumber: 'AUTO-3' } },
    grad: { 2025: { g1: { admissionNo: 'AUTO-77', name: 'OLD BOY', class: 'Class 7', parentPhone: '0711999888' }, g2: { admissionNo: 'AUTO-78', name: 'GONE', class: 'Class 7', parentPhone: '0711999777', inactive: true } }, 2026: {} },
  };
}

test('2027 class: school records via SomapYearClass, shifted, finished, unknown', () => {
  const rows = A.collectRows(sampleData(), { feeYear: 2027, YC });
  const byKey = Object.fromEntries(rows.map((r) => [r.group + ':' + r.childKey, r]));
  assert.equal(byKey['socrates:adm:AUTO-1'].cls, 'Class 6', 'Class 4 in 2025 -> Class 6 in 2027');
  assert.equal(byKey['socrates:adm:AUTO-2'].cls, 'Pre Unit Class', 'Baby in 2025 -> Pre-Unit in 2027');
  assert.equal(byKey['socrates:adm:AUTO-3'].cls, A.FINISHED);
  assert.equal(byKey['shifted:adm:AUTO-4'].cls, 'Class 4');
  assert.equal(byKey['socrates:adm:AUTO-6'].cls, '', 'unresolvable: no guess');
  assert.equal(byKey['map:adm:AUTO-9'].cls, 'Pre Unit Class', 'registered 2026 in Middle -> Pre-Unit 2027');
  assert.equal(byKey['pfOld:name:REHEMA Q'].cls, A.FINISHED);
  assert.equal(byKey['grad7:adm:AUTO-77'].cls, A.FINISHED);
  assert.ok(!rows.some((r) => r.childKey === 'adm:AUTO-78'), 'inactive graduands are left out');
  assert.equal(byKey['socrates:adm:AUTO-1'].name, 'Amina', 'first name only');
});

test('one family (one link, one SMS) per unique phone; siblings merged; pdfAllowed', () => {
  const rows = A.collectRows(sampleData(), { feeYear: 2027, YC });
  const pdfPhones = new Set(['255712345678', '255755000111']);
  const { families, noPhone } = A.buildFamilies(rows, { pdfPhones });
  const phones = families.map((f) => f.msisdn);
  assert.equal(new Set(phones).size, phones.length, 'unique phones');
  assert.equal(noPhone, 1);
  const amina = families.find((f) => f.msisdn === '255712345678');
  assert.deepEqual(amina.children, [{ name: 'Juma', cls: 'Pre Unit Class' }, { name: 'Amina', cls: 'Class 6' }]);
  assert.equal(amina.pdfAllowed, true);
  const neema = families.find((f) => f.msisdn === '255755000111');
  assert.deepEqual(neema.children, [], 'finished primary: no own-class card');
  assert.equal(neema.finished, 1, 'same child in Socrates + Preform One counted once');
  assert.equal(neema.pdfAllowed, true, '2026 Class 7 family keeps the PDF');
  assert.deepEqual(neema.groups, ['socrates', 'pfNew']);
  const bakari = families.find((f) => f.msisdn === '255766000222');
  assert.deepEqual(bakari.children, [{ name: 'Bakari', cls: 'Class 4' }]);
  assert.equal(bakari.pdfAllowed, false);
  const zawadi = families.find((f) => f.msisdn === '255788000333');
  assert.deepEqual(zawadi.children, []); assert.equal(zawadi.unknown, 1);
  assert.deepEqual(A.linkPayload(amina), { ref: '255712345678', children: amina.children, pdf: true });
});

test('group labels follow the fee year', () => {
  assert.deepEqual(A.groupsFor(2027).map((g) => g.label).slice(4), ['Preform One 2025', 'Preform One 2026', 'Wahitimu Darasa la 7 (2025 na 2026)']);
  assert.equal(A.groupsFor(2028)[4].label, 'Preform One 2026');
});

test('unticked groups are left out; group counts', () => {
  const rows = A.collectRows(sampleData(), { feeYear: 2027, YC });
  const { families } = A.buildFamilies(rows, { groups: ['pfOld', 'grad7'], pdfPhones: new Set() });
  assert.deepEqual(families.map((f) => f.msisdn).sort(), ['255700111222', '255711999888']);
  const st = A.groupStats(rows);
  assert.deepEqual(st.socrates, { children: 6, phones: 4, noPhone: 1 });
  assert.deepEqual(st.grad7, { children: 1, phones: 1, noPhone: 0 });
});

test('the SMS: one part, school name first, year and link filled', () => {
  const key = 'Ab3dE5gH7jK9mN';
  const s = A.fillSms(A.DEFAULT_TEMPLATE, { shule: A.SMS_SCHOOL, mwaka: 2027, kiungo: A.linkFor(key) });
  assert.equal(s.text, `Socrates School: Ndugu mzazi, pokea ada yetu 2027 hapa: somapv2i.com/ada/?k=${key}`);
  assert.equal(s.parts, 1);
  assert.equal(core.countSmsParts(s.text).parts, 1);
  assert.deepEqual(s.missing, []);
  const bad = A.fillSms('{shule}: ada {mwaka} {kitu}', { shule: 'Socrates School', mwaka: 2027, kiungo: 'x' });
  assert.deepEqual(bad.missing, ['kitu']);
  assert.ok(core.hasUnfilledPlaceholder(bad.text));
});
