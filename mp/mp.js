/*
 * "Chagua jinsi ya kulipa ada" — parent page (somapv2i.com/mp/?k=KEY).
 * Talks only to the SoMAp SMS Worker. The plans, totals and dates come from the Worker (Finance figures,
 * Ada table as fallback). The parent can only pick one of the plans offered; amounts and dates are fixed.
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
  const S = { data: null, picked: {}, busy: false };
  const MON = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];
  // "10 Jan" in the fee year; the year is shown only when it differs (e.g. "15 Des 2026").
  function shortDate(due) { const [y, m, d] = String(due.iso).split('-').map(Number); return `${d} ${MON[m - 1]}${y !== Number(S.data.year) ? ' ' + y : ''}`; }

  function toast(text, bad) {
    const t = $('toast');
    t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 4200);
  }
  async function api(method, path, body) {
    const r = await fetch(W + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok && data.ok !== false, status: r.status, data };
  }

  // ------------------------------------------------------------------ views
  function statusBox(c) {
    const ch = c.choice;
    const opt = ch && c.options.find((o) => o.id === ch.choice);
    const name = opt ? opt.title : ch ? ch.choice : '';
    if (!ch) return S.data.open ? '' : `<div class="status bad">⏱ Muda wa kuchagua umekwisha. ${esc(c.name)} yuko kwenye mpango wa kawaida wa darasa.</div>`;
    if (ch.status === 'approved') return `<div class="status ok">✅ <span><b>Umethibitishwa:</b> ${esc(name)}. Kwa mabadiliko yoyote, andika maoni hapa chini.</span></div>`;
    if (ch.status === 'pending') return `<div class="status wait">⏳ <span><b>Tumepokea:</b> ${esc(name)}. Mkuu wa Fedha atathibitisha; utapata SMS. Unaweza kubadilisha mpaka athibitishe.</span></div>`;
    if (ch.status === 'early') return `<div class="status wait">💳 <span><b>Tumepokea: lipa yote mapema.</b> Lipa kiasi chote kabla ya ${esc(S.data.earlyText)}. Pesa zisipofika kwa ukamilifu kufikia tarehe hiyo, mtoto anabaki kwenye mpango wa kawaida.</span></div>`;
    if (ch.status === 'rejected') return `<div class="status bad">❌ <span>Mkuu wa Fedha hajakubali ${esc(name)}. Chagua tena, au andika maoni.</span></div>`;
    return `<div class="status ok">✅ <span><b>Tumepokea:</b> ${esc(name)} (mpango wa kawaida wa darasa). Hakuna haja ya kusubiri idhini.</span></div>`;
  }
  // Debt carried from earlier years (the "Carry Forward" finance.html shows). Choosing a plan never removes it:
  // it is owed now, before the end of that year, on top of the plan.
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  function dateSw(ms) { const d = new Date(Number(ms) + 3 * 3600 * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }
  function carryHtml(c) {
    const k = c.carry;
    if (!k || !(k.amount > 0)) return '';
    return `<div class="carry"><div class="carry-top"><span>⚠️ Deni la ${esc(k.fromYear)}</span><b class="money">${tsh(k.amount)}</b></div>
      <div class="carry-txt">Bado linadaiwa. Lipa sasa, kabla ya 31 Desemba ${esc(k.fromYear)}. Mpango wowote utakaochagua <b>haufuti deni hili</b>: linabaki kwa mtoto mpaka lilipwe.${k.asOf ? ` <span class="muted">(Hesabu ya ${esc(dateSw(k.asOf))}.)</span>` : ''}</div></div>`;
  }
  function optionHtml(c, o) {
    const ch = c.choice;
    const locked = !S.data.open || (ch && ch.status === 'approved');
    const current = S.picked[c.studentId] || (ch ? ch.choice : c.defaultId);
    const on = current === o.id;
    const rows = o.rows.map((r) => `<div class="row"><span>${esc(r.label)} · kabla ya ${esc(shortDate(r.due))}</span><b class="money">${tsh(r.amount)}</b></div>`).join('');
    const badge = o.id === c.defaultId ? '<span class="badge">Kawaida</span>' : o.id === 'early' ? '<span class="badge gold">Punguzo</span>' : '<span class="badge gold">Inahitaji idhini</span>';
    const hint = o.id === 'early' ? `<div class="hint">Lipa kiasi chote kabla ya ${esc(S.data.earlyText)}. Ukikosa, mtoto anabaki kwenye mpango wa kawaida.</div>`
      : o.id !== c.defaultId ? '<div class="hint">Ukikosa malipo yoyote kwa tarehe yake, mtoto anarudi kwenye mpango wa kawaida wa darasa.</div>' : '';
    return `<div class="opt ${on ? 'on' : ''} ${locked ? 'locked' : ''}" role="radio" aria-checked="${on}" tabindex="${locked ? -1 : 0}" data-s="${esc(c.studentId)}" data-o="${esc(o.id)}">
      <div class="opt-top"><span class="radio"></span><span class="opt-title">${esc(o.title)}</span>${badge}</div>
      <div class="total"><span class="money">${tsh(o.total)}</span> kwa mwaka · malipo ${o.rows.length}${c.carry && c.carry.amount > 0 ? `<br><span class="withdebt">+ deni la ${esc(c.carry.fromYear)} ${tsh(c.carry.amount)} = <b>${tsh(o.total + c.carry.amount)}</b></span>` : ''}</div>
      <div class="rows">${rows}</div>${hint}</div>`;
  }
  function childHtml(c) {
    const ch = c.choice;
    const locked = !S.data.open || (ch && ch.status === 'approved');
    const current = S.picked[c.studentId] || (ch ? ch.choice : '');
    const same = ch && current === ch.choice && ch.status !== 'rejected';
    return `<section class="card child">
      <div class="child-head"><div class="avatar">${esc((c.name || '?').charAt(0))}</div><div><b>${esc(c.name)}</b><span>${esc(CLS[c.cls] || c.cls)} · ${S.data.year}</span></div></div>
      <div class="child-body">${carryHtml(c)}${statusBox(c)}
        ${c.options.map((o) => optionHtml(c, o)).join('')}
        ${locked ? '' : `<button class="btn" data-save="${esc(c.studentId)}" ${!current || same || S.busy ? 'disabled' : ''}>${ch && ch.status !== 'rejected' ? 'Badilisha chaguo' : 'Chagua mpango huu'}</button>`}
      </div></section>`;
  }
  function render() {
    const d = S.data;
    $('schoolName').textContent = (d.school && d.school.name) || 'Socrates School';
    $('heroTag').textContent = `Chagua jinsi ya kulipa ada ${d.year}`;
    const bank = d.school && d.school.bank;
    const multi = d.children.length > 1;
    $('app').innerHTML = `
      <section class="card lift">
        <div class="eyebrow">Ada ${d.year}</div>
        <h2>Chagua jinsi utakavyolipa</h2>
        <p class="lead">${multi ? 'Chagua mpango kwa kila mtoto.' : 'Chagua mpango wa mtoto wako.'} Usipochagua, mtoto anabaki kwenye <b>mpango wa kawaida wa darasa</b>. Mwisho wa kuchagua: <b>${esc(d.closeText)}</b>.</p>
      </section>
      <section class="card">
        <h3>Kanuni (soma kabla ya kuchagua)</h3>
        <ol class="rules">
          <li>Ada ya mwaka na tarehe za malipo ni zile za shule. Huwezi kuandika kiasi au tarehe zako.</li>
          <li>Mpango wa <b>kawaida</b> wa darasa hauhitaji idhini.</li>
          <li>Mpango mwingine (kila mwezi au mara 2) unathibitishwa na Mkuu wa Fedha. Utapata SMS ukithibitishwa.</li>
          <li class="strict">Ukikosa malipo ya mpango wako kwa tarehe yake, mtoto anarudi mara moja kwenye mpango wa kawaida wa darasa, na deni linahesabiwa hivyo. Hakuna msamaha.</li>
          <li><b>Lipa yote mapema</b>: lipa kiasi chote kabla ya ${esc(d.earlyText)}. Pesa zisipofika kwa ukamilifu kufikia tarehe hiyo, mtoto anabaki kwenye mpango wa kawaida.</li>
          <li>Ombi maalum (tarehe nyingine, makubaliano mengine): andika maoni chini. Halibadilishi mpango; Mkuu wa Fedha atakujibu.</li>
        </ol>
      </section>
      ${d.children.map(childHtml).join('')}
      <section class="card">
        <h3>Maoni / ombi maalum</h3>
        <p class="lead">Kwa jambo lolote nje ya kanuni hizi. Mkuu wa Fedha atasoma na kukupigia simu.</p>
        ${multi ? `<label class="lbl" for="noteChild">Kuhusu</label><select id="noteChild"><option value="">Watoto wote</option>${d.children.map((c) => `<option value="${esc(c.studentId)}">${esc(c.name)}</option>`).join('')}</select>` : ''}
        <label class="lbl" for="noteText">Andika hapa</label>
        <textarea id="noteText" maxlength="600" placeholder="Mfano: Naomba kulipa tarehe 20 badala ya 10 kwa sababu ya mshahara."></textarea>
        <button class="btn ghost" id="noteBtn">Tuma maoni</button>
      </section>
      ${bank ? `<section class="card"><h3>Malipo ni NMB tu</h3><div class="bank"><span>${esc(bank.bank || 'NMB')} · ${esc(bank.accountName || '')}</span><b class="money">${esc(bank.accountNumber || '')}</b><span>Andika jina la mtoto kwenye fomu ya benki. Shule haipokei fedha taslimu.</span></div></section>` : ''}
      <footer>${d.preview ? '<b>Hakikisho (preview)</b> — hakuna kinachohifadhiwa.<br>' : ''}${esc((d.school && d.school.name) || '')}${d.school && d.school.phones && d.school.phones.length ? ' · ' + d.school.phones.map(esc).join(' / ') : ''}</footer>`;
    wire();
  }
  function wire() {
    document.querySelectorAll('.opt:not(.locked)').forEach((el) => {
      const pick = () => { S.picked[el.dataset.s] = el.dataset.o; render(); };
      el.onclick = pick;
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
    document.querySelectorAll('[data-save]').forEach((b) => { b.onclick = () => save(b.dataset.save); });
    const nb = $('noteBtn'); if (nb) nb.onclick = sendNote;
  }

  // ------------------------------------------------------------------ actions
  async function save(studentId) {
    const choice = S.picked[studentId];
    const c = S.data.children.find((x) => x.studentId === studentId);
    const opt = c && c.options.find((o) => o.id === choice);
    if (!opt || S.busy) return;
    if (opt.id !== c.defaultId && opt.id !== 'early' && !window.confirm(`${c.name}: ${opt.title}, ${tsh(opt.total)} kwa mwaka.\n\nUkikosa malipo yoyote kwa tarehe yake, mtoto anarudi kwenye mpango wa kawaida wa darasa.\n\nThibitisha?`)) return;
    S.busy = true; render();
    try {
      const r = await api('POST', '/plan/choose', { k: KEY, studentId, choice });
      if (!r.ok) { toast(r.data.message || 'Imeshindwa. Jaribu tena.', true); return; }
      S.data = r.data; delete S.picked[studentId];
      toast(opt.id === c.defaultId ? 'Tumepokea. Mpango wa kawaida, hakuna idhini inayohitajika.' : opt.id === 'early' ? `Tumepokea. Lipa kiasi chote kabla ya ${S.data.earlyText}.` : 'Tumepokea. Mkuu wa Fedha atathibitisha.');
    } catch (_) { toast('Mtandao una shida. Jaribu tena.', true); } finally { S.busy = false; render(); }
  }
  async function sendNote() {
    const text = $('noteText').value.trim();
    if (text.length < 3) { toast('Andika maoni yako kwanza.', true); return; }
    $('noteBtn').disabled = true;
    try {
      const r = await api('POST', '/plan/note', { k: KEY, studentId: $('noteChild') ? $('noteChild').value : (S.data.children[0] || {}).studentId, text });
      if (!r.ok) { toast(r.data.message || 'Imeshindwa. Jaribu tena.', true); return; }
      $('noteText').value = '';
      toast('Maoni yamepokelewa. Mkuu wa Fedha atakujibu.');
    } catch (_) { toast('Mtandao una shida. Jaribu tena.', true); } finally { const b = $('noteBtn'); if (b) b.disabled = false; }
  }

  function fail(msg) {
    $('app').innerHTML = `<section class="card lift" style="text-align:center"><div style="font-size:42px">🔗</div><h3>Kiungo hakifunguki</h3><p class="lead">${esc(msg)}</p></section>`;
  }
  async function boot() {
    if (!/^[A-Za-z0-9]{14}$/.test(KEY)) { fail('Fungua kiungo kilichotumwa kwa SMS.'); return; }
    let got = null;
    if (window.__mpReq) { try { got = await window.__mpReq; } catch (_) { got = null; } }
    if (!got || (!got.ok && got.status !== 404)) { try { got = await api('GET', `/plan?k=${encodeURIComponent(KEY)}`); } catch (_) { got = null; } }
    if (!got) { fail('Mtandao una shida. Jaribu tena baadaye.'); return; }
    if (!got.ok) { fail((got.data && got.data.message) || 'Kiungo hiki hakipatikani au muda wake umekwisha.'); return; }
    S.data = got.data;
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
