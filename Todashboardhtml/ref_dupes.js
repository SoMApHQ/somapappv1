/*
 * Duplicate references in approvals.html (director, 2026-12-13): "Duplicate refs must never sit in approvals."
 *  - Same ref + same child (any amount): keep the OLDEST, every later copy is rejected at once as
 *    "Malipo yamerudiwa (ref imeshatumika)" and moved to history with that reason (also when the oldest copy is
 *    already approved: the waiting copy is the repeat).
 *  - Same ref on DIFFERENT children: never approved automatically. Red banner "REF IMETUMIKA KWA MTOTO MWINGINE"
 *    and the Approve button is blocked, unless the two children share the same parent phone (siblings on one slip).
 *  - Before ANY approval the ref is checked again against the Worker's reference index (approved and pending;
 *    fees, transport and graduation).
 * Pure logic + the Worker call live here; the writes stay in approvals.js (moveApprovalToHistory).
 */
(function () {
  'use strict';
  const REASON = 'Malipo yamerudiwa (ref imeshatumika)';
  const PAY_MODULES = new Set(['finance', 'transport', 'graduation', 'prefonefinance']);

  function refOf(record) {
    const p = (record && record.modulePayload && record.modulePayload.payment) || {};
    const raw = (record && record.paymentReferenceCode) || p.referenceCode || p.reference || p.ref || p.refCode || '';
    const PR = window.SomapPaymentRef;
    if (!PR) return '';
    const c = PR.check(raw);
    return c.ok ? c.ref : '';
  }
  function childOf(record) {
    const mp = (record && record.modulePayload) || {};
    return { key: String(mp.studentKey || mp.studentId || record.studentId || mp.admission || ''), adm: String(record.studentAdm || record.admissionNumber || mp.admission || '') };
  }
  const sameKid = (a, b) => Boolean((a.key && (a.key === b.key || a.key === b.adm)) || (a.adm && (a.adm === b.adm || a.adm === b.key)));
  const isPayment = (r) => Boolean(r) && PAY_MODULES.has(String(r.sourceModule || '').toLowerCase()) && !(r.modulePayload && r.modulePayload.compliance);
  const age = (r) => Number(r.createdAt || r.datePaid || 0) || Number.MAX_SAFE_INTEGER;
  const keyOf = (r) => r.pendingPath || r.approvalId || '';

  /**
   * rows: everything waiting in approvalsPending (including rows marked DUPLICATE).
   * Returns { later: [{ record, keep }], restore: [record], cross: Map(key -> [{ name, adm, approvalId }]) }
   *  later: copies to reject; restore: the kept oldest copy when an older check had marked it DUPLICATE;
   *  cross: rows whose ref is also waiting for another child.
   */
  function plan(rows) {
    const byRef = new Map();
    (rows || []).forEach((r) => {
      if (!isPayment(r) || /^REJECTED/i.test(String(r.status || ''))) return;
      const ref = refOf(r);
      if (!ref) return;
      if (!byRef.has(ref)) byRef.set(ref, []);
      byRef.get(ref).push(r);
    });
    const later = []; const restore = []; const cross = new Map();
    byRef.forEach((list) => {
      const groups = [];
      list.forEach((r) => {
        const c = childOf(r);
        let g = groups.find((x) => sameKid(x.child, c));
        if (!g) { g = { child: c, rows: [] }; groups.push(g); }
        g.rows.push(r);
      });
      groups.forEach((g) => {
        g.rows.sort((a, b) => age(a) - age(b));
        const keep = g.rows[0];
        g.keep = keep;
        g.rows.slice(1).forEach((record) => later.push({ record, keep }));
        if (g.rows.length > 1 && String(keep.status || 'pending').toLowerCase() !== 'pending') restore.push(keep);
      });
      if (groups.length > 1) {
        groups.forEach((g) => {
          const others = groups.filter((x) => x !== g).map((x) => ({ name: x.keep.studentName || '', adm: x.keep.studentAdm || x.child.adm || x.child.key, approvalId: x.keep.approvalId, status: 'pending', local: true }));
          g.rows.forEach((r) => cross.set(keyOf(r), others));
        });
      }
    });
    return { later, restore, cross };
  }

  async function api(path, body) {
    const user = firebase.auth().currentUser;
    if (!user) throw new Error('Not signed in');
    const r = await fetch((window.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev') + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await user.getIdToken() }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.message || 'HTTP ' + r.status);
    return data;
  }

  /** The Worker's reference index for these rows: Map(approvalId -> { sameChildApproved, others }). Throws when unreachable. */
  async function audit(rows, schoolId) {
    const items = (rows || []).filter(isPayment).map((r) => ({ approvalId: r.approvalId, ref: refOf(r), studentKey: childOf(r).key, studentAdm: childOf(r).adm })).filter((x) => x.ref && x.approvalId);
    const out = new Map();
    for (let i = 0; i < items.length; i += 250) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api('/refs/audit', { schoolId, items: items.slice(i, i + 250) });
      (res.results || []).forEach((x) => out.set(x.approvalId, x));
    }
    return out;
  }

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function bannerHtml(conflict) {
    if (!conflict || !conflict.others || !conflict.others.length) return '';
    const who = conflict.others.map((o) => `${esc(o.name || o.adm || o.studentAdm || o.studentKey || '?')} (${o.status === 'approved' ? 'imeidhinishwa' : 'inasubiri'}${o.module && o.module !== 'finance' ? ', ' + esc(o.module) : ''})`).join(', ');
    if (conflict.sameParent) {
      return `<div style="border:2px solid #f59e0b;background:rgba(245,158,11,.15);color:#fde68a;border-radius:14px;padding:10px 14px;font-weight:700">REF IMETUMIKA KWA MTOTO MWINGINE: ${who}. <span style="font-weight:500">Mzazi ni mmoja (namba moja ya simu) - slip moja ya ndugu. Hakikisha jumla ya kiasi ni sawa na slip kabla ya kuidhinisha.</span></div>`;
    }
    return `<div style="border:2px solid #ef4444;background:rgba(239,68,68,.18);color:#fecaca;border-radius:14px;padding:10px 14px;font-weight:800">REF IMETUMIKA KWA MTOTO MWINGINE: ${who}. <span style="font-weight:500">Kuidhinisha kumezuiwa. Mkuu wa Fedha aamue (kataa moja kati ya haya).</span></div>`;
  }

  window.SomapRefDupes = { REASON, PAY_MODULES, refOf, childOf, isPayment, plan, audit, bannerHtml };
})();
