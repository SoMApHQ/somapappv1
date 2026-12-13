/*
 * SoMAp: Ada (fee marketing table) <-> Finance fee configuration.
 *
 * Finance (feesStructure/{y}, installmentPlans/{y}, finance/{y}/plans) is the ONE source of fees.
 * This file does two things, for ANY year that has an Ada block (shared/ada_fees.js):
 *   1. financeConfigFromAda(adaYear): the Finance rows the Ada table means (class fee, default plan,
 *      instalments, monthly/twice/early plans). Used to queue the changes for approval.
 *   2. adaOverlayFromFinance(adaYear, finance): the Ada table rebuilt from Finance, so the parent
 *      pages (/ada, /fj) show what Finance says. Anything Finance does not hold keeps the Ada value.
 * Pure functions only: no database access, no dates from the clock.
 * Safety: changes may only be queued for a year that has not started yet (queueYearAllowed).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomapAdaFinance = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CLASS_ORDER = ['Baby Class', 'Middle Class', 'Pre Unit Class', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7'];
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const k = (n) => `${Math.round(n / 1000)}k`;
  const sum = (a) => (a || []).reduce((s, n) => s + num(n), 0);

  // Plan ids carry the year, so a year's plans never collide with another year's.
  const ids = (year) => ({
    monthly: (amount) => `monthly-${k(amount)}-${year}`,
    twice: `mara-2-${year}`,
    early: `lipa-yote-${year}`,
    six: `mikupuo-6-${year}`,
    four: `mikupuo-4-${year}`,
  });

  const pairOf = (w) => [num(w[0]), num(w[1])];
  const mmdd = (w) => `${String(w[0]).padStart(2, '0')}-${String(w[1]).padStart(2, '0')}`;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** Monthly plan exactly like the ones paymentedits.html saves (finance/{y}/plans). */
  function monthlyPlan(year, m, classes) {
    const excluded = (m.freeMonths || []).map(Number);
    const doubles = (m.doubleMonths || []).map(Number);
    const schedule = [];
    for (let month = 1; month <= 12; month++) {
      if (excluded.includes(month)) continue;
      const mm = String(month).padStart(2, '0');
      schedule.push({ label: `Monthly: ${MONTHS[month - 1]}`, from: `${mm}-01`, to: `${mm}-10`, amount: m.amount * (doubles.includes(month) ? 2 : 1), weight: 1 });
    }
    return {
      name: `Malipo kwa mwezi ${num(m.amount).toLocaleString('en-US')} (${year})`,
      isActive: true,
      appliesTo: classes,
      monthly: { amount: m.amount, doubleMonths: doubles, excludedMonths: excluded, dueDayStart: 1, windowLengthDays: 10 },
      schedule,
    };
  }

  function instalmentRows(inst) {
    const out = {};
    inst.amounts.forEach((amount, i) => {
      const w = inst.windows[i];
      out[`mkupuo${i + 1}`] = { label: `Mkupuo ${i + 1}`, amount, weight: 1, active: true, window: { from: pairOf(w.from), to: pairOf(w.to) } };
    });
    return out;
  }

  /**
   * The Finance configuration the Ada table means.
   * Returns { year, classes: {Class: feesStructure node}, installmentPlans: {id: plan}, financePlans: {id: plan} }.
   * Rules: a class with instalments defaults to them; a class without (Chekechea, Pre-Unit, Class 1)
   * defaults to monthly. Class fee = the Ada yearFee. Twice / early are per-child choices (plans).
   */
  function financeConfigFromAda(ada) {
    if (!ada || !ada.year || !ada.plans || !ada.classPlan) throw new Error('No Ada table for this year');
    const year = Number(ada.year);
    const id = ids(year);
    const classes = {};
    const installmentPlans = {};
    const financePlans = {};
    const byPlan = {};
    CLASS_ORDER.forEach((cls) => { const p = ada.classPlan[cls]; if (p) (byPlan[p] = byPlan[p] || []).push(cls); });

    for (const [planKey, classList] of Object.entries(byPlan)) {
      const p = ada.plans[planKey];
      if (!p) continue;
      const options = { instalments: null, monthly: null, twice: null, early: null };
      let defaultPlanId = '';
      let defaultPlan = '';
      let installments = null;
      if (p.instalments) {
        const inst = p.instalments;
        if (sum(inst.amounts) !== num(p.yearFee)) throw new Error(`${p.title}: instalments ${sum(inst.amounts)} != fee ${p.yearFee}`);
        installments = instalmentRows(inst);
        defaultPlanId = inst.count === 4 ? id.four : id.six;
        defaultPlan = `Mikupuo ${inst.count}`;
        options.instalments = { planId: defaultPlanId, count: inst.count, amounts: inst.amounts.slice(), total: num(inst.total) };
        const planId = defaultPlanId;
        const plan = installmentPlans[planId] || { name: `Mikupuo ${inst.count} (${year})`, isActive: true, appliesTo: [], schedule: inst.windows.map((w, i) => ({ label: `Mkupuo ${i + 1}`, from: mmdd(w.from), to: mmdd(w.to), weight: inst.amounts[i] })) };
        plan.appliesTo = plan.appliesTo.concat(classList);
        installmentPlans[planId] = plan;
      }
      if (p.monthly) {
        const mid = id.monthly(p.monthly.amount);
        const plan = financePlans[mid] || monthlyPlan(year, p.monthly, []);
        plan.appliesTo = plan.appliesTo.concat(classList);
        if (sum(plan.schedule.map((r) => r.amount)) !== num(p.monthly.total)) throw new Error(`${p.title}: monthly total mismatch`);
        financePlans[mid] = plan;
        options.monthly = { planId: mid, amount: p.monthly.amount, total: num(p.monthly.total) };
        if (!defaultPlanId) { defaultPlanId = mid; defaultPlan = plan.name; }
      }
      if (p.twice) {
        if (!installmentPlans[id.twice]) installmentPlans[id.twice] = { name: `Mara 2: Januari na Julai (${year})`, isActive: true, appliesTo: [], schedule: [{ label: 'Nusu ya 1 (Januari)', from: '01-01', to: '01-10', weight: 1 }, { label: 'Nusu ya 2 (Julai)', from: '07-01', to: '07-10', weight: 1 }] };
        installmentPlans[id.twice].appliesTo = installmentPlans[id.twice].appliesTo.concat(classList);
        options.twice = { planId: id.twice, amounts: p.twice.amounts.slice(), total: num(p.twice.total ?? sum(p.twice.amounts)) };
      }
      if (p.early) {
        const dl = ada.earlyDeadline || [12, 15, -1];
        if (!installmentPlans[id.early]) installmentPlans[id.early] = { name: `Lipa yote mapema (${year})`, isActive: true, appliesTo: [], schedule: [{ label: 'Lipa yote mapema', from: '12-01', to: mmdd(dl), weight: 1 }] };
        installmentPlans[id.early].appliesTo = installmentPlans[id.early].appliesTo.concat(classList);
        options.early = { planId: id.early, total: num(p.early), deadline: [num(dl[0]), num(dl[1]), num(dl[2])] };
      }
      for (const cls of classList) {
        const node = { active: true, className: cls, feePerYear: num(p.yearFee), defaultPlanId, defaultPlan, planOptions: options, source: `ada-${year}` };
        if (installments) node.installments = installments;
        classes[cls] = node;
      }
    }
    return { year, classes, installmentPlans, financePlans };
  }

  /** Changes may only be queued for a fee year that has not started yet. */
  function queueYearAllowed(year, nowYear) {
    return Number(year) > Number(nowYear);
  }

  // What a class looks like in Finance, reduced to the parts that matter for comparing.
  function classShape(node) {
    if (!node) return null;
    const rows = node.installments ? Object.values(node.installments).filter((r) => r && r.active !== false) : [];
    rows.sort((a, b) => {
      const ord = (r) => { const m = num(r.window?.from?.[0]); return m === 12 ? 0 : m; };
      return ord(a) - ord(b) || num(a.window?.from?.[1]) - num(b.window?.from?.[1]);
    });
    return {
      fee: num(node.feePerYear),
      defaultPlanId: String(node.defaultPlanId || node.defaultPlan || ''),
      instalments: rows.map((r) => ({ amount: num(r.amount), from: pairOf(r.window?.from || []), to: pairOf(r.window?.to || []) })),
    };
  }

  // Firebase drops empty (null) fields and returns keys in its own order: compare without either.
  function canon(v) {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).sort().forEach((k) => { if (v[k] !== null && v[k] !== undefined) o[k] = canon(v[k]); });
      return o;
    }
    return v === undefined ? null : v;
  }
  const same = (a, b) => JSON.stringify(canon(a === undefined ? null : a)) === JSON.stringify(canon(b === undefined ? null : b));

  /** Differences between the Ada-derived config and what Finance holds now, per class and per plan. */
  function diff(target, current) {
    const out = [];
    const cur = current || {};
    for (const cls of CLASS_ORDER) {
      const want = classShape(target.classes[cls]);
      const have = classShape((cur.classes || {})[cls]);
      if (!want) continue;
      const notes = [];
      if (!have) notes.push('class missing in Finance');
      else {
        if (want.fee !== have.fee) notes.push(`fee ${have.fee.toLocaleString('en-US')} -> ${want.fee.toLocaleString('en-US')}`);
        if (want.defaultPlanId !== have.defaultPlanId) notes.push(`default plan "${have.defaultPlanId}" -> "${want.defaultPlanId}"`);
        const a = JSON.stringify(want.instalments), b = JSON.stringify(have.instalments);
        if (a !== b) notes.push(`instalments [${have.instalments.map((r) => k(r.amount) + ' to ' + r.to.join('/')).join(', ')}] -> [${want.instalments.map((r) => k(r.amount) + ' to ' + r.to.join('/')).join(', ')}]`);
        if (!same((target.classes[cls] || {}).planOptions, ((cur.classes || {})[cls] || {}).planOptions)) notes.push('plan options (monthly / mara 2 / lipa yote) to record');
      }
      if (notes.length) out.push({ kind: 'class', key: cls, notes });
    }
    for (const [where, plans] of [['installmentPlans', target.installmentPlans], ['financePlans', target.financePlans]]) {
      for (const [pid, plan] of Object.entries(plans)) {
        const have = ((cur[where] || {})[pid]) || null;
        const strip = (p) => p && { name: p.name, schedule: p.schedule, monthly: p.monthly || null, appliesTo: p.appliesTo };
        if (!have) out.push({ kind: 'plan', where, key: pid, notes: ['new plan'] });
        else if (!same(strip(have), strip(plan))) out.push({ kind: 'plan', where, key: pid, notes: ['plan changed'] });
      }
    }
    return out;
  }

  /**
   * Approval records in the exact shape paymentedits.html queues (sourceModule 'financeconfig'):
   * one record per class + one for all plans. Every path is checked to be inside the target year.
   * meta: { schoolId, recordedBy, now, pushKey(), existing: current finance (for 'before' history) }
   */
  function approvalRecords(target, meta) {
    const y = String(target.year);
    const inYear = (path) => {
      const ok = [`feesStructure/${y}/`, `installmentPlans/${y}/`, `finance/${y}/plans/`].some((p) => path.startsWith(p));
      if (!ok) throw new Error('Refusing a path outside ' + y + ': ' + path);
      return path;
    };
    const cur = meta.existing || {};
    const out = [];
    const base = (summary, action, className, operations, historyEntries) => {
      const approvalId = meta.pushKey();
      return {
        approvalId, schoolId: meta.schoolId, sourceModule: 'financeconfig', source: 'Finance Config', status: 'pending',
        forYear: Number(y), academicYear: Number(y), financeYear: Number(y),
        createdAt: meta.now, datePaid: meta.now, recordedBy: meta.recordedBy,
        studentName: className || 'Finance Config', studentAdm: '', studentId: '', className: className || '', parentContact: '',
        amountPaidNow: 0, paymentMethod: 'Config Change', configTarget: className || 'Plans', configSummary: summary, notes: summary,
        modulePayload: { configAction: action, studentId: '', studentName: className || 'Plans', studentAdm: '', className: className || '', operations, historyEntries },
      };
    };
    const onlyClasses = meta.onlyClasses ? new Set(meta.onlyClasses) : null;
    for (const cls of CLASS_ORDER) {
      const node = target.classes[cls];
      if (!node || (onlyClasses && !onlyClasses.has(cls))) continue;
      const before = (cur.classes || {})[cls] || null;
      const after = { ...node, createdAt: before?.createdAt || meta.now, updatedAt: meta.now, updatedBy: meta.recordedBy };
      if (before?.seededFrom) after.seededFrom = before.seededFrom;
      const plan = node.planOptions.instalments ? `${node.planOptions.instalments.count} mikupuo` : 'malipo kwa mwezi';
      const summary = `${cls} ${y}: ada ${node.feePerYear.toLocaleString('en-US')}, ${plan} (kama Ada ${y})`;
      out.push(base(summary, 'ada:class-fee', cls,
        [{ op: 'set', path: inYear(`feesStructure/${y}/${cls}`), value: after }],
        [{ year: y, category: 'classFees', id: cls, action: 'update', before, after }]));
    }
    const planOps = [];
    const planHist = [];
    for (const [pid, plan] of Object.entries(target.installmentPlans)) {
      const before = (cur.installmentPlans || {})[pid] || null;
      const after = { ...plan, createdAt: before?.createdAt || meta.now, updatedAt: meta.now, updatedBy: meta.recordedBy };
      planOps.push({ op: 'set', path: inYear(`installmentPlans/${y}/${pid}`), value: after });
      planHist.push({ year: y, category: 'plans', id: pid, action: before ? 'update' : 'create', before, after });
    }
    for (const [pid, plan] of Object.entries(target.financePlans)) {
      const before = (cur.financePlans || {})[pid] || null;
      const after = { ...plan, updatedAt: meta.now, updatedBy: meta.recordedBy };
      planOps.push({ op: 'set', path: inYear(`finance/${y}/plans/${pid}`), value: after });
      planHist.push({ year: y, category: 'plans', id: pid, action: before ? 'update' : 'create', before, after });
    }
    if (planOps.length && !meta.skipPlans) {
      out.unshift(base(`Mipango ya malipo ${y} (mwezi, mara 2, lipa yote, mikupuo) kama Ada ${y}`, 'ada:plans', '', planOps, planHist));
    }
    return out;
  }

  /**
   * Ada table rebuilt from Finance. Finance wins for fee, instalment amounts and windows, monthly
   * amount, twice and early totals. Anything missing in Finance keeps the Ada value (fallback).
   */
  function adaOverlayFromFinance(ada, finance) {
    if (!ada) return null;
    const out = JSON.parse(JSON.stringify(ada));
    const classes = (finance && finance.classes) || {};
    const plansDone = new Set();
    for (const [cls, planKey] of Object.entries(ada.classPlan || {})) {
      const node = classes[cls];
      const p = out.plans[planKey];
      // Only classes whose Finance row was set through this flow (it carries planOptions) are used:
      // old, unreviewed Finance figures must never reach parents. The rest keep the Ada value.
      if (!node || !node.planOptions || !p || plansDone.has(planKey)) continue;
      plansDone.add(planKey);
      const fee = num(node.feePerYear);
      if (fee > 0) p.yearFee = fee;
      const o = node.planOptions || {};
      const rows = classShape(node).instalments;
      if (p.instalments && rows.length === p.instalments.count) {
        p.instalments.amounts = rows.map((r) => r.amount);
        p.instalments.total = sum(p.instalments.amounts);
        p.instalments.windows = p.instalments.windows.map((w, i) => ({ ...w, from: [rows[i].from[0], rows[i].from[1], w.from[2]], to: [rows[i].to[0], rows[i].to[1], w.to[2]] }));
      }
      if (p.monthly && o.monthly && num(o.monthly.amount) > 0) { p.monthly.amount = num(o.monthly.amount); p.monthly.total = num(o.monthly.total); }
      if (p.twice && o.twice && Array.isArray(o.twice.amounts)) { p.twice.amounts = o.twice.amounts.map(num); p.twice.total = num(o.twice.total); }
      if (p.early != null && o.early && num(o.early.total) > 0) p.early = num(o.early.total);
    }
    out.fromFinance = Object.keys(classes).length > 0;
    return out;
  }

  /** The early ("lipa yote mapema") deadline for a fee year, as a timestamp in Tanzania time (end of day). */
  function earlyDeadlineMs(ada) {
    const dl = (ada && ada.earlyDeadline) || [12, 15, -1];
    const y = Number(ada.year) + num(dl[2]);
    return Date.UTC(y, num(dl[0]) - 1, num(dl[1]), 23, 59, 59, 999) - 3 * 3600 * 1000;
  }

  /** The end of the early OFFER (ada.earlyOfferCutoff, e.g. [11, 10, -1] = 10 November the year before), or 0 when the year has none. */
  function earlyOfferCutoffMs(ada) {
    const dl = ada && ada.earlyOfferCutoff;
    if (!Array.isArray(dl) || !num(dl[0]) || !num(dl[1])) return 0;
    const y = Number(ada.year) + num(dl[2]);
    return Date.UTC(y, num(dl[0]) - 1, num(dl[1]), 23, 59, 59, 999) - 3 * 3600 * 1000;
  }

  /**
   * "Lipa yote mapema": did this child pay the full early amount by the early deadline?
   * input: { ada, classLevel, classNode (feesStructure/{y}/{class}), payments: [{amount, ts}] (approved,
   *          for that fee year), override (studentOverrides/{y}/{id}) }
   * Returns null, or { fee, planId, planName, paidByDeadline, deadlineMs }.
   * The early amount comes from Finance (classNode.planOptions.early) and falls back to the Ada table.
   */
  function earlyProposal(input) {
    const { ada, classLevel, classNode, payments, override, feeOverride } = input || {};
    if (!ada || !classLevel) return null;
    const planKey = (ada.classPlan || {})[classLevel];
    const adaEarly = planKey && ada.plans[planKey] ? num(ada.plans[planKey].early) : 0;
    const finEarly = num(classNode && classNode.planOptions && classNode.planOptions.early && classNode.planOptions.early.total);
    const fee = finEarly || adaEarly;
    if (!(fee > 0)) return null;
    const planId = ids(ada.year).early;
    if (override && String(override.planId || '') === planId) return null;
    // Never proposed for a child Finance already gave a per-child fee (Set Fee), nor for one who paid for the
    // year on or before the early-offer cutoff (that offer is decided child by child, e.g. ada + remedial together).
    if ((feeOverride && num(feeOverride.feePerYear != null ? feeOverride.feePerYear : feeOverride) > 0) || (override && num(override.feePerYear) > 0)) return null;
    const offerMs = earlyOfferCutoffMs(ada);
    if (offerMs && (payments || []).some((p) => num(p.ts) > 0 && num(p.ts) <= offerMs)) return null;
    const deadlineMs = earlyDeadlineMs(ada);
    const paidByDeadline = (payments || []).reduce((s, p) => s + (num(p.ts) > 0 && num(p.ts) <= deadlineMs ? num(p.amount) : 0), 0);
    if (paidByDeadline < fee) return null;
    return { fee, planId, planName: `Lipa yote mapema (${ada.year})`, paidByDeadline, deadlineMs };
  }

  /**
   * The early OFFER (paid on or before ada.earlyOfferCutoff), per child. Director's rule (2026-12-13):
   *  - remedial classes (ada.remedial.classes, e.g. 4/6/7): ada = paid - remedial total; the remedial is recorded
   *    as paid in all its instalments (remedial/payments), so it is not counted as ada;
   *  - other classes with an early price (2/3/5): fee = what was paid (paid in full);
   *  - classes without an early price, or less than half the year fee paid: 'partial' (the director decides).
   * payments: [{ amount, ts, hold }] (approved and waiting); held ones are not counted.
   * -> null | { kind: 'full'|'partial', paid, fee, remedial: { total, parts: [{ key, amount }] } | null }
   */
  function offerProposal(input) {
    const { ada, classLevel, payments } = input || {};
    const cut = earlyOfferCutoffMs(ada);
    if (!cut || !classLevel) return null;
    const counted = (payments || []).filter((p) => !p.hold && num(p.ts) > 0 && num(p.ts) <= cut && num(p.amount) > 0);
    if (!counted.length) return null;
    const paid = counted.reduce((s, p) => s + num(p.amount), 0);
    const planKey = (ada.classPlan || {})[classLevel];
    const plan = planKey ? ada.plans[planKey] : null;
    const rem = ada.remedial && (ada.remedial.classes || []).includes(classLevel) ? ada.remedial : null;
    const remTotal = rem ? num(rem.total) : 0;
    const fee = paid - remTotal;
    if (!plan || !plan.early || fee < num(plan.yearFee) / 2) return { kind: 'partial', paid, fee: null, remedial: null };
    const keys = (rem && rem.keys) || [];
    return { kind: 'full', paid, fee, remedial: rem ? { total: remTotal, parts: (rem.amounts || []).map((a, i) => ({ key: keys[i], amount: num(a) })).filter((p) => p.key) } : null };
  }

  /** The approval for an early-offer child: per-child fee + plan "lipa yote" (+ remedial paid), in one financeconfig request. */
  function offerOverrideRecord(proposal, meta) {
    const y = String(meta.year);
    const sid = String(meta.studentId || '');
    if (!sid || /[.#$/[\]]/.test(sid)) throw new Error('Bad student id');
    const planId = ids(y).early;
    const planName = `Lipa yote mapema (${y})`;
    const before = meta.before || null;
    const merged = { ...(before || {}), feePerYear: proposal.fee, planId, planName, paymentPlan: planName, customSchedule: null, updatedAt: meta.now, updatedBy: meta.recordedBy };
    const name = meta.studentName || sid;
    const fmt = (n) => num(n).toLocaleString('en-US');
    const remText = proposal.remedial ? ` = ada ${fmt(proposal.fee)} + remedial ${fmt(proposal.remedial.total)} (imelipwa yote)` : '';
    const summary = `Ofa ya ${meta.cutoffText || 'tarehe ya ofa'}: ${name} (${meta.studentAdm || sid}) alilipa ${fmt(proposal.paid)}${remText}. Ada ${y} = ${fmt(proposal.fee)}, imelipwa yote.`;
    const paidAt = meta.paidDate || '';
    const operations = [
      { op: 'set', path: `finance/${y}/studentFees/${sid}`, value: { feePerYear: proposal.fee, locked: true, reason: 'early-offer', updatedAt: meta.now, updatedBy: meta.recordedBy } },
      { op: 'set', path: `finance/${y}/studentPlans/${sid}`, value: { planId, updatedAt: meta.now, updatedBy: meta.recordedBy } },
      { op: 'set', path: `finance/${y}/studentCustomSchedules/${sid}`, value: null },
      { op: 'set', path: `studentOverrides/${y}/${sid}`, value: merged },
    ];
    (proposal.remedial ? proposal.remedial.parts : []).forEach((p) => operations.push({ op: 'set', path: `remedial/payments/${y}/${sid}/${p.key}`,
      value: { amount: p.amount, paidAt, note: `Ofa ya ${meta.cutoffText || ''}: imo kwenye malipo ya ${fmt(proposal.paid)}`, source: 'early-offer', recordedAt: meta.now, recordedBy: meta.recordedBy } }));
    return {
      approvalId: meta.approvalId, schoolId: meta.schoolId, sourceModule: 'financeconfig', source: 'Finance Config', status: 'pending',
      forYear: Number(y), academicYear: Number(y), financeYear: Number(y), createdAt: meta.now, datePaid: meta.now, recordedBy: meta.recordedBy,
      studentName: name, studentAdm: meta.studentAdm || sid, studentId: sid, className: meta.className || '', parentContact: '',
      amountPaidNow: 0, paymentMethod: 'Config Change', configTarget: name, configSummary: summary, notes: summary,
      modulePayload: {
        configAction: 'ada:early-offer', studentId: sid, studentName: name, studentAdm: meta.studentAdm || sid, className: meta.className || '',
        operations, historyEntries: [{ year: y, category: 'overrides', id: sid, action: 'update', before, after: merged }],
      },
    };
  }

  /** The per-child override approval, in the shape paymentedits.html queues (Set Fee + Set Plan in one). */
  function earlyOverrideRecord(proposal, meta) {
    const y = String(meta.year);
    const sid = String(meta.studentId || '');
    if (!sid || /[.#$/[\]]/.test(sid)) throw new Error('Bad student id');
    const before = meta.before || null;
    const merged = { ...(before || {}), feePerYear: proposal.fee, planId: proposal.planId, planName: proposal.planName, paymentPlan: proposal.planName, customSchedule: null, updatedAt: meta.now, updatedBy: meta.recordedBy };
    const name = meta.studentName || sid;
    const summary = `Lipa yote mapema ${y}: ${name} (${meta.studentAdm || sid}) amelipa ${num(proposal.paidByDeadline).toLocaleString('en-US')} kabla ya tarehe ya mwisho. Ada ${y} = ${num(proposal.fee).toLocaleString('en-US')}.`;
    return {
      approvalId: meta.approvalId, schoolId: meta.schoolId, sourceModule: 'financeconfig', source: 'Finance Config', status: 'pending',
      forYear: Number(y), academicYear: Number(y), financeYear: Number(y), createdAt: meta.now, datePaid: meta.now, recordedBy: meta.recordedBy,
      studentName: name, studentAdm: meta.studentAdm || sid, studentId: sid, className: meta.className || '', parentContact: '',
      amountPaidNow: 0, paymentMethod: 'Config Change', configTarget: name, configSummary: summary, notes: summary,
      modulePayload: {
        configAction: 'ada:early-override', studentId: sid, studentName: name, studentAdm: meta.studentAdm || sid, className: meta.className || '',
        operations: [
          { op: 'set', path: `finance/${y}/studentFees/${sid}`, value: { feePerYear: proposal.fee, locked: true, updatedAt: meta.now, updatedBy: meta.recordedBy } },
          { op: 'set', path: `finance/${y}/studentPlans/${sid}`, value: { planId: proposal.planId, updatedAt: meta.now, updatedBy: meta.recordedBy } },
          { op: 'set', path: `finance/${y}/studentCustomSchedules/${sid}`, value: null },
          { op: 'set', path: `studentOverrides/${y}/${sid}`, value: merged },
        ],
        historyEntries: [{ year: y, category: 'overrides', id: sid, action: 'update', before, after: merged }],
      },
    };
  }

  return { CLASS_ORDER, ids, financeConfigFromAda, queueYearAllowed, classShape, diff, approvalRecords, adaOverlayFromFinance, earlyDeadlineMs, earlyOfferCutoffMs, earlyProposal, earlyOverrideRecord, offerProposal, offerOverrideRecord };
});
