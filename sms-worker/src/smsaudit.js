// Why some parents never get our SMS (director, 1 Jan 2027). Sends nothing.
//   POST /kazi/reader/smsaudit { schoolId, step: 'pages' | 'undeliverable' | 'summary', page, days }   (reader token)
//     pages:         reads SwalaSMS's list of messages (100 a page, a few pages a call) and keeps each one's status in sms_audit
//     undeliverable: asks SwalaSMS which of the phones in question carriers report as undeliverable
//     summary:       counts only, saved in sms_audit_state; plus 5 SwalaSMS ids of each failing network (to give SwalaSMS)
//   GET  /sms/audit?school=   the saved summary, for the Kazi card
// The phones in question: families whose homework SMS of the latest round is not known to have arrived.
import { HttpError } from './http.js';
import { gatewayForKey } from './gateway/index.js';
import { readerAuth } from './books.js';
import { normalizeRole } from './util.js';

const DAY = 24 * 3600 * 1000;
const FINAL = { delivered: 'delivered', failed: 'failed', undelivered: 'failed', rejected: 'failed', expired: 'failed' };
// Mobile networks by the number's first digits (country data).
const NETWORKS = { 74: 'Vodacom', 75: 'Vodacom', 76: 'Vodacom', 79: 'Vodacom', 68: 'Airtel', 69: 'Airtel', 78: 'Airtel', 65: 'Yas (Tigo)', 67: 'Yas (Tigo)', 71: 'Yas (Tigo)', 77: 'Yas (Tigo)', 61: 'Halotel', 62: 'Halotel', 73: 'TTCL' };
export const networkOf = (msisdn) => NETWORKS[String(msisdn || '').slice(3, 5)] || 'Nyingine';
export const hasLink = (text) => /https?:\/\/|[a-z0-9-]+\.[a-z]{2,}\/\S*\?k=|\/\?k=/i.test(String(text || ''));
const ymd = (t) => new Date(t + 3 * 3600 * 1000).toISOString().slice(0, 10);

export async function readerSmsAudit(request, env, body) {
  await readerAuth(request, env);
  const schoolId = String(body.schoolId || '').trim();
  if (!/^[a-z0-9-]{3,60}$/.test(schoolId)) throw new HttpError(400, 'BAD_SCHOOL', 'Shule haijulikani.', 'schoolId required.');
  const days = Math.max(1, Math.min(60, Number(body.days) || 30));
  if (body.step === 'pages') return auditPages(env, schoolId, days, Math.max(1, Number(body.page) || 1), Math.max(1, Math.min(5, Number(body.pages) || 4)));
  if (body.step === 'undeliverable') return auditUndeliverable(env, schoolId, days);
  if (body.step === 'summary') return { ok: true, summary: await auditSummary(env, schoolId, days) };
  if (body.step === 'balance') { const r = await gatewayForKey('live', env).balance(); return { ok: r.ok, balance: r.ok ? r.data : null }; }
  throw new HttpError(400, 'BAD_STEP', 'Hatua haijulikani.', 'step: pages | undeliverable | summary | balance');
}

async function auditPages(env, schoolId, days, page, pages) {
  const db = env.DB; const gw = gatewayForKey('live', env);
  const from = ymd(Date.now() - days * DAY); const to = ymd(Date.now());
  const out = { ok: true, from, to, page, lastPage: null, seen: 0, kept: 0, error: null };
  for (let i = 0; i < pages; i++) {
    const r = await gw.listMessages({ from, to, page, perPage: 100 });
    if (!r.ok) { out.error = String(r.code || r.message || 'ERROR').slice(0, 120); break; }
    out.lastPage = Number(r.meta.last_page || r.meta.lastPage || 0) || null;
    const rows = r.data.filter((m) => m && m.uid);
    out.seen += rows.length;
    if (rows.length) {
      // Only our own messages of this school, found by SwalaSMS's id through the index (one row each; the old join scanned
      // the messages table for every answer: 18.9 million rows on 1 Jan 2027).
      const { results: ours } = await db.prepare('SELECT gateway_uid, msisdn FROM messages WHERE gateway_uid IN (SELECT value FROM json_each(?1)) AND school_id = ?2')
        .bind(JSON.stringify(rows.map((m) => String(m.uid))), schoolId).all();
      const phoneOf = new Map((ours || []).map((m) => [m.gateway_uid, m.msisdn]));
      const keep = rows.filter((m) => phoneOf.has(String(m.uid))).map((m) => { const raw = String(m.status || '').toLowerCase(); return { uid: String(m.uid), ph: phoneOf.get(String(m.uid)), st: FINAL[raw] || 'unknown', raw, why: m.failure_reason ? String(m.failure_reason).slice(0, 200) : null, sender: m.sender_id || null, q: m.queued_at || null, d: m.delivered_at || null }; });
      if (keep.length) await db.prepare(`INSERT INTO sms_audit (gateway_uid, school_id, msisdn, status, raw_status, failure_reason, sender_id, queued_at, delivered_at, asked_at)
        SELECT json_extract(value, '$.uid'), ?3, json_extract(value, '$.ph'), json_extract(value, '$.st'), json_extract(value, '$.raw'), json_extract(value, '$.why'),
               json_extract(value, '$.sender'), json_extract(value, '$.q'), json_extract(value, '$.d'), ?2
        FROM json_each(?1) WHERE 1 ON CONFLICT(gateway_uid) DO UPDATE SET status = excluded.status, raw_status = excluded.raw_status, failure_reason = excluded.failure_reason,
          delivered_at = excluded.delivered_at, asked_at = excluded.asked_at`).bind(JSON.stringify(keep), Date.now(), schoolId).run();
      out.kept += keep.length;
    }
    if (!out.lastPage || page >= out.lastPage) { out.done = true; break; }
    page++;
  }
  out.next = out.done ? null : page; // the loop already moved past the last page read (or stayed on the one that failed)
  return out;
}

/** The phones in question and, for each, whether its latest homework SMS failed twice or is not known. */
async function phonesInQuestion(db, schoolId) {
  const r = await db.prepare("SELECT round FROM kazi_outbox WHERE school_id = ?1 AND kind = 'family' ORDER BY created_at DESC LIMIT 1").bind(schoolId).first();
  if (!r) return { round: null, phones: new Map() };
  const { results } = await db.prepare(`SELECT m.msisdn, m.created_at, COALESCE(a.status, m.status) AS st, m.gateway_uid IS NOT NULL AS uid
    FROM messages m LEFT JOIN sms_audit a ON a.gateway_uid = m.gateway_uid
    WHERE m.school_id = ?1 AND m.bucket = 'live' AND m.ref IN (SELECT 'kazi:family:' || link_key FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND kind = 'family')
      AND NOT (m.status = 'rejected' AND m.failure_reason = 'DUPLICATE_24H') ORDER BY m.created_at`).bind(schoolId, r.round).all();
  const last = new Map(); const fails = new Map();
  for (const m of results || []) {
    last.set(m.msisdn, m.st);
    if ((m.st === 'failed' || m.st === 'rejected') && Number(m.uid)) fails.set(m.msisdn, (fails.get(m.msisdn) || 0) + 1);
    if (m.st === 'delivered') fails.set(m.msisdn, 0);
  }
  const phones = new Map();
  for (const [p, st] of last) if (st !== 'delivered') phones.set(p, (fails.get(p) || 0) >= 2 ? 'failed2' : (st === 'failed' || st === 'rejected') ? 'failed' : 'unknown');
  return { round: r.round, phones };
}

async function auditUndeliverable(env, schoolId, days) {
  const db = env.DB;
  const { phones } = await phonesInQuestion(db, schoolId);
  const list = [...phones.keys()].slice(0, 1000);
  if (!list.length) return { ok: true, checked: 0, undeliverable: 0 };
  const r = await gatewayForKey('live', env).undeliverable(list.map((p) => '+' + p));
  if (!r.ok) return { ok: false, error: String(r.code || r.message || 'ERROR').slice(0, 120) };
  const bad = (Array.isArray(r.data.undeliverable) ? r.data.undeliverable : []).map((x) => String(x).replace(/\D/g, ''));
  await db.prepare('INSERT INTO sms_audit_state (id, data, at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = excluded.data, at = excluded.at')
    .bind(`undeliverable|${schoolId}`, JSON.stringify({ checked: list.length, phones: bad, days }), Date.now()).run();
  return { ok: true, checked: list.length, undeliverable: bad.length };
}

const bucketOf = (st) => (st === 'delivered' ? 'delivered' : st === 'failed' || st === 'rejected' ? 'failed' : 'unknown');
const blank = () => ({ sms: 0, delivered: 0, failed: 0, unknown: 0, phones: 0 });

export async function auditSummary(env, schoolId, days) {
  const db = env.DB; const since = Date.now() - days * DAY;
  const { round, phones } = await phonesInQuestion(db, schoolId);
  const und = await db.prepare('SELECT data FROM sms_audit_state WHERE id = ?1').bind(`undeliverable|${schoolId}`).first();
  const undeliverable = new Set(und ? JSON.parse(und.data).phones || [] : []);
  const { results } = await db.prepare(`SELECT m.msisdn, m.text, m.gateway_uid, m.created_at, m.status AS ours, a.status AS swala, a.asked_at, c.sender_id
    FROM messages m JOIN campaigns c ON c.id = m.campaign_id LEFT JOIN sms_audit a ON a.gateway_uid = m.gateway_uid
    WHERE m.school_id = ?1 AND m.bucket = 'live' AND m.created_at >= ?2 AND m.msisdn IS NOT NULL
      AND NOT (m.status = 'rejected' AND m.failure_reason = 'DUPLICATE_24H')`).bind(schoolId, since).all();
  const all = results || [];
  const count = (rows, keyOf) => {
    const o = {}; const ph = {};
    for (const m of rows) {
      const k = keyOf(m); const b = o[k] || (o[k] = blank());
      b.sms++; b[bucketOf(m.st)]++; (ph[k] || (ph[k] = new Set())).add(m.msisdn);
    }
    for (const k of Object.keys(o)) o[k].phones = ph[k].size;
    return o;
  };
  for (const m of all) m.st = m.swala || m.ours;
  const mine = all.filter((m) => phones.has(m.msisdn));
  const got = new Set(mine.filter((m) => m.st === 'delivered').map((m) => m.msisdn));
  const perPhone = {};
  for (const [p, grp] of phones) {
    const net = networkOf(p); const b = perPhone[net] || (perPhone[net] = { phones: 0, failed2: 0, failed: 0, unknown: 0, neverAny: 0, gotOthers: 0, undeliverable: 0 });
    b.phones++; b[grp]++; if (got.has(p)) b.gotOthers++; else b.neverAny++; if (undeliverable.has(p)) b.undeliverable++;
  }
  // 5 SwalaSMS ids of each failing network (latest failures first), to give SwalaSMS.
  const ids = {};
  for (const m of mine.filter((x) => x.st === 'failed' && x.gateway_uid).sort((a, b) => b.created_at - a.created_at)) {
    const n = networkOf(m.msisdn); (ids[n] || (ids[n] = [])).length < 5 && ids[n].push({ id: m.gateway_uid, at: m.created_at });
  }
  const summary = {
    at: Date.now(), days, round,
    asked: all.filter((m) => m.asked_at).length, total: all.length,
    phones: { total: phones.size, failed2: [...phones.values()].filter((g) => g === 'failed2').length, failed: [...phones.values()].filter((g) => g === 'failed').length, unknown: [...phones.values()].filter((g) => g === 'unknown').length,
      neverAny: phones.size - got.size, gotOthers: got.size, undeliverable: undeliverable.size, undeliverableChecked: und ? JSON.parse(und.data).checked : 0 },
    byNetwork: perPhone,
    sms: {
      network: count(mine, (m) => networkOf(m.msisdn)),
      link: count(mine, (m) => (hasLink(m.text) ? 'Na kiungo' : 'Bila kiungo')),
      sender: count(mine, (m) => m.sender_id || '-'),
    },
    // The same counts for every phone of the school, to compare.
    school: {
      network: count(all, (m) => networkOf(m.msisdn)),
      link: count(all, (m) => (hasLink(m.text) ? 'Na kiungo' : 'Bila kiungo')),
      sender: count(all, (m) => m.sender_id || '-'),
    },
    ids,
  };
  await db.prepare('INSERT INTO sms_audit_state (id, data, at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = excluded.data, at = excluded.at')
    .bind(`summary|${schoolId}`, JSON.stringify(summary), Date.now()).run();
  return summary;
}

export async function smsAuditView(env, staff) {
  if (!staff.isHq && !(staff.belongs && ['admin', 'head_teacher', 'secretary', 'academic', 'accountant'].includes(normalizeRole(staff.role)))) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa.', 'Not allowed.');
  const r = await env.DB.prepare('SELECT data, at FROM sms_audit_state WHERE id = ?1').bind(`summary|${staff.schoolId}`).first();
  return { ok: true, summary: r ? JSON.parse(r.data) : null };
}
