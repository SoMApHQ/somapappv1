// Fomu ya Kujiunga (online joining form). Data lives in D1 somap-fomu (binding FOMU), never in Firebase.
//
// Public (no login; the 14-character personal key is the access):
//  GET  /fj/open?s=CODE             school, joining year, help contact (the shared page)
//  POST /fj/start                   { s, cls, childFirst, childLast, phone, referral, hp, ms }  shared way: SMS the personal link
//  GET  /fj?k=KEY                   the parent's form
//  POST /fj/save                    { k, cls?, data }            draft only ("Hifadhi rasimu", autosave)
//  POST /fj/file?k=&kind=           body = the photo / certificate bytes (draft only)
//  GET  /fj/file?k=&kind=           that file
//  POST /fj/submit                  { k, nmbRef, paidDate, data }   -> waiting for the admin's NMB check
//
// Office (Google sign-in: admin / accountant / head_teacher / secretary / HQ; or the worker desk: { desk: workerId }):
//  POST /fj/office/create           { schoolId, cls, childFirst, childLast, phone, assisted? }
//  GET  /fj/office/list?school=&year=
//  GET  /fj/office/form?school=&id=
//  GET  /fj/office/file?school=&id=&kind=
//  POST /fj/office/decide           { schoolId, id, action: approve|reject, note }   admin (approvals.html) only
//  POST /fj/office/remark           { schoolId, id, decision, remark }               head teacher only
//  POST /fj/office/joined           { schoolId, id, studentKey }                     after "Jiunge sasa": phone deleted
//  POST /fj/office/resend           { schoolId, id }
//
// Rules: the form number is given at approval, in one D1 transaction (never twice); one NMB
// reference = one form; one child per year; every SMS is one part (shared/fomu_core.js);
// at most 2 reminders, never after a reference; the parent's phone is deleted on join or expiry.
import fomu from '../../shared/fomu_core.js';
import { SOCRATES_ID, bearerToken, resolveStaff, verifyIdToken } from './auth.js';
import { bucketForMode, credit, debit, getBalance, getConfig, getSchoolSettings } from './db.js';
import { HttpError, json, readJson } from './http.js';
import { FAILED_TWICE, failedTwice } from './failguard.js';
import { FAIL_WINDOW_MS, MAX_FAILS_PER_WINDOW, ipHash, newKey } from './reports.js';
import { dispatchChunk, loadChunk, prefixRuleFor, resolveSender, schoolPrefixes, unitsUsedToday, validateItems } from './send.js';
import { normalizeRole, sha256Hex, uuidFromString } from './util.js';
import { financeFees } from './finance_fees.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const PUBLIC_HEADERS = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
export const FILE_KINDS = { child_photo: 400000, parent_photo: 400000, medical: 1500000 };
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const SECRETARY_ROLES = ['secretary', 'katibu'];
const OFFICE_ROLES = ['admin', 'accountant', 'head_teacher', 'secretary'];
const OFFICE_KINDS = ['approved', 'rejected'];
export const LIMITS = { ipPerHour: 5, ipPerDay: 15, phonePerDay: 2, phoneOpenPerYear: 4, sharedPerDay: 150, deskPerDay: 40, smsPerPhoneDay: 4, resendPerDay: 2 };
const MAX_TRIES = 6;

function db(env) {
  if (!env.FOMU) throw new HttpError(503, 'FOMU_NOT_READY', 'Fomu ya kujiunga bado haijawashwa.', 'The FOMU database is not bound.');
  return env.FOMU;
}
const s = (v, max = 120) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const eatYearNow = (t = Date.now()) => fomu.eatParts(t).y;
function maskPhone(msisdn) {
  const p = fomu.localPhone(msisdn);
  return p.length >= 10 ? `${p.slice(0, 4)}***${p.slice(-3)}` : '';
}
function parseJson(text, fallback) { try { return JSON.parse(text); } catch (_) { return fallback; } }

/** Counts one hit in a window and says whether it is still within `max`. */
async function bump(d, k, windowMs, max, t) {
  const ws = Math.floor(t / windowMs) * windowMs;
  const row = await d.prepare('INSERT INTO fj_guard (k, window_start, n) VALUES (?1, ?2, 1) ON CONFLICT(k, window_start) DO UPDATE SET n = n + 1 RETURNING n')
    .bind(k, ws).first();
  return Number(row?.n || 0) <= max;
}

// ------------------------------------------------------------------ the form data (only known fields are kept)
const SHAPE = {
  classConfirmed: 'bool',
  child: { first: 40, middle: 40, last: 40, gender: 1, dob: 10, birthCert: 40, birthPlace: 80, residence: 120, religion: 40, prevSchool: 80, prevClass: 30 },
  health: { has: 3, problem: 300 },
  parent: { first: 40, middle: 40, last: 40, relation: 10, dob: 10, age: 3, residence: 120, chairman: 80, occupation: 60, phone2: 20, email: 80, nida: 30 },
  parent2: { first: 40, last: 40, relation: 10, phone: 20 },
  choices: { transport: 3, stop: 80, plan: 10, notes: 300 },
  pledge: 'bool',
};
export function cleanData(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const [k, rule] of Object.entries(SHAPE)) {
    if (rule === 'bool') { out[k] = src[k] === true; continue; }
    const part = src[k] && typeof src[k] === 'object' ? src[k] : {};
    out[k] = {};
    for (const [f, max] of Object.entries(rule)) out[k][f] = s(part[f], max);
  }
  if (!['M', 'F'].includes(out.child.gender)) out.child.gender = '';
  if (!['yes', 'no'].includes(out.health.has)) out.health.has = '';
  if (!['yes', 'no'].includes(out.choices.transport)) out.choices.transport = '';
  if (!fomu.RELATIONS[out.parent.relation]) out.parent.relation = '';
  return out;
}
/** Keeps what only the Worker writes (office, flags, rejected references, pledge time). */
function mergeData(oldText, input) {
  const old = parseJson(oldText || '{}', {});
  const fresh = cleanData(input);
  for (const k of ['office', 'flags', 'rejectedRefs', 'pledgeAt', 'financeAlert']) if (old[k] !== undefined) fresh[k] = old[k];
  return fresh;
}

// ------------------------------------------------------------------ school people (read-only Firebase)
function workerName(w) {
  const p = w?.profile || w || {};
  return String(p.fullNameUpper || [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ') || p.fullName || p.name || '').replace(/\s+/g, ' ').trim().toUpperCase();
}
function workerRole(w) { const p = w?.profile || {}; return String(p.role || w?.role || p.jobTitle || p.position || '').trim().toLowerCase(); }
function workerGone(w, today) {
  const p = w?.profile || w || {};
  if (p.active === false) return true;
  const exit = String(p.exitDate || w?.employment?.exitDate || '').slice(0, 10);
  return Boolean(exit && /^\d{4}-\d{2}-\d{2}$/.test(exit) && exit <= today);
}
function yearsPath(schoolId, y, rest) { return schoolId === SOCRATES_ID ? `years/${y}/${rest}` : `schools/${schoolId}/years/${y}/${rest}`; }

/** The school's secretary (help contact on SMS and pages): read from the worker records, never typed. */
export async function findHelper(fb, schoolId, t = Date.now()) {
  const y = eatYearNow(t);
  const today = fomu.isoDay(t);
  for (const yy of [y, y - 1]) {
    const all = await fb.get(yearsPath(schoolId, yy, 'workers')).catch(() => null);
    if (!all || typeof all !== 'object') continue;
    const list = Object.entries(all)
      .filter(([, w]) => SECRETARY_ROLES.includes(workerRole(w)) && !workerGone(w, today) && fomu.phoneOf(w?.profile?.phone || w?.profile?.phoneNumber))
      .map(([id, w]) => ({ id, name: workerName(w), phone: fomu.phoneOf(w.profile.phone || w.profile.phoneNumber), start: String(w.profile.employmentStartDate || w.profile.admissionDate || '') }))
      .sort((a, b) => b.start.localeCompare(a.start));
    if (list.length) return { name: list[0].name, phone: list[0].phone };
  }
  return null;
}

/** findHelper with a short per-isolate cache: the first SMS should not wait on a Firebase read every time. */
const helperCache = new Map();
const HELPER_TTL = 10 * 60 * 1000;
export function helperFor(fb, schoolId, t = Date.now()) {
  const hit = helperCache.get(schoolId);
  if (hit && hit.until > t) return hit.value;
  const value = findHelper(fb, schoolId, t).catch(() => null);
  helperCache.set(schoolId, { until: t + HELPER_TTL, value });
  value.then((v) => { if (!v) helperCache.delete(schoolId); });
  return value;
}
export function _resetHelperCacheForTests() { helperCache.clear(); }

/** Worker desk (name + phone login, no Google): checked against the worker records every time. */
export async function resolveDesk(fb, schoolId, workerId, t = Date.now()) {
  const id = String(workerId || '');
  if (!/^[-A-Za-z0-9_]{6,40}$/.test(id) || !fomu.isOn(schoolId)) throw new HttpError(403, 'DESK_NOT_ALLOWED', 'Huna ruhusa ya fomu za kujiunga.', 'Unknown desk.');
  const y = eatYearNow(t);
  const today = fomu.isoDay(t);
  const legacy = schoolId === SOCRATES_ID;
  let worker = null;
  for (const p of [yearsPath(schoolId, y, `workers/${id}`), yearsPath(schoolId, y - 1, `workers/${id}`), ...(legacy ? [`workers/${id}`] : [])]) {
    worker = await fb.get(p);
    if (worker) break;
  }
  if (!worker || workerGone(worker, today)) throw new HttpError(403, 'DESK_NOT_ALLOWED', 'Huna ruhusa ya fomu za kujiunga.', 'Not an active worker of this school.');
  // Head teacher exactly as workershtml/workertasks.html: teachers_config teacherType, this year then last year.
  let cfg = null;
  for (const p of [yearsPath(schoolId, y, `teachers_config/${id}`), ...(legacy ? [`teachers_config/${id}`] : []), yearsPath(schoolId, y - 1, `teachers_config/${id}`)]) {
    cfg = await fb.get(p);
    if (cfg) break;
  }
  const isHead = String(cfg?.teacherType || '').trim().toLowerCase() === 'head teacher';
  const isSecretary = SECRETARY_ROLES.includes(workerRole(worker));
  if (!isHead && !isSecretary) throw new HttpError(403, 'DESK_NOT_ALLOWED', 'Kadi hii ni ya katibu na mwalimu mkuu pekee.', 'Desk is for the secretary and head teacher.');
  return { email: `desk:${id}`, name: workerName(worker), role: isHead ? 'head_teacher' : 'secretary', isHead, isSecretary, isDesk: true, belongs: true, isHq: false, schoolId };
}

async function officeStaff(request, env, fb, schoolId, deskId) {
  if (!fomu.isOn(schoolId)) throw new HttpError(403, 'FOMU_OFF', 'Fomu ya kujiunga haijawashwa kwa shule hii.', 'Joining form is off for this school.');
  const token = bearerToken(request);
  if (!token) return resolveDesk(fb, schoolId, deskId);
  const staff = await resolveStaff(await verifyIdToken(token, env), schoolId, env, fb);
  staff.role = normalizeRole(staff.role);
  if (staff.isHq) return staff;
  if (!staff.belongs || !OFFICE_ROLES.includes(staff.role)) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa ya fomu za kujiunga.', 'Role not allowed.');
  return staff;
}

// ------------------------------------------------------------------ one SMS (purpose 'fomu'), safe to retry
function smsValues(f) {
  const helper = parseJson(f.helper || 'null', null) || {};
  return { schoolId: f.school_id, first: f.child_first, last: f.child_last, cls: f.cls, year: f.year, key: f.key, formNo: f.form_no, helperName: helper.name, helperPhone: helper.phone };
}

/**
 * Sends the form's pending SMS (sms_pending = "kind:tag"). The campaign id comes from the form, kind and tag,
 * so a retry (cron or a second click) re-dispatches the SAME chunk with the same idempotency key: never twice.
 */
export async function sendPending(env, formId, actor = 'auto:fomu') {
  const d = db(env);
  const main = env.DB;
  const f = await d.prepare('SELECT * FROM fj_forms WHERE id = ?1').bind(formId).first();
  if (!f || !f.sms_pending) return { skipped: 'NOTHING_PENDING' };
  const clear = (status) => d.prepare('UPDATE fj_forms SET sms_pending = NULL, sms_tries = 0, updated_at = ?2 WHERE id = ?1 AND sms_pending = ?3').bind(formId, Date.now(), f.sms_pending).run().then(() => ({ status }));
  const hold = async (reason) => {
    await d.prepare('UPDATE fj_forms SET sms_tries = sms_tries + 1, updated_at = ?2 WHERE id = ?1').bind(formId, Date.now()).run();
    return { held: reason };
  };
  if (!f.phone) return clear('NO_PHONE');
  const [kind] = String(f.sms_pending).split(':');
  const campaignId = await uuidFromString(`somap-fomu:${f.id}:${f.sms_pending}`);
  let campaign = await main.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(campaignId).first();
  if (!campaign) {
    const cfg = await getConfig(main);
    const mode = cfg.mode;
    if (mode === 'live' && String(env.LIVE_ENABLED) !== 'true') return hold('LIVE_LOCKED');
    const sender = await resolveSender(env, main, cfg, f.school_id, mode);
    if (!sender.senderId) return hold('NO_SENDER');
    const sms = fomu.smsFor(kind, smsValues(f));
    if (sms.parts !== 1) return clear('NOT_ONE_PART');
    const schoolName = (fomu.schoolConfig(f.school_id) || {}).smsName || '';
    const bucket = bucketForMode(mode);
    const t = Date.now();
    const msisdn = fomu.phoneOf(f.phone) || String(f.phone);
    // Speed: the independent checks run together (one round trip instead of four).
    const [prefixRule, sameDay, settings, used] = await Promise.all([
      prefixRuleFor(main, f.school_id, sender.senderId, mode),
      main.prepare(`SELECT COUNT(*) AS n FROM messages WHERE school_id = ?1 AND msisdn = ?2 AND created_at > ?3 AND ref LIKE 'fomu:%' AND status NOT IN ('failed', 'rejected')`)
        .bind(f.school_id, msisdn, t - DAY).first(),
      getSchoolSettings(main, f.school_id),
      unitsUsedToday(main, f.school_id, bucket),
    ]);
    const v = validateItems([{ phone: f.phone, text: sms.text, ref: `fomu:${f.id}:${kind}` }], prefixRule ? schoolPrefixes(schoolName) : null);
    if (!v.accepted.length) return clear(v.rejected[0]?.reason || 'REJECTED');
    const item = v.accepted[0];
    // The per-phone cap stops strangers spamming a number through the public link. The office's own
    // answer (approved = the PDF link, the end result; rejected) always goes.
    if (!OFFICE_KINDS.includes(kind) && Number(sameDay?.n || 0) >= LIMITS.smsPerPhoneDay) return clear('PHONE_DAILY_CAP');
    if ((await failedTwice(main, f.school_id, [{ msisdn: item.msisdn, hash: await sha256Hex(item.text) }])).size) return clear(FAILED_TWICE);
    if (used + 1 > settings.dailyLimit) return hold('DAILY_LIMIT');
    const ref = `${campaignId}#0`;
    const paid = await debit(main, { schoolId: f.school_id, bucket, units: item.parts, kind: 'reserve', ref, note: `Fomu ya kujiunga (${kind})`, actor });
    if (!paid.ok) return hold('INSUFFICIENT_BALANCE');
    const idemKey = await uuidFromString(`somap-sms:${campaignId}:0`);
    try {
      await main.batch([
        main.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 'fomu', ?5, ?6, ?7, 'fomu', 'closed', 1, ?8, ?9, ?9)`)
          .bind(campaignId, f.school_id, bucket, mode, `Fomu ya kujiunga • ${kind}`, sender.senderId, actor, item.parts, t),
        main.prepare(`INSERT INTO chunks (campaign_id, chunk_index, school_id, idem_key, status, units_reserved, item_count, created_at, updated_at) VALUES (?1, 0, ?2, ?3, 'reserved', ?4, 1, ?5, ?5)`)
          .bind(campaignId, f.school_id, idemKey, item.parts, t),
        main.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
          VALUES (?1, ?2, 0, 0, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?10)`)
          .bind(crypto.randomUUID(), campaignId, f.school_id, bucket, item.msisdn, item.text, await sha256Hex(item.text), item.ref, item.parts, t),
      ]);
    } catch (_) {
      await credit(main, { schoolId: f.school_id, bucket, units: item.parts, kind: 'refund', ref, note: 'fomu SMS already started', actor });
    }
    campaign = await main.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(campaignId).first();
    if (!campaign) return hold('CAMPAIGN_NOT_SAVED');
  }
  const chunk = await loadChunk(main, campaignId, 0);
  if (!chunk) return hold('NO_CHUNK');
  if (chunk.status === 'done' || chunk.status === 'failed') return clear(chunk.status);
  const r = await dispatchChunk(env, { email: actor }, campaign, chunk);
  if (r.retry) return hold('GATEWAY_UNKNOWN');
  await clear(r.status);
  return { status: r.status, sent: r.sent || 0, failed: r.failed || 0, walletBalance: r.walletBalance };
}

const QUICK_RETRY = ['GATEWAY_UNKNOWN', 'ERROR', 'NO_CHUNK', 'CAMPAIGN_NOT_SAVED'];
const QUICK_RETRY_MS = [2000, 6000];
async function queueSms(env, formId, pending, actor, ctx) {
  await db(env).prepare('UPDATE fj_forms SET sms_pending = ?2, sms_tries = 0, updated_at = ?3 WHERE id = ?1').bind(formId, pending, Date.now()).run();
  // Send now. A short-lived problem (gateway unsure, a D1 hiccup) is retried within seconds;
  // the 10-minute cron still catches anything left (no balance, daily limit).
  const once = () => sendPending(env, formId, actor).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
  const first = await once();
  if (first && QUICK_RETRY.includes(first.held) && ctx && ctx.waitUntil) {
    ctx.waitUntil((async () => {
      for (const ms of QUICK_RETRY_MS) {
        await new Promise((r) => setTimeout(r, ms));
        const again = await once();
        if (!again || !QUICK_RETRY.includes(again.held)) return;
      }
    })());
  }
  return first;
}

// ------------------------------------------------------------------ Head of Finance alert (payment waiting in approvals.html)
const HEAD_FINANCE_ROLES = ['head_finance'];
export const FIN_ALERT_PER_PHONE_DAY = 30;

/**
 * Can the school's approvals page be opened at all? Same rule as Todashboardhtml/approvals.js guardAccess:
 * a users/ profile with role "admin" for this school (no schoolId = legacy Socrates), or, for other schools,
 * the registered admin Gmail in schools/{id}/meta.email. Head of Finance works inside that admin login
 * (dashboard.html "Head of Finance" mode), so without it the alert would point to a page she cannot open.
 */
export async function approvalsAccess(fb, schoolId) {
  const users = await fb.get('users').catch(() => null);
  for (const u of Object.values(users && typeof users === 'object' ? users : {})) {
    if (!u || typeof u !== 'object' || u.active === false) continue;
    if (normalizeRole(u.role || u.userType) !== 'admin') continue;
    const sid = String(u.schoolId || u.school || '').trim();
    const same = sid ? sid === schoolId || (schoolId === SOCRATES_ID && ['socrates', 'default'].includes(sid.toLowerCase())) : schoolId === SOCRATES_ID;
    if (same) return true;
  }
  if (schoolId !== SOCRATES_ID) {
    const meta = await fb.get(`schools/${schoolId}/meta`).catch(() => null);
    if (meta && String(meta.email || '').includes('@')) return true;
  }
  return false;
}

/** Active Head of Finance workers with a phone (worker records, this year then last year). */
export async function headFinance(fb, schoolId, t = Date.now()) {
  const y = eatYearNow(t);
  const today = fomu.isoDay(t);
  for (const yy of [y, y - 1]) {
    const all = await fb.get(yearsPath(schoolId, yy, 'workers')).catch(() => null);
    if (!all || typeof all !== 'object') continue;
    const list = Object.entries(all)
      .filter(([, w]) => HEAD_FINANCE_ROLES.includes(workerRole(w)) && !workerGone(w, today) && fomu.phoneOf(w?.profile?.phone || w?.profile?.phoneNumber))
      .map(([id, w]) => ({ id, name: workerName(w), phone: fomu.phoneOf(w.profile.phone || w.profile.phoneNumber) }));
    if (list.length) return list;
  }
  return [];
}

/** One staff SMS (purpose 'fomu'), idempotent by seed: a retry re-dispatches the same chunk, never a second SMS. */
async function sendStaffSms(env, { schoolId, msisdn, text, ref, seed, actor }) {
  const main = env.DB;
  const campaignId = await uuidFromString(seed);
  let campaign = await main.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(campaignId).first();
  if (!campaign) {
    const cfg = await getConfig(main);
    const mode = cfg.mode;
    if (mode === 'live' && String(env.LIVE_ENABLED) !== 'true') return { held: 'LIVE_LOCKED' };
    const sender = await resolveSender(env, main, cfg, schoolId, mode);
    if (!sender.senderId) return { held: 'NO_SENDER' };
    const bucket = bucketForMode(mode);
    const t = Date.now();
    const schoolName = (fomu.schoolConfig(schoolId) || {}).smsName || '';
    const [prefixRule, sameDay, settings, used] = await Promise.all([
      prefixRuleFor(main, schoolId, sender.senderId, mode),
      main.prepare("SELECT COUNT(*) AS n FROM messages WHERE school_id = ?1 AND msisdn = ?2 AND created_at > ?3 AND ref LIKE 'fomufin:%' AND status NOT IN ('failed', 'rejected')").bind(schoolId, msisdn, t - DAY).first(),
      getSchoolSettings(main, schoolId),
      unitsUsedToday(main, schoolId, bucket),
    ]);
    const v = validateItems([{ phone: msisdn, text, ref }], prefixRule ? schoolPrefixes(schoolName) : null);
    if (!v.accepted.length) return { status: v.rejected[0]?.reason || 'REJECTED' };
    const item = v.accepted[0];
    if (item.parts !== 1) return { status: 'NOT_ONE_PART' };
    if (Number(sameDay?.n || 0) >= FIN_ALERT_PER_PHONE_DAY) return { status: 'PHONE_DAILY_CAP' };
    if ((await failedTwice(main, schoolId, [{ msisdn: item.msisdn, hash: await sha256Hex(item.text) }])).size) return { status: FAILED_TWICE };
    if (used + 1 > settings.dailyLimit) return { held: 'DAILY_LIMIT' };
    const reserveRef = `${campaignId}#0`;
    const paid = await debit(main, { schoolId, bucket, units: 1, kind: 'reserve', ref: reserveRef, note: 'Fomu ya kujiunga (Head of Finance)', actor });
    if (!paid.ok) return { held: 'INSUFFICIENT_BALANCE' };
    const idemKey = await uuidFromString(`somap-sms:${campaignId}:0`);
    try {
      await main.batch([
        main.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 'fomu', 'Fomu ya kujiunga • head_finance', ?5, ?6, 'fomu', 'closed', 1, 1, ?7, ?7)`).bind(campaignId, schoolId, bucket, mode, sender.senderId, actor, t),
        main.prepare("INSERT INTO chunks (campaign_id, chunk_index, school_id, idem_key, status, units_reserved, item_count, created_at, updated_at) VALUES (?1, 0, ?2, ?3, 'reserved', 1, 1, ?4, ?4)").bind(campaignId, schoolId, idemKey, t),
        main.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
          VALUES (?1, ?2, 0, 0, ?3, ?4, ?5, ?6, ?7, ?8, 1, 'pending', ?9, ?9)`).bind(crypto.randomUUID(), campaignId, schoolId, bucket, item.msisdn, item.text, await sha256Hex(item.text), item.ref, t),
      ]);
    } catch (_) {
      await credit(main, { schoolId, bucket, units: 1, kind: 'refund', ref: reserveRef, note: 'head_finance SMS already started', actor });
    }
    campaign = await main.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(campaignId).first();
    if (!campaign) return { held: 'CAMPAIGN_NOT_SAVED' };
  }
  const chunk = await loadChunk(main, campaignId, 0);
  if (!chunk) return { held: 'NO_CHUNK' };
  if (chunk.status === 'done' || chunk.status === 'failed') return { status: chunk.status };
  const r = await dispatchChunk(env, { email: actor }, campaign, chunk);
  if (r.retry) return { held: 'GATEWAY_UNKNOWN' };
  return { status: r.status };
}

/** Tests set env.FOMU_NOW to fix the clock (the alert rules depend on the hour). */
const nowOf = (env) => Number(env && env.FOMU_NOW) || Date.now();
const pendingLike = (v) => Boolean(v && typeof v === 'object' && (v.sourceModule != null || v.modulePayload != null || v.amountPaidNow != null || v.amount != null || v.studentAdm != null || v.studentName != null));

/**
 * Everything waiting in approvals.html: approvalsPending of every module (flat or under a year; Socrates
 * also reads its scoped copy, the same merge approvals.js does) plus joining forms waiting in D1.
 */
export async function waitingApprovals(env, fb, schoolId) {
  const paths = schoolId === SOCRATES_ID ? ['approvalsPending', `schools/${SOCRATES_ID}/approvalsPending`] : [`schools/${schoolId}/approvalsPending`];
  const trees = await Promise.all(paths.map((p) => fb.get(p).catch(() => null)));
  const keys = new Set();
  trees.forEach((tree) => Object.entries(tree && typeof tree === 'object' ? tree : {}).forEach(([k, v]) => {
    if (!v || typeof v !== 'object') return;
    if (pendingLike(v)) { keys.add(k); return; }
    if (!/^\d{4}$/.test(k)) return;
    Object.entries(v).forEach(([id, x]) => { if (pendingLike(x)) keys.add(`${k}/${id}`); });
  }));
  const row = await db(env).prepare("SELECT COUNT(*) AS n FROM fj_forms WHERE school_id = ?1 AND status = 'submitted'").bind(schoolId).first();
  return keys.size + Number(row?.n || 0);
}

async function noteAlert(d, formId, note) {
  const f = await d.prepare('SELECT data FROM fj_forms WHERE id = ?1').bind(formId).first();
  if (!f) return;
  const data = parseJson(f.data || '{}', {});
  data.financeAlert = note;
  await d.prepare('UPDATE fj_forms SET data = ?2 WHERE id = ?1').bind(formId, JSON.stringify(data)).run().catch(() => null);
}

/**
 * A parent sent an NMB reference: the school is marked "waiting" and the Head of Finance alert is sent
 * when the rules allow (fomu.financeAlertGate: hourly batch, 6 a day, nothing 21:00-06:00). A held alert is
 * sent by the cron, carrying the new total. The outcome is noted on the form (no phone numbers).
 */
export async function financeAlert(env, fb, formId, now = nowOf(env)) {
  const d = db(env);
  const f = await d.prepare('SELECT id, school_id, status FROM fj_forms WHERE id = ?1').bind(formId).first();
  if (!f || f.status !== 'submitted') return { skipped: 'NOT_WAITING' };
  await d.prepare(`INSERT INTO fj_fin_alerts (school_id, pending_form, pending_at, sent_today, updated_at) VALUES (?1, ?2, ?3, 0, ?3)
    ON CONFLICT(school_id) DO UPDATE SET pending_form = ?2, pending_at = COALESCE(pending_at, ?3), updated_at = ?3`).bind(f.school_id, f.id, now).run();
  return flushFinance(env, fb, f.school_id, now);
}

/** Sends the school's waiting Head of Finance alert if the rules allow now; otherwise leaves it held. */
export async function flushFinance(env, fb, schoolId, now = nowOf(env)) {
  const d = db(env);
  const st = await d.prepare('SELECT * FROM fj_fin_alerts WHERE school_id = ?1').bind(schoolId).first();
  if (!st || !st.pending_form) return { status: 'NOTHING' };
  const gate = fomu.financeAlertGate({ day: st.day, sentToday: st.sent_today, lastSentAt: st.last_sent_at }, now);
  if (!gate.send) {
    const held = { status: `HELD_${gate.hold}`, until: gate.until, sent: 0 };
    await noteAlert(d, st.pending_form, { at: now, ...held });
    return held;
  }
  // the child named in the SMS: the newest form still waiting (the marked one may be approved already)
  let form = await d.prepare("SELECT * FROM fj_forms WHERE id = ?1 AND status = 'submitted'").bind(st.pending_form).first();
  if (!form) form = await d.prepare("SELECT * FROM fj_forms WHERE school_id = ?1 AND status = 'submitted' ORDER BY submitted_at DESC LIMIT 1").bind(schoolId).first();
  const clear = () => d.prepare('UPDATE fj_fin_alerts SET pending_form = NULL, pending_at = NULL, updated_at = ?3 WHERE school_id = ?1 AND pending_form = ?2').bind(schoolId, st.pending_form, now).run();
  if (!form) { await clear(); return { status: 'NOT_WAITING', sent: 0 }; }
  const [access, people] = await Promise.all([approvalsAccess(fb, schoolId), headFinance(fb, schoolId, now)]);
  if (!access || !people.length) {
    const r = { status: !access ? 'NO_APPROVALS_ACCESS' : 'NO_HEAD_FINANCE', sent: 0 };
    await clear(); await noteAlert(d, form.id, { at: now, ...r });
    return r;
  }
  // claim the alert (a cron and a submit at the same moment never both send)
  const claim = await d.prepare(`UPDATE fj_fin_alerts SET pending_form = NULL, pending_at = NULL, last_sent_at = ?2, day = ?3, sent_today = ?4, updated_at = ?2
    WHERE school_id = ?1 AND pending_form = ?5 AND COALESCE(last_sent_at, 0) = ?6`).bind(schoolId, now, gate.day, gate.sentToday + 1, st.pending_form, Number(st.last_sent_at || 0)).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { status: 'BUSY', sent: 0 };
  const waiting = await waitingApprovals(env, fb, schoolId);
  const sms = fomu.smsFor('finance', { schoolId, first: form.child_first, last: form.child_last, cls: form.cls, year: form.year, waiting });
  let sent = 0; let transient = 0; const out = [];
  for (const p of people) {
    const args = { schoolId, msisdn: p.phone, text: sms.text, ref: `fomufin:${form.id}`, seed: `somap-fomu-fin:${schoolId}:${now}:${p.phone}`, actor: 'auto:fomu-finance' };
    let r = await sendStaffSms(env, args).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
    for (const ms of QUICK_RETRY_MS) {
      if (!r || !QUICK_RETRY.includes(r.held)) break;
      await new Promise((res) => setTimeout(res, ms));
      r = await sendStaffSms(env, args).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
    }
    if (r && !r.held && !['REJECTED', 'NOT_ONE_PART', 'PHONE_DAILY_CAP', 'failed'].includes(r.status)) sent += 1;
    else if (r && r.held) transient += 1;
    out.push(r && (r.held || r.status));
  }
  if (!sent && transient) {
    // nothing left (no balance, gateway unsure): give the alert back to the cron, as if never sent
    await d.prepare(`UPDATE fj_fin_alerts SET pending_form = COALESCE(pending_form, ?2), pending_at = COALESCE(pending_at, ?3), last_sent_at = ?4,
      sent_today = MAX(sent_today - 1, 0), updated_at = ?3 WHERE school_id = ?1 AND last_sent_at = ?3`).bind(schoolId, form.id, now, st.last_sent_at ?? null).run();
  }
  const result = { status: sent ? 'SENT' : 'NOT_SENT', sent, to: people.length, waiting, detail: out };
  await noteAlert(d, form.id, { at: now, status: result.status, sent, waiting });
  return result;
}

/** SMS units an office user would spend now, and whether the wallet has them (shown before sending). */
async function walletCheck(env, schoolId) {
  const cfg = await getConfig(env.DB);
  const bucket = bucketForMode(cfg.mode);
  const balance = await getBalance(env.DB, schoolId, bucket);
  return { mode: cfg.mode, balance };
}

// ------------------------------------------------------------------ views
function filesOf(rows) {
  const out = {};
  for (const r of rows || []) out[r.kind === 'child_photo' ? 'child' : r.kind === 'parent_photo' ? 'parent' : 'medical'] = true;
  return out;
}
function viewOf(f, files, { office = false, desk = false } = {}) {
  const school = fomu.schoolConfig(f.school_id) || {};
  const data = parseJson(f.data || '{}', {});
  const helper = parseJson(f.helper || 'null', null);
  const out = {
    id: f.id, status: f.status, year: Number(f.year), cls: f.cls, classSw: fomu.classSw(f.cls), source: f.source,
    schoolId: f.school_id, school: { name: school.name, smsName: school.smsName, code: school.code, fee: school.fee, reg: school.reg, box: school.box, phones: school.phones, email: school.email, place: school.place, bank: school.bank },
    data, files: filesOf(files), nmbRef: f.nmb_ref || '', paidDate: f.paid_date || '', formNo: f.form_no || '',
    submittedAt: f.submitted_at || null, decidedAt: f.decided_at || null, rejections: Number(f.rejections || 0),
    returnNote: f.status === 'draft' && Number(f.rejections || 0) > 0 ? (f.decision_note || '') : '',
    head: f.ht_at ? { decision: f.ht_decision || '', remark: f.ht_remark || '', name: f.ht_name || '', at: f.ht_at } : null,
    helper: helper ? { name: helper.name, phone: fomu.localPhone(helper.phone) } : null,
    phoneMasked: maskPhone(f.phone), expiresAt: Number(f.expires_at), createdAt: Number(f.created_at), referral: f.referral || '',
  };
  if (office) {
    Object.assign(out, { key: f.key, link: 'https://' + fomu.linkFor(f.key), createdBy: f.created_by, decidedBy: f.decided_by || '', decisionNote: f.decision_note || '', joinedAt: f.joined_at || null, studentKey: f.student_key || '', views: Number(f.views || 0), smsPending: f.sms_pending || '' });
    out.phone = desk ? out.phoneMasked : fomu.localPhone(f.phone);
  }
  if (!office && out.data && out.data.financeAlert) { out.data = { ...out.data }; delete out.data.financeAlert; }
  if (desk && out.data && out.data.health) out.data = { ...out.data, health: { has: out.data.health.has, problem: out.data.health.has === 'yes' ? '(siri — ofisi ya admin)' : '' } };
  return out;
}

async function formByKey(env, request, key, ctx) {
  const d = db(env);
  const t = Date.now();
  const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  const who = await ipHash(request);
  const [guard, f] = await Promise.all([
    env.DB.prepare('SELECT fails FROM report_guard WHERE ip = ?1 AND window_start = ?2').bind(who, windowStart).first(),
    fomu.KEY_RE.test(key) ? d.prepare("SELECT * FROM fj_forms WHERE key = ?1 AND expires_at > ?2 AND status != 'expired'").bind(key, t).first() : Promise.resolve(null),
  ]);
  if (Number(guard?.fails || 0) >= MAX_FAILS_PER_WINDOW) throw new HttpError(429, 'TOO_MANY_TRIES', 'Majaribio mengi mno. Jaribu tena baada ya dakika 10.', 'Too many wrong keys.');
  if (!f) {
    const p = env.DB.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1').bind(who, windowStart).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else await p.catch(() => {});
    throw new HttpError(404, 'NOT_FOUND', 'Kiungo hiki hakipatikani au muda wake umekwisha.', 'Unknown or expired key.');
  }
  return f;
}

// ------------------------------------------------------------------ public endpoints
async function openShared(env, url, ctx, fb) {
  const code = s(url.searchParams.get('s'), 10);
  const schoolId = code ? fomu.schoolByCode(code) : fomu.DEFAULT_SCHOOL;
  if (!schoolId || !fomu.isOn(schoolId)) return json({ ok: false, code: 'FOMU_OFF', message: 'Fomu ya kujiunga ya shule hii haipo mtandaoni kwa sasa.' }, 404, PUBLIC_HEADERS);
  const year = fomu.joiningYear();
  const helper = await findHelper(fb, schoolId).catch(() => null);
  const bump1 = db(env).prepare('INSERT INTO fj_stats (school_id, year, opens) VALUES (?1, ?2, 1) ON CONFLICT(school_id, year) DO UPDATE SET opens = opens + 1').bind(schoolId, year).run();
  if (ctx && ctx.waitUntil) ctx.waitUntil(bump1.catch(() => {})); else await bump1.catch(() => {});
  const school = fomu.schoolConfig(schoolId);
  const finance = await financeFees(env, schoolId, year, { fb }).catch(() => null);
  return json({ ok: true, schoolId, year, school: { name: school.name, smsName: school.smsName, code: school.code, fee: school.fee, bank: school.bank, phones: school.phones, place: school.place },
    helper: helper ? { name: helper.name, phone: fomu.localPhone(helper.phone) } : null, finance }, 200, { ...PUBLIC_HEADERS, 'cache-control': 'public, max-age=60' });
}

async function startShared(env, request, body, fb, ctx) {
  const d = db(env);
  const t = Date.now();
  const generic = (extra = {}) => json({ ok: true, sent: true, message: 'Tumekutumia SMS yenye kiungo chako. Endelea kujaza kupitia kiungo hicho.', ...extra }, 200, PUBLIC_HEADERS);
  if (s(body.hp)) return generic(); // honeypot: bots see success, nothing happens
  if (Number(body.ms) > 0 && Number(body.ms) < 8000) throw new HttpError(400, 'TOO_FAST', 'Tafadhali jaza taarifa kwa utulivu, kisha bonyeza tena.', 'Filled too fast.');
  const schoolId = body.s ? fomu.schoolByCode(body.s) : fomu.DEFAULT_SCHOOL;
  if (!schoolId || !fomu.isOn(schoolId)) throw new HttpError(404, 'FOMU_OFF', 'Fomu ya kujiunga ya shule hii haipo mtandaoni kwa sasa.', 'Off.');
  const cls = fomu.canonClass(body.cls);
  const first = fomu.titleName(body.childFirst).slice(0, 40);
  const last = fomu.titleName(body.childLast).slice(0, 40);
  const phone = fomu.phoneOf(body.phone);
  if (!cls) throw new HttpError(400, 'BAD_CLASS', 'Chagua darasa.', 'Class required.');
  if (!first || !last) throw new HttpError(400, 'BAD_NAME', 'Andika jina la kwanza na la mwisho la mtoto.', 'Child names required.');
  if (!phone) throw new HttpError(400, 'BAD_PHONE', 'Namba ya simu si sahihi. Mfano: 0712 345 678.', 'Phone invalid.');
  const year = fomu.joiningYear(t);
  const helperP = helperFor(fb, schoolId, t); // read while the guards run
  const who = await ipHash(request);
  const phoneHash = await sha256Hex(`fj|${schoolId}|${phone}`);
  if (!(await bump(d, `ip:${who}`, HOUR, LIMITS.ipPerHour, t)) || !(await bump(d, `ipd:${who}`, DAY, LIMITS.ipPerDay, t))) {
    throw new HttpError(429, 'TOO_MANY', 'Fomu nyingi mno kutoka kwenye simu hii. Jaribu tena baadaye.', 'Rate limited (ip).');
  }
  // Same child again: send the existing personal link once more, only to the phone already on file.
  const { results: mine } = await d.prepare("SELECT id, child_first, child_last, status FROM fj_forms WHERE school_id = ?1 AND year = ?2 AND phone_hash = ?3 AND status != 'expired'")
    .bind(schoolId, year, phoneHash).all();
  const same = (mine || []).find((r) => fomu.upperName(r.child_first) === fomu.upperName(first));
  if (same) {
    if (same.status !== 'joined' && (await bump(d, `resend:${same.id}`, DAY, LIMITS.resendPerDay, t))) await queueSms(env, same.id, `link:${t}`, 'public:fomu', ctx);
    return generic();
  }
  if ((mine || []).length >= LIMITS.phoneOpenPerYear) throw new HttpError(429, 'TOO_MANY', 'Namba hii ina fomu nyingi tayari. Wasiliana na ofisi ya shule.', 'Rate limited (phone/year).');
  if (!(await bump(d, `ph:${phoneHash}`, DAY, LIMITS.phonePerDay, t))) throw new HttpError(429, 'TOO_MANY', 'SMS zimeshatumwa kwa namba hii leo. Jaribu kesho.', 'Rate limited (phone).');
  if (!(await bump(d, `shared:${schoolId}`, DAY, LIMITS.sharedPerDay, t))) throw new HttpError(429, 'TOO_MANY', 'Fomu za leo zimejaa. Jaribu kesho au wasiliana na ofisi.', 'Rate limited (school/day).');
  const helper = await helperP;
  const id = await createRow(d, { schoolId, year, cls, source: 'shared', first, last, phone, phoneHash, referral: s(body.referral, 40), helper, by: 'public', role: 'parent', t });
  const stats = d.prepare('INSERT INTO fj_stats (school_id, year, starts) VALUES (?1, ?2, 1) ON CONFLICT(school_id, year) DO UPDATE SET starts = starts + 1').bind(schoolId, year).run().catch(() => null);
  const send = queueSms(env, id, 'link:1', 'public:fomu', ctx);
  if (ctx && ctx.waitUntil) { ctx.waitUntil(Promise.all([stats, send])); } else { await Promise.all([stats, send]); }
  return generic();
}

async function createRow(d, { schoolId, year, cls, source, first, last, phone, phoneHash, referral, helper, by, role, t }) {
  const id = crypto.randomUUID();
  const data = cleanData({ child: { first, last } });
  for (let i = 0; i < 3; i++) {
    try {
      await d.prepare(`INSERT INTO fj_forms (id, key, school_id, year, cls, source, status, child_first, child_last, phone, phone_hash, data, referral, helper, created_by, created_role, created_at, updated_at, expires_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'draft', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17)`)
        .bind(id, newKey(), schoolId, year, cls, source, first, last, phone, phoneHash, JSON.stringify(data), referral || null, helper ? JSON.stringify(helper) : null, by, role, t, fomu.draftExpiryMs(year, t)).run();
      return id;
    } catch (err) {
      if (i === 2) throw err; // a key collision is the only expected failure: try a fresh key
    }
  }
  return id;
}

async function getForm(env, request, url, ctx) {
  const f = await formByKey(env, request, String(url.searchParams.get('k') || ''), ctx);
  const d = db(env);
  const t = Date.now();
  const [{ results: files }, finance] = await Promise.all([
    d.prepare('SELECT kind FROM fj_files WHERE form_id = ?1').bind(f.id).all(),
    financeFees(env, f.school_id, Number(f.year)).catch(() => null),
  ]);
  const p = d.prepare('UPDATE fj_forms SET views = views + 1, last_view_at = ?2 WHERE id = ?1').bind(f.id, t).run();
  if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else await p.catch(() => {});
  return json({ ok: true, form: viewOf(f, files), finance }, 200, PUBLIC_HEADERS);
}

function assertDraft(f) {
  if (f.status !== 'draft') throw new HttpError(409, 'LOCKED', f.status === 'submitted' ? 'Fomu imeshatumwa; inasubiri uthibitisho wa malipo.' : 'Fomu hii haiwezi kubadilishwa tena.', 'Form is not a draft.');
}

async function saveForm(env, request, body, ctx) {
  const f = await formByKey(env, request, String(body.k || ''), ctx);
  assertDraft(f);
  const d = db(env);
  const t = Date.now();
  const data = mergeData(f.data, body.data);
  const cls = body.cls ? fomu.canonClass(body.cls) : f.cls;
  if (!cls) throw new HttpError(400, 'BAD_CLASS', 'Chagua darasa.', 'Class required.');
  const c = data.child;
  await d.prepare(`UPDATE fj_forms SET data = ?2, cls = ?3, child_first = ?4, child_last = ?5, child_dob = ?6, child_key = ?7, draft_at = COALESCE(draft_at, ?8), updated_at = ?8
    WHERE id = ?1 AND status = 'draft'`)
    .bind(f.id, JSON.stringify(data), cls, fomu.titleName(c.first) || f.child_first, fomu.titleName(c.last) || f.child_last, c.dob || null, fomu.childKey(c.first || f.child_first, c.last || f.child_last, c.dob), t).run();
  return json({ ok: true, savedAt: t }, 200, PUBLIC_HEADERS);
}

async function putFile(env, request, url, ctx) {
  const f = await formByKey(env, request, String(url.searchParams.get('k') || ''), ctx);
  assertDraft(f);
  const kind = String(url.searchParams.get('kind') || '');
  if (!FILE_KINDS[kind]) throw new HttpError(400, 'BAD_KIND', 'Aina ya faili si sahihi.', 'Bad kind.');
  const mime = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!FILE_TYPES.includes(mime) || (kind !== 'medical' && mime === 'application/pdf')) throw new HttpError(415, 'BAD_TYPE', 'Weka picha (JPG/PNG) au PDF ya cheti.', 'Unsupported type.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, 'EMPTY', 'Faili ni tupu.', 'Empty.');
  if (bytes.length > FILE_KINDS[kind]) throw new HttpError(413, 'TOO_LARGE', 'Faili ni kubwa mno. Piga picha upya au punguza ukubwa.', 'File too large.');
  const t = Date.now();
  await db(env).prepare(`INSERT INTO fj_files (form_id, kind, mime, size, bytes, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(form_id, kind) DO UPDATE SET mime = excluded.mime, size = excluded.size, bytes = excluded.bytes, updated_at = excluded.updated_at`)
    .bind(f.id, kind, mime, bytes.length, bytes, t).run();
  return json({ ok: true, kind, size: bytes.length }, 200, PUBLIC_HEADERS);
}

async function fileResponse(env, formId, kind) {
  if (!FILE_KINDS[kind]) throw new HttpError(400, 'BAD_KIND', 'Aina ya faili si sahihi.', 'Bad kind.');
  const row = await db(env).prepare('SELECT mime, bytes FROM fj_files WHERE form_id = ?1 AND kind = ?2').bind(formId, kind).first();
  if (!row) throw new HttpError(404, 'NO_FILE', 'Faili halipo.', 'No file.');
  const bytes = row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes);
  return new Response(bytes, { status: 200, headers: { 'content-type': row.mime, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' } });
}

async function getFile(env, request, url, ctx) {
  const f = await formByKey(env, request, String(url.searchParams.get('k') || ''), ctx);
  return fileResponse(env, f.id, String(url.searchParams.get('kind') || ''));
}

/** Duplicate child in the same school and year (other forms that are not expired). */
async function childClash(d, f, data) {
  const c = data.child || {};
  const { results } = await d.prepare("SELECT id, status, child_first, child_last, child_dob, phone_hash, form_no FROM fj_forms WHERE school_id = ?1 AND year = ?2 AND id != ?3 AND status IN ('submitted', 'approved', 'joined')")
    .bind(f.school_id, f.year, f.id).all();
  let possible = null;
  for (const r of results || []) {
    const m = fomu.childMatch({ first: c.first, last: c.last, dob: c.dob, phone: f.phone_hash }, { first: r.child_first, last: r.child_last, dob: r.child_dob, phone: r.phone_hash });
    if (m === 'strong') return { strong: r };
    if (m === 'possible' && !possible) possible = r;
  }
  return { possible };
}

async function submitForm(env, request, body, ctx, fb) {
  const f = await formByKey(env, request, String(body.k || ''), ctx);
  assertDraft(f);
  const d = db(env);
  const t = Date.now();
  const data = mergeData(f.data, body.data || parseJson(f.data, {}));
  const cls = body.cls ? fomu.canonClass(body.cls) : f.cls;
  const { results: files } = await d.prepare('SELECT kind FROM fj_files WHERE form_id = ?1').bind(f.id).all();
  const miss = fomu.missing({ ...data, cls }, filesOf(files), { forSubmit: true });
  if (miss.length) throw new HttpError(400, 'INCOMPLETE', `Bado: ${miss.map((m) => m.label).join(', ')}.`, 'Form incomplete.', { missing: miss });
  const problem = fomu.refProblem(body.nmbRef);
  if (problem) throw new HttpError(400, 'BAD_REF', problem, 'Bad reference.');
  const ref = fomu.normRef(body.nmbRef);
  if ((data.rejectedRefs || []).includes(ref)) throw new HttpError(409, 'REF_REJECTED', 'Namba hii ya kumbukumbu haikuonekana NMB. Hakikisha kwenye slip yako na uandike namba sahihi.', 'Reference was rejected before.');
  const paidDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.paidDate || '')) ? String(body.paidDate) : '';
  if (!paidDate || paidDate > fomu.isoDay(t + DAY)) throw new HttpError(400, 'BAD_DATE', 'Weka tarehe uliyolipa.', 'Paid date required.');
  const clash = await childClash(d, f, data);
  const helper = parseJson(f.helper || 'null', null);
  const call = helper ? ` Piga ${fomu.titleName(String(helper.name || '').split(' ')[0])} ${fomu.localPhone(helper.phone)}.` : '';
  if (clash.strong) throw new HttpError(409, 'CHILD_HAS_FORM', `Mtoto huyu ana fomu ya ${f.year} tayari${clash.strong.form_no ? ` (${clash.strong.form_no})` : ''}. Hakuna haja ya kulipa tena.${call}`, 'Child already has a form this year.');
  data.flags = clash.possible ? { possibleDuplicate: clash.possible.form_no || clash.possible.id } : undefined;
  if (!data.flags) delete data.flags;
  data.pledgeAt = t;
  const c = data.child;
  try {
    const r = await d.prepare(`UPDATE fj_forms SET status = 'submitted', data = ?2, cls = ?3, nmb_ref = ?4, nmb_ref_norm = ?5, paid_date = ?6, submitted_at = ?7, updated_at = ?7,
      child_first = ?8, child_last = ?9, child_dob = ?10, child_key = ?11, draft_at = COALESCE(draft_at, ?7) WHERE id = ?1 AND status = 'draft'`)
      .bind(f.id, JSON.stringify(data), cls, s(body.nmbRef, 40), ref, paidDate, t, fomu.titleName(c.first), fomu.titleName(c.last), c.dob, fomu.childKey(c.first, c.last, c.dob)).run();
    if (Number(r.meta?.changes || 0) !== 1) throw new HttpError(409, 'LOCKED', 'Fomu imeshatumwa.', 'Already submitted.');
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (/UNIQUE/i.test(String(err && err.message))) throw new HttpError(409, 'REF_USED', `Namba hii ya kumbukumbu imeshatumika kwenye fomu nyingine.${call}`, 'Reference already used.');
    throw err;
  }
  if (fb) {
    const alert = financeAlert(env, fb, f.id).catch(() => null);
    if (ctx && ctx.waitUntil) ctx.waitUntil(alert); else await alert;
  }
  return json({ ok: true, status: 'submitted' }, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ office endpoints
async function loadForm(env, staff, id) {
  const f = await db(env).prepare('SELECT * FROM fj_forms WHERE id = ?1 AND school_id = ?2').bind(s(id, 60), staff.schoolId).first();
  if (!f) throw new HttpError(404, 'NO_FORM', 'Fomu haipo.', 'Form not found.');
  return f;
}

async function officeCreate(env, staff, body, fb, ctx) {
  const d = db(env);
  const t = Date.now();
  const cls = fomu.canonClass(body.cls);
  const first = fomu.titleName(body.childFirst).slice(0, 40);
  const last = fomu.titleName(body.childLast).slice(0, 40);
  const phone = fomu.phoneOf(body.phone);
  if (!cls) throw new HttpError(400, 'BAD_CLASS', 'Chagua darasa.', 'Class required.');
  if (!first || !last) throw new HttpError(400, 'BAD_NAME', 'Andika jina la kwanza na la mwisho la mtoto.', 'Child names required.');
  if (!phone) throw new HttpError(400, 'BAD_PHONE', 'Namba ya simu ya mzazi si sahihi.', 'Phone invalid.');
  const year = fomu.joiningYear(t);
  if (body.year && Number(body.year) !== year) throw new HttpError(409, 'YEAR_CHANGED', `Fomu za sasa ni za mwaka ${year}. Fungua ukurasa upya.`, 'Joining year changed.');
  const phoneHash = await sha256Hex(`fj|${staff.schoolId}|${phone}`);
  const helperP = helperFor(fb, staff.schoolId, t); // read while the checks run
  const existing = await d.prepare("SELECT id, form_no, status, child_first, child_last FROM fj_forms WHERE school_id = ?1 AND year = ?2 AND phone_hash = ?3 AND status != 'expired'")
    .bind(staff.schoolId, year, phoneHash).all();
  const dup = (existing.results || []).find((r) => fomu.upperName(r.child_first) === fomu.upperName(first) && fomu.upperName(r.child_last) === fomu.upperName(last));
  if (dup) throw new HttpError(409, 'CHILD_HAS_FORM', `Fomu ipo tayari${dup.form_no ? `: ${dup.form_no}` : ' (bado haijalipiwa)'}. Tumia "Tuma tena" badala ya fomu mpya.`, 'Form exists.', { id: dup.id });
  if (staff.isDesk && !(await bump(d, `desk:${staff.schoolId}`, DAY, LIMITS.deskPerDay, t))) throw new HttpError(429, 'TOO_MANY', 'Fomu za leo kutoka ofisini zimefika kikomo. Jaribu kesho.', 'Desk daily cap.');
  const assisted = body.assisted === true;
  if (!assisted) {
    const w = await walletCheck(env, staff.schoolId);
    if (w.balance < 1) throw new HttpError(402, 'INSUFFICIENT_BALANCE', `Salio la SMS halitoshi (salio ${w.balance}). Wasiliana na SoMAp kununua SMS.`, 'No SMS credit.', { balance: w.balance });
  }
  const helper = await helperP;
  const id = await createRow(d, { schoolId: staff.schoolId, year, cls, source: assisted ? 'assisted' : 'office', first, last, phone, phoneHash, referral: '', helper, by: staff.email, role: staff.role, t });
  const sms = assisted ? null : await queueSms(env, id, 'link:1', staff.email, ctx);
  const f = await d.prepare('SELECT * FROM fj_forms WHERE id = ?1').bind(id).first();
  return { ok: true, form: viewOf(f, [], { office: true, desk: staff.isDesk }), sms };
}

async function officeList(env, staff, url) {
  const year = Number(url.searchParams.get('year')) || fomu.joiningYear();
  const { results } = await db(env).prepare(`SELECT f.*, (SELECT group_concat(kind) FROM fj_files WHERE form_id = f.id) AS kinds FROM fj_forms f
    WHERE f.school_id = ?1 AND f.year = ?2 ORDER BY COALESCE(f.submitted_at, f.created_at) DESC LIMIT 1000`).bind(staff.schoolId, year).all();
  const stats = await db(env).prepare('SELECT opens, starts FROM fj_stats WHERE school_id = ?1 AND year = ?2').bind(staff.schoolId, year).first();
  const forms = (results || []).map((f) => {
    const v = viewOf(f, String(f.kinds || '').split(',').filter(Boolean).map((kind) => ({ kind })), { office: true, desk: staff.isDesk });
    if (staff.isDesk) v.data = { child: v.data.child, parent: { first: v.data.parent?.first, last: v.data.parent?.last, relation: v.data.parent?.relation } };
    return v;
  });
  const count = (st) => forms.filter((x) => x.status === st).length;
  const w = await walletCheck(env, staff.schoolId).catch(() => null);
  return { ok: true, year, role: staff.role, isDesk: Boolean(staff.isDesk), canApprove: staff.role === 'admin' || staff.isHq, canRemark: staff.role === 'head_teacher' || staff.isHq,
    funnel: { opens: Number(stats?.opens || 0), starts: Number(stats?.starts || 0), drafts: count('draft'), waiting: count('submitted'), approved: count('approved'), joined: count('joined'), rejected: forms.filter((x) => x.rejections > 0).length },
    wallet: w, forms };
}

async function officeForm(env, staff, url) {
  const f = await loadForm(env, staff, url.searchParams.get('id'));
  const { results: files } = await db(env).prepare('SELECT kind FROM fj_files WHERE form_id = ?1').bind(f.id).all();
  return { ok: true, form: viewOf(f, files, { office: true, desk: staff.isDesk }) };
}

async function officeFile(env, staff, url) {
  const f = await loadForm(env, staff, url.searchParams.get('id'));
  const kind = String(url.searchParams.get('kind') || '');
  if (staff.isDesk && kind === 'medical') throw new HttpError(403, 'PRIVATE', 'Cheti cha daktari kinaonwa na admin pekee.', 'Medical file is admin-only.');
  return fileResponse(env, f.id, kind);
}

async function officeDecide(env, staff, body, ctx) {
  if (!(staff.isHq || (staff.role === 'admin' && !staff.isDesk))) throw new HttpError(403, 'ADMIN_ONLY', 'Uthibitisho wa fomu ni wa admin pekee (approvals).', 'Admin only.');
  const d = db(env);
  const f = await loadForm(env, staff, body.id);
  const t = Date.now();
  const action = String(body.action || '');
  if (f.status !== 'submitted') {
    if (action === 'approve' && f.status === 'approved') return { ok: true, already: true, formNo: f.form_no, status: f.status };
    throw new HttpError(409, 'NOT_WAITING', 'Fomu hii haisubiri uthibitisho tena.', 'Form is not waiting.');
  }
  const school = fomu.schoolConfig(f.school_id);
  if (action === 'approve') {
    const data = parseJson(f.data || '{}', {});
    data.office = { approverName: s(body.approverName || staff.name, 80), approverTitle: s(body.approverTitle || 'Admin', 40), approvedAt: t };
    // The number is given here and only here, in one transaction: two approvals can never share a number.
    await d.batch([
      d.prepare('INSERT OR IGNORE INTO fj_counters (school_id, year, last) VALUES (?1, ?2, 0)').bind(f.school_id, f.year),
      d.prepare("UPDATE fj_counters SET last = last + 1 WHERE school_id = ?1 AND year = ?2 AND EXISTS (SELECT 1 FROM fj_forms WHERE id = ?3 AND status = 'submitted')").bind(f.school_id, f.year, f.id),
      d.prepare(`UPDATE fj_forms SET status = 'approved', form_seq = (SELECT last FROM fj_counters WHERE school_id = ?2 AND year = ?3),
          form_no = ?4 || printf('%04d', (SELECT last FROM fj_counters WHERE school_id = ?2 AND year = ?3)),
          decided_at = ?5, decided_by = ?6, decision_note = ?7, data = ?8, expires_at = ?9, updated_at = ?5
        WHERE id = ?1 AND status = 'submitted'`).bind(f.id, f.school_id, f.year, `${school.code}-FJ-${Number(f.year)}-`, t, staff.email, s(body.note, 200) || null, JSON.stringify(data), fomu.approvedExpiryMs(f.year, t)),
    ]);
    const now = await d.prepare('SELECT * FROM fj_forms WHERE id = ?1').bind(f.id).first();
    if (now.status !== 'approved') throw new HttpError(409, 'NOT_WAITING', 'Fomu hii imeshashughulikiwa na mtu mwingine.', 'Lost the race.');
    const sms = await queueSms(env, f.id, 'approved:1', staff.email, ctx);
    return { ok: true, status: 'approved', formNo: now.form_no, form: viewOf(now, [], { office: true }), sms };
  }
  if (action === 'reject') {
    const note = s(body.note, 200);
    if (note.length < 3) throw new HttpError(400, 'NEED_REASON', 'Andika sababu ya kukataa.', 'Reason required.');
    const data = parseJson(f.data || '{}', {});
    data.rejectedRefs = Array.from(new Set([...(data.rejectedRefs || []), f.nmb_ref_norm])).slice(-5);
    const n = Number(f.rejections || 0) + 1;
    // Back to "waiting for reference"; the reference is released; no more draft reminders after a reference was entered.
    const r = await d.prepare(`UPDATE fj_forms SET status = 'draft', nmb_ref = NULL, nmb_ref_norm = NULL, paid_date = NULL, submitted_at = NULL, rejections = ?2,
        decided_at = ?3, decided_by = ?4, decision_note = ?5, data = ?6, reminders = 2, updated_at = ?3 WHERE id = ?1 AND status = 'submitted'`)
      .bind(f.id, n, t, staff.email, note, JSON.stringify(data)).run();
    if (Number(r.meta?.changes || 0) !== 1) throw new HttpError(409, 'NOT_WAITING', 'Fomu hii imeshashughulikiwa na mtu mwingine.', 'Lost the race.');
    const sms = await queueSms(env, f.id, `rejected:${n}`, staff.email, ctx);
    return { ok: true, status: 'draft', sms };
  }
  throw new HttpError(400, 'BAD_ACTION', 'Chagua kuthibitisha au kukataa.', 'action must be approve or reject.');
}

async function officeRemark(env, staff, body) {
  if (!(staff.isHq || staff.role === 'head_teacher')) throw new HttpError(403, 'HEAD_ONLY', 'Maoni haya ni ya mwalimu mkuu pekee.', 'Head teacher only.');
  const f = await loadForm(env, staff, body.id);
  if (!['approved', 'joined'].includes(f.status)) throw new HttpError(409, 'NOT_APPROVED', 'Maoni huandikwa baada ya fomu kuthibitishwa.', 'Form not approved.');
  const decision = ['kubaliwa', 'kataliwa'].includes(body.decision) ? body.decision : '';
  if (!decision) throw new HttpError(400, 'NEED_DECISION', 'Chagua: amekubaliwa au hajakubaliwa.', 'Decision required.');
  const t = Date.now();
  await db(env).prepare('UPDATE fj_forms SET ht_decision = ?2, ht_remark = ?3, ht_name = ?4, ht_at = ?5, updated_at = ?5 WHERE id = ?1')
    .bind(f.id, decision, s(body.remark, 300), s(staff.name, 80), t).run();
  return { ok: true, at: t };
}

async function officeJoined(env, staff, body) {
  if (!(staff.isHq || ['admin', 'accountant', 'secretary'].includes(staff.role))) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa.', 'Not allowed.');
  const f = await loadForm(env, staff, body.id);
  if (f.status === 'joined') return { ok: true, already: true };
  if (f.status !== 'approved') throw new HttpError(409, 'NOT_APPROVED', 'Fomu hii bado haijathibitishwa.', 'Form not approved.');
  const t = Date.now();
  // The parent's phone is deleted once the child has joined (the school now has it on the student record).
  await db(env).prepare("UPDATE fj_forms SET status = 'joined', joined_at = ?2, student_key = ?3, phone = NULL, sms_pending = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'approved'")
    .bind(f.id, t, s(body.studentKey, 80) || null).run();
  return { ok: true, joinedAt: t };
}

async function officeResend(env, staff, body, ctx) {
  const d = db(env);
  const f = await loadForm(env, staff, body.id);
  const t = Date.now();
  if (!f.phone || !['draft', 'approved'].includes(f.status)) throw new HttpError(409, 'CANNOT_RESEND', 'Hakuna SMS ya kutuma tena kwa fomu hii.', 'Nothing to resend.');
  if (!(await bump(d, `resend:${f.id}`, DAY, LIMITS.resendPerDay, t))) throw new HttpError(429, 'TOO_MANY', 'SMS ya fomu hii imeshatumwa mara 2 leo.', 'Resend cap.');
  const w = await walletCheck(env, staff.schoolId);
  if (w.balance < 1) throw new HttpError(402, 'INSUFFICIENT_BALANCE', `Salio la SMS halitoshi (salio ${w.balance}).`, 'No SMS credit.', { balance: w.balance });
  const sms = await queueSms(env, f.id, f.status === 'approved' ? `approved:r${t}` : `link:${t}`, staff.email, ctx);
  return { ok: true, sms };
}

// ------------------------------------------------------------------ routing
export async function handleFomu(request, env, ctx, fb, url, path, method) {
  if (path === '/fj/open' && method === 'GET') return openShared(env, url, ctx, fb);
  if (path === '/fj' && method === 'GET') return getForm(env, request, url, ctx);
  if (path === '/fj/file' && method === 'GET') return getFile(env, request, url, ctx);
  if (path === '/fj/file' && method === 'POST') return putFile(env, request, url, ctx);
  if (method === 'POST' && ['/fj/start', '/fj/save', '/fj/submit'].includes(path)) {
    const body = await readJson(request, 65536);
    if (path === '/fj/start') return startShared(env, request, body, fb, ctx);
    if (path === '/fj/save') return saveForm(env, request, body, ctx);
    return submitForm(env, request, body, ctx, fb);
  }
  if (path.startsWith('/fj/office/')) {
    const body = method === 'POST' ? await readJson(request, 65536) : {};
    const schoolId = s(body.schoolId || url.searchParams.get('school'), 80);
    const staff = await officeStaff(request, env, fb, schoolId, body.desk || url.searchParams.get('desk'));
    staff.schoolId = schoolId;
    const op = path.slice('/fj/office/'.length);
    if (method === 'GET' && op === 'list') return json(await officeList(env, staff, url));
    if (method === 'GET' && op === 'form') return json(await officeForm(env, staff, url));
    if (method === 'GET' && op === 'file') return officeFile(env, staff, url);
    if (method === 'POST' && op === 'create') return json(await officeCreate(env, staff, body, fb, ctx));
    if (method === 'POST' && op === 'decide') return json(await officeDecide(env, staff, body, ctx));
    if (method === 'POST' && op === 'remark') return json(await officeRemark(env, staff, body));
    if (method === 'POST' && op === 'joined') return json(await officeJoined(env, staff, body));
    if (method === 'POST' && op === 'resend') return json(await officeResend(env, staff, body, ctx));
  }
  throw new HttpError(404, 'NOT_FOUND', 'Haipo.', 'Not found.');
}

// ------------------------------------------------------------------ cron (every 10 minutes)
export async function runFomu(env, now = Date.now(), fb = null) {
  if (!env.FOMU) return { skipped: 'NO_FOMU' };
  const d = env.FOMU;
  const out = { retried: 0, reminders: 0, expired: 0, financeAlerts: 0 };
  // 1. SMS that could not go at once (no balance, gateway unsure, daily limit).
  const { results: pending } = await d.prepare('SELECT id FROM fj_forms WHERE sms_pending IS NOT NULL AND sms_tries < ?1 LIMIT 20').bind(MAX_TRIES).all();
  for (const r of pending || []) { await sendPending(env, r.id).catch(() => null); out.retried += 1; }
  // 2. Draft reminders: at most 2, never after a reference, 09:00–18:00 Tanzania time.
  const { results: drafts } = await d.prepare(`SELECT id, status, nmb_ref_norm, reminders, last_reminder_at, draft_at, created_at, expires_at FROM fj_forms
    WHERE status = 'draft' AND nmb_ref_norm IS NULL AND reminders < 2 AND phone IS NOT NULL AND sms_pending IS NULL AND expires_at > ?1 AND COALESCE(draft_at, created_at) <= ?2 LIMIT 50`)
    .bind(now, now - 48 * HOUR).all();
  for (const f of drafts || []) {
    const due = fomu.reminderDue(f, now);
    if (!due) continue;
    const claim = await d.prepare(`UPDATE fj_forms SET reminders = ?2, last_reminder_at = ?3, sms_pending = ?4, sms_tries = 0, updated_at = ?3
      WHERE id = ?1 AND reminders = ?5 AND status = 'draft' AND nmb_ref_norm IS NULL AND sms_pending IS NULL`).bind(f.id, due.n, now, `reminder:${due.n}`, due.n - 1).run();
    if (Number(claim.meta?.changes || 0) !== 1) continue;
    await sendPending(env, f.id).catch(() => null);
    out.reminders += 1;
  }
  // 2b. Head of Finance alerts held by the batch hour, the daily cap or the night (sent at 06:00).
  if (fb) {
    const { results: held } = await d.prepare('SELECT school_id FROM fj_fin_alerts WHERE pending_form IS NOT NULL LIMIT 20').all();
    for (const h of held || []) {
      const r = await flushFinance(env, fb, h.school_id, now).catch(() => null);
      if (r && r.status === 'SENT') out.financeAlerts += 1;
    }
  }
  // 3. Expiry: unpaid drafts go completely; other forms lose the phone and files.
  const gone = await d.batch([
    d.prepare("DELETE FROM fj_files WHERE form_id IN (SELECT id FROM fj_forms WHERE expires_at < ?1 AND status != 'joined')").bind(now),
    d.prepare("DELETE FROM fj_forms WHERE expires_at < ?1 AND status = 'draft'").bind(now),
    d.prepare("UPDATE fj_forms SET status = 'expired', phone = NULL, sms_pending = NULL, updated_at = ?1 WHERE expires_at < ?1 AND status IN ('submitted', 'approved')").bind(now),
    d.prepare("UPDATE fj_forms SET phone = NULL WHERE status IN ('joined', 'expired') AND phone IS NOT NULL").bind(),
    d.prepare('DELETE FROM fj_files WHERE form_id IN (SELECT id FROM fj_forms WHERE status = ?1 AND joined_at < ?2)').bind('joined', now - 60 * DAY),
    d.prepare('DELETE FROM fj_guard WHERE window_start < ?1').bind(now - 2 * DAY),
  ]);
  out.expired = Number(gone[1]?.meta?.changes || 0) + Number(gone[2]?.meta?.changes || 0);
  return out;
}
