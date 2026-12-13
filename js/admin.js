// Админка. Прав в базе у этой страницы нет: всё идёт через сервер /api/admin, который проверяет сеанс.
import { CONFIG } from './config.js';
import { esc, ago, SHOP_NAMES } from './util.js';

const API = ['localhost', '127.0.0.1'].includes(location.hostname) ? '/api' : CONFIG.push.url;
const SKEY = 'wishme-admin';           // sessionStorage: закрыли вкладку — входить заново
const $ = (id) => document.getElementById(id);
const app = $('app');
let data = null, ticket = '', mode = '', query = '', error = '', busy = false;
const TKEY = 'wishme-admin-ticket'; // ждём ссылку из письма: билет хранится в этом браузере 10 минут

async function call(op, body = {}) {
  const session = sessionStorage.getItem(SKEY);
  let r;
  try {
    r = await fetch(`${API}/admin`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) }, body: JSON.stringify({ op, ...body }) });
  } catch { throw new Error('Сервер недоступен. Проверьте интернет'); }
  const res = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && session) { sessionStorage.removeItem(SKEY); data = null; }
    throw new Error(res.error || `Ошибка ${r.status}`);
  }
  return res;
}
function toast(text) {
  const t = $('toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
}
// Своё окно подтверждения: перед каждым изменением в чужих данных.
function ask(text, yes = 'Да') {
  return new Promise((done) => {
    const box = document.createElement('div'); box.className = 'modal-bg';
    box.innerHTML = `<div class="card pad modal" role="dialog" aria-modal="true"><p>${esc(text)}</p><div class="btns"><button class="btn sm" data-yes>${esc(yes)}</button><button class="btn sm alt" data-no>Отмена</button></div></div>`;
    box.addEventListener('click', (e) => { if (e.target === box || e.target.closest('button')) { box.remove(); done(!!e.target.closest('[data-yes]')); } });
    document.body.appendChild(box); box.querySelector('[data-no]').focus();
  });
}

// ---------------------------------------------------------------- справочники
const when = (ts) => (ts ? ago(ts) : '—');
const userOf = (uid) => data.users.find((u) => u.uid === uid);
const memberships = (uid) => data.members.filter((m) => m.id === uid);
const nameOf = (uid) => memberships(uid)[0]?.name || data.requests.find((r) => r.id === uid)?.name || userOf(uid)?.name || userOf(uid)?.email || uid;
const person = (uid) => `<a href="#u/${esc(uid)}">${esc(nameOf(uid))}</a>`;
const groupName = (gid) => data.groups.find((g) => g.id === gid)?.name || 'удалённая группа';
const wishOf = (owner, id) => data.wishes.find((w) => w.parent === owner && w.id === id);
const shop = (s) => ({ ozon: 'Ozon', wb: 'Wildberries', hand: 'Лично в руки', other: 'Другой сайт' }[s] || SHOP_NAMES[s] || '');
const GIFT = { sent: 'отправлен', ready: 'получатель готов принять', done: 'получен' };
const LINK = { active: 'обмен идёт', pending: 'ждёт ответа', declined: 'отклонён' };
const chip = (text, kind = '') => `<span class="chip ${kind}">${esc(text)}</span>`;
const btn = (act, label, attrs = {}, cls = 'alt') => `<button class="btn sm ${cls}" data-act="${act}" ${Object.entries(attrs).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${esc(label)}</button>`;
const list = (rows, empty = 'Пусто') => (rows.length ? `<div class="card list">${rows.join('')}</div>` : `<div class="empty">${empty}</div>`);

// Что у человека может быть не так.
function problems(u) {
  const out = [], groups = memberships(u.uid), reqs = data.requests.filter((r) => r.id === u.uid && r.status === 'pending');
  const links = data.links.filter((l) => l.from === u.uid || l.to === u.uid);
  const incoming = links.filter((l) => l.to === u.uid && l.status === 'pending').length;
  if (reqs.length) out.push(['warn', 'Ждёт одобрения в группу']);
  else if (!groups.length) out.push(['warn', 'Не состоит ни в одной группе']);
  if (groups.length && !links.some((l) => l.status === 'active')) out.push(['warn', 'Нет ни одного обмена: желаний друзей не видно']);
  if (incoming) out.push(['warn', `Не отвечены запросы обмена: ${incoming}`]);
  if (!data.push[u.uid]) out.push(['', 'Уведомления на закрытом приложении выключены']);
  const seen = u.lastSeenAt || u.lastLoginAt;
  if (seen && Date.now() - seen > 30 * 864e5) out.push(['', 'Не заходил(а) больше месяца']);
  return out;
}

// ---------------------------------------------------------------- экраны
function viewPeople() {
  const q = query.toLowerCase();
  const users = data.users.filter((u) => !q || `${nameOf(u.uid)} ${u.email} ${u.name}`.toLowerCase().includes(q))
    .sort((a, b) => (b.lastSeenAt || b.lastLoginAt) - (a.lastSeenAt || a.lastLoginAt));
  return `<div class="stats"><div class="card"><b>${data.users.length}</b><span class="muted small">людей</span></div>
    <div class="card"><b>${data.wishes.filter((w) => w.status === 'active').length}</b><span class="muted small">желаний</span></div>
    <div class="card"><b>${data.gifts.length}</b><span class="muted small">подарков</span></div></div>
    <input id="q" type="search" placeholder="Имя или почта" aria-label="Поиск" value="${esc(query)}">
    <div id="people" style="margin-top:10px">${peopleRows(users)}</div>`;
}
const peopleRows = (users) => list(users.map((u) => {
  const p = problems(u).filter(([kind]) => kind === 'warn');
  return `<a class="item" href="#u/${esc(u.uid)}"><span class="grow"><b>${esc(nameOf(u.uid))}</b><small class="muted">${esc(u.email)}</small><small class="muted">был(а) ${esc(when(u.lastSeenAt || u.lastLoginAt))}</small></span>
    <span class="chips-a">${p.map(([k, t]) => chip(t, k)).join('')}</span></a>`;
}), 'Никого не нашлось');

function giftRows(gifts) {
  return gifts.map((g) => `<div class="item"><span class="grow">${person(g.from)} → ${person(g.to)}<small><b>${esc(g.wishTitle)}</b></small>
    <small class="muted">${esc([shop(g.shop), GIFT[g.status] || g.status, when(g.createdAt)].filter(Boolean).join(' · '))}</small></span>${btn('deleteGift', 'Удалить', { id: g.id, t: g.wishTitle })}</div>`);
}
// «Буду дарить», «Скидываемся», свои подарки: кто, кому, что.
function claimRows(claims) {
  const rows = [];
  for (const c of claims) {
    if (c.status === 'out') continue;
    const title = c.kind === 'own' ? c.title : wishOf(c.parent, c.wishId)?.title;
    const what = c.kind === 'lock' ? (c.status === 'bought' ? 'уже купил(а)' : 'будет дарить')
      : c.kind === 'own' ? 'готовит свой подарок' : c.status === 'pool' ? `скидывается${c.amount ? `: ${c.amount} ₽` : ''}` : 'присматривается';
    rows.push(`<div class="item"><span class="grow">${person(c.by)} → ${person(c.parent)}<small><b>${esc(title || 'желание удалено')}</b></small></span>${chip(what, c.kind === 'lock' ? 'ok' : '')}${btn('deleteClaim', 'Снять', { uid: c.parent, id: c.id, t: `${nameOf(c.by)}: ${what} «${title || 'желание удалено'}»` })}</div>`);
  }
  return rows;
}
const viewGifts = () => `<h2>Отметки: кто кому что дарит и кто скидывается</h2>${list(claimRows(data.claims), 'Отметок нет')}
  <h2>Отправленные подарки</h2>${list(giftRows([...data.gifts].sort((a, b) => b.createdAt - a.createdAt)), 'Подарков нет')}`;

const wishRow = (w, withOwner) => `<div class="item"><span class="grow"><b>${esc(w.title)}</b>${withOwner ? `<small>${person(w.parent)}</small>` : ''}
  <small class="muted">${esc([w.price, shop(w.shop), when(w.createdAt)].filter(Boolean).join(' · '))}</small></span>
  <a class="btn sm alt" href="#w/${esc(w.parent)}/${esc(w.id)}">Изменить</a>
  ${w.status === 'received' ? chip('получено', 'ok') : w.status === 'hidden' ? chip('скрыто', 'warn') + btn('wishStatus', 'Вернуть', { uid: w.parent, wid: w.id, s: 'active' }) : btn('wishStatus', 'Скрыть', { uid: w.parent, wid: w.id, s: 'hidden' })}</div>`;
// Правка желания: название, описание, цена, ссылка, магазин.
function viewWishEdit(uid, wid) {
  const w = data.wishes.find((x) => x.parent === uid && x.id === wid);
  if (!w) return '<div class="empty">Желание не найдено.</div>';
  const shops = [['', 'не указан'], ['ozon', 'Ozon'], ['wb', 'Wildberries'], ['market', 'Яндекс Маркет'], ['other', 'Другой']];
  return `<h2>Изменить желание · ${person(uid)}</h2><form class="card pad" data-form="wish" data-uid="${esc(uid)}" data-wid="${esc(wid)}">
    <label for="w_title" style="margin-top:0">Название</label><input id="w_title" type="text" maxlength="120" required value="${esc(w.title || '')}">
    <label for="w_note">Описание</label><textarea id="w_note" maxlength="600">${esc(w.note || '')}</textarea>
    <label for="w_price">Цена</label><input id="w_price" type="text" maxlength="40" value="${esc(w.price || '')}">
    <label for="w_url">Ссылка</label><input id="w_url" type="url" maxlength="800" value="${esc(w.url || '')}">
    <label for="w_shop">Магазин</label><select id="w_shop">${shops.map(([k, v]) => `<option value="${k}" ${(w.shop || '') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <p class="muted small">Фото здесь не меняется. Владелец увидит новые данные сразу, запись попадёт в журнал.</p>
    <div class="btns"><button class="btn">Сохранить</button><a class="btn alt" href="#u/${esc(uid)}">Отмена</a></div></form>`;
}
const viewFeed = () => list([...data.wishes].sort((a, b) => b.createdAt - a.createdAt).slice(0, 200).map((w) => wishRow(w, true)), 'Желаний нет');

function viewGroups() {
  return data.groups.map((g) => {
    const members = data.members.filter((m) => m.parent === g.id);
    const reqs = data.requests.filter((r) => r.parent === g.id && r.status === 'pending');
    return `<h2>${esc(g.name)} · ${members.length}</h2>${list([
      ...reqs.map((r) => `<div class="item"><span class="grow">${person(r.id)}<small class="muted">заявка, ${esc(when(r.createdAt))}</small></span>${btn('approve', 'Принять', { gid: g.id, uid: r.id }, '')}${btn('deny', 'Отклонить', { gid: g.id, uid: r.id })}</div>`),
      ...members.map((m) => `<div class="item"><span class="grow">${person(m.id)}<small class="muted">${(g.adminUids || []).includes(m.id) ? 'администратор группы' : 'участник'}</small></span></div>`)
    ])}`;
  }).join('') || '<div class="empty">Групп нет</div>';
}

function notifyForm(uid) {
  return `<form class="card pad" data-form="notify" data-uid="${esc(uid)}">
    <label for="n_title" style="margin-top:0">Заголовок</label><input id="n_title" type="text" maxlength="60" required placeholder="например, Обновите приложение">
    <label for="n_body">Текст</label><textarea id="n_body" maxlength="160" required></textarea>
    <button class="btn block">${uid === 'all' ? 'Отправить всем' : 'Отправить'}</button>
    <p class="muted small">Дойдёт только тем, кто включил уведомления: сейчас ${uid === 'all' ? Object.keys(data.push).length : data.push[uid] ? 'у этого человека они включены' : 'у этого человека они выключены'}.</p></form>`;
}

function viewUser(id) {
  const u = userOf(id);
  if (!u) return '<div class="empty">Такого пользователя нет</div>';
  const groups = memberships(id);
  const reqs = data.requests.filter((r) => r.id === id && r.status === 'pending');
  const links = data.links.filter((l) => l.from === id || l.to === id);
  const p = problems(u);
  return `<div class="card pad"><h3>${esc(nameOf(id))}</h3><p class="muted small" style="overflow-wrap:anywhere">${esc(u.email)}<br>Зарегистрирован(а): ${esc(when(u.createdAt))} · был(а): ${esc(when(u.lastSeenAt || u.lastLoginAt))}<br>Вход: ${u.password ? 'почта и пароль' : 'Google'}</p>
    <div class="chips-a">${p.length ? p.map(([k, t]) => chip(t, k)).join('') : chip('Проблем не видно', 'ok')}</div>
    ${u.password ? `<div class="btns">${btn('resetPassword', 'Письмо для сброса пароля', { uid: id, t: u.email })}</div>` : ''}</div>
    <h2>Группы</h2>${list([
      ...reqs.map((r) => `<div class="item"><span class="grow">${esc(groupName(r.parent))}<small class="muted">ждёт одобрения</small></span>${btn('approve', 'Принять', { gid: r.parent, uid: id }, '')}${btn('deny', 'Отклонить', { gid: r.parent, uid: id })}</div>`),
      ...groups.map((m) => `<div class="item"><span class="grow">${esc(groupName(m.parent))}<small class="muted">${m.role === 'admin' ? 'администратор' : 'участник'}</small></span>${m.role === 'admin' ? '' : btn('removeMember', 'Убрать', { gid: m.parent, uid: id })}</div>`)
    ], 'Не состоит в группах')}
    <h2>Обмены</h2>${list(links.map((l) => `<div class="item"><span class="grow">${person(l.from === id ? l.to : l.from)}<small class="muted">${l.from === id ? 'запрос отправил(а) сам(а)' : 'запрос прислали ему/ей'}</small></span>${chip(LINK[l.status] || l.status, l.status === 'active' ? 'ok' : 'warn')}</div>`), 'Обменов нет')}
    <h2>Желания</h2>${list(data.wishes.filter((w) => w.parent === id).map((w) => wishRow(w, false)), 'Желаний нет')}
    <h2>Что готовят этому человеку</h2>${list(claimRows(data.claims.filter((c) => c.parent === id)), 'Отметок нет')}
    <h2>Что готовит сам(а)</h2>${list(claimRows(data.claims.filter((c) => c.by === id)), 'Отметок нет')}
    <h2>Подарки</h2>${list(giftRows(data.gifts.filter((g) => g.from === id || g.to === id)), 'Подарков нет')}
    <h2>Уведомление этому человеку</h2>${notifyForm(id)}`;
}

const viewJournal = () => list(data.journal.map((j) => `<div class="item"><span class="grow"><b>${esc(j.action)}</b><small class="muted">${esc(j.details)}</small></span><span class="muted small">${esc(new Date(j.at).toLocaleString('ru-RU'))}</span></div>`), 'Записей нет');

// Удаления желаний: все попытки, заблокированные (кто-то уже дарит) отмечены ⛔.
function viewDeletions() {
  const all = data.deletions || [];
  const month = all.filter((d) => d.at > Date.now() - 30 * 864e5);
  const blocked = month.filter((d) => d.result === 'blocked').length;
  const rows = all.map((d) => {
    const res = d.result === 'blocked'
      ? chip(`⛔ не удалено${d.by ? `: ${nameOf(d.by)} ${d.lock === 'bought' ? 'купил(а)' : 'будет дарить'}` : ''}`, 'warn')
      : chip('✅ удалено', 'ok');
    return `<div class="item"><span class="grow">${person(d.uid)}<small><b>«${esc(d.title || 'без названия')}»</b></small><small class="muted">${esc(new Date(d.at).toLocaleString('ru-RU'))}</small></span>${res}</div>`;
  });
  return `<div class="card pad"><b>За 30 дней:</b> удалений ${month.length - blocked}, заблокировано ${blocked}<p class="muted small" style="margin-bottom:0">⛔ — человек дважды подтвердил удаление, но желание уже кто-то дарит. Записи хранятся 90 дней.</p></div>
    <h2>Удаления желаний</h2>${list(rows, 'Удалений пока не было')}`;
}

const TABS = [['people', 'Люди'], ['gifts', 'Подарки'], ['groups', 'Группы'], ['feed', 'Лента'], ['dels', 'Удаления'], ['send', 'Рассылка'], ['journal', 'Журнал']];

function viewLogin() {
  if (ticket && mode === 'link') return `<main><div class="login"><h1 class="center">Админка WishMe</h1><div class="card pad">
    <p style="margin-top:0">Мы отправили письмо на почту администратора. Откройте ссылку из него <b>в этом же браузере</b> — вход завершится сам. Ссылка действует 10 минут.</p>
    <p class="muted small">Письмо придёт от Firebase (noreply@wishme-list.firebaseapp.com). Если его нет — проверьте «Спам».</p>
    <button type="button" class="btn block alt" data-act="back">Назад</button></div></div></main>`;
  return `<main><div class="login"><h1 class="center">Админка WishMe</h1>
    <form class="card pad" data-form="${ticket ? 'code' : 'login'}">
    ${ticket ? `<p class="muted small" style="margin-top:0">${mode === 'totp' ? 'Откройте приложение-аутентификатор (Google Authenticator, Яндекс Ключ и т. п.) и введите 6 цифр для WishMe.' : 'Мы отправили код на почту администратора. Он действует 10 минут.'}</p>
      <label for="a_code">${mode === 'totp' ? 'Код из приложения' : 'Код из письма'}</label><input id="a_code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>`
    : `<label for="a_login" style="margin-top:0">Логин</label><input id="a_login" type="text" autocomplete="username" autocapitalize="none" maxlength="60" required>
      <label for="a_pw">Пароль</label><input id="a_pw" type="password" autocomplete="current-password" maxlength="200" required>`}
    <div class="err" id="err" role="alert">${esc(error)}</div>
    <button class="btn block" ${busy ? 'disabled' : ''}>${ticket ? 'Войти' : 'Продолжить'}</button>
    ${ticket ? '<button type="button" class="btn block alt" data-act="back" style="margin-top:8px">Назад</button>' : ''}</form></div></main>`;
}

function draw() {
  if (!sessionStorage.getItem(SKEY)) { app.innerHTML = viewLogin(); app.querySelector('input')?.focus(); return; }
  if (!data) { app.innerHTML = `<main><p class="boot">${error ? esc(error) : 'Загрузка…'}</p>${error ? `<div class="center">${btn('reload', 'Повторить')} ${btn('logout', 'Выйти')}</div>` : ''}</main>`; return; }
  const [tab, id] = (location.hash.slice(1) || 'people').split('/');
  const body = tab === 'u' ? viewUser(id) : tab === 'gifts' ? viewGifts() : tab === 'groups' ? viewGroups() : tab === 'feed' ? viewFeed()
    : tab === 'send' ? notifyForm('all') : tab === 'journal' ? viewJournal() : tab === 'dels' ? viewDeletions() : tab === 'w' ? viewWishEdit(id, location.hash.split('/')[2]) : viewPeople();
  app.innerHTML = `<header class="top"><div class="row"><h1>Админка</h1></div><div class="row">${btn('reload', 'Обновить')}${btn('logout', 'Выйти')}</div></header>
    <main><nav class="tabs-a" aria-label="Разделы">${TABS.map(([k, v]) => `<a href="#${k}" class="${tab === k || (tab === 'u' && k === 'people') ? 'on' : ''}">${v}</a>`).join('')}</nav>${body}</main>`;
}

async function load() {
  if (!sessionStorage.getItem(SKEY)) return draw();
  try { data = await call('snapshot'); error = ''; } catch (e) { error = e.message; }
  draw();
}

const CONFIRM = {
  approve: () => 'Принять этого человека в группу?',
  deny: () => 'Отклонить заявку?',
  removeMember: () => 'Убрать человека из группы?',
  wishStatus: (d) => (d.s === 'hidden' ? 'Скрыть желание? Его перестанут видеть все, в том числе владелец.' : 'Вернуть желание?'),
  deleteGift: (d) => `Удалить подарок «${d.t}»? Вернуть его будет нельзя.`,
  deleteClaim: (d) => `Снять отметку? ${d.t}. Человеку придётся отметить заново, если он передумает.`,
  resetPassword: (d) => `Отправить письмо для сброса пароля на ${d.t}?`
};
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const { act } = el.dataset, d = { ...el.dataset };
  if (act === 'back') { ticket = ''; mode = ''; localStorage.removeItem(TKEY); error = ''; return draw(); }
  if (act === 'reload') { toast('Обновляю…'); return load(); }
  if (act === 'logout') { await call('logout').catch(() => {}); sessionStorage.removeItem(SKEY); data = null; ticket = ''; error = ''; return draw(); }
  if (!CONFIRM[act] || !(await ask(CONFIRM[act](d)))) return;
  try {
    await call(act, act === 'wishStatus' ? { uid: d.uid, wid: d.wid, status: d.s } : { uid: d.uid, gid: d.gid, id: d.id });
    toast('Готово'); await load();
  } catch (err) { toast(err.message); draw(); }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form]'); if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  if (busy) return;
  if (kind === 'notify') {
    const uid = form.dataset.uid, title = $('n_title').value.trim(), body = $('n_body').value.trim();
    if (!(await ask(uid === 'all' ? `Отправить уведомление «${title}» всем?` : `Отправить уведомление «${title}»?`, 'Отправить'))) return;
    try { const r = await call('notify', { uid, title, body }); form.reset(); toast(`Доставлено: ${r.sent}`); data = await call('snapshot'); draw(); }
    catch (err) { toast(err.message); }
    return;
  }
  if (kind === 'wish') {
    const uid = form.dataset.uid, wid = form.dataset.wid;
    const v = { uid, wid, title: $('w_title').value, note: $('w_note').value, price: $('w_price').value, url: $('w_url').value, shop: $('w_shop').value };
    if (!(await ask(`Сохранить изменения в «${v.title.trim()}»?`, 'Сохранить'))) return;
    try { await call('editWish', v); toast('Сохранено'); data = await call('snapshot'); location.hash = `#u/${uid}`; draw(); }
    catch (err) { toast(err.message); }
    return;
  }
  const values = kind === 'login' ? { login: $('a_login').value, password: $('a_pw').value } : { ticket, code: $('a_code').value };
  busy = true; error = ''; form.querySelector('.btn').disabled = true;
  try {
    const r = await call(kind === 'login' ? 'login' : 'verify', values);
    if (kind === 'login') { ticket = r.ticket; mode = r.mode || 'code'; if (mode === 'link') localStorage.setItem(TKEY, JSON.stringify({ ticket, until: Date.now() + 600e3 })); }
    else { ticket = ''; sessionStorage.setItem(SKEY, r.session); }
  } catch (err) { error = err.message; }
  busy = false;
  if (kind === 'code' && !error) return load();
  draw();
});

document.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  query = e.target.value;
  const q = query.toLowerCase();
  $('people').innerHTML = peopleRows(data.users.filter((u) => !q || `${nameOf(u.uid)} ${u.email} ${u.name}`.toLowerCase().includes(q)));
});
window.addEventListener('hashchange', () => { draw(); window.scrollTo(0, 0); });

// Открыта ссылка из письма Firebase (?oobCode=…&mode=signIn): завершаем вход билетом, сохранённым в этом браузере.
async function finishLink() {
  const oobCode = new URLSearchParams(location.search).get('oobCode');
  if (!oobCode) return false;
  history.replaceState(null, '', location.pathname + location.hash);
  const saved = JSON.parse(localStorage.getItem(TKEY) || 'null');
  localStorage.removeItem(TKEY);
  if (!saved || saved.until < Date.now()) { error = 'Ссылку нужно открыть в том же браузере, где вводили пароль, и не позже 10 минут. Войдите заново.'; draw(); return true; }
  try { const r = await call('verify', { ticket: saved.ticket, oobCode }); sessionStorage.setItem(SKEY, r.session); ticket = ''; mode = ''; error = ''; await load(); }
  catch (err) { error = err.message; draw(); }
  return true;
}
finishLink().then((handled) => { if (!handled) load(); });
