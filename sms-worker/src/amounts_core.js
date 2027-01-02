// Parents' amounts kept up to date by the Worker itself (director, 2 Jan 2027). Pure: no network, no database.
//
// finance.html is the truth and is never changed. The Worker starts from finance.html's own last copy of a child (st_snapshots).
// It rebuilds the child from the raw Finance data with finance.html's own functions (finance_engine.gen.js) and must first reproduce
// that copy EXACTLY with the copy's own payments. Only then are today's payments put in. When it cannot reproduce it (class, plan,
// discount or fee changed, or a case the shared code does not know), nothing is guessed: the child "needs finance.html".
import { buildFinanceStudents, computeStudentFinancials, decorateStudentsWithDeadlineExtensions, onPage } from './finance_engine.gen.js';

const EAT = 3 * 3600 * 1000; // Tanzania, no summer time
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round = (v) => Math.round(num(v));
const iso = (ms) => { const d = new Date(num(ms) + EAT); return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : ''; };
const firstName = (n) => { const w = String(n || '').trim().split(/\s+/)[0] || ''; return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); };
const has = (o) => Boolean(o && typeof o === 'object' && Object.keys(o).length);

/**
 * finance.html runs in a browser on Tanzania time; a Worker runs on UTC. Inside fn the clock shows Tanzania's wall time, so
 * every date the Finance code builds and compares is the same day and hour; results are moved back by 3 hours afterwards.
 * fn is synchronous: nothing else can run while the clock is moved.
 */
function onTanzaniaClock(schoolId, year, now, fn) {
  const shift = -new Date(now).getTimezoneOffset() * 60000 - EAT; // 0 on a computer that is on Tanzania time, -3 h on UTC
  const real = Date.now;
  Date.now = () => now - shift;
  try { return onPage({ schoolId, year }, () => fn(shift)); } finally { Date.now = real; }
}

/** One child as finance.html builds it. raw: see RAW in amounts.js. null = finance.html does not list this child in this year. */
function build(raw, id, year, shift) {
  const one = (node) => (node && node[id] != null ? { [id]: node[id] } : {});
  const base = raw.student; if (!base) return null;
  const adm = String(base.admissionNumber || base.admissionNo || '').trim();
  const keep = (node) => { const o = {}; for (const [k, v] of Object.entries(node || {})) if (k === id || (adm && (k === adm || String((v && (v.admissionNumber || v.admissionNo)) || '').trim() === adm))) o[k] = v; return o; };
  const overrides = one(raw.overrides); const sp = (raw.studentPlans || {})[id];
  if (sp && (sp.planId || sp.id)) overrides[id] = { ...(overrides[id] || {}), planId: sp.planId || sp.id };
  const built = buildFinanceStudents({ [id]: base }, keep(raw.anchor), keep(raw.enrollments), raw.classFees || {}, overrides,
    { ...(raw.plans || {}), ...(raw.financePlans || {}) }, raw.ledger ? { [id]: raw.ledger } : {}, one(raw.carryForward),
    { ...keep(raw.legacyFees), ...keep(raw.fees) }, {}, String(year));
  const st = built && built[id]; if (!st) return null;
  // Approved deadline extensions, exactly as finance.html attaches them; their dates are moved to the same clock as the schedule.
  const ext = {}; for (const k of new Set([id, adm])) if (k && has((raw.extensions || {})[k])) ext[k] = raw.extensions[k];
  decorateStudentsWithDeadlineExtensions({ [id]: st }, ext);
  st._deadlineExtensions = (st._deadlineExtensions || []).map((x) => { const o = { ...x }; for (const [k, v] of Object.entries(o)) if (/Ts$/.test(k) && Number(v) > 0) o[k] = Number(v) - shift; return o; });
  return st;
}
/** Same as finance.html's carry-forward: last year's balance on top of this year's fee. */
function withCarry(st, carry) {
  const existing = Math.max(0, num(st.carryAmount)); const add = Math.max(0, carry - existing); const fee = Math.max(0, num(st.feePerYear));
  const base = Math.max(0, num(st.baseFee ?? (fee > existing ? fee - existing : 0)));
  return add > 0 ? { ...st, baseFee: base, carryAmount: existing + add, feePerYear: Math.max(0, fee || base + existing) + add } : { ...st, carryAmount: existing };
}
function figures(st, year, shift, payments) {
  const f = computeStudentFinancials({ ...st, payments });
  const back = (ms) => (num(ms) ? num(ms) + shift : 0);
  const carry = Math.max(0, num(st.carryAmount)); const base = Math.max(0, num(st.baseFee || st.feePerYear));
  return {
    fee: round(Math.max(0, base + carry)), paid: round(f.paidAmount), balance: round(f.balance), credit: round(f.credit),
    carry: carry > 0 ? { amount: round(carry), fromYear: Number(year) - 1 } : null,
    debt: { value: round(f.periodDebtValue), overdue: Boolean(f.isOverdueDebt), label: f.periodDebtLabel, throughMs: back(f.overdueThroughTs),
      ext: f.extensionActive ? { untilMs: back(f.overdueThroughTs), coversMs: back(f.originalOverdueThroughTs || f.overdueThroughTs) } : null },
    items: (f.scheduleItems || []).map((it) => ({ label: it.label, amount: round(it.amount), carry: round(it.carryComponent), fromMs: back(it.fromTS), dueMs: back(it.toTS), paid: round(it.paidAllocated), status: it.status })),
  };
}
const payList = (payments, year) => Object.entries(payments || {}).filter(([, p]) => p).map(([pid, p]) => ({
  id: pid, amount: round(p.amount), ms: num(p.timestamp), date: iso(p.timestamp), ref: String(p.referenceCode || p.refCode || p.reference || '').slice(0, 60),
  method: String(p.method || '').slice(0, 40), paidBy: String(p.paidBy || '').slice(0, 80), approvedAt: num(p.approvedAt), approvedBy: String(p.approvedBy || '').slice(0, 120), module: 'finance', year: Number(year),
})).sort((a, b) => a.ms - b.ms);

/** What decides the schedule: these must be the same in finance.html's copy and in the rebuilt child. */
const frame = (x) => JSON.stringify([x.fee, x.carry && x.carry.amount, (x.items || []).map((i) => [i.label, i.amount, i.carry, i.fromMs, i.dueMs])]);
export const moneyOf = (x) => JSON.stringify([x.fee, x.paid, x.balance, x.credit, x.carry && x.carry.amount, x.debt && x.debt.value, Boolean(x.debt && x.debt.overdue), (x.debt && x.debt.throughMs) || 0, (x.debt && x.debt.ext) || null,
  (x.items || []).map((i) => [i.label, i.amount, i.carry, i.fromMs, i.dueMs, i.paid, i.status]), (x.payments || []).map((p) => [p.id, p.amount, p.ms])]);

/** A child's copy in the shape of js/statement_sync.js snapshotOf (without transport). */
function copyOf(st, prevBalance, year, shift) {
  const fullName = `${st.firstName || ''} ${st.middleName || ''} ${st.lastName || ''}`.replace(/\s+/g, ' ').trim();
  return { name: firstName(fullName), fullName, adm: String(st.admissionNumber || ''), cls: st.classLevel, plan: st.paymentPlan || '', phone: String(st.primaryParentContact || st.parentPhone || st.guardianPhone || st.contact || '').trim().slice(0, 120),
    ...figures(withCarry(st, Math.max(0, round(prevBalance))), year, shift, st.payments), payments: payList(st.payments, year) };
}
/** The whole copy from the raw data alone (tests only: in the job finance.html's own copy is always the start). */
export function freshCopy({ schoolId, raw, id, year, prevBalance, now }) {
  return onTanzaniaClock(schoolId, year, now, (shift) => { const st = build(raw, id, year, shift); return st ? copyOf(st, prevBalance, year, shift) : null; });
}

/** Last year's balance of a child from the raw data (what finance.html carries into the new year). */
export function balanceOf({ schoolId, raw, id, year, now }) {
  return onTanzaniaClock(schoolId, year, now, (shift) => { const st = build(raw, id, year, shift); return st ? figures(st, year, shift, st.payments).balance : 0; });
}

/**
 * old: finance.html's last copy of this child. raw: today's Finance data of the child. prevBalance: last year's balance today.
 * -> { ok: true, same, data } or { ok: false, why } (needs finance.html)
 */
export function bringUpToDate({ schoolId, old, raw, id, year, prevBalance, now }) {
  const no = (why) => ({ ok: false, why });
  if (!old || !Array.isArray(old.items)) return no('NO_COPY');
  if (!raw.student) return no('CHILD_NOT_FOUND');
  return onTanzaniaClock(schoolId, year, now, (shift) => {
    const st = build(raw, id, year, shift);
    if (!st) return no('NOT_IN_FINANCE');
    if (st.classLevel !== old.cls) return no('CLASS_CHANGED');
    if (String(st.paymentPlan || '') !== String(old.plan || '')) return no('PLAN_CHANGED');
    // 1) The proof: with the copy's own carry and payments the shared code must give the copy's own schedule.
    const oldCarry = num(old.carry && old.carry.amount);
    const stOld = withCarry(st, oldCarry);
    if (round(stOld.carryAmount) !== oldCarry) return no('CARRY_CHANGED');
    const oldPays = {}; (old.payments || []).forEach((p) => { oldPays[p.id] = { amount: p.amount, timestamp: p.ms }; });
    const again = figures(stOld, year, shift, oldPays);
    if (frame(again) !== frame(old)) return no('FEE_CHANGED');
    if (again.paid !== num(old.paid) || again.balance !== num(old.balance) || again.credit !== num(old.credit)) return no('NOT_REPRODUCED');
    if (again.items.some((it, i) => it.paid !== num(old.items[i].paid))) return no('NOT_REPRODUCED');
    // 2) Today's payments and today's carry. A child whose ledger became empty: finance.html then looks in the history.
    if (!has(st.payments) && (old.payments || []).length) return no('LEDGER_EMPTY');
    const data = { ...old, ...copyOf(st, prevBalance, year, shift) };
    return { ok: true, same: moneyOf(data) === moneyOf(old), data };
  });
}
