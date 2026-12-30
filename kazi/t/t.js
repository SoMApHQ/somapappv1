// Kazi ya likizo: the teacher's page. One personal link per teacher with all their papers.
// The teacher checks every question and its answer, can change answers, add accepted answers, remove questions,
// then presses Idhinisha (approve) or Rudisha (return, with a reason). After approval: results and written answers to mark.
(function () {
  'use strict';
  var P = new URLSearchParams(location.search);
  var K = String(P.get('k') || '').trim();
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var W = (LOCAL && P.get('w')) || 'https://somap-sms.somap.workers.dev';
  var app = document.getElementById('app');
  var D = null;
  var openIds = {};
  var busy = false;

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(v) {
    return esc(v).replace(/\{(\d+)\/(\d+)\}/g, '<span class="fr"><span>$1</span><span>$2</span></span>').replace(/☐/g, '<span class="blank">?</span>')
      .replace(/_{3,}/g, '<span class="line"></span>').replace(/\n/g, '<br>');
  }
  function picSrc(v) {
    if (!v) return '';
    if (/^pic:[A-Za-z0-9]{16,40}$/.test(v)) return W + '/kazi/pic?k=' + encodeURIComponent(K) + '&p=' + encodeURIComponent(v.slice(4));
    if (/^\s*<svg[\s>]/i.test(v)) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(/xmlns=/.test(v) ? v : v.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"'));
    return '';
  }
  function img(v, cls) { var s = picSrc(v); return s ? '<img class="' + (cls || 'fig') + '" src="' + esc(s) + '" alt="" loading="lazy" decoding="async">' : ''; }
  function api(method, path, body, tries) {
    tries = tries || 1;
    return fetch(W + path, { method: method, cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d.__status = r.status; return d; }); })
      .catch(function () {
        if (tries > 1) return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return api(method, path, body, tries - 1); });
        return { __status: 0, __offline: true, message: 'Hakuna mtandao. Jaribu tena.' };
      });
  }
  function toast(t, bad) {
    var el = document.getElementById('toast');
    el.textContent = t; el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toast.t); toast.t = setTimeout(function () { el.className = 'toast'; }, 3200);
  }
  function message(title, text) { app.innerHTML = '<section class="card lift center"><h2>' + esc(title) + '</h2><p class="lead">' + esc(text) + '</p></section>'; }

  var STATUS = { draft: ['Inasubiri', ''], waiting: ['Inasubiri ukaguzi wako', 'go'], approved: ['Umeidhinisha ✓', 'ok'], returned: ['Umeirudisha', 'bad'] };

  function answerOf(i) {
    if (i.type === 'parts') return i.parts.map(function (p, k) { return '<div class="pa"><b>' + (p.label ? fmt(p.label) : '(' + (k + 1) + ')') + '</b> → ' + answerOf(p) + '</div>'; }).join('');
    if (i.type === 'choice') { var o = (i.options || []).filter(function (x) { return String(x.key) === String(i.answer); })[0]; return '<b>' + esc(i.answer) + '</b>' + (o && o.text ? ' (' + fmt(o.text) + ')' : ''); }
    if (i.type === 'number') return '<b>' + esc(i.answer) + '</b>' + (i.unit ? ' ' + esc(i.unit) : '');
    if (i.type === 'list') return '<b>' + esc((i.answer || []).join(', ')) + '</b>' + (i.ordered ? ' <small>(kwa mpangilio huu)</small>' : '');
    return (i.accept || []).map(function (a) { return '<b>' + esc(a) + '</b>'; }).join(' <small>au</small> ');
  }
  function options(i) {
    if (!i.options) return '';
    return '<div class="opts">' + i.options.map(function (o) {
      return '<span class="o' + (String(o.key) === String(i.answer) ? ' right' : '') + '"><b>' + esc(o.key) + '</b> ' + (o.picture ? img(o.picture, 'opic') : '') + (o.text ? fmt(o.text) : '') + '</span>';
    }).join('') + '</div>';
  }

  function render() {
    var html = '<section class="card lift"><div class="eyebrow">Ukaguzi wa kazi za likizo</div><h2>Mwalimu ' + esc(D.teacher) + '</h2>' +
      (D.test ? '<p class="note gold">JARIBIO: hiki ni kiungo cha majaribio.</p>' : '') +
      '<p class="lead">Kagua kila swali na jibu lake. Unaweza kubadilisha jibu, kuongeza jibu jingine linalokubalika, au kuondoa swali. Ukiridhika bonyeza <b>Idhinisha</b>; kama kuna tatizo bonyeza <b>Rudisha</b> na uandike sababu.</p>' +
      '<div class="sum">' + D.papers.map(function (p) { var s = STATUS[p.status] || [p.status, '']; return '<a href="#p-' + esc(p.id) + '" class="chip ' + s[1] + '">' + esc(p.cls) + ' · ' + esc(p.subject) + '</a>'; }).join('') + '</div></section>';
    if (!D.papers.length) html += '<section class="card center"><p class="lead">Hakuna kazi ya kukagua kwa sasa.</p></section>';
    D.papers.forEach(function (p) {
      var s = STATUS[p.status] || [p.status, ''];
      var r = p.results;
      var open = openIds[p.id] != null ? openIds[p.id] : p.status !== 'approved';
      html += '<section class="card" id="p-' + esc(p.id) + '"><div class="ph"><div><div class="eyebrow">' + esc(p.cls) + '</div><h3>' + esc(p.subject) + '</h3><div class="muted">' +
        p.questions.filter(function (q) { return !q.removed; }).length + ' maswali · alama ' + p.totalMarks + '</div></div><span class="chip ' + s[1] + '">' + s[0] + '</span></div>' +
        (p.status === 'returned' && p.returnReason ? '<p class="note red">Sababu: ' + esc(p.returnReason) + '</p>' : '');
      if (r.waiting.length) {
        html += '<div class="box wait"><b>Majibu ya kuandika yanayosubiri alama zako (' + r.waiting.length + ')</b>' + r.waiting.map(function (w) {
          return '<div class="wrow"><span><b>' + esc(w.name) + '</b> · Swali ' + w.n + ': “' + esc(w.given) + '”</span><span class="markin"><input type="number" min="0" max="' + w.marks + '" step="0.5" inputmode="decimal" value="0" data-p="' + esc(p.id) + '" data-s="' + esc(w.studentId) + '" data-n="' + w.n + '"> / ' + w.marks +
            ' <button class="btn small" data-mark="1">Hifadhi</button></span></div>';
        }).join('') + '</div>';
      }
      if (r.started) {
        html += '<div class="box"><div class="stats"><div><b>' + r.finished + '</b><span>wamemaliza</span></div><div><b>' + r.started + '</b><span>wameanza</span></div><div><b>' + (r.average == null ? '–' : r.average + '%') + '</b><span>wastani</span></div></div>' +
          (r.hardest.length ? '<div class="muted">Maswali magumu zaidi: ' + r.hardest.map(function (h) { return 'Swali ' + h.n + ' (' + h.wrong + ' wamekosea)'; }).join(', ') + '</div>' : '') +
          (r.children.length ? '<details><summary>Alama za wanafunzi (' + r.children.length + ')</summary><ol class="kids">' + r.children.map(function (c) { return '<li>' + esc(c.name) + ' <b>' + c.score + '/' + c.total + '</b></li>'; }).join('') + '</ol></details>' : '') + '</div>';
      }
      if (p.parentNote) html += '<p class="note gold">' + fmt(p.parentNote) + '</p>';
      html += '<details class="qs" data-id="' + esc(p.id) + '"' + (open ? ' open' : '') + '><summary>Maswali na majibu</summary>' + p.questions.map(function (q) {
        var canAlt = ['text', 'fraction', 'time'].indexOf(q.input.type) >= 0 || (q.input.type === 'parts' && q.input.parts.some(function (x) { return ['text', 'fraction', 'time'].indexOf(x.type) >= 0; }));
        return '<div class="q' + (q.removed ? ' removed' : '') + '"><div class="qh"><span class="qn">' + q.n + '</span>' + (q.section ? '<span class="sec">' + esc(q.section) + '</span>' : '') + '<span class="mk">alama ' + q.marks + '</span></div>' +
          (q.passage ? '<details class="passage"><summary>Habari ya kusoma</summary>' + fmt(q.passage) + '</details>' : '') +
          '<div class="qt">' + fmt(q.text) + '</div>' + img(q.figure) + options(q.input) +
          '<div class="ans">Jibu: ' + answerOf(q.input) + '</div>' +
          (q.scheme ? '<div class="muted">Mwongozo: ' + fmt(q.scheme) + '</div>' : '') + (q.source ? '<div class="src">Chanzo: ' + esc(q.source) + '</div>' : '') +
          '<div class="acts" data-p="' + esc(p.id) + '" data-n="' + q.n + '">' +
          (q.removed ? '<button class="btn small" data-op="restore">Rudisha swali</button>' :
            '<button class="btn small" data-op="answer">Badilisha jibu</button>' + (canAlt ? '<button class="btn small" data-op="accept">Ongeza jibu jingine</button>' : '') + '<button class="btn small ghost" data-op="remove">Ondoa swali</button>') +
          '</div><div class="ed" hidden></div></div>';
      }).join('') + '</details>';
      html += '<div class="decide" data-p="' + esc(p.id) + '">' + (p.status === 'approved' ? '<p class="note green">Umeidhinisha kazi hii. Ukibadilisha jibu, alama za wanafunzi zinasahihishwa upya.</p>' :
        '<button class="btn primary" data-d="approve">Idhinisha</button><button class="btn" data-d="return">Rudisha</button>') +
        '<div class="why" hidden><textarea rows="3" placeholder="Andika sababu ya kurudisha (mf. swali la 4 lina jibu lisilo sahihi)"></textarea><button class="btn primary" data-d="send-return">Tuma sababu</button></div></div></section>';
    });
    app.innerHTML = html;
    wire();
  }

  function after(r, ok) {
    busy = false;
    if (r && r.ok) { D = r; render(); toast(ok); return true; }
    toast((r && r.message) || 'Imeshindikana. Jaribu tena.', true);
    return false;
  }

  function editor(box, p, q, op) {
    var i = q.input;
    var partSel = '';
    var parts = i.type === 'parts' ? i.parts : null;
    if (parts) partSel = '<select data-part>' + parts.map(function (x, k) { return op === 'accept' && ['text', 'fraction', 'time'].indexOf(x.type) < 0 ? '' : '<option value="' + k + '">' + esc(x.label || '(' + (k + 1) + ')') + '</option>'; }).join('') + '</select>';
    box.hidden = false;
    box.innerHTML = partSel + '<div data-field></div><div class="row"><button class="btn primary small" data-save>Hifadhi</button><button class="btn small ghost" data-cancel>Acha</button></div>';
    function field() {
      var target = parts ? parts[+(box.querySelector('[data-part]') || { value: 0 }).value] : i;
      var f = box.querySelector('[data-field]');
      if (op === 'answer' && target.type === 'choice') f.innerHTML = '<select data-v>' + target.options.map(function (o) { return '<option value="' + esc(o.key) + '"' + (String(o.key) === String(target.answer) ? ' selected' : '') + '>' + esc(o.key) + (o.text ? ' – ' + esc(o.text) : '') + '</option>'; }).join('') + '</select>';
      else f.innerHTML = '<input data-v placeholder="' + (op === 'accept' ? 'Jibu jingine linalokubalika' : target.type === 'list' ? 'mf. 3, 5, 7' : 'Jibu sahihi') + '" value="' + (op === 'answer' ? esc(target.type === 'list' ? (target.answer || []).join(', ') : target.type === 'number' ? target.answer : (target.accept || [])[0] || '') : '') + '">';
    }
    field();
    var ps = box.querySelector('[data-part]'); if (ps) ps.onchange = field;
    box.querySelector('[data-cancel]').onclick = function () { box.hidden = true; box.innerHTML = ''; };
    box.querySelector('[data-save]').onclick = function () {
      if (busy) return; busy = true;
      var body = { k: K, paperId: p, op: op, n: q.n, value: box.querySelector('[data-v]').value };
      if (ps) body.part = +ps.value;
      api('POST', '/kazi/t/edit', body).then(function (r) { after(r, 'Imehifadhiwa ✓'); });
    };
  }

  function wire() {
    app.querySelectorAll('details.qs').forEach(function (d) { d.ontoggle = function () { openIds[d.dataset.id] = d.open; }; });
    app.querySelectorAll('.acts button').forEach(function (b) {
      b.onclick = function () {
        var a = b.parentNode; var p = a.dataset.p; var n = +a.dataset.n; var op = b.dataset.op;
        var paper = D.papers.filter(function (x) { return x.id === p; })[0];
        var q = paper.questions.filter(function (x) { return x.n === n; })[0];
        if (op === 'remove' || op === 'restore') {
          if (op === 'remove' && !confirm('Ondoa swali la ' + n + '? Wanafunzi hawataliona.')) return;
          if (busy) return; busy = true;
          return api('POST', '/kazi/t/edit', { k: K, paperId: p, op: op, n: n }).then(function (r) { after(r, op === 'remove' ? 'Swali limeondolewa' : 'Swali limerudishwa'); });
        }
        editor(a.nextElementSibling, p, q, op);
      };
    });
    app.querySelectorAll('.decide').forEach(function (box) {
      var p = box.dataset.p;
      box.querySelectorAll('button[data-d]').forEach(function (b) {
        b.onclick = function () {
          var d = b.dataset.d;
          if (d === 'return') { box.querySelector('.why').hidden = false; box.querySelector('textarea').focus(); return; }
          if (busy) return;
          if (d === 'approve') {
            if (!confirm('Idhinisha kazi hii? Itatumwa kwa wazazi shule itakapobonyeza "Tuma kwa wazazi".')) return;
            busy = true; return api('POST', '/kazi/t/decide', { k: K, paperId: p, decision: 'approve' }).then(function (r) { after(r, 'Umeidhinisha. Asante!'); });
          }
          var why = box.querySelector('textarea').value.trim();
          if (why.length < 3) return toast('Andika sababu kwanza.', true);
          busy = true; api('POST', '/kazi/t/decide', { k: K, paperId: p, decision: 'return', reason: why }).then(function (r) { after(r, 'Imerudishwa na sababu yako.'); });
        };
      });
    });
    app.querySelectorAll('button[data-mark]').forEach(function (b) {
      b.onclick = function () {
        var inp = b.parentNode.querySelector('input');
        if (busy) return; busy = true;
        api('POST', '/kazi/t/mark', { k: K, paperId: inp.dataset.p, studentId: inp.dataset.s, n: +inp.dataset.n, got: Number(inp.value) }).then(function (r) { after(r, 'Alama zimehifadhiwa'); });
      };
    });
  }

  if (!/^[A-Za-z0-9]{14}$/.test(K)) return message('Kiungo si sahihi', 'Fungua kiungo kamili ulichotumiwa kwa SMS.');
  var get = function () { return api('GET', '/kazi/t?k=' + encodeURIComponent(K), null, 3); };
  (window.__ktReq ? window.__ktReq.then(function (d) { return d && (d.__offline || d.__status >= 500) ? get() : d; }) : get()).then(function (d) {
    if (d && d.__offline) return message('Hakuna mtandao', 'Washa data au WiFi, kisha fungua kiungo tena.');
    if (!d || !d.ok) return message('Kiungo hakipatikani', (d && d.message) || 'Wasiliana na shule.');
    D = d;
    document.getElementById('school').textContent = d.school || '';
    render();
  });
})();
