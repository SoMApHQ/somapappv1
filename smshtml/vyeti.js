/*
 * SoMAp Mawasiliano — Vyeti (certificates by SMS).
 *  Kwa mkono : one exam -> best + most improved children -> one PDF + one link per child -> one SMS per parent.
 *  Wahitimu  : this year's graduands (graduation page's own list + certificate code) -> SMS to parents.
 *  Wafanyakazi: best teachers (this exam) + best workers (1 Jan -> today) -> SMS to their own phones.
 *  Historia  : what was sent, delivery status, how often each certificate link was opened.
 * Every send: preview -> dry run (no SMS) -> confirm -> all PDFs stored -> SMS. A short balance
 * refuses the whole send; if any certificate fails to store, no SMS is sent at all.
 */
(function () {
  'use strict';
  const core = window.SomapSmsCore;
  const snap = window.SomapReportSnapshot;
  const E = window.SomapExamAwards;
  const V = window.SomapVyeti;
  const svc = window.SomapSms.create();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const local = (m) => { const p = core.normalizeTzPhone(m); return p.local || m || ''; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const CAT_LABELS = {
    schoolOverall: 'Bora shule nzima', classOverall: 'Bora kila darasa', classSubject: 'Bora kila somo',
    improvedSchool: 'Walioimarika shule nzima', improvedClass: 'Walioimarika kila darasa', teachers: 'Walimu bora', workers: 'Wafanyakazi bora',
  };
  const STUDENT_CATS = ['schoolOverall', 'classOverall', 'classSubject', 'improvedSchool', 'improvedClass'];

  const state = {
    schoolId: '', me: null, engine: null, enginePromise: null, settings: null, templates: { ...E.DEFAULT_TEMPLATES }, templateRows: [],
    rosters: {}, campaigns: [], resultsCampaign: null, plans: {}, perClassCache: {}, oneChild: null, busy: false, grad: null,
  };

  function fatal(msg) { $('fatal').textContent = msg; $('fatal').hidden = false; }
  const db = () => firebase.database();
  async function read(path) { try { const s = await db().ref(path).once('value'); return s.exists() ? s.val() : null; } catch (_) { return null; } }
  const P = (p) => (window.SOMAP && SOMAP.P ? SOMAP.P(p) : p);
  const isSocrates = () => state.schoolId === 'socrates-school';
  const schoolForSms = () => { const s = state.me && state.me.sender; return (s && Array.isArray(s.schoolPrefixes) && s.schoolPrefixes[0]) || state.me.schoolName || ''; };
  const ymdTodayEat = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');

  // ------------------------------------------------------------------ boot
  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    state.schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (!state.schoolId) { fatal('Chagua shule kwanza: fungua SoMAp na uchague shule yako.'); return; }
    try { state.me = await svc.me(state.schoolId); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    $('schoolName').textContent = state.me.schoolName || state.schoolId;
    const roleOk = Boolean(state.me.belongs && Array.isArray(state.me.allowedRoles) && state.me.allowedRoles.includes(state.me.role));
    if (!roleOk) { fatal(`Huna ruhusa ya kutuma vyeti kwa ${state.me.schoolName || 'shule hii'}.`); return; }
    showMode();
    $('app').hidden = false;
    wireTabs();
    fillYears();
    await Promise.all([loadSettings(), loadTemplates(), loadCampaigns()]);
    renderSettings();
    renderCategoryChecks();
    wireManual(); wireGrad(); wireStaff(); wireHistory();
    if (window.SomapVyetiAuto && window.SomapVyetiAuto.initPage) window.SomapVyetiAuto.initPage({ state, svc, ui: api });
    else $('autoList').innerHTML = '<div class="muted small">Hakuna vyeti vilivyopangwa.</div>';
    state.enginePromise = V.loadReportEngine('../').then((engine) => {
      state.engine = engine;
      fillExamControls();
      $('engineStatus').className = 'alert ok';
      $('engineStatus').textContent = 'Tayari: nafasi na wastani ni zilezile za Report Form.';
      $('mPrepare').disabled = false; $('sPrepare').disabled = false;
      return engine;
    }).catch((err) => {
      $('engineStatus').className = 'alert bad';
      $('engineStatus').textContent = 'Imeshindwa kuandaa Report Form: ' + (err.message || err);
      throw err;
    });
  }

  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: SMS HALISI zitatumwa ukibonyeza "Tuma".' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi.`;
    $('banner').hidden = false;
    $('walletPill').textContent = `Salio: ${fmt(m.wallet ? m.wallet.balance : 0)} SMS`;
  }
  async function refreshMe() { try { state.me = await svc.me(state.schoolId); showMode(); } catch (_) { /* keep */ } return state.me; }
  const balance = () => (state.me && state.me.wallet ? Number(state.me.wallet.balance) || 0 : 0);

  function wireTabs() {
    $('tabs').querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        $('tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + b.dataset.tab));
        if (b.dataset.tab === 'history') loadHistory();
      };
    });
  }
  function showTab(name) { const b = $('tabs').querySelector(`[data-tab="${name}"]`); if (b) b.click(); }

  function fillYears() {
    const now = new Date().getFullYear();
    const sel = String((window.somapYearContext && somapYearContext.getSelectedYear && somapYearContext.getSelectedYear()) || now);
    const years = []; for (let y = 2025; y <= now; y++) years.push(String(y));
    if (!years.includes(sel)) years.push(sel);
    ['mYear', 'sYear'].forEach((id) => { $(id).innerHTML = years.map((y) => `<option${y === sel ? ' selected' : ''}>${y}</option>`).join(''); });
    $('gYear').innerHTML = `<option>${now}</option>`;
  }

  function fillExamControls() {
    const exams = state.engine.exams();
    const opts = exams.map((e) => `<option value="${esc(e.key)}" data-label="${esc(e.label)}">${esc(e.label)}</option>`).join('');
    ['mExam', 'sExam'].forEach((id) => { $(id).innerHTML = opts; $(id).disabled = false; $(id).value = 'annual'; if (!$(id).value && exams[0]) $(id).value = exams[0].key; });
    const months = state.engine.months().length ? state.engine.months() : snap.MONTHS;
    const nowMonth = snap.MONTHS[new Date().getMonth()];
    const mOpts = months.map((m) => `<option value="${esc(m)}"${m === nowMonth ? ' selected' : ''}>${esc(snap.MONTHS_SW[snap.MONTHS.indexOf(m)] || m)}</option>`).join('');
    $('mMonth').innerHTML = mOpts; $('sMonth').innerHTML = mOpts;
    $('mClass').innerHTML = state.engine.classes().map((c) => `<option>${esc(c)}</option>`).join('');
    toggleMonths();
    fillCompare();
    updateScope();
  }
  function toggleMonths() {
    $('mMonthBox').hidden = $('mExam').value !== 'monthly';
    $('sMonthBox').hidden = $('sExam').value !== 'monthly';
  }
  function examFrom(prefix) {
    const sel = $(prefix + 'Exam');
    const opt = sel.selectedOptions[0];
    const key = sel.value;
    return { year: $(prefix + 'Year').value, key, label: opt ? opt.dataset.label : key, month: key === 'monthly' ? $(prefix + 'Month').value : '' };
  }

  // ------------------------------------------------------------------ settings + templates
  async function loadSettings() {
    try { state.settings = (await svc.vyetiSettings(state.schoolId)).settings; } catch (_) { state.settings = null; }
    if (!state.settings) state.settings = { auto: true, delayHours: 24, needsApproval: false, ...E.settingsWith({}) };
  }
  function renderSettings() {
    const s = state.settings;
    [['setSchoolTop', 'schoolTop'], ['setClassTop', 'classTop'], ['setSubjectTop', 'subjectTop'], ['setImprovedSchool', 'improvedSchool'], ['setImprovedClass', 'improvedClass'], ['setStaffTop', 'staffTop'], ['setDelay', 'delayHours']]
      .forEach(([id, k]) => { $(id).value = s[k]; });
    $('setSplit').checked = s.splitGroups !== false;
    $('setAuto').checked = s.auto !== false;
    $('setApproval').checked = Boolean(s.needsApproval);
    $('setCats').innerHTML = Object.keys(CAT_LABELS).map((k) => `<label><input type="checkbox" data-cat="${k}" ${s.categories[k] !== false ? 'checked' : ''}> ${CAT_LABELS[k]}</label>`).join('');
    $('setSave').onclick = saveSettings;
  }
  async function saveSettings() {
    const cats = {};
    $('setCats').querySelectorAll('[data-cat]').forEach((c) => { cats[c.dataset.cat] = c.checked; });
    const body = {
      schoolTop: $('setSchoolTop').value, classTop: $('setClassTop').value, subjectTop: $('setSubjectTop').value,
      improvedSchool: $('setImprovedSchool').value, improvedClass: $('setImprovedClass').value, staffTop: $('setStaffTop').value,
      splitGroups: $('setSplit').checked, auto: $('setAuto').checked, needsApproval: $('setApproval').checked, delayHours: $('setDelay').value, categories: cats,
    };
    $('setStatus').textContent = 'Inahifadhi…';
    try {
      state.settings = (await svc.saveVyetiSettings(state.schoolId, body)).settings;
      renderSettings(); renderCategoryChecks();
      $('setStatus').textContent = 'Imehifadhiwa.';
    } catch (err) { $('setStatus').textContent = 'Imeshindwa: ' + (err.message || err); }
  }
  function renderCategoryChecks() {
    const s = state.settings;
    $('mCats').innerHTML = STUDENT_CATS.map((k) => `<label><input type="checkbox" data-mcat="${k}" ${s.categories[k] !== false ? 'checked' : ''}> ${CAT_LABELS[k]}</label>`).join('');
    $('sTeachers').checked = s.categories.teachers !== false;
    $('sWorkers').checked = s.categories.workers !== false;
  }

  async function loadTemplates() {
    try { state.templateRows = (await svc.listTemplates(state.schoolId)).templates || []; } catch (_) { state.templateRows = []; }
    state.templates = V.templatesFrom(state.templateRows);
    renderTemplates();
  }
  function renderTemplates() {
    const label = { single: 'Tuzo moja', several: 'Tuzo kadhaa', graduand: 'Mhitimu', staff: 'Mfanyakazi' };
    $('tplBox').innerHTML = Object.keys(E.DEFAULT_TEMPLATES).map((k) => `<div style="margin-top:6px"><label class="f">${label[k]}</label><textarea data-tpl="${k}">${esc(state.templates[k])}</textarea></div>`).join('');
    $('tplSave').onclick = saveTemplates;
    $('tplReset').onclick = () => { $('tplBox').querySelectorAll('[data-tpl]').forEach((t) => { t.value = E.DEFAULT_TEMPLATES[t.dataset.tpl]; }); };
  }
  async function saveTemplates() {
    $('tplStatus').textContent = 'Inahifadhi…';
    try {
      for (const t of Array.from($('tplBox').querySelectorAll('[data-tpl]'))) {
        const k = t.dataset.tpl;
        const body = t.value.trim() || E.DEFAULT_TEMPLATES[k];
        if (!/\{kiungo\}/i.test(body)) throw new Error(`Kiolezo "${E.TEMPLATE_NAMES[k]}" kinahitaji {kiungo}.`);
        const existing = state.templateRows.find((x) => x.purpose === 'certificates' && x.name === E.TEMPLATE_NAMES[k]);
        await svc.saveTemplate(state.schoolId, { id: existing ? existing.id : undefined, name: E.TEMPLATE_NAMES[k], purpose: 'certificates', body });
      }
      await loadTemplates();
      $('tplStatus').textContent = 'Imehifadhiwa (inaonekana pia kwenye Violezo vya Mawasiliano).';
    } catch (err) { $('tplStatus').textContent = 'Imeshindwa: ' + (err.message || err); }
  }

  // ------------------------------------------------------------------ roster (phones)
  async function roster(year) {
    if (state.rosters[year]) return state.rosters[year];
    const rows = await window.SomapYearRoster.getYearRoster(year);
    const map = new Map();
    rows.forEach((r) => { [r.id, r.studentId, r.admissionNumber].filter(Boolean).forEach((k) => map.set(String(k), r)); });
    state.rosters[year] = { rows, map };
    return state.rosters[year];
  }

  // ------------------------------------------------------------------ results campaigns (the "same parents as the results SMS" scope)
  async function loadCampaigns() {
    try { state.campaigns = (await svc.listCampaigns(state.schoolId)).campaigns || []; } catch (_) { state.campaigns = []; }
  }
  async function findResultsCampaign(exam) {
    const name = `Matokeo • ${snap.examTitle(exam)}`;
    const c = state.campaigns.filter((x) => x.purpose === 'results' && x.name === name && Number(x.sent_count) > 0).sort((a, b) => b.created_at - a.created_at)[0];
    if (!c) return null;
    const full = await svc.getCampaign(state.schoolId, c.id);
    const adms = new Set();
    (full.messages || []).forEach((m) => { if (m.status !== 'rejected' && m.status !== 'failed') String(m.ref || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((a) => adms.add(a)); });
    const r = await roster(exam.year);
    const classes = new Set();
    adms.forEach((a) => { const row = r.map.get(a); if (row) classes.add(V.canonClass(row.classLevel || row.className)); });
    return { id: c.id, at: c.created_at, sent: c.sent_count, adms, classes };
  }

  // ------------------------------------------------------------------ plans (shared preview / dry run / send)
  function awardBadge(a) {
    if (a.type === 'teacher') return `<span class="badge teal">Mwalimu bora ${a.position} (${a.group === 'prePrimary' ? 'Awali' : 'Msingi'})</span>`;
    if (a.type === 'worker') return `<span class="badge teal">Mfanyakazi bora ${a.position}</span>`;
    if (a.type === 'graduand') return '<span class="badge gold">Cheti cha kuhitimu</span>';
    const cls = a.type === 'improved' ? 'teal' : a.scope === 'school' ? 'gold' : 'ok';
    const extra = a.type === 'improved' ? ` (${Number(a.from).toFixed(1)}%→${Number(a.to).toFixed(1)}%)` : '';
    return `<span class="badge ${cls}">${esc(E.awardPhrase(a, false))}${extra}</span>`;
  }
  const included = (plan) => plan.owners.filter((o) => !plan.excluded.has(o.ref));
  function entriesFor(plan, linkOf) {
    return included(plan).map((o) => ({ phone: o.phone, ref: o.ref, person: { kind: o.kind, name: o.name, link: linkOf(o), awards: o.awards, values: o.values } }));
  }
  function planMessages(plan, linkOf) {
    return V.buildMessages({ entries: entriesFor(plan, linkOf || (() => V.SAMPLE_LINK)), school: schoolForSms(), examTitle: plan.title, templates: state.templates });
  }

  function renderPlan(plan) {
    const box = $(plan.panel);
    const owners = plan.owners;
    const msg = planMessages(plan);
    const pages = included(plan).reduce((s, o) => s + o.awards.length, 0);
    const units = msg.messages.reduce((s, m) => s + m.parts, 0);
    const over = msg.messages.filter((m) => !m.fits).length;
    const bal = balance();
    const who = plan.kind === 'staff' ? 'Wafanyakazi' : plan.kind === 'grad' ? 'Wahitimu' : 'Watoto';
    const stat = (l, v, c) => `<div class="stat ${c || ''}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
    const rows = owners.map((o) => {
      const off = plan.excluded.has(o.ref);
      const phone = core.normalizeTzPhone(o.phone);
      return `<tr class="${off ? 'off' : ''}"><td><input type="checkbox" data-owner="${esc(o.ref)}" ${off ? '' : 'checked'}></td>
        <td><b>${esc(o.name)}</b><div class="small muted">${esc(o.className || o.role || '')}</div></td>
        <td>${o.awards.map(awardBadge).join('')}</td>
        <td class="mono small">${phone.status === 'VALID' ? esc(phone.local) : '<span class="badge bad">hakuna namba sahihi</span>'}</td>
        <td><button class="linkbtn" type="button" data-preview="${esc(o.ref)}"><i class="fas fa-eye"></i> Ona</button></td></tr>`;
    }).join('');
    box.innerHTML = `
      <section class="card">
        <h2><span class="step">3</span>Hakiki: ${esc(plan.heading)}</h2>
        ${plan.notes && plan.notes.length ? `<div class="alert warn small">${plan.notes.map(esc).join('<br>')}</div>` : ''}
        <div class="stats">${stat('Vyeti (kurasa)', fmt(pages), 'ok')}${stat(who, fmt(included(plan).length))}${stat('Ujumbe (namba)', fmt(msg.messages.length))}${stat('SMS zinazohitajika', fmt(units), units > bal ? 'bad' : '')}${stat('Salio', fmt(bal), units > bal ? 'bad' : '')}</div>
        ${over ? `<div class="alert warn">Ujumbe ${over} unazidi SMS 2 hata baada ya kufupishwa.</div>` : ''}
        ${units > bal ? '<div class="alert bad">Salio halitoshi kwa vyeti vyote. Hakuna kitakachotumwa hadi salio liongezwe (au punguza wapokeaji).</div>' : ''}
        <div class="row" style="margin-top:8px"><input type="search" placeholder="Tafuta jina, darasa au simu" data-plan-search style="flex:1 1 240px"><span class="small muted">${fmt(owners.length)} kwenye orodha</span></div>
        <div class="tablewrap" style="margin-top:8px"><table><thead><tr><th></th><th>${({ Watoto: 'Mtoto', Wahitimu: 'Mhitimu', Wafanyakazi: 'Mfanyakazi' })[who]}</th><th>Vyeti</th><th>Simu</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted">Hakuna mshindi kwenye uchaguzi huu.</td></tr>'}</tbody></table></div>
        ${msg.unreachable.length ? `<details><summary>Hawana namba sahihi: ${msg.unreachable.length}</summary><p class="small">${msg.unreachable.map((u) => esc(u.row.person.name)).join(', ')}</p></details>` : ''}
        ${plan.gaps && plan.gaps.length ? `<details><summary>Hawakuingia kwenye orodha za shule nzima / waliomarika: ${plan.gaps.length}</summary><p class="small">${plan.gaps.slice(0, 300).map((g) => `${esc(g.name)} (${esc(g.className || '')}): ${esc(g.reason)}`).join('<br>')}</p></details>` : ''}
        ${plan.errors && plan.errors.length ? `<div class="alert bad small">${plan.errors.map(esc).join('<br>')}</div>` : ''}
        <h3 class="small muted">Mfano wa ujumbe (kiungo halisi kitawekwa wakati wa kutuma)</h3>
        ${msg.messages.slice(0, 3).map((m) => `<div class="preview"><div class="meta">${esc(m.local)} • SMS ${m.parts}</div>${esc(m.text)}</div>`).join('') || '<div class="muted">—</div>'}
      </section>
      <section class="card">
        <h2><span class="step">4</span>Jaribio, kisha tuma</h2>
        <p class="small muted">Jaribio halitumi SMS wala kuhifadhi kitu: linachora vyeti vya mfano, linapima ukubwa na kuhakiki gharama na salio.</p>
        <div class="row"><button class="btn secondary" type="button" data-dry><i class="fas fa-flask"></i> Jaribio (bila SMS)</button>
          <button class="btn gold" type="button" data-send ${plan.dry && plan.dry.ok ? '' : 'disabled'}><i class="fas fa-paper-plane"></i> Tuma vyeti (SMS ${fmt(units)})</button>
          <span class="small muted">${state.me.mode === 'live' ? 'Kutuma = SMS halisi.' : 'Hali: ' + esc(state.me.mode)}</span></div>
        <div data-dryout>${plan.dry ? plan.dry.html : ''}</div>
        <div data-progress hidden><div class="progress"><div data-bar></div></div><div class="small muted" data-text></div></div>
        <div data-result></div>
      </section>`;
    box.querySelectorAll('[data-owner]').forEach((cb) => {
      cb.onchange = () => { if (cb.checked) plan.excluded.delete(cb.dataset.owner); else plan.excluded.add(cb.dataset.owner); plan.dry = null; renderPlan(plan); };
    });
    box.querySelectorAll('[data-preview]').forEach((b) => { b.onclick = () => previewOwner(plan, plan.owners.find((o) => o.ref === b.dataset.preview)); });
    const search = box.querySelector('[data-plan-search]');
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      box.querySelectorAll('tbody tr').forEach((tr) => { tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    };
    box.querySelector('[data-dry]').onclick = () => dryRun(plan);
    box.querySelector('[data-send]').onclick = () => sendPlan(plan);
  }

  function ctxFor(plan) {
    return { school: state.brand, exam: plan.exam, titles: V.examTitles(plan.exam), issuedDate: new Date(), footer: `VERIFIED BY SOMAP · ${V.examTitles(plan.exam).en.toUpperCase()}` };
  }
  async function loadBrand() {
    if (state.brand) return state.brand;
    const profile = (await read(`schools/${state.schoolId}/profile`)) || {};
    const name = String(profile.name || profile.schoolName || (state.me && state.me.schoolName) || '').trim();
    state.brand = { id: state.schoolId, name, tagline: String(profile.motto || profile.tagline || (isSocrates() ? 'English Medium Pre & Primary School' : '')).trim(), logoUrl: String(profile.logoUrl || '').trim() };
    return state.brand;
  }

  async function ownerPdf(plan, o) {
    if (plan.kind === 'grad') {
      const bytes = await V.renderGraduandPdf(state.grad.suite, o.gradAdm);
      return { bytes, pages: 1, filename: `cheti_kuhitimu_${o.fileName || V.fileSafe(o.name) + '.pdf'}` };
    }
    await loadBrand();
    return V.renderOwnerPdf(o, ctxFor(plan));
  }

  async function previewOwner(plan, o) {
    if (!o) return;
    $('previewTitle').textContent = `${o.name} • vyeti ${o.awards.length}`;
    $('previewBody').innerHTML = '<div class="muted">Inachora…</div>';
    $('previewModal').classList.add('show');
    try {
      if (plan.kind === 'grad') {
        const pdf = await ownerPdf(plan, o);
        const url = URL.createObjectURL(new Blob([pdf.bytes], { type: 'application/pdf' }));
        $('previewBody').innerHTML = `<iframe src="${url}" style="width:100%;height:70vh;border:0"></iframe>`;
        return;
      }
      await loadBrand();
      const ctx = ctxFor(plan);
      const imgs = [];
      for (const a of o.awards) imgs.push(await V.previewImage(a, ctx));
      $('previewBody').innerHTML = imgs.map((u) => `<img src="${u}" alt="">`).join('');
    } catch (err) { $('previewBody').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; }
  }
  $('previewClose').onclick = () => $('previewModal').classList.remove('show');

  function setProgress(plan, pct, text) {
    const box = $(plan.panel);
    box.querySelector('[data-progress]').hidden = false;
    box.querySelector('[data-bar]').style.width = `${Math.round(pct)}%`;
    box.querySelector('[data-text]').textContent = text;
  }

  async function dryRun(plan) {
    if (state.busy) return;
    state.busy = true;
    const box = $(plan.panel);
    const out = box.querySelector('[data-dryout]');
    out.innerHTML = '<div class="muted">Jaribio linaendelea…</div>';
    try {
      await refreshMe();
      const owners = included(plan).filter((o) => core.normalizeTzPhone(o.phone).status === 'VALID');
      const msg = planMessages(plan);
      const units = msg.messages.reduce((s, m) => s + m.parts, 0);
      const pages = owners.reduce((s, o) => s + o.awards.length, 0);
      // Draw sample PDFs: the biggest bundles (they are the ones that could be too large).
      const samples = owners.slice().sort((a, b) => b.awards.length - a.awards.length).slice(0, 3);
      let bytes = 0; let samplePages = 0; const lines = [];
      for (let i = 0; i < samples.length; i++) {
        setProgress(plan, (i / samples.length) * 100, `Jaribio: cheti cha ${samples[i].name}…`);
        const pdf = await ownerPdf(plan, samples[i]);
        bytes += pdf.bytes.length; samplePages += pdf.pages;
        lines.push(`${esc(samples[i].name)}: kurasa ${pdf.pages}, ${(pdf.bytes.length / 1024).toFixed(0)} KB`);
      }
      setProgress(plan, 100, 'Jaribio limekamilika.');
      const estMb = samplePages ? ((bytes / samplePages) * pages) / 1048576 : 0;
      const tooLong = msg.messages.filter((m) => !m.fits).length;
      const bal = balance();
      const ok = owners.length > 0 && units <= bal && !tooLong && state.me.canSend;
      plan.dry = {
        ok, units, at: Date.now(),
        html: `<div class="alert ${ok ? 'ok' : 'bad'}"><b>Jaribio (hakuna SMS iliyotumwa):</b><br>
          Vyeti ${fmt(pages)} kwa ${fmt(owners.length)} • ujumbe ${fmt(msg.messages.length)} • SMS ${fmt(units)} • salio ${fmt(bal)}${units > bal ? ' — <b>salio halitoshi</b>' : ''}<br>
          Ukubwa wa vyeti vyote (makisio): ${estMb.toFixed(1)} MB • ${lines.join(' • ')}
          ${tooLong ? `<br>Ujumbe ${tooLong} unazidi SMS 2.` : ''}${state.me.canSend ? '' : '<br>Shule haina jina la mtumaji linalotumika.'}</div>`,
      };
    } catch (err) {
      plan.dry = { ok: false, html: `<div class="alert bad">Jaribio limeshindwa: ${esc(err.message || err)}</div>` };
    } finally {
      state.busy = false;
      renderPlan(plan);
    }
  }

  async function withRetry(fn, tries) {
    let last = null;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (err) { last = err; if (err && err.status && err.status < 500 && err.status !== 429) break; await sleep(1500 * (i + 1)); }
    }
    throw last;
  }

  /** Store every certificate, then send. Nothing is sent unless ALL certificates are stored. */
  async function sendPlan(plan) {
    if (state.busy) return;
    if (!plan.dry || !plan.dry.ok) { alert('Fanya jaribio kwanza.'); return; }
    await refreshMe();
    const owners = included(plan).filter((o) => core.normalizeTzPhone(o.phone).status === 'VALID');
    const draft = planMessages(plan);
    const units = draft.messages.reduce((s, m) => s + m.parts, 0);
    if (units > balance()) { alert(`Salio halitoshi: SMS ${units} zinahitajika, salio ni ${balance()}. Hakuna kilichotumwa.`); return; }
    if (!confirm(`Tuma vyeti (${plan.heading})?\n\nVyeti kwa: ${owners.length}\nUjumbe: ${draft.messages.length}\nSMS: ${units}\nHali: ${state.me.mode}\n\nKila mmoja atapata kiungo cha vyeti vyake (siku 60).`)) return;
    state.busy = true;
    const box = $(plan.panel);
    const result = box.querySelector('[data-result]');
    box.querySelector('[data-send]').disabled = true;
    result.innerHTML = '';
    try {
      const keys = {};
      for (let i = 0; i < owners.length; i++) {
        const o = owners[i];
        setProgress(plan, (i / owners.length) * 80, `Inaandaa na kuhifadhi vyeti ${i + 1}/${owners.length}: ${o.name}`);
        const pdf = await ownerPdf(plan, o);
        const up = await withRetry(() => svc.createCert(state.schoolId, { batch: plan.batch, owner: o.ref, filename: pdf.filename, pages: pdf.pages, kind: o.kind, title: plan.title }, pdf.bytes), 3);
        keys[o.ref] = up.key;
      }
      const msg = planMessages(plan, (o) => snap.reportUrl(keys[o.ref]));
      const messages = msg.messages.filter((m) => m.people.every((p) => /k=[A-Za-z0-9]{14}$/.test(p.link)));
      setProgress(plan, 80, `Inatuma SMS ${messages.length}…`);
      const report = await svc.sendAll({
        schoolId: state.schoolId, purpose: 'certificates', name: `Vyeti • ${plan.heading}`.slice(0, 120),
        messages: messages.map((m) => ({ phone: m.phone, text: m.text, ref: m.ref })),
        onProgress: (p) => setProgress(plan, 80 + (p.done / Math.max(1, p.total)) * 20, `SMS ${p.done}/${p.total} • zimetumwa ${p.sent} • zimeshindwa ${p.failed}`),
      });
      setProgress(plan, 100, 'Imekamilika.');
      plan.lastReport = report;
      result.innerHTML = `<div class="alert ${report.stoppedBy ? 'bad' : 'ok'}">${report.stoppedBy ? 'Ilisimama: ' + esc(report.stoppedBy.message || report.stoppedBy.code) + '<br>' : ''}Vyeti ${owners.length} vimehifadhiwa. SMS: zimetumwa ${report.sent}, zimeshindwa ${report.failed}, zimekataliwa ${report.rejected}, hazikutumwa ${report.notSent}. SMS ${report.unitsUsed}.</div>
        <div class="row"><button class="btn ghost" type="button" data-csv>Pakua CSV</button></div>`;
      result.querySelector('[data-csv]').onclick = () => SomapSms.downloadText(`vyeti-${state.schoolId}-${Date.now()}.csv`, SomapSms.reportCsv(report));
      loadCampaigns();
    } catch (err) {
      result.innerHTML = `<div class="alert bad">${esc(err.message || err)}<br><b>Hakuna SMS iliyotumwa.</b> Jaribu tena; vyeti vilivyokwisha hifadhiwa vitabaki na viungo vilevile.</div>`;
    } finally {
      state.busy = false;
      await refreshMe();
    }
  }

  // ------------------------------------------------------------------ KWA MKONO (one exam)
  function fillCompare() {
    const exam = examFrom('m');
    const auto = E.previousExam(exam, snap.MONTHS.filter((m, i) => i < snap.MONTHS.indexOf(exam.month)));
    const opts = [`<option value="auto">Mtihani uliotangulia${auto ? ` (${esc(auto.label === 'Monthly' ? 'Monthly ' + auto.month : auto.label)})` : ''}</option>`, '<option value="none">Usilinganishe (bila walioimarika)</option>'];
    (state.engine ? state.engine.exams() : []).forEach((e) => {
      if (e.key === 'monthly') snap.MONTHS.forEach((m) => opts.push(`<option value="${esc(JSON.stringify({ key: 'monthly', label: e.label, month: m }))}">Monthly ${esc(snap.MONTHS_SW[snap.MONTHS.indexOf(m)])}</option>`));
      else if (e.key !== exam.key) opts.push(`<option value="${esc(JSON.stringify({ key: e.key, label: e.label, month: '' }))}">${esc(e.label)}</option>`);
    });
    $('mCompare').innerHTML = opts.join('');
    $('mCompareHint').textContent = exam.key === 'monthly'
      ? 'Otomatiki: mwezi uliotangulia wenye matokeo kwa kila darasa.'
      : auto ? `Otomatiki: ${snap.examTitle(exam)} ikilinganishwa na ${auto.label} ${exam.year}.` : 'Hakuna mtihani uliotangulia; chagua mwingine au usilinganishe.';
  }
  async function updateScope() {
    const exam = examFrom('m');
    $('mScope').innerHTML = '<option value="all">Shule nzima</option><option value="class">Darasa moja</option><option value="one">Mtoto mmoja</option>';
    $('mScopeHint').textContent = '';
    state.resultsCampaign = null;
    try {
      const rc = await findResultsCampaign(exam);
      if (rc && JSON.stringify(examFrom('m')) === JSON.stringify(exam)) {
        state.resultsCampaign = rc;
        $('mScope').insertAdjacentHTML('afterbegin', `<option value="sms">Kama SMS ya matokeo (${esc(new Date(rc.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))})</option>`);
        $('mScope').value = 'sms';
        $('mScopeHint').textContent = `SMS ya matokeo ya ${snap.examTitle(exam)} ilitumwa ${new Date(rc.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} kwa wazazi ${rc.sent}. Vyeti vitaenda kwa madarasa hayo: ${Array.from(rc.classes).join(', ') || '—'}.`;
      }
    } catch (_) { /* no history access: other scopes still work */ }
    scopeUi();
  }
  function scopeUi() {
    const sc = $('mScope').value;
    $('mClassBox').hidden = sc !== 'class';
    $('mOneBox').hidden = sc !== 'one';
  }
  let searchTimer = null;
  async function searchOne() {
    const q = $('mOneSearch').value.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    if (q.length < 2) { $('mOneResults').innerHTML = ''; return; }
    const r = await roster($('mYear').value);
    const rows = r.rows.filter((x) => String(x.fullName || '').toLowerCase().includes(q) || String(x.admissionNumber || '').toLowerCase().includes(q)
      || (digits.length >= 4 && (core.normalizeTzPhone(x.parentContact).local || '').includes(digits.replace(/^255/, '0')))).slice(0, 30);
    $('mOneResults').innerHTML = rows.length ? rows.map((x, i) => `<button type="button" class="pick" data-i="${i}"><b>${esc(x.fullName)}</b> <span>(${esc(x.classLevel || x.className || '')} • ${esc(x.admissionNumber || '')})</span></button>`).join('') : '<div class="small muted">Hakuna anayelingana.</div>';
    $('mOneResults').querySelectorAll('.pick').forEach((b) => { b.onclick = () => { state.oneChild = rows[Number(b.dataset.i)]; $('mOneResults').innerHTML = `<div class="alert ok">Umechagua: <b>${esc(state.oneChild.fullName)}</b> (${esc(state.oneChild.classLevel || '')})</div>`; }; });
  }

  function wireManual() {
    $('mExam').onchange = () => { toggleMonths(); fillCompare(); updateScope(); };
    $('mMonth').onchange = () => { fillCompare(); updateScope(); };
    $('mYear').onchange = () => { fillCompare(); updateScope(); };
    $('mScope').onchange = scopeUi;
    $('mOneSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(searchOne, 200); };
    $('mPrepare').onclick = prepareManual;
  }

  async function perClassFor(exam, compare, settings, onProgress) {
    const engine = await state.enginePromise;
    const key = V.batchRef(exam) + '|' + JSON.stringify(compare) + '|' + JSON.stringify(settings);
    if (state.perClassCache[key]) return state.perClassCache[key];
    const res = await V.computeStudentAwards({ engine, exam, classes: engine.classes(), compare, settings, onProgress });
    state.perClassCache[key] = res;
    return res;
  }

  async function prepareManual() {
    if (state.busy) return;
    const exam = examFrom('m');
    const scope = $('mScope').value;
    if (scope === 'one' && !state.oneChild) { alert('Tafuta na uchague mtoto kwanza.'); return; }
    const cats = {};
    $('mCats').querySelectorAll('[data-mcat]').forEach((c) => { cats[c.dataset.mcat] = c.checked; });
    const settings = { ...state.settings, categories: { ...state.settings.categories, ...cats, teachers: false, workers: false } };
    let compare = $('mCompare').value;
    if (compare !== 'auto' && compare !== 'none') compare = JSON.parse(compare);
    if (!cats.improvedSchool && !cats.improvedClass) compare = 'none';
    state.busy = true;
    $('mPrepare').disabled = true;
    $('mProgressBox').hidden = false;
    $('mPlan').innerHTML = '';
    try {
      const res = await perClassFor(exam, compare, settings, (p) => {
        $('mProgressBar').style.width = `${Math.round(((p.i + (p.phase === 'previous' ? 0.5 : 0)) / Math.max(1, p.n)) * (p.phase === 'previous' ? 50 : 50) + (p.phase === 'previous' ? 50 : 0))}%`;
        $('mProgressText').textContent = p.phase === 'previous' ? `Mtihani wa kulinganisha (${p.previous.label}${p.previous.month ? ' ' + p.previous.month : ''}): ${p.className}…` : `Inasoma ${p.className} (${p.i + 1}/${p.n})…`;
      });
      $('mProgressBar').style.width = '100%';
      const r = await roster(exam.year);
      let owners = E.bundleByOwner(res.awards);
      const notes = [];
      if (scope === 'sms' && state.resultsCampaign) {
        const keep = new Set(Array.from(state.resultsCampaign.classes).map((c) => V.canonClass(c)));
        owners = owners.filter((o) => keep.has(V.canonClass(o.className)));
      } else if (scope === 'class') {
        const c = V.canonClass($('mClass').value);
        owners = owners.filter((o) => V.canonClass(o.className) === c);
      } else if (scope === 'one') {
        const ids = new Set([state.oneChild.id, state.oneChild.studentId, state.oneChild.admissionNumber].filter(Boolean).map(String));
        owners = owners.filter((o) => ids.has(String(o.adm)) || ids.has(String(o.key)));
        if (!owners.length) notes.push(`${state.oneChild.fullName} hayumo kwenye washindi wa ${snap.examTitle(exam)}.`);
      }
      owners.forEach((o) => {
        const row = r.map.get(String(o.adm));
        const bridge = res.perClass.find((c) => c.className === o.className);
        const s = bridge && bridge.students.find((x) => x.adm === o.adm);
        o.kind = 'student';
        o.phone = (row && row.parentContact) || (s && s.parentContact) || '';
      });
      const prevNames = Array.from(new Set(Object.values(res.prevByClass).map((p) => p.titleSw)));
      if (prevNames.length) notes.push(`Waliomarika: ${snap.examTitle(exam)} ikilinganishwa na ${prevNames.join(', ')}.`);
      const plan = {
        kind: 'exam', panel: 'mPlan', exam, title: snap.examTitle(exam), heading: snap.examTitle(exam), batch: V.batchRef(exam),
        owners, excluded: new Set(), dry: null, notes, gaps: res.gaps, errors: res.errors,
      };
      state.plans.manual = plan;
      renderPlan(plan);
    } catch (err) {
      $('mPlan').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally {
      state.busy = false;
      $('mPrepare').disabled = false;
    }
  }

  // ------------------------------------------------------------------ WAHITIMU (graduands)
  function wireGrad() { $('gLoad').onclick = prepareGrad; }
  async function prepareGrad() {
    if (state.busy) return;
    state.busy = true;
    $('gLoad').disabled = true;
    $('gProgressBox').hidden = false;
    $('gPlan').innerHTML = '';
    const year = $('gYear').value;
    try {
      if (!state.grad) {
        state.grad = await V.loadGraduationPage('../', (st, ms) => {
          $('gProgressBar').style.width = `${Math.min(95, ms / 1200)}%`;
          $('gProgressText').textContent = st.rosterLoaded ? `Orodha ya wahitimu inakamilishwa (${st.students} kwenye kumbukumbu za mahafali)…` : 'Inafungua vyeti vya Mahafali…';
        });
      }
      $('gProgressText').textContent = 'Inaandaa orodha ya picha za wanafunzi…';
      await state.grad.warm;
      $('gProgressBar').style.width = '100%';
      $('gProgressText').textContent = 'Tayari.';
      const list = state.grad.suite.certificateRoster();
      const r = await roster(year);
      const owners = list.map((g) => {
        const row = r.map.get(String(g.adm));
        return {
          ref: `GRAD:${g.adm}`, key: g.adm, adm: g.adm, gradAdm: g.adm, name: g.name, className: g.className, kind: 'graduand',
          awards: [{ type: 'graduand', position: 0 }], fileName: g.fileName, stored: g.stored,
          phone: (row && row.parentContact) || g.phone || '',
          values: { darasa: E.graduandDarasa(g.className), mwaka: year },
        };
      });
      const missing = owners.filter((o) => !o.stored).length;
      const notes = [`Wahitimu ${owners.length} (${list.filter((g) => g.pulledUp).length} waliopandishwa). Hawana cheti kilichohifadhiwa kwenye Mahafali: ${missing} — vyote vitachorwa sasa kwa msimbo wa Mahafali.`];
      const exam = { year, key: 'grad', label: 'Mahafali', month: '' };
      const plan = { kind: 'grad', panel: 'gPlan', exam, title: '', heading: `Wahitimu ${year}`, batch: V.gradBatchRef(year), owners, excluded: new Set(), dry: null, notes };
      state.plans.grad = plan;
      renderPlan(plan);
    } catch (err) {
      $('gPlan').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally {
      state.busy = false;
      $('gLoad').disabled = false;
    }
  }

  // ------------------------------------------------------------------ WAFANYAKAZI (staff)
  function wireStaff() {
    $('sExam').onchange = toggleMonths;
    $('sPrepare').onclick = prepareStaff;
  }
  async function prepareStaff() {
    if (state.busy) return;
    const exam = examFrom('s');
    const settings = { ...state.settings, categories: { ...state.settings.categories, teachers: $('sTeachers').checked, workers: $('sWorkers').checked } };
    state.busy = true;
    $('sPrepare').disabled = true;
    $('sProgressBox').hidden = false;
    $('sPlan').innerHTML = '';
    try {
      let perClass = [];
      if (settings.categories.teachers) {
        const res = await perClassFor(exam, 'none', { ...state.settings, categories: { ...state.settings.categories, improvedSchool: false, improvedClass: false } }, (p) => {
          $('sProgressBar').style.width = `${Math.round((p.i / Math.max(1, p.n)) * 60)}%`;
          $('sProgressText').textContent = `Matokeo ya ${p.className} (${p.i + 1}/${p.n})…`;
        });
        perClass = res.perClass;
      }
      const res = await V.computeStaffAwards({
        read, P, isSocrates: isSocrates(), year: exam.year, perClass, settings, untilYmd: ymdTodayEat(),
        onProgress: (p) => { $('sProgressBar').style.width = `${60 + Math.round((p.i / Math.max(1, p.n)) * 40)}%`; $('sProgressText').textContent = `Mahudhurio ya wafanyakazi ${p.i}/${p.n}…`; },
      });
      $('sProgressBar').style.width = '100%';
      $('sProgressText').textContent = 'Tayari.';
      const owners = E.bundleByOwner(res.awards).map((o) => {
        const first = o.awards[0];
        return { ...o, kind: 'staff', role: first.role || '', className: first.role || '', phone: first.phone || '', values: { nafasi: E.nafasiWord(first.position), kundi: E.staffKundi(first) } };
      });
      const plan = { kind: 'staff', panel: 'sPlan', exam, title: snap.examTitle(exam), heading: `Wafanyakazi • ${snap.examTitle(exam)}`, batch: V.batchRef(exam), owners, excluded: new Set(), dry: null, gaps: res.gaps.map((g) => ({ name: g.name, className: '', reason: g.reason })), notes: [] };
      state.plans.staff = plan;
      renderPlan(plan);
    } catch (err) {
      $('sPlan').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally {
      state.busy = false;
      $('sPrepare').disabled = false;
    }
  }

  // ------------------------------------------------------------------ HISTORIA
  function wireHistory() { $('hRefresh').onclick = loadHistory; }
  async function loadHistory() {
    await loadCampaigns();
    const rows = state.campaigns.filter((c) => c.purpose === 'certificates');
    $('hCampaigns').innerHTML = rows.length ? rows.map((c) => `<tr><td>${esc(new Date(c.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</td><td>${esc(c.name)}</td><td>${esc(c.mode)}</td><td>${fmt(c.sent_count)}${c.failed_count ? ` <span class="badge bad">${fmt(c.failed_count)} zimeshindwa</span>` : ''}</td><td>${fmt(c.units_used)}</td><td><button class="linkbtn" type="button" data-c="${esc(c.id)}">Ona</button>${canResend(c) ? ` <button class="btn secondary" type="button" data-resend="${esc(c.id)}">Tuma tena</button>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="6" class="muted">Bado hakuna vyeti vilivyotumwa.</td></tr>';
    $('hCampaigns').querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => showCampaign(b.dataset.c); });
    $('hCampaigns').querySelectorAll('[data-resend]').forEach((b) => { b.onclick = () => openResend(b.dataset.resend); });
    try {
      const batches = (await svc.listCerts(state.schoolId)).certs || [];
      $('hBatches').innerHTML = batches.length ? batches.map((b) => `<tr><td class="mono">${esc(b.batch_ref)}</td><td>${fmt(b.n)}</td><td>${fmt(b.views || 0)}</td><td>${(Number(b.bytes || 0) / 1048576).toFixed(1)} MB</td><td>${esc(new Date(b.updated_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</td></tr>`).join('')
        : '<tr><td colspan="5" class="muted">Hakuna.</td></tr>';
      state.historyBatches = batches;
    } catch (err) { $('hBatches').innerHTML = `<tr><td colspan="5" class="muted">${esc(err.message || err)}</td></tr>`; }
  }
  async function showCampaign(id) {
    const box = $('hDetail');
    box.hidden = false;
    box.innerHTML = '<div class="muted">Inapakia…</div>';
    try {
      const full = await svc.getCampaign(state.schoolId, id);
      // Views per owner: from the certificate batch that holds most of this send's owners.
      const refs = new Set((full.messages || []).flatMap((m) => String(m.ref || '').split(',')).filter(Boolean));
      let views = new Map();
      for (const b of (state.historyBatches || []).slice(0, 12)) {
        const list = (await svc.listCerts(state.schoolId, b.batch_ref)).certs || [];
        const hit = list.filter((c) => refs.has(c.owner_ref));
        if (hit.length > views.size) views = new Map(hit.map((c) => [c.owner_ref, c]));
        if (views.size >= refs.size) break;
      }
      const rows = (full.messages || []).map((m) => {
        const owners = String(m.ref || '').split(',').filter(Boolean);
        const seen = owners.map((r) => (views.get(r) ? Number(views.get(r).views) || 0 : null)).filter((v) => v !== null);
        const opened = seen.length ? `${seen.reduce((a, b) => a + b, 0)}×` : '—';
        return `<tr><td class="mono small">${esc(SomapSms.displayPhone(m.msisdn))}</td><td><span class="badge ${m.status === 'failed' || m.status === 'rejected' ? 'bad' : 'ok'}">${esc(SomapSms.statusLabel(m.status))}</span>${m.failure_reason ? `<div class="small muted">${esc(SomapSms.reasonLabel(m.failure_reason))}</div>` : ''}</td><td>${esc(opened)}</td><td class="small">${esc(m.text || '')}</td></tr>`;
      }).join('');
      box.innerHTML = `<h3>${esc(full.campaign.name)} • ${esc(new Date(full.campaign.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</h3>
        <div class="tablewrap"><table><thead><tr><th>Namba</th><th>Hali</th><th>Kiungo kimefunguliwa</th><th>Ujumbe</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="muted">Hakuna ujumbe.</td></tr>'}</tbody></table></div>`;
    } catch (err) { box.innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; }
  }

  // ------------------------------------------------------------------ TUMA TENA (refused / failed certificate campaign)
  // Reuses the certificates already stored (same links, nothing redrawn); only numbers that did not receive it.
  const RS = window.SomapVyetiResend;
  const canResend = (c) => c.purpose === 'certificates' && c.status !== 'open' && c.mode === 'live' && Number(c.failed_count) > 0;
  async function openResend(id) {
    const box = $('hDetail');
    box.hidden = false;
    box.innerHTML = '<div class="muted">Inapakia ujumbe wa awali…</div>';
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      await loadCampaigns();
      const c = state.campaigns.find((x) => x.id === id);
      if (!c) throw new Error('Kampeni haipo.');
      // Every certificate campaign of the school: a number that already received a certificate SMS is skipped.
      const all = [];
      let mine = [];
      for (const x of state.campaigns.filter((k) => k.purpose === 'certificates')) {
        const full = await svc.getCampaign(state.schoolId, x.id);
        (full.messages || []).forEach((m) => all.push(m));
        if (x.id === id) mine = full.messages || [];
      }
      const t = RS.resendTargets({ campaignMessages: mine, allCertMessages: all });
      const rs = { id, campaign: c, title: RS.examTitleFromCampaign(c.name), t, built: null, dry: null };
      state.resend = rs;
      const children = t.targets.reduce((s, x) => s + x.keys.length, 0);
      box.innerHTML = `<h3>Tuma tena: ${esc(c.name)}</h3>
        <p class="muted small">Vyeti vilivyokwisha hifadhiwa vinatumika tena (viungo vilevile, hakuna kuchora upya). Ujumbe unaenda tu kwa namba ambazo hazikupokea.</p>
        <div class="alert ok">Namba za kutumiwa: <b>${fmt(t.targets.length)}</b> • watoto (viungo): <b>${fmt(children)}</b>
          ${t.received.length ? `<br>Wameshapokea (hawatatumiwa): ${fmt(t.received.length)}` : ''}
          ${t.uncertain.length ? `<br>Hali haijulikani (hawatatumiwa, ili mtu asipate mara mbili): ${fmt(t.uncertain.length)}` : ''}</div>
        <div class="checks" style="margin:8px 0">
          <label><input type="radio" name="rsWording" value="original" checked> Ujumbe wa awali (kama ulivyoandaliwa)</label>
          <label><input type="radio" name="rsWording" value="custom"> Ujumbe wangu</label>
        </div>
        <div id="rsCustom" hidden>
          <label class="f">Mtoto mmoja — {shule} {jina} {mtihani} {kiungo}</label><textarea id="rsSingle">${esc(RS.DEFAULT_RESEND.single)}</textarea>
          <label class="f" style="margin-top:6px">Watoto zaidi ya mmoja kwa namba moja — {shule} {mtihani} {orodha} (= "Jina kiungo; Jina kiungo")</label><textarea id="rsFamily">${esc(RS.DEFAULT_RESEND.family)}</textarea>
        </div>
        <div class="row" style="margin-top:8px">
          <button class="btn secondary" type="button" id="rsPreview">Hakiki</button>
          <button class="btn secondary" type="button" id="rsDry" disabled>Jaribio (bila SMS)</button>
          <button class="btn danger" type="button" id="rsSend" disabled>Tuma</button>
        </div>
        <div id="rsOut"></div><div id="rsResult"></div>`;
      const reset = () => { rs.built = null; rs.dry = null; $('rsDry').disabled = true; $('rsSend').disabled = true; $('rsOut').innerHTML = ''; };
      box.querySelectorAll('input[name="rsWording"]').forEach((r) => { r.onchange = () => { $('rsCustom').hidden = wording() !== 'custom'; reset(); }; });
      $('rsSingle').oninput = reset; $('rsFamily').oninput = reset;
      $('rsPreview').onclick = () => resendPreview(rs);
      $('rsDry').onclick = () => resendDry(rs);
      $('rsSend').onclick = () => resendSend(rs);
      if (!t.targets.length) $('rsPreview').disabled = true;
    } catch (err) { box.innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; }
  }
  const wording = () => { const r = document.querySelector('input[name="rsWording"]:checked'); return r ? r.value : 'original'; };
  function resendPreview(rs) {
    const b = RS.buildResend({ targets: rs.t.targets, wording: wording(), templates: { single: $('rsSingle').value, family: $('rsFamily').value },
      school: schoolForSms(), examTitle: rs.title, countParts: (x) => core.countSmsParts(x).parts, clean: core.cleanText });
    // Same rule as the Worker: while the shared sender is used, every SMS must start with the school's name.
    const snd = state.me && state.me.sender;
    if (snd && snd.prefixRequired && Array.isArray(snd.schoolPrefixes) && snd.schoolPrefixes.length) {
      b.messages.forEach((m) => {
        const t = m.text.trim().toLowerCase();
        const okPrefix = snd.schoolPrefixes.some((p) => t.startsWith(p.toLowerCase()) && !/[a-z0-9]/.test(t.charAt(p.length)));
        if (!okPrefix) b.problems.push({ msisdn: m.msisdn, reason: `Ujumbe uanze na jina la shule (${snd.schoolPrefixes[0]})` });
      });
    }
    rs.built = b; rs.dry = null;
    const units = b.messages.reduce((s, m) => s + m.parts, 0);
    $('rsOut').innerHTML = `<div class="alert ${b.problems.length ? 'bad' : 'ok'}">Ujumbe ${fmt(b.messages.length)} • SMS ${fmt(units)}${b.problems.length ? `<br><b>Matatizo ${b.problems.length}:</b> ${b.problems.slice(0, 5).map((p) => `${esc(SomapSms.displayPhone(p.msisdn))}: ${esc(p.reason)}`).join(' • ')}` : ''}</div>
      <div class="tablewrap"><table><thead><tr><th>Namba</th><th>SMS</th><th>Ujumbe</th></tr></thead><tbody>${b.messages.slice(0, 8).map((m) => `<tr><td class="mono small">${esc(SomapSms.displayPhone(m.msisdn))}</td><td>${m.parts}</td><td class="small">${esc(m.text)}</td></tr>`).join('')}</tbody></table></div>
      ${b.messages.length > 8 ? `<div class="muted small">…na ${fmt(b.messages.length - 8)} zaidi.</div>` : ''}`;
    $('rsDry').disabled = Boolean(b.problems.length) || !b.messages.length;
    $('rsSend').disabled = true;
  }
  /** Dry run: no SMS. Checks every link is a stored certificate, the parts, the balance and the sender. */
  async function resendDry(rs) {
    if (!rs.built || rs.built.problems.length) return;
    $('rsDry').disabled = true;
    $('rsOut').insertAdjacentHTML('beforeend', '<div class="muted" id="rsDryWait">Jaribio linaendelea…</div>');
    try {
      await refreshMe();
      const need = new Set(rs.built.messages.flatMap((m) => m.keys));
      const stored = new Set();
      const batches = (await svc.listCerts(state.schoolId)).certs || [];
      for (const b of batches) {
        if (stored.size >= need.size) break;
        ((await svc.listCerts(state.schoolId, b.batch_ref)).certs || []).forEach((c) => { if (need.has(c.key)) stored.add(c.key); });
      }
      const missing = [...need].filter((k) => !stored.has(k)).length;
      const units = rs.built.messages.reduce((s, m) => s + m.parts, 0);
      const bal = balance();
      const ok = !missing && units <= bal && state.me && state.me.canSend && rs.built.messages.length > 0;
      rs.dry = { ok, units, wording: wording() };
      $('rsDryWait').remove();
      $('rsOut').insertAdjacentHTML('beforeend', `<div class="alert ${ok ? 'ok' : 'bad'}"><b>Jaribio (hakuna SMS iliyotumwa):</b><br>
        Ujumbe ${fmt(rs.built.messages.length)} • vyeti (viungo) ${fmt(need.size)}, vimehifadhiwa ${fmt(stored.size)}${missing ? ` — <b>${fmt(missing)} havipo</b>` : ''}<br>
        Gharama: SMS ${fmt(units)} • salio ${fmt(bal)}${units > bal ? ' — <b>salio halitoshi</b>' : ''} • hali: ${esc(state.me && state.me.mode)}${state.me && state.me.canSend ? '' : '<br>Shule haina jina la mtumaji linalotumika.'}</div>`);
      $('rsSend').disabled = !ok;
      $('rsSend').textContent = `Tuma (SMS ${fmt(units)})`;
    } catch (err) {
      const w = $('rsDryWait'); if (w) w.remove();
      $('rsOut').insertAdjacentHTML('beforeend', `<div class="alert bad">Jaribio limeshindwa: ${esc(err.message || err)}</div>`);
      $('rsDry').disabled = false;
    }
  }
  async function resendSend(rs) {
    if (state.busy || !rs.dry || !rs.dry.ok || rs.dry.wording !== wording()) return;
    if (!confirm(`Tuma tena vyeti (${rs.title})?\n\nUjumbe: ${rs.built.messages.length}\nSMS: ${rs.dry.units}\nHali: ${state.me.mode}\n\nViungo ni vilevile vya vyeti vilivyohifadhiwa.`)) return;
    state.busy = true;
    $('rsSend').disabled = true; $('rsDry').disabled = true; $('rsPreview').disabled = true;
    const out = $('rsResult');
    out.innerHTML = '<div class="muted">Inatuma…</div>';
    try {
      const report = await svc.sendAll({
        schoolId: state.schoolId, purpose: 'certificates', name: `Vyeti • ${rs.title} (tena)`.slice(0, 120),
        messages: rs.built.messages.map((m) => ({ phone: m.phone, text: m.text, ref: m.ref })),
        onProgress: (p) => { out.innerHTML = `<div class="muted">SMS ${p.done}/${p.total} • zimetumwa ${p.sent} • zimeshindwa ${p.failed}</div>`; },
      });
      out.innerHTML = `<div class="alert ${report.stoppedBy ? 'bad' : 'ok'}">${report.stoppedBy ? 'Ilisimama: ' + esc(report.stoppedBy.message || report.stoppedBy.code) + '<br>' : ''}SMS: zimetumwa ${report.sent}, zimeshindwa ${report.failed}, zimekataliwa ${report.rejected}, hazikutumwa ${report.notSent}. SMS ${report.unitsUsed}.</div>
        <div class="row"><button class="btn ghost" type="button" id="rsCsv">Pakua CSV</button></div>`;
      $('rsCsv').onclick = () => SomapSms.downloadText(`vyeti-tena-${state.schoolId}-${Date.now()}.csv`, SomapSms.reportCsv(report));
      await loadHistory();
    } catch (err) {
      out.innerHTML = `<div class="alert bad">${esc(err.message || err)}<br><b>Hakuna SMS iliyotumwa.</b></div>`;
      $('rsPreview').disabled = false;
    } finally { state.busy = false; }
  }

  // Shared with the automatic part (vyeti-auto.js).
  const api = { renderPlan, ownerPdf, planMessages, included, refreshMe, balance, roster, perClassFor, loadBrand, ctxFor, read, P, isSocrates, schoolForSms, showTab, esc, fmt, withRetry, examFrom };

  $('login').onclick = () => firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch((e) => fatal('Login imeshindwa: ' + e.message));
  let booted = false;
  firebase.auth().onAuthStateChanged((user) => {
    $('loginBox').hidden = Boolean(user);
    if (user && !booted) { booted = true; boot(); }
  });
})();
