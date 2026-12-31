// Delivery of each SMS: SwalaSMS tells us by webhook (sms.delivered / sms.failed), or we ask it by the message id.
// A homework SMS the carrier could not deliver is marked failed in kazi_outbox too, so the card lists it with the
// reason and "Jaribu tena hizi tu" can send only those again (with a new seed).
import { gatewayForKey } from './gateway/index.js';
import { uuidFromString } from './util.js';

const FINAL = { delivered: 'delivered', failed: 'failed', undelivered: 'failed', rejected: 'failed', expired: 'failed' };

/** One message's new status, from the webhook or from a status check. */
export async function markDelivery(env, uid, status, reason) {
  const db = env.DB; const t = Date.now();
  const m = await db.prepare('SELECT id, campaign_id, ref, msisdn, status FROM messages WHERE gateway_uid = ?1').bind(uid).first();
  if (!m) return null;
  await db.prepare('UPDATE messages SET status = ?2, failure_reason = COALESCE(?3, failure_reason), updated_at = ?4 WHERE id = ?1').bind(m.id, status, reason || null, t).run();
  if (status === 'failed' && /^kazi:/.test(String(m.ref || ''))) await kaziUndelivered(db, m, reason);
  return m;
}

async function kaziUndelivered(db, m, reason) {
  const [, kind, linkKey] = String(m.ref).split(':');
  const { results } = await db.prepare("SELECT id, retry FROM kazi_outbox WHERE kind = ?1 AND link_key = ?2 AND msisdn = ?3 AND status = 'sent'").bind(kind, linkKey, m.msisdn).all();
  for (const o of results || []) {
    const seed = Number(o.retry) ? `kazi|${o.id}|r${o.retry}` : `kazi|${o.id}`;
    if ((await uuidFromString(seed)) !== m.campaign_id) continue;
    await db.prepare("UPDATE kazi_outbox SET status = 'failed', result = ?2 WHERE id = ?1 AND status = 'sent'").bind(o.id, `Haikufika: ${String(reason || 'failed').slice(0, 120)}`).run();
  }
}

/**
 * Asks SwalaSMS the status of homework SMS not yet final (a few per request; the card repeats).
 * `before`: only messages not checked since then, so each is asked once per press.
 */
export async function refreshKaziDelivery(env, { schoolId, round, before, limit = 15 }) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT m.id, m.bucket, m.gateway_uid FROM messages m
    WHERE m.school_id = ?1 AND m.gateway_uid IS NOT NULL AND m.status IN ('queued', 'sent', 'processing', 'accepted') AND m.updated_at < ?3
      AND m.ref IN (SELECT 'kazi:' || kind || ':' || link_key FROM kazi_outbox WHERE school_id = ?1 AND round = ?2)
    ORDER BY m.updated_at LIMIT ${Math.max(1, Math.min(25, Number(limit) || 15))}`).bind(schoolId, round, before).all();
  const out = { checked: 0, delivered: 0, failed: 0, waiting: 0, error: null };
  const gws = {};
  for (const m of results || []) {
    const kind = m.bucket === 'live' ? 'live' : 'test';
    let r;
    try { r = await (gws[kind] ||= gatewayForKey(kind, env)).message(m.gateway_uid); } catch (e) { out.error = String(e && e.code || e && e.message || e).slice(0, 80); break; }
    out.checked++;
    if (!r.ok) { out.error = String(r.code || r.message || 'ERROR').slice(0, 80); await db.prepare('UPDATE messages SET updated_at = ?2 WHERE id = ?1').bind(m.id, Date.now()).run(); if (r.status === 401 || r.status === 403) break; continue; }
    const st = String((r.data && r.data.status) || '').toLowerCase();
    const fin = FINAL[st];
    if (fin) { out[fin]++; await markDelivery(env, m.gateway_uid, fin, fin === 'failed' ? String(r.data.failure_reason || r.data.error || st) : null); }
    else { out.waiting++; await db.prepare('UPDATE messages SET status = ?2, updated_at = ?3 WHERE id = ?1').bind(m.id, st === 'sent' ? 'sent' : 'queued', Date.now()).run(); }
  }
  const left = await db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE m.school_id = ?1 AND m.gateway_uid IS NOT NULL AND m.status IN ('queued', 'sent', 'processing', 'accepted') AND m.updated_at < ?3
      AND m.ref IN (SELECT 'kazi:' || kind || ':' || link_key FROM kazi_outbox WHERE school_id = ?1 AND round = ?2)`).bind(schoolId, round, before).first();
  out.left = out.error && !out.checked ? 0 : Number(left?.n || 0);
  return out;
}

/** Delivery of a round's homework SMS: each family counted ONCE, by its latest SMS. */
export async function kaziDeliveryCounts(db, schoolId, round) {
  const { results } = await db.prepare(`SELECT m.msisdn, m.status FROM messages m WHERE m.school_id = ?1
    AND m.ref IN (SELECT 'kazi:' || kind || ':' || link_key FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND kind = 'family') ORDER BY m.created_at`).bind(schoolId, round).all();
  const last = new Map(); for (const r of results || []) last.set(r.msisdn, r.status);
  const c = { delivered: 0, failed: 0, unknown: 0 };
  for (const st of last.values()) { if (st === 'delivered') c.delivered++; else if (st === 'failed' || st === 'rejected') c.failed++; else c.unknown++; }
  return c;
}

/** Every kind of SMS (fees, results, forms, certificates, ...): asks SwalaSMS about those not final yet, a few per request. */
export async function refreshDelivery(env, { schoolId, before, days = 30, limit = 15 }) {
  const db = env.DB; const since = Date.now() - Math.max(1, Math.min(120, days)) * 24 * 3600 * 1000;
  const where = `m.school_id = ?1 AND m.bucket = 'live' AND m.gateway_uid IS NOT NULL AND m.status IN ('queued', 'sent', 'processing', 'accepted') AND m.created_at >= ?2 AND COALESCE(m.updated_at, 0) < ?3`;
  const { results } = await db.prepare(`SELECT m.id, m.bucket, m.gateway_uid FROM messages m WHERE ${where} ORDER BY m.updated_at LIMIT ${Math.max(1, Math.min(25, limit))}`).bind(schoolId, since, before).all();
  const out = await askEach(env, results || []);
  const left = await db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${where}`).bind(schoolId, since, before).first();
  out.left = out.error && !out.checked ? 0 : Number(left?.n || 0);
  return out;
}
async function askEach(env, rows) {
  const db = env.DB;
  const out = { checked: 0, delivered: 0, failed: 0, waiting: 0, error: null };
  const gws = {};
  for (const m of rows) {
    const kind = m.bucket === 'live' ? 'live' : 'test';
    let r;
    try { r = await (gws[kind] ||= gatewayForKey(kind, env)).message(m.gateway_uid); } catch (e) { out.error = String(e && e.code || e && e.message || e).slice(0, 80); break; }
    out.checked++;
    if (!r.ok) { out.error = String(r.code || r.message || 'ERROR').slice(0, 80); await db.prepare('UPDATE messages SET updated_at = ?2 WHERE id = ?1').bind(m.id, Date.now()).run(); if (r.status === 401 || r.status === 403) break; continue; }
    const st = String((r.data && r.data.status) || '').toLowerCase();
    const fin = FINAL[st];
    if (fin) { out[fin]++; await markDelivery(env, m.gateway_uid, fin, fin === 'failed' ? String(r.data.failure_reason || r.data.error || st) : null); }
    else { out.waiting++; await db.prepare('UPDATE messages SET status = ?2, updated_at = ?3 WHERE id = ?1').bind(m.id, st === 'sent' ? 'sent' : 'queued', Date.now()).run(); }
  }
  return out;
}
