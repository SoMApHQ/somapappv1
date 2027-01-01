// Why some parents never get our SMS: the failed-twice block on every send, the closed list and the director's reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers.js';
import { failedTwice, dropFailedTwice } from '../src/failguard.js';
import { kaziRemind, kaziUnopened } from '../src/unopened.js';
import { networkOf, hasLink } from '../src/smsaudit.js';
import { sha256Hex } from '../src/util.js';

const SOC = 'socrates-school';
const ROUND = 'likizo-2026';
let n = 0;
async function msg(db, { msisdn, text, status, uid = true, ref = 'x', at = Date.now() }) {
  n++;
  await db.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, gateway_uid, created_at, updated_at)
    VALUES (?1, 'c', 0, ?2, ?3, 'live', ?4, ?5, ?6, ?7, 1, ?8, ?9, ?10, ?10)`).bind('m' + n, n, SOC, msisdn, text, await sha256Hex(text), ref, status, uid ? 'u' + n : null, at).run();
  return 'u' + n;
}

test('failed twice: the same words to a phone the carrier failed twice are never sent again; a delivered copy or a refused send does not count', async () => {
  const db = makeD1();
  const A = '255712000001'; const B = '255712000002'; const C = '255712000003';
  await msg(db, { msisdn: A, text: 'Habari 1', status: 'failed' });
  await msg(db, { msisdn: A, text: 'Habari 1', status: 'failed' });
  await msg(db, { msisdn: B, text: 'Habari 1', status: 'failed' });
  await msg(db, { msisdn: B, text: 'Habari 1', status: 'failed' });
  await msg(db, { msisdn: B, text: 'Habari 1', status: 'delivered' });
  await msg(db, { msisdn: C, text: 'Habari 1', status: 'failed', uid: false }); // SwalaSMS refused the whole send
  await msg(db, { msisdn: C, text: 'Habari 1', status: 'failed', uid: false });
  const h = await sha256Hex('Habari 1');
  const block = await failedTwice(db, SOC, [A, B, C].map((m) => ({ msisdn: m, hash: h })).concat([{ msisdn: A, hash: await sha256Hex('Habari 2') }]));
  assert.deepEqual([...block], [`${A}|${h}`]);
  // SwalaSMS's own answer (the audit) counts where our row never heard back.
  const D = '255712000004';
  const u1 = await msg(db, { msisdn: D, text: 'Habari 1', status: 'queued' });
  const u2 = await msg(db, { msisdn: D, text: 'Habari 1', status: 'queued' });
  for (const u of [u1, u2]) await db.prepare("INSERT INTO sms_audit (gateway_uid, school_id, msisdn, status, asked_at) VALUES (?1, ?2, ?3, 'failed', 1)").bind(u, SOC, D).run();
  const rejected = [];
  const kept = await dropFailedTwice(db, SOC, [{ index: 0, msisdn: D, hash: h, ref: 'r' }, { index: 1, msisdn: B, hash: h, ref: 'r' }], rejected);
  assert.deepEqual(kept.map((k) => k.msisdn), [B]);
  assert.deepEqual(rejected.map((r) => r.reason), ['FAILED_TWICE']);
});

test('closed list: not opened and not known to have arrived; reminder only on the director\'s press, never to failed-twice, once a day', async () => {
  const db = makeD1();
  const now = Date.now();
  const fam = [['255712000011', 'K1', 0], ['255712000012', 'K2', 0], ['255712000013', 'K3', 0], ['255712000014', 'K4', 3]];
  for (const [p, k, views] of fam) {
    await db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, phone, children, expires_at, created_at, updated_at, views, is_test)
      VALUES (?1, ?2, ?3, 'family', ?1, 'o', ?4, ?5, ?6, ?7, ?7, ?8, 0)`).bind(k, SOC, ROUND, p, JSON.stringify([{ name: 'Amani Test', cls: 'Class 3', studentId: 's' + k }]), now + 1e9, now, views).run();
    await db.prepare('INSERT INTO kazi_family_rounds (school_id, round, link_key, sms_at) VALUES (?1, ?2, ?3, ?4)').bind(SOC, ROUND, k, now).run();
  }
  await msg(db, { msisdn: '255712000011', text: 'a', status: 'failed', ref: 'kazi:family:K1' });
  await msg(db, { msisdn: '255712000011', text: 'a', status: 'failed', ref: 'kazi:family:K1' });
  await msg(db, { msisdn: '255712000012', text: 'a', status: 'queued', ref: 'kazi:family:K2' });
  await msg(db, { msisdn: '255712000013', text: 'a', status: 'delivered', ref: 'kazi:family:K3' }); // arrived: not listed
  await msg(db, { msisdn: '255712000014', text: 'a', status: 'queued', ref: 'kazi:family:K4' }); // opened: not listed
  const admin = { schoolId: SOC, belongs: true, role: 'admin', email: 'd@x' };
  const url = new URL('https://x/kazi/unopened?round=' + ROUND);
  const env = { DB: db };
  const list = await kaziUnopened(env, admin, url);
  assert.deepEqual(list.rows.map((r) => [r.linkKey, r.state]), [['K1', 'mara2'], ['K2', 'haijulikani']]);
  assert.equal(list.rows[0].url, 'https://somapv2i.com/kazi/?k=K1');
  assert.equal(list.canRemind, 1);
  // Not the academic teacher, not without confirm.
  await assert.rejects(kaziRemind(env, { ...admin, isAcademic: true }, { round: ROUND, confirm: true }), /Director only/);
  await assert.rejects(kaziRemind(env, admin, { round: ROUND }), /confirm/);
  const r = await kaziRemind(env, admin, { round: ROUND, confirm: true });
  assert.deepEqual([r.queued, r.failedTwice], [1, 1]);
  const { results } = await db.prepare("SELECT msisdn, text, status FROM kazi_outbox WHERE round = ?1").bind(ROUND).all();
  assert.equal(results.length, 1);
  assert.equal(results[0].msisdn, '255712000012');
  assert.match(results[0].text, /Kumbusho/);
  // Pressing again the same day queues nothing more.
  const again = await kaziRemind(env, admin, { round: ROUND, confirm: true });
  assert.deepEqual([again.queued, again.today], [0, 1]);
});

test('audit helpers: network from the number, link in the words', () => {
  assert.equal(networkOf('255754000000'), 'Vodacom');
  assert.equal(networkOf('255688000000'), 'Airtel');
  assert.equal(networkOf('255620000000'), 'Halotel');
  assert.equal(hasLink('Fungua: somapv2i.com/kazi/?k=ABC'), true);
  assert.equal(hasLink('Ada ya shule imepokelewa.'), false);
});
