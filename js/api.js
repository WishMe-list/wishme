// Вся логика работы с данными. Остальное приложение ходит в базу ТОЛЬКО через этот модуль,
// поэтому переезд на свой сервер = переписать store-*.js (и этот файл остаётся как есть).
//
// Схема v2: желания, адреса и отметки принадлежат ЧЕЛОВЕКУ (people/{uid}/...),
// доступ к ним даёт личный обмен желаниями (links). Группы нужны, чтобы находить людей.
import { randomId, colorFor } from './util.js';

const now = () => Date.now();

export function createApi(store, auth, cfg) {
  const G = (gid) => `groups/${gid}`;
  const M = (gid, uid) => `groups/${gid}/members/${uid}`;
  const P = (uid) => `people/${uid}`;
  const profileOf = (p, uid) => ({ name: p.name, avatar: p.avatar || '', color: p.color || colorFor(uid), photo: p.photo || '' });

  const api = {
    store, auth,

    // ---------- Список моих групп ----------
    async groupIdsOf(uid) {
      const u = await store.get(`users/${uid}`);
      if (!u) return [];
      if (Array.isArray(u.groupIds)) return u.groupIds;
      return u.groupId ? [u.groupId] : []; // данные старой версии
    },
    setGroupIds: (uid, ids) => store.set(`users/${uid}`, { groupIds: [...new Set(ids)].slice(0, 20) }),

    // ---------- Группа и вступление ----------
    async createGroup(uid, groupName, profile, ids) {
      const gid = 'g' + randomId(24);
      await store.set(G(gid), { name: groupName, adminUids: [uid], createdAt: now() });
      await store.set(M(gid, uid), { ...profileOf(profile, uid), role: 'admin', joinedAt: now() });
      await api.setGroupIds(uid, [...ids, gid]);
      await api.newInvite(gid, uid);
      return gid;
    },
    renameGroup: (gid, name) => store.update(G(gid), { name }),
    // Удаление группы админом: сначала всё вложенное, в конце сама группа
    // (правила проверяют админа по документу группы, поэтому он уходит последним).
    async deleteGroup(gid, uid) {
      const code = (await store.get(`${G(gid)}/admin/invite`))?.code;
      if (code) await store.remove(`invites/${code}`).catch(() => {});
      await store.remove(`${G(gid)}/admin/invite`).catch(() => {});
      // (Правила разрешают удалять группу, пока в ней один админ: другие сначала выходят сами.)
      for (const sub of ['requests', 'activity', 'members']) {
        const list = await store.list(`${G(gid)}/${sub}`);
        await Promise.all(list.filter((d) => !(sub === 'members' && d.id === uid)).map((d) => store.remove(`${G(gid)}/${sub}/${d.id}`)));
      }
      await store.remove(M(gid, uid));
      await store.remove(G(gid));
    },

    async newInvite(gid, uid) {
      const old = (await store.get(`${G(gid)}/admin/invite`))?.code;
      if (old) await store.remove(`invites/${old}`).catch(() => {});
      const code = 'i' + randomId(31);
      await store.set(`invites/${code}`, { groupId: gid, createdBy: uid, createdAt: now() });
      await store.set(`${G(gid)}/admin/invite`, { code });
      return code;
    },
    watchInvite: (gid, cb) => store.watchDoc(`${G(gid)}/admin/invite`, (d) => cb(d?.code || null)),

    async requestJoin(uid, code, profile, ids) {
      const inv = await store.get(`invites/${code.trim()}`);
      if (!inv?.groupId) { const e = new Error('bad-code'); e.code = 'bad-code'; throw e; }
      const gid = inv.groupId;
      if (ids.includes(gid)) { const e = new Error('Вы уже состоите в этой группе или ждёте подтверждения'); e.code = 'already-in'; throw e; }
      await api.setGroupIds(uid, [...ids, gid]);
      await store.remove(`${G(gid)}/requests/${uid}`).catch(() => {});
      await store.set(`${G(gid)}/requests/${uid}`, { ...profileOf(profile, uid), status: 'pending', code: code.trim(), createdAt: now() });
      api.ping({ type: 'join', gid });               // администраторам — уведомление о заявке
      return gid;
    },
    // ---------- Приглашение в группу изнутри приложения (ginvites/{gid}_{uid}) ----------
    watchGInvitesTo: (me, cb) => store.watchCol('ginvites', [['to', '==', me]], cb),
    watchGInvitesBy: (me, cb) => store.watchCol('ginvites', [['by', '==', me]], cb),
    async inviteToGroup(me, gid, to, { admin, groupName, byName }) {
      const id = `${gid}_${to}`;
      await store.set(`ginvites/${id}`, { gid, to, by: me, admin, groupName, byName, createdAt: now() });   // повтор = изменение, правила его не пустят
      api.ping({ type: 'ginvite', id });
    },
    removeGInvite: (id) => store.remove(`ginvites/${id}`),
    // Принять: пригласил админ — сразу становлюсь участником; иначе — заявка админам (как по коду).
    async acceptGInvite(me, inv, profile, ids) {
      const gid = inv.gid;
      await api.setGroupIds(me, [...ids.filter((x) => x !== gid), gid]);
      if (inv.admin) {
        await store.set(M(gid, me), { ...profileOf(profile, me), role: 'member', joinedAt: now() });
      } else {
        await store.remove(`${G(gid)}/requests/${me}`).catch(() => {});
        await store.set(`${G(gid)}/requests/${me}`, { ...profileOf(profile, me), status: 'pending', code: 'invite', createdAt: now() });
        api.ping({ type: 'join', gid });
      }
      await store.remove(`ginvites/${inv.id}`).catch(() => {});
    },
    watchRequest: (gid, uid, cb) => store.watchDoc(`${G(gid)}/requests/${uid}`, cb),
    watchRequests: (gid, cb) => store.watchCol(`${G(gid)}/requests`, [['status', '==', 'pending']], cb),
    async approve(gid, req) {
      await store.update(`${G(gid)}/requests/${req.id}`, { status: 'approved' });
      await store.set(M(gid, req.id), { ...profileOf(req, req.id), role: 'member', joinedAt: now() });
      api.ping({ type: 'join', gid, uid: req.id, stage: 'approved' });
    },
    deny: (gid, uid) => store.update(`${G(gid)}/requests/${uid}`, { status: 'denied' }),
    cancelRequest: (gid, uid) => store.remove(`${G(gid)}/requests/${uid}`),

    watchGroup: (gid, cb) => store.watchDoc(G(gid), cb),
    watchMembers: (gid, cb) => store.watchCol(`${G(gid)}/members`, [], cb),
    watchMember: (gid, uid, cb) => store.watchDoc(M(gid, uid), cb),
    removeMember: (gid, uid) => store.remove(M(gid, uid)),
    // Передать часть полномочий: добавить участника в админы (id дописывается в конец, как требуют правила).
    addAdmin: (gid, adminUids, uid) => store.update(G(gid), { adminUids: [...adminUids, uid] }),
    // Выход из группы. Админ сначала снимает с себя права; последнему админу выйти нельзя.
    async leaveGroup(gid, uid, ids, adminUids = []) {
      if (adminUids.includes(uid)) {
        if (adminUids.length < 2) { const e = new Error('Вы единственный администратор: назначьте другого или удалите группу'); e.code = 'last-admin'; throw e; }
        await store.update(G(gid), { adminUids: adminUids.filter((x) => x !== uid) });
      }
      await store.remove(M(gid, uid));
      await api.setGroupIds(uid, ids.filter((x) => x !== gid));
    },
    // Своя «визитка» хранится в каждой группе: при смене имени/аватара обновляем везде.
    updateProfile: (gids, uid, profile) => Promise.all(gids.map((gid) =>
      store.update(M(gid, uid), { name: profile.name, avatar: profile.avatar || '', color: profile.color, photo: profile.photo || '' }))),
    touch: (gid, uid) => store.set(`${G(gid)}/activity/${uid}`, { lastSeen: now() }).catch(() => {}),
    watchActivity: (gid, cb) => store.watchCol(`${G(gid)}/activity`, [], cb),

    // ---------- Адреса ----------
    watchAddress: (uid, cb) => store.watchDoc(`${P(uid)}/addresses/main`, cb),
    setAddress: (uid, a) => store.set(`${P(uid)}/addresses/main`, a),

    // ---------- Обмен желаниями (общий для всех групп) ----------
    watchLinksFrom: (me, cb) => store.watchCol('links', [['from', '==', me]], cb),
    watchLinksTo: (me, cb) => store.watchCol('links', [['to', '==', me]], cb),
    async sendLink(me, to, via) { await store.set(`links/${me}_${to}`, { from: me, to, via, status: 'pending', createdAt: now() }); api.ping({ type: 'link', id: `${me}_${to}`, stage: 'request' }); },
    async acceptLink(from, me) { await store.update(`links/${from}_${me}`, { status: 'active' }); api.ping({ type: 'link', id: `${from}_${me}`, stage: 'accepted' }); },
    declineLink: (from, me) => store.update(`links/${from}_${me}`, { status: 'declined', declinedAt: now() }),
    // Повторный запрос после отказа (правила разрешают отправителю убрать отклонённый запрос через 30 дней).
    async resendLink(me, to, via) { await store.remove(`links/${me}_${to}`); return api.sendLink(me, to, via); },
    removeLink: (from, to) => store.remove(`links/${from}_${to}`),

    // ---------- Желания ----------
    // Скрытые администратором желания не показываем нигде, но сообщаем их id: отметки друзей на них не удаляются.
    watchWishes: (owner, cb) => store.watchCol(`${P(owner)}/wishes`, [], (list, meta) =>
      cb(list.filter((w) => w.status !== 'hidden'), { ...meta, hidden: list.filter((w) => w.status === 'hidden').map((w) => w.id) })),
    // Желание хранится в двух частях: сам документ (с лёгким превью thumb) и полное фото
    // в people/{owner}/images/{id}. Так списки и лента не тянут тяжёлые картинки.
    // data.image: строка — записать фото; '' — убрать; undefined — не трогать.
    async saveWish(owner, id, data) {
      const clean = {};
      for (const k of ['title', 'url', 'note', 'price', 'shop', 'thumb', 'ny']) if (data[k]) clean[k] = data[k];
      clean.status = data.status || 'active';
      clean.updatedAt = now();
      const wid = id || 'w' + randomId(14);
      const path = `${P(owner)}/wishes/${wid}`;
      const imgPath = `${P(owner)}/images/${wid}`;
      // Сначала фото, потом желание: желание никогда не ссылается на ещё не записанную картинку.
      if (data.image) await store.set(imgPath, { data: data.image });
      else if (data.image === '') await store.remove(imgPath).catch(() => {});
      const old = id ? await store.get(path) : null;
      await store.set(path, { ...clean, createdAt: old?.createdAt || now() });
      return wid;
    },
    setWishStatus: (owner, id, status) => store.update(`${P(owner)}/wishes/${id}`, { status, updatedAt: now() }),
    async deleteWish(owner, id) {
      // В демо правил базы нет: повторяем запрет из firestore.rules (желание занято «Буду дарить»).
      if (store.mode === 'demo') {
        const w = await store.get(`${P(owner)}/wishes/${id}`);
        if (w?.status !== 'received' && await store.exists(`${P(owner)}/claims/${id}__lock`)) throw Object.assign(new Error('locked'), { code: 'permission-denied' });
      }
      await store.remove(`${P(owner)}/wishes/${id}`);
      await store.remove(`${P(owner)}/images/${id}`).catch(() => {});
    },
    async getImage(owner, id) { return (await store.get(`${P(owner)}/images/${id}`))?.data || ''; },
    // Перенос желания старого формата (фото внутри документа) в новый: тяжёлое фото уходит в images.
    async migrateWish(owner, w, thumb) {
      await store.set(`${P(owner)}/images/${w.id}`, { data: w.image });
      const { image, id, ...rest } = w;
      await store.set(`${P(owner)}/wishes/${w.id}`, { ...rest, thumb });
    },

    // ---------- Отметки о подарках (владелец их не видит) ----------
    watchClaims: (owner, cb) => store.watchCol(`${P(owner)}/claims`, [], cb),
    setClaim: (owner, wishId, me, status) => {
      const path = `${P(owner)}/claims/${wishId}__${me}`;
      return status
        ? store.set(path, { wishId, by: me, kind: 'claim', status, createdAt: now() })
        : store.remove(path);
    },
    // Скидываемся: моя сумма и/или цена подарка (если владелец её не указал) пишутся в мою же отметку.
    setPool: (owner, wishId, me, patch) => store.update(`${P(owner)}/claims/${wishId}__${me}`, patch),
    // Передумал(а): если сумма уже была названа — отметка остаётся со статусом «out» (остальные участники получат уведомление), иначе просто удаляется.
    async leavePool(owner, wishId, me, announced) {
      const path = `${P(owner)}/claims/${wishId}__${me}`;
      if (!announced) return store.remove(path);
      await store.update(path, { status: 'out', outAt: now() });
      api.ping({ type: 'poolout', owner, wishId });
    },
    // ---------- Push (Cloudflare Worker, worker/push.js) ----------
    // Запрос к Worker'у с токеном входа. В демо и без адреса Worker'а ничего не делает.
    async pushCall(path, body) {
      if (store.mode === 'demo' || !cfg.push?.url) return null;
      const r = await fetch(cfg.push.url.replace(/\/$/, '') + path, { method: 'POST', headers: { Authorization: `Bearer ${await auth.getIdToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error('push ' + r.status);
      return r.json();
    },
    // Сообщить Worker'у о событии. Он сам проверит его в базе и решит, кого уведомить; сбой не должен мешать действию.
    ping: (ev) => { api.pushCall('/event', ev).catch(() => {}); },
    // Журнал удалений для админки: сервер сам проверит в базе, было ли удаление или блокировка.
    logWishDelete: (wishId, title, result) => { api.pushCall('/wishdel', { wishId, title, result }).catch(() => {}); },
    // ---------- День рождения (день и месяц, «ММ-ДД») ----------
    watchInfo: (owner, cb) => store.watchDoc(`${P(owner)}/info/main`, cb),
    setBirthday: (me, mmdd) => store.set(`${P(me)}/info/main`, { birthday: mmdd }),
    // «Буду дарить» / «Куплено»: замок на желание. Занять может только один.
    async takeLock(owner, wishId, me, status) {
      const path = `${P(owner)}/claims/${wishId}__lock`;
      const cur = await store.get(path);
      if (cur && cur.by === me) return store.update(path, { status });
      return store.create(path, { wishId, by: me, kind: 'lock', status, createdAt: now() });
    },
    dropLock: (owner, wishId) => store.remove(`${P(owner)}/claims/${wishId}__lock`),

    // ---------- Доставка подарка ----------
    watchGiftsTo: (me, cb) => store.watchCol('gifts', [['to', '==', me]], cb),
    watchGiftsFrom: (me, cb) => store.watchCol('gifts', [['from', '==', me]], cb),
    // Подарки «от всех», на которые я скидывался(ась), но покупал другой.
    watchGiftsCo: (me, cb) => store.watchCol('gifts', [['co', 'array-contains', me]], cb),
    async createGift(me, to, wish, shop, co = []) {
      const id = `g${randomId(14)}`;
      await store.set(`gifts/${id}`, { from: me, to, wishId: wish.id, wishTitle: wish.title, shop, status: 'sent', createdAt: now(), ...(co.length ? { co: co.slice(0, 20) } : {}) });
      api.ping({ type: 'gift', id, stage: 'created' });
      if (co.length) api.ping({ type: 'giftco', id, stage: 'created' });
    },
    async giftReady(id) { await store.update(`gifts/${id}`, { status: 'ready', readyAt: now() }); api.ping({ type: 'gift', id, stage: 'ready' }); },
    // Отмена «Готов получить»: код (если уже приложен) стирается, даритель пришлёт новый после повторного «Готов».
    async giftUnready(id) { await store.update(`gifts/${id}`, { status: 'sent', unreadyAt: now(), codeImage: '' }); api.ping({ type: 'gift', id, stage: 'unready' }); },
    async giftCode(id, img) { await store.update(`gifts/${id}`, { codeImage: img, codeAt: now() }); api.ping({ type: 'gift', id, stage: 'code' }); },
    // Получено: код получения больше не нужен — затираем его, чтобы он не хранился в базе.
    async giftDone(id, pool) {
      await store.update(`gifts/${id}`, { status: 'done', doneAt: now(), codeImage: '' });
      api.ping({ type: 'gift', id, stage: 'done' });
      if (pool) api.ping({ type: 'giftco', id, stage: 'done' });
    },
    removeGift: (id) => store.remove(`gifts/${id}`),

    // ---------- «Свой подарок» (не из списка желаний) ----------
    // Пока даритель не нажмёт «Вручил(а)», это только его заметка-план: отметка kind:'own' в claims (получатель её не читает).
    // Остальные друзья видят лишь факт «готовит свой подарок». id отметки: own__{даритель}__{случайный}.
    async saveOwn(owner, me, cid, { title, note, image }) {
      const id = cid || `own__${me}__${randomId(8)}`;
      const old = cid ? await store.get(`${P(owner)}/claims/${id}`) : null;
      await store.set(`${P(owner)}/claims/${id}`, { wishId: '', by: me, kind: 'own', status: 'plan', title, note, ...(image ? { image } : {}), createdAt: old?.createdAt || now(), updatedAt: now() });
      return id;
    },
    removeOwn: (owner, cid) => store.remove(`${P(owner)}/claims/${cid}`),
    // Выбран способ вручения: план превращается в обычную карточку подарка (дальше тот же путь, что у желаний).
    async giveOwn(me, owner, plan, shop) {
      const id = `g${randomId(14)}`;
      await store.set(`gifts/${id}`, { from: me, to: owner, wishId: '', custom: true, wishTitle: plan.title, shop, status: 'sent', createdAt: now(), ...(plan.image ? { image: plan.image } : {}) });
      await store.remove(`${P(owner)}/claims/${plan.id}`);
      api.ping({ type: 'gift', id, stage: 'created' });
    },
    // Спасибо живёт у дарителя: people/{даритель}/thanks/{id подарка}. Создать можно один раз и только за полученный подарок.
    watchThanks: (owner, cb) => store.watchCol(`${P(owner)}/thanks`, [], cb),
    // Подарок «от всех»: спасибо получает каждый участник. Покупателю — последним: по его спасибо приложение
    // считает подарок поблагодарённым, а повтор после сбоя не споткнётся о уже записанные спасибо участникам.
    async sayThanks(me, gift) {
      const co = Array.isArray(gift.co) ? gift.co : [];
      const one = (giver) => store.set(`${P(giver)}/thanks/${gift.id}`, { from: me, to: giver, wishTitle: gift.wishTitle, createdAt: now() });
      for (const giver of co) await one(giver).catch(() => {});
      await one(gift.from);
      for (const giver of [gift.from, ...co]) api.ping({ type: 'thanks', giver, id: gift.id });
    },

    // ---------- Удаление аккаунта (на сервере, push-server/lib/account.js) ----------
    async deleteAccount() {
      if (!cfg.push?.url) throw new Error('Сервер недоступен, попробуйте позже');
      const r = await fetch(cfg.push.url.replace(/\/$/, '') + '/account', {
        method: 'POST', headers: { Authorization: `Bearer ${await auth.getIdToken(true)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'delete' })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Не удалось удалить аккаунт');
      return j;
    },

    // ---------- Превью ссылки ----------
    async preview(url) {
      if (store.mode === 'demo') {
        await new Promise((r) => setTimeout(r, 500));
        return { title: 'Товар по ссылке (демо-превью)', image: '', price: '', demo: true };
      }
      if (!cfg.previewUrl) return null;
      const token = await auth.getIdToken();
      const r = await fetch(`${cfg.previewUrl}?url=${encodeURIComponent(url)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      return r.json();
    }
  };
  return api;
}
