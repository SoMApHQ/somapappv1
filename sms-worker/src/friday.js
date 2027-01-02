// Weekend homework by itself (master list item 7). Only for a school that turned the switch ON in the Kazi card
// (settings.friday, starts OFF). Nothing is fixed here: the day, the hours, how long it stays open and the number of
// questions are the school's settings.
//  - On the day, at the "ask" hour: for every class and subject with a book, a DRAFT paper from the topic the scheme
//    teaches this week (questions from the book's bank), then the usual teacher SMS with the teacher's link.
//  - The teacher says Yes (approve) or No: No shows three other topics taught before, or the teacher types a topic of the
//    book. The paper is made again from the topic chosen, and is approved.
//  - No reply: the usual second SMS half way, and at the family hour the first choice goes.
//  - At the family hour: one SMS per family (the family's one link), as "Tuma kwa wazazi".
import { _k, kaziSend } from './kazi.js';
import { READY, byTopic, countRows } from './bankcounts.js';
import { HttpError } from './http.js';
import { eatMinutes, mins, nightAt, schoolSettings } from './kazisettings.js';
import { bankRows, banksFor, openRow, paperStatements } from './kazinew.js';
import { openPaperSigs, pickQuestions, sameQuestion, sigOf } from './practice.js';
import { calendarWeeks, counts as bankCounts, schemeOf, weekPlan } from './scheme.js';
import { mondayOfDay } from './schemefill.js';
import { createFirebaseReader } from './firebase.js';
import { logPress } from './academic.js';
import { sha256Hex } from './util.js';

const eatDay = (ms) => new Date(ms + _k.EAT).toISOString().slice(0, 10);
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
const TOPIC_RE = /^t\d{2,3}$/;
export const fridayRound = (day) => `weekend-${day.replace(/-/g, '')}`;
const autoStaff = (schoolId, ss) => ({ schoolId, email: `auto:SoMAp kwa yenyewe (kazi ya wikendi, saa ${ss.friday.hour})`, isAuto: true, belongs: true });

/** This week's topic and the topics taught before it (most recent first), from the bank's scheme. */
function weekTopics(sc, weeks, week) {
  const plan = weekPlan(sc.units, sc.starts, weeks);
  const w = plan.find((x) => x.week === week);
  if (!w || w.kind !== 'teach' || w.sub == null) return null;
  const before = [];
  for (const x of plan) if (x.week < week && x.kind === 'teach' && x.sub && !before.includes(x.sub)) before.push(x.sub);
  return { first: w.sub, before: before.reverse().filter((t) => t !== w.sub) };
}

/** The free questions of a topic. The book is read ONCE, and only the topics asked for are unpacked (19 books, 20,000 questions). */
async function poolsOf(db, schoolId, bank, sigs) {
  const blocked = sigs.filter((x) => x.cls === bank.cls && x.key === bank.subject_key).map((x) => x.sig);
  const byT = new Map();
  for (const r of await bankRows(db, schoolId, bank.id)) { if (!byT.has(r.topic)) byT.set(r.topic, []); byT.get(r.topic).push(r); }
  const free = (r) => !blocked.some((b) => sameQuestion(sigOf(r.q), b));
  return {
    all: (t) => (byT.get(t) || []).map(openRow).filter((r) => !r.q.removed && free(r)),
    any: (t) => (byT.get(t) || []).some((x) => { const r = openRow(x); return !r.q.removed && free(r); }),
  };
}
function paperOf(bank, picked, topic, friday) {
  const titles = new Map(JSON.parse(bank.topics || '[]').map((t) => [t.id, t.title]));
  const qs = picked.sort((a, b) => Number(a.n) - Number(b.n)).map((r, i) => ({ ...r.q, n: i + 1, qid: r.qid, topic: r.topic, section: titles.get(r.topic) || r.q.section || '' }));
  return { title: `${bank.cls} ${bank.subject}`, language: bank.language || 'en', questions: qs, fromBank: bank.id, friday: { ...friday, chosen: topic } };
}

/** The weekend papers of a day (nothing written): for every bank, or only the banks named. */
export async function buildFriday(env, schoolId, day, now, ss, fb, onlyBanks, bankList) {
  const db = env.DB; const f = ss.friday;
  const year = Number(day.slice(0, 4)); const week = mondayOfDay(day);
  const weeks = await calendarWeeks(env, fb, schoolId, year, now);
  const sigs = await openPaperSigs(db, schoolId, now);
  const out = []; const skipped = [];
  for (const bank of (bankList || await banksFor(db, schoolId)).filter((b) => !onlyBanks || onlyBanks.includes(b.id))) {
    const sc = await schemeOf(env, schoolId, year, bank, weeks, await bankCounts(db, schoolId, bank.id));
    const wt = weekTopics(sc, weeks, week);
    if (!wt) { skipped.push({ cls: bank.cls, subject: bank.subject, why: 'NOT_TEACHING' }); continue; }
    // The first choice: this week's topic; if it has no question left, the most recent topic before it that has.
    const order = [wt.first, ...wt.before, ...(sc.always || []).filter((t) => t !== wt.first)];
    const pools = await poolsOf(db, schoolId, bank, sigs);
    let first = null; let qs = [];
    for (const t of order) { qs = pools.all(t); if (qs.length) { first = t; break; } }
    if (!first) { skipped.push({ cls: bank.cls, subject: bank.subject, why: 'NO_QUESTIONS' }); continue; }
    const choices = [];
    for (const t of order) { if (choices.length >= 3) break; if (t !== first && pools.any(t)) choices.push(t); }
    const seed = (await sha256Hex(`friday|${schoolId}|${fridayRound(day)}|${bank.id}|${first}`)).slice(0, 16);
    const picked = pickQuestions(qs, [], Math.max(1, Number(f.questions) || 10), seed);
    const paper = paperOf(bank, picked, first, { first, thisWeek: wt.first, choices, week });
    out.push({ bank, paper, first, questions: picked.length });
  }
  return { papers: out, skipped, year };
}

const BANKS_PER_RUN = 4; // a few books in each run of the cron (every 10 minutes), so that no run is heavy
const PREP_MIN = 120;    // the drafts are prepared from two hours before the "ask" hour; nobody is asked before that hour
const makeKey = (day) => `fridaymake-${day.replace(/-/g, '')}`;

/** Makes the next few drafts of the round. What is done is kept (fridaymake-<day>), so a run that stops is carried on by the next. */
export async function makeFriday(env, schoolId, day, now, ss, fb) {
  const db = env.DB; const f = ss.friday; const round = fridayRound(day);
  const row = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, makeKey(day)).first();
  let st = null; try { st = row ? JSON.parse(row.settings) : null; } catch (_) { st = null; }
  if (st && st.complete) return { round, already: true, made: [], skipped: st.skipped || [], left: 0 };
  if (!st) {
    const had = await db.prepare('SELECT COUNT(*) AS n FROM kazi_papers WHERE school_id = ?1 AND round = ?2').bind(schoolId, round).first();
    if (Number(had && had.n)) return { round, already: true, made: [], skipped: [], left: 0 };
    st = { done: [], skipped: [] };
  }
  const banks = await banksFor(db, schoolId);
  const rest = banks.filter((b) => !st.done.includes(b.id)); const now_ = rest.slice(0, BANKS_PER_RUN); const left = rest.length - now_.length;
  const built = await buildFriday(env, schoolId, day, now, ss, fb, now_.map((b) => b.id), banks);
  const made = []; const stmts = [];
  for (const x of built.papers) {
    const id = `${round}~${slug(x.bank.cls)}~${slug(x.bank.subject_key || x.bank.subject)}`;
    stmts.push(...(await paperStatements(db, schoolId, id, round, 'weekend', built.year, { cls: x.bank.cls, subject: x.bank.subject, subjectKey: x.bank.subject_key, title: x.paper.title, language: x.paper.language, paper: x.paper, picFrom: x.bank.id }, now)));
    made.push({ id, cls: x.bank.cls, subject: x.bank.subject, topic: x.first, questions: x.questions });
  }
  if (made.length) {
    // Open from the family hour; the second SMS half way between asking and the family hour.
    const opensAt = Date.parse(`${day}T${f.hour}:00+03:00`);
    const reminderHours = Math.max(0.25, (mins(f.hour) - mins(f.askHour)) / 120);
    stmts.push(db.prepare('INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(school_id, round) DO NOTHING')
      .bind(schoolId, round, JSON.stringify({ opensAt, closesAt: opensAt + Number(f.closeHours) * _k.HOUR, showAnswers: 'after_close', reminderHours, stopped: false, friday: true }), 'auto:friday', now));
  }
  const next = { done: [...st.done, ...now_.map((b) => b.id)], skipped: [...st.skipped, ...built.skipped], complete: !left };
  stmts.push(db.prepare('INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at')
    .bind(schoolId, makeKey(day), JSON.stringify(next), 'auto:friday', now));
  await db.batch(stmts); // the papers and what is done, together or not at all
  return { round, made, skipped: next.skipped, left };
}

/** The cron: for each school with the switch ON, on its day, ask the teachers, then send to the families. */
export async function runFriday(env, now) {
  const db = env.DB; const out = { asked: 0, sent: 0 };
  const { results } = await db.prepare("SELECT school_id FROM kazi_rounds WHERE round = 'kazi-school' AND settings LIKE '%\"friday\"%'").all();
  for (const r of results || []) {
    const schoolId = r.school_id;
    const ss = await schoolSettings(db, schoolId); const f = ss.friday;
    if (!f || !f.on || nightAt(now, ss.night)) continue;
    if (new Date(now + _k.EAT).getUTCDay() !== Number(f.day)) continue;
    const m = eatMinutes(now); const ask = mins(f.askHour); const go = mins(f.hour);
    const day = eatDay(now); const round = fridayRound(day);
    const fb = createFirebaseReader(env);
    const staff = autoStaff(schoolId, ss);
    if (m >= ask - PREP_MIN && m < go) {
      const made = await makeFriday(env, schoolId, day, now, ss, fb);
      if (m < ask || made.left || made.made.length > 2) continue; // asked once, when every paper is there (the next run, when this one was busy)
      // Papers nobody was asked about yet: also when an earlier run stopped half way.
      const wait = await db.prepare("SELECT COUNT(*) AS n FROM kazi_papers WHERE school_id = ?1 AND round = ?2 AND status = 'draft' AND source_id IS NULL AND teacher_sms_at IS NULL").bind(schoolId, round).first();
      const key = makeKey(day); const mk = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, key).first();
      const papers = Number((wait && wait.n) || 0);
      if (papers && mk && !JSON.parse(mk.settings).asked) {
        const res = await kaziSend(env, staff, { round, who: 'teachers', confirm: true }, fb).catch(() => null);
        if (!res) continue; // tried again in the next run
        out.asked += res.queued || 0;
        await db.prepare("UPDATE kazi_rounds SET settings = json_set(settings, '$.asked', ?3) WHERE school_id = ?1 AND round = ?2").bind(schoolId, key, now).run();
        await logPress(db, schoolId, { email: staff.email.slice(5) }, `Kazi ya wikendi ${day} · karatasi ${papers}, walimu wameulizwa (SMS ${res.queued || 0})`, now).catch(() => null);
      }
    } else if (m >= go && m < go + 180) {
      // No reply after the second SMS: the first choice goes.
      await db.prepare("UPDATE kazi_papers SET no_answer = 1 WHERE school_id = ?1 AND round = ?2 AND status = 'waiting' AND source_id IS NULL AND released_at IS NULL").bind(schoolId, round).run();
      let queued = 0;
      for (let i = 0; i < 4; i++) { // four groups of families in a run; the next run goes on
        let res;
        try { res = await kaziSend(env, staff, { round, who: 'parents', confirm: true }, fb); } catch (_) { break; }
        queued += res.queued; if (!res.left) break;
      }
      if (queued) { out.sent += queued; await logPress(db, schoolId, { email: staff.email.slice(5) }, `Kazi ya wikendi ${day} · kwa wazazi (SMS ${queued})`, now).catch(() => null); }
    }
  }
  return out;
}

/** The teacher's topics for a Friday paper: this week's, the three others, and every topic of the book to type one. */
export async function fridayChoices(db, schoolId, p, paper) {
  const fr = paper && paper.friday; if (!fr || !paper.fromBank) return null;
  const bank = await db.prepare('SELECT topics FROM kazi_banks WHERE school_id = ?1 AND id = ?2').bind(schoolId, paper.fromBank).first();
  const titles = new Map(JSON.parse((bank && bank.topics) || '[]').map((t) => [t.id, t.title]));
  const c = byTopic(await countRows(db, schoolId, [paper.fromBank]), paper.fromBank, READY);
  const has = new Set(Object.keys(c).filter((t) => c[t]));
  const one = (id) => ({ id, title: titles.get(id) || id });
  return { first: one(fr.first), chosen: one(fr.chosen || fr.first), thisWeek: fr.thisWeek === fr.first, choices: (fr.choices || []).map(one), all: [...titles.keys()].filter((id) => has.has(id)).map(one) };
}

/** The teacher said No and chose another topic: the paper is made again from it and approved. Never after it reached families. */
export async function fridayOther(env, link, p, topic, now) {
  const db = env.DB;
  const paper = JSON.parse(p.paper);
  if (!paper.friday || !paper.fromBank) throw new HttpError(400, 'NOT_FRIDAY', 'Kazi hii haina chaguo la mada.', 'Not a weekend paper.');
  if (p.released_at || p.status === 'returned') throw new HttpError(409, 'ALREADY_OUT', 'Kazi hii imeshatumwa kwa wazazi.', 'Already sent to families.');
  const t = _k.s(topic, 8);
  if (!TOPIC_RE.test(t)) throw new HttpError(400, 'BAD_TOPIC', 'Chagua mada.', 'Choose a topic.');
  const bank = await db.prepare('SELECT * FROM kazi_banks WHERE school_id = ?1 AND id = ?2').bind(link.school_id, paper.fromBank).first();
  if (!bank) throw new HttpError(404, 'NO_BANK', 'Kitabu hakipo.', 'Bank not found.');
  // This paper's own questions do not block (the teacher may go back to the first topic).
  const own = new Set(_k.active(paper).map((q) => JSON.stringify(sigOf(q))));
  const sigs = (await openPaperSigs(db, link.school_id, now)).filter((x) => !(x.cls === p.cls && own.has(JSON.stringify(x.sig))));
  const qs = (await poolsOf(db, link.school_id, bank, sigs)).all(t);
  if (!qs.length) throw new HttpError(409, 'NO_QUESTIONS', 'Mada hii haina maswali kwenye kitabu.', 'No questions for this topic.');
  const ss = await schoolSettings(db, link.school_id);
  const seed = (await sha256Hex(`friday|${link.school_id}|${p.round}|${bank.id}|${t}`)).slice(0, 16);
  const picked = pickQuestions(qs, [], Math.max(1, Number(ss.friday.questions) || 10), seed);
  const next = paperOf(bank, picked, t, paper.friday);
  const stmts = [db.prepare(`UPDATE kazi_papers SET paper = ?3, original = ?3, status = 'approved', decided_by = ?4, decided_at = ?5, no_answer = 0, updated_at = ?5 WHERE school_id = ?1 AND id = ?2 AND released_at IS NULL`)
    .bind(link.school_id, p.id, JSON.stringify(next), `teacher:${link.owner}`, now)];
  // The pictures the new questions use come with them (the old copies stay; they are small).
  const extra = await paperStatements(db, link.school_id, `${p.id}#tmp`, p.round, p.kind, p.year, { cls: p.cls, subject: p.subject, subjectKey: p.subject_key, title: p.title, language: p.language, paper: next, picFrom: bank.id }, now);
  for (const st of extra.slice(1)) stmts.push(st); // not the paper row itself: only the picture copies...
  await db.batch(stmts);
  // ...which were written under the temporary id: give them to the paper.
  await db.prepare("UPDATE OR IGNORE kazi_pictures SET paper_id = ?3 WHERE school_id = ?1 AND paper_id = ?2").bind(link.school_id, `${p.id}#tmp`, p.id).run();
  await db.prepare('DELETE FROM kazi_pictures WHERE school_id = ?1 AND paper_id = ?2').bind(link.school_id, `${p.id}#tmp`).run();
  return true;
}
