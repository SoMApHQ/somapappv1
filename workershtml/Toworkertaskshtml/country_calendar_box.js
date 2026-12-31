/* "Country calendar" box at the top of school_calendar.html.
 * The year, an upload (picture or PDF: a free reader in the browser fills the boxes), the dates as boxes to correct,
 * the day counts, and what each date does to student and worker attendance. Nothing is saved before "Confirm".
 * Records already in the School Calendar are never replaced without a tick: changed ones are shown side by side.
 * Only the head of the school (admin) or HQ may confirm: the SMS Worker checks the signed-in person. No SMS is sent.
 */
(function () {
  'use strict';
  var C = window.SomapSchoolCalendar; var CC = window.SomapCountryCalendar;
  var box = document.getElementById('countryBox');
  if (!C || !CC || !box) return;
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var nowEat = new Date(Date.now() + 3 * 3600 * 1000);
  var params = new URLSearchParams(location.search);
  var st = { schoolId: '', year: 0, country: 'Tanzania', weekend: [0, 6], terms: [], source: '', confirmed: null, existing: [], replace: {}, me: null, busy: false, reader: '' };

  function holidays() { return C.getCountryPublicHolidayEntries(st.year, { country: st.country }).map(function (h) { return h.startDate; }); }
  function fmt(d) { if (!d) return ''; var p = d.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function words(d) { if (!d) return ''; var x = new Date(d + 'T00:00:00Z'); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()] + ' ' + x.getUTCFullYear(); }
  function range(r) { return r.startDate === r.endDate ? fmt(r.startDate) : fmt(r.startDate) + ' to ' + fmt(r.endDate); }

  async function load() {
    st.schoolId = (window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || C.resolveSchoolId();
    var meta0 = await C.getSchoolCalendarMeta(nowEat.getUTCFullYear(), { schoolId: st.schoolId });
    st.country = meta0.country || 'Tanzania';
    var ys = CC.presetYears(st.country).filter(function (y) { return y >= nowEat.getUTCFullYear(); });
    st.year = Number(params.get('cyear')) || ys[0] || nowEat.getUTCFullYear();
    await loadYear();
  }
  async function loadYear() {
    box.innerHTML = '<h2>Country calendar</h2><p class="muted">Loading ' + st.year + '…</p>';
    var meta = await C.getSchoolCalendarMeta(st.year, { schoolId: st.schoolId });
    st.weekend = meta.weekendDays && meta.weekendDays.length ? meta.weekendDays : [0, 6];
    var ref = C.schoolRef('years/' + st.year + '/schoolCalendar/country', st.schoolId);
    var snap = ref ? await ref.once('value') : null;
    st.confirmed = snap && snap.val() ? snap.val() : null;
    st.existing = await C.listSchoolCalendarEntries(st.year, { schoolId: st.schoolId, forceRefresh: true });
    var p = CC.preset(st.country, st.year);
    st.terms = st.confirmed && st.confirmed.terms ? st.confirmed.terms : p ? p.terms : CC.termsFromDates([], 2);
    st.source = st.confirmed && st.confirmed.source ? st.confirmed.source : p ? p.source : '';
    st.replace = {}; st.reader = '';
    render();
    whoAmI();
  }

  async function whoAmI() {
    try {
      if (!window.SomapSms) throw new Error('no service');
      var svc = SomapSms.create();
      st.me = await svc.me(st.schoolId);
    } catch (_) { st.me = { role: '' }; }
    render();
  }
  // PAUSED (1 Jan 2027): Confirm waits until public holidays can never be opened by a School Calendar record.
  var PAUSED = false;
  function mayConfirm() { return !PAUSED && st.me && (st.me.isHq || st.me.role === 'admin'); }

  function render() {
    var hol = holidays();
    var problems = CC.check(st.year, st.terms);
    var recs = problems.length ? [] : CC.plan(st.year, st.terms, { source: st.source });
    var diffs = CC.diff(recs, st.existing);
    var toWrite = diffs.filter(function (d) { return d.status === 'new' || (d.status === 'changed' && st.replace[d.planned.id]); }).length;
    var years = [st.year - 1, st.year, st.year + 1, st.year + 2].filter(function (y, i, a) { return a.indexOf(y) === i; });
    var status = st.confirmed
      ? '<span class="cc-badge ok">Confirmed by ' + esc(st.confirmed.confirmedBy || '') + (st.confirmed.confirmedAt ? ' on ' + esc(new Date(st.confirmed.confirmedAt).toLocaleDateString('en-GB')) : '') + '</span>'
      : '<span class="cc-badge wait">Waiting for your Confirm: nothing is saved yet</span>';
    box.innerHTML =
      '<div class="cc-head"><h2>Country calendar</h2>' +
      '<label>Year <select id="ccYear">' + years.map(function (y) { return '<option' + (y === st.year ? ' selected' : '') + '>' + y + '</option>'; }).join('') + '</select></label>' +
      '<span class="pill">' + esc(st.country) + '</span>' + status + '</div>' +
      (st.source ? '<p class="muted">Dates from: ' + esc(st.source) + '. Dates are day/month/year.</p>' : '<p class="muted">No official dates for ' + esc(st.country) + ' ' + st.year + ' in SoMAp yet: upload the picture or PDF, or type the dates.</p>') +
      '<div class="cc-up"><label class="btn">Upload picture or PDF<input type="file" id="ccFile" accept="image/*,application/pdf" hidden></label><span class="muted" id="ccRead">' + esc(st.reader) + '</span></div>' +
      '<div class="cc-terms">' + st.terms.map(function (tm, i) {
        var days = CC.termDays(tm, hol, st.weekend);
        var off = tm.officialDays ? (days === Number(tm.officialDays) ? ' <span class="cc-ok">= official ' + tm.officialDays + '</span>' : ' <span class="cc-bad">official says ' + tm.officialDays + '</span>') : '';
        var f = function (k, label) { return '<label>' + label + '<input type="date" data-t="' + i + '" data-k="' + k + '" value="' + esc(tm[k] || '') + '" min="' + st.year + '-01-01" max="' + st.year + '-12-31"><span class="cc-words">' + words(tm[k]) + '</span></label>'; };
        return '<div class="cc-term"><div class="cc-tn"><input data-t="' + i + '" data-k="name" value="' + esc(tm.name || '') + '" aria-label="Term name"><b>' + days + '</b> school days' + off + '</div>' +
          '<div class="cc-dates">' + f('opens', 'Opens') + f('breakCloses', 'Short break: closes') + f('breakOpens', 'Short break: opens') + f('closes', 'Closes') + '</div></div>';
      }).join('') + '</div>' +
      '<div class="cc-row"><button class="btn" id="ccAdd" type="button">+ Term</button>' + (st.terms.length > 1 ? '<button class="btn" id="ccDel" type="button">− Last term</button>' : '') + '</div>' +
      (problems.length ? '<div class="cc-problems">' + problems.map(esc).join('<br>') + '</div>' :
        '<details class="cc-prev"' + (diffs.every(function (d) { return d.status === 'same'; }) ? '' : ' open') + '><summary><b>What Confirm will do</b> (' + diffs.length + ' records: ' + diffs.filter(function (d) { return d.status === 'new'; }).length + ' new, ' + diffs.filter(function (d) { return d.status === 'changed'; }).length + ' different)</summary><div class="cc-wrap"><table class="cc-table"><thead><tr><th>Dates</th><th>Record</th><th>Students</th><th>Workers</th><th>In the calendar now</th></tr></thead><tbody>' +
        diffs.map(function (d) {
          var e = CC.effectsOf(d.planned, C.TYPE_META, hol, st.weekend);
          var now = d.status === 'new' ? '<span class="cc-ok">New</span>' : d.status === 'same' ? 'Already there, the same' :
            '<span class="cc-bad">Already there, different:</span> ' + esc(d.existing.title) + ', ' + esc(range({ startDate: d.existing.startDate, endDate: d.existing.endDate || d.existing.startDate })) +
            '<label class="cc-rep"><input type="checkbox" data-rep="' + esc(d.planned.id) + '"' + (st.replace[d.planned.id] ? ' checked' : '') + '> Replace with the new dates</label>';
          var ov = d.overlaps.length ? '<div class="muted">Also on these days: ' + d.overlaps.map(function (o) { return esc(o.title) + ' (' + esc(range(o)) + ')'; }).join('; ') + '. Kept as it is.</div>' : '';
          return '<tr><td>' + esc(range(d.planned)) + '<div class="muted">' + e.weekdays + ' weekday' + (e.weekdays === 1 ? '' : 's') + '</div></td><td>' + esc(d.planned.title) + '</td><td>' + esc(e.students) + '</td><td>' + esc(e.workers) + '</td><td>' + now + ov + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="muted">Public holidays stay as they are (no attendance for anyone). Weekends: no attendance. No SMS is sent.</p></details>') +
      '<div class="cc-row"><button class="btn primary" id="ccConfirm" type="button"' + (problems.length || !mayConfirm() || st.busy ? ' disabled' : '') + '>' +
      (st.busy ? 'Saving…' : 'Confirm ' + st.year + (toWrite ? ' (' + toWrite + ' record' + (toWrite === 1 ? '' : 's') + ')' : '')) + '</button>' +
      (PAUSED ? '<span class="muted">Confirm is paused for a short fix (public holidays). Nothing is lost.</span>' : st.me && !mayConfirm() ? '<span class="muted">Only the head of the school (admin) can confirm.</span>' : '') +
      (!st.me ? '<span class="muted">Checking who you are…</span>' : '') + '</div><div id="ccMsg"></div>';
    wire();
  }

  function wire() {
    document.getElementById('ccYear').onchange = function (e) { st.year = Number(e.target.value); loadYear(); };
    box.querySelectorAll('input[data-t]').forEach(function (inp) {
      inp.onchange = function () { st.terms[+inp.dataset.t][inp.dataset.k] = inp.value; render(); };
    });
    box.querySelectorAll('input[data-rep]').forEach(function (c) { c.onchange = function () { st.replace[c.dataset.rep] = c.checked; render(); }; });
    document.getElementById('ccAdd').onclick = function () { st.terms.push({ name: 'Term ' + ['I', 'II', 'III', 'IV', 'V'][st.terms.length] }); render(); };
    var del = document.getElementById('ccDel'); if (del) del.onclick = function () { st.terms.pop(); render(); };
    document.getElementById('ccFile').onchange = function (e) { if (e.target.files[0]) readFile(e.target.files[0]); };
    document.getElementById('ccConfirm').onclick = confirm;
  }
  function msg(html, bad) { var m = document.getElementById('ccMsg'); if (m) m.innerHTML = html ? '<div class="cc-msg' + (bad ? ' bad' : '') + '">' + html + '</div>' : ''; }

  // ---- free reader (in this browser): PDF text with pdf.js, pictures with Tesseract. Loaded only when a file is chosen.
  function script(src) { return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { no(new Error('Could not load the reader (network).')); }; document.head.appendChild(s); }); }
  async function ocr(img) {
    if (!window.Tesseract) await script('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    var r = await window.Tesseract.recognize(img, 'eng');
    return r.data.text || '';
  }
  async function readFile(file) {
    st.reader = 'Reading ' + file.name + '…'; render();
    try {
      var text = '';
      if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) {
        if (!window.pdfjsLib) { await script('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'); window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; }
        var pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
        for (var i = 1; i <= Math.min(pdf.numPages, 5); i++) { var tc = await (await pdf.getPage(i)).getTextContent(); text += tc.items.map(function (x) { return x.str; }).join(' ') + '\n'; }
        if (CC.readDates(text, st.year).length < 4) {
          var page = await pdf.getPage(1); var vp = page.getViewport({ scale: 2 }); var cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
          await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; text += '\n' + await ocr(cv);
        }
      } else { text = await ocr(file); }
      var dates = CC.readDates(text, st.year);
      if (!dates.length) { st.reader = 'No ' + st.year + ' dates found in ' + file.name + '. Type them in the boxes.'; render(); return; }
      var count = Math.max(st.terms.length, Math.round(dates.length / 4));
      st.terms = CC.termsFromDates(dates, count).map(function (tm, i) { return Object.assign(tm, { name: (st.terms[i] && st.terms[i].name) || tm.name }); });
      st.source = 'Read from ' + file.name;
      st.reader = dates.length + ' dates read from ' + file.name + '. Check every box before you confirm.';
      render();
    } catch (e) { st.reader = 'Could not read the file: ' + (e && e.message || e) + '. Type the dates in the boxes.'; render(); }
  }

  function online() {
    return new Promise(function (ok) {
      try { var r = firebase.database().ref('.info/connected'); var done = false; r.once('value', function (s) { done = true; ok(s.val() === true); }); setTimeout(function () { if (!done) ok(false); }, 4000); } catch (_) { ok(true); }
    });
  }
  async function confirm() {
    if (st.busy || !mayConfirm()) return;
    var problems = CC.check(st.year, st.terms); if (problems.length) return;
    st.busy = true; // a second press while this one runs does nothing
    var stop = function (html) { st.busy = false; render(); if (html) msg(html, true); };
    if (!(await online())) return stop('No network. Nothing was saved. Try again when the phone is online.');
    var who = (st.me && (st.me.name || st.me.email)) || localStorage.getItem('somap_workerName') || '';
    var recs = CC.plan(st.year, st.terms, { source: st.source, by: who });
    // Read again just before saving: another person may have changed the calendar since this page opened.
    st.existing = await C.listSchoolCalendarEntries(st.year, { schoolId: st.schoolId, forceRefresh: true });
    var diffs = CC.diff(recs, st.existing);
    var write = diffs.filter(function (d) { return d.status === 'new' || (d.status === 'changed' && st.replace[d.planned.id]); });
    var kept = diffs.filter(function (d) { return d.status === 'changed' && !st.replace[d.planned.id]; }).map(function (d) { return d.planned.id; });
    if (!window.confirm('Save the ' + st.country + ' calendar ' + st.year + '?\n\n' + write.length + ' record(s) will be written' + (kept.length ? ', ' + kept.length + ' kept as they are' : '') + '. Attendance follows these dates. No SMS is sent.')) return stop();
    render();
    try {
      for (var i = 0; i < write.length; i++) {
        await C.saveSchoolCalendarEntry(st.year, write[i].planned, { schoolId: st.schoolId, createdByName: who });
      }
      await C.schoolRef('years/' + st.year + '/schoolCalendar/country', st.schoolId).set({
        country: st.country, year: st.year, source: st.source || '', terms: st.terms.map(function (tm) { return { name: tm.name || '', opens: tm.opens || '', breakCloses: tm.breakCloses || '', breakOpens: tm.breakOpens || '', closes: tm.closes || '', officialDays: tm.officialDays || null }; }),
        days: st.terms.map(function (tm) { return CC.termDays(tm, holidays(), st.weekend); }),
        confirmedBy: who, confirmedAt: firebase.database.ServerValue.TIMESTAMP, written: write.map(function (d) { return d.planned.id; }), kept: kept,
      });
      if (C.invalidateCalendarCache) C.invalidateCalendarCache(st.year, st.schoolId);
      st.busy = false;
      sessionStorage.setItem('ccDone', 'Confirmed: ' + write.length + ' record(s) saved for ' + st.year + (kept.length ? ', ' + kept.length + ' kept as they were' : '') + '.');
      location.reload();
    } catch (e) { st.busy = false; render(); msg('Not saved completely: ' + esc(e && e.message || e) + '. Press Confirm again: records already saved are not copied.', true); }
  }

  var done = sessionStorage.getItem('ccDone'); sessionStorage.removeItem('ccDone');
  load().then(function () { if (done) msg(esc(done)); if (location.hash === '#country') box.scrollIntoView({ behavior: 'smooth' }); })
    .catch(function (e) { box.innerHTML = '<h2>Country calendar</h2><p class="cc-msg bad">Could not load: ' + esc(e && e.message || e) + '</p>'; });
})();
