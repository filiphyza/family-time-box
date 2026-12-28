import type { DuplicateIndex, Photo, PhotoSimilarityIndex } from '../types';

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
