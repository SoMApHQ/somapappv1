// Kazi ya likizo: the teacher's page. One personal link per teacher with all their papers.
// The teacher checks every question and its answer, can change answers, add accepted answers, remove questions,
// edit the "learn" note under each question, then press Approve or Return (with a reason). After approval: results and written answers to mark.
(function () {
  'use strict';
  var P = new URLSearchParams(location.search);
  var K = String(P.get('k') || '').trim();
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var W = (LOCAL && P.get('w')) || 'https://somap-sms.somap.workers.dev';
  var app = document.getElementById('app');
  var D = null;
  var openIds = {};
  var openTopics = {};
  // A question bank (practice questions from the book) is shown topic by topic; a paper as one list.
  function groupQs(p, one) {
    if (!p.bank) return p.questions.map(one).join('');
    var order = []; var by = {};
    p.questions.forEach(function (q) { var k = q.section || 'Other'; if (!by[k]) { by[k] = []; order.push(k); } by[k].push(q); });
    return order.map(function (k) {
      var key = p.id + '|' + k; var live = by[k].filter(function (q) { return !q.removed; }).length;
      return '<details class="topic" data-k="' + esc(key) + '"' + (openTopics[key] ? ' open' : '') + '><summary><b>' + esc(k) + '</b> <span class="muted">(' + live + ' questions)</span></summary>' + by[k].map(one).join('') + '</details>';
    }).join('');
  }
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
        return { __status: 0, __offline: true, message: 'No internet. Please try again.' };
      });
  }
  function toast(t, bad) {
    var el = document.getElementById('toast');
    el.textContent = t; el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toast.t); toast.t = setTimeout(function () { el.className = 'toast'; }, 3200);
  }
  function message(title, text) { app.innerHTML = '<section class="card lift center"><h2>' + esc(title) + '</h2><p class="lead">' + esc(text) + '</p></section>'; }

  var STATUS = { draft: ['Waiting', ''], waiting: ['Waiting for your check', 'go'], approved: ['Approved ✓', 'ok'], returned: ['Returned', 'bad'] };
  function scaled(p, score, total) { return p.scale ? score + '/' + total + ' × ' + p.scale.factor + ' = ' + Math.round(score * p.scale.factor) + '/' + p.scale.to : score + '/' + total + ' = ' + (total ? Math.round(score * 100 / total) : 0) + '%'; }

  function answerOf(i) {
    if (i.type === 'parts') return i.parts.map(function (p, k) { return '<div class="pa"><b>' + (p.label ? fmt(p.label) : '(' + (k + 1) + ')') + '</b> → ' + answerOf(p) + '</div>'; }).join('');
    if (i.type === 'choice') { var o = (i.options || []).filter(function (x) { return String(x.key) === String(i.answer); })[0]; return '<b>' + esc(i.answer) + '</b>' + (o && o.text ? ' (' + fmt(o.text) + ')' : '') + (o && o.picture ? ' ' + img(o.picture, 'opic sm') : ''); }
    if (i.type === 'number') return '<b>' + esc(i.answer) + '</b>' + (i.unit ? ' ' + esc(i.unit) : '');
    if (i.type === 'list') return '<b>' + esc((i.answer || []).join(', ')) + '</b>' + (i.ordered ? ' <small>(in this order)</small>' : '');
    return (i.accept || []).map(function (a) { return '<b>' + esc(a) + '</b>'; }).join(' <small>or</small> ');
  }
  function options(i) {
    if (!i.options) return '';
    return '<div class="opts">' + i.options.map(function (o) {
      return '<span class="o' + (String(o.key) === String(i.answer) ? ' right' : '') + '"><b>' + esc(o.key) + '</b> ' + (o.picture ? img(o.picture, 'opic') : '') + (o.text ? fmt(o.text) : '') + '</span>';
    }).join('') + '</div>';
  }

  // A question with parts (matching, two-part questions): its choices too, with letters, words and pictures.
  function choicesOf(i) {
    if (i.type !== 'parts') return options(i);
    var sig = function (os) { return JSON.stringify((os || []).map(function (x) { return [x.key, x.text || '', x.picture || '']; })); };
    var cps = (i.parts || []).filter(function (p) { return p.type === 'choice'; });
    if (cps.length > 1 && cps.length === i.parts.length && cps.every(function (p) { return sig(p.options) === sig(cps[0].options); }))
      return '<div class="plabel">Choices</div>' + options({ options: cps[0].options, answer: null });
    return (i.parts || []).map(function (p, k) { return p.type === 'choice' ? '<div class="plabel">' + (p.label ? fmt(p.label) : '(' + (k + 1) + ')') + '</div>' + options(p) : ''; }).join('');
  }

  function render() {
    var staff = D.mode === 'office' || D.mode === 'review';
    var until = D.expiresAt ? new Date(D.expiresAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    var html = '<section class="card lift"><div class="eyebrow">' + (D.bank ? 'Practice questions check' : (D.kindWord || 'Holiday homework') + ' check') + '</div><h2>' + (D.mode === 'office' ? 'School office' : D.mode === 'review' ? 'Review: all papers' : 'Teacher ' + esc(D.teacher)) + '</h2>' +
      (D.test ? '<p class="note gold">TEST: this is a test link.</p>' : '') +
      (D.mode === 'office' ? '<p class="mode">All papers of this round, as the teachers see them. You can change an answer or a note here. Only the teachers approve.</p>' : '') +
      (D.mode === 'review' ? '<p class="mode">Read only, with the answers. This link ends ' + esc(until) + '.</p>' : '') +
      (D.bank && !staff ? '<p class="lead">These practice questions were made from your class book. Children see them only after you approve, and only for practice (they never count in report forms). Check each answer and its <b>Learn</b> note; change, add another accepted answer or remove a question. Then press <b>Approve</b>, or <b>Return</b> with the reason.</p>' : '') +
      (staff || D.bank ? '' : '<p class="lead">Check every question, its answer and its <b>Learn</b> note (the child sees it only after sending, under a wrong or empty answer). You can change an answer, add another accepted answer, change the note or remove a question. When you are happy, press <b>Approve</b>; if there is a problem, press <b>Return</b> and write the reason.</p>') +
      '<div class="sum">' + D.papers.map(function (p) { var s = STATUS[p.status] || [p.status, '']; return '<a href="#p-' + esc(p.id) + '" class="chip ' + s[1] + '">' + esc(p.cls) + ' · ' + esc(p.subject) + '</a>'; }).join('') + '</div></section>';
    if (D.pupils && D.pupils.length) html += pupilsHtml();
    if (!D.papers.length) html += '<section class="card center"><p class="lead">' + (D.bank ? 'There are no practice questions to check now.' : 'There is no homework to check now.') + '</p></section>';
    D.papers.forEach(function (p) {
      var s = STATUS[p.status] || [p.status, ''];
      var r = p.results;
      var open = openIds[p.id] != null ? openIds[p.id] : (staff || p.status !== 'approved');
      var start = html.length;
      html += '<section class="card" id="p-' + esc(p.id) + '"><div class="ph"><div><div class="eyebrow">' + esc(p.cls) + '</div><h3>' + esc(p.subject) + '</h3><div class="muted">' +
        p.questions.filter(function (q) { return !q.removed; }).length + ' questions · ' + p.totalMarks + ' marks' + (p.scale ? ' (× ' + p.scale.factor + ' = out of ' + p.scale.to + ')' : '') + '</div></div><span class="chip ' + s[1] + '">' + s[0] + '</span></div>' +
        (p.status === 'returned' && p.returnReason ? '<p class="note red">Reason: ' + esc(p.returnReason) + '</p>' : '') +
        (p.checkers ? '<div class="muted">Checked by: ' + (p.checkers.length ? esc(p.checkers.join(', ')) : 'no teacher') + '</div>' : '') +
        (p.asAcademic ? '<p class="note gold">This class and subject has no teacher now, so it comes to you as the academic teacher. Please check and approve it.</p>' : '');
      if (p.scheme && p.scheme.topics && p.scheme.topics.length) html += schemeHtml(p);
      if (r.waiting.length) {
        html += '<div class="box wait"><b>Written answers waiting for your marks (' + r.waiting.length + ')</b>' + r.waiting.map(function (w) {
          return '<div class="wrow"><span><b>' + esc(w.name) + '</b> · Question ' + w.n + ': “' + esc(w.given) + '”</span><span class="markin"><input type="number" min="0" max="' + w.marks + '" step="0.5" inputmode="decimal" value="0" data-p="' + esc(p.id) + '" data-s="' + esc(w.studentId) + '" data-n="' + w.n + '"> / ' + w.marks +
            ' <button class="btn small" data-mark="1">Save</button></span></div>';
        }).join('') + '</div>';
      }
      if (r.started) {
        html += '<div class="box"><div class="stats"><div><b>' + r.finished + '</b><span>finished</span></div><div><b>' + r.started + '</b><span>started</span></div><div><b>' + (r.average == null ? '–' : r.average + '%') + '</b><span>average</span></div></div>' +
          (r.hardest.length ? '<div class="muted">Hardest questions: ' + r.hardest.map(function (h) { return 'Question ' + h.n + ' (' + h.wrong + ' wrong)'; }).join(', ') + '</div>' : '') +
          (r.children.length ? '<details><summary>Pupils\' marks (' + r.children.length + ')</summary><ol class="kids">' + r.children.map(function (c) { return '<li>' + esc(c.name) + ' <b>' + scaled(p, c.score, c.total) + '</b></li>'; }).join('') + '</ol></details>' : '') + '</div>';
      }
      if (p.parentNote) html += '<p class="note gold">' + fmt(p.parentNote) + '</p>';
      html += '<details class="qs" data-id="' + esc(p.id) + '"' + (open ? ' open' : '') + '><summary>Questions and answers</summary>' + groupQs(p, function (q) {
        var canAlt = ['text', 'fraction', 'time'].indexOf(q.input.type) >= 0 || (q.input.type === 'parts' && q.input.parts.some(function (x) { return ['text', 'fraction', 'time'].indexOf(x.type) >= 0; }));
        return '<div class="q' + (q.removed ? ' removed' : '') + '"><div class="qh"><span class="qn">' + q.n + '</span>' + (q.section ? '<span class="sec">' + esc(q.section) + '</span>' : '') + '<span class="mk">' + q.marks + (q.marks === 1 ? ' mark' : ' marks') + '</span>' + (q.isNew ? '<span class="chip warn">New in the book</span>' : '') + '</div>' +
          (q.passage ? '<details class="passage"><summary>Passage</summary>' + fmt(q.passage) + '</details>' : '') +
          '<div class="qt">' + fmt(q.text) + '</div>' + img(q.figure) + choicesOf(q.input) +
          '<div class="ans">Answer: ' + answerOf(q.input) + '</div>' +
          (q.scheme ? '<div class="muted">Marking guide: ' + fmt(q.scheme) + '</div>' : '') +
          '<div class="learn"><b>Learn</b> (shown under a wrong answer): ' + (q.learn ? fmt(q.learn) : '<i>none</i>') + '</div>' +
          (q.source ? '<div class="src">Source: ' + esc(q.source) + '</div>' : '') +
          (D.mode === 'review' ? '<div>' : '<div class="acts" data-p="' + esc(p.id) + '" data-n="' + q.n + '">' +
          (q.removed ? '<button class="btn small" data-op="restore">Restore question</button>' :
            '<button class="btn small" data-op="answer">Change answer</button>' + (canAlt ? '<button class="btn small" data-op="accept">Add another answer</button>' : '') + '<button class="btn small" data-op="learn">Edit note</button><button class="btn small ghost" data-op="remove">Remove question</button>')) +
          '</div><div class="ed" hidden></div></div>';
      }) + '</details>';
      if (!p.bank) html += '<div class="row"><button class="btn small" data-sample="' + esc(p.id) + '">⬇ Sample marked PDF</button></div>';
      if (staff) html += '</section>';
      else if (p.friday && p.status !== 'approved' && p.status !== 'returned') {
        // Weekend homework made by itself: Yes, or No with three other topics, or type a topic of the book.
        var F = p.friday;
        html += '<div class="decide" data-p="' + esc(p.id) + '"><p class="note gold">Weekend homework on: <b>' + esc(F.chosen.title) + '</b>' + (F.thisWeek ? ' (this week\'s topic in your scheme)' : '') + '. If you do not answer, it goes to the parents on this topic.</p>' +
          '<button class="btn primary" data-d="approve">Yes, this topic</button><button class="btn" data-d="fno">No, another topic</button>' +
          '<div class="fri" hidden><p class="muted">Choose another topic taught before:</p><div class="row">' +
          F.choices.map(function (c) { return '<button class="btn small" data-ft="' + esc(c.id) + '">' + esc(c.title) + '</button>'; }).join('') +
          '</div><p class="muted">Or type a topic of the book:</p><input list="fa-' + esc(p.id) + '" placeholder="Start typing a topic" style="width:100%;max-width:420px"><datalist id="fa-' + esc(p.id) + '">' +
          F.all.map(function (c) { return '<option value="' + esc(c.title) + '">'; }).join('') + '</datalist> <button class="btn primary" data-d="ftype">Use this topic</button></div></div></section>';
      }
      else html += '<div class="decide" data-p="' + esc(p.id) + '">' + (p.status === 'approved' ? '<p class="note green">' + (p.bank ? 'You approved these questions: children can practise with them. If you change an answer, their marks are corrected again.' : 'You approved this homework. If you change an answer, the pupils\' marks are corrected again.') + '</p>' :
        '<button class="btn primary" data-d="approve">Approve</button><button class="btn" data-d="return">Return</button>') +
        '<div class="why" hidden><textarea rows="3" placeholder="Write why you are returning it (e.g. question 4 has a wrong answer)"></textarea><button class="btn primary" data-d="send-return">Send the reason</button></div></div></section>';
      if (p.bookTest) {
        var piece = html.slice(start);
        html = html.slice(0, start) + piece.replace('<section class="card"', '<section class="card withbook"').replace(/<div class="ph">/, '<div><div class="ph">').replace(/<\/section>$/,
          '</div><div class="bookside"><div class="eyebrow">The book\'s own test</div><div class="booktest">' + img(p.bookTest, 'bt') + '</div></div></section>');
      }
    });
    app.innerHTML = html;
    wire();
  }

  // The teacher's own pupils: homework, practice, average by subject, the weakest topics of the class. One tap opens a child.
  var pupilOpen = {}, pupilData = {};
  function pct(v) { return v == null ? '–' : v + '%'; }
  function pupilsHtml() {
    return '<section class="card"><div class="eyebrow">My pupils</div><p class="muted">Homework and practice of the children you teach (for you only; parents see only their own child). Tap a name to see the child\'s work.</p>' +
      D.pupils.map(function (c) {
        return '<details class="box"' + (pupilOpen['c:' + c.cls + c.year] ? ' open' : '') + ' data-pc="' + esc(c.cls + c.year) + '"><summary><b>' + esc(c.cls) + '</b> (' + c.year + ') · ' + c.children.length + ' children</summary>' +
          (c.weak.length ? '<p class="note gold">Weakest topics of the class: ' + c.weak.map(function (w) { return esc(w.topic) + ' (' + esc(w.subject) + ')'; }).join(', ') + '</p>' : '') +
          '<table class="sch"><thead><tr><td><b>Child</b></td><td><b>Homework</b></td><td><b>Practice</b></td><td></td></tr></thead><tbody>' +
          c.children.map(function (k) {
            var tag = !k.opened ? 'Not opened' : k.early ? 'Too early to say' : k.help ? 'Needs help' : k.busy ? 'Works often' : '';
            return '<tr class="prow" data-pupil="' + esc(k.studentId) + '"><td>' + esc(k.name) + '</td><td>' + k.homework + ' · ' + pct(k.homeworkAvg) + '</td><td>' + k.practice + ' · ' + pct(k.practiceAvg) + '</td><td>' +
              (tag ? '<span class="chip ' + (k.help ? 'bad' : k.busy ? 'ok' : '') + '">' + tag + '</span>' : '') + '</td></tr>' +
              (pupilOpen[k.studentId] ? '<tr><td colspan="4">' + pupilBox(k.studentId) + '</td></tr>' : '');
          }).join('') + '</tbody></table></details>';
      }).join('') + '</section>';
  }
  function pupilBox(id) {
    var p = pupilData[id];
    if (!p) return '<div class="muted">Loading…</div>';
    if (p.error) return '<div class="note red">' + esc(p.error) + '</div>';
    return (p.subjects.length ? '<div class="muted">' + p.subjects.map(function (s) { return esc(s.subject) + ': homework ' + pct(s.homework) + ', practice ' + pct(s.practice); }).join(' · ') + '</div>' : '') +
      (p.weak.length ? '<div>Hard topics: ' + p.weak.map(function (w) { return esc(w.topic); }).join(', ') + '</div>' : '') +
      (p.work.length ? '<ol class="kids">' + p.work.slice(0, 15).map(function (w) {
        return '<li>' + esc(new Date(w.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })) + ' · ' + esc(w.subject) + ' · ' + (w.what === 'practice' ? 'practice' : 'homework') + ' · <b>' + (w.sent ? pct(w.percent) : 'not sent') + '</b>' +
          (w.wrong.length ? ' <span class="muted">(missed: ' + w.wrong.map(esc).join(', ') + ')</span>' : '') + '</li>';
      }).join('') + '</ol>' : '<div class="muted">No work yet.</div>');
  }

  // The scheme: which topic is taught in which week. SoMAp made a draft from the book and the school calendar.
  function weekName(d) { return new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); }
  function schemeHtml(p) {
    var sc = p.scheme;
    var head = sc.status === 'confirmed' ? '<span class="chip ok">Confirmed' + (sc.confirmedBy ? ' by ' + esc(sc.confirmedBy) : '') + '</span>'
      : '<span class="chip warn">' + (sc.status === 'moved' ? 'Changed by you, not confirmed' : 'Draft, not confirmed') + '</span>';
    var teachWeeks = sc.weeks.filter(function (w) { return w.kind === 'teach' && !w.past && !w.now; });
    var rows = sc.weeks.map(function (w) {
      var what = w.kind === 'exam' ? '<b>Exams</b>' : w.kind === 'revision' ? '<b>Revision</b>' : (w.title ? esc(w.title) + (w.sub && w.sub !== w.title ? '<div class="muted">' + esc(w.sub) + '</div>' : '') : '<span class="muted">–</span>');
      return '<tr class="' + (w.now ? 'nowrow' : w.past ? 'pastrow' : '') + '"><td>' + esc(weekName(w.week)) + (w.now ? ' <b>(this week)</b>' : '') + '</td><td>' + what + '</td></tr>';
    }).join('');
    var moves = p.canScheme ? sc.topics.filter(function (t) { return !t.started; }).map(function (t) {
      return '<div class="mvrow"><span>' + esc(t.chapter) + ' · ' + esc(t.title) + ' (from ' + esc(weekName(t.start)) + ')</span><select data-mv="' + t.unit + '">' +
        teachWeeks.map(function (w) { return '<option value="' + w.week + '"' + (w.week === t.start ? ' selected' : '') + '>' + esc(weekName(w.week)) + '</option>'; }).join('') + '</select></div>';
    }).join('') : '';
    return '<details class="box scheme" data-sch="' + esc(p.id) + '"' + (sc.status === 'confirmed' ? '' : ' open') + '><summary><b>Scheme: topic of each week</b> ' + head + '</summary>' +
      '<p class="muted">SoMAp made this from the book and the school calendar: topics in the order of the book, more weeks for longer topics, holidays and exam weeks left out. Children practise only the topics reached. ' +
      (p.canScheme ? 'Press <b>Confirm</b>, or move a topic to another week (the topics after it move too).' : '') + '</p>' +
      (p.topicsChanged && (p.topicsChanged.added.length || p.topicsChanged.gone.length) ? '<p class="note">The book changed (' + esc(new Date(p.topicsChanged.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })) + ').' +
        (p.topicsChanged.added.length ? ' <b>New topics:</b> ' + p.topicsChanged.added.map(esc).join(', ') + '.' : '') + (p.topicsChanged.gone.length ? ' <b>Gone:</b> ' + p.topicsChanged.gone.map(esc).join(', ') + '.' : '') + '</p>' : '') +
      (sc.clashes && sc.clashes.length ? '<p class="note red">These topics now start in a week with no lessons (the calendar changed): ' + sc.clashes.map(esc).join(', ') + '. Please move them.</p>' : '') +
      '<table class="sch"><tbody>' + rows + '</tbody></table>' +
      '<div class="btns"><button class="btn" data-schpdf="' + esc(p.id) + '">Download the scheme (PDF)</button></div>' +
      (p.canScheme ? '<div class="btns"><button class="btn primary" data-scheme="confirm">Confirm this scheme</button><button class="btn" data-scheme="still">We are still on this topic</button></div>' +
        (moves ? '<details><summary>Move a topic to another week</summary>' + moves + '</details>' : '') : '') + '</details>';
  }

  // The scheme as a PDF: letterhead, then each week with its topic and subtopic (exam and revision weeks shown).
  var jsPdfTool = null;
  function schemePdf(p, btn) {
    var label = btn.textContent; btn.disabled = true; btn.textContent = 'Making the PDF…';
    jsPdfTool = jsPdfTool || new Promise(function (ok, bad) {
      if (window.jspdf) return ok();
      var s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'; s.onload = function () { ok(); }; s.onerror = function () { jsPdfTool = null; bad(new Error('load')); };
      document.head.appendChild(s);
    });
    var crest = new Promise(function (ok) {
      var im = new Image(); im.onload = function () { try { var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); ok(c.toDataURL('image/jpeg', 0.85)); } catch (e) { ok(null); } };
      im.onerror = function () { ok(null); }; im.src = '../crest/' + encodeURIComponent(D.schoolId || '') + '.jpg';
    });
    Promise.all([jsPdfTool, crest]).then(function (r) {
      var sc = p.scheme; var lh = D.letterhead || {}; var img = r[1];
      var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' }); var W = 210, L = 14, y = 14;
      if (img) doc.addImage(img, 'JPEG', L, y - 3, 15, 15);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(String(lh.name || D.school || '').toUpperCase(), W / 2, y + 2, { align: 'center' });
      var line = [lh.box, (lh.phones || []).join(', '), lh.email].filter(Boolean).join(' · ');
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); if (line) doc.text(line, W / 2, y + 7, { align: 'center' });
      var year = (sc.weeks[0] && sc.weeks[0].week.slice(0, 4)) || '';
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.text('Scheme of work ' + year + ' · ' + p.subject + ' · ' + p.cls, W / 2, y + 14, { align: 'center' });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(100);
      doc.text((D.teacher ? 'Teacher: ' + D.teacher + ' · ' : '') + (sc.status === 'confirmed' ? 'Confirmed' + (sc.confirmedBy ? ' by ' + sc.confirmedBy : '') : 'Draft, not confirmed') + (p.book ? ' · Book: ' + p.book : ''), W / 2, y + 19, { align: 'center' });
      doc.setTextColor(0); y += 25; doc.setDrawColor(200); doc.line(L, y, W - L, y); y += 5;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text('Week of', L, y); doc.text('Topic', L + 28, y); doc.text('Subtopic', L + 105, y); y += 2; doc.line(L, y, W - L, y); y += 5;
      sc.weeks.forEach(function (w) {
        var topic = w.kind === 'exam' ? 'Exams' : w.kind === 'revision' ? 'Revision' : (w.title || '-');
        var sub = w.kind === 'teach' && w.sub && w.sub !== w.title ? w.sub : '';
        var a = doc.splitTextToSize(topic, 74), b = doc.splitTextToSize(sub, 76); var h = Math.max(a.length, b.length || 1) * 4.2 + 1.2;
        if (y + h > 285) { doc.addPage(); y = 16; }
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text(weekName(w.week), L, y);
        doc.setFont('helvetica', w.kind === 'teach' ? 'normal' : 'bold'); doc.text(a, L + 28, y);
        doc.setFont('helvetica', 'normal'); doc.setTextColor(80); if (b.length) doc.text(b, L + 105, y); doc.setTextColor(0);
        y += h;
      });
      doc.save('Scheme-' + String(p.cls).replace(/\s+/g, '') + '-' + String(p.subject).replace(/\s+/g, '') + '-' + year + '.pdf');
      btn.disabled = false; btn.textContent = label;
    }).catch(function () { btn.disabled = false; btn.textContent = label; toast('The PDF could not be made. Try again.', true); });
  }

  function after(r, ok) {
    busy = false;
    if (r && r.ok) { D = r; render(); toast(ok); return true; }
    toast((r && (r.messageEn || r.message)) || 'It did not work. Please try again.', true);
    return false;
  }

  function editor(box, p, q, op) {
    var i = q.input;
    var partSel = '';
    var parts = i.type === 'parts' ? i.parts : null;
    if (parts) partSel = '<select data-part>' + parts.map(function (x, k) { return op === 'accept' && ['text', 'fraction', 'time'].indexOf(x.type) < 0 ? '' : '<option value="' + k + '">' + esc(x.label || '(' + (k + 1) + ')') + '</option>'; }).join('') + '</select>';
    box.hidden = false;
    if (op === 'learn') { parts = null; partSel = ''; }
    box.innerHTML = partSel + '<div data-field></div><div class="row"><button class="btn primary small" data-save>Save</button><button class="btn small ghost" data-cancel>Cancel</button></div>';
    function field() {
      if (op === 'learn') { box.querySelector('[data-field]').innerHTML = '<textarea data-v rows="3" maxlength="400" placeholder="1 or 2 short, kind sentences that teach the method. Never the answer.">' + esc(q.learn || '') + '</textarea>'; return; }
      var target = parts ? parts[+(box.querySelector('[data-part]') || { value: 0 }).value] : i;
      var f = box.querySelector('[data-field]');
      if (op === 'answer' && target.type === 'choice') f.innerHTML = '<select data-v>' + target.options.map(function (o) { return '<option value="' + esc(o.key) + '"' + (String(o.key) === String(target.answer) ? ' selected' : '') + '>' + esc(o.key) + (o.text ? ' – ' + esc(o.text) : '') + '</option>'; }).join('') + '</select>';
      else f.innerHTML = '<input data-v placeholder="' + (op === 'accept' ? 'Another accepted answer' : target.type === 'list' ? 'e.g. 3, 5, 7' : 'Correct answer') + '" value="' + (op === 'answer' ? esc(target.type === 'list' ? (target.answer || []).join(', ') : target.type === 'number' ? target.answer : (target.accept || [])[0] || '') : '') + '">';
    }
    field();
    var ps = box.querySelector('[data-part]'); if (ps) ps.onchange = field;
    box.querySelector('[data-cancel]').onclick = function () { box.hidden = true; box.innerHTML = ''; };
    box.querySelector('[data-save]').onclick = function () {
      if (busy) return; busy = true;
      var body = { k: K, paperId: p, op: op, n: q.n, value: box.querySelector('[data-v]').value };
      if (ps) body.part = +ps.value;
      api('POST', '/kazi/t/edit', body).then(function (r) { after(r, 'Saved ✓'); });
    };
  }

  // ---------------------------------------------------------------- sample marked PDF (made in the browser from the answers on this page)
  function keyOf(i) {
    if (i.type === 'number') return String(i.answer);
    if (i.type === 'list') return (i.answer || []).join(', ');
    if (i.type === 'choice') return i.answer;
    if (i.type === 'parts') return i.parts.map(keyOf);
    return (i.accept || [])[0] || '';
  }
  function wrongOf(i) {
    if (i.type === 'choice') { var o = (i.options || []).filter(function (x) { return String(x.key) !== String(i.answer); })[0]; return o ? o.key : ''; }
    if (i.type === 'number') return String(Number(i.answer) + 2);
    if (i.type === 'parts') return i.parts.map(function (x, k) { return k === 0 ? wrongOf(x) : keyOf(x); });
    if (i.type === 'list') return '1, 2';
    if (i.type === 'fraction') return '1/9';
    if (i.type === 'time') return '3:15';
    return 'not sure';
  }
  function sample(p) {
    var qs = p.questions.filter(function (q) { return !q.removed; });
    var items = qs.map(function (q, i) {
      var kind = i % 4 === 2 ? 'wrong' : i % 9 === 5 ? 'empty' : 'right';
      var got = kind === 'right' ? q.marks : (q.input.type === 'parts' && kind === 'wrong' ? Math.max(0, q.marks - Math.ceil(q.marks / q.input.parts.length)) : 0);
      var it = { n: q.n, got: got, marks: q.marks, correct: kind === 'right', waiting: false, given: kind === 'right' ? keyOf(q.input) : kind === 'wrong' ? wrongOf(q.input) : null };
      if (kind !== 'right') { if (q.learn) it.learn = q.learn; if (q.scheme) it.answer = q.scheme; }
      return it;
    });
    var score = items.reduce(function (a, x) { return a + x.got; }, 0), total = items.reduce(function (a, x) { return a + x.marks; }, 0);
    var pct = total ? Math.round(score * 100 / total) : 0;
    var weak = [];
    items.forEach(function (x, i) { var t = String(qs[i].section || '').replace(/^\s*(section|unit|part)\s+[\w\d]+\s*[:.-]\s*/i, ''); if (!x.correct && t && weak.indexOf(t) < 0) weak.push(t); });
    return { paper: { id: p.id, kind: 'holiday', subject: p.subject, cls: p.cls, parentNote: p.parentNote, questions: qs },
      result: { score: score, total: total, percent: pct, scale: p.scale || null, practise: weak.slice(0, 4), items: items, sentAt: Date.now(),
        sentence: pct >= 80 ? 'Excellent work! Well done.' : pct >= 60 ? 'Good work! Keep it up.' : pct >= 40 ? 'Good try. Read the notes under the questions you missed, then try them again.' : 'Do not give up. Read the notes below and practise with your parent. You will do better.' } };
  }
  var pdfTool = null;
  function samplePdf(id, btn) {
    var p = D.papers.filter(function (x) { return x.id === id; })[0]; if (!p || btn.disabled) return;
    var label = btn.textContent; btn.disabled = true; btn.textContent = 'Making the PDF…';
    pdfTool = pdfTool || new Promise(function (ok, bad) {
      if (window.KaziPdf) return ok();
      var s = document.createElement('script'); s.src = '../kazi-pdf.js?v=4'; s.onload = function () { ok(); }; s.onerror = function () { pdfTool = null; bad(new Error('load')); };
      document.head.appendChild(s);
    });
    var sm = sample(p);
    pdfTool.then(function () {
      return window.KaziPdf.make({ paper: sm.paper, child: { name: 'Sample', cls: p.cls }, result: sm.result, school: D.school, schoolId: D.schoolId, letterhead: D.letterhead,
        date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), picUrl: picSrc });
    }).then(function (doc) { doc.save(window.KaziPdf.fileName({ name: 'Sample', cls: p.cls }, sm.paper, false)); btn.disabled = false; btn.textContent = label; })
      .catch(function () { btn.disabled = false; btn.textContent = label; toast('The PDF could not be made. Try again.', true); });
  }

  function wire() {
    app.querySelectorAll('[data-sample]').forEach(function (b) { b.onclick = function () { samplePdf(b.dataset.sample, b); }; });
    app.querySelectorAll('details.qs').forEach(function (d) { d.ontoggle = function () { openIds[d.dataset.id] = d.open; }; });
    app.querySelectorAll('details.topic').forEach(function (d) { d.ontoggle = function () { openTopics[d.dataset.k] = d.open; }; });
    app.querySelectorAll('.acts button').forEach(function (b) {
      b.onclick = function () {
        var a = b.parentNode; var p = a.dataset.p; var n = +a.dataset.n; var op = b.dataset.op;
        var paper = D.papers.filter(function (x) { return x.id === p; })[0];
        var q = paper.questions.filter(function (x) { return x.n === n; })[0];
        if (op === 'remove' || op === 'restore') {
          if (op === 'remove' && !confirm('Remove question ' + n + '? The pupils will not see it.')) return;
          if (busy) return; busy = true;
          return api('POST', '/kazi/t/edit', { k: K, paperId: p, op: op, n: n }).then(function (r) { after(r, op === 'remove' ? 'Question removed' : 'Question restored'); });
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
          if (d === 'fno') { box.querySelector('.fri').hidden = false; return; }
          if (d === 'ftype') {
            var pp = D.papers.filter(function (x) { return x.id === p; })[0] || {};
            var typed = box.querySelector('.fri input').value.trim().toLowerCase();
            var hit = ((pp.friday && pp.friday.all) || []).filter(function (c) { return c.title.toLowerCase() === typed; })[0];
            if (!hit) return toast('Choose a topic from the list.', true);
            return other(p, hit);
          }
          if (busy) return;
          if (d === 'approve') {
            var bk = (D.papers.filter(function (x) { return x.id === p; })[0] || {}).bank;
            var fr = (D.papers.filter(function (x) { return x.id === p; })[0] || {}).friday;
            if (!confirm(bk ? 'Approve these practice questions? Children of this class can practise with them at once.' : fr ? 'Yes: the weekend homework on this topic goes to the parents at the school\'s hour.' : 'Approve this homework? It goes to the parents when the school presses "Send to parents".')) return;
            busy = true; return api('POST', '/kazi/t/decide', { k: K, paperId: p, decision: 'approve' }).then(function (r) { after(r, 'Approved. Thank you!'); });
          }
          var why = box.querySelector('textarea').value.trim();
          if (why.length < 3) return toast('Write the reason first.', true);
          busy = true; api('POST', '/kazi/t/decide', { k: K, paperId: p, decision: 'return', reason: why }).then(function (r) { after(r, 'Returned with your reason.'); });
        };
      });
    });
    app.querySelectorAll('button[data-ft]').forEach(function (b) {
      b.onclick = function () { var box = b.closest('.decide'); other(box.dataset.p, { id: b.dataset.ft, title: b.textContent }); };
    });
    function other(p, c) {
      if (busy) return;
      if (!confirm('Make the weekend homework on "' + c.title + '" instead? The questions are taken again from the book.')) return;
      busy = true; api('POST', '/kazi/t/decide', { k: K, paperId: p, decision: 'other', topic: c.id }).then(function (r) { after(r, 'Done: the homework is now on ' + c.title + '.'); });
    }
    app.querySelectorAll('details[data-pc]').forEach(function (d) { d.ontoggle = function () { pupilOpen['c:' + d.dataset.pc] = d.open; }; });
    app.querySelectorAll('tr[data-pupil]').forEach(function (r) {
      r.onclick = function () {
        var id = r.dataset.pupil; pupilOpen[id] = !pupilOpen[id]; render();
        if (!pupilOpen[id] || (pupilData[id] && !pupilData[id].error)) return;
        api('POST', '/kazi/t/pupil', { k: K, studentId: id }, 2).then(function (x) {
          pupilData[id] = x && x.ok ? x : { error: (x && (x.messageEn || x.message)) || 'It did not open. Tap again.' }; render();
        });
      };
    });
    app.querySelectorAll('details.scheme').forEach(function (box) {
      var p = box.dataset.sch;
      box.querySelectorAll('button[data-scheme]').forEach(function (b) {
        b.onclick = function () {
          var a = b.dataset.scheme; if (busy) return;
          if (a === 'still' && !confirm('Move the next topic one week later? The topics after it move too.')) return;
          busy = true; api('POST', '/kazi/t/scheme', { k: K, paperId: p, action: a }).then(function (r) { after(r, a === 'confirm' ? 'Scheme confirmed. Thank you!' : 'Moved one week.'); });
        };
      });
      box.querySelectorAll('select[data-mv]').forEach(function (s) {
        s.onchange = function () {
          if (busy) return; busy = true;
          api('POST', '/kazi/t/scheme', { k: K, paperId: p, action: 'move', unit: +s.dataset.mv, week: s.value }).then(function (r) { after(r, 'Topic moved.'); });
        };
      });
    });
    app.querySelectorAll('button[data-schpdf]').forEach(function (b) {
      b.onclick = function () { var p = (D.papers || []).filter(function (x) { return x.id === b.dataset.schpdf; })[0]; if (p) schemePdf(p, b); };
    });
    app.querySelectorAll('button[data-mark]').forEach(function (b) {
      b.onclick = function () {
        var inp = b.parentNode.querySelector('input');
        if (busy) return; busy = true;
        api('POST', '/kazi/t/mark', { k: K, paperId: inp.dataset.p, studentId: inp.dataset.s, n: +inp.dataset.n, got: Number(inp.value) }).then(function (r) { after(r, 'Marks saved'); });
      };
    });
  }

  if (!/^[A-Za-z0-9]{14}$/.test(K)) return message('This link is not complete', 'Open the full link from the SMS.');
  var get = function () { return api('GET', '/kazi/t?k=' + encodeURIComponent(K), null, 3); };
  (window.__ktReq ? window.__ktReq.then(function (d) { return d && (d.__offline || d.__status >= 500) ? get() : d; }) : get()).then(function (d) {
    if (d && d.__offline) return message('No internet', 'Turn on data or WiFi, then open the link again.');
    if (!d || !d.ok) return message('Link not found', (d && (d.messageEn || d.message)) || 'Please contact the school.');
    D = d;
    document.getElementById('school').textContent = d.school || '';
    var tag = document.querySelector('.hero .tag'); if (tag && d.kindWord && !d.bank) tag.textContent = d.kindWord + ' check';
    if (d.mode === 'office' || d.mode === 'review') document.body.classList.add('wide');
    render();
    var go = P.get('p'), pdfId = P.get('pdf');
    if (go || pdfId) { var el = document.getElementById('p-' + (go || pdfId)); if (el) el.scrollIntoView(); }
    if (pdfId) { var b = app.querySelector('[data-sample="' + pdfId.replace(/"/g, '') + '"]'); if (b) b.click(); }
  });
})();
