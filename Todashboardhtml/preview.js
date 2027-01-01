/* The new dashboard, as a PREVIEW (Todashboardhtml/preview.html). Only the director opens it: the SMS Worker checks the
 * sign-in (HQ) on every visit; anyone else sees one line and nothing loads. dashboard.html is not changed.
 * Figures: the same code as dashboard.html (SomapFinance.getFinanceRoster / loadSchoolTotals, attendance/<class>/<month>/<day>).
 * Graphs (small, all real): fees by payment month this year beside last year (the same finance entries as "Collected"),
 * attendance of the last 10 school days (the same roll-call records), children who did homework or practice this week
 * (the Worker's "Maendeleo" count). A graph with no data is one line.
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
  function short(n) { // one line on a phone: TSh 279.6M
    var v = Math.abs(Number(n) || 0); var s = (Number(n) || 0) < 0 ? '-' : '';
    var f = function (x) { return (Math.round(x * 10) / 10).toString(); };
    if (v >= 1e9) return 'TSh ' + s + f(v / 1e9) + 'B';
    if (v >= 1e6) return 'TSh ' + s + f(v / 1e6) + 'M';
    if (v >= 1e3) return 'TSh ' + s + f(v / 1e3) + 'K';
    return 'TSh ' + s + Math.round(v);
  }
  var eatDay = function (ms) { return new Date((ms == null ? Date.now() : ms) + 3 * 3600 * 1000).toISOString().slice(0, 10); };
  var TIMEOUT = 25000;
  function within(promise, ms) { return Promise.race([promise, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms || TIMEOUT); })]); }
  function once(p, ms) { return within(ref(p).once('value').then(function (s) { return s.val(); }), ms); }
  function when(fn) { return new Promise(function (ok, no) { var t0 = Date.now(); (function look() { var v = fn(); if (v) return ok(v); if (Date.now() - t0 > TIMEOUT) return no(new Error('not loaded')); setTimeout(look, 60); })(); }); }

  // ------------------------------------------------------------------ one set of line icons
  var ICONS = {
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M21.5 20a6.5 6.5 0 0 0-4-6"/>',
    calcheck: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M8.5 15l2.5 2.5 4.5-5"/>',
    wallet: '<path d="M4 7V6a2 2 0 0 1 2-2h11v3"/><rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M21 11.5h-4a2 2 0 0 0 0 4h4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
    phoneoff: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2M3 3l18 18"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5l-9.4 9.4a2.1 2.1 0 0 1-3-3z"/><path d="M14.7 6.3L17 4"/>',
    cal: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    coins: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
    cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2.5 9 2.5 12 0v-5M22 9v6"/>',
    chat: '<path d="M4 5.5h16v10.5H9.5L5 20v-4H4z"/>',
    school: '<path d="M3 21h18M5 21V10l7-5 7 5v11M10 21v-5h4v5"/>',
    book: '<path d="M12 6.5C10.5 5 8 4.5 4 4.5v14c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-14c-4 0-6.5.5-8 2zM12 6.5v14"/>',
    chart: '<path d="M4 20V11M10 20V5M16 20v-7M21 20H3"/>',
    bank: '<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    swap: '<path d="M17 3l4 4-4 4M3 7h18M7 21l-4-4 4-4M21 17H3"/>',
    cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h12L22 7H6"/>',
    grid: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 10h18M9 10v11M15 10v11"/>',
    heart: '<path d="M12 20s-8-4.5-8-10a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.5-8 10-8 10z"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3.5 4M16 6h3a3 3 0 0 1-3.5 4M12 13v4M8.5 21h7M9.5 17h5v4"/>',
    userplus: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>',
    scale: '<path d="M12 3v18M6 21h12M4 7h16M7 7l-3 7a3 3 0 0 0 6 0zM17 7l-3 7a3 3 0 0 0 6 0z"/>',
    case: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
    antenna: '<path d="M5 19a10 10 0 0 1 0-14M19 5a10 10 0 0 1 0 14M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7"/><circle cx="12" cy="12" r="1.5"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 7.5l9 6 9-6"/>',
    bus: '<rect x="4" y="3" width="16" height="15" rx="3"/><path d="M4 11h16M7 18v3M17 18v3"/><circle cx="8" cy="14.5" r="1"/><circle cx="16" cy="14.5" r="1"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    box: '<path d="M3 7.5L12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5l9 4.5 9-4.5M12 12v9"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
    photo: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
    doc: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h7"/>',
    child: '<circle cx="12" cy="6" r="3"/><path d="M7 21v-6l-2-3 4-2h6l4 2-2 3v6M10 21v-4h4v4"/>',
  };
  function ic(name) { return '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || ICONS.doc) + '</svg>'; }

  // ------------------------------------------------------------------ roles: the same classes as dashboard.html
  var ROLES = [['admin', 'Admin / Director'], ['accountant', 'Accountant'], ['headteacher', 'Head teacher'], ['teacher', 'Teacher'], ['parent', 'Parent']];
  var FIN = ['admin', 'accountant', 'head_finance', 'director', 'administrator', 'finance_manager'];
  var seeAs = localStorage.getItem('role') || 'admin';
  if (!ROLES.some(function (r) { return r[0] === seeAs; })) seeAs = seeAs === 'head_teacher' ? 'headteacher' : 'admin';
  function can(t) {
    if (t.hq) return state.isHq && seeAs === 'admin';
    if (t.director) return seeAs === 'admin'; // the director's own accounts, as on dashboard.html
    if (t.socrates && schoolId() !== 'socrates-school') return false;
    if (!t.roles) return true;
    var r = seeAs === 'head_teacher' ? 'headteacher' : seeAs;
    return t.roles.indexOf(r) >= 0 || (r === 'headteacher' && t.roles.indexOf('head_teacher') >= 0);
  }

  // ------------------------------------------------------------------ groups and their pages (real pages only)
  function calYear() { var d = new Date(Date.now() + 3 * 3600 * 1000); return d.getUTCFullYear() + (d.getUTCMonth() >= 9 ? 1 : 0); }
  function groups() {
    return [
      ['coins', 'Money', [
        { e: 'wallet', t: 'Finance', s: 'Collections, dues, record a payment', h: 'finance.html' },
        { e: 'check', t: 'Payment Approvals', s: 'Approve or reject', h: 'Todashboardhtml/approvals.html', roles: ['admin'] },
        { e: 'doc', t: 'Debt Management', s: 'Payables and receivables', h: 'debtmanagement.html', roles: FIN },
        { e: 'case', t: 'Payroll', s: 'Staff salaries and slips', h: 'financehtml/payroll.html', roles: ['accountant', 'admin'] },
        { e: 'chart', t: 'Financial Statements', s: 'Income, balance, cash flow', h: 'Tofinancehtml/financialstatements/fs_dashboard.html', roles: FIN },
        { e: 'bank', t: 'Bank Audit', s: 'Statements vs records', h: 'Tofinancehtml/bank-audit-analyzer.html', roles: FIN },
        { e: 'swap', t: 'Reclassify Payments', s: 'Move a payment', h: 'Tofinancehtml/reclassify_financepayments.html', roles: ['admin'] },
        { e: 'edit', t: 'Payment Edits', s: 'Fix a payment (via approvals)', h: 'Tofinancehtml/paymentedits.html', roles: ['admin'] },
        { e: 'book', t: 'Cashbook & Budgets', s: 'Money memory', h: 'societycashbook/societycashbook.html' },
        { e: 'cart', t: 'Market', s: 'Soko Huru', h: 'marketing/index.html' },
      ]],
      ['cap', 'Academic', [
        { e: 'school', t: 'School ERP', s: 'Classes, results, reports', h: 'schoolerp.html' },
        { e: 'grid', t: 'Timetable', s: 'Create and manage', h: 'workershtml/Toworkertaskshtml/timetable.html', roles: ['teacher', 'admin'] },
        { e: 'book', t: 'Books', s: 'Digital shelf, upload', h: 'Bookshtml/upload.html' },
        { e: 'heart', t: 'Remedial', s: 'Class 4 & 7', h: 'dashboard.html?openRemedial=1' },
        { e: 'sliders', t: 'Exam Average Rules', s: 'Which sittings count', h: 'Toacademichtml/examrules.html', director: true },
        { e: 'cap', t: 'Pre-Form One', s: 'Prep centre', h: 'preformonehtml/prefonedashboard.html' },
        { e: 'trophy', t: 'Graduation', s: 'Ceremony kit', h: 'Tostaffhtml/graduation.html', director: true },
      ]],
      ['users', 'People', [
        { e: 'calcheck', t: 'Attendance', s: 'Mark today\'s roll call', h: 'attendance.html' },
        { e: 'users', t: 'Student List', s: 'Your class', h: 'ToSchoolerp/studentlist.html', roles: ['teacher'] },
        { e: 'userplus', t: 'New Admission', s: 'Register a pupil', h: 'ToSchoolerp/admission.html', roles: ['accountant', 'admin'] },
        { e: 'cal', t: 'Permission / Leave', s: 'Requests and approvals', h: 'workershtml/workerspermission.html?view=review' },
        { e: 'scale', t: 'Discipline', s: 'Incidents and care', h: 'ToSchoolerp/discipline.html' },
        { e: 'case', t: 'Workers Hub', s: 'Staff records', h: 'workershtml/workersadmission.html', roles: ['admin'] },
        { e: 'heart', t: 'Volunteers', s: 'Support teams', h: 'volunteershtml/volunteers.html', roles: ['admin'] },
        { e: 'child', t: 'My Child', s: 'Parent view', h: 'parent.html', roles: ['parent'] },
      ]],
      ['chat', 'Communication', [
        { e: 'chat', t: 'Mawasiliano', s: 'SMS to parents, homework', h: 'smshtml/sms.html', roles: ['admin', 'accountant', 'headteacher', 'head_teacher'] },
        { e: 'antenna', t: 'SMS HQ', s: 'Balance and all schools', h: 'somapappv1multischool/hq-sms.html', hq: true },
        { e: 'mail', t: 'Letters & Minutes', s: 'Letters and signatures', h: 'letters.html', roles: ['admin'] },
      ]],
      ['school', 'School', [
        { e: 'cal', t: 'Calendar ' + calYear(), s: 'Country and school calendar', h: 'workershtml/Toworkertaskshtml/school_calendar.html?cyear=' + calYear() + '#country', roles: ['admin', 'headteacher', 'head_teacher'] },
        { e: 'bus', t: 'Transport', s: 'Buses, routes, payments', h: 'transporthtml/transport.html', roles: ['admin'] },
        { e: 'pin', t: 'Transport Attendance', s: 'Who rode today', h: 'transporthtml/transportattendance.html', roles: ['admin'] },
        { e: 'box', t: 'Inventory', s: 'Reports, repairs, approvals', h: 'workershtml/inventoryreports.html', roles: ['admin', 'headteacher', 'head_teacher'] },
        { e: 'school', t: 'School Approvals (HQ)', s: 'New schools', h: 'somapappv1multischool/hq-approvals.html', roles: ['admin'], socrates: true },
        { e: 'photo', t: 'School Story', s: 'History and gallery', h: 'volunteershtml/schoolstory-admin.html', roles: ['admin'] },
        { e: 'gear', t: 'Control Hub & Admin Tools', s: 'Daily tasks, add school, class emails (current dashboard)', h: 'dashboard.html', roles: ['admin'] },
        { e: 'logout', t: 'Log out', s: 'End this session', act: 'logout' },
      ]],
    ];
  }
  var openGroup = sessionStorage.getItem('somap.preview.group') || '';
  function paintGroups() {
    var gs = groups().map(function (g) { return { icon: g[0], name: g[1], list: g[2].filter(can) }; }).filter(function (g) { return g.list.length; });
    if (!gs.some(function (g) { return g.name === openGroup; })) openGroup = '';
    $('gcards').innerHTML = gs.map(function (g) {
      var few = g.list.slice(0, 3).map(function (t) { return t.t; }).join(', ') + (g.list.length > 3 ? '…' : '');
      return '<button class="gcard" type="button" data-g="' + esc(g.name) + '" aria-expanded="' + (g.name === openGroup) + '"><span class="ic">' + ic(g.icon) + '</span><span class="t"><b>' + esc(g.name) + '</b><small>' + g.list.length + ' pages<em> · ' + esc(few) + '</em></small></span></button>';
    }).join('');
    var g = gs.filter(function (x) { return x.name === openGroup; })[0];
    $('gopen').hidden = !g;
    $('gopen').innerHTML = g ? '<div class="top">' + esc(g.name) + '<button type="button" data-close="1">Close</button></div><div class="tiles">' + g.list.map(function (t) {
      var inner = '<span class="ic">' + ic(t.e) + '</span><span><b>' + esc(t.t) + '</b><small>' + esc(t.s) + '</small></span>';
      return t.act ? '<button class="tile" type="button" data-act="' + t.act + '" style="border:0">' + inner + '</button>' : '<a class="tile" href="../' + t.h + '">' + inner + '</a>';
    }).join('') + '</div>' : '';
    $('gcards').querySelectorAll('.gcard').forEach(function (b) {
      b.onclick = function () {
        openGroup = openGroup === b.dataset.g ? '' : b.dataset.g;
        sessionStorage.setItem('somap.preview.group', openGroup); paintGroups();
        if (openGroup && $('gopen').getBoundingClientRect().top > innerHeight - 80) $('gopen').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
    });
    var cl = $('gopen').querySelector('[data-close]');
    if (cl) cl.onclick = function () { openGroup = ''; sessionStorage.setItem('somap.preview.group', ''); paintGroups(); };
    var lo = $('gopen').querySelector('[data-act="logout"]');
    if (lo) lo.onclick = function () { firebase.auth().signOut().then(function () { location.href = '../index.html'; }); };
  }

  // ------------------------------------------------------------------ the 4 numbers (same code as dashboard.html)
  var state = { isHq: false, nums: {}, needs: {}, bell: [], graphs: {}, full: {} };
  var NUMS = [['students', 'Students', 'users', 'blue'], ['attendance', 'Attendance today', 'calcheck', 'teal'], ['collected', 'Collected', 'wallet', 'green'], ['outstanding', 'Outstanding', 'clock', 'amber']];
  var cacheKey = function () { return 'somap.preview.' + schoolId() + '.' + year(); };
  function paintNums() {
    $('nums').innerHTML = NUMS.map(function (n) {
      var v = state.nums[n[0]];
      var body;
      if (v == null) body = '<span class="v"><span class="sk"></span></span><span class="sub"><span class="sk" style="width:40%"></span></span>';
      else if (v.err) body = '<span class="v">—</span><button class="again" data-again="1" type="button">Could not load · Try again</button>';
      else {
        var money = v.money != null;
        var full = state.full[n[0]];
        var text = money ? (full ? tsh(v.money) : short(v.money)) : v.text;
        body = '<span class="v' + (money ? ' tap' + (full ? ' full' : '') : '') + '"' + (money ? ' data-k="' + n[0] + '" title="Tap for the full number"' : '') + '>' + esc(text) + '</span>' +
          (v.pct != null ? '<span class="meter" title="' + v.pct + '% of the year\'s fees paid"><b style="width:' + Math.max(1, Math.min(100, v.pct)) + '%"></b></span>' : '') +
          '<span class="sub">' + esc(v.sub || '') + '</span>';
      }
      return '<div class="num c-' + n[3] + '"><span class="hd"><span class="ic">' + ic(n[2]) + '</span>' + n[1] + '</span>' + body + '</div>';
    }).join('');
    $('nums').querySelectorAll('[data-again]').forEach(function (b) { b.onclick = loadAll; });
    $('nums').querySelectorAll('[data-k]').forEach(function (b) { b.onclick = function () { state.full[b.dataset.k] = !state.full[b.dataset.k]; paintNums(); }; });
  }
  function keep() {
    var c = {}; Object.keys(state.nums).forEach(function (k) { if (state.nums[k] && !state.nums[k].err) c[k] = state.nums[k]; });
    try { localStorage.setItem(cacheKey(), JSON.stringify({ at: Date.now(), nums: c, graphs: state.graphs })); } catch (_) {}
  }
  function setNum(k, v) { state.nums[k] = v; paintNums(); keep(); }
  function dateKeys(y) { // dashboard.html buildDateKeys
    var today = new Date(); today.setFullYear(Number(y));
    var m = String(today.getMonth() + 1).padStart(2, '0'); var d = String(today.getDate()).padStart(2, '0');
    return { month: today.getFullYear() + '-' + m, day: today.getFullYear() + '-' + m + '-' + d };
  }
  var roster = {}; // year -> [{cls, phone}]
  function rosterOf(y) {
    if (!roster[y]) roster[y] = within(SomapFinance.getFinanceRoster(y)).then(function (rows) {
      return (rows || []).map(function (r) { return { cls: String(r.classLevel || r.className || '').trim(), phone: r.parentContact || (r.rawStudent && r.rawStudent.primaryParentContact) || '' }; });
    });
    roster[y].catch(function () { delete roster[y]; });
    return roster[y];
  }
  function loadNumbers(y) {
    return when(function () { return window.SomapFinance && SomapFinance.getFinanceRoster; }).then(function () {
      // Money as finance.html shows it (this year's fees + last year's debt, director 1 Jan 2027): its last reading at once,
      // a fresh reading of finance.html when the page is quiet; until the first reading, the old totals marked "counting".
      function money(t, note) {
        var pct = t.due > 0 ? Math.round((t.collected / t.due) * 1000) / 10 : null;
        setNum('collected', { money: t.collected, sub: (pct != null ? pct + '% of ' + short(t.due) + ' paid' : 'Year ' + y), pct: pct });
        setNum('outstanding', { money: t.outstanding, sub: 'of ' + short(t.due) + ' due' + note });
      }
      var noteOf = function (k) { return Number(k.carry) > 0 ? ' · incl. ' + short(k.carry) + ' debt from ' + k.carryYear : ' in ' + y; };
      var K = window.SomapFinanceKpi;
      var have = K && K.cached(y);
      var totals = have ? Promise.resolve(money(have, noteOf(have))) : within(SomapFinance.loadSchoolTotals(y)).then(function (t) {
        money(t, ' in ' + y + ' · counting as finance.html…');
        return t;
      }).catch(function () { setNum('collected', { err: 1 }); setNum('outstanding', { err: 1 }); });
      if (K) setTimeout(function () { K.refresh(y, { maxAgeMs: 10 * 60 * 1000 }).then(function (k) { money(k, noteOf(k)); }).catch(function () {}); }, 3000);
      var count = rosterOf(y).then(function (list) {
        setNum('students', { text: String(list.length), sub: 'Registered for ' + y });
        needNoPhone(list);
        var k = dateKeys(y);
        var classes = Array.from(new Set(list.map(function (s) { return s.cls; }).filter(Boolean)));
        var present = 0, marked = 0;
        return Promise.all(classes.map(function (c) {
          return once('attendance/' + c + '/' + k.month + '/' + k.day).then(function (recs) {
            Object.values(recs || {}).forEach(function (r) { marked++; if (String((r && r.daily) || '').toUpperCase() === 'P') present++; });
          });
        })).then(function () {
          var rate = list.length ? Math.round((present / list.length) * 1000) / 10 : 0;
          setNum('attendance', { text: rate + '%', sub: marked ? present + ' present of ' + list.length : 'No roll call taken today' });
        }).catch(function () { setNum('attendance', { err: 1 }); });
      }).catch(function () { setNum('students', { err: 1 }); setNum('attendance', { err: 1 }); state.needs.phone = { err: 1 }; paintNeeds(); });
      return Promise.all([totals, count]);
    }).catch(function () { NUMS.forEach(function (n) { if (!state.nums[n[0]] || state.nums[n[0]].err == null && state.nums[n[0]].text == null && state.nums[n[0]].money == null) state.nums[n[0]] = { err: 1 }; }); paintNums(); });
  }

  // ------------------------------------------------------------------ needs you today + the bell (real counts only)
  function paintNeeds() {
    var N = state.needs;
    var rows = [
      ['approvals', 'check', 'Approvals waiting', 'Todashboardhtml/approvals.html', ['admin']],
      ['phone', 'phoneoff', 'Parents without an SMS number', 'ToSchoolerp/studentlist.html', ['admin', 'accountant', 'headteacher']],
      ['repairs', 'wrench', 'Stalled repairs', 'workershtml/inventoryreports.html', ['admin', 'headteacher']],
      ['date', 'cal', 'Next date', 'workershtml/Toworkertaskshtml/school_calendar.html?cyear=' + calYear() + '#country', null],
    ];
    $('needs').innerHTML = rows.filter(function (r) { return can({ roles: r[4] || undefined }); }).map(function (r) {
      var v = N[r[0]];
      var n = v == null ? '<span class="sk" style="width:34px"></span>' : v.err ? '<small>could not load</small>' : esc(v.n);
      var cls = r[0] === 'date' ? ' date' : v && !v.err ? (Number(v.n) ? ' hot' : ' ok') : '';
      return '<a class="need' + cls + '" href="../' + r[3] + '"><span class="ic">' + ic(r[1]) + '</span><span class="tx"><b>' + r[2] + '</b><small>' + esc((v && v.sub) || '') + '</small></span><span class="n">' + n + '</span></a>';
    }).join('');
    paintBell();
  }
  function paintBell() {
    var items = state.bell.filter(function (b) { return b.n > 0 && can({ roles: b.roles }); });
    var total = items.reduce(function (t, b) { return t + b.n; }, 0);
    $('bell').innerHTML = ic('bell') + (total ? '<i>' + (total > 99 ? '99+' : total) + '</i>' : '');
    $('bell').setAttribute('aria-label', total ? total + ' things waiting' : 'Nothing waiting');
    $('bellPanel').innerHTML = items.length ? items.map(function (b) { return '<a class="row" href="../' + b.h + '"><span class="ic">' + ic(b.e) + '</span><span>' + esc(b.t) + '</span><b>' + b.n + '</b></a>'; }).join('') : '<div class="none">Nothing waiting.</div>';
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
      bellSet('approvals', { e: 'check', t: 'Approvals waiting', n: n, h: 'Todashboardhtml/approvals.html', roles: ['admin'] });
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
      var today = eatDay();
      var age = function (x) { var from = x.reportYmd || eatDay(Number(x.reportedAt || Date.now())); return Math.round((Date.parse(today + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000); };
      var n = Object.values(r[0] || {}).filter(function (x) { return x && OPEN.indexOf(x.status) >= 0 && age(x) > days; }).length;
      state.needs.repairs = { n: n, sub: n ? 'Open more than ' + days + ' days' : 'None stuck' }; paintNeeds();
      bellSet('repairs', { e: 'wrench', t: 'Stalled repairs', n: n, h: 'workershtml/inventoryreports.html', roles: ['admin', 'headteacher'] });
    }).catch(function () { state.needs.repairs = { err: 1 }; paintNeeds(); });
  }
  function loadLeave(y) {
    return once('years/' + y + '/workerPermissions').then(function (t) {
      var n = Object.values(t || {}).filter(function (r) { return r && r.status === 'pending'; }).length;
      bellSet('leave', { e: 'cal', t: 'Permission requests', n: n, h: 'workershtml/workerspermission.html?view=review', roles: ['admin', 'headteacher'] });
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
      bellSet('debts', { e: 'doc', t: 'Debts overdue', n: n, h: 'debtmanagement.html', roles: FIN });
    }).catch(function () {});
  }
  function loadNextDate() {
    return when(function () { return window.SomapSchoolCalendar; }).then(function (C) {
      var today = eatDay();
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

  // ------------------------------------------------------------------ small graphs (real data only)
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var GRAPHS = [
    { k: 'fees', roles: FIN },
    { k: 'att', roles: ['admin', 'accountant', 'headteacher', 'teacher'] },
    { k: 'hw', roles: ['admin', 'headteacher', 'teacher'] },
  ];
  function bars(cols, labels, read) { // cols: [[{h (0..1), c}], ...]
    return '<div class="plot">' + cols.map(function (bs, i) {
      return '<span class="col" data-i="' + i + '">' + bs.map(function (b) { return '<i class="' + (b.c || '') + '" style="height:' + (b.h > 0 ? Math.max(2, Math.round(b.h * 100)) : 0) + '%"></i>'; }).join('') + '</span>';
    }).join('') + '</div><div class="lab">' + labels.map(function (l) { return '<span>' + esc(l) + '</span>'; }).join('') + '</div><div class="read">' + esc(read || '') + '</div>';
  }
  function graphHtml(k) {
    var d = state.graphs[k];
    var y = Number(year());
    var title = { fees: 'Fees collected by month', att: 'Attendance · last 10 school days', hw: 'Homework and practice this week' }[k];
    if (d === undefined) return '<div class="g"><div class="gh"><b>' + title + '</b></div><div class="plot" style="border:0"><span class="sk" style="width:100%;height:60%"></span></div></div>';
    if (d === null) return '<div class="g"><div class="gh"><b>' + title + '</b></div><div class="empty">Could not load. <button class="again" data-regraph="' + k + '" type="button">Try again</button></div></div>';
    if (k === 'fees') {
      var months = d.months; // [{m:'Before'|0..11, a: this year, b: last year}]
      var any = months.some(function (x) { return x.a || x.b; });
      if (!any) return '<div class="g"><div class="gh"><b>' + title + '</b></div><div class="empty">No fee payments recorded for ' + y + ' or ' + (y - 1) + ' yet.</div></div>';
      var max = Math.max.apply(null, months.map(function (x) { return Math.max(x.a || 0, x.b || 0); })) || 1;
      return '<div class="g" data-g="fees"><div class="gh"><b>' + title + '</b><span><span class="key"><i style="background:var(--green)"></i>' + y + '</span><span class="key"><i style="background:var(--grey)"></i>' + (y - 1) + '</span></span></div>' +
        bars(months.map(function (x) { return [{ h: (x.b || 0) / max, c: 'last' }, { h: (x.a || 0) / max }]; }), months.map(function (x) { return x.m === 'Before' ? 'Early' : x.m === 'After' ? 'Later' : MON[x.m].charAt(0); }), 'Tap a month' + (d.note ? ' · ' + d.note : '')) + '</div>';
    }
    if (k === 'att') {
      if (!d.days.length) return '<div class="g"><div class="gh"><b>' + title + '</b></div><div class="empty">No roll call recorded in the last five months.</div></div>';
      var avg = Math.round(d.days.reduce(function (t, x) { return t + x.r; }, 0) / d.days.length);
      return '<div class="g" data-g="att"><div class="gh"><b>' + title + '</b><span>average ' + avg + '%</span></div>' +
        bars(d.days.map(function (x) { return [{ h: x.r / 100, c: 'teal' }]; }), d.days.map(function (x) { return String(Number(x.d.slice(8))); }), 'Tap a day') + '</div>';
    }
    var cls = d.classes || [];
    var total = cls.reduce(function (t, x) { return t + x.activeWeek; }, 0);
    if (!total) return '<div class="g"><div class="gh"><b>' + title + '</b></div><div class="empty">No child did homework or practice this week.</div></div>';
    var mx = Math.max.apply(null, cls.map(function (x) { return x.children ? x.activeWeek / x.children : 0; })) || 1;
    return '<div class="g" data-g="hw"><div class="gh"><b>' + title + '</b><span>' + total + ' children</span></div>' +
      bars(cls.map(function (x) { return [{ h: x.children ? (x.activeWeek / x.children) / mx : 0, c: 'blue' }]; }), cls.map(function (x) { return shortCls(x.cls); }), 'Tap a class') + '</div>';
  }
  function shortCls(c) { var m = /(\d+)/.exec(c); if (m) return 'C' + m[1]; return String(c).split(/\s+/).map(function (w) { return w.charAt(0); }).join('').toUpperCase().slice(0, 2); }
  function readOf(k, i) {
    var d = state.graphs[k]; var y = Number(year());
    if (k === 'fees') { var x = d.months[i]; return (x.m === 'Before' ? 'Paid before January' : x.m === 'After' ? 'Paid after December' : MON[x.m]) + ': ' + y + ' ' + short(x.a || 0) + ' · ' + (y - 1) + ' ' + short(x.b || 0); }
    if (k === 'att') { var a = d.days[i]; return new Date(a.d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ': ' + a.r + '% (' + a.p + ' present)'; }
    var c = d.classes[i]; return c.cls + ': ' + c.activeWeek + ' of ' + c.children + ' children';
  }
  function paintGraphs() {
    var list = GRAPHS.filter(function (g) { return can({ roles: g.roles }); });
    $('graphsBox').hidden = !list.length;
    $('graphs').innerHTML = list.map(function (g) { return graphHtml(g.k); }).join('');
    // the fees graph takes the whole row when it is alone in its row (three graphs: 2 + 1)
    var cards = $('graphs').children; if (cards.length === 3) cards[0].classList.add('wide');
    $('graphs').querySelectorAll('[data-g]').forEach(function (box) {
      box.querySelectorAll('.col').forEach(function (col) {
        col.onclick = function () {
          box.querySelectorAll('.col.on').forEach(function (x) { x.classList.remove('on'); });
          col.classList.add('on'); box.querySelector('.read').textContent = readOf(box.dataset.g, Number(col.dataset.i));
        };
      });
    });
    $('graphs').querySelectorAll('[data-regraph]').forEach(function (b) { b.onclick = function () { state.graphs[b.dataset.regraph] = undefined; paintGraphs(); loadGraph(b.dataset.regraph, year()); }; });
  }
  function setGraph(k, v) { state.graphs[k] = v; paintGraphs(); if (v) keep(); }

  function feesByMonth(entries, y) { // the same entries as "Collected": every counted pupil's payments, by payment date
    var out = { before: 0, after: 0, m: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], total: 0, undated: 0 };
    Object.values(entries || {}).forEach(function (e) {
      var st = e && e.student; if (!st || st.isGraduated || !st.hasYearData) return;
      Object.values(st.payments || {}).forEach(function (p) {
        var a = Math.max(0, Number(p && p.amount) || 0); if (!a) return;
        out.total += a;
        var ts = Number(p.timestamp) || 0; if (!ts) { out.undated += a; return; }
        var d = eatDay(ts); var py = Number(d.slice(0, 4));
        if (py < y) out.before += a; else if (py > y) out.after += a; else out.m[Number(d.slice(5, 7)) - 1] += a;
      });
    });
    return out;
  }
  function loadFees(y) {
    var yn = Number(y);
    return when(function () { return window.SomapFinance && SomapFinance.getYearFinanceEntries; }).then(function () {
      return within(SomapFinance.getYearFinanceEntries(y)).then(function (now) {
        return within(SomapFinance.getYearFinanceEntries(String(yn - 1)), 60000).catch(function () { return {}; }).then(function (last) {
          var a = feesByMonth(now, yn), b = feesByMonth(last, yn - 1);
          var thisMonth = eatDay().slice(0, 7);
          var upto = String(yn) === thisMonth.slice(0, 4) ? Number(thisMonth.slice(5, 7)) : 12;
          var months = [];
          if (a.before || b.before) months.push({ m: 'Before', a: a.before, b: b.before });
          for (var i = 0; i < 12; i++) months.push({ m: i, a: i < upto ? a.m[i] : 0, b: b.m[i] });
          if (a.after || b.after) months.push({ m: 'After', a: a.after, b: b.after });
          setGraph('fees', { months: months, note: a.undated ? short(a.undated) + ' has no date' : '' });
        });
      });
    }).catch(function () { setGraph('fees', null); });
  }
  function loadAttendance(y) {
    return rosterOf(y).then(function (list) {
      var yn = Number(y);
      var counts = {}; counts[yn] = list.length;
      var classes = new Set(list.map(function (s) { return s.cls; }).filter(Boolean));
      var today = eatDay();
      var last = today.slice(0, 4) === String(yn) ? today : yn + '-12-31';
      var prevRoster = String(Number(last.slice(0, 4)) - 1) !== String(yn) ? rosterOf(String(yn - 1)).catch(function () { return []; }) : Promise.resolve([]);
      return prevRoster.then(function (prev) {
        if (prev.length) { counts[yn - 1] = prev.length; prev.forEach(function (s) { if (s.cls) classes.add(s.cls); }); }
        var month = function (back) { var d = new Date(Date.parse(last.slice(0, 7) + '-15T12:00:00Z')); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
        var byDay = {};
        var readMonth = function (m) {
          return Promise.all(Array.from(classes).map(function (c) {
            return once('attendance/' + c + '/' + m, 40000).then(function (t) {
              Object.keys(t || {}).forEach(function (day) {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > last) return;
                var recs = t[day]; if (!recs || typeof recs !== 'object') return;
                var e = byDay[day] || (byDay[day] = { p: 0, n: 0 });
                Object.values(recs).forEach(function (r) { e.n++; if (String((r && r.daily) || '').toUpperCase() === 'P') e.p++; });
              });
            }).catch(function () {});
          }));
        };
        var done = function () {
          var days = Object.keys(byDay).filter(function (d) { return byDay[d].n > 0; }).sort().slice(-10).map(function (d) {
            var all = counts[Number(d.slice(0, 4))] || counts[yn] || 1;
            return { d: d, p: byDay[d].p, r: Math.round((byDay[d].p / all) * 100) };
          });
          setGraph('att', { days: days });
        };
        // back month by month (at most 5) until 10 school days are found
        var step = function (back) { return readMonth(month(back)).then(function () { return Object.keys(byDay).length >= 10 || back >= 4 ? done() : step(back + 1); }); };
        return step(0);
      });
    }).catch(function () { setGraph('att', null); });
  }
  function loadHomework() {
    var svc = window.SomapSms && SomapSms.create();
    if (!svc || !svc.maendeleo) { setGraph('hw', null); return Promise.resolve(); }
    return within(svc.maendeleo(schoolId()), 30000).then(function (r) {
      setGraph('hw', { classes: (r && r.classes || []).map(function (c) { return { cls: c.cls, children: Number(c.children) || 0, activeWeek: Number(c.activeWeek) || 0 }; }) });
    }).catch(function () { setGraph('hw', null); });
  }
  function loadGraph(k, y) { return k === 'fees' ? loadFees(y) : k === 'att' ? loadAttendance(y) : loadHomework(); }

  function loadAll() {
    var y = year();
    state.nums = {}; state.needs = {}; state.bell = []; state.graphs = {};
    try {
      var c = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
      if (c && c.nums) { state.nums = c.nums; Object.keys(state.nums).forEach(function (k) { state.nums[k].sub = String(state.nums[k].sub || '').replace(/ · updating…$/, '') + ' · updating…'; }); }
      if (c && c.graphs) Object.keys(c.graphs).forEach(function (k) { if (c.graphs[k]) state.graphs[k] = c.graphs[k]; });
    } catch (_) {}
    paintNums(); paintNeeds(); paintGraphs(); paintGroups();
    loadNumbers(y).then(function () {
      // the graphs come after the numbers, so the first screen is never slower
      GRAPHS.forEach(function (g) { if (can({ roles: g.roles })) loadGraph(g.k, y); });
    });
    loadApprovals(); loadRepairs(y); loadLeave(y); loadDebts(); loadNextDate();
  }

  // ------------------------------------------------------------------ start: only the director
  $('seeAs').innerHTML = ROLES.map(function (r) { return '<option value="' + r[0] + '"' + (r[0] === seeAs ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('');
  $('seeAs').onchange = function () {
    seeAs = this.value; paintNeeds(); paintGroups(); paintGraphs();
    GRAPHS.forEach(function (g) { if (can({ roles: g.roles }) && state.graphs[g.k] === undefined) loadGraph(g.k, year()); });
  };
  $('bell').innerHTML = ic('bell');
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
