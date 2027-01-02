// Parents' amounts refresh by themselves (director, 2 Jan 2027). Nobody has to keep finance.html or approvals.html open.
//   1. A payment is decided on any page or phone: approvals.html tells the Worker (/refs/status), and the 10-minute look at
//      approvalsPending sees that it is gone. Either way the child is put in st_dirty.
//   2. The amounts job (its own cron, so it has its own limits) brings up to KIDS_PER_RUN children up to date: amounts_core.js.
//   3. At night every copy is compared with Finance once, so a payment corrected or cancelled by hand is found too.
//   4. A child that cannot be worked out exactly gets needs = why: no fee SMS until finance.html has been opened.
//   5. Before a fee SMS: gate(). Old amounts hold the SMS and the director gets one SMS.
// Firebase is only read. Nothing to do = one empty D1 read, nothing from Firebase.
import smsCore from '../../shared/sms_core.js';
import stCore from '../../shared/statement_core.js';
import { balanceOf, bringUpToDate } from './amounts_core.js';
import { usageToday } from './d1usage.js';

export const AMOUNTS_CRON = '5-59/10 * * * *';
export const KIDS_PER_RUN = 8;            // 21 shared reads + 3 per child stay below the free plan's 50 calls per run
const HOUR = 3600 * 1000; const EAT = 3 * HOUR;
const CHECK_EVERY = 20 * HOUR;            // the night check
export const OLD_AFTER = 30 * HOUR;       // one missed night is seen before the SMS
const WAIT_FOR_JOB = 60 * 60 * 1000;      // how long a fee SMS waits for children still in the queue
const MANY_OLD = 20;                      // more old copies than this: the whole SMS is held
const SOC = 'socrates-school';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const hourOf = (now) => new Date(now + EAT).getUTCHours();
const yearOf = (now) => new Date(now + EAT).getUTCFullYear();

/** Children to bring up to date. A payment of last year also changes what is carried into this year. */
export async function markDirty(db, schoolId, rows, now) {
  const out = new Map();
  for (const r of rows || []) {
    const y = Number(r.year); const id = String(r.studentId || '');
    if (!Number.isInteger(y) || y < 2026 || !ID_RE.test(id)) continue;
    out.set(`${y}|${id}`, { y, id, why: String(r.why || 'payment').slice(0, 30) }); out.set(`${y + 1}|${id}`, { y: y + 1, id, why: 'carry' });
  }
  if (!out.size) return 0;
  // Only children who have a copy: nobody else has anything to bring up to date.
  const r = await db.prepare(`INSERT INTO st_dirty (school_id, year, student_id, why, at) SELECT s.school_id, s.year, s.student_id, json_extract(j.value, '$.why'), ?2
      FROM json_each(?3) j JOIN st_snapshots s ON s.school_id = ?1 AND s.year = json_extract(j.value, '$.y') AND s.student_id = json_extract(j.value, '$.id') WHERE true
      ON CONFLICT(school_id, year, student_id) DO UPDATE SET why = excluded.why, at = excluded.at, tries = 0`).bind(schoolId, now, JSON.stringify([...out.values()])).run();
  return Number(r.meta?.changes || 0);
}

/** Fed with the approvalsPending trees the 10-minute job has read anyway. What disappeared was decided: those children are checked. */
export async function watchPending(db, schoolId, trees, now) {
  if (trees.some((t) => t === undefined)) return 0; // a failed read is not an empty list
  const seen = {};
  const visit = (id, r) => {
    if (!r || typeof r !== 'object') return;
    const mod = String(r.sourceModule || '').toLowerCase(); const mp = r.modulePayload || {};
    const config = mod === 'financeconfig' || mod === 'debttransfer' || Boolean(mp.compliance);
    if (mod !== 'finance' && !config) return;
    const year = Number(r.forYear || r.academicYear); if (!Number.isInteger(year)) return;
    seen[id] = [config ? 'c' : 'p', String(mp.studentKey || mp.studentId || r.studentId || ''), year];
  };
  for (const tree of trees) for (const [k, v] of Object.entries(tree && typeof tree === 'object' ? tree : {})) {
    if (/^\d{4}$/.test(k) && v && typeof v === 'object' && !v.sourceModule) Object.entries(v).forEach(([id, r]) => visit(id, r)); else visit(k, v);
  }
  const text = JSON.stringify(Object.fromEntries(Object.entries(seen).sort(([a], [b]) => (a < b ? -1 : 1))));
  const row = await db.prepare('SELECT pending FROM st_watch WHERE school_id = ?1').bind(schoolId).first();
  if (row && row.pending === text) return 0;
  let before = {}; try { before = row ? JSON.parse(row.pending) : {}; } catch (_) { before = {}; }
  const gone = Object.entries(before).filter(([id]) => !seen[id]).map(([, v]) => v);
  let n = await markDirty(db, schoolId, gone.filter((g) => g[1]).map((g) => ({ year: g[2], studentId: g[1], why: g[0] === 'c' ? 'plan' : 'payment' })), now);
  // A change for a whole class (no single child): every copy of that year is checked.
  for (const y of new Set(gone.filter((g) => g[0] === 'c' && !g[1]).map((g) => g[2]))) {
    const r = await db.prepare("INSERT INTO st_dirty (school_id, year, student_id, why, at) SELECT school_id, year, student_id, 'class', ?3 FROM st_snapshots WHERE school_id = ?1 AND year = ?2 ON CONFLICT(school_id, year, student_id) DO NOTHING").bind(schoolId, y, now).run();
    n += Number(r.meta?.changes || 0);
  }
  await db.prepare('INSERT INTO st_watch (school_id, pending, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(school_id) DO UPDATE SET pending = excluded.pending, updated_at = excluded.updated_at').bind(schoolId, text, now).run();
  return n;
}

// ------------------------------------------------------------------ today's Finance data
const SHARED = (y) => ({ enrollments: `enrollments/${y}`, classFees: `feesStructure/${y}`, overrides: `studentOverrides/${y}`, studentPlans: `finance/${y}/studentPlans`, fees: `studentFees/${y}`,
  legacyFees: `finance/${y}/studentFees`, plans: `installmentPlans/${y}`, financePlans: `finance/${y}/plans`, carryForward: `financeCarryForward/${y}` });
function financeOf(fb, schoolId) {
  const pre = schoolId === SOC ? '' : `schools/${schoolId}/`; const memo = new Map();
  const get = (p) => { if (!memo.has(p)) memo.set(p, fb.get(pre + p, { fresh: true })); return memo.get(p); };
  return async (y, id, withExtensions) => {
    const names = Object.entries({ ...SHARED(y), anchor: 'enrollments/2025', student: `students/${id}`, ledger: `financeLedgers/${y}/${id}`, ...(withExtensions ? { extensions: `financeDeadlineExtensions/${y}` } : {}) });
    const vals = await Promise.all(names.map(([, p]) => get(p)));
    const raw = Object.fromEntries(names.map(([k], i) => [k, vals[i]]));
    // finance.html keeps the fees typed on studentFees/ only for the main school's old list; other schools have one list.
    if (schoolId !== SOC) raw.legacyFees = {};
    return raw;
  };
}
/** The short summary that scheduled SMS use (same as statement.js saveSnapshots). */
export function briefOf(full, t) {
  const st = stCore.statusOf(full, t);
  const phones = [...new Set(String(full.phone || '').split(/[,;/|]|\bna\b|\bor\b/i).map((p) => smsCore.normalizeTzPhone(p)).filter((p) => p.status === 'VALID').map((p) => p.msisdn))].slice(0, 3);
  return JSON.stringify({ si: stCore.statusInputOf(full), name: full.name, fullName: full.fullName, cls: full.cls, carry: full.carry || null, phones, kind: st.kind });
}

// ------------------------------------------------------------------ the job
async function bringUp(env, fb, schoolId, year, rows, now) {
  const db = env.DB; const load = financeOf(fb, schoolId); const res = { school: schoolId, year, checked: 0, updated: 0, needs: 0, failed: 0 };
  const { results: copies } = await db.prepare('SELECT student_id, data, made_at, needs FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND student_id IN (SELECT value FROM json_each(?3))').bind(schoolId, year, JSON.stringify(rows.map((r) => r.student_id))).all();
  const byId = new Map((copies || []).map((c) => [c.student_id, c])); const stmts = [];
  const done = (id) => stmts.push(db.prepare('DELETE FROM st_dirty WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND at <= ?4').bind(schoolId, year, id, now));
  for (const { student_id: id } of rows) {
    const c = byId.get(id); if (!c) { done(id); continue; }
    try {
      const old = JSON.parse(c.data); const raw = await load(year, id, true);
      const before = year - 1 >= 2025 ? await load(year - 1, id, false) : null;
      const prevBalance = before ? balanceOf({ schoolId, raw: before, id, year: year - 1, now }) : 0;
      const was = Number(old.carry && old.carry.amount) || 0;
      // No payments in last year's list: finance.html then looks in the old approvals. Only it can say what is carried.
      let r = before && !before.ledger && Math.round(prevBalance) !== was ? { ok: false, why: 'CARRY_CHANGED' } : bringUpToDate({ schoolId, old, raw, id, year, prevBalance, now });
      res.checked++;
      // finance.html saved a newer copy while this one was worked out: that one wins (made_at must still be the same).
      if (!r.ok) { res.needs++; stmts.push(db.prepare('UPDATE st_snapshots SET needs = ?4, checked_at = ?5 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND made_at = ?6').bind(schoolId, year, id, r.why, now, c.made_at)); }
      else if (r.same && r.data.phone === String(old.phone || '') && r.data.fullName === old.fullName) stmts.push(db.prepare('UPDATE st_snapshots SET needs = NULL, checked_at = ?4 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND made_at = ?5').bind(schoolId, year, id, now, c.made_at));
      else {
        const full = { ...r.data, madeAt: now }; res.updated++;
        stmts.push(db.prepare("UPDATE st_snapshots SET data = ?4, brief = ?5, made_at = ?6, made_by = 'auto:amounts', checked_at = ?6, needs = NULL WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND made_at = ?7").bind(schoolId, year, id, JSON.stringify(full), briefOf(full, now), now, c.made_at));
      }
      done(id);
    } catch (err) {
      res.failed++; console.log('amounts child error', year, String((err && err.message) || err).slice(0, 160));
      stmts.push(db.prepare('UPDATE st_dirty SET tries = tries + 1 WHERE school_id = ?1 AND year = ?2 AND student_id = ?3').bind(schoolId, year, id));
      // Six tries (an hour) without an answer: no doubtful amount goes out; the night check tries again.
      stmts.push(db.prepare("UPDATE st_snapshots SET needs = 'NOT_READ' WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND EXISTS (SELECT 1 FROM st_dirty d WHERE d.school_id = ?1 AND d.year = ?2 AND d.student_id = ?3 AND d.tries >= 6)").bind(schoolId, year, id));
      stmts.push(db.prepare('DELETE FROM st_dirty WHERE school_id = ?1 AND year = ?2 AND student_id = ?3 AND tries >= 6').bind(schoolId, year, id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  return res;
}
export async function runAmounts(env, fb, now = Date.now()) {
  const db = env.DB;
  // The newest year first (its parents get the SMS); last year's own copies after it.
  const first = await db.prepare('SELECT school_id, year FROM st_dirty ORDER BY year DESC, at LIMIT 1').first();
  if (first) {
    const { results } = await db.prepare('SELECT student_id FROM st_dirty WHERE school_id = ?1 AND year = ?2 ORDER BY at LIMIT ?3').bind(first.school_id, first.year, KIDS_PER_RUN).all();
    return [await bringUp(env, fb, first.school_id, Number(first.year), results || [], now)];
  }
  const h = hourOf(now); if (h < 20 && h >= 5) return [];
  const use = await usageToday(db, env).catch(() => null);
  if (use && (use.reads >= 0.7 * use.readLimit || use.writes >= 0.7 * use.writeLimit)) return [];
  // The night check: the copies parents use now (this fee year, or next year's in December), the longest unchecked first.
  const { results: due } = await db.prepare(`SELECT school_id, year, student_id FROM st_snapshots WHERE year >= ?1 AND COALESCE(checked_at, made_at) < ?2 ORDER BY COALESCE(checked_at, made_at) LIMIT ${KIDS_PER_RUN * 3}`).bind(yearOf(now), now - CHECK_EVERY).all();
  if (!due || !due.length) return [];
  const same = due.filter((d) => d.school_id === due[0].school_id && d.year === due[0].year).slice(0, KIDS_PER_RUN);
  return [await bringUp(env, fb, due[0].school_id, Number(due[0].year), same, now)];
}

// ------------------------------------------------------------------ before a fee SMS, and the card
export const WHY = { CLASS_CHANGED: 'the class changed', PLAN_CHANGED: 'the payment plan changed', FEE_CHANGED: 'the fee, discount or instalments changed', CARRY_CHANGED: "last year's debt changed", LEDGER_EMPTY: 'the payments were removed',
  NOT_IN_FINANCE: 'the child is no longer in Finance', CHILD_NOT_FOUND: 'the child is no longer in Finance', NOT_REPRODUCED: 'the amounts do not agree with Finance', NOT_READ: 'Finance could not be read', NO_COPY: 'there is no copy' };
/** One read of the year's copies. skip = children whose family gets no fee SMS. */
export function agesOf(rows, now) {
  const a = { oldest: null, old: 0, needs: {}, needsN: 0, skip: new Set() };
  for (const r of rows || []) {
    const at = Number(r.checked_at || r.made_at) || 0; if (a.oldest === null || at < a.oldest) a.oldest = at;
    if (r.needs) { a.needs[r.needs] = (a.needs[r.needs] || 0) + 1; a.needsN++; a.skip.add(r.student_id); } else if (now - at > OLD_AFTER) { a.old++; a.skip.add(r.student_id); }
  }
  return a;
}
/** -> { wait: true } | { hold: text } | { skip: Set of children } */
export async function gate(db, schoolId, year, sendAt, now) {
  const { results: dirty } = await db.prepare('SELECT student_id FROM st_dirty WHERE school_id = ?1 AND year = ?2 LIMIT 500').bind(schoolId, year).all();
  const { results } = await db.prepare('SELECT student_id, made_at, checked_at, needs FROM st_snapshots WHERE school_id = ?1 AND year = ?2').bind(schoolId, year).all();
  const a = agesOf(results, now); const waiting = now - Number(sendAt) < WAIT_FOR_JOB;
  const inQueue = new Set((dirty || []).map((d) => d.student_id));
  if (a.old > MANY_OLD) return { hold: `kiasi cha watoto ${a.old} ni cha zamani. Fungua finance.html, kisha bonyeza Jaribu tena` };
  if (waiting && a.old) await db.prepare("INSERT INTO st_dirty (school_id, year, student_id, why, at) SELECT school_id, year, student_id, 'old', ?3 FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND needs IS NULL AND COALESCE(checked_at, made_at) < ?4 ON CONFLICT(school_id, year, student_id) DO NOTHING").bind(schoolId, year, now, now - OLD_AFTER).run();
  if (waiting && (a.old || inQueue.size)) return { wait: true, left: a.old + inQueue.size };
  if (inQueue.size > MANY_OLD) return { hold: `malipo ya watoto ${inQueue.size} bado hayajasomwa. Fungua finance.html, kisha bonyeza Jaribu tena` };
  inQueue.forEach((id) => a.skip.add(id));
  return { skip: a.skip };
}
