/*
 * SoMAp Mawasiliano — "Mpango wa ada": one SMS per parent phone with a link where the parent chooses how to
 * pay each child's fee (somapv2i.com/mp/?k=). Socrates School admin only.
 * Children = Finance's own roster for the fee year (shared/finance_math.js, the same list finance.html shows),
 * graduated learners left out. This page writes nothing to Firebase: links, choices and SMS go through the
 * SMS Worker (POST /plan/links, then the normal campaign/wallet machinery, purpose "mpango").
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const core = window.SomapSmsCore;
  const A = window.SomapAdaCore;
  const FEES = window.SomapAdaFees;
  const PC = window.SomapPlanChoice;
  const svc = window.SomapSms.create();
  const SOCRATES = 'socrates-school';
  const TEST_NUMBER = '0686828732'; // "Jaribu kwa namba yangu" sends ONLY to this number
  const LINK_CHUNK = 200;
  const STATUS = { none: 'Hajachagua', default: 'Kawaida (imechaguliwa)', early: 'Lipa yote (inasubiri malipo)', pending: 'Inasubiri idhini', approved: 'Imethibitishwa', rejected: 'Imekataliwa' };
  const CHOICE = { inst: 'Mikupuo', monthly: 'Kila mwezi', twice: 'Mara 2', early: 'Lipa yote mapema' };
  const state = { me: null, year: FEES.latestYear(), kids: [], families: [], noPhone: 0, chosen: null, sending: false, admin: null, tab: 'none' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const balance = () => (state.me && state.me.wallet ? Number(state.me.wallet.balance) || 0 : 0);
  const stat = (l, v, cls) => `<div class="stat ${cls || ''}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`;
  function fatal(msg) { $('loading').hidden = true; $('fatal').textContent = msg; $('fatal').hidden = false; }

  async function boot() {
    if (window.SOMAP && SOMAP.adoptSchoolFromUrl) SOMAP.adoptSchoolFromUrl('school');
    const schoolId = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    if (schoolId !== SOCRATES) { fatal('Mpango wa ada ni kwa Socrates School. Chagua Socrates School kwenye SoMAp kwanza.'); return; }
    try { state.me = await svc.me(SOCRATES); } catch (err) { fatal('Imeshindwa kuunganisha na mfumo wa SMS: ' + (err.message || err)); return; }
    $('schoolName').textContent = state.me.schoolName || 'Socrates School';
    const role = String(state.me.role || '');
    if (!(state.me.isHq || (state.me.belongs && ['admin', 'accountant', 'head_finance'].includes(role)))) { fatal('Ukurasa huu ni wa admin / Mkuu wa Fedha wa Socrates School.'); return; }
    showMode();
    $('yearTitle').textContent = state.year; $('finYear').textContent = state.year;
    $('closeText').textContent = PC.closeOf(state.year).text;
    $('testNumber').textContent = TEST_NUMBER;
    try { await Promise.all([loadKids(), loadStatus()]); } catch (err) { fatal('Imeshindwa kupakia: ' + (err.message || err)); return; }
    $('loading').hidden = true; $('app').hidden = false;
    wire(); recompute(); renderStatus();
  }
  function showMode() {
    const m = state.me;
    $('banner').className = 'banner ' + m.mode;
    $('banner').textContent = m.mode === 'live' ? 'LIVE: "Tuma" inatuma SMS HALISI kwa wazazi.' : `${String(m.mode).toUpperCase()}: hakuna SMS halisi zitakazotumwa.`;
    $('banner').hidden = false;
    $('walletPill').innerHTML = `<i class="fas fa-wallet"></i> Salio: ${fmt(balance())} SMS`;
  }
  async function refreshMe() { try { state.me = await svc.me(SOCRATES); showMode(); } catch (_) { /* keep */ } }

  // ------------------------------------------------------------------ Finance roster -> families
  function phonesOf(text) {
    const out = new Set();
    String(text || '').split(/[,;/|]|\bna\b|\bor\b/i).forEach((part) => { const p = core.normalizeTzPhone(part); if (p.status === 'VALID') out.add(p.msisdn); });
    return [...out];
  }
  async function loadKids() {
    window.currentSchoolId = SOCRATES;
    const dataset = await window.SomapFinance.getYearDataset(state.year);
    const kids = [];
    Object.entries(dataset.students || {}).forEach(([id, st]) => {
      if (!st || st.isGraduated) return;
      const cls = A.canonClass(st.classLevel);
      if (!A.CLASS_ORDER.includes(cls)) return;
      const name = `${st.firstName || ''} ${st.middleName || ''} ${st.lastName || ''}`.replace(/\s+/g, ' ').trim();
      kids.push({ studentId: id, name, cls, adm: st.admissionNumber || id, phones: phonesOf(st.primaryParentContact || st.parentPhone || st.guardianPhone || st.contact) });
    });
    kids.sort((a, b) => a.name.localeCompare(b.name));
    // Unpaid balance carried from the year before: the same figure finance.html shows as "Carry Forward"
    // (verified equal for every 2027 child). It travels with the child on the link; a plan never removes it.
    const prev = state.year - 1;
    if (prev >= 2025) {
      const asOf = Date.now();
      await Promise.all(kids.map(async (k) => {
        const amount = Math.round(await window.SomapFinance.getBalanceForYearAdmission(prev, k.adm).catch(() => 0));
        if (amount > 0) k.carry = { amount, fromYear: prev, asOf };
      }));
    }
    state.kids = kids;
    const fam = new Map();
    let noPhone = 0;
    kids.forEach((k) => {
      if (!k.phones.length) { noPhone++; return; }
      k.phones.forEach((m) => { if (!fam.has(m)) fam.set(m, { msisdn: m, children: [] }); fam.get(m).children.push(k); });
    });
    state.families = [...fam.values()];
    state.noPhone = noPhone;
  }
  const payload = (f, ref) => ({ ref: ref || f.msisdn, children: f.children.map((c) => ({ studentId: c.studentId, name: c.name, cls: c.cls, carry: c.carry || null })) });

  // ------------------------------------------------------------------ SMS text
  function namesOf(children) {
    const n = children.map((c) => A.firstNameOf(c.name)).filter(Boolean);
    if (n.length <= 1) return n[0] || 'mtoto wako';
    return n.slice(0, -1).join(', ') + ' na ' + n[n.length - 1];
  }
  function smsFor(children, key) {
    const link = `somapv2i.com/mp/?k=${key}`;
    const variants = [
      `${A.SMS_SCHOOL}: Ndugu mzazi, chagua jinsi utakavyolipa ada ${state.year} ya ${namesOf(children)}: ${link}`,
      `${A.SMS_SCHOOL}: Ndugu mzazi, chagua jinsi utakavyolipa ada ${state.year} ya watoto wako: ${link}`,
    ];
    for (const text of variants) { const c = core.countSmsParts(text); if (c.parts === 1) return { text, parts: 1, length: text.length }; }
    const c = core.countSmsParts(variants[1]);
    return { text: variants[1], parts: c.parts, length: variants[1].length };
  }

  function recompute() {
    const fams = state.families;
    const kidsWithPhone = state.kids.length - state.noPhone;
    $('totals').innerHTML = [
      stat('Watoto (Finance ' + state.year + ')', fmt(state.kids.length)),
      stat('Namba za kipekee (SMS)', fmt(fams.length), 'gold'),
      stat('Watoto wenye namba', fmt(kidsWithPhone), 'ok'),
      stat('Watoto bila namba', fmt(state.noPhone), state.noPhone ? 'bad' : ''),
      stat('Wenye deni la ' + (state.year - 1), fmt(state.kids.filter((k) => k.carry).length), 'bad'),
    ].join('');
    const longest = fams.reduce((best, f) => { const s = smsFor(f.children, 'Ab3dE5gH7jK9mN'); return s.length > best.length ? s : best; }, smsFor([{ name: 'Amina' }], 'Ab3dE5gH7jK9mN'));
    $('smsPreview').textContent = smsFor(state.chosen ? [state.chosen] : [{ name: 'Amina Juma' }], 'Ab3dE5gH7jK9mN').text;
    const tooLong = fams.filter((f) => smsFor(f.children, 'Ab3dE5gH7jK9mN').parts !== 1).length;
    $('smsCheck').innerHTML = tooLong
      ? `<span style="color:var(--bad);font-weight:700">Ujumbe ${fmt(tooLong)} unazidi SMS 1.</span>`
      : `<span style="color:var(--ok);font-weight:700">&#10003; Kila ujumbe ni SMS 1 (mrefu zaidi herufi ${longest.length}/160).</span>`;
    const units = fams.length;
    const enough = units <= balance();
    // SMS that may follow the first one: one confirmation (or rejection) per child whose class has a plan
    // needing approval, plus the Head of Finance alerts (at most 4 a day until choosing closes).
    const now = Date.now();
    const table = FEES.forYear(state.year);
    const needApproval = state.kids.filter((k) => !k.phones.length ? false : (PC.optionsFor(table, k.cls, now) || { options: [] }).options.some((o) => o.id !== 'early' && o.id !== (PC.optionsFor(table, k.cls, now) || {}).defaultId)).length;
    const days = Math.max(0, Math.ceil((PC.closeOf(state.year).ms - now) / 86400000));
    const alerts = Math.min(days, 60) * PC.ALERT.perDay;
    const worst = units + needApproval + alerts;
    const typical = units + Math.round(needApproval * 0.3) + Math.min(alerts, days * 2);
    const lim = state.me.limits || {};
    const dayOk = !lim.dailyLimit || (Number(lim.usedToday || 0) + units <= Number(lim.dailyLimit));
    const open = PC.isOpen(FEES.forYear(state.year), Date.now());
    $('dryStats').innerHTML = [
      stat('Ujumbe', fmt(units)), stat('SMS zitakazotumika', fmt(units), 'gold'),
      stat('Salio la SMS', fmt(balance()), enough ? 'ok' : 'bad'), stat('Leo / kikomo', `${fmt(lim.usedToday || 0)} / ${fmt(lim.dailyLimit || 0)}`, dayOk ? '' : 'bad'),
      stat('SMS za kufuata (hadi)', fmt(needApproval + alerts)), stat('Jumla mbaya zaidi', fmt(worst), worst <= balance() ? 'ok' : 'bad'),
    ].join('');
    $('costNote').innerHTML = `SMS za kwanza: <b>${fmt(units)}</b>. Zinazoweza kufuata: uthibitisho/kukataliwa hadi <b>${fmt(needApproval)}</b> (mtoto mmoja = SMS 1, kama kila mzazi atachagua mpango unaohitaji idhini) na tahadhari za Mkuu wa Fedha hadi <b>${fmt(alerts)}</b> (4 kwa siku, siku ${fmt(days)} mpaka kufunga). Kwa kawaida jumla ni karibu <b>${fmt(typical)}</b>; mbaya zaidi <b>${fmt(worst)}</b>.`;
    const msgs = [];
    if (!open) msgs.push(['bad', `Muda wa kuchagua umekwisha (${PC.closeOf(state.year).text}).`]);
    if (tooLong) msgs.push(['bad', 'Kuna ujumbe unaozidi SMS 1.']);
    if (enough && worst > balance()) msgs.push(['warn', `Salio (${fmt(balance())}) linatosha SMS za kwanza, lakini si SMS zote zinazoweza kufuata (hadi ${fmt(worst)}). Ongeza salio ili uthibitisho wa wazazi usikwame.`]);
    if (!enough) msgs.push(['bad', `Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kitakachotumwa (hatutumi nusu).`]);
    if (!dayOk) msgs.push(['bad', `Kikomo cha leo ni SMS ${fmt(lim.dailyLimit)}; zimeshatumika ${fmt(lim.usedToday)}.`]);
    if (!state.me.canSend) msgs.push(['warn', 'Shule haina jina la mtumaji linaloruhusiwa kwa sasa; huwezi kutuma.']);
    if (state.me.role !== 'admin' && !state.me.isHq) msgs.push(['warn', 'Kutuma ni kwa admin wa Socrates pekee. Mkuu wa Fedha anaona hali ya chaguo tu.']);
    if (!msgs.length) msgs.push(['ok', `Tayari: SMS ${fmt(units)} kwa namba ${fmt(fams.length)} (mtumaji ${esc((state.me.sender && state.me.sender.senderId) || '—')}).`]);
    $('sendCheck').innerHTML = msgs.map(([k, t]) => `<div class="alert ${k}">${t}</div>`).join('');
    const canAdmin = state.me.isHq || state.me.role === 'admin';
    $('sendBtn').disabled = !open || Boolean(tooLong) || !enough || !dayOk || !state.me.canSend || !fams.length || state.sending || !canAdmin;
    $('testBtn').disabled = !open || !state.chosen || !state.me.canSend || balance() < 1 || state.sending || !canAdmin;
    $('previewBtn').disabled = !state.chosen || state.sending || !canAdmin;
    renderTestList();
  }
  function renderTestList() {
    const q = $('testSearch').value.trim().toLowerCase();
    const list = q.length < 2 ? (state.chosen ? [state.chosen] : []) : state.kids.filter((k) => k.name.toLowerCase().includes(q) || String(k.adm).toLowerCase().includes(q)).slice(0, 30);
    $('testList').innerHTML = list.map((k) => `<div class="fam ${state.chosen === k ? 'on' : ''}" data-id="${esc(k.studentId)}"><span>${esc(k.name)} · ${esc(A.classLabel ? A.classLabel(k.cls) : k.cls)}</span><span class="p">${esc(k.adm)}</span></div>`).join('')
      || `<div class="fam muted">${q.length < 2 ? 'Andika herufi 2 au zaidi.' : 'Hakuna mtoto anayelingana.'}</div>`;
    $('testList').querySelectorAll('[data-id]').forEach((el) => { el.onclick = () => { state.chosen = state.kids.find((k) => k.studentId === el.dataset.id); recompute(); }; });
  }

  // ------------------------------------------------------------------ preview / test / send
  function progress(text, frac) { $('progressBox').hidden = false; $('progressText').textContent = text; $('progressBar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; }
  function showReport(rep, label) {
    const stop = rep.stoppedBy ? `<div class="alert bad">${esc(rep.stoppedBy.message || rep.stoppedBy.code)}</div>` : '';
    $('result').innerHTML = `<div class="alert ${rep.sent && !rep.stoppedBy ? 'ok' : 'warn'}"><b>${esc(label)}</b>: zimetumwa ${fmt(rep.sent)} · zimeshindwa ${fmt(rep.failed)} · zimekataliwa ${fmt(rep.rejected)} · hazikutumwa ${fmt(rep.notSent)} · SMS zilizotumika ${fmt(rep.unitsUsed)} · hali ${esc(rep.mode || '')}</div>${stop}`;
  }
  async function preview() {
    const k = state.chosen; if (!k) return;
    try {
      // A preview link stores nothing and sends nothing; the Worker only needs a valid number as its reference.
      const r = await svc.createPlanLinks(SOCRATES, { year: state.year, preview: true, families: [payload({ msisdn: core.normalizeTzPhone(TEST_NUMBER).msisdn, children: [k] }, TEST_NUMBER)] });
      const url = `../mp/?k=${r.keys[0].key}`;
      $('previewFrame').src = url; $('phoneFrame').hidden = false;
      $('previewOpen').href = url; $('previewOpen').hidden = false;
      $('result').innerHTML = `<div class="alert ok">Hakikisho la ${esc(k.name)}: ukurasa halisi wa mzazi. Hakuna SMS iliyotumwa; chaguo halihifadhiwi. Kiungo kinaisha baada ya saa 2.</div>`;
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; }
  }
  async function testSend() {
    const k = state.chosen; if (!k) return;
    const msisdn = core.normalizeTzPhone(TEST_NUMBER).msisdn;
    const modeText = state.me.mode === 'live' ? 'SMS HALISI' : state.me.mode.toUpperCase();
    if (!window.confirm(`Jaribu kwa namba yangu\n\n${modeText} MOJA kwenda ${TEST_NUMBER} pekee, yenye kiungo halisi cha ${k.name} (${k.cls} ${state.year}).\nChaguo utakalofanya ni HALISI kwa mtoto huyu (linaenda kwa idhini).\nSMS 1 itatumika.\n\nEndelea?`)) return;
    state.sending = true; recompute();
    try {
      progress('Inaandaa kiungo…', 0.3);
      const r = await svc.createPlanLinks(SOCRATES, { year: state.year, families: [payload({ msisdn, children: [k] }, 'test:' + msisdn)] });
      const s = smsFor([k], r.keys[0].key);
      progress('Inatuma SMS moja…', 0.7);
      const rep = await svc.sendAll({ schoolId: SOCRATES, purpose: 'mpango', name: `Mpango ${state.year} • Jaribio (namba yangu)`, messages: [{ phone: TEST_NUMBER, text: s.text, ref: `mpango-${state.year}-test` }] });
      progress('Imekamilika.', 1);
      showReport(rep, 'Jaribio');
      $('result').insertAdjacentHTML('beforeend', `<div class="small muted">Ujumbe: ${esc(s.text)}</div>`);
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; await refreshMe(); recompute(); }
  }
  async function sendAll() {
    const fams = state.families.slice();
    await refreshMe();
    const units = fams.length;
    if (units > balance()) { recompute(); window.alert(`Salio halitoshi: unahitaji SMS ${fmt(units)}, salio ni ${fmt(balance())}. Hakuna kilichotumwa.`); return; }
    const modeText = { dryrun: 'DRY-RUN (hakuna SMS halisi)', sandbox: 'SANDBOX (hakuna SMS halisi)', live: 'SMS HALISI kwa wazazi' }[state.me.mode] || state.me.mode;
    if (!window.confirm(`Thibitisha: Mpango wa ada ${state.year}\n\nHali: ${modeText}\nNamba: ${fmt(units)}\nSMS: ${fmt(units)} (salio ${fmt(balance())})\n\nMfano:\n${smsFor([{ name: 'Amina' }], 'XXXXXXXXXXXXXX').text}\n\nTuma sasa?`)) return;
    state.sending = true; recompute(); $('result').innerHTML = '';
    try {
      progress('Inaandaa viungo…', 0);
      const keyOf = new Map();
      for (let i = 0; i < fams.length; i += LINK_CHUNK) {
        const part = fams.slice(i, i + LINK_CHUNK);
        const r = await svc.createPlanLinks(SOCRATES, { year: state.year, families: part.map((f) => payload(f)) });
        r.keys.forEach((k) => keyOf.set(k.ref, k.key));
        progress(`Viungo ${fmt(Math.min(units, i + LINK_CHUNK))} / ${fmt(units)}`, 0.4 * Math.min(units, i + LINK_CHUNK) / units);
      }
      const messages = fams.map((f) => {
        const key = keyOf.get(f.msisdn);
        if (!key) throw new Error('Kiungo kimekosekana kwa namba moja; hakuna kilichotumwa.');
        const s = smsFor(f.children, key);
        if (s.parts !== 1) throw new Error('Ujumbe mmoja umezidi SMS 1; hakuna kilichotumwa.');
        return { phone: f.msisdn, text: s.text, ref: `mpango-${state.year}` };
      });
      const rep = await svc.sendAll({ schoolId: SOCRATES, purpose: 'mpango', name: `Mpango wa ada ${state.year} • ${fmt(units)} wazazi`, messages,
        onProgress: (p) => progress(`SMS ${fmt(p.done)} / ${fmt(p.total)}`, 0.4 + 0.6 * (p.done / Math.max(1, p.total))) });
      progress('Imekamilika.', 1);
      showReport(rep, `Mpango wa ada ${state.year}`);
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; await refreshMe(); recompute(); }
  }

  // Re-save every family's link with today's carry (no SMS): parents see the current debt from earlier years.
  async function refreshCarry() {
    if (!window.confirm('Sasisha madeni ya miaka iliyopita kwenye viungo vyote (hakuna SMS itakayotumwa)?')) return;
    state.sending = true; recompute();
    try {
      await loadKids();
      const fams = state.families;
      for (let i = 0; i < fams.length; i += LINK_CHUNK) {
        await svc.createPlanLinks(SOCRATES, { year: state.year, families: fams.slice(i, i + LINK_CHUNK).map((f) => payload(f)) });
        progress(`Viungo ${fmt(Math.min(fams.length, i + LINK_CHUNK))} / ${fmt(fams.length)}`, Math.min(fams.length, i + LINK_CHUNK) / fams.length);
      }
      $('result').innerHTML = '<div class="alert ok">Madeni yamesasishwa kwenye viungo vyote. Hakuna SMS iliyotumwa.</div>';
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; recompute(); }
  }

  // ------------------------------------------------------------------ status (who has not chosen) + notes
  async function loadStatus() { state.admin = await svc.planAdmin(SOCRATES, state.year); }
  function statusRows() {
    const linked = new Map((state.admin.children || []).map((c) => [c.studentId, c]));
    return state.kids.map((k) => {
      const c = linked.get(k.studentId);
      return { ...k, linked: Boolean(c), status: c ? c.status : 'none', choice: c ? c.choice : null, phone: c ? c.phone : (k.phones[0] ? '0' + k.phones[0].slice(3, 6) + ' *** ' + k.phones[0].slice(-3) : 'hakuna'), opened: c ? c.opened : false };
    });
  }
  function renderStatus() {
    const rows = statusRows();
    const count = (s) => rows.filter((r) => r.status === s).length;
    $('statusStats').innerHTML = [stat('Hawajachagua', fmt(count('none')), 'bad'), stat('Wanasubiri idhini', fmt(count('pending')), 'gold'), stat('Wamethibitishwa', fmt(count('approved')), 'ok'), stat('Kawaida / lipa yote', fmt(count('default') + count('early')))].join('');
    const tabs = [['none', 'Hawajachagua'], ['pending', 'Wanasubiri idhini'], ['approved', 'Wamethibitishwa'], ['default', 'Kawaida'], ['early', 'Lipa yote'], ['all', 'Wote']];
    $('tabs').innerHTML = tabs.map(([id, l]) => `<button type="button" data-t="${id}" class="${state.tab === id ? 'on' : ''}">${esc(l)}</button>`).join('');
    $('tabs').querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => { state.tab = b.dataset.t; renderStatus(); }; });
    const classes = [...new Set(rows.map((r) => r.cls))].sort((a, b) => A.CLASS_ORDER.indexOf(a) - A.CLASS_ORDER.indexOf(b));
    const cur = $('clsFilter').value;
    $('clsFilter').innerHTML = '<option value="">Madarasa yote</option>' + classes.map((c) => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const list = filtered(rows);
    $('statusRows').innerHTML = list.map((r) => `<tr><td>${esc(r.name)}<div class="small muted">${esc(r.adm)}</div></td><td>${esc(r.cls)}</td><td class="small">${esc(r.phone)}${r.linked && !r.opened ? ' <span class="muted">(hajafungua)</span>' : ''}</td><td class="st-${r.status}">${esc(STATUS[r.status] || r.status)}${r.choice ? `<div class="small muted">${esc(CHOICE[r.choice] || r.choice)}</div>` : ''}</td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">Hakuna.</td></tr>';
    const notes = state.admin.notes || [];
    $('notes').innerHTML = notes.length ? notes.map((n) => `<div class="note"><b>${esc(n.name || '')}</b>${n.cls ? ` · ${esc(n.cls)}` : ''} · ${esc(n.phone)} · ${new Date(n.at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}<br>${esc(n.text)}</div>`).join('') : 'Hakuna maoni bado.';
  }
  function filtered(rows) {
    const cls = $('clsFilter').value;
    return rows.filter((r) => (state.tab === 'all' || r.status === state.tab) && (!cls || r.cls === cls));
  }
  function csv() {
    const rows = filtered(statusRows());
    const lines = [['Mtoto', 'Admission', 'Darasa', 'Simu', 'Hali', 'Chaguo']].concat(rows.map((r) => [r.name, r.adm, r.cls, r.phone, STATUS[r.status] || r.status, r.choice ? CHOICE[r.choice] || r.choice : '']));
    const text = lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = `mpango-${state.year}-${state.tab}.csv`; a.click();
  }

  // ------------------------------------------------------------------ ratiba: prepare now, the Worker sends at the time (after OK)
  const localInput = (ms) => { const d = new Date(ms + 3 * 3600 * 1000); return d.toISOString().slice(0, 16); };
  const fromLocal = (v) => Date.parse(v + ':00+03:00');
  function defaultSchedAt() {
    const n = new Date(Date.now() + 3 * 3600 * 1000);
    let t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 10) - 3 * 3600 * 1000;
    if (t < Date.now() + 10 * 60 * 1000) t += 24 * 3600 * 1000;
    return t;
  }
  async function loadSched() {
    try {
      const r = await svc.ratibaList(SOCRATES);
      const mine = (r.jobs || []).filter((j) => j.kind === 'plan_choice').slice(0, 5);
      $('schedList').innerHTML = mine.length ? mine.map((j) => `• ${esc(j.title)}: ${new Date(j.send_at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })} · <b>${esc(j.status)}</b>${j.hold_reason ? ' (' + esc(j.hold_reason) + ')' : ''} · OK: ${j.ok_at ? 'ndiyo' : 'bado'} · SMS ${j.sent_count}/${j.messages_total}`).join('<br>') : 'Hakuna ratiba bado.';
    } catch (_) { /* keep */ }
  }
  async function schedule() {
    const at = fromLocal($('schedAt').value);
    if (!(at > Date.now())) { window.alert('Chagua saa ijayo.'); return; }
    const fams = state.families.slice();
    if (!window.confirm(`Panga: Mpango wa ada ${state.year}\n\nSMS ${fmt(fams.length)} zitaandaliwa sasa (viungo + ujumbe), na Worker itazituma ${new Date(at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}\nTU ukitoa OK kwenye HQ kabla ya saa hiyo.\nHakuna SMS inayotumwa sasa.\n\nEndelea?`)) return;
    state.sending = true; recompute();
    try {
      progress('Inaandaa viungo…', 0.05);
      const keyOf = new Map();
      for (let i = 0; i < fams.length; i += LINK_CHUNK) {
        const r = await svc.createPlanLinks(SOCRATES, { year: state.year, families: fams.slice(i, i + LINK_CHUNK).map((f) => payload(f)) });
        r.keys.forEach((k) => keyOf.set(k.ref, k.key));
        progress(`Viungo ${fmt(Math.min(fams.length, i + LINK_CHUNK))} / ${fmt(fams.length)}`, 0.5 * Math.min(1, (i + LINK_CHUNK) / fams.length));
      }
      const messages = fams.map((f) => { const s = smsFor(f.children, keyOf.get(f.msisdn)); if (s.parts !== 1) throw new Error('Ujumbe mmoja unazidi SMS 1.'); return { phone: f.msisdn, text: s.text, ref: `mpango-${state.year}` }; });
      const job = await svc.ratibaCreate(SOCRATES, { kind: 'plan_choice', sendAt: at, title: `Mpango wa ada ${state.year} (wazazi wote)`, year: state.year, needsOk: true });
      for (let i = 0; i < messages.length; i += 500) {
        await svc.ratibaMessages(SOCRATES, job.id, messages.slice(i, i + 500), i + 500 >= messages.length);
        progress(`Ratiba: ujumbe ${fmt(Math.min(messages.length, i + 500))} / ${fmt(messages.length)}`, 0.5 + 0.5 * Math.min(1, (i + 500) / messages.length));
      }
      $('result').innerHTML = `<div class="alert ok">Imepangwa: SMS ${fmt(messages.length)} saa ${new Date(at).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}. Inasubiri OK yako kwenye HQ (somapv2i.com/somapappv1multischool/hq-sms.html).</div>`;
    } catch (err) { $('result').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; } finally { state.sending = false; recompute(); loadSched(); }
  }

  function wire() {
    $('schedAt').value = localInput(defaultSchedAt());
    $('schedBtn').onclick = schedule;
    loadSched();
    $('testSearch').oninput = renderTestList;
    $('previewBtn').onclick = preview;
    $('testBtn').onclick = testSend;
    $('sendBtn').onclick = sendAll;
    $('clsFilter').onchange = renderStatus;
    $('csvBtn').onclick = csv;
    $('carryBtn').onclick = refreshCarry;
    $('refreshBtn').onclick = async () => { try { await loadStatus(); renderStatus(); } catch (err) { window.alert(err.message || err); } };
  }
  boot();
}());
