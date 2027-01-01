// School calendar of the year (Part B 3). The academic teacher opens it from the academic link (academic.html):
// the country's term dates (confirmed in the School Calendar) and the public holidays are filled in; the teacher adds
// the school's own days (exams, parents' day, sports day, cultural day, others), confirms, and downloads the PDF.
//   GET  /kazi/calendar?year=<y>        the term dates, the school's days, who confirmed and when, the deadline
//   POST /kazi/calendar                 { year, events: [{ id, kind, title, start, end }], confirm }
// Kept in the Worker's D1 (kazi_rounds, round 'calendar-<year>'); nothing is written to Firebase; no SMS.
// Late: when nobody has confirmed by the deadline (the day before the first term opens, minus dueDays; a setting),
// calendarOf() answers with the country calendar alone, so the work that waits for it (schemes, CATs) can go on.
import { _k } from './kazi.js';
import { HttpError } from './http.js';
import { createFirebaseReader } from './firebase.js';
import { logPress } from './academic.js';

export const KINDS = [
  { kind: 'exam', en: 'Exam days', sw: 'Siku za mitihani' },
  { kind: 'cat', en: 'Tests (CAT)', sw: 'Majaribio (CAT)' },
  { kind: 'parents', en: "Parents' day", sw: 'Siku ya wazazi' },
  { kind: 'sports', en: 'Sports day', sw: 'Siku ya michezo' },
  { kind: 'cultural', en: 'Cultural day', sw: 'Siku ya utamaduni' },
  { kind: 'trip', en: 'School trip', sw: 'Safari ya shule' },
  { kind: 'other', en: 'Other', sw: 'Nyingine' },
];
const KIND_SET = new Set(KINDS.map((k) => k.kind));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
const MAX_EVENTS = 80;
const roundOf = (year) => `calendar-${year}`;
const prefixOf = (schoolId) => (schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`);
const eatDay = (ms) => new Date(ms + 3 * 3600 * 1000).toISOString().slice(0, 10);
const yearNow = (ms) => { const d = new Date(ms + 3 * 3600 * 1000); return d.getUTCFullYear() + (d.getUTCMonth() >= 9 ? 1 : 0); };

async function readRow(db, schoolId, year) {
  const r = await db.prepare('SELECT settings, updated_at FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, roundOf(year)).first().catch(() => null);
  let s = {}; try { s = r ? JSON.parse(r.settings) || {} : {}; } catch (_) { s = {}; }
  return { events: Array.isArray(s.events) ? s.events : [], confirmedAt: s.confirmedAt || null, confirmedBy: s.confirmedBy || '', changedAt: s.changedAt || null, changedBy: s.changedBy || '', dueDays: Number.isFinite(Number(s.dueDays)) ? Number(s.dueDays) : 1 };
}
async function writeRow(db, schoolId, year, row, who, now) {
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(schoolId, roundOf(year), JSON.stringify(row), who, now).run();
}

/** The term dates of the year, as the school confirmed them in its School Calendar (Firebase, read only). */
export async function termsOf(env, schoolId, year) {
  const fb = createFirebaseReader(env);
  const c = await fb.get(`${prefixOf(schoolId)}years/${year}/schoolCalendar/country`).catch(() => null);
  const terms = (c && Array.isArray(c.terms) ? c.terms : []).filter((t) => t && ISO.test(t.opens || '') && ISO.test(t.closes || ''))
    .map((t) => ({ name: String(t.name || ''), opens: t.opens, breakCloses: t.breakCloses || '', breakOpens: t.breakOpens || '', closes: t.closes }));
  return { terms, country: c ? String(c.country || '') : '', countryConfirmed: Boolean(c && c.confirmedAt) };
}

/** The deadline: the day before the first term opens, minus dueDays (a setting), at the end of that day (EAT). */
export function dueOf(terms, dueDays) {
  const first = terms.map((t) => t.opens).sort()[0];
  if (!first) return null;
  const d = new Date(Date.parse(first + 'T00:00:00Z') - (Math.max(0, Number(dueDays) || 0)) * DAY);
  return { day: d.toISOString().slice(0, 10), at: d.getTime() - 3 * 3600 * 1000 }; // 00:00 EAT of the first day = end of the day before
}

/** What the work that needs the calendar uses: the confirmed school calendar, or the country calendar when late. */
export async function calendarOf(env, schoolId, year) {
  const now = _k.nowOf(env);
  const [row, base] = await Promise.all([readRow(env.DB, schoolId, year), termsOf(env, schoolId, year)]);
  const due = dueOf(base.terms, row.dueDays);
  const confirmed = Boolean(row.confirmedAt);
  const late = !confirmed && Boolean(due) && now >= due.at;
  return { year, terms: base.terms, events: confirmed ? row.events : [], state: confirmed ? 'confirmed' : late ? 'late' : 'waiting', due, confirmedAt: row.confirmedAt };
}

function cleanEvents(list, year) {
  if (!Array.isArray(list)) throw new HttpError(400, 'BAD_EVENTS', 'Siku za kalenda hazikusomeka.', 'The days could not be read.');
  if (list.length > MAX_EVENTS) throw new HttpError(400, 'TOO_MANY', `Siku ni nyingi mno (zaidi ya ${MAX_EVENTS}).`, `Too many days (more than ${MAX_EVENTS}).`);
  const y = String(year);
  const seen = new Set();
  return list.map((e, i) => {
    const kind = KIND_SET.has(e && e.kind) ? e.kind : 'other';
    const start = String((e && e.start) || ''); const end = String((e && e.end) || start);
    const title = _k.s((e && e.title) || '', 80) || KINDS.find((k) => k.kind === kind).en;
    if (!ISO.test(start) || !ISO.test(end)) throw new HttpError(400, 'BAD_DATE', `Siku ya ${i + 1}: tarehe haijakamilika.`, `Day ${i + 1}: the date is missing.`);
    if (start.slice(0, 4) !== y || end.slice(0, 4) !== y) throw new HttpError(400, 'OTHER_YEAR', `${title}: tarehe si ya mwaka ${y}.`, `${title}: the date is not in ${y}.`);
    if (end < start) throw new HttpError(400, 'END_BEFORE', `${title}: inaisha kabla ya kuanza.`, `${title}: it ends before it starts.`);
    if ((Date.parse(end) - Date.parse(start)) / DAY > 31) throw new HttpError(400, 'TOO_LONG', `${title}: zaidi ya siku 31.`, `${title}: longer than 31 days.`);
    let id = _k.s((e && e.id) || '', 24).replace(/[^A-Za-z0-9_-]/g, '');
    if (!id || seen.has(id)) id = `e${Date.parse(start) / DAY}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    seen.add(id);
    return { id, kind, title, start, end };
  }).sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}

export async function calendarGet(env, staff, url) {
  _k.assertAdmin(staff);
  const now = _k.nowOf(env);
  const year = Number(url.searchParams.get('year')) || yearNow(now);
  if (year < 2020 || year > 2100) throw new HttpError(400, 'BAD_YEAR', 'Mwaka si sahihi.', 'Wrong year.');
  const [row, base] = await Promise.all([readRow(env.DB, staff.schoolId, year), termsOf(env, staff.schoolId, year)]);
  const due = dueOf(base.terms, row.dueDays);
  const late = !row.confirmedAt && Boolean(due) && now >= due.at;
  return { ok: true, year, today: eatDay(now), letterhead: _k.letterhead(staff.schoolId), kinds: KINDS, terms: base.terms, country: base.country, countryConfirmed: base.countryConfirmed,
    events: row.events, confirmedAt: row.confirmedAt, confirmedBy: row.confirmedBy, changedAt: row.changedAt, changedBy: row.changedBy,
    dueDays: row.dueDays, due, late, viewer: staff.isAcademic ? { academic: true, name: staff.name } : { academic: false } };
}

export async function calendarSave(env, staff, body) {
  _k.assertAdmin(staff);
  const now = _k.nowOf(env);
  const year = Number(body && body.year) || yearNow(now);
  if (year < 2020 || year > 2100) throw new HttpError(400, 'BAD_YEAR', 'Mwaka si sahihi.', 'Wrong year.');
  const db = env.DB;
  const row = await readRow(db, staff.schoolId, year);
  const who = staff.isAcademic ? staff.email : staff.isHq ? `HQ (${staff.email})` : String(staff.email || 'admin');
  const events = cleanEvents(body && body.events, year);
  const next = { ...row, events };
  if (body && body.dueDays != null && body.dueDays !== '') {
    const d = Number(body.dueDays);
    if (!Number.isInteger(d) || d < 0 || d > 60) throw new HttpError(400, 'BAD_DUE', 'Siku za mwisho: namba kati ya 0 na 60.', 'Deadline days: a number from 0 to 60.');
    next.dueDays = d;
  }
  const same = JSON.stringify(row.events) === JSON.stringify(events);
  if (body && body.confirm) {
    if (!(await termsOf(env, staff.schoolId, year)).terms.length) throw new HttpError(409, 'NO_TERMS', `Tarehe za mihula ya ${year} bado hazijathibitishwa kwenye School Calendar.`, `The ${year} term dates are not confirmed in the School Calendar yet.`);
    next.confirmedAt = now; next.confirmedBy = who; next.changedAt = null; next.changedBy = '';
    await logPress(db, staff.schoolId, staff, `Kalenda ya shule ${year} imethibitishwa (siku ${events.length})`, now);
  } else if (!same && row.confirmedAt) { next.changedAt = now; next.changedBy = who; }
  await writeRow(db, staff.schoolId, year, next, who, now);
  // The school weeks are worked out again at the next look (the old ones stay until then).
  await db.prepare('UPDATE kazi_rounds SET updated_at = 0 WHERE school_id = ?1 AND round = ?2').bind(staff.schoolId, `weeks-${year}`).run().catch(() => null);
  return calendarGet(env, staff, new URL(`https://x/?year=${year}`));
}
