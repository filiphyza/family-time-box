import type { FileDetails, Photo, QuarterTurns, ScanMatch, ScanRef } from '../types';
import { readPictureSize } from './readPictureSize';
import { hasScan, shownScanId } from '../utils/fileSource';
import { filled, hasText, joinPhotos as joined, joinTwoTexts, missesDetails, movedToScan, plain, withoutJoin, withoutOwnRescan, type JoinChoices } from '../utils/joinPhotos';
import { copyAllDetails, copyToSeparate, isAbout, isBaseFrom, isCopied, keepPrint, moveDetails, renameDetails, startRename, startSeparate, withoutEntries } from '../utils/movedDetails';
import { applyPhotoChanges, photoChanges, sameValue } from '../utils/photoChanges';
import { applyStoredChanges, indexesOf, withoutIndexes } from '../utils/photoIndexes';
import { turnPositions } from '../utils/restoredFrame';
import { createThumbnail } from '../utils/thumbnails';
import { PhotoChangedElsewhere, PictureLost, readPicture, rotatePicture, ScanUnreadable, storedAddress, type PhotoResultDecision, type ScanPictures, type StorageAdapter } from './storageService';

// Several scans in one photo. The pictures are copied first, then a record names them, and only then something is
// removed: whatever fails, or if the page closes, a scan is in two places for a while, but never in none.

export interface NewScan { dataUrl: string; fileName: string; brokenOff?: boolean; details?: FileDetails }
/** `keepUnreadable`: goes on when the scan that is shown now is lost, not when it cannot be read for the moment. It stays with the others, with its address. */
export interface ShowOptions { keepUnreadable?: boolean }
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

/** Computed, or handled with the pictures below. File details are not compared either, but copied as they are stored. */
const NOT_COMPARED = new Set(['originalUrl', 'originalRevision', 'restoredUrl', 'thumbnailUrl', 'thumbnailSource', 'isRestoring', 'serverAnalysis']);
const samePhoto = (one: Photo, other: Photo): boolean => {
  const [a, b] = [one, other].map(photo => withoutIndexes(photo) as Record<string, unknown>);
  return shownScanId(one) === shownScanId(other) && (['originalUrl', 'restoredUrl'] as const).every(field => storedAddress(one[field]) === storedAddress(other[field]))
    && [...new Set([...Object.keys(a), ...Object.keys(b)])].every(field => field === 'fileDetails' || NOT_COMPARED.has(field) || sameValue(filled(a[field]), filled(b[field])));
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
/** What the person changed in the photo since it was last stored: typed just now, or a save that failed. `known`: how the page knew it as stored when it showed `shown`; what the archive got since is not undone. */
const pendingChanges = (known: Photo, shown: Photo) => photoChanges(withoutIndexes(known) as Photo, withoutIndexes(shown) as Photo).filter(({ path }) => !NOT_COMPARED.has(path[0]));
/** An error of it is `unsaved` when more than texts about a file could not be saved: those can wait elsewhere, the rest only in its photo. */
const savePending = async (open: OpenArchive, shown: Photo, known: Photo | undefined): Promise<void> => {
  const pending = known ? pendingChanges(known, shown) : [];
  if (!pending.length) return;
  try {
    const before = await loadLatest(open, shown);
    if (!before || shownScanId(before) !== shownScanId(shown)) throw new PhotoChangedElsewhere();
    const edited = applyPhotoChanges(before, pending);
    if (photoChanges(before, edited).length) await open.adapter.savePhoto(edited, false, before);
  } catch (error) { throw pending.some(({ path }) => path[0] !== 'fileDetails') ? Object.assign(error as Error, { unsaved: true }) : error; }
};
/** The photo that is on screen, as the page and as the archive have it; fails when it is not that any more. What is not saved yet is saved first. */
const readShown = async (open: OpenArchive, shown: Photo, known: Photo | undefined): Promise<{ latest: Photo; stored: Photo }> => {
  await savePending(open, shown, known);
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
    !('value' in item) || item.path.length > 1 ? item : item.path[0] === 'thumbnailUrl' && images.thumbnailUrl ? { path: item.path, value: images.thumbnailUrl } : typeof item.value === 'string' ? { path: item.path, value: pages.get(item.value) ?? item.value } : item);
  // Another device may have put another picture in place while the answer to this save was lost.
  const replaced = newScan || changes.some(({ path }) => path[0] === 'originalUrl' || path[0] === 'originalRevision');
  const photo = applyStoredChanges(newScan ? withoutIndexes(latest) as Photo : latest, changes);
  remember(photo, replaced);
  return photo;
};

// --- Pictures

const shownScan = (photo: Photo): ScanRef => ({
  id: shownScanId(photo), originalUrl: photo.originalUrl, fileName: photo.fileName, ...(photo.needsRescan === undefined ? {} : { needsRescan: photo.needsRescan }),
  ...(photo.restoredUrl ? { restoredUrl: photo.restoredUrl, ...(photo.restoredFrame ? { restoredFrame: photo.restoredFrame } : {}) } : {}),
});
const scansOf = (photo: Photo): ScanRef[] => [shownScan(photo), ...photo.otherScans || []];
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
    try { await image.decode(); } catch (cause) { throw new PictureLost('A picture cannot be opened.', { cause }); }
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
};
/** Reads only the beginning of the picture. Fails when its address does not open. */
const readStart = async (adapter: StorageAdapter, address: string) => {
  const url = await adapter.scanAddress(address);
  try { return await readPictureSize(url); } finally { if (url !== address) URL.revokeObjectURL(url); }
};
const sizeAt = async (adapter: StorageAdapter, address: string): Promise<{ width: number; height: number }> => {
  return await readStart(adapter, address) ?? sizeOf(await pictureAt(adapter, address));
};
const asRef = async (adapter: StorageAdapter, scan: ScanRef): Promise<ScanRef> => ({ ...scan, ...(scan.width && scan.height ? {} : await sizeAt(adapter, scan.originalUrl)) });

const startsWith = async (picture: Blob, part: Blob): Promise<boolean> => {
  const [a, b] = await Promise.all([picture, part].map(async blob => new Uint8Array(await blob.arrayBuffer())));
  return b.length <= a.length && b.every((byte, index) => byte === a[index]);
};
/** Only what is certainly lost may be replaced or left out. Everything else stops the work, and the photos stay as they are. */
const nullIfLost = (error: unknown): null => { if (error instanceof PictureLost) return null; throw error; };
/** Whether the copy has the very bytes of the picture. A lost picture is an error, a lost copy is no copy. */
const isCopy = async (adapter: StorageAdapter, copy: string | undefined, picture: string | undefined): Promise<boolean> => {
  if (!picture || copy === picture) return true;
  if (adapter.checksum) {
    const [expected, found] = await Promise.all([adapter.checksum(picture), copy ? adapter.checksum(copy).catch(nullIfLost) : null]);
    if (expected && found !== undefined) {
      if (!copy || found !== expected) return false;
      await readStart(adapter, copy); // the file is there, but its link could have ended
      return true;
    }
  }
  const original = await pictureAt(adapter, picture), other = copy && await pictureAt(adapter, copy).catch(nullIfLost);
  return Boolean(other) && other!.size === original.size && startsWith(original, other!);
};
/** Whether nothing is lost without this copy: it is not there, cannot be opened, or is only the beginning of the picture. */
const isBroken = async (adapter: StorageAdapter, copy: string, picture: string | undefined): Promise<boolean> => {
  const blob = await pictureAt(adapter, copy).then(async found => { await sizeOf(found); return found; }).catch(nullIfLost);
  if (!blob) return true;
  return Boolean(picture) && startsWith(await pictureAt(adapter, picture!), blob);
};
/** Whether an entry with the name of this scan is only a failed copy of it. Another picture that can be opened is a version of its own. */
const isFailedCopy = async (adapter: StorageAdapter, entry: ScanRef, scan: ScanRef): Promise<boolean> => {
  for (const [copy, picture] of [[entry.originalUrl, scan.originalUrl], [entry.restoredUrl, scan.restoredUrl]]) {
    if (copy && !(picture && await isCopy(adapter, copy, picture)) && !await isBroken(adapter, copy, picture)) return false;
  }
  return true;
};
/** For a scan that the photo has already, but with another enhanced version. */
const secondId = (scan: ScanRef, from: Photo) => `${scan.id}-${from.id}`;
/** This scan of `from` with the same pictures in `photo`, shown or not. */
const ownScan = async (adapter: StorageAdapter, photo: Photo, scan: ScanRef, from: Photo): Promise<ScanRef | undefined> => {
  for (const own of scansOf(photo)) if ((own.id === scan.id || own.id.startsWith(secondId(scan, from)))
    && await isCopy(adapter, own.originalUrl, scan.originalUrl) && await isCopy(adapter, own.restoredUrl, scan.restoredUrl)) return own;
};
/** What was changed about a scan of the other photo since it was copied to `own`. `live`: that photo shows it, so there it is as it is now. */
const withLatestMark = (photo: Photo, own: ScanRef, theirs: ScanRef, live: boolean): Photo => {
  // Elsewhere nobody can tell which one is newer: a mark that somebody set on either one stays.
  if (own.id === shownScanId(photo)) return theirs.needsRescan ? { ...photo, needsRescan: true } : photo;
  const latest = { ...(theirs.needsRescan || live && theirs.needsRescan === false ? { needsRescan: theirs.needsRescan } : {}), ...(live && theirs.restoredUrl && theirs.restoredFrame ? { restoredFrame: theirs.restoredFrame } : {}) };
  return { ...photo, otherScans: photo.otherScans?.map(scan => scan.id === own.id ? { ...scan, ...latest } : scan) };
};
/** Deleting a photo in the cloud deletes its folder of files. */
const isFileOf = (address: string | undefined, id: string) => Boolean(address?.includes(`/${encodeURIComponent(`photos/${id}/`)}`));

// --- File details

/** False: the rules refuse them. Asked before anything is changed: when they cannot be reached just now, the work stops here, as nothing would move them later. */
const takesDetails = async (adapter: StorageAdapter, id: string): Promise<boolean> => await adapter.readsFileDetails?.(id) ?? true;
/** The stored details after a change, by photo. */
type StoredDetails = Map<string, Photo['fileDetails']>;
const changeDetails = async (adapter: StorageAdapter, ids: string[], change: (photos: Map<string, Photo>) => (Photo | undefined)[]): Promise<StoredDetails> => {
  let result: Photo[] = [];
  await adapter.changeFileDetails(ids, photos => result = change(new Map(photos.map(photo => [photo.id, photo]))).filter(photo => photo !== undefined));
  return new Map(result.map(({ id, fileDetails }) => [id, fileDetails]));
};
/** The same for one photo. */
const changeDetailsOf = (adapter: StorageAdapter, id: string, change: (photo: Photo) => Photo) => changeDetails(adapter, [id], photos => [...photos.values()].map(change));
const withStored = (photo: Photo, stored?: StoredDetails): Photo => {
  if (!stored?.has(photo.id)) return photo;
  const { fileDetails: _old, ...rest } = photo, now = stored.get(photo.id);
  return now && Object.keys(now).length ? { ...rest, fileDetails: now } : rest;
};
/** After the record, which does not name the old place any more. When this fails, an entry stays there that nobody sees. If its scan ever comes back, the details that come with it replace the entry. */
const tidyDetails = async (work: () => Promise<StoredDetails | undefined>): Promise<StoredDetails | undefined> => {
  try { return await work(); }
  catch (error) { console.warn('The file details of a scan could not be removed from their old place.', error); }
};

// --- Joining

/** The other photo was changed after its details were joined. So the join is not finished but made anew, with what is new. */
const joinAnew = async (open: OpenArchive, kept: Photo, removed: Photo): Promise<never> => {
  const stored = await readStored(open.adapter, kept.id), latest = await loadLatest(open, kept);
  if (stored && latest) await saveChange(open, { latest, stored }, now => withoutJoin(now, removed, kept));
  throw new PhotoChangedElsewhere();
};

/** `names`: of the other photo's scans in the kept one. */
const joinDetails = (adapter: StorageAdapter, keptId: string, otherId: string, names: Map<string, string>): Promise<StoredDetails> => changeDetails(adapter, [keptId, otherId], photos => {
  const [kept, other] = [photos.get(keptId), photos.get(otherId)];
  return kept && other ? copyAllDetails(kept, other, names) : [kept];
});

/** Takes the mark "a better scan of the other photo" from the joined one. If that fails it says nothing any more, as a photo is no pair with itself. */
const endRescan = async (open: OpenArchive, kept: Photo): Promise<void> => {
  if (withoutOwnRescan(kept) === kept) return;
  try {
    const stored = await readStored(open.adapter, kept.id), latest = await loadLatest(open, kept);
    if (stored && latest) await saveChange(open, { latest, stored }, now => withoutOwnRescan(now));
  } catch (error) { console.warn('A joined photo is still marked as a better scan of the other one.', error); }
};

/** `known`: of both photos. */
export const joinPhotos = async (turn: ScanTurn, kept: Photo, removed: Photo, known: (Photo | undefined)[], match: ScanMatch | null, choices: JoinChoices, onKept: () => Promise<void>): Promise<Photo> => {
  if (kept.id === removed.id) throw new Error('A photo cannot be joined with itself.');
  const photo = await turn(async open => {
    const { adapter, remember } = open;
    for (const [index, photo] of [kept, removed].entries()) await savePending(open, photo, known[index]);
    const stored = await readStored(adapter, kept.id), latest = await loadLatest(open, kept), other = await loadLatest(open, removed);
    // An earlier try got this far. The kept photo was then changed by that, and stays as it is now.
    const again = Boolean(stored?.mergedIds?.includes(removed.id));
    if (!stored || !latest || !again && !samePhoto(latest, kept)) throw new PhotoChangedElsewhere();
    if (!other && again) { remember(latest); return latest; }
    if (!other || !samePhoto(other, removed)) throw new PhotoChangedElsewhere();
    const takes = await takesDetails(adapter, removed.id);
    // Notes that are a record of their own may just not be joined yet, which is made up for below.
    const addsNotes = adapter.notesApart && choices.fields.notes !== 'kept' && choices.fields.notes !== 'removed';
    if (again && missesDetails(addsNotes ? { ...latest, notes: joinTwoTexts(latest.notes, other.notes) } : latest, other, match)) return joinAnew(open, kept, removed);

    const scans: ScanRef[] = [], failed = new Set<string>(), copied: { own: ScanRef; theirs: ScanRef }[] = [];
    /** Its own name, or another one where that is taken by a picture that has to stay. */
    const freeId = async (scan: ScanRef): Promise<string> => {
      for (let n = 0; ; n++) {
        const id = n ? `${secondId(scan, other)}${n > 1 ? `-${n}` : ''}` : scan.id, entry = stored.otherScans?.find(item => item.id === id);
        if (id === shownScanId(stored) || scans.some(item => item.id === id) || entry && !await isFailedCopy(adapter, entry, scan)) continue;
        if (entry) failed.add(id);
        return id;
      }
    };
    const names = new Map<string, string>(); // of the other photo's scans in this one
    for (const scan of scansOf(other)) {
      const own = await ownScan(adapter, stored, scan, other);
      if (own) { copied.push({ own, theirs: scan }); names.set(scan.id, own.id); continue; }
      const { originalUrl, restoredUrl } = scan, { restoredUrl: _, ...ref } = await asRef(adapter, scan);
      const id = await freeId(scan);
      names.set(scan.id, id);
      scans.push({ ...ref, id, ...await adapter.storeScan(kept.id, { originalUrl, ...(restoredUrl ? { restoredUrl } : {}) }) });
    }
    // Copying can take long.
    const still = await loadLatest(open, removed);
    if (!still || !samePhoto(still, removed)) throw new PhotoChangedElsewhere();
    const details = takes ? await joinDetails(adapter, kept.id, removed.id, names) : undefined;
    let notes = latest.notes;
    let result = await saveChange(open, { latest, stored }, now => {
      const marked = copied.reduce((photo, { own, theirs }) => withLatestMark(photo, own, theirs, theirs.id === shownScanId(other)), now), others = (marked.otherScans || []).filter(({ id }) => !failed.has(id));
      const base = scans.length ? { ...marked, otherScans: others } : marked;
      if (again) return scans.length ? { ...base, otherScans: [...others, ...scans] } : base;
      // The faces that were found help to tell whose tags are on one face. In the cloud they are not in the record.
      const next = joined({ ...base, faceRecognition: latest.faceRecognition, notes: latest.notes }, other, match, choices, scans);
      notes = next.notes;
      const { notes: _notes, ...details } = withoutIndexes(next), own = adapter.notesApart ? now.notes : notes;
      return { ...details, ...(own === undefined ? {} : { notes: own }), ...indexesOf(now) } as Photo;
    });
    if (adapter.notesApart) {
      const now = await adapter.loadPhoto(result);
      if (!now) throw new PhotoChangedElsewhere();
      if (again) notes = joinTwoTexts(now.notes, other.notes);
      else if (plain(now.notes) !== plain(latest.notes)) notes = hasText(notes, other.notes) ? joinTwoTexts(now.notes, other.notes) : now.notes; // written elsewhere just now
      if (plain(notes) !== plain(now.notes)) await adapter.savePhoto({ ...now, notes }, false, now);
      else notes = now.notes;
      if (notes !== undefined) result = { ...result, notes };
    }
    remember(result = withStored(result, details));
    return result;
  });
  // Outside the queue, as it saves the family tree.
  await onKept();
  return turn(async open => {
    const { adapter, forget, photos, remember } = open, other = await loadLatest(open, removed), present = () => photos().find(({ id }) => id === kept.id) ?? photo;
    let readsFiles = false;
    if (other) {
      if (!samePhoto(other, removed)) return joinAnew(open, kept, removed);
      const stored = await readStored(adapter, kept.id);
      if (!stored?.mergedIds?.includes(removed.id)) throw new PhotoChangedElsewhere();
      const names = new Map<string, string>();
      for (const scan of scansOf(other)) {
        const own = await ownScan(adapter, stored, scan, other);
        if (!own) throw new Error('A scan is not in the joined photo, so the other photo stays.');
        names.set(scan.id, own.id);
      }
      if ([...scansOf(stored).flatMap(scan => [scan.originalUrl, scan.restoredUrl]), stored.thumbnailUrl].some(address => isFileOf(address, removed.id))) throw new Error('The joined photo uses a file of the other one, which therefore stays.');
      // Again, as some may have been written since.
      readsFiles = await takesDetails(adapter, removed.id);
      if (readsFiles) remember(withStored(present(), await joinDetails(adapter, kept.id, removed.id, names)));
      // Comparing can take long, so both are looked at once more in the very step that deletes.
      let changed = false;
      const check = (now: Photo | undefined, keptNow: Photo | undefined) => {
        changed = Boolean(now && !samePhoto(now, other));
        if (changed || !keptNow || !samePhoto(keptNow, stored)) throw new PhotoChangedElsewhere();
        // Written just now: joining once more copies it.
        if (now && readsFiles && !isCopied(keptNow, now, names)) throw new PhotoChangedElsewhere();
      };
      try { await adapter.deletePhoto(removed.id, { otherId: kept.id, readsFiles, check }); }
      catch (error) { if (changed) return joinAnew(open, kept, removed); throw error; }
    }
    forget(removed.id);
    // Only now, as another try would need to know what was copied.
    const tidied = await tidyDetails(async () => (other ? readsFiles : await takesDetails(adapter, kept.id)) ? changeDetailsOf(adapter, kept.id, item => withoutEntries(item, isBaseFrom(removed.id))) : undefined);
    if (tidied) remember(withStored(present(), tidied));
    await endRescan(open, present());
    return present();
  });
};

// --- The scans of one photo

/** Shows `scan`, with its stored addresses, in place of the present one, which goes to the others. */
const show = async (open: OpenArchive, shown: { latest: Photo; stored: Photo }, scan: ScanPictures & Pick<ScanRef, 'id' | 'fileName' | 'needsRescan' | 'restoredFrame'>, match: ScanMatch | null, { keepUnreadable = false }: ShowOptions = {}): Promise<Photo> => {
  const { adapter } = open, present = shownScan(shown.stored);
  const old = await asRef(adapter, present).catch(error => {
    if (!(error instanceof PictureLost)) throw error;
    if (keepUnreadable) return present;
    throw new ScanUnreadable('The scan that is shown now is lost.', { cause: error });
  });
  const pages = new Map<string, string>();
  for (const address of [scan.originalUrl, scan.restoredUrl]) if (address) pages.set(address, await adapter.scanAddress(address));
  const images: Partial<Photo> = { thumbnailUrl: await createThumbnail(pages.get(scan.restoredUrl || scan.originalUrl)!), thumbnailSource: scan.restoredUrl ? 'restored' : 'original' };
  return saveChange(open, shown, (now, saved) => ({
    ...withoutScan(now), ...movedToScan(now, match), ...saved, originalUrl: scan.originalUrl, originalRevision: scan.id, fileName: scan.fileName,
    ...(scan.needsRescan === undefined ? {} : { needsRescan: scan.needsRescan }), ...(scan.restoredUrl ? { restoredUrl: scan.restoredUrl, ...(scan.restoredFrame ? { restoredFrame: scan.restoredFrame } : {}) } : {}),
    otherScans: [...(now.otherScans || []).filter(({ id }) => id !== scan.id), old],
  }), { images, pages, newScan: true });
};

/** In the cloud they are a record of their own, so they come after the scan. That one is stored: failing now would only add it twice. */
const addDetails = async ({ adapter, remember }: OpenArchive, photo: Photo, details: FileDetails): Promise<Photo> => {
  try {
    const now = await adapter.loadPhoto(photo); // as it is stored after the step before
    if (!now) return photo;
    const fileDetails = { ...now.fileDetails, [shownScanId(photo)]: details }, next = { ...photo, fileDetails };
    if (await adapter.savePhoto({ ...now, fileDetails }, false, now, true) === false) return photo;
    remember(next);
    return next;
  } catch (error) {
    console.warn('A scan was added without its file details.', error);
    return photo;
  }
};

export const addScan = (turn: ScanTurn, photo: Photo, known: Photo | undefined, { dataUrl, fileName, brokenOff, details }: NewScan, match: ScanMatch | null, options?: ShowOptions): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo, known);
  await sizeOf(await readPicture(dataUrl)); // before anything is stored
  const { originalUrl } = await open.adapter.storeScan(photo.id, { originalUrl: dataUrl });
  const added = await show(open, shown, { id: crypto.randomUUID(), originalUrl, fileName, ...(brokenOff ? { needsRescan: true } : {}) }, match, options);
  return details ? addDetails(open, added, details) : added;
});

/** Turns the scan that is shown, its enhanced version and every position on them. `known`: `photo` as it was last stored; what was typed since is saved too. */
export const rotatePhoto = (turn: ScanTurn, photo: Photo, known: Photo, turns: QuarterTurns): Promise<Photo> => turn(async open => {
  const { adapter } = open;
  const read = async () => {
    const stored = await readStored(adapter, photo.id), latest = await loadLatest(open, photo);
    // Another device may have turned or restored it meanwhile; then the user has not seen what this would turn.
    if (!stored || !latest || shownScanId(latest) !== shownScanId(photo) || storedAddress(latest.restoredUrl) !== storedAddress(photo.restoredUrl)) throw new PhotoChangedElsewhere();
    return { stored, latest };
  };
  const takes = await takesDetails(adapter, photo.id);
  let shown = await read();
  const edited = applyPhotoChanges(shown.latest, pendingChanges(known, photo));
  if (photoChanges(shown.latest, edited).length) { await adapter.savePhoto(edited, false, shown.latest); shown = await read(); }
  const [original, restored] = await Promise.all([photo.originalUrl, photo.restoredUrl].map(url => url && rotatePicture(url, turns)));
  const copy = await adapter.storeScan(photo.id, { originalUrl: original!, ...(restored ? { restoredUrl: restored } : {}) }), pages = new Map<string, string>();
  for (const address of [copy.originalUrl, copy.restoredUrl]) if (address) pages.set(address, await adapter.scanAddress(address));
  const images: Partial<Photo> = { thumbnailUrl: await createThumbnail(restored || original!), thumbnailSource: restored ? 'restored' : 'original' };
  const originalRevision = crypto.randomUUID(); // one for this turn, however often the change is made
  const oldId = shownScanId(shown.stored);
  let copied: FileDetails | undefined;
  const before = takes ? await changeDetailsOf(adapter, photo.id, item => { copied = item.fileDetails?.[oldId]; return startRename(item, oldId, originalRevision); }) : undefined;
  const turned = await saveChange(open, shown, (now, saved) => ({ ...now, ...turnPositions(now, turns), ...saved, ...copy, originalRevision, isRestoring: false }), { images, pages, newScan: true });
  if (!takes) return turned;
  const after = await tidyDetails(() => changeDetailsOf(adapter, photo.id, item => renameDetails(item, oldId, originalRevision, copied)));
  const result = withStored(turned, after ?? before);
  open.remember(result);
  return result;
});

const scanIn = (photo: Photo, scanId: string): ScanRef => {
  const scan = photo.otherScans?.find(({ id }) => id === scanId);
  if (!scan) throw new PhotoChangedElsewhere();
  return scan;
};

export const showScan = (turn: ScanTurn, photo: Photo, known: Photo | undefined, scanId: string, match: ScanMatch | null, options?: ShowOptions): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo, known);
  return show(open, shown, scanIn(shown.stored, scanId), match, options);
});

const removeScan = (open: OpenArchive, shown: { latest: Photo; stored: Photo }, scanId: string): Promise<Photo> => saveChange(open, shown, now => {
  const { otherScans = [], ...rest } = now, others = otherScans.filter(({ id }) => id !== scanId);
  return others.length ? { ...rest, otherScans: others } : rest;
});

export const deleteScan = (turn: ScanTurn, photo: Photo, known: Photo | undefined, scanId: string): Promise<Photo> => turn(async open => {
  const shown = await readShown(open, photo, known);
  scanIn(shown.stored, scanId);
  const { adapter, remember } = open, takes = await takesDetails(adapter, photo.id);
  let copied: Photo['fileDetails'];
  const before = takes ? await changeDetailsOf(adapter, photo.id, item => {
    if (!hasScan(item, scanId)) throw new PhotoChangedElsewhere();
    copied = item.fileDetails;
    return keepPrint(item, scanId);
  }) : undefined;
  const left = await removeScan(open, shown, scanId);
  if (!takes) return left;
  const after = await tidyDetails(() => changeDetailsOf(adapter, photo.id, item => withoutEntries(keepPrint(item, scanId, copied), isAbout(scanId))));
  const result = withStored(left, after ?? before);
  remember(result);
  return result;
});

const withPageAddresses = async <T extends ScanPictures & Pick<Photo, 'thumbnailUrl'>>(adapter: StorageAdapter, photo: T): Promise<T> => {
  const result = { ...photo };
  for (const field of ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const) if (photo[field]) result[field] = await adapter.scanAddress(photo[field]!);
  return result;
};

export const separateScan = (turn: ScanTurn, photo: Photo, known: Photo | undefined, scanId: string, newId: string, match: ScanMatch | null): Promise<{ photo: Photo; separate: Photo }> => turn(async open => {
  const { adapter, photos, remember } = open, shown = await readShown(open, photo, known), scan = scanIn(shown.stored, scanId);
  /** The stored photo that was made of this scan, with all of its pictures. */
  const madeOfIt = async (id: string) => {
    const stored = await readStored(adapter, id);
    return stored && shownScanId(stored) === scan.id && stored.separateFrom?.includes(photo.id) && await ownScan(adapter, stored, scan, shown.stored) ? stored : undefined;
  };
  const takes = await takesDetails(adapter, photo.id);
  const candidates = [newId, ...photos().filter(item => shownScanId(item) === scan.id && item.id !== photo.id).map(({ id }) => id)];
  // An earlier try may have made the photo already.
  let separate: Photo | undefined;
  for (const id of candidates) if (!separate) {
    const made = await madeOfIt(id), latest = made && await adapter.loadPhoto(made);
    if (latest) separate = await withPageAddresses(adapter, latest);
  }
  if (separate) {
    const ownId = separate.id;
    if (takes) remember(separate = withStored(separate, await changeDetails(adapter, [ownId, photo.id], stored => {
      const own = stored.get(ownId), from = stored.get(photo.id);
      return own && from ? copyToSeparate(own, from, scanId) : [own];
    })));
  } else {
    if (await readStored(adapter, newId)) throw new Error('There is a photo with this id already.');
    const { originalUrl, restoredUrl } = scan, copy: ScanPictures = await adapter.storeScan(newId, { originalUrl, ...(restoredUrl ? { restoredUrl } : {}) });
    const pages = await withPageAddresses(adapter, copy);
    let fileDetails: Photo['fileDetails'];
    if (takes) await changeDetailsOf(adapter, photo.id, item => { const [from, own] = startSeparate(item, scanId, newId); fileDetails = own; return from; });
    const { otherScans: _scans, mergedIds: _merged, rescanOf: _rescan, fileDetails: _files, series, ...details } = withoutScan(withoutIndexes(shown.latest) as Photo);
    const made: Photo = {
      ...details, ...movedToScan(details as Photo, match), id: newId, ...copy, originalRevision: scan.id, fileName: scan.fileName,
      // One photo stands for a series.
      ...(fileDetails ? { fileDetails } : {}), ...(series ? { series: { id: series.id, name: series.name } } : {}), ...(scan.needsRescan === undefined ? {} : { needsRescan: scan.needsRescan }), ...(scan.restoredFrame ? { restoredFrame: scan.restoredFrame } : {}),
      separateFrom: [...new Set([...details.separateFrom || [], photo.id])],
      thumbnailUrl: await createThumbnail(pages.restoredUrl || pages.originalUrl), thumbnailSource: copy.restoredUrl ? 'restored' : 'original',
    };
    await adapter.savePhoto(made, true);
    separate = { ...made, ...pages };
    remember(separate, true);
    if (!await madeOfIt(newId)) throw new Error('The scan is not complete in its own photo, so it also stays in the other one.');
  }
  const rest = await removeScan(open, shown, scanId), ownId = separate.id;
  if (!takes) return { photo: rest, separate };
  const details = await tidyDetails(() => changeDetails(adapter, [photo.id, ownId], stored => {
    const from = stored.get(photo.id), own = stored.get(ownId);
    return from && own ? moveDetails(own, from, scanId) : [];
  }));
  const result = { photo: withStored(rest, details), separate: withStored(separate, details) };
  if (details) { remember(result.photo); remember(result.separate); }
  return result;
});
