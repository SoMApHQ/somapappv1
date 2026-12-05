/*
 * SoMAp — student ID card, one design for every school (2026-12-05).
 *
 * The ONE drawing used by:
 *   - Mawasiliano → Vitambulisho (smshtml/vitambulisho.html): the parent's family PDF behind the SMS link;
 *   - ToSchoolerp/studentlist.html → "Download PDF For Bulk IDs": A4 print sheets with cut marks.
 *
 *   Size: CR80 (85.6 x 54 mm), drawn at 300 dpi (1011 x 638 px) so print stays sharp.
 *   Each school's own name, crest, address, phones and colours (loadBrand). Socrates keeps its
 *   long-standing details (images/somap-logo.png, P.O. Box 14256, 0686 828 732 / 0689 649 822).
 *   No photo (or a photo that will not load) -> the child's initials in a styled circle, never a broken image.
 *   Reads only what it is given; never writes anything.
 *
 * window.SomapIdCard = { MM, PX, loadBrand, card, front, back, familyPdf, sheetPdf, probePhoto, ensureQr }
 */
(function (root) {
  'use strict';

  const MM = { w: 85.6, h: 54 };
  const DPI = 300;
  const PX = { w: Math.round(MM.w / 25.4 * DPI), h: Math.round(MM.h / 25.4 * DPI) }; // 1011 x 638
  const RADIUS = Math.round(3.18 / 25.4 * DPI); // standard CR80 corner
  const SANS = '"Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif';
  const SERIF = 'Georgia, "Times New Roman", serif';
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  const SCRIPT_SRC = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || (typeof location !== 'undefined' ? location.href : '');
  const asset = (p) => { try { return new URL(p, SCRIPT_SRC).href; } catch (_) { return p; } };
  const SOCRATES_ID = 'socrates-school';
  const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];

  // Calm, premium palettes: a deep school colour, ivory paper, one gold accent.
  const BASE = { ivory: '#fbf8f1', ink: '#151c2e', muted: '#6b7286', line: '#e4dccb', gold: '#c9a44c', goldLight: '#ecd18c', goldSoft: '#f6eedb' };
  const SOCRATES_COLOURS = { primary: '#0d2251', primary2: '#1b3c80' }; // the crest's royal blue, deepened
  const DEFAULT_COLOURS = { primary: '#123a3a', primary2: '#1d5654' };

  const clean = (s) => String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();

  // ------------------------------------------------------------------ colours
  function hexToHsl(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b); const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s, l };
  }
  const hsl = (h, s, l) => `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
  function paletteFromHue(h, s) {
    const sat = Math.max(0.35, Math.min(0.62, s));
    return { primary: hsl(h, sat, 0.17), primary2: hsl(h, sat * 0.95, 0.28) };
  }
  /** Dominant brand hue of a crest (ignores white, black, greys and the gold that the card already uses). */
  function paletteFromImage(img) {
    try {
      const c = document.createElement('canvas');
      c.width = 48; c.height = 48;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, 48, 48);
      const d = x.getImageData(0, 0, 48, 48).data;
      const bins = new Array(24).fill(0);
      const sums = new Array(24).fill(0);
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const p = rgbToHsl(d[i], d[i + 1], d[i + 2]);
        if (p.s < 0.3 || p.l < 0.12 || p.l > 0.85) continue;
        const b = Math.floor(p.h / 15) % 24;
        bins[b] += p.s; sums[b] += p.s * p.s;
      }
      const order = bins.map((w, i) => ({ w, i })).sort((a, b) => b.w - a.w);
      const isGold = (i) => i * 15 >= 30 && i * 15 < 70;
      const pick = order.find((o) => o.w > 0 && !isGold(o.i));
      if (!pick || pick.w < 6) return null;
      return paletteFromHue(pick.i * 15 + 7.5, sums[pick.i] / pick.w);
    } catch (_) { return null; }
  }

  // ------------------------------------------------------------------ images
  /** Smaller, faster Cloudinary copy (same picture); the original is the fallback. */
  function cloudinarySized(url, w, h) {
    const u = String(url || '');
    if (!/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(u) || /\/upload\/(c_|w_|h_|q_|f_)/.test(u)) return '';
    return u.replace('/image/upload/', `/image/upload/c_limit,w_${w},h_${h},q_auto:good,f_jpg/`);
  }

  const imageCache = new Map();
  function fetchImage(url, timeoutMs) {
    if (!url) return Promise.resolve(null);
    if (imageCache.has(url)) return imageCache.get(url);
    const p = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = setTimeout(() => ctrl && ctrl.abort(), timeoutMs || 12000);
        try {
          const res = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctrl ? ctrl.signal : undefined });
          if (res.ok) {
            const blob = await res.blob();
            if (blob.size > 200 && /^image\//.test(blob.type || 'image/')) {
              const obj = URL.createObjectURL(blob);
              const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => resolve(null); i.src = obj; });
              if (img && img.naturalWidth > 8) return img;
            }
          }
          if (res.status === 404 || res.status === 401 || res.status === 403) return null; // will not change on retry
        } catch (_) { /* network: retry once */ } finally { clearTimeout(t); }
        await new Promise((r) => setTimeout(r, 600));
      }
      return null;
    })();
    imageCache.set(url, p);
    p.then((img) => { if (!img) imageCache.delete(url); });
    return p;
  }
  async function loadPhoto(url) {
    if (!url) return null;
    const small = cloudinarySized(url, 720, 900);
    return (small && await fetchImage(small)) || fetchImage(url);
  }
  /** Jaribio: does this child's photo load? */
  async function probePhoto(url) { return Boolean(await loadPhoto(url)); }

  /** The crest on a clean background: the flat border colour around it becomes transparent. */
  function cleanCrest(img) {
    try {
      const max = 420;
      const r = Math.min(1, max / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
      const w = Math.max(1, Math.round((img.naturalWidth || img.width) * r));
      const h = Math.max(1, Math.round((img.naturalHeight || img.height) * r));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, w, h);
      const data = x.getImageData(0, 0, w, h);
      const d = data.data;
      const at = (i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3]];
      const corner = at(0);
      if (corner[3] < 20) return c; // already transparent
      const near = (i) => { const p = at(i); return p[3] > 20 && Math.abs(p[0] - corner[0]) + Math.abs(p[1] - corner[1]) + Math.abs(p[2] - corner[2]) < 60; };
      const seen = new Uint8Array(w * h);
      const stack = [];
      for (let i = 0; i < w; i++) { stack.push(i, (h - 1) * w + i); }
      for (let j = 0; j < h; j++) { stack.push(j * w, j * w + w - 1); }
      let cleared = 0;
      while (stack.length) {
        const i = stack.pop();
        if (seen[i]) continue;
        seen[i] = 1;
        if (!near(i)) continue;
        d[i * 4 + 3] = 0; cleared++;
        const px = i % w; const py = (i - px) / w;
        if (px > 0) stack.push(i - 1);
        if (px < w - 1) stack.push(i + 1);
        if (py > 0) stack.push(i - w);
        if (py < h - 1) stack.push(i + w);
      }
      if (cleared > w * h * 0.75) return img; // the "border" was the whole picture: keep it as it is
      x.putImageData(data, 0, 0);
      // trim the now-empty margins
      let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (d[(j * w + i) * 4 + 3] > 20) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j; }
      if (x1 < x0 || y1 < y0) return img;
      const t = document.createElement('canvas');
      t.width = x1 - x0 + 1; t.height = y1 - y0 + 1;
      t.getContext('2d').drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height);
      return t;
    } catch (_) { return img; }
  }

  let qrPromise = null;
  function ensureQr() {
    if (typeof root.qrcode === 'function') return Promise.resolve(root.qrcode);
    if (!qrPromise) {
      qrPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = QR_SRC;
        s.onload = () => resolve(typeof root.qrcode === 'function' ? root.qrcode : null);
        s.onerror = () => { qrPromise = null; resolve(null); };
        document.head.appendChild(s);
      });
    }
    return qrPromise;
  }

  // ------------------------------------------------------------------ school brand
  function fmtPhone(v) {
    const d = String(v || '').replace(/\D/g, '').replace(/^255(?=[67]\d{8}$)/, '0');
    if (/^0[67]\d{8}$/.test(d)) return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
    return d.length >= 9 ? String(v).trim() : '';
  }
  const stripCode = (name) => clean(String(name || '').replace(/\s*\([^)]*\)\s*/g, ' '));
  /** "MNYORE ACADEMY USWAHILINI" -> "Mnyore Academy Uswahilini" for running text (headers stay in capitals). */
  const proper = (name) => (/[a-z]/.test(name) ? name : String(name).toLowerCase().replace(/(^|[\s-])(\S)/g, (m, a, b) => a + b.toUpperCase()));

  /**
   * Each school's own details: schools/{id}/profile first, then schools/{id}/meta.
   * opts: { db (firebase database), schoolId, schoolName }
   */
  async function loadBrand(opts) {
    const o = opts || {};
    const id = clean(o.schoolId);
    if (id === SOCRATES_ID) {
      const b = {
        id, name: 'Socrates School', tagline: 'English Medium Pre & Primary School',
        address: 'P.O. Box 14256, Arusha', phones: ['0686 828 732', '0689 649 822'],
        logoUrls: [asset('../images/somap-logo.png'), asset('../images/somap-logo.png.jpg')], colours: SOCRATES_COLOURS,
      };
      b.crest = await brandCrest(b);
      return b;
    }
    let profile = {}; let meta = {};
    if (o.db && id) {
      const read = async (p) => { try { const s = await o.db.ref(p).once('value'); return s.val() || {}; } catch (_) { return {}; } };
      [profile, meta] = await Promise.all([read(`schools/${id}/profile`), read(`schools/${id}/meta`)]);
    }
    const pick = (...keys) => { for (const k of keys) { const v = clean(profile[k]) || clean(meta[k]); if (v) return v; } return ''; };
    const name = stripCode(pick('name', 'schoolName', 'shortName') || o.schoolName || id) || id;
    const box = pick('poBox');
    const place = pick('location', 'address', 'village', 'ward', 'district', 'region');
    const address = [box ? (/box/i.test(box) ? box : `P.O. Box ${box}`) : '', place && !/^tanzania$/i.test(place) ? place : ''].filter(Boolean).join(', ');
    const phones = Array.from(new Set([pick('phone', 'phoneNumber'), pick('phone2', 'altPhone'), clean(meta.ownerPhone)].map(fmtPhone).filter(Boolean))).slice(0, 2);
    const colourHex = pick('brandColor', 'brandColour', 'primaryColor', 'primaryColour', 'color');
    const hsl0 = hexToHsl(colourHex);
    const logo = pick('logoUrl', 'logo');
    const b = {
      id, name, tagline: pick('motto', 'tagline'), address, phones,
      logoUrls: logo ? [cloudinarySized(logo, 400, 400), logo].filter(Boolean) : [],
      colours: hsl0 ? paletteFromHue(hsl0.h, hsl0.s) : null,
    };
    b.crest = await brandCrest(b);
    if (!b.colours) b.colours = (b.crest && b.crest.palette) || DEFAULT_COLOURS;
    return b;
  }
  async function brandCrest(b) {
    for (const u of b.logoUrls || []) {
      const img = await fetchImage(u);
      if (img) { const c = cleanCrest(img); return { img: c, palette: paletteFromImage(c) }; }
    }
    return null;
  }

  /** One child's card data (from vitambulisho_core.childFromRow or the studentlist record). */
  function card(child, year) {
    const c = child || {};
    const name = clean(c.name || c.fullName) || 'Mwanafunzi';
    return {
      name, adm: clean(c.adm || c.admissionNo || c.admissionNumber) || '—', cls: clean(c.cls || c.classLabel || c.classLevel) || '—',
      parentName: clean(c.parentName), phone: clean(c.phone || c.contact), photo: clean(c.photo || c.photoURL), year: String(year || c.year || new Date().getFullYear()),
    };
  }

  // ------------------------------------------------------------------ canvas helpers
  function canvas() { const c = document.createElement('canvas'); c.width = PX.w; c.height = PX.h; return c; }
  function rr(ctx, x, y, w, h, r) {
    const q = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + q, y);
    ctx.arcTo(x + w, y, x + w, y + h, q);
    ctx.arcTo(x + w, y + h, x, y + h, q);
    ctx.arcTo(x, y + h, x, y, q);
    ctx.arcTo(x, y, x + w, y, q);
    ctx.closePath();
  }
  const font = (ctx, size, weight, family) => { ctx.font = `${weight || 400} ${size}px ${family || SANS}`; };
  const track = (ctx, px) => { if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`; };
  function fit(ctx, text, maxW, max, min, weight, family) {
    let size = max;
    font(ctx, size, weight, family);
    while (size > min && ctx.measureText(text).width > maxW) { size -= 1; font(ctx, size, weight, family); }
    let out = String(text);
    while (out.length > 1 && ctx.measureText(out).width > maxW) out = out.slice(0, -2) + '…';
    return { text: out, size };
  }
  /** The child's name on one line if it fits large, otherwise two balanced lines. */
  function nameLines(ctx, name, maxW) {
    font(ctx, 50, 800);
    if (ctx.measureText(name).width <= maxW) return { lines: [name], size: 50 };
    const one = fit(ctx, name, maxW, 50, 40, 800);
    if (one.text === name && one.size >= 40) return { lines: [name], size: one.size };
    const words = name.split(' ');
    for (let size = 46; size >= 28; size -= 2) {
      font(ctx, size, 800);
      let best = null;
      for (let cut = 1; cut < words.length; cut++) {
        const a = words.slice(0, cut).join(' '); const b = words.slice(cut).join(' ');
        const wa = ctx.measureText(a).width; const wb = ctx.measureText(b).width;
        if (wa <= maxW && wb <= maxW && (!best || Math.max(wa, wb) < best.w)) best = { lines: [a, b], size, w: Math.max(wa, wb) };
      }
      if (best) return best;
    }
    const f = fit(ctx, name, maxW, 40, 22, 800);
    return { lines: [f.text], size: f.size };
  }
  function drawCover(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width; const ih = img.naturalHeight || img.height;
    const r = Math.max(w / iw, h / ih);
    const dw = iw * r; const dh = ih * r;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 3, dw, dh); // a little high: faces stay in frame
  }
  function drawContain(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width; const ih = img.naturalHeight || img.height;
    const r = Math.min(w / iw, h / ih);
    ctx.drawImage(img, x + (w - iw * r) / 2, y + (h - ih * r) / 2, iw * r, ih * r);
  }
  function initials(name) {
    const w = clean(name).split(' ').filter(Boolean);
    return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase();
  }

  /** Fine security-print lines (very faint) — the "banknote" texture. */
  function guilloche(ctx, x, y, w, h, colour, alpha) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.strokeStyle = colour;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.4;
    for (let k = 0; k < 16; k++) {
      ctx.beginPath();
      const base = y + (h / 16) * k + 10;
      for (let px = x; px <= x + w; px += 6) {
        const yy = base + 13 * Math.sin(px / 46 + k * 0.55) + 6 * Math.sin(px / 17 + k);
        if (px === x) ctx.moveTo(px, yy); else ctx.lineTo(px, yy);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  /** A quiet guilloché rosette watermark (circles through the centre: a flower, no hole). */
  function rosette(ctx, cx, cy, R, colour, alpha) {
    ctx.save();
    ctx.strokeStyle = colour;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.5;
    const n = 30;
    for (let k = 0; k < n; k++) {
      const a = (Math.PI * 2 * k) / n;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * R / 2, cy + Math.sin(a) * R / 2, R / 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.02, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  function base(ctx, opts) {
    if (opts && opts.background) { ctx.fillStyle = opts.background; ctx.fillRect(0, 0, PX.w, PX.h); }
    rr(ctx, 0, 0, PX.w, PX.h, RADIUS);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = BASE.ivory;
    ctx.fillRect(0, 0, PX.w, PX.h);
  }
  function headerBand(ctx, h, C) {
    const g = ctx.createLinearGradient(0, 0, PX.w, h);
    g.addColorStop(0, C.primary);
    g.addColorStop(1, C.primary2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, PX.w, h);
    // fine diagonal sheen
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.2;
    for (let x = -h; x < PX.w; x += 14) { ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + h, 0); ctx.stroke(); }
    ctx.restore();
    ctx.fillStyle = BASE.gold;
    ctx.fillRect(0, h, PX.w, 4);
  }
  function crestTile(ctx, brand, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3;
    rr(ctx, x, y, w, h, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    rr(ctx, x + 1.5, y + 1.5, w - 3, h - 3, 17);
    ctx.strokeStyle = BASE.gold;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (brand.crest && brand.crest.img) drawContain(ctx, brand.crest.img, x + 9, y + 8, w - 18, h - 16);
    else {
      // no crest: the school's initials as a monogram
      font(ctx, Math.round(h * 0.42), 700, SERIF);
      ctx.fillStyle = brand.colours.primary;
      ctx.textAlign = 'center';
      ctx.fillText(initials(brand.name), x + w / 2, y + h / 2 + h * 0.15);
      ctx.textAlign = 'left';
    }
  }
  function label(ctx, text, x, y, colour) {
    font(ctx, 17, 700);
    track(ctx, 2.6);
    ctx.fillStyle = colour || BASE.muted;
    ctx.fillText(text, x, y);
    track(ctx, 0);
  }
  function value(ctx, text, x, y, maxW, size, colour) {
    const f = fit(ctx, text || '—', maxW, size || 32, 20, 700);
    ctx.fillStyle = colour || BASE.ink;
    ctx.fillText(f.text, x, y);
  }
  const validText = (year) => `Desemba ${year}`;

  // ------------------------------------------------------------------ FRONT
  async function front(c, brand, opts) {
    const cv = canvas();
    const ctx = cv.getContext('2d');
    const C = brand.colours;
    const W = PX.w; const H = PX.h;
    base(ctx, opts);
    guilloche(ctx, 0, 150, W, H - 210, C.primary, 0.045);
    rosette(ctx, W + 40, H - 150, 260, C.primary, 0.045); // centre off the card: only the petals show

    // header
    const HH = 150;
    headerBand(ctx, HH, C);
    crestTile(ctx, brand, 30, 22, 132, 106);
    // year seal (right)
    const sw = 112; const sx = W - 30 - sw; const sy = 30;
    rr(ctx, sx, sy, sw, 90, 16);
    ctx.strokeStyle = BASE.goldLight; ctx.lineWidth = 2.5; ctx.stroke();
    font(ctx, 15, 700); track(ctx, 3);
    ctx.fillStyle = BASE.goldLight; ctx.textAlign = 'center';
    ctx.fillText('MWAKA', sx + sw / 2 + 1.5, sy + 31);
    track(ctx, 0);
    font(ctx, 33, 700, SERIF);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(c.year, sx + sw / 2, sy + 71);
    ctx.textAlign = 'left';
    // school name + title
    const nx = 184; const nMax = sx - 22 - nx;
    ctx.fillStyle = '#ffffff';
    track(ctx, 1.5);
    const sn = fit(ctx, brand.name.toUpperCase(), nMax, 44, 26, 700, SERIF);
    ctx.fillText(sn.text, nx, 76);
    track(ctx, 0);
    font(ctx, 18, 700); track(ctx, 3.6);
    ctx.fillStyle = BASE.goldLight;
    const sub = fit(ctx, 'KITAMBULISHO CHA MWANAFUNZI', nMax, 18, 14, 700);
    ctx.fillText(sub.text, nx + 1, 116);
    track(ctx, 0);

    // photo
    const px = 42; const py = 186; const pw = 226; const ph = 282;
    ctx.save();
    ctx.shadowColor = 'rgba(13,20,40,0.30)'; ctx.shadowBlur = 20; ctx.shadowOffsetY = 7;
    rr(ctx, px - 8, py - 8, pw + 16, ph + 16, 24);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    ctx.save();
    rr(ctx, px, py, pw, ph, 17);
    ctx.clip();
    const photo = c.photo ? await loadPhoto(c.photo) : null;
    if (photo) drawCover(ctx, photo, px, py, pw, ph);
    else {
      const g = ctx.createLinearGradient(px, py, px + pw, py + ph);
      g.addColorStop(0, C.primary2); g.addColorStop(1, C.primary);
      ctx.fillStyle = g;
      ctx.fillRect(px, py, pw, ph);
      rosette(ctx, px + pw / 2, py + ph / 2 - 6, 200, '#ffffff', 0.07);
      const cx = px + pw / 2; const cy = py + ph / 2 - 6;
      ctx.beginPath(); ctx.arc(cx, cy, 74, 0, Math.PI * 2);
      ctx.fillStyle = BASE.ivory; ctx.fill();
      ctx.lineWidth = 5; ctx.strokeStyle = BASE.gold; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 84, 0, Math.PI * 2);
      ctx.lineWidth = 1.5; ctx.strokeStyle = BASE.goldLight; ctx.stroke();
      font(ctx, 60, 700, SERIF);
      ctx.fillStyle = C.primary;
      ctx.textAlign = 'center';
      ctx.fillText(initials(c.name), cx, cy + 21);
      ctx.textAlign = 'left';
    }
    ctx.restore();
    rr(ctx, px - 1, py - 1, pw + 2, ph + 2, 18);
    ctx.strokeStyle = BASE.gold; ctx.lineWidth = 2; ctx.stroke();

    // name
    const tx = 304; const tMax = W - tx - 40;
    const nl = nameLines(ctx, c.name.toUpperCase(), tMax);
    font(ctx, nl.size, 800);
    ctx.fillStyle = C.primary;
    let ny = nl.lines.length === 2 ? 226 : 244;
    nl.lines.forEach((ln) => { ctx.fillText(ln, tx, ny); ny += nl.size + 6; });
    const barY = ny - nl.size + 14;
    ctx.fillStyle = BASE.gold;
    rr(ctx, tx, barY, 74, 6, 3); ctx.fill();

    // details
    const fy = Math.max(barY + 64, 352);
    label(ctx, 'NAMBA YA USAJILI', tx, fy);
    value(ctx, c.adm, tx, fy + 38, 360, 31);
    label(ctx, `DARASA ${c.year}`, tx + 384, fy);
    value(ctx, c.cls, tx + 384, fy + 38, W - 40 - (tx + 384), 31);
    // validity
    const vy = Math.min(fy + 92, 500);
    font(ctx, 21, 600);
    const vText = `Kinatumika hadi ${validText(c.year)}`;
    const vw = ctx.measureText(vText).width + 58;
    rr(ctx, tx, vy - 30, vw, 44, 22);
    ctx.fillStyle = BASE.goldSoft; ctx.fill();
    ctx.strokeStyle = '#e6d3a1'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(tx + 24, vy - 8, 7, 0, Math.PI * 2); ctx.fillStyle = BASE.gold; ctx.fill();
    ctx.fillStyle = C.primary;
    ctx.fillText(vText, tx + 42, vy);

    // footer
    const fh = 54;
    ctx.fillStyle = C.primary;
    ctx.fillRect(0, H - fh, W, fh);
    ctx.fillStyle = BASE.gold;
    ctx.fillRect(0, H - fh, W, 3);
    font(ctx, 19, 600); track(ctx, 1.2);
    ctx.fillStyle = '#e8ecf6';
    const left = brand.tagline || brand.address || '';
    if (left) ctx.fillText(fit(ctx, left, W * 0.6, 19, 14, 600).text, 40, H - 19);
    if (brand.phones && brand.phones[0]) {
      font(ctx, 19, 700);
      ctx.textAlign = 'right'; ctx.fillStyle = BASE.goldLight;
      ctx.fillText(`Simu ${brand.phones[0]}`, W - 40, H - 19);
      ctx.textAlign = 'left';
    }
    track(ctx, 0);
    ctx.restore();
    return cv;
  }

  // ------------------------------------------------------------------ BACK
  async function back(c, brand, opts) {
    const cv = canvas();
    const ctx = cv.getContext('2d');
    const C = brand.colours;
    const W = PX.w; const H = PX.h;
    base(ctx, opts);
    guilloche(ctx, 0, 118, W, H - 168, C.primary, 0.045);

    // header
    const HH = 118;
    headerBand(ctx, HH, C);
    crestTile(ctx, brand, W - 40 - 116, 14, 116, 90);
    const hMax = W - 40 - 116 - 30 - 40;
    ctx.fillStyle = '#ffffff';
    track(ctx, 1.2);
    const sn = fit(ctx, brand.name.toUpperCase(), hMax, 36, 24, 700, SERIF);
    ctx.fillText(sn.text, 40, 60);
    track(ctx, 0);
    font(ctx, 20, 500);
    ctx.fillStyle = '#d5ddef';
    const addr = brand.address || brand.tagline || '';
    if (addr) ctx.fillText(fit(ctx, addr, hMax, 20, 15, 500).text, 40, 94);

    // return notice
    const nx = 40; const ny = 148; const nw = 648; const nh = 124;
    rr(ctx, nx, ny, nw, nh, 16);
    ctx.fillStyle = BASE.goldSoft; ctx.fill();
    ctx.strokeStyle = '#e6d3a1'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.save(); rr(ctx, nx, ny, nw, nh, 16); ctx.clip();
    ctx.fillStyle = BASE.gold; ctx.fillRect(nx, ny, 9, nh);
    ctx.restore();
    const notice = fit(ctx, 'Kikiokotwa, tafadhali kirudishe shuleni', nw - 54, 29, 22, 800);
    ctx.fillStyle = C.primary;
    ctx.fillText(notice.text, nx + 32, ny + 46);
    font(ctx, 21, 600);
    ctx.fillStyle = BASE.ink;
    const phones = (brand.phones || []).join(' / ');
    if (phones) ctx.fillText(fit(ctx, `Simu: ${phones}`, nw - 54, 21, 16, 600).text, nx + 32, ny + 82);
    font(ctx, 18, 400);
    ctx.fillStyle = BASE.muted;
    ctx.fillText(fit(ctx, `${proper(brand.name)}${brand.address ? ', ' + brand.address : ''}`, nw - 54, 18, 14, 400).text, nx + 32, ny + 110);

    // parent / guardian
    label(ctx, 'MZAZI / MLEZI', 40, 320);
    value(ctx, c.parentName || '—', 40, 358, 640, 30);
    const ph = fmtPhone(c.phone);
    if (ph) {
      font(ctx, 26, 700);
      ctx.fillStyle = C.primary2;
      ctx.fillText(`Simu ${ph}`, 40, 398);
    }

    // signature
    ctx.strokeStyle = '#9aa1b3'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(40, 510); ctx.lineTo(340, 510); ctx.stroke();
    font(ctx, 17, 600); track(ctx, 1.5);
    ctx.fillStyle = BASE.muted;
    ctx.fillText('Sahihi ya Mkuu wa Shule', 40, 538);
    track(ctx, 0);

    // QR of the admission number
    const qs = 226; const qx = W - 40 - qs; const qy = 146;
    ctx.save();
    ctx.shadowColor = 'rgba(13,20,40,0.16)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3;
    rr(ctx, qx, qy, qs, qs, 18);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.restore();
    rr(ctx, qx, qy, qs, qs, 18);
    ctx.strokeStyle = BASE.line; ctx.lineWidth = 2; ctx.stroke();
    const qrcode = await ensureQr();
    if (qrcode) {
      const qr = qrcode(0, 'M');
      qr.addData(c.adm);
      qr.make();
      const n = qr.getModuleCount();
      const pad = 18;
      const cell = Math.floor((qs - pad * 2) / n);
      const off = qx + (qs - cell * n) / 2; const offY = qy + (qs - cell * n) / 2;
      ctx.fillStyle = C.primary;
      for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) ctx.fillRect(off + k * cell, offY + r * cell, cell, cell);
    } else {
      font(ctx, 18, 600); ctx.fillStyle = BASE.muted; ctx.textAlign = 'center';
      ctx.fillText('QR', qx + qs / 2, qy + qs / 2); ctx.textAlign = 'left';
    }
    ctx.textAlign = 'center';
    label(ctx, 'NAMBA YA USAJILI', qx + qs / 2, qy + qs + 34);
    ctx.textAlign = 'center';
    const af = fit(ctx, c.adm, qs + 20, 25, 16, 800);
    ctx.fillStyle = BASE.ink;
    ctx.fillText(af.text, qx + qs / 2, qy + qs + 66);
    ctx.textAlign = 'left';

    // footer
    const fh = 50;
    ctx.fillStyle = C.primary;
    ctx.fillRect(0, H - fh, W, fh);
    ctx.fillStyle = BASE.gold;
    ctx.fillRect(0, H - fh, W, 3);
    ctx.fillStyle = '#e8ecf6';
    ctx.textAlign = 'center';
    const foot = fit(ctx, `Kadi hii ni mali ya ${proper(brand.name)}  ·  Kinatumika hadi ${validText(c.year)}`, W - 80, 18, 13, 600);
    ctx.fillText(foot.text, W / 2, H - 17);
    ctx.textAlign = 'left';
    ctx.restore();
    return cv;
  }

  // ------------------------------------------------------------------ PDFs
  function JsPDF() {
    const g = root.jspdf || {};
    if (typeof g.jsPDF !== 'function') throw new Error('jsPDF haijapakia.');
    return g.jsPDF;
  }
  const jpeg = (cv, q) => cv.toDataURL('image/jpeg', q || 0.9);
  const FAMILY_JPEG_QUALITY = 0.86; // parent's link: sharp at 300 dpi, ~1/3 smaller than 0.92 (storage + phone data)

  /** A family's PDF: for each child, page = front, next page = back (each exactly 85.6 x 54 mm). */
  async function familyPdf(cards, brand, onProgress) {
    const Doc = JsPDF();
    const doc = new Doc({ orientation: 'landscape', unit: 'mm', format: [MM.h, MM.w], compress: true });
    doc.setProperties({ title: `Kitambulisho cha mwanafunzi - ${brand.name}`, creator: 'SoMAp' });
    let first = true;
    for (let i = 0; i < cards.length; i++) {
      for (const side of [front, back]) {
        if (!first) doc.addPage([MM.h, MM.w], 'landscape');
        first = false;
        const cv = await side(cards[i], brand, { background: '#ffffff' });
        doc.addImage(jpeg(cv, FAMILY_JPEG_QUALITY), 'JPEG', 0, 0, MM.w, MM.h, undefined, 'FAST');
        cv.width = 0; cv.height = 0;
      }
      if (onProgress) onProgress(i + 1, cards.length);
    }
    return doc;
  }

  function cutMarks(doc, x, y) {
    const len = 4; const o = 1;
    doc.setDrawColor(140, 140, 140);
    doc.setLineWidth(0.15);
    [[x, y, -1, -1], [x + MM.w, y, 1, -1], [x, y + MM.h, -1, 1], [x + MM.w, y + MM.h, 1, 1]].forEach(([cx, cy, sx, sy]) => {
      doc.line(cx + sx * o, cy, cx + sx * (o + len), cy);
      doc.line(cx, cy + sy * o, cx, cy + sy * (o + len));
    });
  }

  /**
   * A4 print sheets for the school: 10 cards per page (2 x 5) with cut marks. Each page of fronts is
   * followed by its page of backs, mirrored left/right so double-sided printing (flip on long edge) lines up.
   */
  async function sheetPdf(cards, brand, onProgress) {
    const Doc = JsPDF();
    const doc = new Doc({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    doc.setProperties({ title: `Vitambulisho - ${brand.name}`, creator: 'SoMAp' });
    const cols = 2; const rows = 5; const gx = 8; const gy = 3;
    const x0 = (210 - cols * MM.w - (cols - 1) * gx) / 2;
    const y0 = (297 - rows * MM.h - (rows - 1) * gy) / 2;
    const per = cols * rows;
    let first = true; let done = 0;
    for (let p = 0; p < cards.length; p += per) {
      const chunk = cards.slice(p, p + per);
      for (const side of ['front', 'back']) {
        if (!first) doc.addPage('a4', 'portrait');
        first = false;
        doc.setFontSize(6);
        doc.setTextColor(140);
        doc.text(`${brand.name} - vitambulisho - ${side === 'front' ? 'MBELE (front)' : 'NYUMA (back): print upande wa pili, flip on long edge'} - karatasi ${Math.floor(p / per) + 1}`, 105, 295.5, { align: 'center' });
        for (let i = 0; i < chunk.length; i++) {
          const col = i % cols; const row = Math.floor(i / cols);
          const c = side === 'front' ? col : cols - 1 - col;
          const x = x0 + c * (MM.w + gx); const y = y0 + row * (MM.h + gy);
          const cv = side === 'front' ? await front(chunk[i], brand, { background: '#ffffff' }) : await back(chunk[i], brand, { background: '#ffffff' });
          doc.addImage(jpeg(cv, 0.92), 'JPEG', x, y, MM.w, MM.h, undefined, 'FAST');
          cv.width = 0; cv.height = 0;
          cutMarks(doc, x, y);
          done += 0.5;
          if (onProgress) onProgress(Math.floor(done), cards.length);
        }
      }
    }
    return doc;
  }

  const monthSw = (i) => MONTHS_SW[i];
  root.SomapIdCard = { MM, PX, DPI, BASE, loadBrand, card, front, back, familyPdf, sheetPdf, probePhoto, loadPhoto, ensureQr, fmtPhone, monthSw, paletteFromHue };
})(typeof window !== 'undefined' ? window : this);
