// The internal scheme: which topic (chapter) and subtopic of a book is taught in which week. Plain calculation, no AI.
// SoMAp makes a DRAFT from the book's chapters and the school calendar (topics in the order of the book, more weeks for the longer
// ones, holidays and exam weeks left out, a revision week before each exam). The teacher confirms it or moves a topic; the
// draft goes on by itself when the teacher is silent. The scheme decides which topics a child may practise this year.
// Weeks already taught never change.
import '../../shared/school_calendar.js';
import { HttpError } from './http.js';
import { calendarOf } from './schoolcal.js';

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ms = (d) => Date.parse(d + 'T00:00:00Z');
const mondayOf = (d) => { const t = ms(d); const wd = (new Date(t).getUTCDay() + 6) % 7; return iso(t - wd * DAY); };
export const eatDay = (t) => new Date(t + 3 * 3600 * 1000).toISOString().slice(0, 10);
const EXAM_RE = /exam|mtihani|test|cat\b|assessment|tathmini/i;

/**
 * The school weeks of a year: Monday dates from the first reopening, each with its school days and kind.
 * kind: 'teach' | 'revision' | 'exam'. Weeks with fewer than 2 school days are left out.
 */
export function schoolWeeks(year, entries, holidays) {
  const list = Object.values(entries || {}).filter((e) => e && e.active !== false && String(e.startDate || '').slice(0, 4) <= String(year) && String(e.endDate || e.startDate || '').slice(0, 4) >= String(year));
  const opens = list.filter((e) => e.type === 'reopening').map((e) => String(e.startDate).slice(0, 10)).sort();
  if (!opens.length) return [];
  const off = new Set();
  const span = (e, set) => { for (let t = ms(String(e.startDate).slice(0, 10)); t <= ms(String(e.endDate || e.startDate).slice(0, 10)); t += DAY) set.add(iso(t)); };
  for (const e of list) if (e.type === 'school_break' || e.type === 'closure' || e.type === 'public_holiday') span(e, off);
  for (const h of holidays || []) span(h, off);
  for (const e of list) if (e.type === 'working_day_override') for (let t = ms(String(e.startDate).slice(0, 10)); t <= ms(String(e.endDate || e.startDate).slice(0, 10)); t += DAY) off.delete(iso(t));
  const examDays = new Set(); for (const e of list) if (e.type === 'school_event' && EXAM_RE.test(`${e.title || ''} ${e.description || ''}`)) span(e, examDays);
  // Long breaks (14 days or more) end a term: its last school week is the exam week, the week before it revision.
  const longBreaks = list.filter((e) => e.type === 'school_break' && (ms(String(e.endDate || e.startDate).slice(0, 10)) - ms(String(e.startDate).slice(0, 10))) / DAY >= 13).map((e) => String(e.startDate).slice(0, 10));
  const weeks = [];
  const last = `${year}-12-31`;
  for (let m = ms(mondayOf(opens[0])); iso(m) <= last; m += 7 * DAY) {
    const days = []; for (let i = 0; i < 5; i++) { const d = iso(m + i * DAY); if (d >= opens[0] && d <= last && !off.has(d)) days.push(d); }
    if (days.length < 2) continue;
    weeks.push({ week: iso(m), days: days.length, kind: days.some((d) => examDays.has(d)) ? 'exam' : 'teach' });
  }
  // A term with no exam days written: the week before each long break is the exam week (the academic teacher may add the real days).
  for (const b of longBreaks) {
    const before = weeks.filter((w) => w.week < b);
    if (!before.length) continue;
    const lastW = before[before.length - 1];
    const termStart = opens.filter((o) => o < b).pop() || opens[0];
    const term = before.filter((w) => w.week >= mondayOf(termStart));
    if (term.length >= 6 && !term.some((w) => w.kind === 'exam')) lastW.kind = 'exam';
  }
  // A revision week before every exam week.
  for (let i = 1; i < weeks.length; i++) if (weeks[i].kind === 'exam' && weeks[i - 1].kind === 'teach') weeks[i - 1].kind = 'revision';
  return weeks;
}

/** Topics (chapters, in the order of the book) with their subtopics, from a bank's topic list and question counts. */
export function unitsOf(topics, counts) {
  const units = []; const always = [];
  for (const t of topics || []) {
    const ch = String(t.chapter || '').trim();
    // A part that is not a numbered chapter (e.g. holiday homework at the start of the book) is revision: always open.
    if (!/\d/.test(ch)) { always.push(t.id); continue; }
    let u = units.find((x) => x.chapter === ch);
    if (!u) { u = { chapter: ch, title: String(t.title || '').split(':')[0].trim() || ch, subs: [], weight: 0 }; units.push(u); }
    u.subs.push(t.id); u.weight += Number((counts || {})[t.id] || 1);
  }
  return { units, always };
}

/** The draft: each topic gets at least one teaching week, the rest shared by length; returns the start week of each topic. */
export function draftStarts(units, weeks) {
  const teach = weeks.filter((w) => w.kind === 'teach').map((w) => w.week);
  if (!units.length || !teach.length) return [];
  const n = units.length; const T = teach.length;
  let alloc;
  if (n >= T) alloc = units.map((_, i) => (i < T ? 1 : 0));
  else {
    const total = units.reduce((t, u) => t + Math.max(1, u.weight), 0);
    const spare = T - n;
    const raw = units.map((u) => (Math.max(1, u.weight) / total) * spare);
    alloc = raw.map((r) => 1 + Math.floor(r));
    let left = T - alloc.reduce((a, b) => a + b, 0);
    const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]);
    for (let k = 0; left > 0; k = (k + 1) % n, left--) alloc[order[k][1]]++;
  }
  const starts = []; let at = 0;
  units.forEach((u, i) => { starts.push(teach[Math.min(at, T - 1)]); at += alloc[i] || 0; });
  return starts;
}

/** Week by week: for each school week, the topic and subtopic taught (subtopics share their topic's weeks in order). */
export function weekPlan(units, starts, weeks) {
  const teach = weeks.filter((w) => w.kind === 'teach').map((w) => w.week);
  const idx = (d) => teach.findIndex((w) => w >= d);
  return weeks.map((w) => {
    if (w.kind !== 'teach') return { ...w, unit: null, sub: null };
    let u = -1; units.forEach((_, i) => { if (starts[i] && starts[i] <= w.week) u = i; });
    if (u < 0) return { ...w, unit: null, sub: null };
    const from = idx(starts[u]); const to = u + 1 < units.length && starts[u + 1] ? idx(starts[u + 1]) : teach.length;
    const len = Math.max(1, (to < 0 ? teach.length : to) - from); const pos = Math.max(0, teach.indexOf(w.week) - from);
    const subs = units[u].subs; const s = subs[Math.min(subs.length - 1, Math.floor((pos * subs.length) / len))];
    return { ...w, unit: u, sub: s };
  });
}

/**
 * What a child may practise this year now: the topics reached (start week <= this week), and the subtopics reached inside the
 * current topic. Before school opens: only the first topic. Returns { open:Set(topic ids), recent:Set(topic ids) }.
 */
export function reached(units, always, starts, weeks, today) {
  const open = new Set(always); const recent = new Set();
  if (!units.length) return { open, recent };
  const thisWeek = mondayOf(today);
  const plan = weekPlan(units, starts, weeks);
  const firstSchool = weeks[0] && weeks[0].week;
  if (!firstSchool || thisWeek < firstSchool) { units[0].subs.forEach((s) => { open.add(s); recent.add(s); }); return { open, recent }; }
  let cur = -1;
  units.forEach((u, i) => { if (starts[i] && starts[i] <= thisWeek) { cur = i; } });
  if (cur < 0) cur = 0;
  for (let i = 0; i < cur; i++) units[i].subs.forEach((s) => open.add(s));
  // Inside the current topic: the subtopics reached by this week.
  const subsNow = plan.filter((p) => p.unit === cur && p.week <= thisWeek).map((p) => p.sub);
  const curSubs = units[cur].subs; const lastIdx = Math.max(0, ...subsNow.map((s) => curSubs.indexOf(s)));
  curSubs.slice(0, lastIdx + 1).forEach((s) => { open.add(s); recent.add(s); });
  // Recent: the current topic and the one before it.
  if (cur > 0) units[cur - 1].subs.forEach((s) => recent.add(s));
  return { open, recent };
}

// ------------------------------------------------------------------ storage
const SCHEME_KEY = (schoolId, year, bankId) => [schoolId, String(year), bankId];
async function readCalendar(fb, schoolId, year) {
  const pre = schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`;
  const entries = (await fb.get(`${pre}years/${year}/schoolCalendar/entries`)) || {};
  const meta = (await fb.get(`${pre}years/${year}/schoolCalendar/meta`).catch(() => null)) || {};
  const C = globalThis.SomapSchoolCalendar;
  const holidays = C ? C.getCountryPublicHolidayEntries(year, { country: meta.country }) : [];
  return { entries, holidays };
}
export async function calendarWeeks(env, fb, schoolId, year, now) {
  const db = env.DB;
  const row = await db.prepare("SELECT settings, updated_at FROM kazi_rounds WHERE school_id = ?1 AND round = ?2").bind(schoolId, `weeks-${year}`).first();
  if (row && now - Number(row.updated_at) < 6 * 3600 * 1000) return JSON.parse(row.settings);
  let weeks = row ? JSON.parse(row.settings) : [];
  if (fb) {
    try {
      const { entries, holidays } = await readCalendar(fb, schoolId, year);
      // The school's own days (academic teacher's calendar, once confirmed): exam and test days are not teaching weeks.
      const cal = await calendarOf(env, schoolId, year).catch(() => null);
      for (const e of (cal && cal.events) || []) if (e.kind === 'exam' || e.kind === 'cat') entries[`school-${e.id}`] = { type: 'school_event', title: `exam: ${e.title}`, startDate: e.start, endDate: e.end || e.start, active: true };
      weeks = schoolWeeks(year, entries, holidays);
      await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, 'auto:calendar', ?4)
        ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`).bind(schoolId, `weeks-${year}`, JSON.stringify(weeks), now).run();
    } catch (_) { /* the last known weeks stay */ }
  }
  return weeks;
}

/** The scheme of one bank this year: the teacher's (confirmed or moved), else the draft worked out now. */
export async function schemeOf(env, schoolId, year, bank, weeks, counts) {
  const { units, always } = unitsOf(JSON.parse(bank.topics || '[]'), counts);
  const row = await env.DB.prepare('SELECT * FROM kazi_schemes WHERE school_id = ?1 AND year = ?2 AND bank_id = ?3').bind(...SCHEME_KEY(schoolId, year, bank.id)).first();
  const draft = draftStarts(units, weeks);
  let starts = draft; let status = 'draft';
  if (row) {
    const saved = JSON.parse(row.starts || '{}');
    // Saved starts by chapter; a topic new in the book after it was saved takes its draft week.
    starts = units.map((u, i) => saved[u.chapter] || draft[i]);
    status = row.status;
  }
  // Weeks that clash: a saved start that is no longer a teaching week (calendar changed).
  const teach = new Set(weeks.filter((w) => w.kind === 'teach').map((w) => w.week));
  const clashes = row ? units.map((u, i) => (starts[i] && !teach.has(starts[i]) ? u.chapter : null)).filter(Boolean) : [];
  return { units, always, starts, status, row, clashes };
}

export async function counts(db, schoolId, bankId) {
  const { results } = await db.prepare('SELECT topic, COUNT(*) AS n FROM kazi_bank_questions WHERE school_id = ?1 AND bank_id = ?2 AND removed = 0 AND gone = 0 GROUP BY topic').bind(schoolId, bankId).all();
  return Object.fromEntries((results || []).map((r) => [r.topic, Number(r.n)]));
}

/** Teacher actions: confirm; move a topic to another week (the topics after it move too); "we are still on this topic". */
export async function schemeAction(env, link, bank, body, weeks, now) {
  const db = env.DB; const year = Number(eatDay(now).slice(0, 4));
  const c = await counts(db, link.school_id, bank.id);
  const sc = await schemeOf(env, link.school_id, year, bank, weeks, c);
  const teach = weeks.filter((w) => w.kind === 'teach').map((w) => w.week);
  const thisWeek = mondayOf(eatDay(now));
  const starts = sc.starts.slice();
  const action = String(body.action || '');
  const u = Number(body.unit);
  const shift = (from, by) => {
    for (let i = from; i < starts.length; i++) {
      const at = teach.indexOf(starts[i]) < 0 ? teach.findIndex((w) => w >= starts[i]) : teach.indexOf(starts[i]);
      starts[i] = teach[Math.max(0, Math.min(teach.length - 1, at + by))];
    }
  };
  if (action === 'move' || action === 'still') {
    const target = action === 'still' ? null : String(body.week || '');
    const unit = action === 'still' ? starts.findIndex((s, i) => s > thisWeek && (i === 0 || starts[i - 1] <= thisWeek)) : u;
    if (!(unit >= 0 && unit < starts.length)) throw new HttpError(400, 'BAD_TOPIC', 'Chagua mada.', 'Choose a topic.');
    // Weeks already taught never change: only a topic that starts in a coming week, moved to a coming week.
    if (starts[unit] <= thisWeek) throw new HttpError(409, 'TAUGHT', 'Mada hii imeshaanza: haiwezi kuhamishwa.', 'This topic has already started; it cannot be moved.');
    if (action === 'move') {
      if (!teach.includes(target) || target <= thisWeek) throw new HttpError(400, 'BAD_WEEK', 'Chagua wiki ijayo ya masomo.', 'Choose a coming teaching week.');
      if (unit > 0 && target <= starts[unit - 1]) throw new HttpError(400, 'BAD_WEEK', 'Mada lazima ifuate mada iliyotangulia.', 'A topic must come after the topic before it.');
      shift(unit, teach.indexOf(target) - teach.indexOf(starts[unit]));
    } else shift(unit, 1);
  } else if (action !== 'confirm') throw new HttpError(400, 'BAD_ACTION', 'Chagua Thibitisha au Hamisha.', 'Choose Confirm or Move.');
  const saved = Object.fromEntries(sc.units.map((x, i) => [x.chapter, starts[i]]));
  const confirmed = action === 'confirm' ? 'confirmed' : (sc.status === 'confirmed' ? 'confirmed' : 'moved');
  await db.prepare(`INSERT INTO kazi_schemes (school_id, year, bank_id, starts, status, teacher_id, teacher_name, decided_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
    ON CONFLICT(school_id, year, bank_id) DO UPDATE SET starts = excluded.starts, status = excluded.status, teacher_id = excluded.teacher_id, teacher_name = excluded.teacher_name, decided_at = excluded.decided_at, updated_at = excluded.updated_at`)
    .bind(link.school_id, String(year), bank.id, JSON.stringify(saved), confirmed, link.owner || '', link.name || '', now).run();
  return true;
}

/** The scheme for a page: weeks with their topic and subtopic, who confirmed it. */
export function schemeView(sc, weeks, titles, today) {
  const plan = weekPlan(sc.units, sc.starts, weeks);
  const thisWeek = mondayOf(today);
  return {
    status: sc.status, confirmedBy: sc.row && sc.status === 'confirmed' ? sc.row.teacher_name || '' : null, decidedAt: sc.row ? Number(sc.row.decided_at) : null,
    clashes: sc.clashes,
    topics: sc.units.map((u, i) => ({ unit: i, chapter: u.chapter, title: u.title, start: sc.starts[i] || null, started: Boolean(sc.starts[i] && sc.starts[i] <= thisWeek) })),
    weeks: plan.map((p) => ({ week: p.week, kind: p.kind, days: p.days, topic: p.unit == null ? null : sc.units[p.unit].chapter, title: p.unit == null ? null : sc.units[p.unit].title,
      sub: p.sub ? titles.get(p.sub) || '' : null, past: p.week < thisWeek, now: p.week === thisWeek })),
  };
}
