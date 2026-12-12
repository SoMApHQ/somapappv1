/*
 * SoMAp "Chagua jinsi ya kulipa ada": the payment plans a parent may choose for a child, for any fee
 * year that has an Ada table (shared/ada_fees.js), with the figures Finance holds (the table rebuilt by
 * shared/ada_finance.js; the Ada table itself is the fallback).
 *
 * Rules (director, 2026-12-13):
 *  - Only the plans Ada allows for the child's class. Exam classes (4, 6, 7) never get monthly or mara 2.
 *  - The class default needs no approval (nothing changes). Any other plan = a per-child override
 *    (fee + plan) queued for the Head of Finance, the same shape paymentedits.html queues.
 *  - "Lipa yote" is offered only until the early deadline (15 Dec) and never changes Finance by itself:
 *    the early fee is proposed only when the full amount is paid by then (approvals.js, automatic).
 *  - Choosing closes on CLOSE (10 January of the fee year). After approval a parent cannot change it here.
 * Pure: no database, no clock (callers pass `now`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./ada_finance.js'));
  else root.SomapPlanChoice = factory(root.SomapAdaFinance);
})(typeof self !== 'undefined' ? self : this, function (AF) {
  'use strict';

  const EAT_MS = 3 * 3600 * 1000;
  const CLOSE = [1, 10, 0]; // choosing closes at the end of 10 January of the fee year (Tanzania time)
  const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const CHOICES = ['inst', 'monthly', 'twice', 'early'];
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const sum = (a) => a.reduce((s, r) => s + num(r.amount), 0);
  const fmt = (n) => Math.round(num(n)).toLocaleString('en-US');

  /** End of a calendar day in Tanzania, as { iso, text, ms }. offset = years from the fee year. */
  function dayOf(feeYear, m, d, offset) {
    const y = Number(feeYear) + num(offset);
    const ms = Date.UTC(y, m - 1, d, 23, 59, 59, 999) - EAT_MS;
    return { iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, text: `${d} ${MONTHS_SW[m - 1]} ${y}`, ms };
  }
  const closeOf = (year) => dayOf(year, CLOSE[0], CLOSE[1], CLOSE[2]);
  const earlyOf = (ada) => { const dl = ada.earlyDeadline || [12, 15, -1]; return dayOf(ada.year, dl[0], dl[1], dl[2]); };
  const isOpen = (ada, now) => Boolean(ada) && num(now) <= closeOf(ada.year).ms;

  function planOf(ada, cls) {
    const key = ada && ada.classPlan ? ada.classPlan[cls] : '';
    return key && ada.plans ? ada.plans[key] || null : null;
  }

  /**
   * The choices for one child: { cls, title, defaultId, options: [{ id, title, short, total, rows:[{label, amount, due}] }] }.
   * The default is first. `now` hides "lipa yote" after its deadline.
   */
  function optionsFor(ada, cls, now) {
    const p = planOf(ada, cls);
    if (!p) return null;
    const y = Number(ada.year);
    const exam = p.exam === true || p.monthly === null && p.twice === null && Boolean(p.instalments);
    const opts = [];
    if (p.instalments) {
      const inst = p.instalments;
      opts.push({
        id: 'inst', title: `Mikupuo ${inst.count}`, short: `mikupuo ${inst.count}`, total: num(inst.total),
        rows: inst.amounts.map((a, i) => ({ label: `Mkupuo ${i + 1}`, amount: num(a), due: dayOf(y, inst.windows[i].to[0], inst.windows[i].to[1], inst.windows[i].to[2]) })),
      });
    }
    if (p.monthly && !exam) {
      const m = p.monthly;
      const rows = [];
      for (let month = 1; month <= 12; month++) {
        if ((m.freeMonths || []).includes(month)) continue;
        rows.push({ label: MONTHS_SW[month - 1], amount: num(m.amount) * ((m.doubleMonths || []).includes(month) ? 2 : 1), due: dayOf(y, month, 10, 0) });
      }
      opts.push({ id: 'monthly', title: 'Kila mwezi', short: 'kila mwezi', total: sum(rows), monthly: num(m.amount), rows });
    }
    if (p.twice && !exam) {
      const a = p.twice.amounts || [];
      const rows = [{ label: 'Nusu ya kwanza', amount: num(a[0]), due: dayOf(y, 1, 10, 0) }, { label: 'Nusu ya pili', amount: num(a[1]), due: dayOf(y, 7, 10, 0) }];
      opts.push({ id: 'twice', title: 'Mara 2 (Januari na Julai)', short: 'mara 2', total: sum(rows), rows });
    }
    const early = earlyOf(ada);
    if (num(p.early) > 0 && num(now) <= early.ms) {
      opts.push({ id: 'early', title: 'Lipa yote mapema', short: 'lipa yote mapema', total: num(p.early), rows: [{ label: 'Malipo yote', amount: num(p.early), due: early }] });
    }
    const defaultId = p.instalments ? 'inst' : 'monthly';
    opts.sort((a, b) => (a.id === defaultId ? -1 : b.id === defaultId ? 1 : 0));
    return { cls, title: p.title, defaultId, exam, options: opts };
  }

  /**
   * Is this choice allowed now? -> { ok, needsApproval, option, reason }
   * reason: CLOSED, UNKNOWN_CLASS, NOT_OFFERED.
   */
  function check(ada, cls, choiceId, now) {
    if (!isOpen(ada, now)) return { ok: false, reason: 'CLOSED' };
    const o = optionsFor(ada, cls, now);
    if (!o) return { ok: false, reason: 'UNKNOWN_CLASS' };
    const option = o.options.find((x) => x.id === choiceId);
    if (!option) return { ok: false, reason: 'NOT_OFFERED' };
    // The default changes nothing; "lipa yote" changes nothing until the money arrives (automatic proposal).
    return { ok: true, option, needsApproval: choiceId !== o.defaultId && choiceId !== 'early' };
  }

  /** The Finance override a choice means: { planId, planName, fee }. Only for choices that need approval. */
  function financeTarget(ada, cls, choiceId) {
    const p = planOf(ada, cls);
    if (!p) return null;
    const ids = AF.ids(ada.year);
    if (choiceId === 'monthly' && p.monthly) {
      return { planId: ids.monthly(p.monthly.amount), planName: `Malipo kwa mwezi ${fmt(p.monthly.amount)} (${ada.year})`, fee: num(p.monthly.total) };
    }
    if (choiceId === 'twice' && p.twice) {
      return { planId: ids.twice, planName: `Mara 2: Januari na Julai (${ada.year})`, fee: num(p.twice.total ?? (p.twice.amounts || []).reduce((s, n) => s + num(n), 0)) };
    }
    if (choiceId === 'inst' && p.instalments) {
      return { planId: p.instalments.count === 4 ? ids.four : ids.six, planName: `Mikupuo ${p.instalments.count}`, fee: num(p.yearFee) };
    }
    return null;
  }

  /**
   * Approval record, the shape paymentedits.html queues for Set Fee + Set Plan (sourceModule 'financeconfig').
   * meta: { year, schoolId, studentId, studentName, studentAdm, className, approvalId, now, recordedBy,
   *         before (studentOverrides/{y}/{id} now), choiceTitle, defaultTitle, version, note }
   */
  function overrideRecord(target, meta) {
    const y = String(meta.year);
    const sid = String(meta.studentId || '');
    if (!sid || /[.#$/[\]]/.test(sid)) throw new Error('Bad student id');
    if (!target || !target.planId || !(num(target.fee) > 0)) throw new Error('Nothing to queue');
    const before = meta.before || null;
    const merged = { ...(before || {}), feePerYear: num(target.fee), planId: target.planId, planName: target.planName, paymentPlan: target.planName, customSchedule: null, updatedAt: meta.now, updatedBy: meta.recordedBy };
    const name = meta.studentName || sid;
    const summary = `Mzazi amechagua ${meta.choiceTitle} kwa ${name} (${meta.className} ${y}): ada ${fmt(target.fee)}. Badala ya ${meta.defaultTitle}.${meta.note ? ' Maoni: ' + String(meta.note).slice(0, 160) : ''}`;
    return {
      approvalId: meta.approvalId, schoolId: meta.schoolId, sourceModule: 'financeconfig', source: 'Finance Config', status: 'pending',
      forYear: Number(y), academicYear: Number(y), financeYear: Number(y), createdAt: meta.now, datePaid: meta.now, recordedBy: meta.recordedBy,
      studentName: name, studentAdm: meta.studentAdm || sid, studentId: sid, className: meta.className || '', parentContact: '',
      amountPaidNow: 0, paymentMethod: 'Config Change', configTarget: name, configSummary: summary, notes: summary,
      modulePayload: {
        configAction: 'parent:plan-choice', studentId: sid, studentName: name, studentAdm: meta.studentAdm || sid, className: meta.className || '',
        planChoice: { schoolId: meta.schoolId, year: Number(y), studentId: sid, choice: meta.choice, version: num(meta.version) },
        operations: [
          { op: 'set', path: `finance/${y}/studentFees/${sid}`, value: { feePerYear: num(target.fee), locked: true, updatedAt: meta.now, updatedBy: meta.recordedBy } },
          { op: 'set', path: `finance/${y}/studentPlans/${sid}`, value: { planId: target.planId, updatedAt: meta.now, updatedBy: meta.recordedBy } },
          { op: 'set', path: `finance/${y}/studentCustomSchedules/${sid}`, value: null },
          { op: 'set', path: `studentOverrides/${y}/${sid}`, value: merged },
        ],
        historyEntries: [{ year: y, category: 'overrides', id: sid, action: 'update', before, after: merged }],
      },
    };
  }

  /**
   * Head of Finance alert timing: the first alert of the day goes at once (or at 06:00 if it came at
   * night), then at most one every 4 hours; nothing from 21:00 to 06:00 (Tanzania time).
   * st: { day, sentToday, lastSentAt } -> { send: true, day, sentToday } or { hold, until }
   */
  const ALERT = { batchMs: 4 * 3600 * 1000, perDay: 4, nightFrom: 21, nightTo: 6 };
  function alertGate(st, now) {
    const t = num(now);
    const e = new Date(t + EAT_MS);
    const y = e.getUTCFullYear(); const m = e.getUTCMonth() + 1; const d = e.getUTCDate(); const h = e.getUTCHours();
    const six = Date.UTC(y, m - 1, d, ALERT.nightTo) - EAT_MS;
    const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (h >= ALERT.nightFrom || h < ALERT.nightTo) return { hold: 'NIGHT', until: h < ALERT.nightTo ? six : six + 24 * 3600 * 1000 };
    const sentToday = st && st.day === day ? num(st.sentToday) : 0;
    if (sentToday >= ALERT.perDay) return { hold: 'DAILY_CAP', until: six + 24 * 3600 * 1000 };
    const last = num(st && st.lastSentAt);
    if (last && t - last < ALERT.batchMs) return { hold: 'BATCH', until: last + ALERT.batchMs };
    return { send: true, day, sentToday };
  }

  /** The plan-choice SMS for a family (one SMS; always says the link also takes Maoni). countParts(text) -> parts. */
  function smsFor({ school, year, names, link, countParts }) {
    const S = school || 'Socrates School';
    const list = (names || []).filter(Boolean);
    const joined = list.length <= 1 ? (list[0] || 'mwanao') : list.slice(0, -1).join(', ') + ' na ' + list[list.length - 1];
    const variants = [];
    for (const n of [joined, list.length > 1 ? 'watoto wako' : 'mwanao']) {
      variants.push(`${S}: Ndugu mzazi, chagua jinsi utakavyolipa ada ${year} ya ${n}. Chagua/maoni: ${link}`);
      variants.push(`${S}: Chagua jinsi ya kulipa ada ${year} ya ${n}. Chagua/maoni: ${link}`);
    }
    for (const text of variants) if (countParts(text) === 1) return { text, parts: 1 };
    return { text: variants[variants.length - 1], parts: countParts(variants[variants.length - 1]) };
  }

  return { smsFor, CHOICES, CLOSE, ALERT, dayOf, closeOf, earlyOf, isOpen, planOf, optionsFor, check, financeTarget, overrideRecord, alertGate };
});
