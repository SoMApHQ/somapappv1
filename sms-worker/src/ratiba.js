// Ratiba — scheduled automatic sends. Fully automatic once a send's switch is on (no OK per send, no holds for
// logins or snapshot age). The Worker builds everything itself at send time:
//   families  = the learners finance.html itself lists (its uploaded snapshots: names, class, carry, parent phones),
//               one SMS per parent phone; new learners are included as soon as finance.html has listed them;
//   links     = the family's plan link (/mp/) or statement link (/s/); an existing link keeps its key;
//   statuses  = shared/statement_core.js statusOf re-computed WITH THE SEND TIME from each child's exact status input
//               (the same function and data proven equal to finance.html for every 2027 learner).
// Sends (per school switch, Mawasiliano "Ratiba" card / HQ page):
//   plan_choice       one time, at its set time: "Chagua jinsi ya kulipa ada" to every family.
//   statement         one time, at its set time: "Taarifa ya malipo" to every family that owes anything.
//   statement_weekly  every Friday 15:00: "Taarifa ya malipo" to every family with something due now.
// Safety (every send): daily cap per send, school daily limit, the WHOLE send's SMS checked and reserved from the
// wallet before the first one (too low = nothing sent + SMS with the shortfall), summary SMS after each send.
import core from '../../shared/sms_core.js';
import { dropFailedTwice } from './failguard.js';
import { agesOf, gate } from './amounts.js';
import adaCore from '../../shared/ada_core.js';
import stCore from '../../shared/statement_core.js';
import planChoice from '../../shared/plan_choice.js';
import fomuCore from '../../shared/fomu_core.js';
import adaFees from '../../shared/ada_fees.js';
import { HttpError } from './http.js';
import { bucketForMode, credit, debit, getBalance, getConfig, getSchoolSettings } from './db.js';
import { MAX_CHUNK, dispatchChunk, loadChunk, prefixRuleFor, resolveSender, schoolPrefixes, unitsUsedToday, validateItems } from './send.js';
import { newKey } from './reports.js';
import { createFirebaseReader } from './firebase.js';
import { sendOneSms } from './one_sms.js';
import { normalizeRole, sha256Hex, uuidFromString } from './util.js';

const EAT = 3 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
const CHUNKS_PER_RUN = 2;
const WEEKLY = { dow: 5, hour: 15 }; // Friday 15:00 (Tanzania time)
export const KINDS = {
  plan_choice: { label: 'Mpango wa ada (wazazi wote)', purpose: 'mpango', oneOff: true },
  statement: { label: 'Taarifa ya malipo (wote wenye salio)', purpose: 'fee_reminder', oneOff: true, filter: 'balance' },
  statement_weekly: { label: 'Taarifa ya malipo (kila Ijumaa 15:00, wanaodaiwa sasa)', purpose: 'fee_reminder', oneOff: false, filter: 'overdue' },
};
export const SWITCHES = Object.keys(KINDS);
export const DEFAULT_CAP = 1200; // Ratiba "kikomo cha siku" per switch when none is saved (editable on the Ratiba card).
const REASON_SW = { LOW_BALANCE: 'salio la SMS halitoshi', OVER_CAP: 'ni zaidi ya kikomo cha siku', DAILY_LIMIT: 'kikomo cha SMS cha leo kimefika', LIVE_LOCKED: 'SMS halisi zimezimwa', NO_SENDER: 'hakuna jina la mtumaji', NO_FAMILIES: 'hakuna familia (fungua finance.html mara moja)', FEES_PENDING: 'ada za darasa bado hazijaidhinishwa', OLD_AMOUNTS: 'viwango si vya leo' };
const s = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const eatParts = (ms) => { const d = new Date(ms + EAT); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), dow: d.getUTCDay() }; };
const eatAt = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h, min) - EAT;
const hhmm = (ms) => { const d = new Date(ms + EAT); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const nowOf = (env) => Number(env && env.RATIBA_NOW) || Date.now();

/** The Friday 15:00 of this week if not yet past by more than 30 minutes, else next week's (Tanzania time). */
export function nextWeekly(now) {
  const p = eatParts(now);
  let t = eatAt(p.y, p.m, p.d, WEEKLY.hour) + ((WEEKLY.dow - p.dow + 7) % 7) * DAY;
  if (t < now - 30 * 60 * 1000) t += 7 * DAY;
  return t;
}

// ------------------------------------------------------------------ settings
async function settingsOf(db, schoolId) {
  const { results } = await db.prepare('SELECT * FROM rt_settings WHERE school_id = ?1').bind(schoolId).all();
  return Object.fromEntries((results || []).map((r) => [r.kind, r]));
}
async function alertPhoneOf(db, schoolId) {
  const r = await db.prepare("SELECT alert_phone FROM rt_settings WHERE school_id = ?1 AND alert_phone IS NOT NULL AND alert_phone != '' LIMIT 1").bind(schoolId).first();
  return r ? r.alert_phone : '';
}
function assertAdmin(staff, schoolId) {
  if (staff.isHq) return;
  if (!(staff.belongs && staff.schoolId === schoolId && normalizeRole(staff.role) === 'admin')) throw new HttpError(403, 'ADMIN_ONLY', 'Ratiba ni ya admin wa shule pekee.', 'Admin only.');
}
export async function saveSettings(env, staff, body) {
  const key = s(body.kind, 30);
  const sid = s(body.schoolId || staff.schoolId, 80);
  assertAdmin(staff, sid);
  if (!SWITCHES.includes(key)) throw new HttpError(400, 'BAD_KIND', 'Aina si sahihi.', 'Bad kind.');
  const cap = Math.max(1, Math.min(5000, Math.round(Number(body.dailyCap) || DEFAULT_CAP)));
  let phone = '';
  if (body.alertPhone) { const p = core.normalizeTzPhone(body.alertPhone); if (p.status !== 'VALID') throw new HttpError(400, 'BAD_PHONE', 'Namba ya tahadhari si sahihi.', 'Bad alert phone.'); phone = p.msisdn; }
  const setTime = body.nextAt !== undefined && KINDS[key].oneOff;
  const nextAt = setTime ? (Number(body.nextAt) || null) : null;
  if (nextAt && (nextAt < Date.now() - 60000 || nextAt > Date.now() + 90 * DAY)) throw new HttpError(400, 'BAD_TIME', 'Muda si sahihi.', 'Bad time.');
  await env.DB.prepare(`INSERT INTO rt_settings (school_id, kind, enabled, daily_cap, alert_phone, next_at, year, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT(school_id, kind) DO UPDATE SET enabled = excluded.enabled, daily_cap = excluded.daily_cap, alert_phone = COALESCE(NULLIF(excluded.alert_phone, ''), rt_settings.alert_phone),
      next_at = CASE WHEN ?10 = 1 THEN excluded.next_at ELSE rt_settings.next_at END, year = COALESCE(excluded.year, rt_settings.year), updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(sid, key, body.enabled ? 1 : 0, cap, phone, nextAt, Number(body.year) || null, staff.email, Date.now(), setTime ? 1 : 0).run();
  return { ok: true };
}

// ------------------------------------------------------------------ families from finance.html's snapshots
async function feeYearOf(db, schoolId, now, wanted) {
  if (wanted) return Number(wanted);
  // The newest fee year finance.html uploaded recently (December: next year's statement).
  const r = await db.prepare('SELECT MAX(year) AS y FROM st_snapshots WHERE school_id = ?1 AND brief IS NOT NULL AND made_at > ?2').bind(schoolId, now - 45 * DAY).first();
  return r && r.y ? Number(r.y) : eatParts(now).y;
}
// Children held out of every automatic send (e.g. early-offer payers until their per-child 2027 fee is APPROVED).
// A hold with an expected fee is released by itself once Finance holds that fee for the child (approved override).
async function heldOf(env, schoolId, year) {
  const db = env.DB;
  const { results } = await db.prepare('SELECT student_id, fee FROM rt_holds WHERE school_id = ?1 AND year = ?2 AND released_at IS NULL').bind(schoolId, year).all().catch(() => ({ results: [] }));
  const held = new Set();
  if (!results || !results.length) return held;
  const fb = createFirebaseReader(env);
  const pre = schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`;
  for (const h of results) {
    let released = false;
    if (Number(h.fee) > 0) {
      for (const p of [`${pre}studentFees/${year}/${h.student_id}`, `${pre}finance/${year}/studentFees/${h.student_id}`]) {
        const v = await fb.get(p).catch(() => null);
        if (v && Number(v.feePerYear) === Number(h.fee)) { released = true; break; }
      }
    }
    if (released) await db.prepare('UPDATE rt_holds SET released_at = ?4 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, year, h.student_id, Date.now()).run();
    else held.add(h.student_id);
  }
  return held;
}
async function familiesOf(db, schoolId, year, held = new Set()) {
  const { results } = await db.prepare('SELECT student_id, adm, brief, made_at, checked_at, needs FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND brief IS NOT NULL').bind(schoolId, year).all();
  const fam = new Map();
  const made = (results || []).map((r) => Number(r.made_at) || 0);
  fam.rows = results || [];
  fam.ages = { o: made.length ? Math.min(...made) : null, n: made.length ? Math.max(...made) : null, c: made.length };
  for (const r of results || []) {
    if (held.has(r.student_id)) continue;
    const b = JSON.parse(r.brief);
    if (!b.si || !Array.isArray(b.phones)) continue;
    const child = { studentId: r.student_id, adm: r.adm, name: b.name || adaCore.firstNameOf(b.fullName), fullName: b.fullName, cls: b.cls, carry: b.carry, si: b.si };
    for (const p of b.phones) { if (!fam.has(p)) fam.set(p, []); fam.get(p).push(child); }
  }
  return fam;
}
async function upsertLinks(db, table, schoolId, year, prefix, fam, now) {
  const expiresAt = table === 'st_links' ? Date.UTC(year + 1, 0, 31, 20, 59, 59, 999) : adaCore.expiryMs(year);
  const rows = [];
  for (const [msisdn, children] of fam) {
    const hash = (await sha256Hex(`${prefix}|${schoolId}|${year}|${msisdn}`)).slice(0, 32);
    const kids = table === 'st_links'
      ? children.map((c) => ({ studentId: c.studentId, adm: c.adm || '', name: c.name, cls: c.cls }))
      : children.map((c) => { const st = stCore.statusOf(c.si, now); return { studentId: c.studentId, name: c.name, cls: c.cls, ...(st.carryLeft > 0 && c.carry ? { carry: { amount: st.carryLeft, fromYear: c.carry.fromYear, asOf: now } } : {}) }; });
    rows.push({ key: newKey(), ref: hash, phone: msisdn, children: JSON.stringify(kids) });
  }
  const keyOf = new Map();
  for (let i = 0; i < rows.length; i += 200) {
    const part = rows.slice(i, i + 200);
    const { results } = await db.prepare(`INSERT INTO ${table} (key, school_id, year, ref_hash, phone, children, preview, created_by, created_at, updated_at, expires_at, views)
      SELECT json_extract(value, '$.key'), ?1, ?2, json_extract(value, '$.ref'), json_extract(value, '$.phone'), json_extract(value, '$.children'), 0, 'auto:ratiba', ?3, ?3, ?4, 0
      FROM json_each(?5) WHERE true
      ON CONFLICT(school_id, year, ref_hash) DO UPDATE SET children = excluded.children, phone = excluded.phone, updated_at = excluded.updated_at, expires_at = MAX(${table}.expires_at, excluded.expires_at)
      RETURNING key, phone`).bind(schoolId, year, now, expiresAt, JSON.stringify(part)).all();
    (results || []).forEach((r) => keyOf.set(r.phone, r.key));
  }
  return keyOf;
}

/** Builds a job's messages (families, links, texts) at send time. -> { messages, families, owing } */
export async function buildMessages(env, job, now, doubtful = new Set()) {
  const db = env.DB;
  const year = Number(job.year);
  const fam = await familiesOf(db, job.school_id, year, await heldOf(env, job.school_id, year));
  if (!fam.size) return { messages: [], families: 0, owing: 0 };
  const parts = (t) => core.countSmsParts(t).parts;
  const msgs = [];
  if (job.kind === 'plan_choice') {
    const keyOf = await upsertLinks(db, 'plan_links', job.school_id, year, 'plan', fam, now);
    for (const [msisdn, children] of fam) {
      const sms = planChoice.smsFor({ school: adaCore.SMS_SCHOOL, year, names: children.map((c) => c.name), link: `somapv2i.com/mp/?k=${keyOf.get(msisdn)}`, countParts: parts });
      if (sms.parts === 1) msgs.push({ phone: msisdn, text: sms.text, ref: `mpango-${year}` });
    }
    return { messages: msgs, families: fam.size, owing: fam.size };
  }
  const filter = job.filter === 'overdue' ? 'overdue' : 'balance';
  const owingFam = new Map(); let skipped = 0;
  for (const [msisdn, children] of fam) {
    if (children.some((c) => doubtful.has(c.studentId))) { skipped++; continue; } // one doubtful amount: no fee SMS to this family
    const owing = children.map((c) => ({ c, st: stCore.statusOf(c.si, now) })).filter((x) => (filter === 'overdue' ? x.st.kind === 'overdue' : x.st.kind !== 'cleared'));
    if (owing.length) owingFam.set(msisdn, owing);
  }
  const keyOf = await upsertLinks(db, 'st_links', job.school_id, year, 'stmt', fam, now);
  const cal = eatParts(now).y;
  for (const [msisdn, owing] of owingFam) {
    const sms = stCore.smsFor({ school: adaCore.SMS_SCHOOL, year, now, december: year > cal, link: `somapv2i.com/s/?k=${keyOf.get(msisdn)}`,
      children: owing.map((x) => ({ name: x.c.name, snapshot: { paid: x.c.si.paid, carry: x.c.carry }, status: x.st })) });
    if (sms.parts === 1) msgs.push({ phone: msisdn, text: sms.text, ref: `taarifa-${year}-auto` });
  }
  return { messages: msgs, families: fam.size, owing: owingFam.size, skipped };
}

// ------------------------------------------------------------------ messages to the director (alert number)
async function alertOnce(env, job, key, text) {
  const db = env.DB;
  const alerted = job.alerted ? JSON.parse(job.alerted) : {};
  if (alerted[key]) return { skipped: 'ALREADY' };
  alerted[key] = Date.now();
  await db.prepare('UPDATE rt_jobs SET alerted = ?2 WHERE id = ?1').bind(job.id, JSON.stringify(alerted)).run();
  job.alerted = JSON.stringify(alerted);
  const phone = await alertPhoneOf(db, job.school_id);
  if (!phone) return { skipped: 'NO_ALERT_PHONE' };
  const S = (fomuCore.schoolConfig(job.school_id) || {}).smsName || 'SoMAp';
  let msg = `${S}: ${text}`;
  if (core.countSmsParts(msg).parts > 1) msg = msg.slice(0, 150);
  return sendOneSms(env, { schoolId: job.school_id, msisdn: phone, text: msg, ref: `ratiba:${job.id}`, seed: `somap-ratiba:${job.id}:${key}`, actor: 'auto:ratiba', purpose: 'other', name: 'Ratiba • taarifa kwa mkurugenzi', refPrefix: 'ratiba', perPhoneDay: 20 }).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
}
async function hold(env, job, reason, extra) {
  await env.DB.prepare("UPDATE rt_jobs SET status = 'held', hold_reason = ?2, updated_at = ?3 WHERE id = ?1").bind(job.id, reason, Date.now()).run();
  await alertOnce(env, job, 'hold:' + reason, `"${job.title}" HAIJATUMWA: ${REASON_SW[reason] || reason}${extra ? '. ' + extra : ''}.`);
  return { id: job.id, held: reason };
}

// ------------------------------------------------------------------ class-fee gate (statements only)
// A statement must not go out while the year's class fees in Finance (feesStructure/{year}) still differ from the
// school's Ada table (the fees waiting for the Head of Finance's approval). Only for the school the Ada table is
// for; a school or year without an Ada table is not gated. If Finance cannot be read, it holds too (safe side).
export async function classFeesPending(env, schoolId, year) {
  const ada = adaFees.staticYear ? adaFees.staticYear(year) : adaFees.forYear(year);
  if (!ada || !ada.classPlan || !ada.plans) return [];
  if ((fomuCore.schoolConfig(schoolId) || {}).smsName !== adaCore.SMS_SCHOOL) return [];
  const pre = schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`;
  let fin;
  try { fin = (await createFirebaseReader(env).get(`${pre}feesStructure/${year}`)) || {}; } catch (_) { return null; }
  const out = [];
  for (const [cls, planKey] of Object.entries(ada.classPlan)) {
    const p = ada.plans[planKey];
    if (!p) continue;
    if (Number((fin[cls] || {}).feePerYear) !== Number(p.yearFee)) out.push(cls);
  }
  return out;
}

// ------------------------------------------------------------------ sending (same steps as Vyeti batches)
async function startJob(env, job, t) {
  const db = env.DB;
  const cfg = await getConfig(db);
  const mode = cfg.mode;
  if (mode === 'live' && String(env.LIVE_ENABLED) !== 'true') return hold(env, job, 'LIVE_LOCKED');
  if (job.switch_key !== 'plan_choice') {
    const pending = await classFeesPending(env, job.school_id, Number(job.year));
    if (pending === null || pending.length) {
      await db.prepare("UPDATE rt_jobs SET status = 'held', hold_reason = 'FEES_PENDING', updated_at = ?2 WHERE id = ?1").bind(job.id, t).run();
      await alertOnce(env, job, 'hold:FEES_PENDING', pending === null
        ? 'Taarifa imesubiri: ada za darasa hazikuweza kukaguliwa (Finance haikusomeka). Jaribu tena baadaye.'
        : `Taarifa imesubiri: ada za darasa ${pending.length} bado hazijaidhinishwa`);
      return { id: job.id, held: 'FEES_PENDING', classes: pending };
    }
  }
  const sender = await resolveSender(env, db, cfg, job.school_id, mode);
  if (!sender.senderId) return hold(env, job, 'NO_SENDER');
  const row = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(parts), 0) AS units FROM rt_messages WHERE job_id = ?1 AND removed = 0').bind(job.id).first();
  const units = Number(row?.units || 0);
  if (!Number(row?.n || 0)) {
    await db.prepare("UPDATE rt_jobs SET status = 'sent', hold_reason = 'EMPTY', sent_at = ?2, updated_at = ?2 WHERE id = ?1").bind(job.id, t).run();
    await alertOnce(env, job, 'done', `"${job.title}": hakuna familia ya kutumiwa (wote wamelipa au hakuna anayedaiwa sasa).`);
    return { id: job.id, sent: 0, empty: true };
  }
  const bucket = bucketForMode(mode);
  const [settings, used, balance, set] = await Promise.all([getSchoolSettings(db, job.school_id), unitsUsedToday(db, job.school_id, bucket), getBalance(db, job.school_id, bucket), settingsOf(db, job.school_id)]);
  const cap = Number((set[job.switch_key] || {}).daily_cap || DEFAULT_CAP);
  if (units > cap) return hold(env, job, 'OVER_CAP', `SMS ${units}, kikomo ${cap}`);
  if (used + units > settings.dailyLimit) return hold(env, job, 'DAILY_LIMIT', `zimetumika ${used}, zinahitajika ${units}, kikomo ${settings.dailyLimit}`);
  if (balance < units) return hold(env, job, 'LOW_BALANCE', `zinahitajika ${units}, salio ${balance}, pungufu ${units - balance}`);
  const claim = await db.prepare("UPDATE rt_jobs SET status = 'sending', hold_reason = NULL, updated_at = ?2 WHERE id = ?1 AND status IN ('scheduled', 'held')").bind(job.id, t).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { id: job.id, skipped: 'busy' };
  const d = await debit(db, { schoolId: job.school_id, bucket, units, kind: 'reserve', ref: `ratiba:${job.id}`, note: `Ratiba: ${job.title}`, actor: 'auto:ratiba' });
  if (!d.ok) {
    await db.prepare("UPDATE rt_jobs SET status = 'held', hold_reason = 'LOW_BALANCE', updated_at = ?2 WHERE id = ?1").bind(job.id, t).run();
    await alertOnce(env, job, 'hold:LOW_BALANCE', `"${job.title}" HAIJATUMWA: salio la SMS halitoshi (zinahitajika ${units}, salio ${d.balance}).`);
    return { id: job.id, held: 'LOW_BALANCE' };
  }
  const campaignId = await uuidFromString(`somap-ratiba:${job.id}`);
  await db.batch([
    db.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'auto:ratiba', 'ratiba', 'open', ?8, ?9, ?10, ?10)`).bind(campaignId, job.school_id, bucket, mode, KINDS[job.switch_key].purpose, `Ratiba • ${job.title}`.slice(0, 120), sender.senderId, Number(row.n), units, t),
    db.prepare('UPDATE rt_jobs SET campaign_id = ?2, reserved_units = ?3, est_units = ?3, messages_total = ?4, updated_at = ?5 WHERE id = ?1').bind(job.id, campaignId, units, Number(row.n), t),
  ]);
  return { id: job.id, started: true, units };
}

async function sendChunk(env, job, campaign, chunkIndex) {
  const db = env.DB;
  let chunk = await loadChunk(db, campaign.id, chunkIndex);
  if (chunk && (chunk.status === 'done' || chunk.status === 'failed')) return { chunkIndex, replay: true };
  if (!chunk) {
    const { results: rows } = await db.prepare('SELECT idx, msisdn, text, ref, parts FROM rt_messages WHERE job_id = ?1 AND removed = 0 ORDER BY idx LIMIT ?2 OFFSET ?3').bind(job.id, MAX_CHUNK, chunkIndex * MAX_CHUNK).all();
    const planned = (rows || []).reduce((a, r) => a + Number(r.parts || 0), 0);
    const schoolName = (fomuCore.schoolConfig(job.school_id) || {}).smsName || '';
    const prefixes = (await prefixRuleFor(db, job.school_id, campaign.sender_id, campaign.mode)) ? schoolPrefixes(schoolName) : null;
    const v = validateItems((rows || []).map((r) => ({ phone: r.msisdn, text: r.text, ref: r.ref })), prefixes);
    const rejected = v.rejected;
    let accepted = v.accepted;
    const t = Date.now();
    if (accepted.length) {
      const recent = await db.prepare(`SELECT msisdn, text_hash FROM messages WHERE school_id = ?1 AND bucket = ?2 AND created_at > ?3 AND status NOT IN ('failed', 'rejected') AND msisdn IN (SELECT value FROM json_each(?4))`)
        .bind(job.school_id, campaign.bucket, t - DAY, JSON.stringify(accepted.map((a) => a.msisdn))).all();
      const seen = new Set((recent.results || []).map((r) => `${r.msisdn}|${r.text_hash}`));
      const kept = [];
      for (const a of accepted) { a.hash = await sha256Hex(a.text); if (seen.has(`${a.msisdn}|${a.hash}`)) rejected.push({ index: a.index, phone: a.msisdn, reason: 'DUPLICATE_24H', ref: a.ref }); else kept.push(a); }
      accepted = await dropFailedTwice(db, job.school_id, kept, rejected);
    }
    const reserved = accepted.reduce((a, x) => a + x.parts, 0);
    if (planned > reserved) await credit(db, { schoolId: job.school_id, bucket: campaign.bucket, units: planned - reserved, kind: 'refund', ref: `${campaign.id}#${chunkIndex}`, note: `${rejected.length} rejected before sending`, actor: 'auto:ratiba' });
    const idemKey = await uuidFromString(`somap-sms:${campaign.id}:${chunkIndex}`);
    const ok = accepted.map((a) => ({ id: crypto.randomUUID(), item: a.index, msisdn: a.msisdn, text: a.text, hash: a.hash, ref: a.ref, est: a.parts }));
    const rej = rejected.map((r) => ({ id: crypto.randomUUID(), item: r.index, msisdn: r.phone || null, ref: r.ref || null, reason: r.reason }));
    await db.batch([
      db.prepare('INSERT INTO chunks (campaign_id, chunk_index, school_id, idem_key, status, units_reserved, item_count, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)')
        .bind(campaign.id, chunkIndex, job.school_id, idemKey, accepted.length ? 'reserved' : 'done', reserved, accepted.length + rejected.length, t),
      db.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
        SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.item'), ?3, ?4, json_extract(value, '$.msisdn'), json_extract(value, '$.text'), json_extract(value, '$.hash'), json_extract(value, '$.ref'), json_extract(value, '$.est'), 'pending', ?5, ?5 FROM json_each(?6)`)
        .bind(campaign.id, chunkIndex, job.school_id, campaign.bucket, t, JSON.stringify(ok)),
      db.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, ref, units_est, units, status, failure_reason, created_at, updated_at)
        SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.item'), ?3, ?4, json_extract(value, '$.msisdn'), json_extract(value, '$.ref'), 0, 0, 'rejected', json_extract(value, '$.reason'), ?5, ?5 FROM json_each(?6)`)
        .bind(campaign.id, chunkIndex, job.school_id, campaign.bucket, t, JSON.stringify(rej)),
    ]);
    if (!accepted.length) {
      await db.prepare('UPDATE chunks SET result = ?3 WHERE campaign_id = ?1 AND chunk_index = ?2').bind(campaign.id, chunkIndex, JSON.stringify({ ok: true, status: 'done', rejected })).run();
      return { chunkIndex, sent: 0 };
    }
    chunk = await loadChunk(db, campaign.id, chunkIndex);
  }
  const r = await dispatchChunk(env, { email: 'auto:ratiba' }, campaign, chunk);
  return { chunkIndex, status: r.status, sent: r.sent || 0, retry: Boolean(r.retry) };
}

async function runSending(env, job) {
  const db = env.DB;
  const campaign = await db.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(job.campaign_id).first();
  const total = Number((await db.prepare('SELECT COUNT(*) AS n FROM rt_messages WHERE job_id = ?1 AND removed = 0').bind(job.id).first())?.n || 0);
  const chunks = Math.ceil(total / MAX_CHUNK);
  let ran = 0; const out = [];
  for (let c = 0; c < chunks && ran < CHUNKS_PER_RUN; c++) {
    const ex = await loadChunk(db, campaign.id, c);
    if (ex && (ex.status === 'done' || ex.status === 'failed')) continue;
    const r = await sendChunk(env, job, campaign, c); out.push(r); ran++;
    if (r.retry) break;
  }
  const { results: st } = await db.prepare('SELECT status FROM chunks WHERE campaign_id = ?1').bind(campaign.id).all();
  const finished = (st || []).length === chunks && (st || []).every((x) => x.status === 'done' || x.status === 'failed');
  const c2 = await db.prepare('SELECT sent_count, failed_count, units_used FROM campaigns WHERE id = ?1').bind(campaign.id).first();
  const t = Date.now();
  if (finished) {
    await db.batch([
      db.prepare("UPDATE campaigns SET status = 'closed', updated_at = ?2 WHERE id = ?1").bind(campaign.id, t),
      db.prepare("UPDATE rt_jobs SET status = 'sent', sent_count = ?2, failed_count = ?3, units_used = ?4, sent_at = ?5, updated_at = ?5 WHERE id = ?1").bind(job.id, Number(c2?.sent_count || 0), Number(c2?.failed_count || 0), Number(c2?.units_used || 0), t),
    ]);
    const bal = await getBalance(db, job.school_id, campaign.bucket).catch(() => null);
    await alertOnce(env, { ...job }, 'done', `"${job.title}" imetumwa: SMS ${Number(c2?.sent_count || 0)} zimefika, ${Number(c2?.failed_count || 0)} zimeshindwa. Salio sasa ${bal == null ? '?' : bal}.`);
  } else {
    await db.prepare('UPDATE rt_jobs SET sent_count = ?2, failed_count = ?3, units_used = ?4, updated_at = ?5 WHERE id = ?1').bind(job.id, Number(c2?.sent_count || 0), Number(c2?.failed_count || 0), Number(c2?.units_used || 0), t).run();
  }
  return { id: job.id, finished, chunks: out };
}

// ------------------------------------------------------------------ the cron
async function createJob(db, schoolId, key, sendAt, slot, year) {
  const title = `${KINDS[key].label.split(' (')[0]} ${year} (${new Date(sendAt + EAT).toISOString().slice(0, 10)} ${hhmm(sendAt)})`;
  const ins = await db.prepare(`INSERT INTO rt_jobs (id, school_id, kind, switch_key, title, year, send_at, status, needs_ok, filter, week_key, created_by, created_at, updated_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'scheduled', 0, ?8, ?9, 'auto:ratiba', ?10, ?10 WHERE NOT EXISTS (SELECT 1 FROM rt_jobs WHERE school_id = ?2 AND week_key = ?9)`)
    .bind(crypto.randomUUID(), schoolId, key === 'plan_choice' ? 'plan_choice' : 'statement', key, title, year, sendAt, KINDS[key].filter || null, slot, Date.now()).run();
  return Number(ins.meta?.changes || 0) > 0;
}
async function ensureJobs(env, now) {
  const db = env.DB;
  const { results } = await db.prepare('SELECT * FROM rt_settings WHERE enabled = 1').all();
  const out = [];
  for (const r of results || []) {
    if (!KINDS[r.kind]) continue;
    let at = 0; let slot = '';
    if (KINDS[r.kind].oneOff) { if (!r.next_at || Number(r.next_at) > now) continue; at = Number(r.next_at); slot = `${r.kind}:${at}`; }
    else { at = nextWeekly(now); if (at > now) continue; slot = `${r.kind}:${new Date(at + EAT).toISOString().slice(0, 10)}`; }
    const year = await feeYearOf(db, r.school_id, now, r.kind === 'plan_choice' ? r.year : null);
    if (await createJob(db, r.school_id, r.kind, at, slot, year)) out.push({ school: r.school_id, created: slot });
    if (KINDS[r.kind].oneOff) await db.prepare('UPDATE rt_settings SET next_at = NULL WHERE school_id = ?1 AND kind = ?2 AND next_at = ?3').bind(r.school_id, r.kind, at).run();
  }
  return out;
}

export async function runRatiba(env, now = nowOf(env)) {
  const db = env.DB;
  const out = await ensureJobs(env, now).catch((err) => [{ error: String(err && err.message || err) }]);
  const { results } = await db.prepare(`SELECT * FROM rt_jobs WHERE status = 'sending' OR (status = 'scheduled' AND send_at <= ?1) ORDER BY CASE status WHEN 'sending' THEN 0 ELSE 1 END, send_at LIMIT 4`).bind(now).all();
  for (const job of results || []) {
    try {
      if (job.status === 'sending') { out.push(await runSending(env, job)); continue; }
      const set = (await settingsOf(db, job.school_id))[job.switch_key] || {};
      if (Number(set.enabled) !== 1) { await db.prepare("UPDATE rt_jobs SET status = 'cancelled', hold_reason = 'SWITCHED_OFF', updated_at = ?2 WHERE id = ?1").bind(job.id, now).run(); out.push({ id: job.id, cancelled: 'SWITCHED_OFF' }); continue; }
      if (!Number(job.built)) {
        // A fee SMS goes out only with amounts that agree with Finance today.
        let doubtful;
        if (job.switch_key !== 'plan_choice') {
          const g = await gate(db, job.school_id, Number(job.year), job.send_at, now);
          if (g.wait) { out.push({ id: job.id, waiting: 'AMOUNTS', left: g.left }); continue; }
          if (g.hold) { out.push(await hold(env, job, 'OLD_AMOUNTS', g.hold)); continue; }
          doubtful = g.skip;
        }
        const b = await buildMessages(env, job, now, doubtful);
        if (!b.families) { out.push(await hold(env, job, 'NO_FAMILIES')); continue; }
        await db.prepare('DELETE FROM rt_messages WHERE job_id = ?1').bind(job.id).run();
        if (b.messages.length) {
          await db.prepare(`INSERT INTO rt_messages (job_id, idx, msisdn, text, ref, parts, removed) SELECT ?1, key, json_extract(value, '$.phone'), json_extract(value, '$.text'), json_extract(value, '$.ref'), 1, 0 FROM json_each(?2)`).bind(job.id, JSON.stringify(b.messages)).run();
        }
        await db.prepare('UPDATE rt_jobs SET built = 1, messages_total = ?2, updated_at = ?3 WHERE id = ?1').bind(job.id, b.messages.length, now).run();
      }
      const started = await startJob(env, job, now);
      out.push(started);
      if (started && started.started) out.push(await runSending(env, await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1').bind(job.id).first()));
    } catch (err) { out.push({ id: job.id, error: String(err && err.message || err) }); }
  }
  return out;
}

// ------------------------------------------------------------------ the Mawasiliano "Ratiba" card / HQ page
const publicJob = (j) => ({ id: j.id, kind: j.kind, switch_key: j.switch_key, title: j.title, year: j.year, send_at: j.send_at, status: j.status, hold_reason: j.hold_reason, messages_total: j.messages_total, sent_count: j.sent_count, failed_count: j.failed_count, units_used: j.units_used, sent_at: j.sent_at });
const amountsView = (a) => ({ checkedOldest: a.oldest, old: a.old, needs: a.needsN, needsWhy: a.needs });
export async function listJobs(env, schoolId, now = Date.now()) {
  const db = env.DB;
  const [{ results: jobs }, set] = await Promise.all([db.prepare('SELECT * FROM rt_jobs WHERE school_id = ?1 ORDER BY send_at DESC LIMIT 20').bind(schoolId).all(), settingsOf(db, schoolId)]);
  const year = await feeYearOf(db, schoolId, now, null);
  const held = await heldOf(env, schoolId, year);
  const fam = await familiesOf(db, schoolId, year, held);
  let owingAny = 0; let owingNow = 0;
  for (const children of fam.values()) {
    const sts = children.map((c) => stCore.statusOf(c.si, now));
    if (sts.some((x) => x.kind !== 'cleared')) owingAny++;
    if (sts.some((x) => x.kind === 'overdue')) owingNow++;
  }
  const ages = fam.ages || { o: 0, n: 0, c: 0 }; // read with the families (one read of the year's snapshots, not two)
  const items = SWITCHES.map((k) => {
    const r = set[k] || {};
    const next = KINDS[k].oneOff ? (r.next_at ? Number(r.next_at) : null) : nextWeekly(now);
    const last = (jobs || []).find((j) => j.switch_key === k) || null;
    return { kind: k, label: KINDS[k].label, enabled: Number(r.enabled) === 1, dailyCap: Number(r.daily_cap || DEFAULT_CAP), nextAt: next, oneOff: KINDS[k].oneOff,
      estimate: k === 'plan_choice' ? fam.size : k === 'statement' ? owingAny : owingNow, last: last ? publicJob(last) : null };
  });
  return { ok: true, year, families: fam.size, held: held.size, learners: Number(ages?.c || 0), figures: { oldest: Number(ages?.o || 0), newest: Number(ages?.n || 0), ...amountsView(agesOf(fam.rows, now)) }, alertPhone: await alertPhoneOf(db, schoolId), items, jobs: (jobs || []).map(publicJob) };
}
export async function decideJob(env, staff, body) {
  const db = env.DB;
  const id = s(body.id, 64);
  const job = await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1').bind(id).first();
  if (!job) throw new HttpError(404, 'NO_JOB', 'Ratiba haipo.', 'No job.');
  assertAdmin(staff, job.school_id);
  const t = Date.now();
  if (body.action === 'cancel') await db.prepare("UPDATE rt_jobs SET status = 'cancelled', updated_at = ?2 WHERE id = ?1 AND status IN ('scheduled', 'held')").bind(id, t).run();
  else if (body.action === 'retry') await db.prepare("UPDATE rt_jobs SET status = 'scheduled', hold_reason = NULL, built = 0, alerted = NULL, send_at = MIN(send_at, ?2), updated_at = ?2 WHERE id = ?1 AND status = 'held'").bind(id, t).run();
  else throw new HttpError(400, 'BAD_ACTION', 'Kitendo si sahihi.', 'Bad action.');
  return { ok: true };
}
