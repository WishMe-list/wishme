// Тесты правил безопасности Firestore.
// Запуск:  npm run test:rules   (нужен Java 21+ и установленные зависимости)
import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, serverTimestamp
} from 'firebase/firestore';

const G = 'group_aaaaaaaaaaaaaaaaaaaaaaaa';     // id группы (>= 20 символов)
const CODE = 'invite_bbbbbbbbbbbbbbbbbbbbbbbb';  // код приглашения
const U = { admin: 'uAdmin', masha: 'uMasha', misha: 'uMisha', igor: 'uIgor', out: 'uOutsider', anna: 'uAnna' };

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-yawish',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
});
after(async () => { await env.cleanup(); });

// Контекст: вошёл с подтверждённой почтой / без подтверждения / аноним
const as = (uid) => env.authenticatedContext(uid, { email_verified: true }).firestore();
const asUnverified = (uid) => env.authenticatedContext(uid, { email_verified: false }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

const member = (name, role = 'member') =>
  ({ name, avatar: '🙂', color: '#ff6b57', photo: '', role, joinedAt: 1 });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, `groups/${G}`), { name: 'Семья', adminUids: [U.admin], createdAt: 1 });
    await setDoc(doc(db, `invites/${CODE}`), { groupId: G, createdBy: U.admin, createdAt: 1 });
    await setDoc(doc(db, `groups/${G}/members/${U.admin}`), member('Админ', 'admin'));
    await setDoc(doc(db, `groups/${G}/members/${U.masha}`), member('Маша'));
    await setDoc(doc(db, `groups/${G}/members/${U.misha}`), member('Миша'));
    await setDoc(doc(db, `groups/${G}/members/${U.igor}`), member('Игорь'));
    // Маша и Миша обменялись желаниями. Игорь — нет.
    await setDoc(doc(db, `links/${U.misha}_${U.masha}`),
      { from: U.misha, to: U.masha, via: G, status: 'active', createdAt: 1 });
    await setDoc(doc(db, `people/${U.masha}/wishes/w1`),
      { title: 'Тёплые носки', note: 'не розовые', status: 'active', createdAt: 1 });
    await setDoc(doc(db, `people/${U.masha}/addresses/main`), { ozon: 'Москва, Ленина 1' });
  });
});

const wishPath = (owner, id = 'w1') => `people/${owner}/wishes/${id}`;

describe('Вход (подтверждение почты не требуется)', () => {
  test('без входа нельзя ничего', async () => {
    await assertFails(getDoc(doc(anon(), `groups/${G}`)));
    await assertFails(getDoc(doc(anon(), `invites/${CODE}`)));
    await assertFails(getDoc(doc(anon(), wishPath(U.masha))));
  });
  test('неподтверждённая почта не мешает: участник работает, новичок может создать группу', async () => {
    await assertSucceeds(getDoc(doc(asUnverified(U.masha), `groups/${G}`)));
    await assertSucceeds(getDoc(doc(asUnverified(U.masha), wishPath(U.masha))));
    await assertSucceeds(getDoc(doc(asUnverified(U.out), `invites/${CODE}`)));
    await assertSucceeds(setDoc(doc(asUnverified(U.out), `groups/group_zzzzzzzzzzzzzzzzzzzzzz`),
      { name: 'X', adminUids: [U.out], createdAt: 1 }));
  });
});

describe('Группа и приглашения', () => {
  test('посторонний не читает группу, участников и список приглашений', async () => {
    const db = as(U.out);
    await assertFails(getDoc(doc(db, `groups/${G}`)));
    await assertFails(getDocs(collection(db, `groups/${G}/members`)));
    await assertFails(getDocs(collection(db, 'invites')));
  });
  test('посторонний может прочитать приглашение, только зная код', async () => {
    await assertSucceeds(getDoc(doc(as(U.out), `invites/${CODE}`)));
  });
  test('участник читает группу и список участников', async () => {
    const db = as(U.masha);
    await assertSucceeds(getDoc(doc(db, `groups/${G}`)));
    await assertSucceeds(getDocs(collection(db, `groups/${G}/members`)));
  });
  test('любой подтверждённый пользователь может создать СВОЮ группу', async () => {
    const id = 'group_cccccccccccccccccccccc';
    await assertSucceeds(setDoc(doc(as(U.out), `groups/${id}`), { name: 'Моя', adminUids: [U.out], createdAt: 1 }));
  });
  test('нельзя создать группу, назначив админом другого, или с коротким id', async () => {
    await assertFails(setDoc(doc(as(U.out), `groups/group_cccccccccccccccccccccc`), { name: 'Моя', adminUids: [U.masha], createdAt: 1 }));
    await assertFails(setDoc(doc(as(U.out), `groups/short`), { name: 'Моя', adminUids: [U.out], createdAt: 1 }));
  });
  test('только админ создаёт и удаляет приглашения', async () => {
    const code2 = 'invite_dddddddddddddddddddddd';
    await assertFails(setDoc(doc(as(U.masha), `invites/${code2}`), { groupId: G, createdBy: U.masha, createdAt: 1 }));
    await assertSucceeds(setDoc(doc(as(U.admin), `invites/${code2}`), { groupId: G, createdBy: U.admin, createdAt: 1 }));
    await assertFails(deleteDoc(doc(as(U.masha), `invites/${CODE}`)));
    await assertSucceeds(deleteDoc(doc(as(U.admin), `invites/${CODE}`)));
  });
  test('админ не может сделать админом себя в чужой группе', async () => {
    await assertFails(updateDoc(doc(as(U.masha), `groups/${G}`), { adminUids: [U.masha] }));
    await assertFails(updateDoc(doc(as(U.admin), `groups/${G}`), { adminUids: [U.admin, U.out] }));
    await assertSucceeds(updateDoc(doc(as(U.admin), `groups/${G}`), { name: 'Новая семья' }));
  });
});

describe('Заявки и подтверждение админом', () => {
  test('заявку можно подать с верным кодом и только за себя', async () => {
    const db = as(U.out);
    await assertSucceeds(setDoc(doc(db, `groups/${G}/requests/${U.out}`),
      { name: 'Новичок', status: 'pending', code: CODE, createdAt: 1 }));
  });
  test('заявка с неверным кодом, за другого или сразу «одобрена» — отказ', async () => {
    const db = as(U.out);
    await assertFails(setDoc(doc(db, `groups/${G}/requests/${U.out}`),
      { name: 'Н', status: 'pending', code: 'invite_wrong_wrong_wrong_wrong', createdAt: 1 }));
    await assertFails(setDoc(doc(db, `groups/${G}/requests/${U.anna}`),
      { name: 'Н', status: 'pending', code: CODE, createdAt: 1 }));
    await assertFails(setDoc(doc(db, `groups/${G}/requests/${U.out}`),
      { name: 'Н', status: 'approved', code: CODE, createdAt: 1 }));
  });
  test('сам себя в участники записать нельзя', async () => {
    await assertFails(setDoc(doc(as(U.out), `groups/${G}/members/${U.out}`), member('Хакер', 'admin')));
    await assertFails(setDoc(doc(as(U.out), `groups/${G}/members/${U.out}`), member('Хакер')));
  });
  test('заявку читает только её автор и админ; одобряет только админ', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/${G}/requests/${U.out}`),
        { name: 'Новичок', status: 'pending', code: CODE, createdAt: 1 });
    });
    await assertSucceeds(getDoc(doc(as(U.out), `groups/${G}/requests/${U.out}`)));
    await assertSucceeds(getDoc(doc(as(U.admin), `groups/${G}/requests/${U.out}`)));
    await assertFails(getDoc(doc(as(U.masha), `groups/${G}/requests/${U.out}`)));
    await assertFails(updateDoc(doc(as(U.out), `groups/${G}/requests/${U.out}`), { status: 'approved' }));
    await assertFails(updateDoc(doc(as(U.masha), `groups/${G}/requests/${U.out}`), { status: 'approved' }));
    await assertSucceeds(updateDoc(doc(as(U.admin), `groups/${G}/requests/${U.out}`), { status: 'approved' }));
  });
  test('админ создаёт участника только после одобрения заявки', async () => {
    const db = as(U.admin);
    await assertFails(setDoc(doc(db, `groups/${G}/members/${U.out}`), member('Новичок')));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/${G}/requests/${U.out}`),
        { name: 'Новичок', status: 'approved', code: CODE, createdAt: 1 });
    });
    await assertSucceeds(setDoc(doc(db, `groups/${G}/members/${U.out}`), member('Новичок')));
    // и теперь новичок видит группу
    await assertSucceeds(getDoc(doc(as(U.out), `groups/${G}`)));
  });
  test('участник не может создать другого участника', async () => {
    await assertFails(setDoc(doc(as(U.masha), `groups/${G}/members/${U.anna}`), member('Анна')));
  });
});

describe('Профиль участника', () => {
  test('участник правит имя и аватар, но не роль и не чужую визитку', async () => {
    const mdoc = doc(as(U.masha), `groups/${G}/members/${U.masha}`);
    await assertSucceeds(updateDoc(mdoc, { name: 'Мария', avatar: '🦊' }));
    await assertFails(updateDoc(mdoc, { role: 'admin' }));
    await assertFails(updateDoc(mdoc, { joinedAt: 5 }));
    await assertFails(updateDoc(mdoc, { hack: 'x' }));
    await assertFails(updateDoc(doc(as(U.masha), `groups/${G}/members/${U.misha}`), { name: 'Взлом' }));
  });
  test('удалить участника может админ, но не другой участник', async () => {
    await assertFails(deleteDoc(doc(as(U.misha), `groups/${G}/members/${U.masha}`)));
    await assertSucceeds(deleteDoc(doc(as(U.admin), `groups/${G}/members/${U.masha}`)));
  });
});

describe('Желания и обмен', () => {
  test('владелец читает и пишет свои желания', async () => {
    const db = as(U.masha);
    await assertSucceeds(getDoc(doc(db, wishPath(U.masha))));
    await assertSucceeds(setDoc(doc(db, wishPath(U.masha, 'w2')), { title: 'Книга', status: 'active', createdAt: 1 }));
    await assertSucceeds(deleteDoc(doc(db, wishPath(U.masha, 'w2'))));
  });
  test('чужие желания нельзя ни писать, ни менять', async () => {
    await assertFails(setDoc(doc(as(U.misha), wishPath(U.masha, 'w9')), { title: 'Подмена', status: 'active', createdAt: 1 }));
    await assertFails(updateDoc(doc(as(U.misha), wishPath(U.masha)), { title: 'Взлом' }));
    await assertFails(deleteDoc(doc(as(U.misha), wishPath(U.masha))));
  });
  test('с подтверждённым обменом желания видны (в обе стороны)', async () => {
    await assertSucceeds(getDoc(doc(as(U.misha), wishPath(U.masha))));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), wishPath(U.misha)), { title: 'Часы', status: 'active', createdAt: 1 });
    });
    await assertSucceeds(getDoc(doc(as(U.masha), wishPath(U.misha))));
  });
  test('БЕЗ обмена желания НЕ видны: ни документ, ни список', async () => {
    const db = as(U.igor);
    await assertFails(getDoc(doc(db, wishPath(U.masha))));
    await assertFails(getDocs(collection(db, `people/${U.masha}/wishes`)));
    await assertFails(getDoc(doc(db, `people/${U.masha}/addresses/main`)));
  });
  test('посторонний (не из группы) не видит желания, даже зная пути', async () => {
    await assertFails(getDoc(doc(as(U.out), wishPath(U.masha))));
  });
  test('запрос на обмен не открывает доступ, пока адресат не принял', async () => {
    const db = as(U.igor);
    await assertSucceeds(setDoc(doc(db, `links/${U.igor}_${U.masha}`),
      { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: 1 }));
    await assertFails(getDoc(doc(db, wishPath(U.masha))));
  });
  test('нельзя создать запрос сразу «active», от чужого имени или с неверным id', async () => {
    const db = as(U.igor);
    await assertFails(setDoc(doc(db, `links/${U.igor}_${U.masha}`),
      { from: U.igor, to: U.masha, via: G, status: 'active', createdAt: 1 }));
    await assertFails(setDoc(doc(db, `links/${U.misha}_${U.igor}`),
      { from: U.misha, to: U.igor, via: G, status: 'pending', createdAt: 1 }));
    await assertFails(setDoc(doc(db, `links/wrongid`),
      { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: 1 }));
  });
  test('принять может только адресат; отправитель — нет; после принятия видно', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `links/${U.igor}_${U.masha}`),
        { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: 1 });
    });
    const lp = `links/${U.igor}_${U.masha}`;
    await assertFails(updateDoc(doc(as(U.igor), lp), { status: 'active' }));
    await assertFails(updateDoc(doc(as(U.misha), lp), { status: 'active' }));
    await assertSucceeds(updateDoc(doc(as(U.masha), lp), { status: 'active' }));
    await assertSucceeds(getDoc(doc(as(U.igor), wishPath(U.masha))));
  });
  test('свежий отказ: отправитель не может ни снять запрос, ни отправить заново', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `links/${U.igor}_${U.masha}`),
        { from: U.igor, to: U.masha, via: G, status: 'declined', declinedAt: Date.now(), createdAt: 1 });
    });
    const lp = `links/${U.igor}_${U.masha}`;
    await assertFails(deleteDoc(doc(as(U.igor), lp)));
    await assertFails(setDoc(doc(as(U.igor), lp), { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: 2 }));
    await assertFails(getDoc(doc(as(U.igor), wishPath(U.masha))));
  });
  test('отказ старше 30 дней (и старые записи без declinedAt): можно убрать и отправить снова', async () => {
    const lp = `links/${U.igor}_${U.masha}`;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), lp), { from: U.igor, to: U.masha, via: G, status: 'declined', declinedAt: Date.now() - 31 * 864e5, createdAt: 1 });
    });
    await assertSucceeds(deleteDoc(doc(as(U.igor), lp)));
    await assertSucceeds(setDoc(doc(as(U.igor), lp), { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: Date.now() }));
    // старая запись без declinedAt считается от createdAt
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), lp), { from: U.igor, to: U.masha, via: G, status: 'declined', createdAt: 1 });
    });
    await assertSucceeds(deleteDoc(doc(as(U.igor), lp)));
  });
  test('адресат отклоняет с отметкой времени; посторонние поля менять нельзя', async () => {
    const lp = `links/${U.igor}_${U.masha}`;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), lp), { from: U.igor, to: U.masha, via: G, status: 'pending', createdAt: 1 });
    });
    await assertFails(updateDoc(doc(as(U.masha), lp), { status: 'declined', via: 'x' }));
    await assertSucceeds(updateDoc(doc(as(U.masha), lp), { status: 'declined', declinedAt: Date.now() }));
  });
  test('любая из сторон может разорвать обмен; доступ пропадает у обоих', async () => {
    await assertSucceeds(deleteDoc(doc(as(U.masha), `links/${U.misha}_${U.masha}`)));
    await assertFails(getDoc(doc(as(U.misha), wishPath(U.masha))));
  });
  test('чужую связь читать нельзя', async () => {
    await assertFails(getDoc(doc(as(U.igor), `links/${U.misha}_${U.masha}`)));
  });
  test('создать запрос на обмен можно только с тем, кто в той же группе (via)', async () => {
    const other = 'group_ffffffffffffffffffffff';
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/${other}`), { name: 'Друзья', adminUids: [U.anna], createdAt: 1 });
      await setDoc(doc(ctx.firestore(), `groups/${other}/members/${U.anna}`), member('Анна', 'admin'));
      await setDoc(doc(ctx.firestore(), `groups/${other}/members/${U.masha}`), member('Маша'));
    });
    // Маша с Анной состоят в группе «Друзья» — запрос через неё разрешён
    await assertSucceeds(setDoc(doc(as(U.masha), `links/${U.masha}_${U.anna}`),
      { from: U.masha, to: U.anna, via: other, status: 'pending', createdAt: 1 }));
    // но указать группу, где адресата нет, нельзя
    await assertFails(setDoc(doc(as(U.igor), `links/${U.igor}_${U.anna}`),
      { from: U.igor, to: U.anna, via: other, status: 'pending', createdAt: 1 }));
    await assertFails(setDoc(doc(as(U.igor), `links/${U.igor}_${U.anna}`),
      { from: U.igor, to: U.anna, via: G, status: 'pending', createdAt: 1 }));
    // посторонний вообще не может предложить обмен
    await assertFails(setDoc(doc(as(U.out), `links/${U.out}_${U.masha}`),
      { from: U.out, to: U.masha, via: G, status: 'pending', createdAt: 1 }));
  });
  test('обмен не привязан к группе: после выхода из группы доступ сохраняется, пока обмен жив', async () => {
    await assertSucceeds(getDoc(doc(as(U.misha), wishPath(U.masha))));
    await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), `groups/${G}/members/${U.misha}`)); });
    await assertSucceeds(getDoc(doc(as(U.misha), wishPath(U.masha))));
    // а чтобы это прекратить, достаточно разорвать обмен
    await assertSucceeds(deleteDoc(doc(as(U.masha), `links/${U.misha}_${U.masha}`)));
    await assertFails(getDoc(doc(as(U.misha), wishPath(U.masha))));
  });
  test('группа сама по себе желания не открывает: коллега по группе без обмена не видит', async () => {
    await assertFails(getDoc(doc(as(U.admin), wishPath(U.masha))));
  });  test('картинка слишком большого размера отклоняется', async () => {
    await assertFails(setDoc(doc(as(U.masha), wishPath(U.masha, 'big')),
      { title: 'Огромное', image: 'x'.repeat(460000), status: 'active', createdAt: 1 }));
    await assertFails(setDoc(doc(as(U.masha), wishPath(U.masha, 'extra')),
      { title: 'Лишнее поле', hack: 1, status: 'active', createdAt: 1 }));
  });
});

describe('Фото желаний: превью в желании, полное фото отдельно', () => {
  const ip = (owner, id = 'w1') => `people/${owner}/images/${id}`;
  test('владелец пишет превью и полное фото; лимиты размера соблюдаются', async () => {
    const db = as(U.masha);
    await assertSucceeds(setDoc(doc(db, ip(U.masha)), { data: 'data:image/jpeg;base64,' + 'A'.repeat(1000) }));
    await assertSucceeds(setDoc(doc(db, wishPath(U.masha, 'w3')), { title: 'С превью', thumb: 'data:image/jpeg;base64,' + 'A'.repeat(30000), status: 'active', createdAt: 1 }));
    await assertFails(setDoc(doc(db, wishPath(U.masha, 'w4')), { title: 'Тяжёлое превью', thumb: 'x'.repeat(41000), status: 'active', createdAt: 1 }));
    await assertFails(setDoc(doc(db, ip(U.masha, 'w5')), { data: 'x'.repeat(460000) }));
    await assertFails(setDoc(doc(db, ip(U.masha, 'w6')), { data: 'ok', extra: 1 }));
    await assertFails(setDoc(doc(db, ip(U.masha, 'w7')), { data: '' }));
  });
  test('полное фото видят только владелец и те, у кого обмен; чужой не пишет', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), ip(U.masha)), { data: 'data:image/jpeg;base64,AAA' }); });
    await assertSucceeds(getDoc(doc(as(U.masha), ip(U.masha))));
    await assertSucceeds(getDoc(doc(as(U.misha), ip(U.masha))));     // обмен есть
    await assertFails(getDoc(doc(as(U.igor), ip(U.masha))));         // обмена нет
    await assertFails(getDoc(doc(as(U.out), ip(U.masha))));
    await assertFails(setDoc(doc(as(U.misha), ip(U.masha)), { data: 'подмена' }));
    await assertFails(deleteDoc(doc(as(U.misha), ip(U.masha))));
    await assertSucceeds(deleteDoc(doc(as(U.masha), ip(U.masha))));
  });
});

describe('Адреса пунктов выдачи', () => {
  test('видит владелец и тот, у кого обмен; остальные — нет', async () => {
    const p = `people/${U.masha}/addresses/main`;
    await assertSucceeds(getDoc(doc(as(U.masha), p)));
    await assertSucceeds(getDoc(doc(as(U.misha), p)));
    await assertFails(getDoc(doc(as(U.igor), p)));
    await assertFails(setDoc(doc(as(U.misha), p), { ozon: 'Подмена' }));
    await assertSucceeds(setDoc(doc(as(U.masha), p), { ozon: 'Новый адрес', wb: 'WB 5' }));
    await assertSucceeds(setDoc(doc(as(U.masha), p), { ozon: 'А', ozon2: 'Б', extra: [{ name: 'Читай-город', address: 'Ленина 5' }] }));
    await assertFails(setDoc(doc(as(U.masha), p), { extra: [{ name: '', address: 'Ленина 5' }] }));
    await assertFails(setDoc(doc(as(U.masha), p), { extra: Array(11).fill({ name: 'x', address: 'y' }) }));
  });
});

describe('Отметки о подарках: владелец ничего не видит', () => {
  const cp = (id) => `people/${U.masha}/claims/${id}`;
  const claim = (status = 'looking') => ({ wishId: 'w1', by: U.misha, kind: 'claim', status, createdAt: 1 });
  const lock = (by, status = 'will') => ({ wishId: 'w1', by, kind: 'lock', status, createdAt: 1 });

  test('тот, кто видит список, ставит отметку; владелец НЕ читает', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), claim()));
    await assertFails(getDoc(doc(as(U.masha), cp(`w1__${U.misha}`))));
    await assertFails(getDocs(collection(as(U.masha), `people/${U.masha}/claims`)));
  });
  test('владелец не может ставить отметки на свои желания', async () => {
    await assertFails(setDoc(doc(as(U.masha), cp(`w1__${U.masha}`)),
      { wishId: 'w1', by: U.masha, kind: 'claim', status: 'looking', createdAt: 1 }));
  });
  test('тот, кто не видит список, не ставит и не читает отметки', async () => {
    await assertFails(setDoc(doc(as(U.igor), cp(`w1__${U.igor}`)),
      { wishId: 'w1', by: U.igor, kind: 'claim', status: 'looking', createdAt: 1 }));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), cp(`w1__${U.misha}`)), claim());
    });
    await assertFails(getDoc(doc(as(U.igor), cp(`w1__${U.misha}`))));
  });
  test('нельзя поставить отметку от чужого имени или с чужим id', async () => {
    await assertFails(setDoc(doc(as(U.misha), cp(`w1__${U.admin}`)), claim()));
    await assertFails(setDoc(doc(as(U.misha), cp('w1__lock')), claim()));
    await assertFails(setDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), { ...claim(), by: U.admin }));
  });
  test('замок: «буду дарить» берёт только один, второй получает отказ', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/${G}/members/${U.anna}`), member('Анна'));
      await setDoc(doc(ctx.firestore(), `links/${U.anna}_${U.masha}`),
        { from: U.anna, to: U.masha, via: G, status: 'active', createdAt: 1 });
    });
    await assertSucceeds(setDoc(doc(as(U.misha), cp('w1__lock')), lock(U.misha)));
    await assertFails(setDoc(doc(as(U.anna), cp('w1__lock')), lock(U.anna)));
    await assertFails(updateDoc(doc(as(U.anna), cp('w1__lock')), { by: U.anna }));
    await assertFails(deleteDoc(doc(as(U.anna), cp('w1__lock'))));
    // сам хозяин замка повышает статус и снимает замок
    await assertSucceeds(updateDoc(doc(as(U.misha), cp('w1__lock')), { status: 'bought' }));
    await assertSucceeds(deleteDoc(doc(as(U.misha), cp('w1__lock'))));
    await assertSucceeds(setDoc(doc(as(U.anna), cp('w1__lock')), lock(U.anna)));
  });
  test('нельзя подменить тип отметки при обновлении', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), claim()));
    await assertFails(updateDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), { kind: 'lock', status: 'bought' }));
    await assertFails(updateDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), { status: 'whatever' }));
  });
  test('складчина: сумма и цена — числа; «передумал» — статус out с outAt', async () => {
    const id = cp(`w1__${U.misha}`);
    await assertSucceeds(setDoc(doc(as(U.misha), id), claim('pool')));
    await assertSucceeds(updateDoc(doc(as(U.misha), id), { amount: 500 }));
    await assertSucceeds(updateDoc(doc(as(U.misha), id), { target: 3000 }));
    await assertFails(updateDoc(doc(as(U.misha), id), { amount: -5 }));
    await assertFails(updateDoc(doc(as(U.misha), id), { amount: '500' }));
    await assertFails(updateDoc(doc(as(U.misha), id), { target: 0 }));
    await assertFails(updateDoc(doc(as(U.misha), id), { extra: 1 }));
    await assertSucceeds(updateDoc(doc(as(U.misha), id), { status: 'out', outAt: 5 }));
    await assertFails(updateDoc(doc(as(U.misha), id), { status: 'looking', outAt: 6 }));
  });
  test('складчина: чужую сумму менять нельзя, у замка сумм нет', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), cp(`w1__${U.misha}`)), { ...claim('pool'), amount: 300 }));
    await assertFails(updateDoc(doc(as(U.admin), cp(`w1__${U.misha}`)), { amount: 1 }));
    await assertFails(setDoc(doc(as(U.misha), cp('w1__lock')), { ...lock(U.misha), amount: 100 }));
  });
});

describe('День рождения', () => {
  const ip = (u) => `people/${u}/info/main`;
  test('своё — можно в формате ММ-ДД или пустое; чужое и мусор — нельзя', async () => {
    await assertSucceeds(setDoc(doc(as(U.masha), ip(U.masha)), { birthday: '03-12' }));
    await assertSucceeds(setDoc(doc(as(U.masha), ip(U.masha)), { birthday: '' }));
    await assertFails(setDoc(doc(as(U.masha), ip(U.masha)), { birthday: '2000-03-12' }));
    await assertFails(setDoc(doc(as(U.masha), ip(U.masha)), { birthday: '13-01' }));
    await assertFails(setDoc(doc(as(U.masha), ip(U.masha)), { birthday: '03-12', extra: 1 }));
    await assertFails(setDoc(doc(as(U.misha), ip(U.masha)), { birthday: '03-12' }));
  });
  test('видят тот, с кем обмен, и сам владелец; посторонние — нет', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), ip(U.masha)), { birthday: '03-12' }); });
    await assertSucceeds(getDoc(doc(as(U.masha), ip(U.masha))));
    await assertSucceeds(getDoc(doc(as(U.misha), ip(U.masha))));
    await assertFails(getDoc(doc(as(U.igor), ip(U.masha))));
  });
});

describe('Подарки на пункт выдачи', () => {
  const gp = (id) => `gifts/${id}`;
  const gift = () => ({ from: U.misha, to: U.masha, wishId: 'w1', wishTitle: 'Тёплые носки', shop: 'ozon', status: 'sent', createdAt: 1 });
  const seed = async (data = gift()) => env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), gp('g1')), data);
  });

  test('подарок создаёт только тот, кто видит список получателя', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), gp('g1')), gift()));
    await assertFails(setDoc(doc(as(U.igor), gp('g2')), { ...gift(), from: U.igor }));
    await assertFails(setDoc(doc(as(U.misha), gp('g3')), { ...gift(), from: U.admin }));
    await assertFails(setDoc(doc(as(U.misha), gp('g4')), { ...gift(), status: 'ready' }));
    await assertFails(setDoc(doc(as(U.misha), gp('g5')), { ...gift(), shop: 'ebay' }));
  });
  test('читают только даритель и получатель', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(as(U.misha), gp('g1'))));
    await assertSucceeds(getDoc(doc(as(U.masha), gp('g1'))));
    await assertFails(getDoc(doc(as(U.igor), gp('g1'))));
    await assertFails(getDoc(doc(as(U.admin), gp('g1'))));
    await assertSucceeds(getDocs(query(collection(as(U.masha), `gifts`), where('to', '==', U.masha))));
    await assertFails(getDocs(collection(as(U.igor), `gifts`)));
  });
  test('«Готов получить» нажимает только получатель', async () => {
    await seed();
    await assertFails(updateDoc(doc(as(U.misha), gp('g1')), { status: 'ready', readyAt: 2 }));
    await assertFails(updateDoc(doc(as(U.igor), gp('g1')), { status: 'ready', readyAt: 2 }));
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'ready', readyAt: 2 }));
  });
  test('код получения прикладывается только когда получатель готов', async () => {
    await seed();
    await assertFails(updateDoc(doc(as(U.misha), gp('g1')), { codeImage: 'data:image/jpeg;base64,AAA', codeAt: 3 }));
    await seed({ ...gift(), status: 'ready' });
    await assertSucceeds(updateDoc(doc(as(U.misha), gp('g1')), { codeImage: 'data:image/jpeg;base64,AAA', codeAt: 3 }));
    await assertFails(updateDoc(doc(as(U.masha), gp('g1')), { codeImage: 'data:image/jpeg;base64,BBB', codeAt: 4 }));
    await assertFails(updateDoc(doc(as(U.misha), gp('g1')), { to: U.igor }));
  });
  test('получатель отмечает «получено» только из статуса «готов»', async () => {
    await seed({ ...gift(), status: 'ready' });
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'done', doneAt: 5 }));
    await assertFails(updateDoc(doc(as(U.masha), gp('g1')), { status: 'sent' }));
  });
  test('отменить готовность может только получатель, код при этом стирается', async () => {
    await seed({ ...gift(), status: 'ready', codeImage: 'data:image/jpeg;base64,AAA', codeAt: 3 });
    await assertFails(updateDoc(doc(as(U.misha), gp('g1')), { status: 'sent', unreadyAt: 4, codeImage: '' }));
    await assertFails(updateDoc(doc(as(U.masha), gp('g1')), { status: 'sent', unreadyAt: 4 }));
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'sent', unreadyAt: 4, codeImage: '' }));
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'ready', readyAt: 6 }));
  });
  test('при «получено» код получения затирается; подменить его нельзя', async () => {
    await seed({ ...gift(), status: 'ready', codeImage: 'data:image/jpeg;base64,AAA', codeAt: 3 });
    await assertFails(updateDoc(doc(as(U.masha), gp('g1')), { status: 'done', doneAt: 5, codeImage: 'data:image/jpeg;base64,ZZZ' }));
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'done', doneAt: 5, codeImage: '' }));
    const s = await getDoc(doc(as(U.misha), gp('g1')));
    if (s.data().codeImage !== '') throw new Error('код должен быть пуст');
  });
});

describe('Подарок не через пункт выдачи (другой сайт, лично)', () => {
  const gp = (id) => `gifts/${id}`;
  const gift = (shop) => ({ from: U.misha, to: U.masha, wishId: 'w1', wishTitle: 'Тёплые носки', shop, status: 'sent', createdAt: 1 });
  const seed = async (shop) => env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), gp('g1')), gift(shop)); });
  test('способы «other» и «hand» разрешены, чужие — нет', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), gp('g1')), gift('other')));
    await assertSucceeds(setDoc(doc(as(U.misha), gp('g2')), gift('hand')));
    await assertFails(setDoc(doc(as(U.misha), gp('g3')), gift('ebay')));
  });
  test('получатель подтверждает получение сразу из «sent» только для other/hand', async () => {
    await seed('hand');
    await assertFails(updateDoc(doc(as(U.misha), gp('g1')), { status: 'done', doneAt: 2, codeImage: '' }));   // даритель не может
    await assertSucceeds(updateDoc(doc(as(U.masha), gp('g1')), { status: 'done', doneAt: 2, codeImage: '' }));
    await seed('ozon');
    await assertFails(updateDoc(doc(as(U.masha), gp('g1')), { status: 'done', doneAt: 2, codeImage: '' }));   // Ozon/WB — только через «готов» и код
  });
});

describe('Спасибо за подарок', () => {
  const gp = (id) => `gifts/${id}`;
  const tp = (giver, id) => `people/${giver}/thanks/${id}`;
  const thanks = () => ({ from: U.masha, to: U.misha, wishTitle: 'Тёплые носки', createdAt: 9 });
  const seed = async (status) => env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), gp('g1')), { from: U.misha, to: U.masha, wishId: 'w1', wishTitle: 'Тёплые носки', shop: 'ozon', status, createdAt: 1, doneAt: Date.now() });
  });

  test('сказать спасибо можно только за полученный подарок', async () => {
    await seed('ready');
    await assertFails(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), thanks()));
    await seed('done');
    await assertSucceeds(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), thanks()));
  });
  test('благодарит только получатель этого подарка, и только дарителя', async () => {
    await seed('done');
    await assertFails(setDoc(doc(as(U.misha), tp(U.misha, 'g1')), { ...thanks(), from: U.misha }));   // сам себе
    await assertFails(setDoc(doc(as(U.igor), tp(U.misha, 'g1')), { ...thanks(), from: U.igor }));      // не получатель
    await assertFails(setDoc(doc(as(U.masha), tp(U.igor, 'g1')), { ...thanks(), to: U.igor }));        // не даритель подарка
    await assertFails(setDoc(doc(as(U.masha), tp(U.misha, 'g_nope')), thanks()));                      // подарка нет
    await assertFails(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), { ...thanks(), extra: 1 }));
  });
  test('одно спасибо на подарок: изменить и удалить нельзя', async () => {
    await seed('done');
    await assertSucceeds(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), thanks()));
    await assertFails(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), { ...thanks(), wishTitle: 'Другое' }));
    await assertFails(deleteDoc(doc(as(U.masha), tp(U.misha, 'g1'))));
    await assertFails(deleteDoc(doc(as(U.misha), tp(U.misha, 'g1'))));
  });
  test('счётчик видят только те, кто видит даритель (обмен желаниями)', async () => {
    await seed('done');
    await assertSucceeds(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), thanks()));
    await assertSucceeds(getDocs(collection(as(U.misha), `people/${U.misha}/thanks`)));
    await assertSucceeds(getDocs(collection(as(U.masha), `people/${U.misha}/thanks`)));
    await assertFails(getDocs(collection(as(U.igor), `people/${U.misha}/thanks`)));
  });
  test('даритель не убирает карточку «получено» до спасибо (14 дней), получатель — может', async () => {
    await seed('done');
    await assertFails(deleteDoc(doc(as(U.misha), gp('g1'))));
    await assertSucceeds(setDoc(doc(as(U.masha), tp(U.misha, 'g1')), thanks()));
    await assertSucceeds(deleteDoc(doc(as(U.misha), gp('g1'))));
    await seed('done');
    await assertSucceeds(deleteDoc(doc(as(U.masha), gp('g1'))));
  });
});

describe('Создание группы целиком (как делает приложение)', () => {
  test('новый пользователь проходит все шаги: группа, участник, users, приглашение, чтение кода', async () => {
    const db = as(U.out); const gid = 'group_newnewnewnewnewnewnew';
    await assertSucceeds(setDoc(doc(db, `groups/${gid}`), { name: 'Новая', adminUids: [U.out], createdAt: 1 }));
    await assertSucceeds(setDoc(doc(db, `groups/${gid}/members/${U.out}`),
      { name: 'Я', avatar: '', color: '#ef4444', photo: '', role: 'admin', joinedAt: 1 }));
    await assertSucceeds(setDoc(doc(db, `users/${U.out}`), { groupIds: [gid] }));
    await assertSucceeds(getDoc(doc(db, `groups/${gid}/admin/invite`)));          // чтение (документа ещё нет)
    await assertSucceeds(setDoc(doc(db, `invites/invite_eeeeeeeeeeeeeeeeeeeeeeee`), { groupId: gid, createdBy: U.out, createdAt: 1 }));
    await assertSucceeds(setDoc(doc(db, `groups/${gid}/admin/invite`), { code: 'invite_eeeeeeeeeeeeeeeeeeeeeeee' }));
    await assertSucceeds(getDoc(doc(db, `groups/${gid}/admin/invite`)));
    await assertSucceeds(getDoc(doc(db, `groups/${gid}`)));
  });
  test('код приглашения в admin/invite не читают ни участники, ни посторонние', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/${G}/admin/invite`), { code: CODE });
    });
    await assertSucceeds(getDoc(doc(as(U.admin), `groups/${G}/admin/invite`)));
    await assertFails(getDoc(doc(as(U.masha), `groups/${G}/admin/invite`)));
    await assertFails(getDoc(doc(as(U.out), `groups/${G}/admin/invite`)));
    await assertFails(setDoc(doc(as(U.masha), `groups/${G}/admin/invite`), { code: 'x' }));
  });
});

describe('Администраторы группы', () => {
  const gp = `groups/${G}`;
  test('админ назначает участника вторым админом (id в конец списка); чужого человека — нет', async () => {
    await assertSucceeds(updateDoc(doc(as(U.admin), gp), { adminUids: [U.admin, U.masha] }));
    await assertFails(updateDoc(doc(as(U.admin), gp), { adminUids: [U.admin, U.out] }));            // не участник
    await assertFails(updateDoc(doc(as(U.admin), gp), { adminUids: [U.masha, U.admin] }));          // не в конец
    await assertFails(updateDoc(doc(as(U.admin), gp), { adminUids: [U.admin, U.masha, U.misha] })); // двоих сразу
  });
  test('обычный участник себя админом не делает', async () => {
    await assertFails(updateDoc(doc(as(U.masha), gp), { adminUids: [U.admin, U.masha] }));
    await assertFails(updateDoc(doc(as(U.masha), gp), { adminUids: [U.masha] }));
  });
  test('админ может снять права только с себя и только если останется другой админ', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), gp), { name: 'Семья', adminUids: [U.admin, U.masha], createdAt: 1 }); });
    await assertFails(updateDoc(doc(as(U.admin), gp), { adminUids: [U.admin] }));      // нельзя убрать другого
    await assertSucceeds(updateDoc(doc(as(U.admin), gp), { adminUids: [U.masha] }));   // себя — можно
    await assertFails(updateDoc(doc(as(U.masha), gp), { adminUids: [] }));             // последний остаться должен
  });
  test('вышедший админ дальше выходит из группы как обычный участник', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), gp), { name: 'Семья', adminUids: [U.admin, U.masha], createdAt: 1 }); });
    await assertSucceeds(updateDoc(doc(as(U.admin), gp), { adminUids: [U.masha] }));
    await assertSucceeds(deleteDoc(doc(as(U.admin), `groups/${G}/members/${U.admin}`)));
    await assertFails(updateDoc(doc(as(U.admin), gp), { name: 'Захват' }));
  });
  test('админ не может удалить другого админа из участников (тот выходит сам)', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), gp), { name: 'Семья', adminUids: [U.admin, U.masha], createdAt: 1 }); });
    await assertFails(deleteDoc(doc(as(U.admin), `groups/${G}/members/${U.masha}`)));
    await assertSucceeds(deleteDoc(doc(as(U.admin), `groups/${G}/members/${U.igor}`)));
    await assertSucceeds(deleteDoc(doc(as(U.masha), `groups/${G}/members/${U.masha}`)));
  });
  test('переименование по-прежнему работает, но вместе со списком админов — нет', async () => {
    await assertSucceeds(updateDoc(doc(as(U.admin), gp), { name: 'Новое имя' }));
    await assertFails(updateDoc(doc(as(U.admin), gp), { name: 'Имя', adminUids: [U.admin, U.masha] }));
  });
});

describe('Активность', () => {
  test('«был в сети» видят сам человек и админ', async () => {
    await assertSucceeds(setDoc(doc(as(U.masha), `groups/${G}/activity/${U.masha}`), { lastSeen: 1 }));
    await assertSucceeds(getDoc(doc(as(U.admin), `groups/${G}/activity/${U.masha}`)));
    await assertFails(getDoc(doc(as(U.misha), `groups/${G}/activity/${U.masha}`)));
    await assertFails(setDoc(doc(as(U.misha), `groups/${G}/activity/${U.masha}`), { lastSeen: 1 }));
  });
});

describe('Всё остальное закрыто', () => {
  test('неизвестные коллекции недоступны', async () => {
    await assertFails(getDoc(doc(as(U.admin), 'secrets/x')));
    await assertFails(setDoc(doc(as(U.admin), 'secrets/x'), { a: 1 }));
  });
  test('users/{uid}: только свой документ', async () => {
    await assertSucceeds(setDoc(doc(as(U.masha), `users/${U.masha}`), { groupIds: [G] }));
    await assertFails(getDoc(doc(as(U.misha), `users/${U.masha}`)));
    await assertFails(setDoc(doc(as(U.misha), `users/${U.masha}`), { groupIds: [G] }));
  });
});



describe('Свой подарок (не из списка желаний)', () => {
  const cp = (id) => `people/${U.masha}/claims/${id}`;
  const gp = (id) => `gifts/${id}`;
  const plan = (by) => ({ wishId: '', by, kind: 'own', status: 'plan', title: 'Тирамису', note: '', createdAt: 1, updatedAt: 1 });
  const gift = (extra = {}) => ({ from: U.misha, to: U.masha, wishId: '', custom: true, wishTitle: 'Тирамису', shop: 'ozon', status: 'sent', createdAt: 1, ...extra });
  test('план создаёт даритель под своим id; получатель его не читает и не пишет', async () => {
    const id = `own__${U.misha}__abc`;
    await assertSucceeds(setDoc(doc(as(U.misha), cp(id)), plan(U.misha)));
    await assertSucceeds(setDoc(doc(as(U.misha), cp(id)), { ...plan(U.misha), image: 'data:image/jpeg;base64,AA' }));
    await assertFails(getDoc(doc(as(U.masha), cp(id))));
    await assertFails(setDoc(doc(as(U.misha), cp(`own__${U.anna}__abc`)), plan(U.misha)));
    await assertFails(setDoc(doc(as(U.misha), cp(`own__${U.misha}__def`)), { ...plan(U.misha), title: '' }));
    await assertFails(setDoc(doc(as(U.misha), cp(`own__${U.misha}__ghi`)), { ...plan(U.misha), amount: 5 }));
  });
  test('подарок custom: пустой wishId и фото; обычному подарку фото нельзя', async () => {
    await assertSucceeds(setDoc(doc(as(U.misha), gp('g1')), gift({ image: 'data:image/jpeg;base64,AA' })));
    await assertFails(setDoc(doc(as(U.misha), gp('g2')), gift({ wishId: 'w1' })));
    const { custom, ...usual } = gift({ wishId: 'w1', image: 'data:image/jpeg;base64,AA' });
    await assertFails(setDoc(doc(as(U.misha), gp('g3')), usual));
  });
});