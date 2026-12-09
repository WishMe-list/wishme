// Проверка worker/push.js без Cloudflare: node tests/worker-crypto.test.mjs
import { webcrypto, createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
globalThis.crypto ??= webcrypto;
const W = new URL('../worker/push.js', import.meta.url).href;
const { encryptPayload, bdStage } = await import(W);
const b64u = (s) => Buffer.from(s, 'base64url');

// --- тестовый вектор RFC 8291, приложение A
const asPriv = b64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
const uaPub = b64u('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
const auth = 'BTBZMqHH6r4Tts7J_aSIgg';
const salt = b64u('DGv6ra1nlYgDCS1FRnbzlw');
const expected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
// публичный ключ отправителя получаем из закрытого
const e = createECDH('prime256v1'); e.setPrivateKey(asPriv); const asPub = e.getPublicKey();
const jwk = { kty: 'EC', crv: 'P-256', d: asPriv.toString('base64url'), x: asPub.subarray(1, 33).toString('base64url'), y: asPub.subarray(33).toString('base64url') };
const pubJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
const keys = { privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
  publicKey: await crypto.subtle.importKey('jwk', pubJwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []) };
const body = await encryptPayload({ keys: { p256dh: uaPub.toString('base64url'), auth } }, 'When I grow up, I want to be a watermelon', { keys, salt });
console.log('RFC 8291 вектор совпал:', Buffer.from(body).toString('base64url') === expected);

// --- круговой тест: расшифровываем независимо (node:crypto) случайное сообщение
const ua = createECDH('prime256v1'); ua.generateKeys(); const uaP = ua.getPublicKey();
const au = crypto.getRandomValues(new Uint8Array(16));
const text = JSON.stringify({ title: '🎁 Тебе приготовили подарок!', body: 'От Миши' });
const out = Buffer.from(await encryptPayload({ keys: { p256dh: uaP.toString('base64url'), auth: Buffer.from(au).toString('base64url') } }, text));
const s = out.subarray(0, 16), idlen = out[20], sp = out.subarray(21, 21 + idlen), ct = out.subarray(21 + idlen);
const shared = ua.computeSecret(sp);
const prk = Buffer.from(hkdfSync('sha256', shared, au, Buffer.concat([Buffer.from('WebPush: info\0'), uaP, sp]), 32));
const cek = Buffer.from(hkdfSync('sha256', prk, s, 'Content-Encoding: aes128gcm\0', 16));
const nonce = Buffer.from(hkdfSync('sha256', prk, s, 'Content-Encoding: nonce\0', 12));
const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
console.log('круговой тест:', plain.subarray(0, plain.length - 1).toString() === text, 'rs/idlen:', out.readUInt32BE(16), idlen);

// --- расписание
const t = new Date(2026, 11, 9, 12);
console.log('напоминания (ожидаем 7,1,0,-1):', bdStage('12-16', t), bdStage('12-10', t), bdStage('12-09', t), bdStage('12-12', t));
const j = new Date(2026, 11, 30, 12);
console.log('через границу года (7):', bdStage('01-06', j));
