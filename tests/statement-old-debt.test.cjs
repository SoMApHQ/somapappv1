// The fee SMS names last year's debt and keeps this year's fee apart (invented children).
const test = require('node:test'); const assert = require('node:assert/strict'); const C = require('../shared/statement_core.js');
const T = (s) => Date.parse(s + 'T23:59:59+03:00'); const link = 'somapv2i.com/s/?k=Ab3dE5gH7jK9mN';
const snap = (carry, paid) => { let left = paid; const items = [[400000, '2027-01-10'], [319000, '2027-03-15']].map(([a, d], i) => { const amount = a + (i ? 0 : carry); const p = Math.min(left, amount); left -= p; return { label: 'Mkupuo ' + (i + 1), amount, carry: i ? 0 : carry, dueMs: T(d), paid: p }; }); return { paid, balance: 719000 + carry - paid, carry: carry ? { amount: carry, fromYear: 2026 } : null, debt: { value: 0 }, items, madeAt: 0 }; };
const sms = (list, now) => C.smsFor({ school: 'Socrates School', year: 2027, children: list.map(([name, s]) => ({ name, snapshot: s })), link, now });
const EARLY = T('2027-01-08'); const LATE = T('2027-01-15');
test('only 2026 debt; part paid; both; only late 2027; the total never changes', () => {
  const a = sms([['Amani', snap(150000, 0)]], EARLY); assert.match(a.text, /deni la 2026 ni 150,000/); assert.doesNotMatch(a.text, /umelipa 0|ada 2027/i); assert.equal(a.debt, 150000);
  const b = sms([['Neema', snap(150000, 60000)]], EARLY); assert.match(b.text, /deni la 2026: umelipa 60,000, bado 90,000/); assert.equal(b.debt, 90000);
  const c = sms([['Baraka', snap(150000, 0)]], LATE); assert.match(c.text, /deni la 2026: 150,000 na ada 2027 iliyochelewa: 400,000/); assert.equal(c.debt, 550000);
  const d = sms([['Zawadi', snap(0, 100000)]], LATE); assert.match(d.text, /ada 2027: lipa 300,000 sasa/); assert.doesNotMatch(d.text, /2026/);
  for (const x of [a, b, c, d]) assert.equal(x.parts, 1);
});
test('money that repaid the 2026 debt is never called a payment of 2027 fees', () => {
  assert.deepEqual(C.paidSplit(snap(150000, 200000)), { old: 150000, fee: 50000 }); assert.deepEqual(C.paidSplit(snap(0, 70000)), { old: 0, fee: 70000 });
  for (let p = 0; p <= 869000; p += 50000) for (const now of [EARLY, LATE]) { const s = C.statusOf(snap(150000, p), now); assert.ok((s.oldDebt || 0) <= s.debt); assert.equal(s.oldDebt || 0, s.debt ? Math.max(0, 150000 - p) : 0); }
});
test('two children, long names: still one SMS and the debt year is named', () => {
  const r = sms([['Maximilliana', snap(1150000, 0)], ['Christopherson', snap(150000, 0)]], LATE); assert.equal(r.parts, 1); assert.match(r.text, /2026: 1,300,000/); assert.equal(r.debt, 2100000);
});
