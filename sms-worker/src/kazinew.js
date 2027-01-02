// "Kazi mpya" (Part A8): the director or the academic teacher makes homework on any day.
// Choose the kind of work, the opening and closing time, and for each class and subject either topics of a book's
// question bank or a ready paper. SoMAp makes DRAFT papers in a new round. No SMS here: then, as always,
// "Tuma kwa walimu" (the teachers approve) and "Tuma kwa wazazi" (or the school's "send by itself" switch).
//  GET  /kazi/new            what can be chosen: banks with topics, ready papers, the kinds and their words, the formats
//  POST /kazi/new            { schoolId, kind, opensAt, closesAt, items:[{ bankId, topics:['t01'|'mix'], count? } | { paperId }], confirm }
import { HttpError } from './http.js';
import { READY, countRows } from './bankcounts.js';
import { _k } from './kazi.js';
import { isTestBank, openPaperSigs, pickQuestions, sameQuestion, sigOf } from './practice.js';
import { schoolSettings, wordOf } from './kazisettings.js';
import { logPress } from './academic.js';
import { sha256Hex } from './util.js';

export const NEW_KINDS = ['homework', 'weekend', 'holiday'];
const MAX_ITEMS = 30;
const BANK_RE = /^[A-Za-z0-9_.~-]{2,80}$/;
const TOPIC_RE = /^(mix|t\d{2,3})$/;
const eatDay = (ms) => new Date(ms + _k.EAT).toISOString().slice(0, 10);
const eatYear = (ms) => Number(eatDay(ms).slice(0, 4));
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

export async function banksFor(db, schoolId) {
  const { results } = await db.prepare("SELECT id, cls, subject, subject_key, language, topics, status, released_at FROM kazi_banks WHERE school_id = ?1 AND archived = 0 AND status != 'returned'").bind(schoolId).all();
  return (results || []).filter((b) => !isTestBank(b.id)).sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
}
/** The book's usable questions as they are stored (not unpacked), and one of them unpacked. */
export async function bankRows(db, schoolId, bankId) {
  const { results } = await db.prepare('SELECT qid, n, topic, q FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND removed = 0 AND gone = 0 AND pending = 0 ORDER BY n').bind(schoolId, bankId).all();
  return results || [];
}
export const openRow = (r) => ({ ...r, q: JSON.parse(r.q) });
export async function bankQuestions(db, schoolId, bankId) {
  return (await bankRows(db, schoolId, bankId)).map(openRow).filter((r) => !r.q.removed);
}

export async function kaziNewOptions(env, staff) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId;
  const ss = await schoolSettings(db, schoolId);
  const banks = await banksFor(db, schoolId);
  const counts = new Map();
  for (const r of await countRows(db, schoolId, banks.map((b) => b.id))) if (READY(r)) counts.set(`${r.bank_id}|${r.topic}`, (counts.get(`${r.bank_id}|${r.topic}`) || 0) + r.n);
  const { results: papers } = await db.prepare(`SELECT id, round, kind, cls, subject, title, paper, status FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL AND status != 'returned' AND round NOT GLOB 'exam-[0-9]*' AND round NOT GLOB 'cat-[0-9]*' AND round NOT LIKE '%-jaribio' ORDER BY created_at DESC LIMIT 300`).bind(schoolId).all();
  return {
    ok: true, now: _k.nowOf(env),
    kinds: NEW_KINDS.map((k) => ({ kind: k, word: wordOf(ss, k, 'sw') })),
    formats: ss.formats,
    banks: banks.map((b) => ({ id: b.id, cls: b.cls, subject: b.subject, approved: b.status === 'approved' || Boolean(b.released_at),
      topics: JSON.parse(b.topics || '[]').map((t) => ({ id: t.id, title: t.title, questions: counts.get(`${b.id}|${t.id}`) || 0 })).filter((t) => t.questions) })).filter((b) => b.topics.length),
    papers: (papers || []).map((p) => { let n = 0; try { n = _k.active(JSON.parse(p.paper)).length; } catch (_) { n = 0; } return { id: p.id, round: p.round, kind: p.kind, cls: p.cls, subject: p.subject, title: p.title, status: p.status, questions: n }; }),
  };
}

/** Picture names a question uses (figure, option pictures, parts). */
export function picNames(qs) {
  const out = new Set();
  const take = (v) => { if (typeof v === 'string' && v.startsWith('pic:')) out.add(v.slice(4)); };
  const input = (i) => { if (!i) return; for (const o of i.options || []) take(o.picture); for (const p of i.parts || []) input(p); };
  for (const q of qs) { take(q.figure); input(q.input); }
  return [...out];
}

/** The class's paper format (A7) on bank questions: the first questions get "marks", the last ones "lastMarks". */
function withFormat(qs, fm) {
  if (!fm) return qs;
  const last = Number(fm.lastCount || 0);
  return qs.map((q, i) => ({ ...q, marks: i >= qs.length - last ? Number(fm.lastMarks || fm.marks) : Number(fm.marks) }));
}

/** The statements that write one new draft paper of a round, with a copy of the pictures its questions use. */
export async function paperStatements(db, schoolId, id, round, kind, year, row, now) {
  const stmts = [];
  const json = JSON.stringify(row.paper);
  stmts.push(db.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, 'draft', '[]', ?12, ?12)`).bind(schoolId, id, round, kind, year, row.cls, row.subject, row.subjectKey || _k.subjectKey(row.subject), row.title, row.language || 'en', json, now));
  // Pictures the questions use go with the paper (a copy: the book's bank keeps its own).
  const names = picNames(row.paper.questions || []);
  if (names.length) {
    const { results: pics } = await db.prepare('SELECT id, name FROM kazi_pictures WHERE school_id = ?1 AND paper_id = ?2 AND name IN (SELECT value FROM json_each(?3))').bind(schoolId, row.picFrom, JSON.stringify(names)).all();
    for (const p of pics || []) {
      const nid = (await sha256Hex(`pic|${schoolId}|${id}|${p.name}|${now}`)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
      stmts.push(db.prepare('INSERT INTO kazi_pictures (id, school_id, paper_id, name, mime, data, bytes, created_at) SELECT ?1, school_id, ?2, name, mime, data, bytes, ?3 FROM kazi_pictures WHERE id = ?4 ON CONFLICT DO NOTHING').bind(nid, id, now, p.id));
    }
  }
  return stmts;
}

export async function kaziNew(env, staff, body) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const kind = NEW_KINDS.includes(body.kind) ? body.kind : null;
  if (!kind) throw new HttpError(400, 'BAD_KIND', 'Chagua aina ya kazi.', 'kind must be homework, weekend or holiday.');
  const opensAt = Number(body.opensAt) || 0; const closesAt = Number(body.closesAt) || 0;
  if (!opensAt || !closesAt || closesAt <= opensAt) throw new HttpError(400, 'BAD_DATES', 'Siku na saa ya kufunga iwe baada ya kufungua.', 'closesAt must be after opensAt.');
  if (closesAt <= now) throw new HttpError(400, 'BAD_DATES', 'Saa ya kufunga imeshapita.', 'closesAt is in the past.');
  if (closesAt - opensAt > 120 * _k.DAY) throw new HttpError(400, 'BAD_DATES', 'Kazi isizidi siku 120.', 'At most 120 days.');
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS + 1);
  if (!items.length) throw new HttpError(400, 'NO_ITEMS', 'Chagua angalau darasa na somo moja.', 'Choose at least one class and subject.');
  if (items.length > MAX_ITEMS) throw new HttpError(400, 'TOO_MANY', `Isizidi karatasi ${MAX_ITEMS} kwa mara moja.`, 'Too many papers.');
  const ss = await schoolSettings(db, schoolId);
  const year = eatYear(opensAt);
  // One round per press, named by kind and time (a double press within the same minute finds it and adds nothing).
  const stamp = eatDay(now).replace(/-/g, '') + new Date(now + _k.EAT).toISOString().slice(11, 16).replace(':', '');
  const round = `${kind}-${stamp}`;
  const had = await db.prepare('SELECT COUNT(*) AS n FROM kazi_papers WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).first();
  if (Number(had && had.n)) return { ok: true, already: true, round };
  const banks = new Map((await banksFor(db, schoolId)).map((b) => [b.id, b]));
  const sigs = await openPaperSigs(db, schoolId, now);
  const made = []; const stmts = []; const seen = new Set();
  for (const it of items) {
    let row;
    if (it && it.paperId) {
      // A ready paper: copied into the new round as a new paper (the old one, and children's marks on it, never change).
      const src = await db.prepare("SELECT * FROM kazi_papers WHERE school_id = ?1 AND id = ?2 AND source_id IS NULL AND status != 'returned' AND round NOT GLOB 'exam-[0-9]*' AND round NOT GLOB 'cat-[0-9]*'").bind(schoolId, _k.s(it.paperId, 80)).first();
      if (!src) throw new HttpError(404, 'NO_PAPER', 'Karatasi hiyo haipo.', 'Paper not found.');
      const paper = JSON.parse(src.paper);
      row = { cls: src.cls, subject: src.subject, subjectKey: src.subject_key, title: src.title, language: src.language, paper, picFrom: src.id };
    } else {
      const bank = banks.get(_k.s(it && it.bankId, 80));
      if (!bank || !BANK_RE.test(bank.id)) throw new HttpError(404, 'NO_BANK', 'Kitabu hicho (benki ya maswali) hakipo.', 'Bank not found.');
      const topics = [...new Set((Array.isArray(it.topics) ? it.topics : ['mix']).map((x) => _k.s(x, 8)))];
      if (!topics.length || !topics.every((x) => TOPIC_RE.test(x))) throw new HttpError(400, 'BAD_TOPIC', 'Chagua mada.', 'Choose topics.');
      const mix = topics.includes('mix');
      const blocked = sigs.filter((x) => x.cls === bank.cls && x.key === bank.subject_key).map((x) => x.sig);
      const pool = (await bankQuestions(db, schoolId, bank.id)).filter((r) => (mix || topics.includes(r.topic)) && !blocked.some((b) => sameQuestion(sigOf(r.q), b)));
      if (!pool.length) throw new HttpError(409, 'NO_QUESTIONS', `${bank.cls} ${bank.subject}: hakuna maswali ya mada hizi (au yako kwenye kazi nyingine iliyo wazi).`, 'No questions for these topics.');
      const fm = ss.formats[bank.cls];
      const want = Math.max(1, Math.min(200, Number(it.count) || (fm && fm.questions) || 20));
      const seed = (await sha256Hex(`new|${schoolId}|${round}|${bank.id}|${topics.join(',')}`)).slice(0, 16);
      const titles = new Map(JSON.parse(bank.topics || '[]').map((t) => [t.id, t.title]));
      const picked = pickQuestions(pool, [], want, seed).sort((a, b) => Number(a.n) - Number(b.n));
      const qs = withFormat(picked.map((r, i) => ({ ...r.q, n: i + 1, qid: r.qid, topic: r.topic, section: titles.get(r.topic) || r.q.section || '' })), fm && picked.length === Number(fm.questions) ? fm : null);
      const paper = { title: `${bank.cls} ${bank.subject}`, language: bank.language || 'en', questions: qs, fromBank: bank.id, ...(fm && fm.outOf ? { scaleTo: true } : {}) };
      row = { cls: bank.cls, subject: bank.subject, subjectKey: bank.subject_key, title: paper.title, language: paper.language, paper, picFrom: bank.id, short: picked.length < want ? { want, got: picked.length } : null };
    }
    const id = `${round}~${slug(row.cls)}~${slug(row.subjectKey || row.subject)}`;
    if (seen.has(id)) throw new HttpError(400, 'TWICE', `${row.cls} ${row.subject} imechaguliwa mara mbili.`, 'The same class and subject twice.');
    seen.add(id);
    stmts.push(...(await paperStatements(db, schoolId, id, round, kind, year, row, now)));
    made.push({ id, cls: row.cls, subject: row.subject, questions: _k.active(row.paper).length, total: _k.totalOf(row.paper), short: row.short || null });
  }
  stmts.push(db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO NOTHING`).bind(schoolId, round, JSON.stringify({ opensAt, closesAt, showAnswers: 'after_close', reminderHours: 2, stopped: false }), staff.email, now));
  await db.batch(stmts);
  await logPress(db, schoolId, staff, `Kazi mpya · ${round} · karatasi ${made.length} (rasimu, hakuna SMS)`, now).catch(() => null);
  return { ok: true, round, kind, word: wordOf(ss, kind, 'sw'), opensAt, closesAt, papers: made };
}
