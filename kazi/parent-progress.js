/*
 * parent.html: "My progress" of the family's children, from the homework link (kazi/?k=).
 * Shown only on a phone where the family has opened its SMS link once (the link page remembers its key on this phone):
 * the marks live in the Worker and are given only to someone holding that family's own link.
 */
(function () {
  'use strict';
  var W = 'https://somap-sms.somap.workers.dev';
  var box = document.getElementById('kaziProgress');
  if (!box) return;
  var key = ''; try { key = localStorage.getItem('kazi:family') || ''; } catch (_) {}
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var css = '#kaziProgress .kp{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 14px}#kaziProgress a.kc{flex:1 1 220px;max-width:340px;display:flex;justify-content:space-between;align-items:center;gap:10px;background:#fff;border:1px solid rgba(201,154,46,.3);border-radius:18px;padding:12px 14px;text-decoration:none;color:#18213a;box-shadow:0 8px 22px rgba(10,26,63,.08)}' +
    '#kaziProgress .ke{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#c99a2e;font-weight:700}#kaziProgress .kn{font-weight:700;color:#0a1a3f}#kaziProgress .km{font-size:13px;color:#5d6680}#kaziProgress .kg{color:#c99a2e;font-size:24px}' +
    '#kaziProgress .kt{font-size:13.5px;color:#5d6680;background:#fff;border-radius:14px;padding:10px 12px;margin:0 0 14px;border:1px dashed rgba(201,154,46,.5)}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  if (!/^[A-Za-z0-9]{14}$/.test(key)) { box.innerHTML = '<div class="kt">📘 <b>Homework and progress:</b> open the homework link from the school\'s SMS once on this phone, and your child\'s progress will show here.</div>'; return; }
  function spark(v) {
    if (!v || v.length < 2) return '';
    var w = 70, h = 26, s = w / (v.length - 1);
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true"><polyline fill="none" stroke="#13306b" stroke-width="2" points="' + v.map(function (x, i) { return (i * s).toFixed(1) + ',' + (h - 2 - x / 100 * (h - 4)).toFixed(1); }).join(' ') + '"/></svg>';
  }
  fetch(W + '/kazi/c?k=' + encodeURIComponent(key), { cache: 'no-store' }).then(function (r) {
    if (r.status === 404) { try { localStorage.removeItem('kazi:family'); } catch (_) {} } // the link ended
    return r.ok ? r.json() : null;
  }).then(function (d) {
    if (!d || !d.ok) { box.innerHTML = ''; return; }
    if (!d.children || !d.children.length) return;
    box.innerHTML = '<div class="kp">' + d.children.map(function (c) {
      var p = c.progress || {};
      return '<a class="kc" href="kazi/?k=' + encodeURIComponent(key) + '&view=progress&c=' + encodeURIComponent(c.studentId) + '"><span><span class="ke">My progress</span><br><span class="kn">' + esc(c.name) + '</span><br><span class="km">' +
        (p.done ? p.done + ' done · average <b>' + p.average + '%</b>' : 'No work finished yet') + '</span></span><span>' + spark(p.spark) + ' <span class="kg">›</span></span></a>';
    }).join('') + '</div>';
  }).catch(function () { box.innerHTML = ''; });
})();
