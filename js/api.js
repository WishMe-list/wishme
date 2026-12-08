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
      return gid;
    },
    watchRequest: (gid, uid, cb) => store.watchDoc(`${G(gid)}/requests/${uid}`, cb),
    watchRequests: (gid, cb) => store.watchCol(`${G(gid)}/requests`, [['status', '==', 'pending']], cb),
    async approve(gid, req) {
      await store.update(`${G(gid)}/requests/${req.id}`, { status: 'approved' });
      await store.set(M(gid, req.id), { ...profileOf(req, req.id), role: 'member', joinedAt: now() });
    },
    deny: (gid, uid) => store.update(`${G(gid)}/requests/${uid}`, { status: 'denied' }),
    cancelRequest: (gid, uid) => store.remove(`${G(gid)}/requests/${uid}`),

    watchGroup: (gid, cb) => store.watchDoc(G(gid), cb),
    watchMembers: (gid, cb) => store.watchCol(`${G(gid)}/members`, [], cb),
    watchMember: (gid, uid, cb) => store.watchDoc(M(gid, uid), cb),
    removeMember: (gid, uid) => store.remove(M(gid, uid)),
    async leaveGroup(gid, uid, ids) {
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
    sendLink: (me, to, via) => store.set(`links/${me}_${to}`, { from: me, to, via, status: 'pending', createdAt: now() }),
    acceptLink: (from, me) => store.update(`links/${from}_${me}`, { status: 'active' }),
    declineLink: (from, me) => store.update(`links/${from}_${me}`, { status: 'declined' }),
    removeLink: (from, to) => store.remove(`links/${from}_${to}`),

    // ---------- Желания ----------
    watchWishes: (owner, cb) => store.watchCol(`${P(owner)}/wishes`, [], cb),
    async saveWish(owner, id, data) {
      const clean = {};
      for (const k of ['title', 'url', 'note', 'image', 'price', 'shop']) if (data[k]) clean[k] = data[k];
      clean.status = data.status || 'active';
      clean.updatedAt = now();
      if (id) {
        const path = `${P(owner)}/wishes/${id}`;
        const old = await store.get(path);
        await store.set(path, { ...clean, createdAt: old?.createdAt || now() });
        return id;
      }
      const nid = 'w' + randomId(14);
      await store.set(`${P(owner)}/wishes/${nid}`, { ...clean, createdAt: now() });
      return nid;
    },
    deleteWish: (owner, id) => store.remove(`${P(owner)}/wishes/${id}`),

    // ---------- Отметки о подарках (владелец их не видит) ----------
    watchClaims: (owner, cb) => store.watchCol(`${P(owner)}/claims`, [], cb),
    setClaim: (owner, wishId, me, status) => {
      const path = `${P(owner)}/claims/${wishId}__${me}`;
      return status
        ? store.set(path, { wishId, by: me, kind: 'claim', status, createdAt: now() })
        : store.remove(path);
    },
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
    createGift: (me, to, wish, shop) => store.set(`gifts/g${randomId(14)}`,
      { from: me, to, wishId: wish.id, wishTitle: wish.title, shop, status: 'sent', createdAt: now() }),
    giftReady: (id) => store.update(`gifts/${id}`, { status: 'ready', readyAt: now() }),
    giftCode: (id, img) => store.update(`gifts/${id}`, { codeImage: img, codeAt: now() }),
    giftDone: (id) => store.update(`gifts/${id}`, { status: 'done', doneAt: now() }),
    removeGift: (id) => store.remove(`gifts/${id}`),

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
