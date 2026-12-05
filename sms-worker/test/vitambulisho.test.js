import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { call, makeWorld } from './helpers.js';
import { KEY_RE, TTL_MS } from '../src/reports.js';
import { MAX_TTL_MS } from '../src/certs.js';
import vit from '../../shared/vitambulisho_core.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const DAY = 24 * 3600 * 1000;

function fakePdf(size = 3000) {
  const head = new TextEncoder().encode('%PDF-1.3\n% kitambulisho\n');
  const out = new Uint8Array(size);
  out.set(head);
  return out;
}
async function upload(w, owner, extra = {}) {
  const qs = new URLSearchParams({ school: SOC, batch: 'vitambulisho|2027', owner, filename: `kitambulisho_${owner}_2027.pdf`, pages: '6', kind: 'kitambulisho', ...extra });
  const res = await worker.fetch(new Request(`https://w.test/certs/create?${qs}`, {
    method: 'POST', headers: { 'content-type': 'application/pdf', authorization: `Bearer ${await w.token(ADMIN)}` }, body: fakePdf(),
  }), w.env);
  return { status: res.status, data: await res.json() };
}

test('ID card family PDF: stored once per family, served by /r with the kitambulisho_ file name', async () => {
  const w = await makeWorld();
  const up = await upload(w, 'AUTO-1,AUTO-2,AUTO-3');
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.match(up.data.key, KEY_RE);
  const res = await worker.fetch(new Request(`https://w.test/r?k=${up.data.key}`, { headers: { 'CF-Connecting-IP': '10.0.0.2' } }), w.env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-report-filename'), 'kitambulisho_AUTO-1_AUTO-2_AUTO-3_2027.pdf');
  assert.equal(w.env.CERTS.one('SELECT pages FROM certs').pages, 6, 'front + back for each of 3 children');
  // Re-drawn later (photo added): same family, same link.
  assert.equal((await upload(w, 'AUTO-1,AUTO-2,AUTO-3')).data.key, up.data.key);
});

test('expiry: 31 January of the card year, or 60 days if that is later; never beyond the cap', async () => {
  const w = await makeWorld();
  const now = Date.now();
  // the page always asks for vit.expiryMs(year), which is already >= now + 60 days
  const want = vit.expiryMs(2027, now);
  assert.ok(want >= now + 60 * DAY);
  const a = await upload(w, 'A', { until: String(want) });
  assert.ok(Math.abs(a.data.expiresAt - want) < 5000, 'stored until the asked date');
  // asking for less than 60 days still gets the usual 60
  const b = await upload(w, 'B', { until: String(now + 5 * DAY) });
  assert.ok(b.data.expiresAt >= now + TTL_MS - 1000);
  // no until = the usual 60 days (Vyeti / Matokeo unchanged)
  const c = await upload(w, 'C');
  assert.ok(Math.abs(c.data.expiresAt - (now + TTL_MS)) < 5000);
  // absurd until is capped
  const d = await upload(w, 'D', { until: String(now + 5000 * DAY) });
  assert.ok(d.data.expiresAt <= now + MAX_TTL_MS + 5000);
  const row = w.env.CERTS.one("SELECT expires_at FROM certs WHERE owner_ref = 'A'");
  assert.equal(row.expires_at, a.data.expiresAt);
});

test('the "vitambulisho" purpose is accepted for templates and campaigns', async () => {
  const w = await makeWorld();
  const t = await call(worker, w, 'POST', '/templates/save', { email: ADMIN, body: { schoolId: SOC, name: 'Kitambulisho', purpose: 'vitambulisho', body: vit.DEFAULT_TEMPLATES.one } });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(w.env.DB.one('SELECT purpose FROM templates').purpose, 'vitambulisho');
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 5, note: 'test credits' } });
  const c = await call(worker, w, 'POST', '/campaigns/start', { email: ADMIN, body: { schoolId: SOC, purpose: 'vitambulisho', name: 'Vitambulisho 2027 • 1 wazazi', estimatedRecipients: 1, estimatedUnits: 1 } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(w.env.DB.one('SELECT purpose FROM campaigns').purpose, 'vitambulisho');
});
