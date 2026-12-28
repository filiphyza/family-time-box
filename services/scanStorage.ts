import type { Photo, ScanMatch, ScanRef } from '../types';
import { joinPhotos as joined, missesDetails, movedToScan, type JoinChoices } from '../utils/joinPhotos';
import { applyPhotoChanges, sameValue } from '../utils/photoChanges';
import { indexesOf, withoutIndexes } from '../utils/photoIndexes';
import { createThumbnail } from '../utils/thumbnails';
import { PhotoChangedElsewhere, readPicture, storedAddress, type PhotoResultDecision, type ScanPictures, type StorageAdapter } from './storageService';

// Several scans in one photo. The pictures are copied first, then a record names them, and only then something is
// removed: whatever fails, or if the page closes, a scan is in two places for a while, but never in none.

export interface NewScan { dataUrl: string; fileName: string; brokenOff?: boolean }
/** The open archive during one turn of the write queue. */
interface OpenArchive {
  adapter: StorageAdapter;
  /** What the page knows. */
  photos(): Photo[];
  remember(photo: Photo, newScan?: boolean): void;
  forget(id: string): void;
}
export type ScanTurn = <T>(work: (open: OpenArchive) => Promise<T>) => Promise<T>;

// --- Is it still the same photo?

/** Computed, or handled with the pictures below. */
const NOT_COMPARED = new Set(['originalUrl', 'originalRevision', 'restoredUrl', 'thumbnailUrl', 'thumbnailSource', 'isRestoring', 'serverAnalysis']);
/** The name of the shown scan. It keeps it when another one is shown, so one scan is never taken for two. */
const shownScanId = ({ id, originalRevision }: Photo) => !originalRevision || originalRevision === 'legacy-v1' ? `${id}-legacy-v1` : originalRevision;
const samePhoto = (one: Photo, other: Photo): boolean => {
  const [a, b] = [one, other].map(photo => withoutIndexes(photo) as Record<string, unknown>);
  return shownScanId(one) === shownScanId(other) && (['originalUrl', 'restoredUrl'] as const).every(field => storedAddress(one[field]) === storedAddress(other[field]))
    && [...new Set([...Object.keys(a), ...Object.keys(b)])].every(field => NOT_COMPARED.has(field) || sameValue(a[field], b[field]));
};

/** The record with its stored addresses, or undefined when there is none. */
const readStored = async (adapter: StorageAdapter, id: string): Promise<Photo | undefined> => {
  let found: Photo | undefined;
  try { await adapter.saveResult(id, {}, stored => { found = stored; if (!stored) throw new PhotoChangedElsewhere(); return stored; }); }
  catch (error) { if (!(error instanceof PhotoChangedElsewhere)) throw error; }
  return found;
};
/** The photo on screen as it is now, with addresses the page can show; null when it is gone. */
const loadLatest = ({ adapter, photos }: OpenArchive, shown: Photo): Promise<Photo | null> => adapter.loadPhoto(photos().find(({ id }) => id === shown.id) ?? shown);
/** The photo that is on screen, as the page and as the archive have it; fails when it is not that any more. */
const readShown = async (open: OpenArchive, shown: Photo): Promise<{ latest: Photo; stored: Photo }> => {
  // In this order: whatever is saved in between, one of the two comparisons finds it.
  const stored = await readStored(open.adapter, shown.id), latest = await loadLatest(open, shown);
  if (!stored || !latest || !samePhoto(latest, shown)) throw new PhotoChangedElsewhere();
  return { latest, stored };
};

/** Saves what `change` makes of `stored`, if it is still that. Returns the page's copy. `pages`: addresses the page can show, by stored one. */
const saveChange = async ({ adapter, remember }: OpenArchive, { latest, stored }: { latest: Photo; stored: Photo }, change: (stored: Photo, images: Partial<Photo>) => Photo,
  { images = {}, pages = new Map<string, string>(), newScan = false } = {} as { images?: Partial<Photo>; pages?: Map<string, string>; newScan?: boolean }): Promise<Photo> => {
  const decide: PhotoResultDecision = (now, saved) => {
    if (!now || !samePhoto(now, stored)) throw new PhotoChangedElsewhere();
    return change(now, saved);
  };
  const changes = (await adapter.saveResult(stored.id, images, decide, newScan)).map(item =>
    !('value' in item) || item.path.length > 1 ? item : item.path[0] === 'thumbnailUrl' ? { path: item.path, value: images.thumbnailUrl } : typeof item.value === 'string' ? { path: item.path, value: pages.get(item.value) ?? item.value } : item);
  const photo = applyPhotoChanges(newScan ? withoutIndexes(latest) as Photo : latest, changes);
  remember(photo, newScan);
  return photo;
};

// --- Pictures

type Scan = Omit<ScanRef, 'width' | 'height'> & Partial<ScanRef>;
const shownScan = (photo: Photo): Scan => ({
  id: shownScanId(photo), originalUrl: photo.originalUrl, fileName: photo.fileName, ...(photo.needsRescan === undefined ? {} : { needsRescan: photo.needsRescan }),
  ...(photo.restoredUrl ? { restoredUrl: photo.restoredUrl, ...(photo.restoredFrame ? { restoredFrame: photo.restoredFrame } : {}) } : {}),
});
const scansOf = (photo: Photo): Scan[] => [shownScan(photo), ...photo.otherScans || []];
const withoutScan = (photo: Photo): Photo => {
  const { restoredUrl: _restored, restoredFrame: _frame, needsRescan: _mark, thumbnailUrl: _thumbnail, thumbnailSource: _source, autoSuggestions: _auto, ...rest } = photo;
  return rest as Photo;
};

/** Reads the picture at a stored address or one of the page. */
const pictureAt = async (adapter: StorageAdapter, address: string): Promise<Blob> => {
  const url = await adapter.scanAddress(address);
  try { return await readPicture(url); } finally { if (url !== address) URL.revokeObjectURL(url); }
};
/** Also makes sure that it is a picture that can be opened. */
const sizeOf = async (picture: Blob): Promise<{ width: number; height: number }> => {
  const image = new Image(), url = URL.createObjectURL(picture);
  try {
    image.src = url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
};
const asRef = async (adapter: StorageAdapter, scan: Scan): Promise<ScanRef> => ({ ...scan, ...(scan.width && scan.height ? { width: scan.width, height: scan.height } : await sizeOf(await pictureAt(adapter, scan.originalUrl))) });

/** Whether the copy has the very bytes of the picture. A picture that cannot be read is an error, a copy that cannot is no copy. */
const isCopy = async (adapter: StorageAdapter, copy: string | undefined, picture: string | undefined): Promise<boolean> => {
  if (!picture || copy === picture) return true;
  const original = await pictureAt(adapter, picture), other = copy && await pictureAt(adapter, copy).catch(() => null);
  if (!other || other.size !== original.size) return false;
  const [a, b] = await Promise.all([original, other].map(async blob => new Uint8Array(await blob.arrayBuffer())));
  return a.every((byte, index) => byte === b[index]);
};
/** For a scan that is also the shown one of the photo, but with another enhanced version. */
const secondId = (scan: Scan, from: Photo) => `${scan.id}-${from.id}`;
/** Whether `photo` has this scan of `from` with the same pictures, shown or not. */
const hasScan = async (adapter: StorageAdapter, photo: Photo, scan: Scan, from: Photo): Promise<boolean> => {
  for (const own of scansOf(photo)) if ((own.id === scan.id || own.id === secondId(scan, from))
    && await isCopy(adapter, own.originalUrl, scan.originalUrl) && await isCopy(adapter, own.restoredUrl, scan.restoredUrl)) return true;
  return false;
};
/** Deleting a photo in the cloud deletes its folder of files. */
const isFileOf = (address: string | undefined, id: string) => Boolean(address?.includes(`/${encodeURIComponent(`photos/${id}/`)}`));

// --- Joining

const plain = (text?: string) => (text || '').normalize('NFC').replace(/\r\n?/g, '\n').trim();
const hasNotes = (notes: string | undefined, part: string | undefined) => `\n${plain(notes)}\n`.includes(`\n${plain(part)}\n`);
/** The notes of the kept photo once more, for when they are not known to be joined: nothing is lost, and nothing is there twice. */
const addNotes = (notes: string | undefined, other: string | undefined) => !plain(other) || hasNotes(notes, other) ? notes : plain(notes) ? `${plain(notes)}\n\n${plain(other)}` : other;

/** The other photo was changed after its details were joined. So the join is not finished but made anew, with what is new. */
const joinAnew = async (open: OpenArchive, kept: Photo, removedId: string): Promise<never> => {
  const stored = await readStored(open.adapter, kept.id), latest = await loadLatest(open, kept);
  if (stored && latest) await saveChange(open, { latest, stored }, now => ({ ...now, mergedIds: (now.mergedIds || []).filter(id => id !== removedId) }));
  throw new PhotoChangedElsewhere();
};

export const joinPhotos = async (turn: ScanTurn, kept: Photo, removed: Photo, match: ScanMatch | null, choices: JoinChoices, onKept: () => Promise<void>): Promise<Photo> => {
  if (kept.id === removed.id) throw new Error('A photo cannot be joined with itself.');
  const photo = await turn(async open => {
    const { adapter, remember } = open;
    const stored = await readStored(adapter, kept.id), latest = await loadLatest(open, kept), other = await loadLatest(open, removed);
    // An earlier try got this far. The kept photo was then changed by that, and stays as it is now.
    const again = Boolean(stored?.mergedIds?.includes(removed.id));
    if (!stored || !latest || !again && !samePhoto(latest, kept)) throw new PhotoChangedElsewhere();
    if (!other && again) { remember(latest); return latest; }
    if (!other || !samePhoto(other, removed)) throw new PhotoChangedElsewhere();
    if (again && missesDetails(stored, other)) return joinAnew(open, kept, removed.id);

    const scans: ScanRef[] = [];
    for (const scan of scansOf(other)) if (!await hasScan(adapter, stored, scan, other)) {
      const { originalUrl, restoredUrl } = scan, { restoredUrl: _, ...ref } = await asRef(adapter, scan);
      scans.push({ ...ref, id: scan.id === shownScanId(stored) ? secondId(scan, other) : scan.id, ...await adapter.storeScan(kept.id, { originalUrl, ...(restoredUrl ? { restoredUrl } : {}) }) });
    }
    // Copying can take long.
    const still = await loadLatest(open, removed);
    if (!still || !samePhoto(still, removed)) throw new PhotoChangedElsewhere();
    let notes = latest.notes;
    let result = await saveChange(open, { latest, stored }, now => {
      // A scan that is there with other pictures is an earlier copy of the same one.
      const others = (now.otherScans || []).filter(scan => !scans.some(({ id }) => id === scan.id)), base = scans.length ? { ...now, otherScans: others } : now;
      if (again) return scans.length ? { ...base, otherScans: [...others, ...scans] } : now;
      // The faces that were found help to tell whose tags are on one face. In the cloud they are not in the record.
      const next = joined({ ...base, faceRecognition: latest.faceRecognition, notes: latest.notes }, other, match, choices, scans);
      notes = next.notes;
      const { notes: _notes, ...details } = withoutIndexes(next), own = adapter.notesApart ? now.notes : notes;
      return { ...details, ...(own === undefined ? {} : { notes: own }), ...indexesOf(now) } as Photo;
    });
    if (adapter.notesApart) {
      const now = await adapter.loadPhoto(result), choice = choices.fields.notes;
      if (!now) throw new PhotoChangedElsewhere();
      const untouched = plain(now.notes) === plain(kept.notes);
      if (again) notes = choice === 'kept' ? now.notes : choice === 'removed' && untouched ? other.notes : addNotes(now.notes, other.notes);
      else if (!untouched) notes = hasNotes(notes, other.notes) ? addNotes(now.notes, other.notes) : now.notes; // written elsewhere just now
      if (plain(notes) !== plain(now.notes)) await adapter.savePhoto({ ...now, notes }, false, false, now);
      else notes = now.notes;
      if (notes !== undefined) remember(result = { ...result, notes });
    }
    return result;
  });
  // Outside the queue, as it saves the family tree.
  await onKept();
  return turn(async open => {
    const { adapter, forget, photos } = open, other = await loadLatest(open, removed);
    if (other) {
      if (!samePhoto(other, removed)) return joinAnew(open, photo, removed.id);
      const stored = await readStored(adapter, kept.id);
      if (!stored?.mergedIds?.includes(removed.id)) throw new PhotoChangedElsewhere();
      for (const scan of scansOf(other)) if (!await hasScan(adapter, stored, scan, other)) throw new Error('A scan is not in the joined photo, so the other photo stays.');
      if ([...scansOf(stored).flatMap(scan => [scan.originalUrl, scan.restoredUrl]), stored.thumbnailUrl].some(address => isFileOf(address, removed.id))) throw new Error('The joined photo uses a file of the other one, which therefore stays.');
      await adapter.deletePhoto(removed.id);
    }
    forget(removed.id);
    return photos().find(({ id }) => id === kept.id) ?? photo;
  });
};

// --- The scans of one photo

/** Shows `scan`, with its stored addresses, in place of the present one, which goes to the others. */
const show = async (open: OpenArchive, shown: { latest: Photo; stored: Photo }, scan: ScanPictures & Pick<ScanRef, 'id' | 'fileName' | 'needsRescan' | 'restoredFrame'>, match: ScanMatch | null): Promise<Photo> => {
  const { adapter } = open, old = await asRef(adapter, shownScan(shown.stored));
  const pages = new Map<string, string>();
  for (const address of [scan.originalUrl, scan.restoredUrl]) if (address) pages.set(address, await adapter.scanAddress(address));
  const images: Partial<Photo> = { thumbnailUrl: await createThumbnail(pages.get(scan.restoredUrl || scan.originalUrl)!), thumbnailSource: scan.restoredUrl ? 'restored' : 'original' };
  return saveChange(open, shown, (now, saved) => ({
    ...withoutScan(now), ...movedToScan(now, match), ...saved, originalUrl: scan.originalUrl, originalRevision: scan.id, fileName: scan.fileName,
    ...(scan.needsRescan === undefined ? {} : { needsRescan: scan.needsRescan }), ...(scan.restoredUrl ? { restoredUrl: scan.restoredUrl, ...(scan.restoredFrame ? { restoredFrame: scan.restoredFrame } : {}) } : {}),
    otherScans: [...(now.otherScans || []).filter(({ id }) => id !== scan.id), old],
  }), { images, pages, newScan: true });
};

export const addScan = (turn: ScanTurn, photo: Photo, { dataUrl, fileName, brokenOff }: NewScan, match: ScanMatch | null): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo);
  await sizeOf(await readPicture(dataUrl)); // before anything is stored
  const { originalUrl } = await open.adapter.storeScan(photo.id, { originalUrl: dataUrl });
  return show(open, shown, { id: crypto.randomUUID(), originalUrl, fileName, ...(brokenOff ? { needsRescan: true } : {}) }, match);
});

const scanIn = (photo: Photo, scanId: string): ScanRef => {
  const scan = photo.otherScans?.find(({ id }) => id === scanId);
  if (!scan) throw new PhotoChangedElsewhere();
  return scan;
};

export const showScan = (turn: ScanTurn, photo: Photo, scanId: string, match: ScanMatch | null): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo);
  return show(open, shown, scanIn(shown.stored, scanId), match);
});

const removeScan = (open: OpenArchive, shown: { latest: Photo; stored: Photo }, scanId: string): Promise<Photo> => saveChange(open, shown, now => {
  const { otherScans = [], ...rest } = now, others = otherScans.filter(({ id }) => id !== scanId);
  return others.length ? { ...rest, otherScans: others } : rest;
});

export const deleteScan = (turn: ScanTurn, photo: Photo, scanId: string): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo);
  scanIn(shown.stored, scanId);
  return removeScan(open, shown, scanId);
});

const withPageAddresses = async <T extends ScanPictures & Pick<Photo, 'thumbnailUrl'>>(adapter: StorageAdapter, photo: T): Promise<T> => {
  const result = { ...photo };
  for (const field of ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const) if (photo[field]) result[field] = await adapter.scanAddress(photo[field]!);
  return result;
};

export const separateScan = (turn: ScanTurn, photo: Photo, scanId: string, newId: string, match: ScanMatch | null): Promise<{ photo: Photo; separate: Photo }> => turn(async open => {
  const { adapter, photos, remember } = open, shown = await readShown(open, photo), scan = scanIn(shown.stored, scanId);
  /** The stored photo that was made of this scan, with all of its pictures. */
  const madeOfIt = async (id: string) => {
    const stored = await readStored(adapter, id);
    return stored && shownScanId(stored) === scan.id && stored.separateFrom?.includes(photo.id) && await hasScan(adapter, stored, scan, shown.stored) ? stored : undefined;
  };
  const candidates = [newId, ...photos().filter(item => shownScanId(item) === scan.id && item.id !== photo.id).map(({ id }) => id)];
  // An earlier try may have made the photo already.
  let separate: Photo | undefined;
  for (const id of candidates) if (!separate) {
    const made = await madeOfIt(id), latest = made && await adapter.loadPhoto(made);
    if (latest) separate = await withPageAddresses(adapter, latest);
  }
  if (separate) remember(separate);
  else {
    if (await readStored(adapter, newId)) throw new Error('There is a photo with this id already.');
    const { originalUrl, restoredUrl } = scan, copy: ScanPictures = await adapter.storeScan(newId, { originalUrl, ...(restoredUrl ? { restoredUrl } : {}) });
    const pages = await withPageAddresses(adapter, copy);
    const { otherScans: _scans, mergedIds: _merged, series, ...details } = withoutScan(withoutIndexes(shown.latest) as Photo);
    const made: Photo = {
      ...details, ...movedToScan(details as Photo, match), id: newId, ...copy, originalRevision: scan.id, fileName: scan.fileName,
      // One photo stands for a series.
      ...(series ? { series: { id: series.id, name: series.name } } : {}), ...(scan.needsRescan === undefined ? {} : { needsRescan: scan.needsRescan }), ...(scan.restoredFrame ? { restoredFrame: scan.restoredFrame } : {}),
      separateFrom: [...new Set([...details.separateFrom || [], photo.id])],
      thumbnailUrl: await createThumbnail(pages.restoredUrl || pages.originalUrl), thumbnailSource: copy.restoredUrl ? 'restored' : 'original',
    };
    await adapter.savePhoto(made, false, true);
    separate = { ...made, ...pages };
    remember(separate, true);
    if (!await madeOfIt(newId)) throw new Error('The scan is not complete in its own photo, so it also stays in the other one.');
  }
  return { photo: await removeScan(open, shown, scanId), separate };
});
