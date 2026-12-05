// "Tuma tena" for refused certificate campaigns. Run: node tests/vyeti-resend.test.cjs
const assert = require('node:assert/strict');
const R = require('../shared/vyeti_resend.js');
const E = require('../shared/exam_awards_engine.js');
const core = require('../shared/sms_core.js');
const parts = (t) => core.countSmsParts(t).parts;
const L = (k) => `somapv2i.com/r/?k=${k}`;

// Real 4 Dec texts (refused by SwalaSMS), one single and one family.
const single = `Socrates School: Hongera! Abbygail Charles Mshona amepata vyeti 7 vya ubora katika Mwaka 2026 (nafasi 4 darasani, Kuhesabu nafasi 3, CRN nafasi 3, Sanaa nafasi 4, Communication nafasi 4, Afya nafasi 4). Pakua hapa: ${L('YJyPeApW3MF92w')}`;
const family = `Socrates School: Hongera! Vyeti vya ubora Mwaka 2026: Jeryson Noel Nkya (cheti 1) ${L('BLwBz0XQJPFUQA')}; Jonson Noel Nkya (cheti 1) ${L('RUnMV6QuMiiCWW')}`;
const capped = `Socrates School: Hongera! Yusra amepata vyeti 8 vya ubora katika Mwaka 2026 (shule 1, darasa 1, Developing Sports & Arts 1). Pakua hapa: ${L('IKe2hDbKltt5o5')}`;

// --- 1. Names + links come back out of every stored wording ---
{
  assert.deepEqual(R.parsePeople(single).map((p) => p.name), ['Abbygail Charles Mshona']);
  assert.deepEqual(R.parsePeople(family).map((p) => [p.name, p.key]), [['Jeryson Noel Nkya', 'BLwBz0XQJPFUQA'], ['Jonson Noel Nkya', 'RUnMV6QuMiiCWW']]);
  assert.deepEqual(R.parsePeople(capped).map((p) => p.name), ['Yusra']);
  const link = L('AbCdEfGhIjKlMn');
  const opts = { school: 'Socrates School', countParts: parts, clean: core.cleanText };
  const grad = E.familySms({ ...opts, examTitle: '', people: [{ kind: 'graduand', name: 'JOHN PAUL', link, values: { darasa: 'Darasa la Saba', mwaka: 2026 } }] }).text;
  const grads = E.familySms({ ...opts, examTitle: '', people: [{ kind: 'graduand', name: 'JOHN PAUL', link }, { kind: 'graduand', name: 'ANNA PAUL', link: L('ZzCdEfGhIjKlMn') }] }).text;
  const staff = E.familySms({ ...opts, examTitle: 'Mwaka 2026', people: [{ kind: 'staff', name: 'NEEMA JOSEPH', link, values: { nafasi: 'wa 2', kundi: 'walimu bora wa Msingi' } }] }).text;
  assert.deepEqual(R.parsePeople(grad).map((p) => p.name), ['John Paul']);
  assert.deepEqual(R.parsePeople(grads).map((p) => p.name), ['John Paul', 'Anna Paul']);
  assert.deepEqual(R.parsePeople(staff).map((p) => p.name), ['Neema Joseph']);
  assert.equal(R.parsePeople('Socrates School: hakuna kiungo'), null);
  assert.equal(R.examTitleFromCampaign('Vyeti • Mwaka 2026'), 'Mwaka 2026');
  assert.equal(R.examTitleFromCampaign('Vyeti • Mwaka 2026 (tena)'), 'Mwaka 2026');
}

// --- 2. Only numbers that did not receive it; unknown outcomes are never resent ---
{
  const campaign = [
    { msisdn: '255700000001', text: single, ref: 'A', status: 'failed' },
    { msisdn: '255700000002', text: family, ref: 'B,C', status: 'failed' },
    { msisdn: '255700000003', text: capped, ref: 'D', status: 'failed' }, // received later in another campaign
    { msisdn: '255700000004', text: single.replace('YJyPeApW3MF92w', 'QQQQQQQQQQQQQQ'), ref: 'E', status: 'unknown' },
    { msisdn: '255700000005', text: single.replace('YJyPeApW3MF92w', 'WWWWWWWWWWWWWW'), ref: 'F', status: 'rejected' },
    { msisdn: '255700000001', text: single, ref: 'A', status: 'failed' }, // same number twice
  ];
  const other = [{ msisdn: '255700000003', text: 'x', status: 'delivered' }, { msisdn: '255700000005', text: 'y', status: 'pending' }];
  const t = R.resendTargets({ campaignMessages: campaign, allCertMessages: campaign.concat(other) });
  assert.deepEqual(t.targets.map((x) => x.msisdn), ['255700000001', '255700000002']);
  assert.deepEqual(t.received, ['255700000003']);
  assert.deepEqual(t.uncertain.sort(), ['255700000004', '255700000005']);
  assert.equal(t.total, 5);
  assert.deepEqual(t.targets[1].keys, ['BLwBz0XQJPFUQA', 'RUnMV6QuMiiCWW']);
}

// --- 3. Wording: original text untouched, or the user's own text with the SAME links ---
{
  const targets = R.resendTargets({ campaignMessages: [
    { msisdn: '255700000001', text: single, ref: 'A', status: 'failed' },
    { msisdn: '255700000002', text: family, ref: 'B,C', status: 'failed' },
  ], allCertMessages: [] }).targets;
  const base = { targets, school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText };
  const orig = R.buildResend({ ...base, wording: 'original' });
  assert.equal(orig.problems.length, 0);
  assert.equal(orig.messages[0].text, single);
  assert.equal(orig.messages[1].text, family);
  assert.equal(orig.messages[0].phone, '+255700000001');
  const plain = R.buildResend({ ...base, wording: 'custom' });
  assert.equal(plain.problems.length, 0);
  assert.equal(plain.messages[0].text, `Socrates School: Vyeti vya ubora vya Abbygail Charles Mshona, Mwaka 2026: ${L('YJyPeApW3MF92w')}`);
  assert.equal(plain.messages[1].text, `Socrates School: Vyeti vya ubora Mwaka 2026: Jeryson Noel Nkya ${L('BLwBz0XQJPFUQA')}; Jonson Noel Nkya ${L('RUnMV6QuMiiCWW')}`);
  assert.ok(plain.messages.every((m) => m.parts === 1));
  const own = R.buildResend({ ...base, wording: 'custom', templates: { single: '{shule}: {jina} - cheti: {kiungo}', family: '{shule}: {orodha}' } });
  assert.equal(own.messages[0].text, `Socrates School: Abbygail Charles Mshona - cheti: ${L('YJyPeApW3MF92w')}`);
  // Problems stop the send: a text without the link, braces left, or more than 2 SMS.
  const noLink = R.buildResend({ ...base, wording: 'custom', templates: { single: '{shule}: Vyeti vya {jina}' } });
  assert.match(noLink.problems[0].reason, /Kiungo/);
  const braces = R.buildResend({ ...base, wording: 'custom', templates: { single: '{shule}: {jina} {kiungo} {darasa}' } });
  assert.match(braces.problems[0].reason, /\{ \}/);
  const long = R.buildResend({ ...base, wording: 'custom', templates: { single: '{shule}: ' + 'x'.repeat(320) + ' {jina} {kiungo}' } });
  assert.match(long.problems[0].reason, /SMS 3/);
}

// --- 4. The real 4 Dec campaign shape: 140 numbers, 150 links, all readable ---
{
  const many = [];
  for (let i = 0; i < 130; i++) many.push({ msisdn: `2557100${String(i).padStart(5, '0')}`, text: single.replace('YJyPeApW3MF92w', `K${String(i).padStart(13, '0')}`), status: 'failed' });
  for (let i = 0; i < 10; i++) many.push({ msisdn: `2557200${String(i).padStart(5, '0')}`, text: family.replace('BLwBz0XQJPFUQA', `F${String(i).padStart(13, '0')}`).replace('RUnMV6QuMiiCWW', `G${String(i).padStart(13, '0')}`), status: 'failed' });
  const t = R.resendTargets({ campaignMessages: many, allCertMessages: many });
  assert.equal(t.targets.length, 140);
  assert.equal(t.targets.reduce((s, x) => s + x.keys.length, 0), 150);
  const b = R.buildResend({ targets: t.targets, wording: 'custom', school: 'Socrates School', examTitle: 'Mwaka 2026', countParts: parts, clean: core.cleanText });
  assert.equal(b.problems.length, 0);
  assert.equal(b.messages.length, 140);
}

console.log('vyeti resend OK');
