// Сервис-воркер: хранит оболочку приложения, чтобы оно открывалось быстро и ставилось
// на главный экран. Данные (Firebase) он не трогает.
const CACHE = 'yawish-shell-117a84bd74'; // при сборке заменяется отпечатком содержимого (build.mjs)

// Push от сервера (FCM, сообщение только с data): title, body, url, tag. Если приложение открыто и на экране,
// пользователь и так увидит событие внутри приложения, поэтому системное уведомление не показываем.
self.addEventListener('push', (e) => {
  let p = {};
  try { const j = e.data?.json() || {}; p = j.data || j; } catch { /* пустой push */ }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    if (list.some((c) => c.visibilityState === 'visible')) return;
    return self.registration.showNotification(p.title || 'WishMe', {
      body: p.body || '', tag: p.tag || undefined, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
      data: { url: p.url || './#/alerts' }
    });
  }));
});
// Нажатие на уведомление: открываем приложение на вкладке «Уведомления».
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './#/alerts', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => c.url.startsWith(self.registration.scope));
    if (w) { w.navigate(url).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/api.js', 'js/cropper.js', 'js/util.js', 'js/config.js', 'js/theme.js', 'js/push.js', 'js/guide.js', 'icons/logo.webp',
  'js/store-demo.js', 'js/store-firebase.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // Сначала сеть (чтобы обновления приходили сразу), при отсутствии сети — кэш.
  e.respondWith(
    // Мимо HTTP-кэша браузера (с проверкой по ETag — это дёшево), чтобы обновления не застревали на 10 минут и дольше.
    fetch(req.mode === 'navigate' ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : new Request(req, { cache: 'no-cache' })).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('index.html')))
  );
});

