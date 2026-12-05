// Vyeti: certificate PDFs (separate D1 database, binding CERTS — never Firebase).
//
//  POST /certs/create?school=&batch=&owner=&filename=&pages=&kind=&title=&until=   (staff who may send)
//       until = optional longer expiry in ms (Vitambulisho: 31 January of the card year), 60 days minimum
//       body = the certificate PDF bytes (all of one owner's certificates, one page each)
//       -> { key }   one key per school + owner + batch, kept when re-rendered
//  GET  /certs/list?school=&batch=     what is stored for a batch (no bytes): keys, views
//  GET  /r?k=KEY                       public — served by reports.getReport, which falls back here
//
// Same key format, expiry (60 days) and wrong-key guard as report cards, so the SMS link
// is the same short somapv2i.com/r/?k=KEY.
import { HttpError } from './http.js';
import { getSchoolSettings } from './db.js';
import { assertCanSend } from './send.js';
import { KEY_RE, MAX_PDF_BYTES, TTL_MS, newKey } from './reports.js';

export const CERT_STORAGE_LIMIT_BYTES = 450 * 1024 * 1024; // own 500 MB database; stop well before it
export const MAX_TTL_MS = 400 * 24 * 3600 * 1000; // the longest a link may be asked to live (?until=)
const s = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function certsDb(env) {
  if (!env.CERTS) throw new HttpError(503, 'CERTS_NOT_READY', 'Hifadhi ya vyeti bado haijaandaliwa. Wasiliana na SoMAp.', 'CERTS database binding is missing.');
  return env.CERTS;
}

export async function createCert(env, staff, request) {
  assertCanSend(staff, await getSchoolSettings(env.DB, staff.schoolId));
  const db = certsDb(env);
  const q = new URL(request.url).searchParams;
  const batch = s(q.get('batch'), 80);
  const owner = s(q.get('owner'), 80);
  if (!batch) throw new HttpError(400, 'BAD_BATCH', 'Kundi la vyeti halijulikani.', 'batch is required.');
  if (!owner) throw new HttpError(400, 'BAD_OWNER', 'Mwenye cheti hajulikani.', 'owner is required.');
  if (Number(request.headers.get('content-length') || 0) > MAX_PDF_BYTES) throw new HttpError(413, 'PDF_TOO_LARGE', 'Cheti ni kikubwa mno (zaidi ya MB 1.8).', 'PDF larger than 1.8 MB.');
  const pdf = new Uint8Array(await request.arrayBuffer());
  if (pdf.length > MAX_PDF_BYTES) throw new HttpError(413, 'PDF_TOO_LARGE', 'Cheti ni kikubwa mno (zaidi ya MB 1.8).', 'PDF larger than 1.8 MB.');
  if (pdf.length < 5 || String.fromCharCode(pdf[0], pdf[1], pdf[2], pdf[3], pdf[4]) !== '%PDF-') throw new HttpError(400, 'BAD_PDF', 'Faili la cheti si PDF.', 'Body is not a PDF file.');
  const filename = (s(q.get('filename'), 160).replace(/[^A-Za-z0-9._ -]+/g, '_') || 'cheti.pdf');
  const pages = Math.max(1, Math.min(200, Math.floor(Number(q.get('pages')) || 1)));
  const t = Date.now();
  // Optional longer life (Vitambulisho: until 31 January of the card year): never shorter than the usual
  // 60 days, never longer than MAX_TTL_MS.
  const until = Math.floor(Number(q.get('until')) || 0);
  const expiresAt = Math.max(t + TTL_MS, Math.min(until, t + MAX_TTL_MS));
  await db.prepare('DELETE FROM certs WHERE expires_at < ?1').bind(t).run();
  const used = await db.prepare('SELECT COALESCE(SUM(pdf_size), 0) AS bytes FROM certs WHERE NOT (school_id = ?1 AND owner_ref = ?2 AND batch_ref = ?3)').bind(staff.schoolId, owner, batch).first();
  if (Number(used?.bytes || 0) + pdf.length > CERT_STORAGE_LIMIT_BYTES) throw new HttpError(507, 'STORAGE_FULL', 'Hifadhi ya vyeti imejaa kwa sasa. Wasiliana na SoMAp.', 'Certificate storage is full.');
  const row = await db.prepare(
    `INSERT INTO certs (key, school_id, owner_ref, batch_ref, kind, title, pdf, pdf_size, pages, filename, created_by, created_at, updated_at, expires_at, views)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, 0)
     ON CONFLICT(school_id, owner_ref, batch_ref) DO UPDATE SET pdf = excluded.pdf, pdf_size = excluded.pdf_size, pages = excluded.pages, filename = excluded.filename,
       kind = excluded.kind, title = excluded.title, updated_at = excluded.updated_at, expires_at = excluded.expires_at, created_by = excluded.created_by
     RETURNING key`
  ).bind(newKey(), staff.schoolId, owner, batch, s(q.get('kind'), 20) || null, s(q.get('title'), 80) || null, pdf, pdf.length, pages, filename, staff.email, t, expiresAt).first();
  return { ok: true, key: row.key, bytes: pdf.length, expiresAt };
}

export async function listCerts(env, staff, batch) {
  if (!staff.belongs) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa kwa shule hii.', 'Not a member of this school.');
  const db = certsDb(env);
  const b = s(batch, 80);
  const t = Date.now();
  const { results } = b
    ? await db.prepare('SELECT key, owner_ref, batch_ref, kind, title, pdf_size, pages, filename, created_at, updated_at, expires_at, views, last_view_at FROM certs WHERE school_id = ?1 AND batch_ref = ?2 AND expires_at > ?3 ORDER BY owner_ref LIMIT 3000').bind(staff.schoolId, b, t).all()
    : await db.prepare('SELECT batch_ref, COUNT(*) AS n, SUM(pdf_size) AS bytes, SUM(views) AS views, MAX(updated_at) AS updated_at FROM certs WHERE school_id = ?1 AND expires_at > ?2 GROUP BY batch_ref ORDER BY updated_at DESC LIMIT 100').bind(staff.schoolId, t).all();
  return { ok: true, certs: results || [] };
}

/** Public lookup for /r?k=: the cert row (bytes) or null. Counts the view. */
export async function findCertForView(env, key, t) {
  if (!env.CERTS || !KEY_RE.test(key)) return null;
  const row = await env.CERTS.prepare('SELECT pdf, filename, expires_at FROM certs WHERE key = ?1 AND expires_at > ?2').bind(key, t).first();
  if (!row) return null;
  await env.CERTS.prepare('UPDATE certs SET views = views + 1, last_view_at = ?2 WHERE key = ?1').bind(key, t).run();
  return row;
}

export async function cleanupCerts(env, now = Date.now()) {
  if (!env.CERTS) return { certsDeleted: 0 };
  const r = await env.CERTS.prepare('DELETE FROM certs WHERE expires_at < ?1').bind(now).run();
  return { certsDeleted: Number(r?.meta?.changes || 0) };
}

export async function certStorage(env) {
  if (!env.CERTS) return { certs: 0, bytes: 0, limitBytes: CERT_STORAGE_LIMIT_BYTES, notReady: true };
  try {
    const row = await env.CERTS.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(pdf_size), 0) AS bytes FROM certs WHERE expires_at > ?1').bind(Date.now()).first();
    return { certs: Number(row?.n || 0), bytes: Number(row?.bytes || 0), limitBytes: CERT_STORAGE_LIMIT_BYTES };
  } catch (_) {
    return { certs: 0, bytes: 0, limitBytes: CERT_STORAGE_LIMIT_BYTES, notReady: true };
  }
}
