/*
 * SoMAp "Taarifa ya malipo": pure rules shared by the Worker, the parent pages and the office page.
 *  - statusOf(child, now): cleared / in plan / overdue, from a snapshot that finance.html itself produced
 *    (js/statement_sync.js). A snapshot younger than FRESH_MS is used as it is (exactly finance.html's
 *    Debt till); an older one is brought forward to `now` with the same schedule rows and allocations.
 *  - smsFor(...): the one-SMS statement text (full Swahili month names, shorter variants if needed).
 *  - wordsEn / wordsSw: amounts in words for receipts.
 *  - statementYear(now, hasNextYear): from 1 December the statement is about the next fee year
 *    (when Finance already holds it); otherwise the current year.
 * No database, no clock (callers pass `now`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sms_core.js'));
  else root.SomapStatementCore = factory(root.SomapSmsCore);
})(typeof self !== 'undefined' ? self : this, function (smsCore) {
  'use strict';

  const EAT_MS = 3 * 3600 * 1000;
  const FRESH_MS = 26 * 3600 * 1000;
  const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
  const MON3 = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const fmt = (n) => Math.round(num(n)).toLocaleString('en-US');
  const eat = (ms) => new Date(num(ms) + EAT_MS);

  /** "15 Machi" (+ " 2026" when the year differs from `year`). short=true -> "15 Mac". */
  function dateSw(ms, year, short) {
    const d = eat(ms);
    const y = d.getUTCFullYear();
    return `${d.getUTCDate()} ${(short ? MON3 : MONTHS)[d.getUTCMonth()]}${year && y !== Number(year) ? ' ' + y : ''}`;
  }
  /** End of 31 December of a year, Tanzania time (when debt carried from that year is due). */
  const yearEndMs = (y) => Date.UTC(Number(y), 11, 31, 23, 59, 59, 999) - EAT_MS;

  // Fee-year switch (per school, Finance setting settings/feeYearSwitch): from this day every new SCHOOL-FEE
  // payment belongs to the next year (Mkupuo 1 of the next year opens). Default 1 December.
  const DEFAULT_SWITCH = { month: 12, day: 1 };
  function parseSwitch(v) {
    if (typeof v === 'string') { const m = /^(\d{1,2})-(\d{1,2})$/.exec(v.trim()); if (m) v = { month: +m[1], day: +m[2] }; }
    const month = num(v && v.month); const day = num(v && v.day);
    return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { month, day } : { ...DEFAULT_SWITCH };
  }
  /** The fee year a new school-fee payment made at `now` belongs to. */
  function feeYearFor(now, sw) {
    const d = eat(now); const y = d.getUTCFullYear(); const s = parseSwitch(sw);
    const switchMs = Date.UTC(y, s.month - 1, s.day) - EAT_MS;
    return num(now) >= switchMs ? y + 1 : y;
  }
  function statementYear(now, hasNextYear, sw) {
    const y = eat(now).getUTCFullYear();
    return hasNextYear && feeYearFor(now, sw) > y ? y + 1 : y;
  }

  /**
   * child (snapshot): { fee, paid, balance, carry:{amount, fromYear}, debt:{value, overdue, label},
   *   items:[{ label, amount, carry, dueMs, paid }], madeAt }
   * -> { kind: 'cleared'|'plan'|'overdue', debt, oldDebt (part of debt that is last year's), next:{ amount, dueMs, label } | null, carryLeft, fresh }
   */
  function statusOf(child, now) {
    const balance = Math.max(0, num(child.balance));
    const items = (child.items || []).slice().sort((a, b) => num(a.dueMs) - num(b.dueMs));
    // An approved deadline extension (finance.html) still running: rows it covers are not overdue yet.
    const ext = child.debt && child.debt.ext && now <= num(child.debt.ext.untilMs) ? num(child.debt.ext.coversMs) : 0;
    let carryLeft = 0; let next = null; let overdue = 0;
    items.forEach((it, i) => {
      const remaining = Math.max(0, num(it.amount) - num(it.paid));
      // The carried part of the first row is old-year debt: finance.html counts it as owed now.
      const carryRem = i === 0 ? Math.min(remaining, Math.max(0, num(it.carry) - num(it.paid))) : 0;
      const baseRem = remaining - carryRem;
      carryLeft += carryRem;
      if (carryRem > 0 && !ext) overdue += carryRem;
      if (baseRem > 0) {
        if (now > num(it.dueMs) && !(ext && num(it.dueMs) <= ext)) overdue += baseRem;
        else if (!next) next = { amount: baseRem, dueMs: num(it.dueMs), label: it.label };
      }
    });
    const fresh = now - num(child.madeAt) < FRESH_MS;
    // A fresh snapshot is finance.html's own Debt till; an old one is brought forward to today.
    const debt = Math.min(balance, fresh ? num(child.debt && child.debt.value) : overdue);
    if (balance <= 0) return { kind: 'cleared', debt: 0, next: null, carryLeft: 0, fresh };
    if (debt > 0) return { kind: 'overdue', debt, oldDebt: ext ? 0 : Math.min(debt, carryLeft), next, carryLeft, fresh };
    return { kind: 'plan', debt: 0, next, carryLeft, fresh };
  }

  /** Money paid this year, split: the carried debt is paid first, the rest went to this year's fee. */
  function paidSplit(snap) {
    const first = (snap.items || []).slice().sort((a, b) => num(a.dueMs) - num(b.dueMs))[0];
    const paid = Math.max(0, num(snap.paid)); const old = first ? Math.min(paid, num(first.carry), num(first.paid)) : 0;
    return { old, fee: paid - old };
  }

  function namesOf(list) {
    const n = list.filter(Boolean);
    if (n.length <= 1) return n[0] || 'mwanao';
    return n.slice(0, -1).join(', ') + ' na ' + n[n.length - 1];
  }

  /**
   * One SMS for a family. children: [{ name (first name), snapshot }]. Returns { text, parts }.
   * December (statement for next year while last year's debt is open): old-year debt + new year's first payment.
   */
  function smsFor({ school, year, children, link, now, december }) {
    const S = school || 'Socrates School';
    // A child may carry its status already worked out (the Worker's stored summary); otherwise it is computed.
    const st = children.map((c) => ({ c, s: c.status || statusOf(c.snapshot, now) }));
    const paid = st.reduce((t, x) => t + num(x.c.snapshot.paid), 0);
    const worst = st.some((x) => x.s.kind === 'overdue') ? 'overdue' : st.every((x) => x.s.kind === 'cleared') ? 'cleared' : 'plan';
    const debt = st.reduce((t, x) => t + (x.s.kind === 'overdue' ? x.s.debt : 0), 0);
    const nexts = st.map((x) => x.s.next).filter(Boolean).sort((a, b) => a.dueMs - b.dueMs);
    const firstDue = nexts.length ? nexts[0].dueMs : 0;
    const dueSum = nexts.filter((n) => eat(n.dueMs).toISOString().slice(0, 10) === eat(firstDue).toISOString().slice(0, 10)).reduce((t, n) => t + n.amount, 0);
    const carry = st.reduce((t, x) => t + x.s.carryLeft, 0);
    const fromYear = (children.find((c) => c.snapshot.carry && c.snapshot.carry.fromYear) || { snapshot: { carry: { fromYear: year - 1 } } }).snapshot.carry.fromYear;
    // Overdue money in two parts: last year's debt and this year's late fee. Same total as before.
    const oldDebt = st.reduce((t, x) => t + (x.s.kind === 'overdue' ? num(x.s.oldDebt) : 0), 0); const lateFee = debt - oldDebt;
    const split = children.map((c) => paidSplit(c.snapshot)); const paidOld = split.reduce((t, p) => t + p.old, 0); const paidFee = split.reduce((t, p) => t + p.fee, 0);
    const variants = [];
    const nameOpts = [namesOf(children.map((c) => c.name)), children.length > 1 ? 'watoto wako' : 'mwanao'];
    for (const names of nameOpts) {
      for (const short of [false, true]) {
        const head = `${S}: Taarifa ya ada ya ${names}:`;
        const due = (ms) => dateSw(ms, year, short);
        let bodies;
        if (december && carry > 0 && nexts.length) {
          bodies = [
            [` deni la ${fromYear} ni ${fmt(carry)} (lipa kabla ya 31 ${short ? 'Des' : 'Desemba'}). Ada ${year} malipo ya kwanza: ${fmt(dueSum)} kabla ya ${due(firstDue)}.`, 'Lipa/maoni'],
            [` deni ${fromYear}: ${fmt(carry)} (kabla ya 31 Des). Ada ${year}: ${fmt(dueSum)} kabla ya ${due(firstDue)}.`, 'Lipa/maoni'],
            [` deni ${fromYear}: ${fmt(carry)} sasa. Ada ${year}: ${fmt(dueSum)} kabla ya ${due(firstDue)}.`, 'Lipa/maoni'],
          ];
        } else if (worst === 'cleared') {
          bodies = [[` umelipa ${fmt(paid)}. Hongera, umemaliza.`, 'Ona/maoni'], [` Hongera, umemaliza.`, 'Maoni']];
        } else if (worst === 'overdue') {
          const L = 'Lipa/maoni'; const back = ', mwanao atarudishwa.';
          if (oldDebt > 0 && lateFee > 0) bodies = [[` lipa sasa deni la ${fromYear}: ${fmt(oldDebt)} na ada ${year} iliyochelewa: ${fmt(lateFee)}.`, L], [` lipa sasa deni ${fromYear}: ${fmt(oldDebt)} na ada ${year}: ${fmt(lateFee)}.`, L]];
          else if (oldDebt > 0) bodies = [...(paidOld > 0 ? [[` deni la ${fromYear}: umelipa ${fmt(paidOld)}, bado ${fmt(oldDebt)}. Lipa sasa${back}`, L], [` deni la ${fromYear} limebaki ${fmt(oldDebt)}. Lipa sasa${back}`, L]] : [[` deni la ${fromYear} ni ${fmt(oldDebt)}, limepita muda. Lipa sasa${back}`, L]]), [` deni la ${fromYear}: ${fmt(oldDebt)}. Lipa sasa${back}`, L], [` deni la ${fromYear}: ${fmt(oldDebt)}. Lipa sasa.`, L]];
          else bodies = [[` ada ${year}: umelipa ${fmt(paidFee)}. Umepita muda: lipa ${fmt(lateFee)} sasa${back}`, L], [` ada ${year}: lipa ${fmt(lateFee)} sasa (umepita muda)${back}`, L], [` ada ${year}: lipa ${fmt(lateFee)} sasa (umepita muda).`, L]];
        } else {
          bodies = [[` umelipa ${fmt(paid)}. Uko kwenye mpango.${nexts.length ? ` Kinachofuata: ${fmt(dueSum)} kabla ya ${due(firstDue)}.` : ''}`, 'Ona/lipa/maoni'],
            [` umelipa ${fmt(paid)}.${nexts.length ? ` Kinachofuata: ${fmt(dueSum)} kabla ya ${due(firstDue)}.` : ''}`, 'Lipa/maoni']];
        }
        for (const [body, label] of bodies) variants.push(`${head}${body} ${label}: ${link}`);
      }
    }
    for (const text of variants) { const c = smsCore.countSmsParts(text); if (c.parts === 1 && c.encoding === 'GSM-7') return { text, parts: 1, kind: worst, debt, paid }; }
    const text = variants[variants.length - 1];
    return { text, parts: smsCore.countSmsParts(text).parts, kind: worst, debt, paid };
  }

  // ------------------------------------------------------------------ amounts in words
  const EN = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const EN10 = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  function en999(n) {
    const h = Math.floor(n / 100); const r = n % 100;
    const t = r < 20 ? EN[r] : EN10[Math.floor(r / 10)] + (r % 10 ? '-' + EN[r % 10] : '');
    return [h ? EN[h] + ' hundred' : '', t].filter(Boolean).join(' and ');
  }
  function wordsEn(value) {
    let n = Math.round(num(value));
    if (!n) return 'Zero shillings only';
    const parts = [];
    for (const [size, word] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand'], [1, '']]) {
      const q = Math.floor(n / size); n %= size;
      if (q) parts.push(en999(q) + (word ? ' ' + word : ''));
    }
    const s = parts.join(' ');
    return s.charAt(0).toUpperCase() + s.slice(1) + ' shillings only';
  }
  const SW = ['', 'moja', 'mbili', 'tatu', 'nne', 'tano', 'sita', 'saba', 'nane', 'tisa'];
  const SW10 = ['', 'kumi', 'ishirini', 'thelathini', 'arobaini', 'hamsini', 'sitini', 'sabini', 'themanini', 'tisini'];
  function sw999(n) {
    const h = Math.floor(n / 100); const r = n % 100; const t = Math.floor(r / 10); const u = r % 10;
    const tens = t ? SW10[t] + (u ? ' na ' + SW[u] : '') : SW[u];
    return [h ? 'mia ' + SW[h] : '', tens].filter(Boolean).join(' na ');
  }
  function wordsSw(value) {
    let n = Math.round(num(value));
    if (!n) return 'Shilingi sifuri tu';
    const parts = [];
    for (const [size, word] of [[1e9, 'bilioni'], [1e6, 'milioni'], [1e3, 'elfu'], [1, '']]) {
      const q = Math.floor(n / size); n %= size;
      if (q) parts.push(word ? `${word} ${sw999(q)}` : sw999(q));
    }
    return 'Shilingi ' + parts.join(' na ') + ' tu';
  }

  /** The parts of a snapshot statusOf reads: re-computing from this gives exactly statusOf(snapshot). */
  function statusInputOf(snap) {
    return { balance: num(snap.balance), paid: num(snap.paid), madeAt: num(snap.madeAt), carry: snap.carry || null,
      debt: snap.debt ? { value: num(snap.debt.value), ext: snap.debt.ext || null } : { value: 0 },
      items: (snap.items || []).map((it) => ({ label: it.label, amount: num(it.amount), carry: num(it.carry), dueMs: num(it.dueMs), paid: num(it.paid) })) };
  }

  return { statusInputOf, MONTHS, FRESH_MS, dateSw, yearEndMs, statementYear, DEFAULT_SWITCH, parseSwitch, feeYearFor, statusOf, paidSplit, smsFor, namesOf, wordsEn, wordsSw, fmt };
});
