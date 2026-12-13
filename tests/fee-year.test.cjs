// Fee-year rule: from the school's switch day (default 1 December) new school-fee payments belong to the next year.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../shared/statement_core.js');
const at = (s) => Date.parse(s + '+03:00');

test('default switch is 1 December, Tanzania time', () => {
  assert.strictEqual(C.feeYearFor(at('2026-11-30T23:59:00')), 2026);
  assert.strictEqual(C.feeYearFor(at('2026-12-01T00:00:00')), 2027);
  assert.strictEqual(C.feeYearFor(at('2027-01-05T09:00:00')), 2027);
  assert.strictEqual(C.feeYearFor(at('2027-12-02T09:00:00')), 2028, 'every year, no hardcoded year');
});

test('per-school switch day (object or "MM-DD"); bad settings fall back to 1 December', () => {
  assert.strictEqual(C.feeYearFor(at('2026-12-05T10:00:00'), { month: 12, day: 20 }), 2026);
  assert.strictEqual(C.feeYearFor(at('2026-11-16T10:00:00'), '11-15'), 2027);
  assert.deepStrictEqual(C.parseSwitch({ month: 13, day: 1 }), { month: 12, day: 1 });
  assert.deepStrictEqual(C.parseSwitch(null), { month: 12, day: 1 });
});

test('statement year follows the same switch when the next year exists in Finance', () => {
  assert.strictEqual(C.statementYear(at('2026-12-13T10:00:00'), true), 2027);
  assert.strictEqual(C.statementYear(at('2026-12-13T10:00:00'), false), 2026);
  assert.strictEqual(C.statementYear(at('2026-12-13T10:00:00'), true, '12-20'), 2026);
});
