// Rules for Vyeti (exam certificates by SMS). Run: node tests/exam-awards-engine.test.cjs
const assert = require('node:assert/strict');
const E = require('../shared/exam_awards_engine.js');
const core = require('../shared/sms_core.js');
const parts = (t) => core.countSmsParts(t).parts;

// The report card's overall-position loop (Toacademichtml/generatereportform.html assignPositions),
// copied here ONLY to prove rankCompetition gives the same numbers.
function reportCardPositions(students) {
  students.forEach((s) => { s.overallPosition = '-'; });
  const sorted = students.filter((s) => s.attemptedCount > 0).sort((a, b) => b.avg - a.avg);
  let lastScore = null; let lastPos = 0;
  sorted.forEach((s, idx) => {
    const rounded = Number(s.avg.toFixed(2));
    if (rounded === lastScore) s.overallPosition = lastPos;
    else { s.overallPosition = idx + 1; lastScore = rounded; lastPos = s.overallPosition; }
  });
  return students;
}

// --- 1. Tie rule = report card (1,1,3), "top 5" keeps every tie at position 5 ---
{
  const kids = [100, 100, 90, 88.004, 88.001, 70, 70, 70, 60].map((avg, i) => ({ key: 'k' + i, avg, attemptedCount: 1 }));
  const card = reportCardPositions(kids.map((k) => ({ ...k })));
  const ours = E.rankCompetition(kids, (k) => k.avg, 99);
  const byKey = Object.fromEntries(ours.map((r) => [r.key, r.position]));
  card.forEach((c) => assert.equal(byKey[c.key], c.overallPosition, `position of ${c.key}`));
  assert.deepEqual(ours.map((r) => r.position), [1, 1, 3, 4, 4, 6, 6, 6, 9]);
  const top5 = E.rankCompetition(kids, (k) => k.avg, 5);
  assert.equal(top5.length, 5, '88.004 and 88.001 tie at position 4 (2 decimals) and both are kept');
  const top6 = E.rankCompetition(kids, (k) => k.avg, 6);
  assert.equal(top6.length, 8, 'three children share position 6: the list grows past 6');
}
// Randomised: always identical to the report card loop.
{
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let t = 0; t < 200; t++) {
    const kids = Array.from({ length: 30 }, (_, i) => ({ key: 'r' + i, avg: Math.round(rnd() * 400) / 4 + (rnd() < 0.2 ? 0.001 : 0), attemptedCount: 1 }));
    const card = reportCardPositions(kids.map((k) => ({ ...k })));
    const ours = Object.fromEntries(E.rankCompetition(kids, (k) => k.avg, 99).map((r) => [r.key, r.position]));
    card.forEach((c) => assert.equal(ours[c.key], c.overallPosition));
  }
}

// --- 2. Class awards use the report card's own positions; school/improved use coverage ---
function student(key, name, avg, pos, subs, extra) {
  const subjects = {};
  Object.entries(subs).forEach(([s, v]) => { subjects[s] = v === null ? { attempted: false, pct: null, position: null } : { attempted: true, pct: v[0], position: v[1] }; });
  return { key, adm: key, name, hasResults: true, avg, pct: avg, overallPosition: pos, subjects, ...(extra || {}) };
}
const class4 = {
  className: 'Class 4', subjects: ['Math', 'English'],
  students: [
    student('a', 'AMINA JUMA', 90, 1, { Math: [95, 1], English: [85, 2] }),
    student('b', 'BARAKA ALLY', 90, 1, { Math: [90, 2], English: [90, 1] }),
    student('c', 'CHAUSIKU OMARI', 80, 3, { Math: [80, 3], English: null }),
    student('d', 'DAUDI PETER', 70, 4, { Math: [70, 4], English: [70, 3] }),
    student('e', 'ESTHER MUSA', 60, 5, { Math: [60, 5], English: [60, 4] }),
    student('f', 'FARAJA ISSA', 50, 6, { Math: [50, 6], English: [50, 5] }),
    { key: 'g', adm: 'g', name: 'GODFREY', hasResults: false, avg: 0, pct: 0, overallPosition: null, subjects: {} },
  ],
};
const baby = {
  className: 'Baby Class', subjects: ['Reading'],
  students: [student('x', 'XAVIER', 99, 1, { Reading: [99, 1] }), student('y', 'YUSUF', 40, 2, { Reading: [40, 2] })],
};
{
  const r = E.computeExamAwards({ classes: [class4, baby] });
  const classOverall = r.awards.filter((a) => a.type === 'overall' && a.scope === 'class' && a.className === 'Class 4');
  assert.deepEqual(classOverall.map((a) => [a.key, a.position]), [['a', 1], ['b', 1], ['c', 3], ['d', 4], ['e', 5]]);
  const english = r.awards.filter((a) => a.type === 'subject' && a.subject === 'English');
  assert.deepEqual(english.map((a) => [a.key, a.position]).sort(), [['a', 2], ['b', 1], ['d', 3], ['e', 4], ['f', 5]].sort());
  // Whole school: Pre-Primary and Primary apart; C has no English (sat by the class) -> out.
  const primary = r.awards.filter((a) => a.type === 'overall' && a.scope === 'school' && a.group === 'primary');
  assert.deepEqual(primary.map((a) => [a.key, a.position]), [['a', 1], ['b', 1], ['d', 3], ['e', 4], ['f', 5]]);
  const pre = r.awards.filter((a) => a.type === 'overall' && a.scope === 'school' && a.group === 'prePrimary');
  assert.deepEqual(pre.map((a) => a.key), ['x', 'y']);
  assert.ok(r.gaps.some((g) => g.key === 'c'));
  assert.ok(!r.awards.some((a) => a.key === 'g'), 'no results, no award');
  assert.ok(!r.awards.some((a) => a.type === 'improved'), 'no comparison exam, no most-improved');
  // One group setting
  const one = E.computeExamAwards({ classes: [class4, baby], settings: { splitGroups: false, schoolTop: 1 } });
  assert.deepEqual(one.awards.filter((a) => a.scope === 'school').map((a) => a.key), ['x']);
  // Settings: top 3 + categories off
  const small = E.computeExamAwards({ classes: [class4], settings: { classTop: 3, categories: { classSubject: false, schoolOverall: false } } });
  assert.deepEqual(small.awards.map((a) => a.key), ['a', 'b', 'c']);
}

// --- 3. Most improved: points gained, both exams, coverage in both, ties share ---
{
  const before = {
    className: 'Class 4', subjects: ['Math', 'English'],
    students: [
      student('a', 'AMINA JUMA', 80, 2, { Math: [80, 2], English: [80, 2] }),
      student('b', 'BARAKA ALLY', 92, 1, { Math: [92, 1], English: [92, 1] }),
      student('c', 'CHAUSIKU OMARI', 40, 6, { Math: [40, 6], English: [40, 6] }),
      student('d', 'DAUDI PETER', 60, 4, { Math: [60, 4], English: null }), // missed English before
      student('e', 'ESTHER MUSA', 50, 5, { Math: [50, 5], English: [50, 5] }),
      student('f', 'FARAJA ISSA', 40, 6, { Math: [40, 6], English: [40, 6] }),
    ],
  };
  const r = E.computeExamAwards({ classes: [class4], previous: { classes: [before] }, previousExam: { key: 'midterm2', label: 'Midterm 2' } });
  const imp = r.awards.filter((a) => a.type === 'improved' && a.scope === 'class');
  // a +10, e +10, f +10 (tie, position 1); b -2 (no); c lacks English now (no); d lacked English before (no)
  assert.deepEqual(imp.map((a) => [a.key, a.position, a.from, a.to]), [['a', 1, 80, 90], ['e', 1, 50, 60], ['f', 1, 40, 50]]);
  assert.equal(imp[0].previousExam.label, 'Midterm 2');
  const school = r.awards.filter((a) => a.type === 'improved' && a.scope === 'school');
  assert.equal(school.length, 3);
}

// --- 4. The exam just before ---
{
  assert.deepEqual(E.previousExam({ key: 'annual', year: '2026' }), { key: 'midterm2', label: 'Midterm 2', month: '', year: '2026' });
  assert.equal(E.previousExam({ key: 'midterm2', year: '2026' }).key, 'endterm');
  assert.equal(E.previousExam({ key: 'endterm', year: '2026' }).key, 'midterm1');
  assert.equal(E.previousExam({ key: 'midterm1', year: '2026' }), null);
  assert.deepEqual(E.previousExam({ key: 'monthly', month: 'Sep', year: '2026' }, ['Jan', 'Feb', 'Aug', 'Oct']), { key: 'monthly', label: 'Monthly', month: 'Aug', year: '2026' });
  assert.equal(E.previousExam({ key: 'monthly', month: 'Jan', year: '2026' }, ['Jan', 'Feb']), null);
}

// --- 5. One PDF per child: awards bundled, best first ---
{
  const r = E.computeExamAwards({ classes: [class4, baby] });
  const owners = E.bundleByOwner(r.awards);
  const amina = owners.find((o) => o.key === 'a');
  assert.deepEqual(amina.awards.map((a) => `${a.type}/${a.scope}`), ['overall/school', 'overall/class', 'subject/class', 'subject/class']);
  assert.equal(new Set(owners.map((o) => o.ref)).size, owners.length);
}

// --- 6. SMS: the agreed wording, school name first, never more than 2 parts ---
{
  const link = 'somapv2i.com/r/?k=AbCdEfGhIjKlMn';
  const single = E.familySms({ school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText,
    people: [{ kind: 'student', name: 'AMINA JUMA', link, awards: [{ type: 'overall', scope: 'school', position: 1 }] }] });
  assert.equal(single.text, `Socrates School: Hongera! Mwanao Amina Juma amekuwa mwanafunzi bora shule nzima (nafasi 1) katika Mwaka 2026. Pakua cheti chake hapa: ${link}`);
  assert.ok(single.fits && single.parts <= 2);
  const several = E.familySms({ school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText,
    people: [{ kind: 'student', name: 'BARAKA ALLY', link, awards: [{ type: 'overall', scope: 'class', position: 1 }, { type: 'subject', subject: 'Math', position: 2 }, { type: 'improved', scope: 'class', position: 3 }] }] });
  assert.match(several.text, /^Socrates School: Hongera! Baraka Ally amepata vyeti 3 vya ubora katika Mwaka 2026 \(nafasi 1 darasani, Hisabati nafasi 2, kuimarika nafasi 3\)\. Pakua hapa: /);
  assert.ok(several.parts <= 2);
  // A big family still fits in 2 parts (one message per phone; the Worker refuses a 2nd to the same number).
  const kids = ['AMINA', 'BARAKA', 'CHAUSIKU', 'DAUDI'].map((n) => ({ kind: 'student', name: `${n} MWAKALINGA MWAMBAPA`, link, awards: [{ type: 'subject', subject: 'English', position: 1 }, { type: 'overall', scope: 'class', position: 2 }] }));
  const family = E.familySms({ school: 'Mnyore Academy Dampo', examTitle: 'Septemba 2026', people: kids, countParts: parts, clean: core.cleanText });
  assert.ok(family.fits, family.text);
  kids.forEach((k) => assert.ok(family.text.includes(k.link)));
  assert.ok(!core.hasUnfilledPlaceholder(family.text));
  // Graduand + staff
  const grad = E.familySms({ school: 'Socrates School', examTitle: '', countParts: parts, clean: core.cleanText,
    people: [{ kind: 'graduand', name: 'JOHN PAUL', link, values: { darasa: E.graduandDarasa('Class 7'), mwaka: 2026 } }] });
  assert.equal(grad.text, `Socrates School: Hongera! Mwanao John Paul amehitimu Darasa la Saba Socrates School 2026. Pakua cheti chake cha kuhitimu hapa: ${link}`);
  const staff = E.familySms({ school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText,
    people: [{ kind: 'staff', name: 'NEEMA JOSEPH', link, values: { nafasi: E.nafasiWord(2), kundi: E.staffKundi({ type: 'teacher', group: 'primary' }) } }] });
  assert.equal(staff.text, `Socrates School: Hongera Neema Joseph! Umekuwa wa 2 kati ya walimu bora wa Msingi katika Mwaka 2026. Pakua cheti chako hapa: ${link}`);
  // Edited template from Violezo is used
  const custom = E.familySms({ school: 'S', examTitle: 'Mwaka 2026', countParts: parts, templates: { single: 'Pongezi {jina}! {kiungo}' },
    people: [{ kind: 'student', name: 'AMINA JUMA', link, awards: [{ type: 'overall', scope: 'class', position: 1 }] }] });
  assert.equal(custom.text, `S: Pongezi Amina Juma! ${link}`);
  // maxChars: the real 4 Dec case (276 chars, SwalaSMS 422) drops to a shorter wording of 255 or less.
  const yusra = { kind: 'student', name: 'YUSRA DAUDI RAMADHANI', link, awards: [{ type: 'overall', scope: 'school', position: 1 }, { type: 'overall', scope: 'class', position: 1 },
    ...['Developing Sports & Arts', 'Kusoma', 'Listening', 'Reading Skills'].map((subject) => ({ type: 'subject', subject, position: 1 })), { type: 'subject', subject: 'Kuhesabu', position: 2 }, { type: 'subject', subject: 'Writing Skills', position: 3 }] };
  const long = E.familySms({ school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText, maxParts: 2, people: [yusra] });
  assert.ok(long.text.length > 255);
  const capped = E.familySms({ school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText, maxParts: 2, maxChars: 255, people: [yusra] });
  assert.ok(capped.fits && capped.text.length <= 255 && capped.text.includes(link), capped.text);
  assert.ok(capped.text.startsWith('Socrates School: Hongera! Yusra'), capped.text);
}

// --- 7. Settings are clamped; defaults are the agreed 5 / 10 ---
{
  const s = E.settingsWith({ classTop: '7', improvedSchool: 0, schoolTop: 999 });
  assert.equal(s.classTop, 7);
  assert.equal(s.improvedSchool, 10);
  assert.equal(s.schoolTop, 5);
  assert.equal(E.DEFAULTS.staffTop, 5);
}
console.log('exam-awards engine OK');
