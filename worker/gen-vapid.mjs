// Генерирует пару ключей VAPID для push. Запуск: node worker/gen-vapid.mjs
// VAPID_PUBLIC → в Worker и в js/config.js (push.vapidKey); VAPID_PRIVATE_JWK → только в Worker, как секрет. Никому не показывайте.
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
console.log('VAPID_PUBLIC =', pub);
console.log('VAPID_PRIVATE_JWK =', JSON.stringify(jwk));
