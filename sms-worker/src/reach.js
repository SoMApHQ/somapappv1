// Every SMS followed to the phone, and one place to change a parent's phone.
//   POST /sms/delivery/check   { schoolId, before }            asks SwalaSMS about SMS not yet final (a few per request)
//   GET  /sms/unreached?school=&days=                           "Hawajapata SMS": child, class, number, message, reason
//   POST /sms/resend           { schoolId, messageId }          one message again, on a press, with a new seed
//   POST /sms/called           { schoolId, msisdn, messageId }  "Nimempigia"
//   POST /sms/precheck         { schoolId, phones }            before a send: wrong numbers, failed twice before
//   POST /phone/change         { schoolId, old, new, studentIds, prefoneIds, fields, dryRun }
// Reasons are plain Swahili. When SwalaSMS gives no exact reason, the list says so; nothing is invented.
import { HttpError } from './http.js';
import { normalizeRole, sha256Hex } from './util.js';
import smsCore from '../../shared/sms_core.js';
import { refreshDelivery } from './delivery.js';
import { sendOneSms } from './one_sms.js';
import { alreadyGot, freshText, stillUsed, targetOf } from './follow.js';
import adaCore from '../../shared/ada_core.js';

const DAY = 24 * 3600 * 1000;
const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
// Who may change a parent's phone: the people who edit students (admin, head teacher, secretary) and HQ.
const EDIT_STUDENT_ROLES = ['admin', 'head_teacher', 'secretary'];
const SENDER_ROLES = ['admin', 'head_teacher', 'secretary', 'academic', 'accountant'];

function assertRole(staff, roles, sw) {
  if (staff.isHq) return;
  if (!staff.belongs || !roles.includes(normalizeRole(staff.role))) throw new HttpError(403, 'NOT_ALLOWED', sw, 'Not allowed.');
}
const phoneOf = (x) => { const p = smsCore.normalizeTzPhone(s(x, 30)); return p.status === 'VALID' ? p.msisdn : null; };
const local = (m) => (m ? '0' + String(m).slice(3) : '');

// ------------------------------------------------------------------ names of each kind of SMS
const KIND = {
  ada: 'Ada (kiungo)', certificates: 'Vyeti', fee_reminder: 'Ada (deni)', fomu: 'Fomu ya kujiunga', general: 'Tangazo',
  mpango: 'Mpango wa malipo', results: 'Matokeo', vitambulisho: 'Vitambulisho', ratiba: 'Ratiba', prefone: 'Preform One', invitation: 'Mwaliko',
};
function kindOf(purpose, ref, name) {
  const r = String(ref || '');
  if (/^kazi:/.test(r)) return 'Kazi ya likizo';
  if (/^rt:|^ratiba/.test(r)) return 'Ratiba';
  if (/^prefone|^p1:/i.test(r) || /preform/i.test(String(name || ''))) return 'Preform One';
  if (/^taarifa-|^malipo/.test(r) || (purpose === 'fee_reminder' && /taarifa/i.test(String(name || '')))) return 'Taarifa ya malipo';
  return KIND[purpose] || String(name || purpose || 'SMS').replace(/^[a-z0-9-]+-school\s+/i, '');
}
/** The reason a family did not get a message, in plain Swahili. Never more exact than what SwalaSMS said. */
export function reasonOf(m, failedCount) {
  const st = String(m.status || ''); const why = String(m.failure_reason || '');
  if (/INSUFFICIENT_BALANCE|BALANCE/i.test(why)) return { code: 'salio', sw: 'Salio halitoshi' };
  if (st === 'failed' || st === 'rejected') {
    if (failedCount >= 2) return { code: 'mara2', sw: 'Imeshindwa mara mbili' + (detail(why) ? ` (${detail(why)})` : '') };
    if (!m.gateway_uid) return { code: 'haikutumwa', sw: 'Haikutumwa: SwalaSMS ilikataa ombi' + (/HTTP_(\d+)/.test(why) ? ` (HTTP ${why.match(/HTTP_(\d+)/)[1]})` : '') };
    const d = detail(why);
    return { code: 'haikufika', sw: d ? `Haikufika: SwalaSMS inasema "${d}"` : 'Haikufika (SwalaSMS haikutaja sababu)' };
  }
  return { code: 'haijulikani', sw: 'Bado haijulikani kama imefika' };
}
// A reason worth showing: SwalaSMS's own words, but not the bare "failed" it sends when it does not know.
function detail(why) {
  const w = String(why || '').replace(/^Haikufika:\s*/, '').trim();
  if (!w || /^(delivery report:\s*)?(failed|undelivered|rejected|error)$/i.test(w) || /^HTTP_\d+/.test(w)) return '';
  return w.slice(0, 120);
}

// ------------------------------------------------------------------ delivery check for every kind
export async function checkDelivery(env, staff, body) {
  assertRole(staff, SENDER_ROLES, 'Huna ruhusa ya kuangalia SMS.');
  return { ok: true, ...(await refreshDelivery(env, { schoolId: staff.schoolId, before: Number(body.before) || Date.now(), days: Number(body.days) || 30 })) };
}

// ------------------------------------------------------------------ the children behind each phone (latest year's records)
async function childrenByPhone(db, schoolId, year) {
  const { results } = await db.prepare('SELECT student_id, brief, data FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND brief IS NOT NULL').bind(schoolId, year).all();
  const byPhone = new Map(); const noPhone = [];
  for (const r of results || []) {
    const b = JSON.parse(r.brief);
    const kid = { studentId: r.student_id, name: b.fullName || b.name || '', cls: b.cls || '' };
    const phones = Array.isArray(b.phones) ? b.phones : [];
    if (!phones.length) {
      let raw = ''; try { raw = String((JSON.parse(r.data || '{}') || {}).phone || '').trim(); } catch (_) {}
      noPhone.push({ ...kid, raw, code: raw ? 'si_sahihi' : 'hakuna' });
      continue;
    }
    for (const p of phones) { if (!byPhone.has(p)) byPhone.set(p, []); byPhone.get(p).push(kid); }
  }
  return { byPhone, noPhone };
}
const yearNow = () => new Date(Date.now() + 3 * 3600 * 1000).getUTCFullYear();

/**
 * "Hawajapata SMS": for each phone and kind of message, its LATEST SMS; listed when that one is not known to have arrived.
 * Plus the children with no number or a wrong number (no SMS can reach them). Each family counts once per kind.
 */
export async function unreached(env, staff, url) {
  assertRole(staff, SENDER_ROLES, 'Huna ruhusa ya kuona orodha hii.');
  const db = env.DB; const schoolId = staff.schoolId;
  const days = Math.max(1, Math.min(120, Number(url.searchParams.get('days')) || 30));
  const year = Number(url.searchParams.get('year')) || yearNow();
  const since = Date.now() - days * DAY;
  const [{ results }, kids, called, changes] = await Promise.all([
    db.prepare(`SELECT m.id, m.msisdn, m.text, m.ref, m.status, m.failure_reason, m.gateway_uid, m.created_at, c.purpose, c.name
      FROM messages m JOIN campaigns c ON c.id = m.campaign_id
      WHERE m.school_id = ?1 AND m.bucket = 'live' AND m.created_at >= ?2 AND m.msisdn IS NOT NULL
        AND NOT (m.status = 'rejected' AND m.failure_reason = 'DUPLICATE_24H')
      ORDER BY m.created_at`).bind(schoolId, since).all(),
    childrenByPhone(db, schoolId, year),
    db.prepare('SELECT msisdn, message_id, called_by, called_at FROM sms_followup WHERE school_id = ?1 AND called_at >= ?2').bind(schoolId, since).all(),
    db.prepare('SELECT old_msisdn, new_msisdn, at FROM phone_changes WHERE school_id = ?1 ORDER BY at').bind(schoolId).all(),
  ]);
  // A number changed after its SMS, that no child has any more, leaves the list: the family's line moves to the NEW number
  // (and "Jaribu tena" sends there). A later SMS to the new number replaces it.
  const change = new Map(); for (const c of changes.results || []) change.set(c.old_msisdn, c);
  const whereNow = (m) => {
    let cur = m.msisdn; let t = m.created_at;
    for (let i = 0; i < 5; i++) { const c = change.get(cur); if (!c || c.at <= t || kids.byPhone.has(cur)) break; cur = c.new_msisdn; t = c.at; }
    return cur;
  };
  const latest = new Map(); const fails = new Map(); const totals = new Map();
  for (const raw of results || []) {
    const now = whereNow(raw);
    const m = now === raw.msisdn ? raw : { ...raw, msisdn: now, movedFrom: raw.msisdn };
    const kind = kindOf(m.purpose, m.ref, m.name);
    const k = `${m.msisdn}|${kind}`;
    latest.set(k, { ...m, kind });
    if (m.status === 'failed' || m.status === 'rejected') fails.set(k, (fails.get(k) || 0) + 1);
    if (m.status === 'delivered') fails.set(k, 0);
  }
  const calledOf = new Map((called.results || []).map((c) => [c.msisdn, c]));
  const rows = [];
  for (const [k, m] of latest) {
    const t = totals.get(m.kind) || { kind: m.kind, delivered: 0, failed: 0, unknown: 0 };
    if (m.status === 'delivered') { t.delivered++; totals.set(m.kind, t); continue; }
    const r = reasonOf(m, fails.get(k) || 0);
    if (r.code === 'haijulikani') t.unknown++; else t.failed++;
    totals.set(m.kind, t);
    const who = kids.byPhone.get(m.msisdn) || [];
    const c = calledOf.get(m.msisdn);
    rows.push({ messageId: m.id, phone: local(m.msisdn), msisdn: m.msisdn, movedFrom: m.movedFrom ? local(m.movedFrom) : null, kind: m.kind, at: m.created_at, status: m.status, reason: r.sw, code: r.code,
      children: who.map((x) => ({ name: x.name, cls: x.cls, studentId: x.studentId })), text: m.text || '',
      canResend: r.code !== 'haijulikani', called: c ? { by: c.called_by, at: c.called_at } : null });
  }
  for (const x of kids.noPhone) {
    rows.push({ messageId: null, phone: x.raw || '', msisdn: null, kind: 'Zote', at: null, status: 'none', code: x.code === 'hakuna' ? 'hakuna' : 'si_sahihi',
      reason: x.code === 'hakuna' ? 'Hakuna namba kwenye rekodi' : 'Namba si sahihi kwenye rekodi', children: [{ name: x.name, cls: x.cls, studentId: x.studentId }], text: '', canResend: false, called: null });
  }
  const order = { hakuna: 0, si_sahihi: 1, mara2: 2, haikufika: 3, haikutumwa: 4, salio: 5, haijulikani: 6 };
  rows.sort((a, b) => (order[a.code] - order[b.code]) || String(a.children[0]?.cls || '').localeCompare(String(b.children[0]?.cls || '')) || String(a.children[0]?.name || '').localeCompare(String(b.children[0]?.name || '')));
  return { ok: true, days, year, totals: [...totals.values()].sort((a, b) => a.kind.localeCompare(b.kind)), rows: rows.slice(0, 3000), more: Math.max(0, rows.length - 3000) };
}

// ------------------------------------------------------------------ one message again, on a press
export async function resend(env, staff, body) {
  assertRole(staff, SENDER_ROLES, 'Huna ruhusa ya kutuma SMS.');
  const db = env.DB; const schoolId = staff.schoolId;
  const m = await db.prepare('SELECT m.*, c.purpose, c.name FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE m.id = ?1 AND m.school_id = ?2').bind(s(body.messageId, 64), schoolId).first();
  if (!m) throw new HttpError(404, 'NO_MESSAGE', 'SMS hii haipo.', 'No such message.');
  if (!(m.status === 'failed' || (m.status === 'rejected' && m.failure_reason !== 'DUPLICATE_24H'))) throw new HttpError(409, 'NOT_FAILED', 'SMS hii haijashindwa: haitumwi tena.', 'Only a failed SMS is sent again.');
  // The number was changed after this SMS and no child keeps the old one: send to the NEW number.
  const to = await targetOf(db, schoolId, m.msisdn, m.created_at);
  // A family link in the words: the one that works now for that phone (never a dead link).
  const fresh = await freshText(db, schoolId, m.text, to);
  if (fresh.dead) throw new HttpError(409, 'LINK_GONE', 'Kiungo cha familia hakifanyi kazi tena kwa namba hii. Tuma kiungo kipya kutoka kwenye kadi yake (Kazi, Taarifa, Mpango au Ada).', 'No working family link for this phone.');
  const text = fresh.text;
  // Never twice: the same sending, a later copy, or one from the 24 hours before, that arrived or is on its way.
  if (await alreadyGot(db, schoolId, to, m, text)) throw new HttpError(409, 'ALREADY_GOT', 'Namba hii imeshapata ujumbe huu (au uko njiani). Haitumwi tena.', 'This phone already has this message.');
  const n = Number((await db.prepare('SELECT COUNT(*) AS n FROM sms_resends WHERE message_id = ?1').bind(m.id).first())?.n || 0) + 1;
  // A homework SMS goes back through its own queue, so the homework card stays right.
  if (/^kazi:/.test(String(m.ref || ''))) {
    const [, kind, linkKey] = String(m.ref).split(':');
    const r = await db.prepare(`UPDATE kazi_outbox SET status = 'pending', retry = retry + 1, tries = 0, result = NULL, sent_at = NULL, msisdn = ?5, text = ?6
      WHERE school_id = ?1 AND kind = ?2 AND link_key = ?3 AND msisdn = ?4 AND status IN ('failed', 'sent') AND id = (SELECT id FROM kazi_outbox WHERE school_id = ?1 AND kind = ?2 AND link_key = ?3 AND msisdn = ?4 ORDER BY created_at DESC LIMIT 1)`)
      .bind(schoolId, kind, linkKey, m.msisdn, to, text).run();
    await db.prepare('INSERT INTO sms_resends (message_id, n, school_id, by_email, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(m.id, n, schoolId, s(staff.email, 120), Date.now()).run();
    return { ok: true, queued: Number(r.meta?.changes || 0), via: 'kazi', to: local(to) };
  }
  const r = await sendOneSms(env, { schoolId, msisdn: to, text, ref: m.ref || 'resend', seed: `resend|${m.id}|${n}`, actor: staff.email, purpose: m.purpose || 'other', name: `${m.name || m.purpose} • tena`, refPrefix: 'resend' });
  await db.prepare('INSERT INTO sms_resends (message_id, n, school_id, by_email, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(m.id, n, schoolId, s(staff.email, 120), Date.now()).run();
  return { ok: true, status: r.held ? 'held' : r.status, held: r.held || null, to: local(to) };
}

export async function markCalled(env, staff, body) {
  assertRole(staff, SENDER_ROLES, 'Huna ruhusa.');
  const msisdn = phoneOf(body.msisdn) || s(body.msisdn, 20);
  await env.DB.prepare('INSERT INTO sms_followup (school_id, msisdn, message_id, called_by, called_at, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(staff.schoolId, msisdn, s(body.messageId, 64) || null, s(staff.email, 120), Date.now(), s(body.note, 200) || null).run();
  return { ok: true };
}

// ------------------------------------------------------------------ before a send
export async function precheck(env, staff, body) {
  assertRole(staff, SENDER_ROLES, 'Huna ruhusa.');
  const list = Array.isArray(body.phones) ? body.phones.slice(0, 5000) : [];
  const valid = []; let invalid = 0; let none = 0;
  for (const p of list) { if (!String(p || '').trim()) { none++; continue; } const m = phoneOf(p); if (m) valid.push(m); else invalid++; }
  const uniq = [...new Set(valid)];
  // Failed twice before: the last two SMS to this phone (last 60 days) both failed, and nothing reached it since.
  const failedTwice = new Set();
  for (let i = 0; i < uniq.length; i += 400) {
    const part = uniq.slice(i, i + 400);
    const { results } = await env.DB.prepare(`SELECT msisdn, status FROM messages WHERE school_id = ?1 AND bucket = 'live' AND created_at > ?2 AND msisdn IN (SELECT value FROM json_each(?3))
      AND NOT (status = 'rejected' AND failure_reason = 'DUPLICATE_24H') ORDER BY created_at DESC`).bind(staff.schoolId, Date.now() - 60 * DAY, JSON.stringify(part)).all();
    const seen = new Map();
    for (const r of results || []) { const a = seen.get(r.msisdn) || []; if (a.length < 2) { a.push(r.status); seen.set(r.msisdn, a); } }
    for (const [ph, a] of seen) if (a.length === 2 && a.every((x) => x === 'failed' || x === 'rejected')) failedTwice.add(ph);
  }
  // Children of this year whose record has no valid number: no SMS of any kind reaches them.
  const kids = await childrenByPhone(env.DB, staff.schoolId, yearNow());
  return { ok: true, total: list.length, willSend: uniq.length, noNumber: none, invalid, failedTwice: failedTwice.size, failedTwicePhones: [...failedTwice].map(local),
    schoolNoPhone: kids.noPhone.length };
}

// ------------------------------------------------------------------ one phone change, everywhere the Worker keeps it
async function moveLinks(db, table, schoolId, old, nw, studentIds, hashFor, extraWhere = '', fresh = false) {
  // A family link keyed by phone: if all its children change, the link moves (same key, so the parent's link keeps working);
  // if only some change, those children go to the new phone's link (made or merged) and leave the old one.
  const { results } = await db.prepare(`SELECT * FROM ${table} WHERE school_id = ?1 AND phone = ?2 ${extraWhere}`).bind(schoolId, old).all();
  let moved = 0;
  for (const l of results || []) {
    const kids = JSON.parse(l.children || '[]');
    const mine = kids.filter((c) => !c.studentId || studentIds.has(c.studentId));
    if (!mine.length) continue;
    const scope = table === 'kazi_links' ? l.round : l.year;
    const newHash = await hashFor(scope, nw);
    let target = await db.prepare(`SELECT * FROM ${table} WHERE school_id = ?1 AND ref_hash = ?2 AND ${table === 'kazi_links' ? "round = ?3 AND kind = 'family'" : 'year = ?3'}`).bind(schoolId, newHash, scope).first();
    // Never join a child to a link that has ended or expired: that link gives up its place and a new one is made.
    if (target && (target.expires_at <= Date.now() || (table === 'kazi_links' && target.ended_at))) {
      await db.prepare(`UPDATE ${table} SET ref_hash = ?2${table === 'kazi_links' ? ', ended_at = COALESCE(ended_at, ?3)' : ''} WHERE key = ?1`).bind(target.key, 'ended|' + target.key, ...(table === 'kazi_links' ? [Date.now()] : [])).run();
      target = null;
    }
    if (mine.length === kids.length && !target && !fresh) {
      await db.prepare(`UPDATE ${table} SET phone = ?2, ref_hash = ?3, updated_at = ?4 WHERE key = ?1`).bind(l.key, nw, newHash, Date.now()).run();
    } else if (mine.length === kids.length && !target) {
      // Wrong number / another person: the old link ends (whoever has the old SMS can no longer open it) and the
      // family gets a NEW link with a new key. History is kept: it belongs to the children, not to the link.
      const cols = Object.keys(l).filter((c) => !['key', 'phone', 'ref_hash', 'views', 'last_view_at', 'ended_at', 'ended_by'].includes(c));
      const key = newKeyLike(l.key);
      await db.prepare(`INSERT INTO ${table} (key, phone, ref_hash, ${cols.join(', ')}) VALUES (?1, ?2, ?3, ${cols.map((_, i) => '?' + (i + 4)).join(', ')})`)
        .bind(key, nw, newHash, ...cols.map((c) => (c === 'updated_at' ? Date.now() : l[c]))).run();
      if (table === 'kazi_links') {
        await db.prepare('INSERT OR IGNORE INTO kazi_family_rounds (school_id, round, link_key, sms_at, sms_cls) SELECT school_id, round, ?2, sms_at, sms_cls FROM kazi_family_rounds WHERE school_id = ?3 AND link_key = ?1').bind(l.key, key, schoolId).run();
        await db.prepare('UPDATE kazi_links SET ended_at = ?2, ended_by = ?3, ref_hash = ?4 WHERE key = ?1').bind(l.key, Date.now(), 'wrong-number', 'ended|' + l.key).run();
      } else {
        await db.prepare(`UPDATE ${table} SET expires_at = ?2, ref_hash = ?3, updated_at = ?2 WHERE key = ?1`).bind(l.key, Date.now(), 'ended|' + l.key).run();
      }
    } else {
      if (target) {
        const byId = new Map(JSON.parse(target.children || '[]').map((c) => [c.studentId || c.name, c]));
        for (const c of mine) byId.set(c.studentId || c.name, c);
        await db.prepare(`UPDATE ${table} SET children = ?2, updated_at = ?3 WHERE key = ?1`).bind(target.key, JSON.stringify([...byId.values()]), Date.now()).run();
      } else {
        const cols = Object.keys(l).filter((c) => !['key', 'phone', 'ref_hash', 'children', 'views', 'last_view_at'].includes(c));
        const key = newKeyLike(l.key);
        await db.prepare(`INSERT INTO ${table} (key, phone, ref_hash, children, ${cols.join(', ')}) VALUES (?1, ?2, ?3, ?4, ${cols.map((_, i) => '?' + (i + 5)).join(', ')})`)
          .bind(key, nw, newHash, JSON.stringify(mine), ...cols.map((c) => l[c])).run();
        // The new homework link has had the same SMS as the old one: nothing goes to it by itself.
        if (table === 'kazi_links') await db.prepare('INSERT OR IGNORE INTO kazi_family_rounds (school_id, round, link_key, sms_at, sms_cls) SELECT school_id, round, ?2, sms_at, sms_cls FROM kazi_family_rounds WHERE school_id = ?3 AND link_key = ?1').bind(l.key, key, schoolId).run();
      }
      const rest = kids.filter((c) => !mine.includes(c));
      if (rest.length) await db.prepare(`UPDATE ${table} SET children = ?2, updated_at = ?3 WHERE key = ?1`).bind(l.key, JSON.stringify(rest), Date.now()).run();
      else if (table === 'kazi_links') await db.prepare('UPDATE kazi_links SET ended_at = ?2, ended_by = ?3 WHERE key = ?1').bind(l.key, Date.now(), 'phone-change').run();
      else if (fresh) await db.prepare(`UPDATE ${table} SET expires_at = ?2, ref_hash = ?3, updated_at = ?2 WHERE key = ?1`).bind(l.key, Date.now(), 'ended|' + l.key).run();
    }
    moved++;
  }
  return moved;
}
function newKeyLike(k) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const b = crypto.getRandomValues(new Uint8Array(String(k || '').length || 14));
  return Array.from(b, (x) => A[x % A.length]).join('');
}

export async function changePhone(env, staff, body) {
  assertRole(staff, EDIT_STUDENT_ROLES, 'Kubadilisha namba ni kwa wanaohariri wanafunzi tu (admin, mwalimu mkuu, katibu).');
  const db = env.DB; const schoolId = staff.schoolId;
  const old = phoneOf(body.old); const nw = phoneOf(body.new);
  if (!old || !nw) throw new HttpError(400, 'BAD_PHONE', 'Namba ya zamani au mpya si sahihi.', 'Bad phone.');
  if (old === nw) throw new HttpError(400, 'SAME_PHONE', 'Namba mpya ni ile ile.', 'Same phone.');
  const studentIds = new Set((Array.isArray(body.studentIds) ? body.studentIds : []).map((x) => s(x, 64)).filter(Boolean));
  const prefoneIds = (Array.isArray(body.prefoneIds) ? body.prefoneIds : []).map((x) => s(x, 64)).filter(Boolean);
  if (!studentIds.size && !prefoneIds.length) throw new HttpError(400, 'NO_CHILD', 'Chagua angalau mtoto mmoja.', 'Tick at least one child.');
  // "Namba ya zamani ni ya nani?" must be answered: same parent (links kept) or wrong number / another person (links renewed).
  const owner = body.oldOwner === 'same' || body.oldOwner === 'other' ? body.oldOwner : '';
  if (!owner) throw new HttpError(400, 'OWNER_REQUIRED', 'Jibu kwanza: namba ya zamani ni ya nani?', 'oldOwner required (same | other).');
  const fresh = owner === 'other';
  if (body.dryRun === true) return { ok: true, allowed: true };
  const y = yearNow();
  // 1. The numbers the SMS Worker keeps (this year and next): no need to open finance.html.
  const { results: snaps } = await db.prepare('SELECT student_id, year, brief, data FROM st_snapshots WHERE school_id = ?1 AND year >= ?2 AND student_id IN (SELECT value FROM json_each(?3))')
    .bind(schoolId, y - 1, JSON.stringify([...studentIds])).all();
  const stmts = [];
  for (const r of snaps || []) {
    const b = JSON.parse(r.brief || '{}');
    const phones = [...new Set((Array.isArray(b.phones) ? b.phones : []).map((p) => (p === old ? nw : p)).concat(Array.isArray(b.phones) && b.phones.includes(old) ? [] : [nw]))].slice(0, 3);
    b.phones = phones;
    let data = r.data;
    try { const d = JSON.parse(r.data || '{}'); const raw = String(d.phone || ''); d.phone = raw && raw.split(/[,;/|]/).some((p) => phoneOf(p) === old) ? raw.split(/([,;/|])/).map((p) => (phoneOf(p) === old ? local(nw) : p)).join('') : (raw ? raw : local(nw)); data = JSON.stringify(d); } catch (_) {}
    stmts.push(db.prepare('UPDATE st_snapshots SET brief = ?4, data = ?5 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, r.year, r.student_id, JSON.stringify(b), data));
  }
  if (stmts.length) await db.batch(stmts);
  const movedIds = new Set((snaps || []).map((r) => { const b = JSON.parse(r.brief || '{}'); return adaCore.firstNameOf(b.name || b.fullName || '') + '|' + adaCore.canonClass(b.cls || ''); }));
  // 2. The family's homework, fee statement, plan and Ada links follow the new number (same keys where possible).
  const h = (prefix) => async (scope, phone) => (await sha256Hex(`${prefix}|${schoolId}|${scope}|${phone}`)).slice(0, 32);
  const links = {
    kazi: await moveLinks(db, 'kazi_links', schoolId, old, nw, studentIds, h('kazi|family'), "AND kind = 'family' AND is_test = 0 AND ended_at IS NULL", fresh),
    statement: await moveLinks(db, 'st_links', schoolId, old, nw, studentIds, h('stmt'), 'AND preview = 0 AND expires_at > ' + Date.now(), fresh),
    plan: await moveLinks(db, 'plan_links', schoolId, old, nw, studentIds, h('plan'), 'AND preview = 0 AND expires_at > ' + Date.now(), fresh),
  };
  // Ada links carry the phone only inside their hash: the old phone's link is re-keyed to the new phone.
  let ada = 0;
  for (const yr of [y - 1, y, y + 1]) {
    const from = (await sha256Hex(`ada|${schoolId}|${yr}|${old}`)).slice(0, 32); const to = (await sha256Hex(`ada|${schoolId}|${yr}|${nw}`)).slice(0, 32);
    if (!fresh) {
      const r = await db.prepare('UPDATE ada_links SET ref_hash = ?3, updated_at = ?4 WHERE school_id = ?1 AND year = ?5 AND ref_hash = ?2 AND NOT EXISTS (SELECT 1 FROM ada_links WHERE school_id = ?1 AND year = ?5 AND ref_hash = ?3)')
        .bind(schoolId, from, to, Date.now(), yr).run();
      ada += Number(r.meta?.changes || 0);
      continue;
    }
    // Wrong number: the moved children go to the new phone's Ada link (a live one, or a new one); the old link keeps
    // only the children who stay, and ends when none is left. Ada keeps children by first name and class.
    const l = await db.prepare('SELECT * FROM ada_links WHERE school_id = ?1 AND year = ?2 AND ref_hash = ?3').bind(schoolId, yr, from).first();
    if (!l) continue;
    const t = Date.now();
    const kidsOf = (row) => { try { return JSON.parse(row.payload || '{}').children || []; } catch (_) { return []; } };
    const idOf = (c) => adaCore.firstNameOf(c.name) + '|' + adaCore.canonClass(c.cls);
    const all = kidsOf(l);
    let mine = all.filter((c) => movedIds.has(idOf(c)));
    if (!mine.length && !(await stillUsed(db, schoolId, old))) mine = all;
    if (!mine.length) continue;
    const rest = all.filter((c) => !mine.includes(c));
    let target = await db.prepare('SELECT * FROM ada_links WHERE school_id = ?1 AND year = ?2 AND ref_hash = ?3').bind(schoolId, yr, to).first();
    const stmts = [];
    if (target && target.expires_at <= t) { stmts.push(db.prepare('UPDATE ada_links SET ref_hash = ?2 WHERE key = ?1').bind(target.key, 'ended|' + target.key)); target = null; }
    if (target) {
      const by = new Map(kidsOf(target).map((c) => [idOf(c), c])); for (const c of mine) by.set(idOf(c), c);
      const pay = JSON.parse(target.payload || '{}'); pay.children = [...by.values()];
      stmts.push(db.prepare('UPDATE ada_links SET payload = ?2, updated_at = ?3 WHERE key = ?1').bind(target.key, JSON.stringify(pay), t));
    } else {
      const pay = JSON.parse(l.payload || '{}'); pay.children = mine;
      stmts.push(db.prepare('INSERT INTO ada_links (key, school_id, year, ref_hash, payload, pdf_allowed, preview, created_by, created_at, updated_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)')
        .bind(newKeyLike(l.key), schoolId, yr, to, JSON.stringify(pay), l.pdf_allowed, l.preview, l.created_by, l.created_at, t, l.expires_at));
    }
    if (rest.length) { const pay = JSON.parse(l.payload || '{}'); pay.children = rest; stmts.push(db.prepare('UPDATE ada_links SET payload = ?2, updated_at = ?3 WHERE key = ?1').bind(l.key, JSON.stringify(pay), t)); }
    else stmts.push(db.prepare('UPDATE ada_links SET expires_at = ?2, ref_hash = ?3, updated_at = ?2 WHERE key = ?1').bind(l.key, t, 'ended|' + l.key));
    await db.batch(stmts);
    ada++;
  }
  links.ada = ada;
  // 3. Who, when, the old number and what changed: kept for good.
  const fields = Array.isArray(body.fields) ? body.fields.slice(0, 50).map((f) => ({ id: s(f.id, 64), where: s(f.where, 20), fields: (Array.isArray(f.fields) ? f.fields : []).map((x) => s(x, 40)).slice(0, 12) })) : [];
  await db.prepare('INSERT INTO phone_changes (school_id, old_msisdn, new_msisdn, students, prefone, fields, links, by_email, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(schoolId, old, nw, JSON.stringify([...studentIds]), JSON.stringify(prefoneIds), JSON.stringify(fields), JSON.stringify({ snapshots: stmts.length, owner, ...links }), s(staff.email, 120), Date.now()).run();
  return { ok: true, snapshots: stmts.length, links, owner };
}

export async function phoneHistory(env, staff, url) {
  assertRole(staff, EDIT_STUDENT_ROLES, 'Huna ruhusa.');
  const { results } = await env.DB.prepare('SELECT old_msisdn, new_msisdn, students, prefone, by_email, at FROM phone_changes WHERE school_id = ?1 ORDER BY at DESC LIMIT 200').bind(staff.schoolId).all();
  return { ok: true, changes: (results || []).map((r) => ({ old: local(r.old_msisdn), new: local(r.new_msisdn), students: JSON.parse(r.students || '[]'), prefone: JSON.parse(r.prefone || '[]'), by: r.by_email, at: r.at })) };
}
