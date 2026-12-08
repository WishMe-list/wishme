// Сборка для GitHub Pages: node build.mjs
// Копирует в папку dist только то, что нужно сайту (без тестов, воркера, документации).
import { cpSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const item of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'icons']) {
  cpSync(join(root, item), join(dist, item), { recursive: true });
}
writeFileSync(join(dist, '.nojekyll'), '');

const cfg = readFileSync(join(root, 'js', 'config.js'), 'utf8');
const hasFirebase = /firebase:\s*\{/.test(cfg.replace(/\/\*[\s\S]*?\*\//g, ''));
console.log('Сборка готова: dist/');
if (!hasFirebase) {
  console.log('⚠ В js/config.js не заполнен firebase: сайт откроется в ДЕМО-режиме (данные только в браузере посетителя).');
  console.log('  Вставьте настройки Firebase (docs/SETUP.md, шаг 1) и запустите сборку снова.');
}
for (const f of ['index.html', 'js/app.js', 'css/styles.css', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.webp']) {
  if (!existsSync(join(dist, f))) { console.error('Нет файла в сборке: ' + f); process.exit(1); }
}
