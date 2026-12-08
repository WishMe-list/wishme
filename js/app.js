import { CONFIG } from './config.js';
import { cropImage, toJpeg } from './cropper.js';
import { createApi } from './api.js';
import { esc, safeUrl, extractUrl, shopOf, SHOP_NAMES, resizeImage, ago, copyText, plural, COLORS, EMOJIS } from './util.js';

const $app = document.getElementById('app');
const NAME = CONFIG.appName;

// ---------------------------------------------------------------- состояние
// Группы нужны для поиска людей. Желания принадлежат человеку и открываются личным обменом.
// gs[gid] = { status: loading|member|pending|denied, group, me, members, requests, invite, activity, unsubs }
const S = {
  state: 'loading',      // loading | auth | verify | nogroup | pending | app
  user: null, groupIds: [], gs: {}, dir: {}, me: null, filter: 'all',
  linksFrom: [], linksTo: [], wishes: {}, claims: {}, addr: {}, myAddr: null,
  giftsTo: [], giftsFrom: [],
  authMode: 'signin', form: null, error: ''
};
let api, auth, store, demoMod = null;
let unsubs = [];
const peopleSubs = new Map();
let lastKey = '';
let queued = false;

const uid = () => S.user?.uid;
const memberGids = () => S.groupIds.filter((g) => S.gs[g]?.status === 'member');
const adminGids = () => memberGids().filter((g) => S.gs[g].group?.adminUids?.includes(uid()));
const isAdmin = () => adminGids().length > 0;
const gnameOf = (gid) => S.gs[gid]?.group?.name || 'Группа';
const allRequests = () => adminGids().flatMap((gid) => (S.gs[gid].requests || []).map((q) => ({ ...q, gid })));
const $ = (id) => document.getElementById(id);
const val = (id) => ($(id)?.value ?? '').trim();

function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}
const errText = (e) => ({
  'auth/invalid-credential': 'Неверная почта или пароль', 'auth/wrong-password': 'Неверная почта или пароль',
  'auth/user-not-found': 'Неверная почта или пароль', 'auth/email-already-in-use': 'Эта почта уже зарегистрирована — попробуйте войти',
  'auth/weak-password': 'Пароль слишком простой (минимум 8 символов)', 'auth/invalid-email': 'Проверьте адрес почты',
  'auth/too-many-requests': 'Слишком много попыток. Подождите немного', 'auth/popup-closed-by-user': 'Окно входа закрыто',
  'auth/network-request-failed': 'Нет связи с интернетом', 'bad-code': 'Код приглашения не найден — проверьте, что скопировали его целиком',
  'permission-denied': 'Нет доступа к этому действию', 'already-exists': 'Уже занято кем-то другим'
}[e?.code] || e?.message || 'Что-то пошло не так') + (e?.code === 'permission-denied' && e?.where ? ' (' + e.where + ')' : '');

// ---------------------------------------------------------------- загрузка
async function boot() {
  const demo = !CONFIG.firebase || new URLSearchParams(location.search).has('demo');
  try {
    if (demo) {
      demoMod = await import('./store-demo.js');
      store = demoMod.createDemoStore();
      auth = demoMod.createDemoAuth(new Set());
    } else {
      const m = await import('./store-firebase.js');
      ({ store, auth } = await m.createFirebaseBackend(CONFIG.firebase, { emulator: CONFIG.emulator }));
    }
  } catch (e) {
    $app.innerHTML = `<div class="center"><h2>Не удалось запустить</h2><p class="muted">${esc(e.message)}</p></div>`; return;
  }
  api = createApi(store, auth, CONFIG);
  captureShare();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
  auth.onChange(onUser);
}

// Android: «Поделиться» из магазина попадает сюда параметрами адреса.
function captureShare() {
  const q = new URLSearchParams(location.search);
  const text = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  const url = extractUrl(text);
  if (url || q.get('title')) {
    let title = (q.get('title') || q.get('text') || '').replace(url, '').replace(/\s+/g, ' ').trim();
    if (title.length > 120) title = title.slice(0, 120);
    const keep = new URLSearchParams(location.search).has('demo') ? '?demo' : '';
    history.replaceState(null, '', location.pathname + keep);
    location.hash = '#/add?' + new URLSearchParams({ url, title }).toString();
  }
  const m = location.hash.match(/^#\/join\/([\w-]+)/);
  if (m) { sessionStorage.setItem('joinCode', m[1]); history.replaceState(null, '', location.pathname + location.search); }
}

function teardown() {
  unsubs.forEach((f) => { try { f(); } catch { /* ok */ } }); unsubs = [];
  peopleSubs.forEach((arr) => arr.forEach((f) => { try { f(); } catch { /* ok */ } })); peopleSubs.clear();
  Object.values(S.gs).forEach((g) => g.unsubs.forEach((f) => { try { f(); } catch { /* ok */ } }));
  Object.assign(S, { loaded: new Set(), groupIds: [], gs: {}, dir: {}, me: null, filter: 'all', linksFrom: [], linksTo: [], wishes: {}, claims: {}, addr: {},
    myAddr: null, giftsTo: [], giftsFrom: [], form: null, error: '' });
}

async function onUser(user) {
  teardown(); S.user = user; lastKey = '';
  if (!user) { S.state = 'auth'; return render(); }
  if (!user.emailVerified) { S.state = 'verify'; return render(); }
  S.state = 'loading'; render();
  try {
    S.groupIds = await api.groupIdsOf(user.uid);
    startCommon();
    S.groupIds.forEach(watchGroupState);
    recompute();
  } catch (e) { S.state = 'nogroup'; S.error = errText(e); render(); }
}

// Подписки, не зависящие от групп: обмен желаниями, мои желания, адрес, подарки.
function startCommon() {
  const me = uid();
  const on = (fn) => unsubs.push(fn);
  S.loaded = new Set();
  on(api.watchLinksFrom(me, (l) => { S.linksFrom = l; S.loaded.add('linksFrom'); syncPeople(); render(); }));
  on(api.watchLinksTo(me, (l) => { S.linksTo = l; S.loaded.add('linksTo'); syncPeople(); render(); }));
  on(api.watchWishes(me, (w) => { S.wishes[me] = w; render(); }));
  on(api.watchAddress(me, (a) => { S.myAddr = a || {}; render(); }));
  on(api.watchGiftsTo(me, (g) => { S.giftsTo = g; S.loaded.add('giftsTo'); render(); }));
  on(api.watchGiftsFrom(me, (g) => { S.giftsFrom = g; S.loaded.add('giftsFrom'); render(); }));
}

// Следим за одной группой: я участник, жду одобрения или меня убрали.
function watchGroupState(gid) {
  if (S.gs[gid]) return;
  const me = uid();
  const g = S.gs[gid] = { status: 'loading', group: null, me: null, members: {}, requests: [], invite: null, activity: {}, unsubs: [] };
  const on = (fn) => g.unsubs.push(fn);
  let reqUnsub = null, started = false;
  on(() => reqUnsub?.());
  on(api.watchMember(gid, me, (m) => {
    if (m) {
      reqUnsub?.(); reqUnsub = null;
      g.me = m; g.status = 'member';
      if (!started) { started = true; startGroup(gid); }
      return recompute();
    }
    if (started) { return dropGroup(gid, true); } // нас удалили из группы
    reqUnsub?.();
    reqUnsub = api.watchRequest(gid, me, (r) => {
      if (!r) return dropGroup(gid, false);
      if (r.status === 'approved') { g.status = 'loading'; return; } // участник вот-вот появится
      g.status = r.status === 'denied' ? 'denied' : 'pending'; recompute();
    });
  }));
}

function startGroup(gid) {
  const g = S.gs[gid], me = uid();
  const on = (fn) => g.unsubs.push(fn);
  let adminOn = false;
  on(api.watchGroup(gid, (d) => {
    g.group = d;
    if (d?.adminUids?.includes(me) && !adminOn) {
      adminOn = true;
      on(api.watchRequests(gid, (r) => { g.requests = r; render(); }));
      on(api.watchInvite(gid, (c) => { g.invite = c; render(); }));
      on(api.watchActivity(gid, (a) => { g.activity = Object.fromEntries(a.map((x) => [x.id, x.lastSeen])); render(); }));
    }
    render();
  }));
  on(api.watchMembers(gid, (list) => { g.members = Object.fromEntries(list.map((m) => [m.id, m])); recompute(); }));
  api.touch(gid, me);
}

// Группы, из которых нас убрали или заявка исчезла, забываем (и в списке на сервере тоже).
async function dropGroup(gid, wasMember) {
  const g = S.gs[gid]; if (!g) return;
  g.unsubs.forEach((f) => { try { f(); } catch { /* ok */ } });
  delete S.gs[gid];
  S.groupIds = S.groupIds.filter((x) => x !== gid);
  recompute();
  try {
    await api.setGroupIds(uid(), S.groupIds);
    if (wasMember) await api.cancelRequest(gid, uid()).catch(() => {});
  } catch { /* не критично */ }
}

// Общий справочник людей: все, кого я вижу хотя бы в одной своей группе.
function rebuildDir() {
  const dir = {};
  for (const gid of memberGids()) {
    for (const [u, m] of Object.entries(S.gs[gid].members)) {
      if (!dir[u]) dir[u] = { id: u, ...m, groups: [] };
      dir[u].groups.push(gid);
    }
  }
  S.dir = dir;
  const mine = memberGids().map((g) => S.gs[g].me).find(Boolean);
  S.me = dir[uid()] || mine || null;
  if (S.filter !== 'all' && !memberGids().includes(S.filter)) S.filter = 'all';
}

// Какой экран показывать: приложение, ожидание заявки или «вступите в группу».
function recompute() {
  if (!S.user || !S.user.emailVerified) return;
  rebuildDir();
  const sts = S.groupIds.map((g) => S.gs[g]?.status);
  const was = S.state;
  if (sts.includes('member')) S.state = 'app';
  else if (sts.includes('loading')) S.state = 'loading';
  else if (sts.length) S.state = 'pending';
  else S.state = 'nogroup';
  if (S.state === 'app' && was !== 'app' && (!location.hash || location.hash === '#')) location.hash = sessionStorage.getItem('joinCode') ? '#/groups' : '#/feed';
  syncPeople();
  render();
}

// Подписываемся на желания, отметки и адреса только тех, с кем есть обмен.
function visible(u) { return u !== uid() && linkWith(u).state === 'active'; }
function syncPeople() {
  if (!uid()) return;
  const partners = [...S.linksFrom, ...S.linksTo].filter((l) => l.status === 'active').map((l) => (l.from === uid() ? l.to : l.from));
  const want = [...new Set(partners)];
  for (const [u, subs] of [...peopleSubs]) {
    if (!want.includes(u)) { subs.forEach((f) => f()); peopleSubs.delete(u); delete S.wishes[u]; delete S.claims[u]; delete S.addr[u]; }
  }
  for (const u of want) {
    if (peopleSubs.has(u)) continue;
    peopleSubs.set(u, [
      api.watchWishes(u, (w) => { S.wishes[u] = w; render(); }),
      api.watchClaims(u, (c) => { S.claims[u] = c; render(); }),
      api.watchAddress(u, (a) => { S.addr[u] = a || {}; render(); })
    ]);
  }
}

function linkWith(u) {
  const out = S.linksFrom.find((l) => l.to === u);
  const inn = S.linksTo.find((l) => l.from === u);
  if (out?.status === 'active') return { state: 'active', out };
  if (inn?.status === 'active') return { state: 'active', inn };
  if (inn?.status === 'pending') return { state: 'incoming', inn };
  if (out && out.status !== 'active') return { state: 'sent', out }; // «отклонён» отправителю не показываем
  return { state: 'none' };
}

// Общая группа, через которую можно предложить обмен.
const commonGroup = (u) => (S.dir[u]?.groups || [])[0];
// Подходит ли человек под фильтр группы в ленте.
const inFilter = (u) => S.filter === 'all' || (S.dir[u]?.groups || []).includes(S.filter);
// ---------------------------------------------------------------- маршрутизация и отрисовка
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  const p = path.split('/');
  return { name: p[0] || 'feed', a: p[1], b: p[2], q: new URLSearchParams(query) };
}
// Экраны, где пользователь печатает: из-за обновления данных их не перерисовываем.
const FORMS = new Set(['auth', 'nogroup', 'add', 'edit', 'settings']);
function render(force = false) {
  if (queued && !force) return;
  queued = true;
  // setTimeout, а не requestAnimationFrame: в фоновой вкладке rAF «замирает» и экран не обновится.
  setTimeout(() => { queued = false; draw(force); }, 0);
}
window.addEventListener('hashchange', () => render(true));

function draw(force) {
  const r = route();
  const screen = S.state === 'app' ? r.name : S.state;
  const key = [S.state, S.authMode, screen, r.a, r.b].join('|');
  if (!force && key === lastKey && FORMS.has(screen)) return;
  const same = key === lastKey;
  lastKey = key;
  let html = '';
  if (S.state === 'loading') html = '<p class="boot">Загрузка…</p>';
  else if (S.state === 'auth') html = viewAuth();
  else if (S.state === 'verify') html = viewVerify();
  else if (S.state === 'nogroup') html = viewNoGroup();
  else if (S.state === 'pending') html = viewPending();
  else html = viewApp(r);
  patch($app, demoBar() + html, same);
  if (!same) window.scrollTo(0, 0);
  if (S.state === 'app' && r.name === 'add') initAddForm(r);
  if ($('s_theme')) $('s_theme').value = window.getThemePref();
  if (S.state === 'app') checkEvents();
}

// ---------------------------------------------------------------- уведомления о событиях
// Новые события: внутри приложения — всплывающая подсказка, в фоне — системное уведомление.
// Что уже показали, помним в браузере, чтобы не повторять.
function currentEvents() {
  const ev = [];
  for (const l of S.linksTo) if (l.status === 'pending') ev.push([`l:${l.from}:${l.createdAt}`, `${nameOf(l.from)} хочет обменяться желаниями`]);
  for (const l of S.linksFrom) if (l.status === 'active') ev.push([`la:${l.to}:${l.createdAt}`, `${nameOf(l.to)} принял(а) обмен желаниями`]);
  for (const q of allRequests()) ev.push([`rq:${q.gid}:${q.id}:${q.createdAt}`, `${q.name} хочет вступить в «${gnameOf(q.gid)}»`]);
  for (const g of S.giftsTo) {
    if (g.status === 'sent') ev.push([`gs:${g.id}`, `🎁 ${nameOf(g.from)} прислал(а) вам подарок «${g.wishTitle}»`]);
    if (g.status === 'ready' && g.codeImage) ev.push([`gc:${g.id}`, `🎁 ${nameOf(g.from)} прислал(а) код получения «${g.wishTitle}»`]);
  }
  for (const g of S.giftsFrom) {
    if (g.status !== 'sent') ev.push([`gr:${g.id}`, `${nameOf(g.to)} готов(а) получить «${g.wishTitle}»: приложите код`]);
    if (g.status === 'done') ev.push([`gd:${g.id}`, `🎉 ${nameOf(g.to)} получил(а) ваш подарок «${g.wishTitle}»`]);
  }
  return ev;
}
function checkEvents() {
  const loaded = ['linksFrom', 'linksTo', 'giftsTo', 'giftsFrom'].every((k) => S.loaded?.has(k));
  if (!loaded || !Object.keys(S.dir).length) return;
  const key = 'wm-seen-' + uid();
  const raw = localStorage.getItem(key);
  const seen = new Set(raw ? JSON.parse(raw) : []);
  const fresh = currentEvents().filter(([k]) => !seen.has(k));
  if (!fresh.length) return setBadge();
  fresh.forEach(([k]) => seen.add(k));
  localStorage.setItem(key, JSON.stringify([...seen].slice(-400)));
  setBadge();
  if (!raw) return; // первый запуск на этом устройстве: старое не показываем
  const text = fresh.map(([, t]) => t);
  if (document.visibilityState === 'visible') toast(text.join('\n'));
  else systemNotify(text);
}
function setBadge() {
  const n = badgeCount();
  try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch { /* не поддерживается */ }
}
async function systemNotify(lines) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const body = lines.length > 1 ? lines.join('\n') : '';
  const title = lines.length > 1 ? `${NAME}: новых событий — ${lines.length}` : lines[0];
  const opts = { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'wishme', renotify: true, data: { url: location.pathname + location.search + '#/alerts' } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return reg.showNotification(title, opts);
    new Notification(title, opts);
  } catch { /* браузер не дал показать */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setBadge(); });

// Аккуратное обновление экрана: меняем только то, что изменилось. Картинки и поля ввода,
// которые не поменялись, остаются на месте, поэтому экран не мигает и не «дёргается».
function patch(root, html, animate) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morph(root, tpl.content, 0, animate);
}
function morph(oldP, newP, depth, animate) {
  const news = [...newP.childNodes];
  let i = 0;
  for (const n of news) {
    const olds = [...oldP.childNodes];
    let j = -1;
    for (let k = i; k < olds.length; k++) if (olds[k].isEqualNode(n)) { j = k; break; }
    if (j >= 0) { for (let k = i; k < j; k++) olds[k].remove(); i++; continue; }
    const o = oldP.childNodes[i];
    // Старый узел ещё понадобится ниже — значит, новый просто вставили перед ним.
    const later = o && news.slice(news.indexOf(n) + 1).some((x) => x.isEqualNode(o));
    if (o && !later && depth < 5 && o.nodeType === 1 && n.nodeType === 1 && o.tagName === n.tagName
      && (depth < 1 || o.className === n.className) && o.id === n.id && o.tagName !== 'IMG' && o.tagName !== 'SELECT') {
      for (const a of [...o.attributes]) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
      for (const a of [...n.attributes]) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
      morph(o, n, depth + 1, animate);
      i++; continue;
    }
    const el = n;
    if (o && !later) o.replaceWith(el); else oldP.insertBefore(el, o || null);
    if (animate && depth === 1 && el.nodeType === 1 && oldP.tagName === 'MAIN') {
      el.classList.add('enter');
      el.addEventListener('animationend', () => el.classList.remove('enter'), { once: true });
    }
    i++;
  }
  while (oldP.childNodes.length > i) oldP.lastChild.remove();
}

function demoBar() {
  if (!demoMod) return '';
  const opts = demoMod.DEMO_USERS.map((u) => `<option value="${u.uid}" ${u.uid === uid() ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
  return `<div class="demo"><b>ДЕМО</b> <span>вы:</span>
    <select data-demo-user><option value="">— выйти —</option>${opts}</select>
    <button data-act="demoReset">Сбросить демо</button></div>`;
}

// ---------------------------------------------------------------- значки и бренд
// Линейные иконки: контур графитовый (currentColor), акцент жёлтый (.ac).
const ICON = {
  feed: '<path d="M8 21 24 8l16 13v16a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4Z"/><circle class="ac" cx="24" cy="28" r="3.8"/>',
  people: '<circle cx="19" cy="15" r="7"/><path d="M6 41v-2a10 10 0 0 1 10-10h6a10 10 0 0 1 10 10v2Z"/><circle cx="36" cy="20" r="4.5"/><path d="M33 35h4a6 6 0 0 1 6 6"/>',
  mine: '<rect x="5" y="18" width="38" height="8" rx="3"/><path d="M9 26v11a4 4 0 0 0 4 4h22a4 4 0 0 0 4-4V26"/><path d="M24 18c-7 0-10-9-5-9 4 0 5 5 5 9 0-4 1-9 5-9 5 0 2 9-5 9Z"/><path class="ac" d="M24 38l-5.3-5.4a3.2 3.2 0 0 1 5.3-3.3 3.2 3.2 0 0 1 5.3 3.3Z"/>',
  alerts: '<path d="M24 6c-8 0-13 6-13 14v7c0 3-2 5-5 7h36c-3-2-5-4-5-7v-7c0-8-5-14-13-14Z"/><path d="M19 41a5 5 0 0 0 10 0"/><circle class="ac" cx="24" cy="6" r="2.6"/>',
  settings: '<path d="M20.2 10.0L21.0 5.0L27.0 5.0L27.8 10.0L31.3 11.4L35.3 8.5L39.5 12.7L36.6 16.8L38.0 20.2L43.0 21.0L43.0 27.0L38.0 27.8L36.6 31.3L39.5 35.3L35.3 39.5L31.3 36.6L27.8 38.0L27.0 43.0L21.0 43.0L20.2 38.0L16.8 36.6L12.7 39.5L8.5 35.3L11.4 31.3L10.0 27.8L5.0 27.0L5.0 21.0L10.0 20.2L11.4 16.8L8.5 12.7L12.7 8.5L16.7 11.4Z"/><circle cx="24" cy="24" r="5"/>'
};
// Логотип: подарок с сердцем и искрами + «WishMe».
const brand = (xl = false) => `<span class="brand${xl ? ' xl' : ''}"><svg viewBox="0 0 56 48" aria-hidden="true"><g transform="rotate(-7 24 30)"><rect x="5" y="20" width="36" height="8" rx="3"/><path d="M9 28v10a4 4 0 0 0 4 4h24a4 4 0 0 0 4-4V28"/><path d="M23 20c-7 0-10-9-5-9 4 0 5 5 5 9 0-4 1-9 5-9 5 0 2 9-5 9Z"/><path d="M23 38l-5.3-5.4a3.2 3.2 0 0 1 5.3-3.3 3.2 3.2 0 0 1 5.3 3.3Z" fill="#fcc05c" stroke="none"/></g><path d="M44 10l3-7M48 17l6-3" stroke="#fcc05c"/></svg><b>Wish<i>Me</i></b></span>`;

// ---------------------------------------------------------------- общие кусочки
const okColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#999');
const imgSrc = (s) => (/^data:image\/(jpeg|png|webp|gif|svg\+xml)[;,]/.test(s || '') ? s : '');
function avatar(m, big = false) {
  const cls = `av${big ? ' big' : ''}`;
  const ph = imgSrc(m?.photo);
  if (ph) return `<img class="${cls}" src="${esc(ph)}" alt="">`;
  const bg = okColor(m?.color);
  if (m?.avatar) return `<span class="${cls}" style="background:${bg}">${esc(m.avatar)}</span>`;
  return `<span class="${cls}" style="background:${bg}">${esc((m?.name || '?').trim().charAt(0).toUpperCase())}</span>`;
}
const nameOf = (u) => (u === uid() ? 'Вы' : S.dir[u]?.name || 'Кто-то');
const shopLabel = (s) => ({ ozon: 'Ozon', wb: 'Wildberries' }[s] || SHOP_NAMES[s] || '');

function claimChips(owner, wishId) {
  const list = (S.claims[owner] || []).filter((c) => c.wishId === wishId);
  const lock = list.find((c) => c.kind === 'lock');
  const chips = [];
  if (lock?.status === 'bought') chips.push(`<span class="chip ok">🎁 Куплено: ${esc(nameOf(lock.by))}</span>`);
  else if (lock) chips.push(`<span class="chip pink">✋ ${esc(nameOf(lock.by))} ${lock.by === uid() ? 'будете дарить' : 'будет дарить'}</span>`);
  const pool = list.filter((c) => c.kind === 'claim' && c.status === 'pool');
  const look = list.filter((c) => c.kind === 'claim' && c.status === 'looking');
  if (pool.length) chips.push(`<span class="chip warn">🤝 Складываются: ${esc(pool.map((c) => nameOf(c.by)).join(', '))}</span>`);
  if (look.length) chips.push(`<span class="chip">👀 Присматриваются: ${esc(look.map((c) => nameOf(c.by)).join(', '))}</span>`);
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}

function wishImg(w) {
  const s = imgSrc(w.image);
  return s ? `<img class="wimg" src="${esc(s)}" alt="">` : `<div class="wimg ph">🎁</div>`;
}

function wishCard(owner, w, withOwner) {
  const m = S.dir[owner];
  const mine = owner === uid();
  return `<a class="card card-link ${w.status === 'received' ? 'dim' : ''}" href="#/wish/${esc(owner)}/${esc(w.id)}">
    ${withOwner ? `<div class="who row">${avatar(m)}<div><b>${esc(m?.name || '')}</b> <span class="muted">хочет</span></div></div>` : ''}
    ${wishImg(w)}
    <div class="wbody"><h3>${esc(w.title)}</h3>
      ${w.note ? `<div class="muted">${esc(w.note)}</div>` : ''}
      <div class="row small" style="margin-top:6px">${w.price ? `<span class="price">${esc(w.price)}</span>` : ''}${w.shop ? `<span class="muted">${esc(shopLabel(w.shop))}</span>` : ''}${w.status === 'received' ? '<span class="chip ok">получено</span>' : ''}</div>
      ${mine ? '' : claimChips(owner, w.id)}
    </div></a>`;
}

function reminder() {
  if (localStorage.getItem('remindUntil') > Date.now()) return '';
  const m = S.me, a = S.myAddr || {};
  const todo = [];
  if (!m.avatar && !m.photo) todo.push('аватар');
  if (!a.ozon && !a.wb) todo.push('адреса пунктов выдачи Ozon и Wildberries');
  if (!todo.length) return '';
  return `<div class="hint">👋 Не забудьте добавить: ${todo.join(' и ')}. Без этого близким сложнее отправить вам подарок.
    <div class="btns"><a class="btn sm" href="#/settings">Добавить</a><button class="btn sm alt" data-act="snooze">Напомнить позже</button></div></div>`;
}

// ---------------------------------------------------------------- экраны до входа
function viewAuth() {
  if (demoMod) {
    return `<main><div class="center" style="padding-bottom:8px"><div class="logo" role="img" aria-label="${esc(NAME)}"></div><div class="logo-alt">${brand(true)}</div><p class="tagline">Демо-режим: данные лежат только в этом браузере.<br>Выберите, кем войти:</p></div>
      <div class="user-pick">${demoMod.DEMO_USERS.map((u) => `<button data-act="demoAs" data-uid="${u.uid}"><b>${esc(u.name)}</b><small>${esc(u.note)}</small></button>`).join('')}</div></main>`;
  }
  const m = S.authMode;
  return `<main><div class="center" style="padding-bottom:8px"><div class="logo" role="img" aria-label="${esc(NAME)}"></div><div class="logo-alt">${brand(true)}</div><p class="tagline">Семейный список желаний</p></div>
    <div class="card pad">
      <div class="seg"><button class="${m === 'signin' ? 'on' : ''}" data-act="authMode" data-m="signin">Вход</button><button class="${m === 'signup' ? 'on' : ''}" data-act="authMode" data-m="signup">Регистрация</button></div>
      <form data-form="${m}">
        <label for="email">Почта</label><input id="email" type="email" autocomplete="email" required>
        ${m === 'reset' ? '' : `<label for="pw">Пароль${m === 'signup' ? ' (минимум 8 символов)' : ''}</label><input id="pw" type="password" autocomplete="${m === 'signup' ? 'new-password' : 'current-password'}" minlength="${m === 'signup' ? 8 : 1}" required>`}
        <div class="err" id="err">${esc(S.error)}</div>
        <button class="btn block" type="submit">${m === 'signup' ? 'Зарегистрироваться' : m === 'reset' ? 'Прислать письмо для сброса' : 'Войти'}</button>
      </form>
      ${m === 'reset' ? `<div class="btns"><button class="btn alt sm" data-act="authMode" data-m="signin">Назад</button></div>` : `
      <div class="center" style="padding:10px 0 4px"><span class="muted small">или</span></div>
      <button class="btn alt block" data-act="google">Войти через Google</button>
      ${m === 'signin' ? `<div class="center" style="padding:12px 0 0"><a href="#" data-act="authMode" data-m="reset">Забыли пароль?</a></div>` : ''}`}
    </div></main>`;
}

function viewVerify() {
  return `<main><div class="center"><h1>Подтвердите почту</h1>
    <p class="muted">Мы отправили письмо на <b>${esc(S.user.email)}</b>. Откройте его и нажмите на ссылку. Проверьте папку «Спам».</p></div>
    <div class="card pad"><button class="btn block" data-act="verifyCheck">Я подтвердил(а)</button>
    <div class="btns"><button class="btn alt sm" data-act="verifyResend">Отправить письмо ещё раз</button><button class="btn alt sm" data-act="signout">Выйти</button></div>
    <div class="err" id="err">${esc(S.error)}</div></div></main>`;
}

function viewNoGroup() {
  const pre = sessionStorage.getItem('joinCode') || '';
  const nm = S.user.displayName || (S.user.email || '').split('@')[0] || '';
  return `<main><div class="center"><h1>Добро пожаловать!</h1><p class="muted">Вступите в семейную группу по коду приглашения или создайте свою.</p></div>
    <div class="card pad"><h3>Вступить по коду</h3>
      <label for="jname">Ваше имя (его увидят близкие)</label><input id="jname" type="text" maxlength="40" value="${esc(nm)}">
      <label for="jcode">Код приглашения</label><input id="jcode" type="text" value="${esc(pre)}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="вставьте код или ссылку">
      <div class="btns"><button class="btn" data-act="join">Отправить заявку</button></div>
      <p class="muted small">Администратор группы подтвердит заявку.</p></div>
    <div class="card pad"><h3>Создать новую группу</h3>
      <label for="gname">Название группы</label><input id="gname" type="text" maxlength="60" placeholder="Например: Наша семья">
      <label for="cname">Ваше имя</label><input id="cname" type="text" maxlength="40" value="${esc(nm)}">
      <div class="btns"><button class="btn alt" data-act="createGroup">Создать группу</button></div></div>
    <div class="err" id="err">${esc(S.error)}</div>
    <div class="center"><button class="btn alt sm" data-act="signout">Выйти</button></div></main>`;
}

function viewPending() {
  const rows = S.groupIds.map((gid) => {
    const denied = S.gs[gid]?.status === 'denied';
    return `<div class="card pad"><b>${denied ? 'Заявка отклонена' : 'Заявка отправлена'}</b>
      <p class="muted small">${denied ? 'Администратор не подтвердил вход. Если это ошибка, попросите у него новый код.' : 'Ждём, пока администратор группы подтвердит вас. Эта страница обновится сама.'}</p>
      <div class="btns"><button class="btn alt sm" data-act="cancelReq" data-gid="${esc(gid)}">${denied ? 'Ввести другой код' : 'Отменить заявку'}</button></div></div>`;
  }).join('');
  return `<main><div class="center"><h1>Ждём подтверждения</h1></div>${rows}
    <div class="btns" style="justify-content:center"><button class="btn alt sm" data-act="signout">Выйти</button></div></main>`;
}

// ---------------------------------------------------------------- основное приложение
function badgeCount() {
  let n = S.linksTo.filter((l) => l.status === 'pending').length;
  n += allRequests().length;
  n += S.giftsTo.filter((g) => g.status === 'sent' || (g.status === 'ready' && g.codeImage)).length;
  n += S.giftsFrom.filter((g) => (g.status === 'ready' && !g.codeImage) || g.status === 'done').length;
  return n;
}

function viewApp(r) {
  const tabs = [['feed', 'Лента'], ['people', 'Люди'], ['mine', 'Мои'], ['alerts', 'Уведомления'], ['settings', 'Ещё']];
  const activeTab = { person: 'people', wish: 'feed', add: 'mine', edit: 'mine', admin: 'settings', groups: 'settings' }[r.name] || r.name;
  let body, title = NAME, back = false;
  switch (r.name) {
    case 'people': body = viewPeople(); title = 'Люди'; break;
    case 'person': ({ body, title } = viewPerson(r.a)); back = true; break;
    case 'mine': body = viewMine(); title = 'Мои желания'; break;
    case 'wish': ({ body, title } = viewWish(r.a, r.b)); back = true; break;
    case 'add': body = viewForm(null); title = 'Новое желание'; back = true; break;
    case 'edit': body = viewForm(r.a); title = 'Изменить'; back = true; break;
    case 'alerts': body = viewAlerts(); title = 'Уведомления'; break;
    case 'settings': body = viewSettings(); title = 'Настройки'; break;
    case 'admin': body = viewAdmin(r.a); title = 'Администратор'; back = true; break;
    case 'groups': body = viewGroups(); title = 'Мои группы'; back = true; break;
    default: body = viewFeed(); title = NAME;
  }
  const n = badgeCount();
  return `<header class="top"><div class="row">${back ? '<button class="back" data-act="back" aria-label="Назад">←</button>' : ''}${title === NAME ? brand() : `<h1>${esc(title)}</h1>`}</div><small>${esc(S.me?.name || '')}</small></header>
    <main>${body}</main>
    ${r.name === 'mine' ? '<a class="fab" href="#/add" aria-label="Добавить желание">+</a>' : ''}
    <nav class="tabs">${tabs.map(([k, lb]) => `<a href="#/${k}" class="${activeTab === k ? 'on' : ''}"><svg viewBox="0 0 48 48" aria-hidden="true">${ICON[k]}</svg>${lb}${k === 'alerts' && n ? `<i class="badge">${n}</i>` : ''}</a>`).join('')}</nav>`;
}

// Фильтр по группам (показывается, только если групп несколько).
function filterChips() {
  const gids = memberGids();
  if (gids.length < 2) return '';
  const chip = (k, label) => `<button class="fchip ${S.filter === k ? 'on' : ''}" data-act="setFilter" data-g="${esc(k)}">${esc(label)}</button>`;
  return `<div class="fchips">${chip('all', 'Все')}${gids.map((g) => chip(g, gnameOf(g))).join('')}</div>`;
}

function viewFeed() {
  const items = [];
  for (const u of Object.keys(S.wishes)) {
    if (u === uid() || !inFilter(u)) continue;
    for (const w of S.wishes[u]) if (w.status !== 'received') items.push({ u, w });
  }
  items.sort((a, b) => (b.w.createdAt || 0) - (a.w.createdAt || 0));
  const empty = !peopleSubs.size
    ? 'Здесь появятся желания тех, с кем вы обменялись. Откройте вкладку «Люди» и нажмите «Обменяться желаниями».'
    : 'Пока никто ничего не добавил.';
  return reminder() + filterChips() + (items.length ? items.map(({ u, w }) => wishCard(u, w, true)).join('') : `<div class="empty">${empty}</div>`);
}

function viewPeople() {
  const list = Object.entries(S.dir).filter(([u]) => u !== uid() && inFilter(u)).sort((a, b) => a[1].name.localeCompare(b[1].name, 'ru'));
  const myN = (S.wishes[uid()] || []).filter((w) => w.status !== 'received').length;
  const meCard = S.me ? `<a class="card pad card-link" href="#/mine"><div class="row">${avatar(S.me)}<div class="grow"><b>${esc(S.me.name)}</b> <span class="chip">это вы</span>
    <div class="muted small">${myN} ${plural(myN, ['желание', 'желания', 'желаний'])} · открыть мои желания</div></div></div></a>` : '';
  if (!list.length) return filterChips() + meCard + '<div class="empty">Пока здесь больше никого нет. Позовите близких: код приглашения у администратора группы.</div>';
  return filterChips() + meCard + list.map(([u, m]) => {
    const l = linkWith(u);
    const open = l.state === 'active';
    let act = '';
    if (l.state === 'incoming') act = `<button class="btn sm ok" data-act="acceptLink" data-u="${esc(u)}">Принять</button><button class="btn sm alt" data-act="declineLink" data-u="${esc(u)}">Отклонить</button>`;
    else if (l.state === 'sent') act = `<span class="chip">Запрос отправлен</span><button class="btn sm alt" data-act="cancelLink" data-u="${esc(u)}">Отменить</button>`;
    else act = `<button class="btn sm" data-act="sendLink" data-u="${esc(u)}">Обменяться желаниями</button>`;
    const gift = S.giftsTo.find((g) => g.from === u && g.status !== 'done');
    const status = (gift ? '<span class="chip ok">🎁 Подарок для вас</span> ' : '') + (l.state === 'active' ? 'Обмен желаниями включён' : l.state === 'incoming' ? 'Хочет обменяться желаниями' : 'Желания скрыты');
    const n = (S.wishes[u] || []).filter((w) => w.status !== 'received').length;
    const cnt = open ? `${n} ${plural(n, ['желание', 'желания', 'желаний'])}` : '';
    const groups = m.groups.map(gnameOf).join(', ');
    return `<div class="card pad"><div class="row">${avatar(m)}<div class="grow"><b>${esc(m.name)}</b><div class="muted small">${status}${cnt ? ' · ' + cnt : ''}</div>${memberGids().length > 1 ? `<div class="muted small">${esc(groups)}</div>` : ''}</div>
      ${open ? `<a class="btn sm soft" href="#/person/${esc(u)}">Открыть</a>` : ''}</div>
      ${open ? '' : `<div class="btns">${act}</div>`}
      ${open ? `<div class="btns"><button class="btn sm alt" data-act="removeLink" data-u="${esc(u)}">Прекратить обмен</button></div>` : ''}</div>`;
  }).join('');
}

function viewPerson(u) {
  const m = S.dir[u] || { name: 'Кто-то' };
  if (!visible(u)) return { title: 'Недоступно', body: '<div class="empty">Желания этого человека скрыты. Предложите обмен во вкладке «Люди».</div>' };
  const ws = (S.wishes[u] || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const gifts = S.giftsTo.filter((g) => g.from === u && g.status !== 'done').map(giftToCard).join('');
  const body = `<div class="card pad row">${avatar(m, true)}<div><h2>${esc(m.name)}</h2><div class="muted small">${ws.length} ${plural(ws.length, ['желание', 'желания', 'желаний'])}</div></div></div>` + gifts +
    (ws.length ? ws.map((w) => wishCard(u, w, false)).join('') : '<div class="empty">Пока ничего не добавлено.</div>');
  return { title: m.name, body };
}
function viewMine() {
  const ws = (S.wishes[uid()] || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return reminder() + `<div class="note">Вы не видите, кто собирается вам что-то подарить. Сюрприз сохранён. 🎁</div>` +
    (ws.length ? ws.map((w) => wishCard(uid(), w, false)).join('') : '<div class="empty">Список пуст. Нажмите «+», чтобы добавить первое желание — можно прямо из Ozon или Wildberries через «Поделиться».</div>');
}

function viewWish(owner, id) {
  const w = (S.wishes[owner] || []).find((x) => x.id === id);
  if (!w) return { title: 'Желание', body: '<div class="empty">Желание не найдено или недоступно.</div>' };
  const mine = owner === uid();
  const url = safeUrl(w.url);
  let acts = '';
  if (mine) {
    acts = `<div class="btns"><a class="btn sm" href="#/edit/${esc(id)}">Изменить</a>
      <button class="btn sm alt" data-act="toggleReceived" data-id="${esc(id)}">${w.status === 'received' ? 'Вернуть в список' : 'Уже получил(а)'}</button>
      <button class="btn sm alt" data-act="delWish" data-id="${esc(id)}">Удалить</button></div>`;
  } else {
    const list = (S.claims[owner] || []).filter((c) => c.wishId === id);
    const lock = list.find((c) => c.kind === 'lock');
    const my = list.find((c) => c.kind === 'claim' && c.by === uid());
    const d = (a, extra = '') => `data-act="${a}" data-o="${esc(owner)}" data-w="${esc(id)}" ${extra}`;
    let b = `<button class="btn sm alt ${my?.status === 'looking' ? 'on' : ''}" ${d('claim', 'data-s="looking"')}>👀 Присматриваюсь</button>
      <button class="btn sm alt ${my?.status === 'pool' ? 'on' : ''}" ${d('claim', 'data-s="pool"')}>🤝 Складываемся</button>`;
    if (!lock) b += `<button class="btn sm" ${d('lock', 'data-s="will"')}>✋ Буду дарить</button>`;
    else if (lock.by === uid()) {
      if (lock.status === 'will') b += `<button class="btn sm ok" ${d('lock', 'data-s="bought"')}>✅ Уже купил(а)</button>`;
      b += `<button class="btn sm alt" ${d('unlock')}>Снять отметку</button>`;
    } else b += `<span class="chip pink">Уже занято: ${esc(nameOf(lock.by))}</span>`;
    acts = `<div class="btns">${b}</div>
      <p class="muted small">${esc(S.dir[owner]?.name || 'Владелец')} не видит эти отметки.</p>`;
    if (lock?.by === uid()) acts += giftBlock(owner, w, lock);
  }
  const body = `<div class="card">${wishImg(w)}<div class="wbody"><h2>${esc(w.title)}</h2>
    ${w.note ? `<p>${esc(w.note)}</p>` : ''}
    <div class="row">${w.price ? `<span class="price">${esc(w.price)}</span>` : ''}${w.shop ? `<span class="muted">${esc(shopLabel(w.shop))}</span>` : ''}</div>
    ${url ? `<div class="btns"><a class="btn sm soft" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Открыть в магазине ↗</a></div>` : ''}
    ${mine ? '' : claimChips(owner, id)}${acts}</div></div>`;
  return { title: mine ? 'Моё желание' : (S.dir[owner]?.name || 'Желание'), body };
}

function giftBlock(owner, w, lock) {
  const a = S.addr[owner] || {};
  const g = S.giftsFrom.find((x) => x.wishId === w.id && x.to === owner);
  const addr = (label, v) => v ? `<div class="addr"><span>${label}: ${esc(v)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(v)}">Копировать</button></div>` : '';
  let h = `<div class="note"><b>Доставка подарка</b><br>Закажите на пункт выдачи получателя:${addr('Ozon', a.ozon)}${addr('Wildberries', a.wb)}
    ${!a.ozon && !a.wb ? '<div class="muted small">Адреса пока не указаны.</div>' : ''}</div>`;
  if (g) h += `<div class="chip ${g.status === 'sent' ? 'warn' : 'ok'}">${{ sent: 'Ждём, пока получатель нажмёт «Готов получить»', ready: g.codeImage ? 'Код отправлен ✓' : 'Получатель готов: приложите код во вкладке «Уведомления»', done: 'Подарок получен 🎉' }[g.status]}</div>`;
  else if (lock.status === 'bought') h += `<div class="btns"><button class="btn sm" data-act="giftCreate" data-o="${esc(owner)}" data-w="${esc(w.id)}" data-shop="ozon">Готов подарить (Ozon)</button>
    <button class="btn sm" data-act="giftCreate" data-o="${esc(owner)}" data-w="${esc(w.id)}" data-shop="wb">Готов подарить (WB)</button></div>
    <p class="muted small">Нажмите, когда заказ уже пришёл в пункт выдачи: получатель увидит уведомление.</p>`;
  else h += '<p class="muted small">Когда купите и заказ придёт в пункт выдачи, отметьте «Уже купил(а)», а затем нажмите «Готов подарить».</p>';
  return h;
}

function viewForm(id) {
  const old = id ? (S.wishes[uid()] || []).find((w) => w.id === id) : null;
  if (id && !old) return '<div class="empty">Желание не найдено.</div>';
  if (!S.form || S.form.id !== (id || null)) {
    S.form = { id: id || null, image: old?.image || '' };
  }
  const f = old || {};
  return `<form data-form="wish"><div class="card pad">
    <label for="f_url">Ссылка на товар (необязательно)</label>
    <input id="f_url" type="url" inputmode="url" placeholder="https://…" value="${esc(f.url || '')}">
    <div class="btns"><button type="button" class="btn sm alt" data-act="pasteUrl">📋 Вставить</button><button type="button" class="btn sm alt" data-act="loadPreview">🔎 Подтянуть фото и название</button></div>
    <div id="f_prev" class="muted small"></div>
    <label for="f_title">Что хотите?</label><input id="f_title" type="text" maxlength="120" required value="${esc(f.title || '')}">
    <label for="f_note">Описание и пожелания (размер, цвет…)</label><textarea id="f_note" maxlength="600">${esc(f.note || '')}</textarea>
    <label for="f_price">Примерная цена</label><input id="f_price" type="text" maxlength="40" placeholder="например, 1 500 ₽" value="${esc(f.price || '')}">
    <label for="f_shop">Магазин</label><select id="f_shop">${[['', 'не указан'], ['ozon', 'Ozon'], ['wb', 'Wildberries'], ['market', 'Яндекс Маркет'], ['other', 'Другой']].map(([k, v]) => `<option value="${k}" ${f.shop === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label>Фото</label><div id="f_photo">${photoPreview(S.form.image)}</div>
    <input id="f_file" type="file" accept="image/*" hidden>
    <div class="btns"><button type="button" class="btn sm alt" data-act="pickPhoto">📷 Выбрать фото или скриншот</button><button type="button" class="btn sm alt" data-act="editPhoto">✂️ Настроить фото</button><button type="button" class="btn sm alt" data-act="clearPhoto">Убрать</button></div>
    <div class="err" id="err"></div>
    <button class="btn block" type="submit" style="margin-top:12px">Сохранить</button></div></form>`;
}
const photoPreview = (img) => (imgSrc(img) ? `<img class="wimg" style="border-radius:12px" src="${esc(imgSrc(img))}" alt="">` : '<div class="muted small">Фото не выбрано</div>');

function initAddForm(r) {
  if (r.name !== 'add') return;
  const url = r.q.get('url'), title = r.q.get('title');
  if (url && $('f_url') && !$('f_url').value) { $('f_url').value = url; $('f_shop').value = shopOf(url) || ''; }
  if (title && $('f_title') && !$('f_title').value) $('f_title').value = title;
  if (url && !S.form?.previewTried) { S.form.previewTried = true; loadPreview(true); }
}

function viewAlerts() {
  const out = [];
  for (const l of S.linksTo.filter((x) => x.status === 'pending')) {
    out.push(`<div class="card pad"><div class="row">${avatar(S.dir[l.from])}<div class="grow"><b>${esc(nameOf(l.from))}</b> хочет обменяться желаниями<div class="muted small">${ago(l.createdAt)}</div></div></div>
      <div class="btns"><button class="btn sm ok" data-act="acceptLink" data-u="${esc(l.from)}">Принять</button><button class="btn sm alt" data-act="declineLink" data-u="${esc(l.from)}">Отклонить</button></div></div>`);
  }
  for (const q of allRequests()) {
    out.push(`<div class="card pad"><b>${esc(q.name)}</b> хочет вступить в группу «${esc(gnameOf(q.gid))}»<div class="muted small">${ago(q.createdAt)}</div>
      <div class="btns"><button class="btn sm ok" data-act="approve" data-g="${esc(q.gid)}" data-u="${esc(q.id)}">Принять</button><button class="btn sm alt" data-act="deny" data-g="${esc(q.gid)}" data-u="${esc(q.id)}">Отклонить</button></div></div>`);
  }
  for (const g of S.giftsTo) if (g.status !== 'done') out.push(giftToCard(g));
  for (const g of S.giftsFrom) {
    const to = esc(nameOf(g.to));
    let t = '';
    if (g.status === 'sent') t = `<p>Ждём, пока ${to} нажмёт «Готов получить» для «${esc(g.wishTitle)}».</p><button class="btn sm alt" data-act="giftRemove" data-id="${esc(g.id)}">Отменить</button>`;
    else if (g.status === 'ready' && !g.codeImage) t = `<p>✅ <b>${to}</b> готов(а) забрать «${esc(g.wishTitle)}». Приложите скриншот кода получения (QR-код из приложения ${esc(shopLabel(g.shop))}).</p>
      <input type="file" accept="image/*" hidden data-file="code" data-id="${esc(g.id)}" id="code_${esc(g.id)}"><button class="btn" data-act="pickCode" data-id="${esc(g.id)}">📷 Приложить скриншот кода</button>`;
    else if (g.status === 'ready') t = `<p>Код для ${to} отправлен ✓ («${esc(g.wishTitle)}»). Ждём, когда заберёт.</p>`;
    else t = `<p>🎉 <b>${to}</b> получил(а) ваш подарок «${esc(g.wishTitle)}»!</p><button class="btn sm alt" data-act="giftRemove" data-id="${esc(g.id)}">Понятно</button>`;
    out.push(`<div class="card pad">${t}</div>`);
  }
  return out.length ? out.join('') : '<div class="empty">Уведомлений пока нет.</div>';
}

// Карточка подарка, который прислали МНЕ (в уведомлениях и на странице дарителя).
function giftToCard(g) {
  const from = esc(nameOf(g.from));
  let t = '';
  if (g.status === 'sent') t = `<p>🎁 <b>${from}</b> прислал(а) вам подарок «${esc(g.wishTitle)}» на ${esc(shopLabel(g.shop))}. Когда сможете забрать, нажмите:</p><button class="btn ok" data-act="giftReady" data-id="${esc(g.id)}">Готов получить</button>`;
  else if (g.status === 'ready' && !g.codeImage) t = `<p>🎁 «${esc(g.wishTitle)}» от ${from}. Ждём, пока ${from} пришлёт код получения.</p>`;
  else if (g.status === 'ready') t = `<p>🎁 Код получения «${esc(g.wishTitle)}» от ${from}. Покажите его в пункте ${esc(shopLabel(g.shop))}:</p>${imgSrc(g.codeImage) ? `<img class="codeimg" src="${esc(imgSrc(g.codeImage))}" alt="Код получения">` : ''}<div class="btns"><button class="btn ok" data-act="giftDone" data-id="${esc(g.id)}">Получил(а), спасибо!</button></div>`;
  else return '';
  return `<div class="card pad gift">${t}</div>`;
}

function viewSettings() {
  const m = S.me, a = S.myAddr || {};
  const f = S.form?.id === 'settings' ? S.form : (S.form = { id: 'settings', avatar: m.avatar || '', color: m.color, photo: m.photo || '' });
  return `${reminder()}<div class="card pad"><h3>Профиль</h3>
    <div class="row" style="margin-top:10px"><span id="s_prev">${avatar({ ...m, avatar: f.avatar, color: f.color, photo: f.photo }, true)}</span><div class="grow"><label for="s_name" style="margin-top:0">Имя</label><input id="s_name" type="text" maxlength="40" value="${esc(m.name)}"></div></div>
    <label>Аватар (по желанию)</label><div class="pick" id="s_emojis">${EMOJIS.map((e) => `<button type="button" data-act="setEmoji" data-e="${e}" class="${f.avatar === e && !f.photo ? 'on' : ''}">${e}</button>`).join('')}</div>
    <label>Цвет</label><div class="pick colors">${COLORS.map((c) => `<button type="button" data-act="setColor" data-c="${c}" style="background:${c}" class="${f.color === c ? 'on' : ''}" aria-label="цвет"></button>`).join('')}</div>
    <input id="s_file" type="file" accept="image/*" hidden>
    <div class="btns"><button type="button" class="btn sm alt" data-act="pickAvatar">📷 Своё фото</button><button type="button" class="btn sm alt" data-act="editAvatar">✂️ Настроить</button><button type="button" class="btn sm alt" data-act="clearAvatar">Убрать аватар</button></div>
    <label for="s_theme">Тема оформления</label><select id="s_theme"><option value="auto">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select>
    <h3 style="margin-top:18px">Пункты выдачи</h3><p class="muted small">Нужны, чтобы вам могли заказать подарок. Видят только те, кто видит ваши желания.</p>
    <label for="s_ozon">Ближайший Ozon</label><input id="s_ozon" type="text" maxlength="200" value="${esc(a.ozon || '')}" placeholder="адрес пункта выдачи">
    <label for="s_wb">Ближайший Wildberries</label><input id="s_wb" type="text" maxlength="200" value="${esc(a.wb || '')}" placeholder="адрес пункта выдачи">
    <div class="err" id="err"></div><button class="btn block" data-act="saveProfile" style="margin-top:12px">Сохранить</button></div>
    <div class="card pad"><h3>Уведомления на телефон</h3><div id="notifBox">${notifBox()}</div></div>
    <a class="card pad card-link" href="#/groups"><b>👥 Мои группы</b><div class="muted small">${memberGids().map(gnameOf).join(', ') || 'нет'} · вступить в ещё одну или создать</div></a>
    ${adminGids().map((g) => `<a class="card pad card-link" href="#/admin/${esc(g)}"><b>🛡️ Администратор: ${esc(gnameOf(g))}</b><div class="muted small">Код приглашения, заявки, участники${S.gs[g].requests.length ? ` · заявок: ${S.gs[g].requests.length}` : ''}</div></a>`).join('')}
    <div class="card pad"><button class="btn alt block" data-act="signout">Выйти из аккаунта</button></div>
    <p class="muted small" style="text-align:center;margin:18px 0 6px">${esc(NAME)} · версия ${esc(CONFIG.version)}<br>Разработчик: Дрейк</p>`;
}

function notifBox() {
  const about = '<p class="muted small">Сообщим, когда кто-то хочет обменяться желаниями, прислал подарок или код получения, готов получить подарок или уже получил его.</p>';
  if (!('Notification' in window)) return about + '<p class="small">Этот браузер не показывает уведомления. На iPhone сначала добавьте WishMe на экран «Домой» (Поделиться → «На экран Домой») и откройте оттуда.</p>';
  const p = Notification.permission;
  if (p === 'granted') return about + '<p class="small"><span class="chip ok">Включены ✓</span></p>';
  if (p === 'denied') return about + '<p class="small">Уведомления запрещены в настройках браузера для этого сайта. Разрешите их там, затем вернитесь сюда.</p>';
  return about + '<div class="btns"><button class="btn sm" data-act="enableNotify">🔔 Включить уведомления</button></div>';
}

function viewAdmin(gid) {
  const g = S.gs[gid];
  if (!g || !adminGids().includes(gid)) return '<div class="empty">Только для администратора.</div>';
  const link = g.invite ? `${location.origin}${location.pathname}#/join/${g.invite}` : '';
  const members = Object.entries(g.members).filter(([u]) => u !== uid());
  const meRow = `<div class="row" style="margin-top:10px">${avatar(g.members[uid()] || S.me)}<div class="grow"><b>${esc((g.members[uid()] || S.me)?.name || '')}</b> <span class="chip">это вы</span><div class="muted small">администратор</div></div></div>`;
  const d = `data-g="${esc(gid)}"`;
  return `<div class="card pad"><h3>${esc(gnameOf(gid))}</h3><h3 style="margin-top:14px">Приглашение</h3>
    <p class="muted small">Отправьте ссылку близким. Они зарегистрируются и подадут заявку, а вы подтвердите. Если ссылка попала не туда, создайте новую: старая перестанет работать.</p>
    ${g.invite ? `<div class="addr"><span class="ellipsis" style="max-width:70%">${esc(link)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(link)}">Копировать</button></div>
    <div class="addr"><span class="ellipsis" style="max-width:70%">Код: ${esc(g.invite)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(g.invite)}">Копировать</button></div>` : '<p class="muted">Код ещё создаётся…</p>'}
    <div class="btns"><button class="btn sm alt" data-act="newInvite" ${d}>Создать новый код</button></div></div>
    <div class="card pad"><h3>Заявки на вступление</h3>${g.requests.length ? g.requests.map((q) => `<div class="row" style="margin-top:10px"><div class="grow"><b>${esc(q.name)}</b><div class="muted small">${ago(q.createdAt)}</div></div>
      <button class="btn sm ok" data-act="approve" ${d} data-u="${esc(q.id)}">Принять</button><button class="btn sm alt" data-act="deny" ${d} data-u="${esc(q.id)}">Отклонить</button></div>`).join('') : '<p class="muted small">Новых заявок нет.</p>'}</div>
    <div class="card pad"><h3>Участники</h3>${meRow}${members.map(([u, m]) => `<div class="row" style="margin-top:10px">${avatar(m)}<div class="grow"><b>${esc(m.name)}</b><div class="muted small">${g.activity[u] ? 'был(а) в сети ' + ago(g.activity[u]) : 'ещё не заходил(а)'}</div></div>
      <button class="btn sm alt" data-act="removeMember" ${d} data-u="${esc(u)}">Удалить</button></div>`).join('')}${members.length ? '' : '<p class="muted small">Пока только вы. Отправьте близким ссылку-приглашение.</p>'}</div>
    <div class="card pad"><h3>Удалить группу</h3><p class="muted small">Группа исчезнет у всех участников. Желания, обмены и подарки сохранятся: они принадлежат людям, а не группе.</p>
      <div class="btns"><button class="btn sm danger" data-act="deleteGroup" ${d}>Удалить группу</button></div></div>`;
}

// Участники группы (видны всем её участникам), «вы» — первым.
function memberList(gid) {
  const g = S.gs[gid];
  const list = Object.entries(g.members).sort(([a, x], [b, y]) => (a === uid() ? -1 : b === uid() ? 1 : (x.name || '').localeCompare(y.name || '', 'ru')));
  return `<div class="mlist">${list.map(([u, m]) => `<span class="mitem">${avatar(m)}<span>${esc(u === uid() ? 'Вы' : m.name)}${g.group?.adminUids?.includes(u) ? ' 🛡️' : ''}</span></span>`).join('')}</div>`;
}

// Мои группы: список, вступить в ещё одну, создать новую, выйти.
function viewGroups() {
  const rows = S.groupIds.map((gid) => {
    const g = S.gs[gid]; if (!g) return '';
    if (g.status === 'loading') return '<div class="card pad"><div class="muted">Загружаем группу…</div></div>';
    if (g.status !== 'member') {
      const denied = g.status === 'denied';
      return `<div class="card pad"><b>${denied ? 'Заявка отклонена' : 'Заявка отправлена'}</b><div class="muted small">${denied ? 'Попросите у администратора новый код.' : 'Ждём подтверждения администратора.'}</div>
        <div class="btns"><button class="btn sm alt" data-act="cancelReq" data-gid="${esc(gid)}">${denied ? 'Убрать' : 'Отменить заявку'}</button></div></div>`;
    }
    const admin = adminGids().includes(gid);
    const n = Object.keys(g.members).length;
    return `<div class="card pad"><div class="row"><div class="grow"><b>${esc(gnameOf(gid))}</b><div class="muted small">${n} ${plural(n, ['участник', 'участника', 'участников'])}${admin ? ' · вы администратор' : ''}</div></div></div>
      ${memberList(gid)}
      <div class="btns">${admin ? `<a class="btn sm soft" href="#/admin/${esc(gid)}">Управление</a>` : `<button class="btn sm alt" data-act="leaveGroup" data-g="${esc(gid)}">Выйти из группы</button>`}</div></div>`;
  }).join('');
  return `<div class="note">Вы можете состоять в нескольких группах: в ленте будут желания всех, с кем вы обменялись. Группы нужны только чтобы находить людей.</div>${rows}
    <div class="card pad"><h3>Вступить по коду</h3>
      <label for="jcode">Код приглашения</label><input id="jcode" type="text" value="${esc(sessionStorage.getItem('joinCode') || '')}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="вставьте код или ссылку">
      <div class="btns"><button class="btn" data-act="join">Отправить заявку</button></div></div>
    <div class="card pad"><h3>Создать новую группу</h3>
      <label for="gname">Название группы</label><input id="gname" type="text" maxlength="60" placeholder="Например: Друзья">
      <div class="btns"><button class="btn alt" data-act="createGroup">Создать группу</button></div></div>
    <div class="err" id="err">${esc(S.error)}</div>`;
}
// ---------------------------------------------------------------- превью ссылки
async function loadPreview(silent) {
  const url = safeUrl(val('f_url'));
  if (!url) { if (!silent) toast('Сначала вставьте ссылку'); return; }
  $('f_shop').value = shopOf(url) || $('f_shop').value;
  const box = $('f_prev'); if (box) box.textContent = 'Ищем фото и название…';
  try {
    const p = await api.preview(url);
    if (p?.blocked) { if (box) box.textContent = 'Магазин попросил пройти проверку на робота — фото не подтянулось. Введите название и добавьте фото вручную (скриншот или «Поделиться» картинкой).'; return; }
    if (!p || (!p.title && !p.image)) { if (box) box.textContent = 'Автоматически подтянуть не получилось — введите название и добавьте фото вручную.'; return; }
    if (p.title && !val('f_title')) $('f_title').value = p.title.slice(0, 120);
    if (p.price && !val('f_price')) $('f_price').value = String(p.price).slice(0, 40);
    if (p.image && /^data:image\//.test(p.image) && !S.form.image) {
      S.form.src = p.image;
      S.form.image = await resizeImage(p.image, 640, 0.75); // ужимаем, чтобы влезло в лимит базы
      $('f_photo').innerHTML = photoPreview(S.form.image);
    }
    if (box) box.textContent = p.demo ? 'Демо: в настоящей версии здесь подставляются фото и название товара.' : 'Готово ✓ Проверьте название и фото.';
  } catch { if (box) box.textContent = 'Не удалось получить превью — заполните вручную.'; }
}

// ---------------------------------------------------------------- действия
const acts = {
  back() { history.length > 1 ? history.back() : (location.hash = '#/feed'); },
  async demoAs(el) { auth.signInAs(el.dataset.uid); location.hash = '#/feed'; },
  async demoReset() { if (await ask('Сбросить все демо-данные?')) { demoMod.resetDemo(); auth.signOut(); location.href = location.pathname + location.search; } },
  authMode(el) { S.authMode = el.dataset.m; S.error = ''; render(true); },
  async google() { try { await auth.signInGoogle(); } catch (e) { S.error = errText(e); toast(S.error); } },
  async signout() { await auth.signOut(); location.hash = ''; },
  async verifyCheck() {
    try { const u = await auth.refreshVerification(); if (u.emailVerified) onUser(u); else { S.error = 'Почта пока не подтверждена'; render(true); } } catch (e) { S.error = errText(e); render(true); }
  },
  async verifyResend() { try { await auth.resendVerification(); toast('Письмо отправлено'); } catch (e) { toast(errText(e)); } },
  async createGroup() {
    const gn = val('gname'), cn = $('cname') ? val('cname') : (S.me?.name || '');
    if (!gn || !cn) return toast('Введите название группы и своё имя');
    try {
      const gid = await api.createGroup(uid(), gn, myProfile(cn), S.groupIds);
      if ($('gname')) $('gname').value = '';
      joined(gid); toast('Группа создана');
    } catch (e) { showErr(errText(e)); }
  },
  async join() {
    const name = $('jname') ? val('jname') : (S.me?.name || ''); let code = val('jcode');
    const m = code.match(/#\/join\/([\w-]+)/); if (m) code = m[1];
    if (!name || !code) return toast('Введите имя и код приглашения');
    try {
      const gid = await api.requestJoin(uid(), code, myProfile(name), S.groupIds);
      sessionStorage.removeItem('joinCode'); joined(gid); toast('Заявка отправлена');
    } catch (e) { showErr(errText(e)); }
  },
  async cancelReq(el) {
    const gid = el.dataset.gid;
    await run(async () => { await api.cancelRequest(gid, uid()); await dropGroup(gid, false); });
  },
  async leaveGroup(el) {
    const gid = el.dataset.g;
    if (!(await ask(`Выйти из группы «${gnameOf(gid)}»? Люди из других ваших групп останутся.`))) return;
    await run(async () => { await api.leaveGroup(gid, uid(), S.groupIds); await dropGroup(gid, false); }, 'Вы вышли из группы');
  },
  setFilter(el) { S.filter = el.dataset.g; render(true); },
  async sendLink(el) { return run(() => api.sendLink(uid(), el.dataset.u, commonGroup(el.dataset.u)), 'Запрос отправлен'); },
  async cancelLink(el) { await run(() => api.removeLink(uid(), el.dataset.u), 'Запрос отменён'); },
  async acceptLink(el) { return run(() => api.acceptLink(el.dataset.u, uid()), 'Теперь вы видите желания друг друга'); },
  async declineLink(el) { await run(() => api.declineLink(el.dataset.u, uid()), 'Запрос отклонён'); },
  async removeLink(el) {
    if (!(await ask('Прекратить обмен? Вы перестанете видеть желания друг друга.'))) return;
    const l = linkWith(el.dataset.u); const x = l.out || l.inn;
    await run(() => api.removeLink(x.from, x.to), 'Обмен прекращён');
  },

  async claim(el) {
    const { o, w, s } = el.dataset; const cur = (S.claims[o] || []).find((c) => c.id === `${w}__${uid()}`);
    await run(() => api.setClaim(o, w, uid(), cur?.status === s ? null : s));
  },
  async lock(el) {
    const { o, w, s } = el.dataset;
    return run(() => api.takeLock(o, w, uid(), s), s === 'bought' ? 'Отмечено: куплено' : 'Отмечено: вы будете дарить');
  },
  async unlock(el) { await run(() => api.dropLock(el.dataset.o, el.dataset.w), 'Отметка снята'); },
  copy(el) { copyText(el.dataset.t).then((ok) => toast(ok ? 'Скопировано' : 'Не удалось скопировать')); },

  async giftCreate(el) {
    const { o, w, shop } = el.dataset; const wish = (S.wishes[o] || []).find((x) => x.id === w);
    if (!wish) return;
    if (!(await ask(`Отправить ${nameOf(o)} уведомление, что подарок ждёт на ${shopLabel(shop)}?`))) return;
    return run(() => api.createGift(uid(), o, wish, shop), 'Уведомление отправлено');
  },
  async giftReady(el) { return run(() => api.giftReady(el.dataset.id), 'Дарителю отправлено: вы готовы получить'); },
  async giftDone(el) { return run(() => api.giftDone(el.dataset.id), 'Приятного пользования! 🎉'); },
  async giftRemove(el) { await run(() => api.removeGift(el.dataset.id)); },
  pickCode(el) { $(`code_${el.dataset.id}`)?.click(); },

  async approve(el) { const g = el.dataset.g, q = (S.gs[g]?.requests || []).find((x) => x.id === el.dataset.u); if (q) await run(() => api.approve(g, q), `${q.name} добавлен(а) в группу`); },
  async deny(el) { await run(() => api.deny(el.dataset.g, el.dataset.u), 'Заявка отклонена'); },
  async newInvite(el) { if (await ask('Старый код и ссылка перестанут работать. Создать новый?')) await run(() => api.newInvite(el.dataset.g, uid()), 'Новый код создан'); },
  async deleteGroup(el) {
    const g = el.dataset.g;
    if (!(await ask(`Удалить группу «${gnameOf(g)}» у всех участников? Отменить это нельзя.`, 'Удалить'))) return;
    await run(async () => { await api.deleteGroup(g, uid()); await dropGroup(g, false); location.hash = '#/groups'; }, 'Группа удалена');
  },
  async removeMember(el) {
    const g = el.dataset.g;
    if (await ask(`Удалить ${S.gs[g]?.members[el.dataset.u]?.name} из группы «${gnameOf(g)}»?`)) await run(() => api.removeMember(g, el.dataset.u), 'Участник удалён');
  },
  async enableNotify() {
    try { await Notification.requestPermission(); } catch { /* старый браузер */ }
    if ($('notifBox')) $('notifBox').innerHTML = notifBox();
    if (Notification.permission === 'granted') systemNotify(['Уведомления включены 🔔']);
  },
  snooze() { localStorage.setItem('remindUntil', String(Date.now() + 2 * 864e5)); render(true); },
  pickPhoto() { $('f_file').click(); },
  clearPhoto() { S.form.image = ''; S.form.src = ''; $('f_photo').innerHTML = photoPreview(''); },
  async editPhoto() {
    const src = S.form.src || S.form.image;
    if (!imgSrc(src)) return toast('Сначала выберите фото');
    const cv = await cropImage(src, { aspect: 4 / 3, outW: 800, start: 'fit', title: 'Фото желания' });
    if (!cv) return;
    S.form.src = src; S.form.image = toJpeg(cv, 440000, 0.82); $('f_photo').innerHTML = photoPreview(S.form.image);
  },
  pasteUrl: async () => {
    try { const t = await navigator.clipboard.readText(); const u = extractUrl(t); if (u) { $('f_url').value = u; $('f_shop').value = shopOf(u) || ''; loadPreview(); } else toast('В буфере нет ссылки'); }
    catch { toast('Вставьте ссылку вручную: нажмите и удерживайте поле'); }
  },
  loadPreview: () => loadPreview(false),
  async delWish(el) { if (await ask('Удалить желание?')) { await run(() => api.deleteWish(uid(), el.dataset.id), 'Удалено'); location.hash = '#/mine'; } },
  async toggleReceived(el) {
    const w = S.wishes[uid()].find((x) => x.id === el.dataset.id);
    await run(() => api.saveWish(uid(), w.id, { ...w, status: w.status === 'received' ? 'active' : 'received' }));
  },

  setEmoji(el) { S.form.avatar = el.dataset.e; S.form.photo = ''; refreshAvatarPick(); },
  setColor(el) { S.form.color = el.dataset.c; refreshAvatarPick(); },
  pickAvatar() { $('s_file').click(); },
  clearAvatar() { S.form.avatar = ''; S.form.photo = ''; S.form.photoSrc = ''; refreshAvatarPick(); },
  async editAvatar() {
    const src = S.form.photoSrc || S.form.photo;
    if (!imgSrc(src)) return toast('Сначала выберите своё фото');
    await cropAvatar(src);
  },
  async saveProfile() {
    const name = val('s_name'); if (!name) return toast('Введите имя');
    const f = S.form;
    try {
      await api.updateProfile(memberGids(), uid(), { name, avatar: f.avatar || '', color: f.color, photo: f.photo || '' });
      await api.setAddress(uid(), { ozon: val('s_ozon'), wb: val('s_wb') });
      S.form = null; toast('Сохранено'); render(true);
    } catch (e) { $('err').textContent = errText(e); }
  }
};

// Круглый редактор аватара; маленький результат, чтобы влез в лимит базы (20 000 символов).
async function cropAvatar(src) {
  const cv = await cropImage(src, { aspect: 1, round: true, outW: 128, start: 'fill', title: 'Ваш аватар' });
  if (!cv) return;
  S.form.photoSrc = src; S.form.photo = toJpeg(cv, 19000, 0.85);
  refreshAvatarPick();
}

function refreshAvatarPick() {
  const f = S.form;
  $('s_prev').innerHTML = avatar({ ...S.me, name: val('s_name') || S.me.name, avatar: f.avatar, color: f.color, photo: f.photo }, true);
  document.querySelectorAll('#s_emojis button').forEach((b) => b.classList.toggle('on', b.dataset.e === f.avatar && !f.photo));
  document.querySelectorAll('.pick.colors button').forEach((b) => b.classList.toggle('on', b.dataset.c === f.color));
}

// Моя «визитка», которую увидят в группах.
function myProfile(name) {
  const m = S.me || {};
  return { name, avatar: m.avatar || '', color: m.color || '', photo: m.photo || '' };
}
// После создания группы или заявки: начинаем следить за новой группой без перезагрузки.
function joined(gid) {
  if (!S.groupIds.includes(gid)) S.groupIds = [...S.groupIds, gid];
  watchGroupState(gid);
  if (S.state === 'nogroup') S.state = 'loading';
  location.hash = S.groupIds.length === 1 ? '#/feed' : '#/groups';
  render(true);
}
// Показать ошибку, не перерисовывая форму (иначе набранное пропадёт).
function showErr(msg) {
  S.error = msg;
  const el = $('err'); if (el) el.textContent = msg;
  toast(msg);
}

// Своё окно подтверждения (системный confirm() в некоторых браузерах, например во встроенном, сразу отвечает «Отмена»).
function ask(text, okLabel = 'Да') {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal card pad" role="dialog" aria-modal="true"><p>${esc(text)}</p>
      <div class="btns"><button class="btn" data-r="1">${esc(okLabel)}</button><button class="btn alt" data-r="0">Отмена</button></div></div>`;
    const done = (v) => { bg.remove(); resolve(v); };
    bg.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); else if (e.target === bg) done(false); });
    document.body.appendChild(bg);
    bg.querySelector('.btn').focus();
  });
}
async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; } catch (e) { toast(errText(e)); return false; }
}

// ---------------------------------------------------------------- события
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
  const fn = acts[el.dataset.act];
  if (!fn) return;
  e.preventDefault?.(); if (el.tagName === 'A' && el.getAttribute('href') && el.getAttribute('href') !== '#') return;
  const fx = CELEBRATE[el.dataset.act];
  const rect = fx && el.getBoundingClientRect();
  const res = fn(el);
  if (fx) Promise.resolve(res).then((ok) => { if (ok) celebrate(el, rect, fx); });
});

// Небольшой «салют» после важных действий: несколько значков разлетаются от кнопки.
const CELEBRATE = { sendLink: '✨', acceptLink: '🤝', giftCreate: '🎁', giftReady: '📦', giftDone: '🎉', lock: '✨' };
function celebrate(el, rect, emoji) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (el.isConnected) { el.classList.remove('done-pop'); void el.offsetWidth; el.classList.add('done-pop'); }
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  for (let i = 0; i < 7; i++) {
    const s = document.createElement('span');
    const a = (Math.PI * 2 * i) / 7 - Math.PI / 2, r = 38 + Math.random() * 18;
    s.className = 'burst'; s.textContent = i % 2 ? '✨' : emoji;
    s.style.cssText = `left:${x}px;top:${y}px;--dx:${Math.cos(a) * r}px;--dy:${Math.sin(a) * r}px`;
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 750);
  }
}

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset?.demoUser !== undefined) { if (t.value) { auth.signInAs(t.value); location.hash = '#/feed'; } else auth.signOut(); return; }
  if (t.id === 's_theme') { window.setThemePref(t.value); return; }
  try {
    if (t.id === 'f_file' && t.files[0]) {
      S.form.src = await resizeImage(t.files[0], 1600, 0.9); // оригинал для редактора
      S.form.image = await resizeImage(S.form.src, 640, 0.75); $('f_photo').innerHTML = photoPreview(S.form.image); t.value = '';
    } else if (t.id === 's_file' && t.files[0]) {
      const src = await resizeImage(t.files[0], 1200, 0.9); t.value = '';
      await cropAvatar(src);
    }
    else if (t.dataset?.file === 'code' && t.files[0]) {
      const img = await resizeImage(t.files[0], 1000, 0.8);
      await run(() => api.giftCode(t.dataset.id, img), 'Код отправлен');
    }
  } catch (err) { toast(errText(err)); }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form]'); if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  S.error = '';
  try {
    if (kind === 'signin') await auth.signIn(val('email'), $('pw').value);
    else if (kind === 'signup') await auth.signUp(val('email'), $('pw').value);
    else if (kind === 'reset') { await auth.resetPassword(val('email')); toast('Если такая почта есть, мы отправили письмо'); S.authMode = 'signin'; render(true); }
    else if (kind === 'wish') {
      const r = route();
      const url = safeUrl(val('f_url'));
      await api.saveWish(uid(), r.name === 'edit' ? r.a : null, {
        title: val('f_title'), note: val('f_note'), price: val('f_price'), shop: val('f_shop'), url, image: S.form.image,
        status: (S.wishes[uid()] || []).find((w) => w.id === r.a)?.status || 'active'
      });
      S.form = null; toast('Сохранено'); location.hash = '#/mine';
    }
  } catch (err) { S.error = errText(err); const el = $('err'); if (el) el.textContent = S.error; toast(S.error); }
});

boot();








