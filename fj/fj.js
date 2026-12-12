/*
 * Fomu ya Kujiunga — parent page (somapv2i.com/fj/).
 *   /fj/            shared link: school info + "Anza fomu" (the personal link then comes by SMS)
 *   /fj/?k=KEY      personal link: 6 steps, NMB card, reference, waiting, Pakua PDF
 * Talks only to the SoMAp SMS Worker. No Firebase. Swahili, navy and gold.
 */
(function () {
  'use strict';
  const C = window.SomapFomuCore; const F = window.SomapAdaFees; const A = window.SomapAdaCore;
  const WORKER = 'https://somap-sms.somap.workers.dev';
  const params = new URLSearchParams(location.search);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const W = (isLocal && params.get('w')) || WORKER;
  const KEY = /^[A-Za-z0-9]{14}$/.test(String(params.get('k') || '').trim()) ? String(params.get('k')).trim() : '';
  const CODE = String(params.get('s') || '').replace(/[^A-Za-z]/g, '').slice(0, 6).toUpperCase();
  const REF = String(params.get('ref') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tel = (p) => 'tel:+255' + String(p).replace(/\D/g, '').replace(/^255/, '').replace(/^0/, '');
  const STARTED = Date.now();
  const S = { form: null, open: null, step: 1, data: null, files: {}, previews: {}, timer: null, saving: null, dirty: false };

  // ------------------------------------------------------------------ network (quiet retry once)
  async function api(method, path, body, raw) {
    const opts = { method, cache: 'no-store', headers: {} };
    if (raw) { opts.body = raw.blob; opts.headers['content-type'] = raw.type; } else if (body) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
    for (let i = 0; i < 2; i++) {
      try {
        const r = await fetch(W + path, opts);
        const data = await r.json().catch(() => ({}));
        return { ok: r.ok && data.ok !== false, status: r.status, data };
      } catch (err) {
        if (i === 1 || method !== 'GET') return { ok: false, status: 0, data: { message: 'Mtandao umekatika. Jaribu tena.' } };
        await new Promise((res) => setTimeout(res, 900));
      }
    }
    return { ok: false, status: 0, data: {} };
  }
  function toast(msg, bad) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = 'toast'; }, 3200);
  }

  // ------------------------------------------------------------------ crest (for the page and the PDF)
  let crest = null;
  let crestReady = null;
  function loadCrest() {
    const img = $('crest');
    crestReady = new Promise((resolve) => {
      const done = () => {
        try {
          const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0); crest = { url: c.toDataURL('image/jpeg', 0.92), w: img.naturalWidth, h: img.naturalHeight };
        } catch (_) { crest = null; }
        resolve(crest);
      };
      if (img.complete && img.naturalWidth) done(); else { img.onload = done; img.onerror = () => resolve(null); }
    });
  }

  // ------------------------------------------------------------------ information cards
  function feesBlock(year, cls) {
    const fees = F.forYear(year);
    if (!fees) return `<p class="note">Ada za ${year} zitatangazwa hivi karibuni. Ofisi itakujulisha.</p>`;
    const options = C.CLASS_ORDER.map((c) => `<option value="${esc(c)}"${c === cls ? ' selected' : ''}>${esc(C.classLong(c))}</option>`).join('');
    return `<label class="lbl">Chagua darasa</label><select id="feeCls" class="inp">${options}</select><div id="feeRows">${feeRows(year, cls || 'Class 1')}</div>`;
  }
  function feeRows(year, cls) {
    const fees = F.forYear(year);
    const plan = fees && A.planFor(fees, cls);
    if (!plan) return `<p class="note">Ada za ${year} zitatangazwa.</p>`;
    const rows = C.allowedPlans(cls).map((id) => {
      const a = C.planAmounts(year, cls, id);
      return a ? `<li><span>${esc(C.PLANS[id].sw)}<small>${esc(a.text)}</small></span><b class="num">${C.fmt(a.total)}</b></li>` : '';
    }).join('');
    const rem = C.remedialClass(year, cls) ? `<p class="note">Remedial: TSh ${C.fmt(fees.remedial.perMonth)} kwa mwezi (mikupuo 4: ${fees.remedial.amounts.map(C.fmt).join(' + ')}). ${esc(fees.remedial.note)}</p>` : '';
    return `<ul class="rows">${rows}</ul>${plan.reduced ? `<p class="tag">${esc(fees.reducedNote)}</p>` : ''}${plan.exam ? `<p class="note">${esc(fees.examNote)}</p>` : ''}${rem}`;
  }
  function bankCard(school, big) {
    const b = school.bank;
    return `<div class="bank${big ? ' big' : ''}"><div class="b">${esc(b.bank)}</div><div class="n num" id="acct${big ? 'Big' : ''}">${esc(b.accountNumber)}</div>
      <div class="o">${esc(b.accountName)}</div>
      <button type="button" class="copy" data-copy="${esc(b.accountNumber)}">Nakili namba ya akaunti</button></div>
      <ul class="checks"><li>Ada ya fomu: <b>TSh ${C.fmt(school.fee)}</b>, NMB pekee. Shule haipokei fedha taslimu.</li>
      <li>Andika <b>jina la mtoto</b> kwenye slip ya benki.</li><li>Hifadhi namba ya kumbukumbu (Ref) ya NMB; utaiweka kwenye fomu.</li></ul>`;
  }
  function transportBlock(year) {
    const fees = F.forYear(year);
    if (!fees || !fees.transport) return '<p class="note">Nauli zitatangazwa.</p>';
    return `<p class="note">${esc(fees.transport.note)}</p><ul class="rows">${fees.transport.bands.map((b) => `<li><span><small>${b.stops.map(esc).join(', ')}</small></span><b class="num">${C.fmt(b.amount)}</b></li>`).join('')}</ul>`;
  }
  function infoCards(year, school, cls) {
    const fees = F.forYear(year);
    const cards = [
      ['🏫', 'Kuhusu shule', `<p><b>${esc(school.name)}</b> — shule ya mchepuo wa Kiingereza. ${esc(school.place || '')}.</p><p>Simu: ${(school.phones || []).map((p) => `<a href="${tel(p)}">${esc(p)}</a>`).join(' / ')}</p>`],
      ['👧', 'Wanaopokelewa', '<p>Chekechea (Baby, Middle, Pre-Unit) hadi Darasa la 7.</p><p class="note">Umri tarehe 1 Januari: Chekechea miaka 2–5; Darasa la 1 miaka 5–7.</p>'],
      ['💰', `Ada ${year}`, feesBlock(year, cls)],
      ['🏦', 'Jinsi ya kulipa', bankCard(school, false)],
      ['🚌', 'Usafiri', transportBlock(year)],
      ['📋', 'Utahitaji nini', '<ul class="checks"><li>Picha ya pasipoti ya mtoto (unaweza kupiga kwa simu).</li><li>Tarehe ya kuzaliwa ya mtoto.</li><li>Jina la mwenyekiti wa mtaa au mtendaji.</li><li>Cheti cha daktari, kama mtoto ana tatizo la kiafya.</li><li>Namba ya kumbukumbu ya NMB baada ya kulipa.</li></ul>'],
    ];
    if (fees && fees.included) cards.push(['🎓', 'Kilichomo ndani ya ada', `<ul class="checks">${fees.included.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`]);
    return `<div class="info">${cards.map(([icon, title, body], i) => `<details class="card fold"${i === 2 ? ' open' : ''}><summary><span class="ic">${icon}</span>${esc(title)}</summary><div class="fold-body">${body}</div></details>`).join('')}</div>`;
  }

  // ------------------------------------------------------------------ shared link: landing + start
  function renderLanding(open) {
    const school = open.school; const year = open.year;
    $('heroYear').textContent = `Fomu ya Kujiunga ${year}`;
    $('app').innerHTML = `
      <section class="card lead-card"><h2>Karibu! Jaza fomu ya kujiunga ${year} kwa simu yako.</h2>
        <p>Hatua 6 fupi. Ada ya fomu ni <b>TSh ${C.fmt(school.fee)}</b>, inalipwa NMB tu. Ukimaliza, ofisi inathibitisha malipo na unapakua fomu yenye namba.</p></section>
      ${infoCards(year, school, 'Class 1')}
      <section class="card" id="startCard"><div class="eyebrow">Anza hapa</div><h3>Taarifa za mwanzo</h3>
        <p class="note">Tutakutumia SMS yenye kiungo chako binafsi. Utaendelea kujaza kupitia kiungo hicho.</p>
        <label class="lbl" for="sCls">Darasa atakaloanza mwaka ${year}</label>
        <select id="sCls" class="inp"><option value="">— Chagua darasa —</option>${C.CLASS_ORDER.map((c) => `<option value="${esc(c)}">${esc(C.classLong(c))}</option>`).join('')}</select>
        <div class="two"><div><label class="lbl" for="sFirst">Jina la kwanza la mtoto</label><input id="sFirst" class="inp" autocomplete="off" maxlength="40"></div>
        <div><label class="lbl" for="sLast">Jina la mwisho la mtoto</label><input id="sLast" class="inp" autocomplete="off" maxlength="40"></div></div>
        <label class="lbl" for="sPhone">Simu yako (mzazi)</label><input id="sPhone" class="inp" type="tel" inputmode="tel" placeholder="07xx xxx xxx" maxlength="16">
        <input id="sHp" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
        <div class="bigsel" id="sSummary" hidden></div>
        <button type="button" class="btn gold" id="sGo">Nitumie kiungo kwa SMS</button>
        ${helpLine(open.helper)}</section>`;
    wireInfo(year);
    const sum = () => { const c = $('sCls').value; $('sSummary').hidden = !c; $('sSummary').innerHTML = c ? `<b>${esc(C.classLong(c))}</b> · mwaka <b>${year}</b>` : ''; };
    $('sCls').onchange = sum;
    $('sGo').onclick = async () => {
      const body = { s: CODE || undefined, cls: $('sCls').value, childFirst: $('sFirst').value, childLast: $('sLast').value, phone: $('sPhone').value, hp: $('sHp').value, referral: REF, ms: Date.now() - STARTED };
      if (!body.cls) return toast('Chagua darasa.', true);
      if (!C.cleanName(body.childFirst) || !C.cleanName(body.childLast)) return toast('Andika majina mawili ya mtoto.', true);
      if (!C.phoneOf(body.phone)) return toast('Namba ya simu si sahihi.', true);
      $('sGo').disabled = true; $('sGo').textContent = 'Inatuma…';
      const r = await api('POST', '/fj/start', body);
      $('sGo').disabled = false; $('sGo').textContent = 'Nitumie kiungo kwa SMS';
      if (!r.ok) return toast(r.data.message || 'Imeshindwa. Jaribu tena.', true);
      $('startCard').innerHTML = `<div class="done-ic">📩</div><h3>Tumekutumia SMS</h3><p>Fungua kiungo kilichokuja kwenye simu <b>${esc(body.phone)}</b> kuendelea kujaza fomu.</p><p class="note">SMS isipofika ndani ya dakika 10, wasiliana na ofisi.</p>${helpLine(open.helper)}`;
    };
  }
  function helpLine(h) {
    return h && h.phone ? `<p class="help">Msaada: ${esc(C.titleName(h.name || ''))} <a href="${tel(h.phone)}">${esc(h.phone)}</a></p>` : '';
  }
  function wireInfo(year) {
    const sel = $('feeCls');
    if (sel) sel.onchange = () => { $('feeRows').innerHTML = feeRows(year, sel.value); };
    document.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => copy(b.getAttribute('data-copy'), b); });
  }
  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); } catch (_) {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (e) { /* ignore */ } t.remove();
    }
    const old = btn.textContent; btn.textContent = '✓ Imenakiliwa'; setTimeout(() => { btn.textContent = old; }, 1800);
  }

  // ------------------------------------------------------------------ personal link
  function renderForm() {
    const f = S.form;
    $('heroYear').textContent = `Fomu ya Kujiunga ${f.year}`;
    if (f.status === 'draft') return renderWizard();
    return renderStatus();
  }
  function ribbon(f) {
    return `<div class="ribbon"><div><small>Darasa</small><b>${esc(C.classLong(S.cls || f.cls))}</b></div><div><small>Mwaka</small><b>${f.year}</b></div>${f.formNo ? `<div><small>Namba</small><b>${esc(f.formNo)}</b></div>` : ''}</div>`;
  }

  function renderStatus() {
    const f = S.form; const d = f.data || {}; const c = d.child || {};
    const name = `${c.first || ''} ${c.last || ''}`.trim();
    let banner = '';
    if (f.status === 'submitted') {
      const late = f.submittedAt && Date.now() - f.submittedAt > 72 * 3600 * 1000;
      banner = `<section class="card wait"><div class="done-ic">⏳</div><h3>Inasubiri uthibitisho wa malipo</h3><p>Tunahakikisha namba yako ya NMB (<b>${esc(f.nmbRef)}</b>). Utapata SMS ikithibitishwa — kawaida ndani ya saa 24 za kazi.</p>${late ? `<p class="note">Samahani kwa kuchelewa.</p>` : ''}${helpLine(f.helper)}
        <button type="button" class="btn" disabled>⬇ Pakua fomu (baada ya uthibitisho)</button></section>`;
    } else if (f.status === 'approved' || f.status === 'joined') {
      banner = `<section class="card ok"><div class="done-ic">✅</div><h3>Fomu imethibitishwa</h3><p>Namba ya fomu ya <b>${esc(name)}</b>: <b class="num">${esc(f.formNo)}</b></p>
        <p class="note">Leta fomu hii (au namba yake) siku ya kuripoti. Mtoto ataandikishwa rasmi kuanzia 1 Januari ${f.year}.</p>
        <button type="button" class="btn gold" id="pdfBtn">⬇ Pakua fomu (PDF)</button>
        ${f.head ? `<p class="note">Maoni ya Mwalimu Mkuu: <b>${f.head.decision === 'kubaliwa' ? 'Amekubaliwa' : 'Hajakubaliwa'}</b>${f.head.remark ? ` — ${esc(f.head.remark)}` : ''}</p>` : ''}</section>`;
    }
    $('app').innerHTML = `${ribbon(f)}${banner}${summary(f)}`;
    const b = $('pdfBtn'); if (b) { b.onclick = () => pdf(b); setTimeout(warmPdf, 0); }
  }
  function summary(f) {
    const d = f.data || {}; const c = d.child || {}; const p = d.parent || {}; const ch = d.choices || {}; const h = d.health || {};
    const plan = C.planAmounts(f.year, f.cls, ch.plan);
    const row = (k, v) => `<li><span>${esc(k)}</span><b>${esc(v || '—')}</b></li>`;
    return `<section class="card"><div class="eyebrow">Muhtasari</div><ul class="rows plain">
      ${row('Mtoto', [c.first, c.middle, c.last].filter(Boolean).join(' '))}${row('Jinsia', c.gender === 'M' ? 'Mvulana' : c.gender === 'F' ? 'Msichana' : '')}
      ${row('Tarehe ya kuzaliwa', c.dob)}${row('Afya', h.has === 'yes' ? `Ndiyo — ${h.problem}` : h.has === 'no' ? 'Hana tatizo' : '')}
      ${row('Mzazi', `${[p.first, p.last].filter(Boolean).join(' ')}${p.relation ? ' (' + (C.RELATIONS[p.relation] || '') + ')' : ''}`)}${row('Simu', f.phoneMasked)}
      ${row('Usafiri', ch.transport === 'yes' ? `Ndiyo — ${ch.stop}` : ch.transport === 'no' ? 'Hapana' : '')}
      ${row('Mpango wa ada', ch.plan ? `${C.PLANS[ch.plan].sw}${plan ? ' — TSh ' + C.fmt(plan.total) : ''}` : '')}
      ${f.nmbRef ? row('Ref ya NMB', `${f.nmbRef} · ${f.paidDate}`) : ''}</ul></section>`;
  }

  // ------------------------------------------------------------------ the 6 steps
  function val(id) { const el = $(id); return el ? el.value : ''; }
  function collect() {
    const d = S.data;
    const set = (obj, map) => Object.entries(map).forEach(([k, id]) => { if ($(id)) obj[k] = val(id).trim(); });
    if (S.step === 1 && $('cConfirm')) { d.classConfirmed = $('cConfirm').checked; if ($('cCls')) S.cls = $('cCls').value; }
    if (S.step === 2) set(d.child, { first: 'chFirst', middle: 'chMiddle', last: 'chLast', dob: 'chDob', birthCert: 'chCert', residence: 'chRes', prevSchool: 'chPrev', prevClass: 'chPrevCls' });
    if (S.step === 3) set(d.health, { problem: 'hProblem' });
    if (S.step === 4) { set(d.parent, { first: 'pFirst', middle: 'pMiddle', last: 'pLast', dob: 'pDob', age: 'pAge', residence: 'pRes', chairman: 'pChair', occupation: 'pJob', phone2: 'pPhone2' }); set(d.parent2, { first: 'p2First', last: 'p2Last', phone: 'p2Phone' }); }
    if (S.step === 5) set(d.choices, { stop: 'oStop', notes: 'oNotes' });
    if (S.step === 6) d.pledge = Boolean($('kPledge') && $('kPledge').checked);
  }
  function choice(name, current, options) {
    return `<div class="seg" data-name="${name}">${options.map(([v, label]) => `<button type="button" class="${current === v ? 'on' : ''}" data-v="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
  }
  function input(id, label, value, extra = '') { return `<label class="lbl" for="${id}">${label}</label><input id="${id}" class="inp" value="${esc(value)}" ${extra}>`; }
  function photoBox(kind, label, required) {
    const has = S.form.files[kind === 'child_photo' ? 'child' : kind === 'parent_photo' ? 'parent' : 'medical'];
    const prev = S.previews[kind];
    return `<div class="photo"><div class="ph-img">${prev ? `<img src="${prev}" alt="">` : has ? '<span>✓ Imewekwa</span>' : '<span>📷</span>'}</div>
      <div><b>${label}</b>${required ? ' <i class="req">*</i>' : ''}<p class="note">${kind === 'medical' ? 'Picha au PDF ya cheti.' : 'Uso wote uonekane, mwanga mzuri.'}</p>
      <label class="btn small">${has ? 'Badilisha' : 'Weka'}<input type="file" accept="${kind === 'medical' ? 'image/*,application/pdf' : 'image/*'}" data-kind="${kind}" hidden></label><span class="upmsg" id="up_${kind}"></span></div></div>`;
  }
  function stepHtml() {
    const f = S.form; const d = S.data; const c = d.child; const h = d.health; const p = d.parent; const p2 = d.parent2; const ch = d.choices;
    const cls = S.cls || f.cls;
    if (S.step === 1) {
      return `<h3>Darasa na mwaka</h3><div class="bigsel"><div><small>Darasa</small><b>${esc(C.classLong(cls))}</b></div><div><small>Mwaka</small><b>${f.year}</b></div></div>
        <label class="lbl" for="cCls">Si sahihi? Badilisha darasa (darasa atakaloanza mwaka ${f.year})</label>
        <select id="cCls" class="inp">${C.CLASS_ORDER.map((x) => `<option value="${esc(x)}"${x === cls ? ' selected' : ''}>${esc(C.classLong(x))}</option>`).join('')}</select>
        <label class="tick"><input type="checkbox" id="cConfirm"${d.classConfirmed ? ' checked' : ''}> Nimehakikisha: mtoto ataanza <b>${esc(C.classLong(cls))}</b> mwaka <b>${f.year}</b>.</label>`;
    }
    if (S.step === 2) {
      const age = C.ageOn(c.dob, f.year);
      return `<h3>Taarifa za mtoto</h3>${input('chFirst', 'Jina la kwanza *', c.first, 'maxlength="40" autocomplete="off"')}${input('chMiddle', 'Jina la kati', c.middle, 'maxlength="40" autocomplete="off"')}${input('chLast', 'Jina la mwisho *', c.last, 'maxlength="40" autocomplete="off"')}
        <label class="lbl">Jinsia *</label>${choice('gender', c.gender, [['M', 'Mvulana'], ['F', 'Msichana']])}
        ${input('chDob', 'Tarehe ya kuzaliwa *', c.dob, `type="date" max="${f.year}-01-01" min="${f.year - 18}-01-01"`)}<p class="note" id="ageNote">${age !== null ? `Umri tarehe 1 Januari ${f.year}: miaka ${age}.` : ''}</p>
        ${input('chCert', 'Namba ya cheti cha kuzaliwa', c.birthCert, 'maxlength="40"')}${input('chRes', 'Makazi (mtaa / kata) *', c.residence, 'maxlength="120"')}
        ${input('chPrev', 'Shule aliyosoma awali (kama ipo)', c.prevSchool, 'maxlength="80"')}${input('chPrevCls', 'Darasa alilofikia huko', c.prevClass, 'maxlength="30"')}
        ${photoBox('child_photo', 'Picha ya pasipoti ya mtoto', true)}`;
    }
    if (S.step === 3) {
      return `<h3>Afya</h3><label class="lbl">Mtoto ana tatizo lolote la kiafya au la chakula? *</label>${choice('health', h.has, [['no', 'Hapana'], ['yes', 'Ndiyo']])}
        <div id="hYes"${h.has === 'yes' ? '' : ' hidden'}><label class="lbl" for="hProblem">Taja tatizo *</label><textarea id="hProblem" class="inp" maxlength="300" rows="3">${esc(h.problem)}</textarea>
        ${photoBox('medical', 'Cheti cha daktari', true)}</div><p class="note">Taarifa hizi ni siri; zinaonwa na ofisi ya shule pekee.</p>`;
    }
    if (S.step === 4) {
      return `<h3>Mzazi au mlezi</h3>${input('pFirst', 'Jina la kwanza *', p.first, 'maxlength="40"')}${input('pMiddle', 'Jina la kati', p.middle, 'maxlength="40"')}${input('pLast', 'Jina la mwisho *', p.last, 'maxlength="40"')}
        <label class="lbl">Uhusiano na mtoto *</label>${choice('relation', p.relation, Object.entries(C.RELATIONS))}
        <div class="two"><div>${input('pDob', 'Tarehe ya kuzaliwa', p.dob, 'type="date"')}</div><div>${input('pAge', 'au umri (miaka)', p.age, 'inputmode="numeric" maxlength="3"')}</div></div>
        <label class="lbl">Simu (SMS zinakuja hapa)</label><div class="fixed">${esc(S.form.phoneMasked)}</div>
        ${input('pPhone2', 'Simu nyingine (hiari)', p.phone2, 'type="tel" maxlength="16"')}${input('pJob', 'Kazi', p.occupation, 'maxlength="60"')}
        ${input('pRes', 'Makazi *', p.residence, 'maxlength="120"')}${input('pChair', 'Jina la mwenyekiti wa mtaa au mtendaji *', p.chairman, 'maxlength="80"')}
        ${photoBox('parent_photo', 'Picha ya mzazi (hiari)', false)}
        <details class="mini"><summary>Mzazi / mlezi wa pili (hiari)</summary>${input('p2First', 'Jina la kwanza', p2.first, 'maxlength="40"')}${input('p2Last', 'Jina la mwisho', p2.last, 'maxlength="40"')}
        <label class="lbl">Uhusiano</label>${choice('relation2', p2.relation, Object.entries(C.RELATIONS))}${input('p2Phone', 'Simu', p2.phone, 'type="tel" maxlength="16"')}</details>`;
    }
    if (S.step === 5) {
      const fees = F.forYear(f.year);
      const plans = C.allowedPlans(cls).map((id) => {
        const a = C.planAmounts(f.year, cls, id);
        return `<label class="plan${ch.plan === id ? ' on' : ''}"><input type="radio" name="plan" value="${id}"${ch.plan === id ? ' checked' : ''}><span><b>${esc(C.PLANS[id].sw)}</b><small>${a ? esc(a.text) : ''}</small></span><b class="num">${a ? C.fmt(a.total) : ''}</b></label>`;
      }).join('');
      return `<h3>Chaguo</h3><label class="lbl">Atatumia usafiri wa shule? *</label>${choice('transport', ch.transport, [['no', 'Hapana'], ['yes', 'Ndiyo']])}
        <div id="oYes"${ch.transport === 'yes' ? '' : ' hidden'}>${input('oStop', 'Kituo (mf. Sinoni) *', ch.stop, 'list="stops" maxlength="80" autocomplete="off"')}<datalist id="stops">${fees && fees.transport ? fees.transport.bands.flatMap((b) => b.stops).map((x) => `<option value="${esc(x)}">`).join('') : ''}</datalist><p class="note" id="fare"></p></div>
        <label class="lbl">Mpango wa kulipa ada ${f.year} *</label>${fees ? plans : `<p class="note">Ada za ${f.year} zitatangazwa. Chagua baadaye ofisini.</p>${plans}`}
        ${C.remedialClass(f.year, cls) ? `<p class="note">Darasa hili lina remedial: TSh ${C.fmt(fees.remedial.perMonth)} kwa mwezi, NMB.</p>` : ''}
        ${input('oNotes', 'Maelezo mengine kwa ofisi (hiari)', ch.notes, 'maxlength="300"')}`;
    }
    const school = f.school;
    return `<h3>Malipo na kiapo</h3>${f.returnNote ? `<div class="alert">Namba ya kumbukumbu uliyoweka haikuonekana NMB: <b>${esc(f.returnNote)}</b>. Hakikisha kwenye slip, kisha weka namba sahihi.</div>` : ''}
      <p>Lipa <b>TSh ${C.fmt(school.fee)}</b> kwenye akaunti hii ya NMB, kisha weka namba ya kumbukumbu (Ref) hapa chini.</p>${bankCard(school, true)}
      ${input('kRef', 'Namba ya kumbukumbu (Ref) ya NMB *', '', 'maxlength="40" autocomplete="off" autocapitalize="characters" placeholder="mf. FT26341ABC12"')}
      ${input('kDate', 'Tarehe uliyolipa *', C.isoDay(Date.now()), `type="date" max="${C.isoDay(Date.now())}"`)}
      <div class="pledge"><b>Kiapo cha mzazi</b><p>Ninathibitisha kuwa taarifa nilizojaza ni za kweli. Nitafuata kanuni za shule, nitalipa ada kwa wakati kupitia NMB, na nitashirikiana na shule katika malezi na masomo ya mtoto.</p>
      <label class="tick"><input type="checkbox" id="kPledge"${d.pledge ? ' checked' : ''}> Nimesoma na ninakubali.</label></div>
      <p class="note">Hujalipa bado? Bonyeza <b>Hifadhi rasimu</b>; fomu itakusubiri. Tutakukumbusha kwa SMS (mara 2 tu).</p>`;
  }
  function renderWizard() {
    const f = S.form;
    if (!S.data) {
      S.data = JSON.parse(JSON.stringify(f.data || {}));
      ['child', 'health', 'parent', 'parent2', 'choices'].forEach((k) => { S.data[k] = S.data[k] || {}; });
      S.cls = f.cls;
      if (f.returnNote) S.step = 6;
    }
    const pct = Math.round((S.step / 6) * 100);
    $('app').innerHTML = `${ribbon(f)}
      ${S.step === 1 && !S.started ? `<section class="card lead-card"><h2>Karibu! Fomu ya ${esc(f.data.child.first || '')} ${esc(f.data.child.last || '')}</h2><p>Hatua 6 fupi. Kila ukibonyeza <b>Endelea</b>, tunahifadhi. Unaweza kuacha na kurudi kwa kiungo hiki hiki.</p></section>${infoCards(f.year, f.school, f.cls)}` : ''}
      <section class="card wiz"><div class="prog"><div class="bar"><i style="width:${pct}%"></i></div><small>Hatua ${S.step} kati ya 6 · ${esc(C.STEPS[S.step - 1])}</small></div>
        <div id="stepBody">${stepHtml()}</div><div class="miss" id="miss" hidden></div>
        <div class="nav">${S.step > 1 ? '<button type="button" class="btn ghost" id="back">← Rudi</button>' : '<span></span>'}
          ${S.step < 6 ? '<button type="button" class="btn gold" id="next">Endelea →</button>' : '<button type="button" class="btn gold" id="send">Tuma fomu</button>'}</div>
        <button type="button" class="link" id="draft">💾 Hifadhi rasimu</button><div class="saved" id="saved"></div>${helpLine(f.helper)}</section>`;
    wireInfo(f.year);
    wireStep();
  }
  function wireStep() {
    document.querySelectorAll('.seg').forEach((seg) => {
      seg.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          seg.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on');
          const v = b.getAttribute('data-v'); const name = seg.getAttribute('data-name');
          if (name === 'gender') S.data.child.gender = v;
          if (name === 'health') { S.data.health.has = v; $('hYes').hidden = v !== 'yes'; }
          if (name === 'relation') S.data.parent.relation = v;
          if (name === 'relation2') S.data.parent2.relation = v;
          if (name === 'transport') { S.data.choices.transport = v; $('oYes').hidden = v !== 'yes'; }
          S.dirty = true;
        };
      });
    });
    document.querySelectorAll('input[name="plan"]').forEach((r) => { r.onchange = () => { S.data.choices.plan = r.value; document.querySelectorAll('.plan').forEach((l) => l.classList.toggle('on', l.contains(r) && r.checked)); S.dirty = true; }; });
    document.querySelectorAll('input[type="file"][data-kind]').forEach((inp) => { inp.onchange = () => upload(inp); });
    const dob = $('chDob');
    if (dob) dob.onchange = () => { const age = C.ageOn(dob.value, S.form.year); $('ageNote').textContent = age !== null ? `Umri tarehe 1 Januari ${S.form.year}: miaka ${age}.` : ''; };
    const cls = $('cCls');
    if (cls) cls.onchange = () => { collect(); S.data.classConfirmed = false; renderWizard(); };
    const stop = $('oStop');
    if (stop) stop.oninput = () => { const fees = F.forYear(S.form.year); const band = fees && fees.transport.bands.find((b) => b.stops.some((x) => x.toLowerCase() === stop.value.trim().toLowerCase())); $('fare').textContent = band ? `Nauli: TSh ${C.fmt(band.amount)} kwa mwezi` : ''; };
    document.querySelectorAll('#stepBody input, #stepBody textarea, #stepBody select').forEach((el) => { el.addEventListener('input', () => { S.dirty = true; }); });
    if ($('back')) $('back').onclick = () => go(S.step - 1, false);
    if ($('next')) $('next').onclick = () => go(S.step + 1, true);
    if ($('send')) $('send').onclick = submit;
    $('draft').onclick = async () => { collect(); const ok = await save(true); if (ok) toast('Rasimu imehifadhiwa. Rudi kwa kiungo hiki hiki.'); };
  }
  function missingFor(step, forSubmit) {
    const photos = { child: Boolean(S.form.files.child), parent: Boolean(S.form.files.parent), medical: Boolean(S.form.files.medical) };
    return C.missing({ ...S.data, cls: S.cls || S.form.cls }, photos, { forSubmit }).filter((m) => (step ? m.step === step : true));
  }
  async function go(step, check) {
    collect();
    if (check) {
      const miss = missingFor(S.step, false);
      if (miss.length) { $('miss').hidden = false; $('miss').innerHTML = `Bado: ${miss.map((m) => esc(m.label)).join(' · ')}`; return; }
    }
    S.started = true;
    const ok = await save(false);
    if (!ok && check) return;
    S.step = Math.max(1, Math.min(6, step));
    renderWizard();
    window.scrollTo({ top: Math.max(0, ($('stepBody').getBoundingClientRect().top + window.scrollY) - 120), behavior: 'smooth' });
  }
  async function save(force) {
    if (!S.dirty && !force) return true;
    $('saved').textContent = 'Inahifadhi…';
    const r = await api('POST', '/fj/save', { k: KEY, cls: S.cls, data: S.data });
    if (!r.ok) { $('saved').textContent = ''; toast(r.data.message || 'Haikuhifadhiwa. Angalia mtandao.', true); return false; }
    S.dirty = false; S.form.cls = S.cls || S.form.cls;
    $('saved').textContent = `✓ Imehifadhiwa ${new Date().toLocaleTimeString('sw-TZ', { hour: '2-digit', minute: '2-digit' })}`;
    return true;
  }
  async function submit() {
    collect();
    const miss = missingFor(0, true);
    if (miss.length) { $('miss').hidden = false; $('miss').innerHTML = `Bado: ${miss.map((m) => `<a href="#" data-step="${m.step}">${esc(m.label)}</a>`).join(' · ')}`; $('miss').querySelectorAll('a').forEach((a) => { a.onclick = (e) => { e.preventDefault(); go(Number(a.dataset.step), false); }; }); return; }
    const refErr = C.refProblem(val('kRef'));
    if (refErr) return toast(refErr, true);
    if (!val('kDate')) return toast('Weka tarehe uliyolipa.', true);
    const btn = $('send'); btn.disabled = true; btn.textContent = 'Inatuma…';
    const r = await api('POST', '/fj/submit', { k: KEY, cls: S.cls, nmbRef: val('kRef'), paidDate: val('kDate'), data: S.data });
    btn.disabled = false; btn.textContent = 'Tuma fomu';
    if (!r.ok) { $('miss').hidden = false; $('miss').textContent = r.data.message || 'Haikutumwa. Jaribu tena.'; return; }
    await reload();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ------------------------------------------------------------------ photos: compressed on the phone before upload
  function compress(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file); const img = new Image();
      img.onload = () => {
        const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve({ blob: b, preview: c.toDataURL('image/jpeg', 0.7) }) : reject(new Error('picha'))), 'image/jpeg', quality);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Picha haisomeki')); };
      img.src = url;
    });
  }
  async function upload(inp) {
    const file = inp.files && inp.files[0]; if (!file) return;
    const kind = inp.getAttribute('data-kind'); const msg = $('up_' + kind);
    msg.textContent = 'Inapakia…';
    try {
      let blob; let type; let preview = '';
      if (file.type === 'application/pdf') {
        if (file.size > 1500000) throw new Error('PDF ni kubwa mno (zaidi ya 1.5 MB).');
        blob = file; type = 'application/pdf';
      } else {
        let out = await compress(file, kind === 'medical' ? 1600 : 640, 0.72);
        if (out.blob.size > 380000) out = await compress(file, kind === 'medical' ? 1200 : 480, 0.6);
        blob = out.blob; type = 'image/jpeg'; preview = kind === 'medical' ? '' : out.preview;
      }
      const r = await api('POST', `/fj/file?k=${KEY}&kind=${kind}`, null, { blob, type });
      if (!r.ok) throw new Error(r.data.message || 'Haikupakiwa');
      S.form.files[kind === 'child_photo' ? 'child' : kind === 'parent_photo' ? 'parent' : 'medical'] = true;
      if (preview) S.previews[kind] = preview;
      collect(); renderWizard(); toast('✓ Imewekwa');
    } catch (err) { msg.textContent = ''; toast(err.message || 'Imeshindwa', true); }
  }

  // ------------------------------------------------------------------ PDF
  async function fileUrl(kind) {
    try {
      // index.html already started the photo downloads for an approved form (window.__fjPh)
      const early = window.__fjPh && window.__fjPh[kind.replace('_photo', '')];
      if (early && window.__fjPh) delete window.__fjPh[kind.replace('_photo', '')];
      let b = early ? await early : null;
      if (!b) {
        const r = await fetch(`${W}/fj/file?k=${KEY}&kind=${kind}`, { cache: 'no-store' });
        if (!r.ok) return null;
        b = await r.blob();
      }
      return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(b); });
    } catch (_) { return null; }
  }
  // Speed: once the approved form is on screen, the PDF libraries and photos are fetched and the
  // document is built while the parent reads, so "Pakua fomu" only has to save it.
  let pdfReady = null;
  let hurry = null; // a tap does not wait for an idle moment
  const tapped = new Promise((resolve) => { hurry = resolve; });
  const idle = () => Promise.race([tapped, new Promise((resolve) => (window.requestIdleCallback ? requestIdleCallback(() => resolve(), { timeout: 1500 }) : setTimeout(resolve, 300)))]);
  /** shared/fomu_pdf.js is not part of the first page load (drafts never need it): loaded here for an approved form. */
  function pdfScript() {
    if (window.SomapFomuPdf) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const e = document.createElement('script'); e.src = '../shared/fomu_pdf.js'; e.async = true;
      e.onload = () => resolve(); e.onerror = () => reject(new Error('PDF haikupakiwa'));
      document.head.appendChild(e);
    });
  }
  function warmPdf() {
    if (pdfReady) return pdfReady;
    const form = S.form;
    pdfReady = (async () => {
      const [, child, parent] = await Promise.all([pdfScript().then(() => window.SomapFomuPdf.ensureLibs()), form.files.child ? fileUrl('child_photo') : null, form.files.parent ? fileUrl('parent_photo') : null, crestReady]);
      await idle();
      return window.SomapFomuPdf.build(form, { crest, child, parent, key: KEY });
    })();
    pdfReady.catch(() => { pdfReady = null; });
    return pdfReady;
  }
  async function pdf(btn) {
    const old = btn.textContent; btn.disabled = true; btn.textContent = 'Inaandaa PDF…';
    try {
      hurry();
      const doc = await warmPdf();
      doc.save(window.SomapFomuPdf.fileName(S.form));
      btn.textContent = '✓ Imepakuliwa';
    } catch (err) { toast('PDF imeshindwa. Jaribu tena.', true); btn.textContent = old; }
    setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 2500);
  }

  // ------------------------------------------------------------------ boot
  // The Worker sends the year's fees from Finance; Finance wins, the Ada table is the fallback.
  function useFinance(d) {
    const fin = d && d.finance;
    if (!fin || !window.SomapAdaFinance || !F.setLive) return;
    try { F.setLive(fin.year, window.SomapAdaFinance.adaOverlayFromFinance(F.staticYear(fin.year), fin)); } catch (_) { /* keep the Ada table */ }
  }
  async function reload() {
    const r = await api('GET', `/fj?k=${KEY}`);
    if (!r.ok) return fail(r);
    useFinance(r.data);
    S.form = r.data.form; S.data = null; pdfReady = null; renderForm();
  }
  function fail(r) {
    const gone = r.status === 404;
    $('app').innerHTML = `<section class="card"><div class="done-ic">${gone ? '🔗' : '📶'}</div><h3>${gone ? 'Kiungo hiki hakipatikani' : 'Imeshindwa kufungua'}</h3>
      <p>${esc(r.data.message || (gone ? 'Muda wake umekwisha.' : 'Angalia mtandao kisha jaribu tena.'))}</p>
      ${gone ? '<a class="btn gold" href="./">Anza fomu mpya</a>' : '<button type="button" class="btn gold" onclick="location.reload()">Jaribu tena</button>'}</section>`;
  }
  async function boot() {
    loadCrest();
    window.addEventListener('beforeunload', () => { if (S.dirty && S.form && S.form.status === 'draft') { collect(); try { navigator.sendBeacon && navigator.sendBeacon(`${W}/fj/save`, new Blob([JSON.stringify({ k: KEY, cls: S.cls, data: S.data })], { type: 'text/plain' })); } catch (_) { /* ignore */ } } });
    let got = null;
    if (window.__fjReq) { try { got = await window.__fjReq; } catch (_) { got = null; } }
    if (KEY) {
      if (!got || !got.ok) { const r = await api('GET', `/fj?k=${KEY}`); got = { ok: r.ok, data: r.data, status: r.status }; }
      if (!got.ok || !got.data || !got.data.form) return fail({ status: got.status || (got.data && got.data.code === 'NOT_FOUND' ? 404 : 0), data: got.data || {} });
      useFinance(got.data);
      S.form = got.data.form; renderForm();
    } else {
      if (!got || !got.ok) { const r = await api('GET', `/fj/open${CODE ? `?s=${CODE}` : ''}`); got = { ok: r.ok, data: r.data }; }
      if (!got.ok) return fail({ status: 0, data: got.data || {} });
      useFinance(got.data);
      S.open = got.data; renderLanding(got.data);
    }
  }
  boot();
})();
