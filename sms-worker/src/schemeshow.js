// "Show me" (master list item 8): one book from its table of contents to the weekend homework, inside SoMAp.
//  GET  /kazi/show?school&bank&date   the chain for one book: contents, the scheme week by week, what the lesson plan
//                                      and the notes get on that day, and the weekend homework the Friday of that week
//  POST /kazi/show/test               { schoolId, bankIds:[..], date, confirm:true }: the weekend homework of those books as
//                                      TEST copies (round onyesho-<day>-jaribio), teacher link and family link by SMS to
//                                      the test number only. Real families and teachers never get anything from here.
import { _k, kaziPump, parentText, teacherText } from './kazi.js';
import { HttpError } from './http.js';
import smsCore from '../../shared/sms_core.js';
import { schoolSettings, wordOf } from './kazisettings.js';
import { banksFor, paperStatements } from './kazinew.js';
import { calendarWeeks, counts as bankCounts, schemeOf, schemeView } from './scheme.js';
import { fillFor } from './schemefill.js';
import { buildFriday } from './friday.js';
import { logPress } from './academic.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
/** The school's weekend-homework day of the week of a date (Friday by default). */
function weekendDay(day, ss) {
  const d = new Date(`${day}T00:00:00Z`); const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000);
  const want = Number(ss.friday && ss.friday.day != null ? ss.friday.day : 5);
  return new Date(monday.getTime() + ((want + 6) % 7) * 86400000).toISOString().slice(0, 10);
}
function testPhone(env) {
  const p = String(env.KAZI_TEST_PHONES || '').split(/[,\s]+/).map((x) => smsCore.normalizeTzPhone(x)).find((x) => x.status === 'VALID');
  if (!p) throw new HttpError(409, 'NO_TEST_PHONE', 'Namba ya majaribio haijawekwa.', 'KAZI_TEST_PHONES is empty.');
  return p.msisdn;
}

export async function showGet(env, staff, url, fb) {
  _k.assertAdmin(staff);
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const banks = await banksFor(db, schoolId);
  const list = banks.map((b) => ({ id: b.id, cls: b.cls, subject: b.subject }));
  const bank = banks.find((b) => b.id === String(url.searchParams.get('bank') || '')) || null;
  const today = new Date(now + _k.EAT).toISOString().slice(0, 10);
  const day = DAY_RE.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : today;
  if (!bank) return { ok: true, banks: list, testPhone: _k.maskPhone(testPhone(env)) };
  const ss = await schoolSettings(db, schoolId);
  const year = Number(day.slice(0, 4));
  const weeks = await calendarWeeks(env, fb, schoolId, year, now);
  const topics = JSON.parse(bank.topics || '[]');
  const titles = new Map(topics.map((t) => [t.id, t.title]));
  const sc = await schemeOf(env, schoolId, year, bank, weeks, await bankCounts(db, schoolId, bank.id));
  const v = schemeView(sc, weeks, titles, day);
  const { results: nrows } = await db.prepare('SELECT topic_id, length(body) AS n FROM kazi_book_notes WHERE school_id = ?1 AND bank_id = ?2').bind(schoolId, bank.id).all();
  const tocRow = await db.prepare("SELECT body FROM kazi_book_notes WHERE school_id = ?1 AND bank_id = ?2 AND topic_id = '_toc'").bind(schoolId, bank.id).first();
  let toc = []; try { toc = tocRow ? JSON.parse(tocRow.body) : []; } catch (_) { toc = []; }
  const withNotes = new Set((nrows || []).filter((r) => r.topic_id !== '_toc' && Number(r.n) > 0).map((r) => r.topic_id));
  const q = new URL('https://x/'); q.searchParams.set('cls', bank.cls); q.searchParams.set('subject', bank.subject); q.searchParams.set('date', day);
  const fill = await fillFor(env, schoolId, q, fb);
  const fday = weekendDay(day, ss);
  const built = await buildFriday(env, schoolId, fday, now, ss, fb, [bank.id]);
  const fr = built.papers[0];
  return {
    ok: true, banks: list, testPhone: _k.maskPhone(testPhone(env)),
    bank: { id: bank.id, cls: bank.cls, subject: bank.subject, language: bank.language || 'en', topics: topics.length, notes: withNotes.size },
    toc, topics: topics.map((t) => ({ id: t.id, chapter: t.chapter, title: t.title, notes: withNotes.has(t.id) })),
    scheme: { status: v.status, confirmedBy: v.confirmedBy, weeks: v.weeks.map((w) => ({ week: w.week, kind: w.kind, topic: w.title, sub: w.sub, now: w.now })) },
    day, fill,
    friday: fr ? { day: fday, first: titles.get(fr.first) || fr.first, thisWeek: fr.paper.friday.thisWeek === fr.first, choices: fr.paper.friday.choices.map((c) => titles.get(c) || c), questions: fr.questions }
      : { day: fday, skipped: (built.skipped[0] && built.skipped[0].why) || 'NONE' },
    settings: ss.friday,
  };
}

export async function showTest(env, staff, body, fb) {
  _k.assertAdmin(staff);
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const db = env.DB; const schoolId = staff.schoolId; const now = _k.nowOf(env);
  const phone = testPhone(env);
  const ss = await schoolSettings(db, schoolId);
  const today = new Date(now + _k.EAT).toISOString().slice(0, 10);
  const day = weekendDay(DAY_RE.test(body.date || '') ? body.date : today, ss);
  const ids = (Array.isArray(body.bankIds) ? body.bankIds : []).map((x) => _k.s(x, 80)).slice(0, 6);
  if (!ids.length) throw new HttpError(400, 'NO_BANK', 'Chagua kitabu.', 'Choose a book.');
  const built = await buildFriday(env, schoolId, day, now, ss, fb, ids);
  if (!built.papers.length) throw new HttpError(409, 'NOTHING', 'Hakuna kazi ya wiki hiyo kwa vitabu hivi (si wiki ya masomo, au hakuna maswali).', 'Nothing to make for that week.');
  const round = `onyesho-${day.replace(/-/g, '')}-jaribio`;
  const who = JSON.stringify([{ id: 'jaribio', name: 'Jaribio', phone }]);
  const stmts = [];
  const names = ['Amani', 'Neema', 'Baraka', 'Zawadi', 'Imani', 'Upendo'];
  const kids = [];
  built.papers.forEach((x, i) => {
    kids.push({ studentId: `jaribio-${i + 1}`, name: names[i % names.length], cls: x.bank.cls });
  });
  for (const x of built.papers) {
    const id = `${round}~${slug(x.bank.cls)}~${slug(x.bank.subject_key || x.bank.subject)}`;
    const json = JSON.stringify(x.paper);
    // A test copy (source_id set): never counted, never sent to a real family; a second press makes it again.
    stmts.push(db.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, source_id, status, teacher_ids, teacher_sms_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, 'weekend', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 'onyesho', 'waiting', ?11, ?12, ?12, ?12)
      ON CONFLICT(school_id, id) DO UPDATE SET paper = excluded.paper, original = excluded.original, status = 'waiting', released_at = NULL, decided_at = NULL, return_reason = NULL, no_answer = 0, updated_at = excluded.updated_at`)
      .bind(schoolId, id, round, built.year, x.bank.cls, x.bank.subject, x.bank.subject_key, x.paper.title, x.paper.language, json, who, now));
    stmts.push(db.prepare('DELETE FROM kazi_attempts WHERE school_id = ?1 AND paper_id = ?2').bind(schoolId, id));
    const pics = await paperStatements(db, schoolId, id, round, 'weekend', built.year, { cls: x.bank.cls, subject: x.bank.subject, subjectKey: x.bank.subject_key, title: x.paper.title, language: x.paper.language, paper: x.paper, picFrom: x.bank.id }, now);
    stmts.push(...pics.slice(1)); // only the picture copies (the paper row is written above, as a test copy)
  }
  stmts.push(db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`)
    .bind(schoolId, round, JSON.stringify({ opensAt: now, closesAt: now + 7 * _k.DAY, showAnswers: 'after_close', reminderHours: 2, stopped: false, friday: true }), staff.email, now));
  await db.batch(stmts);
  const exp = now + 7 * _k.DAY;
  const t = await _k.upsertLink(db, { schoolId, round, kind: 'teacher', ref: 'jaribio', owner: 'jaribio', name: 'Jaribio', phone, isTest: true, expiresAt: exp, now });
  const f = await _k.upsertLink(db, { schoolId, round, kind: 'family', ref: `jaribio:${phone}`, phone, children: kids, isTest: true, expiresAt: exp, now });
  await db.prepare('UPDATE kazi_links SET children = ?2 WHERE key = ?1').bind(f.key, JSON.stringify(kids)).run();
  const word = wordOf(ss, 'weekend', 'sw');
  await _k.queueSms(db, { schoolId, round, kind: 'teacher', linkKey: t.key, msisdn: phone, text: teacherText(schoolId, 'Jaribio', t.key, false, word), now });
  await _k.queueSms(db, { schoolId, round, kind: 'family', linkKey: f.key, msisdn: phone, text: parentText(schoolId, kids, f.key, word), now: now + 1 });
  await db.prepare('UPDATE kazi_links SET sms_at = ?2 WHERE key IN (?1, ?3)').bind(t.key, now, f.key).run();
  const sent = await kaziPump(env, schoolId, round, staff.email);
  await logPress(db, schoolId, staff, `Onyesho (jaribio) · ${built.papers.map((x) => x.bank.cls + ' ' + x.bank.subject).join(', ')} · SMS kwa namba ya majaribio tu`, now).catch(() => null);
  return { ok: true, round, day, papers: built.papers.map((x) => ({ cls: x.bank.cls, subject: x.bank.subject, questions: x.questions })),
    teacherUrl: `https://${_k.SITE}/kazi/t/?k=${t.key}`, familyUrl: `https://${_k.SITE}/kazi/?k=${f.key}`, sms: sent, phone: _k.maskPhone(phone) };
}
