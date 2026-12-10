// Раздел «Как это работает»: короткое описание приложения и четыре шага с картинками.
// Картинки — мини-макеты на CSS: не устаревают вместе со скриншотами и сами следуют теме.

export const GUIDE_SEEN = 'wishme-guide-seen';
export const ABOUT = 'WishMe — список желаний для семьи и друзей. Вы пишете, что хотите получить, близкие выбирают и дарят, а сюрприз остаётся сюрпризом.';

const art = (inner) => `<div class="gart" aria-hidden="true">${inner}</div>`;
const arrow = '<span class="garrow">→</span>';
const tile = (icon, label) => `<span class="gtile"><b>${icon}</b>${label}</span>`;
const face = (icon, name) => `<span class="gface"><b>${icon}</b>${name}</span>`;

const STEPS = [
  {
    title: 'Соберите близких',
    pic: art(face('🧑', 'Вы') + '<span class="garrow">⇄</span>' + face('👩', 'Маша') + face('👨', 'Папа')),
    text: 'Вступите в семейную группу по приглашению или создайте свою. Во вкладке «Люди» нажмите «Обменяться желаниями» — после согласия вы видите списки друг друга.'
  },
  {
    title: 'Добавьте желания',
    pic: art('<span class="gwish"><span class="gphoto">🎧</span><b>Наушники</b><i>7 000 ₽</i></span><span class="gplus">＋</span>'),
    text: 'Вставьте ссылку из Ozon или Wildberries или напишите сами и приложите фото. Описание, размер и цвет — по желанию.'
  },
  {
    title: 'Выберите, что подарить',
    pic: art(tile('👀', 'Присмат&shy;риваюсь') + tile('🤝', 'Скиды&shy;ваемся') + tile('✋', 'Буду дарить') + tile('🎁', 'Своё')),
    text: 'Отметьте желание из списка друга: хозяин этих отметок не видит. Или «Подарить своё» на странице человека — торт, шарф, билеты.'
  },
  {
    title: 'Вручите',
    pic: art(tile('📦', 'Пункт выдачи') + arrow + tile('🔑', 'Код') + arrow + tile('❤️', 'Спасибо')),
    text: 'Ozon и Wildberries: получатель жмёт «Готов получить», вы прикладываете код. Лично или с другого сайта: получатель просто подтверждает. А потом говорит «спасибо».'
  }
];

export function guideBody({ done }) {
  return `<div class="card pad gintro">${art('<span class="gbig">🎁</span>')}<p>${ABOUT}</p>
      <p class="muted small">Кто и что собирается вам подарить, вы не видите.</p></div>
    <ol class="gsteps">${STEPS.map((s, i) => `<li class="card pad">${s.pic}<h3><span class="gnum">${i + 1}</span>${s.title}</h3><p>${s.text}</p></li>`).join('')}</ol>
    <div class="hint"><b>🔔 Включите уведомления</b><br>Профиль → Уведомления. На iPhone сначала добавьте WishMe на экран «Домой»: «Поделиться» → «На экран Домой».</div>
    ${done}`;
}
