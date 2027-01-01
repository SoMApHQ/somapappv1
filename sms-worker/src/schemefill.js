// Part B 5 (master list item 6): the scheme fills the teacher's lesson plan and notes.
// GET /kazi/scheme/fill?school&cls&subject&date  (any signed-in staff of the school)
// Only suggestions for the topic and subtopic boxes (and the notes from the book); the page writes nothing by itself,
// a plan or note already saved is never touched, and where or how plans and notes are saved does not change.
import { _k } from './kazi.js';
import { HttpError, json } from './http.js';
import { createFirebaseReader } from './firebase.js';
import { isSafeKey } from './util.js';
import { calendarWeeks, counts as bankCounts, schemeOf, weekPlan } from './scheme.js';

const isTestBank = (id) => /^bank-test-/.test(String(id || ''));
const MIME_OK = /^image\/(png|jpeg|svg\+xml|webp|gif)$/;
// Pictures of the book notes (the reader names them <prefix>-n001.jpg ...); question pictures are never served here.
const NOTE_PIC = /-n\d{3}\.[a-z]+$/;

/** Monday (YYYY-MM-DD) of the week of a day. */
export function mondayOfDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10);
}
const after = (s) => { const t = String(s || ''); const i = t.indexOf(':'); return i >= 0 ? t.slice(i + 1).trim() : t.trim(); };

export async function schemeFill(env, staff, url, fb) {
  if (!staff.belongs && !staff.isHq) throw new HttpError(403, 'STAFF_ONLY', 'Walimu wa shule hii pekee.', 'Staff of this school only.');
  return fillFor(env, staff.schoolId, url, fb);
}

/**
 * The same for the worker pages (lessonplan.html, lessonnotes.html), which sign in with the worker id:
 * GET /kazi/scheme/fill/w?school&worker&cls&subject&date. Only an active teacher of that class and subject this year,
 * or the school's academic teacher, gets an answer.
 */
export async function schemeFillWorker(request, env, url) {
  const schoolId = String(url.searchParams.get('school') || 'socrates-school');
  const worker = String(url.searchParams.get('worker') || '');
  if (!isSafeKey(schoolId) || !/^[A-Za-z0-9_-]{2,64}$/.test(worker)) throw new HttpError(400, 'BAD_REQUEST', 'Ombi si sahihi.', 'Bad request.');
  const day = String(url.searchParams.get('date') || '').slice(0, 10);
  const year = /^\d{4}/.test(day) ? Number(day.slice(0, 4)) : new Date(_k.nowOf(env) + 3 * 3600 * 1000).getUTCFullYear();
  const fb = createFirebaseReader(env);
  const pre = schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`;
  const all = await fb.get(`${pre}years/${year}/teachers_config`).catch(() => null);
  let cfg = all && typeof all === 'object' ? all[worker] : null;
  // Early in the year the teacher's setup may still be last year's (the lesson plan page does the same).
  if (!cfg) { const prev = await fb.get(`${pre}years/${year - 1}/teachers_config`).catch(() => null); cfg = prev && typeof prev === 'object' ? prev[worker] : null; }
  const cls = _k.canonClass(url.searchParams.get('cls') || ''); const sk = _k.subjectKey(url.searchParams.get('subject') || '');
  const teaches = cfg && cfg.active !== false && (/academic/i.test(String(cfg.teacherType || ''))
    || Object.values(cfg.classSubjectMappings || {}).some((r) => r && _k.canonClass(r.class) === cls && Object.values(r.subjects || {}).some((s) => _k.subjectKey(s) === sk)));
  if (!teaches) return json({ found: false, why: 'NOT_YOURS' });
  return json(await fillFor(env, schoolId, url, fb));
}

export async function fillFor(env, schoolId, url, fb) {
  const db = env.DB;
  const day = String(url.searchParams.get('date') || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'BAD_DATE', 'Tarehe si sahihi.', 'Bad date.');
  const cls = _k.canonClass(url.searchParams.get('cls') || ''); const sk = _k.subjectKey(url.searchParams.get('subject') || '');
  if (!cls || !sk) return { found: false, why: 'NO_CLASS' };
  const { results } = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1').bind(schoolId).all();
  const bank = (results || []).find((b) => !Number(b.archived) && !isTestBank(b.id) && _k.canonClass(b.cls) === cls && (b.subject_key || _k.subjectKey(b.subject)) === sk);
  if (!bank) return { found: false, why: 'NO_BOOK' };
  const year = Number(day.slice(0, 4));
  const weeks = await calendarWeeks(env, fb, schoolId, year, _k.nowOf(env));
  const sc = await schemeOf(env, schoolId, year, bank, weeks, await bankCounts(db, schoolId, bank.id));
  const week = mondayOfDay(day);
  const w = weekPlan(sc.units, sc.starts, weeks).find((x) => x.week === week);
  const base = { found: false, bankId: bank.id, cls: bank.cls, subject: bank.subject, language: bank.language || 'en', status: sc.status, week };
  if (!w) return { ...base, why: 'NO_WEEK' };
  if (w.kind !== 'teach' || w.unit == null) return { ...base, why: w.kind === 'teach' ? 'NOT_STARTED' : 'NOT_TEACHING', kind: w.kind };
  const unit = sc.units[w.unit];
  const topics = JSON.parse(bank.topics || '[]');
  const sub = topics.find((t) => t.id === w.sub) || {};
  const rows = await db.prepare("SELECT topic_id, body FROM kazi_book_notes WHERE school_id = ?1 AND bank_id = ?2 AND topic_id = ?3").bind(schoolId, bank.id, w.sub).all().catch(() => ({ results: [] }));
  let notes = null;
  const row = (rows.results || [])[0];
  if (row) {
    let n; try { n = JSON.parse(row.body); } catch { n = { text: row.body }; }
    const names = (Array.isArray(n.pics) ? n.pics : []).map((p) => String(p).replace(/^pic:/, '')).slice(0, 8);
    const pics = [];
    if (names.length) {
      const { results: pr } = await db.prepare('SELECT id, name, mime FROM kazi_pictures WHERE school_id = ?1 AND paper_id = ?2 AND name IN (SELECT value FROM json_each(?3))').bind(schoolId, bank.id, JSON.stringify(names)).all();
      for (const name of names) {
        const p = (pr || []).find((x) => x.name === name);
        if (p && MIME_OK.test(p.mime) && NOTE_PIC.test(name)) pics.push({ name, url: `${env.WORKER_ORIGIN || 'https://somap-sms.somap.workers.dev'}/kazi/notes/pic?p=${p.id}` });
      }
    }
    notes = { subtopics: Array.isArray(n.subtopics) ? n.subtopics.map((x) => _k.s(x, 200)) : [], text: _k.s(n.text || '', 20000), pics };
  }
  return { ...base, found: true, topic: unit.title, chapter: unit.chapter, subtopic: after(sub.title) || sub.title || '', subtopicId: w.sub || null, notes };
}

/** A picture of the book notes, by its random id (GET /kazi/notes/pic?p=). Question pictures are never served here. */
export async function notesPicture(env, url) {
  const id = String(url.searchParams.get('p') || '');
  const pic = /^[A-Za-z0-9]{16,40}$/.test(id) ? await env.DB.prepare('SELECT mime, name, data FROM kazi_pictures WHERE id = ?1').bind(id).first() : null;
  if (!pic || !NOTE_PIC.test(pic.name) || !MIME_OK.test(pic.mime)) throw new HttpError(404, 'NO_PICTURE', 'Picha haipo.', 'No picture.');
  const bytes = pic.data instanceof Uint8Array ? pic.data : new Uint8Array(pic.data);
  return new Response(bytes, { status: 200, headers: { 'content-type': pic.mime, 'cache-control': 'private, max-age=86400', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}
