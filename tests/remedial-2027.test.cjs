// 2027 fee decisions (director, 2026-12-08). Every rule here is 2027-only: 2026 and earlier must
// behave exactly as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const sum = (a) => a.reduce((s, n) => s + n, 0);

// ---------------------------------------------------------------- remedial (dashboard.html)
function remedialCtx(nowIso) {
  const html = read('dashboard.html');
  const L = html.slice(html.indexOf('      const L = (s) =>'), html.indexOf('      const CLASS_ALIASES'));
  const ft = html.slice(html.indexOf('      const formatTsh = (value) =>'));
  const fmt = ft.slice(0, ft.indexOf(';') + 1);
  const a = html.indexOf('      const REMEDIAL_MONTHS = [');
  const b = html.indexOf('      function renderRemedialCard');
  const fixed = new Date(nowIso || '2027-03-20T12:00:00').getTime();
  class FixedDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(fixed); }
    static now() { return fixed; }
  }
  const ctx = { SOMAP_DEFAULT_YEAR: 2026, Date: FixedDate, Intl, Math, document: { getElementById: () => null, querySelector: () => null } };
  vm.createContext(ctx);
  vm.runInContext(L + fmt + html.slice(a, b) +
    ';this.S=remedialState;this.rule=remedialRuleFor;this.label=remedialClassesLabel;this.isRem=isRemedialClass;' +
    'this.rows=remedialRowsFromState;this.totals=remedialTotals;this.plan=remedialInstalmentPlan;this.periods=remedialPeriods;', ctx);
  return ctx;
}

test('remedial 2026 keeps Class 4 & 7, monthly at 18,000', () => {
  const r = remedialCtx();
  assert.strictEqual(r.rule(2026).monthlyPrice, 18000);
  assert.deepStrictEqual([...r.rule('2026').classes], [4, 7]);
  assert.strictEqual(r.label(2026), 'Class 4 & 7');
  assert.ok(r.isRem('Class 4', '2026') && r.isRem('class 7', 2026));
  assert.ok(!r.isRem('Class 6', '2026'));
  assert.strictEqual(r.plan(2026), null);
  assert.strictEqual(r.periods(2026).length, 8);
});

test('remedial 2027: Class 4, 6 & 7 in 4 mikupuo of 50/30/30/10 thousand', () => {
  const r = remedialCtx();
  assert.strictEqual(r.label('2027'), 'Class 4, 6 & 7');
  for (const c of ['Class 4', 'Class 6', 'Class 7']) assert.ok(r.isRem(c, 2027), c);
  for (const c of ['Class 5', 'Class 3', 'Class 16']) assert.ok(!r.isRem(c, 2027), c);
  const plan = r.plan(2027);
  assert.deepStrictEqual([...plan.map((p) => p.amount)], [50000, 30000, 30000, 10000]);
  assert.strictEqual(sum(plan.map((p) => p.amount)), 120000);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(plan.map((p) => [p.dueMonth, p.dueDay]))), [[1, 10], [3, 15], [4, 15], [5, 15]]);
  assert.deepStrictEqual([...plan.map((p) => p.key)], ['01', '03', '04', '05']);
});

function rows2027(nowIso, payments, concessions) {
  const r = remedialCtx(nowIso);
  r.S.year = '2027';
  r.S.settings = { monthlyPrice: 10000, dueDay: 5 };
  r.S.students = [{ id: 'a', classLevel: 'Class 6', firstName: 'A' }, { id: 'b', classLevel: 'Class 4', firstName: 'B' }];
  r.S.paymentsByStudent = payments || {};
  r.S.concessionsByStudent = concessions || {};
  return { r, rows: r.rows() };
}

test('remedial 2027: what is due follows the instalment windows', () => {
  // 20 March 2027: Mkupuo 1 (10 Jan) and 2 (15 Mar) are due = 80,000.
  const { r, rows } = rows2027('2027-03-20T12:00:00', { a: { '01': { amount: 50000 } } });
  const [a, b] = rows;
  assert.strictEqual(a.expectedToDate, 80000);
  assert.strictEqual(a.debtToDate, 30000);
  assert.strictEqual(a.expectedToAug, 120000);
  assert.strictEqual(a.debtToAugust, 70000);
  assert.strictEqual(a.paidMonthsCount, 1);
  assert.strictEqual(b.debtToDate, 80000);
  const t = r.totals(rows);
  assert.strictEqual(t.collected, 50000);
  assert.strictEqual(t.debtNow, 110000);
  assert.strictEqual(t.debtors, 2);
});

test('remedial 2027: nothing due before 10 January; paying ahead is not debt; all due after May', () => {
  assert.strictEqual(rows2027('2027-01-10T08:00:00').rows[0].debtToDate, 0);
  assert.strictEqual(rows2027('2027-01-11T08:00:00').rows[0].debtToDate, 50000);
  const ahead = rows2027('2027-03-01T08:00:00', { a: { '01': { amount: 80000 } } }).rows[0];
  assert.strictEqual(ahead.debtToDate, 0);
  assert.strictEqual(ahead.isDebtor, false);
  const late = rows2027('2027-06-01T08:00:00', { a: { '01': { amount: 50000 }, '03': { amount: 30000 } } }).rows[0];
  assert.strictEqual(late.expectedToDate, 120000);
  assert.strictEqual(late.debtToDate, 40000);
});

test('remedial 2027: a special favor reduces the instalments in its range', () => {
  const fav = { a: { monthlyPrice: 20000, startMonth: '03', endMonth: '05', reason: 'x' } };
  const a = rows2027('2027-06-01T08:00:00', {}, fav).rows[0];
  assert.strictEqual(a.expectedToAug, 50000 + 20000 * 3);
  assert.match(a.concessionSummary, /per mkupuo/);
});

// ---------------------------------------------------------------- Ada fees + joining form
test('Ada 2027: Class 4, 6 and 7 have no "mara 2"; mikupuo 4 + lipa yote 794,000 before 15 Dec', () => {
  const F = require(path.join(root, 'shared/ada_fees.js')).forYear(2027);
  for (const [id, last] of [['c4', 143000], ['c6', 188000], ['c7', 188000]]) {
    const p = F.plans[id];
    assert.strictEqual(p.twice, null, id);
    assert.strictEqual(p.monthly, null, id);
    assert.deepStrictEqual(p.instalments.amounts, [356000, 195000, 190000, last]);
    assert.strictEqual(sum(p.instalments.amounts), p.yearFee);
    assert.strictEqual(p.early, 794000);
  }
  assert.deepStrictEqual(F.earlyDeadline, [12, 15, -1]);
  // Chekechea, Pre-Unit and Class 1: left as they are (no early deadline yet).
  for (const id of ['chekechea', 'preunit', 'c1']) {
    assert.strictEqual(F.plans[id].early, null, id);
    assert.ok(F.plans[id].twice, id);
  }
});

test('joining form: exam classes choose only mikupuo 4 or lipa yote mapema', () => {
  const C = require(path.join(root, 'shared/fomu_core.js'));
  for (const c of ['Class 4', 'Class 6', 'Class 7']) assert.deepStrictEqual(C.allowedPlans(c), ['m4', 'early']);
  assert.deepStrictEqual(C.allowedPlans('Class 1'), ['monthly', 'twice', 'early']);
  assert.deepStrictEqual(C.allowedPlans('Class 5'), ['monthly', 'm6', 'twice', 'early']);
  assert.strictEqual(C.planAmounts(2027, 'Class 6', 'twice'), null);
});

test('Ada page: the all-classes PDF table survives a class with no "mara 2"', () => {
  assert.match(read('ada/ada.js'), /p\.twice \? `\$\{tsh\(p\.twice\.amounts\[0\]\)\} x 2` : '-'/);
});

// ---------------------------------------------------------------- Finance fallback
function financeCtx() {
  const t = read('shared/finance_math.js');
  const ctx = { L: (s) => String(s || '').trim().toLowerCase(), global: {} };
  vm.createContext(ctx);
  vm.runInContext(t.slice(t.indexOf('  function apportion(total, weights){'), t.indexOf('  function normalizePayments')) +
    ';this.g=getConfig;this.ic=installmentConfigs;this.ap=apportion;this.rule=feeRuleConfig;', ctx);
  return ctx;
}
const CLASSES = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
const PLANS = ['6-instalments', '4-instalments', '2-instalments', '2 instalments', '', 'Malipo kwa mwezi', 'monthly', 'Full payment', 'yearly',
  'Dirisha la malipo (6)', 'Mku. 4 (4)', 'Lipa yote mapema'];

test('Finance 2027: Class 4, 6 and 7 use exactly the Ada mikupuo amounts and windows', () => {
  const f = financeCtx();
  for (const [cls, fee, last] of [['Class 4', 884000, 143000], ['Class 6', 929000, 188000], ['Class 7', 929000, 188000]]) {
    for (const plan of ['6-instalments', '4-instalments', '2 instalments', '2-instalments', '', 'Malipo kwa mwezi', 'Mku. 4 (4)']) {
      const c = f.g({ classLevel: cls, paymentPlan: plan }, 2027);
      assert.strictEqual(c.type, '4', `${cls} "${plan}"`);
      assert.deepStrictEqual([...f.ap(fee, c.weights)], [356000, 195000, 190000, last], `${cls} "${plan}"`);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(c.windows)), [
        { from: [12, 1], to: [1, 10] }, { from: [3, 1], to: [3, 15] }, { from: [4, 1], to: [4, 15] }, { from: [5, 1], to: [5, 15] }]);
    }
    for (const plan of ['Full payment', 'yearly', 'Lipa yote mapema']) {
      const c = f.g({ classLevel: cls, paymentPlan: plan }, 2027);
      assert.strictEqual(c.type, 'full', `${cls} "${plan}"`);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(c.windows)), [{ from: [12, 1], to: [12, 15] }]);
    }
  }
});

test('Finance 2027: "4-instalments" is recognised as a 4-instalment plan', () => {
  const f = financeCtx();
  assert.strictEqual(f.g({ classLevel: 'Class 5', paymentPlan: '4-instalments' }, 2027), f.ic.class4_7);
  assert.strictEqual(f.g({ classLevel: 'Class 2', paymentPlan: '4-Instalments' }, 2027), f.ic.class4_7);
  // 2026: unchanged (the old rule did not read "4-instalments").
  assert.strictEqual(f.g({ classLevel: 'Class 5', paymentPlan: '4-instalments' }, 2026), f.ic.class5);
});

test('Finance 2025/2026: no class or plan changes', () => {
  const f = financeCtx();
  const expected = (cls, plan) => {
    // The rule as it was before the 2027 decisions (copied from before-fomu).
    const p = plan.toLowerCase(), c = cls.toLowerCase();
    const isFour = p.includes('(4)') || /\b4\s*inst/.test(p) || /mku\.?\s*4/.test(p);
    const isSix = p.includes('(6)') || /\b6\s*inst/.test(p) || /dirisha la malipo\s*\(6\)/.test(p);
    if (p.includes('monthly') || p.includes('mwezi')) return 'monthly';
    if (p.includes('2')) return '2inst';
    if (p.includes('full')) return 'full';
    if (isFour || (p.includes('inst') && (c === 'class 4' || c === 'class 7'))) return 'class4_7';
    if (isSix || p.includes('inst')) {
      if (['class 1', 'class 2', 'class 3'].includes(c)) return 'lower';
      if (c === 'class 5') return 'class5';
      if (c === 'class 6') return 'class6';
    }
    if (['class 1', 'class 2', 'class 3'].includes(c)) return 'lower';
    if (c === 'class 4' || c === 'class 7') return 'class4_7';
    if (c === 'class 5') return 'class5';
    if (c === 'class 6') return 'class6';
    return 'lower';
  };
  for (const y of [2025, 2026]) for (const cls of CLASSES) for (const plan of PLANS) {
    assert.strictEqual(f.rule({ classLevel: cls, paymentPlan: plan }, y), null);
    assert.strictEqual(f.g({ classLevel: cls, paymentPlan: plan }, y), f.ic[expected(cls, plan)], `${y} ${cls} "${plan}"`);
  }
});

test('finance.html, payment.html and workersattendance.html use the shared 2027 rule', () => {
  assert.match(read('finance.html'), /window\.SomapFeeRules\.configFor\(student, financeYear\)/);
  assert.match(read('Tofinancehtml/payment.html'), /window\.SomapFeeRules\.configFor\(student, targetYear\)/);
  const w = read('workershtml/workersattendance.html');
  assert.match(w, /window\.SomapFeeRules\.configFor\(student, academicYear\)/);
  assert.doesNotMatch(w, /financeCallGetConfig\(student\)/);
  assert.match(read('shared/finance_math.js'), /global\.SomapFeeRules = \{ configFor: feeRuleConfig/);
});

// ---------------------------------------------------------------- bank audit
function bankEngine() {
  const ctx = { window: {}, Intl, JSON, Math, Number, String, Object, Array };
  vm.createContext(ctx);
  vm.runInContext(read('Tojs/bank-audit/bank_audit_engine.js'), ctx);
  return ctx.window.SomapBankAuditEngine;
}

test('bank audit: 2026 settings unchanged, 2027 uses the 4 remedial mikupuo and Class 6', () => {
  const E = bankEngine();
  const plain = JSON.stringify(E.mergeSettings({}));
  assert.strictEqual(JSON.stringify(E.mergeSettings({}, 2026)), plain);
  assert.strictEqual(JSON.stringify(E.mergeSettings({ remedialMonthlyAmount: 18000 }, '2026')), JSON.stringify(E.mergeSettings({ remedialMonthlyAmount: 18000 })));
  assert.strictEqual(E.mergeSettings({}, 2026).remedialMonthlyAmount, 18000);
  const s = E.mergeSettings({}, 2027);
  assert.deepStrictEqual([...s.remedialInstalments], [50000, 30000, 30000, 10000]);
  assert.strictEqual(s.remedialMonthlyAmount, null);
  assert.ok(s.keywords.remedial.includes('class 6'));
  assert.ok(!E.mergeSettings({}, 2026).keywords.remedial.includes('class 6'));
  // A saved monthly amount cannot turn 2027 back into monthly.
  assert.strictEqual(E.mergeSettings({ remedialMonthlyAmount: 18000 }, 2027).remedialMonthlyAmount, null);
});
