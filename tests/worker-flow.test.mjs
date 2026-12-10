// Проверка worker/push.js без Cloudflare: node tests/worker-flow.test.mjs
import { webcrypto, createECDH, generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
globalThis.crypto ??= webcrypto;
const W = new URL('../worker/push.js', import.meta.url).href;
const { notify, resolveEvent } = await import(W);

// ключи VAPID как их выдаёт gen-vapid.mjs
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
const kv = new Map();
const env = { FIREBASE_PROJECT_ID: 'p', ALLOWED_ORIGIN: 'https://x.github.io', VAPID_PUBLIC: pub, VAPID_PRIVATE_JWK: JSON.stringify(jwk),
  PUSH: { get: async (k, t) => { const v = kv.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { kv.set(k, v); } } };

const ua = createECDH('prime256v1'); ua.generateKeys();
const au = crypto.getRandomValues(new Uint8Array(16));
const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.from(au).toString('base64url') } });
kv.set('u:misha', JSON.stringify({ name: 'Миша', subs: [sub('a'), { ...sub('dead') }] }));
kv.set('u:masha', JSON.stringify({ name: 'Маша', subs: [sub('m1')] }));
kv.set('u:anna', JSON.stringify({ name: 'Анна', subs: [sub('an')] }));

// Firestore: gifts/g1 от Миши Маше, статус sent; claims для складчины
const num = (n) => ({ integerValue: String(n) }), str = (s) => ({ stringValue: s });
const docs = {
  'gifts/g1': { from: str('misha'), to: str('masha'), status: str('sent'), wishTitle: str('Книга') },
  'people/o/claims/w1__misha': { status: str('out'), amount: num(300), outAt: num(100) },
  'people/o/wishes/w1': { title: str('Мастер и Маргарита') }
};
const claims = [['w1__anna', { wishId: str('w1'), by: str('anna'), status: str('pool'), amount: num(400), createdAt: num(50) }],
  ['w1__late', { wishId: str('w1'), by: str('late'), status: str('pool'), amount: num(10), createdAt: num(500) }],
  ['w1__nosum', { wishId: str('w1'), by: str('nosum'), status: str('pool'), createdAt: num(50) }]];
const sent = []; let vapidOk = null;
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.startsWith('https://firestore.googleapis.com')) {
    const path = decodeURIComponent(url.split('/documents/')[1].split('?')[0]);
    if (path === 'people/o/claims') return new Response(JSON.stringify({ documents: claims.map(([id, fields]) => ({ name: `x/${id}`, fields })) }));
    return docs[path] ? new Response(JSON.stringify({ fields: docs[path] })) : new Response('{}', { status: 403 });
  }
  const auth = opts.headers.Authorization; const [, t] = /t=([^,]+)/.exec(auth); const [h, c, s] = t.split('.');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  vapidOk = verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  const aud = JSON.parse(Buffer.from(c, 'base64url')).aud;
  sent.push({ url, aud, enc: opts.headers['Content-Encoding'], k: /k=(.+)$/.exec(auth)[1] === pub, len: opts.body.length });
  return new Response(null, { status: url.endsWith('/dead') ? 410 : 201 });
};

let r = await resolveEvent(env, 'tok', 'misha', { type: 'gift', id: 'g1', stage: 'created' });
console.log('1 подарок: получатель', r.to, '| заголовок:', r.msg.title);
console.log('2 чужой вызывающий отклонён:', (await resolveEvent(env, 'tok', 'anna', { type: 'gift', id: 'g1', stage: 'created' })) === null);
console.log('3 неверная стадия отклонена:', (await resolveEvent(env, 'tok', 'misha', { type: 'gift', id: 'g1', stage: 'done' })) === null);
console.log('4 мусорный id отклонён:', (await resolveEvent(env, 'tok', 'misha', { type: 'gift', id: '../x', stage: 'created' })) === null);
const n = await notify(env, 'masha', { ...r.msg, tag: 't' });
console.log('5 отправлено устройств:', n, '| VAPID-подпись верна:', vapidOk, '| aud:', sent[0].aud, '| aes128gcm:', sent[0].enc, '| ключ k:', sent[0].k);
await notify(env, 'misha', { title: 'x' });
console.log('6 мёртвая подписка (410) убрана:', JSON.parse(kv.get('u:misha')).subs.length === 1);
r = await resolveEvent(env, 'tok', 'misha', { type: 'poolout', owner: 'o', wishId: 'w1' });
console.log('7 «передумал»: получатели', r?.to, '(ожидаем только anna: поздний и без суммы не уведомляются) | текст:', r?.msg.title);

// «Готов получить» → отмена → снова готов: даритель получает оба уведомления, повторное «готов» не считается повтором.
const ask = (me, stage) => resolveEvent(env, 'tok', me, { type: 'gift', id: 'g2', stage });
const g2 = (o) => { docs['gifts/g2'] = { from: str('misha'), to: str('masha'), wishTitle: str('Книга'), ...o }; };
g2({ status: str('ready'), readyAt: num(10) });
const first = await ask('masha', 'ready');
g2({ status: str('sent'), readyAt: num(10), unreadyAt: num(20) });
const cancel = await ask('masha', 'unready');
const alien = await ask('misha', 'unready');
g2({ status: str('ready'), readyAt: num(30), unreadyAt: num(20) });
const again = await ask('masha', 'ready');
const ok = cancel?.to[0] === 'misha' && alien === null && first.tag !== again.tag && (await ask('masha', 'unready')) === null;
console.log('8 отмена готовности: дарителю', cancel?.to, '| повторное «готов» с новой меткой:', first.tag !== again.tag);
if (!ok) { console.error('ОШИБКА: отмена готовности'); process.exit(1); }
