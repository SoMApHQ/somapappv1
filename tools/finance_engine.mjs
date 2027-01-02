// Copies finance.html's OWN calculation functions, word for word, into sms-worker/src/finance_engine.gen.js for the Worker.
// node tools/finance_engine.mjs          writes the file
// node tools/finance_engine.mjs --check  fails when finance.html changed and the copy did not (tests/finance-engine.test.cjs)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'sms-worker', 'src', 'finance_engine.gen.js');
const FUNCS = ['buildFinanceStudents', 'normalizePayments', 'computeStudentFinancials', 'buildSchedule', 'buildScheduleCore', 'allocatePayments', 'getConfig', 'apportion', 'decorateStudentsWithDeadlineExtensions'];
export function engine() {
  const src = fs.readFileSync(path.join(ROOT, 'finance.html'), 'utf8').replace(/\r\n/g, '\n');
  // The end of a { } block, skipping strings, template texts, comments and regular expressions.
  const blockEnd = (i) => {
    let d = 0; const tpl = [];
    for (; i < src.length; i++) {
      const c = src[i]; const two = src.slice(i, i + 2);
      if (two === '//') { i = src.indexOf('\n', i); continue; }
      if (two === '/*') { i = src.indexOf('*/', i) + 1; continue; }
      if (c === "'" || c === '"') { for (i++; src[i] !== c; i++) if (src[i] === '\\') i++; continue; }
      if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === d)) { if (c === '}') { tpl.pop(); } for (i++; src[i] !== '`'; i++) { if (src[i] === '\\') { i++; continue; } if (src.slice(i, i + 2) === '${') { tpl.push(d); i++; break; } } continue; }
      if (c === '/' && /[(,=:[!&|?{};\n]\s*$/.test(src.slice(Math.max(0, i - 12), i))) { let cls = false; for (i++; src[i] !== '/' || cls; i++) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; } continue; }
      if (c === '{') d++; else if (c === '}' && --d === 0) return i + 1;
    }
    throw new Error('no end');
  };
  const found = new Map();
  const grab = (name) => {
    if (found.has(name)) return true;
    let m = new RegExp(`^[ \\t]*function ${name}\\s*\\(`, 'm').exec(src); let text;
    if (m) { let p = src.indexOf('(', m.index); let d = 0; for (; p < src.length; p++) { if (src[p] === '(') d++; if (src[p] === ')' && --d === 0) break; } text = src.slice(m.index, blockEnd(src.indexOf('{', p))); }
    else {
      m = new RegExp(`^ {0,2}(?:const|let) ${name}\\s*=\\s*`, 'm').exec(src); if (!m) return false;
      let j = m.index + m[0].length; let d = 0;
      for (; j < src.length; j++) { const c = src[j]; if (c === "'" || c === '"') { for (j++; src[j] !== c; j++) if (src[j] === '\\') j++; continue; } if ('([{'.includes(c)) d++; if (')]}'.includes(c)) d--; if (c === ';' && d === 0) break; }
      text = src.slice(m.index, j + 1);
    }
    found.set(name, text.trim()); return true;
  };
  FUNCS.forEach((n) => { if (!grab(n)) throw new Error('finance.html has no ' + n); });
  // Everything those functions call or read that is defined once at the top of the page's script.
  const SKIP = new Set(['db', 'financeYear', 'activeYear', 'currentSchool', 'cachedStudents', 'SOMAP_DEFAULT_YEAR', 'isSocratesSchool']);
  for (let more = true; more;) {
    more = false; const all = [...found.values()].join('\n').replace(/\/\/.*$/gm, '').replace(/'(?:\\.|[^'\\\n])*'/g, "''");
    for (const w of new Set(all.match(/(?<![.\w$])[A-Za-z_$][\w$]*/g) || [])) {
      if (found.has(w) || SKIP.has(w) || new RegExp(`(?:const|let|var|function) ${w}\\b|[(,{]\\s*${w}\\s*[,)}=]|\\(?${w}\\)?\\s*=>`).test(all)) continue;
      if (new RegExp(`^(?: {0,2})(?:function ${w}\\s*\\(|(?:const|let) ${w}\\s*=)`, 'm').test(src) && grab(w)) more = true;
    }
  }
  return `// MADE BY tools/finance_engine.mjs FROM finance.html. DO NOT EDIT: change finance.html, then run the tool again.
// finance.html's own functions, word for word. The Worker uses them so that a parent sees exactly finance.html's figures.
/* eslint-disable */
import '../../js/finance_dedupe.js';
import '../../shared/finance_math.js'; // only its small shared rules (year-end rule, class rule, plan rule), as finance.html uses them
const window = globalThis;
const SOMAP_DEFAULT_YEAR = 2025;
let financeYear = 0; let activeYear = 0; let currentSchool = null;

${[...found.values()].join('\n\n')}

/** Sets the page's year and school, then runs fn (synchronous). */
export function onPage({ schoolId, year }, fn) {
  const was = [financeYear, activeYear, currentSchool]; financeYear = String(year); activeYear = String(year); currentSchool = { id: schoolId };
  try { return fn(); } finally { [financeYear, activeYear, currentSchool] = was; }
}
export { buildFinanceStudents, computeStudentFinancials, decorateStudentsWithDeadlineExtensions };
`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t = engine();
  if (process.argv.includes('--check')) { const ok = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') === t; console.log(ok ? 'SAME AS finance.html' : 'finance.html CHANGED: run node tools/finance_engine.mjs'); process.exitCode = ok ? 0 : 1; }
  else { fs.writeFileSync(OUT, t); console.log('written', t.split('\n').length, 'lines'); }
}
