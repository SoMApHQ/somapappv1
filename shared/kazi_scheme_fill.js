/* The scheme fills the lesson plan and the lesson notes (master list item 6).
 * Loaded with one line on lessonplan.html (data-page="plan") and lessonnotes.html (data-page="notes").
 * When the teacher picks class, subject and date, it asks the Worker for that week's topic and subtopic from the
 * confirmed scheme, and the book's notes with pictures. It writes ONLY into boxes that are still empty:
 * a plan or note already saved (or typed) is never changed, and saving works exactly as before.
 */
(function () {
  'use strict';
  const me = document.currentScript;
  const PAGE = (me && me.dataset && me.dataset.page) || 'plan';
  const WORKER = window.SOMAP_SMS_WORKER_URL || 'https://somap-sms.somap.workers.dev';
  const IDS = PAGE === 'notes'
    ? { cls: 'noteClass', subject: 'noteSubject', date: 'noteLessonDate', topic: 'noteTopic', topicText: 'noteTopicCustom', sub: 'noteSubTopic', subText: 'noteSubTopicCustom', body: 'detailedContent', pics: 'diagrams' }
    : { cls: 'planClass', subject: 'planSubject', date: 'planDate', topic: 'planTopic' };
  const $ = (id) => (id ? document.getElementById(id) : null);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const schoolId = () => (window.SOMAP && SOMAP.getSchoolId && SOMAP.getSchoolId()) || localStorage.getItem('somap.currentSchoolId') || localStorage.getItem('currentSchoolId') || 'socrates-school';
  const workerId = () => localStorage.getItem('workerId') || '';
  const WHY = {
    NO_BOOK: 'There is no book in SoMAp for this class and subject yet.',
    NOT_TEACHING: 'This week is not a teaching week in the school calendar (exams, break or holiday).',
    NOT_STARTED: 'The scheme has no topic for this week yet.',
  };

  function box() {
    let b = document.getElementById('ksfBox');
    if (b) return b;
    const topic = $(IDS.topic); if (!topic) return null;
    const group = topic.closest('.form-group') || topic.parentElement;
    b = document.createElement('div');
    b.id = 'ksfBox';
    b.style.cssText = 'margin:8px 0 14px;padding:10px 12px;border-radius:10px;border:1px solid rgba(56,189,248,.45);background:rgba(56,189,248,.08);font-size:.86rem;line-height:1.5;display:none';
    group.parentElement.insertBefore(b, group.nextSibling);
    return b;
  }
  function show(html) { const b = box(); if (!b) return; b.innerHTML = html; b.style.display = html ? 'block' : 'none'; }

  function setIfEmpty(el, value) {
    if (!el || !value || String(el.value || '').trim()) return false;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  // A select: pick the option with the same words; else the page's "type manually" choice and its text box.
  function pickIfEmpty(sel, textBox, value) {
    if (!sel || !value || String(sel.value || '').trim()) return false;
    const want = value.trim().toLowerCase();
    const opt = Array.from(sel.options).find((o) => o.value && o.value !== '__manual__' && (o.textContent || '').trim().toLowerCase() === want)
      || Array.from(sel.options).find((o) => o.value && o.value !== '__manual__' && String(o.value).trim().toLowerCase() === want);
    if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); return true; }
    if (textBox && Array.from(sel.options).some((o) => o.value === '__manual__')) {
      sel.value = '__manual__'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      textBox.value = value; textBox.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  }

  function fill(r) {
    if (PAGE === 'plan') {
      const words = r.subtopic && r.subtopic.toLowerCase() !== String(r.topic || '').toLowerCase() ? `${r.topic}: ${r.subtopic}` : r.topic;
      return setIfEmpty($(IDS.topic), words) ? ['topic'] : [];
    }
    const done = [];
    if (pickIfEmpty($(IDS.topic), $(IDS.topicText), r.topic)) done.push('topic');
    // The page fills its sub-topic list after a topic is chosen: wait for it.
    setTimeout(() => { if (pickIfEmpty($(IDS.sub), $(IDS.subText), r.subtopic)) paint(r, ['subtopic']); }, 700);
    if (r.notes && setIfEmpty($(IDS.body), r.notes.text)) done.push('notes');
    if (r.notes && r.notes.pics && r.notes.pics.length && setIfEmpty($(IDS.pics), r.notes.pics.map((p) => p.url).join('\n'))) done.push('pictures');
    return done;
  }

  let lastFilled = [];
  function paint(r, more) {
    if (more) lastFilled = Array.from(new Set(lastFilled.concat(more)));
    if (!r || !r.found) { show(r && WHY[r.why] ? `<b>Scheme:</b> ${esc(WHY[r.why])}` : ''); return; }
    const pics = (r.notes && r.notes.pics) || [];
    show(`<div><b>From your scheme</b> (week of ${esc(r.week)}${r.status === 'confirmed' ? '' : ', draft'}): <b>${esc(r.topic)}</b>${r.subtopic ? ' · ' + esc(r.subtopic) : ''}</div>
      ${lastFilled.length ? `<div style="opacity:.85">Filled the empty ${esc(lastFilled.join(', '))} box${lastFilled.length > 1 ? 'es' : ''}. Change anything you like before saving.</div>` : '<div style="opacity:.85">Your boxes already have words: nothing was changed.</div>'}
      ${r.notes && r.notes.text ? `<details style="margin-top:6px"><summary style="cursor:pointer">Notes from the book${r.notes.subtopics && r.notes.subtopics.length ? ' (' + esc(r.notes.subtopics.join(', ')) + ')' : ''}</summary><div style="white-space:pre-wrap;margin-top:6px">${esc(r.notes.text)}</div>
        ${pics.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">${pics.map((p) => `<img src="${esc(p.url)}" alt="" loading="lazy" style="max-width:160px;max-height:140px;background:#fff;border-radius:6px">`).join('')}</div>` : ''}</details>` : ''}`);
  }

  const cache = new Map();
  let seq = 0; let timer = 0;
  async function run() {
    const cls = ($(IDS.cls) || {}).value; const subject = ($(IDS.subject) || {}).value; const date = ($(IDS.date) || {}).value;
    if (!cls || !subject || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !workerId()) { show(''); return; }
    const q = new URLSearchParams({ school: schoolId(), worker: workerId(), cls, subject, date }).toString();
    const my = ++seq;
    let r = cache.get(q);
    if (!r) {
      try {
        const res = await fetch(`${WORKER}/kazi/scheme/fill/w?${q}`, { headers: { accept: 'application/json' } });
        r = res.ok ? await res.json() : null;
      } catch (_) { r = null; }
      if (r) cache.set(q, r);
    }
    if (my !== seq || !r) return;
    lastFilled = r.found ? fill(r) : [];
    paint(r);
  }
  function soon() { clearTimeout(timer); timer = setTimeout(run, 400); }
  function start() {
    [IDS.cls, IDS.subject, IDS.date].forEach((id) => { const el = $(id); if (el) { el.addEventListener('change', soon); el.addEventListener('input', soon); } });
    soon();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
