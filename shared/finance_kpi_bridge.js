/* The school's money figures exactly as finance.html shows them (director, 1 Jan 2027: "follow finance.html, 2027 fees plus
 * the 2026 debt"). finance.html is not changed and its calculation is not copied: it is opened in a hidden frame, and when
 * its table, its carry-forward of last year's debt and its totals have stopped changing, its own figures are read:
 *   due (this year's fees + last year's debt), collected, outstanding, and carry = the part of "due" that is last year's debt
 *   (the sum of finance.html's "Carry Forward" of each pupil).
 * The last figures are kept (localStorage) so a page shows them at once; a fresh reading runs when the page is quiet.
 *   SomapFinanceKpi.cached(year) -> figures or null
 *   SomapFinanceKpi.refresh(year, { maxAgeMs }) -> Promise(figures)   (one reading at a time)
 */
(function () {
  'use strict';
  const me = document.currentScript;
  const BASE = me && me.src ? me.src.replace(/shared\/finance_kpi_bridge\.js.*$/, '') : '';
  const school = () => (window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || localStorage.getItem('somap.currentSchoolId') || 'socrates-school';
  const keyOf = (y) => `somap.financeKpi.${school()}.${y}`;
  const num = (el) => { if (!el) return NaN; const v = el.dataset && el.dataset.amount ? el.dataset.amount : el.textContent; const n = Number(String(v || '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : NaN; };
  const running = {};

  function cached(year) {
    try { const v = JSON.parse(localStorage.getItem(keyOf(year)) || 'null'); return v && v.year === String(year) ? v : null; } catch (_) { return null; }
  }

  function readFrame(doc, year) {
    const rows = Array.from(doc.querySelectorAll('#financeTable tbody tr')).filter((tr) => tr.children.length >= 10);
    if (!rows.length) return null;
    // The carry-forward pass marks every row (0 when there is no debt); until then the figures are not final.
    if (!rows.every((tr) => tr.dataset && tr.dataset.carryForwardYear)) return null;
    const due = num(doc.getElementById('totalDue')); const collected = num(doc.getElementById('totalCollected')); const outstanding = num(doc.getElementById('totalOutstanding'));
    if (![due, collected, outstanding].every(Number.isFinite)) return null;
    const carry = rows.reduce((t, tr) => t + (Number(tr.dataset.carryForward) || 0), 0);
    return { year: String(year), due, collected, outstanding, carry, carryYear: rows[0].dataset.carryForwardYear, students: rows.length };
  }

  function refresh(year, opts) {
    const y = String(year); const o = opts || {};
    const have = cached(y);
    if (have && o.maxAgeMs && Date.now() - have.at < o.maxAgeMs) return Promise.resolve(have);
    if (running[y]) return running[y];
    running[y] = new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
      f.style.cssText = 'position:absolute;width:1200px;height:800px;left:-10000px;top:0;border:0;visibility:hidden';
      f.src = `${BASE}finance.html?year=${encodeURIComponent(y)}`;
      let last = ''; let same = 0; const start = Date.now();
      const stop = (err, v) => { clearInterval(t); f.remove(); delete running[y]; if (err) reject(err); else resolve(v); };
      const t = setInterval(() => {
        let v = null;
        try { v = f.contentDocument && readFrame(f.contentDocument, y); } catch (_) { v = null; }
        if (Date.now() - start > (o.timeoutMs || 150000)) return stop(new Error('finance.html did not finish'));
        if (!v) { same = 0; last = ''; return; }
        const sig = JSON.stringify(v);
        if (sig === last) same++; else { same = 0; last = sig; }
        // Nothing changed for 4 seconds: finance.html has finished.
        if (same >= 4) { v.at = Date.now(); try { localStorage.setItem(keyOf(y), JSON.stringify(v)); } catch (_) {} stop(null, v); }
      }, 1000);
      document.body.appendChild(f);
    });
    return running[y];
  }

  window.SomapFinanceKpi = { cached, refresh };
})();
