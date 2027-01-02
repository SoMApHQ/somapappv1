// Kazi: homework by SMS link (holiday homework first; the same tables serve weekend homework, CATs and exams).
// Everything lives in D1. Firebase is only READ (teachers of each class and subject, their phones).
//
// Staff (school admin or HQ), the "Kazi ya likizo" card on smshtml/sms.html:
//  GET  /kazi/admin?school=&round=        papers by class and subject, teachers, counts, SMS needed, balance
//  POST /kazi/settings                    { schoolId, round, settings:{ opensAt, closesAt, showAnswers, reminderHours, stopped } }
//  POST /kazi/send                        { schoolId, round, who:'teachers'|'parents', confirm:true }  queues the SMS (never twice)
//  POST /kazi/pump                        { schoolId, round }   sends a few queued SMS (the card repeats it)
//  POST /kazi/test                        { schoolId, round, papers:[id], phone }  a test copy: teacher + family link to a test number
// Teacher (public, personal key; ONE link per teacher with all their papers):
//  GET  /kazi/t?k=                        the papers with answers and schemes; results after approval
//  POST /kazi/t/edit                      { k, paperId, op:'answer'|'accept'|'remove'|'restore', n, part?, value? }
//  POST /kazi/t/decide                    { k, paperId, decision:'approve'|'return', reason? }
//  POST /kazi/t/mark                      { k, paperId, studentId, n, got }   marks for a written answer (needsTeacher)
// Family (public, personal key; ONE link per family with all children and all their papers):
//  GET  /kazi/c?k=                        children (first name, class) and their released papers: publicQuestions() only
//  POST /kazi/c/save                      { k, studentId, paperId, answers }   kept on the server while the child works
//  POST /kazi/c/send                      { k, studentId, paperId, answers }   final: marked by the Worker at once (once only)
//  GET  /kazi/pic?k=&p=                   one picture of a paper the link may see
// Homework marks never go to report forms, averages or rankings: they stay here.
import smsCore from '../../shared/sms_core.js';
import { runExams } from './exams.js';
import { runNextCalendar } from './nextcal.js';
import { fridayChoices, fridayOther, runFriday } from './friday.js';
import { kaziDeliveryCounts, refreshKaziDelivery } from './delivery.js';
import fomuCore from '../../shared/fomu_core.js';
import marker from '../../shared/homework_marker.js';
import { bucketForMode, getBalance, getConfig } from './db.js';
import { HttpError, json } from './http.js';
import { sendOneSms } from './one_sms.js';
import { alreadyGot, freshText, targetOf } from './follow.js';
import { usageToday } from './d1usage.js';
import { FAIL_WINDOW_MS, KEY_RE, MAX_FAILS_PER_WINDOW, ipHash, newKey } from './reports.js';
import { normalizeRole, sha256Hex } from './util.js';
import { BANK_ROUND, bankPictureAllowed, bankTeacherView, decideBank, editBank, mergePractice, practiceForFamily, runBanks } from './practice.js';
import { teacherPupils } from './maendeleo.js';
import { logPress, pressesOf } from './academic.js';
import { createFirebaseReader } from './firebase.js';
import { isSecretRound, autoHourNow, inSentence, nightAt, saveSchoolSettings, schoolSettings, SCHOOL_DEFAULTS, WORD_KINDS, wordOf, wordsFor } from './kazisettings.js';

const PUBLIC_HEADERS = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
const EAT = 3 * 3600 * 1000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SITE = 'somapv2i.com';
// The card sends 4 SMS a request (each SMS can take several seconds at the gateway; the card waits 45 s at most)
// and prepares 40 families a request. A request never runs past PUMP_BUDGET_MS: what it did not reach goes back to the queue.
const PUMP_BATCH = 4;
const PUMP_BUDGET_MS = 25000;
const PUMP_LEASE_MS = 3 * 60 * 1000; // a claimed SMS whose request died is taken again after this (the SMS seed stops a second send)
const FAMILY_GROUP = 40;
const ID_RE = /^[A-Za-z0-9_.~-]{2,80}$/;
const ROUND_RE = /^[a-z0-9-]{3,60}$/;
export const DEFAULT_SETTINGS = { opensAt: 0, closesAt: 0, showAnswers: 'after_close', reminderHours: 2, stopped: false };

const nowOf = (env) => Number(env && env.KAZI_NOW) || Date.now();
const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const firstName = (v) => s(v, 60).split(/\s+/)[0] || '';
const cap = (w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '');

// ------------------------------------------------------------------ names of classes and subjects
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7 };
/** Any way a class is written (Class 3, 3B, 2 B, Standard Five, Pre-Unit, Darasa la 4) -> one name. Streams -> their class. */
export function canonClass(v) {
  const t = String(v || '').toLowerCase().replace(/[._-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (/baby/.test(t)) return 'Baby Class';
  if (/middle/.test(t)) return 'Middle Class';
  if (/pre ?unit|preunit|pre primary|reception/.test(t)) return 'Pre Unit Class';
  const m = t.match(/(?:class|std|standard|grade|darasa(?: la)?)\s*(\d|one|two|three|four|five|six|seven|vii|vi|iv|v|iii|ii|i)\b/) || t.match(/^(\d)\s*[a-z]{0,2}$/);
  if (m) { const n = NUMWORDS[m[1]] || Number(m[1]); if (n >= 1 && n <= 7) return `Class ${n}`; }
  return '';
}
/** One key per subject, whatever the spelling (Math / Mathematics / Hisabati, Science and Technology, Health Care...). */
export function subjectKey(v) {
  const t = String(v || '').toLowerCase();
  const rules = [[/arith|hesabu/, 'arithmetic'], [/math|hisabati/, 'math'], [/scien|sayansi/, 'science'], [/health|afya/, 'health'],
    [/english|kiingereza/, 'english'], [/kiswahili/, 'kiswahili'], [/kusoma/, 'kusoma'], [/kuandika/, 'kuandika'], [/writing/, 'writing'],
    [/listening/, 'listening'], [/reading/, 'reading'], [/communication/, 'communication'], [/social/, 'social'], [/civic|uraia/, 'civics'],
    [/history|historia/, 'history'], [/geograph|jiografia/, 'geography'], [/vocational|stadi/, 'vocational'], [/relation/, 'relation'],
    [/crn|religio|dini/, 'religion'], [/sport|arts|sanaa/, 'arts']];
  for (const [re, k] of rules) if (re.test(t)) return k;
  return t.replace(/[^a-z]+/g, ' ').trim();
}
const CLASS_ORDER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
const classRank = (c) => { const i = CLASS_ORDER.indexOf(c); return i < 0 ? 99 : i; };

// ------------------------------------------------------------------ time of day (Tanzania)
/** The school's night (its own hours in the Kazi card, 20:30 to 07:00 unless changed): buttons warn, the cron sends nothing. */
export function isNight(ms, night) { return nightAt(ms, night); }

// ------------------------------------------------------------------ paper helpers
const active = (paper) => (paper.questions || []).filter((q) => !q.removed);
const totalOf = (paper) => active(paper).reduce((t, q) => t + Number(q.marks || 0), 0);

function sampleAnswer(i) {
  if (i.type === 'number') return String(i.answer);
  if (i.type === 'list') return (i.answer || []).join(', ');
  if (i.type === 'choice') return i.answer;
  return (i.accept || [])[0];
}
function selfCheck(input) {
  if (input.type === 'parts') return (input.parts || []).length > 0 && input.parts.every(selfCheck);
  return marker.isRight(input, sampleAnswer(input));
}

/** Pictures named "pic:<file>" in a paper -> "pic:<random id>" (the only form a page sees). */
function withPictureIds(questions, picIds) {
  const swap = (v) => {
    if (typeof v !== 'string' || !v.startsWith('pic:')) return v;
    const id = picIds.get(v.slice(4));
    return id ? `pic:${id}` : null;
  };
  const input = (i) => ({ ...i, ...(i.options ? { options: i.options.map((o) => ({ ...o, ...(o.picture ? { picture: swap(o.picture) } : {}) })) } : {}),
    ...(i.parts ? { parts: i.parts.map(input) } : {}) });
  return questions.map((q) => ({ ...q, figure: swap(q.figure || null), input: input(q.input) }));
}

/** What the child may see of a paper before sending: publicQuestions() of the active questions only. */
function publicPaper(row, paper, picIds, ss) {
  const qs = withPictureIds(active(paper), picIds);
  return {
    id: row.id, kind: row.kind, cls: row.cls, subject: row.subject, title: paper.title || row.title || '', language: paper.language || row.language || 'en',
    parentNote: s(paper.parentNote, 300) || null, instructions: s(paper.instructions, 300) || null,
    notebook: (Array.isArray(paper.notebook) ? paper.notebook : []).slice(0, 8).map((x) => ({ text: s(x && x.text, 400), figure: withPictureIds([{ figure: x && x.figure, input: { type: 'none' } }], picIds)[0].figure })),
    totalMarks: totalOf(paper), scale: scaleOf(row.cls, paper, totalOf(paper), ss && ss.formats), minus: needsMinus(row.cls, active(paper)), questions: marker.publicQuestions(qs),
    ...(ss ? { kindWord: wordOf(ss, row.kind, 'en') } : {}),
  };
}

function kindSentence(pct) {
  if (pct >= 80) return 'Excellent work! Well done.';
  if (pct >= 60) return 'Good work! Keep it up.';
  if (pct >= 40) return 'Good try. Read the notes under the questions you missed, then try them again.';
  return 'Do not give up. Read the notes below and practise with your parent. You will do better.';
}

/** A paper that asks for it (scaleTo) is shown "out of" its class's number in the school's paper formats
 *  (Class 4 to 7: 50 marks out of 100, x 2, unless the school changed it); other papers as a percent. */
export function scaleOf(cls, paper, total, formats) {
  if (!(paper && paper.scaleTo)) return null;
  const fm = (formats || SCHOOL_DEFAULTS.formats)[cls];
  if (!fm) return null; // a class with no paper format is shown as a percent
  // A paper that names its own number keeps it (papers already with children never change); scaleTo: true takes the class's.
  const to = typeof paper.scaleTo === 'number' ? paper.scaleTo : Number(fm.outOf) || 0;
  if (to && total && Number.isInteger(to / total)) return { factor: to / total, to };
  return null;
}
/** The minus button shows for every number question of Class 5 and above, and in any paper with a negative answer. */
function needsMinus(cls, qs) {
  if (/^Class [5-7]$/.test(cls || '')) return true;
  const neg = (i) => (i.type === 'parts' ? i.parts.some(neg) : (i.type === 'number' && Number(i.answer) < 0) || (i.type === 'list' && (i.answer || []).some((x) => x < 0)));
  return qs.some((q) => neg(q.input));
}

/** Marks of one attempt: the Worker's marking, then the teacher's marks for written answers. */
function scoreOf(paper, answers, teacherMarks) {
  const qs = active(paper);
  // A list typed "3000,400,70" (no spaces) would read as 3,000,400... : it is also tried with a space after each comma; the better mark counts.
  const spaced = { ...(answers || {}) };
  for (const q of qs) if (q.input.type === 'list' && typeof spaced[q.n] === 'string') spaced[q.n] = spaced[q.n].replace(/,(?=\d)/g, ', ');
  const r0 = marker.markPaper(qs, answers || {});
  const r1 = marker.markPaper(qs, spaced);
  const r = { total: r0.total, items: r0.items.map((it, i) => (r1.items[i].got > it.got ? r1.items[i] : it)) };
  const tm = teacherMarks || {};
  const items = r.items.map((it) => {
    if (tm[it.n] == null) return it;
    const got = Math.max(0, Math.min(Number(it.marks), Number(tm[it.n]) || 0));
    return { ...it, got, correct: got >= it.marks, needsTeacher: false, byTeacher: true };
  });
  return { items, score: items.reduce((t, i) => t + i.got, 0), total: r.total };
}

function resultView(paper, attempt, showAnswers, cls, ss) {
  if (!attempt || !attempt.sent_at) return null;
  const items = JSON.parse(attempt.items || '[]');
  const given = JSON.parse(attempt.answers || '{}');
  const byN = new Map(active(paper).map((q) => [q.n, q]));
  const score = Number(attempt.score || 0); const total = Number(attempt.total || 0);
  const pct = total ? Math.round((score / total) * 100) : 0;
  const weak = [];
  items.forEach((i) => { const q = byN.get(i.n); const topic = q && q.section ? String(q.section).replace(/^\s*(section|unit|part)\s+[\w\d]+\s*[:.-]\s*/i, '').trim() : ''; if (q && !i.correct && topic && !weak.includes(topic)) weak.push(topic); });
  return {
    score, total, percent: pct, sentence: kindSentence(pct), sentAt: Number(attempt.sent_at), scale: scaleOf(cls, paper, total, ss && ss.formats),
    practise: weak.slice(0, 4),
    items: items.map((i) => ({ n: i.n, got: i.got, marks: i.marks, correct: !!i.correct, waiting: !!i.needsTeacher, given: given[i.n] ?? null,
      ...(!i.correct && !i.needsTeacher && byN.get(i.n) && byN.get(i.n).learn ? { learn: s(byN.get(i.n).learn, 400) } : {}),
      ...(showAnswers && byN.get(i.n) ? { answer: s(byN.get(i.n).scheme, 200) } : {}) })),
  };
}

// ------------------------------------------------------------------ settings
async function settingsOf(db, schoolId, round) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).first();
  return { ...DEFAULT_SETTINGS, ...(r ? JSON.parse(r.settings) : {}) };
}
function roundOpen(st, now) {
  if (st.stopped) return { open: false, why: 'STOPPED' };
  if (st.opensAt && now < st.opensAt) return { open: false, why: 'NOT_OPEN' };
  return { open: true, closed: Boolean(st.closesAt && now >= st.closesAt) };
}
const answersVisible = (st, now) => st.showAnswers === 'at_once' || Boolean(st.closesAt && now >= st.closesAt);

// ------------------------------------------------------------------ guards
export function assertAdmin(staff) {
  // HQ, the school admin, or the school's academic teacher (academic link, checked by academicStaff on every call).
  if (staff.isHq || (staff.isAcademic && staff.belongs)) return;
  // "Send to parents by itself": made only inside runAutoParents (the cron), never from a request.
  if (staff.isAuto === true && staff.belongs) return;
  if (!staff.belongs || normalizeRole(staff.role) !== 'admin') {
    throw new HttpError(403, 'ADMIN_ONLY', 'Kazi ya likizo inaendeshwa na admin wa shule pekee.', 'School admin or HQ only.');
  }
}
async function guardedLink(request, env, ctx, key, kind) {
  const kinds = Array.isArray(kind) ? kind : [kind];
  const db = env.DB;
  const t = nowOf(env); // the same clock as the rest of the module (tests fix it)
  const windowStart = Math.floor(t / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  const who = await ipHash(request);
  const [guard, row] = await Promise.all([
    db.prepare('SELECT fails FROM report_guard WHERE ip = ?1 AND window_start = ?2').bind(who, windowStart).first(),
    KEY_RE.test(key) ? db.prepare('SELECT * FROM kazi_links WHERE key = ?1 AND kind IN (SELECT value FROM json_each(?2)) AND expires_at > ?3 AND ended_at IS NULL').bind(key, JSON.stringify(kinds), t).first() : Promise.resolve(null),
  ]);
  if (Number(guard?.fails || 0) >= MAX_FAILS_PER_WINDOW) throw new HttpError(429, 'TOO_MANY_TRIES', 'Majaribio mengi mno. Jaribu tena baada ya dakika 10.', 'Too many tries. Please wait 10 minutes and try again.');
  if (!row) {
    const p = db.prepare('INSERT INTO report_guard (ip, window_start, fails) VALUES (?1, ?2, 1) ON CONFLICT(ip, window_start) DO UPDATE SET fails = fails + 1').bind(who, windowStart).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {})); else await p.catch(() => {});
    throw new HttpError(404, 'NOT_FOUND', 'Kiungo hiki hakipatikani au muda wake umekwisha. Wasiliana na shule.', 'This link was not found or has expired. Please contact the school.');
  }
  return row;
}
function countView(env, ctx, key, now) {
  // A family link lives on while it is used (KAZI_FAMILY_DAYS from the last use); other links keep their own end.
  const p = env.DB.prepare("UPDATE kazi_links SET views = views + 1, last_view_at = ?2, expires_at = CASE WHEN kind = 'family' AND is_test = 0 THEN MAX(expires_at, ?3) ELSE expires_at END WHERE key = ?1")
    .bind(key, now, familyExpiry(env, now)).run();
  if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch(() => {}));
}
async function pictureIdsFor(db, schoolId, rows) {
  const ids = [...new Set(rows.map((r) => r.source_id || r.id))];
  if (!ids.length) return new Map();
  const { results } = await db.prepare(`SELECT id, paper_id, name FROM kazi_pictures WHERE school_id = ?1 AND paper_id IN (SELECT value FROM json_each(?2))`)
    .bind(schoolId, JSON.stringify(ids)).all();
  const by = new Map();
  for (const r of results || []) { if (!by.has(r.paper_id)) by.set(r.paper_id, new Map()); by.get(r.paper_id).set(r.name, r.id); }
  return by;
}

// ------------------------------------------------------------------ teachers (read from Firebase)
const prefixOf = (schoolId) => (schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`);
/** Active teachers of each class+subject in a year: Map("Class 3|math") -> [{ id, name, phone }]. */
const ACADEMIC_RE = /^\s*academic\s+teacher\s*$/i;
export async function teacherMap(fb, schoolId, year) {
  const pre = prefixOf(schoolId);
  const cfg = (await fb.get(`${pre}years/${year}/teachers_config`)) || {};
  const ids = Object.keys(cfg).filter((id) => cfg[id] && cfg[id].active !== false);
  const people = await Promise.all(ids.map(async (id) => {
    // The profile is kept at workers/<id>/profile or, for many teachers, only under the year.
    const [rootProfile, yearProfile, employment] = await Promise.all([
      fb.get(`${pre}workers/${id}/profile`).catch(() => null),
      fb.get(`${pre}years/${year}/workers/${id}/profile`).catch(() => null),
      fb.get(`${pre}years/${year}/workers/${id}/employment`).catch(() => null),
    ]);
    // The year's own profile wins: one worker record was reused for another person (same id, new name and phone in that year).
    const profile = { ...(rootProfile || {}), ...Object.fromEntries(Object.entries(yearProfile || {}).filter(([, v]) => v !== '' && v != null)) };
    const left = (profile && profile.active === false) || (employment && /exit|left|ended|terminated/i.test(String(employment.status || '')));
    const phone = smsCore.normalizeTzPhone(String((profile && profile.phone) || ''));
    return left ? null : { id, name: cap(firstName(profile && (profile.firstName || profile.fullNameUpper))), phone: phone.status === 'VALID' ? phone.msisdn : '' };
  }));
  const map = new Map();
  // A class and subject with no active teacher goes to the school's academic teacher(s) of that year (teacherType "Academic Teacher").
  map.academic = ids.map((id, i) => (people[i] && ACADEMIC_RE.test(String(cfg[id].teacherType || '')) ? people[i] : null)).filter(Boolean);
  ids.forEach((id, i) => {
    const who = people[i];
    if (!who) return;
    const rows = Object.values(cfg[id].classSubjectMappings || {});
    for (const r of rows) {
      const cls = canonClass(r && r.class);
      // Subjects of the class, and subjects a teacher has only in one stream (3B...): a class paper is theirs too.
      const subs = new Set(Object.values((r && r.subjects) || {}));
      for (const st of Object.values((r && r.streams) || {})) for (const x of Object.values((st && st.subjects) || {})) subs.add(x);
      for (const sub of subs) {
        const key = `${cls}|${subjectKey(sub)}`;
        if (!map.has(key)) map.set(key, []);
        if (!map.get(key).some((x) => x.id === who.id)) map.get(key).push(who);
      }
    }
  });
  return map;
}

/** Families of a year from finance.html's own snapshots (2026 class of each child, parent phones). */
async function familiesOf(db, schoolId, year) {
  const { results } = await db.prepare('SELECT student_id, brief FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND brief IS NOT NULL').bind(schoolId, year).all();
  const fam = new Map();
  for (const r of results || []) {
    const b = JSON.parse(r.brief);
    const cls = canonClass(b.cls);
    if (!cls || !Array.isArray(b.phones)) continue;
    const child = { studentId: r.student_id, name: cap(firstName(b.name || b.fullName)), cls };
    for (const p of b.phones) { if (!fam.has(p)) fam.set(p, []); if (!fam.get(p).some((c) => c.studentId === child.studentId)) fam.get(p).push(child); }
  }
  return fam;
}

// ------------------------------------------------------------------ SMS texts (one part each)
// The school's letterhead for the PDF (public school details only).
const letterhead = (schoolId) => { const c = fomuCore.schoolConfig(schoolId) || {}; return { name: c.name || '', reg: c.reg || '', box: c.box || '', phones: c.phones || [], email: c.email || '' }; };
const schoolSms = (schoolId) => ((fomuCore.schoolConfig(schoolId) || {}).smsName || 'Shule');
const onePart = (t) => smsCore.countSmsParts(t).parts === 1;
export function teacherText(schoolId, name, key, reminder, word) {
  const link = `${SITE}/kazi/t/?k=${key}`;
  const school = schoolSms(schoolId);
  const lead = reminder ? 'Kumbusho: ' : '';
  // The director's own words for the default holiday word ('kazi za likizo za wanafunzi wako'); a school's own word as it wrote it.
  const def = !word || word === wordOf(null, 'holiday', 'sw');
  const w = def ? 'kazi za likizo' : inSentence(word); const of = def ? 'za' : 'ya';
  const tries = [
    `${school}: ${lead}Mwalimu ${name}, kagua ${w} ${of} wanafunzi wako na majibu, kisha uidhinishe: ${link}`,
    `${school}: ${lead}Mwalimu ${name}, kagua ${w} na majibu, kisha uidhinishe: ${link}`,
    `${school}: ${lead}Mwalimu, kagua ${w} na majibu, kisha uidhinishe: ${link}`,
  ];
  return tries.find(onePart) || tries[tries.length - 1];
}
/** Classes a family link was already told about. Links sent before sms_cls existed: the classes released by then. */
function announcedOf(link, papers) {
  if (!link || !link.sms_at) return new Set();
  if (link.sms_cls) return new Set(JSON.parse(link.sms_cls));
  return new Set(papers.filter((p) => !p.source_id && p.released_at && Number(p.released_at) <= Number(link.sms_at)).map((p) => p.cls));
}
export function parentMoreText(schoolId, children, key, word) {
  const W = word || wordOf(null, 'holiday', 'sw');
  const link = `${SITE}/kazi/?k=${key}`;
  const school = schoolSms(schoolId);
  const names = children.map((c) => c.name).filter(Boolean);
  const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} na ${names[1]}` : 'watoto wako';
  const tries = [
    `${school}: ${W} ya ${who} sasa iko tayari kwenye kiungo hiki. ${children.length > 1 ? 'Wafanye wenyewe' : 'Afanye mwenyewe'}: ${link}`,
    `${school}: ${W} ya ${who} sasa iko tayari: ${link}`,
    `${school}: ${W} mpya iko tayari: ${link}`,
  ];
  return tries.find(onePart) || tries[tries.length - 1];
}
export function parentText(schoolId, children, key, word) {
  const W = word || wordOf(null, 'holiday', 'sw');
  const link = `${SITE}/kazi/?k=${key}`;
  const school = schoolSms(schoolId);
  const many = children.length > 1;
  const tries = many
    ? [`${school}: ${W} ya watoto wako iko hapa. Wafanye wenyewe, watapata alama papo hapo: ${link}`,
      `${school}: ${W} ya watoto wako iko hapa. Watapata alama papo hapo: ${link}`]
    : [`${school}: ${W} ya ${children[0].name} iko hapa. Afanye mwenyewe, atapata alama papo hapo: ${link}`,
      `${school}: ${W} ya ${children[0].name} iko hapa. Atapata alama papo hapo: ${link}`,
      `${school}: ${W} ya mtoto wako iko hapa. Atapata alama papo hapo: ${link}`];
  return tries.find(onePart) || tries[tries.length - 1];
}

/** "Tuma kumbusho": the family has not opened its link yet (the director's press only). */
export function reminderText(schoolId, children, key, word) {
  const W = word || wordOf(null, 'holiday', 'sw');
  const link = `${SITE}/kazi/?k=${key}`;
  const school = schoolSms(schoolId);
  const who = children.length === 1 && children[0].name ? children[0].name : 'mtoto wako';
  const tries = [`${school}: Kumbusho. ${W} ya ${children.length > 1 ? 'watoto wako' : who} bado haijafunguliwa. Fungua hapa: ${link}`,
    `${school}: Kumbusho. ${W} bado haijafunguliwa. Fungua hapa: ${link}`, `${school}: Kumbusho. Fungua: ${link}`];
  return tries.find(onePart) || tries[tries.length - 1];
}

/** The school's Swahili word for the kind of work of a round (its papers' kind). */
export async function roundWord(db, schoolId, round) {
  const r = await db.prepare('SELECT kind FROM kazi_papers WHERE school_id = ?1 AND round = ?2 AND source_id IS NULL LIMIT 1').bind(schoolId, round).first().catch(() => null);
  return wordOf(await schoolSettings(db, schoolId), (r && r.kind) || 'holiday', 'sw');
}
/** Classes the school uses in Kazi: its papers, its banks and the formats it wrote, in school order. */
async function classesOf(db, schoolId, ss) {
  const got = new Set(Object.keys(ss.formats || {}));
  for (const q of ['SELECT DISTINCT cls FROM kazi_papers WHERE school_id = ?1', 'SELECT DISTINCT cls FROM kazi_banks WHERE school_id = ?1']) {
    try { for (const r of (await db.prepare(q).bind(schoolId).all()).results || []) if (canonClass(r.cls)) got.add(canonClass(r.cls)); } catch (_) { /* table not there */ }
  }
  return [...got].sort((a, b) => classRank(a) - classRank(b));
}
/** What the card shows and changes: the school's settings (A7). */
async function schoolView(db, schoolId, ss) {
  return { words: ss.words, kinds: WORD_KINDS, night: ss.night, formats: ss.formats, auto: ss.auto, friday: ss.friday, classes: await classesOf(db, schoolId, ss), updatedBy: ss.updatedBy, updatedAt: ss.updatedAt };
}
export async function kaziSchoolSettings(env, staff, body) {
  assertAdmin(staff);
  const ss = await saveSchoolSettings(env.DB, staff.schoolId, staff.email, body, nowOf(env), canonClass);
  return { ok: true, school: await schoolView(env.DB, staff.schoolId, ss) };
}

// ------------------------------------------------------------------ links
async function upsertLink(db, { schoolId, round, kind, ref, owner, name, phone, children, isTest, expiresAt, now }) {
  const hash = (await sha256Hex(`kazi|${kind}|${schoolId}|${round}|${ref}`)).slice(0, 32);
  const r = await db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, name, phone, children, is_test, created_at, updated_at, expires_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12)
    ON CONFLICT(school_id, round, kind, ref_hash) DO UPDATE SET owner = excluded.owner, name = excluded.name, phone = excluded.phone,
      children = excluded.children, updated_at = excluded.updated_at, expires_at = MAX(kazi_links.expires_at, excluded.expires_at)
    RETURNING key, sms_at, sms_cls`).bind(newKey(), schoolId, round, kind, hash, owner || null, name || null, phone || null,
    children ? JSON.stringify(children) : null, isTest ? 1 : 0, now, expiresAt).first();
  return r;
}
const linkExpiry = (st, now) => Math.max(now + 60 * DAY, (st.closesAt || 0) + 60 * DAY);
// A family link serves the child all year: it lasts FAMILY_DAYS from its last use (setting KAZI_FAMILY_DAYS), until the office ends it.
const familyDays = (env) => Math.max(30, Math.min(2000, Number(env && env.KAZI_FAMILY_DAYS) || 400));
const familyExpiry = (env, now) => now + familyDays(env) * DAY;

/** Each child's class in each year, from the school's yearly snapshots (a child who moves up keeps the same link and history). */
async function classByYear(db, schoolId, kids) {
  const ids = [...new Set((kids || []).map((c) => c.studentId).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const { results } = await db.prepare('SELECT student_id, year, brief FROM st_snapshots WHERE school_id = ?1 AND brief IS NOT NULL AND student_id IN (SELECT value FROM json_each(?2))')
    .bind(schoolId, JSON.stringify(ids)).all();
  for (const r of results || []) {
    let cls = null; try { cls = canonClass(JSON.parse(r.brief).cls); } catch (_) {}
    if (!cls) continue;
    if (!out.has(r.student_id)) out.set(r.student_id, new Map());
    out.get(r.student_id).set(Number(r.year), cls);
  }
  return out;
}
/** The child's class in the paper's year: from that year's snapshot; with none (a test child), the class on the link. */
const classIn = (years, child, year) => { const m = years.get(child.studentId); return m && m.size ? (m.get(Number(year)) || null) : child.cls; };
/** The rounds a family link sees: every real round of its school (a test link: only its own test round). */
const familyRoundSql = (link) => Number(link.is_test) ? { sql: 'round = ?2', arg: link.round } : { sql: "source_id IS NULL AND round NOT LIKE '%-jaribio' AND ?2 = ?2", arg: '' };
/** Which round's SMS each family link already had. */
async function familyRounds(db, schoolId, round) {
  const { results } = await db.prepare('SELECT link_key, sms_at, sms_cls FROM kazi_family_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).all();
  return new Map((results || []).map((r) => [r.link_key, r]));
}

export async function outboxStmt(db, { schoolId, round, kind, linkKey, msisdn, text, now, more }) {
  // A family gets one SMS per link, plus one per class that becomes ready later (more = those classes); never the same twice:
  // the id comes from the link and the classes only, so pressing again (or two pages at once) finds the same row.
  const id = await sha256Hex(`kazi-sms|${schoolId}|${round}|${kind}|${linkKey}|${kind === 'family' ? (more ? 'more:' + more : '') : now}`);
  return db.prepare(`INSERT INTO kazi_outbox (id, school_id, round, kind, link_key, msisdn, text, status, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8) ON CONFLICT(id) DO NOTHING`).bind(id.slice(0, 40), schoolId, round, kind, linkKey, msisdn, text, now);
}
async function queueSms(db, opts) { await (await outboxStmt(db, opts)).run(); }

// ------------------------------------------------------------------ staff: the card
async function papersOf(db, schoolId, round) {
  const { results } = await db.prepare('SELECT * FROM kazi_papers WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).all();
  return (results || []).sort((a, b) => classRank(a.cls) - classRank(b.cls) || a.subject.localeCompare(b.subject));
}
const autoReady = (p) => p.status !== 'returned' && (p.status === 'approved' || (p.status === 'waiting' && Number(p.no_answer) === 1));
const releasable = (p) => p.status === 'approved' || (p.status !== 'returned' && (Number(p.no_answer) === 1 || JSON.parse(p.teacher_ids || '[]').length === 0));
const isReleased = (p) => Boolean(p.released_at) && p.status !== 'returned';

async function refreshTeachers(env, fb, schoolId, papers) {
  if (!papers.length || !fb) return;
  const years = [...new Set(papers.map((p) => Number(p.year)))];
  const maps = new Map(await Promise.all(years.map(async (y) => [y, await teacherMap(fb, schoolId, y)])));
  const stmts = papers.map((p) => {
    const m = maps.get(Number(p.year));
    const own = m.get(`${p.cls}|${p.subject_key}`) || [];
    const t = own.length ? own : (m.academic || []).map((x) => ({ ...x, academic: true }));
    p.teacher_ids = JSON.stringify(t);
    return env.DB.prepare('UPDATE kazi_papers SET teacher_ids = ?3 WHERE school_id = ?1 AND id = ?2').bind(schoolId, p.id, p.teacher_ids);
  });
  await env.DB.batch(stmts);
}

export async function kaziAdmin(env, staff, url, fb) {
  assertAdmin(staff);
  const schoolId = staff.schoolId;
  const db = env.DB; const now = nowOf(env);
  const ss = await schoolSettings(db, schoolId);
  const { results: rr } = await db.prepare('SELECT round, kind, MAX(created_at) AS t FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL GROUP BY round, kind ORDER BY t DESC').bind(schoolId).all();
  const rounds = (rr || []).filter((r) => !isSecretRound(r.round)).map((r) => ({ round: r.round, kind: r.kind }));
  let round = s(url.searchParams.get('round'), 60);
  if (!round) { if (!rounds.length) return { ok: true, rounds, round: null, papers: [], viewer: staff.isAcademic ? { academic: true, name: staff.name } : { academic: false }, presses: await pressesOf(db, schoolId), school: await schoolView(db, schoolId, ss), night: isNight(now, ss.night) }; round = rounds[0].round; }
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const papers = await papersOf(db, schoolId, round);
  await refreshTeachers(env, fb, schoolId, papers).catch(() => null); // Firebase slow or down: the last known teachers stay
  const st = await settingsOf(db, schoolId, round);
  const year = papers.length ? Number(papers[0].year) : Number(round.match(/\d{4}/)?.[0] || 0);
  const [fam, attempts, links, outbox, cfg, sentState, failedRows, delivery] = await Promise.all([
    year ? familiesOf(db, schoolId, year) : new Map(),
    db.prepare(`SELECT paper_id, COUNT(*) AS opened, SUM(sent_at IS NOT NULL) AS finished, AVG(CASE WHEN sent_at IS NOT NULL AND total > 0 THEN score * 100.0 / total END) AS avg
      FROM kazi_attempts WHERE school_id = ?1 AND paper_id IN (SELECT id FROM kazi_papers WHERE school_id = ?1 AND round = ?2) GROUP BY paper_id`).bind(schoolId, round).all(),
    db.prepare("SELECT key, kind, phone, children, views, is_test FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 AND ended_at IS NULL AND expires_at > ?2").bind(schoolId, now).all(),
    db.prepare('SELECT kind, status, COUNT(*) AS n FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 GROUP BY kind, status').bind(schoolId, round).all(),
    getConfig(db),
    familyRounds(db, schoolId, round),
    db.prepare("SELECT id, kind, msisdn, result, retry, tries FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND status = 'failed' ORDER BY created_at LIMIT 500").bind(schoolId, round).all(),
    kaziDeliveryCounts(db, schoolId, round),
  ]);
  const balance = await getBalance(db, schoolId, bucketForMode(cfg.mode));
  const byPaper = new Map((attempts.results || []).map((r) => [r.paper_id, r]));
  // A family link serves every round; this round's SMS is in kazi_family_rounds.
  const famLinks = (links.results || []).map((l) => ({ ...l, ...(sentState.get(l.key) || { sms_at: null, sms_cls: null }) }));
  const smsFamilies = new Set(famLinks.filter((l) => l.sms_at).map((l) => l.phone));
  const childrenSent = new Map(); // class -> children (of this year) whose family got this round's SMS
  for (const l of famLinks) if (l.sms_at) for (const c of fam.get(l.phone) || JSON.parse(l.children || '[]')) childrenSent.set(c.cls, (childrenSent.get(c.cls) || 0) + 1);
  const classes = new Map(); for (const kids of fam.values()) for (const c of kids) { if (!classes.has(c.cls)) classes.set(c.cls, new Set()); classes.get(c.cls).add(c.studentId); }

  // Who would get an SMS now
  const teachersReady = new Map();
  for (const p of papers) if (p.status === 'draft' && !p.source_id) for (const t of JSON.parse(p.teacher_ids || '[]')) if (t.phone) teachersReady.set(t.id, t);
  const goCls = new Set(papers.filter((p) => !p.source_id && (isReleased(p) || releasable(p))).map((p) => p.cls));
  let familiesNew = 0;
  const linkOf = new Map(famLinks.map((l) => [l.phone, l]));
  for (const [phone, kids] of fam) {
    if (!kids.some((c) => goCls.has(c.cls))) continue;
    const l = linkOf.get(phone);
    if (!l || !l.sms_at) { familiesNew++; continue; }
    const told = announcedOf(l, papers);
    if (kids.some((c) => goCls.has(c.cls) && !told.has(c.cls))) familiesNew++;
  }
  const ex = papers.find((p) => !p.source_id) || null;
  const exT = ex && JSON.parse(ex.teacher_ids || '[]')[0];
  const word = wordOf(ss, (ex && ex.kind) || 'holiday', 'sw');
  return {
    ok: true, rounds, round, year, now, night: isNight(now, ss.night), settings: st, balance, kindWord: word, school: await schoolView(db, schoolId, ss),
    d1: await usageToday(db, env), // rows read / written today (the free plan stops D1 at 5,000,000 reads a day)
    // Who is looking (the academic teacher sees the same card) and who pressed the send buttons, when.
    viewer: staff.isAcademic ? { academic: true, name: staff.name } : { academic: false }, presses: await pressesOf(db, schoolId),
    families: { total: fam.size, sent: smsFamilies.size, toSendNow: familiesNew },
    delivery, // family SMS: delivered / failed / not known yet (from SwalaSMS reports or "Angalia kama zimefika")
    teachersToSendNow: teachersReady.size,
    outbox: (outbox.results || []).map((r) => ({ kind: r.kind, status: r.status, n: Number(r.n) })),
    // SMS the gateway refused: the reason, and a button tries only these again.
    failed: (failedRows.results || []).map((r) => ({ id: r.id, kind: r.kind, phone: maskPhone(r.msisdn), why: r.result || '', retry: Number(r.retry || 0) })),
    examples: {
      teacher: teacherText(schoolId, exT ? exT.name : 'Rehema', 'XXXXXXXXXXXXXX', false, word),
      parent: parentText(schoolId, [{ name: 'Amani' }], 'XXXXXXXXXXXXXX', word),
      parents: parentText(schoolId, [{ name: 'Amani' }, { name: 'Neema' }], 'XXXXXXXXXXXXXX', word),
    },
    papers: papers.map((p) => {
      const paper = JSON.parse(p.paper); const a = byPaper.get(p.id) || {};
      const teachers = JSON.parse(p.teacher_ids || '[]');
      return {
        id: p.id, test: Boolean(p.source_id), cls: p.cls, subject: p.subject, title: p.title, kind: p.kind, status: p.status,
        questions: active(paper).length, totalMarks: totalOf(paper), scale: scaleOf(p.cls, paper, totalOf(paper), ss.formats),
        teachers: teachers.map((t) => ({ name: t.name, phone: t.phone ? `0${t.phone.slice(3, 6)} *** ${t.phone.slice(-3)}` : '' })),
        noTeacher: teachers.length === 0, byAcademic: teachers.some((t) => t.academic), twoTeachers: teachers.length > 1 && !teachers.some((t) => t.academic), noAnswer: Number(p.no_answer) === 1,
        returnReason: p.return_reason || null, teacherSmsAt: p.teacher_sms_at, reminderAt: p.reminder_at, decidedAt: p.decided_at,
        released: isReleased(p), pupils: (classes.get(p.cls) || new Set()).size, sent: childrenSent.get(p.cls) || 0,
        opened: Number(a.opened || 0), finished: Number(a.finished || 0), average: a.avg == null ? null : Math.round(Number(a.avg)),
      };
    }),
  };
}

export async function kaziSettings(env, staff, body) {
  assertAdmin(staff);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const old = await settingsOf(env.DB, staff.schoolId, round);
  const v = body.settings || {};
  const next = { ...old };
  const ms = (x) => (x === null || x === '' ? 0 : Number(x));
  if ('opensAt' in v) next.opensAt = ms(v.opensAt);
  if ('closesAt' in v) next.closesAt = ms(v.closesAt);
  if ('showAnswers' in v) next.showAnswers = v.showAnswers === 'at_once' ? 'at_once' : 'after_close';
  if ('reminderHours' in v) next.reminderHours = Math.min(72, Math.max(0.5, Number(v.reminderHours) || 2));
  if ('stopped' in v) next.stopped = v.stopped === true;
  if (!Number.isFinite(next.opensAt) || !Number.isFinite(next.closesAt) || (next.closesAt && next.opensAt && next.closesAt <= next.opensAt)) {
    throw new HttpError(400, 'BAD_DATES', 'Siku ya kufunga iwe baada ya siku ya kufungua.', 'closesAt must be after opensAt.');
  }
  await env.DB.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(staff.schoolId, round, JSON.stringify(next), staff.email, Date.now()).run();
  return { ok: true, settings: next };
}

/** "Tuma kwa walimu" / "Tuma kwa wazazi": queue one SMS per teacher / family that has not had it. */
export async function kaziSend(env, staff, body, fb) {
  assertAdmin(staff);
  const schoolId = staff.schoolId; const db = env.DB; const now = nowOf(env);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const st = await settingsOf(db, schoolId, round);
  if (st.stopped) throw new HttpError(409, 'STOPPED', 'Kazi imesimamishwa (swichi ya kufunga yote iko ON).', 'Round stopped.');
  const papers = (await papersOf(db, schoolId, round)).filter((p) => !p.source_id);
  const exp = linkExpiry(st, now);
  const word = wordOf(await schoolSettings(db, schoolId), (papers[0] && papers[0].kind) || 'holiday', 'sw');
  if (body.who === 'teachers') {
    await refreshTeachers(env, fb, schoolId, papers).catch(() => null);
    const ready = papers.filter((p) => p.status === 'draft');
    const teachers = new Map();
    for (const p of ready) for (const t of JSON.parse(p.teacher_ids || '[]')) if (t.phone) teachers.set(t.id, t);
    const list = []; // the links first, then every SMS and "asked" mark together or not at all: a stopped run never asks twice
    for (const t of teachers.values()) list.push({ t, link: await upsertLink(db, { schoolId, round, kind: 'teacher', ref: t.id, owner: t.id, name: t.name, phone: t.phone, expiresAt: exp, now }) });
    const stmts = []; const queued = list.length;
    for (const { t, link } of list) {
      stmts.push(await outboxStmt(db, { schoolId, round, kind: 'teacher', linkKey: link.key, msisdn: t.phone, text: teacherText(schoolId, t.name || 'Mwalimu', link.key, false, word), now }));
      stmts.push(db.prepare('UPDATE kazi_links SET sms_at = ?2 WHERE key = ?1').bind(link.key, now));
    }
    const ids = ready.filter((p) => JSON.parse(p.teacher_ids || '[]').some((t) => t.phone)).map((p) => p.id);
    if (ids.length) stmts.push(db.prepare(`UPDATE kazi_papers SET status = 'waiting', teacher_sms_at = ?3, updated_at = ?3 WHERE school_id = ?1 AND id IN (SELECT value FROM json_each(?2))`).bind(schoolId, JSON.stringify(ids), now));
    if (stmts.length) await db.batch(stmts);
    return { ok: true, who: 'teachers', queued, papers: ids.length };
  }
  if (body.who === 'parents') {
    if (isSecretRound(round)) throw new HttpError(403, 'SECRET', 'Mtihani hautumwi kwa wazazi.', 'An exam is never sent to families.');
    // Teachers are read again first: a paper is released without approval only when it truly has no teacher.
    try { await refreshTeachers(env, fb, schoolId, papers); } catch (_) {
      throw new HttpError(503, 'TEACHERS_UNKNOWN', 'Imeshindikana kusoma walimu sasa. Jaribu tena baada ya muda mfupi.', 'Could not read teachers.');
    }
    // "Send to parents by itself" (staff.isAuto, from the cron only): approved papers, or no answer after the second SMS. A returned paper never goes.
    const go = papers.filter((p) => isReleased(p) || (staff.isAuto ? autoReady(p) : releasable(p)));
    if (!go.length) throw new HttpError(409, 'NOTHING_READY', 'Hakuna kazi iliyoidhinishwa bado.', 'No paper ready for parents.');
    const toRelease = go.filter((p) => !p.released_at).map((p) => p.id);
    if (toRelease.length) await db.prepare('UPDATE kazi_papers SET released_at = ?3, released_by = ?4, updated_at = ?3 WHERE school_id = ?1 AND id IN (SELECT value FROM json_each(?2))').bind(schoolId, JSON.stringify(toRelease), now, staff.email).run();
    const goCls = new Set(go.map((p) => p.cls));
    const [fam, all, linkRows] = await Promise.all([
      familiesOf(db, schoolId, Number(go[0].year)),
      papersOf(db, schoolId, round),
      // One link per family for every round: the family's live link, whatever round made it.
      db.prepare("SELECT key, round, phone, children, created_at, ended_at, expires_at FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 ORDER BY created_at").bind(schoolId).all(),
    ]);
    const told = await familyRounds(db, schoolId, round);
    const linkOfPhone = new Map(); const endedPhones = new Set();
    for (const l of linkRows.results || []) {
      if (l.ended_at) { endedPhones.add(l.phone); continue; }
      if (Number(l.expires_at) <= now) continue;
      const had = linkOfPhone.get(l.phone); if (!had || (l.round === round && had.round !== round)) linkOfPhone.set(l.phone, l);
    }
    const stateOf = (l) => (l && told.get(l.key)) || null;
    // What each family still needs, worked out in memory from ONE read of the links; then only the next group is written.
    const work = [];
    for (const msisdn of [...fam.keys()].sort()) {
      const kids = fam.get(msisdn);
      if (!kids.some((c) => goCls.has(c.cls))) continue;
      const ready = [...new Set(kids.filter((c) => goCls.has(c.cls)).map((c) => c.cls))].sort();
      const l = linkOfPhone.get(msisdn); const sf = stateOf(l);
      // The office ended this phone's link (the parent has a new number): nothing goes to it until the school record has the new number.
      if (!l && endedPhones.has(msisdn)) continue;
      if (!sf || !sf.sms_at) { work.push({ msisdn, kids, ready, first: true, l }); continue; }
      const had = announcedOf(sf, all);
      const fresh = ready.filter((c) => !had.has(c));
      if (fresh.length) work.push({ msisdn, kids, ready, fresh, told: had, l });
      else if (!sf.sms_cls) work.push({ msisdn, kids, ready, told: had, fixOnly: true, l });
    }
    const size = Math.min(FAMILY_GROUP, Math.max(1, Number(body.size) || FAMILY_GROUP));
    const group = work.slice(0, size);
    let queued = 0; let more = 0;
    if (group.length) {
      const hash = (msisdn) => sha256Hex(`kazi|family|${schoolId}|${round}|${msisdn}`).then((h) => h.slice(0, 32));
      const fexp = Math.max(exp, familyExpiry(env, now));
      // Children: those of this year, plus any child already on the link (history stays with the link).
      const merged = (g) => { const byId = new Map(JSON.parse((g.l && g.l.children) || '[]').map((c) => [c.studentId, c])); for (const c of g.kids) byId.set(c.studentId, c); return JSON.stringify([...byId.values()]); };
      const upserts = await Promise.all(group.map(async (g) => (g.l
        ? db.prepare('UPDATE kazi_links SET children = ?2, updated_at = ?3, expires_at = MAX(expires_at, ?4) WHERE key = ?1 RETURNING key').bind(g.l.key, merged(g), now, fexp)
        : db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, owner, name, phone, children, is_test, created_at, updated_at, expires_at)
        VALUES (?1, ?2, ?3, 'family', ?4, NULL, NULL, ?5, ?6, 0, ?7, ?7, ?8)
        ON CONFLICT(school_id, round, kind, ref_hash) DO UPDATE SET phone = excluded.phone, children = excluded.children, updated_at = excluded.updated_at, expires_at = MAX(kazi_links.expires_at, excluded.expires_at)
        RETURNING key`).bind(newKey(), schoolId, round, await hash(g.msisdn), g.msisdn, JSON.stringify(g.kids), now, fexp))));
      const got = await db.batch(upserts);
      const writes = [];
      for (let i = 0; i < group.length; i++) {
        const g = group[i]; const link = (got[i] && got[i].results || [])[0];
        if (!link) continue;
        const famRound = (smsCls, onlyIfNew) => db.prepare(`INSERT INTO kazi_family_rounds (school_id, round, link_key, sms_at, sms_cls) VALUES (?1, ?2, ?3, ?4, ?5)
          ON CONFLICT(school_id, round, link_key) DO ${onlyIfNew ? 'NOTHING' : 'UPDATE SET sms_cls = excluded.sms_cls'}`).bind(schoolId, round, link.key, now, smsCls);
        if (g.first) {
          writes.push(await outboxStmt(db, { schoolId, round, kind: 'family', linkKey: link.key, msisdn: g.msisdn, text: parentText(schoolId, g.kids, link.key, word), now }));
          writes.push(famRound(JSON.stringify(g.ready), true));
          writes.push(db.prepare('UPDATE kazi_links SET sms_at = ?2, sms_cls = ?3 WHERE key = ?1 AND sms_at IS NULL').bind(link.key, now, JSON.stringify(g.ready)));
          queued++;
        } else if (g.fresh) {
          writes.push(await outboxStmt(db, { schoolId, round, kind: 'family', linkKey: link.key, msisdn: g.msisdn, text: parentMoreText(schoolId, g.kids.filter((c) => g.fresh.includes(c.cls)), link.key, word), now, more: g.fresh.join(',') }));
          writes.push(famRound(JSON.stringify([...new Set([...g.told, ...g.fresh])].sort()), false));
          queued++; more++;
        } else if (g.fixOnly) {
          writes.push(famRound(JSON.stringify([...g.told].sort()), false));
        }
      }
      if (writes.length) await db.batch(writes);
    }
    const families = [...fam.values()].filter((kids) => kids.some((c) => goCls.has(c.cls))).length;
    return { ok: true, who: 'parents', queued, more, released: toRelease.length, done: group.length, left: Math.max(0, work.length - group.length), families };
  }
  throw new HttpError(400, 'BAD_WHO', 'Chagua walimu au wazazi.', 'who must be teachers or parents.');
}

/** The office: find a family's link by phone, end it, or move it to a new phone (the children's history stays: it is kept by student). */
export async function kaziFamilyLink(env, staff, body) {
  assertAdmin(staff);
  const schoolId = staff.schoolId; const db = env.DB; const now = nowOf(env);
  const ph = (x) => { const p = smsCore.normalizeTzPhone(s(x, 20)); if (p.status !== 'VALID') throw new HttpError(400, 'BAD_PHONE', 'Namba ya simu si sahihi.', 'Invalid phone.'); return p.msisdn; };
  const action = s(body.action, 10);
  if (action === 'name') return familyByName(env, staff, s(body.name, 60), now);
  if (action === 'nophone') return childrenWithoutPhone(env, staff, Number(body.year) || new Date(now + 3 * HOUR).getUTCFullYear());
  if (action === 'status') {
    const round = s(body.round, 60);
    if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
    return { ok: true, ...(await refreshKaziDelivery(env, { schoolId, round, before: Number(body.before) || now })) };
  }
  const phone = ph(body.phone);
  const liveOf = (msisdn) => db.prepare("SELECT * FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 AND phone = ?2 AND ended_at IS NULL AND expires_at > ?3 ORDER BY created_at LIMIT 1").bind(schoolId, msisdn, now).first();
  const view = (l) => l && ({ key: l.key, url: `https://${SITE}/kazi/?k=${l.key}`, phone: l.phone, children: JSON.parse(l.children || '[]').map((c) => ({ name: c.name, cls: c.cls })),
    createdAt: l.created_at, views: Number(l.views || 0), lastViewAt: l.last_view_at || null, endedAt: l.ended_at || null, endedBy: l.ended_by || null, expiresAt: l.expires_at });
  if (action === 'find') {
    const { results } = await db.prepare("SELECT * FROM kazi_links WHERE school_id = ?1 AND kind = 'family' AND is_test = 0 AND phone = ?2 ORDER BY created_at DESC LIMIT 10").bind(schoolId, phone).all();
    const links = (results || []).map(view);
    for (const l of links) l.sms = await smsStatusOf(db, schoolId, l.key);
    return { ok: true, links };
  }
  const old = await liveOf(phone);
  if (!old) throw new HttpError(404, 'NO_LINK', 'Namba hii haina kiungo kinachotumika.', 'No live family link for this phone.');
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  if (action === 'end') {
    await db.prepare('UPDATE kazi_links SET ended_at = ?2, ended_by = ?3, updated_at = ?2 WHERE key = ?1 AND ended_at IS NULL').bind(old.key, now, s(staff.email, 120)).run();
    return { ok: true, ended: view({ ...old, ended_at: now, ended_by: staff.email }) };
  }
  if (action === 'move') {
    const to = ph(body.newPhone);
    if (to === phone) throw new HttpError(400, 'SAME_PHONE', 'Namba mpya ni ile ile.', 'Same phone.');
    const had = await liveOf(to);
    const byId = new Map(JSON.parse((had && had.children) || '[]').map((c) => [c.studentId, c]));
    for (const c of JSON.parse(old.children || '[]')) if (!byId.has(c.studentId)) byId.set(c.studentId, c);
    const kids = JSON.stringify([...byId.values()]);
    const exp = Math.max(Number(old.expires_at), familyExpiry(env, now));
    let key;
    if (had) { key = had.key; await db.prepare('UPDATE kazi_links SET children = ?2, updated_at = ?3, expires_at = MAX(expires_at, ?4) WHERE key = ?1').bind(key, kids, now, exp).run(); }
    else {
      const hash = (await sha256Hex(`kazi|family|${schoolId}|${old.round}|${to}`)).slice(0, 32);
      const row = await db.prepare(`INSERT INTO kazi_links (key, school_id, round, kind, ref_hash, phone, children, is_test, created_at, updated_at, expires_at)
        VALUES (?1, ?2, ?3, 'family', ?4, ?5, ?6, 0, ?7, ?7, ?8)
        ON CONFLICT(school_id, round, kind, ref_hash) DO UPDATE SET children = excluded.children, ended_at = NULL, ended_by = NULL, updated_at = excluded.updated_at, expires_at = MAX(kazi_links.expires_at, excluded.expires_at)
        RETURNING key`).bind(newKey(), schoolId, old.round, hash, to, kids, now, exp).first();
      key = row.key;
    }
    // The rounds the old phone was told about count for the new link too: no SMS goes by itself; the office presses "Tuma SMS".
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO kazi_family_rounds (school_id, round, link_key, sms_at, sms_cls) SELECT school_id, round, ?2, sms_at, sms_cls FROM kazi_family_rounds WHERE school_id = ?3 AND link_key = ?1').bind(old.key, key, schoolId),
      db.prepare('UPDATE kazi_links SET ended_at = ?2, ended_by = ?3, updated_at = ?2 WHERE key = ?1 AND ended_at IS NULL').bind(old.key, now, s(`${staff.email} -> ${to.slice(0, 6)}***`, 120)),
    ]);
    // The school record still has the old number: the next homework SMS goes by the record, so it must be corrected there too.
    return { ok: true, ended: old.key, link: view(await db.prepare('SELECT * FROM kazi_links WHERE key = ?1').bind(key).first()),
      fixRecord: { children: JSON.parse(kids).map((c) => ({ name: c.name, cls: c.cls })), page: 'ToSchoolerp/admission.html', newPhone: to } };
  }
  if (action === 'sms') {
    // One SMS with the family's link, on the office's press only.
    const round = s(body.round, 60);
    if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
    await queueSms(db, { schoolId, round, kind: 'family', linkKey: old.key, msisdn: old.phone, text: parentText(schoolId, JSON.parse(old.children || '[]'), old.key, await roundWord(db, schoolId, round)), now, more: `office:${now}` });
    return { ok: true, queued: 1 };
  }
  throw new HttpError(400, 'BAD_ACTION', 'Kitendo hakijulikani.', 'action must be find, end, move or sms.');
}

/** The last homework SMS of a family link and what became of it. */
async function smsStatusOf(db, schoolId, key) {
  const o = await db.prepare("SELECT kind, round, status, result, retry, sent_at, created_at FROM kazi_outbox WHERE school_id = ?1 AND link_key = ?2 ORDER BY created_at DESC LIMIT 1").bind(schoolId, key).first();
  if (!o) return { state: 'none', text: 'Hakuna SMS bado' };
  const m = await db.prepare("SELECT status, failure_reason FROM messages WHERE school_id = ?1 AND ref = ?2 ORDER BY created_at DESC LIMIT 1").bind(schoolId, `kazi:${o.kind}:${key}`).first();
  if (o.status === 'failed') return { state: 'failed', text: o.result || 'Imeshindwa', at: o.created_at };
  if (o.status !== 'sent') return { state: 'waiting', text: 'Inasubiri kutumwa', at: o.created_at };
  if (m && m.status === 'delivered') return { state: 'delivered', text: 'Imefika', at: o.sent_at };
  if (m && m.status === 'failed') return { state: 'failed', text: 'Haikufika: ' + (m.failure_reason || ''), at: o.sent_at };
  return { state: 'sent', text: 'Imetumwa (haijajulikana kama imefika)', at: o.sent_at };
}
/** The office searches a child by name: class, the phones in the school record, the family link and its SMS. */
async function familyByName(env, staff, name, now) {
  const db = env.DB; const schoolId = staff.schoolId;
  const words = String(name || '').trim().toUpperCase().split(/\s+/).filter((w) => w.length >= 2).slice(0, 4);
  if (!words.length) throw new HttpError(400, 'NO_NAME', 'Andika angalau herufi 2 za jina.', 'Type at least 2 letters.');
  const like = words.map((_, i) => `UPPER(COALESCE(json_extract(brief, '$.fullName'), json_extract(brief, '$.name'), '')) LIKE ?${i + 2}`).join(' AND ');
  const { results } = await db.prepare(`SELECT student_id, year, brief FROM st_snapshots WHERE school_id = ?1 AND brief IS NOT NULL AND ${like}
    AND year = (SELECT MAX(year) FROM st_snapshots t WHERE t.school_id = ?1 AND t.student_id = st_snapshots.student_id AND t.year <= ?${words.length + 2}) LIMIT 20`)
    .bind(schoolId, ...words.map((w) => `%${w}%`), new Date(now + 3 * HOUR).getUTCFullYear()).all();
  const children = [];
  for (const r of results || []) {
    const b = JSON.parse(r.brief);
    const { results: ls } = await db.prepare(`SELECT l.* FROM kazi_links l, json_each(l.children) j WHERE l.school_id = ?1 AND l.kind = 'family' AND l.is_test = 0
      AND json_extract(j.value, '$.studentId') = ?2 ORDER BY l.ended_at IS NOT NULL, l.created_at DESC LIMIT 5`).bind(schoolId, r.student_id).all();
    const links = [];
    for (const l of ls || []) links.push({ key: l.key, url: `https://${SITE}/kazi/?k=${l.key}`, phone: l.phone, endedAt: l.ended_at || null, views: Number(l.views || 0), sms: await smsStatusOf(db, schoolId, l.key) });
    children.push({ studentId: r.student_id, name: b.fullName || b.name || '', cls: canonClass(b.cls) || b.cls || '', year: Number(r.year), phones: b.phones || [], links });
  }
  return { ok: true, children };
}
/** Children of a year whose school record has no valid phone: no homework SMS can reach them. */
async function childrenWithoutPhone(env, staff, year) {
  const { results } = await env.DB.prepare("SELECT student_id, brief FROM st_snapshots WHERE school_id = ?1 AND year = ?2 AND brief IS NOT NULL").bind(staff.schoolId, year).all();
  const by = new Map();
  for (const r of results || []) {
    const b = JSON.parse(r.brief);
    if (Array.isArray(b.phones) && b.phones.length) continue;
    const cls = canonClass(b.cls) || String(b.cls || 'Bila darasa');
    if (!by.has(cls)) by.set(cls, []);
    by.get(cls).push({ studentId: r.student_id, name: b.fullName || b.name || '' });
  }
  const classes = [...by.entries()].sort((a, b) => classRank(a[0]) - classRank(b[0])).map(([cls, kids]) => ({ cls, children: kids.sort((x, y) => x.name.localeCompare(y.name)) }));
  return { ok: true, year, total: classes.reduce((t, c) => t + c.children.length, 0), classes };
}

const maskPhone = (m) => (m ? `0${String(m).slice(3, 6)} *** ${String(m).slice(-3)}` : '');
/** "Jaribu tena": only the failed SMS chosen (or all failed of the round) go back to the queue, each with a new gateway seed. */
export async function kaziRetry(env, staff, body) {
  assertAdmin(staff);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const ids = Array.isArray(body.ids) ? body.ids.map((x) => s(x, 64)).filter(Boolean).slice(0, 500) : null;
  // Each failed SMS follows a number change (new number, the family's link that works now), like "Jaribu tena"
  // in Hawajapata SMS; one whose family link no longer works, or whose phone already has it, is left out.
  const db = env.DB; const schoolId = staff.schoolId;
  const { results } = await db.prepare(`SELECT id, msisdn, text, created_at FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND status = 'failed'
    AND (?3 IS NULL OR id IN (SELECT value FROM json_each(?3)))`).bind(schoolId, round, ids ? JSON.stringify(ids) : null).all();
  let queued = 0; let noLink = 0; let already = 0; let moved = 0;
  for (const o of results || []) {
    const to = await targetOf(db, schoolId, o.msisdn, o.created_at);
    const fresh = await freshText(db, schoolId, o.text, to);
    if (fresh.dead) { noLink++; continue; }
    const last = await db.prepare("SELECT id, campaign_id, created_at, text_hash, text FROM messages WHERE school_id = ?1 AND msisdn = ?2 AND ref LIKE 'kazi:%' ORDER BY created_at DESC LIMIT 1").bind(schoolId, o.msisdn).first();
    if (await alreadyGot(db, schoolId, to, last || { id: '', campaign_id: '', created_at: o.created_at, text_hash: await sha256Hex(o.text), text: o.text }, fresh.text)) { already++; continue; }
    const r = await db.prepare(`UPDATE kazi_outbox SET status = 'pending', retry = retry + 1, tries = 0, result = NULL, sent_at = NULL, msisdn = ?3, text = ?4
      WHERE id = ?1 AND school_id = ?2 AND status = 'failed'`).bind(o.id, schoolId, to, fresh.text).run();
    if (Number(r.meta && r.meta.changes || 0)) { queued++; if (to !== o.msisdn) moved++; }
  }
  return { ok: true, queued, moved, noLink, already };
}

/** Sends a few queued SMS. Safe to call again and again, also from two places at once (the card and the cron):
 *  each request first CLAIMS its SMS in one statement (status 'sending'), so no two requests take the same one,
 *  and each SMS has its own idempotency seed at the gateway. */
export async function kaziPump(env, schoolId, round, actor, limit = PUMP_BATCH) {
  const db = env.DB; const t0 = Date.now();
  const where = `(?1 = '' OR school_id = ?1) AND (?2 = '' OR round = ?2)`;
  const claimed = await db.prepare(`UPDATE kazi_outbox SET status = 'sending', tries = tries + 1, sent_at = ?3
    WHERE id IN (SELECT id FROM kazi_outbox WHERE ${where} AND tries < 6 AND (status IN ('pending', 'held') OR (status = 'sending' AND sent_at < ?4))
      ORDER BY created_at, id LIMIT ${Math.max(1, Math.min(50, Number(limit) || PUMP_BATCH))})
    RETURNING *`).bind(schoolId || '', round || '', t0, t0 - PUMP_LEASE_MS).all();
  const mine = (claimed.results || []).sort((a, b) => a.created_at - b.created_at || String(a.id).localeCompare(String(b.id)));
  const out = { sent: 0, failed: 0, held: 0, claimed: mine.length, left: 0 };
  const back = [];
  for (const m of mine) {
    if (Date.now() - t0 > PUMP_BUDGET_MS) { back.push(m.id); continue; }
    let r;
    try {
      r = await sendOneSms(env, { schoolId: m.school_id, msisdn: m.msisdn, text: m.text, ref: `kazi:${m.kind}:${m.link_key}`, seed: Number(m.retry) ? `kazi|${m.id}|r${m.retry}` : `kazi|${m.id}`,
        actor: actor || 'auto:kazi', purpose: 'other', name: m.kind === 'family' ? 'Kazi ya likizo: wazazi' : 'Kazi ya likizo: walimu', refPrefix: 'kazi', perPhoneDay: 6 });
    } catch (e) { r = { held: String(e && e.message || e).slice(0, 80) }; }
    const status = r.held ? 'held' : (r.status === 'sent' || r.status === 'done' || r.status === 'accepted') ? 'sent' : 'failed';
    out[status]++;
    // A held SMS (no balance, daily limit, gateway unsure) waits without using up its tries.
    await db.prepare(`UPDATE kazi_outbox SET status = ?2, result = ?3, sent_at = ?4, tries = tries - ?5 WHERE id = ?1 AND status = 'sending'`)
      .bind(m.id, status, String(r.held || r.status || ''), status === 'sent' ? Date.now() : null, status === 'held' ? 1 : 0).run();
  }
  if (back.length) await db.prepare(`UPDATE kazi_outbox SET status = 'pending', tries = tries - 1, sent_at = NULL WHERE status = 'sending' AND id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(back)).run();
  const { results } = await db.prepare(`SELECT kind, status, tries < 6 AS live, COUNT(*) AS n FROM kazi_outbox WHERE ${where} GROUP BY kind, status, live`).bind(schoolId || '', round || '').all();
  const tally = (pred) => (results || []).filter(pred).reduce((t, x) => t + Number(x.n), 0);
  const waiting = (x) => Number(x.live) === 1 && (x.status === 'pending' || x.status === 'held' || x.status === 'sending');
  out.left = tally(waiting);
  out.inflight = tally((x) => x.status === 'sending');
  const fam = (x) => x.kind === 'family';
  out.family = { total: tally(fam), sent: tally((x) => fam(x) && x.status === 'sent'), failed: tally((x) => fam(x) && x.status === 'failed'),
    held: tally((x) => fam(x) && x.status === 'held'), waiting: tally((x) => fam(x) && waiting(x)) };
  out.all = { total: tally(() => true), sent: tally((x) => x.status === 'sent') };
  return out;
}
export async function kaziPumpStaff(env, staff, body) {
  assertAdmin(staff);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  return { ok: true, ...(await kaziPump(env, staff.schoolId, round, staff.email)) };
}

/** A full test with copies of real papers: one teacher link and one family link (two made-up children), both to a test number. */
export async function kaziTest(env, staff, body) {
  assertAdmin(staff);
  const schoolId = staff.schoolId; const db = env.DB; const now = nowOf(env);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  if (isSecretRound(round)) throw new HttpError(403, 'SECRET', 'Mtihani hautumwi kwa simu.', 'An exam is never sent to a phone.');
  const allowed = String(env.KAZI_TEST_PHONES || '').split(/[,\s]+/).map((p) => smsCore.normalizeTzPhone(p)).filter((p) => p.status === 'VALID').map((p) => p.msisdn);
  const phone = smsCore.normalizeTzPhone(s(body.phone, 20));
  if (phone.status !== 'VALID' || !allowed.includes(phone.msisdn)) throw new HttpError(403, 'NOT_TEST_PHONE', 'Namba hii si ya majaribio.', 'Phone is not in KAZI_TEST_PHONES.');
  const ids = (Array.isArray(body.papers) ? body.papers : []).map((x) => s(x, 80)).filter((x) => ID_RE.test(x)).slice(0, 6);
  const src = (await papersOf(db, schoolId, round)).filter((p) => ids.includes(p.id) && !p.source_id);
  if (!src.length) throw new HttpError(404, 'NO_PAPERS', 'Chagua kazi za kujaribu.', 'No papers.');
  const testRound = `${round}-jaribio`;
  const names = ['Amani', 'Neema', 'Baraka', 'Zawadi', 'Imani', 'Upendo'];
  const kids = src.map((p, i) => ({ studentId: `jaribio-${i + 1}`, name: names[i % names.length], cls: p.cls }));
  const stmts = [];
  for (const p of src) {
    stmts.push(db.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, source_id, status, teacher_ids, teacher_sms_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12, 'waiting', ?13, ?14, ?14, ?14)
      ON CONFLICT(school_id, id) DO UPDATE SET paper = excluded.paper, original = excluded.original, status = 'waiting', released_at = NULL, decided_at = NULL, return_reason = NULL, updated_at = excluded.updated_at`)
      .bind(schoolId, `${p.id}~jaribio`, testRound, p.kind, p.year, p.cls, p.subject, p.subject_key, p.title, p.language, p.paper, p.id,
        JSON.stringify([{ id: 'jaribio', name: 'Jaribio', phone: phone.msisdn }]), now));
    stmts.push(db.prepare('DELETE FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2').bind(schoolId, `${p.id}~jaribio`));
  }
  await db.batch(stmts);
  const exp = now + 30 * DAY;
  const t = await upsertLink(db, { schoolId, round: testRound, kind: 'teacher', ref: 'jaribio', owner: 'jaribio', name: 'Jaribio', phone: phone.msisdn, isTest: true, expiresAt: exp, now });
  const f = await upsertLink(db, { schoolId, round: testRound, kind: 'family', ref: `jaribio:${phone.msisdn}`, phone: phone.msisdn, children: kids, isTest: true, expiresAt: exp, now });
  const tw = wordOf(await schoolSettings(db, schoolId), src[0].kind || 'holiday', 'sw');
  await queueSms(db, { schoolId, round: testRound, kind: 'teacher', linkKey: t.key, msisdn: phone.msisdn, text: teacherText(schoolId, 'Jaribio', t.key, false, tw), now });
  await queueSms(db, { schoolId, round: testRound, kind: 'family', linkKey: f.key, msisdn: phone.msisdn, text: parentText(schoolId, kids, f.key, tw), now: now + 1 });
  await db.prepare('UPDATE kazi_links SET sms_at = ?2 WHERE key IN (?1, ?3)').bind(t.key, now, f.key).run();
  const sent = await kaziPump(env, schoolId, testRound, staff.email);
  return { ok: true, round: testRound, teacherKey: t.key, familyKey: f.key, sms: sent };
}

// ------------------------------------------------------------------ cron: second SMS, "no answer"
export async function runKazi(env, now = nowOf(env)) {
  const db = env.DB;
  const out = { reminders: 0, noAnswer: 0, pumped: null };
  let rows;
  try {
    rows = (await db.prepare("SELECT * FROM kazi_papers WHERE status = 'waiting' AND source_id IS NULL AND teacher_sms_at IS NOT NULL").all()).results || [];
  } catch (_) { return out; } // tables not created yet
  const settings = new Map();
  for (const p of rows) {
    const k = `${p.school_id}|${p.round}`;
    if (!settings.has(k)) settings.set(k, await settingsOf(db, p.school_id, p.round));
    const st = settings.get(k);
    if (st.stopped) continue;
    const ss = await schoolSettings(db, p.school_id);
    const wait = Number(st.reminderHours || 2) * HOUR;
    if (!p.reminder_at && now - Number(p.teacher_sms_at) >= wait && !isNight(now, ss.night)) {
      const teachers = JSON.parse(p.teacher_ids || '[]');
      for (const t of teachers) {
        if (!t.phone) continue;
        const link = await db.prepare("SELECT key FROM kazi_links WHERE school_id = ?1 AND round = ?2 AND kind = 'teacher' AND owner = ?3").bind(p.school_id, p.round, t.id).first();
        if (!link) continue;
        // One reminder per teacher and day, whatever the number of papers.
        const day = new Date(now + EAT).toISOString().slice(0, 10);
        const id = (await sha256Hex(`kazi-rem|${p.school_id}|${p.round}|${link.key}|${day}`)).slice(0, 40);
        await db.prepare(`INSERT INTO kazi_outbox (id, school_id, round, kind, link_key, msisdn, text, status, created_at) VALUES (?1, ?2, ?3, 'reminder', ?4, ?5, ?6, 'pending', ?7) ON CONFLICT(id) DO NOTHING`)
          .bind(id, p.school_id, p.round, link.key, t.phone, teacherText(p.school_id, t.name || 'Mwalimu', link.key, true, wordOf(ss, p.kind, 'sw')), now).run();
      }
      await db.prepare('UPDATE kazi_papers SET reminder_at = ?3 WHERE school_id = ?1 AND id = ?2').bind(p.school_id, p.id, now).run();
      out.reminders++;
    } else if (p.reminder_at && !Number(p.no_answer) && now - Number(p.reminder_at) >= wait) {
      await db.prepare('UPDATE kazi_papers SET no_answer = 1 WHERE school_id = ?1 AND id = ?2').bind(p.school_id, p.id).run();
      out.noAnswer++;
    }
  }
  out.banks = await runBanks(env, now).catch(() => null);
  out.friday = await runFriday(env, now).catch(() => null);
  out.calendar = await runNextCalendar(env, now).catch((err) => { console.log('calendar ask error', String((err && err.message) || err)); return null; });
  out.exams = await runExams(env, now).catch((err) => { console.log('exams error', String((err && err.message) || err)); return null; });
  out.auto = await runAutoParents(env, now).catch(() => null);
  // Automatic SMS (second SMS, leftovers of a pressed button) never in a school's night hours.
  try {
    const { results: waiting } = await db.prepare("SELECT DISTINCT school_id FROM kazi_outbox WHERE status IN ('pending', 'held', 'sending') AND tries < 6").all();
    for (const w of waiting || []) {
      const ss = await schoolSettings(db, w.school_id);
      if (isNight(now, ss.night)) continue;
      const r = await kaziPump(env, w.school_id, '', 'auto:kazi', 20).catch(() => null);
      if (r) out.pumped = { sent: ((out.pumped && out.pumped.sent) || 0) + (r.sent || 0), failed: ((out.pumped && out.pumped.failed) || 0) + (r.failed || 0) };
    }
  } catch (_) { /* next time */ }
  return out;
}

/** "Send to parents by itself" (A7): only for a school that turned it on, at its hour, never at night, never a returned paper.
 *  Approved papers and papers whose teacher did not answer the second SMS go to parents; families already told get nothing. */
async function runAutoParents(env, now) {
  const db = env.DB; const out = { schools: 0, queued: 0 };
  const { results } = await db.prepare("SELECT school_id FROM kazi_rounds WHERE round = 'kazi-school' AND settings LIKE '%\"on\":true%'").all();
  for (const r of results || []) {
    const schoolId = r.school_id;
    const ss = await schoolSettings(db, schoolId);
    if (!autoHourNow(ss, now)) continue;
    out.schools++;
    const { results: rounds } = await db.prepare(`SELECT round, MAX(CASE WHEN released_at IS NULL AND status != 'returned' AND (status = 'approved' OR (status = 'waiting' AND no_answer = 1)) THEN 1 ELSE 0 END) AS fresh,
      MAX(CASE WHEN released_by LIKE 'auto:%' AND released_at >= ?2 THEN 1 ELSE 0 END) AS today
      FROM kazi_papers WHERE school_id = ?1 AND source_id IS NULL GROUP BY round`).bind(schoolId, now - 2 * HOUR).all();
    const staff = { schoolId, email: `auto:SoMAp kwa yenyewe (saa ${ss.auto.hour})`, isAuto: true, belongs: true };
    for (const rd of rounds || []) {
      if (!Number(rd.fresh) && !Number(rd.today)) continue;
      const st = await settingsOf(db, schoolId, rd.round);
      if (st.stopped || (st.closesAt && now >= st.closesAt)) continue;
      let queued = 0;
      for (let i = 0; i < 15; i++) {
        let res;
        try { res = await kaziSend(env, staff, { round: rd.round, who: 'parents', confirm: true }, env.FIREBASE_SERVICE_ACCOUNT ? createFirebaseReader(env) : null); } catch (_) { break; }
        queued += res.queued; if (!res.left) break;
      }
      if (queued) { out.queued += queued; await logPress(db, schoolId, { email: `SoMAp kwa yenyewe (saa ${ss.auto.hour})` }, `Tuma kwa wazazi · ${rd.round} (kwa yenyewe, SMS ${queued})`, now).catch(() => null); }
    }
  }
  return out;
}

// ------------------------------------------------------------------ teacher page
// The school office (link kind 'office': may change answers and notes, never approve) and a review link
// (kind 'review': read only, 24 hours) see every paper of the round; a teacher sees only their own.
const STAFF_KINDS = ['office', 'review'];
async function teacherPapers(db, link) {
  const { results } = await db.prepare('SELECT * FROM kazi_papers WHERE school_id = ?1 AND round = ?2').bind(link.school_id, link.round).all();
  return (results || []).filter((p) => (STAFF_KINDS.includes(link.kind) ? !p.source_id : JSON.parse(p.teacher_ids || '[]').some((t) => t.id === link.owner)))
    .sort((a, b) => classRank(a.cls) - classRank(b.cls) || a.subject.localeCompare(b.subject));
}

async function teacherView(env, link, now) {
  const db = env.DB;
  const papers = await teacherPapers(db, link);
  const pics = await pictureIdsFor(db, link.school_id, papers);
  const st = await settingsOf(db, link.school_id, link.round.replace(/-jaribio$/, ''));
  const ss = await schoolSettings(db, link.school_id);
  const ids = papers.map((p) => p.id);
  const fridays = new Map();
  for (const p of papers) { let pp; try { pp = JSON.parse(p.paper); } catch (_) { pp = null; } if (pp && pp.friday) fridays.set(p.id, await fridayChoices(db, link.school_id, p, pp).catch(() => null)); }
  const { results: atts } = ids.length ? await db.prepare('SELECT * FROM kazi_attempts WHERE school_id = ?1 AND paper_id IN (SELECT value FROM json_each(?2))').bind(link.school_id, JSON.stringify(ids)).all() : { results: [] };
  return {
    ok: true, school: schoolSms(link.school_id), schoolId: link.school_id, letterhead: letterhead(link.school_id), mode: link.kind, expiresAt: Number(link.expires_at),
    teacher: link.name || '', test: Boolean(Number(link.is_test)), settings: { closesAt: st.closesAt, showAnswers: st.showAnswers }, words: wordsFor(ss, 'en'),
    kindWord: wordOf(ss, (papers[0] && papers[0].kind) || 'holiday', 'en'),
    papers: papers.map((p) => {
      const paper = JSON.parse(p.paper);
      const picIds = pics.get(p.source_id || p.id) || new Map();
      const mine = (atts || []).filter((a) => a.paper_id === p.id);
      const sent = mine.filter((a) => a.sent_at);
      const wrong = new Map();
      const waiting = [];
      for (const a of sent) {
        for (const i of JSON.parse(a.items || '[]')) {
          if (!i.correct) wrong.set(i.n, (wrong.get(i.n) || 0) + 1);
          if (i.needsTeacher) waiting.push({ studentId: a.student_id, name: a.name, n: i.n, marks: i.marks, given: (JSON.parse(a.answers || '{}'))[i.n] ?? '' });
        }
      }
      const avg = sent.length ? Math.round(sent.reduce((t, a) => t + (a.total ? (a.score * 100) / a.total : 0), 0) / sent.length) : null;
      return {
        id: p.id, cls: p.cls, subject: p.subject, title: paper.title || p.title, language: paper.language || p.language, status: p.status,
        friday: fridays.get(p.id) || null,
        returnReason: p.return_reason || null, decidedAt: p.decided_at, totalMarks: totalOf(paper), parentNote: paper.parentNote || null,
        asAcademic: JSON.parse(p.teacher_ids || '[]').some((t) => t.academic && t.id === link.owner),
        checkers: STAFF_KINDS.includes(link.kind) ? JSON.parse(p.teacher_ids || '[]').map((t) => t.name + (t.academic ? ' (academic)' : '')) : undefined,
        bookTest: STAFF_KINDS.includes(link.kind) && typeof paper.bookTest === 'string' && paper.bookTest.startsWith('pic:') && picIds.get(paper.bookTest.slice(4)) ? `pic:${picIds.get(paper.bookTest.slice(4))}` : null,
        questions: withPictureIds(paper.questions || [], picIds).map((q) => ({ n: q.n, section: q.section, text: q.text, passage: q.passage || null, figure: q.figure || null,
          marks: q.marks, input: q.input, scheme: q.scheme, learn: q.learn || '', source: q.source, removed: Boolean(q.removed) })),
        scale: scaleOf(p.cls, paper, totalOf(paper), ss.formats), minus: needsMinus(p.cls, active(paper)),
        results: { started: mine.length, finished: sent.length, average: avg,
          hardest: [...wrong.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, k]) => ({ n, wrong: k })),
          children: sent.map((a) => ({ studentId: a.student_id, name: a.name, score: a.score, total: a.total })).sort((a, b) => b.score - a.score),
          waiting },
      };
    }),
  };
}

export async function getTeacher(request, env, ctx) {
  const key = s(new URL(request.url).searchParams.get('k'), 20);
  const link = await guardedLink(request, env, ctx, key, ['teacher', ...STAFF_KINDS]);
  const now = nowOf(env);
  countView(env, ctx, key, now);
  const [view, pupils] = await Promise.all([link.round === BANK_ROUND ? bankTeacherView(env, link, now) : teacherView(env, link, now), teacherPupils(env, link, now).catch(() => null)]);
  // The teacher's own pupils (homework, practice, average by subject, weakest topics): teacher links only, never the office links.
  if (pupils) view.pupils = pupils;
  return json(view, 200, PUBLIC_HEADERS);
}

async function ownPaper(db, link, paperId) {
  const p = await db.prepare('SELECT * FROM kazi_papers WHERE school_id = ?1 AND id = ?2 AND round = ?3').bind(link.school_id, s(paperId, 80), link.round).first();
  if (!p || (link.kind === 'office' ? p.source_id : !JSON.parse(p.teacher_ids || '[]').some((t) => t.id === link.owner))) throw new HttpError(404, 'NO_PAPER', 'Kazi hii si yako.', 'This paper is not one of yours.');
  return p;
}

async function remarkAll(db, schoolId, paperId, paper) {
  const { results } = await db.prepare('SELECT * FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2 AND sent_at IS NOT NULL').bind(schoolId, paperId).all();
  const stmts = (results || []).map((a) => {
    const r = scoreOf(paper, JSON.parse(a.answers || '{}'), JSON.parse(a.teacher_marks || '{}'));
    return db.prepare('UPDATE kazi_attempts SET items = ?4, score = ?5, total = ?6 WHERE school_id = ?1 AND paper_id = ?2 AND student_id = ?3')
      .bind(schoolId, paperId, a.student_id, JSON.stringify(r.items), r.score, r.total);
  });
  if (stmts.length) await db.batch(stmts);
}

/** One change by a teacher (or the office) to one question: the same rules for papers and question banks. */
export function applyEdit(q, body) {
  const op = s(body.op, 10);
  let input = q.input;
  if (input.type === 'parts' && (op === 'answer' || op === 'accept')) {
    const i = Number(body.part);
    if (!Number.isInteger(i) || !input.parts[i]) throw new HttpError(400, 'BAD_PART', 'Chagua sehemu ya swali.', 'Choose a part of the question.');
    input = input.parts[i];
  }
  const value = s(body.value, 200);
  if (op === 'learn') {
    const t = s(body.value, 400);
    if (t.length < 5) throw new HttpError(400, 'EMPTY', 'Andika maelezo.', 'Please write the comment.');
    q.learn = t;
  } else if (op === 'remove') q.removed = true;
  else if (op === 'restore') delete q.removed;
  else if (op === 'answer') {
    if (!value) throw new HttpError(400, 'EMPTY', 'Andika jibu.', 'Please write the answer.');
    if (input.type === 'choice') {
      if (!(input.options || []).some((o) => String(o.key) === value)) throw new HttpError(400, 'BAD_OPTION', 'Chagua moja ya majibu yaliyopo.', 'Choose one of the options.');
      input.answer = value;
    } else if (input.type === 'number') {
      const n = marker.toNumber(value);
      if (n === null) throw new HttpError(400, 'NOT_NUMBER', 'Jibu liwe namba.', 'The answer must be a number.');
      input.answer = n;
    } else if (input.type === 'list') {
      const nums = value.split(/[,;\s]+/).filter(Boolean).map(marker.toNumber);
      if (!nums.length || nums.includes(null)) throw new HttpError(400, 'NOT_LIST', 'Andika namba zikitenganishwa kwa koma.', 'Write the numbers separated by commas.');
      input.answer = nums;
    } else {
      input.accept = [value, ...(input.accept || []).filter((a) => a !== value)].slice(0, 12);
    }
    q.scheme = s(body.scheme, 300) || q.scheme;
  } else if (op === 'accept') {
    if (!['text', 'fraction', 'time'].includes(input.type)) throw new HttpError(400, 'NO_ALTERNATIVE', 'Swali hili lina jibu moja tu.', 'This question has only one right answer.');
    if (!value) throw new HttpError(400, 'EMPTY', 'Andika jibu jingine.', 'Please write the answer.');
    if (!(input.accept || []).includes(value)) input.accept = [...(input.accept || []), value].slice(0, 12);
  } else throw new HttpError(400, 'BAD_OP', 'Kitendo hakijulikani.', 'Unknown action.');
  if (!q.removed && !selfCheck(q.input)) throw new HttpError(400, 'SELF_CHECK', 'Jibu hilo haliwezi kusahihishwa na simu. Liandike tena.', 'The phone cannot mark this answer as right. Please write it again.');
}

export async function editTeacher(request, env, ctx, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key, ['teacher', 'office']);
  const db = env.DB; const now = nowOf(env);
  if (link.round === BANK_ROUND) return json(await editBank(env, link, body, now), 200, PUBLIC_HEADERS);
  const p = await ownPaper(db, link, body.paperId);
  const paper = JSON.parse(p.paper);
  const q = (paper.questions || []).find((x) => Number(x.n) === Number(body.n));
  if (!q) throw new HttpError(404, 'NO_QUESTION', 'Swali halipo.', 'Question not found.');
  applyEdit(q, body);
  if (!active(paper).length) throw new HttpError(400, 'EMPTY_PAPER', 'Kazi haiwezi kubaki bila swali.', 'A paper cannot be left with no questions.');
  paper.totalMarks = totalOf(paper);
  const txt = JSON.stringify(paper);
  await db.prepare('UPDATE kazi_papers SET paper = ?3, updated_at = ?4 WHERE school_id = ?1 AND id = ?2').bind(link.school_id, p.id, txt, now).run();
  await remarkAll(db, link.school_id, p.id, paper);
  if (isSecretRound(p.round)) {
    // An exam changed after an approval is approved again: always by the academic teacher, and by the teacher when the office changed it.
    await db.batch([db.prepare(`UPDATE kazi_rounds SET settings = json_remove(settings, '$.ok."' || ?3 || '"') WHERE school_id = ?1 AND round = ?2`).bind(link.school_id, p.round, p.id),
      db.prepare("UPDATE kazi_papers SET status = 'waiting' WHERE school_id = ?1 AND id = ?2 AND status = 'approved' AND ?3 = 'office'").bind(link.school_id, p.id, link.kind)]);
  }
  return json(await teacherView(env, link, now), 200, PUBLIC_HEADERS);
}

export async function decideTeacher(request, env, ctx, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key, 'teacher');
  const db = env.DB; const now = nowOf(env);
  if (link.round === BANK_ROUND) return json(await decideBank(env, link, body, now), 200, PUBLIC_HEADERS);
  const p = await ownPaper(db, link, body.paperId);
  const decision = s(body.decision, 10);
  if (decision === 'approve') {
    if (p.status === 'approved') return json(await teacherView(env, link, now), 200, PUBLIC_HEADERS);
    // A test copy goes to its test family at once; a real paper waits for "Tuma kwa wazazi" (or is already out).
    await db.prepare(`UPDATE kazi_papers SET status = 'approved', decided_by = ?3, decided_at = ?4, return_reason = NULL, updated_at = ?4,
      released_at = CASE WHEN source_id IS NOT NULL OR released_at IS NOT NULL THEN COALESCE(released_at, ?4) ELSE NULL END WHERE school_id = ?1 AND id = ?2`)
      .bind(link.school_id, p.id, `teacher:${link.owner}`, now).run();
  } else if (decision === 'other') {
    // A weekend paper (by itself): the teacher said No and chose another topic.
    await fridayOther(env, link, p, body.topic, now);
  } else if (decision === 'return') {
    const reason = s(body.reason, 500);
    if (reason.length < 3) throw new HttpError(400, 'NO_REASON', 'Andika sababu ya kurudisha.', 'Please write the reason.');
    await db.prepare(`UPDATE kazi_papers SET status = 'returned', return_reason = ?3, decided_by = ?4, decided_at = ?5, updated_at = ?5 WHERE school_id = ?1 AND id = ?2`)
      .bind(link.school_id, p.id, reason, `teacher:${link.owner}`, now).run();
  } else throw new HttpError(400, 'BAD_DECISION', 'Chagua Idhinisha, Mada nyingine au Rudisha.', 'Choose Approve, Other topic or Return.');
  return json(await teacherView(env, link, now), 200, PUBLIC_HEADERS);
}

export async function markTeacher(request, env, ctx, body) {
  const key = s(body.k, 20);
  const link = await guardedLink(request, env, ctx, key, 'teacher');
  const db = env.DB; const now = nowOf(env);
  const p = await ownPaper(db, link, body.paperId);
  const paper = JSON.parse(p.paper);
  const q = active(paper).find((x) => Number(x.n) === Number(body.n));
  if (!q) throw new HttpError(404, 'NO_QUESTION', 'Swali halipo.', 'Question not found.');
  const got = Number(body.got);
  if (!Number.isFinite(got) || got < 0 || got > Number(q.marks)) throw new HttpError(400, 'BAD_MARKS', `Alama ziwe kati ya 0 na ${q.marks}.`, `Marks must be between 0 and ${q.marks}.`);
  const a = await db.prepare('SELECT * FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2 AND student_id = ?3 AND sent_at IS NOT NULL').bind(link.school_id, p.id, s(body.studentId, 64)).first();
  if (!a) throw new HttpError(404, 'NO_ATTEMPT', 'Mtoto huyu hajatuma kazi hii.', 'This child has not sent this paper.');
  const tm = { ...JSON.parse(a.teacher_marks || '{}'), [q.n]: got };
  const r = scoreOf(paper, JSON.parse(a.answers || '{}'), tm);
  await db.prepare('UPDATE kazi_attempts SET teacher_marks = ?4, items = ?5, score = ?6, total = ?7, changed_at = ?8 WHERE school_id = ?1 AND paper_id = ?2 AND student_id = ?3')
    .bind(link.school_id, p.id, a.student_id, JSON.stringify(tm), JSON.stringify(r.items), r.score, r.total, now).run();
  return json(await teacherView(env, link, now), 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ family page
async function familyPapers(db, link) {
  const kids = JSON.parse(link.children || '[]');
  const years = await classByYear(db, link.school_id, kids);
  const r = familyRoundSql(link);
  const { results } = await db.prepare(`SELECT * FROM kazi_papers WHERE school_id = ?1 AND ${r.sql}`).bind(link.school_id, r.arg).all();
  // A paper is the child's when it is for the child's class in the paper's own year.
  const mine = (results || []).filter((p) => kids.some((c) => classIn(years, c, p.year) === p.cls));
  const forChild = (c, list) => list.filter((p) => classIn(years, c, p.year) === p.cls);
  return { kids, years, forChild, withPapers: new Set(kids.filter((c) => forChild(c, mine).length).map((c) => c.studentId)),
    papers: mine.filter((p) => p.released_at && p.status !== 'returned' && !isSecretRound(p.round)).sort((a, b) => (Number(b.year) - Number(a.year)) || a.subject.localeCompare(b.subject)) };
}
/** Settings and open/closed of every round among these papers. */
async function roundsOpen(db, schoolId, papers, now) {
  const out = new Map();
  for (const round of new Set(papers.map((p) => p.round))) {
    const st = await settingsOf(db, schoolId, round.replace(/-jaribio$/, ''));
    out.set(round, { st, open: roundOpen(st, now), show: answersVisible(st, now) });
  }
  return out;
}

/** A topic's name from a section heading ("SECTION A: Fractions" -> "Fractions"). */
const topicOf = (q) => (q && q.section ? String(q.section).replace(/^\s*(section|unit|part)\s+[\w\d]+\s*[:.-]\s*/i, '').trim() : '');
/**
 * "My progress" of one child: every finished piece of work (any round), its mark, a graph by subject, what to praise
 * and what to practise. Only this child's own work: no positions, nobody else.
 */
function progressOf(child, papers, attOf) {
  const work = [];
  const subj = new Map();
  for (const p of papers) {
    const a = attOf.get(`${p.id}|${child.studentId}`);
    if (!a || !a.sent_at || !Number(a.total)) continue;
    const paper = JSON.parse(p.paper);
    const pct = Math.round((Number(a.score) * 100) / Number(a.total));
    const practice = p.kind === 'practice';
    work.push({ paperId: p.id, subject: p.subject, kind: p.kind, practice, title: p.title, at: Number(a.sent_at), percent: pct, year: Number(p.year) });
    if (!subj.has(p.subject)) subj.set(p.subject, { subject: p.subject, points: [], topics: new Map() });
    const S = subj.get(p.subject);
    S.points.push({ at: Number(a.sent_at), percent: pct, practice });
    const byN = new Map(active(paper).map((q) => [q.n, q]));
    for (const i of JSON.parse(a.items || '[]')) {
      const t = topicOf(byN.get(i.n)); if (!t || i.needsTeacher) continue;
      if (!S.topics.has(t)) S.topics.set(t, { got: 0, marks: 0 });
      const x = S.topics.get(t); x.got += Number(i.got || 0); x.marks += Number(i.marks || 0);
    }
  }
  work.sort((a, b) => b.at - a.at);
  const avg = (list) => (list.length ? Math.round(list.reduce((t, w) => t + w.percent, 0) / list.length) : null);
  const homework = work.filter((w) => !w.practice); const practice = work.filter((w) => w.practice);
  const subjects = [...subj.values()].map((S) => {
    const topics = [...S.topics.entries()].filter(([, x]) => x.marks >= 2).map(([topic, x]) => ({ topic, percent: Math.round((x.got * 100) / x.marks) }));
    return { subject: S.subject, average: avg(S.points.filter((p) => !p.practice)), practiceAverage: avg(S.points.filter((p) => p.practice)), points: S.points.sort((a, b) => a.at - b.at),
      praise: topics.filter((t) => t.percent >= 80).sort((a, b) => b.percent - a.percent).slice(0, 4).map((t) => t.topic),
      practise: topics.filter((t) => t.percent < 60).sort((a, b) => a.percent - b.percent).slice(0, 4).map((t) => t.topic) };
  }).sort((a, b) => a.subject.localeCompare(b.subject));
  return { done: homework.length, average: avg(homework), practiceDone: practice.length, practiceAverage: avg(practice),
    spark: homework.slice(0, 8).reverse().map((w) => w.percent), work, subjects };
}

async function familyView(env, link, now) {
  const db = env.DB;
  const { kids, papers, withPapers, forChild, years } = await familyPapers(db, link);
  const st = await settingsOf(db, link.school_id, link.round.replace(/-jaribio$/, ''));
  const open = roundOpen(st, now);
  const rounds = await roundsOpen(db, link.school_id, papers, now);
  const live = papers.filter((p) => rounds.get(p.round).open.open);
  const pics = await pictureIdsFor(db, link.school_id, papers);
  const { results: atts } = await db.prepare(`SELECT * FROM kazi_attempts WHERE school_id = ?1 AND student_id IN (SELECT json_extract(value, '$.studentId') FROM json_each(?2))`)
    .bind(link.school_id, JSON.stringify(kids)).all();
  const attOf = new Map((atts || []).map((a) => [`${a.paper_id}|${a.student_id}`, a]));
  const practice = await practiceForFamily(env, link, kids, years, now);
  const ss = await schoolSettings(db, link.school_id);
  return {
    words: wordsFor(ss, 'en'),
    ok: true, school: schoolSms(link.school_id), schoolId: link.school_id, letterhead: letterhead(link.school_id), open: open.open, why: open.why || null, closed: Boolean(open.closed), closesAt: st.closesAt || 0, showAnswers: st.showAnswers,
    // A child with no paper at all (e.g. a leaver) is not shown. Every round the school opened is on the same link.
    children: kids.filter((c) => withPapers.has(c.studentId) || (practice.get(c.studentId) || {}).banks?.length || (practice.get(c.studentId) || {}).records?.length).map((c) => ({
      studentId: c.studentId, name: c.name, cls: c.cls, notReady: !forChild(c, papers).length,
      progress: mergePractice(progressOf(c, forChild(c, papers), attOf), practice.get(c.studentId)),
      practice: (practice.get(c.studentId) || {}).banks || [],
      papers: forChild(c, live).map((p) => {
        const paper = JSON.parse(p.paper); const ro = rounds.get(p.round);
        const a = attOf.get(`${p.id}|${c.studentId}`);
        return { ...publicPaper(p, paper, pics.get(p.source_id || p.id) || new Map(), ss), round: p.round, year: Number(p.year), cls: p.cls,
          closesAt: ro.st.closesAt || 0, closed: Boolean(ro.open.closed),
          draft: a && !a.sent_at ? JSON.parse(a.answers || '{}') : null, draftPos: a && !a.sent_at ? Number(a.pos || 0) : 0,
          result: a && a.sent_at ? resultView(paper, a, ro.show, p.cls, ss) : null };
      }),
    })),
  };
}

export async function getFamily(request, env, ctx) {
  const key = s(new URL(request.url).searchParams.get('k'), 20);
  const link = await guardedLink(request, env, ctx, key, 'family');
  const now = nowOf(env);
  countView(env, ctx, key, now);
  return json(await familyView(env, link, now), 200, PUBLIC_HEADERS);
}

const MAX_ANSWER = 120;
function cleanAnswers(paper, answers) {
  const out = {};
  const byN = new Map(active(paper).map((q) => [String(q.n), q]));
  for (const [n, v] of Object.entries(answers && typeof answers === 'object' ? answers : {})) {
    const q = byN.get(String(n));
    if (!q) continue;
    if (q.input.type === 'parts') {
      if (!Array.isArray(v)) continue;
      out[n] = q.input.parts.map((_, i) => s(v[i], MAX_ANSWER));
    } else if (!Array.isArray(v) && v != null) out[n] = s(v, MAX_ANSWER);
  }
  return out;
}

async function childPaper(env, link, body, now) {
  const db = env.DB;
  const kids = JSON.parse(link.children || '[]');
  const child = kids.find((c) => c.studentId === s(body.studentId, 64));
  if (!child) throw new HttpError(404, 'NO_CHILD', 'Mtoto huyu hayupo kwenye kiungo hiki.', 'This child is not on this link.');
  const r = familyRoundSql(link);
  const p = await db.prepare(`SELECT * FROM kazi_papers WHERE school_id = ?1 AND ${r.sql.replaceAll('?2', '?3')} AND id = ?2 AND released_at IS NOT NULL AND status != 'returned'`)
    .bind(link.school_id, s(body.paperId, 80), r.arg).first();
  const years = p ? await classByYear(db, link.school_id, [child]) : new Map();
  if (!p || classIn(years, child, p.year) !== p.cls) throw new HttpError(404, 'NO_PAPER', 'Kazi hii haipo kwa mtoto huyu.', 'This homework is not open for this child.');
  const st = await settingsOf(db, link.school_id, p.round.replace(/-jaribio$/, ''));
  const open = roundOpen(st, now);
  if (!open.open) throw new HttpError(409, open.why, 'Kazi hii haijafunguliwa au imesimamishwa na shule.', 'This homework is not open yet, or the school has paused it.');
  return { child, p, paper: JSON.parse(p.paper), st, closed: open.closed };
}

export async function saveFamily(request, env, ctx, body) {
  const link = await guardedLink(request, env, ctx, s(body.k, 20), 'family');
  const now = nowOf(env);
  const { child, p, paper, closed } = await childPaper(env, link, body, now);
  if (closed) throw new HttpError(409, 'CLOSED', 'Muda wa kazi hii umekwisha.', 'The time for this homework has ended.');
  const answers = cleanAnswers(paper, body.answers);
  const pos = Math.max(0, Math.min(500, Math.floor(Number(body.pos) || 0)));
  // Only a draft is changed: once sent, the attempt is final.
  await env.DB.prepare(`INSERT INTO kazi_attempts (school_id, paper_id, student_id, link_key, name, answers, started_at, saved_at, pos, round, kind, year, cls, subject)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
    ON CONFLICT(school_id, paper_id, student_id) DO UPDATE SET answers = excluded.answers, saved_at = excluded.saved_at, link_key = excluded.link_key, pos = excluded.pos
    WHERE kazi_attempts.sent_at IS NULL`).bind(link.school_id, p.id, child.studentId, link.key, child.name, JSON.stringify(answers), now, pos, p.round, p.kind, p.year, p.cls, p.subject).run();
  return json({ ok: true, savedAt: now }, 200, PUBLIC_HEADERS);
}

export async function sendFamily(request, env, ctx, body) {
  const link = await guardedLink(request, env, ctx, s(body.k, 20), 'family');
  const db = env.DB; const now = nowOf(env);
  const { child, p, paper, st, closed } = await childPaper(env, link, body, now);
  const existing = await db.prepare('SELECT * FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2 AND student_id = ?3').bind(link.school_id, p.id, child.studentId).first();
  if (existing && existing.sent_at) return json({ ok: true, already: true, result: resultView(paper, existing, answersVisible(st, now), p.cls, await schoolSettings(db, link.school_id)) }, 200, PUBLIC_HEADERS);
  if (closed) throw new HttpError(409, 'CLOSED', 'Muda wa kazi hii umekwisha.', 'The time for this homework has ended.');
  const answers = cleanAnswers(paper, body.answers);
  const r = scoreOf(paper, answers, {});
  // Records are kept by student for good: the exact paper version answered is stored once (holiday, weekend, CAT and exam histories join later).
  const hash = (await sha256Hex(p.paper)).slice(0, 32);
  await db.prepare('INSERT INTO kazi_paper_versions (school_id, paper_id, hash, paper, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING').bind(link.school_id, p.id, hash, p.paper, now).run();
  // The final attempt is written once: a second press (or a second phone) finds sent_at already set.
  await db.prepare(`INSERT INTO kazi_attempts (school_id, paper_id, student_id, link_key, name, answers, items, score, total, started_at, saved_at, sent_at, round, kind, year, cls, subject, paper_hash)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
    ON CONFLICT(school_id, paper_id, student_id) DO UPDATE SET answers = excluded.answers, items = excluded.items, score = excluded.score, total = excluded.total,
      saved_at = excluded.saved_at, sent_at = excluded.sent_at, link_key = excluded.link_key, round = excluded.round, kind = excluded.kind, year = excluded.year,
      cls = excluded.cls, subject = excluded.subject, paper_hash = excluded.paper_hash WHERE kazi_attempts.sent_at IS NULL`)
    .bind(link.school_id, p.id, child.studentId, link.key, child.name, JSON.stringify(answers), JSON.stringify(r.items), r.score, r.total, now, p.round, p.kind, p.year, p.cls, p.subject, hash).run();
  const row = await db.prepare('SELECT * FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2 AND student_id = ?3').bind(link.school_id, p.id, child.studentId).first();
  return json({ ok: true, already: Number(row.sent_at) !== now, result: resultView(paper, row, answersVisible(st, now), p.cls, await schoolSettings(db, link.school_id)) }, 200, PUBLIC_HEADERS);
}

// ------------------------------------------------------------------ pictures
export async function getPicture(request, env, ctx) {
  const q = new URL(request.url).searchParams;
  const key = s(q.get('k'), 20);
  const picId = s(q.get('p'), 40);
  const db = env.DB;
  const link = KEY_RE.test(key) ? await db.prepare('SELECT * FROM kazi_links WHERE key = ?1 AND expires_at > ?2 AND ended_at IS NULL').bind(key, nowOf(env)).first() : null;
  if (!link) return guardedLink(request, env, ctx, key, 'family'); // counts the wrong key, throws
  const pic = /^[A-Za-z0-9]{16,40}$/.test(picId) ? await db.prepare('SELECT * FROM kazi_pictures WHERE id = ?1 AND school_id = ?2').bind(picId, link.school_id).first() : null;
  if (!pic) throw new HttpError(404, 'NO_PICTURE', 'Picha haipo.', 'No picture.');
  if (await bankPictureAllowed(env, link, pic.paper_id, nowOf(env))) {
    const b = pic.data instanceof Uint8Array ? pic.data : new Uint8Array(pic.data);
    return new Response(b, { status: 200, headers: { 'content-type': pic.mime, 'cache-control': 'private, max-age=86400', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
  }
  const papers = link.kind === 'family' ? (await familyPapers(db, link)).papers : await teacherPapers(db, link);
  if (!papers.some((p) => (p.source_id || p.id) === pic.paper_id)) throw new HttpError(404, 'NO_PICTURE', 'Picha haipo.', 'Picture not on this link.');
  const bytes = pic.data instanceof Uint8Array ? pic.data : new Uint8Array(pic.data);
  return new Response(bytes, { status: 200, headers: { 'content-type': pic.mime, 'cache-control': 'private, max-age=86400', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}

// ------------------------------------------------------------------ one student's history (staff): every paper, answer and mark, kept for good
export async function kaziStudent(env, staff, url) {
  assertAdmin(staff);
  const studentId = s(url.searchParams.get('student'), 64);
  if (!studentId) throw new HttpError(400, 'NO_STUDENT', 'Chagua mwanafunzi.', 'student required.');
  const { results } = await env.DB.prepare(`SELECT a.paper_id, a.round, a.kind, a.year, a.cls, a.subject, a.score, a.total, a.sent_at, a.saved_at, a.paper_hash, a.teacher_marks IS NOT NULL AS teacher_marked
    FROM kazi_attempts a WHERE a.school_id = ?1 AND a.student_id = ?2 ORDER BY COALESCE(a.sent_at, a.saved_at)`).bind(staff.schoolId, studentId).all();
  return { ok: true, studentId, records: (results || []).map((r) => ({ ...r, percent: r.sent_at && r.total ? Math.round((r.score * 100) / r.total) : null })) };
}

// ------------------------------------------------------------------ staff: office link (look and correct) and review link (read only, 24 h)
export async function kaziOfficeLink(env, staff, body) {
  assertAdmin(staff);
  const round = s(body.round, 60);
  if (!ROUND_RE.test(round)) throw new HttpError(400, 'BAD_ROUND', 'Kundi la kazi halijulikani.', 'round required.');
  const mode = body.mode === 'review' ? 'review' : 'office';
  const now = nowOf(env);
  // office: one link per staff member, kept 12 hours from the last use; review: a new link each time, ending after 24 hours.
  const expiresAt = now + (mode === 'review' ? 24 : 12) * 3600 * 1000;
  const ref = mode === 'review' ? `review|${staff.email}|${newKey()}` : `office|${staff.email}`;
  const link = await upsertLink(env.DB, { schoolId: staff.schoolId, round, kind: mode, ref, owner: String(staff.email || ''), name: mode === 'review' ? 'Review' : 'Office', expiresAt, now });
  await env.DB.prepare('UPDATE kazi_links SET expires_at = ?2 WHERE key = ?1').bind(link.key, expiresAt).run();
  return { ok: true, mode, key: link.key, url: `https://${SITE}/kazi/t/?k=${link.key}`, expiresAt };
}

// ------------------------------------------------------------------ shared with practice.js (question banks and practice)
export const _k = {
  s, nowOf, HOUR, DAY, EAT, SITE, PUBLIC_HEADERS, ID_RE, guardedLink, countView, classByYear, classIn, settingsOf, roundOpen, scoreOf, cleanAnswers, resultView,
  withPictureIds, pictureIdsFor, needsMinus, active, totalOf, selfCheck, teacherMap, upsertLink, queueSms, assertAdmin, isNight, schoolSms, letterhead, onePart,
  familyExpiry, STAFF_KINDS, canonClass, subjectKey, classRank, maskPhone, familyRoundSql, scaleOf,
};
