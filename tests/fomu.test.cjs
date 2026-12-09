// Fomu ya Kujiunga shared rules (shared/fomu_core.js): year switch, classes, SMS length, reminders, duplicates.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/fomu_core.js');
const smsCore = require('../shared/sms_core.js');

const at = (y, m, d, h = 12) => C.eatDayMs(y, m, d) + h * 3600 * 1000; // Tanzania time

test('joining year: from 1 November it is next year; January to October this year (never hard-coded)', () => {
  assert.equal(C.joiningYear(at(2026, 10, 31, 23)), 2026, '31 Oct 23:00');
  assert.equal(C.joiningYear(at(2026, 11, 1, 0) + 1000), 2027, '1 Nov 00:00:01');
  assert.equal(C.joiningYear(at(2026, 12, 31, 23)), 2027, '31 Dec');
  assert.equal(C.joiningYear(at(2027, 1, 1, 0) + 1000), 2027, '1 Jan');
  assert.equal(C.joiningYear(at(2027, 10, 31, 12)), 2027);
  assert.equal(C.joiningYear(at(2027, 11, 1, 9)), 2028);
  // Tanzania time, not UTC: 31 Oct 22:30 UTC is already 1 Nov 01:30 in Dar es Salaam.
  assert.equal(C.joiningYear(Date.UTC(2026, 9, 31, 22, 30)), 2027);
});

test('Jiunge sasa: only from 1 January of the form year, with the working year set to it', () => {
  assert.equal(C.canJoinNow(2027, 2027, at(2026, 12, 31, 23)), false, 'not on 31 Dec');
  assert.equal(C.canJoinNow(2027, 2026, at(2027, 1, 2)), false, 'working year still 2026');
  assert.equal(C.canJoinNow(2027, 2027, at(2027, 1, 1, 0) + 1000), true);
  assert.equal(C.canJoinNow(2027, '2027', at(2027, 3, 1)), true);
});

test('class is the class IN the joining year: fixed list, Swahili labels, plans per class', () => {
  assert.equal(C.canonClass('Pre Unit'), 'Pre Unit Class');
  assert.equal(C.canonClass('Form 1'), '');
  assert.equal(C.classSw('Class 1'), 'Darasa la 1');
  assert.equal(C.classSw('Pre Unit Class'), 'Pre-Unit');
  assert.deepEqual(C.allowedPlans('Class 6'), ['m4', 'early']);
  assert.deepEqual(C.allowedPlans('Baby Class'), ['monthly', 'twice', 'early']);
  assert.deepEqual(C.allowedPlans('Class 3'), ['monthly', 'm6', 'twice', 'early']);
  assert.equal(C.planAmounts(2027, 'Class 6', 'm4').total, 929000);
  assert.equal(C.planAmounts(2099, 'Class 6', 'm4'), null, 'no fee block: no amounts (the page says fees will be announced)');
  assert.equal(C.remedialClass(2027, 'Class 6'), true);
  assert.equal(C.remedialClass(2027, 'Class 5'), false);
  assert.equal(C.ageOn('2021-01-01', 2027), 6);
  assert.equal(C.ageOn('2021-01-02', 2027), 5);
  assert.equal(C.ageNote, undefined, 'no age-for-class warning: the class follows the child, not the age');
});

test('every SMS is one GSM-7 part, even with very long names', () => {
  const key = 'Ab3dEf6hIj9kLm';
  const names = [
    { first: 'Neema', last: 'Mollel' },
    { first: 'Abdulrahmani-Mohamedi Salimini', last: 'Massawe-Lyimo Kimaro Mrema' },
    { first: 'Elizabethiana Gracemary', last: 'Swai-Ngowi' },
  ];
  const kinds = ['link', 'linkShared', 'approved', 'reminder', 'rejected', 'invite'];
  for (const n of names) {
    for (const kind of kinds) {
      for (const cls of ['Pre Unit Class', 'Class 7', 'Middle Class']) {
        const v = { schoolId: 'socrates-school', ...n, cls, year: 2027, key, formNo: 'SOC-FJ-2027-0123', helperName: 'Sylvia Fredy Nakati', helperPhone: '255755111222' };
        const s = C.smsFor(kind, v);
        const real = smsCore.countSmsParts(s.text);
        assert.equal(real.parts, 1, `${kind} ${n.first}: ${s.text} (${s.text.length})`);
        assert.equal(real.encoding, 'GSM-7', `${kind}: ${s.text}`);
        assert.ok(s.text.startsWith('Socrates School:'), 'starts with the school name');
        if (kind !== 'invite') assert.ok(s.text.includes(`somapv2i.com/fj/?k=${key}`), `${kind} keeps the full link`);
      }
    }
  }
  assert.equal(C.smsFor('invite', { schoolId: 'socrates-school', year: 2027 }).text, 'Socrates School: Unataka kuleta mwanao mwingine au mtoto wa jirani 2027? Pata fomu ya kujiunga hapa: somapv2i.com/fj/');
});

test('reminders: R1 at 48 h, R2 5 days later, at most 2, office hours only, never after a reference', () => {
  const base = at(2026, 11, 10, 10);
  const f = { status: 'draft', draft_at: base, created_at: base, reminders: 0, expires_at: base + 90 * 86400000 };
  assert.equal(C.reminderDue(f, base + 47 * 3600000), null);
  assert.deepEqual(C.reminderDue(f, base + 48 * 3600000), { n: 1 });
  assert.equal(C.reminderDue(f, at(2026, 11, 12, 19)), null, '19:00 is outside 09:00-18:00');
  const after1 = { ...f, reminders: 1, last_reminder_at: base + 48 * 3600000 };
  assert.equal(C.reminderDue(after1, base + 48 * 3600000 + 4 * 86400000), null);
  assert.deepEqual(C.reminderDue(after1, base + 48 * 3600000 + 5 * 86400000), { n: 2 });
  assert.equal(C.reminderDue({ ...after1, reminders: 2 }, base + 60 * 86400000), null, 'never a third');
  assert.equal(C.reminderDue({ ...f, nmb_ref_norm: 'FT123456' }, base + 72 * 3600000), null, 'never after a reference');
  assert.equal(C.reminderDue({ ...f, status: 'submitted' }, base + 72 * 3600000), null);
});

test('NMB reference, duplicate children, form numbers', () => {
  assert.equal(C.normRef(' ft-26 341.abc '), 'FT26341ABC');
  assert.equal(C.refProblem('12'), 'Namba ya kumbukumbu inaonekana si sahihi (herufi 6 hadi 30).');
  assert.equal(C.refProblem('ABCDEFG'), 'Namba ya kumbukumbu lazima iwe na tarakimu.');
  assert.equal(C.refProblem('FT2634ABC'), '');
  const a = { first: 'Neema', last: 'Mollel', dob: '2020-03-04', phone: 'h1' };
  assert.equal(C.childMatch(a, { first: 'NEEMA', last: 'Joseph', dob: '2020-03-04', phone: 'h1' }), 'strong');
  assert.equal(C.childMatch(a, { first: 'Neema', last: 'Mollel', dob: '2020-03-04', phone: 'h2' }), 'possible');
  assert.equal(C.childMatch(a, { first: 'Baraka', last: 'Mollel', dob: '2019-01-01', phone: 'h1' }), null, 'a sibling is fine');
  assert.equal(C.formNo('SOC', 2027, 7), 'SOC-FJ-2027-0007');
  assert.equal(C.formNo('SOC', 2027, 12345), 'SOC-FJ-2027-12345');
});

test('only Socrates is switched on; the joining fee is a per-school setting', () => {
  assert.equal(C.isOn('socrates-school'), true);
  assert.equal(C.schoolConfig('socrates-school').fee, 10000);
  assert.equal(C.schoolConfig('socrates-school').bank.accountNumber, '42810009574');
  assert.equal(C.isOn('mnyore-academy-dampo-map'), false);
  assert.equal(C.isOn('mnyore-academy-uswahilini-mau'), false);
});

test('form steps: what is still missing', () => {
  const full = { classConfirmed: true, cls: 'Class 1', child: { first: 'A', last: 'B', gender: 'F', dob: '2020-01-01', residence: 'X' }, health: { has: 'no' },
    parent: { first: 'C', last: 'D', relation: 'mama', age: '30', residence: 'X', chairman: 'Y' }, choices: { transport: 'no', plan: 'monthly' }, pledge: true };
  assert.deepEqual(C.missing(full, { child: true }, { forSubmit: true }), []);
  assert.ok(C.missing(full, {}, { forSubmit: true }).some((m) => m.step === 2));
  assert.ok(C.missing({ ...full, choices: { transport: 'no', plan: 'm6' } }, { child: true }).some((m) => m.step === 5), 'Class 1 has no 6 instalments');
  assert.ok(C.missing({ ...full, health: { has: 'yes', problem: 'x' } }, { child: true }).some((m) => m.label === 'Cheti cha daktari'));
});
