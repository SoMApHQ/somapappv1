// Country calendar: official dates -> day counts, School Calendar records (fixed ids), differences, effects, reader.
const test = require('node:test');
const assert = require('node:assert');
const CC = require('../shared/country_calendar.js');
global.window = global; require('../shared/school_calendar.js');
const SC = global.SomapSchoolCalendar;
const hol = (y) => SC.getCountryPublicHolidayEntries(y, { country: 'Tanzania' }).map((h) => h.startDate);

test('Tanzania 2027: the official day counts 95 and 99 come out of the dates', () => {
  const p = CC.preset('Tanzania', 2027);
  assert.deepEqual(p.terms.map((tm) => CC.termDays(tm, hol(2027), [0, 6])), [95, 99]);
  assert.deepEqual(p.terms.map((tm) => tm.officialDays), [95, 99]);
  assert.deepEqual(CC.check(2027, p.terms), []);
  assert.equal(CC.preset('Kenya', 2027), null, 'another country: no dates invented');
  assert.equal(CC.preset('Tanzania', 2028), null, 'another year: no dates invented');
});

test('records: fixed ids, breaks between the dates (day/month as published), nothing past the year', () => {
  const recs = CC.plan(2027, CC.preset('Tanzania', 2027).terms, { by: 'Director' });
  const by = Object.fromEntries(recs.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(by), ['country-2027-before-t1', 'country-2027-t1-open', 'country-2027-t1-break', 'country-2027-t1-reopen', 'country-2027-t1-holiday',
    'country-2027-t2-open', 'country-2027-t2-break', 'country-2027-t2-reopen', 'country-2027-t2-holiday']);
  assert.deepEqual([by['country-2027-before-t1'].startDate, by['country-2027-before-t1'].endDate], ['2027-01-01', '2027-01-10']);
  assert.deepEqual([by['country-2027-t1-break'].startDate, by['country-2027-t1-break'].endDate], ['2027-03-26', '2027-04-04']);
  assert.equal(by['country-2027-t1-reopen'].startDate, '2027-04-05');
  assert.deepEqual([by['country-2027-t1-holiday'].startDate, by['country-2027-t1-holiday'].endDate], ['2027-06-09', '2027-07-11']);
  assert.deepEqual([by['country-2027-t2-break'].startDate, by['country-2027-t2-break'].endDate], ['2027-09-11', '2027-09-19']);
  assert.deepEqual([by['country-2027-t2-holiday'].startDate, by['country-2027-t2-holiday'].endDate], ['2027-12-04', '2027-12-31']);
  assert.ok(recs.every((r) => r.startDate.startsWith('2027') && r.endDate.startsWith('2027')));
  assert.deepEqual(CC.plan(2027, CC.preset('Tanzania', 2027).terms).map((r) => r.id), recs.map((r) => r.id), 'a second Confirm uses the same ids');
});

test('differences: same, changed (asked), new, and overlaps with records already there', () => {
  const recs = CC.plan(2027, CC.preset('Tanzania', 2027).terms);
  const existing = [
    { ...recs[1] },
    { ...recs[2], endDate: '2027-04-06' },
    { id: 'manual-1', title: 'Easter break', type: 'school_break', startDate: '2027-03-26', endDate: '2027-03-30' },
  ];
  const d = Object.fromEntries(CC.diff(recs, existing).map((x) => [x.planned.id, x]));
  assert.equal(d['country-2027-t1-open'].status, 'same');
  assert.equal(d['country-2027-t1-break'].status, 'changed');
  assert.equal(d['country-2027-t1-break'].existing.endDate, '2027-04-06');
  assert.equal(d['country-2027-t2-open'].status, 'new');
  assert.deepEqual(d['country-2027-t1-break'].overlaps.map((o) => o.id), ['manual-1']);
});

test('effects come from the School Calendar types: breaks stop class attendance, workers keep checking in', () => {
  const recs = CC.plan(2027, CC.preset('Tanzania', 2027).terms);
  const e = CC.effectsOf(recs.find((r) => r.id === 'country-2027-t1-break'), SC.TYPE_META, hol(2027), [0, 6]);
  assert.match(e.students, /No class attendance/);
  assert.match(e.workers, /Check-in as normal/);
  assert.equal(e.weekdays, 4, '26 Mar Good Friday and 29 Mar Easter Monday are public holidays: 4 weekdays left');
  const o = CC.effectsOf(recs.find((r) => r.id === 'country-2027-t1-open'), SC.TYPE_META, hol(2027), [0, 6]);
  assert.match(o.students, /as normal/);
});

test('checks in plain words, and the reader takes day/month dates from text in order', () => {
  assert.ok(CC.check(2027, [{ name: 'Term I', opens: '2027-06-08', closes: '2027-01-11' }]).some((x) => /closes before it opens/.test(x)));
  assert.ok(CC.check(2027, [{ name: 'Term I', opens: '2026-01-11', closes: '2027-06-08' }]).some((x) => /not in 2027/.test(x)));
  assert.ok(CC.check(2027, [{ name: 'Term I', opens: '2027-01-11', breakCloses: '2027-03-25', closes: '2027-06-08' }]).some((x) => /both short-break/.test(x)));
  const text = 'MUHULA WA I Kufungua 11/01/2027 Kufunga 25/03/2027 Kufungua 05/04/2027 Kufunga 08/06/2027 Siku 95\nMUHULA WA II 12/07/2027 10/09/2027 20/09/2027 03/12/2027 Siku 99 31/02/2027';
  const dates = CC.readDates(text, 2027);
  assert.deepEqual(dates, ['2027-01-11', '2027-03-25', '2027-04-05', '2027-06-08', '2027-07-12', '2027-09-10', '2027-09-20', '2027-12-03'], '31/02 is not a date');
  const terms = CC.termsFromDates(dates, 2);
  assert.deepEqual(terms.map((x) => [x.opens, x.closes]), [['2027-01-11', '2027-06-08'], ['2027-07-12', '2027-12-03']]);
});

test('attendance follows the confirmed records: break = children off, workers on; opening day = normal; public holiday = all off', async () => {
  const recs = CC.plan(2027, CC.preset('Tanzania', 2027).terms);
  const store = { entries: Object.fromEntries(recs.map((r) => [r.id, r])) };
  const snap = (v) => ({ val: () => v, exists: () => v != null });
  global.firebase = { apps: [1], database: () => ({ ref: (p) => ({ once: async () => snap(/schoolCalendar\/entries$/.test(p) ? store.entries : null), child: () => ({ once: async () => snap(null) }) }) }) };
  global.SOMAP = { getSchoolId: () => 'test-school', P: (x) => 'schools/test-school/' + x };
  SC.invalidateCalendarCache(2027, 'test-school');
  const at = async (date, audience) => SC.resolveDateStatus({ date, audience, schoolId: 'test-school', year: 2027 });
  const brk = await at('2027-03-31', 'students'); const brkW = await at('2027-03-31', 'workers');
  assert.equal(brk.blockStudentAttendance, true); assert.equal(brkW.blockWorkerAttendance, false);
  const open = await at('2027-01-11', 'students');
  assert.equal(open.blockStudentAttendance, false);
  const before = await at('2027-01-08', 'students');
  assert.equal(before.blockStudentAttendance, true, 'Friday 8 Jan: holiday before Term I');
  const hol = await at('2027-04-07', 'workers');
  assert.equal(hol.blockWorkerAttendance, true, 'Karume Day: public holiday for everyone');
});

test('public holidays stay off for everyone after a Confirm (2026 and 2027); only a Working Day Override opens one, for its own people', async () => {
  const snap = (v) => ({ val: () => v, exists: () => v != null });
  const world = (entries) => { global.firebase = { apps: [1], database: () => ({ ref: (p) => ({ once: async () => snap(/schoolCalendar\/entries$/.test(p) ? entries : null), child: () => ({ once: async () => snap(null) }) }) }) }; };
  global.SOMAP = { getSchoolId: () => 'hol-school', P: (x) => 'schools/hol-school/' + x };
  const ask = async (y, date, audience) => { SC.invalidateCalendarCache(y, 'hol-school'); const r = await SC.resolveDateStatus({ date, audience, schoolId: 'hol-school', year: y }); return [r.blockStudentAttendance, r.blockWorkerAttendance, r.countAsSchoolDayStudents, r.countAsSchoolDayWorkers]; };
  const terms = {
    2027: CC.preset('Tanzania', 2027).terms,
    2026: [{ name: 'Term I', opens: '2026-01-12', breakCloses: '2026-03-27', breakOpens: '2026-04-13', closes: '2026-06-05' }, { name: 'Term II', opens: '2026-07-06', breakCloses: '2026-09-11', breakOpens: '2026-09-21', closes: '2026-12-04' }],
  };
  for (const y of [2026, 2027]) {
    const recs = Object.fromEntries(CC.plan(y, terms[y]).map((r) => [r.id, r]));
    for (const d of hol(y)) for (const a of ['students', 'workers']) {
      world({}); const before = await ask(y, d, a);
      world(recs); const after = await ask(y, d, a);
      assert.deepEqual(after, before, `${d} ${a}`);
      assert.deepEqual(after, [true, true, false, false], `${d} ${a}: off for everyone`);
    }
  }
  // A school event or a reopening on a public holiday does not open it either.
  world({ e1: { id: 'e1', title: 'Sports day', type: 'school_event', startDate: '2027-07-07', endDate: '2027-07-07' }, e2: { id: 'e2', title: 'Opens', type: 'reopening', startDate: '2027-01-12', endDate: '2027-01-12' } });
  assert.deepEqual(await ask(2027, '2027-07-07', 'workers'), [true, true, false, false]);
  assert.deepEqual(await ask(2027, '2027-01-12', 'students'), [true, true, false, false]);
  // A Working Day Override opens it, for workers only when it says workers only.
  world({ o1: { id: 'o1', title: 'Work on Maulid', type: 'working_day_override', startDate: '2027-08-15', endDate: '2027-08-15' },
    o2: { id: 'o2', title: 'Staff day', type: 'working_day_override', startDate: '2027-12-09', endDate: '2027-12-09', scope: { workersOnly: true } } });
  assert.deepEqual((await ask(2027, '2027-08-15', 'students')).slice(0, 1), [false], 'override opens it for students');
  assert.deepEqual((await ask(2027, '2027-12-09', 'workers'))[1], false, 'workers-only override opens it for workers');
  assert.deepEqual((await ask(2027, '2027-12-09', 'students'))[0], true, 'and keeps it off for students');
});
