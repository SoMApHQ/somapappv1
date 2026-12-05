/*
 * SoMAp Mawasiliano — "Vitambulisho {mwaka}": each child's student ID card (front + back) by SMS.
 * Any school, its own data and branding (explicit schools/{id}/… paths; Socrates = legacy root + scoped).
 * School admin (or HQ) only. Writes NOTHING to Firebase.
 *
 *  - who: the card year's roster (SomapYearRoster: the same class rule as Finance/Academic), graduands left out;
 *  - one family per parent phone: ONE PDF (every child, front + back) drawn here with shared/student_idcard.js,
 *    stored in the certificate database (D1 somap-certs) behind the short link somapv2i.com/r/?k=KEY;
 *  - one 1-part SMS per phone through the normal campaign / wallet / ledger machinery (purpose "vitambulisho");
 *  - Tuma stores EVERY PDF first, then sends. A short balance refuses the whole send. If any PDF fails to
 *    store, nothing is sent.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const core = window.SomapSmsCore;
  const V = window.SomapVitambulishoCore;
  const svc = window.SomapSms.create();
  const TEST_NUMBER = '0686828732'; // "Jaribu kwa namba yangu" sends ONLY to this number
  const BUILT_ONE = { id: 'builtin-vit-one', name: 'Mtoto mmoja (SoMAp)', body: V.DEFAULT_TEMPLATES.one };
  const BUILT_MANY = { id: 'builtin-vit-many', name: 'Watoto kadhaa (SoMAp)', body: V.DEFAULT_TEMPLATES.many };
  const UPLOADS_IN_FLIGHT = 3;
  const state = {
    schoolId: '', me: null, brand: null, year: V.defaultCardYear(), rows: [], leavers: new Set(), built: null,
    scope: 'all', classes: new Set(), oneAdms: null, tplOne: [BUILT_ONE], tplMany: [BUILT_MANY], oneId: BUILT_ONE.id, manyId: BUILT_MANY.id,
    preview: null, dry: null, busy: false,
  };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const balance = () => (state.me && state.me.wallet ? Number(state.me.wallet.balance) || 0 : 0);
  const db = () => firebase.database();
  async function read(path) { try { const s = await db().ref(path).once('value'); return s.val() || {}; } catch (_) { return {}; } }
  const batchRef = (test) => `vitambulisho|${state.year}${test ? '|test' : ''}`;
  const maskPhone = (m) => '0' + m.slice(3, 6) + ' *** ' + m.slice(-3);
  const stat = (l, v, cls) => `<div class="stat ${cls || ''}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`;
  function fatal(msg) { $('loading').hidden = true; $('fatal').textContent = msg; $('fatal').hidden = false; }

  // ------------------------------------------------------------------ boot
  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    state.schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (!state.schoolId) { fatal('Chagua shule kwanza: fungua SoMAp na uchague shule yako.'); return; }
    window.currentSchoolId = state.schoolId; // year_roster reads this first: this school, explicitly
    // Speed: the roster read and the SMS account check go out together.
    const dataP = loadData().catch((err) => err);
    try { state.me = await svc.me(state.schoolId); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    $('schoolName').textContent = state.me.schoolName || state.schoolId;
    if (!(state.me.isHq || (state.me.belongs && state.me.role === 'admin'))) { fatal(`Vitambulisho ni kwa admin wa ${state.me.schoolName || 'shule'} pekee.`); return; }
    showMode();
    fillYears();
    $('testNumber').textContent = TEST_NUMBER;
    const [dataErr] = await Promise.all([dataP, loadTemplates()]);
    if (dataErr instanceof Error) { fatal('Imeshindwa kupakia wanafunzi: ' + (dataErr.message || dataErr)); return; }
    $('loading').hidden = true;
    $('app').hidden = false;
    wire();
    recompute();
    renderPreviewList();
    loadHistory();
  }
  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: "Tuma" inatuma SMS HALISI kwa wazazi.' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi zitakazotumwa.`;
    $('banner').hidden = false;
    $('walletPill').innerHTML = `<i class="fas fa-wallet"></i> Salio: ${fmt(balance())} SMS`;
  }
  async function refreshMe() { try { state.me = await svc.me(state.schoolId); showMode(); } catch (_) { /* keep */ } }
  function fillYears() {
    const y0 = V.defaultCardYear();
    const years = Array.from(new Set([y0, y0 - 1, y0 + 1])).filter((y) => y >= 2026).sort();
    $('yearSel').innerHTML = years.map((y) => `<option value="${y}" ${y === state.year ? 'selected' : ''}>Vitambulisho ${y}</option>`).join('');
    $('yearTitle').textContent = state.year;
    document.querySelectorAll('[data-y]').forEach((el) => { el.textContent = state.year; });
    $('expiryText').textContent = V.dateSw(V.expiryMs(state.year));
  }

  // ------------------------------------------------------------------ data (explicit paths only)
  async function loadData() {
    const y = state.year;
    const g = (yy) => read(`schools/${state.schoolId}/graduation/${yy}/students`);
    const [rows, g1, g2] = await Promise.all([window.SomapYearRoster.getYearRoster(y), g(y - 1), g(y - 2)]);
    state.rows = rows;
    state.leavers = V.leaverSet([{ year: y - 1, students: g1 }, { year: y - 2, students: g2 }]);
    state.dry = null;
  }
  async function brand() {
    if (!state.brand) state.brand = await window.SomapIdCard.loadBrand({ db: db(), schoolId: state.schoolId, schoolName: state.me && state.me.schoolName });
    return state.brand;
  }
  async function loadTemplates() {
    try {
      const r = await svc.listTemplates(state.schoolId);
      const mine = (r.templates || []).filter((t) => t.purpose === V.PURPOSE).map((t) => ({ id: t.id, name: t.name, body: t.body }));
      state.tplOne = [...mine.filter((t) => !/\{\s*majina\s*\}/i.test(t.body)), BUILT_ONE];
      state.tplMany = [...mine.filter((t) => /\{\s*majina\s*\}/i.test(t.body)), BUILT_MANY];
    } catch (_) { /* built-ins */ }
    state.oneId = state.tplOne[0].id;
    state.manyId = state.tplMany[0].id;
    $('tplOne').innerHTML = state.tplOne.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    $('tplMany').innerHTML = state.tplMany.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  }

  // ------------------------------------------------------------------ compute
  function scopeSpec() {
    if (state.scope === 'classes') return { type: 'classes', classes: [...state.classes] };
    if (state.scope === 'one') return { type: 'one', adms: state.oneAdms ? [...state.oneAdms] : [] };
    return { type: 'all' };
  }
  function smsOpts(key) {
    const s = state.me.sender || {};
    return {
      templates: { one: (state.tplOne.find((t) => t.id === state.oneId) || BUILT_ONE).body, many: (state.tplMany.find((t) => t.id === state.manyId) || BUILT_MANY).body },
      school: (Array.isArray(s.schoolPrefixes) && s.schoolPrefixes[0]) || state.me.schoolName || '',
      prefixes: Array.isArray(s.schoolPrefixes) ? s.schoolPrefixes : [],
      key: key || V.SAMPLE_KEY, cardYear: state.year,
    };
  }
  function templateProblems() {
    const a = V.templateProblem((state.tplOne.find((t) => t.id === state.oneId) || BUILT_ONE).body);
    const b = V.templateProblem((state.tplMany.find((t) => t.id === state.manyId) || BUILT_MANY).body);
    return [a && `Mtoto mmoja: ${a}`, b && `Watoto kadhaa: ${b}`].filter(Boolean);
  }
  function recompute() {
    state.built = V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers, scope: scopeSpec() });
    const all = V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers });
    // scope chips
    document.querySelectorAll('#scopes .scope').forEach((b) => b.classList.toggle('on', b.dataset.scope === state.scope));
    $('classBox').hidden = state.scope !== 'classes';
    $('oneBox').hidden = state.scope !== 'one';
    const perClass = {};
    all.children.forEach((c) => { perClass[c.cls] = (perClass[c.cls] || 0) + 1; });
    $('classChips').innerHTML = Object.keys(perClass).sort((a, b) => V.classIndex(a) - V.classIndex(b))
      .map((c) => `<span class="chip ${state.classes.has(c) ? 'on' : ''}" data-c="${esc(c)}">${esc(c)} <small>${fmt(perClass[c])}</small></span>`).join('') || '<span class="muted">Hakuna darasa.</span>';
    $('classChips').querySelectorAll('[data-c]').forEach((el) => {
      el.onclick = () => { const c = el.dataset.c; if (state.classes.has(c)) state.classes.delete(c); else state.classes.add(c); state.dry = null; recompute(); };
    });
    const b = state.built;
    $('totals').innerHTML = [
      stat('Watoto (vitambulisho)', fmt(b.cards), 'gold'),
      stat('Namba za simu (SMS)', fmt(b.families.length)),
      stat('Familia zenye watoto 2+', fmt(b.families.filter((f) => f.children.length > 1).length)),
      stat('Bila picha', fmt(b.families.reduce((s, f) => s + f.children.filter((c) => !c.photo).length, 0)), 'bad'),
      stat('Bila namba sahihi', fmt(b.unreachable.length), b.unreachable.length ? 'bad' : ''),
    ].join('');
    renderSms();
    renderSendCheck();
  }
  function renderSms() {
    const fams = state.built.families;
    const one = fams.find((f) => f.children.length === 1) || { children: [{ first: 'Amina', name: 'Amina' }] };
    const longest = fams.filter((f) => f.children.length > 1).map((f) => ({ f, s: V.smsFor(f, smsOpts()) })).sort((a, b) => b.s.chars - a.s.chars)[0];
    const many = longest ? longest.f : { children: [{ first: 'Amina' }, { first: 'Juma' }] };
    const s1 = V.smsFor(one, smsOpts());
    const s2 = V.smsFor(many, smsOpts());
    const line = (title, s) => `<div class="small muted" style="margin-top:6px">${esc(title)} · herufi ${s.chars}/160 · SMS ${s.parts}${s.level ? ' · <b>imefupishwa</b>' : ''}</div><div class="sms">${esc(s.text)}</div>`;
    $('smsPreview').innerHTML = line('Mtoto mmoja', s1) + line(longest ? 'Familia yenye ujumbe mrefu zaidi' : 'Watoto kadhaa', s2);
    const probs = templateProblems();
    const over = fams.map((f) => ({ f, s: V.smsFor(f, smsOpts()) })).filter((m) => m.s.parts !== 1 || !m.s.ok);
    state.smsProblem = probs[0] || (over.length ? `Ujumbe ${over.length} bado ni zaidi ya SMS 1 hata baada ya kufupishwa (mf. ${over[0].f.children.map((c) => c.name).join(', ')}). Fupisha kiolezo.` : '');
    $('smsCheck').innerHTML = state.smsProblem
      ? `<span style="color:var(--bad);font-weight:700">${esc(state.smsProblem)}</span>`
      : `<span style="color:var(--ok);font-weight:700">&#10003; Kila ujumbe ni SMS 1 na unaanza na jina la shule. Ndefu zinafupishwa maneno tu, kiungo hakiguswi.</span>`;
  }
  function renderSendCheck() {
    const fams = state.built.families;
    const units = fams.length;
    const enough = units <= balance();
    const lim = state.me.limits || {};
    const dayOk = !lim.dailyLimit || (Number(lim.usedToday || 0) + units <= Number(lim.dailyLimit));
    const msgs = [];
    if (state.smsProblem) msgs.push(['bad', esc(state.smsProblem)]);
    if (!enough) msgs.push(['bad', `Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kitakachotumwa mpaka salio litoshe (hatutumi nusu).`]);
    if (!dayOk) msgs.push(['bad', `Kikomo cha leo ni SMS ${fmt(lim.dailyLimit)}; zimeshatumika ${fmt(lim.usedToday)}.`]);
    if (!state.me.canSend) msgs.push(['warn', 'Shule haina jina la mtumaji linaloruhusiwa kwa sasa; huwezi kutuma.']);
    if (!fams.length) msgs.push(['warn', state.scope === 'one' ? 'Tafuta na uchague mtoto au mzazi.' : state.scope === 'classes' ? 'Chagua angalau darasa moja.' : 'Hakuna mtoto mwenye namba sahihi ya mzazi.']);
    if (!msgs.length) msgs.push(['ok', `Tayari: SMS ${fmt(units)} kwa namba ${fmt(fams.length)} · vitambulisho ${fmt(state.built.cards)} · salio ${fmt(balance())} (mtumaji ${esc((state.me.sender && state.me.sender.senderId) || '—')}).`]);
    $('sendCheck').innerHTML = msgs.map(([k, t]) => `<div class="alert ${k}">${t}</div>`).join('');
    $('sendBtn').disabled = Boolean(state.smsProblem) || !enough || !dayOk || !state.me.canSend || !fams.length || state.busy;
    $('testBtn').disabled = Boolean(state.smsProblem) || !state.me.canSend || balance() < 1 || !state.built.families.length && !V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers }).families.length || state.busy;
    $('dryBtn').disabled = state.busy || !fams.length;
  }

  // ------------------------------------------------------------------ "one parent" search + preview list
  function searchRows(q) {
    const all = V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers });
    const t = q.trim().toLowerCase();
    if (!t) return { all, hits: [] };
    const digits = t.replace(/\D/g, '');
    const hits = [];
    all.families.forEach((f) => f.children.forEach((c) => {
      const phoneHit = digits.length >= 4 && (f.msisdn.includes(digits) || ('0' + f.msisdn.slice(3)).includes(digits));
      if (phoneHit || c.name.toLowerCase().includes(t) || c.adm.toLowerCase().includes(t) || c.parentName.toLowerCase().includes(t) || c.cls.toLowerCase() === t) hits.push({ c, f });
    }));
    return { all, hits: hits.slice(0, 60) };
  }
  function renderOneList() {
    const { hits } = searchRows($('oneSearch').value);
    $('oneList').innerHTML = hits.map(({ c, f }) => `<div class="item ${state.oneAdms && state.oneAdms.has(c.adm) ? 'on' : ''}" data-m="${f.msisdn}">
      <span><b>${esc(c.name)}</b> · ${esc(c.cls)}${c.parentName ? ` · <span class="muted">${esc(c.parentName)}</span>` : ''}${f.children.length > 1 ? `<span class="badge fam">watoto ${f.children.length}</span>` : ''}</span><span class="p">${maskPhone(f.msisdn)}</span></div>`).join('')
      || `<div class="item muted">${$('oneSearch').value.trim() ? 'Hakuna anayelingana (au hana namba sahihi ya mzazi).' : 'Andika jina, namba ya usajili au simu.'}</div>`;
    $('oneList').querySelectorAll('[data-m]').forEach((el) => {
      el.onclick = () => {
        const fam = searchRows($('oneSearch').value).all.families.find((f) => f.msisdn === el.dataset.m);
        state.oneAdms = new Set(fam ? fam.children.map((c) => c.adm) : []);
        state.dry = null;
        renderOneList(); recompute();
        if (fam) showPreview(fam.children[0], fam);
      };
    });
  }
  function renderPreviewList() {
    const t = $('pvSearch').value.trim().toLowerCase();
    const all = V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers });
    const pairs = [];
    all.families.forEach((f) => f.children.forEach((c) => pairs.push({ c, f })));
    all.unreachable.forEach((c) => pairs.push({ c, f: null }));
    const list = pairs.filter(({ c }) => !t || c.name.toLowerCase().includes(t) || c.adm.toLowerCase().includes(t) || c.cls.toLowerCase() === t).slice(0, 50);
    $('pvList').innerHTML = list.map(({ c, f }) => `<div class="item ${state.preview && state.preview.c.adm === c.adm ? 'on' : ''}" data-adm="${esc(c.adm)}">
      <span><b>${esc(c.name)}</b> · ${esc(c.cls)}${c.photo ? '' : '<span class="badge nophoto">bila picha</span>'}${f && f.children.length > 1 ? `<span class="badge fam">watoto ${f.children.length}</span>` : ''}</span>
      <span class="p">${f ? maskPhone(f.msisdn) : 'hakuna namba'}</span></div>`).join('') || '<div class="item muted">Hakuna anayelingana.</div>';
    $('pvList').querySelectorAll('[data-adm]').forEach((el) => {
      el.onclick = () => { const p = pairs.find((x) => x.c.adm === el.dataset.adm); if (p) showPreview(p.c, p.f); };
    });
  }
  async function showPreview(child, fam) {
    state.preview = { c: child, f: fam };
    renderPreviewList();
    $('pvMsg').textContent = 'Inachora kitambulisho…';
    $('pvCards').innerHTML = '';
    try {
      const b = await brand();
      const card = window.SomapIdCard.card(child, state.year);
      const [f, k] = [await window.SomapIdCard.front(card, b), await window.SomapIdCard.back(card, b)];
      if (!state.preview || state.preview.c !== child) return;
      $('pvCards').innerHTML = `<div><img src="${f.toDataURL('image/png')}" alt="Mbele"><div class="cap">Mbele</div></div><div><img src="${k.toDataURL('image/png')}" alt="Nyuma"><div class="cap">Nyuma</div></div>`;
      const sib = fam && fam.children.length > 1 ? ` Familia hii (${maskPhone(fam.msisdn)}) ina watoto ${fam.children.length}: ${fam.children.map((c) => c.first).join(', ')} — kiungo kimoja.` : '';
      $('pvMsg').textContent = `${child.name} · ${child.cls} ${state.year}${child.photo ? '' : ' · hana picha (herufi za jina zinatumika)'}.${sib}`;
      $('pvActions').hidden = !fam;
    } catch (err) { $('pvMsg').textContent = 'Imeshindwa kuchora: ' + (err.message || err); }
  }
  async function previewPdf() {
    const p = state.preview;
    if (!p || !p.f) return;
    $('pvPdf').disabled = true;
    try {
      const b = await brand();
      const doc = await window.SomapIdCard.familyPdf(p.f.children.map((c) => window.SomapIdCard.card(c, state.year)), b);
      doc.save(V.fileName(p.f, state.year));
    } catch (err) { $('pvMsg').textContent = 'Imeshindwa: ' + (err.message || err); }
    finally { $('pvPdf').disabled = false; }
  }

  // ------------------------------------------------------------------ dry run (no SMS)
  async function dryRun() {
    state.busy = true; renderSendCheck();
    $('dryOut').innerHTML = '<div class="alert warn">Inakagua picha za watoto…</div>';
    try {
      const b = state.built;
      const kids = b.families.flatMap((f) => f.children);
      const broken = [];
      let i = 0;
      const withPhoto = kids.filter((c) => c.photo);
      const worker = async () => {
        while (i < withPhoto.length) {
          const c = withPhoto[i++];
          if (!(await window.SomapIdCard.probePhoto(c.photo))) broken.push(c);
          progress(`Picha ${fmt(i)} / ${fmt(withPhoto.length)}`, i / Math.max(1, withPhoto.length));
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      await refreshMe();
      const d = V.dryRun(b, smsOpts());
      const noPhoto = d.noPhoto.concat(broken);
      state.dry = { ...d, broken };
      const enough = d.units <= balance();
      const li = (c) => `<li>${esc(c.name)} <span class="muted">· ${esc(c.cls)} · ${esc(c.adm)}</span></li>`;
      $('dryOut').innerHTML = `<div class="stats">
          ${stat('Watoto (vitambulisho)', fmt(d.cards), 'gold')}${stat('Namba za simu', fmt(d.families))}
          ${stat('Bila picha', fmt(noPhoto.length), noPhoto.length ? 'bad' : 'ok')}${stat('SMS zitakazotumika', fmt(d.units), 'gold')}
          ${stat('Salio la SMS', fmt(balance()), enough ? 'ok' : 'bad')}</div>
        ${d.over.length ? `<div class="alert bad">Ujumbe ${d.over.length} ni zaidi ya SMS 1. Fupisha kiolezo.</div>` : ''}
        ${noPhoto.length ? `<div class="alert warn"><b>Watoto ${noPhoto.length} bila picha</b> — kitambulisho chao kitaonyesha herufi za jina. Ofisi iweke picha kwenye usajili kisha bonyeza Jaribio tena:
          <ul class="names">${d.noPhoto.map(li).join('')}${broken.map((c) => `<li>${esc(c.name)} <span class="muted">· ${esc(c.cls)} · picha haifunguki</span></li>`).join('')}</ul>
          <button class="btn ghost" id="noPhotoCsv" type="button" style="margin-top:6px"><i class="fas fa-file-csv"></i> Pakua orodha (CSV)</button></div>` : '<div class="alert ok">Kila mtoto ana picha inayofunguka.</div>'}
        ${d.unreachable.length ? `<div class="alert warn"><b>Watoto ${d.unreachable.length} bila namba sahihi ya mzazi</b> (hawatapata SMS; vitambulisho vyao vinapatikana Studentlist):<ul class="names">${d.unreachable.map((c) => `<li>${esc(c.name)} <span class="muted">· ${esc(c.cls)} · "${esc(c.phone || 'hakuna')}"</span></li>`).join('')}</ul></div>` : ''}`;
      const csv = $('noPhotoCsv');
      if (csv) csv.onclick = () => window.SomapSms.downloadText(`bila_picha_${state.schoolId}_${state.year}.csv`, window.SomapSms.toCsv(['Jina', 'Darasa', 'Namba ya usajili', 'Hali'], [...d.noPhoto.map((c) => [c.name, c.cls, c.adm, 'hana picha']), ...broken.map((c) => [c.name, c.cls, c.adm, 'picha haifunguki'])]));
      $('progressBox').hidden = true;
    } catch (err) {
      $('dryOut').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally { state.busy = false; renderSendCheck(); }
  }

  // ------------------------------------------------------------------ draw + store
  function progress(text, frac) {
    $('progressBox').hidden = false;
    $('progressText').textContent = text;
    $('progressBar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
  }
  async function storeFamily(fam, test) {
    const b = await brand();
    const doc = await window.SomapIdCard.familyPdf(fam.children.map((c) => window.SomapIdCard.card(c, state.year)), b);
    const bytes = doc.output('arraybuffer');
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await svc.createCert(state.schoolId, {
          batch: batchRef(test), owner: V.ownerRef(fam), filename: V.fileName(fam, state.year), pages: fam.children.length * 2,
          kind: 'kitambulisho', title: `Kitambulisho ${state.year}`, until: V.expiryMs(state.year),
        }, bytes);
        return { key: r.key, bytes: bytes.byteLength };
      } catch (err) {
        lastErr = err;
        if (err.status && err.status < 500 && err.code !== 'NETWORK') break; // a refusal will not change on retry
        await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      }
    }
    throw lastErr;
  }
  /** Draws every family's PDF and stores it; uploads overlap with drawing. Any failure stops everything. */
  async function storeAll(fams, onStep) {
    const keyOf = new Map();
    let failure = null; let done = 0; let bytes = 0;
    const inFlight = new Set();
    for (const fam of fams) {
      if (failure) break;
      const b = await brand();
      const doc = await window.SomapIdCard.familyPdf(fam.children.map((c) => window.SomapIdCard.card(c, state.year)), b);
      const pdf = doc.output('arraybuffer');
      const job = (async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const r = await svc.createCert(state.schoolId, {
              batch: batchRef(false), owner: V.ownerRef(fam), filename: V.fileName(fam, state.year), pages: fam.children.length * 2,
              kind: 'kitambulisho', title: `Kitambulisho ${state.year}`, until: V.expiryMs(state.year),
            }, pdf);
            keyOf.set(fam.msisdn, r.key);
            bytes += pdf.byteLength; done++;
            if (onStep) onStep(done, bytes);
            return;
          } catch (err) {
            if ((err.status && err.status < 500 && err.code !== 'NETWORK') || attempt === 2) { failure = failure || { err, fam }; return; }
            await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
          }
        }
      })();
      inFlight.add(job);
      job.finally(() => inFlight.delete(job));
      if (inFlight.size >= UPLOADS_IN_FLIGHT) await Promise.race(inFlight);
    }
    await Promise.all(inFlight);
    if (failure) {
      const who = failure.fam.children.map((c) => c.name).join(', ');
      throw new Error(`Kitambulisho cha ${who} hakikuhifadhiwa (${failure.err.message || failure.err}). Hakuna SMS iliyotumwa. Jaribu tena — vilivyohifadhiwa vinabaki na kiungo kilekile.`);
    }
    return { keyOf, bytes };
  }

  // ------------------------------------------------------------------ send
  function showReport(rep, label) {
    const stop = rep.stoppedBy ? `<div class="alert bad">${esc(rep.stoppedBy.message || rep.stoppedBy.code)}</div>` : '';
    const problems = rep.rows.filter((r) => ['failed', 'rejected', 'not_sent'].includes(r.status));
    $('result').innerHTML = `<div class="alert ${rep.sent && !rep.stoppedBy ? 'ok' : 'warn'}"><b>${esc(label)}</b>: zimetumwa ${fmt(rep.sent)} · zimeshindwa ${fmt(rep.failed)} · zimekataliwa ${fmt(rep.rejected)} · hazikutumwa ${fmt(rep.notSent)} · SMS zilizotumika ${fmt(rep.unitsUsed)} · hali ${esc(rep.mode || '')} · mtumaji ${esc(rep.senderId || '')}</div>${stop}`
      + (problems.length ? `<table><tr><th>Namba</th><th>Hali</th><th>Sababu</th></tr>${problems.slice(0, 50).map((r) => `<tr><td>${esc(window.SomapSms.displayPhone(r.phone))}</td><td>${esc(window.SomapSms.statusLabel(r.status))}</td><td>${esc(window.SomapSms.reasonLabel(r.reason))}</td></tr>`).join('')}</table>` : '');
  }
  async function testSend() {
    const all = V.buildFamilies(state.rows, { cardYear: state.year, leavers: state.leavers });
    const fam = (state.preview && state.preview.f) || state.built.families[0] || all.families[0];
    if (!fam) return;
    const modeText = state.me.mode === 'live' ? 'SMS HALISI' : String(state.me.mode).toUpperCase();
    if (!window.confirm(`Jaribu kwa namba yangu\n\n${modeText} MOJA kwenda ${TEST_NUMBER} pekee, yenye kiungo halisi cha kitambulisho cha ${fam.children.map((c) => c.name).join(', ')}.\nSMS 1 itatumika. Mzazi HATAPATA chochote.\n\nEndelea?`)) return;
    state.busy = true; renderSendCheck();
    $('result').innerHTML = '';
    try {
      progress('Inachora na kuhifadhi kitambulisho…', 0.3);
      const stored = await storeFamily(fam, true);
      const s = V.smsFor(fam, smsOpts(stored.key));
      if (s.parts !== 1 || !s.ok) throw new Error('Ujumbe si SMS 1; hakuna kilichotumwa.');
      progress('Inatuma SMS moja…', 0.75);
      const rep = await svc.sendAll({ schoolId: state.schoolId, purpose: V.PURPOSE, name: `Vitambulisho ${state.year} • Jaribio (namba yangu)`, messages: [{ phone: TEST_NUMBER, text: s.text, ref: 'vitambulisho-test' }] });
      progress('Imekamilika.', 1);
      showReport(rep, 'Jaribio');
      $('result').insertAdjacentHTML('beforeend', `<div class="small muted" style="margin-top:6px">Ujumbe: ${esc(s.text)}<br>PDF: KB ${fmt(Math.round(stored.bytes / 1024))} · <a href="../r/?k=${encodeURIComponent(stored.key)}" target="_blank" rel="noopener">fungua kiungo hapa</a></div>`);
    } catch (err) {
      $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally { state.busy = false; await refreshMe(); recompute(); loadHistory(); }
  }
  async function sendAll() {
    const fams = state.built.families.slice();
    if (!fams.length) return;
    await refreshMe();
    const texts = fams.map((f) => V.smsFor(f, smsOpts()));
    const units = texts.reduce((s, t) => s + t.parts, 0);
    if (texts.some((t) => t.parts !== 1 || !t.ok)) { window.alert('Ujumbe mmoja au zaidi si SMS 1. Hakuna kilichotumwa.'); return; }
    if (units > balance()) { recompute(); window.alert(`Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kilichotumwa.`); return; }
    const lim = state.me.limits || {};
    if (lim.dailyLimit && Number(lim.usedToday || 0) + units > Number(lim.dailyLimit)) { window.alert(`Kikomo cha leo ni SMS ${fmt(lim.dailyLimit)}; zimeshatumika ${fmt(lim.usedToday)}. Hakuna kilichotumwa.`); return; }
    const modeText = { dryrun: 'DRY-RUN (hakuna SMS halisi)', sandbox: 'SANDBOX (hakuna SMS halisi)', live: 'SMS HALISI kwa wazazi' }[state.me.mode] || state.me.mode;
    const cards = fams.reduce((s, f) => s + f.children.length, 0);
    if (!window.confirm(`Thibitisha: Vitambulisho ${state.year}\n\nHali: ${modeText}\nVitambulisho: ${fmt(cards)}\nNamba: ${fmt(fams.length)}\nSMS: ${fmt(units)} (salio ${fmt(balance())})\n\nMfano:\n${texts[0].text}\n\nKwanza vitambulisho vyote vitachorwa na kuhifadhiwa (dakika kadhaa — usifunge ukurasa), kisha SMS zitatumwa.\n\nTuma sasa?`)) return;
    state.busy = true; renderSendCheck();
    $('result').innerHTML = '';
    const started = Date.now();
    try {
      progress('Inachora vitambulisho…', 0);
      const { keyOf, bytes } = await storeAll(fams, (done, b) => {
        const mins = Math.ceil(((Date.now() - started) / done) * (fams.length - done) / 60000);
        progress(`Vitambulisho vya familia ${fmt(done)} / ${fmt(fams.length)} vimehifadhiwa (MB ${(b / 1048576).toFixed(1)})${done < fams.length ? ` · zimebaki kama dakika ${mins}` : ''}`, 0.75 * done / fams.length);
      });
      const messages = fams.map((f) => {
        const key = keyOf.get(f.msisdn);
        if (!key) throw new Error('Kiungo kimekosekana kwa familia moja; hakuna SMS iliyotumwa.');
        const s = V.smsFor(f, smsOpts(key));
        if (s.parts !== 1 || !s.ok) throw new Error('Ujumbe mmoja umezidi SMS 1; hakuna SMS iliyotumwa.');
        return { phone: f.msisdn, text: s.text, ref: V.messageRef(f) };
      });
      const rep = await svc.sendAll({
        schoolId: state.schoolId, purpose: V.PURPOSE, name: `Vitambulisho ${state.year} • ${fmt(fams.length)} wazazi`, messages,
        onProgress: (p) => progress(`SMS ${fmt(p.done)} / ${fmt(p.total)}`, 0.75 + 0.25 * (p.done / Math.max(1, p.total))),
      });
      progress(`Imekamilika. PDF zote: MB ${(bytes / 1048576).toFixed(1)}.`, 1);
      showReport(rep, `Vitambulisho ${state.year}`);
    } catch (err) {
      $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally { state.busy = false; await refreshMe(); recompute(); loadHistory(); }
  }

  // ------------------------------------------------------------------ history
  async function loadHistory() {
    try {
      const [camps, certs] = await Promise.all([svc.listCampaigns(state.schoolId), svc.listCerts(state.schoolId, batchRef(false)).catch(() => ({ certs: [] }))]);
      const mine = (camps.campaigns || []).filter((c) => c.purpose === V.PURPOSE);
      const links = certs.certs || [];
      const opened = links.filter((c) => Number(c.views) > 0).length;
      const views = links.reduce((s, c) => s + Number(c.views || 0), 0);
      $('history').innerHTML = `<div class="stats" style="margin-top:0">${stat(`Viungo vya ${state.year}`, fmt(links.length))}${stat('Vilivyofunguliwa', fmt(opened), 'ok')}${stat('Mara zote vilivyofunguliwa', fmt(views))}</div>`
        + (mine.length ? `<table style="margin-top:10px"><tr><th>Lini</th><th>Utumaji</th><th>Zimetumwa</th><th>Zimeshindwa</th><th>SMS</th></tr>${mine.slice(0, 30).map((c) => `<tr><td>${esc(new Date(c.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</td><td>${esc(c.name)}<br><span class="muted">${esc(c.mode)} · ${esc(c.created_by || '')}</span></td><td>${fmt(c.sent_count)}</td><td>${fmt(c.failed_count)}</td><td>${fmt(c.units_used)}</td></tr>`).join('')}</table>` : '<div class="muted" style="margin-top:8px">Bado hakuna vitambulisho vilivyotumwa.</div>');
    } catch (err) { $('history').innerHTML = `<div class="alert warn">${esc(err.message || err)}</div>`; }
  }

  // ------------------------------------------------------------------ wiring
  function wire() {
    $('yearSel').onchange = async () => {
      state.year = Number($('yearSel').value);
      fillYears();
      state.preview = null; $('pvCards').innerHTML = ''; $('pvActions').hidden = true;
      $('app').hidden = true; $('loading').hidden = false;
      try { await loadData(); } catch (err) { fatal('Imeshindwa kupakia: ' + (err.message || err)); return; }
      $('loading').hidden = true; $('app').hidden = false; recompute(); renderPreviewList(); loadHistory();
    };
    document.querySelectorAll('#scopes .scope').forEach((b) => { b.onclick = () => { state.scope = b.dataset.scope; state.dry = null; $('dryOut').innerHTML = ''; recompute(); if (state.scope === 'one') { renderOneList(); $('oneSearch').focus(); } }; });
    $('oneSearch').oninput = renderOneList;
    $('pvSearch').oninput = renderPreviewList;
    $('pvPdf').onclick = previewPdf;
    $('tplOne').onchange = () => { state.oneId = $('tplOne').value; recompute(); };
    $('tplMany').onchange = () => { state.manyId = $('tplMany').value; recompute(); };
    $('dryBtn').onclick = dryRun;
    $('testBtn').onclick = testSend;
    $('sendBtn').onclick = sendAll;
  }

  boot();
}());
