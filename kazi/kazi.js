// Kazi ya likizo: the child's page. One link per family; the Worker marks. No Firebase, no login.
// The page only ever receives publicQuestions(): no answers until the school allows it after sending.
(function () {
  'use strict';
  var P = new URLSearchParams(location.search);
  var K = String(P.get('k') || '').trim();
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var W = (LOCAL && P.get('w')) || 'https://somap-sms.somap.workers.dev';
  var YOUNG = /^(Baby Class|Middle Class|Pre Unit Class|Class 1)$/;
  var WHOLE = /^Class [3-7]$/;
  var app = document.getElementById('app');
  var S = { data: null, child: null, paper: null, i: 0, answers: {}, dirty: false, saving: null, sending: false, saveState: '' };

  // ---------------------------------------------------------------- helpers
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(v) {
    return esc(v)
      .replace(/\{(\d+)\/(\d+)\}/g, '<span class="fr"><span>$1</span><span>$2</span></span>')
      .replace(/☐/g, '<span class="blank">?</span>')
      .replace(/_{3,}/g, '<span class="line"></span>')
      .replace(/\n/g, '<br>');
  }
  function picSrc(v) {
    if (!v) return '';
    if (/^pic:[A-Za-z0-9]{16,40}$/.test(v)) return W + '/kazi/pic?k=' + encodeURIComponent(K) + '&p=' + encodeURIComponent(v.slice(4));
    if (/^\s*<svg[\s>]/i.test(v)) {
      var svg = /xmlns=/.test(v) ? v : v.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }
    return '';
  }
  function img(v, cls) { var s = picSrc(v); return s ? '<img class="' + (cls || 'fig') + '" src="' + esc(s) + '" alt="" decoding="async">' : ''; }
  function api(method, path, body, tries) {
    tries = tries || 1;
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctl) ctl.abort(); }, 15000);
    return fetch(W + path, { method: method, cache: 'no-store', signal: ctl ? ctl.signal : undefined,
      headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { clearTimeout(t); return r.json().catch(function () { return {}; }).then(function (d) { d.__status = r.status; return d; }); })
      .catch(function (e) {
        clearTimeout(t);
        if (tries > 1) return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return api(method, path, body, tries - 1); });
        return { __status: 0, __offline: true, message: String(e && e.message || e) };
      });
  }
  function storeKey() { return 'kazi:' + K + ':' + S.child.studentId + ':' + S.paper.id; }
  function loadLocal() { try { return JSON.parse(localStorage.getItem(storeKey()) || 'null'); } catch (_) { return null; } }
  function saveLocal() { try { localStorage.setItem(storeKey(), JSON.stringify({ answers: S.answers, at: Date.now() })); } catch (_) {} }
  function clearLocal() { try { localStorage.removeItem(storeKey()); } catch (_) {} }
  function filled(v) { return Array.isArray(v) ? v.some(function (x) { return String(x || '').trim() !== ''; }) : String(v == null ? '' : v).trim() !== ''; }
  function answeredCount(paper, answers) { return paper.questions.filter(function (q) { return filled(answers[q.n]); }).length; }
  function setYoung(cls) { document.body.classList.toggle('young', YOUNG.test(cls || '')); }
  function scrollTop() { try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) { window.scrollTo(0, 0); } }

  function message(title, text) {
    app.innerHTML = '<section class="card lift center"><div class="big-ico">📘</div><h2>' + esc(title) + '</h2><p class="lead">' + esc(text) + '</p></section>';
  }

  // ---------------------------------------------------------------- load
  function start() {
    if (!/^[A-Za-z0-9]{14}$/.test(K)) return message('Kiungo si sahihi', 'Fungua kiungo kamili ulichotumiwa kwa SMS.');
    var get = function () { return api('GET', '/kazi/c?k=' + encodeURIComponent(K), null, 3); };
    var req = window.__kzReq ? window.__kzReq.then(function (d) { return d && (d.__offline || d.__status >= 500) ? get() : d; }) : get();
    req.then(function (d) {
      if (d && d.__offline) return message('Hakuna mtandao', 'Washa data au WiFi, kisha fungua kiungo tena.');
      if (!d || !d.ok) return message(d && d.__status === 429 ? 'Subiri kidogo' : 'Kiungo hakipatikani', (d && d.message) || 'Wasiliana na shule.');
      S.data = d;
      document.getElementById('school').textContent = d.school || '';
      if (!d.open) return message(d.why === 'STOPPED' ? 'Kazi imesimamishwa kwa muda' : 'Kazi bado haijafunguliwa', 'Shule itakujulisha. Tunza kiungo hiki.');
      home();
    });
  }
  function refresh() { return api('GET', '/kazi/c?k=' + encodeURIComponent(K), null, 2).then(function (d) { if (d && d.ok) S.data = d; return d; }); }

  // ---------------------------------------------------------------- home: children and their papers
  function paperStatus(c, p) {
    if (p.result) return '<span class="chip ok">' + p.result.score + ' / ' + p.result.total + '</span>';
    var local = null; try { local = JSON.parse(localStorage.getItem('kazi:' + K + ':' + c.studentId + ':' + p.id) || 'null'); } catch (_) {}
    var a = (local && local.answers) || p.draft || {};
    var n = answeredCount(p, a);
    return n ? '<span class="chip go">Inaendelea ' + n + '/' + p.questions.length + '</span>' : '<span class="chip">Anza</span>';
  }
  function home() {
    setYoung('');
    S.paper = null;
    var d = S.data;
    var kids = d.children.filter(function (c) { return c.papers.length; });
    var html = '<section class="card lift"><div class="eyebrow">Kazi ya likizo</div><h2>' + (d.children.length > 1 ? 'Chagua mtoto' : 'Habari ' + esc(d.children[0].name) + '!') + '</h2>' +
      '<p class="lead">Mtoto afanye mwenyewe. Akimaliza na kutuma, anapata alama papo hapo.</p>' +
      (d.closed ? '<p class="note red">Muda wa kazi umekwisha. Unaweza kuona matokeo tu.</p>' : d.closesAt ? '<p class="note">Mwisho: <b>' + esc(new Date(d.closesAt).toLocaleDateString('sw-TZ', { day: 'numeric', month: 'long', year: 'numeric' })) + '</b></p>' : '') + '</section>';
    if (!kids.length) html += '<section class="card center"><p class="lead">Kazi za darasa la mtoto wako bado hazijatolewa. Fungua kiungo hiki tena baadaye.</p></section>';
    d.children.forEach(function (c, ci) {
      if (!c.papers.length) return;
      html += '<section class="card"><div class="kid"><span class="avatar">' + esc((c.name || '?')[0]) + '</span><div><h3>' + esc(c.name) + '</h3><div class="muted">' + esc(c.cls) + '</div></div></div>';
      c.papers.forEach(function (p, pi) {
        html += '<button class="paper" data-c="' + ci + '" data-p="' + pi + '"><span><b>' + esc(p.subject) + '</b><small>' + p.questions.length + ' maswali · alama ' + p.totalMarks + '</small></span>' + paperStatus(c, p) + '</button>';
      });
      html += '</section>';
    });
    app.innerHTML = html;
    app.querySelectorAll('.paper').forEach(function (b) {
      b.onclick = function () { open(d.children[+b.dataset.c], d.children[+b.dataset.c].papers[+b.dataset.p]); };
    });
    scrollTop();
  }

  // ---------------------------------------------------------------- one paper
  function open(child, paper) {
    S.child = child; S.paper = paper; S.i = 0;
    setYoung(child.cls);
    if (paper.result) return result(paper.result);
    var local = loadLocal();
    S.answers = Object.assign({}, paper.draft || {}, (local && local.answers) || {});
    intro();
  }
  function intro() {
    var p = S.paper; var n = answeredCount(p, S.answers);
    var html = '<section class="card lift"><button class="back" id="bk">‹ Orodha</button><div class="eyebrow">' + esc(S.child.name) + ' · ' + esc(S.child.cls) + '</div><h2>' + esc(p.subject) + '</h2>' +
      '<p class="lead">' + p.questions.length + ' maswali · alama ' + p.totalMarks + '</p>' +
      (p.parentNote ? '<p class="note gold">👪 ' + fmt(p.parentNote) + '</p>' : '') +
      (p.instructions ? '<p class="note">' + fmt(p.instructions) + '</p>' : '') +
      '<button class="btn primary wide" id="go">' + (n ? 'Endelea (' + n + '/' + p.questions.length + ')' : 'Anza') + '</button></section>';
    if (p.notebook && p.notebook.length) {
      html += '<section class="card"><div class="eyebrow">Fanya kwenye daftari</div><p class="muted">Hizi hazina alama kwenye simu. Mtoto afanye kwenye daftari lake.</p>';
      p.notebook.forEach(function (x) { html += '<div class="nb">' + fmt(x.text) + img(x.figure) + '</div>'; });
      html += '</section>';
    }
    app.innerHTML = html;
    document.getElementById('bk').onclick = function () { flush(); home(); };
    document.getElementById('go').onclick = function () { var first = p.questions.findIndex(function (q) { return !filled(S.answers[q.n]); }); S.i = first < 0 ? 0 : first; question(); };
    scrollTop();
  }

  function setAnswer(n, v) { S.answers[n] = v; S.dirty = true; saveLocal(); scheduleSave(); }

  function widget(input, value, onChange, small) {
    var t = input.type;
    var wrap = document.createElement('div');
    wrap.className = 'w w-' + t + (small ? ' small' : '');
    if (t === 'choice') {
      var pics = (input.options || []).some(function (o) { return o.picture; });
      var tf = !pics && (input.options || []).length === 2 && (input.options || []).every(function (o) { return /^(true|false|kweli|si kweli|ndiyo|hapana)$/i.test(o.text || ''); });
      wrap.className += pics ? ' pics n' + input.options.length : tf ? ' tf' : '';
      (input.options || []).forEach(function (o) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'opt' + (String(value) === String(o.key) ? ' on' : '');
        b.innerHTML = (pics ? '' : '<span class="key">' + esc(o.key) + '</span>') + (o.picture ? img(o.picture, 'opic') : '') + (o.text ? '<span class="otext">' + fmt(o.text) + '</span>' : '');
        b.setAttribute('aria-pressed', String(value) === String(o.key) ? 'true' : 'false');
        b.onclick = function () { wrap.querySelectorAll('.opt').forEach(function (x) { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); }); b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); onChange(o.key); };
        wrap.appendChild(b);
      });
      return wrap;
    }
    if (t === 'fraction') {
      var m = String(value || '').match(/^\s*(?:(\d+)\s+)?(\d*)\s*\/\s*(\d*)\s*$/) || [];
      var whole = WHOLE.test(S.child.cls);
      wrap.innerHTML = (whole ? '<input class="ans whole" inputmode="numeric" aria-label="Namba nzima" placeholder=" " value="' + esc(m[1] || '') + '">' : '') +
        '<span class="frin"><input class="ans num" inputmode="numeric" aria-label="Juu" value="' + esc(m[2] || '') + '"><input class="ans den" inputmode="numeric" aria-label="Chini" value="' + esc(m[3] || '') + '"></span>' +
        (whole ? '<small class="hint">Namba nzima (kama ipo), kisha juu na chini.</small>' : '');
      var read = function () {
        var w = whole ? wrap.querySelector('.whole').value.trim() : '';
        var a = wrap.querySelector('.num').value.trim(), b = wrap.querySelector('.den').value.trim();
        onChange(a || b ? (w ? w + ' ' : '') + a + '/' + b : w);
      };
      wrap.querySelectorAll('input').forEach(function (x) { x.oninput = read; });
      return wrap;
    }
    var inp = document.createElement('input');
    inp.className = 'ans';
    inp.autocomplete = 'off'; inp.setAttribute('autocapitalize', 'off'); inp.spellcheck = false;
    inp.value = value == null ? '' : value;
    if (t === 'number') inp.inputMode = 'decimal';
    if (t === 'time') inp.placeholder = 'mf. 7:30';
    if (t === 'list') { inp.inputMode = 'text'; inp.placeholder = 'mf. 3, 5, 7'; }
    if (t === 'text') inp.placeholder = 'Andika jibu';
    inp.oninput = function () { onChange(inp.value); };
    inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
    wrap.appendChild(inp);
    if (input.unit) { var u = document.createElement('span'); u.className = 'unit'; u.textContent = input.unit; wrap.appendChild(u); }
    if (t === 'list') { var h = document.createElement('small'); h.className = 'hint'; h.textContent = 'Tenganisha namba kwa koma.'; wrap.appendChild(h); }
    return wrap;
  }

  function question() {
    var p = S.paper; var q = p.questions[S.i]; var total = p.questions.length;
    var pct = Math.round(((S.i + 1) / total) * 100);
    var prevPassage = S.i > 0 && p.questions[S.i - 1].passage === q.passage;
    app.innerHTML = '<section class="card lift q">' +
      '<div class="qtop"><button class="back" id="bk">‹ Orodha</button><span class="save" id="sv">' + esc(S.saveState) + '</span></div>' +
      '<div class="bar"><span style="width:' + pct + '%"></span></div>' +
      '<div class="qmeta"><span>Swali <b>' + (S.i + 1) + '</b> kati ya ' + total + '</span><span>alama ' + q.marks + '</span></div>' +
      (q.section ? '<div class="eyebrow">' + esc(q.section) + '</div>' : '') +
      (q.passage ? '<details class="passage"' + (prevPassage ? '' : ' open') + '><summary>Habari ya kusoma</summary><div>' + fmt(q.passage) + '</div></details>' : '') +
      '<div class="qtext">' + fmt(q.text) + '</div>' + img(q.figure) +
      '<div id="inp"></div>' +
      '<div class="nav"><button class="btn" id="pv"' + (S.i ? '' : ' disabled') + '>‹ Nyuma</button>' +
      (S.i < total - 1 ? '<button class="btn primary" id="nx">Mbele ›</button>' : '<button class="btn primary" id="nx">Angalia na utume</button>') + '</div>' +
      '<div class="dots">' + p.questions.map(function (x, i) { return '<button class="dot' + (i === S.i ? ' cur' : '') + (filled(S.answers[x.n]) ? ' done' : '') + '" data-i="' + i + '" aria-label="Swali ' + (i + 1) + '">' + (i + 1) + '</button>'; }).join('') + '</div>' +
      '</section>';
    var box = document.getElementById('inp');
    if (q.input.type === 'parts') {
      var cur = Array.isArray(S.answers[q.n]) ? S.answers[q.n].slice() : q.input.parts.map(function () { return ''; });
      q.input.parts.forEach(function (part, i) {
        var row = document.createElement('div');
        row.className = 'part';
        if (part.label) { var l = document.createElement('div'); l.className = 'plabel'; l.innerHTML = fmt(part.label); row.appendChild(l); }
        row.appendChild(widget(part, cur[i], function (v) { cur[i] = v; setAnswer(q.n, cur.slice()); markDot(); }, true));
        box.appendChild(row);
      });
    } else {
      box.appendChild(widget(q.input, S.answers[q.n], function (v) { setAnswer(q.n, v); markDot(); }));
    }
    function markDot() { var d = app.querySelector('.dot.cur'); if (d) d.classList.toggle('done', filled(S.answers[q.n])); }
    document.getElementById('bk').onclick = function () { flush(); home(); };
    document.getElementById('pv').onclick = function () { if (S.i) { S.i--; flush(); question(); } };
    document.getElementById('nx').onclick = function () { flush(); if (S.i < total - 1) { S.i++; question(); } else review(); };
    app.querySelectorAll('.dot').forEach(function (b) { b.onclick = function () { S.i = +b.dataset.i; flush(); question(); }; });
    scrollTop();
    var first = box.querySelector('input.ans');
    if (first && !first.value && !matchMedia('(pointer:coarse)').matches) first.focus();
  }

  // ---------------------------------------------------------------- saving
  var timer = null;
  function showSave(t) { S.saveState = t; var el = document.getElementById('sv'); if (el) el.textContent = t; }
  function scheduleSave() { clearTimeout(timer); showSave('…'); timer = setTimeout(flush, 2500); }
  function flush() {
    clearTimeout(timer);
    if (!S.dirty || !S.paper || S.paper.result) return Promise.resolve();
    S.dirty = false;
    var body = { k: K, studentId: S.child.studentId, paperId: S.paper.id, answers: S.answers };
    return api('POST', '/kazi/c/save', body).then(function (r) {
      if (r && r.ok) { S.paper.draft = JSON.parse(JSON.stringify(S.answers)); showSave('Imehifadhiwa ✓'); }
      else if (r && r.__offline) { S.dirty = true; showSave('Imehifadhiwa kwenye simu'); }
      else showSave('');
    });
  }
  window.addEventListener('online', function () { if (S.dirty) flush(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });

  // ---------------------------------------------------------------- review and send
  function review() {
    var p = S.paper;
    var empty = p.questions.filter(function (q) { return !filled(S.answers[q.n]); });
    app.innerHTML = '<section class="card lift"><button class="back" id="bk">‹ Rudi kwenye maswali</button><div class="eyebrow">Kabla ya kutuma</div><h2>' + esc(p.subject) + '</h2>' +
      (empty.length ? '<p class="note red">Maswali <b>' + empty.length + '</b> bado hayana jibu. Gusa namba kuyajibu:</p>' : '<p class="note green">Maswali yote yamejibiwa. Vizuri!</p>') +
      '<div class="dots big">' + p.questions.map(function (q, i) { return '<button class="dot' + (filled(S.answers[q.n]) ? ' done' : ' empty') + '" data-i="' + i + '">' + (i + 1) + '</button>'; }).join('') + '</div>' +
      '<p class="muted">Ukishatuma, majibu hayabadiliki tena.</p>' +
      '<button class="btn primary wide" id="send">Tuma majibu</button><p class="err" id="err" hidden></p></section>';
    document.getElementById('bk').onclick = function () { question(); };
    app.querySelectorAll('.dot').forEach(function (b) { b.onclick = function () { S.i = +b.dataset.i; question(); }; });
    var btn = document.getElementById('send');
    btn.onclick = function () {
      if (S.sending) return;
      if (empty.length && !confirm('Maswali ' + empty.length + ' hayana jibu. Utume hivyo hivyo?')) return;
      S.sending = true; btn.disabled = true; btn.textContent = 'Inatuma…';
      clearTimeout(timer);
      api('POST', '/kazi/c/send', { k: K, studentId: S.child.studentId, paperId: p.id, answers: S.answers }, 3).then(function (r) {
        S.sending = false;
        if (r && r.ok && r.result) { p.result = r.result; p.draft = null; clearLocal(); return result(r.result); }
        btn.disabled = false; btn.textContent = 'Jaribu kutuma tena';
        var e = document.getElementById('err'); e.hidden = false;
        e.textContent = r && r.__offline ? 'Hakuna mtandao. Majibu yako yamehifadhiwa kwenye simu. Washa data kisha bonyeza tena.' : (r && r.message) || 'Imeshindikana. Jaribu tena.';
      });
    };
    scrollTop();
  }

  // ---------------------------------------------------------------- result
  function result(r) {
    var p = S.paper;
    var byN = {}; r.items.forEach(function (i) { byN[i.n] = i; });
    var ring = 'conic-gradient(var(--gold) ' + (r.percent * 3.6) + 'deg, #eee6d3 0)';
    var waiting = r.items.some(function (i) { return i.waiting; });
    var showAns = r.items.some(function (i) { return i.answer; });
    app.innerHTML = '<section class="card lift center result">' +
      '<div class="eyebrow">' + esc(S.child.name) + ' · ' + esc(p.subject) + '</div>' +
      '<div class="ring" style="background:' + ring + '"><div><b>' + r.score + '</b><span>kati ya ' + r.total + '</span></div></div>' +
      '<h2>' + esc(r.sentence) + '</h2><p class="lead">' + r.percent + '%</p>' +
      (r.practise && r.practise.length ? '<p class="note gold">Jizoeze zaidi: <b>' + r.practise.map(esc).join(', ') + '</b></p>' : '') +
      (waiting ? '<p class="note">⏳ Majibu ya kuandika yatakaguliwa na mwalimu; alama zinaweza kuongezeka.</p>' : '') +
      '<div class="marks">' + p.questions.map(function (q) {
        var it = byN[q.n] || { got: 0, marks: q.marks };
        var cls = it.waiting ? 'wait' : it.correct ? 'right' : it.got > 0 ? 'half' : 'wrong';
        return '<div class="mk ' + cls + '"><span class="n">' + q.n + '</span><span class="g">' + it.got + '/' + it.marks + '</span>' + (it.answer ? '<span class="a">' + fmt(it.answer) + '</span>' : '') + '</div>';
      }).join('') + '</div>' +
      (showAns ? '' : '<p class="muted">Majibu sahihi yataonekana hapa baada ya kazi kufungwa.</p>') +
      '<div class="nav"><button class="btn" id="bk">‹ Orodha</button><button class="btn primary" id="pr">Chapisha</button></div></section>';
    document.getElementById('bk').onclick = function () { refresh().then(home); };
    document.getElementById('pr').onclick = function () { window.print(); };
    scrollTop();
  }

  start();
})();
