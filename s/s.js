/*
 * "Taarifa ya malipo" — parent statement page (somapv2i.com/s/?k=KEY). Talks only to the SoMAp SMS Worker.
 * Every figure is a snapshot finance.html itself produced (js/statement_sync.js); the status (cleared /
 * in plan / overdue) is shared/statement_core.js, the same rule as the SMS.
 */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const KEY = String(params.get('k') || '').trim();
  const local = /^(localhost|127.0.0.1)$/.test(location.hostname);
  const W = (local && params.get('w')) || 'https://somap-sms.somap.workers.dev';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tsh = (n) => 'TSh ' + Math.round(Number(n) || 0).toLocaleString('en-US');
  const CLS = { 'Baby Class': 'Baby Class', 'Middle Class': 'Middle Class', 'Pre Unit Class': 'Pre-Unit', 'Class 1': 'Darasa la 1', 'Class 2': 'Darasa la 2', 'Class 3': 'Darasa la 3', 'Class 4': 'Darasa la 4', 'Class 5': 'Darasa la 5', 'Class 6': 'Darasa la 6', 'Class 7': 'Darasa la 7' };
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const S = { data: null, busy: false };
  const C = () => window.SomapStatementCore;
  const dateSw = (ms) => { const d = new Date(Number(ms) + 3 * 3600 * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const isoSw = (iso) => { const [y, m, d] = String(iso || '').split('-').map(Number); return y ? `${d} ${MONTHS[m - 1]} ${y}` : ''; };

  function toast(text, bad) { const t = $('toast'); t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4500); }
  async function api(method, path, body) {
    const r = await fetch(W + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok && data.ok !== false, status: r.status, data };
  }

  // ------------------------------------------------------------------ views
  function statusHtml(c) {
    const snap = c.snapshot; const st = C().statusOf(snap, Date.now());
    if (st.kind === 'cleared') return `<div class="status cleared"><div class="k">Hongera</div><div class="big">Umemaliza ada ${S.data.year}</div><div class="t">Umelipa ${tsh(snap.paid)}. Asante kwa kulipa kwa wakati.</div></div>`;
    const parts = st.oldDebt > 0 ? `<div class="t" style="margin-bottom:6px"><b>Deni la ${esc(c.snapshot.carry ? c.snapshot.carry.fromYear : '')}: ${tsh(st.oldDebt)}</b>${st.debt > st.oldDebt ? `<br><b>Ada ${esc(c.snapshot.carry ? Number(c.snapshot.carry.fromYear) + 1 : '')} iliyochelewa: ${tsh(st.debt - st.oldDebt)}</b>` : ''}</div>` : '';
    if (st.kind === 'overdue') return `<div class="status overdue"><div class="k">Umepita muda</div><div class="big">Lipa ${tsh(st.debt)} sasa</div>${parts}<div class="t">Deni hili limepita tarehe yake. Mwanao atarudishwa nyumbani mpaka lilipwe.</div></div>`;
    return `<div class="status plan"><div class="k">Uko kwenye mpango</div>${st.next ? `<div class="big">${tsh(st.next.amount)}</div><div class="t">Kinachofuata: kabla ya <b>${esc(dateSw(st.next.dueMs))}</b>.</div>` : '<div class="t">Hakuna malipo yanayodaiwa sasa.</div>'}</div>`;
  }
  function carryHtml(c) {
    const st = C().statusOf(c.snapshot, Date.now());
    const k = c.snapshot.carry;
    if (!k || !(st.carryLeft > 0)) return '';
    // Last year's payments appear only here, each with ITS year's receipt.
    const old = (c.snapshot.carryPayments || []).slice().reverse().map((p) => payRow(c, p, k.fromYear)).join('');
    return `<div class="carry"><div class="carry-top"><span>⚠️ Deni la ${esc(k.fromYear)}</span><b class="money">${tsh(st.carryLeft)}</b></div>
      <div class="carry-txt">Deni la mwaka uliopita linabaki kwa mtoto mpaka lilipwe. Mpango wowote hauliondoi. Malipo yako ya kwanza yanalipa deni hili kwanza.</div>${old ? `<div class="small muted" style="margin-top:8px">Malipo ya ${esc(k.fromYear)}</div>${old}` : ''}</div>`;
  }
  function rowsHtml(c) {
    const now = Date.now();
    return (c.snapshot.items || []).map((it) => {
      const left = Math.max(0, it.amount - it.paid);
      const chip = left <= 0 ? '<span class="chip ok">Imelipwa</span>' : it.paid > 0 ? `<span class="chip ${now > it.dueMs ? 'bad' : 'part'}">Imebaki ${tsh(left)}</span>` : `<span class="chip ${now > it.dueMs ? 'bad' : 'wait'}">${now > it.dueMs ? 'Imepita muda' : 'Bado'}</span>`;
      return `<div class="row"><span>${esc(String(it.label).replace(/^Monthly: /, '').replace(/^Dirisha la malipo: /, ''))}${it.carry ? ' <small class="muted">(+ deni la zamani)</small>' : ''}<br><small class="muted">kabla ya ${esc(dateSw(it.dueMs))}</small></span><span style="text-align:right"><b class="money">${tsh(it.amount)}</b><br>${chip}</span></div>`;
    }).join('');
  }
  // One approved payment. A payment whose own year is not this list's year never offers this year's receipt.
  function payRow(c, p, listYear) {
    const r = c.receipts && c.receipts[p.id];
    const href = r ? `../rc/?k=${encodeURIComponent(r.key)}` : `../rc/?k=${encodeURIComponent(KEY)}&p=${encodeURIComponent(p.id)}`;
    const right = p.year && Number(p.year) !== Number(listYear) ? '<span class="chip wait">Risiti inarekebishwa</span>' : `<a class="btn ghost small" href="${href}">Pakua risiti ${esc(p.year || listYear)}</a>`;
    return `<div class="pay"><span class="l"><b class="money">${tsh(p.amount)}</b><small>${esc(isoSw(p.date))}${p.ref ? ' · ref ' + esc(p.ref) : ''}</small></span>${right}</div>`;
  }
  function paymentsHtml(c) {
    const pays = (c.snapshot.payments || []).slice().reverse();
    const subs = (c.submissions || []).filter((x) => x.status !== 'approved');
    const sub = subs.map((x) => `<div class="pay"><span class="l">${tsh(x.amount)} · ${x.module === 'transport' ? 'Usafiri' : 'Ada'}<small>${esc(isoSw(x.paidDate))} · ref ${esc(x.ref)}${x.status === 'rejected' && x.reason ? ' · ' + esc(x.reason) : ''}</small></span>${x.status === 'rejected' ? '<span class="chip bad">Hayakuidhinishwa</span>' : '<span class="chip wait">Inasubiri idhini</span>'}</div>`).join('');
    const ok = pays.map((p) => payRow(c, p, S.data.year)).join('');
    return sub + ok || '<div class="muted small">Bado hakuna malipo yaliyoidhinishwa mwaka huu.</div>';
  }
  function transportHtml(c) {
    const t = c.snapshot.transport;
    if (!t || !t.uses) return '';
    const unpaid = (t.unpaid || []).map((m) => `${MONTHS[m.month - 1]} ${tsh(m.balance)}`).join(' · ');
    return `<div class="sec">🚌 Usafiri ${esc(t.year)}</div><div class="row"><span>Nauli ya mwezi<br><small class="muted">inalipwa kabla ya tarehe 3 ya kila mwezi</small></span><b class="money">${tsh(t.monthly)}</b></div>
      <div class="row"><span>Deni la usafiri${unpaid ? `<br><small class="muted">${esc(unpaid)}</small>` : ''}</span><b class="money" style="color:${t.debt > 0 ? 'var(--red)' : 'var(--green)'}">${tsh(t.debt)}</b></div>`;
  }
  function childHtml(c) {
    if (!c.snapshot) return `<section class="card"><h3>${esc(c.name)}</h3><p class="lead">Taarifa ya mtoto huyu bado inaandaliwa. Jaribu tena baadaye.</p></section>`;
    const s = c.snapshot;
    return `<section class="card child">
      <div class="child-head"><div class="avatar">${esc((c.name || '?').charAt(0))}</div><div><b>${esc(s.fullName || c.name)}</b><span>${esc(CLS[s.cls] || s.cls || '')} · ${S.data.year}</span></div></div>
      <div class="child-body">
        ${carryHtml(c)}${statusHtml(c)}
        <div class="stats"><div class="stat"><div class="v">${tsh(s.fee)}</div><div class="l">Ada ya mwaka${s.carry ? ' + deni' : ''}</div></div><div class="stat"><div class="v">${tsh(s.paid)}</div><div class="l">Umelipa${s.carry ? " mwaka huu" : ""}</div></div><div class="stat"><div class="v">${tsh(s.balance)}</div><div class="l">Salio</div></div></div>
        <div class="small muted">Mpango: <b>${esc(s.plan || '—')}</b></div>
        <div class="sec">Ratiba ya malipo</div>${rowsHtml(c)}
        ${transportHtml(c)}
        <div class="sec">Malipo na risiti</div>${paymentsHtml(c)}
        <div class="actions"><button class="btn" data-pay="${esc(c.studentId)}">Lipa sasa</button><button class="btn ghost" data-note="${esc(c.studentId)}">Maoni</button></div>
      </div></section>`;
  }
  function render() {
    const d = S.data;
    $('schoolName').textContent = d.school.name || 'Socrates School';
    $('heroTag').textContent = `Taarifa ya malipo ya ada ${d.year}`;
    const made = d.children.map((c) => c.snapshot && c.snapshot.madeAt).filter(Boolean).sort().pop();
    $('app').innerHTML = `<section class="card lift"><div class="eyebrow">Ada ${d.year}</div><h2>Taarifa ya malipo</h2>
      <p class="lead">${d.children.length > 1 ? 'Watoto wako wote wako hapa chini.' : 'Hali ya malipo ya mwanao.'} Kila malipo yaliyoidhinishwa yana risiti yake.</p></section>
      ${d.children.map(childHtml).join('')}
      <footer>${d.preview ? '<b>Hakikisho (preview)</b>: hakuna kinachohifadhiwa.<br>' : ''}${made ? `Hesabu ya ${esc(dateSw(made))}, ${new Date(made).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Dar_es_Salaam' })}.<br>` : ''}${esc(d.school.name)}${d.school.phones && d.school.phones.length ? ' · ' + d.school.phones.map(esc).join(' / ') : ''}</footer>`;
    document.querySelectorAll('[data-pay]').forEach((b) => { b.onclick = () => openPay(b.dataset.pay); });
    document.querySelectorAll('[data-note]').forEach((b) => { b.onclick = () => openNote(b.dataset.note); });
  }

  // ------------------------------------------------------------------ Lipa sasa
  function sheet(html) {
    const bg = document.createElement('div');
    bg.className = 'sheet-bg';
    bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
    bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
    document.body.appendChild(bg);
    bg.querySelector('.x').onclick = () => bg.remove();
    return bg;
  }
  function openPay(studentId) {
    const c = S.data.children.find((x) => x.studentId === studentId);
    const bank = S.data.school.bank || {};
    const t = c.snapshot && c.snapshot.transport;
    const today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
    const thisMonth = new Date(Date.now() + 3 * 3600 * 1000).getUTCMonth() + 1;
    const bg = sheet(`<h3>Lipa sasa · ${esc(c.name)}<button class="x" type="button" aria-label="Funga">×</button></h3>
      <div class="bank"><span class="n">${esc(bank.accountName || 'SOCRATES INVESTMENT LIMITED')}</span><span>${esc(bank.bank || 'NMB PLC')}</span><b class="money">${esc(bank.accountNumber || '42810009574')}</b><span>Andika <strong>jina la mtoto</strong> kwenye fomu ya benki. Shule haipokei fedha taslimu.</span></div>
      <p class="small muted">Lipa NMB kwanza (benki, NMB Wakala au simu), kisha jaza hapa namba ya kumbukumbu (reference) ya risiti yako.</p>
      ${t && t.uses ? `<label class="lbl">Unalipa nini?</label><div class="seg" id="mod"><button type="button" class="on" data-m="fees">Ada</button><button type="button" data-m="transport">Usafiri</button></div>
        <div id="monthBox" hidden><label class="lbl" for="pMonth">Mwezi wa usafiri</label><select id="pMonth">${MONTHS.map((m, i) => `<option value="${i + 1}"${i + 1 === thisMonth ? ' selected' : ''}>${m}</option>`).join('')}</select></div>` : ''}
      <label class="lbl" for="pAmount">Kiasi ulicholipa (TSh)</label><input id="pAmount" inputmode="numeric" autocomplete="off" placeholder="mf. 242000">
      <label class="lbl" for="pDate">Tarehe ya malipo</label><input id="pDate" type="date" max="${today}" value="${today}">
      <label class="lbl" for="pMethod">Njia ya malipo</label><select id="pMethod">${(S.data.methods || []).map((m) => `<option>${esc(m)}</option>`).join('')}</select>
      <label class="lbl" for="pRef">Namba ya kumbukumbu (reference) ya benki</label><input id="pRef" autocomplete="off" autocapitalize="characters" placeholder="mf. 101AGD226012G58E">
      <label class="lbl" for="pBy">Jina la aliyelipa</label><input id="pBy" autocomplete="name">
      <label class="lbl" for="pPhone">Simu ya aliyelipa</label><input id="pPhone" inputmode="tel" autocomplete="tel" placeholder="07XXXXXXXX">
      <label class="lbl" for="pNote">Maelezo (si lazima)</label><input id="pNote" maxlength="300">
      <div class="err" id="pErr" hidden></div>
      <button class="btn" id="pSend" type="button">Tuma kwa uthibitisho</button>`);
    let module = 'fees';
    bg.querySelectorAll('#mod button').forEach((b) => { b.onclick = () => { module = b.dataset.m; bg.querySelectorAll('#mod button').forEach((x) => x.classList.toggle('on', x === b)); bg.querySelector('#monthBox').hidden = module !== 'transport'; }; });
    const send = bg.querySelector('#pSend');
    send.onclick = async () => {
      if (S.busy) return; // one send per click
      const err = bg.querySelector('#pErr'); err.hidden = true;
      const amount = Number(String(bg.querySelector('#pAmount').value).replace(/[^\d]/g, ''));
      if (!(amount > 0)) { err.textContent = 'Andika kiasi ulicholipa.'; err.hidden = false; return; }
      S.busy = true; send.disabled = true; send.textContent = 'Inatuma…';
      try {
        const r = await api('POST', '/s/pay', { k: KEY, studentId, module, amount, paidDate: bg.querySelector('#pDate').value, method: bg.querySelector('#pMethod').value,
          ref: bg.querySelector('#pRef').value, paidBy: bg.querySelector('#pBy').value, payerContact: bg.querySelector('#pPhone').value, note: bg.querySelector('#pNote').value, month: module === 'transport' ? Number(bg.querySelector('#pMonth').value) : undefined });
        if (!r.ok) { err.textContent = (r.data && r.data.message) || 'Imeshindwa. Jaribu tena.'; err.hidden = false; return; }
        S.data = r.data; bg.remove(); render();
        toast('Tumepokea. Mkuu wa Fedha atathibitisha; utapata SMS.');
      } catch (_) { err.textContent = 'Mtandao una shida. Jaribu tena.'; err.hidden = false; } finally { S.busy = false; send.disabled = false; send.textContent = 'Tuma kwa uthibitisho'; }
    };
  }
  function openNote(studentId) {
    const c = S.data.children.find((x) => x.studentId === studentId);
    const bg = sheet(`<h3>Maoni · ${esc(c.name)}<button class="x" type="button" aria-label="Funga">×</button></h3>
      <p class="small muted">Andika jambo lolote kuhusu malipo au deni. Kama ulimpa mtu pesa taslimu, andika: <b>ulimpa nani, lini, na kiasi gani</b>. Mkuu wa Fedha atasoma na kukupigia simu.</p>
      <textarea id="nText" maxlength="600" placeholder="Mf. Nilimpa mwalimu wa darasa 50,000 tarehe 3 Novemba."></textarea>
      <div class="err" id="nErr" hidden></div><button class="btn" id="nSend" type="button">Tuma maoni</button>`);
    const b = bg.querySelector('#nSend');
    b.onclick = async () => {
      if (S.busy) return;
      const text = bg.querySelector('#nText').value.trim();
      const err = bg.querySelector('#nErr');
      if (text.length < 3) { err.textContent = 'Andika maoni yako kwanza.'; err.hidden = false; return; }
      S.busy = true; b.disabled = true;
      try {
        const r = await api('POST', '/s/note', { k: KEY, studentId, text });
        if (!r.ok) { err.textContent = (r.data && r.data.message) || 'Imeshindwa.'; err.hidden = false; return; }
        bg.remove(); toast('Maoni yamepokelewa. Mkuu wa Fedha atakujibu.');
      } catch (_) { err.textContent = 'Mtandao una shida. Jaribu tena.'; err.hidden = false; } finally { S.busy = false; b.disabled = false; }
    };
  }

  function fail(msg) { $('app').innerHTML = `<section class="card lift" style="text-align:center"><div style="font-size:42px">🔗</div><h3>Kiungo hakifunguki</h3><p class="lead">${esc(msg)}</p></section>`; }
  async function boot() {
    if (!/^[A-Za-z0-9]{14}$/.test(KEY)) { fail('Fungua kiungo kilichotumwa kwa SMS.'); return; }
    let got = null;
    if (window.__sReq) { try { got = await window.__sReq; } catch (_) { got = null; } }
    if (!got || (!got.ok && got.status !== 404)) { try { got = await api('GET', `/s?k=${encodeURIComponent(KEY)}`); } catch (_) { got = null; } }
    if (!got) { fail('Mtandao una shida. Jaribu tena baadaye.'); return; }
    if (!got.ok) { fail((got.data && got.data.message) || 'Kiungo hiki hakipatikani au muda wake umekwisha.'); return; }
    S.data = got.data;
    render();
    // From a receipt or SMS: open the Maoni sheet straight away (somapv2i.com/s/?k=…#maoni).
    if (location.hash === '#maoni' && !S.data.preview && S.data.children && S.data.children.length) {
      const want = new URLSearchParams(location.search).get('m');
      const c = S.data.children.find((x) => x.studentId === want) || S.data.children[0];
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { /* old browser */ }
      openNote(c.studentId);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
