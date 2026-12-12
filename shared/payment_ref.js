/*
 * SoMAp: is this a real payment reference (bank / NMB / M-Pesa slip number)?
 *
 * Used by every payment form (finance.html Record Payment, transport payments, the parent form).
 * A payment without a real reference cannot be checked against the bank or against double use,
 * so it is refused. Rejected: empty, "N/A"-style words, dates typed as references (10032026,
 * 2026-03-10, 10/03/26), names and words (REHEMACONFIRM, MNYORE, APPROVED), too short, all one
 * repeated character, no digits.
 * Pure function: no database, no clock.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomapPaymentRef = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PLACEHOLDERS = new Set(['NA', 'NIL', 'NONE', 'NO', 'NULL', 'CASH', 'BANK', 'NMB', 'CRDB', 'MPESA', 'TIGOPESA', 'AIRTEL', 'REF', 'TEST', 'PAID', 'SLIP', 'RISITI', 'HAKUNA']);
  const WORDS = /(CONF[IA]RM|APPROV|IDHINI|PAID|CASH|LIPWA|MALIPO|RISITI|HAKUNA|ADMIN|MNYORE|REHEMA|REHM|RHMA|SOMAP|CHRIST|FROM|REFUND|PARENT|MZAZI|TEACHER|MWALIMU|SEEN)/;

  /** Upper case, no spaces or separators. */
  function normalize(raw) {
    return String(raw == null ? '' : raw).toUpperCase().replace(/[\s.\-_/\\#$[\]:,;'"`]+/g, '');
  }

  function validDay(d, m, y) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    return y === undefined || (y >= 2000 && y <= 2099) || (y >= 0 && y <= 99);
  }

  /** True when the text is only a calendar date (any common order, with or without separators). */
  function looksLikeDate(raw) {
    const s = String(raw == null ? '' : raw).trim();
    let m = s.match(/^(\d{1,4})[\s./\-](\d{1,2})[\s./\-](\d{1,4})$/);
    if (m) {
      const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
      return (m[1].length === 4 && validDay(c, b, a)) || validDay(a, b, c) || validDay(b, a, c);
    }
    const d = s.replace(/\s+/g, '');
    if (!/^\d{6}$|^\d{8}$/.test(d)) return false;
    if (d.length === 8) {
      const ddmmyyyy = validDay(+d.slice(0, 2), +d.slice(2, 4), +d.slice(4)) && +d.slice(4) >= 2000;
      const yyyymmdd = +d.slice(0, 4) >= 2000 && +d.slice(0, 4) <= 2099 && validDay(+d.slice(6), +d.slice(4, 6));
      const mmddyyyy = validDay(+d.slice(2, 4), +d.slice(0, 2), +d.slice(4)) && +d.slice(4) >= 2000;
      return ddmmyyyy || yyyymmdd || mmddyyyy;
    }
    return validDay(+d.slice(0, 2), +d.slice(2, 4), +d.slice(4)) && +d.slice(4) >= 20 && +d.slice(4) <= 40;
  }

  /**
   * check(raw) -> { ok, ref, reason, message }
   *   ref: the normalized reference (store/compare this)
   *   message: short Swahili + English text to show the person typing
   */
  function check(raw) {
    const ref = normalize(raw);
    const no = (reason, message) => ({ ok: false, ref, reason, message });
    if (!ref) return no('EMPTY', 'Andika namba ya kumbukumbu (reference) ya benki / Enter the bank reference.');
    if (PLACEHOLDERS.has(ref) || /^N\/?A$/.test(ref)) return no('PLACEHOLDER', `"${String(raw).trim()}" si namba ya kumbukumbu / is not a reference.`);
    if (looksLikeDate(raw) || looksLikeDate(ref)) return no('DATE', `"${String(raw).trim()}" ni tarehe, si namba ya kumbukumbu / is a date, not a reference.`);
    if (ref.length < 6) return no('SHORT', 'Namba ya kumbukumbu ni fupi mno (angalau herufi 6) / Reference is too short (6+ characters).');
    if (/^(.)\1+$/.test(ref)) return no('REPEATED', 'Namba ya kumbukumbu si sahihi / Reference is not valid.');
    if (!/\d/.test(ref)) return no('NO_DIGITS', `"${String(raw).trim()}" ni jina/neno, si namba ya kumbukumbu / is a name or word, not a reference.`);
    const digits = (ref.match(/\d/g) || []).length;
    if (digits < 3 && ref.length < 10) return no('FEW_DIGITS', `"${String(raw).trim()}" si namba ya kumbukumbu ya benki / is not a bank reference.`);
    if (WORDS.test(ref) && digits < 6) return no('WORD', `"${String(raw).trim()}" ni neno, si namba ya kumbukumbu / is a word, not a reference.`);
    return { ok: true, ref, reason: '', message: '' };
  }

  return { normalize, looksLikeDate, check };
});
