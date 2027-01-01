// "Never send the same SMS again to a phone that failed twice" (director, 1 Jan 2027).
// The same SMS = the same words (text hash). Failed = the carrier said it did not arrive: the SMS had reached SwalaSMS
// (it has a gateway id). A whole send that SwalaSMS refused before anything went out is not the phone's failure.
// A delivered copy of the same words clears it. (Needs schema_reach_2.sql: sms_audit.) Every path that makes a message row asks here first.
export const FAILED_TWICE = 'FAILED_TWICE';

/** pairs: [{ msisdn, hash }] -> Set of `msisdn|hash` that must not be sent again. */
export async function failedTwice(db, schoolId, pairs) {
  const out = new Set();
  const list = (pairs || []).filter((p) => p && p.msisdn && p.hash);
  for (let i = 0; i < list.length; i += 300) {
    const part = list.slice(i, i + 300);
    // SwalaSMS's own answer (delivery audit) counts where our row never heard back.
    const { results } = await db.prepare(`SELECT m.msisdn, m.text_hash,
        SUM(CASE WHEN COALESCE(a.status, m.status) IN ('failed', 'rejected') AND m.gateway_uid IS NOT NULL THEN 1 ELSE 0 END) AS f,
        SUM(CASE WHEN COALESCE(a.status, m.status) = 'delivered' THEN 1 ELSE 0 END) AS d
      FROM messages m LEFT JOIN sms_audit a ON a.gateway_uid = m.gateway_uid
      WHERE m.school_id = ?1 AND m.msisdn IN (SELECT DISTINCT json_extract(value, '$.m') FROM json_each(?2))
        AND m.text_hash IN (SELECT DISTINCT json_extract(value, '$.h') FROM json_each(?2))
      GROUP BY m.msisdn, m.text_hash`).bind(schoolId, JSON.stringify(part.map((p) => ({ m: p.msisdn, h: p.hash })))).all();
    for (const r of results || []) if (Number(r.f) >= 2 && !Number(r.d)) out.add(`${r.msisdn}|${r.text_hash}`);
  }
  return out;
}

/** Bulk paths: moves the blocked items from `accepted` (each with .msisdn and .hash) to `rejected`. */
export async function dropFailedTwice(db, schoolId, accepted, rejected) {
  const block = await failedTwice(db, schoolId, accepted.map((a) => ({ msisdn: a.msisdn, hash: a.hash })));
  if (!block.size) return accepted;
  const kept = [];
  for (const a of accepted) {
    if (block.has(`${a.msisdn}|${a.hash}`)) rejected.push({ index: a.index, phone: a.msisdn, reason: FAILED_TWICE, ref: a.ref });
    else kept.push(a);
  }
  return kept;
}
