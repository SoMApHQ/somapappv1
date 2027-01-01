// Loads private papers (JSON + pictures) into D1. The papers never enter the repo: they are read from a folder
// on the director's computer and written to a SQL file OUTSIDE the repo, then sent with wrangler.
//
//   node tools/kazi_load.mjs --dir <folder with papers/*.json and papers/pics/> --school socrates-school --round likizo-2026 --out <file.sql> [--only id1,id2]
//   npx.cmd wrangler d1 execute somap-sms --remote --file <file.sql>
//
// A paper a teacher is checking or has approved (waiting | approved) is never overwritten. A draft or a returned paper is
// replaced (a returned one goes back to draft). Pictures of a paper that is not replaced are only added when missing.
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { canonClass, subjectKey } from '../src/kazi.js';
import marker from '../../shared/homework_marker.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const need = (k) => { if (!args[k]) { console.error(`--${k} is required`); process.exit(2); } return args[k]; };
const dir = resolve(need('dir'));
const schoolId = need('school');
const round = need('round');
const out = resolve(need('out'));
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
if (out.toLowerCase().startsWith(repo.toLowerCase())) { console.error('The SQL file holds answers: write it OUTSIDE the repo.'); process.exit(2); }
const only = args.only ? new Set(args.only.split(',')) : null;
const kind = args.kind || 'holiday';

const q = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' };
const randomId = () => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; const b = webcrypto.getRandomValues(new Uint8Array(24)); return [...b].map((x) => a[x % 62]).join(''); };

function picsOf(paper) {
  const names = new Set();
  const walk = (v) => { if (typeof v === 'string' && v.startsWith('pic:')) names.add(v.slice(4)); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(paper.questions); walk(paper.notebook); walk(paper.bookTest); // bookTest: photo of the book's own test, shown to the school office only
  return [...names];
}
function sampleAnswer(i) {
  if (i.type === 'number') return String(i.answer);
  if (i.type === 'list') return (i.answer || []).join(', ');
  if (i.type === 'choice') return i.answer;
  return (i.accept || [])[0];
}
const selfOk = (i) => (i.type === 'parts' ? i.parts.every(selfOk) : marker.isRight(i, sampleAnswer(i)));

const now = Date.now();
const lines = [];
let papers = 0; let pics = 0; let bytes = 0;
for (const f of readdirSync(join(dir, 'papers')).filter((x) => x.endsWith('.json')).sort()) {
  const p = JSON.parse(readFileSync(join(dir, 'papers', f), 'utf8'));
  if (only && !only.has(p.id)) continue;
  const cls = canonClass(p.className);
  if (!cls) throw new Error(`${f}: unknown class ${p.className}`);
  const bad = p.questions.filter((x) => !selfOk(x.input)).map((x) => x.n);
  if (bad.length) throw new Error(`${f}: answers that do not mark themselves right: ${bad.join(', ')}`);
  const year = Number(p.year) || Number(round.match(/\d{4}/)?.[0]);
  const body = JSON.stringify(p);
  lines.push(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
VALUES (${q(schoolId)}, ${q(p.id)}, ${q(round)}, ${q(kind)}, ${year}, ${q(cls)}, ${q(p.subject)}, ${q(subjectKey(p.subject))}, ${q(p.title)}, ${q(p.language || 'en')}, ${q(body)}, '{}', 'draft', '[]', ${now}, ${now})
ON CONFLICT(school_id, id) DO UPDATE SET paper = excluded.paper, title = excluded.title, cls = excluded.cls, subject = excluded.subject,
  subject_key = excluded.subject_key, language = excluded.language, status = 'draft', return_reason = NULL, updated_at = excluded.updated_at
WHERE kazi_papers.status IN ('draft', 'returned');`);
  // The original copy is a second statement, so one statement stays under D1's 100 KB limit.
  lines.push(`UPDATE kazi_papers SET original = paper WHERE school_id = ${q(schoolId)} AND id = ${q(p.id)} AND status = 'draft' AND updated_at = ${now};`);
  const names = picsOf(p);
  lines.push(`DELETE FROM kazi_pictures WHERE school_id = ${q(schoolId)} AND paper_id = ${q(p.id)} AND EXISTS (SELECT 1 FROM kazi_papers WHERE school_id = ${q(schoolId)} AND id = ${q(p.id)} AND status = 'draft' AND updated_at = ${now});`);
  for (const name of names) {
    const book = p.bookTest === 'pic:' + name;
    const file = [join(dir, 'papers', 'pics', name), join(dir, 'papers', 'photos', name)].find((x) => existsSync(x));
    if (!file) throw new Error(`${f}: missing picture ${name}`);
    const size = statSync(file).size;
    const max = book ? 300 * 1024 : 40 * 1024; // a book photo is for the office only, never sent to a phone with the paper
    if (size > max) throw new Error(`${f}: picture ${name} is ${size} bytes (max ${max / 1024} KB)`);
    const mime = MIME[extname(name).toLowerCase()];
    if (!mime) throw new Error(`${f}: picture type ${name}`);
    lines.push(`INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) VALUES (${q(randomId())}, ${q(schoolId)}, ${q(p.id)}, ${q(name)}, ${q(mime)}, X'${readFileSync(file).toString('hex')}', ${size}, ${now}) ON CONFLICT(school_id, paper_id, name) DO NOTHING;`);
    pics++; bytes += size;
  }
  papers++;
}
const big = lines.find((l) => Buffer.byteLength(l) > 95 * 1024);
if (big) throw new Error('a statement is over 95 KB (D1 limit 100 KB): ' + big.slice(0, 80));
writeFileSync(out, lines.join('\n') + '\n');
console.log(`${papers} papers, ${pics} pictures (${Math.round(bytes / 1024)} KB) -> ${out}`);
