/*
 * SoMAp "Fomu ya Kujiunga" — office widget (one code path for every office page).
 *
 *   SomapFomuOffice.mount(el, {
 *     schoolId,                       // explicit school, never the ambient current-school
 *     auth: { google: true } | { desk: workerId },
 *     view: 'full' | 'approvals' | 'admission',
 *     workingYear,                    // admission: "Jiunge sasa" only when it equals the form year (from 1 Jan)
 *     onApproved: async (form) => {}, // approvals.html: writes the Firebase waiting record
 *     onJoin: async (form, files) => {}, // admission.html: opens Student Registration pre-filled
 *   });
 *   SomapFomuOffice.counts({ schoolId, auth }) -> funnel (for dashboard cards)
 *
 * Talks to the SMS Worker (/fj/office/*). Needs SomapFomuCore; the PDF needs SomapFomuPdf.
 */
(function (root) {
  'use strict';
  const WORKER = (root.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev').replace(/\/+$/, '');
  const ME = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || '';
  const CREST = ME ? new URL('../ada/crest.jpg', ME).href : '../ada/crest.jpg';
  const C = () => root.SomapFomuCore;
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUS = { draft: ['Rasimu — haijalipiwa', '#8a6d1d', '#fbf1d6'], submitted: ['Inasubiri uthibitisho', '#1d4291', '#e8eefb'], approved: ['Imethibitishwa', '#13795b', '#e3f4ec'], joined: ['Amejiunga', '#0a1a3f', '#e6e9f2'], expired: ['Imeisha muda', '#6b7280', '#f1f1f1'] };

  /** The PDF maker (and the fee rules it reads), loaded here when the page did not include it. */
  function script(src, ready) {
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const e = document.createElement('script'); e.src = src; e.async = false;
      e.onload = () => resolve(); e.onerror = () => reject(new Error('PDF haijapakiwa. Jaribu tena.'));
      document.head.appendChild(e);
    });
  }
  async function pdfMaker() {
    if (root.SomapFomuPdf) return;
    const at = (f) => (ME ? new URL(f, ME).href : '../shared/' + f);
    await Promise.all([script(at('ada_fees.js'), () => Boolean(root.SomapAdaFees)), script(at('ada_core.js'), () => Boolean(root.SomapAdaCore))]);
    await script(at('fomu_pdf.js'), () => Boolean(root.SomapFomuPdf));
  }

  // ------------------------------------------------------------------ network
  async function token() {
    const auth = root.firebase && root.firebase.auth ? root.firebase.auth() : null;
    if (!auth) throw new Error('Ingia (login) kwanza.');
    const user = auth.currentUser || await new Promise((resolve) => {
      const t = setTimeout(() => { off(); resolve(null); }, 8000);
      const off = auth.onAuthStateChanged((u) => { if (u) { clearTimeout(t); off(); resolve(u); } });
    });
    if (!user) throw new Error('Tafadhali ingia (login) tena.');
    return user.getIdToken();
  }
  function client(opts) {
    const desk = opts.auth && opts.auth.desk ? String(opts.auth.desk) : '';
    async function req(method, path, body, asBlob) {
      const headers = {};
      let url = WORKER + path;
      if (desk) {
        if (method === 'GET') url += (url.includes('?') ? '&' : '?') + 'desk=' + encodeURIComponent(desk);
        else body = { ...(body || {}), desk };
      } else headers.authorization = 'Bearer ' + await token();
      if (body) headers['content-type'] = 'application/json';
      const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
      if (asBlob) { if (!r.ok) return null; return r.blob(); }
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.ok === false) { const e = new Error(data.message || `Hitilafu (${r.status})`); e.code = data.code; e.data = data; throw e; }
      return data;
    }
    const q = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return {
      list: (year) => req('GET', `/fj/office/list?${q({ school: opts.schoolId, year })}`),
      form: (id) => req('GET', `/fj/office/form?${q({ school: opts.schoolId, id })}`),
      file: (id, kind) => req('GET', `/fj/office/file?${q({ school: opts.schoolId, id, kind })}`, null, true),
      create: (b) => req('POST', '/fj/office/create', { schoolId: opts.schoolId, ...b }),
      decide: (b) => req('POST', '/fj/office/decide', { schoolId: opts.schoolId, ...b }),
      remark: (b) => req('POST', '/fj/office/remark', { schoolId: opts.schoolId, ...b }),
      joined: (b) => req('POST', '/fj/office/joined', { schoolId: opts.schoolId, ...b }),
      resend: (b) => req('POST', '/fj/office/resend', { schoolId: opts.schoolId, ...b }),
    };
  }
  const blobToDataUrl = (b) => new Promise((res) => { if (!b) { res(null); return; } const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(b); });
  let crestCache = null;
  function crest() {
    if (crestCache) return crestCache;
    crestCache = new Promise((resolve) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => { try { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); resolve({ url: c.toDataURL('image/jpeg', 0.92), w: c.width, h: c.height }); } catch (_) { resolve(null); } };
      img.onerror = () => resolve(null); img.src = CREST;
    });
    return crestCache;
  }

  // ------------------------------------------------------------------ styles (scoped)
  function css() {
    if (document.getElementById('fjoCss')) return;
    const s = document.createElement('style'); s.id = 'fjoCss';
    s.textContent = `
.fjo{--n:#0a1a3f;--n2:#13306b;--g:#c99a2e;--g2:#e9c46a;--gs:#fbf1d6;--ink:#18213a;--mu:#5d6680;--ln:#e7e0cf;font:15px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);background:#fff;border-radius:18px;border:1px solid rgba(201,154,46,.3);box-shadow:0 10px 30px rgba(10,26,63,.12);overflow:hidden;text-align:left}
.fjo *{box-sizing:border-box}.fjo-h{background:linear-gradient(140deg,var(--n),var(--n2));color:#fff;padding:14px 16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.fjo-h h3{margin:0;font:700 18px Georgia,serif;color:#fff}.fjo-h .yr{background:var(--g2);color:var(--n);font-weight:800;border-radius:999px;padding:3px 11px;font-size:13px}
.fjo-h .sp{flex:1}.fjo-b{padding:14px 16px}.fjo-funnel{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:8px;margin-bottom:12px}
.fjo-funnel div{background:#f7f4ec;border-radius:12px;padding:8px 10px}.fjo-funnel b{display:block;font:700 20px Georgia,serif;color:var(--n)}.fjo-funnel small{color:var(--mu);font-size:12px}
.fjo-btn{border:0;border-radius:11px;padding:9px 14px;font:700 14px inherit;font-family:inherit;cursor:pointer;background:var(--n);color:#fff}.fjo-btn.g{background:linear-gradient(120deg,var(--g),#b5871f)}
.fjo-btn.o{background:#fff;color:var(--n);border:1.5px solid var(--n)}.fjo-btn.r{background:#a3291f}.fjo-btn.ok{background:#13795b}.fjo-btn:disabled{opacity:.5;cursor:default}
.fjo-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px}.fjo-tabs button{border:1px solid var(--ln);background:#fff;border-radius:999px;padding:5px 11px;font:600 13px inherit;font-family:inherit;cursor:pointer;color:var(--mu)}.fjo-tabs button.on{background:var(--n);color:#fff;border-color:var(--n)}
.fjo-row{display:flex;gap:10px;align-items:center;padding:10px 4px;border-bottom:1px dashed var(--ln);cursor:pointer}.fjo-row:hover{background:#fbf9f3}.fjo-row .m{flex:1;min-width:0}.fjo-row .m b{display:block;color:var(--n)}.fjo-row .m small{color:var(--mu)}
.fjo-cls{font:700 14px Georgia,serif;color:var(--n);background:var(--gs);border-radius:10px;padding:4px 9px;white-space:nowrap}.fjo-st{font-size:12px;font-weight:700;border-radius:999px;padding:3px 9px;white-space:nowrap}
.fjo-new{background:#f7f4ec;border-radius:14px;padding:12px;margin-bottom:12px}.fjo-new .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.fjo label{display:block;font-weight:700;font-size:13px;color:var(--n);margin:6px 0 3px}.fjo input,.fjo select,.fjo textarea{width:100%;font:15px inherit;font-family:inherit;padding:9px 10px;border-radius:10px;border:1.5px solid var(--ln);background:#fff;color:var(--ink)}
.fjo-big{display:flex;gap:8px;margin:10px 0}.fjo-big div{flex:1;background:linear-gradient(140deg,var(--n),var(--n2));color:#fff;border-radius:12px;padding:8px 12px}.fjo-big small{display:block;color:var(--g2);font-size:11px;letter-spacing:.1em;text-transform:uppercase}.fjo-big b{font:700 19px Georgia,serif}
.fjo-msg{margin-top:8px;font-size:13.5px;font-weight:600}.fjo-msg.bad{color:#a3291f}.fjo-msg.good{color:#13795b}.fjo-empty{color:var(--mu);text-align:center;padding:18px}
.fjo-modal{position:fixed;inset:0;background:rgba(10,26,63,.55);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:16px}
.fjo-modal .in{background:#fff;border-radius:18px;max-width:720px;width:100%;margin:auto;overflow:hidden}.fjo-kv{display:grid;grid-template-columns:150px 1fr;gap:4px 10px;font-size:14px}.fjo-kv span{color:var(--mu)}
.fjo-ph{display:flex;gap:10px;margin:10px 0}.fjo-ph img{width:84px;height:104px;object-fit:cover;border-radius:10px;border:2px solid var(--g2)}.fjo-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.fjo-warn{background:#fbe9e7;color:#a3291f;border-radius:10px;padding:8px 10px;font-weight:600;font-size:13.5px;margin:8px 0}
@media(max-width:520px){.fjo-kv{grid-template-columns:1fr}.fjo-kv span{margin-top:6px}.fjo-row{flex-wrap:wrap;align-items:flex-start}.fjo-row .m{order:3;flex:1 0 100%}.fjo-row .fjo-st{margin-left:auto}.fjo-row [data-join]{order:4}}`;
    document.head.appendChild(s);
  }

  // ------------------------------------------------------------------ widget
  function mount(el, opts) {
    css();
    const api = client(opts);
    const view = opts.view || 'full';
    const st = { data: null, tab: view === 'approvals' ? 'submitted' : view === 'admission' ? 'approved' : 'all', year: opts.year || C().joiningYear() };
    el.innerHTML = `<div class="fjo"><div class="fjo-h"><h3>Fomu ya Kujiunga</h3><span class="yr" data-yr></span><span class="sp"></span><button class="fjo-btn o" data-reload type="button" style="background:transparent;color:#fff;border-color:rgba(255,255,255,.5)">↻</button></div><div class="fjo-b" data-body><div class="fjo-empty">Inapakia…</div></div></div>`;
    const body = el.querySelector('[data-body]');
    el.querySelector('[data-reload]').onclick = () => load();

    async function load() {
      try {
        const years = view === 'admission' ? Array.from(new Set([Number(opts.workingYear) || st.year, (Number(opts.workingYear) || st.year) + 1])) : [st.year];
        const lists = await Promise.all(years.map((y) => api.list(y)));
        st.data = { ...lists[0], forms: lists.flatMap((l) => l.forms) };
        render();
      } catch (err) { body.innerHTML = `<div class="fjo-empty">${esc(err.message)}</div>`; }
    }
    function render() {
      const d = st.data;
      el.querySelector('[data-yr]').textContent = view === 'admission' ? 'Wamelipia fomu' : String(d.year);
      const f = d.funnel;
      const filt = (x) => (st.tab === 'all' ? true : x.status === st.tab);
      const rows = d.forms.filter(filt);
      const tabs = view === 'full' ? `<div class="fjo-tabs">${[['all', 'Zote'], ['draft', 'Rasimu'], ['submitted', 'Zinasubiri'], ['approved', 'Zimethibitishwa'], ['joined', 'Wamejiunga']].map(([k, l]) => `<button type="button" data-tab="${k}" class="${st.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : '';
      const funnel = view === 'full' ? `<div class="fjo-funnel">${[['Wamefungua kiungo', f.opens], ['Wameanza', f.starts], ['Rasimu', f.drafts], ['Zinasubiri', f.waiting], ['Zimethibitishwa', f.approved], ['Wamejiunga', f.joined]].map(([l, n]) => `<div><b>${n}</b><small>${l}</small></div>`).join('')}</div>${d.wallet ? `<div class="fjo-msg">Salio la SMS: <b>${d.wallet.balance}</b> (${esc(d.wallet.mode)})</div>` : ''}` : '';
      const create = view === 'full' ? newForm() : '';
      const late = rows.filter((x) => x.status === 'submitted' && x.submittedAt && Date.now() - x.submittedAt > 48 * 3600 * 1000).length;
      body.innerHTML = `${funnel}${create}${late ? `<div class="fjo-warn">⚠ ${late} imechelewa (zaidi ya saa 48 bila uthibitisho).</div>` : ''}${tabs}
        <div data-list>${rows.length ? rows.map(row).join('') : `<div class="fjo-empty">${view === 'approvals' ? 'Hakuna fomu inayosubiri uthibitisho.' : view === 'admission' ? 'Hakuna mtoto aliyelipia fomu anayesubiri kuripoti.' : 'Hakuna fomu bado.'}</div>`}</div>`;
      body.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { st.tab = b.dataset.tab; render(); }; });
      body.querySelectorAll('[data-id]').forEach((r) => { r.onclick = (e) => { if (e.target.closest('button')) return; detail(r.dataset.id); }; });
      body.querySelectorAll('[data-join]').forEach((b) => { b.onclick = () => join(b.dataset.join); });
      wireNew();
    }
    function row(x) {
      const [label, fg, bg] = STATUS[x.status] || [x.status, '#333', '#eee'];
      const c = x.data && x.data.child ? x.data.child : {};
      const p = x.data && x.data.parent ? x.data.parent : {};
      const when = x.submittedAt || x.createdAt;
      let extra = '';
      if (view === 'admission') {
        const can = C().canJoinNow(x.year, opts.workingYear);
        const why = Number(opts.workingYear) !== Number(x.year) ? `Badilisha mwaka wa kazi kuwa ${x.year}` : `Inafunguka 1 Januari ${x.year}`;
        extra = `<button type="button" class="fjo-btn g" data-join="${esc(x.id)}" ${can ? '' : 'disabled'} title="${can ? 'Jiunge sasa' : esc(why)}">Jiunge sasa</button>${can ? '' : `<small style="color:#8a6d1d;font-size:12px;max-width:120px">${esc(why)}</small>`}`;
      }
      return `<div class="fjo-row" data-id="${esc(x.id)}"><span class="fjo-cls">${esc(C().classSw(x.cls))} · ${x.year}</span>
        <div class="m"><b>${esc(`${c.first || ''} ${c.last || ''}`)}${x.formNo ? ` · ${esc(x.formNo)}` : ''}</b>
        <small>${esc([p.first, p.last].filter(Boolean).join(' ') || '—')} · ${esc(x.phone || '')}${x.nmbRef ? ` · NMB ${esc(x.nmbRef)}` : ''} · ${when ? esc(C().dateSw(when)) : ''}${x.data && x.data.flags && x.data.flags.possibleDuplicate ? ' · <b style="color:#a3291f;display:inline">huenda ni marudio</b>' : ''}</small></div>
        <span class="fjo-st" style="color:${fg};background:${bg}">${esc(label)}</span>${extra}</div>`;
    }
    function newForm() {
      const Cc = C();
      return `<div class="fjo-new"><b style="color:#0a1a3f">Tuma fomu mpya kwa mzazi</b><div class="grid">
        <div><label>Darasa (mwaka ${st.data.year})</label><select data-n="cls"><option value="">— Chagua —</option>${Cc.CLASS_ORDER.map((c) => `<option value="${esc(c)}">${esc(Cc.classLong(c))}</option>`).join('')}</select></div>
        <div><label>Jina la kwanza la mtoto</label><input data-n="first" maxlength="40"></div><div><label>Jina la mwisho</label><input data-n="last" maxlength="40"></div>
        <div><label>Simu ya mzazi</label><input data-n="phone" type="tel" maxlength="16" placeholder="07xx xxx xxx"></div></div>
        <div class="fjo-big" data-n="big" hidden></div>
        <div class="fjo-acts"><button type="button" class="fjo-btn g" data-n="sms">Tuma kiungo kwa SMS (SMS 1)</button><button type="button" class="fjo-btn o" data-n="assist">Jaza kwa niaba ya mzazi</button></div><div class="fjo-msg" data-n="msg"></div></div>`;
    }
    function wireNew() {
      const box = body.querySelector('.fjo-new'); if (!box) return;
      const g = (n) => box.querySelector(`[data-n="${n}"]`);
      g('cls').onchange = () => { const v = g('cls').value; g('big').hidden = !v; g('big').innerHTML = v ? `<div><small>Darasa</small><b>${esc(C().classLong(v))}</b></div><div><small>Mwaka</small><b>${st.data.year}</b></div>` : ''; };
      const go = async (assisted) => {
        const msg = g('msg'); msg.className = 'fjo-msg'; msg.textContent = 'Inatuma…';
        try {
          const r = await api.create({ cls: g('cls').value, childFirst: g('first').value, childLast: g('last').value, phone: g('phone').value, assisted, year: st.data.year });
          msg.className = 'fjo-msg good';
          const smsOk = r.sms && (r.sms.status === 'done' || r.sms.sent);
          msg.innerHTML = assisted ? `Fomu imeundwa. <a href="${esc(r.form.link)}" target="_blank" rel="noopener">Fungua na ujaze sasa ↗</a> (SMS haijatumwa)` : smsOk ? 'SMS imetumwa kwa mzazi. ✓' : `Fomu imeundwa; SMS itajaribiwa tena (${esc((r.sms && (r.sms.held || r.sms.status)) || '')}).`;
          ['first', 'last', 'phone'].forEach((n) => { g(n).value = ''; });
          setTimeout(load, 600);
        } catch (err) { msg.className = 'fjo-msg bad'; msg.textContent = err.message; }
      };
      g('sms').onclick = () => go(false);
      g('assist').onclick = () => go(true);
    }

    async function detail(id) {
      const wrap = document.createElement('div'); wrap.className = 'fjo-modal fjo';
      wrap.style.cssText = 'border:0;border-radius:0;box-shadow:none;background:rgba(10,26,63,.55)';
      wrap.innerHTML = '<div class="in"><div class="fjo-b">Inapakia…</div></div>';
      document.body.appendChild(wrap);
      const close = () => wrap.remove();
      wrap.onclick = (e) => { if (e.target === wrap) close(); };
      let f; let photos;
      try {
        f = (await api.form(id)).form;
        photos = await Promise.all([f.files.child ? api.file(id, 'child_photo').then(blobToDataUrl) : null, f.files.parent ? api.file(id, 'parent_photo').then(blobToDataUrl) : null]);
      } catch (err) { wrap.querySelector('.in').innerHTML = `<div class="fjo-b">${esc(err.message)} <button class="fjo-btn o" type="button">Funga</button></div>`; wrap.querySelector('button').onclick = close; return; }
      const d = f.data || {}; const c = d.child || {}; const h = d.health || {}; const p = d.parent || {}; const p2 = d.parent2 || {}; const ch = d.choices || {};
      const Cc = C(); const plan = Cc.planAmounts(f.year, f.cls, ch.plan);
      const kv = (k, v) => `<span>${esc(k)}</span><b>${esc(v || '—')}</b>`;
      const canApprove = st.data.canApprove && f.status === 'submitted' && view !== 'admission';
      const canRemark = st.data.canRemark && (f.status === 'approved' || f.status === 'joined');
      wrap.querySelector('.in').innerHTML = `<div class="fjo-h"><h3>${esc(`${c.first || ''} ${c.last || ''}`)}</h3><span class="yr">${esc(f.formNo || (STATUS[f.status] || [f.status])[0])}</span><span class="sp"></span><button type="button" class="fjo-btn o" data-x style="background:transparent;color:#fff;border-color:rgba(255,255,255,.5)">✕</button></div>
        <div class="fjo-b"><div class="fjo-big"><div><small>Darasa</small><b>${esc(Cc.classLong(f.cls))}</b></div><div><small>Mwaka</small><b>${f.year}</b></div></div>
        ${d.flags && d.flags.possibleDuplicate ? `<div class="fjo-warn">Huenda ni mtoto yule yule wa fomu ${esc(d.flags.possibleDuplicate)} — hakikisha kabla ya kuthibitisha.</div>` : ''}
        <div class="fjo-ph">${photos[0] ? `<img src="${photos[0]}" alt="Mtoto">` : ''}${photos[1] ? `<img src="${photos[1]}" alt="Mzazi">` : ''}</div>
        <div class="fjo-kv">${kv('Majina', [c.first, c.middle, c.last].filter(Boolean).join(' '))}${kv('Jinsia', c.gender === 'M' ? 'Mvulana' : c.gender === 'F' ? 'Msichana' : '')}
        ${kv('Kuzaliwa', c.dob ? `${c.dob} (miaka ${Cc.ageOn(c.dob, f.year)} tarehe 1 Jan ${f.year})` : '')}${kv('Cheti cha kuzaliwa', c.birthCert)}${kv('Makazi', c.residence)}${kv('Shule ya awali', c.prevSchool ? `${c.prevSchool} ${c.prevClass || ''}` : '')}
        ${kv('Afya', h.has === 'yes' ? `Ndiyo — ${h.problem || ''}` : h.has === 'no' ? 'Hana tatizo' : '')}
        ${kv('Mzazi', `${[p.first, p.middle, p.last].filter(Boolean).join(' ')} (${Cc.RELATIONS[p.relation] || ''})`)}${kv('Simu', [f.phone, p.phone2].filter(Boolean).join(' / '))}${kv('Makazi ya mzazi', p.residence)}${kv('Mwenyekiti / mtendaji', p.chairman)}${kv('Kazi', p.occupation)}
        ${p2.first ? kv('Mzazi wa pili', `${p2.first} ${p2.last || ''} ${p2.phone || ''}`) : ''}
        ${kv('Usafiri', ch.transport === 'yes' ? `Ndiyo — ${ch.stop}` : ch.transport === 'no' ? 'Hapana' : '')}${kv('Mpango wa ada', ch.plan ? `${Cc.PLANS[ch.plan].sw}${plan ? ' — TSh ' + Cc.fmt(plan.total) : ''}` : '')}${ch.notes ? kv('Maelezo', ch.notes) : ''}
        ${kv('NMB Ref', f.nmbRef ? `${f.nmbRef} · ${f.paidDate}` : '')}${kv('Chanzo', { office: 'Ofisi (SMS)', shared: 'Kiungo cha wote', assisted: 'Ofisi (kwa niaba)' }[f.source] || f.source)}${f.referral ? kv('Rufaa', f.referral) : ''}
        ${f.head ? kv('Mwalimu Mkuu', `${f.head.decision === 'kubaliwa' ? 'Ameridhia' : 'Hajaridhia'}${f.head.remark ? ' — ' + f.head.remark : ''} (${f.head.name})`) : ''}${f.decisionNote ? kv('Maelezo ya uamuzi', f.decisionNote) : ''}</div>
        ${canApprove ? `<div class="fjo-warn" style="background:#e8eefb;color:#13306b">Hakikisha Ref <b>${esc(f.nmbRef)}</b> ya TSh ${Cc.fmt(f.school.fee)} ipo kwenye taarifa ya NMB kabla ya kuthibitisha.</div><label>Sababu (ukikataa)</label><input data-note maxlength="200" placeholder="mf. Ref haionekani kwenye taarifa ya NMB">` : ''}
        ${canRemark ? `<label>Maoni ya Mwalimu Mkuu</label><select data-hd><option value="kubaliwa">Nimeridhia (amekubaliwa)</option><option value="kataliwa">Sijaridhia</option></select><textarea data-hr rows="2" maxlength="300">${esc(f.head ? f.head.remark : '')}</textarea>` : ''}
        <div class="fjo-acts">${canApprove ? '<button type="button" class="fjo-btn ok" data-a="approve">✓ Thibitisha (NMB imeonekana)</button><button type="button" class="fjo-btn r" data-a="reject">✕ Kataa</button>' : ''}
        ${canRemark ? '<button type="button" class="fjo-btn" data-a="remark">Hifadhi maoni</button>' : ''}
        ${f.status === 'approved' || f.status === 'joined' || f.status === 'submitted' ? '<button type="button" class="fjo-btn g" data-a="pdf">⬇ PDF</button>' : ''}
        ${(f.status === 'draft' || f.status === 'approved') && f.phone ? '<button type="button" class="fjo-btn o" data-a="resend">Tuma SMS tena</button>' : ''}
        ${f.status === 'draft' && f.link ? `<a class="fjo-btn o" style="text-decoration:none" href="${esc(f.link)}" target="_blank" rel="noopener">Fungua fomu (jaza kwa niaba) ↗</a>` : ''}</div><div class="fjo-msg" data-m></div></div>`;
      const m = wrap.querySelector('[data-m]');
      wrap.querySelector('[data-x]').onclick = close;
      const busy = (b, on) => wrap.querySelectorAll('[data-a]').forEach((x) => { x.disabled = on; });
      wrap.querySelectorAll('[data-a]').forEach((b) => {
        b.onclick = async () => {
          const a = b.dataset.a; busy(b, true); m.className = 'fjo-msg'; m.textContent = 'Inafanya kazi…';
          try {
            if (a === 'approve') {
              const r = await api.decide({ id, action: 'approve' });
              const approvedForm = r.form || { ...f, formNo: r.formNo, status: 'approved' };
              if (opts.onApproved) {
                try { await opts.onApproved(approvedForm); } catch (err) {
                  m.className = 'fjo-msg bad';
                  m.innerHTML = `Imethibitishwa (${esc(r.formNo)}), lakini kumbukumbu ya shule haikuandikwa: ${esc(err.message || err)} <button type="button" class="fjo-btn o" data-again>Andika tena</button>`;
                  m.querySelector('[data-again]').onclick = async () => { try { await opts.onApproved(approvedForm); m.className = 'fjo-msg good'; m.textContent = 'Kumbukumbu imeandikwa.'; setTimeout(() => { close(); load(); }, 1000); } catch (e2) { alert(e2.message || e2); } };
                  return;
                }
              }
              m.className = 'fjo-msg good'; m.textContent = `Imethibitishwa: ${r.formNo}. SMS ya "Pakua" ${r.sms && (r.sms.status === 'done' || r.sms.sent) ? 'imetumwa' : 'itatumwa'}.`;
              setTimeout(() => { close(); load(); }, 1400); return;
            }
            if (a === 'reject') {
              const note = wrap.querySelector('[data-note]').value.trim();
              if (note.length < 3) throw new Error('Andika sababu ya kukataa.');
              await api.decide({ id, action: 'reject', note });
              m.className = 'fjo-msg good'; m.textContent = 'Imekataliwa; mzazi amepata SMS ya kuhakiki Ref.';
              setTimeout(() => { close(); load(); }, 1400); return;
            }
            if (a === 'remark') { await api.remark({ id, decision: wrap.querySelector('[data-hd]').value, remark: wrap.querySelector('[data-hr]').value }); m.className = 'fjo-msg good'; m.textContent = 'Maoni yamehifadhiwa.'; }
            if (a === 'resend') { const r = await api.resend({ id }); m.className = 'fjo-msg good'; m.textContent = r.sms && (r.sms.status === 'done' || r.sms.sent) ? 'SMS imetumwa tena.' : 'SMS itajaribiwa tena hivi karibuni.'; }
            if (a === 'pdf') {
              await pdfMaker();
              await root.SomapFomuPdf.ensureLibs();
              const doc = root.SomapFomuPdf.build(f, { crest: await crest(), child: photos[0], parent: photos[1], key: f.key });
              doc.save(root.SomapFomuPdf.fileName(f)); m.className = 'fjo-msg good'; m.textContent = 'PDF imepakuliwa.';
            }
          } catch (err) { m.className = 'fjo-msg bad'; m.textContent = err.message || String(err); }
          busy(b, false);
        };
      });
    }

    async function join(id) {
      if (!opts.onJoin) return;
      try {
        const f = (await api.form(id)).form;
        if (!C().canJoinNow(f.year, opts.workingYear)) throw new Error(`"Jiunge sasa" inafanya kazi kuanzia 1 Januari ${f.year}, mwaka wa kazi ukiwa ${f.year}.`);
        const files = {};
        await Promise.all([['child_photo', 'child'], ['parent_photo', 'parent'], ['medical', 'medical']].map(async ([kind, k]) => { if (f.files[k]) files[kind] = await api.file(id, kind).catch(() => null); }));
        await opts.onJoin(f, files, { markJoined: (studentKey) => api.joined({ id, studentKey }) });
      } catch (err) { alert(err.message || String(err)); }
    }

    load();
    return { reload: load };
  }

  async function counts(opts) {
    const r = await client(opts).list(opts.year || C().joiningYear());
    return { year: r.year, ...r.funnel, late: r.forms.filter((x) => x.status === 'submitted' && x.submittedAt && Date.now() - x.submittedAt > 48 * 3600 * 1000).length };
  }

  root.SomapFomuOffice = { mount, counts, client };
})(typeof self !== 'undefined' ? self : this);
