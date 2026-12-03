# 💧 Вода — трекер

Вебзастосунок (PWA) для обліку випитої рідини: швидкий запис, історія, денна мета, статистика, напої з коефіцієнтами.

**Встановлення на iPhone:** відкрийте https://skif-lucky.github.io/water_intake/ у Safari → «Поділитися» → «На початковий екран».

Дані зберігаються лише на телефоні. Резервна копія: Налаштування → Дані.

## Нагадування

Сервер нагадувань — Cloudflare Worker у папці `worker/` (адреса: https://water-reminders.skif-lucky.workers.dev).
Він зберігає підписки на сповіщення в KV і кожні 5 хвилин надсилає Web Push тим, кому час попити води.

Розгортання (потрібен API-токен Cloudflare з правами «Edit Cloudflare Workers»):

```bash
cd worker && npm install && npx wrangler deploy
```

Приватний VAPID-ключ зберігається як секрет `VAPID_PRIVATE_JWK` (`npx wrangler secret put VAPID_PRIVATE_JWK`).
Тести: `node test/push.test.mjs`.
