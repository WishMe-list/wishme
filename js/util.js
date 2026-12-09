// Мелкие помощники: безопасный вывод, ссылки, картинки, даты.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Пускаем в href только http(s): иначе javascript: и подобное.
export function safeUrl(u) {
  try {
    const x = new URL(String(u).trim());
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
  } catch { return ''; }
}

export function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : '';
}

export function shopOf(url) {
  const h = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  if (/(^|\.)ozon\.(ru|by|kz|com)$/.test(h)) return 'ozon';
  if (/(^|\.)(wildberries\.ru|wb\.ru)$/.test(h)) return 'wb';
  if (/(^|\.)market\.yandex\.ru$/.test(h)) return 'market';
  return h ? 'other' : '';
}
export const SHOP_NAMES = { ozon: 'Ozon', wb: 'Wildberries', market: 'Яндекс Маркет', other: 'Магазин' };

const ALPHA = 'abcdefghijklmnopqrstuvwxyz234567';
export function randomId(n = 24) {
  const b = new Uint8Array(n); crypto.getRandomValues(b);
  return Array.from(b, (x) => ALPHA[x % 32]).join('');
}

export const COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899'];
export const COLOR_NAMES = ['красный', 'оранжевый', 'жёлтый', 'зелёный', 'бирюзовый', 'синий', 'фиолетовый', 'розовый'];

// Окно поверх страницы (диалог): фокус остаётся внутри, Esc закрывает, по закрытии фокус возвращается
// на прежний элемент, а остальная страница скрыта от скринридеров. Возвращает функцию «снять ловушку».
export function trapFocus(layer, onEscape) {
  const prev = document.activeElement;
  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"])';
  const hidden = [...document.body.children].filter((el) => el !== layer && !el.hasAttribute('aria-hidden') && el.id !== 'toast');
  hidden.forEach((el) => { el.setAttribute('aria-hidden', 'true'); el.inert = true; });
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape?.(); return; }
    if (e.key !== 'Tab') return;
    const items = [...layer.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !layer.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !layer.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  return () => {
    document.removeEventListener('keydown', onKey, true);
    hidden.forEach((el) => { el.removeAttribute('aria-hidden'); el.inert = false; });
    if (prev && prev.isConnected) prev.focus({ preventScroll: true });
  };
}

export const EMOJIS = ['🙂', '😎', '🦊', '🐱', '🐶', '🐼', '🦄', '🌸', '🍀', '⭐', '🚀', '🎸', '🧔', '👩', '🧑', '👧', '👦', '🧓'];
export const colorFor = (seed) => COLORS[[...String(seed)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

// Уменьшаем картинку в телефоне до небольшого JPEG (в базе хранится как строка).
export function resizeImage(file, maxSide = 640, quality = 0.75) {
  return new Promise((resolve, reject) => {
    // file может быть файлом или готовой строкой data:image/... (например, от превью ссылки)
    const isStr = typeof file === 'string';
    if (!file || (!isStr && !file.type.startsWith('image/')) || (isStr && !/^data:image\//.test(file))) return reject(new Error('Нужна картинка'));
    const url = isStr ? file : URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // прозрачный фон PNG иначе станет чёрным
      ctx.drawImage(img, 0, 0, c.width, c.height);
      if (!isStr) URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { if (!isStr) URL.revokeObjectURL(url); reject(new Error('Не удалось открыть картинку')); };
    img.src = url;
  });
}

// Маленькое превью для списков (до ~30 КБ): сторона 360 px, качество снижаем, пока не влезет в лимит базы.
export const THUMB_MAX = 38000;
export async function makeThumb(img) {
  let t = '';
  for (const q of [0.7, 0.55, 0.4]) {
    t = await resizeImage(img, 360, q);
    if (t.length <= THUMB_MAX) return t;
  }
  return resizeImage(img, 240, 0.4);
}

export function ago(ts) {
  if (!ts) return '';
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'только что';
  const m = Math.round(s / 60); if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60); if (h < 24) return `${h} ч назад`;
  const d = Math.round(h / 24); if (d < 30) return `${d} дн назад`;
  return new Date(ts).toLocaleDateString('ru-RU');
}

// plural(2, ['желание', 'желания', 'желаний']) -> 'желания'
export function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  return b === 1 ? one : many;
}

export const copyText = async (t) => {
  try { await navigator.clipboard.writeText(t); return true; } catch { return false; }
};
