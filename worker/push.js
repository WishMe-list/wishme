// Cloudflare Worker: push-уведомления WishMe на закрытое приложение (бесплатно, без тарифа Blaze).
//
// Как это устроено:
//  - клиент подписывается на Web Push и отправляет подписку сюда (/register); подписки лежат в KV;
//  - после важного действия (подарок, спасибо, обмен, «передумал») приложение зовёт /event. Worker НЕ верит присланным
//    адресатам: он читает документ из Firestore токеном самого вызывающего (правила базы действуют) и сам решает, кого и о чём уведомить;
//  - дни рождения друзей приложение присылает в /birthdays (только для уведомлений самого отправителя), напоминания по расписанию (cron);
//  - сообщение шифруется по RFC 8291 (aes128gcm), подпись VAPID (RFC 8292). Внешних библиотек нет.
// Данные в KV: u:{uid} = { name, subs:[подписки], bd:[{u,n,d}] }. Содержимого желаний и подарков Worker не хранит.
//
// Настройки (Settings → Variables and Secrets / Bindings), подробности в docs/PUSH.md:
//   FIREBASE_PROJECT_ID  id проекта Firebase
//   ALLOWED_ORIGIN       https://ВАШ-ЛОГИН.github.io  (без слэша в конце)
//   VAPID_PUBLIC         открытый ключ (base64url, из worker/gen-vapid.mjs)
//   VAPID_PRIVATE_JWK    закрытый ключ (JSON, секрет!)
//   TZ                   часовой пояс напоминаний, по умолчанию Europe/Moscow
//   PUSH (KV binding)    пространство имён KV
//   Cron Trigger         0 6 * * *   (09:00 по Москве)

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
const enc = new TextEncoder();
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

// ------------------------------------------------------------------ проверка входа (как в preview.js)
async function verifyToken(token, projectId) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(b64u(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (header.alg !== 'RS256') throw new Error('alg');
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('aud/iss');
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000) || !payload.sub) throw new Error('exp');
  const jwks = await (await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), enc.encode(`${h}.${p}`)))) throw new Error('signature');
  return payload;
}

// ------------------------------------------------------------------ Web Push: шифрование и отправка
async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}
// Тело сообщения по RFC 8291: salt(16) | rs(4) | idlen(1) | публичный ключ отправителя(65) | шифртекст.
export async function encryptPayload(sub, text, fixed = {}) {
  const uaPub = b64u(sub.keys.p256dh), auth = b64u(sub.keys.auth);
  const eph = fixed.keys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdf(auth, ecdh, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const cek = await hkdf(salt, prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, prk, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const data = cat(enc.encode(text), new Uint8Array([2]));            // 0x02 — разделитель последней записи
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data));
  return cat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPub.length]), asPub, ct);   // rs = 4096
}
async function vapidHeader(env, endpoint) {
  const head = toB64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toB64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.ALLOWED_ORIGIN })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${toB64u(sig)}, k=${env.VAPID_PUBLIC}`;
}
const okEndpoint = (e) => { try { const u = new URL(e); return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; } };

// Отправить сообщение всем устройствам человека. Мёртвые подписки (404/410) выбрасываем.
export async function notify(env, uid, msg) {
  const rec = await env.PUSH.get(`u:${uid}`, 'json');
  if (!rec?.subs?.length) { console.log('push: получатель не подписан'); return 0; }
  const body = await Promise.all(rec.subs.map(async (sub) => {
    try {
      const r = await fetch(sub.endpoint, {
        method: 'POST',
        headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal', Authorization: await vapidHeader(env, sub.endpoint) },
        body: await encryptPayload(sub, JSON.stringify(msg))
      });
      console.log('push', new URL(sub.endpoint).hostname, r.status, r.ok ? '' : (await r.text()).slice(0, 200));
      return { sub, gone: r.status === 404 || r.status === 410, ok: r.ok };
    } catch (e) { console.log('push error', String(e).slice(0, 200)); return { sub, gone: false, ok: false }; }
  }));
  if (body.some((x) => x.gone)) await env.PUSH.put(`u:${uid}`, JSON.stringify({ ...rec, subs: rec.subs.filter((s) => !body.find((x) => x.sub === s && x.gone)) }));
  return body.filter((x) => x.ok).length;
}

// ------------------------------------------------------------------ Firestore (токеном вызывающего: правила базы работают)
const FS = (env) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const plain = (f) => f == null ? null : 'stringValue' in f ? f.stringValue : 'integerValue' in f ? Number(f.integerValue) : 'doubleValue' in f ? f.doubleValue : 'booleanValue' in f ? f.booleanValue : null;
const fields = (d) => Object.fromEntries(Object.entries(d?.fields || {}).map(([k, v]) => [k, plain(v)]));
async function fsGet(env, token, path, mask = []) {
  const q = mask.map((m) => `mask.fieldPaths=${m}`).join('&');
  const r = await fetch(`${FS(env)}/${path}${q ? '?' + q : ''}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  return fields(await r.json());
}
async function fsList(env, token, path, mask) {
  const q = mask.map((m) => `mask.fieldPaths=${m}`).join('&');
  const r = await fetch(`${FS(env)}/${path}?pageSize=300&${q}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return [];
  return ((await r.json()).documents || []).map((d) => ({ id: d.name.split('/').pop(), ...fields(d) }));
}

// ------------------------------------------------------------------ события
const clean = (s, n = 60) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
const idOk = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);
async function nameOf(env, uid) { const r = await env.PUSH.get(`u:${uid}`, 'json'); return clean(r?.name, 40) || 'Друг'; }

// Возвращает { to: [uid], msg, tag } или null (событие не подтвердилось в базе).
export async function resolveEvent(env, token, me, ev) {
  const fsTok = (p, m) => fsGet(env, token, p, m);
  switch (ev.type) {
    case 'gift': {
      if (!idOk(ev.id)) return null;
      const g = await fsTok(`gifts/${ev.id}`, ['from', 'to', 'status', 'wishTitle', 'codeAt', 'readyAt', 'unreadyAt']);
      if (!g) return null;
      const url = './#/alerts', tag = `g:${ev.id}`;
      if (ev.stage === 'created' && g.from === me && g.status === 'sent')
        return { to: [g.to], tag: `${tag}:c`, msg: { title: '🎁 Тебе приготовили подарок!', body: `От ${await nameOf(env, me)}. Откройте WishMe, чтобы получить`, url } };
      if (ev.stage === 'ready' && g.to === me && g.status === 'ready')
        return { to: [g.from], tag: `${tag}:r:${g.readyAt || 0}`, msg: { title: '📦 Получатель готов принять подарок', body: `${await nameOf(env, me)} ждёт код получения`, url } };
      if (ev.stage === 'unready' && g.to === me && g.status === 'sent' && g.unreadyAt)
        return { to: [g.from], tag: `${tag}:u:${g.unreadyAt}`, msg: { title: '⏸ Получатель пока не может забрать', body: `${await nameOf(env, me)} отменил(а) готовность. Код пока не нужен`, url } };
      if (ev.stage === 'code' && g.from === me && g.status === 'ready' && g.codeAt)
        return { to: [g.to], tag: `${tag}:k:${g.codeAt}`, msg: { title: '📦 Подарок готов к получению', body: 'Код получения уже в приложении', url } };
      if (ev.stage === 'done' && g.to === me && g.status === 'done')
        return { to: [g.from], tag: `${tag}:d`, msg: { title: '🎉 Подарок получен!', body: `${await nameOf(env, me)} получил(а) «${clean(g.wishTitle, 80)}»`, url } };
      return null;
    }
    case 'thanks': {
      if (!idOk(ev.giver) || !idOk(ev.id)) return null;
      const t = await fsTok(`people/${ev.giver}/thanks/${ev.id}`, ['from', 'wishTitle']);
      if (!t || t.from !== me) return null;
      return { to: [ev.giver], tag: `t:${ev.id}`, msg: { title: '❤️ Вам сказали спасибо!', body: `${await nameOf(env, me)} благодарит за «${clean(t.wishTitle, 80)}»`, url: './#/alerts' } };
    }
    case 'link': {
      if (!idOk(ev.id)) return null;
      const l = await fsTok(`links/${ev.id}`, ['from', 'to', 'status', 'createdAt', 'via']);
      if (!l) return null;
      const myName = async () => {
        const m = idOk(l.via) ? await fsTok(`groups/${l.via}/members/${me}`, ['name']) : null;
        return clean(m?.name, 40) || nameOf(env, me);
      };
      if (ev.stage === 'request' && l.from === me && l.status === 'pending')
        return { to: [l.to], tag: `l:${ev.id}:q:${l.createdAt || 0}`, msg: { title: '🤝 Запрос на обмен', body: `${await myName()} хочет обменяться желаниями`, url: './#/alerts' } };
      if (ev.stage === 'accepted' && l.to === me && l.status === 'active')
        return { to: [l.from], tag: `l:${ev.id}:a:${l.createdAt || 0}`, msg: { title: '✅ Обмен принят', body: `${await myName()} принял(а) ваш запрос`, url: './#/alerts' } };
      return null;
    }
    case 'poolout': {
      if (!idOk(ev.owner) || !idOk(ev.wishId)) return null;
      const mine = await fsTok(`people/${ev.owner}/claims/${ev.wishId}__${me}`, ['status', 'amount', 'outAt']);
      if (!mine || mine.status !== 'out' || !(mine.amount > 0) || !mine.outAt) return null;
      const all = await fsList(env, token, `people/${ev.owner}/claims`, ['wishId', 'by', 'status', 'amount', 'createdAt']);
      const to = all.filter((c) => c.wishId === ev.wishId && c.status === 'pool' && c.by !== me && c.amount > 0 && (c.createdAt || 0) <= mine.outAt).map((c) => c.by);
      if (!to.length) return null;
      const w = await fsTok(`people/${ev.owner}/wishes/${ev.wishId}`, ['title']);
      return { to, tag: `po:${ev.owner}:${ev.wishId}:${me}:${mine.outAt}`, msg: { title: `🤝 ${await nameOf(env, me)} передумал(а) скидываться`, body: `«${clean(w?.title, 80) || 'подарок'}»: сумма сбора изменилась`, url: `./#/wish/${ev.owner}/${ev.wishId}` } };
    }
    default: return null;
  }
}

// ------------------------------------------------------------------ напоминания по расписанию
const mmdd = (d) => String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
export const localToday = (tz) => { const d = new Date(new Date().toLocaleString('en-US', { timeZone: tz })); d.setHours(12, 0, 0, 0); return d; };
export function bdStage(bd, today) {          // 7 / 1 / 0 или -1, если сегодня напоминать не нужно
  const at = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return mmdd(d); };
  return { [at(7)]: 7, [at(1)]: 1, [at(0)]: 0 }[bd] ?? -1;
}
async function daily(env) {
  const today = localToday(env.TZ || 'Europe/Moscow');
  const ny = today.getMonth() === 11 && today.getDate() === 15;
  let cursor;
  do {
    const page = await env.PUSH.list({ prefix: 'u:', cursor });
    for (const k of page.keys) {
      const rec = await env.PUSH.get(k.name, 'json'); const uid = k.name.slice(2);
      if (!rec?.subs?.length) continue;
      if (ny) await notify(env, uid, { title: '🎄 Скоро Новый год!', body: 'Самое время выбрать подарки — загляните в желания друзей', url: './#/feed', tag: `ny:${today.getFullYear()}` });
      for (const b of rec.bd || []) {
        const st = bdStage(b.d, today); if (st < 0) continue;
        const n = clean(b.n, 40);
        await notify(env, uid, {
          title: st === 0 ? `🎂 Сегодня день рождения у ${n}!` : st === 1 ? `🎂 Завтра день рождения у ${n}` : `🎂 Через неделю день рождения у ${n}`,
          body: 'Загляните в желания', url: `./#/person/${clean(b.u, 80)}`, tag: `bd:${b.u}:${today.getFullYear()}:${st}`
        });
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

// ------------------------------------------------------------------ вход
export default {
  async scheduled(_e, env, ctx) { ctx.waitUntil(daily(env)); },

  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST' || req.headers.get('Origin') !== env.ALLOWED_ORIGIN) return json({ error: 'origin' }, 403);
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    let me;
    try { me = (await verifyToken(token, env.FIREBASE_PROJECT_ID)).sub; } catch { return json({ error: 'auth' }, 401); }
    const raw = await req.text(); if (raw.length > 30000) return json({ error: 'size' }, 413);
    let b; try { b = JSON.parse(raw); } catch { return json({ error: 'json' }, 400); }
    const path = new URL(req.url).pathname;
    const rec = (await env.PUSH.get(`u:${me}`, 'json')) || { subs: [], bd: [] };

    if (path === '/register') {
      const s = b.subscription;
      if (!s || !okEndpoint(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return json({ error: 'subscription' }, 400);
      const subs = [{ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, ...rec.subs.filter((x) => x.endpoint !== s.endpoint)].slice(0, 5);
      await env.PUSH.put(`u:${me}`, JSON.stringify({ ...rec, name: clean(b.name, 40) || rec.name, subs }));
      return json({ ok: true });
    }
    if (path === '/unregister') {
      await env.PUSH.put(`u:${me}`, JSON.stringify({ ...rec, subs: rec.subs.filter((x) => x.endpoint !== b.endpoint) }));
      return json({ ok: true });
    }
    if (path === '/birthdays') {
      const bd = (Array.isArray(b.list) ? b.list : []).slice(0, 200).filter((x) => idOk(x.u) && /^\d\d-\d\d$/.test(x.d)).map((x) => ({ u: x.u, n: clean(x.n, 40), d: x.d }));
      await env.PUSH.put(`u:${me}`, JSON.stringify({ ...rec, bd }));
      return json({ ok: true });
    }
    if (path === '/event') {
      const r = await resolveEvent(env, token, me, b);
      if (!r) return json({ ok: false });
      // Одно и то же событие шлём один раз (повторные нажатия, сбои сети).
      if (await env.PUSH.get(`d:${r.tag}`)) return json({ ok: true, dup: true });
      let sent = 0; for (const u of r.to) sent += await notify(env, u, { ...r.msg, tag: r.tag });
      // Не доставили (получатель ещё не подписан, сбой сети) — не запоминаем, чтобы следующая попытка прошла.
      if (sent) await env.PUSH.put(`d:${r.tag}`, '1', { expirationTtl: 30 * 86400 });
      return json({ ok: true, sent });
    }
    return json({ error: 'not found' }, 404);
  }
};
