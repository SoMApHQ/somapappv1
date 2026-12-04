/*
 * SoMAp Vyeti — exam award rules (pure functions: no DOM, no Firebase, no network).
 * Shared by smshtml/vyeti.js (browser) and tests/exam-awards-engine.test.cjs.
 *
 * One exam = one year + exam type + month, exactly as Matokeo picks it.
 *
 * Positions
 *  - Class overall and class subject positions are NOT computed here: they are the
 *    report card's own numbers (generatereportform.html assignPositions, read through
 *    smshtml/report-bridge.js awards()). Ties there are 1,1,3. "Top 5" = every child at
 *    position 5 or better, so ties can give more than 5 names.
 *  - Whole-school and most-improved lists have no report card of their own; they use
 *    the SAME tie rule as the report card (competition ranking 1,1,3, scores compared
 *    at 2 decimals) — see rankCompetition.
 *  - Graduation (shared/top_awards_engine.js, top 3, dense 1,1,2) is not touched.
 *
 * Coverage rule (same as the Top Students engine): a subject "sat by the class" is one
 * at least half of the learners with results sat; whole-school and most-improved lists
 * only count a child who has a result in every such subject (in both exams for
 * most improved).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomapExamAwards = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RANK_DECIMALS = 2;
  const SUBJECT_SAT_SHARE = 0.5;
  const DEFAULTS = Object.freeze({
    classTop: 5, subjectTop: 5, schoolTop: 5, improvedSchool: 10, improvedClass: 5, staffTop: 5,
    splitGroups: true,
    categories: Object.freeze({ schoolOverall: true, classOverall: true, classSubject: true, improvedSchool: true, improvedClass: true, teachers: true, workers: true }),
  });
  const GROUP_LABELS = { prePrimary: 'Pre-Primary (Baby, Middle & Pre-Unit)', primary: 'Primary (Class 1 – 7)', all: 'Whole school' };
  const GROUP_SW = { prePrimary: 'Awali (Baby, Middle na Pre-Unit)', primary: 'Msingi (Darasa 1 – 7)', all: 'Shule nzima' };

  function groupForClass(className) {
    return /baby|middle|pre\s*-?\s*unit|nursery|kg/i.test(String(className || '')) ? 'prePrimary' : 'primary';
  }
  // Same rounding as the report card's assignPositions: Number(avg.toFixed(2)).
  const round = (n) => { const v = Number(n); return Number.isFinite(v) ? Number(v.toFixed(RANK_DECIMALS)) : NaN; };
  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

  function settingsWith(over) {
    const o = over || {};
    const pick = (k, min, max) => { const v = Math.floor(Number(o[k])); return Number.isFinite(v) && v >= min && v <= max ? v : DEFAULTS[k]; };
    return {
      classTop: pick('classTop', 1, 50), subjectTop: pick('subjectTop', 1, 50), schoolTop: pick('schoolTop', 1, 50),
      improvedSchool: pick('improvedSchool', 1, 50), improvedClass: pick('improvedClass', 1, 50), staffTop: pick('staffTop', 1, 50),
      splitGroups: o.splitGroups === undefined ? DEFAULTS.splitGroups : Boolean(o.splitGroups),
      categories: { ...DEFAULTS.categories, ...(o.categories || {}) },
    };
  }

  /**
   * Report-card tie rule: sort by score (high first); equal scores at 2 decimals share a
   * position; the next score takes its row number (100,100,90 -> 1,1,3).
   * Returns the rows with position <= maxPosition (ties included).
   */
  function rankCompetition(items, scoreOf, maxPosition) {
    const rows = (items || []).map((item) => ({ item, score: round(scoreOf(item)) })).filter((r) => Number.isFinite(r.score));
    rows.sort((a, b) => b.score - a.score);
    const out = [];
    let lastScore = null; let lastPos = 0;
    rows.forEach((r, idx) => {
      const pos = r.score === lastScore ? lastPos : idx + 1;
      lastScore = r.score; lastPos = pos;
      if (pos <= maxPosition) out.push({ ...r.item, position: pos, rankScore: r.score });
    });
    return out;
  }

  /** Subjects sat by at least half of the learners with results. */
  function satSubjects(cls) {
    const scored = (cls.students || []).filter((s) => s.hasResults);
    const names = cls.subjects && cls.subjects.length ? cls.subjects : Array.from(new Set(scored.flatMap((s) => Object.keys(s.subjects || {}))));
    if (!scored.length) return [];
    return names.filter((sub) => scored.filter((s) => s.subjects && s.subjects[sub] && s.subjects[sub].attempted).length / scored.length >= SUBJECT_SAT_SHARE);
  }
  function covers(student, subjects) {
    return Boolean(student && student.hasResults) && subjects.every((sub) => student.subjects && student.subjects[sub] && student.subjects[sub].attempted);
  }

  const keyOf = (s) => String(s.key || s.adm || '');
  const idPart = (v) => String(v || '').replace(/\|/g, '/');

  /**
   * classes : [{ className, subjects?, students:[{ key, adm, name, photoUrl, hasResults, avg, pct,
   *             overallPosition, subjects:{ [sub]:{ attempted, pct, position } } }] }]
   * previous: same shape for the comparison exam, or null (no most-improved lists).
   * Returns { awards, gaps, info }.
   */
  function computeExamAwards({ classes, previous, settings, exam, previousExam } = {}) {
    const st = settingsWith(settings);
    const cat = st.categories;
    const awards = [];
    const gaps = [];
    const info = { classes: {}, groups: {} };
    const groupOf = (cls) => (st.splitGroups ? groupForClass(cls) : 'all');
    const prevByClass = new Map();
    (previous && previous.classes || []).forEach((c) => {
      const m = new Map();
      (c.students || []).forEach((s) => m.set(keyOf(s), s));
      prevByClass.set(c.className, { cls: c, byKey: m, subjects: satSubjects(c) });
    });
    const schoolPool = {};
    const improvedPool = {};
    const push = (a) => awards.push({ ...a, exam: exam || null, previousExam: a.type === 'improved' ? (previousExam || null) : undefined });

    (classes || []).forEach((cls) => {
      const className = cls.className;
      const group = groupOf(className);
      const subjects = satSubjects(cls);
      const withResults = (cls.students || []).filter((s) => s.hasResults);
      info.classes[className] = { learners: (cls.students || []).length, withResults: withResults.length, subjects, group };
      const base = (s) => ({ key: keyOf(s), adm: String(s.adm || s.key || ''), name: String(s.name || '').trim(), className, group, photoUrl: s.photoUrl || '' });

      // 1) class overall: the report card's own overall position
      if (cat.classOverall) {
        withResults.forEach((s) => {
          const pos = num(s.overallPosition);
          if (Number.isFinite(pos) && pos >= 1 && pos <= st.classTop) {
            push({ ...base(s), id: ['overall', 'class', idPart(className), '', keyOf(s)].join('|'), type: 'overall', scope: 'class', position: pos, score: round(s.avg), pct: Number(s.pct) });
          }
        });
      }
      // 2) class subject: the report card's own subject position
      if (cat.classSubject) {
        (cls.subjects && cls.subjects.length ? cls.subjects : subjects).forEach((sub) => {
          withResults.forEach((s) => {
            const r = s.subjects && s.subjects[sub];
            const pos = r ? num(r.position) : NaN;
            if (r && r.attempted && Number.isFinite(pos) && pos >= 1 && pos <= st.subjectTop) {
              push({ ...base(s), id: ['subject', 'class', idPart(className), idPart(sub), keyOf(s)].join('|'), type: 'subject', scope: 'class', subject: sub, position: pos, score: round(r.pct) });
            }
          });
        });
      }
      // whole-school pool (coverage rule)
      withResults.forEach((s) => {
        if (!covers(s, subjects)) { gaps.push({ key: keyOf(s), name: s.name, className, reason: 'Hana alama za masomo yote ya darasa — hayumo kwenye orodha ya shule nzima.' }); return; }
        (schoolPool[group] = schoolPool[group] || []).push({ ...base(s), score: round(s.avg), pct: Number(s.pct) });
      });
      // most improved: this exam minus the comparison exam (percentage points)
      const prev = prevByClass.get(className);
      if (prev) {
        const rows = [];
        withResults.forEach((s) => {
          const p = prev.byKey.get(keyOf(s));
          if (!p || !p.hasResults) return;
          if (!covers(s, subjects) || !covers(p, prev.subjects)) return;
          const to = Number(s.pct); const from = Number(p.pct);
          if (!Number.isFinite(to) || !Number.isFinite(from)) return;
          const gain = to - from;
          if (round(gain) <= 0) return;
          rows.push({ ...base(s), from, to, gain, score: round(gain) });
        });
        info.classes[className].improvedCandidates = rows.length;
        if (cat.improvedClass) {
          rankCompetition(rows, (r) => r.gain, st.improvedClass).forEach((r) => push({ ...r, id: ['improved', 'class', idPart(className), '', r.key].join('|'), type: 'improved', scope: 'class' }));
        }
        rows.forEach((r) => (improvedPool[group] = improvedPool[group] || []).push(r));
      }
    });

    Object.keys(schoolPool).forEach((g) => {
      info.groups[g] = { candidates: schoolPool[g].length };
      if (cat.schoolOverall) rankCompetition(schoolPool[g], (r) => r.score, st.schoolTop).forEach((r) => push({ ...r, id: ['overall', 'school', g, '', r.key].join('|'), type: 'overall', scope: 'school', group: g }));
    });
    Object.keys(improvedPool).forEach((g) => {
      info.groups[g] = { ...(info.groups[g] || {}), improvedCandidates: improvedPool[g].length };
      if (cat.improvedSchool) rankCompetition(improvedPool[g], (r) => r.gain, st.improvedSchool).forEach((r) => push({ ...r, id: ['improved', 'school', g, '', r.key].join('|'), type: 'improved', scope: 'school', group: g }));
    });
    return { awards, gaps, info, settings: st };
  }

  // ------------------------------------------------------------------ previous exam
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WINDOW_CHAIN = { endterm: 'midterm1', midterm2: 'endterm', annual: 'midterm2' };
  const WINDOW_LABEL = { midterm1: 'Midterm 1', endterm: 'End Term', midterm2: 'Midterm 2', annual: 'Annual' };

  /**
   * The exam the class sat just before `exam` in the same year.
   *  Monthly M  -> the latest earlier month that has results (monthsWithResults)
   *  End Term   -> Midterm 1;  Midterm 2 -> End Term;  Annual -> Midterm 2;  Midterm 1 -> none
   *  Other exams (custom labels) -> the latest month with results before their month.
   */
  function previousExam(exam, monthsWithResults) {
    const key = String(exam && exam.key || '').toLowerCase();
    if (WINDOW_CHAIN[key]) { const k = WINDOW_CHAIN[key]; return { key: k, label: WINDOW_LABEL[k], month: '', year: exam.year }; }
    if (key === 'midterm1') return null;
    const i = MONTHS.indexOf(String(exam && exam.month || '').slice(0, 3));
    if (i < 0) return null;
    const earlier = (monthsWithResults || []).map((m) => MONTHS.indexOf(String(m).slice(0, 3))).filter((j) => j >= 0 && j < i);
    if (!earlier.length) return null;
    return { key: 'monthly', label: 'Monthly', month: MONTHS[Math.max(...earlier)], year: exam.year };
  }

  // ------------------------------------------------------------------ owners (one PDF + one link each)
  const PRESTIGE = (a) => (a.type === 'overall' && a.scope === 'school' ? 0
    : a.type === 'overall' ? 1 : a.type === 'improved' && a.scope === 'school' ? 2 : a.type === 'improved' ? 3 : a.type === 'teacher' ? 4 : a.type === 'worker' ? 5 : 6);
  function sortAwards(list) {
    return list.slice().sort((a, b) => PRESTIGE(a) - PRESTIGE(b) || a.position - b.position || String(a.subject || '').localeCompare(String(b.subject || '')));
  }
  /** Group awards by owner (child or staff member). */
  function bundleByOwner(awards) {
    const map = new Map();
    (awards || []).forEach((a) => {
      const k = a.ownerRef || a.key;
      if (!map.has(k)) map.set(k, { ref: k, key: a.key, adm: a.adm, name: a.name, className: a.className, kind: a.type === 'teacher' || a.type === 'worker' ? 'staff' : 'student', photoUrl: a.photoUrl || '', awards: [] });
      map.get(k).awards.push(a);
    });
    return Array.from(map.values()).map((o) => ({ ...o, awards: sortAwards(o.awards) }));
  }

  // ------------------------------------------------------------------ SMS wording (Swahili)
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
  const titleName = (n) => String(n || '').trim().toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const SUBJECT_SW = { math: 'Hisabati', mathematics: 'Hisabati', english: 'Kiingereza', kiswahili: 'Kiswahili', science: 'Sayansi', geography: 'Jiografia', history: 'Historia', arts: 'Sanaa', french: 'Kifaransa', 'civic and moral': 'Uraia na Maadili', civics: 'Uraia', ict: 'TEHAMA', 'social studies': 'Maarifa ya Jamii', vocational: 'Stadi za Kazi', reading: 'Kusoma', writing: 'Kuandika', arithmetic: 'Kuhesabu', 'health care': 'Afya', health: 'Afya' };
  const subjectSw = (s) => SUBJECT_SW[String(s || '').trim().toLowerCase()] || String(s || '').trim();
  const classSw = (c) => String(c || '').replace(/^Class\s+/i, 'Darasa ').replace(/^Pre\s*-?\s*Unit(\s+Class)?$/i, 'Pre-Unit').trim();

  /** One award in a few words: "nafasi 1 shule nzima", "Hisabati nafasi 2", "ameimarika (nafasi 3)". */
  function awardPhrase(a, short) {
    if (a.type === 'overall' && a.scope === 'school') return short ? `shule ${a.position}` : `nafasi ${a.position} shule nzima`;
    if (a.type === 'overall') return short ? `darasa ${a.position}` : `nafasi ${a.position} darasani`;
    if (a.type === 'subject') return short ? `${subjectSw(a.subject)} ${a.position}` : `${subjectSw(a.subject)} nafasi ${a.position}`;
    if (a.type === 'improved') return short ? `kuimarika ${a.position}` : `kuimarika nafasi ${a.position}${a.scope === 'school' ? ' shule nzima' : ''}`;
    return `nafasi ${a.position}`;
  }
  /** The {sifa} of a single-award message. */
  function sifa(a) {
    if (a.type === 'overall' && a.scope === 'school') return `mwanafunzi bora shule nzima (nafasi ${a.position})`;
    if (a.type === 'overall') return `mwanafunzi bora ${classSw(a.className)} (nafasi ${a.position})`;
    if (a.type === 'subject') return `bora katika ${subjectSw(a.subject)} ${classSw(a.className)} (nafasi ${a.position})`;
    if (a.type === 'improved') return `miongoni mwa walioimarika zaidi ${a.scope === 'school' ? 'shule nzima' : classSw(a.className)} (nafasi ${a.position})`;
    return `bora (nafasi ${a.position})`;
  }

  const DEFAULT_TEMPLATES = Object.freeze({
    single: 'Hongera! Mwanao {jina} amekuwa {sifa} katika {mtihani}. Pakua cheti chake hapa: {kiungo}',
    several: 'Hongera! {jina} amepata vyeti {idadi} vya ubora katika {mtihani} ({orodha}). Pakua hapa: {kiungo}',
    graduand: 'Hongera! Mwanao {jina} amehitimu {darasa} {shule} {mwaka}. Pakua cheti chake cha kuhitimu hapa: {kiungo}',
    staff: 'Hongera {jina}! Umekuwa {nafasi} kati ya {kundi} katika {mtihani}. Pakua cheti chako hapa: {kiungo}',
  });
  const TEMPLATE_NAMES = Object.freeze({ single: 'Vyeti • Tuzo moja', several: 'Vyeti • Tuzo kadhaa', graduand: 'Vyeti • Mhitimu', staff: 'Vyeti • Mfanyakazi' });

  function fill(template, values) {
    return String(template || '').replace(/\{\s*([A-Za-z_]+)\s*\}/g, (whole, k) => {
      const v = values[k.toLowerCase()];
      return v === undefined || v === null || v === '' ? whole : String(v).replace(/[{}]/g, '');
    });
  }

  /**
   * One SMS per phone. people: [{ name, link, awards?, kind:'student'|'graduand'|'staff', values? }]
   * Tries fuller wordings first and keeps the first that fits maxParts (default 2).
   * countParts(text) -> number of SMS parts (sms_core.countSmsParts(text).parts).
   * maxChars (optional): every text must also be at most this many characters.
   * Returns { text, parts, fits }.
   */
  function familySms({ school, examTitle, people, templates, maxParts, maxChars, countParts, clean }) {
    const T = { ...DEFAULT_TEMPLATES, ...(templates || {}) };
    const limit = maxParts || 2;
    const cleanText = clean || ((s) => String(s).replace(/\s+/g, ' ').trim());
    const prefix = school ? `${school}: ` : '';
    const one = (p, nameMode, listMode) => {
      const nm = nameMode === 'full' ? titleName(p.name) : titleName(firstName(p.name));
      const v = { ...(p.values || {}), jina: nm, mtihani: examTitle, kiungo: p.link, shule: school || '' };
      if (p.kind === 'graduand') return fill(T.graduand, v);
      if (p.kind === 'staff') return fill(T.staff, v);
      const aw = p.awards || [];
      if (aw.length === 1) return fill(T.single, { ...v, sifa: sifa(aw[0]) });
      const list = listMode === 'none' ? '' : aw.slice(0, listMode === 'short' ? 3 : 6).map((a) => awardPhrase(a, listMode !== 'full')).join(', ');
      const text = fill(T.several, { ...v, idadi: aw.length, orodha: list || '-' });
      return listMode === 'none' ? text.replace(/\s*\(-\)/, '') : text;
    };
    const candidates = [];
    if (people.length === 1) {
      [['full', 'full'], ['first', 'full'], ['first', 'short'], ['first', 'none']].forEach(([n, l]) => candidates.push(prefix + one(people[0], n, l)));
    } else {
      const lead = people.every((p) => p.kind === 'staff') ? 'Hongera!'
        : people.every((p) => p.kind === 'graduand') ? 'Hongera kwa kuhitimu! Pakua vyeti' : 'Hongera! Vyeti vya ubora';
      const piece = (p, n) => {
        const nm = n === 'full' ? titleName(p.name) : titleName(firstName(p.name));
        const count = p.kind === 'student' ? (p.awards || []).length : 1;
        const what = p.kind === 'graduand' ? 'cheti cha kuhitimu' : count > 1 ? `vyeti ${count}` : 'cheti 1';
        return `${nm} (${what}) ${p.link}`;
      };
      // Shortest clear form first (one line per child, each with its own link), fuller sentences after.
      candidates.push(`${prefix}${lead}${examTitle && !people.every((p) => p.kind === 'graduand') ? ` ${examTitle}` : ''}: ${people.map((p) => piece(p, 'full')).join('; ')}`);
      candidates.push(`${prefix}${lead}${examTitle && !people.every((p) => p.kind === 'graduand') ? ` ${examTitle}` : ''}: ${people.map((p) => piece(p, 'first')).join('; ')}`);
      candidates.push(prefix + people.map((p) => one(p, 'first', 'short')).join(' '));
      candidates.push(`${prefix}Hongera! Pakua vyeti: ${people.map((p) => `${titleName(firstName(p.name))} ${p.link}`).join('; ')}`);
    }
    const scored = candidates.map((c) => { const text = cleanText(c); return { text, parts: countParts ? countParts(text) : Math.ceil(text.length / 153) }; });
    // maxChars: SwalaSMS refuses a whole personalised bulk send (HTTP 422) when one person's text is over 255.
    const fit = scored.find((c) => c.parts <= limit && (!maxChars || c.text.length <= maxChars));
    if (fit) return { ...fit, fits: true };
    const best = scored.reduce((a, b) => (b.parts < a.parts || (b.parts === a.parts && b.text.length < a.text.length) ? b : a));
    return { ...best, fits: false };
  }

  /** Short label for a staff group: "walimu bora wa Msingi", "wafanyakazi bora". */
  function staffKundi(a) {
    if (a.type === 'worker') return 'wafanyakazi bora';
    return `walimu bora wa ${a.group === 'prePrimary' ? 'Awali' : 'Msingi'}`;
  }
  const nafasiWord = (p) => `wa ${p}`;

  function graduandDarasa(className) {
    const c = String(className || '');
    if (/class\s*7|darasa\s*la\s*saba/i.test(c)) return 'Darasa la Saba';
    if (/pre\s*-?\s*unit/i.test(c)) return 'Elimu ya Awali (Pre-Unit)';
    return classSw(c);
  }

  return {
    RANK_DECIMALS, SUBJECT_SAT_SHARE, DEFAULTS, GROUP_LABELS, GROUP_SW, MONTHS, DEFAULT_TEMPLATES, TEMPLATE_NAMES,
    groupForClass, settingsWith, rankCompetition, satSubjects, covers, computeExamAwards, previousExam,
    sortAwards, bundleByOwner, awardPhrase, sifa, familySms, fill, subjectSw, classSw, staffKundi, nafasiWord, graduandDarasa, titleName, firstName,
  };
});
