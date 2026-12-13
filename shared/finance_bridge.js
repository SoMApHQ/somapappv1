/*
 * Opens finance.html in a hidden frame so its own statement sync (js/statement_sync.js) uploads fresh
 * snapshots ("Taarifa ya malipo") with finance.html's exact figures, then closes it.
 *   SomapFinanceBridge.refresh({ year, only, timeoutMs }) -> { ok, saved }
 * finance.html selects its year in the shared year setting; while it runs, this page ignores that change
 * and puts its own year back afterwards, so the page the staff member is on never jumps to another year.
 */
(function (root) {
  'use strict';
  const YEAR_KEYS = ['somapSelectedYear', 'somapYearManualLock'];
  let suppress = 0;
  root.addEventListener('storage', (e) => { if (suppress && YEAR_KEYS.includes(e.key)) e.stopImmediatePropagation(); }, true);

  function base() {
    const p = location.pathname;
    const i = p.search(/\/(Todashboardhtml|smshtml|Tofinancehtml|workershtml)\//);
    return i >= 0 ? p.slice(0, i + 1) : p.replace(/[^/]*$/, '');
  }

  let cancelCurrent = null;
  /** Stops the run in progress (its promise resolves { ok: false, error: 'cancelled' }). */
  function cancel() { if (cancelCurrent) cancelCurrent(); }
  function refresh({ year, only, timeoutMs = 120000 } = {}) {
    return new Promise((resolve) => {
      const keep = YEAR_KEYS.map((k) => [k, localStorage.getItem(k)]);
      const keepSession = sessionStorage.getItem('somap_selected_year');
      suppress++;
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;width:1px;height:1px;left:-9999px;top:0;border:0;opacity:0';
      frame.setAttribute('aria-hidden', 'true');
      const q = new URLSearchParams({ year: String(year), statementSync: 'force' });
      if (only) q.set('only', only);
      frame.src = `${base()}finance.html?${q}`;
      let done = false;
      const finish = (result) => {
        if (done) return; done = true;
        cancelCurrent = null;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        frame.remove();
        keep.forEach(([k, v]) => { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); });
        if (keepSession === null) sessionStorage.removeItem('somap_selected_year'); else sessionStorage.setItem('somap_selected_year', keepSession);
        setTimeout(() => { suppress--; }, 500);
        resolve(result);
      };
      const onMsg = (e) => { if (e.origin === location.origin && e.source === frame.contentWindow && e.data && e.data.type === 'somap-statement-sync') finish(e.data); };
      window.addEventListener('message', onMsg);
      const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
      cancelCurrent = () => finish({ ok: false, error: 'cancelled' });
      document.body.appendChild(frame);
    });
  }
  root.SomapFinanceBridge = { refresh, cancel };
})(typeof window !== 'undefined' ? window : this);
