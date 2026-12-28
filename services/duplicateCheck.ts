import type { GrayCopy, Photo, QuarterTurns, ScanMatch } from '../types';
import type { DuplicateRequest, PictureRead } from '../workers/duplicates.worker';
import { validCheck } from '../utils/duplicatePairs';
import type { Shortlisted } from '../utils/duplicateSearch';
import { runImageInference } from './inferenceScheduler';
import { similaritySourceRevision } from './sceneEmbedding';

const PATIENCE = 60_000;

/** The preview when it shows the original, otherwise the original. */
export const comparedPicture = (photo: Photo): string => photo.thumbnailUrl && photo.thumbnailSource === 'original' ? photo.thumbnailUrl : photo.originalUrl;

/** Names the original for the worker, which keeps it, if that is what is compared. A preview is small and loaded again. In a browser archive the address is the picture itself: nothing is loaded, and as a name it would be kept whole. */
const originalKey = (photo: Photo) => comparedPicture(photo) === photo.originalUrl && !photo.originalUrl.startsWith('data:') ? JSON.stringify([photo.originalUrl, similaritySourceRevision(photo)]) : undefined;

/** Compares pictures in a worker, which starts with the first question. Waits its turn, so no other job reads pictures at the same time. `priority`: above 0 when somebody waits for the answer. */
export const createDuplicateChecker = (priority = 0) => {
  let worker: Worker | undefined;
  let refuse: ((reason: unknown) => void) | undefined; // the question that waits for an answer
  const known = new Map<string, GrayCopy>(); // the copies the worker has
  const stop = (reason: unknown) => {
    worker?.terminate();
    worker = undefined;
    known.clear();
    refuse?.(reason);
  };
  /** `makeRequest` runs when it is its turn. */
  const ask = <T>(makeRequest: () => DuplicateRequest, signal?: AbortSignal): Promise<T> => runImageInference(async () => {
    const abort = () => stop(signal!.reason);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return await new Promise<T>((resolve, reject) => {
        refuse = reject;
        timeout = setTimeout(() => stop(new Error('Comparing photos took too long.')), PATIENCE);
        worker ||= new Worker(new URL('../workers/duplicates.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = event => stop(new Error(event.message || 'The worker that compares photos failed.'));
        worker.onmessage = ({ data }) => 'error' in data ? reject(new Error(data.error)) : resolve(data.result);
        worker.postMessage(makeRequest());
      });
    } finally {
      clearTimeout(timeout);
      refuse = undefined;
      signal?.removeEventListener('abort', abort);
    }
  }, { signal, priority });

  return {
    read: (photo: Photo, signal?: AbortSignal) => ask<PictureRead>(() => ({ type: 'read', picture: comparedPicture(photo), original: originalKey(photo) }), signal),
    /** The photos most similar to one of `photos`, best first, going by their small copies. */
    nearest: (id: string, photos: Photo[], signal?: AbortSignal) => ask<Shortlisted[]>(() => {
      const copies = new Map(photos.flatMap(photo => { const copy = validCheck(photo)?.copy; return copy ? [[photo.id, copy] as const] : []; }));
      const changed = [...copies].filter(([id, copy]) => known.get(id) !== copy), gone = [...known.keys()].filter(id => !copies.has(id));
      for (const [id, copy] of changed) known.set(id, copy);
      for (const id of gone) known.delete(id);
      return { type: 'nearest', id, changed, gone };
    }, signal),
    /** Lines two pictures up, given by their addresses. `turns`: as `nearest` says. */
    match: (first: string, second: string, turns?: 0 | QuarterTurns, signal?: AbortSignal) => ask<ScanMatch | null>(() => ({ type: 'match', first, second, turns }), signal),
    /** The same for the scans that two photos show. */
    matchPhotos: (first: Photo, second: Photo, turns?: 0 | QuarterTurns, signal?: AbortSignal) => ask<ScanMatch | null>(() =>
      ({ type: 'match', first: comparedPicture(first), second: comparedPicture(second), turns, originals: [originalKey(first), originalKey(second)] }), signal),
    dispose: () => stop(new DOMException('Comparing photos was stopped.', 'AbortError')),
  };
};
