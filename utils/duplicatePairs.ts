import type { DuplicateIndex, Photo, ScanMatch } from '../types';
import { similaritySourceRevision } from '../services/sceneEmbedding';
import { DUPLICATE_VERSION, SHOWN_FROM } from './duplicateSearch';

export interface DuplicatePair { first: Photo; second: Photo; match: ScanMatch }

/** What the check saved about the original that the photo has now. Without `matches`, the photo was not compared yet. */
export const validCheck = (photo: Photo): DuplicateIndex | undefined => {
  const check = photo.duplicateCheck;
  return check?.version === DUPLICATE_VERSION && check.originalRevision === similaritySourceRevision(photo)
    && check.copy?.data?.length === Math.ceil(check.copy.width * check.copy.height / 3) * 4 ? check : undefined;
};

/** The id a joined photo has now; other ids unchanged. */
export const currentPhotoId = (photos: Photo[]): (id: string) => string => {
  const present = new Set(photos.map(photo => photo.id));
  const joined = new Map(photos.flatMap(photo => (photo.mergedIds ?? []).map(id => [id, photo.id] as const)));
  // While both are there, joining them was not finished.
  return id => present.has(id) ? id : joined.get(id) ?? id;
};

/** Whether the family called two photos separate shots; it is written on one of them. */
export const separateShots = (photos: Photo[]): (one: Photo, other: Photo) => boolean => {
  const currentId = currentPhotoId(photos), says = (one: Photo, other: Photo) => Boolean(one.separateFrom?.some(id => currentId(id) === other.id));
  return (one, other) => says(one, other) || says(other, one);
};
export const withSeparate = (photo: Photo, otherId: string): Photo => photo.separateFrom?.includes(otherId) ? photo : { ...photo, separateFrom: [...photo.separateFrom ?? [], otherId] };
export const withoutSeparate = (photo: Photo, otherId: string): Photo => photo.separateFrom?.includes(otherId) ? { ...photo, separateFrom: photo.separateFrom.filter(id => id !== otherId) } : photo;

/** The same for both orders of the two photos. */
export const pairKey = ({ first, second }: Pick<DuplicatePair, 'first' | 'second'>): string => JSON.stringify([first.id, second.id].sort());

/** The pairs nobody has decided about, most similar first, each pair once. */
export const waitingPairs = (photos: Photo[]): DuplicatePair[] => {
  const byId = new Map(photos.map(photo => [photo.id, photo])), separate = separateShots(photos);
  const pairs = new Map<string, DuplicatePair>();
  for (const first of photos) for (const { photoId, originalRevision, ...match } of validCheck(first)?.matches ?? []) {
    const second = byId.get(photoId);
    if (!second || match.similarity < SHOWN_FROM || originalRevision !== similaritySourceRevision(second) || separate(first, second)) continue;
    const key = pairKey({ first, second }), known = pairs.get(key);
    if (!known || match.similarity > known.match.similarity) pairs.set(key, { first, second, match });
  }
  return [...pairs.values()].sort((a, b) => b.match.similarity - a.match.similarity);
};
