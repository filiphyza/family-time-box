import React, { useState } from 'react';
import { LogIn, Mail } from 'lucide-react';
import type { FirebaseConfig, Language } from '../types';
import { currentFirebaseUser, isSignInLink } from '../services/firebaseApp';
import { parseRoute } from '../utils/route';
import { memberId } from '../utils/roles';
import { translations } from '../utils/translations';

const EMAIL_KEY = 'ftb-sign-in-email';
const waitingEmail = () => { try { return localStorage.getItem(EMAIL_KEY) || ''; } catch { return ''; } };
const keepEmail = (email: string | null) => { try { if (email) localStorage.setItem(EMAIL_KEY, email); else localStorage.removeItem(EMAIL_KEY); } catch { /* storage blocked: the link asks for the address */ } };
// Where the address led when the link was asked for: the link itself only leads to the app.
const ADDRESS_KEY = 'ftb-sign-in-address';
export const forgetAddress = () => { try { localStorage.removeItem(ADDRESS_KEY); } catch { /* storage blocked: nothing was kept */ } };
const keepAddress = () => {
  forgetAddress(); // of a link that was asked for before
  if (!parseRoute(window.location.search)) return;
  try { localStorage.setItem(ADDRESS_KEY, window.location.search); } catch { /* the app then opens on its first page */ }
};
const takeAddress = (): string => {
  try { const address = localStorage.getItem(ADDRESS_KEY) || ''; localStorage.removeItem(ADDRESS_KEY); return address; } catch { return ''; }
};
/** The code in the address must not stay in the history, or be tried again after a reload. */
const forgetLink = () => {
  if (!isSignInLink(window.location.href)) return; // already done: two loads may have waited for the same sign-in
  window.history.replaceState(window.history.state, '', window.location.pathname + takeAddress());
};

/** `ask`: a link was opened, but not who it was sent to. `failed`: it can be tried again. */
export type LinkState = 'ask' | 'wrong' | 'failed' | 'expired' | null;

/** Signs in when the page was opened with a link from an email. Returns what is missing or wrong, or null. */
export const openSignInLink = async (config: FirebaseConfig, typed?: string): Promise<LinkState> => {
  if (!isSignInLink(window.location.href)) return null;
  const email = typed || waitingEmail();
  if (!email) {
    if (!await currentFirebaseUser(config)) return 'ask';
    forgetLink();
    return null;
  }
  try {
    const { finishSignInLink } = await import('../services/emailLink');
    await finishSignInLink(config, window.location.href, email);
  } catch (error) {
    console.error('The sign-in link did not work', error);
    const code = (error as { code?: string }).code;
    if (code === 'auth/invalid-email') return 'wrong';
    if (code !== 'auth/invalid-action-code' && code !== 'auth/expired-action-code') return 'failed';
    forgetLink();
    return 'expired';
  }
  forgetLink(); keepEmail(null);
  return null;
};

interface Props { language: Language; config: FirebaseConfig | null; link: LinkState; onGoogle: () => void; onLink: (email: string) => Promise<void> }

/** Below the title of the sign-in page: Google, or a link by email. */
export const SignInGate: React.FC<Props> = ({ language, config, link, onGoogle, onLink }) => {
  const t = translations[language];
  const [email, setEmail] = useState(waitingEmail);
  const [state, setState] = useState<'sending' | 'failed' | { sentTo: string } | null>(null);
  const opening = link !== null && link !== 'expired'; // the page has a link that only needs the address
  const submit = async () => {
    const address = memberId(email);
    if (!config || !address || state === 'sending') return;
    setState('sending');
    if (opening) { await onLink(address); setState(null); return; }
    try {
      const { sendSignInLink } = await import('../services/emailLink');
      await sendSignInLink(config, address);
      keepEmail(address);
      keepAddress();
      setState({ sentTo: address });
    } catch (error) { console.error('The sign-in link could not be sent', error); setState('failed'); }
  };
  const problem = state === 'failed' ? t.linkNotSent : state ? null : link === 'expired' ? t.linkExpired : link === 'wrong' ? t.linkWrongAddress : link === 'failed' ? t.signInFailed : null;
  const button = 'flex min-h-[44px] items-center justify-center gap-2 rounded-lg px-6 py-2 font-medium';
  return <div className="w-full max-w-sm space-y-4">
    {!opening && <>
      <button type="button" onClick={onGoogle} className={`${button} mx-auto bg-sepia-700 text-on-oxblood shadow-lg transition-colors hover:bg-sepia-600`}><LogIn size={18} aria-hidden="true" />{t.signInButton}</button>
      <p className="text-sm text-slate-400">{t.signInOr}</p>
    </>}
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {opening && <p className="text-sm text-slate-300">{t.linkAsk}</p>}
      <input type="email" name="email" autoComplete="email" required aria-label={t.emailAddress} placeholder={t.emailAddress} value={email} onChange={event => { setEmail(event.target.value); if (state !== 'sending') setState(null); }}
        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-base text-slate-200 focus:outline-none focus:ring-2 focus:ring-sepia-500" />
      <button type="submit" disabled={state === 'sending'} className={`${button} w-full border border-edge bg-paper text-ink hover:border-ink-soft disabled:opacity-45`}><Mail size={18} aria-hidden="true" />{opening ? t.linkSignIn : t.linkSend}</button>
    </form>
    {typeof state === 'object' && state && <p role="status" className="text-sm text-slate-200">{t.linkSent.replace('{email}', state.sentTo)}</p>}
    {problem && <p role="alert" className="text-sm text-red-300">{problem}</p>}
  </div>;
};
