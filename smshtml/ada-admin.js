/*
 * SoMAp Mawasiliano — "Ada {mwaka}": one short SMS per parent phone with a personal fee-page link.
 * Socrates School admin only. Reads every source through EXPLICIT Firebase paths (never the
 * current-school setting): Socrates root + schools/socrates-school, MAP, MAU, shifted kids,
 * Preform One and graduation lists. Writes nothing to Firebase. Links and SMS go through the
 * SMS Worker (POST /ada/links, then the normal campaign/wallet/ledger machinery, purpose "ada").
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const core = window.SomapSmsCore;
  const A = window.SomapAdaCore;
  const FEES = window.SomapAdaFees;
  const svc = window.SomapSms.create();
  const SOCRATES = 'socrates-school';
  const TEST_NUMBER = '0686828732'; // "Jaribu kwa namba yangu" sends ONLY to this number
  const LINK_CHUNK = 200;
  const PATHS = {
    map: 'schools/mnyore-academy-dampo-map/',
    mau: 'schools/mnyore-academy-uswahilini-mau/',
    socScoped: 'schools/socrates-school/',
    preformOne: 'schools/Socrates School Preform one/',
  };
  const BUILT_IN = { id: 'builtin-ada', name: 'Ada ya mwaka (SoMAp)', body: A.DEFAULT_TEMPLATE };
  const state = { me: null, year: FEES.latestYear(), rows: [], pdfPhones: new Set(), on: new Set(A.GROUP_IDS), families: [], templates: [BUILT_IN], tplId: BUILT_IN.id, chosen: null, sending: false };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const balance = () => (state.me && state.me.wallet ? Number(state.me.wallet.balance) || 0 : 0);
  const db = () => firebase.database();
  async function read(path) { const s = await db().ref(path).once('value'); return s.val() || {}; }
  function fatal(msg) { $('loading').hidden = true; $('fatal').textContent = msg; $('fatal').hidden = false; }

  // ------------------------------------------------------------------ boot
  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    const schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (schoolId !== SOCRATES) { fatal('Ada inatumwa kutoka Socrates School pekee. Chagua Socrates School kwenye SoMAp kwanza.'); return; }
    try { state.me = await svc.me(SOCRATES); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    $('schoolName').textContent = state.me.schoolName || 'Socrates School';
    if (!(state.me.isHq || (state.me.belongs && state.me.role === 'admin'))) { fatal('Ada ni kwa admin wa Socrates School pekee.'); return; }
    showMode();
    fillYears();
    $('testNumber').textContent = TEST_NUMBER;
    try {
      await Promise.all([loadData(), loadTemplates()]);
    } catch (err) { fatal('Imeshindwa kupakia wazazi: ' + (err.message || err)); return; }
    $('loading').hidden = true;
    $('app').hidden = false;
    wire();
    recompute();
  }
  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: "Tuma" inatuma SMS HALISI kwa wazazi.' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi zitakazotumwa.`;
    $('banner').hidden = false;
    $('walletPill').innerHTML = `<i class="fas fa-wallet"></i> Salio: ${fmt(balance())} SMS`;
  }
  async function refreshMe() { try { state.me = await svc.me(SOCRATES); showMode(); } catch (_) { /* keep */ } }
  function fillYears() {
    $('yearSel').innerHTML = FEES.yearList().map((y) => `<option value="${y}" ${y === state.year ? 'selected' : ''}>Ada ${y}</option>`).join('');
    $('yearTitle').textContent = state.year;
    $('expiryText').textContent = A.dateSw(A.expiryMs(state.year));
  }

  // ------------------------------------------------------------------ data (explicit paths only)
  async function schoolData(prefix, extraPrefix, year) {
    const [students, anchor, target] = await Promise.all([read(prefix + 'students'), read(prefix + 'enrollments/2025'), read(prefix + `enrollments/${year}`)]);
    if (!extraPrefix) return { students, anchor, target };
    const [s2, a2, t2] = await Promise.all([read(extraPrefix + 'students'), read(extraPrefix + 'enrollments/2025'), read(extraPrefix + `enrollments/${year}`)]);
    // Socrates: legacy root records win over the scoped copies (root is the protected reference).
    return { students: { ...s2, ...students }, anchor: { ...a2, ...anchor }, target: { ...t2, ...target } };
  }
  async function loadData() {
    const y = state.year;
    const [socrates, map, mau, shifted, pfOld, pfNew, gOld, gNew] = await Promise.all([
      schoolData('', PATHS.socScoped, y),
      schoolData(PATHS.map, '', y),
      schoolData(PATHS.mau, '', y),
      read('shiftedStudents'),
      read(`${PATHS.preformOne}${y - 2}/students`),
      read(`${PATHS.preformOne}${y - 1}/students`),
      read(`graduation/${y - 2}/students`),
      read(`graduation/${y - 1}/students`),
    ]);
    state.rows = A.collectRows({ socrates, map, mau, shifted, pfOld, pfNew, grad: { [y - 2]: gOld, [y - 1]: gNew } }, { feeYear: y, YC: window.SomapYearClass });
    // PDF: phones of children on the CURRENT Socrates roster (the year before the fee year).
    window.currentSchoolId = SOCRATES; // year_roster reads this first: Socrates, explicitly
    const roster = await window.SomapYearRoster.getYearRoster(y - 1);
    state.pdfPhones = new Set(roster.map((r) => core.normalizeTzPhone(r.parentContact)).filter((p) => p.status === 'VALID').map((p) => p.msisdn));
    state.stats = A.groupStats(state.rows);
  }
  async function loadTemplates() {
    try {
      const r = await svc.listTemplates(SOCRATES);
      const mine = (r.templates || []).filter((t) => t.purpose === 'ada').map((t) => ({ id: t.id, name: t.name, body: t.body }));
      state.templates = [...mine, BUILT_IN];
      state.tplId = state.templates[0].id;
    } catch (_) { state.templates = [BUILT_IN]; }
    $('tplSel').innerHTML = state.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  }

  // ------------------------------------------------------------------ compute + render
  function smsFor(key) {
    const t = state.templates.find((x) => x.id === state.tplId) || BUILT_IN;
    return A.fillSms(t.body, { shule: A.SMS_SCHOOL, mwaka: state.year, kiungo: A.linkFor(key) });
  }
  function smsProblem(s) {
    if (s.missing.length) return `Kiolezo kina nafasi isiyojulikana: {${s.missing.join('}, {')}}. Tumia {shule}, {mwaka}, {kiungo}.`;
    if (s.parts !== 1) return `Ujumbe ni SMS ${s.parts}. Ada lazima iwe SMS 1 tu (fupisha kiolezo).`;
    if (!/\{kiungo\}|somapv2i\.com\/ada\//.test(s.text)) return 'Ujumbe hauna kiungo.';
    if (!s.text.startsWith(A.SMS_SCHOOL)) return `Ujumbe lazima uanze na "${A.SMS_SCHOOL}".`;
    return '';
  }
  function recompute() {
    const groups = A.groupsFor(state.year);
    $('groups').innerHTML = groups.map((g) => {
      const s = state.stats[g.id] || { children: 0, phones: 0, noPhone: 0 };
      const on = state.on.has(g.id);
      return `<label class="group ${on ? 'on' : ''}"><input type="checkbox" data-g="${g.id}" ${on ? 'checked' : ''}>
        <span class="t"><b>${esc(g.label)}</b><span>${esc(g.hint)}</span></span>
        <span class="c"><b>${fmt(s.phones)}</b> namba<br>${fmt(s.children)} watoto${s.noPhone ? ` · ${fmt(s.noPhone)} bila namba` : ''}</span></label>`;
    }).join('');
    $('groups').querySelectorAll('input[data-g]').forEach((cb) => {
      cb.onchange = () => { if (cb.checked) state.on.add(cb.dataset.g); else state.on.delete(cb.dataset.g); recompute(); };
    });
    const built = A.buildFamilies(state.rows, { groups: [...state.on], pdfPhones: state.pdfPhones });
    state.families = built.families;
    const fams = state.families;
    const withCard = fams.filter((f) => f.children.length).length;
    $('totals').innerHTML = [
      stat('Namba za kipekee (SMS)', fmt(fams.length), 'gold'),
      stat('Wenye kadi ya darasa ' + state.year, fmt(withCard)),
      stat('Ada ya awali tu (wamemaliza / hawajulikani)', fmt(fams.length - withCard)),
      stat('PDF (wazazi wa Socrates sasa)', fmt(fams.filter((f) => f.pdfAllowed).length), 'ok'),
      stat('Watoto bila namba', fmt(built.noPhone), built.noPhone ? 'bad' : ''),
    ].join('');
    const sample = smsFor('Ab3dE5gH7jK9mN');
    $('smsPreview').textContent = sample.text;
    const problem = smsProblem(sample);
    $('smsCheck').innerHTML = problem
      ? `<span style="color:var(--bad);font-weight:700">${esc(problem)}</span>`
      : `<span style="color:var(--ok);font-weight:700">&#10003; SMS 1 (herufi ${sample.text.length}/160), inaanza na jina la shule.</span>`;
    const units = fams.length; // every message is exactly 1 part (checked above)
    const enough = units <= balance();
    const lim = state.me.limits || {};
    const dayOk = !lim.dailyLimit || (Number(lim.usedToday || 0) + units <= Number(lim.dailyLimit));
    $('dryStats').innerHTML = [
      stat('Ujumbe', fmt(fams.length)),
      stat('SMS zitakazotumika', fmt(units), 'gold'),
      stat('Salio la SMS', fmt(balance()), enough ? 'ok' : 'bad'),
      stat('Leo / kikomo', `${fmt(lim.usedToday || 0)} / ${fmt(lim.dailyLimit || 0)}`, dayOk ? '' : 'bad'),
    ].join('');
    const msgs = [];
    if (problem) msgs.push(['bad', problem]);
    if (!enough) msgs.push(['bad', `Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kitakachotumwa mpaka salio litoshe (hatutumi nusu).`]);
    if (!dayOk) msgs.push(['bad', `Kikomo cha leo ni SMS ${fmt(lim.dailyLimit)}; zimeshatumika ${fmt(lim.usedToday)}.`]);
    if (!state.me.canSend) msgs.push(['warn', 'Shule haina jina la mtumaji linaloruhusiwa kwa sasa; huwezi kutuma.']);
    if (!fams.length) msgs.push(['warn', 'Chagua angalau kundi moja.']);
    if (!msgs.length) msgs.push(['ok', `Tayari: SMS ${fmt(units)} kwa namba ${fmt(fams.length)} (mtumaji ${esc((state.me.sender && state.me.sender.senderId) || '—')}).`]);
    $('sendCheck').innerHTML = msgs.map(([k, t]) => `<div class="alert ${k}">${t}</div>`).join('');
    $('sendBtn').disabled = Boolean(problem) || !enough || !dayOk || !state.me.canSend || !fams.length || state.sending;
    $('testBtn').disabled = Boolean(problem) || !state.me.canSend || balance() < 1 || state.sending;
    renderFamilies();
  }
  const stat = (l, v, cls) => `<div class="stat ${cls || ''}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`;
  const maskPhone = (m) => '0' + m.slice(3, 6) + ' *** ' + m.slice(-3);
  function famLabel(f) {
    const kids = f.children.length ? f.children.map((c) => `${c.name} (${A.classLabel(c.cls)})`).join(', ') : `<span class="muted">Ada ya awali tu${f.finished ? ` · ${f.finished} wamemaliza` : ''}</span>`;
    return kids;
  }
  function renderFamilies() {
    const q = $('famSearch').value.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    const list = state.families.filter((f) => {
      if (!q) return true;
      if (digits.length >= 4 && (f.msisdn.includes(digits) || ('0' + f.msisdn.slice(3)).includes(digits))) return true;
      return f.children.some((c) => c.name.toLowerCase().includes(q));
    }).slice(0, 60);
    $('famList').innerHTML = list.map((f) => `<div class="fam ${state.chosen === f ? 'on' : ''}" data-m="${f.msisdn}">
      <span>${famLabel(f)}${f.pdfAllowed ? '<span class="badge pdf">PDF</span>' : ''}</span><span class="p">${maskPhone(f.msisdn)}</span></div>`).join('')
      || '<div class="fam muted">Hakuna familia inayolingana.</div>';
    $('famList').querySelectorAll('[data-m]').forEach((el) => {
      el.onclick = () => { state.chosen = state.families.find((f) => f.msisdn === el.dataset.m); $('previewBtn').disabled = false; renderFamilies(); };
    });
  }

  // ------------------------------------------------------------------ preview
  async function preview() {
    const f = state.chosen;
    if (!f) return;
    $('previewBtn').disabled = true;
    $('previewMsg').textContent = 'Inaandaa hakikisho…';
    try {
      const r = await svc.createAdaLinks(SOCRATES, { year: state.year, preview: true, families: [A.linkPayload(f)] });
      const url = `../ada/?k=${r.keys[0].key}`;
      $('previewFrame').src = url;
      $('phoneFrame').hidden = false;
      $('previewOpen').href = url; $('previewOpen').hidden = false;
      $('previewMsg').textContent = `Hakikisho (linaisha baada ya saa 2). SMS ya familia hii: ${smsFor(r.keys[0].key).text}`;
    } catch (err) {
      $('previewMsg').textContent = 'Imeshindwa: ' + (err.message || err);
    } finally { $('previewBtn').disabled = false; }
  }

  // ------------------------------------------------------------------ send
  async function createLinks(families, onStep) {
    const keyOf = new Map();
    for (let i = 0; i < families.length; i += LINK_CHUNK) {
      const part = families.slice(i, i + LINK_CHUNK);
      const r = await svc.createAdaLinks(SOCRATES, { year: state.year, families: part.map(A.linkPayload) });
      r.keys.forEach((k) => keyOf.set(k.ref, k.key));
      if (onStep) onStep(Math.min(families.length, i + LINK_CHUNK));
    }
    return keyOf;
  }
  function progress(text, frac) {
    $('progressBox').hidden = false;
    $('progressText').textContent = text;
    $('progressBar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
  }
  function showReport(rep, label) {
    const stop = rep.stoppedBy ? `<div class="alert bad">${esc(rep.stoppedBy.message || rep.stoppedBy.code)}</div>` : '';
    const problems = rep.rows.filter((r) => ['failed', 'rejected', 'not_sent'].includes(r.status));
    $('result').innerHTML = `<div class="alert ${rep.sent && !rep.stoppedBy ? 'ok' : 'warn'}"><b>${esc(label)}</b>: zimetumwa ${fmt(rep.sent)} · zimeshindwa ${fmt(rep.failed)} · zimekataliwa ${fmt(rep.rejected)} · hazikutumwa ${fmt(rep.notSent)} · SMS zilizotumika ${fmt(rep.unitsUsed)} · hali ${esc(rep.mode || '')} · mtumaji ${esc(rep.senderId || '')}</div>${stop}`
      + (problems.length ? `<table><tr><th>Namba</th><th>Hali</th><th>Sababu</th></tr>${problems.slice(0, 50).map((r) => `<tr><td>${esc(window.SomapSms.displayPhone(r.phone))}</td><td>${esc(window.SomapSms.statusLabel(r.status))}</td><td>${esc(window.SomapSms.reasonLabel(r.reason))}</td></tr>`).join('')}</table>` : '');
  }
  async function testSend() {
    const msisdn = core.normalizeTzPhone(TEST_NUMBER).msisdn;
    const fam = state.chosen || state.families.find((f) => f.msisdn === msisdn) || state.families.find((f) => f.children.length) || { msisdn, children: [], pdfAllowed: true };
    const modeText = state.me.mode === 'live' ? 'SMS HALISI' : state.me.mode.toUpperCase();
    if (!window.confirm(`Jaribu kwa namba yangu\n\n${modeText} MOJA kwenda ${TEST_NUMBER} pekee, yenye kiungo halisi cha ${fam.children.length ? fam.children.map((c) => c.name).join(', ') : 'ada ya awali'}.\nSMS 1 itatumika.\n\nEndelea?`)) return;
    state.sending = true; recompute();
    try {
      progress('Inaandaa kiungo…', 0.3);
      const r = await svc.createAdaLinks(SOCRATES, { year: state.year, families: [{ ...A.linkPayload(fam), ref: 'test:' + msisdn }] });
      const s = smsFor(r.keys[0].key);
      progress('Inatuma SMS moja…', 0.7);
      const rep = await svc.sendAll({ schoolId: SOCRATES, purpose: 'ada', name: `Ada ${state.year} • Jaribio (namba yangu)`, messages: [{ phone: TEST_NUMBER, text: s.text, ref: `ada-${state.year}-test` }] });
      progress('Imekamilika.', 1);
      showReport(rep, 'Jaribio');
      $('result').insertAdjacentHTML('beforeend', `<div class="small muted">Ujumbe: ${esc(s.text)}</div>`);
    } catch (err) {
      $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally { state.sending = false; await refreshMe(); recompute(); }
  }
  async function sendAll() {
    const fams = state.families.slice();
    await refreshMe();
    const units = fams.length;
    if (units > balance()) { recompute(); window.alert(`Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kilichotumwa.`); return; }
    const modeText = { dryrun: 'DRY-RUN (hakuna SMS halisi)', sandbox: 'SANDBOX (hakuna SMS halisi)', live: 'SMS HALISI kwa wazazi' }[state.me.mode] || state.me.mode;
    const sample = smsFor('XXXXXXXXXXXXXX').text;
    if (!window.confirm(`Thibitisha: Ada ${state.year}\n\nHali: ${modeText}\nNamba: ${fmt(units)}\nSMS: ${fmt(units)} (salio ${fmt(balance())})\n\nMfano:\n${sample}\n\nTuma sasa?`)) return;
    state.sending = true; recompute();
    $('result').innerHTML = '';
    try {
      progress('Inaandaa viungo…', 0);
      const keyOf = await createLinks(fams, (done) => progress(`Viungo ${fmt(done)} / ${fmt(units)}`, 0.4 * done / units));
      const messages = fams.map((f) => {
        const key = keyOf.get(f.msisdn);
        if (!key) throw new Error('Kiungo kimekosekana kwa namba moja; hakuna kilichotumwa.');
        return { phone: f.msisdn, text: smsFor(key).text, ref: `ada-${state.year}` };
      });
      const bad = messages.find((m) => core.countSmsParts(m.text).parts !== 1);
      if (bad) throw new Error('Ujumbe mmoja umezidi SMS 1; hakuna kilichotumwa.');
      const rep = await svc.sendAll({
        schoolId: SOCRATES, purpose: 'ada', name: `Ada ${state.year} • ${fmt(units)} wazazi`, messages,
        onProgress: (p) => progress(`SMS ${fmt(p.done)} / ${fmt(p.total)}`, 0.4 + 0.6 * (p.done / Math.max(1, p.total))),
      });
      progress('Imekamilika.', 1);
      showReport(rep, `Ada ${state.year}`);
    } catch (err) {
      $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`;
    } finally { state.sending = false; await refreshMe(); recompute(); }
  }

  function wire() {
    $('yearSel').onchange = async () => {
      state.year = Number($('yearSel').value);
      fillYears();
      $('app').hidden = true; $('loading').hidden = false;
      try { await loadData(); } catch (err) { fatal('Imeshindwa kupakia: ' + (err.message || err)); return; }
      $('loading').hidden = true; $('app').hidden = false; recompute();
    };
    $('tplSel').onchange = () => { state.tplId = $('tplSel').value; recompute(); };
    $('famSearch').oninput = renderFamilies;
    $('previewBtn').onclick = preview;
    $('testBtn').onclick = testSend;
    $('sendBtn').onclick = sendAll;
  }

  boot();
}());
