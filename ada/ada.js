/*
 * SoMAp "Ada" parent page (somapv2i.com/ada/?k=KEY).
 * Sends ONLY the key to the SoMAp SMS Worker and gets back that family's data:
 * the fee year, children's first names + classes in that year, and whether the PDF is allowed.
 * Every figure comes from shared/ada_fees.js. Never reads Firebase.
 */
(function () {
  'use strict';
  // The crest: the first file that loads wins. Add images/socrates-logo.png to use a sharper crest.
  const LOGOS = ['crest.jpg', '../images/somap-logo.png']; // crest.jpg = same crest, 9 KB instead of 34 KB (fast on slow phones)
  const WORKER = 'https://somap-sms.somap.workers.dev';
  const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

  const FEES = window.SomapAdaFees;
  const A = window.SomapAdaCore;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const workerUrl = (isLocal && params.get('w')) || WORKER; // local tests only
  const NOW = (isLocal && Number(params.get('now'))) || Date.now();
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tsh = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const tel = (p) => 'tel:+255' + String(p).replace(/\D/g, '').replace(/^0/, '');
  const OFFER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1'];
  const ALL_PLANS = ['chekechea', 'preunit', 'c1', 'c23', 'c4', 'c5', 'c6', 'c7'];
  const PLAN_CLASSES = { chekechea: 'Baby na Middle Class', preunit: 'Pre-Unit', c1: 'Darasa la 1', c23: 'Darasa la 2 na la 3', c4: 'Darasa la 4', c5: 'Darasa la 5', c6: 'Darasa la 6', c7: 'Darasa la 7' };
  let logoDataUrl = null;
  let state = { fees: null, data: null };

  // ------------------------------------------------------------------ letterhead
  function loadCrest() {
    const img = $('crest');
    let i = 0;
    const next = () => { if (i < LOGOS.length) img.src = LOGOS[i++]; };
    img.onerror = next;
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        logoDataUrl = { url: c.toDataURL('image/png'), w: img.naturalWidth, h: img.naturalHeight };
      } catch (_) { logoDataUrl = null; }
    };
    if (img.complete && img.naturalWidth) img.onload(); else if (!img.getAttribute('src')) next();
  }
  function letterhead(fees) {
    const s = fees.school;
    $('schoolName').textContent = s.name;
    $('tagline').textContent = s.tagline;
    $('contacts').innerHTML = `<span>${esc(s.box)}</span>`
      + s.phones.map((p) => `<a href="${tel(p)}">&#9742; ${esc(p)}</a>`).join('')
      + `<a class="dir" href="${tel(s.director.phone)}">${esc(s.director.name)} ${esc(s.director.phone)}</a>`;
  }

  // ------------------------------------------------------------------ pieces
  function childLine(children, year) {
    const parts = children.map((c) => `<b>${esc(c.name)}</b> (${esc(A.classLabel(c.cls))} ${year})`);
    if (parts.length <= 1) return parts.join('');
    return parts.slice(0, -1).join(', ') + ' na ' + parts[parts.length - 1];
  }
  function generalNow(fees) {
    const step = A.currentStep(fees, A.planFor(fees, 'Class 2'), NOW);
    if (!step || step.state === 'done') return '';
    const what = step.state === 'now' ? `Sasa tuko <b>Mkupuo wa ${step.n}</b>` : `Mkupuo unaofuata ni <b>Mkupuo wa ${step.n}</b>`;
    return `<div class="now"><span class="dot"></span><span>${what} · ${esc(step.text)}</span></div>`;
  }
  function dueBox(fees, plan) {
    const s = A.currentStep(fees, plan, NOW);
    if (!s || s.state === 'done') return '';
    if (s.kind === 'instalment') {
      return `<div class="due"><div class="k">${s.state === 'now' ? 'Mkupuo uliopo sasa' : 'Mkupuo unaofuata'}</div>
        <div class="v"><b>Mkupuo ${s.n}</b><span class="amt num money">TSh ${tsh(s.amount)}</span></div>
        <div class="w">Lipa kati ya ${esc(s.text)}</div></div>`;
    }
    return `<div class="due"><div class="k">${s.state === 'now' ? 'Malipo ya mwezi huu' : 'Malipo ya kwanza'}</div>
      <div class="v"><b>${esc(s.monthName)} ${fees.year}</b><span class="amt num money">TSh ${tsh(s.amount)}</span></div>
      <div class="w">Kila mwezi TSh ${tsh(plan.monthly.amount)} · Januari na Julai mara mbili · Novemba na Desemba hakuna malipo</div></div>`;
  }
  function earlyBox(fees, plan) {
    const o = A.earlyOffer(fees, plan, NOW);
    if (!o) return '';
    return `<div class="early"><div class="t">Lipa ada yote kabla ya <b>${esc(o.deadlineText)}</b></div>
      <div class="a num money">TSh ${tsh(o.amount)}</div><div class="s">Unaokoa TSh ${tsh(o.saves)}</div></div>`;
  }
  function instalmentList(fees, plan) {
    const s = A.currentStep(fees, plan, NOW);
    const rows = plan.instalments.amounts.map((amt, i) => {
      const cur = s && s.kind === 'instalment' && s.state === 'now' && s.n === i + 1;
      return `<li class="${cur ? 'cur' : ''}"><span class="n">${i + 1}</span><span class="d"><b>Mkupuo ${i + 1}${cur ? ' · sasa' : ''}</b><span>${esc(plan.instalments.windows[i].text)}</span></span><span class="m num money">${tsh(amt)}</span></li>`;
    }).join('');
    return `<ul class="rowlist">${rows}<li class="total"><span class="d"><b>Jumla ya mwaka</b></span><span class="m num money">TSh ${tsh(plan.instalments.total)}</span></li></ul>`;
  }
  function monthlyGrid(fees, plan) {
    const m = plan.monthly;
    const cells = A.MONTHS_SW.map((name, i) => {
      const month = i + 1;
      if (m.freeMonths.includes(month)) return `<div class="free">${esc(name.slice(0, 3))}<b>—</b></div>`;
      const dbl = m.doubleMonths.includes(month);
      return `<div class="${dbl ? 'dbl' : ''}">${esc(name.slice(0, 3))}<b class="num">${tsh(m.amount * (dbl ? 2 : 1))}</b></div>`;
    }).join('');
    return `<div class="months">${cells}</div>
      <ul class="rowlist" style="margin-top:6px"><li class="total"><span class="d"><b>Jumla ya mwaka</b><span>Malipo 10 kwa mwaka</span></span><span class="m num money">TSh ${tsh(m.total)}</span></li></ul>`;
  }
  function twiceList(plan) {
    const t = plan.twice;
    const rows = t.amounts.map((amt, i) => `<li><span class="n">${i + 1}</span><span class="d"><b>${esc(t.when[i].charAt(0).toUpperCase() + t.when[i].slice(1))}</b></span><span class="m num money">${tsh(amt)}</span></li>`).join('');
    return `<ul class="rowlist">${rows}<li class="total"><span class="d"><b>Jumla ya mwaka</b></span><span class="m num money">TSh ${tsh(t.total)}</span></li></ul>`;
  }
  function waysOf(plan) {
    const out = [];
    if (plan.instalments) out.push({ id: 'inst', label: `Mikupuo ${plan.instalments.count}` });
    if (plan.monthly) out.push({ id: 'month', label: 'Kila mwezi' });
    if (plan.twice) out.push({ id: 'twice', label: 'Mara 2' });
    return out;
  }
  function paneHtml(fees, plan, way) {
    if (way === 'inst') return instalmentList(fees, plan);
    if (way === 'month') return monthlyGrid(fees, plan);
    return twiceList(plan);
  }
  function remedialBox(fees, cls) {
    const r = A.remedialFor(fees, cls);
    if (!r) return '';
    return `<div class="remedial"><b>Remedial</b> (Darasa la 4, la 6 na la 7) · TSh ${tsh(r.perMonth)} kwa mwezi
      <div class="r"><span class="chips">${r.amounts.map((a, i) => `<span class="chip">Mku ${i + 1}: <b>${tsh(a)}</b></span>`).join('')}</span><b class="num money">TSh ${tsh(r.total)}</b></div>
      <div class="note" style="margin-top:4px">${esc(r.note)}</div></div>`;
  }
  function childCard(fees, child, idx) {
    const plan = A.planFor(fees, child.cls);
    if (!plan) return '';
    const ways = waysOf(plan);
    const how = plan.instalments ? `ada ya mwaka mzima (mikupuo ${plan.instalments.count})` : 'ada ya mwaka mzima';
    return `<section class="card child" data-child="${idx}">
      <div class="child-head"><div class="avatar">${esc(child.name.charAt(0))}</div>
        <div><b>${esc(child.name)}</b><span>${esc(A.classLabel(child.cls))} · ${fees.year}</span></div></div>
      <div class="child-body">
        <div class="big num money"><small>TSh</small>${tsh(plan.yearFee)}</div>
        <div class="under">${how}${plan.reduced ? ` &nbsp;<span class="pill green">&#10003; ${esc(fees.reducedNote)}</span>` : ''}</div>
        ${dueBox(fees, plan)}
        ${earlyBox(fees, plan)}
        <div class="ways"><div class="ways-title">Njia za kulipa</div>
          <div class="seg" role="tablist">${ways.map((w, i) => `<button type="button" role="tab" data-way="${w.id}" class="${i === 0 ? 'on' : ''}">${esc(w.label)}</button>`).join('')}</div>
          <div class="pane">${paneHtml(fees, plan, ways[0].id)}</div>
        </div>
        ${plan.exam ? `<div class="note">${esc(fees.examNote)}</div>` : ''}
        ${remedialBox(fees, child.cls)}
      </div></section>`;
  }
  function offerCard(fees) {
    const tiles = OFFER.map((cls) => {
      const p = A.planFor(fees, cls);
      return `<div class="tile"><div class="c">${esc(A.classLabel(cls))}</div>
        <div class="p num money">${tsh(p.monthly.amount)} <small>kwa mwezi</small></div>
        <div class="y"><b class="num money">TSh ${tsh(p.yearFee)}</b>kwa mwaka · au ${tsh(p.twice.amounts[0])} × 2</div></div>`;
    }).join('');
    return `<section class="card offer"><div class="eyebrow">Ofa ya ${fees.year}</div>
      <h3>Elimu ya awali na Darasa la 1: ada nafuu zaidi</h3>
      <p>Baby, Middle, Pre-Unit na Darasa la 1. Lipa kwa mwezi au mara mbili kwa mwaka. Kila kitu kimejumuishwa.</p>
      <div class="tiles">${tiles}</div><span class="ribbon">&#10003; ${esc(fees.reducedNote)}</span></section>`;
  }
  function allClasses(fees) {
    return ALL_PLANS.map((id) => {
      const p = fees.plans[id];
      const chips = [];
      if (p.instalments) chips.push(`<span class="chip">Mikupuo ${p.instalments.count}: <b>${tsh(p.instalments.amounts[0])}</b> wa kwanza</span>`);
      if (p.monthly) chips.push(`<span class="chip">Kwa mwezi <b>${tsh(p.monthly.amount)}</b></span>`);
      if (p.twice) chips.push(`<span class="chip">Mara 2: <b>${tsh(p.twice.amounts[0])}</b> × 2</span>`);
      const early = A.earlyOffer(fees, p, NOW);
      if (early) chips.push(`<span class="chip g">Kabla ya 15 Des: <b>${tsh(early.amount)}</b></span>`);
      if (p.reduced) chips.push(`<span class="chip e">${esc(fees.reducedNote)}</span>`);
      if (p.remedial) chips.push(`<span class="chip">+ Remedial ${tsh(fees.remedial.total)}</span>`);
      return `<div class="cls"><div class="top"><b>${esc(PLAN_CLASSES[id])}</b><span class="m num money">TSh ${tsh(p.yearFee)}</span></div><div class="chips">${chips.join('')}</div></div>`;
    }).join('') + `<div class="note">Bei ni kwa mwaka mzima ${fees.year}. ${esc(fees.examNote)}</div>`;
  }
  function transportCard(fees) {
    const bands = fees.transport.bands.map((b, i) => `<button type="button" class="band" data-band="${i}">
      <span class="h"><b class="num money">TSh ${tsh(b.amount)}</b><span>kwa mwezi · vituo ${b.stops.length}</span></span>
      <span class="st">${esc(b.stops.slice(0, 4).join(', '))}${b.stops.length > 4 ? ` na vingine ${b.stops.length - 4}` : ''}</span>
      <span class="stops" hidden>${b.stops.map((s) => `<span class="stop" data-stop="${esc(s)}" data-amt="${b.amount}">${esc(s)}</span>`).join('')}</span></button>`).join('');
    return `<input class="search" id="stopSearch" type="search" placeholder="Tafuta kituo chako (mf. Sinoni)" autocomplete="off">
      <div class="stops" id="stopHits" hidden></div>
      <div class="fare" id="fare" hidden></div>
      <div class="bands" id="bands">${bands}</div>
      <div class="note">${esc(fees.transport.note)} Chagua eneo lako kuona nauli.</div>`;
  }
  function payCard(fees) {
    const b = fees.bank;
    return `<section class="card"><div class="eyebrow">Jinsi ya kulipa</div><h3>Lipa kupitia benki</h3>
      <div class="bank" style="margin-top:12px"><div class="b">${esc(b.bank)}</div><div class="n num" id="acct">${esc(b.accountNumber)}</div>
        <div class="o">${esc(b.accountName)}</div><button type="button" class="copy" id="copyAcct">Nakili namba ya akaunti</button></div>
      <ul class="checks">${b.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      <div class="ways-title" style="margin-top:14px">Yanayolipwa shuleni</div>
      <ul class="rowlist school-items">${fees.atSchool.map((x) => `<li><span>${esc(x.label)}</span><b class="num">TSh ${tsh(x.amount)}</b></li>`).join('')}</ul>
      ${fees.joiningForm ? `<div class="note">Fomu ya kujiunga (TSh ${tsh(fees.joiningForm.amount)}, NMB): jaza mtandaoni <a href="../${esc(fees.joiningForm.link)}"><b>${esc(fees.joiningForm.text)}</b></a></div>` : ''}
      <div class="incl">${fees.included.map(esc).join('<br>')}</div></section>`;
  }
  function pdfOrWelcome(fees, data) {
    const s = fees.school;
    if (data && data.pdfAllowed) {
      return `<section class="card"><button type="button" class="pdfbtn" id="pdfBtn">&#8681; Pakua PDF ya ada ${fees.year}</button>
        <div class="note" style="text-align:center">Ukurasa mmoja, tayari kuchapisha au kutuma.</div></section>`;
    }
    return `<section class="card welcome"><h3>Karibu Socrates!</h3>
      <p>Jaza fomu ya kujiunga mtandaoni: <a href="../fj/"><b>somapv2i.com/fj/</b></a> (ada ya fomu inalipwa NMB).</p>
      <p><b>${s.phones.map(esc).join(' / ')}</b> · ${esc(s.director.name)} ${esc(s.director.phone)}</p>
      <a class="call" href="${tel(s.phones[0])}">&#9742; Piga simu sasa</a></section>`;
  }

  // ------------------------------------------------------------------ page
  function render(fees, data, notice) {
    const children = (data && Array.isArray(data.children) ? data.children : []).filter((c) => A.planFor(fees, c.cls));
    const greet = children.length
      ? `<p class="lead">kwa ${childLine(children, fees.year)}</p>`
      : '<p class="lead">Karibu Socrates School. Tazama ada zetu nafuu, hasa za elimu ya awali na Darasa la 1.</p>';
    const exp = data && data.expiresAt ? `Kiungo hiki ni chako binafsi; kinatumika hadi ${A.dateSw(data.expiresAt)}.` : '';
    $('app').innerHTML = `
      <section class="card lift"><div class="eyebrow">Ada ${fees.year}</div>
        <h2>Ndugu mzazi, hii ndiyo ada ya ${fees.year}</h2>${greet}${generalNow(fees)}
        ${notice ? `<div class="note">${esc(notice)}</div>` : ''}</section>
      ${children.map((c, i) => childCard(fees, c, i)).join('')}
      ${offerCard(fees)}
      <button type="button" class="bigbtn navy" id="allBtn" aria-expanded="false"><span>Bonyeza kuona ada ya madarasa yote ${fees.year}</span><span class="chev">›</span></button>
      <section class="card allc" id="allBox" hidden><div class="eyebrow">Madarasa yote</div><h3>Ada ${fees.year}</h3>${allClasses(fees)}</section>
      <button type="button" class="bigbtn gold" id="busBtn" aria-expanded="false"><span>Usafiri ${fees.year}: chagua eneo lako</span><span class="chev">›</span></button>
      <section class="card" id="busBox" hidden><div class="eyebrow">Usafiri ${fees.year}</div><h3>Nauli kwa mwezi</h3>${transportCard(fees)}</section>
      ${payCard(fees)}
      ${pdfOrWelcome(fees, data)}
      <div class="foot">${esc(fees.school.shortName)} · Lipa ada kwa wakati, dai matokeo mazuri kwa wakati.<br>${esc(exp)} Imetolewa na SoMAp.</div>`;
    wire(fees, children);
  }

  function wire(fees, children) {
    document.querySelectorAll('.child').forEach((card) => {
      const child = children[Number(card.dataset.child)];
      const plan = A.planFor(fees, child.cls);
      card.querySelectorAll('[data-way]').forEach((b) => {
        b.onclick = () => {
          card.querySelectorAll('[data-way]').forEach((x) => x.classList.toggle('on', x === b));
          card.querySelector('.pane').innerHTML = paneHtml(fees, plan, b.dataset.way);
        };
      });
    });
    const toggle = (btn, box) => {
      btn.onclick = () => {
        const open = box.hidden;
        box.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        if (open) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    };
    toggle($('allBtn'), $('allBox'));
    toggle($('busBtn'), $('busBox'));
    wireTransport(fees);
    $('copyAcct').onclick = async () => {
      try { await navigator.clipboard.writeText(fees.bank.accountNumber); $('copyAcct').textContent = 'Imenakiliwa ✓'; }
      catch (_) { $('copyAcct').textContent = fees.bank.accountNumber; }
    };
    if ($('pdfBtn')) $('pdfBtn').onclick = () => makePdf(fees, children);
  }

  function wireTransport(fees) {
    const fare = $('fare');
    const pick = (stop, amount) => {
      fare.innerHTML = `<div class="s">${esc(stop)}<small>Nauli ya usafiri kwa mwezi</small></div><div class="a num money">TSh ${tsh(amount)}</div>`;
      fare.hidden = false;
      document.querySelectorAll('.stop').forEach((s) => s.classList.toggle('on', s.dataset.stop === stop));
    };
    const bindStops = (root) => root.querySelectorAll('.stop').forEach((s) => {
      s.onclick = (e) => { e.stopPropagation(); pick(s.dataset.stop, Number(s.dataset.amt)); };
    });
    document.querySelectorAll('.band').forEach((b) => {
      b.onclick = () => {
        const list = b.querySelector('.stops');
        const open = list.hidden;
        document.querySelectorAll('.band').forEach((x) => { x.classList.remove('on'); x.querySelector('.stops').hidden = true; x.querySelector('.st').hidden = false; });
        if (open) { b.classList.add('on'); list.hidden = false; b.querySelector('.st').hidden = true; }
      };
      bindStops(b);
    });
    $('stopSearch').oninput = () => {
      const q = $('stopSearch').value.trim();
      const hits = $('stopHits');
      if (!q) { hits.hidden = true; $('bands').hidden = false; return; }
      const found = A.searchStops(fees, q);
      $('bands').hidden = true;
      hits.innerHTML = found.length
        ? found.map((h) => `<span class="stop" data-stop="${esc(h.stop)}" data-amt="${h.amount}">${esc(h.stop)} · ${tsh(h.amount)}</span>`).join('')
        : '<span class="note">Kituo hakijapatikana. Piga simu shuleni tukusaidie.</span>';
      hits.hidden = false;
      bindStops(hits);
      if (found.length === 1) pick(found[0].stop, found[0].amount);
    };
  }

  // ------------------------------------------------------------------ PDF (Socrates parents only)
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (window.jspdf) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('PDF haikupakia'));
      document.head.appendChild(s);
    });
  }
  async function makePdf(fees, children) {
    const btn = $('pdfBtn');
    btn.disabled = true; btn.textContent = 'Inaandaa PDF…';
    try {
      await loadScript(JSPDF);
      const doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pages = children.length ? children : [null];
      pages.forEach((child, i) => { if (i) doc.addPage(); drawPage(doc, fees, child); });
      const who = children.length ? children.map((c) => c.name).join('_') : 'Socrates';
      doc.save(`Ada_${fees.year}_${who}.pdf`.replace(/[^A-Za-z0-9_.-]+/g, '_'));
      btn.textContent = '✓ PDF imepakuliwa';
    } catch (err) {
      btn.textContent = 'Imeshindwa. Jaribu tena';
    } finally {
      setTimeout(() => { btn.disabled = false; btn.innerHTML = `&#8681; Pakua PDF ya ada ${fees.year}`; }, 2500);
    }
  }
  const NAVY = [10, 26, 63]; const NAVY2 = [19, 48, 107]; const GOLD = [201, 154, 46]; const GOLD2 = [233, 196, 106];
  const CREAM = [248, 244, 234]; const INK = [24, 33, 58]; const MUTED = [93, 102, 128]; const GREEN = [19, 121, 91];
  const T = (s) => String(s).replace(/[–—]/g, '-').replace(/[‘’]/g, "'");
  function drawPage(doc, fees, child) {
    const W = 210; const M = 12; const s = fees.school;
    const fill = (c) => doc.setFillColor(c[0], c[1], c[2]);
    const color = (c) => doc.setTextColor(c[0], c[1], c[2]);
    const font = (w, size) => { doc.setFont('helvetica', w); doc.setFontSize(size); };
    // Letterhead
    fill(NAVY); doc.rect(0, 0, W, 36, 'F');
    fill(NAVY2); doc.rect(0, 30, W, 6, 'F');
    fill(GOLD); doc.rect(0, 36, W, 1.4, 'F');
    fill([255, 255, 255]); doc.roundedRect(M, 6, 24, 24, 3, 3, 'F');
    if (logoDataUrl) {
      const w = 21; const h = Math.min(21, w * logoDataUrl.h / logoDataUrl.w);
      doc.addImage(logoDataUrl.url, 'PNG', M + 1.5, 6 + (24 - h) / 2, w, h);
    }
    color([255, 255, 255]); font('bold', 15); doc.text(T(s.name), M + 30, 14);
    color(GOLD2); font('normal', 9.5); doc.text(T(s.tagline), M + 30, 20);
    color([219, 228, 247]); font('normal', 8.5);
    doc.text(T(`${s.box}  ·  ${s.phones.join(' / ')}  ·  ${s.director.name} ${s.director.phone}`), M + 30, 26);
    color(GOLD2); font('bold', 9); doc.text(T(`ADA ${fees.year}`), W - M, 34, { align: 'right' });
    // Title
    let y = 47;
    color(NAVY); font('bold', 17); doc.text(T(`Ada ya mwaka ${fees.year}`), M, y);
    color(MUTED); font('normal', 10);
    doc.text(T(child ? `Kwa mzazi wa ${child.name} · ${A.classLabel(child.cls)} (${fees.year})` : 'Kwa mzazi wa Socrates School'), M, y + 6);
    doc.text(T(`Imetolewa: ${A.dateSw(NOW)}`), W - M, y, { align: 'right' });
    y += 12;
    y = child ? drawChild(doc, fees, child, y, { fill, color, font, W, M }) : drawAll(doc, fees, y, { fill, color, font, W, M });
    y = drawOffer(doc, fees, y + 5, { fill, color, font, W, M });
    y = drawBank(doc, fees, y + 5, { fill, color, font, W, M });
    drawTransport(doc, fees, y + 7, { fill, color, font, W, M });
    // Footer
    fill(GOLD); doc.rect(M, 284, W - 2 * M, 0.6, 'F');
    color(MUTED); font('normal', 8.5);
    doc.text(T(`${s.shortName} · Lipa ada kwa wakati, dai matokeo mazuri kwa wakati · ${s.email}`), W / 2, 289, { align: 'center' });
  }
  function drawChild(doc, fees, child, y, g) {
    const plan = A.planFor(fees, child.cls);
    const { fill, color, font, W, M } = g;
    const boxH = 34;
    fill(CREAM); doc.roundedRect(M, y, W - 2 * M, boxH, 3, 3, 'F');
    color(MUTED); font('normal', 9.5); doc.text('Ada ya mwaka mzima', M + 6, y + 8);
    color(NAVY); font('bold', 24); doc.text(`TSh ${tsh(plan.yearFee)}`, M + 6, y + 19);
    font('normal', 9.5); color(MUTED);
    const step = A.currentStep(fees, plan, NOW);
    let stepText = '';
    if (step && step.state !== 'done') {
      stepText = step.kind === 'instalment'
        ? `${step.state === 'now' ? 'Mkupuo uliopo sasa' : 'Mkupuo unaofuata'}: Mkupuo ${step.n} · TSh ${tsh(step.amount)} (${step.text})`
        : `${step.state === 'now' ? 'Malipo ya mwezi huu' : 'Malipo ya kwanza'}: ${step.monthName} · TSh ${tsh(step.amount)}`;
    }
    if (stepText) { color(INK); doc.text(T(stepText), M + 6, y + 27); }
    if (plan.reduced) { color(GREEN); font('bold', 9.5); doc.text(T(fees.reducedNote), M + 6, y + 31.5); }
    const early = A.earlyOffer(fees, plan, NOW);
    if (early) {
      const bx = W - M - 66;
      fill(GOLD); doc.roundedRect(bx, y + 4, 62, 26, 3, 3, 'F');
      color([255, 255, 255]); font('normal', 9); doc.text(T(`Lipa yote kabla ya ${early.deadlineText}`), bx + 4, y + 11);
      font('bold', 17); doc.text(`TSh ${tsh(early.amount)}`, bx + 4, y + 20);
      font('normal', 9); doc.text(T(`Unaokoa TSh ${tsh(early.saves)}`), bx + 4, y + 26);
    }
    y += boxH + 7;
    color(NAVY); font('bold', 12); doc.text('Njia za kulipa', M, y);
    y += plan.instalments ? 4 : 6;
    if (plan.instalments) {
      const n = plan.instalments.count; const cw = (W - 2 * M) / n;
      fill(NAVY); doc.rect(M, y, W - 2 * M, 7, 'F');
      color([255, 255, 255]); font('bold', 8.5);
      for (let i = 0; i < n; i++) doc.text(`Mkupuo ${i + 1}`, M + cw * i + cw / 2, y + 4.8, { align: 'center' });
      fill([255, 255, 255]); doc.setDrawColor(231, 224, 207); doc.rect(M, y + 7, W - 2 * M, 14, 'FD');
      for (let i = 0; i < n; i++) {
        color(NAVY); font('bold', 10.5); doc.text(tsh(plan.instalments.amounts[i]), M + cw * i + cw / 2, y + 13, { align: 'center' });
        color(MUTED); font('normal', 7); doc.text(T(plan.instalments.windows[i].text), M + cw * i + cw / 2, y + 18, { align: 'center' });
      }
      y += 26;
      color(INK); font('normal', 9.5);
      doc.text(T(`Mikupuo ${n}: jumla TSh ${tsh(plan.instalments.total)}`), M, y);
      y += 5;
    }
    color(INK); font('normal', 9.5);
    if (plan.monthly) {
      const m = plan.monthly;
      doc.text(T(`Kila mwezi: TSh ${tsh(m.amount)} (Januari na Julai TSh ${tsh(m.amount * 2)}; Novemba na Desemba hakuna) = TSh ${tsh(m.total)}`), M, y);
      y += 5;
    }
    if (plan.twice) {
      const t = plan.twice;
      doc.text(T(`Mara 2 kwa mwaka: ${tsh(t.amounts[0])} (${t.when[0]}) + ${tsh(t.amounts[1])} (${t.when[1]}) = TSh ${tsh(t.total)}`), M, y);
      y += 5;
    }
    if (plan.exam) { color(MUTED); font('italic', 9); doc.text(T(fees.examNote), M, y); y += 5; }
    const r = A.remedialFor(fees, child.cls);
    if (r) {
      fill([238, 242, 251]); doc.roundedRect(M, y, W - 2 * M, 9, 2, 2, 'F');
      color(NAVY); font('bold', 9.5); doc.text('Remedial', M + 4, y + 6);
      color(INK); font('normal', 9);
      doc.text(T(`TSh ${tsh(r.perMonth)} kwa mwezi · mikupuo 4: ${r.amounts.map(tsh).join(' / ')} = TSh ${tsh(r.total)} (nje ya ada)`), M + 24, y + 6);
      y += 11;
    }
    return y;
  }
  function drawAll(doc, fees, y, g) {
    const { fill, color, font, W, M } = g;
    fill(NAVY); doc.rect(M, y, W - 2 * M, 7, 'F');
    color([255, 255, 255]); font('bold', 9);
    const cols = [M + 3, M + 58, M + 92, M + 122, M + 154];
    ['Darasa', 'Ada ya mwaka', 'Kwa mwezi', 'Mara 2', 'Kabla 15 Des'].forEach((h, i) => doc.text(h, cols[i], y + 4.8));
    y += 7;
    ALL_PLANS.forEach((id, i) => {
      const p = fees.plans[id];
      fill(i % 2 ? [255, 255, 255] : CREAM); doc.rect(M, y, W - 2 * M, 7, 'F');
      const early = A.earlyOffer(fees, p, NOW);
      color(INK); font('bold', 9); doc.text(T(PLAN_CLASSES[id]), cols[0], y + 4.8);
      color(NAVY); doc.text(tsh(p.yearFee), cols[1], y + 4.8);
      color(INK); font('normal', 9);
      doc.text(p.monthly ? tsh(p.monthly.amount) : '-', cols[2], y + 4.8);
      doc.text(p.twice ? `${tsh(p.twice.amounts[0])} x 2` : '-', cols[3], y + 4.8);
      doc.text(early ? tsh(early.amount) : (p.reduced ? 'Imepunguzwa' : '-'), cols[4], y + 4.8);
      y += 7;
    });
    return y;
  }
  function drawOffer(doc, fees, y, g) {
    const { fill, color, font, W, M } = g;
    const h = 38;
    fill(NAVY); doc.roundedRect(M, y, W - 2 * M, h, 3, 3, 'F');
    color(GOLD2); font('bold', 8.5); doc.text(T(`OFA YA ${fees.year}`), M + 6, y + 7);
    color([255, 255, 255]); font('bold', 12.5); doc.text('Elimu ya awali na Darasa la 1: ada nafuu zaidi', M + 6, y + 13);
    const tw = (W - 2 * M - 12 - 9) / 4;
    OFFER.forEach((cls, i) => {
      const p = A.planFor(fees, cls);
      const x = M + 6 + i * (tw + 3);
      fill(NAVY2); doc.roundedRect(x, y + 17, tw, 17, 2, 2, 'F');
      color([255, 255, 255]); font('bold', 9); doc.text(T(A.classLabel(cls)), x + 3, y + 22);
      color(GOLD2); font('bold', 12.5); doc.text(`${tsh(p.monthly.amount)}`, x + 3, y + 28);
      color([207, 217, 239]); font('normal', 7.5); doc.text(T(`kwa mwezi · mwaka ${tsh(p.yearFee)}`), x + 3, y + 32);
    });
    return y + h;
  }
  function drawBank(doc, fees, y, g) {
    const { fill, color, font, W, M } = g;
    const b = fees.bank;
    fill(CREAM); doc.roundedRect(M, y, W - 2 * M, 30, 3, 3, 'F');
    fill(GOLD); doc.rect(M, y, 2, 30, 'F');
    color(NAVY); font('bold', 11); doc.text(T(`Lipa kupitia ${b.bank}`), M + 6, y + 7);
    font('bold', 14); doc.text(b.accountNumber, M + 6, y + 15);
    color(INK); font('normal', 9.5); doc.text(T(b.accountName), M + 6, y + 21);
    color(MUTED); font('normal', 8.5);
    b.notes.forEach((n, i) => doc.text(T('• ' + n), M + 92, y + 7 + i * 5.5));
    return y + 30;
  }

  function drawTransport(doc, fees, y, g) {
    const { color, font, W, M } = g;
    const bands = fees.transport.bands;
    color(NAVY); font('bold', 11); doc.text(T(`Usafiri ${fees.year} (nauli kwa mwezi)`), M, y);
    const cw = (W - 2 * M) / 4;
    bands.forEach((b, i) => {
      const x = M + (i % 4) * cw; const yy = y + 7 + Math.floor(i / 4) * 11;
      color(NAVY); font('bold', 10); doc.text(`TSh ${tsh(b.amount)}`, x, yy);
      color(MUTED); font('normal', 7.5); doc.text(T(b.stops.slice(0, 2).join(', ') + (b.stops.length > 2 ? '...' : '')), x, yy + 4, { maxWidth: cw - 3 });
    });
    color(MUTED); font('italic', 8.5); doc.text(T('Fungua kiungo cha SMS kuona kituo chako na nauli yake.'), M, y + 31);
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    loadCrest();
    const key = String(params.get('k') || '').trim();
    const fallback = FEES.forYear(FEES.latestYear());
    letterhead(fallback);
    if (!/^[A-Za-z0-9]{14}$/.test(key)) { render(fallback, null, ''); return; }
    try {
      // early.js (in <head>) already started this request; ask again only if it could not.
      let got = null;
      if (window.__adaReq) { try { got = await window.__adaReq; } catch (_) { got = null; } }
      if (!got) {
        const res = await fetch(`${workerUrl}/ada?k=${encodeURIComponent(key)}`, { cache: 'no-store' });
        got = { ok: res.ok, data: await res.json().catch(() => ({})) };
      }
      const data = got.data || {};
      if (!got.ok || !data.ok) {
        render(fallback, null, data.code === 'TOO_MANY_TRIES' ? data.message : 'Kiungo chako kimeisha muda au si sahihi; hizi ni ada za jumla.');
        return;
      }
      // The Worker sends the year's fees from Finance; Finance wins, the Ada table is the fallback.
      if (data.finance && window.SomapAdaFinance && FEES.setLive) {
        try { FEES.setLive(data.year, window.SomapAdaFinance.adaOverlayFromFinance(FEES.staticYear(data.year), data.finance)); } catch (_) { /* keep the Ada table */ }
      }
      const fees = FEES.forYear(data.year) || fallback;
      letterhead(fees);
      state = { fees, data };
      render(fees, data, data.preview ? 'Hakikisho (preview) la admin — mzazi ataona ukurasa huu huu.' : '');
    } catch (_) {
      render(fallback, null, 'Mtandao una shida; hizi ni ada za jumla. Jaribu tena baadaye.');
    }
  }
  boot();
}());
