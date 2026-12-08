/*
 * approvals.html add-on: "Fomu ya Kujiunga" card (online joining forms waiting for the NMB check).
 * Added beside the existing queue; nothing in approvals.js changes. The page's own guard
 * (admin only, never a secretary session) still decides who can open approvals.html, and the
 * SMS Worker refuses approval from anyone but the school admin (or HQ).
 *
 * On approval the Worker gives the form its number and sends the "Pakua" SMS. This file then
 * records the paid form the same way joining fees are recorded today:
 *   schools/{schoolId}/joiningApplications/{year}/{formId}
 *   status 'paid_form_issued', paymentVerificationStatus 'verified'  (as commitJoiningPayment does)
 * The school id comes from the form itself (locked), never from the ambient current school.
 * No phone, no health details, no photos go to Firebase. No Finance node is touched.
 */
(function () {
  'use strict';
  const C = window.SomapFomuCore;
  if (!C || !window.SomapFomuOffice) return;

  function schoolId() {
    const s = window.SOMAP && SOMAP.getSchoolId ? SOMAP.getSchoolId() : '';
    return String(s || '').trim();
  }

  async function recordApproval(form) {
    const sid = String(form.schoolId || '').trim();
    if (!sid || !C.isOn(sid)) throw new Error('Shule ya fomu haijulikani.');
    const d = form.data || {}; const c = d.child || {}; const p = d.parent || {};
    const user = firebase.auth().currentUser;
    const now = Date.now();
    const rec = {
      source: 'online-fj', formId: form.id, formNo: form.formNo || '', schoolId: sid, year: Number(form.year),
      className: form.cls, classSw: C.classSw(form.cls),
      firstName: c.first || '', middleName: c.middle || '', lastName: c.last || '', gender: c.gender === 'M' ? 'Male' : c.gender === 'F' ? 'Female' : '', dateOfBirth: c.dob || '',
      parentName: [p.first, p.last].filter(Boolean).join(' '), parentRelation: C.RELATIONS[p.relation] || '',
      paymentPlan: (C.PLANS[(d.choices || {}).plan] || {}).reg || '',
      joiningFeeAmount: Number(form.school && form.school.fee) || 0, paymentMethod: 'NMB', paymentReferenceCode: form.nmbRef || '', paidDate: form.paidDate || '',
      status: 'paid_form_issued', paymentVerificationStatus: 'verified', paymentVerifiedAt: now, paymentVerifiedByUserId: (user && user.email) || '',
      createdAt: now,
    };
    // Explicit school path (joiningApplications already lives under schools/{id} for every school).
    await firebase.database().ref(`schools/${sid}/joiningApplications/${Number(form.year)}/${form.id}`).update(rec);
  }

  function mountCard() {
    const sid = schoolId();
    if (!C.isOn(sid)) return;
    const queue = Array.from(document.querySelectorAll('section h2')).find((h) => /Pending Approvals Queue/i.test(h.textContent || ''));
    const anchor = queue ? queue.closest('section') : null;
    const sec = document.createElement('section');
    sec.id = 'fomuApprovalsSection';
    sec.style.margin = '0 0 24px';
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor); else document.body.appendChild(sec);
    const note = document.createElement('p');
    note.style.cssText = 'color:#cbd5e1;font-size:13px;margin:6px 4px 0';
    note.textContent = 'Fomu ya Kujiunga: fungua fomu, hakikisha Ref ya NMB kwenye taarifa ya benki, kisha Thibitisha au Kataa (kwa sababu). Namba ya fomu hutolewa wakati wa kuthibitisha.';
    const host = document.createElement('div');
    sec.appendChild(host); sec.appendChild(note);
    window.SomapFomuOffice.mount(host, { schoolId: sid, auth: { google: true }, view: 'approvals', onApproved: recordApproval });
  }

  function start() {
    const auth = firebase.auth();
    const go = (u) => { if (u && !document.getElementById('fomuApprovalsSection')) mountCard(); };
    if (auth.currentUser) go(auth.currentUser);
    auth.onAuthStateChanged(go);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
