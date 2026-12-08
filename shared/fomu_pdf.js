/*
 * SoMAp "Fomu ya Kujiunga" PDF (A4, navy and gold). Built in the browser from the form the Worker returns,
 * so the parent's copy and the office copy are always the same. Used by fj/ (parent) and the office pages.
 *
 *   await SomapFomuPdf.ensureLibs();                       // jsPDF + QR, from cdnjs, only when needed
 *   const doc = SomapFomuPdf.build(form, { crest, child, parent, draft });
 *   doc.save(SomapFomuPdf.fileName(form));
 *
 * form = the view from GET /fj or /fj/office/form. crest = { url, w, h }; child/parent = image data URLs.
 * Needs SomapFomuCore (shared/fomu_core.js).
 */
(function (root) {
  'use strict';
  const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  const QR = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  const NAVY = [10, 26, 63]; const NAVY2 = [19, 48, 107]; const GOLD = [201, 154, 46]; const GOLD2 = [233, 196, 106];
  const CREAM = [248, 244, 234]; const INK = [24, 33, 58]; const MUTED = [93, 102, 128]; const GREEN = [19, 121, 91]; const LINE = [222, 214, 196];
  const T = (s) => String(s === null || s === undefined ? '' : s).replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');

  function load(src, ready) {
    return new Promise((resolve, reject) => {
      if (ready()) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = () => resolve(); s.onerror = () => reject(new Error('Imeshindwa kupakia ' + src.split('/').pop()));
      document.head.appendChild(s);
    });
  }
  function ensureLibs() {
    return Promise.all([load(JSPDF, () => Boolean(root.jspdf)), load(QR, () => typeof root.qrcode === 'function').catch(() => null)]);
  }
  function fileName(f) {
    const n = `${f.data?.child?.first || ''}_${f.data?.child?.last || ''}`;
    return `Fomu_${f.formNo || 'rasimu'}_${n}.pdf`.replace(/[^A-Za-z0-9_.-]+/g, '_');
  }
  function imgType(url) { return /^data:image\/png/.test(url) ? 'PNG' : 'JPEG'; }

  function build(f, assets = {}) {
    const C = root.SomapFomuCore;
    const doc = new root.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W = 210; const H = 297; const M = 12; const IW = W - 2 * M;
    const s = f.school || {};
    const d = f.data || {};
    const c = d.child || {}; const h = d.health || {}; const p = d.parent || {}; const p2 = d.parent2 || {}; const ch = d.choices || {};
    const fill = (col) => doc.setFillColor(col[0], col[1], col[2]);
    const stroke = (col) => doc.setDrawColor(col[0], col[1], col[2]);
    const color = (col) => doc.setTextColor(col[0], col[1], col[2]);
    const font = (w, size) => { doc.setFont('helvetica', w); doc.setFontSize(size); };
    const approved = f.status === 'approved' || f.status === 'joined';
    let y = 0;

    function header() {
      fill(NAVY); doc.rect(0, 0, W, 40, 'F');
      fill(GOLD); doc.rect(0, 40, W, 1.4, 'F');
      if (assets.crest && assets.crest.url) {
        const r = assets.crest.w && assets.crest.h ? assets.crest.w / assets.crest.h : 1;
        const hh = 24; const ww = Math.min(30, hh * r);
        fill([255, 255, 255]); doc.roundedRect(M - 1, 7, ww + 2, hh + 2, 2, 2, 'F');
        try { doc.addImage(assets.crest.url, imgType(assets.crest.url), M, 8, ww, hh); } catch (_) { /* crest optional */ }
      }
      color([255, 255, 255]); font('bold', 13); doc.text(T(s.name || 'SOCRATES PRE AND PRIMARY SCHOOL'), M + 34, 13);
      font('normal', 8); color(GOLD2); doc.text(T(s.reg || ''), M + 34, 18);
      color([225, 230, 245]);
      doc.text(T(s.box || ''), M + 34, 22.5);
      doc.text(T(`Simu: ${(s.phones || []).join(' / ')}`), M + 34, 26.5);
      doc.text(T(s.email || ''), M + 34, 30.5);
      font('bold', 10.5); color([255, 255, 255]); doc.text(T(`FOMU YA KUJIUNGA NA SHULE - ${f.year}`), M + 34, 37);
      // Form number + QR (right)
      const qx = W - M - 24;
      // The parent's link has the key; the office view passes it too. No key, no QR.
      const key = f.key || assets.key || '';
      if (typeof root.qrcode === 'function' && key) {
        try {
          const q = root.qrcode(0, 'M'); q.addData('https://' + C.linkFor(key)); q.make();
          const n = q.getModuleCount(); const cell = 22 / n;
          fill([255, 255, 255]); doc.rect(qx - 1, 7, 24, 24, 'F'); fill(NAVY);
          for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) doc.rect(qx + k * cell, 8 + r * cell, cell + 0.02, cell + 0.02, 'F');
        } catch (_) { /* QR optional */ }
      }
      font('bold', 11); color(GOLD2);
      doc.text(T(f.formNo || 'RASIMU'), W - M, 37, { align: 'right' });
      y = 46;
    }
    function ribbon() {
      fill(CREAM); stroke(GOLD); doc.setLineWidth(0.5); doc.roundedRect(M, y, IW, 14, 2, 2, 'FD');
      color(NAVY); font('bold', 13);
      doc.text(T(`DARASA: ${C.classLong(f.cls)}`), M + 4, y + 9);
      doc.text(T(`MWAKA: ${f.year}`), M + 100, y + 9);
      const stamp = approved ? 'IMETHIBITISHWA' : 'RASIMU - HAIJATHIBITISHWA';
      font('bold', 8.5); const sw = doc.getTextWidth(stamp) + 6;
      fill(approved ? GREEN : MUTED); doc.roundedRect(W - M - sw - 3, y + 3.5, sw, 7, 1.5, 1.5, 'F');
      color([255, 255, 255]); doc.text(stamp, W - M - 3 - sw / 2, y + 8.3, { align: 'center' });
      y += 19;
    }
    function ensure(space) { if (y + space > H - 16) { footer(); doc.addPage(); y = 14; } }
    function box(title, height, draw) {
      ensure(height + 8);
      fill(NAVY2); doc.roundedRect(M, y, IW, 7, 1.5, 1.5, 'F'); doc.rect(M, y + 4, IW, 3, 'F');
      color([255, 255, 255]); font('bold', 9.5); doc.text(T(title.toUpperCase()), M + 3, y + 5);
      stroke(LINE); doc.setLineWidth(0.3); fill([255, 255, 255]); doc.rect(M, y + 7, IW, height, 'FD');
      const top = y + 7; y = top + height + 5;
      draw(top);
    }
    function field(x, yy, label, value, width) {
      font('normal', 7); color(MUTED); doc.text(T(label), x, yy);
      font('bold', 10); color(INK);
      const lines = doc.splitTextToSize(T(value || '-'), width || 60);
      doc.text(lines.slice(0, 2), x, yy + 4.5);
    }
    function photo(url, x, yy, w, hgt, label) {
      stroke(GOLD); doc.setLineWidth(0.4); doc.rect(x, yy, w, hgt);
      if (url) { try { doc.addImage(url, imgType(url), x + 0.5, yy + 0.5, w - 1, hgt - 1); return; } catch (_) { /* fall through */ } }
      font('normal', 7); color(MUTED); doc.text(T(label), x + w / 2, yy + hgt / 2, { align: 'center' });
    }
    function footer() {
      const n = doc.getNumberOfPages();
      fill(NAVY); doc.rect(0, H - 10, W, 10, 'F');
      color([225, 230, 245]); font('normal', 7.5);
      doc.text(T(`${s.name || ''} - Fomu ya Kujiunga ${f.year}`), M, H - 4);
      doc.text(T(`Ukurasa ${n}  |  Imetolewa na SoMAp`), W - M, H - 4, { align: 'right' });
    }

    header();
    ribbon();
    const age = C.ageOn(c.dob, f.year);
    box('1. Taarifa za mtoto', 46, (top) => {
      const col = 47;
      field(M + 3, top + 6, 'Jina la kwanza', c.first, 44);
      field(M + 3 + col, top + 6, 'Jina la kati', c.middle, 44);
      field(M + 3 + col * 2, top + 6, 'Jina la mwisho', c.last, 44);
      field(M + 3, top + 18, 'Jinsia', c.gender === 'M' ? 'Mvulana' : c.gender === 'F' ? 'Msichana' : '', 44);
      field(M + 3 + col, top + 18, 'Tarehe ya kuzaliwa', c.dob ? `${c.dob}${age !== null ? `  (miaka ${age} tarehe 1 Jan ${f.year})` : ''}` : '', 90);
      field(M + 3, top + 30, 'Cheti cha kuzaliwa Na.', c.birthCert, 44);
      field(M + 3 + col, top + 30, 'Makazi', c.residence, 90);
      if (c.prevSchool) field(M + 3, top + 41, 'Shule ya awali', `${c.prevSchool}${c.prevClass ? ' - ' + c.prevClass : ''}`, 140);
      photo(assets.child, W - M - 30, top + 3, 27, 34, 'Picha ya mtoto');
    });
    box('2. Afya', h.has === 'yes' ? 22 : 13, (top) => {
      field(M + 3, top + 6, 'Ana tatizo la kiafya au la chakula?', h.has === 'yes' ? 'Ndiyo' : 'Hapana', 80);
      if (h.has === 'yes') {
        field(M + 90, top + 6, 'Tatizo', h.problem, 90);
        field(M + 3, top + 16, 'Cheti cha daktari', f.files && f.files.medical ? 'Kimeambatishwa (kinatunzwa na ofisi)' : '-', 120);
      }
    });
    box('3. Mzazi / mlezi', p2.first ? 56 : 46, (top) => {
      const col = 47;
      field(M + 3, top + 6, 'Jina la kwanza', p.first, 44);
      field(M + 3 + col, top + 6, 'Jina la kati', p.middle, 44);
      field(M + 3 + col * 2, top + 6, 'Jina la mwisho', p.last, 44);
      field(M + 3, top + 18, 'Uhusiano', (C.RELATIONS || {})[p.relation] || '', 44);
      field(M + 3 + col, top + 18, 'Tarehe ya kuzaliwa / umri', p.dob || (p.age ? `Miaka ${p.age}` : ''), 44);
      field(M + 3 + col * 2, top + 18, 'Simu', [f.phone || f.phoneMasked, p.phone2].filter(Boolean).join(' / '), 44);
      field(M + 3, top + 30, 'Makazi', p.residence, 90);
      field(M + 3 + col * 2, top + 30, 'Kazi', p.occupation, 44);
      field(M + 3, top + 41, 'Mwenyekiti wa mtaa / mtendaji', p.chairman, 140);
      if (p2.first) field(M + 3, top + 51, 'Mzazi / mlezi wa pili', `${p2.first} ${p2.last || ''} - ${(C.RELATIONS || {})[p2.relation] || ''} - ${p2.phone || ''}`, 170);
      photo(assets.parent, W - M - 30, top + 3, 27, 34, 'Picha ya mzazi');
    });
    const plan = C.planAmounts(f.year, f.cls, ch.plan);
    const planName = (C.PLANS[ch.plan] || {}).sw || '';
    box('4. Chaguo (zitathibitishwa na ofisi)', 30, (top) => {
      field(M + 3, top + 6, 'Usafiri wa shule', ch.transport === 'yes' ? `Ndiyo - kituo: ${ch.stop || '-'}` : 'Hapana', 85);
      field(M + 95, top + 6, 'Mpango wa ada', planName, 85);
      field(M + 3, top + 18, 'Kiasi', plan ? `TSh ${C.fmt(plan.total)} kwa mwaka - ${plan.text}` : `Ada za ${f.year} zitatangazwa`, 170);
      if (C.remedialClass(f.year, f.cls)) { font('normal', 7.5); color(MUTED); doc.text(T('Remedial: Darasa hili lina masomo ya ziada (remedial) - TSh 10,000 kwa mwezi, hulipwa NMB.'), M + 3, top + 28); }
    });
    box('5. Malipo ya fomu', 20, (top) => {
      const b = s.bank || {};
      field(M + 3, top + 6, 'Benki', `${b.bank || ''} - ${b.accountName || ''} - ${b.accountNumber || ''}`, 120);
      font('bold', 10); color(approved ? GREEN : INK);
      doc.text(T(`Ada ya fomu: TSh ${C.fmt(s.fee)} ${approved ? 'imelipwa' : '(inasubiri uthibitisho)'} - Ref ${f.nmbRef || '-'}${f.paidDate ? ' - ' + f.paidDate : ''}`), M + 3, top + 16);
    });
    box('6. Kiapo cha mzazi', 22, (top) => {
      font('normal', 8.5); color(INK);
      const who = `${p.first || ''} ${p.last || ''}`.trim() || 'Mzazi';
      const text = `Mimi ${who}, ninathibitisha kuwa taarifa nilizojaza ni za kweli. Nitafuata kanuni za shule, nitalipa ada kwa wakati kupitia NMB, na nitashirikiana na shule katika malezi na masomo ya mtoto.`;
      doc.text(doc.splitTextToSize(T(text), IW - 6), M + 3, top + 5);
      font('bold', 9); color(GREEN);
      doc.text(T(`Nimekubali - ${d.pledgeAt ? C.dateSw(d.pledgeAt) : ''}`), M + 3, top + 18);
    });
    box('7. Ofisi', 30, (top) => {
      const o = d.office || {};
      field(M + 3, top + 6, 'Uthibitisho wa malipo', approved ? `Imethibitishwa na ${o.approverName || 'Admin'}${o.approverTitle ? ' (' + o.approverTitle + ')' : ''} - ${f.decidedAt ? C.dateSw(f.decidedAt) : ''}` : 'Inasubiri', 120);
      const hd = f.head;
      field(M + 3, top + 18, 'Maoni ya Mwalimu Mkuu', hd ? `${hd.decision === 'kubaliwa' ? 'Nimeridhia' : 'Sijaridhia'}${hd.remark ? ' - ' + hd.remark : ''} (${hd.name || ''}, ${C.dateSw(hd.at)})` : '', 120);
      stroke(GOLD); doc.setLineDashPattern([1.5, 1.2], 0); doc.rect(W - M - 38, top + 3, 34, 24); doc.setLineDashPattern([], 0);
      font('bold', 7); color(GOLD); doc.text('MUHURI WA SHULE', W - M - 21, top + 16, { align: 'center' });
    });
    if (!approved || assets.draft) {
      try {
        doc.setGState(new doc.GState({ opacity: 0.08 }));
        font('bold', 60); color(NAVY); doc.text('RASIMU', W / 2, H / 2, { align: 'center', angle: 30 });
        doc.setGState(new doc.GState({ opacity: 1 }));
      } catch (_) { /* watermark optional */ }
    }
    footer();
    return doc;
  }

  root.SomapFomuPdf = { ensureLibs, build, fileName };
})(typeof self !== 'undefined' ? self : this);
