/*
 * finance.html add-on: "Taarifa ya malipo" snapshots.
 *
 * After finance.html has drawn its table (and the carry-forward decorator has run), this reads every
 * learner's figures through finance.html's OWN functions (__finance_getStudentFinanceSummary for fee incl.
 * carry, paid, balance, Debt till and every schedule row; __finance_lookupStudent for the approved payments)
 * and uploads them to the SMS Worker (POST /s/snapshots). Parents' statement pages show only these.
 * Transport (when a learner rides the bus this calendar year) comes from transport_debt_engine.js, the
 * same engine as transportpayments.html.
 *
 * When: every time staff open finance.html (at most once every 10 minutes per school and year), and at once
 * when opened as finance.html?statementSync=force[&only=<studentId>] (approvals.html and the office page use a
 * hidden frame), and for the children concerned when a payment is edited or deleted on this page. Read-only for Firebase. Never runs for a parent view. Never blocks finance.html.
 */
(function () {
  'use strict';
  const WORKER = (window.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev').replace(/\/+$/, '');
  const params = new URLSearchParams(location.search);
  const FORCE = params.get('statementSync') === 'force';
  const ONLY = String(params.get('only') || '').trim();
  const STAFF = ['admin', 'accountant', 'head_finance', 'headfinance', 'headteacher', 'head_teacher', 'hq'];
  const THROTTLE_MS = 10 * 60 * 1000;
  const CHUNK = 100;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tell = (msg) => { try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'somap-statement-sync', ...msg }, location.origin); } catch (_) { /* ignore */ } };

  function role() { return String(sessionStorage.getItem('role') || localStorage.getItem('role') || sessionStorage.getItem('somap_role') || '').toLowerCase().replace(/[\s-]+/g, '_'); }
  function isParentView() { return params.has('parent') || params.has('parentMode') || /parent/i.test(params.get('mode') || ''); }

  async function token() {
    const auth = window.firebase && firebase.auth ? firebase.auth() : null;
    const user = auth && (auth.currentUser || await new Promise((resolve) => { const t = setTimeout(() => resolve(null), 8000); const off = auth.onAuthStateChanged((u) => { if (u) { clearTimeout(t); off(); resolve(u); } }); }));
    return user ? user.getIdToken() : '';
  }
  async function post(path, body) {
    const tk = await token();
    if (!tk) throw new Error('not signed in');
    const r = await fetch(WORKER + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.message || 'HTTP ' + r.status);
    return data;
  }

  // Wait until the table is drawn and the carry-forward decorator has marked every row (or there is none).
  async function ready() {
    let last = ''; let stable = 0;
    for (let i = 0; i < 240; i++) {
      await sleep(1000);
      if (typeof window.__finance_getStudentFinanceSummary !== 'function') continue;
      const rows = [...document.querySelectorAll('#financeTable tbody tr')].filter((tr) => tr.children.length >= 10);
      if (!rows.length) continue;
      const marked = rows.every((tr) => tr.dataset.carryForwardYear !== undefined) || Number(yearNow()) - 1 < 2025;
      const sig = rows.length + '|' + rows.map((tr) => tr.dataset.carryForward || '').join(',').length;
      if (marked && sig === last) { if (++stable >= 2) return true; } else { stable = 0; last = sig; }
    }
    return false;
  }
  function yearNow() {
    const sel = document.querySelector('[data-somap-year-select]');
    return String(params.get('year') || (sel && sel.value) || sessionStorage.getItem('somap_selected_year') || new Date().getFullYear());
  }
  const iso = (ms) => { const d = new Date(Number(ms) + 3 * 3600 * 1000); return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : ''; };
  const firstName = (n) => { const w = String(n || '').trim().split(/\s+/)[0] || ''; return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); };

  async function loadScript(src) {
    if ([...document.scripts].some((s) => s.src.endsWith(src))) return;
    await new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = reject; document.head.appendChild(s); });
  }
  async function transportFor(ids, schoolId) {
    const calYear = new Date(Date.now() + 3 * 3600 * 1000).getUTCFullYear();
    try {
      await loadScript('transporthtml/modules/transport_pricing.js');
      await loadScript('transporthtml/modules/transport_debt_engine.js');
      const engine = await window.TransportDebtEngine.load({ db: firebase.database(), schoolId, year: calYear });
      const on = new Set(engine.studentIds || []);
      const out = {};
      for (const id of ids) {
        if (!on.has(id)) continue;
        const st = await engine.statusFor(id).catch(() => null);
        if (!st || !st.listed) continue;
        out[id] = { year: calYear, uses: st.transportStatus === 'Using', monthly: Math.round(st.baseMonthlyFee || 0), debt: Math.round(st.debt || 0),
          thisMonth: Math.round(st.currentMonthExpected || 0), unpaid: (st.unpaidMonths || []).map((m) => ({ month: m.month, name: m.name, balance: Math.round(m.balance) })) };
      }
      return out;
    } catch (err) { console.warn('Statement sync: transport skipped', err && err.message); return {}; }
  }

  async function snapshotOf(year, id) {
    const s = await window.__finance_getStudentFinanceSummary(year, id);
    if (!s) return null;
    const look = window.__finance_lookupStudent ? window.__finance_lookupStudent(id) : null;
    const st = (look && look.student) || {};
    // Each payment carries its OWN year (same rule as finance.html normalizePayments); a snapshot lists only
    // payments of its year, so a receipt can never take another year's class or summary.
    const ownYear = (p) => { const y = Number(p.academicYear ?? p.financeYear ?? p.feeYear ?? p.year ?? p._year ?? p.academic_session); if (Number.isFinite(y)) return y; const d = new Date(Number(p.timestamp)); return Number.isNaN(d.getTime()) ? Number(year) : d.getFullYear(); };
    const payments = Object.entries(st.payments || {}).filter(([, p]) => p && ownYear(p) === Number(year)).map(([pid, p]) => ({
      id: pid, amount: Math.round(Number(p.amount) || 0), ms: Number(p.timestamp) || 0, date: iso(p.timestamp),
      ref: String(p.referenceCode || p.refCode || p.reference || '').slice(0, 60), method: String(p.method || '').slice(0, 40),
      paidBy: String(p.paidBy || '').slice(0, 80), approvedAt: Number(p.approvedAt) || 0, approvedBy: String(p.approvedBy || '').slice(0, 120), module: 'finance', year: Number(year),
    })).sort((a, b) => a.ms - b.ms);
    return {
      name: firstName(s.fullName), fullName: s.fullName, adm: s.admissionNumber, cls: s.classLevel, plan: st.paymentPlan || '',
      // Parent contact exactly as finance.html holds it; the Worker builds families (one SMS per phone) from it.
      phone: String(s.parentContact || '').slice(0, 120),
      fee: Math.round(s.due), paid: Math.round(s.paid), balance: Math.round(s.balance), credit: Math.round(s.credit || 0),
      carry: s.carry > 0 ? { amount: Math.round(s.carry), fromYear: Number(year) - 1 } : null,
      debt: { value: Math.round(s.periodDebtValue), overdue: Boolean(s.isOverdueDebt), label: s.periodDebtLabel, throughMs: Number(s.overdueThroughTs) || 0,
        ext: s.extensionActive ? { untilMs: Number(s.overdueThroughTs) || 0, coversMs: Number(s.originalOverdueThroughTs) || 0 } : null },
      items: (s.scheduleItems || []).map((it) => ({ label: it.label, amount: Math.round(it.amount || 0), carry: Math.round(it.carryComponent || 0), fromMs: Number(it.fromTS) || 0, dueMs: Number(it.toTS) || 0, paid: Math.round(it.paidAllocated || 0), status: it.status })),
      payments,
    };
  }

  async function run() {
    if (isParentView() || !STAFF.includes(role())) return;
    const school = window.SOMAP && SOMAP.getSchool && SOMAP.getSchool();
    if (!school || !school.id) return;
    const year = yearNow();
    const stamp = `somap.stmtSync.${school.id}.${year}`;
    if (!FORCE && Date.now() - Number(localStorage.getItem(stamp) || 0) < THROTTLE_MS) return;
    if (!(await ready())) { tell({ ok: false, error: 'finance.html did not finish loading' }); return; }
    try {
      // only=<id> or several ids joined by commas (one hidden-frame run for a batch of approvals).
      const list = ONLY ? ONLY.split(',').map((id) => id.trim()).filter(Boolean).map((id) => ({ id })) : (await window.__finance_getStudentsForYear(year)).map((r) => ({ id: r.id }));
      const ids = list.map((r) => r.id);
      const transport = await transportFor(ids, school.id);
      const items = [];
      for (const id of ids) {
        const data = await snapshotOf(year, id).catch(() => null);
        if (data) items.push({ studentId: id, adm: data.adm, data: { ...data, transport: transport[id] || null } });
      }
      let saved = 0;
      for (let i = 0; i < items.length; i += CHUNK) saved += (await post('/s/snapshots', { schoolId: school.id, year: Number(year), items: items.slice(i, i + CHUNK) })).saved || 0;
      localStorage.setItem(stamp, String(Date.now()));
      tell({ ok: true, year: Number(year), saved, only: ONLY || null });
    } catch (err) {
      console.warn('Statement sync failed', err && err.message);
      tell({ ok: false, error: String(err && err.message || err) });
    }
  }
  // A payment edited or deleted on this page is written straight to the ledger (no approval): send that child's copy at once.
  // edited:true also makes the Worker look at the child again in the next year (last year's debt is carried).
  const seen = new Map(); let seenYear = ''; let timer = 0; let busy = false;
  const payText = (id) => { const look = window.__finance_lookupStudent(id); return look && look.student ? JSON.stringify(Object.entries(look.student.payments || {}).map(([k, p]) => [k, p && p.amount, p && p.timestamp]).sort((a, b) => (a[0] < b[0] ? -1 : 1))) : null; };
  async function watchEdits() {
    if (busy || ONLY || isParentView() || !STAFF.includes(role()) || typeof window.__finance_getStudentsForYear !== 'function') return;
    busy = true;
    try {
      const year = yearNow();
      if (year !== seenYear) { seen.clear(); seenYear = year; for (const r of await window.__finance_getStudentsForYear(year)) { const v = payText(r.id); if (v !== null) seen.set(r.id, v); } return; }
      const changed = []; for (const [id, was] of seen) { const v = payText(id); if (v !== null && v !== was) { changed.push(id); seen.set(id, v); } }
      if (!changed.length || changed.length > CHUNK || !(await ready()) || yearNow() !== year) return;
      const school = window.SOMAP && SOMAP.getSchool && SOMAP.getSchool(); if (!school || !school.id) return;
      const transport = await transportFor(changed, school.id); const items = [];
      for (const id of changed) { const data = await snapshotOf(year, id).catch(() => null); if (data) items.push({ studentId: id, adm: data.adm, data: { ...data, transport: transport[id] || null } }); }
      if (items.length) await post('/s/snapshots', { schoolId: school.id, year: Number(year), edited: true, items });
    } catch (err) { console.warn('Statement sync after an edit failed (the Worker checks every child at night)', err && err.message); } finally { busy = false; }
  }
  document.addEventListener('finance:tableRendered', () => { clearTimeout(timer); timer = setTimeout(watchEdits, 1500); });
  window.SomapStatementSync = { snapshotOf, run, watchEdits };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => run()); else run();
})();
