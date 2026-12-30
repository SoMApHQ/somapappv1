// Kazi pages (kazi/ child, kazi/t/ teacher): the one-line early request must match its CSP hash,
// pages talk only to the Worker (no Firebase), and no paper or answer file sits in the repo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..');

for (const page of ['kazi/index.html', 'kazi/t/index.html']) {
  test(`${page}: inline script allowed by its sha256, Worker only, noindex`, () => {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(inline.length, 1);
    const hash = crypto.createHash('sha256').update(inline[0]).digest('base64');
    assert.ok(html.includes(`'sha256-${hash}'`), 'CSP hash must match the inline script');
    assert.ok(/name="robots" content="noindex, nofollow"/.test(html));
    assert.equal(/firebase/i.test(html.replace(/No Firebase/g, '')), false);
  });
}

test('no paper, answer or picture file of Kazi in the repo', () => {
  const files = fs.readdirSync(path.join(ROOT, 'kazi'), { recursive: true }).map(String);
  assert.deepEqual(files.filter((f) => /\.(json|sql|jpg|jpeg|png)$/i.test(f) || /PRIVATE/i.test(f)), []);
  assert.ok(fs.existsSync(path.join(ROOT, 'kazi/font/OFL.txt')), 'Andika ships with its licence');
});
