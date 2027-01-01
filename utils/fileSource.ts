import type { Photo } from '../types';
import type { PhotoChange } from './photoChanges';

// What the first download needs of file details. Everything else is in fileDetails.ts, which loads on demand.

export const FROM_FILE = 'file'; // AiMetadataValue.suggestedBy, FaceTag.suggestedBy
/** Of one text about a file. */
export const MOST_LETTERS = 8_000;
/** The name of the shown scan. It keeps it when another one is shown, so one scan is never taken for two. */
export const shownScanId = ({ id, originalRevision }: Pick<Photo, 'id' | 'originalRevision'>) => !originalRevision || originalRevision === 'legacy-v1' ? `${id}-legacy-v1` : originalRevision;
type WithScans = Pick<Photo, 'id' | 'originalRevision' | 'otherScans' | 'fileDetails'>;
export const hasScan = (photo: WithScans, scanId: string): boolean => shownScanId(photo) === scanId || Boolean(photo.otherScans?.some(({ id }) => id === scanId));
/** What a photo is found by, from all its scans; without the times and numbers of a camera. */
export const fileTexts = (photo: WithScans): (string | undefined)[] => Object.entries(photo.fileDetails ?? {}).flatMap(([scanId, details]) => {
  if (!details || !hasScan(photo, scanId)) return [];
  const { fileName, path, originalScan, printSize, back, title, comment, subject, keywords = [], author, camera } = details;
  return [fileName, path, originalScan, printSize, back, title, comment, subject, ...keywords, author, camera?.make, camera?.model];
});

/** Whether something is said about a scan that the stored photo does not have any more: nobody would see it. */
export const detailsOfGoneScan = (stored: Photo, changes: PhotoChange[]): boolean => changes.some(({ path: [field, scanId] }) => field === 'fileDetails' && !hasScan(stored, scanId));
/** `photo` without what was typed about scans that `latest` does not have: every later save would be refused for it. */
export const withoutGoneDetails = (latest: Photo, photo: Photo): Photo => {
  const gone = Object.keys(photo.fileDetails ?? {}).filter(scanId => !hasScan(latest, scanId));
  if (!gone.length) return photo;
  const fileDetails = { ...photo.fileDetails };
  for (const scanId of gone) if (latest.fileDetails?.[scanId]) fileDetails[scanId] = latest.fileDetails[scanId]; else delete fileDetails[scanId];
  return { ...photo, fileDetails };
};
