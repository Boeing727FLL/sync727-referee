/**
 * anonymousSession.ts — the silent guest session that replaces signup/login.
 *
 * WHAT: every visitor is signed in anonymously by Firebase (no form, no email).
 * The anonymous uid is the identity the server-enforced daily quota, the key
 * pool read rule and the journal already use, so those keep working unchanged.
 * The limit is therefore per browser, not per person: clearing site data or
 * switching device starts a fresh uid (a fair-use limit, see ARCHITECTURE.md).
 *
 * The owner still signs in with email through `/?login=1`; that replaces the
 * anonymous session with the real account.
 */
export const GUEST_NAME = 'אורח';

let inflight: Promise<string | null> | null = null;

/** True when the current Firebase user is an anonymous guest. */
export async function isGuestSession(): Promise<boolean> {
  const { auth } = await import('./firebase/auth');
  return Boolean(auth.currentUser?.isAnonymous);
}

/** Cached light session so offline start and the chat shell see a "logged in" guest. */
function cacheGuest(uid: string) {
  try {
    if (!localStorage.getItem('auth_user')) {
      localStorage.setItem('auth_user', JSON.stringify({ uid, email: '', name: GUEST_NAME, picture: '', role: 'member', isAdmin: false, guest: true }));
    }
  } catch { /* storage blocked: the Firebase session itself still works */ }
}

/**
 * Make sure someone is signed in. Resolves with the uid, or null when the
 * anonymous sign-in failed (provider off, offline). Safe to call repeatedly.
 */
export function ensureAnonymousSession(): Promise<string | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const [{ auth }, { signInAnonymously, setPersistence, browserLocalPersistence }] = await Promise.all([
        import('./firebase/auth'),
        import('firebase/auth'),
      ]);
      await auth.authStateReady();
      if (auth.currentUser) {
        if (auth.currentUser.isAnonymous) cacheGuest(auth.currentUser.uid);
        return auth.currentUser.uid;
      }
      await setPersistence(auth, browserLocalPersistence).catch(() => {});
      const { user } = await signInAnonymously(auth);
      cacheGuest(user.uid);
      // Profile doc: terms acceptance and the journal's asker label live here.
      // Created once with role 'member' so later merges satisfy the profile rules.
      try {
        const [{ doc, getDoc, setDoc, serverTimestamp }, { db }] = await Promise.all([import('firebase/firestore'), import('./firebase/firestore')]);
        const ref = doc(db, 'users', user.uid);
        if (!(await getDoc(ref)).exists()) {
          await setDoc(ref, { uid: user.uid, name: GUEST_NAME, email: '', role: 'member', createdAt: serverTimestamp() });
        }
      } catch { /* best effort: acceptance retries later */ }
      try {
        const { trackRefereeUser } = await import('./analytics');
        trackRefereeUser(user.uid);
      } catch { /* analytics never blocks entry */ }
      return user.uid;
    } catch (error) {
      console.warn('Anonymous sign-in failed:', error);
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
