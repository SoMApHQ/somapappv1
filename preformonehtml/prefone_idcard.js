/*
 * SoMAp — Preform One student ID card (design 2026-11-30).
 *
 * One drawing for every use: the ID Studio preview, PNG/PDF downloads, the A4 print
 * sheets with cut marks, and the parent's download link sent by SMS.
 *
 *   Size: CR80 / ATM card, 85.6 mm x 54 mm, landscape, rounded corners,
 *         drawn at 300 dpi (1011 x 638 px) so print stays sharp.
 *   Reads only the student record it is given — never writes anything.
 *
 * window.PrefoneIdCard = { front, back, cardPdf, sheetPdf, fileName, normalise, MM, PX }
 */
(function (root) {
  'use strict';

  const MM = { w: 85.6, h: 54 };
  const DPI = 300;
  const PX = { w: Math.round(MM.w / 25.4 * DPI), h: Math.round(MM.h / 25.4 * DPI) }; // 1011 x 638
  const RADIUS = Math.round(3.18 / 25.4 * DPI); // standard CR80 corner
  const FONT = '"Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif';
  const C = {
    navy: '#0b1f4b', royal: '#1e3a8a', gold: '#f5b301', goldDark: '#b45309',
    ink: '#0f172a', muted: '#64748b', soft: '#eef2ff', line: '#e2e8f0'
  };
  const SCHOOL = {
    name: 'SOCRATES SCHOOL',
    box: 'P.O. Box 14256, Arusha, Tanzania',
    phones: '0686 828 732 / 0689 649 822',
    email: 'socratesschool2020@gmail.com'
  };
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  const SCRIPT_SRC = (document.currentScript && document.currentScript.src) || window.location.href;
  const LOGO_URLS = [new URL('../images/somap-logo.png', SCRIPT_SRC).href, new URL('../images/somap-logo.png.jpg', SCRIPT_SRC).href];

  // ------------------------------------------------------------------ data
  function normalise(adm, s, year) {
    const r = s || {};
    const name = [r.firstName, r.middleName, r.lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    return {
      adm: String(adm || r.adm || ''),
      name: name || 'Unnamed Learner',
      gender: r.gender || '',
      dob: r.dob || '',
      parentName: r.parentName || '',
      parentContact: r.parentContact || r.parentPhone || '',
      photoUrl: String(r.photoUrl || '').replace('http://', 'https://'),
      year: String(year || r.year || new Date().getFullYear())
    };
  }

  function fileName(card, ext) {
    const slug = card.name.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'student';
    return `kitambulisho_${slug}_${card.adm}_${card.year}.${ext || 'pdf'}`;
  }

  function fmtDate(v) {
    if (!v) return '-';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function fmtPhone(v) {
    const d = String(v || '').replace(/\D/g, '').replace(/^255(?=[67]\d{8}$)/, '0');
    return /^0\d{9}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : String(v || '-');
  }

  // ------------------------------------------------------------------ images
  const imageCache = new Map();
  function loadImage(url, timeoutMs) {
    if (!url) return Promise.resolve(null);
    if (imageCache.has(url)) return imageCache.get(url);
    const p = (async () => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs || 9000);
      try {
        const res = await fetch(url, { mode: 'cors', signal: ctrl.signal });
        if (!res.ok) return null;
        const blob = await res.blob();
        const obj = URL.createObjectURL(blob);
        const img = await new Promise((resolve) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = () => resolve(null);
          i.src = obj;
        });
        return img;
      } catch (_) {
        return null;
      } finally {
        clearTimeout(t);
      }
    })();
    imageCache.set(url, p);
    p.then((img) => { if (!img) imageCache.delete(url); });
    return p;
  }

  async function logo() {
    for (const u of LOGO_URLS) {
      const img = await loadImage(u);
      if (img) return img;
    }
    return null;
  }

  let qrPromise = null;
  function ensureQr() {
    if (typeof root.qrcode === 'function') return Promise.resolve(root.qrcode);
    if (!qrPromise) {
      qrPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = QR_SRC;
        s.onload = () => resolve(typeof root.qrcode === 'function' ? root.qrcode : null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
      });
    }
    return qrPromise;
  }

  // ------------------------------------------------------------------ canvas helpers
  function canvas() {
    const c = document.createElement('canvas');
    c.width = PX.w;
    c.height = PX.h;
    return c;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function setFont(ctx, size, weight) {
    ctx.font = `${weight || 400} ${size}px ${FONT}`;
  }

  function spaced(ctx, px) {
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
  }

  /** Largest font size (from max down to min) that fits; last resort cuts with "…". */
  function fitText(ctx, text, maxW, max, min, weight) {
    let size = max;
    setFont(ctx, size, weight);
    while (size > min && ctx.measureText(text).width > maxW) { size -= 1; setFont(ctx, size, weight); }
    let out = String(text);
    while (out.length > 1 && ctx.measureText(out).width > maxW) out = out.slice(0, -2) + '…';
    return { text: out, size };
  }

  /** Name on up to two lines, as large as possible. */
  function nameLines(ctx, name, maxW) {
    const one = fitText(ctx, name, maxW, 54, 40, 800);
    if (ctx.measureText(name).width <= maxW && one.size >= 40) return { lines: [one.text], size: one.size };
    const words = name.split(' ');
    let best = null;
    for (let size = 46; size >= 28; size -= 2) {
      setFont(ctx, size, 800);
      for (let cut = 1; cut < words.length; cut++) {
        const a = words.slice(0, cut).join(' ');
        const b = words.slice(cut).join(' ');
        if (ctx.measureText(a).width <= maxW && ctx.measureText(b).width <= maxW) { best = { lines: [a, b], size }; break; }
      }
      if (best) break;
    }
    if (best) return best;
    const f = fitText(ctx, name, maxW, 40, 24, 800);
    return { lines: [f.text], size: f.size };
  }

  function drawCover(ctx, img, x, y, w, h) {
    const r = Math.max(w / img.width, h / img.height);
    const dw = img.width * r;
    const dh = img.height * r;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2.6, dw, dh); // a little higher: faces stay in frame
  }

  function drawContain(ctx, img, x, y, w, h) {
    const r = Math.min(w / img.width, h / img.height);
    const dw = img.width * r;
    const dh = img.height * r;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }

  async function drawQr(ctx, text, x, y, size) {
    const qrcode = await ensureQr();
    ctx.save();
    roundRectPath(ctx, x, y, size, size, 16);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 3;
    ctx.stroke();
    if (qrcode) {
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount();
      const pad = 12;
      const cell = (size - pad * 2) / n;
      ctx.fillStyle = C.navy;
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect(Math.floor(x + pad + c * cell), Math.floor(y + pad + r * cell), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
    ctx.restore();
  }

  function qrText(card) {
    return `${SCHOOL.name} - PREFORM ONE\n${card.name}\nADM: ${card.adm}\nYEAR: ${card.year}\nTEL: 0686828732`;
  }

  function cardBase(ctx, opts) {
    if (opts && opts.background) {
      ctx.fillStyle = opts.background;
      ctx.fillRect(0, 0, PX.w, PX.h);
    }
    roundRectPath(ctx, 0, 0, PX.w, PX.h, RADIUS);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PX.w, PX.h);
  }

  function label(ctx, text, x, y) {
    setFont(ctx, 19, 700);
    spaced(ctx, 2.5);
    ctx.fillStyle = C.muted;
    ctx.fillText(text, x, y);
    spaced(ctx, 0);
  }

  function value(ctx, text, x, y, maxW, size) {
    const f = fitText(ctx, text || '-', maxW, size || 32, 20, 700);
    ctx.fillStyle = C.ink;
    ctx.fillText(f.text, x, y);
  }

  // ------------------------------------------------------------------ FRONT
  async function front(card, opts) {
    const cv = canvas();
    const ctx = cv.getContext('2d');
    ctx.textBaseline = 'alphabetic';
    cardBase(ctx, opts);
    const W = PX.w;
    const H = PX.h;

    // soft background shapes
    ctx.fillStyle = C.soft;
    ctx.beginPath(); ctx.arc(W - 40, H - 60, 260, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath(); ctx.arc(W - 250, H + 40, 170, 0, Math.PI * 2); ctx.fill();

    // header wave
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, C.navy);
    g.addColorStop(1, C.royal);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(W, 0); ctx.lineTo(W, 128);
    ctx.bezierCurveTo(W * 0.68, 186, W * 0.36, 128, 0, 182);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = C.gold;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(W, 140);
    ctx.bezierCurveTo(W * 0.68, 198, W * 0.36, 140, 0, 194);
    ctx.stroke();

    // logo tile
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
    roundRectPath(ctx, 34, 22, 122, 122, 24);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.restore();
    const lg = await logo();
    if (lg) drawContain(ctx, lg, 42, 30, 106, 106);

    // school name
    ctx.fillStyle = '#ffffff';
    const sn = fitText(ctx, SCHOOL.name, W - 220, 58, 40, 800);
    spaced(ctx, 2);
    ctx.fillText(sn.text, 182, 84);
    spaced(ctx, 4.5);
    setFont(ctx, 24, 700);
    ctx.fillStyle = C.gold;
    ctx.fillText('PREFORM ONE  •  STUDENT ID CARD', 184, 124);
    spaced(ctx, 0);

    // photo
    const px = 40;
    const py = 214;
    const pw = 236;
    const ph = 300;
    ctx.save();
    ctx.shadowColor = 'rgba(15,23,42,0.28)'; ctx.shadowBlur = 22; ctx.shadowOffsetY = 8;
    roundRectPath(ctx, px - 8, py - 8, pw + 16, ph + 16, 30);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.restore();
    ctx.save();
    roundRectPath(ctx, px, py, pw, ph, 22);
    ctx.clip();
    const photo = card.photoUrl ? await loadImage(card.photoUrl) : null;
    if (photo) {
      drawCover(ctx, photo, px, py, pw, ph);
    } else {
      const pg = ctx.createLinearGradient(px, py, px + pw, py + ph);
      pg.addColorStop(0, '#e0e7ff'); pg.addColorStop(1, '#c7d2fe');
      ctx.fillStyle = pg;
      ctx.fillRect(px, py, pw, ph);
      const initials = card.name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
      setFont(ctx, 104, 800);
      ctx.fillStyle = C.royal;
      ctx.textAlign = 'center';
      ctx.fillText(initials || '?', px + pw / 2, py + ph / 2 + 36);
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // name
    const tx = 314;
    const nl = nameLines(ctx, card.name.toUpperCase(), W - tx - 34);
    setFont(ctx, nl.size, 800);
    ctx.fillStyle = C.navy;
    let ny = nl.lines.length === 2 ? 246 : 262;
    nl.lines.forEach((ln) => { ctx.fillText(ln, tx, ny); ny += nl.size + 4; });
    ctx.fillStyle = C.gold;
    roundRectPath(ctx, tx, ny - nl.size + 18, 92, 7, 3);
    ctx.fill();

    // details
    const fy = Math.max(ny + 46, 372);
    label(ctx, 'ADMISSION NO.', tx, fy);
    value(ctx, card.adm, tx, fy + 36, 470, 33);
    label(ctx, 'CLASS', tx, fy + 88);
    value(ctx, 'Preform One', tx, fy + 124, 205);
    label(ctx, 'YEAR', tx + 222, fy + 88);
    value(ctx, card.year, tx + 222, fy + 124, 100);
    label(ctx, 'GENDER', tx + 344, fy + 88);
    value(ctx, card.gender || '-', tx + 344, fy + 124, 140);

    // QR
    await drawQr(ctx, qrText(card), W - 196, 376, 166);

    // footer band
    const fb = ctx.createLinearGradient(0, 0, W, 0);
    fb.addColorStop(0, C.navy); fb.addColorStop(1, C.royal);
    ctx.fillStyle = fb;
    ctx.fillRect(0, H - 58, W, 58);
    ctx.fillStyle = C.gold;
    ctx.fillRect(0, H - 58, W, 5);
    setFont(ctx, 22, 700);
    spaced(ctx, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`VALID UNTIL 31 DEC ${card.year}`, 40, H - 20);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fde68a';
    ctx.fillText(SCHOOL.phones.split(' / ')[0], W - 40, H - 20);
    ctx.textAlign = 'left';
    spaced(ctx, 0);

    ctx.restore();
    return cv;
  }

  // ------------------------------------------------------------------ BACK
  async function back(card, opts) {
    const cv = canvas();
    const ctx = cv.getContext('2d');
    cardBase(ctx, opts);
    const W = PX.w;
    const H = PX.h;

    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, C.navy); g.addColorStop(1, C.royal);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, 124);
    ctx.fillStyle = C.gold;
    ctx.fillRect(0, 124, W, 6);
    ctx.fillStyle = '#fff';
    spaced(ctx, 2);
    const sn = fitText(ctx, SCHOOL.name, W - 200, 46, 32, 800);
    ctx.fillText(sn.text, 40, 64);
    spaced(ctx, 0);
    setFont(ctx, 23, 500);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(SCHOOL.box, 40, 102);
    roundRectPath(ctx, W - 136, 14, 98, 98, 18);
    ctx.fillStyle = '#fff';
    ctx.fill();
    const lg = await logo();
    if (lg) drawContain(ctx, lg, W - 130, 20, 86, 86);

    // return notice
    spaced(ctx, 2.5);
    setFont(ctx, 20, 800);
    ctx.fillStyle = C.goldDark;
    ctx.fillText('IF FOUND, PLEASE RETURN TO  •  UKIOKOTA, TAFADHALI RUDISHA', 40, 178);
    spaced(ctx, 0);
    setFont(ctx, 28, 700);
    ctx.fillStyle = C.ink;
    ctx.fillText(`Socrates School, ${SCHOOL.box}`.replace(', Tanzania', ''), 40, 218);
    setFont(ctx, 26, 600);
    ctx.fillText(`Tel: ${SCHOOL.phones}`, 40, 256);
    setFont(ctx, 23, 400);
    ctx.fillStyle = C.muted;
    ctx.fillText(SCHOOL.email, 40, 290);

    ctx.fillStyle = C.line;
    ctx.fillRect(40, 314, W - 80, 3);

    // parent + validity
    label(ctx, 'PARENT / GUARDIAN', 40, 356);
    value(ctx, card.parentName || '-', 40, 392, 470, 30);
    setFont(ctx, 26, 600);
    ctx.fillStyle = C.royal;
    ctx.fillText(fmtPhone(card.parentContact), 40, 430);
    label(ctx, 'DATE OF BIRTH', 560, 356);
    value(ctx, fmtDate(card.dob), 560, 392, 400, 30);
    label(ctx, 'VALID UNTIL', 560, 430 - 0);
    value(ctx, `31 Dec ${card.year}`, 560, 466, 400, 30);

    // signature + stamp
    ctx.strokeStyle = C.muted;
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(40, 528); ctx.lineTo(380, 528); ctx.stroke();
    setFont(ctx, 19, 600);
    ctx.fillStyle = C.muted;
    ctx.fillText('Head of School', 40, 556);
    ctx.save();
    ctx.setLineDash([8, 7]);
    ctx.strokeStyle = '#94a3b8';
    ctx.beginPath(); ctx.arc(490, 500, 62, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    setFont(ctx, 15, 700);
    spaced(ctx, 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('SCHOOL', 490, 497);
    ctx.fillText('STAMP', 490, 517);
    ctx.textAlign = 'right';
    setFont(ctx, 19, 600);
    ctx.fillStyle = C.muted;
    ctx.fillText(`ADM ${card.adm}`, W - 40, 556);
    ctx.textAlign = 'left';
    spaced(ctx, 0);

    // footer
    ctx.fillStyle = C.gold;
    ctx.fillRect(0, H - 50, W, 50);
    setFont(ctx, 18, 700);
    ctx.fillStyle = C.navy;
    ctx.textAlign = 'center';
    ctx.fillText('This card is the property of Socrates School  •  Kadi hii ni mali ya shule', W / 2, H - 18);
    ctx.textAlign = 'left';

    ctx.restore();
    return cv;
  }

  // ------------------------------------------------------------------ PDFs
  function jsPdfCtor() {
    const g = root.jspdf || {};
    if (typeof g.jsPDF !== 'function') throw new Error('jsPDF haijapakia.');
    return g.jsPDF;
  }

  const jpeg = (cv) => cv.toDataURL('image/jpeg', 0.92);

  /** One card: page 1 front, page 2 back, each exactly 85.6 x 54 mm. */
  async function cardPdf(card) {
    const JsPDF = jsPdfCtor();
    const doc = new JsPDF({ orientation: 'landscape', unit: 'mm', format: [MM.h, MM.w], compress: true });
    const f = await front(card, { background: '#ffffff' });
    doc.addImage(jpeg(f), 'JPEG', 0, 0, MM.w, MM.h, undefined, 'FAST');
    doc.addPage([MM.h, MM.w], 'landscape');
    const b = await back(card, { background: '#ffffff' });
    doc.addImage(jpeg(b), 'JPEG', 0, 0, MM.w, MM.h, undefined, 'FAST');
    return doc;
  }

  function cutMarks(doc, x, y) {
    const L = 4;
    const o = 1;
    doc.setDrawColor(120, 120, 120);
    doc.setLineWidth(0.15);
    [[x, y, -1, -1], [x + MM.w, y, 1, -1], [x, y + MM.h, -1, 1], [x + MM.w, y + MM.h, 1, 1]].forEach(([cx, cy, sx, sy]) => {
      doc.line(cx + sx * o, cy, cx + sx * (o + L), cy);
      doc.line(cx, cy + sy * o, cx, cy + sy * (o + L));
    });
  }

  /**
   * A4 print sheets: 10 cards per page (2 x 5) with cut marks. For each page of fronts a page of
   * backs follows, mirrored left/right so double-sided printing (flip on long edge) lines up.
   */
  async function sheetPdf(cards, onProgress) {
    const JsPDF = jsPdfCtor();
    const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const cols = 2;
    const rows = 5;
    const gx = 8;
    const gy = 3;
    const x0 = (210 - cols * MM.w - (cols - 1) * gx) / 2;
    const y0 = (297 - rows * MM.h - (rows - 1) * gy) / 2;
    const per = cols * rows;
    let first = true;
    for (let p = 0; p < cards.length; p += per) {
      const chunk = cards.slice(p, p + per);
      for (const side of ['front', 'back']) {
        if (!first) doc.addPage('a4', 'portrait');
        first = false;
        doc.setFontSize(5);
        doc.setTextColor(150);
        doc.text(`Socrates School • Preform One ID cards • ${side === 'front' ? 'FRONT' : 'BACK (print on reverse, flip on long edge)'} • sheet ${Math.floor(p / per) + 1}`, 105, 296.2, { align: 'center' });
        for (let i = 0; i < chunk.length; i++) {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const c = side === 'front' ? col : cols - 1 - col;
          const x = x0 + c * (MM.w + gx);
          const y = y0 + row * (MM.h + gy);
          const cv = side === 'front' ? await front(chunk[i], { background: '#ffffff' }) : await back(chunk[i], { background: '#ffffff' });
          doc.addImage(jpeg(cv), 'JPEG', x, y, MM.w, MM.h, undefined, 'FAST');
          cutMarks(doc, x, y);
          if (onProgress) onProgress(p + i + (side === 'back' ? 1 : 0.5), cards.length);
        }
      }
    }
    return doc;
  }

  root.PrefoneIdCard = { MM, PX, DPI, normalise, fileName, front, back, cardPdf, sheetPdf, ensureQr };
})(typeof window !== 'undefined' ? window : this);
