// Question counts by book and topic, kept in a small table (director, 2 Jan 2027: D1 must stay inside the free plan).
// Pages read these counts instead of every question. They change only when the questions change: the reader loads a
// book (putBank), a teacher edits or removes a question (editBank), a teacher approves new ones (decideBank). A book
// with no counts yet is counted once when first asked (self-heal).
//
// kazi_bank_counts: ONE row per book: counts = JSON [[topic, removed, pending, jrem, n], ...]; gone questions not counted.
//   jrem = the question itself says removed (JSON), which the family page also leaves out. One row per book keeps a
//   family page to a few rows however many topics its books have.
// kazi_bank_hidden: the questions of a book hidden now because the same question is in homework that is still open;
//   worked out once per (book, open homework) and kept until either changes.
import { sha256Hex } from './util.js';

export const RECOUNT_SQL = `INSERT INTO kazi_bank_counts (school_id, bank_id, counts, at)
  SELECT ?1, ?2, COALESCE((SELECT json_group_array(json_array(topic, removed, pending, jrem, n)) FROM (
    SELECT topic, removed, pending, CASE WHEN json_extract(q, '$.removed') THEN 1 ELSE 0 END AS jrem, COUNT(*) AS n
    FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND gone = 0 GROUP BY topic, removed, pending, jrem)), '[]'), ?3
  ON CONFLICT(school_id, bank_id) DO UPDATE SET counts = excluded.counts, at = excluded.at`;
export function recountStmts(db, schoolId, bankId) {
  return [
    db.prepare(RECOUNT_SQL).bind(schoolId, bankId, Date.now()),
    db.prepare('DELETE FROM kazi_bank_hidden WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId),
  ];
}
export async function recountBank(db, schoolId, bankId) { await db.batch(recountStmts(db, schoolId, bankId)); }

/** One question moved from one count to another (a teacher's edit or removal): the book's one count row, read and written. */
export async function moveStmts(db, schoolId, bankId, from, to) {
  const out = [];
  const same = from.topic === to.topic && from.removed === to.removed && from.pending === to.pending && from.jrem === to.jrem;
  if (!same) {
    const rows = (await countRows(db, schoolId, [bankId])).map((r) => ({ ...r }));
    const key = (r) => [r.topic, r.removed, r.pending, r.jrem].join('|');
    const a = rows.find((r) => key(r) === key(from)); if (a) a.n -= 1;
    const b = rows.find((r) => key(r) === key(to)); if (b) b.n += 1; else rows.push({ bank_id: bankId, ...to, n: 1 });
    const counts = rows.filter((r) => r.n > 0).map((r) => [r.topic, r.removed, r.pending, r.jrem, r.n]);
    out.push(db.prepare('UPDATE kazi_bank_counts SET counts = ?3, at = ?4 WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId, JSON.stringify(counts), Date.now()));
  }
  // The question's words may have changed: what open homework hides is worked out again when next asked.
  out.push(db.prepare('DELETE FROM kazi_bank_hidden WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bankId));
  return out;
}

/** The count rows of these books (all books when bankIds is null), counting any book not counted yet. */
export async function countRows(db, schoolId, bankIds) {
  const sel = 'SELECT bank_id, counts FROM kazi_bank_counts WHERE school_id = ?1 AND bank_id IN (SELECT value FROM json_each(?2))';
  if (!bankIds || !bankIds.length) return [];
  let { results } = await db.prepare(sel).bind(schoolId, JSON.stringify(bankIds)).all();
  results = results || [];
  const have = new Set(results.map((r) => r.bank_id));
  const missing = bankIds.filter((id) => !have.has(id));
  if (missing.length) {
    for (const id of missing) await recountBank(db, schoolId, id);
    const more = await db.prepare(sel).bind(schoolId, JSON.stringify(missing)).all();
    results = results.concat(more.results || []);
  }
  const out = [];
  for (const r of results) for (const [topic, removed, pending, jrem, n] of JSON.parse(r.counts || '[]')) out.push({ bank_id: r.bank_id, topic, removed: Number(removed), pending: Number(pending), jrem: Number(jrem), n: Number(n) });
  return out;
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
  // tok is a Set (JSON makes it {}): key on its sorted words, so a changed passage makes a new key.
  const plain = block.map((b) => ({ ...b, tok: [...(b.tok || [])].sort() }));
  const key = (await sha256Hex(JSON.stringify(plain))).slice(0, 32);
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
