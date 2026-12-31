// Taarifa ya malipo / Lipa sasa / receipts / reference index.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { syncPendingRefs } from '../src/statement.js';
import { createFirebaseReader } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';
import smsCore from '../../shared/sms_core.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const EAT = 3 * 3600 * 1000;
const at = (iso) => Date.parse(iso + '+03:00');
const Y = 2026; // the year of this test's own dates (Dec 2026), not the real clock
const SHABANI = { studentId: '-OaUxBeVSWOTDLy8LHPf', adm: 'AUTO-1759324840539', name: 'SHABANI JUMA MFUNDO', cls: 'Class 5' };
const SISTER = { studentId: '-OsisterXYZ123', adm: 'AUTO-1759324840540', name: 'AMINA JUMA', cls: 'Class 2' };
const SNAP = (o = {}) => ({ name: 'Shabani', fullName: 'SHABANI JUMA MFUNDO', adm: SHABANI.adm, cls: 'Class 5', plan: 'Mikupuo 6 (2027)', fee: 854000, paid: 0, balance: 854000, carry: null,
  debt: { value: 0, overdue: false, label: '-' }, items: [{ label: 'Mkupuo 1', amount: 227000, carry: 0, dueMs: at('2027-01-10T23:59:59'), paid: 0 }], payments: [], transport: { uses: true, monthly: 33000, debt: 0 }, ...o });

async function world() {
  const w = await makeWorld();
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  const hf = { profile: { role: 'head_finance', fullNameUpper: 'REHEMA TEST', phone: '0755444555', active: true } };
  for (const yy of [Y, Y + 1]) w.rtdb[`years/${yy}/workers`] = { '-HF': hf };
  const r = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: 40, note: 'test' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return w;
}
async function pub(w, method, path, body) {
  const later = [];
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers: { 'CF-Connecting-IP': '10.3.3.3', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json() };
}
async function setup(w, { test = false, children = [SHABANI, SISTER] } = {}) {
  const l = await call(worker, w, 'POST', '/s/links', { email: ADMIN, body: { schoolId: SOC, year: 2027, families: [{ ref: (test ? 'test:' : '') + '0686828732', children }] } });
  assert.equal(l.status, 200, JSON.stringify(l.data));
  const sn = await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: SHABANI.studentId, adm: SHABANI.adm, data: SNAP() }, { studentId: SISTER.studentId, adm: SISTER.adm, data: SNAP({ name: 'Amina', adm: SISTER.adm, cls: 'Class 2', transport: null }) }] } });
  assert.equal(sn.data.saved, 2);
  return l.data.keys[0].key;
}
const PAY = (k, o = {}) => ({ k, studentId: SHABANI.studentId, module: 'fees', amount: 227000, paidDate: '2026-12-12', method: 'Benki (NMB)', ref: '101AGD226347XYZ1', paidBy: 'Juma Mfundo', payerContact: '0686828732', ...o });

test('statement: the family sees its children with finance.html snapshots; no phone in the answer', async () => {
  const w = await world();
  const k = await setup(w);
  const v = await pub(w, 'GET', `/s?k=${k}`);
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.children.length, 2);
  assert.equal(v.data.children[0].snapshot.fee, 854000);
  assert.equal(v.data.school.tin, '135-547-565');
  assert.equal(v.data.school.bank.accountNumber, '42810009574');
  assert.equal(JSON.stringify(v.data).includes('0686828732'), false);
});

test('Lipa sasa: bad refs refused; a used ref refused for the same child and for a stranger; a sibling on the same phone may share it', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const k = await setup(w);
  for (const ref of ['N/A', '10032026', 'REHEMACONFIRM']) assert.equal((await pub(w, 'POST', '/s/pay', PAY(k, { ref }))).data.code, 'BAD_REF', ref);
  const ok = await pub(w, 'POST', '/s/pay', PAY(k));
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const again = await pub(w, 'POST', '/s/pay', PAY(k));
  assert.equal(again.data.code, 'USED_SAME_CHILD');
  assert.equal(again.data.message, 'Namba hii ya kumbukumbu imeshatumika kwa mtoto huyu.');
  const sister = await pub(w, 'POST', '/s/pay', PAY(k, { studentId: SISTER.studentId, amount: 100000 }));
  assert.equal(sister.status, 200, 'sibling on the same parent phone may share one slip');
  // A stranger (another family) with the same ref is refused.
  w.env.DB.sqlite.exec("INSERT INTO pay_refs (school_id, ref, source_id, module, student_key, student_adm, amount, year, status, source, updated_at) VALUES ('socrates-school', '101AGD2260001ABC', 'h1', 'finance', '-Stranger1', 'AUTO-1', 1000, 2026, 'approved', 'history', 1)");
  const stranger = await pub(w, 'POST', '/s/pay', PAY(k, { ref: '101agd 2260001abc' }));
  assert.equal(stranger.data.code, 'USED');
  assert.equal(stranger.data.message, 'Namba hii ya kumbukumbu imeshatumika.');
  const transport = await pub(w, 'POST', '/s/pay', PAY(k, { studentId: SISTER.studentId, module: 'transport', month: 1, ref: '101AGD226347QQQ2' }));
  assert.equal(transport.data.code, 'NO_TRANSPORT');
});

test('test link: the Head of Finance alert goes to the tester, marked JARIBIO; real link: to the Head of Finance (batched)', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const kt = await setup(w, { test: true });
  await pub(w, 'POST', '/s/pay', PAY(kt));
  const t = w.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'malipotest:%'");
  assert.equal(t.length, 1);
  assert.equal(t[0].msisdn, '255686828732');
  assert.equal(t[0].text, 'Socrates School: JARIBIO - Malipo ya wazazi: 1 yanasubiri idhini. Fungua: somapv2i.com/Todashboardhtml/approvals.html');
  assert.equal(w.env.DB.rows("SELECT * FROM messages WHERE ref LIKE 'malipofin:%'").length, 0);
  const w2 = await world();
  w2.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const k = await setup(w2);
  await pub(w2, 'POST', '/s/pay', PAY(k));
  const f = w2.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'malipofin:%'");
  assert.equal(f.length, 1);
  assert.equal(f[0].msisdn, '255755444555');
  assert.equal(f[0].text, 'Socrates School: Malipo ya wazazi: 1 yanasubiri idhini. Fungua: somapv2i.com/Todashboardhtml/approvals.html');
});

test('approval: receipt number SOC-2027-000001, parent SMS with the receipt link; receipt page shows words and the year summary', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const k = await setup(w);
  const sub = await pub(w, 'POST', '/s/pay', PAY(k));
  const pend = await call(worker, w, 'GET', `/s/pending?school=${SOC}`, { email: ADMIN });
  assert.equal(pend.data.items.length, 1);
  assert.ok(pend.data.reasons.includes('Slip haisomeki') && pend.data.reasons.includes('Malipo yamerudiwa'));
  await call(worker, w, 'POST', '/s/queued', { email: ADMIN, body: { schoolId: SOC, items: [{ id: sub.data.id, approvalId: '-P9appr1' }] } });
  const rc = await call(worker, w, 'POST', '/receipts/assign', { email: ADMIN, body: { schoolId: SOC, year: 2027, approvalId: '-P9appr1', studentId: SHABANI.studentId, adm: SHABANI.adm, name: SHABANI.name, cls: 'Class 5', module: 'finance', amount: 227000, ref: '101AGD226347XYZ1', method: 'Benki (NMB)', paidDate: '2026-12-12', paidBy: 'Juma Mfundo', approvedBy: 'rehema@school' } });
  assert.equal(rc.data.receiptNo, 'SOC-2027-000001');
  const again = await call(worker, w, 'POST', '/receipts/assign', { email: ADMIN, body: { schoolId: SOC, year: 2027, approvalId: '-P9appr1' } });
  assert.equal(again.data.receiptNo, 'SOC-2027-000001', 'idempotent');
  const d = await call(worker, w, 'POST', '/s/decided', { email: ADMIN, body: { schoolId: SOC, approvalId: '-P9appr1', decision: 'approved', receiptKey: rc.data.key, receiptNo: rc.data.receiptNo } });
  assert.equal(d.data.status, 'approved', JSON.stringify(d.data));
  const sms = w.env.DB.rows("SELECT msisdn, text FROM messages WHERE ref LIKE 'malipo:%'");
  assert.equal(sms.length, 1);
  assert.equal(sms[0].text, `Socrates School: Hongera, malipo yako ya ada 227,000 ya Shabani yameidhinishwa. Risiti/maoni: somapv2i.com/rc/?k=${rc.data.key}`);
  const r = await pub(w, 'GET', `/rc?k=${rc.data.key}`);
  assert.ok(r.data.stKey, 'receipt carries the statement key for Maoni');
  assert.equal(r.data.receipt.no, 'SOC-2027-000001');
  assert.equal(r.data.receipt.words, 'Two hundred and twenty-seven thousand shillings only');
  assert.equal(r.data.summary.fee, 854000);
  const ref = w.env.DB.rows("SELECT status FROM pay_refs WHERE ref = '101AGD226347XYZ1'");
  assert.deepEqual(ref.map((x) => x.status), ['approved']);
});

test('rejection: the parent gets the reason; the ref is freed for a corrected payment', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const k = await setup(w);
  const sub = await pub(w, 'POST', '/s/pay', PAY(k));
  await call(worker, w, 'POST', '/s/queued', { email: ADMIN, body: { schoolId: SOC, items: [{ id: sub.data.id, approvalId: '-P9rej1' }] } });
  const d = await call(worker, w, 'POST', '/s/decided', { email: ADMIN, body: { schoolId: SOC, approvalId: '-P9rej1', decision: 'rejected', reason: 'Slip haisomeki' } });
  assert.equal(d.data.status, 'rejected');
  const sms = w.env.DB.rows("SELECT text FROM messages WHERE ref LIKE 'malipo:%'")[0].text;
  assert.equal(sms, `Socrates School: Malipo ya ada 227,000 ya Shabani hayakuidhinishwa: Slip haisomeki. Maoni: somapv2i.com/s/?k=${k}`);
  assert.equal(smsCore.countSmsParts(sms).parts, 1);
  const retry = await pub(w, 'POST', '/s/pay', PAY(k));
  assert.equal(retry.status, 200, 'a rejected ref no longer blocks');
});

test('staff reserve: same child refused; another child allowed only with the same parent phone; approvals status replaces the reservation', async () => {
  const w = await world();
  w.rtdb[`students/${SHABANI.studentId}`] = { primaryParentContact: '0686828732' };
  w.rtdb['students/-Brother1'] = { primaryParentContact: '+255 686 828 732' };
  w.rtdb['students/-Other1'] = { primaryParentContact: '0712000000' };
  const res = (studentKey, ref) => call(worker, w, 'POST', '/refs/reserve', { email: ADMIN, body: { schoolId: SOC, year: 2027, ref, studentKey, studentAdm: '', module: 'finance', amount: 1000 } });
  assert.equal((await res(SHABANI.studentId, '421AAD13X9')).data.ok, true);
  assert.equal((await res(SHABANI.studentId, '421AAD13X9')).data.code, 'USED_SAME_CHILD', 'the 5-copies case');
  assert.equal((await res('-Brother1', '421AAD13X9')).data.ok, true, 'sibling, same phone');
  assert.equal((await res('-Other1', '421AAD13X9')).data.code, 'USED');
  const st = await call(worker, w, 'POST', '/refs/status', { email: ADMIN, body: { schoolId: SOC, items: [{ ref: '421AAD13X9', approvalId: '-P9x', studentKey: SHABANI.studentId, module: 'finance', amount: 1000, year: 2027, status: 'approved' }] } });
  assert.equal(st.data.updated, 1);
  const rows = w.env.DB.rows("SELECT source, status, student_key FROM pay_refs WHERE ref = '421AAD13X9' ORDER BY source");
  assert.deepEqual(rows.map((r) => [r.source, r.status, r.student_key]), [['approvals', 'approved', SHABANI.studentId], ['staff', 'pending', '-Brother1']]);
});

test('cron: refs waiting in approvalsPending (flat or under a year) reach the index', async () => {
  const w = await world();
  w.env.DB.sqlite.exec("INSERT INTO pay_refs (school_id, ref, source_id, status, updated_at) VALUES ('socrates-school', 'SEED00001', 'seed', 'approved', 1)");
  w.rtdb.approvalsPending = { a1: { status: 'pending', sourceModule: 'finance', paymentReferenceCode: '427PD26110400578', studentAdm: 'AUTO-9', modulePayload: { studentKey: '-K9' }, amountPaidNow: 704000, forYear: 2027 },
    a2: { status: 'pending', sourceModule: 'finance', paymentReferenceCode: 'N/A' }, 2026: { g1: { status: 'pending', sourceModule: 'graduation', modulePayload: { admission: 'AUTO-8', payment: { reference: '19FEA139FC0C0980', amount: 25000 } } } } };
  await syncPendingRefs(w.env, createFirebaseReader(w.env));
  const refs = w.env.DB.rows("SELECT ref, module FROM pay_refs WHERE source = 'pending' ORDER BY ref").map((r) => r.ref + ':' + r.module);
  assert.deepEqual(refs, ['19FEA139FC0C0980:graduation', '427PD26110400578:finance']);
});

test('ref audit: same child approved is found; another child is flagged with sameParent only for siblings; own row and typing reservations ignored', async () => {
  const w = await world();
  w.rtdb[`students/${SHABANI.studentId}`] = { primaryParentContact: '0686828732' };
  w.rtdb['students/-Brother1'] = { primaryParentContact: '+255 686 828 732' };
  w.rtdb['students/-Other1'] = { primaryParentContact: '0712000000' };
  const ins = (ref, src, key, status, source) => w.env.DB.sqlite.exec(`INSERT INTO pay_refs (school_id, ref, source_id, module, student_key, amount, status, source, updated_at) VALUES ('socrates-school', '${ref}', '${src}', 'finance', '${key}', 1000, '${status}', '${source}', 1)`);
  ins('421AAD13X9', '-Pold', SHABANI.studentId, 'approved', 'approvals');
  ins('421AAD13X9', '-Pnew', SHABANI.studentId, 'pending', 'pending');
  ins('421AAD13X9', 'staff:x', SHABANI.studentId, 'pending', 'staff');
  ins('427PD26110400578', '-Pa', SHABANI.studentId, 'pending', 'pending');
  ins('427PD26110400578', '-Pb', '-Brother1', 'pending', 'pending');
  ins('427PD26110400578', '-Pc', '-Other1', 'approved', 'approvals');
  const r = await call(worker, w, 'POST', '/refs/audit', { email: ADMIN, body: { schoolId: SOC, items: [
    { approvalId: '-Pnew', ref: '421aad13x9', studentKey: SHABANI.studentId },
    { approvalId: '-Pa', ref: '427PD26110400578', studentKey: SHABANI.studentId },
    { approvalId: '-Pz', ref: 'N/A', studentKey: SHABANI.studentId },
  ] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [a, b] = r.data.results;
  assert.equal(r.data.results.length, 2, 'N/A is not a reference');
  assert.deepEqual(a.sameChildApproved.map((x) => x.approvalId), ['-Pold']);
  assert.equal(a.others.length, 0);
  assert.deepEqual(b.others.map((x) => [x.studentKey, x.status, x.sameParent]).sort(), [['-Brother1', 'pending', true], ['-Other1', 'approved', false]]);
});

test('year rule: from the switch day (setting, default 1 Dec) a fee payment on an old-year link goes to the next year; a December bus stays in its year', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-05T10:00:00');
  const l = await call(worker, w, 'POST', '/s/links', { email: ADMIN, body: { schoolId: SOC, year: 2026, families: [{ ref: '0686828732', children: [SHABANI] }] } });
  const k = l.data.keys[0].key;
  await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2026, items: [{ studentId: SHABANI.studentId, adm: SHABANI.adm, data: SNAP() }] } });
  const fee = await pub(w, 'POST', '/s/pay', PAY(k, { ref: '101AGD226339AAA1', paidDate: '2026-12-04' }));
  assert.equal(fee.status, 200, JSON.stringify(fee.data));
  const bus = await pub(w, 'POST', '/s/pay', PAY(k, { module: 'transport', month: 12, amount: 33000, ref: '101AGD226339AAA2', paidDate: '2026-12-04' }));
  assert.equal(bus.status, 200, JSON.stringify(bus.data));
  const jan = await pub(w, 'POST', '/s/pay', PAY(k, { module: 'transport', month: 1, amount: 33000, ref: '101AGD226339AAA3', paidDate: '2026-12-04' }));
  assert.equal(jan.status, 200, JSON.stringify(jan.data));
  const rows = w.env.DB.rows('SELECT module, transport_month, year FROM pay_submissions ORDER BY ref');
  assert.deepEqual(rows.map((r) => [r.module, r.transport_month, r.year]), [['fees', null, 2027], ['transport', 12, 2026], ['transport', 1, 2027]]);
});

test('year rule: a later switch day set by the school keeps early-December fees in the old year', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-05T10:00:00');
  w.rtdb['settings/feeYearSwitch'] = { month: 12, day: 20 };
  const l = await call(worker, w, 'POST', '/s/links', { email: ADMIN, body: { schoolId: SOC, year: 2026, families: [{ ref: '0686828732', children: [SHABANI] }] } });
  const r = await pub(w, 'POST', '/s/pay', PAY(l.data.keys[0].key, { ref: '101AGD226339BBB1', paidDate: '2026-12-04' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(w.env.DB.rows('SELECT year FROM pay_submissions')[0].year, 2026);
});

test('receipt year = the PAYMENT year: a Feb 2026 payment in the 2027 statement renders as 2026 (Class 4, 2026 summary incl. it); 2027 list shows only 2027 payments', async () => {
  const w = await world();
  w.env.STATEMENT_NOW = at('2026-12-13T10:00:00');
  const k = await setup(w);
  const feb = { id: '-OmiCfgIdeS43wauVMkj', amount: 10000, ms: at('2026-02-25T00:00:00'), date: '2026-02-25', ref: '25022026', method: 'Cash', paidBy: 'JUMA MFUNDO', approvedAt: at('2026-03-02T10:00:00'), approvedBy: 'fin@school', module: 'finance' };
  const early = { id: '-PearlyOffer2027', amount: 227000, ms: at('2026-11-10T00:00:00'), date: '2026-11-10', ref: 'NMB1', method: 'Benki (NMB)', paidBy: 'JUMA', approvedAt: at('2026-11-11T10:00:00'), approvedBy: 'fin@school', module: 'finance' };
  // Old snapshots (no payment year field): the 2027 one wrongly carries the Feb 2026 payment.
  await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2026, items: [{ studentId: SHABANI.studentId, adm: SHABANI.adm, data: SNAP({ cls: 'Class 4', fee: 700000, paid: 10000, balance: 690000, payments: [feb] }) }] } });
  await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: SHABANI.studentId, adm: SHABANI.adm, data: SNAP({ paid: 227000, balance: 627000, payments: [feb, early] }) }] } });
  const r = await pub(w, 'GET', `/rc?k=${k}&p=${feb.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.year, 2026);
  assert.equal(r.data.forText, 'Ada ya shule 2026');
  assert.equal(r.data.receipt.cls, 'Class 4');
  assert.equal(r.data.receipt.no, 'R-3WAUVMKJ', 'same receipt number');
  assert.deepEqual([r.data.summary.fee, r.data.summary.paid, r.data.summary.balance], [700000, 10000, 690000]);
  // An early 2027 payment made in Nov 2026 stays a 2027 receipt.
  const e = await pub(w, 'GET', `/rc?k=${k}&p=${early.id}`);
  assert.equal(e.data.year, 2027);
  assert.equal(e.data.forText, 'Ada ya shule 2027');
  assert.equal(e.data.receipt.cls, 'Class 5');
  // The 2027 statement lists only 2027 payments; no 2026 debt, so no "Deni la 2026" payments.
  const st = await pub(w, 'GET', `/s?k=${k}`);
  const me = st.data.children.find((c) => c.studentId === SHABANI.studentId);
  assert.deepEqual(me.snapshot.payments.map((p) => [p.id, p.year]), [[early.id, 2027]]);
  assert.equal(me.snapshot.carryPayments, undefined);
  // New snapshots carry the payment's own year, which wins.
  await call(worker, w, 'POST', '/s/snapshots', { email: ADMIN, body: { schoolId: SOC, year: 2027, items: [{ studentId: SHABANI.studentId, adm: SHABANI.adm, data: SNAP({ carry: { amount: 5000, fromYear: 2026 }, payments: [{ ...early, year: 2027 }] }) }] } });
  const st2 = await pub(w, 'GET', `/s?k=${k}`);
  const me2 = st2.data.children.find((c) => c.studentId === SHABANI.studentId);
  assert.deepEqual(me2.snapshot.carryPayments.map((p) => [p.id, p.year]), [[feb.id, 2026]], 'last year payments only under Deni la 2026');
});
