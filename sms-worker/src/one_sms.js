// One automatic SMS (a parent confirmation or a Head of Finance alert), paid from the school wallet.
// Idempotent by `seed`: a retry re-dispatches the same chunk with the same gateway key, never a second SMS.
// Same steps as Fomu's office SMS (fomu.js sendStaffSms), with the purpose and limits as parameters.
import fomu from '../../shared/fomu_core.js';
import { bucketForMode, credit, debit, getConfig, getSchoolSettings } from './db.js';
import { dispatchChunk, loadChunk, prefixRuleFor, resolveSender, schoolPrefixes, unitsUsedToday, validateItems } from './send.js';
import { sha256Hex, uuidFromString } from './util.js';
import { FAILED_TWICE, failedTwice } from './failguard.js';

const DAY = 24 * 3600 * 1000;

/**
 * opts: { schoolId, msisdn, text, ref, seed, actor, purpose, name, refPrefix, perPhoneDay }
 * -> { status } (sent / failed / a refusal reason) or { held } (try again later: no balance, gateway unsure).
 */
export async function sendOneSms(env, opts) {
  const { schoolId, msisdn, text, ref, seed, actor } = opts;
  const purpose = opts.purpose || 'other';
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
      main.prepare("SELECT COUNT(*) AS n FROM messages WHERE school_id = ?1 AND msisdn = ?2 AND created_at > ?3 AND ref LIKE ?4 AND status NOT IN ('failed', 'rejected')")
        .bind(schoolId, msisdn, t - DAY, `${opts.refPrefix || purpose}:%`).first(),
      getSchoolSettings(main, schoolId),
      unitsUsedToday(main, schoolId, bucket),
    ]);
    const v = validateItems([{ phone: msisdn, text, ref }], prefixRule ? schoolPrefixes(schoolName) : null);
    if (!v.accepted.length) return { status: v.rejected[0]?.reason || 'REJECTED' };
    const item = v.accepted[0];
    if (item.parts !== 1) return { status: 'NOT_ONE_PART' };
    if (Number(sameDay?.n || 0) >= Number(opts.perPhoneDay || 10)) return { status: 'PHONE_DAILY_CAP' };
    if ((await failedTwice(main, schoolId, [{ msisdn: item.msisdn, hash: await sha256Hex(item.text) }])).size) return { status: FAILED_TWICE };
    if (used + 1 > settings.dailyLimit) return { held: 'DAILY_LIMIT' };
    const reserveRef = `${campaignId}#0`;
    const paid = await debit(main, { schoolId, bucket, units: 1, kind: 'reserve', ref: reserveRef, note: opts.name || purpose, actor });
    if (!paid.ok) return { held: 'INSUFFICIENT_BALANCE' };
    const idemKey = await uuidFromString(`somap-sms:${campaignId}:0`);
    try {
      await main.batch([
        main.prepare(`INSERT INTO campaigns (id, school_id, bucket, mode, purpose, name, sender_id, created_by, created_role, status, est_recipients, est_units, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?5, 'closed', 1, 1, ?9, ?9)`).bind(campaignId, schoolId, bucket, mode, purpose, opts.name || purpose, sender.senderId, actor, t),
        main.prepare("INSERT INTO chunks (campaign_id, chunk_index, school_id, idem_key, status, units_reserved, item_count, created_at, updated_at) VALUES (?1, 0, ?2, ?3, 'reserved', 1, 1, ?4, ?4)").bind(campaignId, schoolId, idemKey, t),
        main.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
          VALUES (?1, ?2, 0, 0, ?3, ?4, ?5, ?6, ?7, ?8, 1, 'pending', ?9, ?9)`).bind(crypto.randomUUID(), campaignId, schoolId, bucket, item.msisdn, item.text, await sha256Hex(item.text), item.ref, t),
      ]);
    } catch (_) {
      await credit(main, { schoolId, bucket, units: 1, kind: 'refund', ref: reserveRef, note: `${purpose} SMS already started`, actor });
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
