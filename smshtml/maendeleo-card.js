/* "Maendeleo ya watoto" card in the Mawasiliano hub (smshtml/sms.html). School admin or HQ only.
 * Follow-up of homework and practice, so that the school helps the child: how many worked this week, by class;
 * Wanaojituma (work often), Wanaohitaji msaada (low marks or marks going down, with the topic), Hawajafungua (link not opened).
 * A child with only one piece of work is not judged yet: "bado mapema". One tap opens the child, with the class and the teachers.
 * The limits are settings. These lists are for the school only: parents and children see only their own work.
 */
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const day = (ms) => new Date(Number(ms)).toLocaleDateString('sw-TZ', { day: 'numeric', month: 'short' });
  const KIND = { holiday: 'Kazi ya likizo', weekend: 'Kazi ya wikendi', homework: 'Kazi ya nyumbani', quiz: 'Mazoezi', test: 'Jaribio', cat: 'CAT', exam: 'Mtihani' };
  let ctx = null; let data = null; let err = ''; let busy = false;
  const open = {}; const kids = {};

  function css() {
    if (document.getElementById('mdCss')) return;
    const st = document.createElement('style'); st.id = 'mdCss';
    st.textContent = `
#mdCard{border-color:#0f7a4a;background:linear-gradient(180deg,rgba(15,122,74,.07),transparent 60%),var(--card)}
#mdCard h2{margin:0 0 6px}
#mdCard table{width:100%;border-collapse:collapse;font-size:13.5px;margin:8px 0}
#mdCard th,#mdCard td{text-align:left;padding:6px 5px;border-bottom:1px solid var(--line)}
#mdCard th{color:var(--muted);font-weight:600}
#mdCard details{border:1px solid var(--line);border-radius:12px;padding:6px 10px;margin:8px 0}
#mdCard summary{cursor:pointer;font-weight:700}
#mdCard .md-row{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:7px 0;border-bottom:1px dashed var(--line);cursor:pointer}
#mdCard .md-row:last-child{border-bottom:0}
#mdCard .md-tag{font-size:12px;border-radius:999px;padding:2px 8px;background:var(--line);white-space:nowrap}
#mdCard .md-tag.bad{background:#fde2e1;color:#a61b1b}#mdCard .md-tag.ok{background:#dcf3e6;color:#0f7a4a}
#mdCard .md-kid{background:rgba(0,0,0,.025);border-radius:10px;padding:8px 10px;margin:4px 0 8px;font-size:13.5px}
#mdCard .md-lim{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end}
#mdCard .md-lim label{font-size:12.5px;color:var(--muted);display:flex;flex-direction:column;gap:2px}
#mdCard .md-lim input{width:84px}`;
    document.head.appendChild(st);
  }

  function kidBox(id) {
    const k = kids[id];
    if (!k) return '<div class="md-kid muted">Inapakia…</div>';
    if (k.error) return `<div class="md-kid">${esc(k.error)}</div>`;
    const t = k.teachers && k.teachers.length ? k.teachers.map((x) => `${esc(x.subject)}: <b>${esc(x.name)}</b>`).join(' · ') : 'Hakuna mwalimu aliyeandikwa';
    const subs = (k.subjects || []).map((s) => `<tr><td>${esc(s.subject)}</td><td>${s.homework == null ? '–' : s.homework + '% (' + s.homeworkDone + ')'}</td><td>${s.practice == null ? '–' : s.practice + '% (' + s.practiceDone + ')'}</td></tr>`).join('');
    const work = (k.work || []).slice(0, 12).map((w) => `<tr><td>${esc(day(w.at))}</td><td>${esc(w.subject)}</td><td>${esc(KIND[w.kind] || w.kind)}</td><td>${w.sent ? (w.percent == null ? 'inasubiri alama' : w.percent + '%') : 'haijatumwa'}</td></tr>`).join('');
    return `<div class="md-kid"><div><b>${esc(k.child.name)}</b> · ${esc(k.child.cls)}</div><div class="muted">Walimu: ${t}</div>` +
      (k.early ? '<div class="muted">Bado mapema: kazi moja tu, hajapimwa bado.</div>' : '') +
      (k.weak && k.weak.length ? `<div>Mada ngumu kwake: ${k.weak.map((w) => esc(w.topic) + ' (' + esc(w.subject) + ')').join(', ')}</div>` : '') +
      (subs ? `<table><thead><tr><th>Somo</th><th>Kazi za nyumbani</th><th>Mazoezi</th></tr></thead><tbody>${subs}</tbody></table>` : '') +
      (work ? `<table><thead><tr><th>Tarehe</th><th>Somo</th><th>Aina</th><th>Alama</th></tr></thead><tbody>${work}</tbody></table>` : '<div class="muted">Hajafanya kazi yoyote bado.</div>') + '</div>';
  }

  function list(key, title, rows, tag) {
    const body = rows.length ? rows.map((r) => `<div class="md-row" data-kid="${esc(r.studentId)}"><span><b>${esc(r.name)}</b> <span class="muted">${esc(r.cls)}</span></span>${tag(r)}</div>` +
      (open['k:' + r.studentId] ? kidBox(r.studentId) : '')).join('') : '<div class="muted">Hakuna.</div>';
    return `<details data-open="${key}"${open[key] ? ' open' : ''}><summary>${esc(title)} (${rows.length})</summary>${body}</details>`;
  }

  function render() {
    const el = document.getElementById('mdCard'); if (!el) return;
    let html = '<h2><i class="fas fa-seedling" style="color:#0f7a4a"></i> Maendeleo ya watoto</h2>';
    if (err) { el.innerHTML = html + `<div class="alert warn">${esc(err)}</div>`; return; }
    if (!data) { el.innerHTML = html + '<div class="muted">Inapakia…</div>'; return; }
    const d = data; const L = d.limits;
    html += '<div class="muted">Kazi za nyumbani na mazoezi ya watoto, kwa ajili ya shule tu. Gusa jina la mtoto kuona kazi zake, darasa na walimu.</div>';
    html += d.classes.length ? `<table><thead><tr><th>Darasa</th><th>Watoto</th><th>Wamefanya kazi wiki hii</th><th>Wamefungua kiungo</th></tr></thead><tbody>${
      d.classes.map((c) => `<tr><td>${esc(c.cls)}</td><td>${c.children}</td><td>${c.activeWeek}</td><td>${c.opened}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">Hakuna mtoto mwenye kiungo bado.</div>';
    html += list('busy', 'Wanaojituma', d.busy, (r) => `<span class="md-tag ok">kazi ${r.recent} siku ${L.busyDays}${r.average == null ? '' : ' · ' + r.average + '%'}</span>`);
    html += list('help', 'Wanaohitaji msaada', d.help, (r) => `<span class="md-tag bad">${r.down ? 'alama zinashuka ' + r.from + '% → ' + r.to + '%' : 'wastani ' + r.average + '%'}${r.topics && r.topics[0] ? ' · ' + esc(r.topics[0].topic) : ''}</span>`);
    html += list('none', 'Hawajafungua', d.notOpened, () => '<span class="md-tag">hawajafungua kiungo</span>');
    html += list('early', 'Bado mapema (kazi moja tu)', d.early, () => '<span class="md-tag">bado mapema</span>');
    html += `<details data-open="lim"${open.lim ? ' open' : ''}><summary>Vipimo (unaweza kubadilisha)</summary><div class="md-lim">
      <label>Anajituma: kazi angalau<input type="number" id="mdBusyMin" min="2" max="50" value="${L.busyMin}"></label>
      <label>ndani ya siku<input type="number" id="mdBusyDays" min="3" max="60" value="${L.busyDays}"></label>
      <label>Msaada: wastani chini ya %<input type="number" id="mdLow" min="10" max="90" value="${L.lowPct}"></label>
      <label>au alama kushuka kwa %<input type="number" id="mdDrop" min="5" max="60" value="${L.dropPct}"></label>
      <button class="btn small" data-act="mdsave">Hifadhi</button></div></details>`;
    el.innerHTML = html;
  }

  async function load() {
    try {
      const r = await ctx.svc.maendeleo(ctx.schoolId);
      if (!r || r.ok === false) { err = (r && r.message) || 'Imeshindikana kupakia.'; data = null; } else { data = r; err = ''; }
    } catch (e) { err = 'Hakuna mtandao. Jaribu tena.'; }
    render();
  }
  async function openKid(id) {
    open['k:' + id] = !open['k:' + id]; render();
    if (!open['k:' + id] || (kids[id] && !kids[id].error)) return;
    try { const r = await ctx.svc.maendeleoChild(ctx.schoolId, id); kids[id] = r && r.ok !== false ? r : { error: (r && r.message) || 'Imeshindikana.' }; }
    catch (e) { kids[id] = { error: 'Hakuna mtandao. Gusa tena.' }; }
    render();
  }
  async function save() {
    if (busy) return; busy = true;
    const v = (id) => document.getElementById(id).value;
    try {
      const r = await ctx.svc.maendeleoSettings(ctx.schoolId, { busyMin: v('mdBusyMin'), busyDays: v('mdBusyDays'), lowPct: v('mdLow'), dropPct: v('mdDrop') });
      if (!r || r.ok === false) alert((r && r.message) || 'Imeshindikana.');
    } finally { busy = false; }
    load();
  }

  function mount(c) {
    ctx = c;
    const el = document.getElementById('mdCard');
    if (!el || !ctx.svc || typeof ctx.svc.maendeleo !== 'function') return;
    css(); el.hidden = false; render();
    el.addEventListener('click', (e) => {
      const row = e.target.closest('[data-kid]'); if (row) { openKid(row.dataset.kid); return; }
      const b = e.target.closest('[data-act="mdsave"]'); if (b) { e.preventDefault(); save(); }
    });
    el.addEventListener('toggle', (e) => { const d = e.target; if (d && d.dataset && d.dataset.open) open[d.dataset.open] = d.open; }, true);
    load();
  }
  window.SomapMaendeleoCard = { mount };
})();
