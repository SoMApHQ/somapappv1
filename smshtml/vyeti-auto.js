/*
 * SoMAp Vyeti — automatic certificates after results (Phase 2).
 *
 *  afterResults(): called by Matokeo right after a results SMS went out. In the SAME browser
 *    session it computes the awards for that exam, saves a batch (send time = now + delay from
 *    settings, 24 h by default), draws + stores every certificate PDF and saves the final SMS
 *    texts. The SMS Worker's cron sends the batch when it is due (never part of it).
 *    If the page is closed early the batch stays "Vyeti havijakamilika" and the Vyeti page
 *    finishes it when opened (resume()).
 *  initPage(): the "Otomatiki" part of smshtml/vyeti.html — countdown, categories, counts,
 *    cost, Tuma sasa / Badilisha muda / Sitisha / Idhinisha / ondoa majina.
 * Needs: vyeti-core.js (+ its designs and engines) and sms-service.js.
 */
(function () {
  'use strict';
  const core = window.SomapSmsCore;
  const snap = window.SomapReportSnapshot;
  const E = window.SomapExamAwards;
  const V = window.SomapVyeti;
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => core.formatNumber(n);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const HOLD_SW = {
    NOT_READY: 'Vyeti havijakamilika — fungua ukurasa huu ili kuvikamilisha.',
    NEEDS_APPROVAL: 'Inasubiri idhini ya Mwalimu Mkuu.',
    INSUFFICIENT_BALANCE: 'Salio halitoshi — hakuna kilichotumwa. Ongeza salio kisha bonyeza "Tuma sasa".',
    DAILY_LIMIT: 'Kikomo cha SMS cha leo kingezidi — itajaribiwa tena ukibadilisha muda.',
    LIVE_LOCKED: 'Utumaji halisi umefungwa kwa sasa.',
    NO_SENDER: 'Shule haina jina la mtumaji linalotumika.',
    REPLACED: 'Imebadilishwa na kundi jipya la mtihani huo.',
    EMPTY: 'Hakukuwa na ujumbe wa kutuma.',
  };
  const STATUS_SW = { preparing: 'Inaandaliwa', scheduled: 'Imepangwa', sending: 'Inatumwa', sent: 'Imetumwa', cancelled: 'Imesitishwa', held: 'Imesimama' };
  const APPROVER = ['admin', 'head_teacher', 'director', 'owner', 'principal'];

  // ------------------------------------------------------------------ shared steps
  const db = () => firebase.database();
  async function read(path) { try { const s = await db().ref(path).once('value'); return s.exists() ? s.val() : null; } catch (_) { return null; } }
  const P = (p) => (window.SOMAP && SOMAP.P ? SOMAP.P(p) : p);
  const ymdTodayEat = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');

  async function brandFor(schoolId, me) {
    const profile = (await read(`schools/${schoolId}/profile`)) || {};
    const name = String(profile.name || profile.schoolName || (me && me.schoolName) || '').trim();
    return { id: schoolId, name, tagline: String(profile.motto || profile.tagline || (schoolId === 'socrates-school' ? 'English Medium Pre & Primary School' : '')).trim(), logoUrl: String(profile.logoUrl || '').trim() };
  }
  async function rosterMap(year) {
    const rows = await window.SomapYearRoster.getYearRoster(year);
    const map = new Map();
    rows.forEach((r) => { [r.id, r.studentId, r.admissionNumber].filter(Boolean).forEach((k) => map.set(String(k), r)); });
    return map;
  }
  const schoolForSms = (me) => { const s = me && me.sender; return (s && Array.isArray(s.schoolPrefixes) && s.schoolPrefixes[0]) || (me && me.schoolName) || ''; };

  /** The batch plan: everything needed to draw the certificates and write the SMS later (resume). */
  async function buildPlan({ engine, exam, classes, settings, schoolId, me, includeSchoolWide, onStatus }) {
    const st = { ...settings, categories: { ...settings.categories } };
    // One class's results: class lists only. Whole-school lists and staff rankings need every class.
    if (!includeSchoolWide) { st.categories.schoolOverall = false; st.categories.improvedSchool = false; st.categories.teachers = false; st.categories.workers = false; }
    const improve = st.categories.improvedSchool || st.categories.improvedClass;
    const res = await V.computeStudentAwards({ engine, exam, classes, compare: improve ? 'auto' : 'none', settings: st,
      onProgress: (p) => onStatus && onStatus(p.phase === 'previous' ? `Waliomarika: ${p.className}…` : `Washindi: ${p.className} (${p.i + 1}/${p.n})…`) });
    const roster = await rosterMap(exam.year);
    const owners = E.bundleByOwner(res.awards).map((o) => {
      const row = roster.get(String(o.adm));
      const cls = res.perClass.find((c) => c.className === o.className);
      const s = cls && cls.students.find((x) => x.adm === o.adm);
      return { ...o, kind: 'student', phone: (row && row.parentContact) || (s && s.parentContact) || '' };
    });
    if (st.categories.teachers || st.categories.workers) {
      if (onStatus) onStatus('Walimu na wafanyakazi bora…');
      const staff = await V.computeStaffAwards({ read, P, isSocrates: schoolId === 'socrates-school', year: exam.year, perClass: res.perClass, settings: st, untilYmd: ymdTodayEat() });
      E.bundleByOwner(staff.awards).forEach((o) => {
        const first = o.awards[0];
        owners.push({ ...o, kind: 'staff', role: first.role || '', className: first.role || '', phone: first.phone || '', values: { nafasi: E.nafasiWord(first.position), kundi: E.staffKundi(first) } });
      });
    }
    return { v: 1, exam, title: snap.examTitle(exam), owners, school: schoolForSms(me), settings: st };
  }

  async function withRetry(fn, tries) {
    let last = null;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (err) { last = err; if (err && err.status && err.status < 500 && err.status !== 429) break; await sleep(1500 * (i + 1)); }
    }
    throw last;
  }

  /** Draw + store every certificate not stored yet, then save the final SMS. Resumable. */
  async function finishBatch({ svc, schoolId, me, batch, plan, templates, onProgress, excluded }) {
    const brand = await brandFor(schoolId, me);
    const titles = V.examTitles(plan.exam);
    const ctx = { school: brand, exam: plan.exam, titles, issuedDate: new Date(), footer: `VERIFIED BY SOMAP · ${titles.en.toUpperCase()}` };
    const stored = new Map(((await svc.listCerts(schoolId, batch.batch_ref)).certs || []).map((c) => [c.owner_ref, c.key]));
    const skip = excluded || new Set();
    const owners = plan.owners.filter((o) => !skip.has(o.ref) && core.normalizeTzPhone(o.phone).status === 'VALID');
    for (let i = 0; i < owners.length; i++) {
      const o = owners[i];
      if (stored.has(o.ref)) continue;
      if (onProgress) onProgress(i, owners.length, o);
      const pdf = await V.renderOwnerPdf(o, ctx);
      const up = await withRetry(() => svc.createCert(schoolId, { batch: batch.batch_ref, owner: o.ref, filename: pdf.filename, pages: pdf.pages, kind: o.kind, title: plan.title }, pdf.bytes), 3);
      stored.set(o.ref, up.key);
    }
    const { messages } = V.buildMessages({
      entries: owners.map((o) => ({ phone: o.phone, ref: o.ref, person: { kind: o.kind, name: o.name, link: snap.reportUrl(stored.get(o.ref)), awards: o.awards, values: o.values } })),
      school: plan.school || schoolForSms(me), examTitle: plan.title, templates,
    });
    const saved = await svc.vyetiBatchMessages(schoolId, batch.id, messages.map((m) => ({ phone: m.phone, text: m.text, ref: m.ref })));
    return saved;
  }

  async function loadTemplates(svc, schoolId) {
    try { return V.templatesFrom((await svc.listTemplates(schoolId)).templates || []); } catch (_) { return { ...E.DEFAULT_TEMPLATES }; }
  }

  // ------------------------------------------------------------------ Matokeo hook
  /**
   * Right after a results SMS. scope: Matokeo's "Kwa nani" ('all' | 'class' | 'one').
   * Whole-school lists only when the whole school's results went out; nothing for one parent.
   */
  async function afterResults({ engine, exam, classes, scope, schoolId, svc, me, resultsCampaignId, onStatus }) {
    const say = (t) => { if (onStatus) onStatus(t); };
    if (scope === 'one') return { skipped: 'one-parent' };
    let settings = null;
    try { settings = (await svc.vyetiSettings(schoolId)).settings; } catch (_) { settings = null; }
    if (!settings || settings.auto === false) return { skipped: 'auto-off' };
    const fullExam = { year: String(exam.year), key: exam.key, label: exam.label, month: exam.key === 'monthly' ? exam.month : '' };
    const batchRef = V.batchRef(fullExam);
    say('Vyeti: inatafuta washindi wa mtihani huu…');
    const plan = await buildPlan({ engine, exam: fullExam, classes, settings, schoolId, me, includeSchoolWide: scope === 'all', onStatus: (t) => say('Vyeti: ' + t) });
    if (!plan.owners.length) { say('Vyeti: hakuna washindi wa kutumiwa.'); return { skipped: 'no-winners' }; }
    // Same exam already sent before (e.g. another class later): leave those owners out.
    let already = new Set();
    try {
      const list = (await svc.vyetiBatches(schoolId)).batches || [];
      const sentSame = list.filter((b) => b.batch_ref === batchRef && (b.status === 'sent' || b.status === 'sending'));
      for (const b of sentSame) {
        const full = await svc.vyetiBatch(schoolId, b.id);
        (full.messages || []).forEach((m) => String(m.ref || '').split(',').forEach((r) => already.add(r)));
      }
    } catch (_) { already = new Set(); }
    plan.owners = plan.owners.filter((o) => !already.has(o.ref));
    if (!plan.owners.length) { say('Vyeti vya mtihani huu vilishatumwa.'); return { skipped: 'already-sent' }; }
    const sendAt = Date.now() + Number(settings.delayHours || 0) * 3600 * 1000;
    const created = await svc.vyetiCreateBatch(schoolId, { batchRef, kind: 'exam', title: plan.title, sendAt, plan, source: 'matokeo', sourceCampaignId: resultsCampaignId || '', ownersTotal: plan.owners.length, replace: true });
    const batch = created.batch;
    say(`Vyeti ${plan.owners.length}: vinachorwa na kuhifadhiwa (usifunge ukurasa)…`);
    const templates = await loadTemplates(svc, schoolId);
    const saved = await finishBatch({ svc, schoolId, me, batch, plan, templates, onProgress: (i, n, o) => say(`Vyeti: ${i + 1}/${n} • ${o.name}`) });
    say(`Vyeti viko tayari: ujumbe ${saved.messages}, SMS ${saved.units}. Vitatumwa ${new Date(sendAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} (badilisha kwenye Mawasiliano › Vyeti).`);
    return { batch: saved.batch, messages: saved.messages, units: saved.units };
  }

  /** Finish a batch whose certificates were not all drawn (page closed early). */
  async function resume({ svc, schoolId, me, id, onProgress }) {
    const full = await svc.vyetiBatch(schoolId, id);
    const plan = JSON.parse(full.batch.plan || '{}');
    if (!plan.owners) throw new Error('Kundi hili halina orodha ya washindi.');
    const templates = await loadTemplates(svc, schoolId);
    return finishBatch({ svc, schoolId, me, batch: full.batch, plan, templates, onProgress });
  }

  // ------------------------------------------------------------------ Vyeti page: "Otomatiki"
  function initPage({ state, svc, ui }) {
    const $ = (id) => document.getElementById(id);
    const schoolId = state.schoolId;
    let timer = null;
    const toLocalInput = (ms) => { const d = new Date(ms); const off = d.getTimezoneOffset() * 60000; return new Date(ms - off).toISOString().slice(0, 16); };
    const left = (ms) => {
      const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
      const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
      return s <= 0 ? 'sasa hivi (ndani ya dakika 10)' : `${h ? h + 'h ' : ''}${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
    };
    function catsOf(plan) {
      const c = {};
      (plan.owners || []).forEach((o) => o.awards.forEach((a) => {
        const k = a.type === 'teacher' ? 'Walimu bora' : a.type === 'worker' ? 'Wafanyakazi bora' : a.type === 'improved' ? (a.scope === 'school' ? 'Walioimarika shule nzima' : 'Walioimarika darasani')
          : a.type === 'subject' ? 'Bora kwa somo' : a.scope === 'school' ? 'Bora shule nzima' : 'Bora darasani';
        c[k] = (c[k] || 0) + 1;
      }));
      return c;
    }
    async function load() {
      let list = [];
      try { list = (await svc.vyetiBatches(schoolId)).batches || []; } catch (err) { $('autoList').innerHTML = `<div class="alert bad">${esc(err.message || err)}</div>`; return; }
      const s = state.settings || {};
      $('autoIntro').textContent = s.auto === false
        ? 'Vyeti otomatiki VIMEZIMWA kwenye Mipangilio. Vyeti vinatumwa kwa mkono tu.'
        : `Kila matokeo yanapotumwa kwa SMS (Matokeo), vyeti vya mtihani huo vinaandaliwa na kutumwa baada ya saa ${s.delayHours ?? 24}${s.needsApproval ? ', baada ya idhini ya Mwalimu Mkuu' : ''}. Unaweza kutuma sasa, kubadilisha muda au kusitisha.`;
      const pending = list.filter((b) => b.status === 'preparing');
      $('pendingBox').innerHTML = pending.map((b) => `<div class="alert warn"><b>Vyeti havijakamilika:</b> ${esc(b.title || b.batch_ref)} — <button class="btn secondary" type="button" data-resume="${esc(b.id)}"><i class="fas fa-play"></i> Kamilisha sasa</button> <span class="small" data-resume-text="${esc(b.id)}"></span></div>`).join('')
        + list.filter((b) => b.status === 'held').map((b) => `<div class="alert bad"><b>Vyeti vimesimama:</b> ${esc(b.title || b.batch_ref)} — ${esc(HOLD_SW[b.hold_reason] || b.hold_reason)}</div>`).join('');
      if (!list.length) { $('autoList').innerHTML = '<div class="muted">Bado hakuna kundi la vyeti. Kundi linaundwa kila matokeo yakitumwa kutoka Matokeo.</div>'; wire(list); return; }
      const cards = [];
      for (const b of list.slice(0, 12)) {
        const active = ['preparing', 'scheduled', 'held'].includes(b.status);
        let plan = { owners: [] };
        if (active || b.status === 'sending') { try { plan = JSON.parse((await svc.vyetiBatch(schoolId, b.id)).batch.plan || '{}'); } catch (_) { plan = { owners: [] }; } }
        const students = (plan.owners || []).filter((o) => o.kind === 'student').length;
        const staff = (plan.owners || []).filter((o) => o.kind === 'staff').length;
        const cats = catsOf(plan);
        const badge = b.status === 'sent' ? 'ok' : b.status === 'held' || (b.status === 'preparing' && b.hold_reason) ? 'bad' : b.status === 'cancelled' ? '' : 'warn';
        const canApprove = b.needs_approval && !b.approved && APPROVER.includes(state.me.role);
        cards.push(`<div class="card" style="margin:8px 0">
          <div class="row" style="justify-content:space-between"><b>${esc(b.title || b.batch_ref)}</b><span class="badge ${badge}">${esc(STATUS_SW[b.status] || b.status)}${b.needs_approval ? (b.approved ? ' • imeidhinishwa' : ' • inahitaji idhini') : ''}</span></div>
          ${b.hold_reason ? `<div class="small" style="color:var(--bad)">${esc(HOLD_SW[b.hold_reason] || b.hold_reason)}</div>` : ''}
          ${active ? `<div class="row" style="margin:6px 0"><span class="small muted">Itatumwa ${esc(new Date(b.send_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))} • baada ya</span> <span class="countdown" data-countdown="${b.send_at}">${esc(left(b.send_at))}</span></div>` : ''}
          <div class="stats">
            <div class="stat"><div class="v">${fmt(students)}</div><div class="l">Watoto</div></div>
            <div class="stat"><div class="v">${fmt(b.messages_total || 0)}</div><div class="l">Ujumbe (wazazi + wafanyakazi)</div></div>
            <div class="stat"><div class="v">${fmt(staff)}</div><div class="l">Wafanyakazi</div></div>
            <div class="stat"><div class="v">${fmt(b.status === 'sent' ? b.units_used : b.est_units || 0)}</div><div class="l">SMS ${b.status === 'sent' ? 'zilizotumika' : 'zitakazotumika'}</div></div>
            ${b.status === 'sent' || b.status === 'sending' ? `<div class="stat ok"><div class="v">${fmt(b.sent_count || 0)}</div><div class="l">Zimetumwa</div></div>` : `<div class="stat"><div class="v">${fmt(ui.balance())}</div><div class="l">Salio</div></div>`}
          </div>
          ${Object.keys(cats).length ? `<div class="small muted" style="margin-top:6px">${Object.entries(cats).map(([k, n]) => `${esc(k)}: ${n}`).join(' • ')}</div>` : ''}
          ${active ? `<div class="row" style="margin-top:8px">
            <button class="btn gold" type="button" data-act="send_now" data-id="${esc(b.id)}" ${b.status === 'preparing' ? 'disabled title="Kamilisha vyeti kwanza"' : ''}><i class="fas fa-paper-plane"></i> Tuma sasa</button>
            <input type="datetime-local" data-when="${esc(b.id)}" value="${esc(toLocalInput(b.send_at))}" style="width:auto">
            <button class="btn secondary" type="button" data-act="reschedule" data-id="${esc(b.id)}"><i class="fas fa-clock"></i> Badilisha muda</button>
            ${canApprove ? `<button class="btn" type="button" data-act="approve" data-id="${esc(b.id)}"><i class="fas fa-check"></i> Idhinisha</button>` : ''}
            <button class="btn ghost" type="button" data-names="${esc(b.id)}"><i class="fas fa-user-minus"></i> Ondoa majina</button>
            <button class="btn danger" type="button" data-act="cancel" data-id="${esc(b.id)}"><i class="fas fa-ban"></i> Sitisha</button></div>
            <div data-names-box="${esc(b.id)}"></div>` : ''}
        </div>`);
      }
      $('autoList').innerHTML = cards.join('');
      wire(list);
    }
    function wire(list) {
      document.querySelectorAll('[data-resume]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.dataset.resume;
          const out = document.querySelector(`[data-resume-text="${id}"]`);
          btn.disabled = true;
          try {
            await resume({ svc, schoolId, me: state.me, id, onProgress: (i, n, o) => { out.textContent = `Vyeti ${i + 1}/${n}: ${o.name}`; } });
            out.textContent = 'Vimekamilika.';
            await load();
          } catch (err) { out.textContent = 'Imeshindwa: ' + (err.message || err); btn.disabled = false; }
        };
      });
      document.querySelectorAll('[data-act]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.dataset.id; const action = btn.dataset.act;
          const b = list.find((x) => x.id === id);
          let sendAt;
          if (action === 'reschedule') {
            const v = document.querySelector(`[data-when="${id}"]`).value;
            sendAt = v ? new Date(v).getTime() : NaN;
            if (!Number.isFinite(sendAt)) { alert('Chagua tarehe na saa.'); return; }
          }
          if (action === 'send_now') {
            await ui.refreshMe();
            if (Number(b.est_units || 0) > ui.balance()) { alert(`Salio halitoshi: SMS ${b.est_units} zinahitajika, salio ni ${ui.balance()}. Hakuna kilichotumwa.`); return; }
            if (!confirm(`Tuma vyeti vya ${b.title} SASA?\nUjumbe: ${b.messages_total}\nSMS: ${b.est_units}\nHali: ${state.me.mode}`)) return;
          }
          if (action === 'cancel' && !confirm(`Sitisha vyeti vya ${b.title}? Havitatumwa.`)) return;
          btn.disabled = true;
          try { await svc.vyetiUpdateBatch(schoolId, { id, action, sendAt }); } catch (err) { alert(err.message || err); }
          await ui.refreshMe();
          await load();
        };
      });
      document.querySelectorAll('[data-names]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.dataset.names;
          const box = document.querySelector(`[data-names-box="${id}"]`);
          box.innerHTML = '<div class="muted small">Inapakia…</div>';
          const full = await svc.vyetiBatch(schoolId, id);
          const plan = JSON.parse(full.batch.plan || '{}');
          const sentRefs = new Set((full.messages || []).flatMap((m) => String(m.ref || '').split(',')));
          const owners = (plan.owners || []).filter((o) => !full.messages.length || sentRefs.has(o.ref));
          box.innerHTML = `<div class="tablewrap" style="margin-top:8px;max-height:300px"><table><thead><tr><th></th><th>Jina</th><th>Vyeti</th></tr></thead><tbody>
            ${owners.map((o) => `<tr><td><input type="checkbox" data-keep="${esc(o.ref)}" checked></td><td>${esc(o.name)} <span class="small muted">${esc(o.className || '')}</span></td><td class="small">${o.awards.map((a) => esc(a.type === 'teacher' ? 'Mwalimu bora ' + a.position : a.type === 'worker' ? 'Mfanyakazi bora ' + a.position : E.awardPhrase(a, true))).join(', ')}</td></tr>`).join('')}
            </tbody></table></div><div class="row" style="margin-top:6px"><button class="btn" type="button" data-save-names><i class="fas fa-floppy-disk"></i> Hifadhi (ondoa wasiotikiwa)</button><span class="small muted" data-names-status></span></div>`;
          box.querySelector('[data-save-names]').onclick = async () => {
            const removed = new Set(Array.from(box.querySelectorAll('[data-keep]')).filter((c) => !c.checked).map((c) => c.dataset.keep));
            (plan.owners || []).forEach((o) => { if (full.messages.length && !sentRefs.has(o.ref)) removed.add(o.ref); });
            box.querySelector('[data-names-status]').textContent = 'Inahifadhi…';
            try {
              const templates = await loadTemplates(svc, schoolId);
              await finishBatch({ svc, schoolId, me: state.me, batch: full.batch, plan, templates, excluded: removed });
              await load();
            } catch (err) { box.querySelector('[data-names-status]').textContent = 'Imeshindwa: ' + (err.message || err); }
          };
        };
      });
      clearInterval(timer);
      timer = setInterval(() => { document.querySelectorAll('[data-countdown]').forEach((el) => { el.textContent = left(Number(el.dataset.countdown)); }); }, 1000);
    }
    load();
    return { reload: load };
  }

  window.SomapVyetiAuto = { afterResults, resume, initPage, buildPlan, finishBatch };
}());
