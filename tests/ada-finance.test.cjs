// Ada <-> Finance (shared/ada_finance.js) and the payment reference check (shared/payment_ref.js).
const test = require('node:test');
const assert = require('node:assert');
const FEES = require('../shared/ada_fees.js');
const AF = require('../shared/ada_finance.js');
const REF = require('../shared/payment_ref.js');

const sum = (a) => a.reduce((s, n) => s + n, 0);
const ada = FEES.staticYear(2027);
const target = AF.financeConfigFromAda(ada);

test('every class gets the Ada fee, and instalments add up to it', () => {
  const want = { 'Baby Class': 408000, 'Middle Class': 408000, 'Pre Unit Class': 456000, 'Class 1': 564000, 'Class 2': 719000, 'Class 3': 719000, 'Class 4': 884000, 'Class 5': 854000, 'Class 6': 929000, 'Class 7': 929000 };
  for (const [cls, fee] of Object.entries(want)) {
    const node = target.classes[cls];
    assert.strictEqual(node.feePerYear, fee, cls);
    if (node.installments) assert.strictEqual(sum(Object.values(node.installments).map((r) => r.amount)), fee, cls);
  }
});

test('Class 1 and Chekechea default to monthly; Class 6 has 4 mikupuo; mkupuo 6 ends 15 September', () => {
  assert.strictEqual(target.classes['Class 1'].installments, undefined);
  assert.strictEqual(target.classes['Class 1'].defaultPlanId, 'monthly-47k-2027');
  assert.strictEqual(target.classes['Baby Class'].defaultPlanId, 'monthly-34k-2027');
  assert.strictEqual(Object.keys(target.classes['Class 6'].installments).length, 4);
  const six = Object.values(target.classes['Class 5'].installments);
  assert.deepStrictEqual(six[5].window.to, [9, 15]);
  assert.deepStrictEqual(six[0].window.from, [12, 1]);
});

test('monthly plans: double January and July, nothing in November and December', () => {
  const p = target.financePlans['monthly-34k-2027'];
  assert.strictEqual(sum(p.schedule.map((r) => r.amount)), 408000);
  assert.deepStrictEqual(p.schedule.map((r) => r.label.slice(-3)), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct']);
  assert.strictEqual(p.schedule[0].amount, 68000);
  assert.strictEqual(p.schedule[6].amount, 68000);
});

test('approval records stay inside the target year and use the financeconfig shape', () => {
  let n = 0;
  const recs = AF.approvalRecords(target, { schoolId: 'socrates-school', recordedBy: 't', now: 1, pushKey: () => 'k' + (n++), existing: {} });
  assert.strictEqual(recs.length, 11);
  for (const r of recs) {
    assert.strictEqual(r.sourceModule, 'financeconfig');
    assert.strictEqual(r.status, 'pending');
    for (const op of r.modulePayload.operations) assert.match(op.path, /^(feesStructure|installmentPlans|finance)\/2027\//);
  }
  const bad = { ...target, year: 2026, classes: { 'Class 1': { ...target.classes['Class 1'] } } };
  // A 2026 target can only ever produce 2026 paths, and the page refuses years already started.
  assert.ok(!AF.queueYearAllowed(2026, 2026));
  assert.ok(AF.queueYearAllowed(2027, 2026));
  assert.ok(!AF.queueYearAllowed(2027, 2027));
  assert.ok(AF.approvalRecords(bad, { now: 1, pushKey: () => 'x', existing: {}, skipPlans: true }).every((r) => r.modulePayload.operations.every((op) => op.path.startsWith('feesStructure/2026/'))));
});

test('diff is empty once Finance holds the Ada configuration', () => {
  const current = { classes: target.classes, installmentPlans: target.installmentPlans, financePlans: target.financePlans };
  assert.deepStrictEqual(AF.diff(target, current), []);
  const old = { classes: { 'Class 2': { feePerYear: 645000, defaultPlanId: '6-instalments', installments: {} } } };
  assert.ok(AF.diff(target, old).some((d) => d.key === 'Class 2' && d.notes.some((x) => x.includes('645,000 -> 719,000'))));
});

test('overlay: Finance wins only for classes set through this flow; old Finance rows never reach parents', () => {
  const finance = { classes: JSON.parse(JSON.stringify(target.classes)) };
  finance.classes['Class 2'].feePerYear = 730000;
  finance.classes['Class 2'].installments.mkupuo6.amount = 108000;
  finance.classes['Class 4'] = { feePerYear: 820000, installments: { a: { amount: 820000, window: { from: [12, 1], to: [1, 10] } } } }; // old row: no planOptions
  const out = AF.adaOverlayFromFinance(ada, finance);
  assert.strictEqual(out.plans.c23.yearFee, 730000);
  assert.strictEqual(out.plans.c23.instalments.amounts[5], 108000);
  assert.strictEqual(out.plans.c4.yearFee, 884000);
  assert.strictEqual(AF.adaOverlayFromFinance(ada, null).plans.c6.yearFee, 929000);
  assert.strictEqual(FEES.staticYear(2027).plans.c23.yearFee, 719000, 'the built-in table is never changed');
});

test('ada_fees: setLive installs the Finance table, forYear falls back to the built-in one', () => {
  assert.strictEqual(FEES.forYear(2027).plans.c23.yearFee, 719000);
  const live = JSON.parse(JSON.stringify(ada)); live.plans.c23.yearFee = 1;
  FEES.setLive(2027, live);
  assert.strictEqual(FEES.forYear(2027).plans.c23.yearFee, 1);
  assert.strictEqual(FEES.staticYear(2027).plans.c23.yearFee, 719000);
  FEES.setLive(2027, ada);
});

test('lipa yote mapema: proposed only when the full early amount was paid by 15 December', () => {
  const dl = AF.earlyDeadlineMs(ada);
  assert.strictEqual(new Date(dl).toISOString(), '2026-12-15T20:59:59.999Z');
  const node = target.classes['Class 4'];
  const base = { ada, classLevel: 'Class 4', classNode: node };
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 794000, ts: dl - 1000 }] }).fee, 794000);
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 500000, ts: dl - 1000 }, { amount: 294000, ts: dl + 1000 }] }), null);
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 794000, ts: dl }], override: { planId: 'lipa-yote-2027' } }), null);
  assert.strictEqual(AF.earlyProposal({ ada, classLevel: 'Class 1', classNode: target.classes['Class 1'], payments: [{ amount: 999999, ts: 1 }] }), null, 'Class 1 has no early price');
  const rec = AF.earlyOverrideRecord({ fee: 794000, planId: 'lipa-yote-2027', planName: 'Lipa yote mapema (2027)', paidByDeadline: 794000 }, { year: 2027, studentId: 'abc', approvalId: 'p1', now: 1, recordedBy: 't' });
  assert.deepStrictEqual(rec.modulePayload.operations.map((o) => o.path), ['finance/2027/studentFees/abc', 'finance/2027/studentPlans/abc', 'finance/2027/studentCustomSchedules/abc', 'studentOverrides/2027/abc']);
  assert.throws(() => AF.earlyOverrideRecord({ fee: 1 }, { year: 2027, studentId: 'a/b' }));
});

test('payment reference: real bank and mobile-money refs pass; empty, N/A, dates and names fail', () => {
  for (const ok of ['101AGD226012G58E', '427PD26110400578', 'P1167965', '421aad13', '19E00D2259366AF6', 'CFX98879', 'DAD5M9RSMPR', '101TPFT260134393']) assert.ok(REF.check(ok).ok, ok);
  for (const bad of ['', '   ', 'N/A', 'na', 'Bank', 'NMB', '10032026', '2026-03-10', '10/3/26', '27/12/2025', 'REHEMACONFIRM', 'MNYORE', 'madam rehema has approved', 'Rehm998', 'refRHMA2', 'CHRISTIAN FROM SOMAP 2025', '000000', '12345']) assert.ok(!REF.check(bad).ok, bad);
  assert.strictEqual(REF.check(' 101agd 2260-12g58e ').ref, '101AGD226012G58E');
});

test('lipa yote proposal skips children who paid by the early-offer cutoff (a setting) or have a per-child fee', () => {
  const fs = require('fs'); const path = require('path'); const vm = require('vm');
  const g = { console }; g.window = g; vm.createContext(g);
  for (const f of ['shared/ada_fees.js', 'shared/ada_finance.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), g);
  const AF = g.SomapAdaFinance; const ada = g.SomapAdaFees.staticYear ? g.SomapAdaFees.staticYear(2027) : g.SomapAdaFees.forYear(2027);
  assert.deepStrictEqual(Array.from(ada.earlyOfferCutoff), [11, 10, -1]);
  const cut = AF.earlyOfferCutoffMs(ada);
  assert.strictEqual(new Date(cut + 3 * 3600 * 1000).toISOString().slice(0, 10), '2026-11-10', 'end of 10 Nov 2026, Tanzania time');
  const base = { ada, classLevel: 'Class 6', classNode: null };
  const dl = AF.earlyDeadlineMs(ada);
  assert.ok(AF.earlyProposal({ ...base, payments: [{ amount: 794000, ts: cut + 60000 }] }), 'paid after 10 Nov: normal rule');
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 800000, ts: cut - 60000 }] }), null, 'paid by 10 Nov: early offer, decided per child');
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 100000, ts: cut - 60000 }, { amount: 794000, ts: dl - 1000 }] }), null, 'any payment by the cutoff');
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 794000, ts: dl - 1000 }], feeOverride: { feePerYear: 690000, locked: true } }), null, 'per-child fee');
  assert.strictEqual(AF.earlyProposal({ ...base, payments: [{ amount: 794000, ts: dl - 1000 }], override: { feePerYear: 929000 } }), null, 'override with a fee');
  assert.strictEqual(AF.earlyProposal({ ...base, ada: { ...ada, earlyOfferCutoff: null }, payments: [{ amount: 800000, ts: cut - 60000 }] }).fee, 794000, 'no cutoff set: old behaviour');
});

test('early offer (10 Nov): Class 4/6/7 ada = paid - remedial 120,000 recorded as paid; Class 2/3/5 fee = paid; held payments not counted', () => {
  const fs = require('fs'); const path = require('path'); const vm = require('vm');
  const g = { console }; g.window = g; vm.createContext(g);
  for (const f of ['shared/ada_fees.js', 'shared/ada_finance.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), g);
  const AF = g.SomapAdaFinance; const ada = g.SomapAdaFees.staticYear ? g.SomapAdaFees.staticYear(2027) : g.SomapAdaFees.forYear(2027);
  const cut = AF.earlyOfferCutoffMs(ada);
  const p = (amount, d = -86400000, hold = false) => ({ amount, ts: cut + d, hold });
  const c6 = AF.offerProposal({ ada, classLevel: 'Class 6', payments: [p(810000)] });
  assert.strictEqual(c6.fee, 690000);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c6.remedial.parts)), [{ key: '01', amount: 50000 }, { key: '03', amount: 30000 }, { key: '04', amount: 30000 }, { key: '05', amount: 10000 }]);
  const witness = AF.offerProposal({ ada, classLevel: 'Class 4', payments: [p(704000), p(704000, -86400000, true)] });
  assert.strictEqual(witness.fee, 584000, 'one 704,000 counted, the held copy not');
  assert.strictEqual(AF.offerProposal({ ada, classLevel: 'Class 3', payments: [p(520000)] }).fee, 520000);
  assert.strictEqual(AF.offerProposal({ ada, classLevel: 'Class 3', payments: [p(609000, 86400000)] }), null, 'paid after the cutoff: normal rules');
  assert.strictEqual(AF.offerProposal({ ada, classLevel: 'Pre Unit Class', payments: [p(100000)] }).kind, 'partial');
  const rec = AF.offerOverrideRecord(c6, { year: 2027, studentId: '-S1', studentName: 'SASHA', studentAdm: 'AUTO-1', approvalId: '-A1', now: 5, recordedBy: 'x', cutoffText: '10 Novemba', paidDate: '2026-11-05' });
  assert.strictEqual(rec.modulePayload.configAction, 'ada:early-offer');
  const paths = rec.modulePayload.operations.map((o) => o.path);
  assert.ok(paths.includes('finance/2027/studentFees/-S1') && paths.includes('remedial/payments/2027/-S1/05'));
  assert.strictEqual(rec.modulePayload.operations[0].value.feePerYear, 690000);
  assert.strictEqual(rec.modulePayload.operations[1].value.planId, 'lipa-yote-2027');
});

test('diff: Finance as Firebase stores it (no null fields, keys in its own order) equals the Ada config', () => {
  const ADA = require('../shared/ada_fees.js');
  const AFx = require('../shared/ada_finance.js');
  const target = AFx.financeConfigFromAda(ADA.staticYear(2027));
  // What Firebase gives back: nulls dropped, object keys sorted.
  const stored = (v) => {
    if (Array.isArray(v)) return v.map(stored);
    if (v && typeof v === 'object') { const o = {}; Object.keys(v).sort().forEach((k) => { if (v[k] !== null && v[k] !== undefined) o[k] = stored(v[k]); }); return o; }
    return v;
  };
  const current = { classes: stored(target.classes), installmentPlans: stored(target.installmentPlans), financePlans: stored(target.financePlans) };
  assert.deepEqual(AFx.diff(target, current), []);
  // A real change is still seen.
  current.classes['Class 2'].planOptions.monthly.amount += 1000;
  assert.match(JSON.stringify(AFx.diff(target, current)), /plan options/);
});
