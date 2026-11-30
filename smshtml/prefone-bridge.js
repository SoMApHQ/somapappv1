/*
 * SoMAp — Preform One results bridge.
 *
 * Injected by smshtml/prefone.js into a hidden, same-origin frame of
 * preformonehtml/prefonereportform.html. It never draws or calculates anything itself:
 * figures come from the page's own composeStudentRecord/assignPositions/reportFigures, and
 * the PDF is the page's own buildReportPdf() — the very file "Download PDF" saves.
 * It only reads; it never writes to the database.
 */
(function () {
  'use strict';
  /* global state, loadTeachers, preloadLogo, recomputeStudents, buildReportPdf, reportFigures, db */

  function missingGlobals() {
    const missing = [];
    if (typeof state !== 'object' || !state) missing.push('state');
    if (typeof loadTeachers !== 'function') missing.push('loadTeachers');
    if (typeof preloadLogo !== 'function') missing.push('preloadLogo');
    if (typeof recomputeStudents !== 'function') missing.push('recomputeStudents');
    if (typeof buildReportPdf !== 'function') missing.push('buildReportPdf');
    if (typeof reportFigures !== 'function') missing.push('reportFigures');
    if (typeof db !== 'object' || !db) missing.push('db');
    return missing;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

  // The page starts its own first load on DOMContentLoaded; wait for it so it can never
  // overwrite the year/exam we ask for afterwards.
  async function ready() {
    window.__prefoneBridge = true;
    const missing = missingGlobals();
    if (missing.length) throw new Error('Ukurasa wa Report Form umebadilika (haupo: ' + missing.join(', ') + ').');
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const bc = document.getElementById('bulkCount');
      if (bc && bc.textContent !== '...' && (state.students.length || Object.keys(state.rawStudents || {}).length || Date.now() - t0 > 6000)) break;
      await sleep(150);
    }
    await sleep(200);
    return true;
  }

  const fullName = (s) => `${s.firstName || ''} ${s.middleName || ''} ${s.lastName || ''}`.replace(/\s+/g, ' ').trim() || s.adm;

  /** Set year + exam + month exactly like the page's own selects, load and return every learner. */
  function compute({ year, examType, month }) {
    return serial(async () => {
      state.currentYear = Number(year);
      state.examType = examType;
      state.month = month;
      if (!state.logoDataUrl) await preloadLogo();
      await loadTeachers();
      const snap = await db.ref(`/schools/Socrates School Preform one/${state.currentYear}/students`).once('value');
      state.rawStudents = snap.val() || {};
      recomputeStudents();
      state.filtered = state.students.slice();
      return state.students.map((s) => {
        const f = reportFigures(s);
        return {
          adm: s.adm, name: fullName(s), parentName: s.parentName, parentContact: s.parentContact,
          hasResults: f.hasResults, avgText: f.avgText, posLabel: f.posLabel, classAvgText: f.classAvgText,
          grade: s.grade, examLabel: s.examLabel, monthLabel: s.monthLabel,
        };
      });
    });
  }

  /** The page's own report card PDF for one learner (same bytes as its Download PDF). */
  function cardPdf(adm) {
    return serial(async () => {
      const built = await buildReportPdf(adm);
      if (!built) throw new Error('Mwanafunzi hapatikani: ' + adm);
      return { bytes: new Uint8Array(built.doc.output('arraybuffer')), filename: built.filename, figures: reportFigures(built.student) };
    });
  }

  window.PrefoneReportBridge = { ready, compute, cardPdf, version: 1 };
})();
