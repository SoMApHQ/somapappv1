/*
 * Staff payment forms (finance.html Record Payment, transportpayments.html Save Payment): before a payment is
 * saved, its bank reference is checked against every reference ever used (fees, transport, graduation;
 * approved or pending) and reserved, through the SMS Worker (POST /refs/reserve).
 *   SomapRefGuard.reserve({ studentKey, studentAdm, ref, module, amount, year })
 *     -> { ok: true }                         free (now reserved)
 *     -> { ok: false, message }               already used: do not save
 *     -> { ok: null, unchecked: true, error } the Worker could not be reached: staff may still save,
 *                                             and the payment is marked "not checked" for the Head of Finance.
 */
(function (root) {
  'use strict';
  const WORKER = () => (root.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev').replace(/\/+$/, '');
  async function reserve(p) {
    try {
      const auth = root.firebase && firebase.auth ? firebase.auth() : null;
      const user = auth && auth.currentUser;
      if (!user) return { ok: null, unchecked: true, error: 'not signed in' };
      const schoolId = (root.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || '';
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
      const r = await fetch(WORKER() + '/refs/reserve', {
        method: 'POST', signal: ctrl ? ctrl.signal : undefined,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await user.getIdToken() },
        body: JSON.stringify({ schoolId, ...p }),
      });
      if (timer) clearTimeout(timer);
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.ok === true) return { ok: true, ref: data.ref };
      if (r.ok && data.ok === false) return { ok: false, code: data.code, message: data.message || 'Namba hii ya kumbukumbu imeshatumika.' };
      return { ok: null, unchecked: true, error: data.message || 'HTTP ' + r.status };
    } catch (err) {
      return { ok: null, unchecked: true, error: String(err && err.message || err) };
    }
  }
  const UNCHECKED_CONFIRM = 'Mfumo wa kukagua namba ya kumbukumbu haupatikani sasa.\n\nUnaweza kuhifadhi, lakini malipo haya yataonyeshwa kwa Mkuu wa Fedha kama "REF HAIJAKAGULIWA".\n\nHifadhi hata hivyo?';
  root.SomapRefGuard = { reserve, UNCHECKED_CONFIRM, UNCHECKED_NOTE: '[REF HAIJAKAGULIWA] ' };
})(typeof window !== 'undefined' ? window : this);
