// Окружение для worker/push.js на Vercel: те же переменные, а вместо Cloudflare KV — Upstash Redis (REST).
export function redisKv(url, token) {
  const cmd = async (...args) => {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(args) });
    if (!r.ok) throw new Error('redis ' + r.status);
    return (await r.json()).result;
  };
  return {
    async get(key, type) {
      const v = await cmd('GET', key);
      return v == null ? null : type === 'json' ? JSON.parse(v) : v;
    },
    async put(key, value, opts = {}) {
      await cmd('SET', key, value, ...(opts.expirationTtl ? ['EX', opts.expirationTtl] : []));
    },
    async list({ prefix = '', cursor } = {}) {
      const [next, keys] = await cmd('SCAN', cursor || '0', 'MATCH', `${prefix}*`, 'COUNT', 200);
      return { keys: keys.map((name) => ({ name })), cursor: next, list_complete: next === '0' };
    }
  };
}

export function makeEnv(e = process.env) {
  return {
    FIREBASE_PROJECT_ID: e.FIREBASE_PROJECT_ID,
    ALLOWED_ORIGIN: e.ALLOWED_ORIGIN,
    VAPID_PUBLIC: e.VAPID_PUBLIC,
    VAPID_PRIVATE_JWK: e.VAPID_PRIVATE_JWK,
    TZ: e.REMINDER_TZ,
    // Интеграция Vercel называет переменные по-разному — принимаем оба варианта.
    PUSH: redisKv(e.KV_REST_API_URL || e.UPSTASH_REDIS_REST_URL, e.KV_REST_API_TOKEN || e.UPSTASH_REDIS_REST_TOKEN)
  };
}
