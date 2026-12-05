// Vitambulisho (student ID cards by SMS): who gets a card, one link per phone, 1-part SMS, expiry.
// Run: node tests/vitambulisho.test.cjs
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const core = require('../shared/sms_core.js');
const V = require('../shared/vitambulisho_core.js');

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// The REAL light roster (shared/year_roster.js + SomapYearClass from finance_math.js) in a sandbox.
function rosterContext(data, schoolId) {
  const get = (p) => p.split('/').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), data);
  const ref = (p) => ({ once: async () => ({ val: () => get(p) ?? null, exists: () => get(p) != null }) });
  const ctx = { console: { ...console, warn() {}, log() {} }, Date, Math, JSON, Promise, Number, String, Object, Array, Set, Map, setTimeout, clearTimeout,
    currentSchoolId: schoolId, SOMAP: { getSchoolId: () => schoolId }, db: { ref } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared', 'finance_math.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared', 'year_roster.js'), 'utf8'), ctx);
  return ctx;
}
const anchored = (cls) => ({ className: cls });
const kid = (first, last, adm, cls, phone, extra) => ({ firstName: first, lastName: last, admissionNumber: adm, className: cls, primaryParentContact: phone, primaryParentName: `Mzazi ${last}`, passportPhotoUrl: `https://res.cloudinary.com/x/image/upload/v1/${adm}.jpg`, ...extra });

const MAP_ID = 'mnyore-academy-dampo-map';
function world() {
  const students = {
    a: kid('Amina', 'Juma', 'A1', 'Class 6', '0712345678'),        // 2026 Class 7 -> 2027 GRADUATED (anchored 2025 Class 5)
    b: kid('Baraka', 'Juma', 'A2', 'Class 3', '+255712345678'),     // same phone as Amina -> same family
    c: kid('Neema', 'Mollel', 'A3', 'Class 5', '0754000111/0688000222'), // two numbers: first valid one
    d: kid('Upendo', 'Kweka', 'A4', 'Class 7', '0765111222'),       // undated leaver: rule keeps "Class 7" -> graduation list guard
    e: kid('Hamisi', 'Ali', 'A5', 'Baby Class', '71233445'),        // invalid phone -> no SMS, listed
    f: kid('Zawadi', 'Ali', 'A6', 'Pre Unit Class', '0765111223', { status: 'shifted' }), // left school
    g: kid('Rehema', 'Mushi', 'A7', 'Class 1', '0765111224', { passportPhotoUrl: '' }),
  };
  const enr2025 = { a: anchored('Class 6'), b: anchored('Class 2'), c: anchored('Class 4'), e: anchored('Baby Class'), f: anchored('Baby Class'), g: anchored('Pre Unit Class') };
  return {
    data: { schools: { [MAP_ID]: { students, enrollments: { 2025: enr2025 }, graduation: { 2026: { students: { x: { admissionNo: 'A4', class: 'Class 7', isGraduand: true } } } } } } },
    grad2026: { x: { admissionNo: 'A4', class: 'Class 7' }, y: { admissionNo: 'OLD', class: 'Class 7', inactive: true }, z: { admissionNo: 'A2', class: 'Class 2' } },
  };
}

test('2027 class comes from the shared class rule; graduates and leavers get no card', async () => {
  const w = world();
  const ctx = rosterContext(w.data, MAP_ID);
  const rows = await ctx.SomapYearRoster.getYearRoster(2027);
  const cls = Object.fromEntries(rows.map((r) => [r.admissionNumber, r.classLevel]));
  assert.equal(cls.A2, 'Class 4', 'Class 2 in 2025 -> Class 4 in 2027');
  assert.equal(cls.A3, 'Class 6');
  assert.equal(cls.A1, undefined, '2026 Class 7 = GRADUATED in 2027: no row at all');
  assert.equal(cls.A6, undefined, 'shifted child left out');
  assert.equal(cls.A4, 'Class 7', 'the known gap: an undated leaver still shows Class 7 in the rule…');
  const leavers = V.leaverSet([{ year: 2026, students: w.grad2026 }]);
  assert.deepEqual([...leavers], ['A4'], 'inactive and non-Class-7 graduation records are not leavers');
  const built = V.buildFamilies(rows, { cardYear: 2027, leavers });
  const adms = built.children.map((c) => c.adm).sort();
  assert.deepEqual(adms, ['A2', 'A3', 'A5', 'A7'], '…so the graduation-list guard leaves A4 out');
  assert.equal(built.left.length, 1);
  assert.equal(built.children.find((c) => c.adm === 'A2').cls, 'Class 4');
  assert.equal(built.children.find((c) => c.adm === 'A2').parentName, 'Mzazi Juma');
  assert.equal(built.children.find((c) => c.adm === 'A7').photo, '', 'no photo is carried as empty (the card draws initials)');
});

test('one family (one link, one SMS) per phone; unreachable children are listed, never dropped', () => {
  const rows = [
    { id: '1', admissionNumber: 'S1', fullName: 'ASHA JUMA', classLevel: 'Class 1', parentContact: '0712000001', rawStudent: {} },
    { id: '2', admissionNumber: 'S2', fullName: 'BAKARI JUMA', classLevel: 'Class 5', parentContact: '255712000001', rawStudent: {} },
    { id: '3', admissionNumber: 'S3', fullName: 'CHAUSIKU JUMA', classLevel: 'Baby Class', parentContact: '+255 712 000 001', rawStudent: {} },
    { id: '4', admissionNumber: 'S4', fullName: 'DAUDI MOSHI', classLevel: 'Class 1', parentContact: '0767000002', rawStudent: {} },
    { id: '5', admissionNumber: 'S5', fullName: 'ELIA X', classLevel: 'Class 2', parentContact: 'CHUA', rawStudent: {} },
    { id: '6', admissionNumber: 'S6', fullName: 'FATMA Y', classLevel: 'GRADUATED', parentContact: '0767000003', rawStudent: {} },
  ];
  const all = V.buildFamilies(rows, { cardYear: 2027 });
  assert.equal(all.families.length, 2, 'three Juma children share one phone');
  assert.equal(all.cards, 4);
  const juma = all.families.find((f) => f.msisdn === '255712000001');
  assert.deepEqual(juma.children.map((c) => c.adm), ['S2', 'S1', 'S3'], 'oldest first');
  assert.equal(all.unreachable.length, 1);
  assert.equal(all.unreachable[0].adm, 'S5');
  // Chosen classes: a family is in when ANY child is in scope, and its link still shows ALL its children.
  const c1 = V.buildFamilies(rows, { cardYear: 2027, scope: { type: 'classes', classes: ['class 1'] } });
  assert.equal(c1.families.length, 2);
  assert.equal(c1.families.find((f) => f.msisdn === '255712000001').children.length, 3);
  const c5 = V.buildFamilies(rows, { cardYear: 2027, scope: { type: 'classes', classes: ['Class 5'] } });
  assert.equal(c5.families.length, 1);
  // One parent: the whole family, nobody else.
  const one = V.buildFamilies(rows, { cardYear: 2027, scope: { type: 'one', adms: ['S4'] } });
  assert.deepEqual(one.families.map((f) => f.msisdn), ['255767000002']);
  // owner ref = admission numbers (never the phone)
  assert.equal(V.ownerRef(juma), 'S1,S2,S3');
  assert.ok(!V.ownerRef(juma).includes('712'));
  assert.match(V.fileName(juma, 2027), /^kitambulisho_Bakari_Asha_Chausiku_2027\.pdf$/);
  assert.match(V.fileName(one.families[0], 2027), /^kitambulisho_DAUDI_MOSHI_S4_2027\.pdf$/);
});

test('SMS: the default wording, 1 part, first names; long names shorten the WORDS, never the link', () => {
  const key = 'Ab3dE5gH7jK9mN';
  const link = V.linkFor(key);
  const fam = (...names) => ({ children: names.map((n) => ({ name: n, first: V.firstName(n) })) });
  const opts = { school: 'Socrates School', prefixes: ['Socrates School'], key, cardYear: 2027 };
  const one = V.smsFor(fam('ABDULRAHMAN SADIKI SHABANI'), opts);
  assert.equal(one.text, `Socrates School: Kitambulisho cha Abdulrahman 2027 kiko tayari: ${link} Huwezi kuprint? Fika shuleni tukuprintie.`);
  assert.equal(one.parts, 1);
  assert.equal(one.level, 0);
  const three = V.smsFor(fam('PISTORIOUS EMMANUEL MARANDU', 'ABDULARAZACK MOHAMED MWATE', 'RIDHIWANI RAMADHANI HASSAN'), opts);
  assert.equal(three.parts, 1);
  assert.ok(three.text.includes(link), 'link intact');
  assert.ok(three.text.startsWith('Socrates School: Vitambulisho 2027 vya Pistorious, Abdularazack na Ridhiwani'));
  // A long school name + three long names: still 1 SMS, still the full link, still starts with an accepted school name.
  const longOpts = { school: 'Mnyore Academy Uswahilini', prefixes: ['Mnyore Academy Uswahilini', 'MNYORE ACADEMY USWAHILINI (MAU)', 'MAU'], key, cardYear: 2027 };
  const long = V.smsFor(fam('Christabellah Wilhelmina Odhiambo', 'Maximilliano Bartholomew Kiprotich', 'Evangelistah Philomenah Nyambura', 'Abdulrahmani Shaban'), longOpts);
  assert.equal(long.parts, 1, long.text);
  assert.ok(long.level > 0, 'shortened');
  assert.ok(long.text.includes(link));
  assert.ok(/itakuprintia|tukuprintie/.test(long.text), 'still tells parents the school will print');
  assert.ok(longOpts.prefixes.some((p) => long.text.startsWith(p)));
  // Every real-looking family of 1-3 children with these names fits in 1 SMS.
  const names = ['ABDULRAHMAN SADIKI SHABANI', 'PISTORIOUS EMMANUEL MARANDU', 'AL-IMRAN YASIN JUMA', 'jesca paschal petro', 'COLLINS GODLOVE NDESAMBURO'];
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= names.length; i++) {
    const s = V.smsFor(fam(...names.slice(i, i + n)), opts);
    assert.equal(s.parts, 1, s.text);
    assert.equal(core.countSmsParts(s.text).encoding, 'GSM-7');
  }
  assert.equal(V.firstName('jesca paschal petro'), 'Jesca');
  assert.equal(V.firstName('AL-IMRAN YASIN JUMA'), 'Al-Imran');
});

test('templates: {shule} first, {kiungo} required, only known placeholders', () => {
  assert.equal(V.templateProblem(V.DEFAULT_TEMPLATES.one), '');
  assert.equal(V.templateProblem(V.DEFAULT_TEMPLATES.many), '');
  assert.match(V.templateProblem('{shule}: habari {jina}'), /kiungo/);
  assert.match(V.templateProblem('Habari {jina} {kiungo}'), /shule/);
  assert.match(V.templateProblem('{shule}: {jina} {link}'), /\{link\}/);
  const custom = V.smsFor({ children: [{ name: 'Amina Juma', first: 'Amina' }] }, { templates: { one: '{shule}: {jina}, kitambulisho {mwaka}: {kiungo}' }, school: 'MAP', key: 'Ab3dE5gH7jK9mN', cardYear: 2027 });
  assert.equal(custom.text, 'MAP: Amina, kitambulisho 2027: somapv2i.com/r/?k=Ab3dE5gH7jK9mN');
});

test('expiry: 31 January of the card year (Tanzania time), or 60 days if that is later', () => {
  const DAY = 864e5;
  const jan31 = Date.UTC(2027, 0, 31, 20, 59, 59); // 23:59:59 EAT
  assert.equal(V.expiryMs(2027, Date.UTC(2026, 10, 1)), jan31, 'sent 1 Nov 2026 -> until 31 Jan 2027');
  const dec5 = Date.UTC(2026, 11, 5);
  assert.equal(V.expiryMs(2027, dec5), dec5 + 60 * DAY, 'sent 5 Dec 2026 -> 60 days (3 Feb 2027) is later');
  assert.equal(V.dateSw(jan31), '31 Januari 2027');
  assert.equal(V.defaultCardYear(Date.UTC(2026, 11, 5)), 2027);
  assert.equal(V.defaultCardYear(Date.UTC(2027, 2, 1)), 2027);
});

test('dry run: cards, phones, units and children without photos', () => {
  const rows = [
    { id: '1', admissionNumber: 'S1', fullName: 'ASHA JUMA', classLevel: 'Class 1', parentContact: '0712000001', rawStudent: { passportPhotoUrl: 'https://x/a.jpg' } },
    { id: '2', admissionNumber: 'S2', fullName: 'BAKARI JUMA', classLevel: 'Class 5', parentContact: '0712000001', rawStudent: {} },
    { id: '3', admissionNumber: 'S3', fullName: 'DAUDI MOSHI', classLevel: 'Class 1', parentContact: '0767000002', rawStudent: {} },
  ];
  const d = V.dryRun(V.buildFamilies(rows, { cardYear: 2027 }), { school: 'Socrates School', cardYear: 2027 });
  assert.equal(d.cards, 3);
  assert.equal(d.families, 2);
  assert.equal(d.units, 2);
  assert.deepEqual(d.noPhoto.map((c) => c.name).sort(), ['BAKARI JUMA', 'DAUDI MOSHI']);
  assert.equal(d.over.length, 0);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`FAIL - ${name}\n`, err); process.exitCode = 1; }
  }
  console.log(`${passed}/${tests.length} vitambulisho tests passed`);
})();
