// Настройки приложения.
// Пока firebase = null, приложение работает в ДЕМО-режиме (данные хранятся
// только в вашем браузере, без интернета и без Firebase).
//
// Чтобы подключить настоящую базу, вставьте сюда объект настроек из консоли
// Firebase (Project settings → Your apps → Web app → firebaseConfig).
// Это не секрет: защита данных держится на правилах firestore.rules.

export const CONFIG = {
  appName: 'WishMe',
  version: '1.11',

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

  // Push-уведомления (когда приложение закрыто). Рассылает Cloudflare Worker (worker/push.js), инструкция в docs/PUSH.md.
  //   url      — адрес Worker'а, например https://wishme-push.ВАШ-АККАУНТ.workers.dev
  //   vapidKey — открытый ключ VAPID (VAPID_PUBLIC из node worker/gen-vapid.mjs)
  // Пусто = push выключены, остаются уведомления внутри открытого приложения.
  push: { url: '', vapidKey: '' },

  // Адрес функции для превью ссылок (Cloudflare Worker), см. docs/SETUP.md.
  // Пусто = превью отключены, фото и название вводятся вручную.
  previewUrl: '',

  // Только для разработки: подключаться к локальным эмуляторам Firebase.
  emulator: false
};
