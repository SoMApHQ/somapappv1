/*
 * SoMAp Exam Average Rules — the ONE place that decides which exam sittings
 * count toward an aggregate average (Midterm 1, End Term, Midterm 2, Annual).
 *
 * Raw marks are never touched. A rule only filters the list of exam records a
 * page has already collected for a window, BEFORE they are merged/averaged.
 * Every page that builds a window average (report form + parent/SMS links,
 * scoresheet, academic.html, Top Students) calls SomapExamRules.filterRecords,
 * so they can never disagree.
 *
 * Rules live at  academic/examAverageRules/{ruleId}   (scoped with SOMAP.P;
 * Socrates = legacy root). Shape (Phase 2 dashboard card writes the same shape):
 *   {
 *     id, schoolId, schoolName, year: '2026',
 *     aggregates: { annual: true, midterm1?, endterm?, midterm2? },
 *     scope: { type: 'school' | 'classes', classes: ['Class 4', ...], streams?: [...] },
 *     mode: 'all' | 'snapshot' | 'manual' | 'threshold',
 *        all       -> normal calculation (rule only documents the decision)
 *        snapshot  -> frozen per-class excluded list (threshold applied once, approved)
 *        manual    -> per-class excluded list picked by hand
 *        threshold -> live: drop sittings whose class mean < threshold
 *     threshold: 60,
 *     classes: { 'Class 4': { excluded: { 'drill-1::Feb': {label, month, mean} }, included: {...} } },
 *     startDate: 'YYYY-MM-DD' (inclusive), endDate: 'YYYY-MM-DD' (exclusive — from this
 *     date the rule is ignored and everything calculates normally again),
 *     status: 'active' | 'disabled', createdAt, createdBy, note
 *   }
 * A sitting key is `${examKey}::${MonthKey}`  e.g. 'monthly::Feb', 'regional-mock::May'.
 */
(function (global) {
  'use strict';

  const RULES_PATH = 'academic/examAverageRules';
  const AGGREGATES = ['midterm1', 'endterm', 'midterm2', 'annual'];
  const cache = new Map(); // schoolId -> Promise<rules[]>

  function todayIso(now) {
    const d = now instanceof Date ? now : new Date(now || Date.now());
    try {
      // School calendar is East Africa Time.
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch (_) {
      return d.toISOString().slice(0, 10);
    }
  }

  function classKey(label) {
    const raw = String(label || '').trim().replace(/\s*\([^)]*\)\s*$/, '');
    const up = raw.toUpperCase().replace(/[\s\-._]/g, '');
    const digits = up.match(/^(?:CLASS|GRADE|STD)?(\d+)$/);
    if (digits) return `CLASS${digits[1]}`;
    if (/^PRE?UNIT(CLASS)?$/.test(up)) return 'PREUNIT';
    return up;
  }

  function sittingKey(record) {
    return `${String(record?.examKey || '').trim().toLowerCase()}::${String(record?.monthKey || '').trim()}`;
  }

  function isActive(rule, ctx) {
    if (!rule || typeof rule !== 'object') return false;
    if (String(rule.status || 'active') !== 'active') return false;
    if (String(rule.year || '') !== String(ctx.year || '')) return false;
    // Strict: a school-tagged rule never applies when the page's school is unknown or different.
    if (rule.schoolId && String(rule.schoolId) !== String(ctx.schoolId || '')) return false;
    const agg = String(ctx.aggregate || '').toLowerCase();
    if (!rule.aggregates || !rule.aggregates[agg]) return false;
    const today = todayIso(ctx.now);
    if (rule.startDate && today < String(rule.startDate)) return false;
    if (rule.endDate && today >= String(rule.endDate)) return false;
    const scope = rule.scope || { type: 'school' };
    if (scope.type === 'classes') {
      const want = classKey(ctx.className);
      const list = Array.isArray(scope.classes) ? scope.classes : Object.values(scope.classes || {});
      if (!list.some((c) => classKey(c) === want)) return false;
    }
    if (Array.isArray(scope.streams) && scope.streams.length && ctx.stream) {
      const s = String(ctx.stream).trim().toUpperCase();
      if (!scope.streams.some((x) => String(x).trim().toUpperCase() === s)) return false;
    }
    return true;
  }

  function classBucket(rule, className) {
    const want = classKey(className);
    const hit = Object.entries(rule.classes || {}).find(([name]) => classKey(name) === want);
    return hit ? hit[1] : null;
  }

  function recordClassMean(record) {
    const A = global.SomapAcademicAnnual;
    const pcts = [];
    Object.values(record?.data || {}).forEach((subjects) => {
      const list = Object.values(subjects || {});
      const st = A ? A.studentPercentFrom(list) : null;
      if (st && st.attemptedCount > 0) pcts.push(st.pct);
    });
    return pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
  }

  /**
   * Filter collected exam records for an aggregate window.
   * records: [{ examKey, monthKey, data, ... }]
   * ctx: { rules, schoolId, year, className, stream, aggregate, now }
   * Returns { records, excluded: [{key, record}], rule } — records untouched when no rule applies.
   */
  function filterRecords(records, ctx) {
    const list = Array.isArray(records) ? records : [];
    const rules = (ctx && ctx.rules) || [];
    const rule = rules.find((r) => isActive(r, ctx || {}));
    if (!rule || rule.mode === 'all') return { records: list, excluded: [], rule: rule || null };
    const excluded = [];
    let keep;
    if (rule.mode === 'threshold') {
      const t = Number(rule.threshold);
      keep = (rec) => {
        const m = recordClassMean(rec);
        return !(Number.isFinite(t) && m !== null && m < t);
      };
    } else {
      const bucket = classBucket(rule, ctx.className);
      const ex = (bucket && bucket.excluded) || {};
      const exKeys = new Set(Object.keys(ex).map((k) => k.toLowerCase()));
      keep = (rec) => !exKeys.has(sittingKey(rec).toLowerCase());
    }
    const kept = list.filter((rec) => {
      const ok = keep(rec);
      if (!ok) excluded.push({ key: sittingKey(rec), record: rec });
      return ok;
    });
    if (excluded.length) {
      console.info('[ExamRules]', rule.id, ctx.className, ctx.aggregate, 'left out', excluded.map((e) => e.key));
    }
    return { records: kept, excluded, rule };
  }

  /**
   * Load the school's rules once per page. read(path) must resolve to the raw value
   * at that (already scoped) path, or null. Failures resolve to [] (normal calculation).
   */
  function loadRules({ schoolId, read }) {
    const key = String(schoolId || '');
    if (cache.has(key)) return cache.get(key);
    const pending = (async () => {
      try {
        const raw = await read(RULES_PATH);
        return Object.entries(raw || {}).map(([id, r]) => ({ id, ...(r || {}) }));
      } catch (err) {
        console.warn('[ExamRules] could not load rules', err?.message || err);
        return [];
      }
    })();
    cache.set(key, pending);
    return pending;
  }

  async function filterForWindow(records, ctx) {
    const agg = String(ctx?.aggregate || '').toLowerCase();
    if (!AGGREGATES.includes(agg)) return { records, excluded: [], rule: null };
    const rules = ctx.rules || (ctx.read ? await loadRules({ schoolId: ctx.schoolId, read: ctx.read }) : []);
    return filterRecords(records, { ...ctx, rules, aggregate: agg });
  }

  const api = { RULES_PATH, AGGREGATES, todayIso, classKey, sittingKey, isActive, recordClassMean, filterRecords, loadRules, filterForWindow, _cache: cache };
  global.SomapExamRules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
