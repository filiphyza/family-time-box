import { useCallback, useEffect, useRef, useState } from 'react';
import type { Photo } from '../types';
import { similaritySourceRevision } from '../services/sceneEmbedding';

export interface PhotoQueueOptions {
  photos: Photo[];
  enabled: boolean;
  archiveKey: number | string;
  priorityPhotoId?: string;
  getCurrentPhoto: (id: string) => Photo | undefined;
}
interface PhotoQueue<Tool extends { dispose: () => void }> extends PhotoQueueOptions {
  pauseKey: string;
  /** Says of each step which photos still need it. A step starts when no photo needs the one before it. */
  steps: readonly ((photo: Photo) => boolean)[];
  createTool: () => Tool;
  /** Does the step the photo needs and saves the result, unless `isCurrent` says that it is not wanted any more. */
  work: (photo: Photo, tool: Tool, signal: AbortSignal, isCurrent: () => boolean) => Promise<void>;
  failure: string; // for the console
}
interface Drain {
  archiveKey: PhotoQueueOptions['archiveKey'];
  controller: AbortController;
  tool: { dispose: () => void };
  photoId: string | null;
  source?: string;
  originalRevision?: string;
  promise: Promise<void>;
}
const initiallyPaused = (key: string) => {
  try { return localStorage.getItem(key) === 'true'; }
  catch { return false; }
};
const sourceMatches = (photo: Photo | undefined, source: string | undefined, revision: string | undefined) =>
  Boolean(photo && photo.originalUrl === source && similaritySourceRevision(photo) === revision);

/** Goes through the originals of an archive in the background, one at a time. It can be paused, also for the next visit. */
export function usePhotoQueue<Tool extends { dispose: () => void }>(options: PhotoQueue<Tool>) {
  const { pauseKey, steps } = options;
  const live = useRef(options); live.current = options;
  const mounted = useRef(false);
  const active = useRef<Drain | null>(null);
  const archive = useRef(options.archiveKey);
  const failures = useRef(new Map<string, { source: string; revision: string }>());
  const [paused, setPaused] = useState(() => initiallyPaused(pauseKey));
  const pausedRef = useRef(paused);
  const [activity, setActivity] = useState({ running: false, currentPhotoId: null as string | null });
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const wake = useCallback(() => { if (mounted.current) setRevision(value => value + 1); }, []);
  const stop = useCallback(() => {
    active.current?.controller.abort();
    active.current?.tool.dispose();
    if (mounted.current) setActivity({ running: false, currentPhotoId: null });
  }, []);
  const persistPause = useCallback((value: boolean) => {
    pausedRef.current = value;
    try { localStorage.setItem(pauseKey, String(value)); } catch { /* Session pause still works. */ }
    if (mounted.current) setPaused(value);
  }, [pauseKey]);
  const pause = useCallback(() => { persistPause(true); stop(); }, [persistPause, stop]);
  const resume = useCallback(() => { persistPause(false); wake(); }, [persistPause, wake]);
  const retry = useCallback(() => {
    failures.current.clear();
    if (mounted.current) setError(false);
    wake();
  }, [wake]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; active.current?.controller.abort(); active.current?.tool.dispose(); };
  }, []);

  useEffect(() => {
    if (archive.current !== options.archiveKey) {
      archive.current = options.archiveKey;
      failures.current.clear();
      setError(false);
    }
    for (const [id, failure] of failures.current) {
      if (!sourceMatches(options.getCurrentPhoto(id), failure.source, failure.revision)) failures.current.delete(id);
    }
    const allowed = () => mounted.current && live.current.enabled && !pausedRef.current;
    const running = active.current;
    if (running) {
      if (!allowed() || running.archiveKey !== options.archiveKey || (running.photoId !== null &&
        !sourceMatches(options.getCurrentPhoto(running.photoId), running.source, running.originalRevision))) stop();
      return;
    }
    if (!allowed()) return;
    const next = () => {
      for (const needed of live.current.steps) {
        const pending = live.current.photos.filter(photo => needed(photo) && !failures.current.has(photo.id));
        const candidates = [pending.find(photo => photo.id === live.current.priorityPhotoId), ...pending];
        for (const snapshot of candidates) {
          if (!snapshot) continue;
          const photo = live.current.getCurrentPhoto(snapshot.id);
          if (photo && needed(photo) && !failures.current.has(photo.id)) return { photo, needed };
        }
      }
      return undefined;
    };
    if (!next()) return;
    const tool = options.createTool();
    const run: Drain = { archiveKey: options.archiveKey, controller: new AbortController(), tool, photoId: null, promise: Promise.resolve() };
    active.current = run;
    const valid = () => active.current === run && allowed() && !run.controller.signal.aborted && live.current.archiveKey === run.archiveKey;
    run.promise = Promise.resolve().then(async () => {
      while (valid()) {
        const item = next();
        if (!item) break;
        const { photo: source, needed } = item;
        run.photoId = source.id; run.source = source.originalUrl; run.originalRevision = similaritySourceRevision(source);
        const isCurrent = () => {
          const current = live.current.getCurrentPhoto(source.id);
          return valid() && sourceMatches(current, run.source, run.originalRevision) && needed(current!);
        };
        setActivity({ running: true, currentPhotoId: source.id });
        try {
          // Yield between originals so edits and navigation can be processed.
          await new Promise<void>(resolve => setTimeout(resolve, 50));
          if (!isCurrent()) continue;
          await live.current.work(source, tool, run.controller.signal, isCurrent);
        } catch (failure) {
          if (!valid()) break;
          if (sourceMatches(live.current.getCurrentPhoto(source.id), run.source, run.originalRevision)) {
            failures.current.set(source.id, { source: source.originalUrl, revision: similaritySourceRevision(source) });
            console.warn(live.current.failure, failure);
            setError(true);
          }
          tool.dispose();
        }
      }
    }).finally(() => {
      tool.dispose();
      if (active.current === run) {
        active.current = null;
        if (mounted.current) setActivity({ running: false, currentPhotoId: null });
        wake();
      }
    });
  }, [options.photos, options.enabled, options.archiveKey, options.priorityPhotoId, paused, revision, stop, wake]);

  const waiting = steps.map(needed => options.photos.filter(needed));
  // The first step that is not done; what could not be done does not hold up the next one.
  const unfinished = waiting.findIndex(photos => photos.some(photo => !failures.current.has(photo.id)));
  const step = unfinished < 0 ? steps.length - 1 : unfinished;
  const failed = options.photos.filter(photo => failures.current.has(photo.id) && steps.some(needed => needed(photo))).length;
  return {
    ...activity, paused, error: error && failed > 0,
    currentFileName: options.photos.find(photo => photo.id === activity.currentPhotoId)?.fileName || '',
    step,
    completed: options.photos.length - waiting[step].length,
    total: options.photos.length,
    failed,
    pause, resume, retry,
  };
}
