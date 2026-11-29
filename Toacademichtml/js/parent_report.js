/*
 * Parent written report — the pages printed after the report card for window
 * exams (Midterm 1, End Term, Midterm 2, Annual). 2026-11-29 redesign.
 *
 * Reads the report page's own state and helpers (generatereportform.html is a
 * classic script, so `state`, `buildWrittenReportModel`, `getTeacherName`, ...
 * are page globals). Nothing here changes marks, averages or positions: it only
 * explains them to the parent — per subject, per exam, with attendance, fee
 * punctuality and who to call when results are not pleasing.
 *
 * Entry point: await drawParentReportPages(doc, student)
 */
(function (global) {
  'use strict';

  // Director line shown to parents whose results need attention (per school).
  const DIRECTORS = {
    'socrates-school': { name: 'Mwl. Mnyore', phone: '0686 828 732' },
  };

  const SW_MONTH = { Jan: 'Januari', Feb: 'Februari', Mar: 'Machi', Apr: 'Aprili', May: 'Mei', Jun: 'Juni', Jul: 'Julai', Aug: 'Agosti', Sep: 'Septemba', Oct: 'Oktoba', Nov: 'Novemba', Dec: 'Desemba' };
  const MONTH_ORDER = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // ---------- palette ----------
  const C = {
    ink: [15, 23, 42], body: [30, 41, 59], muted: [100, 116, 139], faint: [148, 163, 184], line: [226, 232, 240], paper: [248, 250, 252], white: [255, 255, 255],
    brand: [13, 92, 99], brand2: [17, 128, 122], gold: [217, 159, 33], indigo: [67, 56, 202], sky: [14, 116, 144],
  };
  const GRADE = {
    A: { fg: [4, 120, 87], bg: [209, 250, 229], soft: [236, 253, 245], word: 'Bora sana' },
    B: { fg: [29, 78, 216], bg: [219, 234, 254], soft: [239, 246, 255], word: 'Vizuri' },
    C: { fg: [180, 83, 9], bg: [254, 243, 199], soft: [255, 251, 235], word: 'Wastani' },
    D: { fg: [194, 65, 12], bg: [255, 237, 213], soft: [255, 247, 237], word: 'Hafifu' },
    F: { fg: [185, 28, 28], bg: [254, 226, 226], soft: [254, 242, 242], word: 'Dhaifu sana' },
  };
  const gradeOf = (p) => {
    const x = Math.max(0, Math.min(100, Number(p) || 0));
    if (x >= 80.5) return 'A';
    if (x >= 60.5) return 'B';
    if (x >= 40.5) return 'C';
    if (x >= 20.5) return 'D';
    return 'F';
  };
  const G = (p) => GRADE[gradeOf(p)];

  // ---------- font (Poppins, embedded once per document) ----------
  const SCRIPT_URL = (document.currentScript && document.currentScript.src) || window.location.href;
  const FONT_FILES = { normal: 'Poppins-Regular.ttf', bold: 'Poppins-SemiBold.ttf' };
  let fontDataPromise = null;
  function loadFontData() {
    if (fontDataPromise) return fontDataPromise;
    fontDataPromise = (async () => {
      const out = {};
      for (const [style, file] of Object.entries(FONT_FILES)) {
        const res = await fetch(new URL(`../../assets/fonts/${file}`, SCRIPT_URL).href, { cache: 'force-cache' });
        if (!res.ok) throw new Error(`font ${file} ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        out[style] = btoa(bin);
      }
      return out;
    })().catch((err) => { console.warn('[ParentReport] font fallback to helvetica', err?.message || err); fontDataPromise = null; return null; });
    return fontDataPromise;
  }
  async function ensureFont(doc) {
    if (doc.__parentFont) return doc.__parentFont;
    const data = await loadFontData();
    if (!data) { doc.__parentFont = 'helvetica'; return doc.__parentFont; }
    try {
      Object.entries(FONT_FILES).forEach(([style, file]) => {
        doc.addFileToVFS(file, data[style]);
        doc.addFont(file, 'Poppins', style);
      });
      doc.__parentFont = 'Poppins';
    } catch (err) {
      console.warn('[ParentReport] font register failed', err?.message || err);
      doc.__parentFont = 'helvetica';
    }
    return doc.__parentFont;
  }

  // ---------- small helpers ----------
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const pct1 = (v) => `${num(v).toFixed(1)}%`;
  const money = (v) => `TSh ${Math.round(num(v)).toLocaleString('en-US')}`;
  const titleCase = (s) => String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bS\b/g, 's');
  function prettyExam(label) {
    const raw = String(label || '').trim();
    if (!raw) return 'Mtihani';
    if (/^monthly$/i.test(raw)) return 'Mtihani wa mwezi';
    if (raw === raw.toUpperCase()) return titleCase(raw).replace(/Director'S/i, "Director's");
    return raw;
  }
  const swMonth = (k) => SW_MONTH[k] || k || '';
  const examName = (pt) => { const e = prettyExam(pt.examLabel); return `${swMonth(pt.monthKey)} (${e === 'Mtihani wa mwezi' ? 'mtihani wa mwezi' : e})`; };
  const firstName = (name) => titleCase(String(name || '').trim().split(/\s+/)[0] || 'Mwanafunzi');
  const knownTeacher = (t) => t && String(t).trim() && String(t).trim().toLowerCase() !== 'teacher';
  const fmtDate = (ts) => {
    const d = new Date(num(ts));
    if (!num(ts) || Number.isNaN(d.getTime())) return '-';
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  };
  const moveWord = (d) => (d > 0.05 ? `amepanda kwa ${Math.abs(d).toFixed(1)}` : (d < -0.05 ? `ameshuka kwa ${Math.abs(d).toFixed(1)}` : 'amebaki palepale'));

  /** '+2550789756065' / '255789756065' / '789756065' -> '0789 756 065'. */
  function prettyPhone(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.startsWith('2550')) d = `0${d.slice(4)}`;
    else if (d.startsWith('255') && d.length === 12) d = `0${d.slice(3)}`;
    else if (d.length === 9 && /^[67]/.test(d)) d = `0${d}`;
    return d.length === 10 ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : String(raw).trim();
  }
  function teacherPhone(name) {
    if (!knownTeacher(name)) return '';
    const map = state.teacherPhoneByName;
    return prettyPhone((map && map.get(String(name).trim().toUpperCase())) || '');
  }
  const listJoin = (arr) => (arr.length <= 1 ? (arr[0] || '') : `${arr.slice(0, -1).join(', ')} na ${arr[arr.length - 1]}`);
  const vsClass = (p, c) => (Math.abs(p - c) < 1 ? 'yuko sawa na wastani huo' : `yuko ${p >= c ? 'juu' : 'chini'} yake kwa alama ${Math.abs(p - c).toFixed(1)}`);

  // ---------- data model ----------
  function studentCandidates(student) {
    try { return getStudentLookupCandidates(student.adm, state.rawStudents?.[student.adm] || student); } catch (_) { return [student.adm]; }
  }
  function lookupIn(map, student) {
    if (!map) return null;
    try { return pickMapValueByCandidates(map, buildNormalizedValueLookup(map), studentCandidates(student)); } catch (_) { return map[student.adm] || null; }
  }

  /** Class mean per exam sitting and per subject per sitting, from the window's records. */
  function classMeans() {
    if (state.__parentClassMeansFor === state.reportWindow) return state.__parentClassMeans;
    const overall = {}; const bySubject = {};
    (state.reportWindow?.records || []).forEach((rec) => {
      const key = `${rec.examKey || rec.examLabel || 'exam'}::${rec.monthKey || ''}`;
      const pcts = []; const subj = {};
      Object.values(rec.data || {}).forEach((subjects) => {
        const list = Object.values(subjects || {});
        const st = studentPercentFrom(list);
        if (st.attemptedCount > 0) pcts.push(st.pct);
        list.forEach((it) => {
          const sc = num(it?.score); const mx = num(it?.max);
          if (!(mx > 0) || !(sc > 0)) return;
          const name = canonicalSubjectName(it?.subject || '');
          (subj[name] = subj[name] || []).push((sc * 100) / mx);
        });
      });
      overall[key] = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
      bySubject[key] = Object.fromEntries(Object.entries(subj).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length]));
    });
    state.__parentClassMeans = { overall, bySubject };
    state.__parentClassMeansFor = state.reportWindow;
    return state.__parentClassMeans;
  }

  function monthlyAttendance(student) {
    const out = {};
    Object.entries(state.attendanceByMonth || {}).forEach(([mon, map]) => {
      const a = lookupIn(map, student);
      const days = num(a?.days || (num(a?.present) + num(a?.absent)));
      if (days > 0) out[mon] = { present: num(a.present || a.daysPresent), days, pct: (num(a.present || a.daysPresent) * 100) / days };
    });
    return out;
  }

  /** Replay dated payments against the schedule: when was each instalment covered? */
  function feeTimeline(student) {
    const schedule = (student.feeSchedule || []).filter((it) => num(it.amount) > 0).slice().sort((a, b) => num(a.toTs) - num(b.toTs));
    const payments = (student.feePayments || []).filter((p) => num(p.amount) > 0 && num(p.ts) > 0).slice().sort((a, b) => a.ts - b.ts);
    const paidTotal = num(student.paid);
    const paymentsTotal = payments.reduce((s, p) => s + p.amount, 0);
    const datedReliable = payments.length > 0 && Math.abs(paymentsTotal - paidTotal) <= Math.max(1000, paidTotal * 0.02);
    const now = Date.now();
    let cumDue = 0;
    const yearFee = num(student.totalFee);
    const rows = schedule.map((it) => {
      // 2026+ rule: the year's fee beats plan rows, so an instalment never needs more than the fee itself.
      cumDue = yearFee > 0 ? Math.min(cumDue + num(it.amount), yearFee) : cumDue + num(it.amount);
      let coveredAt = null; let run = 0;
      if (datedReliable) {
        for (const p of payments) { run += p.amount; if (run + 0.5 >= cumDue) { coveredAt = p.ts; break; } }
      } else if (paidTotal + 0.5 >= cumDue) {
        coveredAt = -1; // covered, date unknown
      }
      const due = num(it.toTs);
      let status; let tone;
      if (coveredAt === -1) { status = 'Imelipwa'; tone = 'ok'; }
      else if (coveredAt) {
        const late = due ? Math.floor((coveredAt - due) / 86400000) : 0;
        if (late > 0) { status = `Imechelewa siku ${late}`; tone = 'late'; }
        else { status = 'Kwa wakati'; tone = 'ok'; }
        it.__late = Math.max(0, late);
      } else if (due && due < now) { status = 'Haijalipwa - muda umepita'; tone = 'over'; }
      else { status = 'Bado muda wake'; tone = 'wait'; }
      return { label: it.label || 'Awamu', amount: num(it.amount), due, coveredAt: coveredAt > 0 ? coveredAt : null, status, tone, late: it.__late || 0 };
    });
    return { rows, payments, datedReliable, paidTotal, required: num(student.totalFee), balance: num(student.balance) };
  }

  /**
   * The learner's marks for every exam sitting in the window, read straight from
   * the window's exam records (matched by every key the learner has: record id,
   * admission no., ...). Independent of the page's remapped caches, so a PDF can
   * never come out without subjects.
   */
  function studentWindowData(student) {
    const bySubject = new Map();
    const series = [];
    const exams = [];
    (state.reportWindow?.records || []).forEach((rec) => {
      const exam = {
        key: `${rec.examKey || rec.examLabel || 'exam'}::${rec.monthKey || ''}`,
        examKey: rec.examKey, examLabel: rec.examLabel || 'Exam', monthKey: rec.monthKey, monthLabel: rec.monthLabel,
      };
      const data = lookupIn(rec.data, student);
      if (!data) return;
      let s = 0; let mx = 0; let n = 0;
      const seen = new Set();
      Object.entries(data).forEach(([key, raw]) => {
        const score = num(raw?.score); const max = num(raw?.max);
        if (!attemptedItem({ score, max })) return;
        const subject = canonicalSubjectName(raw?.subject || key);
        if (!subject || seen.has(subject)) return; // one mark per subject per exam
        seen.add(subject);
        if (!bySubject.has(subject)) bySubject.set(subject, []);
        bySubject.get(subject).push({ ...exam, score, max, pct: (score * 100) / max });
        s += score; mx += max; n += 1;
      });
      if (n) { exams.push(exam); series.push({ ...exam, score: s, max: mx, attempts: n, pct: (s * 100) / mx }); }
    });
    const order = (a, b) => MONTH_ORDER.indexOf(a.monthKey) - MONTH_ORDER.indexOf(b.monthKey) || String(a.examLabel).localeCompare(String(b.examLabel));
    series.sort(order); exams.sort(order);
    bySubject.forEach((list) => list.sort(order));
    return { bySubject, series, exams };
  }

  function buildModel(student) {
    const means = classMeans();
    const att = monthlyAttendance(student);
    const win = studentWindowData(student);
    const series = win.series.map((pt) => ({
      ...pt,
      classPct: means.overall[pt.key] ?? null,
      att: att[pt.monthKey]?.pct ?? null,
    }));
    const cohort = state.students.length || state.filtered.length || 0;
    const peers = state.students || [];
    const subjects = Array.from(win.bySubject.entries()).map(([subject, logs]) => {
      const card = student.subjectStats?.subjectMap?.[subject];
      // Same figure as the report card when the card has it; else the window sum.
      const sumS = logs.reduce((a, l) => a + l.score, 0); const sumM = logs.reduce((a, l) => a + l.max, 0);
      const studentPct = card && attemptedItem(card) ? num(card.percent) : (sumM > 0 ? (sumS * 100) / sumM : 0);
      const classRecs = peers.map((pp) => pp.subjectStats?.subjectMap?.[subject]).filter((r) => attemptedItem(r));
      const classPct = classRecs.length ? classRecs.reduce((a, r) => a + (num(r.score) * 100) / (num(r.max) || 100), 0) / classRecs.length : null;
      const history = logs.map((h) => ({ ...h, classPct: means.bySubject[h.key]?.[subject] ?? null }));
      let teacher = '';
      try { teacher = getTeacherName(subject, student); } catch (_) { teacher = ''; }
      teacher = knownTeacher(teacher) ? teacher : '';
      return {
        subject, studentPct, classPct, history, examsDone: logs.length, teacher, phone: teacherPhone(teacher),
        position: student.subjectPositions?.[subject] || null, grade: gradeOf(studentPct),
      };
    }).sort((a, b) => b.studentPct - a.studentPct);
    const base = {
      show: isSyntheticWindowExam(state.examKey),
      examBreakdown: {
        exams: win.exams,
        examCount: win.exams.length,
        subjectRows: subjects.map((sub) => ({
          subject: sub.subject,
          averagePct: sub.studentPct,
          cells: win.exams.map((e) => { const hit = sub.history.find((h) => h.key === e.key); return hit ? { pct: hit.pct } : { pct: null }; }),
        })),
      },
    };
    const assignment = (() => { try { return getAssignmentForStudent(student); } catch (_) { return null; } })();
    const classTeacher = assignment?.classTeacher?.name ? { name: assignment.classTeacher.name, phone: prettyPhone(assignment.classTeacher.phone || '') } : null;
    const schoolId = String((window.SOMAP && SOMAP.getSchool && SOMAP.getSchool()?.id) || '').trim();
    return {
      base, series, subjects, att, cohort, classTeacher,
      director: DIRECTORS[schoolId] || null,
      fees: feeTimeline(student),
      classAvg: (() => { try { return num(classAveragePct()); } catch (_) { return 0; } })(),
      name: student.name || 'Mwanafunzi', first: firstName(student.name), avg: num(student.avg), grade: gradeOf(student.avg),
      position: student.overallPosition && student.overallPosition !== '-' ? student.overallPosition : null,
      months: (state.reportWindow?.months || []).map(swMonth),
    };
  }

  // ---------- Swahili analysis ----------
  function headline(m) {
    const n = m.first; const a = pct1(m.avg); const g = m.grade;
    const pos = m.position ? `, akishika nafasi ya ${m.position} kati ya wanafunzi ${m.cohort} darasani` : '';
    const weak = m.subjects.filter((s) => s.studentPct < 50).sort((a, b) => a.studentPct - b.studentPct).map((s) => s.subject);
    const weakText = weak.length ? listJoin(weak.slice(0, 3)) : (m.subjects[m.subjects.length - 1]?.subject || '');
    const rel = m.classAvg > 0 && m.avg < m.classAvg - 3 ? ` Hata hivyo, wastani wa darasa ni ${pct1(m.classAvg)}, hivyo bado yuko chini ya wenzake kwa alama ${(m.classAvg - m.avg).toFixed(1)}.` : (m.classAvg > 0 && m.avg > m.classAvg + 3 ? ` Yuko juu ya wastani wa darasa (${pct1(m.classAvg)}) kwa alama ${(m.avg - m.classAvg).toFixed(1)}.` : '');
    const win = state.examType === 'Annual' ? `mwaka ${state.year}` : `kipindi cha ${state.examType} ${state.year}`;
    if (g === 'A') return `Hongera sana! ${n} amemaliza ${win} kwa wastani wa ${a}, daraja A${pos}. Hiki ni kiwango cha juu kabisa na kinaonesha bidii, nidhamu na uelewa mzuri. Tunajivunia sana; endelea kumtia moyo ili adumishe kiwango hiki.${rel}`;
    if (g === 'B') return `Hongera! ${n} amemaliza ${win} kwa wastani wa ${a}, daraja B${pos}. Ni matokeo mazuri yanayoonesha juhudi.${rel} Ana nafasi ya kufikia daraja A akiongeza nguvu kwenye ${weakText}.`;
    if (g === 'C') return `${n} amemaliza ${win} kwa wastani wa ${a}, daraja C${pos}. Ana msingi, lakini matokeo haya bado hayaridhishi na yako chini ya uwezo wake.${rel} Tunaomba ushirikiano wako wa karibu, hasa kwenye ${weakText}. Mawasiliano ya walimu yapo mwisho wa taarifa hii.`;
    return `Matokeo ya ${n} ya wastani wa ${a}, daraja ${g}${pos}, yanatia wasiwasi mkubwa na yanahitaji hatua za haraka. Tafadhali wasiliana na walimu wa masomo husika mapema, na ikibidi mpigie Mkurugenzi moja kwa moja ili tuweke mpango maalumu wa kumsaidia. Mawasiliano yapo mwisho wa taarifa hii.`;
  }

  function journeyLines(m) {
    const list = m.series.filter((p) => Number.isFinite(p.pct));
    return list.map((p, i) => {
      const prev = list[i - 1];
      const move = prev ? `; ${moveWord(p.pct - prev.pct)} ukilinganisha na ${examName(prev)}` : '';
      const cls = Number.isFinite(p.classPct) ? ` Wastani wa darasa ulikuwa ${pct1(p.classPct)}, hivyo ${vsClass(p.pct, p.classPct)}.` : '';
      const att = Number.isFinite(p.att) ? ` Mahudhurio ya ${swMonth(p.monthKey)}: ${pct1(p.att)}.` : '';
      return `${examName(p)}: alipata ${pct1(p.pct)}${move}.${cls}${att}`;
    });
  }

  function journeySummary(m) {
    const list = m.series.filter((p) => Number.isFinite(p.pct));
    if (!list.length) return 'Hakuna mitihani iliyorekodiwa kwenye kipindi hiki.';
    if (list.length === 1) return `Kwa sasa ana mtihani mmoja tu uliohesabiwa: ${examName(list[0])} (${pct1(list[0].pct)}).`;
    const best = list.reduce((a, b) => (b.pct > a.pct ? b : a));
    const low = list.reduce((a, b) => (b.pct < a.pct ? b : a));
    const first = list[0]; const last = list[list.length - 1];
    const d = last.pct - first.pct;
    const half = Math.floor(list.length / 2);
    const early = list.slice(0, half).reduce((s, p) => s + p.pct, 0) / Math.max(1, half);
    const late = list.slice(half).reduce((s, p) => s + p.pct, 0) / Math.max(1, list.length - half);
    let trend;
    if (d > 5) trend = `Kwa ujumla anapanda: kutoka ${pct1(first.pct)} kwenye ${examName(first)} hadi ${pct1(last.pct)} kwenye ${examName(last)}. Hongera kwa juhudi hizi; zinaonekana, aendelee hivyo!`;
    else if (d < -5) trend = `Kwa ujumla ameshuka kutoka ${pct1(first.pct)} kwenye ${examName(first)} hadi ${pct1(last.pct)} kwenye ${examName(last)}. Ni muhimu kujua chanzo cha kushuka huku mapema.`;
    else if (m.grade === 'A') trend = `Amedumisha kiwango cha juu katika mitihani yote (kutoka ${pct1(first.pct)} hadi ${pct1(last.pct)}). Hongera kwa uthabiti huu!`;
    else trend = `Matokeo yake yamekuwa karibu na kiwango kimoja (kutoka ${pct1(first.pct)} hadi ${pct1(last.pct)}); sasa anahitaji msukumo wa kuvuka kiwango hiki.`;
    const halves = late - early > 3 ? ' Nusu ya pili ya kipindi ilikuwa bora kuliko ya kwanza.' : (early - late > 3 ? ' Nusu ya pili ya kipindi ilikuwa dhaifu kuliko ya kwanza.' : '');
    return `${trend}${halves} Mtihani wake bora ulikuwa ${examName(best)} (${pct1(best.pct)}) na wa chini ulikuwa ${examName(low)} (${pct1(low.pct)}).`;
  }

  function attendanceAnalysis(m, student) {
    const months = Object.entries(m.att).sort((a, b) => MONTH_ORDER.indexOf(a[0]) - MONTH_ORDER.indexOf(b[0]));
    const overall = num(student.attendancePercent);
    if (!months.length) return `Mahudhurio ya jumla ni ${pct1(overall)}. Rejista za kila mwezi hazikupatikana kwa uchambuzi wa kina.`;
    const low = months.filter(([, a]) => a.pct < 90);
    const lowest = months.reduce((a, b) => (b[1].pct < a[1].pct ? b : a));
    const best = months.reduce((a, b) => (b[1].pct > a[1].pct ? b : a));
    let s = `Mahudhurio ya jumla ni ${pct1(overall)}. Mwezi aliohudhuria vizuri zaidi ni ${swMonth(best[0])} (${pct1(best[1].pct)}), na wa chini ni ${swMonth(lowest[0])} (${pct1(lowest[1].pct)}).`;
    if (low.length) s += ` Miezi yenye mahudhurio chini ya 90%: ${low.map(([k, a]) => `${swMonth(k)} (${pct1(a.pct)})`).join(', ')}.`;
    // Link to results: exam months with attendance
    const pairs = m.series.filter((p) => Number.isFinite(p.att) && Number.isFinite(p.pct));
    if (pairs.length >= 3) {
      const ma = pairs.reduce((s2, p) => s2 + p.att, 0) / pairs.length;
      const mp = pairs.reduce((s2, p) => s2 + p.pct, 0) / pairs.length;
      let cov = 0; let va = 0; let vp = 0;
      pairs.forEach((p) => { cov += (p.att - ma) * (p.pct - mp); va += (p.att - ma) ** 2; vp += (p.pct - mp) ** 2; });
      const r = va > 0 && vp > 0 ? cov / Math.sqrt(va * vp) : 0;
      if (r > 0.4) s += ' Uchambuzi unaonesha kwamba miezi aliyohudhuria vizuri ndiyo aliyofanya vizuri zaidi kwenye mitihani; mahudhurio ya kila siku yana mchango mkubwa kwake.';
      else if (r < -0.4) s += ' Mahudhurio hayakuonesha kuhusiana moja kwa moja na matokeo; changamoto zake zinahitaji kuangaliwa zaidi kwenye uelewa wa mada na maandalizi ya mitihani.';
    }
    if (overall >= 95 && m.avg < 60.5) s += ` Kwa kuwa ${m.first} anahudhuria vizuri lakini matokeo bado hayaridhishi, tatizo si utoro: tafadhali mpigie mwalimu wa somo husika ili tuchunguze pamoja anapokwama.`;
    else if (overall < 85) s += ' Utoro unapunguza mwendelezo wa masomo; tunaomba ufuatiliaji wa karibu wa kila siku.';
    else if (overall >= 95) s += ' Hongera kwa mahudhurio mazuri; ni msingi imara wa mafanikio yake.';
    return s;
  }

  function feeAnalysis(m) {
    const f = m.fees;
    const paidPct = f.required > 0 ? (f.paidTotal * 100) / f.required : 0;
    let s = f.required > 0
      ? `Ada ya mwaka ni ${money(f.required)}. Kufikia sasa umelipa ${money(f.paidTotal)} (${paidPct.toFixed(0)}%)${f.balance > 0.5 ? `, salio ni ${money(f.balance)}` : ', na ada imekamilika'}.`
      : 'Taarifa za ada hazikupatikana kwa ukamilifu.';
    const rows = f.rows;
    if (rows.length && f.datedReliable) {
      const onTime = rows.filter((r) => r.tone === 'ok').length;
      const late = rows.filter((r) => r.tone === 'late');
      const over = rows.filter((r) => r.tone === 'over');
      if (rows.length === 1) s += ` Awamu yake ya malipo (${rows[0].label}) ${rows[0].tone === 'ok' ? 'ililipwa ndani ya muda' : rows[0].tone === 'late' ? `ililipwa baada ya tarehe kupita kwa siku ${rows[0].late}` : rows[0].tone === 'over' ? 'bado haijakamilika ingawa muda umepita' : 'bado ina muda'}`;
      else if (onTime === 0) s += ` Hakuna awamu iliyolipwa ndani ya muda kati ya awamu ${rows.length}`;
      else s += ` Kati ya awamu ${rows.length} za malipo, ${onTime} zililipwa ndani ya muda`;
      if (late.length && rows.length > 1) s += `${onTime === 0 ? ';' : ','} ${late.length === rows.length ? `zote ${late.length}` : late.length} zililipwa baada ya tarehe kupita (wastani wa kuchelewa siku ${Math.round(late.reduce((a, r) => a + r.late, 0) / late.length)})`;
      if (over.length && rows.length > 1) s += `, na ${over.length} bado hazijalipwa ingawa muda umepita`;
      s += '.';
      if (!late.length && !over.length) s += ' Asante sana kwa kulipa kwa wakati; inamsaidia mwanafunzi kusoma bila usumbufu.';
      else if (over.length) s += ' Tunaomba ukamilishe malipo yaliyopitwa na muda ili mwanafunzi asikatizwe masomo.';
      else s += ' Tunaomba kulipa kabla ya tarehe za mwisho kwa awamu zijazo.';
    } else if (rows.length) {
      const over = rows.filter((r) => r.tone === 'over').length;
      if (over) s += ` Kuna awamu ${over} ambazo muda wake umepita bila kukamilika.`;
    }
    if (f.payments.length && f.datedReliable) s += ` Umefanya malipo ${f.payments.length}; la mwisho lilikuwa ${fmtDate(f.payments[f.payments.length - 1].ts)}.`;
    return s;
  }

  function subjectStory(sub, m) {
    const n = m.first; const p = sub.studentPct; const g = sub.grade;
    const open = {
      A: `Hongera sana kwa ${sub.subject}! ${n} amepata wastani wa ${pct1(p)}, daraja A. Huu ni ushahidi wa uelewa wa kina na bidii; ni moja ya nguvu zake kubwa.`,
      B: `Kazi nzuri katika ${sub.subject}: wastani wa ${pct1(p)}, daraja B. Uelewa upo; akiongeza usahihi na mazoezi anaweza kufikia A.`,
      C: `Katika ${sub.subject} amepata wastani wa ${pct1(p)}, daraja C. Msingi upo, lakini bado kuna mada nyingi zinazohitaji marudio ya karibu.`,
      D: `${sub.subject} linahitaji msaada wa haraka: wastani ni ${pct1(p)}, daraja D. Kuna mapengo makubwa ya uelewa.`,
      F: `${sub.subject} ni somo lenye changamoto kubwa sana: wastani ni ${pct1(p)}, daraja F. Anahitaji mpango maalumu wa kurejesha misingi ya somo hili.`,
    }[g];
    const h = sub.history.filter((x) => Number.isFinite(x.pct));
    const path = h.length ? ` Safari yake: ${h.map((x, i) => `${swMonth(x.monthKey)}${h.filter((y) => y.monthKey === x.monthKey).length > 1 ? ` (${prettyExam(x.examLabel)})` : ''} ${pct1(x.pct)}${i ? ` (${(x.pct - h[i - 1].pct) >= 0 ? '+' : ''}${(x.pct - h[i - 1].pct).toFixed(1)})` : ''}`).join(', ')}.` : '';
    let move = '';
    if (h.length >= 2) {
      const d = h[h.length - 1].pct - h[0].pct;
      if (d > 5) move = g === 'A' || g === 'B'
        ? ` Amepanda kwa alama ${d.toFixed(1)} tangu ${swMonth(h[0].monthKey)}; endelea hivyo!`
        : ` Tunampongeza kwa kupanda kwa alama ${d.toFixed(1)} tangu ${swMonth(h[0].monthKey)}. Anajitahidi; tumtie moyo aendelee kuvuta juu.`;
      else if (d < -5) move = ` Ameshuka kwa alama ${Math.abs(d).toFixed(1)} tangu ${swMonth(h[0].monthKey)}; ni muhimu kujua mada zilizomwangusha.`;
      const hi = Math.max(...h.map((x) => x.pct)); const lo = Math.min(...h.map((x) => x.pct));
      const swings = hi - lo >= 25;
      if (Math.abs(d) <= 5) move = swings ? ` Mtihani wa kwanza na wa mwisho unakaribiana (${pct1(h[0].pct)} na ${pct1(h[h.length - 1].pct)}).` : ' Kiwango chake kimekuwa thabiti katika mitihani yote.';
      if (swings) move += ` Matokeo yake yanapanda na kushuka sana (kati ya ${pct1(lo)} na ${pct1(hi)}), jambo linaloonesha kuwa maandalizi kabla ya kila mtihani hayalingani; anahitaji ratiba ya marudio ya kudumu.`;
    } else if (h.length === 1) {
      move = ` Somo hili limefanyika mara moja tu kwenye kipindi hiki (${swMonth(h[0].monthKey)}).`;
    }
    const cls = Number.isFinite(sub.classPct) && sub.classPct > 0
      ? ` Wastani wa darasa ni ${pct1(sub.classPct)}, hivyo ${vsClass(p, sub.classPct)}${sub.position ? `; nafasi yake katika somo hili ni ${sub.position} kati ya ${m.cohort}` : ''}.`
      : '';
    let act;
    const falling = h.length >= 2 && (h[h.length - 1].pct - h[0].pct) < -8;
    if (p < 50 || falling) {
      act = sub.teacher
        ? ` Tafadhali mpigie mwalimu ${sub.teacher}${sub.phone ? ` kwa simu ${sub.phone}` : ''} ili mpange pamoja namna ya kumsaidia.`
        : ` Tafadhali wasiliana na mwalimu wa darasa${m.classTeacher ? ` ${m.classTeacher.name}${m.classTeacher.phone ? ` (${m.classTeacher.phone})` : ''}` : ''} ili akuunganishe na mwalimu wa somo hili.`;
    } else if (g === 'A') act = ' Aendelee kupewa maswali yenye changamoto zaidi ili akue zaidi.';
    else act = ' Mazoezi ya mara kwa mara na kusahihisha makosa ya mitihani iliyopita yatamwinua zaidi.';
    if (g !== 'A') act += ` Ushauri wa kujisomea: ${subjectTip(sub.subject)}.`;
    return `${open}${path}${move}${cls}${act}`.replace(/\s+/g, ' ').trim();
  }

  // Practical study advice per subject (matched loosely by name).
  function subjectTip(subject) {
    const s = String(subject || '').toLowerCase();
    if (/math|hesabu|hisabati/.test(s)) return 'afanye angalau maswali 10 ya hesabu kila siku, akirudia hatua za kila swali alilokosea, na ajifunze jedwali la kuzidisha mpaka aweze bila kusita';
    if (/english/.test(s)) return 'asome hadithi fupi au kitabu cha Kiingereza kila siku, aandike maneno mapya matano na kuyatumia katika sentensi, na azungumze Kiingereza nyumbani';
    if (/kiswahili/.test(s)) return 'asome vitabu na magazeti ya Kiswahili, aandike insha fupi kila wiki, na arudie sarufi (ngeli, nyakati, viambishi)';
    if (/science|sayansi/.test(s)) return 'arudie michoro na maelezo ya kila mada, ajibu maswali ya mitihani iliyopita, na ahusishe anachojifunza na mazingira ya nyumbani';
    if (/geograph|jiograf/.test(s)) return 'ajizoeze kusoma na kuchora ramani, akariri dhana kuu kwa michoro, na ajibu maswali ya mitihani iliyopita';
    if (/histor|historia/.test(s)) return 'atengeneze muhtasari wa matukio muhimu na tarehe zake, na asimulie kwa maneno yake mada aliyosoma';
    if (/civic|uraia|maadili|social|jamii/.test(s)) return 'asome muhtasari wa kila mada na kujadili mifano ya maisha halisi nyumbani';
    if (/french|kifaransa/.test(s)) return 'ajifunze msamiati mpya kila siku na kusoma kwa sauti sentensi fupi za Kifaransa';
    if (/art|sanaa|draw/.test(s)) return 'afanye mazoezi ya kuchora na kubuni kazi ndogo nyumbani kila wiki';
    if (/ict|computer|tehama|dsa/.test(s)) return 'arudie dhana kuu kwa vitendo na kuandika maelezo mafupi ya kila mada';
    if (/religion|dini|bible|quran/.test(s)) return 'asome na kujadili mafundisho ya kila wiki na kuandika mambo makuu aliyojifunza';
    return 'arudie madaftari yake kila siku na ajibu maswali ya mitihani iliyopita';
  }

  /** Overall written analysis (several short paragraphs). */
  function overallAnalysis(m, student) {
    const n = m.first;
    const examList = m.series.map(examName);
    const win = state.examType === 'Annual' ? `mwaka ${state.year} (Januari hadi Novemba)` : `kipindi cha ${state.examType} ${state.year}`;
    const paras = [];
    let p1 = `Taarifa hii inaeleza kwa kina maendeleo ya ${n} katika ${win}. Wastani wake wa jumla umetokana na mitihani ${m.series.length} iliyohesabiwa: ${listJoin(examList)}.`;
    p1 += ` Amepata wastani wa ${pct1(m.avg)}, daraja ${m.grade} (${GRADE[m.grade].word.toLowerCase()})${m.position ? `, na ameshika nafasi ya ${m.position} kati ya wanafunzi ${m.cohort}` : ''}.`;
    if (m.classAvg > 0) p1 += ` Wastani wa darasa zima ni ${pct1(m.classAvg)}, hivyo ${Math.abs(m.avg - m.classAvg) < 1 ? 'yuko sawa na wastani wa darasa' : `yuko ${m.avg > m.classAvg ? 'juu' : 'chini'} ya wastani wa darasa kwa alama ${Math.abs(m.avg - m.classAvg).toFixed(1)}`}.`;
    paras.push(p1);
    const subs = m.subjects;
    if (subs.length) {
      const top = subs.slice(0, Math.min(3, subs.length));
      const bottom = subs.slice().reverse().filter((s) => !top.includes(s)).slice(0, 3);
      const aSubs = subs.filter((s) => s.grade === 'A').map((s) => s.subject);
      const topText = listJoin(top.map((s) => `${s.subject} (${pct1(s.studentPct)})`));
      let p2 = top[0].studentPct >= 60.5
        ? `Masomo anayoyamudu zaidi ni ${topText}.`
        : `Hakuna somo alilofikia kiwango kinachoridhisha (60% au zaidi). Masomo aliyofanya afadhali kidogo kuliko mengine ni ${topText}, lakini nayo bado yanahitaji kazi.`;
      if (aSubs.length) p2 += ` Amepata daraja A katika ${listJoin(aSubs)}; hili ni jambo la kujivunia na la kumpongeza.`;
      if (bottom.length) {
        p2 += ` Masomo yanayohitaji nguvu zaidi ni ${listJoin(bottom.map((s) => `${s.subject} (${pct1(s.studentPct)})`))}.`;
        const veryWeak = bottom.filter((s) => s.studentPct < 40.5).map((s) => s.subject);
        if (veryWeak.length) p2 += ` ${listJoin(veryWeak)} ${veryWeak.length > 1 ? 'yako' : 'liko'} chini ya 40%, kiwango kinachohitaji mpango maalumu wa marudio kati ya nyumbani na shule.`;
      }
      const rising = subs.filter((s) => s.history.length >= 2 && s.history[s.history.length - 1].pct - s.history[0].pct > 5).map((s) => s.subject);
      const falling = subs.filter((s) => s.history.length >= 2 && s.history[s.history.length - 1].pct - s.history[0].pct < -5).map((s) => s.subject);
      if (rising.length) p2 += ` Masomo yanayopanda tangu mwanzo wa kipindi: ${listJoin(rising)}.`;
      if (falling.length) p2 += ` Masomo yanayoshuka: ${listJoin(falling)}; haya yanahitaji kufuatiliwa mapema.`;
      paras.push(p2);
    }
    const attPct = num(student.attendancePercent);
    let p3 = `Kuhusu mahudhurio, ${n} amehudhuria ${pct1(attPct)} ya siku za masomo${student.attendanceDays ? ` (siku ${student.presents} kati ya ${student.attendanceDays})` : ''}. `;
    p3 += attPct >= 95 ? 'Haya ni mahudhurio mazuri sana.' : attPct >= 85 ? 'Mahudhurio yanaridhisha lakini bado kuna siku alizokosa.' : 'Mahudhurio haya ni hafifu na yanaathiri mwendelezo wa masomo yake.';
    p3 += m.fees.balance <= 0.5 ? ' Ada ya shule imekamilika, hivyo anasoma bila kikwazo cha malipo.' : ` Bado kuna salio la ada la ${money(m.fees.balance)}.`;
    paras.push(p3);
    return paras;
  }

  /** Conclusion with a concrete target for the next period. */
  function conclusion(m) {
    const n = m.first;
    const next = { F: 20.5, D: 40.5, C: 60.5, B: 80.5 }[m.grade];
    const target = next ? Math.min(100, Math.max(next, m.avg + 5)) : Math.min(100, Math.max(85, m.avg));
    const best = m.subjects[0]; const weakest = m.subjects[m.subjects.length - 1];
    const list = m.series;
    const d = list.length >= 2 ? list[list.length - 1].pct - list[0].pct : 0;
    let s = `Kwa ujumla, ${n} ${performanceBandNarrative(m.avg)}.`;
    if (best) s += ` Nguvu yake kuu ni ${best.subject} (${pct1(best.studentPct)})`;
    if (weakest && weakest !== best) s += `, na eneo la kwanza la kuwekea nguvu ni ${weakest.subject} (${pct1(weakest.studentPct)})`;
    s += '.';
    if (list.length >= 2) s += d > 5 ? ' Mwelekeo wake ni wa kupanda, jambo linalotupa matumaini makubwa.' : d < -5 ? ' Mwelekeo wake ni wa kushuka, hivyo hatua za haraka zinahitajika sasa, si baadaye.' : ' Kiwango chake kimekuwa thabiti; sasa anahitaji msukumo wa kupanda zaidi.';
    s += next
      ? ` Lengo letu kwa kipindi kijacho ni afikie wastani wa angalau ${target.toFixed(0)}%${next <= 80.5 ? `, yaani daraja ${gradeOf(next)}` : ''}.`
      : ` Lengo letu kwa kipindi kijacho ni adumishe daraja A kwa wastani wa angalau ${target.toFixed(0)}%.`;
    s += ` Tukishirikiana, wewe ukiwa nyumbani, ${n} mwenyewe na sisi walimu hapa shuleni, tuna uhakika lengo hili linafikika.`;
    return s;
  }

  function actionPlan(m, student) {
    const weak = m.subjects.filter((s) => s.studentPct < 60.5).sort((a, b) => a.studentPct - b.studentPct);
    const strong = m.subjects.filter((s) => s.studentPct >= 80.5);
    const parent = [];
    const child = [];
    const school = [];
    if (weak.length) parent.push(`Kagua madaftari ya ${listJoin(weak.slice(0, 3).map((s) => s.subject))} kila wiki na uulize alichojifunza.`);
    if (num(student.attendancePercent) < 90) parent.push('Hakikisha anahudhuria kila siku na kufika shuleni mapema; kila siku anayokosa ni somo analopoteza.');
    if (m.fees.balance > 0.5) parent.push(`Kamilisha salio la ada la ${money(m.fees.balance)} ili asikatizwe masomo.`);
    parent.push('Mpe muda na mahali tulivu pa kujisomea nyumbani, angalau saa moja kila siku, bila televisheni wala simu.');
    parent.push('Hakikisha analala mapema na kupata kifungua kinywa kabla ya kuja shuleni.');
    if (strong.length) parent.push(`Mpongeze kwa ${listJoin(strong.map((s) => s.subject))}; pongezi zinajenga ari ya kusoma.`);
    else parent.push('Mpongeze kwa kila hatua ndogo ya kupanda; pongezi zinajenga ari ya kusoma.');
    weak.slice(0, 2).forEach((s) => child.push(`${s.subject}: ${subjectTip(s.subject)}.`));
    child.push('Aandike makosa ya kila mtihani kwenye daftari maalumu na ayarudie mpaka aweze kujibu bila msaada.');
    child.push('Aulize mwalimu pale asipoelewa, mapema kabla ya mtihani unaofuata.');
    if (!weak.length) child.push('Ajipe changamoto mpya: maswali magumu zaidi na kusoma vitabu vya ziada.');
    school.push(weak.length ? `Walimu wa ${listJoin(weak.slice(0, 3).map((s) => s.subject))} watampa mazoezi ya ziada na kufuatilia maendeleo yake kila wiki.` : 'Walimu watampa kazi zenye changamoto zaidi ili kukuza kipaji chake.');
    school.push('Mwalimu wa darasa atafuatilia mahudhurio, nidhamu na kazi zake za kila siku.');
    school.push('Shule itawasiliana nawe mapema pale tutakapoona mabadiliko yoyote, mazuri au mabaya.');
    return [
      { title: 'Kwa mzazi', items: parent.slice(0, 5), color: C.brand },
      { title: 'Kwa mwanafunzi', items: child.slice(0, 4), color: C.indigo },
      { title: 'Shuleni', items: school, color: C.gold },
    ];
  }

  // ---------- drawing ----------
  async function drawParentReportPages(doc, student, opts = {}) {
    const model = buildModel(student);
    if (!model.base.show) return;
    const FONT = await ensureFont(doc);
    const font = (w = 'normal') => doc.setFont(FONT, w === 'bold' ? 'bold' : 'normal');
    const color = (c) => doc.setTextColor(c[0], c[1], c[2]);
    const fill = (c) => doc.setFillColor(c[0], c[1], c[2]);
    const stroke = (c) => doc.setDrawColor(c[0], c[1], c[2]);
    const M = 12; const W = 186; const BOTTOM = 284;
    let y = 0; let page = 0;
    // Continue on the report card's last page when it has room (no half-empty page).
    const inlineStart = Number.isFinite(opts.startY) && opts.startY > 0 && opts.startY < 150;
    const startPages = doc.getNumberOfPages() - (inlineStart ? 1 : 0);
    const className = (() => { try { return reportClassLabel(student); } catch (_) { return state.className; } })();
    const examTitle = state.examType === 'Annual' ? `Matokeo ya Mwaka ${state.year}` : `${state.examType} ${state.year}`;

    const footer = () => {
      font(); doc.setFontSize(6.8); color(C.faint);
      doc.text(`${state.branch || ''}  ·  Taarifa ya ${model.name}  ·  ${examTitle}`, M, 292);
      doc.text(`Ukurasa ${page}`, M + W, 292, { align: 'right' });
    };
    const header = () => {
      if (page === 1 && inlineStart) {
        y = opts.startY + 4;
        fill(C.brand); doc.roundedRect(M, y, W, 22, 3, 3, 'F');
        fill(C.gold); doc.rect(M + 4, y + 20, W - 8, 0.8, 'F');
        font('bold'); doc.setFontSize(7.5); doc.setTextColor(167, 243, 208);
        doc.text(String(state.branch || 'Socrates School').toUpperCase(), M + 5, y + 6);
        doc.setFontSize(14); color(C.white); doc.text('Taarifa ya Maendeleo kwa Mzazi', M + 5, y + 13);
        font(); doc.setFontSize(8.5); doc.setTextColor(204, 251, 241);
        doc.text(`${model.name}  ·  ${className}  ·  ${examTitle}`, M + 5, y + 18);
        y += 28;
      } else if (page === 1) {
        fill(C.brand); doc.rect(0, 0, 210, 34, 'F');
        fill(C.brand2); doc.rect(0, 34, 210, 1.6, 'F');
        fill(C.gold); doc.rect(0, 35.6, 210, 0.9, 'F');
        font('bold'); doc.setFontSize(8); doc.setTextColor(167, 243, 208);
        doc.text(String(state.branch || 'Socrates School').toUpperCase(), M, 10);
        doc.setFontSize(17); color(C.white);
        doc.text('Taarifa ya Maendeleo kwa Mzazi', M, 19.5);
        font(); doc.setFontSize(9.5); doc.setTextColor(204, 251, 241);
        doc.text(`${model.name}  ·  ${className}  ·  ${examTitle}`, M, 27);
        // right badge
        fill([255, 255, 255]); doc.roundedRect(160, 9, 38, 17, 3, 3, 'F');
        font('bold'); doc.setFontSize(7); color(C.brand); doc.text('KIPINDI', 179, 14, { align: 'center' });
        doc.setFontSize(9.5); color(C.ink); doc.text(state.examType === 'Annual' ? `Jan – Nov ${state.year}` : String(state.examType), 179, 21, { align: 'center' });
        y = 43;
      } else {
        fill(C.brand); doc.rect(0, 0, 210, 14, 'F');
        fill(C.gold); doc.rect(0, 14, 210, 0.8, 'F');
        font('bold'); doc.setFontSize(10); color(C.white);
        doc.text('Taarifa ya Maendeleo kwa Mzazi', M, 9);
        font(); doc.setFontSize(8); doc.setTextColor(204, 251, 241);
        doc.text(`${model.name}  ·  ${examTitle}`, M + W, 9, { align: 'right' });
        y = 21;
      }
      footer();
    };
    const newPage = () => { doc.addPage(); page += 1; header(); };
    const firstPage = () => { if (inlineStart) { page = 1; doc.setPage(doc.getNumberOfPages()); header(); } else newPage(); };
    const ensure = (h) => { if (y + h > BOTTOM) newPage(); };
    // keep = room the section's first content needs, so a title never sits alone at a page bottom.
    const sectionTitle = (title, sub, keep = 30) => {
      ensure(14 + keep);
      fill(C.brand2); doc.roundedRect(M, y, 1.6, 6.5, 0.8, 0.8, 'F');
      font('bold'); doc.setFontSize(11.5); color(C.ink); doc.text(title, M + 4, y + 5.2);
      if (sub) { font(); doc.setFontSize(7.6); color(C.muted); doc.text(sub, M + W, y + 5.2, { align: 'right' }); }
      y += 9.5;
    };
    const paragraph = (text, { size = 8.6, lh = 4.25, x = M, w = W, col = C.body, gap = 2 } = {}) => {
      font(); doc.setFontSize(size); color(col);
      const lines = doc.splitTextToSize(String(text || ''), w);
      lines.forEach((ln) => { ensure(lh + 1); font(); doc.setFontSize(size); color(col); doc.text(ln, x, y + 3.2); y += lh; });
      y += gap;
    };
    const textBlockHeight = (text, size, w, lh) => { font(); doc.setFontSize(size); return doc.splitTextToSize(String(text || ''), w).length * lh; };

    firstPage();

    // ---- hero: overall result + headline message ----
    const gc = GRADE[model.grade];
    const msg = headline(model);
    const msgH = textBlockHeight(msg, 9, 128, 4.4);
    const heroH = Math.max(40, msgH + 16);
    fill(gc.soft); stroke(gc.bg); doc.setLineWidth(0.4); doc.roundedRect(M, y, W, heroH, 4, 4, 'FD');
    fill(gc.fg); doc.roundedRect(M, y, 46, heroH, 4, 4, 'F'); doc.rect(M + 40, y, 6, heroH, 'F');
    font('bold'); color(C.white); doc.setFontSize(7.5); doc.text('WASTANI WA JUMLA', M + 23, y + 8, { align: 'center' });
    doc.setFontSize(24); doc.text(pct1(model.avg), M + 23, y + 20, { align: 'center' });
    doc.setFontSize(10); doc.text(`Daraja ${model.grade} · ${gc.word}`, M + 23, y + 27, { align: 'center' });
    font(); doc.setFontSize(8); doc.text(model.position ? `Nafasi ${model.position} / ${model.cohort}` : `Wanafunzi ${model.cohort}`, M + 23, y + 33.5, { align: 'center' });
    font('bold'); doc.setFontSize(10); color(gc.fg); doc.text(`Ujumbe kwa mzazi wa ${model.first}`, M + 52, y + 8);
    font(); doc.setFontSize(9); color(C.body);
    doc.text(doc.splitTextToSize(msg, 128), M + 52, y + 14);
    y += heroH + 5;

    // ---- KPI cards ----
    const best = model.subjects[0]; const weakest = model.subjects[model.subjects.length - 1];
    const trendPts = model.series.filter((p) => Number.isFinite(p.pct));
    const tDelta = trendPts.length >= 2 ? trendPts[trendPts.length - 1].pct - trendPts[0].pct : 0;
    const feeTone = model.fees.balance <= 0.5 ? 'A' : (student.debtTone === 'danger' ? 'F' : 'C');
    const attPct = num(student.attendancePercent);
    const cards = [
      { t: 'Mahudhurio', v: pct1(attPct), n: student.attendanceDays ? `Siku ${student.presents} kati ya ${student.attendanceDays}` : 'Rejista ya kipindi', g: attPct >= 95 ? 'A' : attPct >= 85 ? 'B' : attPct >= 75 ? 'C' : 'F' },
      { t: 'Ada ya shule', v: model.fees.balance <= 0.5 ? 'Imekamilika' : `Salio ${money(model.fees.balance)}`, n: model.fees.required > 0 ? `Imelipwa ${Math.round((model.fees.paidTotal * 100) / model.fees.required)}% ya ${money(model.fees.required)}` : (student.debtStatus || '-'), g: feeTone },
      { t: 'Mwenendo wa mitihani', v: trendPts.length < 2 ? 'Mwanzo' : (tDelta > 5 ? 'Anapanda' : tDelta < -5 ? 'Anashuka' : 'Thabiti'), n: trendPts.length >= 2 ? `${tDelta >= 0 ? '+' : ''}${tDelta.toFixed(1)} tangu ${swMonth(trendPts[0].monthKey)}` : `${trendPts.length} mtihani`, g: tDelta > 5 ? 'A' : tDelta < -5 ? 'F' : 'B' },
      { t: 'Somo bora', v: best ? best.subject : '-', n: best ? `${pct1(best.studentPct)} · daraja ${best.grade}` : '-', g: best ? best.grade : 'C' },
      { t: 'Somo la kusaidiwa', v: weakest ? weakest.subject : '-', n: weakest ? `${pct1(weakest.studentPct)} · daraja ${weakest.grade}` : '-', g: weakest ? weakest.grade : 'C' },
      { t: 'Mitihani iliyohesabiwa', v: String(model.base.examBreakdown.examCount), n: `${model.subjects.length} masomo`, g: 'B' },
    ];
    const cw = (W - 8) / 3; const ch = 21;
    ensure(ch * 2 + 8);
    cards.forEach((c, i) => {
      const cx = M + (i % 3) * (cw + 4); const cy = y + Math.floor(i / 3) * (ch + 4);
      const gg = GRADE[c.g];
      fill(gg.soft); stroke(gg.bg); doc.setLineWidth(0.35); doc.roundedRect(cx, cy, cw, ch, 3, 3, 'FD');
      fill(gg.fg); doc.roundedRect(cx, cy, 2.2, ch, 1.1, 1.1, 'F');
      font('bold'); doc.setFontSize(6.8); color(C.muted); doc.text(c.t.toUpperCase(), cx + 5, cy + 5.5);
      doc.setFontSize(11.5); color(gg.fg); doc.text(doc.splitTextToSize(c.v, cw - 8)[0], cx + 5, cy + 12.5);
      font(); doc.setFontSize(7.2); color(C.body); doc.text(doc.splitTextToSize(c.n, cw - 8)[0], cx + 5, cy + 17.8);
    });
    y += ch * 2 + 4 + 6;

    // ---- 1. overall written analysis ----
    sectionTitle('1. Uchambuzi wa jumla', examTitle, 30);
    overallAnalysis(model, student).forEach((para) => paragraph(para, { size: 8.9, lh: 4.35, gap: 2.2 }));
    y += 2;

    // ---- exam journey chart ----
    sectionTitle('2. Safari ya mitihani', 'Mstari wa rangi: mwanafunzi  ·  Mstari wa vitone: wastani wa darasa', 60);
    ensure(58);
    drawChart(doc, model.series, M, y, W, 54, { font, fill, stroke, color });
    y += 58;
    paragraph(journeySummary(model), { size: 8.8 });
    journeyLines(model).forEach((ln) => {
      font(); doc.setFontSize(8.2);
      const lines = doc.splitTextToSize(ln, W - 6);
      ensure(lines.length * 3.95 + 1);
      font(); doc.setFontSize(8.2);
      fill(C.brand2); doc.circle(M + 1.3, y + 2.1, 0.8, 'F');
      color(C.body); doc.text(lines, M + 4, y + 3.1);
      y += lines.length * 3.95 + 0.9;
    });
    y += 3;

    // ---- subject x exam matrix ----
    const ex0 = model.base.examBreakdown;
    const ex = { ...ex0, subjectRows: ex0.subjectRows.filter((r) => r.cells.some((c) => c.pct !== null)) };
    if (ex.subjectRows.length && ex.exams.length) {
      sectionTitle('3. Alama za kila somo kwa kila mtihani', 'Kijani A · Bluu B · Njano C · Machungwa D · Nyekundu F', 40);
      ensure(30);
      const heads = ['Somo', ...ex.exams.map((e) => `${swMonth(e.monthKey).slice(0, 3)}\n${prettyExam(e.examLabel).replace('Mtihani wa mwezi', 'Mwezi').slice(0, 14)}`), 'Wastani'];
      doc.autoTable({
        startY: y,
        head: [heads],
        body: ex.subjectRows.map((r) => [r.subject, ...r.cells.map((c) => (c.pct === null ? '-' : c.pct.toFixed(0))), `${r.averagePct.toFixed(1)}%`]),
        theme: 'grid',
        styles: { font: FONT, fontSize: ex.exams.length > 9 ? 6.4 : 7.4, halign: 'center', valign: 'middle', textColor: C.ink, lineColor: [255, 255, 255], lineWidth: 0.5, cellPadding: 1.3 },
        headStyles: { font: FONT, fontStyle: 'bold', fillColor: C.ink, textColor: 255, fontSize: ex.exams.length > 9 ? 5.8 : 6.6 },
        columnStyles: { 0: { halign: 'left', fontStyle: 'bold', fillColor: C.paper, cellWidth: 30 } },
        margin: { left: M, right: M, top: 21, bottom: 14 },
        didParseCell: (d) => {
          if (d.section !== 'body' || d.column.index === 0) return;
          const row = ex.subjectRows[d.row.index];
          const v = d.column.index <= ex.exams.length ? row.cells[d.column.index - 1]?.pct : row.averagePct;
          if (v === null || v === undefined) { d.cell.styles.textColor = C.faint; return; }
          const gg = G(v); d.cell.styles.fillColor = gg.bg; d.cell.styles.textColor = gg.fg;
          if (d.column.index > ex.exams.length) d.cell.styles.fontStyle = 'bold';
        },
        didDrawPage: () => { if (doc.getNumberOfPages() > startPages + page) { page += 1; header(); } },
      });
      y = doc.lastAutoTable.finalY + 7;
    }

    // ---- per subject analysis ----
    sectionTitle('4. Uchambuzi wa kila somo', 'Kutoka somo bora hadi linalohitaji msaada zaidi', 48);
    model.subjects.forEach((sub) => {
      const gg = GRADE[sub.grade];
      const story = subjectStory(sub, model);
      const textW = W - 62;
      const storyH = textBlockHeight(story, 8.1, textW, 3.9);
      const h = Math.max(38, 17 + storyH + 3);
      ensure(h + 3);
      fill(C.white); stroke(C.line); doc.setLineWidth(0.35); doc.roundedRect(M, y, W, h, 3, 3, 'FD');
      fill(gg.bg); doc.roundedRect(M, y, W, 10, 3, 3, 'F'); doc.rect(M, y + 6, W, 4, 'F');
      fill(gg.fg); doc.roundedRect(M, y, 2.4, h, 1.2, 1.2, 'F');
      font('bold'); doc.setFontSize(10.5); color(gg.fg); doc.text(sub.subject, M + 5, y + 6.8);
      // grade chip
      fill(gg.fg); doc.roundedRect(M + W - 44, y + 2, 41, 6, 3, 3, 'F');
      doc.setFontSize(7.6); color(C.white); doc.text(`Daraja ${sub.grade} · ${pct1(sub.studentPct)}`, M + W - 23.5, y + 6.1, { align: 'center' });
      font(); doc.setFontSize(7.4); color(C.muted);
      const teacherLine = sub.teacher ? `Mwalimu: ${sub.teacher}${sub.phone ? `  ·  ${sub.phone}` : ''}` : 'Mwalimu: (wasiliana na mwalimu wa darasa)';
      const meta = `${teacherLine}   |   Darasa: ${Number.isFinite(sub.classPct) ? pct1(sub.classPct) : '-'}${sub.position ? `   |   Nafasi: ${sub.position}/${model.cohort}` : ''}`;
      doc.text(doc.splitTextToSize(meta, textW + 4)[0], M + 5, y + 14.5);
      font(); doc.setFontSize(8.1); color(C.body);
      doc.text(doc.splitTextToSize(story, textW), M + 5, y + 19.5);
      drawSpark(doc, sub.history, M + W - 54, y + 13, 51, h - 16, gg, { font, fill, stroke, color });
      y += h + 3;
    });
    y += 2;

    // ---- attendance ----
    sectionTitle('5. Mahudhurio na matokeo', 'Kila mwezi wa kipindi', 34);
    const attMonths = Object.keys(model.att).sort((a, b) => MONTH_ORDER.indexOf(a) - MONTH_ORDER.indexOf(b));
    if (attMonths.length) {
      ensure(30);
      const bw = W / attMonths.length;
      attMonths.forEach((k, i) => {
        const a = model.att[k].pct; const gg = GRADE[a >= 95 ? 'A' : a >= 85 ? 'B' : a >= 75 ? 'C' : 'F'];
        const bx = M + i * bw + 1.5; const bh = Math.max(1.5, (a / 100) * 18);
        fill(C.paper); doc.roundedRect(bx, y, bw - 3, 18, 1.5, 1.5, 'F');
        fill(gg.fg); doc.roundedRect(bx, y + 18 - bh, bw - 3, bh, 1.5, 1.5, 'F');
        font('bold'); doc.setFontSize(6.6); color(a >= 30 ? C.white : C.ink); doc.text(`${Math.round(a)}%`, bx + (bw - 3) / 2, y + 16.3, { align: 'center' });
        font(); doc.setFontSize(6.6); color(C.muted); doc.text(swMonth(k).slice(0, 3), bx + (bw - 3) / 2, y + 22, { align: 'center' });
      });
      y += 26;
    }
    paragraph(attendanceAnalysis(model, student), { size: 8.6 });
    y += 2;

    // ---- fees ----
    sectionTitle('6. Ada: malipo na muda wake', model.fees.required > 0 ? `Ada ya mwaka ${money(model.fees.required)}` : '');
    paragraph(feeAnalysis(model), { size: 8.6 });
    if (model.fees.rows.length) {
      ensure(22);
      const toneColor = { ok: GRADE.A, late: GRADE.C, over: GRADE.F, wait: { fg: C.muted, soft: C.paper } };
      doc.autoTable({
        startY: y,
        head: [['Awamu', 'Kiasi', 'Tarehe ya mwisho', 'Ilikamilika', 'Hali']],
        body: model.fees.rows.map((r) => [r.label, money(r.amount), fmtDate(r.due), r.coveredAt ? fmtDate(r.coveredAt) : '-', r.status]),
        theme: 'plain',
        styles: { font: FONT, fontSize: 7.6, textColor: C.body, cellPadding: { top: 1.6, bottom: 1.6, left: 2, right: 2 } },
        headStyles: { font: FONT, fontStyle: 'bold', fillColor: C.brand, textColor: 255, fontSize: 7.6 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        columnStyles: { 1: { halign: 'right' }, 4: { fontStyle: 'bold' } },
        margin: { left: M, right: M, top: 21, bottom: 14 },
        didParseCell: (d) => { if (d.section === 'body' && d.column.index === 4) { const t = toneColor[model.fees.rows[d.row.index].tone]; d.cell.styles.textColor = t.fg; d.cell.styles.fillColor = t.soft; } },
        didDrawPage: () => { if (doc.getNumberOfPages() > startPages + page) { page += 1; header(); } },
      });
      y = doc.lastAutoTable.finalY + 6;
    }

    // ---- 7. conclusion ----
    sectionTitle('7. Hitimisho', 'Tunakoelekea', 34);
    {
      const text = conclusion(model);
      const h = textBlockHeight(text, 8.9, W - 10, 4.35) + 8;
      ensure(h + 2);
      fill(GRADE[model.grade].soft); stroke(GRADE[model.grade].bg); doc.setLineWidth(0.4); doc.roundedRect(M, y, W, h, 3, 3, 'FD');
      fill(GRADE[model.grade].fg); doc.roundedRect(M, y, 2.4, h, 1.2, 1.2, 'F');
      font(); doc.setFontSize(8.9); color(C.body); doc.text(doc.splitTextToSize(text, W - 10), M + 6, y + 6);
      y += h + 6;
    }

    // ---- action plan ----
    sectionTitle('8. Hatua tunazopendekeza', 'Ushirikiano wa nyumbani na shuleni', 60);
    const plan = actionPlan(model, student);
    const pw = (W - 8) / 3;
    const ph = Math.max(...plan.map((p) => p.items.reduce((s, it) => s + textBlockHeight(`• ${it}`, 7.8, pw - 7, 3.7) + 1.2, 0))) + 11;
    ensure(ph + 2);
    plan.forEach((p, i) => {
      const px = M + i * (pw + 4);
      fill(C.paper); stroke(C.line); doc.roundedRect(px, y, pw, ph, 3, 3, 'FD');
      fill(p.color); doc.roundedRect(px, y, pw, 7, 3, 3, 'F'); doc.rect(px, y + 4, pw, 3, 'F');
      font('bold'); doc.setFontSize(8.4); color(C.white); doc.text(p.title, px + 3.5, y + 5);
      let iy = y + 11;
      p.items.forEach((it) => {
        font(); doc.setFontSize(7.8); color(C.body);
        const lines = doc.splitTextToSize(`• ${it}`, pw - 7);
        doc.text(lines, px + 3.5, iy); iy += lines.length * 3.7 + 1.2;
      });
    });
    y += ph + 6;

    // ---- contacts (always shown; urgent wording when results are not pleasing) ----
    const needHelp = model.avg < 60.5 || model.subjects.some((s) => s.studentPct < 50);
    const urgent = model.avg < 40.5 || model.subjects.filter((s) => s.studentPct < 40.5).length >= 3;
    const callList = model.subjects.filter((s) => s.studentPct < 50 || (s.history.length >= 2 && s.history[s.history.length - 1].pct - s.history[0].pct < -8));
    const lines = [];
    if (needHelp) {
      callList.forEach((s) => lines.push([`${s.subject} (${pct1(s.studentPct)})`, s.teacher ? `${s.teacher}${s.phone ? ` · ${s.phone}` : ''}` : 'Mwalimu wa darasa atakuunganisha']));
    }
    if (model.classTeacher) lines.push(['Mwalimu wa darasa', `${model.classTeacher.name}${model.classTeacher.phone ? ` · ${model.classTeacher.phone}` : ''}`]);
    if (model.director && needHelp) lines.push([urgent ? 'Mkurugenzi (piga sasa)' : 'Mkurugenzi', `${model.director.name} · ${model.director.phone}`]);
    if (lines.length) {
      const tone = urgent ? GRADE.F : needHelp ? GRADE.C : GRADE.A;
      const intro = urgent
        ? `Matokeo ya ${model.first} yanahitaji hatua za haraka. Tafadhali piga simu kwa walimu wa masomo yafuatayo wiki hii; ukihitaji msaada zaidi, mpigie Mkurugenzi moja kwa moja. Tuko tayari kukusaidia.`
        : needHelp
          ? `Matokeo ya ${model.first} bado hayaridhishi katika masomo yafuatayo. Mpigie mwalimu wa somo husika ili mpange pamoja namna ya kumsaidia; ukihitaji msaada zaidi, mpigie Mkurugenzi moja kwa moja.`
          : `Kwa swali lolote kuhusu maendeleo ya ${model.first}, wasiliana nasi:`;
      const introH = textBlockHeight(intro, 8.4, W - 10, 4);
      const boxH = 10 + introH + lines.length * 5.2 + 3;
      ensure(boxH + 2 + 22); // contact box and signatures stay together (no lone signature page)
      fill(tone.soft); stroke(tone.fg); doc.setLineWidth(0.5); doc.roundedRect(M, y, W, boxH, 3, 3, 'FD');
      font('bold'); doc.setFontSize(10); color(tone.fg); doc.text(needHelp ? '9. Tupigie simu: tumsaidie pamoja' : '9. Mawasiliano', M + 5, y + 6.5);
      font(); doc.setFontSize(8.4); color(C.body); doc.text(doc.splitTextToSize(intro, W - 10), M + 5, y + 11.5);
      let ly = y + 11.5 + introH + 1.5;
      lines.forEach(([a, b]) => {
        font('bold'); doc.setFontSize(8.4); color(C.ink); doc.text(a, M + 5, ly);
        font(); color(tone.fg); doc.text(b, M + 70, ly);
        ly += 5.2;
      });
      y += boxH + 6;
    }

    // ---- signatures ----
    ensure(20);
    stroke(C.faint); doc.setLineWidth(0.3);
    doc.line(M + 2, y + 9, M + 78, y + 9); doc.line(M + W - 78, y + 9, M + W - 2, y + 9);
    font(); doc.setFontSize(7.6); color(C.muted);
    doc.text(model.classTeacher ? `${model.classTeacher.name} (Mwalimu wa darasa)` : 'Sahihi ya mwalimu wa darasa', M + 2, y + 13.5);
    doc.text('Sahihi ya mkuu wa shule', M + W - 2, y + 13.5, { align: 'right' });
    doc.setFontSize(6.8); color(C.faint);
    doc.text(`Imetolewa ${fmtDate(Date.now())}. Wastani wa mwaka unahesabiwa kwa mitihani iliyoidhinishwa na shule kwa darasa hili.`, M + W / 2, y + 19, { align: 'center' });
    y += 22;
  }

  function drawChart(doc, series, x, y, w, h, t) {
    const pts = (series || []).filter((p) => Number.isFinite(p.pct));
    t.fill([250, 251, 253]); t.stroke(C.line); doc.setLineWidth(0.3); doc.roundedRect(x, y, w, h, 3, 3, 'FD');
    if (!pts.length) { t.font(); doc.setFontSize(8); t.color(C.muted); doc.text('Hakuna mitihani ya kuonesha.', x + 5, y + h / 2); return; }
    const L = x + 11; const R = x + w - 6; const T = y + 7; const B = y + h - 12;
    const yy = (v) => B - (Math.max(0, Math.min(100, v)) / 100) * (B - T);
    // grade bands
    [[80.5, 100, GRADE.A.soft], [60.5, 80.5, GRADE.B.soft], [40.5, 60.5, GRADE.C.soft]].forEach(([a, b, c]) => { t.fill(c); doc.rect(L, yy(b), R - L, yy(a) - yy(b), 'F'); });
    [0, 25, 50, 75, 100].forEach((v) => {
      t.stroke([226, 232, 240]); doc.setLineWidth(0.2); doc.line(L, yy(v), R, yy(v));
      t.font(); doc.setFontSize(6.2); t.color(C.faint); doc.text(`${v}`, L - 2, yy(v) + 1.2, { align: 'right' });
    });
    const step = pts.length > 1 ? (R - L - 8) / (pts.length - 1) : 0;
    const px = (i) => (pts.length > 1 ? L + 4 + i * step : (L + R) / 2);
    // class line (dashed)
    const cls = pts.map((p, i) => (Number.isFinite(p.classPct) ? [px(i), yy(p.classPct)] : null));
    t.stroke(C.faint); doc.setLineWidth(0.5);
    if (doc.setLineDashPattern) doc.setLineDashPattern([1.2, 1.2], 0);
    for (let i = 1; i < cls.length; i++) if (cls[i] && cls[i - 1]) doc.line(cls[i - 1][0], cls[i - 1][1], cls[i][0], cls[i][1]);
    if (doc.setLineDashPattern) doc.setLineDashPattern([], 0);
    // student line
    t.stroke(C.indigo); doc.setLineWidth(0.9);
    for (let i = 1; i < pts.length; i++) doc.line(px(i - 1), yy(pts[i - 1].pct), px(i), yy(pts[i].pct));
    const dense = pts.length > 10;
    pts.forEach((p, i) => {
      const gg = G(p.pct);
      t.fill(C.white); doc.circle(px(i), yy(p.pct), 1.9, 'F');
      t.fill(gg.fg); doc.circle(px(i), yy(p.pct), 1.35, 'F');
      if (!dense || i === 0 || i === pts.length - 1) { t.font('bold'); doc.setFontSize(6.6); t.color(gg.fg); doc.text(p.pct.toFixed(1), px(i), yy(p.pct) - 3, { align: 'center' }); }
      t.font('bold'); doc.setFontSize(dense ? 5.4 : 6.4); t.color(C.ink); doc.text(swMonth(p.monthKey).slice(0, 3), px(i), B + 4.2, { align: 'center' });
      t.font(); doc.setFontSize(dense ? 4.8 : 5.6); t.color(C.muted);
      doc.text(prettyExam(p.examLabel).replace('Mtihani wa mwezi', 'Mwezi').slice(0, dense ? 9 : 15), px(i), B + 7.6, { align: 'center' });
    });
  }

  function drawSpark(doc, history, x, y, w, h, gg, t) {
    const pts = (history || []).filter((p) => Number.isFinite(p.pct));
    t.fill(gg.soft); doc.roundedRect(x, y, w, h, 2, 2, 'F');
    if (!pts.length) return;
    const L = x + 3; const R = x + w - 3; const T = y + 5; const B = y + h - 6;
    const yy = (v) => B - (Math.max(0, Math.min(100, v)) / 100) * (B - T);
    const step = pts.length > 1 ? (R - L) / (pts.length - 1) : 0;
    const px = (i) => (pts.length > 1 ? L + i * step : (L + R) / 2);
    t.stroke([203, 213, 225]); doc.setLineWidth(0.2); doc.line(L, yy(50), R, yy(50));
    const cl = pts.map((p, i) => (Number.isFinite(p.classPct) ? [px(i), yy(p.classPct)] : null));
    t.stroke(C.faint); doc.setLineWidth(0.4);
    if (doc.setLineDashPattern) doc.setLineDashPattern([0.9, 0.9], 0);
    for (let i = 1; i < cl.length; i++) if (cl[i] && cl[i - 1]) doc.line(cl[i - 1][0], cl[i - 1][1], cl[i][0], cl[i][1]);
    if (doc.setLineDashPattern) doc.setLineDashPattern([], 0);
    t.stroke(gg.fg); doc.setLineWidth(0.8);
    for (let i = 1; i < pts.length; i++) doc.line(px(i - 1), yy(pts[i - 1].pct), px(i), yy(pts[i].pct));
    pts.forEach((p, i) => {
      t.fill(gg.fg); doc.circle(px(i), yy(p.pct), 0.9, 'F');
      if (pts.length <= 8) { t.font(); doc.setFontSize(5.4); t.color(C.muted); doc.text(swMonth(p.monthKey).slice(0, 3), px(i), B + 4, { align: 'center' }); }
    });
    t.font('bold'); doc.setFontSize(6); t.color(gg.fg); doc.text(`${pts[pts.length - 1].pct.toFixed(0)}%`, R, T - 1.2, { align: 'right' });
  }

  global.drawParentReportPages = drawParentReportPages;
  global.SomapParentReport = { buildModel, headline, journeyLines, journeySummary, attendanceAnalysis, feeAnalysis, subjectStory, actionPlan, ensureFont };
}(window));
