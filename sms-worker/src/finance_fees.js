// The school's fee classes for a year, read from Finance (feesStructure/{year}), for the public
// Ada (/ada) and Fomu (/fj) pages. Read-only. Cached 5 minutes per Worker instance.
// It never fails the request: on any error or after timeoutMs it returns null and the page shows
// the built-in Ada table (shared/ada_fees.js) instead.
import { createFirebaseReader } from './firebase.js';

const TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // `${schoolId}|${year}` -> { at, value }

function cleanClass(node) {
  const rows = {};
  for (const [k, r] of Object.entries(node.installments || {})) {
    if (!r || typeof r !== 'object' || r.active === false) continue;
    const w = r.window || {};
    rows[k] = { amount: Number(r.amount) || 0, active: true, window: { from: [Number(w.from?.[0]) || 0, Number(w.from?.[1]) || 0], to: [Number(w.to?.[0]) || 0, Number(w.to?.[1]) || 0] } };
  }
  return { feePerYear: Number(node.feePerYear) || 0, planOptions: node.planOptions && typeof node.planOptions === 'object' ? node.planOptions : null, installments: Object.keys(rows).length ? rows : null };
}

export async function financeFees(env, schoolId, year, { timeoutMs = 1200, fb = null } = {}) {
  const y = Number(year);
  const sid = String(schoolId || '').trim();
  if (!Number.isInteger(y) || y < 2000 || !/^[a-z0-9-]{2,60}$/.test(sid)) return null;
  const key = `${sid}|${y}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const prefix = sid === 'socrates-school' ? '' : `schools/${sid}/`;
  const work = (async () => {
    const reader = fb || createFirebaseReader(env);
    const raw = await reader.get(`${prefix}feesStructure/${y}`);
    const classes = {};
    for (const [cls, node] of Object.entries(raw || {})) {
      if (!node || typeof node !== 'object' || node.active === false) continue;
      classes[cls] = cleanClass(node);
    }
    return { year: y, classes };
  })();
  let timer;
  try {
    const value = await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); })]);
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (_) {
    work.then((value) => cache.set(key, { at: Date.now(), value })).catch(() => {});
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function _resetFinanceFeesCache() { cache.clear(); }
