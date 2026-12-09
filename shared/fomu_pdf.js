/*
 * SoMAp "Fomu ya Kujiunga" PDF (A4, navy and gold). Built in the browser from the form the Worker
 * returns, so the parent's copy and the office copy are always the same. Used by fj/ (parent) and
 * the office pages.
 *
 *   await SomapFomuPdf.ensureLibs();                       // jsPDF + QR, from cdnjs, only when needed
 *   const doc = SomapFomuPdf.build(form, { crest, child, parent, key, draft });
 *   doc.save(SomapFomuPdf.fileName(form));
 *
 * form = the view from GET /fj or /fj/office/form. crest = { url, w, h }; child/parent = image data URLs.
 * Needs SomapFomuCore (shared/fomu_core.js), SomapAdaFees and SomapAdaCore.
 *
 * Design rules (director, 2026-12-09): a proper cover page; every section opens with a navy bar and
 * a gold number badge; two columns of small grey labels above 11 pt values; cream rounded boxes,
 * thin gold lines between sections; Times bold headings, Helvetica body (no font download).
 * Wording: warm, correct Swahili; dates in words; answers as sentences; money as "TSh 876,000";
 * never "-" or an empty value.
 */
(function (root) {
  'use strict';
  const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  const QR = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';

  const NAVY = [10, 26, 63]; const NAVY2 = [21, 46, 99]; const NAVY3 = [38, 66, 128];
  const GOLD = [196, 150, 48]; const GOLD2 = [232, 197, 110]; const GOLDL = [246, 231, 192];
  const CREAM = [251, 247, 238]; const CREAM2 = [245, 238, 220]; const LINE = [228, 216, 186];
  const INK = [24, 31, 52]; const MUTED = [112, 118, 136]; const SOFT = [205, 214, 236];
  const GREEN = [22, 120, 84]; const GREENL = [228, 244, 236]; const WHITE = [255, 255, 255]; const GREY = [120, 126, 140];

  // jsPDF's built-in fonts are Latin-1: keep the en dash (it is in their encoding), map the rest.
  const T = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/[—]/g, '–').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF–]/g, '');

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

  // ------------------------------------------------------------------ school information (content of the paper form)
  const INFO = {
    'socrates-school': {
      shortName: 'Socrates School Arusha',
      letter: (year, child) => [
        `Karibu Socrates Pre and Primary School. Tunakushukuru kwa kutuamini kumlea na kumfundisha ${child}. Socrates ni shule ya mchepuo wa Kiingereza inayotoa elimu ya awali na ya msingi kwa kufuata mitaala ya Tanzania. Shule iko Mtaa wa Long Dong, Kata ya Sokoni One, Wilaya ya Arusha.`,
        Number(year) === 2027
          ? 'Kwa mwaka 2027 hatupandishi ada. Tumeongeza madarasa ya awali na tunaendelea kuboresha taaluma, usafiri, chakula na mazingira ya kujifunzia. Pia tumepunguza ada ya Chekechea na Darasa la 1, na ada ya remedial kwa Darasa la 4, la 6 na la 7.'
          : 'Tunaendelea kuboresha taaluma, usafiri, chakula na mazingira ya kujifunzia kila mwaka.',
        'Fomu hii ina taarifa zote za mwanao, mpango wa ada uliouchagua na mambo muhimu ya kujua kabla ya kuanza masomo. Tafadhali isome kwa makini na uilete siku ya kuripoti. Karibu sana katika familia ya Socrates.',
      ],
      cards: [
        { icon: 'kids', title: 'Wanaopokelewa', lines: [
          'Chekechea: miaka 2 hadi 5; aweze kuongea na kwenda haja peke yake.',
          'Elimu ya msingi: miaka 5 hadi 7, awe amesoma chekechea.',
          'Anayehamia alete barua ya uhamisho; shule itasaidia mchakato.'] },
        { icon: 'clock', title: 'Muda wa masomo', lines: [
          'Masomo ni kuanzia saa 1:45 asubuhi hadi saa 10:30 jioni.',
          'Mtoto afike shuleni kabla ya saa 1:20 asubuhi.'] },
        { icon: 'food', title: 'Chakula', lines: [
          'Uji na chakula cha mchana vinatolewa shuleni.',
          'Mtoto akiwa na tatizo la chakula, tujulishe; ikibidi lete cheti cha daktari.'] },
        { icon: 'paper', title: 'Mitihani', lines: [
          'Kuna mitihani kila mwezi, ya ndani na ya nje, kwa madarasa yote.',
          'Mzazi afike mwisho wa mwezi kuchukua taarifa ya maendeleo ya mtoto.'] },
        { icon: 'shirt', title: 'Sare za shule', wide: true,
          columns: [
            { title: 'Wavulana', lines: ['Suruali mbili za kijivu', 'Shati nyeupe mbili', 'Sweta la kijivu', 'Viatu vyeusi vya ngozi vya kamba, bila kisigino', 'Soksi za kijivu', 'Tracksuit ya bluu iliyokolea yenye mistari myekundu'] },
            { title: 'Wasichana', lines: ['Sketi mbili za kijivu', 'Suruali mbili za kijivu', 'Shati nyeupe mbili', 'Sweta la kijivu', 'Viatu vyeusi vya ngozi vya kamba, bila kisigino', 'Soksi za kijivu'] },
          ] },
        { icon: 'list', title: 'Mahitaji ya usajili', lines: [
          'Picha za pasipoti za mzazi au mlezi.',
          'Nakala ya cheti cha kuzaliwa cha mtoto.',
          'Madaftari ya darasa lake na faili la kuhifadhia mitihani.',
          'Vitabu kama utakavyoelekezwa na shule.'] },
        { icon: 'bus', title: 'Safari za kimasomo', lines: [
          'Kuna safari za kimasomo sehemu mbalimbali, ndani na nje ya nchi.',
          'Darasa la mitihani hutembelea shule jirani kujipima.'] },
        { icon: 'phone', title: 'SoMAp: shule mkononi mwako', wide: true, lines: [
          'Matokeo, mahudhurio, nidhamu na ripoti ya mtoto mtandaoni.',
          'Ada, salio na risiti papo hapo; ujumbe wa haraka kati yako na mwalimu.',
          'Mtoto anaweza kusoma, kuuliza maswali na kufanya mitihani akiwa nyumbani: somapv2i.com'] },
        { icon: 'check', title: 'Hatua zinazofuata', wide: true, lines: [
          'Lipa ada kwa mpango uliouchagua kupitia NMB, ukiandika jina la mtoto kwenye slip.',
          'Andaa mapema sare za shule, madaftari na mahitaji ya usajili.',
          'Siku ya kuripoti, leta fomu hii ikiwa imechapishwa, nakala ya cheti cha kuzaliwa na picha za pasipoti.',
          'Fuatilia ada, mahudhurio na maendeleo ya mtoto kila mwezi kupitia SoMAp.'] },
      ],
      motto: 'LIPA ADA KWA WAKATI, DAI MATOKEO MAZURI KWA WAKATI.',
      // cards that may move after the pledge when that fills the pages better (first ones move first)
      lateOrder: ['Hatua zinazofuata', 'Mahitaji ya usajili', 'Wanaopokelewa', 'Muda wa masomo', 'Chakula', 'Mitihani'],
    },
  };

  // ------------------------------------------------------------------ wording helpers
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];
  const money = (n) => `TSh ${Number(n || 0).toLocaleString('en-US')}`;
  const clean = (s) => String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
  /** "2018-12-08" -> "8 Desemba 2018" (also accepts a timestamp). */
  function dayWords(v) {
    if (v === null || v === undefined || v === '') return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    if (m) return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) {
      const d = new Date(n + 3 * 3600 * 1000);
      return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    }
    return '';
  }
  function sentence(s) { const t = clean(s); if (!t) return ''; const u = t.charAt(0).toUpperCase() + t.slice(1); return /[.!?)]$/.test(u) ? u : u + '.'; }
  function joinAnd(list) { const a = list.filter(Boolean); return a.length <= 1 ? (a[0] || '') : `${a.slice(0, -1).join(', ')} na ${a[a.length - 1]}`; }

  const PLAN_TITLE = { monthly: 'Kila mwezi', m6: 'Mikupuo 6', m4: 'Mikupuo 4', twice: 'Mara 2 kwa mwaka', early: 'Kulipa yote mapema' };

  /** Plan wording and the payment points for the timeline, for one class and year. */
  function planInfo(fees, plan, planId) {
    if (!fees || !plan) return null;
    const earlyYear = fees.year + Number((fees.earlyDeadline || [12, 15, -1])[2] || 0);
    const earlyText = `${(fees.earlyDeadline || [12, 15])[1]} ${MONTHS[((fees.earlyDeadline || [12])[0]) - 1]} ${earlyYear}`;
    if (planId === 'monthly' && plan.monthly) {
      const m = plan.monthly;
      const dbl = (m.doubleMonths || [1, 7]).map((n) => MONTHS[n - 1]);
      const free = (m.freeMonths || [11, 12]).map((n) => MONTHS[n - 1]);
      return {
        title: PLAN_TITLE.monthly, total: m.total,
        text: `Mpango wa kulipa kila mwezi: ${money(m.amount)} kwa mwezi (${joinAnd(dbl)} ${money(m.amount * 2)}; ${joinAnd(free)} hakuna malipo). Jumla ${money(m.total)}.`,
        months: MONTHS_SHORT.map((label, i) => {
          const n = i + 1;
          const amount = (m.freeMonths || []).includes(n) ? 0 : m.amount * ((m.doubleMonths || []).includes(n) ? 2 : 1);
          return { label, amount };
        }),
      };
    }
    if ((planId === 'm4' || planId === 'm6') && plan.instalments) {
      const ins = plan.instalments;
      return {
        title: `Mikupuo ${ins.count}`, total: ins.total,
        text: `Mpango wa mikupuo ${ins.count}: ${joinAnd(ins.amounts.map(money))}. Jumla ${money(ins.total)}. Kila mkupuo unalipwa ndani ya dirisha lake.`,
        points: ins.amounts.map((a, i) => ({ title: `Mkupuo ${i + 1}`, amount: a, when: (ins.windows[i] || {}).text || '' })),
      };
    }
    if (planId === 'twice' && plan.twice) {
      const t = plan.twice;
      return {
        title: PLAN_TITLE.twice, total: t.total,
        text: `Mpango wa kulipa mara 2: ${money(t.amounts[0])} ${t.when[0]} na ${money(t.amounts[1])} ${t.when[1]}. Jumla ${money(t.total)}.`,
        points: t.amounts.map((a, i) => ({ title: `Malipo ${i + 1}`, amount: a, when: sentence(t.when[i]).replace(/\.$/, '') })),
      };
    }
    if (planId === 'early') {
      if (plan.early) {
        return {
          title: PLAN_TITLE.early, total: plan.early,
          text: `Kulipa yote mapema: ${money(plan.early)} kabla ya ${earlyText}, badala ya ${money(plan.yearFee)}. Unaokoa ${money(plan.yearFee - plan.early)}.`,
          points: [{ title: 'Malipo yote', amount: plan.early, when: `Kabla ya ${earlyText}` }],
        };
      }
      return {
        title: 'Kulipa yote kwa mara moja', total: plan.yearFee,
        text: `Kulipa ada yote kwa mara moja: ${money(plan.yearFee)} kwa mwaka mzima. Tarehe ya mwisho itatangazwa na shule.`,
        points: [{ title: 'Malipo yote', amount: plan.yearFee, when: 'Tarehe itatangazwa na shule' }],
      };
    }
    return null;
  }

  // ------------------------------------------------------------------ the document
  /**
   * Pages are kept at least 75% full (director, 2026-12-09) without adding or cutting anything. Some
   * school cards (info.lateOrder) may instead sit after the pledge, where a short form's last pages need
   * them. Cards are added one at a time, each time the one that helps most; every try is measured on a
   * stand-in that draws nothing (cheap on a slow phone), then the real PDF is built once. Fewest pages
   * win, then the layout whose emptiest page is fullest.
   */
  const FILL_GOAL = 0.75;
  function build(f, assets = {}) {
    const info = INFO[f.schoolId] || INFO['socrates-school'];
    const better = (r, b) => !b || r.pages < b.pages || (r.pages === b.pages && r.minFill > b.minFill + 0.005);
    let best = { ...layout(f, assets, [], true), late: [] };
    let cur = [];
    while (best.minFill < FILL_GOAL && cur.length < (info.lateOrder || []).length) {
      let step = null;
      for (const t of info.lateOrder.filter((x) => !cur.includes(x))) {
        const r = layout(f, assets, [...cur, t], true);
        if (better(r, step)) step = { ...r, late: [...cur, t] };
      }
      cur = step.late;
      if (better(step, best)) best = step;
    }
    return layout(f, assets, best.late, false).doc;
  }
  /** Text wrapping is the same on every try: remembered across tries (and across forms). */
  const WRAP_MEMO = new Map();
  /** A jsPDF that only measures text and counts pages: every drawing call does nothing. */
  const MEASURE = new Set(['getTextWidth', 'splitTextToSize', 'setFont', 'setFontSize', 'getFontSize', 'getFont', 'getStringUnitWidth', 'getLineHeightFactor', 'setLineHeightFactor', 'internal']);
  function measuringDoc() {
    const real = new root.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    let pages = 1;
    const own = {
      addPage: () => { pages += 1; return proxy; },
      getNumberOfPages: () => pages,
      getImageProperties: () => ({ width: 1, height: 1 }),
      GState: function GState() {},
    };
    const noop = () => proxy;
    const proxy = new Proxy(real, {
      get(target, prop) {
        if (Object.prototype.hasOwnProperty.call(own, prop)) return own[prop];
        if (MEASURE.has(prop)) { const v = target[prop]; return typeof v === 'function' ? v.bind(target) : v; }
        return noop;
      },
    });
    return proxy;
  }
  /** lateCards = titles of the school cards placed after the pledge. */
  function layout(f, assets, lateCards, dry) {
    const C = root.SomapFomuCore;
    const doc = dry ? measuringDoc() : new root.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W = 210; const H = 297; const M = 16; const IW = W - 2 * M;
    const s = f.school || {};
    const info = INFO[f.schoolId] || INFO['socrates-school'];
    const d = f.data || {};
    const c = d.child || {}; const h = d.health || {}; const p = d.parent || {}; const p2 = d.parent2 || {}; const ch = d.choices || {};
    const approved = f.status === 'approved' || f.status === 'joined';
    const draftMark = !approved || assets.draft;
    const fees = C.feesFor(f.year);
    const plan = fees && root.SomapAdaCore ? root.SomapAdaCore.planFor(fees, C.canonClass(f.cls)) : null;
    const childName = clean([c.first, c.middle, c.last].join(' ')) || 'Mtoto';
    const childShort = clean([c.first, c.last].join(' ')) || 'mtoto';
    const parentName = clean([p.first, p.middle, p.last].join(' '));
    const clsText = C.classLong(f.cls) || 'Darasa halijachaguliwa';
    const schoolName = s.name || 'SOCRATES PRE AND PRIMARY SCHOOL';
    const schoolTitle = schoolName.toLowerCase().replace(/(^|\s)([a-z])/g, (m0, a, b) => a + b.toUpperCase()).replace(/ (And|Of|Na) /g, (m0) => m0.toLowerCase());
    const formNo = f.formNo || 'Rasimu';
    const key = f.key || assets.key || '';

    const fill = (col) => doc.setFillColor(col[0], col[1], col[2]);
    const stroke = (col) => doc.setDrawColor(col[0], col[1], col[2]);
    const color = (col) => doc.setTextColor(col[0], col[1], col[2]);
    const sans = (size, w) => { doc.setFont('helvetica', w || 'normal'); doc.setFontSize(size); };
    const serif = (size, w) => { doc.setFont('times', w || 'bold'); doc.setFontSize(size); };
    const mono = (size) => { doc.setFont('courier', 'bold'); doc.setFontSize(size); };
    const lh = (size, k) => size * 0.3528 * (k || 1.32); // line height in mm
    const wrap = (text, width) => {
      const t = T(text); const fnt = doc.getFont();
      const key = `${fnt.fontName}|${fnt.fontStyle}|${doc.getFontSize()}|${width}|${t}`;
      let v = WRAP_MEMO.get(key);
      if (!v) { v = doc.splitTextToSize(t, width); if (WRAP_MEMO.size > 4000) WRAP_MEMO.clear(); WRAP_MEMO.set(key, v); }
      return v.slice();
    };
    function spaced(text, x, yy, cs, align) {
      const t = T(text);
      const w = doc.getTextWidth(t) + cs * Math.max(0, t.length - 1);
      const sx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
      doc.text(t, sx, yy, { charSpace: cs });
      return w;
    }
    let y = 0;

    // ---------------- photos and the QR
    function photoCover(url, x, yy, w, hh) {
      if (!url) return false;
      let props = null;
      try { props = doc.getImageProperties(url); } catch (_) { return false; }
      const r = props.width / props.height;
      let dw = w; let dh = hh;
      if (r > w / hh) { dh = hh; dw = hh * r; } else { dw = w; dh = w / r; }
      try {
        doc.saveGraphicsState();
        doc.rect(x, yy, w, hh, null); doc.clip(); doc.discardPath();
        doc.addImage(url, imgType(url), x - (dw - w) / 2, yy - (dh - hh) / 2, dw, dh);
        doc.restoreGraphicsState();
        return true;
      } catch (_) {
        try { doc.restoreGraphicsState(); } catch (__) { /* nothing */ }
        return false;
      }
    }
    function framedPhoto(url, x, yy, w, hh, label) {
      fill(WHITE); stroke(GOLD); doc.setLineWidth(0.7); doc.roundedRect(x - 1.6, yy - 1.6, w + 3.2, hh + 3.2, 1.6, 1.6, 'FD');
      if (photoCover(url, x, yy, w, hh)) return;
      fill(CREAM2); doc.rect(x, yy, w, hh, 'F');
      fill(LINE); doc.circle(x + w / 2, yy + hh * 0.38, w * 0.16, 'F');
      doc.ellipse(x + w / 2, yy + hh * 0.86, w * 0.3, hh * 0.2, 'F');
      fill(CREAM2); doc.rect(x, yy + hh, w, 0.1, 'F');
      sans(7.5); color(MUTED); doc.text(T(label), x + w / 2, yy + hh - 3, { align: 'center' });
    }
    function qr(x, yy, size) {
      if (typeof root.qrcode !== 'function' || !key) return false;
      try {
        const q = root.qrcode(0, 'M'); q.addData('https://' + C.linkFor(key)); q.make();
        const n = q.getModuleCount(); const cell = size / n;
        fill(WHITE); doc.roundedRect(x - 2, yy - 2, size + 4, size + 4, 1.5, 1.5, 'F');
        fill(NAVY);
        for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) doc.rect(x + k * cell, yy + r * cell, cell + 0.03, cell + 0.03, 'F');
        return true;
      } catch (_) { return false; }
    }
    function crestBox(x, yy, size, pad) {
      fill(WHITE); doc.roundedRect(x, yy, size, size, size * 0.18, size * 0.18, 'F');
      const cr = assets.crest;
      if (!cr || !cr.url) return;
      const r = cr.w && cr.h ? cr.w / cr.h : 1;
      const inner = size - 2 * pad;
      const iw = r >= 1 ? inner : inner * r; const ih = r >= 1 ? inner / r : inner;
      const tl = 0.075; const tr = 0.045; const tv = 0.03; // trim the grey bars on the picture's edges
      const sw = iw / (1 - tl - tr); const sh = ih / (1 - 2 * tv);
      const ox = x + (size - iw) / 2; const oy = yy + (size - ih) / 2;
      try {
        doc.saveGraphicsState(); doc.rect(ox, oy, iw, ih, null); doc.clip(); doc.discardPath();
        doc.addImage(cr.url, imgType(cr.url), ox - sw * tl, oy - sh * tv, sw, sh);
        doc.restoreGraphicsState();
      } catch (_) { try { doc.restoreGraphicsState(); } catch (__) { /* nothing */ } }
    }

    // ---------------- icons (drawn, so no font or image is needed)
    function icon(kind, cx, cy, r) {
      fill(NAVY); doc.circle(cx, cy, r, 'F');
      stroke(GOLD2); fill(GOLD2); doc.setLineWidth(0.45); doc.setLineCap('round'); doc.setLineJoin('round');
      const u = r / 5;
      if (kind === 'clock') {
        doc.circle(cx, cy, 3 * u, 'S'); doc.line(cx, cy, cx, cy - 2 * u); doc.line(cx, cy, cx + 1.6 * u, cy + 0.6 * u);
      } else if (kind === 'food') {
        doc.lines([[6 * u, 0], [-1 * u, 2.6 * u], [-4 * u, 0]], cx - 3 * u, cy - 0.4 * u, [1, 1], 'S', true);
        doc.line(cx - 1.2 * u, cy - 1.6 * u, cx - 0.8 * u, cy - 3 * u); doc.line(cx + 0.8 * u, cy - 1.6 * u, cx + 1.2 * u, cy - 3 * u);
      } else if (kind === 'shirt') {
        doc.lines([[1.6 * u, -0.6 * u], [1.6 * u, 0.6 * u], [1.8 * u, 1.4 * u], [-0.9 * u, 1.2 * u], [-0.9 * u, -0.6 * u], [0, 3.6 * u], [-5 * u, 0], [0, -3.6 * u], [-0.9 * u, 0.6 * u], [-0.9 * u, -1.2 * u]], cx - 1.6 * u, cy - 2.6 * u, [1, 1], 'S', true);
      } else if (kind === 'list') {
        doc.roundedRect(cx - 2.6 * u, cy - 3.2 * u, 5.2 * u, 6.4 * u, 0.6 * u, 0.6 * u, 'S');
        [-1.4, 0.2, 1.8].forEach((k) => { doc.line(cx - 1.4 * u, cy + k * u, cx + 1.6 * u, cy + k * u); });
      } else if (kind === 'paper') {
        doc.lines([[3.4 * u, 0], [1.4 * u, 1.4 * u], [0, 5 * u], [-4.8 * u, 0]], cx - 2.4 * u, cy - 3.2 * u, [1, 1], 'S', true);
        doc.line(cx - 1.2 * u, cy - 0.4 * u, cx + 1.2 * u, cy - 0.4 * u); doc.line(cx - 1.2 * u, cy + 1.2 * u, cx + 1.2 * u, cy + 1.2 * u);
      } else if (kind === 'bus') {
        doc.roundedRect(cx - 3.4 * u, cy - 2.6 * u, 6.8 * u, 4.6 * u, 0.9 * u, 0.9 * u, 'S');
        doc.line(cx - 3.4 * u, cy - 0.4 * u, cx + 3.4 * u, cy - 0.4 * u);
        doc.circle(cx - 1.8 * u, cy + 2.4 * u, 0.8 * u, 'F'); doc.circle(cx + 1.8 * u, cy + 2.4 * u, 0.8 * u, 'F');
      } else if (kind === 'kids') {
        doc.circle(cx - 1.6 * u, cy - 1.6 * u, 1.1 * u, 'F'); doc.circle(cx + 1.6 * u, cy - 1.2 * u, 0.9 * u, 'F');
        doc.roundedRect(cx - 3 * u, cy - 0.1 * u, 2.8 * u, 3 * u, 1 * u, 1 * u, 'F'); doc.roundedRect(cx + 0.4 * u, cy + 0.2 * u, 2.4 * u, 2.6 * u, 0.9 * u, 0.9 * u, 'F');
      } else if (kind === 'phone') {
        doc.roundedRect(cx - 1.9 * u, cy - 3.2 * u, 3.8 * u, 6.4 * u, 0.8 * u, 0.8 * u, 'S'); doc.circle(cx, cy + 2.2 * u, 0.35 * u, 'F');
      } else if (kind === 'check') {
        doc.lines([[1.4 * u, 1.4 * u], [3 * u, -3.2 * u]], cx - 2.2 * u, cy, [1, 1], 'S', false);
      }
      doc.setLineCap('butt'); doc.setLineJoin('miter');
    }

    // ---------------- page furniture
    function pageHeader() {
      fill(NAVY); doc.rect(0, 0, W, 17, 'F'); fill(GOLD); doc.rect(0, 17, W, 0.7, 'F');
      crestBox(M, 3, 11, 0.9);
      serif(10.5); color(WHITE); doc.text(T(schoolName), M + 15, 8.6);
      sans(7.5); color(GOLD2); doc.text(T(`Fomu ya Kujiunga na Shule ${f.year}`), M + 15, 12.8);
      sans(8.5, 'bold'); color(WHITE); doc.text(T(formNo), W - M, 8.6, { align: 'right' });
      sans(7.5); color(SOFT); doc.text(T(childShort), W - M, 12.8, { align: 'right' });
      y = 27;
    }
    const used = [];
    function newPage() { if (doc.getNumberOfPages() > 1) used.push(y); doc.addPage(); pageHeader(); }
    let pend = null; let pendRule = false; let cardKit = null; let lateList = [];
    /** Headings and rules wait for the next block, so they never sit alone at the foot of a page. */
    function ensure(space) {
      const extra = (pend ? 12.5 : 0) + (pendRule ? 6 : 0);
      if (y + space + extra > H - 20) { newPage(); pendRule = false; }
      if (pendRule) { drawRule(); pendRule = false; }
      if (pend) { drawSection(pend.num, pend.title); pend = null; }
    }
    function footers() {
      const n = doc.getNumberOfPages();
      for (let i = 1; i <= n; i++) {
        doc.setPage(i);
        stroke(GOLD); doc.setLineWidth(0.3); doc.line(M, H - 14, W - M, H - 14);
        sans(7.5); color(MUTED);
        doc.text(T(`${schoolTitle}  ·  Fomu ya Kujiunga ${f.year}  ·  ${formNo}`), M, H - 9.5);
        doc.text(T(`Ukurasa ${i} kati ya ${n}`), W - M, H - 9.5, { align: 'right' });
        if (draftMark) {
          try {
            doc.setGState(new doc.GState({ opacity: 0.07 }));
            serif(88); color(NAVY); doc.text('RASIMU', W / 2 + 8, H / 2 + 30, { align: 'center', angle: 35 });
            doc.setGState(new doc.GState({ opacity: 1, 'stroke-opacity': 1 }));
          } catch (_) { /* watermark optional */ }
        }
      }
    }
    function section(num, title) { pend = { num, title }; }
    function drawSection(num, title) {
      fill(NAVY); doc.roundedRect(M, y, IW, 10, 2.2, 2.2, 'F');
      fill(GOLD); doc.circle(M + 7, y + 5, 3.7, 'F');
      serif(11); color(NAVY); doc.text(String(num), M + 7, y + 6.35, { align: 'center' });
      serif(11.5); color(WHITE); spaced(title.toUpperCase(), M + 14, y + 6.6, 0.45);
      y += 12.5;
    }
    function goldRule() { pendRule = true; }
    function drawRule() {
      y += 1;
      stroke(GOLD); doc.setLineWidth(0.25); doc.line(M + 20, y, W / 2 - 3, y); doc.line(W / 2 + 3, y, W - M - 20, y);
      fill(GOLD); doc.lines([[1.6, -1.6], [1.6, 1.6], [-1.6, 1.6]], W / 2 - 1.6, y, [1, 1], 'F', true);
      y += 5;
    }
    const LABEL = 7.6; const VALUE = 11;
    /** A cream box of fields in two columns (full: true = whole width). photo = { url, label }. */
    function fieldsBox(cells, opts) {
      const o = opts || {};
      const list = cells.filter((x) => x && clean(x.value));
      const pad = 6; const photoW = o.photo ? 34 : 0; const photoH = o.photo ? 40 : 0;
      const innerW = IW - 2 * pad - (photoW ? photoW + 8 : 0);
      const gap = 8; const colW = (innerW - gap) / 2;
      const rows = []; let cur = [];
      list.forEach((cell) => {
        if (cell.full) { if (cur.length) rows.push(cur); cur = []; rows.push([cell]); return; }
        cur.push(cell); if (cur.length === 2) { rows.push(cur); cur = []; }
      });
      if (cur.length) rows.push(cur);
      sans(VALUE);
      const measured = rows.map((r) => {
        const cellsM = r.map((cell) => {
          const width = cell.full || r.length === 1 && cell.wideAlone ? innerW : (cell.full ? innerW : colW);
          sans(VALUE, cell.bold ? 'bold' : 'normal');
          const lines = wrap(cell.value, cell.full ? innerW : width);
          return { cell, lines, width };
        });
        const hgt = Math.max(...cellsM.map((m) => lh(LABEL) + 1.4 + m.lines.length * lh(VALUE, 1.28)));
        return { cellsM, hgt };
      });
      const rowGap = 3.5;
      const heightOf = (part, withPhoto) => {
        const content = part.reduce((acc, r) => acc + r.hgt, 0) + rowGap * Math.max(0, part.length - 1);
        return Math.max(content + 2 * pad, withPhoto && photoH ? photoH + 2 * pad + 2 : 0);
      };
      const drawPart = (part, withPhoto) => {
        const boxH = heightOf(part, withPhoto);
        fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, IW, boxH, 3, 3, 'FD');
        let yy = y + pad + 2.2;
        part.forEach((r) => {
          r.cellsM.forEach((m, i) => {
            const x = M + pad + (i === 1 ? colW + gap : 0);
            sans(LABEL); color(MUTED); doc.text(T(m.cell.label), x, yy);
            sans(VALUE, m.cell.bold ? 'bold' : 'normal'); color(m.cell.color || INK);
            doc.text(m.lines, x, yy + lh(LABEL) + 1.6, { lineHeightFactor: 1.28 });
          });
          yy += r.hgt + rowGap;
        });
        if (withPhoto && o.photo) framedPhoto(o.photo.url, W - M - pad - photoW, y + pad + 1, photoW, photoH, o.photo.label);
        y += boxH + 5;
      };
      // A box that does not fit is split between two rows (at least 2 rows on each side), so the page
      // is used instead of leaving a gap; the photo stays with the first part.
      let rest = measured; let first = true;
      while (rest.length) {
        const whole = heightOf(rest, first);
        const room = H - 20 - y - (pend ? 12.5 : 0) - (pendRule ? 6 : 0);
        let k = 0;
        if (whole + 4 > room && rest.length >= 4) {
          for (let n = rest.length - 2; n >= 2; n--) if (heightOf(rest.slice(0, n), first) + 3 <= room) { k = n; break; }
        }
        if (k) {
          ensure(heightOf(rest.slice(0, k), first) + 3);
          drawPart(rest.slice(0, k), first);
          newPage();
          rest = rest.slice(k); first = false;
          continue;
        }
        ensure(whole + 4);
        drawPart(rest, first);
        rest = [];
      }
    }
    function para(text, opts) {
      const o = opts || {};
      sans(o.size || 10.5, o.weight); color(o.color || INK);
      const lines = wrap(text, o.width || IW);
      const hh = lines.length * lh(o.size || 10.5, o.k || 1.42);
      ensure(hh + 2);
      doc.text(lines, o.x || M, y + lh(o.size || 10.5) * 0.75, { lineHeightFactor: o.k || 1.42 });
      y += hh + (o.after === undefined ? 2.5 : o.after);
    }
    function chip(text, x, yy, opts) {
      const o = opts || {};
      sans(o.size || 10, 'bold');
      const w = doc.getTextWidth(T(text)) + 10;
      fill(o.bg || GOLD2); doc.roundedRect(x, yy, w, 8, 4, 4, 'F');
      color(o.fg || NAVY); doc.text(T(text), x + w / 2, yy + 5.4, { align: 'center' });
      return w;
    }

    // =========================================================== page 1: the cover
    fill(NAVY); doc.rect(0, 0, W, 106, 'F');
    try {
      doc.setGState(new doc.GState({ opacity: 0.07, 'stroke-opacity': 0.07 }));
      stroke(WHITE); doc.setLineWidth(0.35);
      for (let k = -110; k < W; k += 7) doc.line(k, 106, k + 106, 0);
      doc.setGState(new doc.GState({ opacity: 1, 'stroke-opacity': 1 }));
    } catch (_) { /* texture optional */ }
    fill(GOLD); doc.rect(0, 106, W, 1.4, 'F');
    crestBox(W / 2 - 17, 13, 34, 2.4);
    serif(22); color(WHITE); spaced(schoolName, W / 2, 61, 0.35, 'center');
    sans(8.6); color(SOFT);
    const regNo = String(s.reg || '').replace(/^REG\.?\s*NO\.?\s*/i, '');
    const box = String(s.box || '').replace(/^P\.?\s*O\.?\s*Box/i, 'S.L.P.');
    doc.text(T([regNo ? `Namba ya usajili ${regNo}` : '', box].filter(Boolean).join('   ·   ')), W / 2, 68, { align: 'center' });
    doc.text(T([(s.phones || []).length ? `Simu ${(s.phones || []).join(' / ')}` : '', s.email ? `Barua pepe ${s.email}` : ''].filter(Boolean).join('   ·   ')), W / 2, 73, { align: 'center' });
    stroke(GOLD); doc.setLineWidth(0.6); doc.line(W / 2 - 42, 81, W / 2 - 4, 81); doc.line(W / 2 + 4, 81, W / 2 + 42, 81);
    fill(GOLD); doc.lines([[2, -2], [2, 2], [-2, 2]], W / 2 - 2, 81, [1, 1], 'F', true);
    serif(15); color(GOLD2); spaced(`FOMU YA KUJIUNGA NA SHULE ${f.year}`, W / 2, 93.5, 1.1, 'center');

    // child name, class/year chips
    y = 126;
    serif(childName.length > 26 ? 22 : 26); color(NAVY); doc.text(T(childName), W / 2, y, { align: 'center' });
    sans(10, 'bold');
    const chipA = clsText; const chipB = `Mwaka ${f.year}`;
    const wA = doc.getTextWidth(T(chipA)) + 10; const wB = doc.getTextWidth(T(chipB)) + 10;
    let cx0 = W / 2 - (wA + wB + 5) / 2;
    cx0 += chip(chipA, cx0, y + 6) + 5; chip(chipB, cx0, y + 6);

    // the identity card: photo, form number, parent, QR
    const cardY = 152; const cardH = 66;
    fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, cardY, IW, cardH, 4, 4, 'FD');
    framedPhoto(assets.child, M + 9, cardY + 9, 48, 48, 'Picha ya mtoto');
    const midX = M + 70;
    sans(LABEL); color(MUTED); doc.text('Namba ya fomu', midX, cardY + 13);
    sans(15, 'bold'); color(NAVY); spaced(approved ? formNo : 'Bado haijatolewa', midX, cardY + 20.5, approved ? 0.4 : 0);
    sans(LABEL); color(MUTED); doc.text('Mzazi au mlezi', midX, cardY + 31);
    sans(VALUE); color(INK); doc.text(wrap(parentName || 'Haijajazwa', 62).slice(0, 2), midX, cardY + 37);
    sans(LABEL); color(MUTED); doc.text(approved ? 'Imethibitishwa tarehe' : 'Hali ya fomu', midX, cardY + 48);
    sans(VALUE); color(INK); doc.text(T(approved ? (dayWords(f.decidedAt || (d.office || {}).approvedAt) || 'Imethibitishwa') : 'Inasubiri uthibitisho wa malipo'), midX, cardY + 54);
    const qrSize = 34; const qrX = W - M - 9 - qrSize;
    if (qr(qrX, cardY + 10, qrSize)) {
      sans(7); color(MUTED); doc.text(wrap('Skani kufungua fomu hii mtandaoni', qrSize + 6), qrX + qrSize / 2, cardY + 51.5, { align: 'center' });
    }

    // the stamp
    const stampY = 228;
    const stampCol = approved ? GREEN : GREY;
    const stampText = approved ? 'IMETHIBITISHWA' : 'RASIMU';
    serif(19); const stW = doc.getTextWidth(stampText) + 2.2 * (stampText.length - 1) + 26;
    fill(approved ? GREENL : [240, 240, 243]); stroke(stampCol); doc.setLineWidth(1.1);
    doc.roundedRect(W / 2 - stW / 2, stampY, stW, 22, 3, 3, 'FD');
    doc.setLineWidth(0.35); doc.roundedRect(W / 2 - stW / 2 + 1.8, stampY + 1.8, stW - 3.6, 18.4, 2, 2, 'S');
    color(stampCol); serif(19); spaced(stampText, W / 2, stampY + 11.2, 2.2, 'center');
    sans(8); doc.text(T(approved ? `Malipo ya fomu yamethibitishwa na ofisi ya ${info.shortName}` : 'Fomu hii bado haijathibitishwa na ofisi'), W / 2, stampY + 17.2, { align: 'center' });

    // key facts
    const chosen = planInfo(fees, plan, ch.plan);
    const facts = [
      ['Mpango wa ada', chosen ? chosen.title : 'Haujachaguliwa'],
      ['Usafiri wa shule', ch.transport === 'yes' ? (clean(ch.stop) ? `Ndiyo, ${clean(ch.stop)}` : 'Ndiyo') : ch.transport === 'no' ? 'Hapana' : 'Haijajazwa'],
      ['Ada ya fomu', approved ? `${money(s.fee)}, imelipwa` : `${money(s.fee)}, inasubiri`],
    ];
    const fw = (IW - 10) / 3;
    facts.forEach(([label, value], i) => {
      const x = M + i * (fw + 5);
      fill(WHITE); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(x, 258, fw, 20, 2.5, 2.5, 'FD');
      fill(GOLD); doc.rect(x + 6, 262, 8, 0.7, 'F');
      sans(LABEL); color(MUTED); doc.text(T(label), x + 6, 267);
      let fs0 = 12; serif(fs0); while (fs0 > 9 && doc.getTextWidth(T(value)) > fw - 10) { fs0 -= 0.5; serif(fs0); }
      color(NAVY); doc.text(T(value), x + 6, 273.5);
    });

    // =========================================================== letter and school information
    newPage();
    section(1, `Karibu ${info.shortName.replace(/ Arusha$/, '')}`, 60);
    {
      const pad = 7;
      sans(10.5);
      const paras = info.letter(f.year, clean(c.first) || 'mwanao').map((t) => wrap(t, IW - 2 * pad));
      const bodyH = paras.reduce((a, l) => a + l.length * lh(10.5, 1.45) + 3, 0);
      const boxH = 10 + bodyH + 20;
      ensure(boxH + 4);
      fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, IW, boxH, 3, 3, 'FD');
      fill(GOLD); doc.rect(M, y + 6, 1.2, boxH - 12, 'F');
      let yy = y + pad + 3;
      serif(12.5); color(NAVY); doc.text('Ndugu mzazi au mlezi,', M + pad, yy); yy += 7;
      sans(10.5); color(INK);
      paras.forEach((l) => { doc.text(l, M + pad, yy, { lineHeightFactor: 1.45 }); yy += l.length * lh(10.5, 1.45) + 3; });
      yy += 1;
      sans(10); color(MUTED); doc.text('Kwa niaba ya Uongozi,', M + pad, yy); yy += 5.5;
      serif(12); color(NAVY); doc.text(T(info.shortName), M + pad, yy);
      y += boxH + 6;
    }
    section(2, 'Mambo muhimu kuhusu shule', 50);
    {
      const gap = 6; const cw = (IW - gap) / 2; const pad = 5.5;
      const cardHeight = (card, width) => {
        if (card.columns) {
          const colW = (width - 2 * pad - 6) / 2;
          sans(9.3);
          const hh = Math.max(...card.columns.map((col) => col.lines.reduce((a, l) => a + wrap(l, colW - 4).length * lh(9.3, 1.3) + 1.2, 0)));
          return 17 + 6 + hh + 13;
        }
        sans(9.3);
        const hh = card.lines.reduce((a, l) => a + wrap(l, width - 2 * pad - 4).length * lh(9.3, 1.32) + 1.6, 0);
        return 17 + hh + 3;
      };
      const drawCard = (card, x, yy, width, height) => {
        fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(x, yy, width, height, 3, 3, 'FD');
        icon(card.icon, x + pad + 4.2, yy + pad + 4.2, 4.6);
        serif(12); color(NAVY); doc.text(T(card.title), x + pad + 12, yy + pad + 5.6);
        let ly = yy + 17.5;
        if (card.columns) {
          const colW = (width - 2 * pad - 6) / 2;
          card.columns.forEach((col, i) => {
            const cx = x + pad + i * (colW + 6);
            sans(8.2, 'bold'); color(GOLD); spaced(col.title.toUpperCase(), cx, ly, 0.5);
            let cy = ly + 5.5;
            col.lines.forEach((l) => {
              fill(GOLD); doc.circle(cx + 0.9, cy - 1.1, 0.65, 'F');
              sans(9.3); color(INK); const ls = wrap(l, colW - 4); doc.text(ls, cx + 3.5, cy, { lineHeightFactor: 1.3 }); cy += ls.length * lh(9.3, 1.3) + 1.2;
            });
          });
          if (fees && fees.atSchool && fees.atSchool.length) {
            const by = yy + height - 10.5;
            stroke(LINE); doc.setLineWidth(0.25); doc.line(x + pad, by - 3, x + width - pad, by - 3);
            sans(7.6); color(MUTED); doc.text('Bei shuleni:', x + pad, by + 1.5);
            let bx = x + pad + 17;
            fees.atSchool.forEach((it) => {
              const lab = `${it.label.replace(/ \(.*\)$/, '').replace('Tracksuit na fulana zenye nembo ya shule', 'Tracksuit na fulana')} ${money(it.amount)}`;
              sans(7.8, 'bold'); const w = doc.getTextWidth(T(lab)) + 6;
              fill(WHITE); stroke(LINE); doc.roundedRect(bx, by - 2.6, w, 6, 3, 3, 'FD');
              color(NAVY); doc.text(T(lab), bx + 3, by + 1.5); bx += w + 3;
            });
          }
          return;
        }
        card.lines.forEach((l) => {
          fill(GOLD); doc.circle(x + pad + 0.9, ly - 1.1, 0.65, 'F');
          sans(9.3); color(INK); const ls = wrap(l, width - 2 * pad - 4); doc.text(ls, x + pad + 3.5, ly, { lineHeightFactor: 1.32 }); ly += ls.length * lh(9.3, 1.32) + 1.6;
        });
      };
      // wide cards take the whole width; the others go two by two
      const drawCards = (list) => {
        const cards = list.slice();
        while (cards.length) {
          const a = cards.shift();
          if (a.wide) {
            const hgt = cardHeight(a, IW); ensure(hgt + 4); drawCard(a, M, y, IW, hgt); y += hgt + gap; continue;
          }
          const b = cards.length && !cards[0].wide ? cards.shift() : null;
          const hgt = b ? Math.max(cardHeight(a, cw), cardHeight(b, cw)) : cardHeight(a, IW);
          ensure(hgt + 4);
          drawCard(a, M, y, b ? cw : IW, hgt);
          if (b) drawCard(b, M + cw + gap, y, cw, hgt);
          y += hgt + gap;
        }
      };
      lateList = (lateCards || []).slice();
      cardKit = { drawCards };
      drawCards(info.cards.filter((cd) => !lateList.includes(cd.title)));
    }

    // =========================================================== the child and the parent
    section(3, 'Taarifa za mtoto', 60);
    const age = C.ageOn(c.dob, f.year);
    const gender = c.gender === 'M' ? 'Mvulana' : c.gender === 'F' ? 'Msichana' : '';
    fieldsBox([
      { label: 'Jina kamili', value: childName, full: true, bold: true },
      { label: 'Darasa atakaloanza', value: `${clsText}, mwaka ${f.year}` },
      { label: 'Jinsia', value: gender || 'Haijajazwa' },
      { label: 'Tarehe ya kuzaliwa', value: dayWords(c.dob) || 'Haijajazwa' },
      { label: 'Umri', value: age !== null ? `Miaka ${age} (tarehe 1 Januari ${f.year})` : '' },
      { label: 'Mahali alipozaliwa', value: clean(c.birthPlace) },
      { label: 'Namba ya cheti cha kuzaliwa', value: clean(c.birthCert) },
      { label: 'Makazi', value: clean(c.residence) || 'Haijajazwa' },
      { label: 'Dini', value: clean(c.religion) },
      { label: 'Shule aliyotoka', value: clean(c.prevSchool) ? `${clean(c.prevSchool)}${clean(c.prevClass) ? ` (${/^\d+$/.test(clean(c.prevClass)) ? 'Darasa la ' + clean(c.prevClass) : clean(c.prevClass)})` : ''}` : '' },
    ], { photo: { url: assets.child, label: 'Picha ya mtoto' } });
    goldRule();
    section(4, 'Afya ya mtoto', 24);
    {
      const has = h.has === 'yes';
      const masked = h.has === undefined && f.healthHidden;
      const text = masked ? 'Taarifa za afya zinatunzwa na ofisi kwa siri.'
        : has ? `Mtoto ana tatizo la kiafya au la chakula: ${(sentence(h.problem).replace(/^./, (ch0) => ch0.toLowerCase())) || 'halijaelezwa.'}`
        : h.has === 'no' ? 'Mtoto hana tatizo la kiafya wala la chakula.' : 'Haijajazwa.';
      const cells = [{ label: 'Hali ya afya', value: text, full: true }];
      if (has) cells.push({ label: 'Cheti cha daktari', value: f.files && f.files.medical ? 'Cheti cha daktari kimeambatishwa; kinatunzwa na ofisi kwa siri.' : 'Cheti cha daktari bado hakijaambatishwa; tafadhali kilete siku ya kuripoti.', full: true });
      fieldsBox(cells);
    }
    goldRule();
    section(5, 'Mzazi au mlezi', 60);
    {
      const pAge = p.dob ? C.ageOn(p.dob, f.year) : null;
      const phone = clean(f.phone) ? C.localPhone(String(f.phone).replace(/\D/g, '')) || clean(f.phone) : clean(f.phoneMasked);
      fieldsBox([
        { label: 'Jina kamili', value: parentName || 'Haijajazwa', full: true, bold: true },
        { label: 'Uhusiano na mtoto', value: (C.RELATIONS || {})[p.relation] || 'Haijajazwa' },
        { label: p.dob ? 'Tarehe ya kuzaliwa' : 'Umri', value: p.dob ? `${dayWords(p.dob)}${pAge !== null ? ` (miaka ${pAge})` : ''}` : (Number(p.age) > 0 ? `Miaka ${Number(p.age)}` : 'Haijajazwa') },
        { label: 'Namba ya simu', value: phone || 'Haijajazwa' },
        { label: 'Simu nyingine', value: clean(p.phone2) },
        { label: 'Makazi', value: clean(p.residence) || 'Haijajazwa' },
        { label: 'Kazi', value: clean(p.occupation) },
        { label: 'Mwenyekiti wa mtaa au mtendaji', value: clean(p.chairman) || 'Haijajazwa' },
        { label: 'Barua pepe', value: clean(p.email) },
        { label: 'Namba ya NIDA', value: clean(p.nida) },
        clean(p2.first) ? (() => {
          const rel = (C.RELATIONS || {})[p2.relation];
          const ph = clean(p2.phone) ? C.localPhone(String(p2.phone).replace(/\D/g, '')) || clean(p2.phone) : '';
          return { label: 'Mzazi au mlezi wa pili', full: true,
            value: `${clean([p2.first, p2.last].join(' '))}${rel ? ` (${rel.toLowerCase()})` : ''}${ph ? `, simu ${ph}` : ''}.` };
        })() : null,
      ], { photo: { url: assets.parent, label: 'Picha ya mzazi' } });
    }

    // =========================================================== fees, transport and payment
    goldRule();
    section(6, `Ada ya ${C.classSw(f.cls) || 'darasa'} ${f.year}`, 90);
    if (!plan) {
      fieldsBox([{ label: 'Ada', value: `Ada za mwaka ${f.year} zitatangazwa na shule hivi karibuni.`, full: true }]);
    } else {
      const allowed = C.allowedPlans(f.cls).filter((id) => id !== ch.plan);
      const others = allowed.map((id) => planInfo(fees, plan, id)).filter(Boolean);
      const pad = 7; const innerW = IW - 2 * pad;
      sans(10.5);
      const chosenLines = chosen ? wrap(chosen.text, innerW) : wrap('Mpango wa ada haujachaguliwa bado. Chagua mmoja kati ya mipango iliyoorodheshwa hapa chini.', innerW);
      const tlH = chosen ? (chosen.months ? 22 : (chosen.points && chosen.points.length > 1 ? 26 : 0)) : 0;
      const notes = [];
      if (plan.graduation) notes.push(`Ada inajumuisha gharama ya mahafali (${money(plan.graduation)}) na vitabu vinavyopatikana shuleni (hadi vitatu).`);
      if (plan.reduced && fees.reducedNote) notes.push(`Ada ya ${C.classSw(f.cls)} kwa mwaka ${f.year} tayari imepunguzwa.`);
      if (plan.exam && fees.examNote) notes.push(sentence(fees.examNote));
      // card A: the chosen plan with its timeline
      const boxA = 9 + 9 + chosenLines.length * lh(10.5, 1.4) + 3 + tlH + 3;
      ensure(boxA + 4);
      let top = y;
      fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, top, IW, boxA, 3, 3, 'FD');
      let yy = top + pad + 2;
      sans(LABEL); color(MUTED); doc.text(T(`Mpango uliouchagua · ${clsText}`), M + pad, yy);
      if (chosen) {
        serif(18); color(NAVY); doc.text(T(chosen.title), M + pad, yy + 8);
        sans(LABEL); color(MUTED); doc.text('Jumla ya mwaka', W - M - pad, yy, { align: 'right' });
        serif(18); color(GOLD); doc.text(T(money(chosen.total)), W - M - pad, yy + 8, { align: 'right' });
      }
      yy += 15;
      sans(10.5); color(INK); doc.text(chosenLines, M + pad, yy, { lineHeightFactor: 1.4 });
      yy += chosenLines.length * lh(10.5, 1.4) + 3;
      if (chosen && chosen.months) {
        const cw = innerW / 12;
        chosen.months.forEach((mo, i) => {
          const x = M + pad + i * cw;
          const free = !mo.amount;
          fill(free ? CREAM2 : (mo.amount > (chosen.months[1] || {}).amount ? GOLDL : WHITE)); stroke(LINE); doc.setLineWidth(0.25);
          doc.roundedRect(x + 0.6, yy, cw - 1.2, 15, 1.5, 1.5, 'FD');
          sans(7.6, 'bold'); color(NAVY); doc.text(mo.label, x + cw / 2, yy + 5, { align: 'center' });
          sans(free ? 6.8 : 7.2, free ? 'normal' : 'bold'); color(free ? MUTED : INK);
          doc.text(free ? 'Hakuna' : Number(mo.amount).toLocaleString('en-US'), x + cw / 2, yy + 11, { align: 'center' });
        });
      } else if (chosen && chosen.points && chosen.points.length > 1) {
        const pts = chosen.points; const n = pts.length;
        const seg = innerW / n; const ly = yy + 6;
        stroke(GOLD); doc.setLineWidth(0.6);
        if (n > 1) doc.line(M + pad + seg / 2, ly, M + pad + innerW - seg / 2, ly);
        pts.forEach((pt, i) => {
          const x = M + pad + seg * i + seg / 2;
          fill(WHITE); stroke(GOLD); doc.setLineWidth(0.6); doc.circle(x, ly, 2.6, 'FD');
          fill(GOLD); doc.circle(x, ly, 1.1, 'F');
          sans(8, 'bold'); color(NAVY); doc.text(T(pt.title), x, ly - 3.8, { align: 'center' });
          sans(8.8, 'bold'); color(INK); doc.text(T(money(pt.amount)), x, ly + 7, { align: 'center' });
          sans(7.4); color(MUTED); doc.text(wrap(pt.when, seg - 3), x, ly + 11, { align: 'center', lineHeightFactor: 1.2 });
        });
      }
      y = top + boxA + 5;
      // card B: the other plans this class may use, and the notes
      if (others.length || notes.length) {
        // same steps as the drawing below: the last line's baseline plus the bottom padding
        let endRel = pad + 1; let tail = 0;
        if (others.length) { endRel += 5.5; others.forEach((o) => { sans(9.3); endRel += 4.6 + wrap(o.text, innerW - 6).length * lh(9.3, 1.3) + 2.9; }); tail = lh(9.3, 1.3) + 2.9; }
        if (notes.length) { if (others.length) endRel += 3.5; notes.forEach((n) => { sans(9); endRel += wrap(n, innerW - 6).length * lh(9, 1.3) + 1.5; }); tail = lh(9, 1.3) + 1.5; }
        const boxB = endRel - tail + pad - 0.5;
        ensure(boxB + 4);
        top = y;
        fill(WHITE); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, top, IW, boxB, 3, 3, 'FD');
        yy = top + pad + 1;
        if (others.length) {
          sans(LABEL); color(MUTED); doc.text(T(`Mipango mingine inayoruhusiwa kwa ${C.classSw(f.cls)}`), M + pad, yy);
          yy += 5.5;
          others.forEach((o) => {
            sans(9.6, 'bold'); color(NAVY); doc.text(T(o.title), M + pad, yy);
            sans(9.6, 'bold'); color(GOLD); doc.text(T(money(o.total)), W - M - pad, yy, { align: 'right' });
            yy += 4.6;
            sans(9.3); color(INK); const l = wrap(o.text, innerW - 6); doc.text(l, M + pad, yy, { lineHeightFactor: 1.3 });
            yy += l.length * lh(9.3, 1.3) + 2.9;
          });
        }
        if (notes.length) {
          if (others.length) { yy += 0.5; stroke(LINE); doc.setLineWidth(0.25); doc.line(M + pad, yy - 3, W - M - pad, yy - 3); yy += 3; }
          notes.forEach((n) => {
            fill(GOLD); doc.circle(M + pad + 0.9, yy - 1.1, 0.65, 'F');
            sans(9); color(MUTED); const l = wrap(n, innerW - 6); doc.text(l, M + pad + 3.5, yy, { lineHeightFactor: 1.3 }); yy += l.length * lh(9, 1.3) + 1.5;
          });
        }
        y = top + boxB + 5;
      }
      const rem = root.SomapAdaCore.remedialFor(fees, C.canonClass(f.cls));
      if (rem) {
        const pts = rem.amounts.map((a, i) => ({ title: `Mkupuo ${i + 1}`, amount: a, when: (rem.windows[i] || {}).text || '' }));
        sans(9.3);
        const text = `Masomo ya ziada (remedial) kwa Darasa la 4, la 6 na la 7: ${money(rem.perMonth)} kwa mwezi, yanalipwa kwa mikupuo 4 nje ya ada. Jumla ${money(rem.total)} kwa mwaka. Inachukua nafasi ya michango ya mitihani ya pamoja na ya karatasi, na haijumuishwi kwenye ada.`;
        const l = wrap(text, IW - 14);
        const hh = 9 + 4 + l.length * lh(9.3, 1.32) + 28;
        ensure(hh + 4);
        fill(WHITE); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, IW, hh, 3, 3, 'FD');
        serif(12); color(NAVY); doc.text('Remedial', M + 7, y + 8.5);
        serif(12); color(GOLD); doc.text(T(money(rem.total)), W - M - 7, y + 8.5, { align: 'right' });
        sans(9.3); color(INK); doc.text(l, M + 7, y + 14.5, { lineHeightFactor: 1.32 });
        let ty = y + 14.5 + l.length * lh(9.3, 1.32) + 8.5;
        const seg = (IW - 14) / 4;
        stroke(GOLD); doc.setLineWidth(0.5); doc.line(M + 7 + seg / 2, ty, M + 7 + seg * 3.5, ty);
        pts.forEach((pt, i) => {
          const x = M + 7 + seg * i + seg / 2;
          fill(WHITE); stroke(GOLD); doc.circle(x, ty, 2.2, 'FD'); fill(GOLD); doc.circle(x, ty, 0.9, 'F');
          sans(7.6, 'bold'); color(NAVY); doc.text(T(pt.title), x, ty - 3.6, { align: 'center' });
          sans(8.4, 'bold'); color(INK); doc.text(T(money(pt.amount)), x, ty + 6.4, { align: 'center' });
          sans(7.2); color(MUTED); doc.text(T(pt.when), x, ty + 10.4, { align: 'center' });
        });
        y += hh + 5;
      }
      if (info.motto) { ensure(10); serif(10.5); color(GOLD); spaced(info.motto, W / 2, y + 3, 0.5, 'center'); y += 9; }
    }
    goldRule();
    section(7, 'Usafiri wa shule', 26);
    {
      const bands = (fees && fees.transport && fees.transport.bands) || [];
      const stop = clean(ch.stop);
      const band = stop ? bands.find((b) => b.stops.some((st) => st.toLowerCase() === stop.toLowerCase())) : null;
      const cells = [];
      if (ch.transport === 'yes') {
        cells.push({ label: 'Usafiri', value: 'Mtoto atatumia usafiri wa shule.', full: true });
        cells.push({ label: 'Kituo', value: band ? `${stop}. Nauli ni ${money(band.amount)} kwa mwezi, inalipwa NMB.` : `${stop || 'Haijajazwa'} (kitathibitishwa na ofisi). Nauli itategemea umbali wa kituo.`, full: true });
      } else if (ch.transport === 'no') {
        const min = bands.length ? Math.min(...bands.map((b) => b.amount)) : 0;
        cells.push({ label: 'Usafiri', value: `Mtoto hatatumia usafiri wa shule.${min ? ` Ukiuhitaji baadaye, wasiliana na ofisi; nauli ni kuanzia ${money(min)} kwa mwezi.` : ''}`, full: true });
      } else {
        cells.push({ label: 'Usafiri', value: 'Haijajazwa.', full: true });
      }
      if (clean(ch.notes)) cells.push({ label: 'Maelezo ya ziada ya mzazi', value: sentence(ch.notes), full: true });
      fieldsBox(cells);
    }
    goldRule();
    section(8, 'Malipo kupitia NMB', 60);
    {
      const b = s.bank || {};
      const hh = 60;
      ensure(hh + 30);
      fill(NAVY); doc.roundedRect(M, y, IW, hh, 4, 4, 'F');
      sans(8, 'bold'); color(GOLD2); spaced(`${String(b.bank || 'NMB PLC').toUpperCase()}  ·  AKAUNTI YA SHULE`, M + 9, y + 10, 0.6);
      sans(LABEL); color(SOFT); doc.text('Namba ya akaunti', M + 9, y + 18);
      mono(24); color(WHITE); spaced(b.accountNumber || '', M + 9, y + 28, 1.2);
      sans(LABEL); color(SOFT); doc.text('Jina la akaunti', M + 9, y + 36);
      sans(11.5, 'bold'); color(WHITE); doc.text(T(b.accountName || ''), M + 9, y + 42);
      // side panel: what goes into this account
      const px = M + 116; const pw = IW - 116 - 7;
      fill([28, 46, 92]); doc.roundedRect(px, y + 8, pw, 32, 2.5, 2.5, 'F');
      let py = y + 15;
      [`Ada, usafiri na remedial hulipwa kwenye akaunti hii.`, 'Shule haipokei fedha taslimu (cash).'].forEach((t) => {
        fill(GOLD); doc.circle(px + 5, py - 1.1, 0.75, 'F');
        sans(8.6); color(WHITE); const l = wrap(t, pw - 12); doc.text(l, px + 8, py, { lineHeightFactor: 1.35 });
        py += l.length * lh(8.6, 1.35) + 3;
      });
      fill(GOLD); doc.roundedRect(M + 7, y + hh - 13, IW - 14, 7.5, 3.75, 3.75, 'F');
      sans(9.4, 'bold'); color(NAVY); doc.text('Andika jina la mtoto (si la mzazi) kwenye slip ya benki.', W / 2, y + hh - 8, { align: 'center' });
      y += hh + 5;
      const paid = approved
        ? `Ada ya fomu (${money(s.fee)}) imelipwa tarehe ${dayWords(f.paidDate) || dayWords(f.decidedAt) || 'iliyothibitishwa'}. Namba ya kumbukumbu ya NMB: ${clean(f.nmbRef) || 'Haijajazwa'}.`
        : clean(f.nmbRef)
          ? `Ada ya fomu (${money(s.fee)}): namba ya kumbukumbu ${clean(f.nmbRef)}${f.paidDate ? `, tarehe ${dayWords(f.paidDate)}` : ''}. Inasubiri uthibitisho wa ofisi.`
          : `Ada ya fomu ni ${money(s.fee)}. Lipa NMB kwa jina la mtoto, kisha weka namba ya kumbukumbu kwenye fomu yako mtandaoni.`;
      sans(10.5, 'bold');
      const l = wrap(paid, IW - 24);
      const bh = 8 + l.length * lh(10.5, 1.35) + 2;
      fill(approved ? GREENL : CREAM); stroke(approved ? [170, 214, 192] : LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, IW, bh, 3, 3, 'FD');
      if (approved) { fill(GREEN); doc.circle(M + 8, y + bh / 2, 3.6, 'F'); stroke(WHITE); doc.setLineWidth(0.7); doc.setLineCap('round'); doc.lines([[1.2, 1.2], [2.4, -2.6]], M + 6.2, y + bh / 2, [1, 1], 'S', false); doc.setLineCap('butt'); }
      color(approved ? GREEN : INK); sans(10.5, 'bold'); doc.text(l, M + 16, y + 6.8, { lineHeightFactor: 1.35 });
      y += bh + 5;
    }

    // =========================================================== pledge and office
    goldRule();
    section(9, 'Kiapo cha mzazi au mlezi', 70);
    {
      const pad = 7;
      const who = parentName || 'mzazi au mlezi';
      const text = `Mimi, ${who}, mzazi au mlezi wa ${childName}, nimeridhia mwanangu kujiunga na ${schoolTitle}. Ninathibitisha kuwa taarifa nilizojaza kwenye fomu hii ni za kweli. Naahidi kufuata kanuni za shule, kulipa ada kwa wakati kupitia NMB, na kushirikiana na walimu katika malezi na masomo ya mtoto.`;
      sans(10.8);
      const l = wrap(text, IW - 2 * pad);
      const accepted = d.pledge === true || d.pledgeAt;
      // The parent signs the pledge on reporting day, in the office box below (one signing place).
      const boxH = pad + l.length * lh(10.8, 1.42) + 8 + 1 + pad;
      ensure(boxH + 4);
      fill(CREAM); stroke(LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, IW, boxH, 3, 3, 'FD');
      let yy = y + pad + 3;
      sans(10.8); color(INK); doc.text(l, M + pad, yy, { lineHeightFactor: 1.42 });
      yy += l.length * lh(10.8, 1.42) + 4;
      sans(9.8, 'bold'); color(accepted ? GREEN : MUTED);
      doc.text(T(accepted ? `Mzazi amekubali kiapo hiki mtandaoni${d.pledgeAt ? ` tarehe ${dayWords(d.pledgeAt)}` : ''}.` : 'Kiapo bado hakijakubaliwa.'), M + pad, yy);
      y += boxH + 6;
    }
    // school cards placed here to fill the last pages (in their usual order)
    if (lateList.length && cardKit) cardKit.drawCards(info.cards.filter((cd) => lateList.includes(cd.title)).map((cd) => ({ ...cd, wide: true })));
    goldRule();
    section(10, 'Kwa matumizi ya ofisi');
    {
      const pad = 9; const tw = IW - 2 * pad;
      const o = d.office || {};
      const hd = f.head || null;
      const decided = hd && (hd.decision === 'kubaliwa' || hd.decision === 'kataliwa');
      const conf = approved
        ? `Malipo ya fomu yamethibitishwa na ${clean(o.approverName) || 'ofisi'}${clean(o.approverTitle) ? ` (${clean(o.approverTitle)})` : ''} tarehe ${dayWords(f.decidedAt || o.approvedAt) || 'iliyoandikwa kwenye mfumo'}. Namba ya fomu ni ${formNo}.`
        : 'Malipo ya fomu bado hayajathibitishwa.';
      sans(10.5); const cl = wrap(conf, tw);
      const remark = [decided
        ? `${hd.decision === 'kubaliwa' ? 'Nimeridhia' : 'Sijaridhia'} ${childName} asajiliwe katika ${info.shortName}.`
        : `Nimeridhia / Sijaridhia ${childName} asajiliwe katika ${info.shortName}.`];
      if (decided && clean(hd.remark)) remark.push(sentence(hd.remark));
      sans(10.2); const written = []; remark.forEach((t) => written.push(...wrap(t, tw)));
      const checks = ['Nakala ya cheti cha kuzaliwa', 'Picha za pasipoti za mzazi au mlezi',
        clean(c.prevSchool) ? 'Barua ya uhamisho' : 'Madaftari na faili la mitihani',
        h.has === 'yes' ? 'Cheti cha daktari' : 'Vitabu kama ilivyoelekezwa',
        'Malipo ya kwanza ya ada (NMB)', 'Sare kamili za shule'];
      const lineGap = 9.5; const checkRow = 7.5;
      const fixedH = 13 + 5.5 + cl.length * lh(10.5, 1.35) + 7 + 9 + 6 + 8 + Math.ceil(checks.length / 2) * checkRow + 6 + 15 + 45 + 4;
      let nLines = Math.max(3, written.length + 1);
      ensure(fixedH + nLines * lineGap + 20);
      const room = H - 20 - 26 - y - fixedH;
      nLines = Math.max(nLines, Math.min(8, Math.floor(room / lineGap)));
      const boxH = fixedH + nLines * lineGap;
      const top = y;
      fill(WHITE); stroke(NAVY); doc.setLineWidth(0.9); doc.roundedRect(M, top, IW, boxH, 3.5, 3.5, 'FD');
      stroke(GOLD); doc.setLineWidth(0.3); doc.roundedRect(M + 2, top + 2, IW - 4, boxH - 4, 2.5, 2.5, 'S');
      let yy = top + 13;
      sans(LABEL); color(MUTED); doc.text('Uthibitisho wa malipo ya fomu', M + pad, yy);
      sans(10.5); color(approved ? GREEN : INK); doc.text(cl, M + pad, yy + 5.5, { lineHeightFactor: 1.35 });
      yy += 5.5 + cl.length * lh(10.5, 1.35) + 7;
      sans(LABEL); color(MUTED); doc.text('Maoni ya Mkuu wa Shule', M + pad, yy);
      yy += 9;
      for (let i = 0; i < nLines; i++) {
        stroke(LINE); doc.setLineWidth(0.3); doc.line(M + pad, yy + 1.6, W - M - pad, yy + 1.6);
        if (written[i]) { sans(10.2); color(decided || i === 0 ? INK : MUTED); doc.text(written[i], M + pad, yy); }
        yy += lineGap;
      }
      yy += 6;
      sans(LABEL); color(MUTED); doc.text('Ukaguzi siku ya kuripoti (weka alama ya vema)', M + pad, yy);
      yy += 8;
      const half = tw / 2;
      checks.forEach((t, i) => {
        const x = M + pad + (i % 2) * half; const ry = yy + Math.floor(i / 2) * checkRow;
        stroke(NAVY); doc.setLineWidth(0.35); fill(WHITE); doc.roundedRect(x, ry - 3.6, 4.4, 4.4, 0.8, 0.8, 'FD');
        sans(9.6); color(INK); doc.text(T(t), x + 7.5, ry);
      });
      yy += Math.ceil(checks.length / 2) * checkRow + 6;
      {
        // the parent signs the pledge (section 9) here on reporting day
        const sh = (tw - 12) / 2;
        yy += 8;
        stroke(INK); doc.setLineWidth(0.25);
        doc.line(M + pad, yy, M + pad + sh, yy); doc.line(M + pad + sh + 12, yy, M + pad + tw, yy);
        sans(LABEL); color(MUTED);
        doc.text('Sahihi ya mzazi au mlezi (kiapo, siku ya kuripoti)', M + pad, yy + 4.4);
        doc.text('Tarehe', M + pad + sh + 12, yy + 4.4);
        yy += 7;
      }
      const sigTop = yy;
      const lw = 98;
      [['Jina la Mkuu wa Shule', decided ? clean(hd.name) : ''], ['Sahihi', ''], ['Tarehe', decided ? dayWords(hd.at) : '']].forEach(([label, value]) => {
        yy += 8;
        if (value) { sans(10.5); color(INK); doc.text(T(value), M + pad, yy - 1.4); }
        stroke(INK); doc.setLineWidth(0.25); doc.line(M + pad, yy, M + pad + lw, yy);
        sans(LABEL); color(MUTED); doc.text(T(label), M + pad, yy + 4.4);
        yy += 7;
      });
      const scx = W - M - pad - 26; const scy = sigTop + 22;
      stroke(GOLD); doc.setLineWidth(0.6); doc.setLineDashPattern([1.2, 1.4], 0); doc.circle(scx, scy, 21, 'S');
      doc.setLineDashPattern([], 0); doc.setLineWidth(0.25); doc.circle(scx, scy, 17.5, 'S');
      sans(7.6, 'bold'); color(GOLD); spaced('MUHURI WA SHULE', scx, scy + 1.2, 0.4, 'center');
      y = top + boxH + 6;
    }
    {
      ensure(16);
      sans(8.6); color(MUTED);
      const thanks = `Tunakushukuru kwa kuendelea kuiamini ${info.shortName}. Lengo letu ni elimu bora na maisha mema kwa watoto wetu. Karibu ofisini au kwenye SoMAp kwa msaada wowote.`;
      const l = wrap(thanks, IW - 20); doc.text(l, W / 2, y + 3, { align: 'center', lineHeightFactor: 1.4 });
    }

    used.push(y);
    footers();
    const span = H - 20 - 27;
    const fills = used.map((v) => (v - 27) / span);
    return { doc, pages: doc.getNumberOfPages(), minFill: Math.min(...fills), fills };
  }

  root.SomapFomuPdf = { ensureLibs, build, fileName, _dayWords: dayWords, _planInfo: planInfo };
})(typeof self !== 'undefined' ? self : this);
