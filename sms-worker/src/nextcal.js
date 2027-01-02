// The calendar of later years (master list item 8, 2 Jan 2027): before each new year the director gets ONE SMS with the link where the
// country's calendar is uploaded or confirmed (school_calendar.html?cyear=<year>), only when that year is not confirmed yet. Nobody else gets it.
// The day is a setting of the school (calAsk 'MM-DD', default 15 November; empty = never). What was done is kept in kazi_rounds ('calask-<year>').
import smsCore from '../../shared/sms_core.js';
import { _k } from './kazi.js';
import { createFirebaseReader } from './firebase.js';
import { eatMinutes, nightAt, schoolSettings } from './kazisettings.js';
import { sendOneSms } from './one_sms.js';
import { eatDay } from './scheme.js';

const HOUR_FROM = 10 * 60; // asked between 10 and 11 in the morning, tried again the next day if it could not be sent
export async function runNextCalendar(env, now) {
  const today = eatDay(now); const m = eatMinutes(now);
  if (Number(today.slice(5, 7)) < 7 || m < HOUR_FROM || m >= HOUR_FROM + 60) return null; // nothing is read for most of the year
  const db = env.DB; const year = Number(today.slice(0, 4)) + 1; const round = `calask-${year}`; const out = [];
  const { results } = await db.prepare("SELECT DISTINCT school_id FROM kazi_rounds WHERE round GLOB 'weeks-[0-9]*' AND school_id NOT IN (SELECT school_id FROM kazi_rounds WHERE round = ?1)").bind(round).all();
  for (const { school_id: schoolId } of results || []) {
    const ss = await schoolSettings(db, schoolId);
    if (!ss.calAsk || today.slice(5) < ss.calAsk || nightAt(now, ss.night)) continue;
    const c = await createFirebaseReader(env).get(`${schoolId === 'socrates-school' ? '' : `schools/${schoolId}/`}years/${year}/schoolCalendar/country`);
    let word = 'confirmed';
    if (!(c && c.confirmedAt)) {
      const r = await db.prepare("SELECT alert_phone FROM rt_settings WHERE school_id = ?1 AND alert_phone IS NOT NULL AND alert_phone != '' LIMIT 1").bind(schoolId).first();
      const p = smsCore.normalizeTzPhone((r && r.alert_phone) || ''); if (p.status !== 'VALID') continue;
      const link = `${_k.SITE}/workershtml/Toworkertaskshtml/school_calendar.html?cyear=${year}`;
      const text = [`${_k.schoolSms(schoolId)}: kalenda ya ${year} bado. Pakia au thibitisha: ${link}`, `Kalenda ya ${year} bado. Pakia au thibitisha: ${link}`].find((t) => _k.onePart(t));
      const s = await sendOneSms(env, { schoolId, msisdn: p.msisdn, text, ref: round, seed: `somap-calask:${schoolId}:${year}`, actor: 'auto:calendar', purpose: 'other', name: `Kalenda ya ${year} • mkurugenzi`, refPrefix: 'calask', perPhoneDay: 20 });
      if (!s || s.held) { out.push({ schoolId, held: (s && s.held) || 'ERROR' }); continue; }
      word = 'asked';
    }
    await db.prepare("INSERT INTO kazi_rounds (school_id, round, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, 'auto:calendar', ?4) ON CONFLICT(school_id, round) DO NOTHING").bind(schoolId, round, JSON.stringify({ done: word }), now).run();
    out.push({ schoolId, year, done: word });
  }
  return out;
}
