/*
 * SoMAp Vyeti — "Tuma tena" (resend a refused / failed certificate campaign).
 * Pure functions (no DOM, no network). Used by smshtml/vyeti.js and tests/vyeti-resend.test.cjs.
 *
 * Rules
 *  - The certificates ALREADY stored are reused: every message keeps its own links (no redrawing).
 *  - Only numbers that did not receive a certificate SMS: a number with a received message in ANY
 *    certificate campaign of the school is skipped. A message whose outcome is unknown/pending is
 *    also skipped (it may have gone out) and counted separately, so nobody can get it twice.
 *  - Wording: the original stored text, or the user's own text with {shule} {mtihani} {jina} {kiungo}
 *    (one child) and {orodha} (several children on one number). Each message must keep all its links,
 *    have no { } left and be at most 2 SMS parts.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomapVyetiResend = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RECEIVED = ['queued', 'sent', 'delivered', 'processing', 'accepted', 'scheduled'];
  const UNCERTAIN = ['unknown', 'pending'];
  const NOT_RECEIVED = ['failed', 'rejected', 'dryrun', 'not_sent'];
  const LINK_RE = /somapv2i\.com\/r\/\?k=([A-Za-z0-9]{14})/g;
  const NAME = "[A-Z][A-Za-z'.-]*(?: [A-Za-z][A-Za-z'.-]*)*";
  const MAX_PARTS = 2;

  const DEFAULT_RESEND = {
    single: '{shule}: Vyeti vya ubora vya {jina}, {mtihani}: {kiungo}',
    family: '{shule}: Vyeti vya ubora {mtihani}: {orodha}',
  };

  const linksOf = (text) => Array.from(String(text || '').matchAll(LINK_RE)).map((m) => m[0]);
  const keysOf = (text) => Array.from(String(text || '').matchAll(LINK_RE)).map((m) => m[1]);

  /** "Vyeti • Mwaka 2026" -> "Mwaka 2026" (also drops a " (tena)" suffix). */
  function examTitleFromCampaign(name) {
    return String(name || '').replace(/^Vyeti\s*•\s*/, '').replace(/\s*\(tena\)\s*$/i, '').trim();
  }

  /** Names + links in a stored certificate SMS, in order. null when a name cannot be found for every link. */
  function parsePeople(text) {
    const t = String(text || '');
    const found = Array.from(t.matchAll(LINK_RE));
    if (!found.length) return null;
    const people = [];
    let from = 0;
    for (const m of found) {
      const before = t.slice(from, m.index);
      from = m.index + m[0].length;
      const pats = [
        new RegExp(`(${NAME}) \\((?:vyeti \\d+|cheti 1|cheti cha kuhitimu)\\) $`), // family: "Name (vyeti 3) link"
        new RegExp(`Hongera!? (?:Mwanao )?(${NAME}?)(?:!| ame| umekuwa)`), // single student / graduand / staff sentence
        new RegExp(`(?:: |; )(${NAME}) $`), // "Pakua vyeti: Name link; Name link"
      ];
      let name = null;
      for (const re of pats) { const x = before.match(re); if (x) { name = x[1].trim(); break; } }
      if (!name) return null;
      people.push({ name, link: m[0], key: m[1] });
    }
    return people;
  }

  /**
   * Who to resend to.
   * campaignMessages: messages of the campaign being resent ({ msisdn, text, ref, status }).
   * allCertMessages: messages of EVERY certificate campaign of the school (including this one).
   * Returns { targets: [{ msisdn, text, ref, keys }], received, uncertain, total }.
   */
  function resendTargets({ campaignMessages, allCertMessages }) {
    const got = new Set();
    const maybe = new Set();
    (allCertMessages || []).forEach((m) => {
      const s = String(m.status || '').toLowerCase();
      if (RECEIVED.includes(s)) got.add(m.msisdn);
      else if (UNCERTAIN.includes(s)) maybe.add(m.msisdn);
    });
    const targets = []; const received = []; const uncertain = [];
    const seen = new Set();
    (campaignMessages || []).forEach((m) => {
      if (!m.msisdn || !m.text || seen.has(m.msisdn)) return;
      seen.add(m.msisdn);
      if (got.has(m.msisdn)) { received.push(m.msisdn); return; }
      if (maybe.has(m.msisdn)) { uncertain.push(m.msisdn); return; }
      const s = String(m.status || '').toLowerCase();
      if (!NOT_RECEIVED.includes(s)) { uncertain.push(m.msisdn); return; }
      targets.push({ msisdn: m.msisdn, text: m.text, ref: m.ref || null, keys: keysOf(m.text) });
    });
    return { targets, received, uncertain, total: seen.size };
  }

  const fill = (tpl, v) => String(tpl || '').replace(/\{(\w+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(v, k) ? String(v[k]) : all));

  /**
   * Final texts. wording: 'original' | 'custom'. templates: { single, family } (custom only).
   * countParts(text) -> parts; clean(text) -> text. Returns { messages, problems }.
   */
  function buildResend({ targets, wording, templates, school, examTitle, countParts, clean }) {
    const tidy = clean || ((s) => String(s).replace(/\s+/g, ' ').trim());
    const T = { ...DEFAULT_RESEND, ...(templates || {}) };
    const messages = []; const problems = [];
    (targets || []).forEach((tg) => {
      let text = tg.text;
      if (wording === 'custom') {
        const people = parsePeople(tg.text);
        if (!people) { problems.push({ msisdn: tg.msisdn, reason: 'Majina hayakusomeka kwenye ujumbe wa awali' }); return; }
        const v = { shule: school || '', mtihani: examTitle || '' };
        text = people.length === 1
          ? fill(T.single, { ...v, jina: people[0].name, kiungo: people[0].link })
          : fill(T.family, { ...v, orodha: people.map((p) => `${p.name} ${p.link}`).join('; ') });
        text = tidy(text);
      }
      const parts = countParts ? countParts(text) : Math.ceil(text.length / 153);
      const lost = linksOf(tg.text).filter((l) => !text.includes(l));
      if (lost.length) problems.push({ msisdn: tg.msisdn, reason: `Kiungo ${lost.length} kimepotea` });
      else if (/[{}]/.test(text)) problems.push({ msisdn: tg.msisdn, reason: 'Kuna { } ambazo hazijajazwa' });
      else if (parts > MAX_PARTS) problems.push({ msisdn: tg.msisdn, reason: `SMS ${parts} (zaidi ya ${MAX_PARTS})` });
      messages.push({ phone: '+' + tg.msisdn, msisdn: tg.msisdn, text, ref: tg.ref, parts, keys: keysOf(text) });
    });
    return { messages, problems };
  }

  return { RECEIVED, UNCERTAIN, DEFAULT_RESEND, MAX_PARTS, linksOf, keysOf, examTitleFromCampaign, parsePeople, resendTargets, buildResend, fill };
});
