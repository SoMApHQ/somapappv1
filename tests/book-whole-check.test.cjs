// A book file must be whole before upload.html accepts it (shared/book_whole_check.js).
const test = require('node:test');
const assert = require('node:assert');
const C = require('../shared/book_whole_check.js');

function tinyPdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', '<< /Type /Page /Parent 2 0 R >>', '<< /Type /Page /Parent 2 0 R >>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const x = out.length;
  out += 'xref\n0 5\n0000000000 65535 f \n' + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + x + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}

test('a whole PDF passes; a PDF cut anywhere before its end is refused', () => {
  const pdf = tinyPdf();
  assert.deepStrictEqual(C.pdfBytesWhole(pdf), { ok: true });
  assert.strictEqual(C.pdfPagesGuess(pdf), 2);
  for (const part of [0.3, 0.6, 0.95]) assert.deepStrictEqual(C.pdfBytesWhole(pdf.subarray(0, Math.floor(pdf.length * part))), { ok: false, why: 'cut' });
  assert.strictEqual(C.pdfBytesWhole(Buffer.from('hello world, this is not a pdf at all, just some text that is long enough')).why, 'not-pdf');
});

test('Word: the text must end with </w:document>; pages from Word and from its page marks', () => {
  const xml = '<w:document><w:body><w:p><w:r><w:t>a</w:t><w:lastRenderedPageBreak/></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p></w:body></w:document>\n';
  assert.deepStrictEqual(C.docxXmlWhole(xml), { ok: true });
  assert.strictEqual(C.docxXmlWhole(xml.slice(0, 60)).why, 'cut');
  assert.strictEqual(C.docxXmlWhole('').why, 'no-text');
  assert.strictEqual(C.docxXmlWhole(xml, () => true).why, 'broken');
  assert.deepStrictEqual(C.renderedPages(xml), { marks: 1, hard: 1 });
  assert.strictEqual(C.appPages('<Properties><Pages>68</Pages></Properties>'), 68);
  assert.strictEqual(C.appPages(''), 0);
});

test('every refusal has a plain message', () => {
  for (const k of ['not-pdf', 'cut', 'broken', 'no-text', 'zip']) assert.ok(C.WHY[k] && C.WHY[k].length > 20, k);
});
