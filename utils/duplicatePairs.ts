import type { DuplicateIndex, DuplicateMatch, Photo, ScanMatch } from '../types';
import { similaritySourceRevision } from '../services/sceneEmbedding';
import { DUPLICATE_VERSION, SHOWN_FROM } from './duplicateSearch';
import { flipMatch } from './scanPlacement';

/** `rescan`: `second` was added as a better scan of `first`. `match`: null when the check did not line the two up, which only happens then and when joining them was not finished. */
export interface DuplicatePair { first: Photo; second: Photo; match: ScanMatch | null; rescan?: true }

/** What the check saved about the original that the photo has now. Without `matches`, the photo was not compared yet. */
export const validCheck = (photo: Photo): DuplicateIndex | undefined => {
  const check = photo.duplicateCheck;
  return check?.version === DUPLICATE_VERSION && check.originalRevision === similaritySourceRevision(photo)
    && check.copy?.data?.length === Math.ceil(check.copy.width * check.copy.height / 3) * 4 ? check : undefined;
};

/** The id a joined photo has now; other ids unchanged. */
export const currentPhotoId = (photos: Pick<Photo, 'id' | 'mergedIds'>[]): (id: string) => string => {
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

const matchWith = (photo: Photo, other: Photo): DuplicateMatch | undefined =>
  validCheck(photo)?.matches?.find(({ photoId, originalRevision }) => photoId === other.id && originalRevision === similaritySourceRevision(other));

/**
 * For photos that matched one that was joined into another photo since: that photo, by the id in the match. Nobody compared
 * the two, so this has to be done, unless they are separate shots.
 */
export const joinedMatches = (photos: Photo[]): (photo: Photo) => Map<string, Photo> => {
  const byId = new Map(photos.map(photo => [photo.id, photo])), currentId = currentPhotoId(photos), separate = separateShots(photos);
  return photo => new Map((validCheck(photo)?.matches ?? []).flatMap(({ photoId }) => {
    const kept = byId.has(photoId) ? undefined : byId.get(currentId(photoId));
    return kept && kept.id !== photo.id && validCheck(kept) && !separate(photo, kept) && !matchWith(photo, kept) && !matchWith(kept, photo) ? [[photoId, kept] as const] : [];
  }));
};
/** What only `removed` knows: the photos that were found similar to it, with a check that says so as well. For before it is deleted. */
export const matchesToKeep = (photos: Photo[], removed: Photo): { photo: Photo; check: DuplicateIndex }[] => photos.flatMap(photo => {
  const check = validCheck(photo), match = photo.id !== removed.id && matchWith(removed, photo);
  if (!match || !check?.matches || matchWith(photo, removed)) return [];
  return [{ photo, check: { ...check, matches: [...check.matches, { ...flipMatch(match), photoId: removed.id, originalRevision: similaritySourceRevision(removed) }] } }];
});

/** The same for both orders of the two photos. */
export const pairKey = ({ first, second }: Pick<DuplicatePair, 'first' | 'second'>): string => JSON.stringify([first.id, second.id].sort());

/** The pairs nobody has decided about, each pair once: first those whose joining was not finished, then those with a better scan, then the most similar ones. */
export const waitingPairs = (photos: Photo[]): DuplicatePair[] => {
  const byId = new Map(photos.map(photo => [photo.id, photo])), separate = separateShots(photos), currentId = currentPhotoId(photos);
  const pairs = new Map<string, DuplicatePair & { match: ScanMatch }>(), offered = new Map<string, DuplicatePair>();
  for (const first of photos) for (const { photoId, originalRevision, ...match } of validCheck(first)?.matches ?? []) {
    const second = byId.get(photoId);
    if (!second || match.similarity < SHOWN_FROM || originalRevision !== similaritySourceRevision(second) || separate(first, second)) continue;
    const key = pairKey({ first, second }), known = pairs.get(key);
    if (!known || match.similarity > known.match.similarity) pairs.set(key, { first, second, match });
  }
  /** Offers two photos whatever the check says. */
  const offer = (first: Photo | undefined, second: Photo, rescan: boolean): void => {
    if (!first || first === second || separate(first, second)) return;
    const key = pairKey({ first, second }), known = pairs.get(key);
    if (!offered.has(key)) offered.set(key, { first, second, match: !known ? null : known.first === first ? known.match : flipMatch(known.match), ...(rescan ? { rescan } : {}) });
  };
  const rescanned = (photo: Photo) => photo.rescanOf ? byId.get(currentId(photo.rescanOf)) : undefined;
  // The joined photo names the other one from the first save on. By then it may be marked as a better scan of a third one (joinPhotos.ts).
  for (const kept of photos) for (const id of kept.mergedIds ?? []) {
    const other = byId.get(id);
    if (!other) continue;
    const better = rescanned(kept) === other;
    if (rescanned(other) === kept) offer(kept, other, true);
    // Neither is a better scan: they stay on the sides they had, as the dialog may be open.
    else if (!better && pairs.get(pairKey({ first: kept, second: other }))?.first === kept) offer(kept, other, false);
    else offer(other, kept, better);
  }
  for (const photo of photos) offer(rescanned(photo), photo, true);
  const found = [...pairs].flatMap(([key, pair]) => offered.has(key) ? [] : [pair]);
  return [...offered.values(), ...found.sort((a, b) => b.match.similarity - a.match.similarity)];
};
