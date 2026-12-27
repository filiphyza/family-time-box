import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  type Auth, getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut, type User,
} from 'firebase/auth';
import type { FirebaseConfig } from '../types';

const raw = (import.meta.env.VITE_FIREBASE_CONFIG || '').trim();
/** Also with a config that cannot be used: such a site must not open another archive in its place. */
export const isHosted = Boolean(raw);

/**
 * Firebase web config baked in at build time (GitHub repository variable FIREBASE_CONFIG,
 * passed to the build as VITE_FIREBASE_CONFIG). These values identify the project; they are
 * not secrets. Access to the archive is enforced by firestore.rules and storage.rules.
 */
export const hostedFirebaseConfig: FirebaseConfig | null = (() => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.apiKey && parsed?.projectId ? parsed as FirebaseConfig : null;
  } catch {
    console.error('VITE_FIREBASE_CONFIG is not valid JSON; cloud storage is not preconfigured.');
    return null;
  }
})();

const sameConfig = (one: object, other: object) => {
  const text = (config: object) => JSON.stringify(Object.entries(config).sort(([a], [b]) => a < b ? -1 : 1));
  return text(one) === text(other);
};

const isComplete = (config: FirebaseConfig) => Boolean(config.apiKey && config.projectId);

/**
 * A page runs one Firebase app, as Firebase keeps the sign-in and unsent changes under the name of the app.
 * Another config needs a new page. Never true right after a reload, when no app runs yet.
 */
export const needsNewPage = (config: FirebaseConfig): boolean => {
  const [running] = getApps();
  return isComplete(config) && Boolean(running) && !sameConfig(running.options, config);
};

export const firebaseAppFor = (config: FirebaseConfig): FirebaseApp => {
  if (!isComplete(config)) throw new Error('The Firebase configuration is incomplete.');
  if (needsNewPage(config)) throw new Error('Another Firebase project is open on this page.');
  return getApps()[0] ?? initializeApp(config);
};

let restored: Auth | undefined;
/** Who is signed in now, also when another tab changed it. Only looks: starting the sign-in here would change what Firestore keeps for whom. */
export const signedInUser = (): string | undefined => restored?.currentUser?.uid;

export const signedInEmail = (): string | undefined => restored?.currentUser?.email || undefined;

/** Resolves once Firebase has restored any persisted session (null when signed out). */
export const currentFirebaseUser = (config: FirebaseConfig): Promise<User | null> => {
  const auth = restored = getAuth(firebaseAppFor(config));
  return new Promise(resolve => {
    const stop = onAuthStateChanged(auth, user => { stop(); resolve(user); });
  });
};

/** Calls back when another tab signs in someone else. Returns the function that stops it. */
export const onOtherUser = (config: FirebaseConfig, uid: string, callback: () => void): (() => void) =>
  onAuthStateChanged(getAuth(firebaseAppFor(config)), user => { if (user && user.uid !== uid) callback(); });

/** Whether the page was opened from a sign-in email. */
export const isSignInLink = (href: string): boolean => {
  const { searchParams } = new URL(href);
  return searchParams.get('mode') === 'signIn' && searchParams.has('oobCode');
};

export const signInWithGoogle = async (config: FirebaseConfig): Promise<User> => {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return (await signInWithPopup(getAuth(firebaseAppFor(config)), provider)).user;
};

export const signOutOfFirebase = async (config: FirebaseConfig): Promise<void> => {
  await signOut(getAuth(firebaseAppFor(config)));
};

export const isPermissionDenied = (error: unknown): boolean => {
  const code = (error as { code?: string } | null)?.code || '';
  return code === 'permission-denied' || code === 'storage/unauthorized' || code === 'firestore/permission-denied';
};
