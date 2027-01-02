/* academic.html: the homework card ("Kazi ya likizo", with the practice banks and books) and "Maendeleo ya watoto" (Part A6).
 * The academic teacher opens academic.html?ak=<key> from the SMS the director sent. The key is kept on this phone
 * (and taken out of the address bar, so it is not shared by mistake). The Worker checks it on every call: still the
 * academic teacher of this year, this school only, Kazi routes only. A school admin signed in with Google sees the same cards.
 */
(function () {
  'use strict';
  var KEY_RE = /^[A-Za-z0-9]{14}$/;
  var STORE = 'somap.academicKey';
  var p = new URLSearchParams(location.search);
  var ak = p.get('ak');
  if (ak && KEY_RE.test(ak)) {
    try { localStorage.setItem(STORE, ak); } catch (_) {}
    p.delete('ak');
    try { history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p.toString() : '') + location.hash); } catch (_) {}
  } else {
    try { ak = localStorage.getItem(STORE) || ''; } catch (_) { ak = ''; }
    if (!KEY_RE.test(ak)) ak = '';
  }

  function schoolId() {
    try { if (window.SOMAP && typeof SOMAP.getSchoolId === 'function' && SOMAP.getSchoolId()) return SOMAP.getSchoolId(); } catch (_) {}
    return 'socrates-school';
  }
  var mounted = false;
  function mount(svc) {
    if (mounted || !window.SomapKaziCard || !window.SomapMaendeleoCard) return;
    mounted = true;
    var box = document.getElementById('kaziDesk'); if (box) box.hidden = false;
    var ctx = { svc: svc, schoolId: schoolId(), me: {} };
    window.SomapKaziCard.mount(ctx);
    window.SomapMaendeleoCard.mount(ctx);
    if (window.SomapExamCard) window.SomapExamCard.mount(ctx);
    if (window.SomapAcademicCalendar) window.SomapAcademicCalendar.mount(ctx);
  }
  window.SomapAcademicKazi = {
    hasKey: function () { return Boolean(ak); },
    /** With the academic link (no Google sign-in needed). */
    mountWithKey: function () { if (ak && window.SomapSms) mount(window.SomapSms.create({ academicKey: ak })); },
    /** A school admin signed in with Google: the Worker checks the role. */
    mountForAdmin: function () { if (window.SomapSms) mount(window.SomapSms.create()); },
    /** "This is not my phone": forget the key here. */
    forget: function () { try { localStorage.removeItem(STORE); } catch (_) {} ak = ''; },
  };
})();
