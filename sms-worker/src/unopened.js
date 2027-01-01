// "Hawajafungua na hatujui kama SMS imefika" (director, 1 Jan 2027): families of a round who have not opened their
// homework link, and whose homework SMS is not known to have arrived (failed, or no delivery report).
//   GET  /kazi/unopened?round=          the list: children, phone, what SwalaSMS said, "Nimempigia", the link to copy
//   POST /kazi/unopened/remind { round, confirm: true }   "Tuma kumbusho": one reminder to each, the director's press only;
//        never to a phone whose homework SMS failed twice (carrier said no), never twice the same day.
import { HttpError } from './http.js';
import { assertAdmin, outboxStmt, reminderText, roundWord } from './kazi.js';
import { normalizeRole } from './util.js';

const SITE = 'somapv2i.com';
const ROUND_RE = /^[a-z0-9-]{3,60}$/;
const local = (m) => (m ? '0' + String(m).slice(3) : '');
const dayOf = (t) => new Date(t + 3 * 3600 * 1000).toISOString().slice(0, 10);

async function listOf(db, schoolId, round) {
  const { results: links } = await db.prepare(`SELECT l.key, l.phone, l.children, COALESCE(l.views, 0) AS views
    FROM kazi_links l JOIN kazi_family_rounds r ON r.link_key = l.key AND r.school_id = l.school_id AND r.round = ?2
    WHERE l.school_id = ?1 AND l.kind = 'family' AND l.is_test = 0 AND l.ended_at IS NULL AND r.sms_at IS NOT NULL`).bind(schoolId, round).all();
  const closed = (links || []).filter((l) => !Number(l.views));
  if (!closed.length) return [];
  const phones = JSON.stringify([...new Set(closed.map((l) => l.phone))]);
  const [{ results: sms }, { results: called }, { results: reminded }] = await Promise.all([
    db.prepare(`SELECT m.msisdn, m.created_at, COALESCE(a.status, m.status) AS st, m.gateway_uid IS NOT NULL AS uid, a.failure_reason AS why
      FROM messages m LEFT JOIN sms_audit a ON a.gateway_uid = m.gateway_uid
      WHERE m.school_id = ?1 AND m.bucket = 'live' AND m.ref LIKE 'kazi:family:%' AND m.msisdn IN (SELECT value FROM json_each(?2))
        AND NOT (m.status = 'rejected' AND m.failure_reason = 'DUPLICATE_24H') ORDER BY m.created_at`).bind(schoolId, phones).all(),
    db.prepare('SELECT msisdn, called_by, called_at FROM sms_followup WHERE school_id = ?1 AND msisdn IN (SELECT value FROM json_each(?2)) ORDER BY called_at').bind(schoolId, phones).all(),
    db.prepare("SELECT msisdn, MAX(created_at) AS at FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND kind = 'family' AND id IN (SELECT id FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND text LIKE '%Kumbusho%') GROUP BY msisdn").bind(schoolId, round).all(),
  ]);
  const st = new Map();
  for (const m of sms || []) {
    const x = st.get(m.msisdn) || { last: null, fails: 0, why: null };
    x.last = m.st; x.at = m.created_at;
    if ((m.st === 'failed' || m.st === 'rejected') && Number(m.uid)) { x.fails++; x.why = m.why || x.why; }
    if (m.st === 'delivered') x.fails = 0;
    st.set(m.msisdn, x);
  }
  const calledOf = new Map((called || []).map((c) => [c.msisdn, c]));
  const remindedOf = new Map((reminded || []).map((r) => [r.msisdn, r.at]));
  const rows = [];
  for (const l of closed) {
    const x = st.get(l.phone) || { last: null, fails: 0 };
    if (x.last === 'delivered') continue; // it arrived: not in this list
    const state = x.fails >= 2 ? 'mara2' : x.last === 'failed' || x.last === 'rejected' ? 'haikufika' : 'haijulikani';
    const c = calledOf.get(l.phone);
    rows.push({
      linkKey: l.key, url: `https://${SITE}/kazi/?k=${l.key}`, phone: local(l.phone), msisdn: l.phone,
      children: JSON.parse(l.children || '[]').map((k) => ({ name: k.name || '', cls: k.cls || '' })),
      state, word: state === 'mara2' ? 'Imeshindwa kufika mara mbili' : state === 'haikufika' ? 'Haikufika' : 'Hatujui kama imefika',
      why: x.why || null, called: c ? { by: c.called_by, at: c.called_at } : null, remindedAt: remindedOf.get(l.phone) || null,
    });
  }
  const order = { mara2: 0, haikufika: 1, haijulikani: 2 };
  return rows.sort((a, b) => order[a.state] - order[b.state] || String(a.children[0]?.cls || '').localeCompare(String(b.children[0]?.cls || '')) || String(a.children[0]?.name || '').localeCompare(String(b.children[0]?.name || '')));
}

export async function kaziUnopened(env, staff, url) {
  assertAdmin(staff);
  const round = String(url.searchParams.get('round') || '');
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const rows = await listOf(env.DB, staff.schoolId, round);
  const today = dayOf(Date.now());
  return { ok: true, round, rows, canRemind: rows.filter((r) => r.state !== 'mara2' && !(r.remindedAt && dayOf(r.remindedAt) === today)).length };
}

export async function kaziRemind(env, staff, body) {
  assertAdmin(staff);
  // The director's press only: not the academic teacher's link, not the cron.
  if (staff.isAcademic || staff.isAuto || !(staff.isHq || normalizeRole(staff.role) === 'admin')) throw new HttpError(403, 'DIRECTOR_ONLY', 'Kumbusho linatumwa na mkurugenzi pekee.', 'Director only.');
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const round = String(body.round || '');
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const db = env.DB; const schoolId = staff.schoolId; const now = Date.now(); const today = dayOf(now);
  const rows = await listOf(db, schoolId, round);
  const word = await roundWord(db, schoolId, round);
  const out = { ok: true, queued: 0, failedTwice: 0, today: 0 };
  const stmts = [];
  for (const r of rows) {
    if (r.state === 'mara2') { out.failedTwice++; continue; }
    if (r.remindedAt && dayOf(r.remindedAt) === today) { out.today++; continue; }
    const kids = r.children.map((c) => ({ name: String(c.name || '').split(/\s+/)[0] }));
    stmts.push(await outboxStmt(db, { schoolId, round, kind: 'family', linkKey: r.linkKey, msisdn: r.msisdn, text: reminderText(schoolId, kids, r.linkKey, word), now, more: `kumbusho:${today}` }));
    out.queued++;
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return out;
}
