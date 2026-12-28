import { useMemo, useRef } from 'react';
import type { DuplicateIndex, DuplicateMatch, Photo, QuarterTurns, ScanMatch } from '../types';
import { comparedPicture, createDuplicateChecker } from '../services/duplicateCheck';
import { similaritySourceRevision } from '../services/sceneEmbedding';
import { validCheck } from '../utils/duplicatePairs';
import { DUPLICATE_VERSION, SHOWN_FROM } from '../utils/duplicateSearch';
import { flipMatch } from '../utils/scanPlacement';
import { usePhotoQueue, type PhotoQueueOptions } from './usePhotoQueue';

interface Options extends PhotoQueueOptions {
  onSaveIndex: (photo: Photo, index: DuplicateIndex | null) => Promise<void>;
  onBrokenOff: (photo: Photo) => Promise<void>;
}
/** Photos that were there before are not marked for rescanning. */
const RESCAN_CHECK_FROM = Date.UTC(2026, 11, 29);
// First a small copy of every photo, then each one is compared with those most similar to it.
const STEPS = [(photo: Photo) => !validCheck(photo), (photo: Photo) => !validCheck(photo)?.matches];

const pairKey = (first: Photo, second: Photo) => JSON.stringify([first, second].map(photo => [photo.id, similaritySourceRevision(photo)]));

/** Finds photos that may show the same print. Only the index is saved: what to do about them is decided by people. */
export function useDuplicateCheck({ onSaveIndex, onBrokenOff, ...options }: Options) {
  const { archiveKey, getCurrentPhoto } = options;
  const photos = useMemo(() => [...options.photos].sort((a, b) => b.uploadDate - a.uploadDate), [options.photos]); // newest first
  // What this page has measured. Of the pairs that are too different nothing is saved, and they come up again from the other photo.
  const measured = useRef({ archiveKey, matches: new Map<string, ScanMatch | null>() });
  if (measured.current.archiveKey !== archiveKey) measured.current = { archiveKey, matches: new Map() };

  return usePhotoQueue({
    ...options, photos, pauseKey: 'ancestry-lens-duplicates-paused', steps: STEPS, createTool: createDuplicateChecker,
    failure: 'Could not check a photo for duplicates.',
    work: async (photo, checker, signal, isCurrent) => {
      const check = validCheck(photo);
      if (!check) {
        const { copy, brokenOff } = await checker.read(photo, signal);
        // Before the copy is saved: after that nobody looks at the picture again.
        if (brokenOff && photo.needsRescan === undefined && photo.uploadDate >= RESCAN_CHECK_FROM && isCurrent()) await onBrokenOff(photo);
        if (isCurrent()) await onSaveIndex(photo, { version: DUPLICATE_VERSION, originalRevision: similaritySourceRevision(photo), copy });
        return;
      }
      const { matches: known } = measured.current;
      const measure = async (other: Photo, turns: 0 | QuarterTurns): Promise<ScanMatch | null> => {
        const key = pairKey(other, photo);
        const fromThere = known.has(key) ? known.get(key)
          : validCheck(other)?.matches?.find(({ photoId, originalRevision }) => photoId === photo.id && originalRevision === similaritySourceRevision(photo));
        if (fromThere !== undefined) return fromThere && flipMatch(fromThere);
        const match = await checker.match(comparedPicture(photo), comparedPicture(other), turns, signal);
        known.set(pairKey(photo, other), match);
        return match;
      };
      const matches: DuplicateMatch[] = [];
      // Copies may have been saved after `photos` was last shown.
      const current = photos.flatMap(({ id }) => getCurrentPhoto(id) ?? []);
      for (const { id, turns } of await checker.nearest(photo.id, current, signal)) {
        const other = getCurrentPhoto(id);
        if (!other || !validCheck(other)) continue;
        // Known limit: when the other picture cannot be read, this photo counts as failed until a retry.
        const match = await measure(other, turns);
        if (match && match.similarity >= SHOWN_FROM) matches.push({ ...match, photoId: id, originalRevision: similaritySourceRevision(other) });
      }
      if (isCurrent()) await onSaveIndex(photo, { ...check, matches });
    },
  });
}
