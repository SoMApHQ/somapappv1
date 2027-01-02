// The Worker's copy of finance.html's functions must be word for word the same. If this fails: node tools/finance_engine.mjs, then
// prove the amounts again (every child identical) before publishing.
const test = require('node:test'); const assert = require('node:assert/strict'); const { execFileSync } = require('node:child_process'); const path = require('node:path');
test('the Worker uses finance.html\'s own functions, word for word', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'finance_engine.mjs'), '--check'], { encoding: 'utf8' });
  assert.match(out, /SAME AS finance\.html/);
});
