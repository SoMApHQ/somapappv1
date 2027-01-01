// Rows read and written in D1 today, counted by the Worker itself (director, 2 Jan 2027, after D1 stopped on 1 Jan at
// 7:28 pm: more than 5,000,000 rows read in one day). Every request and every cron run adds what its queries read
// (D1's own meta.rows_read / rows_written) to d1_usage for the UTC day (Cloudflare's day), in one small write.
// At 70% of the free plan's daily reads (or writes) the director gets ONE SMS that day (first KAZI_TEST_PHONES).
// Queries run by hand with wrangler are not in this count.
import smsCore from '../../shared/sms_core.js';
import { SOCRATES_ID } from './auth.js';

export const FREE_READS = 5000000;
export const FREE_WRITES = 100000;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

function wrapStmt(s, c) {
  return {
    _inner: s,
    bind: (...a) => wrapStmt(s.bind(...a), c),
    async all() { const r = await s.all(); c.add(r && r.meta); return r; },
    async run() { const r = await s.run(); c.add(r && r.meta); return r; },
    async first(col) { const r = await s.all(); c.add(r && r.meta); const row = (r && r.results && r.results[0]) ?? null; return col ? (row ? row[col] ?? null : null) : row; },
    raw: (...a) => s.raw(...a),
  };
}

/** A D1 binding that counts what its queries read and write. One per database (caches keyed by the database keep working). */
const WRAPS = new WeakMap();
export function countingDb(db) {
  if (db && db.__raw) db = db.__raw;
  if (WRAPS.has(db)) return WRAPS.get(db);
  const c = { reads: 0, writes: 0, add(m) { if (m) { this.reads += Number(m.rows_read || 0); this.writes += Number(m.rows_written || 0); } } };
  const wrapped = {
    prepare: (sql) => wrapStmt(db.prepare(sql), c),
    async batch(stmts) { const r = await db.batch(stmts.map((x) => (x && x._inner) || x)); for (const x of r || []) c.add(x && x.meta); return r; },
    exec: (...a) => db.exec(...a),
    dump: (...a) => db.dump(...a),
    __raw: db,
  };
  const out = { db: wrapped, counter: c, raw: db };
  WRAPS.set(db, out);
  return out;
}

/** Adds this request's rows to today's count; tells the director once a day at 70%. Never throws. */
export async function flushUsage(env, raw, counter, send) {
  if (!counter.reads && !counter.writes) return null;
  // Several requests share the counter: take what is there now (and give it back if the write fails).
  const reads = counter.reads; const writes = counter.writes; counter.reads = 0; counter.writes = 0;
  try {
    const now = Date.now(); const day = dayOf(now);
    const r = await raw.prepare(`INSERT INTO d1_usage (day, reads, writes, updated_at) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(day) DO UPDATE SET reads = reads + excluded.reads, writes = writes + excluded.writes, updated_at = excluded.updated_at RETURNING reads, writes, alerted`)
      .bind(day, reads, writes, now).first();
    if (!r || Number(r.alerted)) return r;
    const readLimit = Number(env.D1_READ_LIMIT) || FREE_READS; const writeLimit = Number(env.D1_WRITE_LIMIT) || FREE_WRITES;
    if (Number(r.reads) < 0.7 * readLimit && Number(r.writes) < 0.7 * writeLimit) return r;
    const won = await raw.prepare('UPDATE d1_usage SET alerted = 1 WHERE day = ?1 AND alerted = 0').bind(day).run();
    if (!Number(won && won.meta && won.meta.changes)) return r; // another request already told him
    const phone = String(env.KAZI_TEST_PHONES || '').split(/[,\s]+/).map((p) => smsCore.normalizeTzPhone(p)).find((p) => p.status === 'VALID');
    if (phone && send) {
      const pr = Math.round((Number(r.reads) * 100) / readLimit); const pw = Math.round((Number(r.writes) * 100) / writeLimit);
      const text = `SoMAp: database imetumika ${Math.max(pr, pw)}% ya kikomo cha leo (kusoma ${pr}%, kuandika ${pw}%). Ikifika 100% inasimama hadi saa 9 usiku.`;
      await send({ schoolId: env.D1_ALERT_SCHOOL || SOCRATES_ID, msisdn: phone.msisdn, text, ref: `d1usage:${day}`, seed: `somap-d1usage:${day}`, actor: 'auto:d1usage', purpose: 'other', name: 'Database: 70% ya leo', refPrefix: 'd1usage' }).catch(() => null);
    }
    return r;
  } catch (_) { counter.reads += reads; counter.writes += writes; return null; }
}

export async function usageToday(db, env) {
  const r = await db.prepare('SELECT day, reads, writes, alerted, updated_at FROM d1_usage WHERE day = ?1').bind(dayOf(Date.now())).first().catch(() => null);
  return { day: dayOf(Date.now()), reads: Number(r?.reads || 0), writes: Number(r?.writes || 0), alerted: Boolean(r && Number(r.alerted)), readLimit: Number(env.D1_READ_LIMIT) || FREE_READS, writeLimit: Number(env.D1_WRITE_LIMIT) || FREE_WRITES };
}

/** D1 stopped (daily limit) or out of reach: the pages get a kind "resting" answer, never a crash. */
export function isDbDown(err) {
  const m = String((err && (err.message || err.cause && err.cause.message)) || err || '');
  return /D1_ERROR|D1 DB/i.test(m) && /exceed|limit|quota|overloaded|unavailable|storage|network connection|reset|timed? ?out/i.test(m);
}
