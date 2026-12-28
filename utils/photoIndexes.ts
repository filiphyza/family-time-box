import type { DuplicateIndex, Photo, PhotoSimilarityIndex } from '../types';
import { applyPhotoChanges, type PhotoChange } from './photoChanges';

/**
 * Face signatures, scene fingerprints and the search for duplicates ("search data") are thousands of numbers per photo and
 * only the background jobs use them. In the cloud they live in their own collection, one document
 * per photo with the photo's id, so the gallery loads only the small photo records.
 */
export const PHOTO_INDEX_COLLECTION = 'photoIndexes';
export const PHOTO_INDEX_FIELDS = ['faceRecognition', 'similarityIndex', 'duplicateCheck'] as const;

export type PhotoIndexes = Pick<Photo, typeof PHOTO_INDEX_FIELDS[number]>;

/** What one job computed from an original, to be saved; null removes it. */
export type ScanIndex = { similarityIndex: PhotoSimilarityIndex | null } | { duplicateCheck: DuplicateIndex | null };

/**
 * What has to be stored instead of `index`: with the matches that are stored for the same original already. The page may not
 * know them, or the photos they are with, when another device compared the photo meanwhile. `dropped`: the photos whose
 * matches are to go.
 */
export const keepCompared = (stored: DuplicateIndex | undefined, index: ScanIndex, dropped: string[] = []): ScanIndex => {
  const next = 'duplicateCheck' in index ? index.duplicateCheck : null;
  if (!next || !stored?.matches || stored.version !== next.version || stored.originalRevision !== next.originalRevision) return index;
  const matches = next.matches ?? [], gone = new Set(dropped);
  // With another scan of the same photo it is another match.
  const kept = stored.matches.filter(one => !gone.has(one.photoId) && !matches.some(match => match.photoId === one.photoId && match.originalRevision === one.originalRevision));
  return { duplicateCheck: { ...next, matches: [...matches, ...kept] } };
};

export const putScanIndex = (photo: Photo, index: ScanIndex): void => {
  for (const [field, value] of Object.entries(index)) {
    if (value === null) delete photo[field as keyof PhotoIndexes];
    else Object.assign(photo, { [field]: value });
  }
};

/** The photo record without its search data. */
export const withoutIndexes = <T extends Partial<Photo>>(photo: T): Omit<T, keyof PhotoIndexes> => {
  const { faceRecognition, similarityIndex, duplicateCheck, ...rest } = photo;
  return rest;
};

/** Brings the page's copy of a photo up to date. Search data says nothing about another picture, which another device may have put in place meanwhile. */
export const applyStoredChanges = (photo: Photo, changes: PhotoChange[]): Photo =>
  applyPhotoChanges(changes.some(({ path }) => path[0] === 'originalUrl' || path[0] === 'originalRevision') ? withoutIndexes(photo) as Photo : photo, changes);

/** Only the search data of a record (absent fields stay absent). */
export const indexesOf = (record: Partial<PhotoIndexes> | undefined | null): PhotoIndexes => {
  const result: PhotoIndexes = {};
  if (record?.faceRecognition) result.faceRecognition = record.faceRecognition;
  if (record?.similarityIndex) result.similarityIndex = record.similarityIndex;
  if (record?.duplicateCheck) result.duplicateCheck = record.duplicateCheck;
  return result;
};

/**
 * A photo with its search data. The index document wins; a record not yet migrated still carries
 * the data inline and keeps it until its index document exists.
 */
export const withIndexes = <T extends Partial<Photo>>(photo: T, index: Partial<PhotoIndexes> | undefined | null): T => {
  if (!index) return photo;
  const result = withoutIndexes(photo) as T;
  return { ...result, ...indexesOf(index) };
};
