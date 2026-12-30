import type { FileDetails, Photo } from '../types';

// What the first download needs of file details. Everything else is in fileDetails.ts, which loads on demand.

export const FROM_FILE = 'file'; // AiMetadataValue.suggestedBy, FaceTag.suggestedBy
/** The name of the shown scan. It keeps it when another one is shown, so one scan is never taken for two. */
export const shownScanId = ({ id, originalRevision }: Pick<Photo, 'id' | 'originalRevision'>) => !originalRevision || originalRevision === 'legacy-v1' ? `${id}-legacy-v1` : originalRevision;
/** What a photo is found by; without the times and numbers of a camera. */
export const fileTexts = (photo: Photo): (string | undefined)[] => {
  const { fileName, path, originalScan, printSize, back, title, comment, subject, keywords = [], author, camera } = photo.fileDetails?.[shownScanId(photo)] ?? {} as Partial<FileDetails>;
  return [fileName, path, originalScan, printSize, back, title, comment, subject, ...keywords, author, camera?.make, camera?.model];
};
