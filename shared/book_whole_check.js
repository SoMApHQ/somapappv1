/* Is a book file whole? Used by Bookshtml/upload.html before a book is saved.
 * SomapBookCheck.check(file) -> { ok, pages, kind, why, warn }
 *   PDF : must start with %PDF-, end with %%EOF after a startxref, and open to its LAST page (pdf.js, loaded only
 *         when a PDF is chosen). Pages = the PDF's own page count.
 *   Word: the zip must open (a cut .docx loses the index at its end), word/document.xml must be whole XML that ends
 *         with </w:document>. Pages = Word's saved count (docProps/app.xml). When Word's own page marks inside the
 *         text cover far fewer pages than that count, it is a warning, not a refusal (some programs do not write them).
 * Nothing is sent anywhere. Pure helpers (pdfBytesWhole, docxXmlWhole, renderedPages) are exported for tests.
 */
(function (global) {
  'use strict';
  var PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  function latin(bytes, from, to) { var s = ''; for (var i = from; i < to; i++) s += String.fromCharCode(bytes[i]); return s; }

  /** Start and end of the bytes: a PDF cut in the middle has no %%EOF (and no startxref) at its end. */
  function pdfBytesWhole(bytes) {
    var n = bytes.length;
    if (n < 64 || latin(bytes, 0, 5) !== '%PDF-') return { ok: false, why: 'not-pdf' };
    var tail = latin(bytes, Math.max(0, n - 2048), n);
    if (tail.indexOf('%%EOF') < 0 || tail.indexOf('startxref') < 0) return { ok: false, why: 'cut' };
    return { ok: true };
  }
  /** Rough page count without pdf.js: page objects (not the /Pages tree). */
  function pdfPagesGuess(bytes) {
    var s = latin(bytes, 0, bytes.length);
    var m = s.match(/\/Type\s*\/Page(?![a-z])/g);
    return m ? m.length : 0;
  }
  function renderedPages(xml) {
    var marks = (xml.match(/<w:lastRenderedPageBreak\s*\/>/g) || []).length;
    var hard = (xml.match(/<w:br\b[^>]*w:type="page"/g) || []).length + (xml.match(/<w:pageBreakBefore\s*\/>/g) || []).length;
    return { marks: marks, hard: hard };
  }
  /** document.xml must be whole: well formed (when a parser is given) and ending with </w:document>. */
  function docxXmlWhole(xml, parse) {
    var t = String(xml || '').replace(/\s+$/, '');
    if (!t) return { ok: false, why: 'no-text' };
    if (!/<\/w:document>$/.test(t)) return { ok: false, why: 'cut' };
    if (parse) { var bad = parse(t); if (bad) return { ok: false, why: 'broken' }; }
    return { ok: true };
  }
  function appPages(appXml) { var m = /<Pages>(\d+)<\/Pages>/.exec(String(appXml || '')); return m ? Number(m[1]) : 0; }

  var pdfjsPromise = null;
  function loadPdfJs() {
    if (global.pdfjsLib) return Promise.resolve(global.pdfjsLib);
    if (!pdfjsPromise) pdfjsPromise = new Promise(function (ok, no) {
      var s = document.createElement('script'); s.src = PDFJS; s.async = true;
      s.onload = function () { if (global.pdfjsLib) { global.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; ok(global.pdfjsLib); } else no(new Error('pdf.js')); };
      s.onerror = function () { pdfjsPromise = null; no(new Error('pdf.js')); };
      document.head.appendChild(s);
    });
    return pdfjsPromise;
  }
  function timeout(p, ms) { return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); }

  var WHY = {
    'not-pdf': 'This is not a real PDF file. Save it again as PDF, then choose it again.',
    cut: 'This file is cut off: its end is missing. Open the book on the computer where it was made, save it again, and upload the whole file.',
    broken: 'This file is damaged and cannot be opened to its last page. Save it again and upload the whole file.',
    'no-text': 'This Word file has no book inside it. Choose the real book file.',
    zip: 'This Word file is cut off or damaged: it does not open. Save it again in Word as .docx and upload the whole file.',
  };

  function checkPdf(buf) {
    var bytes = new Uint8Array(buf);
    var head = pdfBytesWhole(bytes);
    if (!head.ok) return Promise.resolve({ ok: false, kind: 'pdf', why: WHY[head.why] });
    return timeout(loadPdfJs(), 20000).then(function (lib) {
      return timeout(lib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise, 60000).then(function (doc) {
        var n = doc.numPages;
        if (!n) return { ok: false, kind: 'pdf', why: WHY.broken };
        return doc.getPage(n).then(function (pg) { return pg.getOperatorList(); }).then(function () {
          try { doc.destroy(); } catch (_) {}
          return { ok: true, kind: 'pdf', pages: n };
        });
      }, function () { return { ok: false, kind: 'pdf', why: WHY.broken }; });
    }, function () {
      // pdf.js could not load (no network): the start and end are whole; count pages the simple way.
      var g = pdfPagesGuess(bytes);
      return { ok: true, kind: 'pdf', pages: g || null, warn: 'Pages counted without opening every page (slow network).' };
    });
  }

  function checkDocx(buf) {
    if (!global.JSZip) return Promise.resolve({ ok: true, kind: 'docx', pages: null, warn: 'Word check could not load; the file was not checked.' });
    return global.JSZip.loadAsync(buf).then(function (zip) {
      var doc = zip.file('word/document.xml');
      if (!doc) return { ok: false, kind: 'docx', why: WHY['no-text'] };
      var app = zip.file('docProps/app.xml');
      return Promise.all([doc.async('string'), app ? app.async('string') : '']).then(function (r) {
        var parse = global.DOMParser ? function (x) { var d = new DOMParser().parseFromString(x, 'application/xml'); return d.getElementsByTagName('parsererror').length > 0; } : null;
        var w = docxXmlWhole(r[0], parse);
        if (!w.ok) return { ok: false, kind: 'docx', why: WHY[w.why] };
        var saved = appPages(r[1]);
        var rp = renderedPages(r[0]);
        var inside = rp.marks ? rp.marks + 1 : 0;
        var out = { ok: true, kind: 'docx', pages: saved || (inside || null) };
        if (saved >= 6 && inside && inside < saved * 0.6) out.warn = 'Word says ' + saved + ' pages, but only about ' + inside + ' pages of text are inside. Check that the whole book is in this file.';
        return out;
      });
    }, function () { return { ok: false, kind: 'docx', why: WHY.zip }; });
  }

  function check(file) {
    if (!file) return Promise.resolve({ ok: false, why: 'No file.' });
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    return file.arrayBuffer().then(function (buf) { return isPdf ? checkPdf(buf) : checkDocx(buf); })
      .catch(function () { return { ok: false, why: 'The file could not be read. Choose it again.' }; });
  }

  var api = { check: check, pdfBytesWhole: pdfBytesWhole, pdfPagesGuess: pdfPagesGuess, docxXmlWhole: docxXmlWhole, renderedPages: renderedPages, appPages: appPages, WHY: WHY };
  global.SomapBookCheck = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
