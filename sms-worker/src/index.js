// SoMAp SMS Worker — entry point and routes.
//
//  GET  /health                         no login
//  POST /webhook/swalasms               SwalaSMS delivery reports (signed)
//  GET  /me?school=ID                   who am I, may I send, wallet, mode
//  POST /campaigns/start                { schoolId, purpose, name, estimatedRecipients, estimatedUnits }
//  POST /campaigns/chunk                { schoolId, campaignId, chunkIndex, items:[{phone, text, ref}] }
//  POST /campaigns/finish               { schoolId, campaignId }
//  GET  /campaigns?school=ID            history
//  GET  /campaigns/get?school=ID&id=    one campaign with its messages
//  GET  /templates?school=ID            saved templates (Violezo)
//  POST /templates/save                 { schoolId, id?, name, purpose, body }
//  POST /templates/delete               { schoolId, id }
//  POST /reports/create?school=&year=&exam=&month=&student=&filename=   body = the report card PDF (Matokeo)
//  GET  /r?k=KEY                        public: that one report card or certificate PDF (no login; wrong keys rate-limited)
//  POST /certs/create?school=&batch=&owner=&filename=&pages=&until=   body = one owner's certificate / ID card PDF (Vyeti, Vitambulisho)
//  GET  /certs/list?school=&batch=      stored certificates of a batch (keys, views), or batches when no batch
//  POST /ada/links                     { schoolId, year, preview?, families:[{ref, children, pdf}] }  Socrates admin: fee-page links (Ada)
//  GET  /ada?k=KEY                      public: that family's fee-page data (no login; wrong keys rate-limited)
//  /fj, /fj/open, /fj/start, /fj/save, /fj/file, /fj/submit   public joining form (Fomu ya Kujiunga); /fj/office/* office side (src/fomu.js)
//  GET  /vyeti/settings?school=ID       Vyeti settings (award depths, categories, automatic, delay, approval)
//  POST /vyeti/settings                 { schoolId, settings }
//  POST /vyeti/batches/create|messages|update, GET /vyeti/batches, /vyeti/batches/get   scheduled certificate batches (cron every 10 min)
//  /kazi/t, /kazi/c, /kazi/pic          public homework pages (teacher link, family link); /kazi/admin|settings|send|pump|test staff card (src/kazi.js)
//  /kazi/c/practice*, /kazi/banks*      practice from the question bank (family link) and the banks' card (src/practice.js)
//  HQ only:
//  GET  /hq/overview
//  POST /hq/config                      { mode, fallbackSenderId, sandboxSenderId, buyPricePerSms }
//  POST /hq/school-settings             { schoolId, allowedRoles, dailyLimit, approvalAbove, pricePerSms }
//  POST /hq/wallet/adjust               { schoolId, bucket:'test', units, note }
//  GET  /hq/gateway?key=test|live&what=balance|sender-ids|message&uid=
//  POST /hq/pipe-test                   { to, senderId, text }   (LIVE key, HQ test numbers only)
//  POST /hq/school-sender               { schoolId, senderId }   (own Sender ID; used once approved)
import { bearerToken, resolveStaff, verifyIdToken } from './auth.js';
import { sendOneSms } from './one_sms.js';
import { countingDb, flushUsage, usageToday } from './d1usage.js';
import { bucketForMode, getBalance, getConfig, getSchoolSettings } from './db.js';
import { createFirebaseReader } from './firebase.js';
import { HttpError, corsHeaders, errorResponse, json, readJson } from './http.js';
import { adjustWallet, assertHq, gatewayInfo, overview, pipeTest, setSchoolSender, updateConfig, updateSchoolSettings } from './hq.js';
import { finishCampaign, getCampaign, listCampaigns, resolveSender, schoolPrefixes, sendChunk, startCampaign } from './send.js';
import { handleWebhook } from './webhook.js';
import { changePhone, checkDelivery, markCalled, phoneHistory, precheck, resend, unreached } from './reach.js';
import { deleteTemplate, listTemplates, saveTemplate } from './templates.js';
import { cleanupReports, createReport, getReport } from './reports.js';
import { cleanupCerts, createCert, findCertForView, listCerts } from './certs.js';
import { getVyetiSettings, saveVyetiSettings } from './vyeti.js';
import { createBatch, getBatch, listBatches, runDueBatches, saveBatchMessages, updateBatch } from './vyeti_batches.js';
import { eatDayStart } from './util.js';
import { cleanupAda, createAdaLinks, getAda } from './ada.js';
import { handleFomu, runFomu } from './fomu.js';
import { decideJob, listJobs, runRatiba, saveSettings as saveRatibaSettings } from './ratiba.js';
import { examsApprove, examsMake, examsPrint, examsView } from './exams.js';
import { AMOUNTS_CRON, runAmounts } from './amounts.js';
import { auditRefs, listSnapshots, assignReceipt, cleanupStatement, createStatementLinks, getReceipt, getStatement, noteStatement, pendingSubmissions, refStatus, reserveRef, runStatement, saveSnapshots, submissionDecided, submissionsQueued, submitPayment } from './statement.js';
import { kaziNew, kaziNewOptions } from './kazinew.js';
import { readerSmsAudit, smsAuditView } from './smsaudit.js';
import { kaziRemind, kaziUnopened } from './unopened.js';
import { calendarGet, calendarSave } from './schoolcal.js';
import { schemesAdmin, schemesSend } from './schemesend.js';
import { notesPicture, schemeFill, schemeFillWorker } from './schemefill.js';
import { showGet, showTest } from './schemeshow.js';
import { decideTeacher, editTeacher, getFamily, getPicture, getTeacher, kaziAdmin, kaziOfficeLink, kaziPumpStaff, kaziSend, kaziRetry, kaziFamilyLink, kaziSchoolSettings, kaziSettings, kaziStudent, kaziTest, markTeacher, runKazi, saveFamily, sendFamily } from './kazi.js';
import { academicLinks, academicPath, academicSend, academicStaff, logPress } from './academic.js';
import { maendeleoAdmin, maendeleoChild, maendeleoSettings, teacherPupil } from './maendeleo.js';
import { banksAdmin, banksOpen, banksSend, banksSettings, getPractice, schemeTeacher, sendPractice, startPractice } from './practice.js';
import { fileDone, filePart, fileStart, readerFile } from './bookfiles.js';
import { bookKind, booksList, bookWords, readerFail, readerHealth, readerLoad, readerNext, readerPlace, readerRun, readerStatus, readerSwitch, readerTwin, readerNotes, watchBooks } from './books.js';
import { choosePlan, cleanupPlan, createPlanLinks, getPlan, notePlan, planAdmin, planDecided, planQueued, runPlan } from './plan.js';

export const VERSION = 'kazi-2027-01-01-books';

// /me only DISPLAYS the mode, so it may reuse the settings read in the last 15 s (one database trip less,
// ~0.4 s from Dar es Salaam). Sending always reads them fresh (send.js).
let meCfgCache = { at: 0, cfg: null, db: null };
async function configForDisplay(db) {
  if (meCfgCache.cfg && meCfgCache.db === db && Date.now() - meCfgCache.at < 15000) return meCfgCache.cfg;
  const cfg = await getConfig(db);
  meCfgCache = { at: Date.now(), cfg, db };
  return cfg;
}

async function me(env, staff) {
  const db = env.DB;
  const cfg = await configForDisplay(db);
  const out = {
    ok: true,
    version: VERSION,
    email: staff.email,
    name: staff.name,
    isHq: staff.isHq,
    schoolId: staff.schoolId,
    schoolName: staff.schoolName,
    role: staff.role,
    belongs: staff.belongs,
    reason: staff.reason || null,
    mode: cfg.mode,
    liveEnabled: String(env.LIVE_ENABLED) === 'true',
  };
  if (!staff.schoolId) return out;
  // Speed: every lookup below is independent, so they all go to the database at once.
  const bucket = bucketForMode(cfg.mode);
  const [settings, sender, used, balance, vyeti] = await Promise.all([
    getSchoolSettings(db, staff.schoolId),
    resolveSender(env, db, cfg, staff.schoolId, cfg.mode),
    db.prepare(
      `SELECT COALESCE(SUM(COALESCE(units, units_est)), 0) AS used FROM messages WHERE school_id = ?1 AND bucket = ?2 AND created_at >= ?3 AND status NOT IN ('failed', 'rejected')`
    ).bind(staff.schoolId, bucket, eatDayStart()).first(),
    getBalance(db, staff.schoolId, bucket),
    vyetiFlags(db, staff.schoolId),
  ]);
  sender.prefixRequired = sender.source !== 'school';
  sender.schoolPrefixes = schoolPrefixes(staff.schoolName);
  return {
    ...out,
    canSend: staff.belongs && settings.allowedRoles.includes(staff.role) && Boolean(sender.senderId),
    allowedRoles: settings.allowedRoles,
    wallet: { bucket, balance },
    sender,
    limits: { dailyLimit: settings.dailyLimit, usedToday: Number(used?.used || 0), approvalAbove: settings.approvalAbove },
    vyeti,
  };
}

/** Dashboard flag: certificate batches that are held (not ready, waiting approval, wallet short...). */
async function vyetiFlags(db, schoolId) {
  try {
    const r = await db.prepare(`SELECT SUM(CASE WHEN status = 'held' OR (status = 'preparing' AND hold_reason IS NOT NULL) THEN 1 ELSE 0 END) AS held,
      SUM(CASE WHEN status IN ('preparing', 'scheduled') THEN 1 ELSE 0 END) AS pending FROM vyeti_batches WHERE school_id = ?1`).bind(schoolId).first();
    return { held: Number(r?.held || 0), pending: Number(r?.pending || 0) };
  } catch (_) { return { held: 0, pending: 0 }; }
}

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (method === 'GET' && path === '/health') {
    const cfg = await getConfig(env.DB).catch(() => null);
    return json({ ok: true, service: 'somap-sms', version: VERSION, mode: cfg ? cfg.mode : 'unknown (database not ready)', liveEnabled: String(env.LIVE_ENABLED) === 'true' });
  }
  if (method === 'POST' && path === '/webhook/swalasms') return handleWebhook(request, env);
  if (method === 'GET' && path === '/ada') return getAda(request, env, ctx); // public: one family's fee page, no login
  // Fomu ya Kujiunga: public parent pages (personal key) and office calls (Google sign-in or worker desk).
  if (path === '/fj' || path.startsWith('/fj/')) return handleFomu(request, env, ctx, createFirebaseReader(env), url, path, method);
  // Chagua jinsi ya kulipa ada: public parent page (personal key). Stored in D1 only.
  if (method === 'GET' && path === '/plan') return getPlan(request, env, ctx, createFirebaseReader(env));
  if (method === 'POST' && path === '/plan/choose') return choosePlan(request, env, ctx, createFirebaseReader(env), await readJson(request));
  if (method === 'POST' && path === '/plan/note') return notePlan(request, env, ctx, createFirebaseReader(env), await readJson(request));
  // Taarifa ya malipo / Lipa sasa / risiti: public parent pages (personal key). D1 only.
  if (method === 'GET' && path === '/s') return getStatement(request, env, ctx);
  if (method === 'POST' && path === '/s/pay') return submitPayment(request, env, ctx, createFirebaseReader(env), await readJson(request));
  if (method === 'POST' && path === '/s/note') return noteStatement(request, env, ctx, createFirebaseReader(env), await readJson(request));
  if (method === 'GET' && path === '/rc') return getReceipt(request, env, ctx);
  // Kazi (homework by SMS link): public teacher and family pages (personal keys). D1 only.
  if (method === 'GET' && path === '/kazi/t') return getTeacher(request, env, ctx);
  if (method === 'POST' && path === '/kazi/t/edit') return editTeacher(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/t/decide') return decideTeacher(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/t/pupil') return teacherPupil(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/t/scheme') return schemeTeacher(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/t/mark') return markTeacher(request, env, ctx, await readJson(request));
  if (method === 'GET' && path === '/kazi/c') return getFamily(request, env, ctx);
  if (method === 'POST' && path === '/kazi/c/save') return saveFamily(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/c/send') return sendFamily(request, env, ctx, await readJson(request));
  if (method === 'GET' && path === '/kazi/pic') return getPicture(request, env, ctx);
  if (method === 'GET' && path === '/kazi/scheme/fill/w') return schemeFillWorker(request, env, url);
  if (method === 'GET' && path === '/kazi/notes/pic') return notesPicture(env, url);
  // Practice from the question bank (same family link): the Worker picks and marks, the page never gets an answer first.
  if (method === 'GET' && path === '/kazi/c/practice') return getPractice(request, env, ctx);
  if (method === 'POST' && path === '/kazi/c/practice/start') return startPractice(request, env, ctx, await readJson(request));
  if (method === 'POST' && path === '/kazi/c/practice/send') return sendPractice(request, env, ctx, await readJson(request));
  // The book reader (a scheduled run on the director's computer, its own token; it cannot send SMS or change Firebase).
  if (method === 'GET' && path === '/kazi/reader/health') return json(await readerHealth(request, env));
  if (method === 'GET' && path === '/kazi/reader/file') return readerFile(request, env);
  if (method === 'GET' && path === '/kazi/reader/next') return readerNext(request, env, createFirebaseReader(env));
  if (method === 'POST' && path === '/kazi/reader/place') return readerPlace(request, env, await readJson(request));
  if (method === 'POST' && path === '/kazi/reader/fail') return readerFail(request, env, await readJson(request));
  if (method === 'POST' && path === '/kazi/reader/status') return readerStatus(request, env, await readJson(request));
  if (method === 'POST' && path === '/kazi/reader/run') return readerRun(request, env, await readJson(request));
  if (method === 'POST' && path === '/kazi/reader/twin') return readerTwin(request, env, await readJson(request));
  if (method === 'POST' && path === '/kazi/reader/notes') return readerNotes(request, env, await readJson(request, 8 * 1024 * 1024));
  if (method === 'POST' && path === '/kazi/reader/smsaudit') return json(await readerSmsAudit(request, env, await readJson(request))); // asks SwalaSMS only; sends nothing
  if (method === 'POST' && path === '/kazi/reader/load') return readerLoad(request, env, await readJson(request, 8 * 1024 * 1024));
  // The one word beside each book on the upload page (public: book ids and a word, nothing else).
  if (method === 'GET' && path === '/kazi/bookwords') return bookWords(env);
  if (method === 'GET' && path === '/r') return getReport(request, env, (key, t) => findCertForView(env, key, t)); // public: one PDF per key, no login

  // The academic teacher's private link (academic.html?ak=...): checked on every call, Kazi routes only.
  const ak = String(request.headers.get('x-kazi-academic') || '');
  if (ak && (path.startsWith('/hq/') || !academicPath(method, path))) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa ya hili.', 'Not allowed with an academic link.');
  const claims = ak ? null : await verifyIdToken(bearerToken(request), env);
  const fb = createFirebaseReader(env);
  const rawUpload = path === '/reports/create' || path === '/certs/create' || path === '/kazi/bookfile/part';
  const body = method === 'POST' && !rawUpload ? await readJson(request) : {}; // uploads carry raw PDF bytes
  const schoolId = String(body.schoolId || url.searchParams.get('school') || '').trim();

  if (path.startsWith('/hq/')) {
    const staff = await resolveStaff(claims, '', env, fb);
    assertHq(staff);
    if (method === 'GET' && path === '/hq/overview') return json(await overview(env, fb));
    if (method === 'POST' && path === '/hq/config') return json(await updateConfig(env, staff, body));
    if (method === 'POST' && path === '/hq/school-settings') return json(await updateSchoolSettings(env, staff, body, fb));
    if (method === 'POST' && path === '/hq/wallet/adjust') return json(await adjustWallet(env, staff, body, fb));
    if (method === 'GET' && path === '/hq/gateway') {
      return json(await gatewayInfo(env, url.searchParams.get('key'), url.searchParams.get('what'), url.searchParams.get('uid')));
    }
    if (method === 'POST' && path === '/hq/pipe-test') return json(await pipeTest(env, staff, body));
    if (method === 'POST' && path === '/hq/school-sender') return json(await setSchoolSender(env, staff, body, fb));
    // Ratiba (scheduled automatic sends): switches, OK / cancel / send now.
    if (method === 'GET' && path === '/hq/ratiba') return json(await listJobs(env, String(url.searchParams.get('school') || '')));
    if (method === 'POST' && path === '/hq/ratiba/settings') return json(await saveRatibaSettings(env, staff, body));
    if (method === 'POST' && path === '/hq/ratiba/decide') return json(await decideJob(env, staff, body));
    throw new HttpError(404, 'NOT_FOUND', 'Haipo.', 'Not found.');
  }

  const staff = ak ? await academicStaff(request, env, ctx, ak) : await resolveStaff(claims, schoolId, env, fb);
  // Who pressed a send button, and when: written after the press worked, shown in the Kazi card.
  const pressed = async (who, what, result) => { await logPress(env.DB, who.schoolId, who, what, Date.now()).catch(() => null); return json(result); };
  if (method === 'GET' && path === '/me') return json(await me(env, staff));
  if (!schoolId) throw new HttpError(400, 'NO_SCHOOL', 'Chagua shule kwanza.', 'schoolId is required.');
  if (method === 'POST' && path === '/campaigns/start') return json(await startCampaign(env, staff, body));
  if (method === 'POST' && path === '/campaigns/chunk') {
    const r = await sendChunk(env, staff, body);
    return json(r, r.retry ? 202 : 200);
  }
  if (method === 'POST' && path === '/campaigns/finish') return json(await finishCampaign(env, staff, body));
  if (method === 'GET' && path === '/templates') return json(await listTemplates(env, staff));
  if (method === 'POST' && path === '/templates/save') return json(await saveTemplate(env, staff, body));
  if (method === 'POST' && path === '/templates/delete') return json(await deleteTemplate(env, staff, body));
  if (method === 'POST' && path === '/reports/create') return json(await createReport(env, staff, request));
  if (method === 'POST' && path === '/ada/links') return json(await createAdaLinks(env, staff, body));
  if (method === 'POST' && path === '/plan/links') return json(await createPlanLinks(env, staff, body));
  if (method === 'POST' && path === '/s/links') return json(await createStatementLinks(env, staff, body));
  // Ratiba (automatic sends): the Mawasiliano card, school admin or HQ only.
  if (path === '/ratiba' || path.startsWith('/ratiba/')) {
    if (!staff.isHq && !(staff.belongs && staff.role === 'admin')) throw new HttpError(403, 'ADMIN_ONLY', 'Ratiba ni ya admin wa shule pekee.', 'Admin only.');
    if (method === 'GET' && path === '/ratiba') return json(await listJobs(env, staff.schoolId));
    if (method === 'POST' && path === '/ratiba/settings') return json(await saveRatibaSettings(env, staff, body));
    if (method === 'POST' && path === '/ratiba/decide') return json(await decideJob(env, staff, body));
  }
  // Kazi ya likizo card (school admin or HQ; checked inside).
  if (method === 'GET' && path === '/kazi/admin') return json(await kaziAdmin(env, staff, url, fb));
  if (method === 'GET' && path === '/kazi/unopened') return json(await kaziUnopened(env, staff, url));
  if (method === 'POST' && path === '/kazi/unopened/remind') return pressed(staff, 'Tuma kumbusho · ' + String(body.round || ''), await kaziRemind(env, staff, body));
  if (method === 'GET' && path === '/sms/audit') return json(await smsAuditView(env, staff));
  if (method === 'POST' && path === '/kazi/settings') return json(await kaziSettings(env, staff, body));
  if (method === 'GET' && path === '/kazi/exams') return json(await examsView(env, staff));
  if (method === 'GET' && path === '/kazi/exams/print') return json(await examsPrint(env, staff, url));
  if (method === 'POST' && path === '/kazi/exams/make') return json(await examsMake(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/exams/approve') return json(await examsApprove(env, staff, body));
  if (method === 'GET' && path === '/kazi/new') return json(await kaziNewOptions(env, staff));
  if (method === 'GET' && path === '/kazi/calendar') return json(await calendarGet(env, staff, url));
  if (method === 'POST' && path === '/kazi/calendar') return json(await calendarSave(env, staff, body));
  if (method === 'GET' && path === '/kazi/schemes') return json(await schemesAdmin(env, staff, fb));
  if (method === 'GET' && path === '/kazi/show') return json(await showGet(env, staff, url, fb));
  if (method === 'POST' && path === '/kazi/show/test') return json(await showTest(env, staff, body, fb));
  if (method === 'GET' && path === '/kazi/scheme/fill') return json(await schemeFill(env, staff, url, fb));
  if (method === 'POST' && path === '/kazi/schemes/send') return json(await schemesSend(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/new') return json(await kaziNew(env, staff, body));
  if (method === 'POST' && path === '/kazi/school-settings') {
    const a = body && body.settings && body.settings.auto; const f = body && body.settings && body.settings.friday;
    const r = await kaziSchoolSettings(env, staff, body);
    if (f) return pressed(staff, 'Kazi ya wikendi kwa yenyewe: ' + (r.school.friday.on ? `ON (siku ${r.school.friday.day}, walimu saa ${r.school.friday.askHour}, wazazi saa ${r.school.friday.hour})` : 'OFF'), r);
    return a ? pressed(staff, 'Tuma kwa wazazi kwa yenyewe: ' + (r.school.auto.on ? 'ON saa ' + r.school.auto.hour : 'OFF'), r) : json(r);
  }
  if (method === 'POST' && path === '/kazi/send') return pressed(staff, (body.who === 'teachers' ? 'Tuma kwa walimu' : 'Tuma kwa wazazi') + ' · ' + String(body.round || ''), await kaziSend(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/pump') return json(await kaziPumpStaff(env, staff, body));
  if (method === 'POST' && path === '/kazi/retry') return pressed(staff, 'Jaribu tena · ' + String(body.round || ''), await kaziRetry(env, staff, body));
  if (method === 'POST' && path === '/sms/delivery/check') return json(await checkDelivery(env, staff, body));
  if (method === 'GET' && path === '/sms/unreached') return json(await unreached(env, staff, url));
  if (method === 'POST' && path === '/sms/resend') return json(await resend(env, staff, body));
  if (method === 'POST' && path === '/sms/called') return json(await markCalled(env, staff, body));
  if (method === 'POST' && path === '/sms/precheck') return json(await precheck(env, staff, body));
  if (method === 'POST' && path === '/phone/change') return json(await changePhone(env, staff, body));
  if (method === 'GET' && path === '/phone/history') return json(await phoneHistory(env, staff, url));
  if (method === 'POST' && path === '/kazi/family') return json(await kaziFamilyLink(env, staff, body));
  if (method === 'POST' && path === '/kazi/test') return pressed(staff, 'Jaribio (namba ya majaribio)', await kaziTest(env, staff, body));
  if (method === 'GET' && path === '/kazi/student') return json(await kaziStudent(env, staff, url));
  if (method === 'POST' && path === '/kazi/office-link') return json(await kaziOfficeLink(env, staff, body));
  if (method === 'GET' && path === '/kazi/banks') return json(await banksAdmin(env, staff, url, fb));
  if (method === 'GET' && path === '/kazi/academic') return json(await academicLinks(env, staff, fb));
  if (method === 'POST' && path === '/kazi/academic/send') return json(await academicSend(env, staff, body, fb));
  if (method === 'GET' && path === '/kazi/maendeleo') return json(await maendeleoAdmin(env, staff));
  if (method === 'GET' && path === '/kazi/maendeleo/child') return json(await maendeleoChild(env, staff, url));
  if (method === 'POST' && path === '/kazi/maendeleo/settings') return json(await maendeleoSettings(env, staff, body));
  if (method === 'GET' && path === '/kazi/books') return json(await booksList(env, staff, fb));
  // The private copy of a book for the reader (upload page, right after it saved the book).
  if (method === 'POST' && path === '/kazi/bookfile/start') return json(await fileStart(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/bookfile/part') { const bytes = new Uint8Array(await request.arrayBuffer()); return json(await filePart(env, staff, url, bytes)); }
  if (method === 'POST' && path === '/kazi/bookfile/done') return json(await fileDone(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/books/reader') return json(await readerSwitch(env, staff, body));
  if (method === 'POST' && path === '/kazi/books/kind') return json(await bookKind(env, staff, body));
  if (method === 'POST' && path === '/kazi/banks/send') return pressed(staff, 'Maswali ya mazoezi: Tuma kwa walimu', await banksSend(env, staff, body, fb));
  if (method === 'POST' && path === '/kazi/banks/open') return pressed(staff, (body.open === false ? 'Funga' : 'Fungua kwa watoto') + ' · ' + String(body.bankId || ''), await banksOpen(env, staff, body));
  if (method === 'POST' && path === '/kazi/banks/settings') return json(await banksSettings(env, staff, body));
  if (method === 'POST' && path === '/s/snapshots') return json(await saveSnapshots(env, staff, body));
  if (method === 'GET' && path === '/s/snapshots') return json(await listSnapshots(env, staff, url));
  if (method === 'GET' && path === '/s/pending') return json(await pendingSubmissions(env, staff, url));
  if (method === 'POST' && path === '/s/queued') return json(await submissionsQueued(env, staff, body));
  if (method === 'POST' && path === '/s/decided') return json(await submissionDecided(env, staff, body, ctx));
  if (method === 'POST' && path === '/receipts/assign') return json(await assignReceipt(env, staff, body));
  if (method === 'POST' && path === '/refs/reserve') return json(await reserveRef(env, staff, body, fb));
  if (method === 'POST' && path === '/refs/status') return json(await refStatus(env, staff, body));
  if (method === 'POST' && path === '/refs/audit') return json(await auditRefs(env, staff, body, fb));
  if (method === 'GET' && path === '/plan/admin') return json(await planAdmin(env, staff, url));
  if (method === 'POST' && path === '/plan/queued') return json(await planQueued(env, staff, body));
  if (method === 'POST' && path === '/plan/decided') return json(await planDecided(env, staff, body, ctx));
  if (method === 'POST' && path === '/certs/create') return json(await createCert(env, staff, request));
  if (method === 'GET' && path === '/certs/list') return json(await listCerts(env, staff, url.searchParams.get('batch') || ''));
  if (method === 'GET' && path === '/vyeti/settings') return json(await getVyetiSettings(env, staff));
  if (method === 'POST' && path === '/vyeti/settings') return json(await saveVyetiSettings(env, staff, body));
  if (method === 'POST' && path === '/vyeti/batches/create') return json(await createBatch(env, staff, body));
  if (method === 'POST' && path === '/vyeti/batches/messages') return json(await saveBatchMessages(env, staff, body));
  if (method === 'POST' && path === '/vyeti/batches/update') return json(await updateBatch(env, staff, body));
  if (method === 'GET' && path === '/vyeti/batches') return json(await listBatches(env, staff));
  if (method === 'GET' && path === '/vyeti/batches/get') return json(await getBatch(env, staff, String(url.searchParams.get('id') || '')));
  if (!staff.belongs) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa kwa shule hii.', 'Not a member of this school.');
  if (method === 'GET' && path === '/campaigns') return json(await listCampaigns(env, staff));
  if (method === 'GET' && path === '/campaigns/get') return json(await getCampaign(env, staff, String(url.searchParams.get('id') || '')));
  throw new HttpError(404, 'NOT_FOUND', 'Haipo.', 'Not found.');
}

export default {
  // Daily Cron Trigger (wrangler.toml [triggers]): delete expired report PDFs so storage never fills up.
  async scheduled(event, envIn, ctx) {
    // Every query of this run is counted (d1usage.js); the count is added once at the end.
    const use = countingDb(envIn.DB); const env = { ...envIn, DB: use.db };
    const jobs = []; const ctxIn = ctx; ctx = { waitUntil: (p) => { jobs.push(Promise.resolve(p).catch(() => null)); ctxIn.waitUntil(p); }, passThroughOnException: () => ctxIn.passThroughOnException && ctxIn.passThroughOnException() };
    ctxIn.waitUntil(new Promise((r) => setTimeout(r, 0)).then(async () => { for (let i = 0; i < jobs.length; i++) await jobs[i]; await flushUsage(envIn, use.raw, use.counter, (o) => sendOneSms(env, o)); }));
    // The parents' amounts have their own run (its own limits); nothing else runs in it.
    if (event && event.cron === AMOUNTS_CRON) { ctx.waitUntil(runAmounts(env, createFirebaseReader(env)).then((r) => { if (r.length) console.log('amounts', JSON.stringify(r)); }).catch((err) => console.log('amounts error', String(err && err.message || err)))); return; }
    // Daily (01:00): clean expired PDFs. Every 10 minutes: send Vyeti batches that are due.
    if (event && event.cron === '0 1 * * *') ctx.waitUntil(Promise.all([cleanupReports(env), cleanupCerts(env), cleanupAda(env), cleanupPlan(env), cleanupStatement(env)]).then((r) => console.log('report cleanup', JSON.stringify(r))));
    ctx.waitUntil(runFomu(env, Date.now(), createFirebaseReader(env)).then((r) => { if (r.retried || r.reminders || r.expired || r.financeAlerts) console.log('fomu', JSON.stringify(r)); }).catch((err) => console.log('fomu error', String(err && err.message || err))));
    ctx.waitUntil(runRatiba(env).then((r) => { if (r.length) console.log('ratiba', JSON.stringify(r)); }).catch((err) => console.log('ratiba error', String(err && err.message || err))));
    ctx.waitUntil(runStatement(env, createFirebaseReader(env)).then((r) => { if (r.some((x) => x.status && x.status !== 'NOTHING')) console.log('taarifa', JSON.stringify(r)); }).catch((err) => console.log('taarifa error', String(err && err.message || err))));
    ctx.waitUntil(runPlan(env, createFirebaseReader(env)).then((r) => { if (r.length) console.log('mpango', JSON.stringify(r)); }).catch((err) => console.log('mpango error', String(err && err.message || err))));
    // Book watch: the shared book list (read only) compared with what the Worker knows, once an hour.
    if (env.FIREBASE_SERVICE_ACCOUNT) ctx.waitUntil(watchBooks(env, createFirebaseReader(env), Date.now(), false).then((r) => { if (r && (r.new || r.changed || r.removed)) console.log('books', JSON.stringify(r)); }).catch((err) => console.log('books error', String(err && err.message || err))));
    ctx.waitUntil(runKazi(env).then((r) => { if (r.reminders || r.noAnswer || (r.pumped && (r.pumped.sent || r.pumped.failed))) console.log('kazi', JSON.stringify(r)); }).catch((err) => console.log('kazi error', String(err && err.message || err))));
    ctx.waitUntil(runDueBatches(env).then((r) => { if (r.length) console.log('vyeti', JSON.stringify(r)); }).catch((err) => console.log('vyeti error', String(err && err.message || err))));
  },
  async fetch(request, envIn, ctx) {
    const use = countingDb(envIn.DB); const env = { ...envIn, DB: use.db };
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    const started = Date.now();
    try {
      res = await handle(request, env, ctx);
    } catch (err) {
      res = errorResponse(err);
    }
    const out = new Response(res.body, res);
    if (ctx && ctx.waitUntil) ctx.waitUntil(flushUsage(envIn, use.raw, use.counter, (o) => sendOneSms(env, o)));
    Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v));
    out.headers.set('server-timing', `app;dur=${Date.now() - started}`); // how long the Worker itself took (speed checks)
    return out;
  },
};
