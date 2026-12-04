import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { call, makeWorld } from './helpers.js';
import { KEY_RE } from '../src/reports.js';
import { CERT_STORAGE_LIMIT_BYTES, cleanupCerts } from '../src/certs.js';

const SOC = 'socrates-school';
const MAP = 'mnyore-academy-dampo-map';
const ADMIN = 'admin.socrates@example.com';

function fakePdf(tag = 'C', size = 4000) {
  const head = new TextEncoder().encode(`%PDF-1.3\n% certificate ${tag}\n`);
  const out = new Uint8Array(size);
  out.set(head);
  for (let i = head.length; i < size; i++) out[i] = (i * 17 + tag.charCodeAt(0)) % 256;
  return out;
}
async function uploadCert(w, email, school, owner, bytes, batch = '2026|annual|', extra = {}) {
  const qs = new URLSearchParams({ school, batch, owner, filename: `cheti_${owner}_annual_2026.pdf`, pages: '2', kind: 'student', ...extra });
  const headers = { 'content-type': 'application/pdf' };
  if (email) headers.authorization = `Bearer ${await w.token(email)}`;
  const res = await worker.fetch(new Request(`https://w.test/certs/create?${qs}`, { method: 'POST', headers, body: bytes }), w.env);
  return { status: res.status, data: await res.json() };
}
async function view(w, k, ip = '10.0.0.9') {
  const res = await worker.fetch(new Request(`https://w.test/r?k=${encodeURIComponent(k)}`, { headers: { 'CF-Connecting-IP': ip } }), w.env);
  const isPdf = /application\/pdf/.test(res.headers.get('content-type') || '');
  return { status: res.status, headers: res.headers, bytes: isPdf ? new Uint8Array(await res.arrayBuffer()) : null, data: isPdf ? null : await res.json() };
}

test('certificate PDF: stored in the CERTS database, served by the same short /r link', async () => {
  const w = await makeWorld();
  const pdf = fakePdf('A');
  const up = await uploadCert(w, ADMIN, SOC, 'AUTO-1', pdf);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.match(up.data.key, KEY_RE);
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM reports').n, 0, 'nothing in the report-card database');
  assert.equal(w.env.CERTS.one('SELECT COUNT(*) AS n FROM certs').n, 1);
  const v = await view(w, up.data.key);
  assert.equal(v.status, 200);
  assert.deepEqual(Array.from(v.bytes), Array.from(pdf));
  assert.equal(v.headers.get('x-report-filename'), 'cheti_AUTO-1_annual_2026.pdf');
  assert.equal(w.env.CERTS.one('SELECT views FROM certs').views, 1);
  // Re-render for the same owner + batch keeps the link, replaces the bytes.
  const again = await uploadCert(w, ADMIN, SOC, 'AUTO-1', fakePdf('B'));
  assert.equal(again.data.key, up.data.key);
  assert.equal((await view(w, up.data.key)).bytes[22], fakePdf('B')[22]);
  // Another batch (another exam) = another link.
  const other = await uploadCert(w, ADMIN, SOC, 'AUTO-1', pdf, '2026|monthly|Sep');
  assert.notEqual(other.data.key, up.data.key);
});

test('certificates: only staff who may send can upload; list shows views, never bytes', async () => {
  const w = await makeWorld();
  assert.equal((await uploadCert(w, 'teacher@example.com', MAP, 'X1', fakePdf())).status, 403);
  assert.equal((await uploadCert(w, null, SOC, 'X1', fakePdf())).status, 401);
  assert.equal((await uploadCert(w, ADMIN, MAP, 'X1', fakePdf())).status, 403, 'Socrates admin is not a MAP member');
  const ok = await uploadCert(w, 'acct@example.com', MAP, 'X1', fakePdf());
  assert.equal(ok.status, 200);
  await view(w, ok.data.key);
  const list = await call(worker, w, 'GET', `/certs/list?school=${MAP}&batch=${encodeURIComponent('2026|annual|')}`, { email: 'acct@example.com' });
  assert.equal(list.status, 200);
  assert.equal(list.data.certs.length, 1);
  assert.equal(list.data.certs[0].views, 1);
  assert.ok(!('pdf' in list.data.certs[0]));
  const batches = await call(worker, w, 'GET', `/certs/list?school=${MAP}`, { email: 'acct@example.com' });
  assert.equal(batches.data.certs[0].batch_ref, '2026|annual|');
  // A school never sees another school's certificates.
  const soc = await call(worker, w, 'GET', `/certs/list?school=${SOC}&batch=${encodeURIComponent('2026|annual|')}`, { email: ADMIN });
  assert.equal(soc.data.certs.length, 0);
});

test('certificates: not a PDF, too large, storage full -> refused', async () => {
  const w = await makeWorld();
  assert.equal((await uploadCert(w, ADMIN, SOC, 'Y', new TextEncoder().encode('hello'))).status, 400);
  assert.equal((await uploadCert(w, ADMIN, SOC, 'Y', fakePdf('L', 1900000))).status, 413);
  w.env.CERTS.sqlite.prepare("INSERT INTO certs (key, school_id, owner_ref, batch_ref, pdf, pdf_size, created_at, expires_at) VALUES ('Zz9yX8wV7uT6sR', 's', 'o', 'b', x'00', ?, 1, ?)")
    .run(CERT_STORAGE_LIMIT_BYTES - 100, Date.now() + 86400000);
  const full = await uploadCert(w, ADMIN, SOC, 'Y', fakePdf());
  assert.equal(full.status, 507);
});

test('certificates: report card links still work; wrong keys still rate-limited; expiry cleans up', async () => {
  const w = await makeWorld();
  const qs = new URLSearchParams({ school: SOC, year: '2026', exam: 'annual', month: '', student: 'AUTO-1', filename: 'report_AUTO-1.pdf' });
  const rep = await worker.fetch(new Request(`https://w.test/reports/create?${qs}`, { method: 'POST', headers: { 'content-type': 'application/pdf', authorization: `Bearer ${await w.token(ADMIN)}` }, body: fakePdf('R') }), w.env);
  const repKey = (await rep.json()).key;
  const cert = await uploadCert(w, ADMIN, SOC, 'AUTO-1', fakePdf('C'));
  assert.equal((await view(w, repKey)).headers.get('x-report-filename'), 'report_AUTO-1.pdf');
  assert.equal(w.env.DB.one('SELECT views FROM reports').views, 1);
  assert.equal((await view(w, cert.data.key)).status, 200);
  assert.equal(w.env.DB.one('SELECT views FROM reports').views, 1, 'a certificate view does not count as a report view');
  assert.equal((await view(w, 'AAAAAAAAAAAAAA', '10.9.9.9')).status, 404);
  w.env.CERTS.sqlite.prepare('UPDATE certs SET expires_at = 5').run();
  assert.equal((await view(w, cert.data.key)).status, 404);
  assert.deepEqual(await cleanupCerts(w.env), { certsDeleted: 1 });
});

test('the cron also cleans certificates', async () => {
  const w = await makeWorld();
  await uploadCert(w, ADMIN, SOC, 'Q', fakePdf());
  w.env.CERTS.sqlite.prepare('UPDATE certs SET expires_at = 5').run();
  const waits = [];
  await worker.scheduled({ cron: '0 1 * * *', scheduledTime: Date.now() }, w.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(w.env.CERTS.one('SELECT COUNT(*) AS n FROM certs').n, 0);
});

test('Vyeti settings: defaults 5/5/5/10/5 + 24 h, saved per school, clamped, only senders may change', async () => {
  const w = await makeWorld();
  const d = await call(worker, w, 'GET', `/vyeti/settings?school=${MAP}`, { email: 'teacher@example.com' });
  assert.equal(d.status, 200);
  assert.deepEqual([d.data.settings.classTop, d.data.settings.subjectTop, d.data.settings.schoolTop, d.data.settings.improvedSchool, d.data.settings.improvedClass, d.data.settings.staffTop], [5, 5, 5, 10, 5, 5]);
  assert.equal(d.data.settings.delayHours, 24);
  assert.equal(d.data.settings.auto, true);
  assert.equal(d.data.settings.needsApproval, false);
  assert.equal((await call(worker, w, 'POST', '/vyeti/settings', { email: 'teacher@example.com', body: { schoolId: MAP, settings: { classTop: 3 } } })).status, 403);
  const saved = await call(worker, w, 'POST', '/vyeti/settings', { email: 'acct@example.com', body: { schoolId: MAP, settings: { classTop: 3, improvedSchool: 999, needsApproval: true, categories: { workers: false } } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.settings.classTop, 3);
  assert.equal(saved.data.settings.improvedSchool, 10, 'out of range -> default');
  assert.equal(saved.data.settings.categories.workers, false);
  assert.equal(saved.data.settings.categories.teachers, true);
  const again = await call(worker, w, 'GET', `/vyeti/settings?school=${MAP}`, { email: 'acct@example.com' });
  assert.equal(again.data.settings.needsApproval, true);
  const soc = await call(worker, w, 'GET', `/vyeti/settings?school=${SOC}`, { email: ADMIN });
  assert.equal(soc.data.settings.classTop, 5, 'another school keeps its own');
});
