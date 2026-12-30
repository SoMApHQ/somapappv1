// workersattendance.html reads lesson plans for the dates a gate needs, not the whole year.
// The real functions are cut out of the page and run against a small in-memory database.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '../workershtml/workersattendance.html'), 'utf8').replace(/\r\n/g, '\n');
const start = HTML.indexOf('    // ── Lesson plan reads: only the dates a gate needs ──');
const end = HTML.indexOf('\n    async function loadLessonPlansForDate(');
assert.ok(start > 0 && end > start, 'helper block markers');
const LOAD_ONE_DAY = HTML.slice(end, HTML.indexOf('\n    }\n', end + 10) + 7);

const PLANS = {
  'Class 5': { '2026-11-09': { a: { teacherId: 't1', subject: 'Science' } }, '2026-11-10': { b: { teacherId: 't1' } }, '2026-03-02': { c: { teacherId: 't2' } } },
  'Baby Class': { '2026-11-10': { d: { teacherId: 't2' } }, '2026-11-11': { e: { teacherId: 't3' } } },
  'Class 7': { '2026-01-20': { f: { teacherId: 't1' } } },
  Empty: true
};

function makeWorld({ restFails = false, fullFails = false } = {}) {
  const calls = { rest: 0, full: 0, range: 0 };
  const ref = (p) => ({
    toString: () => 'https://db.example/' + p,
    once: async () => {
      if (/^lessonPlans\/\d{4}$/.test(p)) { calls.full++; if (fullFails) throw new Error('full read failed'); return { val: () => PLANS }; }
      throw new Error('unexpected once ' + p);
    },
    orderByKey: () => ({ startAt: (from) => ({ endAt: (to) => ({ once: async () => {
      calls.range++;
      const cls = p.split('/').pop();
      const node = PLANS[cls];
      if (!node || typeof node !== 'object') return { val: () => null };
      const kept = Object.fromEntries(Object.entries(node).filter(([k]) => k >= from && k <= to));
      return { val: () => (Object.keys(kept).length ? kept : null) };
    } }) }) })
  });
  const context = {
    console: { warn() {} },
    Date, Promise, Object, String, Array, Error, encodeURIComponent,
    todayYMD: (d) => d.toISOString().slice(0, 10),
    schoolRef: ref,
    window: { firebase: { auth: () => ({ currentUser: { getIdToken: async () => 'token' } }) } },
    fetch: async (url) => {
      calls.rest++;
      assert.match(url, /^https:\/\/db\.example\/lessonPlans\/\d{4}\.json\?shallow=true&auth=token$/);
      if (restFails) return { ok: false, status: 401 };
      return { ok: true, json: async () => Object.fromEntries(Object.keys(PLANS).map((k) => [k, true])) };
    }
  };
  vm.runInNewContext(HTML.slice(start, end) + LOAD_ONE_DAY + '\nthis.api = { readLessonPlansForDates, loadLessonPlansForDate, resetLessonPlanReadCache };', context);
  return { api: context.api, calls };
}

// The old code: whole year, then the same filters the gates apply.
function oldWindow(from, to) {
  const out = {};
  for (const [cls, dates] of Object.entries(PLANS)) {
    out[cls] = {};
    if (dates && typeof dates === 'object') for (const [k, v] of Object.entries(dates)) if (k >= from && k <= to) out[cls][k] = v;
  }
  return out;
}

test('same plans as the whole-year read, for one day and for a 14-day window', async () => {
  const { api } = makeWorld();
  for (const [from, to] of [['2026-11-10', '2026-11-10'], ['2026-10-28', '2026-11-11'], ['2026-01-01', '2026-03-31'], ['2026-12-01', '2026-12-31']]) {
    api.resetLessonPlanReadCache();
    assert.deepEqual(JSON.parse(JSON.stringify(await api.readLessonPlansForDates('2026', from, to))), oldWindow(from, to));
  }
});

test('loadLessonPlansForDate gives the same list as before', async () => {
  const { api } = makeWorld();
  const plans = await api.loadLessonPlansForDate('2026', '2026-11-10');
  assert.deepEqual(JSON.parse(JSON.stringify(plans)).map((p) => p._storedClass + ':' + p.teacherId).sort(), ['Baby Class:t2', 'Class 5:t1']);
});

test('one visit shares one read; a new click reads again', async () => {
  const { api, calls } = makeWorld();
  // The gates of one click ask for today, earlier days of the last two weeks, and the 14-day QA window.
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const year = day(0).slice(0, 4);
  await api.readLessonPlansForDates(year, day(1), day(1));
  await api.readLessonPlansForDates(year, day(9), day(9));
  await api.readLessonPlansForDates(year, day(14), day(0));
  await api.loadLessonPlansForDate(year, day(0));
  assert.equal(calls.rest, 1);
  api.resetLessonPlanReadCache();
  await api.readLessonPlansForDates(year, day(0), day(0));
  assert.equal(calls.rest, 2);
  assert.equal(calls.full, 0, 'the whole year is never downloaded');
});

test('if the fast read fails, the old full read is used (same answer)', async () => {
  const { api, calls } = makeWorld({ restFails: true });
  const data = await api.readLessonPlansForDates('2026', '2026-11-10', '2026-11-10');
  assert.equal(calls.full, 1);
  assert.deepEqual(oldWindow('2026-11-10', '2026-11-10')['Class 5'], { '2026-11-10': data['Class 5']['2026-11-10'] });
});

test('if both reads fail, the error still reaches the gate (check-in stays blocked)', async () => {
  const { api } = makeWorld({ restFails: true, fullFails: true });
  await assert.rejects(api.readLessonPlansForDates('2026', '2026-11-10', '2026-11-10'), /full read failed/);
  await assert.rejects(api.loadLessonPlansForDate('2026', '2026-11-10'), /full read failed/);
});
