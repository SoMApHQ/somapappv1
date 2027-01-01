// The scheme of the year, complete (Part B 4): after the school calendar is confirmed (or late: the country calendar),
// the director presses "Tuma mpango kwa walimu" in the card: every teacher whose scheme is not confirmed gets ONE SMS
// with their own link (the same link as the practice questions, kazi/t/?k=), where the scheme shows the topic AND
// subtopic of each week and downloads as a PDF with the letterhead. A teacher of a class and subject with no book is
// told there is no book yet; the director gets one SMS listing them, with the upload link. Nothing is sent by itself.
//   GET  /kazi/schemes             for the card: calendar state, each book's scheme and who has not confirmed, books missing
//   POST /kazi/schemes/send        { confirm: true }
import { _k } from './kazi.js';
import { HttpError } from './http.js';
import { calendarOf } from './schoolcal.js';
import { calendarWeeks, counts as bankCounts, schemeOf, schemeView, eatDay } from './scheme.js';
import { logPress } from './academic.js';
import { refreshBankTeachers } from './practice.js';
import { sha256Hex } from './util.js';
import smsCore from '../../shared/sms_core.js';

const BANK_ROUND = 'bank';
const eatYear = (ms) => new Date(ms + 3 * 3600 * 1000).getUTCFullYear();
const isTestBank = (id) => /^bank-test-/.test(String(id || ''));

async function liveBanks(db, schoolId) {
  const { results } = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1').bind(schoolId).all();
  return (results || []).filter((b) => !Number(b.archived) && !isTestBank(b.id)).sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
}
async function teachersNow(fb, schoolId, year) {
  const [cur, prev] = await Promise.all([_k.teacherMap(fb, schoolId, year), _k.teacherMap(fb, schoolId, year - 1)]);
  return { cur, prev };
}
/** Class and subject pairs that a teacher teaches this year with no syllabus book in SoMAp yet. */
async function missingBooks(db, schoolId, tm, banks) {
  const { results } = await db.prepare("SELECT cls, subject_key, kind, word FROM kazi_books WHERE (is_test IS NULL OR is_test = 0)").all().catch(() => ({ results: [] }));
  const have = new Set((results || []).filter((b) => b.kind !== 'story' && b.word !== 'removed').map((b) => `${b.cls}|${b.subject_key}`));
  for (const b of banks) have.add(`${b.cls}|${b.subject_key}`);
  const out = [];
  for (const [k, list] of tm.cur.entries()) {
    if (have.has(k) || !Array.isArray(list) || !list.length) continue;
    const [cls] = k.split('|');
    const sk = k.split('|')[1];
    out.push({ cls, subjectKey: sk, subject: sk.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), teachers: list.map((t) => ({ id: t.id, name: t.name, phone: t.phone })) });
  }
  return out.sort((a, b) => _k.classRank(a.cls) - _k.classRank(b.cls) || a.subject.localeCompare(b.subject));
}

export async function schemesAdmin(env, staff, fb) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env); const year = eatYear(now);
  const cal = await calendarOf(env, schoolId, year);
  const banks = await liveBanks(db, schoolId);
  if (fb) await refreshBankTeachers(env, fb, schoolId, banks, now).catch(() => null);
  const weeks = await calendarWeeks(env, fb, schoolId, year, now);
  const tm = fb ? await teachersNow(fb, schoolId, year) : { cur: new Map(), prev: new Map() };
  const list = [];
  for (const b of banks) {
    const sc = await schemeOf(env, schoolId, year, b, weeks, await bankCounts(db, schoolId, b.id));
    const v = schemeView(sc, weeks, new Map(), eatDay(now));
    list.push({ id: b.id, cls: b.cls, subject: b.subject, status: v.status, by: v.confirmedBy, topics: v.topics.length, teachers: JSON.parse(b.teacher_ids || '[]').map((t) => t.name) });
  }
  const missing = fb ? await missingBooks(db, schoolId, tm, banks) : [];
  const sent = await db.prepare("SELECT COUNT(*) AS n FROM kazi_outbox WHERE school_id = ?1 AND round = ?2 AND id LIKE 'sch%'").bind(schoolId, BANK_ROUND).first().catch(() => null);
  return {
    ok: true, year, calendar: { state: cal.state, due: cal.due, confirmedAt: cal.confirmedAt }, canSend: cal.state !== 'waiting',
    schemes: list, notConfirmed: list.filter((s) => s.status !== 'confirmed'),
    missing: missing.map((m) => ({ cls: m.cls, subject: m.subject, teachers: m.teachers.map((t) => t.name) })), smsQueued: Number((sent && sent.n) || 0),
  };
}

export function schemeTeacherText(schoolId, name, key, subjects) {
  const school = _k.schoolSms(schoolId); const link = `${_k.SITE}/kazi/t/?k=${key}`;
  const tries = [
    `${school}: Mwalimu ${name}, mpango wa masomo (scheme) wa ${subjects} uko tayari: mada na mada ndogo za kila wiki. Thibitisha au hamisha mada, kisha pakua PDF: ${link}`,
    `${school}: Mwalimu ${name}, scheme ya ${subjects} iko tayari. Thibitisha au hamisha mada: ${link}`,
    `${school}: Mwalimu, scheme yako iko tayari. Thibitisha: ${link}`,
  ];
  return tries.find((t) => _k.onePart(t)) || tries[tries.length - 1];
}
function noBookText(schoolId, name, what) {
  const school = _k.schoolSms(schoolId);
  const tries = [
    `${school}: Mwalimu ${name}, kitabu cha ${what} bado hakijawekwa SoMAp. Mpango (scheme) wake utakuja kitabu kikiwekwa.`,
    `${school}: Mwalimu ${name}, kitabu cha ${what} bado hakipo SoMAp. Scheme itakuja kitabu kikiwekwa.`,
    `${school}: Mwalimu, kitabu chako bado hakipo SoMAp. Scheme itakuja kitabu kikiwekwa.`,
  ];
  return tries.find((t) => _k.onePart(t)) || tries[tries.length - 1];
}
function directorText(schoolId, missing) {
  const school = _k.schoolSms(schoolId);
  const names = missing.map((m) => `${m.cls.replace(/^Class /, 'Dr')} ${m.subject}`).join(', ');
  const link = `${_k.SITE}/Bookshtml/upload.html`;
  const full = `${school}: Vitabu ${missing.length} havipo SoMAp: ${names}. Pakia hapa: ${link}`;
  return full.length <= 300 ? full : `${school}: Vitabu ${missing.length} vya walimu havipo SoMAp bado (angalia kadi ya Kazi). Pakia hapa: ${link}`;
}

export async function schemesSend(env, staff, body, fb) {
  _k.assertAdmin(staff);
  if (!body || body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  if (!fb) throw new HttpError(503, 'NO_FIREBASE', 'Orodha ya walimu haipatikani sasa. Jaribu tena.', 'Teachers list not available.');
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env); const year = eatYear(now);
  const cal = await calendarOf(env, schoolId, year);
  if (cal.state === 'waiting') throw new HttpError(409, 'CALENDAR_FIRST', `Kalenda ya shule ${year} bado haijathibitishwa na mwalimu wa taaluma${cal.due ? ` (mwisho ${cal.due.day})` : ''}.`, 'The school calendar is not confirmed yet.');
  const banks = await liveBanks(db, schoolId);
  if (fb) await refreshBankTeachers(env, fb, schoolId, banks, now).catch(() => null);
  const weeks = await calendarWeeks(env, fb, schoolId, year, now);
  const tm = await teachersNow(fb, schoolId, year);
  // Each teacher: the subjects of their books whose scheme is not confirmed.
  const byTeacher = new Map();
  for (const b of banks) {
    const sc = await schemeOf(env, schoolId, year, b, weeks, await bankCounts(db, schoolId, b.id));
    if (sc.status === 'confirmed' || !sc.units.length) continue;
    for (const t of JSON.parse(b.teacher_ids || '[]')) {
      if (!t.phone) continue;
      const e = byTeacher.get(t.id) || { t, subjects: [] };
      e.subjects.push(`${b.subject} ${b.cls.replace(/^Class /, 'Dr')}`);
      byTeacher.set(t.id, e);
    }
  }
  let queued = 0;
  const put = async (id, linkKey, phone, text, kind) => {
    const r = await db.prepare(`INSERT INTO kazi_outbox (id, school_id, round, kind, link_key, msisdn, text, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8) ON CONFLICT(id) DO NOTHING`)
      .bind(id, schoolId, BANK_ROUND, kind, linkKey, phone, text, now).run();
    if (r.meta && r.meta.changes) queued++;
  };
  for (const { t, subjects } of byTeacher.values()) {
    const link = await _k.upsertLink(db, { schoolId, round: BANK_ROUND, kind: 'teacher', ref: t.id, owner: t.id, name: t.name, phone: t.phone, expiresAt: now + 120 * _k.DAY, now });
    await db.prepare('UPDATE kazi_links SET expires_at = MAX(expires_at, ?2) WHERE key = ?1').bind(link.key, now + 120 * _k.DAY).run();
    // Once per teacher per year (a second press sends nothing to the same teacher).
    const id = 'sch' + (await sha256Hex(`scheme|${schoolId}|${year}|${link.key}`)).slice(0, 37);
    await put(id, link.key, t.phone, schemeTeacherText(schoolId, t.name || 'Mwalimu', link.key, subjects.slice(0, 3).join(', ')), 'teacher');
  }
  const missing = await missingBooks(db, schoolId, tm, banks);
  for (const m of missing) for (const t of m.teachers) {
    if (!t.phone) continue;
    const id = 'sch' + (await sha256Hex(`nobook|${schoolId}|${year}|${t.id}|${m.cls}|${m.subjectKey}`)).slice(0, 37);
    await put(id, 'nobook', t.phone, noBookText(schoolId, t.name || 'Mwalimu', `${m.subject} ${m.cls}`), 'teacher');
  }
  // The director: one SMS for the list of missing books (again only when the list changes).
  const boss = String(env.KAZI_TEST_PHONES || '').split(/[,\s]+/).map((x) => smsCore.normalizeTzPhone(x)).filter((x) => x.status === 'VALID').map((x) => x.msisdn)[0];
  if (missing.length && boss) {
    const id = 'sch' + (await sha256Hex(`books|${schoolId}|${year}|${missing.map((m) => m.cls + m.subjectKey).join(',')}`)).slice(0, 37);
    await put(id, 'office', boss, directorText(schoolId, missing), 'office');
  }
  await logPress(db, schoolId, staff, `Mpango (scheme) ${year} umetumwa kwa walimu ${byTeacher.size}; vitabu visivyokuwepo ${missing.length}`, now);
  return { ok: true, queued, teachers: byTeacher.size, missing: missing.length };
}
