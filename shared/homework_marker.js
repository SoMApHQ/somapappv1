// Marks one homework paper. Holds no answers: they come from the private database.
// markPaper(questions, answers) -> { score, total, items: [{ n, marks, got, correct, needsTeacher }] }
// answers: { "1": "text", "16": ["triangle", "rectangle"], ... }
(function (global) {
  'use strict';
  const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, ninty: 90 };
  const clean = (v) => String(v == null ? '' : v).toLowerCase().replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim();
  const words = (v) => clean(v).replace(/-/g, ' ').replace(/[^a-z0-9 ]/g, ' ').split(' ').filter((w) => w && w !== 'and');

  // "four thousand five hundred and ten" -> 4510; null when any word is not a number word.
  function wordsToNumber(v) {
    let total = 0; let part = 0; let seen = false;
    for (const raw of words(v)) {
      const w = raw.replace(/s$/, (x) => (/^(hundreds|thousands|millions)$/.test(raw) ? '' : x));
      if (w in ONES) part += ONES[w];
      else if (w === 'hundred') part = (part || 1) * 100;
      else if (w === 'thousand') { total += (part || 1) * 1000; part = 0; }
      else if (w === 'million') { total += (part || 1) * 1e6; part = 0; }
      else return null;
      seen = true;
    }
    return seen ? total + part : null;
  }

  // Accepts 8,630 / 8 630 / sh. 3,070/= / 180 cm2 / 70° / 58%. Anything else after the number is refused.
  function toNumber(v) {
    let t = clean(v).replace(/^\(\s*(-?[\d., ]+)\s*\)$/, '$1');
    t = t.replace(/^(tsh|tshs|shs|sh)\b\.?\s*/, '').replace(/\/?=$/, '').replace(/\/-$/, '');
    t = t.replace(/\s*(cm\s?\^?[23²³]?|metres?|m|kg|litres?|shillings?|tsh|sh|eggs|pieces?|sweets?|notes?|degrees?|°|%|percent)\.?$/, '').trim();
    if (!/^[+-]?\s?\d[\d ,]*(\.\d+)?$/.test(t)) return null;
    t = t.replace(/^([+-])\s/, '$1');
    const whole = t.split('.')[0].replace(/^[+-]/, '');
    if (/[ ,]/.test(whole) && !/^\d{1,3}([ ,]\d{3})+$/.test(whole)) return null; // "3 8" is not 38
    const n = Number(t.replace(/[ ,]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  function toFraction(v) {
    const t = clean(v).replace(/\s*\/\s*/g, '/');
    let m = t.match(/^(-?\d+)\/(\d+)$/);
    if (m && Number(m[2])) return [Number(m[1]), Number(m[2])];
    m = t.match(/^(\d+) (\d+)\/(\d+)$/);
    if (m && Number(m[3])) return [Number(m[1]) * Number(m[3]) + Number(m[2]), Number(m[3])];
    return null;
  }

  function toTime(v) {
    const m = clean(v).replace(/\./g, ':').match(/^(\d{1,2}):(\d{2})\s*(a:?m:?|p:?m:?)?$/);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
    return `${Number(m[1])}:${m[2]}${m[3] ? ' ' + m[3][0] + 'm' : ''}`;
  }

  function toList(v) {
    const bits = clean(v).replace(/\band\b/g, ',').split(/[,;+]|\s+/).map((x) => x.trim()).filter(Boolean);
    const nums = bits.map(toNumber);
    return nums.includes(null) ? null : nums;
  }

  function isRight(input, answer) {
    if (Array.isArray(answer)) return false;
    switch (input.type) {
      // Tap one: options [{ key, text?, picture? }], answer = the key. Also used for True/False.
      case 'choice': return clean(answer) !== '' && clean(answer) === clean(input.answer);
      case 'number': { const n = toNumber(answer); return n !== null && Math.abs(n - input.answer) < 1e-9; }
      case 'fraction': {
        const f = toFraction(answer); if (!f) return false;
        return input.accept.some((a) => { const [p, q] = toFraction(a); return input.exact ? f[0] === p && f[1] === q : f[0] * q === p * f[1]; });
      }
      case 'text': return input.accept.some((a) => {
        const target = wordsToNumber(a);
        if (target !== null && words(a).length > 1) return wordsToNumber(answer) === target;
        return words(answer).join(' ') === words(a).join(' ');
      });
      case 'time': { const t = toTime(answer); return (t !== null && input.accept.includes(t)) || (input.words || []).some((w) => words(w).join(' ') === words(answer).join(' ')); }
      case 'list': {
        const got = toList(String(answer == null ? '' : answer).replace(/(\d),(?=\d{3}(\D|$))/g, '$1')); if (!got) return false;
        const a = input.ordered ? got : [...got].sort((x, y) => x - y);
        const b = input.ordered ? input.answer : [...input.answer].sort((x, y) => x - y);
        const c = input.ordered ? a : a.filter((x) => x !== 0);
        return c.length === b.length && c.every((x, i) => x === b[i]);
      }
      default: return false;
    }
  }

  function markPaper(questions, answers) {
    const items = questions.map((q) => {
      const given = (answers || {})[q.n] ?? (answers || {})[String(q.n)];
      if (q.input.type === 'parts') {
        const each = q.marks / q.input.parts.length;
        const right = q.input.parts.filter((p, i) => isRight(p, Array.isArray(given) ? given[i] : '')).length;
        return { n: q.n, marks: q.marks, got: right * each, correct: right === q.input.parts.length };
      }
      const ok = isRight(q.input, given);
      // A written answer that is wrong may only be a spelling slip: the teacher can give the marks.
      const needsTeacher = !ok && q.input.type === 'text' && clean(given) !== '';
      return { n: q.n, marks: q.marks, got: ok ? q.marks : 0, correct: ok, ...(needsTeacher ? { needsTeacher: true } : {}) };
    });
    return { score: items.reduce((s, i) => s + i.got, 0), total: items.reduce((s, i) => s + i.marks, 0), items };
  }

  // The only form of a paper the child's page may receive: built from an allowed list, never by deleting.
  function publicQuestions(questions) {
    const pub = (i) => ({
      type: i.type,
      ...(i.label ? { label: i.label } : {}), ...(i.unit ? { unit: i.unit } : {}),
      ...(i.options ? { options: i.options.map((o) => ({ key: o.key, ...(o.text ? { text: o.text } : {}), ...(o.picture ? { picture: o.picture } : {}) })) } : {}),
      ...(i.parts ? { parts: i.parts.map(pub) } : {}),
    });
    return questions.map((q) => ({ n: q.n, section: q.section, text: q.text, passage: q.passage || null, figure: q.figure || null, marks: q.marks, input: pub(q.input) }));
  }

  const api = { publicQuestions, markPaper, isRight, wordsToNumber, toNumber };
  global.SoMApHomeworkMarker = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
