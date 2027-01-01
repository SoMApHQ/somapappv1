// Loads a private question bank (JSON + pictures) into D1. The bank never enters the repo: it is read from a folder on the
// director's computer and written to a SQL file OUTSIDE the repo, then sent with wrangler.
//
//   node tools/kazi_bank_load.mjs --file <bank.json> --pics <folder> --school socrates-school --out <file.sql>
//   npx.cmd wrangler d1 execute somap-sms --remote --file <file.sql>
//
// Safe to run again: a question keeps its qid for good. A question a teacher changed is never overwritten, and a bank that a
// teacher is checking or has approved gets no new questions and no changes from the file (only a draft or a returned bank does;
// a returned bank goes back to draft). Pictures are only added when missing.
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { canonClass, subjectKey } from '../src/kazi.js';
import marker from '../../shared/homework_marker.js';

const q = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' };
const randomId = () => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; const b = webcrypto.getRandomValues(new Uint8Array(24)); return [...b].map((x) => a[x % 62]).join(''); };
function sampleAnswer(i) {
  if (i.type === 'number') return String(i.answer);
  if (i.type === 'list') return (i.answer || []).join(', ');
  if (i.type === 'choice') return i.answer;
  return (i.accept || [])[0];
}
const selfOk = (i) => (i.type === 'parts' ? (i.parts || []).length > 0 && i.parts.every(selfOk) : marker.isRight(i, sampleAnswer(i)));
const QID = /^[a-z0-9][a-z0-9-]{2,60}$/;

/** The SQL lines for one bank (exported for the tests). picFile(name) -> { bytes, size } or null. */
export function bankSql(bank, schoolId, now, picFile) {
  const cls = canonClass(bank.className);
  if (!cls) throw new Error(`unknown class ${bank.className}`);
  if (!/^bank-[a-z0-9-]{3,70}$/.test(bank.id || '')) throw new Error('id must be bank-<class>-<subject>');
  const topics = (bank.topics || []).map((t) => ({ id: t.id, chapter: t.chapter || '', title: t.title }));
  const tids = new Set(topics.map((t) => t.id));
  const seen = new Set();
  for (const x of bank.questions || []) {
    if (!QID.test(x.qid || '') || seen.has(x.qid)) throw new Error(`bad or repeated qid ${x.qid}`);
    seen.add(x.qid);
    if (!tids.has(x.topic)) throw new Error(`${x.qid}: topic ${x.topic} not in the topic list`);
    if (!selfOk(x.input)) throw new Error(`${x.qid}: its own answer is not marked right`);
  }
  const sid = q(schoolId); const bid = q(bank.id);
  const editable = `(SELECT status FROM kazi_banks WHERE school_id = ${sid} AND id = ${bid}) = 'draft'`;
  const lines = [];
  lines.push(`INSERT INTO kazi_banks (school_id, id, cls, subject, subject_key, language, book, topics, status, teacher_ids, created_at, updated_at)
VALUES (${sid}, ${bid}, ${q(cls)}, ${q(bank.subject)}, ${q(subjectKey(bank.subject))}, ${q(bank.language || 'en')}, ${q(bank.book || '')}, ${q(JSON.stringify(topics))}, 'draft', '[]', ${now}, ${now})
ON CONFLICT(school_id, id) DO UPDATE SET topics = excluded.topics, book = excluded.book, language = excluded.language, status = 'draft', return_reason = NULL, updated_at = excluded.updated_at
WHERE kazi_banks.status IN ('draft', 'returned');`);
  (bank.questions || []).forEach((x, i) => {
    const body = { text: x.text, passage: x.passage || null, figure: x.figure || null, marks: x.marks, input: x.input, scheme: x.scheme, learn: x.learn || '', source: x.source || '' };
    const txt = q(JSON.stringify(body));
    // New questions enter only a draft bank; a question already there changes only while its bank is a draft and no teacher touched it.
    lines.push(`INSERT INTO kazi_bank_questions (school_id, bank_id, qid, n, topic, kind, q, original, created_at)
SELECT ${sid}, ${bid}, ${q(x.qid)}, ${i + 1}, ${q(x.topic)}, ${q(x.kind || '')}, ${txt}, ${txt}, ${now} WHERE ${editable}
ON CONFLICT(school_id, bank_id, qid) DO UPDATE SET q = excluded.q, original = excluded.original, topic = excluded.topic, kind = excluded.kind, n = excluded.n
WHERE kazi_bank_questions.edited_at IS NULL;`);
  });
  const names = new Set();
  const walk = (v) => { if (typeof v === 'string' && v.startsWith('pic:')) names.add(v.slice(4)); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(bank.questions);
  let pics = 0; let bytes = 0;
  for (const name of names) {
    const f = picFile(name);
    if (!f) throw new Error(`missing picture ${name}`);
    if (f.size > 40 * 1024) throw new Error(`picture ${name} is ${f.size} bytes (max 40 KB)`);
    const mime = MIME[extname(name).toLowerCase()];
    if (!mime) throw new Error(`picture type ${name}`);
    lines.push(`INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES (${q(randomId())}, ${sid}, ${bid}, ${q(name)}, ${q(mime)}, X'${Buffer.from(f.bytes).toString('hex')}', ${f.size}, ${now}) ON CONFLICT(school_id, paper_id, name) DO NOTHING;`);
    pics++; bytes += f.size;
  }
  // The question counts follow (kazi_bank_counts, D1 repair 2 Jan 2027).
  lines.push(`INSERT INTO kazi_bank_counts (school_id, bank_id, counts, at) SELECT ${sid}, ${bid}, COALESCE((SELECT json_group_array(json_array(topic, removed, pending, jrem, n)) FROM (SELECT topic, removed, pending, CASE WHEN json_extract(q, '$.removed') THEN 1 ELSE 0 END AS jrem, COUNT(*) AS n FROM kazi_bank_questions WHERE school_id = ${sid} AND bank_id = ${bid} AND gone = 0 GROUP BY topic, removed, pending, jrem)), '[]'), ${now} ON CONFLICT(school_id, bank_id) DO UPDATE SET counts = excluded.counts, at = excluded.at;`);
  lines.push(`DELETE FROM kazi_bank_hidden WHERE school_id = ${sid} AND bank_id = ${bid};`);
  return { lines, questions: (bank.questions || []).length, topics: topics.length, pics, bytes };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
  const need = (k) => { if (!args[k]) { console.error(`--${k} is required`); process.exit(2); } return args[k]; };
  const file = resolve(need('file')); const picsDir = resolve(need('pics')); const out = resolve(need('out')); const schoolId = need('school');
  const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  if (out.toLowerCase().startsWith(repo.toLowerCase()) || file.toLowerCase().startsWith(repo.toLowerCase())) { console.error('The bank holds answers: keep it and the SQL OUTSIDE the repo.'); process.exit(2); }
  const bank = JSON.parse(readFileSync(file, 'utf8'));
  const r = bankSql(bank, schoolId, Date.now(), (name) => { const p = join(picsDir, name); return existsSync(p) ? { bytes: readFileSync(p), size: statSync(p).size } : null; });
  writeFileSync(out, r.lines.join('\n') + '\n');
  console.log(`${bank.id}: ${r.questions} questions, ${r.topics} topics, ${r.pics} pictures (${Math.round(r.bytes / 1024)} KB) -> ${out}`);
}
