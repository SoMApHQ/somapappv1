/*
 * admission.html add-on: "Wamelipia fomu — wanasubiri kuripoti" (online joining forms) + "Jiunge sasa".
 *
 * - Lists approved forms for the working year and the next year (from the SMS Worker).
 * - "Jiunge sasa" works only when the working year equals the form's year AND it is on/after
 *   1 January of that year (Tanzania time). It opens the EXISTING Student Registration form,
 *   pre-filled, with the joining fee LOCKED to the paid NMB record (amount, NMB ref, NMB · form no,
 *   bank, paid date). The normal flow then runs unchanged (duplicate check, shifted check,
 *   admissionsPending, approval).
 * - When that registration is saved (the page's own admissionsPending record appears with the same
 *   NMB reference), the form is marked joined: the Worker deletes the parent's phone, and
 *   schools/{id}/joiningApplications/{year}/{formId} gets status 'registration_submitted'.
 * - A plain "Register Student" for a child who already has a paid form gets a warning instead of a
 *   second joining fee.
 * Nothing here writes students, enrollments or Finance.
 */
(function () {
  'use strict';
  const C = window.SomapFomuCore;
  const F = window.SomapAdaFees;
  const A = window.SomapAdaCore;
  if (!C || !window.SomapFomuOffice) return;
  const $ = (id) => document.getElementById(id);
  const schoolId = () => String(window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '').trim();
  const workingYear = () => Number((window.somapYearContext && window.somapYearContext.getSelectedYear && window.somapYearContext.getSelectedYear()) || new Date().getFullYear());
  let current = null;     // the form being joined right now
  let waiting = [];       // approved forms (for the plain-registration warning)

  function authFor() {
    let sess = null;
    try { sess = JSON.parse(sessionStorage.getItem('somap.secretarySession') || 'null'); } catch (_) { sess = null; }
    const u = window.firebase && firebase.auth ? firebase.auth().currentUser : null;
    if (u) return { google: true };
    if (sess && sess.workerId) return { desk: sess.workerId };
    const w = localStorage.getItem('workerId');
    return w ? { desk: w } : { google: true };
  }

  function setVal(id, v) { const el = $(id); if (el && v !== undefined && v !== null) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } }
  function lock(id, on) {
    const el = $(id); if (!el) return;
    if (el.tagName === 'SELECT') { el.style.pointerEvents = on ? 'none' : ''; el.tabIndex = on ? -1 : 0; } else el.readOnly = on;
    el.style.background = on ? '#fbf1d6' : '';
    el.title = on ? 'Imefungwa: ada ya fomu imeshalipwa NMB (Fomu ya Kujiunga).' : '';
  }
  function setFile(id, blob, name) {
    const el = $(id); if (!el || !blob) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(new File([blob], name, { type: blob.type || 'application/octet-stream' }));
      el.files = dt.files;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) { console.warn('Fomu: file prefill failed', id, err); }
  }
  function ensurePlanOption() {
    const sel = $('paymentPlan');
    if (sel && !Array.from(sel.options).some((o) => o.value === '4-instalments')) {
      const o = document.createElement('option'); o.value = '4-instalments'; o.textContent = '4 Instalments (Class 4, 6, 7)';
      const six = Array.from(sel.options).find((x) => x.value === '6-instalments');
      sel.insertBefore(o, six ? six.nextSibling : null);
    }
  }
  function classFee(year, cls) {
    const fees = F && F.forYear(year);
    const plan = fees && A && A.planFor(fees, cls);
    return plan ? plan.yearFee : '';
  }
  async function joiningLetter(form, files) {
    if (!window.SomapFomuPdf) return null;
    try {
      await window.SomapFomuPdf.ensureLibs();
      const toUrl = (b) => new Promise((res) => { if (!b) { res(null); return; } const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(b); });
      const doc = window.SomapFomuPdf.build(form, { child: await toUrl(files.child_photo), parent: await toUrl(files.parent_photo), key: form.key });
      return doc.output('blob');
    } catch (err) { console.warn('Fomu: PDF for joining letter failed', err); return null; }
  }

  function unlockAll() {
    ['joiningFeeAmount', 'joiningFeeReference', 'joiningFeeReceivedBy', 'joiningFeeMethod', 'joiningFeePaidAt', 'classLevel'].forEach((id) => lock(id, false));
    const b = $('fomuJoinBanner'); if (b) b.remove();
  }

  async function onJoin(form, files, helpers) {
    if (Number(form.year) !== workingYear()) throw new Error(`Badilisha mwaka wa kazi kuwa ${form.year} kwanza.`);
    const sid = String(form.schoolId);
    const rec = (await firebase.database().ref(`schools/${sid}/joiningApplications/${form.year}/${form.id}`).once('value')).val() || {};
    if (rec.status === 'registration_submitted' || rec.status === 'admitted') {
      if (!confirm(`Mtoto huyu ameshasajiliwa (${rec.status}). Usimsajili mara mbili.\n\nBonyeza OK kufungua fomu hata hivyo (mf. kama usajili wa awali ulikataliwa).`)) return;
    }
    const d = form.data || {}; const c = d.child || {}; const p = d.parent || {}; const p2 = d.parent2 || {}; const ch = d.choices || {};
    $('openRegistrationModal').click();
    await new Promise((r) => setTimeout(r, 150));
    ensurePlanOption();
    current = { form, helpers, ref: `NMB ${form.nmbRef}` };
    setVal('firstName', C.titleName(c.first)); setVal('middleName', C.titleName(c.middle)); setVal('lastName', C.titleName(c.last));
    setVal('gender', c.gender === 'M' ? 'Male' : c.gender === 'F' ? 'Female' : '');
    setVal('dob', c.dob); setVal('birthCertNumber', c.birthCert);
    setVal('classLevel', form.cls); lock('classLevel', true);
    setVal('residentialAddress', c.residence || p.residence);
    setVal('primaryParentName', [p.first, p.middle, p.last].filter(Boolean).map(C.titleName).join(' '));
    if (form.phone && !/\*/.test(form.phone)) setVal('primaryParentContact', form.phone);
    setVal('relationshipToStudent', C.RELATIONS[p.relation] || '');
    if (p2.first) setVal('secondaryGuardian', `${C.titleName(p2.first)} ${C.titleName(p2.last || '')} ${p2.phone || ''}`.trim());
    setVal('employmentStatus', p.occupation);
    setVal('boardingStatus', 'Day Scholar');
    const plan = (C.PLANS[ch.plan] || {}).reg;
    if (plan) setVal('paymentPlan', plan);
    // Q13 (memo): the CLASS fee is pre-filled; any discount plan goes through paymentedits + approvals as today.
    const fee = classFee(form.year, form.cls); if (fee) setVal('feePerYear', fee);
    setVal('joiningFeeAmount', Number(form.school && form.school.fee) || 10000);
    setVal('joiningFeeReference', current.ref);
    setVal('joiningFeeReceivedBy', `NMB · ${form.formNo}`);
    setVal('joiningFeeMethod', 'bank');
    setVal('joiningFeePaidAt', form.paidDate);
    ['joiningFeeAmount', 'joiningFeeReference', 'joiningFeeReceivedBy', 'joiningFeeMethod', 'joiningFeePaidAt'].forEach((id) => lock(id, true));
    setFile('passportPhoto', files.child_photo, `${form.formNo}-mtoto.jpg`);
    if (files.medical) setFile('medicalDocsUpload', files.medical, `${form.formNo}-cheti-cha-daktari.${files.medical.type === 'application/pdf' ? 'pdf' : 'jpg'}`);
    const letter = await joiningLetter(form, files);
    if (letter) setFile('joiningLetterUpload', letter, `${form.formNo}.pdf`);
    const banner = document.createElement('div');
    banner.id = 'fomuJoinBanner';
    banner.style.cssText = 'background:linear-gradient(120deg,#0a1a3f,#13306b);color:#fff;border-radius:12px;padding:10px 12px;margin:0 0 10px;font-weight:600';
    banner.innerHTML = `📝 Jiunge sasa: <b style="color:#e9c46a">${C.classLong(form.cls)} · ${form.year}</b> · ${form.formNo}. Ada ya fomu imeshalipwa NMB (imefungwa). Kamilisha sehemu zilizobaki kisha bonyeza Register.`;
    const formEl = $('registrationForm'); if (formEl && !$('fomuJoinBanner')) formEl.insertBefore(banner, formEl.firstChild);
    watchSaved(sid, form);
  }

  // The page's own submit writes admissionsPending/{year}; when our NMB reference appears there, the child has joined.
  let watching = null;
  function watchSaved(sid, form) {
    if (watching) watching.off();
    const ref = firebase.database().ref(SOMAP.P(`admissionsPending/${workingYear()}`)).limitToLast(10);
    const handler = async (snap) => {
      const v = snap.val() || {};
      if (!current || current.form.id !== form.id) return;
      if (String(v.payment && v.payment.reference) !== current.ref) return;
      const done = current; current = null; ref.off('child_added', handler); watching = null;
      try {
        await firebase.database().ref(`schools/${sid}/joiningApplications/${form.year}/${form.id}`).update({
          status: 'registration_submitted', admissionDraftId: snap.key, reservedStudentKey: v.reservedStudentKey || '', registeredAt: Date.now(),
        });
        await done.helpers.markJoined(v.reservedStudentKey || snap.key);
      } catch (err) { console.warn('Fomu: could not mark joined', err); }
      unlockAll();
      if (widget) widget.reload();
    };
    ref.on('child_added', handler);
    watching = { off: () => ref.off('child_added', handler) };
  }

  // Plain "Register Student" for a child who already paid an online form: warn (no second joining fee).
  function guardPlainRegistration() {
    const formEl = $('registrationForm'); if (!formEl) return;
    formEl.addEventListener('submit', (e) => {
      if (current) return; // a Jiunge sasa registration
      if ($('recordKey') && $('recordKey').value) return; // editing an existing student
      const first = C.upperName(($('firstName') || {}).value); const last = C.upperName(($('lastName') || {}).value); const dob = ($('dob') || {}).value;
      const hit = waiting.find((f) => { const c = (f.data && f.data.child) || {}; return C.upperName(c.first) === first && (C.upperName(c.last) === last || (dob && c.dob === dob)); });
      if (hit && !confirm(`Mtoto huyu ana fomu ${hit.formNo} iliyolipiwa NMB (${C.classLong(hit.cls)} ${hit.year}). Tumia "Jiunge sasa" ili asilipe ada ya fomu mara ya pili.\n\nBonyeza OK kuendelea hata hivyo.`)) {
        e.preventDefault(); e.stopImmediatePropagation();
      }
    }, true);
    const close = $('closeModal'); if (close) close.addEventListener('click', () => { current = null; unlockAll(); });
  }

  let widget = null;
  function mount() {
    const sid = schoolId();
    if (!C.isOn(sid)) return;
    const anchor = $('openRegistrationModal');
    const host = document.createElement('div');
    host.id = 'fomuWaiting';
    host.style.margin = '0 0 18px';
    const container = anchor ? anchor.closest('section, .bg-white, .card, main') : null;
    if (container && container.parentNode) container.parentNode.insertBefore(host, container); else document.body.prepend(host);
    widget = window.SomapFomuOffice.mount(host, { schoolId: sid, auth: authFor(), view: 'admission', workingYear: workingYear(), onJoin });
    window.SomapFomuOffice.client({ schoolId: sid, auth: authFor() }).list(workingYear()).then((r) => { waiting = (r.forms || []).filter((f) => f.status === 'approved'); }).catch(() => {});
    window.SomapFomuOffice.client({ schoolId: sid, auth: authFor() }).list(workingYear() + 1).then((r) => { waiting = waiting.concat((r.forms || []).filter((f) => f.status === 'approved')); }).catch(() => {});
    guardPlainRegistration();
  }

  function start() {
    const go = () => { if (!$('fomuWaiting')) mount(); };
    if (window.firebase && firebase.auth) {
      let fired = false;
      const t = setTimeout(() => { if (!fired) { fired = true; go(); } }, 2500); // secretary sessions have no Google user
      firebase.auth().onAuthStateChanged(() => { if (!fired) { fired = true; clearTimeout(t); go(); } });
    } else go();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
