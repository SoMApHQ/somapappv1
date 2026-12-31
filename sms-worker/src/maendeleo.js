// Maendeleo ya watoto (Part A5): follow-up, so that the school helps the child. For the school only:
// parents and children see only their own work, never a list or a position.
//
//  Staff (school admin or HQ), the "Maendeleo ya watoto" card in Mawasiliano:
//   GET  /kazi/maendeleo                        active this week by class; Wanaojituma, Wanaohitaji msaada, Hawajafungua
//   GET  /kazi/maendeleo/child?s=<studentId>    one child: class, teachers, every homework and practice with marks and weak topics
//   POST /kazi/maendeleo/settings               { busyMin, busyDays, lowPct, dropPct }  the limits
//  Teacher (the one link each teacher already has, kazi/t/?k=):
//   the view carries "pupils": the teacher's own classes, each child's homework, practice and average by subject,
//   the weakest topics of the class; POST /kazi/t/pupil { k, studentId } opens one child's history (own pupils only).
// A child with only one piece of work is not judged yet: "bado mapema".
// Homework and practice marks never go to report forms, averages or rankings: this list is a follow-up list only.
import { _k } from './kazi.js';
import { HttpError, json } from './http.js';
import { isTestBank } from './practice.js';

const ROUND = 'maendeleo';
const DAY = 24 * 3600 * 1000;
export const DEFAULTS = { busyMin: 3, busyDays: 14, lowPct: 50, dropPct: 15 };
const eatYear = (ms) => new Date(ms + 3 * 3600 * 1000).getUTCFullYear();
const pct = (score, total) => (Number(total) > 0 ? Math.round((Number(score) * 100) / Number(total)) : null);
const avg = (xs) => (xs.length ? Math.round(xs.reduce((t, x) => t + x, 0) / xs.length) : null);
const clampN = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
/** A topic's name from a section heading ("SECTION A: Fractions" -> "Fractions"). */
const topicName = (s) => String(s || '').replace(/^\s*(section|unit|part)\s+[\w\d]+\s*[:.-]\s*/i, '').trim();

export async function limitsOf(db, schoolId) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, ROUND).first().catch(() => null);
  let v = {}; try { v = r ? JSON.parse(r.settings) : {}; } catch (_) { v = {}; }
  return {
    busyMin: clampN(v.busyMin, 2, 50, DEFAULTS.busyMin), busyDays: clampN(v.busyDays, 3, 60, DEFAULTS.busyDays),
    lowPct: clampN(v.lowPct, 10, 90, DEFAULTS.lowPct), dropPct: clampN(v.dropPct, 5, 60, DEFAULTS.dropPct),
  };
}

/** Every child of the school with a real family link (not a test link, not ended), with the class of this year. */
async function childrenOf(db, schoolId, now) {
  const { results } = await db.prepare("SELECT key, children, views, last_view_at FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 AND ended_at IS NULL")
    .bind(schoolId).all();
  const kids = new Map();
  for (const l of results || []) {
    let list = []; try { list = JSON.parse(l.children || '[]'); } catch (_) { list = []; }
    for (const c of list) {
      if (!c || !c.studentId) continue;
      const k = kids.get(c.studentId) || { studentId: c.studentId, name: c.name || '', cls: c.cls || '', views: 0, lastView: 0 };
      k.views += Number(l.views || 0); k.lastView = Math.max(k.lastView, Number(l.last_view_at || 0));
      kids.set(c.studentId, k);
    }
  }
  const list = [...kids.values()];
  const years = await _k.classByYear(db, schoolId, list);
  const y = eatYear(now);
  for (const c of list) {
    const cur = _k.classIn(years, c, y);
    c.cls = cur || _k.classIn(years, c, y - 1) || _k.canonClass(c.cls) || c.cls;
    c.clsYear = cur ? y : y - 1;
  }
  return { list, years };
}

/** All finished work of these children: homework attempts and practice tests, with the topics they got wrong. */
async function workOf(db, schoolId, ids) {
  if (!ids.length) return [];
  const idj = JSON.stringify(ids);
  const [atts, papers, prac] = await Promise.all([
    db.prepare(`SELECT paper_id, student_id, kind, round, subject, cls, year, items, score, total, started_at, saved_at, sent_at FROM kazi_attempts
      WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2)) AND (round IS NULL OR round NOT LIKE '%-jaribio')`).bind(schoolId, idj).all().then((r) => r.results || []),
    db.prepare("SELECT id, subject, cls, year, kind, round, paper FROM kazi_papers WHERE school_id = ?1 AND round NOT LIKE '%-jaribio'").bind(schoolId).all().then((r) => r.results || []),
    db.prepare('SELECT id, student_id, bank_id, cls, subject, topic, kind, questions, items, score, total, started_at, sent_at FROM kazi_practice WHERE school_id = ?1 AND student_id IN (SELECT value FROM json_each(?2))')
      .bind(schoolId, idj).all().then((r) => r.results || []),
  ]);
  const paperOf = new Map(papers.map((p) => [p.id, p]));
  const sectionsOf = new Map();
  const out = [];
  for (const a of atts) {
    const p = paperOf.get(a.paper_id); if (!p) continue;
    if (!sectionsOf.has(p.id)) { let q = []; try { q = JSON.parse(p.paper).questions || []; } catch (_) { q = []; } sectionsOf.set(p.id, new Map(q.map((x) => [x.n, topicName(x.section)]))); }
    const sec = sectionsOf.get(p.id);
    let items = []; try { items = JSON.parse(a.items || '[]'); } catch (_) { items = []; }
    out.push({ studentId: a.student_id, what: 'homework', kind: p.kind || a.kind || 'holiday', subject: p.subject, cls: p.cls, year: Number(p.year), id: p.id,
      at: Number(a.sent_at || a.saved_at || a.started_at), sent: Boolean(a.sent_at), percent: a.sent_at ? pct(a.score, a.total) : null,
      wrong: a.sent_at ? items.filter((i) => !i.correct && !i.needsTeacher).map((i) => sec.get(i.n)).filter(Boolean) : [] });
  }
  for (const r of prac) {
    if (isTestBank(r.bank_id)) continue;
    let qs = []; let items = []; try { qs = JSON.parse(r.questions || '[]'); items = JSON.parse(r.items || '[]'); } catch (_) { /* */ }
    const sec = new Map(qs.map((q) => [q.n, topicName(q.section)]));
    out.push({ studentId: r.student_id, what: 'practice', kind: r.kind || 'quiz', subject: r.subject, cls: r.cls, id: r.id,
      at: Number(r.sent_at || r.started_at), sent: Boolean(r.sent_at), percent: r.sent_at ? pct(r.score, r.total) : null,
      wrong: r.sent_at ? items.filter((i) => !i.correct).map((i) => sec.get(i.n)).filter(Boolean) : [] });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The most-missed topics in a list of work: [{ topic, subject, wrong }]. */
function weakTopics(work, n) {
  const m = new Map();
  for (const w of work) for (const t of w.wrong) { const k = `${w.subject}|${t}`; const e = m.get(k) || { topic: t, subject: w.subject, wrong: 0 }; e.wrong++; m.set(k, e); }
  return [...m.values()].sort((a, b) => b.wrong - a.wrong).slice(0, n);
}

/** One child's follow-up word: busy, needs help (low or going down), too early, or nothing to say. */
export function judge(work, lim, now) {
  const done = work.filter((w) => w.sent && w.percent != null);
  const recent = work.filter((w) => w.at >= now - lim.busyDays * DAY);
  const out = { done: done.length, average: avg(done.map((w) => w.percent)), recent: recent.length, busy: false, help: null, early: done.length < 2 };
  out.busy = recent.length >= lim.busyMin;
  if (out.early) return out;
  const half = Math.floor(done.length / 2);
  const before = avg(done.slice(0, half).map((w) => w.percent)); const after = avg(done.slice(half).map((w) => w.percent));
  const low = out.average < lim.lowPct; const down = before != null && after != null && before - after >= lim.dropPct;
  if (low || down) out.help = { low, down, from: down ? before : null, to: down ? after : null, topics: weakTopics(done, 3) };
  return out;
}

function bySubject(work) {
  const m = new Map();
  for (const w of work) {
    if (!w.sent || w.percent == null) continue;
    const e = m.get(w.subject) || { subject: w.subject, homework: [], practice: [] };
    e[w.what].push(w.percent); m.set(w.subject, e);
  }
  return [...m.values()].map((e) => ({ subject: e.subject, homework: avg(e.homework), homeworkDone: e.homework.length, practice: avg(e.practice), practiceDone: e.practice.length }))
    .sort((a, b) => a.subject.localeCompare(b.subject));
}

/** Teachers of each class (from the question banks and the homework papers of this year and last). */
async function teachersByClass(db, schoolId, now) {
  const y = eatYear(now);
  const [banks, papers] = await Promise.all([
    db.prepare('SELECT cls, subject, teacher_ids FROM kazi_banks WHERE school_id = ?1').bind(schoolId).all().then((r) => r.results || []).catch(() => []),
    db.prepare("SELECT cls, subject, year, teacher_ids FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL AND round NOT LIKE '%-jaribio' AND year >= ?2").bind(schoolId, y - 1).all().then((r) => r.results || []),
  ]);
  const m = new Map();
  const add = (cls, subject, ids, year) => {
    let list = []; try { list = JSON.parse(ids || '[]'); } catch (_) { list = []; }
    for (const t of list) {
      if (!t || !t.name || t.academic) continue;
      const k = `${cls}|${_k.subjectKey(subject)}`; const e = m.get(k) || { cls, subject, name: t.name, year };
      if (year >= e.year) { e.name = t.name; e.year = year; }
      m.set(k, e);
    }
  };
  for (const p of papers) add(p.cls, p.subject, p.teacher_ids, Number(p.year));
  for (const b of banks) add(b.cls, b.subject, b.teacher_ids, y);
  const out = new Map();
  for (const e of m.values()) { if (!out.has(e.cls)) out.set(e.cls, []); out.get(e.cls).push({ subject: e.subject, name: e.name }); }
  return out;
}

export async function maendeleoAdmin(env, staff) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const lim = await limitsOf(db, schoolId);
  const { list } = await childrenOf(db, schoolId, now);
  const work = await workOf(db, schoolId, list.map((c) => c.studentId));
  const mine = new Map(); for (const w of work) { if (!mine.has(w.studentId)) mine.set(w.studentId, []); mine.get(w.studentId).push(w); }
  const week = now - 7 * DAY;
  const classes = new Map();
  const busy = []; const help = []; const early = []; const notOpened = [];
  for (const c of list) {
    const ws = mine.get(c.studentId) || [];
    const e = classes.get(c.cls) || { cls: c.cls, children: 0, activeWeek: 0, opened: 0 };
    e.children++; if (ws.some((w) => w.at >= week)) e.activeWeek++; if (c.views > 0 || ws.length) e.opened++;
    classes.set(c.cls, e);
    const row = { studentId: c.studentId, name: c.name, cls: c.cls };
    if (!c.views && !ws.length) { notOpened.push(row); continue; }
    const j = judge(ws, lim, now);
    if (j.busy) busy.push({ ...row, recent: j.recent, average: j.average });
    if (j.help) help.push({ ...row, average: j.average, low: j.help.low, down: j.help.down, from: j.help.from, to: j.help.to, topics: j.help.topics });
    else if (j.early && ws.length) early.push({ ...row, done: j.done });
  }
  const rank = (a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || String(a.name).localeCompare(String(b.name));
  return ({
    ok: true, now, limits: lim, year: eatYear(now),
    classes: [...classes.values()].sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls)),
    busy: busy.sort((a, b) => b.recent - a.recent || rank(a, b)), help: help.sort(rank), early: early.sort(rank), notOpened: notOpened.sort(rank),
  });
}

/** One child's history, for the office (any child of the school) or a teacher (own pupils only). */
async function childView(db, schoolId, child, now, teachers) {
  const lim = await limitsOf(db, schoolId);
  const ws = await workOf(db, schoolId, [child.studentId]);
  const j = judge(ws, lim, now);
  return {
    ok: true, child: { studentId: child.studentId, name: child.name, cls: child.cls }, teachers: teachers || [],
    early: j.early, busy: j.busy, help: j.help, done: j.done, average: j.average, subjects: bySubject(ws), weak: weakTopics(ws.filter((w) => w.sent), 5),
    work: ws.slice().reverse().map((w) => ({ what: w.what, kind: w.kind, subject: w.subject, cls: w.cls, at: w.at, sent: w.sent, percent: w.percent, wrong: [...new Set(w.wrong)].slice(0, 4) })),
  };
}

export async function maendeleoChild(env, staff, url) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const id = _k.s(url.searchParams.get('s'), 40);
  const { list } = await childrenOf(db, schoolId, now);
  const child = list.find((c) => c.studentId === id);
  if (!child) throw new HttpError(404, 'NO_CHILD', 'Mtoto huyu hayupo kwenye orodha ya shule hii.', 'This child is not in this school\'s list.');
  const t = (await teachersByClass(db, schoolId, now)).get(child.cls) || [];
  return childView(db, schoolId, child, now, t);
}

export async function maendeleoSettings(env, staff, body) {
  _k.assertAdmin(staff);
  const db = env.DB; const now = _k.nowOf(env);
  const cur = await limitsOf(db, staff.schoolId);
  const next = { ...cur };
  for (const k of Object.keys(DEFAULTS)) if (body && body[k] != null && body[k] !== '') next[k] = Number(body[k]);
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(staff.schoolId, ROUND, JSON.stringify(next), String(staff.email || ''), now).run();
  return { ok: true, limits: await limitsOf(db, staff.schoolId) };
}

// ------------------------------------------------------------------ the teacher's own pupils
/** The classes a teacher teaches: classes of the banks and homework papers that name this teacher, each in its own year. */
async function teacherClasses(db, link, now) {
  if (link.kind !== 'teacher' || !link.owner) return [];
  const y = eatYear(now);
  const [banks, papers] = await Promise.all([
    db.prepare('SELECT cls, teacher_ids FROM kazi_banks WHERE school_id = ?1').bind(link.school_id).all().then((r) => r.results || []),
    db.prepare("SELECT cls, year, teacher_ids FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL AND round NOT LIKE '%-jaribio' AND year >= ?2").bind(link.school_id, y - 1).all().then((r) => r.results || []),
  ]);
  const has = (ids) => { try { return JSON.parse(ids || '[]').some((t) => t && t.id === link.owner && !t.academic); } catch (_) { return false; } };
  const out = new Map();
  for (const b of banks) if (has(b.teacher_ids)) out.set(`${b.cls}|${y}`, { cls: b.cls, year: y });
  for (const p of papers) if (has(p.teacher_ids)) out.set(`${p.cls}|${p.year}`, { cls: p.cls, year: Number(p.year) });
  return [...out.values()];
}

/** The pupils part of a teacher's view: each own class with its children and the class's weakest topics. */
export async function teacherPupils(env, link, now) {
  const db = env.DB;
  const pairs = await teacherClasses(db, link, now);
  if (!pairs.length) return null;
  const { list, years } = await childrenOf(db, link.school_id, now);
  const lim = await limitsOf(db, link.school_id);
  const inPair = (c, p) => _k.classIn(years, c, p.year) === p.cls;
  const kids = list.filter((c) => pairs.some((p) => inPair(c, p)));
  const work = await workOf(db, link.school_id, kids.map((c) => c.studentId));
  const mine = new Map(); for (const w of work) { if (!mine.has(w.studentId)) mine.set(w.studentId, []); mine.get(w.studentId).push(w); }
  return pairs.sort((a, b) => b.year - a.year || _k.classRank(a.cls) - _k.classRank(b.cls)).map((p) => {
    const ch = kids.filter((c) => inPair(c, p)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const all = ch.flatMap((c) => (mine.get(c.studentId) || []).filter((w) => w.sent));
    return {
      cls: p.cls, year: p.year, weak: weakTopics(all, 5),
      children: ch.map((c) => {
        const ws = mine.get(c.studentId) || []; const j = judge(ws, lim, now);
        const hw = ws.filter((w) => w.what === 'homework' && w.sent && w.percent != null); const pr = ws.filter((w) => w.what === 'practice' && w.sent && w.percent != null);
        return { studentId: c.studentId, name: c.name, opened: c.views > 0 || ws.length > 0, homework: hw.length, homeworkAvg: avg(hw.map((w) => w.percent)), practice: pr.length, practiceAvg: avg(pr.map((w) => w.percent)),
          early: j.early, help: Boolean(j.help), busy: j.busy, subjects: bySubject(ws) };
      }),
    };
  });
}

export async function teacherPupil(request, env, ctx, body) {
  const link = await _k.guardedLink(request, env, ctx, _k.s(body && body.k, 20), ['teacher']);
  const now = _k.nowOf(env);
  const id = _k.s(body && body.studentId, 40);
  const pairs = await teacherClasses(env.DB, link, now);
  const { list, years } = await childrenOf(env.DB, link.school_id, now);
  const child = list.find((c) => c.studentId === id && pairs.some((p) => _k.classIn(years, c, p.year) === p.cls));
  if (!child) throw new HttpError(404, 'NOT_YOUR_PUPIL', 'Mtoto huyu si wa darasa lako.', 'This child is not in your class.');
  return json(await childView(env.DB, link.school_id, child, now, null), 200, _k.PUBLIC_HEADERS);
}
