import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { call, makeWorld } from './helpers.js';
import { KEY_RE, MAX_FAILS_PER_WINDOW } from '../src/reports.js';
import adaCore from '../../shared/ada_core.js';
import { _resetFinanceFeesCache } from '../src/finance_fees.js';

const SOC = 'socrates-school';
const MAP = 'mnyore-academy-dampo-map';
const ADMIN = 'admin.socrates@example.com';
const FAM = [
  { ref: '255712345678', children: [{ name: 'Amina', cls: 'Class 5' }, { name: 'Juma', cls: 'Baby Class' }], pdf: true },
  { ref: '255755000111', children: [], pdf: false },
];

async function view(w, k, ip = '10.0.0.1', origin) {
  const headers = { 'CF-Connecting-IP': ip };
  if (origin) headers.origin = origin;
  const res = await worker.fetch(new Request(`https://w.test/ada?k=${encodeURIComponent(k)}`, { headers }), w.env);
  return { status: res.status, headers: res.headers, data: await res.json() };
}
const links = (w, email, body) => call(worker, w, 'POST', '/ada/links', { email, body: { schoolId: SOC, year: 2027, ...body } });

test('Socrates admin creates one link per family; the public page gets only names, classes and pdfAllowed', async () => {
  const w = await makeWorld();
  const r = await links(w, ADMIN, { families: FAM });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.keys.length, 2);
  assert.equal(r.data.expiresAt, adaCore.expiryMs(2027));
  r.data.keys.forEach((k) => assert.match(k.key, KEY_RE));
  assert.deepEqual(r.data.keys.map((k) => k.ref), ['255712345678', '255755000111']);
  const a = await view(w, r.data.keys[0].key, '10.0.0.1', 'https://somapv2i.com');
  assert.equal(a.status, 200);
  assert.deepEqual(a.data, { ok: true, year: 2027, schoolId: SOC, children: [{ name: 'Amina', cls: 'Class 5' }, { name: 'Juma', cls: 'Baby Class' }], pdfAllowed: true, preview: false, expiresAt: adaCore.expiryMs(2027), finance: { year: 2027, classes: {} } });
  assert.equal(a.headers.get('access-control-allow-origin'), 'https://somapv2i.com');
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const b = await view(w, r.data.keys[1].key);
  assert.equal(b.data.pdfAllowed, false);
  assert.deepEqual(b.data.children, []);
  // Nothing personal is stored: no phone, no surname.
  const rows = w.env.DB.rows('SELECT * FROM ada_links');
  const dump = JSON.stringify(rows);
  assert.ok(!dump.includes('255712345678') && !dump.includes('712345678'), 'phone never stored');
  assert.equal(rows[0].views, 1);
});

test('same phone + year keeps its key on a new send (data updated); surnames and bad classes are dropped', async () => {
  const w = await makeWorld();
  const first = await links(w, ADMIN, { families: [FAM[0]] });
  const again = await links(w, ADMIN, { families: [{ ref: '255712345678', children: [{ name: 'AMINA JUMA KITU', cls: 'Class 6' }, { name: 'X', cls: 'Form 2' }, { name: '', cls: 'Class 1' }], pdf: false }] });
  assert.equal(again.data.keys[0].key, first.data.keys[0].key);
  const v = await view(w, first.data.keys[0].key);
  assert.deepEqual(v.data.children, [{ name: 'Amina', cls: 'Class 6' }]);
  assert.equal(v.data.pdfAllowed, false);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM ada_links').n, 1);
});

test('only the Socrates admin (or HQ) may create links', async () => {
  const w = await makeWorld();
  const ht = await links(w, 'ht2@example.com', { families: FAM });
  assert.equal(ht.status, 403); assert.equal(ht.data.code, 'ADA_ADMIN_ONLY');
  const other = await call(worker, w, 'POST', '/ada/links', { email: 'acct@example.com', body: { schoolId: MAP, year: 2027, families: FAM } });
  assert.equal(other.status, 403);
  const anon = await call(worker, w, 'POST', '/ada/links', { body: { schoolId: SOC, year: 2027, families: FAM } });
  assert.equal(anon.status, 401);
  const hq = await links(w, 'hq@example.com', { families: FAM });
  assert.equal(hq.status, 200);
});

test('input limits and an expired fee year are refused', async () => {
  const w = await makeWorld();
  assert.equal((await links(w, ADMIN, { families: [] })).data.code, 'BAD_FAMILIES');
  assert.equal((await links(w, ADMIN, { families: Array.from({ length: 251 }, (_, i) => ({ ref: 'p' + i, children: [] })) })).data.code, 'BAD_FAMILIES');
  assert.equal((await links(w, ADMIN, { year: 'x', families: FAM })).data.code, 'BAD_YEAR');
  assert.equal((await links(w, ADMIN, { families: [{ children: [] }] })).data.code, 'BAD_REF');
  const over = await links(w, ADMIN, { year: 2026, families: FAM }); // 31 Jan 2026 has passed
  assert.equal(over.data.code, 'YEAR_OVER');
});

test('preview keys are separate, short-lived and do not replace the family link', async () => {
  const w = await makeWorld();
  const real = await links(w, ADMIN, { families: [FAM[0]] });
  const prev = await links(w, ADMIN, { preview: true, families: [FAM[0]] });
  assert.notEqual(prev.data.keys[0].key, real.data.keys[0].key);
  assert.ok(prev.data.expiresAt <= Date.now() + 2 * 3600 * 1000 + 1000);
  const v = await view(w, prev.data.keys[0].key);
  assert.equal(v.data.preview, true);
  assert.equal(w.env.DB.one('SELECT views FROM ada_links WHERE preview = 1').views, 0, 'previews are not counted as views');
  assert.equal((await view(w, real.data.keys[0].key)).data.preview, false);
});

test('expired links are gone; cleanup removes them; wrong keys are rate-limited', async () => {
  const w = await makeWorld();
  const r = await links(w, ADMIN, { families: [FAM[0]] });
  const k = r.data.keys[0].key;
  w.env.DB.sqlite.prepare('UPDATE ada_links SET expires_at = ?').run(Date.now() - 1);
  const gone = await view(w, k);
  assert.equal(gone.status, 404); assert.equal(gone.data.code, 'NOT_FOUND');
  const { cleanupAda } = await import('../src/ada.js');
  assert.equal((await cleanupAda(w.env)).adaDeleted, 1);
  for (let i = 0; i < MAX_FAILS_PER_WINDOW; i++) await view(w, 'Zz9yX8wV7uT6sR', '10.9.9.9');
  const blocked = await view(w, 'Zz9yX8wV7uT6sR', '10.9.9.9');
  assert.equal(blocked.status, 429);
  assert.equal((await view(w, 'not-a-key', '10.1.1.1')).status, 404);
});

test('the "ada" purpose is accepted for campaigns and templates', async () => {
  const w = await makeWorld();
  const t = await call(worker, w, 'POST', '/templates/save', { email: ADMIN, body: { schoolId: SOC, name: 'Ada', purpose: 'ada', body: adaCore.DEFAULT_TEMPLATE } });
  assert.equal(t.status, 200);
  assert.equal(w.env.DB.one('SELECT purpose FROM templates').purpose, 'ada');
});

test('the public page gets the year fees from Finance (feesStructure), never more than fees', async () => {
  const w = await makeWorld();
  _resetFinanceFeesCache();
  w.rtdb['feesStructure/2027'] = {
    'Class 2': { feePerYear: 719000, planOptions: { early: { total: 619000 } }, installments: { a: { amount: 719000, active: true, window: { from: [12, 1], to: [1, 10] }, createdBy: 'x@y' }, old: { amount: 5, active: false } }, updatedBy: 'secret@school' },
    'Class 9': { active: false, feePerYear: 1 },
  };
  const r = await links(w, ADMIN, { families: FAM });
  const a = await view(w, r.data.keys[0].key);
  assert.deepEqual(a.data.finance, { year: 2027, classes: { 'Class 2': { feePerYear: 719000, planOptions: { early: { total: 619000 } }, installments: { a: { amount: 719000, active: true, window: { from: [12, 1], to: [1, 10] } } } } } });
  _resetFinanceFeesCache();
});
