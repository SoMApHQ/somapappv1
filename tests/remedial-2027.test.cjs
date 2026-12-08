// Part D (Fomu build): remedial is a per-year setting and Class 6 moves to 4 instalments
// from 2027. 2026 and earlier must behave exactly as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function remedialCtx() {
  const html = read('dashboard.html');
  const L = html.slice(html.indexOf('      const L = (s) =>'), html.indexOf('      const CLASS_ALIASES'));
  const a = html.indexOf('      const REMEDIAL_DEFAULT_SETTINGS');
  const b = html.indexOf('      const remedialState = {');
  const c = html.indexOf('      function isRemedialClass');
  const d = html.indexOf('      function', c + 10);
  const ctx = { remedialState: { year: '2026' } };
  vm.createContext(ctx);
  vm.runInContext(L + html.slice(a, b) + html.slice(c, d) +
    ';this.rule=remedialRuleFor;this.label=remedialClassesLabel;this.isRem=isRemedialClass;', ctx);
  return ctx;
}

function configCtx() {
  const t = read('shared/finance_math.js');
  const ctx = { L: (s) => String(s || '').trim().toLowerCase() };
  vm.createContext(ctx);
  vm.runInContext(t.slice(t.indexOf('  const installmentConfigs = {'), t.indexOf('  function normalizePayments')) +
    ';this.g=getConfig;this.ic=installmentConfigs;', ctx);
  return ctx;
}

test('remedial 2026 keeps Class 4 & 7 at 18,000', () => {
  const r = remedialCtx();
  assert.strictEqual(r.rule(2026).monthlyPrice, 18000);
  assert.deepStrictEqual([...r.rule('2026').classes], [4, 7]);
  assert.strictEqual(r.label(2026), 'Class 4 & 7');
  assert.ok(r.isRem('Class 4', '2026') && r.isRem('class 7', 2026));
  assert.ok(!r.isRem('Class 6', '2026'));
  assert.strictEqual(r.rule(2025).monthlyPrice, 18000);
});

test('remedial 2027 is Class 4, 6 & 7 at 10,000', () => {
  const r = remedialCtx();
  assert.strictEqual(r.rule(2027).monthlyPrice, 10000);
  assert.strictEqual(r.label('2027'), 'Class 4, 6 & 7');
  for (const c of ['Class 4', 'Class 6', 'Class 7']) assert.ok(r.isRem(c, 2027), c);
  for (const c of ['Class 5', 'Class 3', 'Class 16']) assert.ok(!r.isRem(c, 2027), c);
});

test('Class 6 on 4 instalments from 2027 only', () => {
  const f = configCtx();
  const s = { classLevel: 'Class 6', paymentPlan: '6-instalments' };
  assert.strictEqual(f.g(s, 2026), f.ic.class6);
  assert.strictEqual(f.g(s, 2027), f.ic.class4_7);
  assert.strictEqual(f.g({ classLevel: 'Class 6', paymentPlan: 'Malipo kwa mwezi' }, 2027), f.ic.monthly);
  assert.strictEqual(f.g({ classLevel: 'Class 5', paymentPlan: '6-instalments' }, 2027), f.ic.class5);
});

test('finance.html and payment.html carry the same Class 6 rule', () => {
  assert.match(read('finance.html'), /c === 'class 6' && Number\(financeYear\) >= 2027/);
  assert.match(read('Tofinancehtml/payment.html'), /c === 'class 6' && Number\(targetYear\) >= 2027/);
});
