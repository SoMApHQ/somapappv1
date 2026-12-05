/*
 * SoMAp "Vitambulisho" — shared rules for student ID cards sent to parents by SMS
 * (smshtml/vitambulisho.html). Pure functions: no Firebase, no network, no drawing.
 *
 *  - who gets a card: the school's roster for the card year (SomapYearRoster = the same
 *    SomapYearClass.resolveYearClass rule as Finance and Academic), minus anyone who finishes
 *    primary before that year (GRADUATED, or on the graduation list as a Class 7 leaver);
 *  - one family per unique parent phone (all that phone's children on one link);
 *  - the 1-part SMS, shortened automatically when a long name would make it 2 parts
 *    (wording first, then the school's short name, then the names; never the link);
 *  - link expiry: 31 January of the card year (Tanzania time) or 60 days, whichever is later.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sms_core.js'));
  else root.SomapVitambulishoCore = factory(root.SomapSmsCore);
})(typeof self !== 'undefined' ? self : this, function (core) {
  'use strict';

  const CLASS_ORDER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
  const LINK_BASE = 'somapv2i.com/r/?k=';
  const SAMPLE_KEY = 'Ab3dE5gH7jK9mN';
  const EAT_OFFSET_MS = 3 * 3600 * 1000; // Tanzania: UTC+3, no daylight saving
  const DAY_MS = 24 * 3600 * 1000;
  const MIN_TTL_MS = 60 * DAY_MS; // the existing link life (Matokeo / Vyeti)
  const PURPOSE = 'vitambulisho';
  const PRINT_LINE = 'Huwezi kuprint? Fika shuleni tukuprintie.';
  const DEFAULT_TEMPLATES = Object.freeze({
    one: '{shule}: Kitambulisho cha {jina} {mwaka} kiko tayari: {kiungo} ' + PRINT_LINE,
    many: '{shule}: Vitambulisho {mwaka} vya {majina}: {kiungo} ' + PRINT_LINE,
  });
  const PLACEHOLDERS = ['shule', 'jina', 'majina', 'kiungo', 'mwaka'];

  const L = (s) => String(s || '').trim().toLowerCase();
  const clean = (s) => String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
  const firstWord = (name) => String(name || '').trim().split(/\s+/)[0] || '';
  /** "A", "A na B", "A, B na C" */
  function joinNames(names) {
    const list = names.filter(Boolean);
    if (list.length <= 1) return list[0] || '';
    return list.slice(0, -1).join(', ') + ' na ' + list[list.length - 1];
  }

  /** The card year a school is preparing: next year from September, else this year (Tanzania time). */
  function defaultCardYear(nowMs) {
    const d = new Date((nowMs === undefined ? Date.now() : nowMs) + EAT_OFFSET_MS);
    return d.getUTCMonth() >= 8 ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
  }

  /** 31 January of the card year, 23:59:59 Tanzania time — or 60 days from now if that is later. */
  function expiryMs(cardYear, nowMs) {
    const now = nowMs === undefined ? Date.now() : nowMs;
    const jan31 = Date.UTC(Number(cardYear), 0, 31, 23, 59, 59) - EAT_OFFSET_MS;
    return Math.max(jan31, now + MIN_TTL_MS);
  }

  const linkFor = (key) => LINK_BASE + key;

  function titleCase(word) {
    const w = String(word || '');
    return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : '';
  }
  /** "ABDULRAHMAN SADIKI SHABANI" -> "Abdulrahman" (hyphenated names keep both halves). */
  function firstName(fullName) {
    return firstWord(clean(fullName)).split('-').map(titleCase).join('-');
  }

  function classIndex(cls) {
    const i = CLASS_ORDER.findIndex((c) => L(c) === L(cls));
    return i < 0 ? 99 : i;
  }

  /**
   * Admission numbers of children who finish primary before the card year: active records on the
   * graduation lists of earlier years whose class there was the last class (Class 7). Guards the known
   * gap where undated bulk-entered leavers keep "Class 7" in the class rule.
   * lists: [{ year, students: { key: { admissionNo, class, inactive } } }]
   */
  function leaverSet(lists) {
    const out = new Set();
    (lists || []).forEach((l) => {
      Object.entries((l && l.students) || {}).forEach(([key, rec]) => {
        if (!rec || rec.inactive === true) return;
        if (!/^class\s*7$|^std\.?\s*7$|^darasa\s*(la\s*)?7$/i.test(clean(rec.class || rec.classLevel))) return;
        const adm = clean(rec.admissionNo || rec.admissionNumber || key);
        if (adm) out.add(adm);
      });
    });
    return out;
  }

  const photoOf = (s) => clean(s && (s.passportPhotoUrl || s.passportPhotoURL || s.photoUrl || s.photoURL || s.photo)).replace(/^http:\/\//i, 'https://');
  const parentNameOf = (s) => clean(s && (s.primaryParentName || s.parentName || s.guardianName || s.fatherName || s.motherName));

  /** One roster row (SomapYearRoster) -> the child as the card and the SMS need it. */
  function childFromRow(r, cardYear) {
    const raw = r.rawStudent || {};
    const name = clean(r.fullName) || clean(r.admissionNumber);
    return {
      id: String(r.id || r.studentId || r.admissionNumber || ''),
      adm: clean(r.admissionNumber),
      name,
      first: firstName(name),
      cls: clean(r.classLevel || r.className),
      gender: clean(raw.gender || raw.sex),
      dob: clean(raw.dob || raw.dateOfBirth),
      parentName: parentNameOf(raw),
      phone: clean(r.parentContact),
      photo: photoOf(raw),
      year: String(cardYear),
    };
  }

  /**
   * Everyone who gets a card, and the families (one per phone).
   *  rows: SomapYearRoster rows for the card year.
   *  opts.leavers: Set of admission numbers to leave out (leaverSet).
   *  opts.scope: { type: 'all' } | { type: 'classes', classes: [..] } | { type: 'one', adms: [..] }
   * A family is sent when ANY of its children is in scope, and its link always shows ALL that
   * phone's children (one link per parent).
   */
  function buildFamilies(rows, opts) {
    const o = opts || {};
    const year = o.cardYear || '';
    const leavers = o.leavers || new Set();
    const left = [];
    const children = [];
    (rows || []).forEach((r) => {
      const cls = clean(r.classLevel || r.className);
      if (!cls || ['GRADUATED', 'PRE-ADMISSION'].includes(cls.toUpperCase())) { left.push(r); return; }
      if (leavers.has(clean(r.admissionNumber))) { left.push(r); return; }
      children.push(childFromRow(r, year));
    });
    children.sort((a, b) => classIndex(a.cls) - classIndex(b.cls) || a.name.localeCompare(b.name));
    const g = core.groupByPhone(children);
    const scope = o.scope || { type: 'all' };
    const classSet = new Set((scope.classes || []).map(L));
    const admSet = new Set((scope.adms || []).map(clean));
    const inScope = (c) => scope.type === 'classes' ? classSet.has(L(c.cls)) : scope.type === 'one' ? admSet.has(c.adm) : true;
    const families = g.groups
      .filter((f) => f.rows.some(inScope))
      .map((f) => ({ msisdn: f.msisdn, local: f.local, flags: f.flags, children: f.rows.slice().sort((a, b) => classIndex(b.cls) - classIndex(a.cls) || a.name.localeCompare(b.name)) }));
    const unreachable = g.unreachable.map((u) => ({ ...u.row, reason: u.reason })).filter(inScope);
    const cards = families.reduce((s, f) => s + f.children.length, 0);
    return { children, families, unreachable, left, cards };
  }

  /** Stable owner reference for the stored PDF (never the phone): the children's admission numbers. */
  function ownerRef(family) {
    const adms = family.children.map((c) => c.adm).sort().join(',');
    if (adms.length <= 80) return adms;
    let h = 5381;
    for (let i = 0; i < adms.length; i++) h = ((h * 33) ^ adms.charCodeAt(i)) >>> 0;
    return adms.slice(0, 66) + '~' + h.toString(36);
  }
  const messageRef = (family) => family.children.map((c) => c.adm).join(',').slice(0, 120);

  function fileSafe(s) {
    return clean(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'mwanafunzi';
  }
  /** kitambulisho_* so the /r viewer titles it "Kitambulisho cha mwanafunzi". */
  function fileName(family, cardYear) {
    const kids = family.children;
    const who = kids.length === 1 ? `${fileSafe(kids[0].name)}_${fileSafe(kids[0].adm)}` : `${kids.map((c) => fileSafe(c.first)).join('_')}`;
    return `kitambulisho_${who}_${cardYear}.pdf`.slice(0, 150);
  }

  // ------------------------------------------------------------------ SMS
  /**
   * The SMS for one family. Shortening steps, applied one after another only while the text is
   * longer than 1 SMS: (1) "kiko tayari:" -> ":", (2) the print line -> "Huna printa? Shule itakuprintia.",
   * (3) -> "Shule itakuprintia.", (4) the school's shortest accepted name (e.g. its code), (5) names ->
   * "watoto wako" / the first name only. The link is never touched.
   *  opts: { templates:{one,many}, school, prefixes:[...], key, cardYear }
   */
  function smsFor(family, opts) {
    const o = opts || {};
    const t = { ...DEFAULT_TEMPLATES, ...(o.templates || {}) };
    const many = family.children.length > 1;
    const names = family.children.map((c) => c.first || firstName(c.name));
    const joined = joinNames(names);
    const template = many ? t.many : t.one;
    const prefixes = (o.prefixes || []).filter(Boolean);
    const shortest = prefixes.slice().sort((a, b) => a.length - b.length)[0] || '';
    const school = clean(o.school);
    const steps = [
      (v) => v,
      (v) => ({ ...v, wording: [[' kiko tayari:', ':']] }),
      (v) => ({ ...v, wording: [...v.wording, [PRINT_LINE, 'Huna printa? Shule itakuprintia.']] }),
      (v) => ({ ...v, wording: [...v.wording, ['Huna printa? Shule itakuprintia.', 'Shule itakuprintia.']] }),
      (v) => (shortest && shortest.length < v.shule.length ? { ...v, shule: shortest } : v),
      (v) => ({ ...v, jina: many ? 'watoto wako' : (names[0] || '').slice(0, 12), majina: many ? 'watoto wako' : (names[0] || '').slice(0, 12) }),
    ];
    let v = { shule: school, jina: joined, majina: joined, kiungo: linkFor(o.key || SAMPLE_KEY), mwaka: String(o.cardYear || ''), wording: [] };
    let out = null;
    for (let level = 0; level < steps.length; level++) {
      v = steps[level](v);
      const filled = core.fillTemplate(template, { shule: v.shule, jina: v.jina, majina: v.majina, kiungo: v.kiungo, mwaka: v.mwaka });
      let text = filled.text;
      v.wording.forEach(([a, b]) => { text = text.split(a).join(b); });
      text = core.cleanText(text);
      const c = core.countSmsParts(text);
      out = { text, parts: c.parts, chars: c.units, encoding: c.encoding, level, missing: filled.missing, ok: filled.ok };
      if (c.parts <= 1) break;
    }
    return out;
  }

  /** Problems with a template that would stop the send (unknown placeholder, no link, no school name). */
  function templateProblem(body) {
    const text = String(body || '');
    const unknown = [];
    text.replace(/\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}/g, (w, n) => { if (!PLACEHOLDERS.includes(n.toLowerCase()) && !unknown.includes(n)) unknown.push(n); return w; });
    if (unknown.length) return `Kiolezo kina nafasi isiyojulikana: {${unknown.join('}, {')}}. Tumia {shule}, {jina}, {majina}, {kiungo}, {mwaka}.`;
    if (!/\{\s*kiungo\s*\}/i.test(text)) return 'Kiolezo hakina {kiungo} (kiungo cha kitambulisho).';
    if (!/^\s*\{\s*shule\s*\}/i.test(text)) return 'Kiolezo lazima kianze na {shule} (jina la shule).';
    return '';
  }

  /** Dry-run totals. photoProblem(child) -> '' | 'missing' | 'broken'. */
  function dryRun(built, opts) {
    const o = opts || {};
    const msgs = built.families.map((f) => ({ f, s: smsFor(f, o) }));
    const units = msgs.reduce((s, m) => s + m.s.parts, 0);
    const over = msgs.filter((m) => m.s.parts !== 1 || !m.s.ok);
    const kids = built.families.flatMap((f) => f.children);
    const noPhoto = kids.filter((c) => !c.photo);
    return { families: built.families.length, cards: kids.length, units, over, noPhoto, unreachable: built.unreachable };
  }

  function dateSw(ms) {
    const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
    const d = new Date(Number(ms) + EAT_OFFSET_MS);
    return `${d.getUTCDate()} ${MONTHS_SW[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }

  return {
    CLASS_ORDER, LINK_BASE, SAMPLE_KEY, PURPOSE, DEFAULT_TEMPLATES, PLACEHOLDERS, PRINT_LINE,
    defaultCardYear, expiryMs, linkFor, firstName, classIndex, leaverSet, childFromRow, buildFamilies,
    ownerRef, messageRef, fileName, fileSafe, smsFor, templateProblem, dryRun, dateSw,
  };
});
