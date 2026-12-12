// Ada (fee marketing by SMS): one personal fee-page link per parent phone.
//
//  POST /ada/links   { schoolId, year, preview?, families:[{ ref, children:[{name, cls}], pdf }] }
//        Socrates admin (or HQ) only. ref = the parent's phone: it is HASHED, never stored.
//        -> { keys:[{ ref, key }], expiresAt }   the same phone + year keeps its key on re-send.
//  GET   /ada?k=KEY  public, no login -> { year, schoolId, children, pdfAllowed, expiresAt }
//
// Stored per key: school, year, children (first name + class in the fee year only) and
// pdfAllowed. No phone, no surname, no debt. At view time the only Firebase read is the year's
// class fees (finance_fees.js), so the page shows what Finance says (Ada table as fallback).
// Same 14-character keys and wrong-key guard as /r. Links end on 31 January of the fee
// year (Tanzania time); previews after 2 hours. Expired rows go in the daily cleanup.
import adaCore from '../../shared/ada_core.js';
import { SOCRATES_ID } from './auth.js';
import { getSchoolSettings } from './db.js';
import { financeFees } from './finance_fees.js';
import { HttpError, json } from './http.js';
import { FAIL_WINDOW_MS, KEY_RE, MAX_FAILS_PER_WINDOW, ipHash, newKey } from './reports.js';
import { assertCanSend } from './send.js';
import { sha256Hex } from './util.js';

export const MAX_FAMILIES_PER_CALL = 250;
export const MAX_CHILDREN = 8;
export const PREVIEW_TTL_MS = 2 * 3600 * 1000;
const PUBLIC_HEADERS = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };

function assertAdaSender(staff) {
  if (staff.isHq) return;
  if (staff.schoolId !== SOCRATES_ID || staff.role !== 'admin') {
    throw new HttpError(403, 'ADA_ADMIN_ONLY', 'Ada inatumwa na admin wa Socrates School pekee.', 'Only the Socrates School admin may create Ada links.');
  }
}

function cleanChildren(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list.slice(0, MAX_CHILDREN)) {
    const name = adaCore.firstNameOf(c && c.name);
    const cls = adaCore.canonClass(c && c.cls);
    if (name && adaCore.CLASS_ORDER.includes(cls)) out.push({ name, cls });
  }
  return out;
}

export async function createAdaLinks(env, staff, body) {
  assertCanSend(staff, await getSchoolSettings(env.DB, staff.schoolId));
  assertAdaSender(staff);
  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) throw new HttpError(400, 'BAD_YEAR', 'Mwaka wa ada si sahihi.', 'year must be a 4-digit fee year.');
  const families = Array.isArray(body.families) ? body.families : [];
  if (families.length < 1 || families.length > MAX_FAMILIES_PER_CALL) {
    throw new HttpError(400, 'BAD_FAMILIES', `Kila ombi liwe na familia 1 hadi ${MAX_FAMILIES_PER_CALL}.`, `families must have 1..${MAX_FAMILIES_PER_CALL} entries.`);
  }
  const t = Date.now();
  const preview = body.preview === true;
  const expiresAt = preview ? t + PREVIEW_TTL_MS : adaCore.expiryMs(year);
  if (expiresAt <= t) throw new HttpError(400, 'YEAR_OVER', `Viungo vya ada ${year} vimeshaisha muda (31 Januari ${year}).`, 'Links for this fee year have already expired.');

  const rows = [];
  const refByHash = new Map();
  for (const f of families) {
    const ref = String((f && f.ref) || '').trim().slice(0, 80);
    if (!ref) throw new HttpError(400, 'BAD_REF', 'Familia haina namba.', 'Each family needs a ref.');
    const hash = preview
      ? 'preview:' + newKey()
      : (await sha256Hex(`ada|${staff.schoolId}|${year}|${ref}`)).slice(0, 32);
    refByHash.set(hash, ref);
    rows.push({ key: newKey(), ref: hash, payload: JSON.stringify({ children: cleanChildren(f.children) }), pdf: f.pdf === true ? 1 : 0 });
  }
  const db = env.DB;
  const { results } = await db.prepare(
    `INSERT INTO ada_links (key, school_id, year, ref_hash, payload, pdf_allowed, preview, created_by, created_at, updated_at, expires_at, views)
     SELECT json_extract(value, '$.key'), ?1, ?2, json_extract(value, '$.ref'), json_extract(value, '$.payload'), json_extract(value, '$.pdf'), ?3, ?4, ?5, ?5, ?6, 0
     FROM json_each(?7) WHERE true
     ON CONFLICT(school_id, year, ref_hash) DO UPDATE SET payload = excluded.payload, pdf_allowed = excluded.pdf_allowed,
       updated_at = excluded.updated_at, expires_at = excluded.expires_at, created_by = excluded.created_by
     RETURNING key, ref_hash`
  ).bind(staff.schoolId, year, preview ? 1 : 0, staff.email, t, expiresAt, JSON.stringify(rows)).all();
  const keys = (results || []).map((r) => ({ ref: refByHash.get(r.ref_hash), key: r.key }));
  if (keys.length !== rows.length) throw new HttpError(500, 'ADA_SAVE_FAILED', 'Viungo havikuhifadhiwa vyote. Jaribu tena.', 'Not every link was stored.');
  return { ok: true, year, preview, expiresAt, keys };
}

/** Public: the fee page asks for its family's data. */
export async function getAda(request, env, ctx) {
  const db = env.DB;
  const key = String(new URL(request.url).searchParams.get('k') || '').trim();
  const t = Date.now();
  const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  const who = await ipHash(request);
  // Speed: both reads go out together; writes (fail count, view count) happen after the answer is sent.
  const later = (p) => { if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else return p; return undefined; };
  const [guard, found] = await Promise.all([
    db.prepare('SELECT fails FROM report_guard WHERE ip = ?1 AND window_start = ?2').bind(who, windowStart).first(),
    KEY_RE.test(key)
      ? db.prepare('SELECT school_id, year, payload, pdf_allowed, preview, expires_at FROM ada_links WHERE key = ?1 AND expires_at > ?2').bind(key, t).first()
      : Promise.resolve(null),
  ]);
  if (Number(guard?.fails || 0) >= MAX_FAILS_PER_WINDOW) {
    return json({ ok: false, code: 'TOO_MANY_TRIES', message: 'Majaribio mengi mno. Jaribu tena baada ya dakika 10.' }, 429, { ...PUBLIC_HEADERS, 'retry-after': '600' });
  }
  const row = found;
  if (!row) {
    await later(db.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1')
      .bind(who, windowStart).run());
    return json({ ok: false, code: 'NOT_FOUND', message: 'Kiungo hiki hakipatikani au muda wake umekwisha.' }, 404, PUBLIC_HEADERS);
  }
  if (!row.preview) await later(db.prepare('UPDATE ada_links SET views = views + 1, last_view_at = ?2 WHERE key = ?1').bind(key, t).run());
  let children = [];
  try { children = cleanChildren(JSON.parse(row.payload).children); } catch (_) { children = []; }
  const finance = await financeFees(env, row.school_id, Number(row.year)).catch(() => null);
  return json({ ok: true, year: Number(row.year), schoolId: row.school_id, children, pdfAllowed: Number(row.pdf_allowed) === 1, preview: Number(row.preview) === 1, expiresAt: Number(row.expires_at), finance }, 200, PUBLIC_HEADERS);
}

export async function cleanupAda(env, now = Date.now()) {
  try {
    const r = await env.DB.prepare('DELETE FROM ada_links WHERE expires_at < ?1').bind(now).run();
    return { adaDeleted: Number(r?.meta?.changes || 0) };
  } catch (_) {
    return { adaDeleted: 0, notReady: true };
  }
}
