// Signing in with a link sent by email, for those without a Google account. Loaded only when used.
import { getAuth, sendSignInLinkToEmail, signInWithEmailLink, type User } from 'firebase/auth';
import type { FirebaseConfig } from '../types';
import { firebaseAppFor } from './firebaseApp';

export const sendSignInLink = (config: FirebaseConfig, email: string): Promise<void> =>
  sendSignInLinkToEmail(getAuth(firebaseAppFor(config)), email, { url: new URL(import.meta.env.BASE_URL, window.location.origin).href, handleCodeInApp: true });

const opening = new Map<string, Promise<User>>();
/** A link works once: opening the same one twice at the same time gives the same answer. */
export const finishSignInLink = (config: FirebaseConfig, href: string, email: string): Promise<User> => {
  const key = `${email} ${href}`;
  if (!opening.has(key)) opening.set(key, signInWithEmailLink(getAuth(firebaseAppFor(config)), email, href).then(({ user }) => user).finally(() => opening.delete(key)));
  return opening.get(key)!;
};
