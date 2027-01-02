// One SMS to the director before each new year, only while that year's country calendar is not confirmed. Invented school data.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runNextCalendar } from '../src/nextcal.js';
import { _resetSenderCacheForTests } from '../src/send.js';
import { _resetFirebaseCachesForTests } from '../src/firebase.js';
import { call, makeWorld } from './helpers.js';
const SOC = 'socrates-school'; const at = (iso) => Date.parse(iso + '+03:00');
async function world() {
  const w = await makeWorld(); _resetSenderCacheForTests(); _resetFirebaseCachesForTests();
  w.swala = async (url, init, body) => (url.endsWith('/v1/sender-ids') ? { status: 200, json: { success: true, data: [] } } : { status: 202, json: { success: true, data: { messages: (body.recipients || []).map((r) => ({ to: r.to || r, message_uid: 'u1', status: 'queued', units: 1 })) } } });
  await call(worker, w, 'POST', '/hq/config', { email: 'hq@example.com', body: { mode: 'sandbox', sandboxSenderId: 'UPDATE' } }); await call(worker, w, 'POST', '/hq/wallet/adjust', { email: 'hq@example.com', body: { schoolId: SOC, bucket: 'test', units: 20, note: 't' } });
  w.env.DB.sqlite.exec(`INSERT INTO kazi_rounds (school_id, round, settings, updated_at) VALUES ('${SOC}', 'weeks-2027', '[]', 1)`);
  w.env.DB.sqlite.exec(`INSERT INTO rt_settings (school_id, kind, alert_phone) VALUES ('${SOC}', 'statement', '0686000001')`);
  w.sms = () => w.env.DB.sqlite.prepare("SELECT msisdn, text FROM messages WHERE ref LIKE 'calask%'").all(); w.reads = () => w.calls.filter((c) => c.url.includes('schoolCalendar')).length; return w;
}
test('asked once, from the day of the setting, with the link of the right year', async () => {
  const w = await world(); await runNextCalendar(w.env, at('2027-11-14T10:10:00')); await runNextCalendar(w.env, at('2027-11-15T15:00:00')); assert.equal(w.sms().length, 0); assert.equal(w.reads(), 0, 'nothing read before the day');
  await runNextCalendar(w.env, at('2027-11-15T10:10:00')); await runNextCalendar(w.env, at('2027-11-15T10:20:00')); await runNextCalendar(w.env, at('2027-11-16T10:10:00'));
  assert.equal(w.sms().length, 1); assert.equal(w.sms()[0].msisdn, '255686000001'); assert.match(w.sms()[0].text, /2028.*school_calendar\.html\?cyear=2028$/); assert.ok(w.sms()[0].text.length <= 160); assert.equal(w.reads(), 1, 'not read again after it was asked');
});
test('a confirmed year is never asked; the day can be changed or switched off', async () => {
  const w = await world(); w.rtdb['years/2028/schoolCalendar/country'] = { confirmedAt: 1 }; await runNextCalendar(w.env, at('2027-11-15T10:10:00')); assert.equal(w.sms().length, 0);
  const o = await world(); const set = (calAsk) => call(worker, o, 'POST', '/kazi/school-settings', { email: 'admin.socrates@example.com', body: { schoolId: SOC, settings: { calAsk } } });
  assert.equal((await set('02-30')).status, 400); assert.equal((await set('11-31')).status, 400); assert.equal((await set('')).status, 200); await runNextCalendar(o.env, at('2027-12-20T10:10:00')); assert.equal(o.sms().length, 0, 'never');
  assert.equal((await set('12-01')).status, 200); await runNextCalendar(o.env, at('2027-11-20T10:10:00')); assert.equal(o.sms().length, 0); await runNextCalendar(o.env, at('2027-12-01T10:10:00')); assert.equal(o.sms().length, 1);
});
