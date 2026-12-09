// Редактор фото: двигаем пальцем/мышью, приближаем щипком, колёсиком или ползунком.
// Возвращает canvas с готовым кадром (или null, если нажали «Отмена»).
// Без сторонних библиотек.
import { trapFocus } from './util.js';

export function cropImage(src, { aspect = 1, round = false, outW = 800, start = 'fit', title = 'Фото' } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => open(img, resolve);
    img.onerror = () => resolve(null);
    img.src = src;
  });

  function open(img, resolve) {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal card pad crop" role="dialog" aria-modal="true" aria-labelledby="crop_t"><b class="crop-title" id="crop_t"></b>
      <div class="crop-view${round ? ' round' : ''}" tabindex="0" role="group" aria-label="Область фото. Стрелки двигают фото, плюс и минус меняют масштаб"><img alt="" draggable="false"></div>
      <div class="crop-zoom-row"><span aria-hidden="true">−</span><input type="range" min="0" max="1000" step="1" class="crop-zoom" aria-label="Масштаб"><span aria-hidden="true">+</span></div>
      <p class="muted small" style="margin:4px 0 0">Двигайте фото пальцем, приближайте щипком двумя пальцами или ползунком.</p>
      <div class="btns"><button type="button" class="btn sm alt" data-c="fit">Целиком</button><button type="button" class="btn sm alt" data-c="fill">Заполнить рамку</button></div>
      <div class="btns"><button type="button" class="btn" data-c="ok">Готово</button><button type="button" class="btn alt" data-c="cancel">Отмена</button></div></div>`;
    bg.querySelector('.crop-title').textContent = title;
    document.body.appendChild(bg);

    const view = bg.querySelector('.crop-view');
    const im = view.querySelector('img');
    const zoom = bg.querySelector('.crop-zoom');
    const vw = Math.min(320, window.innerWidth - 72);
    const vh = Math.round(vw / aspect);
    view.style.width = vw + 'px';
    view.style.height = vh + 'px';
    im.src = img.src;

    const iw = img.naturalWidth, ih = img.naturalHeight;
    const fit = Math.min(vw / iw, vh / ih), fill = Math.max(vw / iw, vh / ih);
    const minS = fit, maxS = Math.max(fill * 4, fit * 2);
    let s = start === 'fill' ? fill : fit, x = 0, y = 0;

    const clamp = () => {
      const lx = Math.abs(iw * s - vw) / 2, ly = Math.abs(ih * s - vh) / 2;
      x = Math.max(-lx, Math.min(lx, x));
      y = Math.max(-ly, Math.min(ly, y));
    };
    const toSlider = (v) => Math.round(1000 * Math.log(v / minS) / Math.log(maxS / minS));
    const fromSlider = (n) => minS * Math.pow(maxS / minS, n / 1000);
    const apply = () => {
      clamp();
      im.style.width = iw * s + 'px';
      im.style.height = ih * s + 'px';
      im.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
      zoom.value = String(toSlider(s));
    };
    const setScale = (ns) => {
      ns = Math.max(minS, Math.min(maxS, ns));
      x *= ns / s; y *= ns / s; s = ns; apply();
    };
    apply();

    // Перетаскивание и щипок
    const pts = new Map();
    let pinch = 0;
    const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    view.addEventListener('pointerdown', (e) => {
      view.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) pinch = dist();
    });
    view.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId); if (!p) return;
      if (pts.size === 1) { x += e.clientX - p.x; y += e.clientY - p.y; }
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2) { const d = dist(); if (pinch) setScale(s * d / pinch); pinch = d; }
      apply();
    });
    const up = (e) => { pts.delete(e.pointerId); pinch = pts.size === 2 ? dist() : 0; };
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
    view.addEventListener('wheel', (e) => { e.preventDefault(); setScale(s * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    zoom.addEventListener('input', () => setScale(fromSlider(Number(zoom.value))));

    // Клавиатура: стрелки двигают фото, «+» и «−» меняют масштаб (без мыши и пальца редактор иначе недоступен).
    view.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 30 : 10;
      if (e.key === 'ArrowLeft') x -= step; else if (e.key === 'ArrowRight') x += step;
      else if (e.key === 'ArrowUp') y -= step; else if (e.key === 'ArrowDown') y += step;
      else if (e.key === '+' || e.key === '=') { setScale(s * 1.1); e.preventDefault(); return; }
      else if (e.key === '-' || e.key === '_') { setScale(s / 1.1); e.preventDefault(); return; }
      else return;
      e.preventDefault(); apply();
    });
    const release = trapFocus(bg, () => close(null));
    const close = (v) => { release(); bg.remove(); resolve(v); };
    bg.querySelector('[data-c="ok"]').focus();
    bg.addEventListener('click', (e) => {
      const c = e.target.closest('[data-c]')?.dataset.c;
      if (c === 'fit') { s = fit; x = y = 0; apply(); }
      else if (c === 'fill') { s = fill; x = y = 0; apply(); }
      else if (c === 'cancel') close(null);
      else if (c === 'ok') {
        const outH = Math.round(outW / aspect), k = outW / vw;
        const cv = document.createElement('canvas');
        cv.width = outW; cv.height = outH;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (vw / 2 + x - iw * s / 2) * k, (vh / 2 + y - ih * s / 2) * k, iw * s * k, ih * s * k);
        close(cv);
      }
    });
  }
}

// Сохраняем кадр в JPEG, снижая качество, пока строка не влезет в лимит базы.
export function toJpeg(canvas, maxLen, quality = 0.85) {
  let q = quality, out = canvas.toDataURL('image/jpeg', q);
  while (out.length > maxLen && q > 0.3) { q -= 0.1; out = canvas.toDataURL('image/jpeg', q); }
  return out;
}
