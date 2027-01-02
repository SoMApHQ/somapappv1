// CATs and exams printed at school (master list item 7, 2 Jan 2027). A paper is made from the topics TAUGHT SO FAR (the scheme), in the
// form of the book's own tests, with its pictures. The subject teacher (SMS link) and the academic teacher both approve the paper with its
// marking scheme; only then can it be printed. An exam lives in its own round (exam-YYYYMMDD / cat-YYYYMMDD) that NO family path opens:
// not "Tuma kwa wazazi", not "send by itself", not a test copy; and its questions stay out of the children's practice until the day has passed.
//   GET  /kazi/exams                    coming exam days (school calendar), the papers and who approved them, the settings
//   POST /kazi/exams/make               { kind, date, end?, bankIds? }  (any day: a surprise exam) a few papers a call; { left }
//   POST /kazi/exams/approve            { paperId, ok }   the academic teacher (or the school admin)
//   GET  /kazi/exams/print?paper=       the paper with its marking scheme, only when both approved
// By itself (settings.exams, starts OFF): askDays before an exam day of the confirmed school calendar the papers are made and the teachers asked.
import { _k, kaziOfficeLink, kaziSend } from './kazi.js';
import { HttpError } from './http.js';
import { logPress } from './academic.js';
import { createFirebaseReader } from './firebase.js';
import { eatMinutes, isSecretRound, mins, nightAt, schoolSettings, wordOf } from './kazisettings.js';
import { banksFor, paperStatements } from './kazinew.js';
import { lengthOf, openPaperSigs, pickQuestions, practiceSettings, sameQuestion, sigOf } from './practice.js';
import { calendarWeeks, counts as bankCounts, eatDay, reached, schemeOf } from './scheme.js';
import { calendarOf } from './schoolcal.js';
import { sha256Hex } from './util.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/; const DAY = 86400000;
const PER_CALL = 4; // papers per call: each needs a few queries (the free plan's limit per run)
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
export const examRound = (kind, date) => `${kind}-${date.replace(/-/g, '')}`;
const dayMs = (d) => Date.parse(d + 'T00:00:00+03:00');

/** The book's own order of a test: choose, then write, then questions with parts. Numbers run through the paper. */
const PARTS = [['choice', 'Choose the correct answer', 'Chagua jibu sahihi'], ['write', 'Write the correct answer', 'Andika jibu sahihi'], ['parts', 'Answer all parts', 'Jibu sehemu zote']];
export function examPaper(bank, picked, meta) {
  const sw = bank.language === 'sw'; const groupOf = (q) => (q.input && q.input.type === 'choice' ? 'choice' : q.input && q.input.type === 'parts' ? 'parts' : 'write');
  const used = PARTS.filter(([g]) => picked.some((r) => groupOf(r.q) === g)); const qs = [];
  used.forEach(([g, en, swt], i) => {
    const title = `${sw ? 'Sehemu' : 'Section'} ${'ABC'[i]}: ${sw ? swt : en}`;
    for (const r of picked.filter((x) => groupOf(x.q) === g).sort((a, b) => Number(a.n) - Number(b.n))) qs.push({ ...r.q, n: qs.length + 1, qid: r.qid, topic: r.topic, section: title });
  });
  return { title: `${bank.cls} ${bank.subject}`, language: bank.language || 'en', questions: qs, totalMarks: qs.reduce((t, q) => t + Number(q.marks || 0), 0), fromBank: bank.id, exam: meta };
}
/** Half of the paper from the book's own tests and exams when it has them, the rest from its exercises; every taught topic gets its turn. */
export function pickExam(rows, want, seed) {
  const own = rows.filter((r) => /^(cat|test|exam)$/.test(r.kind || ''));
  const a = pickQuestions(own, [], Math.ceil(want / 2), seed); const have = new Set(a.map((r) => r.qid));
  const out = a.slice(); const add = (list) => { for (const r of list) { if (out.length >= want) return; if (!have.has(r.qid) && !out.some((x) => sameQuestion(sigOf(x.q), sigOf(r.q)))) { have.add(r.qid); out.push(r); } } };
  add(pickQuestions(rows.filter((r) => !own.includes(r)), [], rows.length, seed)); add(pickQuestions(own, [], own.length, seed));
  return out;
}

async function makeOne(env, schoolId, bank, { kind, date, end, today, weeks, ss, st, sigs, now }) {
  const db = env.DB; const year = Number(date.slice(0, 4));
  const sc = await schemeOf(env, schoolId, year, bank, weeks, await bankCounts(db, schoolId, bank.id));
  // Taught so far; before the school opens (or for next year), what will be taught by the exam day.
  const r = reached(sc.units, [], sc.starts, weeks, weeks[0] && today < weeks[0].week ? date : today);
  const topics = [...(kind === 'cat' && r.recent.size ? r.recent : r.open)]; const use = topics.length ? topics : sc.always;
  const { results } = await db.prepare(`SELECT qid, n, topic, kind, q FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND topic IN (SELECT value FROM json_each(?3)) AND removed = 0 AND gone = 0 AND pending = 0`)
    .bind(schoolId, bank.id, JSON.stringify(use)).all();
  const blocked = sigs.filter((x) => x.cls === bank.cls && x.key === bank.subject_key).map((x) => x.sig);
  const rows = (results || []).map((x) => ({ ...x, q: JSON.parse(x.q) })).filter((x) => !x.q.removed && !blocked.some((b) => sameQuestion(sigOf(x.q), b)));
  if (!rows.length) return { why: 'NO_QUESTIONS' };
  const fm = ss.formats[bank.cls]; const want = kind === 'exam' ? Number((fm && fm.questions) || lengthOf(st, 'exam', bank.cls)) : lengthOf(st, 'cat', bank.cls);
  const round = examRound(kind, date); const seed = (await sha256Hex(`${round}|${schoolId}|${bank.id}`)).slice(0, 16);
  const picked = pickExam(rows, want, seed);
  const titles = new Map(JSON.parse(bank.topics || '[]').map((t) => [t.id, t.title]));
  const paper = examPaper(bank, picked, { kind, date, end, want, topics: use.filter((t) => picked.some((p) => p.topic === t)).map((t) => titles.get(t) || t) });
  if (kind === 'exam' && fm && picked.length === Number(fm.questions)) { const last = Number(fm.lastCount || 0); paper.questions.forEach((q, i) => { q.marks = i >= picked.length - last ? Number(fm.lastMarks || fm.marks) : Number(fm.marks); }); paper.totalMarks = _k.totalOf(paper); if (fm.outOf) paper.scaleTo = true; }
  const id = `${round}~${slug(bank.cls)}~${slug(bank.subject_key || bank.subject)}`;
  return { id, questions: picked.length, want, stmts: await paperStatements(db, schoolId, id, round, kind, year, { cls: bank.cls, subject: bank.subject, subjectKey: bank.subject_key, title: paper.title, language: paper.language, paper, picFrom: bank.id }, now) };
}

/** Makes the papers that are missing for an exam day, a few at a time. */
export async function makeExams(env, schoolId, { kind, date, end, bankIds, title }, by, fb, now) {
  const db = env.DB; const round = examRound(kind, date); const today = eatDay(now);
  const { results: had } = await db.prepare('SELECT id, cls, subject_key FROM kazi_papers WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).all();
  const have = new Set((had || []).map((p) => `${p.cls}|${p.subject_key}`));
  const row = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).first();
  const none = new Map(Object.entries((row && JSON.parse(row.settings).none) || {}));
  const todo = (await banksFor(db, schoolId)).filter((b) => (!bankIds || bankIds.includes(b.id)) && !have.has(`${b.cls}|${b.subject_key}`) && (bankIds || !none.has(b.id)));
  if (!todo.length) return { round, made: [], skipped: [], left: 0 };
  const [weeks, ss, st, sigs] = [await calendarWeeks(env, fb, schoolId, Number(date.slice(0, 4)), now), await schoolSettings(db, schoolId), await practiceSettings(db, schoolId), await openPaperSigs(db, schoolId, now)];
  const made = []; const skipped = []; const stmts = [];
  // The day is over at midnight: until then the questions stay out of the children's practice.
  const closesAt = dayMs(end || date) + DAY;
  stmts.push(db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(school_id, round) DO UPDATE SET updated_at = excluded.updated_at`)
    .bind(schoolId, round, JSON.stringify({ opensAt: dayMs(date), closesAt, showAnswers: 'after_close', reminderHours: 20, stopped: false, secret: true, title: _k.s(title, 80), ok: {}, none: {} }), by, now));
  for (const bank of todo.slice(0, PER_CALL)) {
    const r = await makeOne(env, schoolId, bank, { kind, date, end: end || date, today, weeks, ss, st, sigs, now });
    if (r.why) { skipped.push({ cls: bank.cls, subject: bank.subject, why: r.why }); stmts.push(db.prepare(`UPDATE kazi_rounds SET settings = json_set(settings, '$.none."' || ?3 || '"', ?4) WHERE school_id = ?1 AND round = ?2`).bind(schoolId, round, bank.id, `${bank.cls} ${bank.subject}`)); continue; }
    stmts.push(...r.stmts); made.push({ id: r.id, cls: bank.cls, subject: bank.subject, questions: r.questions, want: r.want });
  }
  await db.batch(stmts);
  return { round, made, skipped, left: Math.max(0, todo.length - PER_CALL) };
}

// ------------------------------------------------------------------ staff
export async function examsMake(env, staff, body, fb) {
  _k.assertAdmin(staff); const now = _k.nowOf(env);
  const kind = body.kind === 'cat' ? 'cat' : body.kind === 'exam' ? 'exam' : null; const date = String(body.date || ''); const end = String(body.end || date);
  if (!kind) throw new HttpError(400, 'BAD_KIND', 'Chagua CAT au mtihani.', 'Choose a CAT or an exam.');
  if (!ISO.test(date) || !ISO.test(end) || !Number.isFinite(dayMs(date)) || date < eatDay(now) || end < date || dayMs(end) - dayMs(date) > 31 * DAY || dayMs(date) - now > 200 * DAY) throw new HttpError(400, 'BAD_DATE', 'Chagua siku ya leo au ijayo.', 'Choose today or a coming day.');
  const bankIds = Array.isArray(body.bankIds) ? body.bankIds.map((x) => _k.s(x, 80)).slice(0, 60) : null;
  if (bankIds && !bankIds.length) throw new HttpError(400, 'NO_ITEMS', 'Chagua angalau somo moja.', 'Choose at least one subject.');
  const r = await makeExams(env, staff.schoolId, { kind, date, end, bankIds, title: body.title }, String(staff.email || ''), fb, now);
  if (r.made.length) await logPress(env.DB, staff.schoolId, staff, `${kind === 'cat' ? 'CAT' : 'Mtihani'} ${date}: karatasi ${r.made.length} zimetengenezwa`, now).catch(() => null);
  return { ok: true, ...r };
}
const okOf = (settings, id) => (settings.ok || {})[id] || null;
async function examPaperRow(db, schoolId, id) {
  const p = await db.prepare('SELECT * FROM kazi_papers WHERE school_id = ?1 AND id = ?2').bind(schoolId, _k.s(id, 80)).first();
  if (!p || !isSecretRound(p.round)) throw new HttpError(404, 'NO_PAPER', 'Karatasi haipo.', 'Paper not found.');
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, p.round).first();
  return { p, settings: r ? JSON.parse(r.settings) : {} };
}
export async function examsApprove(env, staff, body) {
  _k.assertAdmin(staff); const now = _k.nowOf(env); const db = env.DB;
  const { p } = await examPaperRow(db, staff.schoolId, body.paperId);
  const who = staff.isAcademic ? staff.name || staff.email : staff.email;
  if (body.ok === false) await db.prepare(`UPDATE kazi_rounds SET settings = json_remove(settings, '$.ok."' || ?3 || '"') WHERE school_id = ?1 AND round = ?2`).bind(staff.schoolId, p.round, p.id).run();
  else await db.prepare(`UPDATE kazi_rounds SET settings = json_set(settings, '$.ok."' || ?3 || '"', json(?4)) WHERE school_id = ?1 AND round = ?2`).bind(staff.schoolId, p.round, p.id, JSON.stringify({ by: String(who || ''), at: now })).run();
  await logPress(db, staff.schoolId, staff, `${body.ok === false ? 'Ameondoa idhini' : 'Ameidhinisha'}: ${p.cls} ${p.subject} ${p.round}`, now).catch(() => null);
  return examsView(env, staff);
}
export async function examsPrint(env, staff, url) {
  _k.assertAdmin(staff); const db = env.DB; const now = _k.nowOf(env);
  const { p, settings } = await examPaperRow(db, staff.schoolId, url.searchParams.get('paper'));
  if (p.status !== 'approved' || !okOf(settings, p.id)) throw new HttpError(409, 'NOT_APPROVED', 'Karatasi haijaidhinishwa na mwalimu wa somo na mwalimu wa taaluma.', 'The subject teacher and the academic teacher must both approve first.');
  const paper = JSON.parse(p.paper); const pics = (await _k.pictureIdsFor(db, staff.schoolId, [p])).get(p.id) || new Map();
  const link = await kaziOfficeLink(env, staff, { round: p.round, mode: 'office' }); const ss = await schoolSettings(db, staff.schoolId);
  await logPress(db, staff.schoolId, staff, `Amepakua ${p.cls} ${p.subject} ${p.round}`, now).catch(() => null);
  return { ok: true, schoolId: staff.schoolId, letterhead: _k.letterhead(staff.schoolId), key: link.key, kindWord: wordOf(ss, p.kind, 'en'), kind: p.kind, cls: p.cls, subject: p.subject, language: paper.language, date: paper.exam.date, total: _k.totalOf(paper),
    scale: _k.scaleOf(p.cls, paper, _k.totalOf(paper), ss.formats), questions: _k.withPictureIds(_k.active(paper), pics).map((q) => ({ n: q.n, section: q.section, text: q.text, passage: q.passage || null, figure: q.figure || null, marks: q.marks, input: q.input, scheme: q.scheme || '', needsWorking: q.needsWorking })) };
}
export async function examsView(env, staff) {
  _k.assertAdmin(staff); const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env); const today = eatDay(now); const year = Number(today.slice(0, 4));
  const ss = await schoolSettings(db, schoolId);
  const [cal, rounds, papers, banks] = await Promise.all([
    calendarOf(env, schoolId, year).catch(() => ({ events: [], state: 'waiting' })),
    db.prepare("SELECT round, settings FROM kazi_rounds WHERE school_id = ?1 AND (round GLOB 'exam-[0-9]*' OR round GLOB 'cat-[0-9]*')").bind(schoolId).all(),
    db.prepare(`SELECT id, round, kind, cls, subject, status, no_answer, teacher_sms_at, return_reason, teacher_ids, json_array_length(paper, '$.questions') AS questions, json_extract(paper, '$.totalMarks') AS total, json_extract(paper, '$.exam') AS exam
      FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL AND (round GLOB 'exam-[0-9]*' OR round GLOB 'cat-[0-9]*')`).bind(schoolId).all(),
    banksFor(db, schoolId)]);
  const set = new Map((rounds.results || []).map((r) => [r.round, JSON.parse(r.settings)])); const by = new Map();
  for (const p of papers.results || []) {
    const s0 = set.get(p.round) || {}; const x = JSON.parse(p.exam || '{}'); if (!by.has(p.round)) by.set(p.round, { round: p.round, kind: p.kind, date: x.date, end: x.end, title: s0.title || '', none: Object.values(s0.none || {}), papers: [] });
    const a = okOf(s0, p.id);
    by.get(p.round).papers.push({ id: p.id, cls: p.cls, subject: p.subject, questions: Number(p.questions), want: Number(x.want), total: Number(p.total), topics: x.topics || [], teacher: p.status, noAnswer: Boolean(Number(p.no_answer)), asked: Boolean(p.teacher_sms_at), reason: p.return_reason || '',
      teachers: JSON.parse(p.teacher_ids || '[]').map((t) => t.name), academic: a, ready: p.status === 'approved' && Boolean(a) });
  }
  const list = [...by.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 12);
  for (const r of list) { r.papers.sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject)); r.readyBy = eatDay(dayMs(r.date) - ss.exams.readyDays * DAY); r.late = today >= r.readyBy && today <= r.end && r.papers.some((p) => !p.ready); }
  const coming = (cal.events || []).filter((e) => (e.kind === 'exam' || e.kind === 'cat') && (e.end || e.start) >= today).map((e) => ({ kind: e.kind, title: e.title, date: e.start, end: e.end || e.start, made: by.has(examRound(e.kind, e.start)), makeOn: eatDay(dayMs(e.start) - ss.exams.askDays * DAY) }));
  return { ok: true, today, settings: { ...ss.exams, calAsk: ss.calAsk }, calendar: cal.state, coming, rounds: list, banks: banks.map((b) => ({ id: b.id, cls: b.cls, subject: b.subject })) };
}

// ------------------------------------------------------------------ by itself (switch OFF until the school turns it on)
export async function runExams(env, now) {
  const db = env.DB; const out = { made: 0, asked: 0 };
  const { results } = await db.prepare("SELECT school_id FROM kazi_rounds WHERE round = 'kazi-school' AND settings LIKE '%\"exams\"%'").all();
  for (const { school_id: schoolId } of results || []) {
    const ss = await schoolSettings(db, schoolId); const x = ss.exams; const m = eatMinutes(now); const h = mins(x.hour);
    if (!x.on || nightAt(now, ss.night) || m < h || m >= h + 180) continue;
    const today = eatDay(now); const cal = await calendarOf(env, schoolId, Number(today.slice(0, 4)));
    const e = (cal.events || []).filter((v) => (v.kind === 'exam' || v.kind === 'cat') && v.start >= today && dayMs(v.start) - dayMs(today) <= x.askDays * DAY).sort((a, b) => a.start.localeCompare(b.start));
    const fb = createFirebaseReader(env); const staff = { schoolId, email: 'auto:SoMAp (mitihani)', isAuto: true, belongs: true };
    for (const v of e) {
      const r = await makeExams(env, schoolId, { kind: v.kind, date: v.start, end: v.end || v.start, title: v.title }, staff.email, fb, now); out.made += r.made.length;
      if (r.made.length || r.left) return out; // the rest at the next run, then the teachers
      const wait = await db.prepare("SELECT COUNT(*) AS n FROM kazi_papers WHERE school_id = ?1 AND round = ?2 AND status = 'draft'").bind(schoolId, r.round).first();
      if (!Number(wait && wait.n)) continue;
      const s = await kaziSend(env, staff, { round: r.round, who: 'teachers', confirm: true }, fb).catch(() => null); out.asked += (s && s.queued) || 0;
      if (s && s.queued) { await logPress(db, schoolId, { email: 'SoMAp (mitihani)' }, `${r.round}: walimu wameombwa kukagua (SMS ${s.queued})`, now).catch(() => null); return out; }
    }
  }
  return out;
}
