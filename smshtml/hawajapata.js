/* "Hawajapata SMS" card in the Mawasiliano hub (smshtml/sms.html). Staff who send SMS.
 * One list of every family that did not get its latest SMS of each kind (homework, results, fees, statement,
 * plan, certificates, ID cards, joining form, invitations, announcements, Preform One, Ratiba), plus the children
 * with no number or a wrong number. Each family is counted once per kind, by its latest SMS.
 * Reasons come from SwalaSMS; when SwalaSMS gives none, the list says so (never invented).
 * Nothing is sent without a press: "Jaribu tena" sends one SMS, and the Worker refuses a phone that already got it.
 */
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const EAT = 3 * 3600 * 1000;
  const pad = (n) => String(n).padStart(2, '0');
  const when = (ms) => { if (!ms) return ''; const d = new Date(Number(ms) + EAT); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const TONE = { hakuna: 'bad', si_sahihi: 'bad', mara2: 'bad', haikufika: 'bad', haikutumwa: 'bad', salio: 'warn', haijulikani: '' };
  const HELD = { INSUFFICIENT_BALANCE: 'salio halitoshi', DAILY_LIMIT: 'kikomo cha SMS za leo kimefika', LIVE_LOCKED: 'SMS halisi hazijawashwa', NO_SENDER: 'jina la mtumaji halijawekwa', GATEWAY_UNKNOWN: 'SwalaSMS haikujibu, jaribu tena baada ya dakika chache' };
  let ctx = null; let data = null; let days = 30; let kindF = ''; let q = ''; let busy = false;

  function css() {
    if (document.getElementById('hjCss')) return;
    const st = document.createElement('style'); st.id = 'hjCss';
    st.textContent = `
#hjCard{border-color:#b42318;background:linear-gradient(180deg,rgba(180,35,24,.05),transparent 60%),var(--card)}
#hjCard .hj-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center}#hjCard .hj-head h2{margin:0}
#hjCard .hj-btns{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
#hjCard .hj-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:9px 13px;font-weight:700;cursor:pointer;color:var(--ink)}
#hjCard .hj-btn.main{background:#13306b;color:#fff;border-color:#13306b}#hjCard .hj-btn:disabled{opacity:.5;cursor:not-allowed}
#hjCard .hj-btn.sm{padding:5px 8px;font-size:12px;margin:2px}
#hjCard .hj-tot{width:100%;border-collapse:collapse;font-size:13px;margin:6px 0}
#hjCard .hj-tot th,#hjCard .hj-tot td{padding:5px 6px;border-bottom:1px solid var(--line);text-align:right}#hjCard .hj-tot th:first-child,#hjCard .hj-tot td:first-child{text-align:left}
#hjCard .hj-tot th{color:var(--muted);font-weight:600}
#hjCard .hj-chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}
#hjCard .hj-chip{border:1px solid var(--line);border-radius:999px;padding:4px 10px;font-size:12.5px;cursor:pointer;background:var(--card);color:var(--ink)}
#hjCard .hj-chip.on{background:#13306b;color:#fff;border-color:#13306b}
#hjCard .hj-tag{display:inline-block;border-radius:8px;padding:2px 8px;font-size:11.5px;font-weight:700;background:#eef0f6}
#hjCard .hj-tag.bad{background:#fdecea;color:#b42318}#hjCard .hj-tag.warn{background:#fff4d6;color:#8a6412}#hjCard .hj-tag.ok{background:#e3f4ec;color:#13795b}
#hjCard .hj-wrap{overflow-x:auto}#hjCard .hj-tbl{width:100%;border-collapse:collapse;font-size:13px}
#hjCard .hj-tbl th{text-align:left;color:var(--muted);font-weight:600;border-bottom:1px solid var(--line);padding:6px 4px;white-space:nowrap}
#hjCard .hj-tbl td{border-bottom:1px dashed var(--line);padding:7px 4px;vertical-align:top}
#hjCard .hj-item{border-bottom:1px dashed var(--line);padding:9px 2px}#hjCard .hj-item .l1{font-weight:700}#hjCard .hj-item .l2{color:var(--muted);font-size:12.5px;margin:2px 0 4px}
#hjCard .hj-acts{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}#hjCard .hj-acts .hj-btn.sm{margin:0}#hjCard .muted{color:var(--muted);font-size:12.5px}
#hjCard .hj-note{background:#fff7e6;border:1px solid #f3d48b;border-radius:10px;padding:8px 10px;font-size:13px;margin:8px 0}
#hjCard .hj-err{background:#fdecea;border:1px solid #f3b4ad;color:#b42318;border-radius:10px;padding:8px 10px;font-size:13px;margin:8px 0}
#hjCard input[type=search]{padding:8px 10px;border:1px solid var(--line);border-radius:10px;min-width:200px;flex:1 1 200px}
#hjCard select{padding:7px;border-radius:10px;border:1px solid var(--line)}
#hjCard{padding-top:10px;padding-bottom:10px}#hjCard .hj-sum{cursor:pointer;font-weight:800;font-size:16px;color:var(--ink);list-style:none;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center}
#hjCard .hj-sum::-webkit-details-marker{display:none}#hjCard .hj-sum::after{content:"▾";margin-left:auto;color:var(--muted)}#hjCard details[open]>.hj-sum::after{content:"▴"}
#hjCard .hj-line1{font-weight:600;font-size:13.5px;color:var(--muted)}#hjCard .hj-line1 b{color:var(--ink)}
#hjCard .hj-grp{border:1px solid var(--line);border-radius:10px;padding:6px 10px;margin:6px 0}#hjCard .hj-grp>summary{cursor:pointer;font-weight:700;color:var(--ink);margin:0}
#hjCard .hj-line{display:flex;justify-content:space-between;gap:8px;width:100%;background:none;border:0;padding:8px 2px;text-align:left;cursor:pointer;color:var(--ink);font:inherit;font-size:13.5px}
#hjCard .hj-line .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#hjCard .hj-line .ph{color:var(--muted);white-space:nowrap}
#hjCard .hj-item{padding:0}#hjCard .hj-more{padding:0 2px 8px}`;
    document.head.appendChild(st);
  }

  const el = () => document.getElementById('hjCard');
  const msg = (html, cls) => { const b = document.getElementById('hjMsg'); if (b) b.innerHTML = html ? `<div class="${cls || 'hj-note'}">${html}</div>` : ''; };

  function kidsOf(r) { return (r.children || []).map((c) => c.name).join(', ') || '(mtoto hajulikani)'; }
  function classesOf(r) { return [...new Set((r.children || []).map((c) => c.cls).filter(Boolean))].join(', '); }

  // Groups, in this order. "Bado haijulikani" is last and is not a failure.
  const GROUPS = [
    ['namba', 'Namba si sahihi / Hakuna namba', (r) => !r.msisdn],
    ['mara2', 'Imeshindwa mara mbili', (r) => r.code === 'mara2'],
    ['haikufika', 'Haikufika', (r) => r.code === 'haikufika'],
    ['haikutumwa', 'Haikutumwa', (r) => r.code === 'haikutumwa'],
    ['salio', 'Salio halitoshi', (r) => r.code === 'salio'],
    ['haijulikani', 'Bado haijulikani (si kushindwa)', (r) => r.code === 'haijulikani'],
  ];
  const PAGE = 10;
  const openSet = new Set(); const shownBy = {}; const tapped = new Set(); let mainOpen = false;
  const outsider = (r) => r.msisdn && !(r.children || []).length;
  function groupOf(r) {
    if (outsider(r)) return 'nje';
    const g = GROUPS.find(([, , f]) => f(r)); return g ? g[0] : 'haijulikani';
  }

  function visible() {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.rows.filter((r) => (!kindF || r.kind === kindF || r.kind === 'Zote')
      && (!needle || kidsOf(r).toLowerCase().includes(needle) || String(r.phone).includes(needle.replace(/\s/g, ''))));
  }

  function line(r) {
    const i = data.rows.indexOf(r);
    const who = outsider(r) ? 'Si mzazi wa mwanafunzi' : `${kidsOf(r)} · ${classesOf(r)}`;
    let out = `<div class="hj-item"><button type="button" class="hj-line" data-tap="${i}" aria-expanded="${tapped.has(i)}"><span class="nm">${esc(who)}</span><span class="ph">${esc(r.phone || '—')}${r.movedFrom ? ' (mpya)' : ''}</span></button>`;
    if (tapped.has(i)) {
      const acts = r.msisdn ? [
        r.canResend ? `<button class="hj-btn sm" data-act="resend" data-i="${i}">Jaribu tena</button>` : '',
        `<button class="hj-btn sm" data-act="phone" data-i="${i}">Badilisha namba</button>`,
        r.text ? `<button class="hj-btn sm" data-act="copy" data-i="${i}">Nakili ujumbe</button>` : '',
        r.called ? `<span class="hj-tag ok" title="${esc(r.called.by || '')}">Amepigiwa ${esc(when(r.called.at))}</span>` : `<button class="hj-btn sm" data-act="called" data-i="${i}">Nimempigia</button>`,
      ].join('') : `<a class="hj-btn sm" href="../ToSchoolerp/admission.html" target="_blank" rel="noopener">Weka namba (Admissions)</a>`;
      out += `<div class="hj-more">${r.movedFrom ? `<div class="l2">Namba imebadilishwa: zamani ${esc(r.movedFrom)}, sasa ${esc(r.phone)}. Jaribu tena inaenda kwa namba mpya.</div>` : ''}<div class="l2">${esc(r.kind)}${r.at ? ' · ' + esc(when(r.at)) : ''}</div><span class="hj-tag ${TONE[r.code] || ''}">${esc(r.reason)}</span><div class="hj-acts">${acts}</div></div>`;
    }
    return out + '</div>';
  }

  function group(key, title, rows, searching) {
    if (!rows.length) return '';
    const n = shownBy[key] || PAGE;
    const open = openSet.has(key) || (searching && rows.length <= 30);
    return `<details class="hj-grp" data-grp="${key}"${open ? ' open' : ''}><summary>${esc(title)} <b>${num(rows.length)}</b></summary>
      ${open ? rows.slice(0, n).map(line).join('') + (rows.length > n ? `<button class="hj-btn sm" data-more="${key}" type="button">Onyesha zaidi (${num(rows.length - n)})</button>` : '') : ''}</details>`;
  }

  function render() {
    const box = el(); if (!box) return;
    const title = '<i class="fas fa-triangle-exclamation" style="color:#b42318"></i> Hawajapata SMS';
    if (!data) { box.innerHTML = `<div class="hj-sum">${title} <span class="muted">Inapakia…</span></div><div id="hjMsg"></div>`; return; }
    const need = data.rows.filter((r) => r.code !== 'haijulikani').length;
    const unknown = data.rows.length - need;
    const rows = visible(); const searching = Boolean(q.trim());
    const by = {}; for (const r of rows) (by[groupOf(r)] ||= []).push(r);
    const kinds = data.totals.map((t) => t.kind);
    const tot = data.totals.length ? `<details class="hj-grp" data-grp="aina"${openSet.has('aina') ? ' open' : ''}><summary>Kwa aina ya SMS</summary><div class="hj-wrap"><table class="hj-tot"><thead><tr><th>SMS</th><th>Zimefika</th><th>Hazikufika</th><th>Hazijajulikana</th></tr></thead><tbody>${
      data.totals.map((t) => `<tr><td>${esc(t.kind)}</td><td><span class="hj-tag ok">${num(t.delivered)}</span></td><td><span class="hj-tag${t.failed ? ' bad' : ''}">${num(t.failed)}</span></td><td>${num(t.unknown)}</td></tr>`).join('')
    }</tbody></table></div><div class="muted">Kila familia inahesabiwa mara moja kwa kila aina, kwa SMS yake ya mwisho. "Hazijajulikana" si kushindwa.</div></details>` : '';
    const groups = GROUPS.slice(0, 5).map(([k, t]) => group(k, t, by[k] || [], searching)).join('')
      + group('nje', 'Nje ya orodha ya wanafunzi', by.nje || [], searching)
      + group('haijulikani', GROUPS[5][1], by.haijulikani || [], searching);
    box.innerHTML = `<details id="hjMain"${mainOpen ? ' open' : ''}><summary class="hj-sum">${title}
      <span class="hj-line1">Wanahitaji hatua: <b>${num(need)}</b> · Hazijaangaliwa: <b>${num(unknown)}</b></span></summary>
<div id="hjMsg"></div>
<div class="hj-btns">
  <button class="hj-btn main sm" id="hjCheck" type="button">Angalia kama zimefika</button>
  <button class="hj-btn sm" id="hjPhone" type="button">Badilisha namba ya mzazi</button>
  <button class="hj-btn sm" id="hjCsv" type="button">Pakua (CSV)</button>
  <select id="hjDays" aria-label="Muda">${[7, 30, 60, 120].map((d) => `<option value="${d}"${d === days ? ' selected' : ''}>Siku ${d}</option>`).join('')}</select>
</div>
<div class="hj-btns"><input type="search" id="hjQ" placeholder="Tafuta jina la mtoto au namba" value="${esc(q)}">
  <select id="hjKind"><option value="">Aina zote za SMS</option>${kinds.map((k) => `<option${k === kindF ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></div>
${groups || '<div class="muted">Hakuna kwenye orodha hii.</div>'}
${tot}
${data.more ? `<div class="muted">Na wengine ${num(data.more)} (orodha ni ndefu sana; chagua siku chache).</div>` : ''}</details>`;
    wire();
  }

  function wire() {
    const box = el();
    const main = document.getElementById('hjMain');
    main.addEventListener('toggle', () => { mainOpen = main.open; });
    box.querySelectorAll('details[data-grp]').forEach((d) => d.addEventListener('toggle', () => {
      const k = d.dataset.grp; const was = openSet.has(k);
      if (d.open) openSet.add(k); else openSet.delete(k);
      if (d.open !== was && k !== 'aina') render();
    }));
    const dd = document.getElementById('hjDays'); dd.onchange = () => { days = Number(dd.value) || 30; load(); };
    const qi = document.getElementById('hjQ');
    let t = 0;
    qi.oninput = () => { clearTimeout(t); t = setTimeout(() => { q = qi.value; render(); const n = document.getElementById('hjQ'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
    document.getElementById('hjKind').onchange = (e) => { kindF = e.target.value; render(); };
    box.querySelectorAll('[data-more]').forEach((b) => { b.onclick = () => { shownBy[b.dataset.more] = (shownBy[b.dataset.more] || PAGE) + PAGE; render(); }; });
    box.querySelectorAll('[data-tap]').forEach((b) => { b.onclick = () => { const i = +b.dataset.tap; if (tapped.has(i)) tapped.delete(i); else tapped.add(i); render(); }; });
    document.getElementById('hjCheck').onclick = check;
    document.getElementById('hjCsv').onclick = csv;
    document.getElementById('hjPhone').onclick = () => openPhone('');
    box.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => act(b.dataset.act, data.rows[+b.dataset.i], b); });
  }

  function openPhone(old) {
    if (!window.SomapPhoneChange) { msg('Sehemu ya kubadilisha namba haijapakiwa. Pakia ukurasa upya.', 'hj-err'); return; }
    window.SomapPhoneChange.open({ old, schoolId: ctx.schoolId, svc: ctx.svc, onDone: () => load() });
  }

  async function act(kind, r, btn) {
    if (!r || busy) return;
    if (kind === 'phone') { openPhone(r.phone); return; }
    if (kind === 'copy') {
      try { await navigator.clipboard.writeText(r.text); btn.textContent = 'Imenakiliwa ✓'; }
      catch (_) { window.prompt('Nakili ujumbe huu:', r.text); }
      return;
    }
    if (kind === 'called') {
      btn.disabled = true;
      try { await ctx.svc.markCalled(ctx.schoolId, r.msisdn, r.messageId); r.called = { by: ctx.me && ctx.me.email || '', at: Date.now() }; render(); }
      catch (e) { btn.disabled = false; msg(esc(e.message || e), 'hj-err'); }
      return;
    }
    if (kind === 'resend') {
      if (!window.confirm(`Tuma tena SMS ya "${r.kind}" (${kidsOf(r)})?\n\nSMS 1. Kama namba ilibadilishwa, inaenda kwa namba mpya.`)) return;
      busy = true; btn.disabled = true; btn.textContent = 'Inatuma…';
      try {
        const x = await ctx.svc.resend(ctx.schoolId, r.messageId);
        if (x.held) { msg(`Haijatumwa: ${esc(HELD[x.held] || 'jaribu tena baadaye')}.`, 'hj-err'); btn.disabled = false; btn.textContent = 'Jaribu tena'; return; }
        if (x.via === 'kazi' && !x.queued) { msg('Haikupatikana kwenye foleni ya kazi ya likizo: tumia "Kiungo cha familia" kwenye kadi ya Kazi.', 'hj-err'); btn.disabled = false; btn.textContent = 'Jaribu tena'; return; }
        r.canResend = false; r.reason = (x.via === 'kazi' ? 'Imerudishwa kwenye foleni: itatumwa ndani ya dakika 10' : (x.status === 'failed' ? 'Imeshindwa tena' : 'Imetumwa tena: subiri ripoti')) + (x.to && x.to !== r.phone ? ' (kwa namba mpya ' + x.to + ')' : '');
        r.code = 'haijulikani'; render();
      } catch (e) {
        btn.disabled = false; btn.textContent = 'Jaribu tena';
        msg(e && e.code === 'ALREADY_GOT' ? `Namba ${esc(r.phone)} imeshapata ujumbe huu. Haitatumwa mara ya pili.` : esc(e.message || e), 'hj-err');
      } finally { busy = false; }
    }
  }

  async function check() {
    if (busy) return;
    busy = true; const b = document.getElementById('hjCheck'); b.disabled = true;
    const before = Date.now(); let checked = 0; let got = 0; let failed = 0; let err = null;
    try {
      for (let i = 0; i < 400; i++) {
        const r = await ctx.svc.deliveryCheck(ctx.schoolId, before);
        checked += r.checked || 0; got += r.delivered || 0; failed += r.failed || 0;
        b.textContent = `Inaangalia… ${num(checked)} (zimebaki ${num(r.left || 0)})`;
        if (r.error) { err = r.error; break; }
        if (!r.left || !r.checked) break;
      }
    } catch (e) { err = e.message || String(e); }
    busy = false;
    await load();
    msg(`Zimeangaliwa ${num(checked)}: zimefika ${num(got)}, hazikufika ${num(failed)}.` + (err ? ` SwalaSMS: ${esc(err)}` : ''), err ? 'hj-err' : 'hj-note');
  }

  function csv() {
    const S = window.SomapSms; if (!S || !data) return;
    const rows = visible().map((r) => [kidsOf(r), classesOf(r), r.phone || '', r.kind, r.at ? when(r.at) : '', r.reason, r.called ? 'Ndiyo ' + when(r.called.at) : '', r.text || '']);
    const d = new Date(Date.now() + EAT);
    S.downloadText(`hawajapata-sms-${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}.csv`,
      S.toCsv(['Mtoto', 'Darasa', 'Namba', 'SMS', 'Lini', 'Sababu', 'Amepigiwa', 'Ujumbe'], rows));
  }

  async function load() {
    try {
      const r = await ctx.svc.unreached(ctx.schoolId, days);
      data = { rows: r.rows || [], totals: r.totals || [], more: r.more || 0 }; tapped.clear();
      render();
    } catch (e) {
      if (!data) { const box = el(); box.innerHTML = '<h2><i class="fas fa-triangle-exclamation" style="color:#b42318"></i> Hawajapata SMS</h2><div id="hjMsg"></div><button class="hj-btn" id="hjRetry" type="button">Jaribu kupakia tena</button>'; document.getElementById('hjRetry').onclick = load; }
      msg('Imeshindwa kupakia: ' + esc(e.message || e), 'hj-err');
    }
  }

  function mount(c) {
    const box = el(); if (!box || !c || !c.svc) return;
    ctx = c; css(); box.hidden = false; render();
    // The hub opens first; the list follows when the page is quiet.
    (window.requestIdleCallback || ((f) => setTimeout(f, 300)))(load);
  }

  window.SomapHawajapataCard = { mount };
})();
