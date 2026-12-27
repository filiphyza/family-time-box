import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CachedArchive } from '../src/archive';
import type { StoredCredentials } from '../src/credentials';
import { decodeFirestoreFields, encodeFirestoreFields, encodeFirestoreValue, FirestoreSource, IdTokenProvider, patchBody } from '../src/firestoreSource';
import { createServer } from '../src/server';
import { applyTreeSuggestion, validateTreeSuggestions } from '../../utils/treeSuggestions';
import { rawPhotos, tree } from './fixtures';

/**
 * A small fake of the Firestore REST API: documents with update times, list/get with masks,
 * PATCH with update masks, dotted field paths and preconditions.
 */
class FakeFirestore {
  docs = new Map<string, { fields: Record<string, any>; updateTime: string }>();
  clock = 0;
  requests: Array<{ method: string; url: string; body?: any }> = [];
  /** Lets a test change a document between the connector's read and write. */
  beforePatch?: (path: string) => void;

  put(path: string, value: Record<string, unknown>) { this.docs.set(path, { fields: encodeFirestoreFields(value), updateTime: this.tick() }); }
  get(path: string) { const doc = this.docs.get(path); return doc && decodeFirestoreFields(doc.fields); }
  private tick() { return new Date(Date.UTC(2026, 0, 1, 0, 0, ++this.clock)).toISOString(); }

  handle = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method || 'GET';
    if (url.host === 'securetoken.googleapis.com') return reply(200, { id_token: 'id', expires_in: '3600' });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    this.requests.push({ method, url: input, body });
    const docPath = decodeURIComponent(url.pathname.split('/documents/')[1]);
    if (method === 'GET') {
      if (!docPath.includes('/')) {
        return reply(200, { documents: [...this.docs].filter(([key]) => key.startsWith(`${docPath}/`)).map(([key, doc]) => ({ name: `x/documents/${key}`, ...doc })) });
      }
      const doc = this.docs.get(docPath);
      return doc ? reply(200, { name: `x/documents/${docPath}`, ...doc }) : reply(404, { error: { status: 'NOT_FOUND' } });
    }
    if (url.pathname.endsWith('/documents:commit')) {
      const writes = (body.writes as any[]).map(write => ({ ...write, path: write.update.name.split('/documents/')[1] }));
      writes.forEach(write => this.beforePatch?.(write.path));
      if (writes.some(({ path, currentDocument: { exists, updateTime } }) => exists === false ? this.docs.has(path) : this.docs.get(path)?.updateTime !== updateTime)) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
      for (const { path, update, updateMask } of writes) {
        const fields = { ...this.docs.get(path)?.fields };
        for (const field of updateMask.fieldPaths) if (update.fields[field]) fields[field] = update.fields[field]; else delete fields[field];
        this.docs.set(path, { fields, updateTime: this.tick() });
      }
      return reply(200, {});
    }
    this.beforePatch?.(docPath);
    const current = this.docs.get(docPath);
    const updateTime = url.searchParams.get('currentDocument.updateTime');
    if (url.searchParams.get('currentDocument.exists') === 'false' && current) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
    if (updateTime && current?.updateTime !== updateTime) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
    const fields = structuredClone(current?.fields || {});
    for (const fieldPath of url.searchParams.getAll('updateMask.fieldPaths')) {
      const parts = fieldPath.split('.');
      let source = body.fields, target = fields;
      for (const part of parts.slice(0, -1)) {
        source = source?.[part]?.mapValue?.fields;
        target[part] ??= { mapValue: { fields: {} } };
        target = target[part].mapValue.fields ??= {};
      }
      const last = parts.at(-1)!;
      if (source?.[last] === undefined) delete target[last]; else target[last] = source[last];
    }
    this.docs.set(docPath, { fields, updateTime: this.tick() });
    return reply(200, { name: docPath, fields });
  };
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const credentials: StoredCredentials = {
  firebaseConfig: { apiKey: 'key', authDomain: 'd', projectId: 'demo', storageBucket: '', messagingSenderId: '', appId: '' },
  refreshToken: 'r', email: 'someone@example.com', referer: 'http://localhost:4180/', savedAt: '',
};

const SIGNED = { changedBy: 'someone@example.com', changedVia: 'claude' };

let home: string;
let firestore: FakeFirestore;
let client: Client;

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'ftb-mcp-home-'));
  process.env.FTB_MCP_HOME = home;
});
afterAll(async () => {
  delete process.env.FTB_MCP_HOME;
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true });
});

beforeEach(async () => {
  firestore = new FakeFirestore();
  for (const photo of rawPhotos) firestore.put(`photos/${photo.id}`, structuredClone(photo));
  firestore.put('archive/familyTree', structuredClone(tree) as any);
  vi.stubGlobal('fetch', vi.fn(firestore.handle));
  const source = new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined));
  const archive = new CachedArchive(source);
  const server = createServer(async () => archive);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text?: string }> };
  return { ...result, data: result.isError ? undefined : JSON.parse(result.content[0].text!), text: result.content[0].text! };
};

describe('Firestore encoding', () => {
  it('stores numbers the way the web SDK does and nests dotted paths', () => {
    expect(encodeFirestoreValue(3)).toEqual({ integerValue: '3' });
    expect(encodeFirestoreValue(40.2)).toEqual({ doubleValue: 40.2 });
    expect(encodeFirestoreFields({ a: undefined, b: [true, null] })).toEqual({ b: { arrayValue: { values: [{ booleanValue: true }, { nullValue: null }] } } });
    expect(patchBody({ dateOfPhoto: '1975', 'aiMetadata.dateOfPhoto': { value: '1975' }, 'aiMetadata.location': undefined }))
      .toEqual({ dateOfPhoto: '1975', aiMetadata: { dateOfPhoto: { value: '1975' } } });
  });
});

describe('suggestion tools against Firestore', () => {
  it('writes a photo suggestion as a masked, conditional PATCH and keeps everything else', async () => {
    const before = firestore.get('photos/p3')!;
    const result = await call('suggest_photo_details', { photoId: 'p3', date: '1975-07', description: 'Výlet', reason: 'Clothes', basedOnPhotoIds: ['p1'] });
    expect(result.data).toMatchObject({ saved: true, suggested: ['date', 'description'] });

    const patch = firestore.requests.find(request => request.method === 'PATCH')!;
    const url = new URL(patch.url);
    expect(url.searchParams.getAll('updateMask.fieldPaths').sort()).toEqual(['aiMetadata.dateOfPhoto', 'aiMetadata.description', 'changedBy', 'changedVia', 'dateOfPhoto', 'description']);
    expect(url.searchParams.get('currentDocument.updateTime')).toBeTruthy();

    const after = firestore.get('photos/p3')!;
    expect(after).toMatchObject({ dateOfPhoto: '1975-07', description: 'Výlet', aiMetadata: { dateOfPhoto: { value: '1975-07', sourcePhotoIds: ['p1'], suggestedBy: 'Claude', reason: 'Clothes' } } });
    // Untouched fields, including the face embeddings the connector never reads back out, survive.
    expect(after.faceRecognition).toEqual(before.faceRecognition);
    expect(after.tags).toEqual(before.tags);

    // The read tools now show it as an unconfirmed suggestion.
    const detail = (await call('get_photo', { photoId: 'p3' })).data;
    expect(detail).toMatchObject({ date: 'unknown', description: null, unconfirmedAiSuggestions: { date: { value: '1975-07' } } });

    // Every change was backed up first.
    const files = await readdir(path.join(home, 'backups'));
    const lines = (await readFile(path.join(home, 'backups', files[0]), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(lines.at(-1)).toMatchObject({ target: 'photos/p3', before: { dateOfPhoto: '', description: '' }, after: { dateOfPhoto: '1975-07' } });
    expect(JSON.stringify(lines)).not.toContain('embedding');
  });

  it('re-reads and re-plans when the photo changed in between', async () => {
    let raced = false;
    firestore.beforePatch = docPath => {
      if (raced || docPath !== 'photos/p3') return;
      raced = true;
      // Someone types a place in the app at the same moment.
      const doc = firestore.docs.get(docPath)!;
      firestore.put(docPath, { ...decodeFirestoreFields(doc.fields), location: 'Skalica' });
    };
    const result = await call('suggest_photo_details', { photoId: 'p3', location: 'Senica' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('already has a place');
    expect(firestore.get('photos/p3')!.location).toBe('Skalica');
  });

  it('refuses to overwrite a confirmed value', async () => {
    const result = await call('suggest_photo_details', { photoId: 'p1', location: 'Bratislava' });
    expect(result.isError).toBe(true);
    expect(firestore.requests.some(request => request.method === 'PATCH')).toBe(false);
  });

  it('adds to internal notes and never replaces them', async () => {
    const before = firestore.get('photos/p1')!;
    expect((await call('add_photo_notes', { photoId: 'p1', text: '  Album 3, strana 2 ' })).data).toEqual({ saved: true, photoId: 'p1', notes: 'Album 3, strana 2' });
    // They are kept apart from the photo, which relatives can read.
    expect(firestore.get('photos/p1')).toEqual({ ...before, ...SIGNED });
    expect(firestore.get('photoNotes/p1')).toEqual({ notes: 'Album 3, strana 2', ...SIGNED });
    // Someone writes in the app between the connector's read and write: both texts are kept.
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photoNotes/p1') { raced = true; firestore.put(path, { ...firestore.get(path)!, notes: 'Album 3, strana 2\n\nPísala babka' }); } };
    await call('add_photo_notes', { photoId: 'p1', text: 'Fotil dedo' });
    expect(firestore.get('photoNotes/p1')).toEqual({ notes: 'Album 3, strana 2\n\nPísala babka\n\nFotil dedo', ...SIGNED });
    const writes = firestore.requests.filter(request => request.method !== 'GET').length;
    expect((await call('add_photo_notes', { photoId: 'p1', text: 'Fotil dedo' })).text).toContain('already contain');
    expect((await call('add_photo_notes', { photoId: 'p1', text: '   ' })).text).toContain('empty');
    expect(firestore.requests.filter(request => request.method !== 'GET')).toHaveLength(writes);
    expect((await call('search_photos', { text: 'fotil dedo' })).data.photos).toMatchObject([{ id: 'p1' }]);
  });

  it('moves notes that the photo still carries when it adds to them', async () => {
    firestore.put('photos/p1', { ...firestore.get('photos/p1')!, notes: 'Old' });
    expect((await call('add_photo_notes', { photoId: 'p1', text: 'New' })).data.notes).toBe('Old\n\nNew');
    expect(firestore.get('photos/p1')).not.toHaveProperty('notes');
    expect(firestore.get('photoNotes/p1')!.notes).toBe('Old\n\nNew');
  });

  it('marks details as unconfirmed, keeping values and earlier marks', async () => {
    const before = firestore.get('photos/p4')!;
    expect((await call('mark_photo_unconfirmed', { photoId: 'p4', date: true, people: ['jan'] })).data).toEqual({ saved: true, photoId: 'p4', marked: ['date', 'Ján Hyža'] });
    expect((await call('mark_photo_unconfirmed', { photoId: 'p4', date: true, location: true, people: ['teta maria', 'Ján Hyža'] })).data)
      .toMatchObject({ marked: ['place', 'Teta Mária'], alreadyMarked: ['date', 'Ján Hyža'] });
    expect(firestore.get('photos/p4')).toEqual({ ...before, unconfirmed: { date: true, location: true, people: [{ name: 'Ján Hyža', personId: 'jan' }, { name: 'Teta Mária' }] }, ...SIGNED });
    expect((await call('get_photo', { photoId: 'p4' })).data.familyUnsureAbout).toEqual(['date', 'location', 'person: Ján Hyža', 'person: Teta Mária']);
  });

  it('refuses marks that make no sense and has no way to clear one', async () => {
    const refused = async (args: Record<string, unknown>) => (await call('mark_photo_unconfirmed', args)).text;
    expect(await refused({ photoId: 'p3', date: true })).toContain('no date to mark');
    expect(await refused({ photoId: 'p1', people: ['Pavol Hyža'] })).toContain('not a confirmed person on this photo');
    expect(await refused({ photoId: 'p2', people: ['Ján Hyža'] })).toContain('not a confirmed person'); // Only suggested by AI.
    expect(await refused({ photoId: 'p1' })).toContain('at least one');
    await call('suggest_photo_details', { photoId: 'p3', date: '1975' });
    expect(await refused({ photoId: 'p3', date: true })).toContain('still an AI suggestion');
    await call('mark_photo_unconfirmed', { photoId: 'p1', date: true });
    const cleared = await client.callTool({ name: 'mark_photo_unconfirmed', arguments: { photoId: 'p1', date: false } }).catch(error => ({ isError: true, error })) as { isError?: boolean };
    expect(cleared.isError).toBe(true);
    expect(firestore.get('photos/p1')!.unconfirmed).toEqual({ date: true });
  });

  it('marks the right one of two people with the same name', async () => {
    firestore.put('archive/familyTree', { ...structuredClone(tree), people: [...structuredClone(tree.people), { id: 'jan2', name: 'Ján Hyža', birthDate: '1900' }] } as any);
    firestore.put('photos/p4', { ...firestore.get('photos/p4')!, people: ['Ján Hyža'], personIds: ['jan', 'jan2'], faceTags: [] });
    expect((await call('mark_photo_unconfirmed', { photoId: 'p4', people: ['Ján Hyža'] })).text).toContain('Several people match');
    await call('mark_photo_unconfirmed', { photoId: 'p4', people: ['jan2'] });
    expect(firestore.get('photos/p4')!.unconfirmed).toEqual({ people: [{ name: 'Ján Hyža', personId: 'jan2' }] });
  });

  it('suggests and withdraws a face name', async () => {
    const saved = (await call('suggest_face_name', { photoId: 'p3', person: 'Pavol Hyža', faceId: 'd' })).data;
    const photo = firestore.get('photos/p3')!;
    expect(photo.people).toEqual(['Pavol Hyža']);
    expect(photo.faceTags).toEqual([expect.objectContaining({ id: saved.faceTagId, personId: 'palo', aiSuggested: true, aiAddedPerson: true, suggestedBy: 'Claude' })]);

    await call('withdraw_suggestion', { photoId: 'p3', faceTagId: saved.faceTagId });
    expect(firestore.get('photos/p3')).toMatchObject({ people: [], faceTags: [] });
  });

  it('signs every change with who is signed in, as the rules demand', async () => {
    await call('suggest_photo_details', { photoId: 'p3', date: '1975', reason: 'x' });
    await call('suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová' });
    await call('suggest_relative', { person: 'Filip Hyža', relation: 'child', name: 'Adam Hyža' });
    const patches = firestore.requests.filter(request => request.method === 'PATCH');
    expect(patches).toHaveLength(3);
    for (const { url, body } of patches) {
      expect(new URL(url).searchParams.getAll('updateMask.fieldPaths')).toEqual(expect.arrayContaining(['changedBy', 'changedVia']));
      expect(decodeFirestoreFields(body.fields)).toMatchObject(SIGNED);
    }
    expect(firestore.get('archive/treeSuggestions')!.suggestions).toHaveLength(2);
  });

  it('queues tree suggestions in their own document and leaves the tree alone', async () => {
    const treeBefore = firestore.get('archive/familyTree');
    const first = (await call('suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová', birthDate: '1993-06-12', reason: 'Wedding photo' })).data;
    expect(first).toMatchObject({ saved: true, summary: { title: 'Add Veronika Hyžová (1993 - ?) as spouse of Filip Hyža (1989 - ?)' } });
    const creation = firestore.requests.find(request => request.method === 'PATCH')!;
    expect(new URL(creation.url).searchParams.get('currentDocument.exists')).toBe('false');

    await call('suggest_person_details', { person: 'anna', birthDate: '1934' });
    expect(firestore.get('archive/familyTree')).toEqual(treeBefore);

    const stored = validateTreeSuggestions(firestore.get('archive/treeSuggestions'));
    expect(stored.suggestions.map(item => item.kind)).toEqual(['relative', 'details']);
    // What the app does on Confirm:
    expect(applyTreeSuggestion(tree, stored.suggestions[0]).people.find(person => person.name === 'Veronika Hyžová')?.birthDate).toBe('1993-06-12');

    const listed = (await call('list_tree_suggestions')).data.suggestions;
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({ id: first.suggestionId, suggestedBy: 'Claude', reason: 'Wedding photo' });

    expect((await call('suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová' })).text).toContain('already waiting');
    // The next generation builds on her before anyone confirms, and leaves with her.
    const child = (await call('suggest_relative', { person: first.personId, relation: 'child', name: 'Nina Hyžová', birthDate: '2020' })).data;
    expect(child.summary.title).toBe('Add Nina Hyžová (2020 - ?) as child of Veronika Hyžová (1993 - ?)');
    expect((await call('list_tree_suggestions')).data.suggestions[2]).toMatchObject({ id: child.suggestionId, personId: child.personId, waitsFor: [first.suggestionId] });
    expect((await call('list_tree_suggestions')).data.suggestions[2]).not.toHaveProperty('problem');
    expect((await call('withdraw_suggestion', { treeSuggestionId: first.suggestionId })).data).toEqual({ withdrawn: true, treeSuggestionId: first.suggestionId, alsoWithdrawn: [child.suggestionId] });
    expect(validateTreeSuggestions(firestore.get('archive/treeSuggestions')).suggestions.map(item => item.kind)).toEqual(['details']);
  });
});
