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
  const open = HTML.slice(at).search(/[{[]/) + at;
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

const helpers = ['normalizeText', 'normalizeLookupToken', 'stripTeacherLead', 'compactTextBlock', 'normalizeMultilineText',
  'extractCandidateSubtopics', 'getQuestionTopicLabel', 'formatHomeworkBlocks', 'tokenize', 'parseConcepts',
  'extractSentences', 'CLASS_AGE_LOOKUP', 'getLearnerAge', 'HOMEWORK_TOTAL', 'HOMEWORK_BLUEPRINT', 'buildHomeworkCounts', 'shuffle'];
const code = helpers.map((n) => (n === 'HOMEWORK_TOTAL' ? '    const HOMEWORK_TOTAL = 15;' : cut(n))).join('\n')
  + '\n' + HTML.slice(blockStart, blockEnd)
  + '\nthis.api = { buildHomeworkSet, getLang, buildHomeworkCounts, HOMEWORK_TOTAL, formatHomeworkBlocks };';
const ctx = {};
vm.runInNewContext(code, ctx);
const { buildHomeworkSet, getLang, buildHomeworkCounts, HOMEWORK_TOTAL, formatHomeworkBlocks } = ctx.api;
const EG = require(path.join(ROOT, 'shared/exam-generator.js'));

const INVENTED = [/just for fun and has no rules/i, /idea \d/i, /This part explains/i, /In a lesson about/i,
  /Katika somo la/i, /tasks\. How many tasks/i, /only happens in outer space/i, /solved by guessing/i,
  /writing without using any words/i, /ignores all new words/i, /It is the main idea of/i, /This statement about .* is correct/i];

function run(note, times = 25) {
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
}

test('Kusoma "Kutambua sauti za herufi" with content "Sauti pa": Swahili only, nothing invented', () => {
  const note = { className: 'Class 1', subjectName: 'Kusoma', topicName: 'Kutambua sauti za herufi', detailText: 'Sauti pa' };
  assert.equal(getLang(note.subjectName, note.detailText), 'sw');
  for (const set of run(note)) {
    checkSet(set);
    assert.equal(set.lang, 'sw');
    const text = set.blocks.join('\n');
    assert.doesNotMatch(text, /\b(Multiple Choice|Matching|True or False|Passage|Question|Word Problem|Reflection|Column)\b/);
    assert.doesNotMatch(text, /\b(the|what|how|learn|your|you)\b/i, 'English words in a Swahili note');
    assert.ok(set.blocks.every((b) => /^Tafakari: /.test(b)), 'only reflection can be built from two words');
    assert.ok(set.skipped.length > 0);
    assert.match(set.missingLine, /^Maswali \d+ yameachwa: /);
    assert.doesNotMatch(set.missingLine, /\b(needs|only for|questions?|Left out)\b/);
    assert.match(set.missingLine, /Swali la Hesabu \d+ \(ni kwa Hisabati na Sayansi tu\)/);
  }
});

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

test('a full English Science note keeps English labels and makes all six question types', () => {
  assert.equal(getLang(SCIENCE.subjectName, SCIENCE.detailText), 'en');
  for (const set of run(SCIENCE)) {
    checkSet(set);
    assert.equal(set.lang, 'en');
    for (const label of ['Multiple Choice:', 'Matching:', 'True or False:', 'Passage Question:', 'Word Problem:', 'Reflection:']) {
      assert.ok(set.blocks.some((b) => b.startsWith(label)), 'missing ' + label);
    }
    // The exam generator still reads these notes as before.
    const items = EG.validateAssessmentText(formatHomeworkBlocks(set.blocks), SCIENCE.detailText);
    assert.ok(items.some((i) => i.type === 'multiple_choice'));
    assert.ok(items.some((i) => i.type === 'passage'));
  }
});

test('a Mathematics note: word problems stay, nothing invented, nothing repeated', () => {
  const MATH = {
    className: 'Class 3', subjectName: 'Mathematics', topicName: 'Place value',
    detailText: 'Place value: the value of a digit because of its position in a number\nOnes: the first place from the right\nTens: the second place from the right\nHundreds: the third place from the right\nIn 345 the digit 3 is in the hundreds place. The digit 4 is in the tens place and stands for forty.'
  };
  for (const set of run(MATH)) {
    checkSet(set);
    assert.equal(set.lang, 'en');
    assert.ok(set.blocks.some((b) => b.startsWith('Word Problem:')));
    assert.ok(set.blocks.some((b) => b.startsWith('Multiple Choice:')));
  }
});

test('word problems are left out for subjects other than Mathematics and Science', () => {
  const set = buildHomeworkSet({ className: 'Class 4', subjectName: 'English', topicName: 'Nouns', detailText: SCIENCE.detailText, counts: buildHomeworkCounts(HOMEWORK_TOTAL) });
  assert.ok(!set.blocks.some((b) => b.startsWith('Word Problem:')));
  assert.match(set.missingLine, /Word Problem \d+ \(only for Mathematics and Science\)/);
});

test('language follows the note text, then the subject', () => {
  assert.equal(getLang('Listening', 'The teacher reads a story and the pupils listen and answer what they hear.'), 'en');
  assert.equal(getLang('Listening', ''), 'en');
  assert.equal(getLang('Science', 'Mmea ni kiumbe hai. Mmea unahitaji maji na mwanga wa jua ili kukua vizuri katika shamba.'), 'sw');
  assert.equal(getLang('Kiswahili', ''), 'sw');
});

test('the exam generator reads Swahili labels exactly as the English ones', () => {
  const SW = {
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
  const toEnglish = (text) => text
    .replace(/^(Q\d+\. )Chagua Jibu Sahihi:/gm, '$1Multiple Choice:').replace(/^(Q\d+\. )Oanisha:/gm, '$1Matching:')
    .replace(/^Orodha A:/gm, 'Column A:').replace(/^Orodha B:/gm, 'Column B:')
    .replace(/^(Q\d+\. )Kweli au Si Kweli:/gm, '$1True or False:').replace(/^(Q\d+\. )Swali la Kifungu:/gm, '$1Passage Question:')
    .replace(/^Kifungu:/gm, 'Passage:').replace(/^Swali:/gm, 'Question:')
    .replace(/^(Q\d+\. )Swali la Hesabu:/gm, '$1Word Problem:').replace(/^(Q\d+\. )Tafakari:/gm, '$1Reflection:');
  for (const set of run(SW, 10)) {
    checkSet(set);
    assert.equal(set.lang, 'sw');
    const swText = formatHomeworkBlocks(set.blocks);
    assert.notEqual(swText, toEnglish(swText));
    const strip = (items) => items.map((i) => ({ type: i.type, n: (i.options || []).length }));
    // The same note with Swahili labels is read exactly like the same note with English labels.
    assert.deepEqual(strip(EG.validateAssessmentText(swText, SW.detailText)), strip(EG.validateAssessmentText(toEnglish(swText), SW.detailText)));
    assert.ok(EG.validateAssessmentText(swText, SW.detailText).some((i) => i.type === 'passage'), 'Swali la Kifungu read as passage');
  }
});
