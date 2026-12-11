// Push-уведомления (стандартный Web Push), работают, когда приложение закрыто.
// Клиент подписывает устройство и отправляет подписку серверу уведомлений (push-server/, worker/push.js, docs/PUSH.md);
// сервер же рассылает сообщения. Без config.push.url и vapidKey push выключены: остаются уведомления внутри открытого приложения.

export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const pushConfigured = (cfg) => !!(cfg?.url && cfg?.vapidKey);

async function getSub(cfg, create) {
  const reg = await navigator.serviceWorker.ready;
  let old = await reg.pushManager.getSubscription();
  // Подписка сделана под другой ключ сервера (сервер сменился) — такие уведомления не дойдут: подписываемся заново.
  const k = old?.options?.applicationServerKey;
  if (old && create && k && cfg.vapidKey && btoa(String.fromCharCode(...new Uint8Array(k))) !== btoa(String.fromCharCode(...keyBytes(cfg.vapidKey)))) {
    await old.unsubscribe().catch(() => {}); old = null;
  }
  if (old || !create) return old;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.vapidKey) });
}

// Включить на этом устройстве (разрешение уже выдано). true — подписка сохранена на сервере.
export async function enablePush(api, uid, cfg, name) {
  if (!pushConfigured(cfg) || !pushSupported() || Notification.permission !== 'granted') return false;
  const sub = await getSub(cfg, true);
  await api.pushCall('/register', { subscription: sub.toJSON(), name });
  localStorage.setItem('wm-push-' + uid, '1');
  return true;
}

// Выключить (и при выходе из аккаунта обязательно): чужие уведомления не должны идти на этот телефон.
export async function disablePush(api, uid, cfg) {
  if (!localStorage.getItem('wm-push-' + uid)) return;
  localStorage.removeItem('wm-push-' + uid);
  if (!pushConfigured(cfg) || !pushSupported()) return;
  try {
    const sub = await getSub(cfg, false);
    if (sub) { await api.pushCall('/unregister', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  } catch { /* ok */ }
}

export const pushActive = (uid) => !!localStorage.getItem('wm-push-' + uid);
