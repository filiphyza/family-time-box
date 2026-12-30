import type { Photo, FamilyTreeData, FamilyTreeSuggestions, FaceRecognitionIndex, PhotoSimilarityIndex, DuplicateIndex } from '../types';
import { movePhotoDetails, type CopiedDetails, type DetailsPlace } from '../utils/fileSource';
import { applyPhotoChanges, photoChanges, type PhotoChange } from '../utils/photoChanges';
import { keepCompared, putScanIndex, withoutIndexes, type ScanIndex } from '../utils/photoIndexes';
import { withPeople, type PhotoPeople } from '../utils/personDirectory';
import { BrowserFamilyTreeStorage } from './browserFamilyTreeStorage';
import type { DeleteCondition } from './storageService';
import type { TreeChange, TreePart, TreeWritten } from './treeStorage';

const LEGACY_KEY = 'ancestry-lens-photos';
const DB_NAME = 'ancestry-lens-archive';
const STORE_NAME = 'photos';

// Photo data belongs in IndexedDB; localStorage has a small per-origin string quota.
export class BrowserPhotoStorage {
  private familyTreeStorage = new BrowserFamilyTreeStorage();

  loadFamilyTree(): Promise<FamilyTreeData> { return this.familyTreeStorage.loadFamilyTree(); }
  loadTreeSuggestions(): Promise<FamilyTreeSuggestions> { return this.familyTreeStorage.loadTreeSuggestions(); }
  changeTree(parts: TreePart[], change: TreeChange): Promise<TreeWritten> { return this.familyTreeStorage.changeTree(parts, change); }
  private database?: Promise<IDBDatabase>;
  private migration?: Promise<void>;

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      this.database = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE_NAME)) {
            request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); this.database = undefined; this.migration = undefined; };
          resolve(db);
        };
      }).catch(error => { this.database = undefined; throw error; });
    }
    return this.database;
  }

  private async migrateLegacyPhotos(): Promise<void> {
    if (!this.migration) {
      this.migration = this.migrate().catch(error => { this.migration = undefined; throw error; });
    }
    await this.migration;
  }

  private async migrate(): Promise<void> {
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy === null) return;
    const photos: Photo[] = JSON.parse(legacy);
    if (!Array.isArray(photos) || photos.some(photo => !photo || typeof photo.id !== 'string')) {
      throw new Error('Could not migrate the existing browser archive. Your original browser data has been preserved.');
    }
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      for (const photo of photos) {
        const existing = store.get(photo.id);
        // Multiple tabs can migrate safely without overwriting newer saved edits.
        existing.onsuccess = () => { if (existing.result === undefined) store.put(photo); };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Browser archive migration failed.'));
      transaction.onerror = () => {}; // The abort handler reports the transaction failure.
    });
    // Only free the legacy space after the entire migration commits successfully.
    if (localStorage.getItem(LEGACY_KEY) === legacy) localStorage.removeItem(LEGACY_KEY);
  }

  private async ready(): Promise<IDBDatabase> {
    await this.migrateLegacyPhotos();
    return this.open();
  }

  async loadPhotos(): Promise<Photo[]> {
    const db = await this.ready();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAll();
      transaction.oncomplete = () => resolve((request.result as Photo[]).sort((a, b) => b.uploadDate - a.uploadDate));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not load browser photos.'));
      transaction.onerror = () => {};
    });
  }

  async loadPhoto(known: Photo): Promise<Photo | null> {
    const db = await this.ready();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(known.id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  async savePhoto(photo: Photo, _resetIndexes = false, base?: Photo): Promise<void> {
    const db = await this.ready();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      let failure: unknown;
      if (!base) store.put(photo);
      else {
        // Another tab may have saved since: write only what changed here.
        const request = store.get(photo.id);
        request.onsuccess = () => {
          try {
            if (!request.result) throw new Error('The photo is no longer in this archive.');
            store.put(applyPhotoChanges(request.result, photoChanges(base, photo)));
          } catch (error) { failure = error; transaction.abort(); }
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not save the photo.'));
      transaction.onerror = () => {};
    });
  }

  /** The record holds its pictures itself, so there is nothing to copy. */
  async storeScan<T>(_photoId: string, pictures: T): Promise<T> { return pictures; }
  async scanAddress(stored: string): Promise<string> { return stored; }

  /** Reads, decides and writes in one transaction, so nothing another tab saves can come in between. */
  async saveResult(id: string, images: Partial<Photo>, decide: (stored: Photo | undefined, images: Partial<Photo>) => Photo, resetIndexes = false): Promise<PhotoChange[]> {
    const db = await this.ready();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let failure: unknown, changes: PhotoChange[] = [];
      request.onsuccess = () => {
        try {
          const next = decide(request.result, images);
          changes = photoChanges(request.result, resetIndexes ? withoutIndexes(next) as Photo : next);
          if (changes.length) store.put(applyPhotoChanges(request.result, changes));
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(changes);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not save the photo.'));
      transaction.onerror = () => {};
    });
  }

  async copyFileDetails(from: DetailsPlace, to: DetailsPlace | null, remove = false): Promise<CopiedDetails> {
    const db = await this.ready();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite'), store = transaction.objectStore(STORE_NAME);
      const requests = [...new Set([from.photoId, to?.photoId ?? from.photoId])].map(id => store.get(id));
      let failure: unknown, copied: CopiedDetails;
      // Requests are answered in order, so all of them are there.
      requests.at(-1)!.onsuccess = () => {
        try {
          const moved = movePhotoDetails(requests.flatMap(({ result }) => result ?? []), from, to, remove);
          copied = moved.copied;
          for (const photo of moved.changed) store.put(photo);
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(copied);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not copy the file details.'));
      transaction.onerror = () => {};
    });
  }

  async savePhotoPeople(ids: string[], change: (photo: PhotoPeople) => PhotoPeople): Promise<void> {
    if (!ids.length) return;
    const db = await this.ready();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      let failure: unknown;
      for (const id of ids) {
        const request = store.get(id);
        request.onsuccess = () => {
          if (!request.result) return; // deleted meanwhile
          try {
            const next = withPeople(request.result, change);
            if (next !== request.result) store.put(next);
          } catch (error) { failure = error; transaction.abort(); }
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not update photo names.'));
      transaction.onerror = () => {};
    });
  }

  async saveFaceRecognition(id: string, index: FaceRecognitionIndex | null): Promise<void> {
    const db = await this.ready();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let failure: unknown;
      request.onsuccess = () => {
        try {
          if (!request.result) throw new Error('The photo is no longer in this archive.');
          const photo: Photo = { ...request.result };
          if (index === null) delete photo.faceRecognition;
          else photo.faceRecognition = index;
          store.put(photo);
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not save face recognition data.'));
      transaction.onerror = () => {};
    });
  }

  savePhotoSimilarity(id: string, index: PhotoSimilarityIndex | null, originalRevision?: string) { return this.saveScanIndex(id, { similarityIndex: index }, originalRevision); }
  saveDuplicateCheck(id: string, index: DuplicateIndex | null, originalRevision?: string, dropped?: string[]) { return this.saveScanIndex(id, { duplicateCheck: index }, originalRevision, dropped); }

  private async saveScanIndex(id: string, index: ScanIndex, originalRevision?: string, dropped?: string[]): Promise<ScanIndex> {
    const db = await this.ready();
    let kept = index;
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let failure: unknown;
      request.onsuccess = () => {
        try {
          if (!request.result) throw new Error('The photo is no longer in this archive.');
          const photo: Photo = { ...request.result };
          if (originalRevision !== undefined && (photo.originalRevision || 'legacy-v1') !== originalRevision) {
            throw new Error('The original photo changed while indexing it.');
          }
          kept = keepCompared(photo.duplicateCheck, index, dropped);
          putScanIndex(photo, kept);
          store.put(photo);
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not save what was computed for a photo.'));
      transaction.onerror = () => {};
    });
    return kept;
  }

  async saveThumbnail(photo: Photo): Promise<void> {
    const db = await this.ready();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(photo.id);
      request.onsuccess = () => {
        // A background preview must not recreate a deleted photo or overwrite newer metadata.
        if (request.result) store.put({ ...request.result, thumbnailUrl: photo.thumbnailUrl, thumbnailSource: photo.thumbnailSource });
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not save thumbnail.'));
      transaction.onerror = () => {};
    });
  }

  async deletePhoto(id: string, condition?: DeleteCondition): Promise<void> {
    const db = await this.ready();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      let failure: unknown;
      if (!condition) store.delete(id);
      else {
        const photo = store.get(id), other = store.get(condition.otherId);
        // Requests are answered in order, so both are there.
        other.onsuccess = () => {
          try { condition.check(photo.result, other.result); store.delete(id); }
          catch (error) { failure = error; transaction.abort(); }
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not delete the photo.'));
      transaction.onerror = () => {};
    });
  }
}

