// "Chagua jinsi ya kulipa ada": parents choose a payment plan per child by SMS link (somapv2i.com/mp/?k=).
//
//  POST /plan/links   staff (Socrates admin / HQ): { schoolId, year, preview?, families:[{ ref, children:[{ studentId, name, cls }] }] }
//                      ref = the parent's phone. One link per phone and year (the same phone keeps its key).
//  GET  /plan?k=       public: the family's children, the plans each may take (Finance figures, Ada fallback) and
//                      what was chosen.
//  POST /plan/choose   public: { k, studentId, choice } — stored in D1 only. Nothing is written to Firebase here.
//  POST /plan/note     public: { k, studentId?, text } — "maoni / ombi maalum" for the Head of Finance (text only).
//  GET  /plan/admin    staff: every child on a link, its choice, notes (for approvals.html and the office list).
//  POST /plan/queued   staff: approvals.html wrote (or removed) the approval for a choice: { items:[{ studentId, version, approvalId }] }
//  POST /plan/decided  staff: { studentId, approvalId, decision } after the Head of Finance approved or rejected it.
//                      Approved: the parent gets "Mpango wako umethibitishwa".
// The Head of Finance alert (choices waiting, new maoni) is batched: first one at once (or 06:00), then at
// most every 4 hours, never 21:00-06:00 (shared/plan_choice.js alertGate). Her phone comes from the worker
// record with role head_finance (fomu.js headFinance: normalized, invalid numbers dropped).
import adaCore from '../../shared/ada_core.js';
import adaFees from '../../shared/ada_fees.js';
import adaFinance from '../../shared/ada_finance.js';
import planChoice from '../../shared/plan_choice.js';
import smsCore from '../../shared/sms_core.js';
import fomuCore from '../../shared/fomu_core.js';
import { SOCRATES_ID } from './auth.js';
import { financeFees } from './finance_fees.js';
import { approvalsAccess, headFinance } from './fomu.js';
import { HttpError, json } from './http.js';
import { sendOneSms } from './one_sms.js';
import { FAIL_WINDOW_MS, KEY_RE, MAX_FAILS_PER_WINDOW, ipHash, newKey } from './reports.js';
import { normalizeRole, sha256Hex } from './util.js';

const PUBLIC_HEADERS = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
export const MAX_FAMILIES_PER_CALL = 250;
export const MAX_CHILDREN = 8;
export const PREVIEW_TTL_MS = 2 * 3600 * 1000;
const NOTES_PER_LINK_DAY = 6;
const CHANGES_PER_LINK_DAY = 40;
const STAFF_ROLES = ['admin', 'accountant', 'head_finance', 'headteacher', 'head_teacher'];
const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const DAY = 24 * 3600 * 1000;
const APPROVALS_LINK = 'somapv2i.com/Todashboardhtml/approvals.html';

const nowOf = (env) => Number(env && env.PLAN_NOW) || Date.now();
const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const firstName = (n) => adaCore.firstNameOf(n);

function assertSender(staff) {
  if (staff.isHq) return;
  if (staff.schoolId !== SOCRATES_ID || staff.role !== 'admin') {
    throw new HttpError(403, 'PLAN_ADMIN_ONLY', 'Viungo vya mpango vinatengenezwa na admin wa Socrates School pekee.', 'Only the Socrates School admin may create plan links.');
  }
}
function assertStaff(staff) {
  if (staff.isHq) return;
  if (!staff.belongs || !STAFF_ROLES.includes(normalizeRole(staff.role))) {
    throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa ya kuona chaguo za wazazi.', 'Not allowed to read plan choices.');
  }
}

/** The fee table parents see for a school and year: Finance figures over the Ada table (fallback). */
async function tableFor(env, schoolId, year, fb) {
  const base = adaFees.staticYear ? adaFees.staticYear(year) : adaFees.forYear(year);
  if (!base) return null;
  const fin = await financeFees(env, schoolId, year, { fb }).catch(() => null);
  return fin ? adaFinance.adaOverlayFromFinance(base, fin) : base;
}

function cleanChildren(list) {
  const out = [];
  for (const c of (Array.isArray(list) ? list : []).slice(0, MAX_CHILDREN)) {
    const studentId = s(c && c.studentId, 64);
    const cls = adaCore.canonClass(c && c.cls);
    const name = firstName(c && c.name);
    if (!(ID_RE.test(studentId) && name && adaCore.CLASS_ORDER.includes(cls))) continue;
    const row = { studentId, name, cls };
    // Unpaid balance carried from earlier years (what finance.html shows as "Carry Forward"), with its date.
    const carry = Math.round(Number(c && c.carry && c.carry.amount) || 0);
    if (carry > 0 && carry < 1e8) row.carry = { amount: carry, fromYear: Number(c.carry.fromYear) || 0, asOf: Number(c.carry.asOf) || 0 };
    out.push(row);
  }
  return out;
}

// ------------------------------------------------------------------ staff: create links
export async function createPlanLinks(env, staff, body) {
  assertSender(staff);
  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) throw new HttpError(400, 'BAD_YEAR', 'Mwaka wa ada si sahihi.', 'year must be a 4-digit fee year.');
  if (!adaFees.forYear(year)) throw new HttpError(400, 'NO_TABLE', `Hakuna jedwali la ada ${year}.`, 'No Ada table for this year.');
  const families = Array.isArray(body.families) ? body.families : [];
  if (families.length < 1 || families.length > MAX_FAMILIES_PER_CALL) {
    throw new HttpError(400, 'BAD_FAMILIES', `Kila ombi liwe na familia 1 hadi ${MAX_FAMILIES_PER_CALL}.`, `families must have 1..${MAX_FAMILIES_PER_CALL} entries.`);
  }
  const t = Date.now();
  const preview = body.preview === true;
  const expiresAt = preview ? t + PREVIEW_TTL_MS : adaCore.expiryMs(year);
  if (expiresAt <= t) throw new HttpError(400, 'YEAR_OVER', 'Muda wa viungo vya mwaka huu umekwisha.', 'Links for this fee year have expired.');
  const rows = [];
  const refByHash = new Map();
  for (const f of families) {
    const ref = s(f && f.ref, 80);
    const phone = smsCore.normalizeTzPhone(ref.replace(/^test:/, ''));
    if (phone.status !== 'VALID') throw new HttpError(400, 'BAD_PHONE', `Namba si sahihi: ${ref}`, 'Each family needs a valid phone as ref.');
    const children = cleanChildren(f.children);
    if (!children.length) throw new HttpError(400, 'NO_CHILDREN', 'Familia haina mtoto.', 'Each family needs at least one child.');
    const hash = preview ? 'preview:' + newKey() : (await sha256Hex(`plan|${staff.schoolId}|${year}|${ref}`)).slice(0, 32);
    refByHash.set(hash, ref);
    rows.push({ key: newKey(), ref: hash, phone: phone.msisdn, children: JSON.stringify(children), test: ref.startsWith('test:') ? 1 : 0 });
  }
  const { results } = await env.DB.prepare(
    `INSERT INTO plan_links (key, school_id, year, ref_hash, phone, children, preview, created_by, created_at, updated_at, expires_at, views, is_test)
     SELECT json_extract(value, '$.key'), ?1, ?2, json_extract(value, '$.ref'), json_extract(value, '$.phone'), json_extract(value, '$.children'), ?3, ?4, ?5, ?5, ?6, 0, json_extract(value, '$.test')
     FROM json_each(?7) WHERE true
     ON CONFLICT(school_id, year, ref_hash) DO UPDATE SET children = excluded.children, phone = excluded.phone,
       updated_at = excluded.updated_at, expires_at = excluded.expires_at, created_by = excluded.created_by
     RETURNING key, ref_hash`
  ).bind(staff.schoolId, year, preview ? 1 : 0, staff.email, t, expiresAt, JSON.stringify(rows)).all();
  const keys = (results || []).map((r) => ({ ref: refByHash.get(r.ref_hash), key: r.key }));
  if (keys.length !== rows.length) throw new HttpError(500, 'PLAN_SAVE_FAILED', 'Viungo havikuhifadhiwa vyote. Jaribu tena.', 'Not every link was stored.');
  return { ok: true, year, preview, expiresAt, keys };
}

// ------------------------------------------------------------------ public
async function guardedLink(request, env, ctx, key) {
  const db = env.DB;
  const t = Date.now();
  const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  const who = await ipHash(request);
  const [guard, row] = await Promise.all([
    db.prepare('SELECT fails FROM report_guard WHERE ip = ?1 AND window_start = ?2').bind(who, windowStart).first(),
    KEY_RE.test(key) ? db.prepare('SELECT * FROM plan_links WHERE key = ?1 AND expires_at > ?2').bind(key, t).first() : Promise.resolve(null),
  ]);
  if (Number(guard?.fails || 0) >= MAX_FAILS_PER_WINDOW) throw new HttpError(429, 'TOO_MANY_TRIES', 'Majaribio mengi mno. Jaribu tena baada ya dakika 10.', 'Too many tries.');
  if (!row) {
    const p = db.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1').bind(who, windowStart).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else await p.catch(() => {});
    throw new HttpError(404, 'NOT_FOUND', 'Kiungo hiki hakipatikani au muda wake umekwisha.', 'Unknown or expired key.');
  }
  return row;
}

function childView(table, c, choiceRow, now) {
  const o = planChoice.optionsFor(table, c.cls, now);
  const choice = choiceRow ? { choice: choiceRow.choice, status: choiceRow.status, updatedAt: Number(choiceRow.updated_at) } : null;
  return { studentId: c.studentId, name: c.name, cls: c.cls, carry: c.carry || null, title: o ? o.title : c.cls, defaultId: o ? o.defaultId : '', exam: o ? o.exam : false, options: o ? o.options : [], choice };
}

async function familyView(env, link, fb, now) {
  const year = Number(link.year);
  const children = JSON.parse(link.children || '[]');
  const [table, { results }] = await Promise.all([
    tableFor(env, link.school_id, year, fb),
    env.DB.prepare(`SELECT * FROM plan_choices WHERE school_id = ?1 AND year = ?2 AND student_id IN (SELECT json_extract(value, '$.studentId') FROM json_each(?3))`)
      .bind(link.school_id, year, link.children).all(),
  ]);
  if (!table) throw new HttpError(404, 'NO_TABLE', 'Jedwali la ada halipo.', 'No fee table.');
  const byId = new Map((results || []).map((r) => [r.student_id, r]));
  const school = table.school || {};
  return {
    ok: true, year, schoolId: link.school_id, preview: Number(link.preview) === 1,
    school: { name: school.name || '', shortName: school.shortName || '', phones: school.phones || [], bank: table.bank || null },
    open: planChoice.isOpen(table, now), closeText: planChoice.closeOf(year).text, earlyText: planChoice.earlyOf(table).text,
    fromFinance: Boolean(table.fromFinance),
    children: children.map((c) => childView(table, c, byId.get(c.studentId), now)),
  };
}

export async function getPlan(request, env, ctx, fb) {
  const key = s(new URL(request.url).searchParams.get('k'), 20);
  const link = await guardedLink(request, env, ctx, key);
  const now = nowOf(env);
  const view = await familyView(env, link, fb, now);
  if (!view.preview) {
    const p = env.DB.prepare('UPDATE plan_links SET views = views + 1, last_view_at = ?2 WHERE key = ?1').bind(key, now).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else await p.catch(() => {});
  }
  return json(view, 200, PUBLIC_HEADERS);
}

async function linkActivityToday(env, key, now) {
  const r = await env.DB.prepare('SELECT changes_day, changes_count, notes_count FROM plan_links WHERE key = ?1').bind(key).first();
  const day = new Date(now + 3 * 3600 * 1000).toISOString().slice(0, 10); // Tanzania date
  return { day, sameDay: r && r.changes_day === day, changes: r && r.changes_day === day ? Number(r.changes_count || 0) : 0, notes: r && r.changes_day === day ? Number(r.notes_count || 0) : 0 };
}

export async function choosePlan(request, env, ctx, fb, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key);
  if (Number(link.preview) === 1) throw new HttpError(409, 'PREVIEW', 'Hiki ni kiungo cha hakikisho: chaguo halihifadhiwi.', 'Preview link: nothing is stored.');
  const now = nowOf(env);
  const studentId = s(body.studentId, 64);
  const child = JSON.parse(link.children || '[]').find((c) => c.studentId === studentId);
  if (!child) throw new HttpError(404, 'NO_CHILD', 'Mtoto huyu hayupo kwenye kiungo hiki.', 'Child not on this link.');
  const choice = s(body.choice, 10);
  if (!planChoice.CHOICES.includes(choice)) throw new HttpError(400, 'BAD_CHOICE', 'Chaguo si sahihi.', 'Unknown choice.');
  const act = await linkActivityToday(env, key, now);
  if (act.changes >= CHANGES_PER_LINK_DAY) throw new HttpError(429, 'TOO_MANY_CHANGES', 'Umebadilisha mara nyingi leo. Jaribu kesho.', 'Too many changes today.');
  const year = Number(link.year);
  const table = await tableFor(env, link.school_id, year, fb);
  const verdict = planChoice.check(table, child.cls, choice, now);
  if (!verdict.ok) {
    const msg = { CLOSED: `Muda wa kuchagua umekwisha (${planChoice.closeOf(year).text}). Mtoto anabaki kwenye mpango wa kawaida wa darasa.`, NOT_OFFERED: 'Mpango huu hauruhusiwi kwa darasa hili.', UNKNOWN_CLASS: 'Darasa halijulikani.' }[verdict.reason];
    throw new HttpError(409, verdict.reason, msg || 'Haiwezekani.', verdict.reason);
  }
  const existing = await env.DB.prepare('SELECT * FROM plan_choices WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(link.school_id, year, studentId).first();
  if (existing && existing.status === 'approved') {
    throw new HttpError(409, 'ALREADY_APPROVED', 'Mpango wa mtoto huyu umeshathibitishwa. Kwa mabadiliko, andika maoni kwa Mkuu wa Fedha.', 'Already approved.');
  }
  const status = verdict.needsApproval ? 'pending' : choice === 'early' ? 'early' : 'default';
  const version = Number(existing?.version || 0) + 1;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO plan_choices (school_id, year, student_id, link_key, name, cls, choice, status, version, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
      ON CONFLICT(school_id, year, student_id) DO UPDATE SET link_key = excluded.link_key, name = excluded.name, cls = excluded.cls, choice = excluded.choice,
        status = excluded.status, version = excluded.version, decided_at = NULL, decided_by = NULL, updated_at = excluded.updated_at`)
      .bind(link.school_id, year, studentId, key, child.name, child.cls, choice, status, version, now),
    env.DB.prepare('UPDATE plan_links SET changes_day = ?2, changes_count = ?3, notes_count = ?4 WHERE key = ?1').bind(key, act.day, act.changes + 1, act.notes),
  ]);
  // A test link ("Jaribu kwa namba yangu"): the Head of Finance alert goes to the tester's own number,
  // marked JARIBIO (Rehema gets nothing). Real links: the batched alert to the Head of Finance.
  if (status === 'pending' || existing?.status === 'pending') {
    const p = (Number(link.is_test) ? testAlert(env, link, year, now, studentId) : markAlert(env, fb, link.school_id, year, now)).catch(() => null);
    if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  }
  return json({ ok: true, ...(await familyView(env, link, fb, now)) }, 200, PUBLIC_HEADERS);
}

export async function notePlan(request, env, ctx, fb, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key);
  if (Number(link.preview) === 1) throw new HttpError(409, 'PREVIEW', 'Hiki ni kiungo cha hakikisho: maoni hayahifadhiwi.', 'Preview link.');
  const now = nowOf(env);
  const text = s(body.text, 600);
  if (text.length < 3) throw new HttpError(400, 'EMPTY', 'Andika maoni yako kwanza.', 'Empty note.');
  const children = JSON.parse(link.children || '[]');
  const child = children.find((c) => c.studentId === s(body.studentId, 64)) || null;
  const act = await linkActivityToday(env, key, now);
  if (act.notes >= NOTES_PER_LINK_DAY) throw new HttpError(429, 'TOO_MANY_NOTES', 'Umetuma maoni mengi leo. Mkuu wa Fedha atakupigia simu.', 'Too many notes today.');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO plan_notes (school_id, year, link_key, student_id, name, cls, text, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
      .bind(link.school_id, Number(link.year), key, child ? child.studentId : null, child ? child.name : children.map((c) => c.name).join(', '), child ? child.cls : null, text, now),
    env.DB.prepare('UPDATE plan_links SET changes_day = ?2, changes_count = ?3, notes_count = ?4 WHERE key = ?1').bind(key, act.day, act.changes, act.notes + 1),
  ]);
  const p = (Number(link.is_test) ? testAlert(env, link, Number(link.year), now, 'note') : markAlert(env, fb, link.school_id, Number(link.year), now)).catch(() => null);
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  return json({ ok: true }, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ staff: list, queued, decided
const maskPhone = (m) => (m ? '0' + String(m).slice(3, 6) + ' *** ' + String(m).slice(-3) : '');

export async function planAdmin(env, staff, url) {
  assertStaff(staff);
  const year = Number(url.searchParams.get('year'));
  if (!Number.isInteger(year)) throw new HttpError(400, 'BAD_YEAR', 'Mwaka si sahihi.', 'year required.');
  const sid = staff.schoolId;
  const [links, choices, notes] = await Promise.all([
    env.DB.prepare('SELECT key, phone, children, views, last_view_at, created_at FROM plan_links WHERE school_id = ?1 AND year = ?2 AND preview = 0').bind(sid, year).all(),
    env.DB.prepare('SELECT * FROM plan_choices WHERE school_id = ?1 AND year = ?2').bind(sid, year).all(),
    env.DB.prepare('SELECT id, link_key, student_id, name, cls, text, created_at FROM plan_notes WHERE school_id = ?1 AND year = ?2 ORDER BY created_at DESC LIMIT 500').bind(sid, year).all(),
  ]);
  const byStudent = new Map((choices.results || []).map((c) => [c.student_id, c]));
  const phoneOfLink = new Map();
  const children = [];
  for (const l of links.results || []) {
    phoneOfLink.set(l.key, maskPhone(l.phone));
    for (const c of JSON.parse(l.children || '[]')) {
      const ch = byStudent.get(c.studentId);
      children.push({ studentId: c.studentId, name: c.name, cls: c.cls, phone: maskPhone(l.phone), opened: Number(l.views || 0) > 0,
        choice: ch ? ch.choice : null, status: ch ? ch.status : 'none', version: ch ? Number(ch.version) : 0,
        approvalId: ch ? ch.approval_id : null, queuedVersion: ch ? Number(ch.queued_version || 0) : 0, updatedAt: ch ? Number(ch.updated_at) : 0 });
    }
  }
  return {
    ok: true, year, children,
    pending: (choices.results || []).filter((c) => c.status === 'pending' || c.approval_id).map((c) => ({ studentId: c.student_id, name: c.name, cls: c.cls, choice: c.choice, status: c.status, version: Number(c.version), approvalId: c.approval_id, queuedVersion: Number(c.queued_version || 0) })),
    notes: (notes.results || []).map((n) => ({ id: n.id, studentId: n.student_id, name: n.name, cls: n.cls, text: n.text, at: Number(n.created_at), phone: phoneOfLink.get(n.link_key) || '' })),
  };
}

export async function planQueued(env, staff, body) {
  assertStaff(staff);
  const year = Number(body.year);
  const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
  const stmts = [];
  for (const it of items) {
    const studentId = s(it.studentId, 64);
    const approvalId = it.approvalId ? s(it.approvalId, 64) : null;
    if (!ID_RE.test(studentId) || (approvalId && !ID_RE.test(approvalId))) continue;
    stmts.push(env.DB.prepare('UPDATE plan_choices SET approval_id = ?4, queued_version = ?5, updated_at = updated_at WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND version = ?5')
      .bind(staff.schoolId, year, studentId, approvalId, Number(it.version) || 0));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { ok: true, updated: stmts.length };
}

/** The Head of Finance decided: approved -> the parent is told by SMS. Only the approval written for this choice counts. */
export async function planDecided(env, staff, body, ctx) {
  assertStaff(staff);
  const year = Number(body.year);
  const studentId = s(body.studentId, 64);
  const approvalId = s(body.approvalId, 64);
  const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
  if (!decision) throw new HttpError(400, 'BAD_DECISION', 'Uamuzi si sahihi.', 'decision must be approved or rejected.');
  const row = await env.DB.prepare('SELECT * FROM plan_choices WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(staff.schoolId, year, studentId).first();
  if (!row || row.approval_id !== approvalId) return { ok: true, skipped: 'NOT_THIS_APPROVAL' };
  if (row.status === decision) return { ok: true, skipped: 'ALREADY' };
  const t = Date.now();
  await env.DB.prepare('UPDATE plan_choices SET status = ?4, decided_at = ?5, decided_by = ?6, updated_at = ?5 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND approval_id = ?7')
    .bind(staff.schoolId, year, studentId, decision, t, staff.email, approvalId).run();
  const send = (decision === 'approved' ? confirmSms(env, staff.schoolId, year, row) : rejectSms(env, staff.schoolId, year, row)).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
  const r = ctx && ctx.waitUntil ? (ctx.waitUntil(send), { queued: true }) : await send;
  return { ok: true, status: decision, sms: r };
}

async function rejectSms(env, schoolId, year, row) {
  const link = await env.DB.prepare('SELECT phone FROM plan_links WHERE key = ?1').bind(row.link_key).first();
  if (!link || !link.phone) return { status: 'NO_PHONE' };
  const smsName = (fomuCore.schoolConfig(schoolId) || {}).smsName || 'Socrates School';
  const title = { monthly: 'kila mwezi', twice: 'mara 2' }[row.choice] || row.choice;
  const table = await tableFor(env, schoolId, year, null).catch(() => null);
  const o = table ? planChoice.optionsFor(table, row.cls, Date.now()) : null;
  const def = o && o.options[0] ? o.options[0].short : 'mpango wa kawaida';
  const open = table ? planChoice.isOpen(table, Date.now()) : false;
  const variants = [
    `${smsName}: Mpango wa ${title} wa ${row.name} (ada ${year}) haukukubaliwa. Anabaki kwenye mpango wa kawaida: ${def}.${open ? ' Chagua tena/maoni' : ' Maoni'}: somapv2i.com/mp/?k=${row.link_key}`,
    `${smsName}: Mpango wa ${title} wa ${row.name} (ada ${year}) haukukubaliwa. Anabaki: ${def}.${open ? ' Chagua tena/maoni' : ' Maoni'}: somapv2i.com/mp/?k=${row.link_key}`,
  ];
  const text = variants.find((v) => smsCore.countSmsParts(v).parts === 1) || variants[1];
  const r = await sendOneSms(env, { schoolId, msisdn: link.phone, text, ref: `mpango:${row.student_id}`, seed: `somap-mpango-no:${schoolId}:${year}:${row.student_id}:${row.version}`, actor: 'auto:mpango', purpose: 'mpango', name: `Mpango ${year} • halikukubaliwa`, refPrefix: 'mpango', perPhoneDay: 10 });
  await env.DB.prepare('UPDATE plan_choices SET sms_status = ?4 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, year, row.student_id, String(r.held || r.status || 'unknown')).run();
  return r;
}

/** Test link: the Head of Finance alert, exactly as she would get it, sent at once to the tester and marked JARIBIO. */
async function testAlert(env, link, year, now, what) {
  if (!link.phone) return { status: 'NO_PHONE' };
  const ids = JSON.parse(link.children || '[]').map((c) => c.studentId);
  const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM plan_choices WHERE school_id = ?1 AND year = ?2 AND status = 'pending' AND student_id IN (SELECT value FROM json_each(?3))`).bind(link.school_id, year, JSON.stringify(ids)).first();
  const smsName = (fomuCore.schoolConfig(link.school_id) || {}).smsName || 'Socrates School';
  const text = `${smsName}: JARIBIO - Mpango wa ada ${year}: wazazi ${Number(n?.n || 0)} wanasubiri idhini${what === 'note' ? ', maoni mapya 1' : ''}. Fungua: ${APPROVALS_LINK}`;
  return sendOneSms(env, { schoolId: link.school_id, msisdn: link.phone, text, ref: `mpangotest:${link.key}`, seed: `somap-mpango-test:${link.key}:${now}`, actor: 'auto:mpango-test', purpose: 'mpango', name: 'Mpango wa ada • JARIBIO (Mkuu wa Fedha)', refPrefix: 'mpangotest', perPhoneDay: 20 });
}

async function confirmSms(env, schoolId, year, row) {
  const link = await env.DB.prepare('SELECT phone FROM plan_links WHERE key = ?1').bind(row.link_key).first();
  if (!link || !link.phone) return { status: 'NO_PHONE' };
  const smsName = (fomuCore.schoolConfig(schoolId) || {}).smsName || 'Socrates School';
  const title = { monthly: 'kila mwezi', twice: 'mara 2 (Januari na Julai)', inst: 'mikupuo', early: 'lipa yote mapema' }[row.choice] || row.choice;
  const variants = [
    `${smsName}: Mpango wa ada ${year} wa ${row.name} umethibitishwa: ${title}. Lipa kwa tarehe zake. Maoni: somapv2i.com/mp/?k=${row.link_key}`,
    `${smsName}: Mpango wa ada ${year} wa ${row.name}: ${title}. Lipa kwa tarehe zake. Maoni: somapv2i.com/mp/?k=${row.link_key}`,
  ];
  const text = variants.find((v) => smsCore.countSmsParts(v).parts === 1) || variants[1];
  await env.DB.prepare('UPDATE plan_choices SET sms_status = ?4 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, year, row.student_id, 'sending').run();
  const r = await sendOneSms(env, { schoolId, msisdn: link.phone, text, ref: `mpango:${row.student_id}`, seed: `somap-mpango-ok:${schoolId}:${year}:${row.student_id}:${row.version}`, actor: 'auto:mpango', purpose: 'mpango', name: `Mpango ${year} • umethibitishwa`, refPrefix: 'mpango', perPhoneDay: 10 });
  await env.DB.prepare('UPDATE plan_choices SET sms_status = ?4 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, year, row.student_id, String(r.held || r.status || 'unknown')).run();
  return r;
}

// ------------------------------------------------------------------ Head of Finance alert (batched)
async function markAlert(env, fb, schoolId, year, now) {
  await env.DB.prepare(`INSERT INTO plan_fin_alerts (school_id, year, pending, pending_at, sent_today, updated_at) VALUES (?1, ?2, 1, ?3, 0, ?3)
    ON CONFLICT(school_id) DO UPDATE SET year = ?2, pending = 1, pending_at = COALESCE(pending_at, ?3), updated_at = ?3`).bind(schoolId, year, now).run();
  return flushPlanAlert(env, fb, schoolId, now);
}

export async function flushPlanAlert(env, fb, schoolId, now = nowOf(env)) {
  const d = env.DB;
  const st = await d.prepare('SELECT * FROM plan_fin_alerts WHERE school_id = ?1').bind(schoolId).first();
  if (!st || !Number(st.pending)) return { status: 'NOTHING' };
  const gate = planChoice.alertGate({ day: st.day, sentToday: st.sent_today, lastSentAt: st.last_sent_at }, now);
  if (!gate.send) return { status: `HELD_${gate.hold}`, until: gate.until };
  const year = Number(st.year);
  const [waiting, fresh] = await Promise.all([
    d.prepare("SELECT COUNT(*) AS n FROM plan_choices WHERE school_id = ?1 AND year = ?2 AND status = 'pending'").bind(schoolId, year).first(),
    d.prepare('SELECT COUNT(*) AS n FROM plan_notes WHERE school_id = ?1 AND year = ?2 AND created_at > ?3').bind(schoolId, year, Number(st.last_sent_at || 0)).first(),
  ]);
  const n = Number(waiting?.n || 0); const m = Number(fresh?.n || 0);
  const clear = () => d.prepare('UPDATE plan_fin_alerts SET pending = 0, pending_at = NULL, updated_at = ?2 WHERE school_id = ?1').bind(schoolId, now).run();
  if (!n && !m) { await clear(); return { status: 'NOTHING_WAITING' }; }
  const [access, people] = await Promise.all([approvalsAccess(fb, schoolId), headFinance(fb, schoolId, now)]);
  if (!access || !people.length) { await clear(); return { status: !access ? 'NO_APPROVALS_ACCESS' : 'NO_HEAD_FINANCE' }; }
  const claim = await d.prepare(`UPDATE plan_fin_alerts SET pending = 0, pending_at = NULL, last_sent_at = ?2, day = ?3, sent_today = ?4, updated_at = ?2
    WHERE school_id = ?1 AND pending = 1 AND COALESCE(last_sent_at, 0) = ?5`).bind(schoolId, now, gate.day, gate.sentToday + 1, Number(st.last_sent_at || 0)).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { status: 'BUSY' };
  const smsName = (fomuCore.schoolConfig(schoolId) || {}).smsName || 'Socrates School';
  const text = `${smsName}: Mpango wa ada ${year}: wazazi ${n} wanasubiri idhini${m ? `, maoni mapya ${m}` : ''}. Fungua: ${APPROVALS_LINK}`;
  let sent = 0; const out = [];
  for (const p of people) {
    const r = await sendOneSms(env, { schoolId, msisdn: p.phone, text, ref: `mpangofin:${schoolId}`, seed: `somap-mpango-fin:${schoolId}:${now}:${p.phone}`, actor: 'auto:mpango-finance', purpose: 'mpango', name: 'Mpango wa ada • Mkuu wa Fedha', refPrefix: 'mpangofin', perPhoneDay: 8 }).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
    if (r && !r.held && !['REJECTED', 'NOT_ONE_PART', 'PHONE_DAILY_CAP', 'failed'].includes(r.status)) sent += 1;
    out.push(r && (r.held || r.status));
  }
  if (!sent) {
    // nothing went out (no balance, gateway unsure): give it back to the cron
    await d.prepare('UPDATE plan_fin_alerts SET pending = 1, pending_at = COALESCE(pending_at, ?2), last_sent_at = ?3, sent_today = MAX(sent_today - 1, 0) WHERE school_id = ?1 AND last_sent_at = ?2')
      .bind(schoolId, now, st.last_sent_at ?? null).run();
  }
  return { status: sent ? 'SENT' : 'NOT_SENT', sent, to: people.length, waiting: n, notes: m, detail: out };
}

/** Cron (every 10 minutes): send held alerts when allowed; daily: forget phones of expired links. */
export async function runPlan(env, fb, now = nowOf(env)) {
  const { results } = await env.DB.prepare('SELECT school_id FROM plan_fin_alerts WHERE pending = 1 LIMIT 20').all().catch(() => ({ results: [] }));
  const out = [];
  for (const r of results || []) out.push(await flushPlanAlert(env, fb, r.school_id, now).catch((err) => ({ status: 'ERROR', message: String(err && err.message || err) })));
  return out;
}
export async function cleanupPlan(env, now = Date.now()) {
  const r = await env.DB.prepare('UPDATE plan_links SET phone = NULL WHERE expires_at < ?1 AND phone IS NOT NULL').bind(now - DAY).run().catch(() => null);
  const p = await env.DB.prepare('DELETE FROM plan_links WHERE preview = 1 AND expires_at < ?1').bind(now).run().catch(() => null);
  return { phonesCleared: Number(r?.meta?.changes || 0), previewsDeleted: Number(p?.meta?.changes || 0) };
}
