/*
 * SoMAp SMS HQ page add-on: "Ratiba za kutuma" (scheduled automatic sends).
 * Per school: on/off switch per kind, send time, daily cap, alert number; every job with its time, state and why it
 * is held; buttons Jaribu tena / Futa. Fully automatic once a switch is on (same data as the Mawasiliano Ratiba card).
 * Shown only after the page confirmed HQ access.
 */
(function () {
  'use strict';
  const svc = window.SomapSms.create();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = (ms) => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const STATUS = { scheduled: 'Imepangwa', held: 'IMESIMAMISHWA', sending: 'Inatumwa', done: 'Imetumwa', failed: 'Imeshindwa', cancelled: 'Imefutwa' };
  const REASON = { LOW_BALANCE: 'salio halitoshi', OVER_CAP: 'zaidi ya kikomo', DAILY_LIMIT: 'kikomo cha leo', LIVE_LOCKED: 'SMS halisi zimezimwa', NO_SENDER: 'hakuna jina la mtumaji', NO_FAMILIES: 'hakuna familia' };
  const EAT = 3 * 3600 * 1000;
  const pad = (n) => String(n).padStart(2, '0');
  const toInput = (ms) => { if (!ms) return ''; const d = new Date(ms + EAT); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const fromInput = (v) => { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(String(v || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - EAT : null; };
  let school = 'socrates-school';

  function mount() {
    if ($('ratibaCard')) return;
    const sec = document.createElement('section');
    sec.className = 'card'; sec.id = 'ratibaCard';
    sec.innerHTML = `<h2><i class="fas fa-clock"></i> Ratiba za kutuma (otomatiki)</h2>
      <p class="small muted">Hakuna kinachotumwa otomatiki mpaka swichi yake iwashwe. Ikiwashwa inatuma yenyewe; salio au kikomo kikizuia, inasimama na kutuma SMS ya tahadhari mara moja.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap"><label class="f">Shule</label><input id="rtSchool" value="${school}" style="width:240px"><button class="btn ghost" id="rtLoad" type="button">Pakia</button></div>
      <div id="rtSwitches" style="margin-top:10px"></div>
      <div class="tablewrap" style="margin-top:10px"><table><thead><tr><th>Ratiba</th><th>Saa</th><th>Hali</th><th>SMS</th><th></th></tr></thead><tbody id="rtJobs"><tr><td colspan="5" class="muted">—</td></tr></tbody></table></div>`;
    $('app').appendChild(sec);
    $('rtLoad').onclick = () => { school = $('rtSchool').value.trim(); load(); };
    load();
  }

  async function load() {
    let r;
    try { r = await svc.hq.ratiba(school); } catch (err) { $('rtJobs').innerHTML = `<tr><td colspan="5" style="color:var(--bad)">${esc(err.message || err)}</td></tr>`; return; }
    const phone = r.alertPhone ? '0' + String(r.alertPhone).slice(3) : '0686828732';
    $('rtSwitches').innerHTML = `<div class="small muted">Mwaka ${esc(r.year)} · familia ${Number(r.families || 0)} · wanafunzi ${Number(r.learners || 0)}</div>` + (r.items || []).map((it) => {
      const on = it.enabled;
      return `<div class="row" style="gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line,#e5e7eb);flex-wrap:wrap">
        <b style="min-width:260px">${esc(it.label)}</b>
        <span class="badge ${on ? 'ok' : 'bad'}">${on ? 'IMEWASHWA' : 'IMEZIMWA'}</span>
        <span class="small">Itatuma: ${esc(when(it.nextAt))} · ≈ ${Number(it.estimate || 0)}</span>
        ${it.oneOff ? `<input type="datetime-local" data-next="${it.kind}" value="${esc(toInput(it.nextAt))}" style="width:200px">` : ''}
        <label class="small">Kikomo/siku <input type="number" min="1" max="5000" value="${Number(it.dailyCap || 450)}" data-cap="${it.kind}" style="width:80px"></label>
        <label class="small">Namba ya tahadhari <input value="${esc(phone)}" data-phone="${it.kind}" style="width:120px"></label>
        <button class="btn ghost" type="button" data-save="${it.kind}">Hifadhi</button>
        <button class="btn ${on ? 'danger' : ''}" type="button" data-toggle="${it.kind}" data-on="${on ? 1 : 0}">${on ? 'Zima' : 'Washa'}</button></div>`;
    }).join('');
    const put = async (k, enabled) => {
      const it = r.items.find((x) => x.kind === k);
      const body = { schoolId: school, kind: k, enabled, year: r.year, dailyCap: Number(document.querySelector(`[data-cap="${k}"]`).value), alertPhone: document.querySelector(`[data-phone="${k}"]`).value };
      const nx = document.querySelector(`[data-next="${k}"]`);
      if (it.oneOff && nx && nx.value) body.nextAt = fromInput(nx.value);
      await svc.hq.ratibaSettings(body);
    };
    $('rtSwitches').querySelectorAll('[data-toggle],[data-save]').forEach((b) => {
      b.onclick = async () => {
        const k = b.dataset.toggle || b.dataset.save;
        const it = r.items.find((x) => x.kind === k);
        const turnOn = b.dataset.toggle ? b.dataset.on !== '1' : it.enabled;
        if (b.dataset.toggle && turnOn && !confirm(`Washa "${it.label}"? Worker itatuma yenyewe kwa wakati uliopangwa, bila kubonyeza tena.`)) return;
        try { await put(k, turnOn); load(); } catch (err) { alert(err.message || err); }
      };
    });
    const jobs = r.jobs || [];
    $('rtJobs').innerHTML = jobs.map((j) => {
      const retry = j.status === 'held' ? `<button class="btn ghost" data-act="retry" data-id="${esc(j.id)}" type="button">Jaribu tena</button>` : '';
      const cancel = ['scheduled', 'held'].includes(j.status) ? `<button class="btn ghost" data-act="cancel" data-id="${esc(j.id)}" type="button">Futa</button>` : '';
      return `<tr><td><b>${esc(j.title)}</b><div class="small muted">${esc(j.switch_key || j.kind)}</div></td>
        <td>${esc(when(j.send_at))}</td>
        <td><b>${esc(STATUS[j.status] || j.status)}</b>${j.hold_reason ? `<div class="small" style="color:var(--bad)">${esc(REASON[j.hold_reason] || j.hold_reason)}</div>` : ''}</td>
        <td>${Number(j.sent_count || 0)} / ${Number(j.messages_total || 0)}</td>
        <td>${retry}${cancel}</td></tr>`;
    }).join('') || '<tr><td colspan="5" class="muted">Hakuna ratiba bado.</td></tr>';
    $('rtJobs').querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = async () => {
        const label = { retry: 'Jaribu tena', cancel: 'Futa ratiba hii' }[b.dataset.act];
        if (!confirm(label + '?')) return;
        try { await svc.hq.ratibaDecide({ id: b.dataset.id, action: b.dataset.act }); load(); } catch (err) { alert(err.message || err); }
      };
    });
  }

  // Mount once the HQ page has confirmed access (its #app is shown).
  const timer = setInterval(() => { if ($('app') && !$('app').hidden) { clearInterval(timer); mount(); } }, 500);
})();
