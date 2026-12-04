import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { call, makeWorld } from './helpers.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { runDueBatches } from '../src/vyeti_batches.js';

const SOC = 'socrates-school';
const MAP = 'mnyore-academy-dampo-map';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const HOUR = 3600 * 1000;

async function topUp(w, schoolId, units) {
  const r = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId, bucket: 'test', units, note: 'test credits' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
const balance = (w, schoolId) => Number(w.env.DB.one("SELECT balance FROM wallets WHERE school_id = ? AND bucket = 'test'", schoolId)?.balance || 0);
const batchRow = (w, id) => w.env.DB.one('SELECT * FROM vyeti_batches WHERE id = ?', id);

/** The browser side of an automatic batch: create (preparing) -> certificates stored -> messages (ready). */
async function makeBatch(w, { email = 'acct@example.com', school = MAP, sendAt = Date.now() + 24 * HOUR, messages, batchRef = '2026|annual|', ready = true, replace = false } = {}) {
  const c = await call(worker, w, 'POST', '/vyeti/batches/create', { email, body: { schoolId: school, batchRef, kind: 'exam', title: 'Mwaka 2026', sendAt, source: 'matokeo', sourceCampaignId: 'results-1', plan: { owners: [] }, ownersTotal: 2, replace } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const id = c.data.batch.id;
  if (ready) {
    const m = await call(worker, w, 'POST', '/vyeti/batches/messages', { email, body: { schoolId: school, id, messages: messages || [
      { phone: '0712345678', text: 'MAP: Hongera! Mwanao Amina amekuwa mwanafunzi bora shule nzima (nafasi 1) katika Mwaka 2026. Pakua cheti chake hapa: somapv2i.com/r/?k=AAAAAAAAAAAAA1', ref: 'A1' },
      { phone: '0755000111', text: 'MAP: Hongera! Baraka amepata vyeti 2 vya ubora katika Mwaka 2026 (nafasi 1 darasani, Hisabati nafasi 2). Pakua hapa: somapv2i.com/r/?k=AAAAAAAAAAAAA2', ref: 'B2' },
    ] } });
    assert.equal(m.status, 200, JSON.stringify(m.data));
  }
  return id;
}
async function cron(w, at) {
  const waits = [];
  await worker.scheduled({ cron: '*/10 * * * *', scheduledTime: at || Date.now() }, w.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
}

test('a due batch sends once — by the cron, through the campaign machinery, never again', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 20);
  const id = await makeBatch(w, { sendAt: Date.now() - 1000 });
  assert.equal(batchRow(w, id).status, 'scheduled');
  await cron(w);
  const b = batchRow(w, id);
  assert.equal(b.status, 'sent');
  assert.equal(b.sent_count, 2);
  const msgs = w.env.DB.rows("SELECT * FROM messages WHERE campaign_id = ?", b.campaign_id);
  assert.equal(msgs.length, 2);
  assert.ok(msgs.every((m) => m.status === 'dryrun'));
  assert.equal(w.env.DB.one('SELECT purpose FROM campaigns WHERE id = ?', b.campaign_id).purpose, 'certificates');
  const units = msgs.reduce((s, m) => s + m.units, 0);
  assert.equal(balance(w, MAP), 20 - units, 'the wallet paid exactly what was used');
  assert.ok(w.env.DB.one("SELECT COUNT(*) AS n FROM ledger WHERE ref = ?", `vyeti:${id}`).n === 1, 'one whole-batch reservation in the ledger');
  await cron(w); await cron(w);
  assert.equal(w.env.DB.rows('SELECT * FROM messages WHERE campaign_id = ?', b.campaign_id).length, 2, 'later cron runs send nothing more');
  assert.equal(balance(w, MAP), 20 - units);
});

test('not due yet: nothing happens; "Tuma sasa" sends at once; changing the time works', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 20);
  const id = await makeBatch(w);
  await cron(w);
  assert.equal(batchRow(w, id).status, 'scheduled');
  const later = Date.now() + 48 * HOUR;
  const r = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'reschedule', sendAt: later } });
  assert.equal(r.data.batch.send_at, later);
  const now = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'send_now' } });
  assert.equal(now.status, 200, JSON.stringify(now.data));
  assert.equal(now.data.batch.status, 'sent');
  assert.equal(now.data.batch.sent_count, 2);
});

test('a retry never sends twice: an unknown gateway answer is re-sent with the SAME idempotency key', async () => {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  await call(worker, w, 'POST', '/hq/config', { email: HQ, body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await topUp(w, MAP, 20);
  const keys = [];
  let calls = 0;
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    calls += 1;
    keys.push(init.headers['idempotency-key'] || init.headers['Idempotency-Key']);
    if (calls === 1) return 'network';
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + (r.to || r), status: 'queued', units: 1 })) } } };
  };
  const id = await makeBatch(w, { sendAt: Date.now() - 1000 });
  await cron(w);
  let b = batchRow(w, id);
  assert.equal(b.status, 'sending', 'unknown answer: the batch waits for the retry');
  await cron(w);
  b = batchRow(w, id);
  assert.equal(b.status, 'sent');
  assert.equal(calls, 2);
  assert.equal(keys[0], keys[1], 'the retry carries the same idempotency key');
  assert.equal(w.env.DB.rows("SELECT * FROM messages WHERE campaign_id = ? AND status = 'queued'", b.campaign_id).length, 2);
  await cron(w);
  assert.equal(calls, 2, 'nothing sent after it finished');
});

test('a cancelled batch never sends', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 20);
  const id = await makeBatch(w, { sendAt: Date.now() + HOUR });
  const r = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'cancel' } });
  assert.equal(r.data.batch.status, 'cancelled');
  await cron(w, Date.now() + 5 * HOUR);
  await runDueBatches(w.env, Date.now() + 10 * HOUR);
  assert.equal(batchRow(w, id).status, 'cancelled');
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM messages').n, 0);
  assert.equal(balance(w, MAP), 20);
  const again = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'send_now' } });
  assert.equal(again.status, 409, 'a cancelled batch cannot be revived');
});

test('a batch that is due but not ready (certificates still being drawn) is held and flagged', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 20);
  const id = await makeBatch(w, { sendAt: Date.now() - 1000, ready: false });
  await cron(w);
  let b = batchRow(w, id);
  assert.equal(b.status, 'preparing');
  assert.equal(b.hold_reason, 'NOT_READY');
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM messages').n, 0);
  const me = await call(worker, w, 'GET', `/me?school=${MAP}`, { email: 'acct@example.com' });
  assert.equal(me.data.vyeti.held, 1, 'flag for the dashboard / Vyeti page');
  // The browser finishes the certificates: it becomes ready and goes out on the next run.
  await call(worker, w, 'POST', '/vyeti/batches/messages', { email: 'acct@example.com', body: { schoolId: MAP, id, messages: [{ phone: '0712345678', text: 'MAP: Hongera! somapv2i.com/r/?k=AAAAAAAAAAAAA1', ref: 'A1' }] } });
  b = batchRow(w, id);
  assert.equal(b.status, 'scheduled');
  assert.equal(b.hold_reason, null);
  await cron(w);
  assert.equal(batchRow(w, id).status, 'sent');
});

test('a short wallet refuses the WHOLE batch (nothing sent), then it can go after a top-up', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 1);
  const id = await makeBatch(w, { sendAt: Date.now() - 1000 }); // needs 2 parts (1 + 1), wallet has 1
  assert.equal(batchRow(w, id).est_units, 2);
  await cron(w);
  const b = batchRow(w, id);
  assert.equal(b.status, 'held');
  assert.equal(b.hold_reason, 'INSUFFICIENT_BALANCE');
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM messages').n, 0, 'not one SMS of the batch');
  assert.equal(balance(w, MAP), 1, 'nothing taken');
  await topUp(w, MAP, 10);
  const r = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'send_now' } });
  assert.equal(r.data.batch.status, 'sent');
});

test('approval setting: waits for the Head Teacher; accountant cannot approve; approved goes out', async () => {
  const w = await makeWorld();
  await topUp(w, MAP, 20);
  await call(worker, w, 'POST', '/vyeti/settings', { email: 'acct@example.com', body: { schoolId: MAP, settings: { needsApproval: true } } });
  const id = await makeBatch(w, { sendAt: Date.now() - 1000 });
  await cron(w);
  assert.equal(batchRow(w, id).hold_reason, 'NEEDS_APPROVAL');
  assert.equal(w.env.DB.one('SELECT COUNT(*) AS n FROM messages').n, 0);
  const no = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'acct@example.com', body: { schoolId: MAP, id, action: 'approve' } });
  assert.equal(no.status, 403);
  w.env.DB.sqlite.prepare("INSERT INTO school_settings (school_id, allowed_roles, daily_limit, approval_above, price_per_sms, updated_at, updated_by) VALUES (?, ?, 1000, 0, NULL, 1, 't')")
    .run(MAP, JSON.stringify(['admin', 'accountant', 'head_teacher']));
  const yes = await call(worker, w, 'POST', '/vyeti/batches/update', { email: 'ht1@example.com', body: { schoolId: MAP, id, action: 'approve' } });
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  assert.equal(yes.data.batch.approved, true);
  await cron(w);
  assert.equal(batchRow(w, id).status, 'sent');
});

test('one active batch per exam; replace cancels the old one; schools are separate; teachers cannot create', async () => {
  const w = await makeWorld();
  const a = await makeBatch(w, { ready: false });
  const again = await call(worker, w, 'POST', '/vyeti/batches/create', { email: 'acct@example.com', body: { schoolId: MAP, batchRef: '2026|annual|', title: 'x', sendAt: Date.now() + HOUR, plan: {} } });
  assert.equal(again.data.existing, true);
  assert.equal(again.data.batch.id, a);
  const b = await makeBatch(w, { ready: false, replace: true });
  assert.notEqual(b, a);
  assert.equal(batchRow(w, a).status, 'cancelled');
  assert.equal((await call(worker, w, 'POST', '/vyeti/batches/create', { email: 'teacher@example.com', body: { schoolId: MAP, batchRef: 'x', sendAt: Date.now(), plan: {} } })).status, 403);
  const socList = await call(worker, w, 'GET', `/vyeti/batches?school=${SOC}`, { email: ADMIN });
  assert.equal(socList.data.batches.length, 0);
  const one = await call(worker, w, 'GET', `/vyeti/batches/get?school=${MAP}&id=${b}`, { email: 'acct@example.com' });
  assert.equal(one.data.batch.id, b);
  assert.equal((await call(worker, w, 'GET', `/vyeti/batches/get?school=${SOC}&id=${b}`, { email: ADMIN })).status, 404);
});

test('end to end in SANDBOX: Matokeo-style batch, certificate links, cron, wallet + ledger settle', async () => {
  const w = await makeWorld();
  _resetSenderCacheForTests();
  await call(worker, w, 'POST', '/hq/config', { email: HQ, body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } });
  await topUp(w, MAP, 50);
  const sent = [];
  w.swala = async (url, init, body) => {
    if (url.endsWith('/v1/sender-ids')) return { status: 200, json: { success: true, data: [] } };
    sent.push({ auth: init.headers.authorization, body });
    return { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u-' + (r.to || r), status: 'queued', units: 2 })) } } };
  };
  // 1) certificates stored first (one PDF per child), 2) batch with the real links, 3) due -> cron.
  const pdf = new Uint8Array(4000); pdf.set(new TextEncoder().encode('%PDF-1.3\n'));
  const keys = [];
  for (const owner of ['A1', 'B2', 'C3']) {
    const qs = new URLSearchParams({ school: MAP, batch: '2026|annual|', owner, filename: `cheti_${owner}.pdf`, pages: '1' });
    const res = await worker.fetch(new Request(`https://w.test/certs/create?${qs}`, { method: 'POST', headers: { 'content-type': 'application/pdf', authorization: `Bearer ${await w.token('acct@example.com')}` }, body: pdf }), w.env);
    keys.push((await res.json()).key);
  }
  const msgs = [
    { phone: '0712345678', text: `MAP: Hongera! Mwanao Amina amekuwa mwanafunzi bora shule nzima (nafasi 1) katika Mwaka 2026. Pakua cheti chake hapa: somapv2i.com/r/?k=${keys[0]}`, ref: 'A1' },
    { phone: '0755000111', text: `MAP: Hongera! Vyeti vya ubora Mwaka 2026: Baraka (vyeti 2) somapv2i.com/r/?k=${keys[1]}; Chausiku (cheti 1) somapv2i.com/r/?k=${keys[2]}`, ref: 'B2,C3' },
    { phone: 'not-a-phone', text: 'MAP: x', ref: 'Z' },
  ];
  const id = await makeBatch(w, { sendAt: Date.now() + 24 * HOUR, messages: msgs });
  const list = await call(worker, w, 'GET', `/vyeti/batches?school=${MAP}`, { email: 'acct@example.com' });
  assert.equal(list.data.batches[0].messages_total, 2, 'an invalid phone never enters the batch');
  await cron(w); // not due
  assert.equal(sent.length, 0);
  await cron(w, Date.now() + 25 * HOUR);
  await runDueBatches(w.env, Date.now() + 25 * HOUR);
  const b = batchRow(w, id);
  assert.equal(b.status, 'sent');
  assert.equal(sent.length, 1, 'one gateway call for the chunk');
  assert.equal(sent[0].auth, 'Bearer swl_test_abc', 'sandbox uses the test key');
  assert.equal(sent[0].body.sender_id, 'UPDATE');
  assert.equal(b.units_used, 4);
  assert.equal(balance(w, MAP), 46);
  const ledger = w.env.DB.rows("SELECT delta, kind FROM ledger WHERE school_id = ? AND (ref = ? OR ref LIKE ?)", MAP, `vyeti:${id}`, `${b.campaign_id}%`);
  assert.equal(ledger.reduce((s, x) => s + x.delta, 0), -4, 'ledger rows add up to what was used');
  // The parents' links work.
  const v = await worker.fetch(new Request(`https://w.test/r?k=${keys[1]}`, { headers: { 'CF-Connecting-IP': '1.2.3.4' } }), w.env);
  assert.equal(v.status, 200);
});
