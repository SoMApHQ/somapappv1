// Fomu PDF wording helpers (shared/fomu_pdf.js): dates in words, plan sentences per class, 2027 plan sets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const adaCore = require('../shared/ada_core.js');
const fees = require('../shared/ada_fees.js').forYear(2027);
const C = require('../shared/fomu_core.js');

// fomu_pdf.js is a browser script: run it with a stand-in global.
const ctx = { self: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/fomu_pdf.js'), 'utf8'), ctx);
const P = ctx.self.SomapFomuPdf;

test('dates are written in words, in Swahili', () => {
  assert.equal(P._dayWords('2018-12-08'), '8 Desemba 2018');
  assert.equal(P._dayWords('2027-01-01'), '1 Januari 2027');
  assert.equal(P._dayWords(''), '');
  assert.equal(P._dayWords(null), '');
});

test('monthly plan sentence: amount, double months, free months and total', () => {
  const plan = adaCore.planFor(fees, 'Class 5');
  const info = P._planInfo(fees, plan, 'monthly');
  assert.equal(info.title, 'Kila mwezi');
  assert.equal(info.total, 876000);
  assert.equal(info.text, 'Mpango wa kulipa kila mwezi: TSh 73,000 kwa mwezi (Januari na Julai TSh 146,000; Novemba na Desemba hakuna malipo). Jumla TSh 876,000.');
  assert.equal(info.months.length, 12);
  assert.equal(info.months.reduce((a, m) => a + m.amount, 0), 876000, 'the month strip adds up to the total');
});

test('Class 6 in 2027: mikupuo 4 or early only, and every plan text uses TSh and no dash', () => {
  const plan = adaCore.planFor(fees, 'Class 6');
  const ids = C.allowedPlans('Class 6');
  assert.deepEqual([...ids], ['m4', 'early']);
  const m4 = P._planInfo(fees, plan, 'm4');
  assert.equal(m4.title, 'Mikupuo 4');
  assert.equal(m4.points.length, 4);
  assert.equal(m4.points.reduce((a, p) => a + p.amount, 0), m4.total);
  const early = P._planInfo(fees, plan, 'early');
  assert.match(early.text, /kabla ya 15 Desemba 2026/);
  for (const id of ids) {
    const t = P._planInfo(fees, plan, id).text;
    assert.match(t, /TSh \d/);
    assert.doesNotMatch(t, / - |undefined|NaN/);
  }
});

test('pay-all plan without an early price is not called "mapema"', () => {
  const plan = { ...adaCore.planFor(fees, 'Class 5'), early: 0 };
  const info = P._planInfo(fees, plan, 'early');
  assert.equal(info.title, 'Kulipa yote kwa mara moja');
  assert.match(info.text, /Tarehe ya mwisho itatangazwa na shule/);
});
