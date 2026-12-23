import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut, type User,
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

export const firebaseAppFor = (config: FirebaseConfig): FirebaseApp => {
  if (!config.apiKey || !config.projectId) throw new Error('The Firebase configuration is incomplete.');
  // One app per config, so that a changed one never opens the project of the one before. The first keeps the
  // default name, under which the sign-in of earlier visits is saved.
  const apps = getApps();
  return apps.find(({ options }) => sameConfig(options, config)) ?? initializeApp(config, apps.length ? `archive ${apps.length}` : undefined);
};

/** Resolves once Firebase has restored any persisted session (null when signed out). */
export const currentFirebaseUser = (config: FirebaseConfig): Promise<User | null> => {
  const auth = getAuth(firebaseAppFor(config));
  return new Promise(resolve => {
    const stop = onAuthStateChanged(auth, user => { stop(); resolve(user); });
  });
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
