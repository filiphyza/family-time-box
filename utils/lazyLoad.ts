import type { Language } from '../types';
import { translations } from './translations';
import { saveTyped } from './typedText';
import { hasUnsavedWork, hasUnsentWork, reloadPage, settleWork } from './unsavedWork';

/**
 * A script file of the app could not be loaded: the connection failed, or a deploy after this page
 * was opened replaced the file (every build has new file names, and the old ones are gone).
 */
export class AppPartError extends Error {}

/** Loads a part of the app when it is first needed, once. A failure is not kept: the next call tries again. */
export const loadOnDemand = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let loading: Promise<T> | undefined;
  return () => loading ??= load().catch(error => {
    loading = undefined;
    throw new AppPartError('A part of the app could not be loaded.', { cause: error });
  });
};

let reloading: Promise<void> | undefined;
/** Only ever at the user's request. Lets running saves finish, and asks when something would still be lost. `before` runs unless the user refuses. */
export const reloadApp = (language: Language, before?: () => unknown): Promise<void> => reloading ??= (async () => {
  saveTyped();
  await settleWork();
  if (hasUnsavedWork() && !window.confirm(translations[language].reloadUnsaved)) return;
  await before?.();
  reloadPage();
})().finally(() => { reloading = undefined; });

/**
 * Runs `leave`, which signs out or opens another archive. With edits that can then not be saved any more it asks
 * first, and reloads the page after it, so that nothing of them is left. False: refused, or the page is reloading.
 */
export const leaveArchive = async (language: Language, leave: () => unknown): Promise<boolean> => {
  saveTyped();
  if (hasUnsentWork()) await settleWork();
  if (hasUnsentWork()) { await reloadApp(language, leave); return false; }
  await leave();
  return true;
};

/** Shows why an AI request failed. When its code could not be loaded, offers a reload instead. */
export const alertAiError = (error: unknown, message: string, language: Language): void => {
  const t = translations[language];
  if (!(error instanceof AppPartError)) alert(message);
  else if (window.confirm(`${t.partFailed} ${t.partFailedHelp}\n\n${t.partReloadConfirm}`)) void reloadApp(language);
};
