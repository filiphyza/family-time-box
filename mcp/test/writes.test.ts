import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import nodePath from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CachedArchive, type SuggestionWriter } from '../src/archive';
import type { StoredCredentials } from '../src/credentials';
import { decodeFirestoreFields, encodeFirestoreFields, encodeFirestoreValue, FirestoreSource, IdTokenProvider, patchBody } from '../src/firestoreSource';
import { createServer } from '../src/server';
import { applyTreeSuggestion, validateTreeSuggestions } from '../../utils/treeSuggestions';
import { rawPhotos, tree } from './fixtures';

/** The segments of a field path as Firestore reads it: a segment that is no simple name has to be in backticks. */
const segments = (fieldPath: string): string[] => {
  const parts = [...fieldPath.matchAll(/(?:^|\.)(?:([A-Za-z_][A-Za-z_0-9]*)|`((?:[^`\\]|\\.)*)`)/gy)];
  if (parts.map(([whole]) => whole).join('') !== fieldPath) throw new Error(`Invalid field path ${fieldPath}`);
  return parts.map(([, name, quoted]) => name ?? quoted.replace(/\\(.)/g, '$1'));
};
/** `fields` with what the mask names replaced from `sent`, or removed. */
const masked = (before: Record<string, any> | undefined, sent: Record<string, any>, mask: string[]) => {
  const fields = structuredClone(before || {});
  for (const fieldPath of mask) {
    const parts = segments(fieldPath), last = parts.pop()!;
    let source: any = sent, target = fields;
    for (const part of parts) {
      source = source?.[part]?.mapValue?.fields;
      target[part] ??= { mapValue: { fields: {} } };
      target = target[part].mapValue.fields ??= {};
    }
    if (source?.[last] === undefined) delete target[last]; else target[last] = source[last];
  }
  return fields;
};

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
  refused?: string; // A collection the rules do not let anyone read.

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
      if (this.refused && docPath.split('/')[0] === this.refused) return reply(403, { error: { status: 'PERMISSION_DENIED' } });
      if (!docPath.includes('/')) {
        return reply(200, { documents: [...this.docs].filter(([key]) => key.startsWith(`${docPath}/`)).map(([key, doc]) => ({ name: `x/documents/${key}`, ...doc })) });
      }
      const doc = this.docs.get(docPath);
      return doc ? reply(200, { name: `x/documents/${docPath}`, ...doc }) : reply(404, { error: { status: 'NOT_FOUND' } });
    }
    if (url.pathname.endsWith('/documents:commit')) {
      const writes = (body.writes as any[]).map(write => ({ ...write, path: (write.update?.name ?? write.verify).split('/documents/')[1] }));
      writes.forEach(write => this.beforePatch?.(write.path));
      if (writes.some(({ path, currentDocument: { exists, updateTime } }) => exists === false ? this.docs.has(path) : this.docs.get(path)?.updateTime !== updateTime)) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
      for (const { path, update, updateMask } of writes) if (update) this.docs.set(path, { fields: masked(this.docs.get(path)?.fields, update.fields, updateMask.fieldPaths), updateTime: this.tick() });
      return reply(200, {});
    }
    this.beforePatch?.(docPath);
    const current = this.docs.get(docPath);
    const updateTime = url.searchParams.get('currentDocument.updateTime');
    if (url.searchParams.get('currentDocument.exists') === 'false' && current) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
    if (updateTime && current?.updateTime !== updateTime) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
    const fields = masked(current?.fields, body.fields, url.searchParams.getAll('updateMask.fieldPaths'));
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
let writer: SuggestionWriter;

afterEach(() => { vi.useRealTimers(); });
beforeAll(async () => {
  home = await mkdtemp(nodePath.join(os.tmpdir(), 'ftb-mcp-home-'));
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
  writer = source.writer;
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
  it('writes a photo suggestion as a masked, conditional change and keeps everything else', async () => {
    const before = firestore.get('photos/p3')!;
    const result = await call('suggest_photo_details', { photoId: 'p3', date: '1975-07', description: 'Výlet', reason: 'Clothes', basedOnPhotoIds: ['p1'] });
    expect(result.data).toMatchObject({ saved: true, suggested: ['date', 'description'] });

    const { writes } = firestore.requests.find(request => request.method === 'POST')!.body;
    expect(writes[0].updateMask.fieldPaths.sort()).toEqual(['aiMetadata.dateOfPhoto', 'aiMetadata.description', 'changedBy', 'changedVia', 'dateOfPhoto', 'description']);
    expect(writes[0].currentDocument.updateTime).toBeTruthy();
    // What the plan was made from as well, though it does not change.
    expect(writes.slice(1).map(({ verify, currentDocument }: any) => [verify.split('/documents/')[1], currentDocument])).toEqual(
      ['photoNotes/p3', 'photoFiles/p3', 'photoIndexes/p3'].map(path => [path, { exists: false }]));

    const after = firestore.get('photos/p3')!;
    expect(after).toMatchObject({ dateOfPhoto: '1975-07', description: 'Výlet', aiMetadata: { dateOfPhoto: { value: '1975-07', sourcePhotoIds: ['p1'], suggestedBy: 'Claude', reason: 'Clothes' } } });
    // Untouched fields, including the face embeddings the connector never reads back out, survive.
    expect(after.faceRecognition).toEqual(before.faceRecognition);
    expect(after.tags).toEqual(before.tags);

    // The read tools now show it as an unconfirmed suggestion.
    const detail = (await call('get_photo', { photoId: 'p3' })).data;
    expect(detail).toMatchObject({ date: 'unknown', description: null, unconfirmedAiSuggestions: { date: { value: '1975-07' } } });

    // Every change was backed up first.
    const files = await readdir(nodePath.join(home, 'backups'));
    const lines = (await readFile(nodePath.join(home, 'backups', files[0]), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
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

  it('writes and backs up nothing when there is nothing to do', async () => {
    await call('create_series', { name: 'Vzorov', photoIds: ['p1'] });
    const { series } = firestore.get('photos/p1') as any, id = series.id, before = firestore.docs.get('photos/p1');
    expect(firestore.get('photos/p1')).toMatchObject({ series: { id, name: 'Vzorov' }, ...SIGNED });
    const backups = async () => (await readFile(nodePath.join(home, 'backups', (await readdir(nodePath.join(home, 'backups')))[0]), 'utf8')).split('\n').length;
    const count = await backups();
    expect((await call('update_series', { series: id, addPhotoIds: ['p1'] })).data).toMatchObject({ saved: false, results: [{ photoId: 'p1', done: true }] });
    expect(firestore.docs.get('photos/p1')).toBe(before);
    expect(await backups()).toBe(count);
    await call('update_series', { series: id, removePhotoIds: ['p1'] });
    expect(firestore.get('photos/p1')).toMatchObject({ notInSeries: [id] });
    expect(firestore.get('photos/p1')).not.toHaveProperty('series');
  });

  it('a photo moved to another series between the read and the write is refused', async () => {
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photos/p2') { raced = true; firestore.put(path, { ...firestore.get(path)!, series: { id: 'other', name: 'Svadba vo Vzorove' } }); } };
    const { results, series } = (await call('create_series', { name: 'Vzorov', photoIds: ['p1', 'p2', 'p3'], move: true })).data;
    expect(results).toMatchObject([{ done: true }, { photoId: 'p2', done: false, reason: expect.stringContaining('Svadba vo Vzorove') }, { done: true }]);
    expect(series.photos).toBe(2);
    expect((firestore.get('photos/p2') as any).series.id).toBe('other');
  });

  it('photos deleted meanwhile do not stop the others', async () => {
    firestore.put('photos/p5', { ...structuredClone(rawPhotos[2]), id: 'p5' });
    firestore.beforePatch = path => { if (path === 'photos/p1') for (const id of ['p2', 'p3', 'p4']) firestore.docs.delete(`photos/${id}`); };
    const { results } = (await call('create_series', { name: 'Vzorov', photoIds: ['p1', 'p2', 'p3', 'p4', 'p5'] })).data;
    expect(results.map((line: any) => line.done)).toEqual([true, false, false, false, true]);
    expect(results[3].reason).toContain('not in the archive any more');
  });

  it('a commit whose answer is lost is found in the archive', async () => {
    let lost = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const answer = await firestore.handle(url, init);
      if (!lost && url.endsWith(':commit')) { lost = true; throw new TypeError('fetch failed'); }
      return answer;
    }));
    const { saved, series, results } = (await call('create_series', { name: 'Vzorov', photoIds: ['p1'] })).data;
    expect([lost, saved, series.photos, results]).toEqual([true, true, 1, [{ photoId: 'p1', done: true }]]);
    expect((firestore.get('photos/p1') as any).series.id).toBe(series.id);
  });

  it('a refused sign-in is told once, not for each photo', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method && url.endsWith(':commit') ? reply(403, {}) : firestore.handle(url, init)));
    const result = await call('create_series', { name: 'Vzorov', photoIds: ['p1', 'p2'] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Firebase refused access');
  });

  it('refuses to overwrite a confirmed value', async () => {
    const result = await call('suggest_photo_details', { photoId: 'p1', location: 'Bratislava' });
    expect(result.isError).toBe(true);
    expect(firestore.requests.some(request => request.method !== 'GET')).toBe(false);
  });

  it('adds to internal notes and never replaces them', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:30:00Z') }); // in Slovakia it is the next day
    const HEAD = 'Poznámka (Claude, 1. 1. 2027):\n', first = `${HEAD}Album 3, strana 2`;
    const before = firestore.get('photos/p1')!;
    expect((await call('add_photo_notes', { photoId: 'p1', text: '  Album 3, strana 2 ' })).data).toEqual({ saved: true, photoId: 'p1', notes: first });
    // They are kept apart from the photo, which relatives can read.
    expect(firestore.get('photos/p1')).toEqual({ ...before, ...SIGNED });
    expect(firestore.get('photoNotes/p1')).toEqual({ notes: first, ...SIGNED });
    // Someone writes in the app between the connector's read and write: both texts are kept.
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photoNotes/p1') { raced = true; firestore.put(path, { ...firestore.get(path)!, notes: `${first}\n\nPísala babka` }); } };
    await call('add_photo_notes', { photoId: 'p1', text: 'Fotil dedo' });
    expect(firestore.get('photoNotes/p1')).toEqual({ notes: `${first}\n\nPísala babka\n\n${HEAD}Fotil dedo`, ...SIGNED });
    const writes = firestore.requests.filter(request => request.method !== 'GET').length;
    expect((await call('add_photo_notes', { photoId: 'p1', text: 'Fotil dedo' })).text).toContain('already contain');
    expect((await call('add_photo_notes', { photoId: 'p1', text: '   ' })).text).toContain('empty');
    expect(firestore.requests.filter(request => request.method !== 'GET')).toHaveLength(writes);
    expect((await call('search_photos', { text: 'fotil dedo' })).data.photos).toMatchObject([{ id: 'p1' }]);
  });

  it('moves notes that the photo still carries when it adds to them', async () => {
    firestore.put('photos/p1', { ...firestore.get('photos/p1')!, notes: 'Old' });
    expect((await call('add_photo_notes', { photoId: 'p1', text: 'New' })).data.notes).toMatch(/^Old\n\nPoznámka \(Claude, .*\):\nNew$/);
    expect(firestore.get('photos/p1')).not.toHaveProperty('notes');
    expect(firestore.get('photoNotes/p1')!.notes).toMatch(/^Old\n\n.*\nNew$/);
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
    const { update, updateMask } = firestore.requests.find(request => request.method === 'POST')!.body.writes[0];
    expect(updateMask.fieldPaths).toEqual(expect.arrayContaining(['changedBy', 'changedVia']));
    expect(decodeFirestoreFields(update.fields)).toMatchObject(SIGNED);
    const patches = firestore.requests.filter(request => request.method === 'PATCH');
    expect(patches).toHaveLength(2);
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

describe('file details against Firestore', () => {
  const scan = '7b.x`y\\-1'; // as awkward as an id can be: a dot, a backtick, a backslash and a digit first
  const path = (field: string, id = scan) => `fileDetails.${id}.${field}`;

  it('writes only the named fields, whatever the id of the scan looks like', async () => {
    const photo = firestore.get('photos/p1');
    firestore.put('photoFiles/p1', { scans: { [scan]: { comment: 'Vzorov', path: 'old.tif' }, other: { back: 'Ján Vzor' } } });
    const { before } = await writer.updatePhoto('p1', () => ({ [path('back')]: 'Eva Vzorová', [path('path')]: undefined }));
    expect(before.fileDetails).toEqual({ [scan]: { comment: 'Vzorov', path: 'old.tif' }, other: { back: 'Ján Vzor' } });
    expect(firestore.get('photoFiles/p1')).toEqual({ scans: { [scan]: { comment: 'Vzorov', back: 'Eva Vzorová' }, other: { back: 'Ján Vzor' } }, ...SIGNED });
    expect(firestore.get('photos/p1')).toEqual(photo);
    expect(firestore.get('photoNotes/p1')).toBeUndefined();
    const files = await readdir(nodePath.join(home, 'backups')), lines = (await readFile(nodePath.join(home, 'backups', files.at(-1)!), 'utf8')).trim().split('\n');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ target: 'photos/p1', before: { fileDetails: { [scan]: { path: 'old.tif' } } }, after: { [path('back')]: 'Eva Vzorová', [path('path')]: null } });
  });

  it('creates the record when there is none, also when a field is only removed', async () => {
    await writer.updatePhoto('p1', () => ({ [path('printSize', 'p1-legacy-v1')]: '9 × 13 cm' }));
    expect(firestore.get('photoFiles/p1')).toEqual({ scans: { 'p1-legacy-v1': { printSize: '9 × 13 cm' } }, ...SIGNED });
    await writer.updatePhoto('p2', () => ({ [path('back')]: undefined }));
    expect(firestore.get('photoFiles/p2')).toEqual({ scans: {}, ...SIGNED }); // the rules want `scans`
  });

  it('a change of the notes leaves the details, and the other way round; both can change at once', async () => {
    const files = { scans: { [scan]: { comment: 'Vzorov' } } };
    firestore.put('photoFiles/p1', files);
    await call('add_photo_notes', { photoId: 'p1', text: 'Album 3' });
    expect(firestore.get('photoFiles/p1')).toEqual(files);
    await writer.updatePhoto('p1', () => ({ [path('back')]: 'x' }));
    const { notes } = firestore.get('photoNotes/p1')!;
    expect(notes).toMatch(/\nAlbum 3$/);
    await writer.updatePhoto('p1', ({ notes }) => ({ notes: `${notes}!`, location: 'Vzorov', [path('back')]: 'y' }));
    expect([firestore.get('photoNotes/p1')!.notes, firestore.get('photos/p1')!.location, firestore.get('photoFiles/p1')!.scans[scan]]).toEqual([`${notes}!`, 'Vzorov', { comment: 'Vzorov', back: 'y' }]);
  });

  it.each(['photos', 'photoNotes', 'photoFiles', 'photoIndexes'])('plans again when only the record in %s changed meanwhile, whatever is written', async collection => {
    for (const patch of [{ [path('back')]: 'x' }, { location: 'Vzorov' }, { notes: 'x' }]) {
      let raced = false, plans = 0;
      firestore.beforePatch = changed => { if (!raced && changed === `${collection}/p1`) { raced = true; firestore.put(changed, { ...firestore.get(changed), description: 'Elsewhere' }); } };
      await writer.updatePhoto('p1', () => { plans++; return patch; });
      expect(plans).toBe(2);
      expect(firestore.get(`${collection}/p1`)).toMatchObject({ description: 'Elsewhere' });
    }
  });

  it('gives up after three tries, and nothing is written', async () => {
    let plans = 0;
    firestore.beforePatch = changed => { if (changed === 'photoFiles/p1') firestore.put(changed, { scans: {} }); };
    await expect(writer.updatePhoto('p1', () => { plans++; return { notes: 'x', [path('back')]: 'x' }; })).rejects.toThrow();
    expect(plans).toBe(3);
    expect([firestore.get('photoNotes/p1'), firestore.get('photoFiles/p1')]).toEqual([undefined, { scans: {} }]);
  });

  it('changes nothing while the details cannot be read, which does not mean that there are none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    firestore.refused = 'photoFiles';
    const { data } = await call('get_photo', { photoId: 'p3' });
    expect(data).not.toHaveProperty('fileDetails');
    expect(data.note).toContain('File details could not be read just now');
    expect((await call('search_photos', { text: 'nothing' })).data.note).toContain('File details could not be read just now');
    const refused = await call('suggest_photo_details', { photoId: 'p3', date: '1975' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('file details of this photo cannot be read');
    expect(firestore.requests.every(({ method }) => method === 'GET')).toBe(true);
    warn.mockRestore();
  });

  it('refuses a path that does not name a scan and a field', async () => {
    for (const wrong of ['fileDetails', 'fileDetails.x', 'fileDetails..back', 'fileDetails.x.']) await expect(writer.updatePhoto('p1', () => ({ [wrong]: 'x' }))).rejects.toThrow('fileDetails.<scanId>.<field>');
    expect(firestore.requests.every(({ method }) => method === 'GET')).toBe(true);
  });
});

describe('many photos at once, details and Claude\'s own notes', () => {
  const ids = Array.from({ length: 50 }, (_, at) => `m${at}`);
  const many = () => { for (const id of ids) firestore.put(`photos/${id}`, { ...structuredClone(rawPhotos[2]), id }); };
  const commits = () => firestore.requests.filter(({ url }) => url.endsWith(':commit')).length;
  /** From the commit with this number on, `lost` answers do not arrive, though the change is made. */
  const loseAnswers = (from: number, lost = 1, reading = () => true) => {
    let count = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method && count >= from && !reading()) throw new TypeError('fetch failed');
      const answer = await firestore.handle(url, init);
      if (url.endsWith(':commit') && ++count >= from && count < from + lost) throw new TypeError('fetch failed');
      return answer;
    }));
  };

  it('suggests for 50, and one that the family has dated does not stop the others', async () => {
    many();
    firestore.put('photos/m7', { ...firestore.get('photos/m7')!, dateOfPhoto: '1980' });
    const { data } = await call('suggest_photo_details', { photos: ids.map(photoId => ({ photoId, date: '1975', reason: 'Same coats' })) });
    expect(data.saved).toBe(true);
    expect(data.results).toHaveLength(50);
    expect(data.results[7]).toEqual({ photoId: 'm7', done: false, reason: expect.stringContaining('already has a date the family entered ("1980")') });
    expect(data.results.filter((line: any) => line.done)).toHaveLength(49);
    expect(data.results[0]).toEqual({ photoId: 'm0', done: true, suggested: ['date'] });
    expect(firestore.get('photos/m49')).toMatchObject({ dateOfPhoto: '1975', aiMetadata: { dateOfPhoto: { suggestedBy: 'Claude', reason: 'Same coats' } } });
    expect(firestore.get('photos/m7')).toMatchObject({ dateOfPhoto: '1980' });
  });

  it('gives every photo its own line, whatever is wrong with it', async () => {
    const { data } = await call('suggest_photo_details', { photos: [{ photoId: 'nope', date: '1975' }, { photoId: 'p3', date: 'summer' }, { photoId: 'p1' }, { photoId: 'p2', description: 'x'.repeat(2001) }, { photoId: 'p4', location: 'x' }] });
    expect(data.saved).toBe(false);
    expect(data.results.map(({ done, reason }: any) => [done, reason])).toEqual([[false, expect.stringContaining('No photo')], [false, expect.stringContaining('YYYY')], [false, expect.stringContaining('at least one')], [false, expect.stringContaining('2000')], [false, expect.stringContaining('already has a place')]]);
    expect(commits()).toBe(0);
  });

  it('takes one photo or a list, not both, and no photo twice', async () => {
    for (const args of [{}, { date: '1975' }, { photoId: 'p3', photos: [{ photoId: 'p3', date: '1975' }] }, { reason: 'x', photos: [{ photoId: 'p3', date: '1975' }] }]) expect((await call('suggest_photo_details', args)).text).toContain('either photoId');
    expect((await call('suggest_photo_details', { photos: [{ photoId: 'p3', date: '1975' }, { photoId: 'p3', location: 'Vzorov' }] })).text).toMatch(/Nothing was saved.*p3/);
    expect((await call('suggest_photo_details', { photos: Array.from({ length: 51 }, (_, at) => ({ photoId: `x${at}`, date: '1975' })) })).isError).toBe(true);
    expect(commits()).toBe(0);
  });

  it('the form for one photo answers as before', async () => {
    expect((await call('suggest_photo_details', { photoId: 'p3', date: '1975' })).data).toEqual({ saved: true, photoId: 'p3', suggested: ['date'], note: 'It now waits for the family to confirm or dismiss it in the app (reload the app to see it).' });
    expect((await call('suggest_photo_details', { photoId: 'p3', date: '1975' })).text).toBe('These values are already suggested on this photo.');
    expect((await call('suggest_photo_details', { photoId: 'nope', date: '1975' })).text).toBe('No photo with id "nope".');
  });

  it('a suggestion whose answer was lost counts as made, and the same call again only finishes the rest', async () => {
    many();
    loseAnswers(2);
    const photos = ids.slice(0, 4).map(photoId => ({ photoId, date: '1975' })), { data } = await call('suggest_photo_details', { photos });
    expect(data.saved).toBe(true);
    expect(data.results).toEqual(photos.map(({ photoId }) => ({ photoId, done: true, suggested: ['date'] })));
    const count = commits(), again = (await call('suggest_photo_details', { photos })).data;
    expect(again.saved).toBe(false);
    expect(again.results[1]).toEqual({ photoId: 'm1', done: true, reason: 'These values are already suggested on this photo.' });
    expect(commits()).toBe(count);
  });

  it('a connection that breaks in the middle: the answer says which are done, and the same call finishes', async () => {
    many();
    let up = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!up) throw new TypeError('fetch failed');
      const answer = await firestore.handle(url, init);
      if (commits() === 20) up = false;
      return answer;
    }));
    const { data } = await call('set_needs_rescan', { photoIds: ids, needsRescan: true });
    expect(data.results.filter((line: any) => line.done).map((line: any) => line.photoId)).toEqual(ids.slice(0, 20));
    expect(data.results).toHaveLength(50);
    expect(data.note).toContain('same call again');
    up = true;
    vi.stubGlobal('fetch', vi.fn(firestore.handle));
    const again = (await call('set_needs_rescan', { photoIds: ids, needsRescan: true })).data;
    expect(again.results.every((line: any) => line.done)).toBe(true);
    expect(commits()).toBe(50);
  });

  it('says that it does not know when the archive cannot be read again either', async () => {
    loseAnswers(1, 1, () => false);
    const { data } = await call('set_needs_rescan', { photoIds: ['p1'], needsRescan: true });
    expect(data).toMatchObject({ saved: 'unknown', results: [{ photoId: 'p1', done: false, reason: expect.stringContaining('not known whether') }] });
    expect(data.note).toContain('same call again');
  });

  it('sets and clears the rescan mark', async () => {
    expect((await call('set_needs_rescan', { photoIds: ['p1', 'nope', 'p2', 'p1'], needsRescan: true })).data).toMatchObject({ saved: true, needsRescan: true, results: [{ photoId: 'p1', done: true }, { photoId: 'nope', done: false }, { photoId: 'p2', done: true }] });
    expect(firestore.get('photos/p1')).toMatchObject({ needsRescan: true, ...SIGNED });
    expect((await call('search_photos', { needsRescan: true })).data.total).toBe(2);
    expect((await call('set_needs_rescan', { photoIds: ['p1'], needsRescan: false })).data.saved).toBe(true);
    expect(firestore.get('photos/p1')!.needsRescan).toBe(false);
    expect((await call('set_needs_rescan', { photoIds: ['p1'], needsRescan: false })).data).toMatchObject({ saved: false, note: expect.stringContaining('already as asked') });
  });

  it('writes file details of the scan that is shown when it is saved', async () => {
    firestore.put('photoFiles/p1', { scans: { 'p1-legacy-v1': { comment: 'Vzorov', printSize: '9 × 13 cm', printSizeCalculated: true, back: 'Eva' } } });
    const refused = await call('update_file_details', { photoId: 'p1', printSize: '10 × 15 cm', back: '' });
    expect(refused.text).toMatch(/Nothing was saved.*back \("Eva"\).*replace: true/);
    expect(commits()).toBe(0);
    const { data } = await call('update_file_details', { photoId: 'p1', printSize: '10 × 15 cm', back: '', replace: true });
    expect(data).toMatchObject({ saved: true, photoId: 'p1', now: { printSize: '10 × 15 cm', back: null }, before: { printSize: '9 × 13 cm', back: 'Eva' } });
    expect(firestore.get('photoFiles/p1')).toEqual({ scans: { 'p1-legacy-v1': { comment: 'Vzorov', printSize: '10 × 15 cm' } }, ...SIGNED });
    const count = commits();
    expect((await call('update_file_details', { photoId: 'p1', back: '' })).data).toMatchObject({ saved: false });
    expect(commits()).toBe(count);
    // The scans are joined between the read and the write: another one is shown now.
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photos/p1') { raced = true; firestore.put(path, { ...firestore.get(path)!, originalRevision: 'rev.2', otherScans: [{ id: 'p1-legacy-v1' }] }); } };
    await call('update_file_details', { photoId: 'p1', back: 'Ján Vzor' });
    expect(firestore.get('photoFiles/p1')!.scans).toEqual({ 'p1-legacy-v1': { comment: 'Vzorov', printSize: '10 × 15 cm' }, 'rev.2': { back: 'Ján Vzor' } });
  });

  it('does not say that it saved what somebody else entered first', async () => {
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photoFiles/p1') { raced = true; firestore.put(path, { scans: { 'p1-legacy-v1': { back: 'Eva' } } }); } };
    const { data } = await call('update_file_details', { photoId: 'p1', back: 'Eva' });
    expect(data).toMatchObject({ saved: 'unknown', now: { back: 'Eva' }, note: expect.stringContaining('somebody else') });
    expect(firestore.get('photoFiles/p1')).toEqual({ scans: { 'p1-legacy-v1': { back: 'Eva' } } }); // not signed: not written by this call
  });

  it('shows which better scan waits for which photo, until somebody has decided', async () => {
    const scan = (id: string, more: object) => firestore.put(`photos/${id}`, { ...structuredClone(rawPhotos[2]), id, ...more });
    const shown = async (id: string) => { const { data } = await call('get_photo', { photoId: id }); return [data.rescanOf, data.betterScansWaiting]; };
    scan('p3', { mergedIds: ['old'] });
    scan('b1', { rescanOf: 'p3' }); scan('b2', { rescanOf: 'old' }); scan('b3', { rescanOf: 'p3', separateFrom: ['p3'] }); scan('b4', { rescanOf: 'deleted' });
    expect(await Promise.all(['p3', 'b1', 'b2', 'b3', 'b4', 'p1'].map(shown))).toEqual([[undefined, ['b1', 'b2']], ['p3', undefined], ['p3', undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
  });

  describe('an id of a photo that was joined into another', () => {
    const LINE = 'old was joined into p3', own = 'Poznámka (Claude, 22. 12. 2026):\nDvor';
    beforeEach(() => {
      firestore.put('photos/p3', { ...structuredClone(rawPhotos[2]), mergedIds: ['old', 'older'], location: 'Vzorov', people: ['Ján Vzor'] });
      firestore.put('photoNotes/p3', { notes: own });
    });
    const stored = () => firestore.get('photos/p3')!;

    it.each<[string, Record<string, unknown>, () => void]>([
      ['get_photo', {}, () => {}],
      ['suggest_photo_details', { date: '1975' }, () => expect(stored().dateOfPhoto).toBe('1975')],
      ['add_photo_notes', { text: 'Záhrada' }, () => expect(firestore.get('photoNotes/p3')!.notes).toContain('Záhrada')],
      ['mark_photo_unconfirmed', { location: true }, () => expect(stored().unconfirmed).toEqual({ location: true })],
      ['edit_photo_note', { paragraph: own, remove: true }, () => expect(firestore.get('photoNotes/p3')!.notes).toBe('')],
      ['update_file_details', { back: 'Ján Vzor' }, () => expect(firestore.get('photoFiles/p3')!.scans).toEqual({ 'p3-legacy-v1': { back: 'Ján Vzor' } })],
      ['suggest_face_name', { person: 'Ján Vzor', x: 50, y: 50 }, () => expect(stored().faceTags).toHaveLength(1)],
    ])('%s takes it for that photo and says so', async (name, args, check) => {
      const { data, text } = await call(name, { photoId: 'old', ...args });
      expect(data, text).toMatchObject({ [name === 'get_photo' ? 'id' : 'photoId']: 'p3', joined: [LINE] });
      check();
      expect((await call(name, { photoId: 'nope', ...args })).text).toBe('No photo with id "nope".');
      expect(firestore.get('photos/old')).toBeUndefined();
      if (name === 'suggest_face_name') { // and back
        expect((await call('withdraw_suggestion', { photoId: 'older', faceTagId: data.faceTagId })).data).toMatchObject({ withdrawn: true, photoId: 'p3', joined: ['older was joined into p3'] });
        expect(stored().faceTags).toEqual([]);
      }
    });

    it('says it in a refusal, too, and says nothing about an id that is there', async () => {
      expect((await call('suggest_photo_details', { photoId: 'old', location: 'Nitra' })).text).toMatch(/already has a place.*\(old was joined into p3/s);
      expect((await call('mark_photo_unconfirmed', { photoId: 'old', date: true })).text).toMatch(/no date to mark.*\(old was joined into p3/s);
      expect((await call('get_photo', { photoId: 'p3' })).data).not.toHaveProperty('joined');
      // Joining them was not finished: both are there, and each is itself.
      firestore.put('photos/old', { ...structuredClone(rawPhotos[2]), id: 'old' });
      await call('add_photo_notes', { photoId: 'old', text: 'Lúka' });
      expect(firestore.get('photoNotes/old')!.notes).toContain('Lúka');
    });

    it('costs reading the archive only when the photo is not there', async () => {
      const lists = () => firestore.requests.filter(({ url }) => /\/documents\/photos\?/.test(url)).length;
      await call('add_photo_notes', { photoId: 'p3', text: 'Lúka' });
      expect(lists()).toBe(0);
    });

    it('in a list counts once with the photo itself', async () => {
      const { data } = await call('set_needs_rescan', { photoIds: ['old', 'p1', 'p3', 'older', 'nope'], needsRescan: true });
      expect(data).toMatchObject({ joined: [LINE, 'older was joined into p3'], results: [{ photoId: 'p3', done: true }, { photoId: 'p1', done: true }, { photoId: 'nope', done: false }] });
      expect(data.results).toHaveLength(3);
      const many = await call('suggest_photo_details', { photos: [{ photoId: 'old', date: '1975' }, { photoId: 'p3', date: '1975' }] });
      expect(many.data).toMatchObject({ joined: [LINE], results: [{ photoId: 'p3', done: true, suggested: ['date'] }] });
      expect((await call('suggest_photo_details', { photos: [{ photoId: 'old', date: '1975' }, { photoId: 'p3', date: '1976' }] })).text).toMatch(/More than once in this call: p3.*old was joined into p3/s);
    });

    it('is evidence as the photo that is there, and none for that photo itself', async () => {
      const evidence = { date: '1975', basedOnPhotoIds: ['old', 'p3'] };
      firestore.put('photos/p5', { ...structuredClone(rawPhotos[2]), id: 'p5' });
      firestore.put('photos/p6', { ...structuredClone(rawPhotos[2]), id: 'p6' });
      expect((await call('suggest_photo_details', { photoId: 'p5', ...evidence })).data.joined).toEqual([LINE]);
      expect((await call('suggest_photo_details', { photos: [{ photoId: 'p6', ...evidence }] })).data.joined).toEqual([LINE]);
      for (const id of ['p5', 'p6']) expect((firestore.get(`photos/${id}`) as any).aiMetadata.dateOfPhoto.sourcePhotoIds).toEqual(['p3']);
      expect((await call('suggest_photo_details', { photoId: 'p3', ...evidence })).text).toContain('must be other photos');
      expect((await call('suggest_photo_details', { photoId: 'p5', date: '1976', basedOnPhotoIds: ['nope'] })).text).toContain('nope');
      const { data } = await call('suggest_person_details', { person: 'anna', birthDate: '1935', basedOnPhotoIds: ['old', 'p3'] });
      expect(data.joined).toEqual([LINE]);
      expect(firestore.get('archive/treeSuggestions')!.suggestions[0].sourcePhotoIds).toEqual(['p3']);
      expect((await call('suggest_person_details', { person: 'eva', birthDate: '1935', basedOnPhotoIds: ['old', 'nope'] })).text).toMatch(/Unknown basedOnPhotoIds: nope.*old was joined into p3/s);
    });

    it('is looked at as the photo that is there, once', async () => {
      const texts = ((await client.callTool({ name: 'view_photo', arguments: { photoIds: ['old', 'p3', 'older', 'nope'], version: 'thumbnail' } })) as any).content.map(({ text }: any) => text);
      expect(texts).toEqual([LINE, 'older was joined into p3', expect.stringMatching(/^p3 /), 'nope: no such photo.']);
      expect(((await client.callTool({ name: 'view_photo', arguments: { photoIds: ['old', 'p3', 'older'], version: 'original' } })) as any).isError).toBeFalsy();
    });
  });

  it('refuses to change the file\'s own texts, also together with others', async () => {
    const refused = await call('update_file_details', { photoId: 'p1', back: 'x', comment: 'y' }).catch(error => ({ isError: true, text: String(error) }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('comment');
    expect(commits()).toBe(0);
  });

  it('replaces and removes a paragraph of Claude\'s, but not by a forgotten argument', async () => {
    const own = 'Poznámka (Claude, 22. 12. 2026):\nDvor';
    firestore.put('photoNotes/p1', { notes: `Babka\n\n${own}` });
    for (const args of [{}, { replacement: null }, { remove: false }, { remove: true, replacement: 'x' }]) expect((await call('edit_photo_note', { photoId: 'p1', paragraph: own, ...args })).text).toContain('remove: true');
    expect(commits()).toBe(0);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:30:00Z') });
    const { data } = await call('edit_photo_note', { photoId: 'p1', paragraph: own, replacement: 'Záhrada' }), next = 'Poznámka (Claude, 1. 1. 2027):\nZáhrada';
    expect(data).toEqual({ saved: true, photoId: 'p1', notes: `Babka\n\n${next}` });
    expect(firestore.get('photoNotes/p1')).toEqual({ notes: `Babka\n\n${next}`, ...SIGNED });
    // Somebody edits it between the read and the write.
    let raced = false;
    firestore.beforePatch = path => { if (!raced && path === 'photoNotes/p1') { raced = true; firestore.put(path, { notes: `Babka\n\n${next}, vraví Eva` }); } };
    expect((await call('edit_photo_note', { photoId: 'p1', paragraph: next, remove: true })).text).toContain('no such paragraph');
    expect(firestore.get('photoNotes/p1')!.notes).toBe(`Babka\n\n${next}, vraví Eva`);
    expect((await call('edit_photo_note', { photoId: 'p1', paragraph: `${next}, vraví Eva`, remove: true })).data.notes).toBe('Babka');
  });
});
