// "Taarifa ya malipo" (statement), "Lipa sasa" (parent payment), receipts, and the payment-reference index.
//
// Figures: every number a parent sees is a SNAPSHOT that finance.html itself produced (js/statement_sync.js
// runs inside finance.html in a logged-in staff browser and uploads it). Parents never touch Firebase; this
// Worker never writes to Firebase. A parent's payment waits in D1 until approvals.html (logged in) turns it
// into the normal Finance / Transport approval (Todashboardhtml/pay_approvals.js).
//
// Public (personal key):
//   GET  /s?k=                statement for the family's children
//   POST /s/pay               { k, studentId, module, amount, paidDate, method, ref, paidBy, payerContact, note, month }
//   POST /s/note              { k, studentId?, text }  (maoni)
//   GET  /rc?k=RECEIPTKEY     one receipt  |  GET /rc?k=STATEMENTKEY&p=PAYMENTID  a receipt from the statement
// Staff:
//   POST /s/links  POST /s/snapshots  GET /s/pending  POST /s/queued  POST /s/decided
//   POST /receipts/assign  POST /refs/reserve  POST /refs/status
import adaCore from '../../shared/ada_core.js';
import adaFees from '../../shared/ada_fees.js';
import fomuCore from '../../shared/fomu_core.js';
import planChoice from '../../shared/plan_choice.js';
import payRef from '../../shared/payment_ref.js';
import smsCore from '../../shared/sms_core.js';
import stCore from '../../shared/statement_core.js';
import { briefOf, markDirty, watchPending } from './amounts.js';
import { SOCRATES_ID } from './auth.js';
import { approvalsAccess, headFinance } from './fomu.js';
import { HttpError, json } from './http.js';
import { sendOneSms } from './one_sms.js';
import { FAIL_WINDOW_MS, KEY_RE, MAX_FAILS_PER_WINDOW, ipHash, newKey } from './reports.js';
import { normalizeRole, sha256Hex } from './util.js';

const PUBLIC_HEADERS = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
const STAFF_ROLES = ['admin', 'accountant', 'head_finance', 'headteacher', 'head_teacher'];
const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const DAY = 24 * 3600 * 1000;
const MAX_FAMILIES_PER_CALL = 250;
const MAX_SNAPSHOTS_PER_CALL = 150;
const PREVIEW_TTL_MS = 2 * 3600 * 1000;
const PAYMENTS_PER_LINK_DAY = 10;
const METHODS = ['Benki (NMB)', 'NMB Wakala', 'Simu (M-Pesa / Tigo / Airtel)'];
export const REJECT_REASONS = ['Ref haionekani benki', 'Kiasi si sahihi', 'Mtoto si sahihi', 'Slip haisomeki', 'Malipo yamerudiwa', 'Nyingine'];
const APPROVALS_LINK = 'somapv2i.com/Todashboardhtml/approvals.html';
// Receipt header details per school (the old Receipt Center's letterhead). Other schools: their Ada/Fomu name.
const RECEIPT_HEAD = {
  [SOCRATES_ID]: { company: 'SOCRATES INVESTMENT LIMITED', tin: '135-547-565', box: 'P.O Box 14256 Arusha' },
};

const nowOf = (env) => Number(env && env.STATEMENT_NOW) || Date.now();
const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const int = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : NaN; };
const smsNameOf = (sid) => (fomuCore.schoolConfig(sid) || {}).smsName || 'Socrates School';
const codeOf = (sid) => (fomuCore.schoolConfig(sid) || {}).code || String(sid || 'SCH').replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase();
// ---- The year a payment belongs to (receipts, statement lists). Never the statement year or today's date.
// 1. The payment's own ledger year, when the snapshot carries it (js/statement_sync.js sends it).
// 2. Older snapshots: a payment found in the snapshot of the year it was paid belongs to that year
//    (e.g. a Feb 2026 payment that also sits in the 2027 snapshot). Otherwise it belongs to the snapshot
//    it is in (e.g. an early 2027 payment made in Nov 2026 sits only in the 2027 snapshot).
const ownYear = (pay) => { const y = Number(pay && pay.year); return Number.isInteger(y) && y > 2000 ? y : 0; };
const paidYear = (pay) => Number(String((pay && pay.date) || '').slice(0, 4)) || 0;
export const payYearOf = (pay) => ownYear(pay) || paidYear(pay);
/** byYear: Map(year -> snapshot) of ONE child. Returns the payment's year, or 0 when it is not in any snapshot. */
export function paymentYear(byYear, pid) {
  const found = [];
  for (const [y, snap] of byYear) { const pay = (snap && snap.payments || []).find((x) => x.id === pid); if (pay) found.push([Number(y), pay]); }
  if (!found.length) return 0;
  for (const [, pay] of found) if (ownYear(pay)) return ownYear(pay);
  const paid = paidYear(found[0][1]);
  if (found.some(([y]) => y === paid)) return paid;
  return Math.min(...found.map(([y]) => y));
}
const MODULE_SW = { transport: 'Usafiri', graduation: 'Mahafali', remedial: 'Remedial' };
export const receiptFor = (module, year) => (MODULE_SW[module] ? `${MODULE_SW[module]} ${year}` : `Ada ya shule ${year}`);
const later = (ctx, p) => { const q = Promise.resolve(p).catch(() => null); if (ctx && ctx.waitUntil) ctx.waitUntil(q); else return q; return undefined; };

function assertSender(staff) {
  if (staff.isHq) return;
  if (staff.schoolId !== SOCRATES_ID || staff.role !== 'admin') throw new HttpError(403, 'STATEMENT_ADMIN_ONLY', 'Taarifa zinatumwa na admin wa shule pekee.', 'Only the school admin may create statement links.');
}
function assertStaff(staff) {
  if (staff.isHq) return;
  if (!staff.belongs || !STAFF_ROLES.includes(normalizeRole(staff.role))) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa.', 'Not allowed.');
}

function schoolView(schoolId, year) {
  const ada = adaFees.forYear(year) || adaFees.forYear(adaFees.latestYear()) || {};
  const sc = ada.school || {};
  const head = RECEIPT_HEAD[schoolId] || {};
  return { name: sc.name || smsNameOf(schoolId), shortName: sc.shortName || '', phones: sc.phones || [], box: head.box || sc.box || '', company: head.company || '', tin: head.tin || '', bank: ada.bank || null };
}

// ------------------------------------------------------------------ links (staff)
function cleanChildren(list) {
  const out = [];
  for (const c of (Array.isArray(list) ? list : []).slice(0, 8)) {
    const studentId = s(c && c.studentId, 64);
    const name = adaCore.firstNameOf(c && c.name);
    if (ID_RE.test(studentId) && name) out.push({ studentId, adm: s(c.adm, 40), name, cls: adaCore.canonClass(c.cls) || s(c.cls, 30) });
  }
  return out;
}
export async function createStatementLinks(env, staff, body) {
  assertSender(staff);
  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) throw new HttpError(400, 'BAD_YEAR', 'Mwaka si sahihi.', 'Bad year.');
  const families = Array.isArray(body.families) ? body.families : [];
  if (families.length < 1 || families.length > MAX_FAMILIES_PER_CALL) throw new HttpError(400, 'BAD_FAMILIES', `Familia 1 hadi ${MAX_FAMILIES_PER_CALL}.`, 'Bad families.');
  const t = Date.now();
  const preview = body.preview === true;
  const expiresAt = preview ? t + PREVIEW_TTL_MS : Date.UTC(year + 1, 0, 31, 20, 59, 59, 999);
  const rows = [];
  const refByHash = new Map();
  for (const f of families) {
    const ref = s(f && f.ref, 80);
    const phone = smsCore.normalizeTzPhone(ref.replace(/^test:/, ''));
    if (phone.status !== 'VALID') throw new HttpError(400, 'BAD_PHONE', `Namba si sahihi: ${ref}`, 'Bad phone.');
    const children = cleanChildren(f.children);
    if (!children.length) throw new HttpError(400, 'NO_CHILDREN', 'Familia haina mtoto.', 'No children.');
    const hash = preview ? 'preview:' + newKey() : (await sha256Hex(`stmt|${staff.schoolId}|${year}|${ref}`)).slice(0, 32);
    refByHash.set(hash, ref);
    rows.push({ key: newKey(), ref: hash, phone: phone.msisdn, children: JSON.stringify(children), test: ref.startsWith('test:') ? 1 : 0 });
  }
  const { results } = await env.DB.prepare(
    `INSERT INTO st_links (key, school_id, year, ref_hash, phone, children, preview, is_test, created_by, created_at, updated_at, expires_at)
     SELECT json_extract(value, '$.key'), ?1, ?2, json_extract(value, '$.ref'), json_extract(value, '$.phone'), json_extract(value, '$.children'), ?3, json_extract(value, '$.test'), ?4, ?5, ?5, ?6
     FROM json_each(?7) WHERE true
     ON CONFLICT(school_id, year, ref_hash) DO UPDATE SET children = excluded.children, phone = excluded.phone, updated_at = excluded.updated_at, expires_at = excluded.expires_at
     RETURNING key, ref_hash`
  ).bind(staff.schoolId, year, preview ? 1 : 0, staff.email, t, expiresAt, JSON.stringify(rows)).all();
  const keys = (results || []).map((r) => ({ ref: refByHash.get(r.ref_hash), key: r.key }));
  if (keys.length !== rows.length) throw new HttpError(500, 'SAVE_FAILED', 'Viungo havikuhifadhiwa vyote.', 'Not every link was stored.');
  return { ok: true, year, preview, expiresAt, keys };
}

// ------------------------------------------------------------------ snapshots (staff: finance.html's own figures)
export async function saveSnapshots(env, staff, body) {
  assertStaff(staff);
  const year = Number(body.year);
  const items = Array.isArray(body.items) ? body.items : [];
  if (!Number.isInteger(year) || items.length > MAX_SNAPSHOTS_PER_CALL) throw new HttpError(400, 'BAD_SNAPSHOTS', 'Ombi si sahihi.', 'Bad snapshot batch.');
  const t = Date.now();
  const stmts = [];
  for (const it of items) {
    const sid = s(it && it.studentId, 64);
    if (!ID_RE.test(sid) || !it.data || typeof it.data !== 'object') continue;
    const full = { ...it.data, madeAt: t };
    const data = JSON.stringify(full);
    if (data.length > 40000) continue;
    // What scheduled sends need, worked out now with the same rule as the parent page: the exact statusOf input, names, class, carry, phones.
    const brief = briefOf(full, t);
    stmts.push(env.DB.prepare(`INSERT INTO st_snapshots (school_id, year, student_id, adm, data, made_at, made_by, brief) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT(school_id, year, student_id) DO UPDATE SET adm = excluded.adm, data = excluded.data, made_at = excluded.made_at, made_by = excluded.made_by, brief = excluded.brief, checked_at = NULL, needs = NULL`)
      .bind(staff.schoolId, year, sid, s(it.adm, 40), data, t, staff.email, brief));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  // A payment edited or deleted by hand in finance.html: the debt carried into the next year may have changed too.
  if (body.edited === true && stmts.length) await markDirty(env.DB, staff.schoolId, items.map((it) => ({ year, studentId: it && it.studentId, why: 'edit' })), t);
  return { ok: true, saved: stmts.length, at: t };
}

/** Staff: the saved snapshots for a year (the office page builds the SMS from exactly these). */
export async function listSnapshots(env, staff, url) {
  assertStaff(staff);
  const year = Number(url.searchParams.get('year'));
  const { results } = await env.DB.prepare('SELECT student_id, adm, data, made_at, needs FROM st_snapshots WHERE school_id = ?1 AND year = ?2').bind(staff.schoolId, year).all();
  return { ok: true, year, items: (results || []).map((r) => ({ studentId: r.student_id, adm: r.adm, madeAt: r.made_at, needs: r.needs || null, data: JSON.parse(r.data) })) };
}

// ------------------------------------------------------------------ public: statement
async function guardedLink(request, env, ctx, key) {
  const db = env.DB;
  const t = Date.now();
  const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  const who = await ipHash(request);
  const [guard, row] = await Promise.all([
    db.prepare('SELECT fails FROM report_guard WHERE ip = ?1 AND window_start = ?2').bind(who, windowStart).first(),
    KEY_RE.test(key) ? db.prepare('SELECT * FROM st_links WHERE key = ?1 AND expires_at > ?2').bind(key, t).first() : Promise.resolve(null),
  ]);
  if (Number(guard?.fails || 0) >= MAX_FAILS_PER_WINDOW) throw new HttpError(429, 'TOO_MANY_TRIES', 'Majaribio mengi mno. Jaribu tena baada ya dakika 10.', 'Too many tries.');
  if (!row) {
    later(ctx, db.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1').bind(who, windowStart).run());
    throw new HttpError(404, 'NOT_FOUND', 'Kiungo hiki hakipatikani au muda wake umekwisha.', 'Unknown or expired key.');
  }
  return row;
}

async function familyView(env, link) {
  const year = Number(link.year);
  const children = JSON.parse(link.children || '[]');
  const ids = JSON.stringify(children.map((c) => c.studentId));
  const [snaps, recs, subs] = await Promise.all([
    env.DB.prepare('SELECT student_id, year, data, made_at FROM st_snapshots WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2))').bind(link.school_id, ids).all(),
    env.DB.prepare('SELECT approval_id, receipt_no, key, student_id FROM receipts WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2))').bind(link.school_id, ids).all(),
    env.DB.prepare("SELECT id, student_id, module, amount, paid_date, ref, status, reason, created_at FROM pay_submissions WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2)) AND created_at > ?3 ORDER BY created_at DESC").bind(link.school_id, ids, Date.now() - 120 * DAY).all(),
  ]);
  const yearsOf = new Map(); // student -> Map(year -> snapshot)
  for (const r of snaps.results || []) { if (!yearsOf.has(r.student_id)) yearsOf.set(r.student_id, new Map()); yearsOf.get(r.student_id).set(Number(r.year), JSON.parse(r.data)); }
  // A statement lists only its own year's payments. Last year's payments show only under "Deni la <year>"
  // (when the child carries that debt), each with that year's receipt.
  const snapOf = new Map();
  for (const [sid, byYear] of yearsOf) {
    const snap = byYear.get(year);
    if (!snap) continue;
    const mine = (pays, y) => (pays || []).filter((p) => paymentYear(byYear, p.id) === y).map((p) => ({ ...p, year: y }));
    const out = { ...snap, payments: mine(snap.payments, year) };
    const from = Number(snap.carry && snap.carry.fromYear);
    if (from && byYear.get(from)) out.carryPayments = mine(byYear.get(from).payments, from);
    snapOf.set(sid, out);
  }
  return {
    ok: true, year, schoolId: link.school_id, preview: Number(link.preview) === 1, school: schoolView(link.school_id, year), methods: METHODS,
    children: children.map((c) => ({
      ...c,
      snapshot: snapOf.get(c.studentId) || null,
      receipts: Object.fromEntries((recs.results || []).filter((r) => r.student_id === c.studentId).map((r) => [r.approval_id, { no: r.receipt_no, key: r.key }])),
      submissions: (subs.results || []).filter((r) => r.student_id === c.studentId).map((r) => ({ id: r.id, module: r.module, amount: r.amount, paidDate: r.paid_date, ref: r.ref, status: r.status, reason: r.reason, at: r.created_at })),
    })),
  };
}

export async function getStatement(request, env, ctx) {
  const key = s(new URL(request.url).searchParams.get('k'), 20);
  const link = await guardedLink(request, env, ctx, key);
  const view = await familyView(env, link);
  if (!view.preview) later(ctx, env.DB.prepare('UPDATE st_links SET views = views + 1, last_view_at = ?2 WHERE key = ?1').bind(key, Date.now()).run());
  return json(view, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ the reference index
const sameChild = (row, key, adm) => [row.student_key, row.student_adm].filter(Boolean).some((v) => v === key || (adm && v === adm));

async function parentPhoneOf(fb, schoolId, studentKey) {
  const paths = schoolId === SOCRATES_ID ? [`students/${studentKey}`, `schools/${SOCRATES_ID}/students/${studentKey}`] : [`schools/${schoolId}/students/${studentKey}`];
  for (const p of paths) {
    const st = await fb.get(p).catch(() => null);
    if (st && typeof st === 'object') {
      const raw = st.primaryParentContact || st.parentPhone || st.guardianPhone || st.contact || '';
      const ph = smsCore.normalizeTzPhone(String(raw).split(/[,;/]/)[0]);
      return ph.status === 'VALID' ? ph.msisdn : '';
    }
  }
  return '';
}

/**
 * Is this reference free for this child? Refused: not a real reference (payment_ref.js), already used for the
 * same child (pending or approved), or used for another child who is not a sibling (same parent phone).
 * opts: { schoolId, ref, studentKey, studentAdm, siblings: Set of keys/adms on the same parent phone,
 *         phoneOf: (studentKey) => msisdn (staff check) }
 */
export async function checkRef(env, opts) {
  const c = payRef.check(opts.ref);
  if (!c.ok) return { ok: false, code: 'BAD_REF', ref: c.ref, message: c.message };
  const { results } = await env.DB.prepare("SELECT * FROM pay_refs WHERE school_id = ?1 AND ref = ?2 AND status IN ('pending', 'approved')").bind(opts.schoolId, c.ref).all();
  let myPhone = null;
  for (const row of results || []) {
    if (sameChild(row, opts.studentKey, opts.studentAdm)) return { ok: false, code: 'USED_SAME_CHILD', ref: c.ref, message: 'Namba hii ya kumbukumbu imeshatumika kwa mtoto huyu.' };
    if (opts.siblings && (opts.siblings.has(row.student_key) || opts.siblings.has(row.student_adm))) continue;
    if (opts.phoneOf && row.student_key) {
      if (myPhone === null) myPhone = await opts.phoneOf(opts.studentKey);
      const other = await opts.phoneOf(row.student_key);
      if (myPhone && other && myPhone === other) continue;
    }
    return { ok: false, code: 'USED', ref: c.ref, message: 'Namba hii ya kumbukumbu imeshatumika.' };
  }
  return { ok: true, ref: c.ref };
}

async function putRef(env, row) {
  await env.DB.prepare(`INSERT INTO pay_refs (school_id, ref, source_id, module, student_key, student_adm, amount, year, status, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
    ON CONFLICT(school_id, ref, source_id) DO UPDATE SET status = excluded.status, amount = excluded.amount, module = excluded.module, updated_at = excluded.updated_at`)
    .bind(row.schoolId, row.ref, row.sourceId, row.module || null, row.studentKey || null, row.studentAdm || null, int(row.amount) || 0, Number(row.year) || null, row.status, row.source || null, Date.now()).run();
}

/** Staff (finance.html, transportpayments.html): check and reserve a reference before saving a payment. */
export async function reserveRef(env, staff, body, fb) {
  assertStaff(staff);
  const studentKey = s(body.studentKey, 64);
  if (!ID_RE.test(studentKey)) throw new HttpError(400, 'BAD_STUDENT', 'Mwanafunzi si sahihi.', 'Bad student.');
  const phoneCache = new Map();
  const phoneOf = async (k) => { if (!phoneCache.has(k)) phoneCache.set(k, await parentPhoneOf(fb, staff.schoolId, k)); return phoneCache.get(k); };
  const r = await checkRef(env, { schoolId: staff.schoolId, ref: body.ref, studentKey, studentAdm: s(body.studentAdm, 40), phoneOf });
  if (!r.ok) return { ok: false, code: r.code, message: r.message };
  const reservation = 'staff:' + crypto.randomUUID();
  await putRef(env, { schoolId: staff.schoolId, ref: r.ref, sourceId: reservation, module: s(body.module, 20) || 'finance', studentKey, studentAdm: s(body.studentAdm, 40), amount: body.amount, year: body.year, status: 'pending', source: 'staff' });
  return { ok: true, ref: r.ref, reservation };
}

/** Staff (approvals.html): an approval was decided or created; keep the index in step. */
export async function refStatus(env, staff, body) {
  assertStaff(staff);
  const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
  let n = 0;
  for (const it of items) {
    const c = payRef.check(it.ref);
    const approvalId = s(it.approvalId, 64);
    const status = ['pending', 'approved', 'rejected'].includes(it.status) ? it.status : '';
    // A decided fee payment: the amounts job brings this child's copy up to date (amounts.js).
    if (status && status !== 'pending' && it.module === 'finance') await markDirty(env.DB, staff.schoolId, [{ year: it.year, studentId: it.studentKey }], Date.now()).catch(() => 0);
    if (!c.ok || !ID_RE.test(approvalId) || !status) continue;
    await putRef(env, { schoolId: staff.schoolId, ref: c.ref, sourceId: approvalId, module: s(it.module, 20), studentKey: s(it.studentKey, 64), studentAdm: s(it.studentAdm, 40), amount: it.amount, year: it.year, status, source: 'approvals' });
    // The reservation made when the payment was typed is replaced by the decided approval.
    const sk = s(it.studentKey, 64); const sa = s(it.studentAdm, 40);
    await env.DB.prepare("DELETE FROM pay_refs WHERE school_id = ?1 AND ref = ?2 AND source IN ('staff', 'parent') AND status = 'pending' AND (student_key = ?3 OR student_key = ?4 OR student_adm = ?3 OR student_adm = ?4)")
      .bind(staff.schoolId, c.ref, sk || '-', sa || '-').run();
    n++;
  }
  return { ok: true, updated: n };
}

/**
 * Staff (approvals.html): for each waiting payment, who else used its reference (fees, transport, graduation;
 * approved and pending). Never counts the approval itself or the reservation typed for the same child.
 * items: [{ approvalId, ref, studentKey, studentAdm }]  ->  results: [{ approvalId, ref, sameChildApproved: [...],
 * others: [{ studentKey, studentAdm, status, module, approvalId, amount, sameParent }] }]
 */
export async function auditRefs(env, staff, body, fb) {
  assertStaff(staff);
  const items = Array.isArray(body.items) ? body.items.slice(0, 300) : [];
  const briefs = new Map();
  const briefOf = async (k) => {
    if (!k || !ID_RE.test(k)) return { phone: '', name: '' };
    if (!briefs.has(k)) {
      const paths = staff.schoolId === SOCRATES_ID ? [`students/${k}`, `schools/${SOCRATES_ID}/students/${k}`] : [`schools/${staff.schoolId}/students/${k}`];
      let b = { phone: '', name: '' };
      for (const p of paths) {
        const st = await fb.get(p).catch(() => null);
        if (!st || typeof st !== 'object') continue;
        const ph = smsCore.normalizeTzPhone(String(st.primaryParentContact || st.parentPhone || st.guardianPhone || st.contact || '').split(/[,;/]/)[0]);
        b = { phone: ph.status === 'VALID' ? ph.msisdn : '', name: [st.firstName, st.middleName, st.lastName].filter(Boolean).join(' ') || st.name || st.fullName || '' };
        break;
      }
      briefs.set(k, b);
    }
    return briefs.get(k);
  };
  const refs = new Map();
  for (const it of items) { const c = payRef.check(it && it.ref); if (c.ok) refs.set(c.ref, null); }
  const keys = [...refs.keys()];
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT * FROM pay_refs WHERE school_id = ?1 AND status IN ('pending', 'approved') AND ref IN (SELECT value FROM json_each(?2))`).bind(staff.schoolId, JSON.stringify(part)).all();
    for (const r of results || []) { if (!refs.get(r.ref)) refs.set(r.ref, []); refs.get(r.ref).push(r); }
  }
  const out = [];
  for (const it of items) {
    const c = payRef.check(it && it.ref);
    if (!c.ok) continue;
    const approvalId = s(it.approvalId, 64); const key = s(it.studentKey, 64); const adm = s(it.studentAdm, 40);
    const res = { approvalId, ref: c.ref, sameChildApproved: [], others: [] };
    for (const row of refs.get(c.ref) || []) {
      if (row.source_id === approvalId) continue;
      const mine = sameChild(row, key, adm);
      if (mine) {
        // The reservation made when this payment was typed, or another waiting copy (approvals.html keeps the oldest).
        if (row.status === 'approved') res.sameChildApproved.push({ approvalId: row.source_id, amount: row.amount, module: row.module, year: row.year });
        continue;
      }
      if (row.source === 'staff' || row.source === 'parent') continue; // a typing reservation, not a payment yet
      const a = (await briefOf(key)).phone; const other = await briefOf(row.student_key);
      res.others.push({ studentKey: row.student_key, studentAdm: row.student_adm, name: s(other.name, 120), status: row.status, module: row.module, approvalId: row.source_id, amount: row.amount, year: row.year, sameParent: Boolean(a && other.phone && a === other.phone) });
    }
    out.push(res);
  }
  return { ok: true, results: out };
}

/** Cron: every reference waiting in approvalsPending (all modules) is in the index within 10 minutes. */
export async function syncPendingRefs(env, fb) {
  // The schools, one index step each (a plain DISTINCT read the whole table every 10 minutes).
  const { results: schools } = await env.DB.prepare(`WITH RECURSIVE s(school_id) AS (SELECT MIN(school_id) FROM pay_refs
      UNION ALL SELECT (SELECT MIN(school_id) FROM pay_refs WHERE school_id > s.school_id) FROM s WHERE s.school_id IS NOT NULL)
    SELECT school_id FROM s WHERE school_id IS NOT NULL LIMIT 50`).all().catch(() => ({ results: [] }));
  const out = [];
  for (const { school_id: sid } of schools || []) {
    const paths = sid === SOCRATES_ID ? ['approvalsPending', `schools/${SOCRATES_ID}/approvalsPending`] : [`schools/${sid}/approvalsPending`];
    let n = 0; const trees = [];
    for (const p of paths) {
      const tree = await fb.get(p).catch(() => undefined); trees.push(tree);
      const visit = (id, r) => {
        if (!r || typeof r !== 'object' || String(r.status || '').toLowerCase() !== 'pending') return null;
        const pay = (r.modulePayload && r.modulePayload.payment) || {};
        const c = payRef.check(r.paymentReferenceCode || pay.referenceCode || pay.reference || pay.ref);
        if (!c.ok) return null;
        return putRef(env, { schoolId: sid, ref: c.ref, sourceId: id, module: s(r.sourceModule, 20), studentKey: s((r.modulePayload && r.modulePayload.studentKey) || r.studentId, 64), studentAdm: s(r.studentAdm || (r.modulePayload && r.modulePayload.admission), 40), amount: r.amountPaidNow || pay.amount, year: r.forYear || r.academicYear, status: 'pending', source: 'pending' }).then(() => { n++; });
      };
      const jobs = [];
      for (const [k, v] of Object.entries(tree && typeof tree === 'object' ? tree : {})) {
        if (/^\d{4}$/.test(k) && v && typeof v === 'object' && !v.sourceModule) { for (const [id, r] of Object.entries(v)) jobs.push(visit(id, r)); } else jobs.push(visit(k, v));
      }
      await Promise.all(jobs.filter(Boolean));
    }
    await watchPending(env.DB, sid, trees, Date.now()).catch((err) => console.log('amounts watch error', String((err && err.message) || err)));
    // Reservations typed more than 30 minutes ago that never reached approvalsPending were never saved.
    await env.DB.prepare("DELETE FROM pay_refs WHERE school_id = ?1 AND source = 'staff' AND status = 'pending' AND updated_at < ?2").bind(sid, Date.now() - 30 * 60 * 1000).run();
    out.push({ school: sid, pending: n });
  }
  return out;
}

// ------------------------------------------------------------------ public: Lipa sasa
/** The school's fee-year switch day (Finance setting settings/feeYearSwitch, e.g. { month: 12, day: 1 }). */
const switchCaches = new WeakMap();
export async function feeYearSwitch(env, fb, schoolId) {
  const ck = (env.DB && env.DB.__raw) || env.DB || env; // one cache per database (each request has its own env object)
  if (!switchCaches.has(ck)) switchCaches.set(ck, new Map());
  const switchCache = switchCaches.get(ck);
  const hit = switchCache.get(schoolId);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.v;
  const path = schoolId === SOCRATES_ID ? 'settings/feeYearSwitch' : `schools/${schoolId}/settings/feeYearSwitch`;
  const v = fb ? await fb.get(path).catch(() => null) : null;
  const sw = stCore.parseSwitch(v);
  switchCache.set(schoolId, { at: Date.now(), v: sw });
  return sw;
}
/** The year of a bus month: the one whose month is nearest to now (December paid in January = last year). */
export function transportYear(now, month) {
  const y = new Date(now + 3 * 3600 * 1000).getUTCFullYear();
  let best = y; let gap = Infinity;
  for (const c of [y - 1, y, y + 1]) { const g = Math.abs(Date.UTC(c, month - 1, 15) - now); if (g < gap) { gap = g; best = c; } }
  return best;
}

export async function submitPayment(request, env, ctx, fb, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key);
  if (Number(link.preview) === 1) throw new HttpError(409, 'PREVIEW', 'Hiki ni kiungo cha hakikisho: malipo hayahifadhiwi.', 'Preview link.');
  const now = nowOf(env);
  const children = JSON.parse(link.children || '[]');
  const child = children.find((c) => c.studentId === s(body.studentId, 64));
  if (!child) throw new HttpError(404, 'NO_CHILD', 'Mtoto huyu hayupo kwenye kiungo hiki.', 'Child not on link.');
  const linkYear = Number(link.year);
  const snap = await env.DB.prepare('SELECT data FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(link.school_id, linkYear, child.studentId).first();
  const snapshot = snap ? JSON.parse(snap.data) : {};
  const module = body.module === 'transport' ? 'transport' : 'fees';
  if (module === 'transport' && !(snapshot.transport && snapshot.transport.uses)) throw new HttpError(400, 'NO_TRANSPORT', 'Mtoto huyu hayumo kwenye usafiri.', 'Not on transport.');
  const amount = int(body.amount);
  if (!(amount >= 500 && amount <= 50000000)) throw new HttpError(400, 'BAD_AMOUNT', 'Andika kiasi sahihi ulicholipa.', 'Bad amount.');
  const paidDate = s(body.paidDate, 10);
  const pd = Date.parse(paidDate + 'T12:00:00+03:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || !Number.isFinite(pd) || pd > now + DAY || pd < now - 400 * DAY) throw new HttpError(400, 'BAD_DATE', 'Tarehe ya malipo si sahihi.', 'Bad date.');
  const method = METHODS.includes(body.method) ? body.method : '';
  if (!method) throw new HttpError(400, 'BAD_METHOD', 'Chagua njia ya malipo.', 'Bad method.');
  const paidBy = s(body.paidBy, 80);
  if (paidBy.length < 3) throw new HttpError(400, 'BAD_PAYER', 'Andika jina la aliyelipa.', 'Payer name required.');
  const payer = smsCore.normalizeTzPhone(s(body.payerContact, 30));
  if (payer.status !== 'VALID') throw new HttpError(400, 'BAD_CONTACT', 'Andika namba sahihi ya simu ya aliyelipa.', 'Bad contact.');
  const month = module === 'transport' ? int(body.month) : null;
  if (module === 'transport' && !(month >= 1 && month <= 12)) throw new HttpError(400, 'BAD_MONTH', 'Chagua mwezi wa usafiri.', 'Bad month.');
  const today = new Date(now + 3 * 3600 * 1000).toISOString().slice(0, 10);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM pay_submissions WHERE link_key = ?1 AND created_at > ?2').bind(key, now - DAY).first();
  if (Number(cnt?.n || 0) >= PAYMENTS_PER_LINK_DAY) throw new HttpError(429, 'TOO_MANY', 'Umetuma malipo mengi leo. Wasiliana na shule.', 'Too many today.');
  // The instant check: same child + same ref (pending or approved) is refused; another child only if a sibling on this link.
  const siblings = new Set(children.flatMap((c) => [c.studentId, c.adm]).filter(Boolean));
  const check = await checkRef(env, { schoolId: link.school_id, ref: body.ref, studentKey: child.studentId, studentAdm: child.adm, siblings });
  if (!check.ok) throw new HttpError(409, check.code, check.message, check.code);
  // Year rule (all schools): school fees from the switch day (default 1 December) go to the next fee year;
  // a bus month stays in the year of that month (December 2026 bus = 2026, even on a 2027 link).
  const year = module === 'fees' ? Math.max(linkYear, stCore.feeYearFor(now, await feeYearSwitch(env, fb, link.school_id))) : transportYear(now, month);
  const id = 'p' + newKey();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO pay_submissions (id, school_id, year, link_key, student_id, adm, name, cls, module, amount, paid_date, method, ref, paid_by, payer_contact, note, transport_month, status, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, 'submitted', ?18, ?18)`)
      .bind(id, link.school_id, year, key, child.studentId, child.adm || null, child.name, child.cls, module, amount, paidDate, method, check.ref, paidBy, payer.msisdn, s(body.note, 300) || null, month, now),
    env.DB.prepare(`INSERT INTO pay_refs (school_id, ref, source_id, module, student_key, student_adm, amount, year, status, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 'parent', ?9)`)
      .bind(link.school_id, check.ref, 'sub:' + id, module === 'fees' ? 'finance' : 'transport', child.studentId, child.adm || null, amount, year, now),
  ]);
  later(ctx, Number(link.is_test) ? testAlert(env, link, now, today) : markPayAlert(env, fb, link.school_id, now));
  return json({ ok: true, id, ...(await familyView(env, link)) }, 200, PUBLIC_HEADERS);
}

export async function noteStatement(request, env, ctx, fb, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key);
  if (Number(link.preview) === 1) throw new HttpError(409, 'PREVIEW', 'Hiki ni kiungo cha hakikisho.', 'Preview link.');
  const text = s(body.text, 600);
  if (text.length < 3) throw new HttpError(400, 'EMPTY', 'Andika maoni yako kwanza.', 'Empty note.');
  const now = nowOf(env);
  const children = JSON.parse(link.children || '[]');
  const child = children.find((c) => c.studentId === s(body.studentId, 64)) || null;
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM plan_notes WHERE link_key = ?1 AND created_at > ?2').bind(key, now - DAY).first();
  if (Number(cnt?.n || 0) >= 6) throw new HttpError(429, 'TOO_MANY_NOTES', 'Umetuma maoni mengi leo. Mkuu wa Fedha atakupigia simu.', 'Too many notes.');
  await env.DB.prepare('INSERT INTO plan_notes (school_id, year, link_key, student_id, name, cls, text, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(link.school_id, Number(link.year), key, child ? child.studentId : null, child ? child.name : children.map((c) => c.name).join(', '), child ? child.cls : null, 'Taarifa ya malipo: ' + text, now).run();
  later(ctx, Number(link.is_test) ? testAlert(env, link, now, 'note') : markPayAlert(env, fb, link.school_id, now));
  return json({ ok: true }, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ staff: approvals hand-over
export async function pendingSubmissions(env, staff, url) {
  assertStaff(staff);
  const { results } = await env.DB.prepare("SELECT * FROM pay_submissions WHERE school_id = ?1 AND status IN ('submitted', 'queued') ORDER BY created_at").bind(staff.schoolId).all();
  return { ok: true, items: results || [], reasons: REJECT_REASONS };
}
export async function submissionsQueued(env, staff, body) {
  assertStaff(staff);
  const stmts = (Array.isArray(body.items) ? body.items.slice(0, 200) : []).filter((it) => /^p[A-Za-z0-9]{14}$/.test(String(it.id)) && ID_RE.test(String(it.approvalId)))
    .map((it) => env.DB.prepare("UPDATE pay_submissions SET status = 'queued', approval_id = ?3, updated_at = ?4 WHERE school_id = ?1 AND id = ?2 AND status IN ('submitted', 'queued')").bind(staff.schoolId, it.id, it.approvalId, Date.now()));
  if (stmts.length) await env.DB.batch(stmts);
  return { ok: true, updated: stmts.length };
}

/** A receipt number for an approved payment (any payment approved in approvals.html). Idempotent per approval. */
export async function assignReceipt(env, staff, body) {
  assertStaff(staff);
  const approvalId = s(body.approvalId, 64);
  const year = Number(body.year);
  if (!ID_RE.test(approvalId) || !Number.isInteger(year)) throw new HttpError(400, 'BAD_RECEIPT', 'Ombi si sahihi.', 'Bad receipt request.');
  const have = await env.DB.prepare('SELECT receipt_no, key FROM receipts WHERE school_id = ?1 AND approval_id = ?2').bind(staff.schoolId, approvalId).first();
  if (have) return { ok: true, receiptNo: have.receipt_no, key: have.key };
  await env.DB.prepare('INSERT INTO receipt_seq (school_id, year, last) VALUES (?1, ?2, 0) ON CONFLICT(school_id, year) DO NOTHING').bind(staff.schoolId, year).run();
  const seq = await env.DB.prepare('UPDATE receipt_seq SET last = last + 1 WHERE school_id = ?1 AND year = ?2 RETURNING last').bind(staff.schoolId, year).first();
  const receiptNo = `${codeOf(staff.schoolId)}-${year}-${String(seq.last).padStart(6, '0')}`;
  const key = newKey();
  await env.DB.prepare(`INSERT INTO receipts (approval_id, school_id, year, receipt_no, key, student_id, adm, name, cls, module, amount, ref, method, paid_date, paid_by, approved_at, approved_by, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18) ON CONFLICT(school_id, approval_id) DO NOTHING`)
    .bind(approvalId, staff.schoolId, year, receiptNo, key, s(body.studentId, 64), s(body.adm, 40), s(body.name, 120), s(body.cls, 40), s(body.module, 20), int(body.amount) || 0,
      s(body.ref, 60), s(body.method, 40), s(body.paidDate, 20), s(body.paidBy, 80), int(body.approvedAt) || Date.now(), s(body.approvedBy, 120), Date.now()).run();
  const row = await env.DB.prepare('SELECT receipt_no, key FROM receipts WHERE school_id = ?1 AND approval_id = ?2').bind(staff.schoolId, approvalId).first();
  return { ok: true, receiptNo: row.receipt_no, key: row.key };
}

/** The Head of Finance decided a parent's payment: the parent is told at once. */
export async function submissionDecided(env, staff, body, ctx) {
  assertStaff(staff);
  const approvalId = s(body.approvalId, 64);
  const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
  if (!decision || !ID_RE.test(approvalId)) throw new HttpError(400, 'BAD_DECISION', 'Uamuzi si sahihi.', 'Bad decision.');
  const sub = await env.DB.prepare('SELECT * FROM pay_submissions WHERE school_id = ?1 AND approval_id = ?2').bind(staff.schoolId, approvalId).first();
  if (!sub) return { ok: true, skipped: 'NOT_A_PARENT_PAYMENT' };
  if (sub.status === decision) return { ok: true, skipped: 'ALREADY' };
  const reason = decision === 'rejected' ? s(body.reason, 80) || 'Nyingine' : null;
  const t = Date.now();
  await env.DB.prepare('UPDATE pay_submissions SET status = ?3, reason = ?4, decided_at = ?5, updated_at = ?5, receipt_no = COALESCE(?6, receipt_no) WHERE school_id = ?1 AND id = ?2')
    .bind(staff.schoolId, sub.id, decision, reason, t, s(body.receiptNo, 40) || null).run();
  await env.DB.prepare("UPDATE pay_refs SET status = ?3, source_id = ?4, updated_at = ?5 WHERE school_id = ?1 AND source_id = ?2").bind(staff.schoolId, 'sub:' + sub.id, decision, approvalId, t).run().catch(async () => {
    await env.DB.prepare('DELETE FROM pay_refs WHERE school_id = ?1 AND source_id = ?2').bind(staff.schoolId, 'sub:' + sub.id).run();
  });
  const link = await env.DB.prepare('SELECT key, phone FROM st_links WHERE key = ?1').bind(sub.link_key).first();
  if (!link || !link.phone) return { ok: true, status: decision, sms: { status: 'NO_PHONE' } };
  const S = smsNameOf(staff.schoolId);
  const what = sub.module === 'transport' ? 'usafiri' : 'ada';
  let variants;
  if (decision === 'approved') {
    const rk = s(body.receiptKey, 20);
    const linkTo = KEY_RE.test(rk) ? `somapv2i.com/rc/?k=${rk}` : `somapv2i.com/s/?k=${link.key}`;
    variants = [`${S}: Hongera, malipo yako ya ${what} ${stCore.fmt(sub.amount)} ya ${sub.name} yameidhinishwa. Risiti/maoni: ${linkTo}`,
      `${S}: Hongera, malipo ya ${stCore.fmt(sub.amount)} ya ${sub.name} yameidhinishwa. Risiti/maoni: ${linkTo}`];
  } else {
    variants = [`${S}: Malipo ya ${what} ${stCore.fmt(sub.amount)} ya ${sub.name} hayakuidhinishwa: ${reason}. Maoni: somapv2i.com/s/?k=${link.key}`,
      `${S}: Malipo ya ${stCore.fmt(sub.amount)} ya ${sub.name} hayakuidhinishwa: ${reason.slice(0, 30)}. somapv2i.com/s/?k=${link.key}`];
  }
  const text = variants.find((v) => smsCore.countSmsParts(v).parts === 1) || variants[1];
  const send = sendOneSms(env, { schoolId: staff.schoolId, msisdn: link.phone, text, ref: `malipo:${sub.id}`, seed: `somap-malipo:${staff.schoolId}:${sub.id}:${decision}`, actor: 'auto:malipo', purpose: 'fee_reminder', name: `Malipo ya mzazi • ${decision === 'approved' ? 'yameidhinishwa' : 'hayakuidhinishwa'}`, refPrefix: 'malipo', perPhoneDay: 10 })
    .then((r) => env.DB.prepare('UPDATE pay_submissions SET sms_status = ?2 WHERE id = ?1').bind(sub.id, String(r.held || r.status || 'unknown')).run().then(() => r));
  const r = ctx && ctx.waitUntil ? (ctx.waitUntil(send.catch(() => null)), { queued: true }) : await send;
  return { ok: true, status: decision, sms: r };
}

// ------------------------------------------------------------------ public: receipts
export async function getReceipt(request, env, ctx) {
  const url = new URL(request.url);
  const key = s(url.searchParams.get('k'), 20);
  const p = s(url.searchParams.get('p'), 64);
  let rec = null; let schoolId = ''; let year = 0; let studentId = ''; let stKey = ''; let numbered = null;
  if (!p) {
    const t = Date.now();
    const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
    const who = await ipHash(request);
    const row = KEY_RE.test(key) ? await env.DB.prepare('SELECT * FROM receipts WHERE key = ?1').bind(key).first() : null;
    if (!row) {
      later(ctx, env.DB.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1').bind(who, windowStart).run());
      throw new HttpError(404, 'NOT_FOUND', 'Risiti haipatikani.', 'Unknown receipt.');
    }
    schoolId = row.school_id; year = Number(row.year); studentId = row.student_id; numbered = row;
    rec = { no: row.receipt_no, paymentId: row.approval_id, name: row.name, adm: row.adm, cls: row.cls, module: row.module, amount: row.amount, ref: row.ref, method: row.method, paidDate: row.paid_date, paidBy: row.paid_by, approvedAt: row.approved_at, approvedBy: row.approved_by };
  } else {
    const link = await guardedLink(request, env, ctx, key);
    schoolId = link.school_id; year = Number(link.year); stKey = link.key;
    const ids = JSON.parse(link.children || '[]').map((c) => c.studentId);
    const { results } = await env.DB.prepare('SELECT student_id, year, data FROM st_snapshots WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2))').bind(schoolId, JSON.stringify(ids)).all();
    const kids = new Map();
    for (const r of results || []) { if (!kids.has(r.student_id)) kids.set(r.student_id, new Map()); kids.get(r.student_id).set(Number(r.year), JSON.parse(r.data)); }
    for (const [sid, byYear] of kids) {
      const py = paymentYear(byYear, p);
      if (!py) continue;
      // The receipt takes the PAYMENT's year: that year's snapshot gives the class and the summary.
      const snap = byYear.get(py);
      const pay = snap && (snap.payments || []).find((x) => x.id === p);
      if (!pay) throw new HttpError(409, 'RECEIPT_FIXING', 'Risiti hii inarekebishwa. Itapatikana hivi karibuni.', 'Receipt is being corrected.');
      studentId = sid; year = py;
      const num = await env.DB.prepare('SELECT receipt_no FROM receipts WHERE school_id = ?1 AND approval_id = ?2').bind(schoolId, p).first();
      rec = { no: num ? num.receipt_no : 'R-' + p.slice(-8).toUpperCase(), paymentId: p, name: snap.name, adm: snap.adm, cls: snap.cls, module: pay.module || 'finance', amount: pay.amount, ref: pay.ref, method: pay.method, paidDate: pay.date, paidBy: pay.paidBy, approvedAt: pay.approvedAt, approvedBy: pay.approvedBy };
      break;
    }
    if (!rec) throw new HttpError(404, 'NOT_FOUND', 'Risiti haipatikani.', 'Unknown payment.');
  }
  // A numbered receipt keeps its number; its year, class and summary follow the payment's own year too.
  const allRows = studentId ? (await env.DB.prepare('SELECT year, data FROM st_snapshots WHERE school_id = ?1 AND student_id = ?2').bind(schoolId, studentId).all()).results || [] : [];
  const byYear = new Map(allRows.map((r) => [Number(r.year), JSON.parse(r.data)]));
  if (numbered) {
    const py = paymentYear(byYear, numbered.approval_id);
    if (py && py !== year) year = py;
    const own = byYear.get(year);
    if (own && own.cls) rec.cls = own.cls;
  }
  let snap = byYear.get(year) || null;
  // "Umelipa" must include this payment: a summary that does not list it yet is not shown.
  if (snap && !numbered && !(snap.payments || []).some((x) => x.id === rec.paymentId)) snap = null;
  // Maoni from the receipt go through the family's statement page (same Head of Finance inbox).
  if (!stKey && studentId) {
    const l = await env.DB.prepare("SELECT st_links.key AS key FROM st_links, json_each(st_links.children) j WHERE st_links.school_id = ?1 AND st_links.year = ?2 AND st_links.preview = 0 AND json_extract(j.value, '$.studentId') = ?3 ORDER BY st_links.updated_at DESC LIMIT 1").bind(schoolId, year, studentId).first().catch(() => null);
    if (l && l.key) stKey = l.key;
  }
  return json({ ok: true, year, forText: receiptFor(rec.module, year), stKey: stKey || null, studentId: studentId || null, school: schoolView(schoolId, year), receipt: { ...rec, words: stCore.wordsEn(rec.amount), wordsSw: stCore.wordsSw(rec.amount) },
    summary: snap ? { fee: snap.fee, paid: snap.paid, balance: snap.balance, carry: snap.carry || null, plan: snap.plan, madeAt: snap.madeAt, name: snap.fullName || snap.name } : null }, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ Head of Finance alerts (parent payments)
async function markPayAlert(env, fb, schoolId, now) {
  await env.DB.prepare(`INSERT INTO pay_fin_alerts (school_id, pending, pending_at, sent_today, updated_at) VALUES (?1, 1, ?2, 0, ?2)
    ON CONFLICT(school_id) DO UPDATE SET pending = 1, pending_at = COALESCE(pending_at, ?2), updated_at = ?2`).bind(schoolId, now).run();
  return flushPayAlert(env, fb, schoolId, now);
}
export async function flushPayAlert(env, fb, schoolId, now = nowOf(env)) {
  const d = env.DB;
  const st = await d.prepare('SELECT * FROM pay_fin_alerts WHERE school_id = ?1').bind(schoolId).first();
  if (!st || !Number(st.pending)) return { status: 'NOTHING' };
  const gate = planChoice.alertGate({ day: st.day, sentToday: st.sent_today, lastSentAt: st.last_sent_at }, now);
  if (!gate.send) return { status: `HELD_${gate.hold}`, until: gate.until };
  const waiting = await d.prepare("SELECT COUNT(*) AS n FROM pay_submissions s JOIN st_links l ON l.key = s.link_key WHERE s.school_id = ?1 AND s.status IN ('submitted', 'queued') AND l.is_test = 0").bind(schoolId).first();
  const n = Number(waiting?.n || 0);
  const clear = () => d.prepare('UPDATE pay_fin_alerts SET pending = 0, pending_at = NULL, updated_at = ?2 WHERE school_id = ?1').bind(schoolId, now).run();
  if (!n) { await clear(); return { status: 'NOTHING_WAITING' }; }
  const [access, people] = await Promise.all([approvalsAccess(fb, schoolId), headFinance(fb, schoolId, now)]);
  if (!access || !people.length) { await clear(); return { status: !access ? 'NO_APPROVALS_ACCESS' : 'NO_HEAD_FINANCE' }; }
  const claim = await d.prepare(`UPDATE pay_fin_alerts SET pending = 0, pending_at = NULL, last_sent_at = ?2, day = ?3, sent_today = ?4, updated_at = ?2
    WHERE school_id = ?1 AND pending = 1 AND COALESCE(last_sent_at, 0) = ?5`).bind(schoolId, now, gate.day, gate.sentToday + 1, Number(st.last_sent_at || 0)).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { status: 'BUSY' };
  const text = `${smsNameOf(schoolId)}: Malipo ya wazazi: ${n} yanasubiri idhini. Fungua: ${APPROVALS_LINK}`;
  let sent = 0;
  for (const p of people) {
    const r = await sendOneSms(env, { schoolId, msisdn: p.phone, text, ref: `malipofin:${schoolId}`, seed: `somap-malipo-fin:${schoolId}:${now}:${p.phone}`, actor: 'auto:malipo-finance', purpose: 'fee_reminder', name: 'Malipo ya wazazi • Mkuu wa Fedha', refPrefix: 'malipofin', perPhoneDay: 8 }).catch(() => ({ held: 'ERROR' }));
    if (r && !r.held && !['REJECTED', 'NOT_ONE_PART', 'PHONE_DAILY_CAP', 'failed'].includes(r.status)) sent++;
  }
  if (!sent) await d.prepare('UPDATE pay_fin_alerts SET pending = 1, pending_at = COALESCE(pending_at, ?2), last_sent_at = ?3, sent_today = MAX(sent_today - 1, 0) WHERE school_id = ?1 AND last_sent_at = ?2').bind(schoolId, now, st.last_sent_at ?? null).run();
  return { status: sent ? 'SENT' : 'NOT_SENT', sent, waiting: n };
}
async function testAlert(env, link, now, what) {
  if (!link.phone) return { status: 'NO_PHONE' };
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM pay_submissions WHERE link_key = ?1 AND status IN ('submitted', 'queued')").bind(link.key).first();
  const text = what === 'note'
    ? `${smsNameOf(link.school_id)}: JARIBIO - Maoni mapya ya mzazi (taarifa ya malipo). Fungua: ${APPROVALS_LINK}`
    : `${smsNameOf(link.school_id)}: JARIBIO - Malipo ya wazazi: ${Number(n?.n || 0)} yanasubiri idhini. Fungua: ${APPROVALS_LINK}`;
  return sendOneSms(env, { schoolId: link.school_id, msisdn: link.phone, text, ref: `malipotest:${link.key}`, seed: `somap-malipo-test:${link.key}:${now}`, actor: 'auto:malipo-test', purpose: 'fee_reminder', name: 'Malipo ya wazazi • JARIBIO (Mkuu wa Fedha)', refPrefix: 'malipotest', perPhoneDay: 20 });
}
export async function runStatement(env, fb, now = nowOf(env)) {
  const { results } = await env.DB.prepare('SELECT school_id FROM pay_fin_alerts WHERE pending = 1 LIMIT 20').all().catch(() => ({ results: [] }));
  const out = [];
  for (const r of results || []) out.push(await flushPayAlert(env, fb, r.school_id, now).catch((err) => ({ status: 'ERROR', message: String(err && err.message || err) })));
  out.push(...await syncPendingRefs(env, fb).catch((err) => [{ status: 'REFS_ERROR', message: String(err && err.message || err) }]));
  return out;
}
export async function cleanupStatement(env, now = Date.now()) {
  const r = await env.DB.prepare('UPDATE st_links SET phone = NULL WHERE expires_at < ?1 AND phone IS NOT NULL').bind(now - DAY).run().catch(() => null);
  const p = await env.DB.prepare('DELETE FROM st_links WHERE preview = 1 AND expires_at < ?1').bind(now).run().catch(() => null);
  return { phonesCleared: Number(r?.meta?.changes || 0), previewsDeleted: Number(p?.meta?.changes || 0) };
}
