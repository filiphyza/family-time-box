import type { Photo } from '../types';

/**
 * Face signatures and scene fingerprints ("search data") are thousands of numbers per photo and
 * only the background jobs use them. In the cloud they live in their own collection, one document
 * per photo with the photo's id, so the gallery loads only the small photo records.
 */
export const PHOTO_INDEX_COLLECTION = 'photoIndexes';
export const PHOTO_INDEX_FIELDS = ['faceRecognition', 'similarityIndex'] as const;

export type PhotoIndexes = Pick<Photo, 'faceRecognition' | 'similarityIndex'>;

/** The photo record without its search data. */
export const withoutIndexes = <T extends Partial<Photo>>(photo: T): Omit<T, 'faceRecognition' | 'similarityIndex'> => {
  const { faceRecognition, similarityIndex, ...rest } = photo;
  return rest;
};

/** Only the search data of a record (absent fields stay absent). */
export const indexesOf = (record: Partial<PhotoIndexes> | undefined | null): PhotoIndexes => {
  const result: PhotoIndexes = {};
  if (record?.faceRecognition) result.faceRecognition = record.faceRecognition;
  if (record?.similarityIndex) result.similarityIndex = record.similarityIndex;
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
