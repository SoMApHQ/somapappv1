// Read-only snapshot of what finance.html shows for one school and year.
//
// The real finance.html runs in headless Chrome. Firebase is replaced by a fake
// that reads a FROZEN local copy of the live data (cache folder). On the first
// run the copy is fetched with plain REST GETs. Every write the page tries is
// recorded and never sent. So this tool never changes the live database.
//
// Usage:
//   node tests/finance-page-snapshot.cjs --root <repo dir> --cache <dir> --year 2026 --out <file.json>
//     [--school socrates-school] [--page finance.html]
//     [--auth <ID token>]  after the database lock: a logged-in staff user's Firebase ID token
//     [--eval <file.js>]  an expression run in the page once it is ready (for interaction tests)
//     [--now <ISO time>]  the page's clock. Default for a PAST year: 31 December of that year, noon. Without it the page's
//                         year memory (Todashboardhtml/yearContext.js) jumps to the current year and 2026 showed 2027.
//     [--trace <file.json>]  every database read: start (ms after start), duration, path, size
//     [--shot <file.png>] [--width 1280]  full-page screenshot once the page is ready
// Compare two outputs:
//   node tests/finance-page-snapshot.cjs --compare a.json b.json
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const DB_URL = 'https://somaptestt-default-rtdb.firebaseio.com';
const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : fallback; };

function compare(aFile, bFile) {
  const a = JSON.parse(fs.readFileSync(aFile, 'utf8'));
  const b = JSON.parse(fs.readFileSync(bFile, 'utf8'));
  const diffs = [];
  for (const [n, x] of [['first', a], ['second', b]]) if (x.page === 'finance.html' && x.shownYear !== x.year) diffs.push(`The ${n} file shows year ${x.shownYear || 'unknown'}, not ${x.year}: take it again`);
  for (const k of ['totalDue', 'totalCollected', 'totalOutstanding', 'students']) if (a.kpis[k] !== b.kpis[k]) diffs.push(`KPI ${k}: ${a.kpis[k]} -> ${b.kpis[k]}`);
  const classes = new Set([...Object.keys(a.byClass), ...Object.keys(b.byClass)]);
  for (const c of classes) if (JSON.stringify(a.byClass[c]) !== JSON.stringify(b.byClass[c])) diffs.push(`Class ${c}: ${JSON.stringify(a.byClass[c])} -> ${JSON.stringify(b.byClass[c])}`);
  const rowsA = new Map(a.rows.map((r) => [r.adm + '|' + r.name, r]));
  const rowsB = new Map(b.rows.map((r) => [r.adm + '|' + r.name, r]));
  for (const [k, r] of rowsA) { const s = rowsB.get(k); if (!s) diffs.push(`Row missing after: ${k}`); else if (JSON.stringify(r) !== JSON.stringify(s)) diffs.push(`Row ${k}: ${JSON.stringify(r)} -> ${JSON.stringify(s)}`); }
  for (const k of rowsB.keys()) if (!rowsA.has(k)) diffs.push(`Row new after: ${k}`);
  console.log(diffs.length ? diffs.join('\n') : `IDENTICAL: year ${a.year}, ${a.rows.length} rows, KPIs and ${classes.size} classes`);
  return diffs.length === 0;
}

const FAKE_FIREBASE = String.raw`(function(){
  if (window.firebase && window.firebase.__fake) return;
  const writes = window.__fbWrites = [];
  const cache = new Map();
  const clean = (p) => String(p || '').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  const copy = (v) => v === undefined ? null : JSON.parse(JSON.stringify(v));
  function load(p) {
    p = clean(p);
    if (!cache.has(p)) cache.set(p, fetch('/__db?path=' + encodeURIComponent(p)).then((r) => r.json()));
    return cache.get(p).then(copy);
  }
  let pushN = 0;
  const pushKey = () => '-HARNESS' + Date.now().toString(36) + (pushN++);
  function snap(key, value, ref) {
    return {
      key, ref,
      val: () => copy(value),
      exportVal: () => copy(value),
      exists: () => value !== null && value !== undefined,
      numChildren: () => (value && typeof value === 'object') ? Object.keys(value).length : 0,
      hasChild: (k) => !!(value && typeof value === 'object' && value[k] !== undefined),
      hasChildren: () => !!(value && typeof value === 'object' && Object.keys(value).length),
      child: (k) => { let v = value; for (const part of clean(k).split('/')) v = (v && typeof v === 'object') ? v[part] : undefined; return snap(clean(k).split('/').pop(), v === undefined ? null : v, ref ? ref.child(k) : null); },
      forEach: (cb) => { if (!value || typeof value !== 'object') return false; for (const [k, v] of Object.entries(value)) { if (cb(snap(k, v, ref ? ref.child(k) : null)) === true) return true; } return false; },
    };
  }
  function makeRef(p, q) {
    p = clean(p);
    q = q || [];
    const key = p ? p.split('/').pop() : null;
    const apply = (v) => {
      if (!q.length || !v || typeof v !== 'object') return v;
      let entries = Object.entries(v);
      let orderChild = null;
      for (const op of q) {
        if (op[0] === 'orderByChild') orderChild = op[1];
        if (op[0] === 'equalTo') entries = entries.filter(([k, x]) => (orderChild ? (x && x[orderChild]) : k) === op[1]);
        if (op[0] === 'startAt') entries = entries.filter(([k, x]) => (orderChild ? (x && x[orderChild]) : k) >= op[1]);
        if (op[0] === 'endAt') entries = entries.filter(([k, x]) => (orderChild ? (x && x[orderChild]) : k) <= op[1]);
        if (op[0] === 'limitToLast') entries = entries.slice(-op[1]);
        if (op[0] === 'limitToFirst') entries = entries.slice(0, op[1]);
      }
      return Object.fromEntries(entries);
    };
    const ref = {
      key, toString: () => '${DB_URL}/' + p,
      get parent() { return makeRef(p.split('/').slice(0, -1).join('/')); },
      get root() { return makeRef(''); },
      child: (c) => makeRef(p ? p + '/' + clean(c) : clean(c)),
      once: async (ev, cb) => { const v = apply(await load(p)); const s = snap(key, v, ref); if (typeof cb === 'function') cb(s); return s; },
      get: async () => snap(key, apply(await load(p)), ref),
      on: (ev, cb) => { if (ev === 'value') load(p).then((v) => cb(snap(key, apply(v), ref))); return cb; },
      off: () => {},
      orderByChild: (c) => makeRef(p, q.concat([['orderByChild', c]])),
      orderByKey: () => makeRef(p, q.concat([['orderByKey']])),
      orderByValue: () => makeRef(p, q.concat([['orderByValue']])),
      equalTo: (v) => makeRef(p, q.concat([['equalTo', v]])),
      startAt: (v) => makeRef(p, q.concat([['startAt', v]])),
      endAt: (v) => makeRef(p, q.concat([['endAt', v]])),
      limitToLast: (n) => makeRef(p, q.concat([['limitToLast', n]])),
      limitToFirst: (n) => makeRef(p, q.concat([['limitToFirst', n]])),
      set: async (v) => { writes.push({ op: 'set', path: p, value: v }); },
      update: async (v) => { writes.push({ op: 'update', path: p, value: v }); },
      remove: async () => { writes.push({ op: 'remove', path: p }); },
      transaction: async (fn) => { const v = fn(await load(p)); writes.push({ op: 'transaction', path: p, value: v }); return { committed: v !== undefined, snapshot: snap(key, v, ref) }; },
      push: (v) => { const r = makeRef(p + '/' + pushKey()); if (v !== undefined) { writes.push({ op: 'push', path: r.toString(), value: v }); } const pr = Promise.resolve(r); r.then = pr.then.bind(pr); return r; },
      onDisconnect: () => ({ set: async () => {}, update: async () => {}, remove: async () => {}, cancel: async () => {} }),
    };
    return ref;
  }
  const dbObj = { ref: (p) => makeRef(p || ''), refFromURL: (u) => makeRef(String(u).replace(/^https?:\/\/[^/]+\/?/, '')), goOffline() {}, goOnline() {} };
  const user = { email: 'harness@local.test', uid: 'harness', getIdToken: async () => 'x' };
  const authObj = { currentUser: user, onAuthStateChanged: (cb) => { setTimeout(() => cb(user), 0); return () => {}; }, signOut: async () => {}, setPersistence: async () => {} };
  const database = () => dbObj;
  database.ServerValue = { TIMESTAMP: { '.sv': 'timestamp' }, increment: (n) => ({ '.sv': { increment: n } }) };
  const auth = () => authObj;
  auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session' } };
  const apps = [];
  window.firebase = {
    __fake: true, apps,
    initializeApp: (cfg) => { const a = { options: cfg, name: '[DEFAULT]' }; apps.push(a); return a; },
    app: () => apps[0], database, auth,
    storage: () => ({ ref: () => ({ child: () => ({}) }) }),
    analytics: () => ({ logEvent() {} }),
    messaging: () => ({}),
  };
})();`;

function startServer(root, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const fetched = { live: 0, cached: 0 };
  const trace = fetched.trace = [];
  const t0 = Date.now();
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/__db') {
        const p = String(url.searchParams.get('path') || '');
        const started = Date.now();
        res.on('finish', () => trace.push({ at: started - t0, abs: started, ms: Date.now() - started, path: p, bytes: Number(res.getHeader('Content-Length') || 0) || res.__bytes || 0 }));
        const file = path.join(cacheDir, (p ? encodeURIComponent(p) : '__root__') + '.json');
        if (!fs.existsSync(file)) {
          if (!p) throw new Error('refusing to read the whole database');
          // A path inside a branch that is already in the copy is read from the copy (keeps what-if edits).
          const parts = p.split('/');
          for (let i = parts.length - 1; i > 0; i--) {
            const anc = path.join(cacheDir, encodeURIComponent(parts.slice(0, i).join('/')) + '.json');
            if (!fs.existsSync(anc)) continue;
            let v = JSON.parse(fs.readFileSync(anc, 'utf8'));
            for (const k of parts.slice(i)) v = v && typeof v === 'object' ? v[k] : undefined;
            fetched.cached++;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(v === undefined ? null : v));
            return;
          }
          // After the database lock: --auth <Firebase ID token of a logged-in staff user> (read-only use).
          const auth = arg('auth') || process.env.SOMAP_ID_TOKEN || '';
          const r = await fetch(`${DB_URL}/${p.split('/').map(encodeURIComponent).join('/')}.json${auth ? '?auth=' + encodeURIComponent(auth) : ''}`);
          if (!r.ok) throw new Error('GET ' + p + ' ' + r.status);
          fs.writeFileSync(file, await r.text());
          fetched.live++;
        } else fetched.cached++;
        res.setHeader('Content-Type', 'application/json');
        const body = fs.readFileSync(file); res.__bytes = body.length;
        res.end(body);
        return;
      }
      if (url.pathname === '/__blank') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>blank</title>'); return; }
      if (url.pathname === '/__fakefb.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(FAKE_FIREBASE); return; }
      let file = path.join(root, decodeURIComponent(url.pathname));
      if (!file.startsWith(path.resolve(root))) { res.statusCode = 403; res.end(); return; }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
      let body = fs.readFileSync(file);
      const ext = path.extname(file).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
      res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
      if (ext === '.html') {
        let html = body.toString('utf8');
        // Real Firebase SDK -> the read-only fake. Other Firebase modules are dropped.
        html = html.replace(/<script[^>]+src="https:\/\/www\.gstatic\.com\/firebasejs\/[^"]*app-compat\.js"[^>]*><\/script>/g, '<script src="/__fakefb.js"></script>');
        // Never let a test page reach the live SMS Worker.
        html = html.replace('<head>', '<head><script>window.SOMAP_SMS_WORKER_URL = "http://127.0.0.1:9";</script>');
        html = html.replace(/<script[^>]+src="https:\/\/www\.gstatic\.com\/firebasejs\/[^"]*"[^>]*><\/script>/g, '');
        body = Buffer.from(html, 'utf8');
      }
      res.end(body);
    } catch (err) { res.statusCode = 500; res.end(String(err && err.message || err)); }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, fetched })));
}

async function snapshot() {
  const root = path.resolve(arg('root', process.cwd()));
  const cacheDir = path.resolve(arg('cache'));
  const year = String(arg('year', '2026'));
  const school = arg('school', 'socrates-school');
  const page = arg('page', 'finance.html');
  const out = arg('out');
  const eatYear = new Date(Date.now() + 3 * 3600 * 1000).getUTCFullYear();
  const clockAt = arg('now') ? Date.parse(arg('now')) : Number(year) < eatYear ? Date.parse(`${year}-12-31T12:00:00+03:00`) : 0;
  const { server, fetched } = await startServer(root, cacheDir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'somap-finance-snap-'));
  const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1280,900', '--remote-debugging-port=0', '--user-data-dir=' + path.join(tmp, 'profile'), 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let socket;
  try {
    const portFile = path.join(tmp, 'profile', 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    let id = 0; const pending = new Map(); const logs = [];
    socket.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
      if (m.method === 'Page.javascriptDialogOpening') { logs.push('DIALOG ' + m.params.message); socket.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); }
      if (!m.id) return; const cb = pending.get(m.id); if (!cb) return; pending.delete(m.id); m.error ? cb.reject(new Error(JSON.stringify(m.error))) : cb.resolve(m.result);
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    await call('Page.enable'); await call('Runtime.enable');
    if (clockAt) await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const R = Date; const off = ${clockAt} - R.now(); function D(...a) { if (!new.target) return new R(R.now() + off).toString(); return a.length ? new R(...a) : new R(R.now() + off); } D.prototype = R.prototype; D.now = () => R.now() + off; D.parse = R.parse; D.UTC = R.UTC; window.Date = D; })();` });
    const base = `http://127.0.0.1:${server.address().port}`;
    await call('Page.navigate', { url: base + '/__blank' });
    for (let i = 0; i < 100 && !String(await evaluate('location.href')).startsWith(base); i++) await new Promise((r) => setTimeout(r, 100));
    await evaluate(`localStorage.setItem('somap.currentSchoolId', ${JSON.stringify(school)});
      localStorage.setItem('somap.currentSchool', JSON.stringify({ id: ${JSON.stringify(school)}, name: 'Socrates School' }));
      localStorage.setItem('role', 'admin'); sessionStorage.setItem('role', 'admin'); sessionStorage.setItem('somap_role', 'admin');
      sessionStorage.setItem('somap_selected_year', ${JSON.stringify(year)}); localStorage.setItem('somap_selected_year', ${JSON.stringify(year)}); true`);
    await call('Page.navigate', { url: `${base}/${page}${page.includes('?') ? '&' : '?'}year=${year}` });
    // Wait until the table is rendered and nothing has changed for 6 seconds.
    const read = `(() => {
      const rows = [...document.querySelectorAll('#financeTable tbody tr')].filter((tr) => tr.children.length >= 10).map((tr) => {
        const t = [...tr.children].map((td) => td.innerText.replace(/\\s+/g, ' ').trim());
        return { adm: t[1], name: t[2], cls: t[3], fee: t[4], plan: t[5], paid: t[6], balance: t[7], debt: t[8] };
      });
      const k = (id) => { const el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return { rows, kpis: { totalDue: k('totalDue'), totalCollected: k('totalCollected'), totalOutstanding: k('totalOutstanding'), students: k('financeStudentCount') }, shownYear: String((document.querySelector('[data-somap-year-select]') || {}).value || ''), url: location.href };
    })()`;
    let last = '', stableSince = 0, state;
    const started = Date.now();
    while (Date.now() - started < 240000) {
      await new Promise((r) => setTimeout(r, 1000));
      state = await evaluate(read);
      const sig = JSON.stringify(state);
      if ((state.rows.length || page !== 'finance.html') && sig === last) { if (!stableSince) stableSince = Date.now(); if (Date.now() - stableSince >= 6000) break; }
      else { stableSince = 0; last = sig; }
    }
    if (page === 'finance.html' && state.shownYear && state.shownYear !== year) throw new Error(`asked for ${year} but the page shows ${state.shownYear}`);
    const evalFile = arg('eval');
    const evalResult = evalFile ? await evaluate(fs.readFileSync(evalFile, 'utf8')) : undefined;
    const shot = arg('shot');
    if (shot) {
      await call('Emulation.setDeviceMetricsOverride', { width: Number(arg('width', 1280)), height: 900, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 800));
      const m = await call('Page.getLayoutMetrics');
      const size = m.cssContentSize || m.contentSize;
      const w = Math.max(1, Math.ceil(size.width)); const h = Math.max(1, Math.min(16000, Math.ceil(size.height)));
      const png = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
      fs.writeFileSync(shot, Buffer.from(png.data, 'base64'));
    }
    const traceFile = arg('trace');
    if (traceFile) fs.writeFileSync(traceFile, JSON.stringify(fetched.trace, null, 1));
    const writes = await evaluate('JSON.stringify(window.__fbWrites || [])');
    const num = (s) => Number(String(s || '').split(/Total Due|Carry/)[0].replace(/[^\d.-]/g, '')) || 0;
    const byClass = {};
    for (const r of state.rows) {
      const c = byClass[r.cls] || (byClass[r.cls] = { students: 0, fee: 0, paid: 0, balance: 0 });
      c.students++; c.fee += num(r.fee.includes('Total Due') ? r.fee.split('Total Due (incl. CF):')[1] : r.fee); c.paid += num(r.paid); c.balance += num(r.balance);
    }
    const result = { evalResult, shownYear: state.shownYear, clock: clockAt ? new Date(clockAt).toISOString() : 'now', year, school, page, takenAt: new Date().toISOString(), root, kpis: state.kpis, byClass, rows: state.rows, blockedWrites: JSON.parse(writes), logs: logs.slice(0, 40), data: fetched };
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 1));
    console.log(JSON.stringify({ evalResult: arg('eval') && String(evalResult).length > 2000 ? 'in the --out file' : evalResult, shownYear: state.shownYear, clock: result.clock, kpis: result.kpis, rows: result.rows.length, classes: Object.keys(byClass).length, blockedWrites: result.blockedWrites.map((w) => w.op + ' ' + w.path), data: fetched, errors: logs.filter((l) => l.startsWith('EXC')).slice(0, 5) }, null, 1));
    await call('Browser.close').catch(() => {});
  } finally {
    socket?.close(); child.kill(); server.close();
    // Remove this run's temporary Chrome profile (they are large; never leave them behind).
    await new Promise((r) => setTimeout(r, 800));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (_) { /* ignore */ }
  }
}

if (args.includes('--compare')) { const i = args.indexOf('--compare'); process.exitCode = compare(args[i + 1], args[i + 2]) ? 0 : 1; }
else snapshot().catch((err) => { console.error(err); process.exitCode = 1; });
