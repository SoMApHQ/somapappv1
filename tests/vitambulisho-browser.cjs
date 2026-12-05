// Browser test for Mawasiliano → Vitambulisho: the REAL page markup + vitambulisho.js + the shared card
// design in headless Chrome, with an in-memory Firebase fixture and a fake SMS Worker (no SMS, no network
// writes). jsPDF and the QR library still come from cdnjs (like the live page), so this needs internet.
// Run: node tests/vitambulisho-browser.cjs        (CHROME_PATH=... to use another Chrome)
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const ROOT = path.join(__dirname, '..');

const SCHOOL = 'mnyore-academy-dampo-map';
const kid = (first, last, adm, cls, phone, photo) => ({ firstName: first, lastName: last, admissionNumber: adm, className: cls, primaryParentContact: phone, primaryParentName: `Mzazi ${last}`, passportPhotoUrl: photo || '' });
const fixture = {
  schools: {
    [SCHOOL]: {
      students: {
        a: kid('AMINA', 'JUMA', 'MAP-1', 'Class 2', '0712000001', '/images/somap-logo.png'),
        b: kid('BARAKA', 'JUMA', 'MAP-2', 'Class 4', '0712000001'),
        c: kid('CHAUSIKU', 'JUMA', 'MAP-3', 'Baby Class', '+255712000001'),
        d: kid('PISTORIOUS EMMANUEL', 'MARANDU', 'MAP-4', 'Class 5', '0767000002', '/__missing.jpg'),
        e: kid('UPENDO', 'KWEKA', 'MAP-5', 'Class 6', '0767000003'), // 2026 Class 7 -> graduated in 2027
        f: kid('ELIA', 'X', 'MAP-6', 'Class 1', 'CHUA'),
      },
      enrollments: { 2025: { a: { className: 'Class 1' }, b: { className: 'Class 3' }, c: { className: 'Baby Class' }, d: { className: 'Class 4' }, e: { className: 'Class 6' }, f: { className: 'Baby Class' } } },
      profile: { name: 'Mnyore Academy Dampo (MAP)', poBox: '14256', location: 'Dampo, Arusha', phone: '+255697177448' },
      graduation: { 2026: { students: { e: { admissionNo: 'MAP-5', class: 'Class 7' } } } },
    },
  },
};

const page = fs.readFileSync(path.join(ROOT, 'smshtml', 'vitambulisho.html'), 'utf8');
const style = page.slice(page.indexOf('<style>'), page.indexOf('</style>') + 8);
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('<script src="vitambulisho.js">'));
const harness = `<!doctype html><html lang="sw"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${style}
<script>
// ---- in-memory Firebase (read only) + school context
const DATA = ${JSON.stringify(fixture)};
const get = (p) => String(p).split('/').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), DATA);
window.firebase = { database: () => ({ ref: (p) => ({ once: async () => ({ val: () => get(p) ?? null, exists: () => get(p) != null }) }) }) };
window.SOMAP = { getSchoolId: () => '${SCHOOL}', getSchool: () => ({ id: '${SCHOOL}' }), adoptSchoolFromUrl() {} };
window.confirm = () => true;
window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m));
</script>
<script src="/shared/finance_math.js"></script>
<script src="/shared/year_roster.js"></script>
<script src="/shared/sms_core.js"></script>
<script src="/shared/vitambulisho_core.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js"></script>
<script src="/shared/student_idcard.js"></script>
<script src="/smshtml/sms-service.js"></script>
<script>
// ---- fake SMS Worker: records every stored PDF and every message; sends nothing
window.FAKE = { balance: 500, certs: [], sends: [] };
const realCreate = window.SomapSms.create;
window.SomapSms.create = () => ({
  me: async () => ({ ok: true, schoolName: 'Mnyore Academy Dampo (MAP)', belongs: true, role: 'admin', isHq: false, mode: 'sandbox', canSend: true,
    wallet: { balance: FAKE.balance }, sender: { senderId: 'UPDATE', schoolPrefixes: ['Mnyore Academy Dampo', 'Mnyore Academy Dampo (MAP)', 'MAP'] }, limits: { dailyLimit: 0, usedToday: 0 } }),
  listTemplates: async () => ({ templates: [] }),
  listCampaigns: async () => ({ campaigns: FAKE.sends.map((s, i) => ({ id: 'c' + i, purpose: s.purpose, name: s.name, mode: 'sandbox', created_at: Date.now(), sent_count: s.messages.length, failed_count: 0, units_used: s.messages.length })) }),
  listCerts: async () => ({ certs: FAKE.certs.filter((c) => !/test/.test(c.meta.batch)).map((c) => ({ key: c.key, views: 0 })) }),
  createCert: async (school, meta, bytes) => {
    const u8 = new Uint8Array(bytes);
    const prev = FAKE.certs.find((c) => c.meta.owner === meta.owner && c.meta.batch === meta.batch);
    const key = prev ? prev.key : 'K' + String(FAKE.certs.length).padStart(13, '0');
    FAKE.certs.push({ school, meta, key, size: u8.length, head: String.fromCharCode(...u8.slice(0, 5)), text: new TextDecoder('latin1').decode(u8) });
    return { ok: true, key };
  },
  sendAll: async ({ schoolId, purpose, name, messages }) => {
    FAKE.sends.push({ schoolId, purpose, name, messages });
    FAKE.balance -= messages.length;
    return { sent: messages.length, failed: 0, rejected: 0, notSent: 0, unitsUsed: messages.length, mode: 'sandbox', senderId: 'UPDATE', rows: messages.map((m) => ({ ...m, status: 'sent' })) };
  },
});
</script></head><body>${body}<script src="/smshtml/vitambulisho.js"></script></body></html>`;

async function main() {
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (u === '/__harness.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(harness); return; }
    const f = path.join(ROOT, u);
    if (u.startsWith('/') && !u.includes('..') && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.setHeader('Content-Type', { '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg' }[path.extname(f)] || 'application/octet-stream');
      res.end(fs.readFileSync(f));
      return;
    }
    res.statusCode = 404; res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'somap-vitambulisho-'));
  const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + path.join(out, 'profile'), 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let socket;
  try {
    const portFile = path.join(out, 'profile', 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    let id = 0; const pending = new Map(); const errors = [];
    socket.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 500));
      if (!m.id) return; const cb = pending.get(m.id); pending.delete(m.id); m.error ? cb.reject(new Error(JSON.stringify(m.error))) : cb.resolve(m.result);
    });
    const call = (method, params = {}, ms = 60000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('timeout ' + method)), ms); pending.set(++id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } }); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 120000); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800)); return r.result.value; };
    const until = async (expr, what) => { for (let i = 0; i < 300; i++) { if (await evaluate(expr)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('waited too long for ' + what); };
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1600, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/__harness.html` });
    await until("document.getElementById('app') && !document.getElementById('app').hidden", 'the page to load');

    // Who: 4 cards (Upendo graduated, Elia has no valid number), 2 phones; the Juma family = 1 link.
    const totals = await evaluate("[...document.querySelectorAll('#totals .stat .v')].map((e) => e.textContent)");
    assert.deepEqual(totals.slice(0, 3), ['4', '2', '1'], 'cards / phones / families with 2+');
    assert.equal(totals[4], '1', 'one child without a valid number');
    assert.match(await evaluate("document.getElementById('classChips').textContent"), /Class 3.*Class 6/s, '2027 classes');
    assert.doesNotMatch(await evaluate("document.getElementById('classChips').textContent"), /Class 7/, 'no 2027 Class 7 here');
    const sms = await evaluate("document.getElementById('smsPreview').textContent");
    assert.match(sms, /Mnyore Academy Dampo: Kitambulisho cha Pistorious 2027 kiko tayari: somapv2i\.com\/r\/\?k=/);
    assert.match(sms, /Vitambulisho 2027 vya Baraka, Amina na Chausiku/);

    // Preview: front + back drawn; a child with a photo that will not load still gets initials (no broken image).
    await evaluate("document.getElementById('pvSearch').value = 'PISTORIOUS'; document.getElementById('pvSearch').oninput(); document.querySelector('#pvList [data-adm]').click()");
    await until("document.querySelectorAll('#pvCards img').length === 2", 'the card preview');
    const sizes = await evaluate("Promise.all([...document.querySelectorAll('#pvCards img')].map((i) => i.decode().then(() => [i.naturalWidth, i.naturalHeight])))");
    assert.deepEqual(sizes, [[1011, 638], [1011, 638]], 'CR80 at 300 dpi');
    const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(out, 'page-1280.png'), Buffer.from(shot.data, 'base64'));

    // Jaribio (no SMS): counts + children without photos by name.
    await evaluate("document.getElementById('dryBtn').click()");
    await until("/Watoto|Kila mtoto/.test(document.getElementById('dryOut').textContent) && !document.getElementById('dryBtn').disabled", 'the dry run');
    const dry = await evaluate("document.getElementById('dryOut').textContent");
    assert.match(dry, /BARAKA JUMA/); assert.match(dry, /CHAUSIKU JUMA/); assert.match(dry, /PISTORIOUS EMMANUEL MARANDU.*picha haifunguki/s);
    assert.doesNotMatch(dry, /AMINA JUMA ·/, 'Amina has a working photo');
    assert.match(dry, /ELIA X/, 'no valid number listed');
    assert.equal(await evaluate('FAKE.sends.length'), 0, 'the dry run sends nothing');

    // Jaribu kwa namba yangu: ONE family stored (test batch), ONE SMS to 0686828732 only.
    await evaluate("document.getElementById('testBtn').click()");
    await until('FAKE.sends.length === 1', 'the test send');
    const t = await evaluate('({ certs: FAKE.certs.map((c) => c.meta), send: FAKE.sends[0] })');
    assert.equal(t.certs.length, 1);
    assert.equal(t.certs[0].batch, 'vitambulisho|2027|test');
    assert.ok(t.certs[0].until >= Date.UTC(2027, 0, 31, 20, 59, 59), 'until 31 Jan 2027 or later');
    assert.equal(t.send.purpose, 'vitambulisho');
    assert.deepEqual(t.send.messages.map((m) => m.phone), ['0686828732']);
    assert.match(t.send.messages[0].text, /k=K0000000000000 /);

    // Tuma: every family's PDF stored first, then one SMS per phone.
    await evaluate("document.querySelector('[data-scope=all]').click(); document.getElementById('sendBtn').click()");
    await until('FAKE.sends.length === 2', 'the send');
    const s = await evaluate('({ certs: FAKE.certs.filter((c) => c.meta.batch === "vitambulisho|2027").map((c) => ({ meta: c.meta, size: c.size, head: c.head, pages: (c.text.match(/\\/Type \\/Page\\b(?!s)/g) || []).length, box: (c.text.match(/\\/MediaBox \\[([^\\]]+)\\]/) || [])[1] })), send: FAKE.sends[1] })');
    assert.equal(s.certs.length, 2, 'two families stored');
    const juma = s.certs.find((c) => c.meta.owner === 'MAP-1,MAP-2,MAP-3');
    assert.ok(juma, 'owner = admission numbers, never the phone');
    assert.equal(juma.head, '%PDF-');
    assert.equal(juma.pages, 6, 'front + back for all three children');
    assert.equal(juma.meta.pages, 6);
    assert.match(juma.meta.filename, /^kitambulisho_/);
    const [x0, y0, w, h] = juma.box.trim().split(/\s+/).map(Number);
    assert.ok(Math.abs(w - 85.6 / 25.4 * 72) < 0.5 && Math.abs(h - 54 / 25.4 * 72) < 0.5, `card-size pages (${w} x ${h} pt)`);
    assert.equal(x0 + y0, 0);
    assert.deepEqual(s.send.messages.map((m) => m.phone).sort(), ['255712000001', '255767000002']);
    s.send.messages.forEach((m) => assert.ok(m.text.length <= 160 && /somapv2i\.com\/r\/\?k=K\d{13} /.test(m.text), m.text));
    assert.ok(s.certs.every((c) => c.size < 1800000), 'under the 1.8 MB upload cap');

    // A short balance refuses the whole send (nothing stored, nothing sent).
    await evaluate("FAKE.balance = 1; document.querySelector('[data-scope=all]').click()");
    await evaluate("(async () => { const before = FAKE.certs.length; document.getElementById('sendBtn').disabled = false; await document.getElementById('sendBtn').onclick(); window.__after = FAKE.certs.length - before; })()");
    assert.equal(await evaluate('FAKE.sends.length'), 2, 'no third send');
    assert.equal(await evaluate('window.__after'), 0, 'nothing stored either');
    assert.match(await evaluate('window.__alerts.join(" | ")'), /Salio halitoshi/);

    // Print sheets (studentlist "Download PDF For Bulk IDs"): 3 cards -> A4 fronts + mirrored backs.
    const sheet = await evaluate("(async () => { const b = await SomapIdCard.loadBrand({ schoolId: 'socrates-school' }); const d = await SomapIdCard.sheetPdf(['A B','C D','E F'].map((n, i) => SomapIdCard.card({ name: n, adm: 'X' + i, cls: 'Class 1' }, 2027)), b); return d.getNumberOfPages() + ' ' + d.internal.pageSize.getWidth().toFixed(0) + 'x' + d.internal.pageSize.getHeight().toFixed(0); })()");
    assert.equal(sheet, '2 210x297');

    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 1200, deviceScaleFactor: 2, mobile: true });
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'no sideways scrolling on a phone');
    const phone = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(out, 'page-390.png'), Buffer.from(phone.data, 'base64'));
    assert.deepEqual(errors, [], 'no page errors');
    console.log(JSON.stringify({ result: 'PASS', screenshots: out, familyPdfKB: Math.round(juma.size / 1024) }, null, 1));
    await call('Browser.close').catch(() => {});
  } finally { try { socket?.close(); } catch (_) { /* closed */ } child.kill(); server.close(); }
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
