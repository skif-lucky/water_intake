// Water reminders: stores push subscriptions and sends Web Push reminders on a cron schedule.
//
// Storage (KV): key `user:<id>` → {
//   sub,                       // PushSubscription JSON
//   tz,                        // IANA time zone of the phone
//   reminders: { enabled, start, end, interval, smart },
//   goal, total, day,          // today's total (ml of water equivalent) for local day `day`
//   lastDrink, lastNotified    // ms timestamps
// }

import { sendPush } from './push.js';

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...extra } });

function cors(env, req) {
  const origin = req.headers.get('origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
  return {
    'access-control-allow-origin': allowed.includes(origin) ? origin : allowed[0] || '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(id);

function cleanState(body, prev = {}) {
  const r = body.reminders || prev.reminders || {};
  const time = (t, d) => (typeof t === 'string' && /^\d{2}:\d{2}$/.test(t) ? t : d);
  return {
    ...prev,
    tz: typeof body.tz === 'string' && body.tz.length < 64 ? body.tz : prev.tz || 'Europe/Kyiv',
    reminders: {
      enabled: !!r.enabled,
      start: time(r.start, '08:00'),
      end: time(r.end, '22:00'),
      interval: Math.min(600, Math.max(15, Number(r.interval) || 90)),
      smart: r.smart !== false,
    },
    goal: Math.max(250, Number(body.goal) || prev.goal || 2000),
    total: Math.max(0, Number(body.total) || 0),
    day: typeof body.day === 'string' ? body.day : prev.day,
    lastDrink: Number(body.lastDrink) || prev.lastDrink || 0,
    lastNotified: prev.lastNotified || 0,
  };
}

// Local wall-clock parts in a given time zone.
function localParts(ts, tz) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

// Decide whether a reminder is due now. Returns null or { title, body }.
export function decide(u, now) {
  const r = u.reminders || {};
  if (!r.enabled || !u.sub) return null;
  const { day, minutes } = localParts(now, u.tz || 'Europe/Kyiv');
  const start = toMin(r.start), end = toMin(r.end);
  const inWindow = start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  if (!inWindow) return null;

  const total = u.day === day ? u.total : 0;
  const goal = u.goal || 2000;
  if (r.smart && total >= goal) return null;

  const interval = r.interval * 60000;
  const windowStart = now - ((minutes - start + 1440) % 1440) * 60000;
  // First reminder at the start of the window; then every `interval`.
  let base = Math.max(u.lastNotified || 0, windowStart - interval);
  if (r.smart) base = Math.max(base, u.lastDrink || 0);
  if (now - base < interval - 60000) return null; // 1 min slack for cron jitter

  const left = Math.max(0, goal - total);
  const fmt = (n) => Math.round(n).toLocaleString('uk-UA');
  const titles = ['💧 Час попити води', '💧 Ковток води?', '💧 Не забувайте пити воду', '💧 Час для склянки води'];
  const title = titles[Math.floor(now / 60000) % titles.length];
  const body = total >= goal
    ? `Мету виконано (${fmt(total)} мл), але ковток води не завадить.`
    : total > 0
      ? `Сьогодні ${fmt(total)} з ${fmt(goal)} мл — залишилось ${fmt(left)} мл.`
      : `Почніть день зі склянки води. Мета: ${fmt(goal)} мл.`;
  return { title, body };
}

async function notify(env, id, u, msg) {
  const payload = JSON.stringify({ ...msg, tag: 'water-reminder', url: env.APP_URL || '/' });
  const res = await sendPush(u.sub, payload, env);
  if (res.status === 404 || res.status === 410) {
    // Subscription is gone (app removed or permission revoked).
    await env.KV.delete(`user:${id}`);
    return { ok: false, gone: true, status: res.status };
  }
  return { ok: res.ok, status: res.status, text: res.ok ? '' : await res.text() };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

    try {
      if (url.pathname === '/vapid' && req.method === 'GET') {
        return json({ key: env.VAPID_PUBLIC }, 200, h);
      }
      if (req.method !== 'POST') return json({ error: 'not found' }, 404, h);
      const body = await req.json().catch(() => ({}));
      if (!validId(body.id)) return json({ error: 'bad id' }, 400, h);
      const key = `user:${body.id}`;
      const prev = (await env.KV.get(key, 'json')) || null;

      if (url.pathname === '/subscribe') {
        const sub = body.subscription;
        if (!sub || typeof sub.endpoint !== 'string' || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
          return json({ error: 'bad subscription' }, 400, h);
        }
        const u = cleanState(body, prev || {});
        u.sub = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
        await env.KV.put(key, JSON.stringify(u));
        return json({ ok: true }, 200, h);
      }

      if (url.pathname === '/state') {
        if (!prev) return json({ ok: false, error: 'not subscribed' }, 200, h);
        const u = cleanState(body, prev);
        // Skip the KV write when nothing meaningful changed (free plan: 1000 writes/day).
        const same = JSON.stringify({ ...u, lastNotified: 0 }) === JSON.stringify({ ...prev, lastNotified: 0 });
        if (!same) await env.KV.put(key, JSON.stringify(u));
        return json({ ok: true }, 200, h);
      }

      if (url.pathname === '/unsubscribe') {
        await env.KV.delete(key);
        return json({ ok: true }, 200, h);
      }

      if (url.pathname === '/test') {
        if (!prev || !prev.sub) return json({ ok: false, error: 'not subscribed' }, 200, h);
        const r = await notify(env, body.id, prev, { title: '💧 Перевірка', body: 'Нагадування працюють! Так виглядатиме сповіщення.' });
        return json(r, 200, h);
      }

      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, h);
    }
  },

  async scheduled(event, env, ctx) {
    const now = Date.now();
    let cursor;
    do {
      const page = await env.KV.list({ prefix: 'user:', cursor });
      for (const k of page.keys) {
        const u = await env.KV.get(k.name, 'json');
        if (!u) continue;
        const msg = decide(u, now);
        if (!msg) continue;
        const id = k.name.slice(5);
        const r = await notify(env, id, u, msg);
        if (r.ok) {
          u.lastNotified = now;
          await env.KV.put(k.name, JSON.stringify(u));
        } else if (!r.gone) {
          console.log('push failed', id, r.status, r.text);
        }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  },
};
