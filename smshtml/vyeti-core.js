/*
 * SoMAp Vyeti — browser core shared by smshtml/vyeti.html and the Matokeo hook.
 *
 *  - Student awards: the report card's own figures and positions, read through the
 *    report bridge (smshtml/report-bridge.js awards()) in a hidden frame of
 *    Toacademichtml/generatereportform.html. Ranking rules: shared/exam_awards_engine.js.
 *  - Staff awards: shared/staff_awards_engine.js (Best Teacher on THIS exam's results,
 *    Best Worker 40/30/15/15 from 1 January to the send date), depth from settings.
 *  - Graduands: Tostaffhtml/gradcertificates.html's own code (GraduationSuite) in a hidden frame.
 *  - Certificates: js/award_cert_designs.js / js/staff_cert_designs.js, one PDF per owner
 *    (one page per certificate), stored by the SMS Worker in its certificate database.
 * Reads Firebase only; never writes it.
 */
(function () {
  'use strict';
  const E = window.SomapExamAwards;
  const S = window.SomapStaffAwards;
  const core = window.SomapSmsCore;
  const snap = window.SomapReportSnapshot;

  const W = 1123; const H = 794;
  const RENDER = { scale: 1.6, quality: 0.85, maxBytes: 1700000 };
  const INACTIVE_WORKER = new Set(['inactive', 'exited', 'terminated', 'resigned', 'deleted', 'archived', 'left']);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = (s) => String(s || '').trim().toLowerCase();
  const fileSafe = (s) => String(s || '').replace(/[^\w\s-]+/g, ' ').trim().replace(/\s+/g, '_').slice(0, 60) || 'cheti';

  // ------------------------------------------------------------------ hidden pages
  function hiddenFrame(src) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '1280px', height: '900px', opacity: '0', pointerEvents: 'none', border: '0' });
    frame.src = src;
    document.body.appendChild(frame);
    return frame;
  }

  /** The report form in a hidden frame + the read-only bridge (same as Matokeo). */
  function loadReportEngine(base) {
    const root = base || '../';
    return new Promise((resolve, reject) => {
      let done = false;
      const frame = hiddenFrame(root + 'Toacademichtml/generatereportform.html');
      const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
      const timer = setTimeout(() => finish(reject, new Error('Report Form haikupakia ndani ya dakika 1.')), 60000);
      frame.onload = () => {
        if (done) return;
        try {
          const win = frame.contentWindow;
          const doc = frame.contentDocument;
          if (!doc || !/generatereportform\.html$/.test(win.location.pathname)) throw new Error('Report Form ilielekeza ukurasa mwingine (huenda login).');
          const sc = doc.createElement('script');
          sc.src = new URL(root + 'smshtml/report-bridge.js', window.location.href).href;
          sc.onload = () => win.SomapReportBridge.ready().then(() => {
            if (typeof win.SomapReportBridge.awards !== 'function') throw new Error('report-bridge.js ya zamani (hakuna awards).');
            finish(resolve, win.SomapReportBridge);
          }).catch((e) => finish(reject, e));
          sc.onerror = () => finish(reject, new Error('report-bridge.js haikupakia.'));
          doc.body.appendChild(sc);
        } catch (err) { finish(reject, err); }
      };
    });
  }

  /** Graduation certificates page (its own roster + certificate code) in a hidden frame. */
  function loadGraduationPage(base, onWait) {
    const root = base || '../';
    return new Promise((resolve, reject) => {
      const frame = hiddenFrame(root + 'Tostaffhtml/gradcertificates.html');
      const started = Date.now();
      let settledAt = 0;
      const poll = () => {
        let suite = null;
        try { suite = frame.contentWindow && frame.contentWindow.GraduationSuite; } catch (_) { /* not yet */ }
        if (suite && typeof suite.certificateStatus === 'function') {
          const st = suite.certificateStatus();
          if (onWait) onWait(st, Date.now() - started);
          // Ready when the page's full roster sync finished (its big reads would otherwise queue in
          // front of every certificate), or — on a very slow sync — the saved list after 4 minutes.
          const done = (st.synced && st.students > 0) || (st.rosterLoaded && st.students > 0 && Date.now() - started > 240000);
          if (done) return resolve({ suite, frame, status: st, warm: warmStudentCache(frame) });
          if (st.rosterLoaded && st.students > 0 && !settledAt) settledAt = Date.now();
        }
        if (Date.now() - started > 420000) return reject(new Error('Ukurasa wa vyeti vya mahafali haukupakia ndani ya dakika 7.'));
        setTimeout(poll, 800);
      };
      frame.onload = () => setTimeout(poll, 500);
    });
  }

  /**
   * Graduation looks up each graduand's photo with an (unindexed) students query. A read-only
   * listener on the student lists inside that page keeps them in its local cache, so those
   * lookups answer at once instead of downloading the list again for every graduand.
   */
  function warmStudentCache(frame) {
    try {
      const w = frame.contentWindow;
      const fdb = w.firebase.database();
      const sid = w.SOMAP && w.SOMAP.getSchoolId ? w.SOMAP.getSchoolId() : '';
      const paths = [sid ? `schools/${sid}/students` : ''];
      if (!sid || sid === 'socrates-school') paths.push('students');
      return Promise.all(paths.filter(Boolean).map((p) => new Promise((resolve) => {
        const t = setTimeout(resolve, 90000);
        fdb.ref(p).on('value', () => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); resolve(); });
      })));
    } catch (_) { return Promise.resolve(); }
  }

  // ------------------------------------------------------------------ exams
  const examTitles = (exam) => ({ sw: snap.examTitle(exam), en: snap.examTitleEn(exam) });
  const batchRef = (exam) => [String(exam.year), String(exam.key), exam.key === 'monthly' ? String(exam.month || '') : ''].join('|');
  const gradBatchRef = (year) => `grad|${year}`;
  const examKeyOf = (label) => ({ Monthly: 'monthly', 'Midterm 1': 'midterm1', 'Midterm 2': 'midterm2', 'End Term': 'endterm', Annual: 'annual' }[label] || String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'));

  /**
   * Every class's report-card figures for `exam`, plus the comparison exam for most improved.
   * compare: 'auto' (exam just before), 'none', or { key, label, month }.
   */
  async function computeStudentAwards({ engine, exam, classes, compare, settings, onProgress }) {
    const perClass = [];
    const errors = [];
    const step = (t) => { if (onProgress) onProgress(t); };
    for (let i = 0; i < classes.length; i++) {
      step({ phase: 'exam', i, n: classes.length, className: classes[i] });
      try {
        const out = await engine.awards({ year: exam.year, className: classes[i], examLabel: exam.label, month: exam.month || '' });
        perClass.push({ className: out.className, subjects: out.subjects, cohortSize: out.cohortSize, students: out.students.map((s) => ({ ...s, key: s.adm })) });
      } catch (err) { errors.push(`${classes[i]}: ${err.message || err}`); }
    }
    const prevByClass = {};
    const prevClasses = [];
    if (compare && compare !== 'none') {
      for (let i = 0; i < perClass.length; i++) {
        const cls = perClass[i];
        if (!cls.students.some((s) => s.hasResults)) continue;
        let prev = null;
        if (compare === 'auto') {
          let months = [];
          if (exam.key === 'monthly') { try { months = (await engine.availability({ year: exam.year, className: cls.className })).months; } catch (_) { months = []; } }
          prev = E.previousExam(exam, months);
        } else prev = { ...compare, year: exam.year };
        if (!prev) continue;
        step({ phase: 'previous', i, n: perClass.length, className: cls.className, previous: prev });
        try {
          const out = await engine.awards({ year: exam.year, className: cls.className, examLabel: prev.label, month: prev.month || '' });
          prevClasses.push({ className: out.className, subjects: out.subjects, students: out.students.map((s) => ({ ...s, key: s.adm })) });
          prevByClass[cls.className] = { ...prev, titleEn: snap.examTitleEn(prev), titleSw: snap.examTitle(prev) };
        } catch (err) { errors.push(`${cls.className} (${prev.label}): ${err.message || err}`); }
      }
    }
    const result = E.computeExamAwards({ classes: perClass, previous: { classes: prevClasses }, settings, exam });
    result.awards.forEach((a) => { if (a.type === 'improved') a.previousExam = prevByClass[a.className] || null; });
    return { ...result, perClass, prevByClass, errors };
  }

  // ------------------------------------------------------------------ staff
  const Sub = () => window.SomapSubjects || {};
  const canonSubject = (s) => (Sub().canonSubject ? Sub().canonSubject(s) : s);
  function canonClass(name) {
    const noStream = String(name || '').trim().replace(/\s*\(([^)]+)\)\s*$/, '').trim();
    return String((Sub().canonClass ? Sub().canonClass(noStream) : noStream) || noStream || '').trim();
  }
  const classKey = (c) => L(canonClass(c)).replace(/[^a-z0-9]/g, '');

  function workerName(w) {
    const p = w.profile || {};
    return String(p.fullNameUpper || p.fullName || [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ') || w.name || '').replace(/\s+/g, ' ').trim();
  }
  /** Same staff list and exit-date rule as Mawasiliano's "Wafanyakazi" (smshtml/sms.js). */
  async function loadStaff(read, P, year) {
    let raw = (await read(P(`years/${year}/workers`))) || {};
    if (!Object.keys(raw).length) raw = (await read(P('workers'))) || {};
    const list = [];
    Object.entries(raw).forEach(([id, w]) => {
      w = w || {};
      const pr = w.profile || {}; const e = w.employment || {};
      if (pr.active === false || w.active === false || e.active === false) return;
      if (pr.exitDate) { const t = Date.parse(pr.exitDate); if (!Number.isFinite(t) || t <= Date.now()) return; }
      if (INACTIVE_WORKER.has(L(pr.status || e.status))) return;
      const docs = w.docs || {};
      const name = workerName(w);
      if (!name) return;
      list.push({ key: id, name, role: String(pr.role || w.role || '').trim(), phone: String(pr.phone || pr.phoneNumber || w.phone || '').trim(), photoUrl: docs.passportPhotoUrl || docs.idPhotoUrl || pr.photoUrl || '' });
    });
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Best Teacher on this exam's results + Best Worker from 1 January to `untilYmd`.
   * perClass: computeStudentAwards().perClass. Returns { awards, gaps, info }.
   */
  async function computeStaffAwards({ read, P, isSocrates, year, perClass, settings, untilYmd, onProgress }) {
    const st = E.settingsWith(settings);
    const staff = await loadStaff(read, P, year);
    const byKey = new Map(staff.map((w) => [w.key, w]));
    const awards = []; const gaps = [];
    // ----- teachers: class-subject averages of THIS exam (report-card subject %)
    if (st.categories.teachers) {
      const configs = (await read(P(`years/${year}/teachers_config`))) || {};
      const teachers = [];
      Object.entries(configs).forEach(([wid, cfg]) => {
        const w = byKey.get(wid);
        if (!w) return;
        const mappings = Array.isArray(cfg && cfg.classSubjectMappings) ? cfg.classSubjectMappings : Object.values((cfg && cfg.classSubjectMappings) || {});
        const claims = [];
        mappings.forEach((m) => {
          const cls = canonClass(m && (m.class || m.className));
          if (!cls) return;
          (m.subjects || []).forEach((sub) => claims.push({ className: cls, stream: '', subject: canonSubject(sub) }));
          (m.streams || []).filter((x) => x && x.name).forEach((x) => (x.subjects || []).forEach((sub) => claims.push({ className: cls, stream: String(x.name).trim(), subject: canonSubject(sub), studentKeys: (x.studentIds || []).map(String) })));
        });
        teachers.push({ key: wid, name: w.name, photoUrl: w.photoUrl, role: w.role, claims });
      });
      // This exam's results, keyed by the teachers' own class names (matched loosely: "Pre Unit Class" = "Pre-Unit").
      const byClassKey = new Map((perClass || []).map((c) => [classKey(c.className), c]));
      const classResults = {};
      new Set(teachers.flatMap((t) => t.claims.map((c) => c.className))).forEach((name) => {
        const cls = byClassKey.get(classKey(name));
        if (!cls) return;
        const map = {};
        cls.students.forEach((s) => {
          if (!s.hasResults) return;
          const subjects = {};
          Object.entries(s.subjects || {}).forEach(([sub, r]) => { subjects[canonSubject(sub)] = { attempted: Boolean(r && r.attempted), pct: r && r.pct !== null ? Number(r.pct) : 0 }; });
          [s.adm, s.admissionNo].filter(Boolean).forEach((k) => { map[String(k)] = { subjects }; });
        });
        classResults[name] = map;
      });
      const tr = S.computeTeacherAwards(teachers, classResults);
      tr.gaps.forEach((g) => gaps.push(g));
      ['primary', 'prePrimary'].forEach((g) => {
        S.denseTop(tr.ranked[g] || [], (r) => r.score, st.staffTop).forEach((t) => {
          const w = byKey.get(t.key) || {};
          awards.push({ id: `teacher|${g}|${t.key}`, type: 'teacher', kind: 'teacher', ownerRef: `STAFF:${t.key}`, key: t.key, name: t.name, photoUrl: t.photoUrl, role: t.role, phone: w.phone || '',
            group: g, groupLabel: g === 'primary' ? 'Primary teachers (Class 1 – 7)' : 'Pre-Primary teachers (Baby, Middle & Pre-Unit)', groupShort: g === 'primary' ? 'Primary' : 'Pre-Primary',
            position: t.position, score: S.round(t.score), subjects: t.subjects || [], year: Number(year) });
        });
      });
    }
    // ----- workers: the Staff Awards service score, 1 January -> send date
    if (st.categories.workers) {
      const inputs = [];
      for (let i = 0; i < staff.length; i++) {
        const w = staff[i];
        if (onProgress && i % 5 === 0) onProgress({ phase: 'workers', i, n: staff.length });
        const [scoped, legacy, lp] = await Promise.all([
          read(P(`years/${year}/workerAttendance/${w.key}`)),
          isSocrates ? read(`attendance/${w.key}`) : Promise.resolve(null),
          read(P(`years/${year}/lessonPlanFinalizationLetters/${w.key}`)),
        ]);
        const days = {};
        [legacy, scoped].forEach((src) => Object.entries(src || {}).forEach(([month, byDay]) => {
          if (!/^\d{6}$/.test(month) || month.slice(0, 4) !== String(year)) return;
          Object.entries(byDay || {}).forEach(([day, rec]) => { if (/^\d{8}$/.test(day)) days[day] = { ...(days[day] || {}), ...(rec || {}) }; });
        }));
        const extraLetters = Object.values(lp || {}).reduce((n, perDay) => n + (perDay && typeof perDay === 'object' ? Object.keys(perDay).length : 0), 0);
        inputs.push({ key: w.key, name: w.name, role: w.role, photoUrl: w.photoUrl, days, extraLetters });
      }
      const wr = S.computeWorkerAwards(inputs, { from: `${year}0101`, until: untilYmd });
      wr.gaps.forEach((g) => gaps.push(g));
      const untilLabel = new Date(`${untilYmd.slice(0, 4)}-${untilYmd.slice(4, 6)}-${untilYmd.slice(6, 8)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
      S.denseTop(wr.ranked, (r) => r.score, st.staffTop).forEach((w) => {
        const p = byKey.get(w.key) || {};
        awards.push({ id: `worker|${w.key}`, type: 'worker', kind: 'worker', ownerRef: `STAFF:${w.key}`, key: w.key, name: w.name, photoUrl: w.photoUrl, role: w.role, phone: p.phone || '',
          position: w.position, score: S.round(w.score), signIns: w.signIns, workDays: w.workDays, punctuality: S.round(w.punctuality), signOuts: w.signOuts, letters: w.letters,
          avgArrivalLabel: S.clock(w.avgArrival), untilLabel, year: Number(year) });
      });
    }
    return { awards, gaps, staffCount: staff.length };
  }

  // ------------------------------------------------------------------ certificates (PDF)
  function sandbox() {
    let host = document.getElementById('vyetiSandbox');
    if (!host) {
      host = document.createElement('div');
      host.id = 'vyetiSandbox';
      // Same text context as the graduation / Top Students / Staff Awards pages the designs were made in.
      host.style.cssText = 'position:fixed;left:-10000px;top:0;pointer-events:none;line-height:normal;font-size:16px;font-family:Inter, system-ui, -apple-system, "Segoe UI", sans-serif;letter-spacing:normal;';
      document.body.appendChild(host);
    }
    return host;
  }

  /** The design data for one award (what the designs print). */
  function designData(a, ctx) {
    const base = { school: ctx.school, issuedDate: ctx.issuedDate || new Date(), footer: ctx.footer || '', year: Number(ctx.exam.year), examTitleEn: ctx.titles.en, examTitleSw: ctx.titles.sw };
    if (a.type === 'teacher' || a.type === 'worker') return { ...a, ...base, kind: a.type };
    return {
      ...a, ...base, examCert: true,
      groupLabel: a.scope === 'school' && a.group !== 'all' ? E.GROUP_LABELS[a.group] : '',
      previousTitleEn: a.previousExam ? a.previousExam.titleEn : '',
    };
  }
  async function renderNode(a, ctx) {
    const host = sandbox();
    const data = designData(a, ctx);
    const { node } = (a.type === 'teacher' || a.type === 'worker') ? await window.StaffCertDesigns.render(host, data) : await window.AwardCertDesigns.render(host, data);
    return node;
  }
  async function nodeToJpeg(node, scale, quality) {
    const canvas = await window.html2canvas(node, { scale, useCORS: true, backgroundColor: '#ffffff', logging: false, width: W, height: H, windowWidth: W, windowHeight: H });
    const url = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 0; canvas.height = 0;
    return url;
  }
  function pdfFromJpegs(jpegs) {
    const pdf = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true });
    jpegs.forEach((url, i) => {
      if (i) pdf.addPage('a4', 'landscape');
      pdf.addImage(url, 'JPEG', 0, 0, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight(), undefined, 'FAST');
    });
    return new Uint8Array(pdf.output('arraybuffer'));
  }

  /** One owner's certificates as ONE PDF (one landscape page each), kept under the upload limit. */
  async function renderOwnerPdf(owner, ctx) {
    if (!window.html2canvas || !(window.jspdf && window.jspdf.jsPDF)) throw new Error('Maktaba za PDF bado zinapakia. Jaribu tena.');
    await window.GradCertDesigns.ensureFonts();
    const nodes = [];
    for (const a of owner.awards) nodes.push(await renderNode(a, ctx).then((n) => n.cloneNode(true)));
    const host = sandbox();
    const tries = [[RENDER.scale, RENDER.quality], [1.35, 0.8], [1.15, 0.72], [1, 0.65]];
    let bytes = null; let used = null;
    for (const [scale, quality] of tries) {
      const jpegs = [];
      for (const n of nodes) {
        host.innerHTML = '';
        host.appendChild(n);
        jpegs.push(await nodeToJpeg(n, scale, quality));
        await sleep(0);
      }
      bytes = pdfFromJpegs(jpegs);
      used = { scale, quality };
      if (bytes.length <= RENDER.maxBytes) break;
    }
    host.innerHTML = '';
    if (bytes.length > RENDER.maxBytes) throw new Error(`${owner.name}: vyeti ${owner.awards.length} ni vikubwa mno kwa kiungo kimoja.`);
    const what = owner.kind === 'staff' ? 'staff' : ctx.exam.key;
    return { bytes, pages: nodes.length, render: used, filename: `cheti_${fileSafe(owner.name)}_${fileSafe(what)}_${ctx.exam.year}.pdf` };
  }

  /**
   * A graduand's certificate: graduation's OWN data (GraduationSuite.certificateData), design
   * (GradCertDesigns.render), rasteriser (GradCertDesigns.toCanvas) and PDF settings (landscape A4,
   * JPEG 0.93 — as graduation.js generateCertificate). Drawn here because html2canvas copies the
   * whole document it runs in, and the graduation page's document is very large.
   */
  async function renderGraduandPdf(suite, adm) {
    const data = await suite.certificateData(adm);
    const G = window.GradCertDesigns;
    await G.ensureFonts();
    const host = sandbox();
    const { node } = await G.render(host, { ...data, issuedDate: new Date(data.issuedDate || Date.now()) });
    const canvas = await G.toCanvas(node);
    host.innerHTML = '';
    const pdf = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.93), 'JPEG', 0, 0, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight(), undefined, 'FAST');
    canvas.width = 0; canvas.height = 0;
    return new Uint8Array(pdf.output('arraybuffer'));
  }

  /** A preview image (PNG data URL) of one award, for the page's preview. */
  async function previewImage(a, ctx) {
    const node = await renderNode(a, ctx);
    const url = await nodeToJpeg(node, 0.75, 0.9);
    sandbox().innerHTML = '';
    return url;
  }

  // ------------------------------------------------------------------ SMS
  /**
   * One message per phone (groupByPhone), at most 2 SMS parts.
   * entries: [{ phone, person: { kind, name, link, awards?, values? }, ref }]
   */
  // SwalaSMS bulk sends refuse the WHOLE batch (HTTP 422) if one personalised text is over 255 characters.
  const MAX_SMS_CHARS = 255;
  function buildMessages({ entries, school, examTitle, templates }) {
    const { groups, unreachable } = core.groupByPhone(entries);
    const messages = groups.map((g) => {
      const people = [];
      const seen = new Set();
      g.rows.forEach((r) => { if (!seen.has(r.ref)) { seen.add(r.ref); people.push(r.person); } });
      const sms = E.familySms({ school, examTitle, people, templates, maxParts: 2, maxChars: MAX_SMS_CHARS, countParts: (t) => core.countSmsParts(t).parts, clean: core.cleanText });
      return { phone: '+' + g.msisdn, msisdn: g.msisdn, local: g.local, text: sms.text, parts: sms.parts, fits: sms.fits, ref: Array.from(seen).join(',').slice(0, 120), people };
    });
    return { messages, unreachable };
  }
  const SAMPLE_LINK = snap.reportUrl('XXXXXXXXXXXXXX');

  /** Saved Violezo texts (purpose 'certificates') over the defaults. */
  function templatesFrom(list) {
    const out = { ...E.DEFAULT_TEMPLATES };
    Object.entries(E.TEMPLATE_NAMES).forEach(([k, name]) => {
      const t = (list || []).find((x) => x.purpose === 'certificates' && x.name === name);
      if (t && t.body) out[k] = t.body;
    });
    return out;
  }

  window.SomapVyeti = {
    RENDER, loadReportEngine, loadGraduationPage, renderGraduandPdf, examTitles, batchRef, gradBatchRef, examKeyOf,
    computeStudentAwards, computeStaffAwards, loadStaff, renderOwnerPdf, previewImage, designData, buildMessages, templatesFrom, SAMPLE_LINK, fileSafe, canonClass,
  };
}());
