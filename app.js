'use strict';

/* ============================================================
   Storage
   ============================================================ */
const KEY = 'water.v1';
const APP_VERSION = '1.5.0';

// Reminder server (Cloudflare Worker) and its public VAPID key.
const REMINDER_API = 'https://water-reminders.skif-lucky.workers.dev';
const VAPID_PUBLIC = 'BImtrosI5xjt48Yhp1RivKbXsfE1rGfUyr4440rDCM-EcxPloF6uXBMbES2yMTU105-6cujXa_ayDPtNj1x-QU4';

const DEFAULT_DRINKS = [
  { id: 'water',   emoji: '💧', name: 'Вода',        factor: 1.0 },
  { id: 'tea',     emoji: '🍵', name: 'Чай',         factor: 0.9 },
  { id: 'coffee',  emoji: '☕', name: 'Кава',        factor: 0.8 },
  { id: 'milk',    emoji: '🥛', name: 'Молоко',      factor: 0.9 },
  { id: 'juice',   emoji: '🧃', name: 'Сік',         factor: 0.85 },
  { id: 'soda',    emoji: '🥤', name: 'Газований',   factor: 0.8 },
  { id: 'compote', emoji: '🍹', name: 'Компот',      factor: 0.9 },
  { id: 'soup',    emoji: '🍲', name: 'Суп',         factor: 0.8 },
];

const DEFAULT_STATE = () => ({
  version: 1,
  settings: {
    goal: 2000,
    goalAuto: false,
    weight: 70,
    activity: 'low',
    hot: false,
    quick: [150, 250, 330, 500],
    theme: 'auto',
    lastDrink: 'water',
    reminders: { enabled: false, start: '08:00', end: '22:00', interval: 90, smart: true },
  },
  drinks: DEFAULT_DRINKS.map((d) => ({ ...d })),
  entries: [],
});

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (!raw || !Array.isArray(raw.entries)) return DEFAULT_STATE();
    const base = DEFAULT_STATE();
    // Remove duplicate entries (same id) left by an earlier bug.
    const seen = new Set();
    raw.entries = raw.entries.filter((e) => e && e.id && !seen.has(e.id) && seen.add(e.id));
    return {
      ...base, ...raw,
      settings: { ...base.settings, ...raw.settings, reminders: { ...base.settings.reminders, ...(raw.settings || {}).reminders } },
      drinks: Array.isArray(raw.drinks) && raw.drinks.length ? raw.drinks : base.drinks,
    };
  } catch (e) {
    return DEFAULT_STATE();
  }
}

let state = load();
try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { toast('Не вдалося зберегти дані'); }
  scheduleSync();
  scheduleBackup();
}

/* ============================================================
   Helpers
   ============================================================ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmt = (n) => Math.round(n).toLocaleString('uk-UA');
const pad = (n) => String(n).padStart(2, '0');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const todayKey = () => dayKey(new Date());
const timeStr = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const WEEKDAYS = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', "п'ятниця", 'субота'];
const WD_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function dayTitle(k) {
  const d = parseDay(k);
  const t = todayKey();
  if (k === t) return 'Сьогодні';
  if (k === dayKey(addDays(new Date(), -1))) return 'Вчора';
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`;
}
function daySub(k) {
  const d = parseDay(k);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${WEEKDAYS[d.getDay()]}${['Сьогодні', 'Вчора'].includes(dayTitle(k)) ? `, ${d.getDate()} ${MONTHS_GEN[d.getMonth()]}` : ''}${sameYear ? '' : ` ${d.getFullYear()}`}`;
}

function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'щойно';
  if (min < 60) return `${min} хв тому`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} год ${m} хв тому` : `${h} год тому`;
}

const drinkById = (id) => state.drinks.find((d) => d.id === id) || { id, emoji: '💧', name: 'Напій', factor: 1 };
// The drink's current factor always applies, so changing it recalculates past entries too.
// e.factor is only a fallback for entries whose drink was deleted.
const factorOf = (e) => { const d = state.drinks.find((x) => x.id === e.drink); return d ? d.factor : (e.factor ?? 1); };
const effective = (e) => e.ml * factorOf(e);
const pct = (f) => `${Math.round(f * 100)}%`;

function entriesOn(k) {
  return state.entries.filter((e) => dayKey(new Date(e.ts)) === k).sort((a, b) => b.ts - a.ts);
}
function totalsByDay() {
  const m = new Map();
  for (const e of state.entries) {
    const k = dayKey(new Date(e.ts));
    m.set(k, (m.get(k) || 0) + effective(e));
  }
  return m;
}
const goal = () => Math.max(250, Number(state.settings.goal) || 2000);

function calcNorm({ weight, activity, hot }) {
  const base = clamp(Number(weight) || 70, 30, 200) * 30;
  const act = { low: 0, medium: 350, high: 700 }[activity] || 0;
  const heat = hot ? 500 : 0;
  return Math.round((base + act + heat) / 50) * 50;
}

/* ============================================================
   Theme
   ============================================================ */
function applyTheme() {
  const t = state.settings.theme;
  if (['dark', 'light', 'pink'].includes(t)) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  $('meta[name="theme-color"]').setAttribute('content', bg || '#0b1220');
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

/* ============================================================
   Toast
   ============================================================ */
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  if (action) {
    let used = false;
    el.querySelector('button').onclick = () => { if (used) return; used = true; hideToast(); action.run(); };
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 4500 : 2200);
}
function hideToast() {
  const el = $('#toast');
  el.classList.remove('show');
  const b = el.querySelector('button');
  if (b) b.onclick = null;
  setTimeout(() => { if (!el.classList.contains('show')) { el.hidden = true; el.innerHTML = ''; } }, 250);
}

/* ============================================================
   Entries
   ============================================================ */
function addEntry(ml, drinkId, ts = Date.now(), silent = false) {
  ml = Math.round(Number(ml));
  if (!(ml > 0)) return;
  const d = drinkById(drinkId);
  const before = dayTotal(dayKey(new Date(ts)));
  const entry = { id: uid(), ts, drink: d.id, ml, factor: d.factor };
  state.entries.push(entry);
  state.settings.lastDrink = d.id;
  save();
  if (navigator.vibrate) navigator.vibrate(10);
  render();
  if (silent) return;
  const after = before + effective(entry);
  const reached = dayKey(new Date(ts)) === todayKey() && before < goal() && after >= goal();
  toast(reached ? '🎉 Денну мету виконано!' : `${d.emoji} +${fmt(ml)} мл`, {
    label: 'Скасувати',
    run: () => { state.entries = state.entries.filter((e) => e.id !== entry.id); save(); render(); toast('Запис скасовано'); },
  });
}
function dayTotal(k) {
  return entriesOn(k).reduce((s, e) => s + effective(e), 0);
}

/* ============================================================
   Router
   ============================================================ */
let tab = 'today';
let historyDay = todayKey();
let statsRange = 7;
const TITLES = { today: 'Сьогодні', history: 'Історія', stats: 'Статистика', settings: 'Налаштування' };

$$('.tabbar button').forEach((b) => b.addEventListener('click', () => {
  if (tab === b.dataset.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  tab = b.dataset.tab;
  if (tab === 'history') historyDay = todayKey();
  render();
  window.scrollTo(0, 0);
}));

function render() {
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#title').textContent = TITLES[tab];
  const view = $('#view');
  if (tab === 'today') view.innerHTML = renderToday();
  if (tab === 'history') view.innerHTML = renderHistory();
  if (tab === 'stats') view.innerHTML = renderStats();
  if (tab === 'settings') view.innerHTML = renderSettings();
  bind(view);
  if (tab === 'stats') drawChart();
  if (tab === 'today') animateGlass();
}

/* ============================================================
   Shared fragments
   ============================================================ */
// Glass that fills with water. Geometry in a 140×200 viewBox:
// inner bottom at y=187, inner top at y=14 → 173 units of height.
const GLASS_BOTTOM = 187, GLASS_H = 173;
let glassShown = null; // fraction currently drawn, so the level animates from it
const glassY = (f) => (f <= 0 ? GLASS_BOTTOM + 6 : GLASS_BOTTOM - clamp(f, 0, 1) * GLASS_H);
const WAVE = 'M0,0 Q35,-7 70,0 T140,0 T210,0 T280,0 T350,0 T420,0 V200 H0 Z';

function glassHTML(total) {
  const g = goal();
  const f = total / g;
  const done = f >= 1;
  const from = glassShown === null ? f : glassShown;
  const ticks = [0.25, 0.5, 0.75].map((t) => {
    const y = GLASS_BOTTOM - t * GLASS_H;
    return `<line class="tick" x1="${108 - t * 10}" x2="${118 - t * 10}" y1="${y}" y2="${y}"/>`;
  }).join('');
  return `
    <div class="glass-wrap">
      <svg class="glass" viewBox="0 0 140 200" aria-hidden="true" data-level="${f}">
        <defs>
          <clipPath id="glassClip"><path d="M16,14 L33,182 Q34,187 39,187 L101,187 Q106,187 107,182 L124,14 Z"/></clipPath>
        </defs>
        <path class="glass-body" d="M16,14 L33,182 Q34,187 39,187 L101,187 Q106,187 107,182 L124,14 Z"/>
        <g clip-path="url(#glassClip)">
          <g class="water-level" style="transform:translateY(${glassY(from)}px)">
            <g class="wave back"><path d="${WAVE}" transform="translate(-35 -2)"/></g>
            <g class="wave front"><path d="${WAVE}"/></g>
            ${f > 0.04 ? `<g class="bubbles">
              <circle cx="48" cy="150" r="2.5"/><circle cx="72" cy="165" r="2"/><circle cx="92" cy="140" r="3"/>
            </g>` : ''}
          </g>
        </g>
        ${ticks}
        <path class="glass-edge" d="M10,8 L28,184 Q30,194 39,194 L101,194 Q110,194 112,184 L130,8"/>
        <path class="glass-shine" d="M24,22 L38,160"/>
      </svg>
      <div class="glass-stats">
        <div class="ring-value tnum">${fmt(total)}</div>
        <div class="ring-unit">з ${fmt(g)} мл</div>
        <div class="ring-pct ${done ? 'done' : ''} tnum">${done ? '✓ ' : ''}${Math.round(f * 100)}%</div>
      </div>
    </div>`;
}

// After the view is rendered, move the water from its previous level to the new one.
function animateGlass() {
  const svg = $('.glass');
  if (!svg) return;
  const f = Number(svg.dataset.level);
  const lvl = $('.water-level', svg);
  glassShown = f;
  requestAnimationFrame(() => requestAnimationFrame(() => { lvl.style.transform = `translateY(${glassY(f)}px)`; }));
}

function entryListHTML(list) {
  if (!list.length) return `<div class="empty"><span class="big">🫗</span>Записів ще немає</div>`;
  return `<ul class="list">${list.map((e) => {
    const d = drinkById(e.drink);
    const f = factorOf(e);
    return `<li><button class="entry" data-edit="${e.id}">
      <span class="emoji">${d.emoji}</span>
      <span class="main"><span class="name">${esc(d.name)}</span><br><span class="meta tnum">${timeStr(e.ts)}</span></span>
      <span class="ml tnum">${fmt(e.ml)} мл${f !== 1 ? `<small>≈ ${fmt(effective(e))} мл води</small>` : ''}</span>
    </button></li>`;
  }).join('')}</ul>`;
}

function drinkChipsHTML(selected, attr = 'data-drink') {
  return `<div class="chips">${state.drinks.map((d) => `
    <button class="chip ${d.id === selected ? 'active' : ''}" ${attr}="${d.id}">${d.emoji} ${esc(d.name)}${d.factor !== 1 ? ` <span class="f">${pct(d.factor)}</span>` : ''}</button>`).join('')}</div>`;
}

/* ============================================================
   Today
   ============================================================ */
function renderToday() {
  const k = todayKey();
  const list = entriesOn(k);
  const total = list.reduce((s, e) => s + effective(e), 0);
  const left = goal() - total;
  const sel = state.drinks.some((d) => d.id === state.settings.lastDrink) ? state.settings.lastDrink : state.drinks[0].id;
  const last = list[0];
  let sub;
  if (left > 0) sub = `Залишилось <b class="tnum">${fmt(left)} мл</b>`;
  else sub = `<b>Мету виконано!</b> Чудова робота 💪`;
  if (last) sub += `<br><span class="small">Останній раз — ${ago(last.ts)}</span>`;

  return `
    <section class="card hero">
      ${glassHTML(total)}
      <div class="hero-sub">${sub}</div>
    </section>

    <section class="card">
      <h2>Додати</h2>
      ${drinkChipsHTML(sel)}
      <div class="quick">
        ${state.settings.quick.map((ml) => `<button data-quick="${ml}" class="tnum">${fmt(ml)}<small>мл</small></button>`).join('')}
      </div>
      <div class="btn-row"><button class="btn" data-action="custom">＋ Інший об'єм або час</button></div>
    </section>

    <section class="card">
      <h2>Записи сьогодні <span class="aside tnum">${list.length ? `${list.length} шт.` : ''}</span></h2>
      ${entryListHTML(list)}
    </section>`;
}

/* ============================================================
   History
   ============================================================ */
function renderHistory() {
  const k = historyDay;
  const list = entriesOn(k);
  const total = list.reduce((s, e) => s + effective(e), 0);
  const f = total / goal();
  const isToday = k === todayKey();

  const totals = totalsByDay();
  const recent = [];
  for (let i = 0; i < 30; i++) {
    const dk = dayKey(addDays(new Date(), -i));
    if (i === 0 || totals.has(dk)) recent.push(dk);
  }

  return `
    <div class="daynav">
      <button class="iconbtn" data-day="-1" aria-label="Попередній день">‹</button>
      <div class="label">${dayTitle(k)}<small>${daySub(k)}</small></div>
      <button class="iconbtn" data-day="1" aria-label="Наступний день" ${isToday ? 'disabled' : ''}>›</button>
    </div>

    <section class="card">
      <h2>Підсумок</h2>
      <div style="display:flex;justify-content:space-between;align-items:baseline">
        <div style="font-size:28px;font-weight:750" class="tnum">${fmt(total)} <span class="muted" style="font-size:15px;font-weight:500">/ ${fmt(goal())} мл</span></div>
        <div class="tnum" style="font-weight:650;color:${f >= 1 ? 'var(--good)' : 'var(--accent)'}">${Math.round(f * 100)}%</div>
      </div>
      <div class="meter"><i class="${f >= 1 ? 'done' : ''}" style="width:${clamp(f, 0, 1) * 100}%"></i></div>
    </section>

    <section class="card">
      <h2>Записи</h2>
      ${entryListHTML(list)}
      <div class="btn-row"><button class="btn" data-action="custom-day">＋ Додати запис за цей день</button></div>
    </section>

    <section class="card days">
      <h2>Останні 30 днів</h2>
      <ul class="list">${recent.map((dk) => {
        const t = totals.get(dk) || 0;
        const ff = t / goal();
        return `<li><button class="day" data-goto="${dk}">
          <span class="d">${dayTitle(dk)} <span class="muted small">${WD_SHORT[parseDay(dk).getDay()]}</span></span>
          <span class="v tnum ${ff >= 1 ? 'ok' : ''}">${fmt(t)} мл</span>
          <span class="meter"><i class="${ff >= 1 ? 'done' : ''}" style="width:${clamp(ff, 0, 1) * 100}%"></i></span>
        </button></li>`;
      }).join('')}</ul>
    </section>`;
}

/* ============================================================
   Stats
   ============================================================ */
function statsData(days) {
  const totals = totalsByDay();
  const g = goal();
  const today = new Date();
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const k = dayKey(d);
    series.push({ k, d, v: totals.get(k) || 0 });
  }
  // first day the app was used — don't count days before that in averages
  const firstTs = state.entries.reduce((m, e) => Math.min(m, e.ts), Infinity);
  const firstKey = isFinite(firstTs) ? dayKey(new Date(firstTs)) : todayKey();
  const tk = todayKey();
  const counted = series.filter((s) => s.k >= firstKey && s.k !== tk);
  const avg = counted.length ? counted.reduce((a, s) => a + s.v, 0) / counted.length : (totals.get(tk) || 0);
  const metIn = series.filter((s) => s.k >= firstKey && s.v >= g).length;
  const activeDays = series.filter((s) => s.k >= firstKey).length;

  // streaks (over all history)
  let cur = 0;
  let d = new Date();
  if ((totals.get(tk) || 0) < g) d = addDays(d, -1); // today still in progress
  while ((totals.get(dayKey(d)) || 0) >= g) { cur++; d = addDays(d, -1); }
  let best = 0, run = 0;
  if (isFinite(firstTs)) {
    for (let x = parseDay(firstKey); dayKey(x) <= tk; x = addDays(x, 1)) {
      if ((totals.get(dayKey(x)) || 0) >= g) { run++; best = Math.max(best, run); } else run = 0;
    }
  }

  // by drink within range
  const startKey = series[0].k;
  const byDrink = new Map();
  let rangeMl = 0;
  for (const e of state.entries) {
    const k = dayKey(new Date(e.ts));
    if (k < startKey) continue;
    byDrink.set(e.drink, (byDrink.get(e.drink) || 0) + e.ml);
    rangeMl += e.ml;
  }

  // by hour within range
  const hours = new Array(24).fill(0);
  for (const e of state.entries) {
    if (dayKey(new Date(e.ts)) < startKey) continue;
    hours[new Date(e.ts).getHours()] += effective(e);
  }

  return { series, avg, metIn, activeDays, cur, best, byDrink, rangeMl, hours, countedDays: counted.length };
}

let chartSel = null;

function renderStats() {
  const s = statsData(statsRange);
  const top = [...s.byDrink.entries()].sort((a, b) => b[1] - a[1]);
  const maxDrink = top.length ? top[0][1] : 1;
  const peakHour = s.hours.indexOf(Math.max(...s.hours));
  const hasData = state.entries.length > 0;

  return `
    <div class="seg">
      <button data-range="7" class="${statsRange === 7 ? 'active' : ''}">7 днів</button>
      <button data-range="30" class="${statsRange === 30 ? 'active' : ''}">30 днів</button>
      <button data-range="90" class="${statsRange === 90 ? 'active' : ''}">90 днів</button>
    </div>

    <div class="tiles">
      <div class="tile"><div class="k">Середнє на день</div><div class="v tnum">${fmt(s.avg)} <small>мл</small></div><div class="s">${s.countedDays ? 'без урахування сьогодні' : 'поки лише сьогодні'}</div></div>
      <div class="tile"><div class="k">Мету виконано</div><div class="v tnum">${s.metIn} <small>з ${s.activeDays} дн.</small></div><div class="s">за обраний період</div></div>
      <div class="tile"><div class="k">Поточна серія</div><div class="v tnum">${s.cur} <small>${plural(s.cur, 'день', 'дні', 'днів')}</small></div><div class="s">${s.cur ? '🔥 так тримати' : 'виконайте мету сьогодні'}</div></div>
      <div class="tile"><div class="k">Найкраща серія</div><div class="v tnum">${s.best} <small>${plural(s.best, 'день', 'дні', 'днів')}</small></div><div class="s">за весь час</div></div>
    </div>

    <section class="card">
      <h2>Випито за день, мл</h2>
      <div class="chart" id="chart"></div>
      <div class="legend">
        <span><i style="background:var(--accent)"></i>мету виконано</span>
        <span><i style="background:var(--accent-weak)"></i>менше мети</span>
        <span><i class="dash"></i>мета ${fmt(goal())} мл</span>
      </div>
      <p class="hint">Торкніться стовпчика, щоб побачити значення.</p>
    </section>

    <section class="card bars">
      <h2>Напої <span class="aside">фактичний об'єм</span></h2>
      ${top.length ? top.map(([id, ml]) => {
        const d = drinkById(id);
        return `<div class="row"><span>${d.emoji} ${esc(d.name)}</span><span class="v tnum">${fmt(ml)} мл · ${Math.round(ml / s.rangeMl * 100)}%</span>
          <span class="meter"><i style="width:${ml / maxDrink * 100}%"></i></span></div>`;
      }).join('') : `<div class="empty">Немає даних за цей період</div>`}
    </section>

    ${hasData && s.hours.some((h) => h > 0) ? `
    <section class="card">
      <h2>Коли ви п'єте найбільше</h2>
      <div class="hours" id="hours"></div>
      <p class="hint">Найактивніша година: <b style="color:var(--text)">${pad(peakHour)}:00–${pad((peakHour + 1) % 24)}:00</b></p>
    </section>` : ''}`;
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function niceMax(v) {
  const step = v > 3000 ? 1000 : 500;
  return Math.ceil(v / step) * step;
}

function drawChart() {
  const host = $('#chart');
  if (!host) return;
  const s = statsData(statsRange);
  const g = goal();
  const W = host.clientWidth || 320, H = 180;
  const padL = 34, padR = 4, padT = 10, padB = 22;
  const n = s.series.length;
  const maxV = niceMax(Math.max(g * 1.1, ...s.series.map((x) => x.v)));
  const y = (v) => padT + (H - padT - padB) * (1 - v / maxV);
  const slot = (W - padL - padR) / n;
  const gap = n > 40 ? 1 : 2;
  const bw = Math.max(1, slot - gap);
  const rr = Math.min(4, bw / 2);
  const step = maxV > 3000 ? 1000 : 500;

  let grid = '';
  for (let v = 0; v <= maxV; v += step) {
    grid += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
    grid += `<text class="axis tnum" x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v >= 1000 ? (v / 1000).toLocaleString('uk-UA') + 'л' : v}</text>`;
  }

  const labelEvery = n <= 7 ? 1 : n <= 31 ? 5 : 15;
  let bars = '', labels = '', hits = '';
  s.series.forEach((p, i) => {
    const x = padL + i * slot + gap / 2;
    const top = y(p.v), base = y(0);
    const h = base - top;
    if (p.v > 0) {
      const r = Math.min(rr, h);
      bars += `<path class="b ${p.v >= g ? '' : 'low'} ${chartSel === p.k ? 'sel' : ''}" d="M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${base} Z"/>`;
    }
    const showLabel = n <= 7 || (n - 1 - i) % labelEvery === 0;
    if (showLabel) {
      const txt = n <= 7 ? WD_SHORT[p.d.getDay()] : `${p.d.getDate()}.${pad(p.d.getMonth() + 1)}`;
      labels += `<text class="axis" x="${x + bw / 2}" y="${H - 4}" text-anchor="middle">${txt}</text>`;
    }
    hits += `<rect class="hit" data-k="${p.k}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${H - padT}"/>`;
  });

  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Випито за день">
    ${grid}
    <line class="goal" x1="${padL}" x2="${W - padR}" y1="${y(g)}" y2="${y(g)}"/>
    ${bars}${labels}${hits}
  </svg>`;

  const sel = s.series.find((p) => p.k === chartSel);
  if (sel) {
    const i = s.series.indexOf(sel);
    const cx = padL + i * slot + slot / 2;
    const tip = document.createElement('div');
    tip.className = 'tip tnum';
    tip.innerHTML = `${fmt(sel.v)} мл<small>${dayTitle(sel.k)}, ${WD_SHORT[sel.d.getDay()]}</small>`;
    tip.style.left = `${clamp(cx, 50, W - 50)}px`;
    tip.style.top = `${Math.max(y(sel.v) - 8, 40)}px`;
    host.appendChild(tip);
  }

  $$('.hit', host).forEach((r) => r.addEventListener('click', () => {
    chartSel = chartSel === r.dataset.k ? null : r.dataset.k;
    drawChart();
  }));

  drawHours(s.hours);
}

function drawHours(hours) {
  const host = $('#hours');
  if (!host) return;
  const W = host.clientWidth || 320, H = 90, padB = 18, padT = 4;
  const max = Math.max(...hours, 1);
  const slot = W / 24, bw = slot - 2;
  let out = '';
  hours.forEach((v, h) => {
    const x = h * slot + 1;
    const bh = (H - padB - padT) * (v / max);
    if (v > 0) {
      const r = Math.min(3, bh, bw / 2);
      const top = H - padB - bh, base = H - padB;
      out += `<path class="b" d="M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${base} Z"><title>${pad(h)}:00 — ${fmt(v)} мл</title></path>`;
    }
    if (h % 6 === 0) out += `<text class="axis" x="${x}" y="${H - 4}">${pad(h)}:00</text>`;
  });
  host.innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Розподіл за годинами"><line class="grid" x1="0" x2="${W}" y1="${H - padB}" y2="${H - padB}"/>${out}</svg></div>`;
}

let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => tab === 'stats' && drawChart(), 150); });

/* ============================================================
   Settings
   ============================================================ */
function renderSettings() {
  const st = state.settings;
  const r = st.reminders;
  const norm = calcNorm(st);
  return `
    <section class="card">
      <h2>Денна мета</h2>
      <div class="field">
        <label for="goal" class="lbl">Мета, мл</label>
        <input id="goal" class="input num tnum" type="number" inputmode="numeric" min="250" step="50" value="${goal()}" ${st.goalAuto ? 'disabled' : ''}>
      </div>
      <div class="field">
        <span class="lbl">Розраховувати автоматично<small>за вагою та активністю</small></span>
        <label class="switch"><input type="checkbox" id="goalAuto" ${st.goalAuto ? 'checked' : ''}><span></span></label>
      </div>
    </section>

    <section class="card">
      <h2>Розрахунок норми</h2>
      <div class="field">
        <label for="weight" class="lbl">Вага, кг</label>
        <input id="weight" class="input num tnum" type="number" inputmode="decimal" min="30" max="200" value="${st.weight}">
      </div>
      <div class="field">
        <label for="activity" class="lbl">Фізична активність</label>
        <select id="activity" class="input">
          <option value="low" ${st.activity === 'low' ? 'selected' : ''}>Низька</option>
          <option value="medium" ${st.activity === 'medium' ? 'selected' : ''}>Середня (30–60 хв)</option>
          <option value="high" ${st.activity === 'high' ? 'selected' : ''}>Висока (1 год+)</option>
        </select>
      </div>
      <div class="field">
        <span class="lbl">Спекотна погода<small>+500 мл</small></span>
        <label class="switch"><input type="checkbox" id="hot" ${st.hot ? 'checked' : ''}><span></span></label>
      </div>
      <div class="calc-result">
        <span>Рекомендовано:<br><b class="tnum" id="norm">${fmt(norm)} мл</b></span>
        ${st.goalAuto ? '<span class="small muted">використовується як мета</span>' : `<button class="btn primary" data-action="use-norm">Зробити метою</button>`}
      </div>
      <p class="hint">30 мл на кг ваги + додатково за активність і спеку. Це орієнтир, а не медична порада.</p>
    </section>

    <section class="card">
      <h2>Кнопки швидкого запису, мл</h2>
      <div class="quick-edit">
        ${st.quick.map((v, i) => `<input class="input tnum" type="number" inputmode="numeric" min="10" step="10" data-qi="${i}" value="${v}">`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>Напої та коефіцієнти</h2>
      <ul class="list">${state.drinks.map((d) => `
        <li><button class="drink-row" data-drink-edit="${d.id}">
          <span class="emoji">${d.emoji}</span><span class="name">${esc(d.name)}</span>
          <span class="f tnum">${pct(d.factor)}</span><span class="chev">›</span>
        </button></li>`).join('')}</ul>
      <div class="btn-row"><button class="btn" data-action="drink-new">＋ Додати напій</button></div>
      <p class="hint">Коефіцієнт — яка частка об'єму зараховується як вода. Наприклад, 250 мл кави з 80% = 200 мл.</p>
    </section>

    <section class="card">
      <h2>Нагадування</h2>
      <div class="field">
        <span class="lbl">Нагадувати пити воду</span>
        <label class="switch"><input type="checkbox" id="remOn" ${r.enabled ? 'checked' : ''}><span></span></label>
      </div>
      <div class="field">
        <span class="lbl">Активні години</span>
        <span style="display:flex;gap:6px;align-items:center">
          <input id="remStart" class="input tnum" type="time" value="${r.start}"> – <input id="remEnd" class="input tnum" type="time" value="${r.end}">
        </span>
      </div>
      <div class="field">
        <label for="remInt" class="lbl">Інтервал</label>
        <select id="remInt" class="input">
          ${[30, 45, 60, 90, 120, 150, 180].map((m) => `<option value="${m}" ${r.interval === m ? 'selected' : ''}>${m < 60 ? `${m} хв` : `${m / 60} год`.replace('.5', ',5')}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <span class="lbl">Розумні нагадування<small>не турбувати, якщо ви нещодавно пили або мету виконано</small></span>
        <label class="switch"><input type="checkbox" id="remSmart" ${r.smart ? 'checked' : ''}><span></span></label>
      </div>
      ${pushStatusHTML()}
    </section>

    ${widgetCardHTML()}

    <section class="card">
      <h2>Оформлення</h2>
      <div class="themes">
        ${[['auto', 'Як у системі'], ['dark', 'Темна'], ['light', 'Світла'], ['pink', 'Рожева 🩷']].map(([v, l]) => `
          <button data-theme-set="${v}" class="theme-opt ${st.theme === v ? 'active' : ''}"><span class="sw sw-${v}"><i></i></span>${l}</button>`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>Хмарна копія</h2>
      ${cloudCardHTML()}
    </section>

    <section class="card">
      <h2>Дані</h2>
      <p class="hint" style="margin:0 0 10px">Копія у файл — додатковий спосіб зберегти історію (наприклад, в iCloud Drive).</p>
      <div class="btn-row"><button class="btn" data-action="export-json">⬇︎ Копія у файл</button><button class="btn" data-action="import-json">⬆︎ З файлу</button></div>
      <div class="btn-row"><button class="btn" data-action="export-csv">📄 Експорт у CSV</button></div>
      <div class="btn-row"><button class="btn danger" data-action="reset">Видалити всі дані</button></div>
      <input type="file" id="importFile" accept="application/json,.json" hidden>
    </section>

    <div class="footer">Попий водички · версія ${APP_VERSION}<br><button class="linkbtn" id="checkUpdate">Перевірити оновлення</button></div>`;
}

function updateGoalFromNorm() {
  if (state.settings.goalAuto) state.settings.goal = calcNorm(state.settings);
}

/* ============================================================
   Bottom sheet
   ============================================================ */
let sheetSeq = 0;
function openSheet(html, onBind) {
  sheetSeq++;
  const sheet = $('#sheet'), back = $('#sheet-backdrop');
  sheet.innerHTML = `<div class="grab"></div>${html}`;
  sheet.hidden = false; back.hidden = false;
  requestAnimationFrame(() => { sheet.classList.add('open'); back.classList.add('open'); });
  back.onclick = closeSheet;
  onBind && onBind(sheet);
}
function closeSheet() {
  const sheet = $('#sheet'), back = $('#sheet-backdrop');
  if (updateReady) setTimeout(applyUpdate, 350);
  sheet.classList.remove('open'); back.classList.remove('open');
  const seq = sheetSeq;
  setTimeout(() => { if (seq === sheetSeq) { sheet.hidden = true; back.hidden = true; sheet.innerHTML = ''; } }, 300);
}

// Swipe the sheet down to close.
(() => {
  const sheet = $('#sheet');
  let y0 = null, dy = 0;
  sheet.addEventListener('touchstart', (e) => {
    if (sheet.scrollTop > 0 || e.target.closest('input,select,textarea')) return;
    y0 = e.touches[0].clientY; dy = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    sheet.style.transition = 'none';
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  sheet.addEventListener('touchend', () => {
    if (y0 === null) return;
    sheet.style.transition = ''; sheet.style.transform = '';
    if (dy > 90) closeSheet();
    y0 = null;
  });
})();

function entrySheet({ entry = null, day = todayKey() } = {}) {
  const isEdit = !!entry;
  let drink = entry ? entry.drink : (state.drinks.some((d) => d.id === state.settings.lastDrink) ? state.settings.lastDrink : state.drinks[0].id);
  const now = new Date();
  let dateVal = entry ? dayKey(new Date(entry.ts)) : day;
  const timeVal = entry ? timeStr(entry.ts) : (day === todayKey() ? `${pad(now.getHours())}:${pad(now.getMinutes())}` : '12:00');
  const ml = entry ? entry.ml : 250;

  openSheet(`
    <h3>${isEdit ? 'Редагувати запис' : 'Новий запис'}</h3>
    <div class="group"><div class="lbl">Напій</div><div id="sDrinks">${drinkChipsHTML(drink, 'data-sdrink')}</div></div>
    <div class="group">
      <div class="lbl">Об'єм, мл</div>
      <div class="stepper">
        <button class="iconbtn" data-step="-50" aria-label="Менше">−</button>
        <input id="sMl" class="input tnum" type="number" inputmode="numeric" min="1" step="10" value="${ml}">
        <button class="iconbtn" data-step="50" aria-label="Більше">+</button>
      </div>
      <div class="presets">${[100, 200, 250, 300, 330, 400, 500, 750, 1000].map((v) => `<button data-preset="${v}" class="tnum">${fmt(v)}</button>`).join('')}</div>
      <p class="hint" id="sEff"></p>
    </div>
    <div class="group">
      <div class="lbl">Дата і час</div>
      <div class="row2">
        <input id="sDate" class="input tnum" type="date" value="${dateVal}" max="${todayKey()}">
        <input id="sTime" class="input tnum" type="time" value="${timeVal}">
      </div>
    </div>
    <button class="btn primary block" id="sSave">${isEdit ? 'Зберегти' : 'Додати'}</button>
    ${isEdit ? `<div class="btn-row"><button class="btn danger block" id="sDel">Видалити запис</button></div>` : ''}
  `, (sh) => {
    const mlIn = $('#sMl', sh);
    const updEff = () => {
      const d = drinkById(drink);
      const v = Number(mlIn.value) || 0;
      $('#sEff', sh).textContent = d.factor !== 1 ? `Зарахується як ${fmt(v * d.factor)} мл води (${pct(d.factor)})` : '';
    };
    updEff();
    $$('[data-sdrink]', sh).forEach((b) => b.onclick = () => {
      drink = b.dataset.sdrink;
      $$('[data-sdrink]', sh).forEach((x) => x.classList.toggle('active', x === b));
      updEff();
    });
    $$('[data-step]', sh).forEach((b) => b.onclick = () => { mlIn.value = Math.max(10, (Number(mlIn.value) || 0) + Number(b.dataset.step)); updEff(); });
    $$('[data-preset]', sh).forEach((b) => b.onclick = () => { mlIn.value = b.dataset.preset; updEff(); });
    mlIn.oninput = updEff;

    $('#sSave', sh).onclick = () => {
      const v = Math.round(Number(mlIn.value));
      if (!(v > 0) || v > 5000) { toast('Вкажіть об\'єм від 1 до 5000 мл'); return; }
      const [y, m, d] = ($('#sDate', sh).value || todayKey()).split('-').map(Number);
      const [hh, mm] = ($('#sTime', sh).value || '12:00').split(':').map(Number);
      let ts = new Date(y, m - 1, d, hh, mm).getTime();
      if (ts > Date.now() + 60000) ts = Date.now();
      if (isEdit) {
        const live = state.entries.find((x) => x.id === entry.id);
        if (live) {
          const dd = drinkById(drink);
          Object.assign(live, { ml: v, ts, factor: dd.factor, drink });
          save(); render(); toast('Збережено');
        }
      } else {
        addEntry(v, drink, ts);
      }
      closeSheet();
    };
    if (isEdit) $('#sDel', sh).onclick = () => {
      state.entries = state.entries.filter((x) => x.id !== entry.id);
      save(); render(); closeSheet();
      toast('Запис видалено', { label: 'Повернути', run: () => {
        if (!state.entries.some((x) => x.id === entry.id)) { state.entries.push(entry); save(); render(); }
      } });
    };
  });
}

const EMOJIS = ['💧', '🫗', '🍵', '☕', '🧋', '🥛', '🧃', '🥤', '🍹', '🍋', '🍲', '🥥', '🍺', '🍷', '⚡', '🫖'];

function drinkSheet(id) {
  const existing = id ? state.drinks.find((d) => d.id === id) : null;
  const d = existing ? { ...existing } : { id: uid(), emoji: '🫖', name: '', factor: 1 };
  openSheet(`
    <h3>${existing ? 'Напій' : 'Новий напій'}</h3>
    <div class="group"><div class="lbl">Назва</div><input id="dName" class="input wide" maxlength="24" value="${esc(d.name)}" placeholder="Наприклад, Узвар"></div>
    <div class="group"><div class="lbl">Значок</div><div class="emoji-pick">${EMOJIS.map((e) => `<button data-emoji="${e}" class="${e === d.emoji ? 'active' : ''}">${e}</button>`).join('')}</div></div>
    <div class="group">
      <div class="lbl">Коефіцієнт гідратації: <span id="dFv" class="tnum">${pct(d.factor)}</span></div>
      <input id="dF" class="range" type="range" min="0" max="120" step="5" value="${Math.round(d.factor * 100)}">
      <p class="hint">100% — як вода. Зміна застосується до всіх записів цього напою, включно зі старими.</p>
    </div>
    <button class="btn primary block" id="dSave">Зберегти</button>
    ${existing && state.drinks.length > 1 ? `<div class="btn-row"><button class="btn danger block" id="dDel">Видалити напій</button></div>` : ''}
  `, (sh) => {
    $$('[data-emoji]', sh).forEach((b) => b.onclick = () => {
      d.emoji = b.dataset.emoji;
      $$('[data-emoji]', sh).forEach((x) => x.classList.toggle('active', x === b));
    });
    $('#dF', sh).oninput = (e) => { $('#dFv', sh).textContent = `${e.target.value}%`; };
    $('#dSave', sh).onclick = () => {
      d.name = $('#dName', sh).value.trim();
      if (!d.name) { toast('Вкажіть назву'); return; }
      d.factor = Number($('#dF', sh).value) / 100;
      if (existing) {
        const changed = existing.factor !== d.factor;
        Object.assign(existing, d);
        state.entries.forEach((e) => { if (e.drink === d.id) e.factor = d.factor; });
        if (changed) toast(`${d.emoji} ${d.name}: ${pct(d.factor)} — записи перераховано`);
      } else state.drinks.push(d);
      save(); render(); closeSheet();
    };
    const del = $('#dDel', sh);
    if (del) del.onclick = () => {
      if (!confirm(`Видалити «${d.name}»? Старі записи залишаться.`)) return;
      state.drinks = state.drinks.filter((x) => x.id !== d.id);
      save(); render(); closeSheet();
    };
  });
}

/* ============================================================
   Import / export
   ============================================================ */
async function shareOrDownload(name, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function exportCSV() {
  const rows = [['Дата', 'Час', 'Напій', 'Обʼєм, мл', 'Коефіцієнт', 'Як вода, мл']];
  [...state.entries].sort((a, b) => a.ts - b.ts).forEach((e) => {
    const d = new Date(e.ts);
    rows.push([dayKey(d), timeStr(e.ts), drinkById(e.drink).name, e.ml, factorOf(e).toString().replace('.', ','), Math.round(effective(e))]);
  });
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  shareOrDownload(`voda-${todayKey()}.csv`, csv, 'text/csv');
}

function importJSON(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const data = JSON.parse(fr.result);
      if (!data || !Array.isArray(data.entries)) throw new Error('bad');
      if (!confirm(`Відновити ${data.entries.length} записів? Поточні дані буде замінено.`)) return;
      localStorage.setItem(KEY, JSON.stringify(data));
      state = load();
      applyTheme(); render();
      toast('Дані відновлено');
    } catch (e) { toast('Це не схоже на файл резервної копії'); }
  };
  fr.readAsText(file);
}

/* ============================================================
   Event binding
   ============================================================ */
function bind(root) {
  $$('[data-quick]', root).forEach((b) => b.onclick = () => {
    const sel = $('.chip.active[data-drink]', root);
    addEntry(Number(b.dataset.quick), sel ? sel.dataset.drink : 'water');
  });
  $$('[data-drink]', root).forEach((b) => b.onclick = () => {
    state.settings.lastDrink = b.dataset.drink; save();
    $$('[data-drink]', root).forEach((x) => x.classList.toggle('active', x === b));
  });
  $$('[data-edit]', root).forEach((b) => b.onclick = () => {
    const e = state.entries.find((x) => x.id === b.dataset.edit);
    if (e) entrySheet({ entry: e });
  });
  $$('[data-day]', root).forEach((b) => b.onclick = () => {
    const next = dayKey(addDays(parseDay(historyDay), Number(b.dataset.day)));
    if (next > todayKey()) return;
    historyDay = next; render();
  });
  $$('[data-goto]', root).forEach((b) => b.onclick = () => { historyDay = b.dataset.goto; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  $$('[data-range]', root).forEach((b) => b.onclick = () => { statsRange = Number(b.dataset.range); chartSel = null; render(); });
  $$('[data-theme-set]', root).forEach((b) => b.onclick = () => { state.settings.theme = b.dataset.themeSet; save(); applyTheme(); render(); });
  $$('[data-drink-edit]', root).forEach((b) => b.onclick = () => drinkSheet(b.dataset.drinkEdit));
  $$('[data-qi]', root).forEach((inp) => inp.onchange = () => {
    const v = Math.round(Number(inp.value));
    if (v > 0 && v <= 5000) { state.settings.quick[Number(inp.dataset.qi)] = v; save(); }
    else inp.value = state.settings.quick[Number(inp.dataset.qi)];
  });

  const on = (id, ev, fn) => { const el = $(`#${id}`, root); if (el) el.addEventListener(ev, fn); };
  on('goal', 'change', (e) => {
    const v = Math.round(Number(e.target.value) / 10) * 10;
    if (v >= 250 && v <= 10000) { state.settings.goal = v; save(); toast(`Мета: ${fmt(v)} мл`); }
    else e.target.value = goal();
  });
  on('goalAuto', 'change', (e) => { state.settings.goalAuto = e.target.checked; updateGoalFromNorm(); save(); render(); });
  const normChange = (key, get) => (e) => { state.settings[key] = get(e.target); updateGoalFromNorm(); save(); render(); };
  on('weight', 'change', normChange('weight', (t) => clamp(Number(t.value) || 70, 30, 200)));
  on('activity', 'change', normChange('activity', (t) => t.value));
  on('hot', 'change', normChange('hot', (t) => t.checked));
  const rem = (key, get) => (e) => { state.settings.reminders[key] = get(e.target); save(); };
  on('remOn', 'change', (e) => (e.target.checked ? enableReminders(e.target) : disableReminders()));
  on('remTest', 'click', testReminder);
  on('checkUpdate', 'click', () => checkForUpdate(true));
  on('bkNow', 'click', () => backupNow(true));
  on('bkCopy', 'click', () => copyText(backupCode()));
  on('bkShare', 'click', shareCode);
  on('bkRestore', 'click', restoreFromCloud);
  on('wDrink', 'change', updateWidgetUrl);
  on('wMl', 'change', updateWidgetUrl);
  $$('[data-copy]', root).forEach((b) => b.onclick = () => copyText($(`#${b.dataset.copy}`).textContent));
  on('remStart', 'change', rem('start', (t) => t.value || '08:00'));
  on('remEnd', 'change', rem('end', (t) => t.value || '22:00'));
  on('remInt', 'change', rem('interval', (t) => Number(t.value)));
  on('remSmart', 'change', rem('smart', (t) => t.checked));
  on('importFile', 'change', (e) => { if (e.target.files[0]) importJSON(e.target.files[0]); e.target.value = ''; });

  $$('[data-action]', root).forEach((b) => b.onclick = () => {
    switch (b.dataset.action) {
      case 'custom': entrySheet(); break;
      case 'custom-day': entrySheet({ day: historyDay }); break;
      case 'use-norm': state.settings.goal = calcNorm(state.settings); save(); render(); toast(`Мета: ${fmt(goal())} мл`); break;
      case 'drink-new': drinkSheet(null); break;
      case 'export-json': shareOrDownload(`voda-backup-${todayKey()}.json`, JSON.stringify(state, null, 1), 'application/json'); break;
      case 'import-json': $('#importFile').click(); break;
      case 'export-csv': exportCSV(); break;
      case 'reset':
        if (confirm('Видалити всі записи та налаштування? Цю дію не можна скасувати.')) {
          state = DEFAULT_STATE(); save(); applyTheme(); render(); toast('Дані видалено');
        }
        break;
    }
  });
}

/* ============================================================
   Reminders (Web Push via the reminder server)
   ============================================================ */
const PUSH_KEY = 'water.push';
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushOn = () => { try { return localStorage.getItem(PUSH_KEY) === '1'; } catch (e) { return false; } };
const setPushOn = (v) => { try { v ? localStorage.setItem(PUSH_KEY, '1') : localStorage.removeItem(PUSH_KEY); } catch (e) {} };

function deviceId() {
  let id = null;
  try { id = localStorage.getItem('water.device'); } catch (e) {}
  if (!id) {
    const b = crypto.getRandomValues(new Uint8Array(18));
    id = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    try { localStorage.setItem('water.device', id); } catch (e) {}
  }
  return id;
}

function syncPayload() {
  const tk = todayKey();
  const lastDrink = state.entries.reduce((m, e) => (e.ts <= Date.now() ? Math.max(m, e.ts) : m), 0);
  return {
    id: deviceId(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv',
    reminders: state.settings.reminders,
    drinks: state.drinks.map(({ id, emoji, name, factor }) => ({ id, emoji, name, factor })),
    goal: goal(),
    total: Math.round(dayTotal(tk)),
    day: tk,
    lastDrink,
  };
}

async function api(path, body) {
  const res = await fetch(REMINDER_API + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

let syncTimer, lastSynced = '';
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 1200);
}
async function syncNow() {
  if (!navigator.onLine) return;
  const body = syncPayload();
  const sig = JSON.stringify(body);
  if (sig === lastSynced) return;
  try {
    const r = await api('/state', body);
    lastSynced = sig;
    // The server forgot us (e.g. subscription expired) — resubscribe silently if permission is still granted.
    if (pushOn() && r && r.subscribed === false && 'Notification' in window && Notification.permission === 'granted') await subscribe();
  } catch (e) { /* offline — will retry on next change or app open */ }
}

// Import drinks recorded from the home-screen widget (Shortcuts -> reminder server).
let pulling = false;
async function pullPending() {
  if (pulling || !navigator.onLine) return;
  pulling = true;
  try {
    const { entries = [] } = await api('/pending', { id: deviceId() });
    if (entries.length) {
      const have = new Set(state.entries.map((e) => e.id));
      const fresh = entries.filter((e) => e && e.id && !have.has(e.id) && e.ml > 0 && e.ts > 0)
        .map((e) => ({ id: e.id, ts: e.ts, drink: e.drink, ml: e.ml, factor: e.factor ?? 1 }));
      if (fresh.length) {
        state.entries.push(...fresh);
        try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
        render();
        const ml = fresh.reduce((a, e) => a + e.ml, 0);
        toast(`📲 З віджета: ${fresh.length} ${plural(fresh.length, 'запис', 'записи', 'записів')}, ${fmt(ml)} мл`);
      }
      await api('/ack', { id: deviceId(), ids: entries.map((e) => e.id) });
    }
  } catch (e) { /* offline */ }
  pulling = false;
  syncNow();
}

function urlB64ToUint8(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(VAPID_PUBLIC) });
  await api('/subscribe', { ...syncPayload(), subscription: sub.toJSON() });
  lastSynced = '';
}

async function enableReminders(input) {
  const fail = (msg) => { input.checked = false; state.settings.reminders.enabled = false; save(); render(); alert(msg); };
  if (!pushSupported() || !isStandalone()) {
    return fail('Нагадування працюють лише в застосунку, встановленому на початковий екран.\n\nВідкрийте сайт у Safari → «Поділитися» → «На початковий екран» і запускайте застосунок з іконки.');
  }
  // Must be called straight from the tap — iOS rejects permission requests made later.
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    return fail('Сповіщення заборонені.\n\nУвімкніть їх: Параметри iPhone → Сповіщення → Попий водички → «Дозволити сповіщення».');
  }
  state.settings.reminders.enabled = true;
  try {
    await subscribe();
    setPushOn(true);
    save(); render();
    toast('🔔 Нагадування увімкнено');
  } catch (e) {
    fail(`Не вдалося підключитися до сервера нагадувань (${e.message}). Перевірте інтернет і спробуйте ще раз.`);
  }
}

async function disableReminders() {
  state.settings.reminders.enabled = false;
  setPushOn(false);
  save(); render();
  try { await api('/unsubscribe', { id: deviceId() }); } catch (e) {}
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch (e) {}
  toast('🔕 Нагадування вимкнено');
}

async function testReminder() {
  try {
    const r = await api('/test', { id: deviceId() });
    if (r.ok) toast('Надіслано — сповіщення прийде за кілька секунд');
    else if (r.gone || r.error === 'not subscribed') {
      setPushOn(false); state.settings.reminders.enabled = false; save(); render();
      alert('Підписка на сповіщення втратила силу. Увімкніть нагадування ще раз.');
    } else toast(`Не вдалося надіслати (${r.status || r.error})`);
  } catch (e) { toast('Немає зв\'язку з сервером'); }
}

/* ---------- Widget (Shortcuts) ---------- */
const widgetAddUrl = (ml, drink) => `${REMINDER_API}/add?id=${deviceId()}&ml=${ml}&drink=${encodeURIComponent(drink)}`;
const widgetTodayUrl = () => `${REMINDER_API}/today?id=${deviceId()}`;

function widgetCardHTML() {
  const sel = state.drinks[0];
  const vols = [...new Set([...state.settings.quick, 100, 200, 250, 300, 500, 750, 1000])].sort((a, b) => a - b);
  return `
    <section class="card">
      <h2>Віджет на головному екрані</h2>
      <p class="hint" style="margin:0 0 10px">Кнопки для швидкого запису без відкривання застосунку — через стандартний застосунок iPhone «Команди». Записи підтягнуться, коли ви відкриєте «Попий водички».</p>
      <div class="field">
        <label class="lbl" for="wDrink">Напій</label>
        <select id="wDrink" class="input">${state.drinks.map((d) => `<option value="${d.id}">${d.emoji} ${esc(d.name)}</option>`).join('')}</select>
      </div>
      <div class="field">
        <label class="lbl" for="wMl">Об'єм</label>
        <select id="wMl" class="input">${vols.map((v) => `<option value="${v}" ${v === 250 ? 'selected' : ''}>${fmt(v)} мл</option>`).join('')}</select>
      </div>
      <div class="urlbox"><code id="wUrl">${esc(widgetAddUrl(250, sel.id))}</code></div>
      <div class="btn-row"><button class="btn primary" data-copy="wUrl">📋 Скопіювати посилання</button></div>
      <details class="howto">
        <summary>Як створити кнопку (2 хв)</summary>
        <ol>
          <li>Скопіюйте посилання вище.</li>
          <li>Відкрийте застосунок <b>«Команди»</b> → вкладка <b>«Команди»</b> → <b>＋</b> угорі праворуч.</li>
          <li>У пошуку дій введіть <b>«Отримати вміст URL»</b> і виберіть цю дію.</li>
          <li>Натисніть на синє слово <b>URL</b> у дії та вставте посилання.</li>
          <li>Знову в пошуку дій введіть <b>«Показати сповіщення»</b> і додайте дію. Натисніть на текст «Привіт, світе!», зітріть його та виберіть змінну <b>«Вміст URL»</b> над клавіатурою.</li>
          <li>Угорі натисніть на назву команди → <b>«Перейменувати»</b>, наприклад «💧 250 мл». Там же можна вибрати значок і колір. Натисніть <b>«Готово»</b>.</li>
          <li>Повторіть для інших напоїв чи об'ємів (наприклад, «☕ Кава 250»).</li>
          <li>На головному екрані утримуйте палець на порожньому місці → <b>«Редагувати»</b> → <b>«Додати віджет»</b> → <b>«Команди»</b> → середній розмір вміщує 4 кнопки → <b>«Додати віджет»</b>. Натисніть на віджет у режимі редагування, щоб вибрати, які команди показувати.</li>
        </ol>
        <p class="hint">Команду можна запускати й голосом: «Привіт, Siri, 💧 250 мл» — назва команди стає фразою.</p>
      </details>
      <div class="field" style="margin-top:6px">
        <span class="lbl">Кнопка «Скільки випито?»<small>показує прогрес за сьогодні — зробіть так само, як вище</small></span>
      </div>
      <div class="urlbox"><code id="wToday">${esc(widgetTodayUrl())}</code></div>
      <div class="btn-row"><button class="btn" data-copy="wToday">📋 Скопіювати</button></div>
      <p class="hint">⚠️ Посилання особисті — не діліться ними. </p>
    </section>`;
}

function updateWidgetUrl() {
  const el = $('#wUrl');
  if (el) el.textContent = widgetAddUrl($('#wMl').value, $('#wDrink').value);
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('Скопійовано'); }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = t; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Скопійовано'); } catch (err) { toast('Не вдалося скопіювати'); }
    document.body.removeChild(ta);
  }
}

function pushStatusHTML() {
  const r = state.settings.reminders;
  if (!isStandalone()) {
    return `<div class="note">📲 <span>Щоб отримувати нагадування, додайте застосунок на початковий екран (Safari → «Поділитися» → «На початковий екран») і відкривайте його з іконки.</span></div>`;
  }
  if (r.enabled && pushOn()) {
    return `<div class="btn-row"><button class="btn" id="remTest">🔔 Надіслати тестове нагадування</button></div>
      <p class="hint">Нагадування надходять приблизно з точністю до 5 хвилин.${r.smart ? ' Після кожного запису відлік інтервалу починається заново.' : ''}</p>`;
  }
  return `<p class="hint">Увімкніть перемикач і дозвольте сповіщення.</p>`;
}

/* ============================================================
   Encrypted cloud backup
   The recovery code never leaves the phone: the server gets a SHA-256-derived
   lookup key and AES-GCM ciphertext keyed by another hash of the code.
   ============================================================ */
const BK_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BK_META = 'water.backup';
const enc8 = new TextEncoder();

const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtCode = (c) => normCode(c).match(/.{1,4}/g).join('-');
const validCode = (c) => { const n = normCode(c); return n.length === 16 && [...n].every((ch) => BK_ALPHABET.includes(ch)); };

function backupCode() {
  let c = null;
  try { c = localStorage.getItem('water.backupCode'); } catch (e) {}
  if (!c) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    c = fmtCode([...b].map((x) => BK_ALPHABET[x & 31]).join(''));
    try { localStorage.setItem('water.backupCode', c); } catch (e) {}
  }
  return c;
}
function backupMeta() { try { return JSON.parse(localStorage.getItem(BK_META)) || {}; } catch (e) { return {}; } }
function setBackupMeta(m) { try { localStorage.setItem(BK_META, JSON.stringify(m)); } catch (e) {} }

async function sha256(str) { return new Uint8Array(await crypto.subtle.digest('SHA-256', enc8.encode(str))); }
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = (str) => Uint8Array.from(atob(str), (ch) => ch.charCodeAt(0));

async function codeKeys(code) {
  const n = normCode(code);
  const lookup = hex(await sha256(`water-backup-id|${n}`));
  const aes = await crypto.subtle.importKey('raw', await sha256(`water-backup-enc|${n}`), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { lookup, aes };
}

async function gzip(u8, on) {
  if (!on) return u8;
  const stream = new Blob([u8]).stream().pipeThrough(new (on === 'in' ? CompressionStream : DecompressionStream)('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const canGzip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

const backupData = () => ({ version: state.version, settings: state.settings, drinks: state.drinks, entries: state.entries });
function quickHash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + str.length; }

let bkTimer = null, bkBusy = false;
const BK_MIN_GAP = 10 * 60000; // at most one automatic upload per 10 minutes

function scheduleBackup() {
  clearTimeout(bkTimer);
  const m = backupMeta();
  const wait = Math.max(5000, (m.ts || 0) + BK_MIN_GAP - Date.now());
  bkTimer = setTimeout(() => backupNow(false), wait);
}

async function backupNow(manual) {
  if (bkBusy || !navigator.onLine) { if (manual) toast('Немає з\'єднання з інтернетом'); return; }
  const data = backupData();
  const raw = JSON.stringify(data);
  const h = quickHash(raw);
  const m = backupMeta();
  if (!manual && m.hash === h) return;
  // Safety: never let an emptied phone overwrite a cloud copy that has history.
  if (!manual && data.entries.length === 0 && (m.count || 0) > 0) return;
  bkBusy = true;
  try {
    const { lookup, aes } = await codeKeys(backupCode());
    const gz = canGzip();
    const plain = await gzip(enc8.encode(raw), gz && 'in');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, plain));
    const blob = new Uint8Array(iv.length + ct.length); blob.set(iv); blob.set(ct, iv.length);
    const r = await api('/backup', { key: lookup, blob: b64(blob), meta: { count: data.entries.length, gz } });
    setBackupMeta({ ts: r.ts || Date.now(), hash: h, count: data.entries.length });
    if (manual) toast('☁️ Копію збережено');
    if (tab === 'settings' && $('#bkStatus')) $('#bkStatus').innerHTML = backupStatusHTML();
  } catch (e) {
    if (manual) toast('Не вдалося зберегти копію');
  } finally { bkBusy = false; }
}

function backupStatusHTML() {
  const m = backupMeta();
  if (!m.ts) return '⏳ Копію ще не створено';
  const d = new Date(m.ts);
  const when = dayKey(d) === todayKey() ? `сьогодні о ${timeStr(m.ts)}` : `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} о ${timeStr(m.ts)}`;
  return `✓ Остання копія: ${when} · ${m.count} ${plural(m.count, 'запис', 'записи', 'записів')}`;
}

function cloudCardHTML() {
  return `
    <p class="hint" style="margin:0 0 10px">Записи автоматично зберігаються на сервері в зашифрованому вигляді. Відновити їх (зокрема на новому iPhone) можна лише за кодом нижче.</p>
    <div class="field" style="border-top:0;padding-top:0"><span class="lbl small" id="bkStatus">${backupStatusHTML()}</span></div>
    <div class="lbl small muted" style="margin-top:4px">Ваш код відновлення</div>
    <div class="codebox tnum">${esc(backupCode())}</div>
    <div class="btn-row"><button class="btn" id="bkCopy">📋 Копіювати</button><button class="btn" id="bkShare">📝 У Нотатки</button></div>
    <p class="hint">⚠️ Збережіть код у Нотатках або «Паролях». Без нього відновити копію неможливо — навіть мені. Код у кожного телефона свій.</p>
    <div class="btn-row"><button class="btn" id="bkNow">☁️ Зберегти</button><button class="btn" id="bkRestore">⤓ Відновити</button></div>`;
}

async function shareCode() {
  const text = `Попий водички — код відновлення: ${backupCode()}\n${location.origin}${location.pathname}`;
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  copyText(text);
}

async function restoreFromCloud() {
  const input = prompt('Введіть код відновлення (16 символів, наприклад ABCD-EFGH-JKLM-NPQR):', '');
  if (input === null) return;
  if (!validCode(input)) { alert('Код має складатися з 16 літер і цифр. Перевірте й спробуйте ще раз.'); return; }
  try {
    const { lookup, aes } = await codeKeys(input);
    const r = await api('/restore', { key: lookup });
    if (!r.ok) { alert('Копію за цим кодом не знайдено.'); return; }
    const blob = unb64(r.blob);
    let plain;
    try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.subarray(0, 12) }, aes, blob.subarray(12))); }
    catch (e) { alert('Не вдалося розшифрувати копію.'); return; }
    if (r.gz) plain = await gzip(plain, 'out');
    const data = JSON.parse(new TextDecoder().decode(plain));
    const d = new Date(r.ts);
    const have = new Set(state.entries.map((e) => e.id));
    const add = (data.entries || []).filter((e) => e && e.id && !have.has(e.id));
    if (!confirm(`Знайдено копію від ${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${timeStr(r.ts)}: ${r.count} записів.\n\nДодати ${add.length} відсутніх записів до цього телефона? Наявні записи залишаться.`)) return;
    state.entries.push(...add);
    const myDrinks = new Set(state.drinks.map((x) => x.id));
    if (state.entries.length === add.length) {
      // Fresh phone: take everything from the backup.
      state.settings = { ...state.settings, ...data.settings, reminders: { ...state.settings.reminders, ...(data.settings || {}).reminders, enabled: false } };
      state.drinks = data.drinks && data.drinks.length ? data.drinks : state.drinks;
    } else {
      (data.drinks || []).forEach((x) => { if (!myDrinks.has(x.id)) state.drinks.push(x); });
    }
    // Continue backing up into the same slot so the code stays the same.
    try { localStorage.setItem('water.backupCode', fmtCode(input)); } catch (e) {}
    setBackupMeta({});
    save(); applyTheme(); render();
    toast(`⤓ Відновлено ${add.length} ${plural(add.length, 'запис', 'записи', 'записів')}`);
  } catch (e) { alert(`Не вдалося відновити: ${e.message}`); }
}

// Ask iOS to keep this app's storage even when the phone is low on space.
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
}

/* ============================================================
   Startup
   ============================================================ */
// Deep link: ?add=250&drink=tea (used by notification actions later).
(() => {
  const q = new URLSearchParams(location.search);
  const add = Number(q.get('add'));
  if (add > 0 && add <= 5000) {
    addEntry(add, q.get('drink') || state.settings.lastDrink || 'water');
  }
  if (location.search) history.replaceState(null, '', location.pathname);
})();

// The reminders switch is only "on" when this phone actually holds a push subscription.
if (state.settings.reminders.enabled && (!pushOn() || !('Notification' in window) || Notification.permission !== 'granted')) {
  state.settings.reminders.enabled = false;
  setPushOn(false);
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
}

applyTheme();
render();

// Hairline under the header once content scrolls beneath it.
window.addEventListener('scroll', () => { $('.topbar').classList.toggle('scrolled', window.scrollY > 4); }, { passive: true });

// Refresh "today" when the app returns to the foreground (e.g. the next morning).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { render(); pullPending(); }
});
setTimeout(pullPending, 800);
setTimeout(() => backupNow(false), 4000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleBackup(); });
setInterval(() => { if (tab === 'today' && document.visibilityState === 'visible' && $('#sheet').hidden) render(); }, 60000);

/* ---------- Automatic updates ----------
   iOS keeps home-screen apps alive in the background, so a new version would
   only arrive after a cold start. Check on every return to the foreground and
   every 15 minutes; when a new version takes over, reload (but never under an
   open sheet) and say so. */
let updateReady = false, updateReloading = false, lastUpdateCheck = 0;

function applyUpdate() {
  if (updateReloading || !$('#sheet').hidden) return;
  updateReloading = true;
  try { localStorage.setItem('water.updated', '1'); } catch (e) {}
  location.reload();
}

async function checkForUpdate(manual = false) {
  if (!('serviceWorker' in navigator)) return;
  if (!manual && Date.now() - lastUpdateCheck < 60000) return;
  lastUpdateCheck = Date.now();
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;
    await reg.update();
    if (manual) toast(reg.installing || reg.waiting ? '⬇︎ Завантажую оновлення…' : '✓ У вас остання версія');
  } catch (e) { if (manual) toast('Немає з\'єднання'); }
}

if ('serviceWorker' in navigator) {
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; } // first install took control — nothing to refresh
    updateReady = true;
    applyUpdate();
  });
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(() => checkForUpdate()).catch(() => {}));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  setInterval(() => { if (document.visibilityState === 'visible') checkForUpdate(); }, 15 * 60000);
}

try {
  if (localStorage.getItem('water.updated')) {
    localStorage.removeItem('water.updated');
    setTimeout(() => toast(`✨ Застосунок оновлено до версії ${APP_VERSION}`), 600);
  }
} catch (e) {}
