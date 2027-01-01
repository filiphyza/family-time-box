// What each role may do in the hosted archive, against the Firestore and Storage emulators:
//   npm run test:rules
import fs from 'node:fs';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, runTransaction, setDoc, updateDoc, where, type Firestore, type Transaction } from 'firebase/firestore';
import { deleteObject, getBytes, listAll, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';

const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const PNG = { contentType: 'image/png' }, IMAGE = new Uint8Array([1, 2, 3]);
const signed = (me: string) => ({ changedBy: me, changedVia: 'app' });
const member = (role: string, extra = {}) => ({ role, personId: `person-${role}`, addedAt: 1, ...extra });

/** Two other scans of a print, as utils/joinPhotos.ts writes them. */
const SCANS = [{ id: 's1', originalUrl: 'scan-1', fileName: 'a.tif', width: 8, height: 6, restoredUrl: 'scan-1-restored', restoredFrame: { x: 0, y: 0, width: 100, height: 100 } }, { id: 's2', originalUrl: 'scan-2', fileName: 'b.tif', width: 8, height: 6, needsRescan: true }];

/** Everything below is there before each attempt. `marked` records are about to be deleted by the one who tries. */
const seedRecords = (me: string): Record<string, object> => {
  const old = { changedBy: 'someone@example.com', changedVia: 'app' }, marked = { ...old, deletingBy: me };
  const suggestion = (id: string, by: string, status = 'waiting') => ({ id, kind: 'photo', targetId: 'p', field: 'date', value: '1950', by, byPersonId: 'x', createdAt: 1, status });
  const entry = (kind: string) => ({ kind, targetId: 'p', targets: [`${kind}:p`], at: 1 });
  return {
    'members/owner@example.com': member('owner'), 'members/editor@example.com': member('editor'), 'members/relative@example.com': member('relative'),
    'members/other@example.com': member('relative', old), 'members/leaving@example.com': member('editor', marked),
    'members/owner2@example.com': member('owner', marked),
    'photos/p': { id: 'p', date: '1950', originalUrl: 'one', ...old }, 'photos/joined': { id: 'joined', date: '1950', originalUrl: 'one', people: ['A'], otherScans: SCANS, mergedIds: ['x', 'y'], ...old }, 'photos/marked': { id: 'marked', originalUrl: 'one', ...marked },
    'photoNotes/p': { notes: 'Album', ...old }, 'photoNotes/marked': { notes: 'Album', ...marked }, 'documentNotes/d': { notes: 'Attic', ...old }, 'photoFiles/p': { scans: {}, ...old }, 'photoFiles/marked': { scans: {}, ...marked }, 'photos/unmoved': { id: 'unmoved', originalUrl: 'one', notes: 'Album', ...old },
    'photoIndexes/p': { a: 1 }, 'documents/d': { id: 'd', name: 'Letter', pages: [{ id: '1' }, { id: '2' }], ...old }, 'documents/marked': { id: 'marked', pages: [], ...marked },
    'archive/familyTree': { rootId: 'a', people: [{ id: 'a' }, { id: 'b' }], families: [], ...old },
    'archive/treeSuggestions': { suggestions: [], ...old }, 'archive/settings': { ai: { keys: { gemini: 'k' } }, ...old },
    'access/allowlist': { emails: ['stranger@example.com', me] },
    'suggestions/mine': suggestion('mine', me), 'suggestions/used': suggestion('used', me, 'confirmed'), 'suggestions/other': suggestion('other', 'someone@example.com'),
    'history/photo': entry('photo'), 'history/file': entry('file'), 'history/member': entry('member'), 'history/settings': entry('settings'),
  };
};
const seedFiles = ['photos/p/original', 'photos/p/restored', 'photos/p/thumbnail', 'photos/p/original-scan-1', 'photos/p/original-scan-1-restored', 'documents/d/1_original_x', 'documents/d/original_x', 'documents/d/restored_x'];

type Attempt = (db: Firestore, me: string, files: FirebaseStorage, role: string) => Promise<unknown>;
type Answer = 'yes' | 'no';
const NAMES = ['relative', 'editor', 'owner'] as const;
const KINDS = ['photo', 'document', 'notes', 'file', 'person', 'family', 'treeSuggestion', 'suggestion'];

describe.skipIf(!emulated)('security rules', () => {
  let env: RulesTestEnvironment;
  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: 'demo-ftb',
      firestore: { rules: fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8') },
      storage: { rules: fs.readFileSync(new URL('./storage.rules', import.meta.url), 'utf8') },
    });
    await env.withSecurityRulesDisabled(context => Promise.all(seedFiles.map(file => uploadBytes(ref(context.storage() as unknown as FirebaseStorage, file), IMAGE, PNG))) as unknown as Promise<void>);
  });
  afterAll(() => env?.cleanup());

  /** One row of the table: the same attempt by each role, and by two people who must never get in. */
  const row = (name: string, answers: [Answer, Answer, Answer], attempt: Attempt) => it(name, async () => {
    const people = [
      ...NAMES.map((role, index) => ({ role: role as string, token: { email: `${role}@example.com`, email_verified: true }, answer: answers[index] })),
      { role: 'stranger', token: { email: 'stranger@example.com', email_verified: true }, answer: 'no' as Answer },
      { role: 'editor', token: { email: 'editor@example.com', email_verified: false }, answer: 'no' as Answer },
    ];
    for (const { role, token, answer } of people) {
      await env.clearFirestore();
      await env.withSecurityRulesDisabled(async context => {
        const db = context.firestore() as unknown as Firestore;
        await Promise.all(Object.entries(seedRecords(token.email)).map(([path, data]) => setDoc(doc(db, path), data)));
      });
      const context = env.authenticatedContext(`${role}-${token.email_verified}`, token);
      const run = attempt(context.firestore() as unknown as Firestore, token.email, context.storage() as unknown as FirebaseStorage, role);
      try { await (answer === 'yes' ? assertSucceeds(run) : assertFails(run)); }
      catch (error) { throw new Error(`${role}${token.email_verified ? '' : ' (address not verified)'} should get "${answer}": ${(error as Error).message}`); }
    }
  });
  const everyone: [Answer, Answer, Answer] = ['yes', 'yes', 'yes'], editors: [Answer, Answer, Answer] = ['no', 'yes', 'yes'], ownerOnly: [Answer, Answer, Answer] = ['no', 'no', 'yes'], nobody: [Answer, Answer, Answer] = ['no', 'no', 'no'];

  describe('photos, documents and the tree', () => {
    row('read a photo', everyone, db => getDoc(doc(db, 'photos/p')));
    row('list the photos', everyone, db => getDocs(collection(db, 'photos')));
    row('list the documents', everyone, db => getDocs(collection(db, 'documents')));
    row('read the tree', everyone, db => getDoc(doc(db, 'archive/familyTree')));
    row('add a photo', editors, (db, me) => setDoc(doc(db, 'photos/new'), { id: 'new', originalUrl: 'x', ...signed(me) }));
    row('add a photo without a signature', nobody, db => setDoc(doc(db, 'photos/new'), { id: 'new', originalUrl: 'x' }));
    row('change a photo', editors, (db, me) => updateDoc(doc(db, 'photos/p'), { date: '1951', ...signed(me) }));
    row('change a photo without a signature', nobody, db => updateDoc(doc(db, 'photos/p'), { date: '1951' }));
    row('change a photo in someone else\'s name', nobody, db => updateDoc(doc(db, 'photos/p'), { date: '1951', ...signed('other@example.com') }));
    row('replace the original of a photo', ownerOnly, (db, me) => updateDoc(doc(db, 'photos/p'), { originalUrl: 'two', ...signed(me) }));
    const changed = (path: string, fields: object): Attempt => (db, me) => updateDoc(doc(db, path), { ...fields, ...signed(me) });
    row('add another scan to a photo', ownerOnly, changed('photos/p', { otherScans: SCANS }));
    row('add another scan to those that are there', ownerOnly, changed('photos/joined', { otherScans: [...SCANS, { ...SCANS[0], id: 's3' }] }));
    row('take a scan out', ownerOnly, changed('photos/joined', { otherScans: [SCANS[0]] }));
    row('take all scans out', ownerOnly, changed('photos/joined', { otherScans: deleteField() }));
    row('change a scan, as many as before', ownerOnly, changed('photos/joined', { otherScans: [SCANS[0], { ...SCANS[1], originalUrl: 'other' }] }));
    row('change a detail of a scan', ownerOnly, changed('photos/joined', { otherScans: [{ ...SCANS[0], restoredFrame: { x: 1, y: 0, width: 100, height: 100 } }, SCANS[1]] }));
    row('put the scans in another order', ownerOnly, changed('photos/joined', { otherScans: [...SCANS].reverse() }));
    row('say that a photo was joined into another', ownerOnly, changed('photos/p', { mergedIds: ['x'] }));
    row('change what was joined', ownerOnly, changed('photos/joined', { mergedIds: ['x', 'z'] }));
    row('forget what was joined', ownerOnly, changed('photos/joined', { mergedIds: ['x'] }));
    row('forget everything that was joined', ownerOnly, changed('photos/joined', { mergedIds: deleteField() }));
    row('add a photo with several scans', ownerOnly, (db, me) => setDoc(doc(db, 'photos/new'), { id: 'new', originalUrl: 'x', otherScans: SCANS, ...signed(me) }));
    row('add a better scan of another photo', editors, (db, me) => setDoc(doc(db, 'photos/new'), { id: 'new', originalUrl: 'x', rescanOf: 'p', ...signed(me) }));
    row('take back that a photo is a better scan', editors, changed('photos/p', { rescanOf: deleteField() }));
    row('add a photo that others were joined into', ownerOnly, (db, me) => setDoc(doc(db, 'photos/new'), { id: 'new', originalUrl: 'x', mergedIds: ['x'], ...signed(me) }));
    row('change another detail of a photo with several scans', editors, changed('photos/joined', { date: '1951', people: ['A', 'B'] }));
    row('save a whole photo with its scans as they are', editors, (db, me) => setDoc(doc(db, 'photos/joined'), { id: 'joined', date: '1951', originalUrl: 'one', people: ['A'], otherScans: SCANS, mergedIds: ['x', 'y'], ...signed(me) }));
    row('save a whole photo without its scans', ownerOnly, (db, me) => setDoc(doc(db, 'photos/joined'), { id: 'joined', date: '1951', originalUrl: 'one', people: ['A'], ...signed(me) }));
    row('mark a photo for rescanning', editors, changed('photos/p', { needsRescan: true }));
    row('mark a photo with several scans for rescanning', editors, changed('photos/joined', { needsRescan: false }));
    row('call two photos separate shots', editors, changed('photos/p', { separateFrom: ['q'] }));
    row('call a photo with several scans a separate shot', editors, changed('photos/joined', { separateFrom: ['q'] }));
    row('add a document', editors, (db, me) => setDoc(doc(db, 'documents/new'), { id: 'new', pages: [], ...signed(me) }));
    row('change a document', editors, (db, me) => updateDoc(doc(db, 'documents/d'), { name: 'Card', ...signed(me) }));
    row('change a document without a signature', nobody, db => updateDoc(doc(db, 'documents/d'), { name: 'Card' }));
    row('remove a page', ownerOnly, (db, me) => updateDoc(doc(db, 'documents/d'), { pages: [{ id: '1' }], ...signed(me) }));
    row('change the tree', editors, (db, me) => setDoc(doc(db, 'archive/familyTree'), { rootId: 'a', people: [{ id: 'a', name: 'A' }, { id: 'b' }, { id: 'c' }], families: [], ...signed(me) }));
    row('change the tree without a signature', nobody, db => updateDoc(doc(db, 'archive/familyTree'), { rootId: 'b' }));
    row('remove a person from the tree', ownerOnly, (db, me) => updateDoc(doc(db, 'archive/familyTree'), { people: [{ id: 'a' }], ...signed(me) }));
    row('delete a photo', ownerOnly, db => deleteDoc(doc(db, 'photos/marked')));
    // Joining signs and deletes in two transactions that also read the notes and the photo that stays, see deletePhoto in services/storageService.ts.
    const checked = (db: Firestore, id: string, change: (transaction: Transaction) => void, notes = id) => runTransaction(db, async transaction => {
      const [photo] = await Promise.all([`photos/${id}`, `photoNotes/${notes}`, 'photos/joined'].map(path => transaction.get(doc(db, path))));
      if (!photo.exists()) throw new Error('The photo should be there.');
      change(transaction);
    });
    const sign = (db: Firestore, me: string) => checked(db, 'p', transaction => transaction.update(doc(db, 'photos/p'), { deletingBy: me, ...signed(me) }));
    row('sign a joined photo that is about to be deleted', editors, sign);
    row('delete a signed photo after a look at its notes and the photo that stays', ownerOnly, db => checked(db, 'marked', transaction => transaction.delete(doc(db, 'photos/marked'))));
    row('delete a signed photo that has no notes', ownerOnly, db => checked(db, 'marked', transaction => transaction.delete(doc(db, 'photos/marked')), 'none'));
    row('sign and then delete a joined photo', ownerOnly, async (db, me) => { await sign(db, me); await checked(db, 'p', transaction => transaction.delete(doc(db, 'photos/p'))); });
    row('delete a joined photo without signing it', nobody, db => checked(db, 'p', transaction => transaction.delete(doc(db, 'photos/p'))));
    row('delete a photo nobody marked', nobody, db => deleteDoc(doc(db, 'photos/p')));
    row('delete a document', ownerOnly, db => deleteDoc(doc(db, 'documents/marked')));
    row('delete a document nobody marked', nobody, db => deleteDoc(doc(db, 'documents/d')));
    row('delete search data', ownerOnly, db => deleteDoc(doc(db, 'photoIndexes/p')));
    row('delete the tree', ownerOnly, db => deleteDoc(doc(db, 'archive/familyTree')));
  });

  describe('internal notes', () => {
    row('read the notes of a photo', editors, db => getDoc(doc(db, 'photoNotes/p')));
    row('list the notes of the photos', editors, db => getDocs(collection(db, 'photoNotes')));
    row('list the notes of the documents', editors, db => getDocs(collection(db, 'documentNotes')));
    row('add notes', editors, (db, me) => setDoc(doc(db, 'photoNotes/new'), { notes: 'x', ...signed(me) }));
    row('change notes', editors, (db, me) => setDoc(doc(db, 'documentNotes/d'), { notes: 'x', ...signed(me) }));
    row('change notes without a signature', nobody, db => setDoc(doc(db, 'documentNotes/d'), { notes: 'x' }));
    row('delete notes', ownerOnly, db => deleteDoc(doc(db, 'photoNotes/marked')));
    row('delete notes nobody marked', nobody, db => deleteDoc(doc(db, 'photoNotes/p')));
    row('delete notes that are not there', ownerOnly, db => deleteDoc(doc(db, 'photoNotes/none')));
    row('put notes into a photo', nobody, (db, me) => updateDoc(doc(db, 'photos/p'), { notes: 'x', ...signed(me) }));
    row('put notes into a new document', nobody, (db, me) => setDoc(doc(db, 'documents/new'), { id: 'new', pages: [], notes: 'x', ...signed(me) }));
    row('change a photo that still carries notes', editors, (db, me) => updateDoc(doc(db, 'photos/unmoved'), { date: '1951', ...signed(me) }));
    row('move the notes out of a photo', editors, (db, me) => updateDoc(doc(db, 'photos/unmoved'), { notes: deleteField(), ...signed(me) }));
    row('read another collection', nobody, db => getDocs(collection(db, 'mcpBackups')));
  });

  describe('file details', () => {
    const file = (me: string, extra = {}) => ({ scans: { s: { comment: 'x' } }, ...signed(me), ...extra });
    row('read the file details of a photo', editors, db => getDoc(doc(db, 'photoFiles/p')));
    row('list the file details', editors, db => getDocs(collection(db, 'photoFiles')));
    row('add file details', editors, (db, me) => setDoc(doc(db, 'photoFiles/new'), file(me)));
    row('change file details', editors, (db, me) => setDoc(doc(db, 'photoFiles/p'), file(me)));
    row('add file details without a signature', nobody, db => setDoc(doc(db, 'photoFiles/new'), { scans: {} }));
    row('change file details without a signature', nobody, db => setDoc(doc(db, 'photoFiles/p'), { scans: {} }));
    row('add file details whose scans are no map', nobody, (db, me) => setDoc(doc(db, 'photoFiles/new'), file(me, { scans: 'x' })));
    row('change file details so that the scans are no map', nobody, (db, me) => setDoc(doc(db, 'photoFiles/p'), file(me, { scans: [] })));
    row('delete file details', ownerOnly, db => deleteDoc(doc(db, 'photoFiles/marked')));
    row('delete file details nobody marked', nobody, db => deleteDoc(doc(db, 'photoFiles/p')));
    row('delete file details that are not there', ownerOnly, db => deleteDoc(doc(db, 'photoFiles/none')));
  });

  describe('what only editors need', () => {
    row('read search data', editors, db => getDocs(collection(db, 'photoIndexes')));
    row('add search data', editors, db => setDoc(doc(db, 'photoIndexes/new'), { a: 1 }));
    row('change search data', editors, db => updateDoc(doc(db, 'photoIndexes/p'), { a: 2 }));
    row('read the AI\'s tree suggestions', editors, db => getDoc(doc(db, 'archive/treeSuggestions')));
    row('change the AI\'s tree suggestions', editors, (db, me) => setDoc(doc(db, 'archive/treeSuggestions'), { suggestions: [], ...signed(me) }));
    row('read the AI keys', editors, db => getDoc(doc(db, 'archive/settings')));
    row('change the AI keys', ownerOnly, (db, me) => setDoc(doc(db, 'archive/settings'), { ai: {}, ...signed(me) }));
    row('read the old allowlist', nobody, db => getDoc(doc(db, 'access/allowlist')));
    row('change the old allowlist', nobody, db => setDoc(doc(db, 'access/allowlist'), { emails: [] }));
  });

  describe('members', () => {
    row('note the visit', everyone, (db, me) => updateDoc(doc(db, `members/${me}`), { lastSeenAt: 5 }));
    row('read another record', ownerOnly, db => getDoc(doc(db, 'members/other@example.com')));
    row('list the members', ownerOnly, db => getDocs(collection(db, 'members')));
    row('note a visit that is no time', nobody, (db, me) => updateDoc(doc(db, `members/${me}`), { lastSeenAt: 'x' }));
    row('change one\'s own role', nobody, (db, me) => updateDoc(doc(db, `members/${me}`), { role: me.startsWith('relative') ? 'editor' : 'relative', ...signed(me) }));
    row('change who one is', nobody, (db, me) => updateDoc(doc(db, `members/${me}`), { personId: 'z', ...signed(me) }));
    row('invite someone', ownerOnly, (db, me) => setDoc(doc(db, 'members/new@example.com'), { ...member('relative'), ...signed(me) }));
    row('invite without a signature', nobody, db => setDoc(doc(db, 'members/new@example.com'), member('relative')));
    row('invite an address with capitals', nobody, (db, me) => setDoc(doc(db, 'members/New@example.com'), { ...member('relative'), ...signed(me) }));
    row('invite without a person', nobody, (db, me) => setDoc(doc(db, 'members/new@example.com'), { role: 'relative', addedAt: 1, ...signed(me) }));
    row('invite with an empty person', nobody, (db, me) => setDoc(doc(db, 'members/new@example.com'), { role: 'relative', personId: '', addedAt: 1, ...signed(me) }));
    row('invite an owner', nobody, (db, me) => setDoc(doc(db, 'members/new@example.com'), { ...member('owner'), ...signed(me) }));
    row('change a role', ownerOnly, (db, me) => updateDoc(doc(db, 'members/other@example.com'), { role: 'editor', ...signed(me) }));
    row('change who someone is', ownerOnly, (db, me) => updateDoc(doc(db, 'members/other@example.com'), { personId: 'z', ...signed(me) }));
    row('take the person away', nobody, (db, me) => updateDoc(doc(db, 'members/other@example.com'), { personId: '', ...signed(me) }));
    row('make someone owner', nobody, (db, me) => updateDoc(doc(db, 'members/other@example.com'), { role: 'owner', ...signed(me) }));
    row('make an owner something else', nobody, (db, me) => updateDoc(doc(db, 'members/owner2@example.com'), { role: 'relative', ...signed(me) }));
    row('remove a member', ownerOnly, db => deleteDoc(doc(db, 'members/leaving@example.com')));
    row('remove a member nobody marked', nobody, db => deleteDoc(doc(db, 'members/other@example.com')));
    row('remove an owner', nobody, db => deleteDoc(doc(db, 'members/owner2@example.com')));
  });

  describe('suggestions', () => {
    const suggestion = (me: string, role: string, extra = {}) => ({ id: 'new', kind: 'photo', targetId: 'p', field: 'date', value: '1951', by: me, byPersonId: `person-${role}`, createdAt: 1, status: 'waiting', ...extra });
    const create = (extra = {}): Attempt => (db, me, _files, role) => setDoc(doc(db, 'suggestions/new'), suggestion(me, role, extra));
    row('suggest', everyone, create({ reason: 'I was there' }));
    row('suggest a person', everyone, create({ field: 'person', personId: 'a' }));
    row('suggest what one is not sure about', everyone, create({ unsure: true }));
    row('suggest an unsure person', everyone, create({ field: 'person', unsure: true }));
    row('suggest an unsure description', nobody, create({ field: 'description', unsure: true }));
    row('suggest with something else than yes', nobody, create({ unsure: 'yes' }));
    row('suggest in another name', nobody, create({ by: 'other@example.com' }));
    row('suggest as another person', nobody, create({ byPersonId: 'someone else' }));
    row('suggest with an unknown key', nobody, create({ extra: 1 }));
    row('suggest too much', nobody, create({ value: 'x'.repeat(2001) }));
    row('suggest with too long a reason', nobody, create({ reason: 'x'.repeat(501) }));
    row('suggest something confirmed already', nobody, create({ status: 'confirmed' }));
    row('read one\'s own', everyone, db => getDoc(doc(db, 'suggestions/mine')));
    row('read another\'s', editors, db => getDoc(doc(db, 'suggestions/other')));
    row('list one\'s own', everyone, (db, me) => getDocs(query(collection(db, 'suggestions'), where('by', '==', me))));
    row('list all', editors, db => getDocs(collection(db, 'suggestions')));
    row('decide', editors, (db, me) => updateDoc(doc(db, 'suggestions/other'), { status: 'confirmed', decidedBy: me, decidedAt: 2 }));
    row('decide in another name', nobody, db => updateDoc(doc(db, 'suggestions/other'), { status: 'confirmed', decidedBy: 'x@example.com', decidedAt: 2 }));
    row('make a suggestion certain', nobody, (db, me) => updateDoc(doc(db, 'suggestions/other'), { unsure: true, status: 'confirmed', decidedBy: me, decidedAt: 2 }));
    row('change what was suggested', nobody, (db, me) => updateDoc(doc(db, 'suggestions/other'), { value: '1960', status: 'confirmed', decidedBy: me, decidedAt: 2 }));
    row('take back one\'s own', everyone, db => deleteDoc(doc(db, 'suggestions/mine')));
    row('take back one that was used', nobody, db => deleteDoc(doc(db, 'suggestions/used')));
    row('remove another\'s', nobody, db => deleteDoc(doc(db, 'suggestions/other')));
  });

  describe('history', () => {
    row('list what editors may see', editors, db => getDocs(query(collection(db, 'history'), where('kind', 'in', KINDS))));
    row('list one kind', editors, db => getDocs(query(collection(db, 'history'), where('kind', '==', 'photo'))));
    row('list everything', ownerOnly, db => getDocs(collection(db, 'history')));
    row('read about file details', editors, db => getDoc(doc(db, 'history/file')));
    row('read about a member', ownerOnly, db => getDoc(doc(db, 'history/member')));
    row('read about the settings', ownerOnly, db => getDoc(doc(db, 'history/settings')));
    row('write an entry', nobody, (db, me) => setDoc(doc(db, 'history/new'), { kind: 'photo', by: me, ...signed(me) }));
    row('change an entry', nobody, (db, me) => updateDoc(doc(db, 'history/photo'), { at: 2, ...signed(me) }));
    row('delete an entry', nobody, db => deleteDoc(doc(db, 'history/photo')));
  });

  describe('image files', () => {
    const put = (path: string): Attempt => (_db, me, files, role) => uploadBytes(ref(files, path.replace('NEW', `${role}-${me.length}-${Math.random()}`)), IMAGE, PNG);
    const remove = (path: string): Attempt => async (_db, _me, files) => {
      await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage() as unknown as FirebaseStorage, path), IMAGE, PNG) as unknown as Promise<void>);
      return deleteObject(ref(files, path));
    };
    row('see an image', everyone, (_db, _me, files) => getBytes(ref(files, 'photos/p/original')));
    row('list the images of a photo', everyone, (_db, _me, files) => listAll(ref(files, 'photos/p')));
    row('add a photo original', editors, put('photos/NEW/original'));
    row('add a page original', editors, put('documents/d/NEW_original_x'));
    row('overwrite a photo original', ownerOnly, put('photos/p/original'));
    row('overwrite another scan', ownerOnly, put('photos/p/original-scan-1'));
    row('overwrite the enhanced version of another scan', ownerOnly, put('photos/p/original-scan-1-restored'));
    row('delete another scan', ownerOnly, remove('photos/p/original-scan-gone'));
    row('delete the enhanced version of another scan', ownerOnly, remove('photos/p/original-scan-gone-restored'));
    row('overwrite a page original', ownerOnly, put('documents/d/1_original_x'));
    row('overwrite the original of a turned page', ownerOnly, put('documents/d/original_x'));
    row('delete the original of a turned page', ownerOnly, remove('documents/d/original_gone'));
    row('delete a photo original', ownerOnly, remove('photos/p/original-gone'));
    row('delete a page original', ownerOnly, remove('documents/d/2_original_gone'));
    row('add an enhanced image', editors, put('photos/NEW/restored'));
    row('overwrite an enhanced image', editors, put('photos/p/restored'));
    row('overwrite a preview', editors, put('photos/p/thumbnail'));
    row('delete an enhanced image', editors, remove('photos/p/restored-gone'));
    row('delete an enhanced page', editors, remove('documents/d/restored_gone'));
    row('add something that is no image', nobody, (_db, _me, files, role) => uploadBytes(ref(files, `photos/${role}/restored-text`), IMAGE, { contentType: 'text/plain' }));
  });

  it('knows an address written with capitals', async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async context => { await setDoc(doc(context.firestore() as unknown as Firestore, 'members/relative@example.com'), member('relative')); });
    const db = env.authenticatedContext('capitals', { email: 'Relative@Example.com', email_verified: true }).firestore() as unknown as Firestore;
    await assertSucceeds(getDocs(collection(db, 'photos')));
    await assertSucceeds(getDoc(doc(db, 'members/relative@example.com')));
  });

  it('shows everyone their own record, and images also to an address written with capitals', async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore() as unknown as Firestore, 'members/relative@example.com'), member('relative'));
      await uploadBytes(ref(context.storage() as unknown as FirebaseStorage, 'photos/p/original'), IMAGE, PNG);
    });
    const context = env.authenticatedContext('own', { email: 'Relative@Example.com', email_verified: true });
    await assertSucceeds(getDoc(doc(context.firestore() as unknown as Firestore, 'members/relative@example.com')));
    await assertSucceeds(getBytes(ref(context.storage() as unknown as FirebaseStorage, 'photos/p/original')));
  });

  it('tells someone who is not invited that there is no record', async () => {
    await env.clearFirestore();
    const db = env.authenticatedContext('new', { email: 'new@example.com', email_verified: true }).firestore() as unknown as Firestore;
    await assertSucceeds(getDoc(doc(db, 'members/new@example.com')));
  });
});
