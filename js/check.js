// Проверка связи с сервисами WishMe (check.html). Каждый адрес — отдельно, с таймаутом,
// а крупные файлы читаются целиком: в части сетей соединение «замирает» после первых ~16 КБ.
const KEY = 'AIzaSyCpgDOwZmFeZD1qAb27-KddUI_ozUZu3Lc';
import { SERVER } from './config.js';
const OWN = !/^localhost$|^127\./.test(location.hostname);
const S = `https://${SERVER}/`;
// Свой сервер: вход, база и уведомления идут через него.
const OWN_TESTS = [
  ['Сайт', 'js/app.js', { cache: 'no-store' }, true],
  ['Библиотека Firebase', 'js/vendor/firebase/firebase-firestore.js', { cache: 'no-store' }, true],
  ['Вход и регистрация', `${S}idt/v1/accounts:lookup?key=${KEY}`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }],
  ['Продление входа', `${S}st/v1/token?key=${KEY}`, { method: 'POST', body: 'grant_type=refresh_token&refresh_token=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
  ['База данных', S + 'fs/v1/projects/wishme-list/databases/(default)/documents/invites/check', {}],
  ['Уведомления и превью', S + 'api/account', {}]
];
const DIRECT_TESTS = [
  ['Сайт (GitHub Pages)', 'js/app.js', { cache: 'no-store' }, true],
  ['Библиотека Firebase (gstatic)', 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js', {}, true],
  ['Вход и регистрация (Firebase Auth)', `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${KEY}`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }],
  ['Продление входа (securetoken)', `https://securetoken.googleapis.com/v1/token?key=${KEY}`, { method: 'POST', body: 'grant_type=refresh_token&refresh_token=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
  ['База данных (Firestore)', 'https://firestore.googleapis.com/v1/projects/wishme-list/databases/(default)/documents/invites/__check__', {}],
  ['Вход через Google (firebaseapp)', 'https://wishme-list.firebaseapp.com/__/auth/handler', { mode: 'no-cors' }],
  ['Уведомления и превью (Vercel)', 'https://wishme-push.vercel.app/api/account', {}]
];
const TESTS = OWN ? OWN_TESTS : DIRECT_TESTS;
const list = document.getElementById('list'), out = document.getElementById('out');
const results = [];

async function probe(url, init, full) {
  const ctl = new AbortController(), t0 = performance.now();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    let size = 0;
    if (full && r.body) { const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; size += value.length; } }
    return { ok: true, ms: Math.round(performance.now() - t0), info: (r.type === 'opaque' ? 'ответ получен' : `HTTP ${r.status}`) + (size ? `, ${Math.round(size / 1024)} КБ` : '') };
  } catch (e) {
    return { ok: false, ms: Math.round(performance.now() - t0), info: e.name === 'AbortError' ? 'нет ответа за 15 с (зависло)' : 'соединение не установлено' };
  } finally { clearTimeout(timer); }
}

async function run() {
  results.length = 0; out.hidden = true;
  list.innerHTML = TESTS.map(([name], i) => `<div class="row-c"><b>${name}</b><span id="r${i}" class="wait">проверяю…</span></div>`).join('');
  await Promise.all(TESTS.map(async ([name, url, init, full], i) => {
    const r = await probe(url, init || {}, full);
    results[i] = `${r.ok ? 'OK ' : 'ERR'} ${name}: ${r.info}, ${r.ms} мс`;
    const el = document.getElementById('r' + i);
    el.className = r.ok ? 'ok' : 'bad';
    el.textContent = `${r.ok ? '✓' : '✗'} ${r.info} · ${r.ms} мс`;
  }));
}
document.getElementById('again').addEventListener('click', run);
document.getElementById('copy').addEventListener('click', async () => {
  const text = `Проверка связи WishMe ${new Date().toLocaleString('ru-RU')}\n${navigator.userAgent}\n` + results.join('\n');
  out.textContent = text; out.hidden = false;
  try { await navigator.clipboard.writeText(text); document.getElementById('copy').textContent = 'Скопировано ✓'; } catch { /* текст виден ниже */ }
});
run();
