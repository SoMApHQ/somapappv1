/*
 * Risiti — receipt page (somapv2i.com/rc/?k=RECEIPTKEY, or ?k=STATEMENTKEY&p=PAYMENTID from the statement).
 * Talks only to the SoMAp SMS Worker. "Pakua PDF" draws the same receipt as a vector PDF (jsPDF, loaded only
 * when tapped).
 */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const local = /^(localhost|127.0.0.1)$/.test(location.hostname);
  const W = (local && params.get('w')) || 'https://somap-sms.somap.workers.dev';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tsh = (n) => 'TSh ' + Math.round(Number(n) || 0).toLocaleString('en-US');
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const isoSw = (iso) => { const [y, m, d] = String(iso || '').split('-').map(Number); return y ? `${d} ${MONTHS[m - 1]} ${y}` : '—'; };
  const msSw = (ms) => { if (!ms) return '—'; const d = new Date(Number(ms) + 3 * 3600 * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  // Always the PAYMENT's year (the Worker sends it): Ada / Usafiri / Mahafali / Remedial + year.
  const what = (m, y) => (m === 'transport' ? `Usafiri ${y}` : m === 'graduation' ? `Mahafali ${y}` : m === 'remedial' ? `Remedial ${y}` : `Ada ya shule ${y}`);
  let R = null;

  function fields(d) {
    const r = d.receipt;
    return [['Namba ya risiti', r.no], ['Mwanafunzi', d.summary && d.summary.name || r.name], ['Namba ya usajili', r.adm || '—'], ['Darasa', r.cls || '—'],
      ['Malipo ya', d.forText || what(r.module, d.year)], ['Mwaka wa malipo', String(d.year)], ['Amepokelewa kutoka', r.paidBy || '—'], ['Njia', r.method || '—'], ['Namba ya kumbukumbu', r.ref || '—'],
      ['Tarehe ya malipo', isoSw(r.paidDate)], ['Imeidhinishwa', msSw(r.approvedAt)], ['Na', r.approvedBy || '—']];
  }
  function render(d) {
    R = d;
    const r = d.receipt; const s = d.school; const sum = d.summary;
    $('schoolName').textContent = s.name;
    $('heroTag').textContent = `Risiti ${r.no} · ${d.year}`;
    $('app').innerHTML = `<section class="card lift rc">
      <div class="rc-head"><img src="../ada/crest.jpg" alt=""><div><b>${esc(s.company || s.name)}</b><span>${esc(s.name)}</span><span>${s.tin ? 'TIN ' + esc(s.tin) + ' · ' : ''}${esc(s.box || '')}</span><span>${(s.phones || []).map(esc).join(' / ')}</span></div></div>
      <div class="rc-title"><b>RISITI ${esc(d.year)}</b><span>${esc(r.no)} · ${esc(d.year)}</span></div>
      <div class="rc-body">
        <div class="amt"><span class="money">${tsh(r.amount)}</span><div class="w">${esc(r.wordsSw)}</div><div class="w" style="opacity:.8">${esc(r.words)}</div></div>
        <div class="kv">${fields(d).map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join('')}</div>
        ${sum ? `<div class="sum"><div><b>${tsh(sum.fee)}</b><span>Ada ya mwaka ${esc(d.year)}${sum.carry ? ' + deni' : ''}</span></div><div><b>${tsh(sum.paid)}</b><span>Umelipa hadi sasa</span></div><div><b>${tsh(sum.balance)}</b><span>Salio</span></div></div>` : ''}
        <div style="text-align:center;margin-top:16px"><span class="stamp">IMEIDHINISHWA</span></div>
        <button class="btn" id="pdfBtn" type="button" style="margin-top:16px">Pakua PDF</button>
        ${d.stKey ? `<a class="btn ghost" href="../s/?k=${encodeURIComponent(d.stKey)}${d.studentId ? '&m=' + encodeURIComponent(d.studentId) : ''}#maoni">Una swali au maoni? Andika hapa</a>` : ''}
      </div></section>
      <footer>Risiti hii imetolewa na SoMAp kwa niaba ya ${esc(s.name)}.</footer>`;
    $('pdfBtn').onclick = pdf;
  }

  function loadJsPdf() {
    if (window.jspdf) return Promise.resolve();
    return new Promise((resolve, reject) => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'; sc.crossOrigin = 'anonymous'; sc.onload = resolve; sc.onerror = reject; document.head.appendChild(sc); });
  }
  async function crestData() {
    try { const b = await (await fetch('../ada/crest.jpg')).blob(); return await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); } catch (_) { return null; }
  }
  async function pdf() {
    const btn = $('pdfBtn'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Inaandaa PDF…';
    try {
      await loadJsPdf();
      const d = R; const r = d.receipt; const s = d.school;
      const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a5' });
      const W5 = 148; const M = 12; const navy = [10, 26, 63]; const gold = [201, 154, 46];
      doc.setFillColor(...navy); doc.rect(0, 0, W5, 34, 'F');
      doc.setFillColor(...gold); doc.rect(0, 34, W5, 1.2, 'F');
      const img = await crestData();
      if (img) doc.addImage(img, 'JPEG', M, 6, 22, 22);
      doc.setTextColor(255, 255, 255); doc.setFont('times', 'bold'); doc.setFontSize(12.5);
      doc.text(s.company || s.name, M + 26, 12);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
      doc.text(s.name, M + 26, 17);
      doc.text(`${s.tin ? 'TIN ' + s.tin + '  ·  ' : ''}${s.box || ''}`, M + 26, 21.5);
      doc.text((s.phones || []).join(' / '), M + 26, 26);
      doc.setTextColor(...navy); doc.setFont('times', 'bold'); doc.setFontSize(18); doc.text(`RISITI ${d.year}`, M, 47);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(...gold); doc.text(`${r.no} · ${d.year}`, W5 - M, 47, { align: 'right' });
      doc.setFillColor(227, 244, 236); doc.roundedRect(M, 52, W5 - 2 * M, 24, 3, 3, 'F');
      doc.setTextColor(19, 121, 91); doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text(tsh(r.amount), W5 / 2, 63, { align: 'center' });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
      doc.text(doc.splitTextToSize(r.wordsSw, W5 - 2 * M - 6), W5 / 2, 69, { align: 'center' });
      doc.text(doc.splitTextToSize(r.words, W5 - 2 * M - 6), W5 / 2, 73, { align: 'center' });
      let y = 84;
      doc.setFontSize(9.5);
      for (const [k, v] of fields(d)) {
        doc.setTextColor(93, 102, 128); doc.setFont('helvetica', 'normal'); doc.text(k, M, y);
        doc.setTextColor(24, 33, 58); doc.setFont('helvetica', 'bold'); doc.text(String(v), W5 - M, y, { align: 'right', maxWidth: 80 });
        doc.setDrawColor(230, 223, 207); doc.line(M, y + 2.2, W5 - M, y + 2.2);
        y += 7.4;
      }
      if (d.summary) {
        y += 2; const bw = (W5 - 2 * M - 8) / 3;
        [[`Ada ya mwaka ${d.year}`, d.summary.fee], ['Umelipa hadi sasa', d.summary.paid], ['Salio', d.summary.balance]].forEach(([k, v], i) => {
          const x = M + i * (bw + 4);
          doc.setFillColor(248, 246, 240); doc.roundedRect(x, y, bw, 15, 2, 2, 'F');
          doc.setTextColor(...navy); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(tsh(v), x + bw / 2, y + 6.5, { align: 'center' });
          doc.setTextColor(93, 102, 128); doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.text(k, x + bw / 2, y + 11.5, { align: 'center' });
        });
        y += 21;
      }
      doc.setDrawColor(19, 121, 91); doc.setLineWidth(0.6); doc.roundedRect(W5 / 2 - 22, y, 44, 10, 2, 2, 'S');
      doc.setTextColor(19, 121, 91); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text('IMEIDHINISHWA', W5 / 2, y + 6.6, { align: 'center' });
      doc.setTextColor(150, 150, 150); doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.text(`SoMAp · ${s.name}`, W5 / 2, 203, { align: 'center' });
      doc.save(`Risiti_${r.no}.pdf`);
      btn.textContent = '✓ Imepakuliwa';
    } catch (_) { btn.textContent = 'Imeshindwa, jaribu tena'; } finally { setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 2500); }
  }

  function fail(msg) { $('app').innerHTML = `<section class="card lift" style="text-align:center"><div style="font-size:42px">🧾</div><h3>Risiti haipatikani</h3><p class="lead">${esc(msg)}</p></section>`; }
  async function boot() {
    let got = null;
    if (window.__rcReq) { try { got = await window.__rcReq; } catch (_) { got = null; } }
    if (!got) {
      try { const r = await fetch(`${W}/rc?${params.toString().replace(/(^|&)w=[^&]*/, '')}`, { cache: 'no-store' }); got = { ok: r.ok, data: await r.json().catch(() => ({})) }; } catch (_) { got = null; }
    }
    if (!got) { fail('Mtandao una shida. Jaribu tena.'); return; }
    if (!got.ok || !got.data.ok) { fail((got.data && got.data.message) || 'Fungua kiungo kilichotumwa kwa SMS.'); return; }
    render(got.data);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
