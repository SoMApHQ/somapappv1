// Ratiba — scheduled automatic sends (the Worker's cron sends them; nothing starts unless switched on).
//
// Kinds:
//   plan_choice  "Chagua jinsi ya kulipa ada": messages prepared in a logged-in office browser (smshtml/mpango.html)
//                and stored here with their send time.
//   statement    "Taarifa ya malipo": messages are built AT SEND TIME from the statement links and the finance.html
//                snapshots' stored summaries; a family is included only if it owes (filter 'balance' = anything
//                unpaid, 'overdue' = something due now). Snapshots older than max_age refuse the whole send.
// Weekly: every Friday the cron creates a 'statement' job for 10:00 (filter 'overdue', snapshots <= 24 h) when the
// school's 'statement_weekly' switch is on.
//
// Safety for EVERY job: the per-kind switch (HQ page), an OK when the job asks for one, extra conditions (e.g. the
// director's Phase 2 test passed before a time), fresh snapshots, a daily cap per kind, and the wallet balance for
// the whole job checked and reserved before the first SMS (never partial). Any refusal holds the job and SMSes the
// school's alert number once, saying why. The SMS themselves go through the same machinery as /campaigns.
import core from '../../shared/sms_core.js';
import adaCore from '../../shared/ada_core.js';
import stCore from '../../shared/statement_core.js';
import fomuCore from '../../shared/fomu_core.js';
import { HttpError } from './http.js';
import { bucketForMode, credit, debit, getBalance, getConfig, getSchoolSettings } from './db.js';
import { MAX_CHUNK, dispatchChunk, loadChunk, prefixRuleFor, resolveSender, schoolPrefixes, unitsUsedToday, validateItems } from './send.js';
import { sendOneSms } from './one_sms.js';
import { normalizeRole, sha256Hex, uuidFromString } from './util.js';

const EAT = 3 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
const CHUNKS_PER_RUN = 2;
export const KINDS = {
  plan_choice: { label: 'Mpango wa ada (wazazi wote)', purpose: 'mpango', switchKey: 'plan_choice' },
  statement: { label: 'Taarifa ya malipo', purpose: 'fee_reminder', switchKey: 'statement' },
  statement_weekly: { label: 'Taarifa ya malipo (kila Ijumaa 10:00)', purpose: 'fee_reminder', switchKey: 'statement_weekly' },
};
export const SWITCHES = ['plan_choice', 'statement', 'statement_weekly'];
const REASON_SW = {
  SWITCHED_OFF: 'swichi yake imezimwa kwenye ukurasa wa HQ',
  NO_OK: 'hakuna OK yako',
  OK_LATE: 'OK ilikuja baada ya muda wa kutuma (bonyeza "Tuma sasa" kwenye HQ ukitaka itumwe)',
  TEST_NOT_PASSED: 'jaribio la Shabani (kuidhinisha + risiti) halijakamilika kwa wakati',
  STALE: 'hesabu za finance.html ni za zamani (fungua finance.html)',
  NO_LINKS: 'hakuna viungo vya familia (andaa kwanza)',
  LOW_BALANCE: 'salio la SMS halitoshi',
  OVER_CAP: 'ni zaidi ya kikomo cha siku',
  DAILY_LIMIT: 'kikomo cha SMS cha leo kimefika',
  LIVE_LOCKED: 'SMS halisi zimezimwa',
  NO_SENDER: 'hakuna jina la mtumaji',
};
const s = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const eatParts = (ms) => { const d = new Date(ms + EAT); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), dow: d.getUTCDay() }; };
const eatAt = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h, min) - EAT;
const hhmm = (ms) => { const d = new Date(ms + EAT); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const nowOf = (env) => Number(env && env.RATIBA_NOW) || Date.now();

// ------------------------------------------------------------------ settings (switches)
async function settingFor(db, schoolId, key) {
  const r = await db.prepare('SELECT * FROM rt_settings WHERE school_id = ?1 AND kind = ?2').bind(schoolId, key).first();
  return { enabled: Number(r?.enabled || 0) === 1, dailyCap: Number(r?.daily_cap || 400), alertPhone: r?.alert_phone || '' };
}
async function alertPhoneOf(db, schoolId) {
  const r = await db.prepare("SELECT alert_phone FROM rt_settings WHERE school_id = ?1 AND alert_phone IS NOT NULL AND alert_phone != '' LIMIT 1").bind(schoolId).first();
  return r ? r.alert_phone : '';
}
export async function saveSettings(env, staff, body) {
  const key = s(body.kind, 30);
  if (!SWITCHES.includes(key)) throw new HttpError(400, 'BAD_KIND', 'Aina si sahihi.', 'Bad kind.');
  const sid = s(body.schoolId, 80);
  const cap = Math.max(1, Math.min(5000, Math.round(Number(body.dailyCap) || 400)));
  let phone = '';
  if (body.alertPhone) { const p = core.normalizeTzPhone(body.alertPhone); if (p.status !== 'VALID') throw new HttpError(400, 'BAD_PHONE', 'Namba ya tahadhari si sahihi.', 'Bad alert phone.'); phone = p.msisdn; }
  await env.DB.prepare(`INSERT INTO rt_settings (school_id, kind, enabled, daily_cap, alert_phone, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT(school_id, kind) DO UPDATE SET enabled = excluded.enabled, daily_cap = excluded.daily_cap, alert_phone = COALESCE(NULLIF(excluded.alert_phone, ''), rt_settings.alert_phone), updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(sid, key, body.enabled ? 1 : 0, cap, phone, staff.email, Date.now()).run();
  return { ok: true };
}

// ------------------------------------------------------------------ jobs
const publicJob = (j) => ({ ...j, cond: j.cond ? JSON.parse(j.cond) : null, alerted: j.alerted ? JSON.parse(j.alerted) : {}, needs_ok: Number(j.needs_ok) === 1 });
export async function listJobs(env, schoolId) {
  const db = env.DB;
  const [{ results: jobs }, { results: settings }] = await Promise.all([
    db.prepare('SELECT * FROM rt_jobs WHERE school_id = ?1 ORDER BY send_at DESC LIMIT 30').bind(schoolId).all(),
    db.prepare('SELECT * FROM rt_settings WHERE school_id = ?1').bind(schoolId).all(),
  ]);
  return { ok: true, kinds: KINDS, switches: SWITCHES, jobs: (jobs || []).map(publicJob), settings: settings || [] };
}

/**
 * Office browser: create a job. plan_choice: { messages:[{phone, text, ref}] } prepared already.
 * statement: { year, filter: 'balance'|'overdue', maxAgeMs, cond:{ testPassedBefore } } (built at send time).
 */
export async function createJob(env, staff, body) {
  if (!staff.isHq && !(staff.belongs && normalizeRole(staff.role) === 'admin')) throw new HttpError(403, 'ADMIN_ONLY', 'Ratiba zinapangwa na admin wa shule.', 'Admin only.');
  const kind = body.kind === 'plan_choice' ? 'plan_choice' : body.kind === 'statement' ? 'statement' : '';
  if (!kind) throw new HttpError(400, 'BAD_KIND', 'Aina si sahihi.', 'Bad kind.');
  const t = Date.now();
  const sendAt = Number(body.sendAt);
  if (!Number.isFinite(sendAt) || sendAt < t - 60000 || sendAt > t + 60 * DAY) throw new HttpError(400, 'BAD_TIME', 'Muda wa kutuma si sahihi.', 'Bad time.');
  const db = env.DB;
  const id = crypto.randomUUID();
  const cond = body.cond && typeof body.cond === 'object' ? JSON.stringify({ testPassedBefore: Number(body.cond.testPassedBefore) || null }) : null;
  const filter = body.filter === 'overdue' ? 'overdue' : 'balance';
  const maxAge = Math.max(30 * 60 * 1000, Math.min(48 * 3600 * 1000, Number(body.maxAgeMs) || DAY));
  await db.prepare(`INSERT INTO rt_jobs (id, school_id, kind, switch_key, title, year, send_at, status, needs_ok, cond, filter, max_age_ms, created_by, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)`)
    .bind(id, staff.schoolId, kind, KINDS[kind].switchKey, s(body.title, 120) || KINDS[kind].label, Number(body.year) || null, sendAt, kind === 'plan_choice' ? 'preparing' : 'scheduled',
      body.needsOk === false ? 0 : 1, cond, filter, maxAge, staff.email, t).run();
  return { ok: true, id };
}
export async function addJobMessages(env, staff, body) {
  const db = env.DB;
  const job = await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1 AND school_id = ?2').bind(s(body.id, 64), staff.schoolId).first();
  if (!job || job.kind !== 'plan_choice' || job.status !== 'preparing') throw new HttpError(409, 'NOT_PREPARING', 'Ratiba hii haipokei ujumbe.', 'Job not preparing.');
  const list = Array.isArray(body.messages) ? body.messages.slice(0, 1000) : [];
  const start = Number((await db.prepare('SELECT COUNT(*) AS n FROM rt_messages WHERE job_id = ?1').bind(job.id).first())?.n || 0);
  const rows = list.map((m, i) => { const c = core.countSmsParts(String(m.text || '')); return { idx: start + i, phone: s(m.phone, 20), text: String(m.text || '').slice(0, 480), ref: s(m.ref, 80), parts: c.parts }; });
  if (rows.some((r) => r.parts !== 1)) throw new HttpError(400, 'NOT_ONE_PART', 'Kila ujumbe lazima uwe SMS 1.', 'Every message must be one part.');
  await db.prepare(`INSERT INTO rt_messages (job_id, idx, msisdn, text, ref, parts, removed) SELECT ?1, json_extract(value, '$.idx'), json_extract(value, '$.phone'), json_extract(value, '$.text'), json_extract(value, '$.ref'), json_extract(value, '$.parts'), 0 FROM json_each(?2)`)
    .bind(job.id, JSON.stringify(rows)).run();
  if (body.done) {
    const n = Number((await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(parts), 0) AS u FROM rt_messages WHERE job_id = ?1').bind(job.id).first())?.n || 0);
    await db.prepare("UPDATE rt_jobs SET status = 'scheduled', messages_total = ?2, est_units = ?2, updated_at = ?3 WHERE id = ?1").bind(job.id, n, Date.now()).run();
  }
  return { ok: true, added: rows.length };
}
export async function decideJob(env, staff, body) {
  const db = env.DB;
  const id = s(body.id, 64);
  const job = await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1').bind(id).first();
  if (!job) throw new HttpError(404, 'NO_JOB', 'Ratiba haipo.', 'No job.');
  const t = Date.now();
  if (body.action === 'ok') {
    await db.prepare("UPDATE rt_jobs SET ok_at = ?2, ok_by = ?3, status = CASE WHEN status = 'held' AND hold_reason = 'NO_OK' THEN 'scheduled' ELSE status END, hold_reason = CASE WHEN hold_reason = 'NO_OK' THEN NULL ELSE hold_reason END, updated_at = ?2 WHERE id = ?1 AND status IN ('preparing', 'scheduled', 'held')").bind(id, t, staff.email).run();
  } else if (body.action === 'cancel') {
    await db.prepare("UPDATE rt_jobs SET status = 'cancelled', updated_at = ?2 WHERE id = ?1 AND status IN ('preparing', 'scheduled', 'held')").bind(id, t).run();
  } else if (body.action === 'send_now') {
    await db.prepare("UPDATE rt_jobs SET force_send = 1, ok_at = COALESCE(ok_at, ?2), ok_by = COALESCE(ok_by, ?3), status = 'scheduled', hold_reason = NULL, send_at = MIN(send_at, ?2), updated_at = ?2 WHERE id = ?1 AND status IN ('scheduled', 'held')").bind(id, t, staff.email).run();
  } else if (body.action === 'retry') {
    await db.prepare("UPDATE rt_jobs SET status = 'scheduled', hold_reason = NULL, alerted = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'held'").bind(id, t).run();
  } else throw new HttpError(400, 'BAD_ACTION', 'Kitendo si sahihi.', 'Bad action.');
  return { ok: true, job: publicJob(await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1').bind(id).first()) };
}

// ------------------------------------------------------------------ alerts to the director / alert number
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
  const full = `${S}: ${text}`;
  const msg = core.countSmsParts(full).parts === 1 ? full : full.slice(0, 150);
  return sendOneSms(env, { schoolId: job.school_id, msisdn: phone, text: msg, ref: `ratiba:${job.id}`, seed: `somap-ratiba:${job.id}:${key}`, actor: 'auto:ratiba', purpose: 'other', name: 'Ratiba • tahadhari', refPrefix: 'ratiba', perPhoneDay: 20 }).catch((err) => ({ held: 'ERROR', message: String(err && err.message || err) }));
}
async function hold(env, job, reason, extra) {
  await env.DB.prepare("UPDATE rt_jobs SET status = 'held', hold_reason = ?2, updated_at = ?3 WHERE id = ?1 AND status IN ('scheduled', 'held')").bind(job.id, reason, Date.now()).run();
  await alertOnce(env, job, 'hold:' + reason, `"${job.title}" (saa ${hhmm(job.send_at)}) HAIJATUMWA: ${REASON_SW[reason] || reason}${extra ? '. ' + extra : ''}. HQ: somapv2i.com/somapappv1multischool/hq-sms.html`);
  return { id: job.id, held: reason };
}

// ------------------------------------------------------------------ statement jobs: build at send time
async function testPassed(db, schoolId, before) {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM pay_submissions s JOIN st_links l ON l.key = s.link_key
    WHERE s.school_id = ?1 AND l.is_test = 1 AND s.status = 'approved' AND s.receipt_no IS NOT NULL AND s.decided_at < ?2`).bind(schoolId, before).first();
  return Number(r?.n || 0) > 0;
}
/** -> { ok, stale, families, messages } */
async function buildStatement(env, job, now) {
  const db = env.DB;
  const year = Number(job.year);
  const { results: links } = await db.prepare(`SELECT key, phone, children FROM st_links WHERE school_id = ?1 AND year = ?2 AND preview = 0 AND is_test = 0 AND expires_at > ?3 AND phone IS NOT NULL`).bind(job.school_id, year, now).all();
  if (!(links || []).length) return { ok: false, reason: 'NO_LINKS' };
  const { results: briefs } = await db.prepare('SELECT student_id, made_at, brief FROM st_snapshots WHERE school_id = ?1 AND year = ?2').bind(job.school_id, year).all();
  const byId = new Map((briefs || []).map((b) => [b.student_id, b]));
  let stale = 0; let missing = 0;
  const msgs = [];
  const cal = new Date(now + EAT).getUTCFullYear();
  for (const l of links) {
    const children = JSON.parse(l.children || '[]');
    const list = [];
    for (const c of children) {
      const b = byId.get(c.studentId);
      if (!b) { missing++; continue; } // no figures at all (e.g. a brand-new learner): left out, counted
      if (!b.brief || now - Number(b.made_at) > Number(job.max_age_ms)) { stale++; continue; }
      const br = JSON.parse(b.brief);
      list.push({ name: c.name, snapshot: { paid: br.paid, carry: br.carryFrom ? { fromYear: br.carryFrom } : null }, status: { kind: br.kind, debt: br.debt, next: br.next, carryLeft: br.carryLeft }, br });
    }
    const owing = list.filter((x) => (job.filter === 'overdue' ? x.br.kind === 'overdue' : x.br.balance > 0 || x.br.carryLeft > 0));
    if (!owing.length) continue; // owes nothing: no SMS
    const sms = stCore.smsFor({ school: adaCore.SMS_SCHOOL, year, children: owing, link: `somapv2i.com/s/?k=${l.key}`, now, december: year > cal });
    if (sms.parts === 1) msgs.push({ phone: l.phone, text: sms.text, ref: `taarifa-${year}-auto` });
  }
  if (stale) return { ok: false, reason: 'STALE', extra: `Watoto ${stale} wana hesabu zilizozidi saa ${Math.round(Number(job.max_age_ms) / 3600000)}` };
  return { ok: true, messages: msgs, missing };
}

// ------------------------------------------------------------------ sending (same steps as Vyeti batches)
async function startJob(env, job, t) {
  const db = env.DB;
  const cfg = await getConfig(db);
  const mode = cfg.mode;
  if (mode === 'live' && String(env.LIVE_ENABLED) !== 'true') return hold(env, job, 'LIVE_LOCKED');
  const sender = await resolveSender(env, db, cfg, job.school_id, mode);
  if (!sender.senderId) return hold(env, job, 'NO_SENDER');
  const row = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(parts), 0) AS units FROM rt_messages WHERE job_id = ?1 AND removed = 0').bind(job.id).first();
  const units = Number(row?.units || 0);
  if (!Number(row?.n || 0)) {
    await db.prepare("UPDATE rt_jobs SET status = 'sent', hold_reason = 'EMPTY', sent_at = ?2, updated_at = ?2 WHERE id = ?1").bind(job.id, t).run();
    return { id: job.id, sent: 0, empty: true };
  }
  const bucket = bucketForMode(mode);
  const [settings, used, balance, sw] = await Promise.all([getSchoolSettings(db, job.school_id), unitsUsedToday(db, job.school_id, bucket), getBalance(db, job.school_id, bucket), settingFor(db, job.school_id, job.switch_key)]);
  if (units > sw.dailyCap) return hold(env, job, 'OVER_CAP', `SMS ${units}, kikomo ${sw.dailyCap}`);
  if (used + units > settings.dailyLimit) return hold(env, job, 'DAILY_LIMIT', `zimetumika ${used}, zinahitajika ${units}`);
  if (balance < units) return hold(env, job, 'LOW_BALANCE', `zinahitajika ${units}, salio ${balance}`);
  const claim = await db.prepare("UPDATE rt_jobs SET status = 'sending', hold_reason = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'scheduled'").bind(job.id, t).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { id: job.id, skipped: 'not scheduled' };
  const d = await debit(db, { schoolId: job.school_id, bucket, units, kind: 'reserve', ref: `ratiba:${job.id}`, note: `Ratiba: ${job.title}`, actor: 'auto:ratiba' });
  if (!d.ok) {
    await db.prepare("UPDATE rt_jobs SET status = 'held', hold_reason = 'LOW_BALANCE', updated_at = ?2 WHERE id = ?1").bind(job.id, t).run();
    await alertOnce(env, job, 'hold:LOW_BALANCE', `"${job.title}" HAIJATUMWA: salio la SMS halitoshi (zinahitajika ${units}).`);
    return { id: job.id, held: 'LOW_BALANCE' };
  }
  const campaignId = await uuidFromString(`somap-ratiba:${job.id}`);
  await db.batch([
    db.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'auto:ratiba', 'ratiba', 'open', ?8, ?9, ?10, ?10)`).bind(campaignId, job.school_id, bucket, mode, KINDS[job.kind].purpose, `Ratiba • ${job.title}`.slice(0, 120), sender.senderId, Number(row.n), units, t),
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
      accepted = kept;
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

async function advance(env, job, now) {
  const db = env.DB;
  const sw = await settingFor(db, job.school_id, job.switch_key);
  // Before the time: reminders only.
  if (now < Number(job.send_at)) {
    if (Number(job.needs_ok) === 1 && !job.ok_at && Number(job.send_at) - now <= 30 * 60 * 1000) {
      await alertOnce(env, job, 'remind:ok', `"${job.title}" itatumwa saa ${hhmm(job.send_at)} LAKINI inasubiri OK yako. Bila OK haitatumwa. HQ: somapv2i.com/somapappv1multischool/hq-sms.html`);
    }
    if (job.kind === 'statement' && Number(job.send_at) - now <= 2 * 3600 * 1000) {
      const st = await db.prepare('SELECT MIN(made_at) AS oldest FROM st_snapshots WHERE school_id = ?1 AND year = ?2').bind(job.school_id, Number(job.year)).first();
      if (!st || !st.oldest || Number(job.send_at) - Number(st.oldest) > Number(job.max_age_ms)) {
        await alertOnce(env, job, 'remind:fresh', `"${job.title}" saa ${hhmm(job.send_at)}: fungua finance.html (mwaka ${job.year}) kwanza ili hesabu ziwe mpya, la sivyo haitatumwa.`);
      }
    }
    return { id: job.id, waiting: true };
  }
  if (!sw.enabled) return hold(env, job, 'SWITCHED_OFF');
  if (Number(job.needs_ok) === 1 && !job.ok_at) return hold(env, job, 'NO_OK');
  // "Only if OK before the time": a late OK does not send by itself; HQ presses "Tuma sasa" (force_send).
  if (Number(job.needs_ok) === 1 && Number(job.ok_at) > Number(job.send_at) && !Number(job.force_send)) return hold(env, job, 'OK_LATE');
  const cond = job.cond ? JSON.parse(job.cond) : {};
  if (cond.testPassedBefore && !(await testPassed(db, job.school_id, cond.testPassedBefore))) return hold(env, job, 'TEST_NOT_PASSED', `kabla ya ${hhmm(cond.testPassedBefore)}`);
  if (job.kind === 'statement' && !Number(job.built)) {
    const b = await buildStatement(env, job, now);
    if (!b.ok) return hold(env, job, b.reason, b.extra);
    await db.prepare('DELETE FROM rt_messages WHERE job_id = ?1').bind(job.id).run();
    if (b.messages.length) {
      await db.prepare(`INSERT INTO rt_messages (job_id, idx, msisdn, text, ref, parts, removed) SELECT ?1, key, json_extract(value, '$.phone'), json_extract(value, '$.text'), json_extract(value, '$.ref'), 1, 0 FROM json_each(?2)`)
        .bind(job.id, JSON.stringify(b.messages)).run();
    }
    await db.prepare('UPDATE rt_jobs SET built = 1, messages_total = ?2, updated_at = ?3 WHERE id = ?1').bind(job.id, b.messages.length, now).run();
  }
  return startJob(env, { ...job, status: 'scheduled' }, now);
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
    await alertOnce(env, { ...job }, 'done', `"${job.title}" imetumwa: SMS ${Number(c2?.sent_count || 0)} zimefika, ${Number(c2?.failed_count || 0)} zimeshindwa.`);
  } else {
    await db.prepare('UPDATE rt_jobs SET sent_count = ?2, failed_count = ?3, units_used = ?4, updated_at = ?5 WHERE id = ?1').bind(job.id, Number(c2?.sent_count || 0), Number(c2?.failed_count || 0), Number(c2?.units_used || 0), t).run();
  }
  return { id: job.id, finished, chunks: out };
}

/** Weekly Friday statement: created at 07:00 (so the 08:00 freshness reminder can go), sent at 10:00. */
async function ensureWeekly(env, now) {
  const db = env.DB;
  const p = eatParts(now);
  if (p.dow !== 5 || p.h < 7) return [];
  const key = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  const { results } = await db.prepare("SELECT school_id, daily_cap FROM rt_settings WHERE kind = 'statement_weekly' AND enabled = 1").all();
  const out = [];
  for (const r of results || []) {
    const yr = await db.prepare('SELECT MAX(year) AS y FROM st_links WHERE school_id = ?1 AND preview = 0').bind(r.school_id).first();
    if (!yr || !yr.y) continue;
    const ins = await db.prepare(`INSERT INTO rt_jobs (id, school_id, kind, switch_key, title, year, send_at, status, needs_ok, filter, max_age_ms, week_key, created_by, created_at, updated_at)
      SELECT ?1, ?2, 'statement', 'statement_weekly', ?3, ?4, ?5, 'scheduled', 0, 'overdue', ?6, ?7, 'auto:ratiba', ?8, ?8
      WHERE NOT EXISTS (SELECT 1 FROM rt_jobs WHERE school_id = ?2 AND week_key = ?7)`)
      .bind(crypto.randomUUID(), r.school_id, `Taarifa ya malipo (Ijumaa ${key})`, Number(yr.y), eatAt(p.y, p.m, p.d, 10), DAY, key, now).run();
    if (Number(ins.meta?.changes || 0)) out.push({ school: r.school_id, weekly: key });
  }
  return out;
}

export async function runRatiba(env, now = nowOf(env)) {
  const db = env.DB;
  const out = await ensureWeekly(env, now).catch((err) => [{ error: String(err && err.message || err) }]);
  const { results } = await db.prepare(`SELECT * FROM rt_jobs WHERE status = 'sending' OR (status IN ('scheduled', 'held') AND send_at <= ?1 + 2 * 3600 * 1000)
    ORDER BY CASE status WHEN 'sending' THEN 0 ELSE 1 END, send_at LIMIT 5`).bind(now).all();
  for (const job of results || []) {
    try {
      if (job.status === 'sending') out.push(await runSending(env, job));
      else if (job.status === 'held' && !['NO_OK', 'OK_LATE', 'STALE', 'TEST_NOT_PASSED', 'SWITCHED_OFF', 'LOW_BALANCE', 'DAILY_LIMIT'].includes(job.hold_reason)) out.push({ id: job.id, held: job.hold_reason });
      else {
        const r = await advance(env, job.status === 'held' ? { ...job } : job, now);
        out.push(r);
        if (r && r.started) out.push(await runSending(env, await db.prepare('SELECT * FROM rt_jobs WHERE id = ?1').bind(job.id).first()));
      }
    } catch (err) { out.push({ id: job.id, error: String(err && err.message || err) }); }
  }
  return out;
}
