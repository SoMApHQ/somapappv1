
(function () {
  'use strict';

  const COST_PER_FRIDAY = 1000;
  const SOMAP_DEFAULT_YEAR = 2025;
  const DEFAULT_ACTOR = 'system@somap.app';
  const yearContext = window.somapYearContext;
  const trimText = (value) => (value == null ? '' : String(value).trim());
  const getContextYear = () => {
    const ctx = window.somapYearContext;
    if (ctx && typeof ctx.getSelectedYear === 'function') {
      return String(ctx.getSelectedYear());
    }
    return String(new Date().getFullYear());
  };
  const normalizePath = (subPath) => String(subPath || '').replace(/^\/+/, '');
  const isSocratesSchool = () => {
    const id = resolveSchoolId();
    return id === 'socrates-school' || id === 'default';
  };
  const P = (subPath) => {
    const trimmed = normalizePath(subPath);
    if (window.SOMAP && typeof window.SOMAP.P === 'function') {
      return window.SOMAP.P(trimmed);
    }
    const id = resolveSchoolId();
    if (!id) return trimmed;
    if (id === 'socrates-school' || id === 'default') return trimmed;
    return `schools/${id}/${trimmed}`;
  };
  const scopedPath = (subPath) => {
    const trimmed = normalizePath(subPath);
    const id = resolveSchoolId();
    if (!id) return trimmed;
    return `schools/${id}/${trimmed}`;
  };
  const shouldUseScopedShadow = (subPath) => (
    isSocratesSchool() && scopedPath(subPath) !== P(subPath)
  );
  const schoolRef = (subPath) => firebase.database().ref(P(subPath));
  const sref = (subPath) => schoolRef(subPath);
  const scopedRef = (subPath) => firebase.database().ref(scopedPath(subPath));
  const MODULE_LABELS = {
    finance: 'School Fees',
    financeconfig: 'Finance Config',
    transport: 'Transport',
    transportpricing: 'Transport Pricing',
    prefonefinance: 'Preform One',
    graduation: 'Graduation',
    fridaymoney: 'Friday Money',
    joining: 'Joining Applications',
    admission: 'Admissions (Joining Fee)',
  };
  const financeDedupe = window.SOMAP_FINANCE_DEDUPE || window.SOMAP_FINANCE || {};

  if (!window.firebase || !window.db) {
    console.error('Approvals: Firebase not initialised. Ensure firebase.js is loaded before approvals.js');
    return;
  }

  const db = window.db;
  const auth = firebase.auth();

  const els = {
    loader: document.getElementById('page-loader'),
    schoolLabel: document.getElementById('schoolNameLabel'),
    refresh: document.getElementById('refreshApprovals'),
    filterModule: document.getElementById('filterModule'),
    filterMonth: document.getElementById('filterMonth'),
    filterSearch: document.getElementById('filterSearch'),
    pendingBody: document.getElementById('pendingBody'),
    historyList: document.getElementById('historyList'),
    historyEmpty: document.getElementById('historyEmpty'),
    historyMonth: document.getElementById('historyMonth'),
    viewMoreHistory: document.getElementById('viewMoreHistory'),
    detailModal: document.getElementById('detailModal'),
    detailContent: document.getElementById('detailContent'),
    approveBtn: document.getElementById('approvePayment'),
    denyBtn: document.getElementById('denyPayment'),
    closeDetailBtn: document.getElementById('closeDetailModal'),
    toastHost: document.getElementById('toastHost'),
    summary: {
      finance: {
        required: document.getElementById('finance-required'),
        approved: document.getElementById('finance-approved'),
        balance: document.getElementById('finance-balance'),
        pending: document.getElementById('finance-pending-count'),
      },
      financeconfig: {
        required: null,
        approved: null,
        balance: null,
        pending: document.getElementById('finance-config-pending-count'),
        list: document.getElementById('finance-config-pending-list'),
      },
      transport: {
        required: document.getElementById('transport-required'),
        approved: document.getElementById('transport-approved'),
        balance: document.getElementById('transport-balance'),
        pending: document.getElementById('transport-pending-count'),
      },
      transportpricing: {
        required: null,
        approved: null,
        balance: null,
        pending: document.getElementById('transportpricing-pending-count'),
        list: document.getElementById('transportpricing-pending-list'),
      },
      prefonefinance: {
        required: document.getElementById('prefone-required'),
        approved: document.getElementById('prefone-approved'),
        balance: document.getElementById('prefone-balance'),
        pending: document.getElementById('prefone-pending-count'),
      },
      graduation: {
        required: document.getElementById('graduation-required'),
        approved: document.getElementById('graduation-approved'),
        balance: document.getElementById('graduation-balance'),
        pending: document.getElementById('graduation-pending-count'),
      },
      fridaymoney: {
        required: document.getElementById('friday-required'),
        approved: document.getElementById('friday-approved'),
        balance: document.getElementById('friday-balance'),
        pending: document.getElementById('friday-pending-count'),
      },
      admission: {
        required: null,
        approved: document.getElementById('admission-approved'),
        balance: document.getElementById('admission-balance'),
        pending: document.getElementById('admission-pending-count'),
      },
    },
  };

  const state = {
    user: null,
    userProfile: null,
    school: null,
    pending: {},
    pendingList: [],
    selectedRecord: null,
    selectedYear: getContextYear(),
    filters: {
      module: '',
      search: '',
      month: '',
    },
    historyEntries: [],
    historyLimit: 30,
    historyFilterMonth: '',
    summary: {
      finance: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      financeconfig: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      transport: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      transportpricing: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      prefonefinance: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      graduation: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      fridaymoney: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
      admission: { required: 0, approved: 0, balance: 0, pendingAmount: 0, pendingCount: 0 },
    },
    unsubPending: null,
    historyMonthOptions: [],
    pendingRefreshTimer: null,
    summariesInFlight: null,
    summariesLoadedYear: '',
    summaryRefreshToken: 0,
    loadInFlight: null,
    hasFirstLoadCompleted: false,
  };
  function formatCurrency(amount) {
    const numeric = Number(amount) || 0;
    return new Intl.NumberFormat('en-TZ', {
      style: 'currency',
      currency: 'TZS',
      maximumFractionDigits: 0,
    }).format(numeric);
  }

  function formatDate(value) {
    if (!value) return '--';
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return '--';
    return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function getActiveSchool() {
    // Always read live rather than caching: an admin with access to more than
    // one school can switch schools without a full page reload, and a cached
    // value here would silently keep resolving approvals against the wrong
    // school (this is what let a Mnyore Academy admission get approved into
    // Socrates' root students node - see the schoolId-mismatch guard in
    // commitAdmissionApproval below).
    const school = window.SOMAP?.getSchool?.();
    if (school && school.id) {
      window.currentSchoolId = school.id;
      return school;
    }
    return null;
  }

  const normalizeAccessText = (value) => String(value || '').trim().toLowerCase();
  const normalizeSchoolIdForAccess = (value) => normalizeAccessText(value).replace(/_/g, '-');

  const buildEmailKeys = (email) => {
    const safe = normalizeAccessText(email);
    if (!safe) return [];
    return Array.from(new Set([
      safe.replace(/\./g, '_'),
      safe.replace(/[@.]/g, '_'),
    ]));
  };

  async function fetchUserProfile(email) {
    const keys = buildEmailKeys(email);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const snap = await db.ref(`users/${key}`).once('value');
      if (snap.exists()) {
        return { key, data: snap.val() };
      }
    }
    return null;
  }

  function collectProfileSchoolIds(profile) {
    const ids = new Set();
    const add = (value) => {
      const normalized = normalizeSchoolIdForAccess(value);
      if (normalized) ids.add(normalized);
    };
    add(profile.schoolId);
    add(profile.schoolid);
    add(profile.school);
    add(profile.currentSchoolId);
    add(profile.activeSchoolId);

    ['schoolIds', 'schools', 'schoolMemberships', 'memberships'].forEach((field) => {
      const value = profile[field];
      if (Array.isArray(value)) {
        value.forEach((item) => {
          if (typeof item === 'string') add(item);
          else if (item && typeof item === 'object') add(item.id || item.schoolId || item.key);
        });
      } else if (value && typeof value === 'object') {
        Object.entries(value).forEach(([key, item]) => {
          add(key);
          if (item && typeof item === 'object') add(item.id || item.schoolId || item.key);
        });
      } else {
        add(value);
      }
    });

    return ids;
  }

  async function fetchRegisteredSchoolMeta(schoolId) {
    const id = String(schoolId || '').trim();
    if (!id) return {};
    const [metaSnap, profileSnap, statusSnap] = await Promise.all([
      db.ref(`schools/${id}/meta`).once('value').catch(() => ({ val: () => null })),
      db.ref(`schools/${id}/profile`).once('value').catch(() => ({ val: () => null })),
      db.ref(`schools/${id}/status`).once('value').catch(() => ({ val: () => null })),
    ]);
    return {
      ...(profileSnap.val() || {}),
      ...(metaSnap.val() || {}),
      status: (metaSnap.val() || {}).status || statusSnap.val() || (profileSnap.val() || {}).status || '',
    };
  }

  function isSchoolRegistered(meta, schoolId) {
    if (schoolId === 'socrates-school' || schoolId === 'default') return true;
    const status = normalizeAccessText(meta.status);
    return status === 'active' || Boolean(meta.name || meta.schoolName || meta.email || meta.ownerEmail);
  }

  function isRegisteredSchoolAdminEmail(userEmail, schoolMeta) {
    const email = normalizeAccessText(userEmail);
    if (!email) return false;
    return [
      schoolMeta.email,
      schoolMeta.schoolEmail,
      schoolMeta.ownerEmail,
      schoolMeta.adminEmail,
      schoolMeta.contactEmail,
    ].some((candidate) => normalizeAccessText(candidate) === email);
  }

  function resolveSchoolId() {
    const school = getActiveSchool();
    if (school?.id) return school.id;
    window.location.href = '../somapappv1multischool/multischool.html';
    return '';
  }

  const actorEmail = () => state.user?.email || state.userProfile?.email || DEFAULT_ACTOR;

  function normalizeYearValue(value) {
    const candidate = Number(value);
    if (Number.isFinite(candidate) && candidate >= SOMAP_DEFAULT_YEAR) return String(candidate);
    return getContextYear();
  }

  function getRecordYearString(record) {
    if (!record || typeof record !== 'object') return '';
    const candidates = [
      record.forYear,
      record.academicYear,
      record.financeYear,
      record.year,
      record.targetYear,
      record._year,
      record.modulePayload?.payment?.academicYear,
      record.modulePayload?.payment?.year,
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const value = candidates[i];
      if (value == null || value === '') continue;
      const str = String(value).trim();
      if (str) return str;
    }
    return '';
  }

  function resolvePendingRecordPath(record) {
    if (!record || typeof record !== 'object') return '';
    const normalized = normalizePath(record.pendingPath || '');
    if (normalized) return normalized;
    if (record.approvalId) return `approvalsPending/${record.approvalId}`;
    return '';
  }

  function isPendingRecordLike(value) {
    if (!value || typeof value !== 'object') return false;
    return (
      value.sourceModule != null ||
      value.modulePayload != null ||
      value.amountPaidNow != null ||
      value.amount != null ||
      value.studentAdm != null ||
      value.studentName != null
    );
  }

  function resolvePendingYear(value, fallbackYear) {
    const fromRecord = getRecordYearString(value);
    if (fromRecord) return fromRecord;
    const normalized = normalizeYearValue(fallbackYear);
    return normalized || getContextYear();
  }

  function flattenPendingTree(tree, fallbackYear) {
    const rows = [];
    Object.entries(tree || {}).forEach(([key, value]) => {
      if (!value || typeof value !== 'object') return;
      if (isPendingRecordLike(value)) {
        const forYear = resolvePendingYear(value, fallbackYear);
        rows.push({
          approvalId: key,
          pendingPath: `approvalsPending/${key}`,
          forYear: Number(forYear),
          academicYear: Number(forYear),
          ...(value || {}),
        });
        return;
      }
      const nestedYear = Number(key);
      if (!Number.isFinite(nestedYear) || nestedYear < SOMAP_DEFAULT_YEAR) return;
      Object.entries(value || {}).forEach(([approvalId, nestedValue]) => {
        if (!isPendingRecordLike(nestedValue)) return;
        rows.push({
          approvalId,
          pendingPath: `approvalsPending/${nestedYear}/${approvalId}`,
          forYear: Number(resolvePendingYear(nestedValue, nestedYear)),
          academicYear: Number(resolvePendingYear(nestedValue, nestedYear)),
          ...(nestedValue || {}),
        });
      });
    });
    rows.sort((a, b) => Number(b.createdAt || b.datePaid || 0) - Number(a.createdAt || a.datePaid || 0));
    return rows;
  }

  function buildPendingFingerprint(record, year) {
    if (!financeDedupe || typeof financeDedupe.buildFinancePaymentFingerprint !== 'function') return '';
    return financeDedupe.buildFinancePaymentFingerprint(record, { year });
  }

  async function markPendingDuplicates(records = []) {
    if (!Array.isArray(records) || !records.length) return [];
    const selectedYear = Number(state.selectedYear || getContextYear());
    const sameYear = records.filter((row) => Number(resolvePendingYear(row, selectedYear)) === selectedYear);
    const groups = new Map();
    sameYear.forEach((row) => {
      const isFinanceRow = row.sourceModule === 'finance' || row.source === 'Finance Reclassifier';
      if (!isFinanceRow) return;
      const fp = buildPendingFingerprint(row, selectedYear);
      if (!fp) return;
      row._fingerprint = fp;
      const bucket = groups.get(fp) || [];
      bucket.push(row);
      groups.set(fp, bucket);
    });

    const duplicateKeys = new Set();
    const updates = {};
    groups.forEach((bucket, fp) => {
      if (bucket.length < 2) return;
      bucket.sort((a, b) => Number(a.createdAt || a.datePaid || 0) - Number(b.createdAt || b.datePaid || 0));
      bucket.slice(1).forEach((dup) => {
        const pendingPath = resolvePendingRecordPath(dup);
        const dupKey = pendingPath || dup.approvalId;
        if (dupKey) duplicateKeys.add(dupKey);
        if (!pendingPath) return;
        const alreadyMarked = String(dup.status || '').toUpperCase() === 'DUPLICATE'
          && String(dup.duplicateOf || '') === String(fp);
        if (alreadyMarked) return;
        updates[P(`${pendingPath}/status`)] = 'DUPLICATE';
        updates[P(`${pendingPath}/duplicateOf`)] = fp;
        updates[P(`${pendingPath}/duplicateMarkedAt`)] = firebase.database.ServerValue.TIMESTAMP;
        updates[P(`${pendingPath}/duplicateMarkedBy`)] = actorEmail();
        if (shouldUseScopedShadow('approvalsPending')) {
          updates[`${scopedPath(`${pendingPath}/status`)}`] = 'DUPLICATE';
          updates[`${scopedPath(`${pendingPath}/duplicateOf`)}`] = fp;
          updates[`${scopedPath(`${pendingPath}/duplicateMarkedAt`)}`] = firebase.database.ServerValue.TIMESTAMP;
          updates[`${scopedPath(`${pendingPath}/duplicateMarkedBy`)}`] = actorEmail();
        }
      });
    });

    if (Object.keys(updates).length) {
      db.ref().update(updates).catch((err) => {
        console.warn('Approvals: failed to mark pending duplicates', err);
      });
    }
    return records.filter((row) => {
      const rowKey = resolvePendingRecordPath(row) || row.approvalId;
      return !duplicateKeys.has(rowKey);
    });
  }

  // Approvals decided in this tab: hidden at once, before the listener catches up.
  const handledPendingKeys = new Set();
  const pendingKey = (record) => resolvePendingRecordPath(record) || record?.approvalId || '';
  let pendingRebuildGeneration = 0;

  function applyPendingList(rows) {
    state.pendingList = rows.filter((row) => !handledPendingKeys.has(pendingKey(row)));
    renderPendingTable();
    recomputePendingSummaries();
  }

  function removePendingLocally(record) {
    const key = pendingKey(record);
    if (!key) return;
    handledPendingKeys.add(key);
    applyPendingList(state.pendingList);
  }

  // Speed: the queue is drawn at once from the raw rows (names/classes already known are reused), and the
  // checks (repeated refs, duplicates, names) run after and redraw it. Approving stays safe without them:
  // refGuard re-checks hold, wrong year and the ref for that item at the moment of Approve.
  const lastShownRows = new Map(); // pendingKey -> row as last drawn after the checks
  const lastHiddenKeys = new Set(); // keys the last checks removed (repeated copies)
  function quickPendingRows(flattened) {
    return flattened.filter((row) => !lastHiddenKeys.has(pendingKey(row))).map((row) => {
      const prev = lastShownRows.get(pendingKey(row));
      return prev && String(prev.status || '') === String(row.status || '') ? { ...row, ...pick(prev) } : row;
    });
  }
  function pick(prev) {
    const out = {};
    ['studentName', 'studentAdm', 'className', 'configTarget', 'configSummary', 'studentId'].forEach((k) => { if (prev[k] !== undefined) out[k] = prev[k]; });
    return out;
  }
  function rebuildPendingListFromState() {
    const flattened = flattenPendingTree(state.pending, state.selectedYear);
    const liveKeys = new Set(flattened.map(pendingKey));
    handledPendingKeys.forEach((key) => { if (!liveKeys.has(key)) handledPendingKeys.delete(key); });
    // Enrichment is async and slow; an older rebuild finishing late must not
    // re-show a row that a newer snapshot already removed.
    const generation = ++pendingRebuildGeneration;
    applyPendingList(quickPendingRows(flattened));
    markQueueShown();
    const checked = refSweepQueued(flattened).then((rows) => markPendingDuplicates(rows)).then((visibleRows) => enrichFinanceConfigRows(visibleRows)).then((visibleRows) => {
      if (generation !== pendingRebuildGeneration) return;
      const shown = new Set(visibleRows.map(pendingKey));
      lastShownRows.clear();
      visibleRows.forEach((row) => lastShownRows.set(pendingKey(row), row));
      lastHiddenKeys.clear();
      flattened.forEach((row) => { const k = pendingKey(row); if (!shown.has(k)) lastHiddenKeys.add(k); });
      applyPendingList(visibleRows);
    }).catch((err) => {
      if (err) console.warn('Approvals: pending duplicate mark failed', err);
      if (generation !== pendingRebuildGeneration) return;
      applyPendingList(flattened);
    });
    checked.finally(() => markChecksDone());
  }

  // Heavy extras (summaries, history, special-plan scan) wait until the queue is on screen and its first
  // checks are done, so they never hold up the queue on a slow connection (one Firebase socket).
  let queueShownAt = 0;
  let resolveChecksDone;
  const firstChecksDone = new Promise((res) => { resolveChecksDone = res; });
  function markQueueShown() { if (!queueShownAt) queueShownAt = Date.now(); }
  function markChecksDone() { resolveChecksDone(); }
  function afterQueueReady(fn, maxWaitMs = 20000) {
    return Promise.race([firstChecksDone, delay(maxWaitMs)]).then(() => fn());
  }

  async function pendingRecordStillExists(record) {
    const pendingPath = resolvePendingRecordPath(record);
    if (!pendingPath) return true;
    const paths = [P(pendingPath)];
    if (shouldUseScopedShadow('approvalsPending')) paths.push(scopedPath(pendingPath));
    const snaps = await Promise.all(paths.map((path) => db.ref(path).once('value').catch(() => null)));
    // If the check itself fails, let the normal flow decide.
    if (snaps.some((snap) => !snap)) return true;
    return snaps.some((snap) => snap.exists());
  }

  // Lets several admins work the same queue: whoever acts second is told the item
  // is already done instead of applying it twice.
  async function ensureStillPending(record) {
    if (await pendingRecordStillExists(record)) return true;
    removePendingLocally(record);
    hideDetailModal();
    toast('Already handled by another admin. Removed from your list.', 'info');
    return false;
  }

  const processingApprovals = new Set();

  // ------------------------------------------------------------------ duplicate references (ref_dupes.js)
  // Same ref + same child: the oldest stays, later copies are rejected at once and filed in history with the
  // reason. Same ref on another child: red banner and Approve blocked unless the parent phone is the same.
  const refConflicts = new Map();
  let refSweepChain = Promise.resolve();
  function refSweepQueued(rows) {
    const run = refSweepChain.then(() => refSweep(rows)).catch((err) => { console.warn('Approvals: duplicate-ref sweep skipped', err); return rows; });
    refSweepChain = run.catch(() => {});
    return run;
  }
  async function refSweep(rows) {
    const RD = window.SomapRefDupes;
    if (!RD || !Array.isArray(rows) || !rows.length) return rows;
    const lockedSchoolId = resolveSchoolId();
    const pl = RD.plan(rows);
    let audit = null;
    try { audit = await RD.audit(rows, lockedSchoolId); } catch (err) { console.warn('Approvals: reference index unreachable', err?.message || err); }
    const rejects = pl.later.slice();
    const rejecting = new Set(rejects.map((x) => x.record));
    rows.forEach((r) => {
      const a = audit && audit.get(r.approvalId);
      if (a && a.sameChildApproved.length && !rejecting.has(r) && RD.isPayment(r) && !/^REJECTED/i.test(String(r.status || ''))) {
        rejects.push({ record: r, keep: { approvalId: a.sameChildApproved[0].approvalId, approved: true } });
        rejecting.add(r);
      }
    });
    const rejectingIds = new Set(rejects.map((x) => x.record.approvalId));
    const conflicts = new Map();
    rows.forEach((r) => {
      if (rejecting.has(r)) return;
      const a = audit && audit.get(r.approvalId);
      const fromIndex = a ? a.others.filter((o) => !rejectingIds.has(o.approvalId)) : [];
      const local = (pl.cross.get(pendingKey(r)) || []).filter((o) => !rejectingIds.has(o.approvalId) && !fromIndex.some((f) => f.approvalId === o.approvalId));
      const others = fromIndex.concat(local);
      if (others.length) conflicts.set(r.approvalId, { others, sameParent: others.every((o) => o.sameParent === true) });
    });
    refConflicts.clear();
    conflicts.forEach((v, k) => refConflicts.set(k, v));
    if (rejects.length) await autoRejectDuplicates(rejects, pl.restore.filter((k) => !rejecting.has(k)), lockedSchoolId);
    const kept = rows.filter((r) => !rejecting.has(r));
    // Wrong-year check needs the year's finance figures: in the background, then the list is drawn again.
    yearSweep(kept).then((changed) => { if (changed) renderPendingTable(); }).catch((err) => console.warn('Approvals: year check skipped', err));
    return kept;
  }

  // ------------------------------------------------------------------ wrong fee year ("MWAKA?")
  // A school-fee payment recorded after the school's fee-year switch day (settings/feeYearSwitch, default
  // 1 December) for the old year, when the child does not owe that much in the old year (already cleared, or
  // the amount is more than what is left after older waiting payments): red badge, Approve blocked, and a
  // "Hamishia {next year}" button that re-queues it in the right year (old one rejected: "Mwaka si sahihi").
  const yearFlags = new Map();
  let feeYearSwitchSetting;
  async function feeYearSwitch() {
    if (feeYearSwitchSetting === undefined) feeYearSwitchSetting = await sref('settings/feeYearSwitch').once('value').then((s) => s.val()).catch(() => null);
    return feeYearSwitchSetting;
  }
  const WRONG_YEAR_REASON = 'Mwaka si sahihi';
  function feePaymentYear(r) { return Number(r.forYear || r.academicYear || r.financeYear || 0); }
  async function yearFlagsFor(rows) {
    const C = window.SomapStatementCore;
    const F = window.SomapFinance;
    const out = new Map();
    if (!C || !C.feeYearFor || !F || !F.loadStudentFinance) return out;
    const sw = await feeYearSwitch();
    const fee = rows.filter((r) => r && String(r.sourceModule || '') === 'finance' && !/^REJECTED|^DUPLICATE/i.test(String(r.status || '')) && feePaymentYear(r) > 2000);
    const byChild = new Map();
    fee.forEach((r) => {
      const y = feePaymentYear(r);
      const at = Number(r.createdAt || r.datePaid || 0);
      const rule = at ? C.feeYearFor(at, sw) : y;
      const key = `${r.modulePayload?.studentKey || r.studentAdm || ''}|${y}`;
      if (!byChild.has(key)) byChild.set(key, { y, rule, rows: [] });
      const g = byChild.get(key);
      g.rule = Math.max(g.rule, rule);
      g.rows.push(r);
    });
    for (const g of byChild.values()) {
      if (!(g.rule > g.y)) continue;
      const sid = g.rows[0].modulePayload?.studentKey;
      if (!sid) continue;
      // eslint-disable-next-line no-await-in-loop
      const fin = await F.loadStudentFinance(g.y, sid).catch(() => null);
      if (!fin) continue;
      let left = Math.max(0, Number(fin.outstanding) || 0);
      g.rows.sort((a, b) => Number(a.createdAt || a.datePaid || 0) - Number(b.createdAt || b.datePaid || 0));
      g.rows.forEach((r) => {
        const amt = Number(r.amountPaidNow || r.modulePayload?.payment?.amount || 0);
        const at = Number(r.createdAt || r.datePaid || 0);
        const rule = at ? C.feeYearFor(at, sw) : g.y;
        if (rule > g.y && amt > left) out.set(r.approvalId, { year: g.y, toYear: rule, owed: left, amount: amt });
        left = Math.max(0, left - amt);
      });
    }
    return out;
  }
  async function yearSweep(rows) {
    const flags = await yearFlagsFor(rows || []);
    const before = JSON.stringify([...yearFlags.keys()].sort());
    yearFlags.clear();
    flags.forEach((v, k) => yearFlags.set(k, v));
    return before !== JSON.stringify([...yearFlags.keys()].sort());
  }
  function yearBannerHtml(flag, withButton = true) {
    if (!flag) return '';
    const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
    const why = flag.owed > 0 ? `mtoto anadaiwa ${flag.year} TSh ${fmtN(flag.owed)} tu, malipo ni TSh ${fmtN(flag.amount)}` : `ada ya ${flag.year} imeshalipwa`;
    return `<div style="border:2px solid #ef4444;background:rgba(239,68,68,.18);color:#fecaca;border-radius:14px;padding:10px 14px"><b>MWAKA? Malipo haya yamewekwa ${flag.year}</b>, lakini ${why}. Yameingizwa baada ya kuanza kwa mwaka mpya wa ada: ni ya ${flag.toYear}. Kuidhinisha kumezuiwa mpaka yarekebishwe.${withButton ? `<div style="margin-top:8px"><button type="button" data-move-year="${flag.toYear}" style="background:#ef4444;color:#fff;border:0;border-radius:999px;padding:6px 14px;font-weight:700;cursor:pointer">Hamishia ${flag.toYear}</button></div>` : ''}</div>`;
  }
  async function moveRecordToYear(record, toYear) {
    const fromYear = feePaymentYear(record);
    const ok = await Swal.fire({ icon: 'question', title: `Hamishia ${toYear}?`, html: `Malipo ya <b>${escapeHtml(record.studentName || '')}</b> (${Number(record.amountPaidNow || 0).toLocaleString('en-US')}) yataingia tena kwenye approvals kama ada ya <b>${toYear}</b>. Ya ${fromYear} itakataliwa: "${WRONG_YEAR_REASON}". Hakuna kinachoidhinishwa sasa.`, showCancelButton: true, confirmButtonText: `Hamishia ${toYear}`, cancelButtonText: 'Acha' });
    if (!ok.isConfirmed) return;
    const key = pendingKey(record);
    if (processingApprovals.has(key)) return;
    processingApprovals.add(key);
    showLoader(true);
    try {
      if (!(await ensureStillPending(record))) return;
      const lockedSchoolId = resolveSchoolId();
      const newRef = sref('approvalsPending').push();
      const { pendingPath, _ref, _fingerprint, ...rest } = record;
      const breakdown = Array.isArray(rest.modulePayload?.breakdown) ? rest.modulePayload.breakdown.map((b) => (b && b.label === 'Academic Year' ? { ...b, value: String(toYear) } : b)) : rest.modulePayload?.breakdown;
      const moved = {
        ...rest, approvalId: newRef.key, status: 'pending', academicYear: String(toYear), forYear: Number(toYear), financeYear: Number(toYear),
        totalRequired: 0, totalPaidBefore: 0, newBalanceAfterThis: 0,
        notes: `[Imehamishwa kutoka ${fromYear}: ${WRONG_YEAR_REASON}] ${rest.notes || ''}`.trim(),
        movedFromApprovalId: record.approvalId, movedFromYear: fromYear, movedAt: Date.now(), movedBy: actorEmail(),
        createdAt: Number(record.createdAt || Date.now()),
        modulePayload: { ...(rest.modulePayload || {}), breakdown },
      };
      await moveApprovalToHistory({ ...record, status: 'REJECTED_WRONG_YEAR', rejectedReason: WRONG_YEAR_REASON, movedToApprovalId: newRef.key, movedToYear: Number(toYear), rejectedAt: Date.now(), rejectedBy: actorEmail() }, 'rejected', lockedSchoolId);
      await newRef.set(moved);
      handledPendingKeys.add(key);
      yearFlags.delete(record.approvalId);
      if (record.modulePayload?.parentSubmission) {
        // The parent's submission now points at the re-queued approval (no rejection SMS: nothing was refused).
        window.SomapPayApprovals?.requeued?.(record, newRef.key).catch(() => {});
      } else {
        window.SomapPayApprovals?.decided(record, 'rejected', '').catch(() => {});
      }
      removePendingLocally(record);
      hideDetailModal();
      toast(`Imehamishiwa ${toYear}. Sasa inasubiri idhini kama ada ya ${toYear}.`, 'success', 7000);
    } catch (err) {
      console.error('Approvals: move to year failed', err);
      toast(err?.message || 'Imeshindwa kuhamisha', 'danger');
    } finally {
      processingApprovals.delete(key);
      showLoader(false);
    }
  }
  async function autoRejectDuplicates(rejects, restore, lockedSchoolId) {
    const RD = window.SomapRefDupes;
    const done = [];
    for (const { record, keep } of rejects) {
      const key = pendingKey(record);
      if (handledPendingKeys.has(key) || processingApprovals.has(key)) continue;
      processingApprovals.add(key);
      try {
        const rec = { ...record, status: 'REJECTED_DUPLICATE', rejectedReason: RD.REASON, autoRejected: true, duplicateOfApprovalId: keep.approvalId || '', duplicateOfApproved: Boolean(keep.approved), rejectedAt: Date.now(), rejectedBy: actorEmail() };
        // eslint-disable-next-line no-await-in-loop
        await moveApprovalToHistory(rec, 'rejected', lockedSchoolId);
        handledPendingKeys.add(key);
        window.SomapPayApprovals?.decided(record, 'rejected', record.modulePayload?.parentSubmission ? 'Malipo yamerudiwa' : '').catch(() => {});
        done.push({ name: record.studentName || record.studentAdm || '', adm: record.studentAdm || '', amount: Number(record.amountPaidNow || record.modulePayload?.payment?.amount || 0), ref: RD.refOf(record), module: record.sourceModule, keep: keep.approvalId || '', keptApproved: Boolean(keep.approved), approvalId: record.approvalId });
      } catch (err) {
        console.warn('Approvals: auto-reject of a repeated ref failed', record.approvalId, err);
      } finally {
        processingApprovals.delete(key);
      }
    }
    // The oldest copy stays waiting: undo an older "DUPLICATE" mark on it.
    for (const keep of restore || []) {
      const path = resolvePendingRecordPath(keep);
      if (!path) continue;
      // eslint-disable-next-line no-await-in-loop
      await db.ref(P(path)).update({ status: 'pending', duplicateOf: null, duplicateApprovalId: null, duplicateMarkedAt: null, duplicateMarkedBy: null }).catch((err) => console.warn('Approvals: restore of the kept copy failed', err));
    }
    if (!done.length) return;
    try {
      const log = JSON.parse(localStorage.getItem('somap.autoRejectedRefs') || '[]');
      localStorage.setItem('somap.autoRejectedRefs', JSON.stringify(log.concat(done.map((d) => ({ ...d, at: Date.now() }))).slice(-300)));
    } catch (_) { /* storage full */ }
    const fmt = (n) => Number(n || 0).toLocaleString('en-US');
    if (window.Swal) {
      Swal.fire({ icon: 'info', title: `Nakala ${done.length} zilizorudiwa zimekataliwa`, width: 720,
        html: `<p style="text-align:left;font-size:14px">Sababu: <b>${escapeHtml(RD.REASON)}</b>. Zimehamishiwa kwenye historia. Nakala ya zamani zaidi imebaki.</p><table style="width:100%;font-size:13px;text-align:left"><tr><th>Mtoto</th><th>Kiasi</th><th>Ref</th><th>Iliyobaki</th></tr>${done.map((d) => `<tr><td>${escapeHtml(d.name)}</td><td>${fmt(d.amount)}</td><td>${escapeHtml(d.ref)}</td><td>${d.keptApproved ? 'imeshaidhinishwa' : 'inasubiri (ya zamani)'}</td></tr>`).join('')}</table>` });
    } else {
      toast(`Nakala ${done.length} zilizorudiwa zimekataliwa: ${RD.REASON}.`, 'warning', 9000);
    }
  }
  // Before ANY approval: the ref is checked again (older waiting copy, Worker index: approved + pending).
  // HOLD: a waiting item the director parked (e.g. payment without an NMB ref, a second identical payment, an
  // identical repeated request). It stays in approvals, cannot be approved, and "Ondoa hold" puts it back.
  function isOnHold(record) { return String(record?.status || '').toLowerCase() === 'hold'; }
  async function releaseHold(record) {
    const ok = await Swal.fire({ icon: 'question', title: 'Ondoa hold?', text: 'Itarudi kusubiri idhini kama kawaida.', showCancelButton: true, confirmButtonText: 'Ondoa hold' });
    if (!ok.isConfirmed) return;
    const path = resolvePendingRecordPath(record);
    if (!path) return;
    await db.ref(P(path)).update({ status: 'pending', holdReleasedAt: Date.now(), holdReleasedBy: actorEmail() });
    hideDetailModal();
    toast('Hold imeondolewa.', 'success');
  }
  async function refGuard(record) {
    if (isOnHold(record)) {
      await Swal.fire({ icon: 'warning', title: 'IMESHIKILIWA (HOLD)', text: `${record.holdReason || ''} Fungua (View) na ubonyeze "Ondoa hold" kwanza.` });
      return false;
    }
    // Wrong fee year: fresh check for this payment (with the older waiting payments of the same child).
    if (String(record?.sourceModule || '') === 'finance') {
      const flags = await yearFlagsFor(flattenPendingTree(state.pending, state.selectedYear).map((r) => (r.approvalId === record.approvalId ? { ...r, ...record } : r))).catch(() => new Map());
      const flag = flags.get(record.approvalId);
      if (flag) {
        yearFlags.set(record.approvalId, flag);
        renderPendingTable();
        await Swal.fire({ icon: 'error', title: 'MWAKA?', html: yearBannerHtml(flag, false) + '<p style="margin-top:8px">Fungua malipo haya (View) na ubonyeze "Hamishia".</p>' });
        return false;
      }
    }
    const RD = window.SomapRefDupes;
    if (!RD || !RD.isPayment(record) || !RD.refOf(record)) return true;
    const lockedSchoolId = resolveSchoolId();
    const pl = RD.plan(flattenPendingTree(state.pending, state.selectedYear));
    const mine = pl.later.find((x) => x.record.approvalId === record.approvalId);
    if (mine) {
      await autoRejectDuplicates([mine], [], lockedSchoolId);
      removePendingLocally(record);
      hideDetailModal();
      toast(`Haikuidhinishwa: ${RD.REASON}. Nakala ya zamani zaidi ndiyo imebaki.`, 'warning', 8000);
      return false;
    }
    let a = null;
    try {
      a = (await RD.audit([record], lockedSchoolId)).get(record.approvalId) || { sameChildApproved: [], others: [] };
    } catch (err) {
      const local = pl.cross.get(pendingKey(record)) || [];
      if (local.length) {
        await Swal.fire({ icon: 'error', title: 'REF IMETUMIKA KWA MTOTO MWINGINE', html: RD.bannerHtml({ others: local, sameParent: false }) });
        return false;
      }
      const res = await Swal.fire({ icon: 'warning', title: 'Ref haijakaguliwa', text: 'Kumbukumbu ya marejeo haipatikani sasa (mtandao). Idhinisha tu kama umehakikisha ref hii benki na haijatumika.', showCancelButton: true, confirmButtonText: 'Idhinisha hata hivyo', cancelButtonText: 'Subiri' });
      return res.isConfirmed;
    }
    if (a.sameChildApproved.length) {
      await autoRejectDuplicates([{ record, keep: { approvalId: a.sameChildApproved[0].approvalId, approved: true } }], [], lockedSchoolId);
      removePendingLocally(record);
      hideDetailModal();
      toast(`Haikuidhinishwa: ${RD.REASON} (ref hii imeshaidhinishwa kwa mtoto huyu).`, 'warning', 8000);
      return false;
    }
    const local = (pl.cross.get(pendingKey(record)) || []).filter((o) => !a.others.some((f) => f.approvalId === o.approvalId));
    const others = a.others.concat(local);
    if (!others.length) { refConflicts.delete(record.approvalId); return true; }
    const conflict = { others, sameParent: others.every((o) => o.sameParent === true) };
    refConflicts.set(record.approvalId, conflict);
    renderPendingTable();
    if (conflict.sameParent) return true;
    await Swal.fire({ icon: 'error', title: 'REF IMETUMIKA KWA MTOTO MWINGINE', html: RD.bannerHtml(conflict), width: 640 });
    return false;
  }

  function schedulePendingRebuild() {
    if (state.pendingRefreshTimer) clearTimeout(state.pendingRefreshTimer);
    state.pendingRefreshTimer = setTimeout(() => {
      state.pendingRefreshTimer = null;
      rebuildPendingListFromState();
    }, 40);
  }

  function handleYearChange(newYear) {
    const normalized = normalizeYearValue(newYear || state.selectedYear);
    const changed = state.selectedYear !== normalized;
    state.selectedYear = normalized;
    state.historyFilterMonth = '';
    if (els.historyMonth) els.historyMonth.value = '';
    buildHistoryMonthOptionsForYear();
    renderHistory();
    schedulePendingRebuild();
    if (changed) {
      window.SomapSpecialPlans?.watchYear(normalized).catch(err => console.warn(err.message));
      setTimeout(() => {
        loadHistorySnapshot().catch((err) => console.warn('Approvals: history refresh failed', err));
        loadSummaries().catch((err) => console.warn('Approvals: summary refresh failed', err));
      }, 80);
    }
    return changed;
  }

  function showLoader(show) {
    if (!els.loader) return;
    els.loader.classList.toggle('hidden', !show);
    if (show) els.loader.classList.add('flex');
    else els.loader.classList.remove('flex');
  }

  function toast(message, tone = 'info', duration = 4200) {
    if (!els.toastHost) return;
    const node = document.createElement('div');
    node.className = 'pointer-events-auto rounded-2xl px-4 py-3 text-sm font-semibold shadow-glow';
    const palette = tone === 'success'
      ? 'linear-gradient(135deg,#22c55e,#15803d)'
      : tone === 'danger'
        ? 'linear-gradient(135deg,#ef4444,#b91c1c)'
        : tone === 'warning'
          ? 'linear-gradient(135deg,#f97316,#f59e0b)'
          : 'linear-gradient(135deg,#38bdf8,#0ea5e9)';
    node.style.background = palette;
    node.style.color = '#f8fafc';
    node.style.backdropFilter = 'blur(12px)';
    node.textContent = message;
    els.toastHost.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transform = 'translateY(12px)';
      setTimeout(() => node.remove(), 360);
    }, duration);
  }

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const withTimeout = (promise, ms, fallbackValue = null) => Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallbackValue), ms)),
  ]);

  async function guardAccess(user) {
    // Secretary Desk sessions never reach approvals, for any school.
    if (window.SomapSecretary?.getSession?.()) {
      await Swal.fire({
        icon: 'error',
        title: 'Restricted',
        text: 'Approvals are not part of Secretary access.',
        confirmButtonColor: '#0ea5e9',
      });
      window.SomapSecretary.restoreHomeSchool();
      window.location.href = '../workershtml/secretary/secretaryhub.html';
      return false;
    }
    if (!user) {
      window.location.href = '../index.html';
      return false;
    }
    const school = getActiveSchool();
    if (!school || !school.id) {
      window.location.href = '../somapappv1multischool/multischool.html';
      return false;
    }
    try {
      const profileRes = await fetchUserProfile(user.email);
      const profile = profileRes?.data || {};
      const role = String(profile.role || localStorage.getItem('role') || '').toLowerCase();
      const allowed = role === 'admin';
      const normalizedSchoolId = normalizeSchoolIdForAccess(school.id);
      const profileSchoolIds = collectProfileSchoolIds(profile);
      const isSocrates = normalizedSchoolId === 'socrates-school';
      const schoolMeta = await fetchRegisteredSchoolMeta(school.id);
      const registeredSchoolAdmin = isSchoolRegistered(schoolMeta, normalizedSchoolId)
        && isRegisteredSchoolAdminEmail(user.email, schoolMeta);
      const profileMatchesSchool = profileSchoolIds.has(normalizedSchoolId)
        || (isSocrates && profileSchoolIds.has('socrates'));
      const legacyDefaultAdmin = !profileSchoolIds.size && isSocrates;
      const sameSchool = profileMatchesSchool || registeredSchoolAdmin || legacyDefaultAdmin;
      if (!profile || !allowed || !sameSchool) {
        Swal.fire({
          icon: 'error',
          title: 'Restricted',
          text: 'Payment approvals are restricted to admins of this school.',
          confirmButtonColor: '#0ea5e9',
        }).then(() => {
          window.location.href = '../dashboard.html';
        });
        return false;
      }
      state.userProfile = { ...profile, key: profileRes?.key || '', email: user.email };
      state.school = {
        ...school,
        ...(!school.name && (schoolMeta.name || schoolMeta.schoolName) ? { name: schoolMeta.name || schoolMeta.schoolName } : {}),
      };
      if (window.SomapFinance && typeof window.SomapFinance._clearFinanceCaches === 'function') {
        window.SomapFinance._clearFinanceCaches();
      }
      if (els.schoolLabel) {
        const label = state.school.name || state.school.code || state.school.id;
        els.schoolLabel.textContent = `${label} Admin`;
      }
      return true;
    } catch (err) {
      console.error('Approvals: access guard failed', err);
      Swal.fire({
        icon: 'error',
        title: 'Restricted',
        text: 'Could not verify your approval rights. Please try again.',
        confirmButtonColor: '#0ea5e9',
      });
      return false;
    }
  }

  function attachListeners() {
    if (els.refresh) {
      els.refresh.addEventListener('click', () => {
        loadAllData();
      });
    }
    if (els.filterModule) {
      els.filterModule.addEventListener('change', (e) => {
        state.filters.module = e.target.value;
        renderPendingTable();
      });
    }
    if (els.filterMonth) {
      els.filterMonth.addEventListener('change', (e) => {
        state.filters.month = e.target.value;
        renderPendingTable();
      });
    }
    if (els.filterSearch) {
      els.filterSearch.addEventListener('input', (e) => {
        state.filters.search = (e.target.value || '').trim().toLowerCase();
        renderPendingTable();
      });
    }
    if (els.closeDetailBtn) {
      els.closeDetailBtn.addEventListener('click', hideDetailModal);
    }
    if (els.detailModal) {
      els.detailModal.addEventListener('click', (event) => {
        if (event.target === els.detailModal) hideDetailModal();
      });
    }
    if (els.approveBtn) {
      els.approveBtn.addEventListener('click', () => {
        approveSelectedRecord();
      });
    }
    if (els.denyBtn) {
      els.denyBtn.addEventListener('click', () => {
        rejectSelectedRecord();
      });
    }
    if (els.historyMonth) {
      els.historyMonth.addEventListener('change', (event) => {
        state.historyFilterMonth = event.target.value || '';
        renderHistory();
      });
    }
    if (els.viewMoreHistory) {
      els.viewMoreHistory.addEventListener('click', () => {
        state.historyLimit += 30;
        renderHistory();
      });
    }
    if (yearContext?.onYearChanged) {
      yearContext.onYearChanged(handleYearChange);
    }
  }
  function formatSpecialPlanCounts(counts) {
    const labels = { compliant: 'Compliant', breached: 'Breached', queued: 'New requests', alreadyQueued: 'Already queued', alreadyReviewed: 'Already reviewed', busy: 'Being updated (next scan)', skipped: 'Skipped' };
    return Object.entries(counts).filter(([, n]) => typeof n === 'number').map(([key, n]) => `${labels[key] || key}: ${n}`).join(' · ')
      + (counts.skippedDetails?.length ? ' — ' + counts.skippedDetails.slice(0, 5).map(row => `${row.student}: ${row.reason}`).join('; ') : '');
  }
  function runSpecialPlanAutoReview(year) {
    if (!window.SomapSpecialPlans) return;
    const resultEl = document.getElementById('specialPlanReviewResult');
    window.SomapSpecialPlans.autoReview(year).then((result) => {
      if (!result) return;
      if (!result.ok) {
        if (result.reason === 'year-not-supported') return; // Expected for years before 2026.
        const reasonText = result.reason === 'not-authorized'
          ? 'not authorised for this school/year'
          : result.reason;
        if (resultEl) resultEl.textContent = `Special plan review did not run: ${reasonText}.`;
        console.warn('Special plan auto-review did not run:', reasonText);
        return;
      }
      if (resultEl) resultEl.textContent = formatSpecialPlanCounts(result.counts);
      if (result.counts.queued) toast(`Special plan review: ${result.counts.queued} student(s) queued for approval.`, 'warning');
    }).catch((err) => {
      console.warn('Special plan auto-review failed:', err.message);
      if (resultEl) resultEl.textContent = `Special plan review failed: ${err.message}`;
      toast(`Special plan review could not run: ${err.message}`, 'danger');
    });
  }
  async function loadAllData(options = {}) {
    const planYear = state.selectedYear;
    afterQueueReady(() => {
      runSpecialPlanAutoReview(planYear);
      window.SomapSpecialPlans?.watchYear(planYear).catch(err => console.warn(err.message));
    });
    const foreground = options.foreground !== false;
    const showForegroundLoader = foreground && !state.hasFirstLoadCompleted;
    if (state.loadInFlight) return state.loadInFlight;
    if (showForegroundLoader) showLoader(true);
    else showLoader(false);

    state.loadInFlight = Promise.resolve()
      .then(() => watchPendingApprovals())
      .catch((err) => {
      console.error('Approvals: data load failed', err);
      toast(err?.message || 'Failed to refresh approvals data', 'danger');
    }).finally(() => {
      state.hasFirstLoadCompleted = true;
      if (showForegroundLoader) showLoader(false);
      state.loadInFlight = null;
    });

    afterQueueReady(() => {
      withTimeout(loadHistorySnapshot(), 3500, null).catch((err) => {
        console.warn('Approvals: history refresh failed', err);
      });
      setTimeout(() => {
        loadSummaries().catch((err) => {
          console.warn('Approvals: summary refresh failed', err);
        });
      }, 300);
    });
    return state.loadInFlight;
  }

  function watchPendingApprovals() {
    if (state.unsubPending) {
      try { state.unsubPending(); } catch (err) { console.warn('Approvals: failed to detach previous listener', err); }
      state.unsubPending = null;
    }
    const ref = sref('approvalsPending');
    const legacy = shouldUseScopedShadow('approvalsPending') ? scopedRef('approvalsPending') : null;
    let primarySnap = null;
    let legacySnap = null;
    const mergeSnapshots = () => {
      const scopedVal = legacySnap && legacySnap.exists() ? (legacySnap.val() || {}) : {};
      const primaryVal = primarySnap && primarySnap.exists() ? (primarySnap.val() || {}) : {};
      if (!legacy) return primaryVal;
      return { ...scopedVal, ...primaryVal }; // primary (root) wins on collision
    };
    const handler = (snapshot, isLegacy) => {
      if (isLegacy) legacySnap = snapshot;
      else primarySnap = snapshot;
      state.pending = mergeSnapshots();
      schedulePendingRebuild();
    };
    ref.on('value', (snap) => handler(snap, false));
    if (legacy) legacy.on('value', (snap) => handler(snap, true));
    state.unsubPending = () => {
      ref.off('value');
      if (legacy) legacy.off('value');
    };
  }

  const CONFIG_STYLE_MODULES = new Set(['financeconfig', 'transportpricing']);

  // Waiting items of the other years: a small clickable note ("2026: 3 zinasubiri") that switches this page.
  function renderOtherYearNote() {
    const box = document.getElementById('otherYearPending');
    if (!box) return;
    const counts = new Map();
    (state.pendingList || []).forEach((row) => {
      const y = getRecordYearString(row);
      if (!y || y === state.selectedYear) return;
      counts.set(y, (counts.get(y) || 0) + 1);
    });
    if (!counts.size) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<span class="text-slate-400">Miaka mingine:</span>' + [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([y, n]) =>
      `<button type="button" data-other-year="${escapeHtml(y)}" class="rounded-full border border-amber-400/60 bg-amber-500/15 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-500/30">${escapeHtml(y)}: ${n} zinasubiri</button>`).join('');
  }
  function setYearSelects(y) {
    document.querySelectorAll('[data-somap-year-select]').forEach((el) => { el.value = String(y); });
  }
  function showYearOnThisPage(year) {
    const y = normalizeYearValue(year);
    setYearSelects(y);
    // The year box is filled by yearContext.js when the page finishes parsing, possibly after this: set it again
    // once every box is ready (checked for up to 10 s).
    let tries = 0;
    const settle = () => {
      const boxes = [...document.querySelectorAll('[data-somap-year-select]')];
      if (boxes.length && boxes.every((el) => el.dataset.somapYearAttached === '1')) { setTimeout(() => setYearSelects(state.selectedYear), 0); return; }
      if (++tries < 100) setTimeout(settle, 100);
    };
    settle();
    handleYearChange(y);
  }
  document.addEventListener('click', (event) => {
    const b = event.target.closest && event.target.closest('[data-other-year]');
    if (b) showYearOnThisPage(b.dataset.otherYear);
  });
  // From the school's fee-year switch day (settings/feeYearSwitch, default 1 Dec) this page opens on the new
  // fee year. Only this page: the year chosen on other pages is not changed.
  async function applyFeeYearDefault() {
    const C = window.SomapStatementCore;
    if (!C || !C.feeYearFor) return;
    const sw = await withTimeout(feeYearSwitch(), 1500, null).catch(() => null);
    const feeYear = Number(C.feeYearFor(Date.now(), sw));
    if (feeYear > Number(state.selectedYear)) showYearOnThisPage(String(feeYear));
  }

  function renderPendingTable() {
    if (!els.pendingBody) return;
    renderOtherYearNote();
    renderFinanceConfigPendingList();
    renderTransportPricingPendingList();
    if (!state.pendingList.length) {
      els.pendingBody.innerHTML = `
        <tr>
          <td colspan="9" class="py-12 text-center text-sm text-slate-400">
            No pending approvals &mdash; accountants must submit payments first.
          </td>
        </tr>`;
      return;
    }

    const monthFilter = state.filters.month;
    const moduleFilter = state.filters.module;
    const search = state.filters.search;

    const selectedYear = state.selectedYear;
    const filtered = state.pendingList.filter((row) => {
      const matchesModule = !moduleFilter || row.sourceModule === moduleFilter;
      const configDisplay = getConfigDisplay(row);
      const matchesSearch = !search
        || (row.studentName || '').toLowerCase().includes(search)
        || (row.studentAdm || '').toLowerCase().includes(search)
        || (configDisplay.studentName || '').toLowerCase().includes(search)
        || (configDisplay.studentAdm || '').toLowerCase().includes(search)
        || (configDisplay.summary || '').toLowerCase().includes(search);
      let matchesMonth = true;
      if (monthFilter) {
        const stamp = Number(row.datePaid || row.createdAt || 0);
        if (stamp) {
          const d = new Date(stamp);
          const monthValue = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          matchesMonth = monthValue === monthFilter;
        } else {
          matchesMonth = false;
        }
      }
      const recordYear = getRecordYearString(row);
      const matchesYear = !recordYear || recordYear === selectedYear;
      return matchesModule && matchesSearch && matchesMonth && matchesYear;
    });

    if (!filtered.length) {
      els.pendingBody.innerHTML = `
        <tr>
          <td colspan="9" class="py-10 text-center text-sm text-slate-400">
            No matches for the selected filters.
          </td>
        </tr>`;
      return;
    }

    const frag = document.createDocumentFragment();
    filtered.forEach((row) => {
      const tr = document.createElement('tr');
      const rowYear = getRecordYearString(row);
      const isConfig = CONFIG_STYLE_MODULES.has(row.sourceModule);
      const configDisplay = getConfigDisplay(row);
      const queueAttempts = Number(row.queueAttempts) || 0;
      const queueBadge = queueAttempts
        ? `<div class="queued-count">Queued ${queueAttempts}×</div>`
        : '';
      const highlightRow = rowYear && rowYear === selectedYear && queueAttempts > 0;
      if (highlightRow) tr.classList.add('queued-year-row');
      tr.innerHTML = `
        <td>${formatDate(row.datePaid || row.createdAt)}</td>
        <td>
          <div class="font-semibold text-slate-100">${isConfig ? configDisplay.studentName : (row.studentName || row.configTarget || '--')}</div>
          ${yearFlags.has(row.approvalId) ? `<div class="mt-1 inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-bold bg-rose-700/70 text-rose-50">MWAKA? ${yearFlags.get(row.approvalId).year} &rarr; ${yearFlags.get(row.approvalId).toYear}</div>` : ''}
          ${refConflicts.has(row.approvalId) ? `<div class="mt-1 inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-bold ${refConflicts.get(row.approvalId).sameParent ? 'bg-amber-700/60 text-amber-100' : 'bg-rose-700/70 text-rose-50'}">REF IMETUMIKA KWA MTOTO MWINGINE</div>` : ''}
          <div class="text-xs text-slate-400">${isConfig ? configDisplay.studentAdm : (row.studentAdm || '')}</div>
        </td>
        <td>${isConfig ? configDisplay.className : (row.className || '--')}</td>
        <td>${row.parentContact || '--'}</td>
        <td>
          <span class="pill pill-pending">${MODULE_LABELS[row.sourceModule] || row.sourceModule}</span>
        </td>
        <td class="font-semibold text-emerald-200">${isConfig ? configDisplay.summary : (row.changeSummary ? `<span class="text-amber-200">${escapeHtml(row.changeSummary)}</span>` : formatCurrency(row.amountPaidNow))}</td>
        <td>${row.recordedBy || '--'}</td>
        <td>
          <span class="pill pill-pending">${(row.status || 'pending').toUpperCase()}</span>
          ${queueBadge}
          ${!rowYear ? '<span class="ml-2 px-2 py-0.5 text-[0.6rem] uppercase tracking-wider rounded-full bg-amber-800/40 text-amber-100">Year missing</span>' : ''}
        </td>
        <td class="text-right">
          <div class="flex justify-end gap-2">
            <button class="inline-flex items-center gap-1 rounded-full border border-slate-500/40 px-3 py-1 text-xs text-slate-200 hover:border-slate-300/60">
              <i class="fas fa-eye"></i> View
            </button>
            <button class="inline-flex items-center gap-1 rounded-full border border-emerald-500/60 px-3 py-1 text-xs text-emerald-100 hover:border-emerald-300/60">
              <i class="fas fa-check"></i> Approve
            </button>
            ${!rowYear ? `<button class="inline-flex items-center gap-1 rounded-full border border-slate-400/50 px-3 py-1 text-xs text-slate-100 hover:border-slate-200/60 assign-year-btn">Assign ${selectedYear}</button>` : ''}
          </div>
        </td>`;

      const [viewBtn, approveBtn] = tr.querySelectorAll('button');
      const refBlocked = (refConflicts.has(row.approvalId) && !refConflicts.get(row.approvalId).sameParent) || yearFlags.has(row.approvalId) || isOnHold(row);
      if (refBlocked && approveBtn) { approveBtn.disabled = true; approveBtn.title = 'REF IMETUMIKA KWA MTOTO MWINGINE: Mkuu wa Fedha aamue'; approveBtn.style.opacity = '0.4'; approveBtn.style.cursor = 'not-allowed'; }
      viewBtn?.addEventListener('click', () => openDetailModal(row));
      approveBtn?.addEventListener('click', () => approveRecord(row));
      const assignBtn = tr.querySelector('.assign-year-btn');
      if (assignBtn) assignBtn.addEventListener('click', () => assignYearToRecord(row, selectedYear));
      frag.appendChild(tr);
    });
    els.pendingBody.innerHTML = '';
    els.pendingBody.appendChild(frag);
  }

  function renderFinanceConfigPendingList() {
    const listEl = els.summary.financeconfig?.list;
    if (!listEl) return;
    const selectedYear = state.selectedYear;
    const rows = state.pendingList
      .filter((row) => row.sourceModule === 'financeconfig')
      .filter((row) => {
        const recordYear = getRecordYearString(row);
        return !recordYear || recordYear === selectedYear;
      })
      .slice(0, 5);
    if (!rows.length) {
      listEl.innerHTML = '<p class="text-slate-400">No config approvals waiting.</p>';
      return;
    }
    listEl.innerHTML = rows.map((row) => {
      const display = getConfigDisplay(row);
      return `
        <div class="rounded-xl border border-slate-500/25 bg-slate-950/30 px-3 py-2">
          <p class="font-semibold text-slate-100">${display.studentName || 'Config change'}</p>
          <p class="text-slate-400">${display.studentAdm || ''}${display.className ? ` · ${display.className}` : ''}</p>
          <p class="mt-1 text-amber-100">${display.summary || 'Finance configuration change'}</p>
        </div>`;
    }).join('');
  }

  function renderTransportPricingPendingList() {
    const listEl = els.summary.transportpricing?.list;
    if (!listEl) return;
    const selectedYear = state.selectedYear;
    const rows = state.pendingList
      .filter((row) => row.sourceModule === 'transportpricing')
      .filter((row) => {
        const recordYear = getRecordYearString(row);
        return !recordYear || recordYear === selectedYear;
      })
      .slice(0, 5);
    if (!rows.length) {
      listEl.innerHTML = '<p class="text-slate-400">No pricing changes waiting.</p>';
      return;
    }
    listEl.innerHTML = rows.map((row) => {
      const display = getConfigDisplay(row);
      return `
        <div class="rounded-xl border border-slate-500/25 bg-slate-950/30 px-3 py-2">
          <p class="font-semibold text-slate-100">${display.studentName || 'Pricing change'}</p>
          <p class="text-slate-400">${display.studentAdm || ''}${display.className ? ` · ${display.className}` : ''}</p>
          <p class="mt-1 text-amber-100">${display.summary || 'Transport pricing change'}</p>
        </div>`;
    }).join('');
  }

  async function ensureApprovalHasYear(record, targetYear) {
    if (!record || !db) return '';
    const pendingPath = resolvePendingRecordPath(record);
    if (!pendingPath) return '';
    const normalized = normalizeYearValue(targetYear || record.forYear || state.selectedYear);
    const numeric = Number(normalized);
    try {
      const updates = {};
      updates[P(`${pendingPath}/forYear`)] = numeric;
      updates[P(`${pendingPath}/academicYear`)] = numeric;
      if (shouldUseScopedShadow('approvalsPending')) {
        updates[`${scopedPath(`${pendingPath}/forYear`)}`] = numeric;
        updates[`${scopedPath(`${pendingPath}/academicYear`)}`] = numeric;
      }
      await db.ref().update(updates);
    } catch (err) {
      console.error('Approvals: failed to stamp year', err);
    }
    record.forYear = numeric;
    record.academicYear = numeric;
    return normalized;
  }

  async function assignYearToRecord(record, targetYear) {
    if (!record || !db) return;
    const approvalId = record.approvalId;
    if (!approvalId) return toast('Cannot assign year: missing approval ID', 'warning');
    const yearValue = await ensureApprovalHasYear(record, targetYear);
    if (!yearValue) return toast('Could not determine academic year', 'warning');
    try {
      if (record.sourceModule === 'finance') {
        await mirrorFinanceLedger(record, yearValue, {
          status: (record.status || 'pending'),
          approvedAt: record.approvedAt || Date.now(),
        });
      }
      toast(`Assigned ${yearValue} to ${record.studentName || 'this payment'}.`, 'success');
      renderPendingTable();
    } catch (err) {
      console.error('Approvals: failed to assign year', err);
      toast(err?.message || 'Failed to assign year', 'danger');
    }
  }

  const getStudentKeyFromRecord = (record) => (
    record?.modulePayload?.studentKey
    || record?.studentKey
    || record?.studentId
    || record?.modulePayload?.studentId
    || record?.studentAdm
    || record?.admissionNumber
    || record?.modulePayload?.admissionNumber
    || record?.modulePayload?.admission
    || ''
  );

  const looksLikeFirebaseKey = (value) => /^-[A-Za-z0-9_-]{10,}$/.test(String(value || '').trim());

  function getConfigStudentKey(record) {
    const operations = Array.isArray(record?.modulePayload?.operations) ? record.modulePayload.operations : [];
    const operationStudentKey = operations.map((operation) => String(operation?.path || '').match(/(?:studentOverrides\/20\d{2}|finance\/20\d{2}\/(?:studentFees|studentPlans|studentCustomSchedules))\/([^/]+)/)?.[1])
      .find((value) => value);
    return record?.studentId ||
      record?.modulePayload?.studentId ||
      operationStudentKey ||
      (looksLikeFirebaseKey(record?.studentAdm) ? record.studentAdm : '') ||
      (looksLikeFirebaseKey(record?.configTarget) ? record.configTarget : '') ||
      (looksLikeFirebaseKey(record?.studentName) ? record.studentName : '') ||
      '';
  }

  async function enrichFinanceConfigRows(rows = []) {
    const cache = new Map();
    const resolveStudent = async (studentKey, year) => {
      if (!studentKey) return null;
      const cacheKey = `${studentKey}:${year || ''}`;
      if (cache.has(cacheKey)) return cache.get(cacheKey);
      const [snap, enrollmentSnap, yearEnrollmentSnap] = await Promise.all([
        sref(`students/${studentKey}`).once('value').catch(() => null),
        year ? sref(`enrollments/${year}/${studentKey}`).once('value').catch(() => null) : null,
        year ? sref(`years/${year}/enrollments/${studentKey}`).once('value').catch(() => null) : null,
      ]);
      const student = snap?.val?.() || null;
      if (!student) {
        cache.set(cacheKey, null);
        return null;
      }
      const enrollment = enrollmentSnap?.val?.() || yearEnrollmentSnap?.val?.() || {};
      const knownClass = enrollment.className || enrollment.classLevel || enrollment.class || student.classLevel || student.className || student.class;
      // The whole-year finance dataset is heavy: only when no class is known any other way.
      const financeSnapshot = (!knownClass && year && window.SomapFinance?.loadStudentFinance)
        ? await window.SomapFinance.loadStudentFinance(year, studentKey).catch(() => null)
        : null;
      const name = `${student.firstName || ''} ${student.middleName || ''} ${student.lastName || ''}`.replace(/\s+/g, ' ').trim() ||
        student.fullName || student.name || studentKey;
      const identity = {
        id: studentKey,
        name,
        adm: student.admissionNumber || student.admissionNo || studentKey,
        className: enrollment.className || enrollment.classLevel || enrollment.class ||
          financeSnapshot?.classLevel || financeSnapshot?.className ||
          student.classLevel || student.className || student.class || ''
      };
      cache.set(cacheKey, identity);
      return identity;
    };

    return Promise.all(rows.map(async (row) => {
      if (row?.sourceModule !== 'financeconfig') return row;
      const studentKey = getConfigStudentKey(row);
      const identity = await resolveStudent(studentKey, getRecordYearString(row) || state.selectedYear || getContextYear());
      if (!identity) return row;
      let summary = row.configSummary || '';
      if (summary && studentKey) summary = String(summary).replaceAll(studentKey, `${identity.name} (${identity.adm})`);
      if (summary && row.studentName && row.studentName !== identity.name) summary = String(summary).replaceAll(row.studentName, identity.name);
      return {
        ...row,
        studentId: row.studentId || studentKey,
        studentName: identity.name || row.studentName,
        studentAdm: (!row.studentAdm || looksLikeFirebaseKey(row.studentAdm)) ? identity.adm : row.studentAdm,
        className: identity.className || row.className,
        configTarget: identity.name || row.configTarget,
        configSummary: summary,
        modulePayload: {
          ...(row.modulePayload || {}),
          studentId: row.modulePayload?.studentId || studentKey,
          studentName: row.modulePayload?.studentName || identity.name,
          studentAdm: row.modulePayload?.studentAdm || identity.adm,
          className: identity.className || row.modulePayload?.className,
        }
      };
    }));
  }

  function getConfigDisplay(row = {}) {
    const payload = row.modulePayload || {};
    const fallbackSummary = row.configSummary || row.notes || payload.configAction || 'Finance configuration change';
    return {
      studentName: row.studentName || payload.studentName || row.configTarget || '--',
      studentAdm: row.studentAdm || payload.studentAdm || '',
      className: row.className || payload.className || '--',
      summary: row.sourceModule === 'transportpricing'
        ? buildTransportDisplaySummary(row, fallbackSummary)
        : fallbackSummary,
    };
  }

  async function buildFinanceSnapshot(record) {
    if (!record || record.sourceModule !== 'finance') return null;
    if (!window.SomapFinance || typeof window.SomapFinance.loadStudentFinance !== 'function') return null;
    const studentKey = getStudentKeyFromRecord(record);
    if (!studentKey) return null;
    const selectedYear = getContextYear();
    try {
      const fin = await window.SomapFinance.loadStudentFinance(selectedYear, studentKey);
      if (!fin) return null;
      const claimed = Number(record.amountPaidNow || 0);
      const totalRequired = Number(fin.due || fin.feePerYear || 0);
      const paidBefore = Number(fin.paid || 0);
      const newBalance = Math.max(0, totalRequired - (paidBefore + claimed));
      const breakdown = [
        { label: 'Academic Year', value: selectedYear },
        { label: 'Plan', value: fin.paymentPlan || record.paymentPlan || '--' },
        { label: 'Fee (Year)', value: formatCurrency(totalRequired) },
        { label: 'Paid Before', value: formatCurrency(paidBefore) },
        { label: 'Balance After Approval', value: formatCurrency(newBalance) },
        { label: 'Paid By', value: record.paidBy || record.modulePayload?.payment?.paidBy || '--' },
        { label: 'Payer Contact', value: record.payerContact || record.modulePayload?.payment?.payerContact || '--' },
      ];
      return {
        ...record,
        className: fin.classLevel || record.className,
        totalRequired,
        totalPaidBefore: paidBefore,
        newBalanceAfterThis: newBalance,
        paymentPlan: fin.paymentPlan || record.paymentPlan,
        modulePayload: {
          ...record.modulePayload,
          studentKey,
          breakdown,
        },
      };
    } catch (err) {
      console.warn('Approvals: live finance snapshot failed', err);
      return null;
    }
  }

  async function openDetailModal(record) {
    state.selectedRecord = record;
    if (!els.detailContent || !els.detailModal) return;

    let viewModel = record;
    if (record?.sourceModule === 'finance') {
      const liveSnapshot = await buildFinanceSnapshot(record);
      if (liveSnapshot) {
        viewModel = liveSnapshot;
        state.selectedRecord = liveSnapshot;
      }
    }

    const isConfig = CONFIG_STYLE_MODULES.has(viewModel.sourceModule);
    const configDisplay = getConfigDisplay(viewModel);
    const dataRows = isConfig ? [
      { label: 'Student', value: `${configDisplay.studentName || '--'} (${configDisplay.studentAdm || '--'})` },
      { label: 'Class', value: configDisplay.className || '--' },
      { label: 'Source Module', value: MODULE_LABELS[viewModel.sourceModule] || viewModel.sourceModule },
      { label: 'Requested By', value: viewModel.recordedBy || '--' },
      { label: 'Requested At', value: formatDate(viewModel.datePaid || viewModel.createdAt) },
      { label: 'Change Summary', value: configDisplay.summary || '--' },
    ] : [
      { label: 'Student', value: `${viewModel.studentName || '--'} (${viewModel.studentAdm || '--'})` },
      { label: 'Class', value: viewModel.className || '--' },
      { label: 'Parent Contact', value: viewModel.parentContact || '--' },
      { label: 'Source Module', value: MODULE_LABELS[viewModel.sourceModule] || viewModel.sourceModule },
      { label: 'Amount Claimed', value: formatCurrency(viewModel.amountPaidNow) },
      { label: 'Payment Method', value: viewModel.paymentMethod || '--' },
      { label: 'Reference Code', value: viewModel.paymentReferenceCode || '--' },
      { label: 'Recorded By', value: viewModel.recordedBy || '--' },
      { label: 'Recorded At', value: formatDate(viewModel.datePaid || viewModel.createdAt) },
      { label: 'Total Required', value: formatCurrency(viewModel.totalRequired) },
      { label: 'Paid Before', value: formatCurrency(viewModel.totalPaidBefore) },
      { label: 'New Balance After Approval', value: formatCurrency(viewModel.newBalanceAfterThis) },
    ];

    const notesHtml = viewModel.notes
      ? `<div class="rounded-2xl border border-slate-500/30 bg-slate-900/50 px-4 py-3 text-sm text-slate-200">
          <p class="uppercase text-xs tracking-[0.3em] text-slate-400/70 mb-1">Accountant Note</p>
          <p>${viewModel.notes}</p>
        </div>`
      : '';

    const metaHtml = `
      <div class="grid gap-2 md:grid-cols-2">
        ${dataRows.map((row) => `
          <div class="rounded-2xl border border-slate-600/40 bg-slate-900/40 px-4 py-3 text-sm">
            <p class="text-xs uppercase tracking-[0.28em] text-slate-400/70">${row.label}</p>
            <p class="mt-1 font-semibold text-slate-100">${row.value}</p>
          </div>`).join('')}
      </div>`;

    const moduleMessage = buildModuleReminder(viewModel.sourceModule);

    const refConflict = refConflicts.get(record?.approvalId);
    const yearFlag = yearFlags.get(record?.approvalId);
    const onHold = isOnHold(record);
    const holdBanner = onHold ? `<div style="border:2px solid #f59e0b;background:rgba(245,158,11,.15);color:#fde68a;border-radius:14px;padding:10px 14px"><b>IMESHIKILIWA (HOLD)</b>: ${escapeHtml(record.holdReason || '')}<div style="margin-top:8px"><button type="button" data-release-hold="1" style="background:#f59e0b;color:#111;border:0;border-radius:999px;padding:6px 14px;font-weight:700;cursor:pointer">Ondoa hold</button></div></div>` : '';
    const refBanner = holdBanner + yearBannerHtml(yearFlag) + (window.SomapRefDupes ? window.SomapRefDupes.bannerHtml(refConflict) : '');
    if (els.approveBtn) {
      const blocked = Boolean(refConflict && !refConflict.sameParent) || Boolean(yearFlag) || onHold;
      els.approveBtn.disabled = blocked;
      els.approveBtn.style.opacity = blocked ? '0.4' : '';
      els.approveBtn.style.cursor = blocked ? 'not-allowed' : '';
      els.approveBtn.title = blocked ? 'REF IMETUMIKA KWA MTOTO MWINGINE: Mkuu wa Fedha aamue' : '';
    }
    els.detailContent.innerHTML = `
      <div class="space-y-4">
        ${refBanner}
        ${moduleMessage}
        ${metaHtml}
        ${notesHtml}
        ${buildFinanceConfigPreview(viewModel)}
        ${buildLedgerPreview(viewModel)}
      </div>`;

    const releaseBtn = els.detailContent.querySelector('[data-release-hold]');
    if (releaseBtn) releaseBtn.addEventListener('click', () => releaseHold(record));
    const moveBtn = els.detailContent.querySelector('[data-move-year]');
    if (moveBtn) moveBtn.addEventListener('click', () => moveRecordToYear(record, Number(moveBtn.dataset.moveYear)));
    els.detailModal.classList.add('active');
    els.detailModal.classList.remove('hidden');
  }

  function hideDetailModal() {
    state.selectedRecord = null;
    if (!els.detailModal) return;
    els.detailModal.classList.add('hidden');
    els.detailModal.classList.remove('active');
  }

  function buildModuleReminder(sourceModule) {
    const reminder = {
      finance: 'Verify the student ledger in finance.html before approving.',
      financeconfig: 'Review the requested finance configuration change carefully. Approval will update fee structures, plans, or student overrides.',
      transport: 'Check transport payments module to confirm the month and amount.',
      transportpricing: 'Review the requested transport change carefully. Approval will immediately update stop prices, monthly multipliers, student overrides, or — for requests made from the Transport Hub by drivers/staff — student registrations, vehicles and transport settings exactly as shown.',
      prefonefinance: 'Cross-check Preform One finance records before approval.',
      graduation: 'Check graduation dashboard to ensure totals align.',
      fridaymoney: 'Confirm Friday register entries match payments.',
    };
    return `
      <div class="rounded-2xl border border-sky-500/40 bg-sky-500/15 px-4 py-3 text-sm text-sky-100">
        <p class="font-semibold uppercase tracking-[0.24em] text-xs">Reminder</p>
        <p class="mt-1">${reminder[sourceModule] || 'Confirm supporting records before approving this payment.'}</p>
      </div>`;
  }

  function buildLedgerPreview(record) {
    const extra = record.modulePayload?.breakdown;
    if (!extra || !Array.isArray(extra) || !extra.length) {
      return '';
    }
    const rows = extra.map((item) => `
      <tr>
        <td class="border-b border-slate-700/40 px-3 py-2">${item.label || ''}</td>
        <td class="border-b border-slate-700/40 px-3 py-2 text-right text-slate-100">${item.value || ''}</td>
      </tr>`).join('');
    return `
      <div class="rounded-2xl border border-slate-600/40 bg-slate-900/40">
        <div class="border-b border-slate-600/40 px-4 py-3 text-xs uppercase tracking-[0.3em] text-slate-400/70">
          Snapshot from Module
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full text-sm">
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }

  function summarizeConfigValue(value) {
    if (value == null) return '--';
    if (typeof value !== 'object') return String(value);
    const parts = [];
    if (value.feePerYear !== undefined) parts.push(`Fee: ${formatCurrency(value.feePerYear)}`);
    if (value.planName || value.paymentPlan || value.defaultPlanId || value.planId) {
      parts.push(`Plan: ${value.planName || value.paymentPlan || value.defaultPlanId || value.planId}`);
    }
    if (Array.isArray(value.customSchedule)) parts.push(`Schedule: ${value.customSchedule.length} row(s)`);
    if (value.customSchedule?.rows && Array.isArray(value.customSchedule.rows)) parts.push(`Schedule: ${value.customSchedule.rows.length} row(s)`);
    if (value.monthly && typeof value.monthly === 'object') {
      const doubles = Array.isArray(value.monthly.doubleMonths) ? value.monthly.doubleMonths.join(', ') || 'none' : 'none';
      const excluded = Array.isArray(value.monthly.excludedMonths) ? value.monthly.excludedMonths.join(', ') || 'none' : 'none';
      parts.push(`Monthly: ${formatCurrency(value.monthly.amount || 0)}, double months ${doubles}, no-pay months ${excluded}`);
    }
    if (Array.isArray(value.rows)) parts.push(`Rows: ${value.rows.length}`);
    return parts.length ? parts.join(' | ') : JSON.stringify(value).slice(0, 220);
  }

  const MONTH_LABELS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));
  }

  function formatMultiplierValue(value) {
    if (value === undefined || value === null || value === '') return '--';
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric === 0 ? 'No payment (x0)' : `x${numeric}`;
    return String(value);
  }

  function readMonthValue(source, month) {
    if (!source || typeof source !== 'object') return undefined;
    return source[month] ?? source[String(month)] ?? undefined;
  }

  function normalizeCompareValue(value) {
    if (value === undefined || value === null || value === '') return '';
    const numeric = Number(value);
    return Number.isFinite(numeric) ? String(numeric) : String(value);
  }

  function formatTransportFieldValue(field, value) {
    if (value === undefined || value === null || value === '') return '--';
    if (field === 'baseFee' || field === 'feePerMonthMorning' || field === 'feePerMonthEvening') {
      return formatCurrency(value);
    }
    if (field === 'active') return value ? 'Active' : 'Inactive';
    if (field === 'applyTo') {
      const labels = { morning: 'Morning only', evening: 'Evening only', both: 'Morning and evening' };
      return labels[String(value).toLowerCase()] || String(value);
    }
    if (field === 'effectiveFrom') return String(value);
    if (field === 'months') {
      if (!value || typeof value !== 'object') return 'All months';
      const months = Object.keys(value)
        .filter((month) => value[month])
        .map((month) => MONTH_LABELS[Number(month)] || month);
      return months.length ? months.join(', ') : 'All months';
    }
    if (field === 'note') return String(value) || '--';
    return String(value);
  }

  function formatTransportOverrideTerms(value) {
    if (!value || typeof value !== 'object') return 'Route/default transport pricing';
    const parts = [];
    const applyTo = String(value.applyTo || 'both').toLowerCase();
    const feeM = value.feePerMonthMorning;
    const feeE = value.feePerMonthEvening;
    if (feeM !== undefined && feeM !== null && feeM !== '') parts.push(`Morning ${formatCurrency(feeM)}`);
    if (feeE !== undefined && feeE !== null && feeE !== '') parts.push(`Evening ${formatCurrency(feeE)}`);
    if (!parts.length) parts.push('Route default fee');
    parts.push(`Applies: ${formatTransportFieldValue('applyTo', applyTo)}`);
    const effectiveFrom = value.effectiveFrom || value.startDate || value.effectiveDate || '';
    if (effectiveFrom) parts.push(`From: ${formatTransportFieldValue('effectiveFrom', effectiveFrom)}`);
    parts.push(`Months: ${value.months ? formatTransportFieldValue('months', value.months) : 'All payable months'}`);
    if (value.note) parts.push(`Note: ${value.note}`);
    return parts.join(' | ');
  }

  function pushTransportDiffRow(rows, action, detail, before, after) {
    rows.push({
      action,
      detail,
      before: before === undefined || before === null || before === '' ? '--' : before,
      after: after === undefined || after === null || after === '' ? '--' : after,
    });
  }

  function buildMultiplierDiffRows(entry) {
    const rows = [];
    for (let month = 1; month <= 12; month += 1) {
      const before = readMonthValue(entry.before, month);
      const after = readMonthValue(entry.after, month);
      if (normalizeCompareValue(before) === normalizeCompareValue(after)) continue;
      pushTransportDiffRow(
        rows,
        entry.action || 'multipliers:update',
        `${MONTH_LABELS[month]} multiplier changed`,
        formatMultiplierValue(before),
        formatMultiplierValue(after)
      );
    }
    if (!rows.length) {
      pushTransportDiffRow(rows, entry.action || 'multipliers:update', 'No multiplier value changed', '--', '--');
    }
    return rows;
  }

  function buildObjectDiffRows(entry, fieldLabels, valueFormatter) {
    const rows = [];
    const before = entry.before && typeof entry.before === 'object' ? entry.before : {};
    const after = entry.after && typeof entry.after === 'object' ? entry.after : {};
    const fields = Object.keys(fieldLabels);
    fields.forEach((field) => {
      const beforeValue = before[field];
      const afterValue = after[field];
      if (normalizeCompareValue(beforeValue) === normalizeCompareValue(afterValue)) return;
      pushTransportDiffRow(
        rows,
        entry.action || 'change',
        `${fieldLabels[field]} changed`,
        valueFormatter(field, beforeValue),
        valueFormatter(field, afterValue)
      );
    });
    if (!rows.length) {
      pushTransportDiffRow(rows, entry.action || 'change', 'No visible field changed', summarizeConfigValue(entry.before), summarizeConfigValue(entry.after));
    }
    return rows;
  }

  function buildOverrideDiffRows(entry) {
    const rows = [];
    const action = entry.action || 'override:update';
    pushTransportDiffRow(
      rows,
      action,
      'Transport fee agreement',
      formatTransportOverrideTerms(entry.before),
      formatTransportOverrideTerms(entry.after)
    );
    rows.push(...buildObjectDiffRows(entry, {
      feePerMonthMorning: 'Morning override fee',
      feePerMonthEvening: 'Evening override fee',
      applyTo: 'Applies to',
      effectiveFrom: 'Effective from',
      months: 'Months',
      note: 'Reason/note',
    }, formatTransportFieldValue));
    return rows;
  }

  function buildTransportChangeRows(entries) {
    return entries.flatMap((entry) => {
      const action = String(entry.action || '');
      const category = String(entry.category || '');
      if (action.includes('multipliers') || category === 'multipliers') {
        return buildMultiplierDiffRows(entry);
      }
      if (action.startsWith('stop:') || category === 'stops') {
        return buildObjectDiffRows(entry, {
          name: 'Stop name',
          baseFee: 'Base monthly fee',
          active: 'Status',
        }, formatTransportFieldValue);
      }
      if (action.startsWith('override:') || category === 'overrides') {
        return buildOverrideDiffRows(entry);
      }
      if (action.startsWith('manage:') || category === 'manage') {
        return [{
          action: entry.action || 'manage',
          detail: entry.label || entry.path || 'Transport change',
          before: summarizeConfigValue(entry.before),
          after: summarizeConfigValue(entry.after),
        }];
      }
      return [{
        action: entry.action || 'change',
        detail: entry.category || 'Transport pricing change',
        before: summarizeConfigValue(entry.before),
        after: summarizeConfigValue(entry.after),
      }];
    });
  }

  function buildTransportDisplaySummary(record, fallback) {
    const entries = Array.isArray(record?.modulePayload?.historyEntries) ? record.modulePayload.historyEntries : [];
    const rows = buildTransportChangeRows(entries).filter((row) => row.detail && row.detail !== 'No visible field changed');
    if (!rows.length) return fallback || 'Transport pricing change';
    const agreement = rows.find((row) => row.detail === 'Transport fee agreement');
    if (agreement) return `Transport fee agreement: ${agreement.before} to ${agreement.after}`;
    const short = rows.slice(0, 3).map((row) => `${row.detail}: ${row.before} to ${row.after}`);
    const extra = rows.length > short.length ? ` +${rows.length - short.length} more` : '';
    return `${short.join('; ')}${extra}`;
  }

  function buildFinanceConfigPreview(record) {
    if (!CONFIG_STYLE_MODULES.has(record?.sourceModule)) return '';
    const entries = Array.isArray(record.modulePayload?.historyEntries) ? record.modulePayload.historyEntries : [];
    if (!entries.length) return '';
    const displayRows = record.sourceModule === 'transportpricing'
      ? buildTransportChangeRows(entries).slice(0, 18)
      : entries.slice(0, 6).map((entry) => ({
        action: entry.action || 'change',
        detail: record.modulePayload?.compliance ? 'Fee, plan and custom schedule' : entry.category || '',
        before: summarizeConfigValue(entry.before),
        after: summarizeConfigValue(entry.after),
      }));
    const rows = displayRows.map((entry) => `
      <tr>
        <td class="border-b border-slate-700/40 px-3 py-2">${escapeHtml(entry.action || 'change')}</td>
        <td class="border-b border-slate-700/40 px-3 py-2 text-slate-200">${escapeHtml(entry.detail || '--')}</td>
        <td class="border-b border-slate-700/40 px-3 py-2 text-slate-300">${escapeHtml(entry.before)}</td>
        <td class="border-b border-slate-700/40 px-3 py-2 text-slate-100">${escapeHtml(entry.after)}</td>
      </tr>`).join('');
    return (window.SomapSpecialPlans?.details(record) || '') + `
      <div class="rounded-2xl border border-slate-600/40 bg-slate-900/40">
        <div class="border-b border-slate-600/40 px-4 py-3 text-xs uppercase tracking-[0.3em] text-slate-400/70">
          Requested Change
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full text-sm">
            <thead><tr><th class="text-left">Action</th><th class="text-left">Detail</th><th class="text-left">Before</th><th class="text-left">After</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }
  function approveRecord(record) {
    state.selectedRecord = record;
    approveSelectedRecord();
  }

  async function hasDuplicateInHistory(record) {
    if (!financeDedupe.buildFinancePaymentFingerprint) return false;
    const year = Number(
      record.forYear ||
      record.academicYear ||
      record.year ||
      state.selectedYear ||
      getContextYear()
    );
    const fingerprint = financeDedupe.buildFinancePaymentFingerprint(record, year);
    if (!fingerprint) return false;
    try {
      const historySnap = await db.ref(P('approvalsHistory')).child(String(year)).once('value');
      const months = historySnap.val() || {};
      const exists = Object.values(months).some((monthNode) => (
        Object.values(monthNode || {}).some((entry) => {
          const fp = financeDedupe.buildFinancePaymentFingerprint(entry, year);
          return fp === fingerprint;
        })
      ));
      return exists;
    } catch (err) {
      console.warn('Approvals: history duplicate check failed', err);
      return false;
    }
  }

  async function approveSelectedRecord() {
    const record = state.selectedRecord;
    if (!record) return;
    const configDisplay = getConfigDisplay(record);
    const isConfigApproval = CONFIG_STYLE_MODULES.has(record.sourceModule);

    Swal.fire({
      icon: 'question',
      title: isConfigApproval ? `Approve ${MODULE_LABELS[record.sourceModule] || 'config'} change?` : 'Approve payment?',
      html: isConfigApproval
        ? `<p class="text-slate-600">You are about to approve <strong>${configDisplay.summary || 'a configuration change'}</strong>.</p>
             <p class="mt-2 text-sm text-slate-500">Student: <strong>${configDisplay.studentName || '--'}</strong> (${configDisplay.studentAdm || '--'}), Class: <strong>${configDisplay.className || '--'}</strong>.</p>
             <p class="mt-2 text-sm text-slate-500">The system will apply the queued ${MODULE_LABELS[record.sourceModule] || 'configuration'} writes and archive the approval.</p>`
        : record.changeSummary
          ? `<p class="text-slate-600">You are about to approve <strong>${escapeHtml(record.changeSummary)}</strong> for <strong>${escapeHtml(record.studentName || record.studentAdm || '')}</strong>.</p>
             <p class="mt-2 text-sm text-slate-500">The change will be applied to <strong>${MODULE_LABELS[record.sourceModule] || record.sourceModule}</strong> and the approval archived.</p>`
          : `<p class="text-slate-600">You are about to approve <strong>${formatCurrency(record.amountPaidNow)}</strong> for <strong>${record.studentName || record.studentAdm}</strong>.</p>
             <p class="mt-2 text-sm text-slate-500">The system will write this payment to <strong>${MODULE_LABELS[record.sourceModule] || record.sourceModule}</strong> and archive the approval.</p>`,
      showCancelButton: true,
      confirmButtonColor: '#22c55e',
      cancelButtonColor: '#ef4444',
      confirmButtonText: 'Yes, approve',
    }).then((result) => {
      if (!result.isConfirmed) return;
      processApproval(record).catch((err) => {
        console.error('Approvals: approval failed', err);
        toast(err?.message || 'Failed to approve. Check console.', 'danger');
      });
    });
  }

  function buildFinanceIdentityCandidate(record, targetYear) {
    const paymentData = record.modulePayload?.payment || {};
    const refCode =
      record.paymentReferenceCode ||
      paymentData.referenceCode ||
      paymentData.reference ||
      paymentData.refCode;
    const studentAdm =
      record.studentAdm ||
      record.admissionNumber ||
      record.modulePayload?.studentKey ||
      record.studentId;
    const year = Number(targetYear || record.forYear || state.selectedYear);
    return {
      ...paymentData,
      amount: Number(paymentData.amount || record.amountPaidNow || 0),
      studentAdm,
      year,
      paymentDate: paymentData.timestamp || record.datePaid || record.createdAt,
      sourceModule: 'School Fees',
      refCode,
      referenceCode: refCode,
    };
  }

  async function rejectDuplicateApproval(record, reason) {
    const pendingPath = resolvePendingRecordPath(record);
    if (!pendingPath) return;
    const updates = {};
    updates[P(`${pendingPath}/status`)] = 'REJECTED_DUPLICATE';
    updates[P(`${pendingPath}/rejectedReason`)] = reason || 'Duplicate payment detected';
    updates[P(`${pendingPath}/rejectedAt`)] = firebase.database.ServerValue.TIMESTAMP;
    updates[P(`${pendingPath}/rejectedBy`)] = actorEmail();
    if (shouldUseScopedShadow('approvalsPending')) {
      updates[`${scopedPath(`${pendingPath}/status`)}`] = 'REJECTED_DUPLICATE';
      updates[`${scopedPath(`${pendingPath}/rejectedReason`)}`] = reason || 'Duplicate payment detected';
      updates[`${scopedPath(`${pendingPath}/rejectedAt`)}`] = firebase.database.ServerValue.TIMESTAMP;
      updates[`${scopedPath(`${pendingPath}/rejectedBy`)}`] = actorEmail();
    }
    await firebase.database().ref().update(updates);
    await moveApprovalToHistory(
      { ...record, status: 'REJECTED_DUPLICATE' },
      'rejected_duplicate'
    );
  }

  async function isFinanceDuplicate(record, targetYear) {
    if (!financeDedupe.isDuplicateInLedger) return false;
    const studentKey =
      record.modulePayload?.studentKey ||
      record.studentId ||
      record.studentAdm ||
      record.admissionNumber;
    if (!studentKey) return false;
    const candidate = buildFinanceIdentityCandidate(record, targetYear);
    const ledgerPath = P(`financeLedgers/${targetYear}/${studentKey}/payments`);
    return financeDedupe.isDuplicateInLedger(db, ledgerPath, candidate, targetYear, studentKey);
  }

  function buildFinanceApprovalFingerprint(record, targetYear) {
    if (!financeDedupe || typeof financeDedupe.buildFinancePaymentFingerprint !== 'function') return '';
    const payment = record?.modulePayload?.payment || {};
    const fingerprintRecord = {
      ...record,
      ...payment,
      sourceModule: record?.sourceModule || 'finance',
      module: record?.sourceModule || 'finance',
      studentAdm:
        record?.studentAdm ||
        record?.admissionNumber ||
        record?.modulePayload?.studentKey ||
        record?.studentId ||
        record?.modulePayload?.admissionNumber ||
        '',
      amount:
        Number(payment.amount || record?.amountPaidNow || record?.amount || 0),
      amountPaidNow:
        Number(payment.amount || record?.amountPaidNow || record?.amount || 0),
      forYear: Number(targetYear || record?.forYear || state.selectedYear || getContextYear()),
      paymentDate: payment.timestamp || record?.datePaid || record?.createdAt || Date.now(),
      referenceCode:
        record?.paymentReferenceCode ||
        payment.referenceCode ||
        payment.reference ||
        payment.refCode ||
        payment.transactionCode ||
        payment.bankRef ||
        payment.receiptNo ||
        payment.mpesaCode ||
        '',
      paymentReferenceCode:
        record?.paymentReferenceCode ||
        payment.referenceCode ||
        payment.reference ||
        payment.refCode ||
        '',
      transactionCode: payment.transactionCode || '',
      bankRef: payment.bankRef || '',
      receiptNo: payment.receiptNo || '',
      mpesaCode: payment.mpesaCode || '',
      mpesaRef: payment.mpesaRef || '',
    };
    return financeDedupe.buildFinancePaymentFingerprint(fingerprintRecord, { year: targetYear });
  }

  function toFirebaseKeySegment(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    return raw
      .replace(/[.#$/\[\]]/g, '_')
      .replace(/\s+/g, '');
  }

  async function lockFinanceApproval(record, targetYear) {
    const year = normalizeYearValue(targetYear || state.selectedYear || getContextYear());
    const fingerprint = buildFinanceApprovalFingerprint(record, year);
    if (!fingerprint) return { year, fingerprint: '', committed: true, lockValue: null };
    const approvalId = record?.approvalId || '';
    const fingerprintKey = toFirebaseKeySegment(fingerprint);
    if (!fingerprintKey) return { year, fingerprint, fingerprintKey: '', committed: true, lockValue: null };
    const lockPath = `financeDedupe/approved/${year}/${fingerprintKey}`;
    const tx = await schoolRef(lockPath).transaction((current) => (
      current || {
        approvedAt: Date.now(),
        approvalId,
        fingerprint,
        fingerprintKey,
      }
    ));
    return {
      year,
      fingerprint,
      fingerprintKey,
      committed: !!tx?.committed,
      lockValue: tx?.snapshot?.val() || null,
    };
  }

  async function markRecordAsDuplicate(record, duplicateOf, duplicateApprovalId) {
    const pendingPath = resolvePendingRecordPath(record);
    if (!pendingPath) return;
    const updates = {};
    updates[P(`${pendingPath}/status`)] = 'DUPLICATE';
    updates[P(`${pendingPath}/duplicateOf`)] = duplicateOf || '';
    if (duplicateApprovalId) updates[P(`${pendingPath}/duplicateApprovalId`)] = duplicateApprovalId;
    updates[P(`${pendingPath}/duplicateMarkedAt`)] = firebase.database.ServerValue.TIMESTAMP;
    updates[P(`${pendingPath}/duplicateMarkedBy`)] = actorEmail();
    if (shouldUseScopedShadow('approvalsPending')) {
      updates[`${scopedPath(`${pendingPath}/status`)}`] = 'DUPLICATE';
      updates[`${scopedPath(`${pendingPath}/duplicateOf`)}`] = duplicateOf || '';
      if (duplicateApprovalId) updates[`${scopedPath(`${pendingPath}/duplicateApprovalId`)}`] = duplicateApprovalId;
      updates[`${scopedPath(`${pendingPath}/duplicateMarkedAt`)}`] = firebase.database.ServerValue.TIMESTAMP;
      updates[`${scopedPath(`${pendingPath}/duplicateMarkedBy`)}`] = actorEmail();
    }
    await db.ref().update(updates);
  }

  function buildFinanceLedgerPayload(record, targetYear, options = {}) {
    const paymentData = record.modulePayload?.payment || {};
    const timestamp = Number(
      paymentData.timestamp ||
      record.datePaid ||
      record.createdAt ||
      record.approvedAt ||
      Date.now()
    );
    const amount = Number(paymentData.amount || record.amountPaidNow || 0);
    const fallbackYear = Number(new Date().getFullYear());
    const resolvedYear = Number.isFinite(Number(targetYear)) ? Number(targetYear) : fallbackYear;
    const payload = {
      amount,
      timestamp,
      method: paymentData.method || record.paymentMethod || '',
      note: paymentData.note || record.notes || '',
      paidBy: paymentData.paidBy || record.paidBy || '',
      payerContact: paymentData.payerContact || record.payerContact || '',
      recordedBy: paymentData.recordedBy || record.recordedBy || actorEmail(),
      referenceCode: trimText(paymentData.referenceCode || record.paymentReferenceCode || paymentData.reference || ''),
      approvedAt: Number(options.approvedAt || record.approvedAt || Date.now()),
      approvedBy: options.approvedBy || record.approvedBy || actorEmail(),
      module: MODULE_LABELS.finance,
      status: options.status || (record.status || 'approved'),
      forYear: resolvedYear,
      academicYear: resolvedYear,
      financeYear: resolvedYear,
      year: resolvedYear,
      targetYear: resolvedYear,
    };
    if (options.extra && typeof options.extra === 'object') {
      Object.assign(payload, options.extra);
    }
    return payload;
  }

  async function mirrorFinanceLedger(record, targetYear, options = {}) {
    if (!record || record.sourceModule !== 'finance') return;
    if (!db) return;
    const studentKey = record.modulePayload?.studentKey;
    const approvalId = record.approvalId;
    if (!studentKey || !approvalId) return;
    const normalizedYear = normalizeYearValue(targetYear || record.forYear || state.selectedYear);
    const ledgerPath = `financeLedgers/${normalizedYear}/${studentKey}/payments/${approvalId}`;
    const payload = buildFinanceLedgerPayload(record, normalizedYear, options);
    await sref(ledgerPath).set(payload);
  }

  async function commitReclassifiedFinancePayment(record, targetYear) {
    if (!record || record.source !== 'Finance Reclassifier') return;
    await mirrorFinanceLedger(record, targetYear, {
      status: 'approved',
      approvedAt: record.approvedAt || Date.now(),
    });
  }

  function rejectSelectedRecord() {
    const record = state.selectedRecord;
    if (!record) return;
    // Captured now, before the confirm dialog (which can sit open for as
    // long as the admin takes to respond) and the writes below - keeps this
    // rejection filed under the school it was actually shown for even if the
    // active-school context drifts while the dialog is open.
    const lockedSchoolId = resolveSchoolId();
    const isConfigChange = CONFIG_STYLE_MODULES.has(record.sourceModule);
    // A parent's own payment: the parent is told why, so a reason must be chosen.
    const fromParent = Boolean(record.modulePayload?.parentSubmission);
    const reasons = (window.SomapPayApprovals && window.SomapPayApprovals.REASONS) || [];
    Swal.fire({
      icon: 'warning',
      title: isConfigChange ? 'Reject this change?' : 'Reject this payment?',
      ...(fromParent ? { input: 'select', inputOptions: Object.fromEntries(reasons.map((r) => [r, r])), inputPlaceholder: 'Sababu (mzazi ataiona kwa SMS)', inputValidator: (v) => (v ? undefined : 'Chagua sababu') } : {}),
      html: isConfigChange
        ? `<p class="text-slate-600">This will remove the pending change and log it as rejected. Nothing will be applied.</p>`
        : `<p class="text-slate-600">This will remove the pending item and log it as rejected. The payment will <strong>NOT</strong> be written to any module.</p>`,
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      confirmButtonText: isConfigChange ? 'Reject Change' : 'Reject Payment',
    }).then((result) => {
      if (!result.isConfirmed) return;
      const key = pendingKey(record);
      if (processingApprovals.has(key)) return;
      processingApprovals.add(key);
      showLoader(true);
      (async () => {
        if (!(await ensureStillPending(record))) return;
        if (record.modulePayload?.compliance) {
          await window.SomapSpecialPlans.decide(record, 'rejected', actorEmail());
          removePendingLocally(record);
          hideDetailModal();
          toast('Rejected successfully. Special plan agreement retained.', 'success');
          return;
        }
        if (record.sourceModule === 'admission') {
          const year = String(record.modulePayload?.year || record.forYear || state.selectedYear || getContextYear());
          const draftId = record.modulePayload?.admissionDraftId;
          if (draftId) {
            const lockedP = (subPath) => {
              const trimmed = normalizePath(subPath);
              const normalized = normalizeSchoolIdForAccess(lockedSchoolId);
              if (!lockedSchoolId || normalized === 'socrates-school' || normalized === 'default') return trimmed;
              return `schools/${lockedSchoolId}/${trimmed}`;
            };
            const lockedScopedPath = (subPath) => {
              const trimmed = normalizePath(subPath);
              if (!lockedSchoolId) return trimmed;
              return `schools/${lockedSchoolId}/${trimmed}`;
            };
            const normalized = normalizeSchoolIdForAccess(lockedSchoolId);
            const lockedIsSocrates = normalized === 'socrates-school' || normalized === 'default';
            const updates = {};
            updates[lockedP(`admissionsPending/${year}/${draftId}/status`)] = 'rejected';
            updates[lockedP(`admissionsPending/${year}/${draftId}/rejectedAt`)] = firebase.database.ServerValue.TIMESTAMP;
            if (lockedIsSocrates && lockedScopedPath(`admissionsPending/${year}/${draftId}`) !== lockedP(`admissionsPending/${year}/${draftId}`)) {
              updates[`${lockedScopedPath(`admissionsPending/${year}/${draftId}/status`)}`] = 'rejected';
              updates[`${lockedScopedPath(`admissionsPending/${year}/${draftId}/rejectedAt`)}`] = firebase.database.ServerValue.TIMESTAMP;
            }
            await db.ref().update(updates);
          }
        }
        await moveApprovalToHistory(record, 'rejected', lockedSchoolId);
        window.SomapPayApprovals?.decided(record, 'rejected', fromParent ? String(result.value || '') : '').catch((err) => console.warn('Approvals: after-rejection work skipped', err));
        if (record.modulePayload?.planChoice) {
          window.SomapPlanApprovals?.decided(record, 'rejected').catch((err) => console.warn('Approvals: plan-choice update skipped', err));
        }
        removePendingLocally(record);
        hideDetailModal();
        toast(isConfigChange ? 'Rejected successfully. Change was not applied.' : 'Rejected successfully. Record archived for audit.', 'success');
      })().catch((err) => {
        console.error('Approvals: rejection failed', err);
        toast(err?.message || 'Rejection failed', 'danger');
      }).finally(() => {
        processingApprovals.delete(key);
        showLoader(false);
      });
    });
  }

  async function processApproval(record) {
    const key = pendingKey(record);
    if (processingApprovals.has(key)) return;
    processingApprovals.add(key);
    try {
      showLoader(true);
      if (!(await ensureStillPending(record))) return;
      if (!(await refGuard(record))) return;
      await processApprovalUnchecked(record);
    } finally {
      processingApprovals.delete(key);
      showLoader(false);
    }
  }

  async function processApprovalUnchecked(record) {
    if (record.modulePayload?.compliance) {
      await window.SomapSpecialPlans.decide(record, 'approved', actorEmail());
      // The child returns to the class default: refresh their statement.
      window.SomapPayApprovals?.decided(record, 'approved').catch(() => {});
      removePendingLocally(record);
      hideDetailModal();
      toast('Approved successfully. Class defaults restored; payments preserved.', 'success');
      loadSummaries().catch((err) => console.warn('Approvals: summary refresh failed', err));
      return;
    }
    // Captured before any of the awaited commit work below, so that filing
    // this approval into history afterwards (moveApprovalToHistory) targets
    // the same school this approval started on, even if the active-school
    // context drifts mid-flight.
    const lockedSchoolId = resolveSchoolId();
    const targetYear = await ensureApprovalHasYear(record, record.forYear || state.selectedYear);
    const approvedAt = Date.now();
    record.approvedAt = record.approvedAt || approvedAt;
    record.approvedBy = record.approvedBy || actorEmail();
    let financeLock = null;
    showLoader(true);
    try {
      const needsFinanceCheck = record.source === 'Finance Reclassifier' || record.sourceModule === 'finance';
      if (needsFinanceCheck) {
        financeLock = await lockFinanceApproval(record, targetYear);
        if (!financeLock.committed) {
          await markRecordAsDuplicate(
            record,
            financeLock.fingerprint,
            financeLock.lockValue?.approvalId || ''
          );
          removePendingLocally(record);
          toast('Duplicate payment blocked', 'warning');
          hideDetailModal();
          return;
        }
        const duplicate = await isFinanceDuplicate(record, targetYear);
        if (duplicate) {
          await rejectDuplicateApproval(
            record,
            'Same student, year, module, amount, reference and date already approved in ledger.'
          );
          removePendingLocally(record);
          toast('THIS STUDENT AND DETAILS HAVE ALREADY BEEN APPROVED. DUPLICATE REJECTED.', 'warning');
          hideDetailModal();
          return;
        }
      }
      if (record.modulePayload?.parentSubmission) {
        // A parent's own payment (somapv2i.com/s/ Lipa sasa): it must still be waiting (never approved twice).
        if (!window.SomapPayApprovals) throw new Error('Parent payments module not loaded. Refresh the page.');
        await window.SomapPayApprovals.verify(record);
      }
      if (record.modulePayload?.planChoice) {
        // A parent's plan choice (somapv2i.com/mp/): it must still be the parent's latest choice.
        if (!window.SomapPlanApprovals) throw new Error('Plan choices module not loaded. Refresh the page.');
        await window.SomapPlanApprovals.verify(record);
      }
      if (record.source === 'Finance Reclassifier') {
        await commitReclassifiedFinancePayment(record, targetYear);
      } else {
        switch (record.sourceModule) {
          case 'finance':
            await commitFinancePayment(record, targetYear);
            break;
          case 'financeconfig':
            await commitFinanceConfig(record, targetYear);
            break;
          case 'transport':
            await commitTransportPayment(record);
            break;
          case 'transportpricing':
            await commitTransportPricingChange(record, targetYear);
            break;
          case 'prefonefinance':
            await commitPrefonePayment(record);
            break;
          case 'graduation':
            await commitGraduationPayment(record);
            break;
          case 'fridaymoney':
            await commitFridayPayment(record);
            break;
          case 'joining':
            await commitJoiningPayment(record);
            break;
          case 'admission':
            await commitAdmissionApproval(record, targetYear);
            break;
          default:
            throw new Error(`Unknown module ${record.sourceModule}`);
        }
      }
      await moveApprovalToHistory(record, 'approved', lockedSchoolId);
      // Receipt number, reference index, fresh statement and (for a parent's own payment) the parent's SMS.
      window.SomapPayApprovals?.decided(record, 'approved').catch((err) => console.warn('Approvals: after-approval work skipped', err));
      if (record.modulePayload?.planChoice) {
        // Tell the Worker (the parent gets "Mpango wako umethibitishwa"). Never undoes the approval.
        window.SomapPlanApprovals?.decided(record, 'approved').catch((err) => console.warn('Approvals: plan-choice SMS skipped', err));
      }
      if (record.sourceModule === 'finance' && record.source !== 'Finance Reclassifier') {
        // Never blocks or undoes the approval: it only queues a proposal for the Head of Finance.
        proposeEarlyOverrideAfterPayment(record, targetYear, lockedSchoolId)
          .catch((err) => console.warn('Approvals: early-plan proposal skipped', err));
      }
      removePendingLocally(record);
      hideDetailModal();
      toast(
        record.sourceModule === 'financeconfig'
          ? 'Approved successfully. Finance config change applied.'
          : record.changeSummary ? `Approved successfully: ${record.changeSummary}` : 'Approved successfully. Payment saved.',
        'success'
      );
    } catch (err) {
      if (financeLock?.committed && financeLock?.fingerprintKey) {
        const year = normalizeYearValue(financeLock.year || targetYear || state.selectedYear || getContextYear());
        const lockPath = `financeDedupe/approved/${year}/${financeLock.fingerprintKey}`;
        await schoolRef(lockPath).transaction((current) => {
          if (!current || current.approvalId !== record.approvalId) return current;
          return null;
        }).catch((unlockErr) => {
          console.warn('Approvals: failed to rollback approval lock', unlockErr);
        });
      }
      throw err;
    } finally {
      showLoader(false);
    }
  }

  async function commitJoiningPayment(record) {
    if (record.sourceModule !== 'joining') return;
    const appId = record.modulePayload?.joiningApplicationId || record.joiningApplicationId;
    const schoolId = record.modulePayload?.schoolId || resolveSchoolId();
    const year = record.modulePayload?.year || state.selectedYear || getContextYear();
    if (!appId || !schoolId) throw new Error('Missing joining application reference.');
    const updates = {};
    const basePath = `schools/${schoolId}/joiningApplications/${year}/${appId}`;
    updates[`${basePath}/paymentVerificationStatus`] = 'verified';
    updates[`${basePath}/paymentVerifiedAt`] = record.approvedAt || Date.now();
    updates[`${basePath}/paymentVerifiedByUserId`] = record.approvedBy || actorEmail();
    updates[`${basePath}/status`] = 'paid_form_issued';
    await db.ref().update(updates);
  }

  async function commitAdmissionApproval(record, targetYear) {
    if (record.sourceModule !== 'admission') return;
    const year = String(record.modulePayload?.year || record.forYear || targetYear || state.selectedYear || getContextYear());
    const draftId = record.modulePayload?.admissionDraftId;
    if (!draftId) throw new Error('Missing admission draft ID.');
    const draftPath = `admissionsPending/${year}/${draftId}`;
    let draftSnap = await sref(draftPath).once('value');
    let draft = draftSnap.val();
    if (!draft && shouldUseScopedShadow('admissionsPending')) {
      const scopedSnap = await scopedRef(draftPath).once('value');
      if (scopedSnap.exists()) {
        draftSnap = scopedSnap;
        draft = scopedSnap.val();
      }
    }
    if (!draft) throw new Error('Admission draft not found.');

    // The draft records which school the admission was actually submitted
    // for. Everything below writes via P()/resolveSchoolId(), which reflect
    // whatever school this browser tab is CURRENTLY active on - if that has
    // drifted from the draft's own school (multi-school admin switched
    // schools without reloading this page, stale cached context, etc.) the
    // approved student would silently land under the wrong school. Refuse
    // rather than risk cross-school data contamination.
    const draftSchoolId = normalizeSchoolIdForAccess(draft.schoolId || record.modulePayload?.schoolId || '');
    const activeSchoolId = normalizeSchoolIdForAccess(resolveSchoolId());
    if (draftSchoolId && activeSchoolId && draftSchoolId !== activeSchoolId) {
      throw new Error(`This admission belongs to "${draft.schoolId}" but you are currently viewing "${resolveSchoolId()}". Switch to the correct school before approving.`);
    }

    // Freeze the school for the rest of this approval instead of re-reading
    // ambient P()/resolveSchoolId() at every write below. This function awaits
    // several sequential Firebase round trips (draft read, the big update(),
    // the draft removal) - if the browser's active-school context changes
    // mid-flight (another tab switching schools, an auth/session refresh
    // resetting it) those later ambient reads could silently diverge from the
    // earlier ones and split a single admission's writes across two schools.
    // This is exactly how Mnyore Academy Dampo admissions ended up partially
    // duplicated into Socrates' root students node.
    const lockedSchoolId = resolveSchoolId();
    const lockedIsSocrates = normalizeSchoolIdForAccess(lockedSchoolId) === 'socrates-school'
      || normalizeSchoolIdForAccess(lockedSchoolId) === 'default';
    const lockedP = (subPath) => {
      const trimmed = normalizePath(subPath);
      if (!lockedSchoolId || lockedIsSocrates) return trimmed;
      return `schools/${lockedSchoolId}/${trimmed}`;
    };
    const lockedScopedPath = (subPath) => {
      const trimmed = normalizePath(subPath);
      if (!lockedSchoolId) return trimmed;
      return `schools/${lockedSchoolId}/${trimmed}`;
    };
    const lockedShouldUseScopedShadow = (subPath) => lockedIsSocrates && lockedScopedPath(subPath) !== lockedP(subPath);

    const studentKey = draft.reservedStudentKey || record.modulePayload?.reservedStudentKey || sref('students').push().key;
    const studentData = draft.studentData || {};
    const docs = draft.documents || {};
    const payment = draft.payment || {};
    const approvedAt = record.approvedAt || Date.now();
    const serverNow = firebase.database.ServerValue.TIMESTAMP;
    const registrationDate = new Date(approvedAt).toISOString().slice(0, 10);

    // Non-Socrates schools collect the real join date on the admission form
    // (it may differ from today's approval date, e.g. a backdated transfer).
    // Socrates keeps its original approval-date-based behavior untouched.
    const manualJoinDateStr = trimText(studentData.dateOfRegistration || studentData.dateRegistered || '');
    const manualJoinMs = manualJoinDateStr ? new Date(`${manualJoinDateStr}T00:00:00`).getTime() : null;
    const useManualJoinDate = !lockedIsSocrates && Number.isFinite(manualJoinMs);

    const studentPayload = {
      createdAt: useManualJoinDate ? manualJoinMs : (studentData.createdAt || serverNow),
      registeredAt: useManualJoinDate ? manualJoinMs : (studentData.registeredAt || approvedAt),
      dateRegistered: useManualJoinDate ? manualJoinDateStr : (studentData.dateRegistered || registrationDate),
      dateOfRegistration: useManualJoinDate ? manualJoinDateStr : (studentData.dateOfRegistration || registrationDate),
      status: studentData.status || 'active',
      admissionApprovedAt: approvedAt,
      admissionApprovedBy: record.approvedBy || actorEmail(),
      joiningFormPayment: {
        reference: payment.reference || record.paymentReferenceCode || '',
        receivedBy: payment.receivedBy || record.recordedBy || '',
        amount: Number(payment.amount || record.amountPaidNow || 0),
        approvedAt: approvedAt,
        approvalId: record.approvalId
      },
      ...studentData,
      ...docs
    };
    studentPayload.createdAt = studentPayload.createdAt || serverNow;
    studentPayload.registeredAt = studentPayload.registeredAt || approvedAt;
    studentPayload.dateRegistered = studentPayload.dateRegistered || registrationDate;
    studentPayload.dateOfRegistration = studentPayload.dateOfRegistration || studentPayload.dateRegistered;
    studentPayload.academicYear = String(studentPayload.academicYear || year);
    studentPayload.schoolId = studentPayload.schoolId || lockedSchoolId;

    const className = studentPayload.classLevel || studentPayload.className || '';
    const enrollmentPayload = {
      className,
      classLevel: className,
      admissionNumber: studentPayload.admissionNumber || studentKey,
      academicYear: Number(year),
      status: 'active',
      setBy: 'admission_approval',
      at: serverNow
    };

    const updates = {};
    updates[lockedP(`students/${studentKey}`)] = studentPayload;
    updates[lockedP(`years/${year}/students/${studentKey}`)] = true;
    if (className) {
      updates[lockedP(`enrollments/${year}/${studentKey}`)] = enrollmentPayload;
      updates[lockedP(`years/${year}/enrollments/${studentKey}`)] = enrollmentPayload;
    }
    updates[lockedP(`admittedStudents/${studentKey}`)] = {
      student: {
        firstName: studentPayload.firstName,
        middleName: studentPayload.middleName || '',
        lastName: studentPayload.lastName,
        admissionNumber: studentPayload.admissionNumber,
        classLevel: studentPayload.classLevel,
        gender: studentPayload.gender,
        dob: studentPayload.dob
      },
      parent: {
        name: studentPayload.primaryParentName,
        phone: studentPayload.primaryParentContact
      },
      academicYear: studentPayload.academicYear,
      referral: draft.referral || null,
      joinedAt: Date.now(),
      studentId: studentKey,
      source: 'direct_admission_approved'
    };
    if (lockedShouldUseScopedShadow('admissionsPending')) {
      updates[lockedScopedPath(`students/${studentKey}`)] = studentPayload;
      updates[lockedScopedPath(`years/${year}/students/${studentKey}`)] = true;
      if (className) {
        updates[lockedScopedPath(`enrollments/${year}/${studentKey}`)] = enrollmentPayload;
        updates[lockedScopedPath(`years/${year}/enrollments/${studentKey}`)] = enrollmentPayload;
      }
      updates[lockedScopedPath(`admittedStudents/${studentKey}`)] = updates[lockedP(`admittedStudents/${studentKey}`)];
    }
    await db.ref().update(updates);

    const removals = [db.ref(lockedP(draftPath)).remove()];
    if (lockedShouldUseScopedShadow('admissionsPending')) {
      removals.push(db.ref(lockedScopedPath(draftPath)).remove());
    }
    await Promise.all(removals);
  }

  // Ada "lipa yote mapema": when an approved payment brings what the child paid by the early
  // deadline up to the early amount, queue the early-plan override (fee + plan) for approval.
  // Paths use the school this approval started on (lockedSchoolId), never the ambient school.
  async function proposeEarlyOverrideAfterPayment(record, targetYear, schoolId) {
    const AF = window.SomapAdaFinance;
    const year = Number(targetYear);
    const ada = window.SomapAdaFees && window.SomapAdaFees.forYear(year);
    const studentId = record.modulePayload?.studentKey;
    if (!AF || !ada || !studentId || !Number.isFinite(year)) return;
    const prefix = (!schoolId || schoolId === 'socrates-school') ? '' : `schools/${schoolId}/`;
    const read = (path) => db.ref(prefix + path).once('value').then((snap) => snap.val());
    const fin = await window.SomapFinance?.loadStudentFinance?.(year, studentId).catch(() => null);
    const classLevel = fin?.classLevel || '';
    if (!classLevel) return;
    const [classNode, ledger, override, pending, fee1, fee2] = await Promise.all([
      read(`feesStructure/${year}/${classLevel}`),
      read(`financeLedgers/${year}/${studentId}/payments`),
      read(`studentOverrides/${year}/${studentId}`),
      read('approvalsPending'),
      read(`studentFees/${year}/${studentId}`).catch(() => null),
      read(`finance/${year}/studentFees/${studentId}`).catch(() => null),
    ]);
    const payments = Object.values(ledger || {}).map((p) => ({ amount: Number(p?.amount || 0), ts: Number(p?.timestamp || 0) }));
    const proposal = AF.earlyProposal({ ada, classLevel, classNode, payments, override, feeOverride: fee1 || fee2 || null });
    if (!proposal) return;
    const waiting = Object.values(pending || {}).some((r) => r && r.status === 'pending'
      && r.modulePayload?.configAction === 'ada:early-override'
      && r.modulePayload?.studentId === studentId && Number(r.forYear) === year);
    if (waiting) return;
    const ref = db.ref(prefix + 'approvalsPending').push();
    await ref.set(AF.earlyOverrideRecord(proposal, {
      year, schoolId: schoolId || '', studentId, approvalId: ref.key,
      studentName: record.studentName || fin?.fullName || studentId,
      studentAdm: record.studentAdm || fin?.admissionNumber || studentId,
      className: classLevel, now: Date.now(), recordedBy: actorEmail(), before: override || null,
    }));
    toast(`Lipa yote mapema: ${record.studentName || studentId} - pendekezo la ada ${proposal.fee.toLocaleString('en-US')} linasubiri idhini.`, 'info', 7000);
    loadAllData().catch(() => {});
  }

  async function commitFinancePayment(record, targetYear) {
    const studentKey = record.modulePayload?.studentKey;
    const paymentData = record.modulePayload?.payment;
    if (!studentKey || !paymentData) throw new Error('Missing finance payload.');

    const updates = {};
    const pushRef = sref(`students/${studentKey}/payments`).push();
    const paymentPath = `students/${studentKey}/payments/${pushRef.key}`;
    updates[P(paymentPath)] = {
      ...paymentData,
      approvedAt: firebase.database.ServerValue.TIMESTAMP,
      approvedBy: record.approvedBy,
      referenceCode: record.paymentReferenceCode || null,
    };
    updates[P(`students/${studentKey}/lastPaymentAt`)] = firebase.database.ServerValue.TIMESTAMP;
    await firebase.database().ref().update(updates);
    await mirrorFinanceLedger(record, targetYear, {
      status: 'approved',
      approvedAt: record.approvedAt,
    });
  }

  async function commitFinanceConfig(record, targetYear, agreementLocked = false) {
    if (record.sourceModule !== 'financeconfig') return;
    if (!agreementLocked && window.SomapSpecialPlans) {
      return window.SomapSpecialPlans.withConfigurationLock(record, targetYear, () => commitFinanceConfig(record, targetYear, true));
    }
    const payload = record.modulePayload || {};
    const operations = Array.isArray(payload.operations) ? payload.operations : [];
    if (!operations.length) throw new Error('Missing finance config operations.');

    const updates = {};
    const approvalMeta = {
      approvedAt: record.approvedAt || Date.now(),
      approvedBy: record.approvedBy || actorEmail(),
      approvalId: record.approvalId || '',
    };
    const isAllowedFinanceConfigPath = (path) => (
      /^feesStructure\/20\d{2}(\/|$)/.test(path) ||
      /^installmentPlans\/20\d{2}(\/|$)/.test(path) ||
      /^studentOverrides\/20\d{2}(\/|$)/.test(path) ||
      /^finance\/20\d{2}\/(classes|plans|studentFees|studentPlans|studentCustomSchedules)(\/|$)/.test(path) ||
      // Early offer (ada + remedial paid together): the remedial instalments of that one child, nothing else.
      (payload.configAction === 'ada:early-offer' && new RegExp(`^remedial/payments/20\\d{2}/${String(payload.studentId || '').replace(/[^A-Za-z0-9_-]/g, '')}/\\d{2}$`).test(path) && Boolean(payload.studentId))
    );

    operations.forEach((operation) => {
      const path = normalizePath(operation?.path || '');
      if (!path) return;
      if (!isAllowedFinanceConfigPath(path)) {
        throw new Error(`Blocked unsafe finance config path: ${path}`);
      }
      if (operation.op === 'update') {
        Object.entries(operation.value || {}).forEach(([key, value]) => {
          updates[P(`${path}/${key}`)] = value;
        });
      } else {
        updates[P(path)] = operation.value === undefined ? null : operation.value;
      }
    });

    const historyEntries = Array.isArray(payload.historyEntries) ? payload.historyEntries : [];
    historyEntries.forEach((entry) => {
      const year = String(entry.year || record.forYear || targetYear || state.selectedYear || getContextYear());
      const category = normalizePath(entry.category || 'config');
      const id = normalizePath(entry.id || record.approvalId || 'change');
      const histRef = sref(`financeConfigHistory/${year}/${category}/${id}`).push();
      updates[P(`financeConfigHistory/${year}/${category}/${id}/${histRef.key}`)] = {
        action: entry.action || payload.configAction || 'approve',
        before: entry.before ?? null,
        after: entry.after ?? null,
        requestedAt: record.createdAt || null,
        requestedBy: record.recordedBy || '',
        ...approvalMeta,
      };
    });

    if (!Object.keys(updates).length) throw new Error('No finance config updates to apply.');
    await db.ref().update(updates);
  }

  async function commitTransportPricingChange(record, targetYear) {
    if (record.sourceModule !== 'transportpricing') return;
    const payload = record.modulePayload || {};
    const operations = Array.isArray(payload.operations) ? payload.operations : [];
    if (!operations.length) throw new Error('Missing transport pricing operations.');

    const updates = {};
    const approvalMeta = {
      approvedAt: record.approvedAt || Date.now(),
      approvedBy: record.approvedBy || actorEmail(),
      approvalId: record.approvalId || '',
    };
    const isAllowedTransportPricingPath = (path) => (
      /^transportCatalog\/20\d{2}\/stops(\/|$)/.test(path) ||
      /^transportSettings\/20\d{2}\/monthMultipliers(\/|$)/.test(path) ||
      /^transportOverrides\/20\d{2}(\/|$)/.test(path)
    );

    // Management-mode requests (transporthtml/modules/transport_approval_guard.js) carry the
    // exact absolute DB paths the driver/staff page tried to write. They are replayed as-is,
    // but only inside this school and only on transport data.
    const lockedSchoolId = resolveSchoolId();
    const socrates = isSocratesSchool();
    const sameSchool = (id) => id === lockedSchoolId || (socrates && ['socrates-school', 'socrates', 'default'].includes(id));
    const isAllowedTransportManagePath = (absPath) => {
      if (absPath.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false;
      let rel = absPath;
      const scoped = absPath.match(/^schools\/([^/]+)\/(.+)$/);
      if (scoped) {
        if (!sameSchool(scoped[1])) return false;
        rel = scoped[2];
      } else if (!socrates && !/^(transport\/[^/]+\/|fuel_requests\/|fuel_ledger\/|maintenance_requests\/|maintenance_ledger\/|maintenance_invoices\/)/.test(rel)) {
        return false; // root data belongs to Socrates
      }
      const legacyTransport = rel.match(/^transport\/([^/]+)\/20\d{2}\/(buses|attendance[A-Za-z_]*)(\/|$)/);
      if (legacyTransport) return sameSchool(legacyTransport[1]);
      return (
        /^years\/20\d{2}\/(transportAssignments|transportEnrollments|transportPeriods|transportRegistry|transport|transportLedgers|transportPayments|transport_payments|transport_expenses)(\/|$)/.test(rel) ||
        /^(transportCatalog|transportSettings|transportOverrides|transportRoutes|transportAssignments|transportEnrollments|transportRegistry|transportPeriods|transport_payments)\/20\d{2}(\/|$)/.test(rel) ||
        /^(transportAssignments|transportRegistry|transportPeriods|transport_payments|transportOverrides)\/[^/]+(\/|$)/.test(rel) ||
        /^(fuel_requests|fuel_ledger|maintenance_requests|maintenance_ledger|maintenance_invoices)\/[^/]+(\/|$)/.test(rel) ||
        /^settings\/transport(\/|$)/.test(rel)
      );
    };

    operations.forEach((operation) => {
      const path = normalizePath(operation?.path || '');
      if (!path) return;
      if (operation.abs === true) {
        if (!isAllowedTransportManagePath(path)) {
          throw new Error(`Blocked transport change outside this school's transport data: ${path}`);
        }
        updates[path] = operation.value === undefined ? null : operation.value;
        return;
      }
      if (!isAllowedTransportPricingPath(path)) {
        throw new Error(`Blocked unsafe transport pricing path: ${path}`);
      }
      if (operation.op === 'update') {
        Object.entries(operation.value || {}).forEach(([key, value]) => {
          updates[P(`${path}/${key}`)] = value;
        });
      } else {
        updates[P(path)] = operation.value === undefined ? null : operation.value;
      }
    });

    const historyEntries = Array.isArray(payload.historyEntries) ? payload.historyEntries : [];
    historyEntries.forEach((entry) => {
      const year = String(entry.year || record.forYear || targetYear || state.selectedYear || getContextYear());
      const category = normalizePath(entry.category || 'transport');
      const id = normalizePath(entry.id || record.approvalId || 'change');
      const histRef = sref(`transportPricingHistory/${year}/${category}/${id}`).push();
      updates[P(`transportPricingHistory/${year}/${category}/${id}/${histRef.key}`)] = {
        action: entry.action || payload.configAction || 'approve',
        before: entry.before ?? null,
        after: entry.after ?? null,
        requestedAt: record.createdAt || null,
        requestedBy: record.recordedBy || '',
        ...approvalMeta,
      };
    });

    if (!Object.keys(updates).length) throw new Error('No transport pricing updates to apply.');
    await db.ref().update(updates);
    // Otherwise transportpayments.html / transportroutes.html would keep serving prices
    // cached before this approval landed, for anyone with the page already open.
    const yr = String(record.forYear || targetYear || '');
    if (yr && window.TransportPricing && typeof window.TransportPricing.clearCache === 'function') {
      window.TransportPricing.clearCache(yr);
    }
  }

  async function commitTransportPayment(record) {
    const studentKey = record.modulePayload?.studentKey;
    const paymentData = record.modulePayload?.payment;
    if (!studentKey || !paymentData) throw new Error('Missing transport payload.');

    const year = String(paymentData.year || new Date().getFullYear());
    const referenceCode = record.paymentReferenceCode || paymentData.reference || paymentData.ref;
    const updates = {};

    // Try scoped path first (schools/{id}/years/...), then legacy for Socrates
    const ledgerPaths = [
      scopedPath(`years/${year}/transportLedgers/${studentKey}/payments`),
      ...(isSocratesSchool() ? [`transportLedgers/${year}/${studentKey}/payments`] : []),
    ];

    let paymentKey = record.paymentRef || record.modulePayload?.paymentRef;
    let ledgerBaseUsed = null;

    if (!paymentKey && referenceCode) {
      for (const ledgerBase of ledgerPaths) {
        const ledgersSnap = await db.ref(ledgerBase).once('value').catch(() => ({ val: () => null }));
        const ledgerPayments = ledgersSnap.val() || {};
        for (const [key, payment] of Object.entries(ledgerPayments)) {
          if (payment && (payment.ref === referenceCode || payment.reference === referenceCode)) {
            paymentKey = key;
            ledgerBaseUsed = ledgerBase;
            break;
          }
        }
        if (paymentKey) break;
      }
    }
    if (paymentKey && !ledgerBaseUsed) {
      ledgerBaseUsed = ledgerPaths[0];
    }

    if (paymentKey && ledgerBaseUsed) {
      updates[`${ledgerBaseUsed}/${paymentKey}/approved`] = true;
      updates[`${ledgerBaseUsed}/${paymentKey}/approvedBy`] = actorEmail();
      updates[`${ledgerBaseUsed}/${paymentKey}/approvedAt`] = firebase.database.ServerValue.TIMESTAMP;
      // Clear from pendingApprovals queue (transportpayments uses this for status)
      updates[`${scopedPath(`pendingApprovals/transportPayments/${paymentKey}`)}`] = null;
      if (isSocratesSchool()) {
        updates[`pendingApprovals/transportPayments/${paymentKey}`] = null;
      }
    }

    // Also update transportPayments canonical path (used by transportpayments.html)
    const transportPaymentsBase = scopedPath(`years/${year}/transportPayments/${studentKey}`);
    const paySnap = await db.ref(transportPaymentsBase).once('value').catch(() => ({ val: () => null }));
    const existingPayments = paySnap.val() || {};
    for (const [key, p] of Object.entries(existingPayments)) {
      if (p && (p.ref === referenceCode || p.reference === referenceCode)) {
        updates[`${transportPaymentsBase}/${key}/approved`] = true;
        updates[`${transportPaymentsBase}/${key}/status`] = 'approved';
        updates[`${transportPaymentsBase}/${key}/approvedBy`] = actorEmail();
        updates[`${transportPaymentsBase}/${key}/approvedAt`] = firebase.database.ServerValue.TIMESTAMP;
        break;
      }
    }

    // Push to transport_payments (legacy/fallback path)
    const paymentsBase = scopedPath(`years/${year}/transport_payments/${studentKey}`);
    const pushRef = db.ref(paymentsBase).push();
    updates[`${paymentsBase}/${pushRef.key}`] = {
      ...paymentData,
      approved: true,
      approvedAt: firebase.database.ServerValue.TIMESTAMP,
      approvedBy: actorEmail(),
    };

    await db.ref().update(updates);
  }

  // Preform One finance requests (prefonefinance.html). Every change on that
  // page is queued here and only written when approved:
  //   payment           -> new payment on the learner
  //   editPayment       -> change one existing payment (only if it still
  //                        matches what the accountant saw when requesting)
  //   deleteAllPayments -> archive then remove the learner's payments (only if
  //                        they still match the count/total that was requested)
  //   expense           -> new Preform One expense
  async function commitPrefonePayment(record) {
    const payload = record.modulePayload || {};
    const action = payload.action || 'payment';
    const basePath = payload.basePath;
    const approvalId = record.approvalId || payload.approvalId;
    if (!basePath) throw new Error('Missing Preform One payload.');

    if (action === 'expense') {
      const expense = payload.expense;
      if (!expense || !Number(expense.amount)) throw new Error('Missing Preform One expense details.');
      const expensesRef = db.ref(`${basePath}/expenses`);
      const expenseRef = approvalId ? expensesRef.child(approvalId) : expensesRef.push();
      await expenseRef.transaction((current) => {
        if (current) return; // already saved by an earlier approval of this request
        return {
          ...expense,
          amount: Number(expense.amount),
          approvalId: approvalId || expenseRef.key,
          requestedBy: record.recordedBy || '',
          approvedAt: Date.now(),
          approvedBy: actorEmail(),
        };
      });
      return;
    }

    const admission = payload.admission;
    if (!admission) throw new Error('Missing Preform One learner.');
    const studentRef = db.ref(`${basePath}/students/${admission}`);

    if (action === 'editPayment') {
      const { paymentId, before = {}, after } = payload;
      if (!paymentId || !after) throw new Error('Missing Preform One edit details.');
      const paymentRef = studentRef.child(`payments/${paymentId}`);
      const snap = await paymentRef.once('value');
      const current = snap.val();
      if (!current) {
        throw new Error('This payment no longer exists. Reject this request and ask for a new one.');
      }
      const unchanged = Number(current.amount || 0) === Number(before.amount || 0)
        && String(current.date || '') === String(before.date || '');
      if (!unchanged) {
        throw new Error('This payment was changed after the edit was requested. Reject this request and ask for a new one.');
      }
      await paymentRef.update({
        amount: Number(after.amount),
        date: after.date || current.date || '',
        method: after.method || '',
        collector: after.collector || '',
        note: after.note || '',
        editedAt: Date.now(),
        editedBy: actorEmail(),
        editApprovalId: approvalId || '',
        editRequestedBy: record.recordedBy || '',
        previousValues: before,
      });
    } else if (action === 'deleteAllPayments') {
      const paymentsRef = studentRef.child('payments');
      const snap = await paymentsRef.once('value');
      const existing = snap.val() || {};
      const count = Object.keys(existing).length;
      const total = Object.values(existing).reduce((sum, p) => sum + Number(p?.amount || 0), 0);
      if (count !== Number(payload.expectedCount) || total !== Number(payload.expectedTotal)) {
        throw new Error(`Payments changed after this deletion was requested (now ${count} payments, ${formatCurrency(total)}). Reject this request and ask for a new one.`);
      }
      // Keep a copy so a mistaken deletion can be recovered.
      await db.ref(`${basePath}/deletedPayments/${admission}/${approvalId || Date.now()}`).set({
        payments: existing,
        count,
        total,
        requestedBy: record.recordedBy || '',
        deletedAt: Date.now(),
        deletedBy: actorEmail(),
      });
      await paymentsRef.remove();
    } else {
      const paymentData = payload.payment;
      if (!paymentData) throw new Error('Missing Preform One payment details.');
      // Keyed by the approval ID so one approval can only ever write one
      // payment, even if it is approved twice (two admins / two tabs).
      const paymentsRef = studentRef.child('payments');
      const paymentRef = approvalId ? paymentsRef.child(approvalId) : paymentsRef.push();
      const result = await paymentRef.transaction((current) => {
        if (current) return; // already saved by an earlier approval of this request
        return {
          ...paymentData,
          approvalId: approvalId || paymentRef.key,
          approvedAt: Date.now(),
          approvedBy: actorEmail(),
        };
      });
      if (!result.committed) {
        console.warn('Approvals: Preform One payment already saved for approval', approvalId);
      }
    }
    await studentRef.update({
      updatedAt: firebase.database.ServerValue.TIMESTAMP,
    });
  }

  async function commitGraduationPayment(record) {
    const year = Number(record.modulePayload?.year);
    const admission = record.modulePayload?.admission;
    const paymentData = record.modulePayload?.payment;
    if (!year || !admission || !paymentData) throw new Error('Missing graduation payload.');

    const gradBase = scopedPath(`graduation/${year}`);
    const ref = db.ref(`${gradBase}/payments`).push();
    const paymentId = ref.key;
    await ref.set({
      ...paymentData,
      year,
      graduationYear: year,
      receiptRefId: paymentId,
      approvedAt: firebase.database.ServerValue.TIMESTAMP,
      approvedBy: actorEmail(),
    });

    await db.ref(`${gradBase}/students/${admission}`).transaction((stu) => {
      if (!stu) return stu;
      const paid = Number(stu.paid || 0) + Number(paymentData.amount || 0);
      const expected = Number(stu.expectedFee || record.totalRequired || 0);
      let status = stu.status || 'unpaid';
      if (expected > 0) {
        if (paid >= expected) status = 'paid';
        else if (paid > 0 && paid < expected) status = 'partial';
        else status = 'unpaid';
      }
      return {
        ...stu,
        paid,
        status,
        lastPaymentAt: firebase.database.ServerValue.TIMESTAMP,
      };
    });

    const note = paymentData.note || `Graduation ${year}`;
    await db.ref(`receipts/${admission}/${year}/${paymentId}`).set({
      type: 'graduation',
      amount: Number(paymentData.amount || 0),
      method: paymentData.method,
      note,
      reference: paymentData.reference || null,
      recordedBy: actorEmail(),
      timestamp: firebase.database.ServerValue.TIMESTAMP,
      graduationYear: year,
      _src: `${gradBase}/payments/${paymentId}`,
    });

    await db.ref(`${gradBase}/audits`).push({
      actor: actorEmail(),
      action: 'payment:approve',
      refType: 'payment',
      refId: paymentId,
      after: {
        admissionNo: admission,
        amount: paymentData.amount,
        method: paymentData.method,
        note,
        reference: paymentData.reference || null,
      },
      at: firebase.database.ServerValue.TIMESTAMP,
    });
  }

  async function commitFridayPayment(record) {
    const fridayId = record.modulePayload?.fridayId;
    const studentId = record.modulePayload?.studentId;
    const entryUpdate = record.modulePayload?.entryUpdate;
    if (!fridayId || !studentId || !entryUpdate) throw new Error('Missing Friday payment payload.');

    await db.ref(`fridayMoney/${fridayId}/${studentId}`).update({
      ...entryUpdate,
      approvedBy: actorEmail(),
      approvedAt: firebase.database.ServerValue.TIMESTAMP,
    });
  }

  async function moveApprovalToHistory(record, finalStatus, lockedSchoolIdArg) {
    const approvalId = record.approvalId;
    if (!approvalId) throw new Error('Missing approvalId');
    const pendingPath = resolvePendingRecordPath(record);
    const resolvedForYear = Number(record.forYear || record.academicYear || state.selectedYear || getContextYear());
    const year = Number.isFinite(resolvedForYear) ? resolvedForYear : Number(state.selectedYear || getContextYear());
    const stamp = Number(record.datePaid || record.createdAt || Date.now());
    const date = new Date(stamp);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const historyPath = `approvalsHistory/${year}/${month}/${approvalId}`;

    const payload = {
      ...record,
      forYear: Number.isFinite(resolvedForYear) ? resolvedForYear : undefined,
      status: 'completed',
      finalStatus,
      approvedBy: actorEmail(),
      approvedAt: firebase.database.ServerValue.TIMESTAMP,
    };

    // Accept a school id captured at the START of the caller's approval flow
    // rather than always re-resolving ambient P()/shouldUseScopedShadow here.
    // The caller may have just awaited a multi-step commit (e.g. an
    // admission approval); if the browser's active-school context drifted
    // during that await, filing this history entry under the NOW-current
    // school instead of the school this approval was actually processed for
    // silently splits one approval's writes across two schools' data.
    const lockedSchoolId = lockedSchoolIdArg || resolveSchoolId();
    const lockedIsSocrates = normalizeSchoolIdForAccess(lockedSchoolId) === 'socrates-school'
      || normalizeSchoolIdForAccess(lockedSchoolId) === 'default';
    const lockedP = (subPath) => {
      const trimmed = normalizePath(subPath);
      if (!lockedSchoolId || lockedIsSocrates) return trimmed;
      return `schools/${lockedSchoolId}/${trimmed}`;
    };
    const lockedScopedPath = (subPath) => {
      const trimmed = normalizePath(subPath);
      if (!lockedSchoolId) return trimmed;
      return `schools/${lockedSchoolId}/${trimmed}`;
    };
    const lockedShouldUseScopedShadow = (subPath) => lockedIsSocrates && lockedScopedPath(subPath) !== lockedP(subPath);

    const updates = {};
    updates[lockedP(pendingPath || `approvalsPending/${approvalId}`)] = null;
    updates[lockedP(historyPath)] = payload;
    if (lockedShouldUseScopedShadow('approvalsPending')) {
      updates[`${lockedScopedPath(pendingPath || `approvalsPending/${approvalId}`)}`] = null;
    }
    await firebase.database().ref().update(updates);
  }

  function splitStudentName(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return { firstName: '', middleName: '', lastName: '' };
    if (parts.length === 1) return { firstName: parts[0], middleName: '', lastName: parts[0] };
    return {
      firstName: parts[0],
      middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
      lastName: parts[parts.length - 1]
    };
  }

  async function repairApprovedAdmissionRecords(entries = []) {
    const approvedAdmissions = entries.filter((entry) => (
      entry &&
      entry.sourceModule === 'admission' &&
      String(entry.finalStatus || entry.status || '').toLowerCase() !== 'rejected'
    ));
    if (!approvedAdmissions.length) return;

    const updates = {};
    for (const entry of approvedAdmissions) {
      const year = String(entry.forYear || entry.academicYear || entry.modulePayload?.year || state.selectedYear || getContextYear());
      const admissionNumber = entry.studentAdm || entry.admissionNumber || entry.modulePayload?.admissionNumber || '';
      const studentKey =
        entry.modulePayload?.reservedStudentKey ||
        entry.modulePayload?.studentKey ||
        entry.studentKey ||
        toFirebaseKeySegment(admissionNumber) ||
        toFirebaseKeySegment(entry.approvalId);
      if (!studentKey) continue;

      const existingSnap = await sref(`students/${studentKey}`).once('value').catch(() => null);
      // Only fill gaps on a student record that already exists under THIS
      // school. Never fabricate a brand-new one from an approvalsHistory
      // entry alone - a history entry can end up filed under the wrong
      // school (see the commitAdmissionApproval school-lock fix above), and
      // this repair previously took that as license to create a duplicate
      // stub of another school's student here.
      if (!existingSnap || !existingSnap.exists()) continue;
      const existing = existingSnap.val() || {};
      const names = splitStudentName(entry.studentName || existing.fullName || '');
      const approvedAt = Number(entry.approvedAt || entry.datePaid || entry.createdAt || Date.now());
      const registrationDate = new Date(approvedAt).toISOString().slice(0, 10);
      const className = existing.classLevel || existing.className || entry.className || '';

      if (!existing.firstName && names.firstName) updates[P(`students/${studentKey}/firstName`)] = names.firstName;
      if (!existing.middleName && names.middleName) updates[P(`students/${studentKey}/middleName`)] = names.middleName;
      if (!existing.lastName && names.lastName) updates[P(`students/${studentKey}/lastName`)] = names.lastName;
      if (!existing.admissionNumber && admissionNumber) updates[P(`students/${studentKey}/admissionNumber`)] = admissionNumber;
      if (!existing.classLevel && className) updates[P(`students/${studentKey}/classLevel`)] = className;
      if (!existing.className && className) updates[P(`students/${studentKey}/className`)] = className;
      if (!existing.primaryParentContact && entry.parentContact) updates[P(`students/${studentKey}/primaryParentContact`)] = entry.parentContact;
      if (!existing.academicYear) updates[P(`students/${studentKey}/academicYear`)] = year;
      if (!existing.schoolId) updates[P(`students/${studentKey}/schoolId`)] = resolveSchoolId();
      if (!existing.status) updates[P(`students/${studentKey}/status`)] = 'active';
      if (!existing.createdAt) updates[P(`students/${studentKey}/createdAt`)] = approvedAt;
      if (!existing.registeredAt) updates[P(`students/${studentKey}/registeredAt`)] = approvedAt;
      if (!existing.dateRegistered) updates[P(`students/${studentKey}/dateRegistered`)] = registrationDate;
      if (!existing.dateOfRegistration) updates[P(`students/${studentKey}/dateOfRegistration`)] = registrationDate;
      if (!existing.admissionApprovedAt) updates[P(`students/${studentKey}/admissionApprovedAt`)] = approvedAt;
      if (!existing.admissionApprovedBy) updates[P(`students/${studentKey}/admissionApprovedBy`)] = entry.approvedBy || actorEmail();

      updates[P(`years/${year}/students/${studentKey}`)] = true;
      if (className) {
        const enrollmentPayload = {
          className,
          classLevel: className,
          admissionNumber: admissionNumber || existing.admissionNumber || studentKey,
          academicYear: Number(year),
          status: 'active',
          setBy: 'admission_history_repair',
          at: firebase.database.ServerValue.TIMESTAMP
        };
        updates[P(`enrollments/${year}/${studentKey}`)] = enrollmentPayload;
        updates[P(`years/${year}/enrollments/${studentKey}`)] = enrollmentPayload;
      }
    }

    if (Object.keys(updates).length) {
      await db.ref().update(updates);
      if (window.SomapFinance?._clearFinanceCaches) window.SomapFinance._clearFinanceCaches();
      console.info(`Approvals: repaired ${approvedAdmissions.length} approved admission roster record(s).`);
    }
  }

  async function loadHistorySnapshot() {
    const selectedYear = String(state.selectedYear || getContextYear());
    let snapshot = await sref(`approvalsHistory/${selectedYear}`).once('value');
    let tree = snapshot.val() || {};
    if (isSocratesSchool()) {
      const scopedSnap = await scopedRef(`approvalsHistory/${selectedYear}`).once('value');
      const scopedTree = scopedSnap.val() || {};
      tree = { ...scopedTree, ...tree };
    }
    const entries = [];

    Object.entries(tree || {}).forEach(([month, records]) => {
      Object.entries(records || {}).forEach(([key, value]) => {
        entries.push({
          approvalId: key,
          year: Number(selectedYear),
          month,
          forYear: Number(value?.forYear || value?.academicYear || value?.year || selectedYear),
          ...(value || {}),
        });
      });
    });

    entries.sort((a, b) => Number(b.approvedAt || b.datePaid || 0) - Number(a.approvedAt || a.datePaid || 0));

    state.historyEntries = entries;
    repairApprovedAdmissionRecords(entries).catch((err) => {
      console.warn('Approvals: admission roster repair failed', err?.message || err);
    });
    buildHistoryMonthOptionsForYear();
    renderHistory();
  }

  function buildHistoryMonthOptionsForYear() {
    const year = state.selectedYear;
    const months = new Set();
    state.historyEntries.forEach((entry) => {
      const entryYear = getRecordYearString(entry);
      if (!entryYear || entryYear !== year) return;
      if (!entry.month || !entry.year) return;
      const padded = String(entry.month).padStart(2, '0');
      months.add(`${entry.year}-${padded}`);
    });
    state.historyMonthOptions = Array.from(months).sort().reverse();
    populateHistoryMonthOptions();
  }

  function populateHistoryMonthOptions() {
    if (!els.historyMonth) return;
    const opts = ['<option value="">Latest 30 approvals</option>'];
    state.historyMonthOptions.forEach((ym) => {
      const [year, month] = ym.split('-');
      const label = `${monthName(Number(month) - 1)} ${year}`;
      opts.push(`<option value="${ym}">${label}</option>`);
    });
    els.historyMonth.innerHTML = opts.join('');
  }

  function renderHistory() {
    if (!els.historyList || !els.historyEmpty) return;
    const { historyEntries, historyFilterMonth, historyLimit } = state;
    const selectedEntries = historyEntries.filter((entry) => getRecordYearString(entry) === state.selectedYear);
    const filtered = historyFilterMonth
      ? selectedEntries.filter((entry) => `${entry.year}-${String(entry.month).padStart(2, '0')}` === historyFilterMonth)
      : selectedEntries.slice(0, historyLimit);

    if (!filtered.length) {
      els.historyEmpty.classList.remove('hidden');
      els.historyList.innerHTML = '';
      return;
    }

    els.historyEmpty.classList.add('hidden');
    const grouped = new Map();
    filtered.forEach((entry) => {
      const keyStamp = Number(entry.approvedAt || entry.datePaid || entry.createdAt || Date.now());
      const keyDate = new Date(keyStamp);
      const groupKey = keyDate.toISOString().slice(0, 10);
      if (!grouped.has(groupKey)) {
        grouped.set(groupKey, []);
      }
      grouped.get(groupKey).push(entry);
    });

    const html = Array.from(grouped.entries()).sort((a, b) => (a[0] > b[0] ? -1 : 1)).map(([date, rows]) => {
      const total = rows.reduce((sum, r) => sum + Number(r.amountPaidNow || 0), 0);
      const items = rows.map((r) => `
        <div class="history-row grid gap-3 md:grid-cols-[1.2fr_1fr_1fr]">
          <div>
            <p class="font-semibold text-slate-100">${r.studentName || '--'} <span class="text-xs text-slate-400">(${r.studentAdm || ''})</span></p>
            <p class="text-xs text-slate-400">By ${r.recordedBy || '--'} · Ref ${r.paymentReferenceCode || 'N/A'}</p>
          </div>
          <div>
            <p class="text-sm text-slate-300">${MODULE_LABELS[r.sourceModule] || r.sourceModule}</p>
            <p class="text-xs text-slate-500">Approved by ${(r.approvedBy || '').split('@')[0] || '--'}</p>
          </div>
          <div class="text-right">
            <p class="font-semibold text-emerald-200">${formatCurrency(r.amountPaidNow)}</p>
            <p class="text-xs text-slate-400">${formatDate(r.approvedAt)}</p>
          </div>
        </div>`).join('');

      return `
        <article class="history-group p-5">
          <header class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-600/30 pb-3">
            <div>
              <p class="text-xs uppercase tracking-[0.28em] text-slate-400/70">${formatDate(date)}</p>
              <p class="text-sm text-slate-300">Total Approved: <span class="font-semibold text-emerald-200">${formatCurrency(total)}</span></p>
            </div>
            <span class="pill pill-approved">${rows.length} approvals</span>
          </header>
          <div class="mt-3 divide-y divide-slate-700/30">${items}</div>
        </article>`;
    }).join('');

    els.historyList.innerHTML = html;
  }

  function monthName(index) {
    return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][index] || 'Month';
  }
  function recomputePendingSummaries() {
    const totals = {
      finance: { count: 0, amount: 0 },
      transport: { count: 0, amount: 0 },
      transportpricing: { count: 0, amount: 0 },
      prefonefinance: { count: 0, amount: 0 },
      graduation: { count: 0, amount: 0 },
      fridaymoney: { count: 0, amount: 0 },
      admission: { count: 0, amount: 0 },
    };

    state.pendingList.forEach((row) => {
      const bucket = totals[row.sourceModule];
      if (!bucket) return;
      bucket.count += 1;
      bucket.amount += Number(row.amountPaidNow || 0);
    });

    Object.entries(totals).forEach(([module, data]) => {
      state.summary[module].pendingAmount = data.amount;
      state.summary[module].pendingCount = data.count;
      const pendEl = els.summary[module]?.pending;
      if (pendEl) {
        pendEl.textContent = data.count
          ? (CONFIG_STYLE_MODULES.has(module) ? `${data.count} Pending` : `${data.count} Pending (${formatCurrency(data.amount)})`)
          : 'All Clear';
      }
    });
  }

  async function loadSummaries() {
    const selectedYear = String(state.selectedYear || getContextYear());
    if (state.summariesInFlight && state.summariesLoadedYear === selectedYear) {
      return state.summariesInFlight;
    }
    state.summariesLoadedYear = selectedYear;
    const token = state.summaryRefreshToken + 1;
    state.summaryRefreshToken = token;
    const runIfFresh = async (fn, timeoutMs = 5000) => {
      if (token !== state.summaryRefreshToken) return;
      await withTimeout(fn(), timeoutMs, null).catch((err) => {
        console.warn('Approvals: summary task failed', err);
      });
      await delay(120);
    };
    state.summariesInFlight = (async () => {
      await runIfFresh(computeFinanceSummary, 7000);
      await runIfFresh(computeTransportSummary, 4500);
      await runIfFresh(computeGraduationSummary, 4500);
      await runIfFresh(computeFridaySummary, 4500);
      await runIfFresh(computeAdmissionSummary, 4500);
      await runIfFresh(computePrefoneSummary, 4500);
    })().finally(() => {
      state.summariesInFlight = null;
    });
    await state.summariesInFlight;
  }

  async function readFinanceAggregateSummary(year) {
    const paths = [
      P(`financials/${year}/financeAggregates`),
      scopedPath(`financials/${year}/financeAggregates`),
    ];
    for (const path of [...new Set(paths)]) {
      try {
        const snap = await withTimeout(db.ref(path).once('value'), 1200, null);
        const raw = snap?.val?.();
        if (!raw) continue;
        const required = Number(raw.totalFeesExpected || raw.totalDue || 0);
        const approved = Number(raw.totalFeesCollected || raw.totalCollected || 0);
        const balance = Number(raw.totalFeesBalance || raw.totalOutstanding || Math.max(0, required - approved));
        if (required > 0 || approved > 0 || balance > 0) {
          return { required, approved, balance };
        }
      } catch (err) {
        console.warn('Approvals: finance aggregate read failed', path, err);
      }
    }
    return null;
  }

  async function computeFinanceSummary() {
    const cached = await readFinanceAggregateSummary(state.selectedYear);
    if (cached) updateSummaryCard('finance', cached);
    if (!window.SomapFinance || !window.SomapFinance.loadSchoolTotals) return;
    const totals = await withTimeout(window.SomapFinance.loadSchoolTotals(state.selectedYear), cached ? 4500 : 6500, null);
    if (!totals) return;
    const required = Number(totals?.due || 0);
    const approved = Number(totals?.collected || 0);
    const balance = Math.max(0, required - approved);
    if (required > 0 || approved > 0 || balance > 0) {
      updateSummaryCard('finance', { required, approved, balance });
    }
  }

  function computeTransportStatus(enrollment = {}, payments = []) {
    const amStop = enrollment.amStop || '';
    const pmStop = enrollment.pmStop || '';
    let expected = 0;
    let paid = 0;
    for (let month = 1; month <= 12; month += 1) {
      const monthExpected = window.TransportPricing
        ? window.TransportPricing.expectedForMonth(amStop, pmStop, month)
        : 0;
      expected += monthExpected;
      const monthPaid = payments.filter((p) => Number(p.month) === month)
        .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
      paid += monthPaid;
    }
    return { expected, paid };
  }

  async function computeTransportSummary() {
    const [enrollSnap, paymentsSnap] = await Promise.all([
      db.ref('transport_enrollments').once('value'),
      db.ref('transport_payments').once('value'),
    ]);
    const enrollments = enrollSnap.val() || {};
    const payments = paymentsSnap.val() || {};
    let required = 0;
    let approved = 0;

    Object.entries(enrollments).forEach(([studentId, enrollment]) => {
      const studentPayments = Object.values(payments[studentId] || {});
      const status = computeTransportStatus(enrollment, studentPayments);
      required += status.expected;
      approved += status.paid;
    });

    const balance = Math.max(0, required - approved - state.summary.transport.pendingAmount);
    updateSummaryCard('transport', { required, approved, balance });
  }

  async function detectPrefoneBasePath() {
    const year = normalizeYearValue(state.selectedYear || getContextYear());
    try {
      // Usual name first with a one-row read (the whole /schools tree is ~2 MB); the full scan stays as fallback.
      const usual = 'Socrates School Preform one';
      const probe = await db.ref(`/schools/${usual}/${year}/students`).limitToFirst(1).once('value').catch(() => null);
      if (probe && probe.exists()) return `/schools/${usual}/${year}`;
      const schoolsSnap = await db.ref('/schools').once('value');
      const schools = schoolsSnap.val() || {};
      let key = Object.keys(schools).find((k) => k === 'Socrates School Preform one');
      if (!key) {
        key = Object.keys(schools).find((k) => /pre\s*form\s*one/i.test(k));
      }
      if (!key) {
        key = Object.keys(schools).find((k) => /pre/i.test(k) && /one/i.test(k)) || 'Socrates School Preform one';
      }
      return `/schools/${key}/${year}`;
    } catch (err) {
      console.warn('Approvals: Preform one base detection failed, using default', err);
      return `/schools/Socrates School Preform one/${year}`;
    }
  }

  async function computePrefoneSummary() {
    // Same lookup as prefonefinance.html: the selected year's records, falling
    // back to the year-less path when that year has no learners.
    const basePath = await detectPrefoneBasePath();
    let snap = await db.ref(`${basePath}/students`).once('value');
    if (!snap.exists()) {
      const yearless = basePath.replace(/\/\d{4}$/, '');
      if (yearless !== basePath) snap = await db.ref(`${yearless}/students`).once('value');
    }
    const students = snap.val() || {};
    let required = 0;
    let approved = 0;

    Object.values(students).forEach((student) => {
      const fee = Number(student.totalFee || student.required || 0);
      required += fee;
      const payments = Object.values(student.payments || {});
      const paid = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
      approved += paid;
    });

    const balance = Math.max(0, required - approved - state.summary.prefonefinance.pendingAmount);
    updateSummaryCard('prefonefinance', { required, approved, balance });
  }

  function computeGraduationExpected(className, meta) {
    const high = Number(meta?.feePreunitAnd7 || 45000);
    const low = Number(meta?.feeOthers || 10000);
    const cls = (className || '').toLowerCase();
    if (!cls) return low;
    const tokens = ['preunit', 'pre-unit', 'pre unit', 'preparatory', 'class 7', 'std 7', 'grade 7'];
    if (tokens.some((token) => cls.includes(token))) return high;
    return low;
  }

  async function computeGraduationSummary() {
    const year = getContextYear();
    const gradBase = scopedPath(`graduation/${year}`);
    const [studentsSnap, metaSnap, paymentsSnap] = await Promise.all([
      db.ref(`${gradBase}/students`).once('value'),
      db.ref(`${gradBase}/meta`).once('value'),
      db.ref(`${gradBase}/payments`).once('value'),
    ]);
    const students = studentsSnap.val() || {};
    const meta = metaSnap.val() || {};
    const paymentTotals = {};
    Object.values(paymentsSnap.val() || {}).forEach((payment) => {
      const admission = String(payment?.admissionNo || payment?.admission || payment?.admNo || payment?.studentAdm || '').replace(/[.#$/[\]]/g, '_');
      if (!admission) return;
      const paymentYear = Number(payment?.year || payment?.academicYear || payment?.graduationYear || payment?.modulePayload?.year);
      if (Number.isFinite(paymentYear) && paymentYear > 1900 && String(paymentYear) !== String(year)) return;
      paymentTotals[admission] = Number(paymentTotals[admission] || 0) + Number(payment.amount || 0);
    });
    let required = 0;
    let approved = 0;

    Object.entries(students).forEach(([key, student]) => {
      const status = String(student?.status || '').trim().toLowerCase();
      if (!student || student.inactive === true || student.deleted === true || student.isDeleted === true || ['deleted', 'archived', 'removed', 'shifted', 'graduated'].includes(status)) return;
      const expected = Number(student.expectedFee != null ? student.expectedFee : computeGraduationExpected(student.class, meta));
      required += expected;
      const admission = String(student.admissionNo || student.admissionNumber || key || '').replace(/[.#$/[\]]/g, '_');
      approved += Number(paymentTotals[admission] || 0);
    });

    const balance = Math.max(0, required - approved - state.summary.graduation.pendingAmount);
    updateSummaryCard('graduation', { required, approved, balance });
  }

  async function computeFridaySummary() {
    const snap = await db.ref('fridayMoney').once('value');
    const moneyTree = snap.val() || {};
    const fridayIds = Object.keys(moneyTree).sort();
    if (!fridayIds.length) {
      updateSummaryCard('fridaymoney', { required: 0, approved: 0, balance: state.summary.fridaymoney.pendingAmount });
      return;
    }
    const latestId = fridayIds[fridayIds.length - 1];
    const entries = Object.values(moneyTree[latestId] || {});
    let paidCount = 0;
    let presentCount = 0;
    entries.forEach((entry) => {
      if (entry.attendance === 'present') presentCount += 1;
      if (entry.payment === 'paid') paidCount += 1;
    });
    const collected = paidCount * COST_PER_FRIDAY;
    const expected = presentCount * COST_PER_FRIDAY;
    const approved = collected;
    const pendingFromModule = Math.max(0, expected - approved);
    const pendingTotal = state.summary.fridaymoney.pendingAmount + pendingFromModule;
    updateSummaryCard('fridaymoney', { required: collected, approved, balance: pendingTotal });
  }

  async function computeAdmissionSummary() {
    const year = state.selectedYear || getContextYear();
    let tree = {};
    try {
      const snap = await sref(`approvalsHistory/${year}`).once('value');
      tree = snap.val() || {};
      if (isSocratesSchool()) {
        const hasEntries = tree && Object.keys(tree).length > 0;
        if (!hasEntries) {
          const scopedSnap = await scopedRef(`approvalsHistory/${year}`).once('value');
          tree = scopedSnap.val() || {};
        }
      }
    } catch (err) {
      console.warn('Approvals: admission summary load failed', err);
      tree = {};
    }
    let approved = 0;
    Object.values(tree || {}).forEach((records) => {
      Object.values(records || {}).forEach((entry) => {
        if (!entry || entry.sourceModule !== 'admission') return;
        approved += Number(entry.amountPaidNow || 0);
      });
    });
    const balance = Math.max(0, state.summary.admission.pendingAmount);
    updateSummaryCard('admission', { required: 0, approved, balance });
  }

  function updateSummaryCard(module, { required, approved, balance }) {
    const card = els.summary[module];
    if (!card) return;
    state.summary[module].required = required;
    state.summary[module].approved = approved;
    state.summary[module].balance = balance;
    if (card.required) card.required.textContent = formatCurrency(required);
    if (card.approved) card.approved.textContent = formatCurrency(approved);
    if (card.balance) card.balance.textContent = formatCurrency(balance);
  }

  async function approveMany(records = []) {
    const failures = [];
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      if (!record) continue;
      try {
        // processApproval already stamps the year, dedupes finance and writes ledgers
        // so we reuse it to keep behaviour identical to single approve.
        // eslint-disable-next-line no-await-in-loop
        await processApproval(record);
      } catch (err) {
        console.error('Approvals: bulk approve failed for', record?.approvalId || record, err);
        failures.push({ record, err });
      }
    }
    return {
      processedCount: records.length - failures.length,
      failureCount: failures.length,
      failures,
    };
  }

  function getPendingList() {
    return Array.isArray(state.pendingList) ? [...state.pendingList] : [];
  }

  // Expose a tiny public surface for helper scripts (bulk approve / duplicate cleaner)
  window.SomapApprovals = Object.assign(window.SomapApprovals || {}, {
    approveRecord: (record) => processApproval(record),
    approveMany,
    getPendingList,
    refresh: loadAllData,
    getSelectedYear: () => state.selectedYear,
  });

  function init() {
    attachListeners();
    window.SomapSpecialPlans.setAuthorizer(async (schoolId) => {
      if (schoolId !== resolveSchoolId() || !auth.currentUser) return false;
      return guardAccess(auth.currentUser);
    });
    document.getElementById('reviewSpecialPlans')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const counts = await window.SomapSpecialPlans.review(state.selectedYear);
        document.getElementById('specialPlanReviewResult').textContent = formatSpecialPlanCounts(counts);
        if (counts.queued) toast(`Special plan review: ${counts.queued} student(s) queued for approval.`, 'warning');
        else toast('Special plan review complete. No new breaches found.', 'success');
      } catch (err) { toast(err.message, 'danger'); }
      finally { button.disabled = false; }
    });
    auth.onAuthStateChanged(async (user) => {
      const allowed = await guardAccess(user);
      if (!allowed) return;
      state.user = user;
      await applyFeeYearDefault().catch((err) => console.warn('Approvals: fee-year default skipped', err));
      loadAllData();
    });
  }

  init();
})();
