// Переходник Vercel: маршруты, отказы и хранилище поверх Redis REST (Redis подменён).
import assert from 'node:assert/strict';

const db = new Map();
globalThis.fetch = async (url, opts) => {
  assert.equal(url, 'https://redis.test');
  const [c, ...a] = JSON.parse(opts.body);
  let result = 'OK';
  if (c === 'GET') result = db.get(a[0]) ?? null;
  if (c === 'SET') db.set(a[0], a[1]);
  if (c === 'SCAN') result = ['0', [...db.keys()].filter((k) => k.startsWith(a[2].slice(0, -1)))];
  return new Response(JSON.stringify({ result }));
};
Object.assign(process.env, { ALLOWED_ORIGIN: 'https://site.test', FIREBASE_PROJECT_ID: 'p', KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 't', CRON_SECRET: 's' });

const api = await import('../push-server/api/[action].js');
const cron = await import('../push-server/api/cron.js');
const { makeEnv } = await import('../push-server/lib/env.js');
const req = (method, headers) => new Request('https://push.test/api/event', { method, headers, body: method === 'POST' ? '{}' : undefined });

assert.equal((await api.OPTIONS(req('OPTIONS', {}))).status, 204);
assert.equal((await api.POST(req('POST', { Origin: 'https://evil.test' }))).status, 403);
assert.equal((await api.POST(req('POST', { Origin: 'https://site.test' }))).status, 401);
assert.equal((await cron.GET(new Request('https://push.test/api/cron'))).status, 403);
assert.equal((await cron.GET(new Request('https://push.test/api/cron', { headers: { Authorization: 'Bearer s' } }))).status, 200);

const kv = makeEnv().PUSH;
await kv.put('u:a', JSON.stringify({ subs: [] }));
await kv.put('d:x', '1', { expirationTtl: 60 });
assert.deepEqual(await kv.get('u:a', 'json'), { subs: [] });
assert.equal(await kv.get('nope'), null);
assert.deepEqual((await kv.list({ prefix: 'u:' })).keys, [{ name: 'u:a' }]);
console.log('push-server: маршруты 204/403/401, cron 403/200, хранилище — ok');
