// Homework questions in lessonnotes.html come only from the note's own content.
// The real page code is cut out of the HTML and run here, so the test follows the page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'workershtml/Toworkertaskshtml/lessonnotes.html'), 'utf8').replace(/\r\n/g, '\n');

// Cut one top-level declaration (function or const) out of the page script.
function cut(name) {
  const starts = [`\n    function ${name}(`, `\n    const ${name} =`];
  const at = starts.map((s) => HTML.indexOf(s)).find((i) => i >= 0);
  if (at === undefined) throw new Error('not found in lessonnotes.html: ' + name);
  // A function's body starts at ") {" (its parameters may hold { } themselves).
  const rest = HTML.slice(at);
  const open = (rest.startsWith('\n    function') ? rest.search(/\)\s*\{/) + rest.slice(rest.search(/\)\s*\{/)).indexOf('{') : rest.search(/[{[]/)) + at;
  let depth = 0;
  for (let i = open; i < HTML.length; i++) {
    const ch = HTML[i];
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return HTML.slice(at, i + 1); }
  }
  throw new Error('unbalanced: ' + name);
}

const blockStart = HTML.indexOf("    // ── Homework built only from the note's own content ──");
const blockEnd = HTML.indexOf('\n    function applyGeneratedHomework(');
assert.ok(blockStart > 0 && blockEnd > blockStart, 'homework block markers');

// A very small page: only what the homework notice touches. No setTimeout on purpose:
// the notice must never close by itself.
function makeElement(doc, tag) {
  return {
    tagName: tag, children: [], style: {}, attrs: {}, listeners: {}, parentNode: null, ownText: '', _id: '',
    set id(v) { this._id = v; doc.byId[v] = this; },
    get id() { return this._id; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, child); return child; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; return child; },
    get firstChild() { return this.children[0] || null; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); if (doc.byId[this._id] === this) delete doc.byId[this._id]; },
    set textContent(v) { this.ownText = String(v); this.children = []; },
    get textContent() { return [this.ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join('\n'); },
    click() { (this.listeners.click || []).forEach((fn) => fn()); }
  };
}
const doc = { byId: {} };
doc.createElement = (tag) => makeElement(doc, tag);
doc.getElementById = (id) => doc.byId[id] || null;
doc.body = makeElement(doc, 'body');
const formGroup = doc.body.appendChild(makeElement(doc, 'div'));
const practiceQuestionsField = formGroup.appendChild(makeElement(doc, 'textarea'));
practiceQuestionsField.id = 'practiceQuestions';
practiceQuestionsField.value = '';
const homeworkSummary = makeElement(doc, 'span');
const toasts = [];

const helpers = ['normalizeText', 'normalizeLookupToken', 'stripTeacherLead', 'compactTextBlock', 'normalizeMultilineText',
  'extractCandidateSubtopics', 'getQuestionTopicLabel', 'formatHomeworkBlocks', 'tokenize', 'parseConcepts',
  'extractSentences', 'CLASS_AGE_LOOKUP', 'getLearnerAge', 'HOMEWORK_TOTAL', 'HOMEWORK_BLUEPRINT', 'buildHomeworkCounts', 'shuffle'];
const code = helpers.map((n) => (n === 'HOMEWORK_TOTAL' ? '    const HOMEWORK_TOTAL = 15;' : cut(n))).join('\n')
  + '\n' + HTML.slice(blockStart, blockEnd)
  + '\n' + cut('applyGeneratedHomework')
  + '\nthis.api = { buildHomeworkSet, getLang, buildHomeworkCounts, HOMEWORK_TOTAL, formatHomeworkBlocks, parseConcepts,'
  + ' extractSentences, showHomeworkNotice, describeAnswerKey, applyGeneratedHomework };';
const ctx = {
  document: doc, practiceQuestionsField, homeworkSummary, lessonState: {},
  toast: (msg, type) => toasts.push({ msg, type })
};
vm.runInNewContext(code, ctx);
const { buildHomeworkSet, getLang, buildHomeworkCounts, HOMEWORK_TOTAL, formatHomeworkBlocks, parseConcepts,
  extractSentences, showHomeworkNotice, applyGeneratedHomework } = ctx.api;
const EG = require(path.join(ROOT, 'shared/exam-generator.js'));

const INVENTED = [/just for fun and has no rules/i, /idea \d/i, /This part explains/i, /In a lesson about/i,
  /Katika somo la/i, /tasks\. How many tasks/i, /only happens in outer space/i, /solved by guessing/i,
  /writing without using any words/i, /ignores all new words/i, /It is the main idea of/i, /This statement about .* is correct/i,
  /observations/i, /are studying/i, /walichunguza/i, /matokeo/i, /Why is it important to understand/i, /Kwa nini ni muhimu kuelewa/i];

function run(note, times = 30) {
  // Random choices inside: run many times, every run must pass.
  const sets = [];
  for (let i = 0; i < times; i++) sets.push(buildHomeworkSet({ ...note, counts: buildHomeworkCounts(HOMEWORK_TOTAL) }));
  return sets;
}

function checkSet(set) {
  const text = set.blocks.join('\n');
  INVENTED.forEach((re) => assert.doesNotMatch(text, re));
  // No question twice, no option twice.
  const keys = set.blocks.map((b) => b.split('\n').map((l) => l.replace(/^\s*(?:[A-D]|\d+)[.)]\s*/, '').toLowerCase().trim()).sort().join('|'));
  assert.equal(new Set(keys).size, keys.length, 'a question is repeated');
  set.blocks.filter((b) => /^(Multiple Choice|Chagua Jibu Sahihi):/.test(b)).forEach((b) => {
    const opts = b.split('\n').slice(1).map((l) => l.slice(3).trim().toLowerCase());
    assert.equal(opts.length, 4);
    assert.equal(new Set(opts).size, 4, 'an option is repeated');
  });
  // Saved counts always equal the questions really written (plans count homework from them).
  assert.equal(set.counts.reduce((s, c) => s + c.count, 0), set.blocks.length);
  // At most two reflections.
  assert.ok(set.blocks.filter((b) => /^(Reflection|Tafakari):/.test(b)).length <= 2, 'more than 2 reflections');
}

const tfBlocks = (set) => set.blocks.map((b, i) => ({ b, q: i + 1 })).filter((x) => /^(True or False|Kweli au Si Kweli):/.test(x.b));
const passageBlocks = (set) => set.blocks.map((b, i) => ({ b, q: i + 1 })).filter((x) => /^(Passage Question|Swali la Kifungu):/.test(x.b));

// What a True or False statement may be, built the slow way from the note itself.
function allowedStatements(detailText, lang) {
  const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const pairs = parseConcepts(detailText).filter((p) => p.term.trim() && !/^[●•*]/.test(p.term.trim()) && words(p.term) <= 5 && words(p.description) >= 2);
  const line = (term, desc) => {
    const meaning = desc.trim().replace(/[.!?]+$/, '');
    return lang === 'sw' ? `${term} maana yake ni ${meaning}.` : `${term} means ${meaning}.`;
  };
  const truths = new Set();
  extractSentences(detailText).forEach((s) => truths.add(/[.!?]$/.test(s) ? s : `${s}.`));
  pairs.forEach((p) => truths.add(line(p.term, p.description)));
  const falses = new Set();
  pairs.forEach((a) => pairs.forEach((b) => {
    if (a !== b && norm(a.term) !== norm(b.term) && norm(a.description) !== norm(b.description)) falses.add(line(a.term, b.description));
  }));
  return { truths, falses };
}

function checkTrueFalse(sets, note, lang) {
  const { truths, falses } = allowedStatements(note.detailText, lang);
  const yes = lang === 'sw' ? 'Kweli' : 'True';
  const no = lang === 'sw' ? 'Si Kweli' : 'False';
  let sawTrue = 0;
  let sawFalse = 0;
  for (const set of sets) {
    for (const { b, q } of tfBlocks(set)) {
      const lines = b.split('\n');
      assert.equal(lines.length, 2, 'True or False is a prompt and one statement, no answer');
      const statement = lines[1].replace(/^- /, '');
      const key = set.answerKey.find((a) => a.q === q);
      assert.ok(key, 'every True or False has its answer for the teacher');
      if (key.answer === yes) {
        sawTrue++;
        assert.ok(truths.has(statement), 'true statement is not the note as written: ' + statement);
      } else {
        assert.equal(key.answer, no);
        sawFalse++;
        assert.ok(falses.has(statement) && !truths.has(statement), "false statement is not a word joined to another word's meaning: " + statement);
      }
    }
  }
  assert.ok(sawTrue > 0 && sawFalse > 0, 'both true and false statements are made');
}

const SCIENCE = {
  className: 'Class 5', subjectName: 'Science', topicName: 'Digestive System',
  detailText: [
    'Digestion: the breaking down of food into small substances the body can absorb.',
    'Mouth: the place where food is chewed and mixed with saliva.',
    'Stomach: a muscular bag that churns food and mixes it with digestive juices.',
    'Small intestine: the long tube where digested food is absorbed into the blood.',
    'Large intestine: the organ that absorbs water from undigested food.',
    'Saliva: a liquid in the mouth that starts the digestion of starch.',
    'Digestion starts in the mouth when we chew food. The teeth cut and grind food into small pieces.',
    'Saliva makes the food soft and easy to swallow. The food then moves down the gullet to the stomach.',
    'In the stomach the food is churned for some hours. The small intestine absorbs the useful nutrients.',
    'Water is absorbed in the large intestine. Waste leaves the body through the anus.',
    'Eating fruits and vegetables helps digestion. Pupils should wash their hands before eating.'
  ].join('\n')
};

const MATH = {
  className: 'Class 3', subjectName: 'Mathematics', topicName: 'Place value',
  detailText: [
    'Place value: the value of a digit because of its position in a number.',
    'Ones: the first place from the right.',
    'Tens: the second place from the right.',
    'Hundreds: the third place from the right.',
    'In 345 the digit 3 is in the hundreds place. The digit 4 is in the tens place and stands for forty.',
    'The digit 5 is in the ones place and stands for five. We read the number as three hundred and forty five.'
  ].join('\n')
};

const KISWAHILI = {
  className: 'Class 4', subjectName: 'Kiswahili', topicName: 'Methali',
  detailText: [
    'Methali: usemi mfupi wenye maana ya ndani na mafunzo.',
    'Nahau: kifungu cha maneno chenye maana isiyo ya kawaida.',
    'Kitendawili: swali la fumbo linalohitaji jibu la busara.',
    'Msemo: maneno yanayotumika kwa namna maalumu katika jamii.',
    'Methali hutumika kufundisha jamii. Wazee husema methali katika mazungumzo yao.',
    'Mwanafunzi anapaswa kujua maana ya methali. Kila methali ina sehemu mbili muhimu.'
  ].join('\n')
};

test('Kusoma "Kutambua sauti za herufi" with content "Sauti pa": Swahili only, nothing invented', () => {
  const note = { className: 'Class 1', subjectName: 'Kusoma', topicName: 'Kutambua sauti za herufi', detailText: 'Sauti pa' };
  assert.equal(getLang(note.subjectName, note.detailText), 'sw');
  for (const set of run(note)) {
    checkSet(set);
    assert.equal(set.lang, 'sw');
    const text = set.blocks.join('\n');
    assert.doesNotMatch(text, /\b(Multiple Choice|Matching|True or False|Passage|Question|Word Problem|Reflection|Column)\b/);
    assert.doesNotMatch(text, /\b(the|what|how|learn|your|you)\b/i, 'English words in a Swahili note');
    assert.ok(set.blocks.every((b) => /^Tafakari: .*kutambua sauti za herufi/.test(b)), 'only reflection on the topic can be built from two words');
    assert.equal(set.blocks.length, 2);
    assert.match(set.missingLine, /^Maswali \d+ yameachwa: /);
    assert.doesNotMatch(set.missingLine, /\b(needs|only for|questions?|Left out)\b/);
    assert.match(set.missingLine, /Swali la Hesabu \d+ \(ni kwa Hisabati na Hesabu tu\)/);
    assert.match(set.missingLine, /Kweli au Si Kweli \d+ /);
  }
});

test("True or False never puts a word into a sentence; a false one joins a word with ANOTHER word's meaning", () => {
  const sci = run(SCIENCE, 60);
  sci.forEach(checkSet);
  checkTrueFalse(sci, SCIENCE, 'en');
  const math = run(MATH, 60);
  math.forEach(checkSet);
  checkTrueFalse(math, MATH, 'en');
  // The broken lines seen in the live page can no longer appear.
  const all = [...sci, ...math].map((s) => s.blocks.join('\n')).join('\n');
  assert.doesNotMatch(all, /The teeth cut and digestion food/);
  assert.doesNotMatch(all, /The digit 5 is value the ones place/);
});

test('True or False in Swahili: same rule, answers Kweli / Si Kweli', () => {
  const sets = run(KISWAHILI, 60);
  sets.forEach(checkSet);
  checkTrueFalse(sets, KISWAHILI, 'sw');
  assert.ok(sets.some((s) => tfBlocks(s).some(({ b }) => / maana yake ni /.test(b))));
});

test('with no second meaning to join, True or False uses only true statements (or is left out)', () => {
  const ONE = { className: 'Class 4', subjectName: 'English', topicName: 'Nouns', detailText: 'Noun: the name of a person, place or thing.\nA noun can be a person or a place.' };
  for (const set of run(ONE)) {
    for (const { q } of tfBlocks(set)) assert.equal(set.answerKey.find((a) => a.q === q).answer, 'True');
  }
  const NONE = { className: 'Class 4', subjectName: 'English', topicName: 'Nouns', detailText: 'Nouns.' };
  for (const set of run(NONE)) assert.equal(tfBlocks(set).length, 0);
});

test('answers are kept for the teacher and never written into the homework the child gets', () => {
  for (const set of run(SCIENCE)) {
    const childText = formatHomeworkBlocks(set.blocks);
    assert.ok(set.answerKey.length > 0);
    assert.doesNotMatch(childText, /Answers for the teacher|Majibu kwa mwalimu/);
    for (const { b } of tfBlocks(set)) assert.doesNotMatch(b.split('\n')[1], /\b(True|False)\b/);
  }
});

test('word problems only for Mathematics and Arithmetic; no invented Science sum', () => {
  for (const set of run(SCIENCE)) {
    assert.ok(!set.blocks.some((b) => b.startsWith('Word Problem:')));
    assert.match(set.missingLine, /Word Problem \d+ \(only for Mathematics and Arithmetic\)/);
  }
  for (const subjectName of ['Mathematics', 'Arithmetic']) {
    const set = buildHomeworkSet({ ...MATH, subjectName, counts: buildHomeworkCounts(HOMEWORK_TOTAL) });
    assert.ok(set.blocks.some((b) => b.startsWith('Word Problem:')), subjectName);
    set.blocks.filter((b) => b.startsWith('Word Problem:')).forEach((b) => {
      // A scene that makes sense: no fish from the hospital.
      assert.match(b, /went to (the market and bought \d+ oranges|the farm and collected \d+ eggs|the river and caught \d+ fish|the school and was given \d+ pencils|the garden and picked \d+ bananas|the shop and bought \d+ books)\./);
      const [, total, groups] = b.match(/(\d+) \w+\. They shared them equally among (\d+) groups/);
      assert.equal(Number(total) % Number(groups), 0, 'the sum divides exactly');
    });
  }
  const hisabati = buildHomeworkSet({ ...KISWAHILI, subjectName: 'Hisabati', counts: buildHomeworkCounts(HOMEWORK_TOTAL) });
  assert.ok(hisabati.blocks.some((b) => b.startsWith('Swali la Hesabu:')));
  const sayansi = buildHomeworkSet({ ...KISWAHILI, subjectName: 'Sayansi', counts: buildHomeworkCounts(HOMEWORK_TOTAL) });
  assert.ok(!sayansi.blocks.some((b) => b.startsWith('Swali la Hesabu:')));
});

function checkPassages(sets) {
  let n = 0;
  for (const set of sets) {
    for (const { b, q } of passageBlocks(set)) {
      n++;
      const lines = b.split('\n');
      const passage = lines[1].replace(/^(Passage|Kifungu): /, '');
      const question = lines[2].replace(/^(Question|Swali): /, '');
      const blank = question.match(/(?:Fill in the missing word from the passage|Jaza neno lililokosekana kutoka kwenye kifungu): (.*)$/);
      if (blank) {
        const key = set.answerKey.find((a) => a.q === q);
        assert.ok(key, 'blank has its answer for the teacher');
        assert.ok(passage.includes(blank[1].replace('_____', key.answer)), 'filled blank is a sentence of the passage');
      } else {
        const about = question.match(/(?:about|kuhusu|eleza|explain) (.+?)(?:\?| in your own words| kwa maneno|\.)/);
        assert.ok(about, 'question names what it asks about: ' + question);
        assert.ok(passage.toLowerCase().includes(about[1]), `"${about[1]}" is not in the passage`);
      }
    }
  }
  assert.ok(n > 0);
}

test('a passage question asks only about something that is really in that passage', () => {
  checkPassages(run(SCIENCE));
  checkPassages(run(MATH));
  checkPassages(run(KISWAHILI));
  // No word of the note or the topic in the passage: a missing word from the passage is asked.
  const STORY = {
    className: 'Class 4', subjectName: 'English', topicName: 'Reading comprehension',
    detailText: 'Grandmother lives near a quiet river. Every morning she collects firewood. Her grandchildren visit during holidays.'
  };
  const sets = run(STORY);
  checkPassages(sets);
  assert.ok(sets.every((s) => passageBlocks(s).every(({ b }) => /Fill in the missing word/.test(b))));
});

test('reflection: about the lesson topic, at most 2', () => {
  for (const set of run(SCIENCE)) {
    const refl = set.blocks.filter((b) => b.startsWith('Reflection:'));
    assert.ok(refl.length >= 1 && refl.length <= 2);
    refl.forEach((b) => {
      assert.match(b, /digestive system/);
      assert.doesNotMatch(b, /\b(mouth|saliva|stomach)\b/);
    });
  }
});

test('the missing-questions message stays on the page until the teacher closes it', () => {
  toasts.length = 0;
  const set = buildHomeworkSet({ ...SCIENCE, counts: buildHomeworkCounts(HOMEWORK_TOTAL) });
  assert.ok(set.missingLine);
  applyGeneratedHomework(set, { className: SCIENCE.className, subjectName: SCIENCE.subjectName, topicName: SCIENCE.topicName, summaryPrefix: '' });
  const box = doc.getElementById('homeworkNotice');
  assert.ok(box, 'notice shown');
  assert.equal(box.parentNode, formGroup, 'notice sits by the homework box');
  assert.ok(box.textContent.includes(set.missingLine));
  assert.match(box.textContent, /Answers for the teacher only/);
  // The answers are not in the homework or in the summary line (which the full-screen preview copies).
  assert.doesNotMatch(practiceQuestionsField.value, /Answers for the teacher/);
  assert.doesNotMatch(homeworkSummary.textContent, /Answers for the teacher|Left out/);
  assert.deepEqual(ctx.lessonState.lastHomeworkMeta.answerKey.map((a) => a.q), set.answerKey.map((a) => a.q));
  // Still there later (no timer exists here to close it); only the close button removes it.
  assert.ok(doc.getElementById('homeworkNotice'));
  const close = box.children.find((c) => c.tagName === 'button');
  assert.equal(close.attrs['aria-label'], 'Close');
  close.click();
  assert.equal(doc.getElementById('homeworkNotice'), null);
  // A Swahili note: Swahili close button.
  showHomeworkNotice(['Maswali 2 yameachwa.'], 'sw');
  assert.equal(doc.getElementById('homeworkNotice').children.find((c) => c.tagName === 'button').attrs['aria-label'], 'Funga');
  showHomeworkNotice([], 'sw');
  assert.equal(doc.getElementById('homeworkNotice'), null);
});

test('language follows the note text, then the subject', () => {
  assert.equal(getLang('Listening', 'The teacher reads a story and the pupils listen and answer what they hear.'), 'en');
  assert.equal(getLang('Listening', ''), 'en');
  assert.equal(getLang('Science', 'Mmea ni kiumbe hai. Mmea unahitaji maji na mwanga wa jua ili kukua vizuri katika shamba.'), 'sw');
  assert.equal(getLang('Kiswahili', ''), 'sw');
});

test('the exam generator still reads the homework: English, and Swahili labels exactly as English', () => {
  for (const set of run(SCIENCE, 10)) {
    const items = EG.validateAssessmentText(formatHomeworkBlocks(set.blocks), SCIENCE.detailText);
    assert.ok(items.some((i) => i.type === 'multiple_choice'));
    assert.ok(items.some((i) => i.type === 'passage'));
  }
  const toEnglish = (text) => text
    .replace(/^(Q\d+\. )Chagua Jibu Sahihi:/gm, '$1Multiple Choice:').replace(/^(Q\d+\. )Oanisha:/gm, '$1Matching:')
    .replace(/^Orodha A:/gm, 'Column A:').replace(/^Orodha B:/gm, 'Column B:')
    .replace(/^(Q\d+\. )Kweli au Si Kweli:/gm, '$1True or False:').replace(/^(Q\d+\. )Swali la Kifungu:/gm, '$1Passage Question:')
    .replace(/^Kifungu:/gm, 'Passage:').replace(/^Swali:/gm, 'Question:')
    .replace(/^(Q\d+\. )Swali la Hesabu:/gm, '$1Word Problem:').replace(/^(Q\d+\. )Tafakari:/gm, '$1Reflection:');
  for (const set of run(KISWAHILI, 10)) {
    checkSet(set);
    assert.equal(set.lang, 'sw');
    const swText = formatHomeworkBlocks(set.blocks);
    assert.notEqual(swText, toEnglish(swText));
    const strip = (items) => items.map((i) => ({ type: i.type, n: (i.options || []).length }));
    assert.deepEqual(strip(EG.validateAssessmentText(swText, KISWAHILI.detailText)), strip(EG.validateAssessmentText(toEnglish(swText), KISWAHILI.detailText)));
    assert.ok(EG.validateAssessmentText(swText, KISWAHILI.detailText).some((i) => i.type === 'passage'), 'Swali la Kifungu read as passage');
  }
});
