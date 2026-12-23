import { useSyncExternalStore } from 'react';
import type { Language } from '../types';
import { alertAiError, AppPartError } from '../utils/lazyLoad';
import { translations } from '../utils/translations';
import { trackWork } from '../utils/unsavedWork';
import { storageService } from './storageService';

/**
 * Paid AI requests, kept outside the components: a view that is closed and opened again still knows that
 * its request runs, or why it failed. Every paid request starts here, so none runs twice for one target.
 */
type Failure = Record<Language, string>; // as it was then: keys and settings may change later
let requests: ReadonlyMap<string, 'running' | Failure> = new Map();
const listeners = new Set<() => void>();
const set = (target: string, state?: 'running' | Failure) => {
  const next = new Map(requests);
  if (state) next.set(target, state); else next.delete(target);
  requests = next;
  listeners.forEach(listener => listener());
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** What a request works on: a photo, a document, or a page of a document (document id, page id), in the archive that is open. */
export const aiTarget = (kind: 'describe' | 'restore', ...ids: string[]): string => JSON.stringify([storageService.archiveKey(), kind, ...ids]);

/** The state of all requests; the component renders again when one starts or ends. */
export const useAiRequests = () => {
  const current = useSyncExternalStore(subscribe, () => requests);
  return {
    isRunning: (target: string) => current.get(target) === 'running',
    /** Why the last request for the target failed, until the next one starts. */
    failure: (target: string, language: Language) => { const state = current.get(target); return typeof state === 'object' ? state[language] : null; },
  };
};

/** The request was paid for, but its result is not in the archive. */
export class AiResultUnused extends Error {
  constructor(readonly reason: 'gone' | 'unsaved' | 'edited', readonly text = '') { super(`AI result not used: ${reason}`); }
}

const currentLanguage = () => storageService.getSettings().language;
const alertAbout = (name: string, error: unknown, message: string) => alertAiError(error, `${name}\n\n${message}`, currentLanguage());

interface AiRequest {
  target: string;
  name: string; // of the photo or document, for messages shown while something else is open
  /** The request and putting its result into `archive`, the one it was started in. Must not depend on the component that started it. */
  work: (archive: string) => Promise<void>;
  explain: (error: unknown, language: Language) => string;
}

/** Resolves to whether the result was used. Refused while a request for the same target runs. */
export const runAiRequest = async ({ target, name, work, explain }: AiRequest): Promise<boolean> => {
  if (requests.get(target) === 'running') return false;
  const archive = storageService.archiveKey();
  set(target, 'running');
  try {
    await trackWork(() => work(archive));
    set(target);
    return true;
  } catch (error) {
    console.error('AI request failed', error);
    const describeFailure = (language: Language) => {
      const t = translations[language];
      if (error instanceof AppPartError) return `${t.partFailed} ${t.partFailedHelp}`;
      if (!(error instanceof AiResultUnused)) return explain(error, language);
      return error.reason === 'edited' ? `${t.aiTextKept} ${error.text}` : error.reason === 'unsaved' ? t.photoSaveFailed : t.aiResultUnused;
    };
    const failure: Failure = { en: describeFailure('en'), sk: describeFailure('sk') };
    set(target, failure);
    // Someone who typed a text of their own is not interrupted.
    if (!(error instanceof AiResultUnused && error.reason === 'edited')) alertAbout(name, error, failure[currentLanguage()]);
    return false;
  }
};

/** A paid result is on the page, but saving it may fail when its editor is closed. */
export const alertIfUnsaved = async (name: string, saved: Promise<boolean>): Promise<void> => {
  if (!await saved) alertAbout(name, null, translations[currentLanguage()].photoSaveFailed);
};

/**
 * Waits until the archive a result belongs to is loaded: it may be loading again, or someone may be signed out.
 * Throws when another archive has been opened instead.
 */
export const archiveLoaded = async (archive: string, isLoaded: () => boolean): Promise<void> => {
  for (;;) {
    if (storageService.archiveKey() !== archive) throw new AiResultUnused('gone');
    if (isLoaded()) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
