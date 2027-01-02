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
  var AMPM = /^Class [4-7]$/; // 12-hour times are taught from Class 4: the am/pm buttons show for the whole class, never only where needed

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
      .then(function (r) { clearTimeout(t); return r.json().catch(function () { return {}; }).then(function (d) { d.__status = r.status; if (r.status === 503 && d.code === 'DB_RESTING') d.__resting = true; return d; }); })
      .catch(function (e) {
        clearTimeout(t);
        if (tries > 1) return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return api(method, path, body, tries - 1); });
        return { __status: 0, __offline: true, message: String(e && e.message || e) };
      });
  }
  function storeKey() { return 'kazi:' + K + ':' + S.child.studentId + ':' + S.paper.id; }
  function loadLocal() { try { return JSON.parse(localStorage.getItem(storeKey()) || 'null'); } catch (_) { return null; } }
  function saveLocal() { try { localStorage.setItem(storeKey(), JSON.stringify({ answers: S.answers, pos: S.i, at: Date.now() })); } catch (_) {} }
  function clearLocal() { try { localStorage.removeItem(storeKey()); } catch (_) {} }
  function filled(v) { return Array.isArray(v) ? v.some(function (x) { return String(x || '').trim() !== ''; }) : String(v == null ? '' : v).trim() !== ''; }
  function answeredCount(paper, answers) { return paper.questions.filter(function (q) { return filled(answers[q.n]); }).length; }
  function setYoung(cls) { document.body.classList.toggle('young', YOUNG.test(cls || '')); }
  function scrollTop() { try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) { window.scrollTo(0, 0); } }

  function restingNote() {
    if (document.getElementById('restNote')) return;
    document.body.insertAdjacentHTML('afterbegin', '<div id="restNote" style="background:#fff7d6;color:#5a4500;padding:10px 14px;text-align:center;font-size:15px">' +
      (S.resting === 'offline' ? 'No internet now. ' : 'SoMAp is resting for a short while. ') + 'Your answers are kept on this phone. Send them a little later.</div>');
  }
  function message(title, text) {
    app.innerHTML = '<section class="card lift center"><div class="big-ico">📘</div><h2>' + esc(title) + '</h2><p class="lead">' + esc(text) + '</p></section>';
  }

  // ---------------------------------------------------------------- load
  function start() {
    if (!/^[A-Za-z0-9]{14}$/.test(K)) return message('This link is not complete', 'Open the full link from the SMS.');
    var get = function () { return api('GET', '/kazi/c?k=' + encodeURIComponent(K), null, 3); };
    var req = window.__kzReq ? window.__kzReq.then(function (d) { return d && (d.__offline || d.__status >= 500) ? get() : d; }) : get();
    req.then(function (d) {
      // SoMAp resting (its database stopped for the day) or no network: the page this phone saw last, answers kept on the phone.
      if (d && (d.code === 'DB_RESTING' || d.__offline)) {
        var last = null; try { last = JSON.parse(localStorage.getItem('kazi:page:' + K) || 'null'); } catch (_) {}
        if (last && last.ok) { S.resting = d.code === 'DB_RESTING' ? 'resting' : 'offline'; d = last; }
        else if (d.code === 'DB_RESTING') return message('SoMAp is resting', 'Please open the link again a little later. Nothing is lost.');
      }
      if (d && d.__offline) return message('No internet', 'Turn on data or WiFi, then open the link again.');
      if (!d || !d.ok) return message(d && d.__status === 429 ? 'Please wait a little' : 'Link not found', (d && (d.messageEn || d.message)) || 'Please contact the school.');
      S.data = d;
      if (!S.resting) { try { localStorage.setItem('kazi:page:' + K, JSON.stringify(d)); } catch (_) {} }
      else restingNote();
      document.getElementById('school').textContent = d.school || '';
      // This phone remembers its family link, so the parent page (parent.html) can show "My progress" too.
      try { localStorage.setItem('kazi:family', K); } catch (_) {}
      if (!d.open) return message(d.why === 'STOPPED' ? 'Homework is paused for now' : 'Homework is not open yet', 'The school will tell you. Keep this link.');
      var q = new URLSearchParams(location.search);
      if (q.get('view') === 'progress') {
        var ci = d.children.map(function (c) { return c.studentId; }).indexOf(q.get('c'));
        if (ci >= 0) pickChild(ci);
        return progressView();
      }
      home();
    });
  }
  function refresh() { return api('GET', '/kazi/c?k=' + encodeURIComponent(K), null, 2).then(function (d) { if (d && d.ok) S.data = d; return d; }); }

  // ---------------------------------------------------------------- home: children and their papers
  function paperStatus(c, p) {
    if (p.result) return '<span class="chip ok">' + (p.result.scale ? Math.round(p.result.score * p.result.scale.factor) + ' / ' + p.result.scale.to : p.result.percent + '%') + '</span>';
    var local = null; try { local = JSON.parse(localStorage.getItem('kazi:' + K + ':' + c.studentId + ':' + p.id) || 'null'); } catch (_) {}
    var a = (local && local.answers) || p.draft || {};
    var n = answeredCount(p, a);
    return n ? '<span class="chip go">Started ' + n + '/' + p.questions.length + '</span>' : '<span class="chip">Start</span>';
  }
  // Homework that must be done (holiday now, weekend later) comes first, until it is sent; practice is below and always open.
  var KIND_WORD = { holiday: 'Holiday homework', weekend: 'Weekend homework', homework: 'Homework' };
  // The school's own words (Kazi card, Mipangilio ya shule); these only if the page has none.
  function wordFor(kind) { var k = kind === 'likizo' ? 'holiday' : kind; var W = (S.data && S.data.words) || {}; return W[k] || KIND_WORD[k] || W.homework || 'Homework'; }
  function kindWord(p) { return p.kindWord || wordFor(p.kind); }
  function dayOf(ms) { return new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long' }); }
  function mustDo(p) { return !p.result && !p.closed; }
  function paperRow(c, p, ci, pi) {
    var sub = p.questions.length + ' questions · ' + (p.scale ? 'marks out of ' + p.scale.to : p.totalMarks + ' marks');
    if (mustDo(p)) return '<button class="paper must" data-c="' + ci + '" data-p="' + pi + '"><span><b>' + esc(p.subject) + '</b><small>' + esc(kindWord(p)) + ' · ' + sub + '</small>' +
      (p.closesAt ? '<small class="due">Last day: <b>' + esc(dayOf(p.closesAt)) + '</b></small>' : '') + '</span>' + paperStatus(c, p) + '</button>';
    return '<button class="paper" data-c="' + ci + '" data-p="' + pi + '"><span><b>' + esc(p.subject) + '</b><small>' + esc(kindWord(p)) + ' · ' + (p.result ? sub : 'the time ended, not sent') + '</small></span>' +
      (p.result ? paperStatus(c, p) : '<span class="chip soft">Ended</span>') + '</button>';
  }
  function home() {
    setYoung('');
    S.paper = null;
    var d = S.data;
    var musts = 0; d.children.forEach(function (c) { musts += c.papers.filter(mustDo).length; });
    var html = '<section class="card lift"><div class="eyebrow">' + (musts ? 'Must do first' : 'Homework and practice') + '</div><h2>' + (d.children.length > 1 ? 'Choose a child' : d.children.length ? 'Hello ' + esc(d.children[0].name) + '!' : 'Hello!') + '</h2>' +
      '<p class="lead">' + (musts ? 'Finish the homework marked <b>Must do</b> before its last day. Let the child do it alone; the marks come at once after sending.' : 'Let the child do it alone. After sending, the marks come at once.') + '</p></section>';
    html += progressCard(d);
    if (!d.children.length) html += '<section class="card center"><p class="lead">There is no homework for this link yet. Open it again later.</p></section>';
    d.children.forEach(function (c, ci) {
      html += '<section class="card"><div class="kid"><span class="avatar">' + esc((c.name || '?')[0]) + '</span><div><h3>' + esc(c.name) + '</h3><div class="muted">' + esc(c.cls) + '</div></div></div>';
      if (!c.papers.length && !(c.practice || []).length) html += '<div class="paper wait"><span><b>Not ready yet</b><small>The teacher is still checking this homework. Open this link again later.</small></span><span class="chip soft">Soon</span></div>';
      var idx = c.papers.map(function (p, pi) { return pi; });
      var must = idx.filter(function (pi) { return mustDo(c.papers[pi]); }).sort(function (a, b) { return (c.papers[a].closesAt || 9e15) - (c.papers[b].closesAt || 9e15); });
      var done = idx.filter(function (pi) { return !mustDo(c.papers[pi]); });
      if (must.length) html += '<div class="mbox"><div class="eyebrow red">Must do (' + must.length + ')</div>' + must.map(function (pi) { return paperRow(c, c.papers[pi], ci, pi); }).join('') + '</div>';
      if (done.length) html += (must.length ? '<details class="dbox"><summary>Homework done (' + done.length + ')</summary>' : '<div class="dbox"><div class="eyebrow">Homework done</div>') +
        done.map(function (pi) { return paperRow(c, c.papers[pi], ci, pi); }).join('') + (must.length ? '</details>' : '</div>');
      html += practiceBlock(c, ci) + '</section>';
    });
    app.innerHTML = html;
    app.querySelectorAll('.paper[data-p]').forEach(function (b) {
      b.onclick = function () { open(d.children[+b.dataset.c], d.children[+b.dataset.c].papers[+b.dataset.p]); };
    });
    app.querySelectorAll('[data-bank]').forEach(function (b) {
      b.onclick = function () { var c = d.children[+b.dataset.c]; practiceHome(c, c.practice[+b.dataset.bank]); };
    });
    app.querySelectorAll('[data-pk]').forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); pickChild(+b.dataset.pk); home(); }; });
    var pg = document.getElementById('prog'); if (pg) pg.onclick = function () { progressView(); };
    scrollTop();
  }

  // ---------------------------------------------------------------- practice from the question bank (no SMS, any time)
  function practiceBlock(c, ci) {
    var list = c.practice || [];
    if (!list.length) return '';
    return '<div class="pbox"><div class="eyebrow">Practice</div><p class="muted">Short tests to learn more, as many as you want. Marked at once, with the right answers.</p>' +
      list.map(function (b, bi) {
        return '<button class="paper prac" data-c="' + ci + '" data-bank="' + bi + '"><span><b>' + esc(b.subject) + '</b><small>' + esc(b.cls) + (b.main ? '' : ' · revision') + ' · ' + b.count + ' questions' +
          (b.test ? ' · TEST' : '') + '</small></span>' + (b.done ? '<span class="chip ok">' + b.done + ' done · ' + b.average + '%</span>' : '<span class="chip go">Practise</span>') + '</button>';
      }).join('') + '</div>';
  }
  function topicOrder(b) {
    // First the topics where the child is weak (lowest mark first), then the ones not tried yet, then the rest.
    var weak = b.topics.filter(function (t) { return t.percent != null && t.percent < 60; }).sort(function (x, y) { return x.percent - y.percent; });
    var fresh = b.topics.filter(function (t) { return t.percent == null; });
    var good = b.topics.filter(function (t) { return t.percent != null && t.percent >= 60; });
    return { weak: weak, rest: fresh.concat(good) };
  }
  var KINDS = [['quiz', 'Quiz'], ['test', 'Test'], ['cat', 'CAT'], ['exam', 'Exam']];
  function practiceHome(c, b) {
    S.child = c; S.bank = b; S.paper = null;
    if (!S.kind) S.kind = 'quiz';
    if (!S.pick || S.pickBank !== b.bankId) { S.pick = {}; S.pickBank = b.bankId; }
    setYoung(c.cls);
    var L = b.lengths || { quiz: b.perTest || 10 };
    var o = topicOrder(b);
    var row = function (t) {
      var on = S.pick[t.id];
      return '<button class="paper tp' + (on ? ' on' : '') + '" data-t="' + esc(t.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span><b>' + (on ? '☑ ' : '☐ ') + esc(t.title) + '</b><small>' + (t.chapter ? esc(t.chapter) + ' · ' : '') + t.count + ' questions</small></span>' +
        (t.percent == null ? '<span class="chip soft">New</span>' : '<span class="chip ' + (t.percent >= 60 ? 'ok' : 'warn') + '">' + t.percent + '%</span>') + '</button>';
    };
    var chosen = Object.keys(S.pick).filter(function (k) { return S.pick[k]; });
    var html = '<section class="card lift"><button class="back" id="bk">‹ All homework</button><div class="eyebrow">Practice · ' + esc(c.name) + '</div><h2>' + esc(b.subject) + '</h2>' +
      '<p class="lead">' + esc(b.cls) + (b.main ? '' : ' (revision)') + '. Choose what to do, then the topics. New questions come first, then the ones you got wrong.' + (b.upTo ? ' The topics your class has reached so far are here; new ones open as your teacher reaches them.' : '') + '</p>' +
      '<div class="kinds" role="group" aria-label="Kind">' + (b.lengths ? KINDS.map(function (k) {
        return '<button class="kind' + (S.kind === k[0] ? ' on' : '') + '" data-kind="' + k[0] + '"><b>' + k[1] + '</b><small>' + (L[k[0]] || '') + ' questions</small></button>';
      }).join('') : '') + '</div>' +
      (b.open ? '<button class="btn primary wide" id="pcont">Continue the ' + esc(((KINDS.filter(function (k) { return k[0] === (b.open.kind || 'quiz'); })[0]) || KINDS[0])[1]) + ' you started</button>' : '') +
      '<button class="btn ' + (b.open ? '' : 'primary ') + 'wide" id="pall">📘 ' + (b.upTo ? 'All topics so far' : 'Whole book') + '</button>' +
      '<button class="btn wide" id="psel"' + (chosen.length ? '' : ' disabled') + '>' + (chosen.length ? '✔ Start: ' + chosen.length + ' topic' + (chosen.length > 1 ? 's' : '') + ' chosen' : 'Tap topics below to choose them') + '</button>' +
      '<div id="pfew" hidden></div><p class="err" id="perr" hidden></p></section>';
    if (o.weak.length) html += '<section class="card"><div class="eyebrow">Practise these first</div>' + o.weak.map(row).join('') + '</section>';
    html += '<section class="card"><div class="eyebrow">' + (o.weak.length ? 'Other topics' : 'Topics') + '</div>' + o.rest.map(row).join('') + '</section>';
    app.innerHTML = html;
    document.getElementById('bk').onclick = function () { refresh().then(home); };
    app.querySelectorAll('[data-kind]').forEach(function (x) { x.onclick = function () { S.kind = x.dataset.kind; practiceHome(c, b); }; });
    app.querySelectorAll('[data-t]').forEach(function (x) { x.onclick = function () { S.pick[x.dataset.t] = !S.pick[x.dataset.t]; var y = window.scrollY; practiceHome(c, b); window.scrollTo(0, y); }; });
    var cont = document.getElementById('pcont');
    if (cont) cont.onclick = function () { startPractice(c, b, { topics: String(b.open.topic).split(','), kind: b.open.kind || 'quiz' }, cont); };
    document.getElementById('pall').onclick = function () { startPractice(c, b, { topics: ['mix'], kind: S.kind }, this); };
    document.getElementById('psel').onclick = function () { if (chosen.length) startPractice(c, b, { topics: chosen, kind: S.kind }, this); };
    if (!S.keepTop) scrollTop(); S.keepTop = false;
  }
  function startPractice(c, b, choice, btn, accept) {
    if (S.starting) return; S.starting = true;
    var label = btn.innerHTML; btn.disabled = true; btn.textContent = 'Getting the questions…';
    var body = { k: K, studentId: c.studentId, bankId: b.bankId, topics: choice.topics, kind: choice.kind };
    if (accept) body.accept = true;
    api('POST', '/kazi/c/practice/start', body, 3).then(function (r) {
      S.starting = false; btn.disabled = false; btn.innerHTML = label;
      if (!r || !r.ok) {
        var e = document.getElementById('perr'); e.hidden = false;
        e.textContent = r && r.__resting ? 'SoMAp is resting for a short while. Please try again a little later.' : r && r.__offline ? 'No internet. Turn on data, then tap again.' : (r && (r.messageEn || r.message)) || 'It did not work. Please try again.';
        return;
      }
      if (r.tooFew) {
        // Too few questions: say so and offer the longest paper possible.
        var few = document.getElementById('pfew'); few.hidden = false;
        var name = ((KINDS.filter(function (k) { return k[0] === r.tooFew.kind; })[0]) || KINDS[0])[1];
        few.innerHTML = '<p class="note gold">A ' + esc(name) + ' has ' + r.tooFew.want + ' questions, but there are only <b>' + r.tooFew.available + '</b> for what you chose.</p>' +
          '<button class="btn primary wide" id="pfewgo">Start with ' + r.tooFew.available + ' questions</button>';
        document.getElementById('pfewgo').onclick = function () { startPractice(c, b, choice, this, true); };
        few.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      b.open = { id: r.practice.id, topic: r.practice.topic, kind: r.practice.practiceKind };
      S.child = c; S.bank = b; S.paper = r.practice; S.i = 0;
      var local = loadLocal();
      S.answers = (local && local.answers) || {};
      S.i = local && typeof local.pos === 'number' ? Math.max(0, Math.min(S.paper.questions.length - 1, local.pos)) : 0;
      question();
    });
  }
  function openPractice(c, id, then) {
    return api('GET', '/kazi/c/practice?k=' + encodeURIComponent(K) + '&s=' + encodeURIComponent(c.studentId) + '&id=' + encodeURIComponent(id), null, 2).then(function (r) {
      if (!r || !r.ok) return null;
      var p = r.practice; p.result = r.result; S.child = c; S.paper = p;
      return then ? then(p) : p;
    });
  }
  function goBack() {
    flush();
    if (S.paper && S.paper.practice && S.bank) return practiceHome(S.child, S.bank);
    home();
  }

  // ---------------------------------------------------------------- "My progress": this child's own work only
  function pickedIndex() {
    var d = S.data, n = d.children.length; if (!n) return -1;
    var i = S.pc; if (typeof i !== 'number') { try { i = +localStorage.getItem('kazi:' + K + ':pc') || 0; } catch (_) { i = 0; } }
    return Math.max(0, Math.min(n - 1, i || 0));
  }
  function pickChild(i) { S.pc = i; try { localStorage.setItem('kazi:' + K + ':pc', String(i)); } catch (_) {} }
  function spark(vals, w, h) {
    if (!vals || vals.length < 2) return '';
    var step = w / (vals.length - 1);
    var pts = vals.map(function (v, i) { return (i * step).toFixed(1) + ',' + (h - 2 - (v / 100) * (h - 4)).toFixed(1); }).join(' ');
    return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" aria-hidden="true"><polyline points="' + pts + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }
  function progressCard(d) {
    var i = pickedIndex(); if (i < 0) return '';
    var c = d.children[i], p = c.progress || { done: 0 };
    return '<section class="card prog" id="prog" role="button" tabindex="0" aria-label="My progress">' +
      (d.children.length > 1 ? '<div class="pk">' + d.children.map(function (x, j) { return '<button class="pkb' + (j === i ? ' on' : '') + '" data-pk="' + j + '">' + esc(x.name) + '</button>'; }).join('') + '</div>' : '') +
      '<div class="pr"><div><div class="eyebrow">My progress</div><b>' + esc(c.name) + '</b>' +
      '<div class="muted">' + (p.done ? 'Homework: ' + p.done + ' done · average <b>' + p.average + '%</b>' : 'Homework: none finished yet') + '</div>' +
      (p.practiceDone ? '<div class="muted">Practice: ' + p.practiceDone + ' done · average <b>' + p.practiceAverage + '%</b></div>' : '') + '</div>' +
      '<div class="sp">' + spark(p.spark, 84, 30) + '<span class="go">›</span></div></div></section>';
  }
  function chart(points) {
    var w = 300, h = 110, pad = 8;
    if (!points.length) return '';
    var t0 = points[0].at, t1 = points[points.length - 1].at, span = Math.max(1, t1 - t0);
    var x = function (p, i) { return points.length === 1 ? w / 2 : pad + ((p.at - t0) / span) * (w - 2 * pad) || pad + i * ((w - 2 * pad) / (points.length - 1)); };
    var y = function (v) { return h - pad - (v / 100) * (h - 2 * pad); };
    var hw = points.filter(function (p) { return !p.practice; });
    var line = hw.length > 1 ? '<polyline points="' + hw.map(function (p) { return x(p, points.indexOf(p)).toFixed(1) + ',' + y(p.percent).toFixed(1); }).join(' ') + '" fill="none" stroke="#13306b" stroke-width="2.5" stroke-linejoin="round"/>' : '';
    return '<svg class="chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Marks over time">' +
      [50, 80].map(function (g) { return '<line x1="0" x2="' + w + '" y1="' + y(g) + '" y2="' + y(g) + '" stroke="#e7e0cf" stroke-dasharray="4 4"/><text x="' + (w - 2) + '" y="' + (y(g) - 3) + '" text-anchor="end" font-size="10" fill="#5d6680">' + g + '%</text>'; }).join('') +
      line + points.map(function (p, i) { return '<circle cx="' + x(p, i).toFixed(1) + '" cy="' + y(p.percent).toFixed(1) + '" r="4.5" fill="' + (p.practice ? '#e9c46a' : '#13306b') + '"/>'; }).join('') + '</svg>';
  }
  /** "Practise more" from My progress: the subject where the child is weakest (by practice and homework), else the first one. */
  function weakestBank(c, p) {
    var list = c.practice || [];
    var score = function (b) { var s = (p.subjects || []).filter(function (x) { return String(x.subject).toLowerCase() === String(b.subject).toLowerCase(); })[0]; var v = s ? (s.average != null ? s.average : s.practiceAverage) : null; return v == null ? 101 : v; };
    return list.slice().sort(function (a, b) { return (b.main - a.main) || (score(a) - score(b)); })[0];
  }
  function bankOf(c, subject) {
    var list = c.practice || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].subject).toLowerCase() === String(subject).toLowerCase() && list[i].main) return i;
    for (var j = 0; j < list.length; j++) if (String(list[j].subject).toLowerCase() === String(subject).toLowerCase()) return j;
    return -1;
  }
  function progressView() {
    var d = S.data, ci = pickedIndex(); if (ci < 0) return;
    var c = d.children[ci], p = c.progress || { work: [], subjects: [] };
    setYoung(c.cls);
    var date = function (t) { return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
    var html = '<section class="card lift"><button class="back" id="bk">‹ All homework</button><div class="eyebrow">My progress</div><h2>' + esc(c.name) + '</h2>' +
      '<div class="stats"><div><b>' + (p.done || 0) + '</b><span>homework done</span></div><div><b>' + (p.average == null ? '–' : p.average + '%') + '</b><span>homework average</span></div>' +
      (p.practiceByKind && p.practiceByKind.length ? p.practiceByKind.map(function (k) { return '<div><b>' + k.done + '</b><span>' + esc(k.name) + (k.done > 1 && k.name !== 'CAT' ? (k.name === 'Quiz' ? 'zes' : 's') : (k.done > 1 ? 's' : '')) + ' · ' + k.average + '%</span></div>'; }).join('') : (p.practiceDone ? '<div><b>' + p.practiceDone + '</b><span>practice tests · ' + p.practiceAverage + '%</span></div>' : '')) + '</div>' +
      (p.done || p.practiceDone ? '' : '<p class="lead">When ' + esc(c.name) + ' finishes homework, the marks and a graph show here.</p>') +
      ((c.practice || []).length ? '<button class="btn wide" id="pmore">✏️ Practise more</button>' : '') + '</section>';
    (p.subjects || []).forEach(function (s) {
      var bi = bankOf(c, s.subject);
      html += '<section class="card"><div class="subj"><h3>' + esc(s.subject) + '</h3>' + (s.average == null ? (s.practiceAverage == null ? '' : '<span class="chip go">practice ' + s.practiceAverage + '%</span>') : '<span class="chip' + (s.average >= 50 ? ' ok' : '') + '">' + s.average + '%</span>') + '</div>' + chart(s.points) +
        (s.praise.length ? '<p class="note green">⭐ Well done: <b>' + s.praise.map(esc).join(', ') + '</b></p>' : '') +
        (s.practise.length ? '<p class="note gold">✏️ Practise: <b>' + s.practise.map(esc).join(', ') + '</b></p>' : '') +
        (bi >= 0 ? '<button class="btn wide" data-more="' + bi + '">✏️ Practise more</button>' : '') + '</section>';
    });
    if ((p.work || []).length) {
      html += '<section class="card"><div class="eyebrow">All work</div>' + p.work.map(function (w, wi) {
        var has = w.practiceId || c.papers.some(function (x) { return x.id === w.paperId && x.result; });
        return '<div class="wk"><div><b>' + esc(w.subject) + '</b><small>' + esc(w.practice ? ((w.practiceKind === 'cat' || w.practiceKind === 'exam') ? wordFor(w.practiceKind) : (w.title || wordFor('practice'))) : wordFor(w.kind)) + ' · ' + date(w.at) + '</small></div>' +
          '<span class="chip ' + (w.percent >= 50 ? 'ok' : '') + '">' + w.percent + '%</span>' +
          (has ? '<span class="wb"><button class="btn sm" data-open="' + wi + '">Open</button><button class="btn sm" data-wpdf="' + wi + '">PDF</button></span>' : '') + '</div>';
      }).join('') + '<p class="err" id="perr" hidden></p></section>';
    }
    app.innerHTML = html;
    var paperOf = function (wi) { var w = p.work[wi]; return c.papers.filter(function (x) { return x.id === w.paperId; })[0]; };
    document.getElementById('bk').onclick = home;
    var pm = document.getElementById('pmore'); if (pm) pm.onclick = function () { practiceHome(c, weakestBank(c, p)); };
    app.querySelectorAll('[data-more]').forEach(function (b) { b.onclick = function () { practiceHome(c, c.practice[+b.dataset.more]); }; });
    app.querySelectorAll('[data-open]').forEach(function (b) {
      b.onclick = function () {
        var w = p.work[+b.dataset.open];
        if (!w.practiceId) return open(c, paperOf(+b.dataset.open));
        S.bank = (c.practice || []).filter(function (x) { return x.subject === w.subject; })[0] || null;
        openPractice(c, w.practiceId, function (x) { setYoung(c.cls); return x.result ? result(x.result) : null; });
      };
    });
    app.querySelectorAll('[data-wpdf]').forEach(function (b) {
      b.onclick = function () {
        var w = p.work[+b.dataset.wpdf];
        if (w.practiceId) return openPractice(c, w.practiceId, function (x) { pdf(x.result, b); });
        var x = paperOf(+b.dataset.wpdf); S.child = c; S.paper = x; pdf(x.result, b);
      };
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
    var pos = local && typeof local.pos === 'number' ? local.pos : Number(paper.draftPos || 0);
    S.i = Math.max(0, Math.min(paper.questions.length - 1, pos || 0));
    intro();
  }
  function intro() {
    var p = S.paper; var n = answeredCount(p, S.answers);
    var html = '<section class="card lift"><button class="back" id="bk">‹ All homework</button><div class="eyebrow">' + esc(S.child.name) + ' · ' + esc(S.child.cls) + '</div><h2>' + esc(p.subject) + '</h2>' +
      '<p class="lead">' + p.questions.length + ' questions · ' + p.totalMarks + ' marks' + (p.scale ? ' (× ' + p.scale.factor + ' = out of ' + p.scale.to + ')' : '') + '</p>' +
      (p.parentNote ? '<p class="note gold">👪 ' + fmt(p.parentNote) + '</p>' : '') +
      (p.instructions ? '<p class="note">' + fmt(p.instructions) + '</p>' : '') +
      '<p class="muted">You can stop at any time and close the page. Your answers are kept, and you will come back to the same question.</p>' +
      '<button class="btn primary wide" id="go">' + (n ? 'Continue at question ' + (S.i + 1) + ' (' + n + '/' + p.questions.length + ' done)' : 'Start') + '</button>' +
      '<button class="btn wide" id="qp">⬇ Download the question paper (PDF)</button><p class="err" id="perr" hidden></p></section>';
    if (p.notebook && p.notebook.length) {
      html += '<section class="card"><div class="eyebrow">Do in the exercise book</div><p class="muted">These have no marks on the phone. Do them in the exercise book.</p>';
      p.notebook.forEach(function (x) { html += '<div class="nb">' + fmt(x.text) + img(x.figure) + '</div>'; });
      html += '</section>';
    }
    app.innerHTML = html;
    document.getElementById('bk').onclick = goBack;
    document.getElementById('go').onclick = function () { question(); };
    document.getElementById('qp').onclick = function () { pdf(null, this); };
    scrollTop();
  }

  function setAnswer(n, v) { S.answers[n] = v; S.dirty = true; saveLocal(); scheduleSave(); }
  function goTo(i) { if (i !== S.i) { S.i = i; S.dirty = true; saveLocal(); } }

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
      wrap.innerHTML = (whole ? '<input class="ans whole" inputmode="numeric" pattern="[0-9]*" aria-label="Whole number" placeholder=" " value="' + esc(m[1] || '') + '">' : '') +
        '<span class="frin"><input class="ans num" inputmode="numeric" pattern="[0-9]*" aria-label="Top number" value="' + esc(m[2] || '') + '"><input class="ans den" inputmode="numeric" pattern="[0-9]*" aria-label="Bottom number" value="' + esc(m[3] || '') + '"></span>' +
        (whole ? '<small class="hint">Whole number (if there is one), then the top and the bottom.</small>' : '');
      var read = function () {
        var w = whole ? wrap.querySelector('.whole').value.trim() : '';
        var a = wrap.querySelector('.num').value.trim(), b = wrap.querySelector('.den').value.trim();
        onChange(a || b ? (w ? w + ' ' : '') + a + '/' + b : w);
      };
      wrap.querySelectorAll('input').forEach(function (x) { x.oninput = read; });
      return wrap;
    }
    if (t === 'time') {
      var tm = String(value || '').match(/^\s*(\d{0,2})\s*[:.]?\s*(\d{0,2})\s*(am|pm)?\s*$/i) || [];
      var half = AMPM.test(S.child.cls);
      wrap.innerHTML = '<span class="tm"><input class="ans hh" inputmode="numeric" pattern="[0-9]*" maxlength="2" aria-label="Hours" placeholder="hh" value="' + esc(tm[1] || '') + '"><b>:</b>' +
        '<input class="ans mm" inputmode="numeric" pattern="[0-9]*" maxlength="2" aria-label="Minutes" placeholder="mm" value="' + esc(tm[2] || '') + '"></span>' +
        (half ? '<span class="chips"><button type="button" class="kb ap" data-v="am">am</button><button type="button" class="kb ap" data-v="pm">pm</button></span>' : '') +
        '<small class="hint">Hours, then minutes.' + (half ? ' Tap am or pm if the time needs it.' : '') + '</small>';
      var ap = (tm[3] || '').toLowerCase();
      var paint = function () { wrap.querySelectorAll('.ap').forEach(function (x) { x.classList.toggle('on', x.dataset.v === ap); }); };
      var readT = function () {
        var h = wrap.querySelector('.hh').value.replace(/\D/g, ''), mi = wrap.querySelector('.mm').value.replace(/\D/g, '');
        onChange(h || mi ? h + ':' + mi + (ap ? ' ' + ap : '') : '');
      };
      wrap.querySelector('.hh').oninput = function () { readT(); if (this.value.length === 2) wrap.querySelector('.mm').focus(); };
      wrap.querySelector('.mm').oninput = readT;
      wrap.querySelectorAll('.ap').forEach(function (x) { x.onclick = function () { ap = ap === x.dataset.v ? '' : x.dataset.v; paint(); readT(); }; });
      paint();
      return wrap;
    }
    var inp = document.createElement('input');
    inp.className = 'ans';
    inp.autocomplete = 'off'; inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('autocorrect', 'off'); inp.spellcheck = false;
    inp.value = value == null ? '' : value;
    var numeric = t === 'number' || t === 'list';
    if (numeric) inp.inputMode = 'decimal';
    if (t === 'list') inp.placeholder = 'e.g. 3, 5, 7';
    if (t === 'text') inp.placeholder = 'Write the answer';
    // A decimal comma (3,5) is read as a decimal point; a thousands comma (3,500) is kept.
    var tidy = function (v) { v = String(v).replace(/[−–]/g, '-'); return t === 'number' ? v.replace(/^(\s*-?\d+),(\d{1,2})\s*$/, '$1.$2') : v; };
    var push = function () { onChange(tidy(inp.value)); };
    inp.oninput = push;
    inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
    var row = document.createElement('div'); row.className = 'inrow';
    // The minus button shows on every number question of the paper when the paper needs it (Class 5 up, or any negative answer): never a hint.
    if (numeric && S.paper && S.paper.minus) {
      var mb = document.createElement('button'); mb.type = 'button'; mb.className = 'kb minus'; mb.textContent = '−'; mb.setAttribute('aria-label', 'Add or remove the minus sign');
      var paintM = function () { mb.classList.toggle('on', t === 'number' ? /^\s*-/.test(inp.value) : false); };
      mb.onclick = function () {
        if (t === 'number') inp.value = /^\s*-/.test(inp.value) ? inp.value.replace(/^\s*-\s*/, '') : '-' + inp.value.trim();
        else inp.value = inp.value.replace(/\s+$/, '') + (/(^|,\s*)$/.test(inp.value.trim()) || !inp.value.trim() ? '' : ', ') + '-';
        paintM(); push(); inp.focus();
      };
      row.appendChild(mb); paintM();
      inp.addEventListener('input', paintM);
    }
    row.appendChild(inp);
    if (t === 'list') {
      var cb = document.createElement('button'); cb.type = 'button'; cb.className = 'kb'; cb.textContent = ','; cb.setAttribute('aria-label', 'Next number');
      cb.onclick = function () { if (inp.value.trim() && !/,\s*$/.test(inp.value)) { inp.value = inp.value.replace(/\s+$/, '') + ', '; push(); } inp.focus(); };
      row.appendChild(cb);
    }
    if (input.unit) { var u = document.createElement('span'); u.className = 'unit'; u.textContent = input.unit; row.appendChild(u); }
    wrap.appendChild(row);
    if (t === 'list') { var h = document.createElement('small'); h.className = 'hint'; h.textContent = 'Separate the numbers with the comma button.'; wrap.appendChild(h); }
    if (t === 'number' && S.paper && S.paper.minus) { var h2 = document.createElement('small'); h2.className = 'hint'; h2.textContent = 'Tap − to make the number negative. Tap again to remove it.'; wrap.appendChild(h2); }
    return wrap;
  }

  function question() {
    var p = S.paper; var q = p.questions[S.i]; var total = p.questions.length;
    var pct = Math.round(((S.i + 1) / total) * 100);
    var prevPassage = S.i > 0 && p.questions[S.i - 1].passage === q.passage;
    app.innerHTML = '<section class="card lift q">' +
      '<div class="qtop"><button class="back" id="bk">' + (p.practice ? '‹ Practice' : '‹ All homework') + '</button><span class="save" id="sv">' + esc(S.saveState) + '</span></div>' +
      '<div class="bar"><span style="width:' + pct + '%"></span></div>' +
      '<div class="qmeta"><span>Question <b>' + (S.i + 1) + '</b> of ' + total + '</span><span>' + q.marks + (q.marks === 1 ? ' mark' : ' marks') + '</span></div>' +
      (q.section ? '<div class="eyebrow">' + esc(q.section) + '</div>' : '') +
      (q.passage ? '<details class="passage"' + (prevPassage ? '' : ' open') + '><summary>Read the passage</summary><div>' + fmt(q.passage) + '</div></details>' : '') +
      '<div class="qtext">' + fmt(q.text) + '</div>' + img(q.figure) +
      '<div id="inp"></div>' +
      '<div class="nav"><button class="btn" id="pv"' + (S.i ? '' : ' disabled') + '>‹ Back</button>' +
      (S.i < total - 1 ? '<button class="btn primary" id="nx">Next ›</button>' : '<button class="btn primary" id="nx">Check and send</button>') + '</div>' +
      '<div class="dots">' + p.questions.map(function (x, i) { return '<button class="dot' + (i === S.i ? ' cur' : '') + (filled(S.answers[x.n]) ? ' done' : '') + '" data-i="' + i + '" aria-label="Question ' + (i + 1) + '">' + (i + 1) + '</button>'; }).join('') + '</div>' +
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
    document.getElementById('bk').onclick = goBack;
    document.getElementById('pv').onclick = function () { if (S.i) { goTo(S.i - 1); flush(); question(); } };
    document.getElementById('nx').onclick = function () { if (S.i < total - 1) { goTo(S.i + 1); flush(); question(); } else { flush(); review(); } };
    app.querySelectorAll('.dot').forEach(function (b) { b.onclick = function () { goTo(+b.dataset.i); flush(); question(); }; });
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
    if (S.paper.practice) { S.dirty = false; showSave('Saved on this phone'); return Promise.resolve(); } // a practice test is kept on the phone until it is sent
    S.dirty = false;
    var body = { k: K, studentId: S.child.studentId, paperId: S.paper.id, answers: S.answers, pos: S.i };
    return api('POST', '/kazi/c/save', body).then(function (r) {
      if (r && r.ok) { S.paper.draft = JSON.parse(JSON.stringify(S.answers)); showSave('Saved ✓'); }
      else if (r && (r.__offline || r.__resting)) { S.dirty = true; showSave('Saved on this phone'); if (r.__resting) { S.resting = 'resting'; restingNote(); setTimeout(function () { if (S.dirty) flush(); }, 5 * 60 * 1000); } }
      else showSave('');
    });
  }
  window.addEventListener('online', function () { if (S.dirty) flush(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });

  // ---------------------------------------------------------------- review and send
  function review() {
    var p = S.paper;
    var empty = p.questions.filter(function (q) { return !filled(S.answers[q.n]); });
    app.innerHTML = '<section class="card lift"><button class="back" id="bk">‹ Back to the questions</button><div class="eyebrow">Before sending</div><h2>' + esc(p.subject) + '</h2>' +
      (empty.length ? '<p class="note red"><b>' + empty.length + '</b> ' + (empty.length === 1 ? 'question has' : 'questions have') + ' no answer yet. Tap a number to answer it:</p>' : '<p class="note green">All questions are answered. Well done!</p>') +
      '<div class="dots big">' + p.questions.map(function (q, i) { return '<button class="dot' + (filled(S.answers[q.n]) ? ' done' : ' empty') + '" data-i="' + i + '">' + (i + 1) + '</button>'; }).join('') + '</div>' +
      '<p class="muted">After sending, the answers cannot be changed.</p>' +
      '<button class="btn primary wide" id="send">Send the answers</button><p class="err" id="err" hidden></p></section>';
    document.getElementById('bk').onclick = function () { question(); };
    app.querySelectorAll('.dot').forEach(function (b) { b.onclick = function () { goTo(+b.dataset.i); question(); }; });
    var btn = document.getElementById('send');
    btn.onclick = function () {
      if (S.sending) return;
      if (empty.length && !confirm(empty.length + (empty.length === 1 ? ' question has' : ' questions have') + ' no answer. Send anyway?')) return;
      S.sending = true; btn.disabled = true; btn.textContent = 'Sending…';
      clearTimeout(timer);
      var call = p.practice ? api('POST', '/kazi/c/practice/send', { k: K, studentId: S.child.studentId, practiceId: p.id, answers: S.answers }, 3)
        : api('POST', '/kazi/c/send', { k: K, studentId: S.child.studentId, paperId: p.id, answers: S.answers }, 3);
      call.then(function (r) {
        S.sending = false;
        if (r && r.ok && r.result) { p.result = r.result; p.draft = null; clearLocal(); if (p.practice && S.bank) S.bank.open = null; return result(r.result); }
        btn.disabled = false; btn.textContent = 'Try sending again';
        var e = document.getElementById('err'); e.hidden = false;
        e.textContent = r && r.__resting ? 'SoMAp is resting for a short while. Your answers are kept on this phone. Tap "Try sending again" a little later.' : r && r.__offline ? 'No internet. Your answers are kept on this phone. Turn on data, then tap again.' : (r && (r.messageEn || r.message)) || 'It did not work. Please try again.';
      });
    };
    scrollTop();
  }

  // ---------------------------------------------------------------- result
  function scoreLine(r) {
    return r.scale ? r.score + ' / ' + r.total + ' × ' + r.scale.factor + ' = <b>' + Math.round(r.score * r.scale.factor) + ' / ' + r.scale.to + '</b>' : r.score + ' / ' + r.total + ' = <b>' + r.percent + '%</b>';
  }
  function givenHtml(q, v) {
    if (!filled(v)) return '<i>No answer</i>';
    if (q.input.type === 'choice') { var o = (q.input.options || []).filter(function (x) { return String(x.key) === String(v); })[0]; return esc(v) + (o && o.text ? '. ' + fmt(o.text) : ''); }
    if (q.input.type === 'parts') return (q.input.parts || []).map(function (p, i) { return (p.label ? fmt(p.label) + ' ' : '') + '<b>' + esc(Array.isArray(v) && filled(v[i]) ? v[i] : '-') + '</b>'; }).join('<br>');
    return esc(v) + (q.input.unit ? ' ' + esc(q.input.unit) : '');
  }
  function result(r) {
    var p = S.paper;
    var byN = {}; r.items.forEach(function (i) { byN[i.n] = i; });
    var big = r.scale ? Math.round(r.score * r.scale.factor) : r.percent;
    var ring = 'conic-gradient(var(--gold) ' + (r.percent * 3.6) + 'deg, #eee6d3 0)';
    var waiting = r.items.some(function (i) { return i.waiting; });
    var showAns = r.items.some(function (i) { return i.answer; });
    var fix = p.questions.filter(function (q) { var it = byN[q.n]; return it && !it.correct && !it.waiting; });
    app.innerHTML = '<section class="card lift center result">' +
      '<div class="eyebrow">' + esc(S.child.name) + ' · ' + esc(p.subject) + '</div>' +
      '<div class="ring" style="background:' + ring + '"><div><b>' + big + '</b><span>' + (r.scale ? 'out of ' + r.scale.to : 'percent') + '</span></div></div>' +
      '<p class="lead sc">' + scoreLine(r) + '</p><h2>' + esc(r.sentence) + '</h2>' +
      (r.practise && r.practise.length ? '<p class="note gold">Practise more: <b>' + r.practise.map(esc).join(', ') + '</b></p>' : '') +
      (waiting ? '<p class="note">⏳ Written answers will be checked by the teacher; the marks can go up.</p>' : '') +
      '<button class="btn primary wide" id="pdf">⬇ Download PDF</button><p class="err" id="perr" hidden></p>' +
      '<div class="marks">' + p.questions.map(function (q) {
        var it = byN[q.n] || { got: 0, marks: q.marks };
        var cls = it.waiting ? 'wait' : it.correct ? 'right' : it.got > 0 ? 'half' : 'wrong';
        return '<div class="mk ' + cls + '"><span class="n">' + q.n + '</span><span class="g">' + (it.waiting ? 'Teacher' : it.got + '/' + it.marks) + '</span></div>';
      }).join('') + '</div>' +
      (showAns || p.practice ? '' : '<p class="muted">The correct answers will show here after the homework closes.</p>') + '<p class="err" id="perr2" hidden></p></section>' +
      (fix.length ? '<section class="card"><div class="eyebrow">Learn from your mistakes</div>' + fix.map(function (q) {
        var it = byN[q.n];
        return '<div class="fix"><div class="fq"><span class="fn">' + q.n + '</span>' + fmt(q.text) + '</div>' +
          '<div class="fa">Your answer: ' + givenHtml(q, it.given) + ' <span class="x">✗ ' + it.got + '/' + it.marks + '</span></div>' +
          (it.learn ? '<div class="learn">💡 ' + fmt(it.learn) + '</div>' : '') +
          (it.answer ? '<div class="right">Correct answer: <b>' + fmt(it.answer) + '</b></div>' : '') + '</div>';
      }).join('') + '</section>' : '') +
      (p.practice && S.bank ? '<section class="card"><button class="btn primary wide" id="again">✏️ Another test</button></section>' : '') +
      '<section class="card"><div class="nav"><button class="btn" id="bk">' + (p.practice ? '‹ Practice' : '‹ All homework') + '</button><button class="btn primary" id="pdf2">⬇ Download PDF</button></div></section>';
    document.getElementById('bk').onclick = function () {
      refresh().then(function () {
        if (!p.practice || !S.bank) return home();
        var c = S.data.children.filter(function (x) { return x.studentId === S.child.studentId; })[0];
        var b = c && (c.practice || []).filter(function (x) { return x.bankId === S.bank.bankId; })[0];
        return c && b ? practiceHome(c, b) : home();
      });
    };
    var ag = document.getElementById('again'); if (ag) ag.onclick = function () { startPractice(S.child, S.bank, { topics: String(p.topic || 'mix').split(','), kind: p.practiceKind || 'quiz' }, ag, true); };
    document.getElementById('pdf').onclick = function () { pdf(r, this); };
    document.getElementById('pdf2').onclick = function () { pdf(r, this); };
    scrollTop();
  }

  // ---------------------------------------------------------------- PDF (the tool loads only when tapped)
  var pdfTool = null;
  function pdf(r, btn) {
    if (btn.disabled) return;
    var label = btn.textContent; btn.disabled = true; btn.textContent = 'Making the PDF…';
    var err = document.getElementById('perr'); if (err) err.hidden = true;
    pdfTool = pdfTool || new Promise(function (ok, bad) {
      if (window.KaziPdf) return ok();
      var s = document.createElement('script'); s.src = 'kazi-pdf.js?v=6'; s.onload = function () { ok(); }; s.onerror = function () { pdfTool = null; bad(new Error('load')); };
      document.head.appendChild(s);
    });
    var d = S.data;
    pdfTool.then(function () {
      return window.KaziPdf.make({ paper: S.paper, child: { name: S.child.name, cls: S.child.cls }, result: r, school: d.school, schoolId: d.schoolId, letterhead: d.letterhead,
        date: new Date(r && r.sentAt ? r.sentAt : Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), picUrl: picSrc });
    }).then(function (doc) {
      doc.save(window.KaziPdf.fileName({ name: S.child.name, cls: S.child.cls }, S.paper, !r));
      btn.disabled = false; btn.textContent = label;
    }).catch(function () {
      btn.disabled = false; btn.textContent = label;
      if (err) { err.hidden = false; err.textContent = 'The PDF could not be made. Check the internet and try again.'; }
    });
  }

  start();
})();
