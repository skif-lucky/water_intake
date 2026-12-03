// End-to-end: local worker → mock push service; decrypt like a phone would.
import http from 'node:http'; import nodeCrypto from 'node:crypto'; import ece from 'http_ece';
const W = 'http://127.0.0.1:8787';
const ua = nodeCrypto.createECDH('prime256v1'); ua.generateKeys(); const auth = nodeCrypto.randomBytes(16);
const got = [];
const srv = http.createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
  const plain = ece.decrypt(Buffer.concat(ch), { version: 'aes128gcm', privateKey: ua, authSecret: auth }).toString();
  got.push({ auth: req.headers.authorization.slice(0, 20), enc: req.headers['content-encoding'], plain }); res.writeHead(201); res.end(); }); }).listen(9999);
const post = (p, b) => fetch(W + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://skif-lucky.github.io' }, body: JSON.stringify(b) }).then(async (r) => [r.status, r.headers.get('access-control-allow-origin'), await r.json()]);
const id = 'testdevice_abcdefghijklmnop';
const now = new Date();
const hhmm = (d) => d.toLocaleTimeString('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const reminders = { enabled: true, start: hhmm(new Date(now - 3600e3)), end: hhmm(new Date(+now + 3600e3)), interval: 60, smart: true };
const sub = { endpoint: 'http://127.0.0.1:9999/push/1', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
console.log('vapid', (await (await fetch(W + '/vapid')).json()).key.slice(0, 12) + '…');
console.log('subscribe', await post('/subscribe', { id, subscription: sub, tz: 'Europe/Kyiv', reminders, goal: 2000, total: 750, day: '2000-01-01', lastDrink: Date.now() - 2 * 3600e3 }));
console.log('test', await post('/test', { id }));
await fetch(W + '/__scheduled?cron=*/5+*+*+*+*'); await new Promise((r) => setTimeout(r, 800));
console.log('cron #1 → pushes so far:', got.length);
await fetch(W + '/__scheduled?cron=*/5+*+*+*+*'); await new Promise((r) => setTimeout(r, 800));
console.log('cron #2 (just notified) → pushes so far:', got.length);
console.log('state: drank now', await post('/state', { id, tz: 'Europe/Kyiv', reminders, goal: 2000, total: 900, day: '2000-01-01', lastDrink: Date.now() }));
console.log('bad id', await post('/state', { id: 'x' }));
console.log('unsubscribe', await post('/unsubscribe', { id }));
await fetch(W + '/__scheduled?cron=*/5+*+*+*+*'); await new Promise((r) => setTimeout(r, 800));
console.log('cron #3 after unsubscribe → pushes:', got.length);
got.forEach((g, i) => console.log(`push ${i + 1}:`, g));
srv.close();
