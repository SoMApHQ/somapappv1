// "Badilisha namba ya mzazi": only the fields that hold the old number change; other numbers and notes stay.
const test = require('node:test');
const assert = require('node:assert');
const pc = require('../shared/phone_change.js');

test('every phone field with the old number changes, nothing else', () => {
  const rec = {
    parentPhone: '0712 000 111', primaryParentContact: '+255712000111', contact: '0712000111 / 0755000222',
    notes: 'call 0712000111', father: { phone: '255712000111', name: 'X' }, guardianPhone: '0755000222', feePerYear: 712000111,
  };
  const f = pc._phoneFields(rec, '255712000111', '0799000333');
  const byPath = Object.fromEntries(f.map((x) => [x.path, x.to]));
  assert.deepStrictEqual(Object.keys(byPath).sort(), ['contact', 'father/phone', 'parentPhone', 'primaryParentContact']);
  assert.strictEqual(byPath.contact, '0799000333 / 0755000222');
  assert.strictEqual(byPath.parentPhone, '0799000333');
});

test('a different number is never touched', () => {
  assert.strictEqual(pc._swapIn('0755000222', '255712000111', '0799000333'), null);
  assert.strictEqual(pc._norm('0712-000-111'), '255712000111');
  assert.strictEqual(pc._norm('12345'), null);
});
