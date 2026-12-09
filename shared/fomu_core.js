/*
 * SoMAp "Fomu ya Kujiunga" (online joining form) — shared rules for the parent page (fj/),
 * the office pages, approvals, admission "Jiunge sasa", the SMS Worker and the tests.
 * Pure functions: no Firebase, no network.
 *
 *  - joiningYear(): from 1 November the form is for NEXT year; January–October it is for this year.
 *  - schools that are switched on, their form fee and form-number code (only Socrates for now);
 *  - classes, the payment plans each class may choose (2027 form), the child's age (information only);
 *  - NMB reference and duplicate-child rules;
 *  - every SMS, always one part (names are shortened, the link never);
 *  - link expiry and the draft-reminder schedule (at most 2).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sms_core.js'), require('./ada_fees.js'), require('./ada_core.js'));
  else root.SomapFomuCore = factory(root.SomapSmsCore, root.SomapAdaFees, root.SomapAdaCore);
})(typeof self !== 'undefined' ? self : this, function (smsCore, adaFees, adaCore) {
  'use strict';

  const EAT_OFFSET_MS = 3 * 3600 * 1000; // Tanzania: UTC+3, no daylight saving
  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;
  const LINK_BASE = 'somapv2i.com/fj/?k=';
  const PUBLIC_LINK = 'somapv2i.com/fj/';
  const KEY_RE = /^[A-Za-z0-9]{14}$/;

  // Schools whose joining form is switched on. The form fee is a per-school setting.
  const SCHOOLS = {
    'socrates-school': {
      on: true,
      code: 'SOC',
      fee: 10000,
      smsName: 'Socrates School',
      name: 'SOCRATES PRE AND PRIMARY SCHOOL',
      reg: 'REG. NO. EM.18066',
      box: 'P. O. Box 14256, Arusha, Tanzania',
      phones: ['+255 686 828 732', '+255 689 649 822'],
      email: 'socratesschool2020@gmail.com',
      place: 'Mkoa wa Arusha, Wilaya ya Arusha, Kata ya Sokoni One, Mtaa wa Long Dong',
      bank: { bank: 'NMB PLC', accountName: 'SOCRATES INVESTMENT LIMITED', accountNumber: '42810009574' },
    },
  };
  const DEFAULT_SCHOOL = 'socrates-school';
  function schoolConfig(id) { return SCHOOLS[String(id || '')] || null; }
  function isOn(id) { const s = schoolConfig(id); return Boolean(s && s.on); }
  function schoolByCode(code) {
    const c = String(code || '').trim().toUpperCase();
    const hit = Object.entries(SCHOOLS).find(([, s]) => s.code === c);
    return hit ? hit[0] : '';
  }

  // ------------------------------------------------------------------ dates (Tanzania time)
  function eatParts(ms) {
    const d = new Date(Number(ms) + EAT_OFFSET_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours() };
  }
  /** Midnight starting the given Tanzania calendar day, as UTC ms. */
  function eatDayMs(y, m, d) { return Date.UTC(y, m - 1, d) - EAT_OFFSET_MS; }
  /** The joining year for a moment: from 1 November it is next year's form. */
  function joiningYear(ms = Date.now()) {
    const p = eatParts(ms);
    return p.m >= 11 ? p.y + 1 : p.y;
  }
  /** "Jiunge sasa" opens on 1 January of the form's year (Tanzania time). */
  function joinOpenMs(year) { return eatDayMs(Number(year), 1, 1); }
  function canJoinNow(year, workingYear, ms = Date.now()) {
    return Number(workingYear) === Number(year) && Number(ms) >= joinOpenMs(year);
  }
  /** Unpaid links live until 31 March of the form year, and at least 60 days. */
  function draftExpiryMs(year, from = Date.now()) {
    return Math.max(eatDayMs(Number(year), 4, 1) - 1, Number(from) + 60 * DAY);
  }
  /** Approved forms can be downloaded until 31 December of the form year, and at least 60 days. */
  function approvedExpiryMs(year, from = Date.now()) {
    return Math.max(eatDayMs(Number(year) + 1, 1, 1) - 1, Number(from) + 60 * DAY);
  }
  const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  function dateSw(ms) { const p = eatParts(ms); return `${p.d} ${MONTHS_SW[p.m - 1]} ${p.y}`; }
  // Head of Finance alert timing (director, 2026-12-09): batched per hour, at most 6 a day per school,
  // none from 21:00 to 06:00 Tanzania time (held and sent at 06:00).
  const FIN_ALERT = { batchMs: 60 * 60 * 1000, perDay: 6, nightFrom: 21, nightTo: 6 };
  /** st = { day, sentToday, lastSentAt } of the school. Returns { send: true } or { hold, until }. */
  function financeAlertGate(st, now) {
    const H = 3600 * 1000;
    const p = eatParts(now);
    const six = eatDayMs(p.y, p.m, p.d) + FIN_ALERT.nightTo * H;
    if (p.h >= FIN_ALERT.nightFrom || p.h < FIN_ALERT.nightTo) return { hold: 'NIGHT', until: p.h < FIN_ALERT.nightTo ? six : six + 24 * H };
    const sentToday = st && st.day === isoDay(now) ? Number(st.sentToday || 0) : 0;
    if (sentToday >= FIN_ALERT.perDay) return { hold: 'DAILY_CAP', until: six + 24 * H };
    const last = Number(st && st.lastSentAt || 0);
    if (last && now - last < FIN_ALERT.batchMs) return { hold: 'BATCH', until: last + FIN_ALERT.batchMs };
    return { send: true, day: isoDay(now), sentToday };
  }
  function isoDay(ms) { const p = eatParts(ms); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; }

  // ------------------------------------------------------------------ classes and plans
  const CLASS_ORDER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
  const CHEKECHEA = ['Baby Class', 'Middle Class', 'Pre Unit Class'];
  function canonClass(c) { const x = adaCore.canonClass(c); return CLASS_ORDER.includes(x) ? x : ''; }
  function classSw(c) {
    const x = canonClass(c);
    if (!x) return '';
    if (x === 'Pre Unit Class') return 'Pre-Unit';
    if (x === 'Baby Class' || x === 'Middle Class') return x;
    return 'Darasa la ' + x.replace('Class ', '');
  }
  function classLong(c) {
    const x = canonClass(c);
    if (x === 'Baby Class' || x === 'Middle Class') return `Chekechea (${x})`;
    if (x === 'Pre Unit Class') return 'Chekechea (Pre-Unit)';
    return classSw(x);
  }

  const PLANS = {
    monthly: { id: 'monthly', sw: 'Kwa mwezi', reg: 'monthly' },
    m6: { id: 'm6', sw: 'Mikupuo 6', reg: '6-instalments' },
    m4: { id: 'm4', sw: 'Mikupuo 4', reg: '4-instalments' },
    twice: { id: 'twice', sw: 'Mara 2', reg: '2-instalments' },
    early: { id: 'early', sw: 'Kulipa yote mapema', reg: 'yearly' },
  };
  /** Plans each class may choose (Fomu ya Kujiunga 2027). */
  function allowedPlans(cls) {
    const c = canonClass(cls);
    if (!c) return [];
    if (CHEKECHEA.includes(c) || c === 'Class 1') return ['monthly', 'twice', 'early'];
    if (['Class 4', 'Class 6', 'Class 7'].includes(c)) return ['m4', 'early']; // exam classes: no "mara 2"
    return ['monthly', 'm6', 'twice', 'early'];
  }
  function feesFor(year) { return adaFees ? adaFees.forYear(year) : null; }
  /** Amounts of a plan for a class in a year, or null when that year's fees are not out yet. */
  function planAmounts(year, cls, planId) {
    const fees = feesFor(year);
    const plan = fees ? adaCore.planFor(fees, canonClass(cls)) : null;
    if (!plan) return null;
    if (planId === 'monthly' && plan.monthly) return { total: plan.monthly.total, perMonth: plan.monthly.amount, text: `TSh ${fmt(plan.monthly.amount)} kwa mwezi (Januari na Julai mara 2; Novemba na Desemba bure)` };
    if ((planId === 'm6' || planId === 'm4') && plan.instalments) return { total: plan.instalments.total, parts: plan.instalments.amounts, text: plan.instalments.amounts.map((a) => fmt(a)).join(' + ') };
    if (planId === 'twice' && plan.twice) return { total: plan.twice.total, parts: plan.twice.amounts, text: plan.twice.amounts.map((a, i) => `${fmt(a)} (${plan.twice.when[i]})`).join(' + ') };
    if (planId === 'early') return { total: plan.early || plan.yearFee, text: plan.early ? `TSh ${fmt(plan.early)} kabla ya ${fees.earlyDeadlineText}` : `TSh ${fmt(plan.yearFee)} (mwaka mzima)` };
    return null;
  }
  function remedialClass(year, cls) {
    const fees = feesFor(year);
    return Boolean(fees && fees.remedial && fees.remedial.classes.includes(canonClass(cls)));
  }

  /** Age in full years on 1 January of the joining year. */
  function ageOn(dob, year) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || '').trim());
    if (!m) return null;
    const by = Number(m[1]); const bm = Number(m[2]); const bd = Number(m[3]);
    let age = Number(year) - by;
    if (bm > 1 || (bm === 1 && bd > 1)) age -= 1;
    return age >= 0 && age < 30 ? age : null;
  }
  // No age-for-class warning anywhere (director, 2026-12-09): at Socrates the class follows how ready the
  // child is, not the age. The age is shown plainly as information only.

  // ------------------------------------------------------------------ references, names, duplicates
  /** NMB reference: capitals and digits only (spaces, dashes and dots removed). */
  function normRef(ref) { return String(ref || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function refProblem(ref) {
    const r = normRef(ref);
    if (!r) return 'Weka namba ya kumbukumbu ya NMB.';
    if (r.length < 6 || r.length > 30) return 'Namba ya kumbukumbu inaonekana si sahihi (herufi 6 hadi 30).';
    if (!/\d/.test(r)) return 'Namba ya kumbukumbu lazima iwe na tarakimu.';
    return '';
  }
  function cleanName(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z' -]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function upperName(s) { return cleanName(s).toUpperCase(); }
  function titleName(s) { return cleanName(s).toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase()); }
  function phoneOf(p) { const r = smsCore.normalizeTzPhone(p); return r.status === 'VALID' ? r.msisdn : ''; }
  function localPhone(msisdn) { const s = String(msisdn || '').replace(/\D/g, ''); return s.startsWith('255') && s.length === 12 ? '0' + s.slice(3) : s; }
  function childKey(first, last, dob) { return [upperName(first), upperName(last), String(dob || '').trim()].join('|'); }
  /**
   * Same child twice in a year? 'strong' = same date of birth AND same parent phone AND the same
   * first or last name. 'possible' = same full name and birthday, or same phone and first name.
   */
  function childMatch(a, b) {
    const f1 = upperName(a.first); const f2 = upperName(b.first);
    const l1 = upperName(a.last); const l2 = upperName(b.last);
    const dobEq = Boolean(a.dob) && a.dob === b.dob;
    const phoneEq = Boolean(a.phone) && a.phone === b.phone;
    const nameEq = (f1 && f1 === f2) || (l1 && l1 === l2);
    if (dobEq && phoneEq && nameEq) return 'strong';
    if ((f1 && f1 === f2 && l1 && l1 === l2 && dobEq) || (phoneEq && f1 && f1 === f2)) return 'possible';
    return null;
  }
  function formNo(code, year, seq) { return `${code}-FJ-${year}-${String(seq).padStart(4, '0')}`; }

  // ------------------------------------------------------------------ SMS (always one part)
  function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
  function linkFor(key) { return LINK_BASE + key; }
  function sharedLink(schoolId) {
    const s = schoolConfig(schoolId);
    return !s || schoolId === DEFAULT_SCHOOL ? PUBLIC_LINK : `${PUBLIC_LINK}?s=${s.code}`;
  }
  const FIRST = (n) => cleanName(n).split(' ')[0] || '';
  /**
   * Build an SMS of one part. kind: link | linkShared | approved | reminder | rejected | invite.
   * v: { schoolId, first, last, cls, year, key, formNo, helperName, helperPhone }
   * Shortening ladder: full child name -> first name -> no helper name -> no help line.
   */
  const APPROVALS_LINK = 'somapv2i.com/Todashboardhtml/approvals.html';
  function smsFor(kind, v) {
    const s = schoolConfig(v.schoolId) || SCHOOLS[DEFAULT_SCHOOL];
    const S = s.smsName;
    const link = kind === 'invite' ? sharedLink(v.schoolId) : linkFor(v.key);
    const fee = fmt(s.fee);
    const acct = s.bank.accountNumber;
    const full = `${FIRST(v.first)} ${cleanName(v.last).split(' ').slice(-1)[0] || ''}`.trim().toUpperCase();
    const first = FIRST(v.first).toUpperCase();
    const cls = classSw(v.cls);
    const help = (withName) => {
      const p = localPhone(v.helperPhone);
      if (!p) return '';
      const n = withName ? FIRST(v.helperName) : '';
      return ` Msaada: ${n ? titleName(n) + ' ' : ''}${p}`;
    };
    const variants = [];
    const names = [full, first].filter((x, i, a) => x && a.indexOf(x) === i);
    if (kind === 'link') names.forEach((n) => [true, false].forEach((h) => variants.push(`${S}: Jaza fomu ya kujiunga ya ${n} ${cls} ${v.year} hapa: ${link}${help(h)}`)));
    if (kind === 'link') names.forEach((n) => variants.push(`${S}: Jaza fomu ya kujiunga ya ${n} ${cls} ${v.year} hapa: ${link}`));
    if (kind === 'linkShared') names.slice().reverse().concat(names).forEach((n) => variants.push(`${S}: Fomu ya kujiunga ya ${n} ${cls} ${v.year}: ${link} Lipa ${fee} NMB ${acct} kwa jina la mtoto.`));
    if (kind === 'approved') names.forEach((n) => { variants.push(`${S}: Fomu ya ${n} (${v.formNo}) imethibitishwa. Pakua hapa: ${link}`); variants.push(`${S}: Fomu ya ${n} imethibitishwa. Pakua hapa: ${link}`); });
    if (kind === 'reminder') names.slice().reverse().forEach((n) => variants.push(`${S}: Fomu ya ${n} bado haijalipiwa. Lipa ${fee} NMB ${acct} kwa jina la mtoto, kisha weka Ref hapa: ${link}`));
    if (kind === 'rejected') names.slice().reverse().forEach((n) => [false].forEach((h) => { variants.push(`${S}: Namba ya kumbukumbu ya fomu ya ${n} haijaonekana NMB. Ingia tena uhakikishe: ${link}${help(h)}`); variants.push(`${S}: Namba ya kumbukumbu ya fomu ya ${n} haijaonekana NMB. Ingia tena uhakikishe: ${link}`); }));
    // Head of Finance alert: the newest joining form paid + how many approvals of ALL kinds wait in approvals.html.
    const waiting = Math.max(1, Number(v.waiting) || 1);
    if (kind === 'finance') names.forEach((n) => { variants.push(`${S}: Fomu ya kujiunga ya ${n} ${cls} imelipiwa. Idhini ${waiting} zinasubiri: ${APPROVALS_LINK}`); variants.push(`${S}: Fomu ya ${n} ${cls} imelipiwa. Idhini ${waiting} zinasubiri: ${APPROVALS_LINK}`); });
    if (kind === 'invite') variants.push(`${S}: Unataka kuleta mwanao mwingine au mtoto wa jirani ${v.year}? Pata fomu ya kujiunga hapa: ${link}`);
    // Last rungs: a very long name is cut to 12 letters, then left out (the link is never cut).
    const short = first.slice(0, 12);
    const noName = {
      link: [`${S}: Jaza fomu ya kujiunga ya ${short} ${cls} ${v.year} hapa: ${link}`, `${S}: Jaza fomu ya kujiunga ${cls} ${v.year} hapa: ${link}`],
      linkShared: [`${S}: Fomu ya ${short} ${cls} ${v.year}: ${link} Lipa ${fee} NMB ${acct}.`, `${S}: Fomu ya kujiunga ${cls} ${v.year}: ${link} Lipa ${fee} NMB ${acct}.`],
      approved: [`${S}: Fomu ya ${short} imethibitishwa. Pakua hapa: ${link}`, `${S}: Fomu ya kujiunga imethibitishwa. Pakua hapa: ${link}`],
      reminder: [`${S}: Fomu ya ${short} bado haijalipiwa. Lipa ${fee} NMB ${acct}, kisha weka Ref: ${link}`, `${S}: Fomu ya kujiunga bado haijalipiwa. Lipa ${fee} NMB ${acct}, kisha weka Ref: ${link}`],
      rejected: [`${S}: Ref ya fomu ya ${short} haijaonekana NMB. Ingia tena uhakikishe: ${link}`, `${S}: Ref ya fomu yako haijaonekana NMB. Ingia tena uhakikishe: ${link}`],
      finance: [`${S}: Fomu ya ${short} ${cls} imelipiwa. Idhini ${waiting} zinasubiri: ${APPROVALS_LINK}`, `${S}: Fomu ya kujiunga imelipiwa. Idhini ${waiting} zinasubiri: ${APPROVALS_LINK}`],
    }[kind] || [];
    variants.push(...noName);
    for (const text of variants) {
      const c = smsCore.countSmsParts(text);
      if (c.parts === 1 && c.encoding === 'GSM-7') return { text, parts: 1, length: c.units };
    }
    const text = variants[variants.length - 1] || '';
    return { text, parts: smsCore.countSmsParts(text).parts, length: text.length };
  }

  // ------------------------------------------------------------------ draft reminders
  /**
   * The next reminder for a form still without an NMB reference, or null.
   * R1 = 48 h after the draft was saved; R2 = 5 days after R1; never more than 2;
   * only between 09:00 and 18:00 Tanzania time; never once a reference is entered.
   */
  function reminderDue(f, now = Date.now()) {
    if (!f || f.status !== 'draft' || f.nmb_ref_norm || Number(f.reminders || 0) >= 2) return null;
    if (Number(f.expires_at || 0) && Number(f.expires_at) <= now) return null;
    const base = Number(f.draft_at || f.created_at || 0);
    if (!base) return null;
    const due = Number(f.reminders || 0) === 0 ? base + 48 * HOUR : Number(f.last_reminder_at || base) + 5 * DAY;
    if (now < due) return null;
    const h = eatParts(now).h;
    if (h < 9 || h >= 18) return null;
    return { n: Number(f.reminders || 0) + 1 };
  }

  // ------------------------------------------------------------------ the form itself
  const STEPS = ['Darasa na mwaka', 'Taarifa za mtoto', 'Afya', 'Mzazi au mlezi', 'Chaguo', 'Malipo na kiapo'];
  const RELATIONS = { mama: 'Mama', baba: 'Baba', mlezi: 'Mlezi' };
  /** What is still missing, per step (1..6). photos = { child: bool, parent: bool, medical: bool }. */
  function missing(d, photos = {}, { forSubmit = false } = {}) {
    const out = [];
    const need = (step, ok, label) => { if (!ok) out.push({ step, label }); };
    const c = d.child || {}; const h = d.health || {}; const p = d.parent || {}; const ch = d.choices || {};
    need(1, d.classConfirmed === true, 'Thibitisha darasa na mwaka');
    need(2, cleanName(c.first), 'Jina la kwanza la mtoto');
    need(2, cleanName(c.last), 'Jina la mwisho la mtoto');
    need(2, c.gender === 'M' || c.gender === 'F', 'Jinsia ya mtoto');
    need(2, /^\d{4}-\d{2}-\d{2}$/.test(String(c.dob || '')), 'Tarehe ya kuzaliwa');
    need(2, String(c.residence || '').trim(), 'Makazi ya mtoto');
    need(2, photos.child === true, 'Picha ya pasipoti ya mtoto');
    need(3, h.has === 'yes' || h.has === 'no', 'Ana tatizo la kiafya au la chakula?');
    if (h.has === 'yes') { need(3, String(h.problem || '').trim(), 'Taja tatizo'); need(3, photos.medical === true, 'Cheti cha daktari'); }
    need(4, cleanName(p.first), 'Jina la kwanza la mzazi');
    need(4, cleanName(p.last), 'Jina la mwisho la mzazi');
    need(4, Boolean(RELATIONS[p.relation]), 'Uhusiano na mtoto');
    need(4, /^\d{4}-\d{2}-\d{2}$/.test(String(p.dob || '')) || Number(p.age) > 10, 'Tarehe ya kuzaliwa au umri wa mzazi');
    need(4, String(p.residence || '').trim(), 'Makazi ya mzazi');
    need(4, String(p.chairman || '').trim(), 'Jina la mwenyekiti wa mtaa au mtendaji');
    need(5, ch.transport === 'yes' || ch.transport === 'no', 'Atatumia usafiri?');
    if (ch.transport === 'yes') need(5, String(ch.stop || '').trim(), 'Kituo cha usafiri');
    need(5, allowedPlans(d.cls).includes(ch.plan), 'Mpango wa kulipa ada');
    if (forSubmit) need(6, d.pledge === true, 'Kiapo cha mzazi');
    return out;
  }

  return {
    APPROVALS_LINK, FIN_ALERT, financeAlertGate, SCHOOLS, DEFAULT_SCHOOL, KEY_RE, LINK_BASE, PUBLIC_LINK, CLASS_ORDER, CHEKECHEA, PLANS, STEPS, RELATIONS, MONTHS_SW,
    schoolConfig, isOn, schoolByCode,
    eatParts, eatDayMs, joiningYear, joinOpenMs, canJoinNow, draftExpiryMs, approvedExpiryMs, dateSw, isoDay,
    canonClass, classSw, classLong, allowedPlans, feesFor, planAmounts, remedialClass, ageOn,
    normRef, refProblem, cleanName, upperName, titleName, phoneOf, localPhone, childKey, childMatch, formNo,
    fmt, linkFor, sharedLink, smsFor, reminderDue, missing,
  };
});
