// Демо-хранилище: те же пути и операции, что у Firestore, но данные лежат в localStorage.
// Здесь грубо повторены главные правила видимости (чтобы в демо было видно, как всё
// будет работать), но НАСТОЯЩАЯ защита — это firestore.rules. Демо не для проверки безопасности.

const KEY = 'wishme-demo-v3';
const USER_KEY = 'yawish-demo-user';

export const DEMO_GROUP = 'demo_group_0000000000000';
export const DEMO_GROUP2 = 'demo_group_friends_0000';
export const DEMO_CODE = 'demo_invite_00000000000000';
export const DEMO_CODE2 = 'demo_invite_friends_00000';

export const DEMO_USERS = [
  { uid: 'u_papa', name: 'Папа', email: 'papa@demo.test', note: 'администратор «Нашей семьи»' },
  { uid: 'u_masha', name: 'Маша', email: 'masha@demo.test', note: 'в двух группах: «Наша семья» и «Друзья»' },
  { uid: 'u_misha', name: 'Миша', email: 'misha@demo.test', note: 'уже купил Маше кружку' },
  { uid: 'u_igor', name: 'Игорь', email: 'igor@demo.test', note: 'не в ладах с Машей: обмена нет' },
  { uid: 'u_anna', name: 'Анна', email: 'anna@demo.test', note: 'обменялась с Машей' },
  { uid: 'u_kirill', name: 'Кирилл', email: 'kirill@demo.test', note: 'администратор «Друзей», обменялся с Машей' },
  { uid: 'u_liza', name: 'Лиза', email: 'liza@demo.test', note: 'только в «Друзьях», с Машей ещё не обменялась' },
  { uid: 'u_lena', name: 'Лена (новичок)', email: 'lena@demo.test', note: 'ещё нигде не состоит: попробуйте вступить по коду' }
];

const emojiImg = (emoji, bg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="${bg}"/>` +
  `<text x="100" y="125" font-size="96" text-anchor="middle">${emoji}</text></svg>`);

function seed() {
  const d = {};
  const t = Date.now();
  const g1 = `groups/${DEMO_GROUP}`, g2 = `groups/${DEMO_GROUP2}`;
  d[g1] = { name: 'Наша семья', adminUids: ['u_papa'], createdAt: t };
  d[g2] = { name: 'Друзья', adminUids: ['u_kirill'], createdAt: t };
  d[`invites/${DEMO_CODE}`] = { groupId: DEMO_GROUP, createdBy: 'u_papa', createdAt: t };
  d[`invites/${DEMO_CODE2}`] = { groupId: DEMO_GROUP2, createdBy: 'u_kirill', createdAt: t };
  d[`${g1}/admin/invite`] = { code: DEMO_CODE };
  d[`${g2}/admin/invite`] = { code: DEMO_CODE2 };
  const people = [
    ['u_papa', 'Папа', '🧔', '#3b82f6', [DEMO_GROUP]], ['u_masha', 'Маша', '👩', '#ec4899', [DEMO_GROUP, DEMO_GROUP2]],
    ['u_misha', 'Миша', '🧑', '#10b981', [DEMO_GROUP]], ['u_igor', 'Игорь', '🦊', '#f59e0b', [DEMO_GROUP]],
    ['u_anna', 'Анна', '🌸', '#8b5cf6', [DEMO_GROUP]], ['u_kirill', 'Кирилл', '🎸', '#0ea5e9', [DEMO_GROUP2]],
    ['u_liza', 'Лиза', '🐱', '#ef4444', [DEMO_GROUP2]]
  ];
  for (const [uid, name, avatar, color, gids] of people) {
    for (const gid of gids) {
      const admin = d[`groups/${gid}`].adminUids.includes(uid);
      d[`groups/${gid}/members/${uid}`] = { name, avatar, color, photo: '', role: admin ? 'admin' : 'member', joinedAt: t };
    }
    d[`users/${uid}`] = { groupIds: gids };
  }
  // Дни рождения считаем от сегодняшней даты, чтобы в демо всегда были ближайшие напоминания.
  const bd = (off) => { const t = new Date(Date.now() + off * 864e5); return String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); };
  d['people/u_masha/info/main'] = { birthday: bd(5) };
  d['people/u_misha/info/main'] = { birthday: bd(1) };
  d['people/u_anna/info/main'] = { birthday: bd(0) };   // у Анны день рождения сегодня: праздничный профиль
  d['people/u_masha/addresses/main'] = { ozon: 'Ozon, Москва, ул. Ленина 1', wb: 'WB, Москва, пр. Мира 10' };
  const w = (owner, id, title, note, emoji, bg, shop = 'ozon', price = '', ago = 0) => {
    d[`people/${owner}/wishes/${id}`] = {
      title, note, image: emojiImg(emoji, bg), price, shop, url: shop ? `https://www.${shop === 'wb' ? 'wildberries.ru' : 'ozon.ru'}/product/demo-${id}` : '',
      status: 'active', createdAt: t - ago, updatedAt: t - ago
    };
  };
  w('u_masha', 'w_socks', 'Тёплые носки', 'Шерстяные, только не розовые 🙂', '🧦', '#fde68a', 'ozon', '600 ₽', 1000);
  w('u_masha', 'w_book', 'Мастер и Маргарита', 'Подарочное издание с иллюстрациями', '📖', '#bfdbfe', 'wb', '1 200 ₽', 2000);
  w('u_masha', 'w_mug', 'Керамическая кружка', 'Большая, на 400 мл, белая', '☕', '#fecaca', 'ozon', '900 ₽', 3000);
  w('u_misha', 'w_head', 'Беспроводные наушники', 'С шумоподавлением', '🎧', '#c7d2fe', 'ozon', '7 000 ₽', 4000);
  w('u_misha', 'w_bbq', 'Набор для барбекю', '', '🍖', '#fed7aa', 'wb', '2 500 ₽', 5000);
  w('u_igor', 'w_bag', 'Рюкзак для ноутбука', 'Серый или чёрный, 15,6"', '🎒', '#d9f99d', 'wb', '3 500 ₽', 6000);
  w('u_igor', 'w_game', 'Настольная игра', 'Что-нибудь на компанию', '🎲', '#fbcfe8', 'ozon', '', 7000);
  w('u_anna', 'w_plaid', 'Плед', 'Мягкий, бежевый', '🛋️', '#fef3c7', 'wb', '2 000 ₽', 8000);
  w('u_anna', 'w_paint', 'Набор красок', 'Акварель, 24 цвета', '🎨', '#e9d5ff', 'ozon', '1 800 ₽', 9000);
  w('u_papa', 'w_rod', 'Удочка', 'Телескопическая', '🎣', '#a7f3d0', 'ozon', '', 10000);
  w('u_kirill', 'w_strings', 'Струны для гитары', 'Нейлоновые, нормальное натяжение', '🎸', '#bae6fd', 'ozon', '800 ₽', 11000);
  w('u_liza', 'w_candle', 'Ароматическая свеча', 'Ваниль или кедр', '🕯️', '#fecdd3', 'wb', '700 ₽', 12000);

  const link = (from, to, status, via = DEMO_GROUP) => { d[`links/${from}_${to}`] = { from, to, via, status, createdAt: t }; };
  link('u_misha', 'u_masha', 'active');
  link('u_anna', 'u_masha', 'active');
  link('u_papa', 'u_masha', 'active');
  link('u_papa', 'u_misha', 'active');
  link('u_papa', 'u_anna', 'active');
  link('u_igor', 'u_misha', 'active');
  link('u_igor', 'u_anna', 'active');
  link('u_igor', 'u_masha', 'pending'); // Игорь просит обмен, Маша ещё не ответила
  link('u_kirill', 'u_masha', 'active', DEMO_GROUP2);

  const claim = (owner, wish, by, status) => { d[`people/${owner}/claims/${wish}__${by}`] = { wishId: wish, by, kind: 'claim', status, createdAt: t }; };
  const lock = (owner, wish, by, status) => { d[`people/${owner}/claims/${wish}__lock`] = { wishId: wish, by, kind: 'lock', status, createdAt: t }; };
  claim('u_masha', 'w_socks', 'u_anna', 'looking');
  lock('u_masha', 'w_mug', 'u_misha', 'bought');
  claim('u_anna', 'w_plaid', 'u_misha', 'looking');
  // Складчина на «Мастера и Маргариту»: двое уже вложились (1 200 ₽ всего).
  claim('u_masha', 'w_book', 'u_anna', 'pool'); d['people/u_masha/claims/w_book__u_anna'].amount = 400;
  claim('u_masha', 'w_book', 'u_misha', 'pool'); d['people/u_masha/claims/w_book__u_misha'].amount = 300;
  // «Свой подарок»: Анна готовит для Маши что-то своё (Маша этого не видит, остальные друзья видят только факт).
  d['people/u_masha/claims/own__u_anna__demo1'] = { wishId: '', by: 'u_anna', kind: 'own', status: 'plan', title: 'Шарф, который свяжу сама', note: 'Пряжа бордовая, успеть до выходных', createdAt: t, updatedAt: t };
  return d;
}
function load() {
  try { const s = localStorage.getItem(KEY); if (s) return JSON.parse(s); } catch { /* пересоздадим */ }
  const d = seed(); localStorage.setItem(KEY, JSON.stringify(d)); return d;
}

export function resetDemo() {
  localStorage.removeItem(KEY);
}

export function createDemoStore() {
  let db = load();
  const subs = new Set();
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { alert('Демо: закончилось место в браузере. Сбросьте демо.'); } };
  const notify = () => subs.forEach((fn) => fn());
  const uid = () => localStorage.getItem(USER_KEY);

  // ---- мини-правила чтения (повторяют смысл firestore.rules) ----
  const seg = (p) => p.split('/');
  const isMemberOf = (gid, u) => !!db[`groups/${gid}/members/${u}`];
  const activeLink = (a, b) => db[`links/${a}_${b}`]?.status === 'active' || db[`links/${b}_${a}`]?.status === 'active';
  const canSee = (owner, me) => me === owner || activeLink(me, owner);
  const isAdmin = (gid, me) => !!db[`groups/${gid}`]?.adminUids?.includes(me);

  function readable(path, data) {
    const me = uid(); const s = seg(path);
    if (!me) return false;
    if (s[0] === 'invites') return true;
    if (s[0] === 'users') return s[1] === me;
    if (s[0] === 'people') {
      const owner = s[1];
      if (s[2] === 'claims') return me !== owner && canSee(owner, me);
      return canSee(owner, me);
    }
    if (s[0] === 'ginvites') return data.to === me || data.by === me;
    if (s[0] === 'links' || s[0] === 'gifts') return data.from === me || data.to === me || (s[0] === 'gifts' && (data.co || []).includes(me));
    if (s[0] !== 'groups') return false;
    const gid = s[1];
    if (s.length === 2) return isMemberOf(gid, me);
    const kind = s[2];
    if (kind === 'members') return me === s[3] || isMemberOf(gid, me);
    if (kind === 'requests') return me === s[3] || isAdmin(gid, me);
    if (kind === 'admin') return isAdmin(gid, me);
    if (kind === 'activity') return isAdmin(gid, me) || me === s[3];
    return false;
  }
  const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
  const children = (path) => {
    const n = seg(path).length + 1;
    return Object.keys(db).filter((k) => k.startsWith(path + '/') && seg(k).length === n);
  };

  return {
    mode: 'demo',
    async get(path) { const v = db[path]; return v && readable(path, v) ? clone(v) : null; },
    // Как exists() в правилах базы: видит документ, даже если читать его нельзя (нужно для запрета удаления желания).
    async exists(path) { return !!db[path]; },
    async set(path, data) { db[path] = clone(data); persist(); notify(); },
    async update(path, patch) { if (!db[path]) throw new Error('no-document'); db[path] = { ...db[path], ...clone(patch) }; persist(); notify(); },
    async remove(path) { delete db[path]; persist(); notify(); },
    async list(path) {
      return children(path).filter((k) => readable(k, db[k])).map((k) => ({ id: seg(k).pop(), ...clone(db[k]) }));
    },
    async create(path, data) {
      if (db[path]) { const e = new Error('already-exists'); e.code = 'already-exists'; throw e; }
      db[path] = clone(data); persist(); notify();
    },
    watchDoc(path, cb) {
      let last;
      const run = () => {
        const v = db[path] && readable(path, db[path]) ? clone(db[path]) : null;
        const s = JSON.stringify(v);
        if (s !== last) { last = s; cb(v); }
      };
      subs.add(run); run(); return () => subs.delete(run);
    },
    watchCol(path, filters, cb) {
      let last;
      const run = () => {
        const list = children(path).map((k) => ({ id: seg(k).pop(), ...clone(db[k]), __p: k }))
          .filter((x) => readable(x.__p, x))
          .filter((x) => (filters || []).every(([f, op, v]) => (op === 'array-contains' ? (x[f] || []).includes(v) : x[f] === v)))
          .map(({ __p, ...rest }) => rest);
        const s = JSON.stringify(list);
        if (s !== last) { last = s; cb(list); }
      };
      subs.add(run); run(); return () => subs.delete(run);
    },
    // Для демо-вкладок: перезапуск подписчиков при смене пользователя
    refresh() { subs.forEach((fn) => fn()); },
    _resetListeners() { subs.clear(); }
  };
}

// ---- демо-«авторизация»: просто выбор пользователя ----
export function createDemoAuth(onChangeCb) {
  const mk = (u) => u && ({ uid: u.uid, email: u.email, displayName: u.name });
  const current = () => mk(DEMO_USERS.find((x) => x.uid === localStorage.getItem(USER_KEY)));
  return {
    current,
    onChange(cb) { onChangeCb.add(cb); queueMicrotask(() => cb(current())); return () => onChangeCb.delete(cb); },
    signInAs(uid) { localStorage.setItem(USER_KEY, uid); onChangeCb.forEach((cb) => cb(current())); },
    async signOut() { localStorage.removeItem(USER_KEY); onChangeCb.forEach((cb) => cb(null)); }
  };
}

