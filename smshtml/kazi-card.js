/* "Kazi ya likizo" card in the Mawasiliano hub (smshtml/sms.html). School admin or HQ only.
 * Papers per class and subject with their teacher, status and progress; settings (open day, close day,
 * when answers show, second-SMS delay, stop switch); "Tuma kwa walimu" and "Tuma kwa wazazi".
 * Each button shows the SMS count, the balance and an example before anything is sent. Nothing is sent
 * without a press, except the Worker's second SMS to a teacher (never at night).
 * "Maswali ya mazoezi": the practice question banks (one per book): teacher check by SMS on a press, open/close, questions per test.
 */
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const EAT = 3 * 3600 * 1000;
  const pad = (n) => String(n).padStart(2, '0');
  const toDate = (ms) => { if (!ms) return ''; const d = new Date(Number(ms) + EAT); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const fromDate = (v, endOfDay) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(v || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], endOfDay ? 23 : 0, endOfDay ? 59 : 0) - EAT : 0; };
  const STATUS = { draft: ['Haijatumwa kwa mwalimu', ''], waiting: ['Kwa mwalimu', 'warn'], approved: ['Imeidhinishwa', 'ok'], returned: ['Imerudishwa', 'bad'] };
  let ctx = null; let data = null; let busy = false; let round = '';
  let banks = null; let banksErr = '';
  const picked = new Set();
  const keepOpen = new Set(); // dropdowns the director opened stay open when the card refreshes

  function css() {
    if (document.getElementById('kaziCss')) return;
    const st = document.createElement('style'); st.id = 'kaziCss';
    st.textContent = `
#kaziCard{border-color:#1d4291;background:linear-gradient(180deg,rgba(29,66,145,.07),transparent 60%),var(--card)}
#kaziCard .kz-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center}
#kaziCard .kz-head h2{margin:0}
#kaziCard .kz-facts{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}
#kaziCard .kz-fact{border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:12.5px;color:var(--muted)}
#kaziCard .kz-fact b{color:var(--ink)}
#kaziCard .kz-warn{background:#fff7e6;border:1px solid #f3d48b;border-radius:10px;padding:8px 10px;font-size:13px;margin:8px 0}
#kaziCard .kz-bad{background:#fdecea;border:1px solid #f3b4ad;color:#b42318;border-radius:10px;padding:8px 10px;font-size:13px;margin:8px 0}
#kaziCard .kz-btns{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
#kaziCard .kz-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:10px 14px;font-weight:700;cursor:pointer;color:var(--ink)}
#kaziCard .kz-btn.main{background:#13306b;color:#fff;border-color:#13306b}
#kaziCard .kz-btn:disabled{opacity:.5;cursor:not-allowed}
#kaziCard .kz-row-acts{white-space:nowrap}#kaziCard .kz-btn.sm{padding:5px 9px;font-size:12px;margin:2px}
#kaziCard .kz-link{width:100%;font:12px monospace;padding:6px;margin-top:6px}
#kaziCard .kz-tbl{width:100%;border-collapse:collapse;font-size:13px;margin-top:6px}
#kaziCard .kz-tbl th{text-align:left;color:var(--muted);font-weight:600;border-bottom:1px solid var(--line);padding:6px 4px;white-space:nowrap}
#kaziCard .kz-tbl td{border-bottom:1px dashed var(--line);padding:7px 4px;vertical-align:top}
#kaziCard .kz-wrap{overflow-x:auto}
#kaziCard .kz-chip{display:inline-block;border-radius:999px;padding:2px 8px;font-size:11.5px;font-weight:700;background:#eef0f6;white-space:nowrap}
#kaziCard .kz-chip.ok{background:#e3f4ec;color:#13795b}#kaziCard .kz-chip.warn{background:#fff4d6;color:#8a6412}#kaziCard .kz-chip.bad{background:#fdecea;color:#b42318}
#kaziCard .kz-flag{color:#b42318;font-weight:700}
#kaziCard .kz-set{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-top:8px}
#kaziCard .kz-set label{font-size:12.5px;color:var(--muted);display:flex;flex-direction:column;gap:3px}
#kaziCard .kz-sw{display:flex;align-items:center;gap:8px;font-weight:700}
#kaziCard details{margin-top:10px}#kaziCard .kz-box{border:1px solid var(--line);border-radius:10px;padding:8px 10px}#kaziCard .kz-box>summary{font-weight:600}#kaziCard summary{cursor:pointer;font-weight:700}
#kaziCard .kz-ex{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#f6f7fb;border-radius:8px;padding:8px;margin-top:6px;white-space:pre-wrap;word-break:break-word}
#kaziModal{position:fixed;inset:0;background:rgba(10,26,63,.45);display:flex;align-items:center;justify-content:center;z-index:9999;padding:14px}
#kaziModal .box{background:#fff;color:#18213a;border-radius:16px;max-width:520px;width:100%;padding:18px;box-shadow:0 20px 60px rgba(0,0,0,.3)}
#kaziModal h3{margin:0 0 8px}#kaziModal .row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
#kaziModal button{border-radius:10px;padding:10px 14px;font-weight:700;border:1px solid #ddd;background:#fff;cursor:pointer}
#kaziModal button.go{background:#13306b;color:#fff;border-color:#13306b}
.kz-near{margin:6px 0;font-size:.86rem;padding:6px 9px;border-radius:8px;display:block;max-width:100%}`;
    document.head.appendChild(st);
  }

  function confirmBox(title, html, okText) {
    return new Promise((resolve) => {
      const m = document.createElement('div'); m.id = 'kaziModal';
      m.innerHTML = `<div class="box" role="dialog" aria-modal="true"><h3>${esc(title)}</h3>${html}<div class="row"><button type="button" data-no>Acha</button><button type="button" class="go" data-yes>${esc(okText)}</button></div></div>`;
      document.body.appendChild(m);
      const done = (v) => { m.remove(); resolve(v); };
      m.querySelector('[data-no]').onclick = () => done(false);
      m.querySelector('[data-yes]').onclick = () => done(true);
      m.onclick = (e) => { if (e.target === m) done(false); };
    });
  }

  function render() {
    const el = document.getElementById('kaziCard'); if (!el) return;
    if (!data || !data.round) { el.innerHTML = '<h2><i class="fas fa-book-open" style="color:#1d4291"></i> Kazi ya likizo</h2><div class="muted">Hakuna kazi zilizopakiwa bado.</div><div id="kzBanks"></div><div id="kzNew"></div><div id="kzSch"></div><div id="kzOnyesho"></div><div id="kzReach"></div><div id="kzAcad"></div><div id="kzSchool"></div><div class="kz-bad" id="kzErr" hidden></div>'; paintBanks(); paintAcademic(); return; }
    const d = data; const st = d.settings;
    const real = d.papers.filter((p) => !p.test);
    const ready = real.filter((p) => p.status === 'approved' || p.released || p.noAnswer || p.noTeacher).length;
    const noTeacher = real.filter((p) => p.noTeacher); const two = real.filter((p) => p.twoTeachers);
    const pending = (d.outbox || []).filter((o) => o.status === 'pending' || o.status === 'held' || o.status === 'sending').reduce((t, o) => t + o.n, 0);
    el.innerHTML = `
<div class="kz-head"><h2><i class="fas fa-book-open" style="color:#1d4291"></i> ${esc(d.kindWord || 'Kazi ya likizo')}</h2>
  ${d.rounds.length > 1 ? `<select id="kzRound">${d.rounds.map((r) => `<option value="${esc(r.round)}"${r.round === d.round ? ' selected' : ''}>${esc(r.round)}</option>`).join('')}</select>` : `<span class="muted">${esc(d.round)}</span>`}</div>
<div class="kz-facts">
  <span class="kz-fact">Kazi <b>${real.length}</b></span><span class="kz-fact">Tayari kwa wazazi <b>${ready}</b></span>
  <span class="kz-fact">Familia <b>${num(d.families.sent)}</b> / ${num(d.families.total)} zimetumiwa</span>
  ${d.delivery && d.families.sent ? `<span class="kz-fact">Zimefika <b>${num(d.delivery.delivered)}</b> · hazikufika <b>${num(d.delivery.failed)}</b> · hazijajulikana ${num(d.delivery.unknown)}</span>` : ''}
  <span class="kz-fact">Salio <b>${num(d.balance)}</b> SMS</span>${d.d1 ? `<span class="kz-fact" title="Database: safu zilizosomwa leo (kikomo cha bure ni ${num(d.d1.readLimit)} kwa siku)">Database leo <b>${num(d.d1.reads)}</b> / ${num(d.d1.readLimit)} (${Math.round((d.d1.reads * 100) / (d.d1.readLimit || 1))}%)${d.d1.reads >= 0.7 * d.d1.readLimit ? ' <span class="kz-bad">!</span>' : ''}</span>` : ''}${pending ? `<span class="kz-fact">Zinasubiri kutumwa <b>${pending}</b></span>` : ''}</div>
${st.stopped ? '<div class="kz-bad"><b>Swichi ya kusimamisha iko ON:</b> watoto hawawezi kufungua kazi, na hakuna SMS inayotumwa.</div>' : ''}
${d.night ? '<div class="kz-warn">🌙 Sasa ni usiku (20:30 hadi 07:00). Ukibonyeza, SMS zitaenda sasa hivi; ni bora kusubiri asubuhi.</div>' : ''}
${noTeacher.length ? `<div class="kz-warn">Hakuna mwalimu: ${noTeacher.map((p) => esc(p.cls + ' ' + p.subject)).join(', ')}. Hizi zitaenda kwa wazazi ukibonyeza "Tuma kwa wazazi".</div>` : ''}
${two.length ? `<div class="kz-warn">Walimu wawili: ${two.map((p) => esc(p.cls + ' ' + p.subject)).join(', ')}. Wote wanapata kiungo; yeyote anaweza kuidhinisha.</div>` : ''}
<div class="kz-btns">
  <button class="kz-btn main" data-act="teachers" ${d.teachersToSendNow && !st.stopped ? '' : 'disabled'}>Tuma kwa walimu (${d.teachersToSendNow})</button>
  <button class="kz-btn main" data-act="parents" ${d.families.toSendNow && !st.stopped ? '' : 'disabled'}>Tuma kwa wazazi (${d.families.toSendNow})</button>
  ${pending ? '<button class="kz-btn" data-act="pump">Endelea kutuma</button>' : ''}
  ${d.delivery && d.delivery.unknown ? '<button class="kz-btn" data-act="dlr" title="Inauliza SwalaSMS kila SMS kama imefika">Angalia kama zimefika</button>' : ''}
  <button class="kz-btn" data-act="review" title="Kiungo kimoja cha kusoma tu, chenye majibu, kinaisha baada ya saa 24">Kiungo cha ukaguzi</button>
  <button class="kz-btn" data-act="reload">Onyesha upya</button></div>
<details class="kz-box" data-keep="papers"${keepOpen.has('papers') ? ' open' : ''}><summary>Kazi kwa darasa: <b>${real.length}</b> · Tayari kwa wazazi: <b>${ready}</b></summary>
<div class="kz-wrap"><table class="kz-tbl"><thead><tr><th></th><th>Darasa · Somo</th><th>Mwalimu</th><th>Hali</th><th>Wazazi</th><th>Wamefungua</th><th>Wamemaliza</th><th>Wastani</th><th></th></tr></thead><tbody>
${d.papers.map((p) => { const s = p.noAnswer && p.status === 'waiting' ? ['Mwalimu hajajibu', 'bad'] : STATUS[p.status] || [p.status, ''];
  return `<tr><td><input type="checkbox" data-pick="${esc(p.id)}"${picked.has(p.id) ? ' checked' : ''}${p.test ? ' disabled' : ''} aria-label="Chagua kwa jaribio"></td>
  <td><b>${esc(p.cls)}</b> · ${esc(p.subject)}${p.test ? ' <span class="kz-chip">JARIBIO</span>' : ''}<div class="muted">${p.questions} maswali · alama ${p.totalMarks}${p.scale ? ` × ${p.scale.factor} = ${p.scale.to}` : ''}</div></td>
  <td>${p.noTeacher ? '<span class="kz-flag">Hakuna</span>' : (p.byAcademic ? '<div class="muted">Hakuna mwalimu wa somo: mwalimu wa taaluma</div>' : '') + p.teachers.map((t) => `${esc(t.name)}<div class="muted">${esc(t.phone || 'hana namba')}</div>`).join('')}</td>
  <td><span class="kz-chip ${s[1]}">${esc(s[0])}</span>${p.returnReason ? `<div class="muted">“${esc(p.returnReason)}”</div>` : ''}${p.released ? '<div class="muted">kwa wazazi ✓</div>' : ''}</td>
  <td>${p.sent} / ${p.pupils}</td><td>${p.opened}</td><td>${p.finished}</td><td>${p.average == null ? '–' : p.scale ? `${Math.round(p.average * p.totalMarks / 100)} / ${p.totalMarks} × ${p.scale.factor} = <b>${Math.round(p.average * p.scale.to / 100)} / ${p.scale.to}</b>` : p.average + '%'}</td>
  <td class="kz-row-acts"><button class="kz-btn sm" data-act="look" data-id="${esc(p.id)}" type="button">Angalia</button><button class="kz-btn sm" data-act="sample" data-id="${esc(p.id)}" type="button">Mfano wa PDF</button></td></tr>`; }).join('')}
</tbody></table></div></details>
${(d.failed || []).length ? `<div class="kz-bad"><b>SMS ${d.failed.length} zimeshindwa kutumwa.</b> <button class="kz-btn sm" data-act="retry" type="button">Jaribu tena hizi tu</button>
  <details data-keep="failed"${keepOpen.has('failed') ? ' open' : ''}><summary>Onyesha namba</summary><div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Simu</th><th>Kwa</th><th>Sababu</th></tr></thead><tbody>${d.failed.map((f) => `<tr><td>${esc(f.phone)}</td><td>${f.kind === 'family' ? 'Mzazi' : 'Mwalimu'}</td><td>${esc(f.why || 'haijulikani')}${f.retry ? ` <span class="muted">(jaribio ${f.retry + 1})</span>` : ''}</td></tr>`).join('')}</tbody></table></div></details></div>` : ''}
<div id="kzBanks"></div>
<div id="kzNew"></div><div id="kzSch"></div><div id="kzOnyesho"></div><div id="kzReach"></div><div id="kzAcad"></div><div id="kzSchool"></div>
${d.viewer && d.viewer.academic ? '' : `<details><summary>Kiungo cha familia (tafuta mtoto au namba)</summary><div class="muted">Kiungo cha familia kinadumu mwaka mzima, kwa kazi zote. Tafuta kwa jina la mtoto au namba ya simu. Mzazi akibadilisha namba: hamishia kiungo kwenye namba mpya; kiungo cha zamani kinafungwa, historia ya mtoto inabaki.</div>
  <div class="kz-btns"><input id="kzFamOld" placeholder="Jina la mtoto au namba ya simu" style="max-width:260px"><button class="kz-btn" data-act="famfind" type="button">Tafuta</button>
  <button class="kz-btn" data-act="famnophone" type="button">Watoto wasio na namba</button></div>
  <div id="kzFam"></div></details>`}
<details><summary>Mipangilio</summary><div class="kz-set">
  <label>Siku ya kufungua<input type="date" id="kzOpen" value="${toDate(st.opensAt)}"></label>
  <label>Siku ya kufunga<input type="date" id="kzClose" value="${toDate(st.closesAt)}"></label>
  <label>Majibu sahihi yaonekane<select id="kzShow"><option value="after_close"${st.showAnswers !== 'at_once' ? ' selected' : ''}>Baada ya kufunga</option><option value="at_once"${st.showAnswers === 'at_once' ? ' selected' : ''}>Mara baada ya kutuma</option></select></label>
  <label>SMS ya pili kwa mwalimu baada ya (saa)<input type="number" id="kzRem" min="0.5" max="72" step="0.5" value="${esc(st.reminderHours)}"></label>
  <label class="kz-sw"><input type="checkbox" id="kzStop"${st.stopped ? ' checked' : ''}> Simamisha yote (watoto wasifungue, SMS zisitumwe)</label></div>
  <div class="kz-btns"><button class="kz-btn" data-act="save">Hifadhi mipangilio</button></div></details>
<details><summary>Jaribio kamili</summary><div class="muted">Chagua kazi kwenye jedwali (kisanduku cha kushoto), andika namba ya majaribio. Inapata kiungo cha mwalimu na cha mzazi (watoto wa kubuni).</div>
  <div class="kz-btns"><input id="kzPhone" inputmode="tel" placeholder="Namba ya majaribio" style="max-width:200px"><button class="kz-btn" data-act="test">Tuma jaribio</button></div></details>
<details><summary>Mfano wa ujumbe</summary><div class="kz-ex">${esc(d.examples.teacher)}</div><div class="kz-ex">${esc(d.examples.parent)}</div><div class="kz-ex">${esc(d.examples.parents)}</div></details>
<div class="kz-bad" id="kzErr" hidden></div>`;
    el.querySelectorAll('details[data-keep]').forEach((x) => x.addEventListener('toggle', () => { if (x.open) keepOpen.add(x.dataset.keep); else keepOpen.delete(x.dataset.keep); }));
    paintBanks();
    paintAcademic();
    paintProgress();
  }

  // ---------------------------------------------------------------- the academic teacher (A6) and who pressed send
  let acad = null; let acadAsked = false;
  const when = (ms) => new Date(Number(ms)).toLocaleString('sw-TZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  function paintAcademic() {
    const box = document.getElementById('kzAcad'); if (!box) return;
    const v = (data && data.viewer) || {};
    const presses = (data && data.presses) || [];
    let html = v.academic ? `<div class="kz-warn">Unaona kadi hii kama <b>mwalimu wa taaluma</b>${v.name ? ' (' + esc(v.name) + ')' : ''}. Kila kitufe unachobonyeza kinaandikwa kwa jina lako.</div>` : '';
    html += `<details data-keep="presses"${keepOpen.has('presses') ? ' open' : ''}><summary>Waliobonyeza vitufe vya kutuma (${presses.length})</summary>${presses.length ? '<div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Lini</th><th>Nani</th><th>Nini</th></tr></thead><tbody>' + presses.map((p) => `<tr><td>${esc(when(p.at))}</td><td>${esc(p.by)}</td><td>${esc(p.what)}</td></tr>`).join('') + '</tbody></table></div>' : '<div class="muted">Hakuna bado.</div>'}</details>`;
    if (!v.academic) {
      if (!acadAsked && typeof ctx.svc.kaziAcademic === 'function') { acadAsked = true; ctx.svc.kaziAcademic(ctx.schoolId).then((r) => { acad = r; paintAcademic(); }).catch(() => { acad = { error: true }; paintAcademic(); }); }
      const people = (acad && acad.people) || [];
      html += `<details data-keep="acad"${keepOpen.has('acad') ? ' open' : ''}><summary>Mwalimu wa taaluma (ukurasa wa academic.html)</summary>
  <div class="muted">Mwalimu wa taaluma (teacherType "Academic Teacher" kwenye orodha ya walimu ya mwaka huu) anapata kiungo chake binafsi: anaona kadi hii na "Maendeleo ya watoto" kwenye academic.html, na anaweza kutuma SMS. SoMAp inakagua kila mara kama bado ni mwalimu wa taaluma.</div>
  ${!acad ? '<div class="muted">Inapakia…</div>' : acad.error ? '<div class="kz-bad">Imeshindwa kupakia.</div>' : people.length ? '<div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Mwalimu</th><th>Simu</th><th>Kiungo</th></tr></thead><tbody>' + people.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.hasPhone ? esc(p.phone) : '<span class="kz-flag">hana namba</span>'}</td><td>${p.sentAt ? 'kimetumwa ' + esc(when(p.sentAt)) + (p.views ? ' · amefungua mara ' + p.views : ' · hajafungua') : 'hakijatumwa'}</td></tr>`).join('') + '</tbody></table></div>' : '<div class="kz-warn">Hakuna mwalimu wa taaluma kwenye orodha ya walimu.</div>'}
  ${acad && acad.example ? `<div class="kz-ex">${esc(acad.example)}</div>` : ''}
  <div class="kz-btns"><button class="kz-btn" data-act="acadtest" type="button" ${people.length ? '' : 'disabled'}>Tuma jaribio (namba ya majaribio)</button><button class="kz-btn main" data-act="acadsend" type="button" ${people.some((p) => p.hasPhone && !p.sentAt) ? '' : 'disabled'}>Tuma kiungo kwa mwalimu wa taaluma</button></div></details>`;
    }
    box.innerHTML = html;
    box.querySelectorAll('details[data-keep]').forEach((x) => x.addEventListener('toggle', () => { if (x.open) keepOpen.add(x.dataset.keep); else keepOpen.delete(x.dataset.keep); }));
    paintSchool();
    paintNew(); paintSch(); paintShow(); paintReach();
  }
  // ---------------------------------------------------------------- the school's own settings (A7)
  const KIND_SW = { holiday: 'Likizo', weekend: 'Wikendi', homework: 'Kazi ya nyumbani', practice: 'Zoezi', cat: 'CAT', exam: 'Mtihani' };
  let schoolExtra = [];
  function paintSchool() {
    const box = document.getElementById('kzSchool'); if (!box) return;
    const S = data && data.school; if (!S) { box.innerHTML = ''; return; }
    const classes = [...new Set([...(S.classes || []), ...schoolExtra])];
    const F = S.formats || {};
    const total = (x) => (Number(x.questions) - Number(x.lastCount || 0)) * Number(x.marks) + Number(x.lastCount || 0) * Number(x.lastMarks || 0);
    box.innerHTML = `<details data-keep="school"${keepOpen.has('school') ? ' open' : ''}><summary>Mipangilio ya shule (maneno, usiku, muundo wa karatasi, kutuma kwa yenyewe, kazi ya wikendi)</summary>
  <div class="muted">Haya ni ya shule nzima, kwa kila aina ya kazi. Neno la Kiswahili linaenda kwenye SMS na kadi hii; la Kiingereza kwenye ukurasa wa mtoto, wa mwalimu na PDF. Ukiacha tupu, neno la kawaida linarudi.</div>
  <div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Aina ya kazi</th><th>Kiswahili (SMS)</th><th>English (pages, PDF)</th></tr></thead><tbody>${(S.kinds || []).map((k) => `<tr><td>${esc(KIND_SW[k] || k)}</td><td><input data-w="${k}" data-l="sw" maxlength="30" value="${esc(S.words[k].sw)}"></td><td><input data-w="${k}" data-l="en" maxlength="30" value="${esc(S.words[k].en)}"></td></tr>`).join('')}</tbody></table></div>
  <div class="kz-set"><label>Usiku unaanza saa<input type="time" id="kzNightFrom" value="${esc(S.night.from)}"></label><label>Usiku unaisha saa<input type="time" id="kzNightTo" value="${esc(S.night.to)}"></label></div>
  <div class="muted">Usiku hakuna SMS inayotumwa yenyewe, na vitufe vinaonya.</div>
  <div class="muted" style="margin-top:8px"><b>Muundo wa karatasi kwa kila darasa</b> (karatasi mpya): maswali yote, alama za kila swali, maswali ya mwisho yenye alama zaidi, na "kati ya" (mfano 50 inaonyeshwa kati ya 100). Karatasi ambazo watoto wameshazifanya hazibadiliki.</div>
  <div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Darasa</th><th>Maswali</th><th>Alama kila swali</th><th>Maswali ya mwisho</th><th>Alama zake</th><th>Kati ya</th><th>Jumla</th><th></th></tr></thead><tbody>${classes.map((c) => { const x = F[c] || {}; const has = Boolean(F[c]); return `<tr data-fc="${esc(c)}"><td>${esc(c)}</td><td><input type="number" min="1" max="200" data-f="questions" value="${has ? esc(x.questions) : ''}" style="width:64px"></td><td><input type="number" min="0.25" step="0.25" data-f="marks" value="${has ? esc(x.marks) : ''}" style="width:64px"></td><td><input type="number" min="0" data-f="lastCount" value="${has ? esc(x.lastCount) : ''}" style="width:64px"></td><td><input type="number" min="0.25" step="0.25" data-f="lastMarks" value="${has ? esc(x.lastMarks || '') : ''}" style="width:64px"></td><td><input type="number" min="0" data-f="outOf" value="${has && x.outOf ? esc(x.outOf) : ''}" style="width:70px"></td><td>${has ? esc(total(x)) : '<span class="muted">kama kitabu</span>'}</td><td>${has ? '<label class="kz-sw"><input type="checkbox" data-f="remove"> ondoa</label>' : ''}</td></tr>`; }).join('')}</tbody></table></div>
  <div class="kz-btns"><input id="kzAddCls" placeholder="Darasa jingine (mfano Class 2)" style="max-width:220px"><button class="kz-btn" data-act="schooladd" type="button">Ongeza darasa</button></div>
  <div class="kz-set" style="margin-top:8px"><label class="kz-sw"><input type="checkbox" id="kzAutoOn"${S.auto.on ? ' checked' : ''}> Tuma kwa wazazi kwa yenyewe</label><label>Saa<input type="time" id="kzAutoHour" value="${esc(S.auto.hour)}"></label></div>
  <div class="muted">Ikiwa ON: kila siku saa hiyo, kazi zilizoidhinishwa na mwalimu, au ambazo mwalimu hakujibu baada ya SMS ya pili, zinaenda kwa wazazi bila kubonyeza. Kazi iliyorudishwa haiendi kamwe. Familia iliyokwisha pata SMS ya darasa hilo haipati tena. Inaanza OFF.</div>
  ${S.friday ? (() => { const Fr = S.friday; const DAYS = ['Jumapili', 'Jumatatu', 'Jumanne', 'Jumatano', 'Alhamisi', 'Ijumaa', 'Jumamosi']; return `
  <div class="kz-set" style="margin-top:8px"><label class="kz-sw"><input type="checkbox" id="kzFriOn"${Fr.on ? ' checked' : ''}> Kazi ya wikendi kwa yenyewe</label>
    <label>Siku<select id="kzFriDay" class="sel">${DAYS.map((d, i) => `<option value="${i}"${Number(Fr.day) === i ? ' selected' : ''}>${d}</option>`).join('')}</select></label>
    <label>Walimu wanaulizwa saa<input type="time" id="kzFriAsk" value="${esc(Fr.askHour)}"></label>
    <label>Kwa wazazi saa<input type="time" id="kzFriHour" value="${esc(Fr.hour)}"></label>
    <label>Wazi kwa saa<input type="number" id="kzFriClose" min="1" max="168" value="${esc(Fr.closeHours)}" style="width:70px"></label>
    <label>Maswali<input type="number" id="kzFriQ" min="1" max="60" value="${esc(Fr.questions)}" style="width:70px"></label></div>
  <div class="muted">Ikiwa ON: siku hiyo, saa ya walimu, SoMAp inatengeneza kazi ya kila darasa na somo lenye kitabu, kutoka mada ya wiki hii kwenye mpango (scheme), na kumtumia mwalimu SMS. Mwalimu anakubali, au anasema Hapana na kuchagua moja ya mada 3 nyingine, au kuandika mada ya kitabu. Asipojibu: SMS ya pili, kisha chaguo la kwanza linaenda. Saa ya wazazi: SMS moja kwa kila familia. Inaanza OFF.</div>`; })() : ''}
  <div class="kz-btns"><button class="kz-btn main" data-act="schoolsave" type="button">Hifadhi mipangilio ya shule</button></div>
  ${S.updatedAt ? `<div class="muted">Imebadilishwa mwisho: ${esc(when(S.updatedAt))}${S.updatedBy ? ' na ' + esc(S.updatedBy) : ''}</div>` : ''}</details>`;
    box.querySelectorAll('details[data-keep]').forEach((x) => x.addEventListener('toggle', () => { if (x.open) keepOpen.add(x.dataset.keep); else keepOpen.delete(x.dataset.keep); }));
  }
  // ---------------------------------------------------------------- the scheme of the year (Part B 4): who has not confirmed, books missing, one press
  let sch = null; let schAsked = false;
  function paintSch() {
    const box = document.getElementById('kzSch'); if (!box) return;
    const open = keepOpen.has('sch');
    if (open && !schAsked && typeof ctx.svc.schemes === 'function') { schAsked = true; ctx.svc.schemes(ctx.schoolId).then((r) => { sch = r; paintSch(); }).catch((e) => { sch = { error: (e && e.message) || String(e) }; paintSch(); }); }
    const calWord = (c) => c.state === 'confirmed' ? 'imethibitishwa' : c.state === 'late' ? 'haikuthibitishwa kwa wakati: kalenda ya nchi inatumika' : 'bado haijathibitishwa' + (c.due ? ' (mwisho ' + esc(c.due.day) + ')' : '');
    const body = !open ? '' : !sch ? '<div class="muted">Inapakia…</div>' : sch.error ? `<div class="kz-bad">${esc(sch.error)}</div>` : `
  <div class="muted">Kalenda ya shule ${sch.year}: <b>${calWord(sch.calendar)}</b>. Mpango (scheme) unatumwa kwa walimu baada ya kalenda kuthibitishwa: kila mwalimu anapata SMS moja yenye kiungo chake (mada na mada ndogo za kila wiki, anathibitisha au anahamisha, anapakua PDF).</div>
  <div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Darasa na somo</th><th>Mwalimu</th><th>Mpango</th></tr></thead><tbody>${sch.schemes.map((s) => `<tr><td>${esc(s.cls)} ${esc(s.subject)}</td><td>${esc(s.teachers.join(', ') || '—')}</td><td>${s.status === 'confirmed' ? '<b style="color:#1f7a45">amethibitisha</b>' : '<span class="kz-flag">' + (s.status === 'moved' ? 'amebadilisha, hajathibitisha' : 'hajathibitisha') + '</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Hakuna kitabu chenye mpango bado.</td></tr>'}</tbody></table></div>
  ${sch.missing.length ? `<div class="kz-warn">Hakuna kitabu: ${sch.missing.map((m) => esc(m.cls + ' ' + m.subject + (m.teachers.length ? ' (' + m.teachers.join(', ') + ')' : ''))).join('; ')}. Wakibonyeza, walimu hawa wanaambiwa, nawe unapata SMS moja yenye kiungo cha kupakia.</div>` : ''}
  <div class="kz-btns"><button class="kz-btn main" id="schSend" type="button"${sch.canSend ? '' : ' disabled'}>Tuma mpango kwa walimu (${sch.notConfirmed.length})</button></div>`;
    box.innerHTML = `<details data-keep="sch"${open ? ' open' : ''}><summary>Mpango wa masomo (scheme) ${sch && sch.year ? sch.year : ''}</summary>${body}</details>`;
    box.querySelector('details').addEventListener('toggle', (e) => { if (e.target.open) keepOpen.add('sch'); else keepOpen.delete('sch'); if (e.target.open && !sch) paintSch(); });
    const b = document.getElementById('schSend');
    if (b) b.onclick = () => {
      if (!confirm('Tuma mpango (scheme) kwa walimu ' + sch.notConfirmed.length + ' ambao hawajathibitisha? Kila mwalimu anapata SMS moja tu.')) return;
      b.disabled = true;
      ctx.svc.schemesSend(ctx.schoolId).then((r) => { say('Zimepangwa SMS ' + r.queued + ' (walimu ' + r.teachers + ', vitabu visivyokuwepo ' + r.missing + ').'); schAsked = false; sch = null; paintSch(); })
        .catch((e) => { b.disabled = false; showErr((e && e.message) || 'Haikuwezekana. Jaribu tena.'); });
    };
  }

  // ---------------------------------------------------------------- "Onyesho" (item 8): one book from its contents to the weekend homework
  let sh = null; let shAsked = false; let shBank = ''; let shDate = ''; const shTick = new Set(); let shSent = null;
  function loadShow() {
    shAsked = true; sh = sh && !sh.error ? { ...sh, loading: true } : null; paintShow();
    ctx.svc.show(ctx.schoolId, shBank, shDate).then((r) => { sh = r; paintShow(); }).catch((e) => { sh = { error: (e && e.message) || String(e) }; paintShow(); });
  }
  function paintShow() {
    const box = document.getElementById('kzOnyesho'); if (!box) return;
    const open = keepOpen.has('show');
    if (open && !shAsked && typeof ctx.svc.show === 'function') loadShow();
    const KW = { exam: 'mitihani', holiday: 'likizo', break: 'mapumziko', revision: 'marudio' };
    let body = '';
    if (open) {
      if (!sh) body = '<div class="muted">Inapakia…</div>';
      else if (sh.error) body = `<div class="kz-bad">${esc(sh.error)}</div>`;
      else {
        const B = sh.bank;
        body = `<div class="muted">Chagua kitabu na siku: unaona yaliyomo ya kitabu, mpango wa wiki kwa wiki, kinachoingia kwenye lesson plan na notes siku hiyo, na kazi ya wikendi ya wiki hiyo. Jaribio linatumwa kwa namba ya majaribio tu (${esc(sh.testPhone || '')}).</div>
  <div class="kz-set"><label>Kitabu<select id="shBank" class="sel"><option value="">Chagua…</option>${sh.banks.map((b) => `<option value="${esc(b.id)}"${B && B.id === b.id ? ' selected' : ''}>${esc(b.cls + ' ' + b.subject)}</option>`).join('')}</select></label>
    <label>Siku<input type="date" id="shDate" value="${esc(sh.day || shDate || '')}"></label><button class="kz-btn" id="shGo" type="button">Onyesha</button></div>`;
        if (B) {
          body += `<h4 style="margin:12px 0 4px">1. Yaliyomo ya kitabu (${esc(B.cls + ' ' + B.subject)})</h4>${sh.toc.length ? `<ol class="muted" style="margin:0;padding-left:20px">${sh.toc.map((x) => `<li style="${Number(x.level) > 1 ? 'margin-left:14px' : 'font-weight:600'}">${esc((x.chapter ? x.chapter + ' · ' : '') + x.title)}${x.page ? ' <span class="muted">(uk. ' + esc(x.page) + ')</span>' : ''}</li>`).join('')}</ol>` : `<div class="kz-warn">Msomaji bado anaandaa yaliyomo na maelezo ya kitabu hiki (mada ${B.notes}/${B.topics} zina maelezo).</div>`}
  <h4 style="margin:12px 0 4px">2. Mpango (scheme) ${sh.scheme.status === 'confirmed' ? '· umethibitishwa' + (sh.scheme.confirmedBy ? ' na ' + esc(sh.scheme.confirmedBy) : '') : '· rasimu'}</h4>
  <div class="kz-wrap" style="max-height:260px;overflow:auto"><table class="kz-tbl"><thead><tr><th>Wiki ya</th><th>Mada</th><th>Mada ndogo</th></tr></thead><tbody>${sh.scheme.weeks.map((w) => `<tr${w.now ? ' style="background:#fff7d6;font-weight:600"' : ''}><td>${esc(w.week)}</td><td>${w.kind === 'teach' ? esc(w.topic || '—') : '<i>' + esc(KW[w.kind] || w.kind) + '</i>'}</td><td>${esc(w.sub || '')}</td></tr>`).join('')}</tbody></table></div>
  <h4 style="margin:12px 0 4px">3. Siku ${esc(sh.day)}: lesson plan na notes</h4>${sh.fill && sh.fill.found ? `<div>Kisanduku cha Topic kwenye lesson plan kinapata: <b>${esc(sh.fill.topic + (sh.fill.subtopic && sh.fill.subtopic !== sh.fill.topic ? ': ' + sh.fill.subtopic : ''))}</b></div>${sh.fill.notes && sh.fill.notes.text ? `<details><summary>Notes kutoka kitabu (${esc(B.language === 'sw' ? 'Kiswahili' : 'English')})</summary><div style="white-space:pre-wrap">${esc(sh.fill.notes.text)}</div>${(sh.fill.notes.pics || []).map((p) => `<img src="${esc(p.url)}" alt="" style="max-width:160px;max-height:140px;margin:4px;background:#fff">`).join('')}</details>` : '<div class="muted">Notes za mada hii bado (msomaji anaziandaa).</div>'}` : `<div class="muted">Hakuna mada siku hii (${esc((sh.fill && sh.fill.why) || '')}).</div>`}
  <h4 style="margin:12px 0 4px">4. Kazi ya wikendi (${esc(sh.friday.day)})</h4>${sh.friday.first ? `<div>Chaguo la kwanza: <b>${esc(sh.friday.first)}</b>${sh.friday.thisWeek ? ' (mada ya wiki hii)' : ''} · maswali ${sh.friday.questions}</div><div class="muted">Mwalimu akisema Hapana: ${sh.friday.choices.map(esc).join(' · ') || 'hakuna mada nyingine bado'} · au anaandika mada.</div>` : `<div class="muted">Hakuna kazi ya wikendi wiki hiyo (${esc(sh.friday.skipped)}).</div>`}
  <div class="kz-set" style="margin-top:8px"><span class="muted">Vitabu vya jaribio:</span>${sh.banks.map((b) => `<label class="kz-sw"><input type="checkbox" data-shb="${esc(b.id)}"${shTick.has(b.id) || b.id === B.id ? ' checked' : ''}> ${esc(b.cls + ' ' + b.subject)}</label>`).join('')}</div>
  <div class="kz-btns"><button class="kz-btn main" id="shTest" type="button">Tuma jaribio kwa ${esc(sh.testPhone || '')}</button></div>
  ${shSent ? `<div class="kz-warn">Jaribio limetumwa (SMS kwa ${esc(shSent.phone)} tu): <a href="${esc(shSent.teacherUrl)}" target="_blank" rel="noopener">ukurasa wa mwalimu</a> · <a href="${esc(shSent.familyUrl)}" target="_blank" rel="noopener">ukurasa wa mzazi</a></div>` : ''}`;
        }
        if (sh.loading) body += '<div class="muted">Inapakia…</div>';
      }
    }
    box.innerHTML = `<details data-keep="show"${open ? ' open' : ''}><summary>Onyesho: kitabu hadi kazi ya wikendi</summary>${body}</details>`;
    box.querySelector('details').addEventListener('toggle', (e) => { if (e.target.open) keepOpen.add('show'); else keepOpen.delete('show'); if (e.target.open && !sh) paintShow(); });
    const go = document.getElementById('shGo');
    if (go) go.onclick = () => { shBank = document.getElementById('shBank').value; shDate = document.getElementById('shDate').value; shSent = null; loadShow(); };
    box.querySelectorAll('input[data-shb]').forEach((c) => { c.onchange = () => { if (c.checked) shTick.add(c.dataset.shb); else shTick.delete(c.dataset.shb); }; if (c.checked) shTick.add(c.dataset.shb); });
    const tb = document.getElementById('shTest');
    if (tb) tb.onclick = async () => {
      const ids = [...shTick]; if (!ids.length) return showErr('Chagua kitabu.');
      if (!(await confirmBox('Tuma jaribio', `<p>Kazi ya wikendi ya vitabu ${ids.length} kama JARIBIO. SMS 2 (mwalimu na mzazi) kwa <b>${esc(sh.testPhone)}</b> tu. Hakuna mwalimu wala mzazi mwingine anayepata.</p>`, 'Tuma jaribio'))) return;
      tb.disabled = true;
      try { shSent = await ctx.svc.showTest(ctx.schoolId, ids, shDate || sh.day); say('Jaribio limetumwa kwa ' + shSent.phone + ' tu.'); } catch (e) { showErr((e && e.message) || 'Haikuwezekana.'); }
      tb.disabled = false; paintShow();
    };
  }

  // ---------------------------------------------------------------- Why some parents never get our SMS (director, 1 Jan 2027)
  // 1. What SwalaSMS said about the last 30 days (counts only, asked by the audit; nothing is sent), with 5 SwalaSMS ids of
  //    each failing network to copy. 2. "Hawajafungua na hatujui kama SMS imefika": copy the link, "Nimempigia", and one
  //    "Tuma kumbusho" that only the director presses (never to a phone whose SMS failed twice).
  let au = null; let auAsked = false; let un = null; let unAsked = '';
  const cnt = (o) => `${num(o.delivered)} / ${num(o.failed)} / ${num(o.unknown)}`;
  function auTable(title, obj, school) {
    const keys = Object.keys(obj || {}).sort((a, b) => (obj[b].sms - obj[a].sms));
    return `<h4 style="margin:10px 0 4px">${esc(title)}</h4><div class="kz-wrap"><table class="kz-tbl"><thead><tr><th></th><th>Simu</th><th>SMS: zimefika / hazikufika / hazijulikani</th>${school ? '<th>Shule nzima: zimefika / hazikufika / hazijulikani</th>' : ''}</tr></thead><tbody>${keys.map((k) => `<tr><td>${esc(k)}</td><td>${num(obj[k].phones)}</td><td>${cnt(obj[k])}</td>${school ? `<td>${school[k] ? cnt(school[k]) : '—'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  }
  function paintReach() {
    const box = document.getElementById('kzReach'); if (!box) return;
    if (data && data.viewer && data.viewer.academic) { box.innerHTML = ''; return; } // the director's and admin's only
    const openA = keepOpen.has('audit'); const openU = keepOpen.has('unopened');
    if (openA && !auAsked && typeof ctx.svc.smsAudit === 'function') { auAsked = true; ctx.svc.smsAudit(ctx.schoolId).then((r) => { au = r; paintReach(); }).catch((e) => { au = { error: (e && e.message) || String(e) }; paintReach(); }); }
    if (openU && round && unAsked !== round && typeof ctx.svc.kaziUnopened === 'function') { unAsked = round; un = null; ctx.svc.kaziUnopened(ctx.schoolId, round).then((r) => { un = r; paintReach(); }).catch((e) => { un = { error: (e && e.message) || String(e) }; paintReach(); }); }
    let a = '';
    if (openA) {
      const S = au && au.summary;
      if (!au) a = '<div class="muted">Inapakia…</div>';
      else if (au.error) a = `<div class="kz-bad">${esc(au.error)}</div>`;
      else if (!S) a = '<div class="muted">Bado haijaangaliwa.</div>';
      else {
        const P = S.phones;
        a = `<div class="muted">Siku ${S.days} hadi ${esc(when(S.at))}. Simu za familia ambazo SMS ya kazi (${esc(S.round || '')}) haijulikani kama ilifika: <b>${num(P.total)}</b> (hazikufika mara mbili ${num(P.failed2)}, hazikufika ${num(P.failed)}, hazijulikani ${num(P.unknown)}). SwalaSMS imejibu kuhusu SMS ${num(S.asked)} kati ya ${num(S.total)}. Hakuna SMS iliyotumwa.</div>
  <div>Hazijapata SMS yoyote ya shule kwa siku ${S.days}: <b>${num(P.neverAny)}</b> · zimepata nyingine: <b>${num(P.gotOthers)}</b>${P.undeliverableChecked ? ` · SwalaSMS inasema haziwezi kufikiwa: <b>${num(P.undeliverable)}</b> kati ya ${num(P.undeliverableChecked)}` : ''}</div>
  <h4 style="margin:10px 0 4px">Kwa mtandao (simu)</h4><div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Mtandao</th><th>Simu</th><th>Hazijapata yoyote</th><th>Zimepata nyingine</th><th>Haziwezi kufikiwa</th></tr></thead><tbody>${Object.keys(S.byNetwork).sort((x, y) => S.byNetwork[y].phones - S.byNetwork[x].phones).map((k) => { const n = S.byNetwork[k]; return `<tr><td>${esc(k)}</td><td>${num(n.phones)}</td><td>${num(n.neverAny)}</td><td>${num(n.gotOthers)}</td><td>${num(n.undeliverable)}</td></tr>`; }).join('')}</tbody></table></div>
  ${auTable('SMS kwa mtandao', S.sms.network, S.school.network)}${auTable('Na kiungo / bila kiungo', S.sms.link, S.school.link)}${auTable('Jina la mtumaji', S.sms.sender, S.school.sender)}
  <h4 style="margin:10px 0 4px">Namba za SMS (SwalaSMS) za kuwapa SwalaSMS</h4>${Object.keys(S.ids).length ? Object.keys(S.ids).map((k) => `<div style="margin:4px 0"><b>${esc(k)}</b> <button class="kz-btn" type="button" data-act="copyids" data-v="${esc(S.ids[k].map((x) => x.id).join('\n'))}">Nakili zote 5</button><div class="muted" style="font-family:monospace;font-size:12px">${S.ids[k].map((x) => `<div>${esc(x.id)} <span>(${esc(when(x.at))})</span> <button class="kz-btn" type="button" data-act="copyids" data-v="${esc(x.id)}" style="padding:1px 6px">Nakili</button></div>`).join('')}</div></div>`).join('') : '<div class="muted">Hakuna SMS iliyoshindwa yenye namba ya SwalaSMS.</div>'}`;
      }
    }
    let u = '';
    if (openU) {
      if (!round) u = '<div class="muted">Chagua kundi la kazi.</div>';
      else if (!un) u = '<div class="muted">Inapakia…</div>';
      else if (un.error) u = `<div class="kz-bad">${esc(un.error)}</div>`;
      else {
        const acad = data && data.viewer && data.viewer.academic;
        u = `<div class="muted">Familia ambazo hazijafungua kiungo cha kazi, na SMS yao haijulikani kama ilifika. "Tuma kumbusho" haliendi kwa simu ambayo SMS ilishindwa mara mbili, wala mara mbili kwa siku moja.</div>
  ${acad ? '' : `<div class="kz-btns"><button class="kz-btn main" type="button" data-act="uremind"${un.canRemind ? '' : ' disabled'}>Tuma kumbusho (${num(un.canRemind)})</button></div>`}
  <div class="kz-wrap" style="max-height:420px;overflow:auto"><table class="kz-tbl"><thead><tr><th>Mtoto</th><th>Simu</th><th>SMS</th><th></th></tr></thead><tbody>${un.rows.map((r) => `<tr><td>${r.children.map((c) => esc(c.name) + ' <span class="muted">' + esc(c.cls) + '</span>').join('<br>')}</td><td>${esc(r.phone)}</td><td>${esc(r.word)}${r.why ? ' <span class="muted">(' + esc(r.why) + ')</span>' : ''}${r.remindedAt ? '<br><span class="muted">Kumbusho: ' + esc(when(r.remindedAt)) + '</span>' : ''}</td><td style="white-space:nowrap"><button class="kz-btn" type="button" data-act="ucopy" data-v="${esc(r.url)}">Nakili kiungo</button> ${r.called ? `<span class="muted">Umempigia ${esc(when(r.called.at))}</span>` : `<button class="kz-btn" type="button" data-act="ucall" data-m="${esc(r.msisdn)}">Nimempigia</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Hakuna.</td></tr>'}</tbody></table></div>`;
      }
    }
    box.innerHTML = `<details data-keep="audit"${openA ? ' open' : ''}><summary>Kwa nini SMS hazifiki (siku 30, hesabu tu)</summary>${a}</details>
  <details data-keep="unopened"${openU ? ' open' : ''}><summary>Hawajafungua na hatujui kama SMS imefika${un && un.rows ? ' (' + num(un.rows.length) + ')' : ''}</summary>${u}</details>`;
    box.querySelectorAll('details').forEach((d) => d.addEventListener('toggle', (e) => { const k = e.target.dataset.keep; if (e.target.open) keepOpen.add(k); else keepOpen.delete(k); if (e.target.open && ((k === 'audit' && !auAsked) || (k === 'unopened' && unAsked !== round))) paintReach(); }));
  }
  async function reachAct(act, b) {
    if (act === 'copyids' || act === 'ucopy') {
      let ok = false; try { await navigator.clipboard.writeText(b.dataset.v); ok = true; } catch (_) {}
      if (ok) say(act === 'ucopy' ? 'Kiungo kimenakiliwa.' : 'Namba zimenakiliwa.'); else showErr('Haikunakili: nakili mwenyewe: ' + b.dataset.v);
      return;
    }
    if (act === 'ucall') {
      b.disabled = true;
      try { await ctx.svc.markCalled(ctx.schoolId, b.dataset.m, null); say('Imehifadhiwa: umempigia.'); unAsked = ''; paintReach(); } catch (e) { b.disabled = false; showErr((e && e.message) || 'Haikuwezekana.'); }
      return;
    }
    if (act === 'uremind') {
      const n = un ? un.canRemind : 0;
      const ex = un && un.rows[0];
      if (!(await confirmBox('Tuma kumbusho', `<p>Kumbusho <b>${num(n)}</b> (SMS moja kila familia) kwa familia ambazo hazijafungua kiungo. Simu ambazo SMS ilishindwa mara mbili hazitumiwi. Salio: <b>${num(data && data.balance)}</b> SMS.</p>${ex ? '<p class="muted">Inaanza na: "Kumbusho. ... bado haijafunguliwa. Fungua hapa: (kiungo cha familia)"</p>' : ''}`, 'Tuma kumbusho'))) return;
      b.disabled = true;
      try {
        const r = await ctx.svc.kaziRemind(ctx.schoolId, round);
        say(`Kumbusho ${num(r.queued)} zimepangwa${r.failedTwice ? ', ' + num(r.failedTwice) + ' hazitumwi (zilishindwa mara mbili)' : ''}${r.today ? ', ' + num(r.today) + ' zilishapata leo' : ''}.`);
        if (r.queued) await pumpAll();
      } catch (e) { showErr((e && e.message) || 'Haikuwezekana.'); }
      b.disabled = false; unAsked = ''; paintReach();
    }
  }

  // ---------------------------------------------------------------- "Kazi mpya" (A8): homework on any day
  let nw = null; let nwAsked = false;
  const toLocal = (ms) => { const d = new Date(ms + 3 * 3600 * 1000); return d.toISOString().slice(0, 16); };
  const fromLocal = (v) => (v ? Date.parse(v + ':00+03:00') : 0);
  function paintNew() {
    const box = document.getElementById('kzNew'); if (!box) return;
    const open = keepOpen.has('new');
    if (open && !nwAsked && typeof ctx.svc.kaziNewOptions === 'function') { nwAsked = true; ctx.svc.kaziNewOptions(ctx.schoolId).then((r) => { nw = r; paintNew(); }).catch((e) => { nw = { error: (e && e.message) || String(e) }; paintNew(); }); }
    const day = 86400000; const now = (nw && nw.now) || Date.now();
    const body = !open ? '' : !nw ? '<div class="muted">Inapakia…</div>' : nw.error ? `<div class="kz-bad">${esc(nw.error)}</div>` : `
  <div class="muted">Chagua aina ya kazi, siku na saa, kisha kwa kila darasa na somo: mada za kitabu au karatasi iliyo tayari. SoMAp inatengeneza RASIMU tu (hakuna SMS). Kisha "Tuma kwa walimu", walimu wanaidhinisha, na wazazi wanapata kwenye kiungo kilekile.</div>
  <div class="kz-set"><label>Aina<select id="nwKind">${nw.kinds.map((k) => `<option value="${k.kind}">${esc(k.word)}</option>`).join('')}</select></label>
    <label>Kufungua<input type="datetime-local" id="nwOpen" value="${toLocal(now + 3600000 - (now % 3600000))}"></label>
    <label>Kufunga<input type="datetime-local" id="nwClose" value="${toLocal(now + 3 * day - (now % 3600000))}"></label></div>
  <div class="kz-wrap"><table class="kz-tbl"><thead><tr><th></th><th>Darasa na somo (kitabu)</th><th>Mada</th><th>Maswali</th></tr></thead><tbody>${nw.banks.map((b, i) => `<tr data-nb="${i}"><td><input type="checkbox" data-nbon></td><td>${esc(b.cls)} ${esc(b.subject)}${b.approved ? '' : ' <span class="kz-flag">benki bado haijaidhinishwa</span>'}</td><td><select data-nbt multiple size="${Math.min(5, b.topics.length + 1)}"><option value="mix" selected>Mada zote</option>${b.topics.map((x) => `<option value="${esc(x.id)}">${esc(x.title)} (${x.questions})</option>`).join('')}</select></td><td><input type="number" min="1" max="200" data-nbc placeholder="${(nw.formats[b.cls] && nw.formats[b.cls].questions) || 20}" style="width:70px"></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Hakuna benki ya maswali bado.</td></tr>'}</tbody></table></div>
  <details><summary>Au karatasi iliyo tayari (${nw.papers.length})</summary><div class="kz-wrap"><table class="kz-tbl"><tbody>${nw.papers.map((p, i) => `<tr><td><input type="checkbox" data-np="${i}"></td><td>${esc(p.cls)} ${esc(p.subject)}</td><td>${esc(p.title || '')}</td><td class="muted">${esc(p.round)} · maswali ${p.questions}</td></tr>`).join('')}</tbody></table></div></details>
  <div class="kz-btns"><button class="kz-btn main" data-act="newmake" type="button">Tengeneza rasimu</button></div>`;
    box.innerHTML = `<details data-keep="new"${open ? ' open' : ''}><summary>Kazi mpya (siku yoyote)</summary>${body}</details>`;
    box.querySelector('details').addEventListener('toggle', (e) => { if (e.target.open) keepOpen.add('new'); else keepOpen.delete('new'); if (e.target.open && !nw) paintNew(); });
  }
  async function newAct(b) {
    const box = document.getElementById('kzNew'); if (!box || !nw || nw.error) return;
    const items = [];
    box.querySelectorAll('tr[data-nb]').forEach((tr) => {
      if (!tr.querySelector('[data-nbon]').checked) return;
      const bank = nw.banks[Number(tr.dataset.nb)];
      const topics = [...tr.querySelector('[data-nbt]').selectedOptions].map((o) => o.value);
      const count = Number(tr.querySelector('[data-nbc]').value) || undefined;
      items.push({ bankId: bank.id, topics: topics.includes('mix') || !topics.length ? ['mix'] : topics, count, label: bank.cls + ' ' + bank.subject });
    });
    box.querySelectorAll('[data-np]:checked').forEach((x) => { const p = nw.papers[Number(x.dataset.np)]; items.push({ paperId: p.id, label: p.cls + ' ' + p.subject + ' (tayari)' }); });
    if (!items.length) return showErr('Chagua angalau darasa na somo moja.');
    const kind = document.getElementById('nwKind').value;
    const opensAt = fromLocal(document.getElementById('nwOpen').value); const closesAt = fromLocal(document.getElementById('nwClose').value);
    const word = (nw.kinds.find((k) => k.kind === kind) || {}).word || kind;
    if (!(await confirmBox('Kazi mpya', `<p><b>${esc(word)}</b>: ${esc(new Date(opensAt).toLocaleString('sw-TZ'))} hadi ${esc(new Date(closesAt).toLocaleString('sw-TZ'))}.</p><p>${items.map((x) => esc(x.label)).join('<br>')}</p><p>Ni rasimu tu: hakuna SMS mpaka ubonyeze "Tuma kwa walimu".</p>`, 'Tengeneza'))) return;
    busy = true; b.disabled = true;
    try {
      const r = await ctx.svc.kaziNew(ctx.schoolId, { kind, opensAt, closesAt, items: items.map(({ label, ...x }) => x) });
      const short = (r.papers || []).filter((p) => p.short).map((p) => `${p.cls} ${p.subject}: maswali ${p.short.got} kati ya ${p.short.want}`);
      round = r.round; nw = null; nwAsked = false; keepOpen.delete('new');
      say(`Rasimu ${(r.papers || []).length} zimetengenezwa (${r.round}). Kagua, kisha "Tuma kwa walimu".${short.length ? ' Maswali machache: ' + short.join('; ') : ''}`, 'kz-warn');
    } catch (err) { showErr(err && err.message || String(err)); }
    finally { busy = false; b.disabled = false; load(); }
  }

  async function schoolAct(act, b) {
    const box = document.getElementById('kzSchool'); const S = data && data.school; if (!box || !S) return;
    if (act === 'schooladd') { const v = String(document.getElementById('kzAddCls').value || '').trim(); if (v) { schoolExtra.push(v); paintSchool(); } return; }
    const words = {};
    box.querySelectorAll('input[data-w]').forEach((i) => { (words[i.dataset.w] = words[i.dataset.w] || {})[i.dataset.l] = i.value.trim(); });
    const formats = {};
    box.querySelectorAll('tr[data-fc]').forEach((tr) => {
      const v = (k) => { const i = tr.querySelector(`[data-f="${k}"]`); return i ? i.value.trim() : ''; };
      const rm = tr.querySelector('[data-f="remove"]');
      if (rm && rm.checked) { formats[tr.dataset.fc] = null; return; }
      if (!v('questions') && !v('marks')) return; // nothing written: the class keeps what it has (or none)
      formats[tr.dataset.fc] = { questions: v('questions'), marks: v('marks'), lastCount: v('lastCount'), lastMarks: v('lastMarks'), outOf: v('outOf') };
    });
    const on = document.getElementById('kzAutoOn').checked; const hour = document.getElementById('kzAutoHour').value;
    let confirm = false;
    if (on && !S.auto.on) {
      confirm = await confirmBox('Tuma kwa wazazi kwa yenyewe', `<p>Kuanzia leo, kila siku saa <b>${esc(hour)}</b>, SoMAp itatuma SMS kwa wazazi bila wewe kubonyeza, kwa kazi zilizoidhinishwa au ambazo mwalimu hakujibu baada ya SMS ya pili.</p><p>Kazi iliyorudishwa haitumwi. Usiku hakuna SMS. Unaweza kuzima wakati wowote.</p>`, 'Washa');
      if (!confirm) return;
    }
    // Weekend homework by itself: sent only when something in it changed (every change is written down).
    let friday = null;
    if (S.friday && document.getElementById('kzFriOn')) {
      const fr = { on: document.getElementById('kzFriOn').checked, day: Number(document.getElementById('kzFriDay').value), askHour: document.getElementById('kzFriAsk').value, hour: document.getElementById('kzFriHour').value, closeHours: Number(document.getElementById('kzFriClose').value), questions: Number(document.getElementById('kzFriQ').value) };
      if (Object.keys(fr).some((k) => String(fr[k]) !== String(S.friday[k]))) friday = fr;
      if (friday && friday.on && !S.friday.on) {
        const DAYS = ['Jumapili', 'Jumatatu', 'Jumanne', 'Jumatano', 'Alhamisi', 'Ijumaa', 'Jumamosi'];
        const ok = await confirmBox('Kazi ya wikendi kwa yenyewe', `<p>Kila <b>${DAYS[friday.day]}</b>: saa <b>${esc(friday.askHour)}</b> walimu wanapata SMS ya kazi ya mada ya wiki hii; saa <b>${esc(friday.hour)}</b> wazazi wanapata SMS moja kwa kila familia, bila wewe kubonyeza.</p><p>Mwalimu asipojibu baada ya SMS ya pili, chaguo la kwanza linaenda.</p>`, 'Washa');
        if (!ok) return;
        confirm = true;
      }
    }
    busy = true; b.disabled = true;
    try {
      const r = await ctx.svc.kaziSchoolSettings(ctx.schoolId, { words, night: { from: document.getElementById('kzNightFrom').value, to: document.getElementById('kzNightTo').value }, formats, auto: { on, hour }, ...(friday ? { friday } : {}) }, confirm);
      data.school = r.school; schoolExtra = [];
      const e = document.getElementById('kzErr'); if (e) { e.hidden = false; e.className = 'kz-warn'; e.textContent = 'Mipangilio ya shule imehifadhiwa.'; }
    } catch (err) { showErr(err && err.message || String(err)); }
    finally { busy = false; b.disabled = false; load(); }
  }

  async function acadAct(act, b) {
    const test = act === 'acadtest';
    const people = (acad && acad.people) || [];
    const html = test ? '<p>SMS 1 kwa namba ya majaribio tu (JARIBIO). Kiungo chake kinaisha baada ya siku 7.</p>'
      : `<p>SMS kwa: <b>${people.filter((p) => p.hasPhone && !p.sentAt).map((p) => esc(p.name)).join(', ')}</b>.</p><p>Mfano:</p><div class="kz-ex">${esc(acad.example)}</div>${data && data.night ? '<p class="kz-flag">Sasa ni usiku. Ni bora kusubiri asubuhi.</p>' : ''}`;
    if (!(await confirmBox(test ? 'Tuma jaribio' : 'Tuma kiungo kwa mwalimu wa taaluma', html, 'Tuma sasa'))) return;
    busy = true; b.disabled = true;
    try {
      const r = await ctx.svc.kaziAcademicSend(ctx.schoolId, test);
      const e = document.getElementById('kzErr'); if (e) { e.hidden = false; e.className = 'kz-warn'; e.textContent = `Imetumwa: SMS ${r.sent ? r.sent.sent : 0}${r.sent && r.sent.failed ? ', zimeshindwa ' + r.sent.failed : ''}.`; }
    } catch (err) { showErr(err && err.message || String(err)); }
    finally { busy = false; b.disabled = false; acadAsked = false; acad = null; load(); }
  }

  // ---------------------------------------------------------------- Maswali ya mazoezi (practice question banks)
  const BSTATUS = { draft: ['Haijatumwa kwa mwalimu', ''], waiting: ['Kwa mwalimu', 'warn'], approved: ['Imeidhinishwa', 'ok'], returned: ['Imerudishwa', 'bad'] };
  const dayWords = (iso) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(iso || '')); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('sw-TZ', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''; };
  function paintBanks() {
    const box = document.getElementById('kzBanks'); if (!box) return;
    if (banksErr && !banks) { box.innerHTML = '<div class="kz-bad">Maswali ya mazoezi: ' + esc(banksErr) + '</div>'; return; }
    if (!banks) { box.innerHTML = '<div class="muted">Maswali ya mazoezi: inapakia…</div>'; return; }
    const b = banks; const st = b.settings || {};
    if (!b.banks.length) { box.innerHTML = '<details class="kz-box"><summary>Maswali ya mazoezi: bado hakuna kitabu chenye maswali</summary><div class="muted">Kitabu kikishapata maswali, kinaonekana hapa.</div>' + booksHtml() + '</details>'; return; }
    const ready = b.banks.filter((x) => x.released).length;
    const pending = (b.outbox || []).filter((o) => o.status === 'pending' || o.status === 'held' || o.status === 'sending').reduce((t, o) => t + o.n, 0);
    box.innerHTML = `<details class="kz-box" data-keep="banks"${keepOpen.has('banks') ? ' open' : ''}><summary>Maswali ya mazoezi (vitabu): <b>${b.banks.length}</b> · watoto wanafanya: <b>${ready}</b></summary>
<div class="muted">Mtoto anafanya zoezi fupi kwa kiungo kilekile cha familia, bila SMS. Maswali yanatoka kwenye kitabu; mwalimu wa somo anayaidhinisha kwanza. Swali lililo kwenye kazi ya likizo inayoendelea halitoki mpaka kazi ifungwe.</div>
<div class="kz-facts"><span class="kz-fact">Quiz <b>${esc(st.questions)}</b> · Test <b>${esc((st.lengths || {}).test || 20)}</b> · CAT <b>${esc((st.lengths || {}).cat || 30)}</b> maswali</span>
<span class="kz-fact">Vitabu vipya vijiendeshe: <b>${st.autoBooks ? 'IMEWASHWA' : 'IMEZIMWA'}</b></span>
<span class="kz-fact">Shule inafunguliwa ${esc(st.year)}: <b>${st.opening ? esc(dayWords(st.opening)) : 'haijawekwa kwenye Kalenda ya shule'}</b></span>
<span class="kz-fact">${st.opening ? 'Kabla ya siku hiyo watoto wanafanya darasa la mwaka jana' : 'Mpaka iwekwe, watoto wanafanya darasa la mwaka jana kwanza'}</span></div>
<div class="kz-btns"><button class="kz-btn main" data-act="bsend" ${b.teachersToSendNow ? '' : 'disabled'}>Tuma kwa walimu (${b.teachersToSendNow})</button>
${pending ? '<button class="kz-btn" data-act="bpump">Endelea kutuma</button>' : ''}<button class="kz-btn" data-act="breload">Onyesha upya</button></div>
<div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Darasa · Somo</th><th>Mwalimu</th><th>Hali</th><th>Maswali</th><th>Watoto</th><th></th></tr></thead><tbody>
${b.banks.map((x) => { const s = x.noAnswer && x.status === 'waiting' ? ['Mwalimu hajajibu', 'bad'] : BSTATUS[x.status] || [x.status, ''];
  return `<tr><td><b>${esc(x.cls)}</b> · ${esc(x.subject)}<div class="muted">mada ${x.topics}</div>${x.archived ? '<span class="kz-chip bad">Kitabu kimeondolewa: hakuna zoezi jipya</span>' : ''}${x.newQuestions ? `<div class="muted">maswali mapya ${num(x.newQuestions)}: yanasubiri mwalimu</div>` : ''}${x.scheme ? `<div class="muted">Mpango: ${x.scheme.status === 'confirmed' ? 'umethibitishwa na ' + esc(x.scheme.by || 'mwalimu') : '<b>Rasimu, haujathibitishwa</b>' + (x.teachers.length ? ' (' + esc(x.teachers.map((t) => t.name).join(', ')) + ')' : '')}${x.scheme.now ? ' · wiki hii: ' + esc(x.scheme.now) : ''}</div>${x.scheme.clashes && x.scheme.clashes.length ? '<div class="kz-flag">Mpango unagongana na kalenda: ' + esc(x.scheme.clashes.join(', ')) + '</div>' : ''}` : ''}</td>
  <td>${x.noTeacher ? '<span class="kz-flag">Hakuna</span>' : (x.byAcademic ? '<div class="muted">Hakuna mwalimu wa somo: mwalimu wa taaluma</div>' : '') + x.teachers.map((t) => `${esc(t.name)}<div class="muted">${esc(t.phone || 'hana namba')}</div>`).join('')}</td>
  <td><span class="kz-chip ${s[1]}">${esc(s[0])}</span>${x.returnReason ? `<div class="muted">“${esc(x.returnReason)}”</div>` : ''}${x.released ? '<div class="muted">watoto wanafanya ✓</div>' : ''}</td>
  <td>${num(x.questions)}${x.removed ? ` <span class="muted">(${x.removed} yameondolewa)</span>` : ''}${x.inHomework ? `<div class="muted">${x.inHomework} yamefichwa: yako kwenye kazi inayoendelea</div>` : ''}</td>
  <td>${x.children ? `${num(x.children)} · mazoezi ${num(x.finished)} · wastani ${x.average == null ? '–' : x.average + '%'}` : '–'}</td>
  <td class="kz-row-acts"><button class="kz-btn sm" data-act="blook" data-id="${esc(x.id)}" type="button">Angalia</button>
  ${x.releasable ? `<button class="kz-btn sm main" data-act="bopen" data-id="${esc(x.id)}" type="button">Fungua kwa watoto</button>` : ''}
  ${x.released ? `<button class="kz-btn sm" data-act="bclose" data-id="${esc(x.id)}" type="button">Funga</button>` : ''}</td></tr>`; }).join('')}
</tbody></table></div>
<div class="kz-set"><label>Quiz: maswali<input type="number" id="kzBq" min="3" max="30" step="1" value="${esc(st.questions)}"></label>
<label>Test: maswali<input type="number" id="kzBt" min="3" max="60" step="1" value="${esc((st.lengths || {}).test || 20)}"></label>
<label>Mchanganyiko: % ya mada za karibuni<input type="number" id="kzBr" min="0" max="100" step="5" value="${esc(st.recentShare == null ? 70 : st.recentShare)}"></label>
<label>CAT: maswali<input type="number" id="kzBc" min="3" max="60" step="1" value="${esc((st.lengths || {}).cat || 30)}"></label></div>
<details><summary>Exam: maswali kwa kila darasa (karatasi kamili ya mtindo wa darasa)</summary><div class="kz-set">${Object.entries(st.exam || {}).map(([c, v]) => `<label>${esc(c)}<input type="number" data-exam="${esc(c)}" min="5" max="60" step="1" value="${esc(v)}"></label>`).join('')}</div></details>
<div class="kz-set"><label><input type="checkbox" id="kzAuto" ${st.autoBooks ? 'checked' : ''}> <b>Vitabu vipya vijiendeshe</b><div class="muted">IMEZIMWA: wewe unabonyeza "Tuma kwa walimu" na "Fungua kwa watoto". IMEWASHWA: maswali ya kitabu kipya yanaenda kwa mwalimu wa somo yenyewe (SMS moja kwa vyote, si usiku), na yanafunguka kwa watoto mwalimu akiidhinisha au asipojibu SMS ya pili. Yaliyorudishwa hayafunguki kamwe.</div></label></div>
<div class="kz-btns"><button class="kz-btn" data-act="bsave">Hifadhi</button></div>
<details><summary>Mfano wa ujumbe kwa mwalimu</summary><div class="kz-ex">${esc(b.example)}</div></details>${booksHtml()}</details>`;
    box.querySelectorAll('details[data-keep]').forEach((x) => x.addEventListener('toggle', () => { if (x.open) keepOpen.add(x.dataset.keep); else keepOpen.delete(x.dataset.keep); }));
  }
  async function loadBanks() {
    const bk = typeof ctx.svc.kaziBooks === 'function' ? ctx.svc.kaziBooks(ctx.schoolId).then((r) => { books = r; }).catch(() => null) : Promise.resolve();
    try { banks = await ctx.svc.kaziBanks(ctx.schoolId); banksErr = ''; } catch (err) { banksErr = (err && err.message) || String(err); }
    await bk;
    paintBanks();
  }
  // Every book of the shared list with one word (from the book watch), and the subjects with no book.
  let books = null;
  const WORD_CHIP = { new: '', changed: 'warn', reading: 'warn', ready: 'ok', removed: 'bad' };
  // The book reader in plain words: reading now, waiting (why) or stopped (why), and when something was last saved.
  function readerHtml(rd) {
    const at = (t) => { const d = new Date(t); const day = (x) => x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); return (day(d) === day(new Date()) ? 'today' : day(d)) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
    const n = rd.now || (rd.off ? { state: 'stopped', why: 'You switched the reader off in this card.' } : null);
    const W = { reading: ['ok', 'READING NOW'], waiting: ['warn', 'WAITING'], stopped: ['bad', 'STOPPED'], idle: ['ok', 'ALL BOOKS READ'] };
    const w = n && W[n.state] ? W[n.state] : ['', 'NO NEWS YET'];
    const book = n && n.title ? `<b>${esc(n.title)}</b>${n.state === 'reading' || n.place ? ' · ' + esc(n.place || 'from the beginning') : ''}` : '';
    return `<div id="kzReader" style="border:1px solid var(--line);border-radius:10px;padding:10px;margin:8px 0;font-size:13.5px"><div><b>Book reader:</b> <span class="kz-chip ${w[0]}">${w[1]}</span> ${book}</div>
${n && n.why ? `<div style="margin-top:4px">${esc(n.why)}</div>` : ''}
<div class="muted" style="margin-top:4px">${[n && n.savedAt ? 'Last saved: <b>' + esc(at(n.savedAt)) + '</b>' : n && n.title ? 'Last saved: <b>nothing yet for this book</b>' : '', n && n.at ? 'last news: ' + esc(at(n.at)) : ''].filter(Boolean).join(' · ')}</div>
${rd.canSwitch ? `<div class="kz-btns"><button class="kz-btn" data-act="${rd.off ? 'ron' : 'roff'}" type="button">${rd.off ? 'Turn the reader on' : 'Turn the reader off'}</button></div>` : ''}</div>`;
  }
  function booksHtml() {
    if (!books || !books.books) return '';
    const live = books.books.filter((x) => x.word !== 'removed');
    const n = (w) => live.filter((x) => x.word === w).length;
    const when = (t) => new Date(t).toLocaleDateString('sw-TZ', { day: 'numeric', month: 'short', year: 'numeric' });
    return `<details class="kz-box" data-keep="books"${keepOpen.has('books') ? ' open' : ''}><summary>Vitabu: <b>${live.length}</b> · Tayari <b>${n('ready')}</b> · Kipya <b>${n('new')}</b> · Kinasomwa <b>${n('reading')}</b> · Kimebadilika <b>${n('changed')}</b></summary>
<div class="muted">Kila kitabu kinachopakiwa kinasomwa na kupata maswali yenyewe: kompyuta ya msomaji ikiwa imewashwa, inaangalia kila saa (na dakika chache baada ya kuwashwa). Neno moja na tarehe yake.</div>
${readerHtml(books.reader || {})}
<div class="kz-wrap"><table class="kz-tbl"><thead><tr><th>Darasa · Somo</th><th>Kitabu</th><th>Hali</th></tr></thead><tbody>
${books.books.map((x) => `<tr><td><b>${esc(x.cls || x.classOnBook || '?')}</b> · ${esc(x.subject)}${x.test ? ' <span class="kz-chip warn">Majaribio</span>' : ''}</td><td>${esc(x.title)}<div class="muted">${esc(String(x.fileType || '').toUpperCase())} ${esc(x.year || '')}</div></td>
<td><span class="kz-chip ${WORD_CHIP[x.word] || ''}">${esc(x.label)}</span><div class="muted">${esc(when(x.at))}${x.word === 'reading' && x.place ? ' · ' + esc(x.place) : ''}</div>${x.note ? `<div class="kz-flag">${esc(x.note)}</div>` : (x.copy === 'none' && x.word !== 'ready' && x.word !== 'removed' ? '<div class="muted">Nakala ya msomaji haipo bado</div>' : '')}</td></tr>`).join('')}
</tbody></table></div>
${books.missing && books.missing.length ? `<div class="kz-set"><b>Masomo yasiyo na kitabu</b><div class="muted">${books.missing.map((m) => esc(m.cls + ': ' + m.subject)).join(' · ')}</div><a class="kz-btn" href="${esc(books.uploadUrl)}" target="_blank" rel="noopener">Pakia kitabu</a></div>` : ''}
</details>`;
  }
  let bankOffice = null;
  async function openBank(id) {
    const w = window.open('about:blank', '_blank');
    try {
      if (!bankOffice || bankOffice.expiresAt - Date.now() < 30 * 60 * 1000) { const r = await ctx.svc.kaziOfficeLink(ctx.schoolId, 'bank', 'office'); bankOffice = { url: r.url, expiresAt: r.expiresAt }; }
      const url = bankOffice.url + '&p=' + encodeURIComponent(id);
      if (w) w.location.href = url; else location.href = url;
    } catch (err) { if (w) w.close(); showErr('Imeshindwa kufungua: ' + (err && err.message || err)); }
  }
  async function bankAct(act, b) {
    if (act === 'breload') return loadBanks();
    if (act === 'blook') return openBank(b.dataset.id);
    if (busy) return;
    busy = true; b.disabled = true;
    try {
      if (act === 'bsend') {
        const n = banks.teachersToSendNow;
        const html = `<p>SMS <b>${num(n)}</b> kwa walimu wa masomo (kila moja sehemu 1), kiungo kimoja kwa kila mwalimu chenye vitabu vyake vyote. Salio: <b>${num(data && data.balance)}</b> SMS.</p>${banks.night ? '<p class="kz-flag">Sasa ni usiku. Ni bora kusubiri asubuhi.</p>' : ''}<p>Mfano:</p><div class="kz-ex" style="font-family:monospace;font-size:12px;background:#f6f7fb;border-radius:8px;padding:8px;white-space:pre-wrap">${esc(banks.example)}</div><p class="muted">Mwalimu asipojibu, SMS ya pili inaenda yenyewe (si usiku). Watoto wanaona maswali baada ya mwalimu kuidhinisha tu.</p>`;
        if (!(await confirmBox('Tuma kwa walimu: maswali ya mazoezi', html, 'Tuma sasa'))) return;
        // This press only: how many new SMS, and how many of them have gone (not the total of every earlier press).
        const s = await ctx.svc.kaziBanksSend(ctx.schoolId);
        const want = Number((s && s.queued) || 0); let went = 0; let bad = 0;
        say(want ? `SMS ${num(want)} zimepangwa. Subiri, inatuma...` : 'Hakuna SMS mpya: kila mwalimu alishapata SMS ya vitabu hivi.');
        for (let i = 0; want && i < 60; i++) { const r = await again(() => ctx.svc.kaziPump(ctx.schoolId, 'bank'), 'Inatuma.'); went += Number(r.sent || 0); bad += Number(r.failed || 0); say(`Zimetumwa ${num(Math.min(went, want))} kati ya ${num(want)}${bad ? ', hazikwenda ' + num(bad) : ''}${r.left ? '...' : ' ✓'}`, bad ? 'kz-bad' : 'kz-warn'); if (!r.left || (!r.sent && !r.failed && !r.inflight)) break; }
      } else if (act === 'bpump') {
        const r = await again(() => ctx.svc.kaziPump(ctx.schoolId, 'bank'), 'Inatuma.'); say(`Zimetumwa ${num(r.all ? r.all.sent : r.sent)} kati ya ${num(r.all ? r.all.total : 0)}`);
      } else if (act === 'bopen' || act === 'bclose') {
        const x = banks.banks.find((y) => y.id === b.dataset.id);
        const open = act === 'bopen';
        const text = open ? `<p>${esc(x.cls + ' ' + x.subject)}: ${x.noTeacher ? 'darasa hili halina mwalimu wa somo' : 'mwalimu hakujibu SMS mbili'}. Ukifungua, watoto wa darasa hili wanaanza kufanya mazoezi bila idhini ya mwalimu.</p>` : `<p>Watoto wa ${esc(x.cls + ' ' + x.subject)} hawataona mazoezi haya tena mpaka ufungue au mwalimu aidhinishe. Historia yao inabaki.</p>`;
        if (!(await confirmBox(open ? 'Fungua kwa watoto?' : 'Funga mazoezi?', text, open ? 'Fungua' : 'Funga'))) return;
        await ctx.svc.kaziBanksOpen(ctx.schoolId, x.id, open);
      } else if (act === 'ron' || act === 'roff') {
        await ctx.svc.kaziReaderSwitch(ctx.schoolId, act === 'roff');
      } else if (act === 'bsave') {
        const auto = document.getElementById('kzAuto').checked;
        const was = Boolean((banks.settings || {}).autoBooks);
        if (auto && !was && !(await confirmBox('Washa "Vitabu vipya vijiendeshe"?', '<p>Maswali ya kila kitabu kipya yataenda kwa mwalimu wa somo kwa SMS yenyewe (SMS moja kwa vyote, si usiku), na yatafunguka kwa watoto mwalimu akiidhinisha au asipojibu SMS ya pili.</p>', 'Washa'))) return;
        const exam = {}; document.querySelectorAll('[data-exam]').forEach((i) => { exam[i.dataset.exam] = Number(i.value); });
        await ctx.svc.kaziBanksSettings(ctx.schoolId, Number(document.getElementById('kzBq').value), { lengths: { test: Number(document.getElementById('kzBt').value), cat: Number(document.getElementById('kzBc').value) }, exam, autoBooks: auto, recentShare: Number(document.getElementById('kzBr').value) });
      }
    } catch (err) { showErr((err && err.message) || String(err)); } finally { busy = false; b.disabled = false; loadBanks(); }
  }

  function showErr(msg) { const e = document.getElementById('kzErr'); if (e) { e.className = 'kz-bad'; e.hidden = !msg; e.textContent = msg || ''; } if (msg) nearMsg(msg, 'kz-bad'); }

  // Beside every button: "Subiri, inatuma..." while it works, then its result or its error (stays when the card is drawn again).
  const NOWAIT = /^(reload|look|sample|blook|breload|copyids|ucopy)$/;
  let near = null; // { key, text, cls, working, saw, msg }
  const keyOf = (b) => (b.dataset && b.dataset.act ? 'a:' + b.dataset.act + '|' + (b.dataset.id || '') : b.id ? 'i:' + b.id : null);
  function nearBtn(key) { const root = document.getElementById('kaziCard'); return root && key ? Array.from(root.querySelectorAll('button')).find((x) => keyOf(x) === key) || null : null; }
  function paintNear() {
    const root = document.getElementById('kaziCard'); if (!root) return;
    root.querySelectorAll('.kz-near').forEach((n) => n.remove());
    if (!near) return;
    const b = nearBtn(near.key); if (!b) return;
    const s = document.createElement('div'); s.className = 'kz-near ' + near.cls; s.setAttribute('role', 'status'); s.textContent = near.text;
    b.insertAdjacentElement('afterend', s);
  }
  function nearMsg(text, cls) { if (!near) return; near.text = text; near.cls = cls || 'kz-warn'; near.msg = true; paintNear(); }
  function nearStart(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    const key = keyOf(b); if (!key || NOWAIT.test(b.dataset.act || '') || b.id === 'shGo') return;
    const mine = near = { key, text: 'Subiri, inatuma...', cls: 'kz-warn', working: true, saw: false, msg: false, t: Date.now() };
    paintNear();
    const tick = () => {
      if (near !== mine) return;
      const btn = nearBtn(key);
      const open = document.getElementById('kaziModal');
      const working = busy || (btn && btn.disabled);
      if (working) mine.saw = true;
      if (open || working || Date.now() - mine.t < 400) return setTimeout(tick, 300);
      mine.working = false;
      if (!mine.msg) { if (mine.saw) { mine.text = 'Tayari ✓'; mine.cls = 'kz-warn'; } else near = null; }
      paintNear();
    };
    setTimeout(tick, 300);
  }

  async function load() {
    try {
      data = await ctx.svc.kaziAdmin(ctx.schoolId, round);
      round = data.round || '';
      render();
    } catch (err) {
      const el = document.getElementById('kaziCard');
      if (el && !data) el.innerHTML = `<h2><i class="fas fa-book-open"></i> Kazi ya likizo</h2><div class="kz-bad">Imeshindwa kupakia: ${esc(err && err.message || err)}</div><button class="kz-btn" data-act="reload" type="button">Jaribu tena</button>`;
      else showErr('Imeshindwa kupakia: ' + (err && err.message || err));
    }
  }

  // Progress stays on screen, also when "Onyesha upya" draws the card again while it is sending.
  let progress = null; // { text, cls }
  function say(text, cls) { progress = text ? { text, cls: cls || 'kz-warn' } : null; paintProgress(); if (text) nearMsg(text, cls || 'kz-warn'); }
  function paintProgress() {
    const el = document.getElementById('kzErr'); if (!el || !progress) return;
    el.hidden = false; el.className = progress.cls; el.textContent = progress.text;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // A slow network or a request that took too long is not the end: wait a little and go on (each step is safe to repeat).
  const passing = (err) => !err || !err.status || err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
  async function again(step, what) {
    for (let fails = 0; ; fails++) {
      try { return await step(); } catch (err) {
        if (!passing(err) || fails >= 30) throw err;
        const wait = Math.min(4000 + fails * 2000, 20000);
        say(`${what} Mtandao umesita; ninaendelea baada ya sekunde ${Math.round(wait / 1000)}...`);
        await sleep(wait);
      }
    }
  }
  const sentLine = (r) => { const f = r.family && r.family.total ? r.family : null;
    const base = f ? `Zimetumwa ${num(f.sent)} kati ya ${num(f.total)}` : `Zimetumwa ${num(r.all ? r.all.sent : r.sent)} kati ya ${num(r.all ? r.all.total : 0)}`;
    return base + (f && f.failed ? `, zimeshindwa ${num(f.failed)}` : '') + (f && f.held ? `, zinasubiri salio/kibali ${num(f.held)}` : ''); };
  async function pumpAll() {
    let idle = 0; let r = null;
    for (;;) {
      r = await again(() => ctx.svc.kaziPump(ctx.schoolId, round), r ? sentLine(r) + '.' : 'Inatuma.');
      if (!r.left) { say(sentLine(r) + '. Zote zimetumwa ✓', 'kz-warn'); return r; }
      say(sentLine(r) + `. Inaendelea (zimebaki ${num(r.left)})...`);
      if (r.sent || r.failed) { idle = 0; continue; }
      // Nothing went: either another page or the timer is sending these right now, or they wait for balance/limit.
      if (r.inflight && idle++ < 30) { await sleep(8000); continue; }
      say(sentLine(r) + `. Zimebaki ${num(r.left)}: zinasubiri (salio, kikomo cha siku, au mtandao wa SMS). Bonyeza "Endelea kutuma" baadaye.`, 'kz-bad');
      return r;
    }
  }
  async function prepareParents() {
    let queued = 0; let done = 0; let r = null;
    for (let i = 0; i < 500; i++) {
      r = await again(() => ctx.svc.kaziSend(ctx.schoolId, { round, who: 'parents', confirm: true }), `Inaandaa familia: ${num(done)} tayari.`);
      queued += r.queued || 0; done += r.done || 0;
      say(`Inaandaa familia: ${num(done)} tayari${r.left ? `, zimebaki ${num(r.left)}` : ''}...`);
      if (!r.left || !r.done) break;
    }
    return { queued };
  }

  // The school office page (all papers as the teachers see them; change an answer or a note) and the read-only review link.
  let office = null; // { url, expiresAt }
  async function officeUrl() {
    if (office && office.expiresAt - Date.now() > 30 * 60 * 1000) return office.url;
    const r = await ctx.svc.kaziOfficeLink(ctx.schoolId, round, 'office');
    office = { url: r.url, expiresAt: r.expiresAt };
    return office.url;
  }
  async function openOffice(id, what) {
    const w = window.open('about:blank', '_blank');
    try {
      const url = (await officeUrl()) + '&' + what + '=' + encodeURIComponent(id);
      if (w) w.location.href = url; else location.href = url;
    } catch (err) { if (w) w.close(); showErr('Imeshindwa kufungua: ' + (err && err.message || err)); }
  }
  async function reviewLink(b) {
    b.disabled = true;
    try {
      const r = await ctx.svc.kaziOfficeLink(ctx.schoolId, round, 'review');
      if (!busy) progress = null;
      let copied = false;
      try { await navigator.clipboard.writeText(r.url); copied = true; } catch (_) {}
      const el = document.getElementById('kzErr');
      if (el) {
        el.hidden = false; el.className = 'kz-warn';
        el.innerHTML = (copied ? '✓ Kiungo kimenakiliwa. ' : 'Nakili kiungo hiki: ') + 'Kinaonyesha kazi zote na majibu (kusoma tu), kinaisha ' +
          esc(new Date(r.expiresAt).toLocaleString('sw-TZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) +
          '.<input class="kz-link" readonly value="' + esc(r.url) + '">';
        const inp = el.querySelector('input'); inp.onclick = () => inp.select();
      }
    } catch (err) { showErr('Imeshindwa: ' + (err && err.message || err)); }
    b.disabled = false;
  }

  // The family link tool: one phone (its links), or a child found by name (class, record phones, link, SMS).
  let famPhone = '';
  const smsChip = (sm) => sm ? `<span class="kz-chip ${sm.state === 'delivered' ? 'ok' : sm.state === 'failed' ? 'bad' : sm.state === 'sent' ? 'warn' : ''}">${esc(sm.text)}</span>` : '';
  const linkRow = (l) => `<div class="kz-ex">${l.endedAt ? '<b>Imefungwa</b> ' + esc(new Date(l.endedAt).toLocaleDateString('sw-TZ')) : '<b>Kinatumika</b>'} · simu ${esc(l.phone || '')}${l.children ? ' · ' + l.children.map((c) => esc(c.name + ' (' + c.cls + ')')).join(', ') : ''} · imefunguliwa mara ${num(l.views)} ${smsChip(l.sms)}
      ${l.endedAt ? '' : `<div class="kz-btns"><input class="kz-link" readonly value="${esc(l.url)}"><button class="kz-btn sm" data-act="famcopy" data-url="${esc(l.url)}" type="button">Nakili kiungo</button>
      <button class="kz-btn sm" data-act="fampick" data-phone="${esc(l.phone)}" type="button">Badilisha namba / funga / SMS</button></div>`}</div>`;
  function famBox(links) {
    const box = document.getElementById('kzFam'); if (!box) return;
    const live = links.find((l) => !l.endedAt);
    box.innerHTML = (!links.length ? '<div class="kz-warn">Namba hii haina kiungo cha familia.</div>' : links.map(linkRow).join('')) + (live ? famActions(live.phone) : '');
  }
  const famActions = (phone) => { famPhone = phone; return `<div class="kz-btns"><span class="muted">Simu ${esc(phone)}:</span><input id="kzFamNew" inputmode="tel" placeholder="Namba mpya" style="max-width:170px">
      <button class="kz-btn main" data-act="famfix" type="button" title="Rekodi ya mtoto, namba za SMS, viungo vya kazi, ada na mpango">Badilisha namba ya mzazi kila mahali</button>
      <button class="kz-btn" data-act="fammove" type="button">Hamishia kiungo cha kazi tu</button><button class="kz-btn" data-act="famend" type="button">Funga kiungo tu</button>
      <button class="kz-btn" data-act="famsms" type="button" title="SMS moja yenye kiungo, kwa namba hii">Tuma SMS ya kiungo</button></div>`; };
  function kidsBox(children) {
    const box = document.getElementById('kzFam'); if (!box) return;
    box.innerHTML = !children.length ? '<div class="kz-warn">Hakuna mtoto mwenye jina hilo.</div>' : children.map((c) => `<div class="kz-ex"><b>${esc(c.name)}</b> · ${esc(c.cls)} (${c.year})
      · simu kwenye rekodi: ${c.phones.length ? c.phones.map(esc).join(', ') : '<span class="kz-flag">hakuna namba sahihi</span>'}
      ${c.links.length ? c.links.map((l) => linkRow(l)).join('') : '<div class="muted">Hana kiungo cha familia bado.</div>'}</div>`).join('');
  }
  const fixRecordNote = (r, old) => `<div class="kz-warn"><b>Rekebisha pia rekodi ya mtoto</b> (${r.fixRecord.children.map((c) => '<b>' + esc(c.name) + '</b> (' + esc(c.cls) + ')').join(', ')}), la sivyo SMS ya kazi ijayo itaenda kwa namba ya zamani:
      <button class="kz-btn sm main" data-act="famfix" data-old="${esc(old)}" data-new="${esc(r.fixRecord.newPhone)}" type="button">Badilisha namba ya mzazi kila mahali</button>
      (rekodi ya mtoto, namba za SMS, viungo vya ada na mpango).</div>`;
  async function famAct(act, b) {
    const q = document.getElementById('kzFamOld').value.trim();
    const box = document.getElementById('kzFam');
    try {
      if (act === 'famcopy') { let ok = false; try { await navigator.clipboard.writeText(b.dataset.url); ok = true; } catch (_) {} b.textContent = ok ? '✓ Imenakiliwa' : 'Nakili mwenyewe'; return; }
      if (act === 'fampick') { b.closest('.kz-ex').insertAdjacentHTML('beforeend', famActions(b.dataset.phone)); b.remove(); return; }
      if (act === 'famnophone') {
        const r = await ctx.svc.kaziFamily(ctx.schoolId, { action: 'nophone', year: data && data.year });
        box.innerHTML = `<div class="kz-warn"><b>Watoto ${num(r.total)} wa ${r.year} hawana namba sahihi ya mzazi</b>: hawapati SMS ya kazi. Ongeza namba kwenye <a href="../ToSchoolerp/admission.html" target="_blank" rel="noopener">Admissions</a> (Edit), kisha fungua Finance mara moja. Ripoti kamili: <a href="phone-report.html" target="_blank" rel="noopener">Namba za Wazazi</a>.</div>` +
          r.classes.map((c) => `<div class="kz-ex"><b>${esc(c.cls)}</b> (${c.children.length}): ${c.children.map((x) => esc(x.name)).join(', ')}</div>`).join('');
        return;
      }
      if (act === 'famfind') {
        if (/^[+\d\s-]{9,}$/.test(q)) return famBox((await ctx.svc.kaziFamily(ctx.schoolId, { action: 'find', phone: q })).links);
        return kidsBox((await ctx.svc.kaziFamily(ctx.schoolId, { action: 'name', name: q })).children);
      }
      const old = famPhone;
      if (act === 'famfix') {
        if (!window.SomapPhoneChange) { box.insertAdjacentHTML('afterbegin', '<div class="kz-bad">Pakia ukurasa upya.</div>'); return; }
        const nwIn = document.getElementById('kzFamNew');
        window.SomapPhoneChange.open({ old: b.dataset.old || old, new: b.dataset.new || (nwIn ? nwIn.value.trim() : ''), schoolId: ctx.schoolId, svc: ctx.svc });
        return;
      }
      if (act === 'famend') {
        if (!(await confirmBox('Funga kiungo?', '<p>Kiungo cha namba ' + esc(old) + ' kitaacha kufanya kazi. Historia ya watoto inabaki.</p>', 'Funga'))) return;
        await ctx.svc.kaziFamily(ctx.schoolId, { action: 'end', phone: old, confirm: true });
      } else if (act === 'fammove') {
        const nw = document.getElementById('kzFamNew').value.trim();
        if (!(await confirmBox('Hamishia namba mpya?', `<p>Kiungo cha ${esc(old)} kinafungwa, na ${esc(nw)} kinapata kiungo chake chenye watoto na historia yao. Hakuna SMS inayotumwa mpaka ubonyeze "Tuma SMS ya kiungo".</p>`, 'Hamisha'))) return;
        const r = await ctx.svc.kaziFamily(ctx.schoolId, { action: 'move', phone: old, newPhone: nw, confirm: true });
        famBox([r.link]);
        box.insertAdjacentHTML('afterbegin', fixRecordNote(r, old));
        return;
      } else if (act === 'famsms') {
        if (!(await confirmBox('Tuma SMS?', '<p>SMS moja yenye kiungo cha familia, kwa namba ' + esc(old) + '.</p>', 'Tuma'))) return;
        await ctx.svc.kaziFamily(ctx.schoolId, { action: 'sms', phone: old, round, confirm: true });
        await pumpAll();
      }
      famBox((await ctx.svc.kaziFamily(ctx.schoolId, { action: 'find', phone: old })).links);
    } catch (err) { if (box) box.insertAdjacentHTML('afterbegin', '<div class="kz-bad">' + esc(err && err.message || err) + '</div>'); }
  }
  // "Angalia kama zimefika": asks SwalaSMS each SMS not yet known, a few per request, until all were asked once.
  async function checkDelivery() {
    const before = Date.now(); let r = null; let asked = 0;
    for (let i = 0; i < 200; i++) {
      r = await again(() => ctx.svc.kaziFamily(ctx.schoolId, { action: 'status', round, before }), 'Inaangalia SMS.');
      asked += r.checked;
      say(`Inaangalia kama zimefika: ${num(asked)} zimeangaliwa${r.left ? `, zimebaki ${num(r.left)}` : ''}...`);
      if (r.error && !r.checked) { say('SwalaSMS imekataa kuulizwa: ' + r.error, 'kz-bad'); return; }
      if (!r.left) break;
    }
    say(`Zimeangaliwa ${num(asked)}.`);
  }

  async function onClick(ev) {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (act === 'reload') return load(); // always works, also while sending or after an error
    if (busy) return;
    if (act === 'look') return openOffice(b.dataset.id, 'p');
    if (act === 'sample') return openOffice(b.dataset.id, 'pdf');
    if (act === 'review') return reviewLink(b);
    if (/^fam/.test(act)) return famAct(act, b);
    if (/^(copyids|ucopy|ucall|uremind)$/.test(act)) return reachAct(act, b);
    if (act === 'acadtest' || act === 'acadsend') return acadAct(act, b);
    if (act === 'schoolsave' || act === 'schooladd') return schoolAct(act, b);
    if (act === 'newmake') return newAct(b);
    if (/^(b(send|pump|reload|look|open|close|save)|ron|roff)$/.test(act)) return bankAct(act, b);
    busy = true; b.disabled = true;
    try {
      if (act === 'teachers' || act === 'parents') {
        const n = act === 'teachers' ? data.teachersToSendNow : data.families.toSendNow;
        const ex = act === 'teachers' ? data.examples.teacher : data.examples.parent;
        const html = `<p>SMS <b>${num(n)}</b> (kila moja sehemu 1). Salio: <b>${num(data.balance)}</b> SMS.</p>${n > data.balance ? '<p class="kz-flag">Salio halitoshi: zitakazobaki zitasubiri hadi uongeze salio.</p>' : ''}${data.night ? '<p class="kz-flag">Sasa ni usiku. Ni bora kusubiri asubuhi.</p>' : ''}<p>Mfano:</p><div class="kz-ex" style="font-family:monospace;font-size:12px;background:#f6f7fb;border-radius:8px;padding:8px;white-space:pre-wrap">${esc(ex)}</div><p class="muted">${act === 'teachers' ? 'Mwalimu asipojibu, SMS ya pili inaenda yenyewe baada ya saa ' + esc(data.settings.reminderHours) + ' (si usiku).' : 'Kila familia inapata SMS moja tu, hata ukibonyeza tena.'}</p>`;
        if (!(await confirmBox(act === 'teachers' ? 'Tuma kwa walimu' : 'Tuma kwa wazazi', html, 'Tuma sasa'))) return;
        if (act === 'teachers') await ctx.svc.kaziSend(ctx.schoolId, { round, who: act, confirm: true });
        else await prepareParents();
        await pumpAll();
        await load();
      } else if (act === 'dlr') {
        await checkDelivery();
      } else if (act === 'retry') {
        if (!(await confirmBox('Jaribu tena?', `<p>SMS ${data.failed.length} zilizoshindwa tu zitatumwa tena. Nyingine hazitumwi tena.</p>`, 'Jaribu tena'))) return;
        const rr = await ctx.svc.kaziRetry(ctx.schoolId, round, data.failed.map((f) => f.id));
        await pumpAll();
        const note = [rr.moved ? `${rr.moved} zimeenda kwa namba mpya` : '', rr.already ? `${rr.already} hazikutumwa: namba ilishapata ujumbe huu` : '',
          rr.noLink ? `${rr.noLink} hazikutumwa: kiungo cha familia hakifanyi kazi tena (tumia "Kiungo cha familia")` : ''].filter(Boolean).join(' · ');
        if (note) { const e = document.getElementById('kzErr'); if (e) { e.hidden = false; e.className = 'kz-warn'; e.textContent = note; } }
      } else if (act === 'pump') {
        await pumpAll(); await load();
      } else if (act === 'save') {
        const settings = { opensAt: fromDate(document.getElementById('kzOpen').value, false), closesAt: fromDate(document.getElementById('kzClose').value, true),
          showAnswers: document.getElementById('kzShow').value, reminderHours: Number(document.getElementById('kzRem').value), stopped: document.getElementById('kzStop').checked };
        if (settings.stopped !== data.settings.stopped && !(await confirmBox(settings.stopped ? 'Simamisha yote?' : 'Fungua tena?', settings.stopped ? '<p>Watoto hawataweza kufungua kazi na hakuna SMS itakayotumwa mpaka uzime swichi hii.</p>' : '<p>Watoto wataweza kufungua kazi tena.</p>', 'Ndiyo'))) return;
        await ctx.svc.kaziSettings(ctx.schoolId, { round, settings });
        await load();
      } else if (act === 'test') {
        const phone = document.getElementById('kzPhone').value.trim();
        if (!picked.size) { showErr('Chagua kazi kwanza (kisanduku cha kushoto kwenye jedwali).'); return; }
        const r = await ctx.svc.kaziTest(ctx.schoolId, { round, papers: [...picked], phone });
        progress = null; showErr(''); const el = document.getElementById('kzErr'); el.hidden = false; el.className = 'kz-warn';
        el.textContent = `Jaribio limetumwa: SMS ${r.sms.sent} (zimeshindwa ${r.sms.failed}, zimesimama ${r.sms.held}).`;
      }
    } catch (err) {
      say((progress ? progress.text.replace(/ Inaendelea.*$|\.\.\.$/, '') + ' ' : '') + (err && err.message || String(err)) + ' Bonyeza "Endelea kutuma" kuendelea.', 'kz-bad');
    } finally {
      busy = false; b.disabled = false;
      if (act === 'parents' || act === 'teachers' || act === 'pump' || act === 'retry' || act === 'dlr') load(); // the counts and "Endelea kutuma" show what is left
    }
  }

  function mount(c) {
    ctx = c;
    const el = document.getElementById('kaziCard');
    if (!el || !ctx.svc || typeof ctx.svc.kaziAdmin !== 'function') return;
    css();
    el.hidden = false;
    el.innerHTML = '<h2><i class="fas fa-book-open" style="color:#1d4291"></i> Kazi ya likizo</h2><div class="muted">Inapakia…</div>';
    el.addEventListener('click', nearStart, true);
    el.addEventListener('click', onClick);
    new MutationObserver(() => { if (near && !el.querySelector('.kz-near') && nearBtn(near.key)) paintNear(); }).observe(el, { childList: true, subtree: true });
    if (typeof ctx.svc.kaziBanks === 'function') loadBanks();
    el.addEventListener('change', (e) => {
      if (e.target.id === 'kzRound') { round = e.target.value; load(); }
      if (e.target.dataset && e.target.dataset.pick) { if (e.target.checked) picked.add(e.target.dataset.pick); else picked.delete(e.target.dataset.pick); }
    });
    load();
  }
  window.SomapKaziCard = { mount };
})();
