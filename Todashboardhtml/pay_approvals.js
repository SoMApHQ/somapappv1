/*
 * approvals.html add-on: parents' payments ("Lipa sasa", somapv2i.com/s/) and the after-approval work for
 * every school-fee / transport payment.
 *
 * 1. Sync: each payment a parent sent (held in the SMS Worker, D1) becomes, from this logged-in staff
 *    browser, exactly what finance.html Record Payment writes (fees) or what transportpayments.html Save
 *    Payment writes (transport): same nodes, same shape. The reference was already checked by the Worker.
 * 2. verify(record): before approving a parent's payment, it must still be waiting in the Worker.
 * 3. decided(record, decision, reason) after ANY finance / transport / graduation decision:
 *    - the payment-reference index learns the outcome (approved refs stay blocked; rejected refs are freed);
 *    - approved fee / transport payments get a receipt number (SOC-2027-000001...);
 *    - the child's statement snapshot is refreshed by finance.html itself (hidden frame);
 *    - a parent's own payment: the parent gets the SMS (approved + receipt link, or the reason).
 * Paths use the school captured at the start of each step, never the ambient school mid-flight.
 */
(function () {
  'use strict';
  if (!window.SomapSms) return;
  const svc = window.SomapSms.create();
  const REASONS = ['Ref haionekani benki', 'Kiasi si sahihi', 'Mtoto si sahihi', 'Slip haisomeki', 'Malipo yamerudiwa', 'Nyingine'];
  const MONTHS = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const schoolId = () => String((window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || '').trim();
  const prefixFor = (sid) => (sid === 'socrates-school' ? '' : `schools/${sid}/`);
  const db = () => firebase.database();
  const who = () => (firebase.auth().currentUser && firebase.auth().currentUser.email) || 'approvals';
  const noonMs = (iso) => Date.parse(`${iso}T12:00:00+03:00`);
  let syncing = null;
  let summary = { waiting: 0 };

  async function api(method, path, body) {
    const user = firebase.auth().currentUser;
    if (!user) throw new Error('Not signed in');
    const r = await fetch((window.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev') + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await user.getIdToken() }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.message || 'HTTP ' + r.status);
    return data;
  }

  function feeRecord(sub, approvalId, by) {
    const ts = noonMs(sub.paid_date);
    const payment = { amount: sub.amount, method: sub.method, note: sub.note || '', timestamp: ts, recordedBy: by, referenceCode: sub.ref, paidBy: sub.paid_by, payerContact: sub.payer_contact };
    return {
      approvalId, sourceModule: 'finance', studentAdm: sub.adm || sub.student_id, studentName: sub.name, className: sub.cls || '', parentContact: sub.payer_contact,
      amountPaidNow: sub.amount, paymentMethod: sub.method, paymentReferenceCode: sub.ref, datePaid: ts, paidBy: sub.paid_by, payerContact: sub.payer_contact,
      recordedBy: by, status: 'pending', academicYear: String(sub.year), forYear: Number(sub.year), notes: sub.note || '', refCheck: 'checked',
      createdAt: firebase.database.ServerValue.TIMESTAMP,
      modulePayload: {
        studentKey: sub.student_id, parentSubmission: { id: sub.id }, payment,
        breakdown: [
          { label: 'Chanzo', value: 'Mzazi (Lipa sasa, kiungo cha SMS)' },
          { label: 'Ref', value: `${sub.ref} (imekaguliwa: haijatumika)` },
          { label: 'Academic Year', value: String(sub.year) },
          { label: 'Paid By', value: sub.paid_by },
          { label: 'Payer Contact', value: sub.payer_contact },
        ],
      },
    };
  }

  // Exactly the four writes of transportpayments.html savePayment(), for the year the money was paid in.
  function transportWrites(prefix, sub, approvalId, by) {
    const month = Number(sub.transport_month);
    // The year of the bus month nearest to the payment date (December bus paid in January = last year).
    const paidMs = noonMs(sub.paid_date); const py = new Date(paidMs + 3 * 3600 * 1000).getUTCFullYear();
    const year = String([py - 1, py, py + 1].reduce((best, c) => (Math.abs(Date.UTC(c, month - 1, 15) - paidMs) < Math.abs(Date.UTC(best, month - 1, 15) - paidMs) ? c : best), py));
    const monthName = MONTHS[month] || `Month ${month}`;
    const paidAt = noonMs(sub.paid_date);
    const timestamp = Date.now();
    const ledgerKey = db().ref(`${prefix}years/${year}/transportLedgers/${sub.student_id}/payments`).push().key;
    const canonKey = db().ref(`${prefix}years/${year}/transportPayments/${sub.student_id}`).push().key;
    const paymentData = { month: monthName, amount: sub.amount, method: sub.method, ref: sub.ref, payerName: sub.paid_by, paidAt, notes: sub.note || null, createdBy: 'parent', createdByUid: null, approved: false, approvedBy: null, approvedAt: null, timestamp };
    const u = {};
    u[`${prefix}years/${year}/transportLedgers/${sub.student_id}/payments/${ledgerKey}`] = paymentData;
    u[`${prefix}years/${year}/transportPayments/${sub.student_id}/${canonKey}`] = { month, amount: sub.amount, method: sub.method, reference: sub.ref, payerName: sub.paid_by, paidAt, notes: sub.note || '', status: 'pending', createdAt: timestamp };
    u[`${prefix}pendingApprovals/transportPayments/${ledgerKey}`] = { year, studentId: sub.student_id, admissionNumber: sub.adm || sub.student_id, studentName: sub.name, parentPhone: sub.payer_contact, paymentRef: ledgerKey, ...paymentData, queuedAt: timestamp };
    u[`${prefix}approvalsPending/${approvalId}`] = {
      approvalId, sourceModule: 'transport', studentAdm: sub.adm || sub.student_id, studentName: sub.name, className: sub.cls || '', parentContact: sub.payer_contact,
      amountPaidNow: sub.amount, paymentMethod: sub.method, paymentReferenceCode: sub.ref, payerName: sub.paid_by, paymentDate: sub.paid_date, datePaid: paidAt,
      recordedBy: by, status: 'pending', notes: sub.note || '', forYear: Number(year), academicYear: year, refCheck: 'checked',
      createdAt: firebase.database.ServerValue.TIMESTAMP, paymentRef: ledgerKey,
      modulePayload: {
        studentKey: sub.student_id, paymentRef: ledgerKey, parentSubmission: { id: sub.id },
        payment: { studentId: sub.student_id, month, year, amount: sub.amount, method: sub.method, reference: sub.ref, payerName: sub.paid_by, paidAt, notes: sub.note || '', timestamp, recordedBy: by },
        breakdown: [{ label: 'Chanzo', value: 'Mzazi (Lipa sasa, kiungo cha SMS)' }, { label: 'Month', value: monthName }, { label: 'Year', value: year }, { label: 'Ref', value: `${sub.ref} (imekaguliwa)` }],
      },
    };
    return u;
  }

  async function sync() {
    const sid = schoolId();
    if (!sid) return null;
    if (syncing) return syncing;
    syncing = (async () => {
      const prefix = prefixFor(sid);
      const pend = await api('GET', `/s/pending?school=${encodeURIComponent(sid)}`);
      const fresh = (pend.items || []).filter((x) => x.status === 'submitted');
      summary.waiting = (pend.items || []).length;
      const by = `mzazi (Lipa sasa) • ${who()}`;
      const queued = [];
      for (const sub of fresh) {
        const approvalId = db().ref(`${prefix}approvalsPending`).push().key;
        const updates = sub.module === 'transport' ? transportWrites(prefix, sub, approvalId, by) : { [`${prefix}approvalsPending/${approvalId}`]: feeRecord(sub, approvalId, by) };
        await db().ref().update(updates);
        queued.push({ id: sub.id, approvalId });
      }
      if (queued.length) {
        await api('POST', '/s/queued', { schoolId: sid, items: queued });
        if (window.SomapApprovals && window.SomapApprovals.refresh) await window.SomapApprovals.refresh().catch(() => {});
      }
      renderCard();
      return { queued: queued.length };
    })().catch((err) => { console.warn('Parent payments sync:', err.message || err); renderCard(err); return null; }).finally(() => { syncing = null; });
    return syncing;
  }

  /** Before approving a parent's payment: it must still be waiting (no double approval). */
  async function verify(record) {
    const ps = record && record.modulePayload && record.modulePayload.parentSubmission;
    if (!ps) return;
    const pend = await api('GET', `/s/pending?school=${encodeURIComponent(schoolId())}`);
    const it = (pend.items || []).find((x) => x.id === ps.id);
    if (!it || it.approval_id !== record.approvalId) throw new Error('Malipo haya ya mzazi hayasubiri tena (yameshaamuliwa). Pakia upya ukurasa.');
  }

  function refOf(record) {
    const p = (record.modulePayload && record.modulePayload.payment) || {};
    return record.paymentReferenceCode || p.referenceCode || p.reference || p.ref || '';
  }

  // ------------------------------------------------------------------ statement refresh queue
  // After an approval, finance.html (hidden frame) recomputes the affected learners and uploads their statements.
  // That frame is the whole finance page on the SAME thread as this page: while it loads, approvals.html freezes.
  // So it runs only when the page is idle (no click or key for IDLE_MS) and all waiting learners go in ONE run
  // (only=id1,id2,...; the whole year when a class change affects everyone or the batch is large).
  const IDLE_MS = 45000;
  const queue = { years: new Map(), timer: null, running: false };
  let lastActivity = Date.now();
  // Any click or key while a run is in progress stops it (the page must answer at once); it is queued again.
  ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => {
    lastActivity = Date.now();
    if (queue.running && window.SomapFinanceBridge && window.SomapFinanceBridge.cancel) window.SomapFinanceBridge.cancel();
  }, true));
  function schedule(ms) { clearTimeout(queue.timer); queue.timer = setTimeout(runQueue, ms); }
  function refreshLater(year, studentId) {
    if (!window.SomapFinanceBridge || !year) return Promise.resolve(null);
    const y = Number(year);
    const q = queue.years.get(y) || { all: false, ids: new Set(), waiters: [] };
    if (!studentId) q.all = true; else q.ids.add(studentId);
    queue.years.set(y, q);
    lastActivity = Date.now();
    schedule(IDLE_MS);
    return new Promise((resolve) => q.waiters.push(resolve));
  }
  async function runQueue() {
    const idleFor = Date.now() - lastActivity;
    if (queue.running) { schedule(5000); return; }
    if (idleFor < IDLE_MS) { schedule(IDLE_MS - idleFor + 200); return; }
    queue.running = true;
    try {
      while (queue.years.size) {
        const [y, q] = queue.years.entries().next().value;
        queue.years.delete(y);
        let result;
        if (q.all || q.ids.size > 30) {
          result = await window.SomapFinanceBridge.refresh({ year: y, timeoutMs: 240000 });
          localStorage.setItem(`somap.stmtFull.${schoolId()}.${y}`, String(Date.now()));
        } else if (q.ids.size) {
          result = await window.SomapFinanceBridge.refresh({ year: y, only: [...q.ids].join(','), timeoutMs: 120000 });
        }
        if (result && result.error === 'cancelled') {
          // Put back (merged with anything queued meanwhile) and wait for the next idle moment.
          const again = queue.years.get(y) || { all: false, ids: new Set(), waiters: [] };
          again.all = again.all || q.all; q.ids.forEach((id) => again.ids.add(id)); again.waiters.push(...q.waiters);
          queue.years.set(y, again);
          schedule(IDLE_MS);
          return;
        }
        q.waiters.forEach((w) => w(result || null));
        if (queue.years.size && Date.now() - lastActivity < IDLE_MS) { schedule(IDLE_MS); return; }
      }
    } finally { queue.running = false; }
  }
  // Opening approvals.html refreshes the statement year in the background (at most every 6 hours).
  // The fee year statements are about: from 1 December the next year when Finance already holds it.
  async function statementYear() {
    const sid = schoolId();
    const n = new Date(Date.now() + 3 * 3600 * 1000);
    let y = n.getUTCFullYear();
    if (n.getUTCMonth() === 11) {
      const next = await db().ref(`${prefixFor(sid)}feesStructure/${y + 1}`).once('value').then((s) => s.exists()).catch(() => false);
      if (next) y += 1;
    }
    return y;
  }
  async function backgroundRefresh() {
    const sid = schoolId(); if (!sid) return;
    const y = await statementYear();
    if (Date.now() - Number(localStorage.getItem(`somap.stmtFull.${sid}.${y}`) || 0) > 6 * 3600 * 1000) refreshLater(y, null);
  }

  /** After any decision (never blocks or undoes it). */
  async function decided(record, decision, reason) {
    const mod = String(record.sourceModule || '').toLowerCase();
    if (mod === 'financeconfig' || mod === 'debttransfer' || (record.modulePayload && record.modulePayload.compliance)) {
      // Plan choices, lipa yote, per-child fees and debt transfers change one learner; class changes change many.
      if (decision === 'approved') {
        const y = Number(record.forYear || record.academicYear);
        const sid = (record.modulePayload && record.modulePayload.studentId) || record.studentId || '';
        refreshLater(y, sid || null);
      }
      return null;
    }
    if (!['finance', 'transport', 'graduation'].includes(mod) || !record.approvalId) return null;
    const sid = schoolId();
    const p = (record.modulePayload && record.modulePayload.payment) || {};
    const year = Number(record.forYear || record.academicYear || p.year || new Date().getFullYear());
    const studentKey = (record.modulePayload && (record.modulePayload.studentKey || record.modulePayload.admission)) || record.studentId || '';
    const ref = refOf(record);
    const out = {};
    if (ref) out.refs = await api('POST', '/refs/status', { schoolId: sid, items: [{ ref, approvalId: record.approvalId, studentKey, studentAdm: record.studentAdm || '', module: mod, amount: record.amountPaidNow || p.amount, year, status: decision }] }).catch((e) => ({ error: e.message }));
    let receipt = null;
    if (decision === 'approved' && (mod === 'finance' || mod === 'transport')) {
      receipt = await api('POST', '/receipts/assign', {
        schoolId: sid, year, approvalId: record.approvalId, studentId: studentKey, adm: record.studentAdm || '', name: record.studentName || '', cls: record.className || '',
        module: mod, amount: record.amountPaidNow || p.amount, ref, method: record.paymentMethod || p.method || '', paidDate: p.timestamp ? new Date(p.timestamp + 3 * 3600 * 1000).toISOString().slice(0, 10) : String(record.paymentDate || ''),
        paidBy: record.paidBy || p.paidBy || p.payerName || record.payerName || '', approvedAt: record.approvedAt || Date.now(), approvedBy: record.approvedBy || who(),
      }).catch((e) => ({ error: e.message }));
      out.receipt = receipt;
      // finance.html recomputes the child (hidden frame) so the statement and the receipt's year summary are current.
      // Queued: runs when the page is idle, together with the other approvals (never freezes approving).
      if (window.SomapFinanceBridge && mod === 'finance' && studentKey) out.snapshot = await refreshLater(year, studentKey);
      // Transport: the statement shows transport debt too; refresh the child for the statement year.
      if (mod === 'transport' && studentKey) statementYear().then((y) => refreshLater(y, studentKey)).catch(() => {});
    }
    if (record.modulePayload && record.modulePayload.parentSubmission) {
      out.parent = await api('POST', '/s/decided', { schoolId: sid, approvalId: record.approvalId, decision, reason: reason || '', receiptKey: receipt && receipt.key, receiptNo: receipt && receipt.receiptNo }).catch((e) => ({ error: e.message }));
    }
    return out;
  }

  function renderCard(err) {
    let sec = document.getElementById('parentPaySection');
    const queue = Array.from(document.querySelectorAll('section h2')).find((h) => /Pending Approvals Queue/i.test(h.textContent || ''));
    const anchor = queue ? queue.closest('section') : null;
    if (!sec) {
      sec = document.createElement('section');
      sec.id = 'parentPaySection';
      sec.style.cssText = 'margin:0 0 16px;padding:12px 16px;border-radius:14px;background:#0f2747;color:#e2e8f0;border:1px solid rgba(233,196,106,.4);font-size:13px';
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor); else document.body.appendChild(sec);
    }
    sec.innerHTML = `<b style="color:#e9c46a">Malipo ya wazazi (Lipa sasa)</b> · yanayosubiri: <b>${summary.waiting}</b>. Yanaonekana kwenye foleni hapa chini (School Fees / Transport), ref tayari imekaguliwa.${err ? `<br><span style="color:#fca5a5">Haikusawazishwa: ${String(err.message || err).replace(/[<>&]/g, '')}</span>` : ''}`;
  }

  /** A parent's payment re-queued under a new approval (e.g. moved to the right fee year): the submission follows it. */
  async function requeued(record, newApprovalId) {
    const ps = record && record.modulePayload && record.modulePayload.parentSubmission;
    if (!ps || !ps.id || !newApprovalId) return null;
    return api('POST', '/s/queued', { schoolId: schoolId(), items: [{ id: ps.id, approvalId: newApprovalId }] });
  }

  window.SomapPayApprovals = { sync, verify, decided, requeued, REASONS };
  function start() {
    const auth = firebase.auth();
    const go = (u) => { if (u) { sync(); setTimeout(() => backgroundRefresh().catch(() => {}), 8000); } };
    if (auth.currentUser) go(auth.currentUser); else auth.onAuthStateChanged(go);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
