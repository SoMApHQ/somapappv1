// Fomu ya Kujiunga: the whole flow on the Worker, with fake Firebase / SwalaSMS and in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runFomu, sendPending, cleanData, flushFinance } from '../src/fomu.js';
import { call, makeWorld } from './helpers.js';
import { createFirebaseReader } from '../src/firebase.js';
import fomu from '../../shared/fomu_core.js';
import smsCore from '../../shared/sms_core.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';
const HQ = 'hq@example.com';
const SEC = '-SecretaryW1abc';
const HT = '-HeadTeacherW2x';
const OLD = '-ExitedWorker99';
const Y = fomu.eatParts(Date.now()).y;          // worker records year (calendar)
const JY = fomu.joiningYear();                  // the joining year of forms made now
const PHONE = '0712345678';

async function world({ balance = 20 } = {}) {
  const w = await makeWorld();
  const staff = {
    [SEC]: { profile: { role: 'secretary', firstName: 'Sylvia', lastName: 'Test', fullNameUpper: 'SYLVIA TEST', phone: '0755111222', active: true, employmentStartDate: '2025-01-10' } },
    [HT]: { profile: { role: 'teacher', firstName: 'Head', lastName: 'Teacher', fullNameUpper: 'HEAD TEACHER', phone: '0755333444', active: true } },
    [OLD]: { profile: { role: 'secretary', fullNameUpper: 'GONE WORKER', phone: '0755999000', active: true, exitDate: '2025-06-01' } },
  };
  w.rtdb[`years/${Y}/workers`] = staff;
  for (const [id, v] of Object.entries(staff)) w.rtdb[`years/${Y}/workers/${id}`] = v;
  w.rtdb[`years/${Y}/teachers_config/${HT}`] = { teacherType: 'Head Teacher' };
  if (balance) {
    const r = await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: balance, note: 'test' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  return w;
}

async function pub(w, method, path, body, { ip = '10.1.1.1', type } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  let payload;
  if (body instanceof Uint8Array) { payload = body; headers['content-type'] = type || 'image/jpeg'; } else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers, body: payload }), w.env, { waitUntil() {} });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (_) { data = text; }
  return { status: res.status, data };
}
const office = (w, method, path, { email = ADMIN, body, desk } = {}) => {
  if (desk) {
    if (method === 'GET') return call(worker, w, method, `${path}${path.includes('?') ? '&' : '?'}desk=${encodeURIComponent(desk)}`);
    return call(worker, w, method, path, { body: { ...body, desk } });
  }
  return call(worker, w, method, path, { email, body });
};

const FULL = (over = {}) => ({
  classConfirmed: true,
  child: { first: 'Neema', last: 'Mollel', gender: 'F', dob: `${JY - 6}-03-04`, residence: 'Sokoni One', ...over.child },
  health: { has: 'no' },
  parent: { first: 'Anna', last: 'Mollel', relation: 'mama', age: '34', residence: 'Sokoni One', chairman: 'Bw. Lema' },
  choices: { transport: 'no', plan: 'monthly' },
  pledge: true,
});
const smsTexts = (w) => w.env.DB.rows("SELECT text, ref, status FROM messages WHERE ref LIKE 'fomu:%' ORDER BY created_at, rowid");
const smsCount = (w) => smsTexts(w).length;
const bal = (w) => w.env.DB.one("SELECT balance FROM wallets WHERE school_id = ? AND bucket = 'test'", SOC)?.balance ?? 0;

async function createForm(w, over = {}) {
  const r = await office(w, 'POST', '/fj/office/create', { body: { schoolId: SOC, cls: 'Class 1', childFirst: 'Neema', childLast: 'Mollel', phone: PHONE, ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.form;
}
async function fillAndSubmit(w, key, ref = 'NMB-778 899 001', data = FULL()) {
  for (const kind of ['child_photo']) {
    const up = await pub(w, 'POST', `/fj/file?k=${key}&kind=${kind}`, new Uint8Array([255, 216, 255, 1, 2, 3]));
    assert.equal(up.status, 200, JSON.stringify(up.data));
  }
  const save = await pub(w, 'POST', '/fj/save', { k: key, data });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  return pub(w, 'POST', '/fj/submit', { k: key, nmbRef: ref, paidDate: fomu.isoDay(Date.now()), data });
}

test('flow: office link SMS -> draft -> reference -> approval -> number -> Pakua SMS -> joined (phone deleted)', async () => {
  const w = await world();
  const f = await createForm(w);
  assert.equal(f.status, 'draft');
  assert.equal(f.year, JY);
  assert.equal(f.cls, 'Class 1');
  assert.equal(f.formNo, '', 'no number before approval');
  assert.deepEqual(f.helper, { name: 'SYLVIA TEST', phone: '0755111222' }, 'help contact read from worker records (exited secretary skipped)');
  let msgs = smsTexts(w);
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].text, new RegExp(`^Socrates School: Jaza fomu ya kujiunga ya NEEMA MOLLEL Darasa la 1 ${JY} hapa: somapv2i.com/fj/\\?k=${f.key}`));
  assert.equal(fomu.smsFor('link', { schoolId: SOC, first: 'Neema', last: 'Mollel', cls: 'Class 1', year: JY, key: f.key }).parts, 1);

  const view = await pub(w, 'GET', `/fj?k=${f.key}`);
  assert.equal(view.status, 200);
  assert.equal(view.data.form.phoneMasked, '0712***678');
  assert.equal(view.data.form.phone, undefined, 'parent page never gets the full phone');
  assert.equal(view.data.form.school.bank.accountNumber, '42810009574');

  const sub = await fillAndSubmit(w, f.key);
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  const locked = await pub(w, 'POST', '/fj/save', { k: f.key, data: FULL() });
  assert.equal(locked.status, 409, 'submitted form is read-only');

  const list = await office(w, 'GET', `/fj/office/list?school=${SOC}`);
  assert.equal(list.data.funnel.waiting, 1);
  assert.equal(list.data.forms[0].nmbRef, 'NMB-778 899 001');

  const ok = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve', approverName: 'Admin Test' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.formNo, `SOC-FJ-${JY}-0001`);
  msgs = smsTexts(w);
  assert.equal(msgs.length, 2);
  assert.match(msgs[1].text, new RegExp(`Fomu ya NEEMA MOLLEL \\(SOC-FJ-${JY}-0001\\) imethibitishwa. Pakua hapa: somapv2i.com/fj/\\?k=${f.key}`));
  assert.ok(msgs.every((m) => smsCore.countSmsParts(m.text).parts === 1), 'every SMS is one part');
  const again = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve' } });
  assert.equal(again.data.already, true, 'approving twice is harmless');
  assert.equal(smsCount(w), 2, 'no second Pakua SMS');

  const v2 = await pub(w, 'GET', `/fj?k=${f.key}`);
  assert.equal(v2.data.form.status, 'approved');
  assert.equal(v2.data.form.formNo, `SOC-FJ-${JY}-0001`);

  const joined = await office(w, 'POST', '/fj/office/joined', { body: { schoolId: SOC, id: f.id, studentKey: 'S123' } });
  assert.equal(joined.status, 200);
  const row = w.env.FOMU.one('SELECT status, phone, student_key FROM fj_forms WHERE id = ?', f.id);
  assert.deepEqual({ ...row }, { status: 'joined', phone: null, student_key: 'S123' });
});

test('rejection: reason + SMS, back to waiting for a reference, the same reference refused, a new one accepted', async () => {
  const w = await world();
  const f = await createForm(w);
  assert.equal((await fillAndSubmit(w, f.key, 'AB12345')).status, 200);
  const noReason = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'reject' } });
  assert.equal(noReason.status, 400);
  const rej = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'reject', note: 'Haionekani kwenye taarifa ya NMB' } });
  assert.equal(rej.status, 200, JSON.stringify(rej.data));
  const msgs = smsTexts(w);
  assert.match(msgs[msgs.length - 1].text, /haijaonekana NMB/);
  const v = await pub(w, 'GET', `/fj?k=${f.key}`);
  assert.equal(v.data.form.status, 'draft');
  assert.equal(v.data.form.nmbRef, '');
  assert.equal(v.data.form.returnNote, 'Haionekani kwenye taarifa ya NMB');
  const same = await pub(w, 'POST', '/fj/submit', { k: f.key, nmbRef: 'ab-12345', paidDate: fomu.isoDay(Date.now()), data: FULL() });
  assert.equal(same.status, 409);
  assert.equal(same.data.code, 'REF_REJECTED');
  const fixed = await pub(w, 'POST', '/fj/submit', { k: f.key, nmbRef: 'AB12346', paidDate: fomu.isoDay(Date.now()), data: FULL() });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.data));
  const ok = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve' } });
  assert.equal(ok.data.formNo, `SOC-FJ-${JY}-0001`, 'the number is only given at approval');
});

test('duplicates: same NMB reference twice, same child twice, office double form', async () => {
  const w = await world();
  const a = await createForm(w);
  const b = await createForm(w, { childFirst: 'Baraka', phone: '0754000111' });
  assert.equal((await fillAndSubmit(w, a.key, 'REF 555 001')).status, 200);
  const dupRef = await fillAndSubmit(w, b.key, 'ref-555-001', FULL({ child: { first: 'Baraka' } }));
  assert.equal(dupRef.status, 409);
  assert.equal(dupRef.data.code, 'REF_USED');
  assert.match(dupRef.data.message, /Piga Sylvia 0755111222/);

  const dupOffice = await office(w, 'POST', '/fj/office/create', { body: { schoolId: SOC, cls: 'Class 1', childFirst: 'NEEMA', childLast: 'mollel', phone: '255712345678' } });
  assert.equal(dupOffice.status, 409);
  assert.equal(dupOffice.data.code, 'CHILD_HAS_FORM');

  // Same child (same birthday + same phone + same name) on another form: no second joining fee.
  const c = await createForm(w, { childFirst: 'Neema', childLast: 'Joseph' });
  const twice = await fillAndSubmit(w, c.key, 'REF555002', FULL({ child: { first: 'Neema', last: 'Joseph' } }));
  assert.equal(twice.status, 409);
  assert.equal(twice.data.code, 'CHILD_HAS_FORM');
  assert.match(twice.data.message, /Hakuna haja ya kulipa tena/);
});

test('numbering: two approvals at the same moment never share a number', async () => {
  const w = await world();
  const forms = [];
  for (const [i, name] of ['Amani', 'Baraka', 'Chausiku', 'Daudi'].entries()) {
    const f = await createForm(w, { childFirst: name, phone: `07540001${i}0` });
    assert.equal((await fillAndSubmit(w, f.key, `REF90000${i}`, FULL({ child: { first: name } }))).status, 200);
    forms.push(f);
  }
  const res = await Promise.all(forms.map((f) => office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve' } })));
  const nos = res.map((r) => r.data.formNo).sort();
  assert.deepEqual(nos, [1, 2, 3, 4].map((n) => `SOC-FJ-${JY}-000${n}`));
  // The same form approved twice at once: one number only.
  const g = await createForm(w, { childFirst: 'Eliya', phone: '0754000199' });
  await fillAndSubmit(w, g.key, 'REF900099', FULL({ child: { first: 'Eliya' } }));
  const both = await Promise.all([1, 2].map(() => office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: g.id, action: 'approve' } })));
  assert.deepEqual(both.map((r) => r.data.formNo), [`SOC-FJ-${JY}-0005`, `SOC-FJ-${JY}-0005`]);
  assert.equal(w.env.FOMU.one('SELECT last FROM fj_counters WHERE school_id = ? AND year = ?', SOC, JY).last, 5);
});

test('approval is admin-only; the head teacher (desk) writes remarks; the secretary desk sees no health or full phone', async () => {
  const w = await world();
  const f = await createForm(w);
  await fillAndSubmit(w, f.key, 'REF7001', FULL());
  const deskApprove = await office(w, 'POST', '/fj/office/decide', { desk: SEC, body: { schoolId: SOC, id: f.id, action: 'approve' } });
  assert.equal(deskApprove.status, 403);
  const htApprove = await office(w, 'POST', '/fj/office/decide', { desk: HT, body: { schoolId: SOC, id: f.id, action: 'approve' } });
  assert.equal(htApprove.status, 403);
  const acct = await office(w, 'POST', '/fj/office/decide', { email: 'ht2@example.com', body: { schoolId: SOC, id: f.id, action: 'approve' } });
  assert.equal(acct.status, 403, 'Google head teacher cannot approve either');
  const early = await office(w, 'POST', '/fj/office/remark', { desk: HT, body: { schoolId: SOC, id: f.id, decision: 'kubaliwa', remark: 'Karibu' } });
  assert.equal(early.status, 409, 'remarks only after approval');
  await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve' } });
  const secRemark = await office(w, 'POST', '/fj/office/remark', { desk: SEC, body: { schoolId: SOC, id: f.id, decision: 'kubaliwa' } });
  assert.equal(secRemark.status, 403);
  const rm = await office(w, 'POST', '/fj/office/remark', { desk: HT, body: { schoolId: SOC, id: f.id, decision: 'kubaliwa', remark: 'Karibu Socrates' } });
  assert.equal(rm.status, 200, JSON.stringify(rm.data));
  const v = await pub(w, 'GET', `/fj?k=${f.key}`);
  assert.deepEqual({ d: v.data.form.head.decision, r: v.data.form.head.remark, n: v.data.form.head.name }, { d: 'kubaliwa', r: 'Karibu Socrates', n: 'HEAD TEACHER' });
  const deskList = await office(w, 'GET', `/fj/office/list?school=${SOC}`, { desk: SEC });
  assert.equal(deskList.status, 200, JSON.stringify(deskList.data));
  assert.equal(deskList.data.forms[0].phone, '0712***678');
  assert.equal(deskList.data.forms[0].data.health, undefined);
  assert.equal(deskList.data.canApprove, false);
  const gone = await office(w, 'GET', `/fj/office/list?school=${SOC}`, { desk: OLD });
  assert.equal(gone.status, 403, 'an exited worker has no desk');
  const nobody = await office(w, 'GET', `/fj/office/list?school=${SOC}`, { desk: '-NoSuchWorker1' });
  assert.equal(nobody.status, 403);
});

test('reminders: at most 2, only 09:00-18:00, never after a reference is entered', async () => {
  const w = await world();
  const f = await createForm(w);
  const g = await createForm(w, { childFirst: 'Baraka', phone: '0754000111' });
  const base = fomu.eatDayMs(JY, 1, 10) + 10 * 3600 * 1000; // 10:00 Tanzania time
  w.env.FOMU.sqlite.prepare('UPDATE fj_forms SET draft_at = ?, created_at = ?, expires_at = ?').run(base, base, base + 90 * 86400000);
  await fillAndSubmit(w, g.key, 'REF4400'); // g has a reference: never reminded
  const before = smsCount(w);
  const at = (h) => base + h * 3600 * 1000;
  assert.equal((await runFomu(w.env, at(47))).reminders, 0, 'not before 48 h');
  assert.equal((await runFomu(w.env, at(48 + 10))).reminders, 0, '20:00 is outside office hours');
  assert.equal((await runFomu(w.env, at(48 + 1))).reminders, 1, 'R1 at 48 h');
  assert.equal((await runFomu(w.env, at(48 + 1))).reminders, 0, 'not twice');
  assert.equal((await runFomu(w.env, at(48 + 1 + 24 * 5 - 1))).reminders, 0, 'R2 waits 5 days');
  assert.equal((await runFomu(w.env, at(48 + 1 + 24 * 5))).reminders, 1, 'R2');
  assert.equal((await runFomu(w.env, at(48 + 1 + 24 * 30))).reminders, 0, 'never a third');
  const texts = smsTexts(w).slice(before).map((m) => m.text);
  assert.equal(texts.length, 2);
  texts.forEach((t) => { assert.match(t, /bado haijalipiwa\. Lipa 10,000 NMB 42810009574/); assert.ok(t.includes(f.key)); });
});

test('shared link: start sends the personal link once; repeat goes to the phone on file; honeypot and rate limits', async () => {
  const w = await world();
  const open = await pub(w, 'GET', '/fj/open');
  assert.equal(open.status, 200);
  assert.equal(open.data.year, JY);
  assert.deepEqual(open.data.helper, { name: 'SYLVIA TEST', phone: '0755111222' });
  const body = { cls: 'Pre Unit', childFirst: 'zawadi', childLast: 'kweka', phone: '0688000111', referral: 'REF-AB12', ms: 20000 };
  const r1 = await pub(w, 'POST', '/fj/start', body);
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const row = w.env.FOMU.one('SELECT * FROM fj_forms');
  assert.equal(row.source, 'shared');
  assert.equal(row.cls, 'Pre Unit Class');
  assert.equal(row.year, JY);
  assert.equal(row.referral, 'REF-AB12');
  assert.equal(row.child_first, 'Zawadi');
  assert.equal(r1.data.key, undefined, 'the key only travels by SMS');
  const r2 = await pub(w, 'POST', '/fj/start', { ...body, phone: '+255 688 000 111' });
  assert.equal(r2.status, 200);
  assert.equal(w.env.FOMU.one('SELECT COUNT(*) AS n FROM fj_forms').n, 1, 'same child: no second form');
  assert.equal(smsCount(w), 2, 'link sent again to the same phone');
  const bot = await pub(w, 'POST', '/fj/start', { ...body, childFirst: 'Bot', hp: 'x' });
  assert.equal(bot.status, 200);
  assert.equal(w.env.FOMU.one('SELECT COUNT(*) AS n FROM fj_forms').n, 1, 'honeypot creates nothing');
  const fast = await pub(w, 'POST', '/fj/start', { ...body, childFirst: 'Fast', ms: 2000 });
  assert.equal(fast.status, 400);
  let last;
  for (let i = 0; i < 6; i++) last = await pub(w, 'POST', '/fj/start', { ...body, childFirst: `Mtoto${'abcdef'[i]}`, phone: `07680001${i}0` }, { ip: '10.9.9.9' });
  assert.equal(last.status, 429, 'at most 5 new forms an hour per IP');
  const st = w.env.FOMU.one('SELECT opens, starts FROM fj_stats');
  assert.equal(st.opens, 1);
});

test('wrong keys are rate-limited; files are draft-only and size-checked; data keeps only known fields', async () => {
  const w = await world();
  for (let i = 0; i < 20; i++) await pub(w, 'GET', '/fj?k=AAAAAAAAAAAAAA', undefined, { ip: '10.7.7.7' });
  const blocked = await pub(w, 'GET', '/fj?k=AAAAAAAAAAAAAA', undefined, { ip: '10.7.7.7' });
  assert.equal(blocked.status, 429);
  const f = await createForm(w);
  const big = await pub(w, 'POST', `/fj/file?k=${f.key}&kind=child_photo`, new Uint8Array(400001));
  assert.equal(big.status, 413);
  const pdfPhoto = await pub(w, 'POST', `/fj/file?k=${f.key}&kind=child_photo`, new Uint8Array([1]), { type: 'application/pdf' });
  assert.equal(pdfPhoto.status, 415);
  const clean = cleanData({ child: { first: 'A', evil: '<script>' }, office: { approverName: 'me' }, pledge: 'yes' });
  assert.equal(clean.child.evil, undefined);
  assert.equal(clean.office, undefined);
  assert.equal(clean.pledge, false);
  const incomplete = await pub(w, 'POST', '/fj/submit', { k: f.key, nmbRef: 'REF1234', paidDate: fomu.isoDay(Date.now()), data: { classConfirmed: true } });
  assert.equal(incomplete.status, 400);
  assert.equal(incomplete.data.code, 'INCOMPLETE');
  assert.ok(incomplete.data.missing.some((m) => m.label === 'Picha ya pasipoti ya mtoto'));
});

test('no SMS credit: office creation refused; a pending SMS waits and goes once credit arrives (never twice)', async () => {
  const w = await world({ balance: 0 });
  const r = await office(w, 'POST', '/fj/office/create', { body: { schoolId: SOC, cls: 'Class 3', childFirst: 'Juma', childLast: 'Ali', phone: PHONE } });
  assert.equal(r.status, 402);
  const assisted = await office(w, 'POST', '/fj/office/create', { body: { schoolId: SOC, cls: 'Class 3', childFirst: 'Juma', childLast: 'Ali', phone: PHONE, assisted: true } });
  assert.equal(assisted.status, 200, 'assisted mode sends no SMS');
  const id = assisted.data.form.id;
  w.env.FOMU.sqlite.prepare("UPDATE fj_forms SET sms_pending = 'link:1' WHERE id = ?").run(id);
  const held = await sendPending(w.env, id);
  assert.equal(held.held, 'INSUFFICIENT_BALANCE');
  await call(worker, w, 'POST', '/hq/wallet/adjust', { email: HQ, body: { schoolId: SOC, bucket: 'test', units: 3, note: 'top up' } });
  const out = await runFomu(w.env);
  assert.equal(out.retried, 1);
  assert.equal(smsCount(w), 1);
  assert.equal(bal(w), 2);
  await runFomu(w.env);
  assert.equal(smsCount(w), 1, 'never sent twice');
});

test('expiry: unpaid drafts are deleted, approved forms lose the phone and files', async () => {
  const w = await world();
  const a = await createForm(w);
  const b = await createForm(w, { childFirst: 'Baraka', phone: '0754000111' });
  await fillAndSubmit(w, b.key, 'REF8800', FULL({ child: { first: 'Baraka' } }));
  await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: b.id, action: 'approve' } });
  w.env.FOMU.sqlite.prepare('UPDATE fj_forms SET expires_at = 1').run();
  await runFomu(w.env);
  assert.equal(w.env.FOMU.one('SELECT COUNT(*) AS n FROM fj_forms WHERE id = ?', a.id).n, 0);
  const row = w.env.FOMU.one('SELECT status, phone FROM fj_forms WHERE id = ?', b.id);
  assert.deepEqual({ ...row }, { status: 'expired', phone: null });
  assert.equal(w.env.FOMU.one('SELECT COUNT(*) AS n FROM fj_files').n, 0);
  assert.equal((await pub(w, 'GET', `/fj?k=${b.key}`)).status, 404);
});

test('only switched-on schools; the Mawasiliano purpose "fomu" exists', async () => {
  const w = await world();
  const map = await office(w, 'POST', '/fj/office/create', { email: 'acct@example.com', body: { schoolId: 'mnyore-academy-dampo-map', cls: 'Class 1', childFirst: 'A', childLast: 'B', phone: PHONE } });
  assert.equal(map.status, 403);
  assert.equal(map.data.code, 'FOMU_OFF');
  const off = await pub(w, 'GET', '/fj/open?s=MAP');
  assert.equal(off.status, 404);
  const st = await call(worker, w, 'POST', '/campaigns/start', { email: ADMIN, body: { schoolId: SOC, purpose: 'fomu', estimatedRecipients: 1, estimatedUnits: 1 } });
  assert.equal(st.status, 200, JSON.stringify(st.data));
  assert.equal(w.env.DB.one('SELECT purpose FROM campaigns WHERE id = ?', st.data.campaignId).purpose, 'fomu');
});

// ------------------------------------------------------------------ Head of Finance alert + approvals.html access
const HF = '-HeadFinanceW3z';
async function submitAndWait(w, key, ref, data = FULL()) {
  // like fillAndSubmit, but waits for the work the Worker hands to ctx.waitUntil (the alert)
  const up = await pub(w, 'POST', `/fj/file?k=${key}&kind=child_photo`, new Uint8Array([255, 216, 255, 1, 2, 3]));
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal((await pub(w, 'POST', '/fj/save', { k: key, data })).status, 200);
  const later = [];
  const res = await worker.fetch(new Request('https://w.test/fj/submit', { method: 'POST', headers: { 'CF-Connecting-IP': '10.9.9.9', 'content-type': 'application/json' },
    body: JSON.stringify({ k: key, nmbRef: ref, paidDate: fomu.isoDay(Date.now()), data }) }), w.env, { waitUntil(p) { later.push(p); } });
  await Promise.all(later);
  return { status: res.status, data: await res.json() };
}
function addHeadFinance(w, profile = {}) {
  const v = { profile: { role: 'head_finance', fullNameUpper: 'REHEMA TEST', phone: '0755444555', active: true, ...profile } };
  w.rtdb[`years/${Y}/workers`] = { ...w.rtdb[`years/${Y}/workers`], [HF]: v };
  w.rtdb[`years/${Y}/workers/${HF}`] = v;
}
const finSms = (w) => w.env.DB.rows("SELECT msisdn, text, status FROM messages WHERE ref LIKE 'fomufin:%' ORDER BY created_at, rowid");
/** A Tanzania clock time today (the alert rules depend on the hour). */
const at = (h, min = 0, dayShift = 0) => { const q = fomu.eatParts(Date.now()); return fomu.eatDayMs(q.y, q.m, q.d) + dayShift * 86400000 + h * 3600000 + min * 60000; };
async function alertWorld() {
  const w = await world();
  addHeadFinance(w);
  w.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  // other modules waiting in approvals.html: 2 flat + 1 under a year, and the scoped copy repeats one of them
  w.rtdb.approvalsPending = { a1: { sourceModule: 'finance', amount: 50000 }, a2: { sourceModule: 'transport', amount: 30000 }, [String(Y)]: { b1: { sourceModule: 'financeconfig', studentName: 'X' } } };
  w.rtdb[`schools/${SOC}/approvalsPending`] = { a1: { sourceModule: 'finance', amount: 50000 } };
  return w;
}
async function newPaid(w, first, ref) {
  const f = await createForm(w, { childFirst: first, phone: '07' + String(Math.floor(10000000 + Math.random() * 89999999)) });
  const r = await submitAndWait(w, f.key, ref, FULL({ child: { first } }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return f;
}

test('Head of Finance alert: one short SMS with the child, the class and ALL approvals waiting, only when approvals.html can be opened', async () => {
  const w = await alertWorld();
  w.env.FOMU_NOW = at(10);
  const f = await createForm(w);
  const r = await submitAndWait(w, f.key, 'FT2634-0XKQ12');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sms = finSms(w);
  assert.equal(sms.length, 1);
  assert.equal(sms[0].msisdn, '255755444555');
  // 3 other approvals (a1 counted once) + this joining form = 4
  assert.equal(sms[0].text, 'Socrates School: Fomu ya kujiunga ya NEEMA MOLLEL Darasa la 1 imelipiwa. Idhini 4 zinasubiri: somapv2i.com/Todashboardhtml/approvals.html');
  assert.equal(smsCore.countSmsParts(sms[0].text).parts, 1);
  const view = await office(w, 'GET', `/fj/office/form?school=${SOC}&id=${f.id}`);
  assert.deepEqual({ status: view.data.form.data.financeAlert.status, sent: view.data.form.data.financeAlert.sent }, { status: 'SENT', sent: 1 });
  const parentView = await pub(w, 'GET', `/fj?k=${f.key}`);
  assert.equal(parentView.data.form.data.financeAlert, undefined, 'the parent never sees the alert note');
});

test('Head of Finance alert: no SMS without approvals.html access, and none to a head_finance who has left', async () => {
  const w = await world();
  w.env.FOMU_NOW = at(10);
  addHeadFinance(w);
  w.rtdb.users = { 'teacher@example_com': { role: 'teacher', schoolId: '' }, 'other@example_com': { role: 'admin', schoolId: 'mnyore-academy-dampo-map' } };
  const f = await createForm(w);
  assert.equal((await submitAndWait(w, f.key, 'REFA1234')).status, 200);
  assert.equal(finSms(w).length, 0, 'no admin login for this school: approvals.html cannot be opened');
  const view = await office(w, 'GET', `/fj/office/form?school=${SOC}&id=${f.id}`);
  assert.equal(view.data.form.data.financeAlert.status, 'NO_APPROVALS_ACCESS');

  const w2 = await world();
  w2.env.FOMU_NOW = at(10);
  addHeadFinance(w2, { exitDate: '2025-06-01' });
  w2.rtdb.users = { 'admin_socrates@example_com': { role: 'admin', schoolId: '' } };
  const f2 = await createForm(w2);
  assert.equal((await submitAndWait(w2, f2.key, 'REFB1234')).status, 200);
  assert.equal(finSms(w2).length, 0, 'a head_finance who has left gets nothing');
});

test('Head of Finance alert: batched per hour; the next SMS carries the new total', async () => {
  const w = await alertWorld();
  w.env.FOMU_NOW = at(10);
  await newPaid(w, 'Amani', 'REFC0001');
  assert.equal(finSms(w).length, 1);
  assert.match(finSms(w)[0].text, /Idhini 4 zinasubiri/);
  w.env.FOMU_NOW = at(10, 20);
  const f2 = await newPaid(w, 'Baraka', 'REFC0002');
  w.env.FOMU_NOW = at(10, 50);
  await newPaid(w, 'Cecilia', 'REFC0003');
  assert.equal(finSms(w).length, 1, 'within 60 minutes: no second SMS');
  const view = await office(w, 'GET', `/fj/office/form?school=${SOC}&id=${f2.id}`);
  assert.equal(view.data.form.data.financeAlert.status, 'HELD_BATCH');
  assert.equal((await runFomu(w.env, at(10, 55), createFirebaseReader(w.env))).financeAlerts, 0, 'still inside the hour');
  assert.equal(finSms(w).length, 1);
  assert.equal((await runFomu(w.env, at(11, 0), createFirebaseReader(w.env))).financeAlerts, 1, 'the hour is over: the cron sends one SMS');
  const sms = finSms(w);
  assert.equal(sms.length, 2);
  assert.equal(sms[1].text, 'Socrates School: Fomu ya kujiunga ya CECILIA MOLLEL Darasa la 1 imelipiwa. Idhini 6 zinasubiri: somapv2i.com/Todashboardhtml/approvals.html');
  assert.equal((await runFomu(w.env, at(11, 10), createFirebaseReader(w.env))).financeAlerts, 0, 'nothing more waiting: no repeat');
  assert.equal(finSms(w).length, 2);
});

test('Head of Finance alert: at most 6 a day per school; the 7th waits for the next morning', async () => {
  const w = await alertWorld();
  for (let i = 0; i < 7; i++) {
    w.env.FOMU_NOW = at(7 + 2 * i, i === 6 ? 59 : 0); // 07:00, 09:00 ... 17:00, then 19:59
    await newPaid(w, `Mtoto${'ABCDEFG'[i]}`, `REFD000${i}`);
  }
  assert.equal(finSms(w).length, 6, 'six alerts on the same day');
  const held = await flushFinance(w.env, createFirebaseReader(w.env), SOC, at(20, 59));
  assert.equal(held.status, 'HELD_DAILY_CAP');
  assert.equal(held.until, at(6, 0, 1));
  assert.equal((await runFomu(w.env, at(6, 5, 1), createFirebaseReader(w.env))).financeAlerts, 1, 'next morning at 06:00 the held alert goes');
  assert.equal(finSms(w).length, 7);
});

test('Head of Finance alert: nothing from 21:00 to 06:00; held alerts go at 06:00', async () => {
  const w = await alertWorld();
  w.env.FOMU_NOW = at(21, 30);
  const f = await newPaid(w, 'Usiku', 'REFE0001');
  assert.equal(finSms(w).length, 0, 'no SMS at night');
  const view = await office(w, 'GET', `/fj/office/form?school=${SOC}&id=${f.id}`);
  assert.equal(view.data.form.data.financeAlert.status, 'HELD_NIGHT');
  w.env.FOMU_NOW = at(2, 0, 1);
  await newPaid(w, 'Alfajiri', 'REFE0002');
  assert.equal((await runFomu(w.env, at(5, 50, 1), createFirebaseReader(w.env))).financeAlerts, 0, '05:50 is still night');
  assert.equal(finSms(w).length, 0);
  assert.equal((await runFomu(w.env, at(6, 0, 1), createFirebaseReader(w.env))).financeAlerts, 1, '06:00: one SMS for both forms');
  const sms = finSms(w);
  assert.equal(sms.length, 1);
  assert.equal(sms[0].text, 'Socrates School: Fomu ya kujiunga ya ALFAJIRI MOLLEL Darasa la 1 imelipiwa. Idhini 5 zinasubiri: somapv2i.com/Todashboardhtml/approvals.html');
  assert.equal(smsCore.countSmsParts(sms[0].text).parts, 1);
});

test('the approval SMS (PDF link) always reaches the parent, even after the daily per-phone cap', async () => {
  const w = await world();
  const f = await createForm(w);
  assert.equal((await fillAndSubmit(w, f.key)).status, 200);
  // the parent's phone already had 4 fomu SMS in the last 24 hours (other forms, resends)
  const msisdn = fomu.phoneOf(PHONE);
  for (let i = 0; i < 4; i++) {
    w.env.DB.sqlite.prepare(`INSERT INTO messages (id, campaign_id, chunk_index, item_index, school_id, bucket, msisdn, text, text_hash, ref, units_est, status, created_at, updated_at)
      VALUES (?, 'c', 0, ?, ?, 'test', ?, 't', 'h', ?, 1, 'queued', ?, ?)`).run('m' + i, i, SOC, msisdn, `fomu:other${i}:link`, Date.now(), Date.now());
  }
  const ok = await office(w, 'POST', '/fj/office/decide', { body: { schoolId: SOC, id: f.id, action: 'approve', approverName: 'Admin Test' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const pakua = smsTexts(w).filter((m) => m.ref === `fomu:${f.id}:approved`);
  assert.equal(pakua.length, 1, 'the Pakua SMS was sent');
  assert.match(pakua[0].text, /imethibitishwa\. Pakua hapa: somapv2i\.com\/fj\/\?k=/);
});
