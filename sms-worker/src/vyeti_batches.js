// Vyeti — scheduled certificate batches (automatic: 24 h after the results SMS by default).
//
// Certificates can only be drawn in a browser, so the browser that sent the results (Matokeo)
// computes the awards, draws + stores every certificate PDF (CERTS database) and saves the
// batch here with its send time. A Cron Trigger (every 10 minutes) sends the batches that
// are due AND ready, through the SAME machinery as /campaigns (validation, idempotency keys,
// wallet reservation + ledger, refunds). Never partial: the whole batch is reserved from the
// wallet before the first SMS; a short wallet holds the batch instead.
//
//  POST /vyeti/batches/create    { schoolId, batchRef, kind, title, sendAt, plan, source, sourceCampaignId, replace? }
//  POST /vyeti/batches/messages  { schoolId, id, messages:[{ phone, text, ref }] }  -> ready (scheduled)
//  POST /vyeti/batches/update    { schoolId, id, action: cancel | reschedule | send_now | approve, sendAt? }
//  GET  /vyeti/batches?school=           recent batches (no plan, no texts)
//  GET  /vyeti/batches/get?school=&id=   one batch with its plan and messages
//
// Statuses: preparing (certificates still being drawn) -> scheduled -> sending -> sent;
//           held (due but not ready / waiting approval / wallet short / daily limit / live locked);
//           cancelled. A cancelled or sent batch never sends again.
import core from '../../shared/sms_core.js';
import { HttpError } from './http.js';
import { bucketForMode, credit, debit, getBalance, getConfig, getSchoolSettings } from './db.js';
import { MAX_CHUNK, assertCanSend, dispatchChunk, loadChunk, prefixRuleFor, resolveSender, schoolPrefixes, unitsUsedToday, validateItems } from './send.js';
import { readVyetiSettings } from './vyeti.js';
import { sha256Hex, uuidFromString } from './util.js';
import { dropFailedTwice } from './failguard.js';

const DAY = 24 * 3600 * 1000;
export const MAX_BATCH_MESSAGES = 5000;
export const MAX_PLAN_CHARS = 900000;
export const CHUNKS_PER_RUN = 2;
const APPROVER_ROLES = ['admin', 'head_teacher', 'director', 'owner', 'principal'];
const ACTIVE = ['preparing', 'scheduled', 'held'];
const s = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

async function loadBatch(db, schoolId, id) {
  const b = await db.prepare('SELECT * FROM vyeti_batches WHERE id = ?1 AND school_id = ?2').bind(String(id || ''), schoolId).first();
  if (!b) throw new HttpError(404, 'NO_BATCH', 'Kundi hili la vyeti halipo.', 'Batch not found.');
  return b;
}
const publicBatch = (b) => {
  const { plan, ...rest } = b;
  return { ...rest, needs_approval: Number(b.needs_approval) === 1, approved: Boolean(b.approved_at) };
};

export async function createBatch(env, staff, body) {
  const db = env.DB;
  assertCanSend(staff, await getSchoolSettings(db, staff.schoolId));
  const batchRef = s(body.batchRef, 80);
  if (!batchRef) throw new HttpError(400, 'BAD_BATCH', 'Kundi la vyeti halijulikani.', 'batchRef is required.');
  const plan = typeof body.plan === 'string' ? body.plan : JSON.stringify(body.plan || {});
  if (plan.length > MAX_PLAN_CHARS) throw new HttpError(413, 'PLAN_TOO_LARGE', 'Orodha ya vyeti ni kubwa mno.', 'Plan too large.');
  const t = Date.now();
  const sendAt = Number(body.sendAt);
  if (!Number.isFinite(sendAt) || sendAt < t - 7 * DAY || sendAt > t + 120 * DAY) throw new HttpError(400, 'BAD_TIME', 'Muda wa kutuma si sahihi.', 'sendAt out of range.');
  const existing = await db.prepare(`SELECT * FROM vyeti_batches WHERE school_id = ?1 AND batch_ref = ?2 AND status IN ('preparing', 'scheduled', 'held') ORDER BY created_at DESC LIMIT 1`).bind(staff.schoolId, batchRef).first();
  if (existing && !body.replace) return { ok: true, existing: true, batch: publicBatch(existing) };
  if (existing && body.replace) {
    await db.prepare("UPDATE vyeti_batches SET status = 'cancelled', hold_reason = 'REPLACED', updated_at = ?3 WHERE id = ?1 AND school_id = ?2").bind(existing.id, staff.schoolId, t).run();
  }
  const { settings } = await readVyetiSettings(db, staff.schoolId);
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO vyeti_batches (id, school_id, school_name, batch_ref, kind, title, source, source_campaign_id, plan, status, send_at, needs_approval, owners_total, created_by, created_role, created_at, updated_at)
     VALUES (?1, ?2, ?15, ?3, ?4, ?5, ?6, ?7, ?8, 'preparing', ?9, ?10, ?11, ?12, ?13, ?14, ?14)`
  ).bind(id, staff.schoolId, batchRef, s(body.kind, 20) || 'exam', s(body.title, 120), s(body.source, 20) || 'manual', s(body.sourceCampaignId, 60) || null, plan,
    Math.floor(sendAt), settings.needsApproval ? 1 : 0, Math.max(0, Math.floor(Number(body.ownersTotal) || 0)), staff.email, staff.role, t, staff.schoolName || '').run();
  return { ok: true, existing: false, batch: publicBatch(await loadBatch(db, staff.schoolId, id)) };
}

/** The browser's final messages (links filled in). Makes the batch ready. Allowed until sending starts. */
export async function saveBatchMessages(env, staff, body) {
  const db = env.DB;
  assertCanSend(staff, await getSchoolSettings(db, staff.schoolId));
  const b = await loadBatch(db, staff.schoolId, body.id);
  if (!ACTIVE.includes(b.status)) throw new HttpError(409, 'BATCH_LOCKED', 'Kundi hili haliwezi kubadilishwa tena (limetumwa au limesitishwa).', 'Batch is not editable.');
  const list = Array.isArray(body.messages) ? body.messages : [];
  if (list.length > MAX_BATCH_MESSAGES) throw new HttpError(413, 'TOO_MANY', `Ujumbe mwingi mno (zaidi ya ${MAX_BATCH_MESSAGES}).`, 'Too many messages.');
  const rows = [];
  const seen = new Set();
  list.forEach((m, i) => {
    const p = core.normalizeTzPhone(m && m.phone);
    const text = String(m && m.text || '').trim();
    if (p.status !== 'VALID' || !text || seen.has(p.msisdn)) return;
    seen.add(p.msisdn);
    rows.push({ idx: i, msisdn: p.msisdn, text, ref: m.ref === undefined || m.ref === null ? null : String(m.ref).slice(0, 120), parts: core.countSmsParts(text).parts });
  });
  const units = rows.reduce((a, r) => a + r.parts, 0);
  const t = Date.now();
  const stmts = [
    db.prepare('DELETE FROM vyeti_messages WHERE batch_id = ?1').bind(b.id),
    db.prepare(`INSERT INTO vyeti_messages (batch_id, idx, msisdn, text, ref, parts, removed)
      SELECT ?1, json_extract(value, '$.idx'), json_extract(value, '$.msisdn'), json_extract(value, '$.text'), json_extract(value, '$.ref'), json_extract(value, '$.parts'), 0 FROM json_each(?2)`).bind(b.id, JSON.stringify(rows)),
    db.prepare(`UPDATE vyeti_batches SET status = CASE WHEN status = 'preparing' THEN 'scheduled' ELSE status END,
      hold_reason = CASE WHEN hold_reason = 'NOT_READY' THEN NULL ELSE hold_reason END, est_units = ?3, messages_total = ?4, updated_at = ?5 WHERE id = ?1 AND school_id = ?2`).bind(b.id, staff.schoolId, units, rows.length, t),
  ];
  await db.batch(stmts);
  return { ok: true, batch: publicBatch(await loadBatch(db, staff.schoolId, b.id)), messages: rows.length, units };
}

export async function updateBatch(env, staff, body) {
  const db = env.DB;
  const settings = await getSchoolSettings(db, staff.schoolId);
  assertCanSend(staff, settings);
  const b = await loadBatch(db, staff.schoolId, body.id);
  const t = Date.now();
  const action = String(body.action || '');
  if (!ACTIVE.includes(b.status)) throw new HttpError(409, 'BATCH_LOCKED', 'Kundi hili limeshatumwa au limesitishwa.', 'Batch is not active.');
  if (action === 'cancel') {
    await db.prepare("UPDATE vyeti_batches SET status = 'cancelled', hold_reason = NULL, cancelled_by = ?3, updated_at = ?4 WHERE id = ?1 AND school_id = ?2").bind(b.id, staff.schoolId, staff.email, t).run();
  } else if (action === 'reschedule' || action === 'send_now') {
    const when = action === 'send_now' ? t : Number(body.sendAt);
    if (!Number.isFinite(when) || when < t - DAY || when > t + 120 * DAY) throw new HttpError(400, 'BAD_TIME', 'Muda wa kutuma si sahihi.', 'sendAt out of range.');
    await db.prepare(`UPDATE vyeti_batches SET send_at = ?3, status = CASE WHEN status = 'held' THEN (CASE WHEN messages_total > 0 THEN 'scheduled' ELSE 'preparing' END) ELSE status END,
      hold_reason = NULL, updated_at = ?4 WHERE id = ?1 AND school_id = ?2`).bind(b.id, staff.schoolId, Math.floor(when), t).run();
  } else if (action === 'approve') {
    if (!APPROVER_ROLES.includes(staff.role)) throw new HttpError(403, 'NOT_APPROVER', 'Idhini inatolewa na Mwalimu Mkuu au Mkurugenzi tu.', 'Only the head teacher or director may approve.');
    await db.prepare(`UPDATE vyeti_batches SET approved_by = ?3, approved_at = ?4, status = CASE WHEN status = 'held' AND hold_reason = 'NEEDS_APPROVAL' THEN 'scheduled' ELSE status END,
      hold_reason = CASE WHEN hold_reason = 'NEEDS_APPROVAL' THEN NULL ELSE hold_reason END, updated_at = ?4 WHERE id = ?1 AND school_id = ?2`).bind(b.id, staff.schoolId, staff.email, t).run();
  } else {
    throw new HttpError(400, 'BAD_ACTION', 'Kitendo hakijulikani.', 'Unknown action.');
  }
  let ran = null;
  if (action === 'send_now') ran = await runBatch(env, b.id, t);
  return { ok: true, batch: publicBatch(await loadBatch(db, staff.schoolId, b.id)), ran };
}

export async function listBatches(env, staff) {
  if (!staff.belongs) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa kwa shule hii.', 'Not a member of this school.');
  const { results } = await env.DB.prepare(
    `SELECT id, school_id, batch_ref, kind, title, source, source_campaign_id, status, send_at, needs_approval, approved_by, approved_at, owners_total, messages_total, est_units, hold_reason,
            campaign_id, sent_count, failed_count, units_used, created_by, created_at, updated_at, cancelled_by
     FROM vyeti_batches WHERE school_id = ?1 ORDER BY created_at DESC LIMIT 40`
  ).bind(staff.schoolId).all();
  return { ok: true, now: Date.now(), batches: (results || []).map(publicBatch) };
}

export async function getBatch(env, staff, id) {
  if (!staff.belongs) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa kwa shule hii.', 'Not a member of this school.');
  const b = await loadBatch(env.DB, staff.schoolId, id);
  const { results } = await env.DB.prepare('SELECT idx, msisdn, text, ref, parts, removed FROM vyeti_messages WHERE batch_id = ?1 ORDER BY idx').bind(b.id).all();
  return { ok: true, batch: { ...publicBatch(b), plan: b.plan }, messages: results || [] };
}

// ------------------------------------------------------------------ sending (cron + "Tuma sasa")
async function hold(db, b, reason, t) {
  await db.prepare("UPDATE vyeti_batches SET status = 'held', hold_reason = ?2, updated_at = ?3 WHERE id = ?1 AND status IN ('scheduled', 'held')").bind(b.id, reason, t).run();
  return { id: b.id, held: reason };
}

/** Start (reserve the WHOLE batch from the wallet + open the campaign) — or refuse and hold. */
async function startBatch(env, b, t) {
  const db = env.DB;
  if (Number(b.needs_approval) === 1 && !b.approved_at) return hold(db, b, 'NEEDS_APPROVAL', t);
  const cfg = await getConfig(db);
  const mode = cfg.mode;
  if (mode === 'live' && String(env.LIVE_ENABLED) !== 'true') return hold(db, b, 'LIVE_LOCKED', t);
  const sender = await resolveSender(env, db, cfg, b.school_id, mode);
  if (!sender.senderId) return hold(db, b, 'NO_SENDER', t);
  const row = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(parts), 0) AS units FROM vyeti_messages WHERE batch_id = ?1 AND removed = 0').bind(b.id).first();
  const units = Number(row?.units || 0);
  if (!Number(row?.n || 0)) {
    await db.prepare("UPDATE vyeti_batches SET status = 'sent', hold_reason = 'EMPTY', updated_at = ?2 WHERE id = ?1").bind(b.id, t).run();
    return { id: b.id, sent: 0 };
  }
  const bucket = bucketForMode(mode);
  const settings = await getSchoolSettings(db, b.school_id);
  const used = await unitsUsedToday(db, b.school_id, bucket);
  if (used + units > settings.dailyLimit) return hold(db, b, 'DAILY_LIMIT', t);
  // Claim the batch first (only one runner may start it), then reserve the whole batch.
  const claim = await db.prepare("UPDATE vyeti_batches SET status = 'sending', hold_reason = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'scheduled'").bind(b.id, t).run();
  if (Number(claim.meta?.changes || 0) !== 1) return { id: b.id, skipped: 'not scheduled' };
  const actor = `auto:${b.created_by}`;
  const d = await debit(db, { schoolId: b.school_id, bucket, units, kind: 'reserve', ref: `vyeti:${b.id}`, note: 'Vyeti batch (whole batch)', actor });
  if (!d.ok) {
    await db.prepare("UPDATE vyeti_batches SET status = 'held', hold_reason = 'INSUFFICIENT_BALANCE', updated_at = ?2 WHERE id = ?1").bind(b.id, t).run();
    return { id: b.id, held: 'INSUFFICIENT_BALANCE', required: units, balance: d.balance };
  }
  const campaignId = await uuidFromString(`somap-vyeti:${b.id}`);
  await db.batch([
    db.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'certificates', ?5, ?6, ?7, ?8, 'open', ?9, ?10, ?11, ?11)`)
      .bind(campaignId, b.school_id, bucket, mode, `Vyeti • ${b.title || b.batch_ref}`.slice(0, 120), sender.senderId, b.created_by, b.created_role || '', Number(row.n), units, t),
    db.prepare('UPDATE vyeti_batches SET campaign_id = ?2, reserved_units = ?3, send_mode = ?4, updated_at = ?5 WHERE id = ?1').bind(b.id, campaignId, units, mode, t),
  ]);
  return { id: b.id, started: true, campaignId, units };
}

/** One chunk of a sending batch: units come from the batch reservation (no new debit). */
async function sendBatchChunk(env, b, campaign, chunkIndex, schoolName) {
  const db = env.DB;
  const actor = { email: `auto:${b.created_by}` };
  let chunk = await loadChunk(db, campaign.id, chunkIndex);
  if (chunk && (chunk.status === 'done' || chunk.status === 'failed')) return { chunkIndex, replay: true };
  if (!chunk) {
    const { results: rows } = await db.prepare('SELECT idx, msisdn, text, ref, parts FROM vyeti_messages WHERE batch_id = ?1 AND removed = 0 ORDER BY idx LIMIT ?2 OFFSET ?3')
      .bind(b.id, MAX_CHUNK, chunkIndex * MAX_CHUNK).all();
    const planned = (rows || []).reduce((a, r) => a + Number(r.parts || 0), 0);
    const prefixes = (await prefixRuleFor(db, b.school_id, campaign.sender_id, campaign.mode)) ? schoolPrefixes(schoolName) : null;
    const v = validateItems((rows || []).map((r) => ({ phone: r.msisdn, text: r.text, ref: r.ref })), prefixes);
    const rejected = v.rejected;
    let accepted = v.accepted;
    const t = Date.now();
    if (accepted.length) {
      const phones = JSON.stringify(accepted.map((a) => a.msisdn));
      const recent = await db.prepare(`SELECT msisdn, text_hash FROM messages WHERE school_id = ?1 AND bucket = ?2 AND created_at > ?3 AND status NOT IN ('failed', 'rejected')
        AND msisdn IN (SELECT value FROM json_each(?4))`).bind(b.school_id, campaign.bucket, t - DAY, phones).all();
      const recentSet = new Set((recent.results || []).map((r) => `${r.msisdn}|${r.text_hash}`));
      const kept = [];
      for (const a of accepted) {
        a.hash = await sha256Hex(a.text);
        if (recentSet.has(`${a.msisdn}|${a.hash}`)) rejected.push({ index: a.index, phone: a.msisdn, reason: 'DUPLICATE_24H', ref: a.ref });
        else kept.push(a);
      }
      accepted = await dropFailedTwice(db, b.school_id, kept, rejected);
    }
    const reserved = accepted.reduce((a, x) => a + x.parts, 0);
    // The batch reserved `planned` for these rows; give back what was rejected here.
    if (planned > reserved) await credit(db, { schoolId: b.school_id, bucket: campaign.bucket, units: planned - reserved, kind: 'refund', ref: `${campaign.id}#${chunkIndex}`, note: `${rejected.length} rejected before sending`, actor: actor.email });
    const idemKey = await uuidFromString(`somap-sms:${campaign.id}:${chunkIndex}`);
    const ok = accepted.map((a) => ({ id: crypto.randomUUID(), item: a.index, msisdn: a.msisdn, text: a.text, hash: a.hash, ref: a.ref, est: a.parts }));
    const rej = rejected.map((r) => ({ id: crypto.randomUUID(), item: r.index, msisdn: r.phone || null, ref: r.ref || null, reason: r.reason }));
    await db.batch([
      db.prepare(`INSERT INTO chunks (campaign_id, chunk_index, school_id, idem_key, status, units_reserved, item_count, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`)
        .bind(campaign.id, chunkIndex, b.school_id, idemKey, accepted.length ? 'reserved' : 'done', reserved, accepted.length + rejected.length, t),
      db.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
        SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.item'), ?3, ?4, json_extract(value, '$.msisdn'), json_extract(value, '$.text'),
               json_extract(value, '$.hash'), json_extract(value, '$.ref'), json_extract(value, '$.est'), 'pending', ?5, ?5 FROM json_each(?6)`)
        .bind(campaign.id, chunkIndex, b.school_id, campaign.bucket, t, JSON.stringify(ok)),
      db.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, ref, units_est, units, status, failure_reason, created_at, updated_at)
        SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.item'), ?3, ?4, json_extract(value, '$.msisdn'), json_extract(value, '$.ref'), 0, 0, 'rejected', json_extract(value, '$.reason'), ?5, ?5 FROM json_each(?6)`)
        .bind(campaign.id, chunkIndex, b.school_id, campaign.bucket, t, JSON.stringify(rej)),
    ]);
    if (!accepted.length) {
      await db.prepare('UPDATE chunks SET result = ?3 WHERE campaign_id = ?1 AND chunk_index = ?2').bind(campaign.id, chunkIndex, JSON.stringify({ ok: true, status: 'done', rejected })).run();
      return { chunkIndex, sent: 0, rejected: rejected.length };
    }
    chunk = await loadChunk(db, campaign.id, chunkIndex);
  }
  // reserved or unknown: (re)dispatch with the SAME idempotency key — never sent twice.
  const r = await dispatchChunk(env, actor, campaign, chunk);
  return { chunkIndex, status: r.status, sent: r.sent || 0, failed: r.failed || 0, retry: Boolean(r.retry) };
}

/** Advance one batch: start it if due, then send up to CHUNKS_PER_RUN chunks. */
export async function runBatch(env, id, now = Date.now()) {
  const db = env.DB;
  let b = await db.prepare('SELECT * FROM vyeti_batches WHERE id = ?1').bind(id).first();
  if (!b) return { id, missing: true };
  if (b.status === 'scheduled' || b.status === 'held') {
    if (b.status === 'held' && !['NEEDS_APPROVAL', 'NOT_READY'].includes(b.hold_reason)) return { id, held: b.hold_reason };
    if (Number(b.send_at) > now) return { id, notDue: true };
    if (b.status === 'held') {
      if (Number(b.needs_approval) === 1 && !b.approved_at) return { id, held: 'NEEDS_APPROVAL' };
      await db.prepare("UPDATE vyeti_batches SET status = 'scheduled', hold_reason = NULL WHERE id = ?1 AND status = 'held'").bind(id).run();
    }
    const started = await startBatch(env, { ...b, status: 'scheduled' }, now);
    if (!started.started) return started;
    b = await db.prepare('SELECT * FROM vyeti_batches WHERE id = ?1').bind(id).first();
  }
  if (b.status !== 'sending') return { id, status: b.status };
  const campaign = await db.prepare('SELECT * FROM campaigns WHERE id = ?1').bind(b.campaign_id).first();
  const total = Number((await db.prepare('SELECT COUNT(*) AS n FROM vyeti_messages WHERE batch_id = ?1 AND removed = 0').bind(id).first())?.n || 0);
  const chunks = Math.ceil(total / MAX_CHUNK);
  let ran = 0; let unknown = false;
  const out = [];
  for (let c = 0; c < chunks && ran < CHUNKS_PER_RUN; c++) {
    const existing = await loadChunk(db, campaign.id, c);
    if (existing && (existing.status === 'done' || existing.status === 'failed')) continue;
    const r = await sendBatchChunk(env, b, campaign, c, b.school_name || '');
    out.push(r);
    ran += 1;
    if (r.retry) { unknown = true; break; }
  }
  const { results: st } = await db.prepare('SELECT status FROM chunks WHERE campaign_id = ?1').bind(campaign.id).all();
  const finished = (st || []).length === chunks && (st || []).every((x) => x.status === 'done' || x.status === 'failed');
  const t = Date.now();
  const c2 = await db.prepare('SELECT sent_count, failed_count, units_used FROM campaigns WHERE id = ?1').bind(campaign.id).first();
  if (finished) {
    // Whatever the batch reserved and no chunk used is returned (rows removed after reserving, recounts).
    const chunkSum = await db.prepare('SELECT COALESCE(SUM(units_used), 0) AS used FROM chunks WHERE campaign_id = ?1').bind(campaign.id).first();
    await db.batch([
      db.prepare("UPDATE campaigns SET status = 'closed', updated_at = ?2 WHERE id = ?1").bind(campaign.id, t),
      db.prepare("UPDATE vyeti_batches SET status = 'sent', sent_count = ?2, failed_count = ?3, units_used = ?4, sent_at = ?5, updated_at = ?5 WHERE id = ?1")
        .bind(id, Number(c2?.sent_count || 0), Number(c2?.failed_count || 0), Number(chunkSum?.used || 0), t),
    ]);
  } else {
    await db.prepare('UPDATE vyeti_batches SET sent_count = ?2, failed_count = ?3, units_used = ?4, updated_at = ?5 WHERE id = ?1')
      .bind(id, Number(c2?.sent_count || 0), Number(c2?.failed_count || 0), Number(c2?.units_used || 0), t).run();
  }
  return { id, sending: !finished, finished, chunks: out, unknown };
}

/** Cron: flag due-but-not-ready batches, then advance due ones (a few per run). */
export async function runDueBatches(env, now = Date.now()) {
  const db = env.DB;
  await db.prepare("UPDATE vyeti_batches SET hold_reason = 'NOT_READY', updated_at = ?1 WHERE status = 'preparing' AND send_at <= ?1 AND (hold_reason IS NULL OR hold_reason != 'NOT_READY')").bind(now).run();
  await db.prepare("UPDATE vyeti_batches SET status = 'held', hold_reason = 'NEEDS_APPROVAL', updated_at = ?1 WHERE status = 'scheduled' AND send_at <= ?1 AND needs_approval = 1 AND approved_at IS NULL").bind(now).run();
  const { results } = await db.prepare(
    `SELECT id FROM vyeti_batches WHERE (status = 'sending') OR (status = 'scheduled' AND send_at <= ?1) ORDER BY CASE status WHEN 'sending' THEN 0 ELSE 1 END, send_at LIMIT 3`
  ).bind(now).all();
  const out = [];
  for (const r of results || []) {
    try { out.push(await runBatch(env, r.id, now)); } catch (err) { out.push({ id: r.id, error: String(err && err.message || err) }); }
  }
  return out;
}
