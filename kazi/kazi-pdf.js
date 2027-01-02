/*
 * Kazi: the child's own homework paper as a real PDF (A4, navy and gold, same standard as shared/fomu_pdf.js).
 * Loaded only when the child taps "Download PDF". Built in the browser from what the Worker already sent:
 * the paper (questions only) and, after sending, the marked result (with the "learn" notes, and the
 * correct answers only when the school shows them).
 *
 *   await KaziPdf.ready(young);                       // jsPDF from cdnjs (+ Andika for Baby Class to Class 1)
 *   const doc = await KaziPdf.build({ paper, child, result, letterhead, schoolId, picUrl, school });
 *   doc.save(KaziPdf.fileName(child, paper, !result));
 *
 * result = null gives the empty question paper (no answers), to print before starting.
 * exam = { word, date, total, scale, scheme } prints a school CAT or exam: compact, small letterhead; scheme: true = the marking scheme.
 */
(function (root) {
  'use strict';
  var JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  var YOUNG = /^(Baby Class|Middle Class|Pre Unit Class|Class 1)$/;
  // Fonts and crests sit beside this file (kazi/), also when the teacher page (kazi/t/) loads it.
  var BASE = (document.currentScript && document.currentScript.src || '').replace(/[^/?#]*([?#].*)?$/, '');

  var NAVY = [10, 26, 63], NAVY2 = [21, 46, 99], GOLD = [196, 150, 48], GOLD2 = [232, 197, 110], GOLDL = [250, 240, 214];
  var CREAM = [251, 247, 238], LINE = [228, 216, 186], INK = [24, 31, 52], MUTED = [104, 110, 128];
  var GREENISH = [19, 121, 91], RED = [200, 30, 30], REDL = [253, 236, 234], BLUE = [29, 66, 145], BLUEL = [232, 238, 251], WHITE = [255, 255, 255];

  // Built-in PDF fonts are Latin-1: map what the papers use, drop the rest (never a broken glyph).
  function T(s) {
    return String(s == null ? '' : s)
      .replace(/[−–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/π/g, 'pi')
      .replace(/≈/g, '~').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/→/g, '->').replace(/✓/g, '').replace(/\u00a0/g, ' ')
      .replace(/[^\x20-\x7E\xA0-\xFF\n☐]/g, '');
  }

  // ---------------------------------------------------------------- loading (only when tapped)
  var libs = null, fonts = null;
  function script(src) {
    return new Promise(function (ok, bad) {
      if (root.jspdf) return ok();
      var s = document.createElement('script');
      s.src = src; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () { ok(); }; s.onerror = function () { bad(new Error('The PDF tool did not load. Check the internet and try again.')); };
      document.head.appendChild(s);
    });
  }
  function b64(buf) {
    var bytes = new Uint8Array(buf), out = '', step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    return btoa(out);
  }
  function ready(young) {
    libs = libs || script(JSPDF).catch(function (e) { libs = null; throw e; });
    if (!young) return libs;
    fonts = fonts || Promise.all(['font/andika-400-pdf.ttf', 'font/andika-700-pdf.ttf'].map(function (u) {
      return fetch(BASE + u).then(function (r) { if (!r.ok) throw new Error('font'); return r.arrayBuffer(); }).then(b64);
    })).catch(function () { fonts = null; return null; });
    return Promise.all([libs, fonts]);
  }

  // ---------------------------------------------------------------- pictures
  function loadImg(src) {
    return new Promise(function (ok) {
      var im = new Image();
      im.onload = function () { ok(im); }; im.onerror = function () { ok(null); };
      im.src = src;
    });
  }
  function toPng(im, maxPx, jpeg, cropX) {
    var W0 = im.naturalWidth || im.width || 300, h = im.naturalHeight || im.height || 200;
    var sx = Math.round(W0 * (cropX || 0)), w = W0 - 2 * sx;
    var k = Math.min(3, maxPx / Math.max(w, h)); if (k < 0.2) k = 0.2;
    var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, sx, 0, w, h, 0, 0, c.width, c.height);
    return { url: jpeg ? c.toDataURL('image/jpeg', 0.82) : c.toDataURL('image/png'), type: jpeg ? 'JPEG' : 'PNG', w: w, h: h };
  }
  /** A figure as { url, w, h } (PNG data URL), or null. SVG is drawn sharp at 3x; school pictures come from the Worker. */
  var picCache = {};
  function picture(v, picUrl) {
    if (!v) return Promise.resolve(null);
    return picCache[v] || (picCache[v] = picture1(v, picUrl));
  }
  function picture1(v, picUrl) {
    if (/^\s*<svg[\s>]/i.test(v)) {
      var svg = /xmlns=/.test(v) ? v : v.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      return loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)).then(function (im) { return im ? toPng(im, 1400) : null; });
    }
    if (/^pic:/.test(v) && picUrl) {
      return fetch(picUrl(v)).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
        if (!b) return null;
        var u = URL.createObjectURL(b);
        return loadImg(u).then(function (im) { URL.revokeObjectURL(u); return im ? toPng(im, 900, /jpe?g/i.test(b.type)) : null; });
      }).catch(function () { return null; });
    }
    return Promise.resolve(null);
  }

  // ---------------------------------------------------------------- answers as the child gave them
  function fractionText(v) {
    var m = String(v || '').match(/^\s*(?:(-?\d+)\s+)?(-?\d*)\s*\/\s*(\d*)\s*$/);
    if (!m) return String(v || '');
    return (m[1] ? m[1] + ' ' : '') + '{' + (m[2] || '?') + '/' + (m[3] || '?') + '}';
  }
  function givenText(input, v) {
    if (v == null || v === '' || (Array.isArray(v) && !v.some(function (x) { return String(x || '').trim(); }))) return '';
    if (input.type === 'choice') {
      var o = (input.options || []).filter(function (x) { return String(x.key) === String(v); })[0];
      return o ? o.key + (o.text ? '. ' + o.text : '') : String(v);
    }
    if (input.type === 'fraction') return fractionText(v);
    if (input.type === 'parts') {
      return (input.parts || []).map(function (p, i) {
        var g = givenText(p, Array.isArray(v) ? v[i] : '');
        return (p.label ? p.label.replace(/[:\s]+$/, '') + ': ' : '(' + String.fromCharCode(97 + i) + ') ') + (g || '-');
      }).join('\n');
    }
    return String(v) + (input.unit ? ' ' + input.unit : '');
  }

  /** The right answer in words, when the question has no marking guide of its own. */
  function keyText(i) {
    if (!i) return '';
    if (i.type === 'parts') return (i.parts || []).map(function (p, k) { return (p.label ? p.label.replace(/[:\s]+$/, '') + ': ' : '(' + String.fromCharCode(97 + k) + ') ') + keyText(p); }).join('   ');
    if (i.type === 'choice') return givenText(i, i.answer);
    if (Array.isArray(i.answer)) return i.answer.join(', ');
    if (i.answer != null && i.answer !== '') return String(i.answer) + (i.unit ? ' ' + i.unit : '');
    return (i.accept || []).slice(0, 2).join('  or  ');
  }

  // ---------------------------------------------------------------- the PDF
  function build(o) {
    var J = root.jspdf.jsPDF;
    var doc = new J({ unit: 'mm', format: 'a4', compress: true });
    var young = YOUNG.test(o.child.cls || '');
    var F = 'helvetica', FB = 'helvetica', HEAD = 'times';
    if (young && o.fonts) {
      doc.addFileToVFS('Andika-R.ttf', o.fonts[0]); doc.addFont('Andika-R.ttf', 'Andika', 'normal');
      doc.addFileToVFS('Andika-B.ttf', o.fonts[1]); doc.addFont('Andika-B.ttf', 'Andika', 'bold');
      F = FB = HEAD = 'Andika';
    }
    var PW = 210, PH = 297, M = 14, CW = PW - 2 * M, BOTTOM = PH - 16;
    var y = M;
    var paper = o.paper, r = o.result, blank = !r, ex = o.exam || null;
    var byN = {}; (r ? r.items : []).forEach(function (i) { byN[i.n] = i; });
    var BASE = young ? 12 : ex ? 10 : 10.5;

    function font(style, size, color) { doc.setFont(style === 'b' ? FB : F, style === 'b' ? 'bold' : (style === 'i' && F === 'helvetica' ? 'italic' : 'normal')); doc.setFontSize(size); doc.setTextColor.apply(doc, color || INK); }
    function fill(c) { doc.setFillColor.apply(doc, c); }
    function stroke(c) { doc.setDrawColor.apply(doc, c); }
    function lh(size) { return size * 0.3528 * 1.38; }

    // ------------------------------------------------ rich text: words, stacked fractions {a/b}, ☐ boxes, ___ lines
    function tokens(text) {
      var out = [];
      String(text == null ? '' : text).split(/(\{-?\d+\/\d+\}|☐|_{3,}|\n)/).forEach(function (part) {
        if (!part) return;
        var fr = part.match(/^\{(-?\d+)\/(\d+)\}$/);
        if (fr) out.push({ t: 'fr', a: fr[1], b: fr[2] });
        else if (part === '☐') out.push({ t: 'box' });
        else if (/^_{3,}$/.test(part)) out.push({ t: 'line' });
        else if (part === '\n') out.push({ t: 'br' });
        else T(part).split(/( +)/).forEach(function (w) { if (w) out.push({ t: 'w', s: w }); });
      });
      return out;
    }
    function width(tk, size) {
      if (tk.t === 'w') return doc.getTextWidth(tk.s);
      if (tk.t === 'fr') { doc.setFontSize(size * 0.78); var w = Math.max(doc.getTextWidth(tk.a), doc.getTextWidth(tk.b)) + 1.4; doc.setFontSize(size); return w; }
      if (tk.t === 'box') return size * 0.55;
      if (tk.t === 'line') return size * 1.5;
      return 0;
    }
    /** Lay out rich text into lines no wider than maxW. */
    function layout(text, size, maxW, style) {
      font(style, size);
      var lines = [], cur = { items: [], w: 0, fr: false };
      tokens(text).forEach(function (tk) {
        if (tk.t === 'br') { lines.push(cur); cur = { items: [], w: 0, fr: false }; return; }
        var w = width(tk, size);
        if (tk.t === 'w' && /^ +$/.test(tk.s) && !cur.items.length) return;
        if (cur.w + w > maxW && cur.items.length && !(tk.t === 'w' && /^ +$/.test(tk.s))) { lines.push(cur); cur = { items: [], w: 0, fr: false }; }
        if (tk.t === 'w' && /^ +$/.test(tk.s) && !cur.items.length) return;
        cur.items.push({ tk: tk, x: cur.w, w: w }); cur.w += w; if (tk.t === 'fr') cur.fr = true;
      });
      if (cur.items.length || !lines.length) lines.push(cur);
      var h = 0; lines.forEach(function (l) { l.h = lh(size) * (l.fr ? 1.75 : 1); h += l.h; });
      return { lines: lines, h: h, size: size, style: style };
    }
    function draw(L, x, top, color) {
      var yy = top;
      L.lines.forEach(function (l) {
        var base = yy + (l.fr ? l.h * 0.62 : l.h * 0.74);
        l.items.forEach(function (it) {
          var tk = it.tk, xx = x + it.x;
          font(L.style, L.size, color);
          if (tk.t === 'w') doc.text(tk.s, xx, base);
          else if (tk.t === 'fr') {
            var s2 = L.size * 0.78; doc.setFontSize(s2);
            var cx = xx + it.w / 2, d = s2 * 0.3528;
            doc.text(tk.a, cx, base - d * 0.55, { align: 'center' });
            doc.text(tk.b, cx, base + d * 0.75, { align: 'center' });
            stroke(color || INK); doc.setLineWidth(0.25); doc.line(xx + 0.3, base - d * 0.33, xx + it.w - 0.3, base - d * 0.33);
          } else if (tk.t === 'box') { stroke(GOLD); doc.setLineWidth(0.35); doc.setLineDashPattern([0.8, 0.6], 0); doc.rect(xx + 0.4, base - L.size * 0.32, it.w - 0.8, L.size * 0.4); doc.setLineDashPattern([], 0); }
          else if (tk.t === 'line') { stroke(INK); doc.setLineWidth(0.3); doc.line(xx + 0.5, base + 0.6, xx + it.w - 0.5, base + 0.6); }
        });
        yy += l.h;
      });
      return yy;
    }

    // ------------------------------------------------ marks: red tick and cross (drawn, so any font works)
    function tick(x, yy, s) { stroke(RED); doc.setLineWidth(0.7); doc.lines([[s * 0.35, s * 0.4], [s * 0.75, -s * 0.95]], x, yy, [1, 1], 'S'); }
    function cross(x, yy, s) { stroke(RED); doc.setLineWidth(0.7); doc.line(x, yy - s / 2, x + s * 0.8, yy + s * 0.3); doc.line(x + s * 0.8, yy - s / 2, x, yy + s * 0.3); }

    // ------------------------------------------------ pages
    var pageNo = 1;
    function newPage() {
      doc.addPage(); pageNo++; y = M;
      font('b', 8.5, MUTED);
      doc.text(T(o.child.name ? o.child.name + ' - ' : '') + T(o.child.cls + ' ' + paper.subject), M, y + 3);
      stroke(LINE); doc.setLineWidth(0.3); doc.line(M, y + 5, PW - M, y + 5);
      y += 9;
    }
    function need(h) { if (y + h > BOTTOM) newPage(); }

    // ------------------------------------------------ letterhead
    var lh0 = o.letterhead || {};
    if (o.crest) {
      var cw = ex ? 13 : 22, ch = Math.min(ex ? 15 : 26, cw * o.crest.h / o.crest.w);
      doc.addImage(o.crest.url, o.crest.type, M, y, cw, ch);
    }
    // small SoMAp mark (the system that made the paper)
    fill(NAVY); doc.roundedRect(PW - M - 17, y + 1, 17, 7, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor.apply(doc, GOLD2); doc.text('SoMAp', PW - M - 8.5, y + 5.9, { align: 'center' });
    font('b', ex ? 13 : 15.5, NAVY); doc.setFont(HEAD === 'Andika' ? 'Andika' : 'times', 'bold');
    doc.text(T(lh0.name || o.school || ''), PW / 2, y + (ex ? 5 : 7), { align: 'center' });
    font('n', 8.5, MUTED);
    var sub = [lh0.reg, lh0.box].filter(Boolean).join('  ·  ');
    if (sub) doc.text(T(sub).replace(/·/g, '·'), PW / 2, y + (ex ? 9.6 : 12.5), { align: 'center' });
    var ph = (lh0.phones || []).join('   ') + (lh0.email ? '   ' + lh0.email : '');
    if (ph.trim()) doc.text(T(ph), PW / 2, y + (ex ? 13.2 : 16.5), { align: 'center' });
    y += ex ? 16 : 24;
    fill(GOLD); doc.rect(M, y, CW, 0.9, 'F'); fill(NAVY); doc.rect(M, y + 1.4, CW, 0.35, 'F');
    y += 5;

    if (ex) {
      // one line of title, one line to fill in: the questions start high on the page
      font('b', 12, NAVY); doc.text(T(ex.word + (ex.scheme ? ' - MARKING SCHEME' : '') + ': ' + o.child.cls + ' ' + paper.subject).toUpperCase(), M, y + 3.5);
      font('n', 9.5, MUTED); doc.text(T(ex.date || ''), PW - M, y + 3.5, { align: 'right' }); y += 7;
      var outOf = ex.scale && ex.scale.to ? ex.scale.to : ex.total;
      if (!ex.scheme) { font('n', young ? 11.5 : 10.5, INK); doc.text('Name: ', M, y + 5); stroke(INK); doc.setLineWidth(0.3); doc.line(M + 14, y + 5.8, PW - M - 38, y + 5.8); stroke(GOLD); doc.roundedRect(PW - M - 34, y - 0.5, 34, 9, 1.5, 1.5, 'S'); font('b', 11, NAVY); doc.text('/ ' + outOf, PW - M - 3, y + 5.6, { align: 'right' }); y += 12; }
      else { font('n', 9.5, INK); doc.text('Total marks: ' + ex.total + (ex.scale && ex.scale.factor > 1 ? '  x ' + ex.scale.factor + ' = ' + outOf : ''), M, y + 3); y += 6; }
    } else {
    // title band
    fill(NAVY); doc.roundedRect(M, y, CW, 11, 2, 2, 'F');
    font('b', 12.5, WHITE);
    var title = (paper.practice || paper.kind === 'practice' ? String(paper.title || 'Practice').toUpperCase() : paper.kindWord ? String(paper.kindWord).toUpperCase() : /likizo|holiday/i.test(String(paper.kind || '') + ' ' + String(paper.id || '')) ? 'HOLIDAY HOMEWORK' : 'HOMEWORK') + '  -  ' + T(paper.subject).toUpperCase();
    doc.text(title, M + 5, y + 7.2);
    font('b', 9, GOLD2); doc.text(blank ? 'QUESTION PAPER' : 'MARKED PAPER', PW - M - 5, y + 7.2, { align: 'right' });
    y += 14;

    // child box
    fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, CW, 15, 2, 2, 'FD');
    var cols = [['Name', o.child.name || '______________________'], ['Class', o.child.cls], ['Subject', paper.subject], ['Date', o.date]];
    var colW = [CW * 0.33, CW * 0.16, CW * 0.23, CW * 0.28], cx0 = M + 4;
    cols.forEach(function (c, i) {
      font('n', 7.5, MUTED); doc.text(c[0].toUpperCase(), cx0, y + 5);
      font('b', young ? 11.5 : 10.5, INK); doc.text(T(c[1] || ''), cx0, y + 11, { maxWidth: colW[i] - 4 });
      cx0 += colW[i];
    });
    y += 19;
    }

    // score and the kind sentence
    if (r) {
      var sc = r.scale && r.scale.factor ? r.score + ' / ' + r.total + ' × ' + r.scale.factor + ' = ' + Math.round(r.score * r.scale.factor) + ' / ' + r.scale.to
        : r.score + ' / ' + r.total + '   (' + r.percent + '%)';
      var waitingAny = r.items.some(function (i) { return i.waiting; });
      var sentL = layout(r.sentence, BASE, CW - 70, 'n');
      var boxH = Math.max(20, sentL.h + 11 + (waitingAny ? 5 : 0));
      fill(GOLDL); stroke(GOLD2); doc.roundedRect(M, y, CW, boxH, 2.5, 2.5, 'FD');
      font('n', 7.5, MUTED); doc.text('SCORE', M + 5, y + 6);
      font('b', 17, RED); doc.setFont(young && o.fonts ? 'Andika' : 'helvetica', 'bold');
      doc.text(T(sc).replace(/×/g, '×'), M + 5, y + 14.5);
      font('b', 8, NAVY); doc.text(r.scale && r.scale.factor ? r.percent + '%' : '', M + 5, y + 19);
      draw(sentL, M + 66, y + 4, NAVY2);
      if (waitingAny) { font('i', 8.5, BLUE); doc.text('Some answers will be checked by the teacher; the score can go up.', M + 66, y + boxH - 3.5); }
      y += boxH + 4;
    } else if (!ex) {
      var ins = layout('Write your answers clearly. Then open the homework link on the phone and type the same answers there.', BASE - 0.5, CW - 8, 'n');
      fill(BLUEL); doc.roundedRect(M, y, CW, ins.h + 5, 2, 2, 'F'); draw(ins, M + 4, y + 2.5, NAVY2); y += ins.h + 8;
    }
    if (paper.parentNote) { var pn = layout((/^parents?\b/i.test(paper.parentNote) ? '' : 'For the parent: ') + paper.parentNote, BASE - 0.5, CW - 8, 'n'); need(pn.h + 6); fill(GOLDL); doc.roundedRect(M, y, CW, pn.h + 5, 2, 2, 'F'); draw(pn, M + 4, y + 2.5, INK); y += pn.h + 8; }
    if (paper.instructions) { var inl = layout(paper.instructions, BASE - 0.5, CW, 'i'); need(inl.h + 3); draw(inl, M, y, MUTED); y += inl.h + 3; }

    // ------------------------------------------------ questions
    var lastSection = '', lastPassage = '';
    var NUMW = 9, RIGHTW = 18, QX = M + NUMW, QW = CW - NUMW - RIGHTW;
    paper.questions.forEach(function (q) {
      var it = byN[q.n] || null;
      var given = r ? givenText(q.input, it ? it.given : (o.answers || {})[q.n]) : '';
      // a section heading never stays alone at the foot of a page: it goes with what follows it
      var heading = q.section && q.section !== lastSection ? q.section : null;
      if (heading) lastSection = heading;
      var drawHeading = function (after) {
        if (!heading) return;
        need(9.5 + after);
        y += 1.5; font('b', 9.5, GOLD); doc.text(T(heading).toUpperCase(), M, y + 4); stroke(GOLD2); doc.setLineWidth(0.3); doc.line(M, y + 5.6, PW - M, y + 5.6); y += 8;
        heading = null;
      };
      if (q.passage && q.passage !== lastPassage) {
        lastPassage = q.passage;
        var pl = layout(q.passage, BASE - 0.5, CW - 8, 'n'); drawHeading(Math.min(pl.h + 6, 60)); need(Math.min(pl.h + 6, 60));
        fill(CREAM); stroke(LINE); doc.roundedRect(M, y, CW, pl.h + 5, 2, 2, 'FD'); draw(pl, M + 4, y + 2.5, INK); y += pl.h + 8;
      }
      var ql = layout(q.text, BASE, QW, 'b');
      var fig = q.__pic || null;
      var figW = 0, figH = 0;
      if (fig) { figW = Math.min(QW * (young ? 0.75 : 0.6), fig.w * 0.3); figH = figW * fig.h / fig.w; if (figH > 55) { figH = 55; figW = figH * fig.w / fig.h; } }
      var ansL = null;
      if (!blank && q.input.type !== 'choice') ansL = layout('Answer: ' + (given || '(no answer)'), BASE, QW - 4, 'n');
      if (ex && ex.scheme) ansL = layout('Answer: ' + (q.scheme || keyText(q.input) || '-'), BASE, QW - 4, 'b');
      var learnL = it && it.learn ? layout('Learn: ' + it.learn, BASE - 1, QW - 8, 'i') : null;
      var corrL = it && it.answer && !it.correct ? layout('Correct answer: ' + it.answer, BASE - 1, QW - 8, 'b') : null;
      // option groups: a choice question has one; a question with parts shows its choices too
      // (once, under "Choices", when every part has the same choices, as in a matching question)
      var sig = function (os) { return JSON.stringify((os || []).map(function (x) { return [x.key, x.text || '', x.picture || '']; })); };
      var groups = [];
      if (q.input.type === 'choice') groups.push({ label: null, opts: q.input.options || [], chosen: blank || !it ? null : it.given });
      else if (q.input.type === 'parts') {
        var cps = (q.input.parts || []).filter(function (p) { return p.type === 'choice'; });
        var shared = cps.length > 1 && cps.length === q.input.parts.length && cps.every(function (p) { return sig(p.options) === sig(cps[0].options); });
        if (shared) groups.push({ label: 'Choices:', opts: cps[0].options || [], chosen: null });
        else (q.input.parts || []).forEach(function (p, pi) {
          if (p.type === 'choice') groups.push({ label: p.label || '(' + String.fromCharCode(97 + pi) + ')', opts: p.options || [], chosen: blank || !it || !Array.isArray(it.given) ? null : it.given[pi] });
        });
      }
      groups.forEach(function (g) {
        g.pics = g.opts.some(function (x) { return x.__pic; });
        g.rows = []; g.h = 0;
        if (g.label) { g.labelL = layout(g.label, BASE - 1, QW - 4, 'b'); g.h += g.labelL.h + 0.5; }
        if (g.pics) { g.h += young ? 44 : 38; return; }
        var colsN = g.opts.every(function (x) { return T(x.text || '').length <= 18; }) ? Math.min(4, g.opts.length) : 1;
        for (var i = 0; i < g.opts.length; i += colsN) {
          var row = g.opts.slice(i, i + colsN).map(function (x) { return layout(x.key + '.  ' + (x.text || ''), BASE - 0.5, QW / colsN - 9, 'n'); });
          var rh = Math.max.apply(null, row.map(function (l) { return l.h; })) + 1.5;
          g.rows.push({ cols: colsN, items: g.opts.slice(i, i + colsN), L: row, h: rh }); g.h += rh;
        }
      });
      var blankLines = blank && !(ex && ex.scheme) && q.input.type !== 'choice' ? (q.input.type === 'parts' ? (q.input.parts || []).length : (q.needsWorking || q.marks > 1 ? 2 : 1)) : 0;
      var h = ql.h + (fig ? figH + 3 : 0) + groups.reduce(function (a, g) { return a + g.h; }, 0) + (ansL ? ansL.h + 1.5 : 0) + blankLines * 8 +
        (learnL ? learnL.h + 4 : 0) + (corrL ? corrL.h + 1 : 0) + 4;
      drawHeading(Math.min(h, BOTTOM - M - 20));
      need(Math.min(h, BOTTOM - M - 10));
      var top = y;
      // number
      font('b', BASE, NAVY); doc.text(q.n + '.', M, y + lh(BASE) * 0.74);
      y = draw(ql, QX, y, INK);
      if (fig) { y += 1.5; need(figH + 2); doc.addImage(fig.url, fig.type, QX + 2, y, figW, figH, undefined, 'FAST'); y += figH + 1.5; }
      // options, with letters (and pictures); the child's choice ringed in red
      groups.forEach(function (g) {
        if (g.labelL) { need(g.labelL.h + 4); y = draw(g.labelL, QX + 2, y + 0.5, NAVY); }
        if (g.pics) {
          var opts = g.opts, n = opts.length, w = Math.min(young ? 34 : 28, (QW - 4) / n - 3);
          var size = function (x) { if (!x.__pic) return [w, 0]; var r0 = x.__pic.h / x.__pic.w; return r0 > 1 ? [w / r0, w] : [w, w * r0]; };
          var ph = Math.max.apply(null, opts.map(function (x) { return size(x)[1]; }));
          need(ph + 10);
          opts.forEach(function (x, kk) {
            var xx = QX + 2 + kk * (w + 4);
            var chosen = g.chosen != null && String(g.chosen) === String(x.key);
            var sz = size(x);
            if (x.__pic) doc.addImage(x.__pic.url, x.__pic.type, xx + (w - sz[0]) / 2, y + 1.5 + (ph - sz[1]) / 2, sz[0], sz[1], undefined, 'FAST');
            stroke(chosen ? RED : LINE); doc.setLineWidth(chosen ? 0.6 : 0.25); doc.roundedRect(xx - 1, y, w + 2, ph + 8.5, 1.5, 1.5, 'S');
            font('b', BASE - 1, chosen ? RED : NAVY); doc.text(T(x.key + (x.text ? '. ' + x.text : '')), xx + w / 2, y + ph + 6.5, { align: 'center', maxWidth: w });
          });
          y += ph + 10.5; return;
        }
        g.rows.forEach(function (rr) {
          need(rr.h);
          rr.items.forEach(function (x, kk) {
            var xx = QX + 2 + kk * (QW / rr.cols);
            var chosen = g.chosen != null && String(g.chosen) === String(x.key);
            stroke(chosen ? RED : MUTED); doc.setLineWidth(chosen ? 0.55 : 0.25);
            doc.circle(xx + 1.6, y + lh(BASE - 0.5) * 0.55, 1.9, 'S');
            draw(rr.L[kk], xx + 5, y, chosen ? RED : INK);
          });
          y += rr.h;
        });
      });
      if (!blank && q.input.type === 'choice' && !given) { font('i', BASE - 1, RED); doc.text('No answer chosen.', QX + 2, y + 3.5); y += 5; }
      if (ansL) { y += 0.5; y = draw(ansL, QX + 2, y, ex ? GREENISH : RED) + 1; }
      for (var b = 0; b < blankLines; b++) {
        var label = q.input.type === 'parts' && q.input.parts[b] && q.input.parts[b].label ? T(q.input.parts[b].label) + ' ' : (b === 0 ? 'Answer: ' : '');
        font('n', BASE - 0.5, MUTED); doc.text(label, QX + 2, y + 6);
        stroke(LINE); doc.setLineWidth(0.3); doc.line(QX + 3 + doc.getTextWidth(label), y + 6.6, QX + QW, y + 6.6);
        if (q.input.unit && b === 0) { doc.text(T(q.input.unit), QX + QW + 1, y + 6); }
        y += 8;
      }
      // marks and the red tick / cross at the right
      if (it) {
        var mx = PW - M - RIGHTW + 3, my = top + 4;
        if (it.waiting) { font('b', 7.5, BLUE); doc.text('Teacher', mx + 7, my - 0.5, { align: 'center' }); doc.text('will check', mx + 7, my + 3, { align: 'center' }); }
        else {
          if (it.correct) tick(mx, my, 5); else cross(mx + 0.5, my, 4.5);
          font('b', 10, RED); doc.text(it.got + '/' + it.marks, PW - M, my + 1, { align: 'right' });
        }
      } else if (blank) { font('n', 8, MUTED); doc.text('(' + q.marks + (q.marks === 1 ? ' mark)' : ' marks)'), PW - M, top + 4, { align: 'right' }); }
      // learn and correct answer
      if (learnL || corrL) {
        var bh = (learnL ? learnL.h : 0) + (corrL ? corrL.h + 1 : 0) + 3;
        need(bh + 1);
        fill(REDL); doc.roundedRect(QX + 2, y + 0.5, QW - 2, bh, 1.5, 1.5, 'F');
        fill(RED); doc.rect(QX + 2, y + 0.5, 0.9, bh, 'F');
        var yy = y + 2;
        if (learnL) yy = draw(learnL, QX + 5, yy, [120, 30, 30]);
        if (corrL) yy = draw(corrL, QX + 5, yy + 1, GREENISH);
        y += bh + 1.5;
      }
      y += 2.5;
      stroke([240, 234, 220]); doc.setLineWidth(0.2); doc.line(M, y - 1.2, PW - M, y - 1.2);
    });

    // ------------------------------------------------ notebook and what to practise
    if (paper.notebook && paper.notebook.length) {
      need(14); y += 2; font('b', 10, NAVY); doc.text('DO IN THE EXERCISE BOOK', M, y + 4); y += 7;
      paper.notebook.forEach(function (x) { var nl = layout(x.text, BASE - 0.5, CW, 'n'); need(nl.h + 2); y = draw(nl, M, y, INK) + 2; });
    }
    if (r) {
      var pr = r.practise && r.practise.length ? 'Practise more: ' + r.practise.join(', ') + '.' : 'Keep practising a little every day.';
      var prL = layout(pr, BASE, CW - 10, 'b');
      need(prL.h + 10); y += 2;
      fill(NAVY); doc.roundedRect(M, y, CW, prL.h + 7, 2.5, 2.5, 'F');
      draw(prL, M + 5, y + 3.5, WHITE); y += prL.h + 10;
    }

    // ------------------------------------------------ footer on every page
    var n = doc.getNumberOfPages();
    for (var pg = 1; pg <= n; pg++) {
      doc.setPage(pg);
      stroke(GOLD2); doc.setLineWidth(0.3); doc.line(M, PH - 11, PW - M, PH - 11);
      font('n', 7.5, MUTED);
      doc.text(T((lh0.name || o.school || '') + '  -  ' + paper.subject + ', ' + o.child.cls), M, PH - 7);
      doc.text('SoMAp  ·  Page ' + pg + ' of ' + n, PW - M, PH - 7, { align: 'right' });
    }
    return doc;
  }

  /** Pictures for the paper (figures and option pictures), the crest and the SoMAp logo, then the PDF. */
  function make(o) {
    var young = YOUNG.test(o.child.cls || '');
    var paper = JSON.parse(JSON.stringify(o.paper));
    var jobs = [];
    paper.questions.forEach(function (q) {
      if (q.figure) jobs.push(picture(q.figure, o.picUrl).then(function (p) { q.__pic = p; }));
      [q.input || {}].concat((q.input && q.input.parts) || []).forEach(function (inp) {
        (inp.options || []).forEach(function (x) { if (x.picture) jobs.push(picture(x.picture, o.picUrl).then(function (p) { x.__pic = p; })); });
      });
    });
    var crest = loadImg(BASE + 'crest/' + encodeURIComponent(o.schoolId || '') + '.jpg').then(function (im) { return im ? toPng(im, 360, true, 0.03) : null; });
    var logo = Promise.resolve(null);
    return Promise.all([ready(young), crest, logo, Promise.all(jobs)]).then(function (res) {
      var f = young && Array.isArray(res[0]) ? res[0][1] : null;
      return build(Object.assign({}, o, { paper: paper, crest: res[1], logo: res[2], fonts: f }));
    });
  }

  function fileName(child, paper, blank) {
    var first = String(child.name || '').trim().split(/\s+/)[0] || '';
    var n = child.cls + ' ' + paper.subject + (paper.practice ? ' ' + String(paper.title || 'practice').toLowerCase() : '') + (blank ? ' - question paper' : (first ? ' - ' + first : ''));
    return n.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() + '.pdf';
  }

  root.KaziPdf = { ready: ready, make: make, fileName: fileName, givenText: givenText };
})(typeof window !== 'undefined' ? window : this);
