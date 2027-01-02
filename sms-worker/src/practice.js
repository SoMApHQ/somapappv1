// Practice (Part A3): short tests from a QUESTION BANK made once from the school's books. Any day, any time, from the family link, no SMS.
// The bank (questions with answers) lives only in D1. The page gets questions only; the Worker picks them and marks them.
//
// Staff (school admin or HQ), the "Maswali ya mazoezi" part of the Kazi card:
//  GET  /kazi/banks                     banks by class and subject, status, teachers, practice counts, settings
//  POST /kazi/banks/send                { confirm:true }  one SMS link to each subject teacher to check the banks (never twice)
//  POST /kazi/banks/open                { bankId, open:true|false, confirm:true }  open a bank whose teacher did not answer (or has none); or close one
//  POST /kazi/banks/settings            { questions }  questions in one practice test
// Teacher: the teacher link of round 'bank' (kazi/t/?k=) shows the banks like papers: change an answer or note, remove, approve, return.
// Family (public, the family link):
//  POST /kazi/c/practice/start          { k, studentId, bankId, topic }   topic = a topic id or 'mix'
//  POST /kazi/c/practice/send           { k, studentId, practiceId, answers }   marked at once (once only)
//  GET  /kazi/c/practice?k=&s=&id=      one practice test with its result (to open it again or make its PDF)
// Rules (the director's): never a question of homework that is still open; new questions first, then the ones the child got wrong;
// the previous year's class until school opens, then the new class (the old one stays for revision); books are never sent.
// Practice marks never go to report forms, averages or rankings.
import marker from '../../shared/homework_marker.js';
import { _k, applyEdit } from './kazi.js';
import { createFirebaseReader } from './firebase.js';
import { schoolSettings } from './kazisettings.js';
import { HttpError, json } from './http.js';
import { sha256Hex } from './util.js';
import { FAMILY, byTopic, countRows, hiddenOf, moveStmts, recountStmts } from './bankcounts.js';
import { calendarWeeks, counts as bankCounts, eatDay as dayOf, reached, schemeAction, schemeOf, schemeView } from './scheme.js';

export const BANK_ROUND = 'bank';
const SETTINGS_ROUND = 'practice';
const DEFAULT_QUESTIONS = 10;
const OPENING_TTL = 6 * 3600 * 1000;
const RESUME_MS = 24 * 3600 * 1000;
const BANK_RE = /^bank-[a-z0-9-]{3,70}$/;
// A bank made from a test book (upload page "majaribio"): never sent to a teacher, never opened; only the director's test link sees it.
export const isTestBank = (id) => /^bank-test-/.test(String(id || ''));
const TOPIC_RE = /^(mix|t\d{2,3})$/;
// Kinds of paper a child may choose. Lengths are settings (the quiz length is the old "questions per test" setting).
export const KINDS = ['quiz', 'test', 'cat', 'exam'];
const KIND_NAMES = { quiz: 'Quiz', test: 'Test', cat: 'CAT', exam: 'Exam' };
const DEFAULT_LENGTHS = { test: 20, cat: 30 };
/** An exam is a full paper in the class's own style: Class 4 to 7 have 45 questions, Class 3 has 25, Class 1 and 2 have 15, the young classes 10. */
const examDefault = (cls) => (/^Class [4-7]$/.test(cls) ? 45 : cls === 'Class 3' ? 25 : /^Class [12]$/.test(cls) ? 15 : 10);
const clampN = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.max(lo, Math.min(hi, n)) : d; };
export function lengthOf(st, kind, cls) {
  if (kind === 'exam') return clampN(((st && st.exam) || {})[cls], 5, 60, examDefault(cls));
  if (kind === 'quiz') return questionsOf(st || {});
  return clampN(((st && st.lengths) || {})[kind], 3, 60, DEFAULT_LENGTHS[kind]);
}
const lengthsFor = (st, cls) => Object.fromEntries(KINDS.map((k) => [k, lengthOf(st, k, cls)]));

const eatDay = (ms) => new Date(ms + 3 * 3600 * 1000).toISOString().slice(0, 10);
const eatYear = (ms) => Number(eatDay(ms).slice(0, 4));
const prefixOf = (schoolId) => (schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`);

// ------------------------------------------------------------------ settings (questions per test; opening day of each year, from the School Calendar)
export const practiceSettings = (db, schoolId) => settingsRow(db, schoolId);
async function settingsRow(db, schoolId) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, SETTINGS_ROUND).first();
  let v = {}; try { v = r ? JSON.parse(r.settings) : {}; } catch (_) { v = {}; }
  return { questions: DEFAULT_QUESTIONS, openings: {}, lengths: {}, exam: {}, autoBooks: false, ...v };
}
async function saveSettingsRow(db, schoolId, st, by, now) {
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(schoolId, SETTINGS_ROUND, JSON.stringify(st), by, now).run();
}
const questionsOf = (st) => Math.max(3, Math.min(30, Math.round(Number(st.questions) || DEFAULT_QUESTIONS)));

/** The first school day of a year: the earliest "Reopening" record of that year in the School Calendar (the country calendar writes it). */
export async function readOpening(fb, schoolId, year) {
  const entries = (await fb.get(`${prefixOf(schoolId)}years/${year}/schoolCalendar/entries`)) || {};
  const days = Object.values(entries).filter((e) => e && e.type === 'reopening' && e.active !== false && String(e.startDate || '').startsWith(`${year}-`))
    .map((e) => String(e.startDate).slice(0, 10)).sort();
  return days[0] || null;
}
async function refreshOpening(env, fb, schoolId, now, force) {
  const db = env.DB; const st = await settingsRow(db, schoolId);
  const y = eatYear(now); const had = st.openings[y];
  if (!force && had && now - Number(had.at || 0) < OPENING_TTL) return st;
  try {
    const day = await readOpening(fb, schoolId, y);
    st.openings = { ...st.openings, [y]: { day, at: now } };
    await saveSettingsRow(db, schoolId, st, 'auto:calendar', now);
  } catch (_) { /* Firebase slow: the last known day stays */ }
  return st;
}

/**
 * The classes a child practises, first the main one: until school opens, the class of last year; from the opening day, this
 * year's class, and last year's for revision. With no opening day known yet, school has not opened.
 */
export function practiceClasses(years, child, now, st) {
  const y = eatYear(now);
  const cur = _k.classIn(years, child, y); const prev = _k.classIn(years, child, y - 1);
  // From 1 January each child has the new class (only the topics reached so far); last year's class is all open, for revision.
  void st;
  const list = [cur, prev].filter(Boolean);
  return [...new Set(list)].map((cls, i) => ({ cls, main: i === 0, thisYear: cls === cur }));
}

// ------------------------------------------------------------------ never a question of open homework
const STOP = new Set(['the', 'and', 'for', 'which', 'what', 'are', 'that', 'this', 'with', 'from', 'into', 'its', 'his', 'her', 'their', 'one', 'following', 'below', 'above', 'write', 'choose', 'answer', 'correct', 'true', 'false', 'tap']);
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Words of 3 letters or more, and every number (in Mathematics the numbers make the question).
const tokens = (t) => new Set(norm(t).split(' ').filter((w) => /^\d+$/.test(w) || (w.length > 2 && !STOP.has(w))));
function rightText(i) {
  if (!i) return '';
  if (i.type === 'choice') { const o = (i.options || []).find((x) => String(x.key) === String(i.answer)); return norm(o ? o.text || o.picture || '' : ''); }
  if (i.type === 'number') return String(i.answer);
  if (i.type === 'list') return (i.answer || []).join(',');
  if (i.type === 'parts') return (i.parts || []).map(rightText).join('|');
  return norm((i.accept || [])[0]);
}
/**
 * Where in the book a question comes from, read from its source: "Chapter 1 End of Chapter Exercise Section C, Q4" -> ch1-c (q 4);
 * "Annex Exam Paper 4, Section E (Diagram 4)" -> ax4-e (q 4). A paper question and a bank question from the same place are the same
 * question even when worded differently (a matching list cut another way, a diagram, a passage).
 */
export function placesOf(source) {
  const t = String(source || '').toLowerCase();
  const out = [];
  for (const m of t.matchAll(/chapter\s+(\d+)\s+end of chapter exercise,?\s+section\s+([a-g])\b([^;]*)/g)) {
    const q = /\bq\s*(\d+)/.exec(m[3] || ''); out.push({ at: `ch${m[1]}-${m[2]}`, q: q ? Number(q[1]) : null });
  }
  for (const m of t.matchAll(/annex exam paper\s+(\d+),?\s+section\s+([a-e])\b([^;]*)/g)) {
    const q = /diagram\s+(\d+)|\bq\s*(\d+)/.exec(m[3] || ''); out.push({ at: `ax${m[1]}-${m[2]}`, q: q ? Number(q[1] || q[2]) : null });
  }
  return out;
}
export function sigOf(q) {
  const opts = ((q.input && q.input.options) || []).map((o) => norm(o.text)).sort().join('|');
  return { fp: `${norm(q.text)}#${opts}`, tok: tokens(`${q.text} ${q.passage || ''}`), ans: rightText(q.input), places: placesOf(q.source) };
}
/** The same question, or nearly (a few words changed, same right answer): a bank question must not show while it is homework. */
export function sameQuestion(a, b) {
  if (a.fp === b.fp) return true;
  // The same place in the book (a whole section when one side names no question number).
  if ((a.places || []).some((x) => (b.places || []).some((y) => x.at === y.at && (x.q == null || y.q == null || x.q === y.q)))) return true;
  // Other numbers make another question (Add 23 + 45 is not Add 34 + 12).
  const nums = (x) => [...x.tok].filter((w) => /^\d+$/.test(w)).sort().join(',');
  if (nums(a) !== nums(b)) return false;
  let inter = 0; for (const w of a.tok) if (b.tok.has(w)) inter++;
  const uni = a.tok.size + b.tok.size - inter; const j = uni ? inter / uni : 0;
  return (inter >= 3 && j >= 0.6) || (Boolean(a.ans) && a.ans === b.ans && inter >= 2 && j >= 0.35);
}
/** Questions of every paper whose round is not closed yet (released or not: a draft becomes homework later). */
const SIG_CACHE = new Map(); // school -> { key, until, sigs }: read again when a paper or a round's settings change, or a round closes
export async function openPaperSigs(db, schoolId, now) {
  const [pk, rk] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM kazi_papers WHERE school_id = ?1').bind(schoolId).first(),
    db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM kazi_rounds WHERE school_id = ?1').bind(schoolId).first(),
  ]);
  const key = `${pk && pk.n}|${pk && pk.u}|${rk && rk.n}|${rk && rk.u}`;
  const hit = SIG_CACHE.get(schoolId);
  if (hit && hit.key === key && now < hit.until && now >= hit.from) return hit.sigs;
  const fresh = await readPaperSigs(db, schoolId, now);
  SIG_CACHE.set(schoolId, { key, ...fresh, from: now });
  return fresh.sigs;
}
async function readPaperSigs(db, schoolId, now) {
  let until = Infinity;
  const { results } = await db.prepare("SELECT round, cls, subject_key, paper FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL AND round NOT LIKE '%-jaribio'").bind(schoolId).all();
  const closed = new Map();
  const out = [];
  for (const p of results || []) {
    if (!closed.has(p.round)) {
      const st = await _k.settingsOf(db, schoolId, p.round);
      closed.set(p.round, Boolean(st.closesAt && now >= st.closesAt));
      if (st.closesAt && now < st.closesAt) until = Math.min(until, Number(st.closesAt));
    }
    if (closed.get(p.round)) continue;
    let paper; try { paper = JSON.parse(p.paper); } catch (_) { continue; }
    for (const q of _k.active(paper)) out.push({ cls: p.cls, key: p.subject_key, sig: sigOf(q) });
  }
  return { sigs: out, until };
}
const blockedBy = (bank, sigs) => sigs.filter((x) => x.cls === bank.cls && x.key === bank.subject_key).map((x) => x.sig);

// ------------------------------------------------------------------ the right topic at the right time (this year's class only)
/** The topics of this year's class a child may practise now, from the scheme (the teacher's, or SoMAp's draft). */
async function gateFor(env, schoolId, bank, now) {
  const y = eatYear(now);
  const row = await env.DB.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, `weeks-${y}`).first().catch(() => null);
  const weeks = row ? JSON.parse(row.settings) : [];
  const sc = await schemeOf(env, schoolId, y, bank, weeks, await bankCounts(env.DB, schoolId, bank.id));
  return reached(sc.units, sc.always, sc.starts, weeks, eatDay(now));
}
const recentShareOf = (st) => Math.max(0, Math.min(100, Math.round(Number(st.recentShare == null ? 70 : st.recentShare))));

// ------------------------------------------------------------------ banks a family may use
async function banksOf(db, schoolId, link, withArchived) {
  // A test family link (the director's test number) may try banks before the teacher's approval; real families only approved ones.
  const test = Number(link && link.is_test) === 1;
  const { results } = await db.prepare(`SELECT * FROM kazi_banks WHERE school_id = ?1 AND status != 'returned' AND (released_at IS NOT NULL OR ?2 = 1) AND (archived = 0 OR ?3 = 1)`).bind(schoolId, test ? 1 : 0, withArchived ? 1 : 0).all();
  return (results || []).filter((b) => test || !isTestBank(b.id));
}
// Questions are read only when a child starts a test, and only the topics asked (index kazi_bank_q_topic); the pages
// that only count them read kazi_bank_counts (bankcounts.js).
async function questionRows(db, schoolId, bankIds, topics) {
  if (!bankIds.length) return [];
  const { results } = topics
    ? await db.prepare('SELECT bank_id, qid, n, topic, q FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND topic IN (SELECT value FROM json_each(?3)) AND removed = 0 AND gone = 0 AND pending = 0 ORDER BY n')
      .bind(schoolId, bankIds[0], JSON.stringify(topics)).all()
    : await db.prepare('SELECT bank_id, qid, n, topic, q FROM kazi_bank_questions WHERE school_id = ?1 AND removed = 0 AND gone = 0 AND pending = 0 AND bank_id IN (SELECT value FROM json_each(?2)) ORDER BY bank_id, n')
      .bind(schoolId, JSON.stringify(bankIds)).all();
  return (results || []).map((r) => { const q = JSON.parse(r.q); return { ...r, q, sig: sigOf(q) }; }).filter((r) => !r.q.removed);
}
/** Questions a child may get now from these banks: not removed, not in open homework. */
function usable(rows, bank, sigs) {
  const block = blockedBy(bank, sigs);
  return rows.filter((r) => r.bank_id === bank.id && !block.some((b) => sameQuestion(r.sig, b)));
}

/** For each child of a family link: the banks to practise (topics with counts and the child's own marks) and finished practice tests. */
export async function practiceForFamily(env, link, kids, years, now) {
  const db = env.DB; const out = new Map();
  const banks = await banksOf(db, link.school_id, link);
  if (!kids.length) return out;
  if (!banks.length) {
    // No bank open now (e.g. its book was archived): the finished practice stays in My Progress.
    const { results } = await db.prepare(`SELECT id, student_id, bank_id, cls, subject, topic, kind, items, score, total, started_at, sent_at FROM kazi_practice WHERE school_id = ?1 AND sent_at IS NOT NULL AND student_id IN (SELECT json_extract(value, '$.studentId') FROM json_each(?2)) ORDER BY started_at`)
      .bind(link.school_id, JSON.stringify(kids)).all();
    for (const c of kids) { const mine = (results || []).filter((r) => r.student_id === c.studentId); if (mine.length) out.set(c.studentId, { banks: [], records: mine }); }
    return out;
  }
  const st = await settingsRow(db, link.school_id);
  const want = new Map(kids.map((c) => [c.studentId, practiceClasses(years, c, now, st)]));
  const needed = banks.filter((b) => [...want.values()].some((l) => l.some((x) => x.cls === b.cls)));
  const [crows, sigs, recs] = await Promise.all([
    countRows(db, link.school_id, needed.map((b) => b.id)),
    needed.length ? openPaperSigs(db, link.school_id, now) : [],
    db.prepare(`SELECT id, student_id, bank_id, cls, subject, topic, kind, items, score, total, started_at, sent_at FROM kazi_practice WHERE school_id = ?1 AND student_id IN (SELECT json_extract(value, '$.studentId') FROM json_each(?2)) ORDER BY started_at`)
      .bind(link.school_id, JSON.stringify(kids)).all().then((r) => r.results || []),
  ]);
  // Per book and topic: the questions a child may get (the same as before: not removed, not new, not in open homework).
  const okCounts = new Map();
  for (const b of needed) {
    const c = byTopic(crows, b.id, FAMILY);
    const hid = await hiddenOf(db, link.school_id, b.id, blockedBy(b, sigs), sigOf, sameQuestion);
    for (const t of Object.keys(hid)) c[t] = Math.max(0, (c[t] || 0) - hid[t]);
    okCounts.set(b.id, c);
  }
  const gates = new Map();
  for (const b of needed) if ([...want.values()].some((l) => l.some((x) => x.cls === b.cls && x.thisYear))) gates.set(b.id, await gateFor(env, link.school_id, b, now));
  for (const c of kids) {
    const mine = recs.filter((r) => r.student_id === c.studentId);
    const list = [];
    for (const k of want.get(c.studentId) || []) {
      for (const b of needed.filter((x) => x.cls === k.cls).sort((x, y) => x.subject.localeCompare(y.subject))) {
        const gate = k.thisYear ? gates.get(b.id) : null;
        const cnt = okCounts.get(b.id) || {};
        const topicN = (t) => (!gate || gate.open.has(t) ? cnt[t] || 0 : 0);
        const total = Object.keys(cnt).reduce((s, t) => s + topicN(t), 0); if (!total) continue;
        const done = mine.filter((r) => r.bank_id === b.id && r.sent_at);
        const byTopic = new Map();
        for (const r of done) for (const i of JSON.parse(r.items || '[]')) { if (!i.topic) continue; const t = byTopic.get(i.topic) || { got: 0, marks: 0 }; t.got += Number(i.got || 0); t.marks += Number(i.marks || 0); byTopic.set(i.topic, t); }
        const topics = JSON.parse(b.topics || '[]').map((t) => {
          const n = topicN(t.id); const m = byTopic.get(t.id);
          return { id: t.id, title: t.title, chapter: t.chapter || '', count: n, percent: m && m.marks ? Math.round((m.got * 100) / m.marks) : null, recent: Boolean(gate && gate.recent.has(t.id)) };
        }).filter((t) => t.count);
        const open = mine.find((r) => r.bank_id === b.id && !r.sent_at && now - Number(r.started_at) < RESUME_MS);
        list.push({ bankId: b.id, cls: b.cls, subject: b.subject, language: b.language, main: k.main, count: total, done: done.length,
          average: done.length ? Math.round(done.reduce((t, r) => t + (r.total ? (r.score * 100) / r.total : 0), 0) / done.length) : null,
          topics, upTo: Boolean(gate), open: open ? { id: open.id, topic: open.topic, kind: open.kind || 'quiz' } : null, test: !b.released_at, perTest: questionsOf(st), lengths: lengthsFor(st, b.cls) });
      }
    }
    out.set(c.studentId, { banks: list, records: mine.filter((r) => r.sent_at) });
  }
  return out;
}

/** "My progress" with practice: practice tests are counted apart from homework (never mixed into the homework average). */
export function mergePractice(progress, pr) {
  const recs = (pr && pr.records) || [];
  if (!recs.length) return progress;
  const work = recs.map((r) => ({ practiceId: r.id, subject: r.subject, kind: 'practice', practiceKind: r.kind || 'quiz', practice: true, title: KIND_NAMES[r.kind || 'quiz'] || 'Practice', at: Number(r.sent_at), percent: r.total ? Math.round((r.score * 100) / r.total) : 0, year: null }));
  const subjects = progress.subjects.map((x) => ({ ...x }));
  for (const w of work) {
    let S = subjects.find((x) => x.subject === w.subject);
    if (!S) { S = { subject: w.subject, average: null, practiceAverage: null, points: [], praise: [], practise: [] }; subjects.push(S); }
    S.points = [...S.points, { at: w.at, percent: w.percent, practice: true }].sort((a, b) => a.at - b.at);
  }
  for (const S of subjects) { const p = S.points.filter((x) => x.practice); S.practiceAverage = p.length ? Math.round(p.reduce((t, x) => t + x.percent, 0) / p.length) : S.practiceAverage; }
  const all = [...progress.work.filter((w) => !w.practice), ...work].sort((a, b) => b.at - a.at);
  const byKind = KINDS.map((k) => { const w = work.filter((x) => x.practiceKind === k); return { kind: k, name: KIND_NAMES[k], done: w.length, average: w.length ? Math.round(w.reduce((t, x) => t + x.percent, 0) / w.length) : null }; }).filter((x) => x.done);
  return { ...progress, practiceByKind: byKind, practiceDone: work.length, practiceAverage: Math.round(work.reduce((t, w) => t + w.percent, 0) / work.length), work: all,
    subjects: subjects.sort((a, b) => a.subject.localeCompare(b.subject)) };
}

// ------------------------------------------------------------------ family: start, send, open again
async function familyChild(request, env, ctx, k, studentId) {
  const link = await _k.guardedLink(request, env, ctx, _k.s(k, 20), 'family');
  const child = JSON.parse(link.children || '[]').find((c) => c.studentId === _k.s(studentId, 64));
  if (!child) throw new HttpError(404, 'NO_CHILD', 'Mtoto huyu hayupo kwenye kiungo hiki.', 'This child is not on this link.');
  const st = await _k.settingsOf(env.DB, link.school_id, link.round.replace(/-jaribio$/, ''));
  if (st.stopped) throw new HttpError(409, 'STOPPED', 'Kazi imesimamishwa na shule.', 'The school has paused the work for now.');
  return { link, child };
}
function publicPractice(row, picIds, ss) {
  const qs = JSON.parse(row.questions);
  const paper = { questions: qs };
  const pk = row.kind || 'quiz';
  return { id: row.id, bankId: row.bank_id, cls: row.cls, subject: row.subject, topic: row.topic, practice: true, kind: 'practice', practiceKind: pk, title: KIND_NAMES[pk],
    totalMarks: _k.totalOf(paper), minus: _k.needsMinus(row.cls, qs), scale: pk === 'exam' ? _k.scaleOf(row.cls, { scaleTo: true }, _k.totalOf(paper), ss && ss.formats) : null, questions: marker.publicQuestions(_k.withPictureIds(qs, picIds)) };
}
async function picIdsOf(db, schoolId, bankId) { return (await _k.pictureIdsFor(db, schoolId, [{ id: bankId }])).get(bankId) || new Map(); }

/** Picks the questions: never seen first (in an order fixed for this test), then the ones last answered wrong, then the rest (least recent first). */
export function pickQuestions(pool, history, count, seed) {
  const last = new Map();
  for (const r of history) for (const i of JSON.parse(r.items || '[]')) if (i.qid) last.set(i.qid, { right: Boolean(i.correct), at: Number(r.sent_at) });
  const mix = (x) => { let h = 2166136261; const t = seed + x.qid; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const fresh = pool.filter((r) => !last.has(r.qid)).sort((a, b) => mix(a) - mix(b));
  const wrong = pool.filter((r) => last.has(r.qid) && !last.get(r.qid).right).sort((a, b) => last.get(a.qid).at - last.get(b.qid).at);
  const right = pool.filter((r) => last.has(r.qid) && last.get(r.qid).right).sort((a, b) => last.get(a.qid).at - last.get(b.qid).at || mix(a) - mix(b));
  const turns = (list) => { const by = new Map(); for (const r of list) { if (!by.has(r.topic)) by.set(r.topic, []); by.get(r.topic).push(r); }
    const lanes = [...by.values()]; const out = []; for (let i = 0; out.length < list.length; i++) for (const l of lanes) if (l[i]) out.push(l[i]); return out; };
  return [...turns(fresh), ...turns(wrong), ...turns(right)].slice(0, count);
}

export async function startPractice(request, env, ctx, body) {
  const db = env.DB; const now = _k.nowOf(env);
  const { link, child } = await familyChild(request, env, ctx, body.k, body.studentId);
  const bankId = _k.s(body.bankId, 80);
  const kind = KINDS.includes(body.kind) ? body.kind : 'quiz';
  // Coverage: one topic, several topics, or the whole book ('mix').
  const chosen = [...new Set((Array.isArray(body.topics) ? body.topics : [body.topic || 'mix']).map((x) => _k.s(x, 8)))].sort();
  const topic = !chosen.length || chosen.includes('mix') ? 'mix' : chosen.join(',');
  if (!BANK_RE.test(bankId) || !chosen.every((x) => TOPIC_RE.test(x)) || chosen.length > 60) throw new HttpError(400, 'BAD_PRACTICE', 'Chagua somo na mada.', 'Choose a subject and a topic.');
  const bank = (await banksOf(db, link.school_id, link)).find((b) => b.id === bankId);
  const st = await settingsRow(db, link.school_id);
  const years = await _k.classByYear(db, link.school_id, [child]);
  const entry = bank && practiceClasses(years, child, now, st).find((x) => x.cls === bank.cls);
  if (!bank || !entry) throw new HttpError(404, 'NO_BANK', 'Mazoezi haya hayapo kwa mtoto huyu.', 'This practice is not open for this child.');
  const { results: hist } = await db.prepare('SELECT id, topic, kind, items, sent_at, started_at, questions, bank_id, cls, subject FROM kazi_practice WHERE school_id = ?1 AND student_id = ?2 AND bank_id = ?3 ORDER BY started_at')
    .bind(link.school_id, child.studentId, bank.id).all();
  // A test not sent yet (same subject and topic, started today) is given again: a double press or a second phone never makes two.
  const open = (hist || []).find((r) => !r.sent_at && r.topic === topic && (r.kind || 'quiz') === kind && now - Number(r.started_at) < RESUME_MS);
  if (open) return json({ ok: true, resumed: true, practice: publicPractice(open, await picIdsOf(db, link.school_id, bank.id), await schoolSettings(db, link.school_id)) }, 200, _k.PUBLIC_HEADERS);
  const gate = entry.thisYear ? await gateFor(env, link.school_id, bank, now) : null;
  // Only the topics this test can use are read.
  const need = topic === 'mix' ? (gate ? [...gate.open] : null) : chosen;
  const [rows, sigs] = await Promise.all([questionRows(db, link.school_id, [bank.id], need), openPaperSigs(db, link.school_id, now)]);
  if (gate && topic !== 'mix' && chosen.some((x) => !gate.open.has(x))) throw new HttpError(403, 'NOT_YET', 'Mada hii bado haijafundishwa.', 'This topic has not been taught yet.');
  const pool = usable(rows, bank, sigs).filter((r) => (topic === 'mix' || chosen.includes(r.topic)) && (!gate || gate.open.has(r.topic)));
  if (!pool.length) throw new HttpError(409, 'NO_QUESTIONS', 'Hakuna maswali ya mada hii sasa.', 'There are no questions for this topic now.');
  const want = lengthOf(st, kind, bank.cls);
  // Too few questions: say so and offer the longest paper possible (never a question twice in one paper).
  // (A page from before kinds sends no kind: it gets what there is, as before.)
  if (pool.length < want && body.accept !== true && body.kind) return json({ ok: true, tooFew: { kind, want, available: pool.length } }, 200, _k.PUBLIC_HEADERS);
  const titles = new Map(JSON.parse(bank.topics || '[]').map((t) => [t.id, t.title]));
  const id = (await sha256Hex(`practice|${link.school_id}|${child.studentId}|${bank.id}|${kind}|${topic}|${(hist || []).length}`)).slice(0, 24);
  const done = (hist || []).filter((r) => r.sent_at);
  let picked;
  if (gate && topic === 'mix' && gate.recent.size) {
    // Most questions from the recent topics, some from earlier ones for revision (the share is a setting).
    const recentPool = pool.filter((r) => gate.recent.has(r.topic)); const older = pool.filter((r) => !gate.recent.has(r.topic));
    const nRecent = Math.min(recentPool.length, Math.max(older.length ? 0 : want, Math.round((want * recentShareOf(st)) / 100)));
    const a = pickQuestions(recentPool, done, nRecent, id);
    const b = pickQuestions(older, done, want - a.length, id);
    const used = new Set([...a, ...b].map((r) => r.qid));
    picked = [...a, ...b, ...pickQuestions(pool.filter((r) => !used.has(r.qid)), done, want - a.length - b.length, id)];
  } else picked = pickQuestions(pool, done, want, id);
  // An exam reads like a paper: in the order of the book.
  if (kind === 'exam') picked = picked.slice().sort((a, b) => Number(a.n) - Number(b.n));
  const qs = picked.map((r, i) => ({ ...r.q, n: i + 1, qid: r.qid, topic: r.topic, section: titles.get(r.topic) || '' }));
  await db.prepare(`INSERT INTO kazi_practice (school_id, id, student_id, link_key, name, bank_id, cls, subject, topic, year, questions, started_at, kind)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) ON CONFLICT(school_id, id) DO NOTHING`)
    .bind(link.school_id, id, child.studentId, link.key, child.name, bank.id, bank.cls, bank.subject, topic, eatYear(now), JSON.stringify(qs), now, kind).run();
  const row = await db.prepare('SELECT * FROM kazi_practice WHERE school_id = ?1 AND id = ?2').bind(link.school_id, id).first();
  return json({ ok: true, practice: publicPractice(row, await picIdsOf(db, link.school_id, bank.id), await schoolSettings(db, link.school_id)) }, 200, _k.PUBLIC_HEADERS);
}

function practiceResult(row) {
  const qs = JSON.parse(row.questions);
  // Practice: the right answers and the notes show at once (it is not homework).
  return _k.resultView({ questions: qs }, { sent_at: row.sent_at, items: row.items, answers: row.answers, score: row.score, total: row.total }, true, row.cls);
}
async function ownPractice(db, link, child, id) {
  const row = await db.prepare('SELECT * FROM kazi_practice WHERE school_id = ?1 AND id = ?2 AND student_id = ?3').bind(link.school_id, _k.s(id, 40), child.studentId).first();
  if (!row) throw new HttpError(404, 'NO_PRACTICE', 'Zoezi hili halipo.', 'This practice test was not found.');
  return row;
}

export async function sendPractice(request, env, ctx, body) {
  const db = env.DB; const now = _k.nowOf(env);
  const { link, child } = await familyChild(request, env, ctx, body.k, body.studentId);
  const row = await ownPractice(db, link, child, body.practiceId);
  if (row.sent_at) return json({ ok: true, already: true, result: practiceResult(row) }, 200, _k.PUBLIC_HEADERS);
  const paper = { questions: JSON.parse(row.questions) };
  const answers = _k.cleanAnswers(paper, body.answers);
  const r = _k.scoreOf(paper, answers, {});
  const byN = new Map(paper.questions.map((q) => [q.n, q]));
  const items = r.items.map((i) => ({ ...i, qid: byN.get(i.n).qid, topic: byN.get(i.n).topic }));
  // Written once: a second press (or a second phone) finds sent_at set.
  await db.prepare('UPDATE kazi_practice SET answers = ?3, items = ?4, score = ?5, total = ?6, sent_at = ?7, link_key = ?8 WHERE school_id = ?1 AND id = ?2 AND sent_at IS NULL')
    .bind(link.school_id, row.id, JSON.stringify(answers), JSON.stringify(items), r.score, r.total, now, link.key).run();
  const after = await db.prepare('SELECT * FROM kazi_practice WHERE school_id = ?1 AND id = ?2').bind(link.school_id, row.id).first();
  return json({ ok: true, already: Number(after.sent_at) !== now, result: practiceResult(after) }, 200, _k.PUBLIC_HEADERS);
}

export async function getPractice(request, env, ctx) {
  const q = new URL(request.url).searchParams;
  const db = env.DB;
  const { link, child } = await familyChild(request, env, ctx, q.get('k'), q.get('s'));
  const row = await ownPractice(db, link, child, q.get('id'));
  return json({ ok: true, practice: publicPractice(row, await picIdsOf(db, link.school_id, row.bank_id), await schoolSettings(db, link.school_id)), result: row.sent_at ? practiceResult(row) : null }, 200, _k.PUBLIC_HEADERS);
}

/** A picture of a bank: for a family whose child may practise that bank, or the teacher (and office) checking it. */
export async function bankPictureAllowed(env, link, paperId, now) {
  if (!BANK_RE.test(String(paperId || ''))) return false;
  const db = env.DB;
  if (link.kind === 'family') {
    const bank = (await banksOf(db, link.school_id, link, true)).find((b) => b.id === paperId);
    if (!bank) return false;
    const kids = JSON.parse(link.children || '[]');
    const years = await _k.classByYear(db, link.school_id, kids);
    const st = await settingsRow(db, link.school_id);
    return kids.some((c) => practiceClasses(years, c, now, st).some((x) => x.cls === bank.cls));
  }
  if (link.round !== BANK_ROUND) return false;
  return (await teacherBanks(db, link)).some((b) => b.id === paperId);
}

// ------------------------------------------------------------------ teacher: check and approve a bank (the same page as papers)
async function teacherBanks(db, link) {
  const { results } = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1').bind(link.school_id).all();
  return (results || []).filter((b) => (_k.STAFF_KINDS.includes(link.kind) ? true : JSON.parse(b.teacher_ids || '[]').some((t) => t.id === link.owner)))
    .sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
}
async function cachedWeeks(db, schoolId, year) {
  const row = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, `weeks-${year}`).first().catch(() => null);
  return row ? JSON.parse(row.settings) : [];
}
export async function bankTeacherView(env, link, now) {
  const db = env.DB;
  const banks = await teacherBanks(db, link);
  const year = eatYear(now); const weeks = await cachedWeeks(db, link.school_id, year);
  const schemes = new Map();
  for (const b of banks) {
    const sc = await schemeOf(env, link.school_id, year, b, weeks, await bankCounts(db, link.school_id, b.id));
    schemes.set(b.id, schemeView(sc, weeks, new Map(JSON.parse(b.topics || '[]').map((t) => [t.id, t.title])), dayOf(now)));
  }
  const ids = banks.map((b) => b.id);
  const diffs = new Map();
  if (ids.length) { const { results } = await db.prepare('SELECT round, settings FROM kazi_rounds WHERE school_id = ?1 AND round IN (SELECT \'topicdiff-\' || value FROM json_each(?2))').bind(link.school_id, JSON.stringify(ids)).all().catch(() => ({ results: [] })); for (const r of results || []) { try { diffs.set(r.round.slice(10), JSON.parse(r.settings)); } catch (_) {} } }
  const [pics, qrows, stats] = await Promise.all([
    _k.pictureIdsFor(db, link.school_id, banks),
    ids.length ? db.prepare('SELECT bank_id, qid, n, topic, q, removed, pending FROM kazi_bank_questions WHERE school_id = ?1 AND gone = 0 AND bank_id IN (SELECT value FROM json_each(?2)) ORDER BY n').bind(link.school_id, JSON.stringify(ids)).all().then((r) => r.results || []) : [],
    ids.length ? db.prepare('SELECT bank_id, COUNT(*) AS started, SUM(sent_at IS NOT NULL) AS finished, AVG(CASE WHEN sent_at IS NOT NULL AND total > 0 THEN score * 100.0 / total END) AS avg FROM kazi_practice WHERE school_id = ?1 AND bank_id IN (SELECT value FROM json_each(?2)) GROUP BY bank_id').bind(link.school_id, JSON.stringify(ids)).all().then((r) => r.results || []) : [],
  ]);
  return {
    ok: true, bank: true, school: _k.schoolSms(link.school_id), schoolId: link.school_id, letterhead: _k.letterhead(link.school_id), mode: link.kind, expiresAt: Number(link.expires_at),
    teacher: link.name || '', test: Boolean(Number(link.is_test)), settings: {},
    papers: banks.map((b) => {
      const titles = new Map(JSON.parse(b.topics || '[]').map((t) => [t.id, t.title]));
      const picIds = pics.get(b.id) || new Map();
      const qs = qrows.filter((r) => r.bank_id === b.id).map((r) => ({ ...JSON.parse(r.q), n: Number(r.n), qid: r.qid, section: titles.get(r.topic) || '', removed: Number(r.removed) === 1, isNew: Number(r.pending) === 1 }));
      const s = stats.find((x) => x.bank_id === b.id) || {};
      return {
        id: b.id, bank: true, cls: b.cls, subject: b.subject, title: 'Practice questions', scheme: schemes.get(b.id), topicsChanged: diffs.get(b.id) || null, canScheme: link.kind === 'teacher', language: b.language, status: b.status, book: b.book || '',
        returnReason: b.return_reason || null, decidedAt: b.decided_at, newCount: qs.filter((q) => q.isNew).length, archived: Number(b.archived) === 1, totalMarks: qs.filter((q) => !q.removed).reduce((t, q) => t + Number(q.marks || 0), 0), parentNote: null,
        asAcademic: JSON.parse(b.teacher_ids || '[]').some((t) => t.academic && t.id === link.owner),
        checkers: _k.STAFF_KINDS.includes(link.kind) ? JSON.parse(b.teacher_ids || '[]').map((t) => t.name + (t.academic ? ' (academic)' : '')) : undefined,
        questions: _k.withPictureIds(qs, picIds).map((q) => ({ n: q.n, section: q.section, text: q.text, passage: q.passage || null, figure: q.figure || null, marks: q.marks,
          input: q.input, scheme: q.scheme, learn: q.learn || '', source: q.source, removed: q.removed, isNew: q.isNew || undefined })),
        scale: null, minus: _k.needsMinus(b.cls, qs.filter((q) => !q.removed)),
        results: { started: Number(s.started || 0), finished: Number(s.finished || 0), average: s.avg == null ? null : Math.round(Number(s.avg)), hardest: [], children: [], waiting: [] },
      };
    }),
  };
}
async function ownBank(db, link, bankId) {
  const b = (await teacherBanks(db, link)).find((x) => x.id === _k.s(bankId, 80));
  if (!b) throw new HttpError(404, 'NO_PAPER', 'Maswali haya si yako.', 'This question bank is not one of yours.');
  return b;
}
export async function editBank(env, link, body, now) {
  const db = env.DB;
  const b = await ownBank(db, link, body.paperId);
  const row = await db.prepare('SELECT * FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND n = ?3 AND gone = 0').bind(link.school_id, b.id, Number(body.n)).first();
  if (!row) throw new HttpError(404, 'NO_QUESTION', 'Swali halipo.', 'Question not found.');
  const q = JSON.parse(row.q);
  if (Number(row.removed)) q.removed = true;
  applyEdit(q, body);
  const removed = q.removed ? 1 : 0; delete q.removed;
  const notRemoved = (await countRows(db, link.school_id, [b.id])).filter((c) => !c.removed).reduce((t, c) => t + c.n, 0);
  const left = { n: notRemoved - (Number(row.removed) ? 0 : 1) };
  if (removed && !Number(left.n)) throw new HttpError(400, 'EMPTY_PAPER', 'Maswali hayawezi kubaki sifuri.', 'A bank cannot be left with no questions.');
  const wasJrem = (() => { try { return JSON.parse(row.q).removed ? 1 : 0; } catch (_) { return 0; } })();
  await db.batch([
    db.prepare('UPDATE kazi_bank_questions SET q = ?4, removed = ?5, edited_at = ?6 WHERE school_id = ?1 AND bank_id = ?2 AND qid = ?3').bind(link.school_id, b.id, row.qid, JSON.stringify(q), removed, now),
    ...await moveStmts(db, link.school_id, b.id, { topic: row.topic, removed: Number(row.removed) ? 1 : 0, pending: Number(row.pending) ? 1 : 0, jrem: wasJrem }, { topic: row.topic, removed, pending: Number(row.pending) ? 1 : 0, jrem: 0 }),
  ]);
  await db.prepare('UPDATE kazi_banks SET updated_at = ?3 WHERE school_id = ?1 AND id = ?2').bind(link.school_id, b.id, now).run();
  await remarkPractice(db, link.school_id, b.id, row.qid, q);
  return bankTeacherView(env, link, now);
}
/** A teacher corrected a question: every practice test that had it is marked again with the corrected answer. */
async function remarkPractice(db, schoolId, bankId, qid, q) {
  const { results } = await db.prepare("SELECT * FROM kazi_practice WHERE school_id = ?1 AND bank_id = ?2 AND questions LIKE ?3").bind(schoolId, bankId, `%"qid":"${qid}"%`).all();
  const stmts = [];
  for (const r of results || []) {
    const qs = JSON.parse(r.questions).map((x) => (x.qid === qid ? { ...q, n: x.n, qid, topic: x.topic, section: x.section } : x));
    if (!r.sent_at) { stmts.push(db.prepare('UPDATE kazi_practice SET questions = ?3 WHERE school_id = ?1 AND id = ?2 AND sent_at IS NULL').bind(schoolId, r.id, JSON.stringify(qs))); continue; }
    const paper = { questions: qs }; const res = _k.scoreOf(paper, JSON.parse(r.answers || '{}'), {});
    const byN = new Map(qs.map((x) => [x.n, x]));
    const items = res.items.map((i) => ({ ...i, qid: byN.get(i.n).qid, topic: byN.get(i.n).topic }));
    stmts.push(db.prepare('UPDATE kazi_practice SET questions = ?3, items = ?4, score = ?5, total = ?6 WHERE school_id = ?1 AND id = ?2').bind(schoolId, r.id, JSON.stringify(qs), JSON.stringify(items), res.score, res.total));
  }
  if (stmts.length) await db.batch(stmts);
}
export async function decideBank(env, link, body, now) {
  const db = env.DB;
  const b = await ownBank(db, link, body.paperId);
  const decision = _k.s(body.decision, 10);
  if (decision === 'approve') {
    // Approved = ready: the class's children can practise from it at once (no SMS to parents).
    if (b.status !== 'approved') await db.prepare(`UPDATE kazi_banks SET status = 'approved', decided_by = ?3, decided_at = ?4, return_reason = NULL, updated_at = ?4,
      released_at = COALESCE(released_at, ?4), released_by = COALESCE(released_by, ?3) WHERE school_id = ?1 AND id = ?2`).bind(link.school_id, b.id, `teacher:${link.owner}`, now).run();
    await db.batch([db.prepare('UPDATE kazi_bank_questions SET pending = 0 WHERE school_id = ?1 AND bank_id = ?2 AND pending = 1').bind(link.school_id, b.id), ...recountStmts(db, link.school_id, b.id)]);
  } else if (decision === 'return') {
    const reason = _k.s(body.reason, 500);
    if (reason.length < 3) throw new HttpError(400, 'NO_REASON', 'Andika sababu ya kurudisha.', 'Please write the reason.');
    await db.prepare(`UPDATE kazi_banks SET status = 'returned', return_reason = ?3, decided_by = ?4, decided_at = ?5, updated_at = ?5 WHERE school_id = ?1 AND id = ?2`)
      .bind(link.school_id, b.id, reason, `teacher:${link.owner}`, now).run();
  } else throw new HttpError(400, 'BAD_DECISION', 'Chagua Idhinisha au Rudisha.', 'Choose Approve or Return.');
  return bankTeacherView(env, link, now);
}

/** The teacher confirms the scheme, moves a topic, or says "we are still on this topic". Only the bank's own teacher (not the office). */
export async function schemeTeacher(request, env, ctx, body) {
  const link = await _k.guardedLink(request, env, ctx, _k.s(body.k, 20), ['teacher']);
  if (link.round !== BANK_ROUND) throw new HttpError(404, 'NO_PAPER', 'Hakuna mpango hapa.', 'No scheme on this link.');
  const now = _k.nowOf(env);
  const b = await ownBank(env.DB, link, body.paperId);
  await schemeAction(env, link, b, body, await cachedWeeks(env.DB, link.school_id, eatYear(now)), now);
  return json(await bankTeacherView(env, link, now), 200, _k.PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ staff card
export function bankTeacherText(schoolId, name, key, reminder) {
  const link = `${_k.SITE}/kazi/t/?k=${key}`;
  const school = _k.schoolSms(schoolId);
  const lead = reminder ? 'Kumbusho: ' : '';
  const tries = [
    `${school}: ${lead}Mwalimu ${name}, kagua maswali ya mazoezi ya watoto (kutoka kitabu chako) na majibu yake, kisha uidhinishe: ${link}`,
    `${school}: ${lead}Mwalimu ${name}, kagua maswali ya mazoezi na majibu, kisha uidhinishe: ${link}`,
    `${school}: ${lead}Mwalimu, kagua maswali ya mazoezi na majibu, kisha uidhinishe: ${link}`,
  ];
  return tries.find(_k.onePart) || tries[tries.length - 1];
}
/** Teachers of each bank: this year's teachers of the class and subject; if this year has none yet, last year's; then the academic teacher(s). */
export async function refreshBankTeachers(env, fb, schoolId, banks, now) {
  if (!banks.length || !fb) return;
  const y = eatYear(now);
  const [cur, prev] = await Promise.all([_k.teacherMap(fb, schoolId, y), _k.teacherMap(fb, schoolId, y - 1)]);
  const stmts = banks.map((b) => {
    const k = `${b.cls}|${b.subject_key}`;
    const own = (cur.get(k) || []).length ? cur.get(k) : (prev.get(k) || []);
    const acad = (cur.academic || []).length ? cur.academic : (prev.academic || []);
    const t = own.length ? own : acad.map((x) => ({ ...x, academic: true }));
    b.teacher_ids = JSON.stringify(t);
    return env.DB.prepare('UPDATE kazi_banks SET teacher_ids = ?3 WHERE school_id = ?1 AND id = ?2').bind(schoolId, b.id, b.teacher_ids);
  });
  await env.DB.batch(stmts);
}
async function allBanks(db, schoolId) {
  const { results } = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1').bind(schoolId).all();
  return (results || []).sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
}
const bankReleasable = (b) => b.status === 'approved' || (b.status !== 'returned' && (Number(b.no_answer) === 1 || JSON.parse(b.teacher_ids || '[]').length === 0));

const TEACHERS_READ = new Map();
export async function banksAdmin(env, staff, url, fb) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const banks = await allBanks(db, schoolId);
  // Teachers are read again from Firebase at most every 5 minutes for this list (sending always reads them again).
  if (!(TEACHERS_READ.get(schoolId) > now - 5 * 60 * 1000)) { await refreshBankTeachers(env, fb, schoolId, banks, now).catch(() => null); TEACHERS_READ.set(schoolId, now); }
  const st = fb ? await refreshOpening(env, fb, schoolId, now, false) : await settingsRow(db, schoolId);
  const [counts, prac, sigs, outbox] = await Promise.all([
    countRows(db, schoolId, banks.map((b) => b.id)).then((rows) => rows.map((r) => ({ ...r, pending: r.pending ? r.n : 0 }))),
    db.prepare('SELECT bank_id, COUNT(*) AS started, SUM(sent_at IS NOT NULL) AS finished, COUNT(DISTINCT student_id) AS children, AVG(CASE WHEN sent_at IS NOT NULL AND total > 0 THEN score * 100.0 / total END) AS avg FROM kazi_practice WHERE school_id = ?1 GROUP BY bank_id').bind(schoolId).all().then((r) => r.results || []),
    openPaperSigs(db, schoolId, now),
    db.prepare('SELECT status, COUNT(*) AS n FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 GROUP BY status').bind(schoolId, BANK_ROUND).all().then((r) => r.results || []),
  ]);
  // Only the banks whose class and subject have homework open now are read question by question (to count what is hidden);
  // every other count comes from the grouped count above. 40 books and 50,000 questions stay fast.
  const hit = banks.filter((b) => blockedBy(b, sigs).length).map((b) => b.id);
  const hiddenN = new Map();
  for (const b of banks) if (hit.includes(b.id)) hiddenN.set(b.id, Object.values(await hiddenOf(db, schoolId, b.id, blockedBy(b, sigs), sigOf, sameQuestion)).reduce((t, n) => t + n, 0));
  const topicCounts = new Map();
  for (const c of counts) if (!Number(c.removed)) { const m = topicCounts.get(c.bank_id) || {}; m[c.topic] = (m[c.topic] || 0) + Number(c.n); topicCounts.set(c.bank_id, m); }
  const yr = eatYear(now); const weeks = fb ? await calendarWeeks(env, fb, schoolId, yr, now) : await cachedWeeks(db, schoolId, yr);
  const schemes = new Map();
  for (const b of banks) { const sc = await schemeOf(env, schoolId, yr, b, weeks, topicCounts.get(b.id) || {}); const v = schemeView(sc, weeks, new Map(), dayOf(now)); schemes.set(b.id, { status: v.status, by: v.confirmedBy, clashes: v.clashes, now: (v.weeks.find((w) => w.now) || {}).title || null }); }
  const teachersReady = new Map();
  for (const b of banks) if (b.status === 'draft' && !isTestBank(b.id)) for (const t of JSON.parse(b.teacher_ids || '[]')) if (t.phone) teachersReady.set(t.id, t);
  const y = eatYear(now);
  return {
    ok: true, now, night: _k.isNight(now, (await schoolSettings(db, schoolId)).night), settings: { questions: questionsOf(st), recentShare: recentShareOf(st), lengths: { test: lengthOf(st, 'test'), cat: lengthOf(st, 'cat') }, exam: Object.fromEntries(['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'].map((c) => [c, lengthOf(st, 'exam', c)])), autoBooks: Boolean(st.autoBooks), opening: (st.openings[y] && st.openings[y].day) || null, year: y },
    teachersToSendNow: teachersReady.size, outbox: outbox.map((r) => ({ status: r.status, n: Number(r.n) })),
    example: bankTeacherText(schoolId, 'Rehema', 'XXXXXXXXXXXXXX', false),
    banks: banks.map((b) => {
      const mine = counts.filter((c) => c.bank_id === b.id);
      const inHw = hiddenN.get(b.id) || 0;
      const p = prac.find((x) => x.bank_id === b.id) || {};
      const teachers = JSON.parse(b.teacher_ids || '[]');
      return { id: b.id, cls: b.cls, subject: b.subject, status: b.status, scheme: schemes.get(b.id), archived: Number(b.archived) === 1, newQuestions: mine.reduce((t, c) => t + Number(c.pending || 0), 0), topics: JSON.parse(b.topics || '[]').length,
        questions: mine.filter((c) => !Number(c.removed)).reduce((t, c) => t + Number(c.n), 0), removed: mine.filter((c) => Number(c.removed)).reduce((t, c) => t + Number(c.n), 0),
        // Questions hidden now because they are in homework that is still open (they come back when it closes).
        inHomework: inHw,
        teachers: teachers.map((t) => ({ name: t.name, phone: _k.maskPhone(t.phone) })), byAcademic: teachers.some((t) => t.academic), noTeacher: !teachers.length,
        teacherSmsAt: b.teacher_sms_at, reminderAt: b.reminder_at, noAnswer: Number(b.no_answer) === 1, decidedAt: b.decided_at, returnReason: b.return_reason || null,
        released: Boolean(b.released_at), releasedBy: b.released_by || null, releasable: bankReleasable(b) && !b.released_at,
        started: Number(p.started || 0), finished: Number(p.finished || 0), children: Number(p.children || 0), average: p.avg == null ? null : Math.round(Number(p.avg)) };
    }),
  };
}

export async function banksSend(env, staff, body, fb) {
  _k.assertAdmin(staff);
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  return sendBanksFor(env, staff.schoolId, fb, _k.nowOf(env));
}
/** Every bank waiting for its teacher: one SMS per teacher for all of them (the director's press, or the switch "Vitabu vipya vijiendeshe"). */
async function sendBanksFor(env, schoolId, fb, now) {
  const db = env.DB;
  const banks = (await allBanks(db, schoolId)).filter((b) => !Number(b.archived) && !isTestBank(b.id));
  await refreshBankTeachers(env, fb, schoolId, banks, now).catch(() => null);
  const ready = banks.filter((b) => b.status === 'draft');
  const teachers = new Map();
  for (const b of ready) for (const t of JSON.parse(b.teacher_ids || '[]')) if (t.phone) teachers.set(t.id, t);
  let queued = 0;
  for (const t of teachers.values()) {
    // One link per teacher for every bank (round 'bank'); the SMS of a link is never sent twice.
    const link = await _k.upsertLink(db, { schoolId, round: BANK_ROUND, kind: 'teacher', ref: t.id, owner: t.id, name: t.name, phone: t.phone, expiresAt: now + 120 * _k.DAY, now });
    const had = await db.prepare('SELECT sms_at FROM kazi_links WHERE key = ?1').bind(link.key).first();
    await db.prepare('UPDATE kazi_links SET expires_at = MAX(expires_at, ?2) WHERE key = ?1').bind(link.key, now + 120 * _k.DAY).run();
    // A teacher told before (an earlier bank) gets one more SMS only for new banks: the queue id is the teacher and the bank list.
    // A bank sent again (new questions from a changed book) counts as new: its time of change is in the id.
    const mineNow = ready.filter((b) => JSON.parse(b.teacher_ids || '[]').some((x) => x.id === t.id)).map((b) => `${b.id}@${b.updated_at}`).sort();
    const qid = (await sha256Hex(`bank|${schoolId}|${link.key}|${mineNow.join(',')}`)).slice(0, 40);
    const r = await db.prepare(`INSERT INTO kazi_outbox (id, school_id, round, kind, link_key, msisdn, text, status, created_at) VALUES (?1, ?2, ?3, 'teacher', ?4, ?5, ?6, 'pending', ?7) ON CONFLICT(id) DO NOTHING`)
      .bind(qid, schoolId, BANK_ROUND, link.key, t.phone, bankTeacherText(schoolId, t.name || 'Mwalimu', link.key, false), now).run();
    if (r.meta && r.meta.changes) queued++;
    if (!had || !had.sms_at) await db.prepare('UPDATE kazi_links SET sms_at = ?2 WHERE key = ?1').bind(link.key, now).run();
  }
  const ids = ready.filter((b) => JSON.parse(b.teacher_ids || '[]').some((t) => t.phone)).map((b) => b.id);
  if (ids.length) await db.prepare(`UPDATE kazi_banks SET status = 'waiting', teacher_sms_at = ?3, updated_at = ?3 WHERE school_id = ?1 AND status = 'draft' AND id IN (SELECT value FROM json_each(?2))`).bind(schoolId, JSON.stringify(ids), now).run();
  return { ok: true, queued, banks: ids.length };
}

export async function banksOpen(env, staff, body) {
  _k.assertAdmin(staff);
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const b = (await allBanks(db, schoolId)).find((x) => x.id === _k.s(body.bankId, 80));
  if (!b) throw new HttpError(404, 'NO_BANK', 'Maswali hayo hayapo.', 'Bank not found.');
  if (isTestBank(b.id) && body.open !== false) throw new HttpError(409, 'TEST_BANK', 'Haya ni maswali ya majaribio: hayafunguliwi kwa watoto.', 'A test bank never opens to children.');
  if (body.open === false) {
    await db.prepare('UPDATE kazi_banks SET released_at = NULL, released_by = NULL, updated_at = ?3 WHERE school_id = ?1 AND id = ?2').bind(schoolId, b.id, now).run();
    return { ok: true, open: false };
  }
  // Without the teacher's approval only when the teacher did not answer the second SMS, or the class and subject has no teacher.
  if (!bankReleasable(b)) throw new HttpError(409, 'NOT_READY', 'Mwalimu bado hajaidhinisha. Subiri jibu lake au SMS ya pili.', 'The teacher has not approved it yet.');
  await db.prepare('UPDATE kazi_banks SET released_at = COALESCE(released_at, ?3), released_by = COALESCE(released_by, ?4), updated_at = ?3 WHERE school_id = ?1 AND id = ?2').bind(schoolId, b.id, now, String(staff.email || '')).run();
  return { ok: true, open: true };
}

export async function banksSettings(env, staff, body) {
  _k.assertAdmin(staff);
  const db = env.DB; const now = _k.nowOf(env);
  const st = await settingsRow(db, staff.schoolId);
  const n = Math.round(Number(body.questions));
  if (!Number.isFinite(n) || n < 3 || n > 30) throw new HttpError(400, 'BAD_NUMBER', 'Maswali yawe kati ya 3 na 30.', 'Questions must be between 3 and 30.');
  st.questions = n;
  // Lengths of a test and a CAT, an exam per class, and the switch "Vitabu vipya vijiendeshe" (starts OFF).
  for (const k of ['test', 'cat']) if (body.lengths && body.lengths[k] != null) {
    const v = Math.round(Number(body.lengths[k])); if (!Number.isFinite(v) || v < 3 || v > 60) throw new HttpError(400, 'BAD_NUMBER', 'Urefu uwe kati ya 3 na 60.', 'Length must be 3 to 60.');
    st.lengths = { ...(st.lengths || {}), [k]: v };
  }
  if (body.exam && typeof body.exam === 'object') for (const [c, v0] of Object.entries(body.exam)) {
    const cls = _k.canonClass(c); const v = Math.round(Number(v0));
    if (!cls || !Number.isFinite(v) || v < 5 || v > 60) throw new HttpError(400, 'BAD_NUMBER', 'Mtihani uwe na maswali 5 hadi 60.', 'An exam has 5 to 60 questions.');
    st.exam = { ...(st.exam || {}), [cls]: v };
  }
  if (typeof body.autoBooks === 'boolean') st.autoBooks = body.autoBooks;
  if (body.recentShare != null) { const v = Math.round(Number(body.recentShare)); if (!Number.isFinite(v) || v < 0 || v > 100) throw new HttpError(400, 'BAD_NUMBER', 'Asilimia iwe 0 hadi 100.', 'Share must be 0 to 100.'); st.recentShare = v; }
  await saveSettingsRow(db, staff.schoolId, st, String(staff.email || ''), now);
  return { ok: true, settings: { questions: n, lengths: { test: lengthOf(st, 'test'), cat: lengthOf(st, 'cat') }, autoBooks: Boolean(st.autoBooks) } };
}

// ------------------------------------------------------------------ cron: second SMS and "no answer" for banks; the opening day from the calendar
export async function runBanks(env, now) {
  const db = env.DB; const out = { reminders: 0, noAnswer: 0 };
  let rows;
  try { rows = (await db.prepare("SELECT * FROM kazi_banks WHERE status = 'waiting' AND teacher_sms_at IS NOT NULL").all()).results || []; } catch (_) { return out; }
  for (const b of rows) {
    const st = await _k.settingsOf(db, b.school_id, BANK_ROUND);
    if (st.stopped) continue;
    const wait = Number(st.reminderHours || 2) * _k.HOUR;
    if (!b.reminder_at && now - Number(b.teacher_sms_at) >= wait && !_k.isNight(now, (await schoolSettings(db, b.school_id)).night)) {
      for (const t of JSON.parse(b.teacher_ids || '[]')) {
        if (!t.phone) continue;
        const link = await db.prepare("SELECT key FROM kazi_links WHERE school_id = ?1 AND round = ?2 AND kind = 'teacher' AND owner = ?3").bind(b.school_id, BANK_ROUND, t.id).first();
        if (!link) continue;
        const day = eatDay(now);
        const id = (await sha256Hex(`kazi-rem|${b.school_id}|${BANK_ROUND}|${link.key}|${day}`)).slice(0, 40);
        await db.prepare(`INSERT INTO kazi_outbox (id, school_id, round, kind, link_key, msisdn, text, status, created_at) VALUES (?1, ?2, ?3, 'reminder', ?4, ?5, ?6, 'pending', ?7) ON CONFLICT(id) DO NOTHING`)
          .bind(id, b.school_id, BANK_ROUND, link.key, t.phone, bankTeacherText(b.school_id, t.name || 'Mwalimu', link.key, true), now).run();
      }
      await db.prepare('UPDATE kazi_banks SET reminder_at = ?3 WHERE school_id = ?1 AND id = ?2').bind(b.school_id, b.id, now).run();
      out.reminders++;
    } else if (b.reminder_at && !Number(b.no_answer) && now - Number(b.reminder_at) >= wait) {
      // No answer after the second SMS: the office may open it (never by itself).
      await db.prepare('UPDATE kazi_banks SET no_answer = 1 WHERE school_id = ?1 AND id = ?2').bind(b.school_id, b.id).run();
      out.noAnswer++;
    }
  }
  // The opening day of this year, read from the School Calendar now and then (only schools that have banks).
  let schools = [];
  try {
    schools = ((await db.prepare('SELECT DISTINCT school_id FROM kazi_banks').all()).results || []).map((r) => r.school_id);
    if (schools.length && env.FIREBASE_SERVICE_ACCOUNT) {
      const fb = createFirebaseReader(env);
      for (const sid of schools) { await refreshOpening(env, fb, sid, now, false); await calendarWeeks(env, fb, sid, eatYear(now), now); }
    }
  } catch (_) { /* next time */ }
  // "Vitabu vipya vijiendeshe" ON (a school's own switch, OFF unless the director turned it on):
  // a finished bank goes to its teacher by itself (one SMS for all, never at night), and opens when the teacher approves
  // (that is at once) or did not answer the second SMS. A returned bank never opens.
  for (const sid of schools) {
    try {
      const st = await settingsRow(db, sid);
      if (!st.autoBooks) continue;
      const bst = await _k.settingsOf(db, sid, BANK_ROUND);
      if (bst.stopped) continue;
      if (!_k.isNight(now, (await schoolSettings(db, sid)).night)) {
        const waiting = await db.prepare("SELECT COUNT(*) AS n FROM kazi_banks WHERE school_id = ?1 AND status = 'draft' AND archived = 0 AND id NOT LIKE 'bank-test-%'").bind(sid).first();
        // At most once an hour (a bank with no teacher stays for the director).
        if (Number(waiting.n) && now - Number(st.autoTried || 0) >= _k.HOUR) {
          st.autoTried = now; await saveSettingsRow(db, sid, st, 'auto:books', now); const r = await sendBanksFor(env, sid, env.FIREBASE_SERVICE_ACCOUNT ? createFirebaseReader(env) : null, now); out.autoSent = (out.autoSent || 0) + r.banks; }
      }
      const r = await db.prepare("UPDATE kazi_banks SET released_at = ?2, released_by = 'auto:no_answer', updated_at = ?2 WHERE school_id = ?1 AND status = 'waiting' AND no_answer = 1 AND released_at IS NULL AND archived = 0 AND id NOT LIKE 'bank-test-%'").bind(sid, now).run();
      out.autoOpened = (out.autoOpened || 0) + Number((r.meta && r.meta.changes) || 0);
    } catch (_) { /* next time */ }
  }
  return out;
}
