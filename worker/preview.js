// Cloudflare Worker: достаёт название, картинку и цену по ссылке на товар.
//
// Защита:
//  - работает только для вошедших пользователей вашего Firebase-проекта (проверяется токен);
//  - ходит только на разрешённые магазины и проверяет каждый редирект;
//  - CORS открыт только для вашего сайта;
//  - никаких данных не хранит и не логирует.
//
// Переменные окружения (Settings → Variables):
//   FIREBASE_PROJECT_ID = id вашего проекта Firebase
//   ALLOWED_ORIGIN      = https://ВАШ-ЛОГИН.github.io   (без слэша в конце)

const SHOP_HOSTS = [/(^|\.)ozon\.(ru|by|kz|com)$/, /(^|\.)(wildberries\.ru|wb\.ru)$/, /(^|\.)market\.yandex\.ru$/];
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const UA = 'Mozilla/5.0 (compatible; YaWishPreview/1.0)';

const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const allowedHost = (h) => SHOP_HOSTS.some((re) => re.test(h));

async function verifyToken(token, projectId) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(b64u(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64u(p)));
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== 'RS256') throw new Error('alg');
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('aud/iss');
  if (!payload.exp || payload.exp < now || !payload.sub) throw new Error('exp');
  if (payload.email_verified !== true && payload.firebase?.sign_in_provider !== 'google.com') throw new Error('email not verified');
  const jwks = await (await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('signature');
  return payload;
}

async function fetchPage(url) {
  let u = new URL(url);
  for (let i = 0; i < 5; i++) {
    if (u.protocol !== 'https:' || !allowedHost(u.hostname)) throw new Error('host not allowed');
    const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { u = new URL(r.headers.get('location'), u); continue; }
    if (!r.ok) throw new Error('status ' + r.status);
    const html = (await r.text()).slice(0, 600000);
    return { html, url: u.href };
  }
  throw new Error('too many redirects');
}

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
function meta(html, names) {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${n}["']`, 'i');
    const m = html.match(re);
    if (m) return decode(m[1] || m[2] || '').trim();
  }
  return '';
}

// Страница-заглушка «проверка на робота» — признаки антибота.
const looksBlocked = (html) => /captcha|antibot|are you a robot|Доступ ограничен|подтвердите, что вы не робот/i.test(html.slice(0, 5000)) && !meta(html, ['og:title']);

async function imageAsDataUrl(src, base) {
  const u = new URL(src, base);
  if (u.protocol !== 'https:' || /^(\d+\.){3}\d+$/.test(u.hostname) || u.hostname === 'localhost') return '';
  const r = await fetch(u, { headers: { 'User-Agent': UA } });
  if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return '';
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 2_500_000) return '';
  let bin = ''; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${r.headers.get('content-type').split(';')[0]};base64,${btoa(bin)}`;
}

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin'
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.headers.get('Origin') !== env.ALLOWED_ORIGIN) return json({ error: 'origin' }, 403);

    try { await verifyToken((req.headers.get('Authorization') || '').replace(/^Bearer /, ''), env.FIREBASE_PROJECT_ID); }
    catch { return json({ error: 'auth' }, 401); }

    const target = new URL(req.url).searchParams.get('url') || '';
    try {
      const { html, url } = await fetchPage(target);
      if (looksBlocked(html)) return json({ blocked: true }, 200);
      const title = meta(html, ['og:title', 'twitter:title']) || (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').trim();
      const img = meta(html, ['og:image', 'twitter:image']);
      const price = meta(html, ['product:price:amount', 'og:price:amount']);
      const cur = meta(html, ['product:price:currency', 'og:price:currency']);
      const image = img ? await imageAsDataUrl(img, url).catch(() => '') : '';
      return json({ title: decode(title).slice(0, 120), image, price: price ? `${price} ${cur === 'RUB' ? '₽' : cur}`.trim() : '' });
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  }
};
