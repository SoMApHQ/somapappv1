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
  // Only the school crests for the PDF letterhead (public school art, one per school id) may be pictures here.
  const crest = (f) => /^crest[\\/][a-z0-9-]+\.jpg$/.test(f);
  assert.deepEqual(files.filter((f) => !crest(f) && (/\.(json|sql|jpg|jpeg|png)$/i.test(f) || /PRIVATE/i.test(f))), []);
  assert.ok(files.filter(crest).every((f) => fs.statSync(path.join(ROOT, 'kazi', f)).size < 40000), 'a crest is small');
  assert.ok(fs.existsSync(path.join(ROOT, 'kazi/font/OFL.txt')), 'Andika ships with its licence');
});

test('the PDF tool loads only when tapped, and the page allows it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'kazi/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'kazi/kazi.js'), 'utf8');
  assert.equal(/<script[^>]+kazi-pdf\.js/.test(html), false, 'not in the first screen');
  assert.ok(/s\.src = 'kazi-pdf\.js/.test(js));
  assert.ok(/script-src[^;]*https:\/\/cdnjs\.cloudflare\.com/.test(html));
  assert.ok(fs.existsSync(path.join(ROOT, 'kazi/font/andika-400-pdf.ttf')) && fs.existsSync(path.join(ROOT, 'kazi/font/andika-700-pdf.ttf')));
});
