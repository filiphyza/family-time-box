import { useSyncExternalStore } from 'react';
import type { Language } from '../types';
import { alertAiError, AppPartError } from '../utils/lazyLoad';
import { translations } from '../utils/translations';
import { holdInput, trackWork } from '../utils/unsavedWork';
import { storageService } from './storageService';

/**
 * Paid AI requests, kept outside the components: a view that is closed and opened again still knows that
 * its request runs, or why it failed. Every paid request starts here, so none runs twice for one target.
 */
interface Failure {
  message: Record<Language, string>; // as it was then: keys and settings may change later
  /** A result that was paid for but is not in the archive. */
  text?: string;
  image?: string;
  /** Tries to save that result again, without a new request. */
  retry?: () => void;
  release?: () => void;
}
let requests: ReadonlyMap<string, 'running' | Failure> = new Map();
const listeners = new Set<() => void>();
const set = (target: string, state?: 'running' | Failure) => {
  const before = requests.get(target);
  if (typeof before === 'object') before.release?.();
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
    failure: (target: string): Failure | null => { const state = current.get(target); return typeof state === 'object' ? state : null; },
  };
};

const REASONS = { gone: 'aiResultGone', replaced: 'aiResultReplaced', newer: 'aiResultNewer', edited: 'aiTextKept', 'edited here': 'aiTextKept', archive: 'aiResultArchive', unsaved: 'aiResultUnsaved' } as const;
/** The request was paid for, but its result was not put into the archive. */
export class AiResultUnused extends Error {
  constructor(readonly reason: keyof typeof REASONS) { super(`AI result not used: ${reason}`); }
}

interface AiRequest<Result> {
  target: string;
  name: string; // of the photo or document, for messages shown while something else is open
  /** The paid request. */
  order: () => Promise<Result>;
  /** Saves the result in `archive`, the one it was ordered in. Must not depend on the component that started it. */
  deliver: (archive: string, result: Result) => Promise<void>;
  /** What to show of a result that could not be saved. */
  keep: (result: Result) => Pick<Failure, 'text' | 'image'>;
  explain: (error: unknown, language: Language) => string;
}

/** Resolves to whether the result was saved. Refused while a request for the same target runs. */
export const runAiRequest = async <Result>(request: AiRequest<Result>, archive = storageService.archiveKey(), paid?: { result: Result }): Promise<boolean> => {
  const { target, name, order, deliver, keep, explain } = request;
  if (!archive || requests.get(target) === 'running') return false;
  set(target, 'running');
  try {
    await trackWork(async () => {
      paid ??= { result: await order() };
      await deliver(archive, paid.result);
    });
    set(target);
    return true;
  } catch (error) {
    console.error('AI request failed', error);
    const reason = !paid ? null : error instanceof AiResultUnused ? error.reason : 'unsaved';
    const message = (language: Language) => {
      const t = translations[language];
      if (reason) return t[REASONS[reason]];
      return error instanceof AppPartError ? `${t.partFailed} ${t.partFailedHelp}` : explain(error, language);
    };
    const failure: Failure = { message: { en: message('en'), sk: message('sk') }, ...(paid ? keep(paid.result) : {}) };
    // Can still be saved, so a reload asks before losing it.
    if (reason === 'unsaved' || reason === 'archive') Object.assign(failure, { retry: () => void runAiRequest(request, archive, paid), release: holdInput() });
    set(target, failure);
    // Someone who typed a text of their own is not interrupted.
    const { language } = storageService.getSettings();
    if (reason !== 'edited here') alertAiError(paid ? null : error, [name, failure.message[language], failure.text].filter(Boolean).join('\n\n'), language);
    return false;
  }
};

/**
 * Waits until the archive a result belongs to is loaded: it may be loading again, someone may be signed out, or
 * be choosing a folder. Throws when another archive has been opened instead.
 */
export const archiveLoaded = async (archive: string, isLoaded: () => boolean): Promise<void> => {
  for (;;) {
    const open = storageService.archiveKey();
    if (open && open !== archive) throw new AiResultUnused('archive');
    if (open && isLoaded()) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
