/* "CATs and exams" card (Mawasiliano hub and the academic page). School admin, HQ or the academic teacher (the Worker checks).
 * Papers from the topics taught so far; the subject teacher and the academic teacher approve the paper with its marking scheme; then it
 * is printed here. Nothing of an exam ever goes to a family (sms-worker/src/exams.js). The PDF tool loads only on a tap. */
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const day = (d) => (d ? new Date(d + 'T12:00:00+03:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Dar_es_Salaam' }) : '');
  const WORD = { cat: 'CAT', exam: 'Exam' };
  const WORKER = String(window.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev').replace(/\/+$/, '');
  const HERE = (document.currentScript && document.currentScript.src || '').replace(/smshtml\/[^/]*$/, '');
  let ctx = null; let data = null; let busy = false; let note = null; let openRound = ''; let pdf = null;

  function css() {
    if (document.getElementById('exCss')) return;
    const st = document.createElement('style'); st.id = 'exCss';
    st.textContent = `#examCard{border-color:#6b4fbb;background:linear-gradient(180deg,rgba(107,79,187,.08),transparent 60%),var(--card)}
#examCard h2{margin:0 0 4px}#examCard .ex-p{border-top:1px solid var(--line);padding:9px 0}#examCard .ex-t{font-weight:700}#examCard .ex-s{font-size:12.5px;color:var(--muted);margin:2px 0}
#examCard .ex-c{display:inline-block;font-size:12px;border-radius:999px;padding:2px 9px;margin:2px 4px 2px 0;background:var(--line)}#examCard .ex-c.ok{background:#dcf3e6;color:#0f7a4a}#examCard .ex-c.bad{background:#fde2e1;color:#a61b1b}#examCard .ex-c.wait{background:#fff0cf;color:#7a5200}
#examCard button{min-height:38px;border:1px solid #6b4fbb;color:#4b3394;background:#fff;border-radius:10px;padding:6px 12px;font-weight:700;margin:3px 5px 3px 0;cursor:pointer}#examCard button.go{background:#4b3394;color:#fff}#examCard button:disabled{opacity:.55}
#examCard details{border:1px solid var(--line);border-radius:12px;padding:8px 11px;margin:8px 0}#examCard summary{cursor:pointer;font-weight:700}#examCard label{display:inline-flex;gap:6px;align-items:center;margin:4px 10px 4px 0;font-size:13.5px}
#examCard input[type=date],#examCard input[type=number],#examCard input[type=time],#examCard select{min-height:36px;border:1px solid var(--line);border-radius:8px;padding:4px 8px;max-width:160px}#examCard .ex-n{border-radius:10px;padding:8px 10px;margin:8px 0;background:#eef2ff}#examCard .ex-n.bad{background:#fde2e1}`;
    document.head.appendChild(st);
  }
  function teacherChip(p) {
    const who = p.teachers.length ? ' (' + p.teachers.map(esc).join(', ') + ')' : '';
    if (p.teacher === 'approved') return `<span class="ex-c ok">Teacher approved${who}</span>`;
    if (p.teacher === 'returned') return `<span class="ex-c bad">Teacher returned it: ${esc(p.reason)}</span>`;
    if (p.teacher === 'waiting') return `<span class="ex-c ${p.noAnswer ? 'bad' : 'wait'}">${p.noAnswer ? 'No answer from the teacher' : 'Waiting for the teacher'}${who}</span>`;
    return '<span class="ex-c wait">Teacher not asked yet</span>';
  }
  const paper = (p) => `<div class="ex-p"><div class="ex-t">${esc(p.cls)} ${esc(p.subject)}</div>
    <div class="ex-s">${p.questions} questions, ${p.total} marks${p.questions < p.want ? ` (the book has only ${p.questions} of ${p.want})` : ''}. Topics: ${p.topics.map(esc).join('; ')}</div>
    <div>${teacherChip(p)}${p.academic ? `<span class="ex-c ok">Academic approved (${esc(p.academic.by)})</span>` : '<span class="ex-c wait">Academic teacher: not approved yet</span>'}</div>
    ${p.academic || p.teacher === 'returned' ? '' : `<button data-x="ok" data-id="${esc(p.id)}">Approve paper and marking scheme</button>`}
    ${p.ready ? `<button class="go" data-x="paper" data-id="${esc(p.id)}">Question paper (PDF)</button><button data-x="scheme" data-id="${esc(p.id)}">Marking scheme (PDF)</button>` : ''}</div>`;
  function round(r) {
    const ready = r.papers.filter((p) => p.ready).length; const ask = r.papers.filter((p) => p.teacher === 'draft').length;
    return `<details data-r="${esc(r.round)}"${openRound === r.round ? ' open' : ''}><summary>${WORD[r.kind]} · ${esc(day(r.date))} · ${ready} of ${r.papers.length} ready${r.late ? ' <span class="ex-c bad">late</span>' : ''}</summary>
      <div class="ex-s">To be ready by ${esc(day(r.readyBy))}. Parents and children never see these papers.${r.none.length ? ` No questions yet for: ${r.none.map(esc).join(', ')}.` : ''}</div>
      <button data-x="see" data-id="${esc(r.round)}">See and correct the papers</button>${ask ? `<button class="go" data-x="ask" data-id="${esc(r.round)}">Ask the teachers to check (${ask})</button>` : ''}
      ${r.papers.map(paper).join('')}</details>`;
  }
  function render() {
    const el = document.getElementById('examCard'); if (!el) return; const d = data;
    let h = '<h2><i class="fas fa-file-pen" style="color:#6b4fbb"></i> CATs and exams</h2>';
    if (note) h += `<div class="ex-n ${note.bad ? 'bad' : ''}">${esc(note.text)}</div>`;
    if (!d) { el.innerHTML = h + (note ? '' : '<div class="ex-s">Loading…</div>'); return; }
    const s = d.settings; const classes = [...new Set(d.banks.map((b) => b.cls))];
    const soon = d.coming.filter((c) => !c.made);
    h += soon.length ? soon.map((c) => `<div class="ex-p"><b>${esc(c.title)}</b> · ${esc(day(c.date))} <button class="go" data-x="make" data-k="${c.kind}" data-d="${c.date}" data-e="${c.end}">Make the papers now</button>${s.on ? `<div class="ex-s">By itself on ${esc(day(c.makeOn))}.</div>` : ''}</div>`).join('')
      : `<div class="ex-s">${d.calendar === 'confirmed' ? 'No coming exam day without papers in the school calendar.' : 'The school calendar is not confirmed yet: exam days come from it.'}</div>`;
    h += d.rounds.map(round).join('');
    h += `<details data-r="new"${openRound === 'new' ? ' open' : ''}><summary>Surprise exam (any day)</summary><div><label>Kind <select id="exKind"><option value="cat">CAT</option><option value="exam">Exam</option></select></label><label>Day <input type="date" id="exDate" min="${esc(d.today)}" value="${esc(d.today)}"></label></div>
      ${classes.map((c) => `<div><b>${esc(c)}</b> ${d.banks.filter((b) => b.cls === c).map((b) => `<label><input type="checkbox" data-bank="${esc(b.id)}"> ${esc(b.subject)}</label>`).join('')}</div>`).join('')}<button class="go" data-x="new">Make the papers</button></details>`;
    h += `<details data-r="set"${openRound === 'set' ? ' open' : ''}><summary>Settings: by itself is ${s.on ? 'ON' : 'OFF'}</summary><label><input type="checkbox" id="exOn"${s.on ? ' checked' : ''}> Make papers and ask the teachers by itself (SMS to teachers only)</label><br>
      <label>Ask the teachers <input type="number" id="exAsk" min="1" max="30" value="${s.askDays}"> days before</label><label>Ready <input type="number" id="exReady" min="0" max="14" value="${s.readyDays}"> days before</label><label>At <input type="time" id="exHour" value="${esc(s.hour)}"></label><br>
      <label>Ask me by SMS for next year's country calendar from <input type="date" id="exCal" value="${s.calAsk ? esc(d.today.slice(0, 4) + '-' + s.calAsk) : ''}"></label><span class="ex-s">(one SMS, to the director only; empty = never)</span><br><button data-x="save">Save</button></details>`;
    el.innerHTML = h;
  }
  const say = (text, bad) => { note = text ? { text, bad: Boolean(bad) } : null; render(); };
  async function load() { data = await ctx.svc.exams(ctx.schoolId); render(); }
  async function make(b) {
    let made = 0; const miss = [];
    for (let i = 0; i < 12; i++) { const r = await ctx.svc.examsMake(ctx.schoolId, b); made += r.made.length; r.skipped.forEach((x) => miss.push(`${x.cls} ${x.subject}`)); openRound = r.round; if (!r.left) break; say(`Making the papers: ${made} done, ${r.left} left…`); }
    await load(); say(`${made} papers made. No SMS was sent.${miss.length ? ' No questions for the topics taught: ' + miss.join(', ') + '.' : ''}`);
  }
  async function print(id, scheme) {
    const p = await ctx.svc.examsPrint(ctx.schoolId, id);
    pdf = pdf || new Promise((ok, no) => { if (window.KaziPdf) return ok(); const s = document.createElement('script'); s.src = HERE + 'kazi/kazi-pdf.js?v=8'; s.onload = ok; s.onerror = () => { pdf = null; no(new Error('The PDF tool did not load. Try again.')); }; document.head.appendChild(s); });
    await pdf;
    const doc = await window.KaziPdf.make({ paper: { subject: p.subject, questions: p.questions }, child: { name: '', cls: p.cls }, result: null, schoolId: p.schoolId, letterhead: p.letterhead,
      exam: { word: p.kindWord, date: day(p.date), total: p.total, scale: p.scale, scheme }, picUrl: (v) => `${WORKER}/kazi/pic?k=${encodeURIComponent(p.key)}&p=${encodeURIComponent(String(v).slice(4))}` });
    doc.save(`${p.kindWord} ${p.cls} ${p.subject} ${p.date}${scheme ? ' - marking scheme' : ''}.pdf`);
  }
  async function onClick(e) {
    const sum = e.target.closest('summary'); if (sum) { const d = sum.parentElement; openRound = d.open ? '' : d.dataset.r; return; }
    const b = e.target.closest('button[data-x]'); if (!b || busy) return; const x = b.dataset.x; const id = b.dataset.id;
    const tab = x === 'see' ? window.open('about:blank', '_blank') : null; busy = true; b.disabled = true;
    try {
      if (x === 'make') await make({ kind: b.dataset.k, date: b.dataset.d, end: b.dataset.e });
      else if (x === 'new') { const ids = [...document.querySelectorAll('#examCard [data-bank]:checked')].map((i) => i.dataset.bank); if (!ids.length) { alert('Choose at least one subject.'); return; } await make({ kind: document.getElementById('exKind').value, date: document.getElementById('exDate').value, bankIds: ids }); }
      else if (x === 'ok') { data = await ctx.svc.examsApprove(ctx.schoolId, id, true); say(''); }
      else if (x === 'paper' || x === 'scheme') await print(id, x === 'scheme');
      else if (x === 'see') { const r = await ctx.svc.kaziOfficeLink(ctx.schoolId, id, 'office'); if (tab) tab.location = r.url; }
      else if (x === 'ask') { if (!confirm('Send one SMS to each teacher with the link to check the papers?')) return; const r = await ctx.svc.kaziSend(ctx.schoolId, { round: id, who: 'teachers', confirm: true }); for (let i = 0; i < 20; i++) { const q = await ctx.svc.kaziPump(ctx.schoolId, id); if (!q.left) break; } await load(); say(r.queued ? `SMS for ${r.queued} teachers.` : 'No teacher with a phone number was found for these papers.', !r.queued); }
      else if (x === 'save') { const on = document.getElementById('exOn').checked; if (on && !data.settings.on && !confirm('Turn it ON? Teachers get an SMS by themselves before each exam day.')) return;
        await ctx.svc.kaziSchoolSettings(ctx.schoolId, { exams: { on, askDays: Number(document.getElementById('exAsk').value), readyDays: Number(document.getElementById('exReady').value), hour: document.getElementById('exHour').value }, calAsk: document.getElementById('exCal').value.slice(5) }, true); await load(); say('Saved.'); }
    } catch (err) { if (tab) tab.close(); say((err && (err.en || err.message)) || String(err), true); } finally { busy = false; b.disabled = false; }
  }
  function mount(c) {
    ctx = c; const el = document.getElementById('examCard'); if (!el || !ctx.svc || typeof ctx.svc.exams !== 'function') return;
    css(); el.hidden = false; render(); el.addEventListener('click', onClick);
    load().catch((err) => say((err && err.message) || String(err), true));
  }
  window.SomapExamCard = { mount };
})();
