/*
 * SoMAp Mawasiliano — Preform One parents (Socrates School).
 *
 * One page for every Preform One SMS: fee arrears, general message, results (average +
 * secure report link), ID card download link, and attendance. Recipients: all / all except
 * (untick) / pick yourself. One SMS per parent number (children who share a number are
 * combined). Sending, wallet, sender name and the full log are the existing SMS Worker's;
 * nothing new is written to Firebase.
 *
 * Read only from Firebase: /schools/Socrates School Preform one/{year}/students
 *   phone   = parentContact (same field the Preform One pages use)
 *   debt    = max(0, totalFee − Σ approved payments) — same as prefonefinance.html;
 *             SOCRATES pupils (fee 0) are never in a fee message
 *   results = preformonehtml/prefonereportform.html's own figures + PDF (hidden frame,
 *             prefone-bridge.js), so the link shows exactly the page's report card
 *   ID card = preformonehtml/prefone_idcard.js (same drawing as the ID Studio)
 * Links: somapv2i.com/r/?k=KEY — random key per child, stored by the Worker for 60 days.
 */
(function () {
  'use strict';
  const core = window.SomapSmsCore;
  const svc = window.SomapSms.create();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const SOCRATES_ID = 'socrates-school';
  const BASE = '/schools/Socrates School Preform one';
  const REPORT_HOST = 'somapv2i.com/r/?k=';
  const SAMPLE_KEY = 'XXXXXXXXXXXXXX';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const monthSw = (m) => MONTHS_SW[MONTHS.indexOf(m)] || m;

  const TYPES = {
    fee: {
      label: 'Deni la ada', purpose: 'fee_reminder', detail: 'Deni',
      template: '{school}: Ndugu mzazi wa {jina}, unadaiwa ada ya Preform One {deni}. Tafadhali lipa mapema kupitia akaunti rasmi za shule. Asante.',
      tags: ['school', 'jina', 'deni'],
    },
    general: {
      label: 'Ujumbe wa kawaida', purpose: 'general', detail: 'Mzazi',
      template: '{school}: Ndugu mzazi wa {jina}, ',
      tags: ['school', 'jina'],
    },
    results: {
      label: 'Matokeo', purpose: 'results', detail: 'Wastani • nafasi',
      template: '{school}: Ndugu mzazi wa {jina}, matokeo ya {mtihani} yametoka: wastani {wastani}, nafasi {nafasi}. Ripoti: {link}',
      tags: ['school', 'jina', 'mtihani', 'wastani', 'nafasi', 'link'],
    },
    id: {
      label: 'Kitambulisho', purpose: 'other', detail: 'Picha',
      template: '{school}: Ndugu mzazi wa {jina}, angalia kitambulisho cha mwanao hapa na ukipakue: {link}',
      tags: ['school', 'jina', 'link'],
    },
    attendance: {
      label: 'Mahudhurio', purpose: 'other', detail: 'Hakuja (siku)',
      template: '{school}: Ndugu mzazi wa {jina}, mwanao hakuhudhuria shule siku {siku} kati ya {jumla} mwezi {mwezi}. Tafadhali fuatilia. Asante.',
      tags: ['school', 'jina', 'siku', 'jumla', 'mwezi'],
    },
  };

  const state = {
    me: null, year: String(new Date().getFullYear()), raw: {}, kids: [], type: '', families: [], skipped: [],
    checked: new Map(), templates: {}, engine: null, enginePromise: null, results: null, resultsReq: null,
    sending: false, lastReport: null,
  };

  function fatal(msg) { $('fatal').textContent = msg; $('fatal').hidden = false; }

  // ------------------------------------------------------------------ boot + gate
  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    const schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (schoolId !== SOCRATES_ID) { fatal('Preform One ni sehemu ya Socrates School. Fungua SoMAp kama Socrates School, kisha urudi hapa.'); return; }
    let me;
    try { me = await svc.me(SOCRATES_ID); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    state.me = me;
    $('schoolName').textContent = me.schoolName || 'Socrates School';
    // Same gate as Mawasiliano: no list of children or phones loads for anyone else.
    const roleOk = Boolean(me.belongs && Array.isArray(me.allowedRoles) && me.allowedRoles.includes(me.role));
    if (!roleOk) { fatal(`Huna ruhusa ya kutuma SMS kwa ${me.schoolName || 'shule hii'}.`); return; }
    showMode();
    $('app').hidden = false;
    $('fSchool').value = schoolForSms();
    fillYears();
    wire();
    await loadYear();
    const want = new URLSearchParams(location.search).get('type');
    if (TYPES[want]) setType(want);
  }

  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: SMS HALISI zitatumwa kwa wazazi.' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi.`;
    $('banner').hidden = false;
    $('walletPill').innerHTML = `<i class="fas fa-wallet"></i> Salio: ${fmt(m.wallet ? m.wallet.balance : 0)} SMS`;
  }

  function schoolForSms() {
    const s = state.me && state.me.sender;
    return (s && Array.isArray(s.schoolPrefixes) && s.schoolPrefixes[0]) || (state.me && state.me.schoolName) || 'Socrates School';
  }

  function fillYears() {
    const now = new Date().getFullYear();
    const years = [];
    for (let y = 2025; y <= now + 1; y++) years.push(String(y));
    $('year').innerHTML = years.map((y) => `<option${y === state.year ? ' selected' : ''}>${y}</option>`).join('');
  }

  // ------------------------------------------------------------------ data
  const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
  const fullName = (s) => [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const isSocrates = (s) => Boolean(s && (s.feeCategory === 'SOCRATES' || s.source === 'socrates-class7'));
  const sumPaid = (p) => Object.values(p || {}).reduce((t, x) => t + (Number(x && x.amount) || 0), 0);

  async function loadYear() {
    $('tiles').innerHTML = '<div class="tile static"><div class="l">Inapakia…</div></div>';
    const snap = await firebase.database().ref(`${BASE}/${state.year}/students`).once('value');
    state.raw = snap.val() || {};
    state.kids = Object.entries(state.raw).map(([adm, s]) => {
      const phone = core.normalizeTzPhone(s.parentContact || s.parentPhone || s.guardianPhone || s.phone || '');
      const socrates = isSocrates(s);
      const totalFee = Number(s.totalFee || s.required || 0);
      const debt = socrates ? 0 : Math.max(0, totalFee - sumPaid(s.payments));
      return {
        adm, name: fullName(s) || adm, parentName: String(s.parentName || '').trim(), rawPhone: s.parentContact || '',
        phone: phone.status === 'VALID' ? phone.msisdn : '', phoneStatus: phone.status, socrates, debt,
        photo: Boolean(s.photoUrl), attendance: Object.values(s.attendance || {}), scores: Object.values(s.scores || {}),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    state.results = null;
    renderTiles();
    fillAttendanceMonths();
    fillResultsAvailability();
    if (state.type) build();
  }

  /** Numbers shared by children whose parents' names differ — probably entered by mistake. */
  function sharedNumberIssues() {
    const byPhone = new Map();
    state.kids.filter((k) => k.phone).forEach((k) => { if (!byPhone.has(k.phone)) byPhone.set(k.phone, []); byPhone.get(k.phone).push(k); });
    const shared = [];
    byPhone.forEach((list, phone) => {
      if (list.length < 2) return;
      const parents = new Set(list.map((k) => firstName(k.parentName).toLowerCase()).filter(Boolean));
      shared.push({ phone, list, differ: parents.size > 1 });
    });
    return shared;
  }

  function examCombos() {
    const counts = new Map();
    state.kids.forEach((k) => k.scores.forEach((sc) => {
      if (!sc || !sc.examType || !sc.month) return;
      const key = `${sc.examType}|${sc.month}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }));
    const order = ['Sep', 'Oct', 'Nov', 'Dec'];
    return Array.from(counts.entries()).map(([key, n]) => { const [examType, month] = key.split('|'); return { examType, month, n }; })
      .sort((a, b) => order.indexOf(b.month) - order.indexOf(a.month));
  }

  function absentFor(k, ym) {
    const rec = k.attendance.filter((a) => a && String(a.date || '').slice(0, 7) === ym);
    const absent = rec.filter((a) => !a.present).length;
    return { absent, total: rec.length };
  }

  function renderTiles() {
    const kids = state.kids;
    const debtors = kids.filter((k) => k.debt > 0);
    const debtTotal = debtors.reduce((t, k) => t + k.debt, 0);
    const bad = kids.filter((k) => !k.phone);
    const shared = sharedNumberIssues();
    const differ = shared.filter((x) => x.differ);
    const combos = examCombos();
    const ym = latestAttendanceMonth();
    const absentKids = ym ? kids.filter((k) => absentFor(k, ym).absent > 0).length : 0;
    const tile = (type, icon, v, l, s) => `<button class="tile" data-go="${type}"><div class="l"><i class="fas ${icon}"></i>${esc(l)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></button>`;
    $('tiles').innerHTML = [
      tile('general', 'fa-users', fmt(kids.length), 'Wanafunzi', `Wenye namba sahihi: ${fmt(kids.length - bad.length)}`),
      tile('fee', 'fa-money-bill-wave', fmt(debtors.length), 'Wadaiwa wa ada', `Jumla TSh ${fmt(debtTotal)}`),
      tile('results', 'fa-graduation-cap', combos.length ? `${combos[0].n}` : '0', 'Wenye matokeo',
        combos.length ? `${combos[0].examType} ${monthSw(combos[0].month)}` : 'Hakuna alama bado (Scoresheet)'),
      tile('id', 'fa-id-card', fmt(kids.length), 'Vitambulisho', `Wenye picha: ${fmt(kids.filter((k) => k.photo).length)}`),
      tile('attendance', 'fa-calendar-xmark', fmt(absentKids), 'Walikosa shule', ym ? monthSw(MONTHS[Number(ym.slice(5)) - 1]) + ' ' + ym.slice(0, 4) : 'Hakuna mahudhurio'),
    ].join('');
    $('tiles').querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => { setType(b.dataset.go); $('types').scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
    const issues = [];
    if (bad.length) issues.push(`<i class="fas fa-triangle-exclamation"></i> Namba si sahihi / hakuna: ${bad.map((k) => `${esc(k.name)} (${esc(k.rawPhone || 'hakuna')})`).join(', ')}`);
    if (differ.length) issues.push(`<i class="fas fa-user-group"></i> Namba moja kwa wazazi wenye majina tofauti (${differ.length}): ${differ.map((x) => `${esc(SomapSms.displayPhone(x.phone))} → ${x.list.map((k) => esc(firstName(k.name))).join(', ')}`).join(' • ')}`);
    if (!combos.length) issues.push('<i class="fas fa-circle-info"></i> Bado hakuna alama zilizohifadhiwa mwaka huu. Ingiza kwenye <a style="color:#fde68a" href="../preformonehtml/prefonescoresheet.html">Scoresheet</a> na ubonyeze Save All.');
    $('issues').innerHTML = issues.join('<br>');
  }

  function latestAttendanceMonth() {
    const months = new Set();
    state.kids.forEach((k) => k.attendance.forEach((a) => { const m = String(a && a.date || '').slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) months.add(m); }));
    return Array.from(months).sort().pop() || '';
  }

  function fillAttendanceMonths() {
    const months = new Set();
    state.kids.forEach((k) => k.attendance.forEach((a) => { const m = String(a && a.date || '').slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) months.add(m); }));
    const list = Array.from(months).sort().reverse();
    $('attMonth').innerHTML = list.length ? list.map((m) => `<option value="${m}">${monthSw(MONTHS[Number(m.slice(5)) - 1])} ${m.slice(0, 4)}</option>`).join('') : '<option value="">Hakuna mahudhurio</option>';
  }

  function fillResultsAvailability() {
    const combos = examCombos();
    if (combos.length) {
      $('examType').value = combos[0].examType;
      $('examMonth').value = combos[0].month;
    }
    $('resultsAvail').innerHTML = combos.length
      ? 'Zenye alama: ' + combos.map((c) => `<button type="button" class="chip" data-exam="${esc(c.examType)}" data-month="${esc(c.month)}">${esc(c.examType)} ${esc(monthSw(c.month))} (${c.n})</button>`).join(' ')
      : `Bado hakuna alama za ${esc(state.year)}. Ingiza kwenye <a href="../preformonehtml/prefonescoresheet.html">Scoresheet</a> kisha "Save All".`;
    $('resultsAvail').querySelectorAll('.chip').forEach((b) => { b.onclick = () => { $('examType').value = b.dataset.exam; $('examMonth').value = b.dataset.month; prepareResults(); }; });
  }

  // ------------------------------------------------------------------ report page (hidden frame)
  function loadEngine() {
    if (state.enginePromise) return state.enginePromise;
    state.enginePromise = new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.title = 'prefone-report-engine';
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '1280px', height: '900px', opacity: '0', pointerEvents: 'none', border: '0' });
      let done = false;
      const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
      const timer = setTimeout(() => finish(reject, new Error('Report Form haikupakia ndani ya dakika 1.')), 60000);
      frame.onload = () => {
        if (done) return;
        try {
          const win = frame.contentWindow;
          const doc = frame.contentDocument;
          if (!doc || !/prefonereportform\.html$/.test(win.location.pathname)) throw new Error('Report Form ilielekeza ukurasa mwingine.');
          const sc = doc.createElement('script');
          sc.src = new URL('prefone-bridge.js', window.location.href).href;
          sc.onload = () => win.PrefoneReportBridge.ready().then(() => finish(resolve, win.PrefoneReportBridge), (e) => finish(reject, e));
          sc.onerror = () => finish(reject, new Error('prefone-bridge.js haikupakia.'));
          doc.body.appendChild(sc);
        } catch (err) { finish(reject, err); }
      };
      frame.src = '../preformonehtml/prefonereportform.html';
      document.body.appendChild(frame);
    });
    state.enginePromise.then((e) => {
      state.engine = e;
      $('engineStatus').className = 'alert ok small';
      $('engineStatus').textContent = 'Tayari: wastani, nafasi na ripoti ni zilezile za Report Form ya Preform One.';
      $('prepareResults').disabled = false;
    }, (err) => {
      state.enginePromise = null;
      $('engineStatus').className = 'alert bad small';
      $('engineStatus').textContent = 'Imeshindwa kuandaa Report Form: ' + (err.message || err);
    });
    return state.enginePromise;
  }

  function examTitle(req) {
    const m = monthSw(req.month);
    if (req.examType === 'Monthly') return `${m} ${req.year}`;
    return `${req.examType} ${m} ${req.year}`;
  }

  async function prepareResults() {
    const req = { year: state.year, examType: $('examType').value, month: $('examMonth').value };
    $('prepareResults').disabled = true;
    $('engineStatus').className = 'alert warn small';
    $('engineStatus').textContent = `Inasoma matokeo ya ${examTitle(req)}…`;
    try {
      const engine = state.engine || await loadEngine();
      const list = await engine.compute(req);
      state.results = new Map(list.map((r) => [r.adm, r]));
      state.resultsReq = req;
      const n = list.filter((r) => r.hasResults).length;
      $('engineStatus').className = n ? 'alert ok small' : 'alert warn small';
      $('engineStatus').textContent = n ? `${examTitle(req)}: wanafunzi ${n} wana matokeo (wastani wa darasa ${list.find((r) => r.hasResults).classAvgText}).`
        : `Hakuna alama za ${examTitle(req)}. Chagua mtihani mwingine juu.`;
      build();
    } catch (err) {
      $('engineStatus').className = 'alert bad small';
      $('engineStatus').textContent = 'Hitilafu: ' + (err.message || err);
    } finally {
      $('prepareResults').disabled = false;
    }
  }

  // ------------------------------------------------------------------ type + families
  function setType(type) {
    if (state.sending) return;
    state.type = type;
    document.querySelectorAll('#types .choice').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
    Object.keys(TYPES).forEach((t) => { const el = $('opt-' + t); if (el) el.hidden = t !== type; });
    $('message').value = state.templates[type] || TYPES[type].template;
    $('detailHead').textContent = TYPES[type].detail;
    $('placeholders').innerHTML = TYPES[type].tags.map((t) => `<button type="button" class="chip" data-tag="${t}">{${t}}</button>`).join('');
    $('placeholders').querySelectorAll('.chip').forEach((b) => { b.onclick = () => insertAtCursor($('message'), `{${b.dataset.tag}}`); });
    $('samplePreview').hidden = !(type === 'results' || type === 'id');
    state.checked = new Map();
    // a new message: forget the previous send's progress/result
    state.lastReport = null;
    $('sendProgress').hidden = true;
    $('sendResult').innerHTML = '';
    $('retryBtn').hidden = true;
    $('csvBtn').hidden = true;
    if (type === 'results') {
      loadEngine();
      if (!state.results) { hideLists(); return; }
    }
    build();
  }

  function hideLists() {
    ['recipientsCard', 'messageCard', 'sendCard'].forEach((id) => { $(id).hidden = true; });
  }

  function insertAtCursor(el, text) {
    const a = el.selectionStart ?? el.value.length;
    const b = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, a) + text + el.value.slice(b);
    el.focus();
    el.selectionStart = el.selectionEnd = a + text.length;
    onTemplateInput();
  }

  /** Which children of this year belong in the chosen message, and why the others do not. */
  function eligible() {
    const t = state.type;
    const keep = [];
    const skipped = [];
    const minDebt = Math.max(1, Number($('minDebt').value) || 1);
    const ym = $('attMonth').value;
    const minAbsent = Math.max(1, Number($('minAbsent').value) || 1);
    state.kids.forEach((k) => {
      const c = { ...k };
      if (t === 'fee') {
        if (k.socrates) return; // SOCRATES pupils pay no Preform One fee: not a debtor, not listed
        if (k.debt < minDebt) return;
      } else if (t === 'results') {
        const r = state.results && state.results.get(k.adm);
        if (!r || !r.hasResults) { skipped.push(`${k.name}: hana alama za ${examTitle(state.resultsReq || {})}`); return; }
        c.result = r;
      } else if (t === 'attendance') {
        if (!ym) return;
        const a = absentFor(k, ym);
        if (a.absent < minAbsent) return;
        c.att = a;
      }
      if (!k.phone) { skipped.push(`${k.name}: ${k.phoneStatus === 'MISSING' ? 'hakuna namba' : 'namba si sahihi'} (${k.rawPhone || '-'})`); return; }
      keep.push(c);
    });
    return { keep, skipped };
  }

  function build() {
    if (!state.type) return;
    const { keep, skipped } = eligible();
    state.skipped = skipped;
    const byPhone = new Map();
    keep.forEach((c) => {
      if (!byPhone.has(c.phone)) byPhone.set(c.phone, { key: c.phone, children: [] });
      byPhone.get(c.phone).children.push(c);
    });
    state.families = Array.from(byPhone.values()).map((f) => {
      const parents = new Set(f.children.map((c) => firstName(c.parentName).toLowerCase()).filter(Boolean));
      if (!state.checked.has(f.key)) state.checked.set(f.key, true);
      return { ...f, differ: f.children.length > 1 && parents.size > 1 };
    });
    $('recipientsCard').hidden = false;
    $('messageCard').hidden = false;
    $('sendCard').hidden = false;
    render();
  }

  // ------------------------------------------------------------------ messages
  const link = (key) => REPORT_HOST + key;
  const nm = (c) => ($('shortNames').checked ? firstName(c.name) : c.name);

  function joinNames(list) {
    if (list.length <= 1) return list[0] || '';
    return list.slice(0, -1).join(', ') + ' na ' + list[list.length - 1];
  }

  /** Message for one family. keys: { adm: linkKey } (sample keys in previews). */
  function familyText(f, keys) {
    const t = state.type;
    const kids = f.children;
    const school = $('fSchool').value.trim() || schoolForSms();
    const many = kids.length > 1;
    // Several children with personal links / figures: one combined, fixed wording.
    if (many && t === 'results') {
      return { text: `${school}: Matokeo ya ${examTitle(state.resultsReq)}: ` + kids.map((c) => `${nm(c)} ${c.result.avgText} nafasi ${c.result.posLabel} ${link(keys[c.adm])}`).join('; '), missing: [] };
    }
    if (many && t === 'id') {
      return { text: `${school}: Ndugu mzazi, pakua vitambulisho vya wanao: ` + kids.map((c) => `${nm(c)} ${link(keys[c.adm])}`).join('; '), missing: [] };
    }
    if (many && t === 'attendance') {
      const m = monthSw(MONTHS[Number($('attMonth').value.slice(5)) - 1]);
      return { text: `${school}: Ndugu mzazi, mahudhurio ya ${m}: ` + kids.map((c) => `${nm(c)} hakuja siku ${c.att.absent}/${c.att.total}`).join('; ') + '. Tafadhali fuatilia. Asante.', missing: [] };
    }
    const one = kids[0];
    const values = { school, jina: joinNames(kids.map(nm)) };
    if (t === 'fee') {
      const total = kids.reduce((s, c) => s + c.debt, 0);
      values.deni = many ? `TSh ${fmt(total)} (${kids.map((c) => `${nm(c)} ${fmt(c.debt)}`).join('; ')})` : `TSh ${fmt(total)}`;
    }
    if (t === 'results') {
      values.mtihani = examTitle(state.resultsReq);
      values.wastani = one.result.avgText;
      values.nafasi = one.result.posLabel;
      values.link = link(keys[one.adm]);
    }
    if (t === 'id') values.link = link(keys[one.adm]);
    if (t === 'attendance') {
      values.siku = one.att.absent;
      values.jumla = one.att.total;
      values.mwezi = monthSw(MONTHS[Number($('attMonth').value.slice(5)) - 1]);
    }
    const r = core.fillTemplate($('message').value, values);
    return { text: core.cleanText(r.text), missing: r.missing };
  }

  function sampleKeys(f) {
    const keys = {};
    f.children.forEach((c) => { keys[c.adm] = SAMPLE_KEY; });
    return keys;
  }

  function detailFor(c) {
    const t = state.type;
    if (t === 'fee') return `<b>TSh ${fmt(c.debt)}</b>`;
    if (t === 'results') return `${esc(c.result.avgText)} • ${esc(c.result.posLabel)}`;
    if (t === 'attendance') return `${c.att.absent} / ${c.att.total}`;
    if (t === 'id') return c.photo ? '<span class="badge ok">ipo</span>' : '<span class="badge warn">hakuna picha</span>';
    return esc(c.parentName || '-');
  }

  function render() {
    const q = $('search').value.trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    state.families.forEach((f) => {
      const m = familyText(f, sampleKeys(f));
      f.sampleText = m.text;
      f.missing = m.missing;
      f.parts = core.countSmsParts(m.text).parts;
    });
    const visible = state.families.filter((f) => !q || f.children.some((c) => c.name.toLowerCase().includes(q) || String(c.adm).toLowerCase().includes(q))
      || (qd.length >= 4 && (core.normalizeTzPhone(f.key).local || '').includes(qd)));
    $('families').innerHTML = visible.length ? visible.map((f) => {
      const on = state.checked.get(f.key);
      const kids = f.children.map((c) => `${esc(c.name)} <span class="small muted">${esc(c.adm)}${c.socrates ? ' • SOCRATES' : ''}</span>`).join('<br>');
      const det = f.children.map(detailFor).join('<br>');
      const flag = f.differ ? ' <span class="badge warn" title="Watoto wenye wazazi wa majina tofauti wanatumia namba hii">majina ya wazazi tofauti</span>' : '';
      return `<tr class="${on ? '' : 'off'}"><td><input type="checkbox" data-key="${esc(f.key)}" ${on ? 'checked' : ''} style="width:auto"></td>
        <td>${kids}</td><td>${det}</td><td class="mono">${esc(SomapSms.displayPhone(f.key))}${flag}</td>
        <td><span class="badge ${f.missing.length ? 'bad' : f.parts > 2 ? 'bad' : f.parts > 1 ? 'warn' : 'ok'}">${f.missing.length ? 'haijakamilika' : 'SMS ' + f.parts}</span></td></tr>`;
    }).join('') : `<tr><td colspan="5" class="muted">${q ? 'Hakuna anayelingana na utafutaji.' : 'Hakuna mzazi wa kutumiwa kwa chaguo hili.'}</td></tr>`;
    $('families').querySelectorAll('input[type=checkbox]').forEach((cb) => { cb.onchange = () => { state.checked.set(cb.dataset.key, cb.checked); render(); }; });

    const chosen = state.families.filter((f) => state.checked.get(f.key));
    const kidsChosen = chosen.reduce((s, f) => s + f.children.length, 0);
    $('recipientCount').textContent = `${fmt(chosen.length)} kati ya namba ${fmt(state.families.length)} • wanafunzi ${fmt(kidsChosen)}`;
    $('skippedBox').hidden = !state.skipped.length;
    $('skippedSummary').textContent = `Hawatapata SMS: ${state.skipped.length}`;
    $('skippedList').innerHTML = state.skipped.map(esc).join('<br>');

    // counter + previews
    const maxParts = chosen.reduce((m, f) => Math.max(m, f.parts), 0);
    const longest = chosen.reduce((m, f) => (f.sampleText.length > m.length ? f.sampleText : m), '');
    const cnt = core.countSmsParts(longest);
    $('counter').className = 'counter' + (maxParts > 1 ? ' warn' : '');
    $('counter').textContent = chosen.length
      ? `Ujumbe mrefu zaidi: herufi ${longest.length} • SMS ${cnt.parts} (SMS 1 = herufi 160)${maxParts > 1 ? ' — juu ya 160 = gharama zaidi; fupisha au tumia majina ya kwanza' : ''}`
      : '';
    const multi = chosen.filter((f) => f.children.length > 1).length;
    $('multiNote').textContent = multi && ['results', 'id', 'attendance'].includes(state.type)
      ? `Familia ${multi} zenye watoto zaidi ya mmoja kwenye namba moja zinapata ujumbe mmoja wa pamoja (kila mtoto na kiungo/maelezo yake).` : '';
    $('previews').innerHTML = chosen.slice(0, 3).map((f) => `<div class="preview"><div class="meta">${esc(SomapSms.displayPhone(f.key))} • ${esc(f.children.map((c) => c.name).join(', '))} • SMS ${f.parts}</div>${esc(f.sampleText)}</div>`).join('') || '<span class="muted">—</span>';

    const units = chosen.reduce((s, f) => s + f.parts, 0);
    const incomplete = chosen.filter((f) => f.missing.length).length;
    const balance = state.me.wallet ? Number(state.me.wallet.balance) : 0;
    const stat = (l, v, cls) => `<div class="stat ${cls || ''}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
    $('summary').innerHTML = [
      stat('Namba (wazazi)', fmt(chosen.length), 'ok'),
      stat('Wanafunzi', fmt(kidsChosen)),
      stat('Hazijakamilika', fmt(incomplete), incomplete ? 'bad' : ''),
      stat('SMS zinazohitajika', fmt(units), units > balance ? 'bad' : ''),
      stat('Salio', fmt(balance), units > balance ? 'bad' : ''),
    ].join('');
    $('warnBox').innerHTML = [
      incomplete ? `<div class="alert bad">Ujumbe ${incomplete} una nafasi { } isiyojazwa (${esc(Array.from(new Set(chosen.flatMap((f) => f.missing))).join(', '))}). Tumia nafasi za aina hii tu.</div>` : '',
      units > balance ? '<div class="alert bad">Salio halitoshi. Wasiliana na SoMAp kununua SMS.</div>' : '',
      chosen.some((f) => f.differ) ? '<div class="alert warn">Kuna namba inayotumiwa na watoto wenye wazazi wa majina tofauti (imewekwa alama). Hakikisha namba ni sahihi au ondoa tiki.</div>' : '',
    ].join('');
    $('sendBtn').disabled = state.sending || !chosen.length || incomplete > 0 || units > balance || !state.me.canSend;
    $('sendBtn').innerHTML = `<i class="fas fa-paper-plane"></i> Tuma ${esc(TYPES[state.type].label.toLowerCase())}`;
    $('sendHint').textContent = !state.me.canSend ? 'Shule haina jina la mtumaji linalotumika.'
      : (state.type === 'results' || state.type === 'id') ? 'Kila mtoto: kiungo chake binafsi (siku 60).' : '';
  }

  let renderTimer = null;
  function onTemplateInput() {
    state.templates[state.type] = $('message').value;
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 120);
  }

  // ------------------------------------------------------------------ links (PDF per child)
  async function storeOne(c) {
    if (state.type === 'results') {
      const pdf = await state.engine.cardPdf(c.adm);
      const req = state.resultsReq;
      const exam = { year: req.year, key: 'pf1-' + req.examType.toLowerCase().replace(/[^a-z0-9]+/g, ''), month: req.month };
      const r = await svc.createReport(SOCRATES_ID, exam, 'PF1:' + c.adm, pdf.filename, pdf.bytes);
      return { key: r.key, bytes: pdf.bytes.length };
    }
    // ID card: the same drawing as the ID Studio, front + back, CR80 size.
    const card = PrefoneIdCard.normalise(c.adm, state.raw[c.adm], state.year);
    const doc = await PrefoneIdCard.cardPdf(card);
    const bytes = new Uint8Array(doc.output('arraybuffer'));
    const r = await svc.createReport(SOCRATES_ID, { year: state.year, key: 'pf1-idcard', month: '' }, 'PF1:' + c.adm, PrefoneIdCard.fileName(card, 'pdf'), bytes);
    return { key: r.key, bytes: bytes.length };
  }

  async function storeAll(kids, share) {
    const keys = {};
    let bytes = 0;
    for (let i = 0; i < kids.length; i++) {
      $('sendText').textContent = `Inaandaa viungo ${i + 1}/${kids.length} (${(bytes / 1048576).toFixed(1)} MB)…`;
      $('sendBar').style.width = `${Math.round((i / kids.length) * share)}%`;
      const st = await storeOne(kids[i]);
      keys[kids[i].adm] = st.key;
      bytes += st.bytes;
    }
    return keys;
  }

  // ------------------------------------------------------------------ send
  async function send(retryMessages) {
    const chosen = state.families.filter((f) => state.checked.get(f.key));
    const type = TYPES[state.type];
    let messages = retryMessages;
    if (!messages) {
      const units = chosen.reduce((s, f) => s + f.parts, 0);
      if (!confirm(`Tuma: ${type.label} (Preform One ${state.year})?\n\nNamba: ${chosen.length}\nSMS: ${units}\nHali: ${state.me.mode}`)) return;
    }
    state.sending = true;
    $('sendBtn').disabled = true;
    $('sendProgress').hidden = false;
    $('sendResult').innerHTML = '';
    $('retryBtn').hidden = true;
    try {
      const needsLinks = state.type === 'results' || state.type === 'id';
      if (!messages) {
        let keys = {};
        if (needsLinks) keys = await storeAll(chosen.flatMap((f) => f.children), 60);
        messages = [];
        chosen.forEach((f) => {
          const m = familyText(f, needsLinks ? keys : sampleKeys(f));
          if (m.missing.length) return;
          messages.push({ phone: '+' + f.key, text: m.text, ref: f.children.map((c) => c.adm).join(',').slice(0, 120) });
        });
      }
      const name = `Preform One • ${type.label}${state.type === 'results' ? ' • ' + examTitle(state.resultsReq) : ''}${retryMessages ? ' (jaribio jingine)' : ''}`;
      const base = needsLinks && !retryMessages ? 60 : 0;
      const report = await svc.sendAll({
        schoolId: SOCRATES_ID, purpose: type.purpose, name, messages,
        onProgress: (p) => {
          $('sendBar').style.width = `${base + Math.round((p.done / Math.max(1, p.total)) * (100 - base))}%`;
          $('sendText').textContent = `SMS ${p.done}/${p.total} • zimetumwa ${p.sent} • zimeshindwa ${p.failed}`;
        },
      });
      state.lastReport = report;
      $('sendResult').innerHTML = `<div class="alert ${report.stoppedBy ? 'bad' : 'ok'}">${report.stoppedBy ? 'Ilisimama: ' + esc(report.stoppedBy.message || report.stoppedBy.code) + '<br>' : ''}Zimetumwa ${report.sent}, zimeshindwa ${report.failed}, zimekataliwa ${report.rejected}, hazikutumwa ${report.notSent}. SMS ${report.unitsUsed}.</div>`
        + (report.rows.some((r) => r.status === 'rejected') ? `<div class="alert warn small">${report.rows.filter((r) => r.status === 'rejected').map((r) => esc(SomapSms.displayPhone(r.phone) + ': ' + SomapSms.reasonLabel(r.reason))).join('<br>')}</div>` : '');
      $('retryBtn').hidden = !svc.retryable(report).length;
      $('csvBtn').hidden = false;
    } catch (err) {
      $('sendResult').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally {
      state.sending = false;
      try { state.me = await svc.me(SOCRATES_ID); showMode(); } catch (_) { /* keep */ }
      render();
      if (!$('historyWrap').hidden) loadHistory();
    }
  }

  // ------------------------------------------------------------------ history (Worker log)
  async function loadHistory() {
    $('historyWrap').hidden = false;
    $('historyRows').innerHTML = '<tr><td colspan="7" class="muted">Inapakia…</td></tr>';
    try {
      const r = await svc.listCampaigns(SOCRATES_ID);
      const list = (r.campaigns || []).filter((c) => String(c.name || '').startsWith('Preform One'));
      $('historyRows').innerHTML = list.length ? list.map((c) => `<tr><td>${esc(new Date(c.created_at).toLocaleString())}</td><td>${esc(c.name)}</td>
        <td><span class="badge ${c.mode === 'live' ? 'ok' : 'warn'}">${esc(c.mode)}</span></td><td>${esc(c.sent_count)}</td><td>${esc(c.failed_count)}</td><td>${esc(c.units_used)}</td><td class="small">${esc(c.created_by)}</td></tr>`).join('')
        : '<tr><td colspan="7" class="muted">Bado hakuna SMS za Preform One.</td></tr>';
    } catch (err) {
      $('historyRows').innerHTML = `<tr><td colspan="7" class="alert bad">${esc(err.message || err)}</td></tr>`;
    }
  }

  // ------------------------------------------------------------------ wiring
  function wire() {
    document.querySelectorAll('#types .choice').forEach((b) => { b.onclick = () => setType(b.dataset.type); });
    $('year').onchange = async () => { state.year = $('year').value; state.checked = new Map(); await loadYear(); if (state.type === 'results') hideLists(); };
    $('prepareResults').onclick = prepareResults;
    ['minDebt', 'minAbsent', 'attMonth'].forEach((id) => { $(id).addEventListener('change', () => { state.checked = new Map(); build(); }); });
    ['examType', 'examMonth'].forEach((id) => { $(id).addEventListener('change', () => { state.results = null; hideLists(); }); });
    $('search').oninput = render;
    $('checkAll').onclick = () => { state.families.forEach((f) => state.checked.set(f.key, true)); render(); };
    $('checkNone').onclick = () => { state.families.forEach((f) => state.checked.set(f.key, false)); render(); };
    $('message').oninput = onTemplateInput;
    $('fSchool').oninput = () => { clearTimeout(renderTimer); renderTimer = setTimeout(render, 120); };
    $('shortNames').onchange = render;
    $('sendBtn').onclick = () => send();
    $('retryBtn').onclick = () => { if (state.lastReport) send(svc.retryable(state.lastReport)); };
    $('csvBtn').onclick = () => { if (state.lastReport) SomapSms.downloadText(`preform-one-sms-${Date.now()}.csv`, SomapSms.reportCsv(state.lastReport)); };
    $('historyBtn').onclick = loadHistory;
    // Test without SMS: store the FIRST chosen child's PDF and open the very link a parent gets.
    $('samplePreview').onclick = async () => {
      const f = state.families.find((x) => state.checked.get(x.key));
      if (!f) return;
      const win = window.open('about:blank', '_blank');
      $('samplePreview').disabled = true;
      try {
        if (state.type === 'results' && !state.engine) await loadEngine();
        const st = await storeOne(f.children[0]);
        if (win) win.location.href = '../r/?k=' + encodeURIComponent(st.key);
      } catch (err) { if (win) win.close(); alert(err.message || err); }
      finally { $('samplePreview').disabled = false; }
    };
    window.addEventListener('beforeunload', (e) => { if (state.sending) { e.preventDefault(); e.returnValue = ''; } });
  }

  $('login').onclick = () => firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch((e) => fatal('Login imeshindwa: ' + e.message));
  let booted = false;
  firebase.auth().onAuthStateChanged((user) => {
    $('loginBox').hidden = Boolean(user);
    if (user && !booted) { booted = true; boot(); }
  });
})();
