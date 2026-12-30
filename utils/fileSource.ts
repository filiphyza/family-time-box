import type { FileDetails, Photo } from '../types';
import { sameValue } from './photoChanges';

// What the first download needs of file details. Everything else is in fileDetails.ts, which loads on demand.

export const FROM_FILE = 'file'; // AiMetadataValue.suggestedBy, FaceTag.suggestedBy
/** The name of the shown scan. It keeps it when another one is shown, so one scan is never taken for two. */
export const shownScanId = ({ id, originalRevision }: Pick<Photo, 'id' | 'originalRevision'>) => !originalRevision || originalRevision === 'legacy-v1' ? `${id}-legacy-v1` : originalRevision;
export const hasScan = (photo: Photo, scanId: string): boolean => shownScanId(photo) === scanId || Boolean(photo.otherScans?.some(({ id }) => id === scanId));
/** What a photo is found by, from all its scans; without the times and numbers of a camera. */
export const fileTexts = (photo: Photo): (string | undefined)[] => Object.entries(photo.fileDetails ?? {}).flatMap(([scanId, details]) => {
  if (!details || !hasScan(photo, scanId)) return [];
  const { fileName, path, originalScan, printSize, back, title, comment, subject, keywords = [], author, camera } = details;
  return [fileName, path, originalScan, printSize, back, title, comment, subject, ...keywords, author, camera?.make, camera?.model];
});

/** Where the details of one scan are. */
export interface DetailsPlace { photoId: string; scanId: string }
/** `details`: what the target has now. `complete`: everything the source says is in there. */
export interface CopiedDetails { details?: FileDetails; complete: boolean }
/** Marks say something about another field, so they never go to a value that the target had already. */
const MARKS: Partial<Record<string, (keyof FileDetails)[]>> = { printSizeCalculated: ['printSize'], commentSource: ['comment'], byClaude: ['title', 'comment'] };
/** Whether nothing of `part` is missing in `details` or different there. */
export const holdsDetails = (details: FileDetails | undefined, part: FileDetails | undefined): boolean => Object.entries(part ?? {}).every(([field, value]) => sameValue(details?.[field as keyof FileDetails], value));
/** Adds what the target does not have. */
export const copyDetails = (source: FileDetails | undefined, target: FileDetails | undefined): CopiedDetails => {
  if (!source) return { ...(target ? { details: target } : {}), complete: true };
  const added = Object.entries(source).filter(([field]) => ![field, ...MARKS[field] ?? []].some(name => target?.[name as keyof FileDetails] !== undefined));
  const details = { ...target, ...Object.fromEntries(added) } as FileDetails;
  return { details, complete: holdsDetails(details, source) };
};
type DetailsByPhoto = Record<string, Photo['fileDetails']>;
/** The details of both photos after a copy. With `remove` the source goes, if the copy is complete or there is no target. */
export const moveDetails = (stored: DetailsByPhoto, from: DetailsPlace, to: DetailsPlace | null, remove: boolean): { copied: CopiedDetails; next: DetailsByPhoto } => {
  const next = { ...stored }, source = stored[from.photoId]?.[from.scanId];
  const copied = to ? copyDetails(source, stored[to.photoId]?.[to.scanId]) : { complete: true };
  if (source && to) next[to.photoId] = { ...next[to.photoId], [to.scanId]: copied.details! };
  if (source && remove && copied.complete) { const { [from.scanId]: _gone, ...others } = next[from.photoId]!; next[from.photoId] = others; }
  return { copied, next };
};
/** The same where the details are in the photos. Returns only the photos that change; for one that is not there yet, nothing is removed. */
export const movePhotoDetails = (photos: Photo[], from: DetailsPlace, to: DetailsPlace | null, remove: boolean): { copied: CopiedDetails; changed: Photo[] } => {
  const stored = Object.fromEntries(photos.map(({ id, fileDetails }) => [id, fileDetails]));
  const { copied, next } = moveDetails(stored, from, to, remove && (!to || to.photoId in stored));
  return { copied, changed: photos.filter(({ id }) => next[id] !== stored[id]).map(photo => ({ ...photo, fileDetails: next[photo.id] })) };
};
