import type { Firestore } from 'firebase/firestore';
import { collection, deleteDoc, deleteField, doc, getDocFromCache, getDocFromServer, getDocs, runTransaction, updateDoc, writeBatch, type Transaction, type WriteBatch } from 'firebase/firestore';
import { deleteObject, getDownloadURL, listAll, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';
import type { ArchiveDocument, Correspondent, DocumentPage } from '../types';
import { applyDocumentEdit, canRepeat, changedFields, DOCUMENT_LISTS, documentEdit, type DocumentEdit, type ListEdit } from '../utils/documentChanges';
import { sameValue } from '../utils/photoChanges';
import { DOCUMENT_NOTES, withNotes } from '../utils/privateNotes';
import { signedInUser } from './firebaseApp';
import { deleteSigned, signature, unsigned } from './members';
import type { movePage } from './movePage';
import { ArchiveFile, DOCUMENT_IMAGE, hasImage, writeFile } from './archiveFolder';

/** A record before and after a change, both as the archive had them at that moment. */
interface Written { before: ArchiveDocument; after: ArchiveDocument }

type RecordChange = (stored: ArchiveDocument | undefined, beside?: ArchiveDocument) => ArchiveDocument;

/** No answer from the server. Nothing waits anywhere: whoever has the edit keeps it and tries again. */
export class NotSentError<Stored = ArchiveDocument> extends Error {
  /** `seen`: the write was sent and may have gone through. It was made in this record; trying again has to pass it on. */
  constructor(readonly seen?: Stored, cause?: unknown) { super('The archive did not answer.', { cause }); }
}
/** The answer was no, and it will be no again. */
export class EditRefusedError<Stored = ArchiveDocument> extends Error {
  /** The document with the pages and people the archive has instead, if it could be read. */
  saved?: ArchiveDocument;
  constructor(readonly stored?: Stored, cause?: unknown) { super('The archive refused the change.', { cause }); }
}

/** Why a page stays where it is. `last`: a document needs a page. `unsaved`: edits of one of the documents are not in the archive. */
export class PageNotMoved extends Error {
  constructor(readonly reason: 'gone' | 'target' | 'last' | 'differs' | 'unsaved') { super(`The page was not moved: ${reason}`); }
}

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
  /** The stored image itself; fails when it cannot be read. */
  readImage(reference: string): Promise<Blob>;
  /** Copies the images of a stored page into the files of another document. The copy keeps the page's id. */
  copyPage(page: DocumentPage, to: string): Promise<DocumentPage>;
  createRecord(record: ArchiveDocument): Promise<void>;
  /**
   * Makes the edit in the record as it is stored now; fails when the document is no longer in the archive.
   * The record is returned whenever the edit changed a list. `again`: an earlier
   * try, made in this record, may have gone through.
   */
  editRecord(id: string, edit: DocumentEdit, again?: ArchiveDocument): Promise<Written | undefined>;
  /**
   * Changes the record as it is stored now, whatever this page knows. `change` gets undefined for a missing
   * record, and may throw to leave everything as it is. Nothing is written when the record cannot be read.
   * `beside`: another document that `change` gets as it is at the same moment.
   */
  changeRecord(id: string, change: RecordChange, beside?: string): Promise<Written>;
  deleteRecord(id: string): Promise<void>;
  /** Images no record points to any more. */
  deleteImages(documentId: string, references: string[] | 'all'): Promise<void>;
}

/** The server could not be asked, and this device has no documents. */
export class DocumentsNotHereError extends Error {
  constructor() { super('The documents could not be read from the server.'); }
}

const MISSING = 'This document is no longer in the archive.';
const IMAGE_FIELDS = ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const;
export const pageImages = (page: DocumentPage) => IMAGE_FIELDS.map(field => page[field]).filter((value): value is string => Boolean(value));
const extensionOf = (type: string) => ({ 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[type] || 'png';
/** Errors of the server have one: what was sent may have arrived. */
export const isCode = (error: unknown) => typeof (error as { code?: unknown }).code === 'string';
export const sameBytes = async (...images: [Blob, Blob]): Promise<boolean> => {
  const [a, b] = await Promise.all(images.map(async image => new Uint8Array(await image.arrayBuffer())));
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
};
/** Every copy is read again and compared, as the original may be deleted afterwards. */
const copyImages = async (backend: DocumentBackend, page: DocumentPage, to: string): Promise<DocumentPage> => {
  const copies = new Map<string, string>(), copy = { ...page };
  try {
    for (const field of IMAGE_FIELDS) {
      const reference = page[field];
      if (!reference) continue;
      if (!copies.has(reference)) { // a preview can be the original itself
        const image = await backend.readImage(reference), stored = await backend.putImage(to, `${page.id}_${field.slice(0, -3)}_${crypto.randomUUID()}`, image);
        copies.set(reference, stored);
        if (!await sameBytes(image, await backend.readImage(stored))) throw new Error('A picture was not copied well.');
      }
      copy[field] = copies.get(reference)!;
    }
    return copy;
  } catch (error) {
    await backend.deleteImages(to, [...copies.values()]).catch(() => {});
    throw error;
  }
};
/** Images of removed pages and replaced restorations: only what the record had and has no more, not what this page thinks. */
const droppedImages = ({ before, after }: Written) => {
  const kept = new Set((after.pages || []).flatMap(pageImages));
  return (before.pages || []).flatMap(pageImages).filter(reference => !kept.has(reference));
};
const editing = (edit: DocumentEdit) => (stored: ArchiveDocument | undefined): ArchiveDocument => {
  if (!stored) throw new Error(MISSING);
  return applyDocumentEdit(stored, edit);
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

  /** `known` are browser addresses in use, by reference, so that an image on the page is not opened again. */
  private openPages(pages: DocumentPage[], known = new Map<string, string>()): Promise<DocumentPage[]> {
    return Promise.all(pages.map(async page => {
      const opened = { ...page };
      for (const field of IMAGE_FIELDS) if (page[field]) opened[field] = known.get(page[field]!) ?? await this.open(page[field]!);
      return opened;
    }));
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
      const pages = await this.openPages(record.pages || []);
      this.saved.set(record.id, { document: { ...record, pages }, record });
    }
    return this.current();
  }

  async replaceLost(): Promise<void> { await this.backend.replaceLostRecords?.(); }

  async putImage(documentId: string, name: string, dataUrl: string): Promise<string> {
    const image = await (await fetch(dataUrl)).blob();
    // Every image gets a name of its own, so saved ones are never overwritten.
    return this.open(await this.backend.putImage(documentId, `${name}_${crypto.randomUUID()}`, image));
  }

  /**
   * Creates the document, or makes in the stored record the edit that turned `base` into `document`. `base` is what
   * the caller's copy was made from; anything else would pass changes made elsewhere for the caller's own.
   * Returns the document with its lists as they are stored now.
   */
  async save(document: ArchiveDocument, base = this.saved.get(document.id)?.document, again?: ArchiveDocument): Promise<ArchiveDocument> {
    const { id } = document;
    const record = this.toRecord(document);
    if (!base) {
      await this.backend.createRecord(record);
      this.saved.set(id, { document, record });
      return document;
    }
    const baseRecord = this.toRecord(base);
    const edit = documentEdit(baseRecord, record);
    if (!edit) return document;
    const listsOf = async (stored: ArchiveDocument) => {
      const lists = Object.fromEntries(DOCUMENT_LISTS.map(list => [list, stored[list] || []])) as Pick<ArchiveDocument, ListEdit['list']>;
      const urls = new Map([...base.pages, ...document.pages].flatMap(pageImages).map(url => [this.references.get(url)!, url]));
      return { lists, shown: { ...lists, pages: await this.openPages(lists.pages, urls) } };
    };
    const written = await this.backend.editRecord(id, edit, again).catch(async error => {
      if (error instanceof EditRefusedError && error.stored) error.saved = { ...base, ...(await listsOf(error.stored)).shown };
      throw error;
    });
    const known = this.saved.get(id) ?? { document: base, record: baseRecord };
    const next = { document: applyDocumentEdit(known.document, documentEdit(base, document) ?? edit), record: applyDocumentEdit(known.record, edit) };
    let result = document;
    if (written && edit.lists.length) {
      const { lists, shown } = await listsOf(written.after);
      Object.assign(next.record, lists);
      Object.assign(next.document, shown);
      result = { ...document, ...shown };
    }
    this.saved.set(id, next);
    // Only after the record is saved.
    if (written) await this.cleanUp(id, droppedImages(written));
    return result;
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
    // A cloud commit whose answer was lost runs again. By then the record may have these images, which nobody else has.
    let written: Written, before: ArchiveDocument | undefined, sent = false, again = false;
    try {
      written = await this.backend.changeRecord(id, stored => {
        again = sent;
        const images = new Set((stored?.pages || []).flatMap(pageImages));
        if (again && staged.length && staged.every(reference => images.has(reference))) return stored!;
        check(stored);
        const after = change(stored!, references);
        before = stored; sent = true;
        return after;
      });
    } catch (error) {
      // Only when nothing can point to them: a commit that was sent may have gone through.
      if (staged.length && !again && !isCode(error)) await this.cleanUp(id, staged);
      throw error;
    }
    const known = this.saved.get(id);
    if (known) this.saved.set(id, { document: change(known.document, images), record: change(known.record, references) });
    await this.cleanUp(id, droppedImages({ before: before!, after: written.after }));
  }

  /** See services/movePage.ts. `show` makes a change that is stored by then in the document on the page as well. */
  async movePage(move: typeof movePage, from: string, pageId: string, to: string, show: (id: string, change: (document: ArchiveDocument) => ArchiveDocument) => void): Promise<void> {
    const change = (id: string, inDocument: (document: ArchiveDocument) => ArchiveDocument, inRecord = inDocument) => {
      const known = this.saved.get(id);
      if (known) this.saved.set(id, { document: inDocument(known.document), record: inRecord(known.record) });
      show(id, inDocument);
    };
    const add = (page: DocumentPage) => (document: ArchiveDocument) => document.pages.some(({ id }) => id === pageId) ? document : { ...document, pages: [...document.pages, page] };
    const unused = await move(this.backend, from, pageId, to, async page => change(to, add((await this.openPages([page]))[0]), add(page)),
      this.saved.get(from)?.record.pages?.find(({ id }) => id === pageId));
    change(from, document => ({ ...document, pages: document.pages.filter(({ id }) => id !== pageId) }));
    await this.cleanUp(from, unused);
  }

  /** Every stored record, whatever this device has read before. */
  records(): Promise<ArchiveDocument[]> { return this.backend.loadRecords(); }
  /** Changes the people of a record as it is stored now. One that was deleted is left out. */
  async changePeople(id: string, change: (record: ArchiveDocument) => ArchiveDocument): Promise<void> {
    const nothing = new Error('Nothing to change.');
    try {
      await this.backend.changeRecord(id, stored => {
        const next = stored && change(stored);
        if (!next || sameValue(next, stored)) throw nothing;
        return next;
      });
    } catch (error) { if (error !== nothing) throw error; }
  }

  /** The records have this change of the people already; the copies kept here follow. */
  relinked(relink: (document: ArchiveDocument) => ArchiveDocument): void {
    for (const [id, { document, record }] of this.saved) this.saved.set(id, { document: relink(document), record: relink(record) });
  }

  async delete(id: string): Promise<void> {
    await this.backend.deleteRecord(id);
    this.saved.delete(id);
    await this.cleanUp(id, 'all');
  }

  private async cleanUp(id: string, references: string[] | 'all') {
    if (!references.length) return;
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
  async imageUrl(reference: string) { return URL.createObjectURL(await this.readImage(reference)); }
  async readImage(reference: string) {
    const image = await this.run<Blob | undefined>('images', 'readonly', store => store.get(reference));
    if (!image) throw new Error('Image not found.');
    return image;
  }
  copyPage(page: DocumentPage, to: string) { return copyImages(this, page, to); }
  async putImage(documentId: string, name: string, image: Blob) {
    const reference = `${documentId}/${name}`;
    await this.run('images', 'readwrite', store => store.put(image, reference));
    return reference;
  }
  async createRecord(record: ArchiveDocument) { await this.run('documents', 'readwrite', store => store.add(record)); }
  editRecord(id: string, edit: DocumentEdit) { return this.changeRecord(id, editing(edit)); }
  async changeRecord(id: string, change: RecordChange, beside?: string) {
    let result: Written;
    // Reads and writes in one transaction, so nothing another tab saves can come in between.
    await this.run('documents', 'readwrite', (store, fail) => {
      const other = beside ? store.get(beside) : undefined, request = store.get(id); // answered in this order
      request.onsuccess = () => {
        try { result = { before: request.result, after: change(request.result, other?.result) }; store.put(result.after); }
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
  async imageUrl(reference: string) { return URL.createObjectURL(await this.readImage(reference)); }
  async readImage(reference: string): Promise<Blob> { return (await this.folders().images.getFileHandle(reference.split('/').pop()!)).getFile(); }
  copyPage(page: DocumentPage, to: string) { return copyImages(this, page, to); }
  async putImage(documentId: string, name: string, image: Blob) {
    await this.file.list(true);
    const filename = `document_${documentId}_${name}.${extensionOf(image.type)}`;
    await writeFile(await this.folders().images.getFileHandle(filename, { create: true }), image);
    return `images/${filename}`;
  }
  async createRecord(record: ArchiveDocument) { await this.file.write([record, ...await this.loadRecords()]); }
  editRecord(id: string, edit: DocumentEdit) { return this.changeRecord(id, editing(edit)); }
  async changeRecord(id: string, change: RecordChange, beside?: string) {
    const records = await this.loadRecords();
    const before = records.find(record => record.id === id);
    const after = change(before, records.find(record => record.id === beside));
    await this.file.write(records.map(record => record.id === id ? after : record));
    return { before: before!, after };
  }
  async deleteRecord(id: string) { await this.file.write((await this.loadRecords()).filter(record => record.id !== id)); }
  async deleteImages() { /* Files in the family's own folder are kept, as with photos. */ }
}

// --- Cloud (Firebase) ---

// Another device was faster: the write certainly did not happen.
const CONFLICT = ['aborted', 'failed-precondition', 'already-exists'];
const NO_ANSWER = ['unavailable', 'deadline-exceeded', 'cancelled', 'internal', 'unknown', 'resource-exhausted', 'unauthenticated'];

/**
 * Makes an edit that has to see what is stored, in a transaction. Firestore queues none of those: without an answer it
 * fails with NotSentError, and with EditRefusedError when it will never go through. `attempt` makes one try, and reports
 * what is stored and whether it is about to change it. `waits`: whether an error only means that it is too early.
 */
export const sendEdit = async <Stored, Result>(attempt: (report: (stored: Stored, writes: boolean) => void) => Promise<Result>, waits: (error: unknown) => Promise<boolean> = async () => false): Promise<Result> => {
  for (let tries = 5; ; tries--) {
    let sent = false, now: Stored | undefined;
    try { return await attempt((stored, writes) => { now = stored; sent = writes; }); }
    catch (error) {
      if (error instanceof NotSentError || error instanceof EditRefusedError) throw error;
      const { code = '' } = error as { code?: string };
      if (NO_ANSWER.includes(code)) throw new NotSentError(sent ? now : undefined, error);
      if (await waits(error)) throw new NotSentError(undefined, error);
      if (!CONFLICT.includes(code)) throw new EditRefusedError(now, error);
      if (!tries) throw new NotSentError(undefined, error);
      await new Promise(resolve => setTimeout(resolve, 100 + Math.random() * 300));
    }
  }
};

export class CloudDocumentBackend implements DocumentBackend {
  /** `readsNotes`: whether the user may read the internal notes, which are records of their own. */
  constructor(private db: Firestore, private storage: FirebaseStorage, private readsNotes: () => Promise<boolean>) {}

  async loadRecords() {
    this.reader = signedInUser();
    const [{ docs, metadata }, notes] = await Promise.all([getDocs(collection(this.db, 'documents')), this.readsNotes().then(yes => yes ? getDocs(collection(this.db, DOCUMENT_NOTES)) : null)]);
    // Offline, nothing on this device does not mean that the archive has none.
    if (!docs.length && metadata.fromCache) throw new DocumentsNotHereError();
    const byId = new Map(notes?.docs.map(snapshot => [snapshot.id, snapshot.data()]));
    return docs.map(snapshot => withNotes({ notes: '', ...unsigned(snapshot.data()) } as ArchiveDocument, byId.get(snapshot.id)));
  }
  async imageUrl(reference: string) { return reference; }
  async readImage(reference: string) {
    const response = await fetch(reference, { cache: 'no-store' }); // what the server has, not this device
    if (!response.ok) throw new Error(`Image not found (${response.status}).`);
    return response.blob();
  }
  copyPage(page: DocumentPage, to: string) { return copyImages(this, page, to); }
  async putImage(documentId: string, name: string, image: Blob) {
    const file = ref(this.storage, `documents/${documentId}/${name}`);
    await uploadBytes(file, image, { contentType: image.type });
    return getDownloadURL(file);
  }
  async createRecord({ notes, ...record }: ArchiveDocument) {
    const batch = writeBatch(this.db);
    batch.set(doc(this.db, 'documents', record.id), { ...record, ...signature() });
    if (notes) batch.set(doc(this.db, DOCUMENT_NOTES, record.id), { notes, ...signature() });
    await batch.commit();
  }
  private fields(changes: Record<string, unknown>) {
    return { ...Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value === undefined ? deleteField() : value])), ...signature() };
  }

  /** The notes go to their own record, and out of the document if it still carries some. */
  private change(write: Transaction | WriteBatch, id: string, changes: Record<string, unknown>) {
    const target = write as WriteBatch, moves = 'notes' in changes;
    target.update(doc(this.db, 'documents', id), this.fields(moves ? { ...changes, notes: undefined } : changes));
    if (moves) target.set(doc(this.db, DOCUMENT_NOTES, id), { notes: changes.notes ?? '', ...signature() });
  }

  private reader?: string; // who the documents were loaded for; another tab can sign someone else in

  /**
   * Fields alone go through Firestore's own queue. An edit of a list has to see the stored list, so it needs a
   * transaction, and Firestore queues none of those: without an answer it fails with NotSentError. Nothing is sent
   * for anyone but the person the documents were loaded for.
   */
  async editRecord(id: string, edit: DocumentEdit, again?: ArchiveDocument) {
    if (signedInUser() !== this.reader) throw new NotSentError();
    if (!edit.lists.length) {
      const batch = writeBatch(this.db);
      this.change(batch, id, edit.fields);
      return batch.commit() as Promise<undefined>;
    }
    return sendEdit<ArchiveDocument | undefined, Written>(report => this.changeRecord(id, stored => {
      if (signedInUser() !== this.reader) throw new NotSentError();
      report(stored, false);
      const after = editing(edit)(stored);
      const writes = Object.keys(changedFields(stored!, after)).length > 0;
      report(stored, writes);
      // The first try did not arrive, or someone undid it since. Nobody can tell, so it is made again only where that does no harm.
      if (again && writes && !canRepeat(edit, again, stored!)) throw new EditRefusedError(stored);
      return after;
    }, undefined, 1),
    // A new document may itself still wait in Firestore's queue.
    async error => (error as Error).message === MISSING && await getDocFromCache(doc(this.db, 'documents', id)).then(({ metadata }) => metadata.hasPendingWrites, () => false));
  }

  // A transaction reads from the server and is written only if the record is still the same. Offline it fails; nothing is queued.
  async changeRecord(id: string, change: RecordChange, beside?: string, maxAttempts = 5) {
    const reference = doc(this.db, 'documents', id);
    const written = await runTransaction(this.db, async transaction => {
      const read = async (target: typeof reference) => unsigned((await transaction.get(target)).data()) as ArchiveDocument;
      const before = await read(reference);
      const after = change(before, beside ? await read(doc(this.db, 'documents', beside)) : undefined);
      const changes = changedFields(before, after);
      if (Object.keys(changes).length) this.change(transaction, id, changes);
      return { before, after };
    }, { maxAttempts });
    // Unlike other writes, a transaction leaves the offline copy as it was.
    void getDocFromServer(reference).catch(() => {});
    return written;
  }
  async deleteRecord(id: string) {
    const record = doc(this.db, 'documents', id);
    await deleteSigned(fields => updateDoc(record, fields), () => deleteDoc(record));
    const notes = doc(this.db, DOCUMENT_NOTES, id);
    try { await deleteSigned(fields => updateDoc(notes, fields), () => deleteDoc(notes)); }
    catch (error) { console.warn('Could not remove the notes of a deleted document.', error); }
  }
  async deleteImages(documentId: string, references: string[] | 'all') {
    const files = references === 'all' ? (await listAll(ref(this.storage, `documents/${documentId}`))).items : [...new Set(references)].map(url => ref(this.storage, url));
    await Promise.all(files.map(file => deleteObject(file)));
  }
}
