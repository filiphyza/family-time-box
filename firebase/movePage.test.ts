// Moving and removing pages with the app's own code against the real rules, in the Firestore and Storage emulators:
//   npm run test:rules
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import { deleteObject, getDownloadURL, listAll, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';
import type { ArchiveDocument, DocumentPage } from '../types';
import { CloudDocumentBackend, DocumentStore } from '../services/documentStorage';
import { deleteDocument, movePage, removeCopy } from '../services/movePage';

const user = vi.hoisted(() => ({ email: '' }));
vi.mock('../services/firebaseApp', () => ({ signedInEmail: () => user.email, signedInUser: () => user.email, isPermissionDenied: (error: { code?: string }) => /permission-denied|unauthorized/.test(error?.code ?? '') }));

const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const FIELDS = ['originalUrl', 'restoredUrl', 'thumbnailUrl'] as const;

describe.skipIf(!emulated)('moving a page under the real rules', () => {
  let env: RulesTestEnvironment;
  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: 'demo-ftb',
      firestore: { rules: fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8') },
      storage: { rules: fs.readFileSync(new URL('./storage.rules', import.meta.url), 'utf8') },
    });
  });
  afterAll(() => env?.cleanup());

  /** Runs without the rules, to prepare and to look. */
  const free = async <T>(work: (db: Firestore, files: FirebaseStorage) => Promise<T>): Promise<T> => {
    let result: T;
    await env.withSecurityRulesDisabled(async context => { result = await work(context.firestore() as unknown as Firestore, context.storage() as unknown as FirebaseStorage); });
    return result!;
  };
  beforeEach(async () => {
    await env.clearFirestore();
    await free(async (db, files) => {
      for (const role of ['relative', 'editor', 'owner']) await setDoc(doc(db, `members/${role}@example.com`), { role, personId: role, addedAt: 1 });
      let shade = 0;
      for (const [id, names] of [['diary', ['one', 'two']], ['letters', ['far']]] as const) {
        const pages: DocumentPage[] = [];
        for (const file of (await listAll(ref(files, `documents/${id}`))).items) await deleteObject(file); // clearStorage leaves what is in folders
        for (const name of names) {
          const page = { id: name, fileName: `${name}.png`, aspect: 1 } as DocumentPage;
          for (const field of FIELDS) {
            const file = ref(files, `documents/${id}/${name}_${field.slice(0, -3)}_x`);
            await uploadBytes(file, new Uint8Array([1, 2, ++shade]), { contentType: 'image/png' });
            page[field] = await getDownloadURL(file);
          }
          pages.push(page);
        }
        await setDoc(doc(db, 'documents', id), { id, name: id, pages, uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', changedBy: 'x@example.com', changedVia: 'app' });
        await setDoc(doc(db, 'documentNotes', id), { notes: 'Attic', changedBy: 'x@example.com', changedVia: 'app' });
      }
    });
  });

  const storeOf = async (role: string) => {
    user.email = `${role}@example.com`;
    const context = env.authenticatedContext(role, { email: user.email, email_verified: true });
    const store = new DocumentStore(new CloudDocumentBackend(context.firestore() as unknown as Firestore, context.storage() as unknown as FirebaseStorage, async () => role !== 'relative'));
    await store.load();
    return store;
  };
  const record = (id: string) => free(async db => (await getDoc(doc(db, 'documents', id))).data() as (ArchiveDocument & { changedBy: string }) | undefined);
  const pages = async (id: string) => (await record(id))?.pages.map(page => page.id);
  const files = (id: string) => free(async (_db, storage) => (await listAll(ref(storage, `documents/${id}`))).items.map(item => item.name.split('_').slice(0, 2).join('_')).sort());
  const picturesOf = (name: string) => ['original', 'restored', 'thumbnail'].map(field => `${name}_${field}`);
  const START = { diary: ['one', 'two'], letters: ['far'] };
  const stored = async () => ({ diary: await pages('diary'), letters: await pages('letters') });

  it('the owner moves a page: its files are copied, read and compared, and the old ones are deleted', async () => {
    const store = await storeOf('owner'), shown: Record<string, string[] | undefined> = {};
    const before = (await record('diary'))!.pages[1];
    const bytes = async (url: string) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())];
    const pictures = await Promise.all(FIELDS.map(field => bytes(before[field]!)));
    await movePage(store, 'diary', 'two', 'letters', (id, document) => { shown[id] = document?.pages.map(page => page.id); });
    const after = { diary: ['one'], letters: ['far', 'two'] };
    expect(await stored()).toEqual(after);
    expect(shown).toEqual(after);
    expect(await files('diary')).toEqual(picturesOf('one'));
    expect(await files('letters')).toEqual([...picturesOf('far'), ...picturesOf('two')]);
    const moved = (await record('letters'))!.pages[1];
    expect(await Promise.all(FIELDS.map(field => bytes(moved[field]!)))).toEqual(pictures);
    expect([(await record('diary'))!.changedBy, (await record('letters'))!.changedBy]).toEqual(['owner@example.com', 'owner@example.com']);
    expect(store.current().map(document => document.notes)).toEqual(['Attic', 'Attic']);
  });

  it('an editor may add a page but not remove one, so the page stays here as well', async () => {
    await expect(movePage(await storeOf('editor'), 'diary', 'two', 'letters', () => {})).rejects.toMatchObject({ reason: 'twice', cause: { code: 'permission-denied' } });
    expect(await stored()).toEqual({ diary: ['one', 'two'], letters: ['far', 'two'] });
    expect(await files('diary')).toEqual([...picturesOf('one'), ...picturesOf('two')]);
  });

  it('a relative may change nothing, and nothing is left behind', async () => {
    await expect(movePage(await storeOf('relative'), 'diary', 'two', 'letters', () => {})).rejects.toMatchObject({ reason: 'unchanged' });
    expect(await stored()).toEqual(START);
    expect(await files('letters')).toEqual(picturesOf('far'));
  });

  it('the owner removes a copy while the other document has the page, and never the last one', async () => {
    const letters = (await record('letters'))!, two = (await record('diary'))!.pages[1];
    await free(db => setDoc(doc(db, 'documents/letters'), { ...letters, pages: [...letters.pages, two] }));
    const store = await storeOf('owner');
    await removeCopy(store, 'diary', 'two', ['letters'], () => {});
    expect(await stored()).toEqual({ diary: ['one'], letters: ['far', 'two'] });
    await expect(removeCopy(store, 'letters', 'two', ['diary'], () => {})).rejects.toMatchObject({ reason: 'only' });
    expect(await stored()).toEqual({ diary: ['one'], letters: ['far', 'two'] });
  });

  it('the owner deletes a document with its notes and files, but not with the last copy of a page that is shown elsewhere; others may not', async () => {
    const outdated = (store: DocumentStore) => store.current().filter(document => document.id !== 'diary').map(document => ({ ...document, pages: [...document.pages, { id: 'two' } as DocumentPage] }));
    for (const role of ['relative', 'editor']) await expect(deleteDocument(await storeOf(role), 'diary', [], () => {})).rejects.toMatchObject({ code: 'permission-denied' });
    const store = await storeOf('owner');
    await expect(deleteDocument(store, 'diary', outdated(store), () => {})).rejects.toMatchObject({ reason: 'only' });
    expect(await stored()).toEqual(START);
    await deleteDocument(store, 'diary', [], () => {});
    expect(await stored()).toEqual({ diary: undefined, letters: ['far'] });
    expect(await files('diary')).toEqual([]);
    expect(await free(async db => (await getDoc(doc(db, 'documentNotes/diary'))).exists())).toBe(false);
  });

  it('a document and its notes are deleted in one step, also when no answer comes; one without notes is deleted too', async () => {
    const store = await storeOf('owner'), { backend } = store, change = backend.changeRecord.bind(backend);
    const notes = (id: string) => free(async db => (await getDoc(doc(db, 'documentNotes', id))).exists());
    let calls = 0;
    backend.changeRecord = async (...args) => {
      if (calls++ < 2) { const result = await change(...args); if (calls < 2) return result; }
      throw Object.assign(new Error('Test failure'), { code: 'unavailable' });
    };
    await expect(deleteDocument(store, 'diary', [], () => {})).rejects.toMatchObject({ reason: 'unknown' });
    expect([await pages('diary'), await notes('diary'), await notes('letters')]).toEqual([undefined, false, true]);
    backend.changeRecord = change;
    await free(db => deleteDoc(doc(db, 'documentNotes/letters')));
    await deleteDocument(store, 'letters', [], () => {});
    expect(await stored()).toEqual({ diary: undefined, letters: undefined });
  });
});
