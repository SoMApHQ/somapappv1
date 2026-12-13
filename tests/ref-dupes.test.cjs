// Duplicate references in approvals.html: keep the oldest copy per child, flag the same ref on another child.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  const g = { console, window: {} };
  g.window.window = g.window;
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'shared', 'payment_ref.js'), 'utf8').replace(/\broot\.SomapPaymentRef\b/, 'window.SomapPaymentRef'), g);
  if (!g.window.SomapPaymentRef) g.window.SomapPaymentRef = g.SomapPaymentRef;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Todashboardhtml', 'ref_dupes.js'), 'utf8'), Object.assign(g, g.window));
  return g.window.SomapRefDupes || g.SomapRefDupes;
}
const pay = (id, ref, key, created, extra = {}) => ({ approvalId: id, pendingPath: `approvalsPending/${id}`, sourceModule: 'finance', status: 'pending', createdAt: created, studentAdm: 'ADM-' + key, studentName: 'Kid ' + key, paymentReferenceCode: ref, amountPaidNow: 520000, modulePayload: { studentKey: key, payment: { amount: 520000, referenceCode: ref } }, ...extra });

test('five copies of one ref for one child: the oldest stays, four are rejected (any amount, DUPLICATE marks included)', () => {
  const RD = load();
  assert.ok(RD, 'module loaded');
  const rows = [
    pay('-c2', '421aad13', 'K1', 2000, { status: 'DUPLICATE' }),
    pay('-c1', '421aad13', 'K1', 1000),
    pay('-c3', '421AAD13', 'K1', 3000, { status: 'DUPLICATE', amountPaidNow: 1 }),
    pay('-c4', '421 aad13', 'K1', 4000, { status: 'DUPLICATE' }),
    pay('-c5', '421aad13', 'K1', 5000, { status: 'DUPLICATE' }),
  ];
  const p = RD.plan(rows);
  assert.deepEqual(p.later.map((x) => x.record.approvalId).sort(), ['-c2', '-c3', '-c4', '-c5']);
  assert.ok(p.later.every((x) => x.keep.approvalId === '-c1'));
  assert.equal(p.restore.length, 0);
  assert.equal(p.cross.size, 0);
});

test('the oldest copy was marked DUPLICATE earlier: it is kept and restored to pending', () => {
  const RD = load();
  const p = RD.plan([pay('-a', 'P1167965X', 'K1', 1000, { status: 'DUPLICATE' }), pay('-b', 'P1167965X', 'K1', 2000)]);
  assert.deepEqual(p.later.map((x) => x.record.approvalId), ['-b']);
  assert.deepEqual(p.restore.map((x) => x.approvalId), ['-a']);
});

test('same ref on two different children: nothing rejected, both flagged; placeholders, dates and configs ignored', () => {
  const RD = load();
  const rows = [
    pay('-x', '427PD26110400578', 'K1', 1000), pay('-y', '427PD26110400578', 'K2', 2000),
    pay('-n1', 'N/A', 'K3', 1), pay('-n2', 'N/A', 'K3', 2), pay('-d1', '10112026', 'K4', 1), pay('-d2', '10112026', 'K4', 2),
    { approvalId: '-cfg', sourceModule: 'financeconfig', paymentReferenceCode: '427PD26110400578', modulePayload: {} },
  ];
  const p = RD.plan(rows);
  assert.equal(p.later.length, 0);
  assert.deepEqual([...p.cross.keys()].sort(), ['approvalsPending/-x', 'approvalsPending/-y']);
  assert.equal(p.cross.get('approvalsPending/-x')[0].approvalId, '-y');
  assert.match(RD.bannerHtml({ others: [{ name: 'Kid K2', status: 'pending' }], sameParent: false }), /REF IMETUMIKA KWA MTOTO MWINGINE/);
});

test('transport and graduation use the same rule; the child is matched by key or admission number', () => {
  const RD = load();
  const t1 = { approvalId: '-t1', sourceModule: 'transport', createdAt: 1, studentAdm: 'AUTO-9', modulePayload: { payment: { reference: 'NMB99887766' } } };
  const t2 = { approvalId: '-t2', sourceModule: 'transport', createdAt: 2, studentAdm: 'AUTO-9', modulePayload: { admission: 'AUTO-9', payment: { reference: 'nmb99887766' } } };
  const p = RD.plan([t2, t1]);
  assert.deepEqual(p.later.map((x) => x.record.approvalId), ['-t2']);
});
