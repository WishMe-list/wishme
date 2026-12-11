// Настройки приложения.
// Пока firebase = null, приложение работает в ДЕМО-режиме (данные хранятся
// только в вашем браузере, без интернета и без Firebase).
//
// Чтобы подключить настоящую базу, вставьте сюда объект настроек из консоли
// Firebase (Project settings → Your apps → Web app → firebaseConfig).
// Это не секрет: защита данных держится на правилах firestore.rules.

export const CONFIG = {
  appName: 'WishMe',
  version: '1.29',

  firebase: {
    apiKey: 'AIzaSyCpgDOwZmFeZD1qAb27-KddUI_ozUZu3Lc',
    authDomain: 'wishme-list.firebaseapp.com',
    projectId: 'wishme-list',
    storageBucket: 'wishme-list.firebasestorage.app',
    messagingSenderId: '359293299671',
    appId: '1:359293299671:web:3b7df7992f197acd56b992'
  }
  /* Пример (оставлен для справки):
  firebase: {
    apiKey: '...',
    authDomain: '....firebaseapp.com',
    projectId: '...',
    storageBucket: '...',
    messagingSenderId: '...',
    appId: '...'
  }
  */,

  // Push-уведомления (когда приложение закрыто). Рассылает сервер на Vercel (push-server/ + worker/push.js), инструкция в docs/PUSH.md.
  // Cloudflare (*.workers.dev) не открывается в части сетей, поэтому сервер переехал.
  //   url      — адрес сервера вместе с /api
  //   vapidKey — открытый ключ VAPID (VAPID_PUBLIC из node worker/gen-vapid.mjs)
  // Пусто = push выключены, остаются уведомления внутри открытого приложения.
  push: {
    url: 'https://wishme-push.vercel.app/api',
    vapidKey: 'BEH-q_zjqYpuqqhGllEpNHAMXRa7FhTWxCp3Gc05ioelh8MV78g0R7NpNn3PhgPwDYvTKUmm0E1viuijW67Ftr0',
  },

  // Превью ссылок: сервер на Vercel (push-server/api/preview.js). Пусто = превью отключены.
  previewUrl: 'https://wishme-push.vercel.app/api/preview',

  // Только для разработки: подключаться к локальным эмуляторам Firebase.
  emulator: false
};

// Свой сервер в России (server/, сейчас Yandex Cloud): nginx пересылает /fs, /idt, /st в Google, /api — сервер уведомлений.
// Сайт на github.io и сам сервер ходят за входом, базой, уведомлениями и превью только через него —
// зарубежные googleapis.com и vercel.app браузеру больше не нужны. Локально (localhost) — напрямую, как раньше.
export const SERVER = '51.250.85.144';
const local = typeof location !== 'undefined' && /^localhost$|^127\./.test(location.hostname);
export const SELF_HOSTED = !local;
if (SELF_HOSTED) {
  CONFIG.proxyHost = SERVER;
  CONFIG.push = { url: `https://${SERVER}/api`, vapidKey: 'BLAZPu2g2541I2FeuD9PzQ8f7qE4EUMOHkULIdk9xUxGBfhQ2cYM1dzXQP1sS3_o0U8d65n1XeqoFb9rGBEWrXY' };
  CONFIG.previewUrl = `https://${SERVER}/api/preview`;
}
