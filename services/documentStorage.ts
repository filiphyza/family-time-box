import type { Firestore } from 'firebase/firestore';
import { collection, deleteDoc, deleteField, doc, getDocs, runTransaction, setDoc, updateDoc } from 'firebase/firestore';
import { deleteObject, getDownloadURL, listAll, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';
import type { ArchiveDocument, DocumentPage } from '../types';
import { ArchiveFile, DOCUMENT_IMAGE, hasImage, writeFile } from './archiveFolder';

/**
 * Where documents are kept. Unlike photos, page images are stored on their own and a record holds
 * only references to them, so changing a caption never rewrites the scans.
 */
export interface DocumentBackend {
  loadRecords(): Promise<ArchiveDocument[]>;
  /** Starts an empty list in place of a lost one (local folder only). Stored images stay. */
  replaceLostRecords?(): Promise<void>;
  /** An address the browser can show for a stored image. */
  imageUrl(reference: string): Promise<string>;
  putImage(documentId: string, name: string, image: Blob): Promise<string>;
  createRecord(record: ArchiveDocument): Promise<void>;
  /** Changes only the given fields; fails when the document is no longer in the archive. */
  updateRecord(id: string, changes: Partial<ArchiveDocument>): Promise<void>;
  /**
   * Changes the record as it is stored now, whatever this page knows. `change` gets undefined for a missing
   * record, and may throw to leave everything as it is. Nothing is written when the record cannot be read.
   */
  changeRecord(id: string, change: (stored: ArchiveDocument | undefined) => ArchiveDocument): Promise<{ before: ArchiveDocument; after: ArchiveDocument }>;
  deleteRecord(id: string): Promise<void>;
  /** Images no record points to any more. */
  deleteImages(documentId: string, references: string[] | 'all'): Promise<void>;
}

/** The server could not be asked, and this device has no documents. `knownEmpty`: there were none when it last answered. */
export class DocumentsNotHereError extends Error {
  constructor(readonly knownEmpty: boolean) { super('The documents could not be read from the server.'); }
}

const MISSING = 'This document is no longer in the archive.';
const IMAGE_FIELDS = ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const;
const pageImages = (page: DocumentPage) => IMAGE_FIELDS.map(field => page[field]).filter((value): value is string => Boolean(value));
const extensionOf = (type: string) => ({ 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[type] || 'png';
const changedFields = (before: ArchiveDocument, after: ArchiveDocument): Partial<ArchiveDocument> => {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as (keyof ArchiveDocument)[];
  return Object.fromEntries(keys.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])).map(key => [key, after[key]]));
};
const applyChanges = (record: ArchiveDocument, changes: Partial<ArchiveDocument>): ArchiveDocument => {
  const next: Record<string, unknown> = { ...record, ...changes };
  for (const key of Object.keys(changes)) if (next[key] === undefined) delete next[key];
  return next as unknown as ArchiveDocument;
};

// The same for the whole visit: a page from before the archive was opened again still has its old addresses.
const visitReferences = new Map<string, string>();

/** `images` are the new addresses of a restored page, or nothing. */
export type ResultChange = (document: ArchiveDocument, images: Partial<DocumentPage>) => ArchiveDocument;

/** The documents of one archive as last saved, with image references turned into browser addresses. */
export class DocumentStore {
  // `record` is what the archive holds. Browser addresses change with every load, so only records are compared.
  private saved = new Map<string, { document: ArchiveDocument; record: ArchiveDocument }>();
  private references = new Map<string, string>(); // browser address to stored reference

  /** False until a load succeeded: an empty list then says nothing about the archive. */
  loaded = false;

  constructor(private backend: DocumentBackend) {}

  current(): ArchiveDocument[] { return [...this.saved.values()].map(entry => entry.document); }

  private async open(reference: string): Promise<string> {
    let url: string;
    // A page whose file is missing must not hide the rest; its reference is kept.
    try { url = await this.backend.imageUrl(reference); }
    catch (error) { console.warn('Could not load a document page image.', error); url = `missing:${reference}`; }
    this.references.set(url, reference);
    visitReferences.set(url, reference);
    return url;
  }

  private toRecord(document: ArchiveDocument): ArchiveDocument {
    const pages = document.pages.map(page => {
      const stored = { ...page };
      for (const field of IMAGE_FIELDS) if (page[field]) {
        const reference = this.references.get(page[field]!);
        if (!reference) throw new Error('This page image has not been stored yet.');
        stored[field] = reference;
      }
      return stored;
    });
    // Leaves out undefined values, which Firestore refuses.
    return JSON.parse(JSON.stringify({ ...document, pages }));
  }

  async load(): Promise<ArchiveDocument[]> {
    const records = await this.backend.loadRecords();
    this.saved.clear();
    for (const record of records) {
      const pages = await Promise.all((record.pages || []).map(async page => {
        const opened = { ...page };
        for (const field of IMAGE_FIELDS) if (page[field]) opened[field] = await this.open(page[field]!);
        return opened;
      }));
      this.saved.set(record.id, { document: { ...record, pages }, record });
    }
    this.loaded = true;
    return this.current();
  }

  async replaceLost(): Promise<void> { await this.backend.replaceLostRecords?.(); }

  async putImage(documentId: string, name: string, dataUrl: string): Promise<string> {
    const image = await (await fetch(dataUrl)).blob();
    // Every image gets a name of its own, so saved ones are never overwritten.
    return this.open(await this.backend.putImage(documentId, `${name}_${crypto.randomUUID()}`, image));
  }

  async save(document: ArchiveDocument): Promise<void> {
    const before = this.saved.get(document.id)?.record;
    const record = this.toRecord(document);
    if (!before) await this.backend.createRecord(record);
    else {
      const changes = changedFields(before, record);
      if (Object.keys(changes).length) await this.backend.updateRecord(document.id, changes);
    }
    this.saved.set(document.id, { document, record });
    if (!before) return;
    // Only after the record is saved: images of removed pages and replaced restorations.
    const kept = new Set(record.pages.flatMap(pageImages));
    const dropped = before.pages.flatMap(pageImages).filter(reference => !kept.has(reference));
    if (dropped.length) await this.cleanUp(document.id, dropped);
  }

  /** The stored reference of an image the page shows or showed, to compare it. Saving accepts only this store's own addresses. */
  reference(url: string | undefined): string | undefined { return url && (visitReferences.get(url) ?? url); }

  /**
   * Puts an AI result into the document as it is stored now. `change` makes the same small change to the stored
   * record and to this page's copy, so what others added elsewhere stays. `images` are browser addresses.
   */
  async saveResult(id: string, images: Partial<DocumentPage>, check: (stored: ArchiveDocument | undefined) => void, change: ResultChange): Promise<void> {
    const references = { ...images };
    for (const field of IMAGE_FIELDS) if (images[field]) references[field] = this.reference(images[field]);
    const staged = IMAGE_FIELDS.flatMap(field => references[field] || []);
    let written: { before: ArchiveDocument; after: ArchiveDocument };
    try { written = await this.backend.changeRecord(id, stored => { check(stored); return change(stored!, references); }); }
    catch (error) {
      // Only when nothing can point to them: a cloud commit whose answer was lost may have gone through.
      if (staged.length && typeof (error as { code?: unknown }).code !== 'string') await this.cleanUp(id, staged);
      throw error;
    }
    const known = this.saved.get(id);
    if (known) this.saved.set(id, { document: change(known.document, images), record: change(known.record, references) });
    const kept = new Set(written.after.pages.flatMap(pageImages));
    const dropped = written.before.pages.flatMap(pageImages).filter(reference => !kept.has(reference));
    if (dropped.length) await this.cleanUp(id, dropped);
  }

  async delete(id: string): Promise<void> {
    await this.backend.deleteRecord(id);
    this.saved.delete(id);
    await this.cleanUp(id, 'all');
  }

  private async cleanUp(id: string, references: string[] | 'all') {
    // Leftover files only take up space; the change itself is already saved.
    try { await this.backend.deleteImages(id, references); }
    catch (error) { console.warn('Could not remove unused document page images.', error); }
  }
}

// --- Browser (IndexedDB) ---

// A separate database leaves the existing photo database and its migrations untouched.
export class BrowserDocumentBackend implements DocumentBackend {
  private database?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ancestry-lens-documents', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('documents', { keyPath: 'id' });
        request.result.createObjectStore('images'); // `<document id>/<name>` to Blob
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); this.database = undefined; };
        resolve(db);
      };
    }).catch(error => { this.database = undefined; throw error; });
    return this.database;
  }

  private async run<T>(store: 'documents' | 'images', mode: IDBTransactionMode, work: (store: IDBObjectStore, fail: (error: Error) => void) => IDBRequest | void): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      let failure: unknown;
      const request = work(transaction.objectStore(store), error => { failure = error; transaction.abort(); });
      transaction.oncomplete = () => resolve((request as IDBRequest<T> | undefined)?.result as T);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Could not access the browser archive.'));
      transaction.onerror = () => {}; // The abort handler reports it.
    });
  }

  loadRecords() { return this.run<ArchiveDocument[]>('documents', 'readonly', store => store.getAll()); }
  async imageUrl(reference: string) {
    const image = await this.run<Blob | undefined>('images', 'readonly', store => store.get(reference));
    if (!image) throw new Error('Image not found.');
    return URL.createObjectURL(image);
  }
  async putImage(documentId: string, name: string, image: Blob) {
    const reference = `${documentId}/${name}`;
    await this.run('images', 'readwrite', store => store.put(image, reference));
    return reference;
  }
  async createRecord(record: ArchiveDocument) { await this.run('documents', 'readwrite', store => store.add(record)); }
  async updateRecord(id: string, changes: Partial<ArchiveDocument>) {
    await this.run('documents', 'readwrite', (store, fail) => {
      const request = store.get(id);
      request.onsuccess = () => { if (request.result) store.put(applyChanges(request.result, changes)); else fail(new Error(MISSING)); };
    });
  }
  async changeRecord(id: string, change: (stored: ArchiveDocument | undefined) => ArchiveDocument) {
    let result: { before: ArchiveDocument; after: ArchiveDocument };
    // Reads and writes in one transaction, so nothing another tab saves can come in between.
    await this.run('documents', 'readwrite', (store, fail) => {
      const request = store.get(id);
      request.onsuccess = () => {
        try { result = { before: request.result, after: change(request.result) }; store.put(result.after); }
        catch (error) { fail(error as Error); }
      };
    });
    return result!;
  }
  async deleteRecord(id: string) { await this.run('documents', 'readwrite', store => store.delete(id)); }
  async deleteImages(documentId: string, references: string[] | 'all') {
    await this.run('images', 'readwrite', store => {
      if (references === 'all') store.delete(IDBKeyRange.bound(`${documentId}/`, `${documentId}/\uffff`));
      else for (const reference of references) store.delete(reference);
    });
  }
}

// --- Local folder ---

const DOCUMENTS_FILENAME = 'ancestry_documents.json';

export class FolderDocumentBackend implements DocumentBackend {
  private file = new ArchiveFile(DOCUMENTS_FILENAME, () => this.folders().root, () => hasImage(this.folders().images, DOCUMENT_IMAGE));

  constructor(private folders: () => { root: FileSystemDirectoryHandle; images: FileSystemDirectoryHandle }) {}

  loadRecords(): Promise<ArchiveDocument[]> { return this.file.list(); }
  replaceLostRecords() { return this.file.replaceLostList(); }
  async imageUrl(reference: string) {
    return URL.createObjectURL(await (await this.folders().images.getFileHandle(reference.split('/').pop()!)).getFile());
  }
  async putImage(documentId: string, name: string, image: Blob) {
    await this.file.list(true);
    const filename = `document_${documentId}_${name}.${extensionOf(image.type)}`;
    await writeFile(await this.folders().images.getFileHandle(filename, { create: true }), image);
    return `images/${filename}`;
  }
  async createRecord(record: ArchiveDocument) { await this.file.write([record, ...await this.loadRecords()]); }
  async updateRecord(id: string, changes: Partial<ArchiveDocument>) {
    const records = await this.loadRecords();
    if (!records.some(record => record.id === id)) throw new Error(MISSING);
    await this.file.write(records.map(record => record.id === id ? applyChanges(record, changes) : record));
  }
  async changeRecord(id: string, change: (stored: ArchiveDocument | undefined) => ArchiveDocument) {
    const records = await this.loadRecords();
    const before = records.find(record => record.id === id);
    const after = change(before);
    await this.file.write(records.map(record => record.id === id ? after : record));
    return { before: before!, after };
  }
  async deleteRecord(id: string) { await this.file.write((await this.loadRecords()).filter(record => record.id !== id)); }
  async deleteImages() { /* Files in the family's own folder are kept, as with photos. */ }
}

// --- Cloud (Firebase) ---

const NO_DOCUMENTS_KEY = 'ancestry-lens-no-documents'; // the project whose server last answered that it has none

export class CloudDocumentBackend implements DocumentBackend {
  constructor(private db: Firestore, private storage: FirebaseStorage) {}

  private get project() { return this.db.app.options.projectId!; }
  private wasEmpty(): boolean { try { return localStorage.getItem(NO_DOCUMENTS_KEY) === this.project; } catch { return false; } }
  private rememberEmpty(empty: boolean) {
    try { if (empty) localStorage.setItem(NO_DOCUMENTS_KEY, this.project); else if (this.wasEmpty()) localStorage.removeItem(NO_DOCUMENTS_KEY); }
    catch { /* storage blocked or full: then it is not known */ }
  }

  async loadRecords() {
    const { docs, metadata } = await getDocs(collection(this.db, 'documents'));
    // Offline, nothing on this device does not mean that the archive has none.
    if (!docs.length && metadata.fromCache) throw new DocumentsNotHereError(this.wasEmpty());
    if (!metadata.fromCache) this.rememberEmpty(!docs.length);
    return docs.map(snapshot => snapshot.data() as ArchiveDocument);
  }
  async imageUrl(reference: string) { return reference; }
  async putImage(documentId: string, name: string, image: Blob) {
    const file = ref(this.storage, `documents/${documentId}/${name}`);
    await uploadBytes(file, image, { contentType: image.type });
    return getDownloadURL(file);
  }
  async createRecord(record: ArchiveDocument) { this.rememberEmpty(false); await setDoc(doc(this.db, 'documents', record.id), record); }
  private fields(changes: Partial<ArchiveDocument>) {
    return Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value === undefined ? deleteField() : value]));
  }
  async updateRecord(id: string, changes: Partial<ArchiveDocument>) { await updateDoc(doc(this.db, 'documents', id), this.fields(changes)); }
  // A transaction reads from the server and is written only if the record is still the same. Offline it fails; nothing is queued.
  changeRecord(id: string, change: (stored: ArchiveDocument | undefined) => ArchiveDocument) {
    const reference = doc(this.db, 'documents', id);
    return runTransaction(this.db, async transaction => {
      const before = (await transaction.get(reference)).data() as ArchiveDocument;
      const after = change(before);
      const changes = changedFields(before, after);
      if (Object.keys(changes).length) transaction.update(reference, this.fields(changes));
      return { before, after };
    });
  }
  async deleteRecord(id: string) { await deleteDoc(doc(this.db, 'documents', id)); }
  async deleteImages(documentId: string, references: string[] | 'all') {
    const files = references === 'all' ? (await listAll(ref(this.storage, `documents/${documentId}`))).items : [...new Set(references)].map(url => ref(this.storage, url));
    await Promise.all(files.map(file => deleteObject(file)));
  }
}
