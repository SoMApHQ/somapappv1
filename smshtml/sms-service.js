/*
 * SoMAp Mawasiliano — browser client for the SMS Worker.
 * Load AFTER shared/sms_core.js and Firebase auth. Exposes window.SomapSms.
 *
 * It never reads or writes Firebase data and never touches finance. It only:
 *   - attaches the logged-in user's Google ID token to Worker calls;
 *   - sends a prepared list of { phone, text, ref } in chunks of up to 200,
 *     retrying the SAME chunk on network trouble (the Worker's idempotency key
 *     makes that safe — no SMS is ever sent twice);
 *   - stops cleanly on wallet / daily-limit / mode problems and reports what
 *     was not sent, so "retry failed" can pick it up.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shared/sms_core.js'));
  else root.SomapSms = factory(root.SomapSmsCore);
})(typeof self !== 'undefined' ? self : this, function (core) {
  'use strict';
  if (!core) throw new Error('SomapSms needs shared/sms_core.js loaded first.');

  const DEFAULT_WORKER_URL = 'https://somap-sms.somap.workers.dev';
  const CHUNK_SIZE = 200;
  const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000];
  const REQUEST_TIMEOUT_MS = 45000;

  const STATUS_SW = {
    dryrun: 'Dry-run (haikutumwa)',
    pending: 'Inasubiri',
    queued: 'Imepangwa kutumwa',
    processing: 'Inatumwa',
    scheduled: 'Imepangwa',
    sent: 'Imetumwa',
    delivered: 'Imefika',
    failed: 'Imeshindwa',
    rejected: 'Imekataliwa',
    unknown: 'Haijulikani',
    not_sent: 'Haikutumwa',
  };
  const REASON_SW = {
    PHONE_MISSING: 'Hakuna namba ya mzazi',
    PHONE_INVALID: 'Namba si sahihi',
    EMPTY_MESSAGE: 'Ujumbe mtupu',
    PLACEHOLDER_UNFILLED: 'Ujumbe una nafasi { } isiyojazwa',
    TOO_LONG: 'Ujumbe ni mrefu mno',
    TOO_MANY_PARTS: 'Ujumbe ni mrefu mno (zaidi ya SMS 6)',
    DUPLICATE_IN_SEND: 'Namba imerudiwa katika utumaji huu',
    DUPLICATE_24H: 'Ujumbe huu huu ulishatumwa kwa namba hii ndani ya saa 24',
    NOT_IN_GATEWAY_RESPONSE: 'Mtoa huduma hakutoa jibu kwa namba hii',
  };

  class SmsError extends Error {
    constructor(status, code, message, messageEn, data) {
      super(message || code);
      this.status = status;
      this.code = code;
      this.messageEn = messageEn || '';
      this.data = data || null;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function create(options) {
    const opts = options || {};
    const workerUrl = String(opts.workerUrl || (typeof window !== 'undefined' && window.SOMAP_SMS_WORKER_URL) || DEFAULT_WORKER_URL).replace(/\/+$/, '');
    const fetchImpl = opts.fetch || ((...a) => fetch(...a));
    const delays = opts.retryDelaysMs || RETRY_DELAYS_MS;
    const wait = opts.sleep || sleep;

    async function idToken() {
      if (opts.getIdToken) return opts.getIdToken();
      const auth = typeof firebase !== 'undefined' && firebase.auth ? firebase.auth() : null;
      if (!auth) throw new SmsError(0, 'NO_AUTH', 'Firebase login haijapakiwa.', 'Firebase auth not loaded.');
      const user = auth.currentUser || await new Promise((resolve) => {
        const t = setTimeout(() => { off(); resolve(null); }, 8000);
        const off = auth.onAuthStateChanged((u) => { if (u) { clearTimeout(t); off(); resolve(u); } });
      });
      if (!user) throw new SmsError(401, 'NOT_LOGGED_IN', 'Tafadhali ingia (login) tena.', 'Please sign in again.');
      return user.getIdToken();
    }

    // Reads (GET) are safe to repeat: a network blip is retried quietly (shorter waits) before any error shows.
    // Writes (POST) are never repeated here; sendAll has its own careful retry per chunk.
    const GET_TRIES = [{ timeout: 15000, pause: 0 }, { timeout: 20000, pause: 600 }, { timeout: 30000, pause: 1500 }];
    async function api(method, path, body) {
      // The academic teacher's private link (academic.html?ak=...) instead of a Google sign-in: the Worker checks it on every call.
      const headers = opts.academicKey ? { 'content-type': 'application/json', 'x-kazi-academic': String(opts.academicKey) } : { 'content-type': 'application/json', authorization: 'Bearer ' + (await idToken()) };
      const tries = method === 'GET' ? GET_TRIES : [{ timeout: REQUEST_TIMEOUT_MS, pause: 0 }];
      let res;
      for (let i = 0; i < tries.length; i++) {
        if (tries[i].pause) await wait(tries[i].pause);
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), tries[i].timeout) : null;
        try {
          res = await fetchImpl(workerUrl + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl ? ctrl.signal : undefined });
          break;
        } catch (err) {
          if (i === tries.length - 1) throw new SmsError(0, 'NETWORK', 'Mtandao umekatika au ni wa polepole. Jaribu tena.', String(err && err.message || err));
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 202 && data && data.retry) return { ...data, _status: 202 };
      if (!res.ok || data.ok === false) throw new SmsError(res.status, data.code || 'HTTP_' + res.status, data.message, data.messageEn, data);
      return { ...data, _status: res.status };
    }

    // Raw upload (Matokeo report card PDF bytes, sent as they are).
    async function apiRaw(path, bytes, contentType) {
      const headers = { 'content-type': contentType, authorization: 'Bearer ' + (await idToken()) };
      let res;
      try { res = await fetchImpl(workerUrl + path, { method: 'POST', headers, body: bytes }); }
      catch (err) { throw new SmsError(0, 'NETWORK', 'Mtandao umekatika au ni wa polepole. Jaribu tena.', String(err && err.message || err)); }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new SmsError(res.status, data.code || 'HTTP_' + res.status, data.message, data.messageEn, data);
      return data;
    }

    const q = (schoolId) => 'school=' + encodeURIComponent(schoolId || '');

    /**
     * Send prepared messages. messages: [{ phone, text, ref }] — ONE per phone,
     * already filled in. Returns a full report; never throws for per-message problems.
     */
    // Before a send: how many will NOT get it, and why (wrong number, failed twice before, no number in the record).
    // Shown only when something is wrong; the office sends to the rest or stops. A failed check never blocks a send.
    async function beforeSend(schoolId, rows) {
      if (typeof document === 'undefined' || rows.length < 2) return true;
      let pc = null;
      try { pc = await api('POST', '/sms/precheck', { schoolId, phones: rows.map((r) => r.phone) }); } catch (_) { return true; }
      if (!pc || !(pc.invalid || pc.failedTwice || pc.noNumber || pc.schoolNoPhone)) return true;
      return new Promise((resolve) => {
        const back = document.createElement('div');
        back.style.cssText = 'position:fixed;inset:0;background:rgba(10,26,63,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px';
        const line = (n, t) => (n ? `<li><b>${n}</b> ${t}</li>` : '');
        back.innerHTML = `<div style="background:#fff;color:#18213a;border-radius:16px;max-width:460px;width:100%;padding:18px;font:15px/1.45 system-ui,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.25)">
          <h3 style="margin:0 0 6px;color:#0a1a3f">Kabla ya kutuma</h3><p style="margin:0 0 6px">SMS zitakwenda kwa namba <b>${pc.willSend}</b>. Hawatapata, au huenda wasipate:</p><ul style="margin:0 0 8px;padding-left:20px">
          ${line(pc.noNumber, 'hawana namba')}${line(pc.invalid, 'namba si sahihi')}${line(pc.failedTwice, 'zimeshindwa mara mbili kabla (bado zitajaribiwa)')}</ul>
          ${pc.schoolNoPhone ? `<p style="margin:0 0 8px;color:#5d6680;font-size:13.5px">Shuleni: watoto ${pc.schoolNoPhone} hawana namba sahihi kwenye rekodi, kwa hiyo hawapati SMS yoyote. Orodha: Mawasiliano → "Hawajapata SMS".</p>` : ''}
          <div style="display:flex;gap:8px;justify-content:flex-end"><button data-x="0" style="border:1px solid #cfd6e4;background:#fff;border-radius:10px;padding:9px 13px;font-weight:700">Ghairi</button>
          <button data-x="1" style="border:0;background:#13306b;color:#fff;border-radius:10px;padding:9px 13px;font-weight:700">Tuma kwa ${pc.willSend}</button></div></div>`;
        back.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (!b) return; back.remove(); resolve(b.dataset.x === '1'); });
        document.body.appendChild(back);
      });
    }

    async function sendAll({ schoolId, purpose, name, messages, onProgress, chunkSize, precheck = true }) {
      const size = Math.min(CHUNK_SIZE, Math.max(1, Number(chunkSize) || CHUNK_SIZE));
      const rows = (messages || []).map((m, i) => ({ i, ref: m.ref === undefined ? String(i) : String(m.ref), phone: String(m.phone || ''), text: String(m.text || ''), status: 'not_sent', reason: null, units: 0 }));
      const report = { campaignId: null, total: rows.length, sent: 0, failed: 0, rejected: 0, notSent: 0, unitsUsed: 0, walletBalance: null, mode: null, stoppedBy: null, rows };
      if (!rows.length) return finalise(report);
      if (precheck && !(await beforeSend(schoolId, rows))) { report.stoppedBy = { code: 'CANCELLED', message: 'Umeghairi kabla ya kutuma. Hakuna SMS iliyotumwa.' }; return finalise(report); }

      const estimatedUnits = rows.reduce((s, r) => s + core.countSmsParts(r.text).parts, 0);
      const started = await api('POST', '/campaigns/start', { schoolId, purpose, name, estimatedRecipients: rows.length, estimatedUnits });
      report.campaignId = started.campaignId;
      report.mode = started.mode;
      report.senderId = started.senderId;

      const chunks = [];
      for (let s = 0; s < rows.length; s += size) chunks.push(rows.slice(s, s + size));
      const progress = (chunkIndex) => {
        if (typeof onProgress === 'function') {
          const done = rows.filter((r) => r.status !== 'not_sent').length;
          onProgress({ done, total: rows.length, chunkIndex, chunks: chunks.length, sent: report.sent, failed: report.failed, rejected: report.rejected });
        }
      };
      progress(-1);

      for (let c = 0; c < chunks.length; c++) {
        const items = chunks[c].map((r) => ({ phone: r.phone, text: r.text, ref: r.ref }));
        let result = null;
        for (let attempt = 0; attempt <= delays.length; attempt++) {
          try {
            result = await api('POST', '/campaigns/chunk', { schoolId, campaignId: report.campaignId, chunkIndex: c, items });
            if (result._status === 202 && result.retry) {
              result = null;
              if (attempt < delays.length) await wait(delays[attempt]);
              continue;
            }
            break;
          } catch (err) {
            const retryable = err.code === 'NETWORK' || err.code === 'CHUNK_IN_PROGRESS' || err.status >= 500;
            if (retryable && attempt < delays.length) { await wait(delays[attempt]); continue; }
            // A chunk the gateway refused comes back as 200 + ok:false with per-message results: keep them and name the reason.
            const ge = err.data && err.data.gatewayError;
            if (err.status === 200 && err.data && Array.isArray(err.data.results)) applyChunk(chunks[c], err.data, report);
            report.stoppedBy = ge
              ? { code: ge.code || err.code, message: `SwalaSMS imekataa (${ge.code || 'HTTP'}): ${ge.message || ''}. Hakuna SMS iliyotozwa.`, data: err.data, chunkIndex: c }
              : { code: err.code, message: err.message, messageEn: err.messageEn, data: err.data, chunkIndex: c };
            break;
          }
        }
        if (!result) {
          if (!report.stoppedBy) report.stoppedBy = { code: 'GATEWAY_UNKNOWN', message: 'Hatukupata jibu la uhakika. Bonyeza "Jaribu tena" baadaye — hakuna SMS itakayotumwa mara mbili.', chunkIndex: c };
          break;
        }
        applyChunk(chunks[c], result, report);
        progress(c);
      }

      try { await api('POST', '/campaigns/finish', { schoolId, campaignId: report.campaignId }); } catch (_) { /* history still has everything */ }
      return finalise(report);
    }

    function applyChunk(chunkRows, result, report) {
      (result.results || []).forEach((r) => {
        const row = chunkRows[r.index];
        if (!row) return;
        row.status = r.status;
        row.reason = r.reason || null;
        row.units = Number(r.units) || 0;
        row.msisdn = r.phone;
      });
      (result.rejected || []).forEach((r) => {
        const row = chunkRows[r.index];
        if (!row) return;
        row.status = 'rejected';
        row.reason = r.reason;
      });
      report.unitsUsed += Number(result.unitsUsed) || 0;
      report.walletBalance = result.walletBalance;
    }

    function finalise(report) {
      report.sent = report.rows.filter((r) => !['failed', 'rejected', 'not_sent'].includes(r.status)).length;
      report.failed = report.rows.filter((r) => r.status === 'failed').length;
      report.rejected = report.rows.filter((r) => r.status === 'rejected').length;
      report.notSent = report.rows.filter((r) => r.status === 'not_sent').length;
      return report;
    }

    /**
     * Rows worth trying again in a NEW send: gateway failures and anything never sent.
     * 'unknown' is NOT included — it may have been delivered, and must never be sent twice.
     */
    function retryable(report) {
      return report.rows.filter((r) => r.status === 'failed' || r.status === 'not_sent')
        .map((r) => ({ phone: r.phone, text: r.text, ref: r.ref }));
    }

    return {
      workerUrl,
      me: (schoolId) => api('GET', '/me?' + q(schoolId)),
      health: () => fetchImpl(workerUrl + '/health').then((r) => r.json()),
      listCampaigns: (schoolId) => api('GET', '/campaigns?' + q(schoolId)),
      getCampaign: (schoolId, id) => api('GET', '/campaigns/get?' + q(schoolId) + '&id=' + encodeURIComponent(id)),
      listTemplates: (schoolId) => api('GET', '/templates?' + q(schoolId)),
      saveTemplate: (schoolId, t) => api('POST', '/templates/save', { schoolId, id: t.id || undefined, name: t.name, purpose: t.purpose, body: t.body }),
      deleteTemplate: (schoolId, id) => api('POST', '/templates/delete', { schoolId, id }),
      // Matokeo: store one child's report card PDF (exact bytes) and get its secure link key.
      createReport: (schoolId, exam, studentRef, filename, pdfBytes) => apiRaw('/reports/create?' + q(schoolId)
        + '&year=' + encodeURIComponent(exam.year) + '&exam=' + encodeURIComponent(exam.key) + '&month=' + encodeURIComponent(exam.month || '')
        + '&student=' + encodeURIComponent(studentRef) + '&filename=' + encodeURIComponent(filename || ''), pdfBytes, 'application/pdf'),
      // Vyeti: one owner's certificate PDF (all their certificates) -> its secure link key.
      // until (optional, ms): a longer link life — Vitambulisho keep theirs until 31 January of the card year.
      createCert: (schoolId, { batch, owner, filename, pages, kind, title, until }, pdfBytes) => apiRaw('/certs/create?' + q(schoolId)
        + '&batch=' + encodeURIComponent(batch) + '&owner=' + encodeURIComponent(owner) + '&filename=' + encodeURIComponent(filename || '')
        + '&pages=' + encodeURIComponent(pages || 1) + '&kind=' + encodeURIComponent(kind || '') + '&title=' + encodeURIComponent(title || '')
        + (until ? '&until=' + encodeURIComponent(Math.floor(until)) : ''), pdfBytes, 'application/pdf'),
      // Ada (fee marketing, Socrates admin): one fee-page link per family -> { keys:[{ref, key}], expiresAt }.
      createAdaLinks: (schoolId, { year, preview, families }) => api('POST', '/ada/links', { schoolId, year, preview: preview === true, families }),
      // Mpango wa ada (parents choose a payment plan): links, the office list, approvals hand-over.
      createPlanLinks: (schoolId, { year, preview, families }) => api('POST', '/plan/links', { schoolId, year, preview: preview === true, families }),
      planAdmin: (schoolId, year) => api('GET', '/plan/admin?' + q(schoolId) + '&year=' + encodeURIComponent(year)),
      planQueued: (schoolId, year, items) => api('POST', '/plan/queued', { schoolId, year, items }),
      planDecided: (schoolId, body) => api('POST', '/plan/decided', { schoolId, ...body }),
      // Taarifa ya malipo (statement): links and the saved finance.html snapshots.
      createStatementLinks: (schoolId, { year, preview, families }) => api('POST', '/s/links', { schoolId, year, preview: preview === true, families }),
      // Ratiba (scheduled automatic sends): prepared jobs, sent by the Worker's cron when allowed.
      // Kazi ya likizo (homework by SMS link): the card's figures, settings, the two buttons, sending, a full test.
      kaziAdmin: (schoolId, round) => api('GET', '/kazi/admin?' + q(schoolId) + (round ? '&round=' + encodeURIComponent(round) : '')),
      kaziSettings: (schoolId, body) => api('POST', '/kazi/settings', { schoolId, ...body }),
      kaziSend: (schoolId, body) => api('POST', '/kazi/send', { schoolId, ...body }),
      kaziPump: (schoolId, round) => api('POST', '/kazi/pump', { schoolId, round }),
      phoneChange: (schoolId, body) => api('POST', '/phone/change', { schoolId, ...body }),
      phoneHistory: (schoolId) => api('GET', `/phone/history?school=${encodeURIComponent(schoolId)}`),
      unreached: (schoolId, days, year) => api('GET', `/sms/unreached?school=${encodeURIComponent(schoolId)}&days=${Number(days) || 30}${year ? '&year=' + Number(year) : ''}`),
      deliveryCheck: (schoolId, before) => api('POST', '/sms/delivery/check', { schoolId, before }),
      resend: (schoolId, messageId) => api('POST', '/sms/resend', { schoolId, messageId }),
      markCalled: (schoolId, msisdn, messageId) => api('POST', '/sms/called', { schoolId, msisdn, messageId }),
      kaziRetry: (schoolId, round, ids) => api('POST', '/kazi/retry', { schoolId, round, ids }),
      kaziFamily: (schoolId, body) => api('POST', '/kazi/family', { schoolId, ...body }),
      kaziOfficeLink: (schoolId, round, mode) => api('POST', '/kazi/office-link', { schoolId, round, mode }),
      kaziTest: (schoolId, body) => api('POST', '/kazi/test', { schoolId, ...body }),
      // Maswali ya mazoezi (practice question banks from the books): list, "Tuma kwa walimu", open/close one bank, questions per test.
      kaziBanks: (schoolId) => api('GET', '/kazi/banks?' + q(schoolId)),
      kaziBanksSend: (schoolId) => api('POST', '/kazi/banks/send', { schoolId, confirm: true }),
      kaziBanksOpen: (schoolId, bankId, open) => api('POST', '/kazi/banks/open', { schoolId, bankId, open: open !== false, confirm: true }),
      kaziBanksSettings: (schoolId, questions, more) => api('POST', '/kazi/banks/settings', { schoolId, questions, ...(more || {}) }),
      kaziBooks: (schoolId) => api('GET', '/kazi/books?' + q(schoolId)),
      // The academic teacher's link (A6): who it is, and the director's press to send it (or a test copy).
      kaziAcademic: (schoolId) => api('GET', '/kazi/academic?' + q(schoolId)),
      kaziAcademicSend: (schoolId, test) => api('POST', '/kazi/academic/send', { schoolId, confirm: true, test: test === true }),
      kaziSchoolSettings: (schoolId, settings, confirm) => api('POST', '/kazi/school-settings', { schoolId, settings, confirm: confirm === true }),
      exams: (schoolId) => api('GET', '/kazi/exams?' + q(schoolId)),
      examsMake: (schoolId, b) => api('POST', '/kazi/exams/make', { schoolId, ...b }),
      examsApprove: (schoolId, paperId, ok) => api('POST', '/kazi/exams/approve', { schoolId, paperId, ok: ok !== false }),
      examsPrint: (schoolId, paperId) => api('GET', '/kazi/exams/print?' + q(schoolId) + '&paper=' + encodeURIComponent(paperId)),
      kaziNewOptions: (schoolId) => api('GET', '/kazi/new?' + q(schoolId)),
      kaziNew: (schoolId, b) => api('POST', '/kazi/new', { schoolId, ...b, confirm: true }),
      // Maendeleo ya watoto (follow-up, school only): lists, one child, the limits.
      maendeleo: (schoolId) => api('GET', '/kazi/maendeleo?' + q(schoolId)),
      calendar: (schoolId, year) => api('GET', '/kazi/calendar?' + q(schoolId) + '&year=' + encodeURIComponent(year || '')),
      calendarSave: (schoolId, body) => api('POST', '/kazi/calendar', { schoolId, ...(body || {}) }),
      schemes: (schoolId) => api('GET', '/kazi/schemes?' + q(schoolId)),
      schemesSend: (schoolId) => api('POST', '/kazi/schemes/send', { schoolId, confirm: true }),
      show: (schoolId, bank, date) => api('GET', '/kazi/show?' + q(schoolId) + (bank ? '&bank=' + encodeURIComponent(bank) : '') + (date ? '&date=' + encodeURIComponent(date) : '')),
      showTest: (schoolId, bankIds, date) => api('POST', '/kazi/show/test', { schoolId, bankIds, date, confirm: true }),
      smsAudit: (schoolId) => api('GET', '/sms/audit?' + q(schoolId)),
      kaziUnopened: (schoolId, round) => api('GET', '/kazi/unopened?' + q(schoolId) + '&round=' + encodeURIComponent(round)),
      kaziRemind: (schoolId, round) => api('POST', '/kazi/unopened/remind', { schoolId, round, confirm: true }),
      maendeleoChild: (schoolId, studentId) => api('GET', '/kazi/maendeleo/child?' + q(schoolId) + '&s=' + encodeURIComponent(studentId)),
      maendeleoSettings: (schoolId, limits) => api('POST', '/kazi/maendeleo/settings', { schoolId, ...(limits || {}) }),
      kaziReaderSwitch: (schoolId, off) => api('POST', '/kazi/books/reader', { schoolId, off: off === true }),
      ratibaList: (schoolId) => api('GET', '/ratiba?' + q(schoolId)),
      ratibaSettings: (schoolId, body) => api('POST', '/ratiba/settings', { schoolId, ...body }),
      ratibaDecide: (schoolId, body) => api('POST', '/ratiba/decide', { schoolId, ...body }),
      statementSnapshots: (schoolId, year) => api('GET', '/s/snapshots?' + q(schoolId) + '&year=' + encodeURIComponent(year)),
      listCerts: (schoolId, batch) => api('GET', '/certs/list?' + q(schoolId) + (batch ? '&batch=' + encodeURIComponent(batch) : '')),
      vyetiSettings: (schoolId) => api('GET', '/vyeti/settings?' + q(schoolId)),
      saveVyetiSettings: (schoolId, settings) => api('POST', '/vyeti/settings', { schoolId, settings }),
      // Vyeti scheduled batches (sent by the Worker's cron when due)
      vyetiBatches: (schoolId) => api('GET', '/vyeti/batches?' + q(schoolId)),
      vyetiBatch: (schoolId, id) => api('GET', '/vyeti/batches/get?' + q(schoolId) + '&id=' + encodeURIComponent(id)),
      vyetiCreateBatch: (schoolId, b) => api('POST', '/vyeti/batches/create', { schoolId, ...b }),
      vyetiBatchMessages: (schoolId, id, messages) => api('POST', '/vyeti/batches/messages', { schoolId, id, messages }),
      vyetiUpdateBatch: (schoolId, u) => api('POST', '/vyeti/batches/update', { schoolId, ...u }),
      // HQ only (the Worker checks HQ_EMAILS on every call)
      hq: {
        overview: () => api('GET', '/hq/overview'),
        gateway: (key, what, uid) => api('GET', '/hq/gateway?key=' + encodeURIComponent(key) + '&what=' + encodeURIComponent(what) + (uid ? '&uid=' + encodeURIComponent(uid) : '')),
        config: (body) => api('POST', '/hq/config', body),
        adjust: (body) => api('POST', '/hq/wallet/adjust', body),
        schoolSender: (body) => api('POST', '/hq/school-sender', body),
        ratiba: (schoolId) => api('GET', '/hq/ratiba?' + q(schoolId)),
        ratibaSettings: (body) => api('POST', '/hq/ratiba/settings', body),
        ratibaDecide: (body) => api('POST', '/hq/ratiba/decide', body),
      },
      sendAll,
      retryable,
    };
  }

  // ------------------------------------------------------------ helpers
  function statusLabel(status) { return STATUS_SW[status] || status || ''; }
  function reasonLabel(reason) { return REASON_SW[reason] || reason || ''; }

  function csvCell(v) {
    const s = String(v === null || v === undefined ? '' : v);
    return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /** Phone shown as "0712 345 678" so Excel keeps the leading 0. */
  function displayPhone(v) {
    const p = core.normalizeTzPhone(v);
    if (p.status !== 'VALID') return String(v || '');
    return `${p.local.slice(0, 4)} ${p.local.slice(4, 7)} ${p.local.slice(7)}`;
  }
  /** CSV with a BOM so Excel opens Swahili text correctly. */
  function toCsv(header, rows) {
    return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }
  function reportCsv(report) {
    return toCsv(['Ref', 'Namba', 'Hali', 'Sababu', 'SMS', 'Ujumbe'],
      report.rows.map((r) => [r.ref, displayPhone(r.phone), statusLabel(r.status), reasonLabel(r.reason), r.units, r.text]));
  }
  function downloadText(filename, text, type) {
    const blob = new Blob([text], { type: type || 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  return { create, SmsError, statusLabel, reasonLabel, displayPhone, toCsv, reportCsv, downloadText, CHUNK_SIZE, DEFAULT_WORKER_URL };
});
