// Vyeti (certificates by SMS): per-school settings.
//
//  GET  /vyeti/settings?school=ID     any staff member of the school
//  POST /vyeti/settings { schoolId, settings }   roles allowed to send
import { HttpError } from './http.js';
import { getSchoolSettings } from './db.js';
import { assertCanSend } from './send.js';

export const VYETI_DEFAULTS = Object.freeze({
  auto: true, delayHours: 24, needsApproval: false,
  classTop: 5, subjectTop: 5, schoolTop: 5, improvedSchool: 10, improvedClass: 5, staffTop: 5, splitGroups: true,
  categories: { schoolOverall: true, classOverall: true, classSubject: true, improvedSchool: true, improvedClass: true, teachers: true, workers: true },
});

const int = (v, min, max, dflt) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : dflt; };

export function cleanSettings(input) {
  const o = input && typeof input === 'object' ? input : {};
  const D = VYETI_DEFAULTS;
  const cats = {};
  Object.keys(D.categories).forEach((k) => { cats[k] = o.categories && o.categories[k] !== undefined ? Boolean(o.categories[k]) : D.categories[k]; });
  return {
    auto: o.auto === undefined ? D.auto : Boolean(o.auto),
    delayHours: int(o.delayHours, 0, 24 * 30, D.delayHours),
    needsApproval: o.needsApproval === undefined ? D.needsApproval : Boolean(o.needsApproval),
    classTop: int(o.classTop, 1, 50, D.classTop),
    subjectTop: int(o.subjectTop, 1, 50, D.subjectTop),
    schoolTop: int(o.schoolTop, 1, 50, D.schoolTop),
    improvedSchool: int(o.improvedSchool, 1, 50, D.improvedSchool),
    improvedClass: int(o.improvedClass, 1, 50, D.improvedClass),
    staffTop: int(o.staffTop, 1, 50, D.staffTop),
    splitGroups: o.splitGroups === undefined ? D.splitGroups : Boolean(o.splitGroups),
    categories: cats,
  };
}

export async function readVyetiSettings(db, schoolId) {
  const row = await db.prepare('SELECT settings, updated_by, updated_at FROM vyeti_settings WHERE school_id = ?1').bind(schoolId).first();
  let parsed = null;
  try { parsed = row ? JSON.parse(row.settings) : null; } catch (_) { parsed = null; }
  return { settings: cleanSettings(parsed), updatedBy: row ? row.updated_by : null, updatedAt: row ? row.updated_at : null };
}

export async function getVyetiSettings(env, staff) {
  if (!staff.belongs) throw new HttpError(403, 'NOT_ALLOWED', 'Huna ruhusa kwa shule hii.', 'Not a member of this school.');
  return { ok: true, ...(await readVyetiSettings(env.DB, staff.schoolId)) };
}

export async function saveVyetiSettings(env, staff, body) {
  assertCanSend(staff, await getSchoolSettings(env.DB, staff.schoolId));
  const settings = cleanSettings(body.settings);
  const t = Date.now();
  await env.DB.prepare(
    `INSERT INTO vyeti_settings (school_id, settings, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(school_id) DO UPDATE SET settings = excluded.settings, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  ).bind(staff.schoolId, JSON.stringify(settings), staff.email, t).run();
  return { ok: true, settings, updatedBy: staff.email, updatedAt: t };
}
