// Question counts by book and topic, kept in a small table (director, 2 Jan 2027: D1 must stay inside the free plan).
// Pages read these counts instead of every question. They change only when the questions change: the reader loads a
// book (putBank), a teacher edits or removes a question (editBank), a teacher approves new ones (decideBank). A book
// with no counts yet is counted once when first asked (self-heal).
//
// kazi_bank_counts: one row per (book, topic, removed, pending, jrem) with n questions; gone questions are not counted.
//   jrem = the question itself says removed (JSON), which the family page also leaves out.
// kazi_bank_hidden: the questions of a book hidden now because the same question is in homework that is still open;
//   worked out once per (book, open homework) and kept until either changes.
import { sha256Hex } from './util.js';

export function recountStmts(db, schoolId, bankId) {
  return [
    db.prepare('DELETE FROM kazi_bank_counts WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId),
    db.prepare(`INSERT INTO kazi_bank_counts (school_id, bank_id, topic, removed, pending, jrem, n)
      SELECT school_id, bank_id, topic, removed, pending, CASE WHEN json_extract(q, '$.removed') THEN 1 ELSE 0 END, COUNT(*)
      FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND gone = 0 GROUP BY topic, removed, pending, 6`).bind(schoolId, bankId),
    db.prepare('DELETE FROM kazi_bank_hidden WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId),
  ];
}
export async function recountBank(db, schoolId, bankId) { await db.batch(recountStmts(db, schoolId, bankId)); }

/** One question moved from one count to another (a teacher's edit or removal): two small writes, nothing read. */
export function moveStmts(db, schoolId, bankId, from, to) {
  const out = [];
  const same = from.topic === to.topic && from.removed === to.removed && from.pending === to.pending && from.jrem === to.jrem;
  if (!same) {
    out.push(db.prepare('UPDATE kazi_bank_counts SET n = n - 1 WHERE school_id = ?1 AND bank_id = ?2 AND topic = ?3 AND removed = ?4 AND pending = ?5 AND jrem = ?6')
      .bind(schoolId, bankId, from.topic, from.removed, from.pending, from.jrem));
    out.push(db.prepare(`INSERT INTO kazi_bank_counts (school_id, bank_id, topic, removed, pending, jrem, n) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
      ON CONFLICT(school_id, bank_id, topic, removed, pending, jrem) DO UPDATE SET n = n + 1`).bind(schoolId, bankId, to.topic, to.removed, to.pending, to.jrem));
    out.push(db.prepare('DELETE FROM kazi_bank_counts WHERE school_id = ?1 AND bank_id = ?2 AND n <= 0').bind(schoolId, bankId));
  }
  // The question's words may have changed: what open homework hides is worked out again when next asked.
  out.push(db.prepare('DELETE FROM kazi_bank_hidden WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId));
  return out;
}

/** The count rows of these books (all books when bankIds is null), counting any book not counted yet. */
export async function countRows(db, schoolId, bankIds) {
  const { results } = bankIds
    ? (bankIds.length ? await db.prepare('SELECT bank_id, topic, removed, pending, jrem, n FROM kazi_bank_counts WHERE school_id = ?1 AND bank_id IN (SELECT value FROM json_each(?2))').bind(schoolId, JSON.stringify(bankIds)).all() : { results: [] })
    : await db.prepare('SELECT bank_id, topic, removed, pending, jrem, n FROM kazi_bank_counts WHERE school_id = ?1').bind(schoolId).all();
  let rows = results || [];
  if (bankIds) {
    const have = new Set(rows.map((r) => r.bank_id));
    const missing = bankIds.filter((id) => !have.has(id));
    if (missing.length) {
      for (const id of missing) await recountBank(db, schoolId, id);
      const more = await db.prepare('SELECT bank_id, topic, removed, pending, jrem, n FROM kazi_bank_counts WHERE school_id = ?1 AND bank_id IN (SELECT value FROM json_each(?2))').bind(schoolId, JSON.stringify(missing)).all();
      rows = rows.concat(more.results || []);
    }
  }
  return rows.map((r) => ({ ...r, removed: Number(r.removed), pending: Number(r.pending), jrem: Number(r.jrem), n: Number(r.n) }));
}

/** topic -> n from count rows of one book, with a filter. */
export function byTopic(rows, bankId, pred) {
  const m = {};
  for (const r of rows) if (r.bank_id === bankId && pred(r)) m[r.topic] = (m[r.topic] || 0) + r.n;
  return m;
}
// The kinds of count each page used before (same filters as the old queries):
export const NOT_REMOVED = (r) => !r.removed; // scheme: removed = 0 (new questions included)
export const READY = (r) => !r.removed && !r.pending; // kazi mpya, Friday: removed = 0 AND pending = 0
export const FAMILY = (r) => !r.removed && !r.pending && !r.jrem; // the family page (questionRows): also not removed inside the question

/**
 * The questions of one book hidden now by open homework: { topic: n }. `block` = the open homework's signatures for this
 * book's class and subject; `same(sig, blockSig)` = practice.sameQuestion. Read question by question only when the open
 * homework or the book changed since the last time.
 */
export async function hiddenOf(db, schoolId, bankId, block, sigOf, same) {
  if (!block.length) return {};
  const key = (await sha256Hex(JSON.stringify(block))).slice(0, 32);
  const row = await db.prepare('SELECT sig_key, hidden FROM kazi_bank_hidden WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId).first();
  if (row && row.sig_key === key) return JSON.parse(row.hidden);
  const { results } = await db.prepare('SELECT topic, q FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND removed = 0 AND gone = 0 AND pending = 0').bind(schoolId, bankId).all();
  const hidden = {};
  for (const r of results || []) {
    const q = JSON.parse(r.q); if (q.removed) continue;
    const sig = sigOf(q);
    if (block.some((b) => same(sig, b))) hidden[r.topic] = (hidden[r.topic] || 0) + 1;
  }
  await db.prepare(`INSERT INTO kazi_bank_hidden (school_id, bank_id, sig_key, hidden, at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, bank_id) DO UPDATE SET sig_key = excluded.sig_key, hidden = excluded.hidden, at = excluded.at`).bind(schoolId, bankId, key, JSON.stringify(hidden), Date.now()).run();
  return hidden;
}
