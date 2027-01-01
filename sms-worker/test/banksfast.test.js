// The practice list opens fast: 40 books and 50,000 questions in under 3 seconds. Made-up books only.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';

const SOC = 'socrates-school';
const ADMIN = 'admin.socrates@example.com';

test('GET /kazi/banks: 40 books, 50,000 questions, under 3 seconds; questions in open homework still counted', async () => {
  const w = await makeWorld();
  _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.rtdb['years/2027/teachers_config'] = { T1: { active: true, classSubjectMappings: [{ class: 'Class 5', subjects: ['Subject 1'] }] } };
  w.rtdb['workers/T1/profile'] = { firstName: 'Asha', phone: '0712 000 001' };
  w.env.KAZI_NOW = Date.parse('2027-01-05T10:00:00+03:00');
  const db = w.env.DB.sqlite;
  const classes = ['Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6', 'Class 7', 'Baby Class'];
  const insB = db.prepare(`INSERT INTO kazi_banks (school_id, id, cls, subject, subject_key, language, book, topics, status, teacher_ids, book_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'en', 'b', ?, 'draft', '[]', ?, 1, 1)`);
  const insQ = db.prepare('INSERT INTO kazi_bank_questions (school_id, bank_id, qid, n, topic, q, original, removed, gone, pending, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 1)');
  db.exec('BEGIN');
  for (let b = 0; b < 40; b++) {
    const cls = classes[b % 8]; const subject = `Subject ${Math.floor(b / 8) + 1}`; const id = `bank-${b}`;
    const topics = Array.from({ length: 25 }, (_, i) => ({ id: `t${String(i + 1).padStart(2, '0')}`, chapter: String(i + 1), title: `Topic ${i + 1}` }));
    insB.run(SOC, id, cls, subject, subject.toLowerCase().replace(/\s+/g, '-'), JSON.stringify(topics), `BK${b}`);
    for (let n = 1; n <= 1250; n++) insQ.run(SOC, id, `${id}-${n}`, n, topics[n % 25].id, JSON.stringify({ text: `Book ${b} question ${n}: add ${n} and ${b}`, marks: 1, input: { type: 'number', answer: n + b }, scheme: String(n + b) }), '{}');
  }
  db.exec('COMMIT');
  // One homework open now for Class 5 Subject 1 with 2 questions of bank-4.
  const paper = { title: 'x', questions: [1, 2].map((n) => ({ n, text: `Book 4 question ${n}: add ${n} and 4`, marks: 1, input: { type: 'number', answer: n + 4 }, scheme: String(n + 4) })) };
  db.prepare(`INSERT INTO kazi_papers (school_id, id, round, kind, year, cls, subject, subject_key, title, language, paper, original, status, teacher_ids, created_at, updated_at) VALUES (?, 'p1', 'homework-1', 'homework', 2027, 'Class 5', 'Subject 1', 'subject-1', 'x', 'en', ?, ?, 'approved', '[]', 1, 1)`).run(SOC, JSON.stringify(paper), JSON.stringify(paper));
  db.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?, 'homework-1', ?, 'x', 1)").run(SOC, JSON.stringify({ opensAt: 1, closesAt: Date.parse('2027-02-01T00:00:00Z') }));
  const t0 = Date.now();
  const r = await call(worker, w, 'GET', `/kazi/banks?school=${SOC}`, { email: ADMIN });
  const ms = Date.now() - t0;
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
  assert.equal(r.data.banks.length, 40);
  assert.equal(r.data.banks.reduce((t, b) => t + b.questions, 0), 50000);
  assert.equal(r.data.banks.find((b) => b.id === 'bank-4').inHomework, 2, 'questions in open homework');
  assert.ok(ms < 3000, `took ${ms} ms`);
  console.log('GET /kazi/banks took', ms, 'ms');
});
