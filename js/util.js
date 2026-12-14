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
  if (m) return m[0].replace(/[),.;!?»]+$/, '');
  // Без https:// — «wildberries.ru/catalog/…», «www.ozon.ru/…»: дописываем протокол сами.
  const d = String(text || '').match(/(?:^|[\s(«"'])((?:[a-z0-9-]+\.)+(?:ru|com|net|org|by|kz|рф|shop|store|market)(?:\/[^\s<>"'»]*)?)/i);
  return d ? 'https://' + d[1].replace(/[),.;!?]+$/, '') : '';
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

// ---- Фото: размеры и формат --------------------------------------------------------------
// Основное фото желания: 1080 px по длинной стороне (чётко на экране телефона), лимит строки ~300 000 символов (~220 КБ).
// Превью для плиток: 480 px, до THUMB_MAX символов. Формат WebP (на ~25–35% легче JPEG при том же качестве),
// если браузер умеет его кодировать (Chrome, Android, Firefox); иначе JPEG (например, Safari на iPhone).
export const PHOTO_SIDE = 1080, PHOTO_MAX = 300000;
let webpOk;
export function canWebp() {
  if (webpOk === undefined) {
    try { const c = document.createElement('canvas'); c.width = c.height = 2; webpOk = c.toDataURL('image/webp', 0.8).startsWith('data:image/webp'); }
    catch { webpOk = false; }
  }
  return webpOk;
}
// Кодируем canvas в строку data:, снижая качество (а если не хватает — размер), пока не влезет в maxLen.
export function encodeImage(canvas, maxLen = Infinity, quality = 0.8, minQuality = 0.5) {
  const type = canWebp() ? 'image/webp' : 'image/jpeg';
  let c = canvas;
  for (;;) {
    for (let q = quality; q >= minQuality - 1e-9; q -= 0.08) {
      const out = c.toDataURL(type, q);
      if (out.length <= maxLen) return out;
    }
    if (Math.max(c.width, c.height) < 240) return c.toDataURL(type, minQuality);
    c = scaleCanvas(c, 0.85);
  }
}
// Плавное уменьшение: шагами не более чем вдвое, иначе canvas теряет резкость и даёт «лесенку».
function scaleCanvas(src, k) {
  let cur = src, w = src.width, h = src.height;
  const tw = Math.max(1, Math.round(src.width * k)), th = Math.max(1, Math.round(src.height * k));
  do {
    w = Math.max(tw, Math.round(w / 2)); h = Math.max(th, Math.round(h / 2));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); // прозрачный фон PNG иначе станет чёрным
    ctx.drawImage(cur, 0, 0, w, h);
    cur = c;
  } while (w > tw || h > th);
  return cur;
}

// Уменьшаем картинку в телефоне (в базе хранится как строка data:). maxLen — лимит длины строки.
export function resizeImage(file, maxSide = PHOTO_SIDE, quality = 0.8, maxLen = Infinity) {
  return new Promise((resolve, reject) => {
    // file может быть файлом или готовой строкой data:image/... (например, от превью ссылки)
    const isStr = typeof file === 'string';
    if (!file || (!isStr && !file.type.startsWith('image/')) || (isStr && !/^data:image\//.test(file))) return reject(new Error('Нужна картинка'));
    const url = isStr ? file : URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
      // Первый шаг — не больше 2× целевого размера и не больше 4096 px: Safari на iPhone не создаёт огромные canvas.
      const k0 = Math.min(1, Math.min(maxSide * 2, 4096) / Math.max(W, H));
      const base = document.createElement('canvas');
      base.width = Math.max(1, Math.round(W * k0)); base.height = Math.max(1, Math.round(H * k0));
      const ctx = base.getContext('2d');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, base.width, base.height); // прозрачный фон PNG иначе станет чёрным
      ctx.drawImage(img, 0, 0, base.width, base.height);
      if (!isStr) URL.revokeObjectURL(url);
      const k = Math.min(1, maxSide / Math.max(base.width, base.height));
      resolve(encodeImage(k < 1 ? scaleCanvas(base, k) : base, maxLen, quality));
    };
    img.onerror = () => { if (!isStr) URL.revokeObjectURL(url); reject(new Error('Не удалось открыть картинку')); };
    img.src = url;
  });
}

// Превью для плиток (до ~28 КБ): сторона 480 px; качество, а при нужде и размер, снижаются, пока не влезет в лимит базы.
export const THUMB_MAX = 38000;
export const makeThumb = (img) => resizeImage(img, 480, 0.72, THUMB_MAX);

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
