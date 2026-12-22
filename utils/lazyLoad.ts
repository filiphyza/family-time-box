import type { Language } from '../types';
import { translations } from './translations';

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

let hasUnsavedWork = () => false;
/** App says here whether a reload would lose something. */
export const setUnsavedWorkCheck = (check: () => boolean): void => { hasUnsavedWork = check; };

/** Only ever at the user's request. Lets running saves finish, and asks when something would still be lost. */
export const reloadApp = async (language: Language): Promise<void> => {
  for (let wait = 0; wait < 20 && hasUnsavedWork(); wait++) await new Promise(resolve => setTimeout(resolve, 100));
  if (hasUnsavedWork() && !window.confirm(translations[language].reloadUnsaved)) return;
  window.location.reload();
};

/** Shows why an AI request failed. When its code could not be loaded, offers a reload instead. */
export const alertAiError = (error: unknown, message: string, language: Language): void => {
  const t = translations[language];
  if (!(error instanceof AppPartError)) alert(message);
  else if (window.confirm(`${t.partFailed} ${t.partFailedHelp}\n\n${t.partReloadConfirm}`)) void reloadApp(language);
};
