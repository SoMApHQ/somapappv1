/* Ratiba card in the Mawasiliano hub (smshtml/sms.html): automatic SMS sends.
 * School admin or HQ only. Each kind has an on/off switch; once ON the Worker
 * sends by itself at the time shown (no "OK tuma"), with the daily cap and the
 * whole-send balance check. Figures are re-computed by the Worker at send time.
 */
(function () {
  'use strict';
  const REASON = {
    LOW_BALANCE: 'Salio la SMS halitoshi', OVER_CAP: 'Ni zaidi ya kikomo cha siku', DAILY_LIMIT: 'Kikomo cha SMS cha leo kimefika',
    LIVE_LOCKED: 'SMS halisi zimezimwa', NO_SENDER: 'Hakuna jina la mtumaji', NO_FAMILIES: 'Hakuna familia (fungua finance.html mara moja)',
  };
  const STATUS = { scheduled: ['Inasubiri muda', 'warn'], sending: ['Inatuma sasa', 'warn'], done: ['Imetumwa', 'ok'], held: ['Imesimamishwa', 'bad'], cancelled: ['Imesitishwa', ''], failed: ['Imeshindwa', 'bad'] };
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const DAYS = ['Jumapili', 'Jumatatu', 'Jumanne', 'Jumatano', 'Alhamisi', 'Ijumaa', 'Jumamosi'];
  // East Africa Time (UTC+3) whatever the computer's own clock zone is.
  const EAT = 3 * 3600 * 1000;
  const eat = (ms) => new Date(Number(ms) + EAT);
  const pad = (n) => String(n).padStart(2, '0');
  const when = (ms) => {
    if (!ms) return '—';
    const d = eat(ms); const today = eat(Date.now());
    const sameDay = d.getUTCFullYear() === today.getUTCFullYear() && d.getUTCMonth() === today.getUTCMonth() && d.getUTCDate() === today.getUTCDate();
    const time = pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
    return (sameDay ? 'Leo' : DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]) + ', saa ' + time;
  };
  const toInput = (ms) => { const d = eat(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const fromInput = (v) => { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(String(v || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - EAT : null; };
  const ago = (ms) => { if (!ms) return 'bado'; const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `dakika ${Math.max(1, m)} zilizopita` : m < 48 * 60 ? `saa ${Math.round(m / 60)} zilizopita` : `siku ${Math.round(m / 1440)} zilizopita`; };

  let ctx = null; let data = null; let timer = null; let busy = false;

  function css() {
    if (document.getElementById('ratibaCss')) return;
    const st = document.createElement('style'); st.id = 'ratibaCss';
    st.textContent = `
#ratibaCard{border-color:#e9c46a;background:linear-gradient(180deg,rgba(233,196,106,.10),transparent 60%),var(--card)}
#ratibaCard .rt-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline}
#ratibaCard .rt-head h2{margin:0}
#ratibaCard .rt-facts{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 4px}
#ratibaCard .rt-fact{border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12px;color:var(--muted)}
#ratibaCard .rt-fact b{color:var(--ink)}
#ratibaCard .rt-list{display:grid;gap:10px;margin-top:10px}
#ratibaCard .rt-item{border:1px solid var(--line);border-radius:12px;padding:12px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 14px;background:var(--card)}
#ratibaCard .rt-item.on{border-color:#16a34a;box-shadow:inset 4px 0 0 #16a34a}
#ratibaCard .rt-title{font-weight:700}
#ratibaCard .rt-sub{font-size:13px;color:var(--muted);margin-top:3px;line-height:1.5}
#ratibaCard .rt-sub b{color:var(--ink)}
#ratibaCard .rt-row{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
#ratibaCard .rt-row input[type=datetime-local]{width:auto;max-width:230px}
#ratibaCard .rt-row input[type=number]{width:110px}
#ratibaCard .rt-last{grid-column:1/-1;font-size:13px;border-top:1px dashed var(--line);padding-top:8px}
#ratibaCard .rt-sw{position:relative;width:58px;height:30px;border-radius:999px;border:0;background:#9ca3af;cursor:pointer;transition:background .2s}
#ratibaCard .rt-sw::after{content:'';position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:left .2s;box-shadow:0 1px 3px rgba(0,0,0,.3)}
#ratibaCard .rt-sw.on{background:#16a34a}
#ratibaCard .rt-sw.on::after{left:31px}
#ratibaCard .rt-sw:disabled{opacity:.5;cursor:wait}
#ratibaCard .rt-swl{font-size:11px;text-align:center;color:var(--muted);margin-top:2px;font-weight:700}
#ratibaCard .rt-note{font-size:12px;color:var(--muted);margin-top:10px;line-height:1.5}
#ratibaCard .rt-btn{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:5px 10px;font:inherit;font-size:13px;cursor:pointer}
#ratibaCard .rt-btn.gold{background:#e9c46a;border-color:#d4a43c;color:#1f2937;font-weight:700}
#ratibaCard .badge{display:inline-block;border-radius:999px;padding:1px 8px;font-size:12px;border:1px solid var(--line)}
#ratibaCard .badge.ok{background:#dcfce7;color:#166534;border-color:#86efac}
#ratibaCard .badge.warn{background:#fef9c3;color:#854d0e;border-color:#fde047}
#ratibaCard .badge.bad{background:#fee2e2;color:#991b1b;border-color:#fca5a5}
#ratibaCard .rt-err{color:#b91c1c;font-size:13px;margin-top:6px}
@media (max-width:560px){#ratibaCard .rt-item{grid-template-columns:minmax(0,1fr)}}`;
    document.head.appendChild(st);
  }

  function lastLine(j) {
    if (!j) return '<span class="muted">Bado haijatuma.</span>';
    const [label, cls] = STATUS[j.status] || [j.status, ''];
    let t = `<span class="badge ${cls}">${esc(label)}</span> ${esc(when(j.sent_at || j.send_at))}`;
    if (j.status === 'done' || j.status === 'sending') t += ` • zimefika ${num(j.sent_count)}${Number(j.failed_count) ? `, zimeshindwa ${num(j.failed_count)}` : ''} • SMS ${num(j.units_used)}`;
    if (j.status === 'held') t += ` • <b>${esc(REASON[j.hold_reason] || j.hold_reason || '')}</b> <button class="rt-btn gold" data-act="retry" data-id="${esc(j.id)}">Jaribu tena</button> <button class="rt-btn" data-act="cancel" data-id="${esc(j.id)}">Sitisha</button>`;
    if (j.status === 'scheduled') t += ` <button class="rt-btn" data-act="cancel" data-id="${esc(j.id)}">Sitisha hii</button>`;
    return t;
  }

  // Parents' amounts: the Worker compares every copy with Finance by itself (sms-worker/src/amounts.js).
  const WHY = { CLASS_CHANGED: 'class changed', PLAN_CHANGED: 'payment plan changed', FEE_CHANGED: 'fee, discount or instalments changed', CARRY_CHANGED: 'last year\'s debt changed', LEDGER_EMPTY: 'payments removed', NOT_IN_FINANCE: 'no longer in Finance', CHILD_NOT_FOUND: 'no longer in Finance', NOT_REPRODUCED: 'does not agree with Finance', NOT_READ: 'Finance could not be read', NO_COPY: 'no copy' };
  function amountsHtml(fig) {
    if (!fig.checkedOldest) return '';
    const n = Number(fig.needs || 0); const old = Number(fig.old || 0); const good = !n && !old;
    const at = new Date(fig.checkedOldest).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Dar_es_Salaam' });
    const why = Object.entries(fig.needsWhy || {}).sort((a, b) => b[1] - a[1]).map(([k, c]) => `${esc(WHY[k] || k)}: ${num(c)}`).join(' · ');
    return `<div id="rtAmounts" style="border:1px solid ${good ? '#b7e0cc' : '#f3d48b'};background:${good ? '#f0faf5' : '#fff7e6'};border-radius:10px;padding:8px 10px;margin:8px 0;font-size:13px">
      <b>Parents' amounts:</b> ${good ? 'all agree with Finance' : [n ? `<b>${num(n)}</b> need finance.html (${why})` : '', old ? `<b>${num(old)}</b> not checked since yesterday` : ''].filter(Boolean).join(' · ')}. Every child checked since <b>${esc(at)}</b>.
      ${good ? '' : '<div style="margin-top:4px">These families get no fee SMS until you open finance.html once. <a href="../finance.html" target="_blank" rel="noopener">Open finance.html</a></div>'}</div>`;
  }

  function render() {
    const el = document.getElementById('ratibaCard');
    if (!el || !data) return;
    const wallet = ctx.me && ctx.me.wallet ? Number(ctx.me.wallet.balance) : null;
    const fig = data.figures || {};
    el.innerHTML = `
      <div class="rt-head"><h2><i class="fas fa-calendar-check" style="color:#d4a43c"></i> Ratiba — SMS za moja kwa moja</h2>
        <button class="rt-btn" data-act="reload" type="button"><i class="fas fa-rotate"></i> Sasisha</button></div>
      <div class="rt-facts">
        <span class="rt-fact">Mwaka wa ada: <b>${esc(data.year)}</b></span>
        <span class="rt-fact">Familia: <b>${num(data.families)}</b></span>
        <span class="rt-fact">Wanafunzi: <b>${num(data.learners)}</b></span>
        <span class="rt-fact">Takwimu za Finance: <b>${esc(ago(fig.newest))}</b></span>
        ${wallet === null ? '' : `<span class="rt-fact">Salio: <b>SMS ${num(wallet)}</b></span>`}
      </div>
      ${amountsHtml(fig)}
      <div class="rt-list">${(data.items || []).map((it) => {
        const units = it.estimate * (it.kind === 'plan_choice' ? 1 : 2);
        const nextTxt = it.oneOff ? (it.nextAt ? when(it.nextAt) : 'Haijapangwa') : when(it.nextAt);
        return `<div class="rt-item ${it.enabled ? 'on' : ''}" data-kind="${esc(it.kind)}">
          <div><div class="rt-title">${esc(it.label)}</div>
            <div class="rt-sub">Itatuma: <b>${esc(it.enabled ? nextTxt : 'imezimwa')}</b>${it.enabled ? '' : ` (muda: ${esc(nextTxt)})`}<br>
              Familia ≈ <b>${num(it.estimate)}</b> • gharama ≈ <b>SMS ${num(it.estimate)}–${num(units)}</b> • kikomo cha siku: <b>${num(it.dailyCap)}</b>
              ${wallet !== null && units > wallet ? ' • <span class="badge bad">Salio huenda halitoshi</span>' : ''}</div></div>
          <div><button class="rt-sw ${it.enabled ? 'on' : ''}" data-act="toggle" type="button" aria-pressed="${it.enabled}" title="Washa / zima"></button><div class="rt-swl">${it.enabled ? 'IMEWASHWA' : 'IMEZIMWA'}</div></div>
          ${it.oneOff ? `<div class="rt-row"><label class="small">Muda wa kutuma (saa za Tanzania):</label>
            <input type="datetime-local" data-f="next" value="${it.nextAt ? esc(toInput(it.nextAt)) : ''}">
            <button class="rt-btn" data-act="time" type="button">Hifadhi muda</button></div>` : ''}
          <div class="rt-row"><label class="small">Kikomo cha siku (SMS):</label>
            <input type="number" min="1" max="5000" step="1" data-f="cap" value="${esc(it.dailyCap)}">
            <button class="rt-btn" data-act="cap" type="button">Hifadhi kikomo</button></div>
          <div class="rt-last">Mara ya mwisho: ${lastLine(it.last)}</div>
        </div>`;
      }).join('')}</div>
      <div class="rt-err" id="rtErr" hidden></div>
      <div class="rt-note">Ikiwashwa, SMS zinatumwa zenyewe kwa muda ulioonyeshwa. Kiasi cha kila mzazi kinahesabiwa upya wakati wa kutuma kutoka takwimu za finance.html.
        Kila SMS ina kiungo cha <b>maoni</b> kwenda kwa Mkuu wa Fedha. Salio likipungua hakuna kinachotumwa na mkurugenzi anapata SMS inayoonyesha upungufu; baada ya kila utumaji anapata muhtasari.</div>`;
  }

  function showErr(msg) { const e = document.getElementById('rtErr'); if (e) { e.hidden = !msg; e.textContent = msg || ''; } }

  async function load() {
    try {
      data = await ctx.svc.ratibaList(ctx.schoolId);
      render();
    } catch (err) {
      const el = document.getElementById('ratibaCard');
      if (el && !data) el.innerHTML = `<h2><i class="fas fa-calendar-check"></i> Ratiba</h2><div class="rt-err">Imeshindwa kupakia: ${esc(err && err.message || err)}</div><button class="rt-btn" data-act="reload" type="button">Jaribu tena</button>`;
    }
  }

  async function save(it, patch) {
    const body = { kind: it.kind, enabled: it.enabled, dailyCap: it.dailyCap, year: data.year, ...patch };
    await ctx.svc.ratibaSettings(ctx.schoolId, body);
  }

  async function onClick(ev) {
    const b = ev.target.closest('[data-act]');
    if (!b || busy) return;
    const act = b.dataset.act;
    const box = b.closest('.rt-item');
    const it = box && data ? (data.items || []).find((x) => x.kind === box.dataset.kind) : null;
    busy = true; b.disabled = true; showErr('');
    try {
      if (act === 'reload') { await load(); return; }
      if (act === 'toggle' && it) {
        const turnOn = !it.enabled;
        const input = box.querySelector('[data-f="next"]');
        let nextAt;
        if (turnOn && it.oneOff) {
          nextAt = fromInput(input && input.value) || it.nextAt;
          if (!nextAt) { showErr('Weka muda wa kutuma kwanza, kisha washa.'); return; }
          if (nextAt < Date.now() - 60000) { showErr('Muda uliowekwa umeshapita. Weka muda mpya.'); return; }
        }
        const msg = turnOn
          ? `Washa "${it.label}"?\n\nItatuma yenyewe ${it.oneOff ? when(nextAt) : 'kila Ijumaa saa 15:00'} kwa familia takriban ${it.estimate}.\nHakuna kubonyeza tena.`
          : `Zima "${it.label}"? Utumaji uliopangwa utasitishwa.`;
        if (!window.confirm(msg)) return;
        await save(it, turnOn && it.oneOff ? { enabled: true, nextAt } : { enabled: turnOn });
        await load();
        return;
      }
      if (act === 'time' && it) {
        const input = box.querySelector('[data-f="next"]');
        const nextAt = fromInput(input && input.value);
        if (!nextAt) { showErr('Chagua tarehe na saa.'); return; }
        await save(it, { nextAt });
        await load();
        return;
      }
      if (act === 'cap' && it) {
        const input = box.querySelector('[data-f="cap"]');
        const cap = Math.round(Number(input && input.value));
        if (!(cap >= 1 && cap <= 5000)) { showErr('Kikomo kiwe kati ya 1 na 5,000.'); return; }
        if (cap === it.dailyCap) return;
        if (!window.confirm(`Badilisha kikomo cha siku cha "${it.label}" kutoka ${num(it.dailyCap)} kuwa ${num(cap)}?\n\nUkaguzi wa salio na SMS ya salio pungufu vinabaki vilevile.`)) return;
        await save(it, { dailyCap: cap });
        await load();
        return;
      }
      if ((act === 'retry' || act === 'cancel') && b.dataset.id) {
        if (act === 'cancel' && !window.confirm('Sitisha utumaji huu?')) return;
        await ctx.svc.ratibaDecide(ctx.schoolId, { id: b.dataset.id, action: act });
        await load();
      }
    } catch (err) {
      showErr(String(err && err.message || err));
    } finally { busy = false; b.disabled = false; }
  }

  function mount(c) {
    ctx = c;
    const el = document.getElementById('ratibaCard');
    if (!el || !ctx.svc || typeof ctx.svc.ratibaList !== 'function') return;
    css();
    el.hidden = false;
    el.innerHTML = '<h2><i class="fas fa-calendar-check" style="color:#d4a43c"></i> Ratiba</h2><div class="muted">Inapakia…</div>';
    el.addEventListener('click', onClick);
    load();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden && !busy && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#ratibaCard input'))) load(); }, 60000);
  }

  window.SomapRatibaCard = { mount };
})();
