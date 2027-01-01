/* The new dashboard, as a PREVIEW (Todashboardhtml/preview.html). Only the director opens it: the SMS Worker checks the
 * sign-in (HQ) on every visit; anyone else sees one line and nothing loads. dashboard.html is not changed.
 * Figures: the same code as dashboard.html (SomapFinance.getFinanceRoster / loadSchoolTotals, attendance/<class>/<month>/<day>).
 * Nothing waits forever: each figure shows the last value at once (kept on this phone), then the fresh one,
 * and after 25 s without an answer "Try again".
 */
(function () {
  'use strict';
  var firebaseConfig = {
    apiKey: 'AIzaSyBhONntRE_aRsU0y1YcPZzWud3CBfwH_a8', authDomain: 'somaptestt.firebaseapp.com',
    databaseURL: 'https://somaptestt-default-rtdb.firebaseio.com', projectId: 'somaptestt',
    storageBucket: 'somaptestt.appspot.com', messagingSenderId: '105526245138', appId: '1:105526245138:web:b8e7c0cb82a46e861965cb',
  };
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  var db = firebase.database();
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var P = function (p) { return window.SOMAP && SOMAP.P ? SOMAP.P(p) : p; };
  var ref = function (p) { return db.ref(P(p)); };
  var schoolId = function () { return (window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || 'socrates-school'; };
  var year = function () { return String((window.somapYearContext && somapYearContext.getSelectedYear()) || new Date().getFullYear()); };
  var tsh = function (n) { return 'TSh ' + Math.round(Number(n) || 0).toLocaleString('en-US'); };
  var TIMEOUT = 25000;
  function within(promise, ms) { return Promise.race([promise, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms || TIMEOUT); })]); }
  function once(p) { return within(ref(p).once('value').then(function (s) { return s.val(); })); }
  function when(fn) { return new Promise(function (ok, no) { var t0 = Date.now(); (function look() { var v = fn(); if (v) return ok(v); if (Date.now() - t0 > TIMEOUT) return no(new Error('not loaded')); setTimeout(look, 60); })(); }); }

  // ------------------------------------------------------------------ roles: the same classes as dashboard.html
  var ROLES = [['admin', 'Admin / Director'], ['accountant', 'Accountant'], ['headteacher', 'Head teacher'], ['teacher', 'Teacher'], ['parent', 'Parent']];
  var FIN = ['admin', 'accountant', 'head_finance', 'director', 'administrator', 'finance_manager'];
  var seeAs = localStorage.getItem('role') || 'admin';
  function can(t) {
    if (t.hq) return state.isHq && seeAs === 'admin';
    if (t.director) return seeAs === 'admin'; // the director's own accounts, as on dashboard.html
    if (t.socrates && schoolId() !== 'socrates-school') return false;
    if (!t.roles) return true;
    var r = seeAs === 'head_teacher' ? 'headteacher' : seeAs;
    return t.roles.indexOf(r) >= 0 || (r === 'headteacher' && t.roles.indexOf('head_teacher') >= 0);
  }

  // ------------------------------------------------------------------ tiles (real pages only)
  function calYear() { var d = new Date(Date.now() + 3 * 3600 * 1000); return d.getUTCFullYear() + (d.getUTCMonth() >= 9 ? 1 : 0); }
  function groups() {
    return [
      ['💰', 'Money', [
        { e: '💵', t: 'Finance', s: 'Collections, dues, record a payment', h: 'finance.html' },
        { e: '✅', t: 'Payment Approvals', s: 'Approve or reject', h: 'Todashboardhtml/approvals.html', roles: ['admin'] },
        { e: '📒', t: 'Debt Management', s: 'Payables and receivables', h: 'debtmanagement.html', roles: FIN },
        { e: '🧾', t: 'Payroll', s: 'Staff salaries and slips', h: 'financehtml/payroll.html', roles: ['accountant', 'admin'] },
        { e: '📊', t: 'Financial Statements', s: 'Income, balance, cash flow', h: 'Tofinancehtml/financialstatements/fs_dashboard.html', roles: FIN },
        { e: '🏦', t: 'Bank Audit', s: 'Statements vs records', h: 'Tofinancehtml/bank-audit-analyzer.html', roles: FIN },
        { e: '🔁', t: 'Reclassify Payments', s: 'Move a payment', h: 'Tofinancehtml/reclassify_financepayments.html', roles: ['admin'] },
        { e: '✏️', t: 'Payment Edits', s: 'Fix a payment (via approvals)', h: 'Tofinancehtml/paymentedits.html', roles: ['admin'] },
        { e: '📘', t: 'Cashbook & Budgets', s: 'Money memory', h: 'societycashbook/societycashbook.html' },
        { e: '🛒', t: 'Market', s: 'Soko Huru', h: 'marketing/index.html' },
      ]],
      ['🎓', 'Academic', [
        { e: '🏫', t: 'School ERP', s: 'Classes, results, reports', h: 'schoolerp.html' },
        { e: '🗓️', t: 'Timetable', s: 'Create and manage', h: 'workershtml/Toworkertaskshtml/timetable.html', roles: ['teacher', 'admin'] },
        { e: '📚', t: 'Books', s: 'Digital shelf, upload', h: 'Bookshtml/upload.html' },
        { e: '🩹', t: 'Remedial', s: 'Class 4 & 7', h: 'dashboard.html?openRemedial=1' },
        { e: '🧮', t: 'Exam Average Rules', s: 'Which sittings count', h: 'Toacademichtml/examrules.html', director: true },
        { e: '🎒', t: 'Pre-Form One', s: 'Prep centre', h: 'preformonehtml/prefonedashboard.html' },
        { e: '🏆', t: 'Graduation', s: 'Ceremony kit', h: 'Tostaffhtml/graduation.html', director: true },
      ]],
      ['👥', 'People', [
        { e: '✅', t: 'Attendance', s: 'Mark today\'s roll call', h: 'attendance.html' },
        { e: '👩‍🎓', t: 'Student List', s: 'Your class', h: 'ToSchoolerp/studentlist.html', roles: ['teacher'] },
        { e: '➕', t: 'New Admission', s: 'Register a pupil', h: 'ToSchoolerp/admission.html', roles: ['accountant', 'admin'] },
        { e: '🙋', t: 'Permission / Leave', s: 'Requests and approvals', h: 'workershtml/workerspermission.html?view=review' },
        { e: '⚖️', t: 'Discipline', s: 'Incidents and care', h: 'ToSchoolerp/discipline.html' },
        { e: '👷', t: 'Workers Hub', s: 'Staff records', h: 'workershtml/workersadmission.html', roles: ['admin'] },
        { e: '🤝', t: 'Volunteers', s: 'Support teams', h: 'volunteershtml/volunteers.html', roles: ['admin'] },
        { e: '👪', t: 'My Child', s: 'Parent view', h: 'parent.html', roles: ['parent'] },
      ]],
      ['💬', 'Communication', [
        { e: '💬', t: 'Mawasiliano', s: 'SMS to parents, homework', h: 'smshtml/sms.html', roles: ['admin', 'accountant', 'headteacher', 'head_teacher'] },
        { e: '🛰️', t: 'SMS HQ', s: 'Balance and all schools', h: 'somapappv1multischool/hq-sms.html', hq: true },
        { e: '✉️', t: 'Letters & Minutes', s: 'Letters and signatures', h: 'letters.html', roles: ['admin'] },
      ]],
      ['🏛️', 'School', [
        { e: '📅', t: 'Calendar ' + calYear(), s: 'Country and school calendar', h: 'workershtml/Toworkertaskshtml/school_calendar.html?cyear=' + calYear() + '#country', roles: ['admin', 'headteacher', 'head_teacher'] },
        { e: '🚌', t: 'Transport', s: 'Buses, routes, payments', h: 'transporthtml/transport.html', roles: ['admin'] },
        { e: '🚏', t: 'Transport Attendance', s: 'Who rode today', h: 'transporthtml/transportattendance.html', roles: ['admin'] },
        { e: '📦', t: 'Inventory', s: 'Reports, repairs, approvals', h: 'workershtml/inventoryreports.html', roles: ['admin', 'headteacher', 'head_teacher'] },
        { e: '🏫', t: 'School Approvals (HQ)', s: 'New schools', h: 'somapappv1multischool/hq-approvals.html', roles: ['admin'], socrates: true },
        { e: '🏛️', t: 'School Story', s: 'History and gallery', h: 'volunteershtml/schoolstory-admin.html', roles: ['admin'] },
        { e: '🛠️', t: 'Control Hub & Admin Tools', s: 'Daily tasks, add school, class emails (current dashboard)', h: 'dashboard.html', roles: ['admin'] },
        { e: '🚪', t: 'Log out', s: 'End this session', act: 'logout' },
      ]],
    ];
  }
  function paintGroups() {
    var open = JSON.parse(sessionStorage.getItem('somap.preview.open') || '[]');
    $('groups').innerHTML = groups().map(function (g) {
      var list = g[2].filter(can);
      if (!list.length) return '';
      return '<details class="grp" data-g="' + esc(g[1]) + '"' + (open.indexOf(g[1]) >= 0 ? ' open' : '') + '><summary><span>' + g[0] + '</span>' + esc(g[1]) + '<em>' + list.length + '</em></summary><div class="tiles">' +
        list.map(function (t) {
          var inner = '<span class="e">' + t.e + '</span><span><b>' + esc(t.t) + '</b><small>' + esc(t.s) + '</small></span>';
          return t.act ? '<button class="tile" type="button" data-act="' + t.act + '" style="border:0;text-align:left;cursor:pointer">' + inner + '</button>' : '<a class="tile" href="../' + t.h + '">' + inner + '</a>';
        }).join('') + '</div></details>';
    }).join('');
    $('groups').querySelectorAll('details').forEach(function (d) {
      d.addEventListener('toggle', function () {
        var o = [].slice.call($('groups').querySelectorAll('details[open]')).map(function (x) { return x.dataset.g; });
        sessionStorage.setItem('somap.preview.open', JSON.stringify(o));
      });
    });
    var lo = $('groups').querySelector('[data-act="logout"]');
    if (lo) lo.onclick = function () { firebase.auth().signOut().then(function () { location.href = '../index.html'; }); };
  }

  // ------------------------------------------------------------------ the 4 numbers (same code as dashboard.html)
  var state = { isHq: false, nums: {}, needs: {}, bell: [] };
  var NUMS = [['students', 'Students'], ['attendance', 'Attendance today'], ['collected', 'Collected'], ['outstanding', 'Outstanding']];
  var cacheKey = function () { return 'somap.preview.' + schoolId() + '.' + year(); };
  function paintNums() {
    $('nums').innerHTML = NUMS.map(function (n) {
      var v = state.nums[n[0]];
      var money = n[0] === 'collected' || n[0] === 'outstanding';
      var body = v == null ? '<span class="sk"></span>' : v.err ? '<b>—</b><button class="again" data-again="1" type="button">Could not load · Try again</button>' : '<b>' + esc(v.text) + '</b>' + (v.sub ? '<small>' + esc(v.sub) + '</small>' : '');
      return '<div class="num' + (money ? ' money' : '') + '"><span>' + n[1] + '</span>' + body + '</div>';
    }).join('');
    $('nums').querySelectorAll('[data-again]').forEach(function (b) { b.onclick = loadAll; });
  }
  function keep() {
    var c = {}; Object.keys(state.nums).forEach(function (k) { if (state.nums[k] && !state.nums[k].err) c[k] = state.nums[k]; });
    try { localStorage.setItem(cacheKey(), JSON.stringify({ at: Date.now(), nums: c })); } catch (_) {}
  }
  function setNum(k, v) { state.nums[k] = v; paintNums(); keep(); }
  function dateKeys(y) { // dashboard.html buildDateKeys
    var today = new Date(); today.setFullYear(Number(y));
    var m = String(today.getMonth() + 1).padStart(2, '0'); var d = String(today.getDate()).padStart(2, '0');
    return { month: today.getFullYear() + '-' + m, day: today.getFullYear() + '-' + m + '-' + d };
  }
  function loadNumbers(y) {
    return when(function () { return window.SomapFinance && SomapFinance.getFinanceRoster; }).then(function () {
      var totals = within(SomapFinance.loadSchoolTotals(y)).then(function (t) {
        setNum('collected', { text: tsh(t.collected), sub: 'Year ' + y });
        setNum('outstanding', { text: tsh(t.outstanding), sub: 'of ' + tsh(t.due) + ' due' });
      }).catch(function () { setNum('collected', { err: 1 }); setNum('outstanding', { err: 1 }); });
      var roster = within(SomapFinance.getFinanceRoster(y)).then(function (rows) {
        var list = (rows || []).map(function (r) { return { cls: String(r.classLevel || r.className || '').trim(), phone: r.parentContact || (r.rawStudent && r.rawStudent.primaryParentContact) || '' }; });
        setNum('students', { text: String(list.length), sub: 'Live count' });
        needNoPhone(list);
        var k = dateKeys(y);
        var classes = Array.from(new Set(list.map(function (s) { return s.cls; }).filter(Boolean)));
        var present = 0;
        return Promise.all(classes.map(function (c) {
          return once('attendance/' + c + '/' + k.month + '/' + k.day).then(function (recs) {
            Object.values(recs || {}).forEach(function (r) { if (String((r && r.daily) || '').toUpperCase() === 'P') present++; });
          });
        })).then(function () {
          var rate = list.length ? Math.round((present / list.length) * 1000) / 10 : 0;
          setNum('attendance', { text: rate + '%', sub: present + ' present of ' + list.length });
        }).catch(function () { setNum('attendance', { err: 1 }); });
      }).catch(function () { setNum('students', { err: 1 }); setNum('attendance', { err: 1 }); state.needs.phone = { err: 1 }; paintNeeds(); });
      return Promise.all([totals, roster]);
    }).catch(function () { NUMS.forEach(function (n) { if (!state.nums[n[0]] || !state.nums[n[0]].text) state.nums[n[0]] = { err: 1 }; }); paintNums(); });
  }

  // ------------------------------------------------------------------ needs you today + the bell (real counts only)
  function paintNeeds() {
    var N = state.needs;
    var rows = [
      ['approvals', '✅', 'Approvals waiting', 'Todashboardhtml/approvals.html', ['admin']],
      ['phone', '📵', 'Parents without an SMS number', 'ToSchoolerp/studentlist.html', ['admin', 'accountant', 'headteacher']],
      ['repairs', '🔧', 'Stalled repairs', 'workershtml/inventoryreports.html', ['admin', 'headteacher']],
      ['date', '📅', 'Next date', 'workershtml/Toworkertaskshtml/school_calendar.html?cyear=' + calYear() + '#country', null],
    ];
    $('needs').innerHTML = rows.filter(function (r) { return can({ roles: r[4] || undefined }); }).map(function (r) {
      var v = N[r[0]];
      var n = v == null ? '<span class="sk" style="width:34px"></span>' : v.err ? '<small>could not load</small>' : esc(v.n);
      var cls = v && !v.err && r[0] !== 'date' ? (Number(v.n) ? ' hot' : ' ok') : '';
      return '<a class="need' + cls + '" href="../' + r[3] + '"><span class="ic">' + r[1] + '</span><span class="tx"><b>' + r[2] + '</b><small>' + esc((v && v.sub) || '') + '</small></span><span class="n">' + n + '</span></a>';
    }).join('');
    paintBell();
  }
  function paintBell() {
    var items = state.bell.filter(function (b) { return b.n > 0 && can({ roles: b.roles }); });
    var total = items.reduce(function (t, b) { return t + b.n; }, 0);
    $('bell').innerHTML = '🔔' + (total ? '<i>' + (total > 99 ? '99+' : total) + '</i>' : '');
    $('bell').setAttribute('aria-label', total ? total + ' things waiting' : 'Nothing waiting');
    $('bellPanel').innerHTML = items.length ? items.map(function (b) { return '<a class="row" href="../' + b.h + '"><span>' + b.e + '</span><span>' + esc(b.t) + '</span><b>' + b.n + '</b></a>'; }).join('') : '<div class="none">Nothing waiting.</div>';
  }
  function bellSet(key, item) { state.bell = state.bell.filter(function (b) { return b.key !== key; }); if (item) { item.key = key; state.bell.push(item); } paintBell(); }

  function isPendingLike(v) { return v && typeof v === 'object' && (v.sourceModule != null || v.modulePayload != null || v.amountPaidNow != null || v.amount != null || v.studentAdm != null || v.studentName != null); }
  function countPending(tree, seen) { // approvals.js flattenPendingTree
    Object.entries(tree || {}).forEach(function (e) {
      var k = e[0]; var v = e[1];
      if (!v || typeof v !== 'object') return;
      if (isPendingLike(v)) { seen[k] = 1; return; }
      if (!(Number(k) >= 2025)) return;
      Object.entries(v).forEach(function (x) { if (isPendingLike(x[1])) seen[x[0]] = 1; });
    });
  }
  function loadApprovals() {
    var reads = [once('approvalsPending')];
    if (schoolId() === 'socrates-school') reads.push(within(db.ref('schools/socrates-school/approvalsPending').once('value').then(function (s) { return s.val(); })).catch(function () { return null; }));
    return Promise.all(reads).then(function (r) {
      var seen = {}; r.forEach(function (t) { countPending(t, seen); });
      var n = Object.keys(seen).length;
      state.needs.approvals = { n: n, sub: n ? 'Payments and changes to approve' : 'All done' }; paintNeeds();
      bellSet('approvals', { e: '✅', t: 'Approvals waiting', n: n, h: 'Todashboardhtml/approvals.html', roles: ['admin'] });
    }).catch(function () { state.needs.approvals = { err: 1 }; paintNeeds(); });
  }
  function needNoPhone(list) {
    var core = window.SomapSmsCore || window.smsCore || null;
    var valid = function (p) {
      if (core && core.normalizeTzPhone) return String(p || '').split(/[,/;]|\s{2,}/).some(function (x) { return core.normalizeTzPhone(x).status === 'VALID'; });
      return /(\+?255|0)[67]\d{8}/.test(String(p || '').replace(/[\s-]/g, ''));
    };
    var n = list.filter(function (s) { return !valid(s.phone); }).length;
    state.needs.phone = { n: n, sub: n ? 'Pupils whose parent cannot get SMS' : 'Every pupil has a number' }; paintNeeds();
  }
  function loadRepairs(y) {
    return Promise.all([once('years/' + y + '/inventoryDocket/repairs'), once('years/' + y + '/inventoryDocket/settings').then(function (s) { return s || once('years/' + (Number(y) - 1) + '/inventoryDocket/settings'); })]).then(function (r) {
      var days = Number((r[1] && r[1].stalledRepairDays) || 7);
      var OPEN = ['reported', 'assigned', 'inProgress', 'repaired'];
      var today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
      var age = function (x) { var from = x.reportYmd || new Date(Number(x.reportedAt || Date.now()) + 3 * 3600 * 1000).toISOString().slice(0, 10); return Math.round((Date.parse(today + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000); };
      var n = Object.values(r[0] || {}).filter(function (x) { return x && OPEN.indexOf(x.status) >= 0 && age(x) > days; }).length;
      state.needs.repairs = { n: n, sub: n ? 'Open more than ' + days + ' days' : 'None stuck' }; paintNeeds();
      bellSet('repairs', { e: '🔧', t: 'Stalled repairs', n: n, h: 'workershtml/inventoryreports.html', roles: ['admin', 'headteacher'] });
    }).catch(function () { state.needs.repairs = { err: 1 }; paintNeeds(); });
  }
  function loadLeave(y) {
    return once('years/' + y + '/workerPermissions').then(function (t) {
      var n = Object.values(t || {}).filter(function (r) { return r && r.status === 'pending'; }).length;
      bellSet('leave', { e: '🙋', t: 'Permission requests', n: n, h: 'workershtml/workerspermission.html?view=review', roles: ['admin', 'headteacher'] });
    }).catch(function () {});
  }
  function loadDebts() { // dashboard.html loadDebtHubBadge: overdue debts
    return once('debtManagement/debts').then(function (t) {
      var today = new Date(); today.setHours(0, 0, 0, 0); var n = 0;
      Object.values(t || {}).forEach(function (d) {
        var st = String((d && d.status) || '').toLowerCase();
        if (['fully_settled', 'fully settled', 'cancelled', 'written_off', 'written off'].indexOf(st) >= 0) return;
        var bal = Number(d.officialBalance != null ? d.officialBalance : d.principalAmount != null ? d.principalAmount : 0) || 0;
        var raw = d.nextDueDate || d.firstDueDate || d.expectedSettlementDate;
        if (!raw || bal <= 0) return;
        var due = new Date(raw); if (isNaN(due.getTime())) return; due.setHours(0, 0, 0, 0);
        if (due < today) n++;
      });
      bellSet('debts', { e: '📒', t: 'Debts overdue', n: n, h: 'debtmanagement.html', roles: FIN });
    }).catch(function () {});
  }
  function loadNextDate() {
    return when(function () { return window.SomapSchoolCalendar; }).then(function (C) {
      var today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
      var y = Number(today.slice(0, 4));
      var all = [y, y + 1].map(function (yy) {
        return within(C.listSchoolCalendarEntries(yy, { schoolId: schoolId() })).catch(function () { return []; }).then(function (list) {
          var hol = []; try { hol = C.getCountryPublicHolidayEntries(yy) || []; } catch (_) {}
          return (list || []).concat(hol);
        });
      });
      return Promise.all(all).then(function (r) {
        var next = [].concat(r[0], r[1]).map(function (e) { return { d: String(e.startDate || e.date || '').slice(0, 10), t: e.title || e.name || '' }; })
          .filter(function (e) { return e.d && e.d >= today && e.t; }).sort(function (a, b) { return a.d.localeCompare(b.d); })[0];
        if (!next) { state.needs.date = { n: '—', sub: 'Nothing on the calendar' }; return paintNeeds(); }
        var days = Math.round((Date.parse(next.d + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
        var nice = new Date(next.d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        state.needs.date = { n: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : nice, sub: next.t + (days > 1 ? ' · in ' + days + ' days' : '') }; paintNeeds();
      });
    }).catch(function () { state.needs.date = { err: 1 }; paintNeeds(); });
  }

  function loadAll() {
    var y = year();
    state.nums = {}; state.needs = {}; state.bell = [];
    try { var c = JSON.parse(localStorage.getItem(cacheKey()) || 'null'); if (c && c.nums) { state.nums = c.nums; Object.keys(state.nums).forEach(function (k) { state.nums[k].sub = (state.nums[k].sub || '') + ' · updating…'; }); } } catch (_) {}
    paintNums(); paintNeeds(); paintGroups();
    loadNumbers(y); loadApprovals(); loadRepairs(y); loadLeave(y); loadDebts(); loadNextDate();
  }

  // ------------------------------------------------------------------ start: only the director
  $('seeAs').innerHTML = ROLES.map(function (r) { return '<option value="' + r[0] + '"' + (r[0] === seeAs ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('');
  $('seeAs').onchange = function () { seeAs = this.value; paintNeeds(); paintGroups(); };
  $('bell').onclick = function (e) { e.stopPropagation(); $('bellPanel').hidden = !$('bellPanel').hidden; };
  document.addEventListener('click', function (e) { if (!$('bellPanel').hidden && !$('bellPanel').contains(e.target)) $('bellPanel').hidden = true; });
  $('year').addEventListener('change', function () { setTimeout(loadAll, 0); });
  function deny(msg) { $('gate').innerHTML = '<b>' + esc(msg) + '</b><a class="btnx" href="../dashboard.html">Open the dashboard</a>'; }
  firebase.auth().onAuthStateChanged(function (user) {
    if (!user) { location.href = '../index.html'; return; }
    var svc = window.SomapSms && SomapSms.create();
    if (!svc) return deny('Could not check your sign-in. Try again.');
    within(svc.me(schoolId()), 20000).then(function (me) {
      if (!me || !me.isHq) return deny('This preview is for the director only.');
      state.isHq = true;
      try {
        var s = SOMAP.getSchool && SOMAP.getSchool();
        $('schoolName').textContent = ((s && s.name) || schoolId()) + ' · preview';
      } catch (_) { $('schoolName').textContent = 'Preview'; }
      $('gate').hidden = true; $('app').hidden = false;
      loadAll();
    }).catch(function () { deny('Could not check your sign-in. Check the network and open again.'); });
  });
})();
