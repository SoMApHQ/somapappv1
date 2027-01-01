// Holiday papers, round 2 (Part A9): one paper for each book that has a question bank and no holiday paper yet.
// It holds NO questions itself: it reads the PRIVATE banks (made once from the books by the reader) and writes the
// papers OUTSIDE the repo, as JSON (for kazi_load.mjs), Word (.docx) and PDF, with the pictures they use.
//
//   node tools/kazi_round2.mjs --banks <bank.json,...> --pics <dir,...> --skip <folder of round-1 papers>
//        --formats <formats.json> --out <papers_round2 folder> [--school socrates-school] [--year 2026] [--only <class|subject>]
//
// The class format (formats.json, the school's numbers): { "Class 4": { "questions": 45, "marks": 1, "lastCount": 5, "lastMarks": 2, "outOf": 100 }, ... }
// Section A: (questions - lastCount) questions of "marks" each; section B: lastCount questions of "lastMarks" each.
// A question with parts shares its marks equally between its parts (a match of four items for 1 mark: 1/4 each).
// Easy questions first; every topic of the book is used in turn (the whole book); the book's own order inside each kind.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve, extname, basename, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { canonClass, subjectKey } from '../src/kazi.js';
import marker from '../../shared/homework_marker.js';
import fomuCore from '../../shared/fomu_core.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const need = (k) => { if (!args[k]) { console.error(`--${k} is required`); process.exit(2); } return args[k]; };
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const out = resolve(need('out'));
if (out.toLowerCase().startsWith(repo.toLowerCase())) { console.error('Papers hold answers: write them OUTSIDE the repo.'); process.exit(2); }
const bankFiles = need('banks').split(',').map((x) => resolve(x.trim())).filter(Boolean);
const picDirs = (args.pics || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => resolve(x));
const formats = JSON.parse(readFileSync(resolve(need('formats')), 'utf8'));
const schoolId = args.school || 'socrates-school';
const year = Number(args.year || 2026);
const title = args.title || `Holiday Homework, December ${year}`;
const only = args.only ? new Set(args.only.split(',')) : null;
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

// Round-1 papers: a class and subject that already has a holiday paper is not made again.
const have = new Set();
if (args.skip && existsSync(args.skip)) for (const f of readdirSync(args.skip).filter((x) => x.endsWith('.json'))) {
  try { const p = JSON.parse(readFileSync(join(args.skip, f), 'utf8')); have.add(`${canonClass(p.className)}|${subjectKey(p.subject)}`); } catch (_) { /* not a paper */ }
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hash = (s) => parseInt(createHash('sha256').update(s).digest('hex').slice(0, 8), 16);
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clsSlug = (c) => (/^Class (\d)$/.test(c) ? 'c' + c.slice(6) : slug(c.replace(/ Class$/, '')));
const fileBase = (c, s) => `${c.replace(/\s+/g, '_')}_${String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;

const EASY = (q) => {
  const i = q.input;
  if (i.type === 'choice') return (i.options || []).length <= 2 ? 0 : 1; // True/False, then tap one
  if (i.type === 'parts') return 3; // match / several answers
  return 2; // a number, a word
};
/** Whole-number or quarter marks only: a question with parts may be used when its marks share out cleanly. */
const sharesWell = (q, marks) => q.input.type !== 'parts' || Number.isInteger((marks / q.input.parts.length) * 4);
const selfRight = (i) => (i.type === 'parts' ? i.parts.every(selfRight) : marker.isRight(i, i.type === 'number' ? String(i.answer) : i.type === 'list' ? i.answer.join(', ') : i.type === 'choice' ? i.answer : (i.accept || [])[0]));
const usable = (q) => q && q.input && q.text && q.scheme && q.source && q.learn && !q.removed && selfRight(q.input)
  && !(q.input.type === 'choice' && ((q.input.options || []).length < 2 || (q.input.options || []).length > 4));

/** Questions from every topic in turn (the whole book), the book's order inside a topic. */
function spread(pool, count, seed) {
  const by = new Map();
  for (const q of pool) { if (!by.has(q.topic)) by.set(q.topic, []); by.get(q.topic).push(q); }
  const lanes = [...by.values()].map((l) => l.slice().sort((a, b) => hash(seed + a.qid) - hash(seed + b.qid)));
  const outQ = [];
  for (let i = 0; outQ.length < count && lanes.some((l) => l[i]); i++) for (const l of lanes) if (l[i] && outQ.length < count) outQ.push(l[i]);
  return outQ;
}

function findPic(name) {
  for (const d of picDirs) { const f = join(d, name); if (existsSync(f)) return f; }
  return null;
}

/** A scheme that names an option letter follows the letter's new place. */
function schemeFor(q, moved) {
  if (q.input.type !== 'choice' || moved === q.input) return q.scheme;
  const text = (moved.options.find((o) => o.key === moved.answer) || {}).text;
  return /^[A-D]\b/.test(String(q.scheme).trim()) ? `${moved.answer}${text ? ' (' + text + ')' : ''}` : q.scheme;
}
function makePaper(bank) {
  const cls = canonClass(bank.className);
  const fm = formats[cls];
  if (!cls || !fm) return { skip: `${bank.className}: no paper format` };
  if (have.has(`${cls}|${subjectKey(bank.subject)}`)) return { skip: `${cls} ${bank.subject}: already has a holiday paper` };
  if (only && !only.has(`${cls}|${bank.subject}`)) return { skip: 'not chosen' };
  const topicOrder = new Map((bank.topics || []).map((t, i) => [t.id, i]));
  const titles = new Map((bank.topics || []).map((t) => [t.id, t.title]));
  const seen = new Set();
  const all = (bank.questions || []).filter(usable).filter((q) => { const k = norm(q.text) + '|' + (q.figure || '') + '|' + JSON.stringify(q.input.options || ''); if (seen.has(k)) return false; seen.add(k); return true; })
    .filter((q) => !q.figure || !String(q.figure).startsWith('pic:') || findPic(String(q.figure).slice(4)))
    .filter((q) => !JSON.stringify(q.input).includes('"pic:') || [...JSON.stringify(q.input).matchAll(/"pic:([^"]+)"/g)].every((m) => findPic(m[1])));
  const last = Number(fm.lastCount || 0); const nA = Number(fm.questions) - last;
  const seed = `${schoolId}|${year}|${cls}|${bank.subject}`;
  // Section B: questions with several parts (or a list) that share the bigger mark cleanly.
  const poolB = all.filter((q) => (q.input.type === 'parts' && q.input.parts.length >= 2) || (q.input.type === 'list' && (q.input.answer || []).length >= 2)).filter((q) => sharesWell(q, Number(fm.lastMarks)));
  const B = last ? spread(poolB, last, seed + 'B') : [];
  const usedB = new Set(B.map((q) => q.qid));
  const poolA = all.filter((q) => !usedB.has(q.qid) && sharesWell(q, Number(fm.marks)) && !(q.input.type === 'parts' && q.input.parts.length !== 4 && Number(fm.marks) < 2));
  const A = spread(poolA, nA, seed + 'A');
  if (A.length < nA || B.length < last) return { skip: `${cls} ${bank.subject}: too few questions (${A.length}/${nA} and ${B.length}/${last})` };
  const order = (list) => list.slice().sort((a, b) => EASY(a) - EASY(b) || (topicOrder.get(a.topic) ?? 99) - (topicOrder.get(b.topic) ?? 99));
  const picked = [...order(A).map((q) => ({ q, marks: Number(fm.marks) })), ...order(B).map((q) => ({ q, marks: Number(fm.lastMarks) }))];
  const id = `likizo-${year}-${clsSlug(cls)}-${slug(bank.subject)}`;
  const picMap = new Map(); let pn = 0;
  const rename = (v) => {
    if (typeof v !== 'string' || !v.startsWith('pic:')) return v;
    const old = v.slice(4);
    if (!picMap.has(old)) picMap.set(old, `${id}-${String(++pn).padStart(2, '0')}${extname(old).toLowerCase() || '.jpg'}`);
    return `pic:${picMap.get(old)}`;
  };
  // The right option moves around (question n puts it at place n mod options); True/False keeps its order. Letters follow the new order.
  const moveRight = (i, n) => {
    if (i.type !== 'choice' || (i.options || []).length < 3) return i;
    const o = i.options.slice(); const at = o.findIndex((x) => norm(x.key) === norm(i.answer)); if (at < 0) return i;
    const to = n % o.length; const [right] = o.splice(at, 1); o.splice(to, 0, right);
    const letters = o.map((_, k) => String.fromCharCode(65 + k));
    return { ...i, options: o.map((x, k) => ({ ...x, key: letters[k] })), answer: letters[to] };
  };
  // Not moved when the notes name a letter ("option B").
  const mv = (q, x) => (/\b(option|answer|choice|jibu|chaguo)\s+[A-D]\b/i.test((q.learn || '') + ' ' + (q.scheme || '')) ? q.input : moveRight(q.input, x + (hash(seed + q.qid) % 3)));
  const input = (i) => ({ ...i, ...(i.options ? { options: i.options.map((o) => ({ ...o, ...(o.picture ? { picture: rename(o.picture) } : {}) })) } : {}), ...(i.parts ? { parts: i.parts.map(input) } : {}) });
  const questions = picked.map(({ q, marks }, x) => ({
    n: x + 1, section: titles.get(q.topic) || q.section || '', text: q.text, ...(q.passage ? { passage: q.passage } : {}), figure: rename(q.figure || null),
    marks, input: input(mv(q, x)), scheme: schemeFor(q, mv(q, x)), learn: q.learn, source: q.source, topic: q.topic, fromBank: q.qid,
  }));
  const totalMarks = questions.reduce((t, q) => t + q.marks, 0);
  const sw = bank.language === 'sw';
  const instructions = last
    ? (sw ? `Jibu maswali yote. Swali la 1 hadi la ${nA} kila moja alama ${fm.marks}. Swali la ${nA + 1} hadi la ${fm.questions} kila moja alama ${fm.lastMarks}.`
      : `Answer all questions. Questions 1 to ${nA} carry ${fm.marks} mark${fm.marks === 1 ? '' : 's'} each. Questions ${nA + 1} to ${fm.questions} carry ${fm.lastMarks} marks each.`)
    : (sw ? 'Jibu maswali yote.' : 'Answer all questions.');
  const young = /Baby|Middle|Pre Unit/.test(cls);
  const paper = {
    id, school: schoolId, year, className: cls, subject: bank.subject, title, language: sw ? 'sw' : 'en', totalMarks,
    ...(fm.outOf && Number.isInteger(fm.outOf / totalMarks) && fm.outOf !== totalMarks ? { scaleTo: fm.outOf } : {}),
    instructions, ...(young ? { parentNote: sw ? 'Mzazi: tafadhali msomee mtoto kila swali.' : 'Parent: please read each question to your child.' } : {}),
    fromBook: bank.book || null, questions,
  };
  return { paper, pics: [...picMap.entries()] };
}

// ------------------------------------------------------------------ Word (.docx): a small zip written by hand
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const parts = []; const central = []; let off = 0;
  for (const [name, data] of files) {
    const nb = Buffer.from(name); const raw = Buffer.isBuffer(data) ? data : Buffer.from(data); const comp = deflateRawSync(raw); const crc = crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8); h.writeUInt32LE(0, 10);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, nb, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(0, 12);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
function imgSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) { let i = 2; while (i < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; const len = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) }; i += 2 + len; } }
  return { w: 400, h: 300 };
}
/** An inline SVG (or an SVG file) as a PNG, drawn by Chrome, for Word. */
function svgToPng(svg, tmp, n) {
  const f = join(tmp, `svg${n}.html`); const png = join(tmp, `svg${n}.png`);
  const m = /viewBox="[\d.\s-]*?([\d.]+)\s+([\d.]+)"/.exec(svg) || []; const w = Math.min(600, Math.ceil(Number(m[1]) || 300)); const h = Math.min(600, Math.ceil(Number(m[2]) || 200));
  writeFileSync(f, `<html><body style="margin:0;background:#fff"><div style="width:${w}px;height:${h}px">${svg.replace('<svg', `<svg width="${w}" height="${h}"`)}</div></body></html>`);
  spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${w},${h}`, `--screenshot=${png}`, pathToFileURL(f).href], { stdio: 'ignore', timeout: 60000 });
  return existsSync(png) ? readFileSync(png) : null;
}
function docx(paper, picPath, tmp) {
  const media = []; let svgN = 0;
  const image = (ref) => {
    let data = null; let ext = 'png';
    if (typeof ref === 'string' && ref.startsWith('pic:')) { const f = picPath(ref.slice(4)); if (!f) return ''; if (/\.svg$/i.test(f)) data = svgToPng(readFileSync(f, 'utf8'), tmp, ++svgN); else { data = readFileSync(f); ext = /\.jpe?g$/i.test(f) ? 'jpeg' : 'png'; } }
    else if (typeof ref === 'string' && ref.trim().startsWith('<svg')) data = svgToPng(ref, tmp, ++svgN);
    if (!data) return '';
    media.push({ name: `image${media.length + 1}.${ext}`, data });
    const rid = `rId${media.length + 10}`; const { w, h } = imgSize(data);
    const maxW = 4.5 * 914400; const cx = Math.min(maxW, w * 9525); const cy = Math.round((cx / (w * 9525)) * h * 9525);
    return `<w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${media.length}" name="p${media.length}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${media.length}" name="p${media.length}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };
  const x = (s) => esc(s).replace(/\n/g, '</w:t><w:br/><w:t xml:space="preserve">');
  const p = (text, { bold, size, center, indent, pageBreak } = {}) => `<w:p><w:pPr>${center ? '<w:jc w:val="center"/>' : ''}${indent ? `<w:ind w:left="${indent}"/>` : ''}${pageBreak ? '<w:pageBreakBefore/>' : ''}<w:spacing w:after="80"/></w:pPr><w:r><w:rPr>${bold ? '<w:b/>' : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr><w:t xml:space="preserve">${x(text)}</w:t></w:r></w:p>`;
  const pImg = (ref, indent) => { const r = image(ref); return r ? `<w:p><w:pPr>${indent ? `<w:ind w:left="${indent}"/>` : ''}</w:pPr>${r}</w:p>` : ''; };
  const school = (fomuCore.schoolConfig(paper.school) || {}).name || '';
  const sw = paper.language === 'sw';
  let body = p(school, { bold: true, size: 32, center: true }) + p(`${paper.className} · ${paper.subject}`, { bold: true, size: 26, center: true }) + p(paper.title, { center: true })
    + p(sw ? 'Jina: ______________________________   Tarehe: ____________' : 'Name: ______________________________   Date: ____________') + p(paper.instructions || '', { bold: true });
  if (paper.parentNote) body += p(paper.parentNote);
  const opts = (i, indent) => (i.options || []).map((o) => (o.picture ? p(`${o.key}.`, { indent }) + pImg(o.picture, indent) : p(`${o.key}. ${o.text || ''}`, { indent }))).join('');
  const blank = (i) => (i.type === 'choice' ? '' : ' ________');
  let lastPas = '';
  for (const q of paper.questions) {
    if (q.passage && q.passage !== lastPas) body += p(q.passage, { indent: 360 });
    lastPas = q.passage || '';
    body += p(`${q.n}. ${q.text}${q.input.type === 'parts' || q.input.type === 'choice' ? '' : blank(q.input)}   (${q.marks} ${sw ? 'alama' : q.marks === 1 ? 'mark' : 'marks'})`);
    if (q.figure) body += pImg(q.figure, 360);
    if (q.input.type === 'choice') body += opts(q.input, 540);
    if (q.input.type === 'parts') q.input.parts.forEach((pt, k) => { body += p(`(${String.fromCharCode(97 + k)}) ${pt.label || ''}${blank(pt)}`, { indent: 540 }) + (pt.type === 'choice' ? opts(pt, 900) : ''); });
  }
  body += p(sw ? 'Majibu (kwa mwalimu)' : 'Marking scheme (for the teacher)', { bold: true, size: 28, pageBreak: true });
  for (const q of paper.questions) body += p(`${q.n}. ${q.scheme}   [${q.source}]`);
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${media.map((m, i) => `<Relationship Id="rId${i + 11}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', doc], ['word/_rels/document.xml.rels', rels], ...media.map((m) => [`word/media/${m.name}`, m.data]),
  ]);
}

// ------------------------------------------------------------------ PDF: the same paper as an A4 page, printed by Chrome
function html(paper, picPath) {
  const img = (ref) => (typeof ref === 'string' && ref.startsWith('pic:') ? (picPath(ref.slice(4)) ? `<img src="${pathToFileURL(picPath(ref.slice(4))).href}">` : '') : typeof ref === 'string' && ref.trim().startsWith('<svg') ? `<span class="svg">${ref}</span>` : '');
  const sw = paper.language === 'sw';
  const school = (fomuCore.schoolConfig(paper.school) || {}).name || '';
  const opts = (i) => `<ol class="opts">${(i.options || []).map((o) => `<li><b>${esc(o.key)}.</b> ${o.picture ? img(o.picture) : esc(o.text || '')}</li>`).join('')}</ol>`;
  let lastPas = '';
  const qs = paper.questions.map((q) => { const showPas = q.passage && q.passage !== lastPas; lastPas = q.passage || ''; return `<div class="q"><div class="qt"><b>${q.n}.</b> ${showPas ? `<div class="pas">${esc(q.passage)}</div>` : ''}${esc(q.text)} <span class="mk">(${q.marks} ${sw ? 'alama' : q.marks === 1 ? 'mark' : 'marks'})</span></div>
    ${q.figure ? `<div class="fig">${img(q.figure)}</div>` : ''}${q.input.type === 'choice' ? opts(q.input) : q.input.type === 'parts' ? `<ol class="parts" type="a">${q.input.parts.map((p) => `<li>${esc(p.label || '')}${p.type === 'choice' ? opts(p) : ' <span class="line"></span>'}</li>`).join('')}</ol>` : '<div class="line"></div>'}</div>`; }).join('');
  const key = paper.questions.map((q) => `<li>${esc(q.scheme)} <small>[${esc(q.source)}]</small></li>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 14mm 14mm 16mm; } body { font: 11.5pt/1.4 "Segoe UI", Arial, sans-serif; color: #111; }
    h1 { font-size: 17pt; text-align: center; margin: 0; color: #1d3a8a; } h2 { font-size: 13pt; text-align: center; margin: 2px 0; } .t { text-align: center; margin: 0 0 8px; }
    .name { margin: 10px 0; } .ins { font-weight: 700; border: 1px solid #1d3a8a; padding: 6px 8px; border-radius: 6px; margin-bottom: 10px; }
    .q { break-inside: avoid; margin: 0 0 9px; } .mk { color: #555; font-size: 9.5pt; white-space: nowrap; } .pas { border-left: 3px solid #c9a227; padding-left: 8px; margin: 4px 0; white-space: pre-wrap; }
    .fig img, .fig .svg svg { max-width: 60mm; max-height: 45mm; } .opts img { max-width: 30mm; max-height: 25mm; vertical-align: middle; }
    .opts { list-style: none; padding-left: 18px; margin: 3px 0; display: flex; flex-wrap: wrap; gap: 4px 22px; } .parts { margin: 3px 0 3px 18px; }
    .line { display: inline-block; border-bottom: 1px solid #777; width: 45mm; height: 14px; } div.line { display: block; margin: 4px 0 0 18px; }
    .key { break-before: page; } .key ol { font-size: 10pt; } .key small { color: #666; }
  </style></head><body><h1>${esc(school)}</h1><h2>${esc(paper.className)} · ${esc(paper.subject)}</h2><p class="t">${esc(paper.title)}</p>
  <div class="name">${sw ? 'Jina' : 'Name'}: ________________________________ &nbsp; ${sw ? 'Tarehe' : 'Date'}: ______________</div>
  <div class="ins">${esc(paper.instructions || '')}${paper.parentNote ? '<br>' + esc(paper.parentNote) : ''}</div>${qs}
  <div class="key"><h2>${sw ? 'Majibu (kwa mwalimu)' : 'Marking scheme (for the teacher)'}</h2><ol>${key}</ol></div></body></html>`;
}

// ------------------------------------------------------------------ run
mkdirSync(join(out, 'papers', 'pics'), { recursive: true });
const tmp = join(tmpdir(), 'somap-round2-' + Date.now()); mkdirSync(tmp, { recursive: true });
const report = [];
try {
  for (const f of bankFiles) {
    const bank = JSON.parse(readFileSync(f, 'utf8'));
    const r = makePaper(bank);
    if (r.skip) { report.push(`skip  ${r.skip}`); continue; }
    const { paper, pics } = r;
    const base = fileBase(paper.className, paper.subject);
    const local = new Map();
    for (const [old, name] of pics) { const src = findPic(old); copyFileSync(src, join(out, 'papers', 'pics', name)); local.set(name, join(out, 'papers', 'pics', name)); }
    const picPath = (name) => local.get(name) || null;
    writeFileSync(join(out, 'papers', `${base}_online_PRIVATE.json`), JSON.stringify(paper, null, 1));
    writeFileSync(join(out, `${base}_PRIVATE.docx`), docx(paper, picPath, tmp));
    const h = join(tmp, `${base}.html`); writeFileSync(h, html(paper, picPath));
    spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${join(out, `${base}_PRIVATE.pdf`)}`, pathToFileURL(h).href], { stdio: 'ignore', timeout: 120000 });
    report.push(`made  ${paper.className} ${paper.subject}: ${paper.questions.length} questions, ${paper.totalMarks} marks${paper.scaleTo ? ` (out of ${paper.scaleTo})` : ''}, ${pics.length} pictures -> ${base}`);
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(report.join('\n'));
