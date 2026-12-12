/*
 * SoMAp SMS HQ page add-on: "Ratiba za kutuma" (scheduled automatic sends).
 * Per school: on/off switch per kind, daily cap, alert number; every job with its time, state and why it is
 * held; buttons OK / Tuma sasa / Jaribu tena / Futa. Shown only after the page confirmed HQ access.
 */
(function () {
  'use strict';
  const svc = window.SomapSms.create();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = (ms) => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const STATUS = { preparing: 'Inaandaliwa', scheduled: 'Imepangwa', held: 'IMESIMAMISHWA', sending: 'Inatumwa', sent: 'Imetumwa', cancelled: 'Imefutwa' };
  const REASON = { SWITCHED_OFF: 'swichi imezimwa', NO_OK: 'inasubiri OK', OK_LATE: 'OK ilikuja baada ya muda', TEST_NOT_PASSED: 'jaribio halijakamilika', STALE: 'hesabu za zamani', NO_LINKS: 'hakuna viungo', LOW_BALANCE: 'salio halitoshi', OVER_CAP: 'zaidi ya kikomo', DAILY_LIMIT: 'kikomo cha leo', EMPTY: 'hakuna wa kutumiwa' };
  let school = 'socrates-school';

  function mount() {
    if ($('ratibaCard')) return;
    const sec = document.createElement('section');
    sec.className = 'card'; sec.id = 'ratibaCard';
    sec.innerHTML = `<h2><i class="fas fa-clock"></i> Ratiba za kutuma (otomatiki)</h2>
      <p class="small muted">Hakuna kinachotumwa otomatiki mpaka swichi yake iwashwe. Kila kizuizi (hakuna OK, hesabu za zamani, salio, kikomo) kinasimamisha na kukutumia SMS mara moja.</p>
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
    const set = Object.fromEntries((r.settings || []).map((x) => [x.kind, x]));
    $('rtSwitches').innerHTML = r.switches.map((k) => {
      const x = set[k] || {}; const on = Number(x.enabled) === 1;
      return `<div class="row" style="gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line,#e5e7eb);flex-wrap:wrap">
        <b style="min-width:260px">${esc(r.kinds[k].label)}</b>
        <span class="badge ${on ? 'ok' : 'bad'}">${on ? 'IMEWASHWA' : 'IMEZIMWA'}</span>
        <label class="small">Kikomo/siku <input type="number" min="1" max="5000" value="${Number(x.daily_cap || 400)}" data-cap="${k}" style="width:80px"></label>
        <label class="small">Namba ya tahadhari <input value="${esc(x.alert_phone ? '0' + String(x.alert_phone).slice(3) : '0686828732')}" data-phone="${k}" style="width:120px"></label>
        <button class="btn ${on ? 'danger' : ''}" type="button" data-toggle="${k}" data-on="${on ? 1 : 0}">${on ? 'Zima' : 'Washa'}</button></div>`;
    }).join('');
    $('rtSwitches').querySelectorAll('[data-toggle]').forEach((b) => {
      b.onclick = async () => {
        const k = b.dataset.toggle; const turnOn = b.dataset.on !== '1';
        if (turnOn && !confirm(`Washa "${r.kinds[k].label}"? Worker itatuma otomatiki kwa wakati uliopangwa (bado inahitaji OK pale ratiba inapoomba).`)) return;
        try {
          await svc.hq.ratibaSettings({ schoolId: school, kind: k, enabled: turnOn, dailyCap: Number(document.querySelector(`[data-cap="${k}"]`).value), alertPhone: document.querySelector(`[data-phone="${k}"]`).value });
          load();
        } catch (err) { alert(err.message || err); }
      };
    });
    const jobs = r.jobs || [];
    $('rtJobs').innerHTML = jobs.map((j) => {
      const okBtn = j.needs_ok && !j.ok_at && ['preparing', 'scheduled', 'held'].includes(j.status) ? `<button class="btn" data-act="ok" data-id="${j.id}" type="button">OK tuma</button>` : '';
      const now = j.status === 'held' && ['OK_LATE', 'NO_OK'].includes(j.hold_reason) ? `<button class="btn" data-act="send_now" data-id="${j.id}" type="button">Tuma sasa</button>` : '';
      const retry = j.status === 'held' && !['OK_LATE', 'NO_OK'].includes(j.hold_reason) ? `<button class="btn ghost" data-act="retry" data-id="${j.id}" type="button">Jaribu tena</button>` : '';
      const cancel = ['preparing', 'scheduled', 'held'].includes(j.status) ? `<button class="btn ghost" data-act="cancel" data-id="${j.id}" type="button">Futa</button>` : '';
      return `<tr><td><b>${esc(j.title)}</b><div class="small muted">${esc(j.kind)}${j.filter ? ' · ' + esc(j.filter === 'overdue' ? 'wanaodaiwa sasa' : 'wenye salio') : ''}${j.needs_ok ? ` · OK: ${j.ok_at ? esc(when(j.ok_at)) : 'bado'}` : ''}</div></td>
        <td>${esc(when(j.send_at))}</td>
        <td><b>${esc(STATUS[j.status] || j.status)}</b>${j.hold_reason ? `<div class="small" style="color:var(--bad)">${esc(REASON[j.hold_reason] || j.hold_reason)}</div>` : ''}</td>
        <td>${Number(j.sent_count || 0)} / ${Number(j.messages_total || 0)}</td>
        <td>${okBtn}${now}${retry}${cancel}</td></tr>`;
    }).join('') || '<tr><td colspan="5" class="muted">Hakuna ratiba bado.</td></tr>';
    $('rtJobs').querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = async () => {
        const label = { ok: 'Toa OK: itatumwa kwa wakati wake', send_now: 'Tuma SASA', retry: 'Jaribu tena', cancel: 'Futa ratiba hii' }[b.dataset.act];
        if (!confirm(label + '?')) return;
        try { await svc.hq.ratibaDecide({ id: b.dataset.id, action: b.dataset.act }); load(); } catch (err) { alert(err.message || err); }
      };
    });
  }

  // Mount once the HQ page has confirmed access (its #app is shown).
  const timer = setInterval(() => { if ($('app') && !$('app').hidden) { clearInterval(timer); mount(); } }, 500);
})();
