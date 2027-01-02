// Academic dashboard (Part A6). The academic teacher (teacherType "Academic Teacher" in that year's teachers_config)
// opens academic.html with a private link (academic.html?ak=<key>) sent by SMS when the director presses
// "Tuma kiungo kwa mwalimu wa taaluma" in the Kazi card. With it the page shows the homework card and the
// "Maendeleo ya watoto" card: papers, approvals, results, settings, and the SMS buttons.
// The Worker checks the right on EVERY call: the link must be live and its owner must still be the school's
// academic teacher this year (a hidden button is not enough); only that school; only the Kazi routes below.
// Every press of a send button is written down (who and when) and shown in the card.
import { _k, kaziPump } from './kazi.js';
import { HttpError } from './http.js';
import smsCore from '../../shared/sms_core.js';
import { createFirebaseReader } from './firebase.js';

export const ROUND = 'academic';
const PRESS_ROUND = 'presses';
const ACADEMIC_RE = /^\s*academic\s+teacher\s*$/i;
const eatYear = (ms) => new Date(ms + 3 * 3600 * 1000).getUTCFullYear();
const prefixOf = (schoolId) => (schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`);
// The academic teacher may use the Kazi card and the follow-up card; never the book files, the reader switch,
// the kind of a book, or a family's link (those stay with the school admin).
const ALLOWED = [
  /^\/kazi\/(admin|new|settings|school-settings|send|pump|retry|test|student|office-link)$/,
  /^\/kazi\/banks(\/(send|open|settings))?$/, /^\/kazi\/books$/, /^\/kazi\/exams(\/(make|approve|print))?$/, /^\/kazi\/calendar$/, /^\/kazi\/schemes(\/send)?$/, /^\/kazi\/maendeleo(\/(child|settings))?$/,
];
export const academicPath = (method, path) => ALLOWED.some((re) => re.test(path));

/** Who holds this academic link, checked now against the year's teachers list. */
export async function academicStaff(request, env, ctx, key) {
  const link = await _k.guardedLink(request, env, ctx, _k.s(key, 20), [ROUND]);
  const fb = createFirebaseReader(env);
  const now = _k.nowOf(env); const y = eatYear(now);
  const pre = prefixOf(link.school_id);
  // This year's list; while the new year's list has no academic teacher yet, last year's.
  let ok = false;
  for (const yr of [y, y - 1]) {
    const cfg = (await fb.get(`${pre}years/${yr}/teachers_config`)) || {};
    const anyAcademic = Object.values(cfg).some((t) => t && t.active !== false && ACADEMIC_RE.test(String(t.teacherType || '')));
    const me = cfg[link.owner];
    if (me && me.active !== false && ACADEMIC_RE.test(String(me.teacherType || ''))) { ok = true; break; }
    if (anyAcademic) break; // the year has its own academic teacher, and it is not this person
  }
  if (!ok) throw new HttpError(403, 'NOT_ACADEMIC', 'Kiungo hiki si cha mwalimu wa taaluma wa mwaka huu.', 'Not the academic teacher of this year.');
  if (!Number(link.is_test)) _k.countView(env, ctx, link.key, now);
  return { email: `Mwalimu wa taaluma ${link.name || ''}`.trim(), name: link.name || '', isHq: false, schoolId: link.school_id, schoolName: '', role: 'academic',
    belongs: true, isAcademic: true, academicId: link.owner, test: Boolean(Number(link.is_test)), reason: '' };
}

/** Who pressed a send button, and when (the last 30, newest first). */
export async function logPress(db, schoolId, staff, what, now) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, PRESS_ROUND).first().catch(() => null);
  let list = []; try { list = r ? JSON.parse(r.settings).list || [] : []; } catch (_) { list = []; }
  const who = staff.isAcademic ? staff.email : staff.isHq ? `HQ (${staff.email})` : String(staff.email || 'admin');
  list.unshift({ by: who, at: now, what: String(what).slice(0, 120) });
  await db.prepare(`INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(school_id, round) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(schoolId, PRESS_ROUND, JSON.stringify({ list: list.slice(0, 30) }), who, now).run();
}
export async function pressesOf(db, schoolId) {
  const r = await db.prepare('SELECT settings FROM kazi_rounds WHERE school_id = ?1 AND round = ?2').bind(schoolId, PRESS_ROUND).first().catch(() => null);
  try { return r ? JSON.parse(r.settings).list || [] : []; } catch (_) { return []; }
}

function adminOnly(staff) {
  if (staff.isAcademic) throw new HttpError(403, 'ADMIN_ONLY', 'Hii ni ya admin wa shule pekee.', 'School admin or HQ only.');
  _k.assertAdmin(staff);
}

/** One SMS part always: the longest words that fit (a long name or school name gets the shorter words). */
function smsText(schoolId, name, key, test) {
  const link = `${_k.SITE}/academic.html?ak=${key}`; const lead = `${_k.schoolSms(schoolId)}: ${test ? 'JARIBIO - ' : ''}`;
  const tries = [
    `${lead}Mwalimu ${name}, ukurasa wako wa taaluma: kazi za nyumbani, mazoezi na maendeleo ya watoto. Usimpe mtu: ${link}`,
    `${lead}Mwalimu ${name}, ukurasa wako wa taaluma (kazi na maendeleo ya watoto): ${link}`,
    `${lead}Ukurasa wa mwalimu wa taaluma: ${link}`,
  ];
  return tries.find((x) => _k.onePart(x)) || tries[tries.length - 1];
}

/** The academic teacher(s) of the year (or of last year while this year's list has none), and their links. */
async function academicsOf(env, fb, schoolId, now) {
  const y = eatYear(now);
  let list = (await _k.teacherMap(fb, schoolId, y)).academic || [];
  if (!list.length) list = (await _k.teacherMap(fb, schoolId, y - 1)).academic || [];
  return list;
}

export async function academicLinks(env, staff, fb) {
  adminOnly(staff);
  const db = env.DB; const now = _k.nowOf(env);
  const people = fb ? await academicsOf(env, fb, staff.schoolId, now).catch(() => []) : [];
  const { results } = await db.prepare("SELECT owner, name, sms_at, views, last_view_at, is_test FROM kazi_links WHERE school_id = ?1 AND kind = 'academic' AND ended_at IS NULL").bind(staff.schoolId).all();
  return { ok: true, people: people.map((p) => {
    const l = (results || []).find((r) => r.owner === p.id && !Number(r.is_test));
    return { id: p.id, name: p.name, hasPhone: Boolean(p.phone), phone: p.phone ? _k.maskPhone(p.phone) : '', sentAt: l ? Number(l.sms_at || 0) : 0, views: l ? Number(l.views || 0) : 0, lastView: l ? Number(l.last_view_at || 0) : 0 };
  }), example: smsText(staff.schoolId, 'Rehema', 'XXXXXXXXXXXXXX'), presses: await pressesOf(db, staff.schoolId) };
}

/** Send the academic link: to the academic teacher(s) (the director's press), or a test copy to a test phone only. */
export async function academicSend(env, staff, body, fb) {
  adminOnly(staff);
  if (body.confirm !== true) throw new HttpError(400, 'CONFIRM', 'Thibitisha kwanza.', 'confirm:true required.');
  const db = env.DB; const now = _k.nowOf(env); const schoolId = staff.schoolId;
  const people = await academicsOf(env, fb, schoolId, now);
  if (!people.length) throw new HttpError(409, 'NO_ACADEMIC', 'Shule haina mwalimu wa taaluma kwenye orodha ya walimu (teacherType "Academic Teacher").', 'No academic teacher in teachers_config.');
  const exp = now + 400 * _k.DAY;
  let queued = 0;
  if (body.test === true) {
    const testPhone = String(env.KAZI_TEST_PHONES || '').split(/[,\s]+/).map((x) => smsCore.normalizeTzPhone(x)).filter((x) => x.status === 'VALID').map((x) => x.msisdn)[0];
    if (!testPhone) throw new HttpError(409, 'NO_TEST_PHONE', 'Hakuna namba ya majaribio.', 'KAZI_TEST_PHONES is empty.');
    const p = people[0];
    const l = await _k.upsertLink(db, { schoolId, round: ROUND, kind: ROUND, ref: `test:${p.id}`, owner: p.id, name: p.name, phone: testPhone, children: null, isTest: 1, expiresAt: now + 7 * _k.DAY, now });
    await _k.queueSms(db, { schoolId, round: ROUND, kind: ROUND, linkKey: l.key, msisdn: testPhone, text: smsText(schoolId, p.name, l.key, true), now });
    queued = 1;
  } else {
    for (const p of people) {
      if (!p.phone) continue;
      const l = await _k.upsertLink(db, { schoolId, round: ROUND, kind: ROUND, ref: p.id, owner: p.id, name: p.name, phone: p.phone, children: null, isTest: 0, expiresAt: exp, now });
      if (l.sms_at && body.again !== true) continue; // never twice, unless pressed again on purpose
      await _k.queueSms(db, { schoolId, round: ROUND, kind: ROUND, linkKey: l.key, msisdn: p.phone, text: smsText(schoolId, p.name, l.key), now });
      await db.prepare('UPDATE kazi_links SET sms_at = ?2 WHERE key = ?1').bind(l.key, now).run();
      queued++;
    }
  }
  await logPress(db, schoolId, staff, body.test === true ? 'Kiungo cha mwalimu wa taaluma (jaribio)' : `Kiungo cha mwalimu wa taaluma (${queued})`, now);
  const sent = queued ? await kaziPump(env, schoolId, ROUND, staff.email) : null;
  return { ok: true, queued, sent };
}
