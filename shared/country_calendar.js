/*
 * Country school calendar: the official term dates of a country and year (data, not code), turned into ordinary
 * School Calendar records (reopening days and school breaks) after the head of the school presses Confirm.
 *  - PRESETS: official dates as published (dates are YYYY-MM-DD). New countries or years are added as data, or read
 *    from an uploaded picture / PDF (readDates), then corrected by hand.
 *  - termDays: school days of a term = weekdays from opening to closing, minus the short break and public holidays.
 *  - plan: the records the Confirm would write, with fixed ids (a second Confirm never makes a copy).
 *  - diff: what is already in the School Calendar: same, changed (asked before it is replaced), or overlapping.
 *  - effectsOf: what each record does to student and worker attendance (shown before anything is saved).
 * Used by workershtml/Toworkertaskshtml/school_calendar.html. Works in the browser and in node (tests).
 */
(function (root) {
  'use strict';

  var PRESETS = {
    tanzania: {
      2027: {
        source: 'Official school calendar 2027 (Tanzania)',
        terms: [
          { name: 'Term I', opens: '2027-01-11', breakCloses: '2027-03-25', breakOpens: '2027-04-05', closes: '2027-06-08', officialDays: 95 },
          { name: 'Term II', opens: '2027-07-12', breakCloses: '2027-09-10', breakOpens: '2027-09-20', closes: '2027-12-03', officialDays: 99 },
        ],
      },
    },
  };

  var DAY = 86400000;
  var ISO = /^\d{4}-\d{2}-\d{2}$/;
  function t(iso) { return Date.parse(iso + 'T00:00:00Z'); }
  function iso(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function addDays(d, n) { return iso(t(d) + n * DAY); }
  function key(country) { return String(country || '').trim().toLowerCase(); }

  function preset(country, year) {
    var c = PRESETS[key(country)];
    var p = c && c[Number(year)];
    return p ? JSON.parse(JSON.stringify(p)) : null;
  }
  function presetYears(country) { return Object.keys(PRESETS[key(country)] || {}).map(Number).sort(); }

  /** Problems with the boxes, in plain words (empty = fine). */
  function check(year, terms) {
    var out = [];
    var y = String(year);
    (terms || []).forEach(function (tm, i) {
      var n = tm.name || ('Term ' + (i + 1));
      ['opens', 'closes'].forEach(function (f) { if (!ISO.test(tm[f] || '')) out.push(n + ': the ' + (f === 'opens' ? 'opening' : 'closing') + ' date is missing.'); });
      var hasBreak = ISO.test(tm.breakCloses || '') || ISO.test(tm.breakOpens || '');
      if (hasBreak && !(ISO.test(tm.breakCloses || '') && ISO.test(tm.breakOpens || ''))) out.push(n + ': give both short-break dates, or neither.');
      [tm.opens, tm.breakCloses, tm.breakOpens, tm.closes].forEach(function (d) { if (ISO.test(d || '') && d.slice(0, 4) !== y) out.push(n + ': ' + d + ' is not in ' + y + '.'); });
      if (ISO.test(tm.opens || '') && ISO.test(tm.closes || '') && tm.closes <= tm.opens) out.push(n + ': it closes before it opens.');
      if (hasBreak && ISO.test(tm.breakCloses || '') && ISO.test(tm.breakOpens || '')) {
        if (!(tm.opens < tm.breakCloses && tm.breakCloses < tm.breakOpens && tm.breakOpens < tm.closes)) out.push(n + ': the short break must be inside the term, closing before it opens again.');
      }
      var prev = terms[i - 1];
      if (prev && ISO.test(prev.closes || '') && ISO.test(tm.opens || '') && tm.opens <= prev.closes) out.push(n + ': it opens before the term before it closes.');
    });
    return out;
  }

  /** School days of one term: weekdays (by the school's weekend days) minus the short break and public holidays. */
  function termDays(tm, holidays, weekendDays) {
    if (!ISO.test(tm.opens || '') || !ISO.test(tm.closes || '') || tm.closes < tm.opens) return 0;
    var we = weekendDays && weekendDays.length ? weekendDays : [0, 6];
    var hol = new Set(holidays || []);
    var n = 0;
    for (var d = t(tm.opens); d <= t(tm.closes); d += DAY) {
      var k = iso(d);
      if (we.indexOf(new Date(d).getUTCDay()) >= 0) continue;
      if (ISO.test(tm.breakCloses || '') && ISO.test(tm.breakOpens || '') && k > tm.breakCloses && k < tm.breakOpens) continue;
      if (hol.has(k)) continue;
      n++;
    }
    return n;
  }

  /** The School Calendar records a Confirm writes (fixed ids: confirming twice never makes copies). */
  function plan(year, terms, opts) {
    var y = String(year); var o = opts || {};
    var who = o.by ? ' Confirmed by ' + o.by + '.' : '';
    var src = o.source ? o.source + '.' : 'Country school calendar ' + y + '.';
    var out = [];
    var rec = function (id, title, type, start, end) {
      if (!ISO.test(start || '') || !ISO.test(end || '') || end < start) return;
      out.push({ id: 'country-' + y + '-' + id, title: title, type: type, startDate: start, endDate: end, reason: src + who, description: '', authorityNote: o.source || '', parentVisible: true, origin: 'country-calendar' });
    };
    var list = (terms || []).filter(function (tm) { return ISO.test(tm.opens || '') && ISO.test(tm.closes || ''); });
    if (list.length && list[0].opens > y + '-01-01') rec('before-t1', 'Holiday before ' + (list[0].name || 'Term 1'), 'school_break', y + '-01-01', addDays(list[0].opens, -1));
    list.forEach(function (tm, i) {
      var n = tm.name || ('Term ' + (i + 1)); var k = 't' + (i + 1);
      rec(k + '-open', n + ' opens', 'reopening', tm.opens, tm.opens);
      if (ISO.test(tm.breakCloses || '') && ISO.test(tm.breakOpens || '')) {
        rec(k + '-break', n + ' short break', 'school_break', addDays(tm.breakCloses, 1), addDays(tm.breakOpens, -1));
        rec(k + '-reopen', n + ' reopens after the short break', 'reopening', tm.breakOpens, tm.breakOpens);
      }
      var next = list[i + 1];
      rec(k + '-holiday', 'Holiday after ' + n, 'school_break', addDays(tm.closes, 1), next ? addDays(next.opens, -1) : y + '-12-31');
    });
    return out;
  }

  function same(a, b) { return a.title === b.title && a.type === b.type && a.startDate === b.startDate && (a.endDate || a.startDate) === (b.endDate || b.startDate) && a.active !== false; }

  /** Each planned record against what is already in the School Calendar of that year. */
  function diff(planned, existing) {
    var byId = {}; (existing || []).forEach(function (e) { byId[e.id] = e; });
    return planned.map(function (p) {
      var e = byId[p.id];
      var overlaps = (existing || []).filter(function (x) {
        return x.id !== p.id && x.active !== false && String(x.id).indexOf('country-') !== 0 && x.startDate <= p.endDate && (x.endDate || x.startDate) >= p.startDate;
      }).map(function (x) { return { id: x.id, title: x.title, type: x.type, startDate: x.startDate, endDate: x.endDate || x.startDate }; });
      return { planned: p, status: !e ? 'new' : same(p, e) ? 'same' : 'changed', existing: e || null, overlaps: overlaps };
    });
  }

  /** What a record does to attendance, from the School Calendar's own type defaults. */
  function effectsOf(p, typeMeta, holidays, weekendDays) {
    var d = ((typeMeta || {})[p.type] || {}).defaults || {};
    var we = weekendDays && weekendDays.length ? weekendDays : [0, 6];
    var hol = new Set(holidays || []);
    var days = 0;
    for (var x = t(p.startDate); x <= t(p.endDate); x += DAY) { if (we.indexOf(new Date(x).getUTCDay()) < 0 && !hol.has(iso(x))) days++; }
    return {
      weekdays: days,
      students: d.blockStudentAttendance ? 'No class attendance (children at home)' : 'Attendance taken as normal',
      workers: d.blockWorkerAttendance ? 'No check-in (day off)' : 'Check-in as normal (workers at work)',
      schoolDay: d.countAsSchoolDay !== false,
    };
  }

  /** Dates found in text read from a picture or PDF, in reading order, as YYYY-MM-DD (day/month order). */
  function readDates(text, year) {
    var out = [];
    var re = /(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2,4})/g; var m;
    while ((m = re.exec(String(text || '')))) {
      var dd = Number(m[1]); var mm = Number(m[2]); var yy = Number(m[3]); if (yy < 100) yy += 2000;
      if (dd < 1 || dd > 31 || mm < 1 || mm > 12) continue;
      if (year && yy !== Number(year)) continue;
      var s = yy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
      if (iso(t(s)) === s) out.push(s);
    }
    return out;
  }
  /** Dates in reading order fill the boxes: opens, short break closes, short break opens, closes; then the next term. */
  function termsFromDates(dates, count) {
    var n = Math.max(1, Number(count) || Math.round(dates.length / 4) || 1);
    var out = [];
    for (var i = 0; i < n; i++) {
      var d = dates.slice(i * 4, i * 4 + 4);
      out.push({ name: 'Term ' + ['I', 'II', 'III', 'IV'][i], opens: d[0] || '', breakCloses: d[1] || '', breakOpens: d[2] || '', closes: d[3] || '' });
    }
    return out;
  }

  var api = { PRESETS: PRESETS, preset: preset, presetYears: presetYears, check: check, termDays: termDays, plan: plan, diff: diff, effectsOf: effectsOf, readDates: readDates, termsFromDates: termsFromDates, addDays: addDays };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.SomapCountryCalendar = api;
})(typeof self !== 'undefined' ? self : this);
