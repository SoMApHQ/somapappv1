// Kazi: the school's own settings (Part A7). Nothing here is fixed in code: each school changes them in the Kazi card.
//  - words: the name of each kind of work, in Swahili (SMS, the card) and English (the child's and teacher's pages, the PDF)
//  - night: the hours when no automatic SMS goes and the buttons warn (Tanzania time)
//  - formats: the paper of each class (number of questions, marks, the last questions, "out of")
//  - auto: "send to parents by itself" (a switch and an hour; starts OFF)
//  - friday: weekend homework by itself (a switch, the day, the hour it reaches families, the hour teachers are asked,
//    how long it stays open, the number of questions; starts OFF)
// One row per school in kazi_rounds (round 'kazi-school'). Read often, so kept a few seconds per Worker.
import { HttpError } from './http.js';

export const SCHOOL_ROUND = 'kazi-school';
/** CATs and exams printed at school (exams.js): never to a family, by no path. */
export const isSecretRound = (round) => /^(exam|cat)-\d/.test(String(round || ''));
export const WORD_KINDS = ['holiday', 'weekend', 'homework', 'practice', 'cat', 'exam'];
const DEFAULT_WORDS = {
  holiday: { sw: 'Kazi ya likizo', en: 'Holiday homework' },
  weekend: { sw: 'Kazi ya wikendi', en: 'Weekend homework' },
  homework: { sw: 'Kazi ya nyumbani', en: 'Homework' },
  practice: { sw: 'Zoezi', en: 'Practice' },
  cat: { sw: 'CAT', en: 'CAT' },
  exam: { sw: 'Mtihani', en: 'Exam' },
};
// Class 4 to 7: 45 questions, the first 40 one mark each, the last 5 two marks each = 50, shown out of 100.
const UPPER = { questions: 45, marks: 1, lastCount: 5, lastMarks: 2, outOf: 100 };
export const SCHOOL_DEFAULTS = {
  words: DEFAULT_WORDS,
  night: { from: '20:30', to: '07:00' },
  formats: { 'Class 4': UPPER, 'Class 5': UPPER, 'Class 6': UPPER, 'Class 7': UPPER },
  auto: { on: false, hour: '16:00' },
  // day: 0 Sunday ... 5 Friday ... 6 Saturday (Tanzania time).
  friday: { on: false, day: 5, hour: '15:00', askHour: '09:00', closeHours: 64, questions: 10 },
  // CATs and exams printed at school: made and sent to the teachers askDays before, to be ready readyDays before.
  exams: { on: false, askDays: 5, readyDays: 2, hour: '09:00' },
  calAsk: '11-15', // from this day (MM-DD) the director is asked once for next year's country calendar; '' = never
};
const EAT = 3 * 3600 * 1000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const mins = (t) => { const m = HHMM.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export const eatMinutes = (ms) => { const d = new Date(ms + EAT); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

/** Night for this school's hours (from 20:30 to 07:00 crosses midnight; from = to means never night). */
export function nightAt(ms, night) {
  const n = night || SCHOOL_DEFAULTS.night;
  const from = mins(n.from); const to = mins(n.to); const m = eatMinutes(ms);
  if (from == null || to == null || from === to) return false;
  return from > to ? (m >= from || m < to) : (m >= from && m < to);
}

function merged(v) {
  const words = {};
  for (const k of WORD_KINDS) words[k] = { ...DEFAULT_WORDS[k], ...((v.words && v.words[k]) || {}) };
  return {
    words,
    night: { ...SCHOOL_DEFAULTS.night, ...(v.night || {}) },
    // A class the school wrote replaces the default; null takes a class's format away.
    formats: Object.fromEntries(Object.entries({ ...SCHOOL_DEFAULTS.formats, ...(v.formats || {}) }).filter(([, f]) => f)),
    auto: { ...SCHOOL_DEFAULTS.auto, ...(v.auto || {}) },
    friday: { ...SCHOOL_DEFAULTS.friday, ...(v.friday || {}) },
    exams: { ...SCHOOL_DEFAULTS.exams, ...(v.exams || {}) },
    calAsk: v.calAsk == null ? SCHOOL_DEFAULTS.calAsk : v.calAsk,
    updatedBy: v.updatedBy || null, updatedAt: v.updatedAt || null,
  };
}

const cache = new WeakMap(); // db -> Map(schoolId -> { at, v })
const KEEP_MS = 20000;
export async function schoolSettings(db, schoolId) {
  const key = (db && db.__raw) || db; // the counting wrapper and the database itself share one cache
  let m = cache.get(key); if (!m) { m = new Map(); cache.set(key, m); }
  const hit = m.get(schoolId); const t = Date.now();
  if (hit && t - hit.at < KEEP_MS) return hit.v;
  let raw = {};
  try {
    const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, SCHOOL_ROUND).first();
    raw = r ? JSON.parse(r.settings) : {};
  } catch (_) { raw = {}; }
  const v = merged(raw);
  m.set(schoolId, { at: t, v });
  return v;
}
async function rawOf(db, schoolId) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, SCHOOL_ROUND).first();
  return r ? JSON.parse(r.settings) : {};
}

/** The word for a kind of work: lang 'sw' or 'en'. An unknown kind is "homework". */
export function wordOf(ss, kind, lang) {
  const words = (ss && ss.words) || DEFAULT_WORDS;
  const k = kind === 'likizo' ? 'holiday' : kind; // the first papers were written 'likizo'
  const w = words[k] || words.homework || DEFAULT_WORDS.homework;
  return w[lang === 'en' ? 'en' : 'sw'];
}
/** The word inside a Swahili sentence: "kazi ya likizo" (a word in capitals such as CAT stays). */
export const inSentence = (w) => (w && /^[A-Z][a-z]/.test(w) ? w[0].toLowerCase() + w.slice(1) : w);
/** All words for a page, in one language. */
export const wordsFor = (ss, lang) => Object.fromEntries(WORD_KINDS.map((k) => [k, wordOf(ss, k, lang)]));

/** The total marks of a class format: (questions - last) x marks + last x lastMarks. */
export const formatTotal = (f) => (Number(f.questions) - Number(f.lastCount || 0)) * Number(f.marks) + Number(f.lastCount || 0) * Number(f.lastMarks || 0);

const bad = (sw, en) => { throw new HttpError(400, 'BAD_SETTING', sw, en); };
const num = (x) => (x === '' || x == null ? NaN : Number(x));
/** Checks one class format; returns it clean. */
function cleanFormat(cls, f) {
  const q = num(f.questions); const mk = num(f.marks); const lc = f.lastCount === '' || f.lastCount == null ? 0 : num(f.lastCount);
  const lm = lc ? num(f.lastMarks) : 0; const out = f.outOf === '' || f.outOf == null ? 0 : num(f.outOf);
  if (!Number.isInteger(q) || q < 1 || q > 200) bad(`${cls}: idadi ya maswali iwe 1 hadi 200.`, 'questions 1-200');
  const okMark = (x) => Number.isFinite(x) && x > 0 && x <= 50 && Number.isInteger(x * 4);
  if (!okMark(mk)) bad(`${cls}: alama za kila swali ziwe kama 1, 2 au 0.5.`, 'marks');
  if (!Number.isInteger(lc) || lc < 0 || lc >= q) bad(`${cls}: maswali ya mwisho yawe machache kuliko maswali yote.`, 'lastCount');
  if (lc && !okMark(lm)) bad(`${cls}: alama za maswali ya mwisho ziwe kama 2 au 3.`, 'lastMarks');
  const total = formatTotal({ questions: q, marks: mk, lastCount: lc, lastMarks: lm });
  if (out && (!Number.isInteger(out) || out < total || !Number.isInteger(out / total))) {
    bad(`${cls}: jumla ni ${total}. "Kati ya" iwe ${total} mara 1, 2, 3… (mfano ${total * 2}), au iachwe tupu.`, 'outOf must be a whole multiple of the total');
  }
  return { questions: q, marks: mk, lastCount: lc, lastMarks: lm, outOf: out };
}

/** Saves what changed; returns the whole settings. Turning "send by itself" ON needs confirm. */
export async function saveSchoolSettings(db, schoolId, by, body, now, canonClass) {
  const v = body.settings || {};
  const raw = await rawOf(db, schoolId).catch(() => ({}));
  const next = { ...raw };
  if (v.words) {
    next.words = { ...(raw.words || {}) };
    for (const k of WORD_KINDS) {
      if (!v.words[k]) continue;
      const w = { ...(next.words[k] || {}) };
      for (const lang of ['sw', 'en']) {
        if (!(lang in v.words[k])) continue;
        const t = String(v.words[k][lang] || '').replace(/\s+/g, ' ').trim();
        if (t.length > 30) bad('Neno lisizidi herufi 30.', 'word too long');
        if (t) w[lang] = t; else delete w[lang]; // empty: back to the default
      }
      next.words[k] = w;
    }
  }
  if (v.night) {
    const from = String(v.night.from || ''); const to = String(v.night.to || '');
    if (!HHMM.test(from) || !HHMM.test(to)) bad('Andika saa kama 20:30 na 07:00.', 'night HH:MM');
    next.night = { from, to };
  }
  if (v.formats) {
    next.formats = { ...(raw.formats || {}) };
    for (const [c, f] of Object.entries(v.formats)) {
      const cls = canonClass(c);
      if (!cls) bad(`Darasa "${String(c).slice(0, 20)}" halijulikani.`, 'class');
      next.formats[cls] = f ? cleanFormat(cls, f) : null;
    }
  }
  const after = merged(next);
  if (v.auto) {
    const on = v.auto.on === true; const hour = String(v.auto.hour || after.auto.hour);
    if (!HHMM.test(hour)) bad('Andika saa kama 16:00.', 'auto hour HH:MM');
    if (on && !after.auto.on && body.confirm !== true) bad('Thibitisha kwanza.', 'confirm:true required to turn it on');
    const probe = Date.UTC(2027, 0, 1, 0, mins(hour)) - EAT; // that hour, Tanzania time
    if (on && nightAt(probe, after.night)) bad(`Saa ${hour} ni usiku kwa mipangilio yako. Chagua saa ya mchana.`, 'auto hour at night');
    next.auto = { on, hour };
  }
  if (v.friday) {
    const f = { ...after.friday, ...v.friday };
    const on = f.on === true; const day = Number(f.day); const hour = String(f.hour); const askHour = String(f.askHour);
    const closeHours = Number(f.closeHours); const questions = Number(f.questions);
    if (!Number.isInteger(day) || day < 0 || day > 6) bad('Chagua siku ya wiki.', 'friday day 0-6');
    if (!HHMM.test(hour) || !HHMM.test(askHour)) bad('Andika saa kama 15:00 na 09:00.', 'friday hours HH:MM');
    if (mins(askHour) >= mins(hour)) bad('Saa ya kuwauliza walimu iwe kabla ya saa ya kutuma kwa wazazi.', 'askHour must be before hour');
    if (!Number.isInteger(closeHours) || closeHours < 1 || closeHours > 168) bad('Muda wa kazi kuwa wazi uwe saa 1 hadi 168.', 'closeHours 1-168');
    if (!Number.isInteger(questions) || questions < 1 || questions > 60) bad('Idadi ya maswali iwe 1 hadi 60.', 'questions 1-60');
    if (on && !after.friday.on && body.confirm !== true) bad('Thibitisha kwanza.', 'confirm:true required to turn it on');
    for (const h of [hour, askHour]) if (on && nightAt(Date.UTC(2027, 0, 1, 0, mins(h)) - EAT, after.night)) bad(`Saa ${h} ni usiku kwa mipangilio yako. Chagua saa ya mchana.`, 'friday hour at night');
    next.friday = { on, day, hour, askHour, closeHours, questions };
  }
  if (v.calAsk != null) {
    const d = String(v.calAsk);
    if (d && !(/^(0[7-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d) && new Date(`2027-${d}T00:00:00Z`).toISOString().slice(5, 10) === d)) bad('Siku ya kuuliza kalenda: kati ya 1 Julai na 31 Desemba.', 'The day to ask for the calendar: from 1 July to 31 December.');
    next.calAsk = d;
  }
  if (v.exams) {
    const x = { ...after.exams, ...v.exams }; const on = x.on === true; const askDays = Number(x.askDays); const readyDays = Number(x.readyDays); const hour = String(x.hour);
    if (!HHMM.test(hour)) bad('Andika saa kama 09:00.', 'Write the hour like 09:00.');
    if (!Number.isInteger(readyDays) || readyDays < 0 || readyDays > 14) bad('Siku za kuwa tayari: 0 hadi 14.', 'Ready days: 0 to 14.');
    if (!Number.isInteger(askDays) || askDays <= readyDays || askDays > 30) bad('Walimu waulizwe kabla ya siku ya kuwa tayari (hadi siku 30).', 'Ask the teachers earlier than the ready day (at most 30 days).');
    if (on && !after.exams.on && body.confirm !== true) bad('Thibitisha kwanza.', 'confirm:true required to turn it on');
    if (on && nightAt(Date.UTC(2027, 0, 1, 0, mins(hour)) - EAT, after.night)) bad(`Saa ${hour} ni usiku kwa mipangilio yako.`, 'This hour is in the night hours.');
    next.exams = { on, askDays, readyDays, hour };
  }
  if (v.night && next.auto && next.auto.on) {
    const probe = Date.UTC(2027, 0, 1, 0, mins(next.auto.hour)) - EAT;
    if (nightAt(probe, next.night)) bad(`Saa ya kutuma kwa yenyewe (${next.auto.hour}) itakuwa usiku. Badilisha saa hiyo kwanza.`, 'auto hour would be at night');
  }
  next.updatedBy = String(by || '').slice(0, 120); next.updatedAt = now;
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(schoolId, SCHOOL_ROUND, JSON.stringify(next), next.updatedBy, now).run();
  const m = cache.get((db && db.__raw) || db); if (m) m.delete(schoolId);
  return merged(next);
}

/** Is it the school's "send by itself" hour now (that hour, up to 59 minutes after)? */
export function autoHourNow(ss, now) {
  if (!ss.auto || !ss.auto.on) return false;
  const h = mins(ss.auto.hour); if (h == null) return false;
  const m = eatMinutes(now);
  return m >= h && m < h + 60 && !nightAt(now, ss.night);
}
