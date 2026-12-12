/*
 * SoMAp Mawasiliano — "Taarifa ya malipo": one SMS per parent phone with the payment status of every child
 * and a link (somapv2i.com/s/?k=) to see details, pay (Lipa sasa) and download receipts.
 * Figures: the snapshots finance.html itself uploads (js/statement_sync.js); "Sasisha" opens finance.html
 * hidden to refresh them. The SMS text is shared/statement_core.js. Writes nothing to Firebase.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const core = window.SomapSmsCore;
  const A = window.SomapAdaCore;
  const ST = window.SomapStatementCore;
  const svc = window.SomapSms.create();
  const TEST_NUMBER = '0686828732';
  const LINK_CHUNK = 200;
  const state = { me: null, schoolId: '', year: 0, december: false, kids: [], families: [], snaps: new Map(), chosen: null, sending: false };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const stat = (l, v, cls) => `<div class="stat ${cls || ''}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`;
  const balance = () => (state.me && state.me.wallet ? Number(state.me.wallet.balance) || 0 : 0);
  function fatal(msg) { $('loading').hidden = true; $('fatal').textContent = msg; $('fatal').hidden = false; }
  const canSend = () => state.me && (state.me.isHq || state.me.role === 'admin');

  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    state.schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (!state.schoolId) { fatal('Chagua shule kwanza.'); return; }
    try { state.me = await svc.me(state.schoolId); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    if (!(state.me.isHq || (state.me.belongs && ['admin', 'accountant', 'head_finance'].includes(state.me.role)))) { fatal('Ukurasa huu ni wa admin / Mkuu wa Fedha.'); return; }
    $('schoolName').textContent = state.me.schoolName || state.schoolId;
    $('testNumber').textContent = TEST_NUMBER;
    showMode();
    try {
      const cal = new Date(Date.now() + 3 * 3600 * 1000).getUTCFullYear();
      const prefix = state.schoolId === 'socrates-school' ? '' : `schools/${state.schoolId}/`;
      const next = await firebase.database().ref(`${prefix}feesStructure/${cal + 1}`).once('value').then((s) => s.exists()).catch(() => false);
      state.year = ST.statementYear(Date.now(), next);
      state.december = state.year > cal;
      $('yearTitle').textContent = state.year;
      await Promise.all([loadKids(), loadSnaps()]);
    } catch (err) { fatal('Imeshindwa kupakia: ' + (err.message || err)); return; }
    $('loading').hidden = true; $('app').hidden = false;
    wire(); recompute();
  }
  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: "Tuma" inatuma SMS HALISI kwa wazazi.' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi zitakazotumwa.`;
    $('banner').hidden = false;
    $('walletPill').innerHTML = `<i class="fas fa-wallet"></i> Salio: ${fmt(balance())} SMS`;
  }
  function phonesOf(text) {
    const out = new Set();
    String(text || '').split(/[,;/|]|\bna\b|\bor\b/i).forEach((part) => { const p = core.normalizeTzPhone(part); if (p.status === 'VALID') out.add(p.msisdn); });
    return [...out];
  }
  async function loadKids() {
    window.currentSchoolId = state.schoolId;
    const dataset = await window.SomapFinance.getYearDataset(state.year);
    const kids = [];
    Object.entries(dataset.students || {}).forEach(([id, st]) => {
      if (!st || st.isGraduated) return;
      const name = `${st.firstName || ''} ${st.middleName || ''} ${st.lastName || ''}`.replace(/\s+/g, ' ').trim();
      kids.push({ studentId: id, name, cls: st.classLevel, adm: st.admissionNumber || id, phones: phonesOf(st.primaryParentContact || st.parentPhone || st.guardianPhone || st.contact) });
    });
    kids.sort((a, b) => a.name.localeCompare(b.name));
    state.kids = kids;
    const fam = new Map();
    kids.forEach((k) => k.phones.forEach((m) => { if (!fam.has(m)) fam.set(m, { msisdn: m, children: [] }); fam.get(m).children.push(k); }));
    state.families = [...fam.values()];
  }
  async function loadSnaps() {
    const r = await svc.statementSnapshots(state.schoolId, state.year);
    state.snaps = new Map((r.items || []).map((x) => [x.studentId, x]));
  }
  const payload = (f, ref) => ({ ref: ref || f.msisdn, children: f.children.map((c) => ({ studentId: c.studentId, adm: c.adm, name: c.name, cls: c.cls })) });
  function smsFor(children, key) {
    const list = children.map((c) => ({ name: A.firstNameOf(c.name), snapshot: (state.snaps.get(c.studentId) || {}).data })).filter((c) => c.snapshot);
    if (!list.length) return null;
    return ST.smsFor({ school: A.SMS_SCHOOL, year: state.year, children: list, link: `somapv2i.com/s/?k=${key}`, now: Date.now(), december: state.december });
  }

  function recompute() {
    const snaps = [...state.snaps.values()];
    const newest = snaps.reduce((m, x) => Math.max(m, x.madeAt || 0), 0);
    const oldest = snaps.reduce((m, x) => Math.min(m, x.madeAt || Infinity), Infinity);
    const missing = state.kids.filter((k) => !state.snaps.has(k.studentId)).length;
    $('snapStats').innerHTML = [stat('Watoto (Finance ' + state.year + ')', fmt(state.kids.length)), stat('Wenye taarifa', fmt(snaps.length), missing ? 'bad' : 'ok'), stat('Hawana taarifa bado', fmt(missing), missing ? 'bad' : '')].join('');
    $('snapNote').textContent = snaps.length ? `Hesabu za ${new Date(oldest).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })} hadi ${new Date(newest).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}. Zinasasishwa kila finance.html inapofunguliwa na kila malipo yanapoidhinishwa.${state.december ? ` Desemba: taarifa inaonyesha deni la ${state.year - 1} na malipo ya kwanza ya ${state.year}.` : ''}` : 'Bado hakuna taarifa: bonyeza "Sasisha taarifa".';
    const k = state.chosen;
    const s = k ? smsFor([k], 'Ab3dE5gH7jK9mN') : null;
    $('smsPreview').textContent = s ? s.text : k ? 'Mtoto huyu hana taarifa bado: sasisha kwanza.' : '—';
    $('smsCheck').innerHTML = s ? (s.parts === 1 ? `<span style="color:var(--ok);font-weight:700">&#10003; SMS 1 (herufi ${s.text.length}/160).</span>` : `<span style="color:var(--bad);font-weight:700">Inazidi SMS 1.</span>`) : '';
    $('previewBtn').disabled = !k || !s || state.sending || !canSend();
    $('testBtn').disabled = !k || !s || s.parts !== 1 || state.sending || !state.me.canSend || balance() < 1 || !canSend();
    renderTestList();
    const fams = state.families.filter((f) => f.children.some((c) => state.snaps.has(c.studentId)));
    const units = fams.length;
    // After the statements: one SMS for every parent payment decided (approved or rejected) and the Head of Finance alerts.
    const follow = Math.round(units * 0.3) + 4 * 14;
    $('sendStats').innerHTML = [stat('Namba (SMS za kwanza)', fmt(units), 'gold'), stat('Makadirio ya SMS za kufuata (wiki 2)', fmt(follow)), stat('Salio', fmt(balance()), balance() >= units + follow ? 'ok' : 'bad')].join('');
    const msgs = [];
    if (missing) msgs.push(['warn', `Watoto ${fmt(missing)} hawana taarifa: sasisha kwanza.`]);
    if (balance() < units) msgs.push(['bad', `Salio halitoshi: SMS ${fmt(units)} zinahitajika, salio ${fmt(balance())}.`]);
    else if (balance() < units + follow) msgs.push(['warn', `Salio linatosha SMS za kwanza, si za kufuata (uthibitisho wa malipo, tahadhari). Ongeza salio.`]);
    if (!canSend()) msgs.push(['warn', 'Kutuma ni kwa admin wa shule pekee.']);
    msgs.push(['warn', 'Kutuma kwa wazazi wote kunasubiri ruhusa ya Mkurugenzi.']);
    $('sendCheck').innerHTML = msgs.map(([c, t]) => `<div class="alert ${c}">${t}</div>`).join('');
    $('sendBtn').disabled = !units || balance() < units || state.sending || !state.me.canSend || !canSend();
  }
  function renderTestList() {
    const q = $('testSearch').value.trim().toLowerCase();
    const list = q.length < 2 ? (state.chosen ? [state.chosen] : []) : state.kids.filter((k) => k.name.toLowerCase().includes(q) || String(k.adm).toLowerCase().includes(q)).slice(0, 30);
    $('testList').innerHTML = list.map((k) => `<div class="fam ${state.chosen === k ? 'on' : ''}" data-id="${esc(k.studentId)}"><span>${esc(k.name)} · ${esc(k.cls)}${state.snaps.has(k.studentId) ? '' : ' <span class="muted">(hana taarifa)</span>'}</span><span class="p">${esc(k.adm)}</span></div>`).join('')
      || `<div class="fam muted">${q.length < 2 ? 'Andika herufi 2 au zaidi.' : 'Hakuna mtoto anayelingana.'}</div>`;
    $('testList').querySelectorAll('[data-id]').forEach((el) => { el.onclick = () => { state.chosen = state.kids.find((k) => k.studentId === el.dataset.id); recompute(); }; });
  }

  async function refresh() {
    $('refreshBtn').disabled = true; $('refreshMsg').textContent = 'finance.html inahesabu watoto wote (dakika 1-2)…';
    const r = await window.SomapFinanceBridge.refresh({ year: state.year, timeoutMs: 240000 });
    $('refreshMsg').textContent = r.ok ? `Imesasishwa: watoto ${fmt(r.saved)}.` : `Imeshindwa: ${r.error || ''}`;
    await loadSnaps().catch(() => {});
    $('refreshBtn').disabled = false; recompute();
  }
  async function preview() {
    const k = state.chosen; if (!k) return;
    try {
      const r = await svc.createStatementLinks(state.schoolId, { year: state.year, preview: true, families: [payload({ msisdn: core.normalizeTzPhone(TEST_NUMBER).msisdn, children: [k] }, TEST_NUMBER)] });
      const url = `../s/?k=${r.keys[0].key}`;
      $('previewFrame').src = url; $('phoneFrame').hidden = false; $('previewOpen').href = url; $('previewOpen').hidden = false;
      $('result').innerHTML = '<div class="alert ok">Hakikisho: ukurasa halisi wa mzazi. Hakuna SMS; malipo hayahifadhiwi. Linaisha baada ya saa 2.</div>';
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; }
  }
  async function testSend() {
    const k = state.chosen; if (!k) return;
    const msisdn = core.normalizeTzPhone(TEST_NUMBER).msisdn;
    if (!window.confirm(`Jaribu kwa namba yangu\n\nSMS ${state.me.mode === 'live' ? 'HALISI' : state.me.mode.toUpperCase()} MOJA kwenda ${TEST_NUMBER} pekee, yenye taarifa ya ${k.name}.\nMalipo utakayotuma kupitia kiungo hiki ni HALISI (yanaenda approvals). Tahadhari za Mkuu wa Fedha zinakuja kwako (JARIBIO).\n\nEndelea?`)) return;
    state.sending = true; recompute();
    try {
      await window.SomapFinanceBridge.refresh({ year: state.year, only: k.studentId, timeoutMs: 120000 });
      await loadSnaps();
      const r = await svc.createStatementLinks(state.schoolId, { year: state.year, families: [payload({ msisdn, children: [k] }, 'test:' + msisdn)] });
      const s = smsFor([k], r.keys[0].key);
      if (!s || s.parts !== 1) throw new Error('SMS haiwezi kutengenezwa (taarifa haipo au inazidi SMS 1).');
      const rep = await svc.sendAll({ schoolId: state.schoolId, purpose: 'fee_reminder', name: `Taarifa ya malipo ${state.year} • Jaribio`, messages: [{ phone: TEST_NUMBER, text: s.text, ref: `taarifa-${state.year}-test` }] });
      $('result').innerHTML = `<div class="alert ${rep.sent ? 'ok' : 'warn'}">Jaribio: zimetumwa ${fmt(rep.sent)} · zimeshindwa ${fmt(rep.failed)}.</div><div class="small muted">Ujumbe: ${esc(s.text)}</div>`;
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; try { state.me = await svc.me(state.schoolId); showMode(); } catch (_) { /* keep */ } recompute(); }
  }
  async function sendAll() {
    const fams = state.families.filter((f) => f.children.some((c) => state.snaps.has(c.studentId)));
    if (!window.confirm(`Taarifa ya malipo ${state.year}\n\nSMS ${fmt(fams.length)} kwa wazazi ${fmt(fams.length)} (salio ${fmt(balance())}).\nTaarifa zitasasishwa kwanza kutoka finance.html.\n\nTuma sasa?`)) return;
    state.sending = true; recompute();
    const progress = (t, f) => { $('progressBox').hidden = false; $('progressText').textContent = t; $('progressBar').style.width = Math.round(f * 100) + '%'; };
    try {
      progress('Inasasisha taarifa kutoka finance.html…', 0.05);
      await window.SomapFinanceBridge.refresh({ year: state.year, timeoutMs: 240000 });
      await loadSnaps();
      const keyOf = new Map();
      for (let i = 0; i < fams.length; i += LINK_CHUNK) {
        const r = await svc.createStatementLinks(state.schoolId, { year: state.year, families: fams.slice(i, i + LINK_CHUNK).map((f) => payload(f)) });
        r.keys.forEach((x) => keyOf.set(x.ref, x.key));
        progress(`Viungo ${fmt(Math.min(fams.length, i + LINK_CHUNK))} / ${fmt(fams.length)}`, 0.2 + 0.2 * Math.min(1, (i + LINK_CHUNK) / fams.length));
      }
      const messages = fams.map((f) => {
        const s = smsFor(f.children, keyOf.get(f.msisdn));
        if (!s || s.parts !== 1) throw new Error('Ujumbe mmoja umezidi SMS 1 au hauna taarifa; hakuna kilichotumwa.');
        return { phone: f.msisdn, text: s.text, ref: `taarifa-${state.year}` };
      });
      const rep = await svc.sendAll({ schoolId: state.schoolId, purpose: 'fee_reminder', name: `Taarifa ya malipo ${state.year} • ${fmt(messages.length)} wazazi`, messages,
        onProgress: (p) => progress(`SMS ${fmt(p.done)} / ${fmt(p.total)}`, 0.4 + 0.6 * (p.done / Math.max(1, p.total))) });
      $('sendResult').innerHTML = `<div class="alert ${rep.sent && !rep.stoppedBy ? 'ok' : 'warn'}">Zimetumwa ${fmt(rep.sent)} · zimeshindwa ${fmt(rep.failed)} · zimekataliwa ${fmt(rep.rejected)} · SMS ${fmt(rep.unitsUsed)}</div>`;
    } catch (err) { $('sendResult').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; recompute(); }
  }
  // ------------------------------------------------------------------ ratiba
  const localInput = (ms) => new Date(ms + 3 * 3600 * 1000).toISOString().slice(0, 16);
  const fromLocal = (v) => Date.parse(v + ':00+03:00');
  const todayAt = (h) => { const n = new Date(Date.now() + 3 * 3600 * 1000); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), h) - 3 * 3600 * 1000; };
  async function loadSched() {
    try {
      const r = await svc.ratibaList(state.schoolId);
      const mine = (r.jobs || []).filter((j) => j.kind === 'statement').slice(0, 6);
      $('stList').innerHTML = mine.length ? mine.map((j) => `• ${esc(j.title)}: ${new Date(j.send_at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })} · <b>${esc(j.status)}</b>${j.hold_reason ? ' (' + esc(j.hold_reason) + ')' : ''}${j.needs_ok ? ' · OK: ' + (j.ok_at ? 'ndiyo' : 'bado') : ''} · SMS ${j.sent_count}/${j.messages_total}`).join('<br>') : 'Hakuna ratiba ya taarifa bado.';
    } catch (_) { /* keep */ }
  }
  async function prepareLinks() {
    const fams = state.families.filter((f) => f.children.length);
    if (!window.confirm(`Andaa viungo vya taarifa kwa familia ${fmt(fams.length)} (mwaka ${state.year}). Hakuna SMS itakayotumwa.`)) return;
    $('linksBtn').disabled = true;
    try {
      for (let i = 0; i < fams.length; i += LINK_CHUNK) await svc.createStatementLinks(state.schoolId, { year: state.year, families: fams.slice(i, i + LINK_CHUNK).map((f) => payload(f)) });
      $('sendResult').innerHTML = `<div class="alert ok">Viungo vya familia ${fmt(fams.length)} viko tayari. Hakuna SMS iliyotumwa.</div>`;
    } catch (err) { $('sendResult').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { $('linksBtn').disabled = false; }
  }
  async function scheduleStatement() {
    const at = fromLocal($('stAt').value); const testBy = $('stTest').value ? fromLocal($('stTest').value) : null;
    const hours = Math.max(1, Math.min(48, Number($('stAge').value) || 2));
    if (!(at > Date.now())) { window.alert('Chagua saa ijayo.'); return; }
    if (!window.confirm(`Panga taarifa ya malipo ${state.year}\nSaa: ${new Date(at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}\nWapokeaji: ${$('stFilter').value === 'overdue' ? 'wanaodaiwa sasa' : 'wote wenye salio'}\nMasharti: OK yako; ${testBy ? 'jaribio la Shabani kabla ya ' + new Date(testBy).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Dar_es_Salaam' }) + '; ' : ''}hesabu zisizozidi saa ${hours}.\n\nKumbuka: "Andaa viungo" kwanza. Endelea?`)) return;
    try {
      await svc.ratibaCreate(state.schoolId, { kind: 'statement', sendAt: at, title: `Taarifa ya malipo ${state.year} (${new Date(at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })})`, year: state.year, filter: $('stFilter').value, maxAgeMs: hours * 3600 * 1000, needsOk: true, cond: testBy ? { testPassedBefore: testBy } : null });
      loadSched();
    } catch (err) { window.alert(err.message || err); }
  }

  function wire() {
    $('stAt').value = localInput(todayAt(17) > Date.now() ? todayAt(17) : todayAt(17) + 86400000);
    $('stTest').value = localInput(todayAt(15) > Date.now() ? todayAt(15) : todayAt(15) + 86400000);
    $('linksBtn').onclick = prepareLinks;
    $('stSched').onclick = scheduleStatement;
    loadSched();
    $('testSearch').oninput = renderTestList;
    $('refreshBtn').onclick = refresh;
    $('previewBtn').onclick = preview;
    $('testBtn').onclick = testSend;
    $('sendBtn').onclick = sendAll;
  }
  boot();
}());
