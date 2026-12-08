/*
 * SoMAp "Ada" — shared rules for the fee-marketing SMS (smshtml/ada.html), the parent
 * page (ada/) and the SMS Worker (/ada links). Pure functions: no Firebase, no network.
 *
 *  - every child's class in the fee year (Socrates/MAP/MAU via SomapYearClass.resolveYearClass,
 *    shifted = class at shift + years since, Preform One / graduated Class 7 = finished primary);
 *  - one family per unique phone, children merged;
 *  - the 1-part SMS text; the link; link expiry (31 January of the fee year, Tanzania time);
 *  - "Mkupuo uliopo sasa" and the before-15-December price, from today's date.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sms_core.js'));
  else root.SomapAdaCore = factory(root.SomapSmsCore);
})(typeof self !== 'undefined' ? self : this, function (smsCore) {
  'use strict';

  const CLASS_ORDER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
  const FINISHED = 'FINISHED';
  const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const EAT_OFFSET_MS = 3 * 3600 * 1000; // Tanzania: UTC+3, no daylight saving
  const LINK_BASE = 'somapv2i.com/ada/?k=';
  const DEFAULT_TEMPLATE = '{shule}: Ndugu mzazi, pokea ada yetu {mwaka} hapa: {kiungo}';
  const SMS_SCHOOL = 'Socrates School';

  // Recipient groups. Preform One and graduated Class 7 are the two years before the fee year
  // (fee year 2027 -> 2025 and 2026), so next year needs no code change.
  const GROUP_IDS = ['socrates', 'map', 'mau', 'shifted', 'pfOld', 'pfNew', 'grad7'];
  function groupsFor(feeYear) {
    const y = Number(feeYear);
    return [
      { id: 'socrates', label: 'Socrates School', hint: 'Rekodi zote za kila mwaka (pamoja na waliohama bila kurekodiwa)' },
      { id: 'map', label: 'Mnyore Academy Dampo (MAP)', hint: 'Rekodi zote' },
      { id: 'mau', label: 'Mnyore Academy Uswahilini (MAU)', hint: 'Rekodi zote' },
      { id: 'shifted', label: 'Waliohama (shifted)', hint: 'Miaka yote' },
      { id: 'pfOld', label: `Preform One ${y - 2}`, hint: 'Wamemaliza msingi' },
      { id: 'pfNew', label: `Preform One ${y - 1}`, hint: 'Wamemaliza msingi' },
      { id: 'grad7', label: `Wahitimu Darasa la 7 (${y - 2} na ${y - 1})`, hint: 'Wamemaliza msingi' },
    ];
  }

  // ------------------------------------------------------------------ classes
  function canonClass(name) {
    const s = String(name || '').trim();
    if (!s) return '';
    const low = s.toLowerCase();
    if (low === 'graduated') return 'GRADUATED';
    if (low === 'pre-admission') return 'PRE-ADMISSION';
    if (low.includes('baby')) return 'Baby Class';
    if (low.includes('middle')) return 'Middle Class';
    if (low.includes('pre') || low.includes('nursery') || low.includes('unit')) return 'Pre Unit Class';
    const m = low.match(/(?:class|darasa(?:\s+la)?|std|standard)\s*(\d+)/) || low.match(/^\s*(\d+)\s*$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= 7) return `Class ${n}`;
    }
    return '';
  }
  function classLabel(cls) {
    const c = canonClass(cls);
    if (c === 'Pre Unit Class') return 'Pre-Unit';
    const m = /^Class (\d)$/.exec(c);
    if (m) return `Darasa la ${m[1]}`;
    return c || String(cls || '');
  }
  /** Class `years` later; FINISHED after Class 7; '' when unknown. */
  function moveUp(cls, years) {
    const i = CLASS_ORDER.indexOf(canonClass(cls));
    if (i < 0) return '';
    const j = i + Math.max(0, Math.floor(Number(years) || 0));
    return j >= CLASS_ORDER.length ? FINISHED : CLASS_ORDER[j];
  }

  // ------------------------------------------------------------------ names
  function titleCase(s) {
    return String(s || '').toLowerCase().replace(/(^|[\s'-])([a-zà-ÿ])/g, (_, a, b) => a + b.toUpperCase());
  }
  function firstNameOf(value) {
    const word = String(value || '').replace(/[^A-Za-zÀ-ÿ' -]+/g, ' ').trim().split(/\s+/)[0] || '';
    return titleCase(word).slice(0, 24);
  }
  const fullName = (s) => [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const normKey = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, ' ');

  // ------------------------------------------------------------------ dates (Tanzania time)
  function eatParts(ms) {
    const d = new Date(Number(ms) + EAT_OFFSET_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
  /** Start (00:00) or end (23:59:59.999) of a calendar day in Tanzania, as epoch ms. */
  function eatDayMs(y, m, d, endOfDay) {
    const start = Date.UTC(y, m - 1, d) - EAT_OFFSET_MS;
    return endOfDay ? start + 24 * 3600 * 1000 - 1 : start;
  }
  /** [month, day, yearOffset] relative to the fee year. */
  function pointMs(point, feeYear, endOfDay) {
    return eatDayMs(Number(feeYear) + Number(point[2] || 0), point[0], point[1], endOfDay);
  }
  function windowRange(win, feeYear) {
    return { from: pointMs(win.from, feeYear, false), to: pointMs(win.to, feeYear, true) };
  }
  /** Links stop working after 31 January of the fee year (end of day, Tanzania time). */
  function expiryMs(feeYear) {
    return eatDayMs(Number(feeYear), 1, 31, true);
  }
  function dateSw(ms) {
    const p = eatParts(ms);
    return `${p.d} ${MONTHS_SW[p.m - 1]} ${p.y}`;
  }

  // ------------------------------------------------------------------ fees
  function planFor(fees, cls) {
    if (!fees) return null;
    const id = fees.classPlan[canonClass(cls)];
    return id ? { id, ...fees.plans[id] } : null;
  }
  function earlyDeadlineMs(fees) {
    return pointMs(fees.earlyDeadline, fees.year, true);
  }
  /** The before-15-December price, only while that day has not passed. */
  function earlyOffer(fees, plan, now) {
    if (!plan || !plan.early) return null;
    const deadline = earlyDeadlineMs(fees);
    if (Number(now) > deadline) return null;
    return { amount: plan.early, deadline, deadlineText: dateSw(deadline), saves: Math.max(0, plan.yearFee - plan.early) };
  }
  function remedialFor(fees, cls) {
    return fees && fees.remedial && fees.remedial.classes.includes(canonClass(cls)) ? fees.remedial : null;
  }
  /**
   * What is due now (or next) for this plan, from today's date:
   *  instalments -> { kind:'instalment', n, amount, text, state:'now'|'next' }
   *  monthly only -> { kind:'monthly', month, monthName, amount, state }
   *  everything past -> { state:'done' }
   */
  function currentStep(fees, plan, now) {
    const t = Number(now);
    if (!plan) return null;
    if (plan.instalments) {
      const list = plan.instalments.windows.map((w, i) => ({ n: i + 1, amount: plan.instalments.amounts[i], text: w.text, ...windowRange(w, fees.year) }));
      const open = list.find((w) => t >= w.from && t <= w.to);
      if (open) return { kind: 'instalment', state: 'now', n: open.n, amount: open.amount, text: open.text, to: open.to };
      const next = list.find((w) => t < w.from);
      if (next) return { kind: 'instalment', state: 'next', n: next.n, amount: next.amount, text: next.text, to: next.to };
      return { kind: 'instalment', state: 'done' };
    }
    if (plan.monthly) {
      const p = eatParts(t);
      let month = 0;
      if (p.y < fees.year) month = 1;
      else if (p.y === fees.year) month = p.m;
      const paying = month >= 1 && month <= 12 && !plan.monthly.freeMonths.includes(month);
      if (!paying) return { kind: 'monthly', state: 'done' };
      const amount = plan.monthly.amount * (plan.monthly.doubleMonths.includes(month) ? 2 : 1);
      return { kind: 'monthly', state: p.y < fees.year ? 'next' : 'now', month, monthName: MONTHS_SW[month - 1], amount };
    }
    return null;
  }
  /** Bands with their stops; search matches any part of a stop name. */
  function searchStops(fees, query) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    (fees.transport.bands || []).forEach((b, bi) => b.stops.forEach((stop) => {
      if (!q || stop.toLowerCase().includes(q)) out.push({ stop, amount: b.amount, band: bi });
    }));
    return out;
  }

  // ------------------------------------------------------------------ SMS
  function linkFor(key) { return LINK_BASE + key; }
  function fillSms(template, values) {
    const map = { shule: values.shule, mwaka: values.mwaka, kiungo: values.kiungo, school: values.shule, year: values.mwaka, link: values.kiungo };
    const missing = [];
    const text = String(template || '').replace(/\{\s*([A-Za-z]+)\s*\}/g, (whole, name) => {
      const v = map[name.toLowerCase()];
      if (v === undefined || v === null || String(v).trim() === '') { missing.push(name); return whole; }
      return String(v).trim();
    }).replace(/[ \t]+/g, ' ').trim();
    const parts = smsCore ? smsCore.countSmsParts(text) : { parts: 1 };
    return { text, missing, parts: parts.parts, encoding: parts.encoding };
  }

  // ------------------------------------------------------------------ recipients
  function phoneOf(s) {
    return String((s && (s.primaryParentContact || s.parentPhone || s.guardianPhone || s.contact || s.parentContact)) || '').trim();
  }
  const isObj = (v) => v && typeof v === 'object';

  /**
   * Rows for every child in every source. data:
   *  { socrates:{students, anchor, target}, map:{...}, mau:{...}, shifted, pfOld, pfNew, grad:{[year]: students} }
   *  (pfOld/pfNew = Preform One of the fee year - 2 / - 1; grad = graduation lists of those years)
   *  (students/enrollments exactly as stored; Socrates root and schools/socrates-school merged by the caller)
   * YC = SomapYearClass from shared/finance_math.js.
   * Row: { group, phone, msisdn, childKey, name, cls, rank }  cls = class, FINISHED or '' (unknown).
   */
  /**
   * Active school records by name, for shifted children who were registered again under a new
   * admission number. Match = same first name AND the second name appears in the other name.
   * Returns (name, excludeAdm) -> that record's class in the fee year, or ''.
   */
  function activeIndex(school, feeYear, YC) {
    const toks = (n) => String(n || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter((t) => t.length > 1);
    const list = [];
    if (school && isObj(school.students)) {
      const anchor = YC.makeEnrollmentLookup(school.anchor || {});
      const target = YC.makeEnrollmentLookup(school.target || {});
      Object.entries(school.students).forEach(([id, s]) => {
        if (!isObj(s)) return;
        const st = String(s.status || '').toLowerCase();
        if (['shifted', 'deleted', 'archived', 'removed', 'graduated'].includes(st) || s.deleted === true || s.active === false) return;
        const adm = String(s.admissionNumber || s.admissionNo || '').trim();
        const c = canonClass(YC.resolveYearClass(s, anchor(id, adm), target(id, adm), feeYear));
        if (c && CLASS_ORDER.includes(c)) list.push({ adm, t: toks([s.firstName, s.middleName, s.lastName].join(' ')), cls: c });
      });
    }
    return (name, excludeAdm) => {
      const t = toks(name);
      if (t.length < 2) return '';
      const ex = String(excludeAdm || '').trim();
      const hit = list.find((a) => a.adm !== ex && a.t[0] === t[0] && a.t.includes(t[1]));
      return hit ? hit.cls : '';
    };
  }

  function collectRows(data, { feeYear, YC }) {
    const rows = [];
    const add = (group, phone, childKey, name, cls, rank) => {
      const p = smsCore.normalizeTzPhone(phone);
      rows.push({ group, phone, msisdn: p.status === 'VALID' ? p.msisdn : '', phoneStatus: p.status, childKey, name: firstNameOf(name), cls, rank });
    };
    const fromSchool = (group, school) => {
      if (!school || !isObj(school.students)) return;
      const anchor = YC.makeEnrollmentLookup(school.anchor || {});
      const target = YC.makeEnrollmentLookup(school.target || {});
      Object.entries(school.students).forEach(([id, s]) => {
        if (!isObj(s)) return;
        const adm = String(s.admissionNumber || s.admissionNo || '').trim();
        const raw = YC.resolveYearClass(s, anchor(id, adm), target(id, adm), feeYear);
        const c = canonClass(raw);
        const cls = c === 'GRADUATED' ? FINISHED : (CLASS_ORDER.includes(c) ? c : '');
        add(group, phoneOf(s), adm ? 'adm:' + normKey(adm) : 'name:' + normKey(fullName(s)), s.firstName || fullName(s), cls, 2);
      });
    };
    fromSchool('socrates', data.socrates);
    fromSchool('map', data.map);
    fromSchool('mau', data.mau);
    const backInSchool = activeIndex(data.socrates, feeYear, YC);
    Object.values(data.shifted || {}).forEach((s) => {
      if (!isObj(s)) return;
      if (String(s.status || '').toLowerCase() === 'returned') return; // back in school: their school record speaks
      const shiftYear = Number(s.shiftYear || String(s.dateShifted || '').slice(0, 4));
      // The class SoMAp resolved at the shift wins over the class the shift was reported from
      // (Nimraty Faisal, 2026: reported from "Class 1", resolved "Pre Unit Class").
      let cls = Number.isFinite(shiftYear) && shiftYear > 2000 ? moveUp(s.classResolvedAtShift || s.className, feeYear - shiftYear) : '';
      // The same child registered again under a new admission number: use that record's class.
      const again = backInSchool(s.studentName, s.admissionNo || s.admissionNumber);
      if (again) cls = again;
      const adm = String(s.admissionNo || s.admissionNumber || '').trim();
      add('shifted', s.parentContact || phoneOf(s), adm ? 'adm:' + normKey(adm) : 'name:' + normKey(s.studentName), s.studentName, cls, 3);
    });
    ['pfOld', 'pfNew'].forEach((g) => Object.values(data[g] || {}).forEach((s) => {
      if (!isObj(s)) return;
      const adm = String(s.socratesAdmissionNumber || '').trim();
      add(g, s.parentContact || phoneOf(s), adm ? 'adm:' + normKey(adm) : 'name:' + normKey(fullName(s)), s.firstName || fullName(s), FINISHED, 1);
    }));
    Object.values(data.grad || {}).forEach((list) => Object.values(list || {}).forEach((s) => {
      if (!isObj(s) || s.inactive === true || canonClass(s.class) !== 'Class 7') return;
      const adm = String(s.admissionNo || '').trim();
      add('grad7', s.parentPhone || phoneOf(s), adm ? 'adm:' + normKey(adm) : 'name:' + normKey(s.name), s.name, FINISHED, 1);
    }));
    return rows;
  }

  /** Per group: children, unique valid phones, children without a valid phone. */
  function groupStats(rows) {
    const out = {};
    GROUP_IDS.forEach((id) => { out[id] = { children: 0, phones: 0, noPhone: 0, _set: new Set() }; });
    rows.forEach((r) => {
      const s = out[r.group];
      if (!s) return;
      s.children += 1;
      if (r.msisdn) s._set.add(r.msisdn); else s.noPhone += 1;
    });
    Object.values(out).forEach((s) => { s.phones = s._set.size; delete s._set; });
    return out;
  }

  /**
   * One family per unique phone (only the chosen groups). Children are merged by admission
   * number / name; a child's class comes from the most specific source (shifted > school > finished).
   * pdfPhones = phones of children on the current Socrates roster.
   */
  function buildFamilies(rows, { groups, pdfPhones }) {
    const on = new Set(groups || GROUP_IDS);
    const fams = new Map();
    let noPhone = 0;
    rows.forEach((r) => {
      if (!on.has(r.group)) return;
      if (!r.msisdn) { noPhone += 1; return; }
      if (!fams.has(r.msisdn)) fams.set(r.msisdn, { msisdn: r.msisdn, groups: new Set(), kids: new Map() });
      const f = fams.get(r.msisdn);
      f.groups.add(r.group);
      const prev = f.kids.get(r.childKey);
      if (!prev || r.rank > prev.rank || (r.rank === prev.rank && !prev.cls && r.cls)) f.kids.set(r.childKey, r);
    });
    const families = [];
    fams.forEach((f) => {
      const seen = new Set();
      const children = [];
      let finished = 0;
      let unknown = 0;
      f.kids.forEach((k) => {
        if (k.cls === FINISHED) { finished += 1; return; }
        if (!k.cls || !k.name) { unknown += 1; return; }
        const id = k.name.toLowerCase() + '|' + k.cls;
        if (seen.has(id)) return;
        seen.add(id);
        children.push({ name: k.name, cls: k.cls });
      });
      children.sort((a, b) => CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls) || a.name.localeCompare(b.name));
      families.push({
        msisdn: f.msisdn,
        groups: GROUP_IDS.filter((id) => f.groups.has(id)),
        children: children.slice(0, 8),
        finished,
        unknown,
        pdfAllowed: Boolean(pdfPhones && pdfPhones.has(f.msisdn)),
      });
    });
    families.sort((a, b) => a.msisdn.localeCompare(b.msisdn));
    return { families, noPhone };
  }

  /** What the Worker stores for a link (no phone, no surname, nothing else). */
  function linkPayload(family) {
    return { ref: family.msisdn, children: family.children.map((c) => ({ name: c.name, cls: c.cls })), pdf: Boolean(family.pdfAllowed) };
  }

  return {
    CLASS_ORDER, FINISHED, MONTHS_SW, GROUP_IDS, groupsFor, DEFAULT_TEMPLATE, SMS_SCHOOL, LINK_BASE,
    canonClass, classLabel, moveUp, firstNameOf, titleCase,
    eatParts, eatDayMs, windowRange, expiryMs, dateSw,
    planFor, earlyDeadlineMs, earlyOffer, remedialFor, currentStep, searchStops,
    linkFor, fillSms, phoneOf, collectRows, groupStats, buildFamilies, linkPayload,
  };
});
