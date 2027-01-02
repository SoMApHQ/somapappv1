// MADE BY tools/finance_engine.mjs FROM finance.html. DO NOT EDIT: change finance.html, then run the tool again.
// finance.html's own functions, word for word. The Worker uses them so that a parent sees exactly finance.html's figures.
/* eslint-disable */
import '../../js/finance_dedupe.js';
import '../../shared/finance_math.js'; // only its small shared rules (year-end rule, class rule, plan rule), as finance.html uses them
const window = globalThis;
const SOMAP_DEFAULT_YEAR = 2025;
let financeYear = 0; let activeYear = 0; let currentSchool = null;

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
  year = activeYear
) {
    const targetYear = String(year || activeYear || SOMAP_DEFAULT_YEAR);
    const targetYearNum = Number(targetYear);
    const BASE_YEAR = Number(SOMAP_DEFAULT_YEAR);

    // Class for the year follows academic.html / scoresheet (shared/finance_math.js resolver).
    const yearClassRule = window.SomapYearClass;
    const useYearClassRule = Boolean(yearClassRule) && targetYearNum >= yearClassRule.fromYear;
    const anchorLookup = useYearClassRule ? yearClassRule.makeEnrollmentLookup(anchorEnrollments) : null;
    const yearLookup = useYearClassRule ? yearClassRule.makeEnrollmentLookup(enrollments) : null;
    const yearClassFor = (id, base, fallback) => {
      if (!useYearClassRule) return fallback;
      const adm = String(base?.admissionNumber || base?.admissionNo || '').trim();
      const resolved = yearClassRule.resolveYearClass(base, anchorLookup(id, adm), yearLookup(id, adm), targetYearNum);
      return resolved ? canonClass(resolved) : fallback;
    };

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
    const isCurrentSocrates = normalizeSchoolId(currentSchool?.id || '') === 'socrates-school';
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
      if (sid && normalizeSchoolId(sid) !== normalizeSchoolId(currentSchool?.id || '')) return true;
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
      if (!admission || norm(admission) === 'n/a' || norm(admission) === 'na') return false;
      if (!first || norm(first) === 'n/a' || norm(first) === 'na') return false;
      if (!last || norm(last) === 'n/a' || norm(last) === 'na') return false;
      return true;
    };
    const belongsToSelectedYear = (stu, selectedYear) => {
      const regYear = getRegistrationYear(stu);
      if (!Number.isFinite(selectedYear)) return false;
      if (!regYear) return true;
      return regYear >= BASE_YEAR && regYear <= selectedYear;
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

      const coerceFee = (value) => {
        if (value == null) return null;
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string') {
          const cleaned = value.replace(/[^\d.-]/g, '');
          if (!cleaned) return null;
          const parsed = Number(cleaned);
          return Number.isFinite(parsed) ? parsed : null;
        }
        if (typeof value === 'object') {
          const maybe = value.feePerYear ?? value.baseFee ?? value.amount ?? value.total ?? value.value;
          return coerceFee(maybe);
        }
        return null;
      };
      const explicitStudentFee = coerceFee(studentFeeOverride);

      const baseHasYearPayments = hasPaymentsForYear(base.payments, targetYearNum);

      let baseClass = '';
      if (hasTargetEnroll) {
        baseClass = enrollment.className || enrollment.classLevel || enrollment.class || '';
      } else {
        baseClass = base.classLevel || base.class || anchor.className || anchor.classLevel || anchor.class || '';
      }
      baseClass = canonClass(baseClass);

      let delta = 0;
      if (!hasTargetEnroll) {
        if (Number.isFinite(registrationYear) && Number.isFinite(targetYearNum)) {
          delta = targetYearNum - registrationYear;
        }
      }
      const classLevel = yearClassFor(id, base, shiftClass(baseClass, delta));
      const classDefaults = getClassConfigByCanon(classFees, classLevel) || getClassConfigByCanon(classFees, baseClass) || {};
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

      const dedupedPayments = window.SOMAP_FINANCE?.dedupePaymentMap
        ? window.SOMAP_FINANCE.dedupePaymentMap(paymentsSource, targetYear, admissionNumber || id)
        : paymentsSource;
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
      record._feeSource = explicitStudentFee != null ? 'student-fee-override'
        : (override.feePerYear != null ? 'plan-override'
          : (classDefaults.feePerYear != null ? 'class-default' : 'student-record'));
      map[id] = record;
    });

    Object.entries(baseStudents || {}).forEach(([id, base]) => {
      if (map[id] || !isCompleteStudent(base) || !belongsToSelectedYear(base, targetYearNum)) return;
      const anchor = anchorEnrollments[id] || {};
      const enrollment = enrollments[id] || {};
      const hasTargetEnroll = isNonEmptyObj(enrollment);
      const registrationYear = getRegistrationYear(base);
      let baseClass = enrollment.className || enrollment.classLevel || base.classLevel || base.class || anchor.className || anchor.classLevel || '';
      baseClass = canonClass(baseClass);
      let delta = 0;
      if (!hasTargetEnroll && Number.isFinite(registrationYear) && Number.isFinite(targetYearNum)) {
        delta = targetYearNum - registrationYear;
      }
      const classLevel = yearClassFor(id, base, hasTargetEnroll
        ? canonClass(enrollment.className || enrollment.classLevel || baseClass)
        : shiftClass(baseClass, delta));
      const classDefaults = getClassConfigByCanon(classFees, classLevel) || getClassConfigByCanon(classFees, baseClass) || {};
      const baseFee = Math.max(0, Math.round(
        Number(
          base.feePerYear ??
          base.feeDue ??
          base.requiredFee ??
          classDefaults.feePerYear ??
          0
        ) || 0
      ));
      const parentContact =
        enrollment.parentPhone ||
        enrollment.guardianPhone ||
        base.primaryParentContact ||
        base.parentPhone ||
        base.guardianPhone ||
        base.contact ||
        '';
      map[id] = {
        ...base,
        classLevel,
        classLevelRaw: baseClass || '',
        paymentPlan: base.paymentPlan || classDefaults.defaultPlan || 'Class default',
        feePerYear: baseFee,
        baseFee,
        carryAmount: 0,
        payments: {},
        financeYear: targetYear,
        academicYear: base.academicYear || targetYear,
        primaryParentContact: parentContact || base.primaryParentContact,
        admissionNumber: base.admissionNumber || base.admissionNo || id,
        hasYearData: false,
        isGraduated: classLevel === 'GRADUATED',
        previousDebt: 0,
        _classDefaults: classDefaults,
      };
    });

    return map;
  }

function normalizePayments(source, targetYear) {
    if (!source) return {};
    let bucket = source;
    if (source && typeof source === 'object' && !Array.isArray(source) && source.payments) {
      bucket = source.payments;
    }
    if (!bucket || typeof bucket !== 'object') return {};
    const normalized = {};
    const desiredYear = Number(targetYear);
    Object.entries(bucket).forEach(([key, raw]) => {
      if (raw == null) return;
      if (typeof raw === 'number' || typeof raw === 'string') {
        const amount = parseMoney(raw);
        if (!(amount > 0)) return;
        normalized[key] = {
          amount,
          timestamp: Date.now(),
          academicYear: Number.isFinite(desiredYear) ? desiredYear : undefined,
        };
        return;
      }
      const amount = parseMoney(raw.amount ?? raw.value ?? raw.paid ?? raw.payment ?? raw.total ?? 0);
      if (!(amount > 0)) return;
      const timestamp = Number(
        raw.timestamp ?? raw.datePaid ?? raw.createdAt ?? raw.updatedAt ?? raw.recordedAt ?? raw.time ?? Date.now()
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

function computeStudentFinancials(student) {
    const feePerYear = Math.max(0, Number(student.feePerYear) || 0);
    const previousDebt = 0;
    const schedule = buildSchedule(student);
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
    const prevYearNum = Number.isFinite(Number(financeYear)) ? Number(financeYear) - 1 : new Date().getFullYear() - 1;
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
    // Always use alloc.debtTillNow for overdue debt: it correctly sums expected-to-date minus
    // allocated payments per period. overdueBaseOutstanding used a flawed formula that
    // could show wrong amounts (e.g. 30,400 instead of 58,000) and risk wrong send-home decisions.
    // When there are overdue periods with remaining balance, debt = alloc.debtTillNow (never overdueBaseOutstanding).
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

function buildSchedule(student) {
    const schedule = buildScheduleCore(student);
    const rule = window.SomapYearEndFeeRule;
    return typeof rule === 'function' ? rule(schedule, student, todayYMD().y) : schedule;
  }

function buildScheduleCore(student) {
    if (!student || student.isGraduated) {
      return { items: [], periodLabelNow: '-', expectedToDate: 0 };
    }
    const { y } = todayYMD();
    const academicYear = Number.isFinite(y) ? y : Number(financeYear);

    // 1) Student-level custom schedule wins
    if (Array.isArray(student._customSchedule) && student._customSchedule.length) {
      const sc = student._customSchedule
        .filter(it => it && it.label && it.from && it.to)
        .map((it, idx) => ({
          key: `custom${idx+1}`,
          label: String(it.label || 'Item'),
          fromTS: parseScheduleTS(it.from, false, academicYear),
          toTS: parseScheduleTS(it.to, true, academicYear),
          amount: Math.max(0, Math.round(Number(it.amount) || 0)),
          carryComponent: Math.max(0, Number(it.carryComponent || 0)),
          paidAllocated: 0,
          status: 'Pending'
        }));
      let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
      const now = Date.now();
      sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
      if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
      return { items: sc, periodLabelNow: periodLabel, expectedToDate };
    }

    const classDefaultPlanId = String(student?._classDefaults?.defaultPlanId || student?._classDefaults?.defaultPlan || '').trim();
    const overridePlanId = String(student?.override?.planId || '').trim();
    const hasExplicitPlanOverride = Boolean(overridePlanId) && (!classDefaultPlanId || overridePlanId !== classDefaultPlanId);
    const hasPlanSchedule = Array.isArray(student._planSchedule) && student._planSchedule.length > 0;
    const planName = String(student.paymentPlan || '').toLowerCase();
    const isDifferentPlanType = planName.includes('monthly') || planName.includes('mwezi') || planName.includes('full year');

    // 2) Class default edited installments (paymentedits) if present.
    // Use class installments for ALL students in the class unless: custom schedule, or plan override to Monthly/Full Year.
    // "4 INSTALLMENT" vs "Dirisha la Malipo (4)" are same-type plans; class installments are the source of truth.
    // From 2027 the child's own plan wins over class instalments (shared/finance_math.js SomapPlanOverrideRule).
    const planOverrideWins = Boolean(window.SomapPlanOverrideRule && window.SomapPlanOverrideRule.wins(financeYear, hasExplicitPlanOverride, hasPlanSchedule));
    if (student._classInstallments && typeof student._classInstallments === 'object' &&
        (!hasExplicitPlanOverride || !isDifferentPlanType) && !planOverrideWins) {
      const rawRows = Array.isArray(student._classInstallments)
        ? student._classInstallments
        : Object.values(student._classInstallments || {});
      const rows = rawRows.filter((row) => row && row.active !== false);
      if (rows.length) {
        // Sort by computed academic timestamp so December (academicYear-1) correctly
        // precedes January/March/etc. of academicYear. Raw month-number sort would
        // put December (12) last, breaking payment allocation order.
        const sorted = rows.slice().sort((a, b) => {
          const aw = Array.isArray(a?.window?.from) ? a.window.from : (a?.window?.from && typeof a.window.from === 'object' ? [Number(a.window.from[0] ?? a.window.from['0']), Number(a.window.from[1] ?? a.window.from['1'])] : []);
          const bw = Array.isArray(b?.window?.from) ? b.window.from : (b?.window?.from && typeof b.window.from === 'object' ? [Number(b.window.from[0] ?? b.window.from['0']), Number(b.window.from[1] ?? b.window.from['1'])] : []);
          const aTs = aw.length >= 2 ? parseScheduleTS(aw, false, academicYear) : 0;
          const bTs = bw.length >= 2 ? parseScheduleTS(bw, false, academicYear) : 0;
          return aTs - bTs;
        });

        const planName = String(student.paymentPlan || '').toLowerCase();
        const isMonthlyPlan = planName.includes('monthly') || planName.includes('mwezi') ||
          sorted.some(r => String(r?.label || '').includes('Monthly:'));
        const sc = sorted.map((row, idx) => {
          const fromPair = Array.isArray(row?.window?.from) ? row.window.from : null;
          const toPair = Array.isArray(row?.window?.to) ? row.window.to : null;
          const fallback = getConfig(student).windows?.[idx] || { from: [1, 1], to: [1, 10] };
          const fromTS = parseScheduleTS(fromPair || fallback.from, false, academicYear);
          let toTS = parseScheduleTS(toPair || fallback.to, true, academicYear);
          if (isMonthlyPlan && toTS > 0 && new Date(toTS).getDate() !== 10) {
            const d = new Date(toTS);
            toTS = dateFromYMD(d.getFullYear(), d.getMonth() + 1, 10, true);
          }
          return {
            key: row.id || `classinst${idx + 1}`,
            label: row.label || `Inst ${idx + 1}`,
            fromTS,
            toTS,
            amount: Math.max(0, Math.round(Number(row.amount) || 0)),
            carryComponent: 0,
            paidAllocated: 0,
            status: 'Pending'
          };
        });

        const carryAmount = Math.max(0, Number(student.carryAmount || 0));
        if (carryAmount > 0 && sc.length) {
          sc[0].amount += carryAmount;
          sc[0].carryComponent = Math.max(0, Number(sc[0].carryComponent || 0)) + carryAmount;
        }

        // If class installments were saved as explicit amounts for the class default fee,
        // but this student has a fee override, scale installments to the student's base fee.
        // This prevents impossible debts (e.g. debt 228,000 while yearly fee is 84,000).
        const studentBaseFee = Math.max(0, Math.round(Number(student.baseFee ?? (student.feePerYear - carryAmount)) || 0));
        const plannedTotal = sc.reduce((sum, row) => sum + Math.max(0, Number(row.amount || 0)), 0);
        const plannedBase = Math.max(0, plannedTotal - carryAmount);
        if (studentBaseFee > 0 && plannedBase > 0) {
          const tolerance = Math.max(100, Math.round(studentBaseFee * 0.01));
          if (Math.abs(plannedBase - studentBaseFee) > tolerance) {
            const ratio = studentBaseFee / plannedBase;
            sc.forEach((row) => {
              const carryPart = Math.max(0, Number(row.carryComponent || 0));
              const basePart = Math.max(0, Number(row.amount || 0) - carryPart);
              row.amount = Math.max(0, Math.floor(basePart * ratio) + carryPart);
            });
            // Fix rounding remainder on last row
            const afterTotal = sc.reduce((sum, row) => sum + Math.max(0, Number(row.amount || 0)), 0);
            const targetTotal = studentBaseFee + carryAmount;
            const diff = targetTotal - afterTotal;
            if (sc.length) sc[sc.length - 1].amount = Math.max(0, Number(sc[sc.length - 1].amount || 0) + diff);
          }
        }

        let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
        const now = Date.now();
        sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
        if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
        return { items: sc, periodLabelNow: periodLabel, expectedToDate };
      }
    }

    // 3) Year plan schedule (from installmentPlans/{y})
    if (hasPlanSchedule) {
      const baseFee = Math.max(0, Math.round(Number(student.baseFee ?? (student.feePerYear - (student.carryAmount || 0))) || 0));
      const carryAmount = Math.max(0, Number(student.carryAmount || 0));

      // IMPORTANT:
      // - Newer plans (especially Monthly plans from paymentedits.html) store explicit `amount` per row.
      // - Older plans store only `weight` and we must apportion by weight.
      // Finance.html MUST mirror payment.html logic, otherwise you get wrong "debt till now"
      // (e.g. 30,400 instead of 58,000) and can send kids home wrongly.
      const rawExplicit = student._planSchedule.map(s => Math.max(0, Number(s?.amount) || 0));
      const explicitSum = rawExplicit.reduce((a, b) => a + b, 0);
      const hasExplicitAmounts = rawExplicit.some(a => a > 0) && explicitSum > 0;
      const planName = String(student.paymentPlan || '').toLowerCase();
      const isMonthlyPlan = planName.includes('monthly') || planName.includes('monthyl') || planName.includes('mwezi') ||
        student._planSchedule.some(s => String(s.label || '').includes('Monthly:'));

      let amounts = [];
      if (hasExplicitAmounts) {
        // Monthly plans are exact saved rules; installment plans may be scaled to the student's fee.
        amounts = rawExplicit.slice();
        if (!isMonthlyPlan && baseFee > 0) {
          const tolerance = Math.max(100, Math.round(baseFee * 0.01));
          if (Math.abs(explicitSum - baseFee) > tolerance) {
            const ratio = baseFee / explicitSum;
            amounts = amounts.map(a => Math.floor(a * ratio));
            let rem = baseFee - amounts.reduce((a, b) => a + b, 0);
            for (let i = 0; i < amounts.length && rem > 0; i++) {
              amounts[i] += 1;
              rem -= 1;
            }
          }
        }
      } else {
        // Weight-based plan: apportion the student's baseFee using the row weights (fallback).
        let weights = student._planSchedule.map(s => Math.max(0, Number(s?.weight) || 0));
        if (!weights.some(w => w > 0)) weights = weights.map(() => 1);
        amounts = apportion(baseFee, weights);
      }

      // Add carry forward on top of the first period
      if (carryAmount > 0) {
        if (amounts.length) amounts[0] += carryAmount;
        else amounts = [carryAmount];
      }

      const sc = student._planSchedule.map((s, i) => {
        const dateOptions = { calendarYear: isMonthlyPlan };
        let toTS = parseScheduleTS(s.to, true, academicYear, dateOptions);
        if (isMonthlyPlan && toTS > 0) {
          const d = new Date(toTS);
          const day = d.getDate();
          if (day !== 10) {
            toTS = dateFromYMD(d.getFullYear(), d.getMonth() + 1, 10, true);
          }
        }
        return {
          key: (s && (s.id || s.key)) ? (s.id || s.key) : `inst${i + 1}`,
          label: s.label || `Inst ${i + 1}`,
          fromTS: parseScheduleTS(s.from, false, academicYear, dateOptions),
          toTS,
          amount: Math.max(0, Number(amounts[i] || 0)),
          carryComponent: 0,
          paidAllocated: 0,
          status: 'Pending'
        };
      });

      if (carryAmount > 0 && sc.length) {
        sc[0].carryComponent = Math.max(0, Number(sc[0].carryComponent || 0)) + carryAmount;
      }

      let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
      const now = Date.now();
      sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
      if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
      return { items: sc, periodLabelNow: periodLabel, expectedToDate };
    }

    // 4) Fallback to existing static configs by class/plan
    const config = getConfig(student);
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
      const fromTS = dateFromYMD(fromY, fromM, fromD, false);
      const toTS = dateFromYMD(toY, toM, toD, true);
      sc.push({ key: `inst${i + 1}`, label, fromTS, toTS, amount: amounts[i] || 0, carryComponent: 0, paidAllocated:0, status:'Pending' });
    });
    if (carryAmount > 0 && sc.length) {
      sc[0].carryComponent = Math.max(0, Number(sc[0].carryComponent || 0)) + carryAmount;
    }
    let lastDueIndex = -1, periodLabel = '-', expectedToDate = 0;
    const now = Date.now();
    sc.forEach((it, idx) => { if (it.toTS < now) { lastDueIndex = idx; expectedToDate += it.amount; } });
    if (lastDueIndex >= 0) periodLabel = sc[lastDueIndex].label;
    return { items: sc, periodLabelNow: periodLabel, expectedToDate };
  }

function allocatePayments(student, schedule) {
    const payList = [];
    if (student.payments) {
      Object.values(student.payments).forEach(p => {
        payList.push({ amount: clamp(p.amount), ts: Number(p.timestamp) || 0 });
      });
    }
    payList.sort((a, b) => a.ts - b.ts);
    let pot = payList.reduce((s, p) => s + p.amount, 0);
    const totalPaid = pot;
    let prevDebt = clamp(student.previousDebt || 0);
    let toPrev = Math.min(prevDebt, pot); prevDebt -= toPrev; pot -= toPrev;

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
    const expectedToDate = schedule.items.filter(it => it.toTS < now).reduce((s, it) => s + it.amount, 0);
    const paidConsumed = totalPaid - credit;
    const debtTillNow = Math.max(0, expectedToDate - paidConsumed);
    return { scheduleItems: schedule.items, prevDebtAfter: prevDebt, credit, totalPaid, debtTillNow };
  }

function getConfig(student) {
    // 2027+ fee decisions (exam classes 4/6/7, "4-instalments"): one shared rule in shared/finance_math.js.
    const ruled = window.SomapFeeRules && window.SomapFeeRules.configFor(student, financeYear);
    if (ruled) return ruled;
    const plan = (student.paymentPlan || '').toLowerCase();
    const c = (student.classLevel || '').toLowerCase();
    const isFourInst = plan.includes('(4)') || /\b4\s*inst/.test(plan) || /mku\.?\s*4/.test(plan);
    const isSixInst = plan.includes('(6)') || /\b6\s*inst/.test(plan) || /dirisha la malipo\s*\(6\)/.test(plan);
    if (plan.includes('monthly') || plan.includes('mwezi')) return installmentConfigs.monthly;
    if (plan.includes('2')) return installmentConfigs['2inst'];
    if (plan.includes('full')) return installmentConfigs.full;
    // From 2027 Class 6 follows the 4 exam-class instalments (same rule as shared/finance_math.js).
    if (c === 'class 6' && Number(financeYear) >= 2027) return installmentConfigs.class4_7;
    if (isFourInst || (plan.includes('inst') && (c === 'class 4' || c === 'class 7'))) return installmentConfigs.class4_7;
    if (isSixInst || plan.includes('inst')) {
      if (c === 'class 1' || c === 'class 2' || c === 'class 3') return installmentConfigs.lower;
      if (c === 'class 5') return installmentConfigs.class5;
      if (c === 'class 6') return installmentConfigs.class6;
    }
    if (c === 'class 1' || c === 'class 2' || c === 'class 3') return installmentConfigs.lower;
    if (c === 'class 4' || c === 'class 7') return installmentConfigs.class4_7;
    if (c === 'class 5') return installmentConfigs.class5;
    if (c === 'class 6') return installmentConfigs.class6;
    return installmentConfigs.lower;
  }

function apportion(total, weights) {
    if (!weights.length) return [];
    const sumW = weights.reduce((a, b) => a + b, 0);
    let amounts = weights.map(w => Math.floor((w * total) / sumW));
    let sumA = amounts.reduce((a, b) => a + b, 0);
    let rem = total - sumA;
    if (rem > 0) {
      const sortedIdx = [...weights.keys()].sort((a, b) => weights[b] - weights[a]);
      for (let i = 0; i < rem; i++) amounts[sortedIdx[i % sortedIdx.length]]++;
    }
    return amounts;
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

function canonClass(name) {
    const n = norm(name);
    if (!n) return '';
    if (n === 'pre unit' || n === 'preunit' || n === 'pre-unit' || n === 'pre unit class' || n === 'preunit class' || n === 'pre-unit class') return 'Pre Unit Class';
    if (n === 'baby' || n === 'baby class') return 'Baby Class';
    if (n === 'middle' || n === 'middle class') return 'Middle Class';
    const m = n.match(/^class\s*(\d+)$/);
    if (m) return `Class ${m[1]}`;
    if (n === 'graduated') return 'GRADUATED';
    return String(name || '').trim();
  }

const norm = (s) => String(s || '').trim().toLowerCase();

function shiftClass(baseName, deltaYears) {
    const base = canonClass(baseName);
    const i = CLASS_ORDER.findIndex((c) => norm(c) === norm(base));
    if (i < 0) return base || '';
    const j = i + Number(deltaYears || 0);
    if (j < 0) return 'PRE-ADMISSION';
    if (j >= CLASS_ORDER.length) return 'GRADUATED';
    return CLASS_ORDER[j];
  }

function getClassConfigByCanon(classes = {}, className) {
    const canonical = canonClass(className);
    if (!canonical || !classes || typeof classes !== 'object') return {};
    if (classes[canonical]) return classes[canonical] || {};
    const match = Object.entries(classes).find(([key]) => canonClass(key) === canonical);
    return match ? (match[1] || {}) : {};
  }

function isMonthlyPlanName(...values) {
    return values.some((value) => {
      const text = String(value || '').toLowerCase();
      return text.includes('monthly') || text.includes('mwezi') || text.includes('malipo kwa mwezi');
    });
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

function parseMoney(value) {
    if (value == null) return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
      const cleaned = value.replace(/[^\d.-]/g, '');
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

function isPast(ts) { return Date.now() > ts; }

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

function todayYMD() {
    const now = new Date();
    const selectedYear = Number(financeYear);
    return {
      y: Number.isFinite(selectedYear) ? selectedYear : now.getFullYear(),
      m: now.getMonth() + 1,
      d: now.getDate(),
    };
  }

function parseScheduleTS(raw, endOfDay = false, academicYear = Number(financeYear), options = {}) {
    if (raw == null) return 0;

    const toBoundary = (y, m, d) => endOfDay
      ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
      : new Date(y, m - 1, d, 0, 0, 0, 0).getTime();

    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }

    if (Array.isArray(raw) && raw.length >= 2) {
      const m = Number(raw[0]);
      const d = Number(raw[1]);
      if (Number.isFinite(m) && Number.isFinite(d) && m >= 1 && m <= 12 && d >= 1 && d <= 31 && Number.isFinite(academicYear)) {
        const y = (!options.calendarYear && m === 12) ? academicYear - 1 : academicYear;
        return toBoundary(y, m, d);
      }
      return 0;
    }

    const value = String(raw).trim();
    if (!value) return 0;

    // Explicit Y-M-D / Y/M/D
    const ymdMatch = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (ymdMatch) {
      const y = Number(ymdMatch[1]);
      const m = Number(ymdMatch[2]);
      const d = Number(ymdMatch[3]);
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        return toBoundary(y, m, d);
      }
    }

    // M-D or M-D-Y format; when year missing, bind to academic year
    const mdyMatch = value.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/);
    if (mdyMatch) {
      const m = Number(mdyMatch[1]);
      const d = Number(mdyMatch[2]);
      let y = Number(mdyMatch[3]);
      if (!Number.isFinite(y) && Number.isFinite(academicYear)) {
        y = (!options.calendarYear && m === 12) ? academicYear - 1 : academicYear;
      }
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        return toBoundary(y, m, d);
      }
    }

    const ts = Date.parse(value);
    if (!Number.isFinite(ts)) return 0;
    const d = new Date(ts);
    return toBoundary(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

function dateFromYMD(y, m, d, endOfDay = false) {
    if (endOfDay) return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  }

function clamp(n) { return Math.max(0, Math.round(parseMoney(n))); }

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
      weights: [27, 20, 20, 15],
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
    class6: {
      type: '6',
      weights: [236, 115, 110, 160, 160, 100],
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
    monthly: {
      type: 'monthly',
      weights: [2, 1, 1, 1, 1, 1, 2, 1, 1, 1],
      labels: ['Jan (2 months)', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul (2 months)', 'Aug', 'Sep', 'Oct'],
      // Use 1st–10th windows to match payment.html and typical "due by 10th" plans.
      // Previously used end-of-month (1/31, 2/28) which caused wrong debt (e.g. 30,400 vs 58,000).
      windows: [
        { from: [1, 1], to: [1, 10] },
        { from: [2, 1], to: [2, 10] },
        { from: [3, 1], to: [3, 10] },
        { from: [4, 1], to: [4, 10] },
        { from: [5, 1], to: [5, 10] },
        { from: [6, 1], to: [6, 10] },
        { from: [7, 1], to: [7, 10] },
        { from: [8, 1], to: [8, 10] },
        { from: [9, 1], to: [9, 10] },
        { from: [10, 1], to: [10, 10] },
      ]
    },
    '2inst': {
      type: '2',
      // discount removed
      weights: [1, 1],
      labels: ['1st Half', '2nd Half'],
      windows: [
        { from: [1, 1], to: [1, 10] },
        { from: [7, 1], to: [7, 5] },
      ]
    },
    full: {
      type: 'full',
      // discount removed
      weights: [1],
      labels: ['Full Year'],
      windows: [
        { from: [1, 1], to: [1, 10] },
      ]
    }
  };

function normalizeDeadlineExtensionRows(source) {
    if (!source || typeof source !== 'object') return [];
    return Object.entries(source).map(([id, raw]) => {
      const row = raw && typeof raw === 'object' ? raw : {};
      const oldDeadlineTs = Number(row.oldDeadlineTs || row.sourceOverdueTs || 0);
      const newDeadlineTs = Number(row.newDeadlineTs || row.extendedDeadlineTs || 0);
      const approvedAt = Number(row.approvedAt || row.createdAt || row.updatedAt || 0);
      const status = String(row.status || 'approved').trim().toLowerCase();
      return {
        id,
        ...row,
        oldDeadlineTs,
        newDeadlineTs,
        approvedAt,
        status,
      };
    }).filter((row) => row.newDeadlineTs > 0);
  }

const CLASS_ORDER = ['Baby Class','Middle Class','Pre Unit Class','Class 1','Class 2','Class 3','Class 4','Class 5','Class 6','Class 7'];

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

function getStudentDeadlineExtensions(student) {
    if (!student || typeof student !== 'object') return [];
    if (Array.isArray(student._deadlineExtensions)) return student._deadlineExtensions;
    return [];
  }

/** Sets the page's year and school, then runs fn (synchronous). */
export function onPage({ schoolId, year }, fn) {
  const was = [financeYear, activeYear, currentSchool]; financeYear = String(year); activeYear = String(year); currentSchool = { id: schoolId };
  try { return fn(); } finally { [financeYear, activeYear, currentSchool] = was; }
}
export { buildFinanceStudents, computeStudentFinancials, decorateStudentsWithDeadlineExtensions };
