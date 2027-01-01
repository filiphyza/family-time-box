
import { ArchiveDocument, DocumentPage, Photo, QuarterTurns, ScanMatch, AppSettings, FirebaseConfig, FamilyTreeArchive, FamilyTreeData, FamilyTreePerson, FamilyTreeSuggestions, FaceRecognitionIndex, PhotoSimilarityIndex, DuplicateIndex } from '../types';
import { detailsOfGoneScan, shownScanId } from '../utils/fileSource';
import { loadOnDemand } from '../utils/lazyLoad';
import { applyTreeSuggestions, validateTreeSuggestions } from '../utils/treeSuggestions';
import { validateFamilyTree, FamilyTreeError } from '../utils/familyTree';
import { applyTreeEdit, canRepeatTreeEdit, type TreeEdit } from '../utils/treeChanges';
import { createThumbnail, displaySource, hasThumbnail, thumbnailSource } from '../utils/thumbnails';
import { parseSharedAiSettings, setSharedAiSettings, type SharedAiSettings } from './aiKeys';
import { documentRelinker, relinker, takeBackDocumentNames, takeBackPhotoNames, withPeople, type PhotoPeople, type Renamed } from '../utils/personDirectory';
import { BrowserPhotoStorage } from './browserPhotoStorage';
import type { ShowStored } from './movePage';
import { BrowserDocumentBackend, CloudDocumentBackend, DocumentStore, EditRefusedError, FolderDocumentBackend, NotSentError, sendEdit, type DocumentBackend, type ResultChange } from './documentStorage';
import { ArchiveFile, hasImage, loadArchiveHandle, PHOTO_ORIGINAL, saveArchiveHandle, writeFile, type ArchiveDirectoryHandle } from './archiveFolder';
import { parseTree, treeRecords, type TreeChange, type TreePart, type TreeWritten } from './treeStorage';
import { firebaseAppFor, hostedFirebaseConfig, isHosted, needsNewPage, currentFirebaseUser, isPermissionDenied, signedInUser } from './firebaseApp';
import {
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED,
  collection, query, where, getDocs, getDocsFromServer, getDoc, doc, setDoc, updateDoc, deleteDoc,
  arrayRemove, arrayUnion, documentId, FieldPath, getDocFromServer, writeBatch, deleteField, runTransaction, serverTimestamp, type Firestore, type Transaction, type WriteBatch,
} from 'firebase/firestore';
import type { FirebaseApp } from 'firebase/app';
import type { SearchDataProgress } from './searchData';
import { deleteSigned, LOCAL_OWNER, readMembers, readOwnMember, reportRefused, signature, unsigned } from './members';
import { decideFamilySuggestion, readFamilySuggestion, readFamilySuggestions, sendFamilySuggestion, withdrawFamilySuggestion, type FamilySuggestionStore } from './familySuggestionStorage';
import { permissionsOf, type Member } from '../utils/roles';
import { PHOTO_FILES, PHOTO_NOTES, withFiles, withNotes } from '../utils/privateNotes';
import { adoptPhoto, applyPhotoChanges, PhotoChangedElsewhere, photoChanges, rebasePhoto, sameValue, type PhotoChange } from '../utils/photoChanges';
import { PHOTO_INDEX_COLLECTION, applyStoredChanges, indexesOf, keepCompared, putScanIndex, withIndexes, withoutIndexes, type PhotoIndexes, type ScanIndex } from '../utils/photoIndexes';
import { getStorage, ref, uploadBytes, uploadString, getDownloadURL, getMetadata, deleteObject, listAll } from 'firebase/storage';
import type { JoinChoices } from '../utils/joinPhotos';
import type { NewScan, ScanTurn, ShowOptions } from './scanStorage';


/** Until a language is chosen: Slovak where the browser is in Slovak or Czech, otherwise English. */
const browserLanguage = (): AppSettings['language'] => /^(sk|cs)(-|$)/i.test(navigator.language || '') ? 'sk' : 'en';

const SETTINGS_KEY = 'ancestry-lens-settings';
const UNREADABLE_SETTINGS_KEY = 'ancestry-lens-settings-unreadable'; // what was saved there before the user chose again
const DB_FILENAME = 'ancestry_db.json';
const FAMILY_TREE_FILENAME = 'ancestry_family_tree.json';
const TREE_SUGGESTIONS_FILENAME = 'ancestry_tree_suggestions.json';

// --- Interfaces ---

/** Called with every answer of the archive. True: the next one may take long, as there is much to read. */
export type SaveProgress = (long: boolean) => void;


export interface StorageAdapter {
  loadFamilyTree(): Promise<FamilyTreeData>;
  // Pending family-tree suggestions are stored apart from the tree, so saving the tree never drops them.
  loadTreeSuggestions(): Promise<FamilyTreeSuggestions>;
  /**
   * Reads the parts and writes what `change` makes of them, in one step. In the cloud, the photos and documents with
   * names that change along with the tree are part of that step, and nothing is ever written later: see sendEdit.
   */
  changeTree(parts: TreePart[], change: TreeChange, progress: SaveProgress): Promise<TreeWritten>;
  // API keys and AI choices for every device that opens the archive (cloud only).
  loadSharedAiSettings?(): Promise<SharedAiSettings>;
  saveSharedAiSettings?(value: SharedAiSettings): Promise<void>;
  /** Who is signed in and what they may do (cloud only), null for someone who was not invited. */
  loadMember?(): Promise<Member | null>;
  listMembers?(): Promise<Member[]>;
  familySuggestions?: FamilySuggestionStore;
  loadPhotos(): Promise<Photo[]>;
  /**
   * Search data kept apart from the photo records (cloud only): photo id to its indexes, for every
   * photo that has an index record. Adapters that keep the data inside the records leave this out.
   */
  loadPhotoIndexes?(): Promise<Map<string, PhotoIndexes>>;
  /**
   * The stored record of one photo as it is now, or null when it is gone. `known` is the version
   * already on screen; an adapter may keep its images when they cannot have changed.
   */
  loadPhoto(known: Photo): Promise<Photo | null>;
  /**
   * `resetIndexes`: the original image is new, so search data computed for an earlier one is dropped.
   * `base`: the version `photo` was made from. Only the differences are then written, over whatever
   * is stored by now, and a photo that was deleted meanwhile is not brought back.
   */
  /** Writes what is different from `base`, or all of a new photo. False: all but the file details, see `detailsUnavailable`. `newScanDetails`: only those of a scan that was just added differ. */
  savePhoto(photo: Photo, resetIndexes?: boolean, base?: Photo, newScanDetails?: boolean): Promise<boolean | void>;
  saveThumbnail(photo: Photo): Promise<void>;
  saveFaceRecognition(id: string, index: FaceRecognitionIndex | null): Promise<void>;
  savePhotoSimilarity(id: string, index: PhotoSimilarityIndex | null, originalRevision?: string): Promise<ScanIndex>;
  /** Returns what is stored now: a finished comparison of the same original stays when only its copy is given. */
  saveDuplicateCheck(id: string, index: DuplicateIndex | null, originalRevision?: string, dropped?: string[]): Promise<ScanIndex>;
  /**
   * Changes the photo as it is stored now, not as this page knows it. New images get names of their own, so
   * nothing is replaced before the record is. Fails, without writing later, when the archive cannot be reached.
   * `resetIndexes`: another scan is shown from now on, so search data is emptied in the same step.
   */
  saveResult(id: string, images: Partial<Photo>, decide: PhotoResultDecision, resetIndexes?: boolean): Promise<PhotoChange[]>;
  /** Copies the pictures into the photo's own files and returns their stored addresses. Changes no record. */
  storeScan(photoId: string, pictures: ScanPictures): Promise<ScanPictures>;
  /** Of the file at a stored address, when the archive keeps checksums: two files with the same one are identical. Undefined when it cannot tell. Fails when the file is lost. */
  checksum?(stored: string): Promise<string | undefined>;
  /** An address the page can show, for a stored one. */
  scanAddress(stored: string): Promise<string>;
  /** Reads the photos with their file details as they are stored now, and writes the details that `change` gives them, in one step. Photos that are gone are left out. */
  changeFileDetails(ids: string[], change: (photos: Photo[]) => Photo[]): Promise<void>;
  /** Asks the server. False: the rules refuse them, so nobody can have stored any. Fails when it cannot be reached. */
  readsFileDetails?(id: string): Promise<boolean>;
  /** The internal notes and the file details are records of their own, so `saveResult` cannot change them. */
  readonly notesApart?: boolean;
  /** The file details could not be read when the photos were loaded: there are none, and none are saved over them. */
  readonly detailsUnavailable?: boolean;
  /** Left out where changeTree takes care of the photos. */
  /** Changes who is on these photos as they are stored now; those that were deleted are left out. */
  savePhotoPeople?(ids: string[], change: (photo: PhotoPeople) => PhotoPeople): Promise<void>;
  /** With a condition, both photos are checked in the same step, as they are stored then. */
  deletePhoto(id: string, condition?: DeleteCondition): Promise<void>;
  init?(): Promise<boolean>; // For explicit initialization (like folder picking)
}

/** Why no archive is open: the saved settings do not say which one, the cloud configuration cannot be used, or it needs a reload of the page. */
export type ArchiveProblem = 'settings' | 'cloud' | 'reload';

/** The archive that is open now is not the one the work belongs to. Nothing was written. */
export class ArchiveNotOpenError extends Error {}

/** A photo is stored differently than the page shows it, or it is gone. */
export { PhotoChangedElsewhere };
/** There was no connection: everything but the file details is saved, or waits on this device. `photo`: without them. */
export class DetailsNotSaved extends Error { photo?: Photo }

/** There is certainly no picture at this address: the file is not there, is empty, or holds no picture. Trying again does not help. */
export class PictureLost extends Error {}
/** A picture could not be read just now: no connection, a busy server, a locked file, no permission. That says nothing about the picture. */
export class PictureUnavailable extends Error {}

/** The scan that is shown now is lost, see PictureLost. Another one can take its place only if the owner says so. */
export class ScanUnreadable extends Error {}

/** `check` gets the photo that is about to be deleted and another one, undefined when they are gone, and throws to delete nothing. Without `readsFiles`, file details that are a record of their own stay. */
export interface DeleteCondition { otherId: string; readsFiles: boolean; check: (photo: Photo | undefined, other: Photo | undefined) => void }

/** A scan with its enhanced version. */
export type ScanPictures = { originalUrl: string; restoredUrl?: string };

/** Gets the photo as it is stored now, or undefined, and the new images as stored. Returns what it should become, or throws to change nothing. */
export type PhotoResultDecision = (stored: Photo | undefined, images: Partial<Photo>) => Photo;

// Images are stored under an address other than the one the page shows: page address to stored address.
const storedAddresses = new Map<string, string>();
export const storedAddress = (url: string | undefined): string => url ? storedAddresses.get(url) ?? url : '';

const loadPictureTools = loadOnDemand(() => Promise.all([import('./imagePrep'), import('./captionPrompt')]));
/** The picture at an address, turned clockwise, as a data URL. */
export const rotatePicture = async (url: string, turns: QuarterTurns): Promise<string> => {
  const [{ rotateImage }, { getImageDetails }] = await loadPictureTools();
  const { mimeType, data } = await rotateImage(await getImageDetails(url), turns);
  return `data:${mimeType};base64,${data}`;
};

/** Joining and changing scans is rare and only for the owner, so its code is loaded when it is first needed. */
/** Where the functions run (functions/.env, ANALYSIS_REGION). */
export const FUNCTIONS_REGION = import.meta.env.VITE_FUNCTIONS_REGION || 'us-central1';
const loadFunctions = loadOnDemand(() => import('firebase/functions'));
const loadScanStorage = loadOnDemand(() => import('./scanStorage'));
const loadPageTools = loadOnDemand(() => import('./movePage'));

// --- Helper for Base64 <-> Blob ---

const base64ToBlob = async (base64: string): Promise<Blob> => {
  const response = await fetch(base64);
  return response.blob();
};

/** The picture at an address the page can show. Fails rather than returning something that is no complete picture. */
export const readPicture = async (url: string): Promise<Blob> => {
  let response: Response, blob: Blob;
  try { response = await fetch(url); blob = await response.blob(); }
  catch (cause) {
    // The picture itself is in a data URL, so nothing else can be the reason.
    if (url.startsWith('data:')) throw new PictureLost('A picture is damaged.', { cause });
    throw new PictureUnavailable('A picture could not be read.', { cause });
  }
  if (response.status === 404) throw new PictureLost('A picture is not there.');
  if (!response.ok) throw new PictureUnavailable(`A picture could not be read (${response.status}).`);
  if (!blob.size) throw new PictureLost('A picture is empty.');
  return blob;
};
const loadPictureSize = loadOnDemand(() => import('../utils/pictureSize'));
/** More than all the texts and colour tables that usually stand before the size. */
const MOST_OF_START = 1 << 18;
/** Width and height of the picture, for which only the start of it is loaded. Null when that does not tell. */
export const readPictureSize = async (url: string, signal?: AbortSignal): Promise<{ width: number; height: number } | null> => {
  const reading = await loadPictureSize().catch(() => null); // without it the picture has to be opened
  let response: Response;
  try { response = await fetch(url, { signal }); }
  catch (cause) {
    if (url.startsWith('data:')) throw new PictureLost('A picture is damaged.', { cause });
    throw new PictureUnavailable('A picture could not be read.', { cause });
  }
  const reader = response.body?.getReader();
  try {
    if (response.status === 404) throw new PictureLost('A picture is not there.');
    if (!response.ok) throw new PictureUnavailable(`A picture could not be read (${response.status}).`);
    for (let start = new Uint8Array(); reading && reader && start.length < MOST_OF_START;) {
      const { value, done } = await reader.read().catch(cause => { throw new PictureUnavailable('A picture could not be read.', { cause }); });
      if (done) break;
      const longer = new Uint8Array(start.length + value.length);
      longer.set(start); longer.set(value, start.length);
      start = longer;
      const size = reading.pictureSize(start);
      if (size) return size;
    }
    return null;
  } finally { void reader?.cancel().catch(() => {}); } // the rest is not needed
};
const extensionOf = (blob: Blob): string => ({ 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[blob.type] || 'png';

const blobToBase64 = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

// --- File System Adapter (Native Local) ---

class FileSystemAdapter implements StorageAdapter {
  private files: { photos: ArchiveFile; tree: ArchiveFile; suggestions: ArchiveFile } | null = null;
  private treeShownMissing = false;

  private file(name: 'photos' | 'tree' | 'suggestions'): ArchiveFile {
    if (!this.files) throw new Error('FileSystem not initialized');
    return this.files[name];
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    const value = await this.file('tree').read();
    this.treeShownMissing = value === undefined;
    return parseTree({ tree: value }).tree;
  }

  async loadTreeSuggestions(): Promise<FamilyTreeSuggestions> {
    return { suggestions: parseTree({ suggestions: await this.file('suggestions').read() }).suggestions };
  }

  async changeTree(parts: TreePart[], change: TreeChange): Promise<TreeWritten> {
    const records: Partial<Record<TreePart, unknown>> = {};
    for (const part of parts) records[part] = await this.file(part).read();
    // Nothing else in the folder tells a missing tree from a new one, so it may be back by now.
    if (records.tree !== undefined && this.treeShownMissing) throw new FamilyTreeError('notLoaded');
    const before = parseTree(records);
    const next = change(before);
    const written: TreePart[] = [];
    try {
      for (const [part, record] of treeRecords(next)) { await this.file(part).write(record); written.push(part); }
    } catch (error) {
      // A suggestion that stays must not be in the tree already.
      if (written.includes('tree')) await this.file('tree').write(before.tree).catch(rollbackError => console.error('Could not take back a change of the family tree.', rollbackError));
      throw error;
    }
    if (next.tree) this.treeShownMissing = false;
    return { before, after: { ...before, ...next } };
  }

  documentBackend(): DocumentBackend {
    return new FolderDocumentBackend(() => {
      if (!this.dirHandle || !this.imagesHandle) throw new Error('FileSystem not initialized');
      return { root: this.dirHandle, images: this.imagesHandle };
    });
  }
  private dirHandle: ArchiveDirectoryHandle | null = null;
  private imagesHandle: FileSystemDirectoryHandle | null = null;
  private savedHandle: ArchiveDirectoryHandle | undefined;
  private restorePromise?: Promise<boolean>;

  get folder(): ArchiveDirectoryHandle | null { return this.dirHandle; }

  public isConnected(): boolean {
    return !!this.dirHandle && !!this.imagesHandle;
  }

  private async attach(handle: ArchiveDirectoryHandle): Promise<void> {
    const images = await handle.getDirectoryHandle('images', { create: true });
    // Set connected state only after verifying access to the archive itself.
    this.imagesHandle = images;
    this.dirHandle = handle;
    this.savedHandle = handle;
    this.treeShownMissing = false;
    const root = () => handle;
    const photos = new ArchiveFile(DB_FILENAME, root, () => hasImage(images, PHOTO_ORIGINAL));
    this.files = {
      // Someone's own pictures in a new folder do not count.
      photos,
      // Ids of people on photos come from a tree. A missing one may have been left out on purpose, an emptied one was not.
      tree: new ArchiveFile(FAMILY_TREE_FILENAME, root, async empty => empty && (await photos.list<Photo>()).some(photo => photo?.personIds?.length)),
      suggestions: new ArchiveFile(TREE_SUGGESTIONS_FILENAME, root),
    };
  }

  async pick(): Promise<ArchiveDirectoryHandle | null> {
    try {
      // Explicit folder selection in Settings can replace the remembered archive.
      // @ts-ignore - picker is not yet declared in all DOM typings
      return await window.showDirectoryPicker({ id: 'ancestry-lens-root', mode: 'readwrite' });
    } catch (error) {
      console.error('File System Access denied or failed', error);
      return null;
    }
  }

  /** Opens a picked folder and remembers it for next time. */
  async open(handle: ArchiveDirectoryHandle): Promise<boolean> {
    try { await this.attach(handle); }
    catch (error) { console.error('File System Access denied or failed', error); return false; }
    try { await saveArchiveHandle(handle); }
    catch (error) { console.warn('Could not remember the archive folder for next time.', error); }
    return true;
  }

  async restore(): Promise<boolean> {
    if (this.isConnected()) return true;
    if (!this.restorePromise) {
      this.restorePromise = this.restoreSaved().finally(() => { this.restorePromise = undefined; });
    }
    return this.restorePromise;
  }

  private async restoreSaved(): Promise<boolean> {
    try {
      this.savedHandle ??= await loadArchiveHandle();
      if (!this.savedHandle) return false;
      // Startup must never prompt: permission requests require a user gesture.
      if (await this.savedHandle.queryPermission({ mode: 'readwrite' }) !== 'granted') return false;
      await this.attach(this.savedHandle);
      return true;
    } catch (error) {
      console.warn('The saved archive folder needs reconnecting.', error);
      return false;
    }
  }

  async reconnect(): Promise<boolean> {
    if (this.isConnected()) return true;
    // restore() preloads this handle before the reconnect button is displayed.
    if (!this.savedHandle) {
      const handle = await this.pick();
      return !!handle && this.open(handle);
    }
    try {
      let permission = await this.savedHandle.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') permission = await this.savedHandle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') return false;
      await this.attach(this.savedHandle);
      return true;
    } catch (error) {
      console.warn('Could not reconnect the saved archive folder. Select it again in Settings.', error);
      return false;
    }
  }

  async loadPhotos(): Promise<Photo[]> {
    const photos = await this.file('photos').list<Photo>();

    // Hydrate blobs
    // The DB stores 'images/id_original.png'. We need to convert that to a Blob URL for the session.
    const hydratedPhotos = await Promise.all(photos.map(photo => this.withSessionImages(photo)));

    return hydratedPhotos.sort((a, b) => (b.uploadDate || 0) - (a.uploadDate || 0));
  }

  private async withSessionImages(p: Photo): Promise<Photo> {
        const copy = { ...p };
        try {
            if (p.originalUrl && !p.originalUrl.startsWith('data:') && !p.originalUrl.startsWith('blob:')) {
                const filename = p.originalUrl.split('/').pop();
                if (filename) {
                    const imgHandle = await this.imagesHandle.getFileHandle(filename);
                    const imgFile = await imgHandle.getFile();
                    copy.originalUrl = URL.createObjectURL(imgFile);
                    storedAddresses.set(copy.originalUrl, p.originalUrl);
                }
            }
            if (p.restoredUrl && !p.restoredUrl.startsWith('data:') && !p.restoredUrl.startsWith('blob:')) {
                const filename = p.restoredUrl.split('/').pop();
                if (filename) {
                     const imgHandle = await this.imagesHandle.getFileHandle(filename);
                     const imgFile = await imgHandle.getFile();
                     copy.restoredUrl = URL.createObjectURL(imgFile);
                     storedAddresses.set(copy.restoredUrl, p.restoredUrl);
                }
            }
        } catch (e) {
            console.warn(`Failed to load image file for ${p.id}`, e);
        }
        if (p.thumbnailUrl && !p.thumbnailUrl.startsWith('data:') && !p.thumbnailUrl.startsWith('blob:')) {
            try {
                const handle = await this.imagesHandle.getFileHandle(p.thumbnailUrl.split('/').pop()!);
                copy.thumbnailUrl = URL.createObjectURL(await handle.getFile());
            } catch {
                delete copy.thumbnailUrl;
                delete copy.thumbnailSource;
            }
        }
        return copy;
  }

  async loadPhoto(known: Photo): Promise<Photo | null> {
    const photos = await this.file('photos').list<Photo>();
    const record = photos.find(item => item.id === known.id);
    if (!record) return null;
    // Another tab may have changed which pictures the photo shows.
    if ((record.originalRevision || 'legacy-v1') !== (known.originalRevision || 'legacy-v1') || (record.restoredUrl || '') !== storedAddress(known.restoredUrl)) return this.withSessionImages(record);
    // Images are session URLs here; keep them, with everything that describes them.
    const result: Record<string, any> = { ...record };
    for (const field of ['originalUrl', 'originalRevision', 'restoredUrl', 'restoredFrame', 'thumbnailUrl', 'thumbnailSource', 'faceRecognition', 'similarityIndex', 'duplicateCheck'] as const) {
      if (known[field] === undefined) delete result[field]; else result[field] = known[field];
    }
    return result as Photo;
  }

  async savePhoto(photo: Photo, _resetIndexes = false, base?: Photo): Promise<void> {
      // 1. Load current DB state (raw paths)
      const file = this.file('photos');
      const currentPhotos = await file.list<Photo>(!base);

      if (base) {
        const stored = currentPhotos.find(item => item.id === photo.id);
        if (!stored) throw new Error('The photo is no longer in this archive.');
        if (detailsOfGoneScan(stored, photoChanges(base, photo))) throw new PhotoChangedElsewhere();
      }

      // 2. Save Images as Files
      const photoToSave = { ...photo };

      // Helper to write file
      const saveImageFile = async (dataUrlOrBlob: string, suffix: string): Promise<string> => {
        if (dataUrlOrBlob.startsWith('data:')) {
            const blob = await base64ToBlob(dataUrlOrBlob);
            const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : blob.type === 'image/gif' ? 'gif' : 'png';
            const filename = `${photo.id}_${suffix}.${extension}`;
            const fileHandle = await this.imagesHandle.getFileHandle(filename, { create: true });
            await writeFile(fileHandle, blob);
            return `images/${filename}`;
        }
        // If it's a blob url, we probably already saved it or just loaded it. 
        // If it's "images/...", it's already a path.
        // For simple update logic (editing metadata), we want to keep the existing path if it was already a path.
        
        // Find existing record to see if we have a path
        const existing = currentPhotos.find(p => p.id === photo.id);
        if (existing && suffix === 'original' && existing.originalUrl.startsWith('images/')) return existing.originalUrl;
        if (existing && suffix === 'restored' && existing.restoredUrl?.startsWith('images/')) return existing.restoredUrl;
        if (existing && suffix === 'thumbnail' && existing.thumbnailUrl?.startsWith('images/')) return existing.thumbnailUrl;
        
        // Fallback: If it is a new blob url but we don't have the data, this logic is tricky without re-fetching blob.
        // But in this app, if we have a blob URL, we can fetch it.
        if (dataUrlOrBlob.startsWith('blob:')) {
             const blob = await (await fetch(dataUrlOrBlob)).blob();
             const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : blob.type === 'image/gif' ? 'gif' : 'png';
            const filename = `${photo.id}_${suffix}.${extension}`;
             const fileHandle = await this.imagesHandle.getFileHandle(filename, { create: true });
             await writeFile(fileHandle, blob);
             return `images/${filename}`;
        }

        return dataUrlOrBlob;
      };

      if (base) {
        const stored = currentPhotos.findIndex(p => p.id === photo.id);
        const changes = photoChanges(base, photo);
        for (const change of changes) {
          const field = change.path[0];
          const suffix = field === 'originalUrl' ? 'original' : field === 'restoredUrl' ? 'restored' : field === 'thumbnailUrl' ? 'thumbnail' : '';
          if (suffix && 'value' in change && typeof change.value === 'string') change.value = await saveImageFile(change.value, suffix);
        }
        if (!changes.length) return;
        currentPhotos[stored] = applyPhotoChanges(currentPhotos[stored], changes);
      } else {
        if (photo.originalUrl) {
          photoToSave.originalUrl = await saveImageFile(photo.originalUrl, 'original');
          storedAddresses.set(photo.originalUrl, photoToSave.originalUrl);
        }
        if (photo.restoredUrl) {
          photoToSave.restoredUrl = await saveImageFile(photo.restoredUrl, 'restored');
          storedAddresses.set(photo.restoredUrl, photoToSave.restoredUrl);
        }
        if (photo.thumbnailUrl) photoToSave.thumbnailUrl = await saveImageFile(photo.thumbnailUrl, 'thumbnail');

        // 3. Update DB Array
        const index = currentPhotos.findIndex(p => p.id === photo.id);
        if (index >= 0) currentPhotos[index] = photoToSave;
        else currentPhotos.unshift(photoToSave);
      }

      // 4. Write DB
      await file.write(currentPhotos);
  }

  async storeScan(photoId: string, { originalUrl, restoredUrl }: ScanPictures): Promise<ScanPictures> {
    const copy = async (address: string, name: string) => {
      const url = await this.scanAddress(address);
      const blob = await readPicture(url).finally(() => { if (url !== address) URL.revokeObjectURL(url); });
      const filename = `${photoId}_${name}_${crypto.randomUUID()}.${extensionOf(blob)}`;
      await writeFile(await this.imagesHandle!.getFileHandle(filename, { create: true }), blob);
      return `images/${filename}`;
    };
    return { originalUrl: await copy(originalUrl, 'original'), ...(restoredUrl ? { restoredUrl: await copy(restoredUrl, 'restored') } : {}) };
  }

  async scanAddress(stored: string): Promise<string> {
    if (!stored.startsWith('images/')) return stored; // the page has it already
    if (!this.imagesHandle) throw new Error('FileSystem not initialized');
    let file: File;
    try { file = await (await this.imagesHandle.getFileHandle(stored.split('/').pop()!)).getFile(); }
    catch (cause) {
      if ((cause as DOMException).name === 'NotFoundError') throw new PictureLost('A picture is not there.', { cause });
      throw new PictureUnavailable('A picture could not be read.', { cause });
    }
    const url = URL.createObjectURL(file);
    storedAddresses.set(url, stored);
    return url;
  }

  async saveResult(id: string, images: Partial<Photo>, decide: PhotoResultDecision, resetIndexes = false): Promise<PhotoChange[]> {
    const file = this.file('photos');
    const stored = { ...images };
    for (const [field, name] of [['restoredUrl', 'restored'], ['thumbnailUrl', 'thumbnail']] as const) if (images[field]) {
      const blob = await base64ToBlob(images[field]!);
      const filename = `${id}_${name}_${crypto.randomUUID()}.${extensionOf(blob)}`;
      await writeFile(await this.imagesHandle!.getFileHandle(filename, { create: true }), blob);
      stored[field] = `images/${filename}`;
    }
    const photos = await file.list<Photo>();
    const position = photos.findIndex(photo => photo.id === id);
    const next = decide(photos[position], stored);
    const changes = photoChanges(photos[position], resetIndexes ? withoutIndexes(next) as Photo : next);
    if (changes.length) {
      photos[position] = applyPhotoChanges(photos[position], changes);
      await file.write(photos);
    }
    if (images.restoredUrl) storedAddresses.set(images.restoredUrl, stored.restoredUrl!);
    return changes;
  }

  async changeFileDetails(ids: string[], change: (photos: Photo[]) => Photo[]): Promise<void> {
    const file = this.file('photos'), photos = await file.list<Photo>(), next = change(photos.filter(({ id }) => ids.includes(id)));
    if (next.some(photo => !photos.includes(photo))) await file.write(photos.map(photo => next.find(({ id }) => id === photo.id) ?? photo));
  }

  async savePhotoPeople(ids: string[], change: (photo: PhotoPeople) => PhotoPeople): Promise<void> {
    if (!ids.length) return;
    const file = this.file('photos'), wanted = new Set(ids);
    const photos = await file.list<Photo>();
    const next = photos.map(photo => wanted.has(photo.id) ? withPeople(photo, change) : photo);
    if (next.some((photo, position) => photo !== photos[position])) await file.write(next);
  }

  async saveFaceRecognition(id: string, index: FaceRecognitionIndex | null): Promise<void> {
    const file = this.file('photos');
    const photos = await file.list<Photo>();
    const photo = photos.find(item => item.id === id);
    if (!photo) throw new Error('The photo is no longer in this archive.');
    if (index === null) delete photo.faceRecognition;
    else photo.faceRecognition = index;
    await file.write(photos);
  }

  savePhotoSimilarity(id: string, index: PhotoSimilarityIndex | null, originalRevision?: string) { return this.saveScanIndex(id, { similarityIndex: index }, originalRevision); }
  saveDuplicateCheck(id: string, index: DuplicateIndex | null, originalRevision?: string, dropped?: string[]) { return this.saveScanIndex(id, { duplicateCheck: index }, originalRevision, dropped); }

  private async saveScanIndex(id: string, index: ScanIndex, originalRevision?: string, dropped?: string[]): Promise<ScanIndex> {
    const file = this.file('photos');
    const photos = await file.list<Photo>();
    const photo = photos.find(item => item.id === id);
    if (!photo) throw new Error('The photo is no longer in this archive.');
    if (originalRevision !== undefined && (photo.originalRevision || 'legacy-v1') !== originalRevision) {
      throw new Error('The original photo changed while indexing it.');
    }
    const kept = keepCompared(photo.duplicateCheck, index, dropped);
    putScanIndex(photo, kept);
    await file.write(photos);
    return kept;
  }

  async saveThumbnail(photo: Photo): Promise<void> {
    if (!this.imagesHandle || !photo.thumbnailUrl) throw new Error('FileSystem not initialized');
    const file = this.file('photos');
    const photos = await file.list<Photo>();
    const existing = photos.find(item => item.id === photo.id);
    if (!existing) return;
    const blob = await base64ToBlob(photo.thumbnailUrl);
    const extension = blob.type === 'image/webp' ? 'webp' : 'png';
    const filename = `${photo.id}_thumbnail.${extension}`;
    const fileHandle = await this.imagesHandle.getFileHandle(filename, { create: true });
    await writeFile(fileHandle, blob);
    existing.thumbnailUrl = `images/${filename}`;
    existing.thumbnailSource = photo.thumbnailSource;
    await file.write(photos);
  }

  async deletePhoto(id: string, condition?: DeleteCondition): Promise<void> {
    // Remove from DB file
    // (Optional: Remove image files. Skipping for safety in this demo)
    const file = this.file('photos');
    const photos = await file.list<Photo>();
    condition?.check(photos.find(photo => photo.id === id), photos.find(photo => photo.id === condition.otherId));
    if (photos.some(photo => photo.id === id)) await file.write(photos.filter(photo => photo.id !== id));
  }
}

// --- Cloud (Firebase) Adapter ---

// One Firestore instance per app, with a persistent on-device cache, which also keeps changes that are
// not sent yet. Browsers without IndexedDB (or a private window) fall back to an in-memory cache.
const firestores = new WeakMap<FirebaseApp, Firestore>();
const firestoreFor = (app: FirebaseApp): Firestore => {
  let db = firestores.get(app);
  if (!db) {
    try {
      db = initializeFirestore(app, {
        // Unlimited: it is never busy with making room. The search data is not in here (see searchData.ts).
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_UNLIMITED }),
      });
    } catch (error) {
      // Already initialized elsewhere (e.g. after a hot reload): use that instance.
      console.warn('Firestore cache settings not applied', error);
      db = getFirestore(app);
    }
    firestores.set(app, db);
  }
  return db;
};

const WITHOUT_DETAILS = 'A photo was saved without its file details, as those in the archive could not be read.';
const inDetails = ({ path }: PhotoChange) => path[0] === 'fileDetails';
const isOffline = (error: unknown) => ['unavailable', 'deadline-exceeded'].includes((error as { code?: string }).code!);

class CloudStorageAdapter implements StorageAdapter {
  private reader?: string; // who the tree was loaded for; another tab can sign someone else in
  private treeRecord(part: TreePart) { return doc(this.db, 'archive', part === 'tree' ? 'familyTree' : 'treeSuggestions'); }
  private async loadTreePart(part: TreePart): Promise<FamilyTreeArchive> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    this.reader = signedInUser();
    return parseTree({ [part]: (await getDoc(this.treeRecord(part))).data() });
  }
  async loadFamilyTree(): Promise<FamilyTreeData> { return (await this.loadTreePart('tree')).tree; }
  async loadTreeSuggestions(): Promise<FamilyTreeSuggestions> { return { suggestions: (await this.loadTreePart('suggestions')).suggestions }; }

  /** Nothing is sent for anyone but the person the tree was loaded for. */
  private checkReader() { if (signedInUser() !== this.reader) throw new NotSentError(); }

  /** Everything that can carry a name from the tree, from the server: what this device has may be old. */
  private async loadTagged(progress: SaveProgress): Promise<{ photos: Photo[]; documents: ArchiveDocument[] }> {
    progress(true);
    try {
      const read = async <T>(name: string) => (await getDocsFromServer(collection(this.db, name))).docs.map(snapshot => snapshot.data() as T);
      const [photos, documents] = await Promise.all([read<Photo>('photos'), read<ArchiveDocument>('documents').catch(error => {
        // Without them, the names in the documents would silently stay the old ones.
        if (!isPermissionDenied(error)) throw error;
        throw new FamilyTreeError('documentsUnread');
      })]);
      return { photos, documents };
    } finally { progress(false); }
  }

  async changeTree(parts: TreePart[], change: TreeChange, progress: SaveProgress): Promise<TreeWritten> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    this.checkReader();
    // `people`: in the tree that was stored just before the lists were read.
    let tagged: { people: FamilyTreePerson[]; photos: Photo[]; documents: ArchiveDocument[] } | undefined;
    let storedPeople: FamilyTreePerson[] = [];
    const needsTagged = new Error('The change affects names on photos and in documents.');
    let changedTags: { photos: string[]; documents: string[] };
    const attempt = (report: (stored: FamilyTreeArchive, writes: boolean) => void) => runTransaction(this.db, async transaction => {
      const records = await Promise.all(parts.map(async part => [part, (await transaction.get(this.treeRecord(part))).data()]));
      progress(false);
      this.checkReader();
      const before = parseTree(Object.fromEntries(records));
      report(before, false);
      const next = change(before);
      const after = { ...before, ...next };
      const updates: [name: 'photos' | 'documents', id: string, fields: Record<string, unknown>][] = [];
      const relink = relinker(before.tree.people, after.tree.people);
      if (relink.needed) {
        // Names that changed elsewhere since changed on the photos too: the names of this tree are not in those lists.
        if (!tagged || relinker(tagged.people, before.tree.people).needed) { storedPeople = before.tree.people; throw needsTagged; }
        const relinkDocument = documentRelinker(before.tree.people, after.tree.people);
        // Each record as it is now; one that was deleted meanwhile is left out.
        const read = async <T>(name: 'photos' | 'documents', id: string, fields: (record: T) => Record<string, unknown> | null) => {
          const record = (await transaction.get(doc(this.db, name, id))).data() as T | undefined;
          progress(false);
          const changed = record && fields(record);
          if (changed) updates.push([name, id, changed]);
        };
        const photoFields = (photo: Photo) => {
          const relinked = relink(photo);
          const { people, faceTags, personIds, unconfirmed } = relinked;
          return relinked === photo ? null : { people, faceTags, personIds: personIds ?? deleteField(), unconfirmed: unconfirmed ?? deleteField() };
        };
        const documentFields = (document: ArchiveDocument) => {
          const { senders, recipients } = relinkDocument(document);
          return sameValue([senders, recipients], [document.senders || [], document.recipients || []]) ? null : { senders, recipients };
        };
        await Promise.all([
          ...tagged.photos.filter(photoFields).map(({ id }) => read('photos', id, photoFields)),
          ...tagged.documents.filter(documentFields).map(({ id }) => read('documents', id, documentFields)),
        ]);
        this.checkReader();
      }
      report(before, Object.keys(next).length > 0);
      for (const [name, id, fields] of updates) transaction.update(doc(this.db, name, id), { ...fields, ...signature() });
      for (const [part, record] of treeRecords(next)) transaction.set(this.treeRecord(part), { ...record, ...signature() });
      const ids = (list: string) => updates.filter(([name]) => name === list).map(([, id]) => id);
      changedTags = { photos: ids('photos'), documents: ids('documents') };
      return { before, after };
    }, { maxAttempts: 1 });
    for (let reads = 5; ; reads--) {
      try {
        const written = await sendEdit<FamilyTreeArchive, TreeWritten>(attempt);
        this.refreshOfflineCopies(parts, changedTags!);
        return written;
      } catch (error) {
        if (!(error instanceof EditRefusedError) || error.cause !== needsTagged) throw error;
        if (!reads) throw new NotSentError(undefined, error); // others keep renaming people: nothing was written, and it is tried again later
        tagged = { people: storedPeople, ...await sendEdit(() => this.loadTagged(progress)) };
      }
    }
  }

  /** Unlike other writes, a transaction leaves the offline copy as it was. */
  private refreshOfflineCopies(parts: TreePart[], changed: { photos: string[]; documents: string[] }) {
    const reads: Promise<unknown>[] = parts.map(part => getDocFromServer(this.treeRecord(part)));
    for (const [name, ids] of Object.entries(changed)) for (let index = 0; index < ids.length; index += 30) {
      reads.push(getDocsFromServer(query(collection(this.db, name), where(documentId(), 'in', ids.slice(index, index + 30)))));
    }
    for (const read of reads) read.catch(() => {});
  }

  private refreshPhotoCopies(ids: string[]) { for (const id of ids) for (const name of ['photos', PHOTO_FILES]) getDocFromServer(doc(this.db, name, id)).catch(() => {}); }

  async loadSharedAiSettings(): Promise<SharedAiSettings> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    return parseSharedAiSettings((await getDoc(doc(this.db, 'archive', 'settings'))).data()?.ai);
  }

  async saveSharedAiSettings(value: SharedAiSettings): Promise<void> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    // Replaces the whole entry, so a removed key does not linger; other settings stay.
    const signed = signature();
    await setDoc(doc(this.db, 'archive', 'settings'), { ai: parseSharedAiSettings(value), ...signed }, { mergeFields: ['ai', ...Object.keys(signed)] });
  }

  documentBackend(): DocumentBackend { return reportRefused(new CloudDocumentBackend(this.db, this.storage, () => this.readsNotes()), ['createRecord', 'editRecord', 'changeRecord', 'putImage']); }
  async loadMember(): Promise<Member | null> { return this.opener = await readOwnMember(this.db); }
  private opener?: Member | null; // who the archive was opened for
  /** The internal notes are refused to relatives, so nobody asks for them on their behalf. */
  private async readsNotes(): Promise<boolean> {
    const member = this.opener === undefined ? await this.loadMember() : this.opener;
    return Boolean(member && permissionsOf(member.role).edit);
  }
  detailsUnavailable = false;
  private warnings = new Set<string>();
  private warnOnce(message: string, ...reason: unknown[]) {
    if (!this.warnings.has(message)) console.warn(message, ...reason);
    this.warnings.add(message);
  }
  /** The file details of all photos. Without them, for example while the rules do not know them yet, the photos are still there. */
  private async loadFileDetails(): Promise<Map<string, { scans?: unknown }>> {
    if (!await this.readsNotes()) return new Map();
    try {
      const { docs, empty, metadata } = await getDocs(collection(this.db, PHOTO_FILES));
      // Offline, nothing on this device does not mean that there are none.
      if (empty && metadata.fromCache) throw new Error('They could not be read from the server.');
      this.detailsUnavailable = false;
      return new Map(docs.map(snapshot => [snapshot.id, snapshot.data()]));
    } catch (error) {
      this.detailsUnavailable = true;
      this.warnOnce('The file details could not be read.', error);
      return new Map();
    }
  }
  /** Those of one photo as they are now, or the known ones when they cannot be read. */
  private async refreshFileDetails({ id, fileDetails }: Photo): Promise<{ scans?: unknown } | undefined> {
    if (this.detailsUnavailable || !await this.readsNotes()) return undefined;
    try { return (await getDocFromServer(doc(this.db, PHOTO_FILES, id))).data(); }
    catch (error) {
      this.warnOnce('The file details of a photo could not be read again.', error);
      return { scans: fileDetails };
    }
  }
  /** For a new photo or scan the server is asked once more, as the archive has no other copy of its details. */
  private async takesFileDetails(id: string): Promise<boolean> {
    if (!this.detailsUnavailable) return true;
    return this.readsFileDetails(id).catch(error => { this.warnOnce(WITHOUT_DETAILS, error); return false; });
  }
  async readsFileDetails(id: string): Promise<boolean> {
    try { await getDocFromServer(doc(this.db, PHOTO_FILES, id)); return true; }
    catch (cause) {
      if (!isPermissionDenied(cause)) throw new PictureUnavailable('The file details cannot be reached.', { cause });
      this.warnOnce(WITHOUT_DETAILS, cause);
      return false;
    }
  }
  /** Adds only the fields that changed to the batch, so what others wrote stays. */
  private writeFileDetails(batch: WriteBatch | Transaction, id: string, changes: PhotoChange[]) {
    const details = changes.flatMap(change => 'value' in change && change.path[0] === 'fileDetails' ? [{ path: change.path.slice(1), value: change.value }] : []);
    const scans: Record<string, any> = {}, signed = signature();
    for (const { path: [scan, field], value } of details) {
      // Firestore refuses undefined, also inside a value.
      const stored = value === undefined ? deleteField() : JSON.parse(JSON.stringify(value));
      if (field === undefined) scans[scan] = stored; else (scans[scan] ??= {})[field] = stored;
    }
    (batch as WriteBatch).set(doc(this.db, PHOTO_FILES, id), { scans, ...signed }, { mergeFields: [...details.map(({ path }) => new FieldPath('scans', ...path)), ...Object.keys(signed)] });
  }
  async changeFileDetails(ids: string[], change: (photos: Photo[]) => Photo[]): Promise<void> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    await runTransaction(this.db, async transaction => {
      const photos = (await Promise.all(ids.map(async id => {
        const [photo, files] = await Promise.all(['photos', PHOTO_FILES].map(name => transaction.get(doc(this.db, name, id))));
        return photo.exists() ? [withFiles(unsigned(photo.data()) as Photo, files.data())] : [];
      }))).flat();
      for (const next of change(photos)) {
        const changes = photoChanges(photos.find(({ id }) => id === next.id)!, next).filter(inDetails);
        if (changes.length) this.writeFileDetails(transaction, next.id, changes);
      }
    });
    this.refreshPhotoCopies(ids);
  }
  listMembers(): Promise<Member[]> { return readMembers(this.db); }
  familySuggestions: FamilySuggestionStore = {
    read: by => readFamilySuggestions(this.db, by), get: id => readFamilySuggestion(this.db, id), send: suggestion => sendFamilySuggestion(this.db, suggestion),
    withdraw: id => withdrawFamilySuggestion(this.db, id), decide: (id, status, by) => decideFamilySuggestion(this.db, id, status, by),
  };
  private db: any;
  private storage: any;
  private initialized = false;
  readonly projectId: string | undefined; // of the app in use, which a changed configuration replaces only after a reload

  constructor(config: FirebaseConfig) {
    try {
      const app = firebaseAppFor(config);
      this.db = firestoreFor(app);
      this.projectId = app.options.projectId;
      this.storage = getStorage(app);
      this.initialized = true;
      reportRefused<StorageAdapter>(this, ['changeTree', 'savePhoto', 'saveResult', 'changeFileDetails', 'deletePhoto']);
      reportRefused<Pick<this, 'sendBatch'>>(this, ['sendBatch']);
    } catch (e) {
      // Not the message: it can quote the configuration.
      console.error('Firebase init failed:', (e as { code?: string }).code || (e as Error).name);
      throw e;
    }
  }

  async loadPhotos(): Promise<Photo[]> {
    if (!this.initialized) return [];
    try {
      // Photo records are small (the search data lives in photoIndexes) and always come from the server.
      const [querySnapshot, notes, files] = await Promise.all([getDocs(collection(this.db, 'photos')), this.readsNotes().then(yes => yes ? getDocs(collection(this.db, PHOTO_NOTES)) : null), this.loadFileDetails()]);
      const notesById = new Map(notes?.docs.map(snapshot => [snapshot.id, snapshot.data()]));
      // Offline, nothing on this device does not mean that the archive is empty.
      if (querySnapshot.empty && querySnapshot.metadata.fromCache) throw new Error('The photos could not be read from the server.');
      const photos: Photo[] = [];
      querySnapshot.forEach((doc: any) => {
        photos.push(withFiles(withNotes(unsigned(doc.data()) as Photo, notesById.get(doc.id)), files.get(doc.id)));
      });
      // Sort by date desc
      return photos.sort((a, b) => (b.uploadDate || 0) - (a.uploadDate || 0));
    } catch (e) {
      console.error("Error loading from cloud:", e);
      throw e;
    }
  }

  private searchDataProgress: SearchDataProgress = { records: new Map() };
  async loadPhotoIndexes(): Promise<Map<string, PhotoIndexes>> {
    if (!this.initialized) return new Map();
    const { loadSearchData } = await import('./searchData');
    return loadSearchData(this.db.app, this.searchDataProgress);
  }

  async loadPhoto(known: Photo): Promise<Photo | null> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    // Never from the device's cache: the point is to see what others saved.
    const [snapshot, notes, files] = await Promise.all([getDocFromServer(doc(this.db, 'photos', known.id)), this.readsNotes().then(yes => yes ? getDocFromServer(doc(this.db, PHOTO_NOTES, known.id)) : null), this.refreshFileDetails(known)]);
    if (!snapshot.exists()) return null;
    const record = withFiles(withNotes(unsigned(snapshot.data()) as Photo, notes?.data()), files);
    // Search data belongs to one original; it only needs reading again when that was replaced.
    if (record.originalUrl === known.originalUrl) return withIndexes(record, indexesOf(known));
    return withIndexes(record, (await getDocFromServer(doc(this.db, PHOTO_INDEX_COLLECTION, known.id))).data());
  }

  async savePhoto(photo: Photo, resetIndexes = false, base?: Photo, newScanDetails = false): Promise<boolean | void> {
    if (!this.initialized) return;
    if (base) return this.updatePhoto(base, photo, newScanDetails);

    const { notes, fileDetails, ...photoToSave } = withoutIndexes(photo) as Photo;
    const details = photoChanges({} as Photo, { fileDetails } as Photo);

    try {
      // 1. Handle Original URL (if it's base64)
      if (photo.originalUrl.startsWith('data:')) {
        const storageRef = ref(this.storage, `photos/${photo.id}/original`);
        await uploadString(storageRef, photo.originalUrl, 'data_url');
        photoToSave.originalUrl = await getDownloadURL(storageRef);
        storedAddresses.set(photo.originalUrl, photoToSave.originalUrl);
      }

      // 2. Handle Restored URL (if it's base64)
      if (photo.restoredUrl && photo.restoredUrl.startsWith('data:')) {
        const storageRef = ref(this.storage, `photos/${photo.id}/restored`);
        await uploadString(storageRef, photo.restoredUrl, 'data_url');
        photoToSave.restoredUrl = await getDownloadURL(storageRef);
        storedAddresses.set(photo.restoredUrl, photoToSave.restoredUrl);
      }

      if (photo.thumbnailUrl?.startsWith('data:')) {
        const thumbnailRef = ref(this.storage, `photos/${photo.id}/thumbnail`);
        await uploadString(thumbnailRef, photo.thumbnailUrl, 'data_url');
        photoToSave.thumbnailUrl = await getDownloadURL(thumbnailRef);
      }

      // 3. Save Metadata to Firestore. A new original starts with an empty index record, which
      // tells every reader that search data still inside an old record is outdated.
      const complete = !details.length || await this.takesFileDetails(photo.id);
      if (!complete && photoToSave.autoSuggestions?.file) photoToSave.autoSuggestions = { ...photoToSave.autoSuggestions, file: false }; // the name in them will never come
      const batch = writeBatch(this.db);
      batch.set(doc(this.db, "photos", photo.id), { ...photoToSave, ...signature() });
      if (notes) batch.set(doc(this.db, PHOTO_NOTES, photo.id), { notes, ...signature() });
      if (complete && details.length) this.writeFileDetails(batch, photo.id, details);
      if (resetIndexes) batch.set(doc(this.db, PHOTO_INDEX_COLLECTION, photo.id), { updatedAt: serverTimestamp() });
      await batch.commit();
      return complete;
    } catch (e) {
      console.error("Error saving to cloud:", e);
      throw e;
    }
  }

  /** Not private, as the constructor makes a refusal known. */
  sendBatch(batch: WriteBatch): Promise<void> { return batch.commit(); }
  /** Writes only what changed, so edits made on other devices since `base` was read stay. */
  private async updatePhoto(base: Photo, photo: Photo, newScanDetails: boolean): Promise<boolean | void> {
    const changes = photoChanges(withoutIndexes(base) as Photo, withoutIndexes(photo) as Photo);
    if (!changes.length) return;
    const details = changes.some(inDetails), complete = !details || !this.detailsUnavailable || newScanDetails && await this.takesFileDetails(photo.id);
    if (!complete && newScanDetails) return false;
    // A preview made on the way is no edit, nor is the name that an old photo's scan has anyway.
    const onlyDetails = details && changes.every(change => inDetails(change) || change.path[0].startsWith('thumbnail') || change.path[0] === 'originalRevision' && !base.originalRevision && photo.originalRevision === 'legacy-v1');
    if (!complete) {
      if (onlyDetails) throw new Error('The file details cannot be changed, as they could not be read.');
      this.warnOnce(WITHOUT_DETAILS);
    }
    try {
      const reference = doc(this.db, 'photos', photo.id);
      const values = new Map<PhotoChange, unknown>(); // pictures are uploaded first
      for (const change of changes) if ('value' in change && change.value !== undefined && !inDetails(change)) values.set(change, await this.storedValue(photo.id, change));
      const write = (batch: WriteBatch | Transaction, withDetails = false) => {
        // `update` fails for a missing record, so a photo deleted elsewhere is not brought back.
        // Each part is signed, as the rules look at them one by one.
        const signed = Object.entries(signature()).flat();
        const update = (path: string[], value: unknown) => (batch as WriteBatch).update(reference, new FieldPath(...path), value, ...signed);
        // Changing the photo as well makes this fail when it was deleted elsewhere.
        if (withDetails) { this.writeFileDetails(batch, photo.id, changes); update(['fileDetails'], deleteField()); }
        for (const change of changes) {
          if (inDetails(change)) continue;
          if ('value' in change && change.path[0] === 'notes') { // to their own record, and out of the photo if it still carries some
            (batch as WriteBatch).set(doc(this.db, PHOTO_NOTES, photo.id), { notes: change.value ?? '', ...signature() });
            update(change.path, deleteField());
          } else if ('added' in change) {
            if (change.removed.length) update(change.path, arrayRemove(...change.removed));
            if (change.added.length) update(change.path, arrayUnion(...change.added));
          } else update(change.path, change.value === undefined ? deleteField() : values.get(change));
        }
      };
      const others = () => { const batch = writeBatch(this.db); write(batch); return this.sendBatch(batch); };
      if (details && complete) {
        try {
          await runTransaction(this.db, async transaction => {
            // Another device may have turned the scan that this is about.
            const stored = (await transaction.get(reference)).data();
            if (!stored || detailsOfGoneScan({ ...stored, id: photo.id } as Photo, changes)) throw new PhotoChangedElsewhere();
            write(transaction, true);
          });
        } catch (error) {
          if (onlyDetails || !isOffline(error)) throw error;
          // Firestore queues no transaction, but the rest can wait on this device as without details.
          void others().catch(refused => console.error('Error saving to cloud:', refused));
          throw new DetailsNotSaved('The file details were not saved.', { cause: error });
        }
        this.refreshPhotoCopies([photo.id]);
      } else await others();
      return complete;
    } catch (e) {
      console.error('Error saving to cloud:', e);
      throw e;
    }
  }

  readonly notesApart = true;
  async scanAddress(stored: string): Promise<string> { return stored; }

  /** Its path, for a file of this archive in the cloud. */
  private pathOf(address: string): string | undefined {
    if (!address.startsWith('https://firebasestorage.googleapis.com/')) return undefined;
    try { const file = ref(this.storage, address); return file.bucket === ref(this.storage).bucket ? file.fullPath : undefined; }
    catch { return undefined; }
  }
  /** Lets the function copyScan copy pictures that are in the cloud already. Undefined when it cannot, as in a project without the functions: this device does it then. */
  private async copyInCloud(photoId: string, originalUrl: string, restoredUrl?: string): Promise<ScanPictures | undefined> {
    const original = this.pathOf(originalUrl), restored = restoredUrl && this.pathOf(restoredUrl);
    if (!original || restoredUrl && !restored) return undefined;
    try {
      const { getFunctions, httpsCallable } = await loadFunctions();
      const copy = httpsCallable<object, ScanPictures>(getFunctions(this.storage.app, FUNCTIONS_REGION), 'copyScan', { timeout: 30_000 });
      return (await copy({ bucket: ref(this.storage).bucket, photoId, original, ...(restored ? { restored } : {}) })).data;
    } catch (cause) {
      if ((cause as { details?: { lost?: boolean } }).details?.lost) throw new PictureLost('A picture is not there.', { cause });
      console.warn('The cloud could not copy a scan, so this device does it.', (cause as { code?: string }).code);
      return undefined;
    }
  }
  async checksum(stored: string): Promise<string | undefined> {
    const path = this.pathOf(stored);
    if (!path) return undefined;
    let timeout: number | undefined;
    try {
      // Firebase would go on trying for two minutes.
      const found = await Promise.race([getMetadata(ref(this.storage, path)), new Promise<undefined>(resolve => { timeout = window.setTimeout(resolve, 10_000); })]);
      return found?.md5Hash && `${found.md5Hash} ${found.size}`;
    } catch (cause) {
      if ((cause as { code?: string }).code === 'storage/object-not-found') throw new PictureLost('A picture is not there.', { cause });
      return undefined;
    } finally { clearTimeout(timeout); }
  }

  async storeScan(photoId: string, { originalUrl, restoredUrl }: ScanPictures): Promise<ScanPictures> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    const copied = await this.copyInCloud(photoId, originalUrl, restoredUrl);
    if (copied) return copied;
    const name = `photos/${photoId}/original-scan-${crypto.randomUUID()}`, uploaded: ReturnType<typeof ref>[] = [];
    const copy = async (address: string, path: string) => {
      const blob = await readPicture(address), file = ref(this.storage, path);
      uploaded.push(file);
      await uploadBytes(file, new Uint8Array(await blob.arrayBuffer()), { contentType: blob.type });
      return getDownloadURL(file);
    };
    try { return { originalUrl: await copy(originalUrl, name), ...(restoredUrl ? { restoredUrl: await copy(restoredUrl, `${name}-restored`) } : {}) }; }
    catch (error) {
      // No record names them yet. What cannot be removed now goes with the nightly clean-up.
      await Promise.all(uploaded.map(file => deleteObject(file).catch(() => {})));
      throw error;
    }
  }

  /**
   * The transaction reads from the server and commits only if the record is still the same; offline it fails and nothing is
   * queued. When the answer to a commit is lost, Firestore runs it again, and the record may have the changes already.
   */
  async saveResult(id: string, images: Partial<Photo>, decide: PhotoResultDecision, resetIndexes = false): Promise<PhotoChange[]> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    const stored = { ...images };
    const uploaded: ReturnType<typeof ref>[] = [];
    let sent: { before: Photo; changes: PhotoChange[] } | undefined; // by the run before
    try {
      for (const [field, name] of [['restoredUrl', 'restored'], ['thumbnailUrl', 'thumbnail']] as const) if (images[field]) {
        const imageRef = ref(this.storage, `photos/${id}/${name}-${crypto.randomUUID()}`);
        await uploadString(imageRef, images[field]!, 'data_url');
        uploaded.push(imageRef);
        stored[field] = await getDownloadURL(imageRef);
      }
      const reference = doc(this.db, 'photos', id), uploadedAddresses: unknown[] = uploaded.length ? [stored.restoredUrl, stored.thumbnailUrl].filter(Boolean) : [];
      const changes = await runTransaction(this.db, async transaction => {
        const before = unsigned((await transaction.get(reference)).data()) as Photo | undefined;
        if (sent && before) {
          // Not for `decide`, which would take this very save for one of another device. Nobody else has the addresses of the new files.
          const files = sent.changes.filter(change => 'value' in change && uploadedAddresses.includes(change.value));
          if (sameValue(applyPhotoChanges(before, files.length ? files : sent.changes), before)) return photoChanges(sent.before, before);
        }
        const { fileDetails: _apart, ...decided } = decide(before, stored), after = resetIndexes ? withoutIndexes(decided) as Photo : decided, changes = photoChanges(before!, after);
        for (const change of changes) {
          // A list was read in this transaction, so it can be written whole.
          const value = 'added' in change ? after[change.path[0] as keyof Photo] : change.value;
          transaction.update(reference, new FieldPath(...change.path), value === undefined ? deleteField() : value, ...Object.entries(signature()).flat());
        }
        if (resetIndexes) transaction.set(doc(this.db, PHOTO_INDEX_COLLECTION, id), { updatedAt: serverTimestamp() });
        if (changes.length || resetIndexes) sent = { before: before!, changes };
        return changes;
      });
      if (images.restoredUrl) storedAddresses.set(images.restoredUrl, stored.restoredUrl!);
      return changes;
    } catch (error) {
      // Only when nothing can point to them: any commit that was sent may have gone through. The nightly clean-up looks at the record.
      if (!sent && typeof (error as { code?: unknown }).code !== 'string') await Promise.all(uploaded.map(image => deleteObject(image))).catch(cleanupError => console.warn('Could not remove an unused image.', cleanupError));
      throw error;
    }
  }

  /** Images are uploaded first and stored as their address. */
  private async storedValue(id: string, change: Extract<PhotoChange, { value: unknown }>): Promise<unknown> {
    const file = ({ originalUrl: 'original', restoredUrl: 'restored', thumbnailUrl: 'thumbnail' } as Record<string, string>)[change.path[0]];
    if (!file || typeof change.value !== 'string' || !change.value.startsWith('data:')) return change.value;
    const imageRef = ref(this.storage, `photos/${id}/${file}`);
    await uploadString(imageRef, change.value, 'data_url');
    return getDownloadURL(imageRef);
  }

  async saveFaceRecognition(id: string, index: FaceRecognitionIndex | null): Promise<void> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    const reference = doc(this.db, 'photos', id);
    await runTransaction(this.db, async transaction => {
      // Never recreate search data for a removed photo.
      if (!(await transaction.get(reference)).exists()) throw new Error('The photo is no longer in this archive.');
      transaction.set(doc(this.db, PHOTO_INDEX_COLLECTION, id), {
        faceRecognition: index === null ? deleteField() : index, updatedAt: serverTimestamp(),
      }, { merge: true });
    });
  }

  savePhotoSimilarity(id: string, index: PhotoSimilarityIndex | null, originalRevision?: string) { return this.saveScanIndex(id, { similarityIndex: index }, originalRevision); }
  saveDuplicateCheck(id: string, index: DuplicateIndex | null, originalRevision?: string, dropped?: string[]) { return this.saveScanIndex(id, { duplicateCheck: index }, originalRevision, dropped); }

  private async saveScanIndex(id: string, index: ScanIndex, originalRevision?: string, dropped?: string[]): Promise<ScanIndex> {
    if (!this.initialized) throw new Error('Cloud storage is not initialized');
    const reference = doc(this.db, 'photos', id);
    const indexes = doc(this.db, PHOTO_INDEX_COLLECTION, id);
    return runTransaction(this.db, async transaction => {
      const [snapshot, stored] = await Promise.all([transaction.get(reference), 'duplicateCheck' in index ? transaction.get(indexes) : undefined]);
      if (!snapshot.exists()) throw new Error('The photo is no longer in this archive.');
      if (originalRevision !== undefined && (snapshot.data().originalRevision || 'legacy-v1') !== originalRevision) {
        throw new Error('The original photo changed while indexing it.');
      }
      const kept = keepCompared(indexesOf(stored?.data()).duplicateCheck, index, dropped);
      const [[field, value]] = Object.entries(kept);
      // Checked in the same transaction, so search data is never written for a removed or replaced photo.
      // The whole index is replaced: with `merge: true`, parts that the new one leaves out would stay.
      transaction.set(indexes, {
        [field]: value === null ? deleteField() : value, updatedAt: serverTimestamp(),
      }, { mergeFields: [field, 'updatedAt'] });
      return kept;
    });
  }

  async saveThumbnail(photo: Photo): Promise<void> {
    if (!this.initialized || !photo.thumbnailUrl) throw new Error('Cloud storage is not initialized');
    const thumbnailRef = ref(this.storage, `photos/${photo.id}/thumbnail`);
    await uploadString(thumbnailRef, photo.thumbnailUrl, 'data_url');
    await updateDoc(doc(this.db, 'photos', photo.id), {
      thumbnailUrl: await getDownloadURL(thumbnailRef), thumbnailSource: photo.thumbnailSource, ...signature(),
    });
  }

  async deletePhoto(id: string, condition?: DeleteCondition): Promise<void> {
    if (!this.initialized) { if (condition) throw new Error('Cloud storage is not initialized'); return; }
    try {
        const record = doc(this.db, "photos", id);
        const notes = doc(this.db, PHOTO_NOTES, id), files = doc(this.db, PHOTO_FILES, id);
        let filesGo = !condition;
        /** Changes the record only if it, its notes, its file details and the other photo are as they have to be; otherwise the server refuses. */
        const checked = (change: (transaction: Transaction) => void) => runTransaction(this.db, async transaction => {
          const { otherId, check } = condition!;
          const [photo, other, itsNotes, itsFiles, otherFiles] = (await Promise.all([record, doc(this.db, 'photos', otherId), notes, ...(condition!.readsFiles ? [files, doc(this.db, PHOTO_FILES, otherId)] : [])].map(item => transaction.get(item)))).map(item => item.data());
          check(photo && withFiles(withNotes(unsigned(photo) as Photo, itsNotes), itsFiles), other && withFiles(unsigned(other) as Photo, otherFiles));
          if (!photo) return;
          filesGo = condition!.readsFiles; // nothing that nobody saw is deleted
          change(transaction);
        });
        // The mark is a change of its own, so there is a moment between the two. That is why both check.
        if (condition) await deleteSigned(fields => checked(transaction => transaction.update(record, fields)), () => checked(transaction => transaction.delete(record)));
        else await deleteSigned(fields => updateDoc(record, fields), () => deleteDoc(record));
        // Its search data goes too; a leftover record would only cost downloads.
        try { await deleteDoc(doc(this.db, PHOTO_INDEX_COLLECTION, id)); }
        catch (cleanupError) { console.warn('Could not remove the search data of a deleted photo.', cleanupError); }
        for (const [part, name] of [[notes, 'notes'], [files, 'file details']] as const) {
          if (part === files && !filesGo) continue;
          try { await deleteSigned(fields => updateDoc(part, fields), () => deleteDoc(part)); }
          catch (cleanupError) { console.warn(`Could not remove the ${name} of a deleted photo.`, cleanupError); }
        }
        // Remove the image files too; leftover files would keep using storage quota.
        try {
          const files = await listAll(ref(this.storage, `photos/${id}`));
          await Promise.all(files.items.map(item => deleteObject(item)));
        } catch (cleanupError) { console.warn('Could not remove cloud image files for a deleted photo.', cleanupError); }
    } catch(e) {
        console.error("Error deleting from cloud", e);
        throw e;
    }
  }
}

// --- No archive ---

/** Takes the place of an archive that cannot be opened: every read and write fails, and nothing is stored elsewhere. */
class UnopenedArchive implements StorageAdapter {
  constructor(readonly problem: ArchiveProblem) {}
  private fail = async (): Promise<never> => { throw new Error('The archive could not be opened.'); };
  loadFamilyTree = this.fail;
  loadTreeSuggestions = this.fail;
  changeTree = this.fail;
  loadPhotos = this.fail;
  loadPhoto = this.fail;
  savePhoto = this.fail;
  saveThumbnail = this.fail;
  saveFaceRecognition = this.fail;
  savePhotoSimilarity = this.fail;
  saveDuplicateCheck = this.fail;
  saveResult = this.fail;
  storeScan = this.fail;
  changeFileDetails = this.fail;
  scanAddress = this.fail;
  savePhotoPeople = this.fail;
  deletePhoto = this.fail;
  documentBackend(): DocumentBackend { throw new Error('The archive could not be opened.'); }
}

// --- Service Facade ---

/** A small preview of a document page and its shape; fails when the image cannot be read. */
const pagePreview = async (dataUrl: string): Promise<{ thumbnail: string; aspect: number }> => {
  const thumbnail = await createThumbnail(dataUrl);
  const image = new Image();
  image.src = thumbnail;
  await image.decode();
  return { thumbnail, aspect: Math.round(image.naturalWidth / image.naturalHeight * 1000) / 1000 };
};

class StorageService {
  private writeQueue: Promise<void> = Promise.resolve();
  private recognitionGeneration = 0;
  private thumbnailCaches = new WeakMap<StorageAdapter, Map<string, { source: string; photo: Photo }>>();
  // Photos whose search data was written while loadPhotoIndexes ran: what it read for them is outdated.
  private indexesTouched = new Set<string>();

  private documentStores = new WeakMap<StorageAdapter, DocumentStore>();
  private documentStore(adapter: StorageAdapter): DocumentStore {
    let store = this.documentStores.get(adapter);
    if (!store) {
      const backend = adapter instanceof BrowserPhotoStorage ? new BrowserDocumentBackend() : (adapter as FileSystemAdapter | CloudStorageAdapter | UnopenedArchive).documentBackend();
      store = new DocumentStore(backend);
      this.documentStores.set(adapter, store);
    }
    return store;
  }

  /** Runs after every earlier write, and never against an archive opened in the meantime. */
  private withDocuments<T>(work: (store: DocumentStore) => Promise<T>): Promise<T> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    const run = this.writeQueue.then(async () => {
      if (adapter !== this.adapter || generation !== this.recognitionGeneration) throw new ArchiveNotOpenError('The archive changed.');
      return work(this.documentStore(adapter));
    });
    this.writeQueue = run.then(() => {}, () => {});
    return run;
  }

  public loadDocuments(): Promise<ArchiveDocument[]> { return this.withDocuments(store => store.load()); }
  /** Only after the user chose it: an empty list in place of a lost one. */
  public replaceLostDocuments(): Promise<void> { return this.withDocuments(store => store.replaceLost()); }
  /**
   * Creates the document, or saves what was changed in it since `base`. Its page images are stored first.
   * `archive`: the one it was read from. Nothing is saved when another one is open by now.
   * Returns it with the pages and people that other devices added or removed meanwhile. `again`: the same edit was
   * tried before, in this record, and may have gone through.
   */
  public saveDocument(document: ArchiveDocument, archive?: string | null, base?: ArchiveDocument, again?: ArchiveDocument): Promise<ArchiveDocument> {
    return this.withDocuments(store => {
      const open = this.archiveKey();
      if (archive && open && open !== archive) throw new ArchiveNotOpenError('Another archive is open.');
      return store.save(document, base, again);
    });
  }
  /** `others`: the documents that the page shows besides it, see services/movePage.ts. */
  public deleteDocument(id: string, archive?: string | null, others: ArchiveDocument[] = [], show: ShowStored = () => {}): Promise<void> {
    return this.workOnPages(archive, ({ deleteDocument }, store) => deleteDocument(store, id, others, show));
  }

  /** Stores the images of a new page; the page joins the document once the document is saved with it. */
  public async storeDocumentPage(documentId: string, dataUrl: string, fileName: string): Promise<DocumentPage> {
    const id = crypto.randomUUID();
    const { thumbnail, aspect } = await pagePreview(dataUrl);
    return this.withDocuments(async store => ({
      id, fileName, aspect, originalUrl: await store.putImage(documentId, `${id}_original`, dataUrl),
      thumbnailUrl: await store.putImage(documentId, `${id}_thumbnail`, thumbnail),
    }));
  }

  /**
   * Puts an AI result into the document as it is stored now, in `archive` or nowhere. `restored` is the new image of
   * a page, `shown` the one its preview is made of: the original when a restoration is removed. `original` is the page's new scan, when that changes too. `check` gets the stored record and the reference of an image the page shows; it throws to change nothing.
   * Returns the new images as the page can show them.
   */
  public async saveDocumentResult(
    archive: string, id: string, restored: string | null,
    check: (stored: ArchiveDocument | undefined, reference: (url: string | undefined) => string | undefined) => void, change: ResultChange,
    shown: string | null = restored, original?: string,
  ): Promise<Partial<DocumentPage>> {
    const preview = shown && await pagePreview(shown);
    return this.withDocuments(async store => {
      if (this.archiveKey() !== archive) throw new ArchiveNotOpenError('Another archive is open.');
      const images: Partial<DocumentPage> = preview ? {
        aspect: preview.aspect, ...(original ? { originalUrl: await store.putImage(id, 'original', original) } : {}), ...(restored ? { restoredUrl: await store.putImage(id, 'restored', restored) } : {}), thumbnailUrl: await store.putImage(id, 'thumbnail', preview.thumbnail),
      } : {};
      await store.saveResult(id, images, stored => check(stored, url => store.reference(url)), change);
      return images;
    });
  }

  /** For what services/movePage.ts does with one page or several documents of `archive`. */
  public async workOnPages(archive: string | null | undefined, work: (tools: typeof import('./movePage'), store: DocumentStore) => Promise<void>): Promise<void> {
    const tools = await loadPageTools();
    return this.withDocuments(store => {
      const open = this.archiveKey();
      if (archive && open && open !== archive) throw new ArchiveNotOpenError('Another archive is open.');
      return work(tools, store);
    });
  }

  private thumbnailCache(adapter: StorageAdapter) {
    let cache = this.thumbnailCaches.get(adapter);
    if (!cache) { cache = new Map(); this.thumbnailCaches.set(adapter, cache); }
    return cache;
  }

  private async prepareThumbnail(photo: Photo, adapter: StorageAdapter): Promise<Photo> {
    const source = displaySource(photo);
    const cached = this.thumbnailCache(adapter).get(photo.id);
    if (cached?.source === source && hasThumbnail(cached.photo)) {
      return { ...photo, thumbnailUrl: cached.photo.thumbnailUrl, thumbnailSource: cached.photo.thumbnailSource };
    }
    if (!cached && hasThumbnail(photo)) return photo;
    // A failed preview must never prevent importing or editing the original.
    const result = { ...photo };
    delete result.thumbnailUrl;
    delete result.thumbnailSource;
    try {
      result.thumbnailUrl = await createThumbnail(source);
      result.thumbnailSource = thumbnailSource(photo);
    } catch (error) { console.warn(`Could not create thumbnail for ${photo.id}`, error); }
    return result;
  }
  private adapter: StorageAdapter;
  private settings: AppSettings;
  private fileSystemAdapter: FileSystemAdapter; // Keep instance to persist handle in memory

  constructor() {
    this.settings = this.loadSettings();
    this.fileSystemAdapter = new FileSystemAdapter();
    this.adapter = this.createAdapter();
  }

  private loadSettings(): AppSettings {
    const language = (value: unknown) => value === 'sk' || value === 'en' ? value : browserLanguage();
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      // The hosted family archive opens in cloud mode; other builds stay local-first.
      if (saved === null) return { language: language(localStorage.getItem('ancestry-lens-lang')), storageType: isHosted ? 'cloud' : 'local' };
      const settings: AppSettings = { ...JSON.parse(saved) };
      const known = ['local', 'cloud', 'filesystem'].includes(settings.storageType!);
      return { ...settings, language: language(settings.language), storageType: known ? settings.storageType : undefined };
    } catch (error) {
      // Not the message: it quotes the saved text.
      console.error('The saved settings could not be read:', (error as Error).name);
      return { language: browserLanguage() };
    }
  }

  private createAdapter(): StorageAdapter {
    // Never another archive than the one the settings name: photos added there would be missing from it.
    switch (this.settings.storageType) {
      case 'local': return new BrowserPhotoStorage();
      case 'filesystem': return this.fileSystemAdapter;
      case 'cloud': {
        const firebaseConfig = this.cloudConfig();
        if (this.needsReload(this.settings)) return new UnopenedArchive('reload');
        try { if (firebaseConfig) return new CloudStorageAdapter(firebaseConfig); } catch { /* the adapter reported it */ }
        return new UnopenedArchive('cloud');
      }
      default: return new UnopenedArchive('settings');
    }
  }

  /** Whether these settings name a cloud project that this page cannot open, because it has opened another one. */
  public needsReload(settings: AppSettings): boolean {
    const config = settings.storageType === 'cloud' ? this.cloudConfig(settings) : null;
    return !!config && needsNewPage(config);
  }

  private opening = 0; // the archive may also be opened again by someone else, or not at all
  /**
   * Before every load. Tries again to open an archive that could not be opened, and ends what was loaded for the page
   * apart from the photos. Returns what is still wrong, or null when an archive is open.
   */
  public openArchive(): ArchiveProblem | null {
    ++this.opening;
    if (this.adapter instanceof UnopenedArchive) {
      ++this.recognitionGeneration;
      this.settings = this.loadSettings(); // may have been repaired in another tab
      this.adapter = this.createAdapter();
    }
    return this.adapter instanceof UnopenedArchive ? this.adapter.problem : null;
  }

  /** Config saved in Settings, otherwise the one built into the hosted site. */
  public cloudConfig(settings = this.settings): FirebaseConfig | null {
    const own = settings.firebaseConfig;
    // A form saved empty does not count, but one with a mistake must not open the other archive.
    return own && Object.values(own).some(Boolean) ? own : hostedFirebaseConfig;
  }

  private folders: ArchiveDirectoryHandle[] = []; // chosen on this visit; one chosen again keeps its number
  private folderNumber = 0; // changes only inside the write queue, together with the folder itself
  private choosingFolder = 0;
  /** Names the open archive, as the same photo ids can exist in several. Null while none is, and while a folder is being chosen: it may become another one. */
  public archiveKey(): string | null {
    if (this.adapter === this.fileSystemAdapter) return this.choosingFolder ? null : `folder ${this.folderNumber}`;
    if (this.adapter instanceof UnopenedArchive) return null;
    return this.adapter instanceof CloudStorageAdapter ? `cloud ${this.adapter.projectId}` : 'browser';
  }

  /** For a write that waits in the queue: throws if the folder was changed for another one after it was ordered. */
  private folderCheck(adapter: StorageAdapter): () => void {
    const ordered = this.folderNumber;
    return () => { if (adapter === this.fileSystemAdapter && ordered !== this.folderNumber) throw new ArchiveNotOpenError('Another folder is open.'); };
  }

  /** In cloud mode, whether someone is signed in (Firestore/Storage rules require it). */
  public async hasCloudUser(): Promise<boolean> {
    const config = this.cloudConfig();
    return !!config && !!await currentFirebaseUser(config);
  }

  public getSettings(): AppSettings {
    return this.settings;
  }

  public saveSettings(settings: AppSettings): void {
    if (!settings.storageType) {
      // No storage was chosen here, but maybe in another tab meanwhile: then only the language may be new.
      const saved = this.loadSettings();
      if (saved.storageType) settings = settings.language === this.settings.language ? saved : { ...saved, language: settings.language };
    }
    const storageChanged = this.settings.storageType !== settings.storageType ||
      JSON.stringify(this.settings.firebaseConfig || null) !== JSON.stringify(settings.firebaseConfig || null);
    const unreadable = this.settings.storageType || this.loadSettings().storageType ? null : localStorage.getItem(SETTINGS_KEY);
    if (unreadable !== null && localStorage.getItem(UNREADABLE_SETTINGS_KEY) === null) localStorage.setItem(UNREADABLE_SETTINGS_KEY, unreadable);
    if (!storageChanged) this.settings = settings; // holds for this visit even if it cannot be saved
    // Before anything changes, as it can fail: the settings would then name another archive than the one that is open.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    this.settings = settings;
    // A language preference does not change archive ownership or invalidate a scan.
    if (storageChanged) {
      ++this.recognitionGeneration;
      this.adapter = this.createAdapter();
      // What an earlier visit to this archive loaded says nothing about the photos on the page.
      this.thumbnailCaches.delete(this.adapter);
    }
  }

  // Specific method to trigger Directory Picker (must be called from UI event)
  public async connectFileSystem(): Promise<boolean> {
    if (this.settings.storageType !== 'filesystem') return false;
    ++this.recognitionGeneration;
    ++this.choosingFolder;
    try {
      const handle = await this.fileSystemAdapter.pick();
      if (!handle) return false;
      // In the queue, so that no write starts in one folder and ends in the other.
      const opened = this.writeQueue.then(async () => {
        const { folder } = this.fileSystemAdapter;
        if (folder && !this.folders.length) this.folders.push(folder);
        let number = 0;
        while (number < this.folders.length && !await this.folders[number].isSameEntry(handle).catch(() => false)) number++;
        if (!await this.fileSystemAdapter.open(handle)) return false;
        this.folders[number] = handle;
        this.folderNumber = number;
        ++this.recognitionGeneration;
        this.thumbnailCaches.delete(this.fileSystemAdapter);
        this.documentStores.delete(this.fileSystemAdapter);
        return true;
      });
      this.writeQueue = opened.then(() => {}, () => {});
      return await opened;
    }
    finally {
      // The adapter is reused across folders. Invalidate work queued both before
      // and during the picker, even when the next archive reuses photo IDs.
      ++this.recognitionGeneration;
      --this.choosingFolder;
    }
  }

  public async restoreFileSystem(): Promise<boolean> {
    return this.settings.storageType === 'filesystem' && await this.fileSystemAdapter.restore();
  }

  public async reconnectFileSystem(): Promise<boolean> {
    if (this.settings.storageType !== 'filesystem') return false;
    if (this.fileSystemAdapter.isConnected()) return true;
    ++this.recognitionGeneration;
    this.thumbnailCaches.delete(this.fileSystemAdapter);
    try { return await this.fileSystemAdapter.reconnect(); }
    finally {
      ++this.recognitionGeneration;
      this.thumbnailCaches.delete(this.fileSystemAdapter);
    }
  }
  public isFileSystemConnected(): boolean {
      return this.fileSystemAdapter.isConnected();
  }

  /** Reads after every earlier write. A file in a folder also holds up the later ones: while the app replaces it, it cannot be read. */
  private async readInTurn<T>(adapter: StorageAdapter, read: () => Promise<T>): Promise<T> {
    if (adapter !== this.fileSystemAdapter) { await this.writeQueue; return read(); }
    const result = this.writeQueue.then(read);
    this.writeQueue = result.then(() => {}, () => {});
    return result;
  }

  /** Who opened the archive. Outside the cloud there are no accounts, and everything is allowed. */
  public async loadMember(): Promise<Member | null> {
    const adapter = this.adapter;
    return adapter.loadMember ? adapter.loadMember() : LOCAL_OWNER;
  }
  /** What relatives suggested; null outside the cloud, where there are none. */
  public familySuggestions(): FamilySuggestionStore | null { return this.adapter.familySuggestions ?? null; }
  /** Whether the file details could not be read, so there are none to show or change. */
  public fileDetailsUnavailable(): boolean { return Boolean(this.adapter.detailsUnavailable); }
  /** Everyone who may open the archive; nobody but the owner outside the cloud. */
  public async listMembers(): Promise<Member[]> { return await this.adapter.listMembers?.() ?? []; }

  public async loadFamilyTree(): Promise<FamilyTreeData> {
    const adapter = this.adapter;
    const tree = await this.readInTurn(adapter, () => adapter.loadFamilyTree());
    this.shownTrees.set(adapter, tree);
    return tree;
  }

  private shownTrees = new WeakMap<StorageAdapter, FamilyTreeData>(); // whose names the photos and documents kept here have
  private showTree(adapter: StorageAdapter, tree: FamilyTreeData): void {
    const shown = this.shownTrees.get(adapter)?.people || tree.people;
    this.shownTrees.set(adapter, tree);
    const relink = relinker(shown, tree.people);
    const cache = this.thumbnailCache(adapter);
    for (const [id, entry] of cache) cache.set(id, { ...entry, photo: relink(entry.photo) });
    this.documentStores.get(adapter)?.relinked(documentRelinker(shown, tree.people));
  }

  /** In its turn after every earlier write. `archive`: the one the change belongs to; nothing is saved when another one is open by then. */
  private changeTree(parts: TreePart[], change: TreeChange, { archive, progress = () => {} }: { archive?: string | null; progress?: SaveProgress } = {}): Promise<TreeWritten> {
    const adapter = this.adapter;
    const checkFolder = this.folderCheck(adapter);
    const write = this.writeQueue.then(async () => {
      checkFolder();
      const open = this.archiveKey();
      if (archive && open && open !== archive) throw new ArchiveNotOpenError('Another archive is open.');
      progress(false); // it is its turn
      let stored: Partial<FamilyTreeArchive> | undefined;
      const watched: TreeChange = now => { stored = Object.fromEntries(parts.map(part => [part, now[part]])); return change(now); };
      try {
        const written = adapter.savePhotoPeople ? await this.changeTreeAndTags(adapter, parts, watched) : await adapter.changeTree(parts, watched, progress);
        if (parts.includes('tree')) this.showTree(adapter, written.after.tree);
        return written;
      } catch (error) {
        const cause = error instanceof EditRefusedError && error.cause instanceof FamilyTreeError ? error.cause : error;
        // Whoever made the change shows what the archive has instead.
        if (cause instanceof FamilyTreeError) cause.stored = stored;
        if (stored?.tree && (cause instanceof FamilyTreeError || cause instanceof EditRefusedError)) this.showTree(adapter, stored.tree);
        throw cause;
      }
    });
    this.writeQueue = write.then(() => {}, () => {});
    return write;
  }

  /** Replaces the whole tree, whatever is stored. The app itself saves edits: see editFamilyTree. */
  public async saveFamilyTree(tree: FamilyTreeData): Promise<void> {
    const value = validateFamilyTree(tree);
    await this.changeTree(['tree'], () => ({ tree: value }));
  }

  /**
   * Makes an edit in the family tree as it is stored now. When names change or become shared, the photos and documents
   * of those people are saved with it. Returns the tree with what others changed meanwhile.
   * `again`: the same edit was tried before, in this tree, and may have gone through.
   */
  public async editFamilyTree(edit: TreeEdit, { again, ...options }: { archive?: string | null; again?: FamilyTreeArchive; progress?: SaveProgress } = {}): Promise<FamilyTreeData> {
    const { after } = await this.changeTree(['tree'], stored => {
      const tree = applyTreeEdit(stored.tree, edit);
      if (sameValue(tree, stored.tree)) return {}; // it is already there
      // The first try did not arrive, or someone undid it since. Nobody can tell, so it is made again only where that does no harm.
      if (again && !canRepeatTreeEdit(edit, again.tree, stored.tree)) throw new EditRefusedError(stored);
      return { tree };
    }, options);
    return after.tree;
  }

  /** Loads the AI keys and choices shared through the archive; without a cloud archive there are none. */
  public async loadSharedAiSettings(): Promise<void> {
    const adapter = this.adapter;
    if (!adapter.loadSharedAiSettings) return;
    const isOpen = this.openCheck();
    setSharedAiSettings(await adapter.loadSharedAiSettings(), isOpen);
  }

  public async saveSharedAiSettings(value: SharedAiSettings): Promise<void> {
    if (!this.adapter.saveSharedAiSettings) throw new Error('This archive has no shared settings.');
    const isOpen = this.openCheck();
    await this.adapter.saveSharedAiSettings(value);
    setSharedAiSettings(parseSharedAiSettings(value), isOpen);
  }

  private openCheck(): () => boolean {
    const { adapter, opening } = this;
    return () => adapter === this.adapter && opening === this.opening;
  }

  public async loadTreeSuggestions(): Promise<FamilyTreeSuggestions> {
    const adapter = this.adapter;
    return this.readInTurn(adapter, () => adapter.loadTreeSuggestions());
  }

  /** Replaces all suggestions, whatever is stored. */
  public async saveTreeSuggestions(value: FamilyTreeSuggestions): Promise<void> {
    await this.changeTree(['suggestions'], () => validateTreeSuggestions(value));
  }

  /**
   * Confirms or dismisses suggestions as they are stored now, and takes them off the list. Those that someone else has
   * dealt with meanwhile are never applied again. Returns the new list, and the tree when it was asked to confirm.
   */
  public async handleTreeSuggestions(ids: string[], confirm: boolean, archive?: string | null): Promise<Partial<FamilyTreeArchive>> {
    const { after: { tree, suggestions } } = await this.changeTree(confirm ? ['tree', 'suggestions'] : ['suggestions'], stored => {
      const chosen = ids.flatMap(id => stored.suggestions.find(item => item.id === id) || []);
      const rest = { suggestions: stored.suggestions.filter(item => !ids.includes(item.id)) };
      if (!confirm) return chosen.length ? rest : {};
      if (!chosen.length) throw new FamilyTreeError('suggestionHandled');
      return { tree: applyTreeSuggestions(stored.tree, chosen), ...rest };
    }, { archive });
    return confirm ? { tree, suggestions } : { suggestions };
  }

  /**
   * For archives that cannot save the tree, the photos and the documents in one step. Other tabs wait: they would find
   * names on the photos that are not in the tree yet.
   */
  private changeTreeAndTags(adapter: StorageAdapter, parts: TreePart[], change: TreeChange): Promise<TreeWritten> {
    const work = () => this.changeTagsThenTree(adapter, parts, change);
    return navigator.locks ? navigator.locks.request('ancestry-lens-family-tree', work) : work();
  }

  private async changeTagsThenTree(adapter: StorageAdapter, parts: TreePart[], change: TreeChange): Promise<TreeWritten> {
    for (let tries = 5; ; tries--) {
      let renaming: { previous: FamilyTreeData; next: FamilyTreeData } | undefined;
      try {
        return await adapter.changeTree(parts, stored => {
          const next = change(stored);
          if (next.tree && relinker(stored.tree.people, next.tree.people).needed) { renaming = { previous: stored.tree, next: next.tree }; throw new Error('Names on photos and in documents change first.'); }
          return next;
        }, () => {});
      } catch (error) { if (!renaming) throw error; }
      const { previous, next } = renaming;
      let outdated = false, current = previous;
      try {
        return await this.saveTags(adapter, previous, next, () => adapter.changeTree(parts, stored => {
          // Saved elsewhere since the names were changed for it: they become those of that tree, and all of it is done again.
          current = stored.tree;
          outdated = !sameValue(current, previous);
          if (outdated) throw new Error('The family tree changed while it was being saved.');
          return change(stored);
        }, () => {}), () => current);
      } catch (error) { if (!outdated || !tries || error instanceof FamilyTreeError) throw error; }
    }
  }

  /** Changes the names on photos and in documents, then saves the tree with `saveTree`. */
  private async saveTags<T>(adapter: StorageAdapter, previous: FamilyTreeData, next: FamilyTreeData, saveTree: () => Promise<T>, current: () => FamilyTreeData): Promise<T> {
    const relink = relinker(previous.people, next.people);
    const documents = this.documentStore(adapter);
    // Without them, the names in the documents would silently stay the old ones. This device may have read them long ago.
    const originalDocuments = await documents.records().catch((error): never => { console.error('Failed to load documents', error); throw new FamilyTreeError('documentsUnread'); });
    const relinkDocument = documentRelinker(previous.people, next.people);
    const photos = await adapter.loadPhotos();
    try {
      // Each record is changed as it is stored at that moment: other tabs do not wait with photos and documents.
      const photoNames = new Map<string, Renamed<PhotoPeople>>(), documentNames = new Map<string, Renamed<ArchiveDocument>>();
      const renaming = <R extends { id: string }>(names: Map<string, Renamed<R>>, rename: (record: R) => R) => (before: R): R => {
        const after = rename(before);
        names.set(before.id, { before, after });
        return after;
      };
      try {
        await adapter.savePhotoPeople!(photos.filter(photo => relink(photo) !== photo).map(photo => photo.id), renaming(photoNames, photo => relink(photo)));
        for (const { id } of originalDocuments.filter(document => !sameValue(relinkDocument(document), document))) await documents.changePeople(id, renaming(documentNames, relinkDocument));
        return await saveTree();
      } catch (error) {
        // Keep the names of the stored tree if either the photo metadata or the tree cannot commit.
        const { people } = current(), unchanged = sameValue(people, previous.people);
        const relinkBack = relinker(previous.people, people), relinkDocumentBack = documentRelinker(previous.people, people);
        const photoBack = (stored: PhotoPeople) => { const { before, after } = photoNames.get(stored.id)!; return takeBackPhotoNames(stored, after, unchanged ? before : relinkBack(before)); };
        const documentBack = (stored: ArchiveDocument) => { const { before, after } = documentNames.get(stored.id)!; return takeBackDocumentNames(stored, after, unchanged ? before : relinkDocumentBack(before)); };
        const failures: unknown[] = [];
        const attempt = (work: Promise<void>) => work.catch(problem => { failures.push(problem); });
        // One by one if they cannot all be saved at once, so that one of them does not keep the others from it.
        await adapter.savePhotoPeople!([...photoNames.keys()], photoBack).catch(async () => { for (const id of photoNames.keys()) await attempt(adapter.savePhotoPeople!([id], photoBack)); });
        for (const id of documentNames.keys()) await attempt(documents.changePeople(id, documentBack));
        if (failures.length) { console.error('Names on photos or in documents could not be restored', error, ...failures); throw new FamilyTreeError('namesNotRestored'); }
        throw error;
      }
    } finally {
      // Native reads create temporary session URLs; only metadata was needed here.
      if (adapter instanceof FileSystemAdapter) for (const photo of photos) for (const url of [photo.originalUrl, photo.restoredUrl, photo.thumbnailUrl]) if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    }
  }

  public async loadPhotos(): Promise<Photo[]> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    // A read includes asynchronous image hydration. Queue the entire read and
    // cache update so a concurrent index write cannot be replaced by old data.
    const read = this.writeQueue.then(async () => {
      if (adapter !== this.adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while loading photos.');
      const photos = await adapter.loadPhotos();
      if (adapter !== this.adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while loading photos.');
      const cache = this.thumbnailCache(adapter);
      cache.clear();
      for (const photo of photos) cache.set(photo.id, { source: displaySource(photo), photo });
      return photos;
    });
    this.writeQueue = read.then(() => {}, () => {});
    return read;
  }

  /**
   * Reads one photo again to pick up what was saved elsewhere. Returns the current record, which is
   * the known one itself when nothing changed, or null when the photo is gone. The read does not
   * hold up saves, except in a folder; those made meanwhile are kept on top of what was read.
   */
  public async refreshPhoto(id: string): Promise<Photo | null> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    await this.writeQueue;
    const base = this.thumbnailCache(adapter).get(id)?.photo;
    if (!base) return null;
    const latest = await this.readInTurn(adapter, () => adapter.loadPhoto(base));
    const apply = this.writeQueue.then(() => {
      if (adapter !== this.adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while refreshing a photo.');
      const cache = this.thumbnailCache(adapter);
      const current = cache.get(id)?.photo;
      if (!latest || !current) return null;
      const photo = adoptPhoto(current, rebasePhoto(latest, base, current));
      if (photo !== current) cache.set(id, { source: displaySource(photo), photo });
      return photo;
    });
    this.writeQueue = apply.then(() => {}, () => {});
    return apply;
  }

  /**
   * Search data stored apart from the photo records (cloud), merged into the committed records.
   * Not queued with the writes: it is a long background read, and writes made meanwhile win.
   * Returns, per photo, the indexes and the original they belong to; null when the archive keeps
   * the data inside the photo records (already loaded with them).
   */
  public async loadPhotoIndexes(): Promise<Map<string, { originalUrl: string; indexes: PhotoIndexes }> | null> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    if (!adapter.loadPhotoIndexes) return null;
    this.indexesTouched.clear();
    const indexes = await adapter.loadPhotoIndexes();
    if (adapter !== this.adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while loading photos.');
    const cache = this.thumbnailCache(adapter);
    const result = new Map<string, { originalUrl: string; indexes: PhotoIndexes }>();
    for (const [id, value] of indexes) {
      const entry = cache.get(id);
      if (!entry || this.indexesTouched.has(id)) continue;
      cache.set(id, { ...entry, photo: withIndexes(entry.photo, value) });
      result.set(id, { originalUrl: entry.photo.originalUrl, indexes: value });
    }
    return result;
  }

  public async savePhoto(photo: Photo, baseline?: Photo, committedBaseline?: Photo): Promise<Photo> {
    const adapter = this.adapter;
    const checkFolder = this.folderCheck(adapter);
    const write = this.writeQueue.then(async () => {
      checkFolder();
      // Recognition is patched independently. A metadata edit queued during a
      // scan must neither erase a new index nor resurrect one that was cleared.
      const cached = this.thumbnailCache(adapter).get(photo.id)?.photo;
      // An edit may only change a record that was loaded from this archive; otherwise it would write all of it.
      if (baseline && !cached) throw new ArchiveNotOpenError('This photo was not loaded from the open archive.');
      let current = { ...photo };
      if (baseline && cached && baseline.originalUrl === photo.originalUrl) {
        // Compare both the previous optimistic view and last successful save:
        // this retains failed edits and explicit reverts, while an unrelated
        // automatic assignment or a refresh may have arrived while this write was queued.
        // The original may have been replaced on another device; the edit then moves to the new one.
        const committed = committedBaseline?.originalUrl === photo.originalUrl ? committedBaseline : baseline;
        current = rebasePhoto(rebasePhoto(cached, committed, photo), baseline, photo);
        // A user can type the same value that AI assigned during the queued
        // save. Their explicit edit still confirms that field's provenance.
        for (const field of ['dateOfPhoto', 'location', 'description'] as const) if ((photo[field] !== baseline[field] || photo[field] !== committed[field]) && current.aiMetadata?.[field]) {
          current.aiMetadata = { ...current.aiMetadata };
          delete current.aiMetadata[field];
        }
      }
      // Other pictures come only from scanStorage.ts, which looks at what is stored. All of an old record would undo what others saved.
      if (cached && cached.originalUrl !== current.originalUrl) throw new PhotoChangedElsewhere();
      if (cached) {
        current.originalRevision = cached.originalRevision || 'legacy-v1';
        if (cached.faceRecognition) current.faceRecognition = cached.faceRecognition;
        else delete current.faceRecognition;
        if (cached.similarityIndex) current.similarityIndex = cached.similarityIndex;
        else delete current.similarityIndex;
        if (cached.duplicateCheck) current.duplicateCheck = cached.duplicateCheck;
        else delete current.duplicateCheck;
      } else {
        current.originalRevision = crypto.randomUUID();
        // The details of the scan go along to its new name.
        const { [shownScanId(photo)]: details, ...others } = photo.fileDetails ?? {};
        if (details) current.fileDetails = { ...others, [current.originalRevision]: details };
        delete current.similarityIndex;
        delete current.duplicateCheck;
      }
      if (!cached) this.indexesTouched.add(photo.id);
      const prepared = await this.prepareThumbnail(current, adapter);
      // The page shows only the details that are stored.
      let failure: DetailsNotSaved | undefined;
      if (await adapter.savePhoto(prepared, !cached, cached).catch(error => { if (!(error instanceof DetailsNotSaved)) throw error; failure = error; return false; }) === false) {
        if (cached?.fileDetails) prepared.fileDetails = cached.fileDetails; else delete prepared.fileDetails;
        if (!cached && prepared.autoSuggestions?.file) prepared.autoSuggestions = { ...prepared.autoSuggestions, file: false };
      }
      this.thumbnailCache(adapter).set(photo.id, { source: displaySource(prepared), photo: prepared });
      if (failure) throw Object.assign(failure, { photo: prepared });
      return prepared;
    });
    this.writeQueue = write.then(() => {}, () => {});
    return write;
  }

  /**
   * Puts an AI result into the photo as it is stored now, in `archive` or nowhere: another task cannot change the
   * folder meanwhile, and the other archives have an adapter each. Returns the changes for the page's copy.
   */
  public async saveAiResult(archive: string, id: string, restoredUrl: string | null, decide: PhotoResultDecision): Promise<PhotoChange[]> {
    return this.saveResult(archive, id, restoredUrl ? { restoredUrl } : {}, restoredUrl, decide);
  }

  /** Takes the enhanced version out of the photo as it is stored now; the preview is made from the original again. */
  public removeRestored(archive: string, photo: Photo, decide: PhotoResultDecision): Promise<PhotoChange[]> {
    return this.saveResult(archive, photo.id, { restoredUrl: undefined, restoredFrame: undefined }, photo.originalUrl, decide);
  }

  /** `shown` is the picture the photo shows from now on, or null if that stays the same. */
  private async saveResult(archive: string, id: string, result: Partial<Photo>, shown: string | null, decide: PhotoResultDecision): Promise<PhotoChange[]> {
    const write = this.writeQueue.then(async () => {
      if (this.archiveKey() !== archive) throw new ArchiveNotOpenError('Another archive is open.');
      const adapter = this.adapter;
      const images: Partial<Photo> = { ...result };
      if (shown) {
        Object.assign(images, { thumbnailUrl: undefined, thumbnailSource: undefined });
        // A failed preview must not cost the restoration.
        try { Object.assign(images, { thumbnailUrl: await createThumbnail(shown), thumbnailSource: result.restoredUrl ? 'restored' : 'original' }); }
        catch (error) {
          // Without its original the photo would be left with nothing to show.
          if (!result.restoredUrl) throw error;
          console.warn(`Could not create thumbnail for ${id}`, error);
        }
        if (this.adapter !== adapter) throw new ArchiveNotOpenError('Another archive is open.');
      }
      const changes = (await adapter.saveResult(id, images, decide)).map(change =>
        change.path.length === 1 && change.path[0] in images ? { path: change.path, value: images[change.path[0] as keyof Photo] } : change);
      const cache = this.thumbnailCache(adapter);
      const cached = cache.get(id)?.photo;
      if (cached) {
        const photo = applyStoredChanges(cached, changes);
        if (photo.originalRevision !== cached.originalRevision) this.indexesTouched.add(id);
        cache.set(id, { source: displaySource(photo), photo });
      }
      return changes;
    });
    this.writeQueue = write.then(() => {}, () => {});
    return write;
  }

  /** Changes one photo as it is stored now, in `archive` or nowhere. Returns the changes for the page's copy. */
  public changePhoto(archive: string, id: string, decide: PhotoResultDecision): Promise<PhotoChange[]> {
    return this.saveAiResult(archive, id, null, decide);
  }

  /** For scanStorage.ts, where each step of a change of scans is one turn of the write queue, in `archive` or nowhere. */
  private scanTurn(archive: string): ScanTurn {
    return work => {
      const turn = this.writeQueue.then(() => {
        if (this.archiveKey() !== archive) throw new ArchiveNotOpenError('Another archive is open.');
        const adapter = this.adapter, cache = this.thumbnailCache(adapter);
        return work({
          adapter, photos: () => [...cache.values()].map(entry => entry.photo), forget: id => { cache.delete(id); },
          remember: (photo, newScan) => {
            if (newScan) this.indexesTouched.add(photo.id);
            cache.set(photo.id, { source: displaySource(photo), photo });
          },
        });
      });
      this.writeQueue = turn.then(() => {}, () => {});
      return turn;
    };
  }

  /** The photo as the page knows it to be stored. Methods that save first what the page has not saved yet take it at once: what the cache gets while they wait is no edit. */
  private knownPhoto(id: string): Photo | undefined { return this.thumbnailCache(this.adapter).get(id)?.photo; }
  /**
   * Makes one photo of two and deletes `removed`, whose scans `kept` gets. In `match`, `kept` is the first one. `onKept` runs when `kept` is
   * saved, before the deletion. If it fails on the way both photos are there, and doing it again finishes it.
   */
  public async joinPhotos(archive: string, kept: Photo, removed: Photo, match: ScanMatch | null, choices: JoinChoices, onKept: () => Promise<void>, known = [kept, removed].map(({ id }) => this.knownPhoto(id))): Promise<Photo> {
    return (await loadScanStorage()).joinPhotos(this.scanTurn(archive), kept, removed, known, match, choices, onKept);
  }
  /** Shows a new scan; the old one stays in the photo. `known`: `photo` without what is not saved yet. In every `match` below, the scan that is shown now is the first one. */
  public async addScan(archive: string, photo: Photo, picture: NewScan, match: ScanMatch | null, options?: ShowOptions, known = this.knownPhoto(photo.id)): Promise<Photo> {
    return (await loadScanStorage()).addScan(this.scanTurn(archive), photo, known, picture, match, options);
  }
  public async showScan(archive: string, photo: Photo, scanId: string, match: ScanMatch | null, options?: ShowOptions, known = this.knownPhoto(photo.id)): Promise<Photo> {
    return (await loadScanStorage()).showScan(this.scanTurn(archive), photo, known, scanId, match, options);
  }
  /** Makes a photo with the same details of one of the other scans. */
  public async separateScan(archive: string, photo: Photo, scanId: string, newId: string, match: ScanMatch | null, known = this.knownPhoto(photo.id)): Promise<{ photo: Photo; separate: Photo }> {
    return (await loadScanStorage()).separateScan(this.scanTurn(archive), photo, known, scanId, newId, match);
  }
  /** An address the page can show for one of the scans. A new `blob:` one is to be revoked after use. */
  public scanAddress(stored: string): Promise<string> {
    return this.adapter.scanAddress(stored);
  }
  /** Not the one that is shown. */
  public async deleteScan(archive: string, photo: Photo, scanId: string, known = this.knownPhoto(photo.id)): Promise<Photo> {
    return (await loadScanStorage()).deleteScan(this.scanTurn(archive), photo, known, scanId);
  }

  /** A metadata-only transform runs against the latest committed record. */
  public async saveAutomaticSuggestions(
    source: Photo, transform: (photo: Photo) => Photo, isCurrent: () => boolean,
  ): Promise<{ before: Photo; photo: Photo } | null> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    const write = this.writeQueue.then(async () => {
      const valid = () => adapter === this.adapter && generation === this.recognitionGeneration && isCurrent();
      if (!valid()) return null;
      const cache = this.thumbnailCache(adapter);
      const entry = cache.get(source.id);
      if (!entry || entry.photo.originalUrl !== source.originalUrl ||
          (entry.photo.originalRevision || 'legacy-v1') !== (source.originalRevision || 'legacy-v1')) return null;
      const before = entry.photo;
      const next = transform(before);
      if (!valid()) return null;
      if (next !== before) await adapter.savePhoto(next, false, before);
      // A pause or manual edit can arrive during an unabortable commit. Keep
      // the committed cache current, then let the caller merge only untouched fields.
      if (adapter !== this.adapter || generation !== this.recognitionGeneration) return null;
      cache.set(source.id, { ...entry, photo: next });
      return { before, photo: next };
    });
    this.writeQueue = write.then(() => {}, () => {});
    return write;
  }

  public async saveFaceRecognition(photo: Photo, index: FaceRecognitionIndex | null): Promise<void> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    // Snapshot caller-owned arrays before the queued write starts.
    const value = index === null ? null : structuredClone(index);
    const write = this.writeQueue.then(async () => {
      if (this.adapter !== adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while recognizing faces.');
      const cache = this.thumbnailCache(adapter);
      const entry = cache.get(photo.id);
      if (!entry) throw new Error('The photo is no longer in this archive.');
      if (entry.photo.originalUrl !== photo.originalUrl) throw new Error('The original photo changed while recognizing faces.');
      this.indexesTouched.add(photo.id);
      await adapter.saveFaceRecognition(photo.id, value);
      if (this.adapter !== adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while recognizing faces.');
      const updated = { ...entry.photo };
      if (value === null) delete updated.faceRecognition;
      else updated.faceRecognition = value;
      cache.set(photo.id, { ...entry, photo: updated });
    });
    this.writeQueue = write.catch(() => {});
    return write;
  }

  public savePhotoSimilarity(photo: Photo, index: PhotoSimilarityIndex | null): Promise<ScanIndex> {
    return this.saveScanIndex(photo, { similarityIndex: index });
  }

  /** Matches that are stored already stay, except those with the photos `dropped`. */
  public saveDuplicateCheck(photo: Photo, index: DuplicateIndex | null, dropped?: string[]): Promise<ScanIndex> {
    return this.saveScanIndex(photo, { duplicateCheck: index }, dropped);
  }

  /** Returns what is stored now, for the page's copy. */
  private async saveScanIndex(photo: Photo, index: ScanIndex, dropped?: string[]): Promise<ScanIndex> {
    const adapter = this.adapter;
    const generation = this.recognitionGeneration;
    const originalUrl = photo.originalUrl;
    const originalRevision = photo.originalRevision || 'legacy-v1';
    const value = structuredClone(index);
    if (Object.values(value).some(result => result && result.originalRevision !== originalRevision)) {
      throw new Error('The index belongs to a different original photo.');
    }
    const write = this.writeQueue.then(async () => {
      if (this.adapter !== adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while indexing a photo.');
      const cache = this.thumbnailCache(adapter);
      const entry = cache.get(photo.id);
      if (!entry) throw new Error('The photo is no longer in this archive.');
      if (entry.photo.originalUrl !== originalUrl || (entry.photo.originalRevision || 'legacy-v1') !== originalRevision) {
        throw new Error('The original photo changed while indexing it.');
      }
      this.indexesTouched.add(photo.id);
      const stored = 'duplicateCheck' in value ? await adapter.saveDuplicateCheck(photo.id, value.duplicateCheck, originalRevision, dropped)
        : await adapter.savePhotoSimilarity(photo.id, value.similarityIndex, originalRevision);
      if (this.adapter !== adapter || generation !== this.recognitionGeneration) throw new Error('The archive changed while indexing a photo.');
      const updated = { ...entry.photo };
      putScanIndex(updated, stored);
      cache.set(photo.id, { ...entry, photo: updated });
      return stored;
    });
    this.writeQueue = write.then(() => {}, () => {});
    return write;
  }

  /** Turns the photo as it is stored now: its original, its enhanced version and every position on them. */
  public async rotatePhoto(photo: Photo, turns: QuarterTurns, known = this.knownPhoto(photo.id)): Promise<Photo> {
    const archive = this.archiveKey();
    if (!known || !archive) throw new ArchiveNotOpenError('This photo was not loaded from the open archive.');
    return (await loadScanStorage()).rotatePhoto(this.scanTurn(archive), photo, known, turns);
  }

  public async backfillThumbnails(photos: Photo[], onReady: (photo: Photo) => void, shouldStop: () => boolean): Promise<void> {
    const adapter = this.adapter;
    const cache = this.thumbnailCache(adapter);
    for (const photo of photos) {
      if (shouldStop() || adapter !== this.adapter) return;
      if (hasThumbnail(photo)) continue;
      // Yield between images and queue one job at a time so user edits can interleave.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const write = this.writeQueue.then(async () => {
        if (shouldStop() || adapter !== this.adapter) return;
        const latest = cache.get(photo.id);
        if (!latest || latest.source !== displaySource(photo) || hasThumbnail(latest.photo)) return;
        const prepared = await this.prepareThumbnail(latest.photo, adapter);
        if (!hasThumbnail(prepared) || shouldStop() || adapter !== this.adapter) return;
        await adapter.saveThumbnail(prepared);
        cache.set(photo.id, { source: displaySource(photo), photo: prepared });
        onReady(prepared);
      });
      this.writeQueue = write.catch(() => {});
      try { await write; }
      catch (error) { console.warn(`Could not store thumbnail for ${photo.id}`, error); }
    }
  }

  public async deletePhoto(id: string): Promise<void> {
    const adapter = this.adapter;
    const checkFolder = this.folderCheck(adapter);
    const write = this.writeQueue.then(async () => {
      checkFolder();
      await adapter.deletePhoto(id);
      this.thumbnailCache(adapter).delete(id);
    });
    this.writeQueue = write.catch(() => {});
    return write;
  }
}

export const storageService = new StorageService();

