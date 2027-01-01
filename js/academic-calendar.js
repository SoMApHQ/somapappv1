/* School calendar of the year (Part B 3), on academic.html: the academic teacher (private link) or a school admin.
 * The term dates (confirmed in the School Calendar) and the public holidays are already in; the teacher adds the
 * school's own days (exams, tests, parents' day, sports day, cultural day, trips, others), saves, confirms, and
 * downloads the PDF. Kept by the SMS Worker (/kazi/calendar); nothing is written to Firebase; no SMS is sent.
 * SomapAcademicCalendar.mount({ svc, schoolId }).
 */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var DAY = 86400000;
  var COLORS = { exam: '#7a3ee8', cat: '#9e77ed', parents: '#2f6fed', sports: '#1f9d55', cultural: '#c4320a', trip: '#0f9488', other: '#475467' };
  var JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  function add(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10); }
  function nice(d, opt) { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', opt || { weekday: 'short', day: 'numeric', month: 'short' }); }
  function range(a, b) { return !b || b === a ? nice(a) : nice(a) + ' – ' + nice(b); }
  function weekend(d) { var w = new Date(d + 'T12:00:00Z').getUTCDay(); return w === 0 || w === 6; }
  function yearNow() { var d = new Date(Date.now() + 3 * 3600 * 1000); return d.getUTCFullYear() + (d.getUTCMonth() >= 9 ? 1 : 0); }

  var st = null;
  function fixed(data) { // the term dates and public holidays: filled in, not changed here
    var out = [];
    (data.terms || []).forEach(function (t) {
      out.push({ start: t.opens, title: t.name + ' opens', kind: 'term' });
      if (t.breakCloses && t.breakOpens) {
        out.push({ start: add(t.breakCloses, 1), end: add(t.breakOpens, -1), title: t.name + ' short break', kind: 'break' });
        out.push({ start: t.breakOpens, title: t.name + ' reopens', kind: 'term' });
      }
      out.push({ start: t.closes, title: t.name + ' closes', kind: 'term' });
    });
    var hol = [];
    try { hol = (window.SomapSchoolCalendar && SomapSchoolCalendar.getCountryPublicHolidayEntries(data.year)) || []; } catch (_) { hol = []; }
    hol.forEach(function (h) { if (String(h.startDate || '').slice(0, 4) === String(data.year)) out.push({ start: h.startDate, end: h.endDate !== h.startDate ? h.endDate : '', title: h.title, kind: 'holiday' }); });
    return out;
  }
  function clash(ev) { // a school day on a holiday, a break or a weekend: said, not refused
    var end = ev.end || ev.start; var bad = [];
    for (var d = ev.start; d <= end; d = add(d, 1)) {
      st.fixed.forEach(function (f) { if ((f.kind === 'holiday' || f.kind === 'break') && d >= f.start && d <= (f.end || f.start) && bad.indexOf(f.title) < 0) bad.push(f.title); });
      if (weekend(d) && bad.indexOf('a weekend') < 0) bad.push('a weekend');
      if (bad.length > 2) break;
    }
    return bad;
  }
  function kindName(k) { var x = (st.data.kinds || []).filter(function (y) { return y.kind === k; })[0]; return x ? x.en : k; }
  function status() {
    var d = st.data;
    if (d.confirmedAt) return '<span class="cal-chip ok">Confirmed by ' + esc(d.confirmedBy) + ', ' + esc(nice(new Date(d.confirmedAt + 3 * 3600 * 1000).toISOString().slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })) + '</span>' + (d.changedAt ? ' <span class="cal-chip warn">Changed after confirming: confirm again</span>' : '');
    if (d.late) return '<span class="cal-chip bad">Not confirmed in time: the country calendar is used. You can still confirm.</span>';
    return '<span class="cal-chip warn">Not confirmed yet' + (d.due ? ' · needed by ' + esc(nice(d.due.day, { day: 'numeric', month: 'short' })) : '') + '</span>';
  }
  function render() {
    var d = st.data; var box = st.box;
    var rows = st.fixed.map(function (f) { return Object.assign({ fixed: true }, f); }).concat(st.events.map(function (e, i) { return Object.assign({ i: i }, e); }))
      .sort(function (a, b) { return a.start.localeCompare(b.start) || (a.fixed ? -1 : 1); });
    var month = ''; var list = '';
    rows.forEach(function (r) {
      var m = r.start.slice(0, 7);
      if (m !== month) { month = m; list += '<div class="cal-month">' + esc(nice(m + '-15', { month: 'long', year: 'numeric' })) + '</div>'; }
      var col = r.fixed ? (r.kind === 'holiday' ? '#b42318' : r.kind === 'break' ? '#2f6fed' : '#1f9d55') : (COLORS[r.kind] || COLORS.other);
      var warn = r.fixed ? [] : clash(r);
      list += '<div class="cal-row' + (r.fixed ? ' fixed' : '') + '"><span class="cal-dot" style="background:' + col + '"></span><span class="cal-when">' + esc(range(r.start, r.end)) + '</span><span class="cal-what"><b>' + esc(r.title) + '</b>' +
        (r.fixed ? '<small>' + (r.kind === 'holiday' ? 'Public holiday' : r.kind === 'break' ? 'School break' : 'Term date') + '</small>' : '<small>' + esc(kindName(r.kind)) + (warn.length ? ' · <span class="cal-w">on ' + esc(warn.join(', ')) + '</span>' : '') + '</small>') +
        '</span>' + (r.fixed ? '' : '<button class="cal-x" type="button" data-del="' + r.i + '" aria-label="Remove">×</button>') + '</div>';
    });
    var kinds = (d.kinds || []).map(function (k) { return '<option value="' + esc(k.kind) + '">' + esc(k.en) + '</option>'; }).join('');
    box.innerHTML = '<div class="cal-head"><h2>School calendar ' + d.year + '</h2>' + status() + '</div>' +
      (d.terms.length ? '' : '<div class="alert warn">The ' + d.year + ' term dates are not confirmed in the School Calendar yet. Ask the head of school to confirm them; you can add the school\'s days now.</div>') +
      '<p class="muted">The term dates and public holidays are already in. Add the school\'s own days, then Save and Confirm. Nothing is sent to parents or teachers.</p>' +
      '<div class="cal-add"><select id="calKind">' + kinds + '</select><input id="calTitle" maxlength="80" placeholder="Name (optional), e.g. Mid-term exams"><label>From <input type="date" id="calFrom" min="' + d.year + '-01-01" max="' + d.year + '-12-31"></label><label>To <input type="date" id="calTo" min="' + d.year + '-01-01" max="' + d.year + '-12-31"></label><button class="btn" type="button" id="calAdd">Add</button></div>' +
      '<div id="calMsg" class="muted" style="min-height:1.2em"></div>' +
      '<div class="cal-list">' + list + '</div>' +
      '<div class="cal-act"><button class="btn" type="button" id="calSave"' + (st.dirty ? '' : ' disabled') + '>' + (st.dirty ? 'Save changes' : 'Saved') + '</button>' +
      '<button class="btn primary" type="button" id="calConfirm">' + (d.confirmedAt && !d.changedAt && !st.dirty ? 'Confirmed' : 'Confirm the calendar') + '</button>' +
      '<button class="btn" type="button" id="calPdf">Download PDF</button></div>';
    $('#calAdd', box).onclick = addEvent;
    $('#calSave', box).onclick = function () { save(false); };
    $('#calConfirm', box).onclick = function () {
      if (d.confirmedAt && !d.changedAt && !st.dirty) return;
      if (!window.confirm('Confirm the school calendar ' + d.year + ' with ' + st.events.length + ' school day(s)?\n\nThe schemes and tests of the year will follow it. Nothing is sent to parents.')) return;
      save(true);
    };
    $('#calPdf', box).onclick = pdf;
    box.querySelectorAll('[data-del]').forEach(function (b) { b.onclick = function () { st.events.splice(Number(b.dataset.del), 1); st.dirty = true; render(); }; });
  }
  function msg(t, bad) { var m = $('#calMsg', st.box); if (m) { m.textContent = t; m.style.color = bad ? '#b42318' : ''; } }
  function addEvent() {
    var kind = $('#calKind', st.box).value, title = $('#calTitle', st.box).value.trim();
    var from = $('#calFrom', st.box).value, to = $('#calTo', st.box).value || from;
    if (!from) return msg('Choose the first day.', true);
    if (to < from) return msg('The last day is before the first day.', true);
    if (from.slice(0, 4) !== String(st.data.year) || to.slice(0, 4) !== String(st.data.year)) return msg('The days must be in ' + st.data.year + '.', true);
    var ev = { kind: kind, title: title || kindName(kind), start: from, end: to };
    st.events.push(ev); st.dirty = true; render();
    var w = clash(ev); msg('Added: ' + ev.title + (w.length ? '. Note: it falls on ' + w.join(', ') + '.' : '. Press Save changes.'), false);
  }
  function save(confirm) {
    var d = st.data;
    msg('Saving…');
    st.ctx.svc.calendarSave(st.ctx.schoolId, { year: d.year, events: st.events, confirm: Boolean(confirm) }).then(function (r) {
      st.data = r; st.events = (r.events || []).slice(); st.dirty = false; render();
      msg(confirm ? 'Confirmed. Download the PDF to print it.' : 'Saved.');
    }).catch(function (e) { msg((e && (e.message || e.messageEn)) || 'Could not save. Check the network and try again.', true); });
  }
  function loadPdfLib() {
    if (window.jspdf) return Promise.resolve();
    return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = JSPDF; s.onload = ok; s.onerror = function () { no(new Error('The PDF tool did not load. Check the internet and try again.')); }; document.head.appendChild(s); });
  }
  function crest() {
    return new Promise(function (ok) {
      var im = new Image(); im.onload = function () { try { var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); ok(c.toDataURL('image/jpeg', 0.85)); } catch (_) { ok(null); } };
      im.onerror = function () { ok(null); }; im.src = '/kazi/crest/' + encodeURIComponent(st.ctx.schoolId) + '.jpg';
    });
  }
  function schoolName() { var lh = st.data.letterhead || {}; if (lh.name) return lh.name; try { var s = window.SOMAP && SOMAP.getSchool && SOMAP.getSchool(); if (s && s.name) return s.name; } catch (_) {} return ''; }
  function letterLine() { var lh = st.data.letterhead || {}; return [lh.box, (lh.phones || []).join(', '), lh.email].filter(Boolean).join(' · '); }
  function pdf() {
    msg('Making the PDF…');
    Promise.all([loadPdfLib(), crest()]).then(function (r) {
      var img = r[1]; var d = st.data;
      var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
      var W = 210, L = 16, y = 16;
      if (img) doc.addImage(img, 'JPEG', L, y - 4, 16, 16);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.text((schoolName() || '').toUpperCase(), W / 2, y + 2, { align: 'center' });
      if (letterLine()) { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(letterLine(), W / 2, y + 6.5, { align: 'center' }); y += 4; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text('School calendar ' + d.year, W / 2, y + 9, { align: 'center' });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(100);
      doc.text(d.confirmedAt ? 'Confirmed by ' + d.confirmedBy + ' on ' + nice(new Date(d.confirmedAt + 3 * 3600 * 1000).toISOString().slice(0, 10), { day: 'numeric', month: 'long', year: 'numeric' }) + (d.changedAt ? ' (changed after confirming)' : '') : 'DRAFT: not confirmed yet', W / 2, y + 14, { align: 'center' });
      doc.setTextColor(0); y += 22; doc.setDrawColor(200); doc.line(L, y, W - L, y); y += 5;
      var rows = st.fixed.map(function (f) { return Object.assign({ fixed: true }, f); }).concat(st.events).sort(function (a, b) { return a.start.localeCompare(b.start) || (a.fixed ? -1 : 1); });
      var month = '';
      rows.forEach(function (row) {
        if (y > 280) { doc.addPage(); y = 16; }
        var m = row.start.slice(0, 7);
        if (m !== month) { month = m; y += 1.5; doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(nice(m + '-15', { month: 'long', year: 'numeric' }), L, y); y += 5.5; }
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
        var what = row.fixed ? (row.kind === 'holiday' ? 'Public holiday' : row.kind === 'break' ? 'School break' : 'Term date') : kindName(row.kind);
        doc.text(range(row.start, row.end), L + 2, y);
        doc.setFont('helvetica', row.fixed ? 'normal' : 'bold'); doc.text(doc.splitTextToSize(row.title, 80)[0], L + 52, y);
        doc.setFont('helvetica', 'normal'); doc.setTextColor(110); doc.text(what, L + 140, y); doc.setTextColor(0);
        y += 5.2;
      });
      doc.save('School-calendar-' + d.year + '.pdf');
      msg('PDF downloaded.');
    }).catch(function (e) { msg(e.message || 'Could not make the PDF.', true); });
  }

  function css() {
    if (document.getElementById('calCss')) return;
    var s = document.createElement('style'); s.id = 'calCss';
    s.textContent = '#calCard .cal-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-bottom:6px}#calCard .cal-chip{font-size:.78rem;border-radius:999px;padding:3px 10px;font-weight:600}#calCard .cal-chip.ok{background:#e7f6ed;color:#1f7a45}#calCard .cal-chip.warn{background:#fdf3e1;color:#8a5a06}#calCard .cal-chip.bad{background:#fdecec;color:#b42318}' +
      '#calCard .cal-add{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0 4px}#calCard .cal-add input[type=text],#calCard #calTitle{flex:1;min-width:180px}#calCard .cal-list{border:1px solid #e3e7ef;border-radius:12px;max-height:420px;overflow:auto}#calCard .cal-month{position:sticky;top:0;background:#f7f9fc;font-weight:700;font-size:.8rem;padding:6px 10px;border-bottom:1px solid #e3e7ef;color:#344054}' +
      '#calCard .cal-row{display:flex;align-items:center;gap:10px;padding:7px 10px;border-bottom:1px solid #f0f2f6}#calCard .cal-row.fixed{color:#475467}#calCard .cal-dot{width:9px;height:9px;border-radius:50%;flex:none}#calCard .cal-when{width:150px;flex:none;font-size:.85rem}#calCard .cal-what{flex:1;min-width:0}#calCard .cal-what b{display:block;font-size:.9rem;font-weight:600}#calCard .row.fixed b{font-weight:500}#calCard .cal-what small{color:#667085;font-size:.75rem}#calCard .cal-w{color:#b54708}' +
      '#calCard .cal-x{border:0;background:none;font-size:1.2rem;color:#98a2b3;cursor:pointer;padding:0 6px}#calCard .cal-act{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}#calCard .btn.primary{background:#172033;color:#fff;border-color:#172033}#calCard .btn[disabled]{opacity:.55}' +
      '@media(max-width:560px){#calCard .cal-when{width:96px;font-size:.78rem}}';
    document.head.appendChild(s);
  }
  window.SomapAcademicCalendar = {
    mount: function (ctx) {
      var box = document.getElementById('calCard');
      if (!box || !ctx || !ctx.svc || !ctx.svc.calendar) return;
      css(); box.hidden = false; box.innerHTML = '<h2>School calendar</h2><p class="muted">Loading…</p>';
      var year = yearNow();
      var load = function () {
        ctx.svc.calendar(ctx.schoolId, year).then(function (d) {
          st = { ctx: ctx, box: box, data: d, events: (d.events || []).slice(), fixed: [], dirty: false };
          st.fixed = fixed(d); render();
        }).catch(function (e) {
          box.innerHTML = '<h2>School calendar</h2><p class="muted">' + esc((e && e.message) || 'Could not load.') + ' <button class="btn" type="button" id="calAgain">Try again</button></p>';
          $('#calAgain', box).onclick = load;
        });
      };
      load();
    },
  };
})();
