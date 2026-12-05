// Loaded first in <head>: start the family's fee request at once, while the rest of the page downloads.
// ada.js picks up window.__adaReq instead of asking again. Parents are busy: every second counts.
(function () {
  try {
    var p = new URLSearchParams(location.search);
    var key = String(p.get('k') || '').trim();
    if (!/^[A-Za-z0-9]{14}$/.test(key)) return;
    var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    var worker = (local && p.get('w')) || 'https://somap-sms.somap.workers.dev';
    window.__adaReq = fetch(worker + '/ada?k=' + encodeURIComponent(key), { cache: 'no-store' })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, data: data }; }); });
    window.__adaReq.catch(function () {}); // ada.js handles the failure
  } catch (_) { /* ada.js asks again */ }
}());
