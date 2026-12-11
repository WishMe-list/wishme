// Настоящее хранилище: Firebase Auth + Firestore. Подключается только когда в config.js
// заполнен firebase. Весь остальной код работает с тем же интерфейсом, что и демо.

const V = '10.14.1';
// Своя копия SDK (js/vendor/firebase, scripts/vendor-firebase.mjs): gstatic.com открывается не во всех сетях.
const CDN = (m) => new URL(`./vendor/firebase/firebase-${m}.js`, import.meta.url).href;

export async function createFirebaseBackend(cfg, { emulator = false, proxyHost = '' } = {}) {
  const [appM, authM, fsM] = await Promise.all([import(CDN('app')), import(CDN('auth')), import(CDN('firestore'))]);
  const app = appM.initializeApp(cfg);
  const auth = authM.getAuth(app);
  // Свой сервер: вход и база идут через него (nginx пересылает в Google без задержки ответов).
  if (proxyHost) { auth.config.apiHost = proxyHost + '/idt'; auth.config.tokenApiHost = proxyHost + '/st'; }
  const fs = proxyHost ? fsM.initializeFirestore(app, { host: proxyHost + '/fs', ssl: true, experimentalForceLongPolling: true }) : fsM.getFirestore(app);
  if (emulator) {
    authM.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    fsM.connectFirestoreEmulator(fs, '127.0.0.1', 8080);
  }
  const ref = (p) => fsM.doc(fs, ...p.split('/'));
  const col = (p) => fsM.collection(fs, ...p.split('/'));
  const snap = (d) => ({ id: d.id, ...d.data() });

  // При ошибке запоминаем, на какой операции и пути она случилась (для понятного сообщения).
  const tag = (op, path) => (e) => { e.where = op + ' ' + path; throw e; };
  const store = {
    mode: 'firebase',
    async get(path) { const s = await fsM.getDoc(ref(path)).catch(tag('чтение', path)); return s.exists() ? s.data() : null; },
    set: (path, data) => fsM.setDoc(ref(path), data).catch(tag('запись', path)),
    update: (path, patch) => fsM.updateDoc(ref(path), patch).catch(tag('изменение', path)),
    remove: (path) => fsM.deleteDoc(ref(path)).catch(tag('удаление', path)),
    list: (path) => fsM.getDocs(col(path)).then((s) => s.docs.map(snap)).catch(tag('чтение', path)),
    // Создание «только если ещё нет» — для замка «буду дарить».
    create: (path, data) => fsM.runTransaction(fs, async (tx) => {
      const s = await tx.get(ref(path));
      if (s.exists()) { const e = new Error('already-exists'); e.code = 'already-exists'; throw e; }
      tx.set(ref(path), data);
    }),
    watchDoc(path, cb) {
      return fsM.onSnapshot(ref(path), (s) => cb(s.exists() ? s.data() : null), (e) => { console.warn('watchDoc', path, e.code); cb(null); });
    },
    watchCol(path, filters, cb) {
      const q = fsM.query(col(path), ...(filters || []).map(([f, op, v]) => fsM.where(f, op, v)));
      // Второй аргумент: сведения о снимке. По неполным данным (из кэша или при ошибке) ничего не чистим.
      return fsM.onSnapshot(q, (s) => cb(s.docs.map(snap), { fromCache: s.metadata.fromCache }),
        (e) => { console.warn('watchCol', path, e.code); cb([], { error: true }); });
    }
  };

  const userOf = (u) => u && ({ uid: u.uid, email: u.email, displayName: u.displayName });
  const authApi = {
    current: () => userOf(auth.currentUser),
    onChange: (cb) => authM.onAuthStateChanged(auth, (u) => cb(userOf(u))),
    // Только почта и пароль: письмо с подтверждением не отправляем.
    signUp: (email, password) => authM.createUserWithEmailAndPassword(auth, email, password),
    signIn: (email, password) => authM.signInWithEmailAndPassword(auth, email, password),
    signInGoogle: () => authM.signInWithPopup(auth, new authM.GoogleAuthProvider()),
    resetPassword: (email) => authM.sendPasswordResetEmail(auth, email),
    signOut: () => authM.signOut(auth),
    getIdToken: (force = false) => auth.currentUser.getIdToken(force),
    hasPassword: () => (auth.currentUser?.providerData || []).some((p) => p.providerId === 'password'),
    // Повторное подтверждение входа перед удалением аккаунта (сервер требует свежий вход).
    async reauth(password) {
      const u = auth.currentUser;
      if (password) await authM.reauthenticateWithCredential(u, authM.EmailAuthProvider.credential(u.email, password));
      else await authM.reauthenticateWithPopup(u, new authM.GoogleAuthProvider());
      await u.getIdToken(true);
    }
  };
  return { store, auth: authApi };
}
