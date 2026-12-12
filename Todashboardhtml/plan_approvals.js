/*
 * approvals.html add-on: parents' payment-plan choices ("Chagua jinsi ya kulipa ada", somapv2i.com/mp/).
 *
 * The parent's choice lives in the SMS Worker (D1). Here, in the logged-in staff browser, every choice that
 * needs approval becomes a normal Finance Configuration request in approvalsPending, in exactly the shape
 * paymentedits.html queues for a per-student Set Fee + Set Plan (shared/plan_choice.js overrideRecord).
 * - A parent who changes the choice before approval: the same request is rewritten with the new plan.
 * - A parent who goes back to the class default (or "lipa yote"): the request is removed (nothing to approve).
 * - Before approval, the request must still match the parent's latest choice (verify), else it is refused.
 * - After approval or rejection the Worker is told; on approval the parent gets "umethibitishwa" by SMS.
 * Paths are built for the school captured at the start of each sync, never the ambient school mid-flight.
 */
(function () {
  'use strict';
  const PC = window.SomapPlanChoice;
  const AF = window.SomapAdaFinance;
  const FEES = window.SomapAdaFees;
  if (!PC || !AF || !FEES || !window.SomapSms) return;
  const svc = window.SomapSms.create();
  let syncing = null;
  let lastSummary = { pending: 0, notes: 0 };

  const schoolId = () => String((window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || '').trim();
  const prefixFor = (sid) => (sid === 'socrates-school' ? '' : `schools/${sid}/`);
  const db = () => firebase.database();
  const read = (path) => db().ref(path).once('value').then((s) => s.val());
  const who = () => (firebase.auth().currentUser && firebase.auth().currentUser.email) || 'approvals';
  // Fee years parents can still choose for (any year with an Ada table that has not ended).
  const years = () => FEES.yearList().filter((y) => Number(y) >= new Date().getFullYear());

  async function tableFor(prefix, year) {
    const base = FEES.staticYear ? FEES.staticYear(year) : FEES.forYear(year);
    const classes = await read(`${prefix}feesStructure/${year}`).catch(() => null);
    return classes ? AF.adaOverlayFromFinance(base, { classes }) : base;
  }

  async function syncYear(sid, year) {
    const prefix = prefixFor(sid);
    const adm = await svc.planAdmin(sid, year);
    const list = adm.pending || [];
    if (!list.length) return { year, changed: 0, notes: (adm.notes || []).length, pending: 0 };
    const [pendingTree, table] = await Promise.all([read(`${prefix}approvalsPending`), tableFor(prefix, year)]);
    const tree = pendingTree || {};
    const stillPending = (id) => Boolean(id && tree[id] && tree[id].status === 'pending');
    const updates = {};
    const items = [];
    for (const c of list) {
      if (c.status === 'pending') {
        if (stillPending(c.approvalId) && c.queuedVersion === c.version) continue;
        const target = PC.financeTarget(table, c.cls, c.choice);
        if (!target) continue;
        const [fin, before] = await Promise.all([
          window.SomapFinance && window.SomapFinance.loadStudentFinance ? window.SomapFinance.loadStudentFinance(year, c.studentId).catch(() => null) : null,
          read(`${prefix}studentOverrides/${year}/${c.studentId}`).catch(() => null),
        ]);
        const o = PC.optionsFor(table, c.cls, Date.now()) || { options: [], defaultId: '' };
        const title = (id) => (o.options.find((x) => x.id === id) || {}).title || id;
        const approvalId = stillPending(c.approvalId) ? c.approvalId : db().ref(`${prefix}approvalsPending`).push().key;
        updates[`${prefix}approvalsPending/${approvalId}`] = PC.overrideRecord(target, {
          year, schoolId: sid, studentId: c.studentId, approvalId, now: Date.now(), recordedBy: `mzazi (kiungo cha SMS) • ${who()}`,
          studentName: (fin && fin.fullName) || c.name, studentAdm: (fin && fin.admissionNumber) || c.studentId, className: c.cls,
          before: before || null, choice: c.choice, choiceTitle: title(c.choice), defaultTitle: title(o.defaultId), version: c.version,
        });
        items.push({ studentId: c.studentId, version: c.version, approvalId });
      } else if (c.approvalId && stillPending(c.approvalId)) {
        // Back to the class default / lipa yote: nothing to approve any more.
        updates[`${prefix}approvalsPending/${c.approvalId}`] = null;
        items.push({ studentId: c.studentId, version: c.version, approvalId: null });
      }
    }
    if (Object.keys(updates).length) await db().ref().update(updates);
    if (items.length) await svc.planQueued(sid, year, items);
    return { year, changed: items.length, notes: (adm.notes || []).length, pending: list.filter((c) => c.status === 'pending').length };
  }

  async function sync() {
    const sid = schoolId();
    if (!sid) return null;
    if (syncing) return syncing;
    syncing = (async () => {
      const out = [];
      for (const y of years()) out.push(await syncYear(sid, y).catch((err) => ({ year: y, error: err.message || String(err) })));
      lastSummary = { pending: out.reduce((s, r) => s + (r.pending || 0), 0), notes: out.reduce((s, r) => s + (r.notes || 0), 0) };
      renderCard(out);
      if (out.some((r) => r.changed) && window.SomapApprovals && window.SomapApprovals.refresh) await window.SomapApprovals.refresh().catch(() => {});
      return out;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  /** Called by approvals.js before applying a parent's plan: it must still be the parent's latest choice. */
  async function verify(record) {
    const pc = record && record.modulePayload && record.modulePayload.planChoice;
    if (!pc) return;
    const adm = await svc.planAdmin(pc.schoolId, pc.year);
    const now = (adm.pending || []).find((c) => c.studentId === pc.studentId);
    if (!now || now.status !== 'pending' || Number(now.version) !== Number(pc.version) || now.approvalId !== record.approvalId) {
      sync().catch(() => {});
      throw new Error('Mzazi amebadilisha chaguo lake. Orodha inasasishwa; fungua ombi jipya. / The parent changed this choice; the queue is being refreshed.');
    }
  }

  /** Called by approvals.js after approval / rejection (never blocks the decision). */
  async function decided(record, decision) {
    const pc = record && record.modulePayload && record.modulePayload.planChoice;
    if (!pc) return null;
    return svc.planDecided(pc.schoolId, { year: pc.year, studentId: pc.studentId, approvalId: record.approvalId, decision });
  }

  function renderCard(results) {
    let sec = document.getElementById('planChoiceSection');
    const queue = Array.from(document.querySelectorAll('section h2')).find((h) => /Pending Approvals Queue/i.test(h.textContent || ''));
    const anchor = queue ? queue.closest('section') : null;
    if (!sec) {
      sec = document.createElement('section');
      sec.id = 'planChoiceSection';
      sec.style.cssText = 'margin:0 0 24px;padding:14px 16px;border-radius:14px;background:#0f2747;color:#e2e8f0;border:1px solid rgba(233,196,106,.4)';
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor); else document.body.appendChild(sec);
    }
    const err = (results || []).find((r) => r.error);
    sec.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
      <div><b style="color:#e9c46a">Mpango wa ada (chaguo za wazazi)</b><br><span style="font-size:13px">Wanasubiri idhini: <b>${lastSummary.pending}</b> · Maoni ya wazazi: <b>${lastSummary.notes}</b>. Maombi yanaonekana kwenye foleni hapa chini kama "Finance Configuration".</span>
      ${err ? `<br><span style="font-size:12px;color:#fca5a5">Haikusawazishwa: ${String(err.error).replace(/[<>&]/g, '')}</span>` : ''}</div>
      <a href="../smshtml/mpango.html" style="background:#e9c46a;color:#0f2747;font-weight:700;padding:8px 12px;border-radius:10px;text-decoration:none">Hawajachagua &amp; maoni</a></div>`;
  }

  window.SomapPlanApprovals = { sync, verify, decided };
  function start() {
    const auth = firebase.auth();
    const go = (u) => { if (u && years().length) sync().catch((err) => console.warn('Plan choices sync:', err.message || err)); };
    if (auth.currentUser) go(auth.currentUser); else auth.onAuthStateChanged(go);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
