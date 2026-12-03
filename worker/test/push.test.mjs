import ece from 'http_ece';
import nodeCrypto from 'node:crypto';
import { encryptPayload, b64urlEncode } from '../src/push.js';
import { decide } from '../src/index.js';
import assert from 'node:assert/strict';

// 1. Encryption round-trip: phone side keys
const ua = nodeCrypto.createECDH('prime256v1'); ua.generateKeys();
const auth = nodeCrypto.randomBytes(16);
const sub = { endpoint: 'https://push.example/x', keys: { p256dh: b64urlEncode(ua.getPublicKey()), auth: b64urlEncode(auth) } };
const msg = JSON.stringify({ title: '💧 Час попити води', body: 'Сьогодні 1 200 з 2 000 мл' });
const body = Buffer.from(await encryptPayload(sub, msg));
const plain = ece.decrypt(body, { version: 'aes128gcm', privateKey: ua, authSecret: auth });
assert.equal(plain.toString('utf8'), msg);
console.log('encryption round-trip OK');

// 2. Scheduling logic (Kyiv time)
const at = (hhmm, day = '2026-12-03') => new Date(`${day}T${hhmm}:00+02:00`).getTime();
const base = { sub, tz: 'Europe/Kyiv', goal: 2000, total: 500, day: '2026-12-03',
  reminders: { enabled: true, start: '08:00', end: '22:00', interval: 90, smart: true }, lastDrink: 0, lastNotified: 0 };
const t = (name, u, now, expect) => { const r = decide({ ...base, ...u }, now); assert.equal(!!r, expect, name); console.log((expect ? 'SEND ' : 'skip ') + name + (r ? ' → ' + r.body : '')); };
t('before window 07:30', {}, at('07:30'), false);
t('window start 08:00, nothing yet', { total: 0, day: '2026-12-02' }, at('08:00'), true);
t('after 22:00', {}, at('22:10'), false);
t('drank 30 min ago (smart)', { lastDrink: at('12:00') }, at('12:30'), false);
t('drank 90 min ago (smart)', { lastDrink: at('12:00') }, at('13:30'), true);
t('notified 40 min ago', { lastNotified: at('12:00') }, at('12:40'), false);
t('notified 90 min ago', { lastNotified: at('12:00') }, at('13:30'), true);
t('goal met (smart)', { total: 2100, lastNotified: at('09:00') }, at('15:00'), false);
t('goal met (not smart)', { total: 2100, lastNotified: at('09:00'), reminders: { ...base.reminders, smart: false } }, at('15:00'), true);
t('not smart ignores recent drink', { lastDrink: at('14:50'), lastNotified: at('13:00'), reminders: { ...base.reminders, smart: false } }, at('15:00'), true);
t('stale total from yesterday counts as 0', { total: 5000, day: '2026-12-02', lastNotified: at('09:00') }, at('15:00'), true);
t('disabled', { reminders: { ...base.reminders, enabled: false } }, at('15:00'), false);
console.log('all tests passed');
