/**
 * shared/finance_math.js
 * Centralised finance computations shared across dashboards/pages.
 * Mirrors the math used inside finance.html so that every surface stays in sync.
 */
(function(global){
  'use strict';

  const SOMAP_DEFAULT_YEAR = Number(global.SOMAP_DEFAULT_YEAR) || 2025;
  const DEFAULT_CLASS_ORDER = ['Baby Class','Middle Class','Pre Unit Class','Class 1','Class 2','Class 3','Class 4','Class 5','Class 6','Class 7'];
  const CLASS_ORDER = Array.isArray(global.CLASS_ORDER) && global.CLASS_ORDER.length
    ? global.CLASS_ORDER
    : DEFAULT_CLASS_ORDER;
  const L = (s) => String(s || '').trim().toLowerCase();
  const CLASS_ALIASES = {
    'middle': 'Middle Class',
    'middle class': 'Middle Class',
    'pre unit': 'Pre Unit Class',
    'pre-unit': 'Pre Unit Class',
    'preunit': 'Pre Unit Class',
    'preunit class': 'Pre Unit Class',
    'pre unit class': 'Pre Unit Class',
    'pre-primary': 'Middle Class',
    'pre primary': 'Middle Class'
  };

  const normalizeClassLabel = (label) => {
    const key = L(label);
    return CLASS_ALIASES[key] || label;
  };
  const isMonthlyPlanName = (...values) => values.some((value) => {
    const text = String(value || '').toLowerCase();
    return text.includes('monthly') || text.includes('mwezi') || text.includes('malipo kwa mwezi');
  });
  function parseMonthlyAmountFromText(...values) {
    for (const value of values) {
      const text = String(value || '').toLowerCase();
      const match = text.match(/monthly[^0-9]*(\d+(?:\.\d+)?)\s*k|(\d+(?:\.\d+)?)\s*k[^0-9]*monthly|monthly[^0-9]*(\d{4,})/i);
      if (!match) continue;
      const raw = match[1] || match[2] || match[3];
      const amount = Number(raw);
      if (Number.isFinite(amount) && amount > 0) return amount < 1000 ? Math.round(amount * 1000) : Math.round(amount);
    }
    return 0;
  }
  function buildMonthlyScheduleFromRule(plan = {}, planId = '') {
    const rule = plan.monthly && typeof plan.monthly === 'object' ? plan.monthly : {};
    const monthlyAmount = Number(rule.amount || rule.monthlyAmount || 0) ||
      parseMonthlyAmountFromText(planId, plan.id, plan.planId, plan.name, plan.title, plan.label);
    if (!Number.isFinite(monthlyAmount) || monthlyAmount <= 0) return Array.isArray(plan.schedule) ? plan.schedule : [];
    const fromDay = Math.max(1, Math.min(28, Number(rule.dueDayStart || rule.fromDay || 1)));
    const windowLength = Math.max(1, Math.min(28, Number(rule.windowLengthDays || rule.windowLen || 10)));
    const monthLabels = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const monthFromRow = (row) => {
      const text = String(row?.label || '').toLowerCase();
      const labelIndex = monthLabels.findIndex((label) => text.includes(label.toLowerCase()));
      if (labelIndex >= 0) return labelIndex + 1;
      const match = String(row?.from || row?.start || '').match(/^(\d{1,2})[/-]/);
      return match ? Number(match[1]) : 0;
    };
    const fallbackByMonth = new Map((Array.isArray(plan.schedule) ? plan.schedule : [])
      .map((row) => [monthFromRow(row), row])
      .filter(([month]) => month >= 1 && month <= 12));
    const hasRuleDoubles = Object.prototype.hasOwnProperty.call(rule, 'doubleMonths');
    const hasRuleExcluded = Object.prototype.hasOwnProperty.call(rule, 'excludedMonths');
    const doubleMonths = hasRuleDoubles
      ? (Array.isArray(rule.doubleMonths) ? rule.doubleMonths : []).map(Number)
      : Array.from(fallbackByMonth.entries()).filter(([, row]) => Number(row?.amount || 0) > monthlyAmount).map(([month]) => month);
    const excludedMonths = hasRuleExcluded
      ? (Array.isArray(rule.excludedMonths) ? rule.excludedMonths : []).map(Number)
      : monthLabels.map((_, idx) => idx + 1).filter((month) => !fallbackByMonth.has(month) || Number(fallbackByMonth.get(month)?.amount || 0) <= 0);
    const pad = (num) => String(num).padStart(2, '0');
    return monthLabels.flatMap((label, idx) => {
      const month = idx + 1;
      if (excludedMonths.includes(month)) return [];
      const toDay = Math.min(fromDay + windowLength - 1, 28);
      return [{
        label: `Monthly: ${label}`,
        from: `${pad(month)}-${pad(fromDay)}`,
        to: `${pad(month)}-${pad(toDay)}`,
        amount: monthlyAmount * (doubleMonths.includes(month) ? 2 : 1),
        weight: 1,
      }];
    });
  }

  const shiftClassFallback = (baseClass, deltaYears) => {
    const normalizedBase = normalizeClassLabel(baseClass);
    const i = CLASS_ORDER.findIndex((c) => L(c) === L(normalizedBase));
    if (i < 0) return baseClass || '';
    const j = i + Number(deltaYears || 0);
    if (j < 0) return 'PRE-ADMISSION';
    if (j >= CLASS_ORDER.length) return 'GRADUATED';
    return CLASS_ORDER[j];
  };
  const shiftClassFn = typeof global.shiftClass === 'function' ? global.shiftClass : shiftClassFallback;

  // Class for a year, decided exactly like academic.html / scoresheet (the trusted source):
  // enrollment saved for the year → class transfer effective that year → otherwise the
  // registered class (2025 enrollment, else className/classLevel) moved up one class per
  // 1 January. Registrations up to 2025 count from 2025 (academic baseline); later
  // registrations count from their own registration year. Typed academicYear/year fields
  // are never used, because they are what put children in the wrong class in finance.
  const CLASS_RULE_FROM_YEAR = 2026;
  // From 2027 (docs/fomu/CLASS_YEAR_CHECK.md): a late-written 2025 enrollment and an earlier-year
  // class transfer no longer add an extra promotion. 2026 results are untouched.
  const CLASS_FIX_FROM_YEAR = 2027;
  // Real registration year = the EARLIEST real date on the record (never typed year fields),
  // so a 2025 child whose record was re-saved in 2026 still counts as 2025.
  function realRegistrationYear(student) {
    const years = [];
    for (const v of [student?.createdTs, student?.admissionTs, student?.createdAt, student?.registeredAt, student?.timestamp]) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 1e11) years.push(new Date(v).getFullYear());
      else if (typeof v === 'string' && /^\d{12,13}$/.test(v.trim())) years.push(new Date(Number(v)).getFullYear());
    }
    for (const v of [student?.dateOfRegistration, student?.dateRegistered]) {
      const m = /^(\d{4})-\d{2}-\d{2}/.exec(String(v || '').trim());
      if (m) years.push(Number(m[1]));
    }
    const auto = String(student?.admissionNumber || '').match(/^AUTO-(\d{12,13})$/i);
    if (auto) years.push(new Date(Number(auto[1])).getFullYear());
    const ok = years.filter((n) => n >= 2000 && n <= 2100);
    return ok.length ? Math.min(...ok) : null;
  }
  function canonYearClass(name) {
    const s = String(name || '').trim();
    if (!s) return '';
    const low = s.toLowerCase();
    if (low === 'graduated') return 'GRADUATED';
    if (low.includes('baby')) return 'Baby Class';
    if (low.includes('middle')) return 'Middle Class';
    if (low.includes('pre') || low.includes('nursery') || low.includes('unit')) return 'Pre Unit Class';
    const m = low.match(/class\s*(\d+)/) || low.match(/\b(\d+)\b/);
    if (m) return `Class ${parseInt(m[1], 10)}`;
    return s;
  }
  function makeEnrollmentLookup(raw) {
    const byId = {};
    const byAdmission = {};
    const add = (id, entry) => {
      if (id && entry && typeof entry === 'object') byId[id] = Object.assign(byId[id] || {}, entry);
    };
    Object.entries(raw || {}).forEach(([key, value]) => {
      if (!value || typeof value !== 'object') return;
      if (value.studentId || value.id || value.className || value.classLevel || value.class || value.grade) {
        add(value.id || value.studentId || key, value);
        return;
      }
      // Enrollments grouped by class: enrollments/{year}/{Class}/{studentId}
      Object.entries(value).forEach(([stuId, stuVal]) => {
        const entry = (stuVal && typeof stuVal === 'object') ? { ...stuVal } : {};
        if (!entry.className && !entry.classLevel && !entry.class && !entry.grade) entry.className = key;
        add(entry.id || entry.studentId || stuId, entry);
      });
    });
    Object.values(byId).forEach((entry) => {
      const adm = entry.admissionNumber || entry.admissionNo || entry.admNo || '';
      if (adm && !byAdmission[adm]) byAdmission[adm] = entry;
    });
    return (studentId, admissionNo) => {
      if (studentId && byId[studentId]) return byId[studentId];
      if (admissionNo && byId[admissionNo]) return byId[admissionNo];
      if (admissionNo && byAdmission[admissionNo]) return byAdmission[admissionNo];
      return {};
    };
  }
  function resolveYearClass(student, anchorEnroll, yearEnroll, year) {
    const y = Number(year);
    if (!student || !Number.isFinite(y)) return '';
    const fromEntry = (e) => (e && typeof e === 'object') ? (e.className || e.classLevel || e.class || e.grade || '') : '';
    const yearClass = fromEntry(yearEnroll);
    if (yearClass) return canonYearClass(yearClass);
    const transfer = student.lastClassTransfer || student.meta?.lastClassTransfer;
    const transferYear = transfer?.effectiveDate ? new Date(String(transfer.effectiveDate) + 'T12:00:00').getFullYear() : null;
    if (transfer?.toClass && Number(transferYear) === y) return canonYearClass(transfer.toClass);
    const anchorClass = fromEntry(anchorEnroll);
    const studentClass = student.className || student.classLevel || student.class || student.grade || student.gradeLevel || '';
    const baseClass = canonYearClass(anchorClass || studentClass);
    if (!baseClass) return '';
    let admissionYear = null;
    for (const v of [student.createdTs, student.admissionTs, student.createdAt, student.admissionDate, student.admissionYear, student.admYear]) {
      if (v == null) continue;
      const parsed = typeof v === 'number' ? new Date(v).getFullYear() : (/^\d{4}$/.test(String(v).trim()) ? Number(v) : null);
      if (Number.isFinite(parsed)) { admissionYear = parsed; break; }
    }
    const hasAnchor = anchorEnroll && typeof anchorEnroll === 'object' && Object.keys(anchorEnroll).length > 0;
    let delta = 0;
    let fixedBase = '';
    if (y >= CLASS_FIX_FROM_YEAR) {
      // 2027+ only (2026 and earlier stay exactly as they were).
      // (1) A class transfer in an earlier year is the latest known class: count from it.
      if (transfer?.toClass && Number.isFinite(transferYear) && transferYear >= CLASS_RULE_FROM_YEAR && transferYear < y) {
        fixedBase = canonYearClass(transfer.toClass);
        delta = y - transferYear;
      } else {
        // (2) A "2025" enrollment of a child who really joined in 2026 or later was written while the
        // working year was still 2025: it holds the class of the joining year, not of 2025.
        const realYear = realRegistrationYear(student);
        if (hasAnchor && Number.isFinite(realYear) && realYear > SOMAP_DEFAULT_YEAR) delta = Math.max(0, y - realYear);
        else if (hasAnchor || (Number.isFinite(admissionYear) && admissionYear <= SOMAP_DEFAULT_YEAR)) delta = y - SOMAP_DEFAULT_YEAR;
        else if (Number.isFinite(admissionYear) && admissionYear < y) delta = y - admissionYear;
      }
    } else if (hasAnchor || (Number.isFinite(admissionYear) && admissionYear <= SOMAP_DEFAULT_YEAR)) delta = y - SOMAP_DEFAULT_YEAR;
    else if (Number.isFinite(admissionYear) && admissionYear < y) delta = y - admissionYear;
    if (fixedBase) {
      const fIdx = CLASS_ORDER.findIndex((c) => L(c) === L(fixedBase));
      if (fIdx >= 0) {
        const fNext = fIdx + delta;
        if (fNext >= CLASS_ORDER.length) return 'GRADUATED';
        return CLASS_ORDER[fNext];
      }
    }
    const idx = CLASS_ORDER.findIndex((c) => L(c) === L(baseClass));
    if (idx < 0) return baseClass;
    const next = idx + delta;
    if (next < 0) return 'PRE-ADMISSION';
    if (next >= CLASS_ORDER.length) return 'GRADUATED';
    return CLASS_ORDER[next];
  }

  const datasetCache = {};
  const summaryCache = {};
  const expensesCache = {};
  const approvalsCache = {};

  function getDb(){
    if (global.db && typeof global.db.ref === 'function') return global.db;
    if (global.firebase?.database) {
      try { return global.firebase.database(); } catch (_) {}
    }
    return null;
  }

  function schoolPrefix(){
    const schoolId =
      global.currentSchoolId ||
      (global.SOMAP && (typeof global.SOMAP.getSchoolId === 'function'
        ? global.SOMAP.getSchoolId()
        : global.SOMAP.getSchool?.()?.id));
    if (!schoolId || schoolId === 'socrates-school') return '';
    return `schools/${schoolId.replace(/\/+$/,'')}/`;
  }

  function pref(path){
    const trimmed = String(path || '').replace(/^\/+/, '');
    return `${schoolPrefix()}${trimmed}`;
  }

  function activeSchoolId(){
    return String(
      global.SOMAP?.getSchool?.()?.id ||
      global.currentSchoolId ||
      global.SOMAP?.getSchoolId?.() ||
      'socrates-school'
    ).trim();
  }

  function activeSchoolCacheKey(year){
    return `${activeSchoolId() || 'socrates-school'}::${normalizeYear(year)}`;
  }

  function normalizeYear(year){
    const num = Number(year);
    if (!Number.isFinite(num)) return String(SOMAP_DEFAULT_YEAR);
    return String(num);
  }

  function clamp(n){ return Math.max(0, Math.round(Number(n) || 0)); }
  function fmtNumber(n){ return Number(n) || 0; }

  const financeDedupe = global.SOMAP_FINANCE || {};
  function dedupePayments(paymentsSource, workingYear, studentRef){
    if (financeDedupe.dedupePaymentMap) {
      return financeDedupe.dedupePaymentMap(paymentsSource, workingYear, studentRef);
    }
    const seen = new Set();
    const clean = {};
    Object.entries(paymentsSource || {}).forEach(([key, value]) => {
      if (!value || typeof value !== 'object') return;
      const amount = Number(value.amount || value.paidAmount || 0);
      const ref = String(value.referenceCode || value.ref || '').trim().toUpperCase();
      const ts = String(value.timestamp || value.date || value.paymentDate || '');
      const idKey = `${workingYear}|${studentRef}|${amount}|${ref}|${ts}`;
      if (seen.has(idKey)) return;
      seen.add(idKey);
      clean[key] = value;
    });
    return clean;
  }
  function todayYMD(targetYear){
    const now = new Date();
    const y = Number(targetYear);
    return {
      y: Number.isFinite(y) ? y : now.getFullYear(),
      m: now.getMonth() + 1,
      d: now.getDate()
    };
  }
  function dateFromYMD(y, m, d){ return new Date(y, m - 1, d).getTime(); }
  function planScheduleTS(raw, academicYear, endOfDay, calendarYear){
    if (raw == null) return 0;
    const boundary = (y, m, d) => endOfDay
      ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
      : new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (Array.isArray(raw) && raw.length >= 2) {
      const m = Number(raw[0]);
      const d = Number(raw[1]);
      const y = (!calendarYear && m === 12) ? Number(academicYear) - 1 : Number(academicYear);
      return boundary(y, m, d);
    }
    const value = String(raw).trim();
    const full = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (full) return boundary(Number(full[1]), Number(full[2]), Number(full[3]));
    const md = value.match(/^(\d{1,2})[/-](\d{1,2})$/);
    if (md) {
      const m = Number(md[1]);
      const d = Number(md[2]);
      const y = (!calendarYear && m === 12) ? Number(academicYear) - 1 : Number(academicYear);
      return boundary(y, m, d);
    }
    const ts = Date.parse(value);
    return Number.isFinite(ts) ? ts : 0;
  }
  function isPast(ts){ return Date.now() > ts; }
  function apportion(total, weights){
    if (!Array.isArray(weights) || !weights.length) return [];
    const sumW = weights.reduce((a, b) => a + b, 0);
    let amounts = weights.map((w) => Math.floor((w * total) / sumW));
    let sumA = amounts.reduce((a, b) => a + b, 0);
    let rem = total - sumA;
    if (rem > 0) {
      const sortedIdx = [...weights.keys()].sort((a, b) => weights[b] - weights[a]);
      for (let i = 0; i < rem; i++) amounts[sortedIdx[i % sortedIdx.length]]++;
    }
    return amounts;
  }

  const installmentConfigs = {
    lower: {
      type: '6',
      weights: [44, 13, 12, 22, 22, 16],
      labels: ['Inst 1', 'Inst 2', 'Inst 3', 'Inst 4', 'Inst 5', 'Inst 6'],
      windows: [
        { from: [12, 1], to: [1, 10] },
        { from: [3, 1], to: [3, 15] },
        { from: [4, 1], to: [4, 15] },
        { from: [5, 1], to: [5, 15] },
        { from: [7, 1], to: [7, 15] },
        { from: [9, 1], to: [9, 15] },
      ]
    },
    class4_7: {
      type: '4',
      weights: [328, 180, 176, 132],
      labels: ['Inst 1', 'Inst 2', 'Inst 3', 'Inst 4'],
      windows: [
        { from: [12, 1], to: [1, 10] },
        { from: [3, 1], to: [3, 15] },
        { from: [4, 1], to: [4, 15] },
        { from: [5, 1], to: [5, 15] },
      ]
    },
    class5: {
      type: '6',
      weights: [44, 23, 22, 32, 26, 17],
      labels: ['Inst 1','Inst 2','Inst 3','Inst 4','Inst 5','Inst 6'],
      windows: [
        { from: [12, 1], to: [1, 10] },
        { from: [3, 1], to: [3, 15] },
        { from: [4, 1], to: [4, 15] },
        { from: [5, 1], to: [5, 15] },
        { from: [7, 1], to: [7, 15] },
        { from: [9, 1], to: [9, 15] },
      ]
    },
    class6: {
      type: '6',
      weights: [236, 115, 110, 160, 160, 100],
      labels: ['Inst 1','Inst 2','Inst 3','Inst 4','Inst 5','Inst 6'],
      windows: [
        { from: [12, 1], to: [1, 10] },
        { from: [3, 1], to: [3, 15] },
        { from: [4, 1], to: [4, 15] },
        { from: [5, 1], to: [5, 15] },
        { from: [7, 1], to: [7, 15] },
        { from: [9, 1], to: [9, 15] },
      ]
    },
    class7: {
      type: '4',
      weights: [340, 190, 180, 110],
      labels: ['Inst 1','Inst 2','Inst 3','Inst 4'],
      windows: [
        { from: [12, 1], to: [1, 10] },
        { from: [3, 1], to: [3, 15] },
        { from: [4, 1], to: [4, 15] },
        { from: [5, 1], to: [5, 15] },
      ]
    },
    monthly: {
      type: 'monthly',
      weights: [2, 1, 1, 1, 1, 1, 2, 1, 1, 1],
      labels: ['Jan (2 months)', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul (2 months)', 'Aug', 'Sep', 'Oct'],
      windows: [
        { from: [1, 1], to: [1, 10] }, { from: [2, 1], to: [2, 10] }, { from: [3, 1], to: [3, 10] },
        { from: [4, 1], to: [4, 10] }, { from: [5, 1], to: [5, 10] }, { from: [6, 1], to: [6, 10] },
        { from: [7, 1], to: [7, 10] }, { from: [8, 1], to: [8, 10] }, { from: [9, 1], to: [9, 10] },
        { from: [10, 1], to: [10, 10] },
      ]
    },
    '2inst': {
      type: '2',
      weights: [1, 1],
      labels: ['1st Half', '2nd Half'],
      windows: [
        { from: [1, 1], to: [1, 10] },
        { from: [7, 1], to: [7, 5] },
      ]
    },
    full: {
      type: 'full',
      weights: [1],
      labels: ['Full Year'],
      windows: [
        { from: [1, 1], to: [1, 10] },
      ]
    }
  };

  // From 2027 Class 6 is an exam class on the same 4 instalments as Class 4 & 7
  // (Ada 2027). Years before 2027 are untouched.
  const CLASS6_FOUR_INST_FROM = 2027;

  // 2027 fee decisions (director, 2026-12-08). Only years listed here change; 2026 and earlier
  // never reach this table. Shared by every page that keeps its own schedule builder (finance,
  // payment, workers attendance), so they cannot drift apart.
  //  - Class 4, 6 and 7 are exam classes: the only plans are mikupuo 4 (these exact amounts and
  //    windows, as on the Ada page) or "lipa yote mapema" before 15 December. No "mara 2", no
  //    monthly, no 6 instalments: any other plan name falls to mikupuo 4.
  //  - "4-instalments" (the joining-form plan name) is a 4-instalment plan for every class.
  const FOUR_WINDOWS = [
    { from: [12, 1], to: [1, 10] },
    { from: [3, 1], to: [3, 15] },
    { from: [4, 1], to: [4, 15] },
    { from: [5, 1], to: [5, 15] },
  ];
  const EXAM_FEE_RULES = {
    2027: {
      'class 4': [356000, 195000, 190000, 143000],
      'class 6': [356000, 195000, 190000, 188000],
      'class 7': [356000, 195000, 190000, 188000],
    },
  };
  const examConfigCache = {};
  function feeRuleConfig(student, year){
    const rules = EXAM_FEE_RULES[Number(year)];
    if (!rules) return null;
    const plan = L(student?.paymentPlan || student?.planName || '');
    const cls = L(student?.classLevel || student?.className || '');
    const amounts = rules[cls];
    if (amounts) {
      const isEarly = /full|year|mapema|early|lipa yote/.test(plan);
      const key = `${year}|${cls}|${isEarly ? 'early' : 'm4'}`;
      if (!examConfigCache[key]) {
        examConfigCache[key] = isEarly
          ? { type: 'full', weights: [1], labels: ['Full Year (before 15 Dec)'], windows: [{ from: [12, 1], to: [12, 15] }] }
          : { type: '4', weights: amounts.slice(), labels: ['Inst 1', 'Inst 2', 'Inst 3', 'Inst 4'], windows: FOUR_WINDOWS };
      }
      return examConfigCache[key];
    }
    if (/\b4\s*-\s*inst/.test(plan)) return installmentConfigs.class4_7;
    return null;
  }
  global.SomapFeeRules = { configFor: feeRuleConfig, EXAM_FEE_RULES };
  // From 2027 a child's own plan (a per-student plan override that differs from the class default,
  // e.g. "mara 2", "lipa yote", monthly) beats the class instalment rows. Before 2027 the old rule stays:
  // only monthly / full-year overrides beat class instalments (2026 books never change).
  const PLAN_OVERRIDE_WINS_FROM = 2027;
  global.SomapPlanOverrideRule = {
    fromYear: PLAN_OVERRIDE_WINS_FROM,
    wins: (year, hasExplicitPlanOverride, hasPlanSchedule) => Number(year) >= PLAN_OVERRIDE_WINS_FROM && Boolean(hasExplicitPlanOverride) && hasPlanSchedule !== false,
  };

  function getConfig(student, year){
    const ruled = feeRuleConfig(student, year);
    if (ruled) return ruled;
    const plan = L(student?.paymentPlan || '');
    const cls = L(student?.classLevel || student?.className || '');
    const isFourInst = plan.includes('(4)') || /\b4\s*inst/.test(plan) || /mku\.?\s*4/.test(plan);
    const isSixInst = plan.includes('(6)') || /\b6\s*inst/.test(plan) || /dirisha la malipo\s*\(6\)/.test(plan);
    if (plan.includes('monthly') || plan.includes('mwezi')) return installmentConfigs.monthly || installmentConfigs.lower;
    if (plan.includes('2')) return installmentConfigs['2inst'];
    if (plan.includes('full')) return installmentConfigs.full;
    if (cls === 'class 6' && Number(year) >= CLASS6_FOUR_INST_FROM) return installmentConfigs.class4_7;
    if (isFourInst || (plan.includes('inst') && (cls === 'class 4' || cls === 'class 7'))) return installmentConfigs.class4_7;
    if (isSixInst || plan.includes('inst')) {
      if (cls === 'class 1' || cls === 'class 2' || cls === 'class 3') return installmentConfigs.lower;
      if (cls === 'class 5') return installmentConfigs.class5;
      if (cls === 'class 6') return installmentConfigs.class6;
    }
    if (cls === 'class 1' || cls === 'class 2' || cls === 'class 3') return installmentConfigs.lower;
    if (cls === 'class 4' || cls === 'class 7') return installmentConfigs.class4_7;
    if (cls === 'class 5') return installmentConfigs.class5;
    if (cls === 'class 6') return installmentConfigs.class6;
    return installmentConfigs.lower;
  }

  function normalizePayments(source, targetYear){
    if (!source) return {};
    const normalized = {};
    const desiredYear = Number(targetYear);
    Object.entries(source).forEach(([key, raw]) => {
      if (raw == null) return;
      if (typeof raw === 'number') {
        if (raw <= 0) return;
        normalized[key] = {
          amount: Number(raw),
          timestamp: Date.now(),
          academicYear: Number.isFinite(desiredYear) ? desiredYear : undefined,
        };
        return;
      }
      const amount = Number(raw.amount ?? raw.value ?? raw.paid ?? raw.payment ?? raw.total ?? 0);
      if (!Number.isFinite(amount) || amount <= 0) return;
      const timestamp = Number(
        raw.timestamp ?? raw.datePaid ?? raw.createdAt ?? raw.recordedAt ?? raw.updatedAt ?? raw.time ?? Date.now()
      );
      let paymentYear = Number(
        raw.academicYear ??
        raw.financeYear ??
        raw.feeYear ??
        raw.year ??
        raw._year ??
        raw.academic_session
      );
      if (!Number.isFinite(paymentYear)) {
        const tsDate = new Date(timestamp);
        if (!Number.isNaN(tsDate.getTime())) paymentYear = tsDate.getFullYear();
      }
      if (Number.isFinite(desiredYear) && Number.isFinite(paymentYear) && paymentYear !== desiredYear) return;
      const payload = { ...raw, amount, timestamp };
      if (Number.isFinite(paymentYear)) payload.academicYear = paymentYear;
      else if (Number.isFinite(desiredYear)) payload.academicYear = desiredYear;
      normalized[key] = payload;
    });
    return normalized;
  }

  // Year-end fee rule (2026+): the fee per year is the source of truth, not the plan rows.
  // 1) If the plan/override rows add up to less than the fee (e.g. "Monthly 40k" on an
  //    890,000 fee), the unscheduled remainder becomes a "Year balance" row due 10 Oct.
  // 2) Once 10 Oct has passed, every row scheduled after it is due too, so any remaining
  //    year balance becomes overdue debt for every plan (monthly, instalments, custom).
  // Approved deadline extensions still apply on top of this via the normal extension flow.
  const YEAR_END_FEE_RULE_FROM_YEAR = 2026;
  function applyYearEndFeeRule(schedule, student, year, nowTs){
    const items = Array.isArray(schedule?.items) ? schedule.items : null;
    const y = Number(year);
    if (!items || !student || student.isGraduated) return schedule;
    if (!Number.isFinite(y) || y < YEAR_END_FEE_RULE_FROM_YEAR) return schedule;
    const now = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
    const dueFromTS = new Date(y, 9, 1, 0, 0, 0, 0).getTime();
    const dueTS = new Date(y, 9, 10, 23, 59, 59, 999).getTime();
    const fee = Math.max(0, Math.round(Number(student.feePerYear) || 0));
    const scheduled = items.reduce((sum, it) => sum + Math.max(0, Math.round(Number(it?.amount) || 0)), 0);
    const shortfall = fee - scheduled;
    // Ignore per-row rounding remainders (e.g. 890,000 / 6); only real gaps become a row.
    if (shortfall > 100) {
      const row = {
        key: 'yearEndBalance',
        label: 'Year balance (fee per year) - due 10 Oct',
        fromTS: dueFromTS,
        toTS: dueTS,
        amount: shortfall,
        carryComponent: 0,
        paidAllocated: 0,
        status: 'Pending',
        yearEndRule: true
      };
      const insertAt = items.findIndex((it) => Number(it?.toTS || 0) > dueTS);
      if (insertAt >= 0) items.splice(insertAt, 0, row); else items.push(row);
    }
    if (now > dueTS) {
      items.forEach((it) => {
        if (!it || !(Number(it.toTS || 0) > dueTS)) return;
        it.originalFromTS = it.fromTS;
        it.originalToTS = it.toTS;
        it.fromTS = Math.min(Number(it.fromTS || dueFromTS), dueFromTS);
        it.toTS = dueTS;
        it.yearEndRule = true;
        if (!/due 10 Oct/.test(String(it.label || ''))) it.label = `${it.label || 'Item'} (year end - due 10 Oct)`;
      });
    }
    let lastDueIndex = -1;
    let expectedToDate = 0;
    items.forEach((it, idx) => {
      if (Number(it.toTS || 0) < now) { lastDueIndex = idx; expectedToDate += Math.max(0, Number(it.amount || 0)); }
    });
    schedule.periodLabelNow = lastDueIndex >= 0 ? items[lastDueIndex].label : '-';
    schedule.expectedToDate = expectedToDate;
    return schedule;
  }

  function buildSchedule(student, targetYear){
    return applyYearEndFeeRule(buildScheduleCore(student, targetYear), student, todayYMD(targetYear).y);
  }

  function buildScheduleCore(student, targetYear){
    if (!student || student.isGraduated) {
      return { items: [], periodLabelNow: '-', expectedToDate: 0 };
    }
    const { y } = todayYMD(targetYear);

    if (Array.isArray(student._customSchedule) && student._customSchedule.length) {
      const sc = student._customSchedule
        .filter((it) => it && it.label && it.from && it.to)
        .map((it, idx) => ({
          key: `custom${idx + 1}`,
          label: String(it.label || 'Item'),
          fromTS: new Date(it.from).getTime() || 0,
          toTS: new Date(it.to).getTime() || 0,
          amount: Math.max(0, Math.round(Number(it.amount) || 0)),
          paidAllocated: 0,
          status: 'Pending'
        }));
      let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
      const now = Date.now();
      sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
      if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
      return { items: sc, periodLabelNow: periodLabel, expectedToDate };
    }

    if (Array.isArray(student._planSchedule) && student._planSchedule.length) {
      const baseFee = Math.max(0, Math.round(Number(student.baseFee ?? (student.feePerYear - (student.carryAmount || 0))) || 0));
      const carryAmount = Math.max(0, Number(student.carryAmount || 0));
      const planName = String(student.paymentPlan || '').toLowerCase();
      const isMonthlyPlan = planName.includes('monthly') || planName.includes('mwezi') ||
        student._planSchedule.some((s) => String(s.label || '').includes('Monthly:'));
      const explicitAmounts = student._planSchedule.map((s) => Math.max(0, Math.round(Number(s.amount) || 0)));
      const hasExplicitAmounts = explicitAmounts.some((amount) => amount > 0);
      const weights = student._planSchedule.map((s) => Math.max(0, Number(s.weight) || 0));
      let amounts = hasExplicitAmounts ? explicitAmounts : apportion(baseFee, weights);
      if (carryAmount > 0) {
        if (amounts.length) amounts[0] += carryAmount; else amounts.push(carryAmount);
      }
      const sc = student._planSchedule.map((s, i) => {
        let toTS = planScheduleTS(s.to, y, true, isMonthlyPlan);
        if (isMonthlyPlan && toTS > 0 && !Number.isNaN(toTS)) {
          const d = new Date(toTS);
          if (d.getDate() !== 10) {
            toTS = new Date(d.getFullYear(), d.getMonth(), 10, 23, 59, 59, 999).getTime();
          }
        }
        return {
          key: `inst${i + 1}`,
          label: s.label || `Inst ${i + 1}`,
          fromTS: planScheduleTS(s.from, y, false, isMonthlyPlan),
          toTS,
          amount: Math.max(0, amounts[i] || 0),
          paidAllocated: 0,
          status: 'Pending'
        };
      });
      let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
      const now = Date.now();
      sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
      if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
      return { items: sc, periodLabelNow: periodLabel, expectedToDate };
    }

    const config = getConfig(student, y);
    const baseFee = Math.max(0, Math.round(Number(student.baseFee ?? (student.feePerYear - (student.carryAmount || 0))) || 0));
    const carryAmount = Math.max(0, Number(student.carryAmount || 0));
    const amounts = apportion(baseFee, config.weights);
    if (carryAmount > 0) {
      if (amounts.length) amounts[0] += carryAmount;
      else amounts.push(carryAmount);
    }
    const sc = [];
    config.labels.forEach((label, i) => {
      let fromY = y, toY = y;
      const fromM = config.windows[i].from[0], fromD = config.windows[i].from[1];
      const toM = config.windows[i].to[0], toD = config.windows[i].to[1];
      if (fromM === 12) fromY = y - 1;
      if (toM === 12) toY = y - 1;
      const fromTS = dateFromYMD(fromY, fromM, fromD);
      const toTS = dateFromYMD(toY, toM, toD);
      sc.push({ key: `inst${i + 1}`, label, fromTS, toTS, amount: amounts[i] || 0, paidAllocated: 0, status: 'Pending' });
    });
    let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
    const now = Date.now();
    sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
    if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
    return { items: sc, periodLabelNow: periodLabel, expectedToDate };
  }

  function allocatePayments(student, schedule){
    const payList = [];
    if (student?.payments) {
      Object.values(student.payments).forEach((p) => {
        payList.push({ amount: clamp(p.amount), ts: Number(p.timestamp) || 0 });
      });
    }
    payList.sort((a, b) => a.ts - b.ts);
    let pot = payList.reduce((s, p) => s + p.amount, 0);
    const totalPaid = pot;
    let prevDebt = clamp(student.previousDebt || 0);
    const toPrev = Math.min(prevDebt, pot);
    prevDebt -= toPrev;
    pot -= toPrev;

    for (const it of schedule.items) {
      const need = Math.max(0, it.amount - it.paidAllocated);
      if (need <= 0) continue;
      if (pot <= 0) break;
      const use = Math.min(need, pot);
      it.paidAllocated += use;
      pot -= use;
    }
    const credit = Math.max(0, pot);
    const now = Date.now();
    for (const it of schedule.items) {
      const a = it.paidAllocated, need = it.amount;
      if (a >= need) it.status = 'Cleared';
      else if (isPast(it.toTS)) it.status = a > 0 ? 'Partially Paid (Overdue)' : 'Overdue';
      else it.status = a > 0 ? 'Partially Paid' : 'Pending';
    }
    const expectedToDate = schedule.items.filter((it) => it.toTS < now).reduce((s, it) => s + it.amount, 0);
    const paidConsumed = totalPaid - credit;
    const debtTillNow = Math.max(0, expectedToDate - paidConsumed);
    return { scheduleItems: schedule.items, prevDebtAfter: prevDebt, credit, totalPaid, debtTillNow };
  }

  function normalizeDeadlineExtensionRows(source) {
    if (!source || typeof source !== 'object') return [];
    return Object.entries(source).map(([id, raw]) => {
      const row = raw && typeof raw === 'object' ? raw : {};
      const oldDeadlineTs = Number(row.oldDeadlineTs || row.sourceOverdueTs || 0);
      const newDeadlineTs = Number(row.newDeadlineTs || row.extendedDeadlineTs || 0);
      const approvedAt = Number(row.approvedAt || row.createdAt || row.updatedAt || 0);
      const status = String(row.status || 'approved').trim().toLowerCase();
      return { id, ...row, oldDeadlineTs, newDeadlineTs, approvedAt, status };
    }).filter((row) => row.newDeadlineTs > 0);
  }

  function getStudentDeadlineExtensions(student) {
    if (!student || typeof student !== 'object') return [];
    if (Array.isArray(student._deadlineExtensions)) return student._deadlineExtensions;
    return [];
  }

  function getNextInstallmentStartTs(scheduleItems, overdueThroughTs) {
    if (!Array.isArray(scheduleItems) || !scheduleItems.length || !(overdueThroughTs > 0)) return 0;
    const matchIndex = scheduleItems.findIndex((item) => Number(item?.toTS || 0) === Number(overdueThroughTs));
    if (matchIndex < 0) {
      const later = scheduleItems
        .map((item) => Number(item?.fromTS || 0))
        .filter((ts) => ts > Number(overdueThroughTs))
        .sort((a, b) => a - b);
      return later[0] || 0;
    }
    for (let idx = matchIndex + 1; idx < scheduleItems.length; idx++) {
      const fromTs = Number(scheduleItems[idx]?.fromTS || 0);
      if (fromTs > 0) return fromTs;
    }
    return 0;
  }

  function pickLatestDeadlineExtension(student, overdueThroughTs) {
    const list = getStudentDeadlineExtensions(student);
    if (!list.length || !(overdueThroughTs > 0)) return null;
    const matches = list
      .filter((row) => row.status === 'approved')
      .filter((row) => {
        if (Number(row.oldDeadlineTs || 0) > 0) {
          return Number(row.oldDeadlineTs) === Number(overdueThroughTs);
        }
        return true;
      })
      .sort((a, b) => Number(b.approvedAt || b.createdAt || 0) - Number(a.approvedAt || a.createdAt || 0));
    return matches[0] || null;
  }

  function decorateStudentsWithDeadlineExtensions(students, extensionBuckets) {
    if (!students || typeof students !== 'object') return students || {};
    const buckets = extensionBuckets && typeof extensionBuckets === 'object' ? extensionBuckets : {};
    const byAdmission = {};
    Object.entries(students).forEach(([sid, student]) => {
      const adm = String(student?.admissionNumber || student?.admissionNo || '').trim();
      if (adm) byAdmission[adm] = sid;
    });
    Object.entries(students).forEach(([sid, student]) => {
      const adm = String(student?.admissionNumber || student?.admissionNo || '').trim();
      const fromId = normalizeDeadlineExtensionRows(buckets[sid] || {});
      const fromAdm = adm ? normalizeDeadlineExtensionRows(buckets[adm] || {}) : [];
      student._deadlineExtensions = [...fromId, ...fromAdm]
        .sort((a, b) => Number(a.createdAt || a.approvedAt || 0) - Number(b.createdAt || b.approvedAt || 0));
    });
    Object.keys(buckets).forEach((bucketKey) => {
      if (students[bucketKey]) return;
      const mapped = byAdmission[String(bucketKey).trim()];
      if (!mapped) return;
      const target = students[mapped];
      if (!target) return;
      const merged = [
        ...(Array.isArray(target._deadlineExtensions) ? target._deadlineExtensions : []),
        ...normalizeDeadlineExtensionRows(buckets[bucketKey] || {}),
      ];
      target._deadlineExtensions = merged
        .sort((a, b) => Number(a.createdAt || a.approvedAt || 0) - Number(b.createdAt || b.approvedAt || 0));
    });
    return students;
  }

  function computeStudentFinancials(student, targetYear){
    const feePerYear = Math.max(0, Number(student.feePerYear) || 0);
    const previousDebt = 0;
    const schedule = buildSchedule(student, targetYear);
    const alloc = allocatePayments(student, schedule);
    const paidAfterPrev = Math.max(0, alloc.totalPaid - (previousDebt - alloc.prevDebtAfter));
    const yearBalance = Math.max(0, feePerYear - paidAfterPrev);
    const carryAmount = Math.max(0, Number(student.carryAmount || 0));
    const totalPaid = Math.max(0, Number(alloc.totalPaid || 0));
    const carryOutstanding = Math.max(0, carryAmount - totalPaid);
    const hasCarryOutstanding = carryOutstanding > 0;
    const paidAfterCarry = Math.max(0, totalPaid - carryAmount);
    const nowTs = Date.now();
    const overdueRowsForBase = (alloc.scheduleItems || [])
      .filter((it) => Number(it.toTS || 0) > 0 && Number(it.toTS || 0) < nowTs)
      .sort((a, b) => Number(a.toTS || 0) - Number(b.toTS || 0));
    const overdueBaseExpected = overdueRowsForBase.reduce((sum, it) => {
      const totalExpected = Math.max(0, Number(it.amount || 0));
      const carryPart = Math.max(0, Number(it.carryComponent || 0));
      const installmentPart = Math.max(0, totalExpected - carryPart);
      return sum + installmentPart;
    }, 0);
    const overdueBaseOutstanding = Math.max(0, overdueBaseExpected - paidAfterCarry);
    const overdueRows = (alloc.scheduleItems || []).filter((it) => {
      const remaining = Math.max(0, Number(it.amount || 0) - Number(it.paidAllocated || 0));
      return Number(it.toTS || 0) > 0 && isPast(Number(it.toTS)) && remaining > 0;
    });
    const latestOverdue = overdueRows.length
      ? overdueRows.reduce((latest, row) => (Number(row.toTS || 0) > Number(latest.toTS || 0) ? row : latest), overdueRows[0])
      : null;
    const overdueThroughTsRaw = latestOverdue ? Number(latestOverdue.toTS || 0) : 0;
    const isOverdueDebtBase = overdueThroughTsRaw > 0 && alloc.debtTillNow > 0;
    const nextInstallmentStartTs = getNextInstallmentStartTs(alloc.scheduleItems || [], overdueThroughTsRaw);
    const extensionRecord = isOverdueDebtBase ? pickLatestDeadlineExtension(student, overdueThroughTsRaw) : null;
    let overdueThroughTs = overdueThroughTsRaw;
    if (extensionRecord && Number(extensionRecord.newDeadlineTs || 0) > 0) {
      overdueThroughTs = Number(extensionRecord.newDeadlineTs);
      if (nextInstallmentStartTs > 0) {
        overdueThroughTs = Math.min(overdueThroughTs, nextInstallmentStartTs - 1);
      }
    }
    const extensionActive = isOverdueDebtBase && overdueThroughTs > 0 && Date.now() <= overdueThroughTs;
    const isOverdueDebt = isOverdueDebtBase && !extensionActive;
    const selectedYear = Number(targetYear);
    const prevYearNum = Number.isFinite(selectedYear) ? selectedYear - 1 : new Date().getFullYear() - 1;
    const carryOverdueTs = new Date(prevYearNum, 11, 31, 23, 59, 59, 999).getTime();
    const effectivelyCarryDebt = (hasCarryOutstanding || (carryAmount > 0 && yearBalance > 0 && yearBalance <= carryAmount + 100)) && !isOverdueDebt;
    const periodDebtLabel = (isOverdueDebtBase && overdueThroughTs > 0)
      ? new Date(overdueThroughTs).toLocaleDateString()
      : (effectivelyCarryDebt ? new Date(carryOverdueTs).toLocaleDateString() : '-');
    const overdueWindowLabel = ((isOverdueDebtBase || extensionActive) && latestOverdue)
      ? `${new Date(Number(latestOverdue.fromTS || 0)).toLocaleDateString()} - ${new Date(Number(overdueThroughTs || latestOverdue.toTS || 0)).toLocaleDateString()}`
      : (effectivelyCarryDebt
          ? `Carry from ${prevYearNum} — due by ${new Date(carryOverdueTs).toLocaleDateString()}`
          : '-');
    const debtTillNowCapped = Math.min(
      Math.max(0, Number(alloc.debtTillNow || 0)),
      Math.max(0, Number(yearBalance || 0))
    );
    const debtForCollection = isOverdueDebt
      ? debtTillNowCapped
      : (extensionActive
          ? Math.max(0, hasCarryOutstanding ? carryOutstanding : 0)
          : Math.max(0, (hasCarryOutstanding ? carryOutstanding : 0) + overdueBaseOutstanding));
    const rawDebtForDisplay = debtForCollection > 0
      ? debtForCollection
      : (!extensionActive && effectivelyCarryDebt && yearBalance > 0 ? yearBalance : 0);
    const debtForDisplay = Math.min(Math.max(0, Number(yearBalance || 0)), Math.max(0, Number(rawDebtForDisplay || 0)));
    const finalPeriodDebtLabel = (debtForDisplay > 0 && effectivelyCarryDebt) ? new Date(carryOverdueTs).toLocaleDateString() : periodDebtLabel;
    const finalOverdueWindowLabel = (debtForDisplay > 0 && effectivelyCarryDebt) ? `Carry from ${prevYearNum} — due by ${new Date(carryOverdueTs).toLocaleDateString()}` : overdueWindowLabel;
    return {
      feePerYear,
      previousDebt,
      paidAmount: alloc.totalPaid,
      balance: yearBalance,
      periodDebtLabel: finalPeriodDebtLabel,
      periodDebtValue: debtForDisplay,
      isOverdueDebt,
      extensionActive,
      extensionRecord: extensionRecord || null,
      extensionCappedByNextInstallment: Boolean(extensionRecord && nextInstallmentStartTs > 0 && Number(extensionRecord.newDeadlineTs || 0) >= nextInstallmentStartTs),
      nextInstallmentStartTs,
      overdueThroughTs,
      originalOverdueThroughTs: overdueThroughTsRaw,
      overdueWindowLabel: finalOverdueWindowLabel,
      hasCarryOutstanding: hasCarryOutstanding || effectivelyCarryDebt,
      carryOutstanding,
      credit: alloc.credit,
      scheduleItems: alloc.scheduleItems
    };
  }

function coerceFeeValue(value){
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^\d.-]/g, '');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'object') {
    const maybe =
      value.feePerYear ??
      value.baseFee ??
      value.amount ??
      value.total ??
      value.value;
    return coerceFeeValue(maybe);
  }
  return null;
}

function buildFinanceStudents(
  baseStudents = {},
  anchorEnrollments = {},
  enrollments = {},
  classFees = {},
  overrides = {},
  plans = {},
  ledgers = {},
  carryForward = {},
  studentFees = {},
  approvalsByStudent = {},
  year = SOMAP_DEFAULT_YEAR
){
    const targetYear = String(year || SOMAP_DEFAULT_YEAR);
    const targetYearNum = Number(targetYear);
    const currentSchoolId = activeSchoolId();
    const isNonEmptyObj = (o) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0;
    const toMs = (value) => {
      if (value === null || value === undefined) return null;
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (value > 1e12) return value;
        if (value > 1e10) return value;
        if (value > 1e9) return value * 1000;
        return value;
      }
      const s = String(value).trim();
      if (!s) return null;
      const auto = s.match(/^AUTO-(\d{10,13})$/i);
      if (auto) {
        const n = Number(auto[1]);
        if (!Number.isFinite(n)) return null;
        return n > 1e12 ? n : n * 1000;
      }
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        if (!Number.isFinite(n)) return null;
        return n > 1e12 ? n : n * 1000;
      }
      const parsed = Date.parse(s);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const getRegistrationMs = (stu) => {
      if (!stu || typeof stu !== 'object') return null;
      return (
        toMs(stu.timestamp) ??
        toMs(stu.createdAt) ??
        toMs(stu.registeredAt) ??
        toMs(stu.regTimestamp) ??
        toMs(stu.dateRegistered) ??
        toMs(stu.dateOfRegistration) ??
        toMs(stu.id) ??
        toMs(stu.studentId) ??
        toMs(stu.admissionNumber) ??
        toMs(stu.admissionNo) ??
        null
      );
    };
    const getRegistrationYear = (stu) => {
      const explicitYear = Number(stu?.academicYear || stu?.admissionYear || stu?.admYear || stu?.year);
      if (Number.isFinite(explicitYear)) return explicitYear;
      const ms = getRegistrationMs(stu);
      if (!ms) return null;
      const d = new Date(ms);
      const y = d.getFullYear();
      return Number.isFinite(y) ? y : null;
    };
    const looksDeleted = (stu) => {
      const status = String(stu?.status || '').trim().toLowerCase();
      return Boolean(
        stu?.deleted === true ||
        stu?.isDeleted === true ||
        stu?.archived === true ||
        stu?.isArchived === true ||
        stu?.removed === true ||
        stu?.isRemoved === true ||
        stu?.active === false ||
        status === 'deleted' ||
        status === 'archived' ||
        status === 'removed' ||
        status === 'shifted'
      );
    };
    const normalizeSchoolId = (value) => String(value || '').trim().toLowerCase().replace(/_/g, '-');
    const isCurrentSocrates = normalizeSchoolId(currentSchoolId) === 'socrates-school';
    const legacyCutoffMs = Date.UTC(2026, 6, 1);
    const recordSchoolId = (stu) => String(
      stu?.schoolId ||
      stu?.schoolID ||
      stu?.school_id ||
      stu?.currentSchoolId ||
      stu?.ownerSchoolId ||
      stu?.meta?.schoolId ||
      ''
    ).trim();
    const recordSchoolName = (stu) => String(
      stu?.schoolName ||
      stu?.school ||
      stu?.schoolBranch ||
      stu?.campusName ||
      stu?.meta?.schoolName ||
      ''
    ).trim().toLowerCase();
    const hasSocratesName = (name) => /socrates/.test(String(name || '').toLowerCase());
    const hasWrongSchoolProvenance = (stu) => {
      const sid = recordSchoolId(stu);
      if (sid && currentSchoolId && normalizeSchoolId(sid) !== normalizeSchoolId(currentSchoolId)) return true;
      const sname = recordSchoolName(stu);
      if (!sname) return false;
      if (isCurrentSocrates) return !hasSocratesName(sname);
      return hasSocratesName(sname);
    };
    const isUnmarkedNewSocratesLegacyLeak = (stu) => {
      if (!isCurrentSocrates || recordSchoolId(stu) || recordSchoolName(stu)) return false;
      const createdMs = getRegistrationMs(stu);
      return Number.isFinite(createdMs) && createdMs >= legacyCutoffMs;
    };
    const isCompleteStudent = (stu) => {
      if (!stu || typeof stu !== 'object') return false;
      if (looksDeleted(stu)) return false;
      if (hasWrongSchoolProvenance(stu)) return false;
      if (isUnmarkedNewSocratesLegacyLeak(stu)) return false;
      const admission = String(stu.admissionNumber || '').trim();
      const first = String(stu.firstName || '').trim();
      const last = String(stu.lastName || '').trim();
      if (!admission || L(admission) === 'n/a' || L(admission) === 'na') return false;
      if (!first || L(first) === 'n/a' || L(first) === 'na') return false;
      if (!last || L(last) === 'n/a' || L(last) === 'na') return false;
      return true;
    };
    const belongsToSelectedYear = (stu, selectedYear) => {
      const regYear = getRegistrationYear(stu);
      if (!Number.isFinite(selectedYear)) return false;
      if (!regYear) return true; // no timestamp — include legacy/migrated students
      return regYear <= selectedYear;
    };
    const hasPaymentsForYear = (paymentsObj, yNum) => {
      if (!paymentsObj || typeof paymentsObj !== 'object') return false;
      return Object.values(paymentsObj).some((p) => {
        if (!p) return false;
        const ay = Number(p.academicYear ?? p.financeYear ?? p.year);
        if (Number.isFinite(ay) && ay === yNum) return true;
        const ts = Number(p.timestamp ?? p.datePaid ?? p.createdAt);
        if (Number.isFinite(ts)) {
          const dt = new Date(ts);
          if (!Number.isNaN(dt.getTime()) && dt.getFullYear() === yNum) return true;
        }
        return false;
      });
    };

    const ids = new Set([
      ...Object.keys(anchorEnrollments || {}),
      ...Object.keys(enrollments || {}),
      ...Object.keys(overrides || {}),
      ...Object.keys(ledgers || {}),
      ...Object.keys(carryForward || {}),
      ...Object.keys(studentFees || {}),
      ...Object.keys(baseStudents || {}),
    ]);

    const anchorLookup = makeEnrollmentLookup(anchorEnrollments);
    const yearLookup = makeEnrollmentLookup(enrollments);
    const map = {};
    ids.forEach((id) => {
      const base = baseStudents[id] || {};
      const anchor = anchorEnrollments[id] || {};
      const enrollment = enrollments[id] || {};
      const override = overrides[id] || {};
      const ledgerEntry = ledgers[id] || {};
      const carry = carryForward[id] || {};
      const registrationYear = getRegistrationYear(base);

      if (!isCompleteStudent(base)) return;
      if (!belongsToSelectedYear(base, targetYearNum)) return;

      const hasTargetEnroll = isNonEmptyObj(enrollment);
      const carryAmount = Math.max(0, Number(carry.amount ?? carry.balance ?? 0));

      let studentFeeOverride = studentFees[id];
      if (!studentFeeOverride) {
        const admKey =
          base.admissionNumber || base.admissionNo ||
          anchor.admissionNumber || anchor.admissionNo ||
          enrollment.admissionNumber || enrollment.admissionNo || '';
        if (admKey && studentFees[admKey]) studentFeeOverride = studentFees[admKey];
      }

      const baseHasYearPayments = hasPaymentsForYear(base.payments, targetYearNum);

      let baseClass = '';
      if (hasTargetEnroll) {
        baseClass = enrollment.className || enrollment.classLevel || enrollment.class || '';
      } else {
        baseClass = base.classLevel || base.class || anchor.className || anchor.classLevel || anchor.class || '';
      }
      baseClass = normalizeClassLabel(baseClass);

      let delta = 0;
      if (!hasTargetEnroll && Number.isFinite(registrationYear) && Number.isFinite(targetYearNum)) {
        delta = targetYearNum - registrationYear;
      }
      let classLevel = shiftClassFn(baseClass, delta);
      if (targetYearNum >= CLASS_RULE_FROM_YEAR) {
        const admKey = String(base.admissionNumber || base.admissionNo || '').trim();
        const resolved = resolveYearClass(base, anchorLookup(id, admKey), yearLookup(id, admKey), targetYearNum);
        if (resolved) classLevel = normalizeClassLabel(resolved);
      }
      const classDefaults = classFees[classLevel] || classFees[baseClass] || {};
      const resolvedPlanId = override.planId || classDefaults.defaultPlanId || null;
      const resolvedPlan = resolvedPlanId ? plans[resolvedPlanId] : null;
      const classDefaultPlanId = classDefaults.defaultPlanId || classDefaults.defaultPlan || '';
      const hasPlanOverride = Boolean(override.planId) &&
        (!classDefaultPlanId || String(override.planId) !== String(classDefaultPlanId));

      const isMonthlyPlan = isMonthlyPlanName(resolvedPlanId, resolvedPlan?.name, override.planName, override.paymentPlan) ||
        (resolvedPlan?.schedule && Array.isArray(resolvedPlan.schedule) &&
          resolvedPlan.schedule.some((row) => String(row.label || '').includes('Monthly:')));
      const resolvedPlanSchedule = isMonthlyPlan && resolvedPlan
        ? buildMonthlyScheduleFromRule(resolvedPlan, resolvedPlanId)
        : (Array.isArray(resolvedPlan?.schedule) ? resolvedPlan.schedule : []);

      let paymentPlan =
        (resolvedPlan && resolvedPlan.name) ||
        override.planName ||
        override.paymentPlan ||
        enrollment.planName ||
        enrollment.paymentPlan ||
        classDefaults.defaultPlan ||
        base.paymentPlan ||
        '6-instalments';
      if (isMonthlyPlan) paymentPlan = 'Malipo kwa mwezi';

      const admissionNumber =
        enrollment.admissionNumber ||
        enrollment.admissionNo ||
        base.admissionNumber ||
        id;

      const explicitStudentFee = coerceFeeValue(studentFeeOverride);
      let baseFeeCandidate =
        (explicitStudentFee != null ? explicitStudentFee : undefined) ??
        override.feePerYear ??
        classDefaults.feePerYear ??
        base.feePerYear ??
        base.feeDue ??
        base.requiredFee ??
        0;
      if (isMonthlyPlan && (!baseFeeCandidate || baseFeeCandidate === 0) && resolvedPlanSchedule.length) {
        const totalFromSchedule = resolvedPlanSchedule.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
        if (totalFromSchedule > 0) baseFeeCandidate = totalFromSchedule;
      }

      const baseFee = Math.max(0, Math.round(Number(baseFeeCandidate) || 0));
      const effectiveFee = Math.max(0, baseFee + carryAmount);

      let paymentsSource = {};
      if (ledgerEntry && typeof ledgerEntry === 'object') {
        const yearBucket =
          ledgerEntry[targetYear] ||
          ledgerEntry[String(targetYear)] ||
          ledgerEntry[Number(targetYear)];
        if (yearBucket && typeof yearBucket === 'object') {
          if (yearBucket.payments) paymentsSource = yearBucket.payments;
          else if (yearBucket.entries) paymentsSource = yearBucket.entries;
          else if (yearBucket.records) paymentsSource = yearBucket.records;
          else paymentsSource = yearBucket;
        } else if (ledgerEntry.payments || ledgerEntry.entries || ledgerEntry.records) {
          paymentsSource = ledgerEntry.payments || ledgerEntry.entries || ledgerEntry.records;
        } else {
          paymentsSource = ledgerEntry;
        }
      } else if (ledgerEntry != null) {
        paymentsSource = ledgerEntry;
      }
      if (!Object.keys(paymentsSource || {}).length && base.payments) {
        const approvedFallback = {};
        Object.entries(base.payments).forEach(([key, entry]) => {
          if (!entry) return;
          const approvedMarker = Number(entry.approvedAt || entry.approved || 0);
          if (approvedMarker > 0) approvedFallback[key] = entry;
        });
        if (Object.keys(approvedFallback).length) paymentsSource = approvedFallback;
      }
      if (!Object.keys(paymentsSource || {}).length) {
        const fallbackEntries = approvalsByStudent[id] || [];
        if (fallbackEntries.length) {
          paymentsSource = {};
          fallbackEntries.forEach((entry, idx) => {
            const entryKey = entry.approvalId || `appr-${id}-${idx}`;
            paymentsSource[entryKey] = {
              amount: Number(entry.amount || 0),
              timestamp: Number(entry.timestamp || entry.approvedAt || Date.now()),
              method: entry.method || '',
              note: entry.note || '',
              referenceCode: entry.referenceCode || '',
              academicYear: Number(targetYear),
              approvedAt: Number(entry.approvedAt || entry.timestamp || Date.now()),
            };
          });
        }
      }

      const dedupedPayments = dedupePayments(paymentsSource, targetYear, admissionNumber || id);
      const payments = normalizePayments(dedupedPayments, targetYear);

      const parentContact =
        enrollment.parentPhone ||
        enrollment.guardianPhone ||
        base.primaryParentContact ||
        base.parentPhone ||
        base.guardianPhone ||
        base.contact ||
        '';

      const record = {
        ...base,
        classLevel,
        classLevelRaw: baseClass || '',
        paymentPlan,
        feePerYear: effectiveFee,
        baseFee,
        carryAmount,
        payments,
        financeYear: targetYear,
        academicYear: targetYear,
        primaryParentContact: parentContact || base.primaryParentContact,
        admissionNumber: admissionNumber || id,
        hasYearData: Boolean(
          isNonEmptyObj(enrollment) ||
          isNonEmptyObj(override) ||
          isNonEmptyObj(classDefaults) ||
          carryAmount > 0 ||
          effectiveFee > 0 ||
          Object.keys(payments || {}).length > 0 ||
          baseHasYearPayments
        ),
        isGraduated: classLevel === 'GRADUATED',
      };

      if (!isMonthlyPlan && Array.isArray(override.customSchedule) && override.customSchedule.length) {
        record._customSchedule = override.customSchedule;
      } else if (resolvedPlanSchedule.length) {
        record._planSchedule = resolvedPlanSchedule;
      }
      if (classDefaults && classDefaults.installments && typeof classDefaults.installments === 'object') {
        record._classInstallments = classDefaults.installments;
      }

      record.previousDebt = 0;
      if (!record.firstName && enrollment.firstName) record.firstName = enrollment.firstName;
      if (!record.lastName && enrollment.lastName) record.lastName = enrollment.lastName;
      if (!record.middleName && enrollment.middleName) record.middleName = enrollment.middleName;
      if (override && Object.keys(override).length) record.override = override;
      record._hasPlanOverride = hasPlanOverride;
      record._classDefaults = classDefaults;
      map[id] = record;
    });

    return map;
  }

  async function loadApprovedFinanceApprovals(year){
    const y = normalizeYear(year);
    const cacheKey = activeSchoolCacheKey(y);
    if (!approvalsCache[cacheKey]) {
      approvalsCache[cacheKey] = (async () => {
        const database = getDb();
        if (!database) return {};
        try {
          const snapshot = await database.ref(pref('approvalsHistory')).once('value');
          const tree = snapshot.val() || {};
          const grouped = {};
          const normalizedTargetYear = Number(y);
          Object.entries(tree).forEach(([_, months]) => {
            Object.entries(months || {}).forEach(([__, records]) => {
              Object.entries(records || {}).forEach(([key, record]) => {
                if (!record) return;
                const recordYear = Number(record.forYear ?? record.academicYear ?? record.year);
                if (!Number.isFinite(recordYear) || recordYear !== normalizedTargetYear) return;
                const finalStatus = String(record.finalStatus || record.status || '').toLowerCase();
                if (!['approved', 'completed'].includes(finalStatus)) return;
                const moduleSource = String(record.sourceModule || record.module || '').toLowerCase();
                if (!moduleSource.includes('finance')) return;
                const studentKey = record.studentId || record.modulePayload?.studentKey || record.studentAdm;
                if (!studentKey) return;
                const amount = Number(record.amountPaidNow ?? record.amount ?? record.paidAmount ?? 0);
                if (!(amount > 0)) return;
                const timestamp = Number(record.approvedAt || record.datePaid || record.createdAt || Date.now());
                if (!grouped[studentKey]) grouped[studentKey] = [];
                grouped[studentKey].push({
                  approvalId: key,
                  amount,
                  timestamp,
                  method: record.method || record.paymentMethod || record.modulePayload?.payment?.method || '',
                  note: record.note || record.modulePayload?.payment?.note || '',
                  referenceCode: record.referenceCode || record.paymentReferenceCode || record.modulePayload?.payment?.referenceCode || '',
                  academicYear: normalizedTargetYear,
                  approvedAt: timestamp,
                });
              });
            });
          });
          return grouped;
        } catch (err) {
          console.warn('SomapFinance: approvals history read failed', err?.message || err);
          return {};
        }
      })();
    }
    return approvalsCache[cacheKey];
  }

  async function ensureYearDataset(year){
    const y = normalizeYear(year);
    const cacheKey = activeSchoolCacheKey(y);
    if (!datasetCache[cacheKey]) {
      datasetCache[cacheKey] = (async () => {
        const database = getDb();
        if (!database) throw new Error('SomapFinance: Firebase database not initialised.');
        const isSocratesSchool =
          String(global.SOMAP?.getSchool?.()?.id || global.currentSchoolId || '')
            .trim()
            .toLowerCase() === 'socrates-school';

        // Start the large approvals-history read now, in parallel with the dataset reads.
        const approvalsPromise = loadApprovedFinanceApprovals(y);
        const [
          baseSnap,
          anchorEnrollSnap,
          enrollmentSnap,
          classFeesSnap,
          overridesSnap,
          studentFeesSnap,
          plansSnap,
          ledgerSnap,
          carrySnap,
          studentPlansSnap,
          financePlansSnap,
          deadlineExtensionsSnap
        ] = await Promise.all([
          database.ref(pref('students')).once('value'),
          database.ref(pref(`enrollments/${SOMAP_DEFAULT_YEAR}`)).once('value'),
          database.ref(pref(`enrollments/${y}`)).once('value'),
          database.ref(pref(`feesStructure/${y}`)).once('value'),
          database.ref(pref(`studentOverrides/${y}`)).once('value'),
          database.ref(pref(`studentFees/${y}`)).once('value'),
          database.ref(pref(`installmentPlans/${y}`)).once('value'),
          database.ref(pref(`financeLedgers/${y}`)).once('value'),
          database.ref(pref(`financeCarryForward/${y}`)).once('value'),
          database.ref(pref(`finance/${y}/studentPlans`)).once('value'),
          database.ref(pref(`finance/${y}/plans`)).once('value'),
          database.ref(pref(`financeDeadlineExtensions/${y}`)).once('value'),
        ]);
        let baseStudents = baseSnap.val() || {};
        let anchorEnrollments = anchorEnrollSnap.val() || {};
        let yearEnrollments = enrollmentSnap.val() || {};
        if (isSocratesSchool) {
          try {
            const [legacyBaseSnap, legacyAnchorSnap, legacyYearSnap] = await Promise.all([
              database.ref('students').once('value'),
              database.ref(`enrollments/${SOMAP_DEFAULT_YEAR}`).once('value'),
              database.ref(`enrollments/${y}`).once('value'),
            ]);
            baseStudents = { ...(legacyBaseSnap.val() || {}), ...(baseStudents || {}) };
            anchorEnrollments = { ...(legacyAnchorSnap.val() || {}), ...(anchorEnrollments || {}) };
            yearEnrollments = { ...(legacyYearSnap.val() || {}), ...(yearEnrollments || {}) };
          } catch (legacyReadErr) {
            console.warn('SomapFinance: legacy students/enrollments read failed', legacyReadErr?.message || legacyReadErr);
          }
        }
        let ledgerData = ledgerSnap.val() || {};
        try {
          const legacyLedgerSnap = await database.ref(pref('financeLedgers')).once('value');
          const legacyLedgerData = legacyLedgerSnap.val() || {};
          if (isSocratesSchool) {
            ledgerData = { ...(legacyLedgerData || {}), ...(ledgerData || {}) };
          }
        } catch (legacyErr) {
          console.warn('SomapFinance: legacy financeLedgers read failed', legacyErr?.message || legacyErr);
        }
        let studentFeesData = studentFeesSnap.val() || {};
        try {
          const legacyStudentFeesSnap = await database.ref(pref(`finance/${y}/studentFees`)).once('value');
          const legacyStudentFeesData = legacyStudentFeesSnap.val() || {};
          if (isSocratesSchool) {
            studentFeesData = { ...(legacyStudentFeesData || {}), ...(studentFeesData || {}) };
          }
        } catch (studentFeesErr) {
          console.warn('SomapFinance: student fee override read failed', studentFeesErr?.message || studentFeesErr);
        }
        const dataset = {
          year: y,
          baseStudents,
          anchorEnrollments,
          yearEnrollments,
          classFees: classFeesSnap.val() || {},
          overrides: overridesSnap.val() || {},
          plans: plansSnap.val() || {},
          ledgers: ledgerData,
          carryForward: carrySnap.val() || {},
          studentFees: studentFeesData,
        };
        const studentPlansRaw = studentPlansSnap.val() || {};
        const financePlansRaw = financePlansSnap.val() || {};
        const mergedOverrides = { ...(dataset.overrides || {}) };
        Object.keys(studentPlansRaw || {}).forEach((sid) => {
          const sp = studentPlansRaw[sid];
          if (sp && (sp.planId || sp.id)) {
            mergedOverrides[sid] = { ...(mergedOverrides[sid] || {}), planId: sp.planId || sp.id };
          }
        });
        const mergedPlans = { ...(dataset.plans || {}), ...(financePlansRaw || {}) };
        const approvalsByStudent = await approvalsPromise;
        const built = buildFinanceStudents(
          dataset.baseStudents,
          dataset.anchorEnrollments,
          dataset.yearEnrollments,
          dataset.classFees,
          mergedOverrides,
          mergedPlans,
          dataset.ledgers,
          dataset.carryForward,
          dataset.studentFees,
          approvalsByStudent,
          y
        );
        dataset.students = decorateStudentsWithDeadlineExtensions(built || {}, deadlineExtensionsSnap.val() || {});
        // Raw builder inputs, kept so read-only audits can rebuild the roster with what-if inputs.
        dataset.mergedOverrides = mergedOverrides;
        dataset.mergedPlans = mergedPlans;
        dataset.approvalsByStudent = approvalsByStudent;
        return dataset;
      })();
      datasetCache[cacheKey].catch(() => { delete datasetCache[cacheKey]; });
    }
    return datasetCache[cacheKey];
  }

  async function ensureYearSummary(year){
    const y = normalizeYear(year);
    const cacheKey = activeSchoolCacheKey(y);
    if (!summaryCache[cacheKey]) {
      summaryCache[cacheKey] = (async () => {
        const dataset = await ensureYearDataset(y);
        const entries = {};
        let totalDue = 0;
        let totalPaid = 0;
        Object.entries(dataset.students || {}).forEach(([id, student]) => {
          let fin = computeStudentFinancials(student, y);
          if (!student.hasYearData || student.isGraduated) {
            const effectiveFee = student.isGraduated ? 0 : Number(student.feePerYear) || 0;
            fin = {
              feePerYear: effectiveFee,
              previousDebt: 0,
              paidAmount: 0,
              balance: student.isGraduated ? 0 : effectiveFee,
              periodDebtLabel: '-',
              periodDebtValue: 0,
              credit: 0,
              scheduleItems: []
            };
          }
          const due = Number(fin.feePerYear) || 0;
          const paid = Number(fin.paidAmount) || 0;
          if (!student.isGraduated) {
            totalDue += due;
            totalPaid += paid;
          }
          entries[id] = {
            student,
            finance: fin,
            due,
            paid,
            outstanding: Math.max(0, due - paid)
          };
        });
        return { year: y, entries, totalDue, totalPaid, dataset };
      })();
      summaryCache[cacheKey].catch(() => { delete summaryCache[cacheKey]; });
    }
    return summaryCache[cacheKey];
  }

  async function loadStudentFinance(year, studentId){
    const y = normalizeYear(year);
    const [dataset, summary] = await Promise.all([
      ensureYearDataset(y),
      ensureYearSummary(y)
    ]);
    const base = dataset.baseStudents?.[studentId] || {};
    const summaryEntry = summary.entries?.[studentId];
    const studentRecord = summaryEntry?.student || dataset.students?.[studentId];
    const finance = summaryEntry?.finance || {
      feePerYear: 0,
      paidAmount: 0,
      balance: 0,
      periodDebtLabel: '-',
      periodDebtValue: 0,
      credit: 0,
      scheduleItems: []
    };
    const admissionNo = studentRecord?.admissionNumber || base.admissionNumber || studentId;
    const nameParts = [
      studentRecord?.firstName || base.firstName,
      studentRecord?.middleName || base.middleName,
      studentRecord?.lastName || base.lastName
    ].filter(Boolean);
    const fullName = nameParts.join(' ').trim() || admissionNo;
    const due = Number(finance.feePerYear) || 0;
    const paid = Number(finance.paidAmount) || 0;
    const outstanding = Number(finance.balance) || Math.max(0, due - paid);

    return {
      year: y,
      studentId,
      admissionNumber: admissionNo,
      fullName,
      classLevel: studentRecord?.classLevel || '',
      classLevelRaw: studentRecord?.classLevelRaw || '',
      paymentPlan: studentRecord?.paymentPlan || base.paymentPlan || '',
      due,
      paid,
      outstanding,
      hasYearData: Boolean(studentRecord?.hasYearData),
      isGraduated: Boolean(studentRecord?.isGraduated),
      scheduleItems: finance.scheduleItems || [],
      record: studentRecord || null
    };
  }

  async function loadStudentFinanceAtCutoff(year, studentId, cutoffDateISO){
    const base = await loadStudentFinance(year, studentId);
    const cutoffTs = Date.parse(String(cutoffDateISO || '').trim());
    if (!Number.isFinite(cutoffTs)) {
      return {
        ...base,
        expectedDueAtCutoff: Number(base.due || 0),
        paidAtCutoff: Number(base.paid || 0),
        outstandingAtCutoff: Number(base.outstanding || 0),
        creditAtCutoff: Math.max(0, Number(base.paid || 0) - Number(base.due || 0)),
        cutoffDateISO: ''
      };
    }

    const schedule = Array.isArray(base.scheduleItems) ? base.scheduleItems : [];
    const expectedDueAtCutoff = schedule
      .filter((item) => Number(item?.fromTS || 0) > 0 && Number(item.fromTS) <= cutoffTs)
      .reduce((sum, item) => sum + (Number(item?.amount || 0)), 0);

    const paidFromAlloc = schedule.reduce((sum, item) => {
      if (Number(item?.fromTS || 0) > cutoffTs) return sum;
      return sum + (Number(item?.paidAllocated || 0));
    }, 0);
    const paidAtCutoff = Math.max(0, Math.min(Number(base.paid || 0), paidFromAlloc > 0 ? paidFromAlloc : Number(base.paid || 0)));
    const outstandingAtCutoff = Math.max(0, expectedDueAtCutoff - paidAtCutoff);
    const creditAtCutoff = Math.max(0, paidAtCutoff - expectedDueAtCutoff);

    return {
      ...base,
      expectedDueAtCutoff: Number(expectedDueAtCutoff.toFixed(2)),
      paidAtCutoff: Number(paidAtCutoff.toFixed(2)),
      outstandingAtCutoff: Number(outstandingAtCutoff.toFixed(2)),
      creditAtCutoff: Number(creditAtCutoff.toFixed(2)),
      cutoffDateISO: String(cutoffDateISO || '').trim()
    };
  }

  async function loadSchoolTotals(year){
    const summary = await ensureYearSummary(year);
    const due = Number(summary.totalDue || 0);
    const collected = Number(summary.totalPaid || 0);
    const outstanding = due - collected;
    return {
      year: summary.year,
      due: Number(due.toFixed(2)),
      collected: Number(collected.toFixed(2)),
      outstanding: Number(outstanding.toFixed(2))
    };
  }

  async function loadExpensesTotal(year){
    const y = normalizeYear(year);
    if (!expensesCache[y]) {
      expensesCache[y] = (async () => {
        const database = getDb();
        if (!database) throw new Error('SomapFinance: Firebase database not initialised.');
        let snap = await database.ref(pref(`expenses/${y}`)).once('value');
        let raw = snap.val();
        if (!raw || (typeof raw === 'object' && !Object.keys(raw).length)) {
          snap = await database.ref(pref('expenses')).once('value');
          raw = snap.val();
        }
        const total = Object.values(raw || {}).reduce((sum, row) => sum + (Number(row?.amount) || 0), 0);
        return Number(total.toFixed(2));
      })();
    }
    return expensesCache[y];
  }

  async function listRecentPayments(year, limit = 10){
    const dataset = await ensureYearDataset(year);
    const entries = [];
    Object.entries(dataset.students || {}).forEach(([id, student]) => {
      Object.values(student.payments || {}).forEach((p) => {
        const amount = Number(p?.amount) || 0;
        if (!amount) return;
        entries.push({
          studentId: id,
          fullName: `${student.firstName || ''} ${student.middleName || ''} ${student.lastName || ''}`.replace(/\s+/g, ' ').trim() || student.admissionNumber || id,
          amount,
          method: p?.method || p?.mode || '',
          timestamp: Number(p?.timestamp || p?.datePaid || 0) || 0,
          note: p?.note || ''
        });
      });
    });
    entries.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    if (limit > 0) return entries.slice(0, limit);
    return entries;
  }

  function findStudentRecord(dataset, identifier){
    const key = String(identifier || '').trim();
    if (!key) return null;
    const students = dataset?.students || {};
    if (students[key]) return students[key];
    const matchKey = Object.keys(students).find((id) => {
      if (id === key) return true;
      const entry = students[id] || {};
      const adm = String(entry.admissionNumber || entry.admissionNo || '').trim();
      if (adm && adm === key) return true;
      const alt = String(entry.studentId || '').trim();
      if (alt && alt === key) return true;
      return false;
    });
    return matchKey ? students[matchKey] : null;
  }

  async function getBalanceForYearAdmission(year, identifier){
    const y = normalizeYear(year);
    const dataset = await ensureYearDataset(y);
    const student = findStudentRecord(dataset, identifier);
    if (!student) return 0;
    const fin = computeStudentFinancials(student, y);
    return Math.max(0, Number(fin.balance) || 0);
  }

  const parseWindow = (win) => {
    const [a, b] = String(win || '').split('-').map((s) => s.trim());
    const sa = Date.parse(a);
    const sb = Date.parse(b);
    return { start: Number.isNaN(sa) ? 0 : sa, end: Number.isNaN(sb) ? 0 : sb };
  };
  const extractIndex = (label) => {
    const m = String(label || '').match(/(\d+)/);
    return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
  };
  function installmentCompare(A, B){
    const aw = parseWindow(A?.window);
    const bw = parseWindow(B?.window);
    if (aw.start !== bw.start) return aw.start - bw.start;
    const ai = extractIndex(A?.label);
    const bi = extractIndex(B?.label);
    return ai - bi;
  }

  async function getYearStudents(year){
    const dataset = await ensureYearDataset(year);
    return dataset.students || {};
  }

  async function getFinanceRoster(year, options = {}){
    const summary = await ensureYearSummary(year);
    const dataset = summary.dataset || {};
    const y = normalizeYear(year);
    const targetYearNum = Number(y);
    const includeGraduated = Boolean(options.includeGraduated);
    const classFilter = String(options.className || options.classLevel || '').trim().toLowerCase();
    const rowMap = new Map();
    const pushRow = (id, studentRecord = {}, finance = {}, entry = {}) => {
      const student = studentRecord || {};
      const fullName = `${student.firstName || ''} ${student.middleName || ''} ${student.lastName || ''}`
        .replace(/\s+/g, ' ')
        .trim() || student.admissionNumber || id;
      rowMap.set(id, {
        id,
        studentId: id,
        admissionNumber: String(student.admissionNumber || student.admissionNo || id || '').trim(),
        fullName,
        classLevel: student.classLevel || student.className || '',
        className: student.classLevel || student.className || '',
        gender: String(student.gender || student.sex || student.meta?.gender || '').trim(),
        status: String(student.status || 'active').trim().toLowerCase() || 'active',
        fee: Math.max(0, Number(finance.feePerYear ?? entry?.due ?? student.feePerYear ?? 0) || 0),
        paid: Math.max(0, Number(finance.paidAmount ?? entry?.paid ?? 0) || 0),
        balance: Math.max(0, Number(finance.balance ?? entry?.outstanding ?? 0) || 0),
        paymentPlan: student.paymentPlan || '',
        carryForward: Math.max(0, Number(student.carryAmount || 0) || 0),
        parentContact: String(student.primaryParentContact || student.parentPhone || student.guardianPhone || student.contact || '').trim(),
        isGraduated: Boolean(student.isGraduated),
        rawStudent: student,
        finance,
      });
    };
    Object.entries(summary.entries || {}).forEach(([id, entry]) => {
      pushRow(id, entry?.student || {}, entry?.finance || {}, entry || {});
    });
    const toMsLocal = (value) => {
      if (value === null || value === undefined) return null;
      if (typeof value === 'number' && Number.isFinite(value)) return value > 1e9 && value < 1e12 ? value * 1000 : value;
      const text = String(value || '').trim();
      if (!text) return null;
      const parsed = /^\d{10,13}$/.test(text) ? Number(text) : Date.parse(text);
      if (!Number.isFinite(parsed)) return null;
      return parsed > 1e9 && parsed < 1e12 ? parsed * 1000 : parsed;
    };
    const studentYear = (student) => {
      const explicit = Number(student?.academicYear || student?.admissionYear || student?.admYear || student?.year);
      if (Number.isFinite(explicit)) return explicit;
      const ms = (
        toMsLocal(student?.timestamp) ??
        toMsLocal(student?.createdAt) ??
        toMsLocal(student?.registeredAt) ??
        toMsLocal(student?.dateRegistered) ??
        toMsLocal(student?.dateOfRegistration)
      );
      if (!ms) return null;
      const parsedYear = new Date(ms).getFullYear();
      return Number.isFinite(parsedYear) ? parsedYear : null;
    };
    const isActiveDirectStudent = (student) => {
      if (!student || typeof student !== 'object') return false;
      const status = String(student.status || '').trim().toLowerCase();
      if (student.deleted === true || student.isDeleted === true || student.archived === true || student.isArchived === true || student.removed === true || student.isRemoved === true || student.active === false) return false;
      if (['deleted', 'archived', 'removed', 'shifted', 'graduated'].includes(status)) return false;
      const admission = String(student.admissionNumber || student.admissionNo || '').trim();
      const first = String(student.firstName || '').trim();
      const last = String(student.lastName || '').trim();
      if (!admission || L(admission) === 'n/a' || L(admission) === 'na') return false;
      if (!first || L(first) === 'n/a' || L(first) === 'na') return false;
      if (!last || L(last) === 'n/a' || L(last) === 'na') return false;
      const regYear = studentYear(student);
      return !Number.isFinite(targetYearNum) || !regYear || regYear <= targetYearNum;
    };
    const rosterAnchorLookup = makeEnrollmentLookup(dataset.anchorEnrollments);
    const rosterYearLookup = makeEnrollmentLookup(dataset.yearEnrollments);
    Object.entries(dataset.baseStudents || {}).forEach(([id, student]) => {
      if (rowMap.has(id) || !isActiveDirectStudent(student)) return;
      const enrollment = dataset.yearEnrollments?.[id] || {};
      const anchor = dataset.anchorEnrollments?.[id] || {};
      const regYear = studentYear(student);
      const baseClass = enrollment.className || enrollment.classLevel || student.classLevel || student.className || anchor.className || anchor.classLevel || '';
      let classLevel = enrollment.className || enrollment.classLevel || (
        Number.isFinite(regYear) && Number.isFinite(targetYearNum)
          ? shiftClassFn(normalizeClassLabel(baseClass), targetYearNum - regYear)
          : normalizeClassLabel(baseClass || 'N/A')
      );
      if (targetYearNum >= CLASS_RULE_FROM_YEAR) {
        const admKey = String(student.admissionNumber || student.admissionNo || '').trim();
        const resolved = resolveYearClass(student, rosterAnchorLookup(id, admKey), rosterYearLookup(id, admKey), targetYearNum);
        if (resolved) classLevel = normalizeClassLabel(resolved);
      }
      pushRow(id, {
        ...student,
        classLevel,
        className: classLevel,
        financeYear: y,
        academicYear: student.academicYear || y,
        hasYearData: false
      }, {
        feePerYear: Number(student.feePerYear || 0),
        paidAmount: 0,
        balance: Number(student.feePerYear || 0)
      }, {
        due: Number(student.feePerYear || 0),
        paid: 0,
        outstanding: Number(student.feePerYear || 0)
      });
    });
    const rows = Array.from(rowMap.values());
    return rows.filter((row) => {
      if (!includeGraduated && row.isGraduated) return false;
      if (classFilter && String(row.classLevel || '').trim().toLowerCase() !== classFilter) return false;
      return true;
    });
  }

  async function getYearFinanceEntries(year){
    const summary = await ensureYearSummary(year);
    return summary.entries || {};
  }

  function clearCaches(){
    Object.keys(datasetCache).forEach((k) => delete datasetCache[k]);
    Object.keys(summaryCache).forEach((k) => delete summaryCache[k]);
    Object.keys(expensesCache).forEach((k) => delete expensesCache[k]);
    Object.keys(approvalsCache).forEach((k) => delete approvalsCache[k]);
  }

  global.SomapFinanceComplianceMath = { buildFinanceStudentsForCompliance: buildFinanceStudents, computeStudentFinancials };
  // Shared by pages that keep their own schedule builders (finance, payment, workers attendance).
  global.SomapYearEndFeeRule = applyYearEndFeeRule;
  global.SomapYearClass = { resolveYearClass, makeEnrollmentLookup, fromYear: CLASS_RULE_FROM_YEAR };
  // Finance already owns its roster/loading flow. Loading the pure adapter must not
  // activate optional shared-roster fallbacks on that page.
  if (global.document?.currentScript?.hasAttribute('data-compliance-only')) return;
  const api = {
    // Pure adapter for scoped compliance inputs; performs no database reads.
    buildFinanceStudentsForCompliance: buildFinanceStudents,
    loadStudentFinance,
    loadStudentFinanceAtCutoff,
    loadSchoolTotals,
    loadExpensesTotal,
    listRecentPayments,
    installmentCompare,
    getYearStudents,
    getFinanceRoster,
    getYearFinanceEntries,
    getYearDataset: ensureYearDataset,
    getBalanceForYearAdmission,
    computeStudentFinancials,
    applyYearEndFeeRule,
    _clearFinanceCaches: clearCaches
  };

  global.SomapFinance = Object.assign(global.SomapFinance || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);
