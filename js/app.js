import { CONFIG } from './config.js';
import { cropImage } from './cropper.js';
import { createApi } from './api.js';
import { guideBody, ABOUT, GUIDE_SEEN } from './guide.js';
import { enablePush, disablePush, pushActive, pushConfigured } from './push.js';
import { esc, safeUrl, extractUrl, shopOf, SHOP_NAMES, resizeImage, makeThumb, encodeImage, PHOTO_SIDE, PHOTO_MAX, ago, copyText, plural, COLORS, COLOR_NAMES, EMOJIS, trapFocus } from './util.js';

const $app = document.getElementById('app');
const NAME = CONFIG.appName;

// ---------------------------------------------------------------- состояние
// Группы нужны для поиска людей. Желания принадлежат человеку и открываются личным обменом.
// gs[gid] = { status: loading|member|pending|denied, group, me, members, requests, invite, activity, unsubs }
const S = {
  state: 'loading',      // loading | auth | nogroup | pending | app
  user: null, groupIds: [], gs: {}, dir: {}, me: null, filter: 'all',
  linksFrom: [], linksTo: [], wishes: {}, claims: {}, addr: {}, myAddr: null,
  giftsTo: [], giftsFrom: [], giftsCo: [], ginvTo: [], ginvBy: [], thanks: {}, info: {},   // info[uid] — {birthday:'ММ-ДД'}; thanks[uid] — спасибо, которые сказали этому человеку
  authMode: 'signin', form: null, error: '',
  q: '', qp: '', mineTab: 'active', alertTab: 'all'   // поиск в ленте и среди людей; вкладки «Желания» и «События»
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
  'auth/network-request-failed': 'Нет связи с сервером входа. Проверьте связь: wishme-list.github.io/wishme/check.html', 'bad-code': 'Код приглашения не найден — проверьте, что скопировали его целиком',
  'permission-denied': 'Нет доступа к этому действию', 'already-exists': 'Уже занято кем-то другим'
}[e?.code] || e?.message || 'Что-то пошло не так') + (e?.code === 'permission-denied' && e?.where ? ' (' + e.where + ')' : '');

// ---------------------------------------------------------------- загрузка
// Заставка с анимацией (index.html): держим, пока анимация не проиграет один раз, даже если данные пришли быстрее.
// Даём заставке доиграть: крышка открывается и закрывается примерно за 2 секунды.
const splashPlayed = new Promise((res) => setTimeout(res, matchMedia('(prefers-reduced-motion: reduce)').matches ? 600 : 2300));
let splashGone = false;
function hideSplash(now = false) {
  if (splashGone) return;
  splashGone = true;
  (now ? Promise.resolve() : splashPlayed).then(() => {
    const el = splash; if (!el) return;
    el.classList.add('off'); setTimeout(() => el.remove(), 350);
  });
}

async function boot() {
  const demo = !CONFIG.firebase || new URLSearchParams(location.search).has('demo');
  try {
    if (demo) {
      demoMod = await import('./store-demo.js');
      store = demoMod.createDemoStore();
      auth = demoMod.createDemoAuth(new Set());
    } else {
      const m = await import('./store-firebase.js');
      ({ store, auth } = await m.createFirebaseBackend(CONFIG.firebase, { emulator: CONFIG.emulator, proxyHost: CONFIG.proxyHost }));
    }
  } catch (e) {
    hideSplash(true);
    $app.innerHTML = `<div class="center"><h2>Не удалось запустить</h2><p class="muted">${esc(e.message)}</p></div>`; return;
  }
  api = createApi(store, auth, CONFIG);
  captureShare();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
  { const from = sessionStorage.getItem('wm-upd-from'); if (from) { sessionStorage.removeItem('wm-upd-from'); setTimeout(() => toast(from === CONFIG.version ? `У вас последняя версия: ${CONFIG.version}` : `Приложение обновлено: версия ${CONFIG.version}`), 600); } }
  auth.onChange(onUser);
}

// В поле «Ссылка» попал текст (вставили вручную или кнопкой): оставляем только ссылку,
// название товара из того же текста — в «Что хотите?», магазин определяем сами. true — ссылка нашлась.
function fillUrl(text) {
  const u = safeUrl(extractUrl(text));
  if (!u || !$('f_url')) return false;
  $('f_url').value = u; $('f_shop').value = shopOf(u) || '';
  const name = shareTitle(text, u);
  if (name && !val('f_title')) $('f_title').value = name;
  loadPreview(true);
  return true;
}

// Название товара из текста «Поделиться»: всё, кроме ссылки, без хвостов вроде «купить на Ozon».
function shareTitle(text, url) {
  let s = String(text || '').replace(url || '\u0000', ' ').replace(url ? url.replace(/^https?:\/\//, '') : '\u0000', ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(смотри(те)?|посмотри(те)?|look)[:!,.\s-]*/i, '')
    .replace(/[\s,.:;—–-]*(купить|заказать)?\s*(на|в)?\s*(ozon|озон|wildberries|вайлдберриз|wb|яндекс\s*маркет)[\s.!]*$/i, '')
    .replace(/^[«"']|[»"':,.;—–-]+$/g, '').trim();
  return s.length > 120 ? s.slice(0, 120) : s;
}

// Android: «Поделиться» из магазина попадает сюда параметрами адреса.
function captureShare() {
  const q = new URLSearchParams(location.search);
  const text = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  const url = extractUrl(text);
  if (url || q.get('title')) {
    const title = shareTitle(q.get('title') || q.get('text') || '', url);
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
  for (const k of Object.keys(fresh)) delete fresh[k];
  sweeping.clear(); migrating.clear(); imgCache.clear(); imgPending.clear();
  Object.values(S.gs).forEach((g) => g.unsubs.forEach((f) => { try { f(); } catch { /* ok */ } }));
  Object.assign(S, { loaded: new Set(), groupIds: [], gs: {}, dir: {}, me: null, filter: 'all', linksFrom: [], linksTo: [], wishes: {}, claims: {}, addr: {},
    myAddr: null, giftsTo: [], giftsFrom: [], giftsCo: [], ginvTo: [], ginvBy: [], thanks: {}, info: {}, form: null, error: '' });
}

async function onUser(user) {
  teardown(); S.user = user; lastKey = '';
  if (!user) { S.state = 'auth'; return render(); }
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
  on(api.watchWishes(me, (w, meta) => { S.wishes[me] = w; migrateWishes(w, meta); render(); }));
  on(api.watchAddress(me, (a) => { S.myAddr = a || {}; render(); }));
  on(api.watchGiftsTo(me, (g, meta) => { S.giftsTo = g; S.loaded.add('giftsTo'); giftsFresh.to = !meta?.fromCache && !meta?.error; sweepGifts(); render(); }));
  on(api.watchGiftsFrom(me, (g, meta) => { S.giftsFrom = g; S.loaded.add('giftsFrom'); giftsFresh.from = !meta?.fromCache && !meta?.error; sweepGifts(); render(); }));
  on(api.watchGiftsCo(me, (g) => { S.giftsCo = g; render(); }));
  on(api.watchGInvitesTo(me, (l) => { S.ginvTo = l; render(); }));
  on(api.watchGInvitesBy(me, (l) => { S.ginvBy = l; render(); }));
  on(api.watchThanks(me, (t) => { S.thanks[me] = t; render(); }));
  on(api.watchInfo(me, (i) => { S.info[me] = i || {}; render(); }));
  bdSig = '';
  startPush();   // токен устройства живёт не вечно: при каждом входе обновляем запись
}
// Дни рождения друзей уходят Worker'у (только для напоминаний мне самому): список меняется редко, шлём не чаще раза в 3 секунды и только при изменении.
let bdSig = '', bdTimer = 0;
function scheduleBdSync() {
  if (demoMod || !pushConfigured(CONFIG.push) || !pushActive(uid())) return;
  clearTimeout(bdTimer);
  bdTimer = setTimeout(() => {
    const list = Object.keys(S.info).filter((u) => u !== uid() && visible(u) && /^\d\d-\d\d$/.test(S.info[u]?.birthday || ''))
      .map((u) => ({ u, n: nameOf(u), d: S.info[u].birthday })).sort((a, b) => a.u.localeCompare(b.u));
    const sig = JSON.stringify(list);
    if (sig === bdSig) return;
    api.pushCall('/birthdays', { list }).then(() => { bdSig = sig; }).catch(() => {});
  }, 3000);
}
// Push: только настоящий режим, ключ в config.js и уже выданное разрешение. Тихо, без ошибок на экран, если не вышло.
let pushError = '';   // причина последней неудачи: показываем на экране, чтобы с телефона было видно, что пошло не так
async function startPush(loud) {
  if (demoMod || !pushConfigured(CONFIG.push)) return;
  try {
    if (loud) toast('Включаю push…');
    // Браузер может молчать бесконечно (service worker не готов, служба push недоступна) — ждём не дольше 20 секунд.
    const late = new Promise((_, no) => setTimeout(() => no(new Error('нет ответа за 20 секунд')), 20000));
    const ok = await Promise.race([enablePush(api, uid(), CONFIG.push, S.me?.name || ''), late]);
    pushError = ok ? '' : 'этот браузер не поддерживает push';
    if (ok) { bdSig = ''; scheduleBdSync(); }
    if (loud) toast(ok ? 'Push включены' : 'Не удалось включить push');
  } catch (e) {
    console.warn('push', e);
    pushError = `${e?.name || 'Ошибка'}: ${e?.message || e}`;
    if (loud) toast('Не удалось включить push');
  }
  const box = $('notifBox');
  if (box) box.innerHTML = notifBox();
}

// ---- «Спасибо»: сколько раз человеку сказали, было ли оно за конкретный подарок, какие карточки я скрыл
const thanksOf = (u) => S.thanks[u] || [];
const isThanked = (g) => thanksOf(g.from).some((t) => t.id === g.id);
// Складчина. Подарок «от всех»: дарят покупатель (from) и все, кто скидывался (co).
const giversOf = (g) => [g.from, ...(Array.isArray(g.co) ? g.co : [])];
const namesList = (us) => { const n = us.map((u) => nameOf(u)); return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} и ${n[n.length - 1]}`; };
const inPool = (owner, wishId, u = uid()) => (S.claims[owner] || []).some((c) => c.id === `${wishId}__${u}` && c.status === 'pool');
const poolMates = (owner, wishId) => (S.claims[owner] || []).filter((c) => c.wishId === wishId && c.kind === 'claim' && c.status === 'pool' && c.by !== uid()).map((c) => c.by);
// Покупает ли «замок» участник складчины (тогда подарок от всех).
const poolBuyer = (owner, wishId) => { const l = (S.claims[owner] || []).find((c) => c.wishId === wishId && c.kind === 'lock'); return l && inPool(owner, wishId, l.by) ? l : null; };
const HID_KEY = 'wishme-hidden-gifts';
const hiddenGifts = () => { try { return JSON.parse(localStorage.getItem(HID_KEY) || '[]'); } catch { return []; } };
const isHidden = (id) => hiddenGifts().includes(id);
const heart = (u) => `<span class="chip heart" title="Сколько раз сказали спасибо">❤️ Спасибо · ${thanksOf(u).length}</span>`;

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
  if (!S.user) return;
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
    if (!want.includes(u)) { subs.forEach((f) => f()); peopleSubs.delete(u); delete S.wishes[u]; delete S.claims[u]; delete S.addr[u]; delete S.thanks[u]; delete S.info[u]; delete fresh[u]; }
  }
  for (const u of want) {
    if (peopleSubs.has(u)) continue;
    peopleSubs.set(u, [
      api.watchWishes(u, (w, meta) => { S.wishes[u] = w; hiddenWishes[u] = meta?.hidden || []; markFresh(u, 'w', meta); sweepClaims(u); render(); }),
      api.watchClaims(u, (c, meta) => { S.claims[u] = c; markFresh(u, 'c', meta); sweepClaims(u); render(); }),
      api.watchAddress(u, (a) => { S.addr[u] = a || {}; render(); }),
      api.watchThanks(u, (t) => { S.thanks[u] = t; render(); }),
      api.watchInfo(u, (i) => { S.info[u] = i || {}; scheduleBdSync(); render(); })
    ]);
  }
}

// Уборка моих отметок «присматриваюсь / скидываемся / буду дарить», когда желание удалили или оно уже исполнено.
// Владелец не может читать и удалять чужие отметки (так задумано), поэтому чистит сам автор отметки.
// Чистим только по полным данным с сервера: из кэша или при ошибке список желаний может быть неполным.
// Отметка «куплено» остаётся как история, пока желание не удалено.
const fresh = {};
const hiddenWishes = {};
const sweeping = new Set();
function markFresh(u, k, meta) { (fresh[u] ||= {})[k] = !meta?.fromCache && !meta?.error; }
// ---- Уборка подарков. Сервера нет (тариф Spark), поэтому каждый участник убирает то, что может удалить сам.
// Сроки: «done» — 30 дней после получения (после спасибо/14 дней правила и так разрешают); «sent» без движения — 90 дней;
// «ready» — 45 дней с момента «готов получить» (код пункта выдачи к тому времени давно протух). Уборка идёт после свежей загрузки с сервера.
const DAY = 864e5;
const giftsFresh = { to: false, from: false };
const giftSweeping = new Set();
function giftStale(g, t = Date.now()) {
  if (g.status === 'done') return t - (g.doneAt || g.createdAt || t) > 30 * DAY;
  if (g.status === 'ready') return t - (g.readyAt || g.createdAt || t) > 45 * DAY;
  return t - (g.createdAt || t) > 90 * DAY;
}
function sweepGifts() {
  if (!giftsFresh.to || !giftsFresh.from) return;
  for (const g of [...S.giftsTo, ...S.giftsFrom]) {
    if (!giftStale(g) || giftSweeping.has(g.id)) continue;
    giftSweeping.add(g.id);
    api.removeGift(g.id).catch(() => giftSweeping.delete(g.id));
  }
}
function sweepClaims(u) {
  const f = fresh[u];
  if (!f?.w || !f?.c || !visible(u) || !S.wishes[u] || !S.claims[u]) return;
  for (const c of S.claims[u]) {
    if (c.by !== uid() || c.kind === 'own' || hiddenWishes[u]?.includes(c.wishId)) continue;   // «свой подарок» не привязан к желанию: убирает только сам даритель
    const w = S.wishes[u].find((x) => x.id === c.wishId);
    // «Передумал(а)» нужно только чтобы остальные узнали; через 30 дней убираем.
    const stale = !w || (w.status === 'received' && !(c.kind === 'lock' && c.status === 'bought'))
      || (c.status === 'out' && Date.now() - (c.outAt || 0) > 30 * DAY);
    const key = `${u}/${c.id}`;
    if (!stale || sweeping.has(key)) continue;
    sweeping.add(key);
    const job = c.kind === 'lock' ? api.dropLock(u, c.wishId) : api.setClaim(u, c.wishId, uid(), null);
    job.then(() => toast(`${w ? `«${w.title}» уже получено` : 'Одно из желаний удалено'} — ваша отметка снята`))
      .catch(() => {}).finally(() => sweeping.delete(key));
  }
}

function linkWith(u) {
  const out = S.linksFrom.find((l) => l.to === u);
  const inn = S.linksTo.find((l) => l.from === u);
  if (out?.status === 'active') return { state: 'active', out };
  if (inn?.status === 'active') return { state: 'active', inn };
  if (inn?.status === 'pending') return { state: 'incoming', inn };
  // «Отклонён» отправителю не показываем; через 30 дней можно тихо отправить запрос снова.
  if (out && out.status === 'declined' && Date.now() > (out.declinedAt || out.createdAt || 0) + 30 * 864e5) return { state: 'retry', out };
  if (out && out.status !== 'active') return { state: 'sent', out };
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
const guideSeen = () => { try { return !!localStorage.getItem(GUIDE_SEEN); } catch { return true; } };
// Инструкция доступна и до входа (по ссылке с экрана входа).
function viewGuideOut() {
  document.title = `Как это работает · ${NAME}`;
  return `<header class="top"><div class="row"><button class="back" data-act="guideDone" aria-label="Назад">←</button><h1>Как это работает</h1></div></header><main>${guideBody({ done: '<button class="btn block" data-act="guideDone">Понятно</button>' })}</main>`;
}
const guideLink = '<div class="center" style="padding:12px 0 0"><a href="#/guide">Что такое WishMe и как это работает</a></div>';
const FORMS = new Set(['auth', 'nogroup', 'add', 'edit', 'own', 'settings']);
function render(force = false) {
  if (queued && !force) return;
  queued = true;
  // setTimeout, а не requestAnimationFrame: в фоновой вкладке rAF «замирает» и экран не обновится.
  setTimeout(() => { queued = false; draw(force); }, 0);
}
window.addEventListener('hashchange', () => render(true));

function draw(force) {
  const r = route();
  // Один раз, при первом открытии ленты, показываем инструкцию. Отмечаем «показана» сразу: иначе «назад»
  // (кнопка сверху или жест телефона) возвращает в ленту, а та снова открывает инструкцию.
  if (S.state === 'app' && r.name === 'feed' && !guideSeen()) {
    try { localStorage.setItem(GUIDE_SEEN, '1'); } catch { /* ok */ }
    location.hash = '#/guide'; return;
  }
  const screen = S.state === 'app' || r.name === 'guide' ? r.name : S.state;
  const key = [S.state, S.authMode, screen, r.a, r.b].join('|');
  if (!force && key === lastKey && FORMS.has(screen)) return;
  const same = key === lastKey;
  lastKey = key;
  let html = '';
  if (S.state === 'loading') html = '<p class="boot">Загрузка…</p>';
  else if (r.name === 'guide' && S.state !== 'app') html = viewGuideOut();
  else if (S.state === 'auth') html = viewAuth();
  else if (S.state === 'nogroup') html = viewNoGroup();
  else if (S.state === 'pending') html = viewPending();
  else html = viewApp(r);
  syncBday(r);
  syncFestive();
  patch($app, demoBar() + html, same);
  if (S.state !== 'loading') hideSplash();
  if (!same) {
    window.scrollTo(0, 0);
    // Новый экран: переводим фокус на его начало, чтобы скринридер объявил новую страницу, а Tab шёл с её начала.
    const main = $app.querySelector('main');
    if (main) { main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: true }); }
  }
  if (S.state === 'app' && r.name === 'add') initAddForm(r);
  if (S.state === 'app' && r.name === 'edit') ensureFormImage(r);
  if (S.state === 'app' && r.name === 'wish') { const w = (S.wishes[r.a] || []).find((x) => x.id === r.b); if (w) loadFullImage(r.a, w); }
  if (S.state === 'app' && r.name === 'feed') watchFeedImages(); else feedIO?.disconnect();
  if ($('s_theme')) $('s_theme').value = window.getThemePref();
  if (S.state === 'app') checkEvents();
}

// ---------------------------------------------------------------- праздники и «передумал(а) скидываться»
// «Сегодня»: для проверки можно подменить дату (localStorage 'wishme-today' = ГГГГ-ММ-ДД).
const TODAY = () => { try { const o = localStorage.getItem('wishme-today'); if (/^\d{4}-\d\d-\d\d$/.test(o || '')) return new Date(o + 'T12:00:00'); } catch { /* ok */ } return new Date(); };
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const bdText = (mmdd) => { const [m, d] = String(mmdd).split('-').map(Number); return `${d} ${MONTHS[m - 1] || ''}`; };
// Сколько дней до ближайшего дня рождения «ММ-ДД» (0 — сегодня).
function bdDays(mmdd) {
  const t = TODAY(), y = t.getFullYear(), [m, d] = mmdd.split('-').map(Number);
  const t0 = new Date(y, t.getMonth(), t.getDate(), 12);
  let b = new Date(y, m - 1, d, 12);
  if (b < t0) b = new Date(y + 1, m - 1, d, 12);
  return Math.round((b - t0) / 864e5);
}
// Праздники для «Событий»: дни рождения друзей (с кем обмен), за 7 дней и до самого дня; уведомления — три раза: за неделю, за день, в день.
// Своё день рождения не показываем. Новый год — одно событие с 15 по 31 декабря.
function holidayEvents() {
  const out = [], t = TODAY();
  for (const u of Object.keys(S.info)) {
    if (u === uid() || !visible(u)) continue;
    const bd = S.info[u]?.birthday; if (!/^\d\d-\d\d$/.test(bd || '')) continue;
    const n = bdDays(bd); if (n > 7) continue;
    const stage = n === 0 ? 0 : n <= 1 ? 1 : 7;
    const year = new Date(t.getTime() + n * 864e5).getFullYear();
    out.push({ kind: 'bd', id: `bd:${u}:${year}:${stage}`, u, n, stage, bd });
  }
  if (t.getMonth() === 11 && t.getDate() >= 15) out.push({ kind: 'ny', id: `ny:${t.getFullYear()}` });
  return out.sort((a, b) => (a.n ?? 99) - (b.n ?? 99));
}
// Кто передумал скидываться: уведомляем тех, кто сам уже назвал сумму (и вошёл раньше ухода).
function poolOutEvents() {
  const out = [];
  for (const u of Object.keys(S.claims)) {
    if (u === uid()) continue;
    const cs = S.claims[u] || [];
    for (const c of cs) {
      if (c.kind !== 'claim' || c.status !== 'out' || c.by === uid() || !c.outAt || !(c.amount > 0)) continue;
      const mine = cs.find((x) => x.id === `${c.wishId}__${uid()}`);
      if (!mine || mine.status !== 'pool' || !(mine.amount > 0) || (mine.createdAt || 0) > c.outAt) continue;
      const w = (S.wishes[u] || []).find((x) => x.id === c.wishId); if (!w) continue;
      out.push({ id: `po:${u}:${c.id}:${c.outAt}`, u, w, by: c.by, at: c.outAt });
    }
  }
  return out;
}

// ---------------------------------------------------------------- уведомления о событиях
// Новые события: внутри приложения — всплывающая подсказка, в фоне — системное уведомление.
// Что уже показали, помним в браузере, чтобы не повторять.
function currentEvents() {
  const ev = [];
  for (const l of S.linksTo) if (l.status === 'pending') ev.push([`l:${l.from}:${l.createdAt}`, `${nameOf(l.from)} хочет обменяться желаниями`]);
  for (const l of S.linksFrom) if (l.status === 'active') ev.push([`la:${l.to}:${l.createdAt}`, `${nameOf(l.to)} принял(а) обмен желаниями`]);
  for (const i of myGInvites()) ev.push([`gi:${i.id}:${i.createdAt}`, `👥 ${i.byName} приглашает вас в группу «${i.groupName}»`]);
  for (const q of allRequests()) ev.push([`rq:${q.gid}:${q.id}:${q.createdAt}`, `${q.name} хочет вступить в «${gnameOf(q.gid)}»`]);
  for (const g of S.giftsTo) {
    if (g.status === 'sent' && !g.unreadyAt) ev.push([`gs:${g.id}`, `🎁 ${namesList(giversOf(g))} ${g.co?.length ? 'прислали' : 'прислал(а)'} вам подарок «${g.wishTitle}»`]);
    if (g.status === 'ready' && g.codeImage) ev.push([`gc:${g.id}:${g.codeAt || 0}`, `🎁 ${nameOf(g.from)} прислал(а) код получения «${g.wishTitle}»`]);
  }
  for (const g of S.giftsFrom) {
    if (g.status === 'ready' && !g.codeImage) ev.push([`gr:${g.id}:${g.readyAt || 0}`, `${nameOf(g.to)} готов(а) получить «${g.wishTitle}»: приложите код`]);
    if (g.status === 'sent' && g.unreadyAt) ev.push([`gu:${g.id}:${g.unreadyAt}`, `${nameOf(g.to)} пока не может забрать «${g.wishTitle}»`]);
    if (g.status === 'done' && isThanked(g)) ev.push([`th:${g.id}`, `❤️ ${nameOf(g.to)} сказал(а) спасибо за «${g.wishTitle}»`]);
    if (g.status === 'done') ev.push([`gd:${g.id}`, `🎉 ${nameOf(g.to)} получил(а) ваш подарок «${g.wishTitle}»`]);
  }
  for (const g of S.giftsCo) {
    ev.push([`gco:${g.id}`, `🎁 ${nameOf(g.from)} подарил(а) «${g.wishTitle}» от всех, кто скидывался`]);
    if (g.status === 'done') ev.push([`gcd:${g.id}`, `🎉 ${nameOf(g.to)} получил(а) «${g.wishTitle}», на который вы скидывались`]);
    if (thanksOf(uid()).some((t) => t.id === g.id)) ev.push([`gct:${g.id}`, `❤️ ${nameOf(g.to)} сказал(а) спасибо за «${g.wishTitle}»`]);
  }
  for (const e of poolOutEvents()) ev.push([e.id, `🤝 ${nameOf(e.by)} передумал(а) скидываться на «${e.w.title}»`]);
  for (const e of holidayEvents()) {
    if (e.kind === 'ny') ev.push([e.id, '🎄 Скоро Новый год! Загляните в желания друзей — самое время выбрать подарки']);
    else ev.push([e.id, e.stage === 0 ? `🎂 Сегодня день рождения у ${nameOf(e.u)}!` : e.stage === 1 ? `🎂 Завтра день рождения у ${nameOf(e.u)}` : `🎂 Через неделю день рождения у ${nameOf(e.u)} (${bdText(S.info[e.u].birthday)})`]);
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
  if (document.visibilityState === 'visible') { toast(text.join('\n')); playSound('trill'); }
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
    <select data-demo-user aria-label="Войти как"><option value="">— выйти —</option>${opts}</select>
    <button data-act="demoReset">Сбросить демо</button></div>`;
}

// ---------------------------------------------------------------- значки и бренд
// Линейные иконки: контур графитовый (currentColor), акцент жёлтый (.ac).
const ICON = {
  feed: '<path d="M8 21 24 8l16 13v16a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4Z"/><circle class="ac" cx="24" cy="28" r="3.8"/>',
  people: '<circle cx="19" cy="15" r="7"/><path d="M6 41v-2a10 10 0 0 1 10-10h6a10 10 0 0 1 10 10v2Z"/><circle cx="36" cy="20" r="4.5"/><path d="M33 35h4a6 6 0 0 1 6 6"/>',
  mine: '<rect x="5" y="18" width="38" height="8" rx="3"/><path d="M9 26v11a4 4 0 0 0 4 4h22a4 4 0 0 0 4-4V26"/><path d="M24 18c-7 0-10-9-5-9 4 0 5 5 5 9 0-4 1-9 5-9 5 0 2 9-5 9Z"/><path class="ac" d="M24 38l-5.3-5.4a3.2 3.2 0 0 1 5.3-3.3 3.2 3.2 0 0 1 5.3 3.3Z"/>',
  alerts: '<path d="M24 6c-8 0-13 6-13 14v7c0 3-2 5-5 7h36c-3-2-5-4-5-7v-7c0-8-5-14-13-14Z"/><path d="M19 41a5 5 0 0 0 10 0"/><circle class="ac" cx="24" cy="6" r="2.6"/>',
  settings: '<circle cx="24" cy="16" r="8"/><path d="M8 42v-1a12 12 0 0 1 12-12h8a12 12 0 0 1 12 12v1Z"/><circle class="ac" cx="24" cy="36" r="2.6"/>'
};
// Логотип: подарок с сердцем и искрами + «WishMe».
// Новогодний сезон: оформление с 10 декабря по 14 января, пометка «Под ёлку» — только до 1 января.
// День рождения сегодня (по дате телефона): профиль становится праздничным, приветствие — поздравлением.
const mmddOf = (t) => String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
const bdToday = (u) => !!u && S.info[u]?.birthday === mmddOf(TODAY());
// На чьей странице праздник: чужой профиль (если желания видны) или «Мои желания» в свой день рождения.
function bdPage(r) {
  if (S.state !== 'app') return null;
  if (r.name === 'person' && visible(r.a) && bdToday(r.a)) return r.a;
  if (r.name === 'mine' && bdToday(uid())) return uid();
  return null;
}
function syncBday(r) {
  const on = !!bdPage(r);
  document.documentElement.classList.toggle('bday', on);
  let box = $('confetti');
  if (!on) { box?.remove(); return; }
  if (box) return;
  box = document.createElement('div'); box.id = 'confetti'; box.setAttribute('aria-hidden', 'true');
  const colors = ['#fcc05c', '#f5a524', '#a970ff', '#7c4dff', '#ffd98a'];
  for (let i = 0; i < 22; i++) {
    const s = document.createElement('i'), dur = 7 + Math.random() * 8;
    s.style.cssText = `left:${Math.round((i + Math.random()) * 100 / 22)}%;background:${colors[i % colors.length]};animation-duration:${dur}s;animation-delay:-${(Math.random() * dur).toFixed(1)}s;--r:${Math.round(Math.random() * 360)}deg`;
    box.appendChild(s);
  }
  document.body.appendChild(box);
}
const CROWN = '<svg class="crown" viewBox="0 0 64 44" aria-hidden="true"><path d="M6 36 3 10l15 12L32 3l14 19 15-12-3 26Z" fill="#fcc05c" stroke="#b97a0e" stroke-width="2.5" stroke-linejoin="round"/><rect x="6" y="35" width="52" height="7" rx="3" fill="#f5a524" stroke="#b97a0e" stroke-width="2.5"/><circle cx="3" cy="10" r="3.5" fill="#ffe7a8"/><circle cx="32" cy="3" r="3.5" fill="#ffe7a8"/><circle cx="61" cy="10" r="3.5" fill="#ffe7a8"/></svg>';
// Шапка профиля: в день рождения — золотая рамка, корона и поздравление.
function profileHead(u, m, stats, chips) {
  const bd = bdToday(u);
  // Живые огоньки поверх нарисованных свечей торта (картинка — фон карточки, см. .bdcard::after в styles.css)
  const flames = bd ? '<span class="flames" aria-hidden="true"><i></i><i></i><i></i></span>' : '';
  return `<div class="card pad row${bd ? ' bdcard' : ''}">${flames}<span class="avwrap">${bd ? CROWN : ''}${avatar(m, true)}</span><div><h2>${esc(m?.name || '')}</h2><div class="muted small">${stats}</div>
    ${bd ? `<div class="bdline">🎂 ${u === uid() ? 'С днём рождения! Пусть сбудутся все желания' : 'Сегодня день рождения!'}</div>` : ''}<div class="chips" style="margin-top:6px">${chips}</div></div></div>`;
}
const festive = (t = TODAY()) => (t.getMonth() === 11 && t.getDate() >= 10) || (t.getMonth() === 0 && t.getDate() <= 14);
const treeOpen = (t = TODAY()) => t.getMonth() === 11 && t.getDate() >= 10;
// В w.ny лежит год, на который просили: на следующий декабрь старая пометка не всплывёт.
const underTree = (w) => treeOpen() && w.status !== 'received' && w.ny === TODAY().getFullYear();
const treeTag = (w) => (underTree(w) ? '<span class="treetag">🎄 Под ёлку</span>' : '');
// Шапка Санты на логотипе (вместо бантика) в сезон.
const HAT = '<path d="M12 20C14 6 29 2 38 11L33 20Z" fill="#d64b4b" stroke="none"/><rect x="10" y="17" width="27" height="6" rx="3" fill="#fff" stroke="none"/><circle cx="39" cy="12" r="4" fill="#fff" stroke="none"/>';
const BOW = '<path d="M23 20c-7 0-10-9-5-9 4 0 5 5 5 9 0-4 1-9 5-9 5 0 2 9-5 9Z"/>';
// Редкий снег поверх страницы: нажатиям не мешает, при «уменьшить движение» скрыт стилями.
function syncFestive() {
  const on = festive() && !document.documentElement.classList.contains('bday');
  document.documentElement.classList.toggle('festive', on);
  let box = $('snow');
  if (!on) { box?.remove(); return; }
  if (box) return;
  box = document.createElement('div'); box.id = 'snow'; box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 18; i++) {
    const s = document.createElement('i'), size = 3 + Math.random() * 3, dur = 9 + Math.random() * 9;
    s.style.cssText = `left:${Math.round((i + Math.random()) * 100 / 18)}%;width:${size}px;height:${size}px;opacity:${(0.35 + Math.random() * 0.4).toFixed(2)};animation-duration:${dur}s;animation-delay:-${Math.random() * dur}s`;
    box.appendChild(s);
  }
  document.body.appendChild(box);
}
const brand = (xl = false) => `<span class="brand${xl ? ' xl' : ''}"><svg viewBox="0 0 56 48" aria-hidden="true"><g transform="rotate(-7 24 30)"><rect x="5" y="20" width="36" height="8" rx="3"/><path d="M9 28v10a4 4 0 0 0 4 4h24a4 4 0 0 0 4-4V28"/>${festive() ? HAT : BOW}<path d="M23 38l-5.3-5.4a3.2 3.2 0 0 1 5.3-3.3 3.2 3.2 0 0 1 5.3 3.3Z" fill="#fcc05c" stroke="none"/></g><path d="M44 10l3-7M48 17l6-3" stroke="#fcc05c"/></svg><b>Wish<i>Me</i></b></span>`;

// ---------------------------------------------------------------- общие кусочки
const okColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#999');
const imgSrc = (s) => (/^data:image\/(jpeg|png|webp|gif|svg\+xml)[;,]/.test(s || '') ? s : '');
function avatar(m, big = false) {
  const cls = `av${big ? ' big' : ''}`;
  const ph = imgSrc(m?.photo);
  if (ph) return `<img class="${cls}" src="${esc(ph)}" alt="">`;
  const bg = okColor(m?.color);
  // Инициал: тёмный на светлых цветах (жёлтый, оранжевый, зелёный), белый на тёмных. Имя всегда рядом, поэтому аватар скрыт от скринридеров.
  const fg = textOn(bg);
  if (m?.avatar) return `<span class="${cls}" style="background:${bg}" aria-hidden="true">${esc(m.avatar)}</span>`;
  return `<span class="${cls}" style="background:${bg};color:${fg}" aria-hidden="true">${esc((m?.name || '?').trim().charAt(0).toUpperCase())}</span>`;
}
function textOn(hex) {
  const h = String(hex).replace('#', '');
  const full = h.length === 3 ? [...h].map((x) => x + x).join('') : h;
  if (!/^[0-9a-f]{6}/i.test(full)) return '#fff';
  const L = [0, 2, 4].map((i) => { const c = parseInt(full.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const lum = 0.2126 * L[0] + 0.7152 * L[1] + 0.0722 * L[2];
  // Берём то, что контрастнее: белый (яркость 1) или тёмный #1f1f26 (яркость ≈ 0.0136).
  return (lum + 0.05) / 0.0636 > 1.05 / (lum + 0.05) ? '#1f1f26' : '#fff';
}
const nameOf = (u) => (u === uid() ? 'Вы' : S.dir[u]?.name || 'Кто-то');
// Цена: только цифры, разряды через неразрывный пробел, валюта одна — «₽». Старые значения вида «1500 руб» приводятся к тому же виду.
const fmtPrice = (v) => {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 9);
  return d ? d.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽' : '';
};
const firstName = (n) => String(n || '').trim().split(/\s+/)[0];
// Пустое состояние: значок, заголовок, пояснение и (по желанию) кнопка.
const emptyBox = (icon, title, text, action = '') => `<div class="empty"><div style="font-size:40px" aria-hidden="true">${icon}</div><b style="display:block;color:var(--ink);margin:6px 0 4px">${esc(title)}</b>${esc(text)}${action}</div>`;
const shopLabel = (s) => ({ ozon: 'Ozon', wb: 'Wildberries' }[s] || SHOP_NAMES[s] || '');

// Складчина (скидываемся): кто участвует, какая цена подарка (у владельца или названная первым участником) и сколько уже собрано.
const moneyNum = (s) => Number(String(s ?? '').replace(/\D/g, '')) || 0;
function poolInfo(owner, w) {
  const list = (S.claims[owner] || []).filter((c) => c.wishId === w.id && c.kind === 'claim' && c.status === 'pool');
  const priceN = moneyNum(w.price);
  const named = list.filter((c) => c.target > 0).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
  const target = priceN || named?.target || 0;
  const sum = list.reduce((s, c) => s + (c.amount || 0), 0);
  return { list, target, sum, left: Math.max(0, target - sum), fromPrice: !!priceN };
}
function claimChips(owner, wishId) {
  const list = (S.claims[owner] || []).filter((c) => c.wishId === wishId);
  const lock = list.find((c) => c.kind === 'lock');
  const chips = [];
  if (lock?.status === 'bought') chips.push(`<span class="chip ok">🎁 Куплено: ${esc(nameOf(lock.by))}</span>`);
  else if (lock && inPool(owner, wishId, lock.by)) chips.push(`<span class="chip pink">🛒 ${esc(nameOf(lock.by))} ${lock.by === uid() ? 'покупаете' : 'покупает'} от всех</span>`);
  else if (lock) chips.push(`<span class="chip pink">✋ ${esc(nameOf(lock.by))} ${lock.by === uid() ? 'будете дарить' : 'будет дарить'}</span>`);
  const w = (S.wishes[owner] || []).find((x) => x.id === wishId);
  const pool = w ? poolInfo(owner, w) : { list: list.filter((c) => c.kind === 'claim' && c.status === 'pool'), sum: 0, target: 0 };
  const look = list.filter((c) => c.kind === 'claim' && c.status === 'looking');
  if (pool.list.length) {
    const money = pool.target ? ` · ${fmtPrice(pool.sum)} из ${fmtPrice(pool.target)}` : pool.sum ? ` · ${fmtPrice(pool.sum)}` : '';
    chips.push(`<span class="chip warn">🤝 Скидываются: ${esc(pool.list.map((c) => nameOf(c.by)).join(', '))}${money}</span>`);
  }
  if (look.length) chips.push(`<span class="chip">👀 Присматриваются: ${esc(look.map((c) => nameOf(c.by)).join(', '))}</span>`);
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}
// Блок «Скидываемся» на странице желания: прогресс, участники, моя сумма, цена (если её нет) и «передумал(а)».
function poolBlock(owner, w) {
  const p = poolInfo(owner, w);
  const my = (S.claims[owner] || []).find((c) => c.id === `${w.id}__${uid()}`);
  const mine = my?.status === 'pool';
  const lock = lockOf(owner, w.id);
  const closed = lock && lock.by !== uid() && !mine;   // подарок уже занят: присоединиться нельзя
  if (!p.list.length && !mine) return '';
  const d = `data-o="${esc(owner)}" data-w="${esc(w.id)}"`;
  const pct = p.target ? Math.min(100, Math.round((p.sum / p.target) * 100)) : 0;
  const done = p.target && p.sum >= p.target;
  const head = p.target
    ? `<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Собрано"><i style="width:${pct}%"></i></div>
       <div class="row small" style="justify-content:space-between;margin-top:6px"><span><b>${esc(fmtPrice(p.sum))}</b> из ${esc(fmtPrice(p.target))}</span><span class="${done ? 'okt' : 'muted'}">${done ? 'Сумма собрана 🎉' : `не хватает ${esc(fmtPrice(p.left))}`}</span></div>`
    : `<p class="muted small" style="margin:0">Цена подарка не указана. ${mine ? 'Укажите её ниже — так всем будет видно, сколько нужно собрать.' : 'Тот, кто скидывается, может её указать.'}</p>`;
  const rows = p.list.map((c) => `<div class="prow">${avatar(S.dir[c.by])}<span class="grow">${esc(nameOf(c.by))}</span><b>${c.amount ? esc(fmtPrice(c.amount)) : '<span class="muted small">сумма не указана</span>'}</b></div>`).join('');
  let mineUi = '';
  if (mine) {
    mineUi = `${p.target ? '' : `<label for="p_target">Сколько стоит подарок?</label><div class="row"><input id="p_target" data-money type="text" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="например, 5 000 ₽" class="grow"><button class="btn sm" data-act="poolTarget" ${d}>Указать</button></div>`}
      <label for="p_amount">Сколько готов(а) вложить</label>
      <div class="row"><input id="p_amount" data-money type="text" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="${p.left ? esc(fmtPrice(p.left)) : '500 ₽'}" value="${esc(fmtPrice(my.amount || ''))}" class="grow"><button class="btn sm" data-act="poolAmount" ${d}>${my.amount ? 'Изменить' : 'Вложить'}</button></div>
      <div class="btns"><button class="btn sm alt" data-act="poolLeave" ${d}>Передумал(а) скидываться</button></div>`;
  } else if (!closed) mineUi = '<p class="muted small" style="margin-bottom:0">Хотите присоединиться? Нажмите «Скидываемся» выше и назовите свою сумму.</p>';
  const buyer = poolBuyer(owner, w.id);
  const gift = S.giftsCo.find((g) => g.wishId === w.id && g.to === owner) || S.giftsFrom.find((g) => g.wishId === w.id && g.to === owner);
  const who = buyer ? `<p class="small" style="margin:10px 0 0">🛒 Покупает и дарит от всех: <b>${esc(nameOf(buyer.by))}</b>${gift ? ` · ${gift.status === 'done' ? '🎉 подарок получен' : '🎁 подарок отправлен'}` : buyer.status === 'bought' ? ' · уже куплено' : ''}</p>`
    : mine && p.list.length > 0 ? '<p class="muted small" style="margin:10px 0 0">Кто-то один из участников нажимает «Куплю от всех» — покупает и дарит, а в подарке будут указаны все.</p>' : '';
  return `<div class="card pad pool"><h3>🤝 Скидываемся</h3>${head}<div class="prows">${rows}</div>${who}${mineUi}
    <p class="muted small" style="margin-bottom:0">${esc(S.dir[owner]?.name || 'Владелец')} этого не видит.</p></div>`;
}

// В списках показываем лёгкое превью (thumb); на странице желания — полное фото, когда оно подгрузилось.
// Желания старого формата хранят фото прямо в документе (image): их переносит migrateWishes.
function wishImg(w, full = '') {
  const s = imgSrc(full) || imgSrc(w.image) || imgSrc(w.thumb);
  return s ? `<img class="wimg" src="${esc(s)}" alt="">` : `<div class="wimg ph">🎁</div>`;
}

// Полные фото: подгружаем по одному, только когда открыта страница желания. Ключ включает updatedAt:
// когда владелец заменит фото, кэш у других устареет сам.
const imgCache = new Map();
const imgPending = new Set();
const imgKey = (owner, w) => `${owner}/${w.id}/${w.updatedAt || 0}`;
function loadFullImage(owner, w) {
  const key = imgKey(owner, w);
  if (w.image || imgCache.has(key) || imgPending.has(key)) return;
  imgPending.add(key);
  api.getImage(owner, w.id)
    .then((img) => imgCache.set(key, img), () => imgCache.set(key, ''))
    .finally(() => { imgPending.delete(key); render(); });
}

// Перенос моих желаний старого формата: полное фото уходит в images/{id}, в документе остаётся превью.
// Работает только по полным данным сервера и один раз за сессию на желание.
const migrating = new Set();
async function migrateWishes(list, meta) {
  if (meta?.fromCache || meta?.error) return;
  for (const w of list) {
    if (!w.image || migrating.has(w.id)) continue;
    migrating.add(w.id);
    try { await api.migrateWish(uid(), w, await makeThumb(w.image)); } catch (e) { console.warn('migrate', w.id, e); }
  }
}

// Метка «подарок в пути»: видят только участники подарка (даритель и получатель), остальным подарочные документы недоступны.
function giftChip(owner, w) {
  const g = owner === uid() ? S.giftsTo.find((x) => x.wishId === w.id && x.status !== 'done')
    : S.giftsFrom.find((x) => x.wishId === w.id && x.to === owner && x.status !== 'done');
  if (!g) return '';
  const way = giftWay(g.shop);
  const label = way.pickup ? (g.status === 'sent' ? '🎁 Подарок в пути' : '📦 Ждёт в пункте выдачи') : g.shop === 'hand' ? '🤲 Вручат лично' : '📦 Заказан на сайте';
  return `<div class="chips"><span class="chip ok">${label}</span></div>`;
}
function wishCard(owner, w, withOwner) {
  const m = S.dir[owner];
  const mine = owner === uid();
  return `<a class="card card-link tile ${w.status === 'received' || (!mine && lockOf(owner, w.id) && lockOf(owner, w.id).by !== uid()) ? 'dim' : ''}" href="#/wish/${esc(owner)}/${esc(w.id)}">
    <div class="pic">${wishImg(w)}${treeTag(w)}${withOwner ? `<span class="owner">${avatar(m)}<span>${esc(m?.name || '')}</span></span>` : ''}</div>
    <div class="tb"><h3>${esc(w.title)}</h3>
      <div class="meta">${w.price ? `<span class="price">${esc(w.price)}</span>` : '<span></span>'}${w.shop ? `<span class="muted">${esc(shopLabel(w.shop))}</span>` : ''}</div>
      ${w.status === 'received' ? '<div class="chips"><span class="chip ok">получено</span></div>' : ''}
      ${giftChip(owner, w)}${mine ? '' : claimChips(owner, w.id)}
    </div></a>`;
}

function reminder() {
  if (localStorage.getItem('remindUntil') > Date.now()) return '';
  const m = S.me, a = S.myAddr || {};
  const todo = [];
  if (!m.avatar && !m.photo) todo.push('аватар');
  if (!hasAddr(a)) todo.push('адреса пунктов выдачи Ozon и Wildberries');
  if (!todo.length) return '';
  return `<div class="hint">👋 Не забудьте добавить: ${todo.join(' и ')}. Без этого близким сложнее отправить вам подарок.
    <div class="btns"><a class="btn sm" href="#/settings/pickup">Добавить</a><button class="btn sm alt" data-act="snooze">Напомнить позже</button></div></div>`;
}

// ---------------------------------------------------------------- экраны до входа
function viewAuth() {
  if (demoMod) {
    return `<main><div class="center" style="padding-bottom:8px"><div class="logo-alt">${brand(true)}</div><p class="tagline">Демо-режим: данные лежат только в этом браузере.<br>Выберите, кем войти:</p></div>
      <div class="user-pick">${demoMod.DEMO_USERS.map((u) => `<button data-act="demoAs" data-uid="${u.uid}"><b>${esc(u.name)}</b><small>${esc(u.note)}</small></button>`).join('')}</div>${guideLink}</main>`;
  }
  const m = S.authMode;
  document.title = `${m === 'signup' ? 'Регистрация' : 'Вход'} · ${NAME}`;
  return `<main><h1 class="sr">${m === 'signup' ? 'Регистрация' : 'Вход'} в ${esc(NAME)}</h1><div class="center" style="padding-bottom:8px"><div class="logo-alt">${brand(true)}</div><p class="tagline">Твои желания. Подарки близким.<br>Приятные сюрпризы.</p><p class="muted small">${esc(ABOUT)}</p></div>
    <div class="card pad">
      <div class="seg"><button aria-pressed="${m === 'signin'}" class="${m === 'signin' ? 'on' : ''}" data-act="authMode" data-m="signin">Вход</button><button aria-pressed="${m === 'signup'}" class="${m === 'signup' ? 'on' : ''}" data-act="authMode" data-m="signup">Регистрация</button></div>
      <form data-form="${m}">
        <label for="email">Почта</label><input id="email" type="email" autocomplete="email" required>
        ${m === 'reset' ? '' : `<label for="pw">Пароль${m === 'signup' ? ' (минимум 8 символов)' : ''}</label><input id="pw" type="password" autocomplete="${m === 'signup' ? 'new-password' : 'current-password'}" minlength="${m === 'signup' ? 8 : 1}" required>`}
        <div class="err" id="err" role="alert">${esc(S.error)}</div>
        <button class="btn block" type="submit">${m === 'signup' ? 'Зарегистрироваться' : m === 'reset' ? 'Прислать письмо для сброса' : 'Войти'}</button>
      </form>
      ${m === 'reset' ? `<div class="btns"><button class="btn alt sm" data-act="authMode" data-m="signin">Назад</button></div>` : `
      <div class="center" style="padding:10px 0 4px"><span class="muted small">или</span></div>
      <button class="btn alt block" data-act="google">Войти через Google</button>
      ${m === 'signin' ? `<div class="center" style="padding:12px 0 0"><a href="#" data-act="authMode" data-m="reset">Забыли пароль?</a></div>` : ''}`}
    </div>${guideLink}<p class="center muted small" style="margin:16px 0 0">${m === 'signup' ? 'Регистрируясь, вы соглашаетесь с ' : ''}<a href="privacy.html">${m === 'signup' ? 'политикой конфиденциальности' : 'Политика конфиденциальности'}</a></p></main>`;
}

function viewNoGroup() {
  const pre = sessionStorage.getItem('joinCode') || '';
  const nm = S.user.displayName || (S.user.email || '').split('@')[0] || '';
  return `<main><div class="center"><h1>Добро пожаловать!</h1><p class="muted">Вступите в семейную группу по коду приглашения или создайте свою.</p><a href="#/guide">Как это работает</a></div>
    <div class="card pad"><h3>Вступить по коду</h3>
      <label for="jname">Ваше имя (его увидят близкие)</label><input id="jname" type="text" maxlength="40" value="${esc(nm)}">
      <label for="jcode">Код приглашения</label><input id="jcode" type="text" value="${esc(pre)}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="вставьте код или ссылку">
      <div class="btns"><button class="btn" data-act="join">Отправить заявку</button></div>
      <p class="muted small">Администратор группы подтвердит заявку.</p></div>
    <div class="card pad"><h3>Создать новую группу</h3>
      <label for="gname">Название группы</label><input id="gname" type="text" maxlength="60" placeholder="Например: Наша семья">
      <label for="cname">Ваше имя</label><input id="cname" type="text" maxlength="40" value="${esc(nm)}">
      <div class="btns"><button class="btn alt" data-act="createGroup">Создать группу</button></div></div>
    <div class="err" id="err" role="alert">${esc(S.error)}</div>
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
// Приглашения в группу мне (кроме групп, где я уже есть или жду одобрения).
const myGInvites = () => S.ginvTo.filter((i) => !S.groupIds.includes(i.gid));
function badgeCount() {
  let n = S.linksTo.filter((l) => l.status === 'pending').length + myGInvites().length;
  n += allRequests().length;
  n += S.giftsTo.filter((g) => g.status === 'sent' || (g.status === 'ready' && g.codeImage)).length;
  n += S.giftsFrom.filter((g) => (g.status === 'ready' && !g.codeImage) || (g.status === 'done' && (isThanked(g) || !isHidden(g.id)))).length;
  n += S.giftsTo.filter((g) => g.status === 'done' && !isThanked(g) && !isHidden(g.id)).length;
  n += holidayEvents().filter((e) => e.kind === 'bd' && e.n <= 1).length + poolOutEvents().filter((e) => !isHidden(e.id)).length;
  n += boughtPending().length;
  return n;
}
// Куплено мной, а способ вручения ещё не выбран. Из ленты такое желание пропадает, поэтому напоминаем в «Событиях».
function boughtPending() {
  const out = [];
  for (const u of Object.keys(S.claims)) {
    if (!visible(u)) continue;
    for (const c of S.claims[u] || []) {
      if (c.kind !== 'lock' || c.status !== 'bought' || c.by !== uid()) continue;
      const w = (S.wishes[u] || []).find((x) => x.id === c.wishId);
      if (!w || w.status === 'received' || S.giftsFrom.some((g) => g.wishId === w.id && g.to === u) || isHidden(`bg:${u}:${w.id}`)) continue;
      out.push({ u, w });
    }
  }
  return out;
}
const lockOf = (owner, wishId) => (S.claims[owner] || []).find((c) => c.wishId === wishId && c.kind === 'lock');

function viewApp(r) {
  const tabs = [['feed', 'Лента'], ['people', 'Люди'], ['mine', 'Желания'], ['alerts', 'События'], ['settings', 'Профиль']];
  const activeTab = { person: 'people', own: 'people', wish: 'feed', add: 'mine', edit: 'mine', guide: 'settings', admin: 'settings', groups: 'settings', ginvite: 'settings' }[r.name] || r.name;
  let body, title = NAME, back = false;
  switch (r.name) {
    case 'people': body = viewPeople(); title = 'Люди'; break;
    case 'person': ({ body, title } = viewPerson(r.a)); back = true; break;
    case 'mine': body = viewMine(); title = 'Мои желания'; break;
    case 'wish': ({ body, title } = viewWish(r.a, r.b)); back = true; break;
    case 'add': body = viewForm(null); title = 'Новое желание'; back = true; break;
    case 'edit': body = viewForm(r.a); title = 'Изменить'; back = true; break;
    case 'own': body = viewOwnForm(r.a, r.b); title = 'Свой подарок'; back = true; break;
    case 'alerts': body = viewAlerts(); title = 'События'; break;
    case 'settings': ({ body, title, back } = viewSettings(r.a)); break;
    case 'admin': body = viewAdmin(r.a); title = 'Администратор'; back = true; break;
    case 'ginvite': body = viewGInvite(r.a); title = 'Пригласить в группу'; back = true; break;
    case 'guide': body = guideBody({ done: '<button class="btn block" data-act="guideDone">Понятно</button>' }); title = 'Как это работает'; back = true; break;
    case 'groups': body = viewGroups(); title = 'Мои группы'; back = true; break;
    default: body = viewFeed(); title = NAME;
  }
  const n = badgeCount();
  // Заголовок страницы: у ленты вместо текста логотип, но для скринридеров и вкладки браузера название всё равно нужно.
  const pageTitle = title === NAME ? 'Лента желаний' : title;
  document.title = `${pageTitle} · ${NAME}`;
  return `<header class="top"><div class="row">${back ? '<button class="back" data-act="back" aria-label="Назад">←</button>' : ''}${title === NAME ? `${brand()}<h1 class="sr">${esc(pageTitle)}</h1>` : `<h1>${esc(title)}</h1>`}</div><a class="meav" href="#/settings" aria-label="Профиль: ${esc(S.me?.name || '')}">${avatar(S.me)}</a></header>
    <main>${body}</main>
    ${r.name === 'mine' ? '<a class="fab" href="#/add" aria-label="Добавить желание">+</a>' : ''}
    <nav class="tabs" aria-label="Разделы">${tabs.map(([k, lb]) => `<a href="#/${k}" class="${activeTab === k ? 'on' : ''}"${activeTab === k ? ' aria-current="page"' : ''}><svg viewBox="0 0 48 48" aria-hidden="true">${ICON[k]}</svg>${lb}${k === 'alerts' && n ? `<i class="badge" aria-hidden="true">${n}</i><span class="sr">, новых: ${n}</span>` : ''}</a>`).join('')}</nav>`;
}

// Фильтр по группам (показывается, только если групп несколько).
function filterChips() {
  const gids = memberGids();
  if (gids.length < 2) return '';
  const chip = (k, label) => `<button class="fchip ${S.filter === k ? 'on' : ''}" aria-pressed="${S.filter === k}" data-act="setFilter" data-g="${esc(k)}">${esc(label)}</button>`;
  return `<div class="fchips">${chip('all', 'Все')}${gids.map((g) => chip(g, gnameOf(g))).join('')}</div>`;
}

// Лента «как в Instagram»: одно желание на экране, листаем вниз. Крупное фото в хорошем качестве подгружается лениво (см. watchFeedImages).
function viewFeed() {
  const items = [];
  for (const u of Object.keys(S.wishes)) {
    if (u === uid() || !inFilter(u)) continue;
    // Купленное из ленты убирается у всех друзей (владелец отметок не видит и у себя желание сохраняет).
    for (const w of S.wishes[u]) if (w.status !== 'received' && lockOf(u, w.id)?.status !== 'bought') items.push({ u, w });
  }
  items.sort((a, b) => (b.w.createdAt || 0) - (a.w.createdAt || 0));
  let list;
  if (items.length) list = `<div class="posts">${items.map(({ u, w }) => feedPost(u, w)).join('')}<div class="endmark">Это все желания 🎈<br><span class="muted small">Новые появятся здесь сами</span></div></div>`;
  else if (!peopleSubs.size) list = emptyBox('🤝', 'Здесь пока пусто', 'Обменяйтесь желаниями с близкими — и их списки появятся в ленте.', '<div class="btns" style="justify-content:center"><a class="btn sm" href="#/people">Найти людей</a></div>');
  else list = emptyBox('🎈', 'Свободных желаний пока нет', 'Новые появятся здесь сами.');
  return reminder() + `<div class="hello${bdToday(uid()) ? ' bd' : ''}">${bdToday(uid()) ? `<h2><span class="grad">С днём рождения, ${esc(firstName(S.me?.name) || 'друг')}!</span> 🎂</h2><p>Пусть сбудутся все желания ✨</p>` : `<h2>Привет, ${esc(firstName(S.me?.name) || 'друг')}! 👋</h2><p>Что сегодня подарим?</p>`}</div>
    <a class="btn block" href="#/add" style="margin-bottom:14px">＋ Добавить желание</a>`
    + filterChips() + list;
}
// Одно желание в ленте: автор, фото, название, цена, метки и быстрые отметки дарителя.
function feedPost(owner, w) {
  const m = S.dir[owner];
  const href = `#/wish/${esc(owner)}/${esc(w.id)}`;
  const full = imgCache.get(imgKey(owner, w));
  const lock = lockOf(owner, w.id);
  const taken = lock && lock.by !== uid();   // дарит кто-то другой: пост приглушён, кнопок нет
  return `<article class="card post${taken ? ' taken' : ''}" data-o="${esc(owner)}" data-w="${esc(w.id)}">
    <a class="phead" href="#/person/${esc(owner)}">${avatar(m)}<span class="grow"><b>${esc(m?.name || '')}</b><small class="muted"> хочет</small></span><span class="tm muted small">${esc(ago(w.createdAt))}</span></a>
    <a class="pimg" href="${href}" aria-label="${esc(w.title)}${underTree(w) ? ', под ёлку' : ''}">${wishImg(w, full)}${treeTag(w)}</a>
    <div class="pbody">
      <a class="ptitle" href="${href}"><h3>${esc(w.title)}</h3></a>
      <div class="meta">${w.price ? `<span class="price">${esc(w.price)}</span>` : ''}${w.shop ? `<span class="muted">${esc(shopLabel(w.shop))}</span>` : ''}</div>
      ${giftChip(owner, w)}${claimChips(owner, w.id)}
      ${quickBar(owner, w)}
    </div></article>`;
}
// Быстрые отметки прямо из ленты (те же действия, что на странице желания).
function quickBar(owner, w) {
  const list = (S.claims[owner] || []).filter((c) => c.wishId === w.id);
  const lock = list.find((c) => c.kind === 'lock');
  const my = list.find((c) => c.kind === 'claim' && c.by === uid());
  const d = (a, extra = '') => `data-act="${a}" data-o="${esc(owner)}" data-w="${esc(w.id)}" ${extra}`;
  const on = (s) => (my?.status === s ? 'on' : '');
  let third;
  if (!lock) third = my?.status === 'pool' ? `<button class="btn" ${d('lock', 'data-s="will"')}><b>🛒</b>Куплю от всех</button>` : `<button class="btn" ${d('lock', 'data-s="will"')}><b>✋</b>Буду дарить</button>`;
  else if (lock.by === uid()) third = `<a class="btn ok" href="#/wish/${esc(owner)}/${esc(w.id)}"><b>✅</b>${lock.status === 'bought' ? 'Куплено' : 'Вы дарите'}</a>`;
  else return `<div class="takennote">${my?.status === 'pool' && inPool(owner, w.id, lock.by) ? `🛒 ${esc(nameOf(lock.by))} купит от всех` : 'Это желание уже дарят'}</div>`;
  return `<div class="actbar"><button class="btn alt ${on('looking')}" aria-pressed="${my?.status === 'looking'}" ${d('claim', 'data-s="looking"')}><b>👀</b>Присматриваюсь</button>
    <button class="btn alt ${on('pool')}" ${d('joinPool')} aria-label="Скидываемся: присоединиться и назвать сумму"><b>🤝</b>Скидываемся</button>${third}</div>`;
}
// Полное фото подгружаем, когда пост подъезжает к экрану (с запасом в один экран): в ленте оно крупное, превью 360 px было бы мутным.
let feedIO = null;
function watchFeedImages() {
  const posts = $app.querySelectorAll('.post[data-o]');
  if (!posts.length || !('IntersectionObserver' in window)) { feedIO?.disconnect(); return; }
  feedIO ||= new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      const o = e.target.dataset.o, id = e.target.dataset.w;
      const w = (S.wishes[o] || []).find((x) => x.id === id);
      if (w) loadFullImage(o, w);
    }
  }, { rootMargin: '100% 0px' });
  feedIO.disconnect();                       // заново: так наблюдатель сразу сообщает, что видно сейчас
  posts.forEach((p) => feedIO.observe(p));
}

function viewPeople() {
  const q = (S.qp || '').trim().toLowerCase();
  const rank = (u) => ({ incoming: 0, active: 1, none: 2, sent: 2, retry: 2 }[linkWith(u).state] ?? 2);
  const list = Object.entries(S.dir).filter(([u, m]) => u !== uid() && inFilter(u) && (!q || (m.name || '').toLowerCase().includes(q)))
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1].name.localeCompare(b[1].name, 'ru'));
  const myN = (S.wishes[uid()] || []).filter((w) => w.status !== 'received').length;
  const meCard = S.me ? `<a class="card pad card-link" href="#/mine"><div class="row">${avatar(S.me)}<div class="grow"><b>${esc(S.me.name)}</b> <span class="chip">это вы</span>
    <div class="muted small">${myN} ${plural(myN, ['желание', 'желания', 'желаний'])} · открыть мои желания</div></div></div></a>` : '';
  const search = `<label class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input id="q_people" type="search" value="${esc(S.qp || '')}" placeholder="Поиск людей" aria-label="Поиск людей" autocomplete="off"></label>`;
  if (!Object.keys(S.dir).some((u) => u !== uid())) return meCard + emptyBox('👋', 'Пока здесь больше никого нет', 'Позовите близких: код приглашения у администратора группы.');
  if (!list.length) return search + filterChips() + meCard + emptyBox('🔍', 'Никого не найдено', 'Попробуйте другое имя.');
  return search + filterChips() + meCard + list.map(([u, m]) => {
    const l = linkWith(u);
    const open = l.state === 'active';
    let act = '';
    if (l.state === 'incoming') act = `<button class="btn sm ok" data-act="acceptLink" data-u="${esc(u)}">Принять</button><button class="btn sm alt" data-act="declineLink" data-u="${esc(u)}">Отклонить</button>`;
    else if (l.state === 'sent') act = `<span class="chip">Запрос отправлен</span>${l.out.status === 'declined' ? '' : `<button class="btn sm alt" data-act="cancelLink" data-u="${esc(u)}">Отменить</button>`}`;
    else if (l.state === 'retry') act = `<button class="btn sm" data-act="resendLink" data-u="${esc(u)}">Отправить запрос снова</button>`;
    else act = `<button class="btn sm" data-act="sendLink" data-u="${esc(u)}">Обменяться желаниями</button>`;
    const gift = S.giftsTo.find((g) => g.from === u && g.status !== 'done');
    const status = (gift ? '<span class="chip ok">🎁 Подарок для вас</span> ' : '') + (l.state === 'active' ? 'Обмен желаниями включён' : l.state === 'incoming' ? 'Хочет обменяться желаниями' : 'Желания скрыты');
    const n = (S.wishes[u] || []).filter((w) => w.status !== 'received').length;
    const cnt = open ? `${n} ${plural(n, ['желание', 'желания', 'желаний'])}` : '';
    const groups = m.groups.map(gnameOf).join(', ');
    const ava = open ? `<a class="ava-link" href="#/person/${esc(u)}" aria-label="Открыть профиль: ${esc(m.name)}">${avatar(m)}</a>` : avatar(m);
    return `<div class="card pad person"><div class="row">${ava}<div class="grow"><b>${esc(m.name)}</b><div class="muted small">${status}${cnt ? ' · ' + cnt : ''}</div>${memberGids().length > 1 ? `<div class="muted small">${esc(groups)}</div>` : ''}</div>
      ${open ? `<a class="btn sm soft" href="#/person/${esc(u)}">Открыть</a>` : ''}</div>
      ${open ? '' : `<div class="btns">${act}</div>`}</div>`;
  }).join('');
}

// ---- «Свой подарок»: подарок, которого нет в списке желаний (испечь, сделать самому, билеты, сюрприз…).
// План (название, фото, заметка) — отметка kind:'own' в claims. Получатель её не читает; другие друзья видят только
// «кто-то готовит свой подарок». Когда даритель выбирает способ вручения, план становится обычным подарком.
const ownPlans = (u) => (S.claims[u] || []).filter((c) => c.kind === 'own');
const ownPic = (img) => (imgSrc(img) ? `<img class="ownimg" src="${esc(imgSrc(img))}" alt="">` : '');
function ownBlock(u) {
  const all = ownPlans(u);
  const mine = all.filter((c) => c.by === uid());
  const others = [...new Set(all.filter((c) => c.by !== uid()).map((c) => c.by))].map((x) => esc(nameOf(x)));
  const way = (c, shop, label, cls = '') => `<button class="btn sm ${cls}" data-act="ownGive" data-o="${esc(u)}" data-id="${esc(c.id)}" data-shop="${shop}">${label}</button>`;
  const plans = mine.map((c) => `<div class="card pad ownplan">${ownPic(c.image)}<b>🎁 ${esc(c.title)}</b>
    ${c.note ? `<p class="muted small" style="white-space:pre-wrap">${esc(c.note)}</p>` : ''}
    <div class="muted small">${esc(nameOf(u))} пока ничего не видит.</div>
    ${pickupAddrs(u)}
    <span class="lbl">Готовы подарить? Выберите способ:</span>
    <div class="btns two">${way(c, 'ozon', 'Ozon')}${way(c, 'wb', 'Wildberries')}${way(c, 'other', 'Другой сайт', 'alt')}${way(c, 'hand', 'Лично в руки', 'alt')}</div>
    <div class="btns"><a class="btn sm alt" href="#/own/${esc(u)}/${esc(c.id)}">Изменить</a><button class="btn sm alt" data-act="ownRemove" data-o="${esc(u)}" data-id="${esc(c.id)}">Удалить</button></div></div>`).join('');
  const sent = S.giftsFrom.filter((g) => g.custom && g.to === u && g.status !== 'done').map((g) => `<div class="card pad ownplan">${ownPic(g.image)}<b>🎁 ${esc(g.wishTitle)}</b>
    <div class="chips"><span class="chip ${g.status === 'sent' ? 'warn' : 'ok'}">${esc(giftStatusText(g))}</span></div><div class="muted small">Способ: ${esc(giftWay(g.shop).name)}</div>
    <div class="btns"><a class="btn sm alt" href="#/alerts">Открыть в «Событиях»</a></div></div>`).join('');
  const info = others.length ? `<div class="note">👀 ${others.join(', ')} ${others.length > 1 ? 'готовят' : 'готовит'} свой подарок — чтобы не получилось два одинаковых.</div>` : '';
  return `<a class="btn block" href="#/own/${esc(u)}" style="margin-bottom:12px">🎁 Подарить своё</a>${plans}${sent}${info}`;
}
function viewOwnForm(u, cid) {
  if (!u || !visible(u)) return emptyBox('🔒', 'Недоступно', 'Подарок можно приготовить только тому, с кем у вас обмен.');
  const old = cid ? ownPlans(u).find((c) => c.id === cid && c.by === uid()) : null;
  if (cid && !old) return emptyBox('🎈', 'Подарок не найден', 'Возможно, вы уже вручили его или удалили.');
  const formId = `own:${u}:${cid || ''}`;
  if (S.form?.id !== formId) S.form = { id: formId, image: old?.image || '' };
  return `<form data-form="own" data-o="${esc(u)}" data-id="${esc(old?.id || '')}"><div class="card pad">
    <p class="muted small">Получатель: ${esc(nameOf(u))}. Пока вы не выберете способ вручения, это ваш личный план: получатель его не видит, а другие друзья видят только, что вы готовите свой подарок.</p>
    <label for="o_title">Что подарите?</label><input id="o_title" type="text" maxlength="120" required placeholder="например, торт «Прага» или вечер в кино" value="${esc(old?.title || '')}">
    <span class="lbl" id="l_photo">Фото (необязательно)</span><div id="f_photo" role="group" aria-labelledby="l_photo">${photoPreview(S.form.image)}</div>
    <input id="f_file" type="file" accept="image/*" hidden>
    <div class="btns"><button type="button" class="btn sm alt" data-act="pickPhoto">📷 Выбрать фото</button><button type="button" class="btn sm alt" data-act="editPhoto">✂️ Настроить фото</button><button type="button" class="btn sm alt" data-act="clearPhoto">Убрать</button></div>
    <label for="o_note">Заметка для себя (необязательно)</label><textarea id="o_note" maxlength="600" placeholder="что купить, когда успеть, где заказать…">${esc(old?.note || '')}</textarea>
    <div class="err" id="err" role="alert"></div>
    </div><div class="savebar"><button class="btn block" type="submit">Сохранить</button></div></form>`;
}

function viewPerson(u) {
  const m = S.dir[u] || { name: 'Кто-то' };
  if (!visible(u)) return { title: 'Недоступно', body: emptyBox('🔒', 'Желания скрыты', 'Предложите обмен во вкладке «Люди».') };
  const ws = (S.wishes[u] || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const gifts = S.giftsTo.filter((g) => g.from === u && g.status !== 'done').map(giftToCard).join('');
  const active = ws.filter((w) => w.status !== 'received');
  const done = ws.filter((w) => w.status === 'received');
  const body = profileHead(u, m, `${active.length} ${plural(active.length, ['желание', 'желания', 'желаний'])}${done.length ? ` · исполнено ${done.length}` : ''}`,
    heart(u) + (S.info[u]?.birthday && !bdToday(u) ? `<span class="chip">🎂 ${esc(bdText(S.info[u].birthday))}</span>` : '')) + ownBlock(u) + gifts +
    (ws.length ? `<div class="grid">${active.concat(done).map((w) => wishCard(u, w, false)).join('')}</div>` : emptyBox('🎈', 'Пока ничего не добавлено', 'Загляните позже.')) +
    (linkWith(u).state === 'active' ? `<div class="btns end-link"><button class="btn sm alt" data-act="removeLink" data-u="${esc(u)}">Прекратить обмен</button></div>` : '');
  return { title: m.name, body };
}
function viewMine() {
  const ws = (S.wishes[uid()] || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const active = ws.filter((w) => w.status !== 'received'), done = ws.filter((w) => w.status === 'received');
  const tab = S.mineTab === 'done' ? 'done' : 'active';
  const shown = tab === 'done' ? done : active;
  const seg = `<div class="seg" role="group" aria-label="Показать"><button aria-pressed="${tab === 'active'}" class="${tab === 'active' ? 'on' : ''}" data-act="setMineTab" data-t="active">Активные · ${active.length}</button><button aria-pressed="${tab === 'done'}" class="${tab === 'done' ? 'on' : ''}" data-act="setMineTab" data-t="done">Получено · ${done.length}</button></div>`;
  const empty = tab === 'done' ? emptyBox('📦', 'Пока ничего не получено', 'Когда получите подарок, нажмите «Уже получил(а)» на странице желания.')
    : emptyBox('✨', 'Список пуст', 'Нажмите «+», чтобы добавить первое желание — можно прямо из Ozon или Wildberries через «Поделиться».');
  // В день рождения шапка с поздравлением идёт первой: напоминание не должно закрывать праздничный баннер.
  const head = profileHead(uid(), S.me, `${active.length} ${plural(active.length, ['желание', 'желания', 'желаний'])} · ${done.length} исполнено`, heart(uid()));
  return (bdToday(uid()) ? head + reminder() : reminder() + head) + `
    <div class="note">Вы не видите, кто собирается вам что-то подарить. Сюрприз сохранён. 🎁</div>` + seg +
    (shown.length ? `<div class="grid">${shown.map((w) => wishCard(uid(), w, false)).join('')}</div>` : empty);
}

function viewWish(owner, id) {
  const w = (S.wishes[owner] || []).find((x) => x.id === id);
  if (!w) return { title: 'Желание', body: emptyBox('🔎', 'Желание не найдено', 'Возможно, его удалили или обмен прекращён.') };
  const mine = owner === uid();
  const url = safeUrl(w.url);
  let acts = '';
  if (mine) {
    acts = `<div class="btns"><a class="btn sm" href="#/edit/${esc(id)}">Изменить</a>
      <button class="btn sm alt" data-act="toggleReceived" data-id="${esc(id)}">${w.status === 'received' ? 'Вернуть в список' : 'Уже получил(а)'}</button>
      <button class="btn sm alt" data-act="delWish" data-id="${esc(id)}">Удалить</button></div>`;
  } else if (w.status === 'received') {
    acts = '<div class="note">Это желание уже исполнено: владелец получил подарок. 🎉</div>';
  } else {
    const list = (S.claims[owner] || []).filter((c) => c.wishId === id);
    const lock = list.find((c) => c.kind === 'lock');
    const my = list.find((c) => c.kind === 'claim' && c.by === uid());
    const d = (a, extra = '') => `data-act="${a}" data-o="${esc(owner)}" data-w="${esc(id)}" ${extra}`;
    const on = (s) => (my?.status === s ? 'on' : '');
    let third, more = '';
    if (!lock) third = my?.status === 'pool' ? `<button class="btn" ${d('lock', 'data-s="will"')}><b>🛒</b>Куплю от всех</button>` : `<button class="btn" ${d('lock', 'data-s="will"')}><b>✋</b>Буду дарить</button>`;
    else if (lock.by === uid()) {
      third = lock.status === 'will' ? `<button class="btn ok" ${d('lock', 'data-s="bought"')}><b>✅</b>Уже купил(а)</button>` : `<span class="chip ok" style="align-self:center;text-align:center">Куплено вами</span>`;
      more = `<div class="btns"><button class="btn sm alt" ${d('unlock')}>Снять отметку</button></div>`;
    }
    const taken = lock && lock.by !== uid();
    acts = taken
      ? `<div class="note">${my?.status === 'pool' && inPool(owner, id, lock.by) ? `🛒 ${esc(nameOf(lock.by))} купит подарок от всех, кто скидывается — и от вас тоже.` : 'Это желание уже дарят, поэтому новые отметки недоступны.'}</div>${my?.status === 'looking' ? `<div class="btns"><button class="btn sm alt" ${d('claim', 'data-s="looking"')}>Убрать «Присматриваюсь»</button></div>` : ''}`
      : `<div class="actbar">
      <button class="btn alt ${on('looking')}" aria-pressed="${my?.status === 'looking'}" ${d('claim', 'data-s="looking"')}><b>👀</b>Присматриваюсь</button>
      <button class="btn alt ${on('pool')}" aria-pressed="${my?.status === 'pool'}" ${d('claim', 'data-s="pool"')}><b>🤝</b>Скидываемся</button>${third}</div>${more}
      <p class="muted small">${esc(S.dir[owner]?.name || 'Владелец')} не видит эти отметки.</p>`;
    if (lock?.by === uid()) acts += giftBlock(owner, w, lock);
  }
  const m = S.dir[owner];
  const body = `<div class="card"><div class="hero">${wishImg(w, imgCache.get(imgKey(owner, w)))}${treeTag(w)}</div><div class="wbody">
    ${mine ? '' : `<a class="owner-row" href="#/person/${esc(owner)}">${avatar(m)}<span><b>${esc(m?.name || '')}</b> <span class="muted">хочет</span></span></a>`}
    <h2 class="wish-title">${esc(w.title)}</h2>
    ${w.price || w.shop ? `<div class="pricepill">${w.price ? esc(w.price) : ''}${w.shop ? `<small>${esc(shopLabel(w.shop))}</small>` : ''}</div>` : ''}
    ${w.note ? `<p>${esc(w.note)}</p>` : ''}
    ${url ? `<div class="btns"><a class="btn sm soft" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Открыть в магазине ↗</a></div>` : ''}
    ${giftChip(owner, w)}${mine ? '' : claimChips(owner, id)}${acts}</div></div>${mine || w.status === 'received' ? '' : poolBlock(owner, w)}`;
  return { title: mine ? 'Моё желание' : (S.dir[owner]?.name || 'Желание'), body };
}

// Способы подарить: заказ на пункт выдачи (Ozon / Wildberries — с кодом получения), заказ на другом сайте, лично в руки.
const GIFT_WAYS = {
  ozon: { name: 'Ozon', phrase: 'на Ozon', pickup: true },
  wb: { name: 'Wildberries', phrase: 'на Wildberries', pickup: true },
  other: { name: 'Другой сайт', phrase: 'на другом сайте', pickup: false },
  hand: { name: 'Лично в руки', phrase: 'лично в руки', pickup: false }
};
const giftWay = (s) => GIFT_WAYS[s] || GIFT_WAYS.other;
const hasAddr = (a) => !!(a.ozon || a.wb || a.ozon2 || a.wb2 || a.extra?.length);
function pickupAddrs(owner) {
  const a = S.addr[owner] || {};
  const addr = (label, v) => v ? `<div class="addr"><span>${label}: ${esc(v)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(v)}">Копировать</button></div>` : '';
  return addr('Ozon', a.ozon) + addr('Ozon, второй', a.ozon2) + addr('Wildberries', a.wb) + addr('Wildberries, второй', a.wb2)
    + (a.extra || []).map((x) => addr(esc(x.name), x.address)).join('');
}
const giftStatusText = (g) => ({ sent: g.unreadyAt ? 'Получатель пока не может забрать: дождитесь «Готов получить»' : giftWay(g.shop).pickup ? 'Ждём, пока получатель нажмёт «Готов получить»' : 'Ждём, пока получатель подтвердит, что подарок у него',
  ready: g.codeImage ? 'Код отправлен ✓' : 'Получатель готов: приложите код во вкладке «События»', done: 'Подарок получен 🎉' }[g.status]);
function giftBlock(owner, w, lock) {
  const a = S.addr[owner] || {};
  const g = S.giftsFrom.find((x) => x.wishId === w.id && x.to === owner);
  let h = `<div class="note"><b>Как подарить</b><br>Адреса получателя:${pickupAddrs(owner)}
    ${hasAddr(a) ? '' : '<div class="muted small">Адреса пока не указаны.</div>'}
    <div class="muted small" style="margin-top:6px">Код получения передаётся только для Ozon и Wildberries. Заказываете в другом сервисе — выберите «Другой сайт»; дарите лично — договоритесь о времени с получателем.</div></div>`;
  const d = `data-act="giftCreate" data-o="${esc(owner)}" data-w="${esc(w.id)}"`;
  if (g) {
    const way = giftWay(g.shop);
    const txt = giftStatusText(g);
    h += `<div class="chip ${g.status === 'sent' ? 'warn' : 'ok'}">${txt}</div><div class="muted small" style="margin-top:6px">Способ: ${esc(way.name)}</div>`;
  } else if (lock.status === 'bought') {
    h += `<span class="lbl">Готовы подарить? Выберите способ:</span><div class="btns two"><button class="btn sm" ${d} data-shop="ozon">Ozon</button><button class="btn sm" ${d} data-shop="wb">Wildberries</button>
      <button class="btn sm alt" ${d} data-shop="other">Другой сайт</button><button class="btn sm alt" ${d} data-shop="hand">Лично в руки</button></div>
      <p class="muted small">Ozon и Wildberries: нажмите, когда заказ пришёл в пункт выдачи — получатель увидит уведомление и пришлёт «Готов получить», а вы приложите код. Другой сайт или лично: получатель просто подтвердит, что подарок у него.</p>`;
  } else h += '<p class="muted small">Когда купите, отметьте «Уже купил(а)» и выберите способ: пункт выдачи, другой сайт или лично в руки.</p>';
  return h;
}

function viewForm(id) {
  const old = id ? (S.wishes[uid()] || []).find((w) => w.id === id) : null;
  if (id && !old) return '<div class="empty">Желание не найдено.</div>';
  if (!S.form || S.form.id !== (id || null)) {
    // image: строка — фото известно; null — у желания есть фото, но оно ещё не подгружено (см. ensureFormImage).
    // orig — фото, с которым открыли форму: если не менялось, заново его не записываем.
    S.form = { id: id || null, image: old?.image ?? (old?.thumb ? null : ''), orig: old?.image };
  }
  const f = old || {};
  return `<form data-form="wish"><div class="card pad">
    <label for="f_url">Ссылка на товар (необязательно)</label>
    <input id="f_url" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://… или текст «Поделиться» из магазина" value="${esc(f.url || '')}">
    <div class="btns two"><button type="button" class="btn sm alt" data-act="pasteUrl">📋 Вставить</button><button type="button" class="btn sm alt" data-act="loadPreview">🔎 Подтянуть фото и название</button></div>
    <div id="f_prev" class="muted small"></div>
    <label for="f_title">Что хотите?</label><input id="f_title" type="text" maxlength="120" required value="${esc(f.title || '')}">
    <label for="f_note">Описание и пожелания (размер, цвет…)</label><textarea id="f_note" maxlength="600">${esc(f.note || '')}</textarea>
    <label for="f_price">Примерная цена</label><input id="f_price" type="text" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="1 500 ₽" value="${esc(fmtPrice(f.price || ''))}">
    <div class="muted small" style="margin-top:4px">Вводите только цифры — знак ₽ добавится сам.</div>
    <label for="f_shop">Магазин</label><select id="f_shop">${[['', 'не указан'], ['ozon', 'Ozon'], ['wb', 'Wildberries'], ['market', 'Яндекс Маркет'], ['other', 'Другой']].map(([k, v]) => `<option value="${k}" ${f.shop === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    ${treeOpen() ? `<label class="treecheck" for="f_ny"><input id="f_ny" type="checkbox" ${f.ny === TODAY().getFullYear() ? 'checked' : ''}><span><b>🎄 Под ёлку</b><small class="muted">Хочу получить это к Новому году</small></span></label>` : ''}
    <span class="lbl" id="l_photo">Фото</span><div id="f_photo" role="group" aria-labelledby="l_photo">${photoPreview(S.form.image ?? old?.thumb)}</div>
    <input id="f_file" type="file" accept="image/*" hidden>
    <div class="btns"><button type="button" class="btn sm alt" data-act="pickPhoto">📷 Выбрать фото или скриншот</button><button type="button" class="btn sm alt" data-act="editPhoto">✂️ Настроить фото</button><button type="button" class="btn sm alt" data-act="clearPhoto">Убрать</button></div>
    <div class="err" id="err" role="alert"></div>
    </div><div class="savebar"><button class="btn block" type="submit">Сохранить</button></div></form>`;
}
const photoPreview = (img) => (imgSrc(img) ? `<img class="wimg" style="border-radius:12px" src="${esc(imgSrc(img))}" alt="">` : '<div class="muted small">Фото не выбрано</div>');

// Форма изменения: полное фото лежит в images/{id}, подгружаем его для редактора и повторного сохранения.
function ensureFormImage(r) {
  const f = S.form;
  if (r.name !== 'edit' || !f || f.id !== r.a || f.image !== null || f.loading) return;
  f.loading = true;
  api.getImage(uid(), r.a).then((img) => {
    if (S.form !== f) return;
    f.orig = img;
    if (f.image === null) { f.image = img; if ($('f_photo')) $('f_photo').innerHTML = photoPreview(img); }
  }).catch(() => { if (S.form === f && f.image === null) { f.image = ''; f.orig = ''; } }).finally(() => { f.loading = false; });
}

function initAddForm(r) {
  if (r.name !== 'add') return;
  const url = r.q.get('url'), title = r.q.get('title');
  if (url && $('f_url') && !$('f_url').value) { $('f_url').value = url; $('f_shop').value = shopOf(url) || ''; }
  if (title && $('f_title') && !$('f_title').value) $('f_title').value = title;
  if (url && !S.form?.previewTried) { S.form.previewTried = true; loadPreview(true); }
}

// Строка события: значок, заголовок, пояснение, время; кнопки (если нужны) — под текстом.
// Строка события: значок, заголовок, пояснение, время; кнопки (если нужны) — под текстом.
// Строка события: значок, заголовок, пояснение, время; кнопки (если нужны) — под текстом.
// Строка события: значок, заголовок, пояснение, время; кнопки (если нужны) — под текстом.
// Строка события: значок, заголовок, пояснение, время; кнопки (если нужны) — под текстом.
function evRow({ ic, title, sub = '', time = '', body = '', cls = '' }) {
  return `<div class="card ev ${cls}"><span class="ic" aria-hidden="true">${ic}</span><div class="tx"><div class="evh"><b>${title}</b>${time ? `<span class="tm">${time}</span>` : ''}</div>${sub ? `<div class="sub">${sub}</div>` : ''}${body}</div></div>`;
}
function viewAlerts() {
  const out = [];   // { cat: 'links' | 'gifts' | 'groups', html }
  for (const g of S.giftsTo) { const h = giftToCard(g); if (h) out.push({ cat: 'gifts', html: h }); }
  // Праздники: дни рождения друзей (за 7 дней и до самого дня) и Новый год; своё день рождения не показываем.
  for (const e of holidayEvents()) {
    if (e.kind === 'ny') {
      if (isHidden(e.id)) continue;
      out.push({ cat: 'holidays', html: evRow({ ic: '🎄', title: 'Скоро Новый год!', sub: 'Самое время выбрать подарки — загляните в желания друзей', cls: 'hot',
        body: `<div class="btns"><a class="btn sm" href="#/feed">Открыть ленту</a><button class="btn sm alt" data-act="hideGift" data-id="${esc(e.id)}">Понятно</button></div>` }) });
      continue;
    }
    const title = e.n === 0 ? 'Сегодня день рождения!' : e.n === 1 ? 'Завтра день рождения' : `Через ${e.n} ${plural(e.n, ['день', 'дня', 'дней'])} день рождения`;
    out.push({ cat: 'holidays', html: evRow({ ic: '🎂', title, sub: `${esc(nameOf(e.u))} · ${esc(bdText(e.bd))}`, cls: e.n === 0 ? 'gift glow' : e.n === 1 ? 'hot' : '',
      body: `<div class="btns"><a class="btn sm" href="#/person/${esc(e.u)}">Посмотреть желания</a><a class="btn sm alt" href="#/own/${esc(e.u)}">🎁 Свой подарок</a></div>` }) });
  }
  // Кто-то передумал скидываться на подарок, на который вы уже назвали сумму.
  for (const e of poolOutEvents()) {
    if (isHidden(e.id)) continue;
    out.push({ cat: 'gifts', html: evRow({ ic: '🤝', title: `${esc(nameOf(e.by))} передумал(а) скидываться`, sub: `«${esc(e.w.title)}» · ${esc(nameOf(e.u))}. Сумма сбора изменилась — проверьте`, time: ago(e.at), cls: 'hot',
      body: `<div class="btns"><a class="btn sm" href="#/wish/${esc(e.u)}/${esc(e.w.id)}">Открыть желание</a><button class="btn sm alt" data-act="hideGift" data-id="${esc(e.id)}">Понятно</button></div>` }) });
  }
  for (const l of S.linksTo.filter((x) => x.status === 'pending')) {
    out.push({ cat: 'links', html: evRow({ ic: '🤝', title: 'Запрос на обмен', sub: `${esc(nameOf(l.from))} хочет обменяться желаниями`, time: ago(l.createdAt),
      body: `<div class="btns"><button class="btn sm ok" data-act="acceptLink" data-u="${esc(l.from)}">Принять</button><button class="btn sm alt" data-act="declineLink" data-u="${esc(l.from)}">Отклонить</button></div>` }) });
  }
  for (const i of myGInvites()) {
    out.push({ cat: 'groups', html: evRow({ ic: '👥', title: 'Приглашение в группу', sub: `${esc(i.byName)} приглашает вас в «${esc(i.groupName)}»${i.admin ? '' : '. Вступление подтвердит администратор'}`, time: ago(i.createdAt), cls: 'hot',
      body: `<div class="btns"><button class="btn sm ok" data-act="acceptGInvite" data-id="${esc(i.id)}">Вступить</button><button class="btn sm alt" data-act="declineGInvite" data-id="${esc(i.id)}">Отклонить</button></div>` }) });
  }
  for (const q of allRequests()) {
    out.push({ cat: 'groups', html: evRow({ ic: '👥', title: 'Заявка в группу', sub: `${esc(q.name)} → «${esc(gnameOf(q.gid))}»`, time: ago(q.createdAt),
      body: `<div class="btns"><button class="btn sm ok" data-act="approve" data-g="${esc(q.gid)}" data-u="${esc(q.id)}">Принять</button><button class="btn sm alt" data-act="deny" data-g="${esc(q.gid)}" data-u="${esc(q.id)}">Отклонить</button></div>` }) });
  }
  // Мои планы «свой подарок»: напоминание, пока подарок не вручён.
  for (const u of Object.keys(S.claims)) {
    for (const c of ownPlans(u).filter((x) => x.by === uid())) {
      out.push({ cat: 'gifts', html: evRow({ ic: '🛠', title: `Свой подарок · ${esc(nameOf(u))}`, sub: `«${esc(c.title)}» · получатель пока не знает`, time: ago(c.createdAt),
        body: `<div class="btns"><a class="btn sm" href="#/person/${esc(u)}">Выбрать способ вручения</a></div>` }) });
    }
  }
  for (const { u, w } of boughtPending()) {
    out.push({ cat: 'gifts', html: evRow({ ic: '🛍', title: `Куплено · ${esc(nameOf(u))}`, sub: `«${esc(w.title)}». Осталось выбрать, как вручить`, cls: 'hot',
      body: `<div class="btns"><a class="btn sm" href="#/wish/${esc(u)}/${esc(w.id)}">Выбрать способ</a><button class="btn sm alt" data-act="hideGift" data-id="bg:${esc(u)}:${esc(w.id)}">Скрыть</button></div>` }) });
  }
  // Подарок «от всех», на который я скидывался(ась): только посмотреть, как он движется.
  for (const g of S.giftsCo) {
    if (g.status === 'done' && isHidden(g.id)) continue;
    const to = esc(nameOf(g.to)), wt = `«${esc(g.wishTitle)}»`, by = esc(nameOf(g.from));
    const thanked = thanksOf(uid()).some((t) => t.id === g.id);
    const r = g.status !== 'done' ? { ic: '🤝', title: `Подарок от всех · ${to}`, sub: `${by} отправил(а) ${wt}. Ждём, пока ${to} получит` }
      : thanked ? { ic: '❤️', title: `${to} сказал(а) спасибо`, sub: `За ${wt} — вам и всем, кто скидывался`, cls: 'gift' }
      : { ic: '🎉', title: `${to} получил(а) подарок`, sub: `${wt}, на который вы скидывались`, cls: 'gift' };
    out.push({ cat: 'gifts', html: evRow({ ...r, time: ago(g.doneAt || g.createdAt),
      body: g.status === 'done' ? `<div class="btns"><button class="btn sm alt" data-act="hideGift" data-id="${esc(g.id)}">Понятно</button></div>` : '' }) });
  }
  for (const g of S.giftsFrom) {
    const to = esc(nameOf(g.to)), wt = `«${esc(g.wishTitle)}»`, tm = ago(g.createdAt);
    const btn = (act, label) => `<div class="btns"><button class="btn sm alt" data-act="${act}" data-id="${esc(g.id)}">${label}</button></div>`;
    let r;
    if (g.status === 'sent') r = giftWay(g.shop).pickup
      ? { ic: g.unreadyAt ? '⏸' : '🎁', title: g.unreadyAt ? `${to} пока не может забрать` : 'Ждём получателя', sub: g.unreadyAt ? `${wt}. Напомним, когда снова нажмут «Готов получить»` : `${to} ещё не ответил(а) · ${wt}`, body: btn('giftRemove', 'Отменить') }
      : { ic: g.shop === 'hand' ? '🤲' : '📦', title: 'Ждём подтверждения получения', sub: `${to} · ${wt} · ${esc(giftWay(g.shop).phrase)}`, body: btn('giftRemove', 'Отменить') };
    else if (g.status === 'ready' && !g.codeImage) r = { ic: '✅', title: `${to} готов(а) забрать подарок`, sub: `${wt}: приложите скриншот кода получения из приложения ${esc(shopLabel(g.shop))}`, cls: 'hot',
      body: `<input type="file" accept="image/*" hidden data-file="code" data-id="${esc(g.id)}" id="code_${esc(g.id)}"><div class="btns"><button class="btn" data-act="pickCode" data-id="${esc(g.id)}">📷 Приложить код</button></div>` };
    else if (g.status === 'ready') r = { ic: '📨', title: 'Код отправлен ✓', sub: `${to} · ${wt}. Ждём, когда заберёт` };
    else if (isThanked(g)) r = { ic: '❤️', title: `${to} сказал(а) спасибо!`, sub: `За подарок ${wt}`, cls: 'gift glow', body: btn('giftRemove', 'Понятно') };
    else if (isHidden(g.id)) continue;
    else r = { ic: '🎉', title: `${to} получил(а) подарок!`, sub: `${wt}. Если захочет — скажет спасибо ❤️`, body: btn('hideGift', 'Понятно') };
    out.push({ cat: 'gifts', html: evRow({ ...r, time: tm }) });
  }
  const cnt = (c) => out.filter((x) => c === 'all' || x.cat === c).length;
  const tab = ['gifts', 'links', 'groups', 'holidays'].includes(S.alertTab) ? S.alertTab : 'all';
  const pill = (k, lb) => `<button class="fchip ${tab === k ? 'on' : ''}" aria-pressed="${tab === k}" data-act="setAlertTab" data-t="${k}">${lb}<i>${cnt(k)}</i></button>`;
  const shown = out.filter((x) => tab === 'all' || x.cat === tab);
  if (!out.length) return emptyBox('🔔', 'Событий пока нет', 'Здесь появятся запросы на обмен, подарки и заявки в группы.');
  return `<div class="fchips">${pill('all', 'Все')}${pill('gifts', 'Подарки')}${pill('holidays', 'Праздники')}${pill('links', 'Обмены')}${pill('groups', 'Группы')}</div>`
    + (shown.length ? shown.map((x) => x.html).join('') : emptyBox('👌', 'Здесь пусто', 'В этом разделе нет событий.'));
}

// Карточка подарка, который прислали МНЕ (в уведомлениях и на странице дарителя).
function giftToCard(g) {
  const from = esc(namesList(giversOf(g))), buyer = esc(nameOf(g.from)), sees = g.co?.length ? 'увидят' : 'увидит', wt = `«${esc(g.wishTitle)}»`, time = ago(g.createdAt), shop = esc(shopLabel(g.shop));
  const pic = g.custom ? ownPic(g.image) : '';
  // Подарок не через пункт выдачи (другой сайт или лично): кода получения нет, получатель просто подтверждает.
  if (g.status === 'sent' && !giftWay(g.shop).pickup) return evRow({ ic: '🎁', title: 'Тебе приготовили подарок! 🎁', sub: `${from} · ${wt} · ${esc(giftWay(g.shop).phrase)}`, time, cls: 'gift glow',
    body: `${pic}<div class="hint2">Когда подарок окажется у вас — подтвердите, и ${from} ${sees}, что всё получилось.</div><div class="btns"><button class="btn ok" data-act="giftDone" data-id="${esc(g.id)}">Получил(а) подарок</button></div>` });
  if (g.status === 'sent') return evRow({ ic: '🎁', title: 'Тебе приготовили подарок! 🎁', sub: `${from} · ${wt} на ${shop}`, time, cls: 'gift glow',
    body: `${pic}<div class="hint2">Когда сможете забрать — нажмите, и ${buyer} пришлёт код.</div><div class="btns"><button class="btn ok" data-act="giftReady" data-id="${esc(g.id)}">Готов получить</button></div>` });
  const unready = `<button class="btn sm alt" data-act="giftUnready" data-id="${esc(g.id)}">Отменить готовность</button>`;
  if (g.status === 'ready' && !g.codeImage) return evRow({ ic: '⏳', title: 'Ждём код получения', sub: `${wt} от ${from}`, time, cls: 'gift', body: `${pic}<div class="btns">${unready}</div>` });
  if (g.status === 'ready') return evRow({ ic: '🎁', title: 'Подарок готов к получению', sub: `${wt} от ${from}. Покажите код в пункте ${shop}`, time, cls: 'gift glow',
    body: `${pic}${imgSrc(g.codeImage) ? `<img class="codeimg" src="${esc(imgSrc(g.codeImage))}" alt="Код получения">` : ''}<div class="btns"><button class="btn ok" data-act="giftDone" data-id="${esc(g.id)}">Получил(а), спасибо!</button>${unready}</div>` });
  // Получено: спасибо можно сказать только теперь (и один раз на подарок).
  if (g.status === 'done' && !isThanked(g) && !isHidden(g.id)) return evRow({ ic: '🎉', title: 'Подарок получен!', sub: `${wt} от ${from}. Скажите спасибо ❤️`, time: ago(g.doneAt || g.createdAt), cls: 'gift glow',
    body: `${pic}<div class="btns"><button class="btn" data-act="sayThanks" data-id="${esc(g.id)}">❤️ Сказать спасибо</button><button class="btn sm alt" data-act="hideGift" data-id="${esc(g.id)}">Не сейчас</button></div>` });
  return '';
}

// «Профиль» — короткое меню. Каждая тема живёт на своём экране: #/settings/profile, pickup, notify, look, about.
function viewSettings(sub) {
  const m = S.me;
  const subs = { profile: 'Профиль', pickup: 'Получение подарков', notify: 'Уведомления', look: 'Оформление', about: 'О приложении' };
  if (!sub || !subs[sub]) {
    if (S.form?.id === 'settings') S.form = null;   // незавершённую правку не тянем на следующий заход
    return { title: 'Профиль', back: false, body: settingsMenu() };
  }
  const body = { profile: settingsProfile, pickup: settingsPickup, notify: settingsNotify, look: settingsLook, about: settingsAbout }[sub]();
  return { title: subs[sub], back: true, body };
}

const THEME_NAMES = { auto: 'Как в системе', light: 'Светлая', dark: 'Тёмная' };
function mrow(href, ic, title, sub, extra = '') {
  return `<a class="mrow" href="${href}"><span class="mi" aria-hidden="true">${ic}</span><span class="mt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${extra}<span class="chev" aria-hidden="true">›</span></a>`;
}
function settingsMenu() {
  const m = S.me, a = S.myAddr || {};
  const groups = memberGids();
  const pickup = a.ozon || a.wb ? 'Адреса указаны' : '<span class="warnt">Не указаны — добавьте</span>';
  const notif = !('Notification' in window) ? 'Недоступны в этом браузере' : Notification.permission === 'granted' ? 'Включены' : Notification.permission === 'denied' ? 'Запрещены в браузере' : 'Выключены';
  const admins = adminGids().map((g) => {
    const rq = S.gs[g].requests.length;
    return mrow(`#/admin/${esc(g)}`, '🛡️', `Администратор: ${esc(gnameOf(g))}`, 'Код приглашения, заявки, участники', rq ? `<i class="badge inl" aria-label="заявок: ${rq}">${rq}</i>` : '');
  }).join('');
  return `${reminder()}<a class="card pad card-link prof" href="#/settings/profile"><div class="row">${avatar(m, true)}<div class="grow"><h2>${esc(m.name)}</h2><div class="muted small ellipsis">${esc(S.user?.email || '')}</div><div style="margin-top:6px">${heart(uid())}</div><div class="small acc">Настройки профиля</div></div><span class="chev" aria-hidden="true">›</span></div></a>
    <nav class="card menu" aria-label="Настройки">
      ${mrow('#/settings/profile', '👤', 'Профиль', 'Имя, аватар, цвет')}
      ${mrow('#/settings/pickup', '📍', 'Получение подарков', pickup)}
      ${mrow('#/settings/notify', '🔔', 'Уведомления', notif)}
      ${mrow('#/groups', '👥', 'Мои группы', esc(groups.map(gnameOf).join(', ')) || 'Вступить или создать')}
      ${admins}
      ${mrow('#/settings/look', '🎨', 'Оформление', THEME_NAMES[window.getThemePref()] || '')}
      ${mrow('#/guide', '❓', 'Как это работает', 'Коротко, с картинками')}
      ${mrow('#/settings/about', 'ℹ️', 'О приложении', 'Версия ' + esc(CONFIG.version))}
    </nav>
    <button class="btn alt block" data-act="forceUpdate">🔄 Обновить приложение</button>
    <p class="muted small center" style="margin:6px 0 0">Если у вас не появляются новые функции. Версия ${esc(CONFIG.version)}</p>
    <button class="btn alt block logout" data-act="signout">Выйти из аккаунта</button>`;
}
function settingsProfile() {
  const m = S.me;
  const bdSel = /^\d\d-\d\d$/.test(S.info[uid()]?.birthday || '') ? S.info[uid()].birthday.split('-').map(Number) : [0, 0];   // [месяц, день]
  const f = S.form?.id === 'settings' ? S.form : (S.form = { id: 'settings', avatar: m.avatar || '', color: m.color, photo: m.photo || '' });
  return `<div class="card pad">
    <div class="row"><span id="s_prev">${avatar({ ...m, avatar: f.avatar, color: f.color, photo: f.photo }, true)}</span><div class="grow"><label for="s_name" style="margin-top:0">Имя (его видят близкие)</label><input id="s_name" type="text" maxlength="40" value="${esc(m.name)}"></div></div>
    <span class="lbl" id="l_emoji">Аватар (по желанию)</span><div class="pick" id="s_emojis" role="group" aria-labelledby="l_emoji">${EMOJIS.map((e) => `<button type="button" data-act="setEmoji" data-e="${e}" class="${f.avatar === e && !f.photo ? 'on' : ''}" aria-pressed="${f.avatar === e && !f.photo}">${e}</button>`).join('')}</div>
    <span class="lbl" id="l_color">Цвет</span><div class="pick colors" role="group" aria-labelledby="l_color">${COLORS.map((c, i) => `<button type="button" data-act="setColor" data-c="${c}" style="background:${c}" class="${f.color === c ? 'on' : ''}" aria-pressed="${f.color === c}" aria-label="${COLOR_NAMES[i]}"></button>`).join('')}</div>
    <input id="s_file" type="file" accept="image/*" hidden>
    <div class="btns two"><button type="button" class="btn sm alt" data-act="pickAvatar">📷 Своё фото</button><button type="button" class="btn sm alt" data-act="editAvatar">✂️ Настроить</button><button type="button" class="btn sm alt" data-act="clearAvatar">Убрать аватар</button></div>
    <span class="lbl" id="l_bd">День рождения (по желанию, год не нужен)</span>
    <div class="row" role="group" aria-labelledby="l_bd"><select id="s_bd_d" aria-label="День"><option value="">день</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${bdSel[1] === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select>
      <select id="s_bd_m" aria-label="Месяц"><option value="">месяц</option>${MONTHS.map((n, i) => `<option value="${i + 1}" ${bdSel[0] === i + 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <p class="muted small" style="margin:6px 0 0">Друзья, с которыми вы обменялись желаниями, получат напоминания: за неделю, за день и в сам день. Вам напоминание не приходит.</p>
    <div class="err" id="err" role="alert"></div></div>
    <div class="savebar"><button class="btn block" data-act="saveProfile">Сохранить</button></div>`;
}
// Одна строка «другого сервиса»: название и адрес.
const extraRow = (x = {}) => `<div class="xrow">
  <input class="x_name" type="text" maxlength="40" aria-label="Название сервиса" placeholder="Название, например Читай-город" value="${esc(x.name || '')}">
  <input class="x_addr" type="text" maxlength="200" aria-label="Адрес" placeholder="Удобный вам адрес" value="${esc(x.address || '')}">
  <button type="button" class="btn sm alt" data-act="delAddr">Убрать</button></div>`;
// Второй адрес Ozon/WB: пока пустой — вместо поля кнопка.
const secondAddr = (id, name, v) => `${v ? '' : `<button type="button" class="btn sm alt addmore" data-act="showAddr" data-t="${id}">＋ Второй адрес ${name}</button>`}
  <div id="box_${id}"${v ? '' : ' hidden'}><label for="${id}">Второй адрес ${name}</label><input id="${id}" type="text" maxlength="200" value="${esc(v || '')}" placeholder="адрес пункта выдачи"></div>`;
const MAX_EXTRA = 10;
function settingsPickup() {
  const a = S.myAddr || {};
  return `<div class="note">Нужны, чтобы вам могли заказать подарок. Видят только те, кто видит ваши желания.</div>
    <div class="card pad">
    <label for="s_ozon" style="margin-top:0">Ближайший Ozon</label><input id="s_ozon" type="text" maxlength="200" value="${esc(a.ozon || '')}" placeholder="адрес пункта выдачи">
    ${secondAddr('s_ozon2', 'Ozon', a.ozon2)}
    <label for="s_wb">Ближайший Wildberries</label><input id="s_wb" type="text" maxlength="200" value="${esc(a.wb || '')}" placeholder="адрес пункта выдачи">
    ${secondAddr('s_wb2', 'Wildberries', a.wb2)}
    </div>
    <div class="card pad"><h3>Другие сервисы</h3><p class="muted small">По желанию: напишите, что это за сервис, и удобный вам адрес.</p>
    <div id="xlist">${(a.extra || []).map(extraRow).join('')}</div>
    <button type="button" class="btn sm alt addmore" data-act="addAddr">＋ Добавить адрес</button>
    <div class="err" id="err" role="alert"></div></div>
    <div class="savebar"><button class="btn block" data-act="savePickup">Сохранить</button></div>`;
}
function settingsNotify() { return `<div class="card pad"><div id="notifBox">${notifBox()}</div></div>`; }
function settingsLook() {
  return `<div class="card pad"><label for="s_theme" style="margin-top:0">Тема оформления</label><select id="s_theme"><option value="dark">Тёмная</option><option value="light">Светлая</option><option value="auto">Как в системе</option></select>
    <p class="muted small">Тёмная тема — по умолчанию. Выбор запоминается на этом устройстве.</p>
    <label class="row" style="gap:10px;margin-top:14px;cursor:pointer"><input type="checkbox" id="s_sound" ${soundOn() ? 'checked' : ''} style="width:auto;margin:0"> Звуки при подарках и событиях</label></div>`;
}
function settingsAbout() {
  return `<div class="card pad center">${brand(true)}<p class="muted small" style="margin:12px 0 0">Версия ${esc(CONFIG.version)}<br>Разработчик: Дрейк</p><p class="muted small" style="margin:12px 0 0">Чтобы помогать пользователям, администратор может видеть имя, почту, желания и отметки о подарках. Адреса и коды получения ему не видны.</p>
    <p class="small" style="margin:12px 0 0"><a href="privacy.html">Политика конфиденциальности</a></p></div>
    <div class="card pad"><h2 style="font-size:17px;margin:0 0 6px">Удалить аккаунт</h2><p class="muted small">Удалятся аккаунт, профиль, желания и фото, адреса, уведомления, ваши отметки о подарках и участие в группах.
    Если вы единственный администратор группы, права перейдут участнику, который вступил раньше всех. Отменить удаление нельзя.</p>
    <div class="btns"><button class="btn danger" data-act="deleteAccount">Удалить аккаунт и данные</button></div></div>`;
}

// Строка про push (когда приложение закрыто): только настоящий режим и если в config.js задан ключ.
function pushLine() {
  if (demoMod || !pushConfigured(CONFIG.push)) return '<p class="muted small">Пока приложение открыто, сообщения приходят внутри него. Push на закрытое приложение в этой сборке не подключены.</p>';
  return pushActive(uid()) ? '<p class="small"><span class="chip ok">Push на этом устройстве ✓</span> приходят и на закрытое приложение.</p>'
    : '<div class="btns"><button class="btn sm" data-act="enablePush">📲 Получать, когда приложение закрыто</button></div>'
      + (pushError ? `<p class="small warnt" role="alert">Не получилось. ${esc(pushError)}</p>` : '');
}
function notifBox() {
  const about = '<p class="muted small">Сообщим, когда кто-то хочет обменяться желаниями, прислал подарок или код получения, готов получить подарок или уже получил его.</p>';
  if (!('Notification' in window)) return about + '<p class="small">Этот браузер не показывает уведомления. На iPhone сначала добавьте WishMe на экран «Домой» (Поделиться → «На экран Домой») и откройте оттуда.</p>';
  const p = Notification.permission;
  if (p === 'granted') return about + '<p class="small"><span class="chip ok">Включены ✓</span></p>' + pushLine();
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
  const admins = g.group?.adminUids || [];
  return `<div class="card pad"><h3>${esc(gnameOf(gid))}</h3><h3 style="margin-top:14px">Приглашение</h3>
    <p class="muted small">Отправьте ссылку близким. Они зарегистрируются и подадут заявку, а вы подтвердите. Если ссылка попала не туда, создайте новую: старая перестанет работать.</p>
    ${g.invite ? `<div class="addr"><span class="ellipsis" style="max-width:70%">${esc(link)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(link)}">Копировать</button></div>
    <div class="addr"><span class="ellipsis" style="max-width:70%">Код: ${esc(g.invite)}</span><button class="btn sm alt" data-act="copy" data-t="${esc(g.invite)}">Копировать</button></div>` : '<p class="muted">Код ещё создаётся…</p>'}
    <div class="btns"><button class="btn sm alt" data-act="newInvite" ${d}>Создать новый код</button></div></div>
    <div class="card pad"><h3>Заявки на вступление</h3>${g.requests.length ? g.requests.map((q) => `<div class="row" style="margin-top:10px"><div class="grow"><b>${esc(q.name)}</b><div class="muted small">${ago(q.createdAt)}</div></div>
      <button class="btn sm ok" data-act="approve" ${d} data-u="${esc(q.id)}">Принять</button><button class="btn sm alt" data-act="deny" ${d} data-u="${esc(q.id)}">Отклонить</button></div>`).join('') : '<p class="muted small">Новых заявок нет.</p>'}</div>
    <div class="card pad"><h3>Участники</h3>${meRow}${members.map(([u, m]) => {
      const isAd = admins.includes(u);
      const btns = isAd ? '' : `${admins.length < 5 ? `<button class="btn sm alt" data-act="makeAdmin" ${d} data-u="${esc(u)}">Назначить админом</button>` : ''}<button class="btn sm alt" data-act="removeMember" ${d} data-u="${esc(u)}">Удалить</button>`;
      return `<div class="row" style="margin-top:10px">${avatar(m)}<div class="grow"><b>${esc(m.name)}</b>${isAd ? ' <span class="chip">админ</span>' : ''}<div class="muted small">${g.activity[u] ? 'был(а) в сети ' + ago(g.activity[u]) : 'ещё не заходил(а)'}</div>${btns ? `<div class="btns" style="margin-top:6px">${btns}</div>` : ''}</div></div>`;
    }).join('')}${members.length ? '' : '<p class="muted small">Пока только вы. Отправьте близким ссылку-приглашение.</p>'}</div>
    <div class="card pad"><h3>${admins.length > 1 ? 'Выйти или удалить группу' : 'Удалить группу'}</h3>
      ${admins.length > 1
        ? `<p class="muted small">Вы можете выйти из группы: права администратора останутся у других. Удалить группу целиком можно, когда остаётся один администратор.</p>
           <div class="btns"><button class="btn sm alt" data-act="leaveGroup" ${d}>Выйти из группы</button></div>`
        : `<p class="muted small">Группа исчезнет у всех участников. Желания, обмены и подарки сохранятся: они принадлежат людям, а не группе.${members.length ? ' Чтобы просто выйти, сначала назначьте другого администратора.' : ''}</p>
           <div class="btns"><button class="btn sm danger" data-act="deleteGroup" ${d}>Удалить группу</button></div>`}</div>`;
}

// Пригласить в группу тех, с кем уже есть обмен желаниями (без кода).
function viewGInvite(gid) {
  const g = S.gs[gid];
  if (!g || g.status !== 'member') return '<div class="empty">Группа не найдена.</div>';
  const admin = adminGids().includes(gid);
  const linked = [...new Set([...S.linksFrom.map((l) => l.to), ...S.linksTo.map((l) => l.from)])].filter((u) => S.dir[u] && linkWith(u).state === 'active' && !g.members[u]);
  const rows = linked.map((u) => {
    const sent = S.ginvBy.some((i) => i.gid === gid && i.to === u);
    return `<div class="row" style="margin-top:10px">${avatar(S.dir[u])}<div class="grow"><b>${esc(nameOf(u))}</b></div>${sent
      ? `<span class="chip ok">Приглашение отправлено</span>`
      : `<button class="btn sm" data-act="inviteToGroup" data-g="${esc(gid)}" data-u="${esc(u)}">Пригласить</button>`}</div>`;
  }).join('');
  return `<div class="card pad"><h3>${esc(gnameOf(gid))}</h3>
    <p class="muted small">Здесь те, с кем вы уже обменялись желаниями, но кого нет в этой группе. Приглашение придёт им в «События»${admin ? ', и они сразу смогут вступить.' : '. Вступление подтвердит администратор группы.'}</p>
    ${rows || '<p class="muted small">Все, с кем у вас обмен, уже в этой группе. Остальных можно позвать по коду приглашения.</p>'}</div>`;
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
      <div class="btns"><a class="btn sm" href="#/ginvite/${esc(gid)}">👋 Пригласить</a>${admin ? `<a class="btn sm soft" href="#/admin/${esc(gid)}">Управление</a>${(g.group?.adminUids || []).length > 1 ? `<button class="btn sm alt" data-act="leaveGroup" data-g="${esc(gid)}">Выйти из группы</button>` : ''}` :`<button class="btn sm alt" data-act="leaveGroup" data-g="${esc(gid)}">Выйти из группы</button>`}</div></div>`;
  }).join('');
  return `<div class="note">Вы можете состоять в нескольких группах: в ленте будут желания всех, с кем вы обменялись. Группы нужны только чтобы находить людей.</div>${rows}
    <div class="card pad"><h3>Вступить по коду</h3>
      <label for="jcode">Код приглашения</label><input id="jcode" type="text" value="${esc(sessionStorage.getItem('joinCode') || '')}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="вставьте код или ссылку">
      <div class="btns"><button class="btn" data-act="join">Отправить заявку</button></div></div>
    <div class="card pad"><h3>Создать новую группу</h3>
      <label for="gname">Название группы</label><input id="gname" type="text" maxlength="60" placeholder="Например: Друзья">
      <div class="btns"><button class="btn alt" data-act="createGroup">Создать группу</button></div></div>
    <div class="err" id="err" role="alert">${esc(S.error)}</div>`;
}
// ---------------------------------------------------------------- превью ссылки
async function loadPreview(silent) {
  const url = safeUrl(extractUrl(val('f_url')));
  if (!url) { if (!silent) toast('Сначала вставьте ссылку'); return; }
  $('f_shop').value = shopOf(url) || $('f_shop').value;
  const box = $('f_prev'); if (box) box.textContent = 'Ищем фото и название…';
  try {
    const p = await api.preview(url);
    if (p?.blocked) { if (box) box.textContent = 'Этот магазин не отдаёт фото и название по ссылке. Совет: в приложении магазина нажмите «Поделиться → Копировать», затем здесь «📋 Вставить» — название подставится само. Фото добавьте скриншотом.'; return; }
    if (!p || (!p.title && !p.image)) { if (box) box.textContent = 'Автоматически подтянуть не получилось — введите название и добавьте фото вручную.'; return; }
    if (p.title && !val('f_title')) $('f_title').value = p.title.slice(0, 120);
    if (p.price && !val('f_price')) $('f_price').value = fmtPrice(String(p.price));
    if (p.image && /^data:image\//.test(p.image) && !S.form.image) {
      S.form.src = p.image;
      S.form.image = await resizeImage(p.image, PHOTO_SIDE, 0.8, PHOTO_MAX);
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
  async deleteAccount() {
    if (demoMod) { toast('В демо аккаунт не удаляется — нажмите «Сбросить демо»'); return; }
    if (!await ask('Удалить аккаунт и все ваши данные в WishMe? Отменить это нельзя.', 'Удалить навсегда')) return;
    try {
      if (auth.hasPassword()) {
        const pw = await askPassword('Для удаления введите пароль от WishMe.', 'Удалить навсегда');
        if (!pw) return;
        await auth.reauth(pw);
      } else await auth.reauth();
      toast('Удаляем данные…');
      try { await disablePush(api, uid(), CONFIG.push); } catch { /* подписку уберёт и сервер */ }
      await api.deleteAccount();
      await auth.signOut().catch(() => {});
      location.hash = '';
      toast('Аккаунт и данные удалены');
    } catch (e) { toast(errText(e)); }
  },
  async signout() { try { await disablePush(api, uid(), CONFIG.push); } catch { /* не мешаем выходу */ } await auth.signOut(); location.hash = ''; },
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
    await run(async () => { await api.leaveGroup(gid, uid(), S.groupIds, S.gs[gid]?.group?.adminUids || []); await dropGroup(gid, false); if (route().name === 'admin') location.hash = '#/groups'; }, 'Вы вышли из группы');
  },
  async makeAdmin(el) {
    const { g, u } = el.dataset; const list = S.gs[g]?.group?.adminUids || [];
    const name = S.gs[g]?.members[u]?.name || 'участника';
    if (list.length >= 5) return toast('Администраторов может быть не больше 5');
    if (await ask(`Сделать ${name} администратором группы «${gnameOf(g)}»? Он сможет принимать заявки и удалять участников. Отозвать права можно только если он сам выйдет из группы.`)) {
      await run(() => api.addAdmin(g, list, u), `${name} теперь администратор`);
    }
  },
  setFilter(el) { S.filter = el.dataset.g; render(true); },
  setMineTab(el) { S.mineTab = el.dataset.t; render(true); },
  setAlertTab(el) { S.alertTab = el.dataset.t; render(true); },
  async sendLink(el) { return run(() => api.sendLink(uid(), el.dataset.u, commonGroup(el.dataset.u)), 'Запрос отправлен'); },
  async resendLink(el) { return run(() => api.resendLink(uid(), el.dataset.u, commonGroup(el.dataset.u)), 'Запрос отправлен'); },
  async cancelLink(el) { await run(() => api.removeLink(uid(), el.dataset.u), 'Запрос отменён'); },
  async acceptLink(el) {
    const u = el.dataset.u;
    return run(async () => {
      await api.acceptLink(u, uid());
      // Встречная запись (например, мой старый отклонённый запрос) больше не нужна: иначе после разрыва обмена
      // она бы осталась и показывала «Запрос отправлен» без кнопок.
      if (S.linksFrom.some((l) => l.to === u)) await api.removeLink(uid(), u).catch(() => {});
    }, 'Теперь вы видите желания друг друга');
  },
  async declineLink(el) { await run(() => api.declineLink(el.dataset.u, uid()), 'Запрос отклонён'); },
  async removeLink(el) {
    if (!(await ask('Прекратить обмен? Вы перестанете видеть желания друг друга.'))) return;
    // Убираем все записи между двумя людьми в обе стороны: встречная запись (старый запрос или отказ)
    // иначе осталась бы и не дала бы снова предложить обмен.
    const u = el.dataset.u;
    const all = [...S.linksFrom.filter((l) => l.to === u), ...S.linksTo.filter((l) => l.from === u)];
    const ok = await run(async () => {
      for (const x of all) await api.removeLink(x.from, x.to).catch((e) => { if (x.status === 'active') throw e; });
    }, 'Обмен прекращён');
    if (ok && location.hash.startsWith('#/person/')) location.hash = '#/people'; // профиль после разрыва недоступен
  },

  async claim(el) {
    const { o, w, s } = el.dataset; const cur = (S.claims[o] || []).find((c) => c.id === `${w}__${uid()}`);
    // Передумать скидываться (или перейти на «присматриваюсь»), когда сумма уже названа, — значит предупредить остальных.
    if (cur?.status === 'pool' && cur.amount > 0) {
      if (!(await ask('Вы уже назвали сумму. Передумали скидываться? Остальные участники получат уведомление.', 'Да, передумал(а)'))) return;
      await run(() => api.leavePool(o, w, uid(), true), 'Вы больше не скидываетесь');
      return;
    }
    await run(() => api.setClaim(o, w, uid(), cur?.status === s ? null : s));
  },
  // «Скидываемся» в ленте: одно нажатие — сразу участвуете и попадаете к полю суммы.
  // Уже участвуете — только переход, повторное нажатие участие не снимает.
  async joinPool(el) {
    const { o, w } = el.dataset; const cur = (S.claims[o] || []).find((c) => c.id === `${w}__${uid()}`);
    if (cur?.status !== 'pool' && (await run(() => api.setClaim(o, w, uid(), 'pool'))) === false) return;
    location.hash = `#/wish/${o}/${w}`;
    setTimeout(() => document.querySelector('.card.pool')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
  },
  async poolAmount(el) {
    const n = moneyNum(val('p_amount')); if (n <= 0) return toast('Введите сумму');
    return run(() => api.setPool(el.dataset.o, el.dataset.w, uid(), { amount: n }), 'Сумма сохранена');
  },
  async poolTarget(el) {
    const n = moneyNum(val('p_target')); if (n <= 0) return toast('Введите цену подарка');
    return run(() => api.setPool(el.dataset.o, el.dataset.w, uid(), { target: n }), 'Цена указана');
  },
  async poolLeave(el) {
    const { o, w } = el.dataset; const cur = (S.claims[o] || []).find((c) => c.id === `${w}__${uid()}`);
    const announced = cur?.amount > 0;
    if (announced && !(await ask('Передумали скидываться? Остальные участники получат уведомление.', 'Да, передумал(а)'))) return;
    await run(() => api.leavePool(o, w, uid(), announced), 'Вы больше не скидываетесь');
  },
  async lock(el) {
    const { o, w, s } = el.dataset;
    const pool = inPool(o, w);
    if (s === 'will') {
      const t = (S.wishes[o] || []).find((x) => x.id === w)?.title || 'это желание';
      const q = pool ? `Купить «${t}» от всех, кто скидывается?` : `Будете дарить «${t}»?`;
      if (!(await ask(q, pool ? 'Куплю от всех' : 'Буду дарить', 'Отметку можно снять в любой момент.'))) return false;
    }
    const ok = await run(() => api.takeLock(o, w, uid(), s), s === 'bought' ? 'Куплено. Из ленты желание убрано' : pool ? 'Отмечено: вы покупаете от всех' : 'Отмечено: вы будете дарить');
    if (ok !== false && s === 'will' && pool) api.ping({ type: 'poolbuy', owner: o, wishId: w });
    return ok;
  },
  async unlock(el) {
    const { o, w } = el.dataset;
    const ok = await run(() => api.dropLock(o, w), 'Отметка снята');
    if (ok !== false && inPool(o, w)) api.ping({ type: 'poolbuy', owner: o, wishId: w, stage: 'off' });
  },
  copy(el) { copyText(el.dataset.t).then((ok) => toast(ok ? 'Скопировано' : 'Не удалось скопировать')); },

  async giftCreate(el) {
    const { o, w, shop } = el.dataset; const wish = (S.wishes[o] || []).find((x) => x.id === w);
    if (!wish) return;
    const way = giftWay(shop);
    const q = way.pickup ? `Отправить ${nameOf(o)} уведомление, что подарок ждёт на ${way.name}?`
      : shop === 'hand' ? `Сообщить ${nameOf(o)}, что вы вручите подарок лично?` : `Сообщить ${nameOf(o)}, что подарок заказан на другом сайте?`;
    const co = inPool(o, w) ? poolMates(o, w) : [];
    if (!(await ask(co.length ? `${q} В подарке будут указаны все участники: вы, ${namesList(co)}.` : q))) return;
    return run(() => api.createGift(uid(), o, wish, shop, co), 'Уведомление отправлено');
  },
  async ownGive(el) {
    const { o, id, shop } = el.dataset; const plan = ownPlans(o).find((c) => c.id === id && c.by === uid());
    if (!plan) return false;
    const way = giftWay(shop);
    const q = way.pickup ? `Отправить ${nameOf(o)} уведомление, что подарок ждёт на ${way.name}?`
      : shop === 'hand' ? `Сообщить ${nameOf(o)}, что вы вручите подарок лично?` : `Сообщить ${nameOf(o)}, что подарок заказан на другом сайте?`;
    if (!(await ask(q))) return false;
    return run(() => api.giveOwn(uid(), o, plan, shop), 'Уведомление отправлено');
  },
  async ownRemove(el) {
    const { o, id } = el.dataset;
    if (!(await ask('Удалить этот план подарка?', 'Удалить'))) return false;
    return run(() => api.removeOwn(o, id), 'План удалён');
  },
  showAddr(el) { const box = $(`box_${el.dataset.t}`); box.hidden = false; el.remove(); box.querySelector('input').focus(); },
  addAddr() {
    const list = $('xlist');
    if (list.children.length >= MAX_EXTRA) return toast(`Можно добавить не больше ${MAX_EXTRA} адресов`);
    list.insertAdjacentHTML('beforeend', extraRow());
    list.lastElementChild.querySelector('input').focus();
  },
  delAddr(el) { el.closest('.xrow').remove(); },
  guideDone() {
    try { localStorage.setItem(GUIDE_SEEN, '1'); } catch { /* ok */ }
    location.hash = '#/feed';
  },
  async giftReady(el) { return run(() => api.giftReady(el.dataset.id), 'Дарителю отправлено: вы готовы получить'); },
  async giftUnready(el) {
    const g = S.giftsTo.find((x) => x.id === el.dataset.id);
    if (!g || g.status !== 'ready') return false;
    if (g.codeImage && !(await ask('Отменить готовность? Код получения удалится: когда снова сможете забрать, нажмите «Готов получить», и даритель пришлёт новый.'))) return false;
    return run(() => api.giftUnready(g.id), 'Готовность отменена');
  },
  async giftDone(el) {
    const g = S.giftsTo.find((x) => x.id === el.dataset.id);
    return run(async () => {
      await api.giftDone(el.dataset.id, !!g?.co?.length);
      // Подарок по желанию из списка получен: само желание переезжает в «Получено».
      const w = g?.wishId && (S.wishes[uid()] || []).find((x) => x.id === g.wishId);
      if (w && w.status !== 'received') await api.setWishStatus(uid(), w.id, 'received');
    }, 'Приятного пользования! 🎉');
  },
  async giftRemove(el) { await run(() => api.removeGift(el.dataset.id)); },
  // Спасибо доступно только за полученный подарок (status 'done'): так и в интерфейсе, и в правилах базы.
  async sayThanks(el) {
    const g = S.giftsTo.find((x) => x.id === el.dataset.id);
    if (!g || g.status !== 'done' || isThanked(g)) return false;
    return run(() => api.sayThanks(uid(), g), g.co?.length ? `Спасибо отправлено всем: ${namesList(giversOf(g))} ❤️` : `Спасибо отправлено ❤️`);
  },
  hideGift(el) { const l = hiddenGifts(); if (!l.includes(el.dataset.id)) l.push(el.dataset.id); try { localStorage.setItem(HID_KEY, JSON.stringify(l.slice(-200))); } catch { /* ok */ } render(true); },
  pickCode(el) { $(`code_${el.dataset.id}`)?.click(); },

  // Принудительное обновление: свежие файлы с сайта мимо всех кэшей, затем перезагрузка.
  // Регистрацию сервис-воркера не удаляем: на ней держится подписка на уведомления.
  async forceUpdate(el) {
    el.disabled = true; el.textContent = 'Обновляю…';
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update().catch(() => {});
      if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
      const files = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/api.js', 'js/cropper.js', 'js/util.js', 'js/config.js', 'js/theme.js', 'js/push.js', 'js/guide.js', 'js/store-firebase.js', 'manifest.webmanifest', 'sw.js'];
      await Promise.all(files.map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
      reg?.waiting?.postMessage?.('skipWaiting');
    } catch { /* перезагрузимся в любом случае */ }
    sessionStorage.setItem('wm-upd-from', CONFIG.version);
    location.reload();
  },
  async approve(el) { const g = el.dataset.g, q = (S.gs[g]?.requests || []).find((x) => x.id === el.dataset.u); if (q) await run(() => api.approve(g, q), `${q.name} добавлен(а) в группу`); },
  async deny(el) { await run(() => api.deny(el.dataset.g, el.dataset.u), 'Заявка отклонена'); },
  async inviteToGroup(el) {
    const { g: gid, u } = el.dataset;
    const admin = adminGids().includes(gid);
    if (!(await ask(`Пригласить в «${gnameOf(gid)}»: ${nameOf(u)}?`, 'Пригласить'))) return false;
    return run(() => api.inviteToGroup(uid(), gid, u, { admin, groupName: S.gs[gid]?.group?.name || gnameOf(gid), byName: (S.gs[gid]?.members[uid()] || S.me)?.name || 'Участник' }), 'Приглашение отправлено');
  },
  async acceptGInvite(el) {
    const inv = S.ginvTo.find((i) => i.id === el.dataset.id); if (!inv) return false;
    const ok = await run(() => api.acceptGInvite(uid(), inv, myProfile(S.me?.name || ''), S.groupIds), inv.admin ? `Вы вступили в «${inv.groupName}»` : 'Заявка отправлена администратору');
    if (ok === false) return false;
    if (!S.groupIds.includes(inv.gid)) S.groupIds = [...S.groupIds, inv.gid];
    watchGroupState(inv.gid); render(true);
  },
  async declineGInvite(el) {
    if (!(await ask('Отклонить приглашение в группу?', 'Отклонить'))) return false;
    return run(() => api.removeGInvite(el.dataset.id), 'Приглашение отклонено');
  },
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
    if (Notification.permission === 'granted') { systemNotify(['Уведомления включены 🔔']); startPush(); }
  },
  async enablePush() { await startPush(true); },
  snooze() { localStorage.setItem('remindUntil', String(Date.now() + 2 * 864e5)); render(true); },
  pickPhoto() { $('f_file').click(); },
  clearPhoto() { S.form.image = ''; S.form.src = ''; $('f_photo').innerHTML = photoPreview(''); },
  async editPhoto() {
    const src = S.form.src || S.form.image;
    if (S.form.image === null && !S.form.src) return toast('Фото ещё загружается, попробуйте через секунду');
    if (!imgSrc(src)) return toast('Сначала выберите фото');
    const cv = await cropImage(src, { aspect: 4 / 3, outW: PHOTO_SIDE, start: 'fit', title: 'Фото желания' });
    if (!cv) return;
    S.form.src = src; S.form.image = encodeImage(cv, PHOTO_MAX, 0.8); $('f_photo').innerHTML = photoPreview(S.form.image);
  },
  pasteUrl: async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!fillUrl(t)) toast('В буфере нет ссылки');
    }
    catch { toast('Вставьте ссылку вручную: нажмите и удерживайте поле'); }
  },
  loadPreview: () => loadPreview(false),
  async delWish(el) {
    const id = el.dataset.id;
    // Подарки, которые ещё в пути для этого желания: после удаления они остались бы «сиротами».
    const open = S.giftsTo.filter((g) => g.wishId === id && g.status !== 'done');
    const msg = open.length ? 'Для этого желания уже есть подарок в пути. Если удалить желание, карточка подарка и код получения тоже пропадут. Удалить?' : 'Удалить желание?';
    if (!(await ask(msg))) return;
    if (!(await ask('Точно удалить? Вернуть желание будет нельзя.', 'Удалить'))) return;
    const title = (S.wishes[uid()] || []).find((x) => x.id === id)?.title || '';
    try {
      await api.deleteWish(uid(), id);
      api.logWishDelete(id, title, 'deleted');
      for (const g of open) await api.removeGift(g.id);
    } catch (e) {
      // Правила базы не дают удалить желание, которое кто-то уже собрался подарить (сюрприз раскрываем только тут).
      if (e?.code === 'permission-denied') api.logWishDelete(id, title, 'blocked');
      if (e?.code === 'permission-denied') return tell('Это желание сейчас удалить нельзя — похоже, его уже готовят для вас 🎁');
      return toast(errText(e));
    }
    toast('Удалено');
    location.hash = '#/mine';
  },
  async toggleReceived(el) {
    const w = S.wishes[uid()].find((x) => x.id === el.dataset.id);
    await run(() => api.setWishStatus(uid(), w.id, w.status === 'received' ? 'active' : 'received'));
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
    const bm = Number(val('s_bd_m')), bd = Number(val('s_bd_d'));
    if (!!bm !== !!bd) return toast('Выберите и день, и месяц рождения — или оставьте оба пустыми');
    if (bm && bd > [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][bm - 1]) return toast('В этом месяце нет такого числа');
    const mmdd = bm ? String(bm).padStart(2, '0') + '-' + String(bd).padStart(2, '0') : '';
    try {
      await api.updateProfile(memberGids(), uid(), { name, avatar: f.avatar || '', color: f.color, photo: f.photo || '' });
      if (mmdd !== (S.info[uid()]?.birthday || '')) await api.setBirthday(uid(), mmdd);
      S.form = null; toast('Сохранено'); location.hash = '#/settings';
    } catch (e) { $('err').textContent = errText(e); }
  },
  async savePickup() {
    try {
      const extra = [...document.querySelectorAll('.xrow')]
        .map((r) => ({ name: r.querySelector('.x_name').value.trim(), address: r.querySelector('.x_addr').value.trim() }))
        .filter((x) => x.name || x.address);
      if (extra.some((x) => !x.name || !x.address)) { $('err').textContent = 'У другого сервиса заполните и название, и адрес.'; return; }
      const next = { ozon: val('s_ozon'), wb: val('s_wb') };
      for (const [k, id] of [['ozon2', 's_ozon2'], ['wb2', 's_wb2']]) if (val(id)) next[k] = val(id);
      if (extra.length) next.extra = extra;
      await api.setAddress(uid(), next);
      toast('Сохранено'); location.hash = '#/settings';
    } catch (e) { $('err').textContent = errText(e); }
  }
};

// Круглый редактор аватара; маленький результат, чтобы влез в лимит базы (20 000 символов).
async function cropAvatar(src) {
  const cv = await cropImage(src, { aspect: 1, round: true, outW: 128, start: 'fill', title: 'Ваш аватар' });
  if (!cv) return;
  S.form.photoSrc = src; S.form.photo = encodeImage(cv, 19000, 0.85);
  refreshAvatarPick();
}

function refreshAvatarPick() {
  const f = S.form;
  $('s_prev').innerHTML = avatar({ ...S.me, name: val('s_name') || S.me.name, avatar: f.avatar, color: f.color, photo: f.photo }, true);
  document.querySelectorAll('#s_emojis button').forEach((b) => { const on = b.dataset.e === f.avatar && !f.photo; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  document.querySelectorAll('.pick.colors button').forEach((b) => { const on = b.dataset.c === f.color; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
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
function ask(text, okLabel = 'Да', hint = '') {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal card pad" role="alertdialog" aria-modal="true" aria-describedby="ask_t"><p id="ask_t">${hint ? `<b>${esc(text)}</b><br><span class="muted small">${esc(hint)}</span>` : esc(text)}</p>
      <div class="btns"><button class="btn" data-r="1">${esc(okLabel)}</button><button class="btn alt" data-r="0">Отмена</button></div></div>`;
    let release = () => {};
    const done = (v) => { release(); bg.remove(); resolve(v); };
    bg.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); else if (e.target === bg) done(false); });
    document.body.appendChild(bg);
    release = trapFocus(bg, () => done(false));   // Tab не уходит за окно, Esc = «Отмена», фокус возвращается назад
    bg.querySelector('.btn').focus();
  });
}
// Окно с сообщением и одной кнопкой.
function tell(text, okLabel = 'Понятно') {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal card pad" role="alertdialog" aria-modal="true" aria-describedby="tell_t"><p id="tell_t">${esc(text)}</p>
      <div class="btns"><button class="btn" data-r="1">${esc(okLabel)}</button></div></div>`;
    let release = () => {};
    const done = () => { release(); bg.remove(); resolve(); };
    bg.addEventListener('click', (e) => { if (e.target.closest('[data-r]') || e.target === bg) done(); });
    document.body.appendChild(bg);
    release = trapFocus(bg, done);
    bg.querySelector('.btn').focus();
  });
}
// Окно с паролем (для подтверждения важных действий). Возвращает пароль или null.
function askPassword(text, okLabel = 'Подтвердить') {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<form class="modal card pad" role="dialog" aria-modal="true" aria-labelledby="pw_t"><p id="pw_t">${esc(text)}</p>
      <label class="lbl" for="pw_in">Пароль</label><input id="pw_in" type="password" autocomplete="current-password" required>
      <div class="btns"><button class="btn danger" type="submit">${esc(okLabel)}</button><button class="btn alt" type="button" data-r="0">Отмена</button></div></form>`;
    let release = () => {};
    const done = (v) => { release(); bg.remove(); resolve(v); };
    bg.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done(bg.querySelector('#pw_in').value || null); });
    bg.addEventListener('click', (e) => { if (e.target.closest('[data-r="0"]') || e.target === bg) done(null); });
    document.body.appendChild(bg);
    release = trapFocus(bg, () => done(null));
    bg.querySelector('#pw_in').focus();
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
  const snd = ACT_SOUND[el.dataset.act];
  if (fx || snd) Promise.resolve(res).then((ok) => { if (!ok) return; if (fx) celebrate(el, rect, fx); if (snd) playSound(snd); });
});

// ---------------------------------------------------------------- звуки
// Короткие звуки синтезируются в браузере (Web Audio): файлов нет. Выключаются в «Настройки → Внешний вид».
const SND_KEY = 'wm-sound';
const soundOn = () => localStorage.getItem(SND_KEY) !== 'off';
let actx;
function audio() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { return null; }
  return actx;
}
// iPhone разрешает звук только после касания: «будим» звук при первом нажатии, чтобы трель событий потом могла играть.
document.addEventListener('pointerdown', () => { if (soundOn()) audio(); }, { once: true, capture: true });
function tone(f, t0, d, { type = 'sine', vol = 0.18 } = {}) {
  const c = audio(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + t0;
  o.type = type; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + d + 0.02);
}
function bell(f, t0, d, vol) { tone(f, t0, d, { vol }); tone(f * 2.01, t0, d * 0.6, { vol: vol * 0.35 }); tone(f * 3, t0, d * 0.35, { vol: vol * 0.15 }); }
const SOUNDS = {
  sparkle: () => [659, 830, 988, 1319].forEach((f, i) => tone(f, i * 0.055, 0.35, { type: 'triangle', vol: 0.13 })), // «Буду дарить»
  musicbox: () => { bell(523, 0, 1.2, 0.12); bell(659, 0, 1.2, 0.1); bell(784, 0, 1.2, 0.1); bell(1047, 0.18, 1.1, 0.1); }, // получено, спасибо
  trill: () => [1568, 1319, 1760].forEach((f, i) => tone(f, i * 0.07, 0.3, { vol: 0.09 })), // новое событие в открытом приложении
};
function playSound(name) {
  if (!soundOn() || !SOUNDS[name]) return;
  if ((!actx || actx.state !== 'running') && navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // до первого касания браузер звук не даст
  try { SOUNDS[name](); } catch { /* звук не обязателен */ }
}
const ACT_SOUND = { lock: 'sparkle', giftCreate: 'sparkle', ownGive: 'sparkle', giftDone: 'musicbox', sayThanks: 'musicbox' };

// Небольшой «салют» после важных действий: несколько значков разлетаются от кнопки.
const CELEBRATE = { sendLink: '✨', acceptLink: '🤝', giftCreate: '🎁', ownGive: '🎁', giftReady: '📦', giftDone: '🎉', sayThanks: '❤️', lock: '✨' };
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

// Поиск: фильтруем на лету. Поле не пересоздаётся (его сохраняет аккуратное обновление экрана), поэтому ввод и курсор не прыгают.
// Вставка прямо в поле ссылки (долгое нажатие → «Вставить»): разбираем текст сами.
document.addEventListener('paste', (e) => {
  if (e.target.id !== 'f_url') return;
  const t = e.clipboardData?.getData('text') || '';
  if (t && fillUrl(t)) e.preventDefault();
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'q_people') { S.qp = t.value; render(true); }
  else if (t.id === 'f_price' || t.hasAttribute('data-money')) {
    // Цена: вводим только цифры, пробелы между разрядами и знак «₽» ставятся сами (валюта у нас одна).
    const before = t.value.slice(0, t.selectionStart ?? t.value.length).replace(/\D/g, '').length;   // сколько цифр левее курсора
    t.value = fmtPrice(t.value);
    let pos = 0, seen = 0;
    while (pos < t.value.length && seen < before) { if (/\d/.test(t.value[pos])) seen++; pos++; }   // курсор остаётся после тех же цифр, но перед « ₽»
    t.setSelectionRange(pos, pos);
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'f_url' && e.target.value.trim()) { const v = e.target.value; if (safeUrl(extractUrl(v)) !== v) fillUrl(v); else if (!val('f_shop')) $('f_shop').value = shopOf(v) || ''; }
  const t = e.target;
  if (t.dataset?.demoUser !== undefined) { if (t.value) { auth.signInAs(t.value); location.hash = '#/feed'; } else auth.signOut(); return; }
  if (t.id === 's_theme') { window.setThemePref(t.value); return; }
  if (t.id === 's_sound') { localStorage.setItem(SND_KEY, t.checked ? 'on' : 'off'); if (t.checked) { audio(); playSound('sparkle'); } return; }
  try {
    if (t.id === 'f_file' && t.files[0]) {
      S.form.src = await resizeImage(t.files[0], 2160, 0.92); // оригинал для редактора (в базу не идёт)
      S.form.image = await resizeImage(S.form.src, PHOTO_SIDE, 0.8, PHOTO_MAX); $('f_photo').innerHTML = photoPreview(S.form.image); t.value = '';
    } else if (t.id === 's_file' && t.files[0]) {
      const src = await resizeImage(t.files[0], 1200, 0.9); t.value = '';
      await cropAvatar(src);
    }
    else if (t.dataset?.file === 'code' && t.files[0]) {
      const img = await resizeImage(t.files[0], 1280, 0.85, 440000);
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
      const url = safeUrl(extractUrl(val('f_url')));
      if (val('f_url') && !url) { showErr('В поле «Ссылка» не нашлось адреса товара. Вставьте ссылку целиком или очистите поле.'); return; }
      const old = r.name === 'edit' ? (S.wishes[uid()] || []).find((w) => w.id === r.a) : null;
      const f = S.form;
      // Фото: не менялось — не пишем заново (превью остаётся прежним); иначе пишем фото и делаем новое превью.
      // Желание старого формата (фото внутри документа) переносим в новый при любом сохранении.
      let image, thumb = old?.thumb || '';
      if (f.image !== null && (f.image !== f.orig || old?.image)) { image = f.image; thumb = image ? await makeThumb(image) : ''; }
      await api.saveWish(uid(), old ? old.id : null, {
        title: val('f_title'), note: val('f_note'), price: fmtPrice(val('f_price')), shop: val('f_shop') || (url ? shopOf(url) : ''), url, image, thumb,
        status: old?.status || 'active',
        ny: $('f_ny')?.checked ? TODAY().getFullYear() : 0
      });
      S.form = null; toast('Сохранено'); location.hash = '#/mine';
    }
    else if (kind === 'own') {
      const o = form.dataset.o, cid = form.dataset.id || null;
      await api.saveOwn(o, uid(), cid, { title: val('o_title'), note: val('o_note'), image: S.form?.image || '' });
      S.form = null;
      toast(`Сохранено. ${nameOf(o)} пока ничего не видит`); location.hash = `#/person/${o}`;
    }
  } catch (err) { S.error = errText(err); const el = $('err'); if (el) el.textContent = S.error; toast(S.error); }
});

boot();








