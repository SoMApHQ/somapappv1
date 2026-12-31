// Following an SMS to the right phone, with a link that works (used by "Jaribu tena" in Hawajapata SMS and by the
// homework card's "Jaribu tena hizi tu").
//  - movedTo / stillUsed: after "Badilisha namba", a failed SMS goes to the NEW number (when no child keeps the old one).
//  - freshText: a family link inside the SMS (homework, statement, plan, Ada) is replaced by the link that works now
//    for that phone; { dead: true } when there is none (the SMS is then not sent: a parent never gets a dead link).
//  - alreadyGot: "never twice" = a copy of the same words from the same sending, a later copy, or one from the
//    24 hours before the failed SMS, that arrived or is on its way. An older copy (last month's fee SMS) does not block.
import { sha256Hex } from './util.js';

const DAY = 24 * 3600 * 1000;
const yearNow = () => new Date(Date.now() + 3 * 3600 * 1000).getUTCFullYear();

export async function movedTo(db, schoolId, msisdn, after) {
  let cur = msisdn; let t = Number(after) || 0; let moved = null;
  for (let i = 0; i < 5; i++) {
    const r = await db.prepare('SELECT new_msisdn, at FROM phone_changes WHERE school_id = ?1 AND old_msisdn = ?2 AND at > ?3 ORDER BY at DESC LIMIT 1').bind(schoolId, cur, t).first();
    if (!r || r.new_msisdn === msisdn) break;
    moved = r.new_msisdn; cur = r.new_msisdn; t = r.at;
  }
  return moved;
}

/** Does any child (this year or last) still have this number? */
export async function stillUsed(db, schoolId, msisdn) {
  const r = await db.prepare('SELECT 1 FROM st_snapshots WHERE school_id = ?1 AND year >= ?2 AND brief LIKE ?3 LIMIT 1').bind(schoolId, yearNow() - 1, '%"' + msisdn + '"%').first();
  return Boolean(r);
}

/** Where this SMS should go now: the new number after a change, unless a child still has the old one. */
export async function targetOf(db, schoolId, msisdn, sentAt) {
  const nw = await movedTo(db, schoolId, msisdn, sentAt);
  return nw && !(await stillUsed(db, schoolId, msisdn)) ? nw : msisdn;
}

const LINK_RE = /\/(kazi|s|mp|ada)\/\?k=([A-Za-z0-9_-]{6,64})/g;
const kidsOf = (json) => { try { return (JSON.parse(json || '[]') || []).map((c) => c.studentId).filter(Boolean); } catch (_) { return []; } };

async function workingKey(db, schoolId, kind, key, to, now) {
  if (kind === 'kazi') {
    const row = await db.prepare("SELECT key, phone, children, ended_at, expires_at FROM kazi_links WHERE key = ?1 AND school_id = ?2 AND kind = 'family'").bind(key, schoolId).first();
    if (row && !row.ended_at && row.expires_at > now && row.phone === to) return key;
    const { results } = await db.prepare("SELECT key, children FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 AND phone = ?2 AND ended_at IS NULL AND expires_at > ?3 ORDER BY updated_at DESC")
      .bind(schoolId, to, now).all();
    const mine = new Set(kidsOf(row && row.children));
    const best = (results || []).find((l) => kidsOf(l.children).some((id) => mine.has(id))) || (results || [])[0];
    return best ? best.key : null;
  }
  if (kind === 's' || kind === 'mp') {
    const table = kind === 's' ? 'st_links' : 'plan_links';
    const row = await db.prepare(`SELECT key, year, phone, ref_hash, expires_at FROM ${table} WHERE key = ?1 AND school_id = ?2`).bind(key, schoolId).first();
    if (row && row.expires_at > now && row.phone === to && !String(row.ref_hash).startsWith('ended|')) return key;
    const r = await db.prepare(`SELECT key FROM ${table} WHERE school_id = ?1 AND phone = ?2 AND preview = 0 AND expires_at > ?3 AND (?4 IS NULL OR year = ?4) ORDER BY year DESC, updated_at DESC LIMIT 1`)
      .bind(schoolId, to, now, row ? row.year : null).first();
    return r ? r.key : null;
  }
  // Ada: the phone lives only inside the link's hash.
  const row = await db.prepare('SELECT key, year, ref_hash, expires_at FROM ada_links WHERE key = ?1 AND school_id = ?2').bind(key, schoolId).first();
  const year = row ? row.year : yearNow();
  const want = (await sha256Hex(`ada|${schoolId}|${year}|${to}`)).slice(0, 32);
  if (row && row.expires_at > now && row.ref_hash === want) return key;
  const r = await db.prepare('SELECT key FROM ada_links WHERE school_id = ?1 AND year = ?2 AND ref_hash = ?3 AND expires_at > ?4 LIMIT 1').bind(schoolId, year, want, now).first();
  return r ? r.key : null;
}

/** The SMS words with every family link replaced by the one that works now for 'to'. */
export async function freshText(db, schoolId, text, to, now = Date.now()) {
  const found = [...String(text || '').matchAll(LINK_RE)];
  let out = String(text || ''); let changed = false;
  for (const m of found) {
    const key = await workingKey(db, schoolId, m[1], m[2], to, now);
    if (!key) return { text: out, changed, dead: true, kind: m[1] };
    if (key !== m[2]) { out = out.split(`/${m[1]}/?k=${m[2]}`).join(`/${m[1]}/?k=${key}`); changed = true; }
  }
  return { text: out, changed, dead: false };
}

/** "Never twice": see the top of this file. 'm' is the failed message (campaign_id, created_at, text_hash). */
export async function alreadyGot(db, schoolId, to, m, text) {
  const h2 = text && text !== m.text ? await sha256Hex(text) : m.text_hash;
  const r = await db.prepare(`SELECT 1 FROM messages WHERE school_id = ?1 AND msisdn = ?2 AND text_hash IN (?3, ?4) AND id != ?5
    AND status IN ('delivered', 'queued', 'sent', 'pending', 'accepted') AND (campaign_id = ?6 OR created_at >= ?7) LIMIT 1`)
    .bind(schoolId, to, m.text_hash, h2, m.id || '', m.campaign_id || '', Number(m.created_at || 0) - DAY).first();
  return Boolean(r);
}
