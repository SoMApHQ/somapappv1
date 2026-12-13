/*
 * SoMAp "Ada" — the fee table shown to parents by the Ada SMS link (somapv2i.com/ada/?k=...).
 *
 * THIS FILE IS THE ONLY SOURCE for that page and for smshtml/ada.html. It is NOT Finance:
 * nothing here is written to feesStructure, installmentPlans, finance, transportCatalog
 * or remedial. Finance for a year is set separately in SoMAp.
 *
 * Next year: copy the whole 2027 block, change the year key and the figures. No code changes.
 * The year in the SMS and on the page always comes from here (and from the link).
 * tests/ada.test.cjs checks that every total below adds up.
 *
 * Dates: a window [month, day, yearOffset] — yearOffset -1 = the year BEFORE the fee year
 * (e.g. Mkupuo 1 opens 1 December 2026 for 2027 fees).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomapAdaFees = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHOOL = {
    name: 'SOCRATES PRE AND PRIMARY SCHOOL',
    shortName: 'Socrates School',
    tagline: 'English Medium · Uswahilini, Arusha',
    box: 'S.L.P 14256, Arusha',
    phones: ['0686 828 732', '0689 649 822'],
    director: { name: 'Mwl. Mnyore', phone: '0686 828 732' },
    email: 'socratesschool2020@gmail.com',
  };

  // Windows of the 6 instalments; the 4 exam-class instalments use the first four.
  const W = {
    m1: { from: [12, 1, -1], to: [1, 10, 0], text: '1 Desemba – 10 Januari' },
    m2: { from: [3, 1, 0], to: [3, 15, 0], text: '1 – 15 Machi' },
    m3: { from: [4, 1, 0], to: [4, 15, 0], text: '1 – 15 Aprili' },
    m4: { from: [5, 1, 0], to: [5, 15, 0], text: '1 – 15 Mei' },
    m5: { from: [7, 1, 0], to: [7, 15, 0], text: '1 – 15 Julai' },
    m6: { from: [9, 1, 0], to: [9, 15, 0], text: '1 – 15 Septemba' },
  };
  const SIX = [W.m1, W.m2, W.m3, W.m4, W.m5, W.m6];
  const FOUR = [W.m1, W.m2, W.m3, W.m4];
  const MONTHLY = (amount) => ({ amount, doubleMonths: [1, 7], freeMonths: [11, 12] });

  const Y2027 = {
    year: 2027,
    school: SCHOOL,
    // "Lipa yote mapema": before 15 December of the year before (end of that day, Tanzania time).
    earlyDeadline: [12, 15, -1],
    earlyDeadlineText: '15 Desemba',
    // The earlier offer (ada + remedial together for Class 4/6/7, about 200,000 off for Class 2/3/5) ended on
    // 10 November of the year before. Anyone who paid for this year by then is handled child by child, never by
    // the automatic "lipa yote" proposal.
    earlyOfferCutoff: [11, 10, -1],
    earlyOfferCutoffText: '10 Novemba',
    // Which fee plan each class (SoMAp's canonical class names) follows.
    classPlan: {
      'Baby Class': 'chekechea',
      'Middle Class': 'chekechea',
      'Pre Unit Class': 'preunit',
      'Class 1': 'c1',
      'Class 2': 'c23',
      'Class 3': 'c23',
      'Class 4': 'c4',
      'Class 5': 'c5',
      'Class 6': 'c6',
      'Class 7': 'c7',
    },
    plans: {
      chekechea: {
        title: 'Chekechea (Baby na Middle)', yearFee: 408000, reduced: true, graduation: 10000,
        monthly: { ...MONTHLY(34000), total: 408000 },
        twice: { amounts: [204000, 204000], when: ['Januari', 'Julai'], total: 408000 },
        early: null, instalments: null,
      },
      preunit: {
        title: 'Pre-Unit', yearFee: 456000, reduced: true, graduation: 45000,
        monthly: { ...MONTHLY(38000), total: 456000 },
        twice: { amounts: [228000, 228000], when: ['Januari', 'Julai'], total: 456000 },
        early: null, instalments: null,
      },
      c1: {
        title: 'Darasa la 1', yearFee: 564000, reduced: true, graduation: 10000,
        monthly: { ...MONTHLY(47000), total: 564000 },
        twice: { amounts: [282000, 282000], when: ['Januari', 'Julai'], total: 564000 },
        early: null, instalments: null,
      },
      c23: {
        title: 'Darasa la 2 na la 3', yearFee: 719000, graduation: 10000,
        instalments: { count: 6, amounts: [242000, 72000, 66000, 121000, 121000, 97000], windows: SIX, total: 719000 },
        monthly: { ...MONTHLY(62000), total: 744000 },
        twice: { amounts: [345000, 345000], when: ['Januari', 'Julai'], total: 690000 },
        early: 619000,
      },
      c5: {
        title: 'Darasa la 5', yearFee: 854000, graduation: 10000,
        instalments: { count: 6, amounts: [227000, 119000, 114000, 165000, 134000, 95000], windows: SIX, total: 854000 },
        monthly: { ...MONTHLY(73000), total: 876000 },
        twice: { amounts: [415000, 415000], when: ['Januari', 'Julai'], total: 830000 },
        early: 754000,
      },
      c4: {
        title: 'Darasa la 4', yearFee: 884000, exam: true, remedial: true, graduation: 10000,
        instalments: { count: 4, amounts: [356000, 195000, 190000, 143000], windows: FOUR, total: 884000 },
        monthly: null,
        // Exam class (director, 2026-12-08): no "mara 2". Only mikupuo 4 or lipa yote mapema.
        twice: null,
        early: 794000,
      },
      c6: {
        title: 'Darasa la 6', yearFee: 929000, exam: true, remedial: true, graduation: 45000,
        instalments: { count: 4, amounts: [356000, 195000, 190000, 188000], windows: FOUR, total: 929000 },
        monthly: null,
        // Exam class (director, 2026-12-08): no "mara 2". Only mikupuo 4 or lipa yote mapema.
        twice: null,
        early: 794000,
      },
      c7: {
        title: 'Darasa la 7', yearFee: 929000, exam: true, remedial: true, graduation: 45000,
        instalments: { count: 4, amounts: [356000, 195000, 190000, 188000], windows: FOUR, total: 929000 },
        monthly: null,
        // Exam class (director, 2026-12-08): no "mara 2". Only mikupuo 4 or lipa yote mapema.
        twice: null,
        early: 794000,
      },
    },
    examNote: 'Madarasa ya mitihani (4, 6 na 7): tunaomba mzazi amalize malipo yote kabla ya Julai.',
    reducedNote: 'Ada tayari imepunguzwa',
    remedial: {
      classes: ['Class 4', 'Class 6', 'Class 7'],
      perMonth: 10000,
      amounts: [50000, 30000, 30000, 10000],
      // Month keys under remedial/payments/{year}/{studentId}/ (dashboard remedial card): Mkupuo 1-4.
      keys: ['01', '03', '04', '05'],
      windows: FOUR,
      total: 120000,
      note: 'Inachukua nafasi ya michango ya "joint" na "ream". Haijumuishwi kwenye ada.',
    },
    included: [
      'Graduation: Tshs 10,000 (Pre-Unit, Darasa la 6 na la 7: Tshs 45,000) — imo ndani ya ada.',
      'Vitabu vinapatikana shuleni (hadi vitatu).',
    ],
    // The joining form is no longer paid at school: it is filled online and paid at NMB (somapv2i.com/fj/).
    joiningForm: { amount: 10000, link: 'fj/', text: 'somapv2i.com/fj/' },
    atSchool: [
      { label: 'Tracksuit na fulana zenye nembo ya shule', amount: 38000 },
      { label: 'Sare za wasichana (sweta, shati, sketi na kofia)', amount: 50000 },
      { label: 'Sare za wavulana (sweta, shati, suruali na kofia)', amount: 45000 },
    ],
    bank: {
      bank: 'NMB PLC',
      accountName: 'SOCRATES INVESTMENT LIMITED',
      accountNumber: '42810009574',
      notes: [
        'Malipo yote (ada, usafiri na remedial) ni kupitia NMB.',
        'Andika jina la mtoto (si la mzazi) kwenye fomu ya benki.',
        'Shule haipokei fedha taslimu (cash).',
        'Risiti na taarifa zote za malipo zinaonekana kwenye SoMAp.',
      ],
    },
    transport: {
      note: 'Nauli kwa mwezi, inalipwa NMB.',
      bands: [
        { amount: 33000, stops: ['Jirani na shule', 'Mazengo', 'Mbezi', 'Msikitini', 'Mlimani RC', 'Uswahilini Kanisani', 'International', 'Kona Dampo', 'Mauwa', 'Mwisho wa Fensi', 'Ghati', 'Mnara wa Halotel'] },
        { amount: 36000, stops: ['Sinoni', 'Kidemi', 'Soko Mjinga', 'Mnara wa Voda', 'Mbugani (kwenye lami tu)'] },
        { amount: 41000, stops: ['Glorious', 'Ushirika', 'Tanga Kona', 'Njia Mtoni', 'Kaburi Moja', 'Kwa Malaika', 'Savanna', 'Dampo', 'Darajani', 'Kikwete Road', 'Boma Kubwa', 'Kiwetu Pazuri', 'Umoja Road', 'Njiro Ndogo', 'King David'] },
        { amount: 46000, stops: ['Chavda', 'Matokeo', 'Milano', 'Jamhuri', 'Felix Mrema', 'Lemara', 'Bonisite', 'Intel', 'Patel', 'Terrati', 'Si Mbaoil'] },
        { amount: 49000, stops: ['Mapambazuko', 'Mkono wa Madukani', 'Soweto', 'Mianzini Barabarani', 'Eliboru JR', 'Green Valley', 'Country Coffee', 'Maua', 'Pepsi', 'Majengo'] },
        { amount: 54000, stops: ['Sanawari', 'Sekei', 'Shabani', 'Kimandolu', 'Kijenge', 'Mkono wa Shuleni'] },
        { amount: 74000, stops: ['Suye', 'Moshono', 'Nado', 'Mwanama Reli', 'Kisongo'] },
        { amount: 88000, stops: ['Kiserian', 'Chekereni', 'Duka Bovu', 'Tengeru', 'Ngulelo', 'Kwamrefu', 'Shangarai', 'Atomic'] },
      ],
    },
  };

  const years = { 2027: Y2027 };
  const yearList = () => Object.keys(years).map(Number).sort((a, b) => a - b);
  // Finance is the source of the figures: a page that received the year's Finance fees installs the
  // table rebuilt from them (shared/ada_finance.js). Without it, the table above is the fallback.
  const live = {};
  return {
    years,
    yearList,
    latestYear: () => yearList().slice(-1)[0],
    forYear: (y) => live[Number(y)] || years[Number(y)] || null,
    staticYear: (y) => years[Number(y)] || null,
    setLive: (y, table) => { if (table && Number(table.year) === Number(y) && years[Number(y)]) live[Number(y)] = table; },
  };
});
