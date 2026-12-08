// Настоящее хранилище: Firebase Auth + Firestore. Подключается только когда в config.js
// заполнен firebase. Весь остальной код работает с тем же интерфейсом, что и демо.

const V = '10.14.1';
const CDN = (m) => `https://www.gstatic.com/firebasejs/${V}/firebase-${m}.js`;

export async function createFirebaseBackend(cfg, { emulator = false } = {}) {
  const [appM, authM, fsM] = await Promise.all([import(CDN('app')), import(CDN('auth')), import(CDN('firestore'))]);
  const app = appM.initializeApp(cfg);
  const auth = authM.getAuth(app);
  const fs = fsM.getFirestore(app);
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
      return fsM.onSnapshot(q, (s) => cb(s.docs.map(snap)), (e) => { console.warn('watchCol', path, e.code); cb([]); });
    }
  };

  const userOf = (u) => u && ({ uid: u.uid, email: u.email, emailVerified: u.emailVerified, displayName: u.displayName });
  const authApi = {
    current: () => userOf(auth.currentUser),
    onChange: (cb) => authM.onAuthStateChanged(auth, (u) => cb(userOf(u))),
    signUp: async (email, password) => {
      const c = await authM.createUserWithEmailAndPassword(auth, email, password);
      await authM.sendEmailVerification(c.user);
    },
    signIn: (email, password) => authM.signInWithEmailAndPassword(auth, email, password),
    signInGoogle: () => authM.signInWithPopup(auth, new authM.GoogleAuthProvider()),
    resendVerification: () => authM.sendEmailVerification(auth.currentUser),
    // После подтверждения почты нужно обновить пользователя и токен — иначе правила
    // ещё будут видеть email_verified = false.
    async refreshVerification() {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      return userOf(auth.currentUser);
    },
    resetPassword: (email) => authM.sendPasswordResetEmail(auth, email),
    signOut: () => authM.signOut(auth),
    getIdToken: () => auth.currentUser.getIdToken()
  };
  return { store, auth: authApi };
}
